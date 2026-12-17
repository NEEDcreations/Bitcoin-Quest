#!/usr/bin/env node
'use strict';
// Admin Premium perk access (Phil, Dec 3, 2026): admin accounts (Firebase
// admin custom claim) count as active Premium for every perk, except No Ads
// (admins always see ads) and sats claims (paid Premium only).
// Offline: in-memory Firestore fake. No network.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const premium = require('../functions/src/premium');
const perks = require('../functions/src/premiumPerks');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }

const T0 = Date.parse('2026-11-20T15:00:00.000Z');
const JAN3 = Date.parse('2027-01-03T00:00:00-05:00');
const DAY = 86400000;

// ---------- in-memory Firestore fake
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function makeDb() {
    const store = new Map();
    function snap(p) {
        const v = store.get(p);
        return { exists: v !== undefined, id: p.split('/').pop(), ref: docRef(p), data: function () { return clone(v); } };
    }
    function merge(a, b) {
        const out = Object.assign({}, a || {});
        Object.keys(b).forEach(function (k) {
            if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && out[k] && typeof out[k] === 'object') out[k] = merge(out[k], b[k]);
            else out[k] = b[k];
        });
        return out;
    }
    function write(p, op, data, opts) {
        if (op === 'create') { if (store.has(p)) throw new Error('ALREADY_EXISTS ' + p); store.set(p, clone(data)); }
        else if (op === 'set') store.set(p, opts && opts.merge ? merge(store.get(p), clone(data)) : clone(data));
        else if (op === 'update') { if (!store.has(p)) throw new Error('NOT_FOUND ' + p); store.set(p, Object.assign(store.get(p), clone(data))); }
    }
    function docRef(p) {
        return {
            path: p, id: p.split('/').pop(),
            get: async function () { return snap(p); },
            set: async function (d, o) { write(p, 'set', d, o); },
            update: async function (d) { write(p, 'update', d); },
            create: async function (d) { write(p, 'create', d); },
            delete: async function () { store.delete(p); },
        };
    }
    function collection(c) {
        const q = { doc: function (id) { return docRef(c + '/' + id); },
            where: function () { return q; }, limit: function () { return q; },
            get: async function () { return { docs: [] }; } };
        return q;
    }
    async function runTransaction(fn) {
        const writes = [];
        const tx = {
            get: async function (r) { return snap(r.path); },
            set: function (r, d, o) { writes.push([r.path, 'set', d, o]); },
            update: function (r, d) { writes.push([r.path, 'update', d]); },
            create: function (r, d) { writes.push([r.path, 'create', d]); },
        };
        const out = await fn(tx);
        writes.forEach(function (w) { write(w[0], w[1], w[2], w[3]); });
        return out;
    }
    return { store: store, collection: collection, runTransaction: runTransaction };
}

class HttpsError extends Error {
    constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

function setup(nowMs) {
    const db = makeDb();
    db.store.set('premium_config/settings', { checkoutEnabled: true, lightningEnabled: false });
    ['adm', 'plain', 'paid', 'paidAdm', 'docAdm'].forEach(function (u) { db.store.set('users/' + u, { over18: true }); });
    db.store.set('users/docAdm', { over18: true, admin: true, isAdmin: true, role: 'admin' });
    const clock = { now: nowMs == null ? T0 : nowMs };
    const h = premium.createPremiumHandlers({
        db: db, HttpsError: HttpsError, now: function () { return clock.now; },
        env: {}, fetch: async function () { throw new Error('no network'); },
        projectId: 'bitcoin-quest-staging',
        getAuthUser: async function () { return { metadata: { creationTime: new Date(T0 - 90 * DAY).toUTCString() } }; },
        isOffline: async function () { return false; },
    });
    return { db: db, h: h, clock: clock };
}
function ctx(uid, extra) {
    return { auth: { uid: uid, token: Object.assign({ firebase: { sign_in_provider: 'password' }, email_verified: true }, extra || {}) } };
}
const ADMIN = { admin: true };
function dump(db) { return JSON.stringify(Array.from(db.store.entries()).sort()); }
async function rejects(p, reason) {
    try { await p; } catch (e) {
        assert.ok(e instanceof HttpsError, 'expected HttpsError, got ' + e.message);
        if (reason) assert.strictEqual(e.details && e.details.reason, reason);
        return e;
    }
    throw new Error('expected rejection ' + (reason || ''));
}

// ---------- helper
test('helper: admin claim grants every perk except No Ads and sats claims', function () {
    const admin = ctx('adm', ADMIN);
    const perkNames = ['', 'embers', 'citadel', 'streakFreeze', 'flair', 'badges', 'pvpRooms', 'epochPass', 'tctvCh22'];
    perkNames.forEach(function (p) {
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: null, nowMs: T0, auth: admin, perk: p }), true, 'admin perk ' + p);
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: null, nowMs: T0, auth: ctx('plain'), perk: p }), false, 'plain perk ' + p);
    });
    ['noAds', 'no_ads', 'NO-ADS'].forEach(function (p) {
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: null, nowMs: T0, auth: admin, perk: p }), false);
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: { founders: true }, nowMs: T0, auth: admin, perk: p }), false, 'paid admin still sees ads');
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: { founders: true }, nowMs: T0, auth: ctx('paid'), perk: p }), true);
    });
    ['satsClaims', 'sats_claims', 'sats'].forEach(function (p) {
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: null, nowMs: T0, auth: admin, perk: p }), false, 'admin gets no sats-claim right');
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: { founders: true }, nowMs: T0, auth: admin, perk: p }), true, 'paid admin keeps paid right');
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: { prepaidUntilMs: T0 + DAY }, nowMs: T0, auth: ctx('paid'), perk: p }), true);
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: { prepaidUntilMs: T0 - DAY }, nowMs: T0, auth: ctx('paid'), perk: p }), false);
    });
});

