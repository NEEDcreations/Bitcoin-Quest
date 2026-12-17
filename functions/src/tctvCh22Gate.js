'use strict';

// Timechain TV channel 22 "BQ Originals" is Premium only (Phil, Dec 3, 2026;
// ships with Premium on Jan 3, 2027). Server gate for tctvWatchHeartbeat.
//
// While the caller's fresh presence is on bq-originals, watch credit needs:
//   1. server-side Premium: the premium_entitlements/{uid} doc is active
//      (premium.isPremiumActive, the same check behind premium.active), or the
//      Firebase admin custom claim; and
//   2. a Bitcoin Quest Original id (tctvOriginals.isOriginal). A YouTube id,
//      including the public Shorts used as stand-ins on ch22 today, never
//      earns credit on this channel.
// Kids, family and classroom accounts get no access (default: the repo has no
// content rule that grants them Premium channels; open question for Phil).
// The client lock is never trusted: videoId and station come from the caller,
// but entitlement is read on the server.

const premium = require('./premium');
const originals = require('./tctvOriginals');
const kidsAccount = require('../kids-account');

const CH22_STATION = 'bq-originals';

const RESTRICTED_BOOL_FLAGS = ['classroom', 'isClassroom', 'classroomMode', 'family', 'isFamily'];
const RESTRICTED_LABELS = ['classroom', 'student', 'school', 'family', 'family-classroom'];

function isCh22Station(station) {
    return station === CH22_STATION;
}

// TODO(admin-perks): switch to the shared admin-as-Premium helper from
// feat/premium-admin-perks-1217 (functions/src/premiumPerks.js,
// hasPremiumPerkAccess({ ent, nowMs, auth, perk: 'tctvCh22' })) once it lands
// on feat/premium-checkout. Until then the admin claim is checked here.
function isAdminClaim(auth) {
    return !!(auth && auth.token && auth.token.admin === true);
}

function isRestrictedAccount(user) {
    if (!user || typeof user !== 'object') return false;
    if (kidsAccount.isKidsAccount(user)) return true;
    for (const f of RESTRICTED_BOOL_FLAGS) if (user[f] === true) return true;
    const label = kidsAccount.accountLabel(user);
    if (RESTRICTED_LABELS.indexOf(label) !== -1) return true;
    const p = user.premium;
    if (p && typeof p === 'object') {
        if (p.family === true) return true;
        const plan = String(p.plan || p.planId || p.planType || '').toLowerCase();
        if (plan.indexOf('family') === 0 || plan.indexOf('classroom') === 0) return true;
    }
    return false;
}

// input: { station, videoId, entitlement, user, auth, nowMs }
// Returns { onCh22, allowed, premiumOk, originalOk, restricted, reason }.
function ch22CreditCheck(input) {
    const i = input || {};
    if (!isCh22Station(i.station)) {
        return { onCh22: false, allowed: true, reason: '' };
    }
    const restricted = isRestrictedAccount(i.user);
    const paid = premium.isPremiumActive(i.entitlement || null, i.nowMs) === true;
    const premiumOk = !restricted && (paid || isAdminClaim(i.auth));
    const originalOk = originals.isOriginal(i.videoId);
    let reason = '';
    if (restricted) reason = 'ch22-restricted-account';
    else if (!premiumOk) reason = 'ch22-premium-required';
    else if (!originalOk) reason = 'ch22-not-original';
    return {
        onCh22: true,
        allowed: premiumOk && originalOk,
        premiumOk: premiumOk,
        originalOk: originalOk,
        restricted: restricted,
        reason: reason,
    };
}

module.exports = {
    CH22_STATION,
    isCh22Station,
    isAdminClaim,
    isRestrictedAccount,
    ch22CreditCheck,
};
