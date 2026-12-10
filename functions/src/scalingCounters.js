'use strict';

// Pure planning for the scaling counters. Cloud Functions in index.js and
// satoshiFavor.js perform the writes. Clients must not scan presence, and
// hash/chat increments must not land on the documents every open tab listens to.
//
// Windows match the client:
//   online count  — lastSeen within 3 minutes (the old presence poll)
//   away / last seen — lastSeen within 15 minutes (messaging.js awayThreshold)
// A hidden tab stops heartbeats, so it ages out of the count on that same window.

const SHARD_COUNT = 20;
const ONLINE_MS = 3 * 60 * 1000;
const SEEN_MS = 15 * 60 * 1000;
const SEEN_CAP = 2000;
const PRESENCE_WRITE_MS = 60 * 1000;
const PRESENCE_LEADER_STALE_MS = 90 * 1000;
const ONLINE_KEEPALIVE_MS = 4 * 60 * 1000;
const ONLINE_FRESH_MS = 8 * 60 * 1000;
const TYPING_REFRESH_MS = 4000;
const COMMUNITY_STATS_MS = 3 * 60 * 1000;
const FUTURE_SKEW_MS = 60 * 1000;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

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

function summarizePresence(rows, nowMs) {
    const now = Number(nowMs) || 0;
    const onlineCut = now - ONLINE_MS;
    const seenCut = now - SEEN_MS;
    const fresh = [];
    let count = 0;
    (rows || []).forEach(function (row) {
        if (!row || !UID_RE.test(String(row.id || ''))) return;
        const ms = Number(row.lastSeenMs) || 0;
        if (!ms || ms > now + FUTURE_SKEW_MS) return;
        if (ms <= seenCut) return;
        fresh.push({ id: String(row.id), ms: ms });
        if (ms > onlineCut) count++;
    });
    fresh.sort(function (a, b) { return b.ms - a.ms; });
    const seen = {};
    const cap = Math.min(fresh.length, SEEN_CAP);
    for (let i = 0; i < cap; i++) seen[fresh[i].id] = fresh[i].ms;
    return { count: count, seen: seen, capped: fresh.length > SEEN_CAP };
}

function seenEqual(a, b) {
    const left = a && typeof a === 'object' ? a : {};
    const right = b && typeof b === 'object' ? b : {};
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (let i = 0; i < keys.length; i++) {
        if (left[keys[i]] !== right[keys[i]]) return false;
    }
    return true;
}

function shouldWriteOnline(prev, next, prevAt, now) {
    if (!next) return false;
    if (!prev) return true;
    if ((Number(prev.count) || 0) !== next.count) return true;
    if (!seenEqual(prev.seen, next.seen)) return true;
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

function planFavorShard(prev, cycleId, target) {
    const cycle = String(cycleId || '');
    const prevDoc = prev && typeof prev === 'object' ? prev : {};
    const same = !!(cycle && prevDoc.windowId === cycle);
    const next = {
        era: (Number(prevDoc.era) || 0) + 1,
        windowId: cycle,
        window: same ? (Number(prevDoc.window) || 0) + 1 : 1,
    };
    const targetKey = target == null || String(target) === '' ? '' : ('target_' + String(target));
    Object.keys(prevDoc).forEach(function (key) {
        if (key.indexOf('target_') === 0 && key !== targetKey) next[key] = Number(prevDoc[key]) || 0;
    });
    if (targetKey) next[targetKey] = (Number(prevDoc[targetKey]) || 0) + 1;
    return next;
}

function planFavorFold(shards, rollup, state) {
    const current = state && typeof state === 'object' ? state : {};
    const cycle = current.currentCycleId ? String(current.currentCycleId) : '';
    const stored = rollup && typeof rollup === 'object' ? rollup : null;
    const first = !stored || typeof stored.eraBase !== 'number';
    const eraBase = first ? (Number(current.eraHashes) || 0) : stored.eraBase;
    let windowBase = 0;
    if (first) {
        windowBase = current.favorActive ? (Number(current.totalHashes) || 0) : 0;
    } else if (stored.windowBaseCycle === cycle) {
        windowBase = Number(stored.windowBase) || 0;
    }
    let eraAdd = 0;
    let windowAdd = 0;
    const targetTotals = {};
    (shards || []).forEach(function (shard) {
        if (!shard) return;
        eraAdd += Number(shard.era) || 0;
        if (cycle && shard.windowId === cycle) windowAdd += Number(shard.window) || 0;
        Object.keys(shard).forEach(function (key) {
            if (key.indexOf('target_') !== 0) return;
            targetTotals[key] = (targetTotals[key] || 0) + (Number(shard[key]) || 0);
        });
    });
    const applied = stored && stored.appliedTargets && typeof stored.appliedTargets === 'object'
        ? stored.appliedTargets
        : {};
    const targetDeltas = {};
    Object.keys(targetTotals).forEach(function (key) {
        const delta = targetTotals[key] - (Number(applied[key]) || 0);
        if (delta > 0) targetDeltas[key] = delta;
    });
    const favorActive = current.favorActive === true;
    return {
        eraHashes: eraBase + eraAdd,
        totalHashes: favorActive ? (windowBase + windowAdd) : (Number(current.totalHashes) || 0),
        writeTotal: favorActive,
        targetDeltas: targetDeltas,
        rollup: {
            eraBase: eraBase,
            windowBase: windowBase,
            windowBaseCycle: cycle,
            appliedTargets: Object.assign({}, applied, targetTotals),
        },
    };
}

function favorCurrentPatch(state, plan) {
    if (!state || !plan) return null;
    const patch = {};
    if ((Number(state.eraHashes) || 0) !== plan.eraHashes) patch.eraHashes = plan.eraHashes;
    if (plan.writeTotal && (Number(state.totalHashes) || 0) !== plan.totalHashes) patch.totalHashes = plan.totalHashes;
    return Object.keys(patch).length ? patch : null;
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
        const plan = planFavorFold(shards, rollup, state);
        const patch = favorCurrentPatch(state, plan);
        if (patch) t.update(stateRef, patch);
        const deltaKeys = Object.keys(plan.targetDeltas);
        if (deltaKeys.length) {
            const diffPatch = {};
            deltaKeys.forEach(function (key) {
                diffPatch[key] = admin.firestore.FieldValue.increment(plan.targetDeltas[key]);
            });
            t.set(diffRef, diffPatch, { merge: true });
        }
        t.set(rollupRef, plan.rollup, { merge: true });
        return { folded: true, patched: !!patch, targets: deltaKeys.length };
    });
}

