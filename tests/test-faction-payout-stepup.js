#!/usr/bin/env node
'use strict';
// adminApproveFactionPayout: single-use fresh admin 2FA step-up (Red Team #325, #486).
// Uses the REAL secondFactor module against an in-memory Firestore. Nothing here
// touches live data.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');
const { makeDb } = require('./helpers-fake-firestore');
const factionJobs = require(path.join(fnRoot, 'src/factionRaceJobs.js'));
const SF = require(path.join(fnRoot, 'src/secondFactor.js'));
const v1 = require(require.resolve('firebase-functions/v1', { paths: [fnRoot] }));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
async function rejects(p) { try { await p; return null; } catch (e) { return e; } }

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
global.__BTC_MFA_NOW__ = function () { return NOW; };

// ---- fake Firestore (same shape as test-cipher-markpaid-budget.js) ----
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
        r.delete = async function () { delete db.store[r.path]; };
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
        c.limit = function () { return c; };
        c.get = async function () {
            const docs = Object.keys(db.store).filter(function (k) {
                return k.indexOf(prefix + '/') === 0 && k.slice(prefix.length + 1).indexOf('/') === -1;
            }).map(function (k) { const v = JSON.parse(JSON.stringify(db.store[k])); return { id: k.split('/').pop(), exists: true, data: function () { return v; } }; });
            return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (cb) { docs.forEach(cb); } };
        };
        return c;
    }
    db.collection = function (name) { return wrapColl(baseRef.call(db, name), name); };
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
            if (typeof t.delete !== 'function') t.delete = function (r) { delete db.store[r.path]; return t; };
            return fn(t);
        });
    };
    db.getAll = async function () {
        return Array.prototype.slice.call(arguments).map(function (r) {
            const has = Object.prototype.hasOwnProperty.call(db.store, r.path);
            return { exists: has, id: r.id, data: function () { return has ? JSON.parse(JSON.stringify(db.store[r.path])) : undefined; } };
        });
    };
    db.batch = function () {
        const ops = [];
        return {
            delete: function (r) { ops.push(function () { delete db.store[r.path]; }); },
            set: function (r, v) { ops.push(function () { db.store[r.path] = JSON.parse(JSON.stringify(v)); }); },
            update: function (r, v) { ops.push(function () { db.store[r.path] = Object.assign({}, db.store[r.path] || {}, v); }); },
            commit: async function () { ops.forEach(function (f) { f(); }); },
        };
    };
    return f;
}
function resetDb(seed) {
    if (!fake) fake = extend(makeDb({}));
    Object.keys(fake.db.store).forEach(function (k) { delete fake.db.store[k]; });
    Object.assign(fake.db.store, JSON.parse(JSON.stringify(seed || {})));
    return fake;
}

const FieldValue = { serverTimestamp: function () { return { __op: 'ts' }; }, delete: function () { return { __op: 'del' }; }, increment: function (n) { return { __op: 'inc', n: n }; } };
const authApi = {
    getUser: async function (uid) { return { uid: uid, customClaims: {}, multiFactor: { enrolledFactors: [] } }; },
    getUsers: async function (ids) {
        return { users: ids.map(function (x) { return { uid: x.uid, email: x.uid + '@example.com', emailVerified: true, metadata: { creationTime: new Date(Date.UTC(2025, 0, 1)).toUTCString() } }; }) };
    },
};
const realAdmin = { firestore: { FieldValue: FieldValue }, auth: function () { return authApi; } };

// Real secondFactor. checkDelta accepts only code 123456 (delta 0).
let sfApi = null;
function initSf() {
    sfApi = SF.initSecondFactor({
        db: fake.db,
        admin: realAdmin,
        HttpsError: v1.https.HttpsError,
        authenticator: { generateSecret: function () { return 'x'; }, keyuri: function () { return 'otpauth'; }, checkDelta: function (code) { return code === '123456' ? 0 : null; }, options: {} },
        QRCode: { toDataURL: async function () { return ''; } },
    });
}
function approveFn() {
    return factionJobs.factory({ functionsV1: v1, admin: realAdmin, db: fake.db, onDocumentWritten: function () { return function () {}; } }).adminApproveFactionPayout;
}

