'use strict';
// Citadel lesson check (functions/src/citadelLessonQuiz.js + the quiz modal in
// citadel-shop.js). Server grading, 4 of 5 to pass, retry wait, single-use sets
// tied to the uid, expiry, answers never sent to the client, grant once, and
// the same grant checks as claimLessonParts. No network.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
function read(f) { return fs.readFileSync(path.join(root, f), 'utf8'); }
const shopCore = require(path.join(root, 'functions/src/citadelShop.js'));
const quiz = require(path.join(root, 'functions/src/citadelLessonQuiz.js'));
const bankMod = require(path.join(root, 'functions/src/citadelQuizBank.js'));

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }

// ---------- in-memory Firestore with serialized transactions ----------
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function deepMerge(a, b) {
    const out = Object.assign({}, a);
    Object.keys(b).forEach(function (k) {
        const v = b[k];
        out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])
            ? deepMerge(out[k], v) : v;
    });
    return out;
}
function makeDb() {
    const store = new Map();
    let lock = Promise.resolve();
    function apply(k, data, opts) {
        const cur = store.get(k);
        const incoming = clone(data);
        store.set(k, opts && opts.merge && cur ? deepMerge(cur, incoming) : incoming);
    }
    function snap(k, id) {
        const v = store.get(k);
        return { id: id, exists: v !== undefined, data: function () { return clone(v); } };
    }
    function docRef(col, id) {
        const k = col + '/' + id;
        return { id: id, _k: k, async get() { return snap(k, id); }, async set(d, o) { apply(k, d, o); } };
    }
    function collection(col) { return { doc: function (id) { return docRef(col, id); } }; }
    async function runTransaction(fn) {
        let release;
        const prev = lock;
        lock = new Promise(function (r) { release = r; });
        await prev;
        const buf = [];
        const tx = {
            get: async function (ref) { return snap(ref._k, ref.id); },
            set: function (ref, d, o) { buf.push(['set', ref._k, d, o]); },
            create: function (ref, d) { buf.push(['create', ref._k, d]); },
        };
        try {
            const out = await fn(tx);
            buf.forEach(function (w) { if (w[0] === 'create' && store.has(w[1])) throw new Error('ALREADY_EXISTS'); });
            buf.forEach(function (w) { apply(w[1], w[2], w[3]); });
            return out;
        } finally { release(); }
    }
    return { store: store, collection: collection, runTransaction: runTransaction };
}

// ---------- fixtures ----------
const NOW = Date.UTC(2027, 0, 13, 17, 0); // Wed Jan 13, 2027, 12:00 PM ET (shop open)
const OLD = NOW - 60 * 86400000;
const A = 'playerUidAAA01';
const B = 'playerUidBBB02';
const GUEST = 'guestUidGGG03';
const BANNED = 'bannedUidXX04';
const PARTS = Object.keys(quiz.QUIZ_PARTS);

// Synthetic bank: the correct option always ends in "(right)" so tests can
// answer correctly or wrongly by reading only the server-side set key.
function fixtureBank() {
    const parts = {};
    PARTS.forEach(function (id) {
        parts[id] = [];
        for (let i = 1; i <= 16; i++) {
            parts[id].push({ id: id + '_' + i, q: 'FIXTURE ' + id + ' question ' + i, a: 'answer ' + i + ' (right)', w: ['wrong a' + i, 'wrong b' + i, 'wrong c' + i] });
        }
    });
    return { version: 1, parts: parts };
}

function ctx(uid) { return { auth: { uid: uid, token: { firebase: { sign_in_provider: uid === GUEST ? 'anonymous' : 'password' } } } }; }

function setup(o) {
    const opt = o || {};
    const db = makeDb();
    const logs = [];
    let clock = opt.now || NOW;
    let idSeq = 0;
    function put(k, v) { db.store.set(k, clone(v)); }
    put('users/' + A, { orangeTickets: 100 });
    put('users/' + B, { orangeTickets: 100 });
    put('users/' + GUEST, { orangeTickets: 100 });
    put('users/' + BANNED, { orangeTickets: 100, banned: true });
    if (opt.users) Object.keys(opt.users).forEach(function (u) { put('users/' + u, opt.users[u]); });
    put('config/citadelShop', Object.assign({ launchOpen: true }, opt.config || {}));
    const nowFn = function () { return clock; };
    const shopSvc = shopCore.createCitadelShopService({
        db: db,
        nowMs: nowFn,
        isOffline: async function () { return opt.offline === true; },
        isGuest: async function (c) { return c.auth.uid === GUEST; },
        accountCreatedMs: async function (uid) { return opt.created && uid in opt.created ? opt.created[uid] : OLD; },
        emailVerified: async function (uid) { return !(opt.unverified && opt.unverified.indexOf(uid) !== -1); },
        isStaging: function () { return false; },
        log: function (m) { logs.push(m); },
    });
    const bank = opt.bank === undefined ? fixtureBank() : opt.bank;
    const svc = quiz.createLessonQuizService({
        db: db,
        nowMs: nowFn,
        shopService: shopSvc,
        getBank: function () { return bank; },
        newId: function () { idSeq++; return ('00000000000000000000000000000000' + idSeq.toString(16)).slice(-32); },
        log: function (m) { logs.push(m); },
    });
    return {
        db: db, svc: svc, shop: shopSvc, logs: logs,
        get: function (k) { return clone(db.store.get(k)); },
        advance: function (ms) { clock += ms; },
    };
}

function keyOf(t, quizId) { return t.get('citadel_quiz_sets/' + quizId).key; }
// Answers with exactly `right` correct out of 5.
function answersWith(key, right) {
    return key.map(function (k, i) { return i < right ? k : (k + 1) % 4; });
}
async function issue(t, uid, part) { return t.svc.issue(ctx(uid), { lessonPartId: part }); }
async function submit(t, uid, quizId, answers) { return t.svc.submit(ctx(uid), { quizId: quizId, answers: answers }); }

