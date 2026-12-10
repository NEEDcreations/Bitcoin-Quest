#!/usr/bin/env node
'use strict';

// Daily task: Explore the channel of the day. One minute of server time on
// that day's topic, once per offset day, 50 XP and 1 OrangeTix through the
// normal daily XP path. The client never sends time, day or reward.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const et = require('../functions/src/exploreTopic');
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

const T0 = Date.UTC(2026, 11, 10, 15, 0, 0); // Dec 10 2026, 10 AM ET
const DAY0 = offsetDateKey(T0);
const CH0 = et.channelOfDay(DAY0);

function harness(extraUser, opts) {
    const h = makeDb();
    h.put('users/p1', Object.assign({ points: 100, orangeTickets: 3 }, extraUser || {}));
    let now = T0;
    const after = [];
    const call = et.createHandler({
        db: h.db,
        admin: h.admin,
        HttpsError: HttpsError,
        now: function () { return now; },
        isGuest: function () { return Promise.resolve(!!(opts && opts.guest)); },
        afterClaim: function (uid, day) { after.push([uid, day]); },
    });
    const ctx = { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'google.com' } } } };
    return {
        h: h,
        after: after,
        at: function (ms) { now = ms; },
        add: function (ms) { now += ms; },
        run: function (action, channelId, context) {
            return call({ action: action, channelId: channelId === undefined ? CH0 : channelId }, context || ctx);
        },
    };
}

test('channel of the day matches the client rotation (day of year mod the topic list)', () => {
    const ids = et.CHANNEL_IDS;
    assert.ok(ids.length > 100);
    assert.strictEqual(et.dayOfYear('2026-01-01'), 1);
    assert.strictEqual(et.dayOfYear('2026-12-31'), 365);
    assert.strictEqual(et.dayOfYear('2028-12-31'), 366);
    assert.strictEqual(et.channelOfDay('2026-12-10'), ids[344 % ids.length]);
    // Same key order as the browser's CHANNELS (channel_index.js).
    const src = read('channel_index.js');
    const CHANNELS = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
    assert.deepStrictEqual(Object.keys(CHANNELS), ids.slice());
    // The client uses the same formula.
    const client = read('explore-topic.js');
    assert.ok(client.includes('keys[n % keys.length]'));
    assert.ok(client.includes('Date.UTC(y, 0, 0)'));
});

test('reward matches the one-shot daily tiles: 50 XP and 1 OrangeTix, 60 seconds', () => {
    assert.strictEqual(et.EXPLORE_TOPIC_XP, require('../functions/src/sayHi').SAY_HI_XP);
    assert.strictEqual(et.EXPLORE_TOPIC_TICKETS, 1);
    assert.strictEqual(et.GOAL_MS, 60000);
});

test('a claim before one minute of server time is refused, then paid once at 60s', async () => {
    const t = harness();
    const s = await t.run('start');
    assert.strictEqual(s.code, 'started');
    assert.strictEqual(s.remainingMs, 60000);
    t.add(59000);
    const early = await t.run('claim');
    assert.strictEqual(early.code, 'too-early');
    assert.strictEqual(early.awarded, false);
    assert.strictEqual(early.remainingMs, 1000);
    assert.strictEqual(t.h.get('users/p1').points, 100);
    t.add(1000);
    const ok = await t.run('claim');
    assert.strictEqual(ok.code, 'claimed');
    assert.strictEqual(ok.awarded, true);
    assert.strictEqual(ok.xp, 50);
    assert.strictEqual(ok.tickets, 1);
    const u = t.h.get('users/p1');
    assert.strictEqual(u.points, 150);
    assert.strictEqual(u.weeklyXP, 50);
    assert.strictEqual(u.orangeTickets, 4);
    const proof = t.h.get('users/p1/daily_action_counts/' + DAY0 + '_explore_topic');
    assert.ok(proof, 'proof doc written');
    assert.strictEqual(proof.channel, CH0);
    assert.strictEqual(proof.awarded, 50);
    assert.strictEqual(t.h.get('users/p1/daily_points/' + DAY0).total, 50);
    assert.deepStrictEqual(t.after, [['p1', DAY0]]);
    t.add(5000);
    const again = await t.run('claim');
    assert.strictEqual(again.code, 'already');
    assert.strictEqual(again.awarded, false);
    assert.strictEqual(t.h.get('users/p1').points, 150);
    assert.strictEqual((await t.run('start')).code, 'already');
});

