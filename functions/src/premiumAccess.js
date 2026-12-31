'use strict';

// Shared Premium check for Premium-only perks (private PvP rooms, the Epoch
// Pass Premium track). Server only.
//
// Admins get perks through #506's shared helper
// premiumPerks.hasPremiumPerkAccess (admin custom claim = active Premium for
// every perk except No Ads and sats claims). Until #506 is merged into
// feat/premium-checkout that file may be absent, so an identical fallback
// (same rules, same admin-claim source: the verified token only) is used.
// - Guests (anonymous Auth) are never Premium.
// - Embers: admins claim "like paid Premium" (Phil, Dec 17, 8:40 AM). An admin
//   with no Premium record is judged as a plain paid member; an admin with a
//   record follows that record's paid Embers rules exactly.

const premium = require('./premium');

let shared = null;
try { shared = require('./premiumPerks'); } catch (e) {
    if (!e || e.code !== 'MODULE_NOT_FOUND' || String(e.message).indexOf('premiumPerks') === -1) throw e;
}

const ADMIN_EXCLUDED = ['noads', 'satsclaims', 'sats'];

function normPerk(perk) {
    return String(perk || '').replace(/[_\s-]/g, '').toLowerCase();
}

function isAnonymous(auth) {
    return !!(auth && auth.token && auth.token.firebase && auth.token.firebase.sign_in_provider === 'anonymous');
}

function isAdminAuth(auth) {
    if (shared) return shared.isAdminClaim(auth);
    return !!(auth && auth.token && typeof auth.token === 'object' && auth.token.admin === true);
}

function entitlementRef(db, uid) {
    return db.collection(premium.COL.entitlements).doc(uid);
}

function perkAccess(auth, ent, nowMs, perk) {
    // Phil, Dec 30 (option A): private PvP rooms and Epoch Pass Premium
    // rewards are paid Premium only, not free trials or referral weeks, the
    // same rule as streak freezes, flair and badges. Reuses that check
    // (premiumStreakFlair.perkStatus: paid Premium, not trial or referral week,
    // or admin). perksStartAtMs 1 = ignore the Jan 3 date here; the rooms and
    // Epoch Pass handlers keep their own start checks.
    const pn = normPerk(perk);
    if (pn === 'pvprooms' || pn === 'epochpass') {
        return require('./premiumStreakFlair').perkStatus(ent || null, (auth && auth.token) || null, nowMs, 1).eligible === true;
    }
    if (shared) return shared.hasPremiumPerkAccess({ ent: ent || null, nowMs: nowMs, auth: auth, perk: perk }) === true;
    const paid = premium.isPremiumActive(ent || null, nowMs) === true;
    const admin = isAdminAuth(auth);
    const p = normPerk(perk);
    if (p === 'noads') return paid && !admin;
    if (ADMIN_EXCLUDED.indexOf(p) !== -1) return paid;
    return paid || admin;
}

function perkSource(auth, ent, nowMs, perk) {
    if (!perkAccess(auth, ent, nowMs, perk)) return null;
    return premium.isPremiumActive(ent || null, nowMs) === true ? 'paid' : 'admin';
}

// Pure: decide from an already-read entitlement. perk defaults to general Premium access.
function premiumFromEntitlement(auth, ent, nowMs, perk) {
    if (!auth || !auth.uid || isAnonymous(auth)) return { premium: false, admin: false, reason: 'guest' };
    const ok = perkAccess(auth, ent, nowMs, perk);
    const src = ok ? perkSource(auth, ent, nowMs, perk) : null;
    return { premium: ok, admin: src === 'admin', reason: ok ? (src === 'admin' ? 'admin' : 'active') : 'not_premium' };
}

// Pure: may this account receive Embers right now?
function embersFromEntitlement(auth, ent, nowMs, perksStartAtMs) {
    if (!auth || !auth.uid || isAnonymous(auth)) return false;
    let e = ent && typeof ent === 'object' ? ent : null;
    if (!e && isAdminAuth(auth)) e = { founders: true };
    return premium.embersGrantAllowed(e, nowMs, perksStartAtMs) === true;
}

async function readPremium(db, auth, nowMs, tx, perk) {
    if (!auth || !auth.uid) return { premium: false, admin: false, reason: 'guest', ent: null };
    const ref = entitlementRef(db, auth.uid);
    const snap = tx ? await tx.get(ref) : await ref.get();
    const ent = snap && snap.exists ? (snap.data() || {}) : null;
    return Object.assign(premiumFromEntitlement(auth, ent, nowMs, perk), { ent: ent });
}

module.exports = {
    isAnonymous: isAnonymous,
    isAdminAuth: isAdminAuth,
    entitlementRef: entitlementRef,
    premiumFromEntitlement: premiumFromEntitlement,
    embersFromEntitlement: embersFromEntitlement,
    readPremium: readPremium,
    usesSharedHelper: function () { return !!shared; },
};
