'use strict';

// Shared Premium check for Premium-only perks (private PvP rooms, the Epoch
// Pass Premium track). Server only.
//
// - Admins count as Premium through the admin custom claim (token.admin).
// - Everyone else needs an active entitlement (premium.summarize: covered,
//   started, not revoked or frozen). Trials count as Premium for perks.
// - Embers grants use premium.embersGrantAllowed instead (no Embers in
//   trials, referral weeks or after a card subscription is canceled).
// - Guests (anonymous Auth) are never Premium.

const premium = require('./premium');

function isAnonymous(auth) {
    return !!(auth && auth.token && auth.token.firebase && auth.token.firebase.sign_in_provider === 'anonymous');
}

function isAdminAuth(auth) {
    return !!(auth && auth.token && auth.token.admin === true);
}

function entitlementRef(db, uid) {
    return db.collection(premium.COL.entitlements).doc(uid);
}

// Pure: decide from an already-read entitlement.
function premiumFromEntitlement(auth, ent, nowMs) {
    if (!auth || !auth.uid || isAnonymous(auth)) return { premium: false, admin: false, reason: 'guest' };
    if (isAdminAuth(auth)) return { premium: true, admin: true, reason: 'admin' };
    const active = premium.isPremiumActive(ent || null, nowMs);
    return { premium: active, admin: false, reason: active ? 'active' : 'not_premium' };
}

// Pure: may this account receive Embers right now?
function embersFromEntitlement(auth, ent, nowMs, perksStartAtMs) {
    if (!auth || !auth.uid || isAnonymous(auth)) return false;
    if (isAdminAuth(auth)) return true;
    return premium.embersGrantAllowed(ent || null, nowMs, perksStartAtMs);
}

async function readPremium(db, auth, nowMs, tx) {
    if (!auth || !auth.uid) return { premium: false, admin: false, reason: 'guest', ent: null };
    const ref = entitlementRef(db, auth.uid);
    const snap = tx ? await tx.get(ref) : await ref.get();
    const ent = snap && snap.exists ? (snap.data() || {}) : null;
    return Object.assign(premiumFromEntitlement(auth, ent, nowMs), { ent: ent });
}

module.exports = {
    isAnonymous: isAnonymous,
    isAdminAuth: isAdminAuth,
    entitlementRef: entitlementRef,
    premiumFromEntitlement: premiumFromEntitlement,
    embersFromEntitlement: embersFromEntitlement,
    readPremium: readPremium,
};
