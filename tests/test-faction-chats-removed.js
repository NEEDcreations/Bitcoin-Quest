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
    // Officer picks need level 10+ (server points) and a verified email.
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
        db: mem.db,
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

    async function replyWithChangeAfterSave(w, orig, change) {
        const run = w.db.runTransaction;
        let changed = false;
        let replyId = '';
        w.db.runTransaction = async function (fn) {
            let created = '';
            const out = await run.call(w.db, function (t) {
                created = '';
                return fn(Object.assign({}, t, {
                    create: function (ref, data) {
                        if (data && data.replyTo === orig) created = ref.id;
                        return t.create(ref, data);
                    },
                }));
            });
            if (created && !changed) {
                changed = true;
                replyId = created;
                change(replyId);
            }
            return out;
        };
        try {
            const out = await w.act(ctx('off1Hornet'), { action: 'send', faction: HB, text: 'my reply', replyTo: orig });
            assert.ok(changed, 'reply saved');
            return out.id;
        } finally {
            w.db.runTransaction = run;
        }
    }

    for (const state of ['deleted', 'blocked']) {
        await test('reply quote is labelled when the original is ' + state + ' right after the reply saves', async function () {
            const w = world();
            const orig = await post(w, 'memHornet1', HB, 'original words');
            const key = 'faction_chats/' + HB + '/messages/' + orig;
            const id = await replyWithChangeAfterSave(w, orig, function () {
                if (state === 'deleted') delete w.store[key];
                else w.store[key].seedBlocked = true;
            });
            const q = w.store['faction_chats/' + HB + '/messages/' + id];
            assert.strictEqual(q.text, 'my reply');
            assert.strictEqual(q.replyTo, orig);
            assert.strictEqual(q.replyToText, '[removed]');
            assert.strictEqual(q.replyToName, '[removed]');
        });
    }

    await test('reply keeps its quote while the original exists, and a removed reply is not recreated', async function () {
        const w = world();
        const orig = await post(w, 'memHornet1', HB, 'original words');
        const kept = await replyWithChangeAfterSave(w, orig, function () {});
        const q = w.store['faction_chats/' + HB + '/messages/' + kept];
        assert.strictEqual(q.replyToText, 'original words');
        assert.strictEqual(q.replyToName, 'MemberHornet');
        const gone = await replyWithChangeAfterSave(w, orig, function (id) {
            delete w.store['faction_chats/' + HB + '/messages/' + orig];
            delete w.store['faction_chats/' + HB + '/messages/' + id];
        });
        assert.strictEqual(w.store['faction_chats/' + HB + '/messages/' + gone], undefined);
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

    await test('Leaders keep the other checks only: a level 9 player with no verified email can be Leader, but not Officer', async function () {
        const w = world({ people: Object.assign({}, people, { lowUnver001: { username: 'LowUnverified', faction: HB, points: 2140 } }), unverified: ['lowUnver001', 'unver0000001'] });
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'lowUnver001' });
        assert.strictEqual(w.store['faction_leadership/' + HB + '__2027-01'].leaderUid, 'lowUnver001');
        await rejects(w.act(ctx('lowUnver001'), { action: 'setOfficers', uids: ['lvlNine0001', 'off1Hornet'] }), 'failed-precondition', /level 10/);
        await rejects(w.act(adminCtx(), { action: 'addOfficer', faction: HB, uid: 'lvlNine0001' }), 'failed-precondition', /level 10/);
        await rejects(w.act(adminCtx(), { action: 'setOfficers', faction: HB, uids: ['unver0000001', 'off1Hornet'] }), 'failed-precondition', /verified email/);
        await rejects(w.act(adminCtx(), { action: 'addOfficer', faction: HB, uid: 'unver0000001' }), 'failed-precondition', /verified email/);
        // Leaders still need the other checks.
        w.store['users/lowUnver001'].faction = BG;
        await rejects(w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'lowUnver001' }), 'failed-precondition', /not in this faction/);
    });

    // ---------- admin Leader panel ----------
    const DEC31_8PM = Date.UTC(2027, 0, 1, 1, 0, 0);   // Dec 31, 2026 8:00 PM ET (after the 7 PM ET reset)
    const JAN1_1AM = Date.UTC(2027, 0, 1, 6, 0, 0);    // Jan 1, 2027 1:00 AM ET
    function row(uid, name, xp, extra) { return Object.assign({ uid: uid, name: name, monthlyXP: xp, faction: HB, qualifies: true, banned: false, locked: false, ghostMode: false }, extra || {}); }
    function panelWorld(opts) {
        const o = opts || {};
        const people2 = {
            topNever001: { username: 'NeverPosted', faction: HB, points: 100 },
            topBanned01: { username: 'TopBanned', faction: HB, points: 9000, banned: true },
            topLeft0001: { username: 'TopLeft', faction: BG, points: 9000 },
            topGhost001: { username: 'TopGhost', faction: HB, points: 8000 },
        };
        const seed = {};
        if (o.save !== false) {
            seed['faction_month_top/2026-M12'] = { periodKey: '2026-M12', savedAt: 1, factions: {
                cyber_hornets: o.hornets || [row('topBanned01', 'TopBanned', 500), row('topLeft0001', 'TopLeft', 400), row('topNever001', 'NeverPosted', 300, { ghostMode: !!o.ghost }), row('leadHornet', 'LeadHornet', 200)],
                honey_badgers: o.badgers || [row('leadBadger', 'LeadBadger', 700, { faction: BG })],
            } };
        }
        return world({ now: o.now || DEC31_8PM, people: people2, seed: seed, unverified: ['topNever001'] });
    }
    function jan(out) { return out.months.filter(function (m) { return m.month === '2027-01'; })[0]; }

    await test('Leader panel: December save offered for January before midnight ET on Jan 1 (Dec 31 evening)', async function () {
        const w = panelWorld();
        const out = await w.act(adminCtx(), { action: 'leaderCandidates' });
        assert.deepStrictEqual(out.months.map(function (m) { return m.month; }), ['2026-12', '2027-01']);
        const j = jan(out);
        assert.strictEqual(j.periodKey, '2026-M12');
        assert.strictEqual(j.saved, true);
        assert.strictEqual(j.factions[HB].pick.uid, 'topNever001', 'never posted player offered');
        assert.strictEqual(j.factions[BG].pick.uid, 'leadBadger');
    });

    await test('Leader panel: same December save offered for January after midnight ET on Jan 1', async function () {
        const w = panelWorld({ now: JAN1_1AM });
        const out = await w.act(adminCtx(), { action: 'leaderCandidates' });
        assert.deepStrictEqual(out.months.map(function (m) { return m.month; }), ['2027-01', '2027-02']);
        assert.strictEqual(jan(out).periodKey, '2026-M12');
        assert.strictEqual(jan(out).factions[HB].pick.uid, 'topNever001');
    });

    await test('Leader panel: skips show why; level and email are info only; ghost mode shown to admin', async function () {
        const w = panelWorld({ ghost: true });
        const f = jan(await w.act(adminCtx(), { action: 'leaderCandidates' })).factions[HB];
        assert.deepStrictEqual(f.skipped.map(function (x) { return x.reason; }), ['banned', 'left the faction']);
        assert.strictEqual(f.pick.rank, 3);
        assert.strictEqual(f.pick.ghostMode, true);
        assert.strictEqual(f.pick.level, 2);
        assert.strictEqual(f.pick.emailVerified, false);
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: f.pick.uid, month: '2027-01' });
        assert.strictEqual(w.store['faction_leadership/' + HB + '__2027-01'].leaderUid, 'topNever001');
    });

    await test('Leader panel: no save, empty faction, all 10 not qualifying, deleted player', async function () {
        let w = panelWorld({ save: false });
        let j = jan(await w.act(adminCtx(), { action: 'leaderCandidates' }));
        assert.strictEqual(j.saved, false);
        assert.strictEqual(j.factions[HB].pick, null);
        w = panelWorld({ badgers: [] });
        j = jan(await w.act(adminCtx(), { action: 'leaderCandidates' }));
        assert.strictEqual(j.factions[BG].checked, 0);
        assert.strictEqual(j.factions[BG].pick, null);
        assert.ok(j.factions[HB].pick);
        const ten = [];
        for (let i = 0; i < 10; i++) ten.push(row('topBanned01', 'TopBanned', 100 - i));
        w = panelWorld({ hornets: ten });
        j = jan(await w.act(adminCtx(), { action: 'leaderCandidates' }));
        assert.strictEqual(j.factions[HB].pick, null);
        assert.strictEqual(j.factions[HB].skipped.length, 10);
        w = panelWorld({ hornets: [row('deletedUid1', 'GonePlayer', 900), row('topNever001', 'NeverPosted', 300)] });
        j = jan(await w.act(adminCtx(), { action: 'leaderCandidates' }));
        assert.strictEqual(j.factions[HB].skipped[0].reason, 'not a signed-in account or deleted');
        assert.strictEqual(j.factions[HB].pick.uid, 'topNever001');
    });

    await test('Leader panel: Leader already set is shown; same pick flagged alreadyLeader', async function () {
        const w = panelWorld();
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'leadHornet', month: '2027-01' });
        let f = jan(await w.act(adminCtx(), { action: 'leaderCandidates' })).factions[HB];
        assert.strictEqual(f.currentLeader.uid, 'leadHornet');
        assert.strictEqual(f.pick.alreadyLeader, false);
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'topNever001', month: '2027-01' });
        await w.act(adminCtx(), { action: 'setLeader', faction: HB, uid: 'topNever001', month: '2027-01' });
        f = jan(await w.act(adminCtx(), { action: 'leaderCandidates' })).factions[HB];
        assert.strictEqual(f.currentLeader.uid, 'topNever001');
        assert.strictEqual(f.pick.alreadyLeader, true);
    });

    await test('Leader panel: non-admin refused, and status for players never carries the save', async function () {
        const w = panelWorld();
        // Before Jan 3 a non-admin is stopped by the launch gate; after it, by the admin check.
        await rejects(w.act(ctx('memHornet1'), { action: 'leaderCandidates' }), 'failed-precondition');
        w.setNow(fc.LAUNCH_MS + 1000);
        await rejects(w.act(ctx('leadHornet'), { action: 'leaderCandidates' }), 'permission-denied');
        await rejects(w.act(ctx('memHornet1'), { action: 'leaderCandidates' }), 'permission-denied');
        const st = await w.act(adminCtx(), { action: 'status' });
        assert.strictEqual(JSON.stringify(st).indexOf('ghostMode'), -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
