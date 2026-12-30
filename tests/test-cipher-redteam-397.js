// PR #397 review follow-ups: cipher win audit schema gating, admin open
// lookup receipt check, share record fields for the auditor, runtime service
// account roles, and admin mark-paid checks. In-memory Firestore only.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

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
// Query support (where / orderBy / limit) on top of the shared fake.
(function addQueries() {
    const db = fake.db;
    const base = db.collection;
    db.collection = function (name) {
        const c = base.call(db, name);
        const filters = [];
        c.where = function (field, op, value) { filters.push([field, op, value]); return c; };
        c.orderBy = function () { return c; };
        c.limit = function () { return c; };
        c.get = async function () {
            const docs = Object.keys(db.store).filter(function (k) {
                return k.indexOf(name + '/') === 0 && k.slice(name.length + 1).indexOf('/') === -1;
            }).map(function (k) {
                const v = JSON.parse(JSON.stringify(db.store[k]));
                return { id: k.split('/').pop(), exists: true, data: function () { return v; } };
            }).filter(function (d) {
                return filters.every(function (f) { return f[1] === '==' && d.data()[f[0]] === f[2]; });
            });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
        };
        return c;
    };
})();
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
const fnRequire = Module.createRequire(path.join(fnRoot, 'src/gifting.js'));
require(path.join(fnRoot, 'src/secondFactor.js')).initSecondFactor({
    db: fake.db, admin: fakeAdmin, HttpsError: fnRequire('firebase-functions/v1').https.HttpsError,
});
Module._load = origLoad;
const rollProof = require(path.join(fnRoot, 'src/cipherRollProof'));
const verifyScript = require(path.join(root, 'scripts/verify-cipher-open.js'));
const { RUNTIME_SERVICE_ACCOUNTS, EXTRA_ROLES } = require(path.join(fnRoot, 'src/runtimeServiceAccounts.js'));

const SECRET = 'unit-test-cipher-roll-secret';
process.env.CIPHER_ROLL_SECRET = SECRET;
const STEP_PROOF = 'c'.repeat(32);
function seedStepUp() {
    const now = Date.now();
    fake.db.store['totp_secrets/admin1'] = { enabled: true, enabledAt: now - 3 * 86400000 };
    fake.db.store['totp_fresh_proofs/admin1_adminMarkCipherWinPaid'] = {
        uid: 'admin1', action: 'adminMarkCipherWinPaid', proofId: STEP_PROOF, consumed: false,
        verifiedAtMs: now, expiresAtMs: now + 300000,
    };
}
const ADMIN = { auth: { uid: 'admin1', token: { admin: true, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: 'password' } } }, app: {} };
const ADMIN_NO_STEP = { auth: { uid: 'admin1', token: { admin: true, firebase: { sign_in_provider: 'password' } } }, app: {} };
function monthDoc(committed) { const o = {}; o[BKEY] = { committedSats: committed, otherSats: 0, cipherCaughtUp: true }; return o; }
function committed() { return (fake.db.store[BKEY] || {}).committedSats; }
function win(id) { return fake.db.store['cipher_wins/' + id]; }
function audit(id) { return fake.db.store['admin_audit_log/cipher_win_paid_' + id]; }
async function mark(id, opts) {
    opts = opts || {};
    if (opts.stepUp !== false) seedStepUp();
    const data = { winId: id };
    if (opts.stepUp !== false) data.freshProofId = STEP_PROOF;
    return gifting.adminMarkCipherWinPaid.run(data, opts.ctx || ADMIN);
}
async function rejects(p) { try { await p; return null; } catch (e) { return e; } }
function ts(ms) { return { toMillis: function () { return ms; }, seconds: Math.floor(ms / 1000) }; }
const CUTOVER = Date.parse('2026-12-17T21:30:00.000Z');

