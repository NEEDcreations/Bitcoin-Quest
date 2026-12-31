'use strict';

// Audio rooms, phase 1 (like X Spaces). Phil's build request via Rufus, Dec 30, 2026.
// Spec: group-chats-audio-rooms-spec.md section B, plus section E (Nacho, phase 2).
//
// Phil's decisions (Dec 30, 2026):
//   1. 18+ only. Kids, under-18 and unknown-age accounts cannot join, host,
//      speak or listen. Checked here on the server for every callable that
//      enters or acts in a room. Unknown age fails closed.
//   2. Free for 18+ until 2027-01-03 00:00 America/New_York (05:00 UTC).
//      From then on paid Premium only (paidPremiumLifetime.isPaidPremium).
//      The cutover is a server clock check; nobody flips anything.
//   3. Cloudflare Realtime SFU. Sessions are created server-side with the
//      App ID and App Secret from Secret Manager. The client never sees them
//      and never talks to the SFU API directly: SDP goes through
//      audioRoomSignal, which enforces who may publish.
//   4. Phase 1: rooms, roles, raise hand, mute/remove, reactions, Report.
//      No recording anywhere. Nacho captions/voice are phase 2 flags, off.
//
// Every write is server-side (Admin SDK). firestore.rules deny all client
// writes to audio_rooms and its subcollections, and deny client reads of the
// server-only collections (sessions, limits, bans).

const crypto = require('crypto');
const kidsAccount = require('../kids-account');
const paidPremiumLifetime = require('./paidPremiumLifetime');
const joinDate = require('./joinDate');
const reservedNames = require('./reservedNames');

const CUTOVER_MS = Date.parse('2027-01-03T05:00:00.000Z'); // 2027-01-03 00:00 ET

const COL = Object.freeze({
    rooms: 'audio_rooms',
    participants: 'participants',
    reactions: 'reactions',
    sessions: 'audio_room_sessions',
    agreements: 'audio_room_agreements', // server-only: Agree taps, short-lived
    excerpts: 'audio_room_safety_excerpts', // admin-read only: flagged safety excerpts (phase 2)
    limits: 'audio_room_limits',
    bans: 'audio_room_bans',
    media: 'audio_room_media', // server-only: Cloudflare session ids and track mids
    config: 'config',
    configDoc: 'audioRooms',
    users: 'users',
    ledger: 'faucet_ledger',
    locks: 'account_locks',
    entitlements: 'premium_entitlements',
    reports: 'reports',
    adminNotifications: 'admin_notifications',
});

// Defaults. config/audioRooms may override the numeric caps (within bounds)
// but can never turn recording or the phase 2 Nacho features on.
const DEFAULTS = Object.freeze({
    maxLiveRooms: 5,
    maxParticipantsPerRoom: 100,
    maxSpeakers: 6, // Scale cost guard: at most 6 active speakers (host included)
    maxCohosts: 3,
    maxRoomMinutes: 120,
    hostGraceSeconds: 120,
    staleParticipantSeconds: 90,
    emptyRoomSeconds: 300,
    createsPerDay: 3,
    joinsPerMinute: 6,
    reactionsPerMinute: 10,
    reportsPerHour: 5,
    actionsPerMinute: 30,
    minAccountAgeHours: 24,
    reactionsPerRoomPerMinute: 60,
    handCooldownSeconds: 8,
});
const BOUNDS = Object.freeze({
    maxLiveRooms: [1, 50],
    maxParticipantsPerRoom: [2, 500],
    maxSpeakers: [1, 6],
    maxCohosts: [0, 10],
    maxRoomMinutes: [5, 240],
    hostGraceSeconds: [30, 900],
    staleParticipantSeconds: [30, 600],
    emptyRoomSeconds: [60, 1800],
    createsPerDay: [1, 50],
    joinsPerMinute: [1, 60],
    reactionsPerMinute: [1, 60],
    reportsPerHour: [1, 50],
    actionsPerMinute: [5, 120],
    minAccountAgeHours: [0, 720],
    reactionsPerRoomPerMinute: [1, 600],
    handCooldownSeconds: [0, 60],
});

const TITLE_MIN = 3;
const TITLE_MAX = 80;
const NOTE_MAX = 300;
const SDP_MAX = 64000;
const JOIN_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour, also capped at the room's end time // capped at the room's end time
const REACTION_TTL_MS = 60 * 1000;
const CLOSE_RETRY_MAX = 8;
// Legal: Agree tap before every room start or join.
const AGREEMENT_VERSION = 'audio-rooms-phase1-v1';
const AGREEMENT_TTL_MS = 10 * 60 * 1000;
const EXCERPT_RETENTION_MS = 90 * 24 * 3600 * 1000;
const EXCERPT_MAX = 500;
const ENDED_ROOM_RETENTION_MS = 30 * 24 * 3600 * 1000;
const REPORT_RETENTION_MS = 90 * 24 * 3600 * 1000;
const RETENTION_REPORT_SOURCES = Object.freeze(['audio_room', 'audio_room_speaker', 'group_chat', 'group_chat_message', 'group_chat_nacho']);
const REACTIONS = Object.freeze(['👏', '🔥', '🧡', '😂', '👍', '🎉', '💯', '🤔']);
const REPORT_REASONS = Object.freeze(['spam', 'harassment', 'hate', 'sexual', 'scam', 'violence', 'self_harm', 'minor_safety', 'other']);
const URGENT_REASONS = Object.freeze(['minor_safety', 'violence', 'self_harm']);
const ROLES = Object.freeze(['host', 'cohost', 'speaker', 'listener']);
const ROOM_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const UID_RE = /^[A-Za-z0-9_:.-]{1,128}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MID_RE = /^[A-Za-z0-9_-]{1,16}$/;

const SFU_BASE = 'https://rtc.live.cloudflare.com/v1';

// Report email alerts (existing nodemailer + functions.config().mail path).
const MAIL_TO = 'info.603btc@gmail.com';
const MAIL_MAX_PER_HOUR = 10;
const DELETED_LABEL = '[deleted]';
const DELETED_UID = 'deleted';

// Short masked form of a uid for alert email: first 3 and last 2 chars.
function maskUid(uid) {
    const s = String(uid || '');
    if (!s) return '(none)';
    if (s.length <= 6) return s.slice(0, 1) + '***';
    return s.slice(0, 3) + '***' + s.slice(-2);
}

// ---------------------------------------------------------------- helpers

function clampInt(v, def, bounds) {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return def;
    return Math.min(bounds[1], Math.max(bounds[0], n));
}

function readConfig(data) {
    const d = data && typeof data === 'object' ? data : {};
    const out = { enabled: d.enabled === true };
    Object.keys(DEFAULTS).forEach(function (k) {
        out[k] = clampInt(d[k], DEFAULTS[k], BOUNDS[k]);
    });
    const topics = Array.isArray(d.topics) ? d.topics.filter(function (t) {
        return typeof t === 'string' && t.length > 0 && t.length <= 40;
    }).slice(0, 40) : [];
    out.topics = topics;
    // Indicator only: drives the permanent in-room notice. Default false.
    out.aiListening = d.aiListening === true;
    // Phase 2 / never in v1. Reported so the client can hide them.
    out.recordingEnabled = false;
    out.nachoCaptionsEnabled = false;
    out.nachoVoiceEnabled = false;
    return out;
}

function isAnonymousToken(context) {
    const token = (context && context.auth && context.auth.token) || {};
    const fb = token.firebase || {};
    return fb.sign_in_provider === 'anonymous';
}

function hasUsername(user) {
    return !!(user && typeof user.username === 'string' && user.username.trim().length > 0);
}

// Adult only when the account confirmed 18+ (confirmAge18 sets over18 /
// ageConfirmed18) and nothing marks it as a kid, teen or minor. Anything
// else, including no answer, is refused.
function adultStatus(user) {
    if (!user || typeof user !== 'object') return { adult: false, why: 'unknown_age' };
    if (kidsAccount.isKidsAccount(user)) return { adult: false, why: 'kids' };
    if (user.ageUnder18 === true) return { adult: false, why: 'under18' };
    const band = kidsAccount.ageBandOf(user);
    if (band && ['18+', 'adult', 'over18', '18plus'].indexOf(band) === -1) return { adult: false, why: 'under18' };
    if (user.teen === true || user.isTeen === true || user.minor === true) return { adult: false, why: 'under18' };
    if (isSeatAccount(user)) return { adult: false, why: 'seat' };
    if (user.over18 === true || user.ageConfirmed18 === true) return { adult: true, why: '' };
    return { adult: false, why: 'unknown_age' };
}

// Classroom, family and student seats (paidPremiumLifetime CLASSROOM_* and
// tctvCh22Gate SEAT_* lists). Refused regardless of date.
const SEAT_BOOL_FLAGS = ['classroom', 'isClassroom', 'classroomMode', 'familySeat', 'classroomSeat', 'minorSeat',
    'seat', 'isSeat', 'student', 'isStudent', 'family'];
const SEAT_LABELS = ['classroom', 'student', 'school', 'family-classroom', 'family-child', 'seat', 'family-seat', 'classroom-seat', 'family'];
function isSeatAccount(user) {
    const u = user || {};
    for (const f of SEAT_BOOL_FLAGS) if (u[f] === true) return true;
    const labels = [u.accountType, u.planType, u.plan, u.role, u.mode, u.seatRole];
    const mirror = (u.premium && typeof u.premium === 'object') ? u.premium : {};
    labels.push(mirror.plan, mirror.planType);
    if (mirror.family === true) return true;
    for (const l of labels) {
        const v = String(l || '').toLowerCase();
        if (v && SEAT_LABELS.indexOf(v) !== -1) return true;
    }
    return false;
}

function bannedUser(user, ledger) {
    const u = user || {};
    const l = ledger || {};
    return u.banned === true || !!u.ban_reason || u.flagged === true || l.banned === true
        || u.deleted === true || u.disabled === true;
}

// Spam/Abuse A1: signup writes `created`; `createdAt` is the legacy name.
// Only those two are read, through the shared joinDate helper (other names
// are not trusted join dates). Returns null when unknown.
function createdMs(user, nowMs) {
    const u = user || {};
    const a = joinDate.joinMillis(u.created, nowMs);
    if (a != null) return a;
    return joinDate.joinMillis(u.createdAt, nowMs);
}

function cleanTitle(raw) {
    let t = String(raw == null ? '' : raw);
    try { t = t.normalize('NFKC'); } catch (e) { /* keep raw */ }
    // Drop control, invisible and text-direction characters (zero-width, bidi).
    return t.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

// Spam/Abuse A3: fold a title so disguised links are caught by LINKISH.
const CYRILLIC_LATIN = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's',
    'ԁ': 'd', 'м': 'm', 'т': 't', 'в': 'b', 'к': 'k', 'н': 'h', 'ӏ': 'l', 'ԛ': 'q', 'ԝ': 'w', 'ɡ': 'g',
};
function linkScanText(title) {
    let t = String(title || '');
    try { t = t.normalize('NFKC'); } catch (e) { /* keep */ }
    t = t.replace(/[\p{Cf}]/gu, '');
    t = t.replace(/[\u3002\uFF0E\u2024\uFE52\uFF61\u2027\u00B7]/g, '.');
    let out = '';
    for (const ch of t.toLowerCase()) out += CYRILLIC_LATIN[ch] || ch;
    out = out.replace(/\s*[\[\(\{]\s*(?:\.|dot)\s*[\]\)\}]\s*/g, '.');
    out = out.replace(/\s+dot\s+/g, '.');
    out = out.replace(/\s*\.\s*/g, '.');
    return out;
}

// Spam/Abuse A2: staff / brand impersonation in room titles.
const TITLE_RESERVED_CONTAINS = ['nacho', 'admin', 'moderator', 'official', 'support', 'staff', 'satoshi', 'needcreations', 'bitcoinquest'];
const TITLE_RESERVED_WORDS = ['mod', 'phil', 'rufus', 'bq', '603btc', 'system'];
function reservedTitle(title) {
    const scan = linkScanText(title);
    const words = scan.split(/[^\p{L}\p{N}@$|!]+/u).filter(Boolean);
    const foldedWords = words.map(function (w) { return reservedNames.foldName(w); });
    const joined = foldedWords.join('');
    for (let i = 0; i < TITLE_RESERVED_CONTAINS.length; i++) {
        if (joined.indexOf(TITLE_RESERVED_CONTAINS[i]) !== -1) return true;
    }
    // Two-word brand spellings: "bitcoin quest", "need creations".
    for (let i = 0; i < foldedWords.length; i++) {
        if (TITLE_RESERVED_WORDS.indexOf(foldedWords[i]) !== -1) return true;
        if (reservedNames.isExactReservedStaffName(words[i])) return true;
    }
    return false;
}

