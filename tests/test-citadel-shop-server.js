'use strict';
// Citadel shop callables (functions/src/citadelShop.js). Premium gate, hard
// 120 OrangeTix weekly cap in one transaction with the debit, server prices and
// stage order, requestId idempotency, lesson grant once per uid. No network.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const core = require(path.join(root, 'functions/src/citadelShop.js'));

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
    let txCount = 0;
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
        txCount++;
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
    return { store: store, collection: collection, runTransaction: runTransaction, txCount: function () { return txCount; } };
}

// ---------- fixtures ----------
const NOW = Date.UTC(2027, 0, 13, 17, 0); // Wed Jan 13, 2027, 12:00 PM ET
const OLD = NOW - 60 * 86400000;
const PREM = 'premUid000001';
const FREE = 'freeUid000002';
const LAPSED = 'lapsUid000003';
const GUEST = 'guestUid00004';
const ACTIVE_ENT = { subscriptionUntilMs: NOW + 20 * 86400000, subscriptionPlan: 'monthly', firstPaidInvoiceAtMs: NOW - 86400000 };

function ctx(uid) { return { auth: { uid: uid, token: { firebase: { sign_in_provider: uid === GUEST ? 'anonymous' : 'password' } } } }; }
function setup(o) {
    const opt = o || {};
    const db = makeDb();
    const logs = [];
    function put(k, v) { db.store.set(k, clone(v)); }
    put('users/' + PREM, { orangeTickets: 500, lqPassed: ['lq_mining'] });
    put('users/' + FREE, { orangeTickets: 500, lqPassed: ['lq_what_is_bitcoin', 'lq_nodes', 'lq_privacy'] });
    put('users/' + LAPSED, { orangeTickets: 500, citadel: { stages: { walls: 2 } } });
    put('users/' + GUEST, { orangeTickets: 500 });
    put('premium_entitlements/' + PREM, ACTIVE_ENT);
    put('premium_entitlements/' + LAPSED, { subscriptionUntilMs: NOW - 86400000, subscriptionPlan: 'monthly' });
    put('config/citadelShop', Object.assign({ launchOpen: true }, opt.config || {}));
    const svc = core.createCitadelShopService({
        db: db,
        nowMs: function () { return opt.now || NOW; },
        isOffline: async function () { return opt.offline === true; },
        isGuest: async function (c) { return c.auth.uid === GUEST; },
        accountCreatedMs: async function (uid) { return opt.created && uid in opt.created ? opt.created[uid] : OLD; },
        emailVerified: async function (uid) { return !(opt.unverified && opt.unverified.indexOf(uid) !== -1); },
        isStaging: function () { return opt.staging === true; },
        log: function (m) { logs.push(m); },
    });
    return { db: db, svc: svc, logs: logs, get: function (k) { return clone(db.store.get(k)); } };
}
let rid = 0;
function req() { return 'req' + String(++rid).padStart(8, '0'); }
function buy(t, uid, partId, stage, requestId) { return t.svc.buy(ctx(uid), { partId: partId, stage: stage, requestId: requestId || req() }); }

// ---------- basics ----------
test('server catalog is the draft: 15 stages, 1,500 OrangeTix, cap 120', function () {
    let stages = 0, total = 0;
    Object.keys(core.PARTS).forEach(function (k) { stages += core.PARTS[k].stages; total += core.PARTS[k].stages * core.PARTS[k].price; });
    assert.strictEqual(stages, 15);
    assert.strictEqual(total, 1500);
    assert.strictEqual(core.WEEKLY_CAP_OT, 120);
    assert.strictEqual(core.MIN_ACCOUNT_AGE_DAYS, 7);
});

test('lesson map matches the client CONFIG.LESSON_PART_MAP', function () {
    const src = fs.readFileSync(path.join(root, 'citadel-shop.js'), 'utf8');
    Object.keys(core.LESSON_PART_MAP).forEach(function (id) {
        const m = core.LESSON_PART_MAP[id];
        const re = new RegExp("id: '" + id + "',\\s+part: '" + m.part + "'.*lesson: '" + m.lesson + "'");
        assert.ok(re.test(src), id);
    });
});

test('Premium buy debits OrangeTix, collects the stage into inventory, records the purchase', async function () {
    const t = setup();
    const r = await buy(t, PREM, 'walls', 1, 'reqAAAAAAAA1');
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.price, 75);
    assert.strictEqual(r.newTickets, 425);
    assert.strictEqual(r.weekSpent, 75);
    const u = t.get('users/' + PREM);
    assert.strictEqual(u.orangeTickets, 425);
    assert.strictEqual(u.citadel.ownedStages.walls, 1, 'bought stage goes to inventory');
    assert.strictEqual(u.citadel.stages, undefined, 'buying never builds');
    assert.strictEqual(r.ownedStages.walls, 1);
    assert.strictEqual(r.stages.walls, 0);
    const wk = core.weekInfo(NOW);
    const w = t.get('citadel_weekly/' + PREM + '_' + wk.key);
    assert.strictEqual(w.spent, 75);
    assert.strictEqual(new Date(w.expireAt).getTime(), wk.endMs + 14 * 86400000, 'expireAt = week end + 14 days');
    const p = t.get('citadel_purchases/' + PREM + '_reqAAAAAAAA1');
    assert.strictEqual(p.kind, 'stage');
    assert.strictEqual(p.price, 75);
    assert.ok(p.retainUntilMs > NOW + 390 * 86400000 && p.retainUntilMs < NOW + 400 * 86400000, '13 months');
    assert.strictEqual(new Date(p.expireAt).getTime(), p.retainUntilMs, 'expireAt is the same 13-month time');
});

test('purchase and counter rows carry no email, IP or wallet fields', async function () {
    const t = setup();
    await buy(t, PREM, 'walls', 1, 'reqBBBBBBBB1');
    const bad = /email|ip|wallet|lightning|lnaddress|nwc|invoice/i;
    t.db.store.forEach(function (v, k) {
        if (!/^citadel_/.test(k)) return;
        Object.keys(v).concat(Object.keys(v.result || {})).forEach(function (f) { assert.ok(!bad.test(f), k + ' field ' + f); });
    });
});

test('logs use masked uids', async function () {
    const t = setup();
    await buy(t, PREM, 'walls', 1);
    await buy(t, PREM, 'walls', 2);
    assert.ok(t.logs.length >= 2);
    t.logs.forEach(function (l) {
        assert.ok(l.indexOf(PREM) === -1 && l.indexOf(FREE) === -1, 'raw uid in log: ' + l);
    });
    assert.ok(t.logs[0].indexOf(core.maskUid(PREM)) !== -1);
});

test('client price and out-of-order stage are ignored or refused', async function () {
    const t = setup();
    const r1 = await t.svc.buy(ctx(PREM), { partId: 'walls', stage: 1, price: 1, requestId: req() });
    assert.strictEqual(r1.price, 75);
    const r2 = await buy(t, PREM, 'walls', 3);
    assert.strictEqual(r2.code, 'wrong_stage');
    const r3 = await buy(t, PREM, 'moat', 1);
    assert.strictEqual(r3.code, 'bad_request');
    const r4 = await t.svc.buy(ctx(PREM), { partId: 'walls', stage: 2, requestId: 'x' });
    assert.strictEqual(r4.code, 'bad_request');
});

test('a complete part cannot be bought again', async function () {
    const t = setup();
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { stages: { turret: 2 } } });
    assert.strictEqual((await buy(t, PREM, 'turret', 3)).code, 'already_owned');
});

test('balance below the price is refused with no debit', async function () {
    const t = setup();
    t.db.store.set('users/' + PREM, { orangeTickets: 74 });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).code, 'balance');
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 74);
});

// ---------- cap ----------
test('the 120 cap is hard: a stage over what is left is refused', async function () {
    const t = setup();
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true); // 75
    const r = await buy(t, PREM, 'walls', 2); // 75 more = 150
    assert.strictEqual(r.code, 'weekly_cap');
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 425);
    const v = await buy(t, PREM, 'vault', 1); // 120 > 45 left
    assert.strictEqual(v.code, 'weekly_cap');
});

test('cap race: parallel buys never pass 120 in a week', async function () {
    const t = setup();
    t.db.store.set('users/' + PREM, { orangeTickets: 5000 });
    const calls = [buy(t, PREM, 'walls', 1), buy(t, PREM, 'turret', 1), buy(t, PREM, 'tower', 1), buy(t, PREM, 'keep', 1), buy(t, PREM, 'vault', 1)];
    const out = await Promise.all(calls);
    const ok = out.filter(function (r) { return r.success; });
    const spent = ok.reduce(function (n, r) { return n + r.price; }, 0);
    assert.ok(spent <= 120, 'spent ' + spent);
    assert.strictEqual(ok.length, 1);
    const w = t.get('citadel_weekly/' + PREM + '_' + core.weekInfo(NOW).key);
    assert.strictEqual(w.spent, spent);
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 5000 - spent);
});

test('cap resets at Monday 12:00 AM ET', async function () {
    const t = setup({ now: NOW });
    await buy(t, PREM, 'walls', 1);
    const next = core.weekInfo(NOW).endMs;
    const t2 = setup({ now: next });
    t2.db.store.forEach(function (v, k) { t2.db.store.delete(k); });
    t.db.store.forEach(function (v, k) { t2.db.store.set(k, clone(v)); });
    const r = await buy(t2, PREM, 'walls', 2);
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.weekSpent, 75);
});