function findOpen(pred, prefix) {
    for (let i = 0; i < 2000000; i++) {
        const o = rollProof.openCipherReward(SECRET, { cipherId: (prefix || 'cipherR') + i, openerUid: 'opener1', keyId: 'keyR' + i, nowMs: Date.now() });
        if (o && pred(o.reward)) return { i: i, cipherId: (prefix || 'cipherR') + i, keyId: 'keyR' + i, opened: o };
    }
    throw new Error('no matching open found');
}
function schema3Win(f, extra) {
    const r = f.opened.reward;
    return Object.assign({
        uid: 'opener1', openerUid: 'opener1', username: 'a', amount: r.satsAmount, cipherId: f.cipherId, keyId: f.keyId,
        roll: r.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId, commitment: r.commitment,
        receiptMac: f.opened.receiptMac, rolledXp: r.rolledXp || 0, rolledTickets: r.rolledTickets || 0,
        rewardType: 'sats', status: 'pending', createdAt: ts(Date.now()),
    }, extra || {});
}

const crypto = require('crypto');
// Schema 3 jackpot receipts for unit tests. A real 1M or 10M open is a
// 1-in-1e9 / 1-in-1e12 event, so it cannot be found by searching. Instead the
// test harness forces ONLY the roll derivation (the HMAC labelled
// bq-cipher-roll-v1) to roll 0 (10,000,000) or roll 1 (1,000,000) while the
// receipt is built and while it is checked. The period seed, commitment and
// receipt HMAC are computed for real by the production code, and prize,
// MAC, commitment and roll-recompute checks all run unmocked. Every call
// made while building or checking a jackpot receipt goes through
// withForcedRoll; the stripped-downgrade regression checks below also run
// with no override at all.
function withForcedRoll(roll, fn) {
    const orig = crypto.createHmac;
    crypto.createHmac = function (alg, key) {
        const h = orig.call(crypto, alg, key);
        const ups = [];
        const ou = h.update.bind(h);
        const od = h.digest.bind(h);
        h.update = function (d, e) { ups.push(Buffer.isBuffer(d) ? d.toString() : String(d)); return ou(d, e); };
        h.digest = function (enc) {
            if (ups.join('').indexOf('bq-cipher-roll-v1:') === 0) {
                const b = Buffer.alloc(32);
                b.writeBigUInt64BE(BigInt(roll), 0);
                return enc ? b.toString(enc) : b;
            }
            return od(enc);
        };
        return h;
    };
    try { return fn(); } finally { crypto.createHmac = orig; }
}
function jackpotRoll(amount) { return amount === 10000000 ? 0 : 1; }
// Builds a schema 3 jackpot win with a receipt signed by the production code.
function jackpotWin(amount, extra) {
    const cipherId = 'cipherJ' + amount;
    const keyId = 'keyJ' + amount;
    const opened = withForcedRoll(jackpotRoll(amount), function () {
        return rollProof.openCipherReward(SECRET, { cipherId: cipherId, openerUid: 'opener1', keyId: keyId, nowMs: Date.now() });
    });
    const r = opened.reward;
    if (r.rewardType !== 'sats' || r.satsAmount !== amount) throw new Error('forced roll did not give a ' + amount + ' jackpot');
    return Object.assign({
        uid: 'opener1', openerUid: 'opener1', username: 'a', amount: r.satsAmount, cipherId: cipherId, keyId: keyId,
        roll: r.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId, commitment: r.commitment,
        receiptMac: opened.receiptMac, rolledXp: 0, rolledTickets: 0,
        rewardType: 'sats', status: 'pending', createdAt: ts(Date.now()),
    }, extra || {});
}
// Async version: keeps the roll override installed until the promise settles.
async function forcedFor(amount, fn) {
    const roll = jackpotRoll(amount);
    const orig = crypto.createHmac;
    crypto.createHmac = function (alg, key) {
        const h = orig.call(crypto, alg, key);
        const ups = [];
        const ou = h.update.bind(h);
        const od = h.digest.bind(h);
        h.update = function (d, e) { ups.push(Buffer.isBuffer(d) ? d.toString() : String(d)); return ou(d, e); };
        h.digest = function (enc) {
            if (ups.join('').indexOf('bq-cipher-roll-v1:') === 0) {
                const b = Buffer.alloc(32);
                b.writeBigUInt64BE(BigInt(roll), 0);
                return enc ? b.toString(enc) : b;
            }
            return od(enc);
        };
        return h;
    };
    try { return await fn(); } finally { crypto.createHmac = orig; }
}