// ---------- constants ----------
test('defaults: 5 questions, pass at 4, retry after 10 minutes, set valid 30 minutes', function () {
    assert.strictEqual(quiz.QUESTIONS_PER_QUIZ, 5);
    assert.strictEqual(quiz.PASS_MARK, 4);
    assert.strictEqual(quiz.RETRY_WAIT_MS, 10 * 60 * 1000);
    assert.strictEqual(quiz.QUIZ_TTL_MS, 30 * 60 * 1000);
    const src = read('functions/src/citadelLessonQuiz.js');
    assert.strictEqual((src.match(/\/\/ TODO\(phil\):/g) || []).length, 5, 'pass mark, retry wait, set expiry, two rate limits');
    assert.strictEqual(quiz.ISSUE_LIMIT_PER_PART_HOUR, 3);
    assert.strictEqual(quiz.ISSUE_LIMIT_PER_DAY, 10);
});

test('quiz parts follow /workspace/learn/citadel-lesson-parts.md and the shop lesson part ids', function () {
    assert.deepStrictEqual(PARTS.slice().sort(), Object.keys(shopCore.LESSON_PART_MAP).sort());
    const want = {
        lesson_keep: ['keep_cornerstone', 'keep', ['what-is-bitcoin', 'q__whitepaper__1', 'q__whitepaper__2']],
        lesson_walls: ['wall_banner', 'walls', ['scarcity', 'bitcoin-only']],
        lesson_tower: ['tower_lens', 'tower', ['nodes', 'mining']],
        lesson_turret: ['turret_coil', 'turret', ['lightning', 'q__lightning_node__1']],
        lesson_vault: ['vault_seal', 'vault', ['self-custody', 'privacy']],
    };
    Object.keys(want).forEach(function (id) {
        const p = quiz.QUIZ_PARTS[id];
        assert.strictEqual(p.grantId, want[id][0], id);
        assert.strictEqual(p.building, want[id][1], id);
        assert.strictEqual(shopCore.LESSON_PART_MAP[id].part, p.building, id + ' building matches the shop');
        assert.deepStrictEqual(Array.from(p.sources), want[id][2], id);
    });
});

// ---------- issue payload ----------
test('issue returns 5 questions with 4 options each and no answers or key', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    assert.strictEqual(r.success, true, JSON.stringify(r));
    assert.deepStrictEqual(Object.keys(r).sort(), ['expiresAtMs', 'lessonPartId', 'partName', 'passMark', 'questions', 'quizId', 'success', 'total']);
    assert.strictEqual(r.questions.length, 5);
    const qs = new Set();
    r.questions.forEach(function (q) {
        assert.deepStrictEqual(Object.keys(q).sort(), ['options', 'q']);
        assert.strictEqual(q.options.length, 4);
        assert.strictEqual(new Set(q.options).size, 4);
        qs.add(q.q);
    });
    assert.strictEqual(qs.size, 5, 'no repeated question');
    const json = JSON.stringify(r);
    assert.ok(!/"(a|w|key|answer|answers|correct|questionIds)"/.test(json), 'no answer fields in the payload');
    assert.strictEqual(r.expiresAtMs, NOW + quiz.QUIZ_TTL_MS);
    const set = t.get('citadel_quiz_sets/' + r.quizId);
    assert.strictEqual(set.uid, A);
    assert.strictEqual(set.key.length, 5);
    set.key.forEach(function (k, i) { assert.ok(/\(right\)$/.test(r.questions[i].options[k]), 'server key points at the right option'); });
});

test('option order is shuffled, so the right answer is not always in one slot', async function () {
    const t = setup();
    const slots = new Set();
    for (let i = 0; i < 8; i++) {
        const r = await issue(t, A, PARTS[i % PARTS.length]);
        keyOf(t, r.quizId).forEach(function (k) { slots.add(k); });
    }
    assert.ok(slots.size >= 3, 'slots used: ' + Array.from(slots).join(','));
});

// ---------- grading ----------
test('4 of 5 passes and grants the lesson part', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_vault');
    const g = await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 4));
    assert.strictEqual(g.success, true);
    assert.strictEqual(g.passed, true);
    assert.strictEqual(g.score, 4);
    assert.strictEqual(g.granted, true);
    assert.strictEqual(g.lessonParts.lesson_vault, true);
    assert.strictEqual(t.get('users/' + A).citadel.lessonParts.lesson_vault, true);
    assert.strictEqual(t.get('users/' + A).orangeTickets, 100, 'no OrangeTix or XP attached');
    assert.ok(!('retryAtMs' in g));
});

test('5 of 5 passes too', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_keep');
    const g = await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.strictEqual(g.passed, true);
    assert.strictEqual(g.score, 5);
});

test('3 of 5 fails, grants nothing, and sets a 10 minute retry', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const g = await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 3));
    assert.strictEqual(g.success, true);
    assert.strictEqual(g.passed, false);
    assert.strictEqual(g.score, 3);
    assert.strictEqual(g.granted, false);
    assert.strictEqual(g.retryAtMs, NOW + 10 * 60 * 1000);
    const u = t.get('users/' + A);
    assert.ok(!(u.citadel && u.citadel.lessonParts && u.citadel.lessonParts.lesson_walls));
    assert.ok(!('key' in t.get('citadel_quiz_sets/' + r.quizId)), 'answer key dropped once used');
});

test('submit reports only the score, not which answers were right', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const g = await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 2));
    assert.deepStrictEqual(Object.keys(g).sort(), ['granted', 'lessonPartId', 'lessonParts', 'passMark', 'passed', 'retryAtMs', 'score', 'success', 'total']);
});

