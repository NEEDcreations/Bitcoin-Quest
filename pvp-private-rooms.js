// © 2024-2026 603BTC LLC. All rights reserved.
// This code is proprietary. See LICENSE file. Do not copy or redistribute.
// =============================================
// Private PvP rooms (Premium perk)
// - Opening a room needs Premium; the server decides (pvpRoomCreate).
// - Anyone signed in can join with the invite link (#pvp-room/CODE) or code.
// - Chat, kicks, reports and leaving all go through server callables.
//   Every name and message is set with textContent, never as HTML.
// =============================================
(function () {
    'use strict';
    if (window._bqPvpRooms) return;
    window._bqPvpRooms = true;

    // Must match the pvp.js pin in index.html (tests/test-premium-perks.js).
    var PVP_SRC = 'pvp.js?v=20261230_v2902';
    var REASONS = [['spam', 'Spam'], ['scam', 'Scam'], ['harassment', 'Harassment'], ['inappropriate', 'Inappropriate'], ['impersonation', 'Impersonation'], ['cheating', 'Cheating'], ['other', 'Other']];
    var state = { roomId: null, room: null, unsubRoom: null, unsubMsgs: null };

    function call(name, data) {
        if (typeof firebase === 'undefined' || !firebase.functions) return Promise.reject(new Error('offline'));
        return firebase.functions().httpsCallable(name)(data || {}).then(function (r) { return r && r.data; });
    }
    function toast(msg) { if (typeof showToast === 'function') showToast(msg); }
    function errText(e) { return (e && e.message) ? String(e.message).slice(0, 200) : 'Something went wrong. Try again.'; }
    function reasonOf(e) { return (e && e.details && e.details.reason) || ''; }
    function me() { try { return firebase.auth().currentUser; } catch (e) { return null; } }
    function el(tag, css, text) {
        var n = document.createElement(tag);
        if (css) n.style.cssText = css;
        if (text != null) n.textContent = text;
        return n;
    }
    function btn(label, onClick, primary) {
        var b = el('button', 'min-height:44px;padding:10px 14px;border-radius:10px;font-weight:800;font-size:0.85rem;cursor:pointer;font-family:inherit;' +
            (primary ? 'background:var(--accent,#f7931a);color:#fff;border:none;' : 'background:none;color:var(--text,#eee);border:1px solid var(--border,#333);'), label);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    // ---- Ranked vs unranked (Phil, Dec 20, 2026) ----
    // Fail closed: only ranked === true is Ranked.
    function isRanked(r) { return !!r && r.ranked === true; }
    function myAgreedSafe(r, myUid) {
        var a = r && r.modeChoices && r.modeChoices[myUid];
        return !!a && a.agreed === true && a.ranked === true && Number(a.version) === (Number(r.modeVersion) || 0)
            && Date.now() - (Number(a.atMs) || 0) <= 2 * 60 * 1000;
    }
    function modeBadge(r) {
        var ranked = isRanked(r);
        var b = el('span', 'display:inline-block;padding:4px 10px;border-radius:999px;font-size:0.72rem;font-weight:900;letter-spacing:0.5px;' +
            (ranked ? 'background:rgba(247,147,26,0.18);border:1px solid var(--accent,#f7931a);color:var(--accent,#f7931a);'
                    : 'background:rgba(148,163,184,0.15);border:1px solid #64748b;color:#cbd5e1;'),
            ranked ? '🏆 RANKED (Leaderboard)' : '🎮 UNRANKED (Casual)');
        b.className = 'bqRoomModeBadge';
        b.setAttribute('data-mode', ranked ? 'ranked' : 'unranked');
        b.title = ranked ? 'Counts on the PvP leaderboard once both players agree' : 'Casual: does not count on the leaderboard';
        return b;
    }
    function modeChoice(initial) {
        // Segmented choice for the host. Default: Unranked.
        var pick = initial === true;
        var wrap = el('div', 'margin-bottom:12px;');
        wrap.setAttribute('role', 'radiogroup');
        wrap.setAttribute('aria-label', 'Match type');
        wrap.appendChild(el('div', 'color:var(--text-muted,#aaa);font-size:0.75rem;font-weight:800;margin-bottom:6px;', 'Match type'));
        wrap.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.72rem;margin-bottom:6px;', 'Private room battles give no XP, badges or other rewards. Ranked only means the result counts on the PvP leaderboard.'));
        var row = el('div', 'display:flex;gap:8px;');
        var opts = [];
        [[false, '🎮 Unranked', 'Casual, not on the leaderboard'], [true, '🏆 Ranked', 'Counts on the PvP leaderboard']].forEach(function (o) {
            var b = el('button', 'flex:1;min-height:52px;padding:8px;border-radius:10px;cursor:pointer;font-family:inherit;font-weight:800;font-size:0.85rem;');
            b.type = 'button';
            b.setAttribute('role', 'radio');
            b.setAttribute('data-mode', o[0] ? 'ranked' : 'unranked');
            b.appendChild(el('div', '', o[1]));
            b.appendChild(el('div', 'font-size:0.68rem;font-weight:600;opacity:0.85;margin-top:2px;', o[2]));
            b.addEventListener('click', function () { pick = o[0]; paint(); });
            opts.push([o[0], b]);
            row.appendChild(b);
        });
        function paint() {
            opts.forEach(function (p) {
                var on = p[0] === pick;
                p[1].setAttribute('aria-checked', on ? 'true' : 'false');
                p[1].style.border = on ? '2px solid var(--accent,#f7931a)' : '1px solid var(--border,#333)';
                p[1].style.background = on ? 'rgba(247,147,26,0.15)' : 'var(--card-bg,#1a1a2e)';
                p[1].style.color = on ? 'var(--accent,#f7931a)' : 'var(--text,#eee)';
            });
        }
        paint();
        wrap.appendChild(row);
        return { el: wrap, get: function () { return pick; } };
    }

    function stopListeners() {
        if (state.unsubRoom) { state.unsubRoom(); state.unsubRoom = null; }
        if (state.unsubMsgs) { state.unsubMsgs(); state.unsubMsgs = null; }
    }
    function closeOverlay() {
        stopListeners();
        var o = document.getElementById('bqPvpRoomsOverlay');
        if (o) o.remove();
    }
    function overlay() {
        closeOverlay();
        var o = el('div', 'position:fixed;inset:0;z-index:100003;background:var(--bg,#0a0a1a);overflow-y:auto;display:flex;justify-content:center;');
        o.id = 'bqPvpRoomsOverlay';
        o.setAttribute('role', 'dialog');
        o.setAttribute('aria-label', 'Private PvP rooms');
        var box = el('div', 'width:100%;max-width:560px;padding:16px;box-sizing:border-box;');
        var top = el('div', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;');
        top.appendChild(el('div', 'color:var(--heading,#fff);font-weight:900;font-size:1.05rem;', '🔒 Private PvP rooms'));
        top.appendChild(btn('✕ Close', closeOverlay));
        box.appendChild(top);
        o.appendChild(box);
        document.body.appendChild(o);
        return box;
    }

    function ensureSignedIn() {
        if (me()) return Promise.resolve(me());
        if (typeof firebase === 'undefined' || !firebase.auth) return Promise.reject(new Error('offline'));
        // Joining is free: a guest session is enough to battle (not to chat).
        return firebase.auth().signInAnonymously().then(function (c) { return c.user; });
    }

    // ---- Home: open or join ----
    function openHome(prefillCode) {
        var box = overlay();
        box.appendChild(el('div', 'color:var(--text-muted,#aaa);font-size:0.85rem;line-height:1.5;margin-bottom:14px;',
            'Battle friends in your own room. Opening a room is a Premium perk. Joining is free for anyone with the invite link or code.'));
        var mode = modeChoice(false);
        box.appendChild(mode.el);
        var create = btn('Open a private room', function () {
            create.disabled = true;
            call('pvpRoomCreate', { ranked: mode.get() === true }).then(function (v) { showRoom(v.roomId); })
                .catch(function (e) {
                    create.disabled = false;
                    if (reasonOf(e) === 'not_premium') {
                        toast('🔒 Opening a room is a Premium perk. You can still join with a code.');
                        if (typeof window.bqOpenPremium === 'function') window.bqOpenPremium();
                    } else toast('⚠️ ' + errText(e));
                });
        }, true);
        create.style.width = '100%';
        create.style.marginBottom = '16px';
        box.appendChild(create);
        // Phil, Dec 30 (option A): opening a room is paid Premium only (not a
        // free trial or referral week). The server decides with the same
        // paid-only perk check as streak freezes and flair, reported as
        // getPremiumStatus().premiumPerks.eligible. Disable the button when the
        // server says not eligible; if the status can't be read, leave it and
        // let the server refuse.
        call('getPremiumStatus', {}).then(function (st) {
            if (st && st.deferredPerksOpen === true && st.premiumPerks && st.premiumPerks.eligible !== true) {
                create.disabled = true;
                create.textContent = '🔒 Paid Premium opens private rooms';
                create.setAttribute('aria-disabled', 'true');
            }
        }).catch(function () {});

        var row = el('div', 'display:flex;gap:8px;');
        var input = el('input', 'flex:1;min-height:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--border,#333);background:var(--input-bg,#111);color:var(--text,#eee);font-family:monospace;font-size:1rem;text-transform:uppercase;');
        input.placeholder = 'Room code';
        input.maxLength = 12;
        input.setAttribute('aria-label', 'Room code');
        input.autocomplete = 'off';
        if (prefillCode) input.value = prefillCode;
        row.appendChild(input);
        row.appendChild(btn('Join', function () { joinCode(input.value); }, true));
        box.appendChild(row);
        if (prefillCode) joinCode(prefillCode);
    }

    function joinCode(code) {
        var c = String(code || '').trim();
        if (!c) { toast('Type a room code first'); return; }
        ensureSignedIn().then(function () {
            var name = '';
            try { name = localStorage.getItem('btc_username') || ''; } catch (e) { name = ''; }
            return call('pvpRoomJoin', { code: c, name: name });
        }).then(function (v) { showRoom(v.roomId); })
            .catch(function (e) { toast('⚠️ ' + errText(e)); });
    }

    // ---- Room ----
    function showRoom(roomId) {
        if (typeof roomId !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(roomId)) return;
        var box = overlay();
        state.roomId = roomId;
        var head = el('div', 'background:var(--card-bg,#1a1a2e);border:1px solid var(--border,#333);border-radius:14px;padding:12px;margin-bottom:12px;');
        var title = el('div', 'color:var(--heading,#fff);font-weight:800;margin-bottom:6px;', 'Private room');
        var codeLine = el('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;');
        var codeEl = el('span', 'font-family:monospace;font-size:1.1rem;color:var(--accent,#f7931a);letter-spacing:2px;', '');
        var copy = btn('Copy invite link', function () {
            var url = state.room ? 'https://bitcoineducation.quest/#pvp-room/' + state.room.code : '';
            if (url && navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast('📋 Invite link copied'); }).catch(function () {});
        });
        codeLine.appendChild(codeEl);
        codeLine.appendChild(copy);
        var info = el('div', 'color:var(--text-faint,#888);font-size:0.75rem;margin-top:6px;', '');
        var modeRow = el('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;');
        modeRow.id = 'bqRoomModeRow';
        head.appendChild(title); head.appendChild(codeLine); head.appendChild(info); head.appendChild(modeRow);
        var noRewardNote = el('div', 'color:var(--text-faint,#888);font-size:0.72rem;margin-top:6px;', 'Private room battles give no XP, badges or other rewards. Ranked only counts on the PvP leaderboard: the first 3 ranked battles per pair of players each day.');
        noRewardNote.id = 'bqRoomNoRewardNote';
        head.appendChild(noRewardNote);
        box.appendChild(head);

        var actions = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;');
        actions.appendChild(btn('⚔️ Battle someone here', function () {
            var r = state.room;
            var myUid = (me() || {}).uid;
            if (isRanked(r) && !myAgreedSafe(r, myUid)) {
                var go = window.confirm('This room is RANKED: results count on the PvP leaderboard. Play ranked?\n\nOK = agree to Ranked. Cancel = stay in the room.');
                if (!go) return;
                call('pvpRoomAgreeMode', { roomId: roomId, agree: true, ranked: true, modeVersion: Number(r.modeVersion) || 0 })
                    .then(function () { startBattle(roomId); })
                    .catch(function (e) { toast('⚠️ ' + errText(e)); });
                return;
            }
            startBattle(roomId);
        }, true));
        actions.appendChild(btn('🚩 Report room', function () { openReport(null, null); }));
        var leave = btn('Leave', function () {
            call('pvpRoomLeave', { roomId: roomId }).then(function () { closeOverlay(); toast('Left the room'); }).catch(function (e) { toast('⚠️ ' + errText(e)); });
        });
        actions.appendChild(leave);
        var closeBtn = btn('Close room', function () {
            if (!window.confirm('Close this room for everyone?')) return;
            call('pvpRoomClose', { roomId: roomId }).then(function () { closeOverlay(); toast('Room closed'); }).catch(function (e) { toast('⚠️ ' + errText(e)); });
        });
        closeBtn.style.display = 'none';
        actions.appendChild(closeBtn);
        box.appendChild(actions);

        var agreeEl = el('div', 'display:none;background:var(--card-bg,#1a1a2e);border:1px solid var(--accent,#f7931a);border-radius:12px;padding:10px;margin-bottom:12px;');
        agreeEl.id = 'bqRoomAgreeBox';
        box.appendChild(agreeEl);
        function myAgreed(r, myUid) {
            var a = r && r.modeChoices && r.modeChoices[myUid];
            return !!a && a.agreed === true && a.ranked === true && Number(a.version) === (Number(r.modeVersion) || 0)
                && Date.now() - (Number(a.atMs) || 0) <= 2 * 60 * 1000;
        }
        function renderMode(r, myUid) {
            modeRow.textContent = '';
            modeRow.appendChild(modeBadge(r));
            modeRow.appendChild(el('span', 'color:var(--text-faint,#888);font-size:0.72rem;',
                isRanked(r) ? 'Counts on the PvP leaderboard (both players must agree)' : 'Casual: does not count on the leaderboard'));
            if (r.ownerUid === myUid) {
                var sw = btn(isRanked(r) ? 'Switch to Unranked' : 'Switch to Ranked', function () {
                    sw.disabled = true;
                    call('pvpRoomSetMode', { roomId: roomId, ranked: !isRanked(r) })
                        .then(function () { toast(isRanked(r) ? 'Room is now Unranked' : 'Room is now Ranked. Both players must agree.'); })
                        .catch(function (e) { toast('⚠️ ' + errText(e)); })
                        .then(function () { sw.disabled = false; });
                });
                sw.className = 'bqRoomModeSwitch';
                sw.style.minHeight = '36px';
                sw.style.padding = '6px 10px';
                sw.style.fontSize = '0.75rem';
                modeRow.appendChild(sw);
            }
            agreeEl.textContent = '';
            if (!isRanked(r)) { agreeEl.style.display = 'none'; return; }
            agreeEl.style.display = 'block';
            if (myAgreed(r, myUid)) {
                agreeEl.appendChild(el('div', 'color:#22c55e;font-size:0.8rem;font-weight:800;', '✅ You agreed to Ranked. Battles you start in the next 2 minutes count on the leaderboard if your opponent agreed too.'));
            } else {
                agreeEl.appendChild(el('div', 'color:var(--text,#eee);font-size:0.8rem;margin-bottom:8px;', 'This room is RANKED. Agree before you battle, or battles here stay Unranked.'));
                var ag = btn('Agree to Ranked', function () {
                    ag.disabled = true;
                    call('pvpRoomAgreeMode', { roomId: roomId, agree: true, ranked: true, modeVersion: Number(r.modeVersion) || 0 })
                        .catch(function (e) { toast('⚠️ ' + errText(e)); ag.disabled = false; });
                }, true);
                ag.className = 'bqRoomAgreeBtn';
                agreeEl.appendChild(ag);
            }
        }

        var membersEl = el('div', 'display:flex;flex-direction:column;gap:6px;margin-bottom:12px;');
        box.appendChild(el('div', 'font-size:0.7rem;color:var(--accent,#f7931a);font-weight:800;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;', 'Players'));
        box.appendChild(membersEl);
        // Host only: players this host banned, by display name, each with Unban.
        var bansEl = el('div', 'display:none;flex-direction:column;gap:6px;margin-bottom:12px;');
        box.appendChild(bansEl);
        // Loaded once when the panel opens, then after a kick or unban. Not on
        // every room snapshot, so an active room cannot use up the ban budget.
        var bansRequested = false;
        function renderBans(list) {
            bansEl.textContent = '';
            if (!list || !list.length) { bansEl.style.display = 'none'; return; }
            bansEl.style.display = 'flex';
            bansEl.appendChild(el('div', 'color:var(--text-muted,#aaa);font-size:0.75rem;font-weight:700;', 'Removed players (banned from your rooms)'));
            list.forEach(function (b) {
                var row = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px dashed var(--border,#333);border-radius:10px;');
                row.appendChild(el('span', 'color:var(--text,#eee);font-size:0.85rem;', b.name || 'Bitcoiner'));
                row.appendChild(btn('Unban', function () {
                    call('pvpRoomUnban', { uid: b.uid }).then(function () {
                        toast('Unbanned ' + (b.name || 'player'));
                        loadBans();
                    }).catch(function (e) { toast('⚠️ ' + errText(e)); });
                }));
                bansEl.appendChild(row);
            });
        }
        function loadBans() {
            bansRequested = true;
            call('pvpRoomListBans', {}).then(function (v) { renderBans(v && v.banned); }).catch(function () {});
        }

        box.appendChild(el('div', 'font-size:0.7rem;color:var(--accent,#f7931a);font-weight:800;text-transform:uppercase;letter-spacing:1px;margin:6px 0;', 'Room chat'));
        var list = el('div', 'background:var(--card-bg,#1a1a2e);border:1px solid var(--border,#333);border-radius:12px;padding:10px;min-height:160px;max-height:40vh;overflow-y:auto;display:flex;flex-direction:column;gap:6px;');
        list.setAttribute('aria-live', 'polite');
        box.appendChild(list);
        var form = el('form', 'display:flex;gap:8px;margin-top:8px;');
        var input = el('input', 'flex:1;min-height:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--border,#333);background:var(--input-bg,#111);color:var(--text,#eee);font-family:inherit;');
        input.maxLength = 280;
        input.placeholder = 'Message the room';
        input.setAttribute('aria-label', 'Message the room');
        form.appendChild(input);
        form.appendChild(btn('Send', function () {}, true));
        form.lastChild.type = 'submit';
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var t = input.value;
            if (!t.trim()) return;
            input.value = '';
            call('pvpRoomSendMessage', { roomId: roomId, text: t }).catch(function (e) {
                if (reasonOf(e) !== 'seed_blocked') input.value = t;
                toast('⚠️ ' + errText(e));
            });
        });
        var u = me();
        if (u && u.isAnonymous) {
            box.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.75rem;margin-top:8px;', 'Guests can battle here. Sign in to chat.'));
        } else box.appendChild(form);
        box.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.7rem;margin-top:8px;line-height:1.4;', 'Never share a recovery phrase. Messages that contain one are blocked and the account is locked. Reports go to moderators with the room\u2019s recent messages.'));

        var db = firebase.firestore();
        var roomRef = db.collection('pvp_private_rooms').doc(roomId);
        state.unsubRoom = roomRef.onSnapshot(function (snap) {
            if (!snap.exists) return;
            var r = snap.data() || {};
            state.room = r;
            var myUid = (me() || {}).uid;
            if ((r.memberUids || []).indexOf(myUid) === -1 || r.status !== 'open' || Number(r.expiresAtMs) <= Date.now()) {
                closeOverlay();
                toast(r.status !== 'open' || Number(r.expiresAtMs) <= Date.now() ? 'This room is closed' : 'You are no longer in this room');
                return;
            }
            title.textContent = (r.ownerName ? r.ownerName + '\u2019s room' : 'Private room');
            codeEl.textContent = r.code || '';
            info.textContent = (r.memberUids || []).length + ' / ' + (r.maxMembers || 8) + ' players · closes ' + new Date(r.expiresAtMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
            closeBtn.style.display = r.ownerUid === myUid ? '' : 'none';
            renderMode(r, myUid);
            if (r.ownerUid === myUid) { if (!bansRequested) loadBans(); } else renderBans([]);
            membersEl.textContent = '';
            (r.memberUids || []).forEach(function (uid) {
                var m = (r.members || {})[uid] || {};
                var row = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--border,#333);border-radius:10px;');
                row.appendChild(el('span', 'color:var(--text,#eee);font-size:0.85rem;', (uid === r.ownerUid ? '👑 ' : '') + (m.name || 'Bitcoiner') + (uid === myUid ? ' (you)' : '')));
                if (uid !== myUid) {
                    var right = el('span', 'display:flex;gap:6px;');
                    right.appendChild(btn('Report', function () { openReport(uid, null); }));
                    if (r.ownerUid === myUid) right.appendChild(btn('Remove', function () {
                        call('pvpRoomKick', { roomId: roomId, uid: uid }).then(function () { loadBans(); }).catch(function (e) { toast('⚠️ ' + errText(e)); });
                    }));
                    row.appendChild(right);
                }
                membersEl.appendChild(row);
            });
        }, function () { closeOverlay(); toast('⚠️ Could not open this room'); });
        state.unsubMsgs = roomRef.collection('messages').orderBy('createdAtMs', 'desc').limit(50).onSnapshot(function (qs) {
            var myUid = (me() || {}).uid;
            var docs = qs.docs.slice().reverse();
            list.textContent = '';
            if (!docs.length) list.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.8rem;', 'No messages yet. Say gm!'));
            docs.forEach(function (d) {
                var m = d.data() || {};
                var row = el('div', 'display:flex;gap:6px;align-items:flex-start;');
                var text = el('div', 'flex:1;font-size:0.85rem;color:var(--text,#eee);word-break:break-word;');
                text.appendChild(el('b', 'color:var(--accent,#f7931a);', (m.name || 'Bitcoiner') + ': '));
                text.appendChild(document.createTextNode(String(m.text || '')));
                row.appendChild(text);
                if (m.uid && m.uid !== myUid) {
                    var flag = el('button', 'background:none;border:none;cursor:pointer;font-size:0.8rem;min-width:32px;min-height:32px;', '🚩');
                    flag.type = 'button';
                    flag.setAttribute('aria-label', 'Report this message');
                    flag.addEventListener('click', function () { openReport(m.uid, d.id); });
                    row.appendChild(flag);
                }
                list.appendChild(row);
            });
            list.scrollTop = list.scrollHeight;
        }, function () {});
    }

    function openReport(reportedUid, messageId) {
        if (!state.roomId) return;
        var box = el('div', 'position:fixed;inset:0;z-index:100004;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;padding:16px;');
        var card = el('div', 'background:var(--card-bg,#1a1a2e);border:1px solid var(--border,#333);border-radius:14px;padding:16px;max-width:360px;width:100%;');
        card.appendChild(el('div', 'color:var(--heading,#fff);font-weight:800;margin-bottom:8px;', messageId ? 'Report this message' : (reportedUid ? 'Report this player' : 'Report this room')));
        card.appendChild(el('div', 'color:var(--text-muted,#aaa);font-size:0.8rem;margin-bottom:10px;', 'Moderators will see the room\u2019s recent messages.'));
        REASONS.forEach(function (r) {
            var b = btn(r[1], function () {
                box.remove();
                call('pvpRoomReport', { roomId: state.roomId, reason: r[0], reportedUid: reportedUid || undefined, messageId: messageId || undefined })
                    .then(function () { toast('🚩 Report sent. Thank you.'); })
                    .catch(function (e) { toast('⚠️ ' + errText(e)); });
            });
            b.style.width = '100%';
            b.style.marginBottom = '6px';
            card.appendChild(b);
        });
        card.appendChild(btn('Cancel', function () { box.remove(); }));
        box.appendChild(card);
        document.body.appendChild(box);
    }

    function loadPvp() {
        if (typeof window.pvpEnterRoomBattle === 'function') return Promise.resolve();
        return new Promise(function (resolve, reject) {
            var existing = document.querySelector('script[src="' + PVP_SRC + '"]');
            var s = existing || document.createElement('script');
            var done = function () { if (typeof window.pvpEnterRoomBattle === 'function') resolve(); else reject(new Error('PvP did not load')); };
            if (existing) { setTimeout(done, 300); return; }
            s.src = PVP_SRC;
            s.async = true;
            s.onload = done;
            s.onerror = function () { reject(new Error('PvP did not load')); };
            document.head.appendChild(s);
        });
    }
    function startBattle(roomId) {
        loadPvp().then(function () {
            closeOverlay();
            window.pvpEnterRoomBattle(roomId);
        }).catch(function () { toast('⚠️ Could not start PvP. Try again.'); });
    }

    function routeHash() {
        var m = String(location.hash || '').match(/^#pvp-room\/([A-Za-z0-9-]{8,12})$/);
        if (!m) return;
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
        var go = function () { openHome(m[1].toUpperCase()); };
        if (typeof firebase !== 'undefined' && firebase.auth) {
            var off = firebase.auth().onAuthStateChanged(function () { off(); go(); });
        } else setTimeout(go, 1500);
    }

    window.bqOpenPvpRooms = function () { openHome(''); };
    window.bqPvpRoomsReturn = function (roomId) { setTimeout(function () { showRoom(roomId); }, 50); };
    window.addEventListener('hashchange', routeHash);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', routeHash);
    else routeHash();
})();
