#!/usr/bin/env node
'use strict';

// Proof of Play game-open XP: 5 XP once per game per Eastern-time day, at most
// 25 XP a day, XP only. Server decides the game list, day and amount.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const gx = require('../functions/src/gameOpenXp');
const { nyDateKey, offsetDateKey } = require('../functions/src/offsetDay');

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
                    const p = w[1];
                    const data = w[2];
                    let base;
                    if (w[0] === 'set') base = (w[3] && w[3].merge && store.get(p)) ? store.get(p) : {};
                    else {
                        if (!store.has(p)) throw new Error('update of missing doc ' + p);
                        base = store.get(p);
                    }
                    Object.keys(data).forEach(function (k) { base[k] = resolveValue(base[k], data[k]); });
                    store.set(p, base);
                });
                return out;
            });
            lock = run.catch(function () {});
            return run;
        },
    };
    return { db: db, admin: admin, store: store, put: function (p, d) { store.set(p, d); }, get: function (p) { return store.get(p); } };
}

class HttpsError extends Error {
    constructor(code, msg) { super(msg); this.code = code; }
}

const T0 = Date.UTC(2026, 11, 23, 17, 0, 0); // Dec 23 2026, 12 PM ET
const G = gx.GAME_IDS;

function harness(extraUser, opts) {
    const o = opts || {};
    const h = makeDb();
    if (!o.noProfile) h.put('users/p1', Object.assign({ points: 100, weeklyXP: 10, monthlyXP: 20, orangeTickets: 3 }, extraUser || {}));
    if (o.ledger) h.put('faucet_ledger/p1', o.ledger);
    let now = o.now || T0;
    const call = gx.createHandler({
        db: h.db,
        admin: h.admin,
        HttpsError: HttpsError,
        now: function () { return now; },
        isGuest: function () { return Promise.resolve(!!o.guest); },
    });
    const ctx = o.ctx !== undefined ? o.ctx : { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'google.com' } } } };
    return {
        h: h,
        at: function (ms) { now = ms; },
        run: function (body, context) { return call(body, context === undefined ? ctx : context); },
        user: function () { return h.get('users/p1') || {}; },
        rec: function (day) { return h.get('users/p1/game_open_days/' + (day || nyDateKey(now))); },
    };
}

async function rejects(p, code) {
    try { await p; } catch (e) { assert.strictEqual(e.code, code, 'expected ' + code + ' got ' + e.code); return; }
    assert.fail('expected rejection ' + code);
}

test('constants: 5 XP a game, 25 a day, 28 known games', () => {
    assert.strictEqual(gx.GAME_OPEN_XP, 5);
    assert.strictEqual(gx.DAILY_BASE_MAX, 25);
    assert.strictEqual(G.length, 28);
    assert.strictEqual(new Set(G).size, 28);
});

test('server game list matches the Proof of Play client catalogue', () => {
    const src = read('proof-of-play.js');
    const start = src.indexOf('var POP_GAMES = [');
    const end = src.indexOf('\n];', start);
    const pop = vm.runInNewContext(src.slice(start + 'var POP_GAMES = '.length, end + 3));
    const ids = pop.map((g) => 'tca-' + g.slug);
    const gs = src.indexOf('var games = [', src.indexOf('function _renderGalaxyMindTab'));
    const ge = src.indexOf('\n    ];', gs);
    const gm = vm.runInNewContext(src.slice(gs + 'var games = '.length, ge + 7));
    gm.forEach((g) => ids.push('gm-' + g.slug));
    ids.push('sat-arcade', 'ryracer');
    assert.strictEqual(JSON.stringify(ids.slice().sort()), JSON.stringify(G.slice().sort()));
    assert.strictEqual(ids.length, 28);
    // Every client call names an id built the same way.
    assert.ok(src.includes("'tca-' + game.slug"));
    assert.ok(src.includes("'gm-' + g.slug"));
    assert.ok(!G.includes('bq-pvp-trivia') && !G.includes('pvp'));
});

