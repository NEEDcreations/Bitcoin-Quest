'use strict';

// Paid-Premium unlimited lifetime sats (Phil, Option A, Dec 20, 2026).
//
// Paid Premium users have no 15,000 lifetime faucet cap. Everyone else keeps it.
//
// Paid Premium here matches the Premium perk rules on the Premium branches
// (functions/src/premium.js summarize()/inReferralWeek(), premiumPerks.js
// satsClaims = paid only, premiumStreakFlair.js perkStatus with
// TRIAL_AND_REFERRAL_WEEK_ELIGIBLE = false):
//   - premium_entitlements/{uid} is active:
//       founders === true, or max(subscriptionUntilMs, prepaidUntilMs) > now,
//       and revoked !== true and frozen !== true,
//       and (no startsAtMs, or now >= startsAtMs)
//   - not in a free trial (trialUntilMs > now)
//   - not in a referral week (referralWeek === true or referralWeekUntilMs > now)
//   - not a Kids / Classroom / minor / Family-seat account
//   - the admin claim adds nothing (sats perks stay paid only)
//
// Fail closed: a missing, malformed or unreadable entitlement keeps the
// 15,000 cap. On gh-pages nothing writes premium_entitlements yet (Premium
// checkout, PR #322, is not merged), so until it ships nobody is unlimited.
//
// Only the lifetime cap changes. Per-claim, 24h daily, global daily,
// sitewide and 100k/month caps are untouched, and Faucet King (sats_maxed)
// is still awarded at 15,000 lifetime sats by badgeRules.

const kidsAccount = require('../kids-account');

const ENTITLEMENT_COLLECTION = 'premium_entitlements';
const LIFETIME_CAP_SATS = 15000;

const CLASSROOM_FLAGS = ['classroom', 'isClassroom', 'classroomMode', 'familySeat', 'classroomSeat', 'minorSeat'];
const CLASSROOM_LABELS = ['classroom', 'student', 'school', 'family-classroom', 'family-child'];

function isEntitlementActive(ent, nowMs) {
    if (!ent || typeof ent !== 'object') return false;
    const now = Number(nowMs);
    if (!isFinite(now)) return false;
    const founders = ent.founders === true;
    const sub = Number(ent.subscriptionUntilMs) || 0;
    const pre = Number(ent.prepaidUntilMs) || 0;
    const expiresAtMs = founders ? null : (Math.max(sub, pre) || null);
    const covered = ent.revoked !== true && ent.frozen !== true &&
        (founders || (expiresAtMs != null && expiresAtMs > now));
    const startsAtMs = Number(ent.startsAtMs) || null;
    const started = !startsAtMs || now >= startsAtMs;
    return covered && started;
}

function inTrial(ent, nowMs) {
    if (ent && ent.inTrial === true) return true;
    const until = Number(ent && ent.trialUntilMs) || 0;
    return until > 0 && Number(nowMs) < until;
}

// Mirror of the client check in utils.js isPaidPremiumUnlimitedSats(): a plan
// name that says trial or referral is never paid Premium, even when only the
// plan name marks it (defense in depth).
const PLAN_FIELDS = ['plan', 'subscriptionPlan', 'prepaidPlan'];
function planLooksTrialOrReferral(plan) {
    const p = String(plan || '').toLowerCase();
    return p.indexOf('trial') !== -1 || p.indexOf('referral') !== -1;
}
function hasTrialOrReferralPlan(ent, user) {
    const e = (ent && typeof ent === 'object') ? ent : {};
    const u = (user && typeof user === 'object') ? user : {};
    const mirror = (u.premium && typeof u.premium === 'object') ? u.premium : {};
    for (let i = 0; i < PLAN_FIELDS.length; i++) {
        if (planLooksTrialOrReferral(e[PLAN_FIELDS[i]])) return true;
        if (planLooksTrialOrReferral(mirror[PLAN_FIELDS[i]])) return true;
    }
    if (planLooksTrialOrReferral(mirror.planId) || planLooksTrialOrReferral(mirror.planType)) return true;
    return false;
}

