#!/usr/bin/env node
'use strict';

// Daily Completionist: one repeatable badge, one tier, unlimited. A day counts
// when every daily task has a server proof. 250 XP and 10 Orange Tickets, once
// per day, from the start day forward. No client value is trusted.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const dc = require('../functions/src/dailyCompletionist');
const { offsetDateKey } = require('../functions/src/offsetDay');

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(Promise.resolve().then(fn).then(function () {
        console.log('✅ ' + name);
        passed++;
    }, function (e) {
        console.log('❌ ' + name + ': ' + (e && e.message));
        failed++;
    }));
}
const read = function (f) { return fs.readFileSync(path.join(root, f), 'utf8'); };

// ---- Minimal in-memory Firestore (docs, subcollections, transactions) ----
function makeDb() {
    const store = new Map();
    let lock = Promise.resolve();
    const FieldValue = {
        increment: function (n) { return { __inc: n }; },
        serverTimestamp: function () { return { __ts: true }; },
    };
    const admin = { firestore: { FieldValue: FieldValue, Timestamp: { fromMillis: function (ms) { return { ms: ms }; } } } };
    function resolveValue(prev, v) {
        if (v && v.__inc !== undefined) return (Number(prev) || 0) + v.__inc;
        if (v && v.__ts) return 1234567890;
        return v;
    }
    function setPath(obj, parts, v) {
        let cur = obj;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
            cur = cur[parts[i]];
        }
        const last = parts[parts.length - 1];
        cur[last] = resolveValue(cur[last], v);
    }
    function ref(p) {
        return {
            path: p,
            collection: function (name) { return { doc: function (id) { return ref(p + '/' + name + '/' + id); } }; },
            get: async function () {
                const data = store.get(p);
                return { exists: data !== undefined, data: function () { return data === undefined ? undefined : JSON.parse(JSON.stringify(data)); } };
            },
        };
    }
    const db = {
        collection: function (name) { return { doc: function (id) { return ref(name + '/' + id); } }; },
        runTransaction: function (fn) {
            const run = lock.then(async function () {
                const writes = [];
                const tx = {
                    get: function (r) { return r.get(); },
                    set: function (r, data, opts) { writes.push(['set', r.path, data, opts]); },
                    update: function (r, data) { writes.push(['update', r.path, data]); },
                };
                const out = await fn(tx);
                writes.forEach(function (w) {
                    const kind = w[0];
                    const p = w[1];
                    const data = w[2];
                    if (kind === 'set') {
                        const base = (w[3] && w[3].merge && store.get(p)) ? store.get(p) : {};
                        Object.keys(data).forEach(function (k) { setPath(base, k.split('.'), data[k]); });
                        store.set(p, base);
                    } else {
                        if (!store.has(p)) throw new Error('update of missing doc ' + p);
                        const base = store.get(p);
                        Object.keys(data).forEach(function (k) { setPath(base, k.split('.'), data[k]); });
                    }
                });
                return out;
            });
            lock = run.catch(function () {});
            return run;
        },
    };
    function put(p, data) { store.set(p, data); }
    function get(p) { return store.get(p); }
    return { db: db, admin: admin, put: put, get: get, store: store };
}

const T0 = Date.UTC(2026, 11, 10, 15, 0, 0); // Dec 10 2026, 10 AM ET
const DAY0 = offsetDateKey(T0);
const DAY1 = offsetDateKey(T0 + 24 * 3600 * 1000);

function seedAllProofs(h, uid, day, ms) {
    const u = 'users/' + uid + '/';
    h.put(u + 'daily_action_counts/' + day + '_trivia', { count: 1 });
    h.put(u + 'daily_action_counts/' + day + '_quest', { count: 1 });
    h.put('polls/' + day + '/votes/' + uid, { v: 1 });
    h.put(u + 'daily_action_counts/' + day + '_say_hi', { day: day });
    h.put(u + 'award_claims/' + day + '_tctv_watch_ticket', { day: day });
    h.put(u + 'daily_action_counts/' + day + '_flex', { count: 5 });
    h.put(u + 'daily_action_counts/' + day + '_explore_topic', { day: day, awarded: 50 });
    h.put('active_predictions/' + uid, { uid: uid, direction: 'up', price: 1, time: ms, resolved: false });
    const user = h.get('users/' + uid) || {};
    user.lastSpinDate = new Date(ms).toISOString().slice(0, 10);
    h.put('users/' + uid, user);
}

