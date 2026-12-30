#!/usr/bin/env node
'use strict';
// Premium Alby (NWC) backup provider. Offline: in-memory Firestore fake, mocked
// NWC wallet and BTC price. No network, no real wallet. Fake values only.
const assert = require('assert');
const crypto = require('crypto');
const bolt11 = require('../functions/node_modules/bolt11');
const pricing = require('../functions/src/premiumPricing');
const premium = require('../functions/src/premium');
const alby = require('../functions/src/premiumAlby');

process.env.GCLOUD_PROJECT = 'bitcoin-quest-staging';
delete process.env.PREMIUM_BTCPAY;
process.env.PREMIUM_ALBY = 'on';

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function makeDb() {
    const store = new Map();
    function snap(p) {
        let v = store.get(p);
        if (v === undefined && /^users\/[^/]+$/.test(p)) v = { over18: true };
        return { exists: v !== undefined, id: p.split('/').pop(), ref: docRef(p), data: function () { return clone(v); } };
    }
    function write(p, op, data, opts) {
        if (op === 'create') { if (store.has(p)) throw new Error('ALREADY_EXISTS ' + p); store.set(p, clone(data)); }
        else if (op === 'set') store.set(p, opts && opts.merge ? Object.assign({}, store.get(p), clone(data)) : clone(data));
        else if (op === 'update') { if (!store.has(p)) throw new Error('NOT_FOUND ' + p); store.set(p, Object.assign({}, store.get(p), clone(data))); }
    }
    function docRef(p) {
        return {
            path: p, id: p.split('/').pop(),
            get: async function () { return snap(p); },
            set: async function (d, o) { write(p, 'set', d, o); },
            update: async function (d) { write(p, 'update', d); },
            create: async function (d) { write(p, 'create', d); },
        };
    }
    function collection(c) {
        const filters = [];
        let lim = Infinity;
        const q = {
            doc: function (id) { return docRef(c + '/' + id); },
            where: function (f, op, v) { filters.push([f, op, v]); return q; },
            limit: function (n) { lim = n; return q; },
            get: async function () {
                const docs = [];
                for (const [p, v] of store) {
                    if (p.indexOf(c + '/') !== 0 || p.split('/').length !== 2) continue;
                    const ok = filters.every(function (f) {
                        const x = v[f[0]];
                        if (x === null || x === undefined) return false;
                        if (f[1] === '>=') return x >= f[2];
                        if (f[1] === '==') return x === f[2];
                        throw new Error('op');
                    });
                    if (ok) docs.push(snap(p));
                }
                return { docs: docs.slice(0, lim) };
            },
        };
        return q;
    }
    async function runTransaction(fn) {
        const writes = [];
        const tx = {
            get: async function (r) { if (writes.length) throw new Error('read after write in transaction'); return snap(r.path); },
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

const T0 = Date.parse('2026-12-30T20:00:00.000Z');
const FAKE_NWC = 'nostr+walletconnect://' + 'ab'.repeat(32) + '?relay=wss%3A%2F%2Frelay.example.test&secret=' + 'cd'.repeat(32);
const PRIV = crypto.randomBytes(32);
function makeBolt11(sats, hash) {
    const enc = bolt11.encode({ satoshis: sats, timestamp: Math.floor(T0 / 1000), tags: [{ tagName: 'payment_hash', data: hash }, { tagName: 'description', data: 'bq' }, { tagName: 'expire_time', data: 900 }] });
    return bolt11.sign(enc, PRIV).paymentRequest;
}

// Mock wallet
function makeWallet(o) {
    const w = { invoices: {}, calls: [], closed: 0, urls: [] };
    w.factory = function (url) {
        w.urls.push(url);
        return {
            makeInvoice: async function (req) {
                w.calls.push({ m: 'make_invoice', req: req });
                if (o.makeFail) throw o.makeFail;
                if (o.makeHang) return new Promise(function () {});
                const hash = crypto.randomBytes(32).toString('hex');
                const sats = req.amount / 1000;
                const inv = { type: 'incoming', state: 'pending', invoice: o.wrongAmount ? makeBolt11(sats + 1, hash) : makeBolt11(sats, hash), payment_hash: hash, amount: req.amount, created_at: Math.floor(T0 / 1000), expires_at: Math.floor(T0 / 1000) + (req.expiry || 900), settled_at: 0 };
                w.invoices[hash] = inv;
                return clone(inv);
            },
            lookupInvoice: async function (req) {
                w.calls.push({ m: 'lookup_invoice', req: req });
                if (o.lookupFail) throw o.lookupFail;
                const inv = w.invoices[req.payment_hash];
                if (!inv) { const e = new Error('not found'); e.code = 'NOT_FOUND'; throw e; }
                return clone(inv);
            },
            close: function () { w.closed++; },
        };
    };
    w.settle = function (hash, patch) { Object.assign(w.invoices[hash], { state: 'settled', settled_at: Math.floor(T0 / 1000) + 60 }, patch || {}); };
    return w;
}

function setup(opts) {
    const o = opts || {};
    const db = makeDb();
    const clock = { now: o.now || T0 };
    const wallet = makeWallet(o);
    const logs = [];
    const envObj = Object.assign({
        STRIPE_SECRET_KEY: 'sk_test_' + 'x'.repeat(24),
        PREMIUM_HASH_KEY: 'fake-premium-hash-key-0123456789',
        ALBY_PREMIUM_NWC: FAKE_NWC,
        BTCPAY_API_KEY: 'fake-btcpay-key', BTCPAY_URL: 'https://btcpay.example.test', BTCPAY_STORE_ID: 'StoreABC12345',
    }, o.env || {});
    const h = premium.createPremiumHandlers({
        db: db,
        HttpsError: HttpsError,
        now: function () { return clock.now; },
        env: envObj,
        fetch: async function () { throw new Error('unexpected fetch'); },
        projectId: o.projectId || 'bitcoin-quest-staging',
        getAuthUser: async function () { return { metadata: { creationTime: new Date('2026-03-01T00:00:00Z').toUTCString() } }; },
        isOffline: async function () { return false; },
        stepUp: async function () { return true; },
        nwcFactory: wallet.factory,
        btcUsd: o.btcUsd || (async function () { return { usd: 100000, source: 'test' }; }),
        log: function (msg, meta) { logs.push({ msg: msg, meta: meta }); },
    });
    db.store.set('premium_config/settings', Object.assign({ checkoutEnabled: true, lightningEnabled: true, btcpayHost: 'btcpay.example.test', trialDays: 0 }, o.config || {}));
    db.store.set('users/buyer', { displayName: 'Buyer', over18: true });
    return { db: db, h: h, clock: clock, wallet: wallet, logs: logs };
}
function ctx(uid) { return { auth: { uid: uid, token: { firebase: { sign_in_provider: 'password' }, email: uid + '@example.com', email_verified: true } }, app: {} }; }
function ack(d) { return Object.assign({ acceptTerms: true }, d); }
async function rejects(p, reason) {
    try { await p; } catch (e) {
        assert.ok(e instanceof HttpsError, 'expected HttpsError, got ' + e.message);
        if (reason) assert.strictEqual(e.details && e.details.reason, reason, 'reason ' + (e.details && e.details.reason) + ' != ' + reason);
        return e;
    }
    throw new Error('expected rejection ' + (reason || ''));
}
function order(a, id) { return a.db.store.get('premium_orders/' + id); }
function withEnv(vars, fn) {
    const prev = {};
    Object.keys(vars).forEach(function (k) { prev[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; });
    const restore = function () { Object.keys(prev).forEach(function (k) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }); };
    return Promise.resolve().then(fn).finally(restore);
}
async function buy(a, payload, uid) {
    return a.h.createPremiumCheckout(ack(payload), ctx(uid || 'buyer'));
}

test('flags: Alby off by default; on only with PREMIUM_ALBY=on on live/staging; BTCPay wins when both on', async function () {
    assert.strictEqual(alby.albyOn({ GCLOUD_PROJECT: 'bitcoin-quest-staging' }), false);
    assert.strictEqual(alby.albyOn({ GCLOUD_PROJECT: 'bitcoin-quest-staging', PREMIUM_ALBY: 'on' }), true);
    assert.strictEqual(alby.albyOn({ GCLOUD_PROJECT: 'bitcoin-education-archive', PREMIUM_ALBY: 'on' }), true);
    assert.strictEqual(alby.albyOn({ GCLOUD_PROJECT: 'other', PREMIUM_ALBY: 'on' }), false);
    assert.strictEqual(alby.albyOn({ PREMIUM_ALBY: 'on' }), false);
    assert.strictEqual(alby.albyOn({ GCLOUD_PROJECT: 'bitcoin-quest-staging', PREMIUM_ALBY: 'true' }), false);
});

test('flag off: Lightning stays closed and no wallet call is made', async function () {
    await withEnv({ PREMIUM_ALBY: undefined, PREMIUM_BTCPAY: undefined }, async function () {
        const a = setup();
        await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'lightning_closed');
        assert.strictEqual(a.wallet.calls.length, 0);
        const st = await a.h.getPremiumStatus({}, ctx('buyer'));
        assert.strictEqual(st.lightningOpen, false);
    });
});

test('yearly via Alby: server price $45 (10% off), sats from server BTC price, invoice page URL on functions host', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning', amountCents: 1 });
    assert.strictEqual(r.provider, 'alby');
    assert.strictEqual(r.amountCents, 4500);
    assert.strictEqual(pricing.quote({ plan: 'yearly', rail: 'lightning', nowMs: T0 }, {}).amountCents, 4500);
    const o = order(a, r.orderId);
    assert.strictEqual(o.provider, 'alby');
    assert.strictEqual(o.albySats, 45000); // $45 at $100,000/BTC
    const mk = a.wallet.calls.find(function (c) { return c.m === 'make_invoice'; });
    assert.strictEqual(mk.req.amount, 45000 * 1000);
    assert.strictEqual(mk.req.expiry, 900);
    assert.strictEqual(r.url, 'https://us-central1-bitcoin-quest-staging.cloudfunctions.net/premiumAlbyInvoice?order=' + r.orderId);
    assert.strictEqual(a.wallet.urls[0], FAKE_NWC);
    assert.ok(a.wallet.closed >= 1, 'wallet connection closed');
    const st = await a.h.getPremiumStatus({}, ctx('buyer'));
    assert.strictEqual(st.lightningOpen, true);
    assert.strictEqual(st.btcpayHost, 'us-central1-bitcoin-quest-staging.cloudfunctions.net');
});

test('prepaid months and Founders via Alby use server prices with the bitcoin discount', async function () {
    const a = setup();
    const m = await buy(a, { plan: 'months', rail: 'lightning', months: 3 });
    assert.strictEqual(m.amountCents, pricing.quote({ plan: 'months', rail: 'lightning', months: 3, nowMs: T0 }, {}).amountCents);
    assert.strictEqual(order(a, m.orderId).albySats, alby.centsToSats(m.amountCents, 100000));
    const f = await buy(a, { plan: 'founders', rail: 'lightning' });
    assert.strictEqual(f.provider, 'alby');
    assert.strictEqual(f.amountCents, 13500);
    assert.strictEqual(order(a, f.orderId).albySats, 135000);
    assert.ok(f.holdExpMs > T0);
});

test('monthly is not sold on Lightning', async function () {
    const a = setup();
    await rejects(buy(a, { plan: 'monthly', rail: 'lightning' }));
    assert.strictEqual(a.wallet.calls.length, 0);
});

test('BTCPay on: BTCPay stays the provider even if PREMIUM_ALBY=on', async function () {
    await withEnv({ PREMIUM_BTCPAY: 'on' }, async function () {
        const a = setup();
        // BTCPay call goes through fetch, which throws here; the point is no Alby call.
        await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
        assert.strictEqual(a.wallet.calls.length, 0);
    });
});

test('payment confirmed server-side by lookup_invoice: unpaid stays pending, settled grants once', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const hash = order(a, r.orderId).providerInvoiceId;
    let out = await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(out.outcomes.waiting, 1);
    assert.strictEqual(order(a, r.orderId).status, 'pending');
    assert.ok(!a.db.store.has('premium_entitlements/buyer'));
    a.wallet.settle(hash);
    out = await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(order(a, r.orderId).status, 'paid');
    const ent = a.db.store.get('premium_entitlements/buyer');
    assert.strictEqual(ent.prepaidUntilMs, pricing.addMonths(T0, 12));
    // second poll and buyer check: no double grant
    await a.h.reconcileAlbyOrders(50);
    const c = await a.h.checkPremiumBitcoinPayment({ orderId: r.orderId }, ctx('buyer'));
    assert.strictEqual(c.paid, true);
    assert.strictEqual(a.db.store.get('premium_entitlements/buyer').prepaidUntilMs, pricing.addMonths(T0, 12));
    assert.ok(a.db.store.has('premium_events/alby_' + hash + '_settled'));
});