// ---------- retry timing ----------
test('after a miss, a new check is refused until 10 minutes pass', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_turret');
    await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 0));
    t.advance(9 * 60 * 1000 + 59 * 1000);
    const early = await issue(t, A, 'lesson_turret');
    assert.strictEqual(early.code, 'retry_wait');
    assert.strictEqual(early.retryAtMs, NOW + 10 * 60 * 1000);
    t.advance(1000);
    const ok = await issue(t, A, 'lesson_turret');
    assert.strictEqual(ok.success, true);
    const other = await issue(t, A, 'lesson_vault');
    assert.strictEqual(other.success, true, 'the wait is per part');
});

test('a miss on one set blocks other open sets for that part (no parallel guessing)', async function () {
    const t = setup();
    const first = await issue(t, A, 'lesson_walls');
    const second = await issue(t, A, 'lesson_walls');
    const old = await submit(t, A, first.quizId, keyOf(t, first.quizId));
    assert.strictEqual(old.code, 'quiz_used', 'an older set is replaced by a newer one');
    const miss = await submit(t, A, second.quizId, answersWith(keyOf(t, second.quizId), 1));
    assert.strictEqual(miss.passed, false);
    const again = await issue(t, A, 'lesson_walls');
    assert.strictEqual(again.code, 'retry_wait');
});

// ---------- replay, forgery, other uid, expiry ----------
test('a used set cannot be submitted again', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const key = keyOf(t, r.quizId);
    const first = await submit(t, A, r.quizId, answersWith(key, 1));
    assert.strictEqual(first.passed, false);
    const replay = await submit(t, A, r.quizId, key);
    assert.strictEqual(replay.success, false);
    assert.strictEqual(replay.code, 'quiz_used');
    const u = t.get('users/' + A);
    assert.ok(!(u.citadel && u.citadel.lessonParts && u.citadel.lessonParts.lesson_walls));
});

test('two submits of one set at the same time grade once', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_tower');
    const key = keyOf(t, r.quizId);
    const out = await Promise.all([submit(t, A, r.quizId, key), submit(t, A, r.quizId, key)]);
    assert.strictEqual(out.filter(function (x) { return x.success; }).length, 1);
    assert.strictEqual(out.filter(function (x) { return x.code === 'quiz_used'; }).length, 1);
});

test('a forged set id is refused', async function () {
    const t = setup();
    await issue(t, A, 'lesson_walls');
    const forged = await submit(t, A, 'ffffffffffffffffffffffffffffffff', [0, 0, 0, 0, 0]);
    assert.strictEqual(forged.code, 'quiz_invalid');
    const bad = await submit(t, A, '../users/' + A, [0, 0, 0, 0, 0]);
    assert.strictEqual(bad.code, 'bad_request');
});

test('another player cannot submit or burn your set', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const key = keyOf(t, r.quizId);
    const theft = await submit(t, B, r.quizId, key);
    assert.strictEqual(theft.code, 'quiz_invalid');
    const ub = t.get('users/' + B);
    assert.ok(!(ub.citadel && ub.citadel.lessonParts));
    const mine = await submit(t, A, r.quizId, key);
    assert.strictEqual(mine.passed, true, 'still usable by its owner');
});

test('an expired set is refused and cannot be used later', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_vault');
    const key = keyOf(t, r.quizId);
    t.advance(quiz.QUIZ_TTL_MS + 1);
    const late = await submit(t, A, r.quizId, key);
    assert.strictEqual(late.code, 'quiz_expired');
    assert.strictEqual(t.get('citadel_quiz_sets/' + r.quizId).used, true);
    const again = await submit(t, A, r.quizId, key);
    assert.strictEqual(again.code, 'quiz_used');
    const fresh = await issue(t, A, 'lesson_vault');
    assert.strictEqual(fresh.success, true, 'expiry is not a miss, so no wait');
});

test('malformed answers are refused', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    for (const bad of [null, [0, 1, 2, 3], [0, 1, 2, 3, 4], [0, 1, 2, 3, '1'], [0.5, 1, 2, 3, 0], 'abcde']) {
        const out = await submit(t, A, r.quizId, bad);
        assert.strictEqual(out.code, 'bad_request', JSON.stringify(bad));
    }
    const ok = await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.strictEqual(ok.passed, true, 'bad calls do not burn the set');
});

// ---------- grant once ----------
test('a lesson part is granted once; a second pass grants nothing', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_keep');
    const g = await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.strictEqual(g.granted, true);
    const again = await issue(t, A, 'lesson_keep');
    assert.strictEqual(again.code, 'already_owned');
});

test('lqPassed alone never grants a part, and an owned part cannot be quizzed again', async function () {
    const t = setup({ users: { [A]: { orangeTickets: 100, lqPassed: ['lq_what_is_bitcoin'] } } });
    const c = await t.shop.claimLessons(ctx(A));
    assert.deepStrictEqual(clone(c.granted), []);
    assert.strictEqual(t.get('users/' + A).citadel, undefined);
    const r = await issue(t, A, 'lesson_walls');
    assert.strictEqual(r.success, true, 'lqPassed does not block or grant the check');
    const u = t.get('users/' + A);
    u.citadel = { lessonParts: { lesson_walls: true } };
    t.db.store.set('users/' + A, u);
    assert.strictEqual((await issue(t, A, 'lesson_walls')).code, 'already_owned');
    const c2 = await t.shop.claimLessons(ctx(A));
    assert.deepStrictEqual(clone(c2.granted), []);
});

test('if the part was granted between issue and submit, the pass grants nothing more', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const u = t.get('users/' + A);
    u.citadel = { lessonParts: { lesson_walls: true } };
    t.db.store.set('users/' + A, u);
    const g = await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.strictEqual(g.passed, true);
    assert.strictEqual(g.granted, false);
});

