'use strict';

// Guilds inside factions (Jan 3, 2027 launch). Phil's Dec 7 locked rules:
//   - up to 21 players, one faction only (cyber_hornets or honey_badgers)
//   - one guild per player
//   - any faction member can create one (name, symbol, description) and leads it
//   - only the Leader names (and demotes) up to 3 Officers
//   - Leader or an Officer invites players and approves or rejects join requests
//   - anyone can leave; Leader and Officers kick members, only the Leader kicks
//     Officers; the Leader hands off to an Officer before leaving, and a Leader
//     with no Officers who leaves closes the guild
//   - switching faction removes the player from their guild
//   - each guild has a member-only chat
//
// The client is hostile. Every mutation runs here, inside one Firestore
// transaction that re-reads the caller, the guild, the seat docs and the rate
// row, so the caps (21 members, 3 officers, 1 guild per player) hold under
// races. Firestore rules deny every client write to these collections.
//
// Collections (server writes only):
//   guilds/{gid}                  public card for the faction: name, symbol,
//                                 description, faction, status, memberCount,
//                                 officerCount, leaderName. No uids.
//   guilds/{gid}/members/{uid}    roster (members of that guild read it)
//   guilds/{gid}/messages/{mid}   guild chat (members of that guild read it)
//   guild_members/{uid}           the player's one seat: guildId, faction, role.
//                                 Doc id = uid, so two joins race on one doc.
//   guild_names/{faction}__{key}  name reservation per faction (folded name)
//   guild_invites/{gid}__{uid}    pending invite (invitee and guild staff read):
//                                 guildId, guildName, guildSymbol, faction,
//                                 inviteeUid, inviteeName, invitedByName,
//                                 createdAt, createdAtMs
//   guild_invite_senders/{gid}__{uid}  who sent that invite: invitedByUid,
//                                 guildId. Server only. Kept apart from the
//                                 invite because the invitee reads the invite
//                                 and cannot see the sender's uid elsewhere.
//   guild_requests/{gid}__{uid}   pending join request (requester and staff read)
//   rate_limits/guild_{b}_{uid}   per-player rate windows (expireAt for cleanup)

const chatProfanity = require('./chatProfanity');
const seedGuard = require('./seedGuard');
const { foldName, isExactReservedStaffName } = require('./reservedNames');
const chatReports = require('./chatReports');

const FACTION_IDS = Object.freeze({ cyber_hornets: true, honey_badgers: true });
const MAX_MEMBERS = 21;
const MAX_OFFICERS = 3;
const NAME_MIN = 3;
const NAME_MAX = 24;
const DESC_MAX = 160;
const MSG_MAX = 280;
const USERNAME_MAX = 30;
const MAX_INVITES_PER_GUILD = 30;
const MAX_INVITES_PER_PLAYER = 10;
const MAX_REQUESTS_PER_GUILD = 50;
const MAX_REQUESTS_PER_PLAYER = 5;
// Jan 3, 2027 00:00 ET (05:00 UTC). Before then only admins and the staging
// project can call guildAction.
const LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0);
const STAGING_PROJECTS = Object.freeze({ 'bitcoin-quest-staging': true });

// 21 symbols. A symbol must match one of these exactly.
const SYMBOLS = Object.freeze([
    '\u{1F41D}', '\u{1F9A1}', '\u26A1', '\u{1F525}', '\u{1F6E1}\uFE0F', '\u2694\uFE0F', '\u{1F3F0}',
    '\u{1F315}', '\u{1F680}', '\u{1F48E}', '\u{1F9E1}', '\u{1F5DD}\uFE0F', '\u26CF\uFE0F', '\u{1F409}',
    '\u{1F985}', '\u{1F43A}', '\u{1F981}', '\u{1F332}', '\u{1F30A}', '\u2B50', '\u{1F451}',
]);
const SYMBOL_SET = Object.freeze(SYMBOLS.reduce(function (m, s) { m[s] = true; return m; }, {}));

// Rate windows: [max, windowMs].
const RATES = Object.freeze({
    create: [3, 24 * 60 * 60 * 1000],
    invite: [30, 60 * 60 * 1000],
    request: [10, 60 * 60 * 1000],
    chat: [8, 60 * 1000],
    act: [60, 10 * 60 * 1000],
});

const HIDDEN_NAME = 'Guild under review';
const HIDDEN_SYMBOL = '\u{1F6E1}\uFE0F';
const HIDDEN_DESC = '';
const GUILD_DELETED_COPIES = 'guild_chat_deleted';
const DELETED_COPY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const REASON_MAX = 200;

function copyTimestamp(ms) {
    try { return require('firebase-admin/firestore').Timestamp.fromMillis(ms); } catch (e) { return new Date(ms); }
}
function cleanReasonText(raw) {
    if (typeof raw !== 'string') return '';
    const r = cleanText(raw).trim();
    if (!r || seedGuard.hasSeedPhrase(r)) return '';
    return Array.from(r).slice(0, REASON_MAX).join('');
}
function buildGuildDeletedCopy(gid, mid, m, by, now) {
    const seed = by.seed === true;
    const doc = {
        guildId: gid, msgId: mid,
        authorUid: String(m.uid || ''),
        authorName: Array.from(String(m.name || 'Player')).slice(0, USERNAME_MAX).join(''),
        authorRole: String(m.role || 'member'),
        removedByUid: String(by.byUid || ''),
        removedByName: String(by.byName || ''),
        removedByRole: String(by.byRole || ''),
        removedAtMs: now,
        seedRemoved: seed,
        expireAt: copyTimestamp(now + DELETED_COPY_TTL_MS),
    };
    if (!seed) {
        doc.text = String(m.text || '');
        if (by.reason) doc.reason = by.reason;
    }
    return doc;
}

const ROLE_LEADER = 'leader';
const ROLE_OFFICER = 'officer';
const ROLE_MEMBER = 'member';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|app|gg|me|co|ly|link|site|live|ru|info|biz)\b)/i;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 '\-_.!&]*$/;

function codePoints(s) { return Array.from(String(s || '')).length; }

// Strip control, zero-width and bidi characters; fold whitespace.
function cleanText(raw, opts) {
    const o = opts || {};
    let s = typeof raw === 'string' ? raw : '';
    try { s = s.normalize('NFC'); } catch (e) {}
    s = s.replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, ' ')
        .replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF0-\uFFFB]/g, '');
    if (o.singleLine) s = s.replace(/\n+/g, ' ');
    else s = s.replace(/\n{3,}/g, '\n\n');
    s = s.replace(/[ \u00A0\u2000-\u200A\u202F\u205F\u3000]{2,}/g, ' ').replace(/ *\n */g, '\n').trim();
    return s;
}

function safeUsername(user) {
    const u = user || {};
    const n = cleanText(typeof u.username === 'string' ? u.username : '', { singleLine: true });
    if (!n) return 'Player';
    return Array.from(n).slice(0, USERNAME_MAX).join('');
}

function makeError(HttpsError, code, message) { return new HttpsError(code, message); }


const BLOCKED_NAME_TEXT = "That guild name isn't available. Please pick another.";
// Brand and staff words refused anywhere in a guild name, after foldName
// (case, spacing, punctuation, accents and leetspeak). "mod" is refused as a
// whole word only, so names like "Modern" stay allowed.
const BLOCKED_GUILD_ANYWHERE = Object.freeze(['bitcoinquest', 'bitcoineducation', '603btc', 'needcreations'].map(foldName));
const BLOCKED_GUILD_WORDS = Object.freeze(['mod', 'mods'].map(foldName));
// Letters and digits only, before leet folding, so punctuation such as "!"
// (which foldName reads as "i") cannot hide a blocked word: "mod!" -> "mod".
function stripName(name) {
    let s = String(name || '');
    try { s = s.normalize('NFKD'); } catch (e) {}
    return s.replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}
function isBlockedGuildName(name) {
    const s = String(name || '');
    const stripped = stripName(s);
    const forms = [foldName(s), foldName(stripped)];
    for (let k = 0; k < forms.length; k++) {
        const folded = forms[k];
        for (let i = 0; i < BLOCKED_GUILD_ANYWHERE.length; i++) {
            if (folded.indexOf(BLOCKED_GUILD_ANYWHERE[i]) !== -1) return true;
        }
        if (BLOCKED_GUILD_WORDS.indexOf(folded) !== -1) return true;
    }
    // Words split on spaces; punctuation inside a word is dropped, so
    // "m.o.d" and "m-o-d" read as "mod". Checked on the raw name and on the
    // punctuation-stripped name.
    const lists = [s.split(/\s+/), stripped.split(/\s+/)];
    for (let k = 0; k < lists.length; k++) {
        const words = lists[k];
        for (let i = 0; i < words.length; i++) {
            if (BLOCKED_GUILD_WORDS.indexOf(foldName(words[i])) !== -1) return true;
        }
        // Single letters spaced out: "m o d".
        const letters = words.filter(function (w) { return foldName(w).length === 1; }).map(foldName).join('');
        if (letters && BLOCKED_GUILD_WORDS.indexOf(letters) !== -1) return true;
    }
    return false;
}

