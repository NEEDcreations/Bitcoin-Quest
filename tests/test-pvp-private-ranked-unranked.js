#!/usr/bin/env node
// Private PvP rooms: Ranked vs Unranked (Phil, Dec 20, 2026).
// Ranked = counts on the PvP leaderboard. Unranked = casual, not on the leaderboard.
// Run: NODE_PATH=<functions node_modules> node tests/test-pvp-private-ranked-unranked.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const root = path.join(__dirname, '..');
const rooms = require('../functions/src/pvpPrivateRooms');

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
const read = function (f) { return fs.readFileSync(path.join(root, f), 'utf8'); };

// ---------------------------------------------------------------- fake Firestore (same shape as test-premium-perks.js)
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
        return { id: p.split('/').pop(), exists: has, ref: docRef(p), data: function () { return has ? clone(store.get(p)) : undefined; } };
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
    function colRef(p) {
        return { path: p, doc: function (id) { return docRef(p + '/' + (id || ('auto' + String(++autoId).padStart(8, '0') + 'x'))); } };
    }
    return {
        store: store,
        collection: function (n) { return colRef(n); },
        runTransaction: async function (fn) {
            const writes = [];
            let wrote = false;
            const tx = {
                get: async function (r) { if (wrote) throw new Error('read after write in transaction'); return snap(r.path); },
                set: function (r, d, o) { wrote = true; writes.push(function () { writeSet(r.path, d, o); }); },
                update: function (r, d) { wrote = true; writes.push(function () { writeUpdate(r.path, d); }); },
                create: function (r, d) { wrote = true; writes.push(function () { writeCreate(r.path, d); }); },
                delete: function (r) { wrote = true; writes.push(function () { store.delete(r.path); }); },
            };
            const out = await fn(tx);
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

const NOW = Date.UTC(2027, 0, 10, 15, 0, 0);
const PREMIUM_ENT = { subscriptionUntilMs: NOW + 30 * 86400000, subscriptionPlan: 'monthly', autoRenew: true, stripeSubscriptionId: 'sub_x' };
function roomEnv() {
    const clock = { t: NOW };
    const db = makeDb({
        'users/host1': { username: 'HostOne' },
        'users/mem1': { username: 'MemberOne' },
        'users/mem2': { username: 'MemberTwo' },
        'premium_entitlements/host1': PREMIUM_ENT,
    });
    const h = rooms.makePvpRoomHandlers({
        db: db, admin: fakeAdmin, HttpsError: HttpsError, now: function () { return clock.t; },
        moderateText: function () { return { clean: true, reason: '' }; },
    });
    return { db: db, h: h, clock: clock, room: function (id) { return db.store.get('pvp_private_rooms/' + id); } };
}
async function roomWithMembers(e, createData) {
    const r = await e.h.pvpRoomCreate(createData || {}, ctx('host1'));
    await e.h.pvpRoomJoin({ code: r.code, name: 'MemberOne' }, ctx('mem1'));
    await e.h.pvpRoomJoin({ code: r.code, name: 'MemberTwo' }, ctx('mem2'));
    return r;
}

// ---------------------------------------------------------------- pure
test('pure: only an explicit ranked choice is ranked (missing / invalid fail closed to unranked)', function () {
    assert.strictEqual(rooms.parseRankedChoice({ ranked: true }), true);
    assert.strictEqual(rooms.parseRankedChoice({ matchMode: 'ranked' }), true);
    [undefined, null, {}, { ranked: false }, { ranked: 'true' }, { ranked: 1 }, { ranked: 'yes' },
        { matchMode: 'RANKED' }, { matchMode: 'unranked' }, { matchMode: 1 }, 'ranked'].forEach(function (d) {
        assert.strictEqual(rooms.parseRankedChoice(d), false, JSON.stringify(d));
    });
    assert.strictEqual(rooms.roomRanked({ ranked: true }), true);
    [null, {}, { ranked: 'true' }, { ranked: 1 }, { ranked: false }].forEach(function (r) { assert.strictEqual(rooms.roomRanked(r), false); });
});

test('pure: a private match counts on the leaderboard only with privateRanked === true; public matches unchanged', function () {
    assert.strictEqual(rooms.matchCountsOnLeaderboard({}), true);
    assert.strictEqual(rooms.matchCountsOnLeaderboard(null), true);
    assert.strictEqual(rooms.matchCountsOnLeaderboard({ privateRoomId: 'r1', privateRanked: true }), true);
    assert.strictEqual(rooms.matchCountsOnLeaderboard({ privateRoomId: 'r1', privateRanked: false }), false);
    assert.strictEqual(rooms.matchCountsOnLeaderboard({ privateRoomId: 'r1' }), false, 'missing stamp fails closed');
    assert.strictEqual(rooms.matchCountsOnLeaderboard({ privateRoomId: 'r1', privateRanked: 'true' }), false);
});

test('pure: ranked room match needs both players fresh agreement to the current mode', function () {
    const base = { ranked: true, modeVersion: 2 };
    const ok = { agreed: true, ranked: true, version: 2, atMs: NOW - 1000 };
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: { a: ok, b: ok } }), 'a', 'b', NOW).ranked, true);
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: { a: ok } }), 'a', 'b', NOW).ranked, false, 'one missing');
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: {} }), 'a', 'b', NOW).ranked, false, 'none');
    const stale = Object.assign({}, ok, { version: 1 });
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: { a: ok, b: stale } }), 'a', 'b', NOW).ranked, false, 'old mode version');
    const old = Object.assign({}, ok, { atMs: NOW - rooms.RANKED_AGREE_MS - 1 });
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: { a: ok, b: old } }), 'a', 'b', NOW).ranked, false, 'expired');
    const declined = Object.assign({}, ok, { agreed: false });
    assert.strictEqual(rooms.planRoomMatchMode(Object.assign({}, base, { modeChoices: { a: ok, b: declined } }), 'a', 'b', NOW).ranked, false, 'declined');
    assert.strictEqual(rooms.planRoomMatchMode({ ranked: false, modeChoices: { a: ok, b: ok } }, 'a', 'b', NOW).ranked, false, 'unranked room');
    assert.strictEqual(rooms.planRoomMatchMode(null, 'a', 'b', NOW).ranked, false);
});