function newPlayer(h, extra) {
    h.put('users/p1', Object.assign({ points: 100, orangeTickets: 3 }, extra || {}));
    return 'p1';
}

test('the seven Today-card tasks are the whole set, in tile order (Explore is seventh)', () => {
    assert.deepStrictEqual(dc.TASKS.map(function (t) { return t.id; }), ['trifecta', 'spin', 'tctvWatch', 'pricePrediction', 'sayHi', 'flex', 'exploreTopic']);
    assert.strictEqual(dc.TASKS[6].label, 'Explore the channel of the day');
    assert.deepStrictEqual(dc.TASKS[0].parts, ['quiz', 'trivia', 'poll']);
    assert.strictEqual(dc.DAILY_COMPLETIONIST_XP, 250);
    assert.strictEqual(dc.DAILY_COMPLETIONIST_TICKETS, 10);
});

test('evaluate needs every task, and the trifecta needs quiz, trivia and poll', () => {
    const all = { quiz: true, trivia: true, poll: true, spin: true, tctv: true, prediction: true, sayHi: true, flex: true, flexCount: 5, explore: true };
    assert.strictEqual(dc.evaluate(all).complete, true);
    assert.strictEqual(dc.evaluate(all).done, 7);
    Object.keys(all).filter(function (k) { return k !== 'flexCount'; }).forEach(function (k) {
        const p = Object.assign({}, all);
        p[k] = false;
        const r = dc.evaluate(p);
        assert.strictEqual(r.complete, false, k + ' missing must not complete the day');
        assert.strictEqual(r.total, 7);
    });
    const noPoll = dc.evaluate(Object.assign({}, all, { poll: false }));
    assert.strictEqual(noPoll.tasks[0].done, false);
    assert.deepStrictEqual(noPoll.tasks[0].parts, { quiz: true, trivia: true, poll: false });
    assert.strictEqual(noPoll.done, 6);
});

test('first call writes the start day and an incomplete day pays nothing', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.reason, 'incomplete');
    assert.strictEqual(r.counting, true);
    assert.strictEqual(r.startDay, DAY0);
    assert.strictEqual(r.count, 0);
    assert.strictEqual(h.get('config/dailyCompletionist').startDay, DAY0);
    assert.strictEqual(h.get('users/p1').points, 100);
    assert.strictEqual(h.get('users/p1').orangeTickets, 3);
});

test('a start day that is not today yet means nothing counts, even with every proof', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    h.put('config/dailyCompletionist', { startDay: DAY1 });
    seedAllProofs(h, uid, DAY0, T0);
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.reason, 'not_started');
    assert.strictEqual(r.counting, false);
    assert.strictEqual(h.get('users/p1').orangeTickets, 3);
    assert.strictEqual(h.get('users/p1/daily_action_counts/' + DAY0 + '_completionist'), undefined);
});

test('an existing start day is never moved', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    h.put('config/dailyCompletionist', { startDay: '2026-12-01' });
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.startDay, '2026-12-01');
    assert.strictEqual(h.get('config/dailyCompletionist').startDay, '2026-12-01');
});

