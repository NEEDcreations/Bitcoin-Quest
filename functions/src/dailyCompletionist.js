'use strict';

// Daily Completionist: one repeatable badge, one tier, no cap.
//
// A player earns a day when every daily task on the home Today card has a
// server-written proof for the current offset day (5 AM UTC reset). Each day
// that is completed pays DAILY_COMPLETIONIST_XP and DAILY_COMPLETIONIST_TICKETS
// once. The marker doc users/{uid}/daily_action_counts/{day}_completionist is
// created inside the same transaction as the payout, so a retry, a second
// device, or two racing calls cannot pay a day twice.
//
// Counting starts on the day this first runs against a project. The first call
// writes config/dailyCompletionist { startDay } (server-only, rules deny the
// client). A day before startDay never counts, so every player starts at 0.
//
// The daily tasks (the six tiles in #em-quick-actions, today-card.js):
//   trifecta        quiz + trivia + poll (all three)
//   spin            Daily Spin
//   tctvWatch       Watch 10 minutes of Timechain TV
//   pricePrediction Predict Price
//   sayHi           Say hi (the claim, or a Global Chat post, as the tile shows)
//   flex            Flex, FLEX_DAY_GOAL (5) actions
//   exploreTopic    Explore the channel of the day (1 minute, exploreTopicTimer)
//
// Reward (Phil, Dec 9 2026): a flat 250 XP that ignores the daily taper and
// the 1,000 cap (capExempt, like the certification bonus) and does not use up
// daily_points room. Like every profile-XP grant (planXpGrant, badge XP
// included), it is doubled once while the player's Double XP window is open.
//
// Credit is immediate: Firestore triggers on the task proof docs and the
// Daily Spin callable call syncAfterTask, so the day is credited when the last
// task lands, whether or not the player opens the badge. The callable
// dailyCompletionistSync stays as the fallback and the tracker's data source.
// Nothing here trusts a client value. Proofs are docs only Cloud Functions write.

const { rewardBlocked } = require('./cipherClaim');
const { planXpGrant } = require('./grantXp');
const { offsetDateKey } = require('./offsetDay');
const awardActions = require('./awardActions');
const dailyFive = require('./dailyFive');
const predictionStats = require('./predictionStats');

const DAILY_COMPLETIONIST_XP = 250;
const DAILY_COMPLETIONIST_TICKETS = 10;
const CONFIG_DOC = 'dailyCompletionist';
const COUNTER_FIELD = 'badgeCounters.dailyCompletionist';
const LAST_DAY_FIELD = 'badgeCounters.dailyCompletionistLastDay';
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 8;
const RATE_TTL_MS = 24 * 60 * 60 * 1000;

// Display order matches the Today card. 'parts' only names the sub-proofs.
const TASKS = Object.freeze([
    Object.freeze({ id: 'trifecta', label: 'Daily Trifecta', parts: ['quiz', 'trivia', 'poll'] }),
    Object.freeze({ id: 'spin', label: 'Daily Spin' }),
    Object.freeze({ id: 'tctvWatch', label: 'Watch Timechain TV' }),
    Object.freeze({ id: 'pricePrediction', label: 'Predict Price' }),
    Object.freeze({ id: 'sayHi', label: 'Say hi' }),
    Object.freeze({ id: 'flex', label: 'Flex' }),
    Object.freeze({ id: 'exploreTopic', label: 'Explore the channel of the day' }),
]);

function utcDateKey(nowMs) {
    return new Date(Number(nowMs) || Date.now()).toISOString().slice(0, 10);
}

function markerId(day) {
    return day + '_completionist';
}