// ---------- idempotency ----------
test('double requestId returns the first result and debits once', async function () {
    const t = setup();
    const a = await buy(t, PREM, 'walls', 1, 'reqDUPLICATE1');
    const b = await buy(t, PREM, 'walls', 1, 'reqDUPLICATE1');
    assert.strictEqual(a.success, true);
    assert.strictEqual(b.success, true);
    assert.strictEqual(b.repeat, true);
    assert.strictEqual(b.newTickets, a.newTickets);
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 425);
    assert.strictEqual(t.get('users/' + PREM).citadel.ownedStages.walls, 1);
});

test('double requestId in parallel still debits once', async function () {
    const t = setup();
    const out = await Promise.all([buy(t, PREM, 'walls', 1, 'reqPARALLEL1'), buy(t, PREM, 'walls', 1, 'reqPARALLEL1')]);
    assert.ok(out.every(function (r) { return r.success; }));
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 425);
});

test('another player cannot replay someone else\u2019s requestId', async function () {
    const t = setup();
    t.db.store.set('premium_entitlements/' + FREE, ACTIVE_ENT);
    await buy(t, PREM, 'walls', 1, 'reqSHARED001');
    const r = await buy(t, FREE, 'walls', 1, 'reqSHARED001');
    assert.strictEqual(r.repeat, undefined);
    assert.strictEqual(t.get('users/' + FREE).orangeTickets, 425);
});

// ---------- gates ----------
test('free player cannot buy a Premium building, with no writes', async function () {
    const t = setup();
    const before = JSON.stringify([...t.db.store]);
    const r = await buy(t, FREE, 'vault', 1);
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.code, 'not_premium');
    assert.strictEqual(JSON.stringify([...t.db.store]), before);
});

test('free player buys an everyone building (Walls)', async function () {
    const t = setup();
    const r = await buy(t, FREE, 'walls', 1);
    assert.strictEqual(r.success, true);
    assert.strictEqual(t.get('users/' + FREE).orangeTickets, 425);
});

test('lapsed Premium cannot buy or build, and keeps bought stages', async function () {
    const t = setup({ config: { buildOpen: true } });
    assert.strictEqual((await buy(t, LAPSED, 'vault', 1)).code, 'not_premium');
    assert.strictEqual((await buy(t, LAPSED, 'walls', 3)).success, true);
    t.db.store.set('users/' + LAPSED, { orangeTickets: 500, citadel: { stages: { walls: 2 }, lessonParts: { lesson_walls: true } } });
    assert.strictEqual((await t.svc.build(ctx(LAPSED), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium');
    const s = await t.svc.status(ctx(LAPSED));
    assert.strictEqual(s.premiumActive, false);
    assert.strictEqual(s.stages.walls, 2);
});

test('guest is rejected', async function () {
    const t = setup();
    assert.strictEqual((await buy(t, GUEST, 'walls', 1)).code, 'guest');
    assert.strictEqual((await t.svc.claimLessons(ctx(GUEST))).code, 'guest');
    assert.strictEqual((await t.svc.buy({}, {})).code, 'unauthenticated');
});

test('kill switch refuses buy, build and grant', async function () {
    const t = setup({ offline: true });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).code, 'kill_switch');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'kill_switch');
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'kill_switch');
    assert.strictEqual(t.db.txCount(), 0);
});

test('account younger than 7 days cannot buy', async function () {
    const created = {};
    created[PREM] = NOW - 3 * 86400000;
    const t = setup({ created: created });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).code, 'account_age');
    const unknown = {};
    unknown[PREM] = NaN;
    assert.strictEqual((await buy(setup({ created: unknown }), PREM, 'walls', 1)).code, 'account_age', 'unknown age fails closed');
});

test('closed before Jan 3, 2027 unless staging opens early', async function () {
    const before = Date.UTC(2026, 11, 20, 17);
    assert.strictEqual((await buy(setup({ now: before }), PREM, 'walls', 1)).code, 'not_open');
    assert.strictEqual((await buy(setup({ now: before, config: { openEarly: true } }), PREM, 'walls', 1)).code, 'not_open', 'live ignores openEarly');
    const ok = await buy(setup({ now: before, config: { openEarly: true }, staging: true }), PREM, 'walls', 1);
    assert.strictEqual(ok.success, true);
});

test('lesson grant is closed before Jan 3 too; status reports no pending grant', async function () {
    const before = Date.UTC(2026, 11, 20, 17);
    const t = setup({ now: before });
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'not_open');
    assert.strictEqual(t.get('users/' + FREE).citadel, undefined, 'no grant written');
    const st = await t.svc.status(ctx(FREE));
    assert.strictEqual(st.open, false);
    assert.strictEqual(st.lessonGrantPending, false);
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'not_open', 'live ignores openEarly for grants');
    const s2 = setup({ now: before, config: { openEarly: true }, staging: true });
    // lqPassed never grants: claimLessonParts is read-only now.
    assert.deepStrictEqual((await s2.svc.claimLessons(ctx(FREE))).granted, []);
    assert.strictEqual(s2.get('users/' + FREE).citadel, undefined, 'no grant written');
});

test('a purchase row owned by another uid is never replayed', async function () {
    const t = setup({ config: { buildOpen: true } });
    // uid 'premUid000001' + '_' + 'x_reqCOLLIDE' collides with uid 'premUid000001_x' + 'reqCOLLIDE'
    t.db.store.set('premium_entitlements/premUid000001_x', ACTIVE_ENT);
    t.db.store.set('users/premUid000001_x', { orangeTickets: 500 });
    t.db.store.set('citadel_purchases/premUid000001_x_reqCOLLIDE', { uid: PREM, kind: 'stage', result: { success: true, newTickets: 1 } });
    const r = await buy(t, 'premUid000001_x', 'walls', 1, 'reqCOLLIDE');
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.code, 'bad_request');
    assert.strictEqual(r.newTickets, undefined, 'no other player data leaked');
    const b = await t.svc.build(ctx('premUid000001_x'), { lessonPartId: 'lesson_walls', requestId: 'reqCOLLIDE' });
    assert.strictEqual(b.code, 'bad_request');
});

test('openEarly is honored only when the project id is bitcoin-quest-staging', function () {
    const fns = fs.readFileSync(path.join(root, 'functions/src/citadelShopFns.js'), 'utf8');
    assert.ok(fns.includes("const STAGING_PROJECT = 'bitcoin-quest-staging';"));
    assert.ok(fns.includes('isStaging: function () { return projectId() === STAGING_PROJECT; }'));
    const src = fs.readFileSync(path.join(root, 'functions/src/citadelShop.js'), 'utf8');
    assert.ok(src.includes("openEarly: d.openEarly === true && !!(deps.isStaging && deps.isStaging())"));
});

test('kill switch gate wraps the three value callables, not status', function () {
    const ks = require(path.join(root, 'functions/src/killSwitch.js'));
    const names = ks.gatedNames();
    ['buyCitadelStage', 'buildCitadelPart', 'claimLessonParts'].forEach(function (n) { assert.ok(names.indexOf(n) !== -1, n); });
    assert.ok(names.indexOf('getCitadelShopStatus') === -1);
});

test('referral-week Premium buys only when config/citadelShop flag is on', async function () {
    const ent = Object.assign({}, ACTIVE_ENT, { referralWeekUntilMs: NOW + 86400000 });
    const t = setup();
    t.db.store.set('premium_entitlements/' + PREM, ent);
    assert.strictEqual((await buy(t, PREM, 'vault', 1)).code, 'flag_off');
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    const t2 = setup({ config: { referralWeekPremiumBuy: true } });
    t2.db.store.set('premium_entitlements/' + PREM, ent);
    // Phil Dec 23 + security review: referral weeks never count as paid Premium,
    // even with the old staging flag on.
    assert.strictEqual((await buy(t2, PREM, 'vault', 1)).success, false);
    assert.strictEqual((await buy(t2, PREM, 'walls', 1)).success, true);
});

function adminCtx(uid) { const c = ctx(uid); c.auth.token.admin = true; return c; }
const buildP = (t, uid, partId, stage, c) => t.svc.build(c || ctx(uid), { partId: partId, stage: stage, requestId: req() });

test('shared isPaidPremium: trial, unpaid trial grace, referral week, frozen and revoked are refused Premium parts, buy and build; everyone parts still allowed', async function () {
    const D = 86400000;
    const cases = {
        trial: Object.assign({}, ACTIVE_ENT, { trialUntilMs: NOW + 3 * D }),
        unpaidGrace: { subscriptionUntilMs: NOW + 2 * D, subscriptionPlan: 'monthly', trialUntilMs: NOW - D },
        referralWeek: Object.assign({}, ACTIVE_ENT, { referralWeek: true }),
        frozen: Object.assign({}, ACTIVE_ENT, { frozen: true, firstPaidInvoiceAtMs: NOW - D }),
        revoked: Object.assign({}, ACTIVE_ENT, { revoked: true, firstPaidInvoiceAtMs: NOW - D }),
    };
    for (const [name, ent] of Object.entries(cases)) {
        const t = setup({ config: { buildOpen: true, referralWeekPremiumBuy: true } });
        t.db.store.set('premium_entitlements/' + PREM, ent);
        t.db.store.set('users/' + PREM, Object.assign({}, t.get('users/' + PREM), { citadel: { ownedStages: { vault: 1 } } }));
        assert.strictEqual((await t.svc.status(ctx(PREM))).premiumForParts, false, name + ' status');
        assert.notStrictEqual((await buy(t, PREM, 'vault', 2)).success, true, name + ' buy vault');
        // Phil, Dec 23, 2026, 8:07 PM ET: a bought stage the player already owns can be built without Premium.
        assert.strictEqual((await buildP(t, PREM, 'vault', 1)).success, true, name + ' builds owned vault stage');
        assert.notStrictEqual((await buildP(t, PREM, 'vault', 2)).success, true, name + ' unowned vault stage refused');
        assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true, name + ' buy walls');
        const st = t.get('users/' + PREM).citadel;
        assert.ok(!st.ownedStages || !st.ownedStages.vault || st.ownedStages.vault === 1, name + ' nothing bought');
    }
});

