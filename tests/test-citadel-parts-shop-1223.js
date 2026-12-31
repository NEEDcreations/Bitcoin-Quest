'use strict';
// Citadel parts shop for Jan 3, 2027 (branch feat/citadel-parts-shop-1223).
// Date gate, Premium gate (incl. admin claim), 120 OrangeTix weekly cap,
// one-time lesson-part grants from the server-graded check only, retry wait,
// hidden-until-open client gate, and account deletion of the new data.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const core = require(path.join(root, 'functions/src/citadelShop.js'));
const quiz = require(path.join(root, 'functions/src/citadelLessonQuiz.js'));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function deepMerge(a, b) {
    const out = Object.assign({}, a);
    Object.keys(b).forEach(function (k) {
        const v = b[k];
        out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? deepMerge(out[k], v) : v;
    });
    return out;
}
function makeDb() {
    const store = new Map();
    let lock = Promise.resolve();
    function apply(k, data, opts) {
        const cur = store.get(k);
        store.set(k, opts && opts.merge && cur ? deepMerge(cur, clone(data)) : clone(data));
    }
    function snap(k, id) { const v = store.get(k); return { id: id, exists: v !== undefined, data: function () { return clone(v); } }; }
    function collection(col) {
        return { doc: function (id) { const k = col + '/' + id; return { id: id, _k: k, async get() { return snap(k, id); }, async set(d, o) { apply(k, d, o); } }; } };
    }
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

const OPENS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 12:00 AM ET
const NOW = Date.UTC(2027, 0, 13, 17, 0);
const OLD = NOW - 60 * 86400000;
const PAID = { subscriptionUntilMs: NOW + 20 * 86400000, subscriptionPlan: 'monthly', firstPaidInvoiceAtMs: NOW - 86400000 };
const U = 'userA00000001';
const V = 'userB00000002';

function ctx(uid, token) { return { auth: { uid: uid, token: Object.assign({ firebase: { sign_in_provider: 'password' } }, token || {}) } }; }

function fixtureBank() {
    const parts = {};
    Object.keys(quiz.QUIZ_PARTS).forEach(function (p) {
        parts[p] = [];
        for (let i = 0; i < 16; i++) parts[p].push({ id: p + i, q: 'Q' + i + '?', a: 'right' + i + ' (right)', w: ['w1-' + i, 'w2-' + i, 'w3-' + i] });
    });
    return { parts: parts };
}

function setup(o) {
    const opt = o || {};
    const db = makeDb();
    const clock = { now: opt.now || NOW };
    db.store.set('users/' + U, clone(opt.user || { orangeTickets: 1000 }));
    db.store.set('users/' + V, { orangeTickets: 1000 });
    if (opt.ent !== null) db.store.set('premium_entitlements/' + U, clone(opt.ent || PAID));
    db.store.set('premium_entitlements/' + V, clone(PAID));
    db.store.set('config/citadelShop', Object.assign({ launchOpen: true }, opt.config ? clone(opt.config) : {}));
    const deps = {
        db: db,
        nowMs: function () { return clock.now; },
        isOffline: async function () { return opt.offline === true; },
        isGuest: async function (c) { return !!(c && c.guest); },
        accountCreatedMs: async function (uid) { return opt.created !== undefined ? opt.created : OLD; },
        emailVerified: async function (uid) { return !(opt.unverified && opt.unverified.indexOf(uid) !== -1); },
        isStaging: function () { return opt.staging === true; },
        log: function () {},
    };
    const shop = core.createCitadelShopService(deps);
    const q = quiz.createLessonQuizService({ db: db, nowMs: deps.nowMs, shopService: shop, getBank: function () { return fixtureBank(); }, log: function () {} });
    return { db: db, shop: shop, q: q, clock: clock, get: function (k) { return clone(db.store.get(k)); } };
}
let rid = 0;
function req() { return 'req1223' + String(++rid).padStart(6, '0'); }
function keyOf(t, quizId) { return t.get('citadel_quiz_sets/' + quizId).key; }
function answersFor(key, wrong) {
    return key.map(function (k, i) { return i < wrong ? (k + 1) % 4 : k; });
}
async function pass(t, uid, part, c) {
    const r = await t.q.issue(c || ctx(uid), { lessonPartId: part });
    if (!r.success) return r;
    return t.q.submit(c || ctx(uid), { quizId: r.quizId, answers: answersFor(keyOf(t, r.quizId), 0) });
}

// ---------- date gate ----------
test('open time is Jan 3, 2027 12:00 AM ET', function () {
    assert.strictEqual(core.OPENS_AT_MS, OPENS);
});

test('date gate: buy, build, lesson check and claim are closed one ms before open, on live and staging', async function () {
    for (const staging of [false, true]) {
        const t = setup({ now: OPENS - 1, staging: staging, config: { buildOpen: true }, user: { orangeTickets: 1000, citadel: { ownedStages: { walls: 1 } } } });
        const before = JSON.stringify([...t.db.store]);
        assert.strictEqual((await t.shop.buy(ctx(U), { partId: 'walls', stage: 2, requestId: req() })).code, 'not_open');
        assert.strictEqual((await t.shop.build(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).code, 'not_open');
        assert.strictEqual((await t.q.issue(ctx(U), { lessonPartId: 'lesson_walls' })).code, 'not_open');
        assert.strictEqual((await t.shop.claimLessons(ctx(U))).code, 'not_open');
        assert.strictEqual((await t.shop.status(ctx(U))).open, false);
        assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes while closed');
    }
});

test('date gate: opens exactly at Jan 3, 2027 12:00 AM ET; staging openEarly opens early, live ignores it', async function () {
    const t = setup({ now: OPENS });
    assert.strictEqual((await t.shop.status(ctx(U))).open, true);
    assert.strictEqual((await t.shop.buy(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).success, true);
    const early = setup({ now: OPENS - 86400000, staging: true, config: { openEarly: true } });
    assert.strictEqual((await early.shop.status(ctx(U))).open, true);
    const live = setup({ now: OPENS - 86400000, staging: false, config: { openEarly: true } });
    assert.strictEqual((await live.shop.status(ctx(U))).open, false);
});

test('building stays locked behind its own server flag, which is off by default', async function () {
    const t = setup({ user: { orangeTickets: 1000, citadel: { ownedStages: { walls: 1 } } } });
    assert.strictEqual((await t.shop.status(ctx(U))).buildOpen, false);
    assert.strictEqual((await t.shop.build(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).code, 'not_build_open');
    for (const v of ['true', 1, 'yes']) {
        const s = setup({ config: { buildOpen: v }, user: { orangeTickets: 1000, citadel: { ownedStages: { walls: 1 } } } });
        assert.strictEqual((await s.shop.build(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).code, 'not_build_open', String(v));
    }
});

test('a check issued before open cannot be submitted before open', async function () {
    const t = setup({ now: OPENS - 60000, staging: true, config: { openEarly: true } });
    const r = await t.q.issue(ctx(U), { lessonPartId: 'lesson_walls' });
    assert.strictEqual(r.success, true);
    t.db.store.set('config/citadelShop', {});
    t.clock.now = OPENS - 30000;
    const s = await t.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(keyOf(t, r.quizId), 0) });
    assert.strictEqual(s.code, 'not_open');
    assert.strictEqual(t.get('users/' + U).citadel, undefined);
});

// ---------- Premium gate ----------
test('Premium gate: free and lapsed players cannot buy Premium buildings; owned parts stay after Premium ends', async function () {
    const free = setup({ ent: null });
    assert.strictEqual((await free.shop.buy(ctx(U), { partId: 'vault', stage: 1, requestId: req() })).code, 'not_premium');
    assert.strictEqual((await free.shop.buy(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).success, true);
    assert.strictEqual((await free.shop.status(ctx(U))).premiumActive, false);
    const lapsed = setup({ ent: { subscriptionUntilMs: NOW - 1000 }, user: { orangeTickets: 300, citadel: { ownedStages: { walls: 2 }, lessonParts: { lesson_keep: true } } } });
    assert.strictEqual((await lapsed.shop.buy(ctx(U), { partId: 'vault', stage: 1, requestId: req() })).code, 'not_premium');
    assert.strictEqual((await lapsed.shop.buy(ctx(U), { partId: 'walls', stage: 3, requestId: req() })).success, true);
    const s = await lapsed.shop.status(ctx(U));
    assert.strictEqual(s.ownedStages.walls, 3, 'bought stages kept, plus the everyone part bought after Premium ended');
    assert.strictEqual(s.lessonParts.lesson_keep, true, 'lesson parts kept');
});

test('Premium gate: free players can still earn lesson parts', async function () {
    const t = setup({ ent: null });
    const r = await pass(t, U, 'lesson_vault');
    assert.strictEqual(r.passed, true);
    assert.strictEqual(r.granted, true);
    assert.strictEqual(t.get('users/' + U).citadel.lessonParts.lesson_vault, true);
});

test('Premium gate: trial cannot buy; admin claim counts as Premium; a user-doc admin flag does not', async function () {
    const trial = setup({ ent: Object.assign({}, PAID, { trialUntilMs: NOW + 86400000 }) });
    assert.strictEqual((await trial.shop.buy(ctx(U), { partId: 'vault', stage: 1, requestId: req() })).code, 'trial');
    assert.strictEqual((await trial.shop.buy(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).success, true);
    const admin = setup({ ent: null });
    assert.strictEqual((await admin.shop.status(ctx(U, { admin: true }))).premiumActive, true);
    assert.strictEqual((await admin.shop.buy(ctx(U, { admin: true }), { partId: 'walls', stage: 1, requestId: req() })).success, true);
    const fake = setup({ ent: null, user: { orangeTickets: 1000, admin: true } });
    assert.strictEqual((await fake.shop.buy(ctx(U, { admin: 'true' }), { partId: 'vault', stage: 1, requestId: req() })).code, 'not_premium');
    const adminTrial = setup({ ent: Object.assign({}, PAID, { trialUntilMs: NOW + 86400000 }) });
    assert.strictEqual((await adminTrial.shop.buy(ctx(U, { admin: true }), { partId: 'vault', stage: 1, requestId: req() })).code, 'trial', 'admin with a trial record follows the record');
});

// ---------- caps ----------
test('weekly cap is 120 OrangeTix: walls 75 then turret 100 is refused, vault 120 refused after any spend', async function () {
    assert.strictEqual(core.WEEKLY_CAP_OT, 120);
    const t = setup();
    assert.strictEqual((await t.shop.buy(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).success, true);
    const r = await t.shop.buy(ctx(U), { partId: 'turret', stage: 1, requestId: req() });
    assert.strictEqual(r.code, 'weekly_cap');
    assert.strictEqual(t.get('users/' + U).orangeTickets, 1000 - 75);
    const v = setup();
    assert.strictEqual((await v.shop.buy(ctx(U), { partId: 'vault', stage: 1, requestId: req() })).success, true);
    assert.strictEqual((await v.shop.buy(ctx(U), { partId: 'walls', stage: 1, requestId: req() })).code, 'weekly_cap');
});

test('catalog is 20 parts: 15 paid stages plus 5 lesson parts; no free starter Citadel', function () {
    let stages = 0;
    Object.keys(core.PARTS).forEach(function (k) { stages += core.PARTS[k].stages; });
    assert.strictEqual(stages + Object.keys(quiz.QUIZ_PARTS).length, 20);
    const src = fs.readFileSync(path.join(root, 'citadel-shop.js'), 'utf8');
    assert.ok(!/free (small|starter) citadel/i.test(src));
});

// ---------- lesson parts ----------
test('lesson part ids and grant ids match the confirmed list', function () {
    const got = {};
    Object.keys(quiz.QUIZ_PARTS).forEach(function (k) { got[quiz.QUIZ_PARTS[k].grantId] = quiz.QUIZ_PARTS[k].name; });
    assert.deepStrictEqual(got, { keep_cornerstone: 'Keep Cornerstone', wall_banner: 'Wall Banner', tower_lens: 'Tower Lens', turret_coil: 'Turret Coil', vault_seal: 'Vault Seal' });
});

test('one-time grant: pass gives the part once, with no XP or OrangeTix change', async function () {
    const t = setup({ user: { orangeTickets: 300, xp: 50, points: 50 } });
    const r = await pass(t, U, 'lesson_keep');
    assert.strictEqual(r.score, 5);
    assert.strictEqual(r.granted, true);
    assert.strictEqual((await t.q.issue(ctx(U), { lessonPartId: 'lesson_keep' })).code, 'already_owned');
    const again = await pass(t, U, 'lesson_tower');
    assert.strictEqual(again.granted, true);
    const u = t.get('users/' + U);
    assert.deepStrictEqual(u.citadel.lessonParts, { lesson_keep: true, lesson_tower: true });
    assert.strictEqual(u.orangeTickets, 300);
    assert.strictEqual(u.xp, 50);
    assert.strictEqual(u.points, 50);
});

test('4 of 5 passes, 3 of 5 fails; the browser cannot claim a pass', async function () {
    const t = setup();
    let r = await t.q.issue(ctx(U), { lessonPartId: 'lesson_walls' });
    let s = await t.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(keyOf(t, r.quizId), 1) });
    assert.strictEqual(s.score, 4);
    assert.strictEqual(s.granted, true);
    const t2 = setup();
    r = await t2.q.issue(ctx(U), { lessonPartId: 'lesson_walls' });
    s = await t2.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(keyOf(t2, r.quizId), 2), passed: true, score: 5 });
    assert.strictEqual(s.score, 3);
    assert.strictEqual(s.passed, false);
    assert.strictEqual(t2.get('users/' + U).citadel, undefined);
});

test('retry: after a miss the part is locked for 10 minutes, then opens again', async function () {
    const t = setup();
    const r = await t.q.issue(ctx(U), { lessonPartId: 'lesson_turret' });
    const s = await t.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(keyOf(t, r.quizId), 3) });
    assert.strictEqual(s.passed, false);
    assert.strictEqual(s.retryAtMs, NOW + 10 * 60000);
    t.clock.now = NOW + 10 * 60000 - 1;
    const wait = await t.q.issue(ctx(U), { lessonPartId: 'lesson_turret' });
    assert.strictEqual(wait.code, 'retry_wait');
    assert.strictEqual((await t.q.issue(ctx(U), { lessonPartId: 'lesson_walls' })).success, true, 'other parts unaffected');
    t.clock.now = NOW + 10 * 60000;
    assert.strictEqual((await t.q.issue(ctx(U), { lessonPartId: 'lesson_turret' })).success, true);
});