function counterOf(user) {
    const map = user && user.badgeCounters;
    const n = map && typeof map === 'object' ? Number(map.dailyCompletionist) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function lastDayOf(user) {
    const map = user && user.badgeCounters;
    const day = map && typeof map === 'object' ? map.dailyCompletionistLastDay : '';
    return typeof day === 'string' ? day : '';
}

// A prediction counts for the offset day it was placed. The create rule pins
// active_predictions.time to request.time, so the day cannot be backdated.
// A voided prediction (no server price) never counted for anything.
function predictionPlacedOn(day, active, stats) {
    const times = [];
    if (active) times.push(predictionStats.timeMs(active.time));
    const s = stats || {};
    if (s.predPending) times.push(predictionStats.timeMs(s.predPending.time));
    const last = s.predLastResult;
    if (last && last.outcome !== 'void') times.push(predictionStats.timeMs(last.time));
    return times.some(function (ms) { return ms > 0 && offsetDateKey(ms) === day; });
}

async function readProofs(db, uid, day, nowMs, user) {
    const base = db.collection('users').doc(uid);
    const [five, flex, active, stats, explore] = await Promise.all([
        dailyFive.proofsFor(db, uid, day),
        base.collection('daily_action_counts').doc(day + '_flex').get(),
        db.collection('active_predictions').doc(uid).get(),
        db.collection('prediction_stats').doc(uid).get(),
        base.collection('daily_action_counts').doc(day + '_explore_topic').get(),
    ]);
    const u = user || {};
    const spun = u.lastSpinDate === day || u.lastSpinDate === utcDateKey(nowMs);
    const flexCount = flex && flex.exists ? Number((flex.data() || {}).count) || 0 : 0;
    return {
        quiz: five.quest === true,
        trivia: five.trivia === true,
        poll: five.poll === true,
        spin: spun,
        tctv: five.tctv === true,
        prediction: predictionPlacedOn(
            day,
            active && active.exists ? active.data() : null,
            stats && stats.exists ? stats.data() : null
        ),
        sayHi: five.sayHi === true || String(u.chatPostedDay || '') === day,
        flex: awardActions.flexDayStatus(flexCount).complete === true,
        flexCount: flexCount,
        explore: !!(explore && explore.exists),
    };
}

// Pure: proofs in, per-task status out.
function evaluate(proofs) {
    const p = proofs || {};
    const done = {
        trifecta: p.quiz === true && p.trivia === true && p.poll === true,
        spin: p.spin === true,
        tctvWatch: p.tctv === true,
        pricePrediction: p.prediction === true,
        sayHi: p.sayHi === true,
        flex: p.flex === true,
        exploreTopic: p.explore === true,
    };
    const tasks = TASKS.map(function (t) {
        const row = { id: t.id, label: t.label, done: done[t.id] === true };
        if (t.id === 'trifecta') {
            row.parts = { quiz: p.quiz === true, trivia: p.trivia === true, poll: p.poll === true };
        }
        if (t.id === 'flex') row.count = Math.max(0, Math.floor(Number(p.flexCount) || 0));
        return row;
    });
    const doneCount = tasks.filter(function (t) { return t.done; }).length;
    return { tasks: tasks, done: doneCount, total: tasks.length, complete: doneCount === tasks.length };
}

function nextRate(prev, nowMs) {
    const start = prev && Number(prev.windowStartMs);
    const count = Math.max(0, Math.floor(Number(prev && prev.count) || 0));
    if (!Number.isFinite(start) || nowMs - start >= RATE_WINDOW_MS) {
        return { ok: true, windowStartMs: nowMs, count: 1 };
    }
    if (count >= RATE_MAX) return { ok: false, windowStartMs: start, count: count };
    return { ok: true, windowStartMs: start, count: count + 1 };
}

// Returns the start day, creating it on first use. Never moves an existing one.
async function ensureStartDay(db, admin, day) {
    const ref = db.collection('config').doc(CONFIG_DOC);
    return db.runTransaction(async function (tx) {
        const snap = await tx.get(ref);
        const stored = snap.exists ? String((snap.data() || {}).startDay || '') : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(stored)) return stored;
        tx.set(ref, { startDay: day, createdAt: admin.firestore.FieldValue.serverTimestamp() });
        return day;
    });
}

async function takeRate(db, admin, uid, nowMs) {
    const ref = db.collection('rate_limits').doc('dailycompletionist_' + uid);
    return db.runTransaction(async function (tx) {
        const snap = await tx.get(ref);
        const prev = snap.exists ? (snap.data() || {}) : {};
        const rate = nextRate(prev, nowMs);
        if (rate.ok) {
            tx.set(ref, {
                windowStartMs: rate.windowStartMs,
                count: rate.count,
                expireAt: admin.firestore.Timestamp.fromMillis(rate.windowStartMs + RATE_TTL_MS),
            });
        }
        return rate.ok;
    });
}