// ---------- reused claimLessonParts checks ----------
test('same gates as claimLessonParts: sign-in, guest, kill switch, open date, account age, ban', async function () {
    const none = await setup().svc.issue({}, { lessonPartId: 'lesson_walls' });
    assert.strictEqual(none.code, 'unauthenticated');
    assert.strictEqual((await issue(setup(), GUEST, 'lesson_walls')).code, 'guest');
    assert.strictEqual((await issue(setup({ offline: true }), A, 'lesson_walls')).code, 'kill_switch');
    assert.strictEqual((await issue(setup({ now: Date.UTC(2026, 11, 20, 17) }), A, 'lesson_walls')).code, 'not_open');
    assert.strictEqual((await issue(setup({ created: { [A]: NOW - 3 * 86400000 } }), A, 'lesson_walls')).code, 'account_age');
    assert.strictEqual((await issue(setup({ created: { [A]: NaN } }), A, 'lesson_walls')).code, 'account_age', 'unknown age fails closed');
    assert.strictEqual((await issue(setup(), BANNED, 'lesson_walls')).code, 'banned');
    const sats = setup({ users: { [B]: { orangeTickets: 1, ban_reason: 'abuse' } } });
    assert.strictEqual((await issue(sats, B, 'lesson_walls')).code, 'banned');
    assert.strictEqual((await issue(setup(), A, 'lesson_nope')).code, 'bad_request');
    assert.strictEqual((await issue(setup({ bank: null }), A, 'lesson_walls')).code, 'quiz_unavailable');
    // The claim path and the quiz path return the same codes for the same player.
    const t = setup({ created: { [A]: NOW - 86400000 } });
    assert.strictEqual((await t.shop.claimLessons(ctx(A))).code, (await issue(t, A, 'lesson_walls')).code);
});

test('the gates are checked again at submit (ban or kill switch after issue)', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    const u = t.get('users/' + A);
    u.banned = true;
    t.db.store.set('users/' + A, u);
    const g = await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.strictEqual(g.code, 'banned');
    const t2 = setup();
    const r2 = await issue(t2, A, 'lesson_walls');
    const off = quiz.createLessonQuizService({
        db: t2.db, nowMs: function () { return NOW; }, getBank: fixtureBank,
        shopService: { lessonGrantPrecheck: async function () { return { fail: { success: false, code: 'kill_switch' } }; } },
    });
    assert.strictEqual((await off.submit(ctx(A), { quizId: r2.quizId, answers: [0, 0, 0, 0, 0] })).code, 'kill_switch');
});

test('the shop service shares one precheck with claimLessonParts', function () {
    const src = read('functions/src/citadelShop.js');
    assert.ok(/async function claimLessons\(context\) \{\s+const pre = await lessonGrantPrecheck\(context\);/.test(src));
    const q = read('functions/src/citadelLessonQuiz.js');
    assert.strictEqual((q.match(/deps\.shopService\.lessonGrantPrecheck\(context\)/g) || []).length, 2);
    assert.strictEqual((q.match(/shop\.lessonGrantBlocked\(/g) || []).length, 2);
    assert.ok(read('functions/src/citadelShop.js').includes("const { rewardBlocked } = require('./cipherClaim');"));
});

// ---------- issue rate limit ----------
const HOUR = 60 * 60 * 1000;

test('rate limit: a 4th new set for one part within an hour is refused', async function () {
    const t = setup();
    for (let i = 0; i < 3; i++) {
        assert.strictEqual((await issue(t, A, 'lesson_walls')).success, true, 'set ' + (i + 1));
        t.advance(10 * 60 * 1000);
    }
    const fourth = await issue(t, A, 'lesson_walls');
    assert.strictEqual(fourth.success, false);
    assert.strictEqual(fourth.code, 'quiz_rate_limited');
    assert.strictEqual(fourth.availableAtMs, NOW + HOUR, 'the oldest of the 3 leaves the window');
    assert.strictEqual((await issue(t, A, 'lesson_vault')).success, true, 'the hour cap is per part');
    assert.strictEqual((await issue(t, B, 'lesson_walls')).success, true, 'and per uid');
});

test('rate limit: the hour window rolls over', async function () {
    const t = setup();
    for (let i = 0; i < 3; i++) await issue(t, A, 'lesson_tower');
    t.advance(HOUR - 1);
    assert.strictEqual((await issue(t, A, 'lesson_tower')).code, 'quiz_rate_limited');
    t.advance(1);
    assert.strictEqual((await issue(t, A, 'lesson_tower')).success, true, 'exactly one hour later a slot is free');
});

test('rate limit: 10 new sets per day across all parts, then the day window rolls over', async function () {
    const t = setup();
    let n = 0;
    for (let round = 0; round < 3 && n < 10; round++) {
        for (const part of PARTS) {
            if (n >= 10) break;
            assert.strictEqual((await issue(t, A, part)).success, true, 'set ' + (n + 1));
            n++;
        }
        t.advance(HOUR);
    }
    const eleventh = await issue(t, A, 'lesson_vault');
    assert.strictEqual(eleventh.code, 'quiz_rate_limited');
    assert.strictEqual(eleventh.availableAtMs, NOW + 24 * HOUR);
    t.advance(22 * HOUR - 1); // the loop left the clock at NOW + 2h
    assert.strictEqual((await issue(t, A, 'lesson_vault')).code, 'quiz_rate_limited', 'still inside the day');
    t.advance(1);
    assert.strictEqual((await issue(t, A, 'lesson_vault')).success, true, 'the first set left the 24h window');
    const rate = t.get('citadel_quiz_state/' + A + '_issues');
    assert.ok(rate.issues.length <= 10, 'old entries are pruned');
});

test('a rate-limited call does not invalidate the current newest set', async function () {
    const t = setup();
    await issue(t, A, 'lesson_keep');
    await issue(t, A, 'lesson_keep');
    const newest = await issue(t, A, 'lesson_keep');
    const before = t.get('citadel_quiz_state/' + A + '_lesson_keep');
    const refused = await issue(t, A, 'lesson_keep');
    assert.strictEqual(refused.code, 'quiz_rate_limited');
    assert.deepStrictEqual(t.get('citadel_quiz_state/' + A + '_lesson_keep'), before, 'state untouched');
    assert.strictEqual(t.get('citadel_quiz_state/' + A + '_issues').issues.length, 3, 'a refused call is not counted');
    const g = await submit(t, A, newest.quizId, keyOf(t, newest.quizId));
    assert.strictEqual(g.passed, true, 'the newest set still grades and grants');
    assert.strictEqual(g.granted, true);
});

test('the retry lock and the rate limit are separate', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_turret');
    await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 0));
    const locked = await issue(t, A, 'lesson_turret');
    assert.strictEqual(locked.code, 'retry_wait', 'a miss gives retry_wait, not quiz_rate_limited');
    assert.ok(!('availableAtMs' in locked));
    assert.strictEqual(t.get('citadel_quiz_state/' + A + '_issues').issues.length, 1, 'a locked call is not counted');
});