test('every task proven pays 250 XP and 10 tickets once, and counts 1', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.awarded, true);
    assert.strictEqual(r.reason, 'awarded');
    assert.strictEqual(r.count, 1);
    assert.strictEqual(r.xp, 250);
    assert.strictEqual(r.tickets, 10);
    const user = h.get('users/p1');
    assert.strictEqual(user.points, 350);
    assert.strictEqual(user.weeklyXP, 250);
    assert.strictEqual(user.monthlyXP, 250);
    assert.strictEqual(user.orangeTickets, 13);
    assert.strictEqual(user.badgeCounters.dailyCompletionist, 1);
    assert.strictEqual(user.badgeCounters.dailyCompletionistLastDay, DAY0);
    const marker = h.get('users/p1/daily_action_counts/' + DAY0 + '_completionist');
    assert.strictEqual(marker.xp, 250);
    assert.strictEqual(marker.tickets, 10);
    assert.strictEqual(marker.capExempt, true);
    // Flat and cap-exempt: the 250 does not use up the daily_points room.
    assert.strictEqual(h.get('users/p1/daily_points/' + DAY0), undefined);
});

test('retries and a second device do not pay the same day twice', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    const runs = await Promise.all([1, 2, 3, 4].map(function () {
        return dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    }));
    assert.strictEqual(runs.filter(function (r) { return r.awarded; }).length, 1, 'exactly one racing call pays');
    const later = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 + 60000 });
    assert.strictEqual(later.awarded, false);
    assert.strictEqual(later.creditedToday, true);
    assert.strictEqual(later.reason, 'already');
    const user = h.get('users/p1');
    assert.strictEqual(user.points, 350);
    assert.strictEqual(user.orangeTickets, 13);
    assert.strictEqual(user.badgeCounters.dailyCompletionist, 1);
});

test('the next offset day pays again: unlimited, one per day', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    const t1 = T0 + 24 * 3600 * 1000;
    const before = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: t1 });
    assert.strictEqual(before.awarded, false, 'yesterday proofs do not carry over');
    assert.strictEqual(before.count, 1);
    seedAllProofs(h, uid, DAY1, t1);
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: t1 });
    assert.strictEqual(r.awarded, true);
    assert.strictEqual(r.count, 2);
    assert.strictEqual(h.get('users/p1').badgeCounters.dailyCompletionist, 2);
    assert.strictEqual(h.get('users/p1').orangeTickets, 23);
});

test('a day before the start day never pays: proofs for an old day are ignored', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    h.put('config/dailyCompletionist', { startDay: DAY1 });
    seedAllProofs(h, uid, DAY0, T0);
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.awarded, false);
    seedAllProofs(h, uid, DAY1, T0 + 24 * 3600 * 1000);
    const r2 = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 + 24 * 3600 * 1000 });
    assert.strictEqual(r2.awarded, true);
    assert.strictEqual(r2.count, 1);
});

test('banned, sats-disabled and ledger-banned players earn nothing but still see progress', async () => {
    const cases = [{ ban_reason: 'x' }, { banned: true }, { satsDisabled: true }];
    for (const extra of cases) {
        const h = makeDb();
        const uid = newPlayer(h, extra);
        seedAllProofs(h, uid, DAY0, T0);
        const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
        assert.strictEqual(r.awarded, false);
        assert.strictEqual(r.reason, 'held');
        assert.strictEqual(r.done, 7);
        assert.strictEqual(h.get('users/p1').orangeTickets, 3);
    }
    const h2 = makeDb();
    const uid2 = newPlayer(h2);
    h2.put('faucet_ledger/p1', { banned: true });
    seedAllProofs(h2, uid2, DAY0, T0);
    const r2 = await dc.sync({ db: h2.db, admin: h2.admin, uid: uid2, nowMs: T0 });
    assert.strictEqual(r2.awarded, false);
    assert.strictEqual(r2.reason, 'held');
});

test('flat 250 XP even past the daily cap, without using up daily_points room (Phil, Dec 9)', async () => {
    for (const used of [0, 900, 1000, 5000]) {
        const h = makeDb();
        const uid = newPlayer(h);
        seedAllProofs(h, uid, DAY0, T0);
        if (used) h.put('users/p1/daily_points/' + DAY0, { total: used });
        const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
        assert.strictEqual(r.awarded, true, 'used ' + used);
        assert.strictEqual(r.xp, 250, 'used ' + used);
        assert.strictEqual(r.tickets, 10);
        assert.strictEqual(h.get('users/p1').points, 350);
        assert.strictEqual(h.get('users/p1').orangeTickets, 13);
        const dp = h.get('users/p1/daily_points/' + DAY0);
        assert.strictEqual(dp ? dp.total : 0, used, 'daily_points untouched');
    }
});

