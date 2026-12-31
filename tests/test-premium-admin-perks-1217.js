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
    assert.strictEqual(perks.isAdminClaim({ admin: true }), false, 'a bare {admin:true} (user-doc shape) never counts');
    assert.strictEqual(perks.isAdminClaim({ admin: true, role: 'admin', isAdmin: true }), false);
    assert.strictEqual(perks.isAdminClaim({ uid: 'a', admin: true }), false);
    assert.strictEqual(perks.isAdminClaim({ auth: { admin: true } }), false);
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

// ---------- Embers: admins follow exactly the paid Premium rules
const EMBERS_STATES = {
    founders: { founders: true },
    paid_monthly: { subscriptionUntilMs: JAN3 + 40 * DAY, autoRenew: true, stripeSubscriptionId: 'sub_p', subscriptionPlan: 'monthly' },
    trial: { subscriptionUntilMs: JAN3 + 20 * DAY, trialUntilMs: JAN3 + 7 * DAY, autoRenew: true, stripeSubscriptionId: 'sub_t', subscriptionPlan: 'monthly' },
    referral_week: { prepaidUntilMs: JAN3 + 40 * DAY, referralWeekUntilMs: JAN3 + 7 * DAY },
    canceled_renewal: { subscriptionUntilMs: JAN3 + 20 * DAY, autoRenew: false, stripeSubscriptionId: 'sub_c', subscriptionPlan: 'monthly' },
    expired: { prepaidUntilMs: JAN3 - DAY },
    frozen: { founders: true, frozen: true },
};
async function embersOutcome(state, admin) {
    const a = setup(JAN3);
    if (state) a.db.store.set('premium_entitlements/u', state);
    a.db.store.set('users/u', { over18: true });
    const c = ctx('u', admin ? ADMIN : {});
    const st = await a.h.getPremiumStatus({}, c);
    let granted = null, reason = null;
    try { const r = await a.h.claimPremiumAllowance({}, c); granted = r.granted; reason = r.reason || null; }
    catch (e) { granted = 'refused'; reason = e.details && e.details.reason; }
    return { perMonth: st.embersPerMonth, granted: granted, reason: reason };
}
test('Embers: a paid admin gets exactly what a paid non-admin gets in every state (trial, referral week, canceled renewal, expired, frozen)', async function () {
    for (const name of Object.keys(EMBERS_STATES)) {
        const nonAdmin = await embersOutcome(EMBERS_STATES[name], false);
        const adm = await embersOutcome(EMBERS_STATES[name], true);
        // Same Embers either way; an admin is not refused outright when the
        // paid record is inactive, but gets 0 just the same.
        [adm, nonAdmin].forEach(function (r) { if (r.granted === 'refused') r.granted = 0; delete r.reason; });
        assert.deepStrictEqual(adm, nonAdmin, name + ': admin ' + JSON.stringify(adm) + ' vs non-admin ' + JSON.stringify(nonAdmin));
        const expectGrant = (name === 'founders' || name === 'paid_monthly') ? premium.EMBERS_PER_MONTH : 0;
        assert.strictEqual(nonAdmin.granted, expectGrant, name + ' baseline');
    }
});
test('Embers: an admin with no Premium record gets the plain paid member grant, and status agrees', async function () {
    const adm = await embersOutcome(null, true);
    const paid = await embersOutcome(EMBERS_STATES.founders, false);
    assert.deepStrictEqual(adm, paid);
    assert.strictEqual(adm.granted, premium.EMBERS_PER_MONTH);
    assert.strictEqual(adm.perMonth, premium.EMBERS_PER_MONTH);
    const plain = await embersOutcome(null, false);
    assert.strictEqual(plain.granted, 'refused');
    const b = setup(T0);
    const before = await b.h.claimPremiumAllowance({}, ctx('adm', ADMIN));
    assert.strictEqual(before.reason, 'perks_start');
    assert.strictEqual((await b.h.getPremiumStatus({}, ctx('adm', ADMIN))).embersPerMonth, 0);
});
test('Embers: status embersPerMonth agrees with the claim for admins and non-admins', async function () {
    for (const admin of [false, true]) {
        for (const name of [null].concat(Object.keys(EMBERS_STATES))) {
            const r = await embersOutcome(name ? EMBERS_STATES[name] : null, admin);
            if (r.granted === 'refused') { assert.strictEqual(r.perMonth, 0); continue; }
            if (r.perMonth > 0) assert.strictEqual(r.granted, r.perMonth, String(name) + ' admin ' + admin);
            else assert.strictEqual(r.granted, 0, String(name) + ' admin ' + admin);
        }
    }
});

