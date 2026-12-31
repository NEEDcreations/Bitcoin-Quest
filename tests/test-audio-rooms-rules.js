#!/usr/bin/env node
'use strict';
// Firestore rules proof for audio rooms phase 1. Clients cannot write rooms,
// roles, participants, reactions, sessions, limits, bans or config.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const rulesDir = path.join(__dirname, 'rules');
const rulesModules = path.join(rulesDir, 'node_modules');

function hasModule(name) {
    try { require.resolve(name, { paths: [rulesDir] }); return true; } catch (e) { return false; }
}
if (!hasModule('@firebase/rules-unit-testing') || !hasModule('firebase/firestore')) {
    console.log('skipped (no rules modules)');
    process.exit(1);
}

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    cfg.emulators = cfg.emulators || {};
    cfg.emulators.firestore = Object.assign({}, cfg.emulators.firestore, { port: Number(process.env.AUDIO_RULES_PORT) || 8793 });
    const cfgPath = '/tmp/firebase-audio-rules-' + process.pid + '.json';
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const env = Object.assign({}, process.env);
    env.NODE_PATH = env.NODE_PATH ? rulesModules + path.delimiter + env.NODE_PATH : rulesModules;
    const result = spawnSync('firebase', [
        'emulators:exec', '--config', cfgPath, '--only', 'firestore', '--project', 'demo-audio-rules',
        'node tests/test-audio-rooms-rules.js',
    ], { cwd: root, stdio: 'inherit', env: env });
    try { fs.unlinkSync(cfgPath); } catch (e) {}
    process.exit(result.status == null ? 1 : result.status);
}
if (/:8085$/.test(process.env.FIRESTORE_EMULATOR_HOST)) { console.error('refusing port 8085'); process.exit(2); }

module.paths.unshift(rulesModules);
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
let failed = 0;
let passed = 0;
function check(name, fn) {
    return Promise.resolve().then(fn).then(function () { passed++; console.log('  ok  ' + name); },
        function (err) { failed++; console.log('  FAIL ' + name + ': ' + (err && err.message ? err.message : err)); });
}

