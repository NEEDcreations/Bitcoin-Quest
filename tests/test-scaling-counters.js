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
    const count = scaling.countOnline([
        { id: 'aaa', lastSeenMs: now - 60 * 1000 },
        { id: 'bbb', lastSeenMs: now - 4 * 60 * 1000 },
        { id: 'ccc', lastSeenMs: now - 20 * 60 * 1000 },
        { id: 'bad id', lastSeenMs: now },
        { id: 'ddd', lastSeenMs: now + scaling.ONLINE_MS },
    ], now);
    assert.strictEqual(count, 1);
});

test('unchanged online count skips the write until the keepalive', () => {
    assert.strictEqual(scaling.shouldWriteOnline(2, 2, now - 60 * 1000, now, false), false);
    assert.strictEqual(scaling.shouldWriteOnline(2, 3, now, now, false), true);
    assert.strictEqual(scaling.shouldWriteOnline(2, 2, now - scaling.ONLINE_KEEPALIVE_MS - 1, now, false), true);
    assert.strictEqual(scaling.shouldWriteOnline(null, 2, 0, now, false), true);
    assert.strictEqual(scaling.shouldWriteOnline(2, 2, now, now, true), true);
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

test('favor shard fields increment without reading the shard', () => {
    assert.deepStrictEqual(scaling.favorShardFields('cycle_a', 10000), ['era', 'w_cycle_a', 'target_10000']);
    assert.deepStrictEqual(scaling.favorShardFields('cycle_b', 20000), ['era', 'w_cycle_b', 'target_20000']);
});

test('favor fold adds only new shard growth and ignores a closed window', () => {
    const shard = { era: 3, w_cycle_a: 3, target_10000: 3 };
    const open = scaling.planFavorDeltas([shard], null, 'cycle_a');
    assert.strictEqual(open.eraDelta, 3);
    assert.strictEqual(open.windowDelta, 3);
    assert.strictEqual(open.targetDeltas.target_10000, 3);
    const again = scaling.planFavorDeltas([shard], open.nextApplied, 'cycle_a');
    assert.strictEqual(again.eraDelta, 0);
    assert.strictEqual(again.windowDelta, 0);
    assert.deepStrictEqual(again.targetDeltas, {});
    const next = scaling.planFavorDeltas([Object.assign({}, shard, { era: 4, w_cycle_b: 1, target_20000: 1 })], again.nextApplied, 'cycle_b');
    assert.strictEqual(next.eraDelta, 1);
    assert.strictEqual(next.windowDelta, 1);
    assert.strictEqual(next.targetDeltas.target_20000, 1);
    assert.strictEqual(next.targetDeltas.target_10000, undefined);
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
    assert.ok(messaging.includes('function _onlineAllowed()'));
    assert.ok(messaging.includes('visibilityState'));
    assert.ok(!messaging.includes('function startUnreadPolling'));
    assert.ok(!messaging.includes('data.seen'));
    assert.ok(!chat.includes(".where('lastSeen'"));
    assert.ok(!chat.includes("chatMessages: firebase.firestore.FieldValue.increment(1)"));
    assert.ok(chat.includes('TYPING_REFRESH_MS'));
    assert.ok(chat.includes("collection('typers')"));
    assert.ok(!chat.includes("entry['typing.' + uid]"));
    assert.ok(chat.includes('function refreshClosedChatBadge()'));
    assert.ok(chat.includes('function _gcStopTyping()'));
    assert.ok(!features.includes("_communityStatsUnsub = db.collection('stats').doc('global').onSnapshot"));
    assert.ok(features.includes("doc('global').get()"));
    assert.ok(features.includes('visibilityState'));
    assert.ok(!favor.includes('totalHashes: admin.firestore.FieldValue.increment(1)'));
    assert.ok(favor.includes('favorShardFields'));
    assert.ok(!favor.includes('planFavorShard'));
    assert.ok(!favor.includes('runTransaction(async function (t) {\n      const shardSnap'));
    assert.ok(index.includes('exports.aggregateOnlinePresence'));
    assert.ok(index.includes('exports.foldChatCounter'));
    assert.ok(index.includes('foldFavorCounters'));
    assert.ok(!index.slice(index.indexOf('exports.onChatMessageCreated'), index.indexOf('function _pushUidOk')).includes("doc('global').set"));
});

test('DM badge sums unread counters from the listener and does not poll', () => {
    const notes = read('notifications.js');
    const start = notes.indexOf('function startDMListener');
    const body = notes.slice(start, notes.indexOf('function checkUnreadDMsOnce'));
    assert.ok(body.includes("orderBy('lastMessageTime', 'desc')"));
    assert.ok(body.includes('.limit(50)'));
    assert.ok(!body.includes('86400000'));
    assert.ok(!body.includes('_dmRefreshTimer'));
    assert.ok(body.includes("unread += Number(d['unread_' + uid]) || 0"));
    const rules = read('firestore.rules');
    const presence = rules.slice(rules.indexOf('match /presence/{userId}'), rules.indexOf('GLOBAL CHAT META'));
    assert.ok(presence.includes('allow get: if true'));
    assert.ok(presence.includes('allow list: if false'));
    assert.ok(rules.includes('match /typers/{uid}'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
