// adminMarkCipherWinPaid monthly counting + audit + App Check, and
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
// adminMarkCipherWinPaid requires a fresh admin step-up; the fake store below
// gets a fresh TOTP proof for admin1 before every mark call.
require(path.join(fnRoot, 'src/secondFactor.js')).initSecondFactor({
    db: fake.db, admin: fakeAdmin, HttpsError: Module.createRequire(path.join(fnRoot, 'src/gifting.js'))('firebase-functions/v1').https.HttpsError,
});
const STEP_PROOF = 'b'.repeat(32);
function seedStepUp() {
    const now = Date.now();
    fake.db.store['totp_secrets/admin1'] = { enabled: true, enabledAt: now - 3 * 86400000 };
    fake.db.store['totp_fresh_proofs/admin1_adminMarkCipherWinPaid'] = {
        uid: 'admin1', action: 'adminMarkCipherWinPaid', proofId: STEP_PROOF, consumed: false,
        verifiedAtMs: now, expiresAtMs: now + 300000,
    };
}
const factionJobs = require(path.join(fnRoot, 'src/factionRaceJobs.js'));
Module._load = origLoad;

const ADMIN = { auth: { uid: 'admin1', token: { admin: true, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: 'password' } } }, app: {} };
const PLAYER = { auth: { uid: 'p1', token: { firebase: { sign_in_provider: 'password' } } }, app: {} };

function monthDoc(committed) { const o = {}; o[BKEY] = { committedSats: committed, otherSats: 0, cipherCaughtUp: true }; return o; }
function committed() { return (fake.db.store[BKEY] || {}).committedSats; }
function win(id) { return fake.db.store['cipher_wins/' + id]; }
function audit(id) { return fake.db.store['admin_audit_log/cipher_win_paid_' + id]; }
async function mark(id, ctx) {
    if (!ctx) seedStepUp();
    return gifting.adminMarkCipherWinPaid.run(ctx ? { winId: id } : { winId: id, freshProofId: STEP_PROOF }, ctx || ADMIN);
}
async function rejects(p) { try { await p; return null; } catch (e) { return e; } }

test('counted when not counted: claimable win with no sharedBudgetMonth adds its amount and stamps the month', async function () {
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'claimable' } }));
    await mark('w1');
    assert.strictEqual(committed(), 1500);
    assert.strictEqual(win('w1').status, 'paid');
    assert.strictEqual(win('w1').sharedBudgetMonth, MONTH);
});

test('G1: old paying / unknown wins with no sharedBudgetMonth are counted now', async function () {
    for (const st of ['paying', 'unknown', 'pending', 'held_budget']) {
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 250, roll: 1331, status: st } }));
        await mark('w1');
        assert.strictEqual(committed(), 1250, st);
        assert.strictEqual(win('w1').sharedBudgetMonth, MONTH, st);
    }
});

test('not double-counted when already reserved this month (paying, unknown)', async function () {
    for (const st of ['paying', 'unknown']) {
        resetDb(Object.assign(monthDoc(1500), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: st, sharedBudgetMonth: MONTH } }));
        await mark('w1');
        assert.strictEqual(committed(), 1500, st);
        assert.strictEqual(win('w1').sharedBudgetMonth, MONTH, st);
        assert.strictEqual(audit('w1').addedSats, 0, st);
    }
});

test('reserved in an earlier month and never released: not re-added, old stamp kept', async function () {
    resetDb(Object.assign(monthDoc(200), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'unknown', sharedBudgetMonth: PREV } }));
    await mark('w1');
    assert.strictEqual(committed(), 200);
    assert.strictEqual(win('w1').sharedBudgetMonth, PREV);
    assert.strictEqual(audit('w1').countedMonth, PREV);
    assert.strictEqual(audit('w1').addedSats, 0);
});

test('G2: claimable / held_budget with a stale earlier-month stamp is not re-added (release clears the stamp)', async function () {
    resetDb(Object.assign(monthDoc(200), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'claimable', sharedBudgetMonth: PREV } }));
    await mark('w1');
    assert.strictEqual(committed(), 200);
});

test('adds past the cap (records a payment already made), no over-cap confirm', async function () {
    resetDb(Object.assign(monthDoc(99000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 121000, status: 'claimable', source: 'faction_race' } }));
    await mark('w1');
    assert.strictEqual(committed(), 220000);
});

