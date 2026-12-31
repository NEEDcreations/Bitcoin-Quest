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
    // NEW-H1: an unauthenticated public caller is refused instead of receiving the in-app session.
    const b = await f.pub('monthly');
    assert.strictEqual(b.url, null, 'public checkout does not receive the in-app open session');
    assert.deepStrictEqual(b, { signInRequired: true, url: null, message: 'Sign in to Bitcoin Quest to continue with this email.' });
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
    assert.strictEqual(again.signInRequired, true);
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


// ---------- Re-review of 2a5c4af78 ----------
function snapshot(f) { return JSON.stringify(Array.from(f.db.store.entries()).sort()); }
function expires(f) { return f.calls.filter(c => c.method === 'POST' && /\/expire$/.test(c.path)).length; }
async function foundersHeld(f) { const c = (await f.get('premium_counters', 'founders')) || {}; return Object.values(c.holds || {}).filter(h => h && Number(h.expMs || h.expiresAtMs || 0) > f.clock.now).length; }

test('NEW-H1a: an unauthenticated visitor never receives a signed-in user\'s open in-app checkout URL', async () => {
    const f = await make();
    const a = await f.buy('monthly');
    const res = await f.publicHttp('monthly');
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.url, null, 'no URL handed to the public visitor');
    assert.strictEqual(res.body.signInRequired, true);
    assert.ok(!JSON.stringify(res.body).includes(a.url));
    assert.strictEqual(f.state.sessions[(await f.get('premium_orders', a.orderId)).providerSessionId].status, 'open');
    assert.strictEqual((await f.get('premium_orders', a.orderId)).status, 'pending');
});

test('NEW-H1b: an unauthenticated visitor asking for monthly never expires the signed-in user\'s yearly session', async () => {
    const f = await make();
    const a = await f.buy('yearly');
    const sid = (await f.get('premium_orders', a.orderId)).providerSessionId;
    const before = expires(f);
    const res = await f.publicHttp('monthly');
    assert.strictEqual(res.body.url, null);
    assert.strictEqual(expires(f), before, 'no session expired');
    assert.strictEqual(f.state.sessions[sid].status, 'open');
    assert.strictEqual((await f.get('premium_orders', a.orderId)).status, 'pending');
});

test('NEW-H1c: a public monthly checkout never closes a signed-in user\'s Founders session or drops its seat hold', async () => {
    const f = await make();
    const a = await f.buy('founders');
    const sid = (await f.get('premium_orders', a.orderId)).providerSessionId;
    const held = await foundersHeld(f);
    assert.strictEqual(held, 1);
    const res = await f.publicHttp('monthly');
    assert.strictEqual(res.body.url, null);
    assert.strictEqual(f.state.sessions[sid].status, 'open');
    assert.strictEqual((await f.get('premium_orders', a.orderId)).status, 'pending');
    assert.strictEqual(await foundersHeld(f), 1);
});

test('NEW-H1c: a signed-in monthly checkout leaves the same user\'s open Founders session and hold alone', async () => {
    const f = await make();
    const a = await f.buy('founders');
    const sid = (await f.get('premium_orders', a.orderId)).providerSessionId;
    const m = await f.buy('monthly');
    assert.ok(m.url);
    assert.notStrictEqual(m.orderId, a.orderId);
    assert.strictEqual(f.state.sessions[sid].status, 'open');
    assert.strictEqual((await f.get('premium_orders', a.orderId)).status, 'pending');
    assert.strictEqual(await foundersHeld(f), 1);
});

test('NEW-H1: the visitor\'s own public session is still reused', async () => {
    const f = await make();
    const a = await f.pub('monthly');
    const b = await f.pub('monthly');
    assert.strictEqual(b.orderId, a.orderId);
    assert.strictEqual(openSessions(f), 1);
});

async function h2(kind) {
    const f = await make();
    const first = await f.buy('monthly');
    const p1 = await f.pay(first.orderId);
    assert.strictEqual((await f.h.handleStripeEvent(p1.completion)).outcome, 'granted');
    const secondId = await f.legacyCopy(first.orderId);
    const p2 = await f.pay(secondId);
    const ev = kind === 'invoice' ? p2.invoiceEvent : p2.completion;
    const before = snapshot(f);
    f.state.fail['GET /v1/subscriptions/'] = 5;
    const out = await f.h.handleStripeEvent(ev);
    assert.strictEqual(out.status, 500, JSON.stringify(out));
    assert.strictEqual(out.outcome, 'duplicate_check_failed');
    assert.strictEqual(snapshot(f), before, 'nothing written before the 500');
    assert.strictEqual(f.state.subs[p2.sub].status, 'active');
    f.state.fail['GET /v1/subscriptions/'] = 0;
    const retry = await f.h.handleStripeEvent(ev);
    assert.strictEqual(retry.status, 200, JSON.stringify(retry));
    assert.strictEqual(f.state.subs[p2.sub].status, 'canceled');
    assert.strictEqual(f.state.subs[p1.sub].status, 'active');
    assert.strictEqual(dupRows(f).length, 1);
    assert.strictEqual(dupRows(f)[0].refund_pending_admin, true);
    assert.strictEqual(refundPosts(f), 0);
    const again = await f.h.handleStripeEvent(ev);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(dupRows(f).length, 1, 'retry stays idempotent');
}
test('NEW-H2: checkout.session.completed answers 500 when Stripe is unreachable during the duplicate check, and the retry is idempotent', () => h2('completion'));
test('NEW-H2: invoice.paid answers 500 when Stripe is unreachable during the duplicate check, and the retry is idempotent', () => h2('invoice'));

