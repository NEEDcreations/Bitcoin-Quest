// Faction race prize paid over two calendar months (Phil, Dec 23). In-memory Firestore and staging mock wallet only.
// adminApproveFactionPayout export. In-memory Firestore only; nothing here
// touches live data.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');
const { makeDb } = require('./helpers-fake-firestore');
const budget = require(path.join(fnRoot, 'src/monthlySatsBudget'));

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

const MONTH = budget.monthKeyOf(Date.now());
const PREV = (function () {
    const p = MONTH.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 2, 15));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
})();
const BKEY = 'payout_budget_monthly/' + MONTH;

// One fake Firestore shared by the mocked admin module.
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
        r.create = async function (data) {
            if (Object.prototype.hasOwnProperty.call(db.store, r.path)) {
                const e = new Error('Document already exists: ' + r.path); e.code = 6; throw e;
            }
            db.store[r.path] = JSON.parse(JSON.stringify(data));
        };
        const baseColl = r.collection;
        r.collection = function (name) { return wrapColl(baseColl.call(r, name), r.path + '/' + name); };
        const baseGet = r.get;
        r.get = async function () { return Object.assign(await baseGet.call(r), { ref: r }); };
        return r;
    }
    function wrapColl(c, prefix) {
        const baseDoc = c.doc;
        c.doc = function (id) { return wrapRef(baseDoc.call(c, id)); };
        c.add = async function (data) {
            const id = 'auto_' + Math.random().toString(36).slice(2);
            db.store[prefix + '/' + id] = JSON.parse(JSON.stringify(data));
            return { id: id };
        };
        c.where = function () { return c; };
        c.get = async function () {
            const docs = Object.keys(db.store).filter(function (k) {
                return k.indexOf(prefix + '/') === 0 && k.slice(prefix.length + 1).indexOf('/') === -1;
            }).map(function (k) { const v = JSON.parse(JSON.stringify(db.store[k])); return { id: k.split('/').pop(), exists: true, data: function () { return v; } }; });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
        };
        return c;
    }
    db.collection = function (name) { return wrapColl(baseRef.call(db, name), name); };
    // Equality filters on where(), so email-hash lookups only see matching profiles.
    function patchWhere(coll) {
        const bw = coll.where;
        coll.where = function (field, op, val) {
            const q = bw.call(coll, field, op, val);
            const bg = q.get;
            q.get = async function () {
                const snap = await bg.call(q);
                if (op !== '==') return snap;
                const docs = snap.docs.filter(function (d) { return (d.data() || {})[field] === val; });
                return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
            };
            q.limit = function () { return q; };
            q.orderBy = function () { return q; };
            return q;
        };
    }
    const baseCollection = db.collection;
    db.collection = function (name) { const c = baseCollection.call(db, name); patchWhere(c); return c; };
    // Transaction.create: fails if the doc already exists (like Firestore).
    const baseTx = db.runTransaction;
    db.runTransaction = function (fn) {
        return baseTx.call(db, async function (t) {
            const before = Object.assign({}, db.store);
            const creates = [];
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
        return { exists: has, id: r.id, data: function () { return v; } };
    }); };
    return f;
}
function resetDb(seed) {
    if (!fake) { fake = extend(makeDb({})); }
    Object.keys(fake.db.store).forEach(function (k) { delete fake.db.store[k]; });
    Object.assign(fake.db.store, JSON.parse(JSON.stringify(seed || {})));
    return fake;
}
resetDb();

const fakeAdmin = { apps: [{}], initializeApp: function () {}, firestore: function () { return fake.db; }, auth: function () { return {}; } };
fakeAdmin.firestore.FieldValue = {
    serverTimestamp: function () { return { __op: 'ts' }; },
    delete: function () { return { __op: 'del' }; },
    increment: function (n) { return { __op: 'inc', n: n }; },
    arrayUnion: function () { return { __op: 'union', v: [] }; },
};
// Real Timestamp and FieldPath classes (no network) for the admin list cursor.
fakeAdmin.firestore.Timestamp = require(require.resolve('firebase-admin/firestore', { paths: [fnRoot] })).Timestamp;
fakeAdmin.firestore.FieldPath = require(require.resolve('firebase-admin/firestore', { paths: [fnRoot] })).FieldPath;
const origLoad = Module._load;
Module._load = function (req) {
    if (req === 'firebase-admin') return fakeAdmin;
    return origLoad.apply(this, arguments);
};
const gifting = require(path.join(fnRoot, 'src/gifting.js'));
const factionJobs = require(path.join(fnRoot, 'src/factionRaceJobs.js'));

// Query support for list tests: orderBy(createdAt desc[, __name__ desc]), limit,
// startAfter. JSON copies drop toMillis, so createdAt is rehydrated on read.
// Firestore order: createdAt, then document id in the same direction. A cursor
// with only a time is strictly after that time, so it skips every other row
// with the same createdAt (the QA #555 bug). A cursor with time and id uses
// the id tie-break. Times compare at nanosecond precision.
function reviveTs(v) {
    if (v && typeof v === 'object' && typeof v.ms === 'number' && typeof v.toMillis !== 'function') v.toMillis = function () { return this.ms; };
    return v;
}
function tsNanos(c) {
    if (!c || typeof c !== 'object') return null;
    if (typeof c.seconds === 'number' && typeof c.nanoseconds === 'number') return c.seconds * 1e9 + c.nanoseconds;
    if (typeof c.ms === 'number') return c.ms * 1e6;
    return null;
}
function argNanos(a) {
    if (a instanceof Date) return a.getTime() * 1e6;
    if (typeof a === 'number') return a * 1e6;
    return tsNanos(a);
}
function isIdField(f) { return f === '__name__' || (f && typeof f === 'object' && String(f) === '__name__'); }
function addQuerySupport(coll) {
    function query(state) {
        const q = {
            where: function (f, op, v) { return query(Object.assign({}, state, { filters: state.filters.concat([[f, op, v]]) })); },
            orderBy: function (f, dir) { return query(Object.assign({}, state, { orders: state.orders.concat([[f, dir || 'asc']]) })); },
            limit: function (n) { return query(Object.assign({}, state, { limit: n })); },
            startAfter: function () { return query(Object.assign({}, state, { after: Array.prototype.slice.call(arguments) })); },
            get: async function () {
                let docs = (await coll._all()).docs;
                docs.forEach(function (d) { const v = d.data(); reviveTs(v.createdAt); d.data = function () { return v; }; });
                state.filters.forEach(function (fl) { if (fl[1] === '==') docs = docs.filter(function (d) { return d.data()[fl[0]] === fl[2]; }); });
                const orders = state.orders.length ? state.orders : [['__name__', 'asc']];
                const keyed = function (d) {
                    const k = orders.map(function (o) { return isIdField(o[0]) ? d.id : tsNanos(d.data()[o[0]]); });
                    k.id = d.id;
                    return k;
                };
                const cmp = function (ka, kb) {
                    const n = Math.min(orders.length, ka.length, kb.length);
                    for (let i = 0; i < n; i++) {
                        const desc = orders[i][1] === 'desc';
                        let a = ka[i], b = kb[i];
                        if (a === null) a = -Infinity;
                        if (b === null) b = -Infinity;
                        if (a < b) return desc ? 1 : -1;
                        if (a > b) return desc ? -1 : 1;
                    }
                    if (ka.length !== kb.length) return 0;
                    if (orders.some(function (o) { return isIdField(o[0]); })) return 0;
                    const desc = orders[orders.length - 1][1] === 'desc';
                    // A time-only cursor sits on the whole tie: rows with that time are not after it.
                    if (ka.id === undefined || kb.id === undefined || ka.id === kb.id) return 0;
                    return (ka.id < kb.id ? -1 : 1) * (desc ? -1 : 1);
                };
                docs.sort(function (a, b) { return cmp(keyed(a), keyed(b)); });
                if (state.after) {
                    const cur = state.after.map(function (a, i) { return (i > 0 && typeof a === 'string') || isIdField(orders[i] && orders[i][0]) ? a : argNanos(a); });
                    cur.id = typeof state.after[state.after.length - 1] === 'string' && state.after.length > 1 ? state.after[state.after.length - 1] : undefined;
                    docs = docs.filter(function (d) { return cmp(keyed(d), cur) > 0; });
                }
                if (state.limit) docs = docs.slice(0, state.limit);
                return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
            },
        };
        return q;
    }
    const all = coll.get;
    coll._all = all;
    const fresh = function () { return query({ filters: [], orders: [] }); };
    coll.where = function (f, op, v) { return fresh().where(f, op, v); };
    coll.orderBy = function (f, dir) { return fresh().orderBy(f, dir); };
    coll.limit = function (n) { return fresh().limit(n); };
    return coll;
}
const _dbCollection = fake.db.collection;
fake.db.collection = function (name) { return addQuerySupport(_dbCollection.call(fake.db, name)); };

