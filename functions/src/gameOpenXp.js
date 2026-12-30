'use strict';

// Proof of Play: XP for opening a game (Phil, Dec 23 2026, 6:52 PM ET:
// "5 XP once per game per day, max 25 XP a day").
//
// The client is hostile. It only names a game id. The server owns the list of
// real game ids, the Eastern-time day, the amount and the daily maximum.
//
//   - Known game id only (GAME_IDS). Anything else pays nothing and writes
//     nothing except the caller's rate-limit counter.
//   - Once per game per America/New_York calendar day (midnight ET, daylight
//     saving included).
//   - At most DAILY_BASE_MAX (25) XP a day from this source, i.e. 5 different
//     games. This is a hard limit: Double XP does not raise it (boost: false).
//   - Opening a game is a tap the server cannot prove, so this XP counts in
//     the shared 100 XP a day pool for unverified actions
//     (daily_points/{offsetDay}.unverified, awardEvidence.UNVERIFIED_DAILY_CAP),
//     like Flex and Beats listens. If only part fits, the part that fits is
//     paid. If nothing fits, the result is 'daily-limit' and the game is NOT
//     recorded, so it is not treated as already paid.
//   - The shared daily taper and the 1,000 daily cap apply as for other small
//     XP, against users/{uid}/daily_points/{offsetDay} (the 5 AM UTC reward day).
//   - XP only directly: no OrangeTix, sats, raid damage, Favor or Citadel
//     credit. The XP itself is normal XP.
//
// Record: users/{uid}/game_open_days/{nyDay} = { day, games: {id: true},
// baseUsed, opens, awarded }. One deterministic doc per player per ET day,
// read and written inside the same transaction that credits the XP, so double
// taps, retries and concurrent calls serialize on it and never pay twice.
// Clients cannot read or write it (catch-all deny in firestore.rules).
// deleteAccount keeps it with the other daily caps (CAP_SUBCOLLECTIONS) until
// the Auth user is deleted.

const { planXpGrant } = require('./grantXp');
const { rewardBlocked } = require('./cipherClaim');
const { nyDateKey, offsetDateKey } = require('./offsetDay');
const awardEvidence = require('./awardEvidence');

const GAME_OPEN_XP = 5;
const DAILY_BASE_MAX = 25;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 30;
const RECORD_KEEP_DAYS = 60;

// Server-owned list of Proof of Play games a player can open today.
// Ids match proof-of-play.js: tca-<slug> for the Timechain Arcade cards,
// gm-<slug> for the Galaxy Mind cards, plus Sat Arcade and RyRacer.
// PvP trivia is left out: it is a native battle with its own match XP.
const GAME_IDS = Object.freeze([
    // Timechain Arcade (21 cards, each opens outside BQ)
    'tca-tothemoon', 'tca-noderunner', 'tca-nakamotoknights', 'tca-block-hunt',
    'tca-getrekt', 'tca-breakingoutbitcoin', 'tca-satoshisscramble', 'tca-trivianight',
    'tca-stackmachine', 'tca-banhammer', 'tca-bcracers', 'tca-hodlcycle',
    'tca-lightningpinball', 'tca-robobtc2140', 'tca-fiatfighters', 'tca-nodedefense',
    'tca-honeybadger', 'tca-spamdefense', 'tca-coincontrol', 'tca-hashcorpminers',
    'tca-consensusclash',
    // Galaxy Mind (5 cards, each opens outside BQ)
    'gm-super-saylor', 'gm-wen', 'gm-gauntlet', 'gm-runner', 'gm-horizon',
    // Sat Arcade (plays inside BQ after Play here, or Full Tab)
    'sat-arcade',
    // RyRacer (opens outside BQ)
    'ryracer',
]);
const GAME_ID_SET = new Set(GAME_IDS);

function isKnownGame(id) {
    return typeof id === 'string' && GAME_ID_SET.has(id);
}

function recordId(nyDay) {
    return String(nyDay || '');
}

function nextRate(prev, nowMs) {
    const start = prev && Number(prev.windowStartMs);
    const count = Math.max(0, Math.floor(Number(prev && prev.count) || 0));
    if (!Number.isFinite(start) || nowMs - start >= RATE_WINDOW_MS) return { ok: true, windowStartMs: nowMs, count: 1 };
    if (count >= RATE_MAX) return { ok: false, windowStartMs: start, count: count };
    return { ok: true, windowStartMs: start, count: count + 1 };
}

// Same bot uids as claimReqs.isBotUid (not exported there).
function isBotUid(uid) {
    const id = String(uid || '');
    if (!id) return true;
    if (['nacho', 'nacho-bot', 'nacho-dj', 'system', 'telegram', 'bot'].indexOf(id) !== -1) return true;
    return id.indexOf('tg_') === 0;
}

function blockedAccount(uid, user, ledger) {
    if (rewardBlocked(user, ledger)) return true;
    if (isBotUid(uid)) return true;
    const u = user || {};
    return u.isBot === true || u.isAgent === true || u.aiAgent === true || u.accountType === 'agent';
}

function cleanGames(raw) {
    const out = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        Object.keys(raw).forEach(function (k) { if (raw[k] === true && isKnownGame(k)) out[k] = true; });
    }
    return out;
}

