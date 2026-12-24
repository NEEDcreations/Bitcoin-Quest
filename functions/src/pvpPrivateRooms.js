'use strict';

// Private PvP rooms (Premium perk, Phil's locked rules, Dec 17, 2026).
//
// - Only CREATING a room needs Premium (or the admin claim). The check runs
//   here on the server, never in the client.
// - Joining is free for anyone signed in (guests included) who has the
//   invite link or code. Guests can battle but cannot chat (same as DMs).
// - Room chat goes through pvpRoomSendMessage only. Clients cannot write
//   rooms, members, messages, codes or owners (firestore.rules). Every
//   message passes the seed phrase guard (a phrase is never stored; the
//   writer is locked and admins are alerted, same as global chat) and the
//   strict chat filter. The onPvpRoomMessageSeedGuard trigger also catches a
//   phrase split across several messages.
// - Seed-locked accounts cannot create, join, chat or battle in rooms.
// - Reports from inside a room go to the existing reports collection
//   (admin review) with the room's last messages copied by the server, so
//   a reporter cannot fake the context.
// - Battles reuse pvpCreateMatch with a roomId: the waiting entry lives in
//   pvp_private_rooms/{roomId}/lobby/{uid} instead of the public lobby, and
//   every other rule (pair lock, hourly caps, guest stamps, server questions)
//   is the normal PvP path. Rewards are not: every private room match, ranked
//   or unranked, gives no XP, no OrangeTix, no PvP badges and no other reward
//   (Phil, Nov 18 and Dec 3, 2026). Ranked only means the match counts on the
//   PvP leaderboard (Phil, Dec 20, 2026), and only the first
//   RANKED_PAIR_PER_DAY ranked matches per pair of players per reward day do.

const crypto = require('crypto');
const pvpFlow = require('./pvpFlow');
const { offsetDateKey } = require('./offsetDay');
const premiumAccess = require('./premiumAccess');
const premiumPricing = require('./premiumPricing');
const faucetGuard = require('./faucetGuard');
const rateLimitSalt = require('./rateLimitSalt');
const { Timestamp } = require('firebase-admin/firestore');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// ---- Limits (one place; change here) ----
const LIMITS = Object.freeze({
    maxMembers: 8,                 // owner included
    roomTtlMs: 12 * HOUR,          // a room closes itself 12 hours after it opens
    openRoomsPerOwner: 1,          // one open room per Premium player
    createsPerDay: 6,              // rooms opened per player per reward day
    messageMaxLen: 280,
    messagesPerMinute: 12,         // per player, across rooms
    joinsPerHour: 20,              // per player; slows invite-code guessing
    reportsPerHour: 10,
    reportContextMessages: 25,     // last messages copied into a report
    readyPerMinute: 20,
    hostBanListMax: 200,           // kicked players remembered per host
    joinsPerHourPerAppCheck: 20,   // join attempts per App Check token (hashed)
    joinsPerHourPerIp: 40,         // join attempts per network / IP (hashed)
    banAdminPerHour: 60,           // host ban-list reads + unbans
});

const COL = Object.freeze({
    rooms: 'pvp_private_rooms',
    codes: 'pvp_room_codes',
    owners: 'pvp_room_owners',
    rate: 'rate_limits',
    reports: 'reports',
    adminNotifications: 'admin_notifications',
});

// No 0/O/1/I/L so a code read aloud is not ambiguous. 31^8 ≈ 8.5e11 codes.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LEN = 8;
const CODE_RE = new RegExp('^[' + CODE_ALPHABET + ']{' + CODE_LEN + '}$');
const ROOM_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const UID_RE = /^[A-Za-z0-9:_-]{4,128}$/;
// Per-token / per-IP join rate docs live 2 days after their last write.
const JOIN_NETWORK_RATE_TTL_MS = 2 * 24 * HOUR;
const REPORT_REASONS = Object.freeze(['spam', 'scam', 'harassment', 'inappropriate', 'impersonation', 'cheating', 'other']);

function newCode(randomInt) {
    const ri = randomInt || crypto.randomInt;
    let s = '';
    for (let i = 0; i < CODE_LEN; i++) s += CODE_ALPHABET[ri(CODE_ALPHABET.length)];
    return s;
}

// Accepts "abcd-efgh", " ABCDEFGH ", or an invite link ending in the code.
function normalizeCode(raw) {
    let s = String(raw || '').trim();
    const m = s.match(/(?:pvp-room[\/=:])([A-Za-z0-9-]{8,12})\s*$/);
    if (m) s = m[1];
    s = s.toUpperCase().replace(/[\s-]/g, '');
    return CODE_RE.test(s) ? s : '';
}

function inviteUrl(code) {
    return 'https://bitcoineducation.quest/#pvp-room/' + code;
}

// Ranked vs unranked private matches (Phil, Dec 20, 2026).
// The host picks the room's mode. A match copies the mode when it is created,
// so a later change never touches a match that already started.
// Fail closed: only ranked === true counts on the PvP leaderboard.
const RANKED_AGREE_MS = 2 * 60 * 1000;   // an agreement covers matches started within 2 minutes
const MODE_CHOICES_MAX = 16;            // per-member choices kept on the room (room holds 8)

// Pure: what the host asked for. true / 'ranked' -> ranked; everything else -> unranked.
function parseRankedChoice(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.ranked === true) return true;
    if (data.matchMode === 'ranked' || data.mode === 'ranked') return true;
    return false;
}

// Pure: room mode. Missing or non-boolean ranked reads as unranked.
function roomRanked(room) {
    return !!room && room.ranked === true;
}

function modeVersion(room) {
    const v = Number(room && room.modeVersion);
    return Number.isInteger(v) && v > 0 ? v : 0;
}

// Pure: did this player agree to the room's current mode recently?
function hasAgreed(room, uid, nowMs) {
    const a = room && room.modeChoices && room.modeChoices[uid];
    if (!a || typeof a !== 'object') return false;
    if (a.agreed !== true) return false;
    if (Number(a.version) !== modeVersion(room)) return false;
    if ((a.ranked === true) !== roomRanked(room)) return false;
    const at = Number(a.atMs) || 0;
    return at > 0 && at <= nowMs + 5000 && nowMs - at <= RANKED_AGREE_MS;
}