// ---------------------------------------------------------------- handlers
test('create: ranked: true opens a ranked room; false / missing / invalid open unranked', async function () {
    for (const [data, want] of [[{ ranked: true }, true], [{ matchMode: 'ranked' }, true], [{ ranked: false }, false],
        [{}, false], [undefined, false], [{ ranked: 'true' }, false], [{ matchMode: 'nope' }, false]]) {
        const e = roomEnv();
        const r = await e.h.pvpRoomCreate(data, ctx('host1'));
        const room = e.room(r.roomId);
        assert.strictEqual(room.ranked, want, JSON.stringify(data));
        assert.strictEqual(r.ranked, want, 'view ' + JSON.stringify(data));
        assert.strictEqual(room.modeVersion, 0);
        assert.deepStrictEqual(room.modeChoices, {});
    }
});

test('join: the join reply tells the opponent the room mode', async function () {
    const e = roomEnv();
    const r = await e.h.pvpRoomCreate({ ranked: true }, ctx('host1'));
    const j = await e.h.pvpRoomJoin({ code: r.code }, ctx('mem1'));
    assert.strictEqual(j.ranked, true);
    const e2 = roomEnv();
    const r2 = await e2.h.pvpRoomCreate({}, ctx('host1'));
    assert.strictEqual((await e2.h.pvpRoomJoin({ code: r2.code }, ctx('mem1'))).ranked, false);
});

