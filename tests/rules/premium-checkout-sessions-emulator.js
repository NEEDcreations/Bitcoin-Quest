#!/usr/bin/env node
'use strict';
// Premium checkout transactions against the local Firestore emulator. Stripe is mocked.
const assert = require('assert');
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host) { console.error('FIRESTORE_EMULATOR_HOST is required'); process.exit(1); }
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { fixture } = require('../helpers/premium-session-fixture');

const app = initializeApp({ projectId: 'demo-premium-checkout' }, 'premium-checkout-sessions');
const db = getFirestore(app);
let passed = 0, failed = 0;

async function clear() {
    const r = await fetch('http://' + host + '/emulator/v1/projects/demo-premium-checkout/databases/(default)/documents', { method: 'DELETE' });
    if (!r.ok) throw new Error('could not clear emulator: ' + r.status);
}
async function test(name, opts, fn) {
    try {
        await clear();
        const f = fixture(Object.assign({ db }, opts));
        await f.init();
        await fn(f);
        passed++;
        console.log('✅ ' + name);
    } catch (e) {
        failed++;
        console.log('❌ ' + name + ': ' + (e && e.stack || e));
    }
}

(async () => {
    try {
        for (const channel of ['in-app', 'public']) {
            await test(channel + ': concurrent first checkouts create one customer and reuse one session', {}, async f => {
                const start = () => channel === 'in-app' ? f.buy('monthly') : f.pub('monthly');
                const out = await Promise.all([start(), start(), start(), start()]);
                assert.strictEqual(Object.keys(f.state.customers).length, 1);
                assert.strictEqual(Object.keys(f.state.sessions).length, 1);
                assert.strictEqual(new Set(out.map(x => x.orderId)).size, 1);
                const docs = await db.collection('premium_checkout_sessions').get();
                docs.forEach(d => assert.ok(!d.data().lockToken, 'lease released'));
            });
        }

        await test('concurrent webhooks for two paid subscriptions keep one and refund the other once', {}, async f => {
            const a = await f.buy('monthly');
            const second = await f.legacyCopy(a.orderId);
            const p1 = await f.pay(a.orderId);
            const p2 = await f.pay(second);
            const results = await Promise.all([
                f.h.handleStripeEvent(p1.completion),
                f.h.handleStripeEvent(p2.invoiceEvent),
            ]);
            results.forEach(r => assert.strictEqual(r.status, 200, JSON.stringify(r)));
            const e = await f.get('premium_entitlements', f.uid);
            const reviews = await db.collection('premium_review').where('reason', '==', 'duplicate_subscription').get();
            assert.strictEqual(reviews.size, 1);
            const review = reviews.docs[0].data();
            assert.strictEqual(review.keptSubscriptionId, e.stripeSubscriptionId);
            assert.strictEqual(f.state.subs[e.stripeSubscriptionId].status, 'active');
            assert.strictEqual(f.state.subs[review.subscriptionId].status, 'canceled');
            assert.strictEqual(f.state.refunds.length, 0);

            await Promise.all([
                f.h.handleStripeEvent(p1.completion),
                f.h.handleStripeEvent(p2.invoiceEvent),
                f.h.handleStripeEvent(p2.completion),
            ]);
            assert.strictEqual(f.state.refunds.length, 0);
            assert.strictEqual(f.calls.filter(c => c.method === 'DELETE').length, 1);
        });

        await test('concurrent in-app and public payments for the same email leave one subscription', {}, async f => {
            const a = await f.buy('monthly');
            // NEW-H1: an unauthenticated public checkout is refused while the signed-in
            // account has an open session, so the second order is modeled as a legacy copy.
            const b = await f.legacyCopy(a.orderId, { plan: 'yearly' });
            const p1 = await f.pay(a.orderId);
            const p2 = await f.pay(b);
            const results = await Promise.all([
                f.h.handleStripeEvent(p1.completion),
                f.h.handleStripeEvent(p2.completion),
            ]);
            results.forEach(r => assert.strictEqual(r.status, 200, JSON.stringify(r)));
            assert.strictEqual(Object.values(f.state.subs).filter(s => s.status === 'active').length, 1);
            assert.strictEqual(f.state.refunds.length, 0);
        });

        await test('concurrent duplicate deliveries resume a failed cancel once; no refund is made', {}, async f => {
            const a = await f.buy('monthly');
            const second = await f.legacyCopy(a.orderId);
            const p1 = await f.pay(a.orderId);
            const p2 = await f.pay(second);
            assert.strictEqual((await f.h.handleStripeEvent(p1.completion)).outcome, 'granted');
            f.state.fail['DELETE /v1/subscriptions/'] = 1;
            assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).status, 500);
            const retry = await Promise.all([
                f.h.handleStripeEvent(p2.completion),
                f.h.handleStripeEvent(p2.completion),
            ]);
            assert.ok(retry.some(r => r.status === 200));
            assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).status, 200);
            assert.strictEqual(f.state.refunds.length, 0);
            assert.strictEqual(f.calls.filter(c => c.method === 'DELETE').length, 2);
            assert.strictEqual((await f.get('premium_entitlements', f.uid)).stripeSubscriptionId, p1.sub);
        });

        await test('concurrent Founders payments sell one seat and review the other', {}, async f => {
            const a = await f.buy('founders');
            const second = await f.legacyCopy(a.orderId);
            const p1 = await f.pay(a.orderId);
            const p2 = await f.pay(second);
            const results = await Promise.all([
                f.h.handleStripeEvent(p1.completion),
                f.h.handleStripeEvent(p2.completion),
            ]);
            assert.deepStrictEqual(results.map(r => r.outcome).sort(), ['granted', 'review']);
            assert.strictEqual((await f.get('premium_counters', 'founders')).sold, 1);
        });
    } finally {
        await deleteApp(app);
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
