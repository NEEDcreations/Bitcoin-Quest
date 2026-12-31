'use strict';
// Red Team fixes for the Premium double-charge branch. Offline mocks only; Stripe is never called.
const assert = require('assert');
const crypto = require('crypto');
const { fixture, premium } = require('./helpers/premium-session-fixture');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
async function make(opts) { const f = fixture(opts); await f.init(); return f; }
function rows(f, col) {
    return Array.from(f.db.store.entries()).filter(([k]) => k.startsWith(col + '/')).map(([, v]) => v);
}
function dupRows(f) { return rows(f, 'premium_review').filter(r => r.reason === 'duplicate_subscription'); }
const refundPosts = f => f.calls.filter(c => c.method === 'POST' && c.path === '/v1/refunds').length;
const sessionCreates = f => f.calls.filter(c => c.method === 'POST' && c.path === '/v1/checkout/sessions').length;
const openSessions = f => Object.values(f.state.sessions).filter(s => s.status === 'open').length;
async function rejects(p, reason) {
    await assert.rejects(p, e => { assert.strictEqual(e.details && e.details.reason, reason, e.message + ' ' + JSON.stringify(e.details)); return true; });
}
const adminCtx = (claims) => ({ auth: { uid: 'adminx', token: Object.assign({ firebase: { sign_in_provider: 'password' } }, claims || { admin: true }) }, app: {} });

async function twoPaid(f) {
    const first = await f.buy('monthly');
    const p1 = await f.pay(first.orderId);
    assert.strictEqual((await f.h.handleStripeEvent(p1.completion)).outcome, 'granted');
    const secondId = await f.legacyCopy(first.orderId);
    const p2 = await f.pay(secondId);
    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'review');
    return { p1, p2 };
}
function dupId(f) {
    const e = Array.from(f.db.store.entries()).find(([k, v]) => k.startsWith('premium_review/') && v.reason === 'duplicate_subscription');
    return e[0].split('/')[1];
}

// ---------- H1 ----------
test('H1: duplicate webhook cancels the extra subscription and holds the refund; nothing is refunded', async () => {
    const f = await make();
    const { p1, p2 } = await twoPaid(f);
    const row = dupRows(f)[0];
    assert.strictEqual(f.state.subs[p2.sub].status, 'canceled');
    assert.strictEqual(f.state.subs[p1.sub].status, 'active');
    assert.strictEqual(row.refund_pending_admin, true);
    assert.strictEqual(row.refunded, false);
    assert.strictEqual(row.done, false);
    assert.strictEqual(refundPosts(f), 0);
    await f.h.handleStripeEvent(p2.invoiceEvent);
    await f.h.sweepExpired(50);
    f.clock.now += 3 * 3600000;
    await f.h.sweepExpired(50);
    assert.strictEqual(refundPosts(f), 0, 'no automatic refund from webhook retries or sweeps');
});

test('H1: a second paid Founders order is never refunded automatically', async () => {
    const f = await make();
    const a = await f.buy('founders');
    const secondId = await f.legacyCopy(a.orderId);
    const p1 = await f.pay(a.orderId);
    const p2 = await f.pay(secondId);
    assert.strictEqual((await f.h.handleStripeEvent(p1.completion)).outcome, 'granted');
    assert.strictEqual((await f.h.handleStripeEvent(p2.completion)).outcome, 'review');
    f.clock.now += 3 * 3600000;
    await f.h.sweepExpired(50);
    assert.strictEqual(refundPosts(f), 0);
    const fr = rows(f, 'premium_review').find(r => r.reason === 'founders_already_owned');
    assert.ok(fr);
    await rejects(f.h.adminApproveDuplicateRefund({ reviewId: 'duplicate_founders_' + secondId, reason: 'x' }, adminCtx()), 'no_review');
    assert.strictEqual(refundPosts(f), 0);
});