test('reported pauses do not count; time resumes from where it stopped', async () => {
    const t = harness();
    await t.run('start');
    t.add(30000);
    const p = await t.run('pause');
    assert.strictEqual(p.code, 'paused');
    assert.strictEqual(p.remainingMs, 30000);
    t.add(10 * 60000); // tab hidden for 10 minutes
    assert.strictEqual((await t.run('claim')).code, 'not-running');
    const r = await t.run('start');
    assert.strictEqual(r.code, 'started');
    assert.strictEqual(r.remainingMs, 30000);
    t.add(29000);
    assert.strictEqual((await t.run('claim')).code, 'too-early');
    t.add(1000);
    assert.strictEqual((await t.run('claim')).awarded, true);
});

test('a second start while running does not reset or extend the clock', async () => {
    const t = harness();
    await t.run('start');
    t.add(40000);
    const again = await t.run('start');
    assert.strictEqual(again.code, 'running');
    assert.strictEqual(again.remainingMs, 20000);
    t.add(20000);
    assert.strictEqual((await t.run('claim')).awarded, true);
});

test('the wrong channel, a missing channel and a bad action never start or pay', async () => {
    const t = harness();
    const other = et.CHANNEL_IDS.find(function (id) { return id !== CH0; });
    assert.strictEqual((await t.run('start', other)).code, 'wrong-channel');
    assert.strictEqual((await t.run('start', '')).code, 'wrong-channel');
    assert.strictEqual((await t.run('grant')).code, 'bad-action');
    t.add(120000);
    assert.strictEqual((await t.run('claim')).code, 'not-running');
    await t.run('start');
    t.add(60000);
    assert.strictEqual((await t.run('claim', other)).code, 'wrong-channel');
    assert.strictEqual(t.h.get('users/p1').points, 100);
});

test('client-sent time, day and reward fields are ignored', async () => {
    const t = harness();
    const ctx = { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'password' } } } };
    const call = et.createHandler({ db: t.h.db, admin: t.h.admin, HttpsError: HttpsError, now: function () { return T0; } });
    await call({ action: 'start', channelId: CH0, elapsedMs: 999999, day: '2026-01-01', xp: 5000 }, ctx);
    const r = await call({ action: 'claim', channelId: CH0, elapsedMs: 999999, remainingMs: 0, xp: 5000 }, ctx);
    assert.strictEqual(r.code, 'too-early');
    assert.strictEqual(t.h.get('users/p1').points, 100);
});

test('a new offset day starts a fresh clock and a fresh claim', async () => {
    const t = harness();
    await t.run('start');
    t.add(60000);
    assert.strictEqual((await t.run('claim')).awarded, true);
    const next = T0 + 24 * 3600 * 1000;
    t.at(next);
    const day1 = offsetDateKey(next);
    const ch1 = et.channelOfDay(day1);
    assert.notStrictEqual(ch1, CH0);
    assert.strictEqual((await t.run('start', CH0)).code, 'wrong-channel');
    assert.strictEqual((await t.run('start', ch1)).code, 'started');
    t.add(60000);
    const r = await t.run('claim', ch1);
    assert.strictEqual(r.awarded, true);
    assert.strictEqual(t.h.get('users/p1').points, 200);
    assert.ok(t.h.get('users/p1/daily_action_counts/' + day1 + '_explore_topic'));
});

test('a clock left running from yesterday does not carry into today', async () => {
    const t = harness();
    t.at(T0 - 24 * 3600 * 1000);
    const yday = offsetDateKey(T0 - 24 * 3600 * 1000);
    await t.run('start', et.channelOfDay(yday));
    t.at(T0);
    const r = await t.run('claim');
    assert.strictEqual(r.code, 'not-running');
    assert.strictEqual(t.h.get('users/p1').points, 100);
});

test('the daily XP taper and double XP go through planXpGrant like the other tiles', async () => {
    const t = harness({ doubleXpUntil: T0 + 3600 * 1000 });
    t.h.put('users/p1/daily_points/' + DAY0, { total: 990 });
    await t.run('start');
    t.add(60000);
    const r = await t.run('claim');
    assert.strictEqual(r.awarded, true);
    assert.strictEqual(r.doubled, true);
    // 100 boosted XP, but only 10 left before the 1,000 cap at quarter rate.
    assert.ok(r.xp > 0 && r.xp < 100, 'tapered: ' + r.xp);
    assert.strictEqual(r.tickets, 1);
});

test('held accounts, guests, anonymous and signed-out callers get nothing', async () => {
    const held = harness({ ban_reason: 'spam' });
    await held.run('start');
    held.add(60000);
    const r = await held.run('claim');
    assert.strictEqual(r.awarded, false);
    assert.strictEqual(held.h.get('users/p1').points, 100);
    const t = harness();
    await assert.rejects(t.run('start', CH0, { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'anonymous' } } } }), /Sign in required/);
    await assert.rejects(t.run('start', CH0, {}), /Must be signed in/);
    const g = harness({}, { guest: true });
    await assert.rejects(g.run('start'), /Sign in required/);
});

