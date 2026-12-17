'use strict';

// Epoch Passes - Seasonal Rewards (Premium perk, Phil, Dec 17, 2026).
// Season, tier and reward table: epochPassConfig.js (the one file to edit).
//
// - Hidden before the season starts (Season 1: Jan 3, 2027 12:00 AM ET).
//   getEpochPass returns visible: false until then. On the staging project
//   only, epoch_pass_config/staging { startMs, startDay } can move the
//   start earlier for QA; live ignores it.
// - Progress is the XP the server already credited per reward day
//   (users/{uid}/daily_points/{day}.total) during the season. Nothing new is
//   counted or written for progress, so a client cannot raise it.
// - Rewards are cosmetics and Embers only (checked when this file loads).
//   No sats, no XP, nothing withdrawable.
// - claimEpochPassReward claims one tier on one track, once
//   (epoch_pass_claims/{season}_{uid}_{tier}_{track} is created in the same
//   transaction as the grant). Premium track: Premium or the admin claim.
//   Embers also need premium.embersGrantAllowed (admins excepted) and must
//   fit under the 300 Embers cap; a claim that does not fit is refused and
//   stays claimable. Placeholder rewards are refused ("Coming soon").
// - Seed-locked accounts and guests cannot claim.

const premium = require('./premium');
const premiumAccess = require('./premiumAccess');
const { offsetDateKey } = require('./offsetDay');
const config = require('./epochPassConfig');

const DAY_MS = 24 * 60 * 60 * 1000;
const TRACKS = Object.freeze(['free', 'premium']);
const REWARD_TYPES = Object.freeze(['embers', 'cosmetic']);
const COSMETIC_KINDS = Object.freeze(['badge', 'title', 'flair', 'frame', 'nacho', 'sticker']);
const MAX_EMBERS_PER_TIER = 100;
const COL = Object.freeze({
    claims: 'epoch_pass_claims',
    progress: 'epoch_pass_progress',
    config: 'epoch_pass_config',
});
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---- Config check: refuse to load anything but cosmetics and Embers ----
function validateReward(r, where) {
    if (r == null) return;
    if (typeof r !== 'object') throw new Error(where + ': reward must be an object or null');
    if (REWARD_TYPES.indexOf(r.type) === -1) throw new Error(where + ': reward type must be embers or cosmetic, got ' + r.type);
    const allowed = r.type === 'embers' ? ['type', 'amount'] : ['type', 'id', 'name', 'kind', 'placeholder'];
    Object.keys(r).forEach(function (k) {
        if (allowed.indexOf(k) === -1) throw new Error(where + ': unexpected field ' + k);
    });
    if (r.type === 'embers') {
        if (!Number.isInteger(r.amount) || r.amount < 1 || r.amount > MAX_EMBERS_PER_TIER) throw new Error(where + ': Embers amount must be a whole number 1..' + MAX_EMBERS_PER_TIER);
    } else {
        if (typeof r.id !== 'string' || !/^epoch_s\d+_[a-z0-9_]{2,40}$/.test(r.id)) throw new Error(where + ': cosmetic id must look like epoch_s1_name');
        if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 60) throw new Error(where + ': cosmetic name missing');
        if (COSMETIC_KINDS.indexOf(r.kind) === -1) throw new Error(where + ': cosmetic kind not allowed');
        if (r.placeholder !== undefined && r.placeholder !== true) throw new Error(where + ': placeholder must be true or absent');
    }
}

function validateSeasons(seasons) {
    const ids = {};
    (seasons || []).forEach(function (s, si) {
        const w = 'season ' + (s && s.id || si);
        if (!s || typeof s.id !== 'string' || !/^s\d+_\d{4}$/.test(s.id)) throw new Error(w + ': bad id');
        if (ids[s.id]) throw new Error(w + ': duplicate id');
        ids[s.id] = true;
        if (!DAY_RE.test(s.startDay) || !DAY_RE.test(s.endDay) || s.startDay > s.endDay) throw new Error(w + ': bad days');
        if (!(s.startMs < s.endMs && s.endMs <= s.claimUntilMs)) throw new Error(w + ': bad times');
        if (!Number.isInteger(s.xpPerTier) || s.xpPerTier < 1) throw new Error(w + ': bad xpPerTier');
        if (!Array.isArray(s.tiers) || !s.tiers.length) throw new Error(w + ': no tiers');
        const cosmeticIds = {};
        s.tiers.forEach(function (t, i) {
            if (!t || t.tier !== i + 1) throw new Error(w + ': tiers must be numbered 1..n in order');
            TRACKS.forEach(function (track) {
                validateReward(t[track], w + ' tier ' + t.tier + ' ' + track);
                const r = t[track];
                if (r && r.type === 'cosmetic') {
                    if (cosmeticIds[r.id]) throw new Error(w + ': cosmetic id used twice: ' + r.id);
                    cosmeticIds[r.id] = true;
                }
            });
        });
    });
    return true;
}

