'use strict';

// Daily task: "Explore the channel of the day" (Phil, Dec 7 2026).
// The player opens that day's topic and stays inside it for one minute.
//
// The client is hostile. It never sends a duration, a day, a channel of the
// day, or a reward. It only says:
//   start  "I am on channel X and the page is visible" (opens or resumes the clock)
//   pause  "the tab went hidden or I left the topic" (closes the clock)
//   claim  "my timer says I am done"
// The server keeps its own clock in explore_topic/{uid} (Admin SDK only; the
// catch-all rule denies clients). Credit needs GOAL_MS of server time between
// start and claim, minus every pause the client reported. A client that never
// reports a pause can at most get the same minute of server time, never less.
//
// Day: the 5 AM UTC offset day, the same reset the other Today tiles use.
// Channel of the day: day-of-year of that offset day, mod the topic list,
// matching window._channelOfTheDay in app.js (keys of CHANNELS, same order as
// topicChannels.json).
// Proof: users/{uid}/daily_action_counts/{day}_explore_topic, created once in
// the paying transaction (rules: owner read, no client writes).

const { planXpGrant } = require('./grantXp');
const { rewardBlocked } = require('./cipherClaim');
const { offsetDateKey } = require('./offsetDay');
const TOPIC_CHANNELS = require('./topicChannels.json');

const EXPLORE_TOPIC_XP = 50;
const EXPLORE_TOPIC_TICKETS = 1;
const GOAL_MS = 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 30;
const CHANNEL_IDS = Object.freeze(Object.keys(TOPIC_CHANNELS));

function proofId(day) {
    return day + '_explore_topic';
}

// 1-based day of the year for a YYYY-MM-DD key (Jan 1 = 1).
function dayOfYear(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    if (!m) return 0;
    const y = Number(m[1]);
    const at = Date.UTC(y, Number(m[2]) - 1, Number(m[3]));
    return Math.round((at - Date.UTC(y, 0, 0)) / 86400000);
}

function channelOfDay(day, ids) {
    const list = ids || CHANNEL_IDS;
    const n = dayOfYear(day);
    if (!n || !list.length) return '';
    return list[n % list.length];
}