test('setMode: only the host can switch; a change bumps the version and clears agreements', async function () {
    const e = roomEnv();
    const r = await roomWithMembers(e, {});
    await rejects(e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('mem1')), 'permission-denied', 'not_host');
    await rejects(e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('out1')), 'permission-denied', 'not_member');
    await rejects(e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: 'yes' }, ctx('host1')), 'invalid-argument', 'bad_mode');
    await rejects(e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('host1', { anon: true })), 'permission-denied');
    const s = await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('host1'));
    assert.deepStrictEqual([s.ranked, s.modeVersion, s.changed], [true, 1, true]);
    assert.strictEqual(e.room(r.roomId).ranked, true);
    await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true, ranked: true, modeVersion: 1 }, ctx('mem1'));
    assert.ok(e.room(r.roomId).modeChoices.mem1);
    const s2 = await e.h.pvpRoomSetMode({ roomId: r.roomId, matchMode: 'unranked' }, ctx('host1'));
    assert.deepStrictEqual([s2.ranked, s2.modeVersion], [false, 2]);
    assert.deepStrictEqual(e.room(r.roomId).modeChoices, {}, 'agreements cleared on mode change');
    const same = await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: false }, ctx('host1'));
    assert.strictEqual(same.changed, false);
    assert.strictEqual(e.room(r.roomId).modeVersion, 2);
});

test('agree: members agree to the mode they saw; a stale screen is refused', async function () {
    const e = roomEnv();
    const r = await roomWithMembers(e, { ranked: true });
    await rejects(e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true }, ctx('out1')), 'permission-denied', 'not_member');
    const a = await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true, ranked: true, modeVersion: 0 }, ctx('mem1'));
    assert.deepStrictEqual([a.agreed, a.ranked], [true, true]);
    const c = e.room(r.roomId).modeChoices.mem1;
    assert.deepStrictEqual([c.agreed, c.ranked, c.version, c.atMs], [true, true, 0, NOW]);
    await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: false }, ctx('host1'));
    await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('host1'));
    await rejects(e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true, ranked: true, modeVersion: 0 }, ctx('mem1')), 'failed-precondition', 'mode_changed');
    await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: false }, ctx('host1'));
    await rejects(e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true, ranked: true }, ctx('mem1')), 'failed-precondition', 'mode_changed');
});

test('match mode: server decides from the room at create; agreements expire', async function () {
    const e = roomEnv();
    const r = await roomWithMembers(e, { ranked: true });
    let room = e.room(r.roomId);
    assert.strictEqual(rooms.planRoomMatchMode(room, 'host1', 'mem1', NOW).ranked, false, 'nobody agreed');
    await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true }, ctx('host1'));
    await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true }, ctx('mem1'));
    room = e.room(r.roomId);
    assert.strictEqual(rooms.planRoomMatchMode(room, 'host1', 'mem1', NOW).ranked, true);
    assert.strictEqual(rooms.planRoomMatchMode(room, 'host1', 'mem2', NOW).ranked, false, 'mem2 never agreed');
    assert.strictEqual(rooms.planRoomMatchMode(room, 'host1', 'mem1', NOW + rooms.RANKED_AGREE_MS + 1).ranked, false, 'expired');
});