// Field validators. Each returns { ok, value, reason }.
function validateName(raw) {
    const s = cleanText(raw, { singleLine: true });
    const n = codePoints(s);
    if (n < NAME_MIN || n > NAME_MAX) return { ok: false, reason: 'Guild name must be ' + NAME_MIN + '-' + NAME_MAX + ' characters.' };
    if (!NAME_RE.test(s)) return { ok: false, reason: 'Guild name can use letters, numbers, spaces and - _ . \' ! & only.' };
    const key = foldName(s);
    if (key.length < 3 || (s.match(/[A-Za-z]/g) || []).length < 2) return { ok: false, reason: 'Guild name needs at least 2 letters.' };
    if (isExactReservedStaffName(s)) return { ok: false, reason: 'That name is reserved.' };
    if (/\b(admin|moderator|official|staff|support)\b/i.test(s)) return { ok: false, reason: 'That name is reserved.' };
    if (isBlockedGuildName(s)) return { ok: false, reason: BLOCKED_NAME_TEXT };
    if (URL_RE.test(s)) return { ok: false, reason: 'Links are not allowed in guild names.' };
    if (chatProfanity.classifyChatText(s)) return { ok: false, reason: 'Please choose a different name.' };
    if (seedGuard.hasSeedPhrase(s)) return { ok: false, reason: 'Please choose a different name.' };
    return { ok: true, value: s, key: key };
}

function validateSymbol(raw) {
    const s = typeof raw === 'string' ? raw : '';
    if (!SYMBOL_SET[s]) return { ok: false, reason: 'Pick a symbol from the list.' };
    return { ok: true, value: s };
}

function validateDescription(raw) {
    const s = cleanText(raw, { singleLine: false });
    if (codePoints(s) > DESC_MAX) return { ok: false, reason: 'Description must be ' + DESC_MAX + ' characters or less.' };
    if (!s) return { ok: true, value: '' };
    if (URL_RE.test(s)) return { ok: false, reason: 'Links are not allowed in guild descriptions.' };
    if (chatProfanity.classifyChatText(s)) return { ok: false, reason: 'Please rewrite the description.' };
    if (seedGuard.hasSeedPhrase(s)) return { ok: false, reason: 'That looks like a seed phrase. Never share one.' };
    return { ok: true, value: s };
}

// Chat follows global chat: hate, scam and spam are refused, ordinary
// profanity is masked. Seed phrases and links are refused before storage; the
// onGuildChatSeedGuard trigger still runs the cross-message window and lock.
function validateMessage(raw) {
    const s = cleanText(raw, { singleLine: false });
    const n = codePoints(s);
    if (n < 1) return { ok: false, reason: 'Message is empty.' };
    if (n > MSG_MAX) return { ok: false, reason: 'Message must be ' + MSG_MAX + ' characters or less.' };
    if (seedGuard.hasSeedPhrase(s)) return { ok: false, code: 'seed', reason: 'That looks like a seed phrase. Never share one, not even with your guild.' };
    if (URL_RE.test(s)) return { ok: false, reason: 'Links are not allowed in guild chat.' };
    const kind = chatProfanity.classifyChatText(s);
    if (kind === 'hate' || kind === 'scam' || kind === 'spam') return { ok: false, reason: 'Message blocked by chat safety.' };
    const text = kind === 'profanity' ? chatProfanity.maskChatProfanity(s) : s;
    return { ok: true, value: text };
}

function planRate(existing, nowMs, max, windowMs) {
    const now = Number(nowMs) || 0;
    if (!existing || !existing.windowStartMs || (now - existing.windowStartMs) >= windowMs) {
        return { ok: true, windowStartMs: now, count: 1 };
    }
    const count = Math.floor(Number(existing.count) || 0);
    if (count >= max) return { ok: false, windowStartMs: existing.windowStartMs, count: count };
    return { ok: true, windowStartMs: existing.windowStartMs, count: count + 1 };
}

// Pure: who leads after the leader goes. Earliest officerSince wins; uid breaks a tie.
function nextLeader(members, leavingUid) {
    const officers = (members || []).filter(function (m) { return m && m.uid !== leavingUid && m.role === ROLE_OFFICER; });
    if (!officers.length) return null;
    officers.sort(function (a, b) {
        const x = Number(a.officerSince) || 0;
        const y = Number(b.officerSince) || 0;
        if (x !== y) return x - y;
        return a.uid < b.uid ? -1 : (a.uid > b.uid ? 1 : 0);
    });
    return officers[0];
}

function inviteId(gid, uid) { return gid + '__' + uid; }