test('shared isPaidPremium: paid member (and founders, prepaid) can buy a Premium part; kids/Classroom account cannot', async function () {
    const t = setup();
    t.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { firstPaidInvoiceAtMs: NOW - 86400000 }));
    assert.strictEqual((await buy(t, PREM, 'vault', 1)).success, true);
    const t2 = setup();
    t2.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { firstPaidInvoiceAtMs: NOW - 86400000 }));
    t2.db.store.set('users/' + PREM, Object.assign({}, t2.get('users/' + PREM), { classroom: true }));
    assert.notStrictEqual((await buy(t2, PREM, 'vault', 1)).success, true, 'classroom');
    assert.strictEqual((await buy(t2, PREM, 'walls', 1)).success, true, 'classroom everyone part');
});

test('admin counts as Premium for Premium parts, except an admin on a trial or referral week', async function () {
    const t = setup();
    assert.strictEqual((await t.svc.buy(adminCtx(FREE), { partId: 'vault', stage: 1, requestId: req() })).success, true, 'admin no record');
    const t2 = setup();
    t2.db.store.set('premium_entitlements/' + FREE, Object.assign({}, ACTIVE_ENT, { trialUntilMs: NOW + 86400000 }));
    assert.notStrictEqual((await t2.svc.buy(adminCtx(FREE), { partId: 'vault', stage: 1, requestId: req() })).success, true, 'admin on trial');
});

test('paid check reads the entitlement in the purchase transaction and calls the shared isPaidPremium', () => {
    const src2 = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'citadelShop.js'), 'utf8');
    assert.ok(src2.includes('paidPremiumLifetime.isPaidPremium(ent, user || {}, nowMs)'));
    assert.ok(src2.includes('accessGate(access, s[3].exists ? s[3].data() : null, user, flags'));
    assert.ok(src2.includes('accessGate(access, s[2].exists ? s[2].data() : null, s[1].data() || {}, flags'));
});


test('trial Premium cannot buy (TRIAL_CAN_BUY false)', async function () {
    const t = setup();
    t.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { trialUntilMs: NOW + 86400000 }));
    assert.strictEqual(core.TRIAL_CAN_BUY, false);
    assert.strictEqual((await buy(t, PREM, 'vault', 1)).code, 'trial');
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
});

// ---------- lesson parts ----------
test('claimLessonParts never grants from the browser lqPassed flag', async function () {
    const t = setup();
    const before = JSON.stringify([...t.db.store]);
    const a = await t.svc.claimLessons(ctx(FREE));
    assert.strictEqual(a.success, true);
    assert.deepStrictEqual(a.granted, []);
    assert.deepStrictEqual(a.lessonParts, {});
    assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
    const u = t.get('users/' + FREE);
    u.citadel = { lessonParts: { lesson_keep: true } };
    t.db.store.set('users/' + FREE, u);
    const b = await t.svc.claimLessons(ctx(FREE));
    assert.deepStrictEqual(b.lessonParts, { lesson_keep: true }, 'returns parts already earned by the lesson check');
    assert.strictEqual(u.orangeTickets, 500);
});

test('claimLessonParts in parallel grants nothing', async function () {
    const t = setup();
    const out = await Promise.all([t.svc.claimLessons(ctx(FREE)), t.svc.claimLessons(ctx(FREE))]);
    const total = out.reduce(function (n, r) { return n + r.granted.length; }, 0);
    assert.strictEqual(total, 0);
    assert.strictEqual(t.get('users/' + FREE).citadel, undefined);
});

test('grant ignores client lqProgress', async function () {
    const t = setup();
    t.db.store.set('users/' + FREE, { lqProgress: { mining: { passed: true } } });
    assert.deepStrictEqual((await t.svc.claimLessons(ctx(FREE))).granted, []);
});

test('status reports pending grant, week, flags and Premium', async function () {
    const t = setup();
    const s = await t.svc.status(ctx(FREE));
    assert.strictEqual(s.lessonGrantPending, false);
    assert.strictEqual(s.premiumActive, false);
    assert.strictEqual(s.weekCap, 120);
    assert.strictEqual(s.weekSpent, 0);
    assert.strictEqual(s.weekResetsAt, core.weekInfo(NOW).endMs);
    assert.deepStrictEqual(s.flags, { referralWeekPremiumBuy: false });
    await t.svc.claimLessons(ctx(FREE));
    assert.strictEqual((await t.svc.status(ctx(FREE))).lessonGrantPending, false);
    const p = await t.svc.status(ctx(PREM));
    assert.strictEqual(p.premiumActive, true);
});

test('build: Premium only, owned lesson part only, once, no OrangeTix', async function () {
    const t = setup({ config: { buildOpen: true } });
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_owned');
    const pu = t.get('users/' + PREM);
    pu.citadel = { lessonParts: { lesson_keep: true } }; // earned by the lesson check
    t.db.store.set('users/' + PREM, pu);
    const r = await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqBUILD0001' });
    assert.strictEqual(r.success, true);
    const again = await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqBUILD0001' });
    assert.strictEqual(again.repeat, true);
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'already_built');
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 500);
    const fu = t.get('users/' + FREE);
    fu.citadel = { lessonParts: { lesson_walls: true } };
    t.db.store.set('users/' + FREE, fu);
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium');
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_walls', requestId: req() })).success, true);
});

// ---------- week math ----------
test('week key and end in America/New_York, across DST', function () {
    assert.strictEqual(core.weekInfo(Date.UTC(2026, 10, 23, 4, 59)).key, '2026-11-16');
    assert.strictEqual(core.weekInfo(Date.UTC(2026, 10, 23, 5, 0)).key, '2026-11-23');
    assert.strictEqual(core.weekInfo(Date.UTC(2027, 2, 10, 12)).endMs, Date.UTC(2027, 2, 15, 4));
});

// ---------- wiring, rules, docs ----------
test('index exports the four callables; wiring uses guestGate, kill switch, second factor', function () {
    const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    ['getCitadelShopStatus', 'buyCitadelStage', 'buildCitadelPart', 'claimLessonParts'].forEach(function (n) {
        assert.ok(idx.includes('exports.' + n + ' = citadelShopFns.' + n + ';'), n);
    });
    const fns = fs.readFileSync(path.join(root, 'functions/src/citadelShopFns.js'), 'utf8');
    assert.ok(fns.includes('guestGate.isGuestCaller(admin, context)'));
    assert.ok(fns.includes("require('./killSwitch').isOffline(db)"));
    assert.ok(fns.includes('requireSecondFactor'));
    assert.ok(!/serviceAccount|secrets:/.test(fns), 'no secrets bound');
    const appCheckHits = (fns.match(/enforceAppCheck:\s*true/g) || []).length;
    assert.ok(appCheckHits >= 1, 'App Check is on');
    ['getCitadelShopStatus', 'buyCitadelStage', 'buildCitadelPart', 'claimLessonParts'].forEach(function (n) {
        assert.ok(new RegExp('const ' + n + ' = onCallApp\\(').test(fns), n + ' uses onCallApp');
    });
});

test('rules: citadel_* collections and users.citadel are server-write-only', function () {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    ['citadel_weekly', 'citadel_purchases', 'citadel_quiz_sets', 'citadel_quiz_state'].forEach(function (c) {
        assert.ok(new RegExp('match /' + c + '/\\{docId\\} \\{\\s*allow read, write: if false;\\s*\\}').test(rules), c);
    });
    const serverOnly = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(/\n\s*'citadel',\s*\n/.test(serverOnly.slice(0, serverOnly.indexOf('];') + 2)));
    const src = fs.readFileSync(path.join(root, 'functions/src/citadelShop.js'), 'utf8');
    const cols = src.match(/collection\('citadel_[a-z_]+'\)/g) || [];
    cols.forEach(function (c) { assert.ok(rules.includes('match /' + c.slice(12, -2) + '/'), c); });
});

test('NOTES.md lists the functions as never deployed and the retention rules', function () {
    const notes = fs.readFileSync(path.join(root, 'NOTES.md'), 'utf8');
    assert.ok(/NEVER DEPLOYED/.test(notes));
    assert.ok(/expireAt/.test(notes) && /13 months/.test(notes) && /masked uid/i.test(notes));
    assert.ok(/no TTL policy/i.test(notes));
});

test('account younger than 7 days cannot claim lesson parts', async function () {
    const created = {};
    created[FREE] = NOW - 3 * 86400000;
    const t = setup({ created: created });
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'account_age');
    assert.strictEqual(t.get('users/' + FREE).citadel, undefined, 'no grant written');
    const unknown = {};
    unknown[FREE] = NaN;
    assert.strictEqual((await setup({ created: unknown }).svc.claimLessons(ctx(FREE))).code, 'account_age', 'unknown age fails closed');
});

