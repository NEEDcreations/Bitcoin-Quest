'use strict';

// Server-side Nacho rate limits. One implementation for Cloud Functions
// (Firestore transaction store) and the Worker (Durable Object store).
// Every number is a config value; defaults are the stricter of the proposals.
//
// Fixed windows. A request is counted before any reply, including canned ones.

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const DEFAULT_LIMITS = Object.freeze({
    pocketAdultPer10Min: 6,
    pocketAdultPerDay: 40,
    pocketKidsPer10Min: 4,
    pocketKidsPerDay: 20,
    chatAdultPer10Min: 3,
    chatAdultPerDay: 15,
    chatKidsPer10Min: 2,
    chatKidsPerDay: 8,
    ipPerMin: 10,
    ipPerHour: 60,
    ipPerDay: 150,
    roomPer10Min: 20,
    roomPerHour: 60,
    roomPerMin: 20,
    pocketAdultPerMin: 3,
    pocketAdultPerHour: 24,
    pocketKidsPerMin: 2,
    pocketKidsPerHour: 12,
    chatAdultPerMin: 2,
    chatAdultPerHour: 9,
    chatKidsPerMin: 1,
    chatKidsPerHour: 5,
    globalModelPerMin: 30,
    globalModelPerHour: 120,
    globalModelPerDay: 20000,
    cannedPerUserPer10Min: 1,
});

function normalizeLimits(raw) {
    const out = Object.assign({}, DEFAULT_LIMITS);
    if (raw && typeof raw === 'object') {
        for (const k of Object.keys(DEFAULT_LIMITS)) {
            const n = Number(raw[k]);
            if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
        }
    }
    return out;
}

function windowState(doc, now, windowMs) {
    const d = doc || {};
    const fresh = !d.startMs || now - d.startMs >= windowMs;
    return { count: fresh ? 0 : (Number(d.count) || 0), startMs: fresh ? now : d.startMs };
}

// store: { run(fn) } where fn gets { get(key), put(key, value) } inside one atomic transaction.
// checks: [{ key, windowMs, max, tag }]
// Returns { ok, reason, counts } and writes increments only when every check passes.
async function take(store, checks, now) {
    return store.run(async (tx) => {
        const states = [];
        for (const c of checks) {
            const doc = await tx.get(c.key);
            states.push(windowState(doc, now, c.windowMs));
        }
        for (let i = 0; i < checks.length; i++) {
            if (states[i].count >= checks[i].max) return { ok: false, reason: checks[i].tag };
        }
        for (let i = 0; i < checks.length; i++) {
            tx.put(checks[i].key, { startMs: states[i].startMs, count: states[i].count + 1 });
        }
        return { ok: true };
    });
}

// Read-only: is the global model budget used up?
async function peek(store, key, windowMs, max, now) {
    return store.run(async (tx) => {
        const s = windowState(await tx.get(key), now, windowMs);
        return { over: s.count >= max, count: s.count };
    });
}