// The live gh-pages gifting.js (before the split), loaded from git so the
// refusal of 'scheduled' is proven against the code that is live.
function loadLiveGifting() {
    if (loadLiveGifting.mod) return loadLiveGifting.mod;
    const cp = require('child_process');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-live-'));
    const tar = cp.execSync('git archive origin/gh-pages functions', { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    cp.execSync('tar -x -C ' + JSON.stringify(dir), { input: tar, maxBuffer: 256 * 1024 * 1024 });
    fs.symlinkSync(fs.realpathSync(path.join(fnRoot, 'node_modules')), path.join(dir, 'functions', 'node_modules'));
    const prevLoad = Module._load;
    Module._load = function (req) { if (req === 'firebase-admin') return fakeAdmin; return origLoad.apply(this, arguments); };
    let mod;
    try { mod = require(path.join(dir, 'functions/src/gifting.js')); } finally { Module._load = prevLoad; }
    require(path.join(dir, 'functions/src/secondFactor')).initSecondFactor({ db: fake.db, admin: fakeAdmin, HttpsError: v1.https.HttpsError });
    fs.rmSync(dir, { recursive: true, force: true });
    loadLiveGifting.mod = mod;
    return mod;
}

Module._load = origLoad;


const v1 = require(require.resolve('firebase-functions/v1', { paths: [fnRoot] }));

require(path.join(fnRoot, 'src/secondFactor')).initSecondFactor({ db: fake.db, admin: fakeAdmin, HttpsError: v1.https.HttpsError });
const P = require(path.join(fnRoot, 'src/factionRacePrizes.js'));
process.env.NWC_URL = 'nostr+walletconnect://example';
process.env.DELETION_HMAC_SECRET = 'test-secret-test-secret-test-secret-1234';
process.env.GCLOUD_PROJECT = 'bitcoin-quest-staging';

const realNow = Date.now;
function monthDoc(committed) { const o = {}; o[BKEY] = { committedSats: committed, otherSats: 0, cipherCaughtUp: true }; return o; }
function committed() { return (fake.db.store[BKEY] || {}).committedSats; }
async function rejects(p) { try { await p; return null; } catch (e) { return e; } }
let clock = null;
Date.now = function () { return clock == null ? realNow() : clock; };
function at(iso) { clock = Date.parse(iso); }
function resetClock() { clock = null; }

const users = {
    winuser1: { emailVerified: true },
    loseuser1: { emailVerified: true },
};
fakeAdmin.auth = function () {
    return {
        getUsers: async function (ids) {
            return { users: ids.filter(function (x) { return users[x.uid] !== null; }).map(function (x) {
                const u = users[x.uid] || {};
                return { uid: x.uid, email: x.uid + '@example.com', emailVerified: u.emailVerified !== false, metadata: { creationTime: new Date(Date.UTC(2025, 0, 1)).toUTCString() } };
            }) };
        },
        getUserByEmail: async function () { const e = new Error('no user'); e.code = 'auth/user-not-found'; throw e; },
        getUser: async function (uid) {
            const u = users[uid] || {};
            return { uid: uid, email: uid + '@example.com', emailVerified: u.emailVerified !== false, providerData: [{ providerId: 'password' }], metadata: { creationTime: new Date(Date.UTC(2025, 0, 1)).toUTCString() } };
        },
    };
};
const realAdmin = { firestore: { FieldValue: fakeAdmin.firestore.FieldValue }, auth: function () { return fakeAdmin.auth(); } };
const ADMIN = { auth: { uid: 'admin1', token: { admin: true, firebase: { sign_in_provider: 'password' } } }, app: {} };
function factionFn() {
    return factionJobs.factory({ stepUp: async function () {},  functionsV1: v1, admin: realAdmin, db: { collection: function () { return fake.db.collection.apply(fake.db, arguments); }, runTransaction: function () { return fake.db.runTransaction.apply(fake.db, arguments); }, getAll: function () { return fake.db.getAll.apply(fake.db, arguments); } }, onDocumentWritten: function () { return function () {}; } }).adminApproveFactionPayout;
}
function breakdownFn() {
    return factionJobs.factory({ functionsV1: v1, admin: realAdmin, db: { collection: function () { return fake.db.collection.apply(fake.db, arguments); }, runTransaction: function () { return fake.db.runTransaction.apply(fake.db, arguments); }, getAll: function () { return fake.db.getAll.apply(fake.db, arguments); } }, onDocumentWritten: function () { return function () {}; } }).adminFactionRaceBreakdown;
}
const RACE = 'race1';
const APPROVE = { raceId: RACE, confirm: 'APPROVE ' + RACE };
// Winners: three shares 40,001 / 40,000 / 40,999 = 121,000.
function raceSeed(extra) {
    const s = {};
    s['config/ageGateHeld'] = { uids: [] };
    s['config/satoshiFavorPayouts'] = { mockWallet: true };
    s['satoshiFavor/factionTotals'] = { raceId: RACE, cyber_hornets: 10000, honey_badgers: 6600 };
    s['faction_race_results/' + RACE] = { breakdownDone: true, awardsDone: true, winner: 'cyber_hornets', loser: 'honey_badgers', payoutStatus: 'awaiting_admin_approval', config: {} };
    s['faction_race_results/' + RACE + '/breakdown/winners'] = { recipients: [
        { uid: 'winuser1', username: 'w1', sats: 40001, contribution: 5000 },
        { uid: 'winuser2', username: 'w2', sats: 40000, contribution: 4999 },
        { uid: 'winuser3', username: 'w3', sats: 40999, contribution: 5100 },
    ] };
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [{ uid: 'loseuser1', username: 'l', sats: 2100, contribution: 900 }] };
    ['winuser1', 'winuser2', 'winuser3'].forEach(function (u, i) {
        s['satoshiFavor/current/contributors/' + u] = { uid: u, faction: 'cyber_hornets', factionPoints: 5000 - i };
        s['users/' + u] = { faction: 'cyber_hornets', over18: true };
    });
    s['satoshiFavor/current/contributors/loseuser1'] = { uid: 'loseuser1', faction: 'honey_badgers', factionPoints: 900 };
    s['users/loseuser1'] = { faction: 'honey_badgers', over18: true };
    return Object.assign(s, extra || {});
}
function winRows() { return Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).sort(); }
function W(id) { return fake.db.store['cipher_wins/' + id]; }
function player(uid) { return { auth: { uid: uid, token: { email: uid + '@example.com', email_verified: true, firebase: { sign_in_provider: 'password' } } }, app: {} }; }
async function claim(uid, id) {
    try { return await gifting.claimCipherWin.run({ winId: id }, player(uid)); }
    catch (e) { return { thrown: true, code: e.code, error: e.message }; }
}
const DEC_20 = '2026-12-20T17:00:00Z';
const JAN1_ET = Date.UTC(2027, 0, 1, 5);
const FEB1_ET = Date.UTC(2027, 1, 1, 5);

test('split: parts are whole sats and add up to the share exactly; odd sat goes to part 1', function () {
    for (let n = 0; n <= 3000; n++) {
        const p = P.splitInstallments(n);
        assert.strictEqual(p[0] + p[1], n);
        assert.ok(Number.isInteger(p[0]) && Number.isInteger(p[1]));
        if (n >= 200) assert.ok(p[0] - p[1] === 0 || p[0] - p[1] === 1);
        else assert.deepStrictEqual(p, [n, 0], 'under 200 paid whole in part 1');
    }
    assert.deepStrictEqual(P.splitInstallments(40001), [20001, 20000]);
    assert.deepStrictEqual(P.splitInstallments(1), [1, 0]);
    assert.deepStrictEqual(P.splitInstallments(121000), [60500, 60500]);
});

test('ET boundary: part 2 opens at 00:00 America/New_York on the 1st, winter and summer, year rollover', function () {
    assert.strictEqual(P.etMonthStartMs('2027-01'), Date.UTC(2027, 0, 1, 5));
    assert.strictEqual(P.etMonthStartMs('2027-02'), Date.UTC(2027, 1, 1, 5));
    assert.strictEqual(P.etMonthStartMs('2027-04'), Date.UTC(2027, 3, 1, 4));
    assert.strictEqual(P.etMonthStartMs('2027-11'), Date.UTC(2027, 10, 1, 4));
    assert.strictEqual(P.etMonthStartMs('2027-12'), Date.UTC(2027, 11, 1, 5));
    // 11:59:59 PM ET Dec 31 is still December; 12:00:00 AM ET Jan 1 is January.
    const dec = P.installmentPlan(Date.UTC(2027, 0, 1, 4, 59, 59));
    assert.deepStrictEqual([dec.firstMonth, dec.secondMonth, dec.secondFromMs], ['2026-12', '2027-01', JAN1_ET]);
    const jan = P.installmentPlan(Date.UTC(2027, 0, 1, 5, 0, 0));
    assert.deepStrictEqual([jan.firstMonth, jan.secondMonth, jan.secondFromMs], ['2027-01', '2027-02', FEB1_ET]);
});