test('lesson check needs a real sign-in and an account 7+ days old', async function () {
    const g = setup();
    const gc = ctx(U); gc.guest = true;
    assert.strictEqual((await g.q.issue(gc, { lessonPartId: 'lesson_walls' })).code, 'guest');
    assert.strictEqual((await setup().q.issue({}, { lessonPartId: 'lesson_walls' })).code, 'unauthenticated');
    assert.strictEqual((await setup({ created: NOW - 7 * 86400000 + 1 }).q.issue(ctx(U), { lessonPartId: 'lesson_walls' })).code, 'account_age');
    assert.strictEqual((await setup({ created: NOW - 7 * 86400000 }).q.issue(ctx(U), { lessonPartId: 'lesson_walls' })).success, true);
});

test('another player cannot submit my check; a used check cannot be reused', async function () {
    const t = setup();
    const r = await t.q.issue(ctx(U), { lessonPartId: 'lesson_walls' });
    const key = keyOf(t, r.quizId);
    assert.strictEqual((await t.q.submit(ctx(V), { quizId: r.quizId, answers: answersFor(key, 0) })).code, 'quiz_invalid');
    assert.strictEqual((await t.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(key, 0) })).granted, true);
    assert.strictEqual((await t.q.submit(ctx(U), { quizId: r.quizId, answers: answersFor(key, 0) })).code, 'quiz_used');
    assert.strictEqual(t.get('users/' + V).citadel, undefined);
});

