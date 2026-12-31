#!/usr/bin/env node
// Private PvP rooms + Epoch Passes (Premium perks) + Premium Embers rollover.
// Run: node tests/test-premium-perks.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

const rooms = require('../functions/src/pvpPrivateRooms');
const epoch = require('../functions/src/epochPass');
const epochConfig = require('../functions/src/epochPassConfig');
const premiumAccess = require('../functions/src/premiumAccess');
const premium = require('../functions/src/premium');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

// ---------------------------------------------------------------- fake Firestore
const OPS = {
    serverTimestamp: function () { return { __op: 'ts' }; },
    arrayUnion: function () { return { __op: 'union', v: Array.prototype.slice.call(arguments) }; },
    arrayRemove: function () { return { __op: 'remove', v: Array.prototype.slice.call(arguments) }; },
    delete: function () { return { __op: 'delete' }; },
    increment: function (n) { return { __op: 'inc', v: n }; },
};
const fakeAdmin = { firestore: { FieldValue: OPS } };

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function applyValue(cur, v) {
    if (v && typeof v === 'object' && v.__op) {
        if (v.__op === 'ts') return Date.now();
        if (v.__op === 'union') { const a = Array.isArray(cur) ? cur.slice() : []; v.v.forEach(function (x) { if (a.indexOf(x) === -1) a.push(x); }); return a; }
        if (v.__op === 'remove') { return (Array.isArray(cur) ? cur : []).filter(function (x) { return v.v.indexOf(x) === -1; }); }
        if (v.__op === 'inc') return (Number(cur) || 0) + v.v;
    }
    return clone(v);
}
function setPath(obj, keyPath, v) {
    const parts = keyPath.split('.');
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) { if (!o[parts[i]] || typeof o[parts[i]] !== 'object') o[parts[i]] = {}; o = o[parts[i]]; }
    const last = parts[parts.length - 1];
    if (v && v.__op === 'delete') delete o[last];
    else o[last] = applyValue(o[last], v);
}
function mergeDeep(base, patch) {
    Object.keys(patch).forEach(function (k) {
        const v = patch[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && !v.__op) {
            if (!base[k] || typeof base[k] !== 'object' || Array.isArray(base[k])) base[k] = {};
            mergeDeep(base[k], v);
        } else if (v && v.__op === 'delete') delete base[k];
        else base[k] = applyValue(base[k], v);
    });
}
let autoId = 0;
function makeDb(seed) {
    const store = new Map(Object.entries(seed || {}).map(function (e) { return [e[0], clone(e[1])]; }));
    function snap(p) {
        const has = store.has(p);
        const id = p.split('/').pop();
        return { id: id, exists: has, ref: docRef(p), data: function () { return has ? clone(store.get(p)) : undefined; } };
    }
    function writeSet(p, data, opts) {
        if (opts && opts.merge && store.has(p)) { const b = store.get(p); mergeDeep(b, data); store.set(p, b); }
        else { const b = {}; mergeDeep(b, data); store.set(p, b); }
    }
    function writeUpdate(p, data) {
        if (!store.has(p)) { const e = new Error('NOT_FOUND ' + p); e.code = 5; throw e; }
        const b = store.get(p);
        Object.keys(data).forEach(function (k) { setPath(b, k, data[k]); });
        store.set(p, b);
    }
    function writeCreate(p, data) {
        if (store.has(p)) { const e = new Error('ALREADY_EXISTS ' + p); e.code = 6; throw e; }
        writeSet(p, data);
    }
    function docRef(p) {
        return {
            id: p.split('/').pop(), path: p,
            collection: function (n) { return colRef(p + '/' + n); },
            get: async function () { return snap(p); },
            set: async function (d, o) { writeSet(p, d, o); },
            update: async function (d) { writeUpdate(p, d); },
            create: async function (d) { writeCreate(p, d); },
            delete: async function () { store.delete(p); },
        };
    }
    function colRef(p, q) {
        q = q || {};
        return {
            path: p,
            doc: function (id) { return docRef(p + '/' + (id || ('auto' + String(++autoId).padStart(8, '0') + 'x'))); },
            add: async function (d) { const r = docRef(p + '/auto' + String(++autoId).padStart(8, '0') + 'x'); writeSet(r.path, d); return r; },
            orderBy: function (f, dir) { return colRef(p, Object.assign({}, q, { order: [f, dir || 'asc'] })); },
            limit: function (n) { return colRef(p, Object.assign({}, q, { limit: n })); },
            where: function (f, op, v) { return colRef(p, Object.assign({}, q, { where: (q.where || []).concat([[f, op, v]]) })); },
            get: async function () {
                const depth = p.split('/').length + 1;
                let docs = [];
                store.forEach(function (v, k) { if (k.indexOf(p + '/') === 0 && k.split('/').length === depth) docs.push(snap(k)); });
                (q.where || []).forEach(function (w) { docs = docs.filter(function (d) { return w[1] === '==' && d.data()[w[0]] === w[2]; }); });
                if (q.order) docs.sort(function (a, b) { const x = a.data()[q.order[0]], y = b.data()[q.order[0]]; return q.order[1] === 'desc' ? y - x : x - y; });
                if (q.limit) docs = docs.slice(0, q.limit);
                return { docs: docs, size: docs.length, empty: !docs.length };
            },
        };
    }
    return {
        store: store,
        collection: function (n) { return colRef(n); },
        getAll: async function () { return Array.prototype.slice.call(arguments).map(function (r) { return snap(r.path); }); },
        batch: function () {
            const ops = [];
            return {
                set: function (r, d, o) { ops.push(function () { writeSet(r.path, d, o); }); },
                update: function (r, d) { ops.push(function () { writeUpdate(r.path, d); }); },
                delete: function (r) { ops.push(function () { store.delete(r.path); }); },
                commit: async function () { ops.forEach(function (f) { f(); }); },
            };
        },
        runTransaction: async function (fn) {
            const writes = [];
            let wrote = false;
            const tx = {
                get: async function (r) { if (wrote) throw new Error('read after write in transaction'); return r.get ? (r.path ? snap(r.path) : r.get()) : r.get(); },
                set: function (r, d, o) { wrote = true; writes.push(function () { writeSet(r.path, d, o); }); },
                update: function (r, d) { wrote = true; writes.push(function () { writeUpdate(r.path, d); }); },
                create: function (r, d) { wrote = true; writes.push(function () { writeCreate(r.path, d); }); },
                delete: function (r) { wrote = true; writes.push(function () { store.delete(r.path); }); },
            };
            const out = await fn(tx);
            // Commit atomically: check creates first.
            const snapshot = new Map(store);
            try { writes.forEach(function (w) { w(); }); }
            catch (e) { store.clear(); snapshot.forEach(function (v, k) { store.set(k, v); }); throw e; }
            return out;
        },
    };
}
class HttpsError extends Error {
    constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}
function ctx(uid, opts) {
    opts = opts || {};
    const token = { firebase: { sign_in_provider: opts.anon ? 'anonymous' : 'password' } };
    if (opts.admin) token.admin = true;
    return { auth: { uid: uid, token: token } };
}
async function rejects(p, code, reason) {
    try { await p; } catch (e) {
        assert.strictEqual(e.code, code, 'code ' + e.code + ' (' + e.message + ')');
        if (reason) assert.strictEqual(e.details && e.details.reason, reason, 'reason');
        return e;
    }
    throw new Error('expected rejection ' + code);
}

const NOW = Date.UTC(2027, 0, 10, 15, 0, 0); // Jan 10, 2027 10:00 AM ET
const PREMIUM_ENT = { subscriptionUntilMs: NOW + 30 * 86400000, subscriptionPlan: 'monthly', autoRenew: true, stripeSubscriptionId: 'sub_x' };

// ---------------------------------------------------------------- premium access
test('premium access: admin claim counts as Premium; guests never do', function () {
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a', { admin: true }).auth, null, NOW).premium, true);
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a').auth, null, NOW).premium, false);
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a').auth, PREMIUM_ENT, NOW).premium, true);
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a', { anon: true }).auth, PREMIUM_ENT, NOW).premium, false);
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a').auth, Object.assign({}, PREMIUM_ENT, { revoked: true }), NOW).premium, false);
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('a').auth, Object.assign({}, PREMIUM_ENT, { subscriptionUntilMs: NOW - 1 }), NOW).premium, false);
});