test('Founders via Alby sells one seat on settlement', async function () {
    const a = setup();
    const f = await buy(a, { plan: 'founders', rail: 'lightning' });
    a.wallet.settle(order(a, f.orderId).providerInvoiceId);
    await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(order(a, f.orderId).status, 'paid');
    assert.strictEqual(a.db.store.get('premium_entitlements/buyer').founders, true);
    assert.strictEqual(a.db.store.get('premium_counters/founders').sold, 1);
});

test('underpaid settled invoice goes to review, no Premium', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const hash = order(a, r.orderId).providerInvoiceId;
    a.wallet.settle(hash, { amount: 1000 });
    await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(order(a, r.orderId).status, 'review');
    assert.ok(!a.db.store.has('premium_entitlements/buyer'));
});

test('lookup for a different payment hash never grants', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const hash = order(a, r.orderId).providerInvoiceId;
    a.wallet.settle(hash);
    const real = a.wallet.invoices[hash];
    a.wallet.invoices[hash] = Object.assign({}, real, { payment_hash: 'ff'.repeat(32) });
    const out = await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(out.outcomes.mismatch, 1);
    assert.strictEqual(order(a, r.orderId).status, 'pending');
});

test('buyer check: only the buyer, rate limited, confirms from the wallet', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    a.db.store.set('users/other', { over18: true });
    await rejects(a.h.checkPremiumBitcoinPayment({ orderId: r.orderId }, ctx('other')), 'no_order');
    let c = await a.h.checkPremiumBitcoinPayment({ orderId: r.orderId }, ctx('buyer'));
    assert.strictEqual(c.paid, false);
    await rejects(a.h.checkPremiumBitcoinPayment({ orderId: r.orderId }, ctx('buyer')), 'rate_limited');
    a.wallet.settle(order(a, r.orderId).providerInvoiceId);
    a.clock.now += 11000;
    c = await a.h.checkPremiumBitcoinPayment({ orderId: r.orderId }, ctx('buyer'));
    assert.strictEqual(c.paid, true);
});