function inReferralWeek(ent, nowMs) {
    const e = ent || {};
    if (e.referralWeek === true) return true;
    const until = Number(e.referralWeekUntilMs) || 0;
    return until > 0 && Number(nowMs) < until;
}

function planLooksMinorOrClassroom(plan) {
    const p = String(plan || '').toLowerCase();
    return p.indexOf('classroom') !== -1 || p.indexOf('family') === 0;
}

function isMinorOrClassroom(user, ent) {
    const u = user || {};
    if (kidsAccount.isKidsAccount(u)) return true;
    if (u.ageUnder18 === true) return true;
    for (let i = 0; i < CLASSROOM_FLAGS.length; i++) {
        if (u[CLASSROOM_FLAGS[i]] === true) return true;
    }
    const label = String(u.accountType || u.planType || u.plan || u.role || u.mode || '').toLowerCase();
    if (CLASSROOM_LABELS.indexOf(label) !== -1) return true;
    const mirror = (u.premium && typeof u.premium === 'object') ? u.premium : {};
    if (planLooksMinorOrClassroom(mirror.plan) || mirror.family === true) return true;
    const e = ent || {};
    if (planLooksMinorOrClassroom(e.subscriptionPlan) || planLooksMinorOrClassroom(e.prepaidPlan) || planLooksMinorOrClassroom(e.plan)) return true;
    if (e.familySeat === true || e.classroomSeat === true || e.minorSeat === true) return true;
    return false;
}

// Red Team #322 F-1: a card subscription counts as paid only once a card
// invoice with amount_paid > 0 was recorded (firstPaidInvoiceAtMs). Founders
// and prepaid (bitcoin) time need no card proof. Display mirror uses the same rule.
function cardPaidProven(ent) {
    const e = ent || {};
    if (e.founders === true) return true;
    if (Number(e.firstPaidInvoiceAtMs) > 0) return true;
    const sub = Number(e.subscriptionUntilMs) || 0;
    const pre = Number(e.prepaidUntilMs) || 0;
    // No card subscription time at all, or prepaid time covers at least as long.
    return sub <= 0 || pre >= sub;
}

// True only for paid Premium. Never throws.
function isPaidPremium(ent, user, nowMs) {
    try {
        const now = Number(nowMs) || Date.now();
        if (!isEntitlementActive(ent, now)) return false;
        if (inTrial(ent, now)) return false;
        if (inReferralWeek(ent, now)) return false;
        if (hasTrialOrReferralPlan(ent, user)) return false;
        if (isMinorOrClassroom(user, ent)) return false;
        if (!cardPaidProven(ent)) return false;
        return true;
    } catch (e) {
        return false;
    }
}

// Reads premium_entitlements/{uid} inside the claim transaction (before any
// write). Any read error keeps the 15,000 cap.
async function unlimitedLifetimeInTx(t, db, uid, user, nowMs) {
    try {
        const id = String(uid || '');
        if (!id || id.indexOf('/') !== -1) return false;
        const snap = await t.get(db.collection(ENTITLEMENT_COLLECTION).doc(id));
        const ent = snap && snap.exists ? snap.data() : null;
        return isPaidPremium(ent, user, nowMs);
    } catch (e) {
        console.warn('[FAUCET] paid Premium lifetime check failed; keeping 15,000 cap:', e && e.message);
        return false;
    }
}

module.exports = {
    ENTITLEMENT_COLLECTION,
    LIFETIME_CAP_SATS,
    isEntitlementActive,
    inTrial,
    inReferralWeek,
    hasTrialOrReferralPlan,
    isMinorOrClassroom,
    isPaidPremium,
    cardPaidProven,
    unlimitedLifetimeInTx,
};