test('racing claims pay once', async () => {
    const t = harness();
    await t.run('start');
    t.add(61000);
    const rs = await Promise.all([t.run('claim'), t.run('claim'), t.run('claim')]);
    assert.strictEqual(rs.filter(function (r) { return r.awarded; }).length, 1);
    assert.strictEqual(t.h.get('users/p1').points, 150);
    assert.strictEqual(t.h.get('users/p1').orangeTickets, 4);
});

test('the rate limit stops a flood of calls', async () => {
    const t = harness();
    for (let i = 0; i < et.RATE_MAX; i++) await t.run('status');
    await assert.rejects(t.run('status'), /Slow down/);
    t.add(60000);
    assert.strictEqual((await t.run('status')).code, 'status');
});

test('wiring: exported, App Check enforced, kill-switch gated, client allow-listed', () => {
    const idx = read('functions/index.js');
    assert.ok(idx.includes("const { exploreTopicTimer } = require('./explore-topic-callable');"));
    assert.ok(idx.includes('exports.exploreTopicTimer = exploreTopicTimer;'));
    const cal = read('functions/explore-topic-callable.js');
    assert.ok(/enforceAppCheck:\s*true/.test(cal));
    const ks = require('../functions/src/killSwitch');
    assert.ok(ks.GATED.rewards.indexOf('exploreTopicTimer') !== -1);
    assert.ok(read('ranking.js').includes('    exploreTopicTimer: 1,'));
});