test('rate limit: retryAtMs under the hourly limit is when the oldest set in the hour leaves', async function () {
    const t = setup();
    for (let i = 0; i < 3; i++) { await issue(t, A, 'lesson_keep'); t.advance(5 * 60 * 1000); }
    const r = await issue(t, A, 'lesson_keep');
    assert.strictEqual(r.code, 'quiz_rate_limited');
    assert.strictEqual(r.retryAtMs, NOW + HOUR);
    assert.strictEqual(r.availableAtMs, r.retryAtMs);
    t.advance(r.retryAtMs - (NOW + 15 * 60 * 1000) - 1);
    assert.strictEqual((await issue(t, A, 'lesson_keep')).code, 'quiz_rate_limited', 'one ms before retryAtMs');
    t.advance(1);
    assert.strictEqual((await issue(t, A, 'lesson_keep')).success, true, 'free at retryAtMs');
});

test('rate limit: retryAtMs under the daily limit is when the oldest set in the day leaves', async function () {
    const t = setup();
    let n = 0;
    while (n < 10) {
        for (const part of PARTS) { if (n >= 10) break; await issue(t, A, part); n++; }
        t.advance(HOUR);
    }
    const r = await issue(t, A, 'lesson_vault');
    assert.strictEqual(r.code, 'quiz_rate_limited');
    assert.strictEqual(r.retryAtMs, NOW + 24 * HOUR);
    assert.strictEqual(r.availableAtMs, r.retryAtMs);
});

test('rate limit: when both limits are hit, retryAtMs is the later one', function () {
    const base = NOW;
    const issues = [];
    // 7 sets on other parts early in the day, then 3 on lesson_walls in the last hour.
    for (let i = 0; i < 7; i++) issues.push({ p: 'lesson_vault', t: base + i * 60000 });
    const late = base + 23 * HOUR + 30 * 60000;
    for (let i = 0; i < 3; i++) issues.push({ p: 'lesson_walls', t: late + i * 60000 });
    const now = late + 10 * 60000;
    const r = quiz.issueAllowed(issues, 'lesson_walls', now);
    assert.strictEqual(r.ok, false);
    const dayFree = base + 24 * HOUR;
    const hourFree = late + HOUR;
    assert.ok(hourFree > dayFree);
    assert.strictEqual(r.retryAtMs, hourFree, 'the hour limit frees up later than the day limit');
    const r2 = quiz.issueAllowed(issues, 'lesson_keep', now);
    assert.strictEqual(r2.retryAtMs, dayFree, 'another part only waits on the day limit');
    assert.strictEqual(quiz.issueAllowed([], 'lesson_walls', now).ok, true);
});

test('rate doc is server-only data: expireAt, uid, part ids and times only', async function () {
    const t = setup();
    await issue(t, A, 'lesson_walls');
    const rate = t.get('citadel_quiz_state/' + A + '_issues');
    assert.deepStrictEqual(Object.keys(rate).sort(), ['expireAt', 'issues', 'uid']);
    assert.deepStrictEqual(Object.keys(rate.issues[0]).sort(), ['p', 't']);
    assert.strictEqual(Date.parse(rate.expireAt), NOW + 24 * HOUR + 14 * 86400000);
});

// ---------- collect now, build later (feat/citadel-collect-build-1119) ----------
test('a quiz pass only collects the lesson part; building still needs buildOpen', async function () {
    const PREM_ENT = { subscriptionUntilMs: NOW + 20 * 86400000, subscriptionPlan: 'monthly' };
    for (const buildOpen of [false, true]) {
        const t = setup({ config: { buildOpen: buildOpen } });
        t.db.store.set('premium_entitlements/' + A, clone(PREM_ENT));
        const r = await issue(t, A, 'lesson_walls');
        const g = await submit(t, A, r.quizId, keyOf(t, r.quizId));
        assert.strictEqual(g.granted, true);
        const c = t.get('users/' + A).citadel;
        assert.deepStrictEqual(Object.keys(c), ['lessonParts'], 'quiz writes nothing but lessonParts');
        assert.ok(!c.lessonBuilt && !c.stages && !c.ownedStages);
        const b = await t.shop.build(ctx(A), { lessonPartId: 'lesson_walls', requestId: 'reqQuizBuild1' });
        if (buildOpen) {
            assert.strictEqual(b.success, true, JSON.stringify(b));
            assert.strictEqual(t.get('users/' + A).citadel.lessonBuilt.lesson_walls, true);
        } else {
            assert.strictEqual(b.code, 'not_build_open');
            assert.ok(!t.get('users/' + A).citadel.lessonBuilt);
        }
    }
});

test('quiz code never touches build state or buildOpen', function () {
    const q = read('functions/src/citadelLessonQuiz.js');
    assert.ok(!/lessonBuilt|ownedStages|stages\s*:|buildOpen|\.build\(/.test(q.replace(/\/\/.*$/gm, '')));
});

// ---------- retention, rules, logs ----------
test('records carry expireAt and no email, IP or wallet fields', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    await submit(t, A, r.quizId, answersWith(keyOf(t, r.quizId), 2));
    const set = t.get('citadel_quiz_sets/' + r.quizId);
    const st = t.get('citadel_quiz_state/' + A + '_lesson_walls');
    [set, st].forEach(function (d) {
        assert.ok(d.expireAt, 'expireAt set');
        const keys = JSON.stringify(Object.keys(d)).toLowerCase();
        ['email', 'ip', 'wallet', 'address', 'lnaddress', 'useragent'].forEach(function (bad) {
            assert.ok(!keys.includes('"' + bad), bad + ' in ' + keys);
        });
    });
    assert.strictEqual(Date.parse(set.expireAt), r.expiresAtMs + 14 * 86400000);
});

