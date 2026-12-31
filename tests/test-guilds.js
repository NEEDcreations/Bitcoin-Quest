#!/usr/bin/env node
'use strict';
// Guilds inside factions: rules from Phil's Dec 7 lock, enforced in
// functions/src/guilds.js transactions. Firestore is in memory (with
// optimistic read-set conflicts so races retry like the real thing).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const guildsLib = require('../functions/src/guilds');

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
        return { path: p, id: p.split('/').pop(), collection: function (n) { return collection(p + '/' + n); } };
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
const AFTER = guildsLib.LAUNCH_MS + 1000;
const SYMBOL = guildsLib.SYMBOLS[0];
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

function ctx(uid, extra) {
    const token = Object.assign({ firebase: { sign_in_provider: 'google.com' } }, extra || {});
    return { auth: { uid: uid, token: token } };
}
function user(name, faction, extra) {
    return Object.assign({ username: name, username_lower: name.toLowerCase(), faction: faction }, extra || {});
}
function world(users, opts) {
    const init = {};
    Object.keys(users || {}).forEach(function (uid) { init['users/' + uid] = users[uid]; });
    const mem = memDb(init);
    let clock = (opts && opts.now) || AFTER;
    const h = guildsLib.createGuildHandlers({
        db: mem.db, admin: admin,
        nowMs: function () { return clock; },
        projectId: (opts && opts.projectId) || 'bitcoin-education-archive',
        isOffline: async function () { return !!(opts && opts.offline); },
    });
    const w = {
        mem: mem, store: mem.store, h: h,
        tick: function (ms) { clock += ms; },
        call: function (uid, data, extra) { return h.guildAction(data, ctx(uid, extra)); },
        seat: function (uid) { return mem.store['guild_members/' + uid]; },
        guild: function (gid) { return mem.store['guilds/' + gid]; },
        member: function (gid, uid) { return mem.store['guilds/' + gid + '/members/' + uid]; },
        keys: function (prefix) { return Object.keys(mem.store).filter(function (k) { return k.indexOf(prefix) === 0; }); },
    };
    return w;
}
async function rejects(p, code, re) {
    let err = null;
    try { await p; } catch (e) { err = e; }
    assert.ok(err, 'expected a rejection' + (re ? ' (' + re + ')' : ''));
    if (code) assert.strictEqual(err.code, code, 'code ' + err.code + ': ' + err.message);
    if (re) assert.ok(re.test(err.message), 'message: ' + err.message);
    return err;
}
function hornets(n, prefix) {
    const u = {};
    for (let i = 0; i < n; i++) u[(prefix || 'h') + i] = user((prefix || 'h') + 'name' + i, 'cyber_hornets');
    return u;
}
async function makeGuild(w, leader, name) {
    const out = await w.call(leader, { action: 'create', name: name || 'Hive Mind', symbol: SYMBOL, description: 'Stack and learn.' });
    return out.guildId;
}
async function addMember(w, gid, staff, uid) {
    await w.call(uid, { action: 'request', guildId: gid });
    await w.call(staff, { action: 'respondRequest', guildId: gid, uid: uid, approve: true });
}