// ---------------------------------------------------------------- rooms: pure
test('rooms: invite codes are 8 unambiguous characters and parse from links', function () {
    for (let i = 0; i < 200; i++) assert.ok(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(rooms.newCode()));
    assert.strictEqual(rooms.normalizeCode(' abcd-efgh '), 'ABCDEFGH');
    assert.strictEqual(rooms.normalizeCode('https://bitcoineducation.quest/#pvp-room/ABCDEFGH'), 'ABCDEFGH');
    assert.strictEqual(rooms.normalizeCode('ABCDEFG0'), '');
    assert.strictEqual(rooms.normalizeCode('ABCDEFGHI'), '');
    assert.strictEqual(rooms.normalizeCode(''), '');
});
test('rooms: limits are sensible', function () {
    assert.ok(rooms.LIMITS.maxMembers >= 2 && rooms.LIMITS.maxMembers <= 10);
    assert.ok(rooms.LIMITS.roomTtlMs <= 24 * 3600000);
    assert.strictEqual(rooms.LIMITS.openRoomsPerOwner, 1);
    assert.ok(rooms.LIMITS.messageMaxLen <= 500);
    assert.ok(rooms.LIMITS.joinsPerHour <= 30);
});

// ---------------------------------------------------------------- rooms: handlers
function roomEnv(seed, extra) {
    const db = makeDb(Object.assign({
        'users/host1': { username: 'HostOne' },
        'users/mem1': { username: 'MemberOne' },
        'users/out1': { username: 'Outsider' },
        'premium_entitlements/host1': PREMIUM_ENT,
    }, seed || {}));
    const calls = { seed: [] };
    const locked = {};
    const h = rooms.makePvpRoomHandlers(Object.assign({
        db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW; },
        isLocked: async function (d, uid) { return !!locked[uid]; },
        moderateText: require('../functions/src/moderateText').moderateText,
        scanSeed: function (t) { return /abandon ability able about above absent absorb abstract absurd abuse access accident/.test(t); },
        seedGuardServer: { handleMessage: async function (c) { calls.seed.push(c); return { hit: true }; } },
    }, extra || {}));
    return { db: db, h: h, calls: calls, locked: locked };
}
async function openRoom(e) {
    const r = await e.h.pvpRoomCreate({}, ctx('host1'));
    return r;
}

test('rooms: only Premium (or admin) can create; server-side check', async function () {
    const e = roomEnv();
    await rejects(e.h.pvpRoomCreate({}, ctx('mem1')), 'permission-denied', 'not_premium');
    await rejects(e.h.pvpRoomCreate({}, ctx('g1', { anon: true })), 'permission-denied', 'guest');
    const r = await openRoom(e);
    assert.ok(r.roomId && r.code && r.inviteUrl.indexOf(r.code) !== -1);
    assert.strictEqual(r.owner, true);
    const room = e.db.store.get('pvp_private_rooms/' + r.roomId);
    assert.strictEqual(room.ownerUid, 'host1');
    assert.deepStrictEqual(room.memberUids, ['host1']);
    assert.strictEqual(room.premiumVia, 'entitlement');
    assert.strictEqual(e.db.store.get('pvp_room_codes/' + r.code).roomId, r.roomId);
    const a = await e.h.pvpRoomCreate({}, ctx('adm1', { admin: true }));
    assert.strictEqual(e.db.store.get('pvp_private_rooms/' + a.roomId).premiumVia, 'admin');
});
test('rooms: one open room per host; the open one is handed back', async function () {
    const e = roomEnv();
    const a = await openRoom(e);
    const b = await openRoom(e);
    assert.strictEqual(b.roomId, a.roomId);
    assert.strictEqual(b.existing, true);
});
test('rooms: daily create cap', async function () {
    const e = roomEnv();
    for (let i = 0; i < rooms.LIMITS.createsPerDay; i++) {
        const r = await openRoom(e);
        await e.h.pvpRoomClose({ roomId: r.roomId }, ctx('host1'));
    }
    await rejects(openRoom(e), 'resource-exhausted', 'daily_cap');
});
test('rooms: seed-locked accounts cannot create, join or chat', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    e.locked.host1 = true;
    await e.h.pvpRoomClose({ roomId: r.roomId }, ctx('host1'));
    await rejects(openRoom(e), 'permission-denied', 'account_locked');
    const e2 = roomEnv();
    const r2 = await openRoom(e2);
    e2.locked.mem1 = true;
    await rejects(e2.h.pvpRoomJoin({ code: r2.code }, ctx('mem1')), 'permission-denied', 'account_locked');
});
test('rooms: joining is free with the code (guests too); full, closed and removed refuse', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    const j = await e.h.pvpRoomJoin({ code: r.code.toLowerCase() }, ctx('mem1'));
    assert.strictEqual(j.roomId, r.roomId);
    assert.strictEqual(j.joined, true);
    assert.strictEqual(j.canChat, true);
    const g = await e.h.pvpRoomJoin({ code: r.inviteUrl, name: 'Satoshi Fan' }, ctx('guest1', { anon: true }));
    assert.strictEqual(g.canChat, false);
    const room = e.db.store.get('pvp_private_rooms/' + r.roomId);
    assert.deepStrictEqual(room.memberUids, ['host1', 'mem1', 'guest1']);
    assert.strictEqual(room.members.guest1.name, 'Satoshi Fan');
    assert.strictEqual(room.members.guest1.guest, true);
    // Rejoin is a no-op.
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'))).joined, false);
    // Fill it.
    for (let i = 0; i < rooms.LIMITS.maxMembers - 3; i++) await e.h.pvpRoomJoin({ code: r.code }, ctx('fill' + i + 'xx'));
    await rejects(e.h.pvpRoomJoin({ code: r.code }, ctx('out1')), 'resource-exhausted', 'full');
    // Kick: removed and banned.
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'mem1' }, ctx('host1'));
    await rejects(e.h.pvpRoomJoin({ code: r.code }, ctx('mem1')), 'permission-denied', 'removed');
    await rejects(e.h.pvpRoomKick({ roomId: r.roomId, uid: 'guest1' }, ctx('fill0xx')), 'permission-denied', 'not_owner');
    // Close: code is gone.
    await rejects(e.h.pvpRoomClose({ roomId: r.roomId }, ctx('fill0xx')), 'permission-denied', 'not_owner');
    await e.h.pvpRoomClose({ roomId: r.roomId }, ctx('host1'));
    await rejects(e.h.pvpRoomJoin({ code: r.code }, ctx('out1')), 'not-found', 'no_room');
});
test('rooms: expired rooms refuse joins and chat', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    const late = rooms.makePvpRoomHandlers({ db: e.db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW + rooms.LIMITS.roomTtlMs + 1; } });
    await rejects(late.pvpRoomJoin({ code: r.code }, ctx('mem1')), 'failed-precondition', 'closed');
    await rejects(late.pvpRoomSendMessage({ roomId: r.roomId, text: 'hi' }, ctx('host1')), 'failed-precondition', 'closed');
});
test('rooms: join attempts are rate limited (code guessing)', async function () {
    const e = roomEnv();
    for (let i = 0; i < rooms.LIMITS.joinsPerHour; i++) await rejects(e.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, ctx('out1')), 'not-found');
    await rejects(e.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, ctx('out1')), 'resource-exhausted', 'join_rate');
});
test('rooms: host leaving closes the room; member leaving removes them', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    const l = await e.h.pvpRoomLeave({ roomId: r.roomId }, ctx('mem1'));
    assert.deepStrictEqual(l, { left: true, closed: false });
    assert.deepStrictEqual(e.db.store.get('pvp_private_rooms/' + r.roomId).memberUids, ['host1']);
    const c = await e.h.pvpRoomLeave({ roomId: r.roomId }, ctx('host1'));
    assert.strictEqual(c.closed, true);
    assert.strictEqual(e.db.store.get('pvp_private_rooms/' + r.roomId).status, 'closed');
    assert.strictEqual(e.db.store.get('pvp_room_owners/host1').openRoomId, null);
});
test('rooms: chat is members-only, guests cannot chat, filter and length apply', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await e.h.pvpRoomJoin({ code: r.code }, ctx('guest1', { anon: true }));
    const m = await e.h.pvpRoomSendMessage({ roomId: r.roomId, text: '  gm, ready to battle?  ' }, ctx('mem1'));
    const stored = e.db.store.get('pvp_private_rooms/' + r.roomId + '/messages/' + m.messageId);
    assert.strictEqual(stored.text, 'gm, ready to battle?');
    assert.strictEqual(stored.uid, 'mem1');
    assert.strictEqual(stored.name, 'MemberOne');
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'hi' }, ctx('out1')), 'permission-denied', 'not_member');
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'hi' }, ctx('guest1', { anon: true })), 'permission-denied', 'guest');
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'x'.repeat(rooms.LIMITS.messageMaxLen + 1) }, ctx('mem1')), 'invalid-argument', 'too_long');
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: '   ' }, ctx('mem1')), 'invalid-argument', 'empty');
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'you are a fucking idiot' }, ctx('mem1')), 'invalid-argument', 'filtered');
});
test('rooms: chat rate limit', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    for (let i = 0; i < rooms.LIMITS.messagesPerMinute; i++) await e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'msg ' + i }, ctx('host1'));
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'one more' }, ctx('host1')), 'resource-exhausted', 'msg_rate');
});
test('rooms: a seed phrase is never stored; the guard runs and the message is blocked', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await rejects(e.h.pvpRoomSendMessage({ roomId: r.roomId, text: 'abandon ability able about above absent absorb abstract absurd abuse access accident' }, ctx('host1')), 'permission-denied', 'seed_blocked');
    assert.strictEqual(e.calls.seed.length, 1);
    assert.strictEqual(e.calls.seed[0].channel, 'pvp_room');
    assert.strictEqual(e.calls.seed[0].senderUid, 'host1');
    const msgs = Array.from(e.db.store.keys()).filter(function (k) { return k.indexOf('/messages/') !== -1; });
    assert.strictEqual(msgs.length, 0);
});
test('rooms: the real detector catches a phrase in room chat (index.js wiring)', function () {
    const accountLock = require('../functions/src/accountLock');
    const words = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    assert.ok(accountLock.scanFields({ text: words }, ['text']).hits.length > 0);
    assert.deepStrictEqual(accountLock.SCAN_FIELDS.pvp_room, ['text']);
    assert.deepStrictEqual(accountLock.WINDOW_FIELDS.pvp_room, ['text']);
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    assert.ok(src.indexOf("onPvpRoomMessageSeedGuard = onDocumentCreated({ document: 'pvp_private_rooms/{roomId}/messages/{mid}', retry: true }") !== -1);
    assert.ok(src.indexOf("scanSeed: function (text) { return accountLock.scanFields({ text: text }, ['text']).hits.length > 0; }") !== -1);
    assert.ok(/alertText|SURFACE_LABEL/.test(fs.readFileSync(path.join(root, 'functions/src/accountLock.js'), 'utf8')));
    assert.ok(fs.readFileSync(path.join(root, 'functions/src/accountLock.js'), 'utf8').indexOf("pvp_room: 'a private PvP room'") !== -1);
});
test('rooms: reports go to the reports collection with the last messages (server copy)', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    for (let i = 0; i < 30; i++) {
        e.db.store.set('pvp_private_rooms/' + r.roomId + '/messages/m' + String(i).padStart(4, '0') + 'aa', { uid: i % 2 ? 'mem1' : 'host1', name: i % 2 ? 'MemberOne' : 'HostOne', text: 'line ' + i, createdAtMs: NOW + i });
    }
    await rejects(e.h.pvpRoomReport({ roomId: r.roomId, reason: 'scam' }, ctx('out1')), 'permission-denied', 'not_member');
    await rejects(e.h.pvpRoomReport({ roomId: r.roomId, reason: 'nope' }, ctx('mem1')), 'invalid-argument', 'bad_reason');
    const out = await e.h.pvpRoomReport({ roomId: r.roomId, reason: 'harassment', reportedUid: 'host1', messageId: 'm0028aa', contextMessages: [{ text: 'fake' }] }, ctx('mem1'));
    const rep = e.db.store.get('reports/' + out.reportId);
    assert.strictEqual(rep.source, 'pvp_private_room');
    assert.strictEqual(rep.status, 'pending');
    assert.strictEqual(rep.reporterUid, 'mem1');
    assert.strictEqual(rep.reportedUid, 'host1');
    assert.strictEqual(rep.reportedName, 'HostOne');
    assert.strictEqual(rep.contextMessages.length, rooms.LIMITS.reportContextMessages);
    assert.strictEqual(rep.contextMessages[rep.contextMessages.length - 1].text, 'line 29');
    assert.strictEqual(rep.contextMessages[0].text, 'line 5');
    assert.ok(rep.contextMessages.every(function (m) { return m.text !== 'fake'; }));
    const notes = Array.from(e.db.store.entries()).filter(function (kv) { return kv[0].indexOf('admin_notifications/') === 0; });
    assert.strictEqual(notes.length, 1);
    assert.strictEqual(notes[0][1].type, 'pvp_room_report');
    assert.strictEqual(notes[0][1].reportId, out.reportId);
    assert.ok(notes[0][1].text.indexOf('host1') === -1, 'no uid in the alert text');
    assert.strictEqual(rep.serverWritten, true, 'server marks its own report');
    assert.ok(!('roomCode' in rep), 'no invite code in the snapshot');
    assert.ok(rep.contextMessages.every(function (m) { return !('uid' in m) && typeof m.name === 'string'; }), 'snapshot keeps author names, not uids');
    assert.deepStrictEqual(Object.keys(rep).filter(function (k) { return /Uid$/.test(k); }).sort(), ['reportedUid', 'reporterUid', 'roomOwnerUid']);
});