function createGuildHandlers(deps) {
    const options = deps || {};
    const db = options.db;
    const admin = options.admin;
    const HttpsError = options.HttpsError || function (code, message) {
        const err = new Error(message);
        err.code = code;
        return err;
    };
    const nowMs = typeof options.nowMs === 'function' ? options.nowMs : function () { return Date.now(); };
    const isOffline = typeof options.isOffline === 'function' ? options.isOffline : async function () { return false; };
    const projectId = options.projectId || process.env.GCLOUD_PROJECT || '';

    function fail(code, message) { return makeError(HttpsError, code, message); }

    function stamp() {
        if (admin && admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp) {
            return admin.firestore.FieldValue.serverTimestamp();
        }
        return new Date();
    }
    function expireAt(ms) {
        if (admin && admin.firestore && admin.firestore.Timestamp && admin.firestore.Timestamp.fromMillis) {
            return admin.firestore.Timestamp.fromMillis(ms);
        }
        return new Date(ms);
    }

    const guilds = function () { return db.collection('guilds'); };
    const seats = function () { return db.collection('guild_members'); };
    const invites = function () { return db.collection('guild_invites'); };
    const inviteSenders = function () { return db.collection('guild_invite_senders'); };
    function deleteInvite(t, ref) {
        t.delete(ref);
        t.delete(inviteSenders().doc(ref.id));
    }
    const requests = function () { return db.collection('guild_requests'); };
    const names = function () { return db.collection('guild_names'); };
    const moderation = function () { return db.collection('guild_moderation'); };
    const audit = function () { return db.collection('guild_audit'); };
    const deletedCopies = function () { return db.collection(GUILD_DELETED_COPIES); };
    const reports = chatReports;
    const sendMail = options.sendMail;

    function isAdminCtx(context) {
        const token = (context && context.auth && context.auth.token) || {};
        return token.admin === true;
    }
    // Name and symbol stored on invite and request copies. A hidden guild
    // shows the neutral placeholder there too.
    function copyIdentity(g) {
        if (g && g.hidden === true) return { guildName: HIDDEN_NAME, guildSymbol: HIDDEN_SYMBOL };
        return { guildName: g.name, guildSymbol: g.symbol };
    }

    function launchOpen(context) {
        const token = (context && context.auth && context.auth.token) || {};
        if (token.admin === true) return true;
        if (STAGING_PROJECTS[projectId]) return true;
        return nowMs() >= LAUNCH_MS;
    }

    function requireSignedIn(context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Must be signed in.');
        const token = context.auth.token || {};
        const fb = token.firebase || {};
        if (fb.sign_in_provider === 'anonymous') throw fail('permission-denied', 'Account required.');
        return context.auth.uid;
    }

    function requireCaller(context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Must be signed in.');
        const token = context.auth.token || {};
        const fb = token.firebase || {};
        if (fb.sign_in_provider === 'anonymous') throw fail('permission-denied', 'Account required.');
        if (!launchOpen(context)) throw fail('failed-precondition', 'Guilds open on Jan 3.');
        return context.auth.uid;
    }

    function requireId(v, label) {
        if (typeof v !== 'string' || !ID_RE.test(v)) throw fail('invalid-argument', 'Invalid ' + label + '.');
        return v;
    }

    function snapData(s) { return s && s.exists ? (s.data() || {}) : null; }
    function docsOf(q) { return q && q.docs ? q.docs : []; }

    // Caller checks inside the transaction: account, ban, seed lock, faction.
    async function readCaller(t, uid) {
        const userSnap = await t.get(db.collection('users').doc(uid));
        const lockSnap = await t.get(db.collection('account_locks').doc(uid));
        const seatSnap = await t.get(seats().doc(uid));
        return { user: snapData(userSnap), lock: snapData(lockSnap), seat: snapData(seatSnap) };
    }
    function assertCallerOk(c) {
        if (!c.user) throw fail('not-found', 'Account not found.');
        if (c.user.banned === true || c.user.ban_reason) throw fail('permission-denied', 'This account cannot use guilds.');
        if (c.lock && c.lock.locked === true) throw fail('permission-denied', 'This account is locked. Contact support.');
        const f = String(c.user.faction || '');
        if (!FACTION_IDS[f]) throw fail('failed-precondition', 'Choose a faction first.');
        return f;
    }
    // A seat whose faction no longer matches the profile is stale (faction
    // switched). The trigger clears it; callers are refused until then.
    function assertSeatFresh(c, faction) {
        if (c.seat && c.seat.faction !== faction) throw fail('failed-precondition', 'Your guild seat is being updated. Try again in a moment.');
    }

    async function readRate(t, bucket, uid) {
        const ref = db.collection('rate_limits').doc('guild_' + bucket + '_' + uid);
        const snap = await t.get(ref);
        return { ref: ref, data: snapData(snap), bucket: bucket };
    }
    function applyRate(t, rate, now) {
        const cfg = RATES[rate.bucket];
        const planned = planRate(rate.data, now, cfg[0], cfg[1]);
        if (!planned.ok) throw fail('resource-exhausted', 'Too many guild actions. Try again later.');
        return function write() {
            t.set(rate.ref, { windowStartMs: planned.windowStartMs, count: planned.count, expireAt: expireAt(planned.windowStartMs + cfg[1] + 60000) });
        };
    }

    async function readGuild(t, gid) {
        const ref = guilds().doc(gid);
        const snap = await t.get(ref);
        const data = snapData(snap);
        return { ref: ref, data: data };
    }
    function assertActive(g) {
        if (!g.data || g.data.status !== 'active') throw fail('not-found', 'Guild not found.');
    }
    async function readRoster(t, gid) {
        const q = await t.get(guilds().doc(gid).collection('members'));
        return docsOf(q).map(function (d) { return Object.assign({ uid: d.id }, d.data() || {}); });
    }
    async function readPendingFor(t, uid) {
        const inv = await t.get(invites().where('inviteeUid', '==', uid).limit(50));
        const req = await t.get(requests().where('uid', '==', uid).limit(50));
        return { invites: docsOf(inv).map(function (d) { return d.ref; }), requests: docsOf(req).map(function (d) { return d.ref; }) };
    }

    function roleOf(c, gid) {
        if (!c.seat || c.seat.guildId !== gid) return '';
        return c.seat.role || '';
    }
    function requireStaff(c, gid) {
        const r = roleOf(c, gid);
        if (r !== ROLE_LEADER && r !== ROLE_OFFICER) throw fail('permission-denied', 'Only the Leader or an Officer can do that.');
        return r;
    }
    function requireLeader(c, gid) {
        if (roleOf(c, gid) !== ROLE_LEADER) throw fail('permission-denied', 'Only the Leader can do that.');
    }

    // Writes for a player joining a guild (caps checked by the caller).
    function writeJoin(t, g, uid, user, role, now, pending) {
        const name = safeUsername(user);
        const faction = g.data.faction;
        t.set(seats().doc(uid), { guildId: g.ref.id, faction: faction, role: role, joinedAt: now, officerSince: null, updatedAt: stamp() });
        t.set(g.ref.collection('members').doc(uid), { uid: uid, name: name, role: role, joinedAt: now, officerSince: null });
        (pending.invites || []).forEach(function (ref) { deleteInvite(t, ref); });
        (pending.requests || []).forEach(function (ref) { t.delete(ref); });
    }

    // Writes that take one player out (not the leader-close path).
    function writeRemove(t, g, uid) {
        t.delete(seats().doc(uid));
        t.delete(g.ref.collection('members').doc(uid));
    }

    // Close: clears every seat that still points here, the roster, pending
    // invites and requests, and the name reservation. Messages stay, readable
    // only by admins (no one holds a seat).
    function writeClose(t, g, roster, seatSnaps, guildInvites, guildRequests, now) {
        roster.forEach(function (m, i) {
            const seat = seatSnaps[i];
            if (seat && seat.guildId === g.ref.id) t.delete(seats().doc(m.uid));
            t.delete(g.ref.collection('members').doc(m.uid));
        });
        guildInvites.forEach(function (ref) { deleteInvite(t, ref); });
        guildRequests.forEach(function (ref) { t.delete(ref); });
        if (g.data.nameKey) t.delete(names().doc(g.data.faction + '__' + g.data.nameKey));
        t.update(g.ref, { status: 'closed', memberCount: 0, officerCount: 0, closedAt: now, updatedAt: stamp() });
    }
    async function readCloseSet(t, g, roster) {
        const seatSnaps = [];
        for (let i = 0; i < roster.length; i++) seatSnaps.push(snapData(await t.get(seats().doc(roster[i].uid))));
        const inv = await t.get(invites().where('guildId', '==', g.ref.id).limit(MAX_INVITES_PER_GUILD + 20));
        const req = await t.get(requests().where('guildId', '==', g.ref.id).limit(MAX_REQUESTS_PER_GUILD + 20));
        return {
            seatSnaps: seatSnaps,
            invites: docsOf(inv).map(function (d) { return d.ref; }),
            requests: docsOf(req).map(function (d) { return d.ref; }),
        };
    }

    // Leader exit when the leader cannot be asked (faction switch, account
    // removal): earliest-appointed Officer takes over; no Officers closes.
    async function exitSeat(t, uid, seat, now) {
        const g = await readGuild(t, seat.guildId);
        if (!g.data || g.data.status !== 'active') {
            return { plan: 'stale', write: function () { t.delete(seats().doc(uid)); } };
        }
        const roster = await readRoster(t, g.ref.id);
        const me = roster.filter(function (m) { return m.uid === uid; })[0] || null;
        const role = me ? me.role : seat.role;
        if (role === ROLE_LEADER) {
            const heir = nextLeader(roster, uid);
            if (!heir) {
                const set = await readCloseSet(t, g, roster);
                return { plan: 'closed', guildId: g.ref.id, write: function () { writeClose(t, g, roster, set.seatSnaps, set.invites, set.requests, now); } };
            }
            return {
                plan: 'handoff', guildId: g.ref.id, heir: heir.uid,
                write: function () {
                    writeRemove(t, g, uid);
                    t.update(seats().doc(heir.uid), { role: ROLE_LEADER, officerSince: null, updatedAt: stamp() });
                    t.update(g.ref.collection('members').doc(heir.uid), { role: ROLE_LEADER, officerSince: null });
                    t.update(g.ref, {
                        memberCount: Math.max(0, (Number(g.data.memberCount) || 1) - 1),
                        officerCount: Math.max(0, (Number(g.data.officerCount) || 1) - 1),
                        leaderName: heir.name || 'Player', updatedAt: stamp(),
                    });
                },
            };
        }
        return {
            plan: 'left', guildId: g.ref.id,
            write: function () {
                writeRemove(t, g, uid);
                const patch = { memberCount: Math.max(0, (Number(g.data.memberCount) || 1) - 1), updatedAt: stamp() };
                if (role === ROLE_OFFICER) patch.officerCount = Math.max(0, (Number(g.data.officerCount) || 1) - 1);
                t.update(g.ref, patch);
            },
        };
    }

    // Called by the users/{uid} trigger (and usable from any future faction
    // switch callable). Idempotent: a seat already in newFaction, or no seat,
    // does nothing. Pending invites and requests are faction-bound and dropped.
    async function exitForFactionChange(uid, newFaction) {
        if (typeof uid !== 'string' || !uid) return { plan: 'none' };
        let result = { plan: 'none' };
        await db.runTransaction(async function (t) {
            result = { plan: 'none' };
            const seatSnap = await t.get(seats().doc(uid));
            const seat = snapData(seatSnap);
            const pending = await readPendingFor(t, uid);
            const staleSeat = seat && seat.faction !== newFaction;
            let exit = null;
            if (staleSeat) exit = await exitSeat(t, uid, seat, nowMs());
            // Writes start here.
            if (exit) { exit.write(); result = { plan: exit.plan, guildId: exit.guildId || seat.guildId }; }
            pending.invites.forEach(function (ref) { deleteInvite(t, ref); });
            pending.requests.forEach(function (ref) { t.delete(ref); });
        });
        return result;
    }

    // ---- actions ----

    async function actCreate(uid, data) {
        const name = validateName(data.name);
        if (!name.ok) throw fail('invalid-argument', name.reason);
        const symbol = validateSymbol(data.symbol);
        if (!symbol.ok) throw fail('invalid-argument', symbol.reason);
        const desc = validateDescription(data.description);
        if (!desc.ok) throw fail('invalid-argument', desc.reason);
        const gref = guilds().doc();
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            if (c.seat) throw fail('failed-precondition', 'You are already in a guild.');
            const nameRef = names().doc(faction + '__' + name.key);
            const nameSnap = await t.get(nameRef);
            const rateC = await readRate(t, 'create', uid);
            const rateA = await readRate(t, 'act', uid);
            const pending = await readPendingFor(t, uid);
            if (nameSnap && nameSnap.exists) throw fail('already-exists', 'A guild in your faction already uses that name.');
            const now = nowMs();
            const wC = applyRate(t, rateC, now);
            const wA = applyRate(t, rateA, now);
            // Writes.
            wC(); wA();
            t.create(nameRef, { guildId: gref.id, faction: faction, createdAt: stamp() });
            t.create(gref, {
                faction: faction, name: name.value, nameKey: name.key, symbol: symbol.value, description: desc.value,
                status: 'active', memberCount: 1, officerCount: 0, leaderName: safeUsername(c.user),
                createdAt: stamp(), createdAtMs: now, updatedAt: stamp(),
            });
            writeJoin(t, { ref: gref, data: { faction: faction } }, uid, c.user, ROLE_LEADER, now, pending);
        });
        return { ok: true, guildId: gref.id };
    }

    // Leader or Officer changes the name, symbol or description. Each real
    // change writes a server-only audit row (who, role, old/new, when).
    // While a moderator hides the guild, edits change the saved original,
    // and the public card keeps the placeholder until it is unhidden.
    async function actEdit(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const want = {};
        if (data.name !== undefined) {
            const n = validateName(data.name);
            if (!n.ok) throw fail('invalid-argument', n.reason);
            want.name = n.value; want.nameKey = n.key;
        }
        if (data.symbol !== undefined) {
            const sy = validateSymbol(data.symbol);
            if (!sy.ok) throw fail('invalid-argument', sy.reason);
            want.symbol = sy.value;
        }
        if (data.description !== undefined) {
            const d = validateDescription(data.description);
            if (!d.ok) throw fail('invalid-argument', d.reason);
            want.description = d.value;
        }
        if (!Object.keys(want).length) throw fail('invalid-argument', 'Nothing to change.');
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            const rateA = await readRate(t, 'act', uid);
            assertActive(g);
            const role = requireStaff(c, gid);
            const hidden = g.data.hidden === true;
            const modRef = moderation().doc(gid);
            const mod = hidden ? (snapData(await t.get(modRef)) || {}) : null;
            const cur = hidden ? {
                name: typeof mod.name === 'string' ? mod.name : '',
                nameKey: typeof mod.nameKey === 'string' ? mod.nameKey : foldName(mod.name || ''),
                symbol: mod.symbol, description: mod.description,
            } : { name: g.data.name, nameKey: g.data.nameKey || foldName(g.data.name || ''), symbol: g.data.symbol, description: g.data.description };
            const changes = {};
            ['name', 'symbol', 'description'].forEach(function (f) {
                if (want[f] !== undefined && want[f] !== cur[f]) changes[f] = { old: cur[f] === undefined ? '' : cur[f], new: want[f] };
            });
            const rename = !!changes.name && want.nameKey !== cur.nameKey;
            let newNameRef = null;
            let oldNameRef = null;
            if (rename) {
                newNameRef = names().doc(g.data.faction + '__' + want.nameKey);
                oldNameRef = names().doc(g.data.faction + '__' + cur.nameKey);
                const taken = await t.get(newNameRef);
                if (taken && taken.exists && (taken.data() || {}).guildId !== gid) throw fail('already-exists', 'A guild in your faction already uses that name.');
            }
            let copies = [];
            if (!hidden && (changes.name || changes.symbol)) {
                const inv = await t.get(invites().where('guildId', '==', gid).limit(MAX_INVITES_PER_GUILD + 1));
                const req = await t.get(requests().where('guildId', '==', gid).limit(MAX_REQUESTS_PER_GUILD + 1));
                copies = docsOf(inv).concat(docsOf(req)).map(function (d) { return d.ref; });
            }
            const wA = applyRate(t, rateA, nowMs());
            wA();
            if (!Object.keys(changes).length) return;
            const now = nowMs();
            if (rename) {
                t.set(newNameRef, { guildId: gid, faction: g.data.faction, createdAt: stamp() });
                if (oldNameRef.path !== newNameRef.path) t.delete(oldNameRef);
            }
            if (hidden) {
                const saved = {};
                Object.keys(changes).forEach(function (f) { saved[f] = changes[f].new; });
                if (changes.name) saved.nameKey = want.nameKey;
                t.set(modRef, saved, { merge: true });
                t.update(g.ref, { updatedAt: stamp() });
            } else {
                const patch = { updatedAt: stamp() };
                Object.keys(changes).forEach(function (f) { patch[f] = changes[f].new; });
                if (changes.name) patch.nameKey = want.nameKey;
                t.update(g.ref, patch);
                const ident = {};
                if (changes.name) ident.guildName = changes.name.new;
                if (changes.symbol) ident.guildSymbol = changes.symbol.new;
                copies.forEach(function (ref) { t.update(ref, ident); });
            }
            t.create(audit().doc(), {
                guildId: gid, faction: g.data.faction, uid: uid, role: role,
                changes: changes, whileHidden: hidden, at: stamp(), atMs: now,
            });
        });
        return { ok: true };
    }

    // Moderators and admins (the admin claim) hide a guild's name, symbol and
    // description while they review. The originals move to guild_moderation
    // (server only) and the public card shows a neutral placeholder.
    async function actHide(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Moderators only.');
        const gid = requireId(data.guildId, 'guild');
        await db.runTransaction(async function (t) {
            const g = await readGuild(t, gid);
            assertActive(g);
            if (g.data.hidden === true) return;
            const inv = await t.get(invites().where('guildId', '==', gid).limit(MAX_INVITES_PER_GUILD + 1));
            const req = await t.get(requests().where('guildId', '==', gid).limit(MAX_REQUESTS_PER_GUILD + 1));
            const now = nowMs();
            t.set(moderation().doc(gid), {
                guildId: gid, name: g.data.name, nameKey: g.data.nameKey || foldName(g.data.name || ''),
                symbol: g.data.symbol, description: g.data.description || '',
                hiddenByUid: uid, hiddenAt: stamp(), hiddenAtMs: now,
            });
            t.update(g.ref, { hidden: true, name: HIDDEN_NAME, symbol: HIDDEN_SYMBOL, description: HIDDEN_DESC, updatedAt: stamp() });
            docsOf(inv).concat(docsOf(req)).forEach(function (d) { t.update(d.ref, { guildName: HIDDEN_NAME, guildSymbol: HIDDEN_SYMBOL }); });
            t.create(audit().doc(), { guildId: gid, faction: g.data.faction, uid: uid, role: 'admin', action: 'hide', at: stamp(), atMs: now });
        });
        return { ok: true };
    }

    async function actUnhide(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Moderators only.');
        const gid = requireId(data.guildId, 'guild');
        let nameKept = false;
        await db.runTransaction(async function (t) {
            nameKept = false;
            const g = await readGuild(t, gid);
            assertActive(g);
            if (g.data.hidden !== true) return;
            const modRef = moderation().doc(gid);
            const mod = snapData(await t.get(modRef));
            const inv = await t.get(invites().where('guildId', '==', gid).limit(MAX_INVITES_PER_GUILD + 1));
            const req = await t.get(requests().where('guildId', '==', gid).limit(MAX_REQUESTS_PER_GUILD + 1));
            const name = mod && typeof mod.name === 'string' ? mod.name : g.data.name;
            const nameKey = (mod && mod.nameKey) || foldName(name);
            const symbol = mod && mod.symbol ? mod.symbol : g.data.symbol;
            const description = mod && typeof mod.description === 'string' ? mod.description : '';
            // The saved name may have been taken by another guild meanwhile.
            const nameRef = names().doc(g.data.faction + '__' + nameKey);
            const res = snapData(await t.get(nameRef));
            nameKept = !!(res && res.guildId && res.guildId !== gid);
            const now = nowMs();
            if (nameKept) {
                t.update(g.ref, {
                    hidden: false, name: HIDDEN_NAME, nameKey: foldName(HIDDEN_NAME), symbol: symbol, description: description, updatedAt: stamp(),
                });
                docsOf(inv).concat(docsOf(req)).forEach(function (d) { t.update(d.ref, { guildName: HIDDEN_NAME, guildSymbol: symbol }); });
                // Keep the saved original so staff can rename it.
                t.set(modRef, { guildId: gid, name: name, nameKey: nameKey, symbol: symbol, description: description, namePending: true }, { merge: true });
            } else {
                if (!res) t.set(nameRef, { guildId: gid, faction: g.data.faction, createdAt: stamp() });
                t.update(g.ref, {
                    hidden: false, name: name, nameKey: nameKey, symbol: symbol, description: description, updatedAt: stamp(),
                });
                docsOf(inv).concat(docsOf(req)).forEach(function (d) { t.update(d.ref, { guildName: name, guildSymbol: symbol }); });
                t.delete(modRef);
            }
            t.create(audit().doc(), {
                guildId: gid, faction: g.data.faction, uid: uid, role: 'admin', action: 'unhide', nameKept: nameKept, at: stamp(), atMs: now,
            });
        });
        if (nameKept) {
            return { ok: true, nameKept: true, message: 'Unhidden, but the saved name is now used by another guild. The placeholder name stays until the guild picks a new name.' };
        }
        return { ok: true, nameKept: false };
    }

    // Profile report. Written only by the server, with the shared per-player
    // report limit (10/hour and 10/day) and one report per reporter and
    // profile per 24 hours.
    async function actReportProfile(uid, data) {
        const target = typeof data.reportedUid === 'string' ? data.reportedUid.trim() : '';
        if (!target || target.length > 128 || target.indexOf('/') !== -1) throw fail('invalid-argument', 'Invalid player.');
        if (target === uid) throw fail('invalid-argument', 'You cannot report yourself.');
        const reason = chatReports.cleanReason(data.reason, fail);
        let reportId = '';
        let unavailable = false;
        await db.runTransaction(async function (t) {
            unavailable = false;
            const userSnap = await t.get(db.collection('users').doc(uid));
            const lockSnap = await t.get(db.collection('account_locks').doc(uid));
            const validTarget = target !== '.' && target !== '..' && !/^__.*__$/.test(target);
            const targetSnap = validTarget ? await t.get(db.collection('users').doc(target)) : null;
            const rateSnap = await t.get(chatReports.rateRef(db, uid));
            const ddRef = chatReports.dedupeRef(db, uid, 'profile_' + target);
            const ddSnap = await t.get(ddRef);
            const u = snapData(userSnap);
            const lock = snapData(lockSnap);
            if (!u) throw fail('not-found', 'Account not found.');
            if (u.banned === true || u.ban_reason) throw fail('permission-denied', 'This account cannot send reports.');
            if (lock && lock.locked === true) throw fail('permission-denied', 'This account is locked. Contact support.');
            const now = nowMs();
            if (chatReports.dedupeActive(snapData(ddSnap), now)) throw fail('already-exists', 'Already reported');
            const plan = chatReports.planReportRate(snapData(rateSnap), now);
            if (!plan.ok) throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.');
            const tu = snapData(targetSnap);
            t.set(chatReports.rateRef(db, uid), chatReports.rateRow(plan, expireAt(Math.max(plan.windowStartMs + 60 * 60 * 1000, plan.dayStartMs + 24 * 60 * 60 * 1000) + 60000)));
            // Keep the rate charge for a refused attempt. No report,
            // dedupe marker or notification is written.
            if (!tu) { unavailable = true; return; }
            const ref = db.collection('reports').doc();
            reportId = ref.id;
            t.set(ddRef, chatReports.dedupeRow(uid, now, expireAt(now + 24 * 60 * 60 * 1000 + 60000)));
            t.set(ref, chatReports.baseReport({
                reportedUid: target, reportedName: safeUsername(tu),
                reporterUid: uid, reporterName: safeUsername(u), reason: reason, note: chatReports.cleanNote(data.note),
            }, now, stamp()));
            t.set(db.collection('admin_notifications').doc(), chatReports.notification({ source: 'profile', reason: reason }, ref.id, stamp()));
        });
        if (unavailable) throw fail('failed-precondition', 'This report could not be submitted. Please try again later.');
        return { reported: true, reportId: reportId };
    }

    // Report a guild's name, symbol or description: existing reports
    // collection, same per-player report limit as chat reports.
    async function actReportGuild(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const field = typeof data.field === 'string' ? data.field : '';
        if (chatReports.GUILD_FIELDS.indexOf(field) === -1) throw fail('invalid-argument', 'Pick what you are reporting.');
        const reason = chatReports.cleanReason(data.reason, fail);
        let reportId = '';
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            assertCallerOk(c);
            const g = await readGuild(t, gid);
            assertActive(g);
            if (g.data.faction !== String(c.user.faction || '')) throw fail('permission-denied', 'You can only report guilds in your faction.');
            const mod = g.data.hidden === true ? (snapData(await t.get(moderation().doc(gid))) || {}) : null;
            const rateSnap = await t.get(chatReports.rateRef(db, uid));
            const ddRef = chatReports.dedupeRef(db, uid, 'guild_' + gid + '_' + field);
            const ddSnap = await t.get(ddRef);
            const now = nowMs();
            if (chatReports.dedupeActive(snapData(ddSnap), now)) throw fail('already-exists', 'Already reported');
            const plan = chatReports.planReportRate(snapData(rateSnap), now);
            if (!plan.ok) throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.');
            t.set(ddRef, chatReports.dedupeRow(uid, now, expireAt(now + 24 * 60 * 60 * 1000 + 60000)));
            const shown = mod || g.data;
            const ref = db.collection('reports').doc();
            reportId = ref.id;
            t.set(chatReports.rateRef(db, uid), chatReports.rateRow(plan, expireAt(Math.max(plan.windowStartMs + 60 * 60 * 1000, plan.dayStartMs + 24 * 60 * 60 * 1000) + 60000)));
            t.set(ref, chatReports.baseReport({
                source: 'guild', guildId: gid, guildField: field, faction: String(g.data.faction || ''),
                guildName: String(shown.name || ''), guildSymbol: String(shown.symbol || ''), guildDescription: String(shown.description || ''),
                reportedUid: null, reporterUid: uid, reporterName: safeUsername(c.user), reason: reason, note: chatReports.cleanNote(data.note),
            }, now, stamp()));
            t.set(db.collection('admin_notifications').doc(), chatReports.notification({ source: 'guild', guildField: field, reason: reason }, ref.id, stamp()));
        });
        return { reported: true, reportId: reportId };
    }

    // Report one guild chat message (members of that guild only).
    async function actReportMessage(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const mid = requireId(data.msgId, 'message');
        const reason = chatReports.cleanReason(data.reason, fail);
        let reportId = '';
        let snippetText = '';
        let saved = null;
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            assertActive(g);
            if (!roleOf(c, gid)) throw fail('permission-denied', 'Only guild members can report here.');
            const msgs = guilds().doc(gid).collection('messages');
            const m = snapData(await t.get(msgs.doc(mid)));
            if (!m) throw fail('not-found', 'That message is gone.');
            if (m.uid === uid) throw fail('invalid-argument', 'You cannot report your own message.');
            let ctx = [];
            try { ctx = chatReports.contextOf(docsOf(await t.get(msgs.orderBy('atMs', 'desc').limit(chatReports.CONTEXT_MESSAGES)))); } catch (e) { ctx = []; }
            const rateSnap = await t.get(chatReports.rateRef(db, uid));
            const ddRef = chatReports.dedupeRef(db, uid, 'guildmsg_' + gid + '_' + mid);
            const ddSnap = await t.get(ddRef);
            const now = nowMs();
            if (chatReports.dedupeActive(snapData(ddSnap), now)) throw fail('already-exists', 'Already reported');
            const plan = chatReports.planReportRate(snapData(rateSnap), now);
            if (!plan.ok) throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.');
            t.set(ddRef, chatReports.dedupeRow(uid, now, expireAt(now + 24 * 60 * 60 * 1000 + 60000)));
            const ref = db.collection('reports').doc();
            reportId = ref.id;
            snippetText = typeof m.text === 'string' ? m.text : '';
            saved = chatReports.baseReport({
                source: 'guild_chat', guildId: gid, messageId: mid,
                reportedUid: typeof m.uid === 'string' ? m.uid : null,
                reportedName: typeof m.name === 'string' ? m.name.slice(0, 40) : '',
                reporterUid: uid, reporterName: safeUsername(c.user), reason: reason, note: chatReports.cleanNote(data.note),
                messageText: snippetText.slice(0, MSG_MAX), contextMessages: ctx, contextCount: ctx.length,
            }, now, stamp());
            t.set(chatReports.rateRef(db, uid), chatReports.rateRow(plan, expireAt(Math.max(plan.windowStartMs + 60 * 60 * 1000, plan.dayStartMs + 24 * 60 * 60 * 1000) + 60000)));
            t.set(ref, saved);
            t.set(db.collection('admin_notifications').doc(), chatReports.notification(saved, ref.id, stamp()));
        });
        return { reported: true, reportId: reportId };
    }

    // Guild chat: the author, the Leader or an Officer removes one message.
    // A copy for admins (guild_chat_deleted, TTL on expireAt) and the delete
    // commit together, like faction chat.
    async function actDeleteMessage(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const mid = requireId(data.msgId, 'message');
        const reason = cleanReasonText(data.reason);
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            assertActive(g);
            const role = roleOf(c, gid);
            if (!role) throw fail('permission-denied', 'Only guild members can do that.');
            const ref = guilds().doc(gid).collection('messages').doc(mid);
            const m = snapData(await t.get(ref));
            if (!m) throw fail('not-found', 'That message is gone.');
            const own = m.uid === uid;
            const staff = role === ROLE_LEADER || role === ROLE_OFFICER;
            if (!own && !staff) throw fail('permission-denied', 'Only the Leader or an Officer can remove that message.');
            if (!own && m.role === 'admin') throw fail('permission-denied', 'Only an admin can remove that message.');
            if (!own && role === ROLE_OFFICER && m.role === ROLE_LEADER) throw fail('permission-denied', 'Only the Leader can remove that message.');
            const copyRef = deletedCopies().doc(gid + '__' + mid);
            const exists = !!(await t.get(copyRef)).exists;
            const now = nowMs();
            if (!exists) {
                t.set(copyRef, buildGuildDeletedCopy(gid, mid, m, {
                    byUid: uid, byName: safeUsername(c.user), byRole: own && !staff ? 'author' : role,
                    reason: own ? '' : reason, seed: m.seedBlocked === true || seedGuard.hasSeedPhrase(String(m.text || '')),
                }, now));
            }
            t.delete(ref);
        });
        return { ok: true };
    }

    // Resolve an invitee by username (exact, case-folded username_lower).
    async function actInvite(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const uname = cleanText(data.username, { singleLine: true }).toLowerCase();
        if (!uname || codePoints(uname) > USERNAME_MAX) throw fail('invalid-argument', 'Enter a username.');
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            const rateI = await readRate(t, 'invite', uid);
            const rateA = await readRate(t, 'act', uid);
            assertActive(g);
            requireStaff(c, gid);
            const found = await t.get(db.collection('users').where('username_lower', '==', uname).limit(1));
            const hit = docsOf(found)[0];
            if (!hit) throw fail('not-found', 'No player with that username.');
            const target = hit.id;
            const tuser = hit.data() || {};
            if (target === uid) throw fail('invalid-argument', 'You are already in this guild.');
            if (String(tuser.faction || '') !== g.data.faction) throw fail('failed-precondition', 'That player is not in your faction.');
            if (tuser.banned === true || tuser.ban_reason) throw fail('failed-precondition', 'That player cannot join guilds.');
            const tseat = snapData(await t.get(seats().doc(target)));
            if (tseat) throw fail('failed-precondition', 'That player is already in a guild.');
            const invRef = invites().doc(inviteId(gid, target));
            const existing = await t.get(invRef);
            if (existing && existing.exists) throw fail('already-exists', 'That player already has an invite.');
            const guildInv = await t.get(invites().where('guildId', '==', gid).limit(MAX_INVITES_PER_GUILD + 1));
            const theirInv = await t.get(invites().where('inviteeUid', '==', target).limit(MAX_INVITES_PER_PLAYER + 1));
            if (docsOf(guildInv).length >= MAX_INVITES_PER_GUILD) throw fail('resource-exhausted', 'This guild has too many pending invites.');
            if (docsOf(theirInv).length >= MAX_INVITES_PER_PLAYER) throw fail('resource-exhausted', 'That player has too many pending invites.');
            if ((Number(g.data.memberCount) || 0) >= MAX_MEMBERS) throw fail('failed-precondition', 'This guild is full (21/21).');
            const now = nowMs();
            const wI = applyRate(t, rateI, now);
            const wA = applyRate(t, rateA, now);
            wI(); wA();
            t.create(invRef, {
                guildId: gid, guildName: copyIdentity(g.data).guildName, guildSymbol: copyIdentity(g.data).guildSymbol, faction: g.data.faction,
                inviteeUid: target, inviteeName: safeUsername(tuser), invitedByName: safeUsername(c.user),
                createdAt: stamp(), createdAtMs: now,
            });
            t.set(inviteSenders().doc(invRef.id), { invitedByUid: uid, guildId: gid });
        });
        return { ok: true };
    }

    async function actCancelInvite(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const target = requireId(data.uid, 'player');
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            requireStaff(c, gid);
            const ref = invites().doc(inviteId(gid, target));
            const snap = await t.get(ref);
            if (!snap || !snap.exists) throw fail('not-found', 'Invite not found.');
            deleteInvite(t, ref);
        });
        return { ok: true };
    }

    async function actRespondInvite(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const accept = data.accept === true;
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const invRef = invites().doc(inviteId(gid, uid));
            const inv = snapData(await t.get(invRef));
            if (!inv || inv.inviteeUid !== uid) throw fail('not-found', 'Invite not found.');
            if (!accept) { deleteInvite(t, invRef); return; }
            const faction = assertCallerOk(c);
            const g = await readGuild(t, gid);
            const pending = await readPendingFor(t, uid);
            const rateA = await readRate(t, 'act', uid);
            assertActive(g);
            if (c.seat) throw fail('failed-precondition', 'Leave your current guild first.');
            if (g.data.faction !== faction) throw fail('failed-precondition', 'This guild is in another faction.');
            if ((Number(g.data.memberCount) || 0) >= MAX_MEMBERS) throw fail('failed-precondition', 'This guild is full (21/21).');
            const now = nowMs();
            const wA = applyRate(t, rateA, now);
            wA();
            if (pending.invites.map(function (r) { return r.path; }).indexOf(invRef.path) === -1) pending.invites.push(invRef);
            writeJoin(t, g, uid, c.user, ROLE_MEMBER, now, pending);
            t.update(g.ref, { memberCount: (Number(g.data.memberCount) || 0) + 1, updatedAt: stamp() });
        });
        return { ok: true, joined: accept };
    }

    async function actRequest(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            const g = await readGuild(t, gid);
            const reqRef = requests().doc(inviteId(gid, uid));
            const existing = await t.get(reqRef);
            const invSnap = await t.get(invites().doc(inviteId(gid, uid)));
            const rateR = await readRate(t, 'request', uid);
            const rateA = await readRate(t, 'act', uid);
            assertActive(g);
            if (c.seat) throw fail('failed-precondition', 'Leave your current guild first.');
            if (g.data.faction !== faction) throw fail('failed-precondition', 'This guild is in another faction.');
            if (existing && existing.exists) throw fail('already-exists', 'Request already sent.');
            if (invSnap && invSnap.exists) throw fail('failed-precondition', 'You already have an invite to this guild. Accept it instead.');
            if ((Number(g.data.memberCount) || 0) >= MAX_MEMBERS) throw fail('failed-precondition', 'This guild is full (21/21).');
            const guildReq = await t.get(requests().where('guildId', '==', gid).limit(MAX_REQUESTS_PER_GUILD + 1));
            const mine = await t.get(requests().where('uid', '==', uid).limit(MAX_REQUESTS_PER_PLAYER + 1));
            if (docsOf(guildReq).length >= MAX_REQUESTS_PER_GUILD) throw fail('resource-exhausted', 'This guild has too many pending requests.');
            if (docsOf(mine).length >= MAX_REQUESTS_PER_PLAYER) throw fail('resource-exhausted', 'You have too many pending requests.');
            const now = nowMs();
            const wR = applyRate(t, rateR, now);
            const wA = applyRate(t, rateA, now);
            wR(); wA();
            t.create(reqRef, {
                guildId: gid, guildName: copyIdentity(g.data).guildName, guildSymbol: copyIdentity(g.data).guildSymbol, faction: g.data.faction,
                uid: uid, name: safeUsername(c.user), createdAt: stamp(), createdAtMs: now,
            });
        });
        return { ok: true };
    }

    async function actCancelRequest(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        await db.runTransaction(async function (t) {
            const ref = requests().doc(inviteId(gid, uid));
            const snap = snapData(await t.get(ref));
            if (!snap || snap.uid !== uid) throw fail('not-found', 'Request not found.');
            t.delete(ref);
        });
        return { ok: true };
    }

    async function actRespondRequest(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const target = requireId(data.uid, 'player');
        const approve = data.approve === true;
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            const reqRef = requests().doc(inviteId(gid, target));
            const req = snapData(await t.get(reqRef));
            assertActive(g);
            requireStaff(c, gid);
            if (!req || req.uid !== target) throw fail('not-found', 'Request not found.');
            if (!approve) { t.delete(reqRef); return; }
            const tuser = snapData(await t.get(db.collection('users').doc(target)));
            const tlock = snapData(await t.get(db.collection('account_locks').doc(target)));
            const tseat = snapData(await t.get(seats().doc(target)));
            const pending = await readPendingFor(t, target);
            const rateA = await readRate(t, 'act', uid);
            if (!tuser || tuser.banned === true || tuser.ban_reason || (tlock && tlock.locked === true)) {
                t.delete(reqRef);
                return;
            }
            if (String(tuser.faction || '') !== g.data.faction) throw fail('failed-precondition', 'That player is no longer in your faction.');
            if (tseat) throw fail('failed-precondition', 'That player is already in a guild.');
            if ((Number(g.data.memberCount) || 0) >= MAX_MEMBERS) throw fail('failed-precondition', 'This guild is full (21/21).');
            const now = nowMs();
            const wA = applyRate(t, rateA, now);
            wA();
            if (pending.requests.map(function (r) { return r.path; }).indexOf(reqRef.path) === -1) pending.requests.push(reqRef);
            writeJoin(t, g, target, tuser, ROLE_MEMBER, now, pending);
            t.update(g.ref, { memberCount: (Number(g.data.memberCount) || 0) + 1, updatedAt: stamp() });
        });
        return { ok: true, approved: approve };
    }

    // Leader-only role changes and handoff; Leader/Officer kicks.
    async function actRole(uid, data, kind) {
        const gid = requireId(data.guildId, 'guild');
        const target = requireId(data.uid, 'player');
        if (target === uid) throw fail('invalid-argument', 'Pick another member.');
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            const mRef = g.ref.collection('members').doc(target);
            const m = snapData(await t.get(mRef));
            const tseat = snapData(await t.get(seats().doc(target)));
            const rateA = await readRate(t, 'act', uid);
            assertActive(g);
            if (!m || !tseat || tseat.guildId !== gid) throw fail('not-found', 'That player is not in this guild.');
            const myRole = roleOf(c, gid);
            const officers = Number(g.data.officerCount) || 0;
            const now = nowMs();
            if (kind === 'promote') {
                requireLeader(c, gid);
                if (m.role !== ROLE_MEMBER) throw fail('failed-precondition', 'Only members can be promoted.');
                if (officers >= MAX_OFFICERS) throw fail('failed-precondition', 'A guild can have at most 3 Officers.');
                applyRate(t, rateA, now)();
                t.update(mRef, { role: ROLE_OFFICER, officerSince: now });
                t.update(seats().doc(target), { role: ROLE_OFFICER, officerSince: now, updatedAt: stamp() });
                t.update(g.ref, { officerCount: officers + 1, updatedAt: stamp() });
            } else if (kind === 'demote') {
                requireLeader(c, gid);
                if (m.role !== ROLE_OFFICER) throw fail('failed-precondition', 'That player is not an Officer.');
                applyRate(t, rateA, now)();
                t.update(mRef, { role: ROLE_MEMBER, officerSince: null });
                t.update(seats().doc(target), { role: ROLE_MEMBER, officerSince: null, updatedAt: stamp() });
                t.update(g.ref, { officerCount: Math.max(0, officers - 1), updatedAt: stamp() });
            } else if (kind === 'handoff') {
                requireLeader(c, gid);
                if (m.role !== ROLE_OFFICER) throw fail('failed-precondition', 'Hand off to an Officer.');
                applyRate(t, rateA, now)();
                // The old leader becomes an Officer, so the officer count is unchanged.
                t.update(mRef, { role: ROLE_LEADER, officerSince: null });
                t.update(seats().doc(target), { role: ROLE_LEADER, officerSince: null, updatedAt: stamp() });
                t.update(g.ref.collection('members').doc(uid), { role: ROLE_OFFICER, officerSince: now });
                t.update(seats().doc(uid), { role: ROLE_OFFICER, officerSince: now, updatedAt: stamp() });
                t.update(g.ref, { leaderName: m.name || 'Player', updatedAt: stamp() });
            } else if (kind === 'kick') {
                if (m.role === ROLE_LEADER) throw fail('permission-denied', 'The Leader cannot be kicked.');
                if (m.role === ROLE_OFFICER) requireLeader(c, gid);
                else if (myRole !== ROLE_LEADER && myRole !== ROLE_OFFICER) throw fail('permission-denied', 'Only the Leader or an Officer can do that.');
                applyRate(t, rateA, now)();
                writeRemove(t, g, target);
                const patch = { memberCount: Math.max(0, (Number(g.data.memberCount) || 1) - 1), updatedAt: stamp() };
                if (m.role === ROLE_OFFICER) patch.officerCount = Math.max(0, officers - 1);
                t.update(g.ref, patch);
            } else {
                throw fail('invalid-argument', 'Unknown action.');
            }
        });
        return { ok: true };
    }

    async function actLeave(uid, data, forceClose) {
        const gid = requireId(data.guildId, 'guild');
        let plan = 'left';
        await db.runTransaction(async function (t) {
            plan = 'left';
            const seat = snapData(await t.get(seats().doc(uid)));
            if (!seat || seat.guildId !== gid) throw fail('not-found', 'You are not in this guild.');
            const g = await readGuild(t, gid);
            if (!g.data || g.data.status !== 'active') { t.delete(seats().doc(uid)); plan = 'stale'; return; }
            const roster = await readRoster(t, gid);
            const me = roster.filter(function (m) { return m.uid === uid; })[0];
            const role = me ? me.role : seat.role;
            if (role === ROLE_LEADER) {
                const officers = roster.filter(function (m) { return m.role === ROLE_OFFICER; }).length;
                if (!forceClose && officers > 0) throw fail('failed-precondition', 'Hand off to an Officer before you leave.');
                const set = await readCloseSet(t, g, roster);
                writeClose(t, g, roster, set.seatSnaps, set.invites, set.requests, nowMs());
                plan = 'closed';
                return;
            }
            if (forceClose) throw fail('permission-denied', 'Only the Leader can do that.');
            writeRemove(t, g, uid);
            const patch = { memberCount: Math.max(0, (Number(g.data.memberCount) || 1) - 1), updatedAt: stamp() };
            if (role === ROLE_OFFICER) patch.officerCount = Math.max(0, (Number(g.data.officerCount) || 1) - 1);
            t.update(g.ref, patch);
        });
        return { ok: true, plan: plan };
    }

    async function actSend(uid, data) {
        const gid = requireId(data.guildId, 'guild');
        const msg = validateMessage(data.text);
        if (!msg.ok) throw fail(msg.code === 'seed' ? 'failed-precondition' : 'invalid-argument', msg.reason);
        const ref = guilds().doc(gid).collection('messages').doc();
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const faction = assertCallerOk(c);
            assertSeatFresh(c, faction);
            const g = await readGuild(t, gid);
            const rateC = await readRate(t, 'chat', uid);
            assertActive(g);
            const role = roleOf(c, gid);
            if (!role) throw fail('permission-denied', 'Only guild members can chat here.');
            const now = nowMs();
            applyRate(t, rateC, now)();
            t.create(ref, { uid: uid, name: safeUsername(c.user), role: role, text: msg.value, ts: stamp(), atMs: now });
        });
        return { ok: true, id: ref.id };
    }

    // ---- account deletion ----
    // Called by deleteAccount (purgeAccount) before the profile doc is
    // deleted. Safe to run twice and in either order with the users/{uid}
    // removal trigger, which calls exitForFactionChange.
    const RATE_BUCKETS = Object.keys(RATES);

    async function allDocs(query) {
        const snap = await query.get();
        return docsOf(snap);
    }

    // Takes the player out of their seat with the same Leader handoff as a
    // faction change or a removed profile (exitSeat). Then, if the guild is
    // still active and the deleted player was its Leader but no Leader is
    // left on the roster, hand off again. A guild with no seat cannot be
    // changed by anyone, so it is closed the way the last Leader's exit does.
    async function releaseSeatForDeletion(uid) {
        let plan = 'none';
        await db.runTransaction(async function (t) {
            plan = 'none';
            const seat = snapData(await t.get(seats().doc(uid)));
            if (!seat || !seat.guildId) return;
            const exit = await exitSeat(t, uid, seat, nowMs());
            exit.write();
            plan = exit.plan;
        });
        return plan;
    }

    async function repairLeaderless(gid, uid) {
        let plan = 'none';
        await db.runTransaction(async function (t) {
            plan = 'none';
            const g = await readGuild(t, gid);
            if (!g.data || g.data.status !== 'active') return;
            const roster = await readRoster(t, gid);
            if (roster.some(function (m) { return m.role === ROLE_LEADER; })) return;
            const seatSnaps = [];
            for (let i = 0; i < roster.length; i++) seatSnaps.push(snapData(await t.get(seats().doc(roster[i].uid))));
            const heir = nextLeader(roster, uid);
            const heirSeat = heir ? seatSnaps[roster.indexOf(heir)] : null;
            if (!heir || !heirSeat || heirSeat.guildId !== gid) {
                // Nobody can lead it any more: close it like a Leader with no
                // Officers who leaves.
                const set = await readCloseSet(t, g, roster);
                writeClose(t, g, roster, set.seatSnaps, set.invites, set.requests, nowMs());
                plan = 'closed';
                return;
            }
            plan = 'handoff';
            t.update(seats().doc(heir.uid), { role: ROLE_LEADER, officerSince: null, updatedAt: stamp() });
            t.update(g.ref.collection('members').doc(heir.uid), { role: ROLE_LEADER, officerSince: null });
            t.update(g.ref, {
                officerCount: Math.max(0, (Number(g.data.officerCount) || 1) - 1),
                leaderName: heir.name || 'Player', updatedAt: stamp(),
            });
        });
        return plan;
    }

    // Removes one deleted account from guilds. batcher is deleteAccount's
    // batcher (400 writes per commit). helpers.deletedLabel is its
    // "[deleted]" label.
    async function purgeDeletedAccount(uid, username, batcher, helpers) {
        const h = helpers || {};
        const label = h.deletedLabel || '[deleted]';
        const out = { seat: 'none', messages: 0, invites: 0, requests: 0 };
        if (typeof uid !== 'string' || !uid) return out;
        const name = cleanText(typeof username === 'string' ? username : '', { singleLine: true });
        const myName = name ? Array.from(name).slice(0, USERNAME_MAX).join('') : '';

        // 1. Seat, roster row, counts, Leader handoff or close.
        const seatBefore = snapData(await seats().doc(uid).get());
        const ledGuilds = new Set();
        // Guilds this player leads or led, by uid: the seat says leader, or
        // the roster row says leader. Used for the card name below.
        const ledByUid = new Set();
        if (seatBefore && seatBefore.guildId) {
            ledGuilds.add(String(seatBefore.guildId));
            if (seatBefore.role === ROLE_LEADER) ledByUid.add(String(seatBefore.guildId));
        }
        // Guilds whose roster still lists the player (a seat lost earlier).
        const guildDocs = await allDocs(guilds());
        for (let i = 0; i < guildDocs.length; i++) {
            const m = snapData(await guildDocs[i].ref.collection('members').doc(uid).get());
            if (m) ledGuilds.add(guildDocs[i].id);
            if (m && m.role === ROLE_LEADER) ledByUid.add(guildDocs[i].id);
        }
        out.seat = await releaseSeatForDeletion(uid);

        // 2. Their guild chat messages, in every guild (also ones they left).
        //    Each guild's own messages subcollection is read, so no other
        //    "messages" collection is touched and no group index is needed.
        for (let i = 0; i < guildDocs.length; i++) {
            const mine = await allDocs(guildDocs[i].ref.collection('messages').where('uid', '==', uid));
            for (let j = 0; j < mine.length; j++) { await batcher.remove(mine[j].ref); out.messages++; }
        }

        // 2b. Deleted-message copies: copies of their own messages go.
        //     On copies of other people's messages that they removed, their
        //     uid and name as the remover are cleared; the role stays.
        const gcopies = await allDocs(deletedCopies());
        for (let i = 0; i < gcopies.length; i++) {
            const gc = gcopies[i].data() || {};
            if (gc.authorUid === uid) await batcher.remove(gcopies[i].ref);
            else if (gc.removedByUid === uid) await batcher.update(gcopies[i].ref, { removedByUid: '', removedByName: label });
        }
        // 2c. Audit rows keep the change but not the deleted player's uid.
        const audits = await allDocs(audit().where('uid', '==', uid));
        for (let i = 0; i < audits.length; i++) await batcher.update(audits[i].ref, { uid: '', name: label });

        // 3. Invites to them, invites they sent (by the sender uid kept in
        //    guild_invite_senders), and requests by them.
        const gone = new Set();
        const invTo = await allDocs(invites().where('inviteeUid', '==', uid));
        for (let i = 0; i < invTo.length; i++) {
            await batcher.remove(invTo[i].ref);
            await batcher.remove(inviteSenders().doc(invTo[i].id));
            gone.add(invTo[i].id);
            out.invites++;
        }
        const sent = await allDocs(inviteSenders().where('invitedByUid', '==', uid));
        for (let i = 0; i < sent.length; i++) {
            await batcher.remove(sent[i].ref);
            if (gone.has(sent[i].id)) continue;
            await batcher.remove(invites().doc(sent[i].id));
            out.invites++;
        }
        // Fallback for invites saved before the sender uid was recorded: the
        // sender's name becomes "[deleted]". Invites that have a sender record
        // are matched by uid only, so a player who now has the old name keeps
        // the invites they sent.
        if (myName) {
            const byName = await allDocs(invites().where('invitedByName', '==', myName));
            for (let i = 0; i < byName.length; i++) {
                const d = byName[i].data() || {};
                if (d.inviteeUid === uid || gone.has(byName[i].id)) continue;
                const rec = snapData(await inviteSenders().doc(byName[i].id).get());
                if (rec && rec.invitedByUid) continue;
                if (d.invitedByName === label) continue;
                await batcher.update(byName[i].ref, { invitedByName: label });
            }
        }
        const reqBy = await allDocs(requests().where('uid', '==', uid));
        for (let i = 0; i < reqBy.length; i++) { await batcher.remove(reqBy[i].ref); out.requests++; }

        // 4. Leftover seat or roster rows, and leaderName on the guild card.
        await batcher.remove(seats().doc(uid));
        // A roster row left without a seat (the seat was lost some other
        // way) is removed here, and the counts are corrected once.
        for (let i = 0; i < guildDocs.length; i++) {
            const gid = guildDocs[i].id;
            await db.runTransaction(async function (t) {
                const m = snapData(await t.get(guilds().doc(gid).collection('members').doc(uid)));
                if (!m) return;
                const seat = snapData(await t.get(seats().doc(uid)));
                if (seat && seat.guildId === gid) return;
                const g = await readGuild(t, gid);
                t.delete(guilds().doc(gid).collection('members').doc(uid));
                if (!g.data || g.data.status !== 'active') return;
                const patch = { memberCount: Math.max(0, (Number(g.data.memberCount) || 1) - 1), updatedAt: stamp() };
                if (m.role === ROLE_OFFICER) patch.officerCount = Math.max(0, (Number(g.data.officerCount) || 1) - 1);
                t.update(g.ref, patch);
            });
        }
        await batcher.flush();
        for (const gid of ledGuilds) {
            const p = await repairLeaderless(gid, uid);
            if (p !== 'none') out.seat = out.seat + '+' + p;
        }
        // No name-based repair: a card name is only a snapshot, and matching
        // it could repair or close a guild this player never led.
        // leaderName on the card has no uid, so the card is relabelled only
        // for guilds this player led by uid (seat or roster row read above).
        // Matching by name could blank another guild's Leader name when the
        // deleted player later took a renamed Leader's old name.
        for (const gid of ledByUid) {
            const g = snapData(await guilds().doc(gid).get());
            // A guild that handed off now shows the new Leader: leave it.
            if (!g || g.leaderName === label) continue;
            if (g.status === 'active') {
                const roster = await allDocs(guilds().doc(gid).collection('members'));
                if (roster.some(function (m) { return (m.data() || {}).role === ROLE_LEADER; })) continue;
            }
            await batcher.update(guilds().doc(gid), { leaderName: label });
        }

        // 5. Per-player rate windows.
        for (let i = 0; i < RATE_BUCKETS.length; i++) {
            await batcher.remove(db.collection('rate_limits').doc('guild_' + RATE_BUCKETS[i] + '_' + uid));
        }
        return out;
    }

    const ACTIONS = {
        create: actCreate,
        edit: actEdit,
        hide: function (uid, d, context) { return actHide(uid, d, context); },
        unhide: function (uid, d, context) { return actUnhide(uid, d, context); },
        reportProfile: actReportProfile,
        reportGuild: actReportGuild,
        reportMessage: actReportMessage,
        deleteMessage: actDeleteMessage,
        invite: actInvite,
        cancelInvite: actCancelInvite,
        respondInvite: actRespondInvite,
        request: actRequest,
        cancelRequest: actCancelRequest,
        respondRequest: actRespondRequest,
        promote: function (uid, d) { return actRole(uid, d, 'promote'); },
        demote: function (uid, d) { return actRole(uid, d, 'demote'); },
        handoff: function (uid, d) { return actRole(uid, d, 'handoff'); },
        kick: function (uid, d) { return actRole(uid, d, 'kick'); },
        leave: function (uid, d) { return actLeave(uid, d, false); },
        close: function (uid, d) { return actLeave(uid, d, true); },
        send: actSend,
    };

    async function guildAction(data, context) {
        const body0 = data && typeof data === 'object' ? data : {};
        if (body0.action === 'reportProfile') {
            // Profile reports are not part of the guild launch, so no launch gate.
            const puid = requireSignedIn(context);
            if (await isOffline()) throw fail('unavailable', 'The app is in maintenance. Try again soon.');
            return actReportProfile(puid, body0, context);
        }
        const uid = requireCaller(context);
        const body = data && typeof data === 'object' ? data : {};
        const action = typeof body.action === 'string' ? body.action : '';
        if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) throw fail('invalid-argument', 'Unknown guild action.');
        if (await isOffline()) throw fail('unavailable', 'The app is in maintenance. Try again soon.');
        return ACTIONS[action](uid, body, context);
    }

    return { guildAction: guildAction, exitForFactionChange: exitForFactionChange, purgeDeletedAccount: purgeDeletedAccount };
}