const RACE = 'race1';
const ADMIN_UID = 'adminuser1';
function seed() {
    const s = {};
    s['faction_race_results/' + RACE] = { breakdownDone: true, winner: 'cyber_hornets', loser: 'honey_badgers', payoutStatus: 'awaiting_admin_approval', config: {} };
    s['faction_race_results/' + RACE + '/breakdown/winners'] = { recipients: [{ uid: 'winuser1', username: 'w', sats: 5000, contribution: 5000 }] };
    s['faction_race_results/' + RACE + '/breakdown/losers'] = { recipients: [{ uid: 'loseuser1', username: 'l', sats: 210, contribution: 900 }] };
    s['satoshiFavor/current/contributors/winuser1'] = { uid: 'winuser1', faction: 'cyber_hornets', factionPoints: 5000 };
    s['satoshiFavor/current/contributors/loseuser1'] = { uid: 'loseuser1', faction: 'honey_badgers', factionPoints: 900 };
    s['users/winuser1'] = { faction: 'cyber_hornets' };
    s['users/loseuser1'] = { faction: 'honey_badgers' };
    s['totp_secrets/' + ADMIN_UID] = { secret: 'JBSWY3DPEHPK3PXP', secretEnc: false, enabled: true, enabledAt: NOW - 29 * DAY, lastAcceptedStep: 0 };
    return s;
}
function adminCtx(o) {
    o = o || {};
    return { auth: { uid: ADMIN_UID, token: { admin: o.admin !== false, auth_time: Math.floor((o.authAtMs || NOW - 60000) / 1000), firebase: { sign_in_provider: 'password' } } }, app: {} };
}
const APPROVE = { raceId: RACE, confirm: 'APPROVE ' + RACE };
function winRows() { return Object.keys(fake.db.store).filter(function (k) { return k.indexOf('cipher_wins/') === 0; }); }
function setup() { resetDb(seed()); initSf(); }
async function issueProof(action, code) {
    const res = await sfApi.totpStepUp.run({ code: code || '123456', action: action }, adminCtx());
    return res.freshProofId;
}

// ---- server ----
test('wiring: unexported until approval, in FRESH_ACTIONS, calls requireAdminStepUp with its own action, still NEVER_DEPLOY', function () {
    const idx = read('functions/index.js');
    assert.ok(!/exports\.adminApproveFactionPayout\b/.test(idx));
    assert.ok(/const NEVER_EXPORTED = Object\.freeze\(\['adminApproveFactionPayout'\]\);/.test(read('functions/src/killSwitch.js')));
    const sf = read('functions/src/secondFactor.js');
    const fresh = sf.slice(sf.indexOf('const FRESH_ACTIONS'), sf.indexOf('const RECOVERY_COUNT'));
    assert.ok(/adminApproveFactionPayout: true,/.test(fresh));
    const jobs = read('functions/src/factionRaceJobs.js');
    assert.ok(/sf\.requireAdminStepUp\(sf\.stamp\(data, context\), 'adminApproveFactionPayout'\)/.test(jobs));
    assert.ok(/const NEVER_DEPLOY = \['adminApproveFactionPayout'\];/.test(read('functions/scripts/runtime-sa-plan.js')));
    assert.ok(/adminApproveFactionPayout/.test(read('functions/src/killSwitch.js')), 'still kill-switch gated');
});

test('non-admin and signed-out callers are refused before any step-up or write', async function () {
    setup();
    const proof = await issueProof('adminApproveFactionPayout');
    const fn = approveFn();
    const e1 = await rejects(fn.run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx({ admin: false })));
    const e2 = await rejects(fn.run(Object.assign({ freshProofId: proof }, APPROVE), { app: {} }));
    assert.strictEqual(e1 && e1.code, 'permission-denied');
    assert.strictEqual(e2 && e2.code, 'unauthenticated');
    assert.strictEqual(winRows().length, 0);
    assert.strictEqual(fake.db.store['totp_fresh_proofs/' + ADMIN_UID + '_adminApproveFactionPayout'].consumed, false, 'refused call does not burn the proof');
});

test('admin with no fresh code or proof is refused, nothing written', async function () {
    setup();
    const e = await rejects(approveFn().run(APPROVE, adminCtx()));
    assert.strictEqual(e && e.code, 'failed-precondition');
    assert.ok(/fresh authenticator code/.test(e.message), e && e.message);
    assert.strictEqual(winRows().length, 0);
    assert.strictEqual(fake.db.store['faction_race_results/' + RACE].payoutStatus, 'awaiting_admin_approval');
});

test('a remembered 2FA session or trusted device token is not enough', async function () {
    setup();
    const e = await rejects(approveFn().run(Object.assign({ mfaSessionId: 'a'.repeat(64), deviceToken: 'b'.repeat(32) }, APPROVE), adminCtx()));
    assert.strictEqual(e && e.code, 'failed-precondition');
    assert.strictEqual(winRows().length, 0);
});

test('invalid code is refused', async function () {
    setup();
    const e = await rejects(approveFn().run(Object.assign({ code: '000000' }, APPROVE), adminCtx()));
    assert.ok(e && /Invalid code/.test(e.message), e && e.message);
    assert.strictEqual(winRows().length, 0);
});