test('lock: the match stamp is written once at create and clients cannot change it', function () {
    const idx = read('functions/index.js');
    const body = idx.slice(idx.indexOf('exports.pvpCreateMatch ='), idx.indexOf('// ── Scholar Exam'));
    assert.ok(body.indexOf('roomRankedNow = pvpPrivateRooms.planRoomMatchMode(roomNow, p1Uid, callerUid, createNow).ranked === true;') !== -1);
    assert.ok(body.indexOf('matchDoc.privateRanked = roomRankedNow; keyDoc.privateRanked = roomRankedNow;') !== -1);
    assert.ok(body.indexOf('let roomRankedNow = false;') !== -1, 'defaults to unranked');
    assert.ok(body.indexOf('pvpPrivateRooms.checkRoomMatch(') < body.indexOf('planRoomMatchMode('));
    const rules = read('firestore.rules');
    const m = rules.slice(rules.indexOf('match /pvp_matches/{matchId}'), rules.indexOf('match /pvp_matches/{matchId}') + 3000);
    const allowed = m.slice(m.indexOf('.hasOnly(['), m.indexOf('])', m.indexOf('.hasOnly([')));
    assert.ok(allowed.indexOf('privateRanked') === -1 && allowed.indexOf('privateRoomId') === -1, 'clients cannot write the stamp');
    assert.ok(/match \/pvp_private_rooms\/\{roomId\} \{[\s\S]*?allow write: if false;/.test(rules), 'clients cannot write rooms (mode, choices)');
    assert.strictEqual((idx.match(/privateRanked =/g) || []).length, 2);
    assert.ok(idx.indexOf('exports.pvpRoomSetMode = functionsV1.runWith({ enforceAppCheck: true }).https.onCall(') !== -1);
    assert.ok(idx.indexOf('exports.pvpRoomAgreeMode = functionsV1.runWith({ enforceAppCheck: true }).https.onCall(') !== -1);
});

test('lock: a host mode change after the match started does not change the started match', async function () {
    const e = roomEnv();
    const r = await roomWithMembers(e, { ranked: true });
    await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true }, ctx('host1'));
    await e.h.pvpRoomAgreeMode({ roomId: r.roomId, agree: true }, ctx('mem1'));
    const key = { privateRoomId: r.roomId, privateRanked: rooms.planRoomMatchMode(e.room(r.roomId), 'host1', 'mem1', NOW).ranked === true };
    assert.strictEqual(key.privateRanked, true);
    await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: false }, ctx('host1'));
    assert.strictEqual(rooms.matchCountsOnLeaderboard(key), true, 'started ranked match stays ranked');
    const key2 = { privateRoomId: r.roomId, privateRanked: rooms.planRoomMatchMode(e.room(r.roomId), 'host1', 'mem1', NOW).ranked === true };
    assert.strictEqual(key2.privateRanked, false);
    await e.h.pvpRoomSetMode({ roomId: r.roomId, ranked: true }, ctx('host1'));
    assert.strictEqual(rooms.matchCountsOnLeaderboard(key2), false, 'started unranked match stays unranked');
});

test('settle: ranked updates W/L + streaks; unranked is excluded; no private match gets badges or rewards (wiring)', function () {
    const idx = read('functions/index.js');
    const settle = idx.slice(idx.indexOf('async function settlePvpMatch'), idx.indexOf('const { createLobbyPush }'));
    const skip = settle.slice(settle.indexOf('const skipAnonStats'), settle.indexOf('if (!skipAnonStats)'));
    assert.ok(skip.indexOf('!pvpPrivateRooms.matchCountsOnLeaderboard(keyData)') !== -1, 'unranked private skips pvpWins/pvpLosses/streaks');
    assert.ok(settle.indexOf('upd.pvpWins') > settle.indexOf('if (!skipAnonStats)'));
    assert.ok(settle.indexOf('planStreakUpdate') > settle.indexOf('if (!skipAnonStats)'));
    assert.ok(settle.indexOf('const privateNoRewards = pvpPrivateRooms.givesNoRewards(keyData);') !== -1, 'rewards decided from the server key');
    assert.ok(settle.indexOf('base: (pvpBlocked || privateNoRewards) ? 0 : p.points,') !== -1, 'no XP in private rooms');
    assert.ok(settle.indexOf("const ticket = privateNoRewards ? { tickets: 0, reason: 'private_room' } : pvpFlow.planWinTicket(") !== -1, 'no win ticket in private rooms');
    const fin = idx.slice(idx.indexOf('exports.onPvpMatchFinished'), idx.indexOf('exports.onUserDocCreated'));
    assert.ok(fin.indexOf('const privateNoRewards = pvpPrivateRooms.givesNoRewards(stampKey);') !== -1);
    assert.ok(fin.indexOf('const skipUids = privateNoRewards ? sideUids : badgePlan.skipUids;') !== -1, 'pvpPlayed not bumped');
    assert.ok(fin.indexOf("for (let ri = 0; !privateNoRewards && ri < rewardUids.length; ri++) {") !== -1, 'no PvP badge grants');
    assert.ok(settle.indexOf("db.collection('pvp_answer_keys').doc(matchId).get()") !== -1);
});