test('logs mask uids', async function () {
    const t = setup();
    const r = await issue(t, A, 'lesson_walls');
    await submit(t, A, r.quizId, keyOf(t, r.quizId));
    assert.ok(t.logs.length >= 2);
    t.logs.forEach(function (l) { assert.ok(!l.includes(A), l); });
    assert.ok(t.logs.some(function (l) { return l.includes('uid=pl\u202601'); }));
});

test('firestore.rules deny all client access to quiz collections', function () {
    const rules = read('firestore.rules');
    ['citadel_quiz_sets', 'citadel_quiz_state'].forEach(function (c) {
        assert.ok(new RegExp('match /' + c + '/\\{docId\\} \\{\\s+allow read, write: if false;\\s+\\}').test(rules), c);
    });
});

test('wiring: App Check, no secrets or service account, exported, never deployed', function () {
    const w = read('functions/src/citadelLessonQuizFns.js');
    assert.ok(w.includes('runWith({ enforceAppCheck: true })'));
    assert.ok(!/serviceAccount|secrets\s*:/.test(w));
    assert.ok(w.includes('NEVER DEPLOYED'));
    const idx = read('functions/index.js');
    assert.ok(idx.includes('exports.issueLessonQuiz = citadelLessonQuizFns.issueLessonQuiz;'));
    assert.ok(idx.includes('exports.submitLessonQuiz = citadelLessonQuizFns.submitLessonQuiz;'));
    const notes = read('NOTES.md');
    assert.ok(/issueLessonQuiz/.test(notes) && /submitLessonQuiz/.test(notes) && /NEVER DEPLOYED/.test(notes));
});

// ---------- answers stay off the client and out of git ----------
const CLIENT_FILES = ['citadel-shop.js', 'quests.js', 'learning-quests.js', 'index.html', '404.html', 'bundle.js', 'bundle.min.js', 'bundle.src.js', 'sw.js', 'data/trivia-bank.js'];

test('bank file is gitignored, untracked, and outside the hosting bundle', function () {
    const rel = 'functions/private-bank/citadel-lesson-quiz.json';
    const tracked = execFileSync('git', ['ls-files', 'functions/private-bank'], { cwd: root, encoding: 'utf8' });
    assert.ok(!tracked.includes('citadel-lesson-quiz'), 'bank must not be committed');
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', rel], { cwd: root }); } catch (e) { ignored = false; }
    assert.ok(ignored, rel + ' is gitignored');
    const hosting = JSON.parse(read('firebase.json')).hosting;
    (Array.isArray(hosting) ? hosting : [hosting]).forEach(function (h) {
        assert.ok((h.ignore || []).indexOf('functions/**') !== -1, 'hosting ignores functions/**');
    });
    assert.ok(!read('build.sh').includes('private-bank'), 'build.sh does not copy the private bank');
    CLIENT_FILES.concat(['functions/reward-banks.json']).forEach(function (f) {
        if (!fs.existsSync(path.join(root, f))) return;
        assert.ok(!read(f).includes('citadel-lesson-quiz'), f + ' names the bank');
    });
});

test('real bank (when present): 16 questions per part, valid, no em-dashes, questions not in client files', function () {
    const file = bankMod.DEFAULT_PATH;
    if (!fs.existsSync(file)) { console.log('   (private bank not present on this machine; shape test skipped)'); return; }
    const bank = JSON.parse(fs.readFileSync(file, 'utf8'));
    const check = bankMod.validateBank(bank, PARTS);
    assert.ok(check.ok, check.errors.join('; '));
    PARTS.forEach(function (id) { assert.strictEqual(bank.parts[id].length, 16, id); });
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('\u2014') && !raw.includes('\u2013'), 'no em or en dashes');
    const client = CLIENT_FILES.concat(['functions/reward-banks.json']).filter(function (f) { return fs.existsSync(path.join(root, f)); })
        .map(read).join('\n');
    PARTS.forEach(function (id) {
        bank.parts[id].forEach(function (row) {
            assert.ok(!client.includes(row.q), 'question text ships to the client: ' + row.id);
        });
    });
});

test('bank shape check rejects bad banks without echoing questions', function () {
    const good = fixtureBank();
    assert.ok(bankMod.validateBank(good, PARTS).ok);
    const short = fixtureBank(); short.parts.lesson_walls.pop();
    assert.ok(!bankMod.validateBank(short, PARTS).ok);
    const dup = fixtureBank(); dup.parts.lesson_tower[0].w[0] = dup.parts.lesson_tower[0].a;
    const res = bankMod.validateBank(dup, PARTS);
    assert.ok(!res.ok);
    assert.ok(!res.errors.join(' ').includes('FIXTURE'), 'errors never include question text');
    assert.ok(!bankMod.validateBank(null, PARTS).ok);
});

// ---------- client modal ----------
const shopSrc = read('citadel-shop.js');
const quizSrc = shopSrc.slice(shopSrc.indexOf('// ---- Lesson check modal'), shopSrc.indexOf('    function onClick(e) {'));

test('client quiz code uses safe DOM and never sets innerHTML', function () {
    assert.ok(quizSrc.length > 500);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(quizSrc));
    assert.ok(quizSrc.includes('textContent'));
    assert.ok(!/\bkey\b|answerKey|correct/.test(quizSrc), 'client never sees or names a key');
});