test('banned and rewardBlocked accounts cannot buy, build or claim lessons', async function () {
    async function refuse(t) {
        const before = JSON.stringify([...t.db.store]);
        assert.strictEqual((await buy(t, PREM, 'walls', 1)).code, 'banned');
        await t.svc.claimLessons(ctx(PREM)); // may also be banned; prepare build path separately
        assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'banned');
        assert.strictEqual((await t.svc.claimLessons(ctx(PREM))).code, 'banned');
        assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
    }
    const banned = setup({ config: { buildOpen: true } });
    banned.db.store.set('users/' + PREM, Object.assign(banned.get('users/' + PREM), { banned: true, citadel: { lessonParts: { lesson_keep: true } } }));
    await refuse(banned);
    const reason = setup({ config: { buildOpen: true } });
    reason.db.store.set('users/' + PREM, Object.assign(reason.get('users/' + PREM), { ban_reason: 'abuse', citadel: { lessonParts: { lesson_keep: true } } }));
    await refuse(reason);
    const sats = setup({ config: { buildOpen: true } });
    sats.db.store.set('users/' + PREM, Object.assign(sats.get('users/' + PREM), { satsDisabled: true, citadel: { lessonParts: { lesson_keep: true } } }));
    await refuse(sats);
    const ledger = setup({ config: { buildOpen: true } });
    ledger.db.store.set('users/' + PREM, Object.assign(ledger.get('users/' + PREM), { citadel: { lessonParts: { lesson_keep: true } } }));
    ledger.db.store.set('faucet_ledger/' + PREM, { banned: true });
    await refuse(ledger);
    // The ban check lives inside the buy and build transactions (Red Team F2).
    const src = fs.readFileSync(path.join(root, 'functions/src/citadelShop.js'), 'utf8');
    const buyAt = src.indexOf('async function buy(');
    const buildAt = src.indexOf('async function build(');
    const claimAt = src.indexOf('async function claimLessons(');
    const buyBlock = src.slice(buyAt, buildAt);
    const buildBlock = src.slice(buildAt, claimAt);
    assert.ok(buyBlock.includes('runTransaction') && buyBlock.indexOf('rewardBlocked') > buyBlock.indexOf('runTransaction'));
    assert.ok(buildBlock.includes('runTransaction') && buildBlock.indexOf('rewardBlocked') > buildBlock.indexOf('runTransaction'));
});

test('frozen, revoked and pending-start entitlements cannot buy or build', async function () {
    async function notPremium(ent) {
        const t = setup({ config: { buildOpen: true } });
        t.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, ent));
        t.db.store.set('users/' + PREM, Object.assign(t.get('users/' + PREM), { citadel: { lessonParts: { lesson_keep: true } } }));
        const beforeTickets = t.get('users/' + PREM).orangeTickets;
        assert.strictEqual((await buy(t, PREM, 'vault', 1)).code, 'not_premium');
        assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium');
        assert.strictEqual(t.get('users/' + PREM).orangeTickets, beforeTickets);
        assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
        assert.strictEqual((await t.svc.status(ctx(PREM))).premiumActive, false);
    }
    await notPremium({ frozen: true });
    await notPremium({ revoked: true });
    await notPremium({ startsAtMs: NOW + 86400000 });
});

test('first window is Jan 3 to Jan 11 by default, one 120 cap, then Monday weeks', async function () {
    const openAfternoon = Date.UTC(2027, 0, 3, 17); // Sunday Jan 3, 2027, 12:00 PM ET
    const defaultEnd = Date.UTC(2027, 0, 4, 5); // Monday 12:00 AM ET
    const jan11 = Date.UTC(2027, 0, 11, 5);
    assert.strictEqual(core.weekInfo(openAfternoon).key, '2027-01-03', 'default first window starts Jan 3');
    assert.strictEqual(core.weekInfo(openAfternoon).endMs, jan11, 'default first window ends Jan 11');
    assert.strictEqual(defaultEnd < jan11, true);
    assert.strictEqual(core.weekInfo(openAfternoon, 0).key, '2026-12-28');
    assert.strictEqual(core.weekInfo(openAfternoon, 'nope').key, '2026-12-28');
    const hooked = core.weekInfo(openAfternoon, jan11);
    assert.strictEqual(hooked.key, '2027-01-03');
    assert.strictEqual(hooked.endMs, jan11);
    assert.strictEqual(core.weekInfo(jan11, jan11).key, '2027-01-11', 'once the hook ends, Monday weeks resume');

    const t = setup({ now: openAfternoon, config: { firstWindowEndMs: jan11 } });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    const mid = Date.UTC(2027, 0, 5, 17); // Tuesday Jan 5, still inside the hooked window
    const t2 = setup({ now: mid, config: { firstWindowEndMs: jan11 } });
    t2.db.store.forEach(function (v, k) { t2.db.store.delete(k); });
    t.db.store.forEach(function (v, k) { t2.db.store.set(k, clone(v)); });
    const over = await buy(t2, PREM, 'walls', 2);
    assert.strictEqual(over.code, 'weekly_cap', 'Jan 3 spend still counts on Jan 5 when the hook is set');
    const st = await t2.svc.status(ctx(PREM));
    assert.strictEqual(st.weekResetsAt, jan11);
    assert.strictEqual(st.weekSpent, 75);

    // Default (nothing set): Jan 3 spend still counts on Jan 5, and the
    // window resets Jan 11, 12:00 AM ET.
    const dflt = setup({ now: openAfternoon });
    assert.strictEqual((await buy(dflt, PREM, 'walls', 1)).success, true);
    const dlater = setup({ now: mid });
    dlater.db.store.forEach(function (v, k) { dlater.db.store.delete(k); });
    dflt.db.store.forEach(function (v, k) { dlater.db.store.set(k, clone(v)); });
    const same = await buy(dlater, PREM, 'walls', 2);
    assert.strictEqual(same.code, 'weekly_cap', 'by default, Jan 3 spend still counts on Jan 5');
    assert.strictEqual((await dlater.svc.status(ctx(PREM))).weekResetsAt, jan11);
    const after = setup({ now: jan11 });
    after.db.store.forEach(function (v, k) { after.db.store.delete(k); });
    dflt.db.store.forEach(function (v, k) { after.db.store.set(k, clone(v)); });
    const fresh = await buy(after, PREM, 'walls', 2);
    assert.strictEqual(fresh.success, true, 'a new 120 cap starts Jan 11, 12:00 AM ET');
    assert.strictEqual(fresh.weekSpent, 75);
});

// ---------- collect now, build later (Phil, Nov 18) ----------
function buildPart(t, uid, partId, stage, requestId) {
    return t.svc.build(ctx(uid), { partId: partId, stage: stage, requestId: requestId || req() });
}

test('buy goes to inventory: stage order follows collected stages, nothing is built', async function () {
    const t = setup();
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    t.db.store.set('citadel_weekly/' + PREM + '_' + core.weekInfo(NOW).key, { weekKey: core.weekInfo(NOW).key, spent: 0 });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).code, 'wrong_stage', 'stage 1 is already collected');
    const r2 = await buy(t, PREM, 'walls', 2);
    assert.strictEqual(r2.success, true);
    const u = t.get('users/' + PREM);
    assert.deepStrictEqual(u.citadel.ownedStages, { walls: 2 });
    assert.strictEqual(u.citadel.stages, undefined);
    const s = await t.svc.status(ctx(PREM));
    assert.strictEqual(s.ownedStages.walls, 2);
    assert.strictEqual(s.stages.walls, 0);
    assert.deepStrictEqual(s.parts.walls, { owned: 2, built: 0, total: 4 });
});

test('a fully collected part cannot be bought again even before it is built', async function () {
    const t = setup();
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { turret: 2 } } });
    assert.strictEqual((await buy(t, PREM, 'turret', 3)).code, 'already_owned');
});

test('older docs: built stages count as collected', function () {
    const st = core.stateFrom({ citadel: { stages: { walls: 2 }, ownedStages: { walls: 1, keep: 9 } } });
    assert.strictEqual(st.ownedStages.walls, 2);
    assert.strictEqual(st.stages.walls, 2);
    assert.strictEqual(st.ownedStages.keep, 4, 'clamped to the part size');
});

test('build is closed while buildOpen is off, even with openEarly on staging', async function () {
    const cases = [
        setup(),
        setup({ config: { openEarly: true }, staging: true }),
        setup({ config: { buildOpen: 'true' } }),
        setup({ config: { buildOpen: 1 } }),
        setup({ now: Date.UTC(2026, 11, 1), config: { openEarly: true }, staging: true }),
    ];
    for (const t of cases) {
        t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 }, lessonParts: { lesson_keep: true } } });
        const before = JSON.stringify([...t.db.store]);
        const p = await buildPart(t, PREM, 'walls', 1);
        assert.strictEqual(p.code, 'not_build_open');
        assert.strictEqual(p.message, 'Building opens later.');
        assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_build_open');
        assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
        assert.strictEqual((await t.svc.status(ctx(PREM))).buildOpen, false);
    }
    const src = fs.readFileSync(path.join(root, 'functions/src/citadelShop.js'), 'utf8');
    assert.ok(src.includes('buildOpen: d.buildOpen === true,'), 'only a literal true opens building');
});

test('openEarly still opens buying on staging while building stays closed', async function () {
    const before = Date.UTC(2026, 11, 1);
    const t = setup({ now: before, config: { openEarly: true }, staging: true });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    const s = await t.svc.status(ctx(PREM));
    assert.strictEqual(s.open, true);
    assert.strictEqual(s.buildOpen, false);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1)).code, 'not_build_open');
});