// ---------- sats claims stay paid-only
test('sats claims: admin perk path never writes the entitlement or the users.premium mirror', async function () {
    const a = setup(JAN3);
    const before = dump(a.db);
    await a.h.getPremiumStatus({}, ctx('adm', ADMIN));
    await a.h.getPremiumStatus({}, ctx('plain'));
    // #508: getPremiumStatus syncs the cosmetic Premium flair (users.premiumFlair)
    // for admins. That is not the entitlement or the users.premium mirror, so
    // compare with the flair field left out.
    const noFlair = (d) => JSON.stringify(JSON.parse(d).map(function (e) {
        if (e[1] && typeof e[1] === 'object') delete e[1].premiumFlair;
        return e;
    }));
    assert.strictEqual(noFlair(dump(a.db)), noFlair(before), 'getPremiumStatus writes nothing but the cosmetic flair');
    await a.h.claimPremiumAllowance({}, ctx('adm', ADMIN));
    // The only admin writes are the cosmetic Embers wallet and its ledger.
    const changed = Array.from(a.db.store.keys()).filter(function (k) { return before.indexOf(JSON.stringify([k, a.db.store.get(k)])) === -1; });
    changed.forEach(function (k) {
        const flairOnly = k === 'users/adm' && JSON.stringify(Object.assign({}, a.db.store.get(k), { premiumFlair: undefined })) === JSON.stringify({ over18: true });
        assert.ok(flairOnly || k.indexOf('premium_allowance/') === 0 || k.indexOf('premium_allowance_ledger/') === 0, 'unexpected write ' + k.split('/')[0]);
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
        return /(faucet|favorBlock|gifting|payout|cipher|satsClaim|claimReqs|nwcSecret|premiumGate|monthlySatsBudget|lbPrizes|factionRacePrizes)/i.test(path.basename(f));
    });
    ['functions/index.js', 'functions/src/cipherClaim.js', 'functions/src/claimReqs.js', 'functions/src/nwcSecret.js'].forEach(function (f) {
        assert.ok(fs.existsSync(path.join(root, f)), f + ' exists');
        if (payout.indexOf(f) === -1) payout.push(f);
    });
    assert.ok(payout.length >= 9, 'payout files found: ' + payout.length);
    payout.forEach(function (f) {
        // functions/index.js wires the export; that one line is not a read.
        const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/^exports\.getPremiumStatus = premiumFns\.getPremiumStatus;$/m, '');
        assert.ok(!/premiumPerks|premiumAccess|hasPremiumPerkAccess|adminGrantsPerk|embersEntitlementFor|getPremiumStatus|perkSource|paidActive|adminPerk/.test(src), f + ' must not use admin perk access');
    });
    // claimSats and the other sats claim paths in functions/index.js read no
    // Premium status except the live #543 paid-Premium lifetime check
    // (paidPremiumLifetime, which reads premium_entitlements and adds nothing
    // for the admin claim). No admin perk helper or getPremiumStatus.
    const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    ['claimSats'].concat((idx.match(/exports\.\w*(?:Sats|withdraw|payout|Faucet)\w*/gi) || [])).forEach(function (name) {
        const n = name.replace(/^exports\./, '');
        const at = idx.search(new RegExp('exports\\.' + n + '\\s*='));
        if (at === -1) return;
        // Body: up to the next top-level exports. assignment.
        const next = idx.indexOf('\nexports.', at + 10);
        const body = idx.slice(at, next === -1 ? idx.length : next);
        const code = body.replace(/\/\/.*$/gm, '');
        assert.ok(!/premium/i.test(code.replace(/paidPremiumLifetime(\.\w+)?/g, '')), n + ' must not read Premium status');
        if (/paidPremiumLifetime/.test(code)) {
            assert.ok(/paidPremiumLifetime\.unlimitedLifetimeInTx\(/.test(code), n + ' uses only the paid-Premium lifetime check');
        }
    });
    // summarize()/isPremiumActive stay paid-only (no admin input).
    const src = fs.readFileSync(path.join(root, 'functions/src/premium.js'), 'utf8');
    const sum = src.slice(src.indexOf('function summarize('), src.indexOf('function manageBillingFor('));
    assert.ok(!/admin/i.test(sum), 'summarize stays paid-only');
    assert.ok(/function isPremiumActive\(ent, nowMs\) \{ return summarize\(ent, nowMs\)\.active; \}/.test(src));
    const paidLifetime = fs.readFileSync(path.join(root, 'functions/src/paidPremiumLifetime.js'), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/admin/i.test(paidLifetime), 'paid-Premium lifetime check never reads the admin claim');

    // Red Team #506 (Dec 23) gap M7: the guard must fail if the trial (or
    // referral week, or minor/Classroom) exclusion is removed from
    // paidPremiumLifetime.isPaidPremium.
    const paidCode = paidLifetime.replace(/\/\*[\s\S]*?\*\//g, '');
    const ipStart = paidCode.indexOf('function isPaidPremium(');
    assert.ok(ipStart > 0, 'isPaidPremium found');
    const ipBody = paidCode.slice(ipStart, paidCode.indexOf('\n}', ipStart));
    [
        [/if \(inTrial\(ent, now\)\) return false;/, 'trial exclusion'],
        [/if \(inReferralWeek\(ent, now\)\) return false;/, 'referral week exclusion'],
        [/if \(hasTrialOrReferralPlan\(ent, user\)\) return false;/, 'trial/referral plan-name exclusion'],
        [/if \(isMinorOrClassroom\(user, ent\)\) return false;/, 'minor/Classroom exclusion'],
    ].forEach(function (c) { assert.ok(c[0].test(ipBody), 'isPaidPremium keeps the ' + c[1]); });
    // And behaviourally, with the real module.
    const paidMod = require('../functions/src/paidPremiumLifetime');
    const tNow = Date.UTC(2027, 0, 10);
    const adultU = { over18: true };
    // #322 0aded97c6: a card subscription counts as paid only with proof of a
    // paid card invoice (firstPaidInvoiceAtMs). Older code ignores the field.
    assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000, firstPaidInvoiceAtMs: tNow - 86400000 }, adultU, tNow), true);
    // Red Team #506 LOW 3 (Dec 23): once #322 is merged (paidPremiumLifetime.js
    // mentions firstPaidInvoiceAtMs) the opposite check must run; a missing
    // cardPaidProven export then fails instead of skipping.
    const merged322 = paidCode.indexOf('firstPaidInvoiceAtMs') !== -1;
    if (merged322) assert.strictEqual(typeof paidMod.cardPaidProven, 'function', '#322 is merged: paidPremiumLifetime must export cardPaidProven');
    if (merged322 || typeof paidMod.cardPaidProven === 'function') {
        // Opposite check, only where #322's paid-invoice rule is present (the combined stack).
        assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000 }, adultU, tNow), false, 'card subscription without a paid invoice is not paid');
    } else {
        console.log('      skipped: card subscription without a paid invoice is not paid (#322 paid-invoice rule not on this branch)');
    }
    assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000, trialUntilMs: tNow + 1000 }, adultU, tNow), false, 'running trial is not paid');
    assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000, inTrial: true }, adultU, tNow), false, 'inTrial flag is not paid');
    assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000, referralWeek: true }, adultU, tNow), false, 'referral week is not paid');
    assert.strictEqual(paidMod.isPaidPremium({ subscriptionUntilMs: tNow + 86400000 }, { over18: true, kids: true }, tNow), false, 'Kids account is not paid');

    // Red Team #506 (Dec 23) gap M16: an admin perk helper reached through a
    // renamed wrapper module (e.g. functions/src/lifetimePerk.js). Follow every
    // local require from functions/index.js, paidPremiumLifetime.js and each
    // payout module, transitively, and scan each reached module for the helper
    // names. Modules that define the perk helpers themselves are the sources.
    // premiumAccess (the file name) counts too, so a require of #509's
    // premiumAccess.js is caught even on a branch where that file is not present.
    const HELPERS = /premiumPerks|premiumAccess|hasPremiumPerkAccess|adminGrantsPerk|embersEntitlementFor|perkSource|adminPerk/;
    const MISSING = {}; // local modules that are required but not in the tree
    function missingTarget(from, spec) {
        const t = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
        return [t, t + '.js', t + '/index.js'].some(function (c) { return fs.existsSync(path.join(root, c)); }) ? null : (t.endsWith('.js') ? t : t + '.js');
    }
    const allFns = files.slice();
    const NONLIT = {}; // module -> non-literal require( arguments (Red Team #506 LOW 1)
    function localRequires(f) {
        const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\/.*$/gm, '');
        const out = [];
        // Any require( whose argument is not a plain string literal, not a
        // concatenation of string literals, and not require.resolve(...) is dynamic.
        const callRe = /\brequire\(\s*/g;
        let c;
        while ((c = callRe.exec(src))) {
            const rest = src.slice(c.index + c[0].length);
            if (/^['"]/.test(rest)) continue;
            if (/^require\.resolve\(/.test(rest)) continue;
            if (/^(?:['"][^'"]*['"]\s*\+\s*)+['"][^'"]*['"]\s*\)/.test(rest)) continue;
            (NONLIT[f] = NONLIT[f] || []).push(rest.slice(0, rest.indexOf(')')).trim().slice(0, 60));
        }
        const re = /require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
        let m;
        while ((m = re.exec(src))) {
            let t = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
            const before = out.length;
            [t, t + '.js', t + '/index.js'].forEach(function (c) { if (allFns.indexOf(c) !== -1 && out.indexOf(c) === -1) out.push(c); });
            if (out.length === before && allFns.indexOf(t) === -1) {
                const mt = missingTarget(f, m[1]);
                if (mt && out.indexOf(mt) === -1) { MISSING[mt] = true; out.push(mt); }
            }
        }
        // Dynamic requires built from string pieces: require('./src/' + 'x').
        const dyn = /require\(\s*((?:['"][^'"]*['"]\s*\+\s*)+['"][^'"]*['"])\s*\)/g;
        while ((m = dyn.exec(src))) {
            const joined = m[1].split('+').map(function (x) { return x.trim().slice(1, -1); }).join('');
            if (!/^\.{1,2}\//.test(joined)) continue;
            let t = path.posix.normalize(path.posix.join(path.posix.dirname(f), joined));
            [t, t + '.js', t + '/index.js'].forEach(function (c) { if (allFns.indexOf(c) !== -1 && out.indexOf(c) === -1) out.push(c); });
        }
        return out;
    }
    // Dec 23 follow-up: functions/index.js loads almost every module, so using it
    // as a starting point reached #509's premiumAccess.js (private PvP rooms and
    // Epoch Pass only) and failed for code no payout path uses. index.js is no
    // longer a starting point. Its own text and its claimSats/payout bodies are
    // still checked above; here the modules those bodies use are followed instead.
    const idxSrc = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const idxBind = {}; // local name in index.js -> required module path
    idxSrc.split('\n').forEach(function (l) {
        let m = l.match(/^(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/);
        if (m) { idxBind[m[1]] = m[2]; return; }
        m = l.match(/^(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/);
        if (m) m[1].split(',').forEach(function (part) {
            const n = part.split(':').pop().trim();
            if (n) idxBind[n] = m[2];
        });
    });
    function resolveFromIndex(spec) {
        if (!/^\.{1,2}\//.test(spec)) return null;
        const t = path.posix.normalize(path.posix.join('functions', spec));
        const hit = [t, t + '.js', t + '/index.js'].filter(function (c) { return allFns.indexOf(c) !== -1; });
        if (hit.length) return hit[0];
        const mt = missingTarget('functions/index.js', spec);
        if (mt) MISSING[mt] = true;
        return mt;
    }
    // Top-level helpers in index.js, each ending at its matching closing brace
    // (brace counting skips strings, template literals and comments).
    function matchBrace(src, open) {
        let depth = 0;
        for (let i = open; i < src.length; i++) {
            const c = src[i];
            if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i === -1) return src.length; continue; }
            if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e === -1 ? src.length : e + 1; continue; }
            if (c === "'" || c === '"' || c === '`') {
                for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
                continue;
            }
            if (c === '{') depth++;
            else if (c === '}') { depth--; if (depth === 0) return i; }
        }
        return src.length;
    }
    const idxHelpers = {};
    const hRe = /^(?:async\s+)?function\s+(\w+)\s*\(/gm;
    let hm;
    while ((hm = hRe.exec(idxSrc))) {
        const open = idxSrc.indexOf('{', hm.index);
        idxHelpers[hm[1]] = idxSrc.slice(hm.index, open === -1 ? idxSrc.length : matchBrace(idxSrc, open) + 1);
    }
    const bodyModules = [];
    const bodyHelpersSeen = {};
    function collectBodyModules(label, text) {
        const code = text.replace(/\/\/.*$/gm, '');
        (code.match(/\b[A-Za-z_$][\w$]*\b/g) || []).forEach(function (id) {
            if (idxBind[id]) {
                const r = resolveFromIndex(idxBind[id]);
                if (r && bodyModules.indexOf(r) === -1) bodyModules.push(r);
            } else if (idxHelpers[id] && !bodyHelpersSeen[id] && id !== label) {
                bodyHelpersSeen[id] = true;
                collectBodyModules(id, idxHelpers[id]);
            }
        });
        const rq = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
        let q;
        while ((q = rq.exec(code))) {
            const r = resolveFromIndex(q[1]);
            if (r && bodyModules.indexOf(r) === -1) bodyModules.push(r);
        }
    }
    const bodyNames = ['claimSats'].concat((idxSrc.match(/exports\.\w*(?:Sats|withdraw|payout|Faucet)\w*/gi) || []).map(function (x) { return x.replace(/^exports\./, ''); }));
    // Red Team #506 MEDIUM at bd3edefbb (Dec 23): also scan every index.js export
    // body that pays sats or touches the sats ledger / balances (dailySpin and
    // the referral, drip, faction and prediction jobs, for example).
    const PAYS = /faucet_ledger|cipherSatsBalance|satsBalance|tctvDripSatsEarned|payIfQualified|creditSats|awardSats|paySats/;
    const exportStarts = [];
    const exRe = /^exports\.(\w+)\s*=/gm;
    let ex;
    while ((ex = exRe.exec(idxSrc))) exportStarts.push([ex[1], ex.index]);
    exportStarts.forEach(function (e, i) {
        const end = i + 1 < exportStarts.length ? exportStarts[i + 1][1] : idxSrc.length;
        if (PAYS.test(idxSrc.slice(e[1], end).replace(/\/\/.*$/gm, '')) && bodyNames.indexOf(e[0]) === -1) bodyNames.push(e[0]);
    });
    let bodiesFound = 0;
    Array.from(new Set(bodyNames)).forEach(function (n) {
        const at = idxSrc.search(new RegExp('exports\\.' + n + '\\s*='));
        if (at === -1) return;
        bodiesFound++;
        const next = idxSrc.indexOf('\nexports.', at + 10);
        collectBodyModules(n, idxSrc.slice(at, next === -1 ? idxSrc.length : next));
    });
    assert.ok(bodiesFound >= 1, 'index.js payout bodies found: ' + bodiesFound);
    assert.ok(bodyModules.length > 0, 'modules used by index.js payout bodies found');
    // Red Team #506 MEDIUM at bd3edefbb (Dec 23): index.js stays out of the start
    // set, but every module index.js requires that touches faucet_ledger or pays
    // sats (tctv-drip.js, factionRaceJobs.js, referralService.js, ...) is a root.
    const indexLedgerRoots = [];
    Array.from(new Set(Object.keys(idxBind).map(function (k) { return idxBind[k]; }))).forEach(function (spec) {
        const r = resolveFromIndex(spec);
        if (!r || MISSING[r] || r === 'functions/src/premium.js') return;
        const txt = fs.readFileSync(path.join(root, r), 'utf8').replace(/\/\/.*$/gm, '');
        if (PAYS.test(txt) && indexLedgerRoots.indexOf(r) === -1) indexLedgerRoots.push(r);
    });
    assert.ok(indexLedgerRoots.length > 0, 'index.js modules that touch the sats ledger found');
    const roots = payout.filter(function (f) { return f !== 'functions/index.js'; })
        .concat(['functions/src/paidPremiumLifetime.js'], bodyModules, indexLedgerRoots)
        .filter(function (f, i, a) { return a.indexOf(f) === i; });
    const seen = {};
    const via = {}; // module -> list of modules that require it (within this walk)
    const stack = roots.slice();
    while (stack.length) {
        const f = stack.pop();
        if (seen[f]) continue;
        if (MISSING[f]) { seen[f] = true; continue; }
        seen[f] = true;
        localRequires(f).forEach(function (d) {
            (via[d] = via[d] || []).push(f);
            if (!seen[d]) stack.push(d);
        });
    }
    // #509's premiumAccess.js (and premiumPerks.js through it) may be reached only
    // through pvpPrivateRooms.js or epochPass.js, which must write no sats or payouts.
    // Similarly, premiumStreakFlair.js (streak-board freeze display helper; zero sats
    // writes) may be reached only via streakBoard.js (from onboardingApi.js, which
    // reads faucet_ledger solely for accountBlocked ban checks) or premium.js.
    const ACCESS = 'functions/src/premiumAccess.js';
    const ACCESS_USERS = ['functions/src/pvpPrivateRooms.js', 'functions/src/epochPass.js'];
    const STREAK_FLAIR = 'functions/src/premiumStreakFlair.js';
    // premiumAccess.js (Dec 30): private PvP rooms and Epoch Pass Premium rewards
    // reuse perkStatus for the paid-only rule. Allowed only when premiumAccess.js
    // itself is reached solely from pvpPrivateRooms.js / epochPass.js.
    const STREAK_FLAIR_USERS = ['functions/src/streakBoard.js', 'functions/src/premium.js', 'functions/src/premiumAccess.js'];
    function streakFlairOnlyViaBoard(trail) {
        const from = via[STREAK_FLAIR] || [];
        if (!from.length) return false;
        const sfSrc = fs.readFileSync(path.join(root, STREAK_FLAIR), 'utf8').replace(/\/\/.*$/gm, '');
        if (PAYS.test(sfSrc)) return false;
        return from.every(function (p) {
            if (STREAK_FLAIR_USERS.indexOf(p) === -1) return false;
            if (p === 'functions/src/premium.js') return true;
            if (p === 'functions/src/premiumAccess.js') {
                const paFrom = via[p] || [];
                return paFrom.length > 0 && paFrom.every(function (ap) { return ACCESS_USERS.indexOf(ap) !== -1; });
            }
            // streakBoard.js itself must have no sats writes and only be reached from onboardingApi.js
            const sbFrom = via[p] || [];
            return sbFrom.length > 0 && sbFrom.every(function (sp) {
                return sp === 'functions/src/onboardingApi.js' || sp === STREAK_FLAIR;
            });
        });
    }
    function reachedOnlyViaAccessUsers(f, trail) {
        const from = via[f] || [];
        if (!from.length) return false;
        return from.every(function (p) {
            if (ACCESS_USERS.indexOf(p) !== -1) return true;
            if (p === 'functions/src/paidPremiumLifetime.js') return true;
            // tctvCh22Gate.js reads premium.isPremiumActive only (no admin perk helper, no sats); checked below.
            if (f === 'functions/src/premium.js' && p === 'functions/src/tctvCh22Gate.js') return true;
            if (p === STREAK_FLAIR && trail.indexOf(p) === -1) return streakFlairOnlyViaBoard(trail.concat([p]));
            if ((p === ACCESS || p === 'functions/src/premium.js' || p === 'functions/src/premiumPerks.js') && trail.indexOf(p) === -1) {
                return reachedOnlyViaAccessUsers(p, trail.concat([p]));
            }
            if (trail.indexOf(p) !== -1) return true; // cycle within already-checked premium helpers
            return false;
        });
    }
    // Starting points that are not payout files themselves (modules an index.js
    // payout body uses directly) are scanned too, so a body that starts using
    // premiumAccess.js directly is caught.
    const reached = Object.keys(seen).filter(function (f) { return payout.indexOf(f) === -1 && f !== 'functions/src/paidPremiumLifetime.js'; });
    assert.ok(reached.length > 0, 'require graph walked');
    reached.forEach(function (f) {
        // Red Team #506 LOW 2 (Dec 23): the helper modules themselves are fine only
        // when reached through pvpPrivateRooms.js / epochPass.js. Reached from payout
        // code (for example a string-built require) they fail.
        if (f === 'functions/src/premiumPerks.js' || f === ACCESS) {
            assert.ok(reachedOnlyViaAccessUsers(f, []), f + ' (reached from payout code) must not be loaded by payout code');
            return;
        }
        // premium.js defines getPremiumStatus and the Embers allowance, which use the
        // admin perk helpers on purpose; payout code must not call into it (checked above).
        if (f === 'functions/src/premium.js') return;
        // premiumStreakFlair.js is allowed only when reached strictly via streakBoard.js
        // (from onboardingApi.js ban-check root) or premium.js, and writes no sats.
        if (f === STREAK_FLAIR) {
            assert.ok(streakFlairOnlyViaBoard([]), f + ' (reached from payout code) must not use admin perk access');
            return;
        }
        // pvpPrivateRooms.js / epochPass.js are explicitly allowed premiumAccess users,
        // provided they themselves never touch sats or payouts.
        if (ACCESS_USERS.indexOf(f) !== -1) {
            const uSrc = fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\/.*$/gm, '');
            assert.ok(!PAYS.test(uSrc), f + ' (allowed premiumAccess user) must not touch sats or payouts');
            return;
        }
        if (MISSING[f]) {
            assert.ok(!/premiumAccess|premiumPerks/.test(path.posix.basename(f)), f + ' (reached from payout code, not in tree) must not use admin perk access');
            return;
        }
        const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\/.*$/gm, '');
        assert.ok(!HELPERS.test(src), f + ' (reached from payout code) must not use admin perk access');
        assert.ok(!/getPremiumStatus|paidActive/.test(src) || /^functions\/src\/premium\.js$/.test(f), f + ' (reached from payout code) must not read getPremiumStatus');
    });
    // Red Team #506 LOW 1 (Dec 23): a require through a variable or other
    // non-literal cannot be followed, so it fails in payout files and the modules
    // they reach.
    Object.keys(NONLIT).forEach(function (f) {
        assert.fail(f + ' (payout code) has a non-literal require(' + NONLIT[f].join('; ') + ') that the guard cannot follow');
    });
    if (process.env.GUARD_REPORT) console.log('GUARD_REPORT roots=' + roots.length + ' reached=' + Object.keys(seen).length + ' indexLedgerRoots=' + indexLedgerRoots.join(','));
    // The two allowed users of premiumAccess.js write rooms, Epoch Pass claims,
    // Embers and cosmetics only: no sats, payouts, withdrawals, faucet records
    // or sats claim records.
    ACCESS_USERS.forEach(function (f) {
        if (!fs.existsSync(path.join(root, f))) return; // not on this branch
        const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\/.*$/gm, '');
        const cols = [];
        const cRe = /collection\(\s*([^)]*?)\s*\)/g;
        let c;
        while ((c = cRe.exec(src))) cols.push(c[1]);
        const colConsts = {};
        const kRe = /(\w+)\s*:\s*['"]([^'"]+)['"]/g;
        let k;
        while ((k = kRe.exec(src))) colConsts[k[1]] = k[2];
        cols.forEach(function (expr) {
            const lit = expr.match(/^['"]([^'"]+)['"]$/);
            const name = lit ? lit[1] : (colConsts[expr.replace(/^COL\./, '')] || expr);
            assert.ok(!/sats|payout|withdraw|faucet|claim_reqs|ledger_sats|ln_|nwc/i.test(name) || /^(epoch_pass_claims)$/.test(name),
                f + ' must not touch sats or payout collection ' + name);
        });
        assert.ok(!/\bsats\b|payout|withdraw|faucet(?!Guard)|nwcUrl|NWCClient/i.test(src), f + ' writes no sats or payouts');
    });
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

