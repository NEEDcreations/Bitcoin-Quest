#!/usr/bin/env node
// Red Team review of 397dd1915: fixes NEW-1..NEW-7 and open points (a)-(c).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const src = (f) => require(path.join(root, 'functions', 'src', f));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { makeAdmin, makeDb } = require('./helpers-fake-firestore');

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(() => { console.log('ok ' + name); passed++; },
        (e) => { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }));
}
const DAY = 86400000;
const HOUR = 3600000;

// ---------- NEW-1 ----------
test('NEW-1: cipher sats spike check is not dead code after a throw', () => {
    const g = read('functions/src/gifting.js');
    assert.ok(!/throw httpsError\('failed-precondition', 'Sats claims are paused for a moment\. Try again later\.'\);\s*\{\s*const spike/.test(g));
    const cs = g.indexOf('const claimCipherSats');
    const body = g.slice(cs > 0 ? cs : 0);
    assert.ok(body.includes("commitInTx(t, spikeState, plan.amount, 'cipher_sats')"), 'spike reserved in cipher sats transaction');
});

// ---------- NEW-2 ----------
test('NEW-2: ramp lock is set only after failWait and budget reserve', () => {
    const g = read('functions/src/gifting.js');
    const cs = g.indexOf("commitInTx(t, spikeState, plan.amount, 'cipher_sats')");
    const reserve = g.indexOf("t.set(ledgerRef, require('./withdrawalRamp').reservePatch()", cs);
    const failWait = g.indexOf('if (!failWait.ok)', g.indexOf('const failWait'));
    const budget = g.indexOf('if (!budgetPlan.ok)', failWait);
    assert.ok(failWait < budget && budget < cs && cs < reserve, [failWait, budget, cs, reserve].join(','));
});

test('NEW-2: failCipherClaim clears rampReserved, so other paths are not locked out', async () => {
    const { failCipherClaim } = src('cipherSatsRelease.js');
    const ramp = src('withdrawalRamp.js');
    const fake = makeDb();
    const s = fake.db.store;
    const uid = 'uidRamp1';
    s['users/' + uid] = { cipherSatsBalance: 800 };
    s['cipher_sats_locks/' + uid] = { uid, phase: 'paying', amount: 200, claimId: 'c1', day: '2026-11-18' };
    s['cipher_sats_payouts/c1'] = { uid, amount: 200, status: 'paying', day: '2026-11-18', claimId: 'c1' };
    s['faucet_ledger/' + uid] = { rampReserved: 1, rampSettledCount: 5, rampFirstSettledAtMs: 1, rampLastSettledAtMs: 1 };
    const reserved = { uid, lockId: uid, claimId: 'c1', amount: 200, fee: 10, net: 190, address: 'a@wallet.example', day: '2026-11-18', playerDayId: uid + '_2026-11-18' };
    const out = await failCipherClaim({ db: fake.db, admin: makeAdmin() }, reserved, 'refused');
    assert.strictEqual(out.applied, true);
    assert.strictEqual(s['faucet_ledger/' + uid].rampReserved, 0);
    const rd = ramp.assess(s['faucet_ledger/' + uid], { amount: 100, nowMs: Date.now(), accountStartMs: 1 });
    assert.notStrictEqual(rd.code, 'ramp_inflight');
});

test('NEW-2: restoreCipherClaim clears rampReserved', async () => {
    const { restoreCipherClaim } = src('cipherSatsRelease.js');
    const fake = makeDb();
    const s = fake.db.store;
    const uid = 'uidRamp2';
    s['users/' + uid] = { cipherSatsBalance: 800 };
    s['cipher_sats_locks/' + uid] = { uid, phase: 'reserved', amount: 200, claimId: 'c2', day: '2026-11-18' };
    s['cipher_sats_payouts/c2'] = { uid, amount: 200, status: 'reserved', day: '2026-11-18', claimId: 'c2' };
    s['faucet_ledger/' + uid] = { rampReserved: 1 };
    await restoreCipherClaim({ db: fake.db, admin: makeAdmin() }, { uid, lockId: uid, claimId: 'c2', amount: 200, day: '2026-11-18', playerDayId: uid + '_2026-11-18' });
    assert.strictEqual(s['faucet_ledger/' + uid].rampReserved, 0);
});

test('NEW-2: adminResolveCipherSatsClaim settles or releases the ramp', () => {
    const g = read('functions/src/gifting.js');
    const a = g.indexOf('const adminResolveCipherSatsClaim');
    const body = g.slice(a, g.indexOf('module.exports', a));
    assert.ok(body.includes("resolution === 'paid'"));
    assert.ok(body.includes('ramp.settlePatch'));
    assert.ok(body.includes('ramp.releasePatch()'));
});

// ---------- NEW-3 ----------
test('NEW-3: spike reservation adds to the minute bucket inside a transaction', async () => {
    const spike = src('payoutSpike.js');
    const fake = makeDb();
    const db = fake.db;
    const now = Date.now();
    async function reserve(amount) {
        let res;
        await db.runTransaction(async (t) => {
            const st = await spike.readInTx(t, db, now);
            res = spike.commitInTx(t, st, amount, 'test');
            if (!res.ok) throw new Error('refused');
        }).catch(() => {});
        return res;
    }
    assert.strictEqual((await reserve(1000)).ok, true);
    assert.strictEqual((await reserve(1500)).ok, true);
    const key = 'payout_spike_minutes/' + spike.minuteId(now);
    assert.strictEqual(fake.db.store[key].sats, 2500);
    const big = await reserve(4200);
    assert.strictEqual(big.ok, false);
    assert.strictEqual(big.code, 'spike_pause');
    assert.strictEqual(fake.db.store[key].sats, 2500, 'refused reservation is not recorded');
    await spike.afterRefusal(db, null, big);
    assert.strictEqual(fake.db.store['config/killSwitch'].enabled, true);
});

test('NEW-3: legacy record with admin null adds instead of overwriting', async () => {
    const spike = src('payoutSpike.js');
    const fake = makeDb();
    await spike.record(fake.db, null, 700);
    await spike.record(fake.db, null, 300);
    const key = 'payout_spike_minutes/' + spike.minuteId(Date.now());
    assert.strictEqual(fake.db.store[key].sats, 1000);
});

test('NEW-3: cipher win and Favor pass the real amount, all paths reserve in the transaction', () => {
    const g = read('functions/src/gifting.js');
    const f = read('functions/src/favorBlockClaims.js');
    const i = read('functions/index.js');
    assert.ok(!g.includes("check(db, admin, 0, 'cipher_win')"));
    assert.ok(!f.includes("check(db, null, 0, 'favor')"));
    assert.ok(g.includes("commitInTx(t, spikeState, amount, 'cipher_win')"));
    assert.ok(f.includes("commitInTx(t, spikeState, amount, 'favor')"));
    assert.ok(i.includes("commitInTx(t, spikeState, amount, 'faucet')"));
    assert.ok(!f.includes('payoutSpike\').record(db, null'));
});

// ---------- NEW-4 ----------
test('NEW-4: first sight of a recent password reset starts a hold', () => {
    const hold = src('satsHold.js');
    const now = Date.now();
    const created = new Date(now - 60 * DAY).toUTCString();
    const reset = new Date(now - 1 * HOUR).toUTCString();
    const r = hold.credentialChange({}, { metadata: { creationTime: created }, tokensValidAfterTime: reset }, now);
    assert.strictEqual(r.hold, true);
    // Never reset: boundary equals creation -> no hold.
    const r2 = hold.credentialChange({}, { metadata: { creationTime: created }, tokensValidAfterTime: created }, now);
    assert.strictEqual(r2.hold, false);
    // Old reset (> 7 days) -> no hold.
    const r3 = hold.credentialChange({}, { metadata: { creationTime: created }, tokensValidAfterTime: new Date(now - 8 * DAY).toUTCString() }, now);
    assert.strictEqual(r3.hold, false);
});

test('NEW-4: reconcileEmail records credBoundaryMs on login sync', () => {
    const ec = read('functions/src/emailChange.js');
    const a = ec.indexOf('async function reconcileEmail');
    const b = ec.indexOf('async function beginPayout');
    const body = ec.slice(a, b > a ? b : undefined);
    assert.ok(body.includes('credBoundaryMs'));
    assert.ok(body.includes('credentialChange'));
});

// ---------- NEW-5 / (c) ----------
test('NEW-5/(c): canonical and legacy lock docs are both read', async () => {
    const fg = src('faucetGuard.js');
    const docs = {
        'lightning_addresses/bob@wallet.com.': { uid: 'bannedX' },
        'lightning_addresses/alice+tag@wallet.com': { uid: 'alice' },
    };
    const db = { collection: (c) => ({ doc: (id) => ({ id, _p: c + '/' + id }) }) };
    const reader = async (ref) => ({ exists: !!docs[ref._p], data: () => docs[ref._p] });
    const r = await fg.readAddressLocks(reader, db, 'bob@wallet.com', 'userY');
    assert.strictEqual(r.conflictUid, 'bannedX');
    const r2 = await fg.readAddressLocks(reader, db, 'alice@wallet.com', 'alice');
    assert.ok(fg.lockDocIds('alice@wallet.com').includes('alice@wallet.com'));
    assert.ok(read('functions/src/faucetGuard.js').includes("startAt(local + '+')"), 'legacy +tag locks read by id range');
    assert.strictEqual(r2.conflictUid, '');
    const g = read('functions/src/gifting.js');
    assert.ok(!g.includes('if (res.ok && lockId !== saved)'));
    for (const f of ['functions/index.js', 'functions/src/gifting.js', 'functions/src/favorBlockClaims.js', 'functions/src/resetLightningAddress.js']) {
        assert.ok(read(f).includes('readAddressLocks'), f);
    }
    assert.ok((g.match(/readAddressLocks/g) || []).length >= 2, 'cipher win and cipher sats');
});

// ---------- (b) ----------
test('(b): payment form keeps +tag, lock key strips it', () => {
    const fg = src('faucetGuard.js');
    assert.strictEqual(fg.normalizeLightningAddress('lightning:Alice+Tips@Wallet.com.'), 'alice+tips@wallet.com');
    assert.strictEqual(fg.lockDocId('alice+tips@wallet.com'), 'alice@wallet.com');
    assert.strictEqual(fg.addressRateDocId('alice+tips@wallet.com'), fg.addressRateDocId('alice@wallet.com'));
    assert.ok(!read('functions/index.js').includes('canonicalLightningAddress(normalizeLnAddress(data.lightningAddress))'));
});

// ---------- (a) ----------
test('(a): first Lightning address bind holds and does not pay on the same call', () => {
    const i = read('functions/index.js');
    const a = i.indexOf('Open point (a)');
    assert.ok(a > 0);
    const body = i.slice(a, a + 2200);
    assert.ok(body.includes('if (!saved)'));
    assert.ok(body.includes('lightning_address_first_set'));
    assert.ok(body.includes('bindStart.ms + require(\'./src/satsHold\').HOLD_MS'));
    assert.ok(i.includes("code: 'lightning_address_bound'"));
});

// ---------- NEW-6 ----------
test('NEW-6: mid tier 24h cooldown across midnight ET', () => {
    const ramp = src('withdrawalRamp.js');
    const at2359 = Date.parse('2026-12-11T04:59:00Z'); // 11:59 PM ET
    const at0001 = Date.parse('2026-12-11T05:01:00Z'); // 12:01 AM ET
    const start = at2359 - 10 * DAY;
    const l = { rampSettledCount: 4, rampFirstSettledAtMs: start, rampLastSettledAtMs: at2359 };
    assert.strictEqual(ramp.assess(l, { amount: 150, nowMs: at0001, accountStartMs: start }).code, 'ramp_cooldown');
    assert.strictEqual(ramp.assess(l, { amount: 150, nowMs: at2359 + 24 * HOUR, accountStartMs: start }).ok, true);
    // Full tier (day 30+) has no 24h cooldown.
    assert.strictEqual(ramp.assess(l, { amount: 200, nowMs: at0001, accountStartMs: at2359 - 40 * DAY }).ok, true);
});

// ---------- NEW-7 ----------
test('NEW-7: lookup settlement carries the wallet reply and after-pay fee check uses it', async () => {
    const cipher = src('cipherClaim.js');
    const s = await cipher.lookupSettlement({ lookup: async () => ({ paid: true, preimage: 'ab', fees_paid: 50000 }), sleep: async () => {} });
    assert.strictEqual(s.action, 'paid');
    assert.strictEqual(s.raw.fees_paid, 50000);
    const i = read('functions/index.js');
    assert.ok(i.includes("checkAfterPay(db, (settlement && settlement.raw) || payResult"));
    const g = read('functions/src/gifting.js');
    assert.ok(g.includes("checkAfterPay(db, settlement.raw || null, netAmount, { source: 'cipher_win' })"));
    assert.ok(g.includes("checkAfterPay(db, settlement.raw || null, guardSats, { source: 'cipher_sats' })"));
});

Promise.all(queue).then(() => {
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