test('rules: no change needed (proof and clock docs are server-only)', () => {
    const rules = read('firestore.rules');
    assert.ok(/match \/users\/\{userId\}\/daily_action_counts\/\{docId\} \{[\s\S]*?allow write: if false;/.test(rules));
    assert.ok(rules.indexOf('match /explore_topic/') === -1, 'explore_topic falls to the catch-all deny');
    assert.ok(/match \/\{document=\*\*\} \{\s*allow read, write: if false;/.test(rules));
});

test('Today card: seventh tile, same look, n/7 counter, timer script loaded', () => {
    const html = read('index.html');
    assert.strictEqual(html, read('404.html'));
    const start = html.indexOf('<div id="em-quick-actions"');
    const end = html.indexOf('<div id="todayTrifectaChooser"');
    const block = html.slice(start, end);
    assert.strictEqual((block.match(/class="today-tile"/g) || []).length, 7);
    assert.ok(block.indexOf('id="todayExploreBtn"') > block.indexOf('id="todayFlexBtn"'));
    assert.ok(block.includes('onclick="if(window.openExploreTopic)window.openExploreTopic()"'));
    assert.ok(block.includes('<span id="todayExploreSub" style="display:block;font-size:0.65rem;color:var(--text-faint);font-weight:500;margin-top:2px;">1 min</span>'));
    assert.ok(html.includes('#em-quick-actions { display:grid; gap:8px; grid-template-columns: repeat(7, minmax(0, 1fr)); }'));
    assert.ok(html.includes('#em-quick-actions { grid-template-columns: repeat(4, minmax(0, 1fr)); }'));
    // Explore keeps its v2846 pin. The inventory sheet moved today-card to v2848 and a later draft moved the SW to v2851.
    const sw = /const CACHE_NAME = 'btc-archive-(v\d+)'/.exec(read('sw.js'))[1];
    assert.strictEqual(sw, 'v2851');
    assert.ok(html.includes('explore-topic.js?v=20261209_v2846'), 'explore-topic.js stays on its own pin');
    assert.ok(html.indexOf('today-card.js?v=20261210_v2848') > 0);
    assert.ok(html.indexOf('today-card.js?v=20261210_v2848') < html.indexOf('explore-topic.js?v=20261209_v2846'));
    const card = read('today-card.js');
    assert.ok(card.includes("{ id: 'exploreTopic', el: exploreBtn, done: !!explored }"));
    assert.ok(card.includes("window._exploreTopicDone()"));
});

test('client: timer runs only on the topic while visible, server clock decides', () => {
    const c = read('explore-topic.js');
    assert.ok(c.includes("httpsCallable('exploreTopicTimer')"));
    assert.ok(c.includes("document.visibilityState !== 'hidden'"));
    assert.ok(c.includes("window.currentPage === id"));
    assert.ok(c.includes("call('pause')"));
    assert.ok(c.includes("_explore_topic"));
    // The countdown starts only after the server confirms the clock is running.
    assert.ok(/code === 'started' \|\| d\.code === 'running'/.test(c));
    // Never sends a duration.
    assert.ok(!/elapsedMs\s*:/.test(c.split("httpsCallable('exploreTopicTimer')")[1].split('}')[0]));
    new Function(c);
});

test('client timer in a fake browser: start, hidden pause, resume, claim', async () => {
    const calls = [];
    let now = T0;
    let vis = 'visible';
    const listeners = {};
    const timers = [];
    const el = function () {
        return { style: {}, textContent: '', attrs: {}, setAttribute: function (k, v) { this.attrs[k] = v; }, classList: { toggle: function () {} } };
    };
    const els = { todayExploreBtn: el(), todayExploreSub: el() };
    let pillEl = null;
    const document = {
        readyState: 'complete',
        get visibilityState() { return vis; },
        addEventListener: function (k, fn) { listeners[k] = fn; },
        getElementById: function (id) { return id === 'exploreTopicTimer' ? pillEl : (els[id] || null); },
        createElement: function () { return el(); },
        body: { appendChild: function (e) { pillEl = e; } },
    };
    const CHANNELS = {};
    et.CHANNEL_IDS.forEach(function (id) { CHANNELS[id] = { title: id, desc: '' }; });
    const serverAnswers = [];
    const window = { currentPage: 'home', getDailyKey: function () { return DAY0; } };
    const firebase = {
        functions: function () {
            return { httpsCallable: function () { return function (body) { calls.push(body); const a = serverAnswers.shift() || { ok: true, code: 'status', remainingMs: 60000 }; return Promise.resolve({ data: a }); }; } };
        },
    };
    const auth = { currentUser: { uid: 'p1', isAnonymous: false } };
    const fakeDb = { collection: function () { return { doc: function () { return { collection: function () { return { doc: function () { return { onSnapshot: function () { return function () {}; } }; } }; } }; } }; } };
    const src = read('explore-topic.js');
    const fn = new Function('window', 'document', 'firebase', 'auth', 'db', 'CHANNELS', 'setInterval', 'Date', 'showToast', 'go', src);
    const FakeDate = { now: function () { return now; }, UTC: Date.UTC };
    const toasts = [];
    const gone = [];
    fn(window, document, firebase, auth, fakeDb, CHANNELS, function (f) { timers.push(f); }, FakeDate, function (m) { toasts.push(m); }, function (id) { gone.push(id); window.currentPage = id; });
    const flush = function () { return new Promise(function (r) { setTimeout(r, 0); }); };
    const tick = async function (ms) { now += ms; timers[0](); await flush(); await flush(); };
    assert.strictEqual(els.todayExploreSub.textContent, '1 min');
    window.openExploreTopic();
    assert.deepStrictEqual(gone, [CH0]);
    serverAnswers.push({ ok: true, code: 'started', remainingMs: 60000, running: true });
    await tick(0);
    assert.deepStrictEqual(calls[0], { action: 'start', channelId: CH0 });
    assert.ok(pillEl && pillEl.style.display === 'flex');
    await tick(1000);
    for (let i = 0; i < 29; i++) await tick(1000);
    assert.ok(/0:30/.test(pillEl.textContent), pillEl.textContent);
    vis = 'hidden';
    serverAnswers.push({ ok: true, code: 'paused', remainingMs: 30000 });
    listeners.visibilitychange();
    await flush();
    assert.strictEqual(calls[calls.length - 1].action, 'pause');
    await tick(5 * 60000);
    assert.ok(/0:30/.test(els.todayExploreSub.textContent), els.todayExploreSub.textContent);
    vis = 'visible';
    serverAnswers.push({ ok: true, code: 'started', remainingMs: 30000, running: true });
    await tick(0);
    assert.strictEqual(calls[calls.length - 1].action, 'start');
    for (let i = 0; i < 30; i++) {
        if (i === 29) serverAnswers.push({ ok: true, code: 'claimed', done: true, awarded: true, xp: 50, tickets: 1, remainingMs: 0 });
        await tick(1000);
    }
    await flush();
    assert.strictEqual(calls[calls.length - 1].action, 'claim');
    assert.ok(calls.every(function (c) { return Object.keys(c).sort().join() === 'action,channelId'; }));
    assert.strictEqual(els.todayExploreSub.textContent, 'Done');
    assert.strictEqual(window._exploreTopicDone(), true);
    assert.strictEqual(pillEl.style.display, 'none');
    assert.ok(toasts.length === 1 && /\+50 XP/.test(toasts[0]));
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
});
