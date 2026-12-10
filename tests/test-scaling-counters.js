// Scaling counters: online presence, chat shards, Favor hash shards, typing gate.
// Locks the cost fixes without changing reward amounts or claim rules.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const scaling = require('../functions/src/scalingCounters');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        console.log('✅ ' + name);
        passed++;
    } catch (err) {
        console.log('❌ ' + name + ': ' + err.message);
        failed++;
    }
}

function read(rel) {
    return fs.readFileSync(path.join(root, rel), 'utf8');
}

const now = 1_700_000_000_000;

test('online count uses a 3 minute window and ignores stale rows', () => {
    const summary = scaling.summarizePresence([
        { id: 'aaa', lastSeenMs: now - 60 * 1000 },
        { id: 'bbb', lastSeenMs: now - 4 * 60 * 1000 },
        { id: 'ccc', lastSeenMs: now - 20 * 60 * 1000 },
        { id: 'bad id', lastSeenMs: now },
        { id: 'ddd', lastSeenMs: now + scaling.ONLINE_MS },
    ], now);
    assert.strictEqual(summary.count, 1);
    assert.strictEqual(summary.seen.aaa, now - 60 * 1000);
    assert.strictEqual(summary.seen.bbb, now - 4 * 60 * 1000);
    assert.strictEqual(summary.seen.ccc, undefined);
    assert.strictEqual(summary.seen.ddd, undefined);
});

test('unchanged online snapshots skip the write until the keepalive', () => {
    const next = { count: 2, seen: { aaa: 5, bbb: 4 } };
    const prev = { count: 2, seen: { bbb: 4, aaa: 5 } };
    assert.strictEqual(scaling.shouldWriteOnline(prev, next, now - 60 * 1000, now), false);
    assert.strictEqual(scaling.shouldWriteOnline(prev, { count: 3, seen: next.seen }, now, now), true);
    assert.strictEqual(scaling.shouldWriteOnline(prev, next, now - scaling.ONLINE_KEEPALIVE_MS - 1, now), true);
    assert.strictEqual(scaling.shouldWriteOnline(null, next, 0, now), true);
});

test('only one visible tab claims the presence write', () => {
    const first = scaling.claimPresenceLeader(null, 'tabA', now);
    assert.strictEqual(first.mine, true);
    const other = scaling.claimPresenceLeader(first.next, 'tabB', now + 1000);
    assert.strictEqual(other.mine, false);
    const expired = scaling.claimPresenceLeader(first.next, 'tabB', now + scaling.PRESENCE_LEADER_STALE_MS + 1);
    assert.strictEqual(expired.mine, true);
    assert.strictEqual(expired.next.tab, 'tabB');
});

test('hidden, anonymous, and opted-out tabs do not write presence', () => {
    assert.deepStrictEqual(scaling.presenceWritePlan({
        hidden: true, signedIn: true, statusOn: true, leader: true,
    }), { write: false, clear: false });
    assert.deepStrictEqual(scaling.presenceWritePlan({
        signedIn: true, anonymous: true, statusOn: true, leader: true,
    }), { write: false, clear: false });
    assert.deepStrictEqual(scaling.presenceWritePlan({
        signedIn: true, statusOn: false, leader: true, alreadyCleared: false,
    }), { write: false, clear: true });
    assert.deepStrictEqual(scaling.presenceWritePlan({
        signedIn: true, statusOn: false, leader: true, alreadyCleared: true,
    }), { write: false, clear: false });
    assert.deepStrictEqual(scaling.presenceWritePlan({
        signedIn: true, statusOn: true, leader: false,
    }), { write: false, clear: false });
    assert.deepStrictEqual(scaling.presenceWritePlan({
        signedIn: true, statusOn: true, leader: true,
    }), { write: true, clear: false });
});

test('typing writes on the edge and then at most every 4 seconds', () => {
    const start = scaling.typingDecision({ on: false, at: 0 }, true, now, false);
    assert.strictEqual(start.write, true);
    const held = scaling.typingDecision(start.next, true, now + 1000, false);
    assert.strictEqual(held.write, false);
    const refresh = scaling.typingDecision(start.next, true, now + scaling.TYPING_REFRESH_MS, false);
    assert.strictEqual(refresh.write, true);
    const clear = scaling.typingDecision(refresh.next, false, now + 9000, false);
    assert.strictEqual(clear.write, true);
    const again = scaling.typingDecision(clear.next, false, now + 10000, false);
    assert.strictEqual(again.write, false);
    const hidden = scaling.typingDecision({ on: false, at: 0 }, true, now, true);
    assert.strictEqual(hidden.write, false);
});

test('community stats are not read while the tab is hidden', () => {
    assert.strictEqual(scaling.shouldReadCommunityStats(true, 0, now), false);
    assert.strictEqual(scaling.shouldReadCommunityStats(false, 0, now), true);
    assert.strictEqual(scaling.shouldReadCommunityStats(false, now - 1000, now), false);
    assert.strictEqual(scaling.shouldReadCommunityStats(false, now - scaling.COMMUNITY_STATS_MS, now), true);
});

