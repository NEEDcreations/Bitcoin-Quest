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
const { makeDb } = require('/tmp/rufus-raceprize/wt/tests/helpers-fake-firestore');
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
const origLoad = Module._load;
Module._load = function (req) {
    if (req === 'firebase-admin') return fakeAdmin;
    return origLoad.apply(this, arguments);
};
const gifting = require(path.join(fnRoot, 'src/gifting.js'));
const factionJobs = require(path.join(fnRoot, 'src/factionRaceJobs.js'));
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
    return factionJobs.factory({ functionsV1: v1, admin: realAdmin, db: { collection: function () { return fake.db.collection.apply(fake.db, arguments); }, runTransaction: function () { return fake.db.runTransaction.apply(fake.db, arguments); }, getAll: function () { return fake.db.getAll.apply(fake.db, arguments); } }, onDocumentWritten: function () { return function () {}; } }).adminApproveFactionPayout;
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
        assert.ok(p[0] - p[1] === 0 || p[0] - p[1] === 1);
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
        [a, b].forEach(function (r) {
            assert.strictEqual(r.status, 'claimable');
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
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'claimable');
    // Someone else's part 2 is refused.
    const other = await claim('loseuser1', 'frace_race1_winners_winuser1_p2');
    assert.ok(other.thrown || other.success === false, JSON.stringify(other));
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'claimable', 'someone else cannot take it');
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
    assert.strictEqual(W('frace_race1_winners_winuser1_p2').status, 'claimable');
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
    assert.strictEqual(p.secondClaimStatus, 'claimable');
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

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