function createHandler(opts) {
    const admin = opts.admin;
    const db = opts.db;
    const now = opts.now || function () { return Date.now(); };
    const HttpsError = opts.HttpsError;
    const isGuest = opts.isGuest || function () { return Promise.resolve(false); };

    return async function awardGameOpenXp(data, context) {
        if (!context || !context.auth || !context.auth.uid) throw new HttpsError('unauthenticated', 'Must be signed in');
        const provider = context.auth.token && context.auth.token.firebase ? context.auth.token.firebase.sign_in_provider : '';
        if (provider === 'anonymous' || (await isGuest(context))) {
            return { ok: false, code: 'guest', awarded: 0 };
        }
        const uid = context.auth.uid;
        const body = data && typeof data === 'object' ? data : {};
        // Only the game id is read. Amount, day and anything else are ignored.
        const gameId = typeof body.gameId === 'string' ? body.gameId : '';
        const nowMs = now();
        const nyDay = nyDateKey(nowMs);
        const offsetDay = offsetDateKey(nowMs);

        const userRef = db.collection('users').doc(uid);
        const ledgerRef = db.collection('faucet_ledger').doc(uid);
        const recordRef = userRef.collection('game_open_days').doc(recordId(nyDay));
        const dailyRef = userRef.collection('daily_points').doc(offsetDay);
        const rateRef = db.collection('rate_limits').doc('gameopen_' + uid);

        const result = await db.runTransaction(async function (tx) {
            const [userSnap, ledgerSnap, recordSnap, dailySnap, rateSnap] = await Promise.all([
                tx.get(userRef), tx.get(ledgerRef), tx.get(recordRef), tx.get(dailyRef), tx.get(rateRef),
            ]);
            const rate = nextRate(rateSnap.exists ? (rateSnap.data() || {}) : {}, nowMs);
            if (!rate.ok) return { rate: true };
            tx.set(rateRef, {
                windowStartMs: rate.windowStartMs,
                count: rate.count,
                expireAt: admin.firestore.Timestamp.fromMillis(rate.windowStartMs + 24 * 3600 * 1000),
            });
            if (!isKnownGame(gameId)) return { ok: false, code: 'unknown-game', awarded: 0, day: nyDay };
            if (!userSnap.exists) return { ok: false, code: 'no-profile', awarded: 0, day: nyDay };
            const user = userSnap.data() || {};
            const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
            if (blockedAccount(uid, user, ledger)) return { ok: false, code: 'blocked', awarded: 0, day: nyDay };

            const rec = recordSnap.exists ? (recordSnap.data() || {}) : {};
            const games = cleanGames(rec.games);
            const baseUsed = Math.max(0, Math.floor(Number(rec.baseUsed) || 0));
            if (games[gameId]) return { ok: true, code: 'already', awarded: 0, day: nyDay, gameId: gameId };

            const base = Math.max(0, Math.min(GAME_OPEN_XP, DAILY_BASE_MAX - baseUsed));
            const FieldValue = admin.firestore.FieldValue;
            let split = null;
            let awarded = 0;
            let code = 'source-limit';
            const dailyData = dailySnap.exists ? (dailySnap.data() || {}) : {};
            const dailyUsed = Number(dailyData.total || 0);
            const unverifiedUsed = Math.max(0, Number(dailyData.unverified || 0));
            if (base > 0) {
                // boost: false keeps the hard 25 a day on Double XP days.
                split = planXpGrant({ base: base, user: user, now: nowMs, dailyUsed: dailyUsed, boost: false });
                const tapered = Math.max(0, Math.floor(Number(split.awarded) || 0));
                const room = Math.max(0, awardEvidence.UNVERIFIED_DAILY_CAP - unverifiedUsed);
                awarded = Math.min(tapered, room);
                if (awarded > 0) {
                    tx.update(userRef, {
                        points: FieldValue.increment(awarded),
                        weeklyXP: FieldValue.increment(awarded),
                        monthlyXP: FieldValue.increment(awarded),
                    });
                    tx.set(dailyRef, {
                        total: dailyUsed + awarded,
                        unverified: unverifiedUsed + awarded,
                        lastUpdated: FieldValue.serverTimestamp(),
                    }, { merge: true });
                    code = awarded < base ? 'awarded-partial' : 'awarded';
                } else if (room <= 0) {
                    code = 'daily-limit';
                } else {
                    code = 'daily-cap';
                }
            }
            // A game that paid nothing because a daily limit was reached is not
            // recorded, so it is never reported as already paid. The 6th
            // different game (source limit) is recorded as before.
            const record = awarded > 0 || base <= 0;
            if (record) {
                games[gameId] = true;
                tx.set(recordRef, {
                    uid: uid,
                    day: nyDay,
                    games: games,
                    baseUsed: baseUsed + (awarded > 0 ? base : 0),
                    opens: Math.max(0, Math.floor(Number(rec.opens) || 0)) + 1,
                    awarded: Math.max(0, Math.floor(Number(rec.awarded) || 0)) + awarded,
                    updatedAt: FieldValue.serverTimestamp(),
                    expireAt: admin.firestore.Timestamp.fromMillis(nowMs + RECORD_KEEP_DAYS * 24 * 3600 * 1000),
                });
            }
            return {
                ok: true,
                code: code,
                awarded: awarded,
                base: base,
                doubled: false,
                recorded: record,
                day: nyDay,
                gameId: gameId,
                baseUsedToday: baseUsed + (awarded > 0 ? base : 0),
            };
        });
        if (result && result.rate) throw new HttpsError('resource-exhausted', 'Slow down');
        return result;
    };
}

module.exports = {
    GAME_OPEN_XP: GAME_OPEN_XP,
    DAILY_BASE_MAX: DAILY_BASE_MAX,
    RATE_MAX: RATE_MAX,
    GAME_IDS: GAME_IDS,
    isKnownGame: isKnownGame,
    recordId: recordId,
    nextRate: nextRate,
    blockedAccount: blockedAccount,
    createHandler: createHandler,
};