test('chat fold adds only new shard counts', () => {
    const first = scaling.planChatFold([2, 0, 5], []);
    assert.strictEqual(first.delta, 7);
    const again = scaling.planChatFold([2, 1, 5], first.applied);
    assert.strictEqual(again.delta, 1);
    const same = scaling.planChatFold(again.applied, again.applied);
    assert.strictEqual(same.delta, 0);
});

test('favor shards reset the window count on a new cycle and keep era', () => {
    const first = scaling.planFavorShard(null, 'cycle_a', 10000);
    assert.strictEqual(first.era, 1);
    assert.strictEqual(first.window, 1);
    assert.strictEqual(first.target_10000, 1);
    const more = scaling.planFavorShard(first, 'cycle_a', 10000);
    assert.strictEqual(more.era, 2);
    assert.strictEqual(more.window, 2);
    assert.strictEqual(more.target_10000, 2);
    const nextCycle = scaling.planFavorShard(more, 'cycle_b', 20000);
    assert.strictEqual(nextCycle.era, 3);
    assert.strictEqual(nextCycle.window, 1);
    assert.strictEqual(nextCycle.windowId, 'cycle_b');
    assert.strictEqual(nextCycle.target_10000, 2);
    assert.strictEqual(nextCycle.target_20000, 1);
});

test('favor fold keeps history and does not restore a closed window', () => {
    const shard = scaling.planFavorShard(null, 'cycle_a', 10000);
    const open = scaling.planFavorFold([shard], null, {
        favorActive: true, currentCycleId: 'cycle_a', eraHashes: 40, totalHashes: 9,
    });
    assert.strictEqual(open.eraHashes, 41);
    assert.strictEqual(open.totalHashes, 10);
    assert.strictEqual(open.writeTotal, true);
    assert.strictEqual(open.targetDeltas.target_10000, 1);
    const closed = scaling.planFavorFold([shard], open.rollup, {
        favorActive: false, currentCycleId: 'cycle_a', eraHashes: 41, totalHashes: 0,
    });
    assert.strictEqual(closed.writeTotal, false);
    assert.strictEqual(closed.totalHashes, 0);
    assert.strictEqual(closed.eraHashes, 41);
    assert.deepStrictEqual(closed.targetDeltas, {});
    const reopened = scaling.planFavorFold([shard], closed.rollup, {
        favorActive: true, currentCycleId: 'cycle_b', eraHashes: 41, totalHashes: 0,
    });
    assert.strictEqual(reopened.totalHashes, 0);
    assert.strictEqual(reopened.eraHashes, 41);
});

test('the client does not list presence or listen to stats/global', () => {
    const messaging = read('messaging.js');
    const chat = read('global-chat.js');
    const features = read('features.js');
    const favor = read('functions/src/satoshiFavor.js');
    const index = read('functions/index.js');
    assert.ok(!messaging.includes('isOnline:'));
    assert.ok(messaging.includes("collection('presence').doc(uid).set"));
    assert.ok(messaging.includes("collection('stats').doc('online')"));
    assert.ok(messaging.includes('visibilityState'));
    assert.ok(messaging.includes('function startUnreadPolling() {}'));
    assert.ok(messaging.includes('function checkUnreadCount() {}'));
    assert.ok(!chat.includes(".where('lastSeen'"));
    assert.ok(!chat.includes("chatMessages: firebase.firestore.FieldValue.increment(1)"));
    assert.ok(chat.includes('TYPING_REFRESH_MS'));
    assert.ok(chat.includes("entry['typing.' + uid]"));
    assert.ok(chat.includes('function _gcStopTyping()'));
    assert.ok(!features.includes("_communityStatsUnsub = db.collection('stats').doc('global').onSnapshot"));
    assert.ok(features.includes("doc('global').get()"));
    assert.ok(features.includes('visibilityState'));
    assert.ok(!favor.includes('totalHashes: admin.firestore.FieldValue.increment(1)'));
    assert.ok(favor.includes('planFavorShard'));
    assert.ok(index.includes('exports.aggregateOnlinePresence'));
    assert.ok(index.includes('exports.foldChatCounter'));
    assert.ok(index.includes('foldFavorCounters'));
    assert.ok(!index.slice(index.indexOf('exports.onChatMessageCreated'), index.indexOf('function _pushUidOk')).includes("doc('global').set"));
});

test('DM badge sums unread counters from the listener and does not poll', () => {
    const notes = read('notifications.js');
    const start = notes.indexOf('function startDMListener');
    const body = notes.slice(start, notes.indexOf('function checkUnreadDMsOnce'));
    assert.ok(body.includes("unread += Number(d['unread_' + uid]) || 0"));
    assert.ok(!body.includes('lastRead_'));
    const messaging = read('messaging.js');
    assert.ok(!messaging.includes('unreadPollInterval)'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