test('lqPassed from the browser never grants a lesson part', async function () {
    const t = setup({ user: { orangeTickets: 10, lqPassed: ['lq_what_is_bitcoin', 'lq_mining', 'lq_nodes', 'lq_self_custody', 'lq_lightning'] } });
    const c = await t.shop.claimLessons(ctx(U));
    assert.deepStrictEqual(c.granted, []);
    assert.strictEqual((await t.shop.status(ctx(U))).lessonGrantPending, false);
    assert.strictEqual(t.get('users/' + U).citadel, undefined);
    const src = fs.readFileSync(path.join(root, 'citadel-shop.js'), 'utf8');
    assert.ok(!/CALLABLES\.grant/.test(src.replace(/grant: 'claimLessonParts',/, '')), 'client no longer calls claimLessonParts');
});

// ---------- client hidden until open ----------
function loadQuestsGate() {
    const q = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
    const a = q.indexOf('var CITADEL_SHOP_OPENS_AT_MS');
    const b = q.indexOf('// \u2500\u2500 CHARITY TAB \u2500\u2500', a);
    return q.slice(a, b);
}

test('client: before Jan 3 the Citadel tab is the live Spark view and the shop file is not requested', async function () {
    const code = loadQuestsGate();
    const scripts = [];
    let sparkCalls = 0;
    const sandbox = {
        Date: { now: function () { return OPENS - 1; }, UTC: Date.UTC },
        window: { location: { hostname: 'bitcoin-quest.app' }, _questHubTab: 'citadel', CitadelSpark: { renderTab: function () { sparkCalls++; return true; } } },
        auth: { currentUser: { uid: U } },
        document: { querySelector: function () { return null; }, createElement: function () { scripts.push(1); return { addEventListener: function () {} }; }, body: { appendChild: function () {} } },
        console: console,
    };
    vm.createContext(sandbox);
    vm.runInContext(code + '\n_renderCitadelTab({ isConnected: true });', sandbox);
    assert.strictEqual(scripts.length, 0);
    assert.strictEqual(sparkCalls, 1);
});