test('client: source and built pvp.js carry the post-match Ranked/Unranked note; no pins bumped', function () {
    const src = read('pvp.js.src');
    assert.ok(src.indexOf('function pvpRoomModeNote(matchData)') !== -1);
    assert.ok(src.indexOf('var ranked = matchData.privateRanked === true;') !== -1);
    assert.strictEqual((src.match(/pvpRoomModeNote\(matchData\) \+/g) || []).length, 2, 'result + forfeit screens');
    assert.ok(read('pvp.js').indexOf('pvpRoomModeResult') !== -1, 'pvp.js rebuilt');
    const roomsUi = read('pvp-private-rooms.js');
    ['modeChoice(false)', "call('pvpRoomCreate', { ranked: mode.get() === true })", 'modeBadge(r)', 'bqRoomAgreeBtn', "call('pvpRoomSetMode'", "call('pvpRoomAgreeMode'"].forEach(function (s) {
        assert.ok(roomsUi.indexOf(s) !== -1, s);
    });
    assert.strictEqual(read('index.html'), read('404.html'));
    assert.ok(read('index.html').indexOf('pvp.js?v=20261230_v2902') !== -1, 'pvp.js pin unchanged');
    assert.ok(read('index.html').indexOf('/pvp-private-rooms.js?v=20261230_v2906') !== -1, 'rooms pin unchanged');
});

test('copy: results, forfeits and rooms promise no XP or badges in private rooms; pair-cap note', function () {
    const src = read('pvp.js.src');
    assert.ok(src.indexOf("if (matchData.privateRoomId) line.textContent = 'Private room battle: no XP, badges or other rewards';") !== -1, 'reward line');
    assert.ok(src.indexOf('Private room battle: no XP, badges or other rewards.</div>') !== -1, 'guest note replaced in private rooms');
    assert.ok(src.indexOf('pvpState.matchPrivateRoom = !!data.privateRoomId;') !== -1);
    assert.ok(src.indexOf("if (pvpState.matchPrivateRoom === true) return;") !== -1, 'no badge toast after a private match');
    assert.ok(src.indexOf("data-reason=\"pair-cap\"") !== -1);
    assert.ok(src.indexOf('not counted: you two already played 3 ranked matches today') !== -1, 'players told why');
    const built = read('pvp.js');
    ['pvpPrivateRewardNote', 'privatePairCapped', 'already played 3 ranked matches today'].forEach(function (s) { assert.ok(built.indexOf(s) !== -1, 'built pvp.js: ' + s); });
    const ui = read('pvp-private-rooms.js');
    assert.ok(ui.indexOf('id = \'bqRoomNoRewardNote\'') !== -1, 'room note');
    assert.ok((ui.match(/give no XP, badges or other rewards/g) || []).length >= 2, 'create screen and room');
    const srv = read('functions/src/pvpPrivateRooms.js');
    assert.ok(srv.indexOf('rewards) is the normal PvP path') === -1, 'old rewards comment corrected');
    assert.ok(srv.indexOf('gives no XP, no OrangeTix, no PvP badges') !== -1);
});