test('Double XP doubles it once (500), the same rule as badge XP and the cert bonus; never more', async () => {
    const h = makeDb();
    const uid = newPlayer(h, { doubleXpUntil: T0 + 3600 * 1000 });
    seedAllProofs(h, uid, DAY0, T0);
    h.put('users/p1/daily_points/' + DAY0, { total: 1000 });
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.xp, 500);
    assert.strictEqual(r.doubled, true);
    assert.strictEqual(r.tickets, 10, 'tickets are never doubled');
    const marker = h.get('users/p1/daily_action_counts/' + DAY0 + '_completionist');
    assert.strictEqual(marker.base, 250);
    assert.strictEqual(marker.doubled, true);
    // An expired window pays the flat 250.
    const h2 = makeDb();
    const uid2 = newPlayer(h2, { doubleXpUntil: T0 - 1 });
    seedAllProofs(h2, uid2, DAY0, T0);
    const r2 = await dc.sync({ db: h2.db, admin: h2.admin, uid: uid2, nowMs: T0 });
    assert.strictEqual(r2.xp, 250);
    assert.strictEqual(r2.doubled, false);
    // Badge XP itself goes through planXpGrant (applyDailyXp), which doubles in the window.
    assert.ok(/planXpGrant doubles it once/.test(read('functions/src/applyDailyXp.js')));
    assert.strictEqual(dc.planCompletionistXp({}, T0).capExempt, true);
});

test('each task is individually required (server proofs)', async () => {
    const removals = {
        trivia: function (h, d) { h.store.delete('users/p1/daily_action_counts/' + d + '_trivia'); },
        quiz: function (h, d) { h.put('users/p1/daily_action_counts/' + d + '_quest', { count: 0 }); },
        poll: function (h, d) { h.store.delete('polls/' + d + '/votes/p1'); },
        tctv: function (h, d) { h.store.delete('users/p1/award_claims/' + d + '_tctv_watch_ticket'); },
        flex: function (h, d) { h.put('users/p1/daily_action_counts/' + d + '_flex', { count: 4 }); },
        prediction: function (h) { h.store.delete('active_predictions/p1'); },
        spin: function (h) { const u = h.get('users/p1'); u.lastSpinDate = '2026-01-01'; },
        sayHi: function (h, d) { h.store.delete('users/p1/daily_action_counts/' + d + '_say_hi'); },
        exploreTopic: function (h, d) { h.store.delete('users/p1/daily_action_counts/' + d + '_explore_topic'); },
    };
    for (const name of Object.keys(removals)) {
        const h = makeDb();
        const uid = newPlayer(h);
        seedAllProofs(h, uid, DAY0, T0);
        removals[name](h, DAY0);
        const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
        assert.strictEqual(r.awarded, false, name + ' missing');
        assert.strictEqual(r.reason, 'incomplete', name);
        assert.strictEqual(r.done, 6, name);
    }
});

test('spin counts for the UTC day or the offset day, and nothing older', async () => {
    const early = Date.UTC(2026, 11, 11, 2, 0, 0); // 2 AM UTC Dec 11 = offset day Dec 10
    assert.strictEqual(offsetDateKey(early), '2026-12-10');
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, '2026-12-10', early);
    h.get('users/p1').lastSpinDate = '2026-12-11'; // spun after midnight UTC, still offset day Dec 10
    assert.strictEqual((await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: early })).awarded, true);
    const h2 = makeDb();
    const uid2 = newPlayer(h2);
    seedAllProofs(h2, uid2, DAY0, T0);
    h2.get('users/p1').lastSpinDate = '2026-12-08';
    assert.strictEqual((await dc.sync({ db: h2.db, admin: h2.admin, uid: uid2, nowMs: T0 })).awarded, false);
});

