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
let mockMidSeq = 0;
let sfuFail = false;
let sentMail = [];
let sfuTracks = {};
async function mediaOf(roomId, uid) {
    const s = await db.collection('audio_room_media').doc(roomId + '__' + uid).get();
    return s.exists ? s.data() : null;
}
function closedSids() {
    return sfuCalls.filter(function (c) { return c[0] === 'closeTracks'; }).map(function (c) { return c[1]; });
}
const mockSfu = {
    newSession: async function () { sfuCalls.push(['newSession']); if (sfuFail) throw new Error('boom'); sfuSeq++; return { sessionId: 'sess' + sfuSeq + 'abcdef' }; },
    newTracks: async function (sid, body) { sfuCalls.push(['newTracks', sid, body]); const req = (body && body.tracks) || []; return { sessionDescription: { type: 'answer', sdp: 'v=0' }, tracks: req.map(function (t, i) { return { mid: t.location === 'local' ? String(t.mid) : String(10 + ((mockMidSeq++) % 80)) }; }) }; },
    renegotiate: async function (sid, body) { sfuCalls.push(['renegotiate', sid, body]); return {}; },
    closeTracks: async function (sid, body) { sfuCalls.push(['closeTracks', sid, body]); return {}; },
    getSession: async function (sid) { sfuCalls.push(['getSession', sid]); return { tracks: sfuTracks[sid] || [] }; },
};