test('approval in December: each share becomes part 1 (claimable now) and part 2 (from Jan 1 ET); sums exact', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results));
    assert.strictEqual(winRows().length, 8, winRows().join(','));
    const expect = { winuser1: [40001, 'winners'], winuser2: [40000, 'winners'], winuser3: [40999, 'winners'], loseuser1: [2100, 'losers'] };
    let total = 0, p1 = 0, p2 = 0;
    Object.keys(expect).forEach(function (u) {
        const base = 'frace_race1_' + expect[u][1] + '_' + u;
        const a = W(base), b = W(base + '_p2');
        assert.ok(a && b, base);
        assert.strictEqual(a.amount + b.amount, expect[u][0], u);
        assert.strictEqual(a.amount - b.amount === 0 || a.amount - b.amount === 1, true);
        assert.strictEqual(a.status, 'claimable');
        assert.strictEqual(b.status, 'scheduled', 'part 2 is scheduled until its date');
        [a, b].forEach(function (r) {
            assert.strictEqual(r.source, 'faction_race');
            assert.strictEqual(r.adminApproved, true);
            assert.strictEqual(r.uid, u);
            assert.strictEqual(r.installments, 2);
            assert.strictEqual(r.shareSats, expect[u][0]);
        });
        assert.strictEqual(a.installment, 1);
        assert.strictEqual(b.installment, 2);
        assert.ok(!a.claimableFromMs, 'part 1 has no start date');
        assert.strictEqual(b.claimableFromMs, JAN1_ET);
        assert.strictEqual(b.secondMonth, '2027-01');
        total += a.amount + b.amount; p1 += a.amount; p2 += b.amount;
    });
    assert.strictEqual(total, 123100);
    assert.strictEqual(p1, 20001 + 20000 + 20500 + 1050);
    assert.strictEqual(p2, 20000 + 20000 + 20499 + 1050);
    assert.strictEqual(committed(), 1000, 'approval pays nothing and touches no budget');
    const w1 = res.results.filter(function (r) { return r.id === 'frace_race1_winners_winuser1'; })[0];
    assert.deepStrictEqual(w1.installments, [{ part: 1, sats: 20001, month: '2026-12' }, { part: 2, sats: 20000, month: '2027-01', claimableFromMs: JAN1_ET }]);
    const audit = fake.db.store['admin_audit_log/faction_payout_approved_race1_b1'];
    assert.strictEqual(audit.installments, 2);
    assert.strictEqual(audit.firstMonth, '2026-12');
    assert.strictEqual(audit.secondFromMs, JAN1_ET);
    resetClock();
});

test('approval in January: part 1 in January, part 2 from Feb 1 ET', async function () {
    at('2027-01-03T15:00:00Z');
    resetDb(raceSeed());
    await factionFn().run(APPROVE, ADMIN);
    const b = W('frace_race1_winners_winuser1_p2');
    assert.strictEqual(b.claimableFromMs, FEB1_ET);
    assert.strictEqual(b.installmentMonth, '2027-01');
    assert.strictEqual(b.secondMonth, '2027-02');
    resetClock();
});

test('retry and double approval: no duplicate rows; a retry in January keeps the December dates and amounts', async function () {
    at(DEC_20);
    resetDb(raceSeed());
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    const before = JSON.stringify(winRows().map(function (k) { return [k, fake.db.store[k]]; }));
    W('frace_race1_winners_winuser1').status = 'paid';
    const paidBefore = JSON.stringify(W('frace_race1_winners_winuser1'));
    at('2027-01-05T15:00:00Z');
    const r2 = await fn.run(APPROVE, ADMIN);
    const r3 = await fn.run(APPROVE, ADMIN);
    assert.strictEqual(winRows().length, 8);
    assert.ok(r2.results.concat(r3.results).every(function (r) { return r.status === 'already_approved'; }));
    assert.strictEqual(JSON.stringify(W('frace_race1_winners_winuser1')), paidBefore, 'paid part 1 untouched');
    assert.strictEqual(W('frace_race1_winners_winuser2_p2').claimableFromMs, JAN1_ET, 'dates not moved by a January retry');
    assert.strictEqual(JSON.stringify(winRows().filter(function (k) { return k !== 'cipher_wins/frace_race1_winners_winuser1'; }).map(function (k) { return [k, fake.db.store[k]]; })),
        JSON.stringify(JSON.parse(before).filter(function (x) { return x[0] !== 'cipher_wins/frace_race1_winners_winuser1'; })));
    resetClock();
});

test('a single-payment row from an approval before the split never gets a part 2 on top', async function () {
    at(DEC_20);
    resetDb(raceSeed());
    fake.db.store['cipher_wins/frace_race1_winners_winuser1'] = { uid: 'winuser1', amount: 40001, status: 'claimable', source: 'faction_race', adminApproved: true };
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.ok(!W('frace_race1_winners_winuser1_p2'));
    assert.strictEqual(W('frace_race1_winners_winuser1').amount, 40001);
    const row = res.results.filter(function (r) { return r.id === 'frace_race1_winners_winuser1'; })[0];
    assert.strictEqual(row.status, 'already_approved');
    assert.strictEqual(row.legacySingle, true);
    resetClock();
});

test('a 1-sat share makes only part 1', async function () {
    at(DEC_20);
    const s = raceSeed();
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [{ uid: 'loseuser1', username: 'l', sats: 1, contribution: 900 }] };
    resetDb(s);
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(W('frace_race1_losers_loseuser1').amount, 1);
    assert.ok(!W('frace_race1_losers_loseuser1_p2'));
    resetClock();
});

test('ineligible players get neither part; part 1 and part 2 run the same claim gates', async function () {
    at(DEC_20);
    const s = raceSeed();
    s['account_locks/winuser2'] = { locked: true };
    s['users/winuser3'].ageUnder18 = true;
    resetDb(s);
    const res = await factionFn().run(APPROVE, ADMIN);
    const by = {}; res.results.forEach(function (r) { by[r.id.split('_').pop()] = r; });
    assert.strictEqual(by.winuser2.status, 'blocked');
    assert.strictEqual(by.winuser3.status, 'blocked');
    ['winuser2', 'winuser3'].forEach(function (u) {
        assert.ok(!W('frace_race1_winners_' + u) && !W('frace_race1_winners_' + u + '_p2'), u);
    });
    assert.strictEqual(winRows().length, 4);
    // Claim time: banned after approval -> both parts refused, nothing reserved.
    at('2027-01-02T15:00:00Z');
    fake.db.store['users/winuser1'].satsDisabled = true;
    const c1 = await claim('winuser1', 'frace_race1_winners_winuser1');
    const c2 = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.ok(c1.thrown || c1.success === false, JSON.stringify(c1));
    assert.ok(c2.thrown || c2.success === false, JSON.stringify(c2));
    assert.strictEqual(W('frace_race1_winners_winuser1').status, 'claimable');
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
    // Someone else's part 2 is refused.
    const other = await claim('loseuser1', 'frace_race1_winners_winuser1_p2');
    assert.ok(other.thrown || other.success === false, JSON.stringify(other));
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled', 'someone else cannot take it');
    resetClock();
});

test('part 2 is refused until 00:00 ET Jan 1 and claimable from that instant; part 1 is claimable at once', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    await factionFn().run(APPROVE, ADMIN);
    at('2027-01-01T04:59:59Z');
    const early = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.strictEqual(early.thrown, true);
    assert.strictEqual(early.code, 'failed-precondition');
    assert.ok(/Part 2 of your faction race prize can be claimed from January 1, 2027 \(Eastern time\)/.test(early.error), early.error);
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
    assert.strictEqual(committed(), 1000, 'early part 2 claim reserves nothing');
    const first = await claim('winuser1', 'frace_race1_winners_winuser1');
    assert.strictEqual(first.success, true, JSON.stringify(first));
    assert.strictEqual(W('frace_race1_winners_winuser1').status, 'paid');
    at('2027-01-01T05:00:00Z');
    const ok = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.strictEqual(ok.success, true, JSON.stringify(ok));
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'paid');
    assert.strictEqual(committed(), 1000 + 20001, 'December counts part 1 only');
    assert.strictEqual(fake.db.store['payout_budget_monthly/2027-01'].committedSats, 20000, 'part 2 counts in January');
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').sharedBudgetMonth, '2027-01');
    const again = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.ok(again.thrown || again.success === false, 'no double claim');
    resetClock();
});

test('part 2 with a missing start date fails closed', async function () {
    at('2027-03-01T12:00:00Z');
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    fake.db.store['cipher_wins/x_p2'] = { uid: 'winuser1', amount: 500, status: 'claimable', source: 'faction_race', adminApproved: true, installments: 2, installment: 2 };
    const r = await claim('winuser1', 'x_p2');
    assert.strictEqual(r.thrown, true);
    assert.strictEqual(W('x_p2').status, 'claimable');
    resetClock();
});

test('budget full: a part that does not fit is held (held_budget), nothing sent; payable after the 1st', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(90000)));
    await factionFn().run(APPROVE, ADMIN);
    const r = await claim('winuser3', 'frace_race1_winners_winuser3');
    assert.strictEqual(r.success, false, JSON.stringify(r));
    assert.strictEqual(r.code, 'monthly-budget');
    assert.strictEqual(W('frace_race1_winners_winuser3').status, 'held_budget');
    assert.strictEqual(committed(), 90000);
    // Part 1 held into January: in January it can be claimed, and part 2 is open too.
    at('2027-01-02T15:00:00Z');
    fake.db.store['payout_budget_monthly/2027-01'] = { committedSats: 0, otherSats: 0, cipherCaughtUp: true };
    const a = await claim('winuser3', 'frace_race1_winners_winuser3');
    assert.strictEqual(a.success, true, JSON.stringify(a));
    const b = await claim('winuser3', 'frace_race1_winners_winuser3_p2');
    assert.strictEqual(b.success, true, JSON.stringify(b));
    assert.strictEqual(fake.db.store['payout_budget_monthly/2027-01'].committedSats, 40999);
    resetClock();
});

test('per-player cap still holds: a stored share above 100,000 is capped first, then split', async function () {
    at(DEC_20);
    const s = raceSeed();
    s['faction_race_results/' + RACE + '/breakdown/winners'] = { recipients: [{ uid: 'winuser1', username: 'w1', sats: 121000, contribution: 5000 }] };
    resetDb(s);
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(W('frace_race1_winners_winuser1').amount, 50000);
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').amount, 50000);
    assert.strictEqual(res.results[0].cappedSats, 21000);
    resetClock();
});

