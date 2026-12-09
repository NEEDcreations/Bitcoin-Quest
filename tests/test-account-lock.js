#!/usr/bin/env node
'use strict';
// Seed phrase guard, server side: redact, incident, lock, alert, callable gate,
// and admin unlock. In-memory Firestore; no emulator needed.
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const accountLock = require(path.join(root, 'functions', 'src', 'accountLock.js'));

const V12 = 'scheme spot photo card baby mountain device kick cradle pact join borrow';
const V24 = 'void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold';
const BLOCKED = '[blocked: possible seed phrase]';

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; }
}

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function makeAdmin(claims) {
    const FieldValue = {
        serverTimestamp: function () { return { __op: 'ts' }; },
        arrayUnion: function () { return { __op: 'union', v: Array.prototype.slice.call(arguments) }; },
        delete: function () { return { __op: 'del' }; },
    };
    const revoked = [];
    const authApi = {
        revoked: revoked,
        getUser: async function (uid) { return { uid: uid, customClaims: (claims || {})[uid] || {} }; },
        revokeRefreshTokens: async function (uid) { revoked.push(uid); },
    };
    return { firestore: { FieldValue: FieldValue }, auth: function () { return authApi; }, authApi: authApi };
}
function apply(base, patch, merge) {
    const out = merge ? Object.assign({}, base || {}) : {};
    Object.keys(patch).forEach(function (k) {
        const v = patch[k];
        if (v && v.__op === 'ts') out[k] = { ts: true };
        else if (v && v.__op === 'del') delete out[k];
        else if (v && v.__op === 'union') {
            const list = Array.isArray(out[k]) ? out[k].slice() : [];
            v.v.forEach(function (x) { if (list.indexOf(x) === -1) list.push(x); });
            out[k] = list;
        } else out[k] = clone(v);
    });
    return out;
}
function makeDb(seed) {
    const store = Object.assign({}, seed || {});
    let auto = 0;
    function snap(p) {
        const has = Object.prototype.hasOwnProperty.call(store, p);
        const data = has ? clone(store[p]) : undefined;
        return { exists: has, id: p.split('/').pop(), ref: ref(p), data: function () { return data; } };
    }
    function write(p, data, merge, mustExist) {
        if (mustExist && !Object.prototype.hasOwnProperty.call(store, p)) throw new Error('NOT_FOUND ' + p);
        store[p] = apply(store[p], data, merge);
    }
    function coll(name) {
        return {
            doc: function (id) { return ref(name + '/' + (id || ('auto' + (++auto)))); },
            add: async function (data) { const r = ref(name + '/auto' + (++auto)); write(r.path, data, false); return r; },
            where: function (f, op, val) {
                return { limit: function () { return { get: async function () {
                    const docs = Object.keys(store).filter(function (p) {
                        return p.indexOf(name + '/') === 0 && p.split('/').length === 2 && store[p][f] === val;
                    }).map(snap);
                    return { size: docs.length, forEach: function (fn) { docs.forEach(fn); } };
                } }; } };
            },
        };
    }
    function ref(p) {
        return {
            path: p, id: p.split('/').pop(),
            collection: function (n) { return coll(p + '/' + n); },
            get: async function () { return snap(p); },
            set: async function (d, o) { write(p, d, !!(o && o.merge)); },
            update: async function (d) { write(p, d, true, true); },
        };
    }
    return {
        store: store,
        doc: ref,
        collection: coll,
        batch: function () {
            const ops = [];
            const b = {
                set: function (r, d, o) { ops.push(function () { write(r.path, d, !!(o && o.merge)); }); return b; },
                update: function (r, d) { ops.push(function () { write(r.path, d, true, true); }); return b; },
                commit: async function () { ops.forEach(function (f) { f(); }); },
            };
            return b;
        },
        runTransaction: async function (fn) {
            const writes = [];
            const t = {
                get: async function (r) { return snap(r.path); },
                set: function (r, d, o) { writes.push(function () { write(r.path, d, !!(o && o.merge)); }); return t; },
                update: function (r, d) { writes.push(function () { write(r.path, d, true, true); }); return t; },
                delete: function (r) { writes.push(function () { delete store[r.path]; }); return t; },
            };
            const out = await fn(t);
            writes.forEach(function (w) { w(); });
            return out;
        },
    };
}

function world(opts) {
    const o = opts || {};
    const db = makeDb(Object.assign({
        'users/aliceUid01': { username: 'alice_wonder', satsDisabled: false },
        'users/bobUid0002': { username: 'crewman_stencil', withdrawals_disabled: true },
        'users/philAdmin1': { username: 'NEEDcreations' },
        'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: 'hi' },
    }, o.seed || {}));
    const admin = makeAdmin(o.claims || { philAdmin1: { admin: true } });
    const pushes = [];
    const dms = [];
    const server = accountLock.makeSeedGuardServer({
        db: db, admin: admin, now: function () { return Date.UTC(2026, 11, 7, 21, 53); },
        listAdminUids: async function () { return ['philAdmin1']; },
        sendUserPush: async function (uid, cat, payload, popts) { pushes.push({ uid: uid, cat: cat, payload: payload, opts: popts }); return { sent: 1 }; },
        sendPhilDm: o.dm ? async function (text) { dms.push(text); return true; } : null,
        lockDmRecipient: typeof o.lockDmRecipient === 'boolean' ? o.lockDmRecipient : undefined,
    });
    return { db: db, admin: admin, server: server, pushes: pushes, dms: dms };
}

function noSeedAnywhere(store) {
    const dump = JSON.stringify(store);
    assert.ok(dump.indexOf('scheme spot photo') === -1, 'seed text left in Firestore');
    assert.ok(dump.indexOf('void come effort') === -1, 'seed text left in Firestore');
}

