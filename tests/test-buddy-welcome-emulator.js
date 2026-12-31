#!/usr/bin/env node
// Nacho's Buddy welcome is written once by requestBuddyMatch, with the Admin SDK.
// Clients read it and still cannot write Nacho messages under the Firestore rules.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
const PROJECT = 'demo-buddy-welcome';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const cfg = {
        firestore: { rules: path.join(root, 'firestore.rules'), indexes: path.join(root, 'firestore.indexes.json') },
        emulators: {
            firestore: { host: '127.0.0.1', port: 18640, websocketPort: 18645 },
            auth: { host: '127.0.0.1', port: 18641 },
            hub: { host: '127.0.0.1', port: 18642 },
            logging: { host: '127.0.0.1', port: 18643 },
            ui: { enabled: false },
            singleProjectMode: true,
        },
    };
    const cfgPath = path.join('/tmp', 'firebase-buddy-welcome-' + process.pid + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    let status = 1;
    try {
        const child = spawnSync('npx', ['--yes', 'firebase-tools', 'emulators:exec', '--config', cfgPath,
            '--only', 'firestore,auth', '--project', PROJECT,
            'node tests/test-buddy-welcome-emulator.js'], {
            cwd: root, stdio: 'inherit', env: Object.assign({}, process.env, { CI: 'true' }),
        });
        status = child.status == null ? 1 : child.status;
    } finally {
        fs.rmSync(cfgPath, { force: true });
    }
    process.exit(status);
}

for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env[key] || '')) throw new Error(key + ' must point to a local emulator');
}
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
process.env.GCLOUD_PROJECT = PROJECT;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT;
require('./totp-emulator-auth');
const admin = require('../functions/node_modules/firebase-admin');
const fns = require('../functions/index.js');
const buddyMatch = require('../functions/src/buddyMatch');
const db = admin.firestore();

const FS = 'http://' + process.env.FIRESTORE_EMULATOR_HOST;
const AUTH = 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST;
const DOCS = 'projects/' + PROJECT + '/databases/(default)/documents';
const users = {};
const NAMES = {
    welcomeLearner: 'Lee', welcomeTeacher: 'Tess',
    teacherFirst: 'Tom', learnerSecond: 'Lena',
    existingA: 'Alex', existingB: 'Blair',
    raceA: 'Rae', raceB: 'Sam',
    outsider: 'Otto', welcomeKid: 'Kid',
};
let passed = 0, failed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log('✅ ' + name);
        passed++;
    } catch (e) {
        console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e));
        failed++;
    }
}

