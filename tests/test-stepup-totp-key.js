#!/usr/bin/env node
'use strict';
// Proof-only step-up (Dec 17, Phil): adminAccountLocks, adminUnconfirmAge18,
// adminResetAge18, adminSetFavorClaims, adminFreezeFavorEpoch,
// adminResolveFavorReview and claimFavorBlock accept only a fresh
// freshProofId from totpStepUp. A raw 6-digit code is refused with
// failed-precondition "Verify your authenticator first" and never reaches
// acceptTotp or decryptTotpSecret, so these functions need no
// TOTP_ENCRYPTION_KEY binding and no new runtime service accounts.
// Offline: fake Firestore, fake clock, no network, no secrets.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const SF = require(path.join(root, 'functions', 'src', 'secondFactor'));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
global.__BTC_MFA_NOW__ = () => NOW;
class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const SEVEN = ['adminAccountLocks', 'adminUnconfirmAge18', 'adminResetAge18', 'adminSetFavorClaims', 'adminFreezeFavorEpoch', 'adminResolveFavorReview', 'claimFavorBlock'];
// Other step-up actions keep accepting a raw code.
const OTHERS = ['adminResetSecondFactor', 'adminSetKillSwitch', 'adminSetSitewideCaps', 'deleteAccount', 'resetLightningAddress'];

function fakeDb() {
    const store = {};
    let auto = 0;
    function docRef(col, id) {
        const key = col + '/' + id;
        return {
            id, path: key,
            async get() { const v = store[key]; return { exists: v !== undefined, id, ref: this, data: () => (v === undefined ? undefined : Object.assign({}, v)) }; },
            async set(v, o) { store[key] = o && o.merge ? Object.assign({}, store[key] || {}, v) : Object.assign({}, v); },
            async update(v) { store[key] = Object.assign({}, store[key] || {}, v); },
            async delete() { delete store[key]; },
        };
    }
    function colRef(col) {
        const filters = [];
        const q = {
            doc(id) { return docRef(col, id || ('auto' + (++auto))); },
            async add(v) { const r = docRef(col, 'auto' + (++auto)); await r.set(v); return r; },
            where(f, op, val) { filters.push([f, val]); return q; },
            limit() { return q; },
            async get() {
                const docs = Object.keys(store).filter(k => k.indexOf(col + '/') === 0)
                    .filter(k => filters.every(([f, val]) => store[k][f] === val))
                    .map(k => ({ id: k.slice(col.length + 1), ref: docRef(col, k.slice(col.length + 1)), data: () => store[k] }));
                return { empty: !docs.length, size: docs.length, docs, forEach: fn => docs.forEach(fn) };
            },
        };
        return q;
    }
    return {
        store,
        collection: colRef,
        batch() { const ops = []; return { delete(r) { ops.push(() => r.delete()); }, set(r, v, o) { ops.push(() => r.set(v, o)); }, update(r, v) { ops.push(() => r.update(v)); }, async commit() { for (const f of ops) await f(); } }; },
        async runTransaction(fn) { return fn({ get: r => r.get(), set: (r, v, o) => r.set(v, o), update: (r, v) => r.update(v), delete: r => r.delete(), create: (r, v) => r.set(v) }); },
    };
}

// checkDelta 0 = the code is valid. Counts calls so a test can see whether
// the authenticator secret was decrypted and checked.
function setup() {
    const db = fakeDb();
    const calls = { checkDelta: 0 };
    const authApi = {
        async getUser(uid) { return { uid, customClaims: { admin: true }, multiFactor: { enrolledFactors: [] } }; },
    };
    const api = SF.initSecondFactor({
        db,
        admin: { auth: () => authApi, firestore: { FieldValue: { serverTimestamp: () => new Date(NOW), increment: n => n, delete: () => undefined } } },
        HttpsError,
        authenticator: { generateSecret: () => 'x', keyuri: () => 'otpauth', checkDelta: () => { calls.checkDelta++; return 0; }, options: {} },
        QRCode: { toDataURL: async () => '' },
    });
    return { db, api, calls };
}