// Pure: a private room match is ranked only if the room is ranked AND both
// players agreed to that ranked mode (fail closed).
function planRoomMatchMode(room, p1Uid, p2Uid, nowMs) {
    if (!roomRanked(room)) return { ranked: false, why: 'unranked' };
    if (!hasAgreed(room, p1Uid, nowMs) || !hasAgreed(room, p2Uid, nowMs)) return { ranked: false, why: 'not_agreed' };
    return { ranked: true, why: 'agreed' };
}

// Pure: is this a private room match? Decided only from the server-written
// answer key (clients cannot read or write pvp_answer_keys). A key that
// carries either private stamp counts as private.
function isPrivateRoomMatch(keyData) {
    if (!keyData || typeof keyData !== 'object') return false;
    if (typeof keyData.privateRoomId === 'string' && keyData.privateRoomId) return true;
    return Object.prototype.hasOwnProperty.call(keyData, 'privateRanked');
}

// Pure: does this settled match count on the PvP leaderboard (W/L, streaks)?
// Public matches always do. Private room matches only when the server stamped
// privateRanked === true on the answer key at create time. Leaderboard only:
// no private room match gives rewards or PvP badges (see givesNoRewards).
function matchCountsOnLeaderboard(keyData) {
    if (!isPrivateRoomMatch(keyData)) return true;
    return keyData.privateRanked === true;
}

// Pure: private room matches (ranked or unranked) give no XP, OrangeTix, PvP
// badges, pvpPlayed credit or combo credit. Public matches are unchanged.
function givesNoRewards(keyData) {
    return isPrivateRoomMatch(keyData);
}

// ---- Badge-eligible PvP totals ----
// Ranked private matches count wins, losses and streaks on the PvP
// leaderboard, but those numbers must never unlock a PvP badge, not even
// later when a public match runs the badge check (Red Team, Dec 23, 2026).
// So each player also has badge-only totals that count public matches only:
//   pvpBadgeWins, pvpBadgeWinStreak, pvpBadgeBestStreak.
// They are written only by settlePvpMatch. Until a player's first ranked
// private match they are absent, and absent means "same as the public
// totals" (every match before private rooms was public). At that first
// ranked private match the badge totals are frozen at their current value
// before the ranked result is applied.
const BADGE_WINS = 'pvpBadgeWins';
const BADGE_STREAK = 'pvpBadgeWinStreak';
const BADGE_BEST = 'pvpBadgeBestStreak';

function whole(v) {
    const n = Math.floor(Number(v) || 0);
    return n > 0 ? n : 0;
}

// Pure: badge totals to use as the "before" state for this player.
function badgeTotalsBefore(user) {
    const u = user || {};
    if (typeof u[BADGE_WINS] === 'number') {
        return { wins: whole(u[BADGE_WINS]), streak: whole(u[BADGE_STREAK]), best: whole(u[BADGE_BEST]) };
    }
    return { wins: whole(u.pvpWins), streak: whole(u.pvpWinStreak), best: whole(u.pvpBestStreak) };
}

// Pure: user-doc fields for the badge totals after this settled match.
//   kind 'public'  -> public result applied to the badge totals
//   kind 'ranked'  -> badge totals frozen (initialized if absent)
//   otherwise      -> nothing
// planStreak(streak, best, outcome, leaver) is pvpFlow.planStreakUpdate.
function planBadgeTotals(user, kind, p, planStreak) {
    const u = user || {};
    const before = badgeTotalsBefore(u);
    if (kind === 'ranked') {
        if (typeof u[BADGE_WINS] === 'number') return {};
        const out = {};
        out[BADGE_WINS] = before.wins;
        out[BADGE_STREAK] = before.streak;
        out[BADGE_BEST] = before.best;
        return out;
    }
    if (kind !== 'public') return {};
    // Players who never played a ranked private match keep today's fields;
    // their badge totals are just their public totals.
    if (typeof u[BADGE_WINS] !== 'number') return {};
    const s = planStreak(before.streak, before.best, p && p.outcome, p && p.leaver === true);
    const out = {};
    out[BADGE_WINS] = before.wins + whole(p && p.pvpWins);
    out[BADGE_STREAK] = s.pvpWinStreak;
    out[BADGE_BEST] = s.pvpBestStreak;
    return out;
}

// ---- Win-trading guard for ranked private matches ----
// Only the first RANKED_PAIR_PER_DAY ranked private matches between the same
// two players per reward day (offsetDateKey, 5 AM UTC) count on the
// leaderboard. Later ones are played as unranked. Counted at create, in the
// pvpCreateMatch transaction, on one server-only doc per pair and day
// (pvp_private_ranked_pairs). The pair id is order-independent (same hash as
// the pair lock). Fail closed: anything unreadable or odd -> unranked.
const RANKED_PAIR_PER_DAY = 3;
const PAIR_COUNT_COL = 'pvp_private_ranked_pairs';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function pairRankedDayDocId(uidA, uidB, dayKey) {
    const a = typeof uidA === 'string' ? uidA : '';
    const b = typeof uidB === 'string' ? uidB : '';
    if (!a || !b || a === b || typeof dayKey !== 'string' || !DAY_RE.test(dayKey)) return '';
    return pvpFlow.pvpPairLockId(a, b) + '_' + dayKey;
}

// Pure: snap is the counter doc snapshot read in the create transaction (or
// null when no doc id could be built). Returns whether this match is ranked
// and the new count to write.
function planPairRankedCap(snap, dayKey) {
    if (!snap || !dayKey) return { ranked: false, capped: true, why: 'unreadable', count: null };
    if (!snap.exists) return { ranked: true, capped: false, why: 'first', count: 1 };
    const d = snap.data() || {};
    const used = d.count;
    if (typeof used !== 'number' || !Number.isInteger(used) || used < 0) {
        return { ranked: false, capped: true, why: 'bad_count', count: null };
    }
    if (d.day != null && d.day !== dayKey) return { ranked: false, capped: true, why: 'bad_day', count: null };
    if (used >= RANKED_PAIR_PER_DAY) return { ranked: false, capped: true, why: 'pair_cap', count: null };
    return { ranked: true, capped: false, why: 'under_cap', count: used + 1 };
}

function roomOpen(room, nowMs) {
    return !!room && room.status === 'open' && Number(room.expiresAtMs) > nowMs;
}

function isMember(room, uid) {
    return !!room && Array.isArray(room.memberUids) && room.memberUids.indexOf(uid) !== -1;
}

