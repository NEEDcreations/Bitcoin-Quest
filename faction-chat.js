// faction-chat.js: Faction Chats (Jan 3, 2027 launch).
// Adds Cyber Hornets and Honey Badgers channels to the Global Chat dropdown.
// A player sees only their own faction's chat (admins see both). Every write
// (send, react, delete, pin, Leader and Officer picks) goes through the
// factionChatAction callable; Firestore rules deny all client writes and gate
// reads by the faction on the player's profile. Player text is set with
// textContent only; links render only on messages the server marked linksOk
// (sent by that month's Leader or an Officer, or an admin) and only as https.
(function () {
    'use strict';
    if (window.bqFactionChat) return;

    var LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 00:00 ET
    var MSG_MAX = 300;
    var OFFICERS_MIN = 2;
    var OFFICERS_MAX = 5;
    var FACTIONS = {
        cyber_hornets: { label: '\u{1F41D} Cyber Hornets', short: 'Cyber Hornets' },
        honey_badgers: { label: '\u{1F9A1} Honey Badgers', short: 'Honey Badgers' },
    };
    var ORDER = ['cyber_hornets', 'honey_badgers'];
    var QUICK_REACTS = ['\u{1F44D}', '\u{1F525}', '\u{1F602}', '\u{1F9E1}', '\u26A1', '\u{1F389}'];
    var ROLE_BADGE = { admin: '\u{1F6E1}\uFE0F Admin', leader: '\u{1F451} Leader', officer: '\u2B50 Officer' };
    var ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
    var UID_RE = /^[A-Za-z0-9:_-]{4,128}$/;

    // Staging and local hosts preview before launch. Every other host, including
    // the live bitcoin-quest.pages.dev mirror and its subdomains, waits for
    // Jan 3 (the server and firestore.rules enforce the same gate).
    function previewHost() {
        var h = String((window.location && location.hostname) || '').toLowerCase();
        if (h === 'localhost' || h === '127.0.0.1') return true;
        if (h === 'dev.bitcoineducation.quest') return true;
        if (h === 'bq-staging.pages.dev' || /\.bq-staging\.pages\.dev$/.test(h)) return true;
        if (h === 'bitcoin-quest-staging.web.app' || h === 'bitcoin-quest-staging.firebaseapp.com') return true;
        return false;
    }
    function isAdmin() { return window._isAdminClaim === true; }
    function launchOpen() { return Date.now() >= LAUNCH_MS || isAdmin() || previewHost(); }
    function fauth() { return (typeof auth !== 'undefined' && auth) ? auth : (window.firebase && firebase.auth ? firebase.auth() : null); }
    function fdb() { return (typeof db !== 'undefined' && db) ? db : (window.firebase && firebase.firestore ? firebase.firestore() : null); }
    function me() { var a = fauth(); return a && a.currentUser && !a.currentUser.isAnonymous ? a.currentUser : null; }
    function myFaction() {
        var cu = (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null;
        var f = cu && typeof cu.faction === 'string' ? cu.faction : '';
        return Object.prototype.hasOwnProperty.call(FACTIONS, f) ? f : '';
    }
    // Channels this player may open now: own faction only; admins both.
    function channels() {
        if (!launchOpen() || !me()) return [];
        if (isAdmin()) return ORDER.slice();
        var f = myFaction();
        return f ? [f] : [];
    }
    function canOpen(f) { return channels().indexOf(f) !== -1; }

    var st = { faction: '', pane: null, surface: '', unsub: null, pinUnsub: null, msgs: [], pin: null, status: null, replyTo: null, busy: false, managing: false, picks: {}, leaderPanel: false, leaderData: null, leaderBusy: false, deletedPanel: false, deletedData: null };

    function el(tag, attrs, text) {
        var n = document.createElement(tag);
        if (attrs) Object.keys(attrs).forEach(function (k) {
            if (k === 'style') n.style.cssText = attrs[k];
            else if (k === 'class') n.className = attrs[k];
            else n.setAttribute(k, attrs[k]);
        });
        if (text != null) n.textContent = String(text);
        return n;
    }
    function nameEl(name) {
        return el('span', { class: 'notranslate', translate: 'no', style: 'font-weight:800;color:var(--heading);font-size:0.78rem;overflow-wrap:anywhere;' }, name || 'Player');
    }
    function smallBtn(label, title, onClick) {
        var b = el('button', { type: 'button', title: title, 'aria-label': title, style: 'background:none;border:none;color:var(--text-faint);font-size:0.72rem;cursor:pointer;padding:2px 4px;font-family:inherit;' }, label);
        b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); onClick(); });
        return b;
    }
    function toast(msg) {
        if (typeof window.showToast === 'function') window.showToast(msg);
        else if (typeof showToast === 'function') showToast(msg);
    }
    function seedMask(t) { return typeof window.bqSeedMask === 'function' ? window.bqSeedMask(t) : t; }

    function call(action, payload) {
        var body = Object.assign({ action: action }, payload || {});
        return firebase.functions().httpsCallable('factionChatAction')(body).then(function (res) {
            return (res && res.data) || {};
        }, function (err) {
            toast('\u26A0\uFE0F ' + ((err && err.message) || 'Faction chat action failed.'));
            return null;
        });
    }

    // https-only link text for linksOk messages; everything else is plain text.
    function appendText(parent, text, linksOk) {
        var s = seedMask(String(text || ''));
        if (!linksOk) { parent.appendChild(document.createTextNode(s)); return; }
        var re = /https:\/\/[^\s<>"'\x60]+/g;
        var last = 0;
        var m;
        while ((m = re.exec(s))) {
            var raw = m[0].replace(/[),.!?;:]+$/, '');
            if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
            var ok = false;
            try { ok = new URL(raw).protocol === 'https:'; } catch (e) { ok = false; }
            if (ok) {
                var a = el('a', { href: raw, target: '_blank', rel: 'noopener noreferrer nofollow ugc', style: 'color:var(--accent);text-decoration:underline;overflow-wrap:anywhere;' }, raw);
                parent.appendChild(a);
            } else {
                parent.appendChild(document.createTextNode(raw));
            }
            last = m.index + raw.length;
            re.lastIndex = last;
        }
        if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
    }

    function lead() { return st.status && st.status.leadership ? st.status.leadership[st.faction] || null : null; }
    function myRole() { var l = lead(); return l ? l.myRole || '' : (isAdmin() ? 'admin' : ''); }
    function canModerate() { return !!myRole(); }
    function canManage() { var r = myRole(); return r === 'leader' || r === 'admin'; }
    function validUntil() { var l = lead(); return l ? Number(l.validUntilMs) || 0 : 0; }
    // Client mirror of the month rollover: staff controls hide once the doc's
    // window ends (the server refuses either way).
    function staffLive() { var r = myRole(); if (r === 'admin') return true; return !!r && Date.now() < validUntil(); }

    function stop() {
        if (st.unsub) { try { st.unsub(); } catch (e) {} }
        if (st.pinUnsub) { try { st.pinUnsub(); } catch (e) {} }
        st.unsub = null; st.pinUnsub = null; st.msgs = []; st.pin = null; st.replyTo = null; st.managing = false; st.picks = {};
    }

    function lostAccess(msg) {
        stop();
        if (st.pane) {
            st.pane.textContent = '';
            st.pane.appendChild(el('div', { style: 'text-align:center;padding:24px;color:var(--text-muted);font-size:0.8rem;' }, msg || 'You do not have access to this chat.'));
        }
        setTimeout(function () { if (typeof window._gcSetChannel === 'function') window._gcSetChannel('global'); }, 1500);
    }

    function refreshStatus() {
        return call('status', {}).then(function (out) {
            if (!out) return;
            st.status = out;
            if (st.faction && (out.channels || []).indexOf(st.faction) === -1) { lostAccess('You can only use your own faction\'s chat.'); return; }
            paint();
        });
    }

    function render(pane, faction, surface) {
        stop();
        st.pane = pane; st.surface = surface || 'hub'; st.faction = faction;
        if (!pane) return;
        if (!canOpen(faction)) { lostAccess(launchOpen() ? 'You can only use your own faction\'s chat.' : 'Faction chats open Jan 3.'); return; }
        var d = fdb();
        if (!d) { lostAccess('Chat is still loading. Try again.'); return; }
        paint();
        var base = d.collection('faction_chats').doc(faction);
        st.unsub = base.collection('messages').orderBy('ts', 'desc').limit(60).onSnapshot(function (s) {
            var out = [];
            s.forEach(function (doc) { var m = doc.data() || {}; m._id = doc.id; out.push(m); });
            st.msgs = out.reverse();
            paintMessages();
        }, function () { lostAccess('You do not have access to this chat.'); });
        st.pinUnsub = base.onSnapshot(function (s) {
            st.pin = s.exists ? ((s.data() || {}).pin || null) : null;
            paintPin();
        }, function () { st.pin = null; paintPin(); });
        refreshStatus();
    }

    function header() {
        var box = el('div', { id: 'fcHeader', style: 'flex-shrink:0;padding:8px 14px;border-bottom:1px solid var(--border);font-size:0.72rem;color:var(--text-muted);display:flex;flex-direction:column;gap:4px;' });
        var l = lead();
        var row = el('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' });
        row.appendChild(el('span', { style: 'font-weight:800;color:var(--heading);' }, (FACTIONS[st.faction] || {}).label || ''));
        if (l && l.leaderName) {
            row.appendChild(el('span', null, '\u00B7 \u{1F451} Leader:'));
            row.appendChild(nameEl(l.leaderName));
        } else if (st.status) {
            row.appendChild(el('span', null, '\u00B7 No Leader this month yet'));
        }
        box.appendChild(row);
        if (l && l.leaderName) {
            var o = el('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;' });
            o.appendChild(el('span', null, '\u2B50 Officers (' + (l.officerCount || 0) + ' of ' + OFFICERS_MIN + '\u2013' + OFFICERS_MAX + '):'));
            (l.officers || []).forEach(function (x, i) {
                if (i) o.appendChild(el('span', null, ','));
                o.appendChild(nameEl(x.name));
            });
            if (!(l.officers || []).length) o.appendChild(el('span', null, 'none yet'));
            box.appendChild(o);
            if (l.understaffed) box.appendChild(el('div', { style: 'color:#f59e0b;font-weight:700;' }, '\u26A0\uFE0F The Leader should pick at least ' + OFFICERS_MIN + ' Officers.'));
        }
        if (canManage() && staffLive() && l && l.leaderUid) {
            var mb = el('button', { type: 'button', style: 'align-self:flex-start;padding:4px 10px;border-radius:8px;border:1px solid var(--border);background:rgba(255,255,255,0.04);color:var(--text);font-size:0.7rem;font-weight:700;cursor:pointer;font-family:inherit;' }, st.managing ? 'Close Officers' : 'Manage Officers');
            mb.addEventListener('click', function () { st.managing = !st.managing; st.picks = {}; paint(); });
            box.appendChild(mb);
            if (st.managing) box.appendChild(officerPanel(l));
        }
        if (isAdmin()) {
            var lb = el('button', { type: 'button', style: 'align-self:flex-start;padding:4px 10px;border-radius:8px;border:1px solid var(--border);background:rgba(255,255,255,0.04);color:var(--text);font-size:0.7rem;font-weight:700;cursor:pointer;font-family:inherit;' }, st.leaderPanel ? 'Close Leader picks' : '👑 Leader picks from last month');
            lb.addEventListener('click', function () {
                st.leaderPanel = !st.leaderPanel;
                if (st.leaderPanel) loadLeaderPicks(); else paint();
            });
            box.appendChild(lb);
            if (st.leaderPanel) box.appendChild(leaderPickPanel());
            var db2 = el('button', { type: 'button', style: 'align-self:flex-start;padding:4px 10px;border-radius:8px;border:1px solid var(--border);background:rgba(255,255,255,0.04);color:var(--text);font-size:0.7rem;font-weight:700;cursor:pointer;font-family:inherit;' }, st.deletedPanel ? 'Close removed messages' : '\u{1F5D1}\uFE0F Removed messages');
            db2.addEventListener('click', function () {
                st.deletedPanel = !st.deletedPanel;
                if (!st.deletedPanel) { paint(); return; }
                st.deletedData = null;
                paint();
                call('deletedMessages', { faction: st.faction }).then(function (out) { st.deletedData = out || { failed: true }; if (st.deletedPanel) paint(); });
            });
            box.appendChild(db2);
            if (st.deletedPanel) box.appendChild(deletedPanel());
        }
        return box;
    }

    // Admins: last month's top player of this faction, from the server-only
    // monthly save, rechecked live by the server. Level and email status are
    // shown for information only.
    function loadLeaderPicks() {
        st.leaderData = null;
        paint();
        return call('leaderCandidates', { faction: st.faction }).then(function (out) {
            st.leaderData = out || { failed: true };
            if (st.leaderPanel) paint();
        });
    }

    function leaderPickPanel() {
        var p = el('div', { style: 'border:1px solid var(--border);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px;font-size:0.72rem;' });
        var d = st.leaderData;
        if (!d) { p.appendChild(el('div', null, 'Loading...')); return p; }
        if (d.failed || !Array.isArray(d.months)) { p.appendChild(el('div', null, 'Could not load last month\'s top players.')); return p; }
        d.months.forEach(function (mo) {
            var f = (mo.factions || {})[st.faction];
            if (!f) return;
            var box = el('div', { style: 'display:flex;flex-direction:column;gap:3px;padding-top:4px;border-top:1px solid var(--border);' });
            box.appendChild(el('div', { style: 'font-weight:800;color:var(--heading);' }, 'Leader for ' + mo.month));
            box.appendChild(el('div', null, f.currentLeader ? ('Current Leader: ' + f.currentLeader.name) : 'No Leader set for this month yet.'));
            if (!mo.saved) {
                box.appendChild(el('div', null, 'No top players saved for ' + mo.periodKey + ' yet.'));
            } else if (!f.checked) {
                box.appendChild(el('div', null, 'No players saved for this faction last month.'));
            } else if (!f.pick) {
                box.appendChild(el('div', null, 'None of the top ' + f.checked + ' can be Leader now.'));
            }
            (f.skipped || []).forEach(function (x) {
                var flags = [];
                if (x.ghostMode) flags.push('ghost mode');
                if (x.bannedAtSave) flags.push('banned at save');
                if (x.lockedAtSave) flags.push('locked at save');
                box.appendChild(el('div', { style: 'color:var(--text-muted);' }, 'Skipped #' + x.rank + ' ' + x.name + ': ' + x.reason + '.' + (flags.length ? ' (' + flags.join(', ') + ')' : '')));
            });
            if (f.pick) {
                var pk = f.pick;
                var line = el('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;' });
                line.appendChild(el('span', null, 'Top eligible: #' + pk.rank));
                line.appendChild(nameEl(pk.name));
                line.appendChild(el('span', null, '· ' + pk.monthlyXP + ' XP last month · level ' + pk.level + ' · email ' + (pk.emailVerified ? 'verified' : 'not verified')));
                if (pk.ghostMode) line.appendChild(el('span', { style: 'color:#f59e0b;font-weight:700;' }, '· ghost mode'));
                box.appendChild(line);
                if (pk.alreadyLeader) {
                    box.appendChild(el('div', null, 'Already the Leader for this month.'));
                } else {
                    var b = smallBtn('👑 Make Leader', 'Make Leader', function () {
                        if (st.leaderBusy) return;
                        var msg = 'Make ' + pk.name + ' the ' + FACTIONS[st.faction].short + ' Leader for ' + mo.month + '?';
                        if (f.currentLeader) msg = 'Replace ' + f.currentLeader.name + ' as the ' + FACTIONS[st.faction].short + ' Leader for ' + mo.month + ' with ' + pk.name + '?';
                        if (!window.confirm(msg)) return;
                        st.leaderBusy = true;
                        b.disabled = true;
                        call('setLeader', { faction: st.faction, uid: pk.uid, month: mo.month }).then(function (o) {
                            st.leaderBusy = false;
                            if (o) { toast('Leader set.'); refreshStatus(); }
                            loadLeaderPicks();
                        });
                    });
                    box.appendChild(b);
                }
            }
            p.appendChild(box);
        });
        return p;
    }

    // Leader (or admin): remove Officers one by one, or pick 2-5 from recent
    // chatters in this faction chat and save them in one batch.
    function officerPanel(l) {
        var p = el('div', { style: 'border:1px solid var(--border);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px;' });
        (l.officers || []).forEach(function (x) {
            var r = el('div', { style: 'display:flex;gap:6px;align-items:center;' });
            r.appendChild(nameEl(x.name));
            r.appendChild(smallBtn('\u2716 Remove', 'Remove Officer', function () {
                call('removeOfficer', { faction: st.faction, uid: x.uid }).then(function (out) { if (out) { toast('Officer removed.'); refreshStatus(); } });
            }));
            p.appendChild(r);
        });
        p.appendChild(el('div', { style: 'font-weight:700;color:var(--heading);margin-top:4px;' }, 'Pick ' + OFFICERS_MIN + '\u2013' + OFFICERS_MAX + ' Officers from recent chatters:'));
        var seen = {};
        var cands = [];
        for (var i = st.msgs.length - 1; i >= 0 && cands.length < 30; i--) {
            var m = st.msgs[i];
            if (!m || typeof m.uid !== 'string' || !UID_RE.test(m.uid) || seen[m.uid] || m.uid === l.leaderUid || m.role === 'admin') continue;
            seen[m.uid] = true;
            cands.push({ uid: m.uid, name: m.name });
        }
        (l.officers || []).forEach(function (x) { if (!seen[x.uid]) { seen[x.uid] = true; cands.unshift({ uid: x.uid, name: x.name }); } });
        if (!Object.keys(st.picks).length) (l.officers || []).forEach(function (x) { st.picks[x.uid] = true; });
        cands.forEach(function (c) {
            var lab = el('label', { style: 'display:flex;gap:6px;align-items:center;cursor:pointer;' });
            var cb = el('input', { type: 'checkbox' });
            cb.checked = !!st.picks[c.uid];
            cb.addEventListener('change', function () {
                if (cb.checked && Object.keys(st.picks).length >= OFFICERS_MAX) { cb.checked = false; toast('At most ' + OFFICERS_MAX + ' Officers.'); return; }
                if (cb.checked) st.picks[c.uid] = true; else delete st.picks[c.uid];
                count.textContent = Object.keys(st.picks).length + ' picked';
            });
            lab.appendChild(cb);
            lab.appendChild(nameEl(c.name));
            p.appendChild(lab);
        });
        if (!cands.length) p.appendChild(el('div', null, 'No one has chatted here yet.'));
        var count = el('span', null, Object.keys(st.picks).length + ' picked');
        var save = el('button', { type: 'button', style: 'padding:4px 10px;border-radius:8px;border:none;background:var(--accent);color:#fff;font-size:0.7rem;font-weight:800;cursor:pointer;font-family:inherit;' }, 'Save Officers');
        save.addEventListener('click', function () {
            var uids = Object.keys(st.picks);
            if (uids.length < OFFICERS_MIN || uids.length > OFFICERS_MAX) { toast('Pick ' + OFFICERS_MIN + ' to ' + OFFICERS_MAX + ' Officers.'); return; }
            call('setOfficers', { faction: st.faction, uids: uids }).then(function (out) { if (out) { toast('Officers saved.'); st.managing = false; st.picks = {}; refreshStatus(); } });
        });
        var foot = el('div', { style: 'display:flex;gap:8px;align-items:center;' });
        foot.appendChild(save);
        foot.appendChild(count);
        p.appendChild(foot);
        return p;
    }

    // Admins: copies of removed messages in this faction chat.
    function deletedPanel() {
        var p = el('div', { style: 'border:1px solid var(--border);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px;font-size:0.72rem;max-height:260px;overflow-y:auto;' });
        var d = st.deletedData;
        if (!d) { p.appendChild(el('div', null, 'Loading...')); return p; }
        if (d.failed || !Array.isArray(d.messages)) { p.appendChild(el('div', null, 'Could not load removed messages.')); return p; }
        if (!d.messages.length) { p.appendChild(el('div', null, 'No removed messages kept for this chat.')); return p; }
        d.messages.forEach(function (m) {
            var r = el('div', { style: 'display:flex;flex-direction:column;gap:2px;border-top:1px solid var(--border);padding-top:4px;' });
            var who = (m.removedByRole === 'seed_guard') ? 'seed phrase guard' : ((m.removedByName || 'someone') + ' (' + (m.removedByRole || '') + ')');
            r.appendChild(el('div', { style: 'color:var(--text-muted);' }, (m.authorName || 'Player') + ' \u00B7 removed by ' + who + ' \u00B7 ' + new Date(m.removedAtMs || 0).toLocaleString()));
            r.appendChild(el('div', null, m.seedRemoved ? '[not kept: possible seed phrase]' : String(m.text || '')));
            if (!m.seedRemoved && m.reason) r.appendChild(el('div', { style: 'color:var(--text-muted);' }, 'Reason: ' + m.reason));
            p.appendChild(r);
        });
        return p;
    }

    function paintPin() {
        var host = st.pane && st.pane.querySelector('#fcPin');
        if (!host) return;
        host.textContent = '';
        var p = st.pin;
        if (!p || !p.text) { host.style.display = 'none'; return; }
        host.style.display = 'flex';
        host.appendChild(el('span', null, '\u{1F4CC}'));
        var body = el('div', { style: 'flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;' });
        body.appendChild(nameEl(p.name));
        body.appendChild(document.createTextNode(': '));
        appendText(body, String(p.text).slice(0, 120), false);
        host.appendChild(body);
        if (canModerate() && staffLive()) host.appendChild(smallBtn('\u2716', 'Unpin', function () { call('unpin', { faction: st.faction }); }));
    }

    function paintMessages() {
        var list = st.pane && st.pane.querySelector('#fcMessages');
        if (!list) return;
        var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 150;
        list.textContent = '';
        if (!st.msgs.length) {
            list.appendChild(el('div', { style: 'text-align:center;padding:24px;color:var(--text-faint);font-size:0.8rem;' }, 'No messages yet. Say hi to your faction!'));
            return;
        }
        var u = me();
        var myUid = u ? u.uid : '';
        st.msgs.forEach(function (m) { list.appendChild(row(m, myUid)); });
        if (atBottom || !list._fcScrolled) { list.scrollTop = list.scrollHeight; list._fcScrolled = true; }
    }

    function row(m, myUid) {
        var r = el('div', { 'data-fc-id': m._id, style: 'padding:6px 8px;border-radius:10px;background:rgba(255,255,255,0.03);display:flex;flex-direction:column;gap:3px;' });
        var top = el('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' });
        var n = nameEl(m.name);
        if (typeof m.uid === 'string' && UID_RE.test(m.uid) && typeof window.showUserProfile === 'function') {
            n.style.cursor = 'pointer';
            n.addEventListener('click', function () { window.showUserProfile(m.uid); });
        }
        top.appendChild(n);
        if (ROLE_BADGE[m.role]) top.appendChild(el('span', { style: 'font-size:0.62rem;font-weight:800;color:var(--accent);' }, ROLE_BADGE[m.role]));
        r.appendChild(top);
        if (m.replyTo && m.replyToText) {
            var q = el('div', { style: 'border-left:3px solid #6366f1;padding:2px 8px;font-size:0.7rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' });
            q.appendChild(nameEl(m.replyToName));
            q.appendChild(document.createTextNode(': '));
            appendText(q, m.replyToText, false);
            r.appendChild(q);
        }
        var body = el('div', { style: 'font-size:0.82rem;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere;' });
        appendText(body, m.text, m.linksOk === true && (m.role === 'leader' || m.role === 'officer' || m.role === 'admin'));
        r.appendChild(body);
        var bar = el('div', { style: 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;' });
        var reactions = m.reactions && typeof m.reactions === 'object' ? m.reactions : {};
        Object.keys(reactions).forEach(function (e) {
            var who = Array.isArray(reactions[e]) ? reactions[e] : [];
            if (!who.length) return;
            var mine = who.indexOf(myUid) !== -1;
            var chip = el('button', { type: 'button', 'aria-pressed': mine ? 'true' : 'false', style: 'padding:1px 6px;border-radius:10px;font-size:0.7rem;cursor:pointer;font-family:inherit;border:1px solid ' + (mine ? 'var(--accent)' : 'var(--border)') + ';background:rgba(255,255,255,0.04);color:var(--text);' }, e + ' ' + who.length);
            chip.addEventListener('click', function () { call('react', { faction: st.faction, msgId: m._id, emoji: e }); });
            bar.appendChild(chip);
        });
        if (ID_RE.test(m._id)) {
            bar.appendChild(smallBtn('\u21A9 Reply', 'Reply', function () { setReply(m); }));
            var rp = smallBtn('\u{1F600}+', 'React', function () {
                var open = r.querySelector('.fc-react-pick');
                if (open) { open.remove(); return; }
                var pick = el('div', { class: 'fc-react-pick', style: 'display:flex;gap:4px;' });
                QUICK_REACTS.forEach(function (e) {
                    pick.appendChild(smallBtn(e, 'React ' + e, function () { pick.remove(); call('react', { faction: st.faction, msgId: m._id, emoji: e }); }));
                });
                r.appendChild(pick);
            });
            bar.appendChild(rp);
            var staff = canModerate() && staffLive();
            if (staff) bar.appendChild(smallBtn('\u{1F4CC}', 'Pin', function () { call('pin', { faction: st.faction, msgId: m._id }).then(function (o) { if (o) toast('Pinned.'); }); }));
            if (m.uid === myUid || (staff && m.role !== 'admin')) {
                bar.appendChild(smallBtn('\u{1F5D1}\uFE0F', 'Delete', function () {
                    if (!window.confirm('Delete this message?')) return;
                    var why = '';
                    if (staff && m.uid !== myUid && typeof window.prompt === 'function') why = String(window.prompt('Reason (optional, admins only see it):') || '').slice(0, 200);
                    call('delete', why ? { faction: st.faction, msgId: m._id, reason: why } : { faction: st.faction, msgId: m._id });
                }));
            }
            if (m.uid !== myUid) {
                bar.appendChild(smallBtn('\u{1F6A9}', 'Report', function () {
                    var why = typeof window.prompt === 'function' ? window.prompt('Report this message to the moderators? Reason: spam, scam, harassment, inappropriate, impersonation, cheating or other', 'other') : 'other';
                    if (why === null) return;
                    why = String(why || 'other').trim().toLowerCase();
                    call('report', { faction: st.faction, msgId: m._id, reason: why }).then(function (o) { if (o) toast('\u{1F6A9} Report submitted. Thank you.'); });
                }));
            }
            var l = lead();
            if (isAdmin() && m.uid !== (l && l.leaderUid) && m.role !== 'admin' && UID_RE.test(String(m.uid || ''))) {
                bar.appendChild(smallBtn('\u{1F451}', 'Make Leader this month', function () {
                    if (!window.confirm('Make this player the ' + FACTIONS[st.faction].short + ' Leader for this month?')) return;
                    call('setLeader', { faction: st.faction, uid: m.uid, month: 'current' }).then(function (o) { if (o) { toast('Leader set.'); refreshStatus(); } });
                }));
            }
            if (canManage() && staffLive() && l && l.leaderUid && m.uid !== l.leaderUid && m.role !== 'admin' && UID_RE.test(String(m.uid || ''))
                && !(l.officers || []).some(function (x) { return x.uid === m.uid; }) && (l.officerCount || 0) < OFFICERS_MAX) {
                bar.appendChild(smallBtn('\u2B50', 'Make Officer', function () {
                    call('addOfficer', { faction: st.faction, uid: m.uid }).then(function (o) { if (o) { toast('Officer added.'); refreshStatus(); } });
                }));
            }
        }
        r.appendChild(bar);
        return r;
    }

    function setReply(m) {
        st.replyTo = { id: m._id, name: m.name || 'Player', text: String(m.text || '').slice(0, 80) };
        paintReply();
        var input = st.pane && st.pane.querySelector('#fcInput');
        if (input) input.focus();
    }
    function paintReply() {
        var b = st.pane && st.pane.querySelector('#fcReply');
        if (!b) return;
        b.textContent = '';
        if (!st.replyTo) { b.style.display = 'none'; return; }
        b.style.display = 'flex';
        var t = el('div', { style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' });
        t.appendChild(document.createTextNode('Replying to '));
        t.appendChild(nameEl(st.replyTo.name));
        t.appendChild(document.createTextNode(': ' + seedMask(st.replyTo.text)));
        b.appendChild(t);
        b.appendChild(smallBtn('\u2716', 'Cancel reply', function () { st.replyTo = null; paintReply(); }));
    }

    function send() {
        var input = st.pane && st.pane.querySelector('#fcInput');
        if (!input || st.busy) return;
        var text = input.value.trim();
        if (!text) return;
        if (typeof window.bqSeedCheckOutgoing === 'function' && window.bqSeedCheckOutgoing([text])) return;
        if (text.length > MSG_MAX) { toast('Message too long (max ' + MSG_MAX + ' chars)'); return; }
        st.busy = true;
        var payload = { faction: st.faction, text: text };
        if (st.replyTo && ID_RE.test(st.replyTo.id)) payload.replyTo = st.replyTo.id;
        call('send', payload).then(function (out) {
            st.busy = false;
            if (!out) return;
            input.value = '';
            st.replyTo = null;
            paintReply();
        });
    }

    function paint() {
        var pane = st.pane;
        if (!pane) return;
        var keep = pane.querySelector('#fcInput');
        var draft = keep ? keep.value : '';
        pane.textContent = '';
        pane.appendChild(header());
        var pin = el('div', { id: 'fcPin', style: 'display:none;flex-shrink:0;gap:6px;align-items:center;padding:6px 14px;border-bottom:1px solid rgba(247,147,26,0.15);border-left:3px solid var(--accent);font-size:0.72rem;' });
        pane.appendChild(pin);
        pane.appendChild(el('div', { id: 'fcMessages', role: 'log', 'aria-live': 'polite', style: 'flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:10px 14px;display:flex;flex-direction:column;gap:6px;min-height:0;' }));
        var foot = el('div', { style: 'flex-shrink:0;padding:10px 14px;border-top:1px solid var(--border);background:var(--bg-side);' });
        foot.appendChild(el('div', { id: 'fcReply', style: 'display:none;gap:6px;align-items:center;padding:6px 12px;background:rgba(99,102,241,0.1);border-left:3px solid #6366f1;border-radius:6px;margin-bottom:6px;font-size:0.75rem;color:var(--text-muted);' }));
        var line = el('div', { style: 'display:flex;gap:6px;align-items:center;' });
        var sendBtn = el('button', { type: 'button', 'aria-label': 'Send message', style: 'padding:10px 14px;background:var(--accent);color:#fff;border:none;border-radius:20px;font-size:0.85rem;font-weight:700;cursor:pointer;font-family:inherit;flex-shrink:0;' }, 'Send');
        sendBtn.addEventListener('click', send);
        var input = el('input', { type: 'text', id: 'fcInput', maxlength: String(MSG_MAX), autocomplete: 'off', placeholder: 'Message ' + ((FACTIONS[st.faction] || {}).short || 'your faction') + '...', style: 'flex:1;min-width:0;padding:12px 14px;background:var(--input-bg);border:1px solid var(--border);border-radius:20px;color:var(--text);font-size:16px;font-family:inherit;outline:none;box-sizing:border-box;' });
        input.value = draft;
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
        line.appendChild(sendBtn);
        line.appendChild(input);
        foot.appendChild(line);
        var hint = canModerate() && staffLive() ? 'You can post https:// links, pin and remove messages here.' : 'Links are posted by faction Leaders and Officers.';
        foot.appendChild(el('div', { style: 'font-size:0.6rem;color:var(--text-faint);margin-top:3px;' }, hint));
        pane.appendChild(foot);
        paintPin();
        paintReply();
        paintMessages();
    }

    // Dropdown for the Global tab: Global plus each faction chat this player
    // may open. Returns null when there is nothing but Global.
    function channelSelect(current, onChange) {
        var list = channels();
        if (!list.length) return null;
        var wrap = el('div', { style: 'flex-shrink:0;padding:6px 14px;border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center;' });
        var lab = el('label', { for: 'gcChannelSelect', style: 'font-size:0.7rem;font-weight:700;color:var(--text-muted);' }, 'Channel');
        var sel = el('select', { id: 'gcChannelSelect', 'aria-label': 'Chat channel', style: 'flex:1;min-width:0;padding:6px 8px;border-radius:8px;background:var(--input-bg);color:var(--text);border:1px solid var(--border);font-family:inherit;font-size:0.78rem;' });
        var g = el('option', { value: 'global' }, '\u{1F30D} Global');
        sel.appendChild(g);
        list.forEach(function (f) { sel.appendChild(el('option', { value: f }, FACTIONS[f].label)); });
        sel.value = list.indexOf(current) !== -1 ? current : 'global';
        sel.addEventListener('change', function () { onChange(sel.value); });
        wrap.appendChild(lab);
        wrap.appendChild(sel);
        return wrap;
    }

    window.bqFactionChat = {
        launchOpen: launchOpen,
        channels: channels,
        canOpen: canOpen,
        channelSelect: channelSelect,
        render: render,
        stop: stop,
        _previewHost: previewHost,
        _appendText: appendText,
    };
})();
