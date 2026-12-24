#!/usr/bin/env node
'use strict';
// Account deletion and guilds (#515). deleteAccount.purgeAccount removes a
// deleted player's guild seat (with the Leader handoff), guild chat messages,
// invites, requests, leftover roster rows and guild rate windows, and is safe
// to repeat or to race with the users/{uid} removal trigger.
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const del = require(path.join(root, 'functions', 'src', 'deleteAccount'));
const guildsLib = require(path.join(root, 'functions', 'src', 'guilds'));

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; }
    catch (e) { console.log('\u274C ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++; }
}

const admin = { firestore: { FieldValue: { serverTimestamp: function () { return { ts: 1 }; } }, Timestamp: { fromMillis: function (ms) { return { ms: ms }; } } } };
const AFTER = guildsLib.LAUNCH_MS + 1000;
const SYMBOL = guildsLib.SYMBOLS[0];

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

// In-memory Firestore: transactions with optimistic conflict retries (like
// test-guilds.js), plus the reads, batches and deletes purgeAccount uses.
function memDb(initial) {
    const store = {};
    const versions = {};
    let autoId = 0;
    Object.keys(initial || {}).forEach(function (k) { store[k] = clone(initial[k]); versions[k] = 1; });
    let chain = Promise.resolve();
    function lock(fn) {
        const prev = chain;
        let release;
        chain = new Promise(function (r) { release = r; });
        return prev.then(fn).then(function (v) { release(); return v; }, function (e) { release(); throw e; });
    }
    function fieldVal(row, f, id) { return f === '__name__' ? id : row[f]; }
    function match(row, id, f) {
        const v = fieldVal(row, f[0], id);
        if (f[1] === '==') return v === f[2];
        if (f[1] === 'in') return Array.isArray(f[2]) && f[2].indexOf(v) !== -1;
        if (f[1] === 'array-contains') return Array.isArray(v) && v.indexOf(f[2]) !== -1;
        if (f[1] === '>=') return v >= f[2];
        if (f[1] === '<') return v < f[2];
        throw new Error('bad op ' + f[1]);
    }
    function docRef(p) {
        const ref = {
            path: p, id: p.split('/').pop(),
            collection: function (n) { return collection(p + '/' + n); },
            get: async function () {
                const d = store[p];
                return { exists: d !== undefined, id: ref.id, ref: ref, data: function () { return clone(d); } };
            },
            delete: async function () { delete store[p]; versions[p] = (versions[p] || 0) + 1; },
            set: async function (data, opts) { store[p] = opts && opts.merge ? Object.assign({}, store[p] || {}, clone(data)) : clone(data); },
            listCollections: async function () {
                const names = new Set();
                Object.keys(store).forEach(function (k) {
                    if (k.indexOf(p + '/') !== 0) return;
                    const rest = k.slice(p.length + 1).split('/');
                    if (rest.length >= 2) names.add(rest[0]);
                });
                return Array.from(names).map(function (n) { return collection(p + '/' + n); });
            },
        };
        return ref;
    }
    function query(mode, filters, lim, cursor) {
        const q = {
            _query: true, mode: mode,
            where: function (f, op, v) { return query(mode, filters.concat([[f, op, v]]), lim, cursor); },
            orderBy: function () { return query(mode, filters, lim, cursor); },
            limit: function (n) { return query(mode, filters, n, cursor); },
            startAfter: function (doc) { return query(mode, filters, lim, doc && doc.ref ? doc.ref.path : doc); },
            get: async function () { return runQuery(store, q); },
        };
        q._filters = filters; q._lim = lim; q._cursor = cursor;
        return q;
    }
    function collection(collPath) {
        const q = query({ kind: 'collection', path: collPath }, [], 0, null);
        q.id = collPath.split('/').pop();
        q.path = collPath;
        q.doc = function (id) { return docRef(collPath + '/' + (id || ('auto' + (++autoId)))); };
        return q;
    }
    function runQuery(snapStore, q) {
        const mode = q.mode;
        let hits = Object.keys(snapStore).filter(function (p) {
            const parts = p.split('/');
            if (parts.length % 2 !== 0) return false;
            if (mode.kind === 'collection') {
                if (p.indexOf(mode.path + '/') !== 0 || p.slice(mode.path.length + 1).indexOf('/') !== -1) return false;
            } else if (parts[parts.length - 2] !== mode.name) return false;
            const id = parts[parts.length - 1];
            return q._filters.every(function (f) { return match(snapStore[p], id, f); });
        }).sort();
        if (q._cursor) hits = hits.filter(function (p) { return p > q._cursor; });
        if (q._lim) hits = hits.slice(0, q._lim);
        const docs = hits.map(function (p) {
            return { id: p.split('/').pop(), exists: true, ref: docRef(p), data: function () { return clone(snapStore[p]); } };
        });
        return { empty: !docs.length, size: docs.length, docs: docs, forEach: function (fn) { docs.forEach(fn); } };
    }
    function collectionGroup(name) { return query({ kind: 'group', name: name }, [], 0, null); }
    async function runTransaction(fn) {
        for (let attempt = 0; attempt < 12; attempt++) {
            const snapStore = {};
            const snapVer = {};
            Object.keys(store).forEach(function (k) { snapStore[k] = clone(store[k]); });
            Object.keys(versions).forEach(function (k) { snapVer[k] = versions[k] || 0; });
            const reads = [];
            const writes = [];
            let wrote = false;
            const t = {
                get: async function (target) {
                    await new Promise(function (r) { setImmediate(r); });
                    if (wrote) throw new Error('read after write in transaction');
                    if (target && target._query) {
                        const res = runQuery(snapStore, target);
                        res.docs.forEach(function (d) { reads.push(d.ref.path); });
                        return res;
                    }
                    reads.push(target.path);
                    const d = snapStore[target.path];
                    return { exists: d !== undefined, id: target.id, ref: target, data: function () { return clone(d); } };
                },
                set: function (ref, data, opts) { wrote = true; writes.push({ op: 'set', path: ref.path, data: data, merge: !!(opts && opts.merge) }); },
                update: function (ref, data) { wrote = true; writes.push({ op: 'update', path: ref.path, data: data }); },
                create: function (ref, data) { wrote = true; writes.push({ op: 'create', path: ref.path, data: data }); },
                delete: function (ref) { wrote = true; writes.push({ op: 'delete', path: ref.path }); },
            };
            await fn(t);
            let conflict = false;
            await lock(async function () {
                reads.forEach(function (p) { if ((versions[p] || 0) !== (snapVer[p] || 0)) conflict = true; });
                if (conflict) return;
                writes.forEach(function (w) {
                    if (w.op === 'update' && store[w.path] === undefined) { const e = new Error('No document to update: ' + w.path); e.code = 'not-found'; throw e; }
                });
                writes.forEach(function (w) {
                    const clean = clone(w.data);
                    if (w.op === 'delete') delete store[w.path];
                    else if (w.op === 'update') store[w.path] = Object.assign({}, store[w.path], clean);
                    else if (w.op === 'create' || !w.merge) store[w.path] = clean;
                    else store[w.path] = Object.assign({}, store[w.path] || {}, clean);
                    versions[w.path] = (versions[w.path] || 0) + 1;
                });
            });
            if (conflict) continue;
            return;
        }
        const e = new Error('transaction aborted'); e.code = 'aborted'; throw e;
    }
    function batch() {
        const ops = [];
        return {
            delete: function (ref) { ops.push({ op: 'delete', path: ref.path }); },
            update: function (ref, data) { ops.push({ op: 'update', path: ref.path, data: data }); },
            set: function (ref, data) { ops.push({ op: 'set', path: ref.path, data: data }); },
            commit: async function () {
                if (ops.length > del.BATCH_LIMIT) throw new Error('batch too big ' + ops.length);
                db.commits.push(ops.length);
                ops.forEach(function (w) {
                    if (w.op === 'delete') { delete store[w.path]; return; }
                    if (w.op === 'update') {
                        if (store[w.path] === undefined) throw new Error('update missing ' + w.path);
                        store[w.path] = Object.assign({}, store[w.path], clone(w.data));
                        return;
                    }
                    store[w.path] = clone(w.data);
                });
                ops.length = 0;
            },
        };
    }
    const db = { store: store, commits: [], collection: collection, collectionGroup: collectionGroup, runTransaction: runTransaction, batch: batch,
        getAll: async function () { const out = []; for (let i = 0; i < arguments.length; i++) out.push(await arguments[i].get()); return out; } };
    return db;
}

function ctx(uid) { return { auth: { uid: uid, token: { firebase: { sign_in_provider: 'google.com' } } } }; }
function user(name, faction) { return { username: name, username_lower: name.toLowerCase(), faction: faction }; }
function okAuth() { return { revokeRefreshTokens: async function () {}, deleteUser: async function () {}, getUser: async function () { return null; } }; }

function world(users) {
    const init = {};
    Object.keys(users).forEach(function (uid) { init['users/' + uid] = users[uid]; });
    const db = memDb(init);
    let clock = AFTER;
    const h = guildsLib.createGuildHandlers({ db: db, admin: admin, nowMs: function () { return clock; }, projectId: 'bitcoin-education-archive' });
    return {
        db: db, store: db.store, h: h,
        tick: function (ms) { clock += ms; },
        call: function (uid, data) { return h.guildAction(data, ctx(uid)); },
        purge: function (uid) { return del.purgeAccount({ db: db, bucket: null, authApi: okAuth(), uid: uid, documentIdField: '__name__' }); },
        trigger: function (uid) { return h.exitForFactionChange(uid, ''); },
    };
}
async function makeGuild(w, leader, name) {
    const out = await w.call(leader, { action: 'create', name: name, symbol: SYMBOL, description: 'Stack and learn.' });
    return out.guildId;
}
async function addMember(w, gid, staff, uid) {
    await w.call(uid, { action: 'request', guildId: gid });
    w.tick(1000);
    await w.call(staff, { action: 'respondRequest', guildId: gid, uid: uid, approve: true });
}
function keys(w, prefix) { return Object.keys(w.store).filter(function (k) { return k.indexOf(prefix) === 0; }); }
function msgsOf(w, gid, uid) { return keys(w, 'guilds/' + gid + '/messages/').filter(function (k) { return w.store[k].uid === uid; }); }
function leaders(w, gid) { return keys(w, 'guilds/' + gid + '/members/').filter(function (k) { return w.store[k].role === 'leader'; }); }
function rosterOk(w, gid) {
    const g = w.store['guilds/' + gid];
    if (!g || g.status !== 'active') return true;
    const members = keys(w, 'guilds/' + gid + '/members/');
    return leaders(w, gid).length === 1 && g.memberCount === members.length;
}
function users() {
    const u = {};
    ['L', 'A', 'B', 'C', 'D'].forEach(function (k) { u[k] = user(k + 'name', 'cyber_hornets'); });
    return u;
}

(async function () {
    await test('member deleted: messages, requests, rate windows gone; others untouched', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        const other = await makeGuild(w, 'C', 'Second Hive');
        for (let i = 0; i < 3; i++) await w.call('A', { action: 'send', guildId: gid, text: 'hello from A ' + i });
        for (let i = 0; i < 2; i++) await w.call('B', { action: 'send', guildId: gid, text: 'hello from B ' + i });
        await w.call('C', { action: 'send', guildId: other, text: 'C here' });
        await w.call('A', { action: 'leave', guildId: gid });
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'invite', guildId: gid, username: 'Dname' });
        await w.call('A', { action: 'leave', guildId: gid });
        await w.call('A', { action: 'request', guildId: other });
        const bBefore = JSON.stringify(msgsOf(w, gid, 'B').map(function (k) { return w.store[k]; }));
        assert.ok(keys(w, 'guild_requests/').some(function (k) { return w.store[k].uid === 'A'; }), 'A has a request');
        assert.ok(keys(w, 'rate_limits/guild_').some(function (k) { return k.endsWith('_A'); }), 'A has rate rows');
        await w.purge('A');
        assert.strictEqual(msgsOf(w, gid, 'A').length, 0, 'A messages remain');
        assert.strictEqual(JSON.stringify(msgsOf(w, gid, 'B').map(function (k) { return w.store[k]; })), bBefore, 'B messages changed');
        assert.strictEqual(msgsOf(w, other, 'C').length, 1, 'C message removed');
        assert.ok(!w.store['guild_members/A'], 'seat remains');
        assert.strictEqual(keys(w, 'guild_requests/').filter(function (k) { return w.store[k].uid === 'A'; }).length, 0, 'request remains');
        assert.strictEqual(keys(w, 'rate_limits/guild_').filter(function (k) { return k.endsWith('_A'); }).length, 0, 'rate rows remain');
        assert.ok(rosterOk(w, gid) && rosterOk(w, other), 'roster/leader invariant');
        const inv = keys(w, 'guild_invites/');
        assert.strictEqual(inv.length, 1);
        assert.strictEqual(w.store[inv[0]].invitedByName, 'Lname');
        assert.strictEqual(keys(w, 'guild_names/').length, 2, 'name reservations kept');
    });

    await test('current member deleted: seat and roster row gone, memberCount drops by one', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await w.purge('A');
        assert.ok(!w.store['guild_members/A'], 'seat remains');
        assert.ok(!w.store['guilds/' + gid + '/members/A'], 'roster row remains');
        assert.strictEqual(w.store['guilds/' + gid].memberCount, 2);
        assert.ok(rosterOk(w, gid));
    });

    await test('invitee deleted: their invites are removed', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await w.call('L', { action: 'invite', guildId: gid, username: 'Dname' });
        assert.strictEqual(keys(w, 'guild_invites/').length, 1);
        await w.purge('D');
        assert.strictEqual(keys(w, 'guild_invites/').length, 0);
    });

    await test('inviter deleted: invites they sent are removed, sender records too', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        assert.strictEqual(w.store['guild_invite_senders/' + gid + '__D'].invitedByUid, 'A');
        assert.ok(!('invitedByUid' in w.store['guild_invites/' + gid + '__D']), 'sender uid on the invite doc');
        await w.purge('A');
        assert.strictEqual(keys(w, 'guild_invites/').length, 0, 'sent invite remains');
        assert.strictEqual(keys(w, 'guild_invite_senders/').length, 0, 'sender record remains');
    });

    await test('inviter renamed after sending: sent invite still removed', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        w.store['users/A'].username = 'Anew';
        w.store['users/A'].username_lower = 'anew';
        await w.purge('A');
        assert.strictEqual(keys(w, 'guild_invites/').length, 0, 'sent invite remains after rename');
        assert.strictEqual(keys(w, 'guild_invite_senders/').length, 0);
    });

    await test('another player who now has the sender old name keeps their sent invites', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('L', { action: 'promote', guildId: gid, uid: 'B' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        // A renames away, then B takes A's old name and invites C.
        w.store['users/A'].username = 'Anew';
        w.store['users/A'].username_lower = 'anew';
        w.store['users/B'].username = 'Aname';
        w.store['users/B'].username_lower = 'aname';
        await w.call('B', { action: 'invite', guildId: gid, username: 'Cname' });
        assert.strictEqual(w.store['guild_invites/' + gid + '__C'].invitedByName, 'Aname');
        const cBefore = JSON.stringify(w.store['guild_invites/' + gid + '__C']);
        await w.purge('A');
        assert.ok(!w.store['guild_invites/' + gid + '__D'], 'A sent invite remains');
        assert.strictEqual(JSON.stringify(w.store['guild_invites/' + gid + '__C']), cBefore, 'B invite changed');
        assert.strictEqual(w.store['guild_invite_senders/' + gid + '__C'].invitedByUid, 'B');
    });

    await test('invites from others in the same guild stay when the sender is deleted', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        await w.call('L', { action: 'invite', guildId: gid, username: 'Cname' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Bname' });
        await w.purge('A');
        assert.ok(!w.store['guild_invites/' + gid + '__D'] && !w.store['guild_invites/' + gid + '__B'], 'A sent invites remain');
        assert.ok(w.store['guild_invites/' + gid + '__C'], 'L invite removed');
        assert.deepStrictEqual(keys(w, 'guild_invite_senders/'), ['guild_invite_senders/' + gid + '__C']);
    });

    await test('sender deleted twice: second run changes nothing', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        await w.call('L', { action: 'invite', guildId: gid, username: 'Cname' });
        await w.purge('A');
        const snap = JSON.stringify(w.store);
        await w.purge('A');
        assert.strictEqual(JSON.stringify(w.store), snap, 'second run changed data');
        assert.ok(w.store['guild_invites/' + gid + '__C']);
    });

    await test('sender records are cleared when invites end another way', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await w.call('L', { action: 'invite', guildId: gid, username: 'Dname' });
        await w.call('L', { action: 'invite', guildId: gid, username: 'Cname' });
        await w.call('L', { action: 'invite', guildId: gid, username: 'Bname' });
        await w.call('L', { action: 'cancelInvite', guildId: gid, uid: 'D' });
        await w.call('C', { action: 'respondInvite', guildId: gid, accept: false });
        await w.call('B', { action: 'respondInvite', guildId: gid, accept: true });
        await w.call('L', { action: 'invite', guildId: gid, username: 'Aname' });
        assert.deepStrictEqual(keys(w, 'guild_invite_senders/'), ['guild_invite_senders/' + gid + '__A']);
        await w.purge('A');
        assert.strictEqual(keys(w, 'guild_invites/').length, 0, 'invite to deleted invitee remains');
        assert.strictEqual(keys(w, 'guild_invite_senders/').length, 0, 'sender record of invite to deleted invitee remains');
    });

    await test('sender uid comes from the login, a uid in the request is ignored', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname', invitedByUid: 'B', uid: 'B', senderUid: 'B' });
        assert.strictEqual(w.store['guild_invite_senders/' + gid + '__D'].invitedByUid, 'A');
        await w.purge('B');
        assert.ok(w.store['guild_invites/' + gid + '__D'], 'invite removed by a uid that did not send it');
        await w.purge('A');
        assert.ok(!w.store['guild_invites/' + gid + '__D'], 'invite sent by A remains');
    });

    await test('fallback: invite with no sender record gets invitedByName [deleted]', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('A', { action: 'invite', guildId: gid, username: 'Dname' });
        delete w.store['guild_invite_senders/' + gid + '__D'];
        await w.purge('A');
        assert.ok(w.store['guild_invites/' + gid + '__D'], 'legacy invite removed');
        assert.strictEqual(w.store['guild_invites/' + gid + '__D'].invitedByName, '[deleted]');
        assert.strictEqual(w.store['guild_invites/' + gid + '__D'].inviteeName, 'Dname');
        const snap = JSON.stringify(w.store);
        await w.purge('A');
        assert.strictEqual(JSON.stringify(w.store), snap, 'second run changed data');
    });

    await test('fallback does not touch an invite that has another sender uid, even with the old name', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'B');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'B' });
        await w.call('B', { action: 'invite', guildId: gid, username: 'Cname' });
        // B's invite carries the name Aname, but its sender record says B.
        w.store['guild_invites/' + gid + '__C'].invitedByName = 'Aname';
        await w.call('L', { action: 'invite', guildId: gid, username: 'Dname' });
        delete w.store['guild_invite_senders/' + gid + '__D'];
        w.store['guild_invites/' + gid + '__D'].invitedByName = 'Aname';
        await w.purge('A');
        assert.strictEqual(w.store['guild_invites/' + gid + '__C'].invitedByName, 'Aname', 'invite with a sender uid relabelled by name');
        assert.strictEqual(w.store['guild_invites/' + gid + '__D'].invitedByName, '[deleted]', 'legacy invite not relabelled');
    });

    await test('leader deleted with Officers: earliest Officer becomes Leader, guild stays open', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await addMember(w, gid, 'L', 'C');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'B' });
        w.tick(5000);
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('L', { action: 'send', guildId: gid, text: 'leader here' });
        await w.purge('L');
        const g = w.store['guilds/' + gid];
        assert.strictEqual(g.status, 'active');
        assert.strictEqual(w.store['guilds/' + gid + '/members/B'].role, 'leader', 'earliest Officer leads');
        assert.strictEqual(g.leaderName, 'Bname');
        assert.strictEqual(g.memberCount, 3);
        assert.strictEqual(g.officerCount, 1);
        assert.ok(rosterOk(w, gid));
        assert.ok(keys(w, 'guild_names/').length === 1, 'reservation kept while guild exists');
    });

    await test('leader deleted with no Officers but other members: guild closes like the faction-change exit', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.purge('L');
        const g = w.store['guilds/' + gid];
        assert.strictEqual(g.status, 'closed');
        assert.strictEqual(keys(w, 'guilds/' + gid + '/members/').length, 0);
        assert.ok(!w.store['guild_members/A']);
        assert.strictEqual(keys(w, 'guild_names/').length, 0, 'closed guild frees its name');
        assert.notStrictEqual(g.leaderName, 'Lname', 'closed guild card still shows the deleted leader name');
    });

    await test('last member (Leader alone) deleted: guild closes', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Solo Hive');
        await w.purge('L');
        assert.strictEqual(w.store['guilds/' + gid].status, 'closed');
        assert.ok(!w.store['guild_members/L']);
        assert.strictEqual(keys(w, 'guild_names/').length, 0);
    });

    await test('repeat run: second deletion changes nothing and does not decrement twice', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await w.call('A', { action: 'send', guildId: gid, text: 'one' });
        await w.purge('A');
        const snap = JSON.stringify(w.store);
        await w.purge('A');
        assert.strictEqual(w.store['guilds/' + gid].memberCount, 2);
        assert.strictEqual(JSON.stringify(w.store), snap, 'second run changed data');
    });

    await test('trigger first, then deletion: member count drops once, messages still removed', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await w.call('A', { action: 'send', guildId: gid, text: 'one' });
        delete w.store['users/A'];
        await w.trigger('A');
        assert.strictEqual(w.store['guilds/' + gid].memberCount, 2);
        w.store['users/A'] = user('Aname', 'cyber_hornets');
        await w.purge('A');
        assert.strictEqual(w.store['guilds/' + gid].memberCount, 2, 'double decrement');
        assert.strictEqual(msgsOf(w, gid, 'A').length, 0);
        assert.ok(rosterOk(w, gid));
    });

    await test('deletion and trigger at the same time, leader with Officers: one Leader, counts right', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await addMember(w, gid, 'L', 'B');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        await w.call('L', { action: 'send', guildId: gid, text: 'lead' });
        await Promise.all([w.purge('L'), w.trigger('L')]);
        await w.trigger('L');
        const g = w.store['guilds/' + gid];
        assert.strictEqual(g.status, 'active');
        assert.strictEqual((w.store['guilds/' + gid + '/members/A'] || {}).role, 'leader');
        assert.strictEqual(g.memberCount, 2);
        assert.ok(rosterOk(w, gid));
        assert.strictEqual(msgsOf(w, gid, 'L').length, 0);
    });

    await test('deletion first, then trigger: no change on the trigger', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.purge('A');
        const snap = JSON.stringify(w.store);
        await w.trigger('A');
        assert.strictEqual(JSON.stringify(w.store), snap);
    });

    await test('repair: seat already gone but guild left without its Leader gets a handoff', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('L', { action: 'promote', guildId: gid, uid: 'A' });
        delete w.store['guild_members/L'];
        await w.purge('L');
        assert.strictEqual((w.store['guilds/' + gid + '/members/A'] || {}).role, 'leader');
        assert.ok(!w.store['guilds/' + gid + '/members/L']);
        const ms = keys(w, 'guilds/' + gid + '/members/').map(function (k) { return k + '=' + w.store[k].role; });
        assert.ok(rosterOk(w, gid), JSON.stringify({ g: w.store['guilds/' + gid], ms: ms, seats: keys(w, 'guild_members/') }));
    });

    await test('deleting a player who took a renamed Leader old name does not blank that other guild Leader name', async function () {
        const u = users();
        u.L = user('OldName', 'cyber_hornets');
        const w = world(u);
        const g2 = await makeGuild(w, 'C', 'Other Hive');
        await addMember(w, g2, 'C', 'B');
        // C renamed later; the card keeps the old display name snapshot.
        w.store['guilds/' + g2].leaderName = 'OldName';
        w.store['users/C'].username = 'Cnew';
        const before = JSON.stringify(w.store['guilds/' + g2]);
        await w.purge('L');
        assert.strictEqual(JSON.stringify(w.store['guilds/' + g2]), before, 'unrelated guild card changed');
    });

    await test('deleting a player never repairs or closes a guild they did not lead, even if its Leader roster row is missing', async function () {
        const u = users();
        u.L = user('Same', 'cyber_hornets');
        const w = world(u);
        const g2 = await makeGuild(w, 'C', 'Other Hive');
        await addMember(w, g2, 'C', 'B');
        w.store['guilds/' + g2].leaderName = 'Same';
        delete w.store['guilds/' + g2 + '/members/C'];
        const before = JSON.stringify(w.store['guilds/' + g2]);
        await w.purge('L');
        assert.strictEqual(w.store['guilds/' + g2].status, 'active', 'unrelated guild closed');
        assert.strictEqual(JSON.stringify(w.store['guilds/' + g2]), before, 'unrelated guild changed');
        assert.ok(w.store['guild_members/B'], 'member seat removed');
    });

    await test('leader deleted after handing off nothing: own guild card name is relabelled', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.purge('L');
        assert.notStrictEqual(w.store['guilds/' + gid].leaderName, 'Lname');
    });

    await test('more messages than one batch (450) are all removed', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        for (let i = 0; i < 450; i++) {
            w.store['guilds/' + gid + '/messages/a' + String(i).padStart(4, '0')] = { uid: 'A', name: 'Aname', role: 'member', text: 'm' + i, atMs: i };
        }
        for (let i = 0; i < 5; i++) w.store['guilds/' + gid + '/messages/b' + i] = { uid: 'B', name: 'Bname', role: 'member', text: 'b' + i, atMs: i };
        await w.purge('A');
        assert.strictEqual(msgsOf(w, gid, 'A').length, 0);
        assert.strictEqual(msgsOf(w, gid, 'B').length, 5);
        assert.ok(w.db.commits.some(function (n) { return n === del.BATCH_LIMIT; }), 'expected a full batch commit');
    });

    await test('other "messages" collections are untouched', async function () {
        const w = world(users());
        const gid = await makeGuild(w, 'L', 'Hive Mind');
        await addMember(w, gid, 'L', 'A');
        await w.call('A', { action: 'send', guildId: gid, text: 'before leaving' });
        await w.call('A', { action: 'leave', guildId: gid });
        w.store['dm_conversations/x/messages/m1'] = { uid: 'A', text: 'dm' };
        await w.purge('A');
        assert.strictEqual(msgsOf(w, gid, 'A').length, 0, 'message left in a guild they left');
        assert.ok(w.store['dm_conversations/x/messages/m1'], 'dm message deleted');
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
