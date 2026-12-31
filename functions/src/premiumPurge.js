'use strict';
// Premium records kept and masked when an account is deleted. Split out of premium.js
// so deleteAccount.js can use it without loading premium.js (and premiumPerks.js through it).
// Loads only Node's crypto.
const crypto = require('crypto');

const COL = Object.freeze({
    config: 'premium_config',
    orders: 'premium_orders',
    entitlements: 'premium_entitlements',
    emailEntitlements: 'premium_email_entitlements',
    counters: 'premium_counters',
    events: 'premium_events',
    review: 'premium_review',
    rate: 'premium_rate',
    allowance: 'premium_allowance',
    allowanceLedger: 'premium_allowance_ledger',
    // Long-term: one marker per keyed hash of a canonical email ('e_') or a
    // card fingerprint ('c_') that already had a free trial.
    trialMarkers: 'premium_trial_markers',
    adminAudit: 'premium_admin_audit',
    checkoutSessions: 'premium_checkout_sessions',
});

// Financial and audit records. Never deleted by account deletion or any
// cleanup; account deletion only masks the uid and clears email fields.
// The 10-year vault copy must include these (see docs/payments/premium-checkout.md).
const PERMANENT_COLLECTIONS = Object.freeze([
    COL.orders, COL.events, COL.review, COL.allowanceLedger, COL.trialMarkers, COL.adminAudit,
]);

// Stable masked id for a deleted account's financial records. Not reversible
// without the original uid; the same uid always maps to the same mask so an
// accountant can still group one person's records.
function maskDeletedUid(uid) {
    return 'del_' + crypto.createHash('sha256').update('bq-premium-del:' + String(uid)).digest('hex').slice(0, 24);
}

// premium_rate doc id for a Founders' hold cooldown (holdKey is a uid or
// 'email:'+keyed hash, never a plain email).
function foundersCooldownId(holdKey) {
    return 'fcool_' + String(holdKey || '').replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 200);
}