test('audit doc written in the same transaction with admin, amount, previous status, month, committed before/after', async function () {
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'pending' } }));
    await mark('w1');
    const a = audit('w1');
    assert.ok(a, 'audit doc exists');
    assert.strictEqual(a.action, 'markCipherWinPaid');
    assert.strictEqual(a.winId, 'w1');
    assert.strictEqual(a.adminUid, 'admin1');
    assert.strictEqual(a.amount, 500);
    assert.strictEqual(a.prevStatus, 'pending');
    assert.strictEqual(a.month, MONTH);
    assert.strictEqual(a.addedSats, 500);
    assert.strictEqual(a.committedBefore, 1000);
    assert.strictEqual(a.committedAfter, 1500);
    assert.ok(a.ts && typeof a.ts.ms === 'number', 'server timestamp');
});

test('repeat call does not double-count: announced paid win is refused; unannounced paid win only re-announces', async function () {
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'claimable' } }));
    await mark('w1');
    assert.strictEqual(committed(), 1500);
    const e = await rejects(mark('w1'));
    assert.ok(e && e.code === 'already-exists', 'third state refused: ' + (e && e.code));
    assert.strictEqual(committed(), 1500);
    // Nacho failed earlier: paid but not announced.
    fake.db.store['cipher_wins/w1'].announced = false;
    await mark('w1');
    assert.strictEqual(committed(), 1500);
    assert.strictEqual(audit('w1').prevStatus, 'claimable', 'audit keeps the first mark');
});

test('non-admin and signed-out callers are refused and nothing is written', async function () {
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'claimable' } }));
    const e1 = await rejects(mark('w1', PLAYER));
    const e2 = await rejects(mark('w1', {}));
    assert.strictEqual(e1 && e1.code, 'permission-denied');
    assert.strictEqual(e2 && e2.code, 'unauthenticated');
    assert.strictEqual(committed(), 1000);
    assert.strictEqual(win('w1').status, 'claimable');
    assert.ok(!audit('w1'));
});

test('enforceAppCheck is set on adminMarkCipherWinPaid, and the client waits for the App Check token (F4)', function () {
    const g = read('functions/src/gifting.js');
    assert.ok(/const adminMarkCipherWinPaid = functionsV1\.runWith\(\{[^}]*\benforceAppCheck: true\b[^}]*\}\)\.https\.onCall/.test(g));
    const r = read('ranking.js');
    const list = r.slice(r.indexOf('var APP_CHECK_CALLABLES = {'), r.indexOf('};', r.indexOf('var APP_CHECK_CALLABLES = {')));
    assert.ok(/\badminMarkCipherWinPaid: 1,/.test(list), 'adminMarkCipherWinPaid in APP_CHECK_CALLABLES');
    assert.ok(!/\badminApproveFactionPayout: 1,/.test(list), 'unexported function is not listed');
});

test('adminApproveFactionPayout stays UNEXPORTED, guards intact, no App Check runWith (Red Team #486 F1/F2)', function () {
    const idx = read('functions/index.js');
    assert.ok(!/exports\.adminApproveFactionPayout\b/.test(idx));
    assert.ok(/const NEVER_EXPORTED = Object\.freeze\(\['adminApproveFactionPayout'\]\);/.test(read('functions/src/killSwitch.js')));
    assert.ok(/const NEVER_DEPLOY = \[\'adminApproveFactionPayout'\];/.test(read('functions/scripts/runtime-sa-plan.js')));
    const j = read('functions/src/factionRaceJobs.js');
    assert.ok(/const adminApproveFactionPayout = functionsV1\.https\.onCall\(/.test(j));
});

test('admin Approve & pay button is hidden, with the pending security step-up note', function () {
    const c = read('faction-race-prizes.js');
    assert.ok(!/id="frpApprove"/.test(c));
    assert.ok(/Payout approval pending security step-up\./.test(c));
});

test('F5: malformed or future sharedBudgetMonth is counted and stamped with the current month', async function () {
    const next = (function () { const p = MONTH.split('-').map(Number); const d = new Date(Date.UTC(p[0], p[1], 15)); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); })();
    for (const stamp of ['garbage', '2026-13', '2026-1', '2026/12', next]) {
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/w1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'unknown', sharedBudgetMonth: stamp } }));
        await mark('w1');
        assert.strictEqual(committed(), 1500, stamp);
        assert.strictEqual(win('w1').sharedBudgetMonth, MONTH, stamp);
        assert.strictEqual(audit('w1').addedSats, 500, stamp);
    }
});