test('admin breakdown shows the split preview months and each part status', async function () {
    at(DEC_20);
    resetDb(raceSeed());
    await factionFn().run(APPROVE, ADMIN);
    
    const d = await breakdownFn().run({}, ADMIN);
    assert.deepStrictEqual([d.splitPreview.firstMonth, d.splitPreview.secondMonth], ['2026-12', '2027-01']);
    const p = d.payouts['frace_race1_winners_winuser1'];
    assert.strictEqual(p.claimStatus, 'claimable');
    assert.strictEqual(p.secondClaimStatus, 'scheduled');
    assert.strictEqual(p.installmentPlan.firstSats, 20001);
    assert.strictEqual(p.installmentPlan.secondSats, 20000);
    resetClock();
});

test('player list marks part 2 locked before its date and shows both parts', async function () {
    at(DEC_20);
    resetDb(raceSeed());
    await factionFn().run(APPROVE, ADMIN);
    // listMyCipherWins uses where/orderBy; call the mapper through the source instead.
    const g = read('functions/src/gifting.js');
    assert.ok(/out\.factionLocked = !\(out\.factionClaimableFromMs && Date\.now\(\) >= out\.factionClaimableFromMs\)/.test(g));
    const c = read('gifting.js');
    assert.ok(/faction race prize, part ' \+ w\.factionInstallment \+ ' of 2'/.test(c));
    assert.ok(/Part 2 can be claimed from /.test(c));
    const a = read('faction-race-prizes.js');
    assert.ok(/Paid in two parts: part 1 is claimable in /.test(a));
    resetClock();
});

test('race2 points between the halves: part 2 pays only the frozen race1 amount; no recompute, no double pay, halves sum to the original total', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    // race1 breakdown frozen at race end (faction_race_results/race1/breakdown/*).
    const frozen = JSON.stringify([
        fake.db.store['faction_race_results/' + RACE + '/breakdown/winners'],
        fake.db.store['faction_race_results/' + RACE + '/breakdown/losers'],
    ]);
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    const ids = winRows();
    assert.strictEqual(ids.length, 8);
    const approved = {};
    ids.forEach(function (k) { approved[k] = fake.db.store[k].amount; });
    // Everyone claims part 1 in December.
    for (const u of ['winuser1', 'winuser2', 'winuser3']) {
        const r = await claim(u, 'frace_race1_winners_' + u);
        assert.strictEqual(r.success, true, u + ' ' + JSON.stringify(r));
    }
    assert.strictEqual((await claim('loseuser1', 'frace_race1_losers_loseuser1')).success, true);

    // race2 starts: totals move to a new raceId and new contributor rows land,
    // including a brand-new player and big points for existing ones.
    fake.db.store['satoshiFavor/factionTotals'] = { raceId: 'race2', cyber_hornets: 300, honey_badgers: 250 };
    fake.db.store['satoshiFavor/current/contributors/winuser1_race2_a'] = { uid: 'winuser1', faction: 'cyber_hornets', factionPoints: 9000 };
    fake.db.store['satoshiFavor/current/contributors/winuser3_race2_a'] = { uid: 'winuser3', faction: 'honey_badgers', factionPoints: 4000 };
    fake.db.store['users/winuser3'].faction = 'honey_badgers';
    fake.db.store['satoshiFavor/current/contributors/newracer_race2_a'] = { uid: 'newracer', faction: 'cyber_hornets', factionPoints: 7000 };
    fake.db.store['users/newracer'] = { faction: 'cyber_hornets', over18: true };
    // The race1 breakdown job running again does not rewrite the frozen record.
    await factionJobs.finishRace(fake.db, fakeAdmin, RACE, Date.now());
    assert.strictEqual(JSON.stringify([
        fake.db.store['faction_race_results/' + RACE + '/breakdown/winners'],
        fake.db.store['faction_race_results/' + RACE + '/breakdown/losers'],
    ]), frozen, 'frozen race1 breakdown unchanged');
    // A second approval attempt (e.g. an admin retry in January) creates nothing new.
    at('2027-01-02T15:00:00Z');
    const retry = await fn.run(APPROVE, ADMIN);
    assert.ok(retry.results.every(function (r) { return r.status === 'already_approved'; }), JSON.stringify(retry.results));
    assert.deepStrictEqual(winRows(), ids, 'no new rows');
    assert.ok(!winRows().some(function (k) { return k.indexOf('newracer') !== -1; }), 'race2-only player gets nothing from race1');

    // Part 2 in January: amounts are exactly the frozen halves.
    let paid2 = 0;
    for (const [u, side] of [['winuser1', 'winners'], ['winuser2', 'winners'], ['winuser3', 'winners'], ['loseuser1', 'losers']]) {
        const id = 'frace_race1_' + side + '_' + u + '_p2';
        assert.strictEqual(W(id).amount, approved['cipher_wins/' + id], id);
        const r = await claim(u, id);
        assert.strictEqual(r.success, true, id + ' ' + JSON.stringify(r));
        paid2 += W(id).amount;
        const again = await claim(u, id);
        assert.ok(again.thrown || again.success === false, 'part 2 not paid twice');
        const p1again = await claim(u, 'frace_race1_' + side + '_' + u);
        assert.ok(p1again.thrown || p1again.success === false, 'part 1 not paid twice');
    }
    assert.deepStrictEqual(winRows(), ids);
    let p1 = 0;
    ids.forEach(function (k) { if (!/_p2$/.test(k)) p1 += fake.db.store[k].amount; });
    assert.strictEqual(p1 + paid2, 40001 + 40000 + 40999 + 2100, 'halves add up to the original race1 total');
    assert.strictEqual(p1, 20001 + 20000 + 20500 + 1050);
    assert.strictEqual(paid2, 20000 + 20000 + 20499 + 1050);
    resetClock();
});

test('approval stays manual and unexported; nothing pays automatically', function () {
    const idx = read('functions/index.js');
    assert.ok(!/exports\.adminApproveFactionPayout\b/.test(idx));
    const jobs = read('functions/src/factionRaceJobs.js');
    assert.ok(!/onSchedule|pubsub|payInvoice/.test(jobs), 'no scheduled or automatic payment in faction jobs');
});


// ── Red Team #555 review fixes + Rewards small-share rule (Dec 23) ──

test('split rule: shares under 200 sats are paid whole in part 1; 200 and up split; sums exact', function () {
    assert.strictEqual(P.SMALL_SHARE_WHOLE_UNDER, 200);
    for (let n = 0; n <= 3000; n++) {
        const p = P.splitInstallments(n);
        assert.strictEqual(p[0] + p[1], n, 'sum ' + n);
        if (n < 200) assert.deepStrictEqual(p, [n, 0], 'whole ' + n);
        else assert.ok(p[0] - p[1] === 0 || p[0] - p[1] === 1, 'odd sat to part 1 ' + n);
    }
    assert.deepStrictEqual([11, 38, 199, 200, 201].map(function (n) { return P.splitInstallments(n); }),
        [[11, 0], [38, 0], [199, 0], [100, 100], [101, 100]]);
});

function smallSeed() {
    const s = raceSeed();
    s['faction_race_results/' + RACE + '/breakdown/winners'] = { recipients: [
        { uid: 'winuser1', username: 'w1', sats: 11, contribution: 50 },
        { uid: 'winuser2', username: 'w2', sats: 38, contribution: 40 },
        { uid: 'winuser3', username: 'w3', sats: 199, contribution: 30 },
        { uid: 'winuser4', username: 'w4', sats: 200, contribution: 20 },
        { uid: 'winuser5', username: 'w5', sats: 201, contribution: 10 },
    ] };
    ['winuser4', 'winuser5'].forEach(function (u) {
        s['satoshiFavor/current/contributors/' + u] = { uid: u, faction: 'cyber_hornets', factionPoints: 20 };
        s['users/' + u] = { faction: 'cyber_hornets', over18: true };
    });
    // Runner-up pot: same rule.
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [
        { uid: 'loseuser1', username: 'l', sats: 38, contribution: 900 },
        { uid: 'loseuser2', username: 'l2', sats: 200, contribution: 800 },
    ] };
    s['satoshiFavor/current/contributors/loseuser2'] = { uid: 'loseuser2', faction: 'honey_badgers', factionPoints: 800 };
    s['users/loseuser2'] = { faction: 'honey_badgers', over18: true };
    return s;
}

test('small shares 11, 38, 199: one whole part 1 row, no part 2; 200 and 201 split; runner-up pot too; totals exact', async function () {
    at(DEC_20);
    resetDb(Object.assign(smallSeed(), monthDoc(1000)));
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results));
    const want = {
        'frace_race1_winners_winuser1': [11, 0], 'frace_race1_winners_winuser2': [38, 0], 'frace_race1_winners_winuser3': [199, 0],
        'frace_race1_winners_winuser4': [100, 100], 'frace_race1_winners_winuser5': [101, 100],
        'frace_race1_losers_loseuser1': [38, 0], 'frace_race1_losers_loseuser2': [100, 100],
    };
    let sum = 0;
    Object.keys(want).forEach(function (id) {
        const a = W(id), b = W(id + '_p2');
        assert.ok(a, id);
        assert.strictEqual(a.amount, want[id][0], id + ' part 1');
        if (want[id][1] === 0) assert.ok(!b, id + ' must have no part 2');
        else { assert.ok(b, id + ' part 2'); assert.strictEqual(b.amount, want[id][1]); assert.strictEqual(b.status, 'scheduled'); }
        sum += a.amount + (b ? b.amount : 0);
    });
    assert.strictEqual(winRows().length, 10, winRows().join(','));
    assert.strictEqual(sum, 11 + 38 + 199 + 200 + 201 + 38 + 200, 'totals add up exactly');
    // Small whole shares can be claimed in December, including the 11-sat share.
    const c = await claim('winuser1', 'frace_race1_winners_winuser1');
    assert.strictEqual(c.success, true, JSON.stringify(c));
    assert.strictEqual(committed(), 1011);
    resetClock();
});