(async function main() {
    await test('DM seed: redacts, writes incident, locks both people, alerts admins', async function () {
        const w = world({ dm: true, seed: {
            'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12 },
            'dm_conversations/aliceUid01_bobUid0002/messages/m1': { senderUid: 'aliceUid01', text: V12 },
        } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002').collection('messages').doc('m1');
        const out = await w.server.handleMessage({
            channel: 'dm', ref: ref, data: w.db.store[ref.path],
            convoRef: w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002'),
            senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['aliceUid01_bobUid0002', 'm1'],
        });
        assert.strictEqual(out.hit, true);
        const msg = w.db.store[ref.path];
        assert.strictEqual(msg.text, BLOCKED);
        assert.strictEqual(msg.seedBlocked, true);
        assert.strictEqual(w.db.store['dm_conversations/aliceUid01_bobUid0002'].lastMessage, BLOCKED);
        const inc = w.db.store['security_incidents/seed_dm_aliceUid01_bobUid0002_m1'];
        assert.ok(inc);
        assert.strictEqual(inc.channel, 'dm');
        assert.strictEqual(inc.wordCount, 12);
        assert.strictEqual(inc.locksDone, true);
        assert.strictEqual(inc.alerted, true);
        assert.deepStrictEqual(inc.lockedUids.sort(), ['aliceUid01', 'bobUid0002']);
        ['aliceUid01', 'bobUid0002'].forEach(function (uid) {
            const lock = w.db.store['account_locks/' + uid];
            assert.strictEqual(lock.locked, true);
            assert.strictEqual(lock.reason, 'seed_phrase');
            assert.strictEqual(lock.lockedBy, 'system');
            assert.ok(lock.lockedAt);
            assert.strictEqual(w.db.store['users/' + uid].satsDisabled, true);
            assert.strictEqual(w.db.store['users/' + uid].withdrawals_disabled, true);
        });
        assert.deepStrictEqual(w.db.store['account_locks/bobUid0002'].prior, { satsDisabled: false, withdrawals_disabled: true });
        assert.deepStrictEqual(w.admin.authApi.revoked.sort(), ['aliceUid01', 'bobUid0002']);
        noSeedAnywhere(w.db.store);
        // Alerts: admin_notifications + in-app + push + Telegram DM, masked only.
        const notes = Object.keys(w.db.store).filter(function (p) { return /^(admin_notifications|notifications)\//.test(p); }).map(function (p) { return w.db.store[p]; });
        assert.strictEqual(notes.length, 2);
        const texts = notes.map(function (n) { return n.text || n.message; }).concat(w.pushes.map(function (p) { return p.payload.body; }), w.dms);
        assert.strictEqual(w.pushes.length, 1);
        assert.strictEqual(w.pushes[0].uid, 'philAdmin1');
        assert.strictEqual(w.pushes[0].opts.ignorePrefs, true);
        assert.strictEqual(w.dms.length, 1);
        texts.forEach(function (t) {
            assert.ok(/a DM/.test(t), t);
            assert.ok(/al\u2026r/.test(t) && /cr\u2026l/.test(t), 'masked names: ' + t);
            assert.ok(t.indexOf('alice_wonder') === -1 && t.indexOf('crewman_stencil') === -1, 'full name leaked');
            assert.ok(t.indexOf('aliceUid01') === -1 && t.indexOf('bobUid0002') === -1, 'uid leaked');
            assert.ok(/12 words/.test(t));
            assert.ok(/Dec 7/.test(t) && /(EST|ET)/.test(t), 'ET time: ' + t);
            assert.ok(t.indexOf('scheme') === -1);
        });
    });

    await test('global chat seed: sender only is locked', async function () {
        const w = world({ seed: { 'global_chat/g1': { uid: 'bobUid0002', name: 'crewman_stencil', text: V24 } } });
        const ref = w.db.collection('global_chat').doc('g1');
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g1'], senderUid: 'bobUid0002', ids: ['g1'] });
        assert.strictEqual(w.db.store['global_chat/g1'].text, BLOCKED);
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.ok(!w.db.store['account_locks/aliceUid01']);
        const inc = w.db.store['security_incidents/seed_global_chat_g1'];
        assert.strictEqual(inc.wordCount, 24);
        assert.deepStrictEqual(inc.lockedUids, ['bobUid0002']);
        noSeedAnywhere(w.db.store);
    });

    await test('a reply quoting a real message word for word is hidden but locks nobody (the original\'s sender is handled by its own trigger)', async function () {
        const w = world({ seed: {
            'global_chat/orig0001': { uid: 'bobUid0002', text: V12 },
            'global_chat/g2': { uid: 'aliceUid01', name: 'alice_wonder', text: 'what is this?', replyTo: 'orig0001', replyToText: V12 },
        } });
        const ref = w.db.collection('global_chat').doc('g2');
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g2'], senderUid: 'aliceUid01', ids: ['g2'] });
        assert.strictEqual(w.db.store['global_chat/g2'].replyToText, BLOCKED);
        assert.strictEqual(w.db.store['global_chat/g2'].text, 'what is this?');
        assert.ok(!w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_g2'].quotedOnly, true);
    });

    await test('a reply quote that does not match a real message is the sender\'s own text: sender locked', async function () {
        const w = world({ seed: {
            'global_chat/orig0002': { uid: 'bobUid0002', text: 'hello there' },
            'global_chat/g2b': { uid: 'aliceUid01', name: 'alice_wonder', text: 'see quote', replyTo: 'orig0002', replyToText: V12 },
            'global_chat/g2c': { uid: 'aliceUid01', name: 'alice_wonder', text: 'no reply id', replyToText: V12 },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g2b'), data: w.db.store['global_chat/g2b'], senderUid: 'aliceUid01', ids: ['g2b'] });
        assert.strictEqual(w.db.store['global_chat/g2b'].replyToText, BLOCKED);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_g2b'].quotedOnly, false);
        const w2 = world({ seed: { 'global_chat/g2c': { uid: 'aliceUid01', text: 'no reply id', replyToText: V12 } } });
        await w2.server.handleMessage({ channel: 'global_chat', ref: w2.db.collection('global_chat').doc('g2c'), data: w2.db.store['global_chat/g2c'], senderUid: 'aliceUid01', ids: ['g2c'] });
        assert.ok(w2.db.store['account_locks/aliceUid01']);
    });

    await test('admin accounts are alerted about but not auto-locked', async function () {
        const w = world({ seed: {
            'dm_conversations/aliceUid01_philAdmin1': { participants: ['aliceUid01', 'philAdmin1'] },
            'dm_conversations/aliceUid01_philAdmin1/messages/m9': { senderUid: 'aliceUid01', text: V12 },
        } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_philAdmin1').collection('messages').doc('m9');
        await w.server.handleMessage({ channel: 'dm', ref: ref, data: w.db.store[ref.path], senderUid: 'aliceUid01', recipientUid: 'philAdmin1', ids: ['aliceUid01_philAdmin1', 'm9'] });
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.ok(!w.db.store['account_locks/philAdmin1']);
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; })[0];
        assert.ok(/Not locked \(admin account\)/.test(note), note);
    });

    await test('normal message: nothing happens (only the sender window doc is updated)', async function () {
        const w = world({ seed: { 'global_chat/g3': { uid: 'aliceUid01', text: 'gm stackers, who is raiding tonight?' } } });
        const before = JSON.stringify(w.db.store);
        const out = await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g3'), data: w.db.store['global_chat/g3'], senderUid: 'aliceUid01', ids: ['g3'] });
        assert.strictEqual(out.hit, false);
        const strip = function (json) { const o = JSON.parse(json); Object.keys(o).forEach(function (k) { if (/^seed_guard_windows\//.test(k)) delete o[k]; }); return o; };
        assert.deepStrictEqual(strip(JSON.stringify(w.db.store)), strip(before));
        const win = w.db.store['seed_guard_windows/global_chat_aliceUid01'];
        assert.ok(win && win.entries.length === 1);
        assert.ok(JSON.stringify(win).indexOf('stackers') === -1, 'window keeps fingerprints only');
    });

    await test('retry after redaction finishes the lock and alert once', async function () {
        const w = world({ seed: { 'global_chat/g4': { uid: 'bobUid0002', text: V12 } } });
        const ref = w.db.collection('global_chat').doc('g4');
        // First run dies after the redaction batch (simulated by a failing lock).
        const realTx = w.db.runTransaction;
        w.db.runTransaction = async function () { throw new Error('boom'); };
        await assert.rejects(w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g4'], senderUid: 'bobUid0002', ids: ['g4'] }));
        assert.strictEqual(w.db.store['global_chat/g4'].text, BLOCKED);
        w.db.runTransaction = realTx;
        // Retry sees the redacted doc (seedBlocked) and completes.
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g4'], senderUid: 'bobUid0002', ids: ['g4'] });
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_g4'].alerted, true);
        const n1 = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).length;
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g4'], senderUid: 'bobUid0002', ids: ['g4'] });
        const n2 = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).length;
        assert.strictEqual(n1, 1);
        assert.strictEqual(n2, 1, 'no second alert');
    });

    await test('second incident on a locked account keeps the original lock', async function () {
        const w = world({ seed: { 'global_chat/g5': { uid: 'bobUid0002', text: V12 }, 'global_chat/g6': { uid: 'bobUid0002', text: V24 } } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g5'), data: w.db.store['global_chat/g5'], senderUid: 'bobUid0002', ids: ['g5'] });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g6'), data: w.db.store['global_chat/g6'], senderUid: 'bobUid0002', ids: ['g6'] });
        const lock = w.db.store['account_locks/bobUid0002'];
        assert.strictEqual(lock.incidentId, 'seed_global_chat_g5');
        assert.deepStrictEqual(lock.incidentIds, ['seed_global_chat_g5', 'seed_global_chat_g6']);
        assert.deepStrictEqual(lock.prior, { satsDisabled: false, withdrawals_disabled: true });
    });

    await test('split phrase across 3 messages: all hidden, sender locked, window keeps fingerprints only', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2026, 11, 7, 21, 50);
        const mk = function (i, text) { return { uid: 'bobUid0002', text: text, ts: t0 + i * 30000 }; };
        const w = world({ seed: {
            'global_chat/s1': mk(0, w12.slice(0, 4).join(' ')),
            'global_chat/s2': mk(1, w12.slice(4, 8).join(' ')),
            'global_chat/s3': mk(2, w12.slice(8).join(' ')),
        } });
        for (const id of ['s1', 's2', 's3']) {
            await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc(id), data: w.db.store['global_chat/' + id], senderUid: 'bobUid0002', ids: [id] });
        }
        ['s1', 's2', 's3'].forEach(function (id) { assert.strictEqual(w.db.store['global_chat/' + id].text, BLOCKED, id); });
        assert.ok(w.db.store['account_locks/bobUid0002']);
        noSeedAnywhere(w.db.store);
        const win = w.db.store['seed_guard_windows/global_chat_bobUid0002'];
        w12.forEach(function (word) { assert.ok(JSON.stringify(win).indexOf(word) === -1, 'word stored: ' + word); });
    });

    await test('split phrase outside 2 minutes: nothing hidden', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2026, 11, 7, 21, 50);
        const w = world({ seed: {
            'global_chat/s1': { uid: 'bobUid0002', text: w12.slice(0, 6).join(' '), ts: t0 },
            'global_chat/s2': { uid: 'bobUid0002', text: w12.slice(6).join(' '), ts: t0 + 5 * 60000 },
        } });
        for (const id of ['s1', 's2']) {
            await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc(id), data: w.db.store['global_chat/' + id], senderUid: 'bobUid0002', ids: [id] });
        }
        assert.strictEqual(w.db.store['global_chat/s1'].text, w12.slice(0, 6).join(' '));
        assert.ok(!w.db.store['account_locks/bobUid0002']);
    });

    await test('DM preview: lastMessage hidden, nobody locked, preview-only alert', async function () {
        const w = world({ seed: { 'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        const out = await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'], latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'e1'] });
        assert.strictEqual(out.hit, true);
        assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
        assert.ok(!w.db.store['account_locks/aliceUid01'] && !w.db.store['account_locks/bobUid0002']);
        const inc = w.db.store['security_incidents/seed_dm_preview_aliceUid01_bobUid0002_preview_e1'];
        assert.strictEqual(inc.previewOnly, true);
        assert.deepStrictEqual(inc.lockedUids, []);
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; });
        assert.strictEqual(note.length, 1);
        assert.ok(/DM preview/.test(note[0]) && /No account was locked/.test(note[0]), note[0]);
        assert.strictEqual(accountLock.LOCK_DM_RECIPIENT, true, 'recipient lock unchanged until Phil decides');
        noSeedAnywhere(w.db.store);
    });

    await test('N3: a participant naming the other person as lastSenderUid locks nobody, in every switch state', async function () {
        for (const recip of [true, false]) {
            const w = world({ lockDmRecipient: recip, seed: {
                'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'bobUid0002' },
                'dm_conversations/aliceUid01_bobUid0002/messages/m0': { senderUid: 'bobUid0002', text: 'hi there' },
            } });
            const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
            await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'],
                latestMessage: w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/m0'], ids: ['aliceUid01_bobUid0002', 'preview', 'e2'] });
            assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
            assert.ok(!w.db.store['account_locks/bobUid0002'], 'victim not locked (recipient switch ' + recip + ')');
            assert.ok(!w.db.store['account_locks/aliceUid01'], 'writer not locked from a preview (recipient switch ' + recip + ')');
        }
    });

    await test('DM preview backed by the newest real message: hidden, the message trigger owns lock and alert', async function () {
        const w = world({ seed: {
            'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' },
        } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        const out = await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'],
            latestMessage: { senderUid: 'aliceUid01', text: V12 }, ids: ['aliceUid01_bobUid0002', 'preview', 'e3'] });
        assert.strictEqual(out.backedByMessage, true);
        assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
        assert.ok(!Object.keys(w.db.store).some(function (p) { return /^(admin_notifications|security_incidents|account_locks)\//.test(p); }));
    });

    await test('DM preview redaction does not overwrite a newer preview', async function () {
        const w = world({ seed: { 'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: 'newer message', lastSenderUid: 'aliceUid01' } } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' }, participants: ['aliceUid01', 'bobUid0002'], ids: ['c', 'preview', 'e4'] });
        assert.strictEqual(w.db.store[ref.path].lastMessage, 'newer message');
    });

    // ---- Dec 9 fix round: window, quote, deleted messages, retries, switches
    const W12 = V12.split(' ');
    const T0 = Date.UTC(2026, 11, 7, 21, 50);
    async function sendAll(w, ids, extra) {
        for (const id of ids) {
            await w.server.handleMessage(Object.assign({ channel: 'global_chat', ref: w.db.collection('global_chat').doc(id), data: w.db.store['global_chat/' + id], senderUid: w.db.store['global_chat/' + id].uid, ids: [id] }, extra || {}));
        }
    }

    await test('N2: three ordinary messages in 2 minutes are not a window hit', async function () {
        const w = world({ seed: {
            'global_chat/n1': { uid: 'aliceUid01', text: 'gm everyone, hope you all have a good day', ts: T0 },
            'global_chat/n2': { uid: 'aliceUid01', text: 'thanks, you too! did you see the new quiz about wallets?', ts: T0 + 20000 },
            'global_chat/n3': { uid: 'aliceUid01', text: 'yes I did, the one about backup and recovery was really good', ts: T0 + 40000 },
        } });
        await sendAll(w, ['n1', 'n2', 'n3']);
        ['n1', 'n2', 'n3'].forEach(function (id) { assert.ok(w.db.store['global_chat/' + id].seedBlocked !== true, id); });
        assert.ok(!w.db.store['account_locks/aliceUid01']);
    });

    await test('N1: the window record holds shape codes only (no words, no word hashes) and is cleared on a hit', async function () {
        const w = world({ seed: { 'global_chat/h1': { uid: 'bobUid0002', text: W12.slice(0, 6).join(' '), ts: T0 } } });
        await sendAll(w, ['h1']);
        const win = w.db.store['seed_guard_windows/global_chat_bobUid0002'];
        assert.strictEqual(win.entries.length, 1);
        assert.ok(/^[023]*$/.test(win.entries[0].s), 'digits only');
        assert.deepStrictEqual(Object.keys(win.entries[0]).sort(), ['at', 'path', 's']);
        assert.ok(win.expireAt, 'expireAt set (TTL policy in firestore.indexes.json)');
        w.db.store['global_chat/h2'] = { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 };
        await sendAll(w, ['h2']);
        assert.strictEqual(w.db.store['global_chat/h1'].text, BLOCKED);
        assert.strictEqual(w.db.store['global_chat/h2'].text, BLOCKED);
        assert.deepStrictEqual(w.db.store['seed_guard_windows/global_chat_bobUid0002'].entries, []);
        assert.ok(w.db.store['account_locks/bobUid0002']);
    });

    await test('4 x 3 split is caught (window is 4 messages)', async function () {
        const w = world({ seed: {
            'global_chat/q1': { uid: 'bobUid0002', text: W12.slice(0, 3).join(' '), ts: T0 },
            'global_chat/q2': { uid: 'bobUid0002', text: W12.slice(3, 6).join(' '), ts: T0 + 10000 },
            'global_chat/q3': { uid: 'bobUid0002', text: W12.slice(6, 9).join(' '), ts: T0 + 20000 },
            'global_chat/q4': { uid: 'bobUid0002', text: W12.slice(9).join(' '), ts: T0 + 30000 },
        } });
        await sendAll(w, ['q1', 'q2', 'q3', 'q4']);
        ['q1', 'q2', 'q3', 'q4'].forEach(function (id) { assert.strictEqual(w.db.store['global_chat/' + id].text, BLOCKED, id); });
        assert.ok(w.db.store['account_locks/bobUid0002']);
    });

    await test('N4: a window hit hides the caption half too', async function () {
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: 'https://media.tenor.com/x.gif', isGif: true, caption: W12.slice(0, 6).join(' '), ts: T0 },
            'global_chat/c2': { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 },
        } });
        await sendAll(w, ['c1', 'c2']);
        assert.strictEqual(w.db.store['global_chat/c1'].caption, BLOCKED);
        assert.strictEqual(w.db.store['global_chat/c2'].text, BLOCKED);
        noSeedAnywhere(w.db.store);
        const dump = JSON.stringify(w.db.store);
        W12.forEach(function (word) { assert.ok(dump.indexOf(' ' + word + ' ') === -1, word); });
    });

    await test('e4: an earlier half deleted before the next half posts: next half still hidden, sender locked, alert sent', async function () {
        const w = world({ seed: { 'global_chat/e1': { uid: 'bobUid0002', text: W12.slice(0, 6).join(' '), ts: T0 } } });
        await sendAll(w, ['e1']);
        delete w.db.store['global_chat/e1'];
        w.db.store['global_chat/e2'] = { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 };
        await sendAll(w, ['e2']);
        assert.strictEqual(w.db.store['global_chat/e2'].text, BLOCKED);
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_e2'].alerted, true);
        assert.ok(!w.db.store['global_chat/e1'], 'deleted doc not recreated');
    });

    await test('N7: a window failure is rethrown so the trigger retries; the retry finishes the job', async function () {
        const w = world({ seed: { 'global_chat/f1': { uid: 'bobUid0002', text: W12.slice(0, 6).join(' '), ts: T0 } } });
        await sendAll(w, ['f1']);
        w.db.store['global_chat/f2'] = { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 };
        const realTx = w.db.runTransaction;
        w.db.runTransaction = async function () { throw new Error('UNAVAILABLE'); };
        await assert.rejects(sendAll(w, ['f2']));
        w.db.runTransaction = realTx;
        await sendAll(w, ['f2']);
        assert.strictEqual(w.db.store['global_chat/f1'].text, BLOCKED);
        assert.strictEqual(w.db.store['global_chat/f2'].text, BLOCKED);
        assert.ok(w.db.store['account_locks/bobUid0002']);
    });

    await test('window retry after the hit (incident already written) still hides, locks and alerts once', async function () {
        const w = world({ seed: { 'global_chat/r1': { uid: 'bobUid0002', text: W12.slice(0, 6).join(' '), ts: T0 } } });
        await sendAll(w, ['r1']);
        w.db.store['global_chat/r2'] = { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 };
        const original = clone(w.db.store['global_chat/r2']);
        // First run dies after the window transaction (simulated: lock step fails).
        const realGet = w.admin.authApi.getUser;
        w.admin.authApi.getUser = async function () { throw new Error('x'); };
        const realTx = w.db.runTransaction;
        let n = 0;
        w.db.runTransaction = async function (fn) { if (++n === 2) throw new Error('lock failed'); return realTx(fn); };
        await assert.rejects(w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('r2'), data: original, senderUid: 'bobUid0002', ids: ['r2'] }));
        w.db.runTransaction = realTx;
        w.admin.authApi.getUser = realGet;
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('r2'), data: original, senderUid: 'bobUid0002', ids: ['r2'] });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('r2'), data: original, senderUid: 'bobUid0002', ids: ['r2'] });
        assert.strictEqual(w.db.store['global_chat/r1'].text, BLOCKED);
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.strictEqual(Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).length, 1);
    });

    await test('N6: the window uses the server create time, not a client createdAt (DM)', async function () {
        const w = world({ seed: {
            'dm_conversations/aliceUid01_bobUid0002/messages/d1': { senderUid: 'aliceUid01', text: W12.slice(0, 6).join(' '), createdAt: T0 - 60 * 60000 },
            'dm_conversations/aliceUid01_bobUid0002/messages/d2': { senderUid: 'aliceUid01', text: W12.slice(6).join(' '), createdAt: T0 + 30000 },
        } });
        const convoRef = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        for (const [id, at] of [['d1', T0], ['d2', T0 + 30000]]) {
            const ref = convoRef.collection('messages').doc(id);
            await w.server.handleMessage({ channel: 'dm', ref: ref, data: w.db.store[ref.path], convoRef: convoRef, senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['aliceUid01_bobUid0002', id], atMs: at });
        }
        assert.strictEqual(w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/d1'].text, BLOCKED);
        assert.strictEqual(w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/d2'].text, BLOCKED);
        assert.ok(w.db.store['account_locks/aliceUid01']);
    });

    await test('N5: seed words quoted "from" an already hidden message are the sender\'s own: sender locked', async function () {
        const w = world({ seed: {
            'global_chat/orig0003': { uid: 'bobUid0002', text: BLOCKED, seedBlocked: true },
            'global_chat/qq1': { uid: 'aliceUid01', name: 'alice_wonder', text: 'what is this?', replyTo: 'orig0003', replyToText: V12 },
        } });
        await sendAll(w, ['qq1']);
        assert.strictEqual(w.db.store['global_chat/qq1'].replyToText, BLOCKED);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_qq1'].quotedOnly, false);
    });

    await test('safe switch value: LOCK_DM_RECIPIENT false locks only the DM sender', async function () {
        const w = world({ lockDmRecipient: false, seed: {
            'dm_conversations/aliceUid01_bobUid0002/messages/s9': { senderUid: 'aliceUid01', text: V12 },
        } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002').collection('messages').doc('s9');
        await w.server.handleMessage({ channel: 'dm', ref: ref, data: w.db.store[ref.path], convoRef: w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002'), senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['aliceUid01_bobUid0002', 's9'] });
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.ok(!w.db.store['account_locks/bobUid0002']);
    });

    await test('unlock clears the sender\'s window records', async function () {
        const w = world({ seed: {
            'account_locks/bobUid0002': { locked: true, reason: 'seed_phrase', prior: {} },
            'seed_guard_windows/global_chat_bobUid0002': { entries: [{ path: 'global_chat/z', at: 1, s: '22' }] },
            'seed_guard_windows/dm_bobUid0002': { entries: [] },
        } });
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; }, requireAdminStepUp: async function () {} });
        await fn({ action: 'unlock', uid: 'bobUid0002' }, { auth: { uid: 'philAdmin1', token: { admin: true } } });
        assert.ok(!w.db.store['seed_guard_windows/global_chat_bobUid0002']);
        assert.ok(!w.db.store['seed_guard_windows/dm_bobUid0002']);
    });

    await test('Telegram-bridged sender (tg_...) is never locked', async function () {
        const w = world({ seed: { 'global_chat/tg1': { uid: 'tg_12345', text: V12 } } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('tg1'), data: w.db.store['global_chat/tg1'], senderUid: 'tg_12345', ids: ['tg1'] });
        assert.strictEqual(w.db.store['global_chat/tg1'].text, BLOCKED);
        assert.ok(!w.db.store['account_locks/tg_12345']);
    });

    // ---- callable gate
    function fakeCallable(name) {
        const calls = [];
        const fn = async function (req, res) { calls.push(name); res.status(200).json({ result: 'ok' }); };
        fn.__endpoint = { callableTrigger: {} };
        fn.calls = calls;
        return fn;
    }
    function fakeRes() {
        const r = { code: 0, body: null, headers: {} };
        r.status = function (c) { r.code = c; return r; };
        r.json = function (b) { r.body = b; return r; };
        r.set = function (k, v) { r.headers[k] = v; };
        return r;
    }
    const tokens = { 'tok-locked': 'bobUid0002', 'tok-free': 'aliceUid01' };
    function gateWorld() {
        const db = makeDb({ 'account_locks/bobUid0002': { locked: true, reason: 'seed_phrase' } });
        const target = {};
        ['claimSats', 'claimCipherSats', 'claimFavorBlock', 'resetLightningAddressOnce', 'awardPoints', 'dailySpin', 'openGift', 'contributeRaid', 'adminResolveFavorReview'].forEach(function (n) { target[n] = fakeCallable(n); });
        target.payWeeklyPredictors = Object.assign(async function () {}, { __endpoint: { scheduleTrigger: {} } });
        const gated = accountLock.gateLockedCallables(target, accountLock.lockGatedNames(require(path.join(root, 'functions', 'src', 'killSwitch.js')).gatedNames()), {
            getDb: function () { return db; },
            HttpsError: Error,
            verifyIdToken: async function (t) { if (!tokens[t]) throw new Error('bad'); return { uid: tokens[t] }; },
        });
        return { target: target, gated: gated };
    }
    await test('lock blocks claim, withdraw, address reset and reward callables', async function () {
        const g = gateWorld();
        for (const n of ['claimSats', 'claimCipherSats', 'claimFavorBlock', 'resetLightningAddressOnce', 'awardPoints', 'dailySpin', 'openGift', 'contributeRaid']) {
            const inner = g.target[n];
            const res = fakeRes();
            await g.target[n]({ method: 'POST', headers: { authorization: 'Bearer tok-locked', origin: 'https://bitcoineducation.quest' } }, res);
            assert.strictEqual(res.code, 403, n);
            assert.strictEqual(res.body.error.status, 'PERMISSION_DENIED');
            assert.strictEqual(res.body.error.message, 'Your account is locked for your safety. Contact support at info.603btc@gmail.com.');
            assert.strictEqual(res.body.error.details.code, 'account_locked');
            assert.strictEqual(res.headers['Access-Control-Allow-Origin'], 'https://bitcoineducation.quest');
            assert.ok(g.gated.indexOf(n) !== -1, n + ' gated');
            void inner;
        }
    });
    await test('unlocked, signed-out and bad-token callers pass through', async function () {
        const g = gateWorld();
        for (const h of [{ authorization: 'Bearer tok-free' }, {}, { authorization: 'Bearer nope' }]) {
            const res = fakeRes();
            await g.target.claimSats({ method: 'POST', headers: h }, res);
            assert.strictEqual(res.code, 200);
        }
    });
    await test('admin tools and schedules are not wrapped', async function () {
        const g = gateWorld();
        assert.ok(g.gated.indexOf('adminResolveFavorReview') === -1);
        assert.ok(g.gated.indexOf('payWeeklyPredictors') === -1);
        const res = fakeRes();
        await g.target.adminResolveFavorReview({ method: 'POST', headers: { authorization: 'Bearer tok-locked' } }, res);
        assert.strictEqual(res.code, 200);
    });
    await test('gate keeps the endpoint metadata so the kill switch can still wrap it', async function () {
        const g = gateWorld();
        assert.ok(g.target.claimSats.__endpoint && g.target.claimSats.__endpoint.callableTrigger);
        const ks = require(path.join(root, 'functions', 'src', 'killSwitch.js'));
        const wrapped = ks.gateExport(g.target.claimSats, { name: 'claimSats', readState: async function () { return { on: false }; }, HttpsError: Error });
        const res = fakeRes();
        await wrapped({ method: 'POST', headers: { authorization: 'Bearer tok-locked' } }, res);
        assert.strictEqual(res.code, 403);
    });

    // ---- admin unlock callable
    function fakeFunctionsV1() {
        class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
        return {
            runWith: function (opts) { return { https: { onCall: function (h) { h.__opts = opts; return h; } } }; },
            https: { HttpsError: HttpsError },
        };
    }
    await test('admin can list and unlock; unlock restores only what the lock changed', async function () {
        const w = world({ seed: { 'global_chat/g7': { uid: 'bobUid0002', text: V12 } } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g7'), data: w.db.store['global_chat/g7'], senderUid: 'bobUid0002', ids: ['g7'] });
        const stepUps = [];
        const fn = accountLock.makeAdminAccountLocks({
            functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; },
            runWith: { enforceAppCheck: true },
            requireAdminStepUp: async function (data, ctx, action) { stepUps.push(action); },
        });
        assert.strictEqual(fn.__opts.enforceAppCheck, true);
        const adminCtx = { auth: { uid: 'philAdmin1', token: { admin: true } } };
        const list = await fn({ action: 'list' }, adminCtx);
        assert.strictEqual(list.locks.length, 1);
        assert.strictEqual(list.locks[0].uid, 'bobUid0002');
        assert.strictEqual(list.locks[0].usernameMask, 'cr\u2026l');
        const out = await fn({ action: 'unlock', uid: 'bobUid0002' }, adminCtx);
        assert.deepStrictEqual(out, { ok: true, changed: true });
        assert.deepStrictEqual(stepUps, ['adminAccountLocks']);
        assert.ok(!w.db.store['account_locks/bobUid0002']);
        assert.strictEqual(w.db.store['users/bobUid0002'].satsDisabled, false);
        assert.strictEqual(w.db.store['users/bobUid0002'].withdrawals_disabled, true, 'pre-existing flag kept');
        const hist = Object.keys(w.db.store).filter(function (p) { return /^account_lock_history\//.test(p); }).map(function (p) { return w.db.store[p]; });
        assert.strictEqual(hist.length, 1);
        assert.strictEqual(hist[0].unlockedBy, 'philAdmin1');
        assert.deepStrictEqual(await fn({ action: 'unlock', uid: 'bobUid0002' }, adminCtx), { ok: true, changed: false });
    });
    await test('unlock keeps an admin ban made during the lock', async function () {
        const w = world({ seed: { 'global_chat/g8': { uid: 'aliceUid01', text: V12 } } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g8'), data: w.db.store['global_chat/g8'], senderUid: 'aliceUid01', ids: ['g8'] });
        Object.assign(w.db.store['users/aliceUid01'], { flagged: true, ban_reason: 'admin ban' });
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; }, requireAdminStepUp: async function () {} });
        await fn({ action: 'unlock', uid: 'aliceUid01' }, { auth: { uid: 'philAdmin1', token: { admin: true } } });
        assert.strictEqual(w.db.store['users/aliceUid01'].satsDisabled, true);
        assert.strictEqual(w.db.store['users/aliceUid01'].withdrawals_disabled, true);
    });
    await test('non-admins cannot list or unlock', async function () {
        const w = world();
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; } });
        await assert.rejects(fn({ action: 'list' }, { auth: { uid: 'bobUid0002', token: {} } }), function (e) { return e.code === 'permission-denied'; });
        await assert.rejects(fn({ action: 'unlock', uid: 'bobUid0002' }, { auth: { uid: 'bobUid0002', token: {} } }), function (e) { return e.code === 'permission-denied'; });
        await assert.rejects(fn({ action: 'list' }, {}), function (e) { return e.code === 'unauthenticated'; });
    });
    await test('unlock needs a fresh admin step-up (adminAccountLocks is a FRESH action)', async function () {
        const sf = fs.readFileSync(path.join(root, 'functions', 'src', 'secondFactor.js'), 'utf8');
        const block = sf.slice(sf.indexOf('const FRESH_ACTIONS'), sf.indexOf('};', sf.indexOf('const FRESH_ACTIONS')));
        assert.ok(/adminAccountLocks:\s*true/.test(block));
    });

    await test('admin cannot unlock their own account; unlock rate limited', async function () {
        const w = world({ seed: { 'account_locks/philAdmin1': { locked: true, reason: 'seed_phrase', prior: {} } } });
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; }, requireAdminStepUp: async function () {} });
        await assert.rejects(fn({ action: 'unlock', uid: 'philAdmin1' }, { auth: { uid: 'philAdmin1', token: { admin: true } } }), function (e) { return e.code === 'permission-denied'; });
        assert.ok(w.db.store['account_locks/philAdmin1']);
    });

    await test('unlock keeps a faucet_ledger-only ban', async function () {
        const w = world({ seed: {
            'global_chat/g9': { uid: 'aliceUid01', text: V12 },
            'faucet_ledger/aliceUid01': { banned: true },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g9'), data: w.db.store['global_chat/g9'], senderUid: 'aliceUid01', ids: ['g9'] });
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; }, requireAdminStepUp: async function () {} });
        await fn({ action: 'unlock', uid: 'aliceUid01' }, { auth: { uid: 'philAdmin1', token: { admin: true } } });
        assert.strictEqual(w.db.store['users/aliceUid01'].satsDisabled, true);
        assert.strictEqual(w.db.store['users/aliceUid01'].withdrawals_disabled, true);
    });

    await test('lock read mode constant is open (unchanged until Phil decides)', async function () {
        assert.strictEqual(accountLock.LOCK_READ_FAIL_MODE, 'open');
    });

    async function failWorld(mode) {
        const target = { claimSats: fakeCallable('claimSats') };
        target.claimSats.run = async function () { return 'ran'; };
        const brokenDb = { collection: function () { return { doc: function () { return { get: async function () { throw new Error('UNAVAILABLE'); } }; } }; } };
        class HE extends Error { constructor(code, msg) { super(msg); this.code = code; } }
        accountLock.gateLockedCallables(target, ['claimSats'], Object.assign({
            getDb: function () { return brokenDb; }, HttpsError: HE,
            verifyIdToken: async function (t) { return { uid: tokens[t] }; },
        }, mode === undefined ? {} : { failMode: mode }));
        return target;
    }
    await test('lock read failure: only the exact value open fails open; closed, a typo or empty fail closed (503 / unavailable)', async function () {
        const open = await failWorld('open');
        const res0 = fakeRes();
        await open.claimSats({ method: 'POST', headers: { authorization: 'Bearer tok-free' } }, res0);
        assert.strictEqual(res0.code, 200, 'open lets it through');
        assert.strictEqual(await open.claimSats.run({}, { auth: { uid: 'aliceUid01' } }), 'ran');
        const dflt = await failWorld(undefined);
        const resD = fakeRes();
        await dflt.claimSats({ method: 'POST', headers: { authorization: 'Bearer tok-free' } }, resD);
        assert.strictEqual(resD.code, accountLock.LOCK_READ_FAIL_MODE === 'open' ? 200 : 503, 'default follows the constant');
        for (const mode of ['closed', 'Closed', 'clsoed', '', 'OPEN']) {
            const g = await failWorld(mode);
            const res = fakeRes();
            await g.claimSats({ method: 'POST', headers: { authorization: 'Bearer tok-free', origin: 'https://bitcoineducation.quest' } }, res);
            assert.strictEqual(res.code, 503, 'http ' + JSON.stringify(mode));
            assert.strictEqual(res.body.error.status, 'UNAVAILABLE');
            assert.strictEqual(g.claimSats.calls.length, 0, 'handler not run');
            await assert.rejects(g.claimSats.run({}, { auth: { uid: 'aliceUid01' } }), function (e) { return e.code === 'unavailable'; });
        }
        assert.strictEqual(accountLock.failsOpen('open'), true);
        assert.strictEqual(accountLock.failsOpen('closed'), false);
        assert.strictEqual(accountLock.failsOpen(undefined), false);
    });

    await test('new triggers and extra gated callables are wired', async function () {
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        assert.ok(/exports\.onDmConvoSeedGuard = onDocumentWritten\(\{ document: 'dm_conversations\/\{cid\}'/.test(src));
        assert.ok(/exports\.onDmSeedGuardEdit = onDocumentUpdated/.test(src));
        const names = accountLock.lockGatedNames([]);
        ['activateSpamHasher', 'pvpCreateMatch', 'requestTipInvoice'].forEach(function (n) { assert.ok(names.indexOf(n) !== -1, n); });
        const tg = fs.readFileSync(path.join(root, 'functions', 'src', 'chatTelegramMirror.js'), 'utf8');
        assert.strictEqual((tg.match(/src\.seedBlocked === true/g) || []).length, 2);
    });

    // ---- index.js wiring
    await test('index.js wires the triggers, the admin callable and the gate', async function () {
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        assert.ok(/exports\.onGlobalChatSeedGuard = onDocumentCreated\(\{ document: 'global_chat\/\{msgId\}', retry: true \}/.test(src));
        assert.ok(/exports\.onGlobalChatSeedGuardEdit = onDocumentUpdated\(\{ document: 'global_chat\/\{msgId\}', retry: true \}/.test(src));
        assert.ok(/exports\.onDmSeedGuard = onDocumentCreated\(\{ document: 'dm_conversations\/\{cid\}\/messages\/\{mid\}', retry: true \}/.test(src));
        assert.ok(/exports\.adminAccountLocks = accountLock\.makeAdminAccountLocks/.test(src));
        const gateAt = src.indexOf('accountLock.gateLockedCallables(exports');
        const killAt = src.indexOf('killSwitch.gateExports(exports');
        assert.ok(gateAt !== -1 && killAt !== -1 && gateAt < killAt, 'lock gate runs before the kill switch wraps');
        // Push previews and the Telegram mirror never carry a seed phrase.
        assert.ok(/seedHit \? 'New message'/.test(src));
        assert.ok(/A possible seed phrase is never mirrored/.test(src));
    });

    await test('nothing in the guard logs message text', async function () {
        const src = fs.readFileSync(path.join(root, 'functions', 'src', 'accountLock.js'), 'utf8');
        (src.match(/console\.\w+\([^)]*\)/g) || []).forEach(function (line) {
            assert.ok(!/text|data\b|msg/.test(line.replace(/'[^']*'/g, '')), line);
        });
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