// ── Finding 1: schema 1 wins written after the old cutover stay payable ──
test('F1: schema 1 manual win (>= 1,000 sats, roll stored, no receipt) created after the old cutover can be marked paid', async function () {
    // roll 1 maps to the 1,000,000 sat tier; use a schema 1 roll that matches a manual prize.
    const { verifyCipherPrize } = require(path.join(fnRoot, 'src/cipherReward'));
    let roll = null; let amount = 0;
    for (let r = 0; r < 10000000 && roll == null; r++) {
        const c = verifyCipherPrize({ roll: r, rollSpace: 10000000, rewardType: 'sats', satsAmount: 1000 });
        if (c.ok) { roll = r; amount = 1000; }
    }
    assert.ok(roll != null, 'found a schema 1 roll for 1,000 sats');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/a1': { uid: 'u1', username: 'a', amount: amount, roll: roll, rollSpace: 10000000, status: 'pending', createdAt: ts(CUTOVER + 3600000) } }));
    await mark('a1');
    assert.strictEqual(win('a1').status, 'paid');

    // Same shape, created after "now" (well past any cutover): still payable.
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/a2': { uid: 'u1', username: 'a', amount: amount, roll: roll, rollSpace: 10000000, rollSchema: 1, status: 'pending', createdAt: ts(Date.now() + 86400000) } }));
    await mark('a2');
    assert.strictEqual(win('a2').status, 'paid');

    // A forged schema 1 amount is still refused.
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/a3': { uid: 'u1', username: 'a', amount: 100000, roll: roll, rollSpace: 10000000, status: 'pending', createdAt: ts(CUTOVER + 3600000) } }));
    const e = await rejects(mark('a3'));
    assert.ok(e && e.code === 'failed-precondition', 'forged schema 1 amount refused');
});

test('F1: schema 3 wins still need a valid receipt; legacy no-roll rules unchanged', async function () {
    const f = findOpen(function (r) { return r.rewardType === 'sats' && r.satsAmount >= 1000; });
    // schema 3 with receipt stripped
    const stripped = schema3Win(f);
    delete stripped.receiptMac; delete stripped.periodId; delete stripped.commitment;
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/b1': stripped }));
    let e = await rejects(mark('b1'));
    assert.ok(e && e.code === 'failed-precondition', 'schema 3 without receipt refused');

    const tampered = schema3Win(f);
    tampered.receiptMac = tampered.receiptMac.replace(/^./, function (c) { return c === '0' ? '1' : '0'; });
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/b2': tampered }));
    e = await rejects(mark('b2'));
    assert.ok(e && e.code === 'failed-precondition', 'tampered receipt refused');

    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/b3': schema3Win(f) }));
    await mark('b3');
    assert.strictEqual(win('b3').status, 'paid');

    // no roll, no receipt: legacy before cutover ok, after cutover refused
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/b4': { uid: 'u1', username: 'a', amount: 5000, status: 'pending', createdAt: ts(CUTOVER - 86400000) } }));
    await mark('b4');
    assert.strictEqual(win('b4').status, 'paid');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/b5': { uid: 'u1', username: 'a', amount: 5000, status: 'pending', createdAt: ts(CUTOVER + 60000) } }));
    e = await rejects(mark('b5'));
    assert.ok(e && e.code === 'failed-precondition', 'no-roll win after cutover refused');
});