test('retries with small shares: no duplicate rows and no part 2 added later', async function () {
    at(DEC_20);
    resetDb(smallSeed());
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    const ids = winRows();
    at('2027-01-03T15:00:00Z');
    const r2 = await fn.run(APPROVE, ADMIN);
    const r3 = await fn.run(APPROVE, ADMIN);
    assert.ok(r2.results.concat(r3.results).every(function (r) { return r.status === 'already_approved'; }));
    assert.deepStrictEqual(winRows(), ids);
    ['winuser1', 'winuser2', 'winuser3'].forEach(function (u) { assert.ok(!W('frace_race1_winners_' + u + '_p2'), u); });
    assert.ok(!W('frace_race1_losers_loseuser1_p2'));
    resetClock();
});

test('F1: frozen winner whose profile faction changed, or whose contributor rows are gone, is still approved; abuse checks still block', async function () {
    at(DEC_20);
    let s = raceSeed();
    s['users/winuser2'].faction = 'honey_badgers';
    delete s['satoshiFavor/current/contributors/winuser3'];
    resetDb(s);
    let res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results));
    ['winuser2', 'winuser3'].forEach(function (u) {
        assert.ok(W('frace_race1_winners_' + u) && W('frace_race1_winners_' + u + '_p2'), u);
    });
    // Contributor rows gone, but each abuse flag still blocks both parts.
    const flags = [
        function (s) { s['users/winuser3'].multiAccount = true; },
        function (s) { s['account_locks/winuser3'] = { locked: true }; },
        function (s) { s['users/winuser3'].satsDisabled = true; },
        function (s) { s['users/winuser3'].ageUnder18 = true; },
        function (s) { s['users/winuser3'].banned = true; },
        function (s) { delete s['users/winuser3']; },
    ];
    for (const f of flags) {
        s = raceSeed();
        delete s['satoshiFavor/current/contributors/winuser3'];
        f(s);
        resetDb(s);
        res = await factionFn().run(APPROVE, ADMIN);
        const row = res.results.filter(function (r) { return r.id === 'frace_race1_winners_winuser3'; })[0];
        assert.strictEqual(row.status, 'blocked', JSON.stringify(row));
        assert.ok(!W('frace_race1_winners_winuser3') && !W('frace_race1_winners_winuser3_p2'));
    }
    // Faction changed AND flagged: still blocked.
    s = raceSeed(); s['users/winuser2'].faction = 'honey_badgers'; s['users/winuser2'].multiAccount = true;
    resetDb(s);
    res = await factionFn().run(APPROVE, ADMIN);
    assert.ok(!W('frace_race1_winners_winuser2'));
    resetClock();
});

test('F2: part 2 is created as scheduled; the live gh-pages claim and mark-paid refuse it, before and after its date', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(W('frace_race1_winners_winuser1').status, 'claimable');
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
    const live = loadLiveGifting();
    for (const when of [DEC_20, '2027-01-02T15:00:00Z']) {
        at(when);
        if (when !== DEC_20) fake.db.store['payout_budget_monthly/2027-01'] = { committedSats: 0, otherSats: 0, cipherCaughtUp: true };
        const c = await live.claimCipherWin.run({ winId: 'frace_race1_winners_winuser1_p2' }, player('winuser1')).then(function (r) { return r; }, function (e) { return { thrown: true, code: e.code, error: e.message }; });
        assert.ok(c.thrown || c.success === false, when + ' live claim must refuse: ' + JSON.stringify(c));
        assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled', when);
        const m = await live.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser1_p2' }, ADMIN).then(function (r) { return r; }, function (e) { return { thrown: true, code: e.code }; });
        assert.ok(m.thrown || m.success === false, when + ' live mark-paid must refuse');
        assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled', when);
    }
    assert.strictEqual(committed(), 1000);
    // Player list returns the scheduled row (the client shows it).
    const mine = await gifting.listMyCipherWins.run({}, player('winuser1'));
    const p2 = mine.wins.filter(function (w) { return /_p2$/.test(w.id); })[0];
    assert.ok(p2 && p2.status === 'scheduled' && p2.factionInstallment === 2, JSON.stringify(mine.wins));
    const client = read('gifting.js');
    assert.ok(/w\.status === 'scheduled' && w\.factionInstallments === 2 && w\.factionInstallment === 2/.test(client), 'client shows scheduled part 2');
    // New claim code accepts scheduled part 2 from its date.
    at('2027-01-01T05:00:00Z');
    const ok = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.strictEqual(ok.success, true, JSON.stringify(ok));
    resetClock();
});