async function aggregateOnlinePresence(db, admin, nowMs) {
    const now = Number(nowMs) || Date.now();
    const cutoff = admin.firestore.Timestamp.fromMillis(now - SEEN_MS);
    const snap = await db.collection('presence').where('lastSeen', '>', cutoff).get();
    const rows = [];
    snap.forEach(function (doc) {
        const data = doc.data() || {};
        rows.push({ id: doc.id, lastSeenMs: millisOf(data.lastSeen) });
    });
    const summary = summarizePresence(rows, now);
    const ref = db.collection('stats').doc('online');
    const existing = await ref.get();
    const prev = existing.exists ? (existing.data() || {}) : null;
    const prevAt = prev ? (millisOf(prev.updatedAt) || Number(prev.updatedAtMs) || 0) : 0;
    let wrote = false;
    if (shouldWriteOnline(prev, summary, prevAt, now)) {
        await ref.set({
            count: summary.count,
            seen: summary.seen,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAtMs: now,
        });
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
    return { wrote: wrote, count: summary.count, seen: Object.keys(summary.seen).length };
}

module.exports = {
    SHARD_COUNT: SHARD_COUNT,
    ONLINE_MS: ONLINE_MS,
    SEEN_MS: SEEN_MS,
    SEEN_CAP: SEEN_CAP,
    PRESENCE_WRITE_MS: PRESENCE_WRITE_MS,
    PRESENCE_LEADER_STALE_MS: PRESENCE_LEADER_STALE_MS,
    ONLINE_KEEPALIVE_MS: ONLINE_KEEPALIVE_MS,
    ONLINE_FRESH_MS: ONLINE_FRESH_MS,
    TYPING_REFRESH_MS: TYPING_REFRESH_MS,
    COMMUNITY_STATS_MS: COMMUNITY_STATS_MS,
    shardIndex: shardIndex,
    millisOf: millisOf,
    summarizePresence: summarizePresence,
    seenEqual: seenEqual,
    shouldWriteOnline: shouldWriteOnline,
    claimPresenceLeader: claimPresenceLeader,
    presenceWritePlan: presenceWritePlan,
    typingDecision: typingDecision,
    shouldReadCommunityStats: shouldReadCommunityStats,
    planChatFold: planChatFold,
    planFavorShard: planFavorShard,
    planFavorFold: planFavorFold,
    favorCurrentPatch: favorCurrentPatch,
    foldChatCounter: foldChatCounter,
    foldFavorCounters: foldFavorCounters,
    aggregateOnlinePresence: aggregateOnlinePresence,
};