// ---- Account deletion (called from deleteAccount.purgeAccount).
// Financial records stay (orders, events, allowance ledger, review rows,
// admin audit) but the uid is replaced by a stable masked id and every email
// field is cleared. Entitlement, allowance, rate and email-held docs go.
// Writes go straight to Firestore (not the deletion batcher, which refuses
// to write retained collections).
async function purgePremiumForAccount(db, uid, nowMs) {
    const masked = maskDeletedUid(uid);
    const t = nowMs || Date.now();
    const out = { masked: masked, orders: 0, ledger: 0, review: 0, deleted: 0, activeSubscription: false };
    const entRef = db.collection(COL.entitlements).doc(uid);
    const entSnap = await entRef.get();
    const ent = entSnap.exists ? entSnap.data() : null;
    // Email-held purchases this account claimed: their email keys.
    const claimed = await db.collection(COL.emailEntitlements).where('claimedByUid', '==', uid).get();
    const keys = claimed.docs.map(function (d) { return d.id; });
    const orderDocs = (await db.collection(COL.orders).where('uid', '==', uid).get()).docs;
    for (const k of keys) {
        (await db.collection(COL.orders).where('emailKey', '==', k).get()).docs.forEach(function (d) { orderDocs.push(d); });
    }
    const seen = new Set();
    const checkoutOrderEmails = new Set(orderDocs.map(function (d) { return d.data().emailKey; }).filter(Boolean));
    for (const d of orderDocs) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const o = d.data();
        await d.ref.update({ uid: o.uid ? masked : null, uidMasked: true, email: null, emailKey: null, trialEmailKey: null, emailHeldSinceMs: null, emailClearedAtMs: t, emailClearedReason: 'account_deleted' });
        out.orders++;
    }
    const ledger = await db.collection(COL.allowanceLedger).where('uid', '==', uid).get();
    for (const d of ledger.docs) {
        const row = Object.assign({}, d.data(), { uid: masked, uidMasked: true });
        await db.collection(COL.allowanceLedger).doc(masked + '_' + (row.month || d.id)).set(row);
        await d.ref.delete();
        out.ledger++;
    }
    const reviews = await db.collection(COL.review).where('uid', '==', uid).get();
    for (const d of reviews.docs) { await d.ref.update({ uid: masked, uidMasked: true }); out.review++; }
    const audits = await db.collection(COL.adminAudit).where('targetUid', '==', uid).get();
    for (const d of audits.docs) { await d.ref.update({ targetUid: masked, uidMasked: true }); }
    // A renewing card subscription must be cancelled in Stripe by a human.
    if (ent && ent.autoRenew === true && ent.stripeSubscriptionId) {
        out.activeSubscription = true;
        await db.collection(COL.review).doc('del_' + masked).set({
            reason: 'deleted_account_active_subscription', uid: masked, uidMasked: true,
            subscriptionId: ent.stripeSubscriptionId, customerId: ent.stripeCustomerId || null,
            createdAtMs: t, resolved: false,
        });
    }
    // Founders' holds and hold cooldowns keyed by this account: the uid, and
    // 'email:<key>' for email purchases it claimed.
    const holdKeys = [uid].concat(keys.map(function (k) { return 'email:' + k; }));
    const cRef = db.collection(COL.counters).doc('founders');
    const c = await cRef.get();
    if (c.exists) {
        const holds = Object.assign({}, c.data().holds || {});
        let changed = false;
        Object.keys(holds).forEach(function (id) { if (holds[id] && holdKeys.indexOf(holds[id].uid) !== -1) { holds[id] = Object.assign({}, holds[id], { uid: masked }); changed = true; } });
        if (changed) await cRef.update({ holds: holds });
    }
    // Cooldown rows that point at this account's orders (the per-network one
    // stays, it is keyed by a keyed network hash, but loses the order link).
    for (const id of seen) {
        const rows = await db.collection(COL.rate).where('orderId', '==', id).get();
        for (const d of rows.docs) { await d.ref.update({ orderId: null }); out.cooldownsUnlinked = (out.cooldownsUnlinked || 0) + 1; }
    }
    const drop = [entRef, db.collection(COL.allowance).doc(uid), db.collection(COL.rate).doc(uid)]
        .concat(holdKeys.map(function (k) { return db.collection(COL.rate).doc(foundersCooldownId(k)); }))
        .concat(claimed.docs.map(function (d) { return d.ref; }));
    // Temporary checkout state: customers, open sessions and email links.
    const accountHash = function (kind, value) {
        return (kind === 'uid' ? 'u_' : 'e_') + crypto.createHash('sha256').update(JSON.stringify([kind, String(value)])).digest('hex').slice(0, 40);
    };
    const checkoutLinks = await db.collection(COL.checkoutSessions).where('uid', '==', uid).get();
    const checkoutOwners = [accountHash('uid', uid)];
    drop.push(db.collection(COL.checkoutSessions).doc('dupcheck_' + accountHash('uid', uid)));
    const checkoutEmails = new Set(keys.concat(Array.from(checkoutOrderEmails)));
    checkoutLinks.docs.forEach(function (d) {
        drop.push(d.ref);
        if (d.id && d.id.indexOf('link_') === 0) checkoutEmails.add(d.id.slice(5));
    });
    checkoutEmails.forEach(function (k) {
        checkoutOwners.push(accountHash('email', k));
        drop.push(db.collection(COL.checkoutSessions).doc('grant_' + k));
        drop.push(db.collection(COL.checkoutSessions).doc('link_' + k));
        drop.push(db.collection(COL.checkoutSessions).doc('lease_' + k));
    });
    checkoutOwners.forEach(function (owner) {
        drop.push(db.collection(COL.checkoutSessions).doc(owner));
        ['monthly', 'yearly', 'founders'].forEach(function (plan) {
            drop.push(db.collection(COL.checkoutSessions).doc(owner + '_' + plan));
        });
    });

    for (const r of drop) {
        const s = await r.get();
        if (s.exists) { await r.delete(); out.deleted++; }
    }
    return out;
}

module.exports = { COL, PERMANENT_COLLECTIONS, maskDeletedUid, foundersCooldownId, purgePremiumForAccount };