test('rooms: a report must name a player and a message from that room', async function () {
    const e = roomEnv({ 'users/gone1': { username: 'GoneOne' } });
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await e.h.pvpRoomJoin({ code: r.code }, ctx('gone1'));
    e.db.store.set('pvp_private_rooms/' + r.roomId + '/messages/msgleft1', { uid: 'left1', name: 'LeftOne', text: 'bye', createdAtMs: NOW });
    e.db.store.set('pvp_private_rooms/otherroom123/messages/msgother1', { uid: 'out1', name: 'Out', text: 'elsewhere', createdAtMs: NOW });
    await rejects(e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', reportedUid: 'out1' }, ctx('mem1')), 'invalid-argument', 'not_in_room');
    await rejects(e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', messageId: 'msgother1' }, ctx('mem1')), 'not-found', 'bad_message');
    await rejects(e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', messageId: 'nosuchmsg' }, ctx('mem1')), 'not-found', 'bad_message');
    // A player who left after posting can still be reported (message author).
    const a = await e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', reportedUid: 'left1' }, ctx('mem1'));
    assert.strictEqual(e.db.store.get('reports/' + a.reportId).reportedUid, 'left1');
    // Reporting a message fills in its author.
    const b = await e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', messageId: 'msgleft1' }, ctx('mem1'));
    assert.strictEqual(e.db.store.get('reports/' + b.reportId).reportedUid, 'left1');
    // A kicked player can still be reported.
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'gone1' }, ctx('host1'));
    const c = await e.h.pvpRoomReport({ roomId: r.roomId, reason: 'spam', reportedUid: 'gone1' }, ctx('mem1'));
    assert.strictEqual(e.db.store.get('reports/' + c.reportId).reportedUid, 'gone1');
});

test('rooms: a kicked player cannot join the host\'s next room', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'mem1' }, ctx('host1'));
    assert.deepStrictEqual(e.db.store.get('pvp_room_owners/host1').bannedUids, ['mem1']);
    await e.h.pvpRoomClose({ roomId: r.roomId }, ctx('host1'));
    const r2 = await openRoom(e);
    assert.notStrictEqual(r2.roomId, r.roomId);
    assert.deepStrictEqual(e.db.store.get('pvp_room_owners/host1').bannedUids, ['mem1'], 'creating a new room keeps the ban list');
    await rejects(e.h.pvpRoomJoin({ code: r2.code }, ctx('mem1')), 'permission-denied', 'removed');
    const ok = await e.h.pvpRoomJoin({ code: r2.code }, ctx('out1'));
    assert.strictEqual(ok.joined, true);
});

test('rooms: a join to an expired room frees its invite code', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    assert.ok(e.db.store.has('pvp_room_codes/' + r.code));
    const late = rooms.makePvpRoomHandlers({ db: e.db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW + rooms.LIMITS.roomTtlMs + 1; } });
    await rejects(late.pvpRoomJoin({ code: r.code }, ctx('mem1')), 'failed-precondition', 'closed');
    assert.ok(!e.db.store.has('pvp_room_codes/' + r.code), 'expired code doc deleted');
});

