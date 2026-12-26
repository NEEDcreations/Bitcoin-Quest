// Faction race season 2 (Dec 26, 2026): 10,000 target, Honey Badgers 1.1x head
// start, one season declaration per player, previous races history.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const B = require('../functions/src/factionBalance');
const P = require('../functions/src/factionRacePrizes');
const S = require('../functions/src/factionSeason');
const jobs = require('../functions/src/factionRaceJobs');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    let r;
    try { r = fn(); } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; return; }
    if (r && typeof r.then === 'function') {
        pending.push(r.then(() => { console.log('✅ ' + name); passed++; }, (e) => { console.log('❌ ' + name + ': ' + e.message); failed++; }));
    } else { console.log('✅ ' + name); passed++; }
}
function memDb(initial) {
    const store = {};
    const versions = {};
    Object.keys(initial || {}).forEach(function (key) {
        store[key] = Object.assign({}, initial[key]);
        versions[key] = 1;
    });
    let chain = Promise.resolve();
    function lock(fn) {
        const prev = chain;
        let release;
        const gate = new Promise(function (resolve) { release = resolve; });
        chain = gate;
        return prev.then(fn).then(function (value) {
            release();
            return value;
        }, function (err) {
            release();
            throw err;
        });
    }
    function docRef(docPath) {
        return {
            path: docPath,
            id: docPath.split('/').pop(),
            collection: function (name) { return collection(docPath + '/' + name); },
        };
    }
    function collection(collPath) {
        return {
            doc: function (id) { return docRef(collPath + '/' + id); },
            where: function (field, op, value) {
                return { _query: true, collPath: collPath, field: field, op: op, value: value };
            },
        };
    }
    function queryFrom(snapStore, query) {
        const prefix = query.collPath + '/';
        const hits = Object.keys(snapStore).filter(function (docPath) {
            if (docPath.indexOf(prefix) !== 0) return false;
            if (docPath.slice(prefix.length).indexOf('/') !== -1) return false;
            const row = snapStore[docPath];
            return row && row[query.field] === query.value;
        });
        const docs = hits.map(function (docPath) {
            return {
                id: docPath.split('/').pop(),
                ref: docRef(docPath),
                ref: docRef(docPath),
                data: function () { return Object.assign({}, snapStore[docPath]); },
            };
        });
        return {
            empty: docs.length === 0,
            size: docs.length,
            docs: docs,
            forEach: function (fn) { docs.forEach(fn); },
        };
    }
    async function runTransaction(fn) {
        for (let attempt = 0; attempt < 6; attempt++) {
            const snapStore = {};
            const snapVer = {};
            Object.keys(store).forEach(function (key) {
                snapStore[key] = Object.assign({}, store[key]);
                snapVer[key] = versions[key] || 0;
            });
            const reads = [];
            const writes = [];
            const t = {
                get: async function (target) {
                    await Promise.resolve();
                    if (target && target._query) {
                        const result = queryFrom(snapStore, target);
                        result.docs.forEach(function (doc) { reads.push(doc.ref.path); });
                        return result;
                    }
                    reads.push(target.path);
                    const data = snapStore[target.path];
                    return {
                        exists: data !== undefined,
                        id: target.id,
                        ref: target,
                        data: function () { return data ? Object.assign({}, data) : undefined; },
                    };
                },
                set: function (ref, data, opts) {
                    writes.push({ op: 'set', path: ref.path, data: data, merge: !!(opts && opts.merge) });
                },
                update: function (ref, data) {
                    writes.push({ op: 'update', path: ref.path, data: data });
                },
                create: function (ref, data) {
                    writes.push({ op: 'create', path: ref.path, data: data });
                },
            };
            await fn(t);
            let conflict = false;
            await lock(async function () {
                reads.forEach(function (docPath) {
                    if ((versions[docPath] || 0) !== (snapVer[docPath] || 0)) conflict = true;
                });
                if (conflict) return;
                writes.forEach(function (w) {
                    if (w.op === 'create' && store[w.path] !== undefined) {
                        const err = new Error('Document already exists.');
                        err.code = 'already-exists';
                        throw err;
                    }
                });
                writes.forEach(function (w) {
                    if (w.op === 'update') store[w.path] = Object.assign({}, store[w.path], w.data);
                    else if (w.op === 'create' || !w.merge) store[w.path] = Object.assign({}, w.data);
                    else store[w.path] = Object.assign({}, store[w.path] || {}, w.data);
                    versions[w.path] = (versions[w.path] || 0) + 1;
                });
            });
            if (conflict) continue;
            return;
        }
        const err = new Error('transaction aborted');
        err.code = 'aborted';
        throw err;
    }
    return {
        store: store,
        db: { collection: collection, runTransaction: runTransaction },
    };
}

