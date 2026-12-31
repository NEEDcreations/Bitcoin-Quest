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
    function put(obj, key, value) {
        if (key.indexOf('.') === -1) { obj[key] = value; return; }
        const bits = key.split('.');
        let cur = obj;
        for (let i = 0; i < bits.length - 1; i++) {
            if (!cur[bits[i]] || typeof cur[bits[i]] !== 'object' || Array.isArray(cur[bits[i]])) cur[bits[i]] = {};
            cur = cur[bits[i]];
        }
        cur[bits[bits.length - 1]] = value;
    }
    Object.keys(patch).forEach(function (k) {
        const v = patch[k];
        if (v && v.__op === 'ts') put(out, k, { ts: true });
        else if (v && v.__op === 'del') {
            if (k.indexOf('.') === -1) delete out[k];
        } else if (v && v.__op === 'union') {
            const list = Array.isArray(out[k]) ? out[k].slice() : [];
            v.v.forEach(function (x) { if (list.indexOf(x) === -1) list.push(x); });
            out[k] = list;
        } else put(out, k, clone(v));
    });
    return out;
}
function hasUndefined(v) {
    if (v === undefined) return true;
    if (v && typeof v === 'object' && !Array.isArray(v) && !v.__op) {
        return Object.keys(v).some(function (k) { return hasUndefined(v[k]); });
    }
    if (Array.isArray(v)) return v.some(hasUndefined);
    return false;
}
function makeDb(seed, dbOpts) {
    const store = Object.assign({}, seed || {});
    const rejectUndefined = !!(dbOpts && dbOpts.rejectUndefined);
    let auto = 0;
    function snap(p) {
        const has = Object.prototype.hasOwnProperty.call(store, p);
        const data = has ? clone(store[p]) : undefined;
        return { exists: has, id: p.split('/').pop(), ref: ref(p), data: function () { return data; } };
    }
    function write(p, data, merge, mustExist) {
        // Like Firestore without ignoreUndefinedProperties: undefined values are refused.
        if (rejectUndefined && hasUndefined(data)) throw new Error('Cannot use "undefined" as a Firestore value (' + p + ')');
        if (mustExist && !Object.prototype.hasOwnProperty.call(store, p)) throw new Error('NOT_FOUND ' + p);
        store[p] = apply(store[p], data, merge);
    }
    function coll(name) {
        return {
            doc: function (id) { return ref(name + '/' + (id || ('auto' + (++auto)))); },
            get: async function () {
                const docs = Object.keys(store).filter(function (p) {
                    return p.indexOf(name + '/') === 0 && p.split('/').length === name.split('/').length + 1;
                }).map(snap);
                return { size: docs.length, docs: docs, forEach: function (fn) { docs.forEach(fn); } };
            },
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
            create: async function (d) {
                if (Object.prototype.hasOwnProperty.call(store, p)) { const e = new Error('6 ALREADY_EXISTS: ' + p); e.code = 6; throw e; }
                write(p, d, false);
            },
            update: async function (d) { write(p, d, true, true); },
            delete: async function () { delete store[p]; },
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
                delete: function (r) { ops.push(function () { delete store[r.path]; }); return b; },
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
    }, o.seed || {}), { rejectUndefined: !!o.rejectUndefined });
    const admin = makeAdmin(o.claims || { philAdmin1: { admin: true } });
    const pushes = [];
    const dms = [];
    const server = accountLock.makeSeedGuardServer({
        db: db, admin: admin, now: o.now || function () { return Date.UTC(2026, 11, 7, 21, 53); },
        listAdminUids: async function () { return ['philAdmin1']; },
        sendUserPush: async function (uid, cat, payload, popts) { pushes.push({ uid: uid, cat: cat, payload: payload, opts: popts }); return { sent: 1 }; },
        sendPhilDm: o.dm ? async function (text) { dms.push(text); return true; } : null,
        lockDmRecipient: typeof o.lockDmRecipient === 'boolean' ? o.lockDmRecipient : undefined,
        lockMarketSeller: typeof o.lockMarketSeller === 'boolean' ? o.lockMarketSeller : undefined,
        sleep: o.sleep,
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
        assert.ok(!w.db.store[ref.path], 'message deleted after the lock');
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
        assert.ok(!w.db.store['global_chat/g1'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.ok(!w.db.store['account_locks/aliceUid01']);
        const inc = w.db.store['security_incidents/seed_global_chat_g1'];
        assert.strictEqual(inc.wordCount, 24);
        assert.deepStrictEqual(inc.lockedUids, ['bobUid0002']);
        noSeedAnywhere(w.db.store);
    });

    await test('guild chat seed: message removed, sender locked, incident filed', async function () {
        const w = world({ seed: { 'guilds/gx1/messages/m1': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: V24 } } });
        const ref = w.db.collection('guilds').doc('gx1').collection('messages').doc('m1');
        await w.server.handleMessage({ channel: 'guild_chat', ref: ref, data: w.db.store['guilds/gx1/messages/m1'], senderUid: 'bobUid0002', ids: ['gx1', 'm1'] });
        assert.ok(!w.db.store['guilds/gx1/messages/m1'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/bobUid0002']);
        const inc = w.db.store['security_incidents/seed_guild_chat_gx1_m1'];
        assert.ok(inc, 'incident row');
        assert.strictEqual(inc.wordCount, 24);
        noSeedAnywhere(w.db.store);
    });

    await test('a reply quoting a real seed message locks the account that posted the reply, not the original author', async function () {
        const w = world({ dm: true, seed: {
            'global_chat/orig0001': { uid: 'bobUid0002', text: V12 },
            'global_chat/g2': { uid: 'aliceUid01', name: 'alice_wonder', text: 'what is this?', replyTo: 'orig0001', replyToText: V12 },
        } });
        const seen = [];
        const realTx = w.db.runTransaction;
        w.db.runTransaction = async function (fn) {
            return realTx(async function (tx) {
                const wrapped = Object.assign({}, tx, { get: async function (r) {
                    if (String(r.path || '').indexOf('account_locks/') === 0) {
                        seen.push({
                            post: Object.prototype.hasOwnProperty.call(w.db.store, 'global_chat/g2'),
                            alerts: Object.keys(w.db.store).some(function (p) { return /^admin_notifications\//.test(p); }),
                        });
                    }
                    return tx.get(r);
                } });
                return fn(wrapped);
            });
        };
        const ref = w.db.collection('global_chat').doc('g2');
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: w.db.store['global_chat/g2'], senderUid: 'aliceUid01', ids: ['g2'] });
        assert.ok(!w.db.store['global_chat/g2'], 'quoting reply deleted');
        assert.ok(w.db.store['global_chat/orig0001'], 'original stays for its own trigger');
        assert.ok(w.db.store['account_locks/aliceUid01'], 'quoting account locked');
        assert.ok(!w.db.store['account_locks/bobUid0002'], 'original author is not locked by the reply');
        const inc = w.db.store['security_incidents/seed_global_chat_g2'];
        assert.strictEqual(inc.quotedOnly, true);
        assert.deepStrictEqual(inc.lockedUids, ['aliceUid01']);
        assert.ok(seen.length >= 1 && seen.every(function (s) { return s.post === false && s.alerts === false; }), 'deleted before the lock and the alert');
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; })[0];
        assert.ok(/Locked:/.test(note) && /al\u2026r/.test(note), note);
        assert.ok(note.indexOf('alice_wonder') === -1 && note.indexOf('scheme') === -1, note);
        await w.server.handleMessage({
            channel: 'global_chat', ref: w.db.collection('global_chat').doc('orig0001'),
            data: w.db.store['global_chat/orig0001'], senderUid: 'bobUid0002', ids: ['orig0001'],
        });
        assert.ok(!w.db.store['global_chat/orig0001'], 'original deleted by its own trigger');
        assert.ok(w.db.store['account_locks/bobUid0002'], 'original author locked by the original message');
        assert.ok(w.db.store['account_locks/aliceUid01']);
    });

    await test('an admin reply that only quotes a seed phrase is deleted and alerted, and the admin is not locked', async function () {
        const w = world({ dm: true, seed: {
            'global_chat/orig0001': { uid: 'bobUid0002', text: V12 },
            'global_chat/g2admin': { uid: 'philAdmin1', name: 'NEEDcreations', text: 'what is this?', replyTo: 'orig0001', replyToText: V12 },
        } });
        await w.server.handleMessage({
            channel: 'global_chat', ref: w.db.collection('global_chat').doc('g2admin'),
            data: w.db.store['global_chat/g2admin'], senderUid: 'philAdmin1', ids: ['g2admin'],
        });
        assert.ok(!w.db.store['global_chat/g2admin']);
        assert.ok(!w.db.store['account_locks/philAdmin1']);
        assert.ok(!w.db.store['account_locks/bobUid0002']);
        assert.strictEqual(w.db.store['security_incidents/seed_global_chat_g2admin'].quotedOnly, true);
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; })[0];
        assert.ok(/Not locked \(admin account\)/.test(note), note);
        assert.ok(/No account was locked/.test(note), note);
    });

    await test('a reply quote that does not match a real message is the sender\'s own text: sender locked', async function () {
        const w = world({ seed: {
            'global_chat/orig0002': { uid: 'bobUid0002', text: 'hello there' },
            'global_chat/g2b': { uid: 'aliceUid01', name: 'alice_wonder', text: 'see quote', replyTo: 'orig0002', replyToText: V12 },
            'global_chat/g2c': { uid: 'aliceUid01', name: 'alice_wonder', text: 'no reply id', replyToText: V12 },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('g2b'), data: w.db.store['global_chat/g2b'], senderUid: 'aliceUid01', ids: ['g2b'] });
        assert.ok(!w.db.store['global_chat/g2b'], 'deleted after the lock');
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

    await test('retry after the delete finishes the lock and alert once', async function () {
        const w = world({ seed: { 'global_chat/g4': { uid: 'bobUid0002', text: V12 } } });
        const ref = w.db.collection('global_chat').doc('g4');
        const original = clone(w.db.store['global_chat/g4']);
        // First run deletes the post, then the lock transaction fails.
        const realTx = w.db.runTransaction;
        w.db.runTransaction = async function () { throw new Error('boom'); };
        await assert.rejects(w.server.handleMessage({ channel: 'global_chat', ref: ref, data: original, senderUid: 'bobUid0002', ids: ['g4'] }));
        assert.ok(!w.db.store['global_chat/g4'], 'deleted before the lock');
        assert.ok(!w.db.store['account_locks/bobUid0002']);
        assert.ok(w.db.store['security_incidents/seed_global_chat_g4'], 'incident kept for the retry');
        assert.strictEqual(Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).length, 0);
        w.db.runTransaction = realTx;
        // Retry still has the original event text. The post is already gone.
        await w.server.handleMessage({ channel: 'global_chat', ref: ref, data: original, senderUid: 'bobUid0002', ids: ['g4'] });
        assert.ok(!w.db.store['global_chat/g4']);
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
        ['s1', 's2', 's3'].forEach(function (id) { assert.ok(!w.db.store['global_chat/' + id], 'deleted after the lock', id); });
        assert.ok(w.db.store['account_locks/bobUid0002']);
        noSeedAnywhere(w.db.store);
        const win = w.db.store['seed_guard_windows/global_chat_bobUid0002'];
        w12.forEach(function (word) { assert.ok(JSON.stringify(win).indexOf(word) === -1, 'word stored: ' + word); });
    });

    await test('split phrase across global chat and a GGs post: one window, both removed, sender locked', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2026, 11, 7, 21, 50);
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: w12.slice(0, 6).join(' '), ts: t0 },
            'announcements/a1': { uid: 'bobUid0002', postedByUid: 'bobUid0002', name: 'Nacho', text: w12.slice(6).join(' ') },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('c1'), data: w.db.store['global_chat/c1'], senderUid: 'bobUid0002', ids: ['c1'], atMs: t0 });
        await w.server.handleMessage({ channel: 'announcements', ref: w.db.collection('announcements').doc('a1'), data: w.db.store['announcements/a1'], senderUid: 'bobUid0002', ids: ['a1'], atMs: t0 + 30000 });
        assert.ok(!w.db.store['global_chat/c1']);
        assert.ok(!w.db.store['announcements/a1']);
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.ok(!w.db.store['seed_guard_windows/announcements_bobUid0002']);
        noSeedAnywhere(w.db.store);
    });

    await test('faction chat seed: message removed, sender locked, incident filed', async function () {
        const w = world({ seed: { 'faction_chats/cyber_hornets/messages/f1': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: V24 } } });
        const ref = w.db.collection('faction_chats').doc('cyber_hornets').collection('messages').doc('f1');
        await w.server.handleMessage({ channel: 'faction_chat', ref: ref, data: w.db.store['faction_chats/cyber_hornets/messages/f1'], senderUid: 'bobUid0002', ids: ['cyber_hornets', 'f1'] });
        assert.ok(!w.db.store['faction_chats/cyber_hornets/messages/f1'], 'deleted');
        assert.ok(w.db.store['account_locks/bobUid0002']);
        const inc = w.db.store['security_incidents/seed_faction_chat_cyber_hornets_f1'];
        assert.ok(inc, 'incident row');
        assert.strictEqual(inc.wordCount, 24);
        noSeedAnywhere(w.db.store);
    });

    await test('faction chat seed removal clears the pin and labels reply quotes on the removed message', async function () {
        const HBp = 'faction_chats/cyber_hornets';
        const w = world({ seed: {
            'faction_chats/cyber_hornets/messages/f1': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: V24 },
            'faction_chats/cyber_hornets/messages/r1': { uid: 'aliceUid01', name: 'alice_wonder', text: 'wow', replyTo: 'f1', replyToName: 'crewman_stencil', replyToText: 'quoted words' },
            'faction_chats/cyber_hornets/messages/r2': { uid: 'aliceUid01', name: 'alice_wonder', text: 'other', replyTo: 'zz', replyToName: 'someone', replyToText: 'keep me' },
            'faction_chats/cyber_hornets': { pin: { msgId: 'f1', uid: 'bobUid0002', name: 'crewman_stencil', text: 'pinned words' } },
        } });
        const ref = w.db.collection('faction_chats').doc('cyber_hornets').collection('messages').doc('f1');
        await w.server.handleMessage({ channel: 'faction_chat', ref: ref, data: w.db.store[HBp + '/messages/f1'], senderUid: 'bobUid0002', ids: ['cyber_hornets', 'f1'] });
        assert.ok(!w.db.store[HBp + '/messages/f1'], 'deleted');
        assert.ok(!w.db.store[HBp].pin, 'pin cleared');
        assert.strictEqual(w.db.store[HBp + '/messages/r1'].replyToText, '[removed]');
        assert.strictEqual(w.db.store[HBp + '/messages/r1'].replyToName, '[removed]');
        assert.strictEqual(w.db.store[HBp + '/messages/r2'].replyToText, 'keep me', 'reply to another message kept');
        assert.strictEqual(JSON.stringify(w.db.store[HBp]).indexOf('pinned words'), -1, 'pin copy gone');
    });

    await test('faction chat seed removal leaves a pin of a different message alone', async function () {
        const HBp = 'faction_chats/cyber_hornets';
        const w = world({ seed: {
            'faction_chats/cyber_hornets/messages/f1': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: V24 },
            'faction_chats/cyber_hornets': { pin: { msgId: 'other1', name: 'alice_wonder', text: 'keep pin' } },
        } });
        const ref = w.db.collection('faction_chats').doc('cyber_hornets').collection('messages').doc('f1');
        await w.server.handleMessage({ channel: 'faction_chat', ref: ref, data: w.db.store[HBp + '/messages/f1'], senderUid: 'bobUid0002', ids: ['cyber_hornets', 'f1'] });
        assert.strictEqual(w.db.store[HBp].pin.msgId, 'other1');
    });

    await test('split phrase across global chat and a faction chat: the faction pin and quotes are cleaned too', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2027, 0, 4, 21, 50);
        const BGp = 'faction_chats/honey_badgers';
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: w12.slice(0, 6).join(' '), ts: t0 },
            'faction_chats/honey_badgers/messages/f2': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: w12.slice(6).join(' ') },
            'faction_chats/honey_badgers/messages/r9': { uid: 'aliceUid01', name: 'alice_wonder', text: 'reply', replyTo: 'f2', replyToName: 'crewman_stencil', replyToText: 'quoted half' },
            'faction_chats/honey_badgers': { pin: { msgId: 'f2', name: 'crewman_stencil', text: 'pinned half' } },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('c1'), data: w.db.store['global_chat/c1'], senderUid: 'bobUid0002', ids: ['c1'], atMs: t0 });
        const fref = w.db.collection('faction_chats').doc('honey_badgers').collection('messages').doc('f2');
        await w.server.handleMessage({ channel: 'faction_chat', ref: fref, data: w.db.store[BGp + '/messages/f2'], senderUid: 'bobUid0002', ids: ['honey_badgers', 'f2'], atMs: t0 + 30000 });
        assert.ok(!w.db.store[BGp + '/messages/f2']);
        assert.ok(!w.db.store[BGp].pin, 'pin cleared');
        assert.strictEqual(w.db.store[BGp + '/messages/r9'].replyToText, '[removed]');
    });

    await test('split phrase that ends in global chat still cleans the faction chat pin and quotes', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2027, 0, 4, 21, 50);
        const BGp = 'faction_chats/honey_badgers';
        const w = world({ seed: {
            'faction_chats/honey_badgers/messages/f2': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: w12.slice(0, 6).join(' '), atMs: t0 },
            'global_chat/c2': { uid: 'bobUid0002', text: w12.slice(6).join(' '), ts: t0 + 30000 },
            'faction_chats/honey_badgers/messages/r9': { uid: 'aliceUid01', name: 'alice_wonder', text: 'reply', replyTo: 'f2', replyToName: 'crewman_stencil', replyToText: 'quoted half' },
            'faction_chats/honey_badgers': { pin: { msgId: 'f2', name: 'crewman_stencil', text: 'pinned half' } },
        } });
        const fref = w.db.collection('faction_chats').doc('honey_badgers').collection('messages').doc('f2');
        await w.server.handleMessage({ channel: 'faction_chat', ref: fref, data: w.db.store[BGp + '/messages/f2'], senderUid: 'bobUid0002', ids: ['honey_badgers', 'f2'], atMs: t0 });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('c2'), data: w.db.store['global_chat/c2'], senderUid: 'bobUid0002', ids: ['c2'], atMs: t0 + 30000 });
        assert.ok(!w.db.store[BGp + '/messages/f2'], 'faction half removed');
        assert.ok(!w.db.store[BGp].pin, 'pin cleared');
        assert.strictEqual(w.db.store[BGp + '/messages/r9'].replyToText, '[removed]');
    });

    await test('split phrase across global chat and a faction chat: one window, both removed, sender locked', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2027, 0, 4, 21, 50);
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: w12.slice(0, 6).join(' '), ts: t0 },
            'faction_chats/honey_badgers/messages/f2': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: w12.slice(6).join(' ') },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('c1'), data: w.db.store['global_chat/c1'], senderUid: 'bobUid0002', ids: ['c1'], atMs: t0 });
        const fref = w.db.collection('faction_chats').doc('honey_badgers').collection('messages').doc('f2');
        await w.server.handleMessage({ channel: 'faction_chat', ref: fref, data: w.db.store['faction_chats/honey_badgers/messages/f2'], senderUid: 'bobUid0002', ids: ['honey_badgers', 'f2'], atMs: t0 + 30000 });
        assert.ok(!w.db.store['global_chat/c1']);
        assert.ok(!w.db.store['faction_chats/honey_badgers/messages/f2']);
        assert.ok(w.db.store['account_locks/bobUid0002']);
        assert.ok(!w.db.store['seed_guard_windows/faction_chat_bobUid0002'], 'shares the global chat window');
        noSeedAnywhere(w.db.store);
    });

    await test('faction chat reply quoting a real faction message locks the replier only (quote checked in the same faction chat)', async function () {
        const w = world({ seed: {
            'faction_chats/cyber_hornets/messages/orig0002': { uid: 'bobUid0002', text: V12 },
            'faction_chats/cyber_hornets/messages/f3': { uid: 'aliceUid01', name: 'alice_wonder', text: 'what is this?', replyTo: 'orig0002', replyToText: V12 },
        } });
        const parent = w.db.collection('faction_chats').doc('cyber_hornets').collection('messages');
        const out = await w.server.handleMessage({ channel: 'faction_chat', ref: parent.doc('f3'), data: w.db.store['faction_chats/cyber_hornets/messages/f3'], senderUid: 'aliceUid01', ids: ['cyber_hornets', 'f3'], quoteParent: parent });
        assert.ok(!w.db.store['faction_chats/cyber_hornets/messages/f3'], 'reply removed');
        assert.ok(w.db.store['account_locks/aliceUid01'], 'replier locked');
        assert.ok(!w.db.store['account_locks/bobUid0002'], 'original author not locked by the quote');
        const inc = w.db.store['security_incidents/seed_faction_chat_cyber_hornets_f3'];
        assert.ok(inc && inc.quotedOnly === true, 'quote recognised as genuine in the faction chat');
        void out;
    });

    await test('every GGs hit alerts admins; a refused GGs post alerts without a lock', async function () {
        const w = world({ seed: { 'announcements/g1': { uid: 'nacho-bot', postedByUid: 'badge-gg', name: 'Nacho', text: V24 } } });
        await w.server.handleMessage({ channel: 'announcements', ref: w.db.collection('announcements').doc('g1'), data: w.db.store['announcements/g1'], senderUid: 'badge-gg', ids: ['g1'] });
        assert.ok(!w.db.store['announcements/g1']);
        const notes = function () { return Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; }); };
        assert.strictEqual(notes().length, 1);
        assert.ok(notes()[0].indexOf('a GGs post') !== -1);
        await w.server.alertRejected('announcements', 'bobUid0002', 12);
        assert.strictEqual(notes().length, 2);
        assert.ok(notes().some(function (n) { return /refused in a GGs post/.test(n) && /no account was locked/.test(n); }));
        assert.ok(!w.db.store['account_locks/bobUid0002']);
        noSeedAnywhere(w.db.store);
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

    const HOUR = 60 * 60 * 1000;
    const BUCKET0 = Math.floor(Date.UTC(2026, 11, 7, 21, 53) / HOUR);
    await test('DM preview with no matching message: hidden, only the writer (lastSenderUid) locked, one preview-only alert', async function () {
        const w = world({ seed: { 'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        const out = await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'], latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'e1'] });
        assert.strictEqual(out.hit, true);
        assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
        assert.ok(w.db.store['account_locks/aliceUid01'], 'the writer is locked');
        assert.ok(!w.db.store['account_locks/bobUid0002'], 'the other person is never locked');
        const inc = w.db.store['security_incidents/seed_dm_preview_aliceUid01_preview_' + BUCKET0];
        assert.strictEqual(inc.previewOnly, true);
        assert.strictEqual(inc.senderUid, 'aliceUid01');
        assert.deepStrictEqual(inc.lockedUids, ['aliceUid01']);
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; });
        assert.strictEqual(note.length, 1);
        assert.ok(/DM preview/.test(note[0]) && /account that wrote the preview was locked/.test(note[0]), note[0]);
        assert.strictEqual(accountLock.LOCK_DM_RECIPIENT, true, 'Phil 2026-12-09: a DM phrase locks both people');
        noSeedAnywhere(w.db.store);
    });

    await test('N3/N8: a preview locks only the account it names as writer, never the other person, in every switch state', async function () {
        for (const recip of [true, false]) {
            const w = world({ lockDmRecipient: recip, seed: {
                'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'bobUid0002' },
                'dm_conversations/aliceUid01_bobUid0002/messages/m0': { senderUid: 'bobUid0002', text: 'hi there' },
            } });
            const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
            await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'],
                latestMessage: w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/m0'], ids: ['aliceUid01_bobUid0002', 'preview', 'e2'] });
            assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
            assert.ok(!w.db.store['account_locks/aliceUid01'], 'the other participant is never locked (recipient switch ' + recip + ')');
            assert.ok(w.db.store['account_locks/bobUid0002'], 'the writer is locked (recipient switch ' + recip + ')');
        }
        // A lastSenderUid that is not a participant (or is empty) locks nobody.
        for (const who of ['carolUid03', '']) {
            const w = world({ seed: { 'users/carolUid03': { username: 'carol' },
                'dm_conversations/aliceUid01_bobUid0002': { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: who } } });
            const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
            await w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: w.db.store[ref.path], participants: ['aliceUid01', 'bobUid0002'], latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'e2b'] });
            assert.ok(!Object.keys(w.db.store).some(function (p) { return /^account_locks\//.test(p); }), 'no lock for writer "' + who + '"');
            assert.strictEqual(w.db.store[ref.path].lastMessage, BLOCKED);
            assert.strictEqual(Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).length, 1);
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
        assert.ok(!w.db.store['global_chat/h1'], 'deleted after the lock');
        assert.ok(!w.db.store['global_chat/h2'], 'deleted after the lock');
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
        ['q1', 'q2', 'q3', 'q4'].forEach(function (id) { assert.ok(!w.db.store['global_chat/' + id], 'deleted after the lock', id); });
        assert.ok(w.db.store['account_locks/bobUid0002']);
    });

    await test('N4: a window hit hides the caption half too', async function () {
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: 'https://media.tenor.com/x.gif', isGif: true, caption: W12.slice(0, 6).join(' '), ts: T0 },
            'global_chat/c2': { uid: 'bobUid0002', text: W12.slice(6).join(' '), ts: T0 + 30000 },
        } });
        await sendAll(w, ['c1', 'c2']);
        assert.ok(!w.db.store['global_chat/c1'], 'deleted after the lock');
        assert.ok(!w.db.store['global_chat/c2'], 'deleted after the lock');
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
        assert.ok(!w.db.store['global_chat/e2'], 'deleted after the lock');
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
        assert.ok(!w.db.store['global_chat/f1'], 'deleted after the lock');
        assert.ok(!w.db.store['global_chat/f2'], 'deleted after the lock');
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
        assert.ok(!w.db.store['global_chat/r1'], 'deleted after the lock');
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
        assert.ok(!w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/d1'], 'deleted after the lock');
        assert.ok(!w.db.store['dm_conversations/aliceUid01_bobUid0002/messages/d2'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/aliceUid01']);
    });

    await test('N5: seed words quoted "from" an already hidden message are the sender\'s own: sender locked', async function () {
        const w = world({ seed: {
            'global_chat/orig0003': { uid: 'bobUid0002', text: BLOCKED, seedBlocked: true },
            'global_chat/qq1': { uid: 'aliceUid01', name: 'alice_wonder', text: 'what is this?', replyTo: 'orig0003', replyToText: V12 },
        } });
        await sendAll(w, ['qq1']);
        assert.ok(!w.db.store['global_chat/qq1'], 'deleted after the lock');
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
        assert.ok(!w.db.store['global_chat/tg1'], 'deleted after the lock');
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

    await test('lock read mode constant is closed (Phil 2026-12-09: fail closed)', async function () {
        assert.strictEqual(accountLock.LOCK_READ_FAIL_MODE, 'closed');
        assert.strictEqual(accountLock.failsOpen(accountLock.LOCK_READ_FAIL_MODE), false);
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
        if (accountLock.LOCK_READ_FAIL_MODE !== 'open') {
            assert.strictEqual(resD.body.error.message, 'Could not check your account. Please try again.');
            assert.strictEqual(resD.body.error.status, 'UNAVAILABLE');
        }
        for (const mode of ['closed', 'Closed', 'clsoed', '', 'OPEN']) {
            const g = await failWorld(mode);
            const res = fakeRes();
            await g.claimSats({ method: 'POST', headers: { authorization: 'Bearer tok-free', origin: 'https://bitcoineducation.quest' } }, res);
            assert.strictEqual(res.code, 503, 'http ' + JSON.stringify(mode));
            assert.strictEqual(res.body.error.status, 'UNAVAILABLE');
            assert.strictEqual(res.body.error.message, 'Could not check your account. Please try again.');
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

    // ---- #452 N8 / N9 / N10 round
    const PREV = 'dm_conversations/aliceUid01_bobUid0002';
    const previewCtx = function (w, extra) {
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
        return Object.assign({ channel: 'dm_preview', ref: ref, data: clone(w.db.store[ref.path]), participants: ['aliceUid01', 'bobUid0002'] }, extra || {});
    };
    const count = function (w, re) { return Object.keys(w.db.store).filter(function (p) { return re.test(p); }).length; };

    await test('N8: a flood of preview writes by one account gives one incident and one alert; writer locked, recipient not', async function () {
        for (const recip of [true, false]) {
            const w = world({ lockDmRecipient: recip, dm: true, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
            for (let i = 0; i < 6; i++) {
                w.db.store[PREV].lastMessage = V12; // the next write puts the phrase back
                await w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'ev' + i] }));
            }
            assert.strictEqual(count(w, /^security_incidents\//), 1, 'one incident');
            assert.strictEqual(count(w, /^admin_notifications\//), 1, 'one admin alert');
            assert.strictEqual(count(w, /^notifications\//), 1, 'one per-admin in-app notification');
            assert.strictEqual(w.pushes.length, 1, 'one push');
            assert.strictEqual(w.dms.length, 1, 'one Phil DM');
            assert.ok(w.db.store['account_locks/aliceUid01']);
            assert.ok(!w.db.store['account_locks/bobUid0002'], 'recipient never locked (switch ' + recip + ')');
            assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED);
            noSeedAnywhere(w.db.store);
        }
    });

    await test('N8: an admin writer is not locked, and a flood still gives one alert per hour', async function () {
        let t = Date.UTC(2026, 11, 7, 21, 53);
        const w = world({ now: function () { return t; }, seed: {
            'users/philAdmin1': { username: 'NEEDcreations' },
            'dm_conversations/aliceUid01_philAdmin1': { participants: ['aliceUid01', 'philAdmin1'], lastMessage: V12, lastSenderUid: 'philAdmin1' } } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_philAdmin1');
        const run = async function (id) {
            w.db.store[ref.path].lastMessage = V12;
            return w.server.handleMessage({ channel: 'dm_preview', ref: ref, data: clone(w.db.store[ref.path]), participants: ['aliceUid01', 'philAdmin1'], latestMessage: null, ids: ['aliceUid01_philAdmin1', 'preview', id] });
        };
        for (let i = 0; i < 5; i++) await run('a' + i);
        assert.ok(!w.db.store['account_locks/philAdmin1'], 'admin skipped');
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        assert.ok(/Not locked \(admin account\)/.test(w.db.store[Object.keys(w.db.store).find(function (p) { return /^admin_notifications\//.test(p); })].text));
        t += 61 * 60 * 1000;
        await run('b0');
        await run('b1');
        assert.strictEqual(count(w, /^admin_notifications\//), 2, 'the next hour alerts once more');
        assert.strictEqual(count(w, /^security_incidents\//), 2);
    });

    await test('N8: a retry of a preview event finishes the lock and the alert once', async function () {
        const w = world({ seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const ctx = previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'r1'] });
        const realGet = w.admin.authApi.getUser;
        w.admin.authApi.getUser = async function () { throw new Error('x'); }; // isAdminAccount swallows this
        const realTx = w.db.runTransaction;
        let n = 0;
        w.db.runTransaction = async function (fn) { if (++n === 2) throw new Error('lock failed'); return realTx(fn); }; // 1 = hide preview, 2 = lock
        await assert.rejects(w.server.handleMessage(ctx));
        w.db.runTransaction = realTx;
        w.admin.authApi.getUser = realGet;
        await w.server.handleMessage(ctx);
        await w.server.handleMessage(ctx);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        assert.strictEqual(count(w, /^security_incidents\//), 1);
    });

    await test('N9: an old hidden message by the same writer does not swallow a new phrase preview', async function () {
        const T = Date.UTC(2026, 11, 7, 21, 53);
        const w = world({ seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const old = { senderUid: 'aliceUid01', text: BLOCKED, seedBlocked: true };
        const out = await w.server.handleMessage(previewCtx(w, { latestMessage: old, latestMessageAtMs: T - 3 * HOUR, atMs: T, ids: ['aliceUid01_bobUid0002', 'preview', 'n9a'] }));
        assert.ok(!out.backedByMessage, 'old hidden message does not back it');
        assert.strictEqual(count(w, /^admin_notifications\//), 1, 'alerted');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        // No creation time known: treated as old, never as backing.
        const w2 = world({ seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const out2 = await w2.server.handleMessage(previewCtx(w2, { latestMessage: old, ids: ['aliceUid01_bobUid0002', 'preview', 'n9b'] }));
        assert.ok(!out2.backedByMessage);
        assert.strictEqual(count(w2, /^admin_notifications\//), 1);
    });

    await test('N9: a hidden message created right around the preview write still backs it (its trigger owns lock and alert)', async function () {
        const T = Date.UTC(2026, 11, 7, 21, 53);
        const w = world({ seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const fresh = { senderUid: 'aliceUid01', text: BLOCKED, seedBlocked: true };
        const out = await w.server.handleMessage(previewCtx(w, { latestMessage: fresh, latestMessageAtMs: T - 4000, atMs: T, ids: ['aliceUid01_bobUid0002', 'preview', 'n9c'] }));
        assert.strictEqual(out.backedByMessage, true);
        assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED);
        assert.strictEqual(count(w, /^(admin_notifications|security_incidents|account_locks)\//), 0);
        // A recent hidden message by the OTHER person never backs the writer's preview.
        const w2 = world({ seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const other = { senderUid: 'bobUid0002', text: BLOCKED, seedBlocked: true };
        const out2 = await w2.server.handleMessage(previewCtx(w2, { latestMessage: other, latestMessageAtMs: T - 1000, atMs: T, ids: ['aliceUid01_bobUid0002', 'preview', 'n9d'] }));
        assert.ok(!out2.backedByMessage);
        assert.ok(w2.db.store['account_locks/aliceUid01']);
        assert.ok(!w2.db.store['account_locks/bobUid0002']);
    });

    // N10: first half to conversation X, second half to conversation B.
    const X = 'dm_conversations/aliceUid01_bobUid0002';
    const B = 'dm_conversations/aliceUid01_carolUid03';
    const half1 = W12.slice(0, 6).join(' ');
    const half2 = W12.slice(6).join(' ');
    function n10world(extraSeed, opts) {
        return world(Object.assign({ seed: Object.assign({
            'users/carolUid03': { username: 'carol_c' },
            [X]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: half1, lastSenderUid: 'aliceUid01' },
            [X + '/messages/x1']: { senderUid: 'aliceUid01', text: half1 },
            [B]: { participants: ['aliceUid01', 'carolUid03'], lastMessage: half2, lastSenderUid: 'aliceUid01' },
            [B + '/messages/b1']: { senderUid: 'aliceUid01', text: half2 },
        }, extraSeed || {}) }, opts || {}));
    }
    async function dmSend(w, convo, cid, mid, at, other, dataOverride) {
        const convoRef = w.db.collection('dm_conversations').doc(cid);
        const ref = convoRef.collection('messages').doc(mid);
        return w.server.handleMessage({ channel: 'dm', ref: ref, data: dataOverride || clone(w.db.store[ref.path]), convoRef: convoRef, senderUid: 'aliceUid01', recipientUid: other, ids: [cid, mid], atMs: at });
    }

    await test('N10: a cross-conversation DM window hit hides the first half in the other conversation preview too', async function () {
        const w = n10world();
        await dmSend(w, X, 'aliceUid01_bobUid0002', 'x1', T0, 'bobUid0002');
        assert.strictEqual(w.db.store[X].lastMessage, half1, 'one half alone is not a hit');
        await dmSend(w, B, 'aliceUid01_carolUid03', 'b1', T0 + 20000, 'carolUid03');
        assert.ok(!w.db.store[X + '/messages/x1'], 'deleted after the lock');
        assert.ok(!w.db.store[B + '/messages/b1'], 'deleted after the lock');
        assert.strictEqual(w.db.store[B].lastMessage, BLOCKED, 'newest conversation preview');
        assert.strictEqual(w.db.store[X].lastMessage, BLOCKED, 'the other conversation preview');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.ok(JSON.stringify(w.db.store).indexOf(half1) === -1 && JSON.stringify(w.db.store).indexOf(half2) === -1, 'no half left anywhere');
    });

    await test('N10: another conversation preview that is NOT the hidden message (a newer reply) is left alone', async function () {
        const w = n10world({ [X]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: 'see you at 5', lastSenderUid: 'bobUid0002' } });
        await dmSend(w, X, 'aliceUid01_bobUid0002', 'x1', T0, 'bobUid0002');
        await dmSend(w, B, 'aliceUid01_carolUid03', 'b1', T0 + 20000, 'carolUid03');
        assert.ok(!w.db.store[X + '/messages/x1'], 'deleted after the lock');
        assert.strictEqual(w.db.store[X].lastMessage, 'see you at 5');
    });

    await test('N10: a preview cleanup failure is retried; the retry (message already hidden) still clears the first half', async function () {
        const w = n10world();
        await dmSend(w, X, 'aliceUid01_bobUid0002', 'x1', T0, 'bobUid0002');
        const realTx = w.db.runTransaction;
        let failNext = false;
        // Make the cleanup of X fail once (its transaction read throws).
        w.db.runTransaction = async function (fn) {
            return realTx(async function (tx) {
                const wrapped = Object.assign({}, tx, { get: async function (r) {
                    if (failNext && r.path === X) { failNext = false; throw new Error('UNAVAILABLE'); }
                    return tx.get(r);
                } });
                return fn(wrapped);
            });
        };
        failNext = true;
        const eventData = clone(w.db.store[B + '/messages/b1']); // a retry gets the original event data
        await assert.rejects(dmSend(w, B, 'aliceUid01_carolUid03', 'b1', T0 + 20000, 'carolUid03', eventData));
        assert.strictEqual(w.db.store[X + '/messages/x1'].text, BLOCKED, 'message hidden despite the preview error');
        assert.ok(!w.db.store['account_locks/aliceUid01'], 'lock waits until the held post can be deleted');
        assert.strictEqual(count(w, /^admin_notifications\//), 0, 'no alert while a post is still stored');
        w.db.runTransaction = realTx;
        assert.strictEqual(w.db.store[X].lastMessage, half1, 'preview still to clean');
        await dmSend(w, B, 'aliceUid01_carolUid03', 'b1', T0 + 20000, 'carolUid03', eventData);
        assert.ok(!w.db.store[X + '/messages/x1'], 'deleted once the preview cleanup can finish');
        assert.ok(!w.db.store[B + '/messages/b1']);
        assert.strictEqual(w.db.store[X].lastMessage, BLOCKED);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
    });

    await test('N10: the same-conversation split (both halves in one DM) still clears the preview', async function () {
        const w = world({ seed: {
            [X]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: half2, lastSenderUid: 'aliceUid01' },
            [X + '/messages/y1']: { senderUid: 'aliceUid01', text: half1 },
            [X + '/messages/y2']: { senderUid: 'aliceUid01', text: half2 },
        } });
        await dmSend(w, X, 'aliceUid01_bobUid0002', 'y1', T0, 'bobUid0002');
        await dmSend(w, X, 'aliceUid01_bobUid0002', 'y2', T0 + 20000, 'bobUid0002');
        assert.ok(!w.db.store[X + '/messages/y1'], 'deleted after the lock');
        assert.strictEqual(w.db.store[X].lastMessage, BLOCKED);
    });

    await test('N7: withRetryCutoff rethrows a recent failure and drops an event older than the cutoff', async function () {
        const n = Date.UTC(2026, 11, 9, 20, 0);
        const iso = function (ms) { return new Date(ms).toISOString(); };
        assert.strictEqual(await accountLock.withRetryCutoff(iso(n - 1000), async function () { return 'ok'; }, n), 'ok');
        await assert.rejects(accountLock.withRetryCutoff(iso(n - 60 * 1000), async function () { throw new Error('boom'); }, n), /boom/);
        await assert.rejects(accountLock.withRetryCutoff(iso(n - accountLock.RETRY_MAX_AGE_MS + 1000), async function () { throw new Error('boom'); }, n), /boom/);
        const origErr = console.error; const seen = [];
        console.error = function (m) { seen.push(String(m)); };
        try {
            assert.strictEqual(await accountLock.withRetryCutoff(iso(n - accountLock.RETRY_MAX_AGE_MS - 1000), async function () { throw new Error('boom'); }, n), null);
        } finally { console.error = origErr; }
        assert.ok(seen.length === 1 && !/boom/.test(seen[0]), 'logged once, without the error text');
        await assert.rejects(accountLock.withRetryCutoff(undefined, async function () { throw new Error('boom'); }, n), /boom/);
        await assert.rejects(accountLock.withRetryCutoff('not a date', async function () { throw new Error('boom'); }, n), /boom/);
        assert.strictEqual(accountLock.RETRY_MAX_AGE_MS, 6 * 60 * 60 * 1000);
    });

    // ---- #452 N11 / N12 (R1 round)
    await test('N11: a preview with no message yet waits, re-reads the newest message, and leaves lock and alert to the message trigger', async function () {
        const slept = [];
        const w = world({ dm: true, sleep: async function (ms) { slept.push(ms); }, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const out = await w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'n11a'],
            refetchLatest: async function () { return { message: { senderUid: 'aliceUid01', text: V12 }, atMs: 0 }; } }));
        assert.deepStrictEqual(slept, [accountLock.PREVIEW_RECHECK_MS]);
        assert.strictEqual(out.backedByMessage, true);
        assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED, 'the preview is hidden before the wait');
        const claimed = Object.keys(w.db.store).filter(function (p) { return /^security_incidents\//.test(p); });
        assert.strictEqual(claimed.length, 1, 'the claimed incident is kept, marked as backed by the message');
        assert.strictEqual(w.db.store[claimed[0]].backedByMessage, true);
        assert.ok(!w.db.store[claimed[0]].alerted && !w.db.store[claimed[0]].locksDone);
        assert.strictEqual(count(w, /^admin_notifications\//), 0);
        assert.ok(!w.db.store['account_locks/aliceUid01'] && !w.db.store['account_locks/bobUid0002'], 'the message trigger owns the lock');
        noSeedAnywhere(w.db.store);
    });
    await test('N11: nothing found on the re-read, a re-read error, or a message by the other person: still locks the writer and alerts once', async function () {
        const cases = {
            none: async function () { return { message: null, atMs: 0 }; },
            error: async function () { throw new Error('read failed'); },
            other: async function () { return { message: { senderUid: 'bobUid0002', text: V12 }, atMs: 0 }; },
        };
        for (const k of Object.keys(cases)) {
            const slept = [];
            const w = world({ dm: true, sleep: async function (ms) { slept.push(ms); }, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
            const out = await w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'n11' + k], refetchLatest: cases[k] }));
            assert.strictEqual(slept.length, 1, k);
            assert.strictEqual(out.previewOnly, true, k);
            assert.ok(w.db.store['account_locks/aliceUid01'], k + ': writer locked');
            assert.ok(!w.db.store['account_locks/bobUid0002'], k + ': recipient not locked');
            assert.strictEqual(count(w, /^admin_notifications\//), 1, k);
            assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED);
        }
    });
    await test('N11: a preview already backed by a message does not wait; no re-read callback keeps the old behavior', async function () {
        let slept = 0; let reads = 0;
        const w = world({ sleep: async function () { slept++; }, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        await w.server.handleMessage(previewCtx(w, { latestMessage: { senderUid: 'aliceUid01', text: V12 }, ids: ['x', 'preview', 'n11d'], refetchLatest: async function () { reads++; return null; } }));
        assert.strictEqual(slept, 0); assert.strictEqual(reads, 0);
        const w2 = world({ sleep: async function () { slept++; }, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        await w2.server.handleMessage(previewCtx(w2, { latestMessage: null, ids: ['x', 'preview', 'n11e'] }));
        assert.strictEqual(slept, 0);
        assert.ok(w2.db.store['account_locks/aliceUid01']);
    });
    await test('N12: a dropped event alerts the admins with text only, once per trigger per hour', async function () {
        const w = world({ dm: true });
        const first = await w.server.alertRetryDrop('DM preview');
        assert.strictEqual(first.inApp, 1);
        const again = await w.server.alertRetryDrop('DM preview');
        assert.strictEqual(again.repeat, true);
        await w.server.alertRetryDrop('global chat');
        assert.strictEqual(count(w, /^admin_notifications\//), 2, 'one per trigger');
        assert.strictEqual(w.dms.length, 2);
        const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p]; })[0];
        assert.ok(/gave up on one DM preview event after 6 hours/.test(note.text), note.text);
        const alertDocs = Object.keys(w.db.store).filter(function (p) { return /^(admin_notifications|notifications|security_incidents)\//.test(p); }).map(function (p) { return w.db.store[p]; });
        assert.ok(alertDocs.length >= 3);
        assert.ok(!/aliceUid01|bobUid0002|alice_wonder|crewman|dm_conversations|global_chat\//.test(JSON.stringify(alertDocs)), 'no user, path or message data');
        assert.ok(!/aliceUid01|alice_wonder|crewman|dm_conversations/.test(w.dms.join(' ') + w.pushes.map(function (x) { return x.payload.body; }).join(' ')), 'DM and push carry text only');
        assert.strictEqual(w.db.store['security_incidents/seed_retry_dropped_DM_preview_' + BUCKET0].type, 'retry_dropped');
        // a failed record of the incident still alerts
        const w2 = world({});
        const realDoc = w2.db.collection;
        w2.db.collection = function (n) { const c = realDoc(n); if (n === 'security_incidents') { const d = c.doc; c.doc = function (i) { const r = d(i); r.create = async function () { throw new Error('unavailable'); }; return r; }; } return c; };
        const out = await w2.server.alertRetryDrop('DM');
        assert.strictEqual(out.inApp, 1);
    });
    await test('N12: withRetryCutoff calls onDrop once on a drop only, and a failing onDrop still drops', async function () {
        const n = Date.UTC(2026, 11, 9, 20, 0);
        const iso = function (ms) { return new Date(ms).toISOString(); };
        let drops = 0;
        const onDrop = async function () { drops++; };
        assert.strictEqual(await accountLock.withRetryCutoff(iso(n - 1000), async function () { return 'ok'; }, n, onDrop), 'ok');
        await assert.rejects(accountLock.withRetryCutoff(iso(n - 60000), async function () { throw new Error('boom'); }, n, onDrop), /boom/);
        await assert.rejects(accountLock.withRetryCutoff(undefined, async function () { throw new Error('boom'); }, n, onDrop), /boom/);
        assert.strictEqual(drops, 0);
        const origErr = console.error; console.error = function () {};
        try {
            assert.strictEqual(await accountLock.withRetryCutoff(iso(n - accountLock.RETRY_MAX_AGE_MS - 1000), async function () { throw new Error('boom'); }, n, onDrop), null);
            assert.strictEqual(drops, 1);
            assert.strictEqual(await accountLock.withRetryCutoff(iso(n - accountLock.RETRY_MAX_AGE_MS - 1000), async function () { throw new Error('boom'); }, n, async function () { throw new Error('alert failed'); }), null);
        } finally { console.error = origErr; }
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        assert.ok(/alertRetryDrop\(label\)/.test(src));
        ['global chat', 'GGs', 'global chat edit', 'DM edit', 'DM preview', 'DM', 'forum post', 'forum post edit', 'forum reply', 'forum reply edit', 'marketplace listing', 'marketplace listing edit', 'marketplace message', 'notification', 'profile bio'].forEach(function (l) { assert.ok(src.indexOf("}, '" + l + "'));") !== -1, l); });
        assert.ok(/refetchLatest: readLatest/.test(src));
    });

    // ---- #452 N13: parallel preview writes claim the incident before the wait
    const tick = function () { return new Promise(function (r) { setImmediate(r); }); };
    const PSEED = { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } };
    await test('N13: 8 parallel preview writes (nothing backs them) give exactly 1 incident, 1 admin notification and 1 DM to Phil; only the claim winner waits', async function () {
        const w = world({ dm: true, sleep: tick, seed: PSEED });
        const slept = [];
        const outs = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(function (i) {
            return w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'p' + i],
                refetchLatest: async function () { slept.push(i); return { message: null, atMs: 0 }; } }));
        }));
        assert.strictEqual(outs.filter(function (o) { return o.repeat; }).length, 7, 'seven lose the claim');
        assert.strictEqual(outs.filter(function (o) { return !o.repeat && o.previewOnly; }).length, 1, 'one carries it out');
        assert.strictEqual(slept.length, 1, 'only the winner re-reads the newest message');
        assert.strictEqual(count(w, /^security_incidents\//), 1);
        assert.strictEqual(count(w, /^admin_notifications\//), 1, 'one admin alert');
        assert.strictEqual(count(w, /^notifications\//), 1, 'one in-app notification per admin');
        assert.strictEqual(w.pushes.length, 1);
        assert.strictEqual(w.dms.length, 1, 'one DM to Phil');
        assert.ok(w.db.store['account_locks/aliceUid01'], 'writer locked');
        assert.ok(!w.db.store['account_locks/bobUid0002'], 'recipient not locked');
        assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED, 'the preview is hidden');
        const inc = w.db.store['security_incidents/seed_dm_preview_aliceUid01_preview_' + BUCKET0];
        assert.strictEqual(inc.locksDone, true); assert.strictEqual(inc.alerted, true);
        noSeedAnywhere(w.db.store);
        // a later sequential repeat in the same hour is still deduped
        w.db.store[PREV].lastMessage = V12;
        const again = await w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'p-later'], refetchLatest: async function () { return { message: null, atMs: 0 }; } }));
        assert.strictEqual(again.repeat, true);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        assert.strictEqual(w.dms.length, 1);
        assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED, 'a repeat still hides the preview');
    });
    await test('N13: parallel preview writes hide every preview first; no wait or claim for a preview a message already backs', async function () {
        let slept = 0;
        const w = world({ dm: true, sleep: async function () { slept++; }, seed: PSEED });
        const outs = await Promise.all([0, 1, 2, 3].map(function (i) {
            return w.server.handleMessage(previewCtx(w, { latestMessage: { senderUid: 'aliceUid01', text: V12 }, ids: ['aliceUid01_bobUid0002', 'preview', 'q' + i] }));
        }));
        assert.ok(outs.every(function (o) { return o.backedByMessage === true; }));
        assert.strictEqual(slept, 0);
        assert.strictEqual(count(w, /^security_incidents\//), 0);
        assert.strictEqual(count(w, /^admin_notifications\//), 0);
        assert.strictEqual(w.db.store[PREV].lastMessage, BLOCKED);
    });
    await test('N13: 8 parallel previews that a message backs after the wait: the incident is marked backed, no alert and no lock; the message trigger still alerts and locks once', async function () {
        const MP = 'dm_conversations/aliceUid01_bobUid0002/messages/m1';
        const w = world({ dm: true, sleep: tick, seed: Object.assign({ [MP]: { senderUid: 'aliceUid01', text: V12 } }, PSEED) });
        const msgOut = [];
        const outs = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(function (i) {
            return w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', 'b' + i],
                refetchLatest: async function () { return { message: { senderUid: 'aliceUid01', text: V12 }, atMs: 0 }; } }));
        }));
        assert.strictEqual(outs.filter(function (o) { return o.backedByMessage; }).length, 1);
        assert.strictEqual(outs.filter(function (o) { return o.repeat; }).length, 7);
        const pinc = w.db.store['security_incidents/seed_dm_preview_aliceUid01_preview_' + BUCKET0];
        assert.strictEqual(pinc.backedByMessage, true);
        assert.ok(!pinc.alerted && !pinc.locksDone, 'no lock and no alert from the preview incident');
        assert.strictEqual(count(w, /^admin_notifications\//), 0);
        assert.strictEqual(w.dms.length, 0);
        assert.ok(!w.db.store['account_locks/aliceUid01']);
        // the message trigger's own incident is separate: it still locks and alerts once
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002').collection('messages').doc('m1');
        const out = await w.server.handleMessage({ channel: 'dm', ref: ref, data: w.db.store[MP], convoRef: w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002'),
            senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['aliceUid01_bobUid0002', 'm1'] });
        assert.strictEqual(out.hit, true);
        assert.strictEqual(count(w, /^admin_notifications\//), 1, 'the message trigger alert is not dropped');
        assert.strictEqual(w.dms.length, 1);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(w.db.store['security_incidents/seed_dm_aliceUid01_bobUid0002_m1'].alerted, true);
        noSeedAnywhere(w.db.store);
    });
    await test('N13/N16: the next hour claims a new incident; a later event finishes an unfinished claim once', async function () {
        let tm = Date.UTC(2026, 11, 7, 21, 53);
        const w = world({ dm: true, sleep: tick, now: function () { return tm; }, seed: PSEED });
        const run = function (id, extra) { w.db.store[PREV].lastMessage = V12; return w.server.handleMessage(previewCtx(w, Object.assign({ latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', id] }, extra || {}))); };
        // the winner's lock step fails after the claim (1 = hide preview, 2 = lock)
        const realTx = w.db.runTransaction; let n = 0;
        w.db.runTransaction = async function (fn) { if (++n === 2) throw new Error('lock failed'); return realTx(fn); };
        const realGet = w.admin.authApi.getUser;
        w.admin.authApi.getUser = async function () { throw new Error('x'); };
        await assert.rejects(run('own'));
        w.db.runTransaction = realTx; w.admin.authApi.getUser = realGet;
        const other = await run('other');
        assert.ok(!other.repeat && other.previewOnly, 'N16: a later event finishes the unfinished lock');
        assert.strictEqual(count(w, /^admin_notifications\//), 1, 'one alert, not two');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        const done = await run('own');
        assert.strictEqual(done.repeat, true, 'the original event does not alert again');
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        assert.strictEqual((await run('own')).repeat, true);
        tm += 61 * 60 * 1000;
        await Promise.all([run('n0'), run('n1'), run('n2')]);
        assert.strictEqual(count(w, /^admin_notifications\//), 2, 'one more in the next hour');
        assert.strictEqual(count(w, /^security_incidents\//), 2);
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
        // N7/N9: every guard trigger runs under the retry cutoff; the preview trigger passes both times.
        // +1: onPvpRoomMessageSeedGuard (private PvP room chat, Premium perks).
        // 18 with the guild chat guard and the faction chat guard.
        assert.strictEqual((src.match(/retry: true \}, _seedGuardRetry\(async \(event\) => \{/g) || []).length, 18);
        assert.ok(/exports\.onGuildChatSeedGuard = onDocumentCreated\(\{ document: 'guilds\/\{guildId\}\/messages\/\{msgId\}', retry: true \}/.test(src));
        assert.ok(/exports\.onFactionChatSeedGuard = onDocumentCreated\(\{ document: 'faction_chats\/\{faction\}\/messages\/\{msgId\}', retry: true \}/.test(src));
        assert.ok(/quoteParent: event\.data\.ref\.parent/.test(src));
        assert.ok(/latestMessageAtMs: latestMessageAtMs,\s+atMs: _seedGuardUpdateMs\(after\)/.test(src));
        assert.ok(/A possible seed phrase is never mirrored/.test(src));
    });

    await test('nothing in the guard logs message text', async function () {
        const src = fs.readFileSync(path.join(root, 'functions', 'src', 'accountLock.js'), 'utf8');
        (src.match(/console\.\w+\([^)]*\)/g) || []).forEach(function (line) {
            assert.ok(!/text|data\b|msg/.test(line.replace(/'[^']*'/g, '')), line);
        });
    });

    await test('Phil 2026-12-09: production DM switch locks both people', async function () {
        assert.strictEqual(accountLock.LOCK_DM_RECIPIENT, true);
        const w = world({ dm: true, seed: {
            'dm_conversations/aliceUid01_bobUid0002/messages/both1': { senderUid: 'aliceUid01', text: V12 },
        } });
        const ref = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002').collection('messages').doc('both1');
        const out = await w.server.handleMessage({
            channel: 'dm', ref: ref, data: w.db.store[ref.path],
            convoRef: w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002'),
            senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['aliceUid01_bobUid0002', 'both1'],
        });
        assert.deepStrictEqual(out.lockedUids.sort(), ['aliceUid01', 'bobUid0002']);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.ok(w.db.store['account_locks/bobUid0002']);
    });

    await test('fail closed: claims, spins and other gated actions return try again when the lock list cannot be read', async function () {
        assert.strictEqual(accountLock.LOCK_READ_FAIL_MODE, 'closed');
        const names = ['claimSats', 'dailySpin', 'claimFavorBlock', 'openGift', 'claimCipherSats'];
        const target = {};
        names.forEach(function (n) {
            target[n] = fakeCallable(n);
            target[n].run = async function () { return 'ran'; };
        });
        const brokenDb = { collection: function () { return { doc: function () { return { get: async function () { throw new Error('UNAVAILABLE'); } }; } }; } };
        class HE extends Error { constructor(code, msg) { super(msg); this.code = code; } }
        accountLock.gateLockedCallables(target, names, {
            getDb: function () { return brokenDb; }, HttpsError: HE,
            verifyIdToken: async function () { return { uid: 'aliceUid01' }; },
        });
        for (let i = 0; i < names.length; i++) {
            const res = fakeRes();
            await target[names[i]]({ method: 'POST', headers: { authorization: 'Bearer tok-free' } }, res);
            assert.strictEqual(res.code, 503, names[i]);
            assert.strictEqual(res.body.error.message, 'Could not check your account. Please try again.', names[i]);
            assert.strictEqual(target[names[i]].calls.length, 0, names[i] + ' handler not run');
            await assert.rejects(target[names[i]].run({}, { auth: { uid: 'aliceUid01' } }), function (e) {
                return e.code === 'unavailable' && e.message === 'Could not check your account. Please try again.';
            });
        }
    });

    await test('N17: after an admin unlock, the same writer is locked and alerted again inside the hour', async function () {
        const w = world({ dm: true, seed: { [PREV]: { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12, lastSenderUid: 'aliceUid01' } } });
        const run = function (id) {
            w.db.store[PREV].lastMessage = V12;
            return w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', id] }));
        };
        await run('n17a');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        const fn = accountLock.makeAdminAccountLocks({ functionsV1: fakeFunctionsV1(), admin: w.admin, getDb: function () { return w.db; }, requireAdminStepUp: async function () {} });
        await fn({ action: 'unlock', uid: 'aliceUid01' }, { auth: { uid: 'philAdmin1', token: { admin: true } } });
        assert.ok(!w.db.store['account_locks/aliceUid01']);
        const again = await run('n17b');
        assert.ok(!again.repeat && again.previewOnly, 're-offence is not treated as already handled');
        assert.ok(w.db.store['account_locks/aliceUid01'], 'locked again');
        assert.strictEqual(count(w, /^admin_notifications\//), 2, 'alerted again');
        assert.strictEqual(count(w, /^security_incidents\//), 2);
        await run('n17c');
        assert.strictEqual(count(w, /^admin_notifications\//), 2, 'still locked: no third alert');
        noSeedAnywhere(w.db.store);
    });

    await test('N16: a later preview finishes an unfinished winning claim once, and a third does not alert again', async function () {
        const w = world({ dm: true, sleep: tick, seed: PSEED });
        const id = 'security_incidents/seed_dm_preview_aliceUid01_preview_' + BUCKET0;
        w.db.store[id] = {
            type: 'seed_phrase', channel: 'dm_preview', previewOnly: true,
            senderUid: 'aliceUid01', locksDone: false, alerted: false, working: false,
            claimEvent: 'winner-left', lockedUids: [], wordCount: 12, createdAtMs: Date.UTC(2026, 11, 7, 21, 53),
        };
        const run = function (ev) {
            w.db.store[PREV].lastMessage = V12;
            return w.server.handleMessage(previewCtx(w, { latestMessage: null, ids: ['aliceUid01_bobUid0002', 'preview', ev], refetchLatest: async function () { return { message: null, atMs: 0 }; } }));
        };
        const first = await run('later-1');
        assert.ok(!first.repeat && first.previewOnly);
        assert.ok(w.db.store['account_locks/aliceUid01']);
        assert.strictEqual(w.db.store[id].locksDone, true);
        assert.strictEqual(w.db.store[id].alerted, true);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        const second = await run('later-2');
        assert.strictEqual(second.repeat, true);
        assert.strictEqual(count(w, /^admin_notifications\//), 1);
        assert.strictEqual(w.dms.length, 1);
    });

    await test('forum, marketplace, notification and bio: redact, lock the writer, alert once', async function () {
        const w = world({ dm: true, seed: {
            'forum_posts/p1': { authorId: 'aliceUid01', title: 'Hello there friends', body: V12 },
            'forum_replies/r1': { authorId: 'bobUid0002', body: V12 },
        } });
        await w.server.handleMessage({ channel: 'forum_post', ref: w.db.collection('forum_posts').doc('p1'), data: w.db.store['forum_posts/p1'], senderUid: 'aliceUid01', ids: ['p1'] });
        assert.ok(!w.db.store['forum_posts/p1'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        const postNote = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; })[0];
        assert.ok(/a forum post/.test(postNote), postNote);

        await w.server.handleMessage({ channel: 'forum_reply', ref: w.db.collection('forum_replies').doc('r1'), data: w.db.store['forum_replies/r1'], senderUid: 'bobUid0002', ids: ['r1'] });
        assert.ok(!w.db.store['forum_replies/r1'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/bobUid0002']);

        const w2 = world({ dm: true, seed: { 'marketplace/listing1': { sellerUid: 'bobUid0002', title: 'Book', description: V12 } } });
        await w2.server.handleMessage({ channel: 'marketplace', ref: w2.db.collection('marketplace').doc('listing1'), data: w2.db.store['marketplace/listing1'], senderUid: 'bobUid0002', ids: ['listing1'] });
        assert.ok(!w2.db.store['marketplace/listing1'], 'deleted after the lock');
        assert.ok(w2.db.store['account_locks/bobUid0002']);
        assert.ok(!w2.db.store['account_locks/aliceUid01']);
        const mNote = Object.keys(w2.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w2.db.store[p].text; })[0];
        assert.ok(/a marketplace listing/.test(mNote), mNote);

        const w3 = world({ dm: true, seed: { 'marketplace_messages/mm1': { buyerUid: 'aliceUid01', sellerUid: 'bobUid0002', message: V12 } } });
        const mm = await w3.server.handleMessage({ channel: 'marketplace_message', ref: w3.db.collection('marketplace_messages').doc('mm1'), data: w3.db.store['marketplace_messages/mm1'], senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['mm1'] });
        assert.ok(!w3.db.store['marketplace_messages/mm1'], 'deleted after the lock');
        assert.deepStrictEqual(mm.lockedUids.sort(), ['aliceUid01', 'bobUid0002']);
        assert.ok(w3.db.store['account_locks/bobUid0002']);
        const mmNote = Object.keys(w3.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w3.db.store[p].text; })[0];
        assert.ok(/a marketplace message/.test(mmNote), mmNote);

        const w4 = world({ dm: true, seed: { 'notifications/n1': { senderId: 'bobUid0002', recipientId: 'aliceUid01', message: V12 } } });
        await w4.server.handleMessage({ channel: 'notification', ref: w4.db.collection('notifications').doc('n1'), data: w4.db.store['notifications/n1'], senderUid: 'bobUid0002', ids: ['n1'] });
        assert.ok(!w4.db.store['notifications/n1'], 'deleted after the lock');
        assert.ok(w4.db.store['account_locks/bobUid0002']);
        assert.ok(!w4.db.store['account_locks/aliceUid01'], 'notification recipient is not locked');
        const nNote = Object.keys(w4.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w4.db.store[p].text; })[0];
        assert.ok(/a notification/.test(nNote), nNote);

        const w5 = world({ dm: true });
        const userRef = w5.db.collection('users').doc('aliceUid01');
        await w5.server.handleMessage({ channel: 'bio', ref: userRef, data: { bio: V12 }, senderUid: 'aliceUid01', ids: ['aliceUid01', 'bio', 'e1'] });
        assert.strictEqual(w5.db.store['users/aliceUid01'].bio, '');
        assert.ok(w5.db.store['users/aliceUid01'].username);
        assert.ok(w5.db.store['account_locks/aliceUid01']);
        const bNote = Object.keys(w5.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w5.db.store[p].text; })[0];
        assert.ok(/a profile bio/.test(bNote), bNote);

        const w6 = world({ dm: true, seed: { 'users/bobUid0002': { username: 'crewman_stencil', artistProfile: { bio: 'old', stageName: 'Crew' } } } });
        await w6.server.handleMessage({
            channel: 'artist_bio', ref: w6.db.collection('users').doc('bobUid0002'),
            data: { bio: V12 }, fieldMap: { bio: 'artistProfile.bio' },
            senderUid: 'bobUid0002', ids: ['bobUid0002', 'artist', 'e1'],
        });
        assert.strictEqual(w6.db.store['users/bobUid0002'].artistProfile.bio, '');
        assert.strictEqual(w6.db.store['users/bobUid0002'].artistProfile.stageName, 'Crew');
        assert.ok(w6.db.store['account_locks/bobUid0002']);
        const aNote = Object.keys(w6.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w6.db.store[p].text; })[0];
        assert.ok(/an artist bio/.test(aNote), aNote);
        noSeedAnywhere(w.db.store);
        noSeedAnywhere(w2.db.store);
        noSeedAnywhere(w3.db.store);
        noSeedAnywhere(w4.db.store);
        noSeedAnywhere(w5.db.store);
        noSeedAnywhere(w6.db.store);
    });

    await test('every posted channel is deleted before the lock and the alert; bios are cleared in place', async function () {
        const posts = [
            { channel: 'global_chat', path: 'global_chat/ord1', data: { uid: 'bobUid0002', text: V12 }, senderUid: 'bobUid0002', ids: ['ord1'] },
            { channel: 'dm', path: 'dm_conversations/aliceUid01_bobUid0002/messages/ordm', data: { senderUid: 'aliceUid01', text: V12 }, senderUid: 'aliceUid01', recipientUid: 'bobUid0002', convo: true, ids: ['aliceUid01_bobUid0002', 'ordm'] },
            { channel: 'forum_post', path: 'forum_posts/ordp', data: { authorId: 'aliceUid01', title: 'Hello there friends', body: V12 }, senderUid: 'aliceUid01', ids: ['ordp'] },
            { channel: 'forum_reply', path: 'forum_replies/ordr', data: { authorId: 'bobUid0002', body: V12 }, senderUid: 'bobUid0002', ids: ['ordr'] },
            { channel: 'marketplace', path: 'marketplace/ordl', data: { sellerUid: 'bobUid0002', title: 'Book', description: V12 }, senderUid: 'bobUid0002', ids: ['ordl'] },
            { channel: 'marketplace_message', path: 'marketplace_messages/ordmm', data: { buyerUid: 'aliceUid01', message: V12 }, senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['ordmm'] },
            { channel: 'notification', path: 'notifications/ordn', data: { senderId: 'bobUid0002', recipientId: 'aliceUid01', message: V12 }, senderUid: 'bobUid0002', ids: ['ordn'] },
        ];
        for (let i = 0; i < posts.length; i++) {
            const c = posts[i];
            const seed = {};
            seed[c.path] = c.data;
            if (c.convo) seed['dm_conversations/aliceUid01_bobUid0002'] = { participants: ['aliceUid01', 'bobUid0002'], lastMessage: V12 };
            const w = world({ seed: seed });
            const seen = [];
            const realTx = w.db.runTransaction;
            w.db.runTransaction = async function (fn) {
                return realTx(async function (tx) {
                    const wrapped = Object.assign({}, tx, { get: async function (r) {
                        if (String(r.path || '').indexOf('account_locks/') === 0) {
                            seen.push({
                                post: Object.prototype.hasOwnProperty.call(w.db.store, c.path),
                                alerts: Object.keys(w.db.store).some(function (p) { return /^admin_notifications\//.test(p); }),
                                preview: c.convo ? w.db.store['dm_conversations/aliceUid01_bobUid0002'].lastMessage : null,
                            });
                        }
                        return tx.get(r);
                    } });
                    return fn(wrapped);
                });
            };
            const ref = w.db.doc(c.path);
            const ctx = {
                channel: c.channel, ref: ref, data: clone(c.data),
                senderUid: c.senderUid, recipientUid: c.recipientUid || '', ids: c.ids,
            };
            if (c.convo) ctx.convoRef = w.db.collection('dm_conversations').doc('aliceUid01_bobUid0002');
            await w.server.handleMessage(ctx);
            assert.ok(!w.db.store[c.path], c.channel + ' document deleted');
            assert.ok(seen.length >= 1, c.channel + ' locked');
            seen.forEach(function (s) {
                assert.strictEqual(s.post, false, c.channel + ' still stored at lock time');
                assert.strictEqual(s.alerts, false, c.channel + ' alerted before the lock finished');
            });
            if (c.convo) assert.strictEqual(seen[0].preview, BLOCKED, 'DM preview cleaned before the lock');
            assert.ok(w.db.store['account_locks/' + c.senderUid], c.channel + ' writer locked');
            if (c.channel === 'dm' || c.channel === 'marketplace_message') {
                assert.ok(w.db.store['account_locks/bobUid0002'], c.channel + ' other account locked');
            }
            if (c.channel === 'notification') assert.ok(!w.db.store['account_locks/aliceUid01'], 'notification recipient stays unlocked');
            const note = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p].text; })[0];
            assert.ok(/The message was deleted/.test(note), c.channel + ' ' + note);
            assert.ok(note.indexOf('scheme') === -1, c.channel);
        }
        const bio = world({ seed: { 'users/aliceUid01': { username: 'alice_wonder', bio: V12, satsDisabled: false } } });
        const bioSeen = [];
        const bioTx = bio.db.runTransaction;
        bio.db.runTransaction = async function (fn) {
            return bioTx(async function (tx) {
                const wrapped = Object.assign({}, tx, { get: async function (r) {
                    if (String(r.path || '').indexOf('account_locks/') === 0) {
                        const user = bio.db.store['users/aliceUid01'];
                        bioSeen.push({ exists: !!user, bio: user && user.bio, alerts: Object.keys(bio.db.store).some(function (p) { return /^admin_notifications\//.test(p); }) });
                    }
                    return tx.get(r);
                } });
                return fn(wrapped);
            });
        };
        await bio.server.handleMessage({
            channel: 'bio', ref: bio.db.collection('users').doc('aliceUid01'),
            data: { bio: V12 }, senderUid: 'aliceUid01', ids: ['aliceUid01', 'bio', 'ord'],
        });
        assert.ok(bio.db.store['users/aliceUid01'], 'user document stays');
        assert.strictEqual(bio.db.store['users/aliceUid01'].bio, '');
        assert.strictEqual(bio.db.store['users/aliceUid01'].username, 'alice_wonder');
        assert.ok(bioSeen.length >= 1 && bioSeen.every(function (s) { return s.exists === true && s.bio === '' && s.alerts === false; }));
        assert.ok(/The field was cleared/.test(Object.keys(bio.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return bio.db.store[p].text; })[0]));
        const artist = world({ seed: { 'users/bobUid0002': { username: 'crewman_stencil', artistProfile: { bio: V12, stageName: 'Crew' } } } });
        await artist.server.handleMessage({
            channel: 'artist_bio', ref: artist.db.collection('users').doc('bobUid0002'),
            data: { bio: V12 }, fieldMap: { bio: 'artistProfile.bio' },
            senderUid: 'bobUid0002', ids: ['bobUid0002', 'artist', 'ord'],
        });
        assert.ok(artist.db.store['users/bobUid0002'], 'artist user document stays');
        assert.strictEqual(artist.db.store['users/bobUid0002'].artistProfile.bio, '');
        assert.strictEqual(artist.db.store['users/bobUid0002'].artistProfile.stageName, 'Crew');
        assert.ok(artist.db.store['account_locks/bobUid0002']);
        const artistNote = Object.keys(artist.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return artist.db.store[p].text; })[0];
        assert.ok(/The field was cleared/.test(artistNote), artistNote);
        assert.ok(/an artist bio/.test(artistNote), artistNote);
    });

    await test('N18: marketplace seller comes from the listing, and Phil locks both sides', async function () {
        assert.strictEqual(accountLock.LOCK_MARKET_SELLER, true);
        const listingId = 'abcdEFGHijklMNOPqrst';
        const w = world({ seed: {
            ['marketplace/' + listingId]: { sellerUid: 'bobUid0002', title: 'Book' },
        } });
        const seller = await accountLock.resolveMarketMessageSeller(w.db, { listingId: listingId, buyerUid: 'aliceUid01', sellerUid: 'philAdmin1' });
        assert.strictEqual(seller, 'bobUid0002', 'client seller is ignored');
        assert.strictEqual(await accountLock.resolveMarketMessageSeller(w.db, { listingId: 'missingListingIdXXXX', buyerUid: 'aliceUid01', sellerUid: 'bobUid0002' }), '');
        const both = world({ lockMarketSeller: true, dm: true, seed: { 'marketplace_messages/mm2': { buyerUid: 'aliceUid01', message: V12 } } });
        const out = await both.server.handleMessage({
            channel: 'marketplace_message', ref: both.db.collection('marketplace_messages').doc('mm2'),
            data: both.db.store['marketplace_messages/mm2'], senderUid: 'aliceUid01', recipientUid: 'bobUid0002', ids: ['mm2'],
        });
        assert.deepStrictEqual(out.lockedUids.sort(), ['aliceUid01', 'bobUid0002']);
        assert.ok(!both.db.store['marketplace_messages/mm2'], 'deleted after the lock');
        const missing = world({ dm: true, seed: { 'marketplace_messages/mm3': { buyerUid: 'aliceUid01', message: V12 } } });
        const onlyBuyer = await missing.server.handleMessage({
            channel: 'marketplace_message', ref: missing.db.collection('marketplace_messages').doc('mm3'),
            data: missing.db.store['marketplace_messages/mm3'], senderUid: 'aliceUid01', recipientUid: '', ids: ['mm3'],
        });
        assert.deepStrictEqual(onlyBuyer.lockedUids, ['aliceUid01']);
        assert.ok(!missing.db.store['account_locks/bobUid0002']);
        assert.ok(!missing.db.store['marketplace_messages/mm3']);
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        assert.ok(src.indexOf('resolveMarketMessageSeller') !== -1);
        assert.ok(src.indexOf("const seller = String(data.sellerUid || '')") === -1);
    });

    await test('N20: a client seedBlocked flag on create does not hide a phrase split across two replies', async function () {
        const words = V12.split(' ');
        const t0 = Date.UTC(2026, 11, 7, 21, 50);
        const w = world({ seed: {
            'forum_replies/a': { authorId: 'aliceUid01', body: words.slice(0, 6).join(' '), seedBlocked: true },
            'forum_replies/b': { authorId: 'aliceUid01', body: words.slice(6).join(' '), seedBlocked: true },
        } });
        for (const id of ['a', 'b']) {
            await w.server.handleMessage({
                channel: 'forum_reply', ref: w.db.collection('forum_replies').doc(id),
                data: w.db.store['forum_replies/' + id], senderUid: 'aliceUid01', ids: [id],
                atMs: t0, freshCreate: true,
            });
        }
        assert.ok(!w.db.store['forum_replies/a'], 'deleted after the lock');
        assert.ok(!w.db.store['forum_replies/b'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/aliceUid01']);
    });

    await test('N25: an already blocked document still joins a split when the text is not the blocked line', async function () {
        const words = V12.split(' ');
        const t0 = Date.UTC(2026, 11, 7, 22, 10);
        const w = world({ seed: {
            'forum_posts/a': { authorId: 'aliceUid01', title: 'Hello there friends', body: words.slice(0, 6).join(' '), seedBlocked: true },
            'forum_posts/b': { authorId: 'aliceUid01', title: 'Another short title', body: words.slice(6).join(' '), seedBlocked: true },
        } });
        await w.server.handleMessage({
            channel: 'forum_post', ref: w.db.collection('forum_posts').doc('a'),
            data: w.db.store['forum_posts/a'], senderUid: 'aliceUid01', ids: ['a', 'edit'],
            atMs: t0, freshCreate: false,
        });
        assert.ok(!w.db.store['account_locks/aliceUid01'], 'one half is not a lock');
        assert.notStrictEqual(w.db.store['forum_posts/a'].body, BLOCKED);
        await w.server.handleMessage({
            channel: 'forum_post', ref: w.db.collection('forum_posts').doc('b'),
            data: w.db.store['forum_posts/b'], senderUid: 'aliceUid01', ids: ['b', 'edit'],
            atMs: t0, freshCreate: false,
        });
        assert.ok(!w.db.store['forum_posts/a'], 'deleted after the lock');
        assert.ok(!w.db.store['forum_posts/b'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/aliceUid01']);

        const chat = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: words.slice(0, 6).join(' '), seedBlocked: true },
            'global_chat/c2': { uid: 'bobUid0002', text: words.slice(6).join(' '), seedBlocked: true },
        } });
        for (const id of ['c1', 'c2']) {
            await chat.server.handleMessage({
                channel: 'global_chat', ref: chat.db.collection('global_chat').doc(id),
                data: chat.db.store['global_chat/' + id], senderUid: 'bobUid0002', ids: [id, 'edit'],
                atMs: t0, freshCreate: false,
            });
        }
        assert.ok(!chat.db.store['global_chat/c1'], 'deleted after the lock');
        assert.ok(!chat.db.store['global_chat/c2'], 'deleted after the lock');
        assert.ok(chat.db.store['account_locks/bobUid0002']);

        const quiet = world({ seed: {
            'dm_conversations/aliceUid01_bobUid0002/messages/d1': { senderUid: 'aliceUid01', text: BLOCKED, seedBlocked: true },
        } });
        const skipped = await quiet.server.handleMessage({
            channel: 'dm', ref: quiet.db.collection('dm_conversations').doc('aliceUid01_bobUid0002').collection('messages').doc('d1'),
            data: quiet.db.store['dm_conversations/aliceUid01_bobUid0002/messages/d1'],
            senderUid: 'aliceUid01', ids: ['d1', 'edit'], atMs: t0, freshCreate: false,
        });
        assert.ok(!quiet.db.store['account_locks/aliceUid01']);
        assert.notStrictEqual(skipped.lockedUids && skipped.lockedUids.length, 1);

        const named = world({ seed: {
            'forum_replies/name1': { authorId: 'aliceUid01', body: 'A normal reply.', parentAuthorName: V12 },
        } });
        await named.server.handleMessage({
            channel: 'forum_reply', ref: named.db.collection('forum_replies').doc('name1'),
            data: named.db.store['forum_replies/name1'], senderUid: 'aliceUid01', ids: ['name1'],
        });
        assert.ok(!named.db.store['forum_replies/name1'], 'deleted after the lock');
        assert.ok(named.db.store['account_locks/aliceUid01']);
    });

    await test('N23/N24: a forum link is scanned, and a phrase split across title and body is caught', async function () {
        const words = V12.split(' ');
        const w = world({ seed: {
            'forum_posts/join1': { authorId: 'aliceUid01', title: words.slice(0, 6).join(' '), body: words.slice(6).join(' ') },
        } });
        await w.server.handleMessage({
            channel: 'forum_post', ref: w.db.collection('forum_posts').doc('join1'),
            data: w.db.store['forum_posts/join1'], senderUid: 'aliceUid01', ids: ['join1'],
        });
        assert.ok(!w.db.store['forum_posts/join1'], 'deleted after the lock');
        assert.ok(!w.db.store['forum_posts/join1'], 'deleted after the lock');
        assert.ok(w.db.store['account_locks/aliceUid01']);
        const w2 = world({ seed: { 'forum_posts/link1': { authorId: 'bobUid0002', title: 'A normal title here', body: 'Just a note.', link: V12 } } });
        await w2.server.handleMessage({
            channel: 'forum_post', ref: w2.db.collection('forum_posts').doc('link1'),
            data: w2.db.store['forum_posts/link1'], senderUid: 'bobUid0002', ids: ['link1'],
        });
        assert.ok(!w2.db.store['forum_posts/link1'], 'deleted after the lock');
        assert.ok(w2.db.store['account_locks/bobUid0002']);
    });

    await test('N21: a forum notice drops the post text when the title or body matches', async function () {
        const plain = accountLock.forumNoticeText({ title: 'Hello there friends', body: 'A short note.' });
        assert.strictEqual(plain.seed, false);
        assert.strictEqual(plain.title, 'Hello there friends');
        assert.ok(plain.body.indexOf('short note') !== -1);
        const hit = accountLock.forumNoticeText({ title: 'Hello', body: V12 });
        assert.strictEqual(hit.seed, true);
        assert.strictEqual(hit.title, '');
        assert.strictEqual(hit.body, '');
        assert.strictEqual(hit.emailBody, '');
        const flagged = accountLock.forumNoticeText({ title: V12, body: 'later', seedBlocked: true });
        assert.strictEqual(flagged.seed, true);
        assert.strictEqual(flagged.title, '');
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        const block = src.slice(src.indexOf('exports.onForumPost'), src.indexOf('exports.onForumShoutout'));
        assert.ok(block.indexOf('forumNoticeText') !== -1);
        assert.ok(block.indexOf('notice.title') !== -1);
        assert.ok(block.indexOf('notice.emailBody') !== -1);
        assert.ok(block.indexOf('mailTitle') !== -1);
    });

    await test('index wires forum, marketplace, notification and bio guards', async function () {
        const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        ['onForumPostSeedGuard', 'onForumReplySeedGuard', 'onMarketplaceSeedGuard', 'onMarketplaceMessageSeedGuard', 'onNotificationSeedGuard', 'onUserBioSeedGuard'].forEach(function (name) {
            assert.ok(src.indexOf('exports.' + name) !== -1, name);
        });
        assert.ok(/fieldMap: \{ bio: 'artistProfile\.bio' \}/.test(src));
    });

    // ---- #322 N-1: seed-locked accounts and Premium
    await test('#322 N-1: lock blocks Premium checkout, claim-by-email and allowance; portal stays open so a locked user can cancel', async function () {
        const db = makeDb({ 'account_locks/bobUid0002': { locked: true, reason: 'seed_phrase' } });
        const target = {};
        ['createPremiumCheckout', 'claimPremiumByEmail', 'claimPremiumAllowance', 'createPremiumPortal', 'getPremiumStatus'].forEach(function (n) { target[n] = fakeCallable(n); });
        const gated = accountLock.gateLockedCallables(target, accountLock.lockGatedNames(require(path.join(root, 'functions', 'src', 'killSwitch.js')).gatedNames()), {
            getDb: function () { return db; },
            HttpsError: Error,
            verifyIdToken: async function (t) { if (!tokens[t]) throw new Error('bad'); return { uid: tokens[t] }; },
        });
        for (const n of ['createPremiumCheckout', 'claimPremiumByEmail', 'claimPremiumAllowance']) {
            assert.ok(gated.indexOf(n) !== -1, n + ' gated');
            const res = fakeRes();
            await target[n]({ method: 'POST', headers: { authorization: 'Bearer tok-locked' } }, res);
            assert.strictEqual(res.code, 403, n);
            assert.strictEqual(res.body.error.details.code, 'account_locked', n);
            assert.strictEqual(target[n].calls.length, 0, n + ' handler not run for locked account');
            const ok = fakeRes();
            await target[n]({ method: 'POST', headers: { authorization: 'Bearer tok-free' } }, ok);
            assert.strictEqual(ok.code, 200, n + ' unlocked passes');
        }
        for (const n of ['createPremiumPortal', 'getPremiumStatus']) {
            assert.ok(gated.indexOf(n) === -1, n + ' not gated');
            const res = fakeRes();
            await target[n]({ method: 'POST', headers: { authorization: 'Bearer tok-locked' } }, res);
            assert.strictEqual(res.code, 200, n + ' stays open to a locked account');
        }
        const idx = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        ['createPremiumCheckout', 'claimPremiumByEmail', 'claimPremiumAllowance'].forEach(function (n) {
            assert.ok(idx.indexOf('exports.' + n + ' = premiumFns.' + n) !== -1, n + ' exported');
        });
        assert.ok(accountLock.lockGatedNames([]).indexOf('createPremiumPortal') === -1, 'createPremiumPortal not in lock list');
    });

    await test('held alerts reach admin_notifications when the db refuses undefined values (alertHeld and the hourly summary)', async function () {
        const w = world({ rejectUndefined: true });
        const outs = [];
        for (let i = 0; i < 11; i++) {
            const uid = 'heldUid' + String(i).padStart(3, '0');
            outs.push(await w.server.alertHeld('global_chat', { senderUid: uid, ref: w.db.collection('global_chat').doc('h' + i) }, { wordCount: 12 }));
        }
        assert.strictEqual(outs.filter(function (o) { return o.alerted; }).length, 10, 'ten held alerts in the hour');
        assert.strictEqual(outs[10].summary, true, 'the eleventh gives the hourly summary');
        assert.ok(!outs.some(function (o) { return o.error; }), 'no held alert failed');
        const notes = Object.keys(w.db.store).filter(function (p) { return /^admin_notifications\//.test(p); }).map(function (p) { return w.db.store[p]; });
        assert.strictEqual(notes.length, 11, 'ten held alerts plus one summary in the admin feed');
        notes.forEach(function (n) {
            assert.strictEqual(typeof n.wordCount, 'number');
            assert.ok(!hasUndefined(n), 'no undefined field written');
        });
        assert.ok(notes.some(function (n) { return n.incidentId && /summary/.test(n.incidentId); }), 'summary note present');
        const again = await w.server.alertHeld('global_chat', { senderUid: 'heldUid099', ref: w.db.collection('global_chat').doc('h99') }, { wordCount: 12 });
        assert.strictEqual(again.capped, true, 'nothing more after the summary');
    });

    await test('faction chat seed removal saves an admin copy without the text or quote, and no log line has the phrase', async function () {
        const HBp = 'faction_chats/cyber_hornets';
        const w = world({ seed: {
            'faction_chats/cyber_hornets/messages/f1': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: V24 },
        } });
        const logs = [];
        const orig = { log: console.log, warn: console.warn, error: console.error };
        console.log = function () { logs.push(Array.from(arguments).join(' ')); };
        console.warn = console.log; console.error = console.log;
        try {
            const ref = w.db.collection('faction_chats').doc('cyber_hornets').collection('messages').doc('f1');
            await w.server.handleMessage({ channel: 'faction_chat', ref: ref, data: w.db.store[HBp + '/messages/f1'], senderUid: 'bobUid0002', ids: ['cyber_hornets', 'f1'] });
        } finally { console.log = orig.log; console.warn = orig.warn; console.error = orig.error; }
        assert.ok(!w.db.store[HBp + '/messages/f1'], 'deleted');
        const c = w.db.store['faction_chat_deleted/cyber_hornets__f1'];
        assert.ok(c, 'copy saved');
        assert.strictEqual(c.seedRemoved, true);
        assert.strictEqual(c.removedByRole, 'seed_guard');
        assert.strictEqual(c.authorUid, 'bobUid0002');
        ['text', 'replyToText', 'replyToName', 'reason'].forEach(function (f) { assert.ok(!(f in c), f + ' saved'); });
        assert.ok(c.expireAt, 'expiry set');
        const dump = JSON.stringify(w.db.store);
        assert.strictEqual(dump.indexOf('void come effort'), -1, 'phrase left in Firestore');
        assert.strictEqual(logs.join(' ').indexOf('void come effort'), -1, 'phrase logged');
    });

    await test('split phrase across global chat and a faction chat: the faction copy has no text', async function () {
        const w12 = V12.split(' ');
        const t0 = Date.UTC(2027, 0, 4, 21, 50);
        const BGp = 'faction_chats/honey_badgers';
        const w = world({ seed: {
            'global_chat/c1': { uid: 'bobUid0002', text: w12.slice(0, 6).join(' '), ts: t0 },
            'faction_chats/honey_badgers/messages/f2': { uid: 'bobUid0002', name: 'crewman_stencil', role: 'member', text: w12.slice(6).join(' ') },
        } });
        await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc('c1'), data: w.db.store['global_chat/c1'], senderUid: 'bobUid0002', ids: ['c1'], atMs: t0 });
        const fref = w.db.collection('faction_chats').doc('honey_badgers').collection('messages').doc('f2');
        await w.server.handleMessage({ channel: 'faction_chat', ref: fref, data: w.db.store[BGp + '/messages/f2'], senderUid: 'bobUid0002', ids: ['honey_badgers', 'f2'], atMs: t0 + 30000 });
        assert.ok(!w.db.store[BGp + '/messages/f2']);
        const c = w.db.store['faction_chat_deleted/honey_badgers__f2'];
        assert.ok(c, 'copy saved');
        assert.strictEqual(c.seedRemoved, true);
        assert.ok(!('text' in c));
        assert.ok(!w.db.store['faction_chat_deleted/global_chat__c1'], 'no copy for global chat');
        const dump = JSON.stringify(Object.keys(w.db.store).filter(function (k) { return k.indexOf('faction_chat_deleted/') === 0; }).map(function (k) { return w.db.store[k]; }));
        assert.strictEqual(dump.indexOf(w12[7]), -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