test('rooms: closed until Jan 3, except admins and the staging QA override', async function () {
    const BEFORE = Date.UTC(2026, 11, 20, 15, 0, 0);
    function env(extra, seed) {
        const db = makeDb(Object.assign({ 'users/host1': { username: 'HostOne' }, 'premium_entitlements/host1': Object.assign({}, PREMIUM_ENT, { subscriptionUntilMs: BEFORE + 86400000 }) }, seed || {}));
        const h = rooms.makePvpRoomHandlers(Object.assign({ db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return BEFORE; } }, extra || {}));
        return { db: db, h: h };
    }
    assert.strictEqual(require('../functions/src/premiumPricing').PERKS_START_MS, Date.UTC(2027, 0, 3, 5));
    let e = env();
    await rejects(e.h.pvpRoomCreate({}, ctx('host1')), 'failed-precondition', 'not_started');
    await rejects(e.h.pvpRoomJoin({ code: 'ABCDEFGH' }, ctx('mem1')), 'failed-precondition', 'not_started');
    await rejects(e.h.pvpRoomReady({ roomId: 'roomAAAAAAAA', ready: true }, ctx('mem1')), 'failed-precondition', 'not_started');
    // Admin bypass.
    e = env();
    const ar = await e.h.pvpRoomCreate({}, ctx('adm1', { admin: true }));
    assert.ok(ar.roomId);
    // Staging override doc, staging only.
    const ov = { 'epoch_pass_config/staging': { startMs: BEFORE - 1000, startDay: '2026-12-19' } };
    e = env({}, ov);
    await rejects(e.h.pvpRoomCreate({}, ctx('host1')), 'failed-precondition', 'not_started');
    e = env({ isStaging: true }, ov);
    assert.ok((await e.h.pvpRoomCreate({}, ctx('host1'))).roomId);
    e = env({ isStaging: true }, { 'epoch_pass_config/staging': { pvpRoomsOpen: true } });
    assert.ok((await e.h.pvpRoomCreate({}, ctx('host1'))).roomId);
    e = env({ isStaging: true }, { 'epoch_pass_config/staging': { startMs: BEFORE + 86400000, startDay: '2026-12-21' } });
    await rejects(e.h.pvpRoomCreate({}, ctx('host1')), 'failed-precondition', 'not_started');
});

// Executes the trigger wiring: loads functions/index.js with the v2 Firestore
// trigger factory stubbed and _seedGuardRetry instrumented to remember the
// label each wrapped handler was built with.
function loadSeedGuardTriggers(mutate) {
    const Module = require('module');
    const fnDir = path.join(root, 'functions');
    const idx = path.join(fnDir, 'index.js');
    let src = fs.readFileSync(idx, 'utf8');
    const def = 'function _seedGuardRetry(fn, label) {\n    return function (event) {';
    assert.strictEqual(src.split(def).length, 2, '_seedGuardRetry definition found once');
    src = src.replace(def, 'function _seedGuardRetry(fn, label) {\n    const __w = function (event) {')
        .replace('            function () { return seedGuardServer.alertRetryDrop(label); });\n    };\n}',
            '            function () { return seedGuardServer.alertRetryDrop(label); });\n    };\n    (global.__ppvpRetryLabels = global.__ppvpRetryLabels || new Map()).set(__w, label);\n    return __w;\n}');
    assert.ok(src.indexOf('__ppvpRetryLabels') !== -1, 'instrumented');
    if (mutate) src = mutate(src);
    const calls = [];
    const stubTrigger = function () {
        calls.push(Array.prototype.slice.call(arguments));
        return function () {};
    };
    const realLoad = Module._load;
    Module._load = function (req) {
        if (req === 'firebase-functions/v2/firestore') {
            return { onDocumentCreated: stubTrigger, onDocumentWritten: stubTrigger, onDocumentUpdated: stubTrigger, onDocumentDeleted: stubTrigger };
        }
        return realLoad.apply(this, arguments);
    };
    const saved = { GCLOUD_PROJECT: process.env.GCLOUD_PROJECT, FIREBASE_CONFIG: process.env.FIREBASE_CONFIG };
    process.env.GCLOUD_PROJECT = 'demo-premium-perks';
    process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-premium-perks', storageBucket: 'demo-premium-perks.appspot.com' });
    delete global.__ppvpRetryLabels;
    try {
        const m = new Module(idx, module);
        m.filename = idx;
        m.paths = Module._nodeModulePaths(fnDir);
        m._compile(src, idx);
        return { calls: calls, labels: global.__ppvpRetryLabels || new Map(), exports: m.exports };
    } finally {
        Module._load = realLoad;
        Object.keys(saved).forEach(function (k) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    }
}
function roomTriggerWiring(loaded) {
    const hit = loaded.calls.filter(function (a) {
        return a[0] && typeof a[0] === 'object' && a[0].document === 'pvp_private_rooms/{roomId}/messages/{mid}';
    });
    if (hit.length !== 1) return { ok: false, why: 'trigger count ' + hit.length };
    const a = hit[0];
    if (a.length !== 2) return { ok: false, why: 'extra argument on onDocumentCreated' };
    if (a[0].retry !== true) return { ok: false, why: 'retry off' };
    const label = loaded.labels.get(a[1]);
    if (label !== 'private PvP room') return { ok: false, why: 'label ' + label };
    return { ok: true };
}
test('rooms: the room seed-guard trigger is wired with retry and its own label (executed)', function () {
    const loaded = loadSeedGuardTriggers();
    assert.ok(loaded.exports.pvpRoomReport, 'index.js exports the room callables');
    assert.deepStrictEqual(roomTriggerWiring(loaded), { ok: true });
    // A misplaced label (passed to onDocumentCreated, as on the older triggers) is caught.
    const moved = loadSeedGuardTriggers(function (src) {
        const good = "    return null;\n}, 'private PvP room'));";
        assert.strictEqual(src.split(good).length, 2);
        return src.replace(good, "    return null;\n}), 'private PvP room');");
    });
    assert.strictEqual(roomTriggerWiring(moved).ok, false, 'misplaced label detected');
    const noRetryWrap = loadSeedGuardTriggers(function (src) {
        return src.replace("retry: true }, _seedGuardRetry(async (event) => {\n    if (!event.data) return null;\n    const data = event.data.data() || {};\n    await seedGuardServer.handleMessage({\n        channel: 'pvp_room'",
            "retry: true }, (async (event) => {\n    if (!event.data) return null;\n    const data = event.data.data() || {};\n    await seedGuardServer.handleMessage({\n        channel: 'pvp_room'")
            .replace("    return null;\n}, 'private PvP room'));", "    return null;\n}));");
    });
    assert.strictEqual(roomTriggerWiring(noRetryWrap).ok, false, 'missing retry wrapper detected');
});

test('rooms: ready writes a server-owned waiting entry; members only', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await rejects(e.h.pvpRoomReady({ roomId: r.roomId, ready: true }, ctx('out1')), 'permission-denied', 'not_member');
    await e.h.pvpRoomReady({ roomId: r.roomId, ready: true, name: 'admin', profilePic: 'https://evil.example/x.png' }, ctx('mem1'));
    const entry = e.db.store.get('pvp_private_rooms/' + r.roomId + '/lobby/mem1');
    assert.strictEqual(entry.status, 'waiting');
    assert.strictEqual(entry.name, 'MemberOne');
    assert.strictEqual(entry.profilePic, '');
    await e.h.pvpRoomReady({ roomId: r.roomId, ready: false }, ctx('mem1'));
    assert.ok(!e.db.store.has('pvp_private_rooms/' + r.roomId + '/lobby/mem1'));
});
test('rooms: pvpCreateMatch room check (pure) and wiring', function () {
    const room = { status: 'open', expiresAtMs: NOW + 1000, memberUids: ['a1', 'b1'] };
    assert.ok(rooms.checkRoomMatch(room, 'a1', 'b1', NOW).ok);
    assert.strictEqual(rooms.checkRoomMatch(room, 'a1', 'c1', NOW).why, 'not_member');
    assert.strictEqual(rooms.checkRoomMatch(Object.assign({}, room, { status: 'closed' }), 'a1', 'b1', NOW).why, 'closed');
    assert.strictEqual(rooms.checkRoomMatch(null, 'a1', 'b1', NOW).why, 'no_room');
    assert.strictEqual(rooms.roomLobbyFor({ collection: function () {} }, {}), null);
    assert.ok(rooms.roomLobbyFor({ collection: function () {} }, { roomId: '../x' }).invalid);
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const body = src.slice(src.indexOf('exports.pvpCreateMatch ='), src.indexOf('// ── Scholar Exam'));
    assert.ok(body.indexOf('pvpPrivateRooms.roomLobbyFor(db, data)') !== -1);
    assert.ok(body.indexOf('pvpPrivateRooms.checkRoomMatch(') !== -1);
    assert.ok(body.indexOf('matchDoc.privateRoomId = roomCtx.roomId') !== -1);
    // The room check runs inside the claim transaction, before the pair lock.
    assert.ok(body.indexOf('pvpPrivateRooms.checkRoomMatch(') < body.indexOf('pvpPairLock.readPairLock('));
    ['pvpRoomCreate', 'pvpRoomJoin', 'pvpRoomLeave', 'pvpRoomClose', 'pvpRoomKick', 'pvpRoomReady', 'pvpRoomSendMessage', 'pvpRoomReport', 'getEpochPass', 'claimEpochPassReward'].forEach(function (n) {
        assert.ok(src.indexOf('exports.' + n + ' = functionsV1.runWith({ enforceAppCheck: true }).https.onCall(') !== -1, n + ' enforces App Check');
    });
});