function cleanMs(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// Normalizes the stored clock for today. A clock from another day starts over.
function clockFor(stored, day) {
    const s = stored || {};
    if (s.day !== day) return { day: day, activeMs: 0, segStartMs: 0, claimedDay: String(s.claimedDay || '') };
    return {
        day: day,
        activeMs: cleanMs(s.activeMs),
        segStartMs: cleanMs(s.segStartMs),
        claimedDay: String(s.claimedDay || ''),
    };
}

// Server-time minutes on the clock right now. A segment that started in the
// future (clock skew in tests) counts as zero.
function elapsedMs(clock, nowMs) {
    const c = clock || {};
    const open = c.segStartMs > 0 ? Math.max(0, nowMs - c.segStartMs) : 0;
    return cleanMs(c.activeMs) + open;
}

function nextRate(prev, nowMs) {
    const start = prev && Number(prev.windowStartMs);
    const count = Math.max(0, Math.floor(Number(prev && prev.count) || 0));
    if (!Number.isFinite(start) || nowMs - start >= RATE_WINDOW_MS) return { ok: true, windowStartMs: nowMs, count: 1 };
    if (count >= RATE_MAX) return { ok: false, windowStartMs: start, count: count };
    return { ok: true, windowStartMs: start, count: count + 1 };
}

// Pure. One step of the clock. Returns { ok, code, clock, pay, elapsedMs, remainingMs }.
// 'pay' is true only for a claim that crossed GOAL_MS and was not paid before.
function step(input) {
    const src = input || {};
    const nowMs = cleanMs(src.nowMs);
    const day = src.day;
    const target = channelOfDay(day, src.channelIds);
    const action = String(src.action || '');
    const channel = typeof src.channelId === 'string' ? src.channelId.slice(0, 100) : '';
    const clock = clockFor(src.stored, day);
    const base = { channel: target, day: day, goalMs: GOAL_MS };
    function out(fields) {
        const e = Math.min(GOAL_MS, elapsedMs(fields.clock || clock, nowMs));
        return Object.assign({}, base, {
            elapsedMs: e,
            remainingMs: Math.max(0, GOAL_MS - e),
            running: (fields.clock || clock).segStartMs > 0,
        }, fields);
    }
    if (src.proofExists || clock.claimedDay === day) {
        return out({ ok: true, code: 'already', done: true, clock: clock, write: false, pay: false, elapsedMs: GOAL_MS, remainingMs: 0 });
    }
    if (src.blocked) return out({ ok: false, code: 'unavailable', clock: clock, write: false, pay: false });
    if (action === 'status') return out({ ok: true, code: 'status', clock: clock, write: false, pay: false });
    if (action === 'pause') {
        if (!clock.segStartMs) return out({ ok: true, code: 'paused', clock: clock, write: false, pay: false });
        const next = { day: day, activeMs: elapsedMs(clock, nowMs), segStartMs: 0, claimedDay: clock.claimedDay };
        return out({ ok: true, code: 'paused', clock: next, write: true, pay: false });
    }
    if (action !== 'start' && action !== 'claim') return out({ ok: false, code: 'bad-action', clock: clock, write: false, pay: false });
    if (!target || channel !== target) return out({ ok: false, code: 'wrong-channel', clock: clock, write: false, pay: false });
    if (action === 'start') {
        if (clock.segStartMs) return out({ ok: true, code: 'running', clock: clock, write: false, pay: false });
        const next = { day: day, activeMs: clock.activeMs, segStartMs: nowMs, claimedDay: clock.claimedDay };
        return out({ ok: true, code: 'started', clock: next, write: true, pay: false });
    }
    // claim: the clock must be running (the player is still on the topic).
    if (!clock.segStartMs) return out({ ok: false, code: 'not-running', clock: clock, write: false, pay: false });
    if (elapsedMs(clock, nowMs) < GOAL_MS) return out({ ok: false, code: 'too-early', clock: clock, write: false, pay: false });
    const done = { day: day, activeMs: Math.min(GOAL_MS * 1000, elapsedMs(clock, nowMs)), segStartMs: 0, claimedDay: day };
    return out({ ok: true, code: 'claimed', done: true, clock: done, write: true, pay: true });
}

function publicView(r) {
    return {
        ok: r.ok === true,
        code: r.code,
        day: r.day,
        channel: r.channel,
        goalMs: GOAL_MS,
        elapsedMs: r.elapsedMs || 0,
        remainingMs: r.remainingMs == null ? GOAL_MS : r.remainingMs,
        running: r.running === true,
        done: r.done === true,
        awarded: r.awarded === true,
        xp: r.xp || 0,
        doubled: r.doubled === true,
        tickets: r.tickets || 0,
    };
}

function createHandler(opts) {
    const admin = opts.admin;
    const db = opts.db;
    const now = opts.now || function () { return Date.now(); };
    const HttpsError = opts.HttpsError;
    const isGuest = opts.isGuest || function () { return false; };
    const afterClaim = opts.afterClaim || null;

    return async function exploreTopicTimer(data, context) {
        if (!context || !context.auth || !context.auth.uid) throw new HttpsError('unauthenticated', 'Must be signed in');
        const provider = context.auth.token && context.auth.token.firebase ? context.auth.token.firebase.sign_in_provider : '';
        if (provider === 'anonymous' || (await isGuest(context))) throw new HttpsError('permission-denied', 'Sign in required');
        const uid = context.auth.uid;
        const body = data && typeof data === 'object' ? data : {};
        const action = typeof body.action === 'string' ? body.action.slice(0, 10) : '';
        const channelId = typeof body.channelId === 'string' ? body.channelId.slice(0, 100) : '';
        const nowMs = now();
        const day = offsetDateKey(nowMs);
        const userRef = db.collection('users').doc(uid);
        const ledgerRef = db.collection('faucet_ledger').doc(uid);
        const clockRef = db.collection('explore_topic').doc(uid);
        const proofRef = userRef.collection('daily_action_counts').doc(proofId(day));
        const dailyRef = userRef.collection('daily_points').doc(day);
        const rateRef = db.collection('rate_limits').doc('exploretopic_' + uid);

        const result = await db.runTransaction(async function (tx) {
            const [userSnap, ledgerSnap, clockSnap, proofSnap, dailySnap, rateSnap] = await Promise.all([
                tx.get(userRef), tx.get(ledgerRef), tx.get(clockRef), tx.get(proofRef), tx.get(dailyRef), tx.get(rateRef),
            ]);
            const rate = nextRate(rateSnap.exists ? (rateSnap.data() || {}) : {}, nowMs);
            if (!rate.ok) return { rate: true };
            tx.set(rateRef, {
                windowStartMs: rate.windowStartMs,
                count: rate.count,
                expireAt: admin.firestore.Timestamp.fromMillis(rate.windowStartMs + 24 * 3600 * 1000),
            });
            if (!userSnap.exists) return { ok: false, code: 'no-profile', day: day, channel: channelOfDay(day) };
            const user = userSnap.data() || {};
            const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
            const r = step({
                action: action,
                channelId: channelId,
                nowMs: nowMs,
                day: day,
                stored: clockSnap.exists ? clockSnap.data() : null,
                proofExists: proofSnap.exists,
                blocked: rewardBlocked(user, ledger),
            });
            if (r.write) {
                tx.set(clockRef, {
                    day: r.clock.day,
                    activeMs: r.clock.activeMs,
                    segStartMs: r.clock.segStartMs,
                    claimedDay: r.clock.claimedDay || '',
                    channel: r.channel,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
            }
            if (!r.pay) return r;
            const FieldValue = admin.firestore.FieldValue;
            const dailyUsed = dailySnap.exists ? Number((dailySnap.data() || {}).total || 0) : 0;
            const split = planXpGrant({ base: EXPLORE_TOPIC_XP, user: user, now: nowMs, dailyUsed: dailyUsed });
            const update = { orangeTickets: FieldValue.increment(EXPLORE_TOPIC_TICKETS) };
            if (split.awarded > 0) {
                update.points = FieldValue.increment(split.awarded);
                update.weeklyXP = FieldValue.increment(split.awarded);
                update.monthlyXP = FieldValue.increment(split.awarded);
            }
            tx.update(userRef, update);
            if (split.awarded > 0) {
                tx.set(dailyRef, { total: split.dailyXp, lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
            }
            tx.set(proofRef, {
                uid: uid,
                day: day,
                channel: r.channel,
                activeMs: r.clock.activeMs,
                base: split.base || 0,
                boosted: split.boosted || 0,
                doubled: split.doubled === true,
                awarded: split.awarded,
                tickets: EXPLORE_TOPIC_TICKETS,
                at: FieldValue.serverTimestamp(),
            });
            return Object.assign({}, r, { awarded: true, xp: split.awarded, doubled: split.doubled === true, tickets: EXPLORE_TOPIC_TICKETS });
        });
        if (result && result.rate) throw new HttpsError('resource-exhausted', 'Slow down');
        if (result && result.awarded && typeof afterClaim === 'function') {
            try { await afterClaim(uid, result.day); } catch (e) { console.warn('[exploreTopic] after claim', e && e.message); }
        }
        return publicView(result || {});
    };
}

module.exports = {
    EXPLORE_TOPIC_XP: EXPLORE_TOPIC_XP,
    EXPLORE_TOPIC_TICKETS: EXPLORE_TOPIC_TICKETS,
    GOAL_MS: GOAL_MS,
    RATE_MAX: RATE_MAX,
    CHANNEL_IDS: CHANNEL_IDS,
    proofId: proofId,
    dayOfYear: dayOfYear,
    channelOfDay: channelOfDay,
    clockFor: clockFor,
    elapsedMs: elapsedMs,
    nextRate: nextRate,
    step: step,
    publicView: publicView,
    createHandler: createHandler,
};