async function main() {
    // ---------- creation ----------
    await test('create: signed-in faction member becomes Leader with one seat', async function () {
        const w = world({ a: user('Alice', 'cyber_hornets') });
        const gid = await makeGuild(w, 'a');
        const g = w.guild(gid);
        assert.strictEqual(g.faction, 'cyber_hornets');
        assert.strictEqual(g.status, 'active');
        assert.strictEqual(g.memberCount, 1);
        assert.strictEqual(g.officerCount, 0);
        assert.strictEqual(g.leaderName, 'Alice');
        assert.strictEqual(g.symbol, SYMBOL);
        assert.ok(!('leaderUid' in g) && JSON.stringify(g).indexOf('"a"') === -1, 'public card carries no uid');
        assert.deepStrictEqual([w.seat('a').guildId, w.seat('a').role, w.seat('a').faction], [gid, 'leader', 'cyber_hornets']);
        assert.strictEqual(w.member(gid, 'a').role, 'leader');
        assert.ok(w.store['guild_names/cyber_hornets__hivemind']);
    });
    await test('create: unauthenticated, anonymous, no faction, banned and seed-locked are refused', async function () {
        const w = world({ a: user('A', ''), b: user('B', 'honey_badgers', { banned: true }), c: user('C', 'honey_badgers'), d: user('D', 'bogus') });
        w.store['account_locks/c'] = { locked: true };
        await rejects(w.h.guildAction({ action: 'create' }, {}), 'unauthenticated');
        await rejects(w.call('x', { action: 'create', name: 'Abc', symbol: SYMBOL }, { firebase: { sign_in_provider: 'anonymous' } }), 'permission-denied');
        await rejects(w.call('a', { action: 'create', name: 'Abc Team', symbol: SYMBOL }), 'failed-precondition', /faction/);
        await rejects(w.call('d', { action: 'create', name: 'Abc Team', symbol: SYMBOL }), 'failed-precondition', /faction/);
        await rejects(w.call('b', { action: 'create', name: 'Abc Team', symbol: SYMBOL }), 'permission-denied');
        await rejects(w.call('c', { action: 'create', name: 'Abc Team', symbol: SYMBOL }), 'permission-denied', /locked/);
        await rejects(w.call('zz', { action: 'create', name: 'Abc Team', symbol: SYMBOL }), 'not-found');
        assert.strictEqual(w.keys('guilds/').length, 0);
    });
    await test('create: name, symbol and description are validated and sanitized', async function () {
        const w = world({ a: user('A', 'cyber_hornets') });
        const bad = [
            { name: 'ab' }, { name: 'x'.repeat(25) }, { name: '<script>alert(1)<\/script>' }, { name: 'Rufus' },
            { name: 'Admin Team' }, { name: 'www.scam.com' }, { name: 'shit squad' }, { name: '12345' },
            { name: 'Good Name', symbol: '\u{1F4A9}' }, { name: 'Good Name', symbol: '<b>' }, { name: 'Good Name', symbol: '' },
            { name: 'Good Name', description: 'y'.repeat(161) }, { name: 'Good Name', description: 'join https://evil.example now' },
            { name: 'Good Name', description: SEED }, { name: 'Good Name', description: 'send me 1 btc' },
        ];
        for (const b of bad) {
            await rejects(w.call('a', Object.assign({ action: 'create', symbol: SYMBOL, description: '' }, b)), 'invalid-argument');
        }
        const gid = await w.call('a', { action: 'create', name: '  Satoshi\u200B   Squad\u202E ', symbol: SYMBOL, description: 'Line one\u0007\n\n\n\nLine two <b>raw</b>' }).then(function (o) { return o.guildId; });
        assert.strictEqual(w.guild(gid).name, 'Satoshi Squad');
        assert.strictEqual(w.guild(gid).description, 'Line one\n\nLine two <b>raw</b>', 'stored as text; the client renders with textContent');
    });
    await test('create: one guild per player and one name per faction', async function () {
        const w = world({ a: user('A', 'cyber_hornets'), b: user('B', 'cyber_hornets'), c: user('C', 'honey_badgers') });
        await makeGuild(w, 'a', 'Hive Mind');
        await rejects(w.call('a', { action: 'create', name: 'Second Hive', symbol: SYMBOL }), 'failed-precondition', /already in a guild/);
        await rejects(w.call('b', { action: 'create', name: 'hive  mind', symbol: SYMBOL }), 'already-exists');
        await rejects(w.call('b', { action: 'create', name: 'H1ve Mind', symbol: SYMBOL }), 'already-exists');
        const other = await makeGuild(w, 'c', 'Hive Mind');
        assert.strictEqual(w.guild(other).faction, 'honey_badgers');
    });
    await test('create: concurrent creates by one player leave exactly one guild', async function () {
        const w = world({ a: user('A', 'cyber_hornets') });
        const res = await Promise.allSettled([
            w.call('a', { action: 'create', name: 'Alpha Team', symbol: SYMBOL }),
            w.call('a', { action: 'create', name: 'Bravo Team', symbol: SYMBOL }),
        ]);
        assert.strictEqual(res.filter(function (r) { return r.status === 'fulfilled'; }).length, 1);
        assert.strictEqual(w.keys('guilds/').filter(function (k) { return k.split('/').length === 2; }).length, 1);
    });
    await test('create: rate limited to 3 per day', async function () {
        const w = world({ a: user('A', 'cyber_hornets') });
        for (let i = 0; i < 3; i++) {
            const gid = await makeGuild(w, 'a', 'Team Number ' + 'abc'[i]);
            await w.call('a', { action: 'leave', guildId: gid });
        }
        await rejects(w.call('a', { action: 'create', name: 'Team Number d', symbol: SYMBOL }), 'resource-exhausted');
        w.tick(24 * 60 * 60 * 1000 + 1);
        await makeGuild(w, 'a', 'Team Number d');
    });
    await test('launch gate: before Jan 3 only admins and the staging project; kill switch refuses', async function () {
        const early = world({ a: user('A', 'cyber_hornets') }, { now: guildsLib.LAUNCH_MS - 1000 });
        await rejects(early.call('a', { action: 'create', name: 'Early Bird', symbol: SYMBOL }), 'failed-precondition', /Jan 3/);
        await early.call('a', { action: 'create', name: 'Early Bird', symbol: SYMBOL }, { admin: true });
        const staging = world({ a: user('A', 'cyber_hornets') }, { now: guildsLib.LAUNCH_MS - 1000, projectId: 'bitcoin-quest-staging' });
        await staging.call('a', { action: 'create', name: 'Early Bird', symbol: SYMBOL });
        const off = world({ a: user('A', 'cyber_hornets') }, { offline: true });
        await rejects(off.call('a', { action: 'create', name: 'Early Bird', symbol: SYMBOL }), 'unavailable');
        await rejects(off.call('a', { action: 'nope' }), 'invalid-argument');
    });

    // ---------- requests and invites ----------
    await test('request: same faction only; Leader or Officer approve; members cannot', async function () {
        const w = world(Object.assign(hornets(4), { x: user('X', 'honey_badgers') }));
        const gid = await makeGuild(w, 'h0');
        await rejects(w.call('x', { action: 'request', guildId: gid }), 'failed-precondition', /another faction/);
        await w.call('h1', { action: 'request', guildId: gid });
        await rejects(w.call('h1', { action: 'request', guildId: gid }), 'already-exists');
        await w.call('h0', { action: 'respondRequest', guildId: gid, uid: 'h1', approve: true });
        assert.strictEqual(w.seat('h1').role, 'member');
        assert.strictEqual(w.guild(gid).memberCount, 2);
        await w.call('h2', { action: 'request', guildId: gid });
        await rejects(w.call('h1', { action: 'respondRequest', guildId: gid, uid: 'h2', approve: true }), 'permission-denied');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h1', { action: 'respondRequest', guildId: gid, uid: 'h2', approve: false });
        assert.ok(!w.store['guild_requests/' + gid + '__h2']);
        assert.ok(!w.seat('h2'));
        await w.call('h3', { action: 'request', guildId: gid });
        await w.call('h1', { action: 'respondRequest', guildId: gid, uid: 'h3', approve: true });
        assert.strictEqual(w.seat('h3').guildId, gid);
        await w.call('h2', { action: 'request', guildId: gid });
        await w.call('h2', { action: 'cancelRequest', guildId: gid });
        assert.ok(!w.store['guild_requests/' + gid + '__h2']);
    });
    await test('request: the faction guild list hides other factions (server refuses cross-faction)', async function () {
        const w = world({ h: user('H', 'cyber_hornets'), b: user('B', 'honey_badgers') });
        const gid = await makeGuild(w, 'b', 'Badger Den');
        await rejects(w.call('h', { action: 'request', guildId: gid }), 'failed-precondition', /another faction/);
        await rejects(w.call('h', { action: 'request', guildId: '../users/x' }), 'invalid-argument');
    });
    await test('approve rechecks faction, existing seat and account state', async function () {
        const w = world(hornets(4));
        const g1 = await makeGuild(w, 'h0', 'Guild One');
        const g2 = await makeGuild(w, 'h3', 'Guild Two');
        await w.call('h1', { action: 'request', guildId: g1 });
        await w.call('h1', { action: 'request', guildId: g2 });
        await w.call('h3', { action: 'respondRequest', guildId: g2, uid: 'h1', approve: true });
        assert.ok(!w.store['guild_requests/' + g1 + '__h1'], 'joining clears other pending requests');
        await w.call('h2', { action: 'request', guildId: g1 });
        w.store['users/h2'].faction = 'honey_badgers';
        await rejects(w.call('h0', { action: 'respondRequest', guildId: g1, uid: 'h2', approve: true }), 'failed-precondition', /faction/);
        w.store['users/h2'].faction = 'cyber_hornets';
        w.store['account_locks/h2'] = { locked: true };
        await w.call('h0', { action: 'respondRequest', guildId: g1, uid: 'h2', approve: true });
        assert.ok(!w.seat('h2'), 'a locked account is dropped, not seated');
    });
    await test('invite: Leader/Officer by username, same faction, accept and decline', async function () {
        const w = world(Object.assign(hornets(4), { x: user('Xena', 'honey_badgers') }));
        const gid = await makeGuild(w, 'h0');
        await rejects(w.call('h0', { action: 'invite', guildId: gid, username: 'Xena' }), 'failed-precondition', /faction/);
        await rejects(w.call('h0', { action: 'invite', guildId: gid, username: 'nobody' }), 'not-found');
        await w.call('h0', { action: 'invite', guildId: gid, username: 'HNAME1' });
        await rejects(w.call('h0', { action: 'invite', guildId: gid, username: 'hname1' }), 'already-exists');
        const inv = w.store['guild_invites/' + gid + '__h1'];
        assert.strictEqual(inv.inviteeUid, 'h1');
        await w.call('h1', { action: 'respondInvite', guildId: gid, accept: true });
        assert.strictEqual(w.seat('h1').guildId, gid);
        assert.ok(!w.store['guild_invites/' + gid + '__h1']);
        await rejects(w.call('h1', { action: 'invite', guildId: gid, username: 'hname2' }), 'permission-denied');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h1', { action: 'invite', guildId: gid, username: 'hname2' });
        await w.call('h2', { action: 'respondInvite', guildId: gid, accept: false });
        assert.ok(!w.seat('h2'));
        await w.call('h1', { action: 'invite', guildId: gid, username: 'hname3' });
        await w.call('h0', { action: 'cancelInvite', guildId: gid, uid: 'h3' });
        await rejects(w.call('h3', { action: 'respondInvite', guildId: gid, accept: true }), 'not-found');
    });
    await test('invite accept rechecks faction and one guild per player', async function () {
        const w = world(hornets(4));
        const g1 = await makeGuild(w, 'h0', 'Guild One');
        const g2 = await makeGuild(w, 'h3', 'Guild Two');
        await w.call('h0', { action: 'invite', guildId: g1, username: 'hname1' });
        w.store['users/h1'].faction = 'honey_badgers';
        await rejects(w.call('h1', { action: 'respondInvite', guildId: g1, accept: true }), 'failed-precondition', /another faction/);
        w.store['users/h1'].faction = 'cyber_hornets';
        await w.call('h3', { action: 'invite', guildId: g2, username: 'hname1' });
        await w.call('h1', { action: 'respondInvite', guildId: g2, accept: true });
        assert.ok(!w.store['guild_invites/' + g1 + '__h1'], 'joining clears other invites');
        await w.call('h0', { action: 'invite', guildId: g1, username: 'hname2' }).catch(function () {});
        await rejects(w.call('h0', { action: 'invite', guildId: g1, username: 'hname1' }), 'failed-precondition', /already in a guild/);
    });
    await test('race: accepting two invites at once lands in exactly one guild', async function () {
        const w = world(hornets(3));
        const g1 = await makeGuild(w, 'h0', 'Guild One');
        const g2 = await makeGuild(w, 'h1', 'Guild Two');
        await w.call('h0', { action: 'invite', guildId: g1, username: 'hname2' });
        await w.call('h1', { action: 'invite', guildId: g2, username: 'hname2' });
        const res = await Promise.allSettled([
            w.call('h2', { action: 'respondInvite', guildId: g1, accept: true }),
            w.call('h2', { action: 'respondInvite', guildId: g2, accept: true }),
        ]);
        assert.strictEqual(res.filter(function (r) { return r.status === 'fulfilled'; }).length, 1);
        const inG1 = !!w.member(g1, 'h2');
        const inG2 = !!w.member(g2, 'h2');
        assert.ok(inG1 !== inG2, 'one roster only');
        assert.strictEqual(w.guild(g1).memberCount + w.guild(g2).memberCount, 3);
    });
    await test('race: two staff approving the same player in two guilds seats once', async function () {
        const w = world(hornets(3));
        const g1 = await makeGuild(w, 'h0', 'Guild One');
        const g2 = await makeGuild(w, 'h1', 'Guild Two');
        await w.call('h2', { action: 'request', guildId: g1 });
        await w.call('h2', { action: 'request', guildId: g2 });
        const res = await Promise.allSettled([
            w.call('h0', { action: 'respondRequest', guildId: g1, uid: 'h2', approve: true }),
            w.call('h1', { action: 'respondRequest', guildId: g2, uid: 'h2', approve: true }),
        ]);
        assert.ok(res.filter(function (r) { return r.status === 'fulfilled'; }).length >= 1);
        assert.ok(!!w.member(g1, 'h2') !== !!w.member(g2, 'h2'));
        assert.strictEqual(w.guild(g1).memberCount + w.guild(g2).memberCount, 3);
    });
    await test('21-member cap: approve, invite and accept all stop at 21/21', async function () {
        const w = world(hornets(25));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 21; i++) await addMember(w, gid, 'h0', 'h' + i);
        assert.strictEqual(w.guild(gid).memberCount, 21);
        await rejects(w.call('h21', { action: 'request', guildId: gid }), 'failed-precondition', /full/);
        await rejects(w.call('h0', { action: 'invite', guildId: gid, username: 'hname22' }), 'failed-precondition', /full/);
        // A request and an invite made at 20/21, then the guild fills.
        await w.call('h0', { action: 'kick', guildId: gid, uid: 'h20' });
        await w.call('h21', { action: 'request', guildId: gid });
        await w.call('h0', { action: 'invite', guildId: gid, username: 'hname22' });
        await w.call('h0', { action: 'respondRequest', guildId: gid, uid: 'h21', approve: true });
        await rejects(w.call('h22', { action: 'respondInvite', guildId: gid, accept: true }), 'failed-precondition', /full/);
        assert.strictEqual(w.guild(gid).memberCount, 21);
        assert.strictEqual(w.keys('guilds/' + gid + '/members/').length, 21);
    });
    await test('21-member cap holds when the last two seats are approved at once', async function () {
        const w = world(hornets(23));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 20; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h20', { action: 'request', guildId: gid });
        await w.call('h21', { action: 'request', guildId: gid });
        const res = await Promise.allSettled([
            w.call('h0', { action: 'respondRequest', guildId: gid, uid: 'h20', approve: true }),
            w.call('h1', { action: 'respondRequest', guildId: gid, uid: 'h21', approve: true }),
        ]);
        assert.strictEqual(res.filter(function (r) { return r.status === 'fulfilled'; }).length, 1);
        assert.strictEqual(w.guild(gid).memberCount, 21);
        assert.strictEqual(w.keys('guilds/' + gid + '/members/').length, 21);
    });
    await test('pending caps: 5 requests per player, rate limit on requests and invites', async function () {
        const w = world(hornets(8));
        const ids = [];
        for (let i = 0; i < 6; i++) ids.push(await makeGuild(w, 'h' + i, 'Guild ' + 'abcdef'[i] + 'xx'));
        for (let i = 0; i < 5; i++) await w.call('h7', { action: 'request', guildId: ids[i] });
        await rejects(w.call('h7', { action: 'request', guildId: ids[5] }), 'resource-exhausted');
        assert.deepStrictEqual(guildsLib.RATES.request, [10, 3600000]);
        assert.deepStrictEqual(guildsLib.RATES.invite, [30, 3600000]);
        assert.deepStrictEqual(guildsLib.RATES.chat, [8, 60000]);
    });

    // ---------- officers ----------
    await test('officers: Leader alone promotes up to 3 and demotes', async function () {
        const w = world(hornets(6));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 6; i++) await addMember(w, gid, 'h0', 'h' + i);
        for (let i = 1; i <= 3; i++) await w.call('h0', { action: 'promote', guildId: gid, uid: 'h' + i });
        assert.strictEqual(w.guild(gid).officerCount, 3);
        await rejects(w.call('h0', { action: 'promote', guildId: gid, uid: 'h4' }), 'failed-precondition', /3 Officers/);
        await rejects(w.call('h1', { action: 'promote', guildId: gid, uid: 'h4' }), 'permission-denied');
        await rejects(w.call('h1', { action: 'demote', guildId: gid, uid: 'h2' }), 'permission-denied');
        await rejects(w.call('h4', { action: 'promote', guildId: gid, uid: 'h5' }), 'permission-denied');
        await rejects(w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' }), 'failed-precondition');
        await w.call('h0', { action: 'demote', guildId: gid, uid: 'h3' });
        assert.strictEqual(w.seat('h3').role, 'member');
        assert.strictEqual(w.guild(gid).officerCount, 2);
        await rejects(w.call('h0', { action: 'demote', guildId: gid, uid: 'h3' }), 'failed-precondition');
        await rejects(w.call('h0', { action: 'promote', guildId: gid, uid: 'h0' }), 'invalid-argument');
    });
    await test('officers: two promotions at once cannot pass 3', async function () {
        const w = world(hornets(6));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 6; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h2' });
        await Promise.allSettled([
            w.call('h0', { action: 'promote', guildId: gid, uid: 'h3' }),
            w.call('h0', { action: 'promote', guildId: gid, uid: 'h4' }),
        ]);
        const officers = w.keys('guilds/' + gid + '/members/').filter(function (k) { return w.store[k].role === 'officer'; }).length;
        assert.strictEqual(officers, 3);
        assert.strictEqual(w.guild(gid).officerCount, 3);
    });

    // ---------- kicking and leaving ----------
    await test('kick: Leader and Officers kick members; only the Leader kicks Officers; nobody kicks the Leader', async function () {
        const w = world(hornets(6));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 6; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h2' });
        await rejects(w.call('h1', { action: 'kick', guildId: gid, uid: 'h2' }), 'permission-denied');
        await rejects(w.call('h1', { action: 'kick', guildId: gid, uid: 'h0' }), 'permission-denied');
        await rejects(w.call('h3', { action: 'kick', guildId: gid, uid: 'h4' }), 'permission-denied');
        await w.call('h1', { action: 'kick', guildId: gid, uid: 'h3' });
        assert.ok(!w.seat('h3') && !w.member(gid, 'h3'));
        await w.call('h0', { action: 'kick', guildId: gid, uid: 'h4' });
        await w.call('h0', { action: 'kick', guildId: gid, uid: 'h2' });
        assert.ok(!w.seat('h2'));
        assert.strictEqual(w.guild(gid).officerCount, 1);
        assert.strictEqual(w.guild(gid).memberCount, 3);
        await rejects(w.call('h0', { action: 'kick', guildId: gid, uid: 'h3' }), 'not-found');
    });
    await test('leave: members leave; Leader must hand off to an Officer first', async function () {
        const w = world(hornets(4));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 4; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h3', { action: 'leave', guildId: gid });
        assert.ok(!w.seat('h3'));
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await rejects(w.call('h0', { action: 'leave', guildId: gid }), 'failed-precondition', /Hand off/);
        await rejects(w.call('h0', { action: 'handoff', guildId: gid, uid: 'h2' }), 'failed-precondition', /Officer/);
        await rejects(w.call('h1', { action: 'handoff', guildId: gid, uid: 'h2' }), 'permission-denied');
        await w.call('h0', { action: 'handoff', guildId: gid, uid: 'h1' });
        assert.strictEqual(w.seat('h1').role, 'leader');
        assert.strictEqual(w.seat('h0').role, 'officer');
        assert.strictEqual(w.guild(gid).leaderName, 'hname1');
        assert.strictEqual(w.guild(gid).officerCount, 1);
        await w.call('h0', { action: 'leave', guildId: gid });
        assert.strictEqual(w.guild(gid).officerCount, 0);
        assert.strictEqual(w.guild(gid).memberCount, 2);
        assert.strictEqual(w.guild(gid).status, 'active');
    });
    await test('leave: Leader with no Officers closes the guild and clears every seat', async function () {
        const w = world(hornets(6));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 4; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h4', { action: 'request', guildId: gid });
        await w.call('h0', { action: 'invite', guildId: gid, username: 'hname5' });
        const out = await w.call('h0', { action: 'leave', guildId: gid });
        assert.strictEqual(out.plan, 'closed');
        assert.strictEqual(w.guild(gid).status, 'closed');
        assert.strictEqual(w.guild(gid).memberCount, 0);
        for (let i = 0; i < 4; i++) assert.ok(!w.seat('h' + i), 'seat h' + i + ' cleared');
        assert.strictEqual(w.keys('guilds/' + gid + '/members/').length, 0);
        assert.strictEqual(w.keys('guild_invites/').length + w.keys('guild_requests/').length, 0);
        assert.ok(!w.store['guild_names/cyber_hornets__hivemind'], 'name released');
        await rejects(w.call('h1', { action: 'request', guildId: gid }), 'not-found');
        await makeGuild(w, 'h1', 'Hive Mind');
    });
    await test('close: Leader-only explicit close; Leader or Officer edit, validated', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await w.call('h1', { action: 'edit', guildId: gid, description: 'Officer words' });
        assert.strictEqual(w.guild(gid).description, 'Officer words');
        await rejects(w.call('h0', { action: 'edit', guildId: gid, symbol: 'X' }), 'invalid-argument');
        await w.call('h0', { action: 'edit', guildId: gid, symbol: guildsLib.SYMBOLS[5], description: 'New words' });
        assert.strictEqual(w.guild(gid).symbol, guildsLib.SYMBOLS[5]);
        await rejects(w.call('h1', { action: 'close', guildId: gid }), 'permission-denied');
        await w.call('h0', { action: 'close', guildId: gid });
        assert.strictEqual(w.guild(gid).status, 'closed');
        assert.ok(!w.seat('h1'));
    });

    // ---------- faction switch ----------
    await test('faction switch: member and Officer are removed; counts drop', async function () {
        const w = world(hornets(4));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 4; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        w.store['users/h3'].faction = 'honey_badgers';
        assert.strictEqual((await w.h.exitForFactionChange('h3', 'honey_badgers')).plan, 'left');
        w.store['users/h1'].faction = 'honey_badgers';
        assert.strictEqual((await w.h.exitForFactionChange('h1', 'honey_badgers')).plan, 'left');
        assert.ok(!w.seat('h1') && !w.seat('h3'));
        assert.strictEqual(w.guild(gid).memberCount, 2);
        assert.strictEqual(w.guild(gid).officerCount, 0);
        assert.strictEqual((await w.h.exitForFactionChange('h3', 'honey_badgers')).plan, 'none', 'idempotent');
    });
    await test('faction switch: Leader with Officers hands off to the earliest-appointed Officer', async function () {
        const w = world(hornets(4));
        const gid = await makeGuild(w, 'h0');
        for (let i = 1; i < 4; i++) await addMember(w, gid, 'h0', 'h' + i);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h3' });
        w.tick(1000);
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        w.store['users/h0'].faction = 'honey_badgers';
        const out = await w.h.exitForFactionChange('h0', 'honey_badgers');
        assert.strictEqual(out.plan, 'handoff');
        assert.strictEqual(w.seat('h3').role, 'leader');
        assert.strictEqual(w.member(gid, 'h3').role, 'leader');
        assert.strictEqual(w.seat('h1').role, 'officer');
        assert.strictEqual(w.guild(gid).officerCount, 1);
        assert.strictEqual(w.guild(gid).memberCount, 3);
        assert.strictEqual(w.guild(gid).leaderName, 'hname3');
        assert.ok(!w.seat('h0'));
    });
    await test('faction switch: Leader with no Officers closes the guild; profile removal too', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        const out = await w.h.exitForFactionChange('h0', 'honey_badgers');
        assert.strictEqual(out.plan, 'closed');
        assert.ok(!w.seat('h0') && !w.seat('h1'));
        const g2 = await makeGuild(w, 'h2', 'Other Hive');
        assert.strictEqual((await w.h.exitForFactionChange('h2', '')).plan, 'closed');
        assert.strictEqual(w.guild(g2).status, 'closed');
    });
    await test('faction switch: pending invites and requests drop; stale seats are refused until cleanup', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await w.call('h1', { action: 'request', guildId: gid });
        await w.call('h0', { action: 'invite', guildId: gid, username: 'hname2' });
        await w.h.exitForFactionChange('h1', 'honey_badgers');
        await w.h.exitForFactionChange('h2', 'honey_badgers');
        assert.strictEqual(w.keys('guild_invites/').length + w.keys('guild_requests/').length, 0);
        await addMember(w, gid, 'h0', 'h1');
        w.store['users/h1'].faction = 'honey_badgers';
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'hi' }), 'failed-precondition', /being updated/);
    });
    await test('factionChangeFromEvent: only a real faction change or a removed profile', function () {
        function snap(d) { return { exists: !!d, data: function () { return d; } }; }
        function ev(b, a) { return { params: { uid: 'u1' }, data: { before: snap(b), after: snap(a) } }; }
        assert.strictEqual(guildsLib.factionChangeFromEvent(ev({ faction: 'cyber_hornets', xp: 1 }, { faction: 'cyber_hornets', xp: 2 })), null);
        assert.strictEqual(guildsLib.factionChangeFromEvent(ev(null, { faction: 'cyber_hornets' })), null);
        assert.strictEqual(guildsLib.factionChangeFromEvent(ev({}, { faction: 'cyber_hornets' })), null);
        assert.deepStrictEqual(guildsLib.factionChangeFromEvent(ev({ faction: 'cyber_hornets' }, { faction: 'honey_badgers' })), { uid: 'u1', newFaction: 'honey_badgers' });
        assert.deepStrictEqual(guildsLib.factionChangeFromEvent(ev({ faction: 'cyber_hornets' }, null)), { uid: 'u1', newFaction: '' });
        assert.deepStrictEqual(guildsLib.factionChangeFromEvent(ev({ faction: 'cyber_hornets' }, { faction: '' })), { uid: 'u1', newFaction: '' });
    });

    // ---------- guild chat ----------
    await test('chat: members only, profanity masked, seed/hate/scam/links refused, rate limited', async function () {
        const w = world(Object.assign(hornets(3), { b: user('B', 'honey_badgers') }));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        const ok = await w.call('h1', { action: 'send', guildId: gid, text: '  gm guild  ' });
        const msg = w.store['guilds/' + gid + '/messages/' + ok.id];
        assert.deepStrictEqual([msg.uid, msg.name, msg.role, msg.text], ['h1', 'hname1', 'member', 'gm guild']);
        const masked = await w.call('h1', { action: 'send', guildId: gid, text: 'this is shit' });
        assert.strictEqual(w.store['guilds/' + gid + '/messages/' + masked.id].text, 'this is s***');
        await rejects(w.call('h2', { action: 'send', guildId: gid, text: 'let me in' }), 'permission-denied');
        await rejects(w.call('b', { action: 'send', guildId: gid, text: 'hi' }), 'permission-denied');
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: SEED }), 'failed-precondition', /seed phrase/);
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'kill yourself' }), 'invalid-argument');
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'double your bitcoin here' }), 'invalid-argument');
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'see https://evil.example' }), 'invalid-argument');
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'x'.repeat(281) }), 'invalid-argument');
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: '\u200B \u202E' }), 'invalid-argument');
        for (let i = 0; i < 6; i++) await w.call('h1', { action: 'send', guildId: gid, text: 'msg ' + i });
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'one too many' }), 'resource-exhausted');
        w.tick(61000);
        await w.call('h1', { action: 'send', guildId: gid, text: 'back again' });
        w.store['account_locks/h1'] = { locked: true };
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'locked now' }), 'permission-denied', /locked/);
        await w.call('h0', { action: 'kick', guildId: gid, uid: 'h1' });
        delete w.store['account_locks/h1'];
        await rejects(w.call('h1', { action: 'send', guildId: gid, text: 'still here?' }), 'permission-denied');
    });
    await test('nextLeader and planRate are deterministic', function () {
        const pick = guildsLib.nextLeader([
            { uid: 'L', role: 'leader' }, { uid: 'b', role: 'officer', officerSince: 5 }, { uid: 'a', role: 'officer', officerSince: 5 }, { uid: 'c', role: 'officer', officerSince: 9 },
        ], 'L');
        assert.strictEqual(pick.uid, 'a');
        assert.strictEqual(guildsLib.nextLeader([{ uid: 'L', role: 'leader' }, { uid: 'm', role: 'member' }], 'L'), null);
        assert.strictEqual(guildsLib.planRate({ windowStartMs: 100, count: 2 }, 150, 2, 100).ok, false);
        assert.strictEqual(guildsLib.planRate({ windowStartMs: 100, count: 2 }, 200, 2, 100).ok, true);
    });

    // ---------- wiring ----------
    await test('wiring: one App Check callable bound in the module, two triggers, seed guard channel', function () {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        const mod = fs.readFileSync(path.join(root, 'functions/src/guilds.js'), 'utf8');
        assert.ok(idx.indexOf('exports.guildAction = guildFns.guildAction;') !== -1);
        assert.ok(/exports\.onGuildChatSeedGuard = onDocumentCreated\(\{ document: 'guilds\/\{guildId\}\/messages\/\{msgId\}'/.test(idx));
        assert.ok(/exports\.onUserGuildFactionChange = onDocumentWritten\(\{ document: 'users\/\{uid\}'/.test(idx));
        assert.ok(idx.indexOf("channel: 'guild_chat'") !== -1);
        assert.ok(mod.indexOf('const opts = { enforceAppCheck: true, timeoutSeconds: 30 };') !== -1);
        assert.ok(mod.indexOf('guildAction: functionsV1.runWith(opts).https.onCall(handlers.guildAction)') !== -1);
        const guildBlock = idx.slice(idx.indexOf('const guildsLib'), idx.indexOf('exports.guildAction'));
        assert.ok(guildBlock.indexOf('secrets') === -1 && guildBlock.indexOf('serviceAccount') === -1, 'binds no secrets, no new service account');
        const sa = require('../functions/src/runtimeServiceAccounts.js');
        const saSrc = fs.readFileSync(path.join(root, 'functions/src/runtimeServiceAccounts.js'), 'utf8');
        assert.ok(saSrc.indexOf('guild') === -1, 'no runtime SA manifest change');
        assert.ok(sa);
        const lock = require('../functions/src/accountLock');
        assert.deepStrictEqual(lock.SCAN_FIELDS.guild_chat, ['text']);
        assert.deepStrictEqual(lock.WINDOW_FIELDS.guild_chat, ['text']);
        const ranking = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');
        const chunk = ranking.slice(ranking.indexOf('var APP_CHECK_CALLABLES'), ranking.indexOf('function _mfaFailure'));
        assert.ok(chunk.indexOf('guildAction: 1,') !== -1);
    });
    await test('client: guilds.js renders player text with textContent only; index.html and 404.html match', function () {
        const js = fs.readFileSync(path.join(root, 'guilds.js'), 'utf8');
        assert.strictEqual(js.indexOf('innerHTML'), -1);
        assert.strictEqual(js.indexOf('insertAdjacentHTML'), -1);
        assert.strictEqual(js.indexOf('document.write'), -1);
        assert.ok(/\.set\(|\.add\(|\.update\(|\.delete\(/.test(js.replace(/st\.unsubs|unsubs/g, '')) === false, 'no direct Firestore writes');
        assert.ok(js.indexOf("httpsCallable('guildAction')") !== -1);
        assert.ok(js.indexOf("translate: 'no'") !== -1 && js.indexOf("class: 'notranslate'") !== -1);
        const a = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
        const b = fs.readFileSync(path.join(root, '404.html'), 'utf8');
        assert.strictEqual(a, b);
        assert.ok(a.indexOf('<script src="/guilds.js?v=') !== -1);
        const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
        assert.ok(quests.indexOf('<div id="bqGuildsRoot"></div>') !== -1);
        assert.ok(quests.indexOf("window.bqGuilds.mount('bqGuildsRoot')") !== -1);
        // Client SYMBOLS match the server allowlist.
        const m = js.match(/var SYMBOLS = (\[[\s\S]*?\]);/);
        assert.deepStrictEqual(Function('return ' + m[1])(), guildsLib.SYMBOLS.slice());
    });
    await test('client: preview hosts fail closed on live mirrors', function () {
        const vm = require('vm');
        const js = fs.readFileSync(path.join(root, 'guilds.js'), 'utf8');
        function hostOk(h) {
            const sb = { location: { hostname: h }, window: {}, document: {}, Date: Date };
            sb.window = sb;
            vm.createContext(sb);
            vm.runInContext(js, sb);
            return sb.bqGuilds._previewHost();
        }
        ['bitcoineducation.quest', 'bitcoin-quest.pages.dev', 'x.bitcoin-quest.pages.dev', 'bitcoinquest.app', 'evil-bq-staging.pages.dev'].forEach(function (h) { assert.strictEqual(hostOk(h), false, h); });
        ['localhost'].forEach(function (h) { assert.strictEqual(hostOk(h), true, h); });
        // Staging hostnames alone no longer unlock the preview; the staging build flag does.
        ['dev.bitcoineducation.quest', 'bq-staging.pages.dev', 'abc.bq-staging.pages.dev', 'bitcoin-quest-staging.web.app'].forEach(function (h) { assert.strictEqual(hostOk(h), false, h); });
        const js2 = js;
        const sb = { location: { hostname: 'dev.bitcoineducation.quest' }, document: {}, Date: Date, BQ_STAGING_BUILD: true };
        sb.window = sb;
        vm.createContext(sb);
        vm.runInContext(js2, sb);
        assert.strictEqual(sb.bqGuilds._previewHost(), true, 'staging build flag');
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
}

main().catch(function (e) { console.error(e); process.exit(1); });
