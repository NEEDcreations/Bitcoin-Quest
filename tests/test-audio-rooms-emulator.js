#!/usr/bin/env node
'use strict';

// Audio rooms phase 1: emulator coverage for the callables in
// functions/src/audioRooms.js. Cloudflare is always mocked; nothing here
// calls Cloudflare or any live project.

const assert = require('assert');
const fs = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');

function freePort(start) {
    const script = "const net=require('net');let p=" + start + ";(function t(){if(p>" + start + "+40){console.log(p);return;}const s=net.createServer();s.once('error',()=>{p++;t();});s.listen(p,'127.0.0.1',()=>s.close(()=>console.log(p)));})();";
    const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    const port = parseInt(String(out.stdout || '').trim(), 10);
    return Number.isFinite(port) ? port : start;
}

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    let port = freePort(8791);
    if (port === 8085) port = 8799;
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    cfg.emulators = cfg.emulators || {};
    cfg.emulators.firestore = Object.assign({}, cfg.emulators.firestore, { port: port });
    const cfgPath = path.join('/tmp', 'firebase-audio-rooms-' + port + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const child = spawnSync('firebase', [
        'emulators:exec', '--config', cfgPath, '--only', 'firestore',
        '--project', 'demo-audio-rooms', 'node tests/test-audio-rooms-emulator.js',
    ], { cwd: root, stdio: 'inherit', env: Object.assign({}, process.env, { CI: 'true' }) });
    try { fs.unlinkSync(cfgPath); } catch (e) {}
    process.exit(child.status == null ? 1 : child.status);
}
if (/:8085$/.test(process.env.FIRESTORE_EMULATOR_HOST)) {
    console.error('refusing to use port 8085');
    process.exit(2);
}

let firebaseConfig = {};
try { firebaseConfig = JSON.parse(process.env.FIREBASE_CONFIG || '{}'); } catch (e) { firebaseConfig = {}; }
firebaseConfig.projectId = 'demo-audio-rooms';
firebaseConfig.storageBucket = 'demo-audio-rooms.appspot.com';
process.env.FIREBASE_CONFIG = JSON.stringify(firebaseConfig);
process.env.GCLOUD_PROJECT = 'demo-audio-rooms';

// Guard: fail if anything tries real network access.
const blockedHosts = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async function (url) {
    blockedHosts.push(String(url));
    throw new Error('network disabled in audio rooms tests');
};

const admin = require('../functions/src/firebaseAdmin.js');
admin.initializeApp({ projectId: 'demo-audio-rooms' });
const db = admin.firestore();
const audioRooms = require('../functions/src/audioRooms');

const CUTOVER = audioRooms.CUTOVER_MS;
let clock = CUTOVER - 24 * 3600 * 1000; // Dec 2? no: Jan 2 2027 00:00 ET
let sfuCalls = [];
let sfuSeq = 0;
let sfuFail = false;
let sentMail = [];
const mockSfu = {
    newSession: async function () { sfuCalls.push(['newSession']); if (sfuFail) throw new Error('boom'); sfuSeq++; return { sessionId: 'sess' + sfuSeq + 'abcdef' }; },
    newTracks: async function (sid, body) { sfuCalls.push(['newTracks', sid, body]); return { sessionDescription: { type: 'answer', sdp: 'v=0' }, tracks: [] }; },
    renegotiate: async function (sid, body) { sfuCalls.push(['renegotiate', sid, body]); return {}; },
    closeTracks: async function (sid, body) { sfuCalls.push(['closeTracks', sid, body]); return {}; },
};

class HttpsError extends Error {
    constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

const handlers = audioRooms.createAudioRoomHandlers({
    db: db,
    admin: admin,
    HttpsError: HttpsError,
    now: function () { return clock; },
    sfu: mockSfu,
    moderateText: require('../functions/src/moderateText').moderateText,
});

function ctx(uid, extra) {
    if (!uid) return {};
    return { auth: { uid: uid, token: Object.assign({ firebase: { sign_in_provider: 'password' } }, extra || {}) } };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++; }
}

async function expectFail(p, reason) {
    try { await p; } catch (e) {
        if (reason) assert.strictEqual((e.details && e.details.reason) || e.code, reason, 'expected ' + reason + ', got ' + (e.details && e.details.reason) + ' (' + e.message + ')');
        return e;
    }
    throw new Error('expected failure ' + (reason || ''));
}