test('build works with buildOpen: collected stage moves to built in one transaction', async function () {
    const t = setup({ config: { buildOpen: true } });
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    const tickets = t.get('users/' + PREM).orangeTickets;
    const r = await buildPart(t, PREM, 'walls', 1, 'reqBUILDW001');
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.stages.walls, 1);
    assert.strictEqual(r.ownedStages.walls, 1);
    const u = t.get('users/' + PREM);
    assert.strictEqual(u.citadel.stages.walls, 1);
    assert.strictEqual(u.citadel.ownedStages.walls, 1);
    assert.strictEqual(u.orangeTickets, tickets, 'building costs no OrangeTix');
    const row = t.get('citadel_purchases/' + PREM + '_reqBUILDW001');
    assert.strictEqual(row.kind, 'build');
    assert.strictEqual(row.partId, 'walls');
    assert.strictEqual(new Date(row.expireAt).getTime(), row.retainUntilMs);
    const s = await t.svc.status(ctx(PREM));
    assert.strictEqual(s.buildOpen, true);
    assert.deepStrictEqual(s.parts.walls, { owned: 1, built: 1, total: 4 });
});

test('double build: same requestId replays, a new requestId is refused, parallel builds once', async function () {
    const t = setup({ config: { buildOpen: true } });
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 2 } } });
    const first = await buildPart(t, PREM, 'walls', 1, 'reqDBL000001');
    assert.strictEqual(first.success, true);
    const again = await buildPart(t, PREM, 'walls', 1, 'reqDBL000001');
    assert.strictEqual(again.repeat, true);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1)).code, 'already_built');
    assert.strictEqual(t.get('users/' + PREM).citadel.stages.walls, 1);
    const par = await Promise.all([buildPart(t, PREM, 'walls', 2), buildPart(t, PREM, 'walls', 2), buildPart(t, PREM, 'walls', 2)]);
    assert.strictEqual(par.filter(function (x) { return x.success; }).length, 1);
    assert.strictEqual(t.get('users/' + PREM).citadel.stages.walls, 2);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 3)).code, 'not_collected');
});

test('cannot build a part that is not collected, or out of order', async function () {
    const t = setup({ config: { buildOpen: true } });
    const before = JSON.stringify([...t.db.store]);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1)).code, 'not_collected');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_walls', requestId: req() })).code, 'not_owned');
    assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 3 } } });
    assert.strictEqual((await buildPart(t, PREM, 'walls', 2)).code, 'wrong_stage');
    assert.strictEqual((await buildPart(t, PREM, 'walls', 0)).code, 'bad_request');
    assert.strictEqual((await buildPart(t, PREM, 'nope', 1)).code, 'bad_request');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_walls', partId: 'walls', stage: 1, requestId: req() })).code, 'bad_request');
    assert.strictEqual((await t.svc.build(ctx(PREM), { partId: 'walls', requestId: req() })).code, 'bad_request');
});

test('paid build keeps Premium, ban and kill switch checks', async function () {
    const free = setup({ config: { buildOpen: true } });
    free.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    free.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1, vault: 1 } } });
    // Phil, Dec 23, 2026, 8:07 PM ET: owned bought stages can be built without Premium; unowned ones cannot.
    assert.strictEqual((await buildPart(free, FREE, 'vault', 1)).success, true);
    assert.strictEqual((await buildPart(free, FREE, 'vault', 2)).code, 'not_premium', 'unowned stage still needs Premium');
    assert.strictEqual((await buildPart(free, FREE, 'walls', 1)).success, true);
    const banned = setup({ config: { buildOpen: true } });
    banned.db.store.set('users/' + PREM, { orangeTickets: 500, banned: true, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(banned, PREM, 'walls', 1)).code, 'banned');
    const off = setup({ config: { buildOpen: true }, offline: true });
    assert.strictEqual((await buildPart(off, PREM, 'walls', 1)).code, 'kill_switch');
    assert.strictEqual((await buildPart(setup({ config: { buildOpen: true } }), GUEST, 'walls', 1)).code, 'guest');
});

test('a buy requestId never replays as a build', async function () {
    const t = setup({ config: { buildOpen: true } });
    assert.strictEqual((await buy(t, PREM, 'walls', 1, 'reqKIND00001')).success, true);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1, 'reqKIND00001')).code, 'bad_request');
    assert.strictEqual(t.get('users/' + PREM).citadel.stages, undefined);
});

test('status fields: open, buildOpen fail closed, owned and built per part, lesson grant on open', async function () {
    const t = setup();
    t.db.store.set('users/' + PREM, { orangeTickets: 500, lqPassed: ['lq_mining'], citadel: { ownedStages: { walls: 3, keep: 1 }, stages: { walls: 1 } } });
    const s = await t.svc.status(ctx(PREM));
    assert.strictEqual(s.open, true);
    assert.strictEqual(s.buildOpen, false);
    assert.deepStrictEqual(s.parts.walls, { owned: 3, built: 1, total: 4 });
    assert.deepStrictEqual(s.parts.keep, { owned: 1, built: 0, total: 4 });
    assert.deepStrictEqual(s.parts.vault, { owned: 0, built: 0, total: 2 });
    assert.strictEqual(s.lessonGrantPending, false, 'lesson parts come only from the lesson check');
    const closed = await setup({ now: Date.UTC(2026, 11, 1), config: { buildOpen: true } }).svc.status(ctx(FREE));
    assert.strictEqual(closed.open, false);
    assert.strictEqual(closed.buildOpen, false, 'building also needs the shop to be open');
    assert.strictEqual(closed.lessonGrantPending, false);
});

test('firstWindowEndMs accepts only a Monday 12:00 AM ET, across DST', function () {
    assert.strictEqual(core.FIRST_WINDOW_END_MS, 1799643600000);
    assert.strictEqual(core.windowEndOk(1799643600000), true, 'the planned first window end');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 2, 8, 5)), true, 'Monday before the March DST change (EST)');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 2, 15, 4)), true, 'Monday after the March DST change (EDT)');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 10, 8, 5)), true, 'Monday after the November DST change (EST)');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 0, 10, 5)), false, 'Sunday 12:00 AM');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 0, 11, 6)), false, 'Monday 1:00 AM');
    assert.strictEqual(core.windowEndOk(Date.UTC(2027, 2, 15, 5)), false, 'Monday 1:00 AM EDT (old offset)');
    assert.strictEqual(core.windowEndOk(1799643600000 + 60000), false, 'Monday 12:01 AM');
    assert.strictEqual(core.windowEndOk(1799643600000 + 1), false, 'not on the minute');
    assert.strictEqual(core.windowEndOk('1799643600000'), false, 'string');
    assert.strictEqual(core.windowEndOk('nope'), false, 'non-number');
    assert.strictEqual(core.windowEndOk(NaN), false);
    assert.strictEqual(core.windowEndOk(0), false);
    assert.strictEqual(core.windowEndOk(true), false);
    assert.strictEqual(core.windowEndOk(undefined), true, 'missing means the default Jan 11 end');
    assert.strictEqual(core.windowEndOk(null), true);
});

test('a set but invalid firstWindowEndMs fails closed for status, buy and build', async function () {
    const bad = [Date.UTC(2027, 0, 10, 5), Date.UTC(2027, 0, 11, 6), 'nope', 0];
    for (const v of bad) {
        const t = setup({ config: { firstWindowEndMs: v, buildOpen: true } });
        t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
        const before = JSON.stringify([...t.db.store]);
        const st = await t.svc.status(ctx(PREM));
        assert.strictEqual(st.success, false);
        assert.strictEqual(st.code, 'bad_window_config', String(v));
        assert.ok(st.message && st.message.length > 0);
        assert.strictEqual((await buy(t, PREM, 'walls', 2)).code, 'bad_window_config');
        assert.strictEqual((await buildPart(t, PREM, 'walls', 1)).code, 'bad_window_config');
        assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
    }
    const okPre = setup({ config: { firstWindowEndMs: Date.UTC(2027, 2, 8, 5) } });
    assert.strictEqual((await okPre.svc.status(ctx(PREM))).success, true, 'Monday before DST');
    const okPost = setup({ config: { firstWindowEndMs: Date.UTC(2027, 2, 15, 4) } });
    assert.strictEqual((await okPost.svc.status(ctx(PREM))).success, true, 'Monday after DST');
    const missing = setup({ config: { buildOpen: true } });
    assert.strictEqual((await buy(missing, PREM, 'walls', 1)).success, true, 'missing value keeps Monday weeks');
});

test('a set but invalid firstWindowEndMs fails closed for claimLessons with no writes', async function () {
    const bad = [Date.UTC(2027, 0, 10, 5), Date.UTC(2027, 0, 11, 6), 'nope', 0, true];
    for (const v of bad) {
        const t = setup({ config: { firstWindowEndMs: v } });
        const before = JSON.stringify([...t.db.store]);
        const out = await t.svc.claimLessons(ctx(FREE));
        assert.strictEqual(out.success, false, String(v));
        assert.strictEqual(out.code, 'bad_window_config', String(v));
        assert.ok(out.message && out.message.length > 0);
        assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes: ' + String(v));
    }
    const valid = setup({ config: { firstWindowEndMs: Date.UTC(2027, 0, 11, 5) } });
    const a = await valid.svc.claimLessons(ctx(FREE));
    assert.strictEqual(a.success, true, 'valid first window');
    assert.deepStrictEqual(a.granted, []);
    const missing = setup();
    const b = await missing.svc.claimLessons(ctx(FREE));
    assert.strictEqual(b.success, true, 'missing value keeps Monday weeks');
    assert.deepStrictEqual(b.granted.slice().sort(), a.granted.slice().sort());
    const early = setup({ now: Date.UTC(2026, 11, 20, 17), config: { firstWindowEndMs: 'nope' } });
    assert.strictEqual((await early.svc.claimLessons(ctx(FREE))).code, 'bad_window_config', 'checked before the open gate');
});

