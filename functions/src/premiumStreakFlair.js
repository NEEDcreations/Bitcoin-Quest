'use strict';

// Premium perks: monthly streak freezes, Premium / Founders' flair and badges.
//
// Everything here is decided on the server from the Premium entitlement
// (premium_entitlements/{uid}, summarized by premium.js) or the admin custom
// claim. The fields this module writes on users/{uid} are server-only:
// firestore.rules profileClientFields() is an allowlist, and the names are
// also listed in userProfileServerOnlyKeys().
//
// Streak freezes (Premium perk):
//   - PREMIUM_STREAK_FREEZES_PER_MONTH freezes per calendar month (ET).
//     They refill to that number at the start of each month and never stack.
//   - Used automatically by recordDailyVisit when exactly one day was missed
//     (the same one-missed-day grace a saved shop freeze covers), and only
//     when no shop freeze (users.streakFreezes) is saved, so bought freezes
//     are spent first.
//   - Separate from shop freezes: users.premiumStreakFreezes =
//     { month: 'YYYY-MM', used: n, lastUsedDay: 'YYYY-MM-DD' | null }.

const premium = require('./premium');
const pricing = require('./premiumPricing');

// TODO(after #506 merges): replace the admin check in perkStatus with the shared
// hasPremiumPerkAccess({ ent, nowMs, auth: token, perk }) from #506's
// functions/src/premiumPerks.js. This file is named premiumStreakFlair.js so it
// does not collide with that module. Until then the admin custom claim
// (token.admin === true) is checked directly below.
const streakBoard = require('./streakBoard');

// ---- Settings waiting on Phil's decision. Each one lives only here. ----
// Freezes per calendar month (ET). Phil may change the number.
const PREMIUM_STREAK_FREEZES_PER_MONTH = 2;
// Missed days one Premium freeze covers. 1 = the streak survives when exactly
// one day was missed (dayDiff 2), the same as a saved shop freeze.
const PREMIUM_FREEZE_MISSED_DAYS_COVERED = 1;
// Trial and referral-week Premium count as eligible. Phil may exclude them.
const TRIAL_AND_REFERRAL_WEEK_ELIGIBLE = true;
// Founders also get the Premium badge (plus the Founders' badge). Phil may change.
const FOUNDERS_ALSO_GET_PREMIUM_BADGE = true;
// Badges are NOT removed when Premium ends. Phil may decide to remove them;
// no code strips them today.
const REMOVE_BADGES_WHEN_PREMIUM_ENDS = false;
// ------------------------------------------------------------------------

const PREMIUM_BADGE_ID = 'premium_member';
const FOUNDERS_BADGE_ID = 'premium_founders';

const FREEZE_FIELD = 'premiumStreakFreezes';
const FLAIR_FIELD = 'premiumFlair';

function whole(v) {
    const n = Math.floor(Number(v) || 0);
    return n > 0 ? n : 0;
}

function isAdminToken(token) {
    return !!(token && token.admin === true);
}

// Freezes, flair and badges wait for perksStartAtMs (Jan 3, 2027 12:00 AM ET
// unless premium_config/settings moves it), the same gate as Embers and Citadel.
function perksOpen(nowMs, perksStartAtMs) {
    const start = Number(perksStartAtMs) > 0 ? Number(perksStartAtMs) : pricing.PERKS_START_MS;
    return (Number(nowMs) || Date.now()) >= start;
}

// perksStartAtMs: pass the config value when it was read; omitted = default.
//
// Perk eligibility: active Premium (any plan, Founders, trial) or an admin.
// Before perksStartAtMs nobody is eligible.
function perkStatus(ent, token, nowMs, perksStartAtMs) {
    const s = premium.summarize(ent || {}, nowMs);
    const open = perksOpen(nowMs, perksStartAtMs);
    const admin = open && isAdminToken(token);
    let active = s.active === true;
    // Trial / referral-week eligibility is decided here only.
    if (active && !TRIAL_AND_REFERRAL_WEEK_ELIGIBLE) {
        if (s.inTrial === true || (typeof premium.inReferralWeek === 'function' && premium.inReferralWeek(ent || {}, nowMs))) active = false;
    }
    active = open && active;
    const founders = active && s.founders === true;
    return {
        perksOpen: open,
        active: active,
        admin: admin,
        founders: founders,
        eligible: active || admin,
        expiresAtMs: active && !founders ? (s.expiresAtMs || null) : null,
    };
}

// Public flair mirrored to public_profiles. null = no flair.
// Admins without Premium get the Premium flair with no end date, marked
// admin: true so writeEntitlement (which cannot see the claim) keeps it.
function flairFor(status) {
    if (!status) return null;
    if (status.founders) return { kind: 'founders', expiresAtMs: null };
    if (status.active) return { kind: 'premium', expiresAtMs: status.expiresAtMs || null };
    if (status.admin) return { kind: 'premium', expiresAtMs: null, admin: true };
    return null;
}

// Is this a stored admin flair? New writes carry admin: true; flair written
// before that is Premium with no end date (paid Premium always has an end).
function isAdminFlair(flair) {
    return !!(flair && typeof flair === 'object' && flair.kind === 'premium' && !(Number(flair.expiresAtMs) > 0));
}