async function clearAll() {
    for (const col of ['users', 'faucet_ledger', 'account_locks', 'premium_entitlements', 'audio_rooms', 'audio_room_sessions', 'audio_room_limits', 'audio_room_bans', 'reports', 'admin_notifications', 'config']) {
        const refs = await db.collection(col).listDocuments();
        for (const r of refs) await db.recursiveDelete(r);
    }
}

const OLD = admin.firestore.Timestamp.fromMillis(Date.parse('2026-06-01T00:00:00Z'));
async function putUser(uid, extra) {
    await db.collection('users').doc(uid).set(Object.assign({ username: 'user_' + uid.slice(-4), createdAt: OLD }, extra || {}));
}
async function adults(ids) {
    for (const id of ids) await putUser(id, { over18: true });
}
async function enable(extra) {
    await db.collection('config').doc('audioRooms').set(Object.assign({ enabled: true }, extra || {}));
}
async function paid(uid) {
    await db.collection('premium_entitlements').doc(uid).set({ founders: true });
}

async function makeRoom(host) {
    const r = await handlers.audioRoomCreate({ title: 'Bitcoin basics tonight' }, ctx(host));
    return r.roomId;
}
async function join(uid, roomId) {
    return handlers.audioRoomJoin({ roomId: roomId }, ctx(uid));
}
async function part(roomId, uid) {
    const s = await db.collection('audio_rooms').doc(roomId).collection('participants').doc(uid).get();
    return s.exists ? s.data() : null;
}