// Pure: may this caller join this room right now? hostBanned = the host's
// ban list (pvp_room_owners/{host}.bannedUids), which outlives one room.
function planJoin(room, uid, nowMs, hostBanned) {
    if (!room) return { ok: false, code: 'not-found', why: 'no_room' };
    if (!roomOpen(room, nowMs)) return { ok: false, code: 'failed-precondition', why: 'closed' };
    if (isMember(room, uid)) return { ok: true, already: true };
    if ((Array.isArray(room.bannedUids) && room.bannedUids.indexOf(uid) !== -1)
        || (Array.isArray(hostBanned) && hostBanned.indexOf(uid) !== -1)) {
        return { ok: false, code: 'permission-denied', why: 'removed' };
    }
    const max = Number(room.maxMembers) || LIMITS.maxMembers;
    if ((room.memberUids || []).length >= max) return { ok: false, code: 'resource-exhausted', why: 'full' };
    return { ok: true, already: false };
}

// Pure: one fixed window (pvpFlow.planRateWindow), shared by every bucket.
function planRate(existing, nowMs, max, windowMs) {
    return pvpFlow.planRateWindow(existing, nowMs, max, windowMs);
}

// Pure: trim and check a chat message. Never logs the text.
function cleanMessage(raw) {
    if (typeof raw !== 'string') return { ok: false, why: 'empty' };
    const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (!text) return { ok: false, why: 'empty' };
    if (text.length > LIMITS.messageMaxLen) return { ok: false, why: 'too_long' };
    return { ok: true, text: text };
}

function reportContext(docs) {
    return (docs || []).map(function (d) {
        const m = (typeof d.data === 'function' ? d.data() : d) || {};
        return {
            id: d.id || '',
            // Display name only: no per-message author uid in the snapshot.
            name: typeof m.name === 'string' ? m.name.slice(0, 40) : '',
            text: typeof m.text === 'string' ? m.text.slice(0, LIMITS.messageMaxLen) : '',
            createdAtMs: Number(m.createdAtMs) || 0,
        };
    }).sort(function (a, b) { return a.createdAtMs - b.createdAtMs; });
}

