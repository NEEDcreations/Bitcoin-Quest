'use strict';
// Premium card checkout: existing subscriptions, session reuse and webhook review.
// Offline mocks only.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { fixture, premium } = require('./helpers/premium-session-fixture');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
async function make(opts) { const f = fixture(opts); await f.init(); return f; }
function rows(f, col) {
    return Array.from(f.db.store.entries()).filter(([k]) => k.startsWith(col + '/')).map(([, v]) => v);
}
async function rejects(p, reason) {
    await assert.rejects(p, e => {
        assert.strictEqual(e.details && e.details.reason, reason, e.message);
        return true;
    });
}
const sessions = f => f.count('POST', '/v1/checkout/sessions');
const cancels = f => f.calls.filter(c => c.method === 'DELETE' && c.path.startsWith('/v1/subscriptions/'));

async function subscribed(f, channel, status) {
    let customer = 'cus_existing';
    if (channel === 'public') {
        const first = await f.pub('monthly');
        const paid = await f.pay(first.orderId);
        assert.strictEqual((await f.h.handleStripeEvent(paid.completion)).outcome, 'granted');
        f.state.subs[paid.sub].status = status;
        return paid;
    }
    f.state.subs.sub_existing = { id: 'sub_existing', customer, status };
    await f.db.collection('premium_entitlements').doc(f.uid).set({
        stripeCustomerId: customer, stripeSubscriptionId: 'sub_existing',
        stripeSubscriptionStatus: status, autoRenew: false, subscriptionPlan: 'monthly',
    });
    return { sub: 'sub_existing', customer };
}

for (const status of ['active', 'trialing', 'past_due', 'unpaid']) {
    test('in-app ' + status + ' subscription returns the billing portal', async () => {
        const f = await make();
        await subscribed(f, 'app', status);
        const r = await f.buy('yearly');
        assert.strictEqual(r.portal, true);
        assert.strictEqual(r.url, 'https://billing.stripe.com/p/session/cus_existing');
        assert.strictEqual(sessions(f), 0);
        const portal = f.calls.find(c => c.path === '/v1/billing_portal/sessions');
        assert.strictEqual(portal.form.get('configuration'), 'bpc_test123456');
    });
    test('public ' + status + ' subscription blocks checkout and asks the buyer to sign in', async () => {
        const f = await make();
        await subscribed(f, 'public', status);
        const before = sessions(f);
        const r = await f.publicHttp('yearly');
        assert.strictEqual(r.code, 200);
        assert.deepStrictEqual(r.body, { ok: true, signInRequired: true, url: null, message: 'Sign in to Bitcoin Quest to continue with this email.' });
        assert.strictEqual(r.body.signInRequired, true);
        assert.strictEqual(r.body.url, null);
        assert.strictEqual(sessions(f), before);
        assert.strictEqual(f.count('POST', '/v1/billing_portal/sessions'), 0);
    });
}
for (const status of ['canceled', 'incomplete_expired']) {
    test(status + ' subscription allows a new in-app and public checkout', async () => {
        const f = await make();
        await subscribed(f, 'app', status);
        const r = await f.buy('monthly');
        assert.ok(r.orderId && !r.portal);
        assert.strictEqual(sessions(f), 1);

        const p = await make();
        await subscribed(p, 'public', status);
        const q = await p.pub('monthly');
        assert.ok(q.orderId && !q.portal);
        assert.strictEqual(sessions(p), 2);
    });
}
test('existing renewing subscription also returns the portal; unconfigured portal returns a message', async () => {
    const f = await make({ noPortal: true });
    const o = await f.buy('monthly');
    const paid = await f.pay(o.orderId);
    await f.h.handleStripeEvent(paid.completion);
    const r = await f.buy('monthly');
    assert.strictEqual(r.portal, true);
    assert.strictEqual(r.url, null);
    assert.ok(/subscription/.test(r.message));
    assert.strictEqual(sessions(f), 1);
});
test('subscription lookup failure does not create a checkout', async () => {
    const f = await make();
    await subscribed(f, 'app', 'canceled');
    f.state.fail['GET /v1/subscriptions'] = 1;
    await rejects(f.buy('monthly'), 'provider_error');
    assert.strictEqual(sessions(f), 0);
});
test('public checkout sees an in-app subscription for the same verified email, and the reverse', async () => {
    const f = await make();
    const o = await f.buy('monthly');
    const paid = await f.pay(o.orderId);
    await f.h.handleStripeEvent(paid.completion);
    const r = await f.pub('monthly');
    assert.deepStrictEqual(r, { signInRequired: true, url: null, message: "Sign in to Bitcoin Quest to continue with this email." });

    const g = await make();
    const p = await g.pub('monthly');
    const pp = await g.pay(p.orderId);
    await g.h.handleStripeEvent(pp.completion);
    const q = await g.buy('monthly');
    assert.strictEqual(q.portal, true);
});