test('prediction counts for the day it was placed; yesterday, voided or none do not', () => {
    const day = DAY0;
    const yesterday = T0 - 24 * 3600 * 1000;
    assert.strictEqual(dc.predictionPlacedOn(day, { time: T0 }, null), true);
    assert.strictEqual(dc.predictionPlacedOn(day, null, { predPending: { time: T0 } }), true);
    assert.strictEqual(dc.predictionPlacedOn(day, null, { predLastResult: { time: T0, outcome: 'correct' } }), true);
    assert.strictEqual(dc.predictionPlacedOn(day, null, { predLastResult: { time: T0, outcome: 'void' } }), false);
    assert.strictEqual(dc.predictionPlacedOn(day, { time: yesterday }, { predPending: { time: yesterday } }), false);
    assert.strictEqual(dc.predictionPlacedOn(day, null, null), false);
    assert.strictEqual(dc.predictionPlacedOn(day, { time: { toMillis: function () { return T0; } } }, null), true);
});

test('Say hi counts from the claim or from a Global Chat post, as the Today tile does', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    h.store.delete('users/p1/daily_action_counts/' + DAY0 + '_say_hi');
    h.get('users/p1').chatPostedDay = DAY0;
    assert.strictEqual((await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 })).awarded, true);
    const h2 = makeDb();
    const uid2 = newPlayer(h2);
    seedAllProofs(h2, uid2, DAY0, T0);
    h2.store.delete('users/p1/daily_action_counts/' + DAY0 + '_say_hi');
    h2.get('users/p1').chatPostedDay = '2026-12-01';
    assert.strictEqual((await dc.sync({ db: h2.db, admin: h2.admin, uid: uid2, nowMs: T0 })).awarded, false);
});

test('a client-written counter or marker is not read as proof of payment', async () => {
    const h = makeDb();
    const uid = newPlayer(h, { badgeCounters: { dailyCompletionist: 99 } });
    const r = await dc.sync({ db: h.db, admin: h.admin, uid: uid, nowMs: T0 });
    assert.strictEqual(r.awarded, false);
    assert.strictEqual(h.get('users/p1').orangeTickets, 3);
});

test('rate limit: 8 calls a minute per player, then the window rolls', () => {
    let st = null;
    for (let i = 0; i < dc.RATE_MAX; i++) {
        const n = dc.nextRate(st, T0);
        assert.strictEqual(n.ok, true);
        st = n;
    }
    assert.strictEqual(dc.nextRate(st, T0 + 1000).ok, false);
    assert.strictEqual(dc.nextRate(st, T0 + dc.RATE_WINDOW_MS).ok, true);
});

test('the callable ignores the request body and enforces App Check, sign-in and guests', () => {
    const src = read('functions/daily-completionist-callable.js');
    assert.ok(src.includes('enforceAppCheck: true'));
    assert.ok(src.includes("'Must be signed in'"));
    assert.ok(src.includes('guestGate.isGuestCaller'));
    assert.ok(src.includes('context.auth.uid'));
    assert.ok(!/\bdata\./.test(src.replace(/\/\/.*$/gm, '')), 'no field of the request body is read');
    const idx = read('functions/index.js');
    assert.ok(idx.includes("require('./daily-completionist-callable')"));
    assert.ok(idx.includes('exports.dailyCompletionistSync = dailyCompletionistSync'));
});

