// guilds.js: Guilds inside Factions (Jan 3, 2027 launch).
// Renders inside the faction card (#bqGuildsRoot, quests.js Satoshi's Favor tab).
// Every change goes through the guildAction callable; Firestore rules deny all
// client writes to guild collections. Player text is set with textContent only.
(function () {
    'use strict';
    if (window.bqGuilds) return;

    var LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 00:00 ET
    var MAX_MEMBERS = 21;
    var MAX_OFFICERS = 3;
    var NAME_MAX = 24;
    var DESC_MAX = 160;
    var MSG_MAX = 280;
    var SYMBOLS = ['\u{1F41D}', '\u{1F9A1}', '\u26A1', '\u{1F525}', '\u{1F6E1}\uFE0F', '\u2694\uFE0F', '\u{1F3F0}',
        '\u{1F315}', '\u{1F680}', '\u{1F48E}', '\u{1F9E1}', '\u{1F5DD}\uFE0F', '\u26CF\uFE0F', '\u{1F409}',
        '\u{1F985}', '\u{1F43A}', '\u{1F981}', '\u{1F332}', '\u{1F30A}', '\u2B50', '\u{1F451}'];
    var ROLE_LABEL = { leader: 'Leader', officer: 'Officer', member: 'Member' };
    var FACTION_LABEL = { cyber_hornets: '\u{1F41D} Cyber Hornets', honey_badgers: '\u{1F9A1} Honey Badgers' };

    // Staging and local hosts preview before launch. Every other host, including
    // live mirrors, waits for Jan 3 (the server enforces the same gate).
    function previewHost() {
        var h = String((location && location.hostname) || '').toLowerCase();
        if (h === 'localhost' || h === '127.0.0.1') return true;
        if (h === 'dev.bitcoineducation.quest') return true;
        if (h === 'bq-staging.pages.dev' || /\.bq-staging\.pages\.dev$/.test(h)) return true;
        if (h === 'bitcoin-quest-staging.web.app' || h === 'bitcoin-quest-staging.firebaseapp.com') return true;
        return false;
    }
    function launchOpen() {
        return Date.now() >= LAUNCH_MS || window._isAdminClaim === true || previewHost();
    }

    var st = {
        root: null, uid: '', faction: '', tab: 'list', seat: null, guild: null,
        list: [], myInvites: [], myRequests: [], roster: [], staffInvites: [], staffRequests: [],
        messages: [], busy: false, unsubs: [], chatUnsub: null, loaded: false, creating: false,
    };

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
    function btn(label, onClick, kind) {
        var b = el('button', {
            type: 'button',
            style: 'padding:6px 12px;border-radius:10px;font-size:0.74rem;font-weight:800;cursor:pointer;font-family:inherit;' +
                (kind === 'primary' ? 'background:var(--accent);color:#fff;border:none;'
                    : kind === 'danger' ? 'background:rgba(239,68,68,0.1);color:#ef4444;border:1px solid rgba(239,68,68,0.35);'
                        : 'background:rgba(255,255,255,0.04);color:var(--text);border:1px solid var(--border);'),
        }, label);
        b.addEventListener('click', function (e) { e.preventDefault(); if (!st.busy) onClick(); });
        if (st.busy) b.disabled = true;
        return b;
    }
    function toast(msg) {
        if (typeof window.showToast === 'function') window.showToast(msg);
        else if (typeof showToast === 'function') showToast(msg);
    }
    function fdb() { return (typeof db !== 'undefined' && db) ? db : (window.firebase && firebase.firestore ? firebase.firestore() : null); }
    function fauth() { return (typeof auth !== 'undefined' && auth) ? auth : (window.firebase && firebase.auth ? firebase.auth() : null); }

    function call(action, payload) {
        if (st.busy) return Promise.resolve(null);
        st.busy = true;
        var body = Object.assign({ action: action }, payload || {});
        return firebase.functions().httpsCallable('guildAction')(body).then(function (res) {
            st.busy = false;
            return (res && res.data) || {};
        }, function (err) {
            st.busy = false;
            toast('\u26A0\uFE0F ' + ((err && err.message) || 'Guild action failed.'));
            return null;
        }).then(function (out) {
            if (out) refresh();
            return out;
        });
    }

    function teardown() {
        st.unsubs.forEach(function (u) { try { u(); } catch (e) {} });
        st.unsubs = [];
        stopChat();
    }
    function stopChat() {
        if (st.chatUnsub) { try { st.chatUnsub(); } catch (e) {} }
        st.chatUnsub = null;
    }
    function attached() { return !!(st.root && document.body && document.body.contains(st.root)); }

    function docs(snap) {
        var out = [];
        if (snap && snap.forEach) snap.forEach(function (d) { out.push(Object.assign({ id: d.id }, d.data() || {})); });
        return out;
    }

    // One-shot reads for the list, invites and staff queues; live seat and chat.
    function refresh() {
        var d = fdb();
        if (!d || !st.uid || !st.faction) { render(); return; }
        var jobs = [
            d.collection('guilds').where('faction', '==', st.faction).where('status', '==', 'active').limit(100).get()
                .then(function (s) { st.list = docs(s).sort(function (a, b) { return (b.memberCount || 0) - (a.memberCount || 0) || String(a.name).localeCompare(String(b.name)); }); }, function () { st.list = []; }),
            d.collection('guild_invites').where('inviteeUid', '==', st.uid).limit(20).get()
                .then(function (s) { st.myInvites = docs(s); }, function () { st.myInvites = []; }),
            d.collection('guild_requests').where('uid', '==', st.uid).limit(20).get()
                .then(function (s) { st.myRequests = docs(s); }, function () { st.myRequests = []; }),
        ];
        var seat = st.seat;
        if (seat && seat.guildId) {
            var g = d.collection('guilds').doc(seat.guildId);
            jobs.push(g.get().then(function (s) { st.guild = s.exists ? Object.assign({ id: s.id }, s.data()) : null; }, function () { st.guild = null; }));
            jobs.push(g.collection('members').get().then(function (s) { st.roster = docs(s); }, function () { st.roster = []; }));
            if (seat.role === 'leader' || seat.role === 'officer') {
                jobs.push(d.collection('guild_invites').where('guildId', '==', seat.guildId).limit(50).get()
                    .then(function (s) { st.staffInvites = docs(s); }, function () { st.staffInvites = []; }));
                jobs.push(d.collection('guild_requests').where('guildId', '==', seat.guildId).limit(60).get()
                    .then(function (s) { st.staffRequests = docs(s); }, function () { st.staffRequests = []; }));
            } else { st.staffInvites = []; st.staffRequests = []; }
        } else { st.guild = null; st.roster = []; st.staffInvites = []; st.staffRequests = []; }
        Promise.all(jobs).then(function () { st.loaded = true; if (attached()) render(); else teardown(); });
    }

    function watchSeat() {
        var d = fdb();
        if (!d || !st.uid) return;
        var unsub = d.collection('guild_members').doc(st.uid).onSnapshot(function (s) {
            if (!attached()) { teardown(); return; }
            var next = s.exists ? (s.data() || {}) : null;
            var changed = JSON.stringify(next) !== JSON.stringify(st.seat);
            st.seat = next;
            if (!next && (st.tab === 'mine' || st.tab === 'chat')) st.tab = 'list';
            if (changed) { stopChat(); refresh(); }
        }, function () { st.seat = null; refresh(); });
        st.unsubs.push(unsub);
    }

    function startChat() {
        stopChat();
        var d = fdb();
        if (!d || !st.seat || !st.seat.guildId) return;
        st.chatUnsub = d.collection('guilds').doc(st.seat.guildId).collection('messages')
            .orderBy('ts', 'desc').limit(50).onSnapshot(function (s) {
                if (!attached()) { teardown(); return; }
                st.messages = docs(s).reverse();
                paintMessages();
            }, function () { st.messages = []; paintMessages(); });
    }

    // ---- render ----

    function card() {
        return el('div', { style: 'background:var(--card-bg);border:1px solid var(--border);border-radius:14px;padding:16px;margin-bottom:18px;text-align:left;' });
    }
    function heading(text) {
        return el('div', { style: 'font-size:0.7rem;color:var(--text-faint);text-transform:uppercase;letter-spacing:1.2px;font-weight:800;margin-bottom:8px;' }, text);
    }
    function muted(text) {
        return el('div', { style: 'font-size:0.78rem;color:var(--text-muted);line-height:1.45;' }, text);
    }
    function row() {
        return el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:10px 12px;background:rgba(255,255,255,0.03);border-radius:10px;margin-bottom:8px;' });
    }
    function isAdmin() { return window._isAdminClaim === true; }
    function askReason(what) {
        if (typeof window.prompt !== 'function') return 'other';
        var why = window.prompt('Report this ' + what + ' to the moderators? Reason: spam, scam, harassment, inappropriate, impersonation, cheating or other', 'other');
        if (why === null) return null;
        return String(why || 'other').trim().toLowerCase();
    }
    // Client pre-check only; the server decides. Mirrors the server block.
    function blockedNamePrecheck(raw) {
        var s = String(raw || '').toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e');
        var folded = s.replace(/[^a-z]/g, '');
        if (/bitcoinquest|bitcoineducation|goebtc|needcreations/.test(folded)) return true;
        var words = s.split(/\s+/).map(function (w) { return w.replace(/[^a-z]/g, '').replace(/l/g, 'i'); });
        if (words.indexOf('mod') !== -1 || words.indexOf('mods') !== -1) return true;
        var singles = words.filter(function (w) { return w.length === 1; }).join('');
        return singles === 'mod' || singles === 'mods';
    }

    function guildTitle(g) {
        var hidden = g.hidden === true;
        var wrap = el('div', { style: 'display:flex;align-items:center;gap:8px;min-width:0;' });
        wrap.appendChild(el('span', { style: 'font-size:1.2rem;' }, hidden ? '\u{1F6E1}\uFE0F' : (g.symbol || g.guildSymbol || '\u{1F6E1}\uFE0F')));
        var t = el('div', { style: 'min-width:0;' });
        var name = el('div', { class: 'notranslate', translate: 'no', style: 'font-size:0.85rem;font-weight:800;color:var(--heading);overflow-wrap:anywhere;' }, hidden ? 'Guild under review' : (g.name || g.guildName || 'Guild'));
        t.appendChild(name);
        if (hidden) t.appendChild(el('div', { style: 'font-size:0.72rem;color:var(--text-muted);' }, 'This guild is under review.'));
        else if (g.description) t.appendChild(el('div', { class: 'notranslate', translate: 'no', style: 'font-size:0.72rem;color:var(--text-muted);white-space:pre-wrap;overflow-wrap:anywhere;' }, g.description));
        if (typeof g.memberCount === 'number') {
            t.appendChild(el('div', { style: 'font-size:0.66rem;color:var(--text-faint);margin-top:2px;' },
                g.memberCount + '/' + MAX_MEMBERS + ' members' + (g.leaderName ? ' \u00B7 Leader ' + g.leaderName : '')));
        }
        wrap.appendChild(t);
        return wrap;
    }

    function tabs(box) {
        var bar = el('div', { role: 'tablist', style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;' });
        var defs = [['list', 'Active Guilds']];
        if (st.seat) { defs.push(['mine', 'My Guild']); defs.push(['chat', 'Guild Chat']); }
        else defs.push(['create', 'Create Guild']);
        defs.forEach(function (d) {
            var on = st.tab === d[0];
            var b = el('button', {
                type: 'button', role: 'tab', 'aria-selected': on ? 'true' : 'false',
                style: 'padding:6px 12px;border-radius:999px;font-size:0.74rem;font-weight:800;cursor:pointer;font-family:inherit;' +
                    (on ? 'background:var(--accent);color:#fff;border:1px solid var(--accent);' : 'background:transparent;color:var(--text);border:1px solid var(--border);'),
            }, d[1]);
            b.addEventListener('click', function () { st.tab = d[0]; if (d[0] !== 'chat') stopChat(); render(); });
            bar.appendChild(b);
        });
        box.appendChild(bar);
    }

    function reportGuild(gid) {
        var field = typeof window.prompt === 'function' ? window.prompt('What are you reporting? Type name, symbol or description', 'name') : 'name';
        if (field === null) return;
        field = String(field || '').trim().toLowerCase();
        if (['name', 'symbol', 'description'].indexOf(field) === -1) { toast('Type name, symbol or description.'); return; }
        var why = askReason('guild ' + field);
        if (why === null) return;
        call('reportGuild', { guildId: gid, field: field, reason: why }).then(function (o) { if (o) toast('\u{1F6A9} Report submitted. Thank you.'); });
    }

    function renderList(box) {
        if (st.myInvites.length) {
            box.appendChild(heading('Your invites'));
            st.myInvites.forEach(function (inv) {
                var r = row();
                r.appendChild(guildTitle(inv));
                var acts = el('div', { style: 'display:flex;gap:6px;' });
                acts.appendChild(btn('Accept', function () { call('respondInvite', { guildId: inv.guildId, accept: true }).then(function (o) { if (o) { st.tab = 'mine'; toast('\u{1F6E1}\uFE0F Welcome to the guild!'); } }); }, 'primary'));
                acts.appendChild(btn('Decline', function () { call('respondInvite', { guildId: inv.guildId, accept: false }); }));
                r.appendChild(acts);
                box.appendChild(r);
            });
        }
        box.appendChild(heading('Active Guilds \u00B7 ' + (FACTION_LABEL[st.faction] || '')));
        if (!st.list.length) {
            box.appendChild(muted(st.loaded ? 'No guilds yet. Start the first one!' : 'Loading guilds...'));
            return;
        }
        var requested = {};
        st.myRequests.forEach(function (r) { requested[r.guildId] = true; });
        st.list.forEach(function (g) {
            var r = row();
            r.appendChild(guildTitle(g));
            var racts = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' });
            racts.appendChild(btn('\u{1F6A9} Report', function () { reportGuild(g.id); }));
            if (isAdmin()) racts.appendChild(btn(g.hidden === true ? 'Unhide' : 'Hide', function () {
                call(g.hidden === true ? 'unhide' : 'hide', { guildId: g.id }).then(function (o) { if (o) toast(g.hidden === true ? 'Guild unhidden.' : 'Guild hidden.'); });
            }));
            if (st.seat && st.seat.guildId === g.id) {
                racts.appendChild(el('span', { style: 'font-size:0.7rem;font-weight:800;color:#22c55e;' }, 'Your guild'));
            } else if (!st.seat) {
                if (requested[g.id]) racts.appendChild(btn('Cancel request', function () { call('cancelRequest', { guildId: g.id }); }));
                else if ((g.memberCount || 0) >= MAX_MEMBERS) racts.appendChild(el('span', { style: 'font-size:0.7rem;color:var(--text-faint);font-weight:700;' }, 'Full'));
                else racts.appendChild(btn('Request to Join', function () { call('request', { guildId: g.id }).then(function (o) { if (o) toast('Request sent.'); }); }, 'primary'));
            }
            r.appendChild(racts);
            box.appendChild(r);
        });
    }

    function renderCreate(box) {
        box.appendChild(heading('Create a guild'));
        box.appendChild(muted('Up to 21 players from your faction. You will be the Leader and can name up to 3 Officers.'));
        var form = el('form', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:10px;' });
        var inputCss = 'padding:9px 11px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input, rgba(255,255,255,0.04));color:var(--text);font-family:inherit;font-size:0.85rem;';
        var name = el('input', { type: 'text', maxlength: String(NAME_MAX), placeholder: 'Guild name (3-24)', autocomplete: 'off', 'aria-label': 'Guild name', style: inputCss });
        var desc = el('textarea', { maxlength: String(DESC_MAX), rows: '2', placeholder: 'Short description (optional)', 'aria-label': 'Guild description', style: inputCss + 'resize:vertical;' });
        var picked = SYMBOLS[0];
        var grid = el('div', { role: 'radiogroup', 'aria-label': 'Guild symbol', style: 'display:flex;flex-wrap:wrap;gap:6px;' });
        SYMBOLS.forEach(function (s) {
            var b = el('button', { type: 'button', role: 'radio', 'aria-checked': s === picked ? 'true' : 'false',
                style: 'width:38px;height:38px;border-radius:10px;font-size:1.15rem;cursor:pointer;background:rgba(255,255,255,0.04);border:2px solid ' + (s === picked ? 'var(--accent)' : 'var(--border)') + ';' }, s);
            b.addEventListener('click', function () {
                picked = s;
                Array.prototype.forEach.call(grid.children, function (c) {
                    var on = c.textContent === s;
                    c.style.borderColor = on ? 'var(--accent)' : 'var(--border)';
                    c.setAttribute('aria-checked', on ? 'true' : 'false');
                });
            });
            grid.appendChild(b);
        });
        form.appendChild(name);
        form.appendChild(grid);
        form.appendChild(desc);
        var submit = btn('Create Guild', function () {
            if (blockedNamePrecheck(name.value)) { toast("That guild name isn't available. Please pick another."); return; }
            call('create', { name: name.value, symbol: picked, description: desc.value }).then(function (o) {
                if (o) { st.tab = 'mine'; toast('\u{1F6E1}\uFE0F Guild created. You are the Leader.'); }
            });
        }, 'primary');
        form.addEventListener('submit', function (e) { e.preventDefault(); submit.click(); });
        form.appendChild(submit);
        box.appendChild(form);
    }

    function renderMine(box) {
        var g = st.guild;
        if (!g) { box.appendChild(muted('Loading your guild...')); return; }
        var my = st.seat.role;
        var leader = my === 'leader';
        var staff = leader || my === 'officer';
        var head = row();
        head.appendChild(guildTitle(g));
        head.appendChild(el('span', { style: 'font-size:0.7rem;font-weight:800;color:var(--accent);' }, 'You: ' + (ROLE_LABEL[my] || 'Member')));
        box.appendChild(head);

        box.appendChild(heading('Roster \u00B7 ' + st.roster.length + '/' + MAX_MEMBERS + ' \u00B7 Officers ' + st.roster.filter(function (m) { return m.role === 'officer'; }).length + '/' + MAX_OFFICERS));
        var order = { leader: 0, officer: 1, member: 2 };
        st.roster.slice().sort(function (a, b) { return (order[a.role] - order[b.role]) || ((a.joinedAt || 0) - (b.joinedAt || 0)); }).forEach(function (m) {
            var r = row();
            var who = el('div', { style: 'display:flex;align-items:center;gap:8px;min-width:0;' });
            who.appendChild(el('span', { class: 'notranslate', translate: 'no', style: 'font-size:0.8rem;font-weight:700;color:var(--text);overflow-wrap:anywhere;' }, m.name || 'Player'));
            var badgeColor = m.role === 'leader' ? '#f7931a' : m.role === 'officer' ? '#a855f7' : 'var(--text-faint)';
            who.appendChild(el('span', { style: 'font-size:0.62rem;font-weight:800;padding:2px 8px;border-radius:999px;border:1px solid ' + badgeColor + ';color:' + badgeColor + ';' }, ROLE_LABEL[m.role] || 'Member'));
            r.appendChild(who);
            var acts = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' });
            if (m.uid !== st.uid) {
                if (leader && m.role === 'member' && st.roster.filter(function (x) { return x.role === 'officer'; }).length < MAX_OFFICERS) acts.appendChild(btn('Promote', function () { call('promote', { guildId: g.id, uid: m.uid }); }));
                if (leader && m.role === 'officer') {
                    acts.appendChild(btn('Demote', function () { call('demote', { guildId: g.id, uid: m.uid }); }));
                    acts.appendChild(btn('Hand Off', function () { if (window.confirm('Make ' + (m.name || 'this Officer') + ' the Leader? You become an Officer.')) call('handoff', { guildId: g.id, uid: m.uid }); }));
                }
                if ((staff && m.role === 'member') || (leader && m.role === 'officer')) acts.appendChild(btn('Kick', function () { if (window.confirm('Remove ' + (m.name || 'this player') + ' from the guild?')) call('kick', { guildId: g.id, uid: m.uid }); }, 'danger'));
            }
            r.appendChild(acts);
            box.appendChild(r);
        });

        if (staff) {
            box.appendChild(heading('Invite a player'));
            var inv = el('form', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;' });
            var uname = el('input', { type: 'text', maxlength: '30', placeholder: 'Username (same faction)', autocomplete: 'off', 'aria-label': 'Username to invite',
                style: 'flex:1;min-width:160px;padding:8px 10px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input, rgba(255,255,255,0.04));color:var(--text);font-family:inherit;font-size:0.8rem;' });
            var send = btn('Invite', function () { var v = uname.value.trim(); if (v) call('invite', { guildId: g.id, username: v }).then(function (o) { if (o) toast('Invite sent.'); }); }, 'primary');
            inv.addEventListener('submit', function (e) { e.preventDefault(); send.click(); });
            inv.appendChild(uname);
            inv.appendChild(send);
            box.appendChild(inv);

            box.appendChild(heading('Join requests (' + st.staffRequests.length + ')'));
            if (!st.staffRequests.length) box.appendChild(muted('No pending requests.'));
            st.staffRequests.forEach(function (q) {
                var r = row();
                r.appendChild(el('span', { class: 'notranslate', translate: 'no', style: 'font-size:0.8rem;font-weight:700;color:var(--text);' }, q.name || 'Player'));
                var a = el('div', { style: 'display:flex;gap:6px;' });
                a.appendChild(btn('Approve', function () { call('respondRequest', { guildId: g.id, uid: q.uid, approve: true }); }, 'primary'));
                a.appendChild(btn('Reject', function () { call('respondRequest', { guildId: g.id, uid: q.uid, approve: false }); }));
                r.appendChild(a);
                box.appendChild(r);
            });
            if (st.staffInvites.length) {
                box.appendChild(heading('Pending invites (' + st.staffInvites.length + ')'));
                st.staffInvites.forEach(function (i) {
                    var r = row();
                    r.appendChild(el('span', { class: 'notranslate', translate: 'no', style: 'font-size:0.8rem;color:var(--text);' }, i.inviteeName || 'Player'));
                    r.appendChild(btn('Cancel', function () { call('cancelInvite', { guildId: g.id, uid: i.inviteeUid }); }));
                    box.appendChild(r);
                });
            }
        }

        if (staff) {
            box.appendChild(heading('Guild details'));
            if (g.hidden === true) box.appendChild(muted("Your guild's name, symbol or description was hidden after a review. Please update it to follow the guild rules."));
            var ef = el('div', { style: 'display:flex;flex-direction:column;gap:6px;margin-bottom:10px;' });
            var ecss = 'padding:8px 10px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input, rgba(255,255,255,0.04));color:var(--text);font-family:inherit;font-size:0.8rem;';
            var en = el('input', { type: 'text', maxlength: String(NAME_MAX), placeholder: 'New guild name', autocomplete: 'off', 'aria-label': 'New guild name', style: ecss });
            var ed = el('textarea', { maxlength: String(DESC_MAX), rows: '2', placeholder: 'New description', 'aria-label': 'New guild description', style: ecss + 'resize:vertical;' });
            var es = el('select', { 'aria-label': 'New guild symbol', style: ecss });
            es.appendChild(el('option', { value: '' }, 'Keep symbol'));
            SYMBOLS.forEach(function (sy) { es.appendChild(el('option', { value: sy }, sy)); });
            ef.appendChild(en); ef.appendChild(es); ef.appendChild(ed);
            ef.appendChild(btn('Save details', function () {
                var payload = { guildId: g.id };
                if (en.value.trim()) {
                    if (blockedNamePrecheck(en.value)) { toast("That guild name isn't available. Please pick another."); return; }
                    payload.name = en.value;
                }
                if (es.value) payload.symbol = es.value;
                if (ed.value.trim()) payload.description = ed.value;
                if (Object.keys(payload).length < 2) { toast('Nothing to change.'); return; }
                call('edit', payload).then(function (o) { if (o) toast('Guild details saved.'); });
            }, 'primary'));
            box.appendChild(ef);
        }

        if (leader) {
            box.appendChild(heading('Leader tools'));
            var lt = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;' });
            lt.appendChild(btn('Close Guild', function () { if (window.confirm('Close this guild for everyone? This cannot be undone.')) call('close', { guildId: g.id }).then(function (o) { if (o) { st.tab = 'list'; toast('Guild closed.'); } }); }, 'danger'));
            box.appendChild(lt);
        }

        var hasOfficers = st.roster.some(function (m) { return m.role === 'officer'; });
        var leave = el('div', { style: 'margin-top:12px;' });
        if (leader && hasOfficers) leave.appendChild(muted('Hand off to an Officer before you leave.'));
        else leave.appendChild(btn(leader ? 'Leave (closes the guild)' : 'Leave Guild', function () {
            var msg = leader ? 'You have no Officers, so leaving closes the guild for everyone. Continue?' : 'Leave this guild?';
            if (window.confirm(msg)) call('leave', { guildId: g.id }).then(function (o) { if (o) { st.tab = 'list'; toast(o.plan === 'closed' ? 'Guild closed.' : 'You left the guild.'); } });
        }, 'danger'));
        box.appendChild(leave);
    }

    var chatList = null;
    function paintMessages() {
        if (!chatList) return;
        chatList.textContent = '';
        if (!st.messages.length) { chatList.appendChild(muted('No messages yet. Say hi to your guild!')); return; }
        st.messages.forEach(function (m) {
            var line = el('div', { style: 'padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03);margin-bottom:6px;' });
            var who = el('div', { style: 'font-size:0.68rem;font-weight:800;color:' + (m.role === 'leader' ? '#f7931a' : m.role === 'officer' ? '#a855f7' : 'var(--text-faint)') + ';' });
            who.appendChild(el('span', { class: 'notranslate', translate: 'no' }, m.name || 'Player'));
            if (m.role === 'leader' || m.role === 'officer') who.appendChild(document.createTextNode(' \u00B7 ' + ROLE_LABEL[m.role]));
            line.appendChild(who);
            line.appendChild(el('div', { style: 'font-size:0.8rem;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere;' }, m.text || ''));
            var role = st.seat && st.seat.role;
            var staff = role === 'leader' || role === 'officer';
            var mbar = el('div', { style: 'display:flex;gap:6px;margin-top:4px;' });
            if (m.id && m.uid !== st.uid) mbar.appendChild(btn('\u{1F6A9} Report', function () {
                var why = askReason('message');
                if (why === null) return;
                call('reportMessage', { guildId: st.seat.guildId, msgId: m.id, reason: why }).then(function (o) { if (o) toast('\u{1F6A9} Report submitted. Thank you.'); });
            }));
            if (m.id && (m.uid === st.uid || staff)) mbar.appendChild(btn('Delete', function () {
                if (!window.confirm('Delete this message?')) return;
                call('deleteMessage', { guildId: st.seat.guildId, msgId: m.id }).then(function () { paintMessages(); });
            }, 'danger'));
            if (mbar.childNodes.length) line.appendChild(mbar);
            chatList.appendChild(line);
        });
        chatList.scrollTop = chatList.scrollHeight;
    }
    function renderChat(box) {
        box.appendChild(heading('Guild Chat \u00B7 members only'));
        chatList = el('div', { role: 'log', 'aria-live': 'polite', style: 'max-height:280px;overflow-y:auto;margin-bottom:8px;' });
        box.appendChild(chatList);
        var form = el('form', { style: 'display:flex;gap:6px;' });
        var input = el('input', { type: 'text', maxlength: String(MSG_MAX), placeholder: 'Message your guild', autocomplete: 'off', 'aria-label': 'Guild chat message',
            style: 'flex:1;min-width:0;padding:8px 10px;border-radius:10px;border:1px solid var(--border);background:var(--bg-input, rgba(255,255,255,0.04));color:var(--text);font-family:inherit;font-size:0.8rem;' });
        var sendBtn = el('button', { type: 'submit', style: 'padding:8px 14px;background:var(--accent);color:#fff;border:none;border-radius:10px;font-size:0.78rem;font-weight:800;cursor:pointer;font-family:inherit;' }, 'Send');
        form.addEventListener('submit', function (e) {
            e.preventDefault();
            var text = input.value.trim();
            if (!text || !st.seat) return;
            if (window.bqSeedGuard && typeof window.bqSeedGuard.hasSeedPhrase === 'function' && window.bqSeedGuard.hasSeedPhrase(text)) {
                toast('\u26A0\uFE0F That looks like a seed phrase. Never share one.');
                return;
            }
            sendBtn.disabled = true;
            firebase.functions().httpsCallable('guildAction')({ action: 'send', guildId: st.seat.guildId, text: text }).then(function () {
                input.value = '';
                sendBtn.disabled = false;
            }, function (err) {
                sendBtn.disabled = false;
                toast('\u26A0\uFE0F ' + ((err && err.message) || 'Message not sent.'));
            });
        });
        form.appendChild(input);
        form.appendChild(sendBtn);
        box.appendChild(form);
        paintMessages();
        if (!st.chatUnsub) startChat();
    }

    function render() {
        if (!st.root) return;
        if (!attached()) { teardown(); return; }
        var box = card();
        box.appendChild(heading('\u{1F6E1}\uFE0F Guilds'));
        var a = fauth();
        var user = a && a.currentUser;
        if (!user || user.isAnonymous) box.appendChild(muted('Sign in and pick a faction to join a guild.'));
        else if (!st.faction) box.appendChild(muted('Pick a faction to see its guilds.'));
        else if (!launchOpen()) box.appendChild(muted('Guilds open Jan 3: team up with up to 21 players from your faction.'));
        else {
            if (!st.seat && (st.tab === 'mine' || st.tab === 'chat')) st.tab = 'list';
            if (st.seat && st.tab === 'create') st.tab = 'mine';
            tabs(box);
            if (st.tab === 'create') renderCreate(box);
            else if (st.tab === 'mine') renderMine(box);
            else if (st.tab === 'chat') renderChat(box);
            else renderList(box);
        }
        if (st.tab !== 'chat') chatList = null;
        st.root.textContent = '';
        st.root.appendChild(box);
    }

    function mount(id) {
        var root = typeof id === 'string' ? document.getElementById(id) : id;
        if (!root) return;
        var a = fauth();
        var user = a && a.currentUser;
        var uid = user && !user.isAnonymous ? user.uid : '';
        var faction = (typeof currentUser !== 'undefined' && currentUser && currentUser.faction) || '';
        if (faction !== 'cyber_hornets' && faction !== 'honey_badgers') faction = '';
        if (root === st.root && uid === st.uid && faction === st.faction) { render(); return; }
        teardown();
        st.root = root;
        st.uid = uid;
        st.faction = faction;
        st.seat = null; st.guild = null; st.list = []; st.myInvites = []; st.myRequests = [];
        st.roster = []; st.staffInvites = []; st.staffRequests = []; st.messages = []; st.loaded = false;
        render();
        if (uid && faction && launchOpen()) watchSeat();
    }

    window.bqGuilds = { mount: mount, launchOpen: launchOpen, _previewHost: previewHost };
})();