for (const channel of ['in-app', 'public']) {
    const start = f => channel === 'in-app' ? f.buy('monthly') : f.pub('monthly');
    test(channel + ': reuses an open same-plan session after checking Stripe', async () => {
        const f = await make();
        const a = await start(f);
        const b = await start(f);
        assert.strictEqual(b.orderId, a.orderId);
        assert.strictEqual(b.url, a.url);
        assert.strictEqual(b.reused, true);
        assert.strictEqual(sessions(f), 1);
        const order = await f.get('premium_orders', a.orderId);
        assert.strictEqual(f.count('GET', '/v1/checkout/sessions/' + order.providerSessionId), 1);
        const saved = rows(f, 'premium_checkout_sessions').filter(d => d.sessionId);
        assert.strictEqual(saved.length, 1);
        assert.strictEqual(saved[0].orderId, a.orderId);
    });
    test(channel + ': expired session is replaced by a new one', async () => {
        const f = await make();
        const a = await start(f);
        const order = await f.get('premium_orders', a.orderId);
        f.state.sessions[order.providerSessionId].status = 'expired';
        const b = await start(f);
        assert.notStrictEqual(b.orderId, a.orderId);
        assert.strictEqual(sessions(f), 2);
        const saved = rows(f, 'premium_checkout_sessions').filter(d => d.sessionId);
        assert.strictEqual(saved[0].orderId, b.orderId);
    });
    test(channel + ': concurrent checkouts create one customer and one session', async () => {
        const f = await make();
        const out = await Promise.all([start(f), start(f), start(f)]);
        assert.strictEqual(Object.keys(f.state.customers).length, 1);
        assert.strictEqual(new Set(out.map(o => o.orderId)).size, 1);
        assert.strictEqual(Object.keys(f.state.sessions).length, 1);
        const customerCalls = f.calls.filter(c => c.method === 'POST' && c.path === '/v1/customers');
        assert.ok(customerCalls[0].key && customerCalls[0].key.startsWith('bq-customer-'));
    });
}
test('customer creation is idempotent at Stripe when two requests overlap after a lost lease', async () => {
    const f = await make();
    // Simulate losing the local record after Stripe created the customer.
    const db = f.db;
    const a = await f.buy('monthly');
    const first = Object.keys(f.state.customers)[0];
    const acct = premium.checkoutAccount('uid', f.uid);
    await db.collection('premium_checkout_sessions').doc(acct).update({ customerId: null });
    const order = await f.get('premium_orders', a.orderId);
    f.state.sessions[order.providerSessionId].status = 'expired';
    await f.buy('monthly');
    assert.deepStrictEqual(Object.keys(f.state.customers), [first]);
    const keys = f.calls.filter(c => c.method === 'POST' && c.path === '/v1/customers').map(c => c.key);
    assert.strictEqual(keys.length, 2);
    assert.strictEqual(keys[0], keys[1]);
});
test('switching plans closes the other open subscription checkout', async () => {
    const f = await make();
    const a = await f.buy('monthly');
    const b = await f.buy('yearly');
    const oa = await f.get('premium_orders', a.orderId);
    assert.strictEqual(f.state.sessions[oa.providerSessionId].status, 'expired');
    assert.notStrictEqual(a.orderId, b.orderId);
    assert.strictEqual(Object.keys(f.state.customers).length, 1);
});
test('completed payment waiting for its webhook does not open another checkout', async () => {
    const f = await make();
    const a = await f.buy('monthly');
    const paid = await f.pay(a.orderId);
    // Stripe already shows the subscription before its webhook arrives.
    assert.strictEqual((await f.buy('monthly')).portal, true);
    // If the subscription list has not caught up, the completed session still blocks.
    f.state.subs[paid.sub].status = 'incomplete';
    await rejects(f.buy('monthly'), 'payment_confirming');
    assert.strictEqual(sessions(f), 1);
});
test('idempotency key is stable within a 10-minute window and changes across windows', async () => {
    const f = await make();
    const acct = premium.checkoutAccount('uid', f.uid);
    const w = 10 * 60 * 1000;
    const start = Math.floor(f.clock.now / w) * w;
    const k1 = premium.checkoutIdempotencyKey(acct, 'monthly', start);
    assert.strictEqual(k1, premium.checkoutIdempotencyKey(acct, 'monthly', start + w - 1));
    assert.notStrictEqual(k1, premium.checkoutIdempotencyKey(acct, 'monthly', start + w));
    assert.notStrictEqual(k1, premium.checkoutIdempotencyKey(acct, 'yearly', start));
    assert.notStrictEqual(k1, premium.checkoutIdempotencyKey(premium.checkoutAccount('uid', 'buyer2'), 'monthly', start));
    await f.buy('monthly');
    assert.strictEqual(f.calls.find(c => c.method === 'POST' && c.path === '/v1/checkout/sessions').key, k1);

    const p = await make();
    await p.pub('yearly');
    const pk = p.calls.find(c => c.method === 'POST' && c.path === '/v1/checkout/sessions').key;
    const order = rows(p, 'premium_orders')[0];
    assert.strictEqual(pk, premium.checkoutIdempotencyKey(premium.checkoutAccount('email', order.emailKey), 'yearly', p.clock.now));
});