test('H1: admin approve needs the admin claim and a fresh step-up; then refunds exactly once', async () => {
    const f = await make();
    const { p2 } = await twoPaid(f);
    const rid = dupId(f);
    await rejects(f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'dup' }, { auth: null }), 'not_admin');
    await rejects(f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'dup' }, adminCtx({ admin: false })), 'not_admin');
    assert.strictEqual(refundPosts(f), 0);

    let stepUps = 0;
    const denied = fixture({ db: f.db, stepUp: async () => { stepUps++; throw new (require('./helpers/premium-session-fixture').HttpsError)('failed-precondition', 'step up', { reason: 'step_up' }); } });
    const h2 = denied.h;
    await assert.rejects(h2.adminApproveDuplicateRefund({ reviewId: rid, reason: 'dup' }, adminCtx()));
    assert.strictEqual(stepUps, 1);
    assert.strictEqual(refundPosts(f), 0, 'no refund without step-up');

    await rejects(f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: '' }, adminCtx()), 'no_reason');
    const out = await f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'duplicate confirmed' }, adminCtx());
    assert.strictEqual(out.ok, true);
    assert.strictEqual(refundPosts(f), 1);
    assert.strictEqual(f.state.refunds[0].payment_intent, p2.pi);
    const again = await f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'again' }, adminCtx());
    assert.strictEqual(again.already, true);
    assert.strictEqual(refundPosts(f), 1);
    const row = dupRows(f)[0];
    assert.strictEqual(row.refunded, true);
    assert.strictEqual(row.done, true);
    assert.ok(rows(f, 'premium_admin_audit').some(a => a.action === 'approve_duplicate_refund'));
});

test('H1: admin decline closes the row without a refund', async () => {
    const f = await make();
    await twoPaid(f);
    const rid = dupId(f);
    const out = await f.h.adminApproveDuplicateRefund({ reviewId: rid, action: 'decline', reason: 'keep it' }, adminCtx());
    assert.strictEqual(out.declined, true);
    assert.strictEqual(refundPosts(f), 0);
    assert.strictEqual(dupRows(f)[0].done, true);
});

test('H1: the default step-up is the admin 2FA step-up and the action is registered', () => {
    const fs = require('fs');
    const src = fs.readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'premium.js'), 'utf8');
    assert.ok(src.includes("sf.requireAdminStepUp(sf.stamp(dd, ctx), 'adminApproveDuplicateRefund')"));
    const sf = fs.readFileSync(require('path').join(__dirname, '..', 'functions', 'src', 'secondFactor.js'), 'utf8');
    assert.ok(/adminApproveDuplicateRefund: true/.test(sf));
    const idx = fs.readFileSync(require('path').join(__dirname, '..', 'functions', 'index.js'), 'utf8');
    assert.ok(idx.includes('exports.adminApproveDuplicateRefund'));
});

// ---------- M1 ----------
async function crashAfterCreate(f) {
    // Stripe creates the session, then saving providerSessionId fails.
    const orig = f.db.collection('premium_orders');
    let armed = true;
    const realUpdate = null;
    const col = f.db.collection.bind(f.db);
    f.db.collection = function (name) {
        const c = col(name);
        if (name !== 'premium_orders') return c;
        const doc = c.doc.bind(c);
        c.doc = function (id) {
            const d = doc(id);
            const upd = d.update.bind(d);
            d.update = async function (patch) {
                if (armed && patch && patch.providerSessionId) { armed = false; throw new Error('simulated write failure'); }
                return upd(patch);
            };
            return d;
        };
        return c;
    };
    await assert.rejects(f.buy('monthly'));
    f.db.collection = col;
}
test('M1: a crash after Stripe creates the session does not leave two open sessions', async () => {
    const f = await make();
    await crashAfterCreate(f);
    assert.strictEqual(sessionCreates(f), 1);
    assert.strictEqual(openSessions(f), 1);
    const retry = await f.buy('monthly');
    assert.ok(retry.url);
    assert.strictEqual(openSessions(f), 1, 'retry reuses the orphan session');
    // The failed attempt released its order, so the orphan is expired and one fresh session opens.
    assert.strictEqual(Object.values(f.state.sessions).filter(s => s.status === 'expired').length, 1);
});