// ── Finding 2: admin open lookup verifies the receipt ──
test('F2: adminListCipherWins({ cipherId }) runs receipt verification on the open', async function () {
    const f = findOpen(function () { return true; }, 'cipherL');
    const r = f.opened.reward;
    const openDoc = {
        ownerId: 'opener1', openedBy: 'opener1', openedWithKeyId: f.keyId, status: 'opened', openedAt: ts(Date.now()),
        roll: r.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId, commitment: r.commitment,
        receiptMac: f.opened.receiptMac, rolledXp: r.rolledXp || 0, rolledTickets: r.rolledTickets || 0,
        rewardType: r.rewardType, satsAmount: r.satsAmount || 0,
    };
    resetDb({ ['locked_ciphers/' + f.cipherId]: openDoc });
    let res = await gifting.adminListCipherWins.run({ cipherId: f.cipherId }, ADMIN);
    assert.ok(res.open, 'open returned');
    assert.strictEqual(res.open.rollOk, true);
    assert.strictEqual(res.open.receiptOk, true, 'genuine open receipt verifies');

    const bad = Object.assign({}, openDoc);
    bad.receiptMac = bad.receiptMac.replace(/^./, function (c) { return c === '0' ? '1' : '0'; });
    resetDb({ ['locked_ciphers/' + f.cipherId]: bad });
    res = await gifting.adminListCipherWins.run({ cipherId: f.cipherId }, ADMIN);
    assert.strictEqual(res.open.receiptOk, false, 'tampered receipt shows receiptOk false');
    assert.strictEqual(res.open.rollOk, false, 'tampered receipt shows rollOk false');
});

// ── Finding 3: share rows carry the fields the auditor needs ──
test('F3: verify-cipher-open --cipherId passes on a peer-key share row', async function () {
    const f = findOpen(function () { return true; }, 'cipherP');
    const r = f.opened.reward;
    const common = {
        roll: r.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId, commitment: r.commitment,
        receiptMac: f.opened.receiptMac, rolledXp: r.rolledXp || 0, rolledTickets: r.rolledTickets || 0,
    };
    const cipherDoc = Object.assign({ ownerId: 'opener1', openedBy: 'opener1', openedWithKeyId: f.keyId, status: 'opened', rewardType: r.rewardType, satsAmount: r.satsAmount || 0 }, common);
    // New share row shape written by decryptCipher.
    const newShare = Object.assign({ paid: true, senderUid: 'sender9', openerUid: 'opener1', keyId: f.keyId, rewardType: r.rewardType, satsAmount: r.satsAmount || 0, cipherId: f.cipherId, prizeRewardType: r.rewardType, prizeSats: r.satsAmount || 0 }, common);
    // Older share row shape: prize stored only as prizeRewardType / prizeSats, no openerUid / keyId.
    resetDb({ ['locked_ciphers/' + f.cipherId]: cipherDoc, ['cipher_shares/' + f.cipherId]: newShare });
    const run = async function () {
        const logs = [];
        const code = await verifyScript.main(['--cipherId', f.cipherId, '--json'], { log: function (m) { logs.push(m); }, err: function (m) { logs.push(m); }, db: fake.db, admin: fakeAdmin, nowMs: Date.now() });
        return { code: code, logs: logs };
    };
    let out = await run();
    assert.strictEqual(out.code, 0, 'new share shape passes: ' + out.logs.join(' | '));
    assert.ok(fake.db.store['cipher_shares/' + f.cipherId], 'share row present and audited (exit 0 means every row passed)');

    const tamperedShare = Object.assign({}, newShare);
    tamperedShare.receiptMac = tamperedShare.receiptMac.replace(/^./, function (c) { return c === '0' ? '1' : '0'; });
    resetDb({ ['locked_ciphers/' + f.cipherId]: cipherDoc, ['cipher_shares/' + f.cipherId]: tamperedShare });
    out = await run();
    assert.strictEqual(out.code, 1, 'tampered share receipt fails');

    // Source check: decryptCipher writes the four fields on cipher_shares.
    const g = read('functions/src/gifting.js');
    const share = g.slice(g.indexOf('t.set(shareRef, {'), g.indexOf('revealed: false,', g.indexOf('t.set(shareRef, {')));
    assert.ok(/openerUid: uid,/.test(share), 'share stores openerUid');
    assert.ok(/keyId: keyId,/.test(share), 'share stores keyId');
    assert.ok(/rewardType: sharePlan\.prize\.rewardType,/.test(share), 'share stores rewardType');
    assert.ok(/satsAmount: sharePlan\.prize\.satsAmount \|\| 0,/.test(share), 'share stores satsAmount');
});