function ctx(uid, data) {
    const c = {
        auth: { uid, token: { admin: true, auth_time: Math.floor((NOW - 60000) / 1000), firebase: {} } },
        rawRequest: { headers: {} },
    };
    return SF.stamp(data || {}, c);
}

async function seedTotp(db, uid, encrypted) {
    const row = { enabled: true, enabledAt: new Date(NOW - 29 * DAY), lastAcceptedStep: 0 };
    if (encrypted) { row.secretEnc = true; row.secret = 'aa'.repeat(12) + ':' + 'bb'.repeat(10) + ':' + 'cc'.repeat(16); }
    else { row.secretEnc = false; row.secret = 'JBSWY3DPEHPK3PXP'; }
    await db.collection('totp_secrets').doc(uid).set(row);
}

async function seedProof(db, uid, action, proofId, opts) {
    const o = opts || {};
    const verifiedAtMs = o.verifiedAtMs == null ? NOW - 1000 : o.verifiedAtMs;
    await db.collection('totp_fresh_proofs').doc(uid + '_' + action).set({
        uid, action, proofId, verifiedAtMs, expiresAtMs: verifiedAtMs + 5 * 60000, consumed: o.consumed === true,
    });
}

async function rejected(fn) {
    try { await fn(); } catch (e) { return e; }
    return null;
}

const prevKey = process.env.TOTP_ENCRYPTION_KEY;
delete process.env.TOTP_ENCRYPTION_KEY; // these functions run without the key bound

for (const action of SEVEN) {
    test(action + ': a raw 6-digit code is refused with failed-precondition "Verify your authenticator first"', async () => {
        const { api, db, calls } = setup();
        await seedTotp(db, 'u1', false); // plaintext secret: on the old code this raw code would be accepted
        const e = await rejected(() => api.requireFreshStepUp(ctx('u1', { code: '123456' }), action));
        assert.ok(e, 'raw code must be refused');
        assert.strictEqual(e.code, 'failed-precondition', 'code ' + e.code + ': ' + e.message);
        assert.strictEqual(e.message, 'Verify your authenticator first');
        assert.strictEqual(calls.checkDelta, 0, 'acceptTotp must not run');
    });

    test(action + ': a raw code never reaches decrypt, even with no TOTP_ENCRYPTION_KEY (no "temporarily unavailable")', async () => {
        const { api, db, calls } = setup();
        await seedTotp(db, 'u1', true); // encrypted secret: old code fails inside decryptTotpSecret
        const e = await rejected(() => api.requireAdminStepUp(ctx('u1', { code: '123456' }), action));
        assert.ok(e, 'raw code must be refused');
        assert.strictEqual(e.message, 'Verify your authenticator first', 'got: ' + e.message);
        assert.strictEqual(calls.checkDelta, 0);
    });

    test(action + ': no proof and no code is refused; a proof is required', async () => {
        const { api, db } = setup();
        await seedTotp(db, 'u1', true);
        const e = await rejected(() => api.requireFreshStepUp(ctx('u1', {}), action));
        assert.ok(e && e.code === 'failed-precondition', 'must refuse');
        assert.strictEqual(e.message, 'Verify your authenticator first');
    });

    test(action + ': a fresh proof from totpStepUp passes without TOTP_ENCRYPTION_KEY, and is single use', async () => {
        const { api, db, calls } = setup();
        await seedTotp(db, 'u1', true);
        const proofId = 'a'.repeat(32);
        await seedProof(db, 'u1', action, proofId);
        const sf = await api.requireFreshStepUp(ctx('u1', { freshProofId: proofId }), action);
        assert.strictEqual(sf.totp, true);
        assert.strictEqual(calls.checkDelta, 0, 'proof path does not decrypt');
        const again = await rejected(() => api.requireFreshStepUp(ctx('u1', { freshProofId: proofId }), action));
        assert.ok(again && again.code === 'failed-precondition', 'a consumed proof is refused');
    });

    test(action + ': an expired proof, or a proof issued for another action, is refused', async () => {
        const a = setup();
        await seedTotp(a.db, 'u1', true);
        const proofId = 'b'.repeat(32);
        await seedProof(a.db, 'u1', action, proofId, { verifiedAtMs: NOW - 6 * 60000 });
        const e1 = await rejected(() => a.api.requireFreshStepUp(ctx('u1', { freshProofId: proofId }), action));
        assert.ok(e1 && e1.code === 'failed-precondition', 'expired proof refused');
        const b = setup();
        await seedTotp(b.db, 'u1', true);
        await seedProof(b.db, 'u1', 'deleteAccount', proofId);
        const e2 = await rejected(() => b.api.requireFreshStepUp(ctx('u1', { freshProofId: proofId }), action));
        assert.ok(e2 && e2.code === 'failed-precondition', 'proof for another action refused');
    });
}