test('expiry: unpaid invoice past expiry releases the order and frees a Founders hold', async function () {
    const a = setup();
    const f = await buy(a, { plan: 'founders', rail: 'lightning' });
    assert.ok(a.db.store.get('premium_counters/founders').holds[f.orderId]);
    a.clock.now += 16 * 60000;
    const out = await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(out.outcomes.expired, 1);
    assert.strictEqual(order(a, f.orderId).status, 'expired');
    assert.ok(!a.db.store.get('premium_counters/founders').holds[f.orderId]);
});

test('late settlement on an expired order is still granted by the poll', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const hash = order(a, r.orderId).providerInvoiceId;
    a.clock.now += 16 * 60000;
    await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(order(a, r.orderId).status, 'expired');
    a.wallet.settle(hash);
    await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(order(a, r.orderId).status, 'paid');
});

test('timeouts: wallet hang on make_invoice fails checkout, releases the order, logs no secret', async function () {
    const a = setup({ makeHang: true });
    const orig = alby.ALBY_CALL_TIMEOUT_MS;
    // Use a short timeout by patching withTimeout? Instead rely on the module timeout but keep test fast:
    // premiumAlby.withTimeout uses ALBY_CALL_TIMEOUT_MS (15 s). Patch timers by racing: skip if too slow.
    const t = Date.now();
    await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
    assert.ok(Date.now() - t < orig + 5000);
    const orders = [...a.db.store.entries()].filter(function (e) { return e[0].indexOf('premium_orders/') === 0; });
    assert.strictEqual(orders.length, 1);
    assert.strictEqual(orders[0][1].status, 'error');
    const text = JSON.stringify(a.logs);
    assert.ok(text.indexOf('cd'.repeat(32)) === -1 && text.indexOf('nostr+walletconnect') === -1, 'no NWC string in logs');
    assert.ok(text.indexOf('timeout') !== -1);
});