test('valid fresh code approves once; the same code replayed is refused', async function () {
    setup();
    const fn = approveFn();
    const res = await fn.run(Object.assign({ code: '123456' }, APPROVE), adminCtx());
    assert.strictEqual(res.failed, 0, JSON.stringify(res));
    // Each recipient receives two installments on the combined Race 2 code.
    assert.strictEqual(winRows().length, 4);
    ['winuser1', 'loseuser1'].forEach(function (uid) {
        const rows = winRows().filter(function (k) { return k.indexOf(uid) !== -1; });
        assert.strictEqual(rows.length, 2);
        const total = rows.reduce(function (sum, k) { return sum + fake.db.store[k].amount; }, 0);
        assert.strictEqual(total, uid === 'winuser1' ? 5000 : 210);
    });
    const e = await rejects(fn.run(Object.assign({ code: '123456' }, APPROVE), adminCtx()));
    assert.ok(e && /already used/.test(e.message), e && e.message);
});

test('fresh proof from totpStepUp approves once; reusing the proof is refused (single-use)', async function () {
    setup();
    const proof = await issueProof('adminApproveFactionPayout');
    assert.ok(/^[a-f0-9]{32}$/.test(proof));
    const fn = approveFn();
    const res = await fn.run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx());
    assert.strictEqual(res.failed, 0, JSON.stringify(res));
    // Each recipient receives two installments on the combined Race 2 code.
    assert.strictEqual(winRows().length, 4);
    ['winuser1', 'loseuser1'].forEach(function (uid) {
        const rows = winRows().filter(function (k) { return k.indexOf(uid) !== -1; });
        assert.strictEqual(rows.length, 2);
        const total = rows.reduce(function (sum, k) { return sum + fake.db.store[k].amount; }, 0);
        assert.strictEqual(total, uid === 'winuser1' ? 5000 : 210);
    });
    assert.strictEqual(fake.db.store['totp_fresh_proofs/' + ADMIN_UID + '_adminApproveFactionPayout'].consumed, true);
    const e = await rejects(fn.run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx()));
    assert.strictEqual(e && e.code, 'failed-precondition');
    assert.ok(/fresh authenticator code/.test(e.message));
});

test('a proof issued for another action cannot approve the payout', async function () {
    setup();
    const other = await issueProof('adminSetKillSwitch');
    const e = await rejects(approveFn().run(Object.assign({ freshProofId: other }, APPROVE), adminCtx()));
    assert.strictEqual(e && e.code, 'failed-precondition');
    assert.strictEqual(winRows().length, 0);
});

test('an expired proof (older than 5 minutes) is refused', async function () {
    setup();
    const proof = await issueProof('adminApproveFactionPayout');
    global.__BTC_MFA_NOW__ = function () { return NOW + 6 * 60 * 1000; };
    try {
        const e = await rejects(approveFn().run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx()));
        assert.strictEqual(e && e.code, 'failed-precondition');
        assert.strictEqual(winRows().length, 0);
    } finally { global.__BTC_MFA_NOW__ = function () { return NOW; }; }
});

test('stale sign-in (older than 10 minutes) is refused even with a valid proof', async function () {
    setup();
    const proof = await issueProof('adminApproveFactionPayout');
    const e = await rejects(approveFn().run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx({ authAtMs: NOW - 11 * 60000 })));
    assert.ok(e && /Sign in again/.test(e.message), e && e.message);
    assert.strictEqual(winRows().length, 0);
});

test('authenticator younger than 24 hours is refused', async function () {
    setup();
    fake.db.store['totp_secrets/' + ADMIN_UID].enabledAt = NOW - 3600000;
    const proof = await issueProof('adminApproveFactionPayout');
    const e = await rejects(approveFn().run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx()));
    assert.ok(e && /too new/.test(e.message), e && e.message);
    assert.strictEqual(winRows().length, 0);
});

test('a wrong confirmation text is refused before the proof is consumed', async function () {
    setup();
    const proof = await issueProof('adminApproveFactionPayout');
    const e = await rejects(approveFn().run({ raceId: RACE, confirm: 'yes', freshProofId: proof }, adminCtx()));
    assert.strictEqual(e && e.code, 'invalid-argument');
    assert.strictEqual(fake.db.store['totp_fresh_proofs/' + ADMIN_UID + '_adminApproveFactionPayout'].consumed, false);
});

