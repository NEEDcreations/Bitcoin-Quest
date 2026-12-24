'use strict';

// Faction race balance. Server only. Clients never send a multiplier, a join
// time, or a faction score. Every number here comes from server data read in
// the same transaction that writes the points.
//
// 1. Underdog join bonus: a player who joins the faction with fewer members
//    earns +25% on their own faction points for 7 days. Set once, by
//    chooseFaction, because the faction choice itself is permanent.
// 2. Underdog multiplier. Two rules, picked by the race id on the totals doc
//    (a missing raceId means race1):
//    - race1 (the current race): the live rule, unchanged. While a faction
//      trails by 1,000 or more race points, its new points count 1.2x. It
//      turns off once the gap is under 1,000.
//    - race2 and later (Phil, Dec 23, 2026, 7:13 PM ET: 3x total max
//      including the join bonus, adding 1x per 1,000 points behind):
//      total = min(MAX_TOTAL_MULT, (1 + gap/1,000) x joinBonus), where
//      joinBonus is 1.25 inside the 7-day window and 1 otherwise. The leader
//      and ties get 1x before the join bonus. The 3x cap applies to the
//      TOTAL after the join bonus, so nobody ever goes above 3x.
//    raceId only changes when the next race is started (planRaceReset), so
//    shipping this during race1 cannot change race1 scoring.
// 3. Loser head start: the faction that lost the previous race earns 1.1x on
//    its FIRST 1,000 base points of the next race, then normal. Tracked on the
//    totals doc per race (headStartUsed_<raceId>), set by the race-end job.
//    Stacking with the underdog boost: we take the MAX of the two (the
//    scaling underdog vs 1.1x), never multiply them. The personal join bonus
//    still multiplies. From race2 on, the 3x total cap applies after that.
//    The head start stays dormant until raceId changes. planRaceReset() and
//    functions/scripts/reset_faction_race.js do that step. They are not
//    automatic, and the script refuses --apply on the live project. It also
//    A decided race always has a faction at the target, so there is no
//    near-finish guard: a decided race can be reset.
// 4. Member counts live on satoshiFavor/factionMembers. Clients cannot read
//    that doc. The join bonus uses those counts. Race scores stay public.

const FACTIONS = ['cyber_hornets', 'honey_badgers'];
const UNDERDOG_SCALE = 1000;
// Phil (Dec 23, 2026, 7:13 PM ET): from the next race, the TOTAL multiplier,
// join bonus included, is capped at 3x.
const MAX_TOTAL_MULT = 3;
// Kept for older callers/tests: the most the underdog part alone can reach.
const MAX_UNDERDOG_MULT = MAX_TOTAL_MULT;
// race1 keeps the live flat boost.
const RACE1_UNDERDOG_GAP = 1000;
const RACE1_UNDERDOG_MULT = 1.2;
const LEGACY_BOOST_RACE_ID = 'race1';
const RESET_NEAR_FRAC = 0.1;
const JOIN_BONUS_MULT = 1.25;
const JOIN_BONUS_DAYS = 7;
const JOIN_BONUS_MS = JOIN_BONUS_DAYS * 24 * 60 * 60 * 1000;
const RACE_TARGET = 10000;
const HEAD_START_MULT = 1.1;
const HEAD_START_POINTS = 1000;

function raceIdOf(totals) { return String((totals && totals.raceId) || 'race1'); }

// Next race id after a decided race. raceN -> race(N+1). Other shapes get "_next".
function nextRaceId(totals) {
    const id = raceIdOf(totals);
    const m = /^race(\d+)$/.exec(id);
    if (m) {
        const n = Number(m[1]) + 1;
        if (Number.isFinite(n) && n > 0 && n <= 99999) return 'race' + n;
    }
    const fallback = (id + '_next').slice(0, 40);
    return /^[A-Za-z0-9_-]{1,40}$/.test(fallback) ? fallback : 'race2';
}

// Plan to start the next race so the loser head start can take effect.
// Does not write. Requires the current race to have been decided
// (headStart.afterRaceId === current raceId). Leaves headStart as it is.
// Also zeros unaffiliated: from race2 on, chooseFaction only moves the
// current race's unclaimed points, so race1's unclaimed points could never
// be claimed. The old value stays in previousTotals (printed by the reset
// script). Never touches member counts or contributor rows.
function nearRaceTarget(totals) {
    const t = totals || {};
    const line = RACE_TARGET * (1 - RESET_NEAR_FRAC);
    return num(t.cyber_hornets) >= line || num(t.honey_badgers) >= line;
}