function makePvpRoomHandlers(deps) {
    const db = deps.db;
    const admin = deps.admin;
    const HttpsError = deps.HttpsError;
    const FieldValue = admin.firestore.FieldValue;
    const now = deps.now || function () { return Date.now(); };
    const randomInt = deps.randomInt || crypto.randomInt;
    const isLocked = deps.isLocked || (async function () { return false; });
    const moderate = deps.moderateText || function () { return { clean: true, reason: '' }; };
    const scanSeed = deps.scanSeed || function () { return false; };
    const seedGuardServer = deps.seedGuardServer || null;
    const newId = deps.newId || function () { return db.collection(COL.rooms).doc().id; };
    const isStaging = deps.isStaging === true;
    const perksStartMs = Number(deps.perksStartMs) > 0 ? Number(deps.perksStartMs) : premiumPricing.PERKS_START_MS;

    // Private rooms open with the other Premium perks (Jan 3, 2027 12:00 AM ET).
    // Admins, and on staging the QA override doc epoch_pass_config/staging
    // (a start at or before now, or pvpRoomsOpen: true), can use them early.
    async function roomsOpenFor(auth, nowMs) {
        if (nowMs >= perksStartMs) return true;
        if (premiumAccess.isAdminAuth(auth)) return true;
        if (!isStaging) return false;
        try {
            const s = await db.collection('epoch_pass_config').doc('staging').get();
            const o = s.exists ? (s.data() || {}) : null;
            if (!o) return false;
            if (o.pvpRoomsOpen === true) return true;
            const st = Number(o.startMs);
            return st > 0 && st <= nowMs;
        } catch (e) { return false; }
    }
    async function requireRoomsOpen(auth, nowMs) {
        if (!(await roomsOpenFor(auth, nowMs))) {
            throw fail('failed-precondition', 'Private PvP rooms open on Jan 3, 2027.', 'not_started');
        }
    }

    function fail(code, message, reason) {
        const e = new HttpsError(code, message, reason ? { reason: reason } : undefined);
        return e;
    }

    function requireAuth(context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Sign in first.');
        return context.auth;
    }

    function requireRealAccount(auth, what) {
        if (premiumAccess.isAnonymous(auth)) throw fail('permission-denied', 'Sign in with an account to ' + what + '.', 'guest');
    }

    async function requireUnlocked(uid) {
        let locked = true;
        try { locked = await isLocked(db, uid); } catch (e) { locked = true; }
        if (locked) throw fail('permission-denied', 'This account is locked. Contact support.', 'account_locked');
    }

    function roomIdArg(data) {
        const id = data && data.roomId;
        if (typeof id !== 'string' || !ROOM_ID_RE.test(id)) throw fail('invalid-argument', 'Invalid room.');
        return id;
    }

    function rateRef(bucket, uid) {
        return db.collection(COL.rate).doc('pvproom_' + bucket + '_' + uid);
    }

    async function chargeRate(tx, bucket, uid, max, windowMs, nowMs, message) {
        const ref = rateRef(bucket, uid);
        const snap = await tx.get(ref);
        const plan = planRate(snap.exists ? snap.data() : null, nowMs, max, windowMs);
        return { ok: plan.ok, apply: function () { tx.set(ref, { windowStartMs: plan.windowStartMs, count: plan.count }); }, message: message };
    }

    async function joinNetworkRefs(context, nowMs) {
        const out = [];
        const req = context && context.rawRequest;
        let token = '';
        try {
            const h = req && req.headers ? (req.headers['x-firebase-appcheck'] || '') : '';
            token = typeof h === 'string' ? h.trim() : '';
        } catch (e) { token = ''; }
        let ip = '';
        try { ip = req ? String(faucetGuard.clientIpFromRequest(req) || '') : ''; } catch (e) { ip = ''; }
        if (ip === 'unknown') ip = '';
        if (!token && !ip) return out;
        let secret = null;
        try { secret = await rateLimitSalt.loadRateLimitSecret(db, nowMs); } catch (e) { secret = null; }
        if (!secret) return out;
        try {
            if (token) {
                out.push({ id: rateLimitSalt.networkRateDocIdFromSecret('pvproom_join_app_', crypto.createHash('sha256').update(token).digest('hex'), nowMs, secret), max: LIMITS.joinsPerHourPerAppCheck });
            }
            if (ip) {
                out.push({ id: rateLimitSalt.networkRateDocIdFromSecret('pvproom_join_ip_', ip, nowMs, secret), max: LIMITS.joinsPerHourPerIp });
            }
        } catch (e) { return []; }
        return out;
    }

    async function displayName(uid, auth, fallback) {
        const u = await db.collection('users').doc(uid).get();
        const username = u.exists ? String((u.data() || {}).username || '') : '';
        if (username) return pvpFlow.safeDisplayName(username);
        if (premiumAccess.isAnonymous(auth)) return pvpFlow.guestBattleName(fallback);
        return 'Bitcoiner';
    }

    function roomView(id, room, uid) {
        return {
            roomId: id,
            code: room.code,
            inviteUrl: inviteUrl(room.code),
            owner: room.ownerUid === uid,
            ownerName: room.ownerName || '',
            status: room.status,
            expiresAtMs: room.expiresAtMs,
            maxMembers: room.maxMembers,
            memberCount: (room.memberUids || []).length,
            ranked: roomRanked(room),
            modeVersion: modeVersion(room),
        };
    }

    // ---- Create (Premium or admin only) ----
    async function pvpRoomCreate(data, context) {
        const auth = requireAuth(context);
        requireRealAccount(auth, 'open a private room');
        const uid = auth.uid;
        const nowMs = now();
        await requireRoomsOpen(auth, nowMs);
        await requireUnlocked(uid);
        const access = await premiumAccess.readPremium(db, auth, nowMs, null, 'pvpRooms');
        if (!access.premium) throw fail('permission-denied', 'Private rooms are a Premium perk. Anyone can join one with an invite.', 'not_premium');
        const ownerName = await displayName(uid, auth, '');

        for (let attempt = 0; attempt < 5; attempt++) {
            const code = newCode(randomInt);
            const roomId = newId();
            const roomRef = db.collection(COL.rooms).doc(roomId);
            const codeRef = db.collection(COL.codes).doc(code);
            const ownerRef = db.collection(COL.owners).doc(uid);
            let result = null;
            try {
                result = await db.runTransaction(async function (tx) {
                    const ownerSnap = await tx.get(ownerRef);
                    const codeSnap = await tx.get(codeRef);
                    const owner = ownerSnap.exists ? (ownerSnap.data() || {}) : {};
                    // One open room at a time: hand back the open one.
                    if (owner.openRoomId) {
                        const prevRef = db.collection(COL.rooms).doc(owner.openRoomId);
                        const prev = await tx.get(prevRef);
                        if (prev.exists && roomOpen(prev.data(), nowMs) && prev.data().ownerUid === uid) {
                            return Object.assign(roomView(prev.id, prev.data(), uid), { existing: true });
                        }
                    }
                    if (codeSnap.exists) return { retry: true };
                    const day = offsetDateKey(nowMs);
                    const createsToday = owner.day === day ? (Number(owner.createsToday) || 0) : 0;
                    if (createsToday >= LIMITS.createsPerDay) {
                        throw fail('resource-exhausted', 'You opened the most private rooms for today. Try again tomorrow.', 'daily_cap');
                    }
                    const members = {};
                    members[uid] = { name: ownerName, joinedAtMs: nowMs, guest: false };
                    const room = {
                        ownerUid: uid,
                        ownerName: ownerName,
                        code: code,
                        status: 'open',
                        memberUids: [uid],
                        members: members,
                        bannedUids: [],
                        maxMembers: LIMITS.maxMembers,
                        createdAt: FieldValue.serverTimestamp(),
                        createdAtMs: nowMs,
                        expiresAtMs: nowMs + LIMITS.roomTtlMs,
                        lastActivityMs: nowMs,
                        premiumVia: access.admin ? 'admin' : 'entitlement',
                        // Ranked only when the host explicitly picks it.
                        ranked: parseRankedChoice(data),
                        modeVersion: 0,
                        modeChoices: {},
                    };
                    tx.create(roomRef, room);
                    tx.create(codeRef, { roomId: roomId, createdAtMs: nowMs });
                    // merge: keep the host's ban list (bannedUids).
                    tx.set(ownerRef, { openRoomId: roomId, day: day, createsToday: createsToday + 1, updatedAtMs: nowMs }, { merge: true });
                    return Object.assign(roomView(roomId, room, uid), { existing: false });
                });
            } catch (e) {
                if (e instanceof HttpsError) throw e;
                // A code taken between the read and the create: try a new one.
                if (/ALREADY_EXISTS|already exists|^6$/.test(String((e && (e.code || e.message)) || ''))) continue;
                throw e;
            }
            if (result && result.retry) continue;
            return result;
        }
        throw fail('unavailable', 'Could not open a room. Try again.');
    }

    // ---- Join (free with the code or invite link) ----
    async function pvpRoomJoin(data, context) {
        const auth = requireAuth(context);
        const uid = auth.uid;
        const nowMs = now();
        await requireRoomsOpen(auth, nowMs);
        await requireUnlocked(uid);
        const code = normalizeCode(data && data.code);
        // Every attempt is charged, so a wrong code costs the guesser too.
        // On top of the per-account limit, attempts are limited per App Check
        // token and per network, so fresh guest accounts cannot reset the
        // budget. Keys are salted hashes; raw tokens and IPs are never stored.
        // A missing token or IP (emulators, tests) skips that bucket only.
        const extraRefs = await joinNetworkRefs(context, nowMs);
        const charge = await db.runTransaction(async function (tx) {
            const c = await chargeRate(tx, 'join', uid, LIMITS.joinsPerHour, HOUR, nowMs);
            const extra = [];
            for (let i = 0; i < extraRefs.length; i++) {
                const ref = db.collection(COL.rate).doc(extraRefs[i].id);
                const snap = await tx.get(ref);
                const plan = planRate(snap.exists ? snap.data() : null, nowMs, extraRefs[i].max, HOUR);
                // expireAt lets the rate_limits TTL policy (and the cleanup sweep) drop old rows.
                extra.push({ ok: plan.ok, apply: function () { tx.set(ref, { windowStartMs: plan.windowStartMs, count: plan.count, expireAt: Timestamp.fromMillis(nowMs + JOIN_NETWORK_RATE_TTL_MS) }); } });
            }
            if (c.ok) c.apply();
            extra.forEach(function (e) { if (e.ok) e.apply(); });
            return c.ok && extra.every(function (e) { return e.ok; });
        });
        if (!charge) throw fail('resource-exhausted', 'Too many tries. Wait a bit and try again.', 'join_rate');
        if (!code) throw fail('invalid-argument', 'That room code is not valid.', 'bad_code');
        const codeSnap = await db.collection(COL.codes).doc(code).get();
        if (!codeSnap.exists) throw fail('not-found', 'No open room with that code.', 'no_room');
        const roomId = String((codeSnap.data() || {}).roomId || '');
        if (!ROOM_ID_RE.test(roomId)) throw fail('not-found', 'No open room with that code.', 'no_room');
        const name = await displayName(uid, auth, data && data.name);
        const roomRef = db.collection(COL.rooms).doc(roomId);
        const codeRef = db.collection(COL.codes).doc(code);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            const room = snap.exists ? snap.data() : null;
            const codeNow = await tx.get(codeRef);
            let hostBanned = [];
            if (room && room.ownerUid && room.ownerUid !== uid) {
                const ownerSnap = await tx.get(db.collection(COL.owners).doc(room.ownerUid));
                hostBanned = ownerSnap.exists ? ((ownerSnap.data() || {}).bannedUids || []) : [];
            }
            const plan = planJoin(room, uid, nowMs, hostBanned);
            if (!plan.ok) {
                // Expired or closed room: free its invite code (lazy cleanup).
                if ((plan.why === 'closed' || plan.why === 'no_room') && codeNow.exists
                    && String((codeNow.data() || {}).roomId || '') === roomId) {
                    tx.delete(codeRef);
                }
                // Returned, not thrown: a throw would roll back the code cleanup.
                return { joinFail: { code: plan.code, why: plan.why } };
            }
            if (!plan.already) {
                const upd = {
                    memberUids: FieldValue.arrayUnion(uid),
                    lastActivityMs: nowMs,
                };
                upd['members.' + uid] = { name: name, joinedAtMs: nowMs, guest: premiumAccess.isAnonymous(auth) };
                tx.update(roomRef, upd);
            }
            const view = roomView(roomId, room, uid);
            view.memberCount = (room.memberUids || []).length + (plan.already ? 0 : 1);
            view.joined = !plan.already;
            view.canChat = !premiumAccess.isAnonymous(auth);
            return view;
        }).then(function (res) {
            if (res && res.joinFail) {
                const why = res.joinFail.why;
                const msg = why === 'full' ? 'This room is full.'
                    : why === 'removed' ? 'The host removed you from this room.'
                    : 'This room is closed.';
                throw fail(res.joinFail.code, msg, why);
            }
            return res;
        });
    }

    async function removeMember(tx, roomRef, room, uid, nowMs, ban) {
        const upd = {
            memberUids: FieldValue.arrayRemove(uid),
            lastActivityMs: nowMs,
        };
        upd['members.' + uid] = FieldValue.delete();
        if (ban) upd.bannedUids = FieldValue.arrayUnion(uid);
        tx.update(roomRef, upd);
        tx.delete(roomRef.collection('lobby').doc(uid));
    }

    function closeRoom(tx, roomRef, room, byUid, nowMs) {
        tx.update(roomRef, { status: 'closed', closedAtMs: nowMs, closedBy: byUid, lastActivityMs: nowMs });
        if (room && room.code) tx.delete(db.collection(COL.codes).doc(room.code));
        if (room && room.ownerUid) {
            tx.set(db.collection(COL.owners).doc(room.ownerUid), { openRoomId: null, updatedAtMs: nowMs }, { merge: true });
        }
        (room.memberUids || []).forEach(function (m) { tx.delete(roomRef.collection('lobby').doc(m)); });
    }

    // ---- Leave (the host leaving closes the room) ----
    async function pvpRoomLeave(data, context) {
        const auth = requireAuth(context);
        const roomId = roomIdArg(data);
        const nowMs = now();
        const roomRef = db.collection(COL.rooms).doc(roomId);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            if (!snap.exists) return { left: false };
            const room = snap.data();
            if (!isMember(room, auth.uid)) return { left: false };
            if (room.ownerUid === auth.uid && room.status === 'open') {
                closeRoom(tx, roomRef, room, auth.uid, nowMs);
                return { left: true, closed: true };
            }
            await removeMember(tx, roomRef, room, auth.uid, nowMs, false);
            return { left: true, closed: false };
        });
    }

    // ---- Close (host or admin) ----
    async function pvpRoomClose(data, context) {
        const auth = requireAuth(context);
        const roomId = roomIdArg(data);
        const nowMs = now();
        const roomRef = db.collection(COL.rooms).doc(roomId);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            if (!snap.exists) throw fail('not-found', 'Room not found.');
            const room = snap.data();
            if (room.ownerUid !== auth.uid && !premiumAccess.isAdminAuth(auth)) throw fail('permission-denied', 'Only the host can close this room.', 'not_owner');
            if (room.status !== 'open') return { closed: true, already: true };
            closeRoom(tx, roomRef, room, auth.uid, nowMs);
            return { closed: true, already: false };
        });
    }

    // ---- Kick (host only); a removed player cannot rejoin this room ----
    async function pvpRoomKick(data, context) {
        const auth = requireAuth(context);
        const roomId = roomIdArg(data);
        const target = data && data.uid;
        if (typeof target !== 'string' || !UID_RE.test(target)) throw fail('invalid-argument', 'Invalid player.');
        if (target === auth.uid) throw fail('invalid-argument', 'Use Leave to leave your own room.');
        const nowMs = now();
        const roomRef = db.collection(COL.rooms).doc(roomId);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            if (!snap.exists) throw fail('not-found', 'Room not found.');
            const room = snap.data();
            if (room.ownerUid !== auth.uid) throw fail('permission-denied', 'Only the host can remove players.', 'not_owner');
            if (!roomOpen(room, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
            const ownerRef = db.collection(COL.owners).doc(auth.uid);
            const ownerSnap = await tx.get(ownerRef);
            const banned = ownerSnap.exists ? ((ownerSnap.data() || {}).bannedUids || []) : [];
            if (!isMember(room, target)) return { removed: false };
            await removeMember(tx, roomRef, room, target, nowMs, true);
            // Host-level ban: a kicked player cannot join this host's next room either.
            if (banned.indexOf(target) === -1) {
                const all = banned.concat([target]);
                const next = all.slice(-LIMITS.hostBanListMax);
                const nm = room.members && room.members[target] ? String(room.members[target].name || '') : '';
                const names = {};
                names[target] = nm.slice(0, 40) || 'Bitcoiner';
                // Drop the stored names of uids that fell off the capped list,
                // plus any leftover name whose uid is no longer on it.
                const oldNames = ownerSnap.exists ? ((ownerSnap.data() || {}).bannedNames || {}) : {};
                all.slice(0, all.length - next.length).forEach(function (u) { names[u] = FieldValue.delete(); });
                if (oldNames && typeof oldNames === 'object') {
                    Object.keys(oldNames).forEach(function (u) {
                        if (next.indexOf(u) === -1) names[u] = FieldValue.delete();
                    });
                }
                tx.set(ownerRef, { bannedUids: next, bannedNames: names, updatedAtMs: nowMs }, { merge: true });
            }
            return { removed: true };
        });
    }

    // ---- Ready / unready for a battle inside the room ----
    // The waiting entry is server-written; clients may only bump lastSeen.
    async function pvpRoomReady(data, context) {
        const auth = requireAuth(context);
        const uid = auth.uid;
        const roomId = roomIdArg(data);
        const nowMs = now();
        const ready = !!(data && data.ready === true);
        if (ready) await requireRoomsOpen(auth, nowMs);
        if (ready) await requireUnlocked(uid);
        const roomRef = db.collection(COL.rooms).doc(roomId);
        const lobbyRef = roomRef.collection('lobby').doc(uid);
        const name = ready ? await displayName(uid, auth, data && data.name) : '';
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            const room = snap.exists ? snap.data() : null;
            if (!ready) {
                if (room && isMember(room, uid)) tx.delete(lobbyRef);
                return { ready: false };
            }
            if (!room || !isMember(room, uid)) throw fail('permission-denied', 'Join the room first.', 'not_member');
            if (!roomOpen(room, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
            const c = await chargeRate(tx, 'ready', uid, LIMITS.readyPerMinute, MIN, nowMs);
            if (!c.ok) throw fail('resource-exhausted', 'Slow down a little.', 'ready_rate');
            c.apply();
            tx.set(lobbyRef, {
                uid: uid,
                name: name,
                profilePic: pvpFlow.pvpPicAllowed(data && data.profilePic),
                status: 'waiting',
                createdAt: FieldValue.serverTimestamp(),
                lastSeen: nowMs,
            });
            tx.update(roomRef, { lastActivityMs: nowMs });
            return { ready: true };
        });
    }

    // ---- Chat ----
    async function pvpRoomSendMessage(data, context) {
        const auth = requireAuth(context);
        requireRealAccount(auth, 'chat');
        const uid = auth.uid;
        const roomId = roomIdArg(data);
        const nowMs = now();
        await requireUnlocked(uid);
        const msg = cleanMessage(data && data.text);
        if (!msg.ok) throw fail('invalid-argument', msg.why === 'too_long' ? 'Messages can be up to ' + LIMITS.messageMaxLen + ' characters.' : 'Type a message first.', msg.why);
        const roomRef = db.collection(COL.rooms).doc(roomId);
        const roomSnap = await roomRef.get();
        const room = roomSnap.exists ? roomSnap.data() : null;
        if (!room || !isMember(room, uid)) throw fail('permission-denied', 'Join the room first.', 'not_member');
        if (!roomOpen(room, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
        const msgRef = roomRef.collection('messages').doc();
        const name = (room.members && room.members[uid] && room.members[uid].name) || 'Bitcoiner';

        // Seed phrase: never stored. The guard records the incident, locks
        // the writer and alerts admins (the message doc is never created, so
        // its delete is a no-op).
        if (scanSeed(msg.text)) {
            if (seedGuardServer) {
                await seedGuardServer.handleMessage({
                    channel: 'pvp_room', ref: msgRef,
                    data: { uid: uid, text: msg.text },
                    senderUid: uid, ids: [roomId, msgRef.id],
                    atMs: nowMs, freshCreate: true,
                });
            }
            throw fail('permission-denied', 'Never share a recovery phrase. That message was blocked.', 'seed_blocked');
        }
        const verdict = moderate(msg.text, { strict: true }) || { clean: true };
        if (!verdict.clean) throw fail('invalid-argument', 'That message was blocked by the chat filter.', 'filtered');

        await db.runTransaction(async function (tx) {
            const c = await chargeRate(tx, 'msg', uid, LIMITS.messagesPerMinute, MIN, nowMs);
            if (!c.ok) throw fail('resource-exhausted', 'You are sending messages too fast.', 'msg_rate');
            const fresh = await tx.get(roomRef);
            const r = fresh.exists ? fresh.data() : null;
            if (!r || !isMember(r, uid) || !roomOpen(r, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
            c.apply();
            tx.create(msgRef, {
                uid: uid,
                name: name,
                text: msg.text,
                createdAt: FieldValue.serverTimestamp(),
                createdAtMs: nowMs,
            });
            tx.update(roomRef, { lastActivityMs: nowMs });
        });
        return { messageId: msgRef.id };
    }

    // ---- Report: existing reports collection (admin review) + context ----
    async function pvpRoomReport(data, context) {
        const auth = requireAuth(context);
        const uid = auth.uid;
        const roomId = roomIdArg(data);
        const nowMs = now();
        const reason = String((data && data.reason) || '');
        if (REPORT_REASONS.indexOf(reason) === -1) throw fail('invalid-argument', 'Pick a reason.', 'bad_reason');
        const reportedUid = data && data.reportedUid ? String(data.reportedUid) : '';
        if (reportedUid && (!UID_RE.test(reportedUid) || reportedUid === uid)) throw fail('invalid-argument', 'Invalid player.');
        const messageId = data && data.messageId ? String(data.messageId) : '';
        if (messageId && !/^[A-Za-z0-9]{6,40}$/.test(messageId)) throw fail('invalid-argument', 'Invalid message.');
        const note = typeof (data && data.note) === 'string' ? data.note.trim().slice(0, 300) : '';
        const roomRef = db.collection(COL.rooms).doc(roomId);
        const roomSnap = await roomRef.get();
        const room = roomSnap.exists ? roomSnap.data() : null;
        if (!room || !isMember(room, uid)) throw fail('permission-denied', 'Only players in this room can report it.', 'not_member');

        // messageId must be a message in this room.
        let reportedMsg = null;
        if (messageId) {
            const mSnap = await roomRef.collection('messages').doc(messageId).get();
            if (!mSnap.exists) throw fail('not-found', 'That message is not in this room.', 'bad_message');
            reportedMsg = mSnap.data() || {};
        }
        // reportedUid must be in this room: a member, a removed player, or the
        // author of a message still in the room.
        let reportedUidFinal = reportedUid;
        if (!reportedUidFinal && reportedMsg && typeof reportedMsg.uid === 'string') reportedUidFinal = reportedMsg.uid;
        if (reportedUidFinal === uid) throw fail('invalid-argument', 'Invalid player.');
        if (reportedUid && reportedUidFinal) {
            const inRoom = isMember(room, reportedUidFinal)
                || (Array.isArray(room.bannedUids) && room.bannedUids.indexOf(reportedUidFinal) !== -1)
                || reportedUidFinal === room.ownerUid;
            let authored = !!(reportedMsg && reportedMsg.uid === reportedUidFinal);
            if (!inRoom && !authored) {
                const q = await roomRef.collection('messages').where('uid', '==', reportedUidFinal).limit(1).get();
                authored = !q.empty;
            }
            if (!inRoom && !authored) throw fail('invalid-argument', 'That player is not in this room.', 'not_in_room');
        }

        const charged = await db.runTransaction(async function (tx) {
            const c = await chargeRate(tx, 'report', uid, LIMITS.reportsPerHour, HOUR, nowMs);
            if (c.ok) c.apply();
            return c.ok;
        });
        if (!charged) throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.', 'report_rate');

        const recent = await roomRef.collection('messages').orderBy('createdAtMs', 'desc').limit(LIMITS.reportContextMessages).get();
        const ctx = reportContext(recent.docs);
        let reportedName = '';
        if (reportedUidFinal && room.members && room.members[reportedUidFinal]) reportedName = String(room.members[reportedUidFinal].name || '');
        if (!reportedName && reportedMsg) reportedName = String(reportedMsg.name || '').slice(0, 40);
        const reporterName = (room.members && room.members[uid] && room.members[uid].name) || '';
        const reportRef = db.collection(COL.reports).doc();
        const batch = db.batch();
        batch.set(reportRef, {
            source: 'pvp_private_room',
            serverWritten: true,
            roomId: roomId,
            roomOwnerUid: room.ownerUid || '',
            reportedUid: reportedUidFinal || null,
            reportedName: reportedName,
            messageId: messageId || null,
            reporterUid: uid,
            reporterName: reporterName,
            reason: reason,
            note: note,
            contextMessages: ctx,
            contextCount: ctx.length,
            createdAt: FieldValue.serverTimestamp(),
            createdAtMs: nowMs,
            status: 'pending',
        });
        batch.set(db.collection(COL.adminNotifications).doc(), {
            type: 'pvp_room_report',
            text: 'A private PvP room was reported (' + reason + '). Review it in reports with the last ' + ctx.length + ' messages.',
            reportId: reportRef.id,
            createdAt: FieldValue.serverTimestamp(),
            read: false,
        });
        await batch.commit();
        return { reported: true, reportId: reportRef.id };
    }

    // ---- Host ban list (host's room panel) ----
    async function pvpRoomListBans(data, context) {
        const auth = requireAuth(context);
        requireRealAccount(auth, 'manage banned players');
        const nowMs = now();
        const ok = await db.runTransaction(async function (tx) {
            const c = await chargeRate(tx, 'banadmin', auth.uid, LIMITS.banAdminPerHour, HOUR, nowMs);
            if (c.ok) c.apply();
            return c.ok;
        });
        if (!ok) throw fail('resource-exhausted', 'Too many tries. Wait a bit and try again.', 'ban_rate');
        const snap = await db.collection(COL.owners).doc(auth.uid).get();
        const o = snap.exists ? (snap.data() || {}) : {};
        const names = o.bannedNames && typeof o.bannedNames === 'object' ? o.bannedNames : {};
        const banned = (Array.isArray(o.bannedUids) ? o.bannedUids : []).map(function (u) {
            return { uid: u, name: typeof names[u] === 'string' && names[u] ? names[u] : 'Bitcoiner' };
        });
        return { banned: banned };
    }

    // Only the host can unban, and only from their own list.
    async function pvpRoomUnban(data, context) {
        const auth = requireAuth(context);
        requireRealAccount(auth, 'manage banned players');
        const target = data && data.uid;
        if (typeof target !== 'string' || !UID_RE.test(target)) throw fail('invalid-argument', 'Invalid player.');
        const nowMs = now();
        const ownerRef = db.collection(COL.owners).doc(auth.uid);
        return db.runTransaction(async function (tx) {
            const c = await chargeRate(tx, 'banadmin', auth.uid, LIMITS.banAdminPerHour, HOUR, nowMs);
            const ownerSnap = await tx.get(ownerRef);
            if (!c.ok) throw fail('resource-exhausted', 'Too many tries. Wait a bit and try again.', 'ban_rate');
            const o = ownerSnap.exists ? (ownerSnap.data() || {}) : {};
            const banned = Array.isArray(o.bannedUids) ? o.bannedUids : [];
            if (banned.indexOf(target) === -1) { c.apply(); return { unbanned: false }; }
            // Also lift the ban on the host's current open room, if any.
            let roomRef = null;
            let room = null;
            if (o.openRoomId && ROOM_ID_RE.test(String(o.openRoomId))) {
                roomRef = db.collection(COL.rooms).doc(String(o.openRoomId));
                const rs = await tx.get(roomRef);
                room = rs.exists ? rs.data() : null;
            }
            c.apply();
            const names = {};
            names[target] = FieldValue.delete();
            tx.set(ownerRef, { bannedUids: banned.filter(function (u) { return u !== target; }), bannedNames: names, updatedAtMs: nowMs }, { merge: true });
            if (room && room.ownerUid === auth.uid && Array.isArray(room.bannedUids) && room.bannedUids.indexOf(target) !== -1) {
                tx.update(roomRef, { bannedUids: FieldValue.arrayRemove(target) });
            }
            return { unbanned: true };
        });
    }

    // ---- Ranked / unranked ----
    // Host picks the room mode. Any change bumps modeVersion, which clears
    // every earlier agreement. Matches already created keep their own stamp.
    async function pvpRoomSetMode(data, context) {
        const auth = requireAuth(context);
        requireRealAccount(auth, 'change the match mode');
        const uid = auth.uid;
        const roomId = roomIdArg(data);
        const nowMs = now();
        await requireRoomsOpen(auth, nowMs);
        await requireUnlocked(uid);
        if (!data || !(data.ranked === true || data.ranked === false
            || data.matchMode === 'ranked' || data.matchMode === 'unranked')) {
            throw fail('invalid-argument', 'Pick Ranked or Unranked.', 'bad_mode');
        }
        const want = parseRankedChoice(data);
        const roomRef = db.collection(COL.rooms).doc(roomId);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            const room = snap.exists ? snap.data() : null;
            if (!room || !isMember(room, uid)) throw fail('permission-denied', 'Join the room first.', 'not_member');
            if (room.ownerUid !== uid) throw fail('permission-denied', 'Only the host can change Ranked / Unranked.', 'not_host');
            if (!roomOpen(room, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
            if (roomRanked(room) === want && typeof room.ranked === 'boolean') {
                return { ranked: want, modeVersion: modeVersion(room), changed: false };
            }
            const c = await chargeRate(tx, 'mode', uid, LIMITS.readyPerMinute, MIN, nowMs);
            if (!c.ok) throw fail('resource-exhausted', 'Slow down a little.', 'mode_rate');
            c.apply();
            const v = modeVersion(room) + 1;
            tx.update(roomRef, { ranked: want, modeVersion: v, modeChoices: {}, modeChangedAtMs: nowMs, lastActivityMs: nowMs });
            return { ranked: want, modeVersion: v, changed: true };
        });
    }

    // A member agrees (or declines) the room's current mode before a battle.
    // Only matters for ranked rooms: a ranked match needs both players' fresh
    // agreement to the current ranked mode.
    async function pvpRoomAgreeMode(data, context) {
        const auth = requireAuth(context);
        const uid = auth.uid;
        const roomId = roomIdArg(data);
        const nowMs = now();
        await requireRoomsOpen(auth, nowMs);
        await requireUnlocked(uid);
        const agree = !!(data && data.agree === true);
        const roomRef = db.collection(COL.rooms).doc(roomId);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRef);
            const room = snap.exists ? snap.data() : null;
            if (!room || !isMember(room, uid)) throw fail('permission-denied', 'Join the room first.', 'not_member');
            if (!roomOpen(room, nowMs)) throw fail('failed-precondition', 'This room is closed.', 'closed');
            // The client sends the mode it showed; a stale screen cannot agree to a new mode.
            if (data && data.modeVersion != null && Number(data.modeVersion) !== modeVersion(room)) {
                throw fail('failed-precondition', 'The host changed the match mode. Check it again.', 'mode_changed');
            }
            if (data && typeof data.ranked === 'boolean' && data.ranked !== roomRanked(room)) {
                throw fail('failed-precondition', 'The host changed the match mode. Check it again.', 'mode_changed');
            }
            const c = await chargeRate(tx, 'agree', uid, LIMITS.readyPerMinute, MIN, nowMs);
            if (!c.ok) throw fail('resource-exhausted', 'Slow down a little.', 'agree_rate');
            c.apply();
            const choices = Object.assign({}, (room.modeChoices && typeof room.modeChoices === 'object') ? room.modeChoices : {});
            choices[uid] = { agreed: agree, ranked: roomRanked(room), version: modeVersion(room), atMs: nowMs };
            const keys = Object.keys(choices);
            if (keys.length > MODE_CHOICES_MAX) {
                keys.sort(function (a, b) { return (Number(choices[a].atMs) || 0) - (Number(choices[b].atMs) || 0); });
                keys.slice(0, keys.length - MODE_CHOICES_MAX).forEach(function (k) { delete choices[k]; });
            }
            tx.update(roomRef, { modeChoices: choices });
            return { agreed: agree, ranked: roomRanked(room), modeVersion: modeVersion(room) };
        });
    }

    return {
        pvpRoomCreate: pvpRoomCreate,
        pvpRoomSetMode: pvpRoomSetMode,
        pvpRoomAgreeMode: pvpRoomAgreeMode,
        pvpRoomListBans: pvpRoomListBans,
        pvpRoomUnban: pvpRoomUnban,
        pvpRoomJoin: pvpRoomJoin,
        pvpRoomLeave: pvpRoomLeave,
        pvpRoomClose: pvpRoomClose,
        pvpRoomKick: pvpRoomKick,
        pvpRoomReady: pvpRoomReady,
        pvpRoomSendMessage: pvpRoomSendMessage,
        pvpRoomReport: pvpRoomReport,
    };
}