test('F3: older share rows with prizeRewardType / prizeSats and opener fields are normalized by the auditor', async function () {
    const f = findOpen(function (r) { return r.rewardType === 'sats'; }, 'cipherO');
    const r = f.opened.reward;
    const oldShare = {
        paid: true, senderUid: 'sender9', openerUid: 'opener1', keyId: f.keyId, cipherId: f.cipherId,
        prizeRewardType: r.rewardType, prizeSats: r.satsAmount || 0,
        roll: r.roll, rollSpace: r.rollSpace, rollSchema: r.rollSchema, periodId: r.periodId, commitment: r.commitment,
        receiptMac: f.opened.receiptMac, rolledXp: r.rolledXp || 0, rolledTickets: r.rolledTickets || 0,
    };
    const rec = verifyScript.recordFor({ kind: 'share', id: f.cipherId, data: oldShare });
    assert.strictEqual(rec.rewardType, 'sats');
    assert.strictEqual(rec.satsAmount, r.satsAmount || 0);
    const rows = await verifyScript.auditTargets([{ kind: 'share', id: f.cipherId, data: oldShare }], SECRET, Date.now());
    assert.strictEqual(rows[0].audit.ok, true, JSON.stringify(rows[0].audit.checks));
});

// ── Finding 4: runtime service account roles and pinned deployer ──
test('F4: cipher runtime accounts use read-only Auth, and the plan pins the deployer per project', function () {
    assert.deepStrictEqual(RUNTIME_SERVICE_ACCOUNTS.decryptCipher.extra, ['authViewer']);
    assert.deepStrictEqual(RUNTIME_SERVICE_ACCOUNTS.adminMarkCipherWinPaid.extra, ['authViewer']);
    assert.strictEqual(EXTRA_ROLES.authViewer, 'roles/firebaseauth.viewer');
    const plan = path.join(fnRoot, 'scripts/runtime-sa-plan.js');
    const env = Object.assign({}, process.env);
    delete env.BQ_DEPLOYER_SA; delete env.GCLOUD_PROJECT; delete env.BQ_BACKUP_BUCKET;
    const live = JSON.parse(execFileSync(process.execPath, [plan, '--json', '--project', 'bitcoin-education-archive'], { env: env, cwd: fnRoot }).toString());
    assert.strictEqual(live.deployer, 'rufus2-deploy@bitcoin-education-archive.iam.gserviceaccount.com');
    assert.ok(live.functions.decryptCipher.projectRoles.indexOf('roles/firebaseauth.viewer') !== -1);
    assert.ok(live.functions.decryptCipher.projectRoles.indexOf('roles/firebaseauth.admin') === -1);
    assert.ok(live.functions.adminMarkCipherWinPaid.projectRoles.indexOf('roles/firebaseauth.viewer') !== -1);
    const stg = JSON.parse(execFileSync(process.execPath, [plan, '--json', '--project', 'bitcoin-quest-staging'], { env: env, cwd: fnRoot }).toString());
    assert.strictEqual(stg.deployer, 'staging-tester@bitcoin-quest-staging.iam.gserviceaccount.com');
});

test('F4: Cloud Shell script pins the deployer, supports DRY_RUN, and grants only viewer Auth', function () {
    const sh = read('functions/scripts/create-cipher-runtime-sas.sh');
    execFileSync('bash', ['-n', path.join(root, 'functions/scripts/create-cipher-runtime-sas.sh')]);
    assert.ok(sh.indexOf('bitcoin-education-archive) DEPLOYER="rufus2-deploy@bitcoin-education-archive.iam.gserviceaccount.com"') !== -1);
    assert.ok(sh.indexOf('bitcoin-quest-staging)     DEPLOYER="staging-tester@bitcoin-quest-staging.iam.gserviceaccount.com"') !== -1);
    assert.ok(/DRY_RUN="\$\{DRY_RUN:-0\}"/.test(sh));
    assert.ok(sh.indexOf('roles/firebaseauth.admin') === -1 || /NOTE.*firebaseauth\.admin/.test(sh), 'script never grants firebaseauth.admin');
    assert.ok(!/add-iam-policy-binding[^\n]*roles\/firebaseauth\.admin/.test(sh));
    assert.ok(sh.indexOf('fn-decrypt-cipher|decryptCipher|roles/firebaseauth.viewer') !== -1);
    assert.ok(sh.indexOf('fn-admin-mark-cipher-win|adminMarkCipherWinPaid|roles/firebaseauth.viewer') !== -1);
    // Unknown project or wrong deployer is refused before any gcloud call.
    let code = 0;
    try { execFileSync('bash', [path.join(root, 'functions/scripts/create-cipher-runtime-sas.sh')], { env: { PATH: process.env.PATH, PROJECT: 'other' }, stdio: 'pipe' }); } catch (e) { code = e.status; }
    assert.strictEqual(code, 2);
    code = 0;
    try { execFileSync('bash', [path.join(root, 'functions/scripts/create-cipher-runtime-sas.sh')], { env: { PATH: process.env.PATH, PROJECT: 'bitcoin-quest-staging', DEPLOYER: 'rufus2-deploy', DRY_RUN: '1' }, stdio: 'pipe' }); } catch (e) { code = e.status; }
    assert.strictEqual(code, 2, 'deployer from the other project refused');
});