test('helper: only the admin custom claim === true counts; paid state is premium.js isPremiumActive', function () {
    assert.strictEqual(perks.isAdminClaim(ctx('a', ADMIN)), true);
    assert.strictEqual(perks.isAdminClaim({ uid: 'a', token: { admin: true } }), true);
    assert.strictEqual(perks.isAdminClaim({ admin: true }), true);
    [undefined, null, {}, ctx('a'), ctx('a', { admin: 'true' }), ctx('a', { admin: 1 }), { auth: null }].forEach(function (a) {
        assert.strictEqual(perks.isAdminClaim(a), false, JSON.stringify(a));
    });
    const ents = [null, {}, { founders: true }, { founders: true, frozen: true }, { founders: true, revoked: true },
        { prepaidUntilMs: T0 + DAY }, { prepaidUntilMs: T0 - DAY }, { subscriptionUntilMs: T0 + DAY, startsAtMs: T0 + 1000 }];
    ents.forEach(function (e) {
        assert.strictEqual(perks.isPaidPremiumActive(e, T0), premium.isPremiumActive(e, T0));
        assert.strictEqual(perks.hasPremiumPerkAccess({ ent: e, nowMs: T0, auth: ctx('p'), perk: 'satsClaims' }), premium.isPremiumActive(e, T0));
    });
    assert.strictEqual(perks.premiumPerkSource({ ent: null, nowMs: T0, auth: ctx('a', ADMIN) }), 'admin');
    assert.strictEqual(perks.premiumPerkSource({ ent: { founders: true }, nowMs: T0, auth: ctx('a', ADMIN) }), 'paid');
    assert.strictEqual(perks.premiumPerkSource({ ent: null, nowMs: T0, auth: ctx('p') }), null);
});

// ---------- getPremiumStatus
test('getPremiumStatus: admin without paid Premium is active, with noAds false and paidActive false', async function () {
    const a = setup();
    const st = await a.h.getPremiumStatus({}, ctx('adm', ADMIN));
    assert.strictEqual(st.active, true);
    assert.strictEqual(st.paidActive, false);
    assert.strictEqual(st.adminPerk, true);
    assert.strictEqual(st.perkSource, 'admin');
    assert.strictEqual(st.noAds, false);
    assert.strictEqual(st.plan, 'admin');
    assert.strictEqual(st.founders, false);
    assert.strictEqual(st.manageBilling, false);
    assert.strictEqual(st.video, null);
    const plain = await a.h.getPremiumStatus({}, ctx('plain'));
    assert.strictEqual(plain.active, false);
    assert.strictEqual(plain.paidActive, false);
    assert.strictEqual(plain.adminPerk, false);
    assert.strictEqual(plain.perkSource, null);
    assert.strictEqual(plain.noAds, false);
});

test('getPremiumStatus: paid non-admin keeps No Ads; paid admin loses only No Ads', async function () {
    const a = setup();
    a.db.store.set('premium_entitlements/paid', { founders: true });
    a.db.store.set('premium_entitlements/paidAdm', { founders: true });
    const p = await a.h.getPremiumStatus({}, ctx('paid'));
    assert.strictEqual(p.active, true);
    assert.strictEqual(p.paidActive, true);
    assert.strictEqual(p.noAds, true);
    assert.strictEqual(p.plan, 'founders');
    const pa = await a.h.getPremiumStatus({}, ctx('paidAdm', ADMIN));
    assert.strictEqual(pa.active, true);
    assert.strictEqual(pa.paidActive, true);
    assert.strictEqual(pa.noAds, false);
    assert.strictEqual(pa.plan, 'founders');
    assert.strictEqual(pa.perkSource, 'paid');
});