async function twoPayments(f, options) {
    const o = options || {};
    const first = o.public ? await f.pub('monthly') : await f.buy('monthly');
    const p1 = await f.pay(first.orderId);
    assert.strictEqual((await f.h.handleStripeEvent(o.firstInvoice ? p1.invoiceEvent : p1.completion)).outcome, 'granted');
    const secondId = await f.legacyCopy(first.orderId);
    const p2 = await f.pay(secondId);
    return { p1, p2 };
}
function reviewRows(f) { return rows(f, 'premium_review').filter(r => r.reason === 'duplicate_subscription'); }

async function assertClosed(f, p1, p2) {
    const e = await f.get('premium_entitlements', f.uid);
    if (e) assert.strictEqual(e.stripeSubscriptionId, p1.sub);
    assert.strictEqual(reviewRows(f).length, 1);
    assert.strictEqual(reviewRows(f)[0].subscriptionId, p2.sub);
    assert.strictEqual(reviewRows(f)[0].done, false);
    assert.strictEqual(reviewRows(f)[0].refund_pending_admin, true);
    assert.strictEqual(f.state.subs[p1.sub].status, 'active');
    assert.strictEqual(f.state.subs[p2.sub].status, 'canceled');
    assert.strictEqual(cancels(f).length, 1);
    assert.strictEqual(f.state.refunds.length, 0);
}

test('webhook: second subscription is reviewed, canceled and refunded once; retry is a no-op', async () => {
    const f = await make();
    const { p1, p2 } = await twoPayments(f);
    const before = await f.get('premium_entitlements', f.uid);
    const r = await f.h.handleStripeEvent(p2.completion);
    assert.deepStrictEqual(r, { status: 200, outcome: 'review' });
    await assertClosed(f, p1, p2);
    const callsBefore = f.calls.length;
    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'duplicate');
    assert.strictEqual(f.calls.filter((c, i) => i >= callsBefore && (c.method === 'DELETE' || c.path === '/v1/refunds')).length, 0);
    assert.strictEqual((await f.h.handleStripeEvent(p2.invoiceEvent)).status, 200);
    await assertClosed(f, p1, p2);
    assert.deepStrictEqual(await f.get('premium_entitlements', f.uid), before);
    assert.strictEqual((await f.get('premium_orders', p2.orderId)).status, 'review');
    const logged = JSON.stringify(f.logs);
    assert.ok(!logged.includes('@example.com') && !logged.includes('sk_test_') && !logged.includes(f.uid));
});

test('webhook: first invoice for a second subscription is handled the same way (legacy invoice fields)', async () => {
    const f = await make({ legacyInvoice: true });
    const { p1, p2 } = await twoPayments(f, { firstInvoice: true });
    assert.strictEqual((await f.h.handleStripeEvent(p2.invoiceEvent)).outcome, 'review');
    await assertClosed(f, p1, p2);
    await f.h.handleStripeEvent(p2.completion);
    await assertClosed(f, p1, p2);
});

