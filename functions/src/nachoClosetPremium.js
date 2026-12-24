'use strict';

// Premium check for buying NEW Nacho closet items (Phil/Rewards, Dec 23 2026).
// Buying needs active PAID Premium: not a trial, not a referral week.
// Follows the local-summary fallback in functions/src/citadelShopFns.js on
// PR #553 (premiumSummaryLocal), without importing #322's code.
// Admin rule, same as the parts shop: a verified token claim admin === true
// counts as paid Premium, unless the admin's own record is a trial or
// referral week.
// Fail closed: before Premium launches (Jan 3, 2027 12:00 AM ET), or if the
// entitlement record cannot be read, buying is refused.

const PREMIUM_LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 12:00 AM ET

function premiumSummaryLocal(ent, nowMs) {
    const e = ent || {};
    const founders = e.founders === true;
    const until = Math.max(Number(e.subscriptionUntilMs) || 0, Number(e.prepaidUntilMs) || 0);
    const covered = e.revoked !== true && e.frozen !== true && (founders || until > nowMs);
    const startsAt = Number(e.startsAtMs) || 0;
    const active = covered && (!startsAt || nowMs >= startsAt);
    const trialUntil = Number(e.trialUntilMs) || 0;
    const referralUntil = Number(e.referralWeekUntilMs) || 0;
    return {
        active: active,
        inTrial: active && trialUntil > nowMs,
        inReferralWeek: e.referralWeek === true || referralUntil > nowMs,
    };
}

// ent: the premium_entitlements/{uid} data, null if missing, or undefined if the read failed.
// Returns null when buying is allowed, otherwise a reason string.
function closetBuyRefusal(ent, nowMs, isAdmin) {
    if (!(nowMs >= PREMIUM_LAUNCH_MS)) return 'not_launched';
    if (ent === undefined) return 'unreadable';
    let s = premiumSummaryLocal(ent, nowMs);
    if (!s.active && isAdmin === true) s = { active: true, inTrial: false, inReferralWeek: false };
    if (!s.active) return 'not_premium';
    if (s.inTrial) return 'trial';
    if (s.inReferralWeek) return 'referral_week';
    return null;
}

const REFUSAL_TEXT = {
    not_launched: 'New closet items can be bought by Premium members from Jan 3, 2027. You can still win them from the Daily Spin.',
    unreadable: 'Premium could not be checked right now. Nothing was charged. Try again later.',
    not_premium: 'Buying new closet items is for Premium members. You can still win them from the Daily Spin.',
    trial: 'Buying new closet items needs paid Premium, not a trial. You can still win them from the Daily Spin.',
    referral_week: 'Buying new closet items needs paid Premium, not a referral week. You can still win them from the Daily Spin.',
};

module.exports = { PREMIUM_LAUNCH_MS, premiumSummaryLocal, closetBuyRefusal, REFUSAL_TEXT };