test('getPremiumStatus: a user-doc admin field or admin:"true" string does not grant perks', async function () {
    const a = setup();
    const d = await a.h.getPremiumStatus({}, ctx('docAdm'));
    assert.strictEqual(d.active, false);
    const s = await a.h.getPremiumStatus({}, ctx('plain', { admin: 'true' }));
    assert.strictEqual(s.active, false);
});

test('getPremiumStatus: admin Embers and Citadel flags follow the Jan 3 start like paid Premium', async function () {
    const a = setup();
    let st = await a.h.getPremiumStatus({}, ctx('adm', ADMIN));
    assert.strictEqual(st.deferredPerksOpen, false);
    assert.strictEqual(st.citadelPerks, false);
    assert.strictEqual(st.embersPerMonth, 0);
    a.clock.now = JAN3;
    st = await a.h.getPremiumStatus({}, ctx('adm', ADMIN));
    assert.strictEqual(st.citadelPerks, true);
    assert.strictEqual(st.embersPerMonth, premium.EMBERS_PER_MONTH);
    const plain = await a.h.getPremiumStatus({}, ctx('plain'));
    assert.strictEqual(plain.citadelPerks, false);
    assert.strictEqual(plain.embersPerMonth, 0);
});

test('claimPremiumAllowance: admin can claim Embers after Jan 3; non-admin without Premium cannot', async function () {
    const a = setup(JAN3);
    await rejects(a.h.claimPremiumAllowance({}, ctx('plain')), 'not_premium');
    await rejects(a.h.claimPremiumAllowance({}, ctx('docAdm')), 'not_premium');
    const r = await a.h.claimPremiumAllowance({}, ctx('adm', ADMIN));
    assert.strictEqual(r.granted, premium.EMBERS_PER_MONTH);
    assert.strictEqual((await a.h.claimPremiumAllowance({}, ctx('adm', ADMIN))).reason, 'already_granted');
    // Embers are cosmetic: no entitlement and no users.premium mirror written.
    assert.strictEqual(a.db.store.has('premium_entitlements/adm'), false);
    assert.strictEqual(a.db.store.get('users/adm').premium, undefined);
});

test('claimPremiumAllowance: admin before Jan 3 gets nothing, same as paid Premium', async function () {
    const a = setup(T0);
    const r = await a.h.claimPremiumAllowance({}, ctx('adm', ADMIN));
    assert.strictEqual(r.granted, 0);
    assert.strictEqual(r.reason, 'perks_start');
});

// ---------- sats claims stay paid-only
test('sats claims: admin perk path never writes the entitlement or the users.premium mirror', async function () {
    const a = setup(JAN3);
    const before = dump(a.db);
    await a.h.getPremiumStatus({}, ctx('adm', ADMIN));
    await a.h.getPremiumStatus({}, ctx('plain'));
    assert.strictEqual(dump(a.db), before, 'getPremiumStatus writes nothing');
    await a.h.claimPremiumAllowance({}, ctx('adm', ADMIN));
    // The only admin writes are the cosmetic Embers wallet and its ledger.
    const changed = Array.from(a.db.store.keys()).filter(function (k) { return before.indexOf(JSON.stringify([k, a.db.store.get(k)])) === -1; });
    changed.forEach(function (k) {
        assert.ok(k.indexOf('premium_allowance/') === 0 || k.indexOf('premium_allowance_ledger/') === 0, 'unexpected write ' + k.split('/')[0]);
    });
    assert.strictEqual(a.db.store.has('premium_entitlements/adm'), false);
    assert.strictEqual(a.db.store.get('users/adm').premium, undefined);
    // The paid entitlement the sats gate reads is still inactive for the admin.
    assert.strictEqual(premium.isPremiumActive(a.db.store.get('premium_entitlements/adm') || null, JAN3), false);
    assert.strictEqual(perks.hasPremiumPerkAccess({ ent: a.db.store.get('premium_entitlements/adm') || null, nowMs: JAN3, auth: ctx('adm', ADMIN), perk: 'satsClaims' }), false);
});