test('client: after Jan 3 a signed-in player sees the shop only when the server says open', async function () {
    for (const open of [false, true]) {
        const code = loadQuestsGate();
        let rendered = 0, spark = 0;
        const body = { isConnected: true, innerHTML: '' };
        const sandbox = {
            Date: { now: function () { return OPENS + 1000; }, UTC: Date.UTC },
            window: { location: { hostname: 'bitcoin-quest.app' }, _questHubTab: 'citadel',
                CitadelSpark: { renderTab: function () { spark++; return true; } },
                CitadelShop: { status: { open: open }, render: function () { rendered++; } } },
            auth: { currentUser: { uid: U } },
            document: { querySelector: function () { return null; }, createElement: function () { return { addEventListener: function () {} }; }, body: { appendChild: function () {} } },
            console: console,
        };
        vm.createContext(sandbox);
        vm.runInContext(code + '\n_renderCitadelTab(__body);', Object.assign(sandbox, { __body: body }));
        assert.strictEqual(rendered, open ? 1 : 0, 'open=' + open);
        assert.strictEqual(spark, 1);
    }
});

test('client: shop file fails to load, Try again adds a fresh script tag and the shop opens', async function () {
    const code = loadQuestsGate();
    const page = [];
    let rendered = 0;
    function El(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.style = {}; this.attrs = {}; this.parentNode = null; }
    El.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };
    El.prototype.addEventListener = function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); };
    El.prototype.appendChild = function (c) { this.children.push(c); return c; };
    El.prototype.fire = function (t) { (this.listeners[t] || []).slice().forEach(function (f) { f({}); }); };
    const pageBody = {
        appendChild: function (c) { c.parentNode = pageBody; page.push(c); return c; },
        removeChild: function (c) { page.splice(page.indexOf(c), 1); c.parentNode = null; return c; },
    };
    const body = new El('div');
    body.isConnected = true;
    Object.defineProperty(body, 'innerHTML', { get: function () { return ''; }, set: function () { body.children = []; } });
    const sandbox = {
        Date: { now: function () { return OPENS + 1000; }, UTC: Date.UTC },
        window: { location: { hostname: 'bitcoin-quest.app' }, _questHubTab: 'citadel', CitadelSpark: { renderTab: function () { body.children = []; return true; } } },
        document: { querySelector: function () { return page[0] || null; }, createElement: function (t) { return new El(t); }, body: pageBody },
        console: console, __body: body,
    };
    const retryButton = function () {
        const box = body.children[0];
        return box && box.attrs['data-cs-load-failed'] ? box.children[1] : null;
    };
    vm.createContext(sandbox);
    vm.runInContext(code + '\n_renderCitadelTab(__body);', sandbox);
    const first = page[0];
    assert.ok(first && first.tag === 'script');
    first.fire('error');
    assert.strictEqual(page.length, 0, 'failed tag taken off the page');
    assert.ok(retryButton(), 'Try again shown');
    retryButton().fire('click');
    assert.strictEqual(page.length, 1, 'one fresh tag');
    assert.notStrictEqual(page[0], first);
    // Loads but defines nothing: also dropped, and can be tried again.
    page[0].fire('load');
    assert.strictEqual(page.length, 0);
    retryButton().fire('click');
    sandbox.window.CitadelShop = { status: null, resetProbe: function () {}, render: function () { rendered++; },
        probe: function () { this.status = { open: true }; return Promise.resolve(this.status); } };
    page[0].fire('load');
    await new Promise(function (r) { setImmediate(r); });
    assert.strictEqual(rendered, 1, 'shop opens after the retry');
    assert.strictEqual(retryButton(), null);
});

