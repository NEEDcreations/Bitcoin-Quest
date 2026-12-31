/* Audio rooms, phase 1 (like X Spaces). Off unless the server says
 * config/audioRooms.enabled. 18+ only; the server enforces age, Premium and
 * roles. The browser never talks to the Cloudflare SFU API directly: SDP goes
 * through audioRoomSignal. Nothing is recorded. Nacho captions/voice: phase 2. */
(function () {
    'use strict';
    if (window.bqAudioRooms) return;

    // Optional chat UI (audio-rooms-ui.js). Without it, the original UI remains.
    var ux = function (type, data) {
        var ui = window.bqAudioRoomUI;
        if (!ui) return false;
        ui.event(type, data);
        return true;
    };
    var uxJoin = null;
    var uxStartingMic = false;

    var state = {
        status: null, roomId: null, role: null, joinToken: null, sessionId: null,
        pc: null, mic: null, publishedMid: null, subscribed: {}, unsubs: [],
        heartbeat: null, parts: {}, audioEls: {}
    };

    function fn(name) { return firebase.functions().httpsCallable(name); }
    function call(name, data) { return fn(name)(data || {}).then(function (r) { return r && r.data; }); }
    function el(tag, attrs, text) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
        if (text != null) e.textContent = text;
        return e;
    }
    function toast(msg) {
        var t = document.getElementById('bqAudioToast');
        if (!t) {
            t = el('div', { id: 'bqAudioToast', role: 'status' });
            t.style.cssText = 'position:fixed;left:50%;bottom:80px;transform:translateX(-50%);background:#222;color:#fff;padding:8px 14px;border-radius:10px;z-index:100000;font-size:14px;max-width:90vw;';
            document.body.appendChild(t);
        }
        t.textContent = msg;
        t.style.display = 'block';
        clearTimeout(t._h);
        t._h = setTimeout(function () { t.style.display = 'none'; }, 3500);
    }
    function errText(e) { return (e && e.message) ? e.message : 'Something went wrong.'; }
    function isMod() { return state.role === 'host' || state.role === 'cohost'; }
    function canSpeak() { return isMod() || state.role === 'speaker'; }

    // ---------------------------------------------------------- entry strip
    function refreshStatus() {
        if (!window.firebase || !firebase.auth || !firebase.auth().currentUser) return Promise.resolve(null);
        return call('audioRoomStatus').then(function (s) { state.status = s; renderStrip(); return s; })
            .catch(function () { state.status = null; renderStrip(); return null; });
    }

    function renderStrip() {
        if (ux('status')) return;
        var host = document.getElementById('globalChatMessages');
        var strip = document.getElementById('bqAudioRoomsStrip');
        var s = state.status;
        var show = !!(s && s.enabled && s.eligible);
        if (!show) { if (strip) strip.remove(); return; }
        if (!host || !host.parentNode) return;
        if (!strip) {
            strip = el('div', { id: 'bqAudioRoomsStrip' });
            strip.style.cssText = 'display:flex;gap:8px;align-items:center;padding:6px 12px;border-bottom:1px solid var(--border,#333);font-size:13px;overflow-x:auto;';
            host.parentNode.insertBefore(strip, host);
        }
        if (state.roomId) return;
        strip.textContent = '';
        var label = el('strong', {}, '🎙️ Live audio');
        strip.appendChild(label);
        var start = el('button', { type: 'button', id: 'bqAudioStartBtn' }, '+ Start a room');
        start.onclick = promptCreate;
        strip.appendChild(start);
        call('audioRoomList').then(function (r) {
            (r && r.rooms || []).forEach(function (room) {
                var b = el('button', { type: 'button', 'data-room': room.roomId });
                b.appendChild(el('span', {}, '🔴 '));
                b.appendChild(el('span', {}, room.title));
                b.appendChild(el('span', {}, ' · ' + room.participantCount));
                b.onclick = function () { joinRoom(room.roomId); };
                strip.appendChild(b);
            });
        }).catch(function () {});
    }

    // Legal: Agree tap before every room start or join (server records it).
    var AGREE_VERSION = 'audio-rooms-phase1-v1';
    var AGREE_TEXT = "Audio rooms are live. We don't record the audio. Other people in the room can hear you when you speak. Don't record other people.";
    var AI_INDICATOR_TEXT = 'AI listening: Nacho checks speech for safety';
    var NO_AI_INDICATOR_TEXT = "Nacho moderates this room. Audio isn't recorded or AI-checked yet.";
    function askAgree(action, roomId) {
        return new Promise(function (resolve) {
            var old = document.getElementById('bqAudioAgree');
            if (old) old.remove();
            var box = el('div', { id: 'bqAudioAgree', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Audio room notice' });
            box.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);max-width:92vw;width:380px;background:var(--card-bg,#111);color:var(--text,#eee);border:2px solid #f7931a;border-radius:12px;z-index:100001;padding:14px;box-sizing:border-box;';
            // The new chat UI lives inside the chat overlay, above the original panel.
        if (window.bqAudioChatEntry) box.style.zIndex = '300000';
        box.appendChild(el('p', {}, AGREE_TEXT));
            var row = el('div', {});
            row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
            var no = el('button', { type: 'button', id: 'bqAudioAgreeNo' }, 'Not now');
            var yes = el('button', { type: 'button', id: 'bqAudioAgreeYes' }, action === 'start' ? 'Agree and start' : 'Agree and join');
            no.onclick = function () { box.remove(); resolve(false); };
            yes.onclick = function () {
                yes.disabled = true;
                call('audioRoomAgree', { action: action, roomId: roomId || undefined, policyVersion: AGREE_VERSION })
                    .then(function () { box.remove(); resolve(true); })
                    .catch(function (e) { box.remove(); toast(errText(e)); resolve(false); });
            };
            row.appendChild(no);
            row.appendChild(yes);
            box.appendChild(row);
            document.body.appendChild(box);
        });
    }

    function promptCreate() {
        var title = window.prompt('Room title (no links or contact details)');
        if (!title) return;
        askAgree('start').then(function (ok) {
            if (!ok) return null;
            return call('audioRoomCreate', { title: title });
        }).then(function (r) { if (r) return joinRoom(r.roomId, true); })
            .catch(function (e) { toast(errText(e)); });
    }

    // ---------------------------------------------------------- room
    function joinRoom(roomId, hostStart) {
        if (window.bqAudioRoomUI) return uxJoinRoom(roomId, hostStart === true);
        return joinRoomLegacy(roomId, hostStart);
    }
    function uxJoinRoom(roomId, hostStart) {
        if (uxJoin) return uxJoin.promise;
        var attempt = { canceled: false, uid: firebase.auth().currentUser && firebase.auth().currentUser.uid };
        uxJoin = attempt;
        ux('joining', roomId);
        var agreed = hostStart === true ? Promise.resolve(true) : askAgree('join', roomId);
        attempt.promise = agreed.then(function (ok) {
            var nowUid = firebase.auth().currentUser && firebase.auth().currentUser.uid;
            if (!ok || attempt.canceled || nowUid !== attempt.uid) return null;
            return call('audioRoomJoin', { roomId: roomId });
        }).then(function (j) {
            if (!j) return;
            var nowUid = firebase.auth().currentUser && firebase.auth().currentUser.uid;
            if (attempt.canceled || nowUid !== attempt.uid) {
                if (nowUid && nowUid === attempt.uid) call('audioRoomLeave', { roomId: roomId }).catch(function () {});
                return;
            }
            state.roomId = roomId;
            state.role = j.role;
            state.joinToken = j.joinToken;
            state.sessionId = j.sessionId;
            state.iceServers = j.iceServers || [];
            state.parts = {};
            openPanel(j.room || {}, j.aiListening === true);
            listen(roomId);
            startHeartbeat();
            setupPeer();
            ux('peer', state.pc);
            return subscribeSpeakers();
        }).catch(function (e) {
            if (!attempt.canceled) ux('error', e);
        }).then(function () {
            if (uxJoin === attempt) uxJoin = null;
            ux('settled');
        });
        return attempt.promise;
    }

    function joinRoomLegacy(roomId, hostStart) {
        var agreed = hostStart === true ? Promise.resolve(true) : askAgree('join', roomId);
        return agreed.then(function (ok) {
            if (!ok) return null;
            return call('audioRoomJoin', { roomId: roomId });
        }).then(function (j) {
            if (!j) return;
            state.roomId = roomId;
            state.role = j.role;
            state.joinToken = j.joinToken;
            state.sessionId = j.sessionId;
            state.iceServers = j.iceServers || [];
            openPanel(j.room || {}, j.aiListening === true);
            listen(roomId);
            startHeartbeat();
            setupPeer();
            return subscribeSpeakers();
        }).catch(function (e) { toast(errText(e)); });
    }

    function openPanel(room, aiListening) {
        state.indicatorText = aiListening === true ? AI_INDICATOR_TEXT : NO_AI_INDICATOR_TEXT;
        if (ux('open', room)) return;
        var p = document.getElementById('bqAudioRoomPanel');
        if (p) p.remove();
        p = el('div', { id: 'bqAudioRoomPanel', role: 'dialog', 'aria-label': 'Audio room' });
        p.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:80vh;overflow:auto;background:var(--card-bg,#111);color:var(--text,#eee);border-top:2px solid #f7931a;z-index:99999;padding:12px 14px;box-sizing:border-box;';
        var head = el('div', {});
        head.style.cssText = 'display:flex;justify-content:space-between;gap:8px;align-items:center;';
        head.appendChild(el('strong', { id: 'bqAudioRoomTitle' }, room.title || 'Audio room'));
        var leave = el('button', { type: 'button', id: 'bqAudioLeaveBtn' }, 'Leave');
        leave.onclick = leaveRoom;
        head.appendChild(leave);
        p.appendChild(head);
        p.appendChild(el('div', { id: 'bqAudioAiIndicator', role: 'status' }, aiListening ? AI_INDICATOR_TEXT : NO_AI_INDICATOR_TEXT));
        p.appendChild(el('div', { id: 'bqAudioRoleLine' }, ''));
        p.appendChild(el('div', { id: 'bqAudioParticipants' }, ''));
        var controls = el('div', { id: 'bqAudioControls' });
        controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;';
        p.appendChild(controls);
        var reacts = el('div', { id: 'bqAudioReactions' });
        reacts.style.cssText = 'display:flex;gap:4px;margin-top:8px;';
        ((state.status && state.status.reactions) || ['👏', '🔥', '🧡', '😂', '👍']).forEach(function (emo) {
            var b = el('button', { type: 'button', 'aria-label': 'React ' + emo }, emo);
            b.onclick = function () { call('audioRoomReact', { roomId: state.roomId, emoji: emo }).catch(function (e) { toast(errText(e)); }); };
            reacts.appendChild(b);
        });
        p.appendChild(reacts);
        p.appendChild(el('div', { id: 'bqAudioReactionFeed', 'aria-live': 'polite' }, ''));
        document.body.appendChild(p);
        renderStrip();
    }

    function renderRoom() {
        if (ux('render')) return;
        var line = document.getElementById('bqAudioRoleLine');
        var list = document.getElementById('bqAudioParticipants');
        var controls = document.getElementById('bqAudioControls');
        if (!line || !list || !controls) return;
        var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
        var mine = state.parts[me] || {};
        state.role = mine.role || state.role;
        line.textContent = 'You are a ' + (state.role === 'cohost' ? 'co-host' : state.role) + (mine.mutedByMod ? ' (muted by a host)' : '');
        list.textContent = '';
        var order = { host: 0, cohost: 1, speaker: 2, listener: 3 };
        Object.keys(state.parts).map(function (k) { return state.parts[k]; })
            .filter(function (p) { return p.present; })
            .sort(function (a, b) { return (order[a.role] || 9) - (order[b.role] || 9); })
            .forEach(function (p) {
                var row = el('div', { 'data-uid': p.uid });
                row.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:3px 0;';
                var icon = p.role === 'host' ? '👑' : p.role === 'cohost' ? '⭐' : p.role === 'speaker' ? '🎤' : '👂';
                row.appendChild(el('span', {}, icon));
                row.appendChild(el('span', { 'class': 'notranslate', translate: 'no' }, p.username || 'Player'));
                if (p.handRaised) row.appendChild(el('span', { title: 'Raised hand' }, '✋'));
                if (p.mutedByMod) row.appendChild(el('span', { title: 'Muted by a host' }, '🔇'));
                if (p.uid !== me) {
                    if (isMod()) {
                        if (p.role === 'listener' && p.handRaised) row.appendChild(btn('Invite to speak', function () { setRole('accept_hand', p.uid); }));
                        else if (p.role === 'listener') row.appendChild(btn('Invite to speak', function () { setRole('invite_speaker', p.uid); }));
                        if (p.role === 'speaker' || p.role === 'cohost') {
                            row.appendChild(btn(p.mutedByMod ? 'Unmute' : 'Mute', function () { modMute(p.uid, !p.mutedByMod); }));
                        }
                        if (p.role === 'speaker') row.appendChild(btn('Move to listeners', function () { setRole('move_to_listener', p.uid); }));
                        if (state.role === 'host' && p.role !== 'cohost') row.appendChild(btn('Make co-host', function () { setRole('make_cohost', p.uid); }));
                        if (state.role === 'host' && p.role === 'cohost') row.appendChild(btn('Remove co-host', function () { setRole('remove_cohost', p.uid); }));
                        if (!(p.role === 'cohost' && state.role !== 'host')) row.appendChild(btn('Remove', function () {
                            call('audioRoomRemove', { roomId: state.roomId, targetUid: p.uid }).catch(function (e) { toast(errText(e)); });
                        }));
                    }
                    row.appendChild(btn('Report', function () { report('speaker', p.uid); }));
                }
                list.appendChild(row);
            });
        controls.textContent = '';
        if (state.role === 'listener') {
            controls.appendChild(btn(mine.handRaised ? 'Lower hand' : '✋ Raise hand', function () {
                call('audioRoomRaiseHand', { roomId: state.roomId, raised: !mine.handRaised }).catch(function (e) { toast(errText(e)); });
            }));
        }
        if (canSpeak()) {
            controls.appendChild(btn(state.micOn ? 'Mute mic' : '🎙️ Turn on mic', toggleMic));
            if (state.role === 'speaker') controls.appendChild(btn('Move to listeners', function () { setRole('move_to_listener', me); }));
        }
        if (isMod()) controls.appendChild(btn('End room', function () {
            call('audioRoomEnd', { roomId: state.roomId }).then(closePanel).catch(function (e) { toast(errText(e)); });
        }));
        controls.appendChild(btn('Report room', function () { report('room'); }));
    }

    function btn(label, onclick) {
        var b = el('button', { type: 'button' }, label);
        b.onclick = onclick;
        return b;
    }
    function setRole(action, targetUid) {
        call('audioRoomSetRole', { roomId: state.roomId, action: action, targetUid: targetUid }).catch(function (e) { toast(errText(e)); });
    }
    function modMute(targetUid, muted) {
        call('audioRoomMute', { roomId: state.roomId, targetUid: targetUid, muted: muted }).catch(function (e) { toast(errText(e)); });
    }
    function report(kind, targetUid) {
        var reason = window.prompt('Report reason: spam, harassment, hate, sexual, scam, violence, self_harm, minor_safety, other', 'other');
        if (!reason) return;
        var note = window.prompt('Anything to add? (optional)') || '';
        call('audioRoomReport', { roomId: state.roomId, kind: kind, targetUid: targetUid, reason: reason.trim(), note: note })
            .then(function () { toast('Thanks. The team will review this report.'); })
            .catch(function (e) { toast(errText(e)); });
    }

    function listen(roomId) {
        stopListening();
        var db = firebase.firestore();
        var room = db.collection('audio_rooms').doc(roomId);
        state.unsubs.push(room.onSnapshot(function (snap) {
            if (snap.exists && (snap.data() || {}).status === 'live' && state.roomId === roomId) ux('room', snap.data() || {});
            if (!snap.exists || (snap.data() || {}).status !== 'live') { if (ux('ended', snap.exists ? (snap.data() || {}) : {})) { closePanel(); return; } toast('This room has ended.'); closePanel(); }
        }, function () {}));
        state.unsubs.push(room.collection('participants').onSnapshot(function (qs) {
            var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
            var parts = {};
            qs.forEach(function (d) { parts[d.id] = Object.assign({ uid: d.id }, d.data() || {}); });
            state.parts = parts;
            var mine = parts[me];
            if (mine && mine.removed) { if (ux('removed')) { closePanel(); return; } toast('You were removed from this room.'); closePanel(); return; }
            if (window.bqAudioRoomUI && mine && mine.role) state.role = mine.role;
            if (state.roomId) ux('participants', parts);
            if (mine && mine.mutedByMod && state.mic) setMicEnabled(false);
            if (mine && mine.role === 'listener' && state.mic) stopMic();
            renderRoom();
            subscribeSpeakers();
        }, function () {}));
        state.unsubs.push(room.collection('reactions').onSnapshot(function (qs) {
            if (ux('reactions', qs)) return;
            var feed = document.getElementById('bqAudioReactionFeed');
            if (!feed) return;
            qs.docChanges().forEach(function (c) {
                if (c.type !== 'added') return;
                var r = c.doc.data() || {};
                var s = el('span', {}, (r.emoji || '') + ' ');
                feed.appendChild(s);
                setTimeout(function () { s.remove(); }, 4000);
            });
        }, function () {}));
    }
    function stopListening() {
        state.unsubs.forEach(function (u) { try { u(); } catch (e) {} });
        state.unsubs = [];
    }

    function startHeartbeat() {
        clearInterval(state.heartbeat);
        // The chat UI sends heartbeats from its single shared timer.
        if (window.bqAudioRoomUI) { state.heartbeat = null; return; }
        state.heartbeat = setInterval(function () {
            if (!state.roomId) return;
            var beatRoom = state.roomId;
            call('audioRoomHeartbeat', { roomId: state.roomId, selfMuted: !state.micOn }).catch(function (e) {
                if (state.roomId === beatRoom) ux('heartbeatError', e);
            });
        }, 25000);
    }

    // Scale cost guard: leave the room after the tab has been hidden for
    // about 2 minutes. Coming back before then cancels the timer.
    var HIDDEN_LEAVE_MS = 120000;
    function onVisibilityChange() {
        if (!state.roomId) return;
        // The chat UI runs its own 2-minute hidden timer and requests host handoff.
        if (window.bqAudioRoomUI) return;
        if (document.hidden) {
            if (state.hiddenTimer) return;
            state.hiddenTimer = setTimeout(function () {
                state.hiddenTimer = null;
                if (document.hidden && state.roomId) { toast('You left the audio room after the tab was in the background.'); leaveRoom(); }
            }, HIDDEN_LEAVE_MS);
        } else if (state.hiddenTimer) {
            clearTimeout(state.hiddenTimer);
            state.hiddenTimer = null;
        }
    }
    if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibilityChange);

    // ---------------------------------------------------------- WebRTC
    function signal(op, extra) {
        return call('audioRoomSignal', Object.assign({ roomId: state.roomId, joinToken: state.joinToken, op: op }, extra || {}));
    }
    function setupPeer() {
        if (state.pc) try { state.pc.close(); } catch (e) {}
        state.pc = new RTCPeerConnection({ iceServers: state.iceServers });
        state.subscribed = {};
        state.subMids = {};
        clearTimeout(state.subRetry);
    }
    function waitIce(pc) {
        if (pc.iceGatheringState === 'complete') return Promise.resolve();
        return new Promise(function (resolve) {
            var t = setTimeout(resolve, 3000);
            pc.addEventListener('icegatheringstatechange', function () {
                if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
            });
        });
    }
    function playTrack(ev) {
        var stream = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
        var a = new Audio();
        a.srcObject = stream;
        a.autoplay = true;
        a.play().catch(function () {});
        var mid = ev.transceiver && ev.transceiver.mid != null ? String(ev.transceiver.mid) : ev.track.id;
        state.audioEls[mid] = a;
        ev.track.addEventListener('ended', function () { dropAudio(mid); });
        ux('track', { track: ev.track, audio: a, stream: stream, transceiver: ev.transceiver || null });
    }
    function dropAudio(mid) {
        var a = state.audioEls[mid];
        if (!a) return;
        try { a.pause(); a.srcObject = null; } catch (e) {}
        delete state.audioEls[mid];
    }
    function isSpeakerNow(u, me) {
        var p = state.parts[u];
        return u !== me && !!p && p.present && !p.removed && (p.role === 'host' || p.role === 'cohost' || p.role === 'speaker');
    }
    // Speakers we pulled who left, stepped down or were removed: stop their
    // audio and close those tracks on the SFU.
    function dropGoneSpeakers() {
        if (!state.pc || !state.roomId) return Promise.resolve();
        var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
        var gone = Object.keys(state.subscribed).filter(function (u) { return !isSpeakerNow(u, me); });
        if (!gone.length) return Promise.resolve();
        gone.forEach(function (u) {
            if (state.subMids[u] != null) dropAudio(state.subMids[u]);
            delete state.subMids[u];
            delete state.subscribed[u];
        });
        return signal('unsubscribe', { speakers: gone }).catch(function () {});
    }

    function toggleMic() {
        if (!state.mic) return startMic();
        if (state.micOn) { setMicEnabled(false); return; }
        var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
        if ((state.parts[me] || {}).mutedByMod) { toast('A host muted you.'); return; }
        setMicEnabled(true);
    }
    function setMicEnabled(on) {
        if (!state.mic) return;
        state.mic.getAudioTracks().forEach(function (t) { t.enabled = !!on; });
        state.micOn = !!on;
        renderRoom();
    }
    function stopMic() {
        if (state.mic) state.mic.getTracks().forEach(function (t) { t.stop(); });
        state.mic = null;
        state.micOn = false;
        if (state.publishedMid) signal('close').catch(function () {});
        state.publishedMid = null;
    }
    function startMic() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('This browser cannot use the microphone.'); return Promise.resolve(); }
        var startingRoom = state.roomId, startingPc = state.pc;
        if (window.bqAudioRoomUI) {
            if (uxStartingMic) return Promise.resolve();
            uxStartingMic = true;
        }
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(function (stream) {
            if (window.bqAudioRoomUI) {
                var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
                var mine = state.parts[me] || {};
                if (!state.roomId || state.roomId !== startingRoom || state.pc !== startingPc || !canSpeak() || mine.mutedByMod) {
                    stream.getTracks().forEach(function (t) { t.stop(); });
                    return;
                }
            }
            state.mic = stream;
            var pc = state.pc;
            pc.ontrack = playTrack;
            var tx = pc.addTransceiver(stream.getAudioTracks()[0], { direction: 'sendonly', streams: [stream] });
            return pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); })
                .then(function () { return waitIce(pc); })
                .then(function () {
                    return signal('publish', {
                        sessionDescription: { type: 'offer', sdp: pc.localDescription.sdp },
                        tracks: [{ location: 'local', mid: tx.mid, kind: 'audio' }]
                    });
                }).then(function (r) {
                    state.publishedMid = tx.mid;
                    if (r && r.sessionDescription) return pc.setRemoteDescription(r.sessionDescription);
                }).then(function () { state.micOn = true; renderRoom(); });
        }).catch(function (e) {
            if (window.bqAudioRoomUI) {
                if (state.roomId !== startingRoom || state.pc !== startingPc) return;
                stopMic();
                ux('micError', e);
                return;
            }
            stopMic(); toast(errText(e));
        }).then(function () { uxStartingMic = false; });
    }

    function subscribeSpeakers() {
        if (!state.pc || !state.roomId) return Promise.resolve();
        var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
        if (state.subscribing) { state.subAgain = true; return Promise.resolve(); }
        var want = Object.keys(state.parts).filter(function (u) {
            return isSpeakerNow(u, me) && !state.subscribed[u];
        });
        if (!want.length) return dropGoneSpeakers();
        state.subscribing = true;
        var pc = state.pc;
        pc.ontrack = playTrack;
        return dropGoneSpeakers().then(function () { return signal('subscribe', { speakers: want }); }).then(function (r) {
            // Only speakers whose track was really pulled count as subscribed;
            // one who has not published yet is retried below.
            var got = (r && Array.isArray(r.speakers)) ? r.speakers : [];
            got.forEach(function (x) { if (x && x.uid) { state.subscribed[x.uid] = true; state.subMids[x.uid] = String(x.mid); } });
            if (!r || !r.sessionDescription || !got.length) return;
            ux('subscribed', { pc: pc, want: got.map(function (x) { return x.uid; }), tracks: r.tracks || [] });
            return pc.setRemoteDescription(r.sessionDescription).then(function () { return pc.createAnswer(); })
                .then(function (ans) { return pc.setLocalDescription(ans); })
                .then(function () { return signal('renegotiate', { sessionDescription: { type: 'answer', sdp: pc.localDescription.sdp } }); });
        }).catch(function () {}).then(function () {
            state.subscribing = false;
            var again = state.subAgain;
            state.subAgain = false;
            var missing = Object.keys(state.parts).some(function (u) { return isSpeakerNow(u, me) && !state.subscribed[u]; });
            clearTimeout(state.subRetry);
            if (again) return subscribeSpeakers();
            // A speaker who has not published yet causes no roster change, so
            // check again shortly until their track shows up.
            if (missing && state.roomId) state.subRetry = setTimeout(function () { subscribeSpeakers(); }, 3000);
        });
    }

    function leaveRoom() {
        var id = state.roomId;
        closePanel();
        if (id) call('audioRoomLeave', { roomId: id }).catch(function () {});
    }
    function closePanel() {
        ux('closing');
        stopListening();
        clearInterval(state.heartbeat);
        clearTimeout(state.subRetry);
        if (state.hiddenTimer) { clearTimeout(state.hiddenTimer); state.hiddenTimer = null; }
        stopMic();
        if (state.pc) try { state.pc.close(); } catch (e) {}
        state.pc = null;
        Object.keys(state.audioEls).forEach(function (k) { try { state.audioEls[k].pause(); } catch (e) {} });
        state.audioEls = {};
        state.indicatorText = null;
        state.roomId = null;
        state.role = null;
        state.joinToken = null;
        var p = document.getElementById('bqAudioRoomPanel');
        if (p) p.remove();
        renderStrip();
    }

    // Speed (Dec 31): global-chat.js loads this file the first time the chat
    // view is drawn and calls onChatShown() on every later draw, so there is no
    // body-wide MutationObserver and no audioRoomStatus call for players who
    // never open chat.
    function onChatShown() {
        if (ux('status')) return;
        if (!document.getElementById('globalChatMessages')) return;
        if (document.getElementById('bqAudioRoomsStrip')) return;
        if (state.status) renderStrip(); else refreshStatus();
    }
    var authHooked = false;
    function boot() {
        if (window.bqAudioChatEntry) return;
        if (!authHooked && window.firebase && firebase.auth) {
            authHooked = true;
            // onAuthStateChanged fires once right away, which does the first refresh.
            firebase.auth().onAuthStateChanged(function () { state.status = null; refreshStatus(); });
        } else {
            onChatShown();
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

    window.bqAudioRooms = { refresh: refreshStatus, join: joinRoom, onChatShown: onChatShown, _state: state };
    if (window.bqAudioChatEntry) {
        window.bqAudioRooms.ui = {
            call: call, state: state, canSpeak: canSpeak, isMod: isMod,
            leave: leaveRoom, close: closePanel, toggleMic: toggleMic, stopMic: stopMic,
            setRole: setRole, modMute: modMute,
            agree: function (action) { return askAgree(action); },
            joinHostStart: function (roomId) { return joinRoom(roomId, true); },
            cancelJoin: function () {
                if (uxJoin) {
                    uxJoin.canceled = true;
                    var pending = document.getElementById('bqAudioAgree');
                    if (pending && state.roomId == null) {
                        var no = document.getElementById('bqAudioAgreeNo');
                        if (no) no.click();
                    }
                }
            },
            isJoining: function () { return !!uxJoin; }
        };
    }
})();