test('F3: mark-paid refuses part 2 before 00:00 ET Jan 1 (scheduled or old claimable rows) and accepts it after', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(95000)));
    await factionFn().run(APPROVE, ADMIN);
    const m1 = await rejects(gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser1_p2' }, ADMIN));
    assert.ok(m1 && m1.code === 'failed-precondition', JSON.stringify(m1));
    assert.strictEqual(committed(), 95000, 'month unchanged');
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
    // A part 2 row written as claimable by the earlier draft is refused too.
    W('frace_race1_winners_winuser2_p2').status = 'claimable';
    const m2 = await rejects(gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser2_p2' }, ADMIN));
    assert.ok(m2 && m2.code === 'failed-precondition');
    assert.strictEqual(committed(), 95000);
    // Admin list shows the date and flags part 2 as not open.
    const lst = await gifting.adminListCipherWins.run({}, ADMIN);
    const row = lst.wins.filter(function (w) { return w.id === 'frace_race1_winners_winuser1_p2'; })[0];
    assert.ok(row && row.part2NotOpen === true && row.claimableFromMs === JAN1_ET, JSON.stringify(row));
    const client = read('gifting.js');
    assert.ok(/if \(!part2Waiting && \(w\.status !== 'paid' \|\| w\.announced !== true\)\)/.test(client), 'admin list hides Mark paid before the date');
    at('2027-01-01T04:59:59Z');
    assert.ok(await rejects(gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser1_p2' }, ADMIN)));
    at('2027-01-01T05:00:00Z');
    fake.db.store['payout_budget_monthly/2027-01'] = { committedSats: 0, otherSats: 0, cipherCaughtUp: true };
    await gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser1_p2' }, ADMIN);
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'paid');
    assert.strictEqual(fake.db.store['payout_budget_monthly/2027-01'].committedSats, 20000, 'counted in January');
    assert.strictEqual(committed(), 95000, 'December unchanged');
    const lst2 = await gifting.adminListCipherWins.run({}, ADMIN);
    assert.strictEqual(lst2.wins.filter(function (w) { return w.id === 'frace_race1_winners_winuser2_p2'; })[0].part2NotOpen, false);
    resetClock();
});

function auditRows() { return Object.keys(fake.db.store).filter(function (k) { return k.indexOf('admin_audit_log/faction_payout_approved') === 0; }).sort(); }

test('F4: clearing a blocked player and approving again writes a new audit row for the rows it creates', async function () {
    at(DEC_20);
    const s = raceSeed();
    s['users/winuser2'].multiAccount = true;
    resetDb(s);
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(auditRows().length, 1);
    assert.strictEqual(fake.db.store[auditRows()[0]].created, 3);
    // Retry with nothing new: no new audit row.
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(auditRows().length, 1);
    delete fake.db.store['users/winuser2'].multiAccount;
    await factionFn().run(APPROVE, ADMIN);
    assert.ok(W('frace_race1_winners_winuser2') && W('frace_race1_winners_winuser2_p2'));
    const rows = auditRows();
    assert.strictEqual(rows.length, 2, rows.join(','));
    assert.strictEqual(fake.db.store[rows[0]].created, 3, 'first record kept');
    const retry = fake.db.store[rows.filter(function (k) { return /_retry_/.test(k); })[0]];
    assert.strictEqual(retry.created, 1);
    assert.deepStrictEqual(retry.createdIds, ['frace_race1_winners_winuser2']);
    assert.strictEqual(retry.retry, true);
    resetClock();
});

test('F5: abuse flags set after approval block faction claims (part 1 and part 2); ordinary cipher wins unchanged', async function () {
    const flags = [
        function () { fake.db.store['users/winuser1'].multiAccount = true; },
        function () { fake.db.store['account_locks/winuser1'] = { locked: true }; },
        function () { fake.db.store['users/winuser1'].ageUnder18 = true; },
        function () { fake.db.store['users/winuser1'].ageConfirmBlocked = true; },
    ];
    for (const f of flags) {
        at(DEC_20);
        resetDb(Object.assign(raceSeed(), monthDoc(1000)));
        await factionFn().run(APPROVE, ADMIN);
        f();
        at('2027-01-02T15:00:00Z');
        fake.db.store['payout_budget_monthly/2027-01'] = { committedSats: 0, otherSats: 0, cipherCaughtUp: true };
        const a = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
        const b = await claim('winuser1', 'frace_race1_winners_winuser1');
        assert.ok(a.thrown || a.success === false, 'part 2 ' + JSON.stringify(a));
        assert.ok(b.thrown || b.success === false, 'part 1 ' + JSON.stringify(b));
        assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
        assert.strictEqual(fake.db.store['payout_budget_monthly/2027-01'].committedSats, 0);
    }
    // Ordinary cipher win by a multi-account-flagged player: today's behavior.
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    fake.db.store['cipher_wins/plain1'] = { uid: 'winuser1', username: 'w1', amount: 100, status: 'claimable' };
    fake.db.store['users/winuser1'].multiAccount = true;
    const o = await claim('winuser1', 'plain1');
    assert.strictEqual(o.success, true, JSON.stringify(o));
    resetClock();
});

test('F6: budget month read before midnight ET Jan 1, transaction after: part 2 refused with retry, nothing charged to December', async function () {
    at(DEC_20);
    resetDb(Object.assign(raceSeed(), monthDoc(5000)));
    await factionFn().run(APPROVE, ADMIN);
    fake.db.store['payout_budget_monthly/2027-01'] = { committedSats: 0, otherSats: 0, cipherCaughtUp: true };
    const orig = budget.prepare;
    async function straddle(fn, before, after) {
        at(before);
        budget.prepare = async function () { const r = await orig.apply(this, arguments); clock = Date.parse(after); return r; };
        try { return await fn(); } finally { budget.prepare = orig; }
    }
    const c = await straddle(function () { return claim('winuser1', 'frace_race1_winners_winuser1_p2'); }, '2027-01-01T04:59:59.900Z', '2027-01-01T05:00:00.100Z');
    assert.ok(c.thrown || c.success === false, JSON.stringify(c));
    assert.strictEqual(committed(), 5000, 'December not charged');
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'scheduled');
    const m = await straddle(function () { return rejects(gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser2_p2' }, ADMIN)); }, '2027-01-01T04:59:59.900Z', '2027-01-01T05:00:00.100Z');
    assert.ok(m, 'mark-paid refused across midnight');
    assert.strictEqual(committed(), 5000);
    // Retry after midnight charges January.
    at('2027-01-01T05:00:01Z');
    const ok = await claim('winuser1', 'frace_race1_winners_winuser1_p2');
    assert.strictEqual(ok.success, true, JSON.stringify(ok));
    assert.strictEqual(fake.db.store['payout_budget_monthly/2027-01'].committedSats, 20000);
    assert.strictEqual(committed(), 5000);
    resetClock();
});

test('F7: breakdown accepts a validated raceId so race1 stays readable after race2 starts; bad ids refused', async function () {
    at(DEC_20);
    resetDb(raceSeed());
    await factionFn().run(APPROVE, ADMIN);
    fake.db.store['satoshiFavor/factionTotals'] = { raceId: 'race2', cyber_hornets: 300, honey_badgers: 250 };
    const cur = await breakdownFn().run({}, ADMIN);
    assert.strictEqual(cur.raceId, 'race2', 'no raceId keeps current behavior');
    const old = await breakdownFn().run({ raceId: 'race1' }, ADMIN);
    assert.strictEqual(old.raceId, 'race1');
    assert.strictEqual(old.dryRun, false);
    assert.strictEqual(Object.keys(old.payouts).length, 4);
    for (const bad of ['../x', 'a b', 'x'.repeat(41), 5]) {
        const e = await rejects(breakdownFn().run({ raceId: bad }, ADMIN));
        assert.ok(e && e.code === 'invalid-argument', JSON.stringify(bad));
    }
    const nf = await rejects(breakdownFn().run({ raceId: 'race9' }, ADMIN));
    assert.ok(nf && nf.code === 'not-found');
    resetClock();
});

test('F7: adminListCipherWins pages past 100 rows; default unchanged for existing callers', async function () {
    at(DEC_20);
    const s = raceSeed();
    for (let i = 0; i < 230; i++) {
        const ms = Date.UTC(2026, 10, 1) + i * 60000;
        s['cipher_wins/w' + String(i).padStart(3, '0')] = { uid: 'u' + i, amount: 100, status: 'paid', createdAt: { ms: ms, toMillis: function () { return ms; } } };
    }
    resetDb(s);
    const d = await gifting.adminListCipherWins.run({}, ADMIN);
    assert.strictEqual(d.wins.length, 100);
    assert.ok(d.nextCursor && typeof d.nextCursor.id === 'string');
    const big = await gifting.adminListCipherWins.run({ limit: 500 }, ADMIN);
    assert.strictEqual(big.wins.length, 230);
    assert.strictEqual(big.nextCursor, null);
    let all = [], cursor = null, pages = 0;
    do {
        const p = await gifting.adminListCipherWins.run(cursor ? { cursor: cursor } : {}, ADMIN);
        all = all.concat(p.wins.map(function (w) { return w.id; }));
        cursor = p.nextCursor;
        pages++;
    } while (cursor && pages < 10);
    assert.strictEqual(pages, 3);
    assert.strictEqual(new Set(all).size, 230, 'every row once');
    resetClock();
});

// ── Rewards #555 text fix: small shares read as one payment (Dec 23) ──
function textSeed() {
    const s = smallSeed();
    s['faction_race_results/' + RACE + '/breakdown/winners'].recipients[0].sats = 150;
    return s;
}
const ID150 = 'frace_race1_winners_winuser1';
const ID200 = 'frace_race1_winners_winuser4';
async function myRow(uid, id) {
    const mine = await gifting.listMyCipherWins.run({}, player(uid));
    return mine.wins.filter(function (w) { return w.id === id; })[0];
}
// Minimal DOM so the real client _renderMyWins can run and its text be read.
function miniDom(wins) {
    function El(tag) { this.tagName = tag; this.children = []; this.style = {}; this._t = ''; this.className = ''; }
    El.prototype.appendChild = function (c) { this.children.push(c); return c; };
    Object.defineProperty(El.prototype, 'textContent', { get: function () { return this._t + this.children.map(function (c) { return c.textContent; }).join(''); }, set: function (v) { this._t = String(v); } });
    Object.defineProperty(El.prototype, 'innerHTML', { get: function () { return ''; }, set: function () { this.children = []; this._t = ''; } });
    const src = read('gifting.js');
    const a = src.indexOf('function _btn('), b = src.indexOf('\n}\n', a) + 3;
    const c = src.indexOf('function _card('), d = src.indexOf('\n}\n', c) + 3;
    const e = src.indexOf('async function _renderMyWins('), f = src.indexOf('\n}\n', e) + 3;
    assert.ok(a > 0 && c > 0 && e > 0);
    const vm = require('vm');
    const sandbox = {
        document: { createElement: function (tag) { return new El(tag); } },
        _callCF: async function () { return { data: { wins: wins } }; },
        window: {}, console: console,
    };
    vm.createContext(sandbox);
    vm.runInContext(src.slice(a, b) + src.slice(c, d) + src.slice(e, f) + '\nthis.render = _renderMyWins;', sandbox);
    return async function () {
        const host = new El('div');
        await sandbox.render(host);
        // host: heading, then one card per shown row; card: mid (title, text) [+ Claim]
        return host.children.slice(1).map(function (card) {
            const mid = card.children[0];
            return { title: mid.children[0]._t, text: mid.children[1]._t, claim: card.children.length > 1 };
        });
    };
}

test('single payment: 150 and 199 rows carry singlePayment and label "Faction race pot of sats"; 200 and 201 rows unchanged', async function () {
    at(DEC_20);
    resetDb(textSeed());
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results));
    [ID150, 'frace_race1_winners_winuser2', 'frace_race1_winners_winuser3', 'frace_race1_losers_loseuser1'].forEach(function (id) {
        const w = W(id);
        assert.strictEqual(w.singlePayment, true, id);
        assert.strictEqual(w.cipherLabel, 'Faction race pot of sats', id);
        assert.strictEqual(w.installments, 2, id + ' installments kept');
        assert.strictEqual(w.installment, 1, id);
        assert.strictEqual(w.status, 'claimable', id);
        assert.strictEqual(w.amount, w.shareSats, id + ' whole share');
        assert.ok(!W(id + '_p2'), id + ' no part 2');
    });
    assert.strictEqual(W(ID150).amount, 150);
    [ID200, 'frace_race1_winners_winuser5', 'frace_race1_losers_loseuser2'].forEach(function (id) {
        const w = W(id);
        assert.ok(!('singlePayment' in w), id + ' split row has no flag');
        assert.strictEqual(w.cipherLabel, 'Faction race pot of sats, part 1 of 2', id);
        assert.strictEqual(w.installments, 2, id);
        assert.ok(W(id + '_p2'), id + ' part 2');
        assert.ok(!('singlePayment' in W(id + '_p2')), id + ' part 2 has no flag');
        assert.strictEqual(W(id + '_p2').cipherLabel, 'Faction race pot of sats, part 2 of 2', id);
    });
    // Retry keeps the flag and adds nothing.
    const ids = winRows();
    const r2 = await factionFn().run(APPROVE, ADMIN);
    assert.ok(r2.results.every(function (r) { return r.status === 'already_approved'; }));
    assert.deepStrictEqual(winRows(), ids);
    assert.strictEqual(W(ID150).singlePayment, true);
    // Player list passes the flag through only for single-payment rows.
    const p150 = await myRow('winuser1', ID150);
    assert.ok(p150 && p150.factionSinglePayment === true && p150.factionInstallments === 2 && p150.factionShareSats === 150, JSON.stringify(p150));
    const p200 = await myRow('winuser4', ID200);
    assert.ok(p200 && !('factionSinglePayment' in p200) && p200.factionInstallments === 2, JSON.stringify(p200));
    // Admin list shows the single-payment label.
    const lst = await gifting.adminListCipherWins.run({ limit: 500 }, ADMIN);
    assert.strictEqual(lst.wins.filter(function (w) { return w.id === ID150; })[0].cipherLabel, 'Faction race pot of sats');
    assert.strictEqual(lst.wins.filter(function (w) { return w.id === ID200; })[0].cipherLabel, 'Faction race pot of sats, part 1 of 2');
    // Admin split note.
    assert.ok(/An odd sat goes to part 1\. Shares under 200 sats are paid in one part\.<\/div>/.test(read('faction-race-prizes.js')));
    resetClock();
});

test('My Wins text: 150 single payment in claimable, paying, unknown, held and paid; 200 keeps two-part text; no flag reads as before', async function () {
    at(DEC_20);
    resetDb(textSeed());
    await factionFn().run(APPROVE, ADMIN);
    const base150raw = await myRow('winuser1', ID150);
    const base200 = await myRow('winuser4', ID200);
    const base199 = await myRow('winuser3', 'frace_race1_winners_winuser3');
    const p2of200 = await myRow('winuser4', ID200 + '_p2');
    assert.ok(base199 && base199.factionSinglePayment === true && base199.amount === 199, JSON.stringify(base199));
    assert.ok(base150raw && base200 && p2of200);
    const noFlag150 = Object.assign({}, base150raw); delete noFlag150.factionSinglePayment;
    const TWO = {
        claimable: 'Your share is 200 sats, paid in two parts. Part 1 is ready to claim now (December 2026). Part 2 opens on the 1st of January 2027.',
        paying: 'Your share is 200 sats, paid in two parts. Payment in progress',
        unknown: 'Your share is 200 sats, paid in two parts. Payment needs confirmation. Don\'t claim again — Phil will sort it out.',
        held_budget: 'Your share is 200 sats, paid in two parts. This month\'s sats payouts couldn\'t fit this part, so it is saved and can be claimed after the 1st.',
        pending: 'Your share is 200 sats, paid in two parts. Phil pays this part.',
    };
    const ONE = {
        claimable: 'Ready to claim now.',
        paying: 'Payment in progress',
        unknown: 'Payment needs confirmation. Don\'t claim again — Phil will sort it out.',
        held_budget: 'This month\'s sats payouts couldn\'t fit this prize, so it is saved and can be claimed after the 1st.',
        pending: 'Phil pays this prize.',
    };
    for (const st of ['claimable', 'paying', 'unknown', 'held_budget', 'pending']) {
      for (const base150 of [base150raw, base199]) {
        const one = await miniDom([Object.assign({}, base150, { status: st })])();
        assert.strictEqual(one.length, 1, st + ' single row shown');
        assert.strictEqual(one[0].title, base150.amount.toLocaleString() + ' sats · faction race prize', st);
        assert.strictEqual(one[0].text, ONE[st], st);
        assert.ok(!/part|two parts/i.test(one[0].title + ' ' + one[0].text), st + ' no part wording');
        assert.strictEqual(one[0].claim, st === 'claimable' || st === 'held_budget', st + ' Claim button');

        const two = await miniDom([Object.assign({}, base200, { status: st })])();
        assert.strictEqual(two.length, 1, st + ' 200 row shown');
        assert.strictEqual(two[0].title, '100 sats · faction race prize, part 1 of 2', st);
        assert.strictEqual(two[0].text, TWO[st], st);

        // A row without the flag (e.g. written before this fix) reads as before.
        const old = await miniDom([Object.assign({}, noFlag150, { status: st })])();
        assert.strictEqual(old[0].title, '150 sats · faction race prize, part 1 of 2', st);
        assert.strictEqual(old[0].text, TWO[st].replace('200 sats', '150 sats'), st);
      }
    }
    // Part 2 of the 200 share, before its date.
    const p2 = await miniDom([p2of200])();
    assert.strictEqual(p2[0].title, '100 sats · faction race prize, part 2 of 2');
    assert.ok(/^Your share is 200 sats, paid in two parts\. Part 2 can be claimed from /.test(p2[0].text), p2[0].text);
    // Paid rows are not listed in My Wins, with or without the flag.
    for (const w of [base150raw, base199, base200, noFlag150]) assert.strictEqual((await miniDom([Object.assign({}, w, { status: 'paid' })])()).length, 0);
    resetClock();
});

test('single payment: claim and mark-paid still work and send no part wording', async function () {
    at(DEC_20);
    resetDb(Object.assign(textSeed(), monthDoc(1000)));
    await factionFn().run(APPROVE, ADMIN);
    const c = await claim('winuser1', ID150);
    assert.strictEqual(c.success, true, JSON.stringify(c));
    assert.ok(!/part/i.test(JSON.stringify(c)), JSON.stringify(c));
    assert.strictEqual(W(ID150).status, 'paid');
    assert.strictEqual(committed(), 1150);
    await gifting.adminMarkCipherWinPaid.run({ winId: 'frace_race1_winners_winuser3' }, ADMIN);
    assert.strictEqual(W('frace_race1_winners_winuser3').status, 'paid');
    resetClock();
});


// QA #555: adminListCipherWins paging skipped rows that share one createdAt.
function tsOf(seconds, nanoseconds) {
    return { seconds: seconds, nanoseconds: nanoseconds, ms: seconds * 1000 + Math.floor(nanoseconds / 1e6), toMillis: function () { return this.ms; } };
}
function seedWins(rows) {
    const s = {};
    rows.forEach(function (r) { s['cipher_wins/' + r[0]] = { uid: 'u_' + r[0], amount: 100, status: 'paid', createdAt: r[1] }; });
    resetDb(s);
}
// Follows whatever cursor the server returns: the old code pages with startAfterMs.
function pageArgs(cursor, limit) {
    const a = {};
    if (limit) a.limit = limit;
    if (cursor !== null && cursor !== undefined) {
        if (typeof cursor === 'number') a.startAfterMs = cursor; else a.cursor = cursor;
    }
    return a;
}
async function pageAll(limit, maxPages) {
    let all = [], cursor = null, pages = 0;
    do {
        const p = await gifting.adminListCipherWins.run(pageArgs(cursor, limit), ADMIN);
        all = all.concat(p.wins.map(function (w) { return w.id; }));
        cursor = p.nextCursor;
        pages++;
    } while (cursor && pages < (maxPages || 50));
    return { all: all, pages: pages, stuck: !!cursor };
}
function checkOnce(all, ids, label) {
    assert.strictEqual(new Set(all).size, all.length, label + ': duplicate rows');
    assert.deepStrictEqual(all.slice().sort(), ids.slice().sort(), label + ': every row exactly once (got ' + all.length + ' of ' + ids.length + ')');
}

for (const size of [50, 100, 500]) {
    test('QA paging: 151 rows with one createdAt, page size ' + size + ', every row exactly once', async function () {
        const t = tsOf(1797800000, 123456000);
        const ids = [];
        const rows = [];
        for (let i = 0; i < 151; i++) { const id = 'tie' + String(i).padStart(3, '0'); ids.push(id); rows.push([id, t]); }
        seedWins(rows);
        const r = await pageAll(size);
        assert.ok(!r.stuck, 'paging did not end');
        checkOnce(r.all, ids, 'size ' + size);
        // Newest first, ties by document id descending.
        assert.deepStrictEqual(r.all, ids.slice().sort().reverse());
        assert.strictEqual(r.pages, size >= 151 ? 1 : Math.ceil(151 / size));
    });
}

test('QA paging: default call with no arguments still returns the newest 100 in the same order', async function () {
    const rows = [];
    for (let i = 0; i < 151; i++) rows.push(['tie' + String(i).padStart(3, '0'), tsOf(1797800000, 0)]);
    for (let i = 0; i < 20; i++) rows.push(['new' + String(i).padStart(2, '0'), tsOf(1797900000 + i * 60, 0)]);
    seedWins(rows);
    const d = await gifting.adminListCipherWins.run({}, ADMIN);
    const want = [];
    for (let i = 19; i >= 0; i--) want.push('new' + String(i).padStart(2, '0'));
    for (let i = 150; i >= 71; i--) want.push('tie' + String(i).padStart(3, '0'));
    assert.deepStrictEqual(d.wins.map(function (w) { return w.id; }), want);
    assert.deepStrictEqual(d.nextCursor, { seconds: 1797800000, nanoseconds: 0, id: 'tie071' });
    const none = await gifting.adminListCipherWins.run(undefined, ADMIN);
    assert.deepStrictEqual(none.wins.map(function (w) { return w.id; }), want);
});

test('QA paging: different times with page breaks inside ties, every row exactly once', async function () {
    const rows = [];
    const ids = [];
    // Groups of 1..9 rows sharing a time, newest group first, 45 rows.
    let n = 0;
    for (let g = 0; g < 9; g++) {
        for (let k = 0; k <= g; k++) { const id = 'g' + g + '_' + k; rows.push([id, tsOf(1797800000 - g * 3600, 0)]); ids.push(id); n++; }
    }
    assert.strictEqual(n, 45);
    seedWins(rows);
    for (const size of [2, 4, 5, 7, 10]) {
        const r = await pageAll(size);
        assert.ok(!r.stuck, 'paging did not end');
        checkOnce(r.all, ids, 'size ' + size);
    }
});

test('QA paging: cursor keeps nanoseconds, so rows inside one millisecond are not skipped', async function () {
    const rows = [
        ['ns_a', tsOf(1797800000, 900000700)],
        ['ns_b', tsOf(1797800000, 900000500)],
        ['ns_c', tsOf(1797800000, 900000300)],
        ['ns_d', tsOf(1797800000, 100000000)],
    ];
    seedWins(rows);
    const p1 = await gifting.adminListCipherWins.run({ limit: 1 }, ADMIN);
    assert.deepStrictEqual(p1.wins.map(function (w) { return w.id; }), ['ns_a']);
    assert.deepStrictEqual(p1.nextCursor, { seconds: 1797800000, nanoseconds: 900000700, id: 'ns_a' });
    const r = await pageAll(1);
    checkOnce(r.all, ['ns_a', 'ns_b', 'ns_c', 'ns_d'], 'nanoseconds');
    assert.deepStrictEqual(r.all, ['ns_a', 'ns_b', 'ns_c', 'ns_d']);
});

test('QA paging: malformed cursor refused; old startAfterMs refused', async function () {
    seedWins([['a', tsOf(1797800000, 0)], ['b', tsOf(1797700000, 0)]]);
    const bad = [
        'abc', 5, true, [], [1797800000, 'a'],
        {}, { seconds: 1797800000, nanoseconds: 0 },
        { seconds: '1797800000', nanoseconds: 0, id: 'a' },
        { seconds: 1797800000.5, nanoseconds: 0, id: 'a' },
        { seconds: 1797800000, nanoseconds: -1, id: 'a' },
        { seconds: 1797800000, nanoseconds: 1e9, id: 'a' },
        { seconds: 1797800000, nanoseconds: 0, id: '' },
        { seconds: 1797800000, nanoseconds: 0, id: 'x/y' },
        { seconds: 1797800000, nanoseconds: 0, id: '..' },
        { seconds: 1797800000, nanoseconds: 0, id: '__x__' },
        { seconds: 1797800000, nanoseconds: 0, id: 7 },
        { seconds: NaN, nanoseconds: 0, id: 'a' },
    ];
    for (const c of bad) {
        let code = null;
        try { await gifting.adminListCipherWins.run({ cursor: c }, ADMIN); } catch (e) { code = e.code; }
        assert.strictEqual(code, 'invalid-argument', 'cursor ' + JSON.stringify(c));
    }
    let code = null;
    try { await gifting.adminListCipherWins.run({ startAfterMs: 1797800000000 }, ADMIN); } catch (e) { code = e.code; }
    assert.strictEqual(code, 'invalid-argument', 'startAfterMs refused');
    // A good cursor still works, and null means the first page.
    const ok = await gifting.adminListCipherWins.run({ cursor: { seconds: 1797800000, nanoseconds: 0, id: 'a' } }, ADMIN);
    assert.deepStrictEqual(ok.wins.map(function (w) { return w.id; }), ['b']);
    const first = await gifting.adminListCipherWins.run({ cursor: null }, ADMIN);
    assert.deepStrictEqual(first.wins.map(function (w) { return w.id; }), ['a', 'b']);
});


function sameJson(a, b, m) { assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m); }
// Admin screen "Load more" (client gifting.js renderCipherWinsAdmin) on a minimal DOM.
const vmAdmin = require('vm');
function adminDom(handler) {
    function El(tag) { this.tagName = tag; this.children = []; this.style = {}; this._t = ''; this.parentNode = null; this.disabled = false; }
    El.prototype.appendChild = function (c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; };
    El.prototype.removeChild = function (c) { this.children = this.children.filter(function (x) { return x !== c; }); c.parentNode = null; return c; };
    Object.defineProperty(El.prototype, 'textContent', { get: function () { return this._t + this.children.map(function (c) { return c.textContent; }).join(''); }, set: function (v) { this._t = String(v); this.children = []; } });
    Object.defineProperty(El.prototype, 'innerHTML', { get: function () { return this._html || ''; }, set: function (v) { this.children = []; this._t = ''; this._html = String(v); } });
    const src = read('gifting.js');
    const a = src.indexOf('function _btn('), b = src.indexOf('\n}\n', a) + 3;
    const e = src.indexOf('window.renderCipherWinsAdmin = async function(container) {'), f = src.indexOf('\n};\n', e) + 4;
    assert.ok(a > 0 && e > 0);
    const calls = [];
    const sandbox = {
        document: { createElement: function (tag) { return new El(tag); }, getElementById: function () { return null; } },
        _callCF: async function (name, args) { calls.push({ name: name, args: args }); return handler(name, args, calls.length); },
        _esc: function (x) { return String(x); },
        _toast: function () {},
        window: { _isAdminClaim: true }, console: console,
    };
    vmAdmin.createContext(sandbox);
    vmAdmin.runInContext(src.slice(a, b) + src.slice(e, f), sandbox);
    const host = new El('div');
    const all = function (node, out) { node.children.forEach(function (c) { out.push(c); all(c, out); }); return out; };
    return {
        calls: calls,
        host: host,
        render: function () { return sandbox.window.renderCipherWinsAdmin(host); },
        cards: function () { return host.children.filter(function (c) { return /^\d[\d,]* sats — /.test(c.children[0] ? c.children[0]._t : ''); }).map(function (c) { return c.children[1]._t; }); },
        heading: function () { return host.children[0] ? host.children[0]._t : ''; },
        button: function () { return all(host, []).filter(function (c) { return c.tagName === 'button' && /Load more|Loading|Try again/.test(c._t); })[0] || null; },
        text: function () { return host.textContent + (host._html || ''); },
    };
}
function winPage(ids, next) {
    return { data: { wins: ids.map(function (id) { return { id: id, uid: 'u_' + id, username: 'n_' + id, amount: 100, status: 'paid', announced: true }; }), nextCursor: next } };
}
const tick = function () { return new Promise(function (r) { setImmediate(r); }); };