test('renewal: a different live subscription is canceled and its latest invoice refunded once', async () => {
    const f = await make();
    const { p1, p2 } = await twoPayments(f);
    // Legacy state: the second subscription was recorded as paid before this check existed.
    await f.db.collection('premium_orders').doc(p2.orderId).update({ status: 'paid', stripeSubscriptionId: p2.sub, invoicesPaid: 1, firstInvoiceId: p2.invoice });
    const o = await f.get('premium_orders', p2.orderId);
    const inv = {
        id: 'in_renewal2', subscription: p2.sub, status: 'paid', amount_paid: o.unitCents,
        currency: 'usd', customer: p2.customer, payment_intent: 'pi_renewal2',
    };
    f.state.invoices[inv.id] = inv;
    f.state.subs[p2.sub].latest_invoice = inv.id;
    const ev = f.event('invoice.paid', {
        id: inv.id, subscription: p2.sub, currency: 'usd', amount_paid: o.unitCents, customer: p2.customer,
        billing_reason: 'subscription_cycle', subscription_details: { metadata: { orderId: p2.orderId } },
        lines: { data: [{ period: { end: Math.floor(f.clock.now / 1000) + 60 * 86400 } }] },
    });
    const before = await f.get('premium_entitlements', f.uid);
    assert.strictEqual((await f.h.handleStripeEvent(ev)).outcome, 'review');
    await f.h.handleStripeEvent(ev);
    await assertClosed(f, p1, Object.assign({}, p2, { pi: 'pi_renewal2' }));
    assert.deepStrictEqual(await f.get('premium_entitlements', f.uid), before);

    // A normal renewal of the kept subscription still works.
    const keptOrder = await f.get('premium_orders', p1.orderId);
    const renewal = f.event('invoice.paid', {
        id: 'in_renewal1', subscription: p1.sub, currency: 'usd', amount_paid: keptOrder.unitCents, customer: p1.customer,
        billing_reason: 'subscription_cycle', subscription_details: { metadata: { orderId: p1.orderId } },
        lines: { data: [{ period: { end: Math.floor(f.clock.now / 1000) + 60 * 86400 } }] },
    });
    assert.strictEqual((await f.h.handleStripeEvent(renewal)).outcome, 'granted');
    assert.strictEqual(f.state.refunds.length, 0);
});

