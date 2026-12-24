#!/usr/bin/env node
'use strict';
// Account deletion and faction chats (#516). deleteAccount.purgeAccount removes
// a deleted player's faction chat messages, their reactions and reply quotes on
// other players' messages, pins of their messages, their Leader or Officer
// entry and their rate windows, and leaves other players' messages in place.
// Also checks the staging-only preview flag write.
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const del = require(path.join(root, 'functions', 'src', 'deleteAccount'));
const fc = require(path.join(root, 'functions', 'src', 'factionChats'));

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; }
    catch (e) { console.log('\u274C ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++; }
}

const admin = { firestore: { FieldValue: { serverTimestamp: function () { return { ts: 1 }; } }, Timestamp: { fromMillis: function (ms) { return { ms: ms }; } } } };
const HB = 'cyber_hornets';
const BG = 'honey_badgers';
const AFTER = fc.LAUNCH_MS + 1000;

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


function ctx(uid, extra) { return { auth: { uid: uid, token: Object.assign({ firebase: { sign_in_provider: 'google.com' } }, extra || {}) } }; }
function adminCtx() { return ctx('adminUid01', { admin: true }); }
function user(name, faction) { return { username: name, username_lower: name.toLowerCase(), faction: faction }; }
function okAuth() { return { revokeRefreshTokens: async function () {}, deleteUser: async function () {}, getUser: async function () { return null; } }; }
const PEOPLE = {
    leadHornet: user('LeadHornet', HB), off1Hornet: user('OffOne', HB), off2Hornet: user('OffTwo', HB),
    memHornet1: user('MemberHornet', HB), memHornet2: user('MemberTwo', HB), leadBadger: user('LeadBadger', BG),
    memBadger1: user('MemberBadger', BG), adminUid01: user('AdminOne', ''),
};
function world(opts) {
    const o = opts || {};
    const init = {};
    // Officer and Leader picks need level 10+ (server points) and a verified email.
    Object.keys(PEOPLE).forEach(function (uid) { init['users/' + uid] = Object.assign({ points: 6102 }, PEOPLE[uid]); });
    const db = memDb(init);
    const h = fc.createFactionChatHandlers({
        db: db, admin: admin, nowMs: function () { return AFTER; },
        projectId: o.projectId === undefined ? 'bitcoin-education-archive' : o.projectId,
        getAuthUser: async function (uid) { return { uid: uid, providerData: [{ providerId: 'google.com' }], emailVerified: true }; },
    });
    return {
        db: db, store: db.store, h: h,
        act: function (c, data) { return h.factionChatAction(data, c); },
        purge: function (uid) { return del.purgeAccount({ db: db, bucket: null, authApi: okAuth(), uid: uid, documentIdField: '__name__' }); },
    };
}
function keys(w, prefix) { return Object.keys(w.store).filter(function (k) { return k.indexOf(prefix) === 0; }); }
function msg(w, f, id) { return w.store['faction_chats/' + f + '/messages/' + id]; }
async function post(w, uid, f, text, replyTo, c) {
    const d = { action: 'send', faction: f, text: text };
    if (replyTo) d.replyTo = replyTo;
    return (await w.act(c || ctx(uid), d)).id;
}
async function withLeadership(w) {
    await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
    await w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['off1Hornet', 'off2Hornet'] });
}