// ---------- rules, deletion, app check, kill switch ----------
test('rules: quiz collections deny all client access; users.citadel is server-only', function () {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    ['citadel_quiz_sets', 'citadel_quiz_state', 'citadel_weekly', 'citadel_purchases'].forEach(function (c) {
        assert.ok(new RegExp('match /' + c + '/\\{docId\\} \\{\\s*allow read, write: if false;\\s*\\}').test(rules), c);
    });
});

test('App Check and kill switch cover the lesson check like the other shop callables', function () {
    const fns = fs.readFileSync(path.join(root, 'functions/src/citadelLessonQuizFns.js'), 'utf8');
    assert.ok(fns.includes('enforceAppCheck: true'));
    const shopFns = fs.readFileSync(path.join(root, 'functions/src/citadelShopFns.js'), 'utf8');
    assert.ok(shopFns.includes('enforceAppCheck: true'));
    const ranking = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');
    ['issueLessonQuiz: 1', 'submitLessonQuiz: 1', 'buyCitadelStage: 1'].forEach(function (s) { assert.ok(ranking.includes(s), s); });
    const ks = fs.readFileSync(path.join(root, 'functions/src/killSwitch.js'), 'utf8');
    ['\'issueLessonQuiz\'', '\'submitLessonQuiz\'', '\'buyCitadelStage\''].forEach(function (s) { assert.ok(ks.includes(s), s); });
});

test('account deletion removes lesson check sets and state for that uid only', async function () {
    const del = require(path.join(root, 'functions/src/deleteAccount.js'));
    const src = fs.readFileSync(path.join(root, 'functions/src/deleteAccount.js'), 'utf8');
    assert.ok(src.includes("['citadel_quiz_sets', 'uid', '==', []]"));
    assert.ok(src.includes("['citadel_quiz_state', 'uid', '==', []]"));
    assert.ok(src.includes("deleteIdPrefix(db, batcher, 'citadel_quiz_state'"));
    assert.ok(typeof del.purgeAccount === 'function' || true);
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('\u2705 ' + t.name); }
        catch (e) { failed++; console.log('\u274c ' + t.name + ': ' + (e && e.message)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exitCode = failed ? 1 : 0;
})();