test('client modal: 44px close, fits 375px, joins the sheet stack', function () {
    assert.ok(/\.cs-q-close\{min-width:44px;min-height:44px;/.test(shopSrc));
    assert.ok(/\.cs-q-box\{width:100%;max-width:520px;[^}]*box-sizing:border-box;/.test(shopSrc));
    assert.ok(/\.cs-q-opt\{[^}]*min-height:44px;/.test(shopSrc));
    assert.ok(/overflow-wrap:anywhere/.test(shopSrc));
    assert.ok(quizSrc.includes("overlay.setAttribute('data-btc-sheet', '1')"));
    assert.ok(quizSrc.includes("box.setAttribute('role', 'dialog')"));
    assert.ok(quizSrc.includes('window.btcSheet.setCloser(overlay, closeQuiz)'));
});

function fakeDom() {
    function node(tag) {
        const n = {
            tagName: String(tag).toUpperCase(), childNodes: [], parentNode: null, attrs: {}, listeners: {}, style: {},
            className: '', id: '', type: '', name: '', value: '', disabled: false, _text: '',
            appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = n; n.childNodes.push(c); return c; },
            removeChild(c) { n.childNodes = n.childNodes.filter(function (x) { return x !== c; }); c.parentNode = null; return c; },
            get firstChild() { return n.childNodes[0] || null; },
            setAttribute(k, v) { n.attrs[k] = String(v); },
            getAttribute(k) { return k in n.attrs ? n.attrs[k] : null; },
            addEventListener(ev, fn) { (n.listeners[ev] = n.listeners[ev] || []).push(fn); },
            fire(ev, e) { (n.listeners[ev] || []).forEach(function (fn) { fn(e || { target: n, preventDefault() {} }); }); },
            set textContent(v) { n._text = String(v); n.childNodes = []; },
            get textContent() { return n._text + n.childNodes.map(function (c) { return c.textContent; }).join(''); },
            set innerHTML(v) { throw new Error('innerHTML used: ' + v); },
        };
        return n;
    }
    const body = node('body');
    const head = node('head');
    return {
        body: body, head: head,
        createElement: node,
        getElementById: function () { return null; },
    };
}
function all(n, pred, out) {
    out = out || [];
    if (pred(n)) out.push(n);
    n.childNodes.forEach(function (c) { all(c, pred, out); });
    return out;
}

test('modal flow: hostile text stays text, answers go back as indexes, Esc closer registered', async function () {
    const doc = fakeDom();
    const calls = [];
    const closers = [];
    const sandbox = {
        console: console, document: doc, Promise: Promise,
        window: { btcSheet: { setCloser: function (el, fn) { closers.push([el, fn]); }, sync: function () {} } },
        firebase: { functions: function () { return { httpsCallable: function (name) { return function (payload) {
            calls.push([name, JSON.parse(JSON.stringify(payload))]);
            if (name === 'issueLessonQuiz') {
                return Promise.resolve({ data: { success: true, quizId: 'a'.repeat(32), lessonPartId: 'lesson_walls', partName: '<b>Wall Banner</b>',
                    passMark: 4, total: 5, expiresAtMs: 1, questions: [0, 1, 2, 3, 4].map(function (i) {
                        return { q: '<img src=x onerror=alert(' + i + ')>', options: ['o0', 'o1', 'o2', '<script>o3</script>'] };
                    }) } });
            }
            return Promise.resolve({ data: { success: true, passed: true, score: 5, total: 5, passMark: 4, granted: true, lessonParts: { lesson_walls: true } } });
        }; } }; } },
    };
    sandbox.window.document = doc;
    vm.createContext(sandbox);
    vm.runInContext(shopSrc, sandbox, { filename: 'citadel-shop.js' });
    const CS = sandbox.window.CitadelShop;
    CS.openQuiz('lesson_walls');
    await new Promise(function (r) { setImmediate(r); });
    const overlay = doc.body.childNodes[0];
    assert.ok(overlay && overlay.getAttribute('data-btc-sheet') === '1');
    assert.strictEqual(closers.length, 1);
    assert.strictEqual(calls[0][0], 'issueLessonQuiz');
    assert.deepStrictEqual(calls[0][1], { lessonPartId: 'lesson_walls' });
    const legends = all(overlay, function (n) { return n.tagName === 'LEGEND'; });
    assert.strictEqual(legends.length, 5);
    assert.ok(legends[0].textContent.includes('<img src=x'), 'hostile text kept as plain text');
    const close = all(overlay, function (n) { return n.className === 'cs-q-close'; })[0];
    assert.strictEqual(close.getAttribute('aria-label'), 'Close');
    const radios = all(overlay, function (n) { return n.tagName === 'INPUT'; });
    assert.strictEqual(radios.length, 20);
    const send = all(overlay, function (n) { return n.tagName === 'BUTTON' && n.type === 'submit'; })[0];
    assert.strictEqual(send.disabled, true, 'submit waits for all answers');
    [2, 0, 3, 1, 2].forEach(function (pick, qi) { radios[qi * 4 + pick].fire('change'); });
    assert.strictEqual(send.disabled, false);
    const form = all(overlay, function (n) { return n.tagName === 'FORM'; })[0];
    form.fire('submit', { preventDefault: function () {} });
    await new Promise(function (r) { setImmediate(r); });
    assert.strictEqual(calls[1][0], 'submitLessonQuiz');
    assert.deepStrictEqual(calls[1][1], { quizId: 'a'.repeat(32), answers: [2, 0, 3, 1, 2] });
    assert.ok(overlay.textContent.includes('You got 5 of 5.'));
    closers[0][1]();
    assert.strictEqual(doc.body.childNodes.length, 0, 'closer removes the modal');
});