// ── Finding 5: step-up on mark paid, jackpots outside the monthly budget ──
test('F5: adminMarkCipherWinPaid refuses an admin without a fresh step-up and writes nothing', async function () {
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/s1': { uid: 'u1', username: 'a', amount: 500, roll: 331, status: 'claimable' } }));
    let e = await rejects(mark('s1', { stepUp: false }));
    assert.ok(e, 'refused without step-up');
    assert.strictEqual(win('s1').status, 'claimable');
    assert.ok(!audit('s1'));
    assert.strictEqual(committed(), 1000);

    e = await rejects(mark('s1', { stepUp: false, ctx: ADMIN_NO_STEP }));
    assert.ok(e && e.code === 'failed-precondition', 'no recent sign-in refused: ' + (e && e.code));
    assert.strictEqual(win('s1').status, 'claimable');

    await mark('s1');
    assert.strictEqual(win('s1').status, 'paid');

    const sf = read('functions/src/secondFactor.js');
    const block = sf.slice(sf.indexOf('const FRESH_ACTIONS'), sf.indexOf('};', sf.indexOf('const FRESH_ACTIONS')));
    assert.ok(/adminMarkCipherWinPaid:\s*true/.test(block), 'adminMarkCipherWinPaid is a fresh action');
    const client = read('gifting.js');
    assert.ok(client.indexOf("_showFreshStepUp('adminMarkCipherWinPaid')") !== -1, 'admin Mark paid button asks for a fresh code');
    assert.ok(client.indexOf("_showFreshStepUp('adminMarkCipherWinPaid')") < client.indexOf("_callCF('adminMarkCipherWinPaid', payload)"));
});

test('F5: manual jackpots (1,000,000+ sats) are not added to the monthly auto-pay budget by default', async function () {
    const g = read('functions/src/gifting.js');
    assert.ok(/const JACKPOT_OUTSIDE_MONTHLY_BUDGET = true;/.test(g), 'one-line switch present');
    for (const amount of [1000000, 10000000]) {
        // Real schema 3 jackpot win: roll, rollSpace 1e12, rollSchema 3 and a
        // receipt signed for that exact open (see jackpotWin below).
        const jackpot = jackpotWin(amount);
        assert.strictEqual(jackpot.rollSchema, 3);
        assert.strictEqual(jackpot.rollSpace, 1000000000000);
        assert.ok(jackpot.receiptMac && jackpot.periodId && jackpot.commitment, 'jackpot fixture carries a receipt');
        assert.strictEqual(withForcedRoll(jackpotRoll(amount), function () { return rollProof.auditOpen(SECRET, jackpot, Date.now()).ok; }), true, amount + ' jackpot receipt verifies');
        resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/j1': jackpot }));
        await forcedFor(amount, function () { return mark('j1'); });
        assert.strictEqual(win('j1').status, 'paid');
        assert.strictEqual(committed(), 1000, amount + ' jackpot not counted');
        assert.ok(!win('j1').sharedBudgetMonth, 'no budget month stamp');
        assert.strictEqual(audit('j1').addedSats, 0);
        assert.strictEqual(audit('j1').countedMonth, '');
    }
    // Manual wins under 1,000,000 are still counted.
    const f = findOpen(function (r) { return r.rewardType === 'sats' && r.satsAmount >= 1000 && r.satsAmount < 1000000; }, 'cipherM');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/m1': schema3Win(f) }));
    await mark('m1');
    assert.strictEqual(committed(), 1000 + f.opened.reward.satsAmount);
});