class HttpsError extends Error {
    constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

const handlers = autoAgree(audioRooms.createAudioRoomHandlers({
    db: db,
    admin: admin,
    HttpsError: HttpsError,
    now: function () { return clock; },
    sfu: mockSfu,
    moderateText: require('../functions/src/moderateText').moderateText,
}));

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
    for (const col of ['audio_room_media', 'users', 'faucet_ledger', 'account_locks', 'premium_entitlements', 'audio_rooms', 'audio_room_sessions', 'audio_room_limits', 'audio_room_bans', 'reports', 'admin_notifications', 'config']) {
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

// Legal: tests agree first unless they pass { noAgree: true }.
const AGREE_V = 'audio-rooms-phase1-v1';
async function agreeFor(h, uid, action, roomId) {
    try { await h.audioRoomAgree({ action: action, roomId: roomId, policyVersion: AGREE_V }, ctx(uid)); } catch (e) { /* the call under test reports the refusal */ }
}
function autoAgree(h) {
    const create = h.audioRoomCreate;
    const joinFn = h.audioRoomJoin;
    h.audioRoomCreate = async function (data, context, opts) {
        if (!(opts && opts.noAgree) && context && context.auth) await agreeFor(h, context.auth.uid, 'start');
        return create(data, context);
    };
    h.audioRoomJoin = async function (data, context, opts) {
        if (!(opts && opts.noAgree) && context && context.auth) await agreeFor(h, context.auth.uid, 'join', data && data.roomId);
        return joinFn(data, context);
    };
    return h;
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
        // Signed-out visitors only get the generic teaser flag.
        assert.deepStrictEqual(await handlers.audioRoomStatus({}, {}), { enabled: true });
        await expectFail(handlers.audioRoomList({}, {}), null);
        await expectFail(handlers.audioRoomJoin({ roomId: typeof room === 'string' ? room : (room.roomId || room.id) }, {}), null);
        await expectFail(handlers.audioRoomCreate({ title: 'Signed out room' }, {}), null);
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
        assert.ok(j.joinToken);
        assert.strictEqual(j.sessionId, undefined, 'Cloudflare session id not returned');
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
        assert.strictEqual(pub[0][1], (await mediaOf(room, 'spkA')).cfSessionId);
        assert.strictEqual(pub[0][2].tracks[0].location, 'local');
        const sub = await handlers.audioRoomSignal({ roomId: room, joinToken: lis.joinToken, op: 'subscribe', speakers: ['spkA', 'lisA'] }, ctx('lisA'));
        assert.ok(sub.sessionDescription);
        const subs = sfuCalls.filter(function (c) { return c[0] === 'newTracks'; })[1];
        assert.strictEqual(subs[1], (await mediaOf(room, 'lisA')).cfSessionId);
        assert.strictEqual(subs[2].tracks.length, 1);
        assert.strictEqual(subs[2].tracks[0].sessionId, (await mediaOf(room, 'spkA')).cfSessionId);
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
        // One open report per reporter, room and target per hour, so the
        // hourly limit is reached with different targets.
        await adults(['outB', 'outC']);
        await join('outA', room);
        await join('outB', room);
        await join('outC', room);
        await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'outB', reason: 'spam' }, ctx('lisA'));
        await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'outC', reason: 'spam' }, ctx('lisA'));
        await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'outA', reason: 'spam' }, ctx('lisA'));
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('lisA')), 'duplicate_report');
        await adults(['outD']);
        await join('outD', room);
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'outD', reason: 'spam' }, ctx('lisA')), 'report_rate');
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
    const mailHandlers = autoAgree(audioRooms.createAudioRoomHandlers({
        db: db, admin: admin, HttpsError: HttpsError,
        now: function () { return clock; }, sfu: mockSfu,
        moderateText: require('../functions/src/moderateText').moderateText,
        mailMaxPerHour: 2,
        sendMail: async function (msg) { sentMail.push(msg); },
    }));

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

    await test('report email: masked reported uid, no reporter identity, per-reporter cap with one pending notice', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        sentMail = [];
        await adults(['hostA', 'reporterXYZ9', 'reporterQ2', 'spkB']);
        room = await makeRoom('hostA');
        await join('reporterXYZ9', room);
        await join('reporterQ2', room);
        await join('spkB', room);
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'spkB', reason: 'minor_safety' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 1);
        const m = sentMail[0];
        assert.strictEqual(m.to, 'info.603btc@gmail.com');
        assert.ok(m.subject.indexOf('URGENT') !== -1);
        assert.ok(m.text.indexOf('Room id: ' + room) !== -1);
        assert.ok(m.text.indexOf('Reason: minor_safety') !== -1);
        assert.ok(m.text.indexOf('Time: ') !== -1);
        assert.ok(m.text.indexOf('spkB') === -1, 'reported uid not in full');
        assert.ok(m.text.indexOf('reporterXYZ9') === -1 && m.text.indexOf('user_XYZ9') === -1, 'reporter identity absent');
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'hostA', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 3, 'third alert suppressed, one pending notice sent');
        assert.strictEqual(sentMail[2].subject, 'Audio room reports: more reports pending');
        assert.ok(sentMail[2].text.indexOf('More reports pending: 1 ') === 0);
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'reporterQ2', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 3, 'no second pending notice in the same window');
        // another reporter is not silenced by the first reporter's spam
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterQ2'));
        assert.strictEqual(sentMail.length, 4);
        assert.ok(sentMail[3].subject.indexOf('Audio room report') === 0);
        assert.strictEqual((await db.collection('reports').get()).size, 5, 'reports still saved');
        clock += 3600 * 1000 + 1000;
        await mailHandlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('reporterXYZ9'));
        assert.strictEqual(sentMail.length, 5);
        // The other reporter's alert already named the 2 skipped alerts, so
        // they are not repeated an hour later.
        assert.ok(sentMail[3].text.indexOf('2 earlier audio room report alert(s) were not emailed') !== -1);
        assert.ok(sentMail[4].text.indexOf('earlier audio room report alert(s)') === -1);
    });

    await test('M3: classroom, family and student seats are refused before and after the cutover', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA']);
        const room = await makeRoom('hostA');
        const seats = { seatC: { classroomSeat: true }, seatF: { familySeat: true }, seatS: { isStudent: true }, seatL: { accountType: 'student' }, seatM: { premium: { family: true } } };
        for (const u of Object.keys(seats)) {
            await putUser(u, Object.assign({ over18: true }, seats[u]));
            await expectFail(join(u, room), 'seat');
            await expectFail(handlers.audioRoomCreate({ title: 'Seat room title' }, ctx(u)), 'seat');
            const st = await handlers.audioRoomStatus({}, ctx(u));
            assert.strictEqual(st.eligible, false, u);
        }
        clock = CUTOVER + 1000;
        await expectFail(join('seatC', room), 'seat');
    });

    await test('L3: guest check is used; bare anonymous guest refused even with a username', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'anonNamed']);
        const room = await makeRoom('hostA');
        let asked = 0;
        const guestHandlers = autoAgree(audioRooms.createAudioRoomHandlers({
            db: db, admin: admin, HttpsError: HttpsError, now: function () { return clock; }, sfu: mockSfu,
            isGuest: async function () { asked++; return true; },
        }));
        const anonCtx = { auth: { uid: 'anonNamed', token: { firebase: { sign_in_provider: 'anonymous' } } } };
        const j = await guestHandlers.audioRoomJoin({ roomId: room }, anonCtx);
        assert.strictEqual(j.role, 'listener', 'username account on anonymous auth still allowed');
        assert.ok(asked > 0, 'isGuest consulted');
        await db.collection('users').doc('anonNamed').set({ username: '' }, { merge: true });
        await expectFail(guestHandlers.audioRoomJoin({ roomId: room }, anonCtx), 'guest');
    });

    await test('L2: join tokens last at most 1 hour', async function () {
        await clearAll();
        await enable({ maxRoomMinutes: 240 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        const j = await join('lisA', room);
        assert.ok(j.expiresAtMs - clock <= 3600 * 1000);
        assert.strictEqual(j.expiresAtMs - clock, 3600 * 1000);
    });

    await test('L1: a co-host who left cannot end the room', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'coA']);
        const room = await makeRoom('hostA');
        await join('hostA', room);
        await join('coA', room);
        await handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 'coA' }, ctx('hostA'));
        await handlers.audioRoomLeave({ roomId: room }, ctx('coA'));
        await expectFail(handlers.audioRoomEnd({ roomId: room }, ctx('coA')), 'not_moderator');
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'live');
    });

    await test('M1: participant docs never hold Cloudflare session ids or track mids', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        const hj = await join('hostA', room);
        await join('lisA', room);
        const offer = { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' };
        await handlers.audioRoomSignal({ roomId: room, joinToken: hj.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0', kind: 'audio' }] }, ctx('hostA'));
        const parts = await db.collection('audio_rooms').doc(room).collection('participants').get();
        parts.forEach(function (d) {
            const p = d.data();
            assert.ok(!('cfSessionId' in p) && !('publishedMid' in p) && !('subscribedMids' in p), 'no SFU ids on participant');
        });
        const media = await mediaOf(room, 'hostA');
        assert.ok(media && media.cfSessionId && media.publishedMid === '0');
    });

    await test('M4: remove closes the whole SFU session (listener too); end and host deletion close every session', async function () {
        await clearAll();
        await enable({ createsPerDay: 10 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'lisB', 'spkA']);
        let room = await makeRoom('hostA');
        await join('hostA', room);
        const la = await join('lisA', room);
        await join('lisB', room);
        const spk = await join('spkA', room);
        const offer = { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' };
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 'spkA' }, ctx('hostA'));
        await handlers.audioRoomSignal({ roomId: room, joinToken: spk.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0', kind: 'audio' }] }, ctx('spkA'));
        const lisSid = (await mediaOf(room, 'lisA')).cfSessionId;
        const spkSid = (await mediaOf(room, 'spkA')).cfSessionId;
        sfuTracks[lisSid] = [{ mid: '1', location: 'remote', status: 'active' }];
        // listener subscribes; record returned mid
        sfuCalls = [];
        await handlers.audioRoomRemove({ roomId: room, targetUid: 'lisA' }, ctx('hostA'));
        assert.ok(closedSids().indexOf(lisSid) !== -1, 'removed listener session closed');
        const lc = sfuCalls.filter(function (c) { return c[0] === 'closeTracks' && c[1] === lisSid; })[0];
        assert.deepStrictEqual(lc[2].tracks, [{ mid: '1' }]);
        assert.strictEqual(await mediaOf(room, 'lisA'), null);
        await expectFail(handlers.audioRoomSignal({ roomId: room, joinToken: la.joinToken, op: 'subscribe', speakers: ['spkA'] }, ctx('lisA')), 'bad_token');
        // demotion closes mic and clears publishedMid
        sfuCalls = [];
        await handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 'spkA' }, ctx('hostA'));
        assert.ok(closedSids().indexOf(spkSid) !== -1);
        assert.strictEqual((await mediaOf(room, 'spkA')).publishedMid, null);
        // removed speaker: whole session closed
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 'spkA' }, ctx('hostA'));
        sfuCalls = [];
        await handlers.audioRoomRemove({ roomId: room, targetUid: 'spkA' }, ctx('hostA'));
        assert.ok(closedSids().indexOf(spkSid) !== -1);
        // end closes every remaining session, listeners included
        const lbSid = (await mediaOf(room, 'lisB')).cfSessionId;
        sfuTracks[lbSid] = [{ mid: '2', status: 'active' }];
        const hSid = (await mediaOf(room, 'hostA')).cfSessionId;
        sfuTracks[hSid] = [{ mid: '0', status: 'active' }];
        sfuCalls = [];
        await handlers.audioRoomEnd({ roomId: room }, ctx('hostA'));
        assert.ok(closedSids().indexOf(lbSid) !== -1, 'listener closed on end');
        assert.ok(closedSids().indexOf(hSid) !== -1, 'host closed on end');
        assert.strictEqual((await db.collection('audio_room_media').where('roomId', '==', room).get()).size, 0);

        // host deletion closes every session in the hosted room and scrubs the note
        room = await makeRoom('hostA');
        await join('hostA', room);
        await join('lisB', room);
        await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'other', note: 'my name is secret' }, ctx('hostA'));
        const bSid = (await mediaOf(room, 'lisB')).cfSessionId;
        sfuTracks[bSid] = [{ mid: '3', status: 'active' }];
        sfuCalls = [];
        await audioRooms.cleanupAudioRoomsForAccount(db, 'hostA', null, mockSfu);
        assert.ok(closedSids().indexOf(bSid) !== -1, 'listener session closed on host deletion');
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'ended');
        const reps = await db.collection('reports').where('reporterUid', '==', 'deleted').get();
        assert.ok(reps.size >= 1);
        reps.forEach(function (d) { assert.strictEqual(d.data().note, ''); });
    });

    await test('report still succeeds when email fails or no transport exists', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'reporterXYZ9']);
        room = await makeRoom('hostA');
        await join('reporterXYZ9', room);
        const boom = autoAgree(audioRooms.createAudioRoomHandlers({
            db: db, admin: admin, HttpsError: HttpsError, now: function () { return clock; }, sfu: mockSfu,
            sendMail: async function () { throw new Error('smtp down'); },
        }));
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


    await test('Scale 1: status and list never mint an SFU session; only join does', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        sfuCalls = [];
        await handlers.audioRoomStatus({}, ctx('lisA'));
        await handlers.audioRoomList({}, ctx('lisA'));
        assert.strictEqual(sfuCalls.filter(function (c) { return c[0] === 'newSession'; }).length, 0);
        assert.strictEqual((await db.collection('audio_room_media').get()).size, 0);
        await join('lisA', room);
        assert.strictEqual(sfuCalls.filter(function (c) { return c[0] === 'newSession'; }).length, 1);
        const client = fs.readFileSync(path.join(root, 'audio-rooms.js'), 'utf8');
        const peerAt = client.indexOf('new RTCPeerConnection');
        assert.ok(peerAt > 0);
        assert.strictEqual((client.match(/new RTCPeerConnection/g) || []).length, 1);
        assert.ok(/function setupPeer\(\)/.test(client));
        // setupPeer is only called from the two join paths (original and chat UI).
        const calls = client.match(/setupPeer\(\)/g) || [];
        assert.strictEqual(calls.length, 3, 'definition + original join + chat UI join');
        const joinBody = client.slice(client.indexOf('function joinRoom('), client.indexOf('function openPanel('));
        assert.strictEqual((joinBody.match(/setupPeer\(\)/g) || []).length, 2);
    });

    await test('Scale 2: at most 6 active speakers (host included), server enforced', async function () {
        await clearAll();
        await enable({ maxSpeakers: 30 });
        clock = CUTOVER - 86400000;
        const ids = ['hostA', 's1', 's2', 's3', 's4', 's5', 's6'];
        await adults(ids);
        const room = await makeRoom('hostA');
        await join('hostA', room);
        for (const u of ids.slice(1)) await join(u, room);
        for (const u of ['s1', 's2', 's3', 's4']) {
            await handlers.audioRoomRaiseHand({ roomId: room }, ctx(u));
            await handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: u }, ctx('hostA'));
        }
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 's5' }, ctx('hostA'));
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().speakerCount, 6);
        await handlers.audioRoomRaiseHand({ roomId: room }, ctx('s6'));
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: 's6' }, ctx('hostA')), 'speaker_cap');
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 's6' }, ctx('hostA')), 'speaker_cap');
        await expectFail(handlers.audioRoomSetRole({ roomId: room, action: 'make_cohost', targetUid: 's6' }, ctx('hostA')), 'speaker_cap');
        // freeing a slot lets the next one up
        await handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 's1' }, ctx('hostA'));
        const r = await handlers.audioRoomSetRole({ roomId: room, action: 'accept_hand', targetUid: 's6' }, ctx('hostA'));
        assert.strictEqual(r.role, 'speaker');
    });

    await test('Scale 4: empty rooms close after about 5 minutes, with their SFU sessions', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('hostA', room);
        await join('lisA', room);
        // host leaves: room ends right away (host_left), unchanged behaviour
        await handlers.audioRoomLeave({ roomId: room }, ctx('lisA'));
        // everyone goes stale: sweep marks them left, room becomes empty
        clock += 100 * 1000;
        await handlers.sweep();
        let r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(r.participantCount, 0);
        assert.strictEqual(r.status, 'live');
        assert.ok(r.emptySinceMs);
        const t0 = clock;
        clock = t0 + 4 * 60 * 1000;
        await handlers.sweep();
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'live', 'not yet 5 minutes');
        clock = t0 + 5 * 60 * 1000 + 1000;
        sfuCalls = [];
        await handlers.sweep();
        r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(r.status, 'ended');
        assert.strictEqual(r.endReason, 'empty');
        assert.strictEqual((await db.collection('audio_room_media').where('roomId', '==', room).get()).size, 0);
        assert.strictEqual((await db.collection('audio_room_sessions').where('roomId', '==', room).get()).size, 0);
    });

    await test('Scale 4b: someone joining again clears the empty timer', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA']);
        const room = await makeRoom('hostA');
        await join('hostA', room);
        clock += 100 * 1000;
        await handlers.sweep();
        assert.ok((await db.collection('audio_rooms').doc(room).get()).data().emptySinceMs);
        await join('hostA', room);
        const r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.ok(!r.emptySinceMs);
        // Keep the host's heartbeat inside the 2 minute host grace.
        for (let i = 0; i < 4; i++) {
            clock += 60 * 1000;
            await handlers.audioRoomHeartbeat({ roomId: room }, ctx('hostA'));
        }
        clock += 2 * 60 * 1000;
        await handlers.audioRoomHeartbeat({ roomId: room }, ctx('hostA'));
        await handlers.sweep();
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'live');
    });

    await test('Cost guard A: live-room cap default 5, friendly message, config raises it, race-safe', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        const hosts = ['capA', 'capB', 'capC', 'capD', 'capE', 'capF', 'capG', 'capH'];
        await adults(hosts);
        for (let i = 0; i < 5; i++) await makeRoom(hosts[i]);
        const e = await expectFail(handlers.audioRoomCreate({ title: 'Sixth room' }, ctx('capF')), 'room_cap');
        assert.strictEqual(e.message, 'All rooms are full, try again soon.');
        await db.collection('config').doc('audioRooms').set({ maxLiveRooms: 7 }, { merge: true });
        await makeRoom('capF');
        // concurrent creates at the cap: only one may pass
        const res = await Promise.allSettled([
            handlers.audioRoomCreate({ title: 'Race room one' }, ctx('capG')),
            handlers.audioRoomCreate({ title: 'Race room two' }, ctx('capH')),
        ]);
        const ok = res.filter(function (r) { return r.status === 'fulfilled'; }).length;
        assert.strictEqual(ok, 1, 'exactly one concurrent create passes the cap');
        const live = await db.collection('audio_rooms').where('status', '==', 'live').get();
        assert.strictEqual(live.size, 7);
    });

    await test('Spam 1: new-host check reads created; unknown join date is too new', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await db.collection('users').doc('freshC').set({ username: 'fresh_c', over18: true, created: admin.firestore.Timestamp.fromMillis(clock - 3600000) });
        await expectFail(handlers.audioRoomCreate({ title: 'Fresh account room' }, ctx('freshC')), 'account_too_new');
        await db.collection('users').doc('oldC').set({ username: 'old_cc', over18: true, created: admin.firestore.Timestamp.fromMillis(clock - 3 * 86400000) });
        assert.ok(await makeRoom('oldC'));
        await db.collection('users').doc('noDate').set({ username: 'nodate_u', over18: true, joinedAt: OLD });
        await expectFail(handlers.audioRoomCreate({ title: 'No join date room' }, ctx('noDate')), 'account_too_new');
    });

    await test('Spam 2 and 3: reserved staff titles and disguised links are refused', async function () {
        await clearAll();
        await enable({ createsPerDay: 50 });
        clock = CUTOVER - 86400000;
        await adults(['titleA']);
        const reserved = ['Official Bitcoin Quest giveaway, hosted by Admin', 'Nacho AMA tonight', 'Support desk open', 'Talk with Rufus', 'phil live'];
        for (const t of reserved) await expectFail(handlers.audioRoomCreate({ title: t }, ctx('titleA')), 'reserved_title');
        const links = ['example[.]com', 'example dot com', 'example . com', 'example\u3002com', 't\u2024me/abc', 'exampl\u0435.com', 'example.live', 'lnurl1dp68gurn8ghj7', 'visit\u200b evil.com', 'evil(.)com'];
        for (const t of links) await expectFail(handlers.audioRoomCreate({ title: t }, ctx('titleA')), 'bad_title');
        const ok = await handlers.audioRoomCreate({ title: 'Modern money chat\u202e' }, ctx('titleA'));
        const saved = (await db.collection('audio_rooms').doc(ok.roomId).get()).data().title;
        assert.strictEqual(saved, 'Modern money chat', 'bidi char stripped');
    });

    await test('Spam 4: body.urgent is ignored; urgency comes from the reason', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        const r = await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam', urgent: true }, ctx('lisA'));
        assert.strictEqual(r.urgent, false);
        assert.strictEqual((await db.collection('reports').doc(r.reportId).get()).data().urgent, false);
    });

    await test('Spam 5: raise hand skips no-op writes and has a cooldown', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        await handlers.audioRoomRaiseHand({ roomId: room, raised: true }, ctx('lisA'));
        const again = await handlers.audioRoomRaiseHand({ roomId: room, raised: true }, ctx('lisA'));
        assert.strictEqual(again.unchanged, true);
        await expectFail(handlers.audioRoomRaiseHand({ roomId: room, raised: false }, ctx('lisA')), 'hand_cooldown');
        clock += 9000;
        const down = await handlers.audioRoomRaiseHand({ roomId: room, raised: false }, ctx('lisA'));
        assert.strictEqual(down.handRaised, false);
    });

    await test('Spam 6: reactions capped per room per minute', async function () {
        await clearAll();
        await enable({ reactionsPerRoomPerMinute: 3 });
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'rA', 'rB']);
        room = await makeRoom('hostA');
        await join('rA', room);
        await join('rB', room);
        await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('rA'));
        await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('rB'));
        await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('hostA'));
        await expectFail(handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('rA')), 'reaction_room_rate');
        clock += 61000;
        await handlers.audioRoomReact({ roomId: room, emoji: '🔥' }, ctx('rA'));
    });

    await test('Spam 7: one open report per reporter, room and target per hour', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'hostA', reason: 'spam' }, ctx('lisA'));
        await expectFail(handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'hostA', reason: 'harassment' }, ctx('lisA')), 'duplicate_report');
        await handlers.audioRoomReport({ roomId: room, kind: 'room', reason: 'spam' }, ctx('lisA'));
        clock += 3600 * 1000 + 1000;
        await handlers.audioRoomJoin({ roomId: room }, ctx('lisA')).catch(function () {});
        await handlers.audioRoomReport({ roomId: room, kind: 'speaker', targetUid: 'hostA', reason: 'spam' }, ctx('lisA'));
    });

    await test('Spam 8: a failed report email is retried once by the sweep digest', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        sentMail = [];
        let failNext = true;
        const flaky = autoAgree(audioRooms.createAudioRoomHandlers({
            db: db, admin: admin, HttpsError: HttpsError, now: function () { return clock; }, sfu: mockSfu,
            sendMail: async function (msg) { if (failNext) { failNext = false; throw new Error('smtp down'); } sentMail.push(msg); },
        }));
        await adults(['hostA', 'lisA']);
        room = await makeRoom('hostA');
        await join('lisA', room);
        const r = await flaky.audioRoomReport({ roomId: room, kind: 'room', reason: 'minor_safety' }, ctx('lisA'));
        assert.strictEqual(r.reported, true);
        assert.strictEqual(sentMail.length, 0);
        const sw = await flaky.sweep();
        assert.strictEqual(sw.digestRetried, true);
        assert.strictEqual(sentMail.length, 1);
        assert.strictEqual(sentMail[0].subject, 'Audio room reports: more reports pending');
        assert.ok(sentMail[0].text.indexOf(r.reportId) !== -1);
        await flaky.sweep();
        assert.strictEqual(sentMail.length, 1, 'retried only once');
    });

    await test('UX 1: listener can pull a speaker who publishes after the listener joined; unsubscribe drops it', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'spkA']);
        const room = await makeRoom('hostA');
        const lj = await join('lisA', room);
        const sj = await join('spkA', room);
        await handlers.audioRoomSetRole({ roomId: room, action: 'invite_speaker', targetUid: 'spkA' }, ctx('hostA'));
        // speaker has not published yet: nothing pulled
        let r = await handlers.audioRoomSignal({ roomId: room, joinToken: lj.joinToken, op: 'subscribe', speakers: ['spkA', 'hostA'] }, ctx('lisA'));
        assert.deepStrictEqual(r.speakers, []);
        const offer = { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' };
        await handlers.audioRoomSignal({ roomId: room, joinToken: sj.joinToken, op: 'publish', sessionDescription: offer, tracks: [{ location: 'local', mid: '0', kind: 'audio' }] }, ctx('spkA'));
        r = await handlers.audioRoomSignal({ roomId: room, joinToken: lj.joinToken, op: 'subscribe', speakers: ['spkA', 'hostA'] }, ctx('lisA'));
        assert.strictEqual(r.speakers.length, 1);
        assert.strictEqual(r.speakers[0].uid, 'spkA');
        const mid = r.speakers[0].mid;
        // retry does not pull the same speaker twice
        sfuCalls = [];
        r = await handlers.audioRoomSignal({ roomId: room, joinToken: lj.joinToken, op: 'subscribe', speakers: ['spkA'] }, ctx('lisA'));
        assert.deepStrictEqual(r.speakers, []);
        assert.strictEqual(sfuCalls.filter(function (c) { return c[0] === 'newTracks'; }).length, 0);
        // speaker steps down: listener unsubscribes that track
        await handlers.audioRoomSetRole({ roomId: room, action: 'move_to_listener', targetUid: 'spkA' }, ctx('hostA'));
        sfuCalls = [];
        const u = await handlers.audioRoomSignal({ roomId: room, joinToken: lj.joinToken, op: 'unsubscribe', speakers: ['spkA'] }, ctx('lisA'));
        assert.deepStrictEqual(u.closed, [mid]);
        const close = sfuCalls.filter(function (c) { return c[0] === 'closeTracks'; })[0];
        assert.deepStrictEqual(close[2].tracks, [{ mid: mid }]);
        assert.deepStrictEqual((await mediaOf(room, 'lisA')).subscribedSpeakers, {});
    });

    await test('UX 2: M3 seats refused by the join and create callables directly, even with paid Premium after cutover', async function () {
        await clearAll();
        await enable();
        await adults(['hostA']);
        clock = CUTOVER - 86400000;
        const room = await makeRoom('hostA');
        const seats = { seatC2: { classroomSeat: true }, seatF2: { familySeat: true }, seatS2: { isStudent: true } };
        for (const when of [CUTOVER - 86400000, CUTOVER + 3600000]) {
            clock = when;
            for (const uid of Object.keys(seats)) {
                await putUser(uid, Object.assign({ over18: true }, seats[uid]));
                await paid(uid);
                const j = await expectFail(handlers.audioRoomJoin({ roomId: room }, ctx(uid)), 'seat');
                assert.strictEqual(j.code, 'permission-denied');
                await expectFail(handlers.audioRoomCreate({ title: 'Seat direct call' }, ctx(uid)), 'seat');
                assert.strictEqual(await part(room, uid), null, 'no seat joined');
            }
        }
    });


    await test('Legal 2: Agree is required before every create and join, recorded with version and time, fails closed', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'lisB']);
        await expectFail(handlers.audioRoomCreate({ title: 'No agree room' }, ctx('hostA'), { noAgree: true }), 'agreement_required');
        await expectFail(handlers.audioRoomAgree({ action: 'start', policyVersion: 'old' }, ctx('hostA')), 'policy_version');
        const a = await handlers.audioRoomAgree({ action: 'start', policyVersion: AGREE_V }, ctx('hostA'));
        assert.strictEqual(a.agreed, true);
        const rec = (await db.collection('audio_room_agreements').doc('hostA').get()).data();
        assert.strictEqual(rec.policyVersion, AGREE_V);
        assert.strictEqual(rec.agreedAtMs, clock);
        const room = await makeRoom('hostA');
        // host join right after start is covered once
        const hj = await handlers.audioRoomJoin({ roomId: room }, ctx('hostA'), { noAgree: true });
        assert.strictEqual(hj.role, 'host');
        // a start agreement cannot be reused for another start
        await expectFail(handlers.audioRoomCreate({ title: 'Reuse agree' }, ctx('hostA'), { noAgree: true }), 'agreement_required');
        // listener must agree for this room
        await expectFail(handlers.audioRoomJoin({ roomId: room }, ctx('lisA'), { noAgree: true }), 'agreement_required');
        await handlers.audioRoomAgree({ action: 'join', roomId: room, policyVersion: AGREE_V }, ctx('lisA'));
        assert.strictEqual((await handlers.audioRoomJoin({ roomId: room }, ctx('lisA'), { noAgree: true })).role, 'listener');
        // used up: joining again needs a new tap
        await handlers.audioRoomLeave({ roomId: room }, ctx('lisA'));
        await expectFail(handlers.audioRoomJoin({ roomId: room }, ctx('lisA'), { noAgree: true }), 'agreement_required');
        // expired agreement fails closed
        await handlers.audioRoomAgree({ action: 'join', roomId: room, policyVersion: AGREE_V }, ctx('lisB'));
        clock += 11 * 60 * 1000;
        await expectFail(handlers.audioRoomJoin({ roomId: room }, ctx('lisB'), { noAgree: true }), 'agreement_required');
        // agreement for another room does not count
        clock -= 11 * 60 * 1000;
        await handlers.audioRoomAgree({ action: 'join', roomId: 'otherRoom123', policyVersion: AGREE_V }, ctx('lisB'));
        await expectFail(handlers.audioRoomJoin({ roomId: room }, ctx('lisB'), { noAgree: true }), 'agreement_required');
        const client = fs.readFileSync(path.join(root, 'audio-rooms.js'), 'utf8');
        assert.ok(client.indexOf("Audio rooms are live. We don't record the audio. Other people in the room can hear you when you speak. Don't record other people.") !== -1, 'Legal Agree text');
        assert.ok(client.indexOf('AI listening: Nacho checks speech for safety') !== -1, 'Legal indicator text');
        assert.ok(client.indexOf("'Agree and join'") !== -1 && client.indexOf("'Not now'") !== -1);
    });

    await test('Legal 1: safety excerpts kept 90 days and purged by the retention job', async function () {
        await clearAll();
        clock = CUTOVER - 86400000;
        const id = await handlers.storeSafetyExcerpt('roomX', 'x'.repeat(900), clock);
        const d = (await db.collection('audio_room_safety_excerpts').doc(id).get()).data();
        assert.strictEqual(d.excerpt.length, 500, 'excerpt kept short');
        assert.strictEqual(d.expiresAtMs, clock + 90 * 86400000);
        clock += 89 * 86400000;
        let r = await handlers.retentionSweep();
        assert.strictEqual(r.excerpts, 0);
        clock += 2 * 86400000;
        r = await handlers.retentionSweep();
        assert.strictEqual(r.excerpts, 1);
        assert.strictEqual((await db.collection('audio_room_safety_excerpts').get()).size, 0);
    });

    await test('Legal 3: ended rooms and participant records deleted 30 days after the room ends', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'hostB']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        const live = await makeRoom('hostB');
        await handlers.audioRoomEnd({ roomId: room }, ctx('hostA'));
        clock += 29 * 86400000;
        let r = await handlers.retentionSweep();
        assert.strictEqual(r.rooms, 0);
        assert.ok(await part(room, 'lisA'));
        clock += 2 * 86400000;
        r = await handlers.retentionSweep();
        assert.strictEqual(r.rooms, 1);
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).exists, false);
        assert.strictEqual(await part(room, 'lisA'), null);
        assert.strictEqual((await db.collection('audio_rooms').doc(live).get()).exists, true, 'live room kept');
    });

    await test('Legal 4: audio-room and group-chat reports deleted after 90 days unless legalHold; other reports kept', async function () {
        await clearAll();
        clock = CUTOVER - 86400000;
        const old = clock - 91 * 86400000;
        const rows = {
            ar1: { source: 'audio_room', createdAtMs: old },
            ar2: { source: 'audio_room_speaker', createdAtMs: old, legalHold: true },
            gc1: { source: 'group_chat', createdAtMs: old },
            gc2: { source: 'group_chat', createdAtMs: old, legalHold: true },
            other: { source: 'chat', createdAtMs: old },
            fresh: { source: 'audio_room', createdAtMs: clock - 10 * 86400000 },
        };
        for (const id of Object.keys(rows)) await db.collection('reports').doc(id).set(rows[id]);
        const r = await handlers.retentionSweep();
        assert.strictEqual(r.reports, 2);
        assert.strictEqual(r.reportsHeld, 2);
        const left = (await db.collection('reports').get()).docs.map(function (d) { return d.id; }).sort();
        assert.deepStrictEqual(left, ['ar2', 'fresh', 'gc2', 'other']);
    });

    await test('AI indicator: server reads config/audioRooms.aiListening, default false, returned on join', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        const off = await join('lisA', room);
        assert.strictEqual(off.aiListening, false, 'default false');
        await enable({ aiListening: true });
        const on = await join('lisA', room);
        assert.strictEqual(on.aiListening, true, 'config true');
        await enable({ aiListening: 'true' });
        const bad = await join('lisA', room);
        assert.strictEqual(bad.aiListening, false, 'only boolean true turns it on');
    });

    await test('Host handoff: Firestore transaction transfers host and closes media sessions', async function () {
        await clearAll();
        await enable();
        clock = CUTOVER - 86400000;
        await adults(['hostA', 'lisA', 'hostB']);
        const room = await makeRoom('hostA');
        await join('hostA', room);
        await join('lisA', room);
        const hostMedia = await mediaOf(room, 'hostA');
        const listenerMedia = await mediaOf(room, 'lisA');
        assert.ok(hostMedia && listenerMedia);
        await db.collection('audio_room_media').doc(room + '__hostA').set({ publishedMid: '1' }, { merge: true });
        await db.collection('audio_room_media').doc(room + '__lisA').set({ subscribedMids: ['11'] }, { merge: true });
        sfuCalls = [];
        const moved = await handlers.audioRoomLeave({ roomId: room, handoff: true }, ctx('hostA'));
        assert.strictEqual(moved.transferred, true);
        let r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(r.status, 'live');
        assert.strictEqual(r.hostUid, 'lisA');
        assert.strictEqual((await part(room, 'lisA')).role, 'host');
        assert.strictEqual((await part(room, 'hostA')).present, false);
        assert.strictEqual(await mediaOf(room, 'hostA'), null);
        assert.ok(closedSids().includes(hostMedia.cfSessionId));
        const sessions = (await db.collection('audio_room_sessions').where('uid', '==', 'hostA').get()).docs
            .filter(function (d) { return d.data().roomId === room; });
        assert.strictEqual(sessions.length, 0);
        await handlers.audioRoomLeave({ roomId: room, handoff: true }, ctx('hostA'));
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'live');

        const last = await handlers.audioRoomLeave({ roomId: room, handoff: true }, ctx('lisA'));
        assert.strictEqual(last.ended, true);
        r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(r.status, 'ended');
        assert.strictEqual(await mediaOf(room, 'lisA'), null);
        assert.ok(closedSids().includes(listenerMedia.cfSessionId));

        const explicit = await makeRoom('hostB');
        await join('hostB', explicit);
        await join('lisA', explicit);
        const ended = await handlers.audioRoomLeave({ roomId: explicit }, ctx('hostB'));
        assert.strictEqual(ended.ended, true, 'explicit host leave still ends the room');
    });


    await test('H-1 room end paths declare both Realtime secrets', async function () {
        const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        for (const name of ['audioRoomEnd', 'audioRoomHeartbeat', 'audioRoomList', 'audioRoomCreate']) {
            const line = src.split('\n').find(function (l) { return l.indexOf('exports.' + name + ' ') === 0; });
            assert.ok(line && line.indexOf('audioRoomSfuCall') !== -1, name + ' missing secrets');
        }
        for (const name of ['audioRoomSweep', 'audioRoomRetention']) {
            const i = src.indexOf('exports.' + name);
            const block = src.slice(i, i + 280);
            assert.ok(block.indexOf('CF_REALTIME_APP_ID') !== -1 || block.indexOf('audioRoomsSfuAppId') !== -1, name + ' missing app id secret');
            assert.ok(block.indexOf('audioRoomsSfuAppSecret') !== -1, name + ' missing secret');
        }
    });

    await test('M-1 failed close is kept and retried by the sweep', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        const media = await mediaOf(room, 'lisA');
        sfuTracks[media.cfSessionId] = [{ mid: '1', status: 'active' }];
        const orig = mockSfu.closeTracks;
        mockSfu.closeTracks = async function () { throw new Error('close failed'); };
        await handlers.audioRoomEnd({ roomId: room }, ctx('hostA'));
        const kept = await mediaOf(room, 'lisA');
        assert.ok(kept && kept.closePending === true, 'failed close keeps the media record');
        const pending = await db.collection('audio_room_close_pending').get();
        assert.ok(pending.size >= 1, 'failed close is listed');
        mockSfu.closeTracks = orig;
        await handlers.sweep();
        const after = await db.collection('audio_room_close_pending').get();
        assert.strictEqual(after.size, 0, 'sweep retries and clears a successful close');
    });

    await test('M-2 former speaker rejoin respects the speaker cap', async function () {
        await clearAll();
        await enable({ maxSpeakers: 6 });
        const ids = ['hostA', 'sp1', 'sp2', 'sp3', 'sp4', 'sp5', 'lisA'];
        await adults(ids);
        const room = await makeRoom('hostA');
        for (const id of ['sp1', 'sp2', 'sp3', 'sp4', 'sp5', 'lisA']) await join(id, room);
        for (const id of ['sp1', 'sp2', 'sp3', 'sp4', 'sp5']) {
            await db.collection('audio_rooms').doc(room).collection('participants').doc(id).set({ role: 'speaker', present: true }, { merge: true });
        }
        await db.collection('audio_rooms').doc(room).set({ speakerCount: 6 }, { merge: true });
        await handlers.audioRoomLeave({ roomId: room }, ctx('sp1'));
        await db.collection('audio_rooms').doc(room).collection('participants').doc('lisA').set({ role: 'speaker', present: true }, { merge: true });
        const back = await join('sp1', room);
        assert.strictEqual(back.role, 'listener', 'rejoin does not exceed speaker cap');
    });

    await test('L-1 only the host can enable handoff mode', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        await handlers.audioRoomHeartbeat({ roomId: room, hostHandoff: true }, ctx('lisA'));
        assert.notStrictEqual((await db.collection('audio_rooms').doc(room).get()).data().hostHandoffEnabled, true);
        await handlers.audioRoomHeartbeat({ roomId: room, hostHandoff: true }, ctx('hostA'));
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().hostHandoffEnabled, true);
    });

    await test('L-2 stale end from the old host does not end a handed-off room', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'coA']);
        const room = await makeRoom('hostA');
        await join('coA', room);
        await db.collection('audio_rooms').doc(room).collection('participants').doc('coA').set({ role: 'cohost' }, { merge: true });
        await handlers.audioRoomHeartbeat({ roomId: room, hostHandoff: true }, ctx('hostA'));
        await handlers.audioRoomLeave({ roomId: room, handoff: true }, ctx('hostA'));
        const live = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.strictEqual(live.status, 'live');
        await expectFail(handlers.audioRoomEnd({ roomId: room }, ctx('hostA')), 'not_moderator');
        assert.strictEqual((await db.collection('audio_rooms').doc(room).get()).data().status, 'live');
    });

    await test('L-3 entitlement-only classroom seat cannot inherit host', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'coA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('coA', room);
        await join('lisA', room);
        await db.collection('audio_rooms').doc(room).collection('participants').doc('coA').set({ role: 'cohost' }, { merge: true });
        await db.collection('premium_entitlements').doc('coA').set({ classroomSeat: true });
        await handlers.audioRoomHeartbeat({ roomId: room, hostHandoff: true }, ctx('hostA'));
        await handlers.audioRoomLeave({ roomId: room, handoff: true }, ctx('hostA'));
        const r = (await db.collection('audio_rooms').doc(room).get()).data();
        assert.notStrictEqual(r.hostUid, 'coA');
    });

    await test('L-4 sweep closes the Cloudflare session of a stale participant', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        const media = await mediaOf(room, 'lisA');
        sfuTracks[media.cfSessionId] = [{ mid: '2', status: 'active' }];
        await db.collection('audio_rooms').doc(room).collection('participants').doc('lisA').set({ lastSeenMs: clock - 3600000 }, { merge: true });
        sfuCalls = [];
        await handlers.sweep();
        assert.strictEqual((await part(room, 'lisA')).present, false);
        assert.ok(closedSids().includes(media.cfSessionId), 'stale participant session closed');
    });

    await test('M-1b close retries are bounded and then logged as given up', async function () {
        await clearAll();
        await enable();
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        const media = await mediaOf(room, 'lisA');
        sfuTracks[media.cfSessionId] = [{ mid: '1', status: 'active' }];
        const orig = mockSfu.closeTracks;
        mockSfu.closeTracks = async function () { throw new Error('close failed'); };
        await handlers.audioRoomEnd({ roomId: room }, ctx('hostA'));
        for (let i = 0; i < 12; i++) {
            clock += 31 * 60 * 1000;
            await handlers.sweep();
        }
        assert.strictEqual((await db.collection('audio_room_close_pending').get()).size, 0);
        const pending = await db.collection('audio_room_close_review').get();
        assert.ok(pending.size >= 1);
        pending.docs.forEach(function (d) {
            assert.strictEqual(d.data().gaveUp, true);
            assert.strictEqual(d.data().attempts, 8);
        });
        mockSfu.closeTracks = orig;
    });

    async function resetCloses() {
        await clearAll();
        for (const col of ['audio_room_close_pending', 'audio_room_close_review']) {
            const refs = await db.collection(col).listDocuments();
            for (const r of refs) await r.delete();
        }
        clock = CUTOVER - 86400000;
        sentMail = [];
        await enable();
        await adults(['hostA', 'lisA']);
        const room = await makeRoom('hostA');
        await join('lisA', room);
        const media = await mediaOf(room, 'lisA');
        sfuTracks[media.cfSessionId] = [{ mid: '1', status: 'active' }];
        return { room: room, media: media };
    }
    async function withFailingClose(fn) {
        const orig = mockSfu.closeTracks;
        mockSfu.closeTracks = async function () { throw new Error('close failed'); };
        try { return await fn(); } finally { mockSfu.closeTracks = orig; }
    }

    await test('N-1 more than 50 given-up records do not block a fresh close retry', async function () {
        const x = await resetCloses();
        const batch = db.batch();
        for (let i = 0; i < 55; i++) {
            batch.set(db.collection('audio_room_close_review').doc('000review' + i), { roomId: 'oldRoom123', cfSessionId: 'oldSession' + i, status: 'review', gaveUp: true, attempts: 8 });
            batch.set(db.collection('audio_room_close_pending').doc('000pending' + i), { roomId: 'oldRoom123', cfSessionId: 'legacySession' + i, status: 'review', gaveUp: true, attempts: 8, nextAttemptAt: 0 });
            batch.set(db.collection('audio_room_close_pending').doc('001future' + i), { roomId: 'oldRoom123', cfSessionId: 'futureSession' + i, status: 'retry', mids: ['1'], attempts: 2, nextAttemptAt: clock + 3600000 });
        }
        await batch.commit();
        await withFailingClose(async function () {
            await handlers.audioRoomEnd({ roomId: x.room }, ctx('hostA'));
        });
        const q = await db.collection('audio_room_close_pending').where('roomId', '==', x.room).get();
        assert.strictEqual(q.size, 1);
        assert.strictEqual(q.docs[0].data().status, 'retry');
        assert.strictEqual(q.docs[0].data().nextAttemptAt, clock);
        sfuCalls = [];
        const res = await handlers.sweep();
        assert.strictEqual(res.closes.retried, 1);
        assert.ok(closedSids().includes(x.media.cfSessionId), 'fresh failure is retried');
        assert.strictEqual((await db.collection('audio_room_close_pending').where('roomId', '==', x.room).get()).size, 0);
        assert.strictEqual(await mediaOf(x.room, 'lisA'), null);
        const idx = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));
        assert.ok(idx.indexes.some(function (i) {
            return i.collectionGroup === 'audio_room_close_pending' && i.queryScope === 'COLLECTION' &&
                JSON.stringify(i.fields) === JSON.stringify([{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'nextAttemptAt', order: 'ASCENDING' }]);
        }), 'composite index declared');
    });

    await test('N-1 legacy pending records are migrated without blocking retries', async function () {
        const x = await resetCloses();
        const batch = db.batch();
        for (let i = 0; i < 55; i++) {
            batch.set(db.collection('audio_room_close_pending').doc('000legacy' + i), { roomId: 'oldRoom123', uid: 'old', cfSessionId: 'legacySession' + i, mids: ['1'], gaveUp: true, attempts: 8, nextAtMs: 0 });
        }
        batch.set(db.collection('audio_room_close_pending').doc('zzlegacy'), { roomId: x.room, uid: 'legacyUser', cfSessionId: 'legacyRetrySession', mids: ['1'], attempts: 1, nextAtMs: clock });
        await batch.commit();
        sfuCalls = [];
        await handlers.sweep();
        await handlers.sweep();
        assert.strictEqual((await db.collection('audio_room_close_review').get()).size, 55);
        assert.strictEqual((await db.collection('audio_room_close_pending').get()).size, 0);
        assert.ok(closedSids().includes('legacyRetrySession'));
    });

    await test('N-2 eighth failed close writes an admin notification and a capped email with only the room id', async function () {
        const x = await resetCloses();
        const notes = async function () {
            return db.collection('admin_notifications').where('type', '==', 'audio_room_close_failed').get();
        };
        await withFailingClose(async function () {
            await mailHandlers.audioRoomEnd({ roomId: x.room }, ctx('hostA'));
            for (let i = 0; i < 7; i++) {
                clock += 31 * 60000;
                await mailHandlers.sweep();
            }
            assert.strictEqual((await notes()).size, 0);
            assert.strictEqual(sentMail.length, 0);
            clock += 31 * 60000;
            await mailHandlers.sweep();
            const first = await notes();
            assert.strictEqual(first.size, 1);
            assert.strictEqual(first.docs[0].data().roomId, x.room);
            assert.strictEqual(first.docs[0].data().read, false);
            assert.strictEqual(sentMail.length, 1);
            assert.strictEqual(sentMail[0].to, 'info.603btc@gmail.com');
            assert.strictEqual(sentMail[0].text, 'Room id: ' + x.room);
            for (const secret of ['lisA', 'hostA', x.media.cfSessionId]) {
                assert.ok((sentMail[0].subject + sentMail[0].text).indexOf(secret) === -1);
            }
            clock += 31 * 60000;
            await mailHandlers.sweep();
            assert.strictEqual(sentMail.length, 1, 'no repeated alert');
            assert.strictEqual((await notes()).size, 1);

            const g = (await db.collection('audio_room_limits').doc('mail_global').get()).data();
            assert.strictEqual(g.sent, 1);
            sentMail = [];
            const batch = db.batch();
            for (let i = 0; i < 4; i++) {
                batch.set(db.collection('audio_room_close_pending').doc('cap' + i), {
                    roomId: 'capRoom' + i + '123', uid: 'capUser' + i, cfSessionId: 'capSession' + i,
                    mids: ['1'], attempts: 7, status: 'retry', nextAttemptAt: clock,
                });
            }
            await batch.commit();
            await mailHandlers.sweep();
            assert.strictEqual((await notes()).size, 5, 'every give-up notifies admins');
            assert.strictEqual(sentMail.length, 2, 'one more alert up to the cap, then one capped notice');
            assert.strictEqual(sentMail[1].subject, 'Audio room: more session close alerts pending');
            sentMail.forEach(function (m) {
                assert.ok(/^Room id: capRoom[0-3]123$/.test(m.text), m.text);
            });

            // A global cap already used by report alerts also suppresses close alerts.
            sentMail = [];
            await db.collection('audio_room_limits').doc('mail_reporter_system-audio-close').delete();
            await db.collection('audio_room_limits').doc('mail_global').set({ windowStartMs: clock, sent: 6, suppressed: 0, noticeSent: true });
            await db.collection('audio_room_close_pending').doc('globalcap').set({
                roomId: 'globalRoom123', uid: 'capUser', cfSessionId: 'globalSession', mids: ['1'],
                attempts: 7, status: 'retry', nextAttemptAt: clock,
            });
            await mailHandlers.sweep();
            assert.strictEqual(sentMail.length, 0, 'shared global cap applies');
            assert.strictEqual((await notes()).size, 6);
        });
    });

    await test('N-3 retention keeps session records with pending or given-up closes', async function () {
        const x = await resetCloses();
        const room = x.room;
        await handlers.audioRoomEnd({ roomId: room }, ctx('hostA'));
        const pendingSid = 'pendingSession123';
        const reviewSid = 'reviewSession123';
        const flaggedSid = 'flaggedSession123';
        const normalSid = 'normalSession123';
        await db.collection('audio_room_close_pending').doc('n3pending').set({ roomId: room, uid: 'p1', cfSessionId: pendingSid, mids: ['1'], attempts: 1, status: 'retry', nextAttemptAt: clock });
        await db.collection('audio_room_close_review').doc('n3review').set({ roomId: room, uid: 'p2', cfSessionId: reviewSid, mids: ['1'], attempts: 8, status: 'review', gaveUp: true });
        await db.collection('audio_room_media').doc(room + '__p1').set({ roomId: room, uid: 'p1', cfSessionId: pendingSid });
        await db.collection('audio_room_media').doc(room + '__p2').set({ roomId: room, uid: 'p2', cfSessionId: reviewSid });
        await db.collection('audio_room_media').doc(room + '__p3').set({ roomId: room, uid: 'p3', cfSessionId: flaggedSid, closePending: true });
        await db.collection('audio_room_media').doc(room + '__p4').set({ roomId: room, uid: 'p4', cfSessionId: normalSid });
        for (const sid of [pendingSid, reviewSid, normalSid]) {
            await db.collection('audio_room_sessions').doc('n3-' + sid).set({ roomId: room, uid: 'p', cfSessionId: sid });
        }
        clock += 31 * 86400000;
        const r = await handlers.retentionSweep();
        assert.strictEqual(r.rooms, 1);
        for (const id of ['p1', 'p2', 'p3']) assert.ok(await mediaOf(room, id), id + ' media kept');
        assert.strictEqual(await mediaOf(room, 'p4'), null, 'ordinary media deleted');
        assert.strictEqual((await db.collection('audio_room_sessions').doc('n3-' + pendingSid).get()).exists, true);
        assert.strictEqual((await db.collection('audio_room_sessions').doc('n3-' + reviewSid).get()).exists, true);
        assert.strictEqual((await db.collection('audio_room_sessions').doc('n3-' + normalSid).get()).exists, false);
        assert.strictEqual((await db.collection('audio_room_close_pending').doc('n3pending').get()).exists, true);
        assert.strictEqual((await db.collection('audio_room_close_review').doc('n3review').get()).exists, true);
    });

    await test('no network calls were made', async function () {
        assert.deepStrictEqual(blockedHosts, []);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

main().catch(function (e) { console.error(e); process.exit(1); });
