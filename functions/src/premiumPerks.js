'use strict';

// Admin Premium perk access (Phil, Dec 3, 2026: "all admin accounts should
// always have full access to all app features, including premium, we should
// see all ads too at all times though just to stay in the loop on what is
// being shown").
//
// One helper for every Premium perk gate: getPremiumStatus, the Embers and
// Citadel checks here, and later perk branches (streak freezes, flair and
// badges, private PvP rooms, Epoch Passes, TCTV ch22).
//
//   hasPremiumPerkAccess({ ent, nowMs, auth, perk })
//     perk: a perk name (see PERKS). Missing perk = general Premium access.
//     Admin = the Firebase custom claim context.auth.token.admin === true.
//     Never a uid, email, or user-doc field.
//
// Two perks never come from the admin claim:
//   - 'noAds': admins always see ads. No Ads needs paid Premium and a
//     non-admin account.
//   - 'satsClaims': sats claims stay paid Premium only. The admin claim
//     adds nothing. Payout code must keep reading the paid entitlement
//     (premium_entitlements) and must never call this helper for admins.
//
// Paid state is exactly premium.js isPremiumActive (summarize().active).
// This module never writes entitlements or the users/{uid}.premium mirror.

const premium = require('./premium');

const PERKS = Object.freeze({
    NO_ADS: 'noAds',
    SATS_CLAIMS: 'satsClaims',
    EMBERS: 'embers',
    CITADEL: 'citadel',
    STREAK_FREEZE: 'streakFreeze',
    FLAIR: 'flair',
    BADGES: 'badges',
    PVP_ROOMS: 'pvpRooms',
    EPOCH_PASS: 'epochPass',
    TCTV_CH22: 'tctvCh22',
});

// Perks the admin claim never grants.
const ADMIN_EXCLUDED_PERKS = Object.freeze([PERKS.NO_ADS, PERKS.SATS_CLAIMS]);

function normPerk(perk) {
    return String(perk || '').replace(/[_\s-]/g, '').toLowerCase();
}
const EXCLUDED_NORM = ADMIN_EXCLUDED_PERKS.map(normPerk).concat(['sats']); // 'sats' = alias of satsClaims
const NO_ADS_NORM = normPerk(PERKS.NO_ADS);

// Accepts a callable context ({ auth }), an auth object ({ uid, token }),
// or a decoded token ({ admin }). Only admin === true counts.
function isAdminClaim(authOrContext) {
    const a = authOrContext;
    if (!a || typeof a !== 'object') return false;
    if (a.auth && typeof a.auth === 'object') return !!(a.auth.token && a.auth.token.admin === true);
    if (a.token && typeof a.token === 'object') return a.token.admin === true;
    return a.admin === true;
}

function isPaidPremiumActive(ent, nowMs) {
    return premium.isPremiumActive(ent || null, nowMs) === true;
}

// True when the admin claim grants this perk (admin and perk not excluded).
function adminGrantsPerk(authOrContext, perk) {
    if (!isAdminClaim(authOrContext)) return false;
    return EXCLUDED_NORM.indexOf(normPerk(perk)) === -1;
}

// input: { ent, nowMs, auth, perk }. auth may be a context, auth or token.
function hasPremiumPerkAccess(input) {
    const i = input || {};
    const paid = isPaidPremiumActive(i.ent, i.nowMs);
    const admin = isAdminClaim(i.auth);
    const p = normPerk(i.perk);
    if (p === NO_ADS_NORM) return paid && !admin;
    if (EXCLUDED_NORM.indexOf(p) !== -1) return paid; // satsClaims: paid only
    return paid || admin;
}

// Where the access comes from: 'paid', 'admin' or null.
function premiumPerkSource(input) {
    const i = input || {};
    if (!hasPremiumPerkAccess(i)) return null;
    if (isPaidPremiumActive(i.ent, i.nowMs)) return 'paid';
    return 'admin';
}

module.exports = {
    PERKS,
    ADMIN_EXCLUDED_PERKS,
    isAdminClaim,
    isPaidPremiumActive,
    adminGrantsPerk,
    hasPremiumPerkAccess,
    premiumPerkSource,
};