// ---- client ----
function fakeEl(id) {
    return { id: id, innerHTML: '', textContent: '', disabled: false, onclick: null, style: {} };
}
function clientHarness(opts) {
    opts = opts || {};
    const els = { box: fakeEl('box') };
    const calls = [];
    const prompts = [];
    const sandbox = {
        console: console,
        setTimeout: function () { return 0; },
        setInterval: function () { return 0; },
        confirm: function () { return opts.confirm !== false; },
        Promise: Promise,
        document: {
            getElementById: function (id) {
                if (id === 'box') return els.box;
                if (id === 'frpStyle') return {};
                const m = /id="(frpApprove|frpApproveStatus)"/.exec(els.box.innerHTML);
                if (id === 'frpApprove' && els.box.innerHTML.indexOf('id="frpApprove"') !== -1) return els.btn || (els.btn = fakeEl(id));
                if (id === 'frpApproveStatus' && els.box.innerHTML.indexOf('id="frpApproveStatus"') !== -1) return els.status || (els.status = fakeEl(id));
                return null;
            },
            createElement: function () { return { style: {} }; },
            head: { appendChild: function () {} },
        },
        firebase: { functions: function () { return { httpsCallable: function (name) {
            return async function (data) {
                calls.push({ name: name, data: data });
                if (name === 'adminFactionRaceBreakdown') return { data: { dryRun: false, raceId: RACE, winner: 'cyber_hornets', loser: 'honey_badgers', payoutStatus: 'awaiting_admin_approval', winners: { recipients: [], excluded: [] }, losers: { recipients: [], excluded: [] }, payouts: {} } };
                return { data: { failed: 0, results: [] } };
            };
        } }; } },
    };
    sandbox.window = sandbox;
    sandbox.window._isAdminClaim = true;
    if (opts.stepUp !== 'missing') {
        sandbox.window._showFreshStepUp = function (action) { prompts.push(action); return Promise.resolve(opts.proof === undefined ? 'f'.repeat(32) : opts.proof); };
    }
    vm.createContext(sandbox);
    vm.runInContext(read('faction-race-prizes.js'), sandbox);
    return { sandbox: sandbox, els: els, calls: calls, prompts: prompts };
}
async function tick() { for (let i = 0; i < 10; i++) await new Promise(function (r) { setImmediate(r); }); }

test('client: Approve & pay prompts for a fresh code for this action and sends the proof', async function () {
    const h = clientHarness();
    await h.sandbox.window.renderFactionPrizeAdmin('box');
    assert.ok(h.els.box.innerHTML.indexOf('id="frpApprove"') !== -1, 'button rendered');
    assert.ok(h.els.btn && typeof h.els.btn.onclick === 'function', 'handler attached');
    h.els.btn.onclick();
    await tick();
    assert.deepStrictEqual(h.prompts, ['adminApproveFactionPayout']);
    const approve = h.calls.filter(function (c) { return c.name === 'adminApproveFactionPayout'; });
    assert.strictEqual(approve.length, 1);
    assert.strictEqual(approve[0].data.freshProofId, 'f'.repeat(32));
    assert.strictEqual(approve[0].data.raceId, RACE);
    assert.strictEqual(approve[0].data.confirm, 'APPROVE ' + RACE);
});

test('client: cancelling the fresh-code prompt sends nothing', async function () {
    const h = clientHarness({ proof: null });
    await h.sandbox.window.renderFactionPrizeAdmin('box');
    h.els.btn.onclick();
    await tick();
    assert.strictEqual(h.prompts.length, 1);
    assert.strictEqual(h.calls.filter(function (c) { return c.name === 'adminApproveFactionPayout'; }).length, 0);
    assert.strictEqual(h.els.btn.disabled, false);
});

test('client: declining the confirm dialog asks for no code and sends nothing', async function () {
    const h = clientHarness({ confirm: false });
    await h.sandbox.window.renderFactionPrizeAdmin('box');
    h.els.btn.onclick();
    await tick();
    assert.strictEqual(h.prompts.length, 0);
    assert.strictEqual(h.calls.filter(function (c) { return c.name === 'adminApproveFactionPayout'; }).length, 0);
});

test('client: if the fresh-code prompt is unavailable, nothing is sent', async function () {
    const h = clientHarness({ stepUp: 'missing' });
    await h.sandbox.window.renderFactionPrizeAdmin('box');
    h.els.btn.onclick();
    await tick();
    assert.strictEqual(h.calls.filter(function (c) { return c.name === 'adminApproveFactionPayout'; }).length, 0);
});

test('step-up approval pays frozen recipients after a faction change or removed contributor rows', async function () {
    setup();
    fake.db.store['users/winuser1'].faction = 'honey_badgers';
    fake.db.store['satoshiFavor/current/contributors/winuser1'].faction = 'honey_badgers';
    delete fake.db.store['satoshiFavor/current/contributors/loseuser1'];
    const fn = approveFn();
    const missing = await rejects(fn.run(APPROVE, adminCtx()));
    assert.ok(missing, 'no proof, no approval');
    assert.strictEqual(winRows().length, 0);
    const proof = await issueProof('adminApproveFactionPayout');
    const res = await fn.run(Object.assign({ freshProofId: proof }, APPROVE), adminCtx());
    assert.strictEqual(res.failed, 0, JSON.stringify(res));
    assert.strictEqual(winRows().length, 4);
});

(async function () {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('✅ ' + t.name); }
        catch (e) { failed++; console.log('❌ ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
