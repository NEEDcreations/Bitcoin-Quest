#!/usr/bin/env node
// Private PvP rooms + Epoch Passes: clients cannot write room ownership,
// members, messages, waiting entries, pass progress or claims. Members read
// their room; outsiders cannot. Starts the Firestore emulator when
// FIRESTORE_EMULATOR_HOST is not set.
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..', '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const child = spawnSync('npx', [
        '--yes', 'firebase-tools',
        'emulators:exec',
        '--only', 'firestore',
        '--project', 'demo-premium-perks',
        'node tests/rules/premium-perks-rules.js',
    ], {
        cwd: root,
        stdio: 'inherit',
        env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

const fs = require('fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, updateDoc, getDoc, getDocs, deleteDoc, collection, query, orderBy, limit, arrayUnion } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
const parts = emu.split(':');

(async function main() {
    let failed = 0;
    const env = await initializeTestEnvironment({
        projectId: 'demo-premium-perks',
        firestore: { rules: rules, host: parts[0], port: Number(parts[1] || 8085) },
    });
    async function expect(name, run, shouldAllow) {
        try {
            if (shouldAllow) await assertSucceeds(run());
            else await assertFails(run());
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ✓');
        } catch (e) {
            failed++;
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ✗ ' + (e.message || e));
        }
    }
    try {
        await env.clearFirestore();
        const pw = { firebase: { sign_in_provider: 'password' }, email: 'p1@example.com', email_verified: true };
        const host = env.authenticatedContext('host1', pw).firestore();
        const member = env.authenticatedContext('mem1', pw).firestore();
        const outsider = env.authenticatedContext('out1', pw).firestore();
        const adminDb = env.authenticatedContext('adm1', Object.assign({ admin: true }, pw)).firestore();
        const anon = env.unauthenticatedContext().firestore();
        const now = Date.now();
        await env.withSecurityRulesDisabled(async function (ctx) {
            const a = ctx.firestore();
            await setDoc(doc(a, 'config', 'killSwitch'), { enabled: false });
            await setDoc(doc(a, 'users', 'out1'), { username: 'out1' });
            await setDoc(doc(a, 'pvp_private_rooms', 'roomAAAAAAAA'), {
                ownerUid: 'host1', code: 'ABCDEFGH', status: 'open', memberUids: ['host1', 'mem1'],
                members: { host1: { name: 'h' }, mem1: { name: 'm' } }, bannedUids: [], maxMembers: 8,
                createdAtMs: now, expiresAtMs: now + 3600000,
            });
            await setDoc(doc(a, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages', 'm1'), { uid: 'host1', name: 'h', text: 'gm', createdAtMs: now });
            await setDoc(doc(a, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby', 'mem1'), { uid: 'mem1', name: 'm', profilePic: '', status: 'waiting', lastSeen: now - 10000 });
            await setDoc(doc(a, 'pvp_room_codes', 'ABCDEFGH'), { roomId: 'roomAAAAAAAA' });
            await setDoc(doc(a, 'pvp_room_owners', 'host1'), { openRoomId: 'roomAAAAAAAA' });
            await setDoc(doc(a, 'epoch_pass_progress', 's1_2027_mem1'), { uid: 'mem1', seasonId: 's1_2027', claimed: { '1_free': now } });
            await setDoc(doc(a, 'epoch_pass_claims', 's1_2027_mem1_1_free'), { uid: 'mem1' });
            await setDoc(doc(a, 'epoch_pass_config', 'staging'), { startMs: 1 });
            await setDoc(doc(a, 'users', 'mem1', 'daily_points', '2027-01-03'), { total: 500 });
        });
        const room = function (d) { return doc(d, 'pvp_private_rooms', 'roomAAAAAAAA'); };

        // ---- Rooms: reads ----
        await expect('member reads room', function () { return getDoc(room(member)); }, true);
        await expect('host reads room', function () { return getDoc(room(host)); }, true);
        await expect('admin reads room', function () { return getDoc(room(adminDb)); }, true);
        await expect('outsider reads room', function () { return getDoc(room(outsider)); }, false);
        await expect('signed-out reads room', function () { return getDoc(room(anon)); }, false);
        await expect('member reads room messages (query)', function () {
            return getDocs(query(collection(member, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages'), orderBy('createdAtMs', 'desc'), limit(50)));
        }, true);
        await expect('outsider reads room messages', function () {
            return getDocs(collection(outsider, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages'));
        }, false);
        await expect('member reads room lobby', function () { return getDocs(collection(member, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby')); }, true);
        await expect('outsider reads room lobby', function () { return getDocs(collection(outsider, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby')); }, false);

        // ---- Rooms: ownership and membership are server-only ----
        await expect('create own room', function () {
            return setDoc(doc(outsider, 'pvp_private_rooms', 'roomBBBBBBBB'), { ownerUid: 'out1', status: 'open', memberUids: ['out1'], code: 'ZZZZZZZZ' });
        }, false);
        await expect('take room ownership', function () { return updateDoc(room(member), { ownerUid: 'mem1' }); }, false);
        await expect('outsider adds self as member', function () { return updateDoc(room(outsider), { memberUids: arrayUnion('out1') }); }, false);
        await expect('host extends room expiry', function () { return updateDoc(room(host), { expiresAtMs: now + 999999999 }); }, false);
        await expect('host raises member cap', function () { return updateDoc(room(host), { maxMembers: 500 }); }, false);
        await expect('member deletes room', function () { return deleteDoc(room(member)); }, false);
        await expect('read invite code map', function () { return getDoc(doc(outsider, 'pvp_room_codes', 'ABCDEFGH')); }, false);
        await expect('plant invite code', function () { return setDoc(doc(outsider, 'pvp_room_codes', 'YYYYYYYY'), { roomId: 'roomAAAAAAAA' }); }, false);
        await expect('read host marker', function () { return getDoc(doc(host, 'pvp_room_owners', 'host1')); }, false);
        await expect('clear host marker', function () { return setDoc(doc(host, 'pvp_room_owners', 'host1'), { openRoomId: null }); }, false);

        // ---- Rooms: messages are server-only (seed guard + filter run there) ----
        await expect('member posts message directly', function () {
            return setDoc(doc(member, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages', 'm2'), { uid: 'mem1', name: 'm', text: 'hi', createdAtMs: now });
        }, false);
        await expect('host edits a message', function () { return updateDoc(doc(host, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages', 'm1'), { text: 'edited' }); }, false);
        await expect('host deletes a message', function () { return deleteDoc(doc(host, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages', 'm1')); }, false);

        // ---- Rooms: battle queue ----
        const myEntry = doc(member, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby', 'mem1');
        await expect('member plants own waiting entry', function () {
            return setDoc(doc(host, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby', 'host1'), { uid: 'host1', status: 'waiting', lastSeen: Date.now() });
        }, false);
        await expect('outsider plants waiting entry', function () {
            return setDoc(doc(outsider, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby', 'out1'), { uid: 'out1', status: 'waiting', lastSeen: Date.now() });
        }, false);
        await expect('member heartbeat (lastSeen only)', function () { return updateDoc(myEntry, { lastSeen: Date.now() }); }, true);
        await expect('member changes own name on entry', function () { return updateDoc(myEntry, { name: 'admin' }); }, false);
        await expect('member marks entry matched', function () { return updateDoc(myEntry, { status: 'matched', matchId: 'x' }); }, false);
        await expect('host bumps another member entry', function () {
            return updateDoc(doc(host, 'pvp_private_rooms', 'roomAAAAAAAA', 'lobby', 'mem1'), { lastSeen: Date.now() + 1000 });
        }, false);
        await expect('member deletes own entry directly', function () { return deleteDoc(myEntry); }, false);

        // ---- Epoch Pass ----
        await expect('owner reads own pass progress', function () { return getDoc(doc(member, 'epoch_pass_progress', 's1_2027_mem1')); }, true);
        await expect('other player reads pass progress', function () { return getDoc(doc(outsider, 'epoch_pass_progress', 's1_2027_mem1')); }, false);
        await expect('owner marks tier claimed', function () {
            return updateDoc(doc(member, 'epoch_pass_progress', 's1_2027_mem1'), { 'claimed.2_premium': Date.now() });
        }, false);
        await expect('create own pass progress', function () {
            return setDoc(doc(outsider, 'epoch_pass_progress', 's1_2027_out1'), { uid: 'out1', claimed: { '20_premium': 1 } });
        }, false);
        await expect('read pass claims', function () { return getDoc(doc(member, 'epoch_pass_claims', 's1_2027_mem1_1_free')); }, false);
        await expect('delete own claim (re-claim)', function () { return deleteDoc(doc(member, 'epoch_pass_claims', 's1_2027_mem1_1_free')); }, false);
        await expect('forge a claim', function () { return setDoc(doc(outsider, 'epoch_pass_claims', 's1_2027_out1_1_free'), { uid: 'out1' }); }, false);
        await expect('read pass config', function () { return getDoc(doc(member, 'epoch_pass_config', 'staging')); }, false);
        await expect('move season start (staging override)', function () { return setDoc(doc(member, 'epoch_pass_config', 'staging'), { startMs: 1, startDay: '2026-01-01' }); }, false);
        await expect('raise own season XP (daily_points)', function () {
            return setDoc(doc(member, 'users', 'mem1', 'daily_points', '2027-01-04'), { total: 1000 });
        }, false);
        await expect('self-grant a pass cosmetic (ownedCosmetics)', function () {
            return updateDoc(doc(outsider, 'users', 'out1'), { ownedCosmetics: arrayUnion('epoch_s1_frame_champion') });
        }, false);
        // ---- Reports: clients cannot forge private-room reports ----
        const normalReport = { reportedUid: 'host1', reportedName: 'h', reporterUid: 'mem1', reporterName: 'm', reason: 'spam', status: 'pending' };
        await expect('control: ordinary player report still works', function () { return setDoc(doc(member, 'reports', 'rep_ok'), normalReport); }, true);
        await expect('forge room report via source', function () { return setDoc(doc(member, 'reports', 'rep_f1'), Object.assign({}, normalReport, { source: 'pvp_private_room' })); }, false);
        await expect('forge room report context', function () { return setDoc(doc(member, 'reports', 'rep_f2'), Object.assign({}, normalReport, { contextMessages: [{ name: 'h', text: 'fake' }] })); }, false);
        await expect('forge serverWritten flag', function () { return setDoc(doc(member, 'reports', 'rep_f3'), Object.assign({}, normalReport, { serverWritten: true })); }, false);
        await expect('forge roomOwnerUid', function () { return setDoc(doc(member, 'reports', 'rep_f4'), Object.assign({}, normalReport, { roomOwnerUid: 'host1' })); }, false);
        await expect('forge roomId / messageId', function () { return setDoc(doc(member, 'reports', 'rep_f5'), Object.assign({}, normalReport, { roomId: 'roomAAAAAAAA', messageId: 'm1' })); }, false);
        await expect('forge contextCount / roomCode', function () { return setDoc(doc(member, 'reports', 'rep_f6'), Object.assign({}, normalReport, { contextCount: 3, roomCode: 'ABCDEFGH' })); }, false);
        await expect('member edits a stored report', function () { return updateDoc(doc(member, 'reports', 'rep_ok'), { serverWritten: true }); }, false);
        await expect('outsider reads reports', function () { return getDoc(doc(outsider, 'reports', 'rep_ok')); }, false);
        // Outsiders cannot read rooms or write room messages (regression guards).
        await expect('outsider reads room (again)', function () { return getDoc(room(outsider)); }, false);
        await expect('member posts message directly (again)', function () {
            return setDoc(doc(member, 'pvp_private_rooms', 'roomAAAAAAAA', 'messages', 'm3'), { uid: 'mem1', name: 'm', text: 'hi', createdAtMs: now });
        }, false);
        await expect('host clears own ban list (bannedUids)', function () { return updateDoc(doc(host, 'pvp_room_owners', 'host1'), { bannedUids: [] }); }, false);
        await expect('host deletes own ban list doc', function () { return deleteDoc(doc(host, 'pvp_room_owners', 'host1')); }, false);
        await expect('host reads own ban list directly', function () { return getDoc(doc(host, 'pvp_room_owners', 'host1')); }, false);
        await expect('host edits own host ban list', function () { return setDoc(doc(host, 'pvp_room_owners', 'host1'), { bannedUids: [] }); }, false);

        await expect('control: ordinary own-profile update still works', function () { return updateDoc(doc(outsider, 'users', 'out1'), { ghostMode: true }); }, true);
    } finally {
        await env.cleanup();
    }
    console.log(failed ? '\n' + failed + ' rule checks failed' : '\nAll premium perks rule checks passed');
    process.exit(failed ? 1 : 0);
})();
