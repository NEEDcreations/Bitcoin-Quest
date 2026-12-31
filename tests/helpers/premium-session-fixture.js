'use strict';
// Shared offline fixture for Premium checkout session tests.
// Reuses the in-memory Firestore fake from the main checkout suite.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = process.env.BQ_TEST_ROOT || path.join(__dirname, '..', '..');
const premium = require(path.join(root, 'functions', 'src', 'premium.js'));

function base() {
    const file = path.join(__dirname, '..', 'test-premium-checkout.js');
    const source = fs.readFileSync(file, 'utf8');
    const a = source.indexOf('const db_strict');
    const marker = 'const T0 = ';
    const b = source.indexOf(marker, a);
    if (a < 0 || b < 0) throw new Error('checkout test fixture not found');
    const sandbox = {};
    const c = source.indexOf('function clone(v)');
    const cloneLine = source.slice(c, source.indexOf('\n', c));
    vm.runInNewContext(cloneLine + '\n' + source.slice(a, b) + '\nthis.out = { makeDb: makeDb };', sandbox);
    return sandbox.out;
}
const { makeDb } = base();
// Every Checkout session create across all fixtures, for checks after the suite.
const allSessionCreates = [];

class HttpsError extends Error {
    constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}
const T0 = Date.parse('2026-11-20T15:00:00.000Z');