for (const action of OTHERS) {
    test(action + ': other step-up callers still accept a raw code (unchanged)', async () => {
        const { api, db, calls } = setup();
        await seedTotp(db, 'u1', false);
        await api.requireFreshStepUp(ctx('u1', { code: '123456' }), action);
        assert.strictEqual(calls.checkDelta, 1, 'raw code still checked through acceptTotp');
    });
}

test('allowed actions: totpStepUp can issue a proof for each of the 7 (FRESH_ACTIONS)', () => {
    const src = fs.readFileSync(path.join(root, 'functions', 'src', 'secondFactor.js'), 'utf8');
    const start = src.indexOf('const FRESH_ACTIONS = {');
    const block = src.slice(start, src.indexOf('};', start));
    SEVEN.forEach(a => assert.ok(new RegExp('\\b' + a + ':\\s*true').test(block), a + ' missing from FRESH_ACTIONS'));
    const step = src.slice(src.indexOf('const totpStepUp = '), src.indexOf('const totpListDevices'));
    assert.ok(step.indexOf('if (!FRESH_ACTIONS[action])') > 0, 'totpStepUp checks FRESH_ACTIONS');
    assert.ok(step.indexOf('issueFreshProof(uid, action, nowMs)') > 0, 'totpStepUp issues an action-bound proof');
});

test('source: the proof-only refusal comes before the raw-code branch in requireFreshStepUp', () => {
    const src = fs.readFileSync(path.join(root, 'functions', 'src', 'secondFactor.js'), 'utf8');
    const fn = src.slice(src.indexOf('async function requireFreshStepUp(context, action)'), src.indexOf('async function revokeSessions'));
    const proof = fn.indexOf('await consumeFreshProof(uid, action, proofId, nowMs);');
    const only = fn.indexOf('PROOF_ONLY_ACTIONS[action]');
    const code = fn.indexOf('await acceptTotp(uid, code, nowMs);');
    assert.ok(proof > 0 && only > proof && code > only, 'order must be proof, proof-only refusal, raw code');
});

test('source: the 7 are wired to requireFreshStepUp / requireAdminStepUp with their own action name', () => {
    const idx = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
    assert.ok(/requireAdminStepUp\(secondFactor\.stamp\(data, context\), action\)/.test(idx), 'adminAccountLocks step-up');
    const lock = fs.readFileSync(path.join(root, 'functions', 'src', 'accountLock.js'), 'utf8');
    assert.ok(lock.indexOf("stepUp(data, context, 'adminAccountLocks')") > 0);
    const age = fs.readFileSync(path.join(root, 'functions', 'src', 'confirmAge18.js'), 'utf8');
    assert.ok(age.indexOf("stepUp(data, context, 'adminUnconfirmAge18')") > 0 && age.indexOf("stepUp(data, context, 'adminResetAge18')") > 0);
    assert.ok(/sf\.requireAdminStepUp\(sf\.stamp\(data, context\), action \|\| 'adminUnconfirmAge18'\)/.test(age));
    const fav = fs.readFileSync(path.join(root, 'functions', 'src', 'favorBlockClaimsFns.js'), 'utf8');
    assert.ok(fav.indexOf("requireFreshStepUp(ctx, 'claimFavorBlock')") > 0);
    ['adminSetFavorClaims', 'adminFreezeFavorEpoch', 'adminResolveFavorReview'].forEach(a => {
        assert.ok(fav.indexOf("requireAdminStepUp(secondFactor.stamp(data, context), '" + a + "')") > 0, a);
    });
});