const admin = { firestore: { FieldValue: { serverTimestamp: function () { return { ts: 1 }; } }, Timestamp: { fromMillis: function (ms) { return { ms: ms }; } } } };
function signedIn(uid, provider) { return { auth: { uid: uid, token: { firebase: { sign_in_provider: provider || 'google.com' } } } }; }

// Live race1 state read on Dec 26, 2026 (read-only).
const LIVE_TOTALS = { cyber_hornets: 10004.75, honey_badgers: 6718.2, unaffiliated: 2572, headStart: { mult: 1.1, afterRaceId: 'race1', faction: 'honey_badgers', points: 1000 } };
const RACE1_RESULT = { raceId: 'race1', winner: 'cyber_hornets', loser: 'honey_badgers', finalTotals: { cyber_hornets: 10000.75, honey_badgers: 6717 }, decidedAtMs: 1798278697703 };

// ── 10,000 target ──
test('race target is 10,000', () => {
    assert.strictEqual(B.RACE_TARGET, 10000);
    assert.strictEqual(P.decideWinner({ cyber_hornets: 9999.99, honey_badgers: 9999 }), null);
    assert.strictEqual(P.decideWinner({ cyber_hornets: 0, honey_badgers: 10000 }), 'honey_badgers');
    assert.strictEqual(S.targetOf({}), 10000);
    assert.strictEqual(S.targetOf({ raceTarget: 10000 }), 10000);
});

// ── Starting race2 ──
test('race2 start plan: decided race1 -> race2 at 0, target 10,000, head start for Honey Badgers', () => {
    const plan = S.planRaceStart(LIVE_TOTALS, true, { target: 10000 });
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.nextRaceId, 'race2');
    assert.deepStrictEqual(plan.write, { raceId: 'race2', raceTarget: 10000, cyber_hornets: 0, honey_badgers: 0, headStartUsed_race2: 0 });
    assert.strictEqual(plan.headStartFaction, 'honey_badgers');
    assert.strictEqual(plan.previousTotals.cyber_hornets, 10004.75);
});
test('race2 start refused while the current race is not decided', () => {
    assert.strictEqual(S.planRaceStart({ raceId: 'race2', cyber_hornets: 500, honey_badgers: 300, headStart: LIVE_TOTALS.headStart }, false).ok, false);
    assert.strictEqual(S.planRaceStart({ cyber_hornets: 9000, honey_badgers: 6000 }, false).ok, false);
});