test('once per game per ET day: first open pays 5, the same game again pays 0', async () => {
    const t = harness();
    const a = await t.run({ gameId: G[0] });
    assert.strictEqual(a.code, 'awarded');
    assert.strictEqual(a.awarded, 5);
    assert.strictEqual(t.user().points, 105);
    assert.strictEqual(t.user().weeklyXP, 15);
    assert.strictEqual(t.user().monthlyXP, 25);
    const b = await t.run({ gameId: G[0] });
    assert.strictEqual(b.code, 'already');
    assert.strictEqual(b.awarded, 0);
    assert.strictEqual(t.user().points, 105);
    const rec = t.rec();
    assert.deepStrictEqual(Object.keys(rec.games), [G[0]]);
    assert.strictEqual(rec.baseUsed, 5);
});

test('5 different games reach 25 and the 6th gives 0 (still recorded)', async () => {
    const t = harness();
    for (let i = 0; i < 5; i++) assert.strictEqual((await t.run({ gameId: G[i] })).awarded, 5);
    assert.strictEqual(t.user().points, 125);
    const sixth = await t.run({ gameId: G[5] });
    assert.strictEqual(sixth.code, 'source-limit');
    assert.strictEqual(sixth.awarded, 0);
    assert.strictEqual(t.user().points, 125);
    assert.strictEqual((await t.run({ gameId: G[5] })).code, 'already');
    assert.strictEqual((await t.run({ gameId: G[6] })).awarded, 0);
    assert.strictEqual(t.user().points, 125);
    assert.strictEqual(t.rec().baseUsed, 25);
});

test('ET midnight in winter (EST): resets at 05:00 UTC', async () => {
    const t = harness(null, { now: Date.UTC(2026, 11, 24, 4, 59, 59) }); // 11:59:59 PM ET Dec 23
    assert.strictEqual((await t.run({ gameId: G[0] })).awarded, 5);
    assert.strictEqual((await t.run({ gameId: G[0] })).awarded, 0);
    t.at(Date.UTC(2026, 11, 24, 5, 0, 0)); // 12:00 AM ET Dec 24
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 5);
    assert.strictEqual(r.day, '2026-12-24');
    assert.ok(t.rec('2026-12-23') && t.rec('2026-12-24'));
});

test('ET midnight in summer (EDT): resets at 04:00 UTC, and the 5 AM UTC cap day is separate', async () => {
    const t = harness(null, { now: Date.UTC(2027, 6, 10, 3, 59, 0) }); // 11:59 PM ET Jul 9
    assert.strictEqual((await t.run({ gameId: G[0] })).day, '2027-07-09');
    t.at(Date.UTC(2027, 6, 10, 4, 0, 0)); // 12:00 AM ET Jul 10
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.day, '2027-07-10');
    assert.strictEqual(r.awarded, 5);
    // 12:30 AM EDT is still the previous 5 AM UTC reward day for the shared cap.
    assert.strictEqual(offsetDateKey(Date.UTC(2027, 6, 10, 4, 30, 0)), '2027-07-09');
    assert.ok(t.h.get('users/p1/daily_points/2027-07-09'));
});

test('daylight saving change days: spring forward and fall back keep one ET day each', async () => {
    // Mar 14 2027 spring forward: 1:59 AM EST -> 3:00 AM EDT.
    const t = harness(null, { now: Date.UTC(2027, 2, 14, 6, 59, 0) });
    assert.strictEqual((await t.run({ gameId: G[0] })).day, '2027-03-14');
    t.at(Date.UTC(2027, 2, 14, 7, 1, 0));
    assert.strictEqual((await t.run({ gameId: G[0] })).code, 'already');
    t.at(Date.UTC(2027, 2, 15, 3, 59, 0)); // 11:59 PM EDT Mar 14
    assert.strictEqual((await t.run({ gameId: G[0] })).code, 'already');
    t.at(Date.UTC(2027, 2, 15, 4, 0, 0)); // 12:00 AM EDT Mar 15
    assert.strictEqual((await t.run({ gameId: G[0] })).awarded, 5);
    // Nov 1 2026 fall back.
    const f = harness(null, { now: Date.UTC(2026, 10, 1, 5, 30, 0) }); // 1:30 AM EDT
    assert.strictEqual((await f.run({ gameId: G[0] })).day, '2026-11-01');
    f.at(Date.UTC(2026, 10, 1, 6, 30, 0)); // 1:30 AM EST
    assert.strictEqual((await f.run({ gameId: G[0] })).code, 'already');
    f.at(Date.UTC(2026, 10, 2, 4, 59, 0)); // 11:59 PM EST Nov 1
    assert.strictEqual((await f.run({ gameId: G[0] })).code, 'already');
    f.at(Date.UTC(2026, 10, 2, 5, 0, 0));
    assert.strictEqual((await f.run({ gameId: G[0] })).awarded, 5);
});

