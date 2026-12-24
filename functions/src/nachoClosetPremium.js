'use strict';

// Premium check for buying NEW Nacho closet items (Phil/Rewards, Dec 23 2026).
// Buying needs active PAID Premium. The paid check is the shared
// paidPremiumLifetime.isPaidPremium(ent, user, now) (Security review, Dec 23):
// it excludes trials, referral weeks, plans named trial/referral, frozen and
// revoked records, Kids/Classroom/minor accounts. Once #322 merges, that
// function also requires a real paid invoice for card subscriptions.
// Never uses summarize().active or the users.premium mirror.
// Admin rule, same as the parts shop: a verified token claim admin === true
// counts as paid Premium, unless the admin's own record is a trial or
// referral week.
// Fail closed: before Premium launches (Jan 3, 2027 12:00 AM ET), or if the
// entitlement record cannot be read, buying is refused.

const paidPremiumLifetime = require('./paidPremiumLifetime');

const PREMIUM_LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 12:00 AM ET

// ent: the premium_entitlements/{uid} data, null if missing, or undefined if the read failed.
// user: the users/{uid} data (read in the same transaction).
// Returns null when buying is allowed, otherwise a reason string.
function closetBuyRefusal(ent, nowMs, isAdmin, user) {
    if (!(nowMs >= PREMIUM_LAUNCH_MS)) return 'not_launched';
    if (ent === undefined) return 'unreadable';
    if (paidPremiumLifetime.isPaidPremium(ent, user, nowMs)) return null;
    const trial = paidPremiumLifetime.inTrial(ent, nowMs);
    const referral = paidPremiumLifetime.inReferralWeek(ent, nowMs);
    if (isAdmin === true && !trial && !referral) return null;
    if (trial && paidPremiumLifetime.isEntitlementActive(ent, nowMs)) return 'trial';
    if (referral && paidPremiumLifetime.isEntitlementActive(ent, nowMs)) return 'referral_week';
    return 'not_premium';
}

const REFUSAL_TEXT = {
    not_launched: 'New closet items can be bought by Premium members from Jan 3, 2027. You can still win them from the Daily Spin.',
    unreadable: 'Premium could not be checked right now. Nothing was charged. Try again later.',
    not_premium: 'Buying new closet items is for Premium members. You can still win them from the Daily Spin.',
    trial: 'Buying new closet items needs paid Premium, not a trial. You can still win them from the Daily Spin.',
    referral_week: 'Buying new closet items needs paid Premium, not a referral week. You can still win them from the Daily Spin.',
};

module.exports = { PREMIUM_LAUNCH_MS, closetBuyRefusal, REFUSAL_TEXT };
