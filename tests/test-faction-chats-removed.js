#!/usr/bin/env node
'use strict';
// Faction Chats removal copies, officer eligibility and deletion uid matches.
// Firestore is in memory (optimistic read-set conflicts, like test-guilds.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const fc = require('../functions/src/factionChats');
const accountLock = require('../functions/src/accountLock');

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
    const extraPeople = o.people || {};
    // Officer and Leader picks need level 10+ (server points) and a verified email.
    Object.keys(PEOPLE).forEach(function (uid) { init['users/' + uid] = Object.assign({ points: 6102 }, PEOPLE[uid]); });
    Object.keys(extraPeople).forEach(function (uid) { init['users/' + uid] = extraPeople[uid]; });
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
            if (!PEOPLE[uid] && !extraPeople[uid]) throw new Error('no user');
            const unverified = (o.unverified || []).indexOf(uid) !== -1;
            return { uid: uid, providerData: [{ providerId: 'google.com' }], emailVerified: !unverified };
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

const LOW = { username: 'LowLevel', faction: HB, points: 6101 };
const OKP = { username: 'OkLevel', faction: HB, points: 6102 };
const L9 = { username: 'LevelNine', faction: HB, points: 2140 };

async function leaderReady(w) {
    await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet' });
}
function officersOf(w) {
    const d = w.store['faction_leadership/' + HB + '__2027-01'];
    return d ? (d.officerUids || []) : [];
}

(async function main() {
    await test('moderator delete clears the pin and labels every reply quote', async function () {
        const w = world();
        await withLeadership(w);
        const orig = await post(w, 'memHornet1', HB, 'words here');
        const r1 = (await w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'r1', replyTo: orig })).id;
        const other = await post(w, 'memHornet1', HB, 'unrelated');
        await w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: orig });
        assert.ok(w.store['faction_chats/' + HB].pin);
        await w.act(ctx('leadHornet'), { action: 'delete', faction: HB, msgId: orig });
        assert.ok(!w.store['faction_chats/' + HB].pin, 'pin cleared');
        const q = w.store['faction_chats/' + HB + '/messages/' + r1];
        assert.strictEqual(q.replyToText, '[removed]');
        assert.strictEqual(q.replyToName, '[removed]');
        assert.strictEqual(w.store['faction_chats/' + HB + '/messages/' + other].text, 'unrelated');
    });

    await test('author delete also labels reply quotes; retry on a gone message finishes cleanup', async function () {
        const w = world();
        const orig = await post(w, 'memHornet1', HB, 'mine');
        const r1 = (await w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'r1', replyTo: orig })).id;
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: orig });
        assert.strictEqual(w.store['faction_chats/' + HB + '/messages/' + r1].replyToText, '[removed]');
        w.store['faction_chats/' + HB + '/messages/' + r1].replyToText = 'mine';
        w.store['faction_chats/' + HB + '/messages/' + r1].replyToName = 'MemberHornet';
        await rejects(w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: orig }), 'not-found');
        assert.strictEqual(w.store['faction_chats/' + HB + '/messages/' + r1].replyToText, '[removed]', 'retry finished');
    });

    await test('more replies than one batch are all labelled', async function () {
        const w = world();
        const orig = await post(w, 'memHornet1', HB, 'popular');
        for (let i = 0; i < 450; i++) {
            w.store['faction_chats/' + HB + '/messages/rep' + String(i).padStart(4, '0')] = { uid: 'off1Hornet', name: 'OffOne', text: 'r', replyTo: orig, replyToName: 'MemberHornet', replyToText: 'popular' };
        }
        await w.act(ctx('memHornet1'), { action: 'delete', faction: HB, msgId: orig });
        const left = Object.keys(w.store).filter(function (k) { return k.indexOf('/messages/rep') !== -1 && w.store[k].replyToText !== '[removed]'; });
        assert.strictEqual(left.length, 0, 'left ' + left.length);
    });

    await test('replies store the quoted author uid; pins store the author uid and who pinned', async function () {
        const w = world();
        await withLeadership(w);
        const orig = await post(w, 'memHornet1', HB, 'orig');
        const r1 = (await w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'r', replyTo: orig })).id;
        assert.strictEqual(w.store['faction_chats/' + HB + '/messages/' + r1].replyToUid, 'memHornet1');
        await w.act(ctx('leadHornet'), { action: 'pin', faction: HB, msgId: orig });
        const pin = w.store['faction_chats/' + HB].pin;
        assert.strictEqual(pin.uid, 'memHornet1');
        assert.strictEqual(pin.byUid, 'leadHornet');
    });

    await test('level numbering: Normie is 1, level 9 is Maxi (2140), level 10 is Maxi II (6102)', async function () {
        assert.strictEqual(fc.playerLevel(0), 1);
        assert.strictEqual(fc.playerLevel(2139), 8);
        assert.strictEqual(fc.playerLevel(2140), 9);
        assert.strictEqual(fc.playerLevel(6101), 9);
        assert.strictEqual(fc.playerLevel(6102), 10);
        assert.strictEqual(fc.playerLevel('99999'), 1, 'non-number points count as 0');
    });

    const people = { lowLvl00001: LOW, okLvl000001: OKP, lvlNine0001: L9, unver0000001: Object.assign({}, OKP, { username: 'Unverified' }) };

    await test('setOfficers: level 9 refused, just under level 10 refused, level 10 accepted', async function () {
        const w = world({ people: people });
        await leaderReady(w);
        await rejects(w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['lvlNine0001', 'off1Hornet'] }), 'failed-precondition', /level 10/);
        await rejects(w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['lowLvl00001', 'off1Hornet'] }), 'failed-precondition', /level 10/);
        await w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['okLvl000001', 'off1Hornet'] });
        assert.deepStrictEqual(officersOf(w).sort(), ['off1Hornet', 'okLvl000001']);
    });

    await test('addOfficer: level 9 refused, level 10 accepted', async function () {
        const w = world({ people: people });
        await leaderReady(w);
        await rejects(w.act(ctx('leadHornet'), { action: 'addOfficer', uid: 'lvlNine0001' }), 'failed-precondition', /level 10/);
        await w.act(ctx('leadHornet'), { action: 'addOfficer', uid: 'okLvl000001' });
        assert.deepStrictEqual(officersOf(w), ['okLvl000001']);
    });

    await test('unverified email refused on both pick paths; client level field ignored', async function () {
        const w = world({ people: people, unverified: ['unver0000001'] });
        await leaderReady(w);
        await rejects(w.act(ctx('leadHornet'), { action: 'setOfficers', uids: ['unver0000001', 'off1Hornet'] }), 'failed-precondition', /verified email/);
        await rejects(w.act(ctx('leadHornet'), { action: 'addOfficer', uid: 'unver0000001' }), 'failed-precondition', /verified email/);
        w.store['users/lvlNine0001'].level = 50;
        w.store['users/lvlNine0001'].emailVerified = true;
        await rejects(w.act(ctx('leadHornet'), { action: 'addOfficer', uid: 'lvlNine0001' }), 'failed-precondition', /level 10/);
        assert.deepStrictEqual(officersOf(w), []);
    });

    await test('setLeader uses the same check: a level 9 or unverified Leader pick is refused', async function () {
        const w = world({ people: people, unverified: ['unver0000001'] });
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'lvlNine0001' }), 'failed-precondition', /level 10/);
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'unver0000001' }), 'failed-precondition', /verified email/);
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'okLvl000001' });
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