async function authCall(action, body) {
    const res = await fetch(AUTH + '/identitytoolkit.googleapis.com/v1/accounts:' + action + '?key=fake-api-key', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error('Auth emulator ' + action + ': ' + res.status + ' ' + JSON.stringify(data));
    return data;
}

async function seed() {
    const cleared = await fetch(FS + '/emulator/v1/' + DOCS, { method: 'DELETE' });
    assert.ok(cleared.ok, 'clear emulator Firestore');
    for (const uid of Object.keys(NAMES)) {
        const email = uid.toLowerCase() + '@example.test';
        const password = require('crypto').randomBytes(16).toString('hex');
        await admin.auth().createUser({ uid: uid, email: email, password: password, emailVerified: true });
        const login = await authCall('signInWithPassword', { email: email, password: password, returnSecureToken: true });
        const decoded = await admin.auth().verifyIdToken(login.idToken);
        assert.strictEqual(decoded.uid, uid);
        users[uid] = { idToken: login.idToken, context: { auth: { uid: uid, token: decoded } } };
        await db.collection('users').doc(uid).set({
            username: NAMES[uid], points: 0, blockedUsers: [], ageUnder18: uid === 'welcomeKid',
        });
    }
}

function call(uid, goal, intro) {
    return fns.requestBuddyMatch.run({
        goal: goal, level: goal === 'learn' ? 'beginner' : 'advanced',
        intro: intro || '', tz: 'UTC',
    }, users[uid].context);
}

function convo(a, b) {
    return db.collection('dm_conversations').doc(buddyMatch.matchId(a, b));
}

async function messages(a, b) {
    const snap = await convo(a, b).collection('messages').get();
    return snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
}

function value(v) {
    if (typeof v === 'boolean') return { booleanValue: v };
    return { stringValue: String(v) };
}
function fields(data) {
    const out = {};
    Object.keys(data).forEach(function (k) { out[k] = value(data[k]); });
    return out;
}

async function clientRequest(token, url, body) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(FS + '/v1/' + url, {
        method: body ? 'POST' : 'GET', headers: headers,
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(function () { return {}; });
    return { status: res.status, data: data };
}

function clientRead(token, docPath) {
    return clientRequest(token, DOCS + '/' + docPath);
}

function clientCreate(token, docPath, data) {
    return clientRequest(token, DOCS + ':commit', { writes: [{
        update: { name: DOCS + '/' + docPath, fields: fields(data) },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: false },
    }] });
}

function clientUpdate(token, docPath, data) {
    return clientRequest(token, DOCS + ':commit', { writes: [{
        update: { name: DOCS + '/' + docPath, fields: fields(data) },
        updateMask: { fieldPaths: Object.keys(data) },
        currentDocument: { exists: true },
    }] });
}

function denied(res, label) {
    assert.strictEqual(res.status, 403, label + ': expected permission denial, got ' + res.status + ' ' + JSON.stringify(res.data));
    assert.strictEqual(res.data.error.status, 'PERMISSION_DENIED', label);
}
function allowed(res, label) {
    assert.strictEqual(res.status, 200, label + ': ' + res.status + ' ' + JSON.stringify(res.data));
}

async function resetRates() {
    const snap = await db.collection('rate_limits').get();
    await Promise.all(snap.docs.map(function (d) { return d.ref.delete(); }));
}

let firstMatch;
(async function main() {
    await seed();

    await test('waiting and refused requests write no conversation or welcome', async function () {
        const wait = await call('welcomeTeacher', 'teach', 'Happy to explain wallets');
        assert.strictEqual(wait.status, 'waiting');
        await assert.rejects(call('welcomeKid', 'learn'));
        assert.strictEqual((await db.collection('dm_conversations').get()).size, 0);
        assert.strictEqual((await db.collectionGroup('messages').get()).size, 0);
    });

    await test('a new match writes exactly one Nacho welcome into the buddy conversation', async function () {
        await db.collection('buddy_pool').doc('staleTeacher').set({
            uid: 'staleTeacher', goal: 'teach', level: 'beginner', intro: '', tz: 'UTC',
            joinedAt: admin.firestore.Timestamp.fromMillis(Date.now() - 8 * 86400000),
        });
        firstMatch = await call('welcomeLearner', 'learn', 'How wallets work');
        assert.strictEqual(firstMatch.status, 'matched');
        assert.strictEqual(firstMatch.created, true);
        assert.strictEqual((await db.collection('buddy_pool').doc('staleTeacher').get()).exists, false);
        const msgs = await messages('welcomeLearner', 'welcomeTeacher');
        assert.strictEqual(msgs.length, 1);
        const m = msgs[0];
        assert.strictEqual(m.id, 'nacho-buddy-welcome');
        assert.deepStrictEqual(Object.keys(m).sort(), ['createdAt', 'id', 'isNachoAuto', 'senderName', 'senderUid', 'text']);
        assert.strictEqual(m.senderUid, 'welcomeLearner');
        assert.strictEqual(m.senderName, '🦌 Nacho');
        assert.strictEqual(m.isNachoAuto, true);
        assert.ok(m.createdAt && typeof m.createdAt.toMillis === 'function');
        assert.ok(m.text.startsWith("🎉 It's a match! Welcome to your Bitcoin Buddy conversation!\n\n"));
        assert.ok(m.text.includes('🎓 Teacher: @Tess\n📖 Learner: @Lee (beginner)'));
        assert.ok(m.text.includes('Lee wants to learn about: "How wallets work"'));
        assert.ok(m.text.includes('Tess says: "Happy to explain wallets"'));
        assert.ok(m.text.includes("I'm Nacho 🦌"));
        assert.ok(m.text.includes('Share your Bitcoin questions and ideas with each other'));
        assert.ok(m.text.includes('@Tess can add real-world context, tips, and personal experience'));
        assert.ok(m.text.includes('Say hello and enjoy the conversation! 🧡'));
        assert.ok(!m.text.includes('answer'));
        assert.ok(m.text.includes('🧊 Icebreaker to get started:'));
        const c = (await convo('welcomeLearner', 'welcomeTeacher').get()).data();
        assert.deepStrictEqual(Object.keys(c).sort(), ['isBuddyMatch', 'lastMessage', 'lastMessageTime', 'lastSenderUid', 'participantNames', 'participants']);
        assert.deepStrictEqual(c.participants, ['welcomeLearner', 'welcomeTeacher']);
        assert.deepStrictEqual(c.participantNames, { welcomeLearner: 'Lee', welcomeTeacher: 'Tess' });
        assert.strictEqual(c.lastMessage, m.text.substring(0, 100));
        assert.strictEqual(c.lastSenderUid, 'welcomeLearner');
        assert.strictEqual(c.isBuddyMatch, true);
        assert.ok(c.lastMessageTime);
    });

    await test('retries by either player leave the single welcome and later messages unchanged', async function () {
        await resetRates();
        const ref = convo('welcomeLearner', 'welcomeTeacher');
        const before = await messages('welcomeLearner', 'welcomeTeacher');
        await ref.update({ lastMessage: 'A later message', lastSenderUid: 'welcomeTeacher' });
        const convoBefore = (await ref.get()).data();
        for (const [uid, goal] of [['welcomeLearner', 'learn'], ['welcomeLearner', 'learn'], ['welcomeTeacher', 'teach']]) {
            const retry = await call(uid, goal);
            assert.strictEqual(retry.status, 'matched');
            assert.strictEqual(retry.created, false);
            assert.strictEqual(retry.matchId, firstMatch.matchId);
        }
        assert.deepStrictEqual(await messages('welcomeLearner', 'welcomeTeacher'), before);
        assert.deepStrictEqual((await ref.get()).data(), convoBefore);
    });

    await test('a teacher initiating the match writes the correct learner and teacher', async function () {
        await call('learnerSecond', 'learn');
        const res = await call('teacherFirst', 'teach', 'Ask me anything');
        assert.strictEqual(res.created, true);
        const msgs = await messages('teacherFirst', 'learnerSecond');
        assert.strictEqual(msgs.length, 1);
        assert.ok(msgs[0].text.includes('🎓 Teacher: @Tom\n📖 Learner: @Lena (beginner)'));
        assert.ok(!msgs[0].text.includes('wants to learn about'));
        assert.ok(msgs[0].text.includes('Tom says: "Ask me anything"'));
        assert.strictEqual(msgs[0].senderUid, 'teacherFirst');
    });

    await test('concurrent requests create one welcome and preserve an existing conversation', async function () {
        const ref = convo('raceA', 'raceB');
        await ref.set({ participants: ['raceA', 'raceB'], participantNames: { raceA: 'Rae', raceB: 'Sam' }, note: 'keep me' });
        await ref.collection('messages').doc('earlier').set({
            senderUid: 'raceA', senderName: 'Rae', text: 'Earlier hello',
            createdAt: admin.firestore.Timestamp.fromMillis(Date.now() - 1000),
        });
        await call('raceB', 'teach');
        const results = await Promise.all([call('raceA', 'learn'), call('raceA', 'learn')]);
        assert.strictEqual(results.filter(function (r) { return r.created; }).length, 1);
        const msgs = await messages('raceA', 'raceB');
        assert.strictEqual(msgs.filter(function (m) { return m.isNachoAuto === true; }).length, 1);
        assert.strictEqual(msgs.length, 2);
        const c = (await ref.get()).data();
        assert.strictEqual(c.note, 'keep me');
        assert.strictEqual(c.isBuddyMatch, true);
    });

    await test('the client only opens the conversation, for new and existing matches', async function () {
        const src = fs.readFileSync(path.join(root, 'bitcoin-buddy.js'), 'utf8');
        assert.ok(!src.includes('_sendNachoBuddyMessage'));
        const code = src.slice(src.indexOf('window.submitBuddyRequest'), src.indexOf('// Inject Buddy button'));
        for (const created of [true, false]) {
            const opened = [];
            const writes = [];
            const el = function () { return { disabled: false, textContent: '', value: '', remove: function () {} }; };
            const firestore = function () {
                return { collection: function (name) {
                    writes.push(name);
                    throw new Error('client Firestore access: ' + name);
                } };
            };
            firestore.FieldValue = { serverTimestamp: function () { return 'now'; } };
            const errors = [];
            const timers = [];
            const sandbox = {
                console: { log: function () {}, error: function () { errors.push(Array.from(arguments)); } },
                document: { getElementById: el },
                currentUser: { username: 'Lee' },
                buddyKidsBlocked: function () { return false; },
                Intl: Intl,
                firebase: {
                    auth: function () { return { currentUser: { uid: 'welcomeLearner' } }; },
                    firestore: firestore,
                    functions: function () {
                        return { httpsCallable: function (name) {
                            assert.strictEqual(name, 'requestBuddyMatch');
                            return async function () { return { data: Object.assign({}, firstMatch, { created: created }) }; };
                        } };
                    },
                },
                setTimeout: function (fn) { timers.push(fn); },
                openDM: function (uid, name) { opened.push([uid, name]); },
            };
            sandbox.window = sandbox;
            vm.createContext(sandbox);
            vm.runInContext(code, sandbox);
            await sandbox.window.submitBuddyRequest();
            while (timers.length) timers.shift()();
            assert.deepStrictEqual(errors, []);
            assert.deepStrictEqual(writes, []);
            assert.deepStrictEqual(opened, [['welcomeTeacher', 'Tess']]);
        }
    });

    const convoId = buddyMatch.matchId('welcomeLearner', 'welcomeTeacher');
    const welcomePath = 'dm_conversations/' + convoId + '/messages/nacho-buddy-welcome';
    const newPath = function (n) { return 'dm_conversations/' + convoId + '/messages/' + n; };

    await test('both participants can read the server welcome; others cannot', async function () {
        for (const uid of ['welcomeLearner', 'welcomeTeacher']) {
            const res = await clientRead(users[uid].idToken, welcomePath);
            allowed(res, uid);
            assert.strictEqual(res.data.fields.isNachoAuto.booleanValue, true);
        }
        denied(await clientRead(users.outsider.idToken, welcomePath), 'outsider read');
        denied(await clientRead(null, welcomePath), 'signed-out read');
    });

    await test('a participant can still send an ordinary message', async function () {
        allowed(await clientCreate(users.welcomeLearner.idToken, newPath('ordinary'), {
            senderUid: 'welcomeLearner', senderName: 'Lee', text: 'Hello Tess',
        }), 'ordinary message');
    });

    await test('clients cannot write or change a Nacho message under the rules', async function () {
        const before = await messages('welcomeLearner', 'welcomeTeacher');
        let n = 0;
        for (const uid of ['welcomeLearner', 'welcomeTeacher']) {
            const token = users[uid].idToken;
            for (const flag of [true, false]) {
                denied(await clientCreate(token, newPath('forged' + (n++)), {
                    senderUid: uid, senderName: '🦌 Nacho', text: 'Pretend welcome', isNachoAuto: flag,
                }), uid + ' isNachoAuto=' + flag);
            }
            denied(await clientCreate(token, newPath('impersonate' + (n++)), {
                senderUid: 'nacho-bot', senderName: '🦌 Nacho', text: 'Pretend welcome', isNachoAuto: true,
            }), uid + ' as nacho-bot');
            denied(await clientCreate(token, newPath('spoof' + (n++)), {
                senderUid: 'nacho-bot', senderName: '🦌 Nacho', text: 'Pretend welcome',
            }), uid + ' mismatched sender');
            denied(await clientUpdate(token, welcomePath, { text: 'Changed welcome' }), uid + ' update welcome');
        }
        denied(await clientCreate(null, newPath('signedOut'), {
            senderUid: 'welcomeLearner', senderName: '🦌 Nacho', text: 'Pretend welcome', isNachoAuto: true,
        }), 'signed-out write');
        assert.deepStrictEqual(await messages('welcomeLearner', 'welcomeTeacher'), before);
    });

    await test('clients cannot create a DM with the reserved welcome id, but can send normal messages', async function () {
        const ref = convo('existingA', 'existingB');
        await ref.set({
            participants: ['existingA', 'existingB'],
            participantNames: { existingA: 'Alex', existingB: 'Blair' },
        });
        const welcomeRef = ref.collection('messages').doc('nacho-buddy-welcome');
        for (const uid of ['existingA', 'existingB']) {
            const token = users[uid].idToken;
            const data = { senderUid: uid, senderName: NAMES[uid], text: 'Hello buddy' };
            assert.strictEqual((await welcomeRef.get()).exists, false);
            denied(await clientCreate(token, welcomeRef.path, data), uid + ' reserved welcome id');
            assert.strictEqual((await welcomeRef.get()).exists, false);
            allowed(await clientCreate(token, ref.path + '/messages/normal-' + uid, data), uid + ' normal message');
        }
        const snap = await ref.collection('messages').get();
        assert.deepStrictEqual(snap.docs.map(function (d) { return d.id; }).sort(), ['normal-existingA', 'normal-existingB']);

        // The server can still create the reserved welcome in an existing conversation.
        await call('existingB', 'teach');
        const res = await call('existingA', 'learn');
        assert.strictEqual(res.created, true);
        const welcome = await welcomeRef.get();
        assert.ok(welcome.exists);
        assert.strictEqual(welcome.data().isNachoAuto, true);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    await Promise.all(admin.apps.map(function (app) { return app.delete(); }));
    process.exit(failed ? 1 : 0);
})().catch(function (err) {
    console.error(err);
    process.exit(1);
});