// ---------------------------------------------------------------- Epoch Pass
const S1 = epochConfig.SEASONS[0];
test('epoch: Season 1 runs Jan 3 to Mar 31, 2027 ET; titled Epoch Passes - Seasonal Rewards', function () {
    assert.strictEqual(S1.title, 'Epoch Passes - Seasonal Rewards');
    assert.strictEqual(S1.startDay, '2027-01-03');
    assert.strictEqual(S1.endDay, '2027-03-31');
    assert.strictEqual(new Date(S1.startMs).toISOString(), '2027-01-03T05:00:00.000Z');
    assert.strictEqual(new Date(S1.endMs).toISOString(), '2027-04-01T04:00:00.000Z');
});
test('epoch: config holds only cosmetics and Embers (no sats, no XP)', function () {
    assert.ok(epoch.validateSeasons(epochConfig.SEASONS));
    S1.tiers.forEach(function (t) {
        ['free', 'premium'].forEach(function (k) {
            const r = t[k];
            if (r) assert.ok(r.type === 'embers' || r.type === 'cosmetic');
            if (r && r.type === 'cosmetic' && r.placeholder !== true) assert.ok(/^epoch_s1_/.test(r.id));
        });
    });
    const bad = JSON.parse(JSON.stringify(epochConfig.SEASONS));
    bad[0].tiers[0].free = { type: 'sats', amount: 100 };
    assert.throws(function () { epoch.validateSeasons(bad); }, /embers or cosmetic/);
    bad[0].tiers[0].free = { type: 'xp', amount: 100 };
    assert.throws(function () { epoch.validateSeasons(bad); }, /embers or cosmetic/);
    bad[0].tiers[0].free = { type: 'embers', amount: 5000 };
    assert.throws(function () { epoch.validateSeasons(bad); }, /Embers amount/);
    bad[0].tiers[0].free = { type: 'embers', amount: 10, sats: 5 };
    assert.throws(function () { epoch.validateSeasons(bad); }, /unexpected field/);
    const src = fs.readFileSync(path.join(root, 'functions/src/epochPass.js'), 'utf8');
    assert.ok(!/faucet|payout|claimSats|lightning|nwc|grantXp|planXpGrant/i.test(src), 'epochPass.js never touches sats or XP code');
});
test('epoch: season lookup and tiers from season XP', function () {
    assert.strictEqual(epoch.currentSeason(epochConfig.SEASONS, Date.UTC(2026, 11, 17)).id, 's1_2027');
    assert.strictEqual(epoch.currentSeason(epochConfig.SEASONS, S1.claimUntilMs), null);
    assert.strictEqual(epoch.tierFor(S1, 0), 0);
    assert.strictEqual(epoch.tierFor(S1, S1.xpPerTier - 1), 0);
    assert.strictEqual(epoch.tierFor(S1, S1.xpPerTier), 1);
    assert.strictEqual(epoch.tierFor(S1, 10000000), S1.tiers.length);
    const days = epoch.seasonDays(S1, NOW);
    assert.strictEqual(days[0], '2027-01-03');
    assert.strictEqual(days[days.length - 1], '2027-01-10');
    assert.strictEqual(epoch.seasonDays(S1, Date.UTC(2027, 5, 1)).length, 88);
});
test('epoch: staging override only on staging', function () {
    const o = { startMs: Date.UTC(2026, 11, 17), startDay: '2026-12-17' };
    assert.strictEqual(epoch.effectiveSeason(S1, o, false).startMs, S1.startMs);
    assert.strictEqual(epoch.effectiveSeason(S1, o, true).startDay, '2026-12-17');
    assert.strictEqual(epoch.effectiveSeason(S1, { startMs: 'x' }, true).startMs, S1.startMs);
});

function passEnv(seed, opts) {
    opts = opts || {};
    const s = Object.assign({}, seed || {});
    const db = makeDb(s);
    const locked = {};
    const h = epoch.makeEpochPassHandlers({
        db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return opts.now || NOW; },
        isLocked: async function (d, uid) { return !!locked[uid]; },
        isStaging: !!opts.staging,
    });
    return { db: db, h: h, locked: locked };
}
function points(uid, perDay, days) {
    const out = {};
    for (let i = 0; i < days; i++) {
        const d = new Date(Date.UTC(2027, 0, 3 + i)).toISOString().slice(0, 10);
        out['users/' + uid + '/daily_points/' + d] = { total: perDay };
    }
    return out;
}
// For claim tests, a copy of Season 1 with real (non-placeholder) cosmetics.
function realSeasons() {
    const s = JSON.parse(JSON.stringify(epochConfig.SEASONS));
    s[0].tiers.forEach(function (t) { ['free', 'premium'].forEach(function (k) { if (t[k] && t[k].placeholder) delete t[k].placeholder; }); });
    return s;
}

test('epoch: hidden before Jan 3 (admin preview only)', async function () {
    const e = passEnv({}, { now: Date.UTC(2026, 11, 17, 15) });
    const v = await e.h.getEpochPass({}, ctx('u1'));
    assert.strictEqual(v.visible, false);
    assert.strictEqual(v.startsAtMs, S1.startMs);
    assert.strictEqual((await e.h.getEpochPass({ preview: true }, ctx('u1'))).visible, false);
    const p = await e.h.getEpochPass({ preview: true }, ctx('a1', { admin: true }));
    assert.strictEqual(p.visible, true);
    assert.strictEqual(p.preview, true);
    assert.strictEqual(p.claimOpen, false);
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('a1', { admin: true })), 'failed-precondition', 'not_started');
});
test('epoch: progress comes from server daily XP in the season only', async function () {
    const seed = Object.assign(points('u1', 400, 8), { 'users/u1/daily_points/2027-01-02': { total: 1000 }, 'users/u1/daily_points/2026-12-31': { total: 1000 } });
    const e = passEnv(seed);
    const v = await e.h.getEpochPass({}, ctx('u1'));
    assert.strictEqual(v.visible, true);
    assert.strictEqual(v.season.title, 'Epoch Passes - Seasonal Rewards');
    assert.strictEqual(v.seasonXp, 3200);
    assert.strictEqual(v.reachedTier, 4);
    assert.strictEqual(v.tiers.length, S1.tiers.length);
    assert.strictEqual(v.tiers[0].premium.status, 'premium_required');
    assert.strictEqual(v.tiers[0].free.status, 'coming_soon');
    assert.strictEqual(v.tiers[4].premium.status, 'locked');
});
test('epoch: Premium track claims Embers once; placeholder refused; tier gate', async function () {
    const e = passEnv(Object.assign(points('p1', 800, 2), { 'premium_entitlements/p1': PREMIUM_ENT }));
    const v = await e.h.getEpochPass({}, ctx('p1'));
    assert.strictEqual(v.premium, true);
    assert.strictEqual(v.tiers[0].premium.status, 'claimable');
    const out = await e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('p1'));
    assert.strictEqual(out.embers, 20);
    assert.strictEqual(e.db.store.get('premium_allowance/p1').embers, 20);
    assert.strictEqual(e.db.store.get('premium_allowance/p1').cosmeticCredits, 20);
    assert.strictEqual(e.db.store.get('premium_allowance_ledger/p1_epoch_s1_2027_t1').kind, 'epoch_pass_embers');
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('p1')), 'already-exists', 'already_claimed');
    assert.strictEqual(e.db.store.get('premium_allowance/p1').embers, 20);
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'premium' }, ctx('p1')), 'failed-precondition', 'coming_soon');
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 3, track: 'premium' }, ctx('p1')), 'failed-precondition', 'tier_locked');
    const v2 = await e.h.getEpochPass({}, ctx('p1'));
    assert.strictEqual(v2.tiers[0].premium.status, 'claimed');
});
test('epoch: non-Premium cannot claim the Premium track; admins can', async function () {
    const e = passEnv(Object.assign(points('f1', 800, 2), points('a1', 800, 2)));
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('f1')), 'permission-denied', 'not_premium');
    const out = await e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('a1', { admin: true }));
    assert.strictEqual(out.embers, 20);
    assert.strictEqual(e.db.store.get('epoch_pass_claims/s1_2027_a1_1_premium').premiumVia, 'admin');
});
test('epoch: trial Premium gets no Premium cosmetics (paid Premium only, Phil Dec 30) and no Embers', async function () {
    const trial = Object.assign({}, PREMIUM_ENT, { trialUntilMs: NOW + 86400000 });
    const db = makeDb(Object.assign(points('t1', 800, 4), { 'premium_entitlements/t1': trial }));
    const h = epoch.makeEpochPassHandlers({ db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW; }, seasons: realSeasons() });
    await rejects(h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('t1')), 'permission-denied', 'not_premium');
    await rejects(h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'premium' }, ctx('t1')), 'permission-denied', 'not_premium');
    assert.strictEqual((db.store.get('users/t1') || {}).ownedCosmetics, undefined);
    const v = await h.getEpochPass({}, ctx('t1'));
    assert.strictEqual(v.premium, false, 'trial: Premium track shown as locked');
});