test('sats claims: payout and sats code never reads the admin perk helper or getPremiumStatus', function () {
    const files = execFileSync('git', ['ls-files', 'functions'], { cwd: root, encoding: 'utf8' }).split('\n')
        .filter(function (f) { return /\.js$/.test(f) && !/node_modules|\/vendor\//.test(f); });
    const payout = files.filter(function (f) {
        return /(faucet|favorBlock|gifting|payout|cipherSats|satsClaim|premiumGate|monthlySatsBudget|lbPrizes|factionRacePrizes)/i.test(path.basename(f));
    });
    assert.ok(payout.length >= 5, 'payout files found: ' + payout.length);
    payout.forEach(function (f) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        assert.ok(!/premiumPerks|hasPremiumPerkAccess|adminGrantsPerk|getPremiumStatus|perkSource|paidActive/.test(src), f + ' must not use admin perk access');
    });
    // summarize()/isPremiumActive stay paid-only (no admin input).
    const src = fs.readFileSync(path.join(root, 'functions/src/premium.js'), 'utf8');
    const sum = src.slice(src.indexOf('function summarize('), src.indexOf('function manageBillingFor('));
    assert.ok(!/admin/i.test(sum), 'summarize stays paid-only');
    assert.ok(/function isPremiumActive\(ent, nowMs\) \{ return summarize\(ent, nowMs\)\.active; \}/.test(src));
});

// ---------- client
function loadClient(opts) {
    opts = opts || {};
    const src = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
    const a = src.indexOf('function isPaidPremium(user)');
    const b = src.indexOf('// Server faucet cap', a);
    assert.ok(a !== -1 && b > a, 'client helper block found in utils.js');
    const sandbox = { window: {}, currentUser: opts.user === undefined ? null : opts.user };
    sandbox.window._isAdminClaim = opts.admin === true;
    vm.createContext(sandbox);
    vm.runInContext(src.slice(a, b), sandbox);
    return sandbox;
}

test('client: bundles carry the same helper as utils.js', function () {
    const u = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
    const b = fs.readFileSync(path.join(root, 'bundle.src.js'), 'utf8');
    const pick = function (s) { const i = s.indexOf('function isPaidPremium(user)'); return s.slice(i, s.indexOf('function isPremium()', i)); };
    assert.ok(u.indexOf('function isPaidPremium(user)') !== -1);
    assert.strictEqual(pick(b), pick(u));
    ['bundle.js', 'bundle.min.js'].forEach(function (f) {
        assert.ok(fs.readFileSync(path.join(root, f), 'utf8').indexOf('hasPremiumPerk') !== -1, f + ' rebuilt');
    });
});

// ---------- ads
function loadAds(opts) {
    opts = opts || {};
    const store = {};
    const sandbox = {
        console: console, Date: Date, Math: Math, Intl: Intl, Uint8Array: Uint8Array, Number: Number, String: String,
        Boolean: Boolean, Array: Array, Object: Object, JSON: JSON, Promise: Promise, isFinite: isFinite,
        module: { exports: {} }, exports: {}, BQ_ADS_NO_BOOT: true,
        localStorage: { getItem: function (k) { return store[k]; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; }, clear: function () {} },
    };
    sandbox.window = sandbox;
    if (opts.admin) sandbox._isAdminClaim = true;
    if (opts.withHelper) {
        const src = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
        const a = src.indexOf('function isPaidPremium(user)');
        sandbox.currentUser = null;
        vm.createContext(sandbox);
        vm.runInContext(src.slice(a, src.indexOf('// Server faucet cap', a)), sandbox);
    }
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'ads.js'), 'utf8'), sandbox);
    return sandbox.module.exports && sandbox.module.exports.decide ? sandbox.module.exports : sandbox.BQAds || sandbox.window.BQAds;
}

test('ads: admins keep seeing ads, with or without the shared client helper loaded', function () {
    [false, true].forEach(function (withHelper) {
        const ads = loadAds({ admin: true, withHelper: withHelper });
        assert.ok(ads && typeof ads.decide === 'function', 'ads decide exported');
        [undefined, { active: true }].forEach(function (prem) {
            const d = ads.decide({ user: { uid: 'admuser1', over18: true, premium: prem }, surface: 'home', path: '/' });
            assert.strictEqual(d.show, true, 'admin sees ads (helper ' + withHelper + ', premium ' + !!prem + ')');
            assert.notStrictEqual(d.reason, 'premium');
        });
        const plain = loadAds({ withHelper: withHelper });
        const p = plain.decide({ user: { uid: 'paiduser1', over18: true, premium: { active: true } }, surface: 'home', path: '/' });
        assert.strictEqual(p.show, false);
        assert.strictEqual(p.reason, 'premium');
    });
    const src = fs.readFileSync(path.join(root, 'ads.js'), 'utf8');
    assert.ok(/function premiumNoAdsApplies\(user\) \{\s*if \(isAdminAccount\(\)\) return false;/.test(src));
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('  ok  ' + t.name); }
        catch (e) { failed++; console.log('FAIL  ' + t.name + '\n      ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