// ---------- L3 ----------
test('L3: a lost saved session record reuses the open Stripe session instead of failing', async () => {
    const f = await make();
    const first = await f.buy('monthly');
    for (const [k] of Array.from(f.db.store.entries())) if (k.startsWith('premium_checkout_sessions/') && /_(monthly|yearly|founders)$/.test(k)) f.db.store.delete(k);
    const again = await f.buy('monthly');
    assert.strictEqual(again.orderId, first.orderId);
    assert.strictEqual(again.url, first.url);
    assert.strictEqual(openSessions(f), 1);
});

test('L3: if Stripe session listing fails, checkout fails closed', async () => {
    const f = await make();
    await f.buy('monthly');
    for (const [k] of Array.from(f.db.store.entries())) if (k.startsWith('premium_checkout_sessions/') && /_(monthly|yearly|founders)$/.test(k)) f.db.store.delete(k);
    f.state.fail['GET /v1/checkout/sessions'] = 5;
    await rejects(f.buy('monthly'), 'provider_error');
    assert.strictEqual(sessionCreates(f), 1);
});

// ---------- M2 ----------
test('M2: in-app and public checkout for the same verified email share open sessions', async () => {
    const f = await make();
    const a = await f.buy('monthly');
    const b = await f.pub('monthly');
    assert.strictEqual(b.orderId, a.orderId, 'public checkout reuses the in-app open session');
    assert.strictEqual(openSessions(f), 1);
    const g = await make();
    const p = await g.pub('yearly');
    const i = await g.buy('yearly');
    assert.strictEqual(i.orderId, p.orderId, 'in-app checkout reuses the public open session');
    assert.strictEqual(openSessions(g), 1);
});

test('M2: concurrent in-app and public checkouts for the same email open one session', async () => {
    const f = await make();
    const out = await Promise.all([f.buy('monthly'), f.pub('monthly'), f.buy('monthly')]);
    assert.strictEqual(new Set(out.map(x => x.orderId)).size, 1);
    assert.strictEqual(openSessions(f), 1);
});

// ---------- M3 ----------
function ekOf(f, orderId) { return f.get('premium_orders', orderId).then(o => o.emailKey); }
async function unverifiedThenPublic(f) {
    // in-app buyer with unverified email
    const ctxUnv = { auth: { uid: f.uid, token: { firebase: { sign_in_provider: 'password' }, email: f.uid + '@example.com', email_verified: false } }, app: {} };
    const a = await f.h.createPremiumCheckout({ plan: 'monthly', rail: 'card', acceptTerms: true, autoRenewConsent: true }, ctxUnv);
    const pa = await f.pay(a.orderId);
    assert.strictEqual((await f.h.handleStripeEvent(pa.completion)).outcome, 'granted');
    const b = await f.pub('monthly');
    assert.ok(b.url, 'public checkout opens while the email is unverified');
    const pb = await f.pay(b.orderId);
    await f.h.handleStripeEvent(pb.completion);
    return { pa, pb };
}

test('M3: claim cancels the extra subscription and holds its refund', async () => {
    const f = await make();
    const { pa, pb } = await unverifiedThenPublic(f);
    const ek = await ekOf(f, pb.orderId);
    const held = await f.get('premium_email_entitlements', ek);
    assert.ok(held && held.stripeSubscriptionId === pb.sub, 'public purchase held on the email');
    assert.strictEqual(f.state.subs[pb.sub].status, 'active');
    const out = await f.h.claimPremiumByEmail({}, f.ctx());
    assert.strictEqual(out.claimed, true);
    assert.strictEqual(f.state.subs[pa.sub].status, 'active');
    assert.strictEqual(f.state.subs[pb.sub].status, 'canceled');
    const row = dupRows(f).find(r => r.subscriptionId === pb.sub);
    assert.ok(row, 'duplicate review row');
    assert.strictEqual(row.refund_pending_admin, true);
    assert.strictEqual(refundPosts(f), 0);
});