// ---- faction approve ----
const v1 = require(require.resolve('firebase-functions/v1', { paths: [fnRoot] }));
const realAdmin = {
    firestore: { FieldValue: fakeAdmin.firestore.FieldValue },
    auth: function () {
        return { getUsers: async function (ids) {
            return { users: ids.map(function (x) {
                return { uid: x.uid, email: x.uid + '@example.com', emailVerified: true, metadata: { creationTime: new Date(Date.UTC(2025, 0, 1)).toUTCString() } };
            }) };
        } };
    },
};
function factionFn() {
    return factionJobs.factory({ functionsV1: v1, admin: realAdmin, db: { collection: function () { return fake.db.collection.apply(fake.db, arguments); }, runTransaction: function () { return fake.db.runTransaction.apply(fake.db, arguments); }, getAll: function () { return fake.db.getAll.apply(fake.db, arguments); } }, onDocumentWritten: function () { return function () {}; } }).adminApproveFactionPayout;
}
const RACE = 'race1';
function raceSeed() {
    const s = {};
    s['faction_race_results/' + RACE] = { breakdownDone: true, winner: 'cyber_hornets', loser: 'honey_badgers', payoutStatus: 'awaiting_admin_approval', config: {} };
    s['faction_race_results/' + RACE + '/breakdown/winners'] = { recipients: [{ uid: 'winuser1', username: 'w', sats: 121000, contribution: 5000 }] };
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [{ uid: 'loseuser1', username: 'l', sats: 210, contribution: 900 }] };
    s['satoshiFavor/current/contributors/winuser1'] = { uid: 'winuser1', faction: 'cyber_hornets', factionPoints: 5000 };
    s['satoshiFavor/current/contributors/loseuser1'] = { uid: 'loseuser1', faction: 'honey_badgers', factionPoints: 900 };
    s['users/winuser1'] = { faction: 'cyber_hornets' };
    s['users/loseuser1'] = { faction: 'honey_badgers' };
    return s;
}
const APPROVE = { raceId: RACE, confirm: 'APPROVE ' + RACE };

test('faction approve: admin-gated and confirm text required', async function () {
    resetDb(raceSeed());
    const fn = factionFn();
    const e1 = await rejects(fn.run(APPROVE, PLAYER));
    const e2 = await rejects(fn.run(APPROVE, {}));
    const e3 = await rejects(fn.run({ raceId: RACE, confirm: 'yes' }, ADMIN));
    assert.strictEqual(e1 && e1.code, 'permission-denied');
    assert.strictEqual(e2 && e2.code, 'unauthenticated');
    assert.strictEqual(e3 && e3.code, 'invalid-argument');
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).length, 0);
});

test('faction approve: creates claimable cipher_wins rows for claimCipherWin, pays nothing, touches no budget', async function () {
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const res = await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results));
    const rows = Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; });
    assert.strictEqual(rows.length, 2);
    rows.forEach(function (k) {
        const r = fake.db.store[k];
        assert.strictEqual(r.status, 'claimable');
        assert.strictEqual(r.source, 'faction_race');
        assert.strictEqual(r.adminApproved, true);
        assert.ok(!r.sharedBudgetMonth);
    });
    assert.strictEqual(fake.db.store['cipher_wins/frace_race1_winners_winuser1'].amount, 100000, 'F7: capped at the monthly budget');
    assert.strictEqual(committed(), 1000, 'approval does not change the monthly counter');
    const jobs = read('functions/src/factionRaceJobs.js');
    const body = jobs.slice(jobs.indexOf('const adminApproveFactionPayout'), jobs.indexOf('return { onFactionTotalsWritten'));
    assert.ok(!/payInvoice|nwc|addCommittedIn|reserveIn|payout_budget_monthly/.test(body), 'no payment or budget write in approve');
});

test('faction approve: idempotent, a second approve creates no duplicate rows and does not reset a claimed row', async function () {
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    fake.db.store['cipher_wins/frace_race1_winners_winuser1'].status = 'paid';
    const res2 = await fn.run(APPROVE, ADMIN);
    const rows = Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; });
    assert.strictEqual(rows.length, 2);
    assert.ok(res2.results.every(function (r) { return r.status === 'already_approved'; }), JSON.stringify(res2.results));
    assert.strictEqual(fake.db.store['cipher_wins/frace_race1_winners_winuser1'].status, 'paid');
});