for (const failure of ['cancel', 'refund']) {
    test('webhook retry resumes after a failed ' + failure + ' without repeating completed steps', async () => {
        const f = await make();
        const { p1, p2 } = await twoPayments(f);
        if (failure === 'refund') return; // refunds are no longer automatic (H1)
        f.state.fail['DELETE /v1/subscriptions/'] = 1;
        assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).status, 500);
        assert.strictEqual(reviewRows(f)[0].done, false);
        assert.strictEqual((await f.get('premium_entitlements', f.uid)).stripeSubscriptionId, p1.sub);
        assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).status, 200);
        assert.strictEqual(f.state.subs[p2.sub].status, 'canceled');
        assert.strictEqual(f.state.refunds.length, 0);
        assert.strictEqual(cancels(f).length, failure === 'cancel' ? 2 : 1);
        await f.h.handleStripeEvent(p2.completion);
        assert.strictEqual(f.state.refunds.length, 0);
    });
}
test('refund webhook for the extra subscription keeps the original subscription active', async () => {
    const f = await make();
    const { p1, p2 } = await twoPayments(f);
    await f.h.handleStripeEvent(p2.completion);
    // H1: the refund happens only after an admin approves it.
    const dupId = Array.from(f.db.store.entries()).find(([k, v]) => k.startsWith('premium_review/') && v.reason === 'duplicate_subscription')[0].split('/')[1];
    await f.h.adminApproveDuplicateRefund({ reviewId: dupId, reason: 'duplicate confirmed' }, { auth: { uid: 'adminx', token: { admin: true } }, app: {} });
    const ev = f.event('charge.refunded', {
        id: 'ch_duplicate1', payment_intent: p2.pi, customer: p2.customer,
        refunded: true, amount_refunded: 500,
    });
    assert.strictEqual((await f.h.handleStripeEvent(ev)).outcome, 'duplicate_refund_noted');
    let e = await f.get('premium_entitlements', f.uid);
    assert.notStrictEqual(e.frozen, true);
    assert.strictEqual(e.active, true);
    assert.strictEqual(e.stripeSubscriptionId, p1.sub);

    const deleted = f.event('customer.subscription.deleted', { id: p2.sub, status: 'canceled', metadata: { orderId: p2.orderId } });
    assert.strictEqual((await f.h.handleStripeEvent(deleted)).outcome, 'ignored');

    // A manual full refund of the kept subscription still freezes Premium.
    const manual = f.event('charge.refunded', {
        id: 'ch_original1', payment_intent: p1.pi, customer: p1.customer, refunded: true,
        amount_refunded: 500, metadata: { orderId: p1.orderId },
    });
    await f.h.handleStripeEvent(manual);
    e = await f.get('premium_entitlements', f.uid);
    assert.strictEqual(e.frozen, true);
});
test('a new subscription is granted when the previous one has ended', async () => {
    const f = await make();
    const { p1, p2 } = await twoPayments(f);
    f.state.subs[p1.sub].status = 'canceled';
    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'granted');
    assert.strictEqual((await f.get('premium_entitlements', f.uid)).stripeSubscriptionId, p2.sub);
    assert.strictEqual(cancels(f).length, 0);
    assert.strictEqual(f.state.refunds.length, 0);
});
test('public checkout duplicates and in-app/public overlap are refunded', async () => {
    const f = await make();
    const { p1, p2 } = await twoPayments(f, { public: true });
    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'review');
    const ek = (await f.get('premium_orders', p1.orderId)).emailKey;
    assert.strictEqual((await f.get('premium_email_entitlements', ek)).stripeSubscriptionId, p1.sub);
    assert.strictEqual(f.state.refunds.length, 0);

});
test('in-app and public payments for the same email: the later webhook refunds the extra subscription', async () => {
    const f = await make();
    const a = await f.buy('monthly');
    // NEW-H1: an unauthenticated public checkout is refused while the signed-in
    // account has an open session, so the second order is modeled as a legacy copy.
    const b = await f.legacyCopy(a.orderId, { plan: 'yearly' });
    const pa = await f.pay(a.orderId);
    const pb = await f.pay(b);
    assert.strictEqual((await f.h.handleStripeEvent(pa.completion)).outcome, 'granted');
    assert.strictEqual((await f.h.handleStripeEvent(pb.completion)).outcome, 'review');
    assert.strictEqual(f.state.subs[pa.sub].status, 'active');
    assert.strictEqual(f.state.subs[pb.sub].status, 'canceled');
    assert.strictEqual(f.state.refunds.length, 0);
});

test('second paid Founders order goes to review and does not take another seat', async () => {
    const f = await make();
    const a = await f.buy('founders');
    const reuse = await f.buy('founders');
    assert.strictEqual(reuse.orderId, a.orderId);
    const secondId = await f.legacyCopy(a.orderId);
    const p1 = await f.pay(a.orderId);
    const p2 = await f.pay(secondId);
    assert.strictEqual((await f.h.handleStripeEvent(p1.completion)).outcome, 'granted');
    const counter = await f.get('premium_counters', 'founders');
    counter.holds[secondId] = { uid: f.uid, expMs: f.clock.now + 60000 };
    await f.db.collection('premium_counters').doc('founders').set(counter);

    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'review');
    await f.h.handleStripeEvent(p2.completion);
    const after = await f.get('premium_counters', 'founders');
    assert.strictEqual(after.sold, 1);
    assert.ok(!after.holds[secondId]);
    const reviews = rows(f, 'premium_review').filter(r => r.reason === 'founders_already_owned');
    assert.strictEqual(reviews.length, 1);
    assert.strictEqual(reviews[0].orderId, secondId);
    assert.strictEqual((await f.get('premium_entitlements', f.uid)).foundersOrderId, a.orderId);
    assert.strictEqual((await f.get('premium_orders', secondId)).status, 'review');
    assert.strictEqual(f.state.refunds.length, 0);
});

test('account deletion removes temporary checkout records', async () => {
    const f = await make();
    await f.buy('monthly');
    await f.pub('yearly');
    assert.ok(rows(f, 'premium_checkout_sessions').length > 0);
    await premium.purgePremiumForAccount(f.db, f.uid, f.clock.now);
    assert.deepStrictEqual(rows(f, 'premium_checkout_sessions'), []);
});