test('kill switch gates it and the client lists it as an App Check callable', () => {
    const ks = require('../functions/src/killSwitch');
    assert.ok(ks.gatedNames().indexOf('dailyCompletionistSync') !== -1);
    const ranking = read('ranking.js');
    assert.ok(/APP_CHECK_CALLABLES = \{[\s\S]*?dailyCompletionistSync: 1,/.test(ranking));
});

test('rules: the counter lives in a server-only map and config is closed to clients; no rules change needed', () => {
    const rules = read('firestore.rules');
    const serverOnly = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(serverOnly.slice(0, 4000).includes("'badgeCounters'"));
    const cfg = rules.slice(rules.indexOf('match /config/{docId}'));
    const block = cfg.slice(0, cfg.indexOf('match /kill_switch_audit/'));
    assert.ok(block.includes('allow write: if false'));
    assert.ok(!block.includes('dailyCompletionist'), 'the start-day doc is not client readable');
    assert.strictEqual(dc.COUNTER_FIELD, 'badgeCounters.dailyCompletionist');
});

test('client: badge card shows a times-completed tracker and never writes the counter', () => {
    const js = read('badges.js');
    const start = js.indexOf('// ---- Daily Completionist (one tier, repeatable, unlimited) ----');
    const end = js.indexOf('// ---- Five-tier badge ladder');
    assert.ok(start > 0 && end > start);
    const body = js.slice(start, end);
    assert.ok(body.includes("httpsCallable('dailyCompletionistSync')"));
    assert.ok(body.includes('Completed <strong>'));
    assert.ok(body.includes("'×' + n"));
    assert.ok(body.includes('Today: '));
    assert.ok(!/\.(set|update|add)\(/.test(body), 'the client only calls the server');
    assert.ok(!/firestore\(\)/.test(body));
    assert.ok(js.includes("_sections['daily completionist']"));
    const today = read('today-card.js');
    assert.ok(today.includes('_dailyCompletionistNudge'));
});

test('immediate credit: proof ids that can finish a day, and the day they carry', () => {
    ['_trivia', '_quest', '_say_hi', '_flex', '_explore_topic', '_tctv_watch_ticket'].forEach(function (suf) {
        assert.strictEqual(dc.isTaskProofId(DAY0 + suf), true, suf);
    });
    ['_completionist', '_daily_five', '_beats_upload', 'once_x', 'flex', ''].forEach(function (id) {
        assert.strictEqual(dc.isTaskProofId(id.charAt(0) === '_' ? DAY0 + id : id), false, id);
    });
    assert.strictEqual(dc.dayOfDocId(DAY0 + '_flex'), DAY0);
    assert.strictEqual(dc.dayOfDocId('nope'), '');
});

test('immediate credit: the last task landing pays the day with no client call', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    h.store.delete('users/p1/daily_action_counts/' + DAY0 + '_explore_topic');
    const before = await dc.syncAfterTask({ db: h.db, admin: h.admin, uid: uid, day: DAY0, nowMs: T0, isGuest: function () { return Promise.resolve(false); } });
    assert.strictEqual(before.awarded, false);
    assert.strictEqual(before.done, 6);
    // The explore claim writes its proof; the trigger runs syncAfterTask.
    h.put('users/p1/daily_action_counts/' + DAY0 + '_explore_topic', { day: DAY0 });
    const after = await dc.syncAfterTask({ db: h.db, admin: h.admin, uid: uid, day: DAY0, nowMs: T0 + 1000, isGuest: function () { return Promise.resolve(false); } });
    assert.strictEqual(after.awarded, true);
    assert.strictEqual(after.xp, 250);
    assert.strictEqual(h.get('users/p1').badgeCounters.dailyCompletionist, 1);
    // A second trigger (any later task write) pays nothing more.
    const again = await dc.syncAfterTask({ db: h.db, admin: h.admin, uid: uid, day: DAY0, nowMs: T0 + 2000 });
    assert.strictEqual(again.awarded, false);
    assert.strictEqual(again.reason, 'already');
    assert.strictEqual(h.get('users/p1').points, 350);
});

test('immediate credit: an old-day proof, a guest, or an error never pays and never throws', async () => {
    const h = makeDb();
    const uid = newPlayer(h);
    seedAllProofs(h, uid, DAY0, T0);
    assert.strictEqual(await dc.syncAfterTask({ db: h.db, admin: h.admin, uid: uid, day: '2026-01-01', nowMs: T0 }), null);
    const g = await dc.syncAfterTask({ db: h.db, admin: h.admin, uid: uid, day: DAY0, nowMs: T0, isGuest: function () { return Promise.resolve(true); } });
    assert.strictEqual(g.awarded, false);
    assert.strictEqual(g.reason, 'guest');
    assert.strictEqual(h.get('users/p1').points, 100);
    const broken = { collection: function () { throw new Error('boom'); } };
    assert.strictEqual(await dc.syncAfterTask({ db: broken, admin: h.admin, uid: uid, nowMs: T0 }), null);
});

test('immediate credit wiring: triggers on every proof source, Daily Spin hook, kill switch', () => {
    const idx = read('functions/index.js');
    [
        ["exports.onDailyTaskProofWritten = onDocumentWritten('users/{uid}/daily_action_counts/{docId}'", 'trivia, quest, say hi, flex, explore'],
        ["exports.onDailyTvClaimCreated = onDocumentCreated('users/{uid}/award_claims/{claimId}'", 'tctv'],
        ["exports.onDailyPollVoteCreated = onDocumentCreated('polls/{day}/votes/{uid}'", 'poll'],
        ["exports.onDailyPredictionWritten = onDocumentWritten('active_predictions/{uid}'", 'prediction'],
    ].forEach(function (row) {
        const at = idx.indexOf(row[0]);
        assert.ok(at > 0, row[1]);
        const body = idx.slice(at, idx.indexOf('\n});', at));
        assert.ok(body.includes('if (await killSwitchIsOn()) return null;'), row[0] + ' checks the kill switch');
        assert.ok(body.includes('_dcAfterTask('), row[0]);
    });
    const spin = idx.slice(idx.indexOf('exports.dailySpin = '), idx.indexOf('exports.dailySpin = ') + 14000);
    assert.ok(spin.includes("if (result && result.countedDay) await _dcAfterTask(uid, '');"), 'Daily Spin credits the day right away');
    const helper = idx.slice(idx.indexOf('async function _dcAfterTask('), idx.indexOf('exports.onDailyTaskProofWritten'));
    assert.ok(helper.includes('killSwitchIsOn()'));
    assert.ok(helper.includes('isGuestUid(admin, u)'));
    const ks = require('../functions/src/killSwitch');
    ['onDailyTaskProofWritten', 'onDailyTvClaimCreated', 'onDailyPollVoteCreated', 'onDailyPredictionWritten'].forEach(function (n) {
        assert.ok(ks.gatedTriggerNames().indexOf(n) !== -1, n + ' listed as a self-checking trigger');
    });
    // The callable stays as the fallback and the tracker's data source.
    assert.ok(idx.includes('exports.dailyCompletionistSync = dailyCompletionistSync;'));
});

test('client: tracker shows n/7 and lists the explore task; copy says past the cap and immediate', () => {
    const js = read('badges.js');
    assert.ok(js.includes('var DC_TOTAL_TASKS = 7;'));
    assert.ok(js.includes("Finish all ' + DC_TOTAL_TASKS + ' daily tasks on the Today card in one day."));
    assert.ok(js.includes('(even past the daily XP cap)'));
    assert.ok(js.includes('credited as soon as the last task is done'));
    // Labels and n/total come from the server task list, which now has seven rows.
    assert.ok(js.includes("'Today: ' + s.done + ' of ' + s.total + ' tasks'"));
    const bundle = read('bundle.src.js');
    assert.ok(bundle.includes('var DC_TOTAL_TASKS = 7;'), 'bundle rebuilt');
    const today = read('today-card.js');
    assert.ok(today.includes("{ id: 'exploreTopic', el: exploreBtn, done: !!explored }"), 'Today card nudge covers the seventh tile');
});

test('search and FAQ are untouched until it ships', () => {
    ['badge-search.js', 'nacho-qa.js', 'earn-xp-guide.js', 'guide.js', 'workers/nacho-search/topics-data.mjs'].forEach(function (f) {
        assert.ok(!/completionist/i.test(read(f)), f + ' must not mention the unshipped badge');
    });
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