// ---------------------------------------------------------------- browser UI
function loadPuppeteer() {
    try { return require('puppeteer-core'); } catch (e) {}
    for (const p of ['/mnt/bot/box/perf-tools/node_modules/puppeteer-core', '/mnt/bot/box/.local/lib/node_modules/lighthouse/node_modules/puppeteer-core']) {
        if (fs.existsSync(p)) return require(p);
    }
    return null;
}
const MIME = { '.html': 'text/html', '.js': 'application/javascript' };
function serve() {
    const srv = http.createServer(function (req, res) {
        const f = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'index.html');
        if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
        res.end(fs.readFileSync(f));
    });
    return new Promise(function (resolve) { srv.listen(0, '127.0.0.1', function () { resolve(srv); }); });
}
// Fake Firebase in the page: records callable calls, serves a room doc snapshot.
const STUB = "window.__calls = [];\nwindow.__room = null; window.__roomCb = null; window.__uid = 'host1';\nwindow.firebase = {\n  auth: function () { return { currentUser: { uid: window.__uid, isAnonymous: false }, signInAnonymously: function () { return Promise.resolve({ user: {} }); } }; },\n  functions: function () { return { httpsCallable: function (name) { return function (data) {\n    window.__calls.push({ name: name, data: data });\n    if (name === 'pvpRoomCreate') { window.__room = { code: 'ABCDEFGH', ownerUid: 'host1', ownerName: 'HostOne', status: 'open', expiresAtMs: Date.now() + 3600000, maxMembers: 8, memberUids: ['host1', 'mem1'], members: { host1: { name: 'HostOne' }, mem1: { name: 'MemberOne' } }, ranked: data.ranked === true, modeVersion: 0, modeChoices: {} }; return Promise.resolve({ data: { roomId: 'room12345678' } }); }\n    return Promise.resolve({ data: {} });\n  }; } }; },\n  firestore: function () { return { collection: function () { return { doc: function () {\n    var roomDoc = {\n      onSnapshot: function (cb) { window.__roomCb = cb; setTimeout(function () { cb({ exists: true, data: function () { return window.__room; } }); }, 0); return function () {}; },\n      collection: function () { return { orderBy: function () { return { limit: function () { return { onSnapshot: function (cb) { cb({ docs: [] }); return function () {}; } }; } }; } }; }\n    };\n    return roomDoc;\n  } }; } }; }\n};\nwindow.__push = function (patch) { Object.assign(window.__room, patch); window.__roomCb({ exists: true, data: function () { return window.__room; } }); };";

