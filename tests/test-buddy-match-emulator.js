#!/usr/bin/env node
'use strict';

// Firestore emulator coverage for Find a Bitcoin Buddy matching.
// The original client delete is covered in tests/rules/buddy-pool-match.js.

const assert = require('assert');
const fs = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');

function freeFirestorePort(start) {
    const script = [
        "const net = require('net');",
        'const start = ' + start + ';',
        'function tryPort(p) {',
        '  if (p > start + 30) { console.log(String(start)); process.exit(0); }',
        '  const server = net.createServer();',
        "  server.once('error', function () { tryPort(p + 1); });",
        "  server.listen(p, '127.0.0.1', function () {",
        "    server.close(function () { console.log(String(p)); process.exit(0); });",
        '  });',
        '}',
        'tryPort(start);',
    ].join('\n');
    const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    const port = parseInt(String(out.stdout || '').trim(), 10);
    return Number.isFinite(port) ? port : start;
}

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const port = freeFirestorePort(8085);
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    cfg.emulators = cfg.emulators || {};
    cfg.emulators.firestore = Object.assign({}, cfg.emulators.firestore, { port: port });
    const cfgPath = path.join('/tmp', 'firebase-buddy-' + port + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const child = spawnSync('npx', [
        '--yes', 'firebase-tools',
        'emulators:exec',
        '--config', cfgPath,
        '--only', 'firestore',
        '--project', 'demo-buddy-match',
        'node tests/test-buddy-match-emulator.js',
    ], {
        cwd: root,
        stdio: 'inherit',
        env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

let firebaseConfig = {};
try { firebaseConfig = JSON.parse(process.env.FIREBASE_CONFIG || '{}'); } catch (e) { firebaseConfig = {}; }
if (!firebaseConfig.projectId) firebaseConfig.projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-buddy-match';
if (!firebaseConfig.storageBucket) firebaseConfig.storageBucket = firebaseConfig.projectId + '.appspot.com';
process.env.FIREBASE_CONFIG = JSON.stringify(firebaseConfig);
process.env.GCLOUD_PROJECT = firebaseConfig.projectId;
process.env.GOOGLE_CLOUD_PROJECT = firebaseConfig.projectId;
require('./totp-emulator-auth');

const admin = require('../functions/node_modules/firebase-admin');
const fns = require('../functions/index.js');
const db = admin.firestore();
const buddyMatch = require('../functions/src/buddyMatch');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log('✅ ' + name);
        passed++;
    } catch (e) {
        console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e));
        failed++;
    }
}

function ctx(uid) {
    return {
        auth: {
            uid: uid,
            token: {
                firebase: { sign_in_provider: 'password' },
                auth_time: Math.floor(Date.now() / 1000),
            },
        },
    };
}

async function clearAll() {
    const cols = ['users', 'buddy_pool', 'buddy_matches', 'faucet_ledger', 'rate_limits', 'account_locks'];
    for (const col of cols) {
        const snap = await db.collection(col).limit(400).get();
        const batch = db.batch();
        snap.forEach(function (doc) { batch.delete(doc.ref); });
        if (!snap.empty) await batch.commit();
    }
}

async function putUser(uid, extra) {
    await db.collection('users').doc(uid).set(Object.assign({
        username: uid,
        points: 0,
        blockedUsers: [],
    }, extra || {}));
}

async function waitInPool(uid, goal, extra) {
    await db.collection('buddy_pool').doc(uid).set(Object.assign({
        uid: uid,
        username: 'PoolNameShouldNotWin',
        level: 'intermediate',
        goal: goal,
        intro: 'from pool',
        tz: 'UTC',
        joinedAt: admin.firestore.Timestamp.now(),
    }, extra || {}));
}

function req(goal, extra) {
    return Object.assign({
        level: 'beginner',
        goal: goal,
        intro: 'hello',
        tz: 'America/New_York',
        username: 'ClientSpoof',
        uid: 'someoneElse',
    }, extra || {});
}

async function matchCount() {
    const snap = await db.collection('buddy_matches').get();
    return snap.size;
}

async function poolIds() {
    const snap = await db.collection('buddy_pool').get();
    return snap.docs.map(function (d) { return d.id; }).sort();
}