(async function () {
    await test('deleted player messages removed; other players messages, reactions and quotes of others untouched', async function () {
        const w = world();
        const a1 = await post(w, 'memHornet1', HB, 'from one');
        const a2 = await post(w, 'memHornet1', HB, 'from one again');
        const b1 = await post(w, 'memHornet2', HB, 'from two');
        const b2 = await post(w, 'memHornet2', HB, 'reply to two', b1);
        const bad = await post(w, 'memBadger1', BG, 'badger');
        await w.act(ctx('memHornet2'), { action: 'react', faction: HB, msgId: b1, emoji: '\u26A1' });
        const b2Before = JSON.stringify(msg(w, HB, b2));
        const b1Before = JSON.stringify(msg(w, HB, b1));
        await w.purge('memHornet1');
        assert.ok(!msg(w, HB, a1) && !msg(w, HB, a2), 'own messages remain');
        assert.strictEqual(JSON.stringify(msg(w, HB, b2)), b2Before, 'reply between others changed');
        assert.strictEqual(JSON.stringify(msg(w, HB, b1)), b1Before, 'other message changed');
        assert.ok(msg(w, BG, bad), 'other faction message removed');
        assert.ok(!w.store['users/memHornet1'], 'profile removed by purge');
    });

    await test('reactions, reply quotes and pins of the deleted player are removed from other players data', async function () {
        const w = world();
        await withLeadership(w);
        const a1 = await post(w, 'memHornet1', HB, 'quoted text');
        const b1 = await post(w, 'memHornet2', HB, 'plain');
        const b2 = await post(w, 'memHornet2', HB, 'reply to one', a1);
        await w.act(ctx('memHornet1'), { action: 'react', faction: HB, msgId: b1, emoji: '\u26A1' });
        await w.act(ctx('memHornet2'), { action: 'react', faction: HB, msgId: b1, emoji: '\u26A1' });
        await w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: a1 });
        assert.strictEqual(w.store['faction_chats/' + HB].pin.msgId, a1);
        assert.strictEqual(msg(w, HB, b2).replyToName, 'MemberHornet');
        await w.purge('memHornet1');
        assert.ok(!msg(w, HB, a1));
        assert.strictEqual(msg(w, HB, b2).replyToName, '[deleted]');
        assert.strictEqual(msg(w, HB, b2).replyToText, '[deleted]');
        assert.strictEqual(msg(w, HB, b2).text, 'reply to one', 'reply text kept');
        assert.deepStrictEqual(msg(w, HB, b1).reactions['\u26A1'], ['memHornet2']);
        assert.ok(!w.store['faction_chats/' + HB].pin, 'pin of deleted message remains');
    });

    await test('pin of another player message stays', async function () {
        const w = world();
        await withLeadership(w);
        const b1 = await post(w, 'memHornet2', HB, 'pinned');
        await post(w, 'memHornet1', HB, 'gone');
        await w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: b1 });
        await w.purge('memHornet1');
        assert.strictEqual(w.store['faction_chats/' + HB].pin.msgId, b1);
    });

    await test('Leader and Officer entries removed from faction_leadership, others kept', async function () {
        const w = world();
        await withLeadership(w);
        await w.act(adminCtx(), { action: 'setLeader', faction: BG, uid: 'leadBadger' });
        await w.purge('off1Hornet');
        let lead = w.store['faction_leadership/' + HB + '__2027-01'];
        assert.strictEqual(lead.leaderUid, 'leadHornet');
        assert.deepStrictEqual(lead.officerUids, ['off2Hornet']);
        assert.deepStrictEqual(lead.officers.map(function (o) { return o.uid; }), ['off2Hornet']);
        await w.purge('leadHornet');
        lead = w.store['faction_leadership/' + HB + '__2027-01'];
        assert.strictEqual(lead.leaderUid, '');
        assert.strictEqual(lead.leaderName, '[deleted]');
        assert.strictEqual(w.store['faction_leadership/' + BG + '__2027-01'].leaderUid, 'leadBadger');
    });

    await test('fchat rate windows of the deleted player removed, others kept', async function () {
        const w = world();
        await post(w, 'memHornet1', HB, 'a');
        await post(w, 'memHornet2', HB, 'b');
        await w.act(ctx('memHornet1'), { action: 'react', faction: HB, msgId: keys(w, 'faction_chats/' + HB + '/messages/')[0].split('/').pop(), emoji: '\u26A1' });
        assert.ok(keys(w, 'rate_limits/fchat_').some(function (k) { return k.endsWith('_memHornet1'); }));
        await w.purge('memHornet1');
        assert.strictEqual(keys(w, 'rate_limits/fchat_').filter(function (k) { return k.endsWith('_memHornet1'); }).length, 0);
        assert.ok(keys(w, 'rate_limits/fchat_').some(function (k) { return k.endsWith('_memHornet2'); }));
    });

    await test('repeat run changes nothing', async function () {
        const w = world();
        await withLeadership(w);
        const a1 = await post(w, 'off1Hornet', HB, 'one');
        await post(w, 'memHornet2', HB, 'reply', a1);
        await w.purge('off1Hornet');
        const snap = JSON.stringify(w.store);
        await w.purge('off1Hornet');
        assert.strictEqual(JSON.stringify(w.store), snap);
    });

    await test('retry after messages were already deleted still clears quotes and pins by name', async function () {
        const w = world();
        await withLeadership(w);
        const a1 = await post(w, 'memHornet1', HB, 'quoted');
        const b2 = await post(w, 'memHornet2', HB, 'reply', a1);
        await w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: a1 });
        delete w.store['faction_chats/' + HB + '/messages/' + a1];
        await w.purge('memHornet1');
        assert.strictEqual(msg(w, HB, b2).replyToText, '[deleted]');
        assert.ok(!w.store['faction_chats/' + HB].pin, 'orphan pin remains');
    });

    await test('more messages than one batch (450) are all removed; other messages collection untouched', async function () {
        const w = world();
        for (let i = 0; i < 450; i++) w.store['faction_chats/' + HB + '/messages/a' + String(i).padStart(4, '0')] = { uid: 'memHornet1', name: 'MemberHornet', text: 'm', reactions: {} };
        for (let i = 0; i < 5; i++) w.store['faction_chats/' + BG + '/messages/b' + i] = { uid: 'memBadger1', name: 'MemberBadger', text: 'b', reactions: {} };
        w.store['dm_conversations/x/messages/m1'] = { uid: 'memHornet1', text: 'dm' };
        await w.purge('memHornet1');
        assert.strictEqual(keys(w, 'faction_chats/' + HB + '/messages/').length, 0);
        assert.strictEqual(keys(w, 'faction_chats/' + BG + '/messages/').length, 5);
        assert.ok(w.store['dm_conversations/x/messages/m1']);
        assert.ok(w.db.commits.some(function (n) { return n === del.BATCH_LIMIT; }), 'expected a full batch commit');
    });

    await test('preview flag: written on bitcoin-quest-staging only, never on live, missing or unknown project', async function () {
        for (const pid of ['bitcoin-education-archive', '', 'unknown-project', 'bitcoin-quest-staging-2', 'Bitcoin-Quest-Staging']) {
            const w = world({ projectId: pid });
            await w.act(ctx('memHornet1'), { action: 'status' });
            await w.act(adminCtx(), { action: 'status' });
            assert.ok(!w.store['faction_chat_meta/preview'], 'preview flag written for project ' + JSON.stringify(pid));
        }
        const saved = process.env.GCLOUD_PROJECT;
        try {
            for (const env of [undefined, '', 'bitcoin-education-archive']) {
                if (env === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = env;
                const w = world({ projectId: null });
                await w.act(ctx('memHornet1'), { action: 'status' });
                assert.ok(!w.store['faction_chat_meta/preview'], 'preview flag written for GCLOUD_PROJECT ' + JSON.stringify(env));
            }
            process.env.GCLOUD_PROJECT = 'bitcoin-quest-staging';
            const s = world({ projectId: null });
            await s.act(ctx('memHornet1'), { action: 'status' });
            assert.strictEqual(s.store['faction_chat_meta/preview'].enabled, true, 'staging env writes flag');
        } finally {
            if (saved === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = saved;
        }
        const s2 = world({ projectId: 'bitcoin-quest-staging' });
        await s2.act(ctx('memHornet1'), { action: 'status' });
        assert.strictEqual(s2.store['faction_chat_meta/preview'].enabled, true);
        const rules = require('fs').readFileSync(path.join(root, 'firestore.rules'), 'utf8');
        assert.ok(/match \/faction_chat_meta\/\{docId\} \{\s*allow read, write: if false;/.test(rules), 'clients denied on preview flag');
        const idx = require('fs').readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
        assert.ok(!/faction_chat_meta/.test(idx), 'index.js writes preview flag elsewhere');
    });

    await test('orphan quote matches the quoted author uid even after that player renamed', async function () {
        const w = world();
        const M = 'faction_chats/' + HB + '/messages/';
        w.store[M + 'gone1'] = undefined; delete w.store[M + 'gone1'];
        w.store[M + 'q1'] = { uid: 'memHornet2', name: 'MemberTwo', text: 'reply', replyTo: 'gone1', replyToUid: 'memHornet1', replyToName: 'OldNameOne', replyToText: 'old quote' };
        w.store[M + 'q2'] = { uid: 'memHornet2', name: 'MemberTwo', text: 'reply', replyTo: 'gone2', replyToUid: 'memHornet2', replyToName: 'MemberHornet', replyToText: 'someone else' };
        await w.purge('memHornet1');
        assert.strictEqual(w.store[M + 'q1'].replyToText, '[deleted]', 'uid match wins over a renamed name');
        assert.strictEqual(w.store[M + 'q2'].replyToText, 'someone else', 'a quote with another uid is not touched by a name match');
    });

    await test('older orphan quote with no uid still matches by name', async function () {
        const w = world();
        const M = 'faction_chats/' + HB + '/messages/';
        w.store[M + 'q3'] = { uid: 'memHornet2', name: 'MemberTwo', text: 'reply', replyTo: 'gone3', replyToName: 'MemberHornet', replyToText: 'old quote' };
        await w.purge('memHornet1');
        assert.strictEqual(w.store[M + 'q3'].replyToText, '[deleted]');
    });

    await test('orphan pin matches the pinned author uid; a same-name pin by another uid stays', async function () {
        const w = world();
        w.store['faction_chats/' + HB] = { pin: { msgId: 'goneP', uid: 'memHornet1', name: 'OldNameOne', text: 'pinned' } };
        await w.purge('memHornet1');
        assert.ok(!w.store['faction_chats/' + HB].pin, 'orphan pin cleared by uid');
        const w2 = world();
        w2.store['faction_chats/' + HB] = { pin: { msgId: 'goneQ', uid: 'memHornet2', name: 'MemberHornet', text: 'pinned' } };
        await w2.purge('memHornet1');
        assert.ok(w2.store['faction_chats/' + HB].pin, 'pin of another uid kept');
    });

    await test('older orphan pin with no uid still matches by name', async function () {
        const w = world();
        w.store['faction_chats/' + HB] = { pin: { msgId: 'goneR', name: 'MemberHornet', text: 'pinned' } };
        await w.purge('memHornet1');
        assert.ok(!w.store['faction_chats/' + HB].pin);
    });

    await test('a message posted while deletion runs is removed by the second pass after the profile is gone', async function () {
        const w = world();
        const M = 'faction_chats/' + HB + '/messages/';
        await post(w, 'memHornet1', HB, 'early');
        let injected = false;
        const origBatch = w.db.batch;
        w.db.batch = function () {
            const b = origBatch();
            const d = b.delete;
            b.delete = function (ref) {
                if (!injected && ref.path === 'users/memHornet1') {
                    injected = true;
                    w.store[M + 'late1'] = { uid: 'memHornet1', name: 'MemberHornet', text: 'posted mid deletion', reactions: {} };
                    w.store[M + 'lateR'] = { uid: 'memHornet2', name: 'MemberTwo', text: 'reply', replyTo: 'late1', replyToUid: 'memHornet1', replyToName: 'MemberHornet', replyToText: 'posted mid deletion' };
                }
                return d.call(b, ref);
            };
            return b;
        };
        await w.purge('memHornet1');
        assert.ok(injected, 'late post simulated');
        assert.ok(!w.store[M + 'late1'], 'late message removed');
        assert.strictEqual(w.store[M + 'lateR'].replyToText, '[deleted]', 'quote of late message labelled');
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