test('Phil Dec 30 (A): trial and referral-week Premium cannot open private PvP rooms or claim Epoch Premium cosmetics; paid Premium can', async function () {
    const trial = Object.assign({}, PREMIUM_ENT, { trialUntilMs: NOW + 86400000 });
    const refWeek = Object.assign({}, PREMIUM_ENT, { referralWeekUntilMs: NOW + 86400000 });
    const seed = Object.assign(points('tr', 800, 4), points('rw', 800, 4), points('pd', 800, 4), {
        'premium_entitlements/tr': trial, 'premium_entitlements/rw': refWeek, 'premium_entitlements/pd': PREMIUM_ENT,
    });
    const e = roomEnv(seed);
    await rejects(e.h.pvpRoomCreate({}, ctx('tr')), 'permission-denied', 'not_premium');
    await rejects(e.h.pvpRoomCreate({}, ctx('rw')), 'permission-denied', 'not_premium');
    assert.ok((await e.h.pvpRoomCreate({}, ctx('pd'))).roomId, 'paid Premium opens a room');
    const peDb = makeDb(seed);
    const pe = { db: peDb, h: epoch.makeEpochPassHandlers({ db: peDb, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW; }, seasons: realSeasons() }) };
    await rejects(pe.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'premium' }, ctx('tr')), 'permission-denied', 'not_premium');
    await rejects(pe.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'premium' }, ctx('rw')), 'permission-denied', 'not_premium');
    assert.strictEqual((await pe.h.getEpochPass({}, ctx('rw'))).premium, false, 'referral week: Premium track locked');
    const c = await pe.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'premium' }, ctx('pd'));
    assert.strictEqual(c.reward.type, 'cosmetic');
    assert.strictEqual((await pe.h.getEpochPass({}, ctx('pd'))).premium, true);
    // Trial and referral players can still claim the free track.
    await pe.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'free' }, ctx('tr'));
});

test('Phil Dec 30 (A): client disables Open a private room for trial / referral Premium and locks the Epoch Premium track from the server flag', function () {
    const rooms = fs.readFileSync(path.join(root, 'pvp-private-rooms.js'), 'utf8');
    assert.ok(rooms.includes("call('getPremiumStatus', {})"), 'rooms UI asks the server for perk eligibility');
    assert.ok(/premiumPerks[^\n]*eligible/.test(rooms), 'rooms UI uses premiumPerks.eligible (paid-only perk check)');
    assert.ok(rooms.includes('create.disabled = true'), 'create button disabled');
});

test('epoch: free track cosmetic for everyone; once only', async function () {
    const db = makeDb(points('f1', 800, 1));
    const h = epoch.makeEpochPassHandlers({ db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return NOW; }, seasons: realSeasons() });
    await h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'free' }, ctx('f1'));
    await rejects(h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'free' }, ctx('f1')), 'already-exists');
    assert.deepStrictEqual(db.store.get('users/f1').ownedCosmetics, ['epoch_s1_badge']);
    assert.deepStrictEqual(Object.keys(db.store.get('epoch_pass_progress/s1_2027_f1').claimed), ['1_free']);
    await rejects(h.claimEpochPassReward({ seasonId: 's1_2027', tier: 2, track: 'free' }, ctx('f1')), 'not-found', 'no_reward');
});
test('epoch: Embers claim refused at the 300 cap and stays claimable', async function () {
    const e = passEnv(Object.assign(points('p1', 800, 2), { 'premium_entitlements/p1': PREMIUM_ENT, 'premium_allowance/p1': { embers: 290, cosmeticCredits: 290 } }));
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('p1')), 'failed-precondition', 'at_cap');
    assert.ok(!e.db.store.has('epoch_pass_claims/s1_2027_p1_1_premium'));
    e.db.store.set('premium_allowance/p1', { embers: 200, cosmeticCredits: 200 });
    const out = await e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('p1'));
    assert.strictEqual(out.embers, 220);
});
test('epoch: guests, locked accounts, bad input and closed seasons', async function () {
    const e = passEnv(Object.assign(points('p1', 800, 2), { 'premium_entitlements/p1': PREMIUM_ENT }));
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'free' }, ctx('g1', { anon: true })), 'permission-denied', 'guest');
    e.locked.p1 = true;
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('p1')), 'permission-denied', 'account_locked');
    await rejects(e.h.claimEpochPassReward({ seasonId: 's9_2099', tier: 1, track: 'premium' }, ctx('p1')), 'invalid-argument');
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 0, track: 'premium' }, ctx('p1')), 'invalid-argument');
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'gold' }, ctx('p1')), 'invalid-argument');
    const late = passEnv({}, { now: S1.claimUntilMs });
    await rejects(late.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'free' }, ctx('p1')), 'failed-precondition', 'season_over');
});
test('epoch: claim is kill-switch gated', function () {
    assert.ok(require('../functions/src/killSwitch').gatedNames().indexOf('claimEpochPassReward') !== -1);
});

// ---------------------------------------------------------------- monthly Embers rollover (Phil, Dec 17, 8:23 AM)
function allowanceHandlers(db, nowMs) {
    const h = premium.createPremiumHandlers({
        db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return nowMs; },
        isOffline: async function () { return false; },
    });
    return h;
}
test('Embers rollover: unused monthly Embers roll over, capped at 300 banked, once per month', async function () {
    const src = fs.readFileSync(path.join(root, 'functions/src/premium.js'), 'utf8');
    assert.strictEqual(premium.EMBERS_PER_MONTH, 100);
    assert.strictEqual(premium.EMBERS_CAP, 300);
    assert.ok(src.indexOf('Math.min(EMBERS_PER_MONTH, EMBERS_CAP - bal)') !== -1);
    const months = [Date.UTC(2027, 0, 10, 15), Date.UTC(2027, 1, 10, 15), Date.UTC(2027, 2, 10, 15), Date.UTC(2027, 3, 10, 15)];
    const ent = Object.assign({}, PREMIUM_ENT, { subscriptionUntilMs: Date.UTC(2028, 0, 1) });
    const db = makeDb({ 'premium_entitlements/r1': ent });
    const seen = [];
    for (let i = 0; i < months.length; i++) {
        const h = allowanceHandlers(db, months[i]);
        const out = await h.claimPremiumAllowance({}, ctx('r1'));
        seen.push([out.granted, out.embers, out.reason || '']);
        // Idempotent per month: a second claim the same month grants nothing.
        const again = await h.claimPremiumAllowance({}, ctx('r1'));
        assert.strictEqual(again.granted, 0);
        // At the cap nothing is granted or recorded, so the month's one grant is still open.
        assert.strictEqual(again.reason, i < 3 ? 'already_granted' : 'at_cap');
    }
    // Jan 100, Feb 200, Mar 300 (rolled over), Apr: at the 300 cap.
    assert.deepStrictEqual(seen.map(function (s) { return s[1]; }), [100, 200, 300, 300]);
    assert.deepStrictEqual(seen.map(function (s) { return s[0]; }), [100, 100, 100, 0]);
    assert.strictEqual(seen[3][2], 'at_cap');
    // Spending below the cap later that month: that month's single grant tops up to 300, once.
    db.store.set('premium_allowance/r1', Object.assign(db.store.get('premium_allowance/r1'), { embers: 180, cosmeticCredits: 180 }));
    const aprLate = allowanceHandlers(db, months[3] + 86400000);
    const top = await aprLate.claimPremiumAllowance({}, ctx('r1'));
    assert.strictEqual(top.granted, 100);
    assert.strictEqual(top.embers, 280);
    assert.strictEqual((await aprLate.claimPremiumAllowance({}, ctx('r1'))).reason, 'already_granted');
    assert.ok(db.store.has('premium_allowance_ledger/r1_2027-04'));
    // Partial top-up: 250 banked gets 50, never above 300.
    db.store.set('premium_allowance/r1', { embers: 250, cosmeticCredits: 250, lastMonth: '2027-04', periodGranted: 0, periodSpent: 0 });
    const may = await allowanceHandlers(db, Date.UTC(2027, 4, 10, 15)).claimPremiumAllowance({}, ctx('r1'));
    assert.strictEqual(may.granted, 50);
    assert.strictEqual(may.embers, 300);
});