test('NEW-M1: a decline racing an approve cannot both succeed', async () => {
    const f = await make();
    await twoPaid(f);
    const rid = dupId(f);
    const fetch0 = f.deps.fetch;
    let release;
    const gate = new Promise(r => { release = r; });
    let reached;
    const atRefund = new Promise(r => { reached = r; });
    const h = premium.createPremiumHandlers(Object.assign({}, f.deps, { fetch: async (url, init) => {
        if (init.method === 'POST' && url.endsWith('/v1/refunds')) { reached(); await gate; }
        return fetch0(url, init);
    } }));
    const approve = h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'dup', action: 'approve' }, adminCtx());
    await atRefund;
    let declineErr = null, declineOut = null;
    try { declineOut = await h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'no', action: 'decline' }, adminCtx()); }
    catch (e) { declineErr = e; }
    release();
    const approved = await approve;
    const row = await f.get('premium_review', rid);
    assert.ok(!(row.refunded === true && row.refundDeclined === true), 'row cannot be both refunded and declined');
    assert.ok(declineErr || (declineOut && declineOut.already), 'decline did not win while approve held the lock: ' + JSON.stringify(declineOut));
    assert.strictEqual(approved.ok, true);
    assert.strictEqual(row.refunded, true);
    assert.notStrictEqual(row.refundDeclined, true);
    assert.strictEqual(refundPosts(f), 1);
});

test('NEW-M1: approve after a decline does not refund', async () => {
    const f = await make();
    await twoPaid(f);
    const rid = dupId(f);
    await f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'no', action: 'decline' }, adminCtx());
    const out = await f.h.adminApproveDuplicateRefund({ reviewId: rid, reason: 'dup', action: 'approve' }, adminCtx());
    assert.strictEqual(out.already, true);
    assert.strictEqual(out.declined, true);
    assert.strictEqual(refundPosts(f), 0);
    const row = await f.get('premium_review', rid);
    assert.notStrictEqual(row.refunded, true);
});

test('NEW-L1: finished duplicate rows do not starve the stuck-refund sweep', async () => {
    const f = await make();
    for (let i = 0; i < 200; i++) {
        await f.db.collection('premium_review').doc('done_' + String(i).padStart(3, '0')).set({ reason: 'duplicate_subscription', done: true, createdAtMs: f.clock.now - 5 * 3600000 });
    }
    await twoPaid(f);
    f.clock.now += 61 * 60000;
    const r = await f.h.sweepExpired(50);
    assert.strictEqual(r.stuckDuplicateAlerts, 1);
});

test('NEW-L2: when an email moves to another account, its email-to-account link is updated', async () => {
    const f = await make();
    const probe = await f.pub('monthly');
    const ek = await ekOf(f, probe.orderId);
    await f.db.collection('premium_checkout_sessions').doc('link_' + ek).set({ account: 'u_someoneelse', uid: 'buyer2', updatedAtMs: 1 });
    await f.h.getPremiumStatus({}, f.ctx());
    const link = await f.get('premium_checkout_sessions', 'link_' + ek);
    assert.strictEqual(link.uid, f.uid);
    assert.notStrictEqual(link.account, 'u_someoneelse');
});

test('R3-L2: open checkout and existing subscriber get the same public sign-in response', async () => {
    const expected = { ok: true, signInRequired: true, url: null, message: 'Sign in to Bitcoin Quest to continue with this email.' };
    const open = await make();
    await open.buy('monthly');
    const sub = await make();
    const first = await sub.buy('monthly');
    const paid = await sub.pay(first.orderId);
    assert.strictEqual((await sub.h.handleStripeEvent(paid.completion)).outcome, 'granted');
    for (const plan of ['monthly', 'yearly']) {
        const a = await open.publicHttp(plan);
        const b = await sub.publicHttp(plan);
        assert.strictEqual(a.code, 200);
        assert.strictEqual(b.code, 200);
        assert.deepStrictEqual(a.body, expected);
        assert.deepStrictEqual(b.body, expected);
        assert.strictEqual(JSON.stringify(a.body), JSON.stringify(b.body));
    }
    assert.strictEqual(openSessions(open), 1);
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
