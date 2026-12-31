#!/usr/bin/env node
'use strict';
// Faction Chats + monthly faction Leader and 2-5 Officers (Jan 3 launch):
// Phil's Nov 23 rules, enforced in functions/src/factionChats.js transactions.
// Firestore is in memory (optimistic read-set conflicts, like test-guilds.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const fc = require('../functions/src/factionChats');

const root = path.join(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; }
    catch (e) { console.log('\u274C ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++; }
}

function memDb(initial) {
    const store = {};
    const versions = {};
    let autoId = 0;
    Object.keys(initial || {}).forEach(function (k) { store[k] = JSON.parse(JSON.stringify(initial[k])); versions[k] = 1; });
    let chain = Promise.resolve();
    function lock(fn) {
        const prev = chain;
        let release;
        chain = new Promise(function (r) { release = r; });
        return prev.then(fn).then(function (v) { release(); return v; }, function (e) { release(); throw e; });
    }
    function docRef(p) {
        const segs = p.split('/');
        return {
            path: p, id: segs[segs.length - 1],
            parent: collection(segs.slice(0, -1).join('/')),
            collection: function (n) { return collection(p + '/' + n); },
            get: async function () {
                const d = store[p];
                return { exists: d !== undefined, id: segs[segs.length - 1], data: function () { return d ? JSON.parse(JSON.stringify(d)) : undefined; } };
            },
            set: async function (data, opts) {
                const clean = JSON.parse(JSON.stringify(data));
                store[p] = opts && opts.merge ? Object.assign({}, store[p] || {}, clean) : clean;
                versions[p] = (versions[p] || 0) + 1;
            },
        };
    }
    function query(collPath, filters, lim) {
        return {
            _query: true, collPath: collPath, filters: filters, lim: lim,
            where: function (f, op, v) { return query(collPath, filters.concat([[f, op, v]]), lim); },
            limit: function (n) { return query(collPath, filters, n); },
        };
    }
    function collection(collPath) {
        const q = query(collPath, [], 0);
        q.doc = function (id) { return docRef(collPath + '/' + (id || ('auto' + (++autoId)))); };
        q.get = async function () { return runQuery(store, q); };
        return q;
    }
    function runQuery(snapStore, q) {
        const prefix = q.collPath + '/';
        let hits = Object.keys(snapStore).filter(function (p) {
            if (p.indexOf(prefix) !== 0 || p.slice(prefix.length).indexOf('/') !== -1) return false;
            const row = snapStore[p];
            return q.filters.every(function (f) { return f[1] === '==' && row[f[0]] === f[2]; });
        }).sort();
        if (q.lim) hits = hits.slice(0, q.lim);
        const docs = hits.map(function (p) {
            return { id: p.split('/').pop(), ref: docRef(p), data: function () { return JSON.parse(JSON.stringify(snapStore[p])); } };
        });
        return { empty: !docs.length, size: docs.length, docs: docs, forEach: function (fn) { docs.forEach(fn); } };
    }
    async function runTransaction(fn) {
        for (let attempt = 0; attempt < 12; attempt++) {
            const snapStore = {};
            const snapVer = {};
            Object.keys(store).forEach(function (k) { snapStore[k] = JSON.parse(JSON.stringify(store[k])); });
            Object.keys(versions).forEach(function (k) { snapVer[k] = versions[k] || 0; });
            const reads = [];
            const queries = [];
            const writes = [];
            let wrote = false;
            const t = {
                get: async function (target) {
                    await new Promise(function (r) { setImmediate(r); });
                    if (wrote) throw new Error('read after write in transaction');
                    if (target && target._query) {
                        const res = runQuery(snapStore, target);
                        queries.push({ q: target, paths: res.docs.map(function (d) { return d.ref.path; }) });
                        res.docs.forEach(function (d) { reads.push(d.ref.path); });
                        return res;
                    }
                    reads.push(target.path);
                    const d = snapStore[target.path];
                    return { exists: d !== undefined, id: target.id, ref: target, data: function () { return d ? JSON.parse(JSON.stringify(d)) : undefined; } };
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
                // Phantom check: a query result set that changed is a conflict too.
                queries.forEach(function (x) {
                    const now = runQuery(store, x.q).docs.map(function (d) { return d.ref.path; });
                    if (JSON.stringify(now) !== JSON.stringify(x.paths)) conflict = true;
                });
                if (conflict) return;
                writes.forEach(function (w) {
                    if (w.op === 'create' && store[w.path] !== undefined) { const e = new Error('Document already exists.'); e.code = 'already-exists'; throw e; }
                    if (w.op === 'update' && store[w.path] === undefined) { const e = new Error('No document to update: ' + w.path); e.code = 'not-found'; throw e; }
                });
                writes.forEach(function (w) {
                    const clean = w.data ? JSON.parse(JSON.stringify(w.data)) : null;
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
    return { store: store, db: { collection: collection, runTransaction: runTransaction } };
}

const admin = { firestore: { FieldValue: { serverTimestamp: function () { return { ts: 1 }; } }, Timestamp: { fromMillis: function (ms) { return { ms: ms }; } } } };
const JAN10 = Date.UTC(2027, 0, 10, 17, 0, 0); // after launch, January 2027 (ET)
const FEB1 = Date.UTC(2027, 1, 1, 5, 0, 1);    // Feb 1, 2027 00:00:01 ET
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const HB = 'cyber_hornets';
const BG = 'honey_badgers';

function ctx(uid, extra) {
    const token = Object.assign({ firebase: { sign_in_provider: 'google.com' } }, extra || {});
    return { auth: { uid: uid, token: token } };
}
function adminCtx(uid) { return ctx(uid || 'adminUid01', { admin: true }); }
function user(name, faction, extra) { return Object.assign({ username: name, faction: faction }, extra || {}); }

const PEOPLE = {
    leadHornet: user('LeadHornet', HB), off1Hornet: user('OffOne', HB), off2Hornet: user('OffTwo', HB),
    off3Hornet: user('OffThree', HB), off4Hornet: user('OffFour', HB), off5Hornet: user('OffFive', HB), off6Hornet: user('OffSix', HB),
    memHornet1: user('MemberHornet', HB), leadBadger: user('LeadBadger', BG), memBadger1: user('MemberBadger', BG),
    noFaction01: user('Drifter', ''), adminUid01: user('AdminOne', ''), anonUid0001: user('Anon', HB),
};

function world(opts) {
    const o = opts || {};
    const init = {};
    // Officer and Leader picks need level 10+ (server points) and a verified email.
    Object.keys(PEOPLE).forEach(function (uid) { init['users/' + uid] = Object.assign({ points: 6102 }, PEOPLE[uid]); });
    Object.assign(init, o.seed || {});
    const mem = memDb(init);
    let clock = o.now || JAN10;
    let offline = !!o.offline;
    const h = fc.createFactionChatHandlers({
        db: mem.db, admin: admin,
        nowMs: function () { return clock; },
        projectId: o.projectId || 'bitcoin-education-archive',
        isOffline: async function () { return offline; },
        HttpsError: function (code, message) { const e = new Error(message); e.code = code; return e; },
        getAuthUser: async function (uid) {
            if (uid === 'anonUid0001') return { uid: uid, providerData: [] };
            if (!PEOPLE[uid]) throw new Error('no user');
            return { uid: uid, providerData: [{ providerId: 'google.com' }], emailVerified: true };
        },
    });
    return {
        store: mem.store,
        act: function (c, data) { return h.factionChatAction(data, c); },
        setNow: function (ms) { clock = ms; },
        setOffline: function (v) { offline = v; },
    };
}
async function rejects(p, code, re) {
    let err = null;
    try { await p; } catch (e) { err = e; }
    assert.ok(err, 'expected a refusal' + (code ? ' (' + code + ')' : ''));
    if (code) assert.strictEqual(err.code, code, 'code ' + err.code + ': ' + err.message);
    if (re) assert.ok(re.test(err.message), 'message: ' + err.message);
    return err;
}
function msgsOf(store, f) {
    return Object.keys(store).filter(function (k) { return k.indexOf('faction_chats/' + f + '/messages/') === 0; }).map(function (k) { return Object.assign({ _id: k.split('/').pop() }, store[k]); });
}
async function withLeadership(w) {
    await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
    await w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['off1Hornet', 'off2Hornet'] });
}
async function post(w, uid, f, text, c) {
    const out = await w.act(c || ctx(uid), { action: 'send', faction: f, text: text });
    return out.id;
}

(async function main() {
    // ---------- launch gate ----------
    await test('launch gate: live before Jan 3 refuses players; admins pass; staging passes; open after', async function () {
        const before = fc.LAUNCH_MS - 1000;
        const w = world({ now: before });
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'hi' }), 'failed-precondition', /Jan 3/);
        await rejects(w.act(ctx('memHornet1'), { action: 'status' }), 'failed-precondition');
        await w.act(adminCtx(), { action: 'send', faction: HB, text: 'admin test' });
        const s = world({ now: before, projectId: 'bitcoin-quest-staging' });
        await s.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'staging hi' });
        const a = world({ now: fc.LAUNCH_MS });
        await a.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'launch day' });
        assert.strictEqual(fc.LAUNCH_MS, Date.UTC(2027, 0, 3, 5, 0, 0));
    });

    await test('anonymous and signed-out callers are refused', async function () {
        const w = world();
        await rejects(w.act(ctx('anonUid0001', { firebase: { sign_in_provider: 'anonymous' } }), { action: 'send', faction: HB, text: 'x' }), 'permission-denied');
        await rejects(w.act({}, { action: 'status' }), 'unauthenticated');
        await rejects(w.act(ctx('memHornet1'), { action: 'nope' }), 'invalid-argument');
    });

    await test('status: staging writes the preview flag, live never does; channels follow faction (admin both)', async function () {
        const s = world({ projectId: 'bitcoin-quest-staging', now: fc.LAUNCH_MS - 5000 });
        const out = await s.act(ctx('memHornet1'), { action: 'status' });
        assert.deepStrictEqual(out.channels, [HB]);
        assert.strictEqual(s.store['faction_chat_meta/preview'].enabled, true);
        const w = world();
        const o2 = await w.act(ctx('memBadger1'), { action: 'status' });
        assert.deepStrictEqual(o2.channels, [BG]);
        assert.ok(!w.store['faction_chat_meta/preview']);
        const o3 = await w.act(adminCtx(), { action: 'status' });
        assert.deepStrictEqual(o3.channels.sort(), [HB, BG].sort());
        const o4 = await w.act(ctx('noFaction01'), { action: 'status' });
        assert.deepStrictEqual(o4.channels, []);
    });

    // ---------- cross-faction isolation ----------
    await test('cross-faction isolation: a Hornet cannot post or react in Badger chat and vice versa; no faction denied', async function () {
        const w = world();
        const bid = await post(w, 'memBadger1', BG, 'badgers only');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: BG, text: 'sneaky' }), 'permission-denied');
        await rejects(w.act(ctx('memHornet1'), { action: 'react', faction: BG, msgId: bid, emoji: '\u{1F525}' }), 'permission-denied');
        await rejects(w.act(ctx('memHornet1'), { action: 'delete', faction: BG, msgId: bid }), 'permission-denied');
        await rejects(w.act(ctx('memBadger1'), { action: 'send', faction: HB, text: 'sneaky' }), 'permission-denied');
        await rejects(w.act(ctx('noFaction01'), { action: 'send', faction: HB, text: 'hello' }), 'failed-precondition');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: 'global_chat', text: 'x' }), 'invalid-argument');
        assert.strictEqual(msgsOf(w.store, HB).length, 0);
    });

    await test('admins post in both faction chats (role admin, links allowed)', async function () {
        const w = world();
        await post(w, 'adminUid01', HB, 'hello hornets https://bitcoineducation.quest/faq', adminCtx());
        await post(w, 'adminUid01', BG, 'hello badgers', adminCtx());
        const h = msgsOf(w.store, HB)[0];
        assert.strictEqual(h.role, 'admin');
        assert.strictEqual(h.linksOk, true);
        assert.strictEqual(msgsOf(w.store, BG)[0].role, 'admin');
    });

    await test('faction switch: the old faction chat is refused at once (profile faction is re-read every call)', async function () {
        const w = world();
        await withLeadership(w);
        await post(w, 'leadHornet', HB, 'still here');
        w.store['users/leadHornet'] = user('LeadHornet', BG);
        await rejects(w.act(ctx('leadHornet'), { action: 'send', faction: HB, text: 'back again' }), 'permission-denied');
        // And their Leader powers do not follow them into the new faction.
        const bid = await post(w, 'memBadger1', BG, 'badger msg');
        await rejects(w.act(ctx('leadHornet'), { action: 'pin', faction: BG, msgId: bid }), 'permission-denied');
        const st = await w.act(ctx('leadHornet'), { action: 'status' });
        assert.deepStrictEqual(st.channels, [BG]);
        assert.strictEqual(st.leadership[BG].myRole, '');
    });

    // ---------- monthly Leader and 2-5 Officers ----------
    await test('setLeader: admins only, same-faction real account, this month or next', async function () {
        const w = world();
        await rejects(w.act(ctx('memHornet1'), { action: 'setLeader', faction: HB, uid: 'memHornet1' }), 'permission-denied');
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'memBadger1' }), 'failed-precondition', /not in this faction/);
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'anonUid0001' }), 'failed-precondition', /signed-in account/);
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet', month: '2027-03' }), 'invalid-argument');
        const out = await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
        assert.strictEqual(out.month, '2027-01');
        const doc = w.store['faction_leadership/cyber_hornets__2027-01'];
        assert.strictEqual(doc.leaderUid, 'leadHornet');
        assert.strictEqual(doc.validFromMs, Date.UTC(2027, 0, 1, 5));
        assert.strictEqual(doc.validUntilMs, Date.UTC(2027, 1, 1, 5));
        assert.deepStrictEqual(doc.officerUids, []);
        const nxt = await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'memHornet1', month: 'next' });
        assert.strictEqual(nxt.month, '2027-02');
        assert.ok(w.store['faction_leadership/cyber_hornets__2027-02']);
    });

    await test('setOfficers: Leader only, 2 to 5 distinct same-faction players, never the Leader', async function () {
        const w = world();
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
        const L = ctx('leadHornet');
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet'] }), 'invalid-argument', /2 to 5/);
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'off2Hornet', 'off3Hornet', 'off4Hornet', 'off5Hornet', 'off6Hornet'] }), 'invalid-argument', /2 to 5/);
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'off1Hornet'] }), 'invalid-argument', /once/);
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'leadHornet'] }), 'invalid-argument', /Leader/);
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'memBadger1'] }), 'failed-precondition', /not in this faction/);
        await rejects(w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'anonUid0001'] }), 'failed-precondition', /signed-in/);
        await rejects(w.act(ctx('memHornet1'), { action: 'setOfficers', uids: ['off1Hornet', 'off2Hornet'] }), 'permission-denied');
        await rejects(w.act(ctx('leadBadger'), { action: 'setOfficers', faction: HB, uids: ['off1Hornet', 'off2Hornet'] }), 'failed-precondition', /no Leader/);
        const ok = await w.act(L, { action: 'setOfficers', uids: ['off1Hornet', 'off2Hornet', 'off3Hornet', 'off4Hornet', 'off5Hornet'] });
        assert.strictEqual(ok.officerCount, 5);
        assert.strictEqual(ok.understaffed, false);
        // An Officer cannot change the roster or self-appoint others.
        await rejects(w.act(ctx('off1Hornet'), { action: 'setOfficers', uids: ['off1Hornet', 'memHornet1'] }), 'permission-denied');
        await rejects(w.act(ctx('off1Hornet'), { action: 'addOfficer', uid: 'memHornet1' }), 'permission-denied');
    });

    await test('add/remove Officers: hard cap 5, no deadlock going 0 -> 1 -> 2, understaffed flag below 2', async function () {
        const w = world();
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
        const L = ctx('leadHornet');
        let r = await w.act(L, { action: 'addOfficer', uid: 'off1Hornet' });
        assert.strictEqual(r.officerCount, 1); assert.strictEqual(r.understaffed, true);
        r = await w.act(L, { action: 'addOfficer', uid: 'off2Hornet' });
        assert.strictEqual(r.officerCount, 2); assert.strictEqual(r.understaffed, false);
        await rejects(w.act(L, { action: 'addOfficer', uid: 'off2Hornet' }), 'already-exists');
        await rejects(w.act(L, { action: 'addOfficer', uid: 'leadHornet' }), 'invalid-argument', /Leader/);
        await w.act(L, { action: 'addOfficer', uid: 'off3Hornet' });
        await w.act(L, { action: 'addOfficer', uid: 'off4Hornet' });
        await w.act(L, { action: 'addOfficer', uid: 'off5Hornet' });
        await rejects(w.act(L, { action: 'addOfficer', uid: 'off6Hornet' }), 'resource-exhausted', /at most 5/);
        for (const u of ['off5Hornet', 'off4Hornet', 'off3Hornet', 'off2Hornet']) await w.act(L, { action: 'removeOfficer', uid: u });
        const st = await w.act(L, { action: 'status' });
        assert.strictEqual(st.leadership[HB].officerCount, 1);
        assert.strictEqual(st.leadership[HB].understaffed, true);
        await w.act(L, { action: 'removeOfficer', uid: 'off1Hornet' });
        await rejects(w.act(L, { action: 'removeOfficer', uid: 'off1Hornet' }), 'not-found');
        r = await w.act(L, { action: 'addOfficer', uid: 'off6Hornet' });
        assert.strictEqual(r.officerCount, 1);
    });

    await test('admin override: setOfficers and removeOfficer for a faction; clearLeader', async function () {
        const w = world();
        await w.act(adminCtx(), { action: 'setLeader', faction: BG, uid: 'leadBadger' });
        await rejects(w.act(adminCtx(), { action: 'setOfficers', uids: ['memBadger1', 'leadBadger'] }), 'invalid-argument');
        await rejects(w.act(adminCtx(), { action: 'setOfficers', faction: BG, uids: ['memBadger1', 'memHornet1'] }), 'failed-precondition');
        w.store['users/badgerTwo1'] = user('BadgerTwo', BG, { points: 6102 });
        PEOPLE.badgerTwo1 = w.store['users/badgerTwo1'];
        const r = await w.act(adminCtx(), { action: 'setOfficers', faction: BG, uids: ['memBadger1', 'badgerTwo1'] });
        assert.strictEqual(r.officerCount, 2);
        await w.act(adminCtx(), { action: 'removeOfficer', faction: BG, uid: 'memBadger1' });
        await w.act(adminCtx(), { action: 'clearLeader', faction: BG });
        assert.ok(!w.store['faction_leadership/honey_badgers__2027-01']);
        await rejects(w.act(ctx('leadBadger'), { action: 'clearLeader', faction: BG }), 'permission-denied');
    });

    await test('month rollover: last month\'s Leader and Officers lose pin, delete and link powers', async function () {
        const w = world();
        await withLeadership(w);
        const mid = await post(w, 'memHornet1', HB, 'member message');
        w.setNow(FEB1);
        await rejects(w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: mid }), 'permission-denied');
        await rejects(w.act(ctx('off1Hornet'), { action: 'delete', faction: HB, msgId: mid }), 'permission-denied');
        await rejects(w.act(ctx('leadHornet'), { action: 'send', faction: HB, text: 'see https://bitcoin.org' }), 'invalid-argument', /Leaders and Officers/);
        await rejects(w.act(ctx('leadHornet'), { action: 'addOfficer', uid: 'off3Hornet' }), 'failed-precondition', /no Leader/);
        const st = await w.act(ctx('leadHornet'), { action: 'status' });
        assert.strictEqual(st.month, '2027-02');
        assert.strictEqual(st.leadership[HB].myRole, '');
        assert.strictEqual(st.leadership[HB].canModerate, false);
        // Pure check: Jan 31 23:59:59 ET is still January.
        const doc = w.store['faction_leadership/cyber_hornets__2027-01'];
        assert.strictEqual(fc.staffRole(doc, 'leadHornet', HB, HB, FEB1 - 2000), 'leader');
        assert.strictEqual(fc.staffRole(doc, 'leadHornet', HB, HB, FEB1), '');
    });

    // ---------- scoped moderation ----------
    await test('Leader and Officers delete and pin in their own faction chat', async function () {
        const w = world();
        await withLeadership(w);
        const m1 = await post(w, 'memHornet1', HB, 'first');
        const m2 = await post(w, 'memHornet1', HB, 'second');
        await w.act(ctx('off1Hornet'), { action: 'pin', faction: HB, msgId: m1 });
        assert.strictEqual(w.store['faction_chats/cyber_hornets'].pin.msgId, m1);
        await w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: m1 });
        assert.ok(!w.store['faction_chats/cyber_hornets/messages/' + m1]);
        assert.strictEqual(w.store['faction_chats/cyber_hornets'].pin, null, 'pin cleared with its message');
        await w.act(ctx('off2Hornet'), { action: 'delete', faction: HB, msgId: m2 });
        await w.act(ctx('leadHornet'), { action: 'unpin', faction: HB });
    });

    await test('staff get zero powers in the other faction chat; Officers cannot remove the Leader or an admin', async function () {
        const w = world();
        await withLeadership(w);
        const b = await post(w, 'memBadger1', BG, 'badger');
        await rejects(w.act(ctx('leadHornet'), { action: 'delete', faction: BG, msgId: b }), 'permission-denied');
        await rejects(w.act(ctx('off1Hornet'), { action: 'pin', faction: BG, msgId: b }), 'permission-denied');
        const lm = await post(w, 'leadHornet', HB, 'leader speaks');
        await rejects(w.act(ctx('off1Hornet'), { action: 'delete', faction: HB, msgId: lm }), 'permission-denied', /Leader/);
        const am = await post(w, 'adminUid01', HB, 'admin speaks', adminCtx());
        await rejects(w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: am }), 'permission-denied', /admin/);
        await w.act(adminCtx(), { action: 'delete', faction: HB, msgId: lm });
    });

    await test('regular members cannot delete others, pin or post links; they can delete their own', async function () {
        const w = world();
        await withLeadership(w);
        const other = await post(w, 'off1Hornet', HB, 'officer msg');
        const mine = await post(w, 'memHornet1', HB, 'mine');
        await rejects(w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: other }), 'permission-denied');
        await rejects(w.act(ctx('memHornet1'), { action: 'pin', faction: HB, msgId: mine }), 'permission-denied');
        await rejects(w.act(ctx('memHornet1'), { action: 'unpin', faction: HB }), 'permission-denied');
        for (const t of ['https://bitcoin.org', 'go to www.example.com', 'scam.ru now', 'http://x.co']) {
            await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: t }), 'invalid-argument');
        }
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: mine });
    });

    await test('staff links: https only, real host, no javascript:/data:/http/userinfo, scam text still refused', async function () {
        const w = world();
        await withLeadership(w);
        const ok = await post(w, 'off1Hornet', HB, 'Read https://bitcoin.org/en/ today');
        const m = w.store['faction_chats/cyber_hornets/messages/' + ok];
        assert.strictEqual(m.linksOk, true);
        assert.strictEqual(m.role, 'officer');
        const bad = ['javascript:alert(1)', 'data:text/html,hi', 'http://bitcoin.org', 'https://user@evil.com/x', 'see www.bitcoin.org', 'https://bitcoin.org and ftp://x.io', 'double your bitcoin https://bitcoin.org',
            'https://a.io https://b.io https://c.io'];
        for (const t of bad) await rejects(w.act(ctx('leadHornet'), { action: 'send', faction: HB, text: t }), 'invalid-argument');
        const plain = await post(w, 'off1Hornet', HB, 'no links here');
        assert.strictEqual(w.store['faction_chats/cyber_hornets/messages/' + plain].linksOk, false);
    });

    // ---------- feature parity ----------
    await test('replies quote the original from the same faction chat (server-filled, not client text)', async function () {
        const w = world();
        const orig = await post(w, 'memHornet1', HB, 'original message here');
        const r = await w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'reply!', replyTo: orig, replyToText: 'FORGED', replyToName: 'FORGED' });
        const m = w.store['faction_chats/cyber_hornets/messages/' + r.id];
        assert.strictEqual(m.replyTo, orig);
        assert.strictEqual(m.replyToText, 'original message here');
        assert.strictEqual(m.replyToName, 'MemberHornet');
        const b = await post(w, 'memBadger1', BG, 'badger original');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'x', replyTo: b }), 'not-found');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'x', replyTo: '../../global_chat/x' }), 'invalid-argument');
    });

    await test('reactions toggle on and off, emoji validated, 20 kinds max', async function () {
        const w = world();
        const id = await post(w, 'memHornet1', HB, 'react to me');
        let r = await w.act(ctx('off1Hornet'), { action: 'react', faction: HB, msgId: id, emoji: '\u{1F525}' });
        assert.strictEqual(r.on, true);
        assert.deepStrictEqual(w.store['faction_chats/cyber_hornets/messages/' + id].reactions['\u{1F525}'], ['off1Hornet']);
        r = await w.act(ctx('off1Hornet'), { action: 'react', faction: HB, msgId: id, emoji: '\u{1F525}' });
        assert.strictEqual(r.on, false);
        assert.ok(!w.store['faction_chats/cyber_hornets/messages/' + id].reactions['\u{1F525}']);
        for (const e of ['a', '<img>', '', '\u{1F525}'.repeat(6), 'x\u{1F525}']) await rejects(w.act(ctx('off1Hornet'), { action: 'react', faction: HB, msgId: id, emoji: e }), 'invalid-argument');
        const many = {};
        for (let i = 0; i < 20; i++) many[String.fromCodePoint(0x1F600 + i)] = ['x'];
        w.store['faction_chats/cyber_hornets/messages/' + id].reactions = many;
        await rejects(w.act(ctx('off1Hornet'), { action: 'react', faction: HB, msgId: id, emoji: '\u{1F680}' }), 'resource-exhausted');
        await w.act(ctx('off1Hornet'), { action: 'react', faction: HB, msgId: id, emoji: '\u{1F600}' });
    });

    await test('chat safety: profanity masked; hate, scam and spam refused; length cap', async function () {
        const w = world();
        const id = await post(w, 'memHornet1', HB, 'that is shit');
        assert.ok(!/shit/.test(w.store['faction_chats/cyber_hornets/messages/' + id].text), 'masked');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'white power forever' }), 'invalid-argument', /chat safety/);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'double your bitcoin now' }), 'invalid-argument', /chat safety/);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'THIS IS ALL CAPS SHOUTING TEXT' }), 'invalid-argument', /chat safety/);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'aaaaaaaaaa' }), 'invalid-argument');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'x'.repeat(301) }), 'invalid-argument', /300/);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: '   ' }), 'invalid-argument');
    });

    await test('seed phrase guard (pre-store): a seed phrase is refused and never stored; staff and admins too', async function () {
        const w = world();
        await withLeadership(w);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: SEED }), 'failed-precondition', /seed phrase/);
        await rejects(w.act(ctx('leadHornet'), { action: 'send', faction: HB, text: SEED }), 'failed-precondition');
        await rejects(w.act(adminCtx(), { action: 'send', faction: HB, text: SEED }), 'failed-precondition');
        assert.strictEqual(msgsOf(w.store, HB).length, 0);
    });

    await test('seed lock: a locked account cannot post; banned players cannot post or be picked', async function () {
        const w = world({ seed: { 'account_locks/memHornet1': { locked: true } } });
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'hi' }), 'permission-denied', /locked/);
        w.store['users/off1Hornet'] = user('OffOne', HB, { banned: true });
        await rejects(w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'hi' }), 'permission-denied');
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'memHornet1' }), 'failed-precondition');
    });

    await test('a message the seed guard hid cannot be pinned, reacted to, replied to, or deleted by its author', async function () {
        const w = world({ seed: { 'faction_chats/cyber_hornets/messages/hid00001': { uid: 'memHornet1', text: '[hidden]', seedBlocked: true, role: 'member' } } });
        await withLeadership(w);
        await rejects(w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: 'hid00001' }), 'not-found');
        await rejects(w.act(ctx('memHornet1'), { action: 'react', faction: HB, msgId: 'hid00001', emoji: '\u{1F525}' }), 'not-found');
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'x', replyTo: 'hid00001' }), 'not-found');
        await rejects(w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: 'hid00001' }), 'permission-denied');
        await rejects(w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: 'hid00001' }), 'permission-denied');
        await w.act(adminCtx(), { action: 'delete', faction: HB, msgId: 'hid00001' });
    });

    await test('rate limits: 8 messages a minute per player', async function () {
        const w = world();
        for (let i = 0; i < 8; i++) await post(w, 'memHornet1', HB, 'msg number ' + i);
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'one more' }), 'resource-exhausted');
        w.setNow(JAN10 + 61 * 1000);
        await post(w, 'memHornet1', HB, 'after a minute');
        assert.ok(w.store['rate_limits/fchat_chat_memHornet1'].expireAt, 'TTL field');
    });

    await test('kill switch: writes refused while offline; status still answers', async function () {
        const w = world({ offline: true });
        await rejects(w.act(ctx('memHornet1'), { action: 'send', faction: HB, text: 'hi' }), 'unavailable');
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' }), 'unavailable');
        const st = await w.act(ctx('memHornet1'), { action: 'status' });
        assert.deepStrictEqual(st.channels, [HB]);
    });

    // ---------- pure helpers ----------
    await test('ET months: boundaries and DST', async function () {
        assert.strictEqual(fc.monthKeyOf(Date.UTC(2027, 0, 1, 4, 59, 59)), '2026-12');
        assert.strictEqual(fc.monthKeyOf(Date.UTC(2027, 0, 1, 5, 0, 0)), '2027-01');
        assert.strictEqual(fc.monthStartMs('2027-04'), Date.UTC(2027, 3, 1, 4)); // EDT
        assert.strictEqual(fc.monthStartMs('2026-11'), Date.UTC(2026, 10, 1, 4)); // still EDT at midnight Nov 1
        assert.strictEqual(fc.monthStartMs('2026-12'), Date.UTC(2026, 11, 1, 5)); // EST
        assert.strictEqual(fc.nextMonthKey('2027-12'), '2028-01');
        assert.strictEqual(fc.leadershipId(HB, '2027-01'), 'cyber_hornets__2027-01');
        assert.deepStrictEqual(fc.validateOfficerSet(['aaaa1', 'bbbb2'], 'cccc3'), { ok: true, value: ['aaaa1', 'bbbb2'] });
        assert.strictEqual(fc.staffRole({ faction: HB, month: '2027-01', leaderUid: 'x', officerUids: [], validFromMs: 0, validUntilMs: 9e15 }, 'x', BG, HB, JAN10), '');
    });

    // ---------- wiring and client ----------
    await test('wiring: index.js exports, seed guard trigger, App Check list, rules lockdown', async function () {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        assert.ok(/exports\.factionChatAction = factionChatFns\.factionChatAction;/.test(idx));
        assert.ok(/bindFactionChats\(functionsV1, \{ admin: admin, db: db, isOffline: killSwitchIsOn \}\)/.test(idx));
        assert.ok(/exports\.onFactionChatSeedGuard = onDocumentCreated\(\{ document: 'faction_chats\/\{faction\}\/messages\/\{msgId\}', retry: true \}/.test(idx));
        const src = fs.readFileSync(path.join(root, 'functions/src/factionChats.js'), 'utf8');
        assert.ok(/enforceAppCheck: true/.test(src));
        assert.ok(!/secrets:|serviceAccount:/.test(src), 'no secrets or service accounts bound');
        const ranking = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');
        assert.ok(/\n    factionChatAction: 1,\n/.test(ranking));
        const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
        const block = rules.slice(rules.indexOf('===== Faction Chats'), rules.indexOf('match /{document=**}'));
        assert.ok(block.length > 100);
        assert.strictEqual((block.match(/allow create, update, delete: if false;/g) || []).length, 3);
        assert.ok(/match \/faction_chat_meta\/\{docId\} \{\s+allow read, write: if false;/.test(block));
        assert.ok(/timestamp\.value\('2027-01-03T05:00:00Z'\)/.test(block));
        const al = require('../functions/src/accountLock');
        assert.deepStrictEqual(al.SCAN_FIELDS.faction_chat, ['text', 'replyToText']);
        assert.deepStrictEqual(al.WINDOW_FIELDS.faction_chat, ['text']);
    });

    function loadClient(host, opts) {
        const o = opts || {};
        const win = { location: { hostname: host }, _isAdminClaim: !!o.admin, BQ_STAGING_BUILD: !!o.stagingBuild };
        const sandbox = { window: win, location: win.location, Date: Date, URL: URL, console: console };
        sandbox.auth = { currentUser: o.signedOut ? null : { uid: 'memHornet1', isAnonymous: !!o.anon } };
        sandbox.currentUser = { faction: o.faction == null ? HB : o.faction };
        sandbox.document = { createElement: function () { return {}; } };
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(root, 'faction-chat.js'), 'utf8'), sandbox);
        return win.bqFactionChat;
    }

    await test('client gate: fails closed on bitcoin-quest.pages.dev (and subdomains) and live; staging hosts preview', async function () {
        const live = ['bitcoineducation.quest', 'www.bitcoineducation.quest', 'bitcoin-quest.pages.dev', 'abc123.bitcoin-quest.pages.dev', 'bitcoin-education-archive.web.app', 'evil-bq-staging.pages.dev.attacker.com', 'xbq-staging.pages.dev'];
        live.forEach(function (h) { assert.strictEqual(loadClient(h)._previewHost(), false, h); });
        ['localhost', '127.0.0.1'].forEach(function (h) { assert.strictEqual(loadClient(h)._previewHost(), true, h); });
        // Staging hostnames alone no longer unlock the preview; the staging build flag does.
        ['bitcoin-quest-staging.web.app', 'bitcoin-quest-staging.firebaseapp.com', 'dev.bitcoineducation.quest', 'bq-staging.pages.dev', 'pr-5.bq-staging.pages.dev']
            .forEach(function (h) {
                assert.strictEqual(loadClient(h)._previewHost(), false, h);
                assert.strictEqual(loadClient(h, { stagingBuild: true })._previewHost(), true, h + ' staging build');
            });
        if (Date.now() < fc.LAUNCH_MS) {
            assert.deepStrictEqual(Array.from(loadClient('bitcoin-quest.pages.dev').channels()), []);
            assert.deepStrictEqual(Array.from(loadClient('bitcoineducation.quest').channels()), []);
            assert.strictEqual(loadClient('bitcoineducation.quest', { admin: true }).channels().length, 2);
        }
    });

    await test('client channels: own faction only, admins both, guests/anon/no faction none', async function () {
        assert.deepStrictEqual(Array.from(loadClient('localhost').channels()), [HB]);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { faction: BG }).channels()), [BG]);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { admin: true, faction: '' }).channels()), [HB, BG]);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { faction: '' }).channels()), []);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { anon: true }).channels()), []);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { signedOut: true }).channels()), []);
        assert.deepStrictEqual(Array.from(loadClient('localhost', { faction: 'global' }).channels()), []);
        assert.strictEqual(loadClient('localhost').canOpen(BG), false);
    });

    await test('client XSS safety: no innerHTML/insertAdjacentHTML/eval; names notranslate + translate=no; https-only anchors', async function () {
        const src = fs.readFileSync(path.join(root, 'faction-chat.js'), 'utf8');
        assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(src));
        assert.ok(/class: 'notranslate', translate: 'no'/.test(src));
        assert.ok(/new URL\(raw\)\.protocol === 'https:'/.test(src));
        assert.ok(/rel: 'noopener noreferrer nofollow ugc'/.test(src));
        assert.ok(/httpsCallable\('factionChatAction'\)/.test(src));
        assert.ok(!/\.collection\([^)]*\)\.(add|set|update|delete)\(|\.doc\([^)]*\)\.(set|update|delete)\(/.test(src), 'no direct client writes');
        // appendText builds text nodes and https anchors only.
        const nodes = [];
        const fake = { appendChild: function (n) { nodes.push(n); } };
        const sandbox = { window: { location: { hostname: 'localhost' } }, URL: URL, Date: Date };
        sandbox.location = sandbox.window.location;
        sandbox.document = {
            createTextNode: function (t) { return { text: t }; },
            createElement: function (tag) { return { tag: tag, attrs: {}, setAttribute: function (k, v) { this.attrs[k] = v; }, style: {}, set textContent(v) { this.text = v; } }; },
        };
        vm.createContext(sandbox);
        vm.runInContext(src, sandbox);
        sandbox.window.bqFactionChat._appendText(fake, '<img src=x onerror=alert(1)> https://bitcoin.org/x?a=1, javascript:alert(1)', true);
        assert.strictEqual(nodes[0].text, '<img src=x onerror=alert(1)> ');
        assert.strictEqual(nodes[1].tag, 'a');
        assert.strictEqual(nodes[1].attrs.href, 'https://bitcoin.org/x?a=1');
        assert.ok(nodes.slice(2).every(function (n) { return !n.tag; }));
        nodes.length = 0;
        sandbox.window.bqFactionChat._appendText(fake, 'https://bitcoin.org', false);
        assert.strictEqual(nodes.length, 1);
        assert.ok(!nodes[0].tag, 'no anchor without linksOk');
    });

    await test('global-chat.js: channel dropdown hooks; index.html and 404.html identical and load faction-chat.js', async function () {
        const gc = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');
        assert.ok(/var _gcChannel = 'global';/.test(gc));
        assert.ok(/window\._gcSetChannel = function\(ch\)/.test(gc));
        assert.ok((gc.match(/_gcRenderFactionPane\((content|body), '(hub|overlay)'\)/g) || []).length === 2);
        assert.ok(/window\.bqFactionChat\.canOpen\(ch\)/.test(gc));
        const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
        assert.strictEqual(idx, fs.readFileSync(path.join(root, '404.html'), 'utf8'));
        assert.ok(/<script src="\/faction-chat\.js\?v=[^"]+" defer><\/script>/.test(idx));
        assert.ok(!/seasonal-themes/.test(fs.readFileSync(path.join(root, 'faction-chat.js'), 'utf8')));
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