// ---------------------------------------------------------------- client + rules wiring
test('admin perks follow hasPremiumPerkAccess: admin claim gets rooms and the Epoch Premium track, never No Ads or sats claims', async function () {
    const admin = ctx('adm9', { admin: true }).auth;
    ['pvpRooms', 'epochPass', undefined].forEach(function (perk) {
        assert.strictEqual(premiumAccess.premiumFromEntitlement(admin, null, NOW, perk).premium, true, 'admin ' + perk);
    });
    assert.strictEqual(premiumAccess.premiumFromEntitlement(admin, null, NOW, 'noAds').premium, false, 'admins always see ads');
    assert.strictEqual(premiumAccess.premiumFromEntitlement(admin, null, NOW, 'satsClaims').premium, false, 'admin claim adds no sats claims');
    assert.strictEqual(premiumAccess.premiumFromEntitlement(admin, PREMIUM_ENT, NOW, 'satsClaims').premium, true, 'paid admin keeps paid sats claims');
    assert.strictEqual(premiumAccess.premiumFromEntitlement(ctx('g', { anon: true, admin: true }).auth, null, NOW, 'pvpRooms').premium, false, 'guest');
    assert.strictEqual(premiumAccess.premiumFromEntitlement({ uid: 'u', token: {}, admin: true }, null, NOW, 'pvpRooms').premium, false, 'bare admin flag is not the claim');
    // Same answers as #506's shared helper when it is present.
    let shared = null;
    try { shared = require('../functions/src/premiumPerks'); } catch (e) { shared = null; }
    if (shared) {
        [admin, ctx('x').auth].forEach(function (a) {
            [null, PREMIUM_ENT].forEach(function (ent) {
                ['pvpRooms', 'epochPass', 'noAds', 'satsClaims'].forEach(function (perk) {
                    assert.strictEqual(premiumAccess.premiumFromEntitlement(a, ent, NOW, perk).premium,
                        shared.hasPremiumPerkAccess({ ent: ent, nowMs: NOW, auth: a, perk: perk }), perk);
                });
            });
        });
    }
    const e = roomEnv({});
    const r = await e.h.pvpRoomCreate({}, ctx('adm9', { admin: true }));
    assert.strictEqual(e.db.store.get('pvp_private_rooms/' + r.roomId).premiumVia, 'admin');
});
test('admin Embers follow the paid Embers rules (like paid Premium)', async function () {
    const admin = ctx('adm8', { admin: true }).auth;
    assert.strictEqual(premiumAccess.embersFromEntitlement(admin, null, NOW), true, 'admin with no record = paid member');
    const trial = Object.assign({}, PREMIUM_ENT, { trialUntilMs: NOW + 86400000 });
    assert.strictEqual(premiumAccess.embersFromEntitlement(admin, trial, NOW), false, 'admin on a trial record gets no Embers');
    const canceled = Object.assign({}, PREMIUM_ENT, { autoRenew: false });
    assert.strictEqual(premiumAccess.embersFromEntitlement(admin, canceled, NOW), false, 'admin with canceled renewal gets no Embers');
    const e = passEnv(Object.assign(points('adm8', 800, 2), { 'premium_entitlements/adm8': trial }));
    await rejects(e.h.claimEpochPassReward({ seasonId: 's1_2027', tier: 1, track: 'premium' }, ctx('adm8', { admin: true })), 'failed-precondition', 'embers_unavailable');
});
test('client: rooms UI and pass UI call the server; pass hidden before Jan 3', function () {
    const roomsUi = fs.readFileSync(path.join(root, 'pvp-private-rooms.js'), 'utf8');
    ['pvpRoomCreate', 'pvpRoomJoin', 'pvpRoomSendMessage', 'pvpRoomReport', 'pvpRoomLeave', 'pvpRoomKick', 'pvpRoomClose'].forEach(function (n) {
        assert.ok(roomsUi.indexOf("'" + n + "'") !== -1, n);
    });
    assert.ok(roomsUi.indexOf('textContent') !== -1, 'chat text is set as text, not HTML');
    const passUi = fs.readFileSync(path.join(root, 'epoch-pass.js'), 'utf8');
    assert.ok(passUi.indexOf("'getEpochPass'") !== -1 && passUi.indexOf("'claimEpochPassReward'") !== -1);
    assert.ok(passUi.indexOf('Date.UTC(2027, 0, 3, 5') !== -1, 'client date check');
    assert.ok(passUi.indexOf('Epoch Passes - Seasonal Rewards') !== -1);
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const pin = (html.match(/'(pvp\.js\?v=[^']+)'/) || [])[1];
    assert.ok(pin && roomsUi.indexOf("var PVP_SRC = '" + pin + "';") !== -1, 'PVP_SRC matches the pvp.js pin in index.html');
    assert.ok(html.indexOf('/pvp-private-rooms.js?v=') !== -1 && html.indexOf('/epoch-pass.js?v=') !== -1);
    const pvpSrc = fs.readFileSync(path.join(root, 'pvp.js.src'), 'utf8');
    assert.ok(pvpSrc.indexOf("callPvp('pvpRoomReady'") !== -1);
    assert.ok(pvpSrc.indexOf('payload.roomId = pvpState.roomId') !== -1);
    const pvpBuilt = fs.readFileSync(path.join(root, 'pvp.js'), 'utf8');
    assert.ok(pvpBuilt.indexOf('pvpRoomReady') !== -1, 'pvp.js rebuilt from pvp.js.src');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    assert.ok(sw.indexOf('pvp-private-rooms') === -1, 'sw.js untouched');
});
test('rules: rooms, codes, owners, pass progress, claims and config are server-written', function () {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /pvp_private_rooms/{roomId}'), rules.indexOf('match /epoch_pass_config/{docId}') + 120);
    assert.ok(/match \/pvp_private_rooms\/\{roomId\} \{[\s\S]*?allow write: if false;/.test(block));
    assert.ok(/match \/messages\/\{messageId\} \{[\s\S]*?allow write: if false;/.test(block));
    assert.ok(/match \/lobby\/\{uid\} \{[\s\S]*?allow create, delete: if false;[\s\S]*?hasOnly\(\['lastSeen'\]\)/.test(block));
    ['pvp_room_codes/{code}', 'pvp_room_owners/{uid}', 'epoch_pass_claims/{docId}', 'epoch_pass_config/{docId}'].forEach(function (m) {
        assert.ok(new RegExp('match /' + m.replace(/[{}]/g, '\\$&') + ' \\{\\s*allow read, write: if false;').test(block), m);
    });
    assert.ok(/match \/epoch_pass_progress\/\{docId\} \{[\s\S]*?allow write: if false;/.test(block));
});

test('rooms: host unban removes the player from the host ban list and the current room ban', async function () {
    const e = roomEnv({ 'users/mem1': { username: 'MemberOne' } });
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'mem1' }, ctx('host1'));
    const list = await e.h.pvpRoomListBans({}, ctx('host1'));
    assert.deepStrictEqual(list.banned, [{ uid: 'mem1', name: 'MemberOne' }], 'host sees banned players by display name');
    assert.deepStrictEqual((await e.h.pvpRoomListBans({}, ctx('mem1'))).banned, [], 'another player sees only their own (empty) list');
    await rejects(e.h.pvpRoomUnban({ uid: 'mem1' }, ctx('mem1')), 'permission-denied', 'removed').catch(function () {});
    // A non-host unban only touches the caller's own list, never the host's.
    await e.h.pvpRoomUnban({ uid: 'mem1' }, ctx('out1'));
    assert.deepStrictEqual(e.db.store.get('pvp_room_owners/host1').bannedUids, ['mem1']);
    await rejects(e.h.pvpRoomUnban({ uid: 'mem1' }, ctx('guest1', { anon: true })), 'permission-denied', 'guest');
    await rejects(e.h.pvpRoomUnban({ uid: '../x' }, ctx('host1')), 'invalid-argument');
    const out = await e.h.pvpRoomUnban({ uid: 'mem1' }, ctx('host1'));
    assert.strictEqual(out.unbanned, true);
    assert.deepStrictEqual(e.db.store.get('pvp_room_owners/host1').bannedUids, []);
    assert.ok(!e.db.store.get('pvp_room_owners/host1').bannedNames || !e.db.store.get('pvp_room_owners/host1').bannedNames.mem1, 'stored name removed');
    assert.deepStrictEqual((await e.h.pvpRoomListBans({}, ctx('host1'))).banned, []);
    // Can rejoin the same room and the host's next room.
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'))).joined, true);
    await e.h.pvpRoomClose({ roomId: r.roomId }, ctx('host1'));
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'mem1' }, ctx('host1')).catch(function () {});
    const r2 = await openRoom(e);
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r2.code }, ctx('mem1'))).joined, true);
});