function runHelperBlock(file, opts) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    // Pull out just the helper declarations (the minifier may move unrelated
    // statements between them), then run them for real.
    function decl(re, label) {
        const m = re.exec(src);
        assert.ok(m, file + ' has ' + label);
        let i = m.index + m[0].length - 1;
        if (src[i] !== '=' && src[i] !== '{') i = src.indexOf('{', i);
        if (src[i] === '{') {
            let depth = 0;
            for (; i < src.length; i++) {
                if (src[i] === '{') depth++;
                else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
            }
        } else {
            i = src.indexOf(';', i) + 1;
        }
        return src.slice(m.index, i);
    }
    const code = [
        decl(/function isPaidPremium\(/, 'isPaidPremium'),
        decl(/function isAdminClaimAccount\(/, 'isAdminClaimAccount'),
        decl(/var BQ_ADMIN_EXCLUDED_PERKS\s*=/, 'BQ_ADMIN_EXCLUDED_PERKS'),
        decl(/function hasPremiumPerk\(/, 'hasPremiumPerk'),
        decl(/function isPremium\(\)/, 'isPremium'),
    ].join('\n');
    const sandbox = { window: {}, currentUser: opts.user === undefined ? null : opts.user };
    if (opts.claim !== undefined) sandbox.window._isAdminClaim = opts.claim;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox;
}
test('client helper (run for real, utils.js and both bundles): admin with and without paid Premium', function () {
    ['utils.js', 'bundle.src.js', 'bundle.js', 'bundle.min.js'].forEach(function (file) {
        const check = function (opts, perk, want, why) {
            const c = runHelperBlock(file, opts);
            assert.strictEqual(c.hasPremiumPerk(perk), want, file + ': ' + why + ' perk=' + perk);
        };
        const adm = { claim: true, user: { uid: 'x' } };
        const paidAdm = { claim: true, user: { premium: { active: true } } };
        const paid = { user: { premium: { active: true } } };
        const none = { user: { admin: true, isAdmin: true, role: 'admin' } };
        [undefined, '', 'flair', 'streakFreeze', 'pvpRooms', 'epochPass', 'tctvCh22'].forEach(function (p) {
            check(adm, p, true, 'unpaid admin access');
            check(paidAdm, p, true, 'paid admin access');
            check(paid, p, true, 'paid access');
            check(none, p, false, 'user-doc admin field');
        });
        [adm, paidAdm].forEach(function (o) { check(o, 'noAds', false, 'admin never gets No Ads'); });
        check(paid, 'noAds', true, 'paid non-admin No Ads');
        check(none, 'noAds', false, 'no premium');
        ['satsClaims', 'sats_claims', 'sats'].forEach(function (p) {
            check(adm, p, false, 'unpaid admin gets no sats right');
            check(paidAdm, p, true, 'paid admin keeps paid sats right');
            check(paid, p, true, 'paid sats right');
            check(none, p, false, 'no premium');
        });
        // Truthy but not true _isAdminClaim does not count.
        ['true', 1, 'yes', {}].forEach(function (v) {
            const o = { claim: v, user: { uid: 'x' } };
            check(o, 'flair', false, 'non-true claim ' + JSON.stringify(v));
            check({ claim: v, user: { premium: { active: true } } }, 'noAds', true, 'non-true claim keeps paid No Ads');
        });
        const c = runHelperBlock(file, adm);
        assert.strictEqual(c.isPremium(), true, file + ' isPremium admin');
        assert.strictEqual(runHelperBlock(file, none).isPremium(), false, file + ' isPremium none');
        assert.strictEqual(runHelperBlock(file, paid).isPremium(), true, file + ' isPremium paid');
    });
});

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

// ---------- buy screen and Settings manage card
function fakeNode(tag) {
    return { tag: tag, style: {}, children: [], hidden: true, isConnected: true, textContent: '', id: '',
        appendChild: function (c) { this.children.push(c); return c; },
        removeChild: function (c) { this.children.splice(this.children.indexOf(c), 1); },
        get firstChild() { return this.children[0] || null; },
        addEventListener: function (n, f) { this['on' + n] = f; }, setAttribute: function (k, v) { this[k] = v; } };
}
function texts(n, out) { out = out || []; if (n && n.textContent) out.push(n.textContent); (n && n.children || []).forEach(function (c) { texts(c, out); }); return out; }
function ids(n, out) { out = out || []; if (n && n.id) out.push(n.id); (n && n.children || []).forEach(function (c) { ids(c, out); }); return out; }
function loadBuy(status) {
    const ctxb = {
        location: { search: '', hostname: 'dev.bitcoineducation.quest', href: 'https://dev.bitcoineducation.quest/', assign: function () {} },
        URL: URL, URLSearchParams: URLSearchParams,
        sessionStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
        history: { replaceState: function () {}, state: null },
        document: { readyState: 'complete', addEventListener: function () {}, createElement: fakeNode, body: { appendChild: function () {} } },
        showToast: function () {}, setTimeout: setTimeout, Intl: Intl,
        auth: { currentUser: { isAnonymous: false } },
        firebase: { functions: function () { return { httpsCallable: function () { return function () { return Promise.resolve({ data: status }); }; } }; } },
    };
    ctxb.window = ctxb;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'premium-buy.js'), 'utf8'), ctxb);
    return ctxb._bqPremiumBuyTest;
}
const OFFERS = [{ plan: 'monthly', rail: 'card', amountCents: 500 }, { plan: 'yearly', rail: 'card', amountCents: 5000 }, { plan: 'founders', rail: 'card', amountCents: 21000 }];
const UNPAID_ADMIN = { active: true, paidActive: false, adminPerk: true, perkSource: 'admin', plan: 'admin', founders: false, manageBilling: false, autoRenew: false, checkoutOpen: true, checkoutPaused: false, ageOk: true, offers: OFFERS };
const PAID_ADMIN = { active: true, paidActive: true, adminPerk: true, perkSource: 'paid', plan: 'monthly', founders: false, manageBilling: true, autoRenew: true, checkoutOpen: true, offers: OFFERS };

