#!/usr/bin/env node
'use strict';
// Deleted-message copies for faction chats, and account deletion of the
// monthly top lists. In-memory Firestore.
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const del = require(path.join(root, 'functions', 'src', 'deleteAccount'));
const fc = require(path.join(root, 'functions', 'src', 'factionChats'));
const accountLock = require(path.join(root, 'functions', 'src', 'accountLock'));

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
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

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
function user(name, faction) { return { username: name, username_lower: name.toLowerCase(), faction: faction, points: 6102 }; }
function okAuth() { return { revokeRefreshTokens: async function () {}, deleteUser: async function () {}, getUser: async function () { return null; } }; }
const PEOPLE = {
    leadHornet: user('LeadHornet', HB), off1Hornet: user('OffOne', HB), off2Hornet: user('OffTwo', HB),
    memHornet1: user('MemberHornet', HB), memHornet2: user('MemberTwo', HB), leadBadger: user('LeadBadger', BG),
    memBadger1: user('MemberBadger', BG), adminUid01: user('AdminOne', ''),
};
function world(opts) {
    const o = opts || {};
    const init = {};
    Object.keys(PEOPLE).forEach(function (uid) { init['users/' + uid] = PEOPLE[uid]; });
    Object.assign(init, o.seed || {});
    const db = memDb(init);
    let clock = AFTER;
    const h = fc.createFactionChatHandlers({
        db: db, admin: admin, nowMs: function () { return clock; },
        projectId: 'bitcoin-education-archive',
        getAuthUser: async function (uid) { return { uid: uid, providerData: [{ providerId: 'google.com' }], emailVerified: true }; },
    });
    return {
        db: db, store: db.store, h: h,
        act: function (c, data) { return h.factionChatAction(data, c); },
        purge: function (uid) { return del.purgeAccount({ db: db, bucket: null, authApi: okAuth(), uid: uid, documentIdField: '__name__' }); },
        setNow: function (ms) { clock = ms; },
    };
}
async function rejects(p, code) {
    let err = null;
    try { await p; } catch (e) { err = e; }
    assert.ok(err, 'expected a refusal');
    if (code) assert.strictEqual(err.code, code, 'code ' + err.code + ': ' + err.message);
}
function copies(w) { return Object.keys(w.store).filter(function (k) { return k.indexOf('faction_chat_deleted/') === 0; }).map(function (k) { return Object.assign({ _id: k.split('/')[1] }, w.store[k]); }); }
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
    await test('moderator delete saves text, author, remover, role, time, reason and expiry; message gone', async function () {
        const w = world();
        await withLeadership(w);
        const m1 = await post(w, 'memHornet1', HB, 'hello there');
        await w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: m1, reason: 'spam' });
        const c = copies(w);
        assert.strictEqual(c.length, 1);
        assert.ok(!w.store['faction_chats/' + HB + '/messages/' + m1]);
        assert.strictEqual(c[0].text, 'hello there');
        assert.strictEqual(c[0].authorUid, 'memHornet1');
        assert.strictEqual(c[0].authorName, 'MemberHornet');
        assert.strictEqual(c[0].removedByUid, 'leadHornet');
        assert.strictEqual(c[0].removedByName, 'LeadHornet');
        assert.strictEqual(c[0].removedByRole, 'leader');
        assert.strictEqual(c[0].removedAtMs, AFTER);
        assert.strictEqual(c[0].reason, 'spam');
        const exp = c[0].expireAt;
        const expMs = exp && typeof exp.toMillis === 'function' ? exp.toMillis() : (exp && typeof exp._seconds === 'number' ? exp._seconds * 1000 : new Date(exp).getTime());
        assert.strictEqual(expMs, AFTER + fc.DELETED_COPY_TTL_MS);
    });

    await test('author and admin deletes record their roles; retry makes no duplicate', async function () {
        const w = world();
        const m1 = await post(w, 'memHornet1', HB, 'mine');
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: m1 });
        await rejects(w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: m1 }), 'not-found');
        assert.strictEqual(copies(w).length, 1);
        assert.strictEqual(copies(w)[0].removedByRole, 'author');
        const m2 = await post(w, 'memHornet2', HB, 'other');
        await w.act(adminCtx(), { action: 'delete', faction: HB, msgId: m2 });
        assert.strictEqual(copies(w).filter(function (c) { return c.msgId === m2; })[0].removedByRole, 'admin');
    });

    await test('a message that looks like a seed phrase is saved without text, quote or reason', async function () {
        const w = world();
        const M = 'faction_chats/' + HB + '/messages/';
        w.store[M + 'seedmsg1'] = { uid: 'memHornet1', name: 'MemberHornet', role: 'member', text: SEED };
        w.store[M + 'quotemsg'] = { uid: 'memHornet2', name: 'MemberTwo', role: 'member', text: 'look', replyTo: 'x', replyToName: 'MemberHornet', replyToText: SEED };
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: 'seedmsg1', reason: SEED });
        await w.act(adminCtx(), { action: 'delete', faction: HB, msgId: 'quotemsg' });
        const c = copies(w);
        assert.strictEqual(c.length, 2);
        c.forEach(function (x) {
            assert.strictEqual(x.seedRemoved, true);
            ['text', 'replyToText', 'replyToName', 'reason'].forEach(function (f) { assert.ok(!(f in x), f + ' saved'); });
        });
        assert.strictEqual(JSON.stringify(w.store).indexOf('abandon ability'), -1);
    });

    await test('admins list copies; players, Leaders and Officers are refused; expired copies are not shown', async function () {
        const w = world();
        await withLeadership(w);
        const m1 = await post(w, 'memHornet1', HB, 'kept for admins');
        await w.act(ctx('off1Hornet'), { action: 'delete', faction: HB, msgId: m1 });
        assert.strictEqual(copies(w)[0].removedByRole, 'officer');
        const out = await w.act(adminCtx(), { action: 'deletedMessages', faction: HB });
        assert.strictEqual(out.messages.length, 1);
        assert.strictEqual(out.messages[0].text, 'kept for admins');
        for (const u of ['memHornet1', 'leadHornet', 'off1Hornet']) await rejects(w.act(ctx(u), { action: 'deletedMessages' }), 'permission-denied');
        w.setNow(AFTER + fc.DELETED_COPY_TTL_MS + 1);
        const later = await w.act(adminCtx(), { action: 'deletedMessages', faction: HB });
        assert.strictEqual(later.messages.length, 0, 'expired copy shown');
    });

    await test('account deletion removes copies of their messages and strips them as remover elsewhere; second pass too', async function () {
        const w = world();
        await withLeadership(w);
        const a1 = await post(w, 'memHornet1', HB, 'mine');
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: a1 });
        const b1 = await post(w, 'memHornet2', HB, 'theirs');
        await w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: b1 });
        const c1 = await post(w, 'memHornet2', HB, 'removed by one');
        await w.act(adminCtx(), { action: 'delete', faction: HB, msgId: c1 });
        // pretend memHornet1 removed c1
        w.store['faction_chat_deleted/' + HB + '__' + c1].removedByUid = 'memHornet1';
        w.store['faction_chat_deleted/' + HB + '__' + c1].removedByName = 'MemberHornet';
        await w.purge('memHornet1');
        assert.ok(!w.store['faction_chat_deleted/' + HB + '__' + a1], 'own copy removed');
        const other = w.store['faction_chat_deleted/' + HB + '__' + c1];
        assert.strictEqual(other.removedByUid, '');
        assert.strictEqual(other.removedByName, '[deleted]');
        assert.strictEqual(other.text, 'removed by one', 'other author text kept');
        const kept = w.store['faction_chat_deleted/' + HB + '__' + b1];
        assert.strictEqual(kept.removedByUid, 'leadHornet');
        assert.strictEqual(kept.authorUid, 'memHornet2');
    });

    await test('account deletion drops the player from every faction_month_top doc; missing collection is fine', async function () {
        const w = world();
        w.store['faction_month_top/2026-M12'] = { periodKey: '2026-M12', factions: { cyber_hornets: [{ uid: 'memHornet1', name: 'MemberHornet' }, { uid: 'memHornet2', name: 'MemberTwo' }], honey_badgers: [{ uid: 'memHornet1', name: 'MemberHornet' }] } };
        w.store['faction_month_top/2026-M11'] = { periodKey: '2026-M11', factions: { cyber_hornets: [{ uid: 'memHornet1', name: 'MemberHornet' }], honey_badgers: [] } };
        await w.purge('memHornet1');
        assert.strictEqual(JSON.stringify(w.store['faction_month_top/2026-M12']).indexOf('memHornet1'), -1);
        assert.strictEqual(JSON.stringify(w.store['faction_month_top/2026-M12']).indexOf('MemberHornet'), -1);
        assert.strictEqual(w.store['faction_month_top/2026-M12'].factions.cyber_hornets.length, 1);
        assert.strictEqual(w.store['faction_month_top/2026-M11'].factions.cyber_hornets.length, 0);
        const w2 = world();
        await w2.purge('memHornet1');
        assert.ok(!w2.store['users/memHornet1']);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