validateSeasons(config.SEASONS);

// ---- Pure helpers ----
function seasonById(seasons, id) {
    return (seasons || []).filter(function (s) { return s.id === id; })[0] || null;
}

// The season a player sees now: the one running (or in its claim week),
// else the next one (hidden until it starts).
function currentSeason(seasons, nowMs) {
    const list = (seasons || []).slice().sort(function (a, b) { return a.startMs - b.startMs; });
    for (let i = 0; i < list.length; i++) {
        if (nowMs >= list[i].startMs && nowMs < list[i].claimUntilMs) return list[i];
    }
    for (let i = 0; i < list.length; i++) {
        if (nowMs < list[i].startMs) return list[i];
    }
    return null;
}

function addDays(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    return new Date(d.getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

// Reward-day keys from the season start to today (or the season end).
function seasonDays(season, nowMs) {
    const today = offsetDateKey(nowMs);
    const last = today < season.endDay ? today : season.endDay;
    const out = [];
    let d = season.startDay;
    while (d <= last && out.length < 400) { out.push(d); d = addDays(d, 1); }
    return out;
}

function tierFor(season, seasonXp) {
    const t = Math.floor(Math.max(0, Number(seasonXp) || 0) / season.xpPerTier);
    return Math.min(season.tiers.length, t);
}

function claimKey(tier, track) { return tier + '_' + track; }
function claimDocId(seasonId, uid, tier, track) { return seasonId + '_' + uid + '_' + tier + '_' + track; }
function progressDocId(seasonId, uid) { return seasonId + '_' + uid; }

function publicReward(r) {
    if (!r) return null;
    if (r.type === 'embers') return { type: 'embers', amount: r.amount, name: r.amount + ' Embers' };
    return { type: 'cosmetic', id: r.id, name: r.name, kind: r.kind, placeholder: r.placeholder === true };
}

// Pure: status of one reward for one player.
function rewardStatus(r, opts) {
    if (!r) return 'none';
    if (opts.claimed) return 'claimed';
    if (opts.tier > opts.reachedTier) return 'locked';
    if (opts.track === 'premium' && !opts.premium) return 'premium_required';
    if (r.placeholder === true) return 'coming_soon';
    if (!opts.claimOpen) return 'closed';
    if (opts.guest) return 'sign_in';
    if (r.type === 'embers' && !opts.embersAllowed) return 'embers_unavailable';
    return 'claimable';
}

// Season start, with the staging-only QA override.
function effectiveSeason(season, override, isStaging) {
    if (!season) return null;
    if (!isStaging || !override) return season;
    const startMs = Number(override.startMs);
    const startDay = String(override.startDay || '');
    if (!(startMs > 0) || !DAY_RE.test(startDay) || startMs >= season.endMs || startDay > season.endDay) return season;
    return Object.assign({}, season, { startMs: Math.min(startMs, season.startMs), startDay: startDay < season.startDay ? startDay : season.startDay, stagingOverride: true });
}

function makeEpochPassHandlers(deps) {
    const db = deps.db;
    const admin = deps.admin;
    const HttpsError = deps.HttpsError;
    const FieldValue = admin.firestore.FieldValue;
    const now = deps.now || function () { return Date.now(); };
    const seasons = deps.seasons || config.SEASONS;
    const isLocked = deps.isLocked || (async function () { return false; });
    const isStaging = deps.isStaging === true;

    function fail(code, message, reason) {
        return new HttpsError(code, message, reason ? { reason: reason } : undefined);
    }

    async function loadSeason(base) {
        if (!base || !isStaging) return base;
        let override = null;
        try {
            const s = await db.collection(COL.config).doc('staging').get();
            override = s.exists ? s.data() : null;
        } catch (e) { override = null; }
        return effectiveSeason(base, override, isStaging);
    }

    async function seasonXpFor(uid, season, nowMs) {
        const days = seasonDays(season, nowMs);
        if (!days.length) return 0;
        const userRef = db.collection('users').doc(uid);
        const refs = days.map(function (d) { return userRef.collection('daily_points').doc(d); });
        const snaps = await db.getAll.apply(db, refs);
        let total = 0;
        snaps.forEach(function (s) {
            if (!s || !s.exists) return;
            const n = Math.floor(Number((s.data() || {}).total) || 0);
            if (n > 0) total += n;
        });
        return total;
    }

    async function getEpochPass(data, context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Sign in first.');
        const auth = context.auth;
        const uid = auth.uid;
        const nowMs = now();
        const season = await loadSeason(currentSeason(seasons, nowMs));
        if (!season) return { visible: false };
        const started = nowMs >= season.startMs;
        const adminPreview = !started && premiumAccess.isAdminAuth(auth) && !!(data && data.preview === true);
        if (!started && !adminPreview) return { visible: false, startsAtMs: season.startMs };
        const guest = premiumAccess.isAnonymous(auth);
        const [access, progressSnap] = await Promise.all([
            premiumAccess.readPremium(db, auth, nowMs, null, 'epochPass'),
            db.collection(COL.progress).doc(progressDocId(season.id, uid)).get(),
        ]);
        const seasonXp = started && !guest ? await seasonXpFor(uid, season, nowMs) : 0;
        const reachedTier = tierFor(season, seasonXp);
        const claimed = progressSnap.exists ? ((progressSnap.data() || {}).claimed || {}) : {};
        const claimOpen = started && nowMs < season.claimUntilMs;
        const embersAllowed = premiumAccess.embersFromEntitlement(auth, access.ent, nowMs);
        const tiers = season.tiers.map(function (t) {
            const row = { tier: t.tier, xpNeeded: t.tier * season.xpPerTier };
            TRACKS.forEach(function (track) {
                const r = t[track];
                row[track] = r ? Object.assign(publicReward(r), {
                    status: rewardStatus(r, {
                        tier: t.tier, track: track, reachedTier: reachedTier,
                        claimed: !!claimed[claimKey(t.tier, track)], premium: access.premium,
                        claimOpen: claimOpen, guest: guest, embersAllowed: embersAllowed,
                    }),
                }) : null;
            });
            return row;
        });
        return {
            visible: true,
            preview: adminPreview,
            season: {
                id: season.id, number: season.number, name: season.name, title: season.title,
                startMs: season.startMs, endMs: season.endMs, claimUntilMs: season.claimUntilMs,
                xpPerTier: season.xpPerTier, tierCount: season.tiers.length,
            },
            seasonXp: seasonXp,
            reachedTier: reachedTier,
            premium: access.premium,
            embersAllowed: embersAllowed,
            guest: guest,
            claimOpen: claimOpen,
            tiers: tiers,
        };
    }

    async function claimEpochPassReward(data, context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Sign in first.');
        const auth = context.auth;
        if (premiumAccess.isAnonymous(auth)) throw fail('permission-denied', 'Sign in with an account to claim rewards.', 'guest');
        const uid = auth.uid;
        const nowMs = now();
        const seasonId = String((data && data.seasonId) || '');
        const tierNum = Number(data && data.tier);
        const track = String((data && data.track) || '');
        if (TRACKS.indexOf(track) === -1) throw fail('invalid-argument', 'Invalid track.');
        const season = await loadSeason(seasonById(seasons, seasonId));
        if (!season) throw fail('invalid-argument', 'Invalid season.');
        if (!Number.isInteger(tierNum) || tierNum < 1 || tierNum > season.tiers.length) throw fail('invalid-argument', 'Invalid tier.');
        if (nowMs < season.startMs) throw fail('failed-precondition', 'This season has not started.', 'not_started');
        if (nowMs >= season.claimUntilMs) throw fail('failed-precondition', 'This season is over.', 'season_over');
        const reward = season.tiers[tierNum - 1][track];
        if (!reward) throw fail('not-found', 'Nothing to claim on this tier.', 'no_reward');
        if (reward.placeholder === true) throw fail('failed-precondition', 'This reward is coming soon.', 'coming_soon');

        let locked = true;
        try { locked = await isLocked(db, uid); } catch (e) { locked = true; }
        if (locked) throw fail('permission-denied', 'This account is locked. Contact support.', 'account_locked');

        const seasonXp = await seasonXpFor(uid, season, nowMs);
        if (tierFor(season, seasonXp) < tierNum) throw fail('failed-precondition', 'Reach this tier first.', 'tier_locked');

        const claimRef = db.collection(COL.claims).doc(claimDocId(season.id, uid, tierNum, track));
        const progressRef = db.collection(COL.progress).doc(progressDocId(season.id, uid));
        const walletRef = db.collection(premium.COL.allowance).doc(uid);
        const ledgerRef = db.collection(premium.COL.allowanceLedger).doc(uid + '_epoch_' + season.id + '_t' + tierNum);
        const userRef = db.collection('users').doc(uid);

        return db.runTransaction(async function (tx) {
            const claimSnap = await tx.get(claimRef);
            if (claimSnap.exists) throw fail('already-exists', 'Already claimed.', 'already_claimed');
            let access = { premium: false, ent: null };
            if (track === 'premium') {
                access = await premiumAccess.readPremium(db, auth, nowMs, tx, 'epochPass');
                if (!access.premium) throw fail('permission-denied', 'The Premium track needs Premium.', 'not_premium');
            }
            let walletSnap = null;
            if (reward.type === 'embers') {
                if (!premiumAccess.embersFromEntitlement(auth, access.ent, nowMs)) {
                    throw fail('failed-precondition', 'Embers start with paid Premium (not during a trial or after canceling).', 'embers_unavailable');
                }
                walletSnap = await tx.get(walletRef);
            }
            const out = { claimed: true, seasonId: season.id, tier: tierNum, track: track, reward: publicReward(reward) };
            if (reward.type === 'embers') {
                const bal = premium.walletEmbers(walletSnap && walletSnap.exists ? walletSnap.data() : null);
                const next = bal + reward.amount;
                if (next > premium.EMBERS_CAP) {
                    throw fail('failed-precondition', 'Your Embers are at the ' + premium.EMBERS_CAP + ' cap. Spend some, then claim this tier.', 'at_cap');
                }
                tx.set(walletRef, { embers: next, cosmeticCredits: next, updatedAtMs: nowMs }, { merge: true });
                tx.create(ledgerRef, {
                    uid: uid, amount: reward.amount, kind: 'epoch_pass_embers', name: 'Embers',
                    seasonId: season.id, tier: tierNum, track: track, atMs: nowMs,
                });
                out.embers = next;
            } else {
                tx.set(userRef, { ownedCosmetics: FieldValue.arrayUnion(reward.id) }, { merge: true });
            }
            tx.create(claimRef, {
                uid: uid, seasonId: season.id, tier: tierNum, track: track,
                rewardType: reward.type, rewardId: reward.type === 'cosmetic' ? reward.id : null,
                amount: reward.type === 'embers' ? reward.amount : 0,
                premiumVia: track === 'premium' ? (premiumAccess.isAdminAuth(auth) ? 'admin' : 'entitlement') : null,
                createdAt: FieldValue.serverTimestamp(), atMs: nowMs,
            });
            const claimedPatch = {};
            claimedPatch[claimKey(tierNum, track)] = nowMs;
            tx.set(progressRef, { uid: uid, seasonId: season.id, claimed: claimedPatch, updatedAtMs: nowMs }, { merge: true });
            return out;
        });
    }

    return { getEpochPass: getEpochPass, claimEpochPassReward: claimEpochPassReward };
}

module.exports = {
    TRACKS: TRACKS,
    COL: COL,
    MAX_EMBERS_PER_TIER: MAX_EMBERS_PER_TIER,
    validateSeasons: validateSeasons,
    validateReward: validateReward,
    seasonById: seasonById,
    currentSeason: currentSeason,
    seasonDays: seasonDays,
    tierFor: tierFor,
    rewardStatus: rewardStatus,
    publicReward: publicReward,
    effectiveSeason: effectiveSeason,
    claimDocId: claimDocId,
    progressDocId: progressDocId,
    makeEpochPassHandlers: makeEpochPassHandlers,
};