async function main() {
    const env = await initializeTestEnvironment({ projectId: 'demo-audio-rules', firestore: { rules: rules } });
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async function (c) {
        const d = c.firestore();
        await setDoc(doc(d, 'users', 'adult1'), { username: 'adult1', over18: true });
        await setDoc(doc(d, 'users', 'adult2'), { username: 'adult2', ageConfirmed18: true });
        await setDoc(doc(d, 'users', 'kid1'), { username: 'kid1', over18: true, kidsMode: true });
        await setDoc(doc(d, 'users', 'teen1'), { username: 'teen1', ageUnder18: true });
        await setDoc(doc(d, 'users', 'unknown1'), { username: 'unknown1' });
        await setDoc(doc(d, 'audio_rooms', 'room1'), { title: 'Room', hostUid: 'adult1', status: 'live' });
        await setDoc(doc(d, 'audio_rooms', 'room1', 'participants', 'adult1'), { uid: 'adult1', role: 'host', present: true, removed: false });
        await setDoc(doc(d, 'audio_rooms', 'room1', 'participants', 'adult2'), { uid: 'adult2', role: 'listener', present: true, removed: false });
        await setDoc(doc(d, 'audio_rooms', 'room1', 'participants', 'gone1'), { uid: 'gone1', role: 'listener', present: false, removed: true });
        await setDoc(doc(d, 'audio_rooms', 'room1', 'reactions', 'r1'), { uid: 'adult1', emoji: '👏' });
        await setDoc(doc(d, 'audio_room_sessions', 'hash1'), { uid: 'adult1', roomId: 'room1' });
        await setDoc(doc(d, 'audio_room_limits', 'react_adult1'), { count: 1 });
        await setDoc(doc(d, 'audio_room_bans', 'room1_gone1'), { uid: 'gone1' });
        await setDoc(doc(d, 'config', 'audioRooms'), { enabled: false });
    });
    const adult = env.authenticatedContext('adult1').firestore();
    const listener = env.authenticatedContext('adult2').firestore();
    const kid = env.authenticatedContext('kid1').firestore();
    const teen = env.authenticatedContext('teen1').firestore();
    const unknown = env.authenticatedContext('unknown1').firestore();
    const anon = env.unauthenticatedContext().firestore();
    const gone = env.authenticatedContext('gone1').firestore();

    await check('adult can read room and participants', async function () {
        await assertSucceeds(getDoc(doc(listener, 'audio_rooms', 'room1')));
        await assertSucceeds(getDocs(collection(listener, 'audio_rooms', 'room1', 'participants')));
    });
    await check('kid, teen, unknown age and signed-out cannot read rooms', async function () {
        await assertFails(getDoc(doc(kid, 'audio_rooms', 'room1')));
        await assertFails(getDoc(doc(teen, 'audio_rooms', 'room1')));
        await assertFails(getDoc(doc(unknown, 'audio_rooms', 'room1')));
        await assertFails(getDoc(doc(anon, 'audio_rooms', 'room1')));
        await assertFails(getDoc(doc(kid, 'audio_rooms', 'room1', 'participants', 'adult1')));
    });
    await check('client cannot create a room or make itself host', async function () {
        await assertFails(setDoc(doc(adult, 'audio_rooms', 'roomX'), { hostUid: 'adult1', status: 'live' }));
        await assertFails(updateDoc(doc(adult, 'audio_rooms', 'room1'), { hostUid: 'adult2' }));
        await assertFails(deleteDoc(doc(adult, 'audio_rooms', 'room1')));
    });
    await check('client cannot write roles or other participant state', async function () {
        await assertFails(updateDoc(doc(listener, 'audio_rooms', 'room1', 'participants', 'adult2'), { role: 'host' }));
        await assertFails(updateDoc(doc(listener, 'audio_rooms', 'room1', 'participants', 'adult2'), { role: 'cohost' }));
        await assertFails(updateDoc(doc(adult, 'audio_rooms', 'room1', 'participants', 'adult2'), { role: 'speaker' }));
        await assertFails(updateDoc(doc(listener, 'audio_rooms', 'room1', 'participants', 'adult2'), { handRaised: true }));
        await assertFails(updateDoc(doc(adult, 'audio_rooms', 'room1', 'participants', 'adult2'), { mutedByMod: true }));
        await assertFails(setDoc(doc(unknown, 'audio_rooms', 'room1', 'participants', 'unknown1'), { role: 'speaker', present: true }));
        await assertFails(deleteDoc(doc(adult, 'audio_rooms', 'room1', 'participants', 'adult2')));
    });
    await check('removed player cannot clear the removal', async function () {
        await assertFails(updateDoc(doc(gone, 'audio_rooms', 'room1', 'participants', 'gone1'), { removed: false, present: true }));
        await assertFails(deleteDoc(doc(gone, 'audio_rooms', 'room1', 'participants', 'gone1')));
    });
    await check('reactions: present participant reads, removed cannot, nobody writes', async function () {
        await assertSucceeds(getDoc(doc(listener, 'audio_rooms', 'room1', 'reactions', 'r1')));
        await assertFails(getDoc(doc(gone, 'audio_rooms', 'room1', 'reactions', 'r1')));
        await assertFails(setDoc(doc(listener, 'audio_rooms', 'room1', 'reactions', 'r2'), { uid: 'adult2', emoji: '🔥' }));
    });
    await check('sessions, limits, bans and config are server-only', async function () {
        await assertFails(getDoc(doc(adult, 'audio_room_sessions', 'hash1')));
        await assertFails(setDoc(doc(adult, 'audio_room_sessions', 'hash2'), { uid: 'adult1' }));
        await assertFails(getDoc(doc(adult, 'audio_room_limits', 'react_adult1')));
        await assertFails(setDoc(doc(adult, 'audio_room_limits', 'react_adult1'), { count: 0 }));
        await assertFails(getDoc(doc(gone, 'audio_room_bans', 'room1_gone1')));
        await assertFails(deleteDoc(doc(gone, 'audio_room_bans', 'room1_gone1')));
        await assertFails(getDoc(doc(adult, 'config', 'audioRooms')));
        await assertFails(setDoc(doc(adult, 'config', 'audioRooms'), { enabled: true }));
    });
    await check('client cannot forge an audio room report', async function () {
        await assertFails(setDoc(doc(listener, 'reports', 'fake1'), { reporterUid: 'adult2', source: 'audio_room', serverWritten: true, roomId: 'room1' }));
    });

    await env.cleanup();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}
main().catch(function (e) { console.error(e); process.exit(1); });
