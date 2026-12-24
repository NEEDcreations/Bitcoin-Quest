// Race id fixes for race2 (stacked on #555): contributor rows carry raceId,
// and the race pots, awards, totals backfill and chooseFaction only count the
// current race's rows. A row with no raceId is race1.
const assert = require('assert');
const path = require('path');
const Module = require('module');
const root = path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');
const { makeDb } = require('./helpers-fake-firestore');

let passed = 0, failed = 0;
const pending = [];
let chainT = Promise.resolve();
function test(name, fn) {
    const run = chainT.then(fn);
    chainT = run.catch(() => {});
    pending.push(run.then(
        () => { console.log('✅ ' + name); passed++; },
        (e) => { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; }));
}

let fake = null;
function extend(f) {
    const db = f.db;
    const baseRef = db.collection;
    function wrapRef(r) {
        r.update = async function (patch) {
            if (!Object.prototype.hasOwnProperty.call(db.store, r.path)) throw new Error('NOT_FOUND ' + r.path);
            return db.runTransaction(async function (t) { t.update(r, patch); });
        };
        r.set = async function (data, opts) {
            const clean = JSON.parse(JSON.stringify(data));
            return db.runTransaction(async function (t) { t.set(r, clean, opts); });
        };
        const baseColl = r.collection;
        r.collection = function (name) { return wrapColl(baseColl.call(r, name), r.path + '/' + name); };
        return r;
    }
    function wrapColl(c, prefix) {
        const baseDoc = c.doc;
        c.doc = function (id) { return wrapRef(baseDoc.call(c, id)); };
        c.where = function (field, op, val) { return query(c, [{ field: field, op: op, val: val }]); };
        c.get = async function () {
            const docs = Object.keys(db.store).filter(function (k) {
                return k.indexOf(prefix + '/') === 0 && k.slice(prefix.length + 1).indexOf('/') === -1;
            }).map(function (k) { const v = JSON.parse(JSON.stringify(db.store[k])); return { id: k.split('/').pop(), ref: wrapRef(f.ref(k)), exists: true, data: function () { return v; } }; });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
        };
        c._prefix = prefix;
        return c;
    }
    function query(c, filters) {
        return { _query: true, coll: c, filters: filters, get: async function () {
            const snap = await c.get();
            const docs = snap.docs.filter(function (d) { return filters.every(function (fl) { return fl.op !== '==' || (d.data() || {})[fl.field] === fl.val; }); });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
        } };
    }
    db.collection = function (name) { return wrapColl(baseRef.call(db, name), name); };
    const baseTx = db.runTransaction;
    db.runTransaction = function (fn) {
        return baseTx.call(db, async function (t) {
            const before = Object.assign({}, db.store);
            const creates = [];
            const tg = t.get;
            t.get = async function (r) { if (r && r._query) return r.get(); return tg.call(t, r); };
            t.create = function (r, data) {
                if (Object.prototype.hasOwnProperty.call(before, r.path) || creates.indexOf(r.path) !== -1) {
                    const e = new Error('Document already exists: ' + r.path); e.code = 6; throw e;
                }
                creates.push(r.path);
                t.set(r, JSON.parse(JSON.stringify(data)));
                return t;
            };
            return fn(t);
        });
    };
    db.getAll = async function () { return Array.prototype.slice.call(arguments).map(function (r) {
        const has = Object.prototype.hasOwnProperty.call(db.store, r.path);
        const v = has ? JSON.parse(JSON.stringify(db.store[r.path])) : undefined;
        return { exists: has, id: r.id, ref: r, data: function () { return v; } };
    }); };
    db.batch = function () { const ops = []; return {
        update: function (r, d) { ops.push([r.path, d]); },
        set: function (r, d) { ops.push([r.path, d]); },
        commit: async function () { ops.forEach(function (o) { db.store[o[0]] = Object.assign({}, db.store[o[0]] || {}, JSON.parse(JSON.stringify(o[1]))); }); },
    }; };
    return f;
}
function resetDb(seed) {
    fake = extend(makeDb({}));
    Object.assign(fake.db.store, JSON.parse(JSON.stringify(seed || {})));
    return fake;
}

