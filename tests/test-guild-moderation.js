#!/usr/bin/env node
'use strict';
// Guild moderation (Phil's Dec 23 rules): report a guild, moderator hide and
// unhide, blocked guild names, audit of detail changes, guild chat message
// reports and removals, and kid accounts posting in guild chat.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const guildsLib = require('../functions/src/guilds');
const alerts = require('../functions/src/reportAlerts');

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

const ADMIN = { admin: true };
function rows(w, prefix) { return w.keys(prefix).map(function (k) { return Object.assign({ _id: k.slice(prefix.length) }, w.store[k]); }); }
async function send(w, uid, text) { return w.call(uid, { action: 'send', guildId: w.seat(uid).guildId, text: text }); }
function msgs(w, gid) { return rows(w, 'guilds/' + gid + '/messages/'); }

async function main() {
    await test('blocked names: mod, bitcoin quest, 603btc and variants are refused on create; Modern stays allowed', async function () {
        const bad = ['mod', 'MOD', 'M.O.D', 'm o d', 'm0d', 'Mods', 'The Mods', 'Bitcoin Quest', 'bitcoin quest', 'BITCOIN-QUEST',
            'b1tc0in quest', 'BitcoinQuest', '603BTC', '603 btc', '6O3BTC', 'Official 603btc'];
        bad.forEach(function (n) { assert.strictEqual(guildsLib.validateName(n).ok, false, n); });
        ['Modern Art', 'Hive Mind', 'model', 'Modest'].forEach(function (n) { assert.strictEqual(guildsLib.validateName(n).ok, true, n); });
        const w = world(hornets(2));
        await rejects(w.call('h0', { action: 'create', name: 'Bitcoin Quest', symbol: SYMBOL, description: '' }), 'invalid-argument', /isn't available/);
        assert.strictEqual(w.keys('guilds/').length, 0);
    });

    await test('blocked names: rename through edit is refused on the server too', async function () {
        const w = world(hornets(1));
        const gid = await makeGuild(w, 'h0');
        await rejects(w.call('h0', { action: 'edit', guildId: gid, name: 'M0D Squad' }), 'invalid-argument', /isn't available/);
        await rejects(w.call('h0', { action: 'edit', guildId: gid, name: '603btc crew' }), 'invalid-argument');
        assert.strictEqual(w.guild(gid).name, 'Hive Mind');
    });

    await test('audit: Leader and Officer edits record who, role, old/new and when; no-op edits write nothing', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await addMember(w, gid, 'h0', 'h2');
        await w.call('h0', { action: 'edit', guildId: gid, name: 'Honey Vault', description: 'New words' });
        await w.call('h1', { action: 'edit', guildId: gid, symbol: guildsLib.SYMBOLS[3] });
        await w.call('h1', { action: 'edit', guildId: gid, symbol: guildsLib.SYMBOLS[3] });
        await rejects(w.call('h2', { action: 'edit', guildId: gid, description: 'member' }), 'permission-denied');
        const a = rows(w, 'guild_audit/');
        assert.strictEqual(a.length, 2);
        const lead = a.filter(function (r) { return r.role === 'leader'; })[0];
        const off = a.filter(function (r) { return r.role === 'officer'; })[0];
        assert.strictEqual(lead.uid, 'h0');
        assert.deepStrictEqual(lead.changes.name, { old: 'Hive Mind', new: 'Honey Vault' });
        assert.deepStrictEqual(lead.changes.description, { old: 'Stack and learn.', new: 'New words' });
        assert.strictEqual(typeof lead.atMs, 'number');
        assert.strictEqual(off.uid, 'h1');
        assert.deepStrictEqual(off.changes.symbol, { old: SYMBOL, new: guildsLib.SYMBOLS[3] });
        assert.strictEqual(w.guild(gid).name, 'Honey Vault');
        assert.ok(w.store['guild_names/cyber_hornets__honeyvauit']);
        assert.ok(!w.store['guild_names/cyber_hornets__hivemind']);
    });

    await test('hide/unhide: admin only; placeholder on card and invite copies; originals restored', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0', 'Rough Name');
        await w.call('h0', { action: 'invite', guildId: gid, username: 'hname1' });
        await rejects(w.call('h0', { action: 'hide', guildId: gid }), 'permission-denied');
        await w.call('adm', { action: 'hide', guildId: gid }, ADMIN);
        const g = w.guild(gid);
        assert.strictEqual(g.hidden, true);
        assert.strictEqual(g.name, 'Guild under review');
        assert.strictEqual(g.description, '');
        assert.strictEqual(w.store['guild_moderation/' + gid].name, 'Rough Name');
        assert.strictEqual(w.store['guild_invites/' + gid + '__h1'].guildName, 'Guild under review');
        await w.call('adm', { action: 'hide', guildId: gid }, ADMIN);
        await rejects(w.call('h2', { action: 'unhide', guildId: gid }), 'permission-denied');
        // Staff edit while hidden changes the saved original only.
        await w.call('h0', { action: 'edit', guildId: gid, name: 'Clean Name' });
        assert.strictEqual(w.guild(gid).name, 'Guild under review');
        assert.strictEqual(w.store['guild_moderation/' + gid].name, 'Clean Name');
        await w.call('adm', { action: 'unhide', guildId: gid }, ADMIN);
        const g2 = w.guild(gid);
        assert.strictEqual(g2.hidden, false);
        assert.strictEqual(g2.name, 'Clean Name');
        assert.strictEqual(g2.description, 'Stack and learn.');
        assert.strictEqual(g2.symbol, SYMBOL);
        assert.strictEqual(w.store['guild_invites/' + gid + '__h1'].guildName, 'Clean Name');
        assert.ok(!w.store['guild_moderation/' + gid]);
    });

    await test('report guild: goes to the reports collection with field and reason; rate limited at 10 per hour', async function () {
        const w = world(hornets(2));
        const gid = await makeGuild(w, 'h0');
        await rejects(w.call('h1', { action: 'reportGuild', guildId: gid, field: 'leader', reason: 'spam' }), 'invalid-argument');
        await rejects(w.call('h1', { action: 'reportGuild', guildId: gid, field: 'name', reason: 'nope' }), 'invalid-argument');
        const out = await w.call('h1', { action: 'reportGuild', guildId: gid, field: 'name', reason: 'impersonation', note: 'odd' });
        assert.strictEqual(out.reported, true);
        const r = rows(w, 'reports/');
        assert.strictEqual(r.length, 1);
        assert.strictEqual(r[0].source, 'guild');
        assert.strictEqual(r[0].guildField, 'name');
        assert.strictEqual(r[0].serverWritten, true);
        assert.strictEqual(r[0].reporterUid, 'h1');
        assert.strictEqual(r[0].status, 'pending');
        assert.strictEqual(rows(w, 'admin_notifications/').length, 1);
        // Different targets each time, since the same target is deduped for 24 hours.
        const others = [];
        for (let i = 2; i < 12; i++) {
            w.store['users/L' + i] = user('lead' + i, 'cyber_hornets');
            others.push(await makeGuild(w, 'L' + i, 'Vault Number ' + ['Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven'][i - 2]));
        }
        for (let i = 0; i < 9; i++) await w.call('h1', { action: 'reportGuild', guildId: others[i], field: 'symbol', reason: 'other' });
        await rejects(w.call('h1', { action: 'reportGuild', guildId: others[9], field: 'symbol', reason: 'other' }), 'resource-exhausted');
        assert.strictEqual(rows(w, 'reports/').length, 10);
    });

    await test('guild chat report: members only, not own message; stores message text and context', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        const m = await send(w, 'h0', 'buy my thing');
        await rejects(w.call('h0', { action: 'reportMessage', guildId: gid, msgId: m.id, reason: 'spam' }), 'invalid-argument', /own/);
        await rejects(w.call('h2', { action: 'reportMessage', guildId: gid, msgId: m.id, reason: 'spam' }), 'permission-denied');
        await w.call('h1', { action: 'reportMessage', guildId: gid, msgId: m.id, reason: 'spam' });
        const r = rows(w, 'reports/')[0];
        assert.strictEqual(r.source, 'guild_chat');
        assert.strictEqual(r.messageText, 'buy my thing');
        assert.strictEqual(r.reportedUid, 'h0');
    });

    await test('guild chat delete: author, Leader or Officer; member cannot remove others; admin copy with expireAt', async function () {
        const w = world(hornets(4));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await addMember(w, gid, 'h0', 'h2');
        await addMember(w, gid, 'h0', 'h3');
        const a = await send(w, 'h2', 'hello');
        const b = await send(w, 'h3', 'yo');
        const c = await send(w, 'h2', 'mine');
        await rejects(w.call('h3', { action: 'deleteMessage', guildId: gid, msgId: a.id }), 'permission-denied');
        await w.call('h1', { action: 'deleteMessage', guildId: gid, msgId: a.id, reason: 'spam' });
        await w.call('h0', { action: 'deleteMessage', guildId: gid, msgId: b.id });
        await w.call('h2', { action: 'deleteMessage', guildId: gid, msgId: c.id });
        assert.strictEqual(msgs(w, gid).length, 0);
        const copies = rows(w, 'guild_chat_deleted/');
        assert.strictEqual(copies.length, 3);
        const ca = w.store['guild_chat_deleted/' + gid + '__' + a.id];
        assert.strictEqual(ca.text, 'hello');
        assert.strictEqual(ca.removedByRole, 'officer');
        assert.strictEqual(ca.reason, 'spam');
        assert.ok(ca.expireAt);
        assert.strictEqual(w.store['guild_chat_deleted/' + gid + '__' + c.id].removedByRole, 'author');
    });

    await test('kid accounts can post in guild chat', async function () {
        const users = hornets(2);
        users.h1.kidsAccount = true; users.h1.isKid = true; users.h1.ageGroup = 'kid';
        const w = world(users);
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await send(w, 'h1', 'hi guild');
        assert.strictEqual(msgs(w, gid).length, 1);
    });

    await test('client: guilds.js masks hidden guilds, has Report buttons, no innerHTML, no em-dash', function () {
        const js = fs.readFileSync(path.join(root, 'guilds.js'), 'utf8');
        assert.ok(js.indexOf('Guild under review') !== -1);
        assert.ok(js.indexOf("'reportGuild'") !== -1 && js.indexOf("'reportMessage'") !== -1 && js.indexOf("'deleteMessage'") !== -1);
        assert.strictEqual(js.indexOf('innerHTML'), -1);
        assert.strictEqual(js.indexOf('\u2014'), -1);
        const fc = fs.readFileSync(path.join(root, 'faction-chat.js'), 'utf8');
        assert.ok(fc.indexOf("call('report', { faction: st.faction") !== -1);
    });

    await test('alert email: snippet about 80 chars, masked ids, admin link', function () {
        const mail = alerts.buildAlertEmail({ source: 'guild_chat', reason: 'spam', messageText: 'x'.repeat(200) + ' bob@example.com', reporterUid: 'reporter12345', reportedUid: 'reported12345' }, 'report12345');
        assert.strictEqual(mail.to, 'info.603btc@gmail.com');
        assert.ok(mail.text.indexOf('reporter12345') === -1 && mail.text.indexOf('reported12345') === -1 && mail.text.indexOf('report12345') === -1);
        assert.ok(mail.text.indexOf('Admin queue: https://console.firebase.google.com/project/bitcoin-education-archive/firestore/databases/-default-/data/~2Freports') !== -1);
        const snip = mail.text.split('Snippet: ')[1].split('\n')[0];
        assert.ok(snip.length <= 83, 'snippet ' + snip.length);
    });

    await test('L1 blocked names: punctuation such as ! cannot hide mod; Modern stays allowed', function () {
        ['mod!', 'Mod!', 'M0D!', 'mods!', 'mod!s', 'Mod! Squad', 'bitcoin!quest', '603!btc'].forEach(function (n) {
            assert.strictEqual(guildsLib.validateName(n).ok, false, n);
        });
        ['Modern', 'Modern Art', 'model', 'Modest'].forEach(function (n) { assert.strictEqual(guildsLib.validateName(n).ok, true, n); });
    });

    await test('M2 guild chat delete: an Officer cannot remove the Leader message; the Leader and the author can', async function () {
        const w = world(hornets(4));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await w.call('h0', { action: 'promote', guildId: gid, uid: 'h1' });
        await addMember(w, gid, 'h0', 'h2');
        const lead = await send(w, 'h0', 'leader note');
        await rejects(w.call('h1', { action: 'deleteMessage', guildId: gid, msgId: lead.id }), 'permission-denied', /Leader/);
        assert.strictEqual(msgs(w, gid).length, 1);
        await w.call('h0', { action: 'deleteMessage', guildId: gid, msgId: lead.id });
        assert.strictEqual(msgs(w, gid).length, 0);
        // A Leader who steps down can still remove their own earlier message.
        const own = await send(w, 'h0', 'leader again');
        await w.call('h0', { action: 'handoff', guildId: gid, uid: 'h1' });
        await w.call('h0', { action: 'deleteMessage', guildId: gid, msgId: own.id });
        assert.strictEqual(msgs(w, gid).length, 0);
    });

    await test('L5 hide and unhide write guild_audit rows with the admin uid and time', async function () {
        const w = world(hornets(1));
        const gid = await makeGuild(w, 'h0', 'Audit Me');
        await w.call('adm1', { action: 'hide', guildId: gid }, ADMIN);
        await w.call('adm1', { action: 'unhide', guildId: gid }, ADMIN);
        const a = rows(w, 'guild_audit/');
        assert.deepStrictEqual(a.map(function (r) { return r.action; }).sort(), ['hide', 'unhide']);
        a.forEach(function (r) { assert.strictEqual(r.uid, 'adm1'); assert.strictEqual(typeof r.atMs, 'number'); assert.strictEqual(r.guildId, gid); });
    });

    await test('L6 unhide: a saved name taken meanwhile is not restored; symbol and description are', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0', 'Old Name');
        await w.call('adm1', { action: 'hide', guildId: gid }, ADMIN);
        await w.call('h0', { action: 'edit', guildId: gid, name: 'Fresh Name', symbol: guildsLib.SYMBOLS[2] });
        // The rename while hidden released "Old Name"; here another guild takes "Fresh Name".
        const key = 'guild_names/cyber_hornets__' + require('../functions/src/reservedNames').foldName('Fresh Name');
        delete w.store[key];
        w.store[key] = { guildId: 'otherguild', faction: 'cyber_hornets' };
        const out = await w.call('adm1', { action: 'unhide', guildId: gid }, ADMIN);
        const g = w.guild(gid);
        assert.strictEqual(g.hidden, false);
        assert.strictEqual(g.name, 'Guild under review');
        assert.strictEqual(g.symbol, guildsLib.SYMBOLS[2]);
        assert.strictEqual(g.description, 'Stack and learn.');
        assert.strictEqual(out.nameKept, true);
        assert.ok(/another guild/.test(out.message));
        assert.strictEqual(w.store[key].guildId, 'otherguild');
        assert.strictEqual(rows(w, 'guild_audit/').filter(function (r) { return r.action === 'unhide' && r.nameKept === true; }).length, 1);
    });

    await test('L2 dedupe: the same reporter and guild field or message within 24 hours is refused with Already reported', async function () {
        const w = world(hornets(3));
        const gid = await makeGuild(w, 'h0');
        await addMember(w, gid, 'h0', 'h1');
        await w.call('h1', { action: 'reportGuild', guildId: gid, field: 'name', reason: 'spam' });
        await rejects(w.call('h1', { action: 'reportGuild', guildId: gid, field: 'name', reason: 'spam' }), 'already-exists', /Already reported/);
        await w.call('h1', { action: 'reportGuild', guildId: gid, field: 'symbol', reason: 'spam' });
        const m = await send(w, 'h0', 'hello there');
        await w.call('h1', { action: 'reportMessage', guildId: gid, msgId: m.id, reason: 'spam' });
        await rejects(w.call('h1', { action: 'reportMessage', guildId: gid, msgId: m.id, reason: 'spam' }), 'already-exists', /Already reported/);
        assert.strictEqual(rows(w, 'reports/').length, 3);
        w.tick(24 * 60 * 60 * 1000 + 1000);
        await w.call('h1', { action: 'reportGuild', guildId: gid, field: 'name', reason: 'spam' });
        assert.strictEqual(rows(w, 'reports/').length, 4);
    });

    await test('M1a profile report: server action, 10 per day cap, dedupe per reporter and profile, works before launch', async function () {
        const users = hornets(3);
        users.t1 = user('target one', 'honey_badgers');
        const w = world(users, { now: guildsLib.LAUNCH_MS - 2 * 24 * 60 * 60 * 1000 });
        const out = await w.call('h0', { action: 'reportProfile', reportedUid: 't1', reason: 'spam' });
        assert.strictEqual(out.reported, true);
        const r = rows(w, 'reports/');
        assert.strictEqual(r.length, 1);
        assert.strictEqual(r[0].reporterUid, 'h0');
        assert.strictEqual(r[0].reportedUid, 't1');
        assert.strictEqual(r[0].reportedName, 'target one');
        assert.strictEqual(r[0].status, 'pending');
        assert.strictEqual(r[0].serverWritten, true);
        await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 't1', reason: 'scam' }), 'already-exists', /Already reported/);
        await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 'h0', reason: 'spam' }), 'invalid-argument');
        await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 't1', reason: 'nope' }), 'invalid-argument');
        await rejects(w.h.guildAction({ action: 'reportProfile', reportedUid: 't1', reason: 'spam' }, {}), 'unauthenticated');
        // Daily cap: 10 a day across hours.
        const w2 = world(users);
        for (let i = 0; i < 10; i++) {
            const t = 'tg' + i;
            w2.store['users/' + t] = user('t' + i, 'honey_badgers');
            await w2.call('h0', { action: 'reportProfile', reportedUid: t, reason: 'spam' });
            if (i === 4) w2.tick(61 * 60 * 1000);
        }
        w2.store['users/tgX'] = user('tx', 'honey_badgers');
        w2.tick(61 * 60 * 1000);
        await rejects(w2.call('h0', { action: 'reportProfile', reportedUid: 'tgX', reason: 'spam' }), 'resource-exhausted');
        assert.strictEqual(rows(w2, 'reports/').length, 10);
        w2.tick(24 * 60 * 60 * 1000);
        await w2.call('h0', { action: 'reportProfile', reportedUid: 'tgX', reason: 'spam' });
        assert.strictEqual(rows(w2, 'reports/').length, 11);
    });

    await test('profile report writes an admin notification with the same shape as other reports', async function () {
        const users = hornets(2);
        const w = world(users);
        const out = await w.call('h0', { action: 'reportProfile', reportedUid: 'h1', reason: 'harassment' });
        const n = rows(w, 'admin_notifications/');
        assert.strictEqual(n.length, 1);
        assert.deepStrictEqual(Object.keys(n[0]).filter(function (k) { return k !== '_id'; }).sort(), ['createdAt', 'read', 'reportId', 'text', 'type'].sort());
        assert.strictEqual(n[0].type, 'profile_report');
        assert.strictEqual(n[0].text, 'A player profile was reported (harassment).');
        assert.strictEqual(n[0].reportId, out.reportId);
        assert.strictEqual(n[0].read, false);
        assert.deepStrictEqual(n[0].createdAt, w.store['reports/' + out.reportId].createdAt);
        await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 'h1', reason: 'spam' }), 'already-exists');
        assert.strictEqual(rows(w, 'admin_notifications/').length, 1);
    });

    await test('profile report for a missing player is refused with one generic message and writes no report', async function () {
        const users = hornets(2);
        const w = world(users);
        delete w.store['users/h1'];
        const messages = [];
        for (const target of ['h1', 'neverExisted', '.', '..', '__reserved__']) {
            const e = await rejects(w.call('h0', { action: 'reportProfile', reportedUid: target, reason: 'spam' }), 'failed-precondition');
            messages.push(e.message);
        }
        assert.deepStrictEqual(Array.from(new Set(messages)), ['This report could not be submitted. Please try again later.']);
        assert.strictEqual(rows(w, 'reports/').length, 0);
        assert.strictEqual(rows(w, 'admin_notifications/').length, 0);
        assert.strictEqual(rows(w, 'report_dedupe/').length, 0);
        // Refused attempts still count toward the shared limit.
        for (let i = 0; i < 5; i++) await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 'missing' + i, reason: 'spam' }), 'failed-precondition');
        w.store['users/h1'] = user('back', 'cyber_hornets');
        await rejects(w.call('h0', { action: 'reportProfile', reportedUid: 'h1', reason: 'spam' }), 'resource-exhausted');
        w.tick(24 * 60 * 60 * 1000 + 1000);
        const ok = await w.call('h0', { action: 'reportProfile', reportedUid: 'h1', reason: 'spam' });
        assert.strictEqual(ok.reported, true);
    });

    await test('M1a client and rules: profile reports go through guildAction; clients cannot create reports', function () {
        ['messaging.js', 'bundle.src.js'].forEach(function (f) {
            const js = fs.readFileSync(path.join(root, f), 'utf8');
            assert.strictEqual(js.indexOf("db.collection('reports').add("), -1, f);
            assert.ok(js.indexOf("action: 'reportProfile'") !== -1, f);
        });
        const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
        const block = rules.slice(rules.indexOf('match /reports/{reportId} {'), rules.indexOf('match /report_dedupe/'));
        assert.ok(block.indexOf('allow create, update, delete: if false;') !== -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
}

main().catch(function (e) { console.error(e); process.exit(1); });