// ── 1.1x for Honey Badgers ──
const RACE2 = { raceId: 'race2', raceTarget: 10000, cyber_hornets: 100, honey_badgers: 90, headStart: LIVE_TOTALS.headStart };
test('Honey Badgers 1.1x stays dormant until race2 starts', () => {
    // Badgers trail by 3,000+ so the 1.2x underdog boost applies, but not 1.1x.
    const r = B.racePoints(10, 'honey_badgers', LIVE_TOTALS, { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(r.headStart, false);
    assert.strictEqual(r.points, 12);
    const close = B.racePoints(10, 'honey_badgers', Object.assign({}, LIVE_TOTALS, { cyber_hornets: 7000 }), { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(close.points, 10);
});
test('Honey Badgers earn 1.1x on their first 1,000 base points of race2', () => {
    const r = B.racePoints(10, 'honey_badgers', RACE2, { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(r.points, 11);
    assert.strictEqual(r.headStart, true);
    assert.strictEqual(r.headStartField, 'headStartUsed_race2');
});
test('Cyber Hornets get no head start in race2', () => {
    const r = B.racePoints(10, 'cyber_hornets', RACE2, { faction: 'cyber_hornets' }, Date.now());
    assert.strictEqual(r.points, 10);
    assert.strictEqual(r.headStart, false);
});
test('head start stops after 1,000 base points; partial slice splits', () => {
    const done = B.racePoints(10, 'honey_badgers', Object.assign({}, RACE2, { headStartUsed_race2: 1000 }), { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(done.points, 10);
    const part = B.racePoints(10, 'honey_badgers', Object.assign({}, RACE2, { headStartUsed_race2: 995 }), { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(part.points, 10.5); // 5 x 1.1 + 5 x 1
});
test('head start and underdog boost take the max (1.2x), not 1.32x', () => {
    const t = Object.assign({}, RACE2, { cyber_hornets: 2000, honey_badgers: 500 });
    const r = B.racePoints(10, 'honey_badgers', t, { faction: 'honey_badgers' }, Date.now());
    assert.strictEqual(r.points, 12);
});

// ── Season declaration ──
test('season for declaration is race2 while race1 is decided and race2 not started', () => {
    assert.deepStrictEqual(S.seasonFor(LIVE_TOTALS, true), { seasonId: 'race2', currentRaceId: 'race1', betweenRaces: true });
    assert.deepStrictEqual(S.seasonFor(RACE2, false), { seasonId: 'race2', currentRaceId: 'race2', betweenRaces: false });
    const race2Done = Object.assign({}, RACE2, { headStart: { faction: 'cyber_hornets', afterRaceId: 'race2' } });
    assert.strictEqual(S.seasonFor(race2Done, true).seasonId, 'race3');
});
test('declaration check: once per season, switch or stay allowed before declaring', () => {
    assert.strictEqual(S.checkDeclaration({ faction: 'cyber_hornets' }, 'honey_badgers', 'race2').switched, true);
    assert.strictEqual(S.checkDeclaration({ faction: 'cyber_hornets' }, 'cyber_hornets', 'race2').switched, false);
    assert.strictEqual(S.checkDeclaration({}, 'cyber_hornets', 'race2').ok, true);
    assert.strictEqual(S.checkDeclaration({}, 'bitcoin_wizards', 'race2').ok, false);
    const again = S.checkDeclaration({ faction: 'honey_badgers', factionSeason: { raceId: 'race2', faction: 'honey_badgers' } }, 'cyber_hornets', 'race2');
    assert.strictEqual(again.ok, false);
    assert.strictEqual(S.checkDeclaration({ faction: 'honey_badgers', factionSeason: { raceId: 'race2', faction: 'honey_badgers' } }, 'cyber_hornets', 'race3').ok, true);
});

function declApi(mem) { return S.createSeasonHandlers({ db: mem.db, admin: admin, nowMs: () => 1798300000000 }).declareSeasonFaction; }
function baseStore(extra) {
    return Object.assign({
        'satoshiFavor/factionTotals': Object.assign({}, LIVE_TOTALS),
        'faction_race_results/race1': Object.assign({}, RACE1_RESULT),
        'satoshiFavor/factionMembers': { members_cyber_hornets: 104, members_honey_badgers: 104 },
    }, extra || {});
}
async function rejects(p, code) {
    try { await p; } catch (e) { assert.strictEqual(e.code, code, e.message); return e; }
    throw new Error('expected rejection ' + code);
}

test('switch: Hornet declares Honey Badgers for race2; member counts move; no points move; no join bonus', async () => {
    const mem = memDb(baseStore({
        'users/u1': { faction: 'cyber_hornets' },
        'satoshiFavor/current/contributors/u1_a': { uid: 'u1', faction: 'cyber_hornets', factionPoints: 5 },
    }));
    const out = await declApi(mem)({ faction: 'honey_badgers', seasonId: 'race2' }, signedIn('u1'));
    assert.strictEqual(out.switched, true);
    const u = mem.store['users/u1'];
    assert.strictEqual(u.faction, 'honey_badgers');
    assert.strictEqual(u.factionSeason.raceId, 'race2');
    assert.strictEqual(u.factionSeason.from, 'cyber_hornets');
    assert.strictEqual(u.factionBonusUntil, undefined);
    assert.strictEqual(mem.store['satoshiFavor/current/contributors/u1_a'].faction, 'cyber_hornets');
    assert.strictEqual(mem.store['satoshiFavor/factionTotals'].cyber_hornets, 10004.75);
    assert.strictEqual(mem.store['satoshiFavor/factionMembers'].members_cyber_hornets, 103);
    assert.strictEqual(mem.store['satoshiFavor/factionMembers'].members_honey_badgers, 105);
    assert.ok(mem.store['faction_season_declarations/race2_u1']);
});
test('stay: declaring the same faction records the declaration and keeps member counts', async () => {
    const mem = memDb(baseStore({ 'users/u2': { faction: 'honey_badgers' } }));
    const out = await declApi(mem)({ faction: 'honey_badgers' }, signedIn('u2'));
    assert.strictEqual(out.switched, false);
    assert.strictEqual(mem.store['users/u2'].factionSeason.faction, 'honey_badgers');
    assert.strictEqual(mem.store['satoshiFavor/factionMembers'].members_honey_badgers, 104);
});
test('second declaration in the same season is refused (no switching back and forth)', async () => {
    const mem = memDb(baseStore({ 'users/u3': { faction: 'cyber_hornets' } }));
    await declApi(mem)({ faction: 'honey_badgers' }, signedIn('u3'));
    await rejects(declApi(mem)({ faction: 'cyber_hornets' }, signedIn('u3')), 'failed-precondition');
    assert.strictEqual(mem.store['users/u3'].faction, 'honey_badgers');
});
test('declaration for a stale season id, bad faction, guests and anonymous are refused', async () => {
    const mem = memDb(baseStore({ 'users/u4': { faction: 'cyber_hornets' } }));
    await rejects(declApi(mem)({ faction: 'honey_badgers', seasonId: 'race1' }, signedIn('u4')), 'failed-precondition');
    await rejects(declApi(mem)({ faction: 'other' }, signedIn('u4')), 'invalid-argument');
    await rejects(declApi(mem)({ faction: 'honey_badgers' }, {}), 'unauthenticated');
    await rejects(declApi(mem)({ faction: 'honey_badgers' }, signedIn('u4', 'anonymous')), 'permission-denied');
    assert.strictEqual(mem.store['users/u4'].faction, 'cyber_hornets');
});
test('banned account cannot declare', async () => {
    const mem = memDb(baseStore({ 'users/u5': { faction: 'cyber_hornets', banned: true } }));
    await rejects(declApi(mem)({ faction: 'honey_badgers' }, signedIn('u5')), 'permission-denied');
});
test('player with no faction: first choice moves only this race\'s untagged points', async () => {
    const mem = memDb(baseStore({
        'satoshiFavor/factionTotals': { raceId: 'race2', cyber_hornets: 10, honey_badgers: 5, unaffiliated: 20, headStart: LIVE_TOTALS.headStart },
        'users/u6': {},
        'satoshiFavor/current/contributors/u6_old': { uid: 'u6', pointsAdded: 4 },
        'satoshiFavor/current/contributors/u6_new': { uid: 'u6', pointsAdded: 3, raceId: 'race2' },
    }));
    const out = await declApi(mem)({ faction: 'cyber_hornets' }, signedIn('u6'));
    assert.strictEqual(out.moved, 3);
    assert.strictEqual(mem.store['satoshiFavor/current/contributors/u6_old'].faction, undefined);
    assert.strictEqual(mem.store['satoshiFavor/current/contributors/u6_new'].faction, 'cyber_hornets');
    assert.strictEqual(mem.store['users/u6'].faction, 'cyber_hornets');
    assert.strictEqual(mem.store['satoshiFavor/factionMembers'].members_cyber_hornets, 105);
});

// ── Race id separation (race2 prizes never count race1 rows) ──
test('row race helpers: missing raceId means race1', () => {
    assert.strictEqual(P.rowRaceId({}), 'race1');
    assert.strictEqual(P.rowInRace({ raceId: 'race2' }, 'race2'), true);
    assert.strictEqual(P.rowInRace({}, 'race2'), false);
});
test('every contributor writer stamps raceId; readers filter by race', () => {
    const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
    assert.strictEqual((rd('functions/src/satoshiFavor.js').match(/raceId: require\('\.\/factionRacePrizes'\)\.raceIdOf/g) || []).length, 2);
    assert.ok(rd('functions/src/awardBadge.js').includes("raceId: require('./factionRacePrizes').raceIdOf(totals)"));
    assert.ok(rd('functions/src/collectionBonus.js').includes("raceId: require('./factionRacePrizes').raceIdOf(totals)"));
    assert.ok(rd('functions/src/factionRaceJobs.js').includes('if (P.rowInRace(row, raceId)) rows.push(row);'));
    assert.ok(rd('functions/src/chooseFaction.js').includes('rowInRace(row, currentRaceId)'));
});

// ── History ──
test('history entry for race1 uses the stored final score and carries no uids', () => {
    const e = S.historyEntry('race1', Object.assign({}, RACE1_RESULT, { approvedBy: 'x' }));
    assert.deepStrictEqual(e, { raceId: 'race1', winner: 'cyber_hornets', loser: 'honey_badgers', finalTotals: { cyber_hornets: 10000.75, honey_badgers: 6717 }, decidedAtMs: 1798278697703, target: 10000 });
    const merged = S.mergeHistory({ races: [e] }, [e, S.historyEntry('race2', { winner: 'honey_badgers', finalTotals: { honey_badgers: 10000, cyber_hornets: 9000 } })]);
    assert.deepStrictEqual(merged.races.map((r) => r.raceId), ['race1', 'race2']);
});

function memJobsDb(initial) {
    const store = JSON.parse(JSON.stringify(initial));
    const ref = (p) => ({ path: p, id: p.split('/').pop() });
    const db = {
        collection: (c) => ({ doc: (d) => ref(c + '/' + d) }),
        runTransaction: async (fn) => {
            const writes = [];
            let ret;
            const t = {
                get: async (r) => ({ exists: store[r.path] !== undefined, data: () => store[r.path] }),
                create: (r, d) => { if (store[r.path] !== undefined) throw new Error('exists'); writes.push([r.path, d, false]); },
                set: (r, d, o) => writes.push([r.path, d, !!(o && o.merge)]),
            };
            ret = await fn(t);
            writes.forEach(([p, d, m]) => { store[p] = m ? Object.assign({}, store[p] || {}, d) : Object.assign({}, d); });
            return ret;
        },
    };
    return { store, db };
}
test('race2 end writes race1 and race2 into faction_race_public/history', async () => {
    const m = memJobsDb({
        'satoshiFavor/factionTotals': { raceId: 'race2', cyber_hornets: 9500, honey_badgers: 10000.5, headStart: LIVE_TOTALS.headStart },
        'faction_race_results/race1': RACE1_RESULT,
    });
    const out = await jobs.decideRace(m.db, admin, 1799000000000);
    assert.strictEqual(out.decided, true);
    const h = m.store['faction_race_public/history'];
    assert.deepStrictEqual(h.races.map((r) => r.raceId), ['race1', 'race2']);
    assert.strictEqual(h.races[0].finalTotals.cyber_hornets, 10000.75);
    assert.strictEqual(h.races[1].winner, 'honey_badgers');
    assert.strictEqual(m.store['satoshiFavor/factionTotals'].headStart.faction, 'cyber_hornets');
    const again = await jobs.decideRace(m.db, admin, 1799000000001);
    assert.strictEqual(again.decided, false);
});

// ── Client rendering ──
function clientApi() {
    const src = fs.readFileSync(path.join(root, 'faction-race-prizes.js'), 'utf8');
    const ctx = { window: {}, document: { readyState: 'loading', addEventListener: function () {}, getElementById: function () { return null; } }, setTimeout: function () {}, setInterval: function () {}, console: console };
    vm.runInNewContext(src, ctx);
    return ctx.window._sfSeason;
}
test('client history lists race1 from the public banner doc with real scores', () => {
    const c = clientApi();
    const rows = c.historyRows(null, Object.assign({ active: true }, RACE1_RESULT));
    assert.strictEqual(rows.length, 1);
    const html = c.historyHtml(rows);
    assert.ok(html.includes('Previous faction races'));
    assert.ok(html.includes('Race 1'));
    assert.ok(html.includes('Cyber Hornets'));
    assert.ok(html.includes('10,000.75'));
    assert.ok(html.includes('6,717'));
    assert.ok(html.includes('Dec 26, 2026'));
    const both = c.historyRows({ races: [S.historyEntry('race1', RACE1_RESULT)] }, Object.assign({}, RACE1_RESULT));
    assert.strictEqual(both.length, 1);
});
test('client shows Honey Badgers head start only in race2 and counts down', () => {
    const c = clientApi();
    assert.strictEqual(c.headStartRemaining(LIVE_TOTALS, 'honey_badgers'), 0);
    assert.strictEqual(c.headStartRemaining(RACE2, 'honey_badgers'), 1000);
    assert.strictEqual(c.headStartRemaining(Object.assign({}, RACE2, { headStartUsed_race2: 400 }), 'honey_badgers'), 600);
    assert.strictEqual(c.headStartRemaining(RACE2, 'cyber_hornets'), 0);
});
test('client declaration buttons: stay/switch labels, locked after declaring, sign-in note for guests', () => {
    const c = clientApi();
    const season = { seasonId: 'race2' };
    const h = c.declareHtml(season, { faction: 'cyber_hornets' }, true);
    assert.ok(h.includes('Declare your faction for Race 2'));
    assert.ok(h.includes('Stay: Cyber Hornets'));
    assert.ok(h.includes('Switch to Honey Badgers'));
    const locked = c.declareHtml(season, { faction: 'honey_badgers', factionSeason: { raceId: 'race2', faction: 'honey_badgers' } }, true);
    assert.ok(locked.includes('Declared: 🦡 Honey Badgers'));
    assert.ok(!locked.includes('sfSeasonBtn'));
    const nextSeason = c.declareHtml({ seasonId: 'race3' }, { faction: 'honey_badgers', factionSeason: { raceId: 'race2', faction: 'honey_badgers' } }, true);
    assert.ok(nextSeason.includes('sfSeasonBtn'));
    assert.ok(c.declareHtml(season, null, false).includes('Sign in to declare'));
    assert.strictEqual(c.seasonFor(LIVE_TOTALS, RACE1_RESULT).seasonId, 'race2');
});
test('history and declaration containers sit in the Faction Race UI, history last', () => {
    const q = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
    const d = q.indexOf('id="sfSeasonDeclare"'), h = q.indexOf('id="sfRaceHistory"'), end = q.indexOf('// -- end faction scoreboard --');
    assert.ok(d > 0 && h > d && end > h);
    assert.ok(q.slice(h, end).indexOf('sfAdminBackfill') === -1);
});
test('rules: season declaration audit is server only; factionSeason not client-writable', () => {
    const r = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(/match \/faction_season_declarations\/\{docId\} \{\s*allow read, write: if false;/.test(r));
    const client = r.slice(r.indexOf('function profileClientFields'), r.indexOf('function profileClientFields') + 6000);
    assert.ok(!client.includes("'factionSeason'"));
});

Promise.all(pending).then(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