test('build replay matches the build type: lesson and paid requestIds do not cross', async function () {
    const t = setup({ config: { buildOpen: true } });
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 2 }, lessonParts: { lesson_keep: true } } });
    const lesson = await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqSUBL00001' });
    assert.strictEqual(lesson.success, true);
    assert.strictEqual(t.get('citadel_purchases/' + PREM + '_reqSUBL00001').subtype, 'lesson');
    const paid = await buildPart(t, PREM, 'walls', 1, 'reqSUBP00001');
    assert.strictEqual(paid.success, true);
    assert.strictEqual(t.get('citadel_purchases/' + PREM + '_reqSUBP00001').subtype, 'part');
    const snap = JSON.stringify([...t.db.store]);
    const a = await buildPart(t, PREM, 'walls', 2, 'reqSUBL00001');
    assert.strictEqual(a.code, 'bad_request', 'paid build with a lesson-build requestId');
    assert.strictEqual(a.repeat, undefined);
    const b = await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqSUBP00001' });
    assert.strictEqual(b.code, 'bad_request', 'lesson build with a paid-build requestId');
    assert.strictEqual(b.repeat, undefined);
    assert.strictEqual(JSON.stringify([...t.db.store]), snap, 'no writes');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqSUBL00001' })).repeat, true);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1, 'reqSUBP00001')).repeat, true);
    // Older rows without a subtype field are typed by their fields.
    t.db.store.set('citadel_purchases/' + PREM + '_reqOLDL00001', { uid: PREM, kind: 'build', lessonPartId: 'lesson_keep', result: { success: true } });
    t.db.store.set('citadel_purchases/' + PREM + '_reqOLDP00001', { uid: PREM, kind: 'build', partId: 'walls', stage: 1, result: { success: true } });
    assert.strictEqual((await buildPart(t, PREM, 'walls', 2, 'reqOLDL00001')).code, 'bad_request');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqOLDP00001' })).code, 'bad_request');
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1, 'reqOLDP00001')).repeat, true);
});

test('a build requestId never replays as a buy', async function () {
    const t = setup({ config: { buildOpen: true } });
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 }, lessonParts: { lesson_keep: true } } });
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1, 'reqREVP00001')).success, true);
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: 'reqREVL00001' })).success, true);
    const snap = JSON.stringify([...t.db.store]);
    const p = await buy(t, PREM, 'walls', 2, 'reqREVP00001');
    assert.strictEqual(p.code, 'bad_request', 'paid build row replayed as a stage buy');
    const l = await buy(t, PREM, 'walls', 2, 'reqREVL00001');
    assert.strictEqual(l.code, 'bad_request', 'lesson build row replayed as a stage buy');
    assert.strictEqual(JSON.stringify([...t.db.store]), snap, 'no debit, no writes');
    assert.strictEqual(t.get('users/' + PREM).orangeTickets, 500);
});

test('account younger than 7 days cannot build', async function () {
    const young = NOW - 3 * 86400000;
    const t = setup({ config: { buildOpen: true }, created: { [PREM]: young } });
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 }, lessonParts: { lesson_keep: true } } });
    const before = JSON.stringify([...t.db.store]);
    const r = await buildPart(t, PREM, 'walls', 1);
    assert.strictEqual(r.code, 'account_age');
    assert.strictEqual(r.message, core.MESSAGES.account_age);
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'account_age');
    const unknown = setup({ config: { buildOpen: true }, created: { [PREM]: NaN } });
    unknown.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(unknown, PREM, 'walls', 1)).code, 'account_age', 'unknown age fails closed');
    assert.strictEqual(JSON.stringify([...t.db.store]), before, 'no writes');
    const old = setup({ config: { buildOpen: true }, created: { [PREM]: NOW - 8 * 86400000 } });
    old.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(old, PREM, 'walls', 1)).success, true);
});

test('build is closed before the shop opens even with buildOpen on', async function () {
    const before = Date.UTC(2026, 11, 1);
    const t = setup({ now: before, config: { buildOpen: true } });
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 }, lessonParts: { lesson_keep: true } } });
    const snap = JSON.stringify([...t.db.store]);
    assert.strictEqual((await buildPart(t, PREM, 'walls', 1)).code, 'not_open');
    assert.strictEqual((await t.svc.build(ctx(PREM), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_open');
    assert.strictEqual(JSON.stringify([...t.db.store]), snap, 'no writes');
    assert.strictEqual((await t.svc.status(ctx(PREM))).buildOpen, false);
    const early = setup({ now: before, config: { buildOpen: true, openEarly: true }, staging: true });
    early.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(early, PREM, 'walls', 1)).success, true, 'staging openEarly opens the shop, so building follows buildOpen');
});


test('first window edges: opens Jan 3 12:00 AM ET, stays one window until Jan 11 12:00 AM ET', async function () {
    const open = Date.UTC(2027, 0, 3, 5), jan11 = Date.UTC(2027, 0, 11, 5);
    assert.strictEqual(core.weekInfo(open - 1).key, '2026-12-28', 'before open is the plain Monday week');
    assert.strictEqual(core.weekInfo(open).key, '2027-01-03', 'open instant starts the first window');
    assert.strictEqual(core.weekInfo(open).endMs, jan11);
    assert.strictEqual(core.weekInfo(jan11 - 1).key, '2027-01-03', 'one ms before Jan 11 is still the first window');
    assert.strictEqual(core.weekInfo(jan11 - 1).endMs, jan11);
    assert.strictEqual(core.weekInfo(jan11).key, '2027-01-11', 'Jan 11 12:00 AM ET starts a normal Monday week');
    assert.strictEqual(core.weekInfo(Date.UTC(2027, 0, 18, 5)).key, '2027-01-18');
    const beforeOpen = setup({ now: open - 1 });
    const r = await buy(beforeOpen, PREM, 'walls', 1);
    assert.strictEqual(r.code, 'not_open', 'buy refused one ms before open');
    const lastMs = setup({ now: jan11 - 1 });
    assert.strictEqual((await lastMs.svc.status(ctx(PREM))).weekResetsAt, jan11);
    const atEnd = setup({ now: jan11 });
    assert.strictEqual((await atEnd.svc.status(ctx(PREM))).weekResetsAt, Date.UTC(2027, 0, 18, 5));
});

test('signed-out status returns only the open state', async function () {
    const before = Date.UTC(2026, 11, 23, 17);
    const closed = await setup({ now: before }).svc.status({});
    assert.deepStrictEqual(closed, { success: true, open: false, buildOpen: false, held: false, signedOut: true });
    const early = await setup({ now: before, config: { openEarly: true }, staging: true }).svc.status({ auth: null });
    assert.strictEqual(early.open, true, 'staging early-open flag shows for signed-out visitors');
    const after = await setup({ now: Date.UTC(2027, 0, 3, 17) }).svc.status({});
    assert.deepStrictEqual(after, { success: true, open: true, buildOpen: false, held: false, signedOut: true });
    const bad = await setup({ now: Date.UTC(2027, 0, 3, 17), config: { firstWindowEndMs: 12345 } }).svc.status({});
    assert.strictEqual(bad.open, false, 'broken window config keeps the shop closed for signed-out visitors');
});

test('no em-dashes in server code', function () {
    ['functions/src/citadelShop.js', 'functions/src/citadelShopFns.js'].forEach(function (f) {
        const s = fs.readFileSync(path.join(root, f), 'utf8');
        assert.ok(!s.includes('\u2014') && !/\\u2014/.test(s), f);
    });
});

// ---------- Dec 23 who-can-buy change, verified email, trial grace ----------
const ACCESS_EVERYONE = ['walls', 'tower'];
const ACCESS_PREMIUM = ['turret', 'vault', 'keep'];
function tickets(t, uid) { return t.get('users/' + uid).orangeTickets; }

test('access split: Walls and Node Tower for everyone, Lightning Turret, Vault and Keep Premium only', function () {
    ACCESS_EVERYONE.forEach(id => assert.strictEqual(core.partAccess(id), 'everyone', id));
    ACCESS_PREMIUM.forEach(id => assert.strictEqual(core.partAccess(id), 'premium', id));
    assert.strictEqual(core.partAccess('constructor'), 'premium');
    assert.strictEqual(core.partAccess('__proto__'), 'premium');
    assert.strictEqual(core.lessonAccess('lesson_walls'), 'everyone');
    assert.strictEqual(core.lessonAccess('lesson_tower'), 'everyone');
    ['lesson_turret', 'lesson_vault', 'lesson_keep'].forEach(id => assert.strictEqual(core.lessonAccess(id), 'premium', id));
    assert.strictEqual(ACCESS_EVERYONE.reduce((n, id) => n + core.PARTS[id].stages, 0), 7);
    assert.strictEqual(ACCESS_PREMIUM.reduce((n, id) => n + core.PARTS[id].stages, 0), 8);
});

test('free player buys Walls; Premium buildings refused with nothing charged', async function () {
    const t = setup();
    assert.strictEqual((await buy(t, FREE, 'walls', 1)).success, true);
    assert.strictEqual(tickets(t, FREE), 425);
    assert.strictEqual((await buy(t, FREE, 'tower', 1)).code, 'weekly_cap', 'shared cap: 75 + 100 > 120');
    for (const id of ACCESS_PREMIUM) {
        const before = JSON.stringify([...t.db.store]);
        const r = await buy(t, FREE, id, 1);
        assert.strictEqual(r.code, 'not_premium', id);
        assert.strictEqual(r.message, 'This part needs Premium.');
        assert.strictEqual(JSON.stringify([...t.db.store]), before, id + ' no writes');
    }
    const t2 = setup();
    assert.strictEqual((await buy(t2, FREE, 'tower', 1)).success, true);
});