test('browser: host picks Ranked/Unranked (default Unranked), room shows the badge, opponent sees it and can agree, results show the mode', async function () {
    const puppeteer = loadPuppeteer();
    assert.ok(puppeteer, 'puppeteer-core available');
    const srv = await serve();
    const port = srv.address().port;
    const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 390, height: 844 });
        const errors = [];
        page.on('pageerror', function (e) { errors.push(String(e)); });
        await page.setContent('<!doctype html><html><body><script>' + STUB + '<\/script><script src="http://127.0.0.1:' + port + '/pvp-private-rooms.js"><\/script></body></html>');
        await page.waitForFunction('typeof window.bqOpenPvpRooms === "function"');
        await page.evaluate('bqOpenPvpRooms()');
        await page.waitForSelector('[role=radiogroup] button');
        const checked = await page.$$eval('[role=radiogroup] button', function (bs) { return bs.map(function (b) { return b.getAttribute('data-mode') + ':' + b.getAttribute('aria-checked'); }); });
        assert.deepStrictEqual(checked, ['unranked:true', 'ranked:false']);
        const labels = await page.$eval('[role=radiogroup]', function (n) { return n.textContent; });
        assert.ok(labels.indexOf('Counts on the PvP leaderboard') !== -1 && labels.indexOf('not on the leaderboard') !== -1);
        await page.click('[role=radiogroup] button[data-mode=ranked]');
        await page.evaluate(function () { Array.from(document.querySelectorAll('button')).find(function (b) { return b.textContent === 'Open a private room'; }).click(); });
        await page.waitForSelector('.bqRoomModeBadge');
        let calls = await page.evaluate('window.__calls');
        assert.deepStrictEqual(calls.find(function (c) { return c.name === 'pvpRoomCreate'; }), { name: 'pvpRoomCreate', data: { ranked: true } });
        assert.strictEqual(await page.$eval('.bqRoomModeBadge', function (n) { return n.getAttribute('data-mode'); }), 'ranked');
        assert.ok(await page.$('.bqRoomModeSwitch'), 'host sees the switch');
        assert.ok(await page.$('.bqRoomAgreeBtn'), 'ranked room asks the player to agree');
        await page.click('.bqRoomAgreeBtn');
        calls = await page.evaluate('window.__calls');
        const ag = calls.find(function (c) { return c.name === 'pvpRoomAgreeMode'; });
        assert.deepStrictEqual(ag.data, { roomId: 'room12345678', agree: true, ranked: true, modeVersion: 0 });
        await page.evaluate('__push({ ranked: false, modeVersion: 1, modeChoices: {} })');
        await page.waitForSelector('.bqRoomModeBadge[data-mode=unranked]');
        assert.strictEqual(await page.$eval('#bqRoomAgreeBox', function (n) { return n.style.display; }), 'none');
        await page.evaluate('__uid = "mem1"; __push({ ranked: true, modeVersion: 2 })');
        await page.waitForSelector('.bqRoomModeBadge[data-mode=ranked]');
        assert.ok(!(await page.$('.bqRoomModeSwitch')), 'opponent cannot switch the mode');
        assert.ok(await page.$('.bqRoomAgreeBtn'), 'opponent can agree to ranked');
        const badgeText = await page.$eval('.bqRoomModeBadge', function (n) { return n.textContent; });
        assert.ok(badgeText.indexOf('RANKED') !== -1);

        await page.evaluate('document.getElementById("bqPvpRoomsOverlay").remove(); bqOpenPvpRooms()');
        await page.waitForSelector('[role=radiogroup] button');
        await page.evaluate(function () { Array.from(document.querySelectorAll('button')).find(function (b) { return b.textContent === 'Open a private room'; }).click(); });
        await page.waitForSelector('.bqRoomModeBadge');
        calls = await page.evaluate('window.__calls');
        const creates = calls.filter(function (c) { return c.name === 'pvpRoomCreate'; });
        assert.deepStrictEqual(creates[1].data, { ranked: false });
        assert.strictEqual(await page.$eval('.bqRoomModeBadge', function (n) { return n.getAttribute('data-mode'); }), 'unranked');

        const src = read('pvp.js.src');
        const fnSrc = src.slice(src.indexOf('    function pvpRoomModeNote(matchData) {'), src.indexOf('    // =============================================\n    // RENDER MATCH RESULT'));
        const notes = await page.evaluate('(function(){' + fnSrc + '\nreturn [pvpRoomModeNote({ privateRoomId: "r", privateRanked: true }), pvpRoomModeNote({ privateRoomId: "r" }), pvpRoomModeNote({ privateRoomId: "r", privateRanked: "true" }), pvpRoomModeNote({})]; })()');
        assert.ok(notes[0].indexOf('RANKED') !== -1 && notes[0].indexOf('counted on the PvP leaderboard') !== -1);
        assert.ok(notes[1].indexOf('UNRANKED') !== -1 && notes[1].indexOf('not on the leaderboard') !== -1);
        assert.ok(notes[2].indexOf('UNRANKED') !== -1, 'non-boolean fails closed');
        assert.strictEqual(notes[3], '', 'public matches unchanged');
        assert.deepStrictEqual(errors, []);
    } finally {
        await browser.close();
        srv.close();
    }
});

(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); console.log('  ok  ' + name); passed++; }
        catch (e) { console.log('  FAIL ' + name + '\n   ' + (e && e.stack ? e.stack : e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