function statusBody(fields) {
    return Object.assign({
        ok: true,
        day: '',
        startDay: '',
        counting: false,
        tasks: [],
        done: 0,
        total: TASKS.length,
        complete: false,
        creditedToday: false,
        awarded: false,
        count: 0,
        xp: 0,
        tickets: 0,
        reason: '',
        rewardXp: DAILY_COMPLETIONIST_XP,
        rewardTickets: DAILY_COMPLETIONIST_TICKETS,
    }, fields || {});
}

// Credits today when every task is proven. Safe to call any number of times.
async function sync(opts) {
    const o = opts || {};
    const db = o.db;
    const admin = o.admin;
    const uid = o.uid;
    const nowMs = Number(o.nowMs) || Date.now();
    const day = offsetDateKey(nowMs);
    const userRef = db.collection('users').doc(uid);
    const ledgerRef = db.collection('faucet_ledger').doc(uid);
    const markerRef = userRef.collection('daily_action_counts').doc(markerId(day));

    const [userSnap, ledgerSnap, markerSnap] = await Promise.all([userRef.get(), ledgerRef.get(), markerRef.get()]);
    if (!userSnap.exists) return statusBody({ day: day, reason: 'no_user' });
    const user = userSnap.data() || {};
    const ledger = ledgerSnap && ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
    const startDay = await ensureStartDay(db, admin, day);
    const counting = day >= startDay;
    const count = counterOf(user);

    if (markerSnap.exists) {
        const all = evaluate({ quiz: true, trivia: true, poll: true, spin: true, tctv: true, prediction: true, sayHi: true, flex: true, flexCount: awardActions.FLEX_DAY_GOAL || 5, explore: true });
        return statusBody({
            day: day, startDay: startDay, counting: counting, tasks: all.tasks, done: all.done, complete: true,
            creditedToday: true, count: count, reason: 'already',
        });
    }

    const proofs = await readProofs(db, uid, day, nowMs, user);
    const result = evaluate(proofs);
    const base = {
        day: day, startDay: startDay, counting: counting, tasks: result.tasks, done: result.done,
        complete: result.complete, count: count,
    };
    if (!counting) return statusBody(Object.assign(base, { reason: 'not_started' }));
    if (!result.complete) return statusBody(Object.assign(base, { reason: 'incomplete' }));
    if (rewardBlocked(user, ledger)) return statusBody(Object.assign(base, { reason: 'held' }));
    // Trigger path only: a guest (anonymous, no real sign-in) never earns it.
    if (typeof o.isGuest === 'function' && (await o.isGuest(uid))) return statusBody(Object.assign(base, { reason: 'guest' }));

    const dailyRef = userRef.collection('daily_points').doc(day);
    const written = await db.runTransaction(async function (tx) {
        const [freshUser, freshLedger, freshMarker, daily] = await Promise.all([
            tx.get(userRef), tx.get(ledgerRef), tx.get(markerRef), tx.get(dailyRef),
        ]);
        if (!freshUser.exists) return { created: false, reason: 'no_user' };
        if (freshMarker.exists) return { created: false, reason: 'already' };
        const u = freshUser.data() || {};
        const l = freshLedger && freshLedger.exists ? (freshLedger.data() || {}) : {};
        if (rewardBlocked(u, l)) return { created: false, reason: 'held' };
        void daily;
        const split = planCompletionistXp(u, nowMs);
        const next = counterOf(u) + 1;
        const FieldValue = admin.firestore.FieldValue;
        const update = {};
        update[COUNTER_FIELD] = FieldValue.increment(1);
        update[LAST_DAY_FIELD] = day;
        update.orangeTickets = FieldValue.increment(DAILY_COMPLETIONIST_TICKETS);
        if (split.awarded > 0) {
            update.points = FieldValue.increment(split.awarded);
            update.weeklyXP = FieldValue.increment(split.awarded);
            update.monthlyXP = FieldValue.increment(split.awarded);
        }
        tx.set(markerRef, {
            day: day,
            xp: split.awarded,
            base: split.base,
            doubled: split.doubled === true,
            capExempt: true,
            tickets: DAILY_COMPLETIONIST_TICKETS,
            count: next,
            at: FieldValue.serverTimestamp(),
        });
        tx.update(userRef, update);
        // Cap-exempt: the 250 does not use up the player's daily_points room.
        try {
            const rewardNotify = require('./rewardNotify');
            rewardNotify.apply(tx, db, FieldValue.serverTimestamp(), rewardNotify.plan({
                uid: uid,
                onceKey: 'daily_completionist_' + day,
                xp: split.awarded,
                tickets: DAILY_COMPLETIONIST_TICKETS,
                sourceLabel: 'the Daily Completionist badge',
                icon: '🏅',
            }));
        } catch (notifyErr) {
            console.warn('[dailyCompletionist] reward notify skipped:', notifyErr && notifyErr.message);
        }
        return { created: true, count: next, xp: split.awarded, doubled: split.doubled === true };
    });

    if (written && written.created) {
        return statusBody(Object.assign(base, {
            creditedToday: true, awarded: true, count: written.count, xp: written.xp, doubled: written.doubled === true,
            tickets: DAILY_COMPLETIONIST_TICKETS, reason: 'awarded',
        }));
    }
    const lost = written && written.reason === 'already';
    return statusBody(Object.assign(base, {
        creditedToday: lost, count: lost ? count + 1 : count, reason: written ? written.reason : 'unavailable',
    }));
}