test('R1: the client no longer calls adminApproveFactionPayout, and the pending note stays', function () {
    const c = read('faction-race-prizes.js');
    assert.ok(!/adminApproveFactionPayout/.test(c.replace(/\/\/[^\n]*/g, '')), 'no client call');
    assert.ok(!/frpApprove'\)/.test(c) && !/id="frpApprove"/.test(c), 'no approve button or handler');
    assert.ok(/Payout approval pending security step-up\./.test(c));
});

test('claimCipherWin reserves faction rows against the monthly cap (source check)', function () {
    const g = read('functions/src/gifting.js');
    const claim = g.slice(g.indexOf('const claimCipherWin = '), g.indexOf('function winForUser'));
    assert.ok(/win\.source === 'faction_race' && win\.adminApproved === true/.test(claim));
    assert.ok(/monthlyBudget\.decideCipherWinBudget\(/.test(claim));
});

test('F6: approval skips seed-locked and confirmed under-18/kids recipients; unconfirmed 18+ still gets a row', async function () {
    const seed = Object.assign(raceSeed(), monthDoc(1000));
    seed['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [
        { uid: 'loseuser1', username: 'l', sats: 210, contribution: 900 },
        { uid: 'locked1', username: 'k', sats: 100, contribution: 800 },
        { uid: 'kid1', username: 'm', sats: 100, contribution: 700 },
    ] };
    seed['satoshiFavor/current/contributors/locked1'] = { uid: 'locked1', faction: 'honey_badgers', factionPoints: 800 };
    seed['satoshiFavor/current/contributors/kid1'] = { uid: 'kid1', faction: 'honey_badgers', factionPoints: 700 };
    seed['users/locked1'] = { faction: 'honey_badgers', over18: true };
    seed['account_locks/locked1'] = { locked: true };
    seed['users/kid1'] = { faction: 'honey_badgers', over18: true, ageUnder18: true };
    resetDb(seed);
    const res = await factionFn().run(APPROVE, ADMIN);
    const by = {}; res.results.forEach(function (r) { by[r.id.split('_').pop()] = r; });
    assert.strictEqual(by.winuser1.status, 'claimable', 'unconfirmed 18+ stays in: ' + JSON.stringify(res.results));
    assert.strictEqual(by.loseuser1.status, 'claimable');
    assert.strictEqual(by.locked1.status, 'blocked');
    assert.ok(/seed guard/.test(by.locked1.error));
    assert.strictEqual(by.kid1.status, 'blocked');
    assert.ok(/18/.test(by.kid1.error));
    assert.ok(!fake.db.store['cipher_wins/frace_race1_losers_locked1']);
    assert.ok(!fake.db.store['cipher_wins/frace_race1_losers_kid1']);
});

test('F3: approval writes create-only admin_audit_log/faction_payout_approved_{raceId}_b{n}; retry keeps the first record', async function () {
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    const key = 'admin_audit_log/faction_payout_approved_' + RACE + '_b1';
    const a = fake.db.store[key];
    assert.ok(a, 'audit row exists');
    assert.strictEqual(a.action, 'approveFactionPayout');
    assert.strictEqual(a.adminUid, 'admin1');
    assert.strictEqual(a.raceId, RACE);
    assert.strictEqual(a.created, 2);
    assert.strictEqual(a.totalSats, 100210, 'F7: winner share capped at 100,000');
    assert.strictEqual(a.cappedUnspentSats, 21000);
    assert.strictEqual(a.batch, 1);
    assert.ok(a.ts, 'timestamp');
    fake.db.store[key].adminUid = 'first-admin';
    await fn.run(APPROVE, ADMIN);
    assert.strictEqual(fake.db.store[key].adminUid, 'first-admin', 'retry does not overwrite');
});

test('F8: retry does not mark an existing cipher_wins row blocked when the recipient became ineligible', async function () {
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const fn = factionFn();
    await fn.run(APPROVE, ADMIN);
    fake.db.store['users/winuser1'].faction = 'honey_badgers';
    fake.db.store['account_locks/loseuser1'] = { locked: true };
    const res2 = await fn.run(APPROVE, ADMIN);
    res2.results.forEach(function (r) { assert.strictEqual(r.status, 'already_approved', JSON.stringify(r)); });
    assert.strictEqual(fake.db.store['faction_race_results/' + RACE + '/payouts/frace_race1_winners_winuser1'].status, 'already_approved');
    assert.strictEqual(res2.failed, 0);
    assert.strictEqual(fake.db.store['faction_race_results/' + RACE].payoutStatus, 'approved');
});

test('R2: cipher_wins rows and the audit row commit in one transaction; a failed audit write leaves no rows', async function () {
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const fn = factionFn();
    const commitsBefore = fake.db.commits();
    await fn.run(APPROVE, ADMIN);
    assert.ok(fake.db.store['cipher_wins/frace_race1_winners_winuser1']);
    assert.ok(fake.db.store['admin_audit_log/faction_payout_approved_' + RACE + '_b1']);
    const jobs = read('functions/src/factionRaceJobs.js');
    const body = jobs.slice(jobs.indexOf('const adminApproveFactionPayout'), jobs.indexOf('return { onFactionTotalsWritten'));
    assert.strictEqual((body.match(/db\.runTransaction\(/g) || []).length, 1, 'one transaction');
    assert.ok(/t\.create\(auditRef/.test(body) && /t\.create\(db\.collection\('cipher_wins'\)/.test(body), 'both creates inside the transaction');
    assert.ok(!/winRef\.create|admin_audit_log'\)\.doc\([^)]*\)\.create/.test(body), 'no create outside the transaction');
    // Audit row pre-exists but is unreadable as missing? Simulate failure: make the audit create throw.
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const orig = fake.db.runTransaction;
    fake.db.runTransaction = function (f) {
        return orig.call(fake.db, async function (t) {
            const c = t.create;
            t.create = function (r, data) {
                if (r.path.indexOf('admin_audit_log/') === 0) throw new Error('audit write failed');
                return c.call(t, r, data);
            };
            return f(t);
        });
    };
    let err = null;
    try { await fn.run(APPROVE, ADMIN); } catch (e) { err = e; }
    fake.db.runTransaction = orig;
    assert.ok(err, 'approval fails when the audit write fails');
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).length, 0, 'no cipher_wins rows without the audit row');
    // Retry after the failure creates rows and the audit row together.
    await fn.run(APPROVE, ADMIN);
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).length, 2);
    assert.ok(fake.db.store['admin_audit_log/faction_payout_approved_' + RACE + '_b1']);
});

test('F7: approval caps a stored share above the monthly budget and records the unspent part', async function () {
    const budget = require(path.join(fnRoot, 'src/monthlySatsBudget'));
    resetDb(Object.assign(raceSeed(), monthDoc(1000)));
    const res = await factionFn().run(APPROVE, ADMIN);
    const w = fake.db.store['cipher_wins/frace_race1_winners_winuser1'];
    assert.strictEqual(w.amount, budget.CAP_SATS);
    const row = res.results.filter(function (r) { return r.id === 'frace_race1_winners_winuser1'; })[0];
    assert.strictEqual(row.sats, budget.CAP_SATS);
    assert.strictEqual(row.cappedSats, 21000);
    assert.strictEqual(row.uncappedSats, 121000);
    assert.strictEqual(fake.db.store['faction_race_results/' + RACE + '/payouts/frace_race1_winners_winuser1'].cappedSats, 21000);
    assert.strictEqual(fake.db.store['cipher_wins/frace_race1_losers_loseuser1'].amount, 210, 'shares under the cap unchanged');
});

function bigRaceSeed(nLosers) {
    const s = raceSeed();
    const recips = [];
    for (let i = 0; i < nLosers; i++) {
        const uid = 'loser' + String(i).padStart(4, '0');
        recips.push({ uid: uid, username: uid, sats: 10, contribution: 100 });
        s['satoshiFavor/current/contributors/' + uid] = { uid: uid, faction: 'honey_badgers', factionPoints: 100 };
        s['users/' + uid] = { faction: 'honey_badgers' };
    }
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: recips };
    return s;
}

