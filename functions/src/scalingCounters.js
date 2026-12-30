'use strict';

// Pure planning for the scaling counters. Cloud Functions in index.js and
// satoshiFavor.js perform the writes. Clients must not scan presence, and
// hash/chat increments must not land on the documents every open tab listens to.
//
// The online count is lastSeen within 3 minutes, same window as the old poll.
// A hidden tab stops heartbeats, so it ages out on that window. The count doc
// stores only the number. Profile and leaderboard dots read presence/{uid}.

const SHARD_COUNT = 20;
const ONLINE_MS = 3 * 60 * 1000;
const PRESENCE_WRITE_MS = 60 * 1000;
const PRESENCE_LEADER_STALE_MS = 90 * 1000;
const ONLINE_KEEPALIVE_MS = 4 * 60 * 1000;
const ONLINE_FRESH_MS = 8 * 60 * 1000;
const TYPING_REFRESH_MS = 4000;
const COMMUNITY_STATS_MS = 3 * 60 * 1000;
const FUTURE_SKEW_MS = 60 * 1000;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Sum of character codes modulo SHARD_COUNT. Pass a high-entropy id (a
// message id or a hash id). A constant or short key sticks to one shard.
function shardIndex(key) {
    const s = String(key || '');
    let n = 0;
    for (let i = 0; i < s.length; i++) n = (n + s.charCodeAt(i)) % SHARD_COUNT;
    return n;
}

function millisOf(value) {
    if (value == null || value === false) return 0;
    if (typeof value === 'number' && isFinite(value)) return value;
    if (typeof value.toMillis === 'function') {
        const ms = value.toMillis();
        return typeof ms === 'number' && isFinite(ms) ? ms : 0;
    }
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    return 0;
}

function countOnline(rows, nowMs) {
    const now = Number(nowMs) || 0;
    const onlineCut = now - ONLINE_MS;
    let count = 0;
    (rows || []).forEach(function (row) {
        if (!row || !UID_RE.test(String(row.id || ''))) return;
        const ms = Number(row.lastSeenMs) || 0;
        if (!ms || ms > now + FUTURE_SKEW_MS) return;
        if (ms > onlineCut) count++;
    });
    return count;
}

// Rewrite the count doc when the number changes, when a previous fat `seen`
// map is still attached, or on the keepalive. Heartbeat timestamps do not
// belong on this doc: every open tab would re-read them.
function shouldWriteOnline(prevCount, nextCount, prevAt, now, hadSeen) {
    if (prevCount == null) return true;
    if (hadSeen) return true;
    if ((Number(prevCount) || 0) !== (Number(nextCount) || 0)) return true;
    const at = Number(prevAt) || 0;
    if (!at || (Number(now) || 0) - at > ONLINE_KEEPALIVE_MS) return true;
    return false;
}

function claimPresenceLeader(existing, tabId, now, staleMs) {
    const tab = String(tabId || '');
    const at = Number(now) || 0;
    const limit = Number(staleMs) > 0 ? Number(staleMs) : PRESENCE_LEADER_STALE_MS;
    const mine = !existing || existing.tab === tab || !existing.at || (at - Number(existing.at)) > limit;
    if (!mine) return { mine: false, next: { tab: existing.tab, at: existing.at } };
    return { mine: true, next: { tab: tab, at: at } };
}

// Hidden, anonymous, or opted-out tabs do not write. Opt-out clears the
// presence doc once so the minute job drops them from the count.
function presenceWritePlan(opts) {
    const o = opts || {};
    if (o.hidden || !o.signedIn || o.anonymous) return { write: false, clear: false };
    if (!o.statusOn) return { write: false, clear: !o.alreadyCleared };
    if (!o.leader) return { write: false, clear: false };
    return { write: true, clear: false };
}

function typingDecision(state, isTyping, now, hidden) {
    const prev = state && typeof state === 'object' ? state : { on: false, at: 0 };
    if (hidden) return { write: false, next: { on: !!prev.on, at: Number(prev.at) || 0 } };
    const at = Number(now) || 0;
    if (isTyping) {
        if (prev.on && (at - (Number(prev.at) || 0)) < TYPING_REFRESH_MS) {
            return { write: false, next: { on: true, at: Number(prev.at) || 0 } };
        }
        return { write: true, next: { on: true, at: at } };
    }
    if (!prev.on) return { write: false, next: { on: false, at: Number(prev.at) || 0 } };
    return { write: true, next: { on: false, at: at } };
}

function shouldReadCommunityStats(hidden, lastRead, now, interval) {
    if (hidden) return false;
    const every = Number(interval) > 0 ? Number(interval) : COMMUNITY_STATS_MS;
    const last = Number(lastRead) || 0;
    if (!last) return true;
    return (Number(now) || 0) - last >= every;
}

function planChatFold(counts, applied) {
    const next = [];
    let delta = 0;
    for (let i = 0; i < SHARD_COUNT; i++) {
        const n = Math.max(0, Math.floor(Number(counts && counts[i]) || 0));
        const prev = Math.max(0, Math.floor(Number(applied && applied[i]) || 0));
        next[i] = n;
        if (n > prev) delta += n - prev;
    }
    return { delta: delta, applied: next };
}

function favorCycleKey(cycleId) {
    return String(cycleId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

function favorTargetKey(target) {
    if (target == null || String(target) === '') return '';
    const key = 'target_' + String(target).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    return key === 'target_' ? '' : key;
}

// Field names to increment. No read of the shard. A new cycle is a new
// field, so the fold can ignore older windows without resetting the doc.
function favorShardFields(cycleId, target) {
    const fields = ['era'];
    const cycle = favorCycleKey(cycleId);
    if (cycle) fields.push('w_' + cycle);
    const targetKey = favorTargetKey(target);
    if (targetKey) fields.push(targetKey);
    return fields;
}

function planFavorDeltas(shards, applied, cycleId) {
    const cycle = favorCycleKey(cycleId);
    const windowField = cycle ? ('w_' + cycle) : '';
    let era = 0;
    let windowSum = 0;
    const targets = {};
    (shards || []).forEach(function (shard) {
        if (!shard) return;
        era += Number(shard.era) || 0;
        if (windowField) windowSum += Number(shard[windowField]) || 0;
        Object.keys(shard).forEach(function (key) {
            if (key.indexOf('target_') !== 0) return;
            targets[key] = (targets[key] || 0) + (Number(shard[key]) || 0);
        });
    });
    const prev = applied && typeof applied === 'object' ? applied : {};
    const prevTargets = prev.targets && typeof prev.targets === 'object' ? prev.targets : {};
    const prevWindows = prev.windows && typeof prev.windows === 'object' ? prev.windows : {};
    const targetDeltas = {};
    Object.keys(targets).forEach(function (key) {
        const delta = targets[key] - (Number(prevTargets[key]) || 0);
        if (delta > 0) targetDeltas[key] = delta;
    });
    const nextWindows = Object.assign({}, prevWindows);
    if (cycle) nextWindows[cycle] = windowSum;
    return {
        eraDelta: Math.max(0, era - (Number(prev.era) || 0)),
        windowDelta: cycle ? Math.max(0, windowSum - (Number(prevWindows[cycle]) || 0)) : 0,
        targetDeltas: targetDeltas,
        nextApplied: { era: era, windows: nextWindows, targets: targets },
    };
}

function emptyCounts() {
    const counts = [];
    for (let i = 0; i < SHARD_COUNT; i++) counts[i] = 0;
    return counts;
}

async function foldChatCounter(db, admin) {
    const refs = [];
    for (let i = 0; i < SHARD_COUNT; i++) refs.push(db.collection('counter_shards').doc('chat_' + i));
    const cursorRef = db.collection('counter_shards').doc('chat_cursor');
    const globalRef = db.collection('stats').doc('global');
    return db.runTransaction(async function (t) {
        const snaps = [];
        for (let i = 0; i < refs.length; i++) snaps.push(await t.get(refs[i]));
        const cursorSnap = await t.get(cursorRef);
        const counts = emptyCounts();
        snaps.forEach(function (snap, i) {
            counts[i] = snap.exists ? (Number(snap.data().n) || 0) : 0;
        });
        const applied = cursorSnap.exists && Array.isArray(cursorSnap.data().applied) ? cursorSnap.data().applied : [];
        const plan = planChatFold(counts, applied);
        if (plan.delta > 0) {
            t.set(globalRef, {
                chatMessages: admin.firestore.FieldValue.increment(plan.delta),
            }, { merge: true });
        }
        t.set(cursorRef, {
            applied: plan.applied,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        return plan.delta;
    });
}

async function foldFavorCounters(db, admin) {
    const refs = [];
    for (let i = 0; i < SHARD_COUNT; i++) refs.push(db.collection('counter_shards').doc('favor_' + i));
    const rollupRef = db.collection('counter_shards').doc('favor_rollup');
    const stateRef = db.collection('satoshiFavor').doc('current');
    const diffRef = db.collection('satoshiFavor').doc('difficultyStats');
    return db.runTransaction(async function (t) {
        const snaps = [];
        for (let i = 0; i < refs.length; i++) snaps.push(await t.get(refs[i]));
        const rollupSnap = await t.get(rollupRef);
        const stateSnap = await t.get(stateRef);
        if (!stateSnap.exists) return { folded: false };
        const shards = snaps.map(function (snap) { return snap.exists ? (snap.data() || {}) : {}; });
        const rollup = rollupSnap.exists ? (rollupSnap.data() || {}) : null;
        const state = stateSnap.data() || {};
        const plan = planFavorDeltas(shards, rollup, state.currentCycleId || '');
        const inc = admin.firestore.FieldValue.increment;
        const patch = {};
        if (plan.eraDelta > 0) patch.eraHashes = inc(plan.eraDelta);
        if (state.favorActive === true && plan.windowDelta > 0) patch.totalHashes = inc(plan.windowDelta);
        if (Object.keys(patch).length) t.update(stateRef, patch);
        const deltaKeys = Object.keys(plan.targetDeltas);
        if (deltaKeys.length) {
            const diffPatch = {};
            deltaKeys.forEach(function (key) {
                diffPatch[key] = inc(plan.targetDeltas[key]);
            });
            t.set(diffRef, diffPatch, { merge: true });
        }
        t.set(rollupRef, plan.nextApplied, { merge: true });
        return { folded: true, patched: Object.keys(patch).length > 0, targets: deltaKeys.length };
    });
}

async function aggregateOnlinePresence(db, admin, nowMs) {
    const now = Number(nowMs) || Date.now();
    const cutoff = admin.firestore.Timestamp.fromMillis(now - ONLINE_MS);
    const futureEnd = admin.firestore.Timestamp.fromMillis(now + FUTURE_SKEW_MS);
    // count() bills about one read per 1,000 matches, not one read per doc.
    const agg = await db.collection('presence')
        .where('lastSeen', '>', cutoff)
        .where('lastSeen', '<=', futureEnd)
        .count()
        .get();
    const count = agg.data().count;
    const ref = db.collection('stats').doc('online');
    const existing = await ref.get();
    const prev = existing.exists ? (existing.data() || {}) : null;
    const prevAt = prev ? (millisOf(prev.updatedAt) || Number(prev.updatedAtMs) || 0) : 0;
    const prevCount = prev ? prev.count : null;
    let wrote = false;
    if (shouldWriteOnline(prevCount, count, prevAt, now, !!(prev && prev.seen))) {
        const payload = {
            count: count,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAtMs: now,
        };
        if (prev && prev.seen) payload.seen = admin.firestore.FieldValue.delete();
        await ref.set(payload, { merge: true });
        wrote = true;
    }
    try {
        const staleBefore = admin.firestore.Timestamp.fromMillis(now - 24 * 60 * 60 * 1000);
        const stale = await db.collection('presence')
            .where('lastSeen', '<', staleBefore)
            .orderBy('lastSeen', 'asc')
            .limit(100)
            .get();
        if (!stale.empty) {
            const batch = db.batch();
            stale.forEach(function (doc) { batch.delete(doc.ref); });
            await batch.commit();
        }
    } catch (err) {
        console.warn('[presence] stale cleanup skipped', err && err.message);
    }
    return { wrote: wrote, count: count };
}

module.exports = {
    SHARD_COUNT: SHARD_COUNT,
    ONLINE_MS: ONLINE_MS,
    PRESENCE_WRITE_MS: PRESENCE_WRITE_MS,
    PRESENCE_LEADER_STALE_MS: PRESENCE_LEADER_STALE_MS,
    ONLINE_KEEPALIVE_MS: ONLINE_KEEPALIVE_MS,
    ONLINE_FRESH_MS: ONLINE_FRESH_MS,
    TYPING_REFRESH_MS: TYPING_REFRESH_MS,
    COMMUNITY_STATS_MS: COMMUNITY_STATS_MS,
    shardIndex: shardIndex,
    millisOf: millisOf,
    countOnline: countOnline,
    shouldWriteOnline: shouldWriteOnline,
    claimPresenceLeader: claimPresenceLeader,
    presenceWritePlan: presenceWritePlan,
    typingDecision: typingDecision,
    shouldReadCommunityStats: shouldReadCommunityStats,
    planChatFold: planChatFold,
    favorCycleKey: favorCycleKey,
    favorShardFields: favorShardFields,
    planFavorDeltas: planFavorDeltas,
    foldChatCounter: foldChatCounter,
    foldFavorCounters: foldFavorCounters,
    aggregateOnlinePresence: aggregateOnlinePresence,
};