function userChecks(surface, minor, uid, L) {
    const h = String(uid);
    if (surface === 'pocket') {
        return minor
            ? [{ key: 'pk_u1_' + h, windowMs: MIN, max: L.pocketKidsPerMin, tag: 'user_min' },
               { key: 'pk_u10_' + h, windowMs: 10 * MIN, max: L.pocketKidsPer10Min, tag: 'user_10m' },
               { key: 'pk_uh_' + h, windowMs: HOUR, max: L.pocketKidsPerHour, tag: 'user_hour' },
               { key: 'pk_ud_' + h, windowMs: DAY, max: L.pocketKidsPerDay, tag: 'user_day' }]
            : [{ key: 'pk_u1_' + h, windowMs: MIN, max: L.pocketAdultPerMin, tag: 'user_min' },
               { key: 'pk_u10_' + h, windowMs: 10 * MIN, max: L.pocketAdultPer10Min, tag: 'user_10m' },
               { key: 'pk_uh_' + h, windowMs: HOUR, max: L.pocketAdultPerHour, tag: 'user_hour' },
               { key: 'pk_ud_' + h, windowMs: DAY, max: L.pocketAdultPerDay, tag: 'user_day' }];
    }
    return minor
        ? [{ key: 'ch_u1_' + h, windowMs: MIN, max: L.chatKidsPerMin, tag: 'user_min' },
           { key: 'ch_u10_' + h, windowMs: 10 * MIN, max: L.chatKidsPer10Min, tag: 'user_10m' },
           { key: 'ch_uh_' + h, windowMs: HOUR, max: L.chatKidsPerHour, tag: 'user_hour' },
           { key: 'ch_ud_' + h, windowMs: DAY, max: L.chatKidsPerDay, tag: 'user_day' }]
        : [{ key: 'ch_u1_' + h, windowMs: MIN, max: L.chatAdultPerMin, tag: 'user_min' },
           { key: 'ch_u10_' + h, windowMs: 10 * MIN, max: L.chatAdultPer10Min, tag: 'user_10m' },
           { key: 'ch_uh_' + h, windowMs: HOUR, max: L.chatAdultPerHour, tag: 'user_hour' },
           { key: 'ch_ud_' + h, windowMs: DAY, max: L.chatAdultPerDay, tag: 'user_day' }];
}

function ipChecks(ipKey, L) {
    return [
        { key: 'ip_m_' + ipKey, windowMs: MIN, max: L.ipPerMin, tag: 'ip_min' },
        { key: 'ip_h_' + ipKey, windowMs: HOUR, max: L.ipPerHour, tag: 'ip_hour' },
        { key: 'ip_d_' + ipKey, windowMs: DAY, max: L.ipPerDay, tag: 'ip_day' },
    ];
}

function roomChecks(room, L) {
    return [
        { key: 'rm_1_' + room, windowMs: MIN, max: L.roomPerMin, tag: 'room_min' },
        { key: 'rm_10_' + room, windowMs: 10 * MIN, max: L.roomPer10Min, tag: 'room_10m' },
        { key: 'rm_h_' + room, windowMs: HOUR, max: L.roomPerHour, tag: 'room_hour' },
    ];
}

function cannedChecks(uid, L) {
    return [{ key: 'can_10_' + String(uid), windowMs: 10 * MIN, max: L.cannedPerUserPer10Min, tag: 'canned_10m' }];
}

// Firestore-backed store. Counters live in nacho_guard_limits (server only).
function firestoreStore(db, collection) {
    const col = db.collection(collection || 'nacho_guard_limits');
    return {
        run(fn) {
            return db.runTransaction(async (t) => fn({
                async get(key) { const s = await t.get(col.doc(key)); return s.exists ? s.data() : null; },
                put(key, value) { t.set(col.doc(key), value); },
            }));
        },
    };
}

// In-memory store with the same interface, for unit tests and the Worker's
// Durable Object (which wraps its own storage).
function memoryStore(map) {
    const m = map || new Map();
    let chain = Promise.resolve();
    return {
        map: m,
        run(fn) {
            const next = chain.then(() => fn({
                async get(key) { return m.has(key) ? m.get(key) : null; },
                put(key, value) { m.set(key, value); },
            }));
            chain = next.catch(() => {});
            return next;
        },
    };
}

function modelChecks(L) {
    return [
        { key: 'model_min', windowMs: MIN, max: L.globalModelPerMin, tag: 'model_min' },
        { key: 'model_hour', windowMs: HOUR, max: L.globalModelPerHour, tag: 'model_hour' },
        { key: 'model_day', windowMs: DAY, max: L.globalModelPerDay, tag: 'model_day' },
    ];
}

module.exports = {
    MIN, HOUR, DAY, DEFAULT_LIMITS, normalizeLimits, take, peek, modelChecks,
    userChecks, ipChecks, roomChecks, cannedChecks, firestoreStore, memoryStore, windowState,
};