test('L1: approval is split into batches of at most 200 recipients, each transaction with its own create-only audit row', async function () {
    resetDb(Object.assign(bigRaceSeed(450), monthDoc(1000)));
    const fn = factionFn();
    let txCount = 0;
    const writesPerTx = [];
    const orig = fake.db.runTransaction;
    fake.db.runTransaction = function (f) {
        const paths = new Set();
        let approvalTx = false;
        return orig.call(fake.db, function (t) {
            ['set', 'create', 'update', 'delete'].forEach(function (m) {
                const o = t[m];
                t[m] = function (r) {
                    if (r) paths.add(r.path);
                    if (r && /^(cipher_wins|admin_audit_log)\//.test(r.path)) approvalTx = true;
                    return o.apply(t, arguments);
                };
            });
            return f(t);
        }).then(function (r) { if (approvalTx) { txCount++; writesPerTx.push(paths.size); } return r; });
    };
    const res = await fn.run(APPROVE, ADMIN);
    fake.db.runTransaction = orig;
    assert.strictEqual(res.results.length, 451);
    assert.strictEqual(res.failed, 0, JSON.stringify(res.results.filter(function (r) { return !r.ok; }).slice(0, 3)));
    assert.strictEqual(txCount, 3, '451 recipients = 3 batches of at most 200');
    writesPerTx.forEach(function (w) { assert.ok(w <= 201 && w < 500, 'docs written in one transaction: ' + w); });
    const audits = Object.keys(fake.db.store).filter(function (k) { return k.indexOf('admin_audit_log/faction_payout_approved_') === 0; }).sort();
    assert.deepStrictEqual(audits, [1, 2, 3].map(function (n) { return 'admin_audit_log/faction_payout_approved_' + RACE + '_b' + n; }));
    assert.strictEqual(audits.reduce(function (n, k) { return n + fake.db.store[k].created; }, 0), 451);
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).length, 451);
    // Retry: no duplicates, every row already_approved, audit rows kept.
    fake.db.store[audits[1]].adminUid = 'first-admin';
    const res2 = await fn.run(APPROVE, ADMIN);
    assert.ok(res2.results.every(function (r) { return r.status === 'already_approved'; }));
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }).length, 451);
    assert.strictEqual(fake.db.store[audits[1]].adminUid, 'first-admin');
});