function planRaceReset(totals, opts) {
    const t = totals || {};
    const force = !!(opts && opts.force);
    const currentRaceId = raceIdOf(t);
    const hs = t.headStart;
    const decided = !!(hs && isFaction(hs.faction) && String(hs.afterRaceId || '') === currentRaceId);
    const nxt = nextRaceId(t);
    const usedField = 'headStartUsed_' + nxt.replace(/[^A-Za-z0-9_-]/g, '_');
    const write = {
        raceId: nxt,
        cyber_hornets: 0,
        honey_badgers: 0,
        unaffiliated: 0,
    };
    write[usedField] = 0;
    const previousTotals = { cyber_hornets: num(t.cyber_hornets), honey_badgers: num(t.honey_badgers), unaffiliated: num(t.unaffiliated) };
    const nearTarget = nearRaceTarget(t);
    const base = {
        currentRaceId: currentRaceId,
        nextRaceId: nxt,
        previousTotals: previousTotals,
        headStartFaction: hs && isFaction(hs.faction) ? hs.faction : null,
        write: write,
        nearTarget: nearTarget,
        force: force,
    };
    if (!decided) {
        return Object.assign({
            ok: false,
            reason: 'Race has not been decided, or the next race has already started.',
        }, base);
    }
    return Object.assign({
        ok: true,
        reason: null,
        headStartFaction: hs.faction,
    }, base);
}
function headStartUsedField(totals) { return 'headStartUsed_' + raceIdOf(totals).replace(/[^A-Za-z0-9_-]/g, '_'); }
// Base points still eligible for the head start (0 when none).
function headStartRemaining(totals, faction) {
    const t = totals || {};
    const hs = t.headStart;
    if (!hs || hs.faction !== faction || !isFaction(faction)) return 0;
    if (String(hs.afterRaceId || '') === raceIdOf(t)) return 0; // previous race still current
    const cap = Math.min(num(hs.points) || HEAD_START_POINTS, HEAD_START_POINTS);
    return Math.max(0, cap - num(t[headStartUsedField(t)]));
}

function isFaction(f) { return f === 'cyber_hornets' || f === 'honey_badgers'; }
function other(f) { return f === 'cyber_hornets' ? 'honey_badgers' : 'cyber_hornets'; }
function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; }
function memberField(f) { return 'members_' + f; }

function toMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (v instanceof Date) return v.getTime();
    if (typeof v._seconds === 'number') return v._seconds * 1000;
    return 0;
}

// Which faction is smaller for new joins. Members first; scores break a tie
// or cover the time before member counts exist. Null when even.
function smallerFaction(totals) {
    const t = totals || {};
    const mh = num(t[memberField('cyber_hornets')]);
    const mb = num(t[memberField('honey_badgers')]);
    if (mh !== mb) return mh < mb ? 'cyber_hornets' : 'honey_badgers';
    const sh = num(t.cyber_hornets);
    const sb = num(t.honey_badgers);
    if (sh !== sb) return sh < sb ? 'cyber_hornets' : 'honey_badgers';
    return null;
}

// Counts from the private doc. If that doc does not exist yet, the only
// seed is the members_* fields still sitting on factionTotals.
function memberCounts(privateDoc, privateExists, totals) {
    const src = privateExists ? (privateDoc || {}) : (totals || {});
    return {
        members_cyber_hornets: num(src.members_cyber_hornets),
        members_honey_badgers: num(src.members_honey_badgers),
    };
}

function smallerFrom(privateDoc, privateExists, totals) {
    const counts = memberCounts(privateDoc, privateExists, totals);
    const t = totals || {};
    return smallerFaction({
        members_cyber_hornets: counts.members_cyber_hornets,
        members_honey_badgers: counts.members_honey_badgers,
        cyber_hornets: t.cyber_hornets,
        honey_badgers: t.honey_badgers,
    });
}

// Public callable payload. Scores and the score-based underdog only.
function publicFactionTotals(totals) {
    const t = totals || {};
    let underdog = null;
    if (underdogActive(t, 'cyber_hornets')) underdog = 'cyber_hornets';
    else if (underdogActive(t, 'honey_badgers')) underdog = 'honey_badgers';
    return {
        cyber_hornets: t.cyber_hornets || 0,
        honey_badgers: t.honey_badgers || 0,
        unaffiliated: t.unaffiliated || 0,
        underdog: underdog,
        underdogMult: underdog ? underdogMultiplier(t, underdog) : 1,
    };
}

function smallerFactionReply(privateDoc, privateExists, totals) {
    const smaller = smallerFrom(privateDoc, privateExists, totals);
    if (smaller !== 'cyber_hornets' && smaller !== 'honey_badgers') return { smaller: null };
    return { smaller: smaller };
}

// True for race1 (or a totals doc with no raceId). race1 keeps the live boost.
function isLegacyBoostRace(totals) { return raceIdOf(totals) === LEGACY_BOOST_RACE_ID; }