test('client: admin list Load more appends the next page once, skips repeats, hides when done', async function () {
    const c1 = { seconds: 1, nanoseconds: 0, id: 'b' };
    const c2 = { seconds: 1, nanoseconds: 0, id: 'c' };
    let release;
    const ui = adminDom(function (name, args, n) {
        if (!args.cursor) return winPage(['a', 'b'], c1);
        if (args.cursor === c1) return new Promise(function (r) { release = function () { r(winPage(['b', 'c'], c2)); }; });
        return winPage(['d'], null);
    });
    await ui.render();
    sameJson(ui.calls[0], { name: 'adminListCipherWins', args: {} }, 'first page call unchanged');
    sameJson(ui.cards(), ['@n_a · cipher  · key their own · roll ?', '@n_b · cipher  · key their own · roll ?']);
    assert.strictEqual(ui.heading(), 'Cipher sats wins (2)');
    const btn = ui.button();
    assert.ok(btn && btn._t === 'Load more', 'Load more shown when there is a next page');
    const p = btn.onclick();
    await tick();
    assert.strictEqual(btn.disabled, true, 'disabled while loading');
    await btn.onclick(); // second tap while loading does nothing
    assert.strictEqual(ui.calls.length, 2);
    sameJson(ui.calls[1].args, { cursor: c1 });
    release();
    await p;
    sameJson(ui.cards().map(function (t) { return t.split(' ')[0]; }), ['@n_a', '@n_b', '@n_c'], 'b not repeated');
    assert.strictEqual(ui.heading(), 'Cipher sats wins (3)');
    assert.strictEqual(btn.disabled, false);
    assert.strictEqual(btn._t, 'Load more');
    assert.strictEqual(ui.host.children[ui.host.children.length - 1], btn.parentNode, 'button stays below the rows just loaded');
    await btn.onclick();
    sameJson(ui.calls[2].args, { cursor: c2 });
    sameJson(ui.cards().map(function (t) { return t.split(' ')[0]; }), ['@n_a', '@n_b', '@n_c', '@n_d']);
    assert.strictEqual(ui.button(), null, 'button gone on the last page');
});