test('trial and referral-week players buy everyone buildings only', async function () {
    const trial = setup();
    trial.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { trialUntilMs: NOW + 86400000 }));
    assert.strictEqual((await buy(trial, PREM, 'walls', 1)).success, true);
    assert.strictEqual((await buy(trial, PREM, 'keep', 1)).code, 'trial');
    const ref = setup();
    ref.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { referralWeekUntilMs: NOW + 86400000 }));
    assert.strictEqual((await buy(ref, PREM, 'tower', 1)).success, true);
    assert.strictEqual((await buy(ref, PREM, 'vault', 1)).code, 'flag_off');
});

test('ended trial in its unpaid 3-day grace is not paid for Premium buildings, but buys everyone buildings', async function () {
    const grace = { subscriptionUntilMs: NOW + 2 * 86400000, subscriptionPlan: 'monthly', trialUntilMs: NOW - 86400000 };
    const t = setup();
    t.db.store.set('premium_entitlements/' + PREM, grace);
    const s = await t.svc.status(ctx(PREM));
    assert.strictEqual(s.premiumActive, true, 'still reads active');
    assert.strictEqual(s.premiumForParts, false, 'but not paid for Premium parts');
    const before = tickets(t, PREM);
    assert.strictEqual((await buy(t, PREM, 'vault', 1)).code, 'trial');
    assert.strictEqual(tickets(t, PREM), before);
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    const paid = setup();
    paid.db.store.set('premium_entitlements/' + PREM, Object.assign({}, grace, { firstPaidInvoiceAtMs: NOW - 3600000 }));
    assert.strictEqual((await paid.svc.status(ctx(PREM))).premiumForParts, true);
    assert.strictEqual((await buy(paid, PREM, 'vault', 1)).success, true);
    const renew = setup();
    renew.db.store.set('premium_entitlements/' + PREM, { subscriptionUntilMs: NOW + 86400000, subscriptionPlan: 'monthly', firstPaidInvoiceAtMs: NOW - 3600000 });
    assert.strictEqual((await buy(renew, PREM, 'vault', 1)).success, true);
    const founder = setup();
    founder.db.store.set('premium_entitlements/' + PREM, Object.assign({}, grace, { founders: true }));
    assert.strictEqual((await buy(founder, PREM, 'vault', 1)).success, true);
    assert.strictEqual(core.unpaidTrialGrace(grace, NOW), true);
    assert.strictEqual(core.unpaidTrialGrace(Object.assign({}, grace, { prepaidUntilMs: NOW + 86400000 }), NOW), false);
});

test('revoked Premium cannot buy Premium buildings, keeps parts, buys everyone buildings', async function () {
    const t = setup();
    t.db.store.set('premium_entitlements/' + PREM, Object.assign({}, ACTIVE_ENT, { revoked: true }));
    t.db.store.set('users/' + PREM, { orangeTickets: 500, citadel: { ownedStages: { vault: 1 } } });
    assert.strictEqual((await buy(t, PREM, 'vault', 2)).code, 'not_premium');
    assert.strictEqual((await t.svc.status(ctx(PREM))).ownedStages.vault, 1, 'parts kept');
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
});

test('Premium ending keeps parts; the player goes on buying everyone parts only', async function () {
    const t = setup();
    t.db.store.set('premium_entitlements/' + LAPSED, { subscriptionUntilMs: NOW - 86400000, subscriptionPlan: 'monthly' });
    t.db.store.set('users/' + LAPSED, { orangeTickets: 500, citadel: { ownedStages: { keep: 2, vault: 1 } } });
    assert.strictEqual((await buy(t, LAPSED, 'keep', 3)).code, 'not_premium');
    assert.strictEqual((await buy(t, LAPSED, 'tower', 1)).success, true);
    const s = await t.svc.status(ctx(LAPSED));
    assert.strictEqual(s.ownedStages.keep, 2);
    assert.strictEqual(s.ownedStages.vault, 1);
});

test('120 cap is shared across everyone and Premium buildings', async function () {
    const t = setup();
    assert.strictEqual((await buy(t, PREM, 'walls', 1)).success, true);
    assert.strictEqual((await buy(t, PREM, 'turret', 1)).code, 'weekly_cap');
    assert.strictEqual(tickets(t, PREM), 425);
    const f = setup();
    assert.strictEqual((await buy(f, FREE, 'tower', 1)).success, true);
    assert.strictEqual((await buy(f, FREE, 'walls', 1)).code, 'weekly_cap');
});

test('forged client premium, access or building fields are ignored', async function () {
    const t = setup();
    const forged = { premium: true, premiumActive: true, premiumForParts: true, access: 'everyone', building: 'walls', part: 'walls', admin: true };
    for (const id of ACCESS_PREMIUM) {
        const r = await t.svc.buy(ctx(FREE), Object.assign({ partId: id, stage: 1, requestId: req() }, forged));
        assert.strictEqual(r.code, 'not_premium', id);
    }
    assert.strictEqual(tickets(t, FREE), 500);
    const b = setup({ config: { buildOpen: true } });
    b.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { vault: 1 }, lessonParts: { lesson_keep: true } } });
    // Owned bought stage: buildable without Premium since Phil's Dec 23, 8:07 PM ET rule; forged fields still cannot build an unowned stage.
    assert.strictEqual((await b.svc.build(ctx(FREE), Object.assign({ partId: 'vault', stage: 1, requestId: req() }, forged))).success, true);
    assert.strictEqual((await b.svc.build(ctx(FREE), Object.assign({ partId: 'vault', stage: 2, requestId: req() }, forged))).code, 'not_premium');
    assert.strictEqual((await b.svc.build(ctx(FREE), Object.assign({ lessonPartId: 'lesson_keep', requestId: req() }, forged))).code, 'not_premium');
    assert.strictEqual((await t.svc.buy(ctx(FREE), { partId: 'walls ', stage: 1, requestId: req() })).code, 'bad_request');
});

test('build split with buildOpen on: free player builds everyone buildings and their lesson parts only', async function () {
    const t = setup({ config: { buildOpen: true } });
    t.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1, tower: 1, keep: 1 }, lessonParts: { lesson_walls: true, lesson_keep: true } } });
    assert.strictEqual((await buildPart(t, FREE, 'walls', 1)).success, true);
    assert.strictEqual((await buildPart(t, FREE, 'tower', 1)).success, true);
    assert.strictEqual((await buildPart(t, FREE, 'keep', 1)).success, true, 'owned bought Keep stage can be built');
    assert.strictEqual((await buildPart(t, FREE, 'keep', 2)).code, 'not_premium', 'unowned Keep stage refused');
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_walls', requestId: req() })).success, true);
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium');
    const closed = setup();
    closed.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(closed, FREE, 'walls', 1)).code, 'not_build_open', 'buildOpen stays off');
});

test('unverified email is refused on buy, build and lesson claims, with nothing charged', async function () {
    const t = setup({ unverified: [FREE, PREM], config: { buildOpen: true } });
    t.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 }, lessonParts: { lesson_walls: true } } });
    const before = JSON.stringify([...t.db.store]);
    const r = await buy(t, FREE, 'walls', 1);
    assert.strictEqual(r.code, 'email_unverified');
    assert.strictEqual(r.message, 'Verify your email to buy, build or earn Citadel parts.');
    assert.strictEqual((await buy(t, PREM, 'vault', 1)).code, 'email_unverified');
    assert.strictEqual((await buildPart(t, FREE, 'walls', 1)).code, 'email_unverified');
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_walls', requestId: req() })).code, 'email_unverified');
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'email_unverified');
    assert.strictEqual((await t.svc.lessonGrantPrecheck(ctx(FREE))).fail.code, 'email_unverified');
    assert.strictEqual(JSON.stringify([...t.db.store]), before, 'nothing written');
    assert.strictEqual((await t.svc.status(ctx(FREE))).emailVerified, false);
    t.db.store.set('users/' + FREE, Object.assign(t.get('users/' + FREE), { emailVerified: true, email_verified: true }));
    assert.strictEqual((await buy(t, FREE, 'walls', 2)).code, 'email_unverified');
});

test('email check reads the Auth record and fails closed without the dependency', async function () {
    const src = fs.readFileSync(path.join(root, 'functions/src/citadelShopFns.js'), 'utf8');
    assert.ok(src.includes('rec.email && rec.emailVerified === true'), 'email comes from the Auth record');
    const shopSrc = fs.readFileSync(path.join(root, 'functions/src/citadelShop.js'), 'utf8');
    assert.ok(shopSrc.includes("if (typeof deps.emailVerified !== 'function') return false; // fail closed"));
});

test('status tells the client the per-building access', async function () {
    const t = setup();
    const s = await t.svc.status(ctx(FREE));
    assert.deepStrictEqual(s.access.buildings, { walls: 'everyone', turret: 'premium', vault: 'premium', tower: 'everyone', keep: 'premium' });
    assert.strictEqual(s.access.lessonParts.lesson_walls, 'everyone');
    assert.strictEqual(s.access.lessonParts.lesson_keep, 'premium');
    assert.strictEqual(s.premiumForParts, false);
    assert.strictEqual((await t.svc.status(ctx(PREM))).premiumForParts, true);
    const signedOut = await t.svc.status({});
    assert.deepStrictEqual(Object.keys(signedOut).sort(), ['buildOpen', 'held', 'open', 'signedOut', 'success']);
});