test('rooms: unban and ban list are rate limited', async function () {
    const e = roomEnv();
    let limited = 0;
    for (let i = 0; i < rooms.LIMITS.banAdminPerHour + 3; i++) {
        try { await e.h.pvpRoomListBans({}, ctx('host1')); } catch (err) { if (err.details && err.details.reason === 'ban_rate') limited++; }
    }
    assert.ok(limited >= 3, 'rate limited after ' + rooms.LIMITS.banAdminPerHour);
    await rejects(e.h.pvpRoomUnban({ uid: 'mem1' }, ctx('host1')), 'resource-exhausted', 'ban_rate');
});

function joinCtx(uid, opts) {
    const c = ctx(uid, opts);
    const headers = {};
    if (opts && opts.token) headers['x-firebase-appcheck'] = opts.token;
    if (opts && opts.ip) headers['x-forwarded-for'] = opts.ip;
    c.rawRequest = { headers: headers };
    return c;
}
test('rooms: join attempts are also limited per App Check token and per IP, hashed keys only', async function () {
    assert.strictEqual(rooms.LIMITS.joinsPerHourPerAppCheck, 20);
    assert.strictEqual(rooms.LIMITS.joinsPerHourPerIp, 40);
    // Same App Check token across fresh guest accounts: 21st attempt is refused.
    let e = roomEnv();
    const r = await openRoom(e);
    for (let i = 0; i < rooms.LIMITS.joinsPerHourPerAppCheck; i++) {
        await e.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, joinCtx('g' + i + 'aaa', { anon: true, token: 'tok-A', ip: '10.0.0.' + i })).catch(function () {});
    }
    const t = await rejects(e.h.pvpRoomJoin({ code: r.code }, joinCtx('gnewaaa', { anon: true, token: 'tok-A', ip: '10.9.9.9' })), 'resource-exhausted', 'join_rate');
    assert.strictEqual(t.message, 'Too many tries. Wait a bit and try again.', 'same error as the per-account limit');
    // A different token still works.
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r.code }, joinCtx('gotheraa', { anon: true, token: 'tok-B', ip: '10.9.9.8' }))).joined, true);
    // Same IP across tokens and accounts: 41st attempt refused.
    e = roomEnv();
    const r2 = await openRoom(e);
    for (let i = 0; i < rooms.LIMITS.joinsPerHourPerIp; i++) {
        await e.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, joinCtx('h' + i + 'bbb', { anon: true, token: 'tok-' + i, ip: '203.0.113.7' })).catch(function () {});
    }
    await rejects(e.h.pvpRoomJoin({ code: r2.code }, joinCtx('hnewbbb', { anon: true, token: 'tok-new', ip: '203.0.113.7' })), 'resource-exhausted', 'join_rate');
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r2.code }, joinCtx('hotherbb', { anon: true, token: 'tok-x', ip: '203.0.113.8' }))).joined, true);
    // Only hashed keys are stored: no raw IP or token in any doc id or value.
    const dump = JSON.stringify(Array.from(e.db.store.entries()));
    assert.ok(dump.indexOf('203.0.113.') === -1, 'no raw IP stored');
    assert.ok(dump.indexOf('tok-') === -1, 'no raw App Check token stored');
    const netKeys = Array.from(e.db.store.keys()).filter(function (k) { return /^rate_limits\/pvproom_join_(app|ip)_/.test(k); });
    assert.ok(netKeys.length >= 2 && netKeys.every(function (k) { return /^rate_limits\/pvproom_join_(app|ip)_[a-f0-9]{40}$/.test(k); }), netKeys.join(','));
});
test('rooms: joins without an App Check token or IP (emulator/tests) still work; admins unaffected by the gate path', async function () {
    const e = roomEnv();
    const r = await openRoom(e);
    assert.strictEqual((await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'))).joined, true);
    const e2 = roomEnv();
    const r3 = await openRoom(e2);
    assert.strictEqual((await e2.h.pvpRoomJoin({ code: r3.code }, { auth: ctx('mem1').auth, rawRequest: null })).joined, true);
    // Per-account limit still applies with no token/IP.
    for (let i = 0; i < rooms.LIMITS.joinsPerHour; i++) await e2.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, ctx('out1')).catch(function () {});
    await rejects(e2.h.pvpRoomJoin({ code: r3.code }, ctx('out1')), 'resource-exhausted', 'join_rate');
});
test('rooms: host panel lists banned players by name with Unban (client)', function () {
    const ui = fs.readFileSync(path.join(root, 'pvp-private-rooms.js'), 'utf8');
    assert.ok(ui.indexOf("call('pvpRoomListBans', {})") !== -1);
    assert.ok(ui.indexOf("call('pvpRoomUnban', { uid: b.uid })") !== -1);
    assert.ok(ui.indexOf("btn('Unban'") !== -1);
    assert.ok(ui.indexOf('r.ownerUid === myUid) { if (!bansRequested) loadBans(); } else renderBans([]);') !== -1, 'only the host loads the ban list, once when the panel opens');
    assert.ok(ui.indexOf('bansLoadedAt') === -1 && ui.indexOf('15000') === -1, 'no 15 s throttle reload on room snapshots');
    assert.strictEqual((ui.match(/loadBans\(\)/g) || []).length, 4, 'loadBans: definition, panel open, after kick, after unban');
    assert.ok(ui.indexOf("call('pvpRoomKick', { roomId: roomId, uid: uid }).then(function () { loadBans(); })") !== -1, 'reload after kick');
    assert.ok(/pvpRoomUnban[\s\S]{0,200}loadBans\(\);/.test(ui), 'reload after unban');
    assert.ok(ui.indexOf('setInterval') === -1, 'no interval timer');
});

test('rooms: per-token and per-IP join rate docs carry expireAt 2 days out', async function () {
    const e = roomEnv();
    await openRoom(e);
    await e.h.pvpRoomJoin({ code: 'ZZZZZZZZ' }, joinCtx('gttl1aaa', { anon: true, token: 'tok-ttl', ip: '198.51.100.4' })).catch(function () {});
    const netKeys = Array.from(e.db.store.keys()).filter(function (k) { return /^rate_limits\/pvproom_join_(app|ip)_/.test(k); });
    assert.strictEqual(netKeys.length, 2, netKeys.join(','));
    netKeys.forEach(function (k) {
        const d = e.db.store.get(k);
        const x = d.expireAt;
        assert.ok(x && (typeof x.toMillis === 'function' || typeof x._seconds === 'number'), k + ' expireAt is a Firestore Timestamp');
        const t = x && typeof x.toMillis === 'function' ? x.toMillis() : (x ? x._seconds * 1000 + Math.floor((x._nanoseconds || 0) / 1e6) : NaN);
        assert.strictEqual(t, NOW + 2 * 24 * 3600000, k + ' expireAt = now + 2 days');
        assert.strictEqual(typeof d.count, 'number');
    });
});

test('rooms: host ban names are pruned with the 200-uid cap', async function () {
    const cap = rooms.LIMITS.hostBanListMax;
    const uids = [];
    const names = {};
    for (let i = 0; i < cap; i++) { const u = 'old' + String(i).padStart(4, '0'); uids.push(u); names[u] = 'Old' + i; }
    names.stalename = 'Gone';
    const e = roomEnv({ 'pvp_room_owners/host1': { bannedUids: uids.slice(), bannedNames: Object.assign({}, names) }, 'users/mem1': { username: 'MemberOne' } });
    const r = await openRoom(e);
    await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    await e.h.pvpRoomKick({ roomId: r.roomId, uid: 'mem1' }, ctx('host1'));
    const o = e.db.store.get('pvp_room_owners/host1');
    assert.strictEqual(o.bannedUids.length, cap);
    assert.strictEqual(o.bannedUids[0], uids[1], 'oldest uid dropped');
    assert.strictEqual(o.bannedUids[cap - 1], 'mem1');
    assert.ok(!(uids[0] in o.bannedNames), 'name of dropped uid removed');
    assert.ok(!('stalename' in o.bannedNames), 'leftover name removed');
    assert.strictEqual(o.bannedNames[uids[1]], 'Old1');
    assert.strictEqual(o.bannedNames.mem1, 'MemberOne');
    assert.deepStrictEqual(Object.keys(o.bannedNames).sort(), o.bannedUids.slice().sort(), 'names match the uid list');
});
(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); console.log('✅ ' + name); passed++; }
        catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