function fixture(options) {
    const opts = options || {};
    const db = opts.db || makeDb();
    // The in-memory fake has no transaction isolation; serialize its transactions
    // the way Firestore retries conflicting ones. Emulator tests use real Firestore.
    if (!opts.db) {
        const originalTx = db.runTransaction.bind(db);
        let chain = Promise.resolve();
        db.runTransaction = function (fn) {
            const run = chain.then(() => originalTx(fn));
            chain = run.catch(() => {});
            return run;
        };
    }
    const clock = { now: T0 };
    const calls = [];
    const logs = [];
    const state = {
        customers: {}, sessions: {}, subs: {}, invoices: {}, refunds: [],
        idem: new Map(), fail: {}, legacyInvoice: opts.legacyInvoice === true,
    };
    let seq = 0;
    function id(prefix) { seq++; return prefix + '_' + String(seq).padStart(6, '0'); }
    const reply = (body, status) => ({ ok: !status || status < 400, status: status || 200, json: async () => JSON.parse(JSON.stringify(body)) });
    const missing = () => reply({ error: { code: 'resource_missing' } }, 404);

    async function fetchMock(url, init) {
        if (url === 'https://api.stripe.com/v1/checkout/sessions' && init.method === 'POST') {
            allSessionCreates.push(new URLSearchParams(init.body || ''));
        }
        if (!url.startsWith('https://api.stripe.com/')) throw new Error('unexpected provider call');
        const u = new URL(url);
        const p = u.pathname;
        const method = init.method;
        const form = new URLSearchParams(init.body || '');
        const key = init.headers['Idempotency-Key'] || null;
        calls.push({ method, path: p, query: u.search, form, key });
        await Promise.resolve();

        const failKey = method + ' ' + p;
        for (const k of Object.keys(state.fail)) {
            if (state.fail[k] && failKey.startsWith(k)) {
                state.fail[k]--;
                return reply({ error: { code: 'api_error' } }, 500);
            }
        }
        if (method === 'POST' && key && state.idem.has(key)) {
            const prev = state.idem.get(key);
            if (prev.body !== init.body || prev.path !== p) return reply({ error: { code: 'idempotency_error' } }, 400);
            return reply(prev.result);
        }
        const save = (result) => {
            if (method === 'POST' && key) state.idem.set(key, { body: init.body, path: p, result: JSON.parse(JSON.stringify(result)) });
            return reply(result);
        };

        if (p === '/v1/customers' && method === 'POST') {
            const c = { id: id('cus'), email: form.get('email') };
            state.customers[c.id] = c;
            return save(c);
        }
        if (p === '/v1/subscriptions' && method === 'GET') {
            const customer = u.searchParams.get('customer');
            return reply({ data: Object.values(state.subs).filter(s => s.customer === customer), has_more: false });
        }
        if (p === '/v1/checkout/sessions' && method === 'POST') {
            if (form.has('customer_creation') && (form.has('customer') || form.get('mode') !== 'payment')) {
                return reply({ error: { code: 'parameter_unknown' } }, 400);
            }
            const s = {
                id: id('cs_test'), url: null, status: 'open',
                expires_at: Number(form.get('expires_at')),
                customer: form.get('customer'),
                orderId: form.get('client_reference_id'),
                client_reference_id: form.get('client_reference_id'),
                metadata: { orderId: form.get('client_reference_id') },
            };
            s.url = 'https://checkout.stripe.com/c/pay/' + s.id;
            state.sessions[s.id] = s;
            return save(s);
        }
        let m = p.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/);
        if (m) {
            const s = state.sessions[m[1]];
            if (!s) return missing();
            if (m[2] && method === 'POST') {
                if (s.status !== 'open') return reply({ error: { code: 'checkout_session_not_open' } }, 400);
                s.status = 'expired';
                return save(s);
            }
            if (u.search.includes('expand')) {
                return reply({ id: s.id, payment_intent: { payment_method: { type: 'card', card: { fingerprint: 'fp_' + s.id } } } });
            }
            return reply(s);
        }
        if (p === '/v1/billing_portal/sessions' && method === 'POST') {
            return reply({ url: 'https://billing.stripe.com/p/session/' + form.get('customer') });
        }
        m = p.match(/^\/v1\/subscriptions\/([^/]+)$/);
        if (m) {
            const s = state.subs[m[1]];
            if (!s) return missing();
            if (method === 'DELETE') s.status = 'canceled';
            return reply(s);
        }
        m = p.match(/^\/v1\/invoices\/([^/]+)$/);
        if (m && method === 'GET') return state.invoices[m[1]] ? reply(state.invoices[m[1]]) : missing();
        if (p === '/v1/invoices' && method === 'GET') {
            const sub = u.searchParams.get('subscription');
            return reply({ data: Object.values(state.invoices).filter(i => (i.subscription || (i.parent && i.parent.subscription_details.subscription)) === sub && i.status === 'paid').reverse() });
        }
        if (p === '/v1/invoice_payments' && method === 'GET') {
            const invoice = u.searchParams.get('invoice');
            const inv = state.invoices[invoice];
            if (inv && inv._pi) return reply({ data: [{ invoice, status: 'paid', payment: { type: 'payment_intent', payment_intent: inv._pi } }] });
            return reply({ data: [] });
        }
        if (p === '/v1/refunds' && method === 'GET') {
            const pi = u.searchParams.get('payment_intent');
            const ch = u.searchParams.get('charge');
            return reply({ data: state.refunds.filter(r => (pi && r.payment_intent === pi) || (ch && r.charge === ch)) });
        }
        if (p === '/v1/refunds' && method === 'POST') {
            const metadata = {};
            for (const [k, v] of form) {
                const mm = k.match(/^metadata\[(.+)\]$/);
                if (mm) metadata[mm[1]] = v;
            }
            const r = { id: id('re'), status: 'succeeded', payment_intent: form.get('payment_intent'), charge: form.get('charge'), amount: Number(form.get('amount')), metadata };
            state.refunds.push(r);
            return save(r);
        }
        if (p === '/v1/checkout/sessions' && method === 'GET') {
            const customer = u.searchParams.get('customer');
            const status = u.searchParams.get('status');
            return reply({ data: Object.values(state.sessions).filter(x => x.customer === customer && (!status || x.status === status)).reverse(), has_more: false });
        }
        throw new Error('unexpected mocked Stripe call ' + method + ' ' + p);
    }

    const deps = {
        db, HttpsError, now: () => clock.now,
        env: {
            STRIPE_SECRET_KEY: 'sk_test_' + 'x'.repeat(24),
            STRIPE_WEBHOOK_SECRET: 'fake',
            PREMIUM_HASH_KEY: 'fake-premium-hash-key-0123456789',
        },
        fetch: fetchMock,
        projectId: opts.projectId || 'bitcoin-quest-staging',
        getAuthUser: async () => ({ metadata: { creationTime: new Date(T0 - 86400000).toUTCString() } }),
        verifyTurnstile: async () => ({ success: true, hostname: 'bitcoin-quest-staging.web.app', action: 'premium_checkout' }),
        isOffline: async () => false,
        stepUp: opts.stepUp || (async () => true),
        log: (msg, data) => logs.push({ msg, data }),
        lockWaitMs: 5,
    };
    const h = premium.createPremiumHandlers(deps);

    let eventSeq = 0;
    function event(type, object) {
        eventSeq++;
        return { id: 'evt_' + eventSeq + '_' + Math.random().toString(16).slice(2), type, livemode: false, data: { object } };
    }
    const uid = opts.uid || 'buyer1';
    const ctx = (who) => ({ auth: { uid: who || uid, token: { firebase: { sign_in_provider: 'password' }, email: (who || uid) + '@example.com', email_verified: true } }, app: {} });
    const terms = { rail: 'card', acceptTerms: true, autoRenewConsent: true };

    async function get(col, doc) {
        const s = await db.collection(col).doc(doc).get();
        return s.exists ? s.data() : null;
    }
    async function init() {
        const settings = Object.assign({ checkoutEnabled: true, stripePortalConfigId: 'bpc_test123456' }, opts.config || {});
        if (opts.noPortal) delete settings.stripePortalConfigId;
        await db.collection('premium_config').doc('settings').set(settings);
        for (const who of [uid, 'buyer2']) await db.collection('users').doc(who).set({ over18: true });
    }

    function buy(plan, who) { return h.createPremiumCheckout(Object.assign({ plan: plan || 'monthly' }, terms), ctx(who)); }
    function pub(plan, email, ip) {
        return h.publicCheckout(Object.assign({ plan: plan || 'monthly', email: email || uid + '@example.com', confirm18: true, turnstileToken: 'ok' }, terms), ip || '203.0.113.5', null);
    }
    async function publicHttp(plan, email) {
        const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, set() { return this; } };
        await h.premiumPublicCheckout({
            method: 'POST', headers: { origin: 'https://bitcoin-quest-staging.web.app', 'x-forwarded-for': '203.0.113.8' },
            body: Object.assign({ plan: plan || 'monthly', email: email || uid + '@example.com', confirm18: true, turnstileToken: 'ok' }, terms),
        }, res);
        return res;
    }

    // Simulate the buyer paying in Stripe. Returns the completion event without delivering it.
    async function pay(orderId, options2) {
        const o = await get('premium_orders', orderId);
        const s = state.sessions[o.providerSessionId];
        s.status = 'complete';
        const options3 = options2 || {};
        const out = { orderId, sessionId: s.id, customer: s.customer };
        if (o.lifetime) {
            out.completion = event('checkout.session.completed', { id: s.id, client_reference_id: orderId, amount_total: o.expectedTotalCents, currency: 'usd', mode: 'payment', payment_status: 'paid', customer: s.customer });
            return out;
        }
        const sub = { id: id('sub'), customer: s.customer, status: options3.status || 'active', created: Math.floor(clock.now / 1000) };
        const inv = {
            id: id('in'), status: 'paid', amount_paid: o.amountCents, currency: 'usd',
            customer: s.customer,
        };
        const pi = id('pi');
        if (state.legacyInvoice) {
            inv.subscription = sub.id;
            inv.payment_intent = pi;
        } else {
            inv.parent = { subscription_details: { subscription: sub.id, metadata: { orderId } } };
            inv._pi = pi;
        }
        sub.latest_invoice = inv.id;
        state.subs[sub.id] = sub;
        state.invoices[inv.id] = inv;
        out.sub = sub.id; out.invoice = inv.id; out.pi = pi;
        out.completion = event('checkout.session.completed', {
            id: s.id, client_reference_id: orderId, amount_total: o.expectedTotalCents,
            currency: 'usd', mode: 'subscription', payment_status: 'paid', customer: s.customer, subscription: sub.id, invoice: inv.id,
        });
        out.invoiceEvent = event('invoice.paid', {
            id: inv.id, currency: 'usd', amount_paid: inv.amount_paid, customer: s.customer,
            billing_reason: 'subscription_create',
            parent: { subscription_details: { subscription: sub.id, metadata: { orderId } } },
            lines: { data: [{ period: { end: Math.floor(clock.now / 1000) + 30 * 86400 } }] },
        });
        return out;
    }

    // Model orders opened by the previous version, where several sessions could be open.
    async function legacyCopy(orderId, changes) {
        const o = await get('premium_orders', orderId);
        const copy = Object.assign({}, o, changes || {});
        const newId = id('legacyorder');
        const s = { id: id('cs_test'), status: 'open', expires_at: Math.floor(clock.now / 1000) + 1800, customer: oCustomer(o), orderId: newId };
        s.url = 'https://checkout.stripe.com/c/pay/' + s.id;
        state.sessions[s.id] = s;
        copy.status = 'pending';
        for (const k of ['stripeSubscriptionId', 'stripeCustomerId', 'paidAtMs', 'providerRef', 'invoicesPaid', 'firstInvoiceId', 'trialInvoicePeriodEnd', 'cardFpHash']) delete copy[k];
        copy.providerSessionId = s.id;
        await db.collection('premium_orders').doc(newId).set(copy);
        return newId;
    }
    function oCustomer(o) {
        const s = state.sessions[o.providerSessionId];
        return s ? s.customer : null;
    }

    const count = (method, prefix) => calls.filter(c => c.method === method && (typeof prefix === 'string' ? c.path === prefix || c.path.startsWith(prefix + '?') : prefix.test(c.path))).length;

    return { db, h, deps, clock, calls, logs, state, init, buy, pub, publicHttp, pay, get, legacyCopy, event, count, uid, ctx };
}
module.exports = { fixture, premium, T0, HttpsError, allSessionCreates };