// Flair writeEntitlement should store, given the entitlement (no claim) and
// the flair already on the user doc. Returns undefined to leave it unchanged.
//   - entitlement gives flair: store it.
//   - otherwise keep a stored admin flair while perks are open (the visit and
//     getPremiumStatus refresh, which see the claim, clear it if revoked).
//   - otherwise clear it.
function entitlementFlairWrite(ent, nowMs, storedFlair, perksStartAtMs) {
    const status = perkStatus(ent, null, nowMs, perksStartAtMs);
    const want = flairFor(status);
    if (want) return want;
    if (status.perksOpen && isAdminFlair(storedFlair)) return undefined;
    return null;
}

function sameFlair(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.kind === b.kind && (Number(a.expiresAtMs) || null) === (Number(b.expiresAtMs) || null) && (a.admin === true) === (b.admin === true);
}

function badgesFor(status) {
    const ids = [];
    if (!status || !status.eligible) return ids;
    if (!status.founders || FOUNDERS_ALSO_GET_PREMIUM_BADGE) ids.push(PREMIUM_BADGE_ID);
    if (status.founders) ids.push(FOUNDERS_BADGE_ID);
    return ids;
}

// Badge ids to take back when a player is no longer eligible. Empty while
// REMOVE_BADGES_WHEN_PREMIUM_ENDS is false (badges stay).
function badgesToRemove(status) {
    if (!REMOVE_BADGES_WHEN_PREMIUM_ENDS || !status || status.eligible) return [];
    return [PREMIUM_BADGE_ID, FOUNDERS_BADGE_ID];
}

function monthKey(nowMs) {
    return premium.etMonthKey(nowMs);
}

// Freezes left this ET month. A stored record from another month counts as
// a fresh allowance (refill, no stacking). Never more than the allowance.
function freezesLeft(user, nowMs) {
    const rec = user && user[FREEZE_FIELD];
    const month = monthKey(nowMs);
    if (!rec || typeof rec !== 'object' || rec.month !== month) return PREMIUM_STREAK_FREEZES_PER_MONTH;
    return Math.max(0, PREMIUM_STREAK_FREEZES_PER_MONTH - whole(rec.used));
}

function usedThisMonth(user, nowMs) {
    return PREMIUM_STREAK_FREEZES_PER_MONTH - freezesLeft(user, nowMs);
}

// Would a Premium freeze save this visit's streak? Only for an eligible
// player, exactly one missed day, a streak to save, no shop freeze saved,
// and a freeze left this month.
function premiumFreezeApplies(visitUser, todayKey, eligible, nowMs) {
    if (!eligible) return false;
    const u = visitUser || {};
    const lastVisit = u.lastVisit ? String(u.lastVisit) : '';
    if (!lastVisit || !todayKey || lastVisit === todayKey) return false;
    if (whole(u.streak) <= 0) return false;
    if (streakBoard.dayDiff(lastVisit, todayKey) !== PREMIUM_FREEZE_MISSED_DAYS_COVERED + 1) return false;
    if (whole(u.streakFreezes) > 0) return false;
    return freezesLeft(u, nowMs) > 0;
}

// Next stored record after using one Premium freeze now.
function freezeUseRecord(user, todayKey, nowMs) {
    return {
        month: monthKey(nowMs),
        used: usedThisMonth(user, nowMs) + 1,
        lastUsedDay: String(todayKey || ''),
    };
}

// Board view: a Premium player whose last visit was two days ago and who
// still has a Premium freeze keeps the stored streak on the board, the same
// way a saved shop freeze does. Uses the mirrored flair (server-written)
// because the board has no entitlement or claim to read.
function boardFreezeCovers(user, nowMs) {
    const u = user || {};
    if (!perksOpen(nowMs)) return false;
    const flair = u[FLAIR_FIELD];
    if (!flair || typeof flair !== 'object') return false;
    if (flair.kind !== 'premium' && flair.kind !== 'founders') return false;
    const exp = Number(flair.expiresAtMs) || 0;
    if (flair.kind === 'premium' && exp > 0 && exp <= (Number(nowMs) || Date.now())) return false;
    return freezesLeft(u, nowMs) > 0;
}

module.exports = {
    PREMIUM_STREAK_FREEZES_PER_MONTH,
    PREMIUM_FREEZE_MISSED_DAYS_COVERED,
    TRIAL_AND_REFERRAL_WEEK_ELIGIBLE,
    FOUNDERS_ALSO_GET_PREMIUM_BADGE,
    REMOVE_BADGES_WHEN_PREMIUM_ENDS,
    perksOpen,
    isAdminFlair,
    entitlementFlairWrite,
    badgesToRemove,
    PREMIUM_BADGE_ID,
    FOUNDERS_BADGE_ID,
    FREEZE_FIELD,
    FLAIR_FIELD,
    isAdminToken,
    perkStatus,
    flairFor,
    sameFlair,
    badgesFor,
    monthKey,
    freezesLeft,
    premiumFreezeApplies,
    freezeUseRecord,
    boardFreezeCovers,
};