test('L1: exactly 200 recipients is one batch; 201 is two', async function () {
    resetDb(Object.assign(bigRaceSeed(199), monthDoc(1000)));
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('admin_audit_log/faction_payout_approved_') === 0; }).length, 1);
    resetDb(Object.assign(bigRaceSeed(200), monthDoc(1000)));
    await factionFn().run(APPROVE, ADMIN);
    assert.strictEqual(Object.keys(fake.db.store).filter(function (k) { return k.indexOf('admin_audit_log/faction_payout_approved_') === 0; }).length, 2);
});

// ── PR #397 blockers: sender receipts and legacy wins without a roll ──
const rollProof = require(path.join(fnRoot, 'src/cipherRollProof'));
const TEST_ROLL_SECRET = 'unit-test-cipher-roll-secret';
const CUTOVER = Date.parse('2026-12-17T21:30:00.000Z');
function ts(ms) { return { toMillis: function () { return ms; }, seconds: Math.floor(ms / 1000) }; }
function findSenderOpen(minSats) {
    for (let i = 0; i < 400000; i++) {
        const o = rollProof.openCipherReward(TEST_ROLL_SECRET, { cipherId: 'cipherS' + i, openerUid: 'opener1', keyId: 'keyS' + i, nowMs: Date.now() });
        if (o && o.reward.rewardType === 'sats' && o.reward.satsAmount >= minSats) return { i: i, opened: o };
    }
    throw new Error('no sender prize found');
}
function receiptFields(o) {
    const r = o.reward;
    return {
        roll: o.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId,
        commitment: r.commitment, receiptMac: o.receiptMac, rolledXp: r.rolledXp || 0, rolledTickets: r.rolledTickets || 0,
        rewardType: 'sats',
    };
}