test('double tap and concurrent calls pay once', async () => {
    const t = harness();
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => t.run({ gameId: G[0] })));
    assert.strictEqual(rs.filter((r) => r.awarded === 5).length, 1);
    assert.strictEqual(t.user().points, 105);
    // Concurrent opens of 8 different games pay at most 25.
    const t2 = harness();
    const rs2 = await Promise.all(G.slice(0, 8).map((g) => t2.run({ gameId: g })));
    assert.strictEqual(rs2.reduce((s, r) => s + r.awarded, 0), 25);
    assert.strictEqual(t2.user().points, 125);
});

test('unknown or made-up game pays nothing and records nothing', async () => {
    const t = harness();
    for (const bad of ['made-up', 'tca-', 'TCA-tothemoon', 'pvp', '', 42, null, { x: 1 }, '__proto__', 'constructor']) {
        const r = await t.run({ gameId: bad });
        assert.strictEqual(r.code, 'unknown-game', String(bad));
        assert.strictEqual(r.awarded, 0);
    }
    assert.strictEqual((await t.run(null)).code, 'unknown-game');
    assert.strictEqual(t.user().points, 100);
    assert.strictEqual(t.rec(), undefined);
});

test('forged amount, day or multiplier are ignored', async () => {
    const t = harness();
    const r = await t.run({ gameId: G[0], xp: 1000, pts: 1000, awarded: 500, amount: 999, day: '2020-01-01', doubled: true, base: 25 });
    assert.strictEqual(r.awarded, 5);
    assert.strictEqual(r.day, '2026-12-23');
    assert.strictEqual(t.user().points, 105);
    assert.strictEqual(t.h.get('users/p1/game_open_days/2020-01-01'), undefined);
});

test('signed-out caller is refused', async () => {
    const t = harness();
    await rejects(t.run({ gameId: G[0] }, {}), 'unauthenticated');
    await rejects(t.run({ gameId: G[0] }, { auth: null }), 'unauthenticated');
    assert.strictEqual(t.user().points, 100);
});

test('guest (anonymous) gets nothing', async () => {
    const t = harness(null, { ctx: { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'anonymous' } } } } });
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.code, 'guest');
    assert.strictEqual(t.user().points, 100);
    const g = harness(null, { guest: true });
    assert.strictEqual((await g.run({ gameId: G[0] })).code, 'guest');
    assert.strictEqual(g.user().points, 100);
});

test('banned, sats-disabled, ledger-banned and bot accounts get nothing', async () => {
    const cases = [
        [{ banned: true }], [{ ban_reason: 'spam' }], [{ satsDisabled: true }], [{ isBot: true }], [{ isAgent: true }],
    ];
    for (const c of cases) {
        const t = harness(c[0]);
        const r = await t.run({ gameId: G[0] });
        assert.strictEqual(r.code, 'blocked', JSON.stringify(c[0]));
        assert.strictEqual(t.user().points, 100);
        assert.strictEqual(t.rec(), undefined);
    }
    const l = harness(null, { ledger: { banned: true } });
    assert.strictEqual((await l.run({ gameId: G[0] })).code, 'blocked');
    assert.strictEqual(l.user().points, 100);
});