// For pvpCreateMatch: the room lobby ref and an in-transaction membership
// check. Returns null when no roomId was sent (public lobby).
function roomLobbyFor(db, data) {
    const roomId = data && data.roomId;
    if (roomId == null || roomId === '') return null;
    if (typeof roomId !== 'string' || !ROOM_ID_RE.test(roomId)) return { invalid: true };
    const roomRef = db.collection(COL.rooms).doc(roomId);
    return { roomId: roomId, roomRef: roomRef, lobbyCol: roomRef.collection('lobby') };
}

// Pure: both players must still be in the open room.
function checkRoomMatch(room, p1Uid, p2Uid, nowMs) {
    if (!room) return { ok: false, why: 'no_room' };
    if (!roomOpen(room, nowMs)) return { ok: false, why: 'closed' };
    if (!isMember(room, p1Uid) || !isMember(room, p2Uid)) return { ok: false, why: 'not_member' };
    return { ok: true };
}

module.exports = {
    LIMITS: LIMITS,
    COL: COL,
    CODE_ALPHABET: CODE_ALPHABET,
    CODE_LEN: CODE_LEN,
    REPORT_REASONS: REPORT_REASONS,
    newCode: newCode,
    normalizeCode: normalizeCode,
    inviteUrl: inviteUrl,
    roomOpen: roomOpen,
    isMember: isMember,
    planJoin: planJoin,
    cleanMessage: cleanMessage,
    reportContext: reportContext,
    roomLobbyFor: roomLobbyFor,
    checkRoomMatch: checkRoomMatch,
    RANKED_AGREE_MS: RANKED_AGREE_MS,
    parseRankedChoice: parseRankedChoice,
    roomRanked: roomRanked,
    modeVersion: modeVersion,
    hasAgreed: hasAgreed,
    planRoomMatchMode: planRoomMatchMode,
    matchCountsOnLeaderboard: matchCountsOnLeaderboard,
    isPrivateRoomMatch: isPrivateRoomMatch,
    givesNoRewards: givesNoRewards,
    RANKED_PAIR_PER_DAY: RANKED_PAIR_PER_DAY,
    PAIR_COUNT_COL: PAIR_COUNT_COL,
    BADGE_WINS: BADGE_WINS,
    badgeTotalsBefore: badgeTotalsBefore,
    planBadgeTotals: planBadgeTotals,
    pairRankedDayDocId: pairRankedDayDocId,
    planPairRankedCap: planPairRankedCap,
    makePvpRoomHandlers: makePvpRoomHandlers,
};