test('buy screen: an unpaid admin sees the plans plus an "Admin access active" note', function () {
    const T = loadBuy(UNPAID_ADMIN);
    const box = fakeNode('div');
    T.render(box, UNPAID_ADMIN, 'buy');
    const t = texts(box);
    assert.ok(ids(box).indexOf('bqPremiumAdminNote') !== -1, 'admin note shown');
    assert.ok(t.some(function (x) { return /^Admin access active/.test(x); }));
    assert.ok(ids(box).indexOf('bqPremiumNoAds') !== -1, 'plans view shown (No Ads line is first on the plans sheet)');
    assert.ok(!t.some(function (x) { return /^Premium is active/.test(x); }), 'no "Premium is active" early return');
    // A plain non-Premium player sees the same plans view without the note.
    const box2 = fakeNode('div');
    T.render(box2, Object.assign({}, UNPAID_ADMIN, { active: false, adminPerk: false, plan: null }), 'buy');
    assert.ok(ids(box2).indexOf('bqPremiumNoAds') !== -1);
    assert.strictEqual(ids(box2).indexOf('bqPremiumAdminNote'), -1);
});
test('buy screen: a paid admin and a paid player keep the "Premium is active" view', function () {
    [PAID_ADMIN, Object.assign({}, PAID_ADMIN, { adminPerk: false })].forEach(function (st) {
        const T = loadBuy(st);
        const box = fakeNode('div');
        T.render(box, st, 'buy');
        assert.ok(texts(box).some(function (x) { return /^Premium is active/.test(x); }));
        assert.strictEqual(ids(box).indexOf('bqPremiumAdminNote'), -1);
    });
    // Older responses without paidActive fall back to active.
    const T = loadBuy({});
    assert.strictEqual(T.paidActiveOf({ active: true }), true);
    assert.strictEqual(T.paidActiveOf(UNPAID_ADMIN), false);
});
test('Settings manage card: hidden for an unpaid admin, shown for a paid card-subscriber admin', async function () {
    for (const [st, want] of [[UNPAID_ADMIN, true], [PAID_ADMIN, false], [Object.assign({}, UNPAID_ADMIN, { manageBilling: true }), true]]) {
        const T = loadBuy(st);
        const holder = fakeNode('div');
        T.mountSettingsBilling(holder);
        await new Promise(function (r) { setTimeout(r, 0); });
        assert.strictEqual(holder.hidden, want, JSON.stringify(st));
    }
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

// ---------- Red Team #506 at bd3edefbb (Dec 23): planted uses that must be caught.
// Each case edits a scratch copy of this tree in the OS temp dir, runs this
// suite there with PLANTED=1 (so the child does not plant again), and expects
// the guard test to fail. Nothing in the repo is changed.
if (process.env.PLANTED !== '1') {
    const { spawnSync } = require('child_process');
    const os = require('os');
    const WRAP = 'functions/src/ledgerMath.js'; // neutral-named wrapper
    function plantRequire(file, spec) {
        return function (dir) {
            const fp = path.join(dir, file);
            fs.writeFileSync(fp, "require('" + spec + "');" + String.fromCharCode(10) + fs.readFileSync(fp, 'utf8'));
        };
    }
    function plantWrapper(file) {
        return function (dir) {
            fs.writeFileSync(path.join(dir, WRAP), "module.exports = require('./premiumPerks');" + String.fromCharCode(10));
            plantRequire(file, './src/ledgerMath')(dir);
        };
    }
    function plantInDailySpin(line) {
        return function (dir) {
            const fp = path.join(dir, 'functions/index.js');
            const src = fs.readFileSync(fp, 'utf8');
            const at = src.indexOf('exports.dailySpin = ');
            assert.ok(at > 0, 'dailySpin found');
            const nl = src.indexOf(String.fromCharCode(10), at);
            fs.writeFileSync(fp, src.slice(0, nl + 1) + '    ' + line + String.fromCharCode(10) + src.slice(nl + 1));
        };
    }
    const planted = [
        ['P9 tctv-drip.js requires premiumPerks directly', plantRequire('functions/tctv-drip.js', './src/premiumPerks')],
        ['P10 tctv-drip.js requires a neutral-named wrapper', plantWrapper('functions/tctv-drip.js')],
        ['P11 factionRaceJobs.js requires a neutral-named wrapper', function (dir) {
            fs.writeFileSync(path.join(dir, WRAP), "module.exports = require('./premiumPerks');" + String.fromCharCode(10));
            plantRequire('functions/src/factionRaceJobs.js', './ledgerMath')(dir);
        }],
        ['P12 dailySpin body in index.js requires a neutral-named wrapper', function (dir) {
            fs.writeFileSync(path.join(dir, WRAP), "module.exports = require('./premiumPerks');" + String.fromCharCode(10));
            plantInDailySpin("const lm = require('./src/ledgerMath');")(dir);
        }],
        ['P14 referralService.js requires premiumAccess directly', plantRequire('functions/src/referralService.js', './premiumAccess')],
        ['P4 gifting.js string-built require of premiumPerks', plantRequire('functions/src/gifting.js', "' + './premium' + 'Perks")],
        ['P4c gifting.js requires a neutral wrapper through a variable', function (dir) {
            fs.writeFileSync(path.join(dir, WRAP), "module.exports = require('./premiumPerks');" + String.fromCharCode(10));
            const fp = path.join(dir, 'functions/src/gifting.js');
            fs.writeFileSync(fp, "const lmName = './ledgerMath'; require(lmName);" + String.fromCharCode(10) + fs.readFileSync(fp, 'utf8'));
        }],
    ];
    // P4's planted line must be a real string-built require.
    planted[5][1] = function (dir) {
        const fp = path.join(dir, 'functions/src/gifting.js');
        fs.writeFileSync(fp, "require('./premium' + 'Perks');" + String.fromCharCode(10) + fs.readFileSync(fp, 'utf8'));
    };
    function copyTree(dst) {
        const list = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
        list.forEach(function (f) {
            const src = path.join(root, f);
            if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return;
            const d = path.join(dst, f);
            fs.mkdirSync(path.dirname(d), { recursive: true });
        });
        list.forEach(function (f) {
            const src2 = path.join(root, f);
            if (!fs.existsSync(src2) || !fs.statSync(src2).isFile()) return;
            fs.copyFileSync(src2, path.join(dst, f));
        });
        // Uncommitted edits to tracked files are copied above (working tree files).
        // The guard lists files with git ls-files, so the scratch copy needs a repo.
        execFileSync('git', ['init', '-q'], { cwd: dst });
        execFileSync('git', ['add', '-A'], { cwd: dst });
        const nm = path.join(root, 'functions/node_modules');
        if (fs.existsSync(nm)) fs.symlinkSync(fs.realpathSync(nm), path.join(dst, 'functions/node_modules'));
    }
    // Each planted edit is checked: the target file must exist and change, and a
    // new wrapper file must appear. A planting error fails the test instead of
    // quietly running the unplanted copy.
    function snapshot(dir) {
        const out = {};
        ['functions/tctv-drip.js', 'functions/src/factionRaceJobs.js', 'functions/index.js', 'functions/src/referralService.js', 'functions/src/gifting.js', WRAP].forEach(function (f) {
            const fp = path.join(dir, f);
            out[f] = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : null;
        });
        return out;
    }
    const PLANTED_FILE = {
        P9: 'functions/tctv-drip.js', P10: 'functions/tctv-drip.js', P11: 'functions/src/factionRaceJobs.js',
        P12: 'functions/index.js', P14: 'functions/src/referralService.js', P4: 'functions/src/gifting.js', P4c: 'functions/src/gifting.js',
    };
    const NEEDS_WRAPPER = { P10: true, P11: true, P12: true, P4c: true };
    function guardFailures(out) {
        const lines = out.split(String.fromCharCode(10));
        const res = [];
        lines.forEach(function (l, k) {
            if (/^FAIL  /.test(l)) {
                const detail = (lines[k + 1] || '').trim();
                res.push(l.slice(6).trim() + ' :: ' + detail.replace(/^AssertionError [ERR_ASSERTION]: /, ''));
            }
        });
        return res;
    }
    let baseline = null;
    function runBaseline() {
        if (baseline) return baseline;
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard506-'));
        try {
            copyTree(dir);
            const r = spawnSync(process.execPath, [path.join(dir, 'tests/test-premium-admin-perks-1217.js')], {
                cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, { PLANTED: '1' }), timeout: 120000,
            });
            baseline = { status: r.status, fails: guardFailures((r.stdout || '') + (r.stderr || '')) };
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        return baseline;
    }
    test('planted cases: the unplanted baseline copy passes', function () {
        const b = runBaseline();
        assert.strictEqual(b.status, 0, 'baseline copy exits 0 (failures: ' + b.fails.join(' | ') + ')');
        assert.strictEqual(b.fails.length, 0, 'baseline copy has no failures');
    });
    planted.forEach(function (c) {
        test('planted use is caught: ' + c[0], function () {
            const b = runBaseline();
            assert.strictEqual(b.status, 0, 'baseline must pass before a planted case proves anything');
            const key = c[0].split(' ')[0];
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard506-'));
            try {
                copyTree(dir);
                const before = snapshot(dir);
                c[1](dir);
                // A planted new file (the wrapper) is only seen by the guard once git lists it.
                execFileSync('git', ['add', '-A'], { cwd: dir });
                const after = snapshot(dir);
                const target = PLANTED_FILE[key];
                assert.ok(target, key + ' has a planting target');
                assert.ok(before[target] !== null, key + ' planting target exists: ' + target);
                assert.notStrictEqual(after[target], before[target], key + ' was not planted: ' + target + ' unchanged');
                if (NEEDS_WRAPPER[key]) {
                    assert.ok(after[WRAP] !== null && after[WRAP] !== before[WRAP], key + ' wrapper ' + WRAP + ' was not planted');
                }
                const r = spawnSync(process.execPath, [path.join(dir, 'tests/test-premium-admin-perks-1217.js')], {
                    cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, { PLANTED: '1' }), timeout: 120000,
                });
                const out = (r.stdout || '') + (r.stderr || '');
                assert.notStrictEqual(r.status, 0, c[0] + ' planted copy exits non-zero');
                const fails = guardFailures(out);
                assert.ok(fails.length > 0, c[0] + ' planted copy reports a failure');
                const fresh = fails.filter(function (f) { return b.fails.indexOf(f) === -1; });
                assert.ok(fresh.length > 0, c[0] + ' fails for its own reason (failures: ' + fails.join(' | ') + ')');
                console.log('      ' + key + ' caught by: ' + fresh.join(' | ').slice(0, 300));
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
    });
    test('LOW 3: with #322 merged, a missing cardPaidProven export fails instead of skipping', function () {
        const paidPath = path.join(root, 'functions/src/paidPremiumLifetime.js');
        if (fs.readFileSync(paidPath, 'utf8').indexOf('firstPaidInvoiceAtMs') === -1) return; // #322 not merged here
        assert.ok(fs.readFileSync(paidPath, 'utf8').split(String.fromCharCode(10)).some(function (l) { return l.trim() === 'cardPaidProven,'; }), 'cardPaidProven exported on its own line');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard506-'));
        try {
            copyTree(dir);
            const fp = path.join(dir, 'functions/src/paidPremiumLifetime.js');
            const src = fs.readFileSync(fp, 'utf8');
            assert.ok(/cardPaidProven[,:]?/.test(src));
            fs.writeFileSync(fp, src.replace(/cardPaidProven: cardPaidProven,?/, '').replace(/^\s*cardPaidProven,\s*$/m, ''));
            const mod = path.join(dir, 'functions/src/paidPremiumLifetime.js');
            const r = spawnSync(process.execPath, [path.join(dir, 'tests/test-premium-admin-perks-1217.js')], {
                cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, { PLANTED: '1' }), timeout: 120000,
            });
            const out = (r.stdout || '') + (r.stderr || '');
            const mtxt = fs.readFileSync(mod, 'utf8');
            const stillExported = /cardPaidProven/.test(mtxt.slice(mtxt.lastIndexOf('module.exports')));
            if (!stillExported) assert.ok(/must export cardPaidProven/.test(out), 'missing cardPaidProven export not failed');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
}

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('  ok  ' + t.name); }
        catch (e) { failed++; console.log('FAIL  ' + t.name + '\n      ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