test('Premium launch signal: premium_config/settings.checkoutEnabled must be literally true, missing means not available', async function () {
    const t0 = setup();
    assert.strictEqual((await t0.svc.status(ctx(FREE))).premiumAvailable, false, 'no config doc');
    for (const [val, want] of [[true, true], [false, false], ['true', false], [1, false]]) {
        const t = setup();
        t.db.store.set('premium_config/settings', { checkoutEnabled: val });
        assert.strictEqual((await t.svc.status(ctx(FREE))).premiumAvailable, want, 'checkoutEnabled ' + JSON.stringify(val));
    }
    const t2 = setup();
    t2.db.store.set('premium_config/settings', { lightningEnabled: true });
    assert.strictEqual((await t2.svc.status(ctx(FREE))).premiumAvailable, false, 'field missing');
});

test('Premium not deployed: free player buys everyone parts and earns lesson parts; Premium parts refused on the server', async function () {
    const t = setup({ config: { buildOpen: true } });
    assert.strictEqual((await t.svc.status(ctx(FREE))).premiumAvailable, false);
    assert.strictEqual((await buy(t, FREE, 'walls', 1)).success, true);
    for (const id of ['turret', 'vault', 'keep']) assert.strictEqual((await buy(t, FREE, id, 1)).code, 'not_premium', id);
    t.db.store.set('users/' + FREE, Object.assign(t.get('users/' + FREE), { citadel: { ownedStages: { walls: 1, vault: 1 }, lessonParts: { lesson_walls: true, lesson_vault: true, lesson_keep: true } } }));
    assert.strictEqual((await buildPart(t, FREE, 'walls', 1)).success, true);
    assert.strictEqual((await buildPart(t, FREE, 'vault', 1)).success, true, 'owned bought Vault stage can be built');
    assert.strictEqual((await buildPart(t, FREE, 'vault', 2)).code, 'not_premium', 'unowned Vault stage refused');
    assert.strictEqual((await t.svc.build(ctx(FREE), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium');
    assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).success, true);

// ---------- Hold the shop until Premium is ready (Phil, Dec 23, 2026, 7:39 PM ET) ----------
test('launchOpen: before Jan 3 closed; after Jan 3 only a literal true opens; held gives the same "held" reason everywhere', async function () {
    const before = Date.UTC(2027, 0, 2, 17);
    const after = Date.UTC(2027, 0, 3, 17);
    const t0 = setup({ now: before, config: { launchOpen: true } });
    assert.strictEqual((await t0.svc.status(ctx(FREE))).open, false, 'before date, even with launchOpen');
    assert.strictEqual((await buy(t0, FREE, 'walls', 1)).code, 'not_open');
    for (const val of [undefined, false, 'true', 1, null]) {
        const cfg = val === undefined ? { launchOpen: undefined } : { launchOpen: val, buildOpen: true };
        const t = setup({ now: after, config: cfg });
        t.db.store.set('config/citadelShop', Object.assign({}, t.get('config/citadelShop'), val === undefined ? {} : { launchOpen: val }));
        if (val === undefined) { const c = Object.assign({}, t.get('config/citadelShop')); delete c.launchOpen; t.db.store.set('config/citadelShop', c); }
        const st = await t.svc.status(ctx(FREE));
        assert.strictEqual(st.open, false, 'launchOpen ' + JSON.stringify(val));
        assert.strictEqual(st.held, true, 'held ' + JSON.stringify(val));
        assert.strictEqual(st.buildOpen, false, 'building held');
        assert.strictEqual((await t.svc.status({})).held, true, 'signed-out held');
        assert.strictEqual((await buy(t, FREE, 'walls', 1)).code, 'held');
        assert.strictEqual((await t.svc.build(ctx(FREE), { partId: 'walls', stage: 1, requestId: req() })).code, 'held');
        assert.strictEqual((await t.svc.claimLessons(ctx(FREE))).code, 'held');
        assert.strictEqual((await t.svc.lessonGrantPrecheck(ctx(FREE))).fail.code, 'held', 'lesson quiz held');
    }
    const t1 = setup({ now: after, config: { launchOpen: true } });
    const s1 = await t1.svc.status(ctx(FREE));
    assert.strictEqual(s1.open, true); assert.strictEqual(s1.held, false);
    assert.strictEqual((await buy(t1, FREE, 'walls', 1)).success, true);
});

test('launchOpen: staging openEarly still works on staging only, and still needs launchOpen', async function () {
    const before = Date.UTC(2026, 11, 23, 17);
    assert.strictEqual((await setup({ now: before, config: { openEarly: true, launchOpen: true }, staging: true }).svc.status(ctx(FREE))).open, true);
    const te = setup({ now: before, config: { openEarly: true }, staging: true });
    te.db.store.set('config/citadelShop', { openEarly: true });
    assert.strictEqual((await te.svc.status(ctx(FREE))).open, false, 'staging early needs launchOpen');
    assert.strictEqual((await setup({ now: before, config: { openEarly: true, launchOpen: true }, staging: false }).svc.status(ctx(FREE))).open, false, 'live ignores openEarly');
    assert.strictEqual((await setup({ now: before, config: { openEarly: true }, staging: false }).svc.status(ctx(FREE))).open, false);
});

test('launchOpen: config read error means closed', async function () {
    const t = setup({ now: Date.UTC(2027, 0, 3, 17), config: { launchOpen: true } });
    const orig = t.db.collection.bind(t.db);
    t.db.collection = function (name) { const c = orig(name); if (name === 'config') return { doc: function () { return { get: function () { return Promise.reject(new Error('down')); } }; } }; return c; };
    const st = await t.svc.status(ctx(FREE));
    assert.strictEqual(st.open, false);
});

test('checkout paused after opening does not close the shop', async function () {
    const t = setup({ now: Date.UTC(2027, 0, 5, 17), config: { launchOpen: true } });
    t.db.store.set('premium_config/settings', { checkoutEnabled: true });
    assert.strictEqual((await t.svc.status(ctx(FREE))).premiumAvailable, true);
    t.db.store.set('premium_config/settings', { checkoutEnabled: false });
    const st = await t.svc.status(ctx(FREE));
    assert.strictEqual(st.open, true, 'shop stays open');
    assert.strictEqual(st.premiumAvailable, false, 'Premium buttons off');
    assert.strictEqual((await buy(t, FREE, 'walls', 1)).success, true);
});


test('ended Premium builds a bought Keep stage it owns, refused an unowned one, refused buying; free player refused unowned; Premium lesson part stays refused', async function () {
    const D = 86400000;
    const t = setup({ config: { buildOpen: true } });
    t.db.store.set('premium_entitlements/' + LAPSED, { subscriptionUntilMs: NOW - 2 * D, subscriptionPlan: 'monthly', firstPaidInvoiceAtMs: NOW - 30 * D });
    t.db.store.set('users/' + LAPSED, Object.assign({}, t.get('users/' + LAPSED), { citadel: { ownedStages: { keep: 2 }, stages: {}, lessonParts: { lesson_keep: true } } }));
    assert.strictEqual((await t.svc.status(ctx(LAPSED))).premiumForParts, false);
    assert.strictEqual((await buildPart(t, LAPSED, 'keep', 1)).success, true, 'owned keep stage 1');
    assert.strictEqual((await buildPart(t, LAPSED, 'keep', 2)).success, true, 'owned keep stage 2');
    const un = await buildPart(t, LAPSED, 'keep', 3);
    assert.notStrictEqual(un.success, true, 'unowned keep stage 3');
    assert.strictEqual((await buy(t, LAPSED, 'keep', 3)).code, 'not_premium', 'buying still needs Premium');
    assert.strictEqual((await t.svc.build(ctx(LAPSED), { lessonPartId: 'lesson_keep', requestId: req() })).code, 'not_premium', 'lesson part still needs Premium');
    const k = t.get('users/' + LAPSED).citadel;
    assert.strictEqual(k.stages.keep, 2);
    assert.ok(!k.lessonBuilt || !k.lessonBuilt.lesson_keep);
    // Free player who never had Premium and owns no Keep stage.
    const f = setup({ config: { buildOpen: true } });
    f.db.store.set('users/' + FREE, { orangeTickets: 500, citadel: { ownedStages: { walls: 1 } } });
    assert.strictEqual((await buildPart(f, FREE, 'keep', 1)).code, 'not_premium');
    assert.strictEqual((await buy(f, FREE, 'keep', 1)).code, 'not_premium');
    // Other checks still apply to an owned Premium stage: ban, verified email, building switch.
    const b = setup({ config: { buildOpen: true } });
    b.db.store.set('users/' + LAPSED, { orangeTickets: 0, banned: true, citadel: { ownedStages: { keep: 1 } } });
    assert.strictEqual((await buildPart(b, LAPSED, 'keep', 1)).code, 'banned');
    const e = setup({ config: { buildOpen: true }, unverified: [LAPSED] });
    e.db.store.set('users/' + LAPSED, { orangeTickets: 0, citadel: { ownedStages: { keep: 1 } } });
    assert.strictEqual((await buildPart(e, LAPSED, 'keep', 1)).code, 'email_unverified');
    const c = setup({ config: { buildOpen: false } });
    c.db.store.set('users/' + LAPSED, { orangeTickets: 0, citadel: { ownedStages: { keep: 1 } } });
    assert.strictEqual((await buildPart(c, LAPSED, 'keep', 1)).code, 'not_build_open');
});

});

(async function () {
    for (const t of queue) {
        try { await t.fn(); console.log('✅ ' + t.name); passed++; }
        catch (e) { console.log('❌ ' + t.name + ': ' + (e && e.message ? e.message : e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})();