test('wallet error that echoes the connection string is never logged', async function () {
    const err = new Error('relay refused ' + FAKE_NWC);
    err.name = 'NWCError';
    const a = setup({ makeFail: err });
    await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
    const text = JSON.stringify(a.logs);
    assert.ok(text.indexOf('cd'.repeat(32)) === -1 && text.indexOf('nostr') === -1);
    assert.strictEqual(alby.safeNwcError(err), 'NWCError');
});

test('bad or missing NWC secret refuses before holding a Founders seat', async function () {
    const a = setup({ env: { ALBY_PREMIUM_NWC: '' } });
    await rejects(buy(a, { plan: 'founders', rail: 'lightning' }), 'alby_config');
    assert.ok(!a.db.store.has('premium_counters/founders'));
});

test('wallet invoice with the wrong amount is refused', async function () {
    const a = setup({ wrongAmount: true });
    await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
});

test('BTC price failure or out-of-band price fails closed', async function () {
    let a = setup({ btcUsd: async function () { throw new Error('btc_price_unavailable'); } });
    await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
    a = setup({ btcUsd: async function () { return { usd: 5, source: 'bad' }; } });
    await rejects(buy(a, { plan: 'yearly', rail: 'lightning' }), 'provider_error');
    assert.throws(function () { alby.centsToSats(4500, 0); });
    assert.strictEqual(alby.centsToSats(1, 100000), 10);
});