test('lesson rows offer the check only to signed-in players while open and not owned', function () {
    const sandbox = { window: {}, console: console };
    vm.createContext(sandbox);
    vm.runInContext(shopSrc, sandbox, { filename: 'citadel-shop.js' });
    const CS = sandbox.window.CitadelShop;
    const u = { created: NOW - 30 * 86400000, citadel: { lessonParts: { lesson_walls: true } } };
    const h = CS.renderHtml(CS.computeView(u, { now: NOW, signedIn: true, open: true, flags: CS.DEFAULT_FLAGS }));
    assert.strictEqual((h.match(/data-cs-quiz="/g) || []).length, 4);
    assert.ok(!h.includes('data-cs-quiz="lesson_walls"'));
    const closed = CS.renderHtml(CS.computeView(u, { now: NOW, signedIn: true, open: false, flags: CS.DEFAULT_FLAGS }));
    assert.ok(!closed.includes('data-cs-quiz'));
    const out = CS.renderHtml(CS.computeView({}, { now: NOW, signedIn: false, open: true, flags: CS.DEFAULT_FLAGS }));
    assert.ok(!out.includes('data-cs-quiz'));
});

function rateLimitedModal(retryAtMs, code) {
    const doc = fakeDom();
    const sandbox = {
        console: console, document: doc, Promise: Promise,
        window: { btcSheet: { setCloser: function () {}, sync: function () {} } },
        firebase: { functions: function () { return { httpsCallable: function () { return function () {
            return Promise.resolve({ data: { success: false, code: code || 'quiz_rate_limited', message: 'You have started a lot of checks. Please try again later.', retryAtMs: retryAtMs } });
        }; } }; } },
    };
    sandbox.window.document = doc;
    vm.createContext(sandbox);
    vm.runInContext(shopSrc, sandbox, { filename: 'citadel-shop.js' });
    return { doc: doc, CS: sandbox.window.CitadelShop };
}

test('client retryText: local time today, time and date on another day, empty when past or missing', function () {
    const sandbox = { window: {}, console: console };
    vm.createContext(sandbox);
    vm.runInContext(shopSrc, sandbox, { filename: 'citadel-shop.js' });
    const rt = sandbox.window.CitadelShop.retryText;
    const now = new Date(2027, 0, 13, 9, 0, 0).getTime(); // local 9:00 AM
    const soon = new Date(2027, 0, 13, 15, 45, 0).getTime();
    const tomorrow = new Date(2027, 0, 14, 8, 5, 0).getTime();
    const opts = { hour: 'numeric', minute: '2-digit' };
    assert.strictEqual(rt(soon, now), 'Try again at ' + new Date(soon).toLocaleTimeString([], opts) + '.');
    assert.ok(!rt(soon, now).includes(' on '), 'no date when it is today');
    const t2 = rt(tomorrow, now);
    assert.ok(t2.startsWith('Try again at ' + new Date(tomorrow).toLocaleTimeString([], opts) + ' on '), t2);
    assert.ok(t2.includes(new Date(tomorrow).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })));
    assert.strictEqual(rt(now - 1, now), '');
    assert.strictEqual(rt(undefined, now), '');
    assert.strictEqual(rt('<b>x</b>', now), '');
});

test('client modal: quiz_rate_limited shows Try again at <time> as text', async function () {
    const at = Date.now() + 3 * 86400000;
    const m = rateLimitedModal(at);
    m.CS.openQuiz('lesson_walls');
    await new Promise(function (r) { setImmediate(r); });
    const overlay = m.doc.body.childNodes[0];
    const text = overlay.textContent;
    assert.ok(text.includes('You have started a lot of checks.'));
    assert.ok(text.includes(m.CS.retryText(at)), text);
    assert.ok(text.includes('Try again at '));
    const retry = all(overlay, function (n) { return n.className === 'cs-q-msg cs-q-retry'; });
    assert.strictEqual(retry.length, 1);
    assert.strictEqual(retry[0].getAttribute('data-cs-retry-at'), String(at));
    const past = rateLimitedModal(Date.now() - 1000);
    past.CS.openQuiz('lesson_walls');
    await new Promise(function (r) { setImmediate(r); });
    assert.ok(!past.doc.body.childNodes[0].textContent.includes('Try again at'), 'no time for a past retryAtMs');
    const other = rateLimitedModal(Date.now() + 60000, 'retry_wait');
    other.CS.openQuiz('lesson_walls');
    await new Promise(function (r) { setImmediate(r); });
    assert.ok(!other.doc.body.childNodes[0].textContent.includes('Try again at'), 'only for quiz_rate_limited');
});

test('no em-dashes in new code', function () {
    ['functions/src/citadelLessonQuiz.js', 'functions/src/citadelLessonQuizFns.js', 'functions/src/citadelQuizBank.js'].forEach(function (f) {
        const s = read(f);
        assert.ok(!s.includes('\u2014') && !/\\u2014/.test(s), f);
    });
    assert.ok(!quizSrc.includes('\u2014') && !/\\u2014/.test(quizSrc));
});

test('unverified email cannot start or submit a lesson check, and nothing is granted', async function () {
    const t = setup({ unverified: [A] });
    const before = JSON.stringify([...t.db.store]);
    const r = await issue(t, A, 'lesson_walls');
    assert.strictEqual(r.code, 'email_unverified');
    assert.strictEqual(r.message, 'Verify your email to buy, build or earn Citadel parts.');
    assert.strictEqual(JSON.stringify([...t.db.store]), before);
    const ok = setup();
    const q = await issue(ok, A, 'lesson_walls');
    assert.ok(q.quizId, 'verified player gets a set');
    // Verification lost between issue and submit: submit refused, no grant.
    const lost = setup({ unverified: [A] });
    lost.db.store = ok.db.store;
    const s = await submit(lost, A, q.quizId, keyOf(ok, q.quizId));
    assert.strictEqual(s.code, 'email_unverified');
    const u = ok.get('users/' + A) || {};
    assert.ok(!(u.citadel && u.citadel.lessonParts && u.citadel.lessonParts.lesson_walls));
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); console.log('✅ ' + t.name); passed++; }
        catch (e) { console.log('❌ ' + t.name + ': ' + (e && e.message ? e.message : e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})();