const FV = {
    serverTimestamp: () => ({ __op: 'ts' }),
    increment: (n) => ({ __op: 'inc', n }),
    delete: () => ({ __op: 'del' }),
    arrayUnion: () => ({ __op: 'union', v: [] }),
};
const fakeAdmin = { apps: [{}], initializeApp() {}, firestore: () => fake.db, auth: () => ({
    getUsers: async (ids) => ({ users: ids.map((x) => ({ uid: x.uid, email: x.uid + '@example.com', emailVerified: true, metadata: { creationTime: new Date(Date.UTC(2025, 0, 1)).toUTCString() } })) }),
}) };
fakeAdmin.firestore.FieldValue = FV;
fakeAdmin.firestore.Timestamp = { fromMillis: (ms) => ({ ms, toMillis: () => ms }), now: () => ({ ms: Date.now(), toMillis() { return this.ms; } }) };
const origLoad = Module._load;
Module._load = function (req) { if (req === 'firebase-admin') return fakeAdmin; return origLoad.apply(this, arguments); };
const P = require(path.join(fnRoot, 'src/factionRacePrizes.js'));
const jobs = require(path.join(fnRoot, 'src/factionRaceJobs.js'));
const favor = require(path.join(fnRoot, 'src/satoshiFavor.js'));
require(path.join(fnRoot, 'src/secondFactor')).initSecondFactor({ db: { collection: function () { return fake.db.collection.apply(fake.db, arguments); } }, admin: fakeAdmin, HttpsError: require(require.resolve('firebase-functions/v1', { paths: [fnRoot] })).https.HttpsError });
const { createChooseFactionHandlers } = require(path.join(fnRoot, 'src/chooseFaction.js'));
Module._load = origLoad;

const admin = { firestore: { FieldValue: FV, Timestamp: fakeAdmin.firestore.Timestamp } };
const USER = (uid) => ({ auth: { uid, token: { firebase: { sign_in_provider: 'password' } } }, app: {} });
const ADMIN = { auth: { uid: 'admin1', token: { admin: true, firebase: { sign_in_provider: 'password' } } }, app: {} };
const C = 'satoshiFavor/current/contributors/';

test('row race: missing or invalid raceId counts as race1', () => {
    assert.strictEqual(P.rowRaceId({}), 'race1');
    assert.strictEqual(P.rowRaceId({ raceId: '' }), 'race1');
    assert.strictEqual(P.rowRaceId({ raceId: 7 }), 'race1');
    assert.strictEqual(P.rowRaceId({ raceId: 'race2' }), 'race2');
    assert.ok(P.rowInRace({}, 'race1'));
    assert.ok(P.rowInRace({}, undefined));
    assert.ok(!P.rowInRace({}, 'race2'));
    assert.ok(P.rowInRace({ raceId: 'race2' }, 'race2'));
    assert.ok(!P.rowInRace({ raceId: 'race2' }, 'race1'));
});

function seedRows() {
    return {
        'users/a1': { faction: 'cyber_hornets', username: 'a1' },
        'users/a2': { faction: 'cyber_hornets', username: 'a2' },
        'users/b1': { faction: 'honey_badgers', username: 'b1' },
        'users/old1': { faction: 'honey_badgers', username: 'old1' },
        [C + 'a1_x']: { uid: 'a1', faction: 'cyber_hornets', factionPoints: 500 },            // race1 (no raceId)
        [C + 'a2_x']: { uid: 'a2', faction: 'cyber_hornets', factionPoints: 300, raceId: 'race1' },
        [C + 'b1_x']: { uid: 'b1', faction: 'honey_badgers', factionPoints: 200 },            // race1
        [C + 'a1_y']: { uid: 'a1', faction: 'cyber_hornets', factionPoints: 40, raceId: 'race2' },
        [C + 'b1_y']: { uid: 'b1', faction: 'honey_badgers', factionPoints: 25, raceId: 'race2' },
        [C + 'old1_y']: { uid: 'old1', faction: 'honey_badgers', factionPoints: 10, raceId: 'race2' },
    };
}

test('race2 pot ignores race1 rows (and rows with no raceId); race1 counts missing raceId as race1', async () => {
    resetDb(seedRows());
    const r2w = await jobs.loadContributors(fake.db, fakeAdmin, 'cyber_hornets', Date.now(), 'race2');
    assert.deepStrictEqual(r2w.map((c) => [c.uid, c.contribution]), [['a1', 40]]);
    const r2l = await jobs.loadContributors(fake.db, fakeAdmin, 'honey_badgers', Date.now(), 'race2');
    assert.deepStrictEqual(r2l.map((c) => [c.uid, c.contribution]).sort(), [['b1', 25], ['old1', 10]]);
    const r1w = await jobs.loadContributors(fake.db, fakeAdmin, 'cyber_hornets', Date.now(), 'race1');
    assert.deepStrictEqual(r1w.map((c) => [c.uid, c.contribution]).sort(), [['a1', 500], ['a2', 300]]);
    const bd = await jobs.computeBreakdown(fake.db, fakeAdmin, 'race2', 'cyber_hornets', Date.now());
    const uids = (bd.winners.recipients || []).map((r) => r.uid);
    assert.ok(!uids.includes('a2'), 'race1-only player not in race2 pot');
});

