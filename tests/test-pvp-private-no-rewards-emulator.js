#!/usr/bin/env node
// Private PvP rooms: no rewards (Phil, Nov 18 "no XP" and Dec 3 "no rewards"),
// ranked still counts on the PvP leaderboard (Phil, Dec 20), and the
// win-trading guard: only the first 3 ranked private matches per pair per
// reward day count; later ones are played as unranked.
// Runs the real functions (pvpCreateMatch, room handlers, onPvpMatchFinished)
// against the Firestore + Auth emulators.
// Run: node tests/test-pvp-private-no-rewards-emulator.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    cfg.emulators = cfg.emulators || {};
    // Never 8085 (default; other reviewers use it).
    const port = Number(process.env.PVP_EMU_PORT) || 8097;
    cfg.emulators.firestore = Object.assign({}, cfg.emulators.firestore, { port: port });
    cfg.emulators.auth = Object.assign({}, cfg.emulators.auth, { port: port + 1001 });
    const cfgPath = path.join('/tmp', 'firebase-pvp-norewards-' + port + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const child = spawnSync('npx', ['--yes', 'firebase-tools', 'emulators:exec', '--config', cfgPath, '--only', 'firestore,auth',
        '--project', 'demo-pvp-norewards', 'node tests/test-pvp-private-no-rewards-emulator.js'], {
        cwd: root, stdio: 'inherit', env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: process.env.GCLOUD_PROJECT || 'demo-pvp-norewards', storageBucket: 'demo-pvp-norewards.appspot.com' });
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9098';
require('./totp-emulator-auth');
const admin = require('../functions/node_modules/firebase-admin');
const fns = require('../functions/index.js');
const rooms = require('../functions/src/pvpPrivateRooms');
const { offsetDateKey } = require('../functions/src/offsetDay');
const db = admin.firestore();

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

// Rooms are admin-testable before Jan 3, so every test player carries the admin claim.
function ctx(uid) {
    return { auth: { uid: uid, token: { admin: true, firebase: { sign_in_provider: 'password' }, auth_time: Math.floor(Date.now() / 1000) } }, app: { appId: 'test' } };
}
const PLAYERS = ['hostA', 'oppB', 'oppC', 'pubA', 'pubB', 'swapA', 'swapB', 'concA', 'concB', 'dayA', 'dayB', 'bdgA', 'bdgB', 'bdgC', 'tixA', 'tixB'];
async function seed() {
    for (const uid of PLAYERS) {
        // A phone sign-in on record, so awardBadge's guest gate treats them as signed in.
        try { await admin.auth().createUser({ uid: uid, email: uid + '@example.test', emailVerified: true, phoneNumber: '+1555' + String(1000000 + PLAYERS.indexOf(uid)).slice(0, 7) }); } catch (e) { if (e.code !== 'auth/uid-already-exists') throw e; }
        await db.collection('users').doc(uid).set({ signInLinks: ['nostr'], username: 'Player' + uid, points: 100, weeklyXP: 100, monthlyXP: 100, orangeTickets: 0 });
    }
}
async function user(uid) { return (await db.collection('users').doc(uid).get()).data() || {}; }

async function openRoom(host, members, ranked) {
    const r = await fns.pvpRoomCreate.run({ ranked: ranked === true }, ctx(host));
    for (const m of members) await fns.pvpRoomJoin.run({ code: r.code, name: 'P' + m }, ctx(m));
    if (ranked) {
        await fns.pvpRoomSetMode.run({ roomId: r.roomId, ranked: true }, ctx(host)).catch(function () {});
        const ids = [host].concat(members);
        for (const u of ids) await fns.pvpRoomAgreeMode.run({ roomId: r.roomId, agree: true, ranked: true }, ctx(u));
    }
    return r.roomId;
}

// p1 waits in the room lobby, p2 creates the match.
async function roomMatch(roomId, p1, p2) {
    await fns.pvpRoomReady.run({ roomId: roomId, ready: true, name: 'P' + p1 }, ctx(p1));
    const res = await fns.pvpCreateMatch.run({ lobbyDocId: p1, roomId: roomId, player2: { name: 'P' + p2 } }, ctx(p2));
    const matchId = res && (res.matchId || res.id);
    assert.ok(matchId, 'match id returned: ' + JSON.stringify(res));
    return matchId;
}
async function publicMatch(p1, p2) {
    await db.collection('pvp_lobby').doc(p1).set({ uid: p1, name: 'P' + p1, status: 'waiting', createdAt: admin.firestore.FieldValue.serverTimestamp(), lastSeen: Date.now() });
    const res = await fns.pvpCreateMatch.run({ lobbyDocId: p1, player2: { name: 'P' + p2 } }, ctx(p2));
    const matchId = res && (res.matchId || res.id);
    assert.ok(matchId, 'public match id: ' + JSON.stringify(res));
    return matchId;
}
async function key(matchId) { return (await db.collection('pvp_answer_keys').doc(matchId).get()).data() || {}; }
async function match(matchId) { return (await db.collection('pvp_matches').doc(matchId).get()).data() || {}; }

function snapOf(id, data) { return { id: id, data: function () { return data; }, exists: true }; }
async function finish(matchId, how, winnerKey, forfeitedBy) {
    const before = await match(matchId);
    const after = JSON.parse(JSON.stringify(before));
    const wins = function (n) { const a = []; for (let i = 0; i < 5; i++) a.push({ answered: true, won: i < n }); return a; };
    if (how === 'finished') {
        after.status = 'finished';
        after.player1.answers = wins(winnerKey === 'draw' ? 2 : (winnerKey === 'player1' ? 3 : 1));
        after.player2.answers = wins(winnerKey === 'draw' ? 2 : (winnerKey === 'player2' ? 3 : 1));
        after.player1.roundWins = after.player1.answers.filter(function (a) { return a.won; }).length;
        after.player2.roundWins = after.player2.answers.filter(function (a) { return a.won; }).length;
        after.player1.score = after.player1.roundWins * 100;
        after.player2.score = after.player2.roundWins * 100;
    } else {
        after.status = 'forfeit';
        after.forfeitedBy = forfeitedBy;
        after.forfeitReason = 'manual_leave';
        // the other player is ahead, so the forfeit is a win for them
        const other = forfeitedBy === before.player1.uid ? 'player2' : 'player1';
        after[other].answers = wins(2);
        after[forfeitedBy === before.player1.uid ? 'player1' : 'player2'].answers = wins(0);
    }
    await db.collection('pvp_matches').doc(matchId).set(after);
    await fns.onPvpMatchFinished.run({ data: { before: snapOf(matchId, before), after: snapOf(matchId, after) }, params: { matchId: matchId } });
    // settle writes rewards; wait briefly for it
    for (let i = 0; i < 40; i++) {
        const m = await match(matchId);
        if (m.rewardsGranted === true) break;
        await new Promise(function (r) { setTimeout(r, 100); });
    }
    return match(matchId);
}
async function shouts(matchId) {
    const all = await db.collection('global_chat').get();
    return all.docs.filter(function (d) { return d.id.indexOf(matchId) !== -1 || String((d.data() || {}).text || '').indexOf(matchId) !== -1; }).length;
}
function sideKey(m, uid) { return m.player1.uid === uid ? 'player1' : 'player2'; }

async function snapshotUsers(uids) {
    const out = {};
    for (const u of uids) out[u] = await user(u);
    return out;
}
function rewardFields(u) {
    return { points: u.points || 0, weeklyXP: u.weeklyXP || 0, monthlyXP: u.monthlyXP || 0, orangeTickets: u.orangeTickets || 0,
        pvpPlayed: u.pvpPlayed || 0, badges: JSON.stringify(u.badges || u.earnedBadges || null) };
}

async function expectNoRewards(label, uids, before) {
    for (const u of uids) {
        const a = rewardFields(await user(u));
        const b = rewardFields(before[u]);
        assert.deepStrictEqual(a, b, label + ': ' + u + ' got a reward or badge credit');
    }
}

let roomRanked, roomUnranked;

test('setup', async function () {
    await seed();
    roomRanked = await openRoom('hostA', ['oppB', 'oppC'], true);
    roomUnranked = await openRoom('oppC', ['hostA', 'oppB'], false);
});

test('ranked private settle: counted on the leaderboard, but no XP, tickets, pvpPlayed or badges', async function () {
    const before = await snapshotUsers(['hostA', 'oppB']);
    const id = await roomMatch(roomRanked, 'hostA', 'oppB');
    const k = await key(id);
    assert.strictEqual(k.privateRanked, true, 'ranked stamp');
    assert.strictEqual(k.guestStamp && k.guestStamp.guestMatch, false, 'signed-in match');
    const m = await finish(id, 'finished', sideKey(await match(id), 'hostA'));
    assert.strictEqual(m.rewardsGranted, true);
    await expectNoRewards('ranked settle', ['hostA', 'oppB'], before);
    const w = await user('hostA'), l = await user('oppB');
    assert.strictEqual(w.pvpWins || 0, (before.hostA.pvpWins || 0) + 1, 'ranked private win counts');
    assert.strictEqual(l.pvpLosses || 0, (before.oppB.pvpLosses || 0) + 1, 'ranked private loss counts');
    assert.strictEqual(w.pvpWinStreak || 0, (before.hostA.pvpWinStreak || 0) + 1, 'ranked private streak counts');
    for (const uid of ['hostA', 'oppB']) {
        const r = m.rewards && m.rewards[uid];
        if (r) { assert.strictEqual(r.points || 0, 0); assert.strictEqual(r.tickets || 0, 0); }
    }
});

test('ranked private forfeit: counted on the leaderboard, no rewards', async function () {
    const before = await snapshotUsers(['hostA', 'oppB']);
    const id = await roomMatch(roomRanked, 'oppB', 'hostA');
    assert.strictEqual((await key(id)).privateRanked, true);
    await finish(id, 'forfeit', null, 'oppB');
    await expectNoRewards('ranked forfeit', ['hostA', 'oppB'], before);
    assert.strictEqual((await user('hostA')).pvpWins || 0, (before.hostA.pvpWins || 0) + 1, 'forfeit win counts when ranked');
});

test('unranked private settle and forfeit: no rewards and nothing on the leaderboard', async function () {
    for (const how of ['finished', 'forfeit']) {
        const before = await snapshotUsers(['oppC', 'hostA']);
        const id = await roomMatch(roomUnranked, 'oppC', 'hostA');
        const k = await key(id);
        assert.ok(k.privateRoomId, 'private stamp');
        assert.strictEqual(k.privateRanked, false);
        await finish(id, how, sideKey(await match(id), 'hostA'), 'oppC');
        await expectNoRewards('unranked ' + how, ['oppC', 'hostA'], before);
        for (const u of ['oppC', 'hostA']) {
            const a = await user(u);
            assert.strictEqual(a.pvpWins || 0, before[u].pvpWins || 0, how + ' unranked wins');
            assert.strictEqual(a.pvpLosses || 0, before[u].pvpLosses || 0, how + ' unranked losses');
            assert.strictEqual(a.pvpWinStreak || 0, before[u].pvpWinStreak || 0, how + ' unranked streak');
        }
    }
});

test('public matches are unchanged: XP, win ticket, pvpPlayed, W/L, and no private stamps', async function () {
    for (const how of ['finished', 'forfeit']) {
        const before = await snapshotUsers(['pubA', 'pubB']);
        const id = await publicMatch('pubA', 'pubB');
        const k = await key(id);
        assert.ok(!k.privateRoomId && !('privateRanked' in k) && !('privatePairCapped' in k), 'no private stamp on public matches');
        const m0 = await match(id);
        assert.ok(!('privateRoomId' in m0) && !('privateRanked' in m0));
        const winner = 'pubA';
        const m = await finish(id, how, sideKey(m0, winner), 'pubB');
        const w = await user(winner);
        assert.ok((w.points || 0) > (before[winner].points || 0), how + ': public win still gives XP');
        assert.strictEqual(w.pvpWins || 0, (before[winner].pvpWins || 0) + 1, how + ': public win counts');
        assert.ok((w.pvpPlayed || 0) > (before[winner].pvpPlayed || 0), how + ': public pvpPlayed counted');
        assert.strictEqual(m.rewardsGranted, true);
    }
    const a = await user('pubA');
    assert.ok((a.orangeTickets || 0) >= 1, 'public win ticket still granted');
});

test('pair cap: matches 1-3 ranked, the 4th and later are unranked and marked pair-capped', async function () {
    const room = await openRoom('dayA', ['dayB'], true);
    const seen = [];
    for (let n = 1; n <= 5; n++) {
        const id = await roomMatch(room, n % 2 ? 'dayA' : 'dayB', n % 2 ? 'dayB' : 'dayA');
        const k = await key(id);
        seen.push([k.privateRanked === true, k.privatePairCapped === true]);
        const before = await snapshotUsers(['dayA', 'dayB']);
        await finish(id, 'finished', sideKey(await match(id), 'dayA'));
        await expectNoRewards('pair cap match ' + n, ['dayA', 'dayB'], before);
        if (n >= 4) {
            assert.strictEqual((await user('dayA')).pvpWins || 0, before.dayA.pvpWins || 0, 'match ' + n + ' not counted');
        } else {
            assert.strictEqual((await user('dayA')).pvpWins || 0, (before.dayA.pvpWins || 0) + 1, 'match ' + n + ' counted');
        }
        const m = await match(id);
        assert.strictEqual(m.privatePairCapped === true, n >= 4, 'match doc pair-cap flag ' + n);
    }
    assert.deepStrictEqual(seen, [[true, false], [true, false], [true, false], [false, true], [false, true]]);
    const docId = rooms.pairRankedDayDocId('dayA', 'dayB', offsetDateKey(Date.now()));
    const c = (await db.collection(rooms.PAIR_COUNT_COL).doc(docId).get()).data();
    assert.strictEqual(c.count, 3, 'counter stops at 3');
});

test('swapped player order uses the same pair counter', async function () {
    // dayA/dayB already used 3 today; swap who waits and who creates.
    const room = await openRoom('dayB', ['dayA'], true);
    const id = await roomMatch(room, 'dayB', 'dayA');
    const k = await key(id);
    assert.strictEqual(k.privateRanked, false);
    assert.strictEqual(k.privatePairCapped, true);
    await finish(id, 'finished', 'player1');
    assert.strictEqual(rooms.pairRankedDayDocId('dayA', 'dayB', '2027-01-10'), rooms.pairRankedDayDocId('dayB', 'dayA', '2027-01-10'));
});

test('day rollover: a previous reward day at the cap does not limit today', async function () {
    const yesterday = offsetDateKey(Date.now() - 24 * 3600 * 1000);
    await db.collection(rooms.PAIR_COUNT_COL).doc(rooms.pairRankedDayDocId('swapA', 'swapB', yesterday)).set({ count: 3, day: yesterday });
    const room = await openRoom('swapA', ['swapB'], true);
    const id = await roomMatch(room, 'swapA', 'swapB');
    const k = await key(id);
    assert.strictEqual(k.privateRanked, true, 'new reward day starts fresh');
    assert.ok(!k.privatePairCapped);
    await finish(id, 'finished', 'player1');
});

test('concurrent creates for the same pair never exceed the cap', async function () {
    const room = await openRoom('concA', ['concB'], true);
    const day = offsetDateKey(Date.now());
    const ref = db.collection(rooms.PAIR_COUNT_COL).doc(rooms.pairRankedDayDocId('concA', 'concB', day));
    await ref.set({ count: 2, day: day });
    // Two waiting entries cannot exist for one uid, so race the same create twice
    // plus a reversed attempt; the pair lock allows one live match per pair.
    await fns.pvpRoomReady.run({ roomId: room, ready: true, name: 'A' }, ctx('concA'));
    const results = await Promise.allSettled([
        fns.pvpCreateMatch.run({ lobbyDocId: 'concA', roomId: room, player2: { name: 'B' } }, ctx('concB')),
        fns.pvpCreateMatch.run({ lobbyDocId: 'concA', roomId: room, player2: { name: 'B' } }, ctx('concB')),
    ]);
    const ok = results.filter(function (r) { return r.status === 'fulfilled' && r.value && (r.value.matchId || r.value.id); });
    assert.strictEqual(ok.length, 1, 'exactly one concurrent create wins');
    const c = (await ref.get()).data();
    assert.strictEqual(c.count, 3, 'counter incremented once');
    const id = ok[0].value.matchId || ok[0].value.id;
    assert.strictEqual((await key(id)).privateRanked, true, '3rd ranked match still ranked');
    await finish(id, 'finished', 'player1');
    const id2 = await roomMatch(room, 'concB', 'concA');
    assert.strictEqual((await key(id2)).privateRanked, false, '4th is unranked');
    assert.strictEqual((await key(id2)).privatePairCapped, true);
});

async function awards(uid) {
    const snap = await db.collection('users').doc(uid).collection('badge_awards').get();
    return snap.docs.map(function (d) { return d.id; }).filter(function (id) { return id.indexOf('pvp_') === 0; }).sort();
}
async function clearDailyTickets(uids) {
    const day = offsetDateKey(Date.now());
    for (const u of uids) await db.collection('users').doc(u).collection('daily_action_counts').doc(day + '_pvp_win_ticket').delete();
}

test('OrangeTix: no win ticket from ranked or unranked private matches (settle and forfeit); public still gives one', async function () {
    const ranked = await openRoom('tixA', ['tixB'], true);
    const unranked = await openRoom('tixB', ['tixA'], false);
    for (const [room, label] of [[ranked, 'ranked'], [unranked, 'unranked']]) {
        for (const how of ['finished', 'forfeit']) {
            await clearDailyTickets(['tixA', 'tixB']);
            const before = await snapshotUsers(['tixA', 'tixB']);
            const id = await roomMatch(room, 'tixB', 'tixA'); // tixB waits, tixA creates and wins
            const m0 = await match(id);
            await finish(id, how, sideKey(m0, 'tixA'), 'tixB');
            for (const u of ['tixA', 'tixB']) {
                assert.strictEqual((await user(u)).orangeTickets || 0, before[u].orangeTickets || 0, label + ' ' + how + ': ' + u + ' got OrangeTix');
            }
            const m = await match(id);
            for (const u of ['tixA', 'tixB']) if (m.rewards && m.rewards[u]) assert.strictEqual(m.rewards[u].tickets || 0, 0, label + ' reward ticket');
        }
    }
    await clearDailyTickets(['tixA', 'tixB']);
    const before = await user('tixA');
    const pid = await publicMatch('tixB', 'tixA');
    await finish(pid, 'finished', sideKey(await match(pid), 'tixA'));
    assert.strictEqual((await user('tixA')).orangeTickets || 0, (before.orangeTickets || 0) + 1, 'public win ticket unchanged');
});

test('badges: ranked private wins raise leaderboard wins/streak but never unlock a PvP badge, even after a public match', async function () {
    const room = await openRoom('bdgA', ['bdgB'], true);
    // bdgA has 4 public wins in a row already (one short of Contender, past Hot Streak).
    await db.collection('users').doc('bdgA').set({ pvpWins: 4, pvpWinStreak: 4, pvpBestStreak: 4 }, { merge: true });
    for (let n = 0; n < 2; n++) {
        const id = await roomMatch(room, n % 2 ? 'bdgA' : 'bdgB', n % 2 ? 'bdgB' : 'bdgA');
        assert.strictEqual((await key(id)).privateRanked, true);
        await finish(id, 'finished', sideKey(await match(id), 'bdgA'));
    }
    let a = await user('bdgA');
    assert.strictEqual(a.pvpWins, 6, 'ranked private wins count on the leaderboard');
    assert.strictEqual(a.pvpWinStreak, 6, 'ranked private streak counts');
    assert.strictEqual(a.pvpBadgeWins, 4, 'badge wins frozen at the public total');
    assert.strictEqual(a.pvpBadgeBestStreak, 4);
    assert.deepStrictEqual(await awards('bdgA'), [], 'no PvP badge from ranked private wins');

    // One public match, won by bdgA: badge wins become 5 -> Contender, from public wins only.
    const pid = await publicMatch('bdgB', 'bdgA');
    await finish(pid, 'finished', sideKey(await match(pid), 'bdgA'));
    a = await user('bdgA');
    assert.strictEqual(a.pvpWins, 7);
    assert.strictEqual(a.pvpBadgeWins, 5, 'public win advances badge wins by one');
    const got = await awards('bdgA');
    assert.ok(got.indexOf('pvp_first') !== -1 && got.indexOf('pvp_5') !== -1, 'public-earned badges granted: ' + got.join(','));
    assert.strictEqual(a.pvpBadgeBestStreak, 5);
});

test('badges: a player whose only wins are ranked private gets no First Blood from a later public loss', async function () {
    const room = await openRoom('bdgC', ['bdgB'], true);
    const id = await roomMatch(room, 'bdgB', 'bdgC');
    await finish(id, 'finished', sideKey(await match(id), 'bdgC'));
    let c = await user('bdgC');
    assert.strictEqual(c.pvpWins, 1);
    assert.strictEqual(c.pvpBadgeWins, 0);
    const pid = await publicMatch('bdgB', 'bdgC');
    await finish(pid, 'finished', sideKey(await match(pid), 'bdgB')); // bdgC loses
    c = await user('bdgC');
    assert.strictEqual(c.pvpWins, 1);
    assert.strictEqual(c.pvpBadgeWins, 0);
    const gotC = await awards('bdgC');
    assert.strictEqual(gotC.indexOf('pvp_first'), -1, 'First Blood not unlocked by the ranked private win: ' + gotC.join(','));
    assert.ok(gotC.indexOf('pvp_played_1') !== -1, 'the public match itself still counts as played');
});

test('badges: public-only players keep today\'s behaviour (no badge fields written, badges from pvpWins)', async function () {
    const pid = await publicMatch('pubB', 'pubA');
    await finish(pid, 'finished', sideKey(await match(pid), 'pubA'));
    const a = await user('pubA');
    assert.ok(!('pvpBadgeWins' in a), 'no badge fields for players who never played ranked private');
    assert.ok((await awards('pubA')).indexOf('pvp_first') !== -1, 'public first win still grants First Blood');
});

test('badges: unranked private matches change no stats and write no badge fields', async function () {
    const room = await openRoom('oppC', ['hostA'], false);
    const before = await snapshotUsers(['oppC', 'hostA']);
    const id = await roomMatch(room, 'oppC', 'hostA');
    await finish(id, 'finished', sideKey(await match(id), 'hostA'));
    for (const u of ['oppC', 'hostA']) {
        const a = await user(u);
        for (const f of ['pvpWins', 'pvpLosses', 'pvpWinStreak', 'pvpBestStreak', 'pvpPlayed', 'pvpBadgeWins', 'pvpBadgeWinStreak', 'pvpBadgeBestStreak']) {
            assert.strictEqual(a[f], before[u][f], u + ' ' + f + ' unchanged');
        }
    }
});

test('pure: pair cap planner fails closed to unranked', function () {
    const snap = function (exists, data) { return { exists: exists, data: function () { return data; } }; };
    assert.strictEqual(rooms.planPairRankedCap(snap(false), '2027-01-10').ranked, true);
    assert.strictEqual(rooms.planPairRankedCap(snap(true, { count: 2 }), '2027-01-10').ranked, true);
    assert.strictEqual(rooms.planPairRankedCap(snap(true, { count: 3 }), '2027-01-10').ranked, false);
    assert.strictEqual(rooms.planPairRankedCap(snap(true, { count: '1' }), '2027-01-10').ranked, false);
    assert.strictEqual(rooms.planPairRankedCap(snap(true, {}), '2027-01-10').ranked, false);
    assert.strictEqual(rooms.planPairRankedCap(null, '2027-01-10').ranked, false);
    assert.strictEqual(rooms.pairRankedDayDocId('a1', 'b1', ''), '');
    assert.strictEqual(rooms.givesNoRewards({ privateRoomId: 'r' }), true);
    assert.strictEqual(rooms.givesNoRewards({ privateRanked: true }), true);
    assert.strictEqual(rooms.givesNoRewards({ playerUids: {} }), false);
    assert.strictEqual(rooms.matchCountsOnLeaderboard({ playerUids: {} }), true);
});

test('rules: clients cannot read or write the pair counter, or the private stamps', function () {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(/match \/pvp_private_ranked_pairs\/\{docId\} \{\s*allow read, write: if false;\s*\}/.test(rules));
    const m = rules.slice(rules.indexOf('match /pvp_matches/{matchId}'), rules.indexOf('match /pvp_matches/{matchId}') + 3000);
    const allowed = m.slice(m.indexOf('.hasOnly(['), m.indexOf('])', m.indexOf('.hasOnly([')));
    assert.ok(allowed.indexOf('privatePairCapped') === -1 && allowed.indexOf('privateRanked') === -1);
});

(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); console.log('  ok  ' + name); passed++; }
        catch (e) { console.log('  FAIL ' + name + '\n   ' + (e && e.stack ? e.stack : e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