// Flat 250: no taper, no daily cap. Doubled once in a Double XP window,
// the same rule planXpGrant applies to badge XP and the cert bonus.
function planCompletionistXp(user, nowMs) {
    return planXpGrant({ base: DAILY_COMPLETIONIST_XP, user: user, now: nowMs, capExempt: true });
}

// Day keys a proof doc id or path can carry: YYYY-MM-DD at the start.
function dayOfDocId(id) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:_|$)/.exec(String(id || ''));
    return m ? m[1] : '';
}

// Which proof writes can finish a day. The completionist's own marker and the
// daily-five marker are not tasks, so they never re-run the check.
function isTaskProofId(id) {
    const s = String(id || '');
    if (!dayOfDocId(s)) return false;
    return /_(trivia|quest|say_hi|flex|explore_topic)$/.test(s) || /_tctv_watch_ticket$/.test(s);
}

// Called by the task triggers and Daily Spin. Best effort: never throws, and
// skips work for a proof that is not from the current day.
async function syncAfterTask(opts) {
    const o = opts || {};
    const nowMs = Number(o.nowMs) || Date.now();
    if (!o.uid) return null;
    if (o.day && o.day !== offsetDateKey(nowMs)) return null;
    try {
        return await sync({ db: o.db, admin: o.admin, uid: o.uid, nowMs: nowMs, isGuest: o.isGuest });
    } catch (e) {
        console.warn('[dailyCompletionist] after task', e && e.message);
        return null;
    }
}

module.exports = {
    DAILY_COMPLETIONIST_XP: DAILY_COMPLETIONIST_XP,
    DAILY_COMPLETIONIST_TICKETS: DAILY_COMPLETIONIST_TICKETS,
    CONFIG_DOC: CONFIG_DOC,
    COUNTER_FIELD: COUNTER_FIELD,
    LAST_DAY_FIELD: LAST_DAY_FIELD,
    RATE_WINDOW_MS: RATE_WINDOW_MS,
    RATE_MAX: RATE_MAX,
    TASKS: TASKS,
    markerId: markerId,
    counterOf: counterOf,
    lastDayOf: lastDayOf,
    predictionPlacedOn: predictionPlacedOn,
    readProofs: readProofs,
    evaluate: evaluate,
    nextRate: nextRate,
    ensureStartDay: ensureStartDay,
    takeRate: takeRate,
    sync: sync,
    planCompletionistXp: planCompletionistXp,
    dayOfDocId: dayOfDocId,
    isTaskProofId: isTaskProofId,
    syncAfterTask: syncAfterTask,
};
