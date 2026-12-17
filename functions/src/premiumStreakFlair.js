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

// TODO(after #506 merges): replace the admin check in perkStatus with the shared
// hasPremiumPerkAccess({ ent, nowMs, auth: token, perk }) from #506's
// functions/src/premiumPerks.js. This file is named premiumStreakFlair.js so it
// does not collide with that module. Until then the admin custom claim
// (token.admin === true) is checked directly below.
const streakBoard = require('./streakBoard');

const PREMIUM_STREAK_FREEZES_PER_MONTH = 2;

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

// Perk eligibility: active Premium (any plan, Founders, trial) or an admin.
function perkStatus(ent, token, nowMs) {
    const s = premium.summarize(ent || {}, nowMs);
    const admin = isAdminToken(token);
    const founders = s.active && s.founders === true;
    return {
        active: s.active === true,
        admin: admin,
        founders: founders,
        eligible: s.active === true || admin,
        expiresAtMs: s.active && !founders ? (s.expiresAtMs || null) : null,
    };
}

// Public flair mirrored to public_profiles. null = no flair.
// Admins without Premium get the Premium flair with no end date.
function flairFor(status) {
    if (!status) return null;
    if (status.founders) return { kind: 'founders', expiresAtMs: null };
    if (status.active) return { kind: 'premium', expiresAtMs: status.expiresAtMs || null };
    if (status.admin) return { kind: 'premium', expiresAtMs: null };
    return null;
}

function sameFlair(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.kind === b.kind && (Number(a.expiresAtMs) || null) === (Number(b.expiresAtMs) || null);
}

function badgesFor(status) {
    const ids = [];
    if (!status || !status.eligible) return ids;
    ids.push(PREMIUM_BADGE_ID);
    if (status.founders) ids.push(FOUNDERS_BADGE_ID);
    return ids;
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
    if (streakBoard.dayDiff(lastVisit, todayKey) !== 2) return false;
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
    const flair = u[FLAIR_FIELD];
    if (!flair || typeof flair !== 'object') return false;
    if (flair.kind !== 'premium' && flair.kind !== 'founders') return false;
    const exp = Number(flair.expiresAtMs) || 0;
    if (flair.kind === 'premium' && exp > 0 && exp <= (Number(nowMs) || Date.now())) return false;
    return freezesLeft(u, nowMs) > 0;
}

module.exports = {
    PREMIUM_STREAK_FREEZES_PER_MONTH,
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