test('M3: email verification (first status read with a verified email) cancels the extra subscription and holds the refund', async () => {
    const f = await make();
    const { pa, pb } = await unverifiedThenPublic(f);
    await f.h.getPremiumStatus({}, f.ctx());
    assert.strictEqual(f.state.subs[pa.sub].status, 'active');
    assert.strictEqual(f.state.subs[pb.sub].status, 'canceled');
    const row = dupRows(f).find(r => r.subscriptionId === pb.sub);
    assert.ok(row);
    assert.strictEqual(row.refund_pending_admin, true);
    assert.strictEqual(row.source, 'email_verified');
    assert.strictEqual(refundPosts(f), 0);
    // Later public checkout for that email is linked and blocked by the live subscription.
    const again = await f.pub('monthly');
    assert.strictEqual(again.portal, true);
});

// ---------- M4 ----------
test('M4: sweep alerts admins once about duplicate rows pending over an hour, and never refunds', async () => {
    const f = await make();
    await twoPaid(f);
    const before = rows(f, 'admin_notifications').filter(n => /pending for over an hour/.test(n.text)).length;
    await f.h.sweepExpired(50);
    assert.strictEqual(rows(f, 'admin_notifications').filter(n => /pending for over an hour/.test(n.text)).length, before);
    f.clock.now += 61 * 60000;
    const r = await f.h.sweepExpired(50);
    assert.strictEqual(r.stuckDuplicateAlerts, 1);
    await f.h.sweepExpired(50);
    assert.strictEqual(rows(f, 'admin_notifications').filter(n => /pending for over an hour/.test(n.text)).length, before + 1);
    assert.strictEqual(refundPosts(f), 0);
});

// ---------- Q5 ----------
test('Q5: Founders checks the linked email-held entitlement', async () => {
    const f = await make();
    const probe = await f.pub('monthly');
    const ek = await ekOf(f, probe.orderId);
    // The Founders order is opened before the linked email-held Founders record exists
    // (legacy data), so the checkout-time refusal does not apply.
    const a = await f.buy('founders');
    await f.db.collection('premium_email_entitlements').doc(ek).set(Object.assign({}, (await f.get('premium_email_entitlements', ek)) || {}, { founders: true, foundersOrderId: 'legacy_founders' }));
    const p = await f.pay(a.orderId);
    assert.strictEqual((await f.h.handleStripeEvent(p.completion)).outcome, 'review');
    assert.notStrictEqual((await f.get('premium_entitlements', f.uid) || {}).founders, true);
    assert.strictEqual((await f.get('premium_counters', 'founders')).sold || 0, 0);
    assert.strictEqual(refundPosts(f), 0);
});

// ---------- L2 ----------
test('L2: subscription status reads happen outside the Firestore transaction', async () => {
    const f = await make();
    let inTx = 0;
    const orig = f.db.runTransaction.bind(f.db);
    f.db.runTransaction = function (fn) {
        return orig(async function (tx) { inTx++; try { return await fn(tx); } finally { inTx--; } });
    };
    let inside = 0;
    const fetch0 = f.deps.fetch;
    const first = await f.buy('monthly');
    const p1 = await f.pay(first.orderId);
    await f.h.handleStripeEvent(p1.completion);
    const secondId = await f.legacyCopy(first.orderId);
    const p2 = await f.pay(secondId);
    const h = premium.createPremiumHandlers(Object.assign({}, f.deps, { fetch: async (url, init) => {
        if (inTx > 0 && init.method === 'GET' && /\/v1\/subscriptions\//.test(url)) inside++;
        return fetch0(url, init);
    } }));
    assert.strictEqual((await h.handleStripeEvent(p2.completion)).outcome, 'review');
    assert.strictEqual(inside, 0);
    assert.strictEqual(dupRows(f).length, 1);
});

(async () => {
    let passed = 0, failed = 0;
    for (const t of tests) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