test('race2 awards skip players who only contributed in race1', async () => {
    const seed = seedRows();
    seed['faction_race_results/race2'] = { raceId: 'race2', winner: 'cyber_hornets', loser: 'honey_badgers', decidedAtMs: Date.now(), awardsDone: false, breakdownDone: true };
    resetDb(seed);
    await jobs.finishRace(fake.db, fakeAdmin, 'race2', Date.now());
    const s = fake.db.store;
    assert.ok(!s['users/a2'].factionRaceFlairUntil && !Object.keys(s['users/a2']).some((k) => /flair|title|race/i.test(k)), 'a2 (race1 only) gets no race2 award: ' + JSON.stringify(s['users/a2']));
    assert.ok(Object.keys(s['users/a1']).length > 2, 'a1 (race2 contributor) gets the race2 award: ' + JSON.stringify(s['users/a1']));
});

test('race1 awards are unchanged: rows without raceId still count', async () => {
    const seed = seedRows();
    seed['faction_race_results/race1'] = { raceId: 'race1', winner: 'cyber_hornets', loser: 'honey_badgers', decidedAtMs: Date.now(), awardsDone: false, breakdownDone: true };
    resetDb(seed);
    await jobs.finishRace(fake.db, fakeAdmin, 'race1', Date.now());
    const s = fake.db.store;
    assert.ok(Object.keys(s['users/a2']).length > 2, 'a2 gets race1 award');
});

test('backfill rebuilds only the current race from its own rows', async () => {
    const seed = seedRows();
    seed['satoshiFavor/factionTotals'] = { raceId: 'race2', cyber_hornets: 1, honey_badgers: 1, unaffiliated: 0 };
    resetDb(seed);
    const before = JSON.stringify(Object.keys(fake.db.store).filter((k) => k.startsWith(C)).map((k) => fake.db.store[k]));
    const out = await favor.backfillFactionTotals.run({}, ADMIN);
    const t = fake.db.store['satoshiFavor/factionTotals'];
    assert.strictEqual(t.cyber_hornets, 40, JSON.stringify(t));
    assert.strictEqual(t.honey_badgers, 35, JSON.stringify(t));
    assert.strictEqual(t.raceId, 'race2');
    assert.ok(t.cyber_hornets < 10000 && t.honey_badgers < 10000);
    assert.strictEqual(out.contributorDocs, 3);
    // race1 rows untouched
    assert.deepStrictEqual(fake.db.store[C + 'a1_x'], { uid: 'a1', faction: 'cyber_hornets', factionPoints: 500 });
    // race1 (no raceId on totals): same as before, counts missing raceId rows only
    const seed1 = seedRows();
    seed1['satoshiFavor/factionTotals'] = { cyber_hornets: 1, honey_badgers: 1, unaffiliated: 0 };
    resetDb(seed1);
    await favor.backfillFactionTotals.run({}, ADMIN);
    const t1 = fake.db.store['satoshiFavor/factionTotals'];
    assert.strictEqual(t1.cyber_hornets, 800, JSON.stringify(t1));
    assert.strictEqual(t1.honey_badgers, 200, JSON.stringify(t1));
});

test('contributeFavor stamps the current race on new rows and never rewrites old rows', async () => {
    const DAY = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
    const proofs = () => ({ ['users/p1/daily_action_counts/' + DAY + '_trivia']: { count: 1 }, ['users/p1/daily_action_counts/' + DAY + '_quest']: { count: 1 }, ['polls/' + DAY + '/votes/p1']: { choice: 1 } });
    resetDb(Object.assign(proofs(), {
        'users/p1': { faction: 'honey_badgers' },
        'satoshiFavor/current': { points: 0 },
        'satoshiFavor/factionTotals': { raceId: 'race2', cyber_hornets: 10, honey_badgers: 5 },
        [C + 'p1_old']: { uid: 'p1', faction: 'honey_badgers', factionPoints: 9 },
    }));
    await favor.contributeFavor.run({ source: 'daily_all_three' }, USER('p1'));
    const rows = Object.keys(fake.db.store).filter((k) => k.startsWith(C) && k !== C + 'p1_old').map((k) => fake.db.store[k]);
    assert.strictEqual(rows.length, 1, JSON.stringify(Object.keys(fake.db.store)));
    assert.strictEqual(rows[0].raceId, 'race2');
    assert.deepStrictEqual(fake.db.store[C + 'p1_old'], { uid: 'p1', faction: 'honey_badgers', factionPoints: 9 });
    // race1: no raceId on totals -> stamped race1
    resetDb(Object.assign(proofs(), { 'users/p1': { faction: 'honey_badgers' }, 'satoshiFavor/current': { points: 0 }, 'satoshiFavor/factionTotals': { cyber_hornets: 10, honey_badgers: 5 } }));
    await favor.contributeFavor.run({ source: 'daily_all_three' }, USER('p1'));
    const r1 = Object.keys(fake.db.store).filter((k) => k.startsWith(C)).map((k) => fake.db.store[k]);
    assert.strictEqual(r1[0].raceId, 'race1');
});