test('no profile: nothing written', async () => {
    const t = harness(null, { noProfile: true });
    assert.strictEqual((await t.run({ gameId: G[0] })).code, 'no-profile');
    assert.strictEqual(t.h.get('users/p1'), undefined);
});

test('hard 25 a day: Double XP does not raise game-opening XP (5 a game, 25 a day)', async () => {
    const t = harness({ doubleXpUntil: T0 + 3600 * 1000 });
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 5);
    assert.strictEqual(r.doubled, false);
    for (let i = 1; i < 5; i++) assert.strictEqual((await t.run({ gameId: G[i] })).awarded, 5);
    assert.strictEqual((await t.run({ gameId: G[5] })).awarded, 0);
    assert.strictEqual(t.user().points, 125);
    // Expired exactly now: not doubled.
    const e = harness({ doubleXpUntil: T0 });
    assert.strictEqual((await e.run({ gameId: G[0] })).awarded, 5);
});

test('shared daily taper and 1,000 cap apply like other small XP', async () => {
    const day = offsetDateKey(T0);
    const half = harness();
    half.h.put('users/p1/daily_points/' + day, { total: 500 });
    assert.strictEqual((await half.run({ gameId: G[0] })).awarded, 2); // floor(5/2)
    const quarter = harness();
    quarter.h.put('users/p1/daily_points/' + day, { total: 900 });
    assert.strictEqual((await quarter.run({ gameId: G[0] })).awarded, 1); // floor(5/4)
    const full = harness();
    full.h.put('users/p1/daily_points/' + day, { total: 1000 });
    const r = await full.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 0);
    assert.strictEqual(r.code, 'daily-cap');
    assert.strictEqual(full.user().points, 100);
    // A capped open pays nothing, so the game is not recorded as paid.
    assert.strictEqual(r.recorded, false);
    assert.strictEqual(full.rec(), undefined);
    assert.strictEqual((await full.run({ gameId: G[0] })).code, 'daily-cap');
    assert.strictEqual(full.h.get('users/p1/daily_points/' + day).total, 1000);
    const cross = harness();
    cross.h.put('users/p1/daily_points/' + day, { total: 498 });
    assert.strictEqual((await cross.run({ gameId: G[0] })).awarded, 3); // 2 full + floor(3/2)
});

test('XP only: no OrangeTix, sats, raid, Favor or Citadel fields change', async () => {
    const t = harness({ sats: 7, favorPoints: 2 });
    await t.run({ gameId: G[0] });
    const u = t.user();
    assert.strictEqual(u.orangeTickets, 3);
    assert.strictEqual(u.sats, 7);
    assert.strictEqual(u.favorPoints, 2);
    assert.strictEqual(u.citadel, undefined);
    const keys = Array.from(t.h.store.keys()).sort();
    assert.deepStrictEqual(keys, [
        'rate_limits/gameopen_p1',
        'users/p1',
        'users/p1/daily_points/' + offsetDateKey(T0),
        'users/p1/game_open_days/2026-12-23',
    ]);
});

test('rate limit: 31st call in a minute is refused', async () => {
    const t = harness();
    for (let i = 0; i < 30; i++) await t.run({ gameId: 'nope' });
    await rejects(t.run({ gameId: G[0] }), 'resource-exhausted');
});

test('wiring: exported, App Check enforced, kill-switch gated, client waits for App Check', () => {
    const idx = read('functions/index.js');
    assert.ok(idx.includes("const { awardGameOpenXp } = require('./game-open-xp-callable');"));
    assert.ok(idx.includes('exports.awardGameOpenXp = awardGameOpenXp;'));
    assert.ok(/enforceAppCheck:\s*true/.test(read('functions/game-open-xp-callable.js')));
    const ks = require('../functions/src/killSwitch');
    assert.ok(ks.GATED.rewards.indexOf('awardGameOpenXp') !== -1);
    assert.ok(read('ranking.js').includes('    awardGameOpenXp: 1,'));
});