test('blocker 1: sender win >= 1,000 sats with openerUid passes receipt verification and can be marked paid', async function () {
    process.env.CIPHER_ROLL_SECRET = TEST_ROLL_SECRET;
    try {
        const f = findSenderOpen(1000);
        const base = Object.assign({
            uid: 'sender9', username: 'sender', amount: f.opened.reward.satsAmount, cipherId: 'cipherS' + f.i, keyId: 'keyS' + f.i,
            keySentBy: 'sender9', keyOrigin: 'share', status: 'pending', createdAt: ts(Date.now()),
        }, receiptFields(f.opened));
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/s1': Object.assign({ openerUid: 'opener1' }, base) }));
        await mark('s1');
        assert.strictEqual(win('s1').status, 'paid');
        assert.strictEqual(committed(), 1000 + f.opened.reward.satsAmount);

        // Old row shape: sender row without openerUid must NOT fall back to the sender uid.
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/s2': base }));
        const e = await rejects(mark('s2'));
        assert.ok(e && e.code === 'failed-precondition', 'sender row without openerUid refused: ' + (e && e.code));
        assert.strictEqual(win('s2').status, 'pending');

        // Wrong openerUid is a forged receipt.
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/s3': Object.assign({ openerUid: 'someoneElse' }, base) }));
        const e3 = await rejects(mark('s3'));
        assert.ok(e3 && e3.code === 'failed-precondition', 'wrong openerUid refused');

        // Non-sender row without openerUid still falls back to uid (the opener).
        const openerRow = Object.assign({}, base, { uid: 'opener1', keyOrigin: 'peer', keySentBy: 'sender9' });
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/s4': openerRow }));
        await mark('s4');
        assert.strictEqual(win('s4').status, 'paid');

        // Source check: decryptCipher stores openerUid on the sender win row.
        const g = read('functions/src/gifting.js');
        const shareWin = g.slice(g.indexOf("const shareWinRef = db.collection('cipher_wins').doc();"), g.indexOf('t.set(shareRef, {'));
        assert.ok(/openerUid: uid,/.test(shareWin), 'sender cipher_wins row stores openerUid');
    } finally {
        delete process.env.CIPHER_ROLL_SECRET;
    }
});

test('blocker 2: legacy pre-cutover win with no roll can be marked paid; post-cutover or forged wins cannot', async function () {
    process.env.CIPHER_ROLL_SECRET = TEST_ROLL_SECRET;
    try {
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l1': { uid: 'u1', username: 'a', amount: 5000, status: 'pending', createdAt: ts(CUTOVER - 86400000) } }));
        await mark('l1');
        assert.strictEqual(win('l1').status, 'paid');
        assert.strictEqual(committed(), 6000);

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l2': { uid: 'u1', username: 'a', amount: 5000, status: 'pending', createdAt: ts(CUTOVER + 60000) } }));
        let e = await rejects(mark('l2'));
        assert.ok(e && e.code === 'failed-precondition', 'post-cutover win without roll refused');
        assert.strictEqual(win('l2').status, 'pending');

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l3': { uid: 'u1', username: 'a', amount: 5000, status: 'pending' } }));
        e = await rejects(mark('l3'));
        assert.ok(e && e.code === 'failed-precondition', 'no-roll win without createdAt refused');

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l4': { uid: 'u1', username: 'a', amount: 100000, roll: 331, status: 'pending', createdAt: ts(CUTOVER - 86400000) } }));
        e = await rejects(mark('l4'));
        assert.ok(e && e.code === 'failed-precondition', 'forged amount refused');

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l5': { uid: 'u1', username: 'a', amount: 500, roll: -5, status: 'pending', createdAt: ts(CUTOVER - 86400000) } }));
        e = await rejects(mark('l5'));
        assert.ok(e && e.code === 'failed-precondition', 'bad roll refused');

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l6': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'pending', createdAt: ts(CUTOVER - 86400000) } }));
        await mark('l6');
        assert.strictEqual(win('l6').status, 'paid');

        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l7': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'pending', createdAt: ts(CUTOVER + 60000) } }));
        // Schema 1 win (roll stored, no receipt) written after the old cutover
        // but before the schema 3 deploy: checked on the roll and payable.
        await mark('l7');
        assert.strictEqual(win('l7').status, 'paid', 'schema 1 win with a matching roll after the old cutover is payable');

        const f = findSenderOpen(1000);
        const tampered = Object.assign({ uid: 'opener1', username: 'a', amount: f.opened.reward.satsAmount, cipherId: 'cipherS' + f.i, keyId: 'keyS' + f.i, status: 'pending', createdAt: ts(Date.now()) }, receiptFields(f.opened));
        tampered.receiptMac = tampered.receiptMac.replace(/^./, function (c) { return c === '0' ? '1' : '0'; });
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/l8': tampered }));
        e = await rejects(mark('l8'));
        assert.ok(e && e.code === 'failed-precondition', 'tampered receipt refused');
    } finally {
        delete process.env.CIPHER_ROLL_SECRET;
    }
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