// users/{uid} write: a faction change (or a removed profile) leaves the guild.
function factionChangeFromEvent(event) {
    const ch = event && event.data;
    if (!ch) return null;
    const before = ch.before && ch.before.exists ? (ch.before.data() || {}) : null;
    const after = ch.after && ch.after.exists ? (ch.after.data() || {}) : null;
    const was = before ? String(before.faction || '') : '';
    const now = after ? String(after.faction || '') : '';
    if (!was || was === now) return null;
    return { uid: String((event.params && event.params.uid) || ''), newFaction: now };
}

function bindGuilds(functionsV1, deps) {
    const handlers = createGuildHandlers(Object.assign({ HttpsError: functionsV1.https.HttpsError }, deps || {}));
    const opts = { enforceAppCheck: true, timeoutSeconds: 30 };
    return {
        guildAction: functionsV1.runWith(opts).https.onCall(handlers.guildAction),
        exitForFactionChange: handlers.exitForFactionChange,
    };
}


function guildMessagePath(path) {
    const m = /^guilds\/([A-Za-z0-9_-]+)\/messages\/([A-Za-z0-9_-]+)$/.exec(String(path || ''));
    return m ? { guildId: m[1], msgId: m[2] } : null;
}

// Seed guard: save a copy without any text, then delete, in one batch.
async function recordSeedRemoval(db, path, now) {
    const hit = guildMessagePath(path);
    if (!db || !hit || typeof db.batch !== 'function') return false;
    const ref = db.collection('guilds').doc(hit.guildId).collection('messages').doc(hit.msgId);
    const snap = await ref.get();
    if (!snap || !snap.exists) return false;
    const batch = db.batch();
    batch.set(db.collection(GUILD_DELETED_COPIES).doc(hit.guildId + '__' + hit.msgId),
        buildGuildDeletedCopy(hit.guildId, hit.msgId, snap.data() || {}, { byUid: '', byName: '', byRole: 'seed_guard', seed: true }, now));
    batch.delete(ref);
    await batch.commit();
    return true;
}