test('no key binding and no new runtime accounts: manifest stays 61', () => {
    process.env.GCLOUD_PROJECT = 'bitcoin-education-archive';
    const { RUNTIME_SERVICE_ACCOUNTS } = require(path.join(root, 'functions', 'src', 'runtimeServiceAccounts.js'));
    assert.strictEqual(Object.keys(RUNTIME_SERVICE_ACCOUNTS).length, 61);
    ['adminAccountLocks', 'adminUnconfirmAge18', 'adminResetAge18', 'adminSetFavorClaims', 'adminFreezeFavorEpoch', 'adminResolveFavorReview'].forEach(n => {
        assert.ok(!RUNTIME_SERVICE_ACCOUNTS[n], n + ' must not get a runtime account');
    });
});

function read(f) { return fs.readFileSync(path.join(root, f), 'utf8'); }

test('client: admin unlock calls totpStepUp (via _showFreshStepUp) and sends only freshProofId', () => {
    const p = read('admin-panel.js');
    const i = p.indexOf("httpsCallable('adminAccountLocks')");
    const seg = p.slice(i, i + 3500);
    assert.ok(seg.indexOf("window._showFreshStepUp('adminAccountLocks')") > 0, 'unlock asks for a proof first');
    assert.ok(seg.indexOf('payload.freshProofId = proof') > 0, 'unlock sends the proof');
    assert.ok(!/payload\.code\s*=/.test(seg), 'unlock never sends a raw code');
});

test('client: Favor admin actions go through sfGuarded, which gets a proof first', () => {
    const p = read('admin-panel.js');
    ['adminResolveFavorReview', 'adminFreezeFavorEpoch', 'adminSetFavorClaims'].forEach(a => {
        assert.ok(p.indexOf("sfGuarded('" + a + "'") > 0, a);
    });
    const g = p.slice(p.indexOf('function sfGuarded('), p.indexOf('function sfConfirm('));
    assert.ok(g.indexOf('sfStepUp(stepAction)') > 0 && g.indexOf('p.freshProofId = proof') > 0);
    assert.ok(!/\.code\s*=/.test(g));
});

test('client: claimFavorBlock sends a freshProofId from _showFreshStepUp, never a raw code', () => {
    const q = read('quests.js');
    const i = q.indexOf('function _sfDoClaim(');
    const seg = q.slice(i, i + 3000);
    assert.ok(seg.indexOf("window._showFreshStepUp('claimFavorBlock')") > 0);
    assert.ok(seg.indexOf('freshProofId: proof') > 0);
    assert.ok(!/code:\s*/.test(seg.replace(/d\.code === '[a-z_]+'/g, '')), 'no raw code in the claim payload');
});

test('client: _showFreshStepUp exchanges the code at totpStepUp and returns the proof', () => {
    const r = read('ranking.js');
    const i = r.indexOf('window._showFreshStepUp = function (action)');
    const seg = r.slice(i, r.indexOf('function mfaNeedsFreshCode', i));
    assert.ok(seg.indexOf("httpsCallable('totpStepUp')({ code: code, action: action })") > 0);
    assert.ok(seg.indexOf('freshProofId') > 0);
});

(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); passed++; console.log('  ok  ' + name); }
        catch (e) { failed++; console.log('  FAIL ' + name + ': ' + e.message); }
    }
    if (prevKey !== undefined) process.env.TOTP_ENCRYPTION_KEY = prevKey;
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