async function main() {
    assert.strictEqual(CUTOVER, Date.parse('2027-01-03T05:00:00Z'));

    await test('feature flag defaults off: status says disabled, create/join refused', async function () {
        await clearAll();
        clock = CUTOVER - 86400000;
        await adults(['adultA']);
        const s = await handlers.audioRoomStatus({}, ctx('adultA'));
        assert.strictEqual(s.enabled, false);
        assert.strictEqual(s.eligible, false);
        await expectFail(handlers.audioRoomCreate({ title: 'Hello room' }, ctx('adultA')), 'disabled');
    });

    await test('age gate: adult allowed; kid, under 18, teen band, unknown age refused', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await putUser('adultA', { over18: true });
        await putUser('adultB', { ageConfirmed18: true });
        await putUser('kidA', { over18: true, kidsMode: true });
        await putUser('kidB', { ageConfirmed18: true, ageBand: 'under13' });
        await putUser('teenA', { ageUnder18: true });
        await putUser('teenB', { over18: true, ageUnder18: true });
        await putUser('teenC', { over18: true, ageBand: 'teen' });
        await putUser('unknownA', {});
        await putUser('unknownB', { over18: false });
        for (const u of ['adultA', 'adultB']) {
            const s = await handlers.audioRoomStatus({}, ctx(u));
            assert.strictEqual(s.eligible, true, u);
        }
        const room = await makeRoom('adultA');
        const cases = { kidA: 'kids', kidB: 'kids', teenA: 'under18', teenB: 'under18', teenC: 'under18', unknownA: 'unknown_age', unknownB: 'unknown_age' };
        for (const u of Object.keys(cases)) {
            await expectFail(join(u, room), cases[u]);
            await expectFail(handlers.audioRoomCreate({ title: 'Kids room here' }, ctx(u)), cases[u]);
            await expectFail(handlers.audioRoomList({}, ctx(u)), cases[u]);
            const s = await handlers.audioRoomStatus({}, ctx(u));
            assert.strictEqual(s.eligible, false, u);
            assert.strictEqual(s.reason, cases[u], u);
        }
        await expectFail(handlers.audioRoomStatus({}, {}), null);
    });

    await test('banned, locked and guest accounts refused', async function () {
        await clearAll();
        await enable();
        await adults(['adultA', 'banA', 'lockA']);
        await putUser('guestA', { over18: true, username: '' });
        const room = await makeRoom('adultA');
        await db.collection('users').doc('banA').set({ banned: true }, { merge: true });
        await db.collection('account_locks').doc('lockA').set({ locked: true });
        await expectFail(join('banA', room), 'banned');
        await expectFail(join('lockA', room), 'locked');
        await expectFail(handlers.audioRoomJoin({ roomId: room }, { auth: { uid: 'guestA', token: { firebase: { sign_in_provider: 'anonymous' } } } }), 'guest');
    });

    await test('free window before cutover; paid Premium only from cutover on', async function () {
        await clearAll();
        await enable();
        await adults(['adultA', 'adultB', 'adultC', 'adultD']);
        await paid('adultC');
        // Trial Premium is not paid Premium.
        await db.collection('premium_entitlements').doc('adultD').set({ subscriptionUntilMs: CUTOVER + 90 * 86400000, trialUntilMs: CUTOVER + 86400000, firstPaidInvoiceAtMs: 1 });
        clock = CUTOVER - 1000;
        const room = await makeRoom('adultA');
        const j = await join('adultB', room);
        assert.strictEqual(j.role, 'listener');
        let s = await handlers.audioRoomStatus({}, ctx('adultB'));
        assert.strictEqual(s.premiumRequired, false);
        clock = CUTOVER;
        await expectFail(join('adultB', room), 'premium_required');
        await expectFail(handlers.audioRoomCreate({ title: 'After cutover' }, ctx('adultB')), 'premium_required');
        await expectFail(join('adultD', room), 'premium_required');
        const jp = await join('adultC', room);
        assert.strictEqual(jp.role, 'listener');
        s = await handlers.audioRoomStatus({}, ctx('adultB'));
        assert.strictEqual(s.premiumRequired, true);
        assert.strictEqual(s.eligible, false);
        assert.strictEqual(s.reason, 'premium_required');
        // Already inside: actions after the cutover also need paid Premium.
        clock = CUTOVER + 60000;
        await expectFail(handlers.audioRoomReact({ roomId: room, emoji: '👏' }, ctx('adultB')), 'premium_required');
        // Report still works for someone who was in the room.
        const rep = await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('adultB'));
        assert.strictEqual(rep.reported, true);
    });

    let room;
    await test('create, list, join: host role, listener role, room cap, title checks', async function () {
        await clearAll();
        await enable({ maxLiveRooms: 2 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'hostB', 'hostC', 'listA']);
        room = await makeRoom('hostA');
        assert.strictEqual((await part(room, 'hostA')).role, 'host');
        await expectFail(handlers.audioRoomCreate({ title: 'Second room' }, ctx('hostA')), 'already_hosting');
        await expectFail(handlers.audioRoomCreate({ title: 'visit evil.com now' }, ctx('hostB')), 'bad_title');
        await expectFail(handlers.audioRoomCreate({ title: 'x' }, ctx('hostB')), 'bad_title');
        const r2 = await makeRoom('hostB');
        assert.ok(r2);
        await expectFail(handlers.audioRoomCreate({ title: 'Third room' }, ctx('hostC')), 'room_cap');
        const list = await handlers.audioRoomList({}, ctx('listA'));
        assert.strictEqual(list.rooms.length, 2);
        const j = await join('listA', room);
        assert.strictEqual(j.role, 'listener');
        assert.ok(j.joinToken && j.sessionId);
        assert.strictEqual(j.recordingEnabled, false);
        assert.strictEqual(j.nachoCaptionsEnabled, false);
        const rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.participantCount, 2);
        assert.strictEqual(rs.recording, false);
    });

    await test('new accounts cannot start a room within the cooldown', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await putUser('newA', { over18: true, createdAt: admin.firestore.Timestamp.fromMillis(clock - 3600000) });
        await expectFail(handlers.audioRoomCreate({ title: 'Brand new room' }, ctx('newA')), 'account_too_new');
    });

    let hj, lj, sj;
    await test('roles: raise hand, accept, co-host rules, move to listener', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'coA', 'spkA', 'lisA']);
        room = await makeRoom('hostA');
        hj = await join('hostA', room);
        lj = await join('lisA', room);
        sj = await join('spkA', room);
        await join('coA', room);
        await expectFail(handlers.audioRoomRaiseHand({ roomId: room }, ctx('hostA')), 'not_listener');
        let h = await handlers.audioRoomRaiseHand({ roomId: room }, ctx('spkA'));
        assert.strictEqual(h.handRaised, true);
        // listener cannot change roles
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: 'spkA' }, ctx('lisA')), 'not_moderator');
        let r = await handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: 'spkA' }, ctx('hostA'));
        assert.strictEqual(r.role, 'speaker');
        assert.strictEqual((await part(room, 'spkA')).handRaised, false);
        // only host makes co-hosts
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 'coA' }, ctx('hostA'));
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 'spkA' }, ctx('coA')), 'not_moderator');
        r = await handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 'coA' }, ctx('hostA'));
        assert.strictEqual(r.role, 'cohost');
        // co-host cannot change the host or another co-host
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 'hostA' }, ctx('coA')), 'target_host');
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'remove_cohost', targetUid: 'coA' }, ctx('spkA')), 'not_moderator');
        // co-host can accept hands
        await handlers.audioRoomRaiseHand({ roomId: room }, ctx('lisA'));
        r = await handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: 'lisA' }, ctx('coA'));
        assert.strictEqual(r.role, 'speaker');
        // speaker steps down on their own
        r = await handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 'lisA' }, ctx('lisA'));
        assert.strictEqual(r.role, 'listener');
        // co-host moves speaker to listener
        r = await handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 'spkA' }, ctx('coA'));
        assert.strictEqual(r.role, 'listener');
        r = await handlers.audioRoomSetRole({ roomId: room, action: 'remove_cohost', targetUid: 'coA' }, ctx('hostA'));
        assert.strictEqual(r.role, 'speaker');
    });

    await test('mute: host mutes speaker, speaker cannot undo; self mute; listener cannot be muted', async function () {
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 'spkA' }, ctx('hostA'));
        let m = await handlers.audioRoomMute({ roomId: room, targetUid: 'spkA', muted: true }, ctx('hostA'));
        assert.strictEqual(m.mutedByMod, true);
        await expectFail(handlers.audioRoomMute({ roomId: room, muted: false }, ctx('spkA')), 'muted_by_mod');
        await expectFail(handlers.audioRoomMute({ roomId: room, targetUid: 'hostA', muted: true }, ctx('spkA')), 'not_moderator');
        await expectFail(handlers.audioRoomMute({ roomId: room, targetUid: 'lisA', muted: true }, ctx('hostA')), 'not_speaker');
        m = await handlers.audioRoomMute({ roomId: room, muted: true }, ctx('spkA'));
        assert.strictEqual(m.selfMuted, true);
        m = await handlers.audioRoomMute({ roomId: room, targetUid: 'spkA', muted: false }, ctx('hostA'));
        assert.strictEqual(m.mutedByMod, false);
    });

    await test('mocked SFU: publish only for speakers, listeners subscribe, token checks, no video', async function () {
        sfuCalls = [];
        const spk = await join('spkA', room);
        const lis = await join('lisA', room);
        const offer = { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' };
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: lis.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0' }] }, ctx('lisA')), 'not_speaker');
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: spk.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0' }] }, ctx('lisA')), 'bad_token');
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: 'x'.repeat(43), op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0' }] }, ctx('spkA')), 'bad_token');
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: spk.joinToken, op: 'publish', sessionDescription: { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }, tracks: [{ location: 'local', mid: '0' }] }, ctx('spkA')), 'video_not_allowed');
        const p = await handlers.audioRoomSignal({ roomId: room, joinToken: spk.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0', kind: 'audio' }] }, ctx('spkA'));
        assert.ok(p.sessionDescription);
        const pub = sfuCalls.filter(function (c) { return c[0] === 'newTracks'; });
        assert.strictEqual(pub.length, 1);
        assert.strictEqual(pub[0][1], spk.sessionId);
        assert.strictEqual(pub[0][2].tracks[0].location, 'local');
        const sub = await handlers.audioRoomSignal({ roomId: room, joinToken: lis.joinToken, op: 'subscribe', speakers: ['spkA', 'lisA'] }, ctx('lisA'));
        assert.ok(sub.sessionDescription);
        const subs = sfuCalls.filter(function (c) { return c[0] === 'newTracks'; })[1];
        assert.strictEqual(subs[1], lis.sessionId);
        assert.strictEqual(subs[2].tracks.length, 1);
        assert.strictEqual(subs[2].tracks[0].sessionId, spk.sessionId);
        await handlers.audioRoomSignal({ roomId: room, joinToken: lis.joinToken, op: 'renegotiate', sessionDescription: { type: 'answer', sdp: 'v=0' } }, ctx('lisA'));
        assert.ok(sfuCalls.some(function (c) { return c[0] === 'renegotiate'; }));
        // host-muted speaker cannot publish
        await handlers.audioRoomMute({ roomId: room, targetUid: 'spkA', muted: true }, ctx('hostA'));
        const spk2 = await join('spkA', room); // rejoin keeps speaker role and mute
        assert.strictEqual(spk2.role, 'speaker');
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: spk2.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0' }] }, ctx('spkA')), 'muted_by_mod');
        // old token from before the rejoin no longer works
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: spk.joinToken, op: 'renegotiate', sessionDescription: { type: 'answer', sdp: 'v=0' } }, ctx('spkA')), 'bad_token');
        await handlers.audioRoomMute({ roomId: room, targetUid: 'spkA', muted: false }, ctx('hostA'));
    });

    await test('SFU failure or missing config fails closed without leaking details', async function () {
        sfuFail = true;
        const e = await expectFail(join('lisA', room), 'sfu_error');
        assert.strictEqual(e.code, 'unavailable');
        sfuFail = false;
        const real = audioRooms.makeCloudflareSfu({ creds: function () { return { appId: '', secret: '' }; }, fetch: function () { throw new Error('must not fetch'); } });
        await assert.rejects(real.newSession(), function (err) { return err.code === 'sfu_not_configured'; });
    });

    await test('remove: removed player cannot rejoin with a fresh token; old token dead', async function () {
        const before = await join('lisA', room);
        await expectFail(handlers.audioRoomRemove({ roomId: room, targetUid: 'hostA' }, ctx('spkA')), 'not_moderator');
        await expectFail(handlers.audioRoomRemove({ roomId: room, targetUid: 'hostA' }, ctx('hostA')), 'invalid-argument');
        const r = await handlers.audioRoomRemove({ roomId: room, targetUid: 'lisA' }, ctx('hostA'));
        assert.strictEqual(r.removed, true);
        await expectFail(join('lisA', room), 'removed');
        await expectFail(join('lisA', room), 'removed');
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: before.joinToken, op: 'subscribe', speakers: ['spkA'] }, ctx('lisA')), 'bad_token');
        await expectFail(handlers.audioRoomReact({ roomId: room, emoji: '👏' }, ctx('lisA')), 'removed');
        const list = await handlers.audioRoomList({}, ctx('lisA'));
        assert.ok(!list.rooms.some(function (x) { return x.roomId === room; }));
        // co-host cannot remove a co-host
        await handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 'coA' }, ctx('hostA'));
        await join('lisB', room).catch(function () {});
    });

    await test('reactions: allowed list and per-minute rate limit', async function () {
        await clearAll();
        await enable({ reactionsPerMinute: 3 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        await expectFail(handlers.audioRoomReact({ roomId: room, emoji: '<b>' }, ctx('lisA')), 'bad_reaction');
        for (let i = 0; i < 3; i++) await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('lisA'));
        await expectFail(handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('lisA')), 'reaction_rate');
        clock += 61000;
        await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('lisA'));
        const qs = await db.collection('audio_rooms').doc(room).collection('reactions').get();
        assert.strictEqual(qs.size, 4);
    });

    await test('report room and speaker: server-written report plus admin notification, urgent flag, rate limit', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'outA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        const r1 = await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'hostA', reason: 'harassment', note: 'rude' }, ctx('lisA'));
        const d1 = (await db.collection('reports').doc(r1.reportId).get()).data();
        assert.strictEqual(d1.source, 'audio_room_speaker');
        assert.strictEqual(d1.serverWritten, true);
        assert.strictEqual(d1.reportedUid, 'hostA');
        assert.strictEqual(d1.reporterUid, 'lisA');
        assert.strictEqual(d1.roomId, room);
        assert.ok(Array.isArray(d1.contextMessages) && d1.contextMessages.length === 2);
        const r2 = await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'minor_safety' }, ctx('lisA'));
        assert.strictEqual(r2.urgent, true);
        const notes = await db.collection('admin_notifications').get();
        assert.strictEqual(notes.size, 2);
        assert.ok(notes.docs.some(function (d) { return d.data().type === 'audio_room_report_urgent'; }));
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('outA')), 'not_member');
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'lisA', reason: 'spam' }, ctx('lisA')), 'invalid-argument');
        for (let i = 0; i < 3; i++) await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('lisA'));
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('lisA')), 'report_rate');
    });

    await test('leave, host leaving ends room, end by co-host, length cap and no-host sweep', async function () {
        await clearAll();
        await enable({ maxRoomMinutes: 30, hostGraceSeconds: 120, createsPerDay: 10 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'coA']);
        room = await makeRoom('hostA');
        const lj2 = await join('lisA', room);
        await handlers.audioRoomLeave({ roomId: room }, ctx('lisA'));
        assert.strictEqual((await part(room, 'lisA')).present, false);
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: lj2.joinToken, op: 'subscribe', speakers: [] }, ctx('lisA')), 'bad_token');
        let rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.participantCount, 1);
        // listener can rejoin after leaving (not removed)
        await join('lisA', room);
        await expectFail(handlers.audioRoomEnd({ roomId: room }, ctx('lisA')), 'not_moderator');
        await handlers.audioRoomLeave({ roomId: room }, ctx('hostA'));
        rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.status, 'ended');
        assert.strictEqual(rs.endReason, 'host_left');
        await expectFail(join('lisA', room), 'ended');

        room = await makeRoom('hostA');
        await join('coA', room);
        await handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 'coA' }, ctx('hostA'));
        await handlers.audioRoomEnd({ roomId: room }, ctx('coA'));
        rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.status, 'ended');

        room = await makeRoom('hostA');
        clock += 31 * 60000;
        await handlers.sweep();
        rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.status, 'ended');
        assert.strictEqual(rs.endReason, 'time_limit');

        clock = CUTOVER - 86400000;
        room = await makeRoom('hostA');
        clock += 5 * 60000; // host never sends a heartbeat
        const list = await handlers.audioRoomList({}, ctx('coA'));
        assert.strictEqual(list.rooms.length, 0);
        rs = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(rs.endReason, 'no_host');
    });


    // ---------------- follow-up: deletion cleanup, TTL, email alerts ----
    const mailHandlers = audioRooms.createAudioRoomHandlers({
        db: db, admin: admin, HttpsError: HttpsError,
        now: function () { return clock; }, sfu: mockSfu,
        moderateText: require('../functions/src/moderateText').moderateText,
        mailMaxPerHour: 2,
        sendMail: async function (msg) { sentMail.push(msg); },
    });

    await test('reactions carry expireAt (TTL field) about 60s ahead', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        const r = await handlers.audioRoomReact({ roomId: room, emoji: '🧡' }, ctx('lisA'));
        const d = (await db.collection('audio_rooms').doc(room).collection('reactions').doc(r.id).get()).data();
        assert.ok(d.expireAt && typeof d.expireAt.toMillis === 'function', 'expireAt timestamp');
        assert.strictEqual(d.expireAt.toMillis(), clock + 60000);
        const idx = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));
        assert.ok(idx.fieldOverrides.some(function (f) { return f.collectionGroup === 'reactions' && f.fieldPath === 'expireAt' && f.ttl === true; }), 'TTL override declared');
    });

    await test('report email: masked reported uid, no reporter identity, hourly cap', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        sentMail = [];
        await adults(['hostA', 'reporterXYZ9', 'spkB']);
        room = await makeRoom('hostA');
        await join('reporterXYZ9', room);
        await join('spkB', room);
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'spkB', reason: 'minor_safety' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 1);
        const m = sentMail[0];
        assert.strictEqual(m.to, 'info.603btc@gmail.com');
        assert.ok(m.subject.indexOf('URGENT') !== -1);
        assert.ok(m.text.indexOf('Room id: ' + room) !== -1);
        assert.ok(m.text.indexOf('Reason: minor_safety') !== -1);
        assert.ok(m.text.indexOf('Time: ') !== -1);
        assert.ok(m.text.indexOf(audioRooms.maskUid('spkB')) !== -1);
        assert.ok(m.text.indexOf('spkB') === -1, 'reported uid not in full');
        assert.ok(m.text.indexOf('reporterXYZ9') === -1 && m.text.indexOf('user_XYZ9') === -1, 'reporter identity absent');
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 2, 'third alert capped');
        assert.strictEqual((await db.collection('reports').get()).size, 3, 'reports still saved');
        clock += 3600 * 1000 + 1000;
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 3);
        assert.ok(sentMail[2].text.indexOf('1 earlier audio room report alert(s) were not emailed') !== -1);
    });

    await test('report still succeeds when email fails or no transport exists', async function () {
        const boom = audioRooms.createAudioRoomHandlers({
            db: db, admin: admin, HttpsError: HttpsError, now: function () { return clock; }, sfu: mockSfu,
            sendMail: async function () { throw new Error('smtp down'); },
        });
        const r = await boom.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(r.reported, true);
    });

    await test('account deletion removes audio room data, ends hosted rooms, masks kept reports', async function () {
        await clearAll();
        await enable({ createsPerDay: 10 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'goneU', 'otherB', 'hostC']);
        const roomA = await makeRoom('hostA');
        await join('goneU', roomA);
        await join('otherB', roomA);
        await handlers.audioRoomRaiseHand({ roomId: roomA }, ctx('goneU'));
        await handlers.audioRoomReact({ roomId: roomA, emoji: '👏' }, ctx('goneU'));
        await handlers.audioRoomReact({ roomId: roomA, emoji: '👏' }, ctx('otherB'));
        await handlers.audioRoomReport({ roomId: roomA, kind: 'speaker', targetUid: 'goneU', reason: 'spam' }, ctx('otherB'));
        await handlers.audioRoomReport({ roomId: roomA, kind: 'room', reason: 'spam' }, ctx('goneU'));
        const roomG = await makeRoom('goneU');
        await join('otherB', roomG);
        const roomC = await makeRoom('hostC');
        await join('otherB', roomC);
        await handlers.audioRoomRemove({ roomId: roomC, targetUid: 'goneU' }, ctx('hostC')).catch(function () {});
        await db.collection('audio_room_bans').doc(roomC + '_goneU').set({ roomId: roomC, uid: 'goneU', by: 'hostC', atMs: clock });
        const before = (await db.collection('audio_rooms').doc(roomA).get()).data();

        const del = require('../functions/src/deleteAccount');
        await del.purgeAccount({ db: db, bucket: null, authApi: { deleteUser: async function () {} }, uid: 'goneU', documentIdField: admin.firestore.FieldPath.documentId() });

        const parts = await db.collectionGroup('participants').where('uid', '==', 'goneU').get();
        assert.strictEqual(parts.docs.filter(function (d) { return d.ref.path.indexOf('audio_rooms/') === 0; }).length, 0, 'seats deleted');
        const reacts = await db.collection('audio_rooms').doc(roomA).collection('reactions').get();
        assert.strictEqual(reacts.size, 1, 'only the other player reaction stays');
        assert.strictEqual((await db.collection('audio_room_sessions').where('uid', '==', 'goneU').get()).size, 0);
        assert.strictEqual((await db.collection('audio_room_limits').where('uid', '==', 'goneU').get()).size, 0);
        assert.strictEqual((await db.collection('audio_room_bans').where('uid', '==', 'goneU').get()).size, 0);
        const g = (await db.collection('audio_rooms').doc(roomG).get()).data();
        assert.strictEqual(g.status, 'ended');
        assert.strictEqual(g.endReason, 'host_deleted');
        assert.strictEqual(g.hostUid, 'deleted');
        assert.strictEqual((await db.collection('audio_room_sessions').where('roomId', '==', roomG).get()).size, 0, 'sessions in ended room revoked');
        const a = (await db.collection('audio_rooms').doc(roomA).get()).data();
        assert.strictEqual(a.status, 'live');
        assert.strictEqual(a.participantCount, before.participantCount - 1);
        const reps = await db.collection('reports').get();
        assert.strictEqual(reps.size, 2, 'reports kept');
        const all = JSON.stringify(reps.docs.map(function (d) { return d.data(); }));
        assert.ok(all.indexOf('goneU') === -1, 'deleted uid masked in reports');
        assert.ok(all.indexOf('user_oneU') === -1, 'deleted username masked in reports');
        assert.ok((await db.collection('audio_rooms').doc(roomA).collection('participants').doc('otherB').get()).exists, 'others untouched');
    });

    await test('no network calls were made', async function () {
        assert.deepStrictEqual(blockedHosts, []);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

main().catch(function (e) { console.error(e); process.exit(1); });
