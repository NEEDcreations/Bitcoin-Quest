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
//   - At most DAILY_BASE_MAX (25) base XP a day from this source, i.e. 5
//     different games. The 6th different game that day is recorded but pays 0.
//   - Double XP, the shared daily taper and the 1,000 daily cap behave as for
//     other small XP actions: the 25 is the base maximum, planXpGrant doubles
//     the base once while the Double XP window is open, then the shared taper
//     runs on the doubled amount against users/{uid}/daily_points/{offsetDay}
//     (the 5 AM UTC reward day every other grant uses).
//   - XP only. No OrangeTix, sats, raid damage, Favor or Citadel credit.
//
// Record: users/{uid}/game_open_days/{nyDay} = { day, games: {id: true},
// baseUsed, opens, awarded }. One deterministic doc per player per ET day,
// read and written inside the same transaction that credits the XP, so double
// taps, retries and concurrent calls serialize on it and never pay twice.
// Clients cannot read or write it (catch-all deny in firestore.rules).

const { planXpGrant } = require('./grantXp');
const { rewardBlocked } = require('./cipherClaim');
const { nyDateKey, offsetDateKey } = require('./offsetDay');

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
            if (base > 0) {
                const dailyUsed = dailySnap.exists ? Number((dailySnap.data() || {}).total || 0) : 0;
                split = planXpGrant({ base: base, user: user, now: nowMs, dailyUsed: dailyUsed });
                awarded = Math.max(0, Math.floor(Number(split.awarded) || 0));
                if (awarded > 0) {
                    tx.update(userRef, {
                        points: FieldValue.increment(awarded),
                        weeklyXP: FieldValue.increment(awarded),
                        monthlyXP: FieldValue.increment(awarded),
                    });
                    tx.set(dailyRef, { total: split.dailyXp, lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
                }
            }
            games[gameId] = true;
            tx.set(recordRef, {
                uid: uid,
                day: nyDay,
                games: games,
                baseUsed: baseUsed + base,
                opens: Math.max(0, Math.floor(Number(rec.opens) || 0)) + 1,
                awarded: Math.max(0, Math.floor(Number(rec.awarded) || 0)) + awarded,
                updatedAt: FieldValue.serverTimestamp(),
                expireAt: admin.firestore.Timestamp.fromMillis(nowMs + RECORD_KEEP_DAYS * 24 * 3600 * 1000),
            });
            return {
                ok: true,
                code: base > 0 ? (awarded > 0 ? 'awarded' : 'daily-cap') : 'source-limit',
                awarded: awarded,
                base: base,
                doubled: !!(split && split.doubled),
                day: nyDay,
                gameId: gameId,
                baseUsedToday: baseUsed + base,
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