test('rules: game_open_days has no client rule and falls to the catch-all deny', () => {
    const rules = read('firestore.rules');
    assert.ok(rules.indexOf('game_open_days') === -1);
    assert.ok(/match \/\{document=\*\*\} \{\s*allow read, write: if false;/.test(rules));
    assert.ok(/match \/rate_limits\/\{docId\} \{\s*allow read, write: if false;/.test(rules));
});

// ---- client ----
function clientCtx(opts) {
    const o = opts || {};
    const src = read('proof-of-play.js');
    const s = src.indexOf('// ---- Game-open XP');
    const e = src.indexOf('// ---- Game catalogue ----');
    const toasts = [];
    const calls = [];
    const opened = [];
    const ctx = {
        Promise: Promise,
        Date: Date,
        Intl: Intl,
        window: { showToast: function (m) { toasts.push(m); } },
        firebase: {
            functions: function () {
                return { httpsCallable: function (name) {
                    return function (body) {
                        calls.push([name, body]);
                        if (o.throws) throw new Error('sync fail');
                        if (o.fail) return Promise.reject(new Error('network'));
                        return Promise.resolve({ data: o.reply || { ok: true, code: 'awarded', awarded: 5 } });
                    };
                } };
            },
            auth: function () { return { currentUser: o.user === undefined ? { isAnonymous: false } : o.user }; },
        },
    };
    vm.createContext(ctx);
    vm.runInContext(src.slice(s, e), ctx);
    return { ctx: ctx, toasts: toasts, calls: calls, opened: opened };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

test('client: toast only when XP was really given', async () => {
    const a = clientCtx();
    a.ctx._popAwardGameOpen('tca-tothemoon');
    await tick();
    assert.strictEqual(JSON.stringify(a.calls), JSON.stringify([['awardGameOpenXp', { gameId: 'tca-tothemoon' }]]));
    assert.strictEqual(a.toasts.length, 1);
    assert.ok(a.toasts[0].includes('+5 XP'));
    for (const reply of [{ ok: true, code: 'already', awarded: 0 }, { ok: true, code: 'source-limit', awarded: 0 }, { ok: false, code: 'guest', awarded: 0 }, ]) {
        const c = clientCtx({ reply: reply });
        c.ctx._popAwardGameOpen('ryracer');
        await tick();
        assert.strictEqual(c.toasts.length, 0, reply.code);
    }
    const d = clientCtx({ reply: { ok: true, code: 'awarded-partial', awarded: 3, recorded: true } });
    d.ctx._popAwardGameOpen('ryracer');
    await tick();
    assert.strictEqual(d.toasts.length, 1);
    assert.ok(d.toasts[0].includes('+3 XP'));
});

test('client: daily limit shows one calm message, and a later open can ask again', async () => {
    for (const code of ['daily-limit', 'daily-cap']) {
        const c = clientCtx({ reply: { ok: true, code: code, awarded: 0, recorded: false } });
        c.ctx._popAwardGameOpen('ryracer');
        await tick();
        assert.strictEqual(c.toasts.length, 1, code);
        assert.ok(c.toasts[0].includes('Daily XP limit reached'), c.toasts[0]);
        assert.ok(!c.toasts[0].includes('+'), 'no XP claimed');
        c.ctx._popAwardGameOpen('ryracer');
        await tick();
        assert.strictEqual(c.calls.length, 2, 'not recorded, so the next open asks again');
    }
});

test('client: a failed call is swallowed, and guests or signed-out users send nothing', async () => {
    const f = clientCtx({ fail: true });
    assert.doesNotThrow(() => f.ctx._popAwardGameOpen('ryracer'));
    await tick();
    f.ctx._popAwardGameOpen('ryracer'); // retried after failure
    await tick();
    assert.strictEqual(f.calls.length, 2);
    const s = clientCtx({ throws: true });
    assert.doesNotThrow(() => s.ctx._popAwardGameOpen('ryracer'));
    const g = clientCtx({ user: { isAnonymous: true } });
    g.ctx._popAwardGameOpen('ryracer');
    const n = clientCtx({ user: null });
    n.ctx._popAwardGameOpen('ryracer');
    await tick();
    assert.strictEqual(g.calls.length + n.calls.length, 0);
    // Same game twice in one page session asks once.
    const a = clientCtx();
    a.ctx._popAwardGameOpen('ryracer');
    a.ctx._popAwardGameOpen('ryracer');
    await tick();
    assert.strictEqual(a.calls.length, 1);
});

test('client: opening happens before the XP call and does not depend on it', () => {
    const src = read('proof-of-play.js');
    assert.ok(src.includes("_popOpenOutside(url); _popAwardGameOpen(xpId);"));
    assert.ok(src.includes("_popOpenOutside('https://ryracer.com'); _popAwardGameOpen('ryracer');"));
    assert.ok(!/await _popAwardGameOpen|return _popAwardGameOpen/.test(src));
    // The XP call never sends an amount or a day.
    const body = src.split("httpsCallable('awardGameOpenXp')")[1].split(')')[0];
    assert.strictEqual(body.trim(), '({ gameId: gameId }');
});

test('unverified pool empty: 5 XP paid and counted in daily_points.unverified', async () => {
    const day = offsetDateKey(T0);
    const t = harness();
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 5);
    const d = t.h.get('users/p1/daily_points/' + day);
    assert.strictEqual(d.unverified, 5);
    assert.strictEqual(d.total, 5);
});

test('unverified pool partly used: only the part that fits is paid', async () => {
    const day = offsetDateKey(T0);
    const t = harness();
    t.h.put('users/p1/daily_points/' + day, { total: 98, unverified: 98 });
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 2);
    assert.strictEqual(r.code, 'awarded-partial');
    assert.strictEqual(t.user().points, 102);
    const d = t.h.get('users/p1/daily_points/' + day);
    assert.strictEqual(d.unverified, 100);
    assert.strictEqual(d.total, 100);
    // Paid in part, so the game is used for the day.
    assert.strictEqual((await t.run({ gameId: G[0] })).code, 'already');
    // Other verified XP in the daily total does not use the unverified pool.
    const v = harness();
    v.h.put('users/p1/daily_points/' + day, { total: 400, unverified: 10 });
    assert.strictEqual((await v.run({ gameId: G[0] })).awarded, 5);
});

test('unverified pool full: daily-limit, nothing paid, game not recorded as paid', async () => {
    const day = offsetDateKey(T0);
    const t = harness();
    t.h.put('users/p1/daily_points/' + day, { total: 300, unverified: 100 });
    const r = await t.run({ gameId: G[0] });
    assert.strictEqual(r.awarded, 0);
    assert.strictEqual(r.code, 'daily-limit');
    assert.strictEqual(r.recorded, false);
    assert.strictEqual(t.user().points, 100);
    assert.strictEqual(t.rec(), undefined);
    assert.strictEqual(t.h.get('users/p1/daily_points/' + day).unverified, 100);
    assert.strictEqual((await t.run({ gameId: G[0] })).code, 'daily-limit');
});

test('pool is shared: games stop when the 100 pool is full', async () => {
    const day = offsetDateKey(T0);
    const t = harness();
    t.h.put('users/p1/daily_points/' + day, { total: 90, unverified: 90 });
    let paid = 0;
    for (let i = 0; i < 5; i++) paid += (await t.run({ gameId: G[i] })).awarded;
    assert.strictEqual(paid, 10);
    assert.strictEqual(t.h.get('users/p1/daily_points/' + day).unverified, 100);
});

test('deleteAccount keeps game_open_days with the other daily caps', () => {
    const del = require('../functions/src/deleteAccount');
    assert.ok(del.CAP_SUBCOLLECTIONS.indexOf('game_open_days') !== -1);
});

test('guide wording: hard 25, Double XP does not raise it, no direct OrangeTix or sats', () => {
    const g = read('earn-xp-guide.js');
    assert.ok(g.includes('up to <strong>25 XP</strong> a day. Double XP doesn\\\'t raise it.'));
    assert.ok(g.includes('Opening a game pays no OrangeTix or sats directly'));
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