test('Invalid after paid: order goes to admin review and Premium is frozen until an admin restores it', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const hash = order(a, r.orderId).providerInvoiceId;
    a.wallet.settle(hash);
    await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(premium.summarize(a.db.store.get('premium_entitlements/buyer'), T0).active, true);
    Object.assign(a.wallet.invoices[hash], { state: 'failed', settled_at: 0 });
    const out = await a.h.reconcileAlbyOrders(50);
    assert.strictEqual(out.invalidPaid, 1);
    const ent = a.db.store.get('premium_entitlements/buyer');
    assert.strictEqual(ent.frozen, true);
    assert.strictEqual(premium.summarize(ent, T0).active, false);
    const rows = [...a.db.store.entries()].filter(function (e) { return e[0].indexOf('premium_review/') === 0 && e[1].reason === 'alby_paid_invoice_invalid'; });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(order(a, r.orderId).status, 'paid');
    // second run does not duplicate the review row
    await a.h.reconcileAlbyOrders(50);
    const rows2 = [...a.db.store.entries()].filter(function (e) { return e[0].indexOf('premium_review/') === 0 && e[1].reason === 'alby_paid_invoice_invalid'; });
    assert.strictEqual(rows2.length, 1);
    const restored = await a.h.adminRevokePremium({ uid: 'buyer', action: 'restore', reason: 'checked' }, { auth: { uid: 'admin1', token: { admin: true } } });
    assert.strictEqual(restored.active, true);
});

function fakeRes() {
    const r = { code: null, body: null, headers: {} };
    r.status = function (c) { r.code = c; return r; };
    r.send = function (b) { r.body = b; return r; };
    r.json = function (b) { r.body = b; return r; };
    r.set = function (k, v) { r.headers[k.toLowerCase()] = v; return r; };
    return r;
}