function buildSeedCopy(path, m, now) {
    const hit = guildMessagePath(path);
    if (!hit) return null;
    return {
        id: hit.guildId + '__' + hit.msgId,
        doc: buildGuildDeletedCopy(hit.guildId, hit.msgId, m || {}, { byUid: '', byName: '', byRole: 'seed_guard', seed: true }, now),
    };
}

// A delete that cannot finish yet hides the message instead. Keep the no-text
// copy now. Never replaces an existing copy.
async function recordSeedHidden(db, path, now) {
    const hit = guildMessagePath(path);
    if (!db || !hit) return false;
    const copyRef = db.collection(GUILD_DELETED_COPIES).doc(hit.guildId + '__' + hit.msgId);
    if ((await copyRef.get()).exists) return false;
    const snap = await db.collection('guilds').doc(hit.guildId).collection('messages').doc(hit.msgId).get();
    if (!snap || !snap.exists) return false;
    await copyRef.set(buildSeedCopy(path, snap.data() || {}, now).doc);
    return true;
}

module.exports = {
    FACTION_IDS: FACTION_IDS,
    MAX_MEMBERS: MAX_MEMBERS,
    MAX_OFFICERS: MAX_OFFICERS,
    NAME_MIN: NAME_MIN,
    NAME_MAX: NAME_MAX,
    DESC_MAX: DESC_MAX,
    MSG_MAX: MSG_MAX,
    LAUNCH_MS: LAUNCH_MS,
    SYMBOLS: SYMBOLS,
    RATES: RATES,
    cleanText: cleanText,
    validateName: validateName,
    validateSymbol: validateSymbol,
    validateDescription: validateDescription,
    validateMessage: validateMessage,
    nextLeader: nextLeader,
    planRate: planRate,
    factionChangeFromEvent: factionChangeFromEvent,
    createGuildHandlers: createGuildHandlers,
    bindGuilds: bindGuilds,
    GUILD_DELETED_COPIES: GUILD_DELETED_COPIES,
    HIDDEN_NAME: HIDDEN_NAME,
    isBlockedGuildName: isBlockedGuildName,
    buildGuildDeletedCopy: buildGuildDeletedCopy,
    recordSeedRemoval: recordSeedRemoval,
    recordSeedHidden: recordSeedHidden,
    buildSeedCopy: buildSeedCopy,
};