test('every contributor writer stamps raceId', () => {
    const fs = require('fs');
    ['satoshiFavor.js', 'awardBadge.js', 'collectionBonus.js'].forEach((f) => {
        const src = fs.readFileSync(path.join(fnRoot, 'src', f), 'utf8');
        assert.ok(/raceId: require\('\.\/factionRacePrizes'\)\.raceIdOf\(/.test(src), f);
    });
    const sf = fs.readFileSync(path.join(fnRoot, 'src/satoshiFavor.js'), 'utf8');
    assert.strictEqual((sf.match(/raceId: require\('\.\/factionRacePrizes'\)\.raceIdOf\(/g) || []).length, 2, 'contributeFavor and daily trifecta');
});

function chooseSeed(totals, rows) {
    return Object.assign({
        'users/n1': { username: 'n1' },
        'satoshiFavor/factionTotals': totals,
        'satoshiFavor/factionMembers': { members_cyber_hornets: 5, members_honey_badgers: 3 },
    }, rows);
}
test('chooseFaction moves only the current race\'s unaffiliated points', async () => {
    resetDb(chooseSeed({ raceId: 'race2', cyber_hornets: 100, honey_badgers: 90, unaffiliated: 50 }, {
        [C + 'n1_r1a']: { uid: 'n1', pointsAdded: 20 },                           // race1, no raceId
        [C + 'n1_r1b']: { uid: 'n1', pointsAdded: 7, raceId: 'race1' },
        [C + 'n1_r2']: { uid: 'n1', pointsAdded: 3, raceId: 'race2' },
    }));
    const choose = createChooseFactionHandlers({ db: fake.db, admin: admin }).chooseFaction;
    const out = await choose({ faction: 'honey_badgers' }, USER('n1'));
    assert.strictEqual(out.moved, 3, JSON.stringify(out));
    assert.strictEqual(fake.db.store['satoshiFavor/factionTotals'].honey_badgers, 93);
    assert.ok(!fake.db.store[C + 'n1_r1a'].faction, 'race1 row not retagged');
    assert.strictEqual(fake.db.store[C + 'n1_r2'].faction, 'honey_badgers');
    // race1: rows without raceId still move, as live
    resetDb(chooseSeed({ cyber_hornets: 100, honey_badgers: 90, unaffiliated: 50 }, {
        [C + 'n1_r1a']: { uid: 'n1', pointsAdded: 20 },
    }));
    const out1 = await createChooseFactionHandlers({ db: fake.db, admin: admin }).chooseFaction({ faction: 'honey_badgers' }, USER('n1'));
    assert.strictEqual(out1.moved, 20);
});

test('no second join bonus: a second choice, even for the other faction, is refused', async () => {
    resetDb(chooseSeed({ raceId: 'race2', cyber_hornets: 100, honey_badgers: 90, unaffiliated: 0 }, {}));
    const choose = createChooseFactionHandlers({ db: fake.db, admin: admin }).chooseFaction;
    const first = await choose({ faction: 'honey_badgers' }, USER('n1'));
    assert.strictEqual(first.underdogJoin, true);
    const until = JSON.stringify(fake.db.store['users/n1'].factionBonusUntil);
    assert.ok(until !== undefined);
    for (const f of ['honey_badgers', 'cyber_hornets']) {
        let err = null;
        try { await choose({ faction: f }, USER('n1')); } catch (e) { err = e; }
        assert.ok(err && err.code === 'failed-precondition', 'second choice refused');
    }
    assert.strictEqual(JSON.stringify(fake.db.store['users/n1'].factionBonusUntil), until, 'bonus window not extended');
    assert.strictEqual(fake.db.store['users/n1'].faction, 'honey_badgers');
    // no paid or other faction change exists in the server code
    const fs = require('fs');
    const src = fs.readFileSync(path.join(fnRoot, 'src/chooseFaction.js'), 'utf8');
    assert.ok(src.includes("'You already chose a faction.'"));
});

Promise.all(pending).then(() => { console.log('\n' + passed + ' passed, ' + failed + ' failed'); process.exit(failed ? 1 : 0); });