test('invoice page shows the bolt11 and confirms payment server-side; 404 when flag off', async function () {
    const a = setup();
    const r = await buy(a, { plan: 'yearly', rail: 'lightning' });
    const o = order(a, r.orderId);
    let res = fakeRes();
    await a.h.premiumAlbyInvoice({ method: 'GET', query: { order: r.orderId } }, res);
    assert.strictEqual(res.code, 200);
    assert.ok(String(res.body).indexOf(o.albyInvoice) !== -1);
    assert.ok(String(res.body).indexOf('45000 sats') !== -1);
    assert.ok(String(res.body).indexOf('buyer@') === -1);
    assert.strictEqual(res.headers['cache-control'], 'no-store');
    a.wallet.settle(o.providerInvoiceId);
    a.clock.now += 11000;
    res = fakeRes();
    await a.h.premiumAlbyInvoice({ method: 'GET', query: { order: r.orderId, format: 'json' } }, res);
    assert.strictEqual(res.body.status, 'paid');
    assert.strictEqual(order(a, r.orderId).status, 'paid');
    res = fakeRes();
    await a.h.premiumAlbyInvoice({ method: 'GET', query: { order: '<script>' } }, res);
    assert.strictEqual(res.code, 400);
    await withEnv({ PREMIUM_ALBY: undefined }, async function () {
        const r2 = fakeRes();
        await a.h.premiumAlbyInvoice({ method: 'GET', query: { order: r.orderId } }, r2);
        assert.strictEqual(r2.code, 404);
    });
});

test('bindings: Alby functions exported only with PREMIUM_ALBY=on and BTCPay off; secret bound only there', async function () {
    const ff = require(require.resolve('firebase-functions/v1', { paths: [require('path').join(__dirname, '..', 'functions')] }));
    const deps = { db: makeDb(), admin: {} };
    function names(fn) {
        const ep = fn && fn.__endpoint;
        return ep ? (ep.secretEnvironmentVariables || []).map(function (s) { return s.key; }) : [];
    }
    await withEnv({ PREMIUM_ALBY: undefined, PREMIUM_BTCPAY: undefined }, function () {
        const b = premium.bindPremium(ff, deps);
        assert.strictEqual(b.premiumAlbyPoll, undefined);
        assert.strictEqual(b.premiumAlbyInvoice, undefined);
        assert.strictEqual(b.checkPremiumBitcoinPayment, undefined);
        assert.strictEqual(names(b.createPremiumCheckout).indexOf('ALBY_PREMIUM_NWC'), -1);
    });
    await withEnv({ PREMIUM_ALBY: 'on', PREMIUM_BTCPAY: undefined }, function () {
        const b = premium.bindPremium(ff, deps);
        assert.ok(b.premiumAlbyPoll && b.premiumAlbyInvoice && b.checkPremiumBitcoinPayment);
        assert.ok(names(b.createPremiumCheckout).indexOf('ALBY_PREMIUM_NWC') !== -1);
        assert.ok(names(b.premiumAlbyPoll).indexOf('ALBY_PREMIUM_NWC') !== -1);
        assert.strictEqual(names(b.premiumAlbyPoll).indexOf('NWC_URL'), -1);
        assert.strictEqual(b.premiumBtcpayWebhook, undefined);
    });
    await withEnv({ PREMIUM_ALBY: 'on', PREMIUM_BTCPAY: 'on' }, function () {
        const b = premium.bindPremium(ff, deps);
        assert.strictEqual(b.premiumAlbyPoll, undefined);
        assert.strictEqual(names(b.createPremiumCheckout).indexOf('ALBY_PREMIUM_NWC'), -1);
    });
});

test('SA plan knows the Alby functions as optional, with dedicated accounts', async function () {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'runtimeServiceAccounts.js'), 'utf8');
    assert.ok(src.indexOf("premiumAlbyPoll: { id: 'fn-premium-alby-poll'") !== -1);
    assert.ok(src.indexOf("premiumAlbyInvoice: { id: 'fn-premium-alby-invoice'") !== -1);
    const plan = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'scripts', 'runtime-sa-plan.js'), 'utf8');
    assert.ok(/OPTIONAL_EXPORTS = [^\n]*premiumAlbyPoll/.test(plan));
});

test('source never logs the NWC string: premium.js logs Alby errors through safeNwcError only', async function () {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'premium.js'), 'utf8');
    const lines = src.split('\n').filter(function (l) { return /alby/i.test(l) && /log\(|console\./.test(l); });
    lines.forEach(function (l) {
        assert.ok(!/ALBY_PREMIUM_NWC|nwcUrl\(/.test(l), l);
        if (/err:/.test(l)) assert.ok(/safeNwcError/.test(l), l);
    });
    const helper = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'premiumAlby.js'), 'utf8');
    assert.ok(!/console\./.test(helper));
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