(async function main() {
    const clientSrc = fs.readFileSync(path.join(root, 'bitcoin-buddy.js'), 'utf8');
    await test('client asks the server and does not match in the browser', async function () {
        assert.ok(clientSrc.indexOf("httpsCallable('requestBuddyMatch')") !== -1);
        const submit = clientSrc.slice(clientSrc.indexOf('window.submitBuddyRequest'), clientSrc.indexOf('// Inject Buddy button'));
        assert.ok(submit.indexOf('requestBuddyMatch') !== -1);
        assert.strictEqual(submit.indexOf("collection(COLLECTION).doc(match.id).delete()"), -1);
        assert.strictEqual(submit.indexOf('collection(MATCH_COLLECTION)'), -1);
        assert.ok(submit.indexOf('Something went wrong') !== -1);
    });

    await test('a normal learner-teacher match uses profile names and the sorted id', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee' });
    await waitInPool('teacherA', 'teach', { secretNote: 'do-not-return' });
    const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
    assert.strictEqual(res.status, 'matched');
    assert.strictEqual(res.created, true);
    assert.strictEqual(res.matchId, buddyMatch.matchId('learnerB', 'teacherA'));
    assert.strictEqual(res.me.username, 'Lee');
    assert.strictEqual(res.buddy.username, 'Tess');
    assert.strictEqual(res.me.uid, 'learnerB');
    assert.strictEqual(res.buddy.uid, 'teacherA');
    assert.strictEqual(res.buddy.goal, 'teach');
    assert.deepStrictEqual(Object.keys(res.me).sort(), ['goal', 'intro', 'level', 'uid', 'username']);
    assert.deepStrictEqual(Object.keys(res.buddy).sort(), ['goal', 'intro', 'level', 'uid', 'username']);
    assert.strictEqual(res.buddy.secretNote, undefined);
        const stored = (await db.collection('buddy_matches').doc(res.matchId).get()).data();
        assert.strictEqual(stored.user1.uid, 'learnerB');
        assert.strictEqual(stored.user2.uid, 'teacherA');
        assert.ok(stored.matchedAt);
        assert.deepStrictEqual(await poolIds(), []);
    });

    await test('same goal does not match; the caller waits instead', async function () {
        await clearAll();
        await putUser('learnerA', { username: 'Ann' });
        await putUser('learnerB', { username: 'Bea' });
        await waitInPool('learnerA', 'learn');
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);
        assert.deepStrictEqual(await poolIds(), ['learnerA', 'learnerB']);
    });

    await test('entries older than 7 days are skipped', async function () {
        await clearAll();
        await putUser('teacherOld', { username: 'Old' });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('teacherOld', 'teach', {
            joinedAt: admin.firestore.Timestamp.fromMillis(Date.now() - 8 * 24 * 60 * 60 * 1000),
        });
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);
    });

    await test('two players requesting the same waiter produce one match', async function () {
        for (let i = 0; i < 12; i++) {
            await clearAll();
            const waiter = 'waiter' + i;
            const a = 'alpha' + i;
            const b = 'bravo' + i;
            await putUser(waiter, { username: 'Wait' });
            await putUser(a, { username: 'A' });
            await putUser(b, { username: 'B' });
            await waitInPool(waiter, 'teach');
            const results = await Promise.allSettled([
                fns.requestBuddyMatch.run(req('learn'), ctx(a)),
                fns.requestBuddyMatch.run(req('learn'), ctx(b)),
            ]);
            const ok = results.filter(function (r) { return r.status === 'fulfilled'; }).map(function (r) { return r.value; });
            assert.strictEqual(ok.length, 2, 'both calls should finish');
            const matched = ok.filter(function (r) { return r.status === 'matched' && r.created; });
            const waiting = ok.filter(function (r) { return r.status === 'waiting'; });
            assert.strictEqual(matched.length, 1, 'exactly one new match');
            assert.strictEqual(waiting.length, 1, 'the other caller waits');
            assert.strictEqual(await matchCount(), 1);
            const pool = await poolIds();
            assert.strictEqual(pool.length, 1);
            assert.ok(pool[0] === a || pool[0] === b);
        }
    });

    await test('the same player sending two requests at once gets one outcome', async function () {
        for (let i = 0; i < 12; i++) {
            await clearAll();
            const waiter = 'teach' + i;
            const asker = 'learn' + i;
            await putUser(waiter, { username: 'Wait' });
            await putUser(asker, { username: 'Ask' });
            await waitInPool(waiter, 'teach');
            const results = await Promise.allSettled([
                fns.requestBuddyMatch.run(req('learn'), ctx(asker)),
                fns.requestBuddyMatch.run(req('learn'), ctx(asker)),
            ]);
            const ok = results.filter(function (r) { return r.status === 'fulfilled'; }).map(function (r) { return r.value; });
            assert.strictEqual(ok.length, 2);
            assert.strictEqual(await matchCount(), 1);
            assert.deepStrictEqual(await poolIds(), []);
            ok.forEach(function (r) {
                assert.strictEqual(r.status, 'matched');
                assert.strictEqual(r.buddy.uid, waiter);
            });
            const created = ok.filter(function (r) { return r.created; }).length;
            assert.strictEqual(created, 1);
        }
    });

    await test('the same player joining twice at once stays in one queue slot', async function () {
        for (let i = 0; i < 12; i++) {
            await clearAll();
            const asker = 'solo' + i;
            await putUser(asker, { username: 'Solo' });
            const results = await Promise.allSettled([
                fns.requestBuddyMatch.run(req('learn'), ctx(asker)),
                fns.requestBuddyMatch.run(req('learn'), ctx(asker)),
            ]);
            const ok = results.filter(function (r) { return r.status === 'fulfilled'; }).map(function (r) { return r.value; });
            assert.strictEqual(ok.length, 2);
            ok.forEach(function (r) { assert.strictEqual(r.status, 'waiting'); });
            assert.strictEqual(await matchCount(), 0);
            assert.deepStrictEqual(await poolIds(), [asker]);
        }
    });

    await test('leaving the queue removes the waiter and they are not matched', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('teacherA', 'teach');
        await db.collection('buddy_pool').doc('teacherA').delete();
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);
        assert.deepStrictEqual(await poolIds(), ['learnerB']);
    });

    await test('blocked players are not matched in either direction', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess', blockedUsers: ['learnerB'] });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('teacherA', 'teach');
        let res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);

        await clearAll();
        await putUser('teacherA', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee', blockedUsers: ['teacherA'] });
        await waitInPool('teacherA', 'teach');
        res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);
    });

    await test('a Kids caller is refused and does not join the pool', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee', isMinor: true });
        await waitInPool('teacherA', 'teach');
        await assert.rejects(
            function () { return fns.requestBuddyMatch.run(req('learn'), ctx('learnerB')); },
            function (err) {
                assert.ok(err);
                assert.match(String(err.message || err), /not available/i);
                return true;
            }
        );
        assert.strictEqual(await matchCount(), 0);
        assert.deepStrictEqual(await poolIds(), ['teacherA']);
    });

    await test('a Kids waiting entry is skipped and the next eligible player is matched', async function () {
        await clearAll();
        await putUser('kidsTeach', { username: 'KidTeach', kidsMode: true });
        await putUser('adultTeach', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('kidsTeach', 'teach');
        await waitInPool('adultTeach', 'teach');
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'matched');
        assert.strictEqual(res.created, true);
        assert.strictEqual(res.buddy.uid, 'adultTeach');
        assert.strictEqual(await matchCount(), 1);
        assert.deepStrictEqual(await poolIds(), []);
    });

    await test('a refused under-18 call still counts toward the rate limit', async function () {
        await clearAll();
        await putUser('teenRate', { username: 'Teen', ageUnder18: true });
        for (let i = 0; i < 20; i++) {
            await assert.rejects(
                function () { return fns.requestBuddyMatch.run(req('learn'), ctx('teenRate')); },
                function (err) {
                    assert.match(String(err.message || err), /not available/i);
                    return true;
                }
            );
        }
        await assert.rejects(
            function () { return fns.requestBuddyMatch.run(req('learn'), ctx('teenRate')); },
            function (err) {
                assert.match(String(err.message || err), /Slow down/i);
                return true;
            }
        );
    });

    await test('an under-18 caller is refused', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee', ageUnder18: true });
        await waitInPool('teacherA', 'teach');
        await assert.rejects(
            function () { return fns.requestBuddyMatch.run(req('learn'), ctx('learnerB')); },
            function (err) {
                assert.match(String(err.message || err), /not available/i);
                return true;
            }
        );
        assert.strictEqual(await matchCount(), 0);
        assert.deepStrictEqual(await poolIds(), ['teacherA']);
    });

    await test('an under-18 waiting entry is skipped', async function () {
        await clearAll();
        await putUser('teenTeach', { username: 'Teen', ageUnder18: true });
        await putUser('adultTeach', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('teenTeach', 'teach', { joinedAt: admin.firestore.Timestamp.fromMillis(Date.now() - 2000) });
        await waitInPool('adultTeach', 'teach');
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'matched');
        assert.strictEqual(res.buddy.uid, 'adultTeach');
        assert.deepStrictEqual(await poolIds(), []);
    });

    await test('more than 40 ineligible waiters do not hide the next adult', async function () {
        await clearAll();
        await putUser('learnerB', { username: 'Lee' });
        await putUser('adultTeach', { username: 'Tess' });
        const base = Date.now() - 60 * 60 * 1000;
        for (let i = 0; i < 41; i++) {
            const id = 'kidWait' + String(i).padStart(2, '0');
            await putUser(id, { username: id, isMinor: true });
            await waitInPool(id, 'teach', { joinedAt: admin.firestore.Timestamp.fromMillis(base + i) });
        }
        await waitInPool('adultTeach', 'teach', { joinedAt: admin.firestore.Timestamp.fromMillis(base + 1000) });
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'matched');
        assert.strictEqual(res.buddy.uid, 'adultTeach');
        assert.strictEqual(await matchCount(), 1);
        assert.deepStrictEqual(await poolIds(), []);
    });

    await test('a waiting join writes joinedAt', async function () {
        await clearAll();
        await putUser('learnerB', { username: 'Lee' });
        const joined = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(joined.status, 'waiting');
        const entry = (await db.collection('buddy_pool').doc('learnerB').get()).data();
        assert.ok(entry && entry.joinedAt);
        assert.deepStrictEqual(await poolIds(), ['learnerB']);
    });

    await test('a waiting entry whose owner is already matched is removed', async function () {
        await clearAll();
        await putUser('matchedTeach', { username: 'Matched' });
        await putUser('adultTeach', { username: 'Tess' });
        await putUser('learnerB', { username: 'Lee' });
        await putUser('otherLearn', { username: 'Other' });
        await db.collection('buddy_matches').doc(buddyMatch.matchId('matchedTeach', 'otherLearn')).set({
            user1: { uid: 'matchedTeach', username: 'Matched', level: 'advanced', goal: 'teach', intro: '' },
            user2: { uid: 'otherLearn', username: 'Other', level: 'beginner', goal: 'learn', intro: '' },
            matchedAt: admin.firestore.FieldValue.serverTimestamp(),
            tz1: 'UTC',
            tz2: 'UTC',
        });
        await waitInPool('matchedTeach', 'teach', { joinedAt: admin.firestore.Timestamp.fromMillis(Date.now() - 4000) });
        await waitInPool('adultTeach', 'teach');
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'matched');
        assert.strictEqual(res.buddy.uid, 'adultTeach');
        assert.deepStrictEqual(await poolIds(), []);
    });

    await test('a lone Kids waiting entry is never matched', async function () {
        await clearAll();
        await putUser('kidsTeach', { username: 'KidTeach', ageBand: 'under13' });
        await putUser('learnerB', { username: 'Lee' });
        await waitInPool('kidsTeach', 'teach');
        const res = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(res.status, 'waiting');
        assert.strictEqual(await matchCount(), 0);
        assert.deepStrictEqual(await poolIds(), ['learnerB']);
    });

    await test('buddy XP stays on the live awardPoints path and is offered once', async function () {
        await clearAll();
        await putUser('teacherA', { username: 'Tess', points: 10 });
        await putUser('learnerB', { username: 'Lee', points: 7 });
        await waitInPool('teacherA', 'teach');
        const first = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(first.created, true);
        const award = await fns.awardPoints.run({
            pts: 20,
            action: '🤝 Bitcoin Buddy match!',
            reason: '🤝 Bitcoin Buddy match!',
        }, ctx('learnerB'));
        const learnerAfter = (await db.collection('users').doc('learnerB').get()).data();
        const teacherAfter = (await db.collection('users').doc('teacherA').get()).data();
        assert.strictEqual(award.success, false);
        assert.strictEqual(award.awarded, 0);
        assert.strictEqual(learnerAfter.points, 7);
        assert.strictEqual(teacherAfter.points, 10);

        const retry = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(retry.status, 'matched');
        assert.strictEqual(retry.created, false);
        const awardAgain = await fns.awardPoints.run({
            pts: 20,
            action: '🤝 Bitcoin Buddy match!',
            reason: '🤝 Bitcoin Buddy match!',
        }, ctx('learnerB'));
        const learnerRetry = (await db.collection('users').doc('learnerB').get()).data();
        assert.strictEqual(awardAgain.awarded, 0);
        assert.strictEqual(learnerRetry.points, 7);
        assert.strictEqual(await matchCount(), 1);
    });

    await test('a retry after waiting does not create a second pool entry', async function () {
        await clearAll();
        await putUser('learnerB', { username: 'Lee' });
        const first = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        const second = await fns.requestBuddyMatch.run(req('learn'), ctx('learnerB'));
        assert.strictEqual(first.status, 'waiting');
        assert.strictEqual(second.status, 'waiting');
        assert.deepStrictEqual(await poolIds(), ['learnerB']);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch(function (err) {
    console.error(err);
    process.exit(1);
});