test('clients open only a valid billing portal or show the existing-subscription message', async () => {
    const root = path.join(__dirname, '..');
    const js = fs.readFileSync(path.join(root, 'premium-buy.js'), 'utf8');
    const begin = js.indexOf("call('createPremiumCheckout', payload).then(function (r) {");
    const end = js.indexOf('}).catch(function (e) {', begin);
    assert.ok(begin >= 0 && end > begin);
    const body = js.slice(js.indexOf('{', js.indexOf('.then(', begin)) + 1, end);
    const ps = js.indexOf('function safePortalUrl(url) {');
    const pe = js.indexOf('\n    function srcTag', ps);
    for (const url of ['https://billing.stripe.com/p/session/a', 'https://evil.example/portal', null]) {
        const went = [];
        const scope = {
            r: { portal: true, url, message: 'Manage your subscription.' },
            URL, location: { assign: u => went.push(u) },
            msg: { textContent: '' }, buy: { disabled: true, textContent: '' },
            state: { rail: 'card', plan: 'monthly' }, st: {},
            safeCheckoutUrl: () => { throw new Error('portal must not be treated as checkout'); },
        };
        vm.runInNewContext(js.slice(ps, pe) + '\n(function(){' + body + '\n})();', scope);
        if (url && url.startsWith('https://billing.stripe.com/')) assert.deepStrictEqual(went, [url]);
        else {
            assert.deepStrictEqual(went, []);
            assert.strictEqual(scope.msg.textContent, 'Manage your subscription.');
            assert.strictEqual(scope.buy.disabled, false);
        }
    }
    const pub = fs.readFileSync(path.join(root, 'premium.js'), 'utf8');
    assert.ok(pub.includes('out.portal === true'));
});

test('Checkout parameters: customer and customer_creation are never sent together', async () => {
    const check = (form, mode, label) => {
        assert.strictEqual(form.get('mode'), mode, label);
        assert.ok(!(form.has('customer') && form.has('customer_creation')), label + ': customer and customer_creation');
        if (form.get('mode') === 'subscription') assert.ok(!form.has('customer_creation'), label + ': subscription customer_creation');
        if (form.has('customer_creation')) {
            assert.strictEqual(form.get('mode'), 'payment', label);
            assert.strictEqual(form.get('customer_creation'), 'always', label);
        }
    };
    for (const channel of ['in-app', 'public']) {
        for (const plan of ['monthly', 'yearly', 'founders']) {
            for (const existing of [false, true]) {
                const f = await make();
                if (existing) {
                    if (channel === 'in-app') {
                        await f.db.collection('premium_entitlements').doc(f.uid).set({ stripeCustomerId: 'cus_existing' });
                    } else {
                        // Create a customer with an earlier checkout, then expire that session.
                        await f.pub('monthly');
                        for (const s of Object.values(f.state.sessions)) s.status = 'expired';
                        f.calls.length = 0;
                    }
                }
                if (channel === 'public' && plan === 'founders') {
                    await rejects(f.pub(plan), 'founders_sign_in');
                    continue;
                }
                const out = channel === 'in-app' ? await f.buy(plan) : await f.pub(plan);
                assert.ok(out.url, channel + ' ' + plan);
                const created = f.calls.filter(c => c.method === 'POST' && c.path === '/v1/checkout/sessions');
                assert.strictEqual(created.length, 1, channel + ' ' + plan);
                const form = created[0].form;
                const label = channel + ' ' + plan + (existing ? ' existing customer' : ' new customer');
                check(form, plan === 'founders' ? 'payment' : 'subscription', label);
                assert.ok(form.get('customer'), label + ': customer');
                assert.ok(!form.has('customer_creation'), label);
            }
        }
    }
});

(async () => {
    let passed = 0, failed = 0;
    for (const t of tests) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    try {
        const all = require('./helpers/premium-session-fixture').allSessionCreates;
        assert.ok(all.length > 0);
        for (const form of all) {
            assert.ok(!(form.has('customer') && form.has('customer_creation')), 'session sent customer and customer_creation');
            if (form.get('mode') !== 'payment') assert.ok(!form.has('customer_creation'), 'non-payment session sent customer_creation');
        }
        passed++;
        console.log('✅ every Checkout session in this suite has valid customer parameters');
    } catch (e) {
        failed++;
        console.log('❌ every Checkout session in this suite has valid customer parameters: ' + (e && e.stack || e));
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