// True while this faction's underdog boost applies: in race1, while it trails
// by 1,000 or more (live rule); from race2 on, while it trails by any amount.
function underdogActive(totals, faction) {
    if (!isFaction(faction)) return false;
    const t = totals || {};
    const gap = num(t[other(faction)]) - num(t[faction]);
    return isLegacyBoostRace(t) ? gap >= RACE1_UNDERDOG_GAP : gap > 0;
}

function capOf(cap) {
    const n = Number(cap);
    return Number.isFinite(n) && n >= 1 ? n : MAX_UNDERDOG_MULT;
}

// Underdog multiplier. 1 when this faction's boost is not active.
// race1: flat 1.2 (live rule). race2 and later: 1 + gap/1,000, before the
// join bonus. This is the faction-level figure the scoreboard shows; it is
// capped at MAX_TOTAL_MULT because without the join bonus it is the total.
// Optional cap argument is for tests.
function underdogMultiplier(totals, faction, cap) {
    if (!underdogActive(totals, faction)) return 1;
    const t = totals || {};
    if (isLegacyBoostRace(t)) return RACE1_UNDERDOG_MULT;
    const gap = num(t[other(faction)]) - num(t[faction]);
    return Math.min(capOf(cap), 1 + gap / UNDERDOG_SCALE);
}

// Total multiplier for one slice of base points from race2 on: the faction
// multiplier (underdog, or the larger of underdog and the head start) times
// the join bonus, capped at MAX_TOTAL_MULT. Never used for race1.
function cappedTotal(factionMult, joinBonus) {
    return Math.min(MAX_TOTAL_MULT, factionMult * (joinBonus ? JOIN_BONUS_MULT : 1));
}

function underdogGap(totals, faction) {
    if (!isFaction(faction)) return 0;
    const t = totals || {};
    return Math.max(0, num(t[other(faction)]) - num(t[faction]));
}

function joinBonusActive(user, nowMs) {
    const until = toMs(user && user.factionBonusUntil);
    return until > 0 && (Number(nowMs) || Date.now()) < until;
}

function round2(x) { return Math.round(x * 100) / 100; }

// Race points for an earned Favor contribution. The Favor meter and the
// player's own SF counter keep the base points. Only the faction race uses
// this value.
function racePoints(base, faction, totals, user, nowMs) {
    const b = num(base);
    if (!b || !isFaction(faction)) return { points: b, mult: 1, underdog: false, joinBonus: false };
    const underdog = underdogActive(totals, faction);
    const joinBonus = !!(user && user.faction === faction) && joinBonusActive(user, nowMs);
    const hsLeft = headStartRemaining(totals, faction);
    const hsBase = Math.min(b, hsLeft); // only the part inside the first 1,000
    const factionMult = underdogMultiplier(totals, faction);
    // Head-start slice: max(underdog, 1.1). Rest: underdog only.
    const hsMult = Math.max(factionMult, hsBase > 0 ? HEAD_START_MULT : 1);
    let pts;
    if (isLegacyBoostRace(totals)) {
        // race1: live behavior, unchanged.
        pts = hsBase * hsMult + (b - hsBase) * factionMult;
        if (joinBonus) pts *= JOIN_BONUS_MULT;
    } else {
        // race2+: cap each slice's TOTAL (after the join bonus) at 3x.
        pts = hsBase * cappedTotal(hsMult, joinBonus) + (b - hsBase) * cappedTotal(factionMult, joinBonus);
    }
    const mult = round2(pts / b);
    return { points: round2(pts), mult: mult, underdog: underdog, joinBonus: joinBonus,
        headStart: hsBase > 0, headStartBase: hsBase, headStartField: hsBase > 0 ? headStartUsedField(totals) : null };
}

// Average race points per member, rounded to one decimal.
// Not part of any public response.
function perMember(totals, faction) {
    const t = totals || {};
    const m = num(t[memberField(faction)]);
    return m ? Math.round((num(t[faction]) / m) * 10) / 10 : 0;
}

module.exports = {
    FACTIONS, UNDERDOG_SCALE, MAX_UNDERDOG_MULT, MAX_TOTAL_MULT, RACE1_UNDERDOG_GAP, RACE1_UNDERDOG_MULT, LEGACY_BOOST_RACE_ID, RESET_NEAR_FRAC, JOIN_BONUS_MULT, JOIN_BONUS_DAYS, JOIN_BONUS_MS, RACE_TARGET, HEAD_START_MULT, HEAD_START_POINTS,
    isFaction, raceIdOf, nextRaceId, nearRaceTarget, planRaceReset, headStartRemaining, headStartUsedField, memberField, memberCounts, smallerFaction, smallerFrom, smallerFactionReply, publicFactionTotals, isLegacyBoostRace, underdogActive, underdogMultiplier, cappedTotal, underdogGap, joinBonusActive, racePoints, perMember, toMs,
};