// ── Re-review finding 1: receipt downgrade by stripping rollSchema ──
// Forged jackpot exactly as Red Team probed it: rollSpace 1e12 kept, rollSchema
// and receipt fields stripped (optionally periodId left behind).
function forgedJackpot(amount, keepPeriodId) {
    const w = {
        uid: 'opener1', openerUid: 'opener1', username: 'a', cipherId: 'cipherF' + amount, keyId: 'keyF' + amount,
        amount: amount, satsAmount: amount, roll: amount === 10000000 ? 0 : 5, rollSpace: 1000000000000,
        rewardType: 'sats', status: 'pending', createdAt: ts(Date.now()),
    };
    if (keepPeriodId) w.periodId = '2026-12-18';
    return w;
}
async function listRow(id) {
    const res = await gifting.adminListCipherWins.run({}, ADMIN);
    return res.wins.find(function (x) { return x.id === id; });
}

test('R1: stripped-rollSchema 1M and 10M jackpots are rejected by auditOpen, cipherWinAudit and adminMarkCipherWinPaid', async function () {
    for (const amount of [1000000, 10000000]) {
        for (const keepPeriodId of [false, true]) {
            const label = amount + (keepPeriodId ? ' (periodId kept)' : ' (all receipt fields stripped)');
            const forged = forgedJackpot(amount, keepPeriodId);
            assert.strictEqual(forged.rollSpace, 1000000000000);
            assert.ok(!('rollSchema' in forged));
            // The roll itself matches the claimed jackpot, so only the missing receipt can refuse it.
            const { verifyCipherPrize } = require(path.join(fnRoot, 'src/cipherReward'));
            assert.strictEqual(verifyCipherPrize({ roll: forged.roll, rollSpace: forged.rollSpace, rewardType: 'sats', satsAmount: amount }).ok, true);

            // No override anywhere in this loop: real auditOpen, real cipherWinAudit, real mark paid.
            assert.strictEqual(rollProof.auditOpen(SECRET, forged, Date.now()).ok, false, 'auditOpen rejects ' + label);

            resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d1': forged }));
            const row = await listRow('d1');
            assert.ok(row, 'row listed ' + label);
            assert.strictEqual(row.rollOk, false, 'cipherWinAudit rollOk false for ' + label);
            assert.strictEqual(row.receiptOk, false, 'cipherWinAudit receiptOk false for ' + label);

            const e = await rejects(mark('d1'));
            assert.ok(e && e.code === 'failed-precondition', 'adminMarkCipherWinPaid refuses ' + label);
            assert.strictEqual(win('d1').status, 'pending', 'not marked paid ' + label);
            assert.ok(!audit('d1'), 'no audit log ' + label);
            assert.strictEqual(committed(), 1000, 'budget unchanged ' + label);

            // Same downgrade on the cipher open itself (adminListCipherWins({ cipherId })).
            const openDoc = Object.assign({}, forged, { ownerId: 'opener1', openedBy: 'opener1', openedWithKeyId: forged.keyId, status: 'opened', openedAt: ts(Date.now()) });
            resetDb({ ['locked_ciphers/' + forged.cipherId]: openDoc });
            const res = await gifting.adminListCipherWins.run({ cipherId: forged.cipherId }, ADMIN);
            assert.strictEqual(res.open.rollOk, false, 'open audit rollOk false for ' + label);
            assert.strictEqual(res.open.receiptOk, false, 'open audit receiptOk false for ' + label);
        }

        // Signed jackpot receipt (harness-forced roll): passes auditOpen, the win list and mark paid.
        const good = jackpotWin(amount);
        await forcedFor(amount, async function () {
            assert.strictEqual(rollProof.auditOpen(SECRET, good, Date.now()).ok, true, amount + ' signed jackpot receipt verifies');
            resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d2': good }));
            const row = await listRow('d2');
            assert.strictEqual(row.rollOk, true, amount + ' signed jackpot rollOk');
            assert.strictEqual(row.receiptOk, true, amount + ' signed jackpot receiptOk');
            await mark('d2');
            assert.strictEqual(win('d2').status, 'paid');
        });
        // Without the override the same receipt fails the roll recompute, so the override is not hiding a bypass.
        assert.strictEqual(rollProof.auditOpen(SECRET, good, Date.now()).ok, false, amount + ' forced-roll receipt fails real recompute');

        // Signed jackpot with rollSchema stripped but receipt kept: still checked, still passes when genuine,
        // and fails when the receipt is then stripped too.
        const noSchema = jackpotWin(amount);
        delete noSchema.rollSchema;
        await forcedFor(amount, async function () {
            resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d6': noSchema }));
            await mark('d6');
            assert.strictEqual(win('d6').status, 'paid', amount + ' genuine receipt without rollSchema still payable');
        });
    }

    // Real small-tier schema 3 receipt: happy path stays good.
    const smallOk = findOpen(function (r) { return r.rewardType === 'sats' && r.satsAmount >= 1000 && r.satsAmount < 1000000; }, 'cipherH');
    const goodSmall = schema3Win(smallOk);
    assert.strictEqual(rollProof.auditOpen(SECRET, goodSmall, Date.now()).ok, true, 'real small schema 3 receipt verifies');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d7': goodSmall }));
    let row = await listRow('d7');
    assert.strictEqual(row.rollOk, true);
    assert.strictEqual(row.receiptOk, true);
    await mark('d7');
    assert.strictEqual(win('d7').status, 'paid');

    // Other downgrade shapes: rollSpace 1e12 kept with rollSchema and receipt stripped on a
    // non-jackpot schema 3 win, and a 10M jackpot with rollSpace stripped too.
    const small = schema3Win(smallOk);
    delete small.rollSchema; delete small.receiptMac; delete small.periodId; delete small.commitment;
    assert.strictEqual(rollProof.auditOpen(SECRET, small, Date.now()).ok, false, 'auditOpen rejects stripped schema 3 space row');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d3': small }));
    let e = await rejects(mark('d3'));
    assert.ok(e && e.code === 'failed-precondition', 'stripped schema 3 space row refused');

    const noSpace = forgedJackpot(10000000, false);
    delete noSpace.rollSpace;
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d4': noSpace }));
    e = await rejects(mark('d4'));
    assert.ok(e && e.code === 'failed-precondition', '10M with rollSpace stripped refused');

    // A jackpot amount with rollSpace AND rollSchema stripped but a roll kept is refused too.
    const bigNoSpace = forgedJackpot(1000000, true);
    delete bigNoSpace.rollSpace;
    assert.strictEqual(rollProof.auditOpen(SECRET, bigNoSpace, Date.now()).ok, false);

    // Legitimate schema 1 wins (no rollSpace or 1e7, under 1,000,000) stay payable.
    const { verifyCipherPrize } = require(path.join(fnRoot, 'src/cipherReward'));
    let roll = null;
    for (let r = 0; r < 10000000 && roll == null; r++) {
        if (verifyCipherPrize({ roll: r, rewardType: 'sats', satsAmount: 5000 }).ok) roll = r;
    }
    assert.ok(roll != null);
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d5': { uid: 'u1', username: 'a', amount: 5000, roll: roll, status: 'pending', createdAt: ts(Date.now()) } }));
    await mark('d5');
    assert.strictEqual(win('d5').status, 'paid', 'schema 1 win without rollSpace still payable');
    resetDb(Object.assign(monthDoc(1000), { 'cipher_wins/d8': { uid: 'u1', username: 'a', amount: 5000, roll: roll, rollSpace: 10000000, rollSchema: 1, status: 'pending', createdAt: ts(Date.now()) } }));
    await mark('d8');
    assert.strictEqual(win('d8').status, 'paid', 'schema 1 win with rollSpace 1e7 still payable');
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('ok ' + t.name); }
        catch (e) { failed++; console.log('FAIL ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