test('client: admin list Load more shows an error with retry; no button when one page holds everything', async function () {
    const c1 = { seconds: 1, nanoseconds: 0, id: 'a' };
    let fail = true;
    const ui = adminDom(function (name, args) {
        if (!args.cursor) return winPage(['a'], c1);
        if (fail) { fail = false; throw new Error('network down');
        }
        return winPage(['b'], null);
    });
    await ui.render();
    const btn = ui.button();
    await btn.onclick();
    assert.ok(/Could not load more wins\. network down/.test(ui.text()), ui.text());
    assert.strictEqual(btn._t, 'Try again');
    assert.strictEqual(btn.disabled, false);
    sameJson(ui.cards().map(function (t) { return t.split(' ')[0]; }), ['@n_a']);
    await btn.onclick();
    sameJson(ui.calls[2].args, { cursor: c1 }, 'retry asks for the same page');
    sameJson(ui.cards().map(function (t) { return t.split(' ')[0]; }), ['@n_a', '@n_b']);
    assert.ok(!/Could not load more wins/.test(ui.text()));

    const one = adminDom(function () { return winPage(['a', 'b'], null); });
    await one.render();
    assert.strictEqual(one.button(), null);
    assert.strictEqual(one.heading(), 'Cipher sats wins (2)');
    assert.strictEqual(one.cards().length, 2);
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