const LINKISH = /(https?:|www\.|lnurl|[a-z0-9-]+\.(com|net|org|io|xyz|app|me|co|quest|ly|gg|tv|live|link|site|online|info|dev|to|cc|fm|cash)\b|lnbc|bc1[a-z0-9]{10,}|@[a-z0-9_]+\.[a-z]|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/i;
function hasLink(text) { return LINKISH.test(text) || LINKISH.test(linkScanText(text)); }

function sha256(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function safeEq(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function isModerator(role) {
    return role === 'host' || role === 'cohost';
}

function canPublishRole(role) {
    return role === 'host' || role === 'cohost' || role === 'speaker';
}

function premiumRequired(nowMs, cutoverMs) {
    return nowMs >= cutoverMs;
}

// ---------------------------------------------------------------- SFU client

// Real Cloudflare Realtime SFU client. Only constructed in production; tests
// pass a mock. Reads secrets at call time.
function makeCloudflareSfu(opts) {
    const o = opts || {};
    const fetchFn = o.fetch || globalThis.fetch;
    const creds = o.creds || function () {
        return {
            appId: process.env.CF_REALTIME_APP_ID || '',
            secret: process.env.CF_REALTIME_APP_SECRET || '',
        };
    };
    async function call(method, path, body) {
        const c = creds();
        if (!c.appId || !c.secret) {
            const err = new Error('sfu_not_configured');
            err.code = 'sfu_not_configured';
            throw err;
        }
        const res = await fetchFn(SFU_BASE + '/apps/' + encodeURIComponent(c.appId) + path, {
            method: method,
            headers: { Authorization: 'Bearer ' + c.secret, 'Content-Type': 'application/json' },
            body: body == null ? undefined : JSON.stringify(body),
        });
        let json = null;
        try { json = await res.json(); } catch (e) { json = null; }
        if (!res.ok) {
            const err = new Error('sfu_error_' + res.status);
            err.code = 'sfu_error';
            err.status = res.status;
            throw err;
        }
        return json || {};
    }
    return {
        configured: function () { const c = creds(); return !!(c.appId && c.secret); },
        newSession: function () { return call('POST', '/sessions/new', null); },
        newTracks: function (sid, body) { return call('POST', '/sessions/' + encodeURIComponent(sid) + '/tracks/new', body); },
        renegotiate: function (sid, body) { return call('PUT', '/sessions/' + encodeURIComponent(sid) + '/renegotiate', body); },
        closeTracks: function (sid, body) { return call('PUT', '/sessions/' + encodeURIComponent(sid) + '/tracks/close', body); },
        getSession: function (sid) { return call('GET', '/sessions/' + encodeURIComponent(sid), null); },
    };
}

// ---------------------------------------------------------------- handlers

function createAudioRoomHandlers(deps) {
    const d = deps || {};
    const db = d.db;
    const admin = d.admin;
    const HttpsError = d.HttpsError || function (code, message) {
        const e = new Error(message); e.code = code; return e;
    };
    const nowFn = d.now || Date.now;
    const cutoverMs = Number.isFinite(Number(d.cutoverMs)) && d.cutoverMs != null ? Number(d.cutoverMs) : CUTOVER_MS;
    const sfu = d.sfu || makeCloudflareSfu({});
    const isGuest = d.isGuest || (async function (context) { return isAnonymousToken(context); });
    const moderateText = d.moderateText || function () { return { clean: true }; };
    const scanSeed = d.scanSeed || function () { return false; };
    const sendMail = d.sendMail || null;
    const mailMaxPerHour = Number(d.mailMaxPerHour) > 0 ? Number(d.mailMaxPerHour) : MAIL_MAX_PER_HOUR;
    const FV = admin.firestore.FieldValue;

    function fail(code, message, reason) {
        const e = new HttpsError(code, message);
        if (reason) e.details = { reason: reason };
        return e;
    }

    async function loadConfig() {
        const snap = await db.collection(COL.config).doc(COL.configDoc).get();
        return readConfig(snap.exists ? snap.data() : null);
    }

    function requireAuth(context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Sign in to use audio rooms.');
        const uid = String(context.auth.uid);
        if (!UID_RE.test(uid) || uid.indexOf('/') !== -1) throw fail('unauthenticated', 'Sign in to use audio rooms.');
        return uid;
    }

    // Shared gate: flag, sign-in, account, ban/lock, 18+, Premium after cutover.
    // opts.allowWhenDisabled lets status answer while the feature is off.
    async function gate(context, opts) {
        const o = opts || {};
        const uid = requireAuth(context);
        const cfg = await loadConfig();
        if (!cfg.enabled && !o.allowWhenDisabled) throw fail('failed-precondition', 'Audio rooms are not open yet.', 'disabled');
        const [userSnap, ledgerSnap, lockSnap] = await Promise.all([
            db.collection(COL.users).doc(uid).get(),
            db.collection(COL.ledger).doc(uid).get(),
            db.collection(COL.locks).doc(uid).get(),
        ]);
        if (!userSnap.exists) throw fail('permission-denied', 'Account not found.', 'no_account');
        const user = userSnap.data() || {};
        const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
        // Guest check through the shared guestGate (isGuestCaller): an
        // anonymous sign-in with no linked provider. Username accounts are
        // anonymous sign-ins too (RLDA-57), so, as confirmAge18 does, an
        // anonymous account with a reserved username is not a bare guest.
        if (isAnonymousToken(context)) {
            let guest = true;
            try { guest = (await isGuest(context)) === true; } catch (e) { guest = true; }
            if (guest && !hasUsername(user)) throw fail('permission-denied', 'Sign in with an account to use audio rooms.', 'guest');
        }
        if (!hasUsername(user)) throw fail('permission-denied', 'Pick a username first.', 'no_username');
        if (bannedUser(user, ledger)) throw fail('permission-denied', 'This account cannot use audio rooms.', 'banned');
        if (lockSnap.exists && (lockSnap.data() || {}).locked === true) throw fail('permission-denied', 'This account is locked.', 'locked');
        const age = adultStatus(user);
        if (!age.adult) throw fail('permission-denied', 'Audio rooms are for adults (18+) only.', age.why);
        const nowMs = nowFn();
        let premium = null;
        const entSnap = await db.collection(COL.entitlements).doc(uid).get();
        const ent = entSnap.exists ? entSnap.data() : null;
        if (paidPremiumLifetime.isMinorOrClassroom(user, ent)) throw fail('permission-denied', 'Audio rooms are for adults (18+) only.', 'classroom');
        if (premiumRequired(nowMs, cutoverMs)) {
            premium = paidPremiumLifetime.isPaidPremium(ent, user, nowMs);
            if (!premium && !o.allowWithoutPremium) {
                throw fail('permission-denied', 'Audio rooms are a Premium feature.', 'premium_required');
            }
        }
        return { uid: uid, user: user, cfg: cfg, nowMs: nowMs, premium: premium };
    }

    function roomRef(roomId) {
        return db.collection(COL.rooms).doc(roomId);
    }
    function partRef(roomId, uid) {
        return roomRef(roomId).collection(COL.participants).doc(uid);
    }
    function requireRoomId(data) {
        const id = data && typeof data.roomId === 'string' ? data.roomId : '';
        if (!ROOM_ID_RE.test(id)) throw fail('invalid-argument', 'Invalid room.');
        return id;
    }
    function requireTarget(data, selfUid) {
        const t = data && typeof data.targetUid === 'string' ? data.targetUid : '';
        if (!UID_RE.test(t)) throw fail('invalid-argument', 'Invalid player.');
        if (selfUid && t === selfUid) throw fail('invalid-argument', 'Pick another player.');
        return t;
    }

    // Fixed-window per-user rate limit in audio_room_limits/{action_uid}.
    async function chargeRate(action, uid, max, windowMs, nowMs) {
        const ref = db.collection(COL.limits).doc(action + '_' + uid);
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            const prev = snap.exists ? (snap.data() || {}) : {};
            const start = Number(prev.windowStartMs);
            let count = Math.max(0, Math.floor(Number(prev.count) || 0));
            let windowStart = start;
            if (!Number.isFinite(start) || nowMs - start >= windowMs || nowMs < start) {
                windowStart = nowMs;
                count = 0;
            }
            if (count >= max) return false;
            tx.set(ref, { uid: uid, action: action, windowStartMs: windowStart, count: count + 1, updatedAtMs: nowMs });
            return true;
        });
    }

    async function revokeSessions(roomId, uid, nowMs) {
        // Single-field query so no composite index is needed.
        const all = await db.collection(COL.sessions).where('uid', '==', uid).get();
        const q = { docs: all.docs.filter(function (doc) { return (doc.data() || {}).roomId === roomId; }) };
        q.empty = q.docs.length === 0;
        q.forEach = function (fn) { q.docs.forEach(fn); };
        const batch = db.batch();
        const sids = [];
        q.forEach(function (doc) {
            const s = doc.data() || {};
            if (s.cfSessionId) sids.push(String(s.cfSessionId));
            batch.delete(doc.ref);
        });
        if (!q.empty) await batch.commit();
        return sids;
    }

    function mediaRef(roomId, uid) {
        return db.collection(COL.media).doc(roomId + '__' + uid);
    }
    async function readMedia(roomId, uid) {
        const snap = await mediaRef(roomId, uid).get();
        return snap.exists ? (snap.data() || {}) : null;
    }

    // Best effort: close every track (published mic and subscribed incoming
    // audio) on a Cloudflare session, so a removed, muted or ended client
    // stops hearing and sending even if it ignores the app.
    async function closeAllTracks(sid, knownMids) {
        if (!sid) return true;
        const mids = new Set((knownMids || []).filter(Boolean).map(String));
        let listed = false;
        if (typeof sfu.getSession === 'function') {
            try {
                const info = await sfu.getSession(sid);
                listed = true;
                ((info && info.tracks) || []).forEach(function (t) {
                    if (t && t.mid != null && t.status !== 'inactive') mids.add(String(t.mid));
                });
            } catch (e) { /* fall back to known mids */ }
        }
        if (!mids.size) return listed;
        try {
            await sfu.closeTracks(sid, { tracks: Array.from(mids).map(function (mid) { return { mid: mid }; }), force: true });
            return true;
        } catch (e) { return false; }
    }
    function knownMids(media) {
        const m = media || {};
        return [m.publishedMid, m.lastPublishedMid].concat(Array.isArray(m.subscribedMids) ? m.subscribedMids : []);
    }
    // Close and forget one participant's current SFU session.
    async function rememberFailedClose(roomId, uid, media) {
        const m = media || {};
        const sid = String(m.cfSessionId || '');
        if (!sid) return;
        const id = roomId + '__' + uid + '__' + sid.slice(0, 24);
        await db.collection('audio_room_close_pending').doc(id).set({
            roomId: roomId,
            uid: uid,
            cfSessionId: sid,
            mids: knownMids(m).filter(Boolean).map(String),
            attempts: Number(m.closeAttempts) || 0,
            status: 'retry',
            nextAttemptAt: nowFn(),
            updatedAtMs: nowFn(),
            nextAtMs: FV.delete(),
            gaveUp: FV.delete(),
        }, { merge: true });
    }

    // Move an exhausted close to the admin review collection and notify admins
    // in one transaction, then send the capped alert email.
    async function giveUpClose(ref, attempts, nowMs) {
        const moved = await db.runTransaction(async function (tx) {
            const cur = await tx.get(ref);
            if (!cur.exists) return null;
            const m = cur.data() || {};
            const roomId = String(m.roomId || '');
            tx.set(db.collection('audio_room_close_review').doc(ref.id), {
                roomId: roomId,
                uid: String(m.uid || ''),
                cfSessionId: String(m.cfSessionId || ''),
                mids: Array.isArray(m.mids) ? m.mids : [],
                attempts: attempts,
                status: 'review',
                gaveUp: true,
                givenUpAtMs: nowMs,
                updatedAtMs: nowMs,
            });
            const noteId = 'audio_room_close_' + crypto.createHash('sha256').update(ref.id).digest('hex').slice(0, 32);
            tx.set(db.collection(COL.adminNotifications).doc(noteId), {
                type: 'audio_room_close_failed',
                urgent: true,
                text: 'A Cloudflare audio session could not be closed after ' + attempts + ' retries. Room id: ' + roomId + '. Review it in audio_room_close_review.',
                roomId: roomId,
                reviewId: ref.id,
                createdAt: FV.serverTimestamp(),
                read: false,
            });
            tx.delete(ref);
            return { roomId: roomId };
        });
        if (moved) {
            console.warn('[audioRooms] close gave up after ' + attempts + ' retries, room ' + moved.roomId);
            await sendReportAlert({ closeFailed: true, roomId: moved.roomId, reporterUid: 'system-audio-close', nowMs: nowMs });
        }
        return !!moved;
    }

    // Records written before status/nextAttemptAt existed still carry nextAtMs.
    async function migrateLegacyCloses(nowMs) {
        const legacy = await db.collection('audio_room_close_pending').orderBy('nextAtMs').limit(50).get();
        for (const doc of legacy.docs) {
            const m = doc.data() || {};
            if (m.gaveUp === true) {
                await giveUpClose(doc.ref, Number(m.attempts) || CLOSE_RETRY_MAX, nowMs);
            } else {
                await db.runTransaction(async function (tx) {
                    const cur = await tx.get(doc.ref);
                    if (!cur.exists) return;
                    const c = cur.data() || {};
                    if (c.nextAtMs === undefined) return;
                    tx.update(doc.ref, {
                        status: 'retry',
                        nextAttemptAt: Number(c.nextAtMs) || 0,
                        nextAtMs: FV.delete(),
                    });
                });
            }
        }
    }
    async function closeParticipantSession(roomId, uid) {
        const media = await readMedia(roomId, uid);
        if (!media) return false;
        if (!media.cfSessionId) {
            await mediaRef(roomId, uid).delete();
            return false;
        }
        const closed = await closeAllTracks(media.cfSessionId, knownMids(media));
        if (closed) {
            await mediaRef(roomId, uid).delete();
            return true;
        }
        await rememberFailedClose(roomId, uid, media);
        await mediaRef(roomId, uid).set({ closePending: true }, { merge: true });
        return false;
    }
    // Close only the published mic (mute, demotion), keep listening.
    async function closePublishedMic(roomId, uid) {
        const media = await readMedia(roomId, uid);
        if (!media || !media.cfSessionId || !media.publishedMid) return;
        try {
            await sfu.closeTracks(media.cfSessionId, { tracks: [{ mid: String(media.publishedMid) }], force: true });
        } catch (e) { /* best effort */ }
        await mediaRef(roomId, uid).set({ publishedMid: null, lastPublishedMid: String(media.publishedMid) }, { merge: true });
    }
    // Close every SFU session in a room (room end, host deletion).
    async function closeRoomSessions(roomId) {
        const snap = await db.collection(COL.media).where('roomId', '==', roomId).get();
        for (const doc of snap.docs) {
            const m = doc.data() || {};
            if (!m.cfSessionId) {
                await doc.ref.delete();
                continue;
            }
            const closed = await closeAllTracks(m.cfSessionId, knownMids(m));
            if (closed) await doc.ref.delete();
            else {
                await rememberFailedClose(roomId, m.uid || doc.id.split('__').pop(), m);
                await doc.ref.set({ closePending: true }, { merge: true });
            }
        }
        return snap.size;
    }
    async function retryFailedCloses() {
        const nowMs = nowFn();
        try { await migrateLegacyCloses(nowMs); } catch (e) { console.warn('[audioRooms] legacy close migration failed'); }
        const snap = await db.collection('audio_room_close_pending')
            .where('status', '==', 'retry')
            .where('nextAttemptAt', '<=', nowMs)
            .orderBy('nextAttemptAt', 'asc')
            .limit(50).get();
        let retried = 0;
        let stillFailing = 0;
        for (const doc of snap.docs) {
            const m = doc.data() || {};
            retried++;
            const closed = await closeAllTracks(m.cfSessionId, Array.isArray(m.mids) ? m.mids : []);
            if (closed) {
                await doc.ref.delete();
                if (m.roomId && m.uid) {
                    const media = await readMedia(m.roomId, m.uid);
                    if (media && media.closePending === true && String(media.cfSessionId || '') === String(m.cfSessionId || '')) {
                        await mediaRef(m.roomId, m.uid).delete();
                    }
                }
            } else {
                const attempts = (Number(m.attempts) || 0) + 1;
                stillFailing++;
                if (attempts >= CLOSE_RETRY_MAX) {
                    // Bounded retries: move to admin review and alert.
                    await giveUpClose(doc.ref, attempts, nowMs);
                    continue;
                }
                const delay = Math.min(30 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.min(attempts, 5)));
                await doc.ref.set({ status: 'retry', attempts: attempts, nextAttemptAt: nowMs + delay, updatedAtMs: nowMs }, { merge: true });
                console.warn('[audioRooms] close still failing', String(m.roomId || ''));
            }
        }
        return { retried: retried, stillFailing: stillFailing };
    }

    function publicRoom(id, r, nowMs) {
        const room = r || {};
        return {
            roomId: id,
            title: String(room.title || ''),
            topic: room.topic ? String(room.topic) : '',
            hostName: String(room.hostName || ''),
            status: String(room.status || ''),
            participantCount: Number(room.participantCount) || 0,
            speakerCount: Number(room.speakerCount) || 0,
            createdAtMs: Number(room.createdAtMs) || 0,
            endsAtMs: Number(room.endsAtMs) || 0,
        };
    }

    // Red Team review required: automatic host handoff changes room roles.
    // The server alone chooses the successor; the client cannot name one.
    function hostAbsent(host, r, nowMs) {
        if (!host || host.present !== true || host.role !== 'host') return true;
        if (host.hiddenAtMs && nowMs - Number(host.hiddenAtMs) >= 120000) return true;
        const last = Number(host.lastSeenMs) || Number(r.createdAtMs) || 0;
        return nowMs - last > 120000;
    }

    async function handoffHost(roomId, hostUid, nowMs, cfg, requireAbsence) {
        const result = await db.runTransaction(async function (tx) {
            const ref = roomRef(roomId);
            const [roomSnap, partsSnap] = await Promise.all([
                tx.get(ref),
                tx.get(ref.collection(COL.participants).where('present', '==', true)),
            ]);
            if (!roomSnap.exists) return { ended: false, transferred: false };
            const r = roomSnap.data() || {};
            if (r.status !== 'live' || r.hostUid !== hostUid) return { ended: false, transferred: false };
            const all = [];
            partsSnap.forEach(function (doc) {
                all.push(Object.assign({}, doc.data() || {}, { uid: doc.id }));
            });
            const host = all.find(function (x) { return x.uid === hostUid; }) || null;
            if (requireAbsence && !hostAbsent(host, r, nowMs)) return { ended: false, transferred: false };

            const priority = { cohost: 0, speaker: 1, listener: 2 };
            const staleMs = Math.max(120000, cfg.staleParticipantSeconds * 1000);
            const remaining = all.filter(function (x) {
                return x.uid !== hostUid && x.present === true && x.removed !== true &&
                    nowMs - (Number(x.lastSeenMs) || 0) <= staleMs;
            });
            function tenure(x) {
                if (x.role === 'listener') return Number(x.joinedAtMs) || 0;
                return Number(x.speakerSinceMs || x.roleChangedAtMs || x.joinedAtMs) || 0;
            }
            remaining.sort(function (a, b) {
                const pa = priority[a.role] != null ? priority[a.role] : 3;
                const pb = priority[b.role] != null ? priority[b.role] : 3;
                return pa - pb || tenure(a) - tenure(b) || a.uid.localeCompare(b.uid);
            });

            let successor = null;
            for (const candidate of remaining) {
                if (priority[candidate.role] == null || candidate.mutedByMod === true) continue;
                const needsPremium = premiumRequired(nowMs, cutoverMs);
                const reads = [
                    tx.get(db.collection(COL.users).doc(candidate.uid)),
                    tx.get(db.collection(COL.ledger).doc(candidate.uid)),
                    tx.get(db.collection(COL.locks).doc(candidate.uid)),
                    tx.get(db.collection(COL.bans).doc(roomId + '_' + candidate.uid)),
                ];
                reads.push(tx.get(db.collection(COL.entitlements).doc(candidate.uid)));
                const docs = await Promise.all(reads);
                if (!docs[0].exists || docs[3].exists) continue;
                const u = docs[0].data() || {};
                const ledger = docs[1].exists ? docs[1].data() || {} : {};
                const ent = docs[4] && docs[4].exists ? docs[4].data() || {} : null;
                if (!hasUsername(u) || bannedUser(u, ledger) || (docs[2].exists && (docs[2].data() || {}).locked === true)) continue;
                if (!adultStatus(u).adult || paidPremiumLifetime.isMinorOrClassroom(u, ent)) continue;
                if (needsPremium && !paidPremiumLifetime.isPaidPremium(ent, u, nowMs)) continue;
                successor = candidate;
                break;
            }

            if (host) {
                tx.set(partRef(roomId, hostUid), {
                    present: false, leftAtMs: nowMs, handRaised: false, cfSessionId: null,
                    role: 'listener', hiddenAtMs: null,
                }, { merge: true });
            }
            if (!successor) {
                tx.update(ref, {
                    status: 'ended', endedAtMs: nowMs,
                    endReason: remaining.length ? 'no_host' : 'empty',
                    participantCount: 0, speakerCount: 0,
                });
                return { ended: true, transferred: false, host: host };
            }
            const name = String(successor.username || 'Player');
            tx.set(partRef(roomId, successor.uid), {
                role: 'host', handRaised: false, roleChangedAtMs: nowMs,
                roleChangedBy: 'host_away',
                speakerSinceMs: Number(successor.speakerSinceMs) || nowMs,
            }, { merge: true });
            const active = all.filter(function (x) { return x.uid !== hostUid && x.present === true && x.removed !== true; });
            tx.update(ref, {
                hostUid: successor.uid,
                hostName: name,
                hostChangedAtMs: nowMs,
                hostChangedReason: 'host_away',
                hostChangeSeq: (Number(r.hostChangeSeq) || 0) + 1,
                participantCount: active.length,
                speakerCount: active.filter(function (x) { return x.uid === successor.uid || canPublishRole(x.role); }).length,
            });
            return { ended: false, transferred: true, host: host, newHostName: name };
        });
        if (result.host) {
            await revokeSessions(roomId, hostUid, nowMs);
            await closeParticipantSession(roomId, hostUid);
        }
        if (result.ended) {
            await closeRoomSessions(roomId);
            const sessions = await db.collection(COL.sessions).where('roomId', '==', roomId).get();
            if (!sessions.empty) {
                const batch = db.batch();
                sessions.forEach(function (doc) { batch.delete(doc.ref); });
                await batch.commit();
            }
            const parts = await roomRef(roomId).collection(COL.participants).where('present', '==', true).get();
            if (!parts.empty) {
                const batch = db.batch();
                parts.forEach(function (doc) { batch.update(doc.ref, { present: false, leftAtMs: nowMs }); });
                await batch.commit();
            }
        }
        delete result.host;
        return result;
    }

    // Ends a live room and revokes every session in it.
    async function endRoomInternal(roomId, reason, nowMs, actor) {
        const ref = roomRef(roomId);
        const ended = await db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            if (!snap.exists) return false;
            const room = snap.data() || {};
            if (room.status !== 'live') return false;
            if (actor && actor.uid && actor.admin !== true) {
                const partSnap = await tx.get(partRef(roomId, actor.uid));
                const part = partSnap.exists ? (partSnap.data() || {}) : null;
                const stillMod = !!(part && part.present === true && part.removed !== true && isModerator(part.role));
                if (!stillMod) return false;
                if (actor.hostUid && room.hostUid !== actor.hostUid && part.role !== 'cohost') return false;
            }
            tx.update(ref, { status: 'ended', endedAtMs: nowMs, endReason: reason, participantCount: 0, speakerCount: 0 });
            return true;
        });
        if (!ended) return false;
        await closeRoomSessions(roomId);
        const sessions = await db.collection(COL.sessions).where('roomId', '==', roomId).get();
        if (!sessions.empty) {
            const batch = db.batch();
            sessions.forEach(function (doc) { batch.delete(doc.ref); });
            await batch.commit();
        }
        const parts = await ref.collection(COL.participants).where('present', '==', true).get();
        if (!parts.empty) {
            const batch = db.batch();
            parts.forEach(function (doc) { batch.update(doc.ref, { present: false, leftAtMs: nowMs }); });
            await batch.commit();
        }
        return true;
    }

    // Room length cap and "no host or co-host present" grace. Returns the room
    // data if still live, else null.
    async function refreshRoom(roomId, nowMs, cfg) {
        const snap = await roomRef(roomId).get();
        if (!snap.exists) return null;
        const room = snap.data() || {};
        if (room.status !== 'live') return null;
        if (nowMs >= (Number(room.endsAtMs) || 0)) {
            await endRoomInternal(roomId, 'time_limit', nowMs);
            return null;
        }
        if (room.hostHandoffEnabled === true) {
            const hs = await partRef(roomId, room.hostUid).get();
            const h = hs.exists ? hs.data() || {} : null;
            if (hostAbsent(h, room, nowMs)) {
                const moved = await handoffHost(roomId, room.hostUid, nowMs, cfg, true);
                if (moved.ended) return null;
                const latest = await roomRef(roomId).get();
                const next = latest.exists ? latest.data() || {} : null;
                if (!next || next.status !== 'live') return null;
                next._id = roomId;
                return next;
            }
        }
        const mods = await roomRef(roomId).collection(COL.participants).where('present', '==', true).get();
        let modSeen = 0;
        let anyMod = false;
        mods.forEach(function (doc) {
            const p = doc.data() || {};
            if (!isModerator(p.role)) return;
            anyMod = true;
            modSeen = Math.max(modSeen, Number(p.lastSeenMs) || 0);
        });
        // Scale cost guard: a room with nobody present closes after
        // emptyRoomSeconds. emptySinceMs is set when the last person leaves.
        let presentCount = 0;
        mods.forEach(function () { presentCount++; });
        if (presentCount === 0) {
            const emptySince = Number(room.emptySinceMs) || 0;
            if (!emptySince) {
                await roomRef(roomId).update({ emptySinceMs: nowMs });
            } else if (nowMs - emptySince > cfg.emptyRoomSeconds * 1000) {
                await endRoomInternal(roomId, 'empty', nowMs);
                return null;
            }
        } else if (room.emptySinceMs) {
            await roomRef(roomId).update({ emptySinceMs: null });
        }
        // The new UI's host is present and connected; skip only the old
        // no-moderator grace period. Empty-room cleanup above still applies.
        if (room.hostHandoffEnabled === true) {
            room._id = roomId;
            return room;
        }
        const graceMs = cfg.hostGraceSeconds * 1000;
        const since = anyMod ? modSeen : (Number(room.createdAtMs) || 0);
        // An empty room uses the longer empty-room timer above instead.
        if (presentCount > 0 && nowMs - since > graceMs) {
            await endRoomInternal(roomId, 'no_host', nowMs);
            return null;
        }
        room._id = roomId;
        return room;
    }

    async function loadMembership(roomId, uid) {
        const [roomSnap, partSnap, banSnap] = await Promise.all([
            roomRef(roomId).get(),
            partRef(roomId, uid).get(),
            db.collection(COL.bans).doc(roomId + '_' + uid).get(),
        ]);
        return {
            room: roomSnap.exists ? (roomSnap.data() || {}) : null,
            part: partSnap.exists ? (partSnap.data() || {}) : null,
            banned: banSnap.exists,
        };
    }

    // Caller must be present in a live room. Re-checks the room timers.
    async function requirePresent(g, roomId, opts) {
        const o = opts || {};
        const room = await refreshRoom(roomId, g.nowMs, g.cfg);
        if (!room) throw fail('failed-precondition', 'This room has ended.', 'ended');
        const m = await loadMembership(roomId, g.uid);
        if (m.banned || (m.part && m.part.removed === true)) throw fail('permission-denied', 'You were removed from this room.', 'removed');
        if (!m.part || m.part.present !== true) throw fail('permission-denied', 'Join the room first.', 'not_in_room');
        if (o.moderator && !isModerator(m.part.role)) throw fail('permission-denied', 'Only the host or a co-host can do that.', 'not_moderator');
        return { room: room, part: m.part };
    }

    // ---------------------------------------------------------- status/list

    async function audioRoomStatus(data, context) {
        // Signed-out visitors only learn whether to show the generic sign-in teaser.
        if (!context || !context.auth) {
            const publicCfg = await loadConfig();
            return { enabled: publicCfg.enabled === true };
        }
        const uid = requireAuth(context);
        const cfg = await loadConfig();
        const nowMs = nowFn();
        const out = {
            enabled: cfg.enabled,
            eligible: false,
            reason: '',
            premiumRequired: premiumRequired(nowMs, cutoverMs),
            cutoverMs: cutoverMs,
            recordingEnabled: false,
            nachoCaptionsEnabled: false,
            nachoVoiceEnabled: false,
            reactions: REACTIONS.slice(),
            topics: cfg.topics,
        };
        if (!cfg.enabled) { out.reason = 'disabled'; return out; }
        try {
            await gate(context, {});
            out.eligible = true;
            out.limits = {
                maxLiveRooms: cfg.maxLiveRooms,
                maxSpeakers: cfg.maxSpeakers,
                maxParticipantsPerRoom: cfg.maxParticipantsPerRoom,
                maxRoomMinutes: cfg.maxRoomMinutes,
                hostGraceSeconds: cfg.hostGraceSeconds
            };
        } catch (e) {
            out.reason = (e && e.details && e.details.reason) || (e && e.code) || 'refused';
            if (e && e.code === 'unauthenticated') throw e;
        }
        return out;
    }

    async function audioRoomList(data, context) {
        const g = await gate(context, {});
        const snap = await db.collection(COL.rooms).where('status', '==', 'live').limit(50).get();
        const rooms = [];
        for (const doc of snap.docs) {
            const live = await refreshRoom(doc.id, g.nowMs, g.cfg);
            if (!live) continue;
            const ban = await db.collection(COL.bans).doc(doc.id + '_' + g.uid).get();
            if (ban.exists) continue;
            rooms.push(publicRoom(doc.id, live, g.nowMs));
        }
        rooms.sort(function (a, b) { return b.createdAtMs - a.createdAtMs; });
        return { rooms: rooms };
    }

    // ---------------------------------------------------------- create

    function agreementRef(uid) { return db.collection(COL.agreements).doc(uid); }

    // Legal: records the Agree tap with the policy version and time. One
    // pending agreement per user; it expires after 10 minutes and is used up
    // by the next create (action 'start') or join (action 'join', that room).
    async function audioRoomAgree(data, context) {
        const g = await gate(context, {});
        const body = data && typeof data === 'object' ? data : {};
        const action = body.action === 'start' ? 'start' : (body.action === 'join' ? 'join' : '');
        if (!action) throw fail('invalid-argument', 'Invalid agreement.', 'bad_action');
        if (body.policyVersion !== AGREEMENT_VERSION) throw fail('failed-precondition', 'Please read the current audio room notice.', 'policy_version');
        let roomId = null;
        if (action === 'join') roomId = requireRoomId(body);
        await agreementRef(g.uid).set({
            uid: g.uid, action: action, roomId: roomId, policyVersion: AGREEMENT_VERSION,
            agreedAtMs: g.nowMs, expiresAtMs: g.nowMs + AGREEMENT_TTL_MS, consumed: false,
        });
        return { agreed: true, policyVersion: AGREEMENT_VERSION, expiresAtMs: g.nowMs + AGREEMENT_TTL_MS };
    }

    // Fails closed: missing, expired, used, wrong action/room/version refuses.
    async function consumeAgreement(uid, action, roomId, nowMs) {
        const ref = agreementRef(uid);
        const ok = await db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            if (!snap.exists) return false;
            const a = snap.data() || {};
            if (a.consumed === true) return false;
            if (a.policyVersion !== AGREEMENT_VERSION) return false;
            if (!(Number(a.expiresAtMs) > nowMs)) return false;
            if (a.action !== action) return false;
            if (action === 'join' && a.roomId !== roomId) return false;
            tx.set(ref, { consumed: true, consumedAtMs: nowMs, roomId: action === 'start' ? roomId || null : a.roomId }, { merge: true });
            return true;
        });
        if (!ok) throw fail('failed-precondition', 'Please tap Agree before starting or joining a room.', 'agreement_required');
    }

    // The host's join right after create is covered by the start agreement.
    async function hostStartCoversJoin(uid, roomId, nowMs) {
        const snap = await agreementRef(uid).get();
        if (!snap.exists) return false;
        const a = snap.data() || {};
        return a.action === 'start' && a.consumed === true && a.roomId === roomId
            && a.policyVersion === AGREEMENT_VERSION && Number(a.expiresAtMs) > nowMs && a.hostJoined !== true;
    }

    async function audioRoomCreate(data, context) {
        const g = await gate(context, {});
        const body = data && typeof data === 'object' ? data : {};
        const title = cleanTitle(body.title);
        if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
            throw fail('invalid-argument', 'Give the room a title of ' + TITLE_MIN + ' to ' + TITLE_MAX + ' characters.', 'bad_title');
        }
        if (hasLink(title) || /[<>]/.test(title)) throw fail('invalid-argument', 'Room titles cannot include links or contact details.', 'bad_title');
        if (reservedTitle(title)) throw fail('invalid-argument', 'Room titles cannot use staff or official names.', 'reserved_title');
        if (scanSeed(title)) throw fail('invalid-argument', 'That title cannot be used.', 'bad_title');
        const mod = moderateText(title, { strict: true }) || {};
        if (mod.clean === false) throw fail('invalid-argument', 'That title cannot be used.', 'bad_title');
        let topic = '';
        if (body.topic != null && body.topic !== '') {
            topic = cleanTitle(body.topic);
            if (g.cfg.topics.length ? g.cfg.topics.indexOf(topic) === -1 : (topic.length > 40 || hasLink(topic) || reservedTitle(topic))) {
                throw fail('invalid-argument', 'Pick a topic from the list.', 'bad_topic');
            }
        }
        await consumeAgreement(g.uid, 'start', null, g.nowMs);
        const created = createdMs(g.user, g.nowMs);
        // Unknown join date counts as too new (fail closed).
        if (g.cfg.minAccountAgeHours > 0 && (created == null || g.nowMs - created < g.cfg.minAccountAgeHours * 3600 * 1000)) {
            throw fail('permission-denied', 'New accounts can join rooms, but can start one after a day.', 'account_too_new');
        }
        if (!(await chargeRate('create', g.uid, g.cfg.createsPerDay, 24 * 3600 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'You started several rooms today. Try again tomorrow.', 'create_rate');
        }
        // Refresh stale rooms first (time limit, empty, no host) so they do
        // not count toward the cap.
        const liveBefore = await db.collection(COL.rooms).where('status', '==', 'live').limit(60).get();
        for (const doc of liveBefore.docs) await refreshRoom(doc.id, g.nowMs, g.cfg);

        const roomId = crypto.randomBytes(9).toString('base64url');
        const name = String(g.user.username).trim().slice(0, 40);
        // Cost guard: the live-room cap (config/audioRooms.maxLiveRooms,
        // default 5) is checked inside a transaction that also writes the
        // lock doc audio_room_limits/live_rooms, so concurrent creates
        // serialize on it and cannot both slip past the cap.
        const lockRef = db.collection(COL.limits).doc('live_rooms');
        await db.runTransaction(async function (tx) {
            await tx.get(lockRef);
            const live = await tx.get(db.collection(COL.rooms).where('status', '==', 'live').limit(60));
            let liveCount = 0;
            for (const doc of live.docs) {
                const r = doc.data() || {};
                if (g.nowMs >= (Number(r.endsAtMs) || 0)) continue;
                if (r.hostUid === g.uid) throw fail('failed-precondition', 'You already have a live room. End it before starting another.', 'already_hosting');
                liveCount++;
            }
            if (liveCount >= g.cfg.maxLiveRooms) throw fail('resource-exhausted', 'All rooms are full, try again soon.', 'room_cap');
            tx.set(lockRef, { lastCreateAtMs: g.nowMs, liveCount: liveCount + 1 });
            tx.set(agreementRef(g.uid), { roomId: roomId }, { merge: true });
            tx.create(roomRef(roomId), {
            title: title,
            topic: topic,
            hostUid: g.uid,
            hostName: name,
            status: 'live',
            createdAtMs: g.nowMs,
            endsAtMs: g.nowMs + g.cfg.maxRoomMinutes * 60 * 1000,
            participantCount: 1,
            speakerCount: 1,
            recording: false,
            phase: 1,
            });
            tx.set(partRef(roomId, g.uid), {
            uid: g.uid,
            username: name,
            role: 'host',
            present: true,
            removed: false,
            handRaised: false,
            mutedByMod: false,
            joinedAtMs: g.nowMs,
            lastSeenMs: g.nowMs,
            });
        });
        return { roomId: roomId, role: 'host', room: publicRoom(roomId, { title: title, topic: topic, hostName: name, status: 'live', participantCount: 1, speakerCount: 1, createdAtMs: g.nowMs, endsAtMs: g.nowMs + g.cfg.maxRoomMinutes * 60 * 1000 }, g.nowMs) };
    }

    // ---------------------------------------------------------- join token

    // The join-token callable. Age, ban, Premium, removal and room state are
    // checked here on every call; the client never picks its role.
    async function audioRoomJoin(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        if (await hostStartCoversJoin(g.uid, roomId, g.nowMs)) {
            await agreementRef(g.uid).set({ hostJoined: true }, { merge: true });
        } else {
            await consumeAgreement(g.uid, 'join', roomId, g.nowMs);
        }
        if (!(await chargeRate('join', g.uid, g.cfg.joinsPerMinute, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Too many join attempts. Wait a minute.', 'join_rate');
        }
        const room = await refreshRoom(roomId, g.nowMs, g.cfg);
        if (!room) throw fail('failed-precondition', 'This room has ended.', 'ended');

        const result = await db.runTransaction(async function (tx) {
            const [roomSnap, partSnap, banSnap] = await Promise.all([
                tx.get(roomRef(roomId)),
                tx.get(partRef(roomId, g.uid)),
                tx.get(db.collection(COL.bans).doc(roomId + '_' + g.uid)),
            ]);
            const r = roomSnap.exists ? (roomSnap.data() || {}) : null;
            if (!r || r.status !== 'live') throw fail('failed-precondition', 'This room has ended.', 'ended');
            const p = partSnap.exists ? (partSnap.data() || {}) : null;
            if (banSnap.exists || (p && p.removed === true)) throw fail('permission-denied', 'You were removed from this room.', 'removed');
            const rejoining = !!(p && p.present === true);
            const count = Number(r.participantCount) || 0;
            if (!rejoining && count >= g.cfg.maxParticipantsPerRoom) throw fail('resource-exhausted', 'This room is full.', 'room_full');
            let role = 'listener';
            if (r.hostUid === g.uid) role = 'host';
            else if (p && (p.role === 'cohost' || p.role === 'speaker')) {
                if (rejoining) role = p.role; // kept across a reconnect
                else {
                    const presentSnap = await tx.get(roomRef(roomId).collection(COL.participants).where('present', '==', true));
                    let speakers = 0;
                    presentSnap.forEach(function (doc) {
                        if (canPublishRole((doc.data() || {}).role)) speakers++;
                    });
                    role = speakers < g.cfg.maxSpeakers ? p.role : 'listener';
                }
            }
            const name = String(g.user.username).trim().slice(0, 40);
            const next = {
                uid: g.uid,
                username: name,
                role: role,
                present: true,
                removed: false,
                handRaised: false,
                mutedByMod: p && role !== 'listener' ? p.mutedByMod === true : false,
                joinedAtMs: rejoining ? (Number(p.joinedAtMs) || g.nowMs) : g.nowMs,
            speakerSinceMs: canPublishRole(role) ? ((rejoining && Number(p.speakerSinceMs || p.roleChangedAtMs || p.joinedAtMs)) || g.nowMs) : null,
            hiddenAtMs: null,
                lastSeenMs: g.nowMs,
            };
            tx.set(partRef(roomId, g.uid), next, { merge: true });
            if (!rejoining) {
                const upd = { participantCount: count + 1 };
                if (r.emptySinceMs) upd.emptySinceMs = null;
                if (canPublishRole(role)) upd.speakerCount = (Number(r.speakerCount) || 0) + 1;
                tx.update(roomRef(roomId), upd);
            }
            return { role: role, rejoining: rejoining };
        });

        // A fresh token every join. Older tokens and SFU sessions for this
        // user in this room stop working.
        const oldSids = await revokeSessions(roomId, g.uid, g.nowMs);
        const oldMedia = await readMedia(roomId, g.uid);
        let oldClosed = true;
        for (const old of oldSids) {
            const ok = await closeAllTracks(old, oldMedia && String(oldMedia.cfSessionId || '') === String(old) ? knownMids(oldMedia) : []);
            if (!ok) {
                oldClosed = false;
                await rememberFailedClose(roomId, g.uid, Object.assign({}, oldMedia || {}, { cfSessionId: old }));
            }
        }
        if (oldClosed) await mediaRef(roomId, g.uid).delete();
        else if (oldMedia) await mediaRef(roomId, g.uid).set({ closePending: true }, { merge: true });
        let cf;
        try {
            cf = await sfu.newSession();
        } catch (e) {
            throw fail('unavailable', 'Audio rooms are not available right now.', (e && e.code) === 'sfu_not_configured' ? 'sfu_not_configured' : 'sfu_error');
        }
        const cfSessionId = cf && typeof cf.sessionId === 'string' ? cf.sessionId : '';
        if (!SESSION_RE.test(cfSessionId)) throw fail('unavailable', 'Audio rooms are not available right now.', 'sfu_error');
        const joinToken = crypto.randomBytes(32).toString('base64url');
        const expiresAtMs = Math.min(g.nowMs + JOIN_TOKEN_TTL_MS, Number(room.endsAtMs) || Infinity);
        await db.collection(COL.sessions).doc(sha256(joinToken)).set({
            uid: g.uid,
            roomId: roomId,
            cfSessionId: cfSessionId,
            createdAtMs: g.nowMs,
            expiresAtMs: expiresAtMs,
        });
        // Session id lives only in server-only collections, never on the
        // client-readable participant doc.
        await mediaRef(roomId, g.uid).set({ roomId: roomId, uid: g.uid, cfSessionId: cfSessionId, publishedMid: null, subscribedMids: [], updatedAtMs: g.nowMs });
        return {
            roomId: roomId,
            role: result.role,
            joinToken: joinToken,
            expiresAtMs: expiresAtMs,
            room: publicRoom(roomId, room, g.nowMs),
            iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
            aiListening: g.cfg.aiListening === true,
            recordingEnabled: false,
            nachoCaptionsEnabled: false,
            nachoVoiceEnabled: false,
        };
    }

    // Checks a join token for signaling: hash lookup, owner, room, expiry,
    // still present, not removed, room live, and all the account gates again.
    async function checkToken(g, data, roomId) {
        const token = data && typeof data.joinToken === 'string' ? data.joinToken : '';
        if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw fail('permission-denied', 'Join the room again.', 'bad_token');
        const snap = await db.collection(COL.sessions).doc(sha256(token)).get();
        if (!snap.exists) throw fail('permission-denied', 'Join the room again.', 'bad_token');
        const s = snap.data() || {};
        if (!safeEq(s.uid, g.uid) || s.roomId !== roomId) throw fail('permission-denied', 'Join the room again.', 'bad_token');
        if (g.nowMs >= (Number(s.expiresAtMs) || 0)) throw fail('permission-denied', 'Your room session expired. Join again.', 'token_expired');
        return s;
    }

    // ---------------------------------------------------------- leave / end

    async function markLeft(roomId, uid, nowMs, extra) {
        return db.runTransaction(async function (tx) {
            const [roomSnap, partSnap] = await Promise.all([tx.get(roomRef(roomId)), tx.get(partRef(roomId, uid))]);
            if (!partSnap.exists) return null;
            const p = partSnap.data() || {};
            if (p.present !== true) return p;
            tx.set(partRef(roomId, uid), Object.assign({ present: false, leftAtMs: nowMs, handRaised: false,  }, extra || {}), { merge: true });
            if (roomSnap.exists && (roomSnap.data() || {}).status === 'live') {
                const r = roomSnap.data() || {};
                const upd = { participantCount: Math.max(0, (Number(r.participantCount) || 0) - 1) };
                if (canPublishRole(p.role)) upd.speakerCount = Math.max(0, (Number(r.speakerCount) || 0) - 1);
                if (upd.participantCount === 0) upd.emptySinceMs = nowMs;
                tx.update(roomRef(roomId), upd);
            }
            return p;
        });
    }

    async function audioRoomLeave(data, context) {
        const uid = requireAuth(context);
        const roomId = requireRoomId(data);
        const nowMs = nowFn();
        if (data && data.handoff === true) {
            const before = await roomRef(roomId).get();
            const r = before.exists ? before.data() || {} : null;
            if (r && r.status === 'live' && r.hostUid === uid) {
                const moved = await handoffHost(roomId, uid, nowMs, await loadConfig(), false);
                return Object.assign({ left: true }, moved);
            }
        }
        const p = await markLeft(roomId, uid, nowMs);
        await revokeSessions(roomId, uid, nowMs);
        if (p) await closeParticipantSession(roomId, uid);
        // The host leaving ends the room (co-hosts do not inherit it in v1).
        const snap = await roomRef(roomId).get();
        let ended = false;
        if (snap.exists && (snap.data() || {}).hostUid === uid) ended = await endRoomInternal(roomId, 'host_left', nowMs);
        return { left: true, ended: ended };
    }

    async function audioRoomEnd(data, context) {
        const g = await gate(context, { allowWhenDisabled: true });
        const roomId = requireRoomId(data);
        const m = await loadMembership(roomId, g.uid);
        if (!m.room) throw fail('not-found', 'Room not found.');
        const isAdmin = !!(context.auth.token && context.auth.token.admin === true);
        if (!isAdmin && !(m.part && m.part.present === true && m.part.removed !== true && isModerator(m.part.role))) throw fail('permission-denied', 'Only the host or a co-host in the room can end it.', 'not_moderator');
        const ended = await endRoomInternal(roomId, isAdmin && !(m.part && isModerator(m.part.role)) ? 'admin_closed' : 'ended_by_host', g.nowMs, { uid: g.uid, admin: isAdmin, hostUid: m.room.hostUid });
        return { ended: ended };
    }

    async function audioRoomHeartbeat(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const m = await requirePresent(g, roomId);
        const upd = { lastSeenMs: g.nowMs };
        if (data && data.hostHandoff === true && m.room.hostHandoffEnabled !== true && m.room.hostUid === g.uid && m.part.role === 'host') {
            await roomRef(roomId).update({ hostHandoffEnabled: true });
        }
        if (data && typeof data.hidden === 'boolean') {
            upd.hiddenAtMs = data.hidden ? (Number(m.part.hiddenAtMs) || g.nowMs) : null;
        }
        if (typeof (data && data.selfMuted) === 'boolean' && canPublishRole(m.part.role)) upd.selfMuted = data.selfMuted;
        await partRef(roomId, g.uid).set(upd, { merge: true });
        const fresh = (await partRef(roomId, g.uid).get()).data() || {};
        return {
            role: fresh.role,
            mutedByMod: fresh.mutedByMod === true,
            handRaised: fresh.handRaised === true,
            endsAtMs: Number(m.room.endsAtMs) || 0,
        };
    }

    // ---------------------------------------------------------- hands / roles

    async function audioRoomRaiseHand(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const m = await requirePresent(g, roomId);
        if (!(await chargeRate('action', g.uid, g.cfg.actionsPerMinute, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Slow down a little.', 'action_rate');
        }
        const raised = !(data && data.raised === false);
        if (raised && m.part.role !== 'listener') throw fail('failed-precondition', 'You can already speak.', 'not_listener');
        // Spam/Abuse A5: a write that changes nothing is skipped, and real
        // changes have a short cooldown so one listener cannot churn the roster.
        if ((m.part.handRaised === true) === raised) return { handRaised: raised, unchanged: true };
        const lastChange = Number(m.part.handChangedAtMs) || 0;
        if (lastChange && g.nowMs - lastChange < g.cfg.handCooldownSeconds * 1000 && g.nowMs >= lastChange) {
            throw fail('resource-exhausted', 'Please wait a moment before changing your hand.', 'hand_cooldown');
        }
        await partRef(roomId, g.uid).set({ handRaised: raised, handRaisedAtMs: raised ? g.nowMs : null, handChangedAtMs: g.nowMs }, { merge: true });
        return { handRaised: raised };
    }

    // action: invite_speaker | accept_hand | make_cohost | remove_cohost |
    //         move_to_listener | decline_hand
    async function audioRoomSetRole(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const action = data && typeof data.action === 'string' ? data.action : '';
        const m = await requirePresent(g, roomId);
        if (!(await chargeRate('action', g.uid, g.cfg.actionsPerMinute, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Slow down a little.', 'action_rate');
        }
        // A speaker may step down on their own.
        if (action === 'move_to_listener' && data && data.targetUid === g.uid) {
            if (m.part.role !== 'speaker') throw fail('failed-precondition', 'Only a speaker can step down.', 'bad_role');
            await changeRole(roomId, g.uid, g.uid, 'listener', g);
            return { role: 'listener' };
        }
        if (!isModerator(m.part.role)) throw fail('permission-denied', 'Only the host or a co-host can do that.', 'not_moderator');
        const target = requireTarget(data, g.uid);
        let to;
        if (action === 'invite_speaker' || action === 'accept_hand') to = 'speaker';
        else if (action === 'make_cohost') to = 'cohost';
        else if (action === 'remove_cohost') to = 'speaker';
        else if (action === 'move_to_listener') to = 'listener';
        else if (action === 'decline_hand') {
            const t = await partRef(roomId, target).get();
            if (!t.exists) throw fail('not-found', 'That player is not in this room.');
            await partRef(roomId, target).set({ handRaised: false }, { merge: true });
            return { declined: true };
        } else throw fail('invalid-argument', 'Unknown action.');
        if ((action === 'make_cohost' || action === 'remove_cohost') && m.part.role !== 'host') {
            throw fail('permission-denied', 'Only the host can choose co-hosts.', 'host_only');
        }
        const role = await changeRole(roomId, g.uid, target, to, g, action);
        return { role: role };
    }

    async function changeRole(roomId, actorUid, target, to, g, action) {
        let closePart = null;
        const role = await db.runTransaction(async function (tx) {
            const [roomSnap, tSnap, partsSnap] = await Promise.all([
                tx.get(roomRef(roomId)),
                tx.get(partRef(roomId, target)),
                tx.get(roomRef(roomId).collection(COL.participants).where('present', '==', true)),
            ]);
            const r = roomSnap.exists ? (roomSnap.data() || {}) : null;
            if (!r || r.status !== 'live') throw fail('failed-precondition', 'This room has ended.', 'ended');
            if (!tSnap.exists) throw fail('not-found', 'That player is not in this room.');
            const t = tSnap.data() || {};
            if (t.present !== true || t.removed === true) throw fail('failed-precondition', 'That player is not in this room.', 'not_in_room');
            if (t.role === 'host') throw fail('permission-denied', 'The host\'s role cannot be changed.', 'target_host');
            if (t.role === 'cohost' && actorUid !== r.hostUid && actorUid !== target) {
                throw fail('permission-denied', 'Only the host can change a co-host.', 'host_only');
            }
            if (action === 'accept_hand' && t.handRaised !== true) throw fail('failed-precondition', 'That player has not raised a hand.', 'no_hand');
            if (action === 'remove_cohost' && t.role !== 'cohost') throw fail('failed-precondition', 'That player is not a co-host.', 'bad_role');
            if (t.role === to) return to;
            let cohosts = 0;
            let speakers = 0;
            partsSnap.forEach(function (doc) {
                const p = doc.data() || {};
                if (p.role === 'cohost') cohosts++;
                if (canPublishRole(p.role)) speakers++;
            });
            if (to === 'cohost' && cohosts >= g.cfg.maxCohosts) throw fail('resource-exhausted', 'This room already has the most co-hosts allowed.', 'cohost_cap');
            if (canPublishRole(to) && !canPublishRole(t.role) && speakers >= g.cfg.maxSpeakers) {
                throw fail('resource-exhausted', 'This room already has the most speakers allowed.', 'speaker_cap');
            }
            tx.set(partRef(roomId, target), {
                role: to,
                handRaised: false,
                roleChangedAtMs: g.nowMs,
                speakerSinceMs: canPublishRole(to) ? (canPublishRole(t.role) ? (Number(t.speakerSinceMs || t.roleChangedAtMs || t.joinedAtMs) || g.nowMs) : g.nowMs) : null,
                roleChangedBy: actorUid,
                mutedByMod: to === 'listener' ? false : t.mutedByMod === true,
            }, { merge: true });
            const before = canPublishRole(t.role) ? 1 : 0;
            const after = canPublishRole(to) ? 1 : 0;
            if (before !== after) tx.update(roomRef(roomId), { speakerCount: Math.max(0, (Number(r.speakerCount) || 0) + after - before) });
            if (before && !after) closePart = target;
            return to;
        });
        if (closePart) await closePublishedMic(roomId, closePart);
        return role;
    }

    // ---------------------------------------------------------- mute / remove

    // Host/co-host mutes or unmutes a speaker. A speaker can mute or unmute
    // only themselves, and cannot undo a moderator mute.
    async function audioRoomMute(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const m = await requirePresent(g, roomId);
        const muted = !(data && data.muted === false);
        const target = data && data.targetUid ? String(data.targetUid) : g.uid;
        if (!UID_RE.test(target)) throw fail('invalid-argument', 'Invalid player.');
        if (!(await chargeRate('action', g.uid, g.cfg.actionsPerMinute, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Slow down a little.', 'action_rate');
        }
        if (target === g.uid) {
            if (!canPublishRole(m.part.role)) throw fail('failed-precondition', 'Listeners cannot speak.', 'not_speaker');
            if (!muted && m.part.mutedByMod === true) throw fail('permission-denied', 'A host muted you.', 'muted_by_mod');
            await partRef(roomId, g.uid).set({ selfMuted: muted }, { merge: true });
            return { selfMuted: muted };
        }
        if (!isModerator(m.part.role)) throw fail('permission-denied', 'Only the host or a co-host can mute someone.', 'not_moderator');
        const tSnap = await partRef(roomId, target).get();
        if (!tSnap.exists) throw fail('not-found', 'That player is not in this room.');
        const t = tSnap.data() || {};
        if (t.role === 'host') throw fail('permission-denied', 'The host cannot be muted by others.', 'target_host');
        if (t.role === 'cohost' && m.part.role !== 'host') throw fail('permission-denied', 'Only the host can mute a co-host.', 'host_only');
        if (!canPublishRole(t.role)) throw fail('failed-precondition', 'That player is a listener.', 'not_speaker');
        await partRef(roomId, target).set({ mutedByMod: muted, mutedBy: muted ? g.uid : null, mutedAtMs: muted ? g.nowMs : null }, { merge: true });
        if (muted) await closePublishedMic(roomId, target);
        return { mutedByMod: muted };
    }

    async function audioRoomRemove(data, context) {
        const g = await gate(context, { allowWhenDisabled: true });
        const roomId = requireRoomId(data);
        const target = requireTarget(data, g.uid);
        const isAdmin = !!(context.auth.token && context.auth.token.admin === true);
        const m = await loadMembership(roomId, g.uid);
        if (!m.room) throw fail('not-found', 'Room not found.');
        if (!isAdmin) {
            if (!m.part || m.part.present !== true || !isModerator(m.part.role)) throw fail('permission-denied', 'Only the host or a co-host can remove someone.', 'not_moderator');
        }
        const tSnap = await partRef(roomId, target).get();
        const t = tSnap.exists ? (tSnap.data() || {}) : null;
        if (t && t.role === 'host') throw fail('permission-denied', 'The host cannot be removed.', 'target_host');
        if (t && t.role === 'cohost' && !isAdmin && m.part.role !== 'host') throw fail('permission-denied', 'Only the host can remove a co-host.', 'host_only');
        await markLeft(roomId, target, g.nowMs, { removed: true, removedBy: g.uid, removedAtMs: g.nowMs, role: 'listener' });
        if (!t) await partRef(roomId, target).set({ uid: target, present: false, removed: true, removedBy: g.uid, removedAtMs: g.nowMs }, { merge: true });
        await db.collection(COL.bans).doc(roomId + '_' + target).set({ roomId: roomId, uid: target, by: g.uid, atMs: g.nowMs });
        await revokeSessions(roomId, target, g.nowMs);
        await closeParticipantSession(roomId, target);
        return { removed: true };
    }

    // ---------------------------------------------------------- reactions

    async function audioRoomReact(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const emoji = data && typeof data.emoji === 'string' ? data.emoji : '';
        if (REACTIONS.indexOf(emoji) === -1) throw fail('invalid-argument', 'Pick a reaction from the list.', 'bad_reaction');
        await requirePresent(g, roomId);
        if (!(await chargeRate('react', g.uid, g.cfg.reactionsPerMinute, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Easy on the reactions.', 'reaction_rate');
        }
        // Spam/Abuse A6: per-room reactions-per-minute budget.
        const roomRateRef = db.collection(COL.limits).doc('react_room_' + roomId);
        const roomOk = await db.runTransaction(async function (tx) {
            const snap = await tx.get(roomRateRef);
            const p = snap.exists ? (snap.data() || {}) : {};
            let start = Number(p.windowStartMs);
            let count = Math.max(0, Math.floor(Number(p.count) || 0));
            if (!Number.isFinite(start) || g.nowMs - start >= 60 * 1000 || g.nowMs < start) { start = g.nowMs; count = 0; }
            if (count >= g.cfg.reactionsPerRoomPerMinute) return false;
            tx.set(roomRateRef, { roomId: roomId, windowStartMs: start, count: count + 1, updatedAtMs: g.nowMs });
            return true;
        });
        if (!roomOk) throw fail('resource-exhausted', 'Lots of reactions right now. Try again in a minute.', 'reaction_room_rate');
        const ref = roomRef(roomId).collection(COL.reactions).doc();
        await ref.set({
            uid: g.uid,
            username: String(g.user.username).trim().slice(0, 40),
            emoji: emoji,
            atMs: g.nowMs,
            expireAt: admin.firestore.Timestamp.fromMillis(g.nowMs + REACTION_TTL_MS),
        });
        return { ok: true, id: ref.id };
    }

    // ---------------------------------------------------------- report

    async function audioRoomReport(data, context) {
        const uid = requireAuth(context);
        const roomId = requireRoomId(data);
        const body = data && typeof data === 'object' ? data : {};
        const reason = typeof body.reason === 'string' && REPORT_REASONS.indexOf(body.reason) !== -1 ? body.reason : 'other';
        const note = cleanTitle(body.note).slice(0, NOTE_MAX);
        const kind = body.kind === 'speaker' ? 'speaker' : 'room';
        const nowMs = nowFn();
        const [roomSnap, partSnap, userSnap] = await Promise.all([
            roomRef(roomId).get(),
            partRef(roomId, uid).get(),
            db.collection(COL.users).doc(uid).get(),
        ]);
        if (!roomSnap.exists) throw fail('not-found', 'Room not found.');
        const room = roomSnap.data() || {};
        // Anyone who was in the room can report it, including someone removed.
        if (!partSnap.exists) throw fail('permission-denied', 'Only people who joined this room can report it.', 'not_member');
        let reportedUid = '';
        if (kind === 'speaker') {
            reportedUid = typeof body.targetUid === 'string' ? body.targetUid : '';
            if (!UID_RE.test(reportedUid) || reportedUid === uid) throw fail('invalid-argument', 'Invalid player.');
            const t = await partRef(roomId, reportedUid).get();
            if (!t.exists) throw fail('invalid-argument', 'That player was not in this room.', 'not_member');
        }
        // Spam/Abuse A7: one open report per reporter, room and target per hour.
        const dupKey = crypto.createHash('sha256').update(uid + '|' + roomId + '|' + (kind === 'speaker' ? reportedUid : 'room')).digest('hex').slice(0, 40);
        const dupRef = db.collection(COL.limits).doc('report_dup_' + dupKey);
        const dupSnap = await dupRef.get();
        if (dupSnap.exists) {
            const last = Number((dupSnap.data() || {}).atMs) || 0;
            if (last && nowMs - last < 3600 * 1000 && nowMs >= last) {
                throw fail('already-exists', 'You already reported this in the last hour. The team has it.', 'duplicate_report');
            }
        }
        if (!(await chargeRate('report', uid, DEFAULTS.reportsPerHour, 3600 * 1000, nowMs))) {
            throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.', 'report_rate');
        }
        // Spam/Abuse A4: urgency comes only from the allowlisted reason.
        const urgent = URGENT_REASONS.indexOf(reason) !== -1;
        const reporter = userSnap.exists ? String((userSnap.data() || {}).username || '') : '';
        const parts = await roomRef(roomId).collection(COL.participants).limit(200).get();
        const roster = [];
        parts.forEach(function (doc) {
            const p = doc.data() || {};
            roster.push({ uid: doc.id, username: String(p.username || ''), role: String(p.role || ''), present: p.present === true, removed: p.removed === true });
        });
        let reportedName = '';
        roster.forEach(function (p) { if (p.uid === reportedUid) reportedName = p.username; });
        const reportRef = db.collection(COL.reports).doc();
        const batch = db.batch();
        batch.set(reportRef, {
            source: kind === 'speaker' ? 'audio_room_speaker' : 'audio_room',
            serverWritten: true,
            roomId: roomId,
            roomTitle: String(room.title || ''),
            roomOwnerUid: String(room.hostUid || ''),
            roomStatus: String(room.status || ''),
            reportedUid: reportedUid || null,
            reportedName: reportedName,
            reporterUid: uid,
            reporterName: reporter,
            reason: reason,
            note: note,
            urgent: urgent,
            contextMessages: roster,
            contextCount: roster.length,
            createdAt: FV.serverTimestamp(),
            createdAtMs: nowMs,
            status: 'pending',
        });
        batch.set(db.collection(COL.adminNotifications).doc(), {
            type: urgent ? 'audio_room_report_urgent' : 'audio_room_report',
            urgent: urgent,
            text: (urgent ? 'URGENT: ' : '') + 'An audio room ' + (kind === 'speaker' ? 'speaker' : '') + ' was reported (' + reason + '). Review it in reports.',
            reportId: reportRef.id,
            createdAt: FV.serverTimestamp(),
            read: false,
        });
        batch.set(dupRef, { atMs: nowMs, uid: uid, roomId: roomId });
        await batch.commit();
        await sendReportAlert({
            reportId: reportRef.id,
            roomId: roomId,
            kind: kind,
            reportedUid: reportedUid,
            reason: reason,
            urgent: urgent,
            nowMs: nowMs,
            reporterUid: uid,
        });
        return { reported: true, reportId: reportRef.id, urgent: urgent };
    }

    // Email alert to the team inbox. Each reporter gets at most
    // mailMaxPerHour alert emails per hour, so one spammer cannot use up the
    // budget for everyone else. A global cap (3x that) bounds total mail.
    // When an alert is suppressed, one "more reports pending" notice is sent
    // per window (global), so nothing is silently lost and the notice itself
    // cannot flood. Urgent reports skip the per-reporter cap but still count
    // toward the global cap. Never throws: the report is already saved.
    async function sendReportAlert(info) {
        if (typeof sendMail !== 'function') return { sent: false, why: 'no_transport' };
        const globalMax = mailMaxPerHour * 3;
        try {
            const reporterRef = db.collection(COL.limits).doc('mail_reporter_' + String(info.reporterUid || 'unknown'));
            const globalRef = db.collection(COL.limits).doc('mail_global');
            const decision = await db.runTransaction(async function (tx) {
                const [rSnap, gSnap] = await Promise.all([tx.get(reporterRef), tx.get(globalRef)]);
                const rp = rSnap.exists ? (rSnap.data() || {}) : {};
                const gp = gSnap.exists ? (gSnap.data() || {}) : {};
                function fresh(start) {
                    return !Number.isFinite(start) || info.nowMs - start >= 3600 * 1000 || info.nowMs < start;
                }
                let rStart = Number(rp.windowStartMs);
                let rSent = Math.max(0, Math.floor(Number(rp.sent) || 0));
                if (fresh(rStart)) { rStart = info.nowMs; rSent = 0; }
                let gStart = Number(gp.windowStartMs);
                let gSent = Math.max(0, Math.floor(Number(gp.sent) || 0));
                let suppressed = Math.max(0, Math.floor(Number(gp.suppressed) || 0));
                let noticeSent = gp.noticeSent === true;
                const windowRolled = fresh(gStart);
                const pendingBefore = (windowRolled && gp.digestPending === true) ? suppressed : 0;
                if (windowRolled) { gStart = info.nowMs; gSent = 0; suppressed = 0; noticeSent = false; }
                const reporterCapped = !info.urgent && rSent >= mailMaxPerHour;
                const globalCapped = gSent >= globalMax;
                if (reporterCapped || globalCapped) {
                    const sendNotice = !noticeSent;
                    tx.set(reporterRef, { uid: String(info.reporterUid || ''), windowStartMs: rStart, sent: rSent, updatedAtMs: info.nowMs });
                    tx.set(globalRef, { windowStartMs: gStart, sent: gSent, suppressed: suppressed + 1 + pendingBefore, noticeSent: true, digestPending: true, updatedAtMs: info.nowMs });
                    return { ok: false, sendNotice: sendNotice, suppressed: suppressed + 1 + pendingBefore };
                }
                tx.set(reporterRef, { uid: String(info.reporterUid || ''), windowStartMs: rStart, sent: rSent + 1, updatedAtMs: info.nowMs });
                tx.set(globalRef, { windowStartMs: gStart, sent: gSent + 1, suppressed: suppressed, noticeSent: noticeSent, updatedAtMs: info.nowMs });
                // Carry suppressed alerts from an earlier window that never
                // got mentioned, so the next email that goes out names them.
                return { ok: true, skippedBefore: suppressed + pendingBefore, carried: pendingBefore };
            });
            if (!decision.ok) {
                if (decision.sendNotice) {
                    try {
                    await sendMail(info.closeFailed ? {
                        to: MAIL_TO,
                        subject: 'Audio room: more session close alerts pending',
                        text: 'Room id: ' + info.roomId,
                    } : {
                        to: MAIL_TO,
                        subject: 'Audio room reports: more reports pending',
                        text: 'More reports pending: ' + decision.suppressed + ' audio room report alert(s) were not emailed because of the hourly email cap.\n'
                            + 'Latest report id: ' + info.reportId + (info.urgent ? ' (URGENT)' : '') + '\n'
                            + 'Review them in the admin reports queue.',
                    });
                    await globalRef.set({ noticeFailed: false, digestSentAtMs: info.nowMs }, { merge: true });
                    } catch (e) {
                        // Spam/Abuse A8: the sweep retries this notice once.
                        await globalRef.set({ digestPending: true, noticeFailed: true }, { merge: true });
                    }
                    return { sent: false, why: 'mail_rate', notice: true };
                }
                return { sent: false, why: 'mail_rate', notice: false };
            }
            const when = new Date(info.nowMs).toISOString();
            const lines = [
                (info.urgent ? 'URGENT: ' : '') + 'An audio room ' + (info.kind === 'speaker' ? 'speaker' : 'room') + ' was reported.',
                'Room id: ' + info.roomId,
                'Reported player: ' + (info.kind === 'speaker' ? maskUid(info.reportedUid) : '(whole room)'),
                'Reason: ' + info.reason,
                'Time: ' + when + ' (' + new Date(info.nowMs).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' ET)',
                'Report id: ' + info.reportId,
            ];
            if (decision.skippedBefore > 0) lines.push(decision.skippedBefore + ' earlier audio room report alert(s) were not emailed because of the hourly email cap. See the reports queue.');
            lines.push('Review it in the admin reports queue.');
            try {
                await sendMail(info.closeFailed ? {
                    to: MAIL_TO,
                    subject: 'Audio room: Cloudflare session close needs review',
                    text: 'Room id: ' + info.roomId,
                } : {
                    to: MAIL_TO,
                    subject: (info.urgent ? '[URGENT] ' : '') + 'Audio room report: ' + info.reason,
                    text: lines.join('\n'),
                });
            } catch (e) {
                console.warn('[audioRooms] report email failed:', e && e.message);
                await queueFailedAlert(info);
                return { sent: false, why: 'error' };
            }
            if (!info.closeFailed && (decision.carried > 0 || decision.skippedBefore > 0)) await globalRef.set({ digestPending: false }, { merge: true });
            return { sent: true };
        } catch (e) {
            console.warn('[audioRooms] report email failed:', e && e.message);
            return { sent: false, why: 'error' };
        }
    }

    // Spam/Abuse A8: an alert whose send failed is queued and retried once by
    // the sweep, through the "more reports pending" digest.
    async function queueFailedAlert(info) {
        try {
            const ref = db.collection(COL.limits).doc('mail_global');
            await db.runTransaction(async function (tx) {
                const snap = await tx.get(ref);
                const p = snap.exists ? (snap.data() || {}) : {};
                const failed = Array.isArray(p.failedAlerts) ? p.failedAlerts.slice(-19) : [];
                failed.push({ reportId: String(info.reportId || ''), roomId: String(info.roomId || ''), urgent: info.urgent === true });
                tx.set(ref, { failedAlerts: failed, digestPending: true }, { merge: true });
            });
        } catch (e) { /* the report itself is saved */ }
    }

    async function retryReportDigest() {
        if (typeof sendMail !== 'function') return false;
        const ref = db.collection(COL.limits).doc('mail_global');
        const claimed = await db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            if (!snap.exists) return null;
            const p = snap.data() || {};
            const failed = Array.isArray(p.failedAlerts) ? p.failedAlerts : [];
            const suppressed = Math.max(0, Math.floor(Number(p.suppressed) || 0));
            const start = Number(p.windowStartMs);
            const nowMs = nowFn();
            const windowOver = !Number.isFinite(start) || nowMs - start >= 3600 * 1000;
            const suppressedDue = p.digestPending === true && suppressed > 0 && (windowOver || p.noticeFailed === true);
            if (!failed.length && !suppressedDue) return null;
            // Claim before sending so a failed retry is not retried again.
            tx.set(ref, {
                failedAlerts: [],
                digestPending: suppressedDue ? false : p.digestPending === true,
                noticeFailed: false,
                suppressed: suppressedDue ? 0 : suppressed,
                digestRetriedAtMs: nowMs,
            }, { merge: true });
            return { failed: failed, suppressed: suppressedDue ? suppressed : 0 };
        });
        if (!claimed) return false;
        const lines = ['More reports pending: audio room report alerts that were not emailed.'];
        if (claimed.suppressed > 0) lines.push(claimed.suppressed + ' alert(s) were held back by the hourly email cap.');
        if (claimed.failed.length) {
            lines.push(claimed.failed.length + ' alert email(s) failed to send:');
            claimed.failed.forEach(function (f) { lines.push('- Report id: ' + f.reportId + ', room id: ' + f.roomId + (f.urgent ? ' (URGENT)' : '')); });
        }
        lines.push('Review them in the admin reports queue.');
        try {
            await sendMail({ to: MAIL_TO, subject: 'Audio room reports: more reports pending', text: lines.join('\n') });
            return true;
        } catch (e) {
            console.warn('[audioRooms] report digest retry failed:', e && e.message);
            return false;
        }
    }

    // ---------------------------------------------------------- signaling

    function cleanSdp(sdp, wantType) {
        if (!sdp || typeof sdp !== 'object') throw fail('invalid-argument', 'Missing session description.');
        if (sdp.type !== wantType || typeof sdp.sdp !== 'string' || sdp.sdp.length > SDP_MAX) throw fail('invalid-argument', 'Bad session description.');
        return { type: wantType, sdp: sdp.sdp };
    }

    function sdpHasVideo(sdp) {
        return /^m=video /m.test(String(sdp || ''));
    }

    // Proxy to the SFU. op: publish | subscribe | renegotiate | close.
    async function audioRoomSignal(data, context) {
        const g = await gate(context, {});
        const roomId = requireRoomId(data);
        const body = data && typeof data === 'object' ? data : {};
        const op = typeof body.op === 'string' ? body.op : '';
        const session = await checkToken(g, body, roomId);
        const m = await requirePresent(g, roomId);
        const media = await readMedia(roomId, g.uid);
        if (!media || media.cfSessionId !== session.cfSessionId) throw fail('permission-denied', 'Join the room again.', 'bad_token');
        const sid = session.cfSessionId;
        if (!(await chargeRate('signal', g.uid, 120, 60 * 1000, g.nowMs))) {
            throw fail('resource-exhausted', 'Too many requests.', 'signal_rate');
        }
        try {
            if (op === 'publish') {
                if (!canPublishRole(m.part.role)) throw fail('permission-denied', 'Only speakers can talk.', 'not_speaker');
                if (m.part.mutedByMod === true) throw fail('permission-denied', 'A host muted you.', 'muted_by_mod');
                const sd = cleanSdp(body.sessionDescription, 'offer');
                if (sdpHasVideo(sd.sdp)) throw fail('invalid-argument', 'Audio rooms carry audio only.', 'video_not_allowed');
                const tracks = Array.isArray(body.tracks) ? body.tracks : [];
                if (tracks.length !== 1) throw fail('invalid-argument', 'Publish one microphone track.');
                const t = tracks[0] || {};
                if (t.location !== 'local' || !MID_RE.test(String(t.mid || '')) || (t.kind && t.kind !== 'audio')) {
                    throw fail('invalid-argument', 'Publish one microphone track.');
                }
                const out = await sfu.newTracks(sid, {
                    sessionDescription: sd,
                    tracks: [{ location: 'local', mid: String(t.mid), trackName: 'mic-' + sha256(g.uid).slice(0, 16) }],
                });
                await mediaRef(roomId, g.uid).set({ publishedMid: String(t.mid) }, { merge: true });
                return { sessionDescription: out.sessionDescription || null, tracks: out.tracks || [], requiresImmediateRenegotiation: out.requiresImmediateRenegotiation === true };
            }
            if (op === 'subscribe') {
                const want = Array.isArray(body.speakers) ? body.speakers.slice(0, 30) : [];
                const tracks = [];
                const pulled = [];
                // Speakers this listener already pulls are skipped, so a retry
                // for a speaker who published late does not pull duplicates.
                const already = (media.subscribedSpeakers && typeof media.subscribedSpeakers === 'object') ? media.subscribedSpeakers : {};
                for (const u of want) {
                    if (typeof u !== 'string' || !UID_RE.test(u) || u === g.uid) continue;
                    if (already[u] != null) continue;
                    const ps = await partRef(roomId, u).get();
                    const p = ps.exists ? (ps.data() || {}) : null;
                    if (!p || p.present !== true || !canPublishRole(p.role)) continue;
                    const pm = await readMedia(roomId, u);
                    if (!pm || !pm.cfSessionId || !pm.publishedMid) continue;
                    tracks.push({ location: 'remote', sessionId: String(pm.cfSessionId), trackName: 'mic-' + sha256(u).slice(0, 16) });
                    pulled.push(u);
                }
                if (!tracks.length) return { tracks: [], speakers: [] };
                const out = await sfu.newTracks(sid, { tracks: tracks });
                const outTracks = (out && out.tracks) || [];
                const newMids = outTracks.map(function (t) { return t && t.mid != null ? String(t.mid) : ''; }).filter(Boolean);
                const bySpeaker = Object.assign({}, already);
                const speakers = [];
                pulled.forEach(function (u, i) {
                    const t = outTracks[i];
                    if (t && t.mid != null && !t.error) { bySpeaker[u] = String(t.mid); speakers.push({ uid: u, mid: String(t.mid) }); }
                });
                if (newMids.length) {
                    const prev = Array.isArray(media.subscribedMids) ? media.subscribedMids.map(String) : [];
                    await mediaRef(roomId, g.uid).set({ subscribedMids: Array.from(new Set(prev.concat(newMids))).slice(-60), subscribedSpeakers: bySpeaker }, { merge: true });
                }
                return { sessionDescription: out.sessionDescription || null, tracks: outTracks, speakers: speakers, requiresImmediateRenegotiation: out.requiresImmediateRenegotiation === true };
            }
            if (op === 'unsubscribe') {
                // Drop pulled tracks of speakers who left, stepped down or were removed.
                const drop = Array.isArray(body.speakers) ? body.speakers.slice(0, 30) : [];
                const map = (media.subscribedSpeakers && typeof media.subscribedSpeakers === 'object') ? Object.assign({}, media.subscribedSpeakers) : {};
                const mids = [];
                drop.forEach(function (u) {
                    if (typeof u === 'string' && map[u] != null) { mids.push(String(map[u])); delete map[u]; }
                });
                if (!mids.length) return { ok: true, closed: [] };
                try { await sfu.closeTracks(sid, { tracks: mids.map(function (mid) { return { mid: mid }; }), force: true }); } catch (e) { /* best effort */ }
                const prev = Array.isArray(media.subscribedMids) ? media.subscribedMids.map(String) : [];
                await mediaRef(roomId, g.uid).set({ subscribedSpeakers: map, subscribedMids: prev.filter(function (m) { return mids.indexOf(m) === -1; }) }, { merge: true });
                return { ok: true, closed: mids };
            }
            if (op === 'renegotiate') {
                const sd = cleanSdp(body.sessionDescription, 'answer');
                await sfu.renegotiate(sid, { sessionDescription: sd });
                return { ok: true };
            }
            if (op === 'close') {
                if (media.publishedMid) {
                    await sfu.closeTracks(sid, { tracks: [{ mid: String(media.publishedMid) }], force: true });
                    await mediaRef(roomId, g.uid).set({ publishedMid: null }, { merge: true });
                }
                return { ok: true };
            }
            throw fail('invalid-argument', 'Unknown signaling operation.');
        } catch (e) {
            if (e instanceof HttpsError || (e && e.details) || (e && typeof e.code === 'string' && e.code.indexOf('-') !== -1 && !/^sfu/.test(e.code))) throw e;
            throw fail('unavailable', 'Audio connection failed. Try again.', 'sfu_error');
        }
    }

    // Scheduled sweep: end rooms past their length cap or with no host or
    // co-host present, and mark stale participants as left.
    async function sweep() {
        const cfg = await loadConfig();
        const nowMs = nowFn();
        const snap = await db.collection(COL.rooms).where('status', '==', 'live').limit(100).get();
        let ended = 0;
        for (const doc of snap.docs) {
            const live = await refreshRoom(doc.id, nowMs, cfg);
            if (!live) { ended++; continue; }
            const parts = await roomRef(doc.id).collection(COL.participants).where('present', '==', true).get();
            for (const pd of parts.docs) {
                const p = pd.data() || {};
                // refreshRoom hands the room off if this host remains away.
                if (live.hostHandoffEnabled === true && p.role === 'host') continue;
                if (nowMs - (Number(p.lastSeenMs) || 0) > cfg.staleParticipantSeconds * 1000) {
                    await markLeft(doc.id, pd.id, nowMs);
                    await revokeSessions(doc.id, pd.id, nowMs);
                    await closeParticipantSession(doc.id, pd.id);
                }
            }
        }
        let digestRetried = false;
        try { digestRetried = await retryReportDigest(); } catch (e) { digestRetried = false; }
        let closes = { retried: 0, stillFailing: 0 };
        try { closes = await retryFailedCloses(); } catch (e) { console.warn('[audioRooms] close retry failed'); }
        return { ended: ended, digestRetried: digestRetried, closes: closes };
    }

    // Legal retention. Batched and bounded per run.
    // - flagged safety excerpts: deleted 90 days after they were kept
    // - ended rooms and their participant records (and leftovers): 30 days after the end
    // - audio-room and group-chat reports: 90 days, unless legalHold === true
    async function retentionSweep() {
        const nowMs = nowFn();
        const out = { excerpts: 0, rooms: 0, roomDocs: 0, reports: 0, reportsHeld: 0 };
        async function deleteDocs(docs) {
            for (let i = 0; i < docs.length; i += 400) {
                const batch = db.batch();
                docs.slice(i, i + 400).forEach(function (d) { batch.delete(d.ref); });
                await batch.commit();
            }
        }
        const ex = await db.collection(COL.excerpts).where('expiresAtMs', '<=', nowMs).limit(400).get();
        await deleteDocs(ex.docs);
        out.excerpts = ex.size;

        const ended = await db.collection(COL.rooms).where('status', '==', 'ended').where('endedAtMs', '<=', nowMs - ENDED_ROOM_RETENTION_MS).limit(50).get();
        for (const doc of ended.docs) {
            for (const sub of [COL.participants, COL.reactions]) {
                const kids = await doc.ref.collection(sub).limit(1000).get();
                await deleteDocs(kids.docs);
                out.roomDocs += kids.size;
            }
            // Keep records whose Cloudflare close is still pending or waiting
            // for admin review, so an unresolved session is not forgotten.
            const unresolved = new Set();
            for (const c of ['audio_room_close_pending', 'audio_room_close_review']) {
                const closes = await db.collection(c).where('roomId', '==', doc.id).get();
                closes.docs.forEach(function (k) {
                    const sid = (k.data() || {}).cfSessionId;
                    if (sid) unresolved.add(String(sid));
                });
            }
            for (const col of [COL.media, COL.sessions]) {
                const kids = await db.collection(col).where('roomId', '==', doc.id).limit(500).get();
                const removable = kids.docs.filter(function (k) {
                    const x = k.data() || {};
                    if (col === COL.media && x.closePending === true) return false;
                    return !(x.cfSessionId && unresolved.has(String(x.cfSessionId)));
                });
                await deleteDocs(removable);
                out.roomDocs += removable.length;
            }
            const bans = await db.collection(COL.bans).where('roomId', '==', doc.id).limit(500).get();
            await deleteDocs(bans.docs);
            out.roomDocs += bans.size;
            await doc.ref.delete();
            out.rooms++;
        }

        const oldReports = await db.collection(COL.reports).where('createdAtMs', '<=', nowMs - REPORT_RETENTION_MS).limit(500).get();
        const drop = [];
        oldReports.docs.forEach(function (d) {
            const r = d.data() || {};
            if (RETENTION_REPORT_SOURCES.indexOf(String(r.source || '')) === -1) return;
            if (r.legalHold === true) { out.reportsHeld++; return; }
            drop.push(d);
        });
        await deleteDocs(drop);
        out.reports = drop.length;
        // Agreements older than a day are stale.
        const staleA = await db.collection(COL.agreements).where('agreedAtMs', '<=', nowMs - 24 * 3600 * 1000).limit(400).get();
        await deleteDocs(staleA.docs);
        out.agreements = staleA.size;
        return out;
    }

    // Phase 2 hook: store a short flagged safety excerpt, kept 90 days.
    async function storeSafetyExcerpt(roomId, excerpt, nowMs) {
        const text = String(excerpt == null ? '' : excerpt).slice(0, EXCERPT_MAX);
        const at = Number.isFinite(nowMs) ? nowMs : nowFn();
        const ref = db.collection(COL.excerpts).doc();
        await ref.set({ roomId: String(roomId || ''), excerpt: text, createdAtMs: at, expiresAtMs: at + EXCERPT_RETENTION_MS });
        return ref.id;
    }

    return {
        audioRoomStatus: audioRoomStatus,
        audioRoomAgree: audioRoomAgree,
        retentionSweep: retentionSweep,
        storeSafetyExcerpt: storeSafetyExcerpt,
        audioRoomList: audioRoomList,
        audioRoomCreate: audioRoomCreate,
        audioRoomJoin: audioRoomJoin,
        audioRoomLeave: audioRoomLeave,
        audioRoomEnd: audioRoomEnd,
        audioRoomHeartbeat: audioRoomHeartbeat,
        audioRoomRaiseHand: audioRoomRaiseHand,
        audioRoomSetRole: audioRoomSetRole,
        audioRoomMute: audioRoomMute,
        audioRoomRemove: audioRoomRemove,
        audioRoomReact: audioRoomReact,
        audioRoomReport: audioRoomReport,
        audioRoomSignal: audioRoomSignal,
        sweep: sweep,
    };
}



// Account deletion cleanup (privacy). Called from deleteAccount.purgeAccount.
// - participant docs for the uid are deleted (raised hands go with them)
// - live rooms the uid hosts are ended; present seats update room counts
// - reactions, join-token sessions, rate-limit docs and room bans for the
//   uid are deleted
// - reports stay for moderation, with the uid and username replaced by the
//   same deleted markers deleteAccount uses elsewhere
// Idempotent. Uses direct writes, not the caller's batcher.
async function closeAllTracksForDeletion(sfu, m) {
    if (!sfu || !m || !m.cfSessionId) return;
    const mids = new Set([m.publishedMid].concat(Array.isArray(m.subscribedMids) ? m.subscribedMids : []).filter(Boolean).map(String));
    if (typeof sfu.getSession === 'function') {
        try {
            const info = await sfu.getSession(m.cfSessionId);
            ((info && info.tracks) || []).forEach(function (t) { if (t && t.mid != null && t.status !== 'inactive') mids.add(String(t.mid)); });
        } catch (e) { /* known mids only */ }
    }
    if (!mids.size) return;
    try { await sfu.closeTracks(m.cfSessionId, { tracks: Array.from(mids).map(function (mid) { return { mid: mid }; }), force: true }); } catch (e) { /* best effort */ }
}

async function cleanupAudioRoomsForAccount(db, uid, batcher, sfu) {
    // deleteAccount's batcher works on the real SDK and on the deletion
    // unit-test fake, whose refs have no update()/delete().
    const drop = batcher && typeof batcher.remove === 'function'
        ? function (ref) { return batcher.remove(ref); }
        : function (ref) { return ref.delete(); };
    const patch = batcher && typeof batcher.update === 'function'
        ? function (ref, data) { return batcher.update(ref, data); }
        : function (ref, data) { return ref.update(data); };
    const out = { participants: 0, roomsEnded: 0, reactions: 0, sessions: 0, limits: 0, bans: 0, reportsMasked: 0 };
    if (!db || typeof uid !== 'string' || !uid || uid.indexOf('/') !== -1) return out;
    const nowMs = Date.now();
    const rooms = db.collection(COL.rooms);

    async function eachDoc(query, fn) {
        const snap = await query.get();
        for (const doc of snap.docs) await fn(doc);
    }

    // Rooms hosted by the uid.
    await eachDoc(rooms.where('hostUid', '==', uid), async function (doc) {
        const r = doc.data() || {};
        if (r.status === 'live') {
            await patch(doc.ref, { status: 'ended', endedAtMs: nowMs, endReason: 'host_deleted', participantCount: 0, speakerCount: 0 });
            out.roomsEnded++;
            const live = await db.collection(COL.sessions).where('roomId', '==', doc.id).get();
            for (const s of live.docs) await s.ref.delete();
            // Close every Cloudflare session in the room (listeners included).
            const media = await db.collection(COL.media).where('roomId', '==', doc.id).get();
            for (const md of media.docs) {
                const m = md.data() || {};
                await closeAllTracksForDeletion(sfu, m);
                await drop(md.ref);
            }
        }
        await patch(doc.ref, { hostUid: DELETED_UID, hostName: DELETED_LABEL });
    });

    // Seats. Participant doc ids are uids; the uid field is checked too.
    const seats = new Map();
    if (typeof db.collectionGroup === 'function') {
        const byUid = await db.collectionGroup(COL.participants).where('uid', '==', uid).get();
        byUid.docs.forEach(function (doc) { seats.set(doc.ref.path, doc); });
    }
    for (const entry of seats.values()) {
        const path = entry.ref.path.split('/');
        if (path[0] !== COL.rooms || path.length !== 4) continue;
        const roomId = path[1];
        const p = entry.data() || {};
        const roomRef = rooms.doc(roomId);
        const roomSnap = await roomRef.get();
        const room = roomSnap.exists ? (roomSnap.data() || {}) : null;
        if (room && room.status === 'live' && p.present === true) {
            const upd = { participantCount: Math.max(0, (Number(room.participantCount) || 0) - 1) };
            if (upd.participantCount === 0) upd.emptySinceMs = nowMs;
            if (canPublishRole(p.role)) upd.speakerCount = Math.max(0, (Number(room.speakerCount) || 0) - 1);
            await patch(roomRef, upd);
        }
        await drop(entry.ref);
        out.participants++;
        if (typeof db.collectionGroup === 'function') {
            const reacts = await roomRef.collection(COL.reactions).where('uid', '==', uid).get();
            for (const r of reacts.docs) { await drop(r.ref); out.reactions++; }
        }
    }

    await eachDoc(db.collection(COL.media).where('uid', '==', uid), async function (doc) {
        await closeAllTracksForDeletion(sfu, doc.data() || {});
        await drop(doc.ref);
    });
    await eachDoc(db.collection(COL.sessions).where('uid', '==', uid), async function (doc) { await drop(doc.ref); out.sessions++; });
    await eachDoc(db.collection(COL.limits).where('uid', '==', uid), async function (doc) { await drop(doc.ref); out.limits++; });
    await eachDoc(db.collection(COL.bans).where('uid', '==', uid), async function (doc) { await drop(doc.ref); out.bans++; });
    // Bans placed by the deleted uid on others stay (moderation), uid masked.
    await eachDoc(db.collection(COL.bans).where('by', '==', uid), async function (doc) { await patch(doc.ref, { by: DELETED_UID }); });

    const seen = new Set();
    for (const field of ['reporterUid', 'reportedUid', 'roomOwnerUid']) {
        const snap = await db.collection(COL.reports).where(field, '==', uid).get();
        for (const doc of snap.docs) {
            if (seen.has(doc.id)) continue;
            seen.add(doc.id);
            await maskReport(doc, uid);
            out.reportsMasked++;
        }
    }
    // Roster copies inside audio room reports.
    const audioReports = await db.collection(COL.reports).where('source', 'in', ['audio_room', 'audio_room_speaker']).get();
    for (const doc of audioReports.docs) {
        if (seen.has(doc.id)) continue;
        const ctx = (doc.data() || {}).contextMessages;
        if (Array.isArray(ctx) && ctx.some(function (c) { return c && c.uid === uid; })) {
            await maskReport(doc, uid);
            seen.add(doc.id);
            out.reportsMasked++;
        }
    }
    return out;
}

async function maskReport(doc, uid) {
    const r = doc.data() || {};
    const upd = {};
    if (r.reporterUid === uid) {
        upd.reporterUid = DELETED_UID;
        upd.reporterName = DELETED_LABEL;
        if (typeof r.note === 'string' && r.note) upd.note = '';
    }
    if (r.reportedUid === uid) { upd.reportedUid = DELETED_UID; upd.reportedName = DELETED_LABEL; }
    if (r.roomOwnerUid === uid) upd.roomOwnerUid = DELETED_UID;
    if (Array.isArray(r.contextMessages)) {
        let changed = false;
        const ctx = r.contextMessages.map(function (c) {
            if (c && typeof c === 'object' && c.uid === uid) { changed = true; return Object.assign({}, c, { uid: DELETED_UID, username: DELETED_LABEL }); }
            return c;
        });
        if (changed) upd.contextMessages = ctx;
    }
    if (Object.keys(upd).length) {
        upd.accountDeletedMasked = true;
        // reports is a retained collection: the deletion batcher refuses it,
        // so mask with a direct write. The unit-test fake has no update().
        if (typeof doc.ref.update === 'function') await doc.ref.update(upd);
    }
}

module.exports = {
    CUTOVER_MS: CUTOVER_MS,
    DEFAULTS: DEFAULTS,
    REACTIONS: REACTIONS,
    COL: COL,
    adultStatus: adultStatus,
    readConfig: readConfig,
    premiumRequired: premiumRequired,
    makeCloudflareSfu: makeCloudflareSfu,
    createAudioRoomHandlers: createAudioRoomHandlers,
    cleanupAudioRoomsForAccount: cleanupAudioRoomsForAccount,
    maskUid: maskUid,
    isSeatAccount: isSeatAccount,
    MAIL_TO: MAIL_TO,
};
