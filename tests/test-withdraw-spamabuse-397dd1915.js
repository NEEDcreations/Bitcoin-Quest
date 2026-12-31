#!/usr/bin/env node
// Spam/Abuse review of 397dd1915: M1, L1, L3, L5, I2, and QA cases M1-M3.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const src = (f) => require(path.join(root, 'functions', 'src', f));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { makeDb } = require('./helpers-fake-firestore');

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(() => { console.log('ok ' + name); passed++; },
        (e) => { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }));
}

test('QA M1: a released cipher win reservation is removed from the spike bucket', async () => {
    const spike = src('payoutSpike.js');
    const fake = makeDb();
    const now = Date.now();
    const minute = Math.floor(now / 60000);
    fake.db.store['payout_spike_minutes/m' + minute] = { sats: 1500, minute };
    await spike.releaseCounted(fake.db, minute, 500);
    assert.strictEqual(fake.db.store['payout_spike_minutes/m' + minute].sats, 1000);
    const g = read('functions/src/gifting.js');
    const rel = g.slice(g.indexOf('async function releaseCipherWinReservation'), g.indexOf('const cipherSatsClaimLockCheck'));
    assert.ok(rel.includes('releaseCounted'), 'release undoes the spike count');
    assert.ok(g.includes('spikeMinute: spikeRes.minute'), 'reservation stamps its bucket');
});

test('M1: failed claimCipherWin attempts are rate limited per uid', () => {
    const g = read('functions/src/gifting.js');
    assert.ok(g.includes('cipher_win_fail_'));
    assert.ok(g.includes('noteCipherWinFailure(releasedUid)'));
    assert.ok(g.includes('Too many failed prize claims.'));
});

test('M1: alert-only tier at 60% alerts without pausing', async () => {
    const spike = src('payoutSpike.js');
    assert.strictEqual(spike.ALERT_FRACTION, 0.6);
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
    assert.strictEqual((await reserve(2000)).alert, false);
    const r = await reserve(1100); // 3100 >= 3000
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.alert, true);
    await spike.alertOnly(db, null, r, 'test');
    assert.ok(!fake.db.store['config/killSwitch'], 'not paused');
    const notes = Object.keys(fake.db.store).filter((k) => k.startsWith('admin_notifications/'));
    assert.strictEqual(notes.length, 1);
});

test('L1: canonicalization is idempotent for U+3002 and strips odd dots', () => {
    const fg = src('faucetGuard.js');
    for (const x of ['a@b.com\u3002', 'a@b.com\uFF61', 'Alice+T@B.com.', 'lightning:a@b.com..']) {
        const once = fg.canonicalLightningAddress(x);
        assert.strictEqual(fg.canonicalLightningAddress(once), once, x);
        assert.ok(!once.endsWith('.'), x);
    }
    assert.strictEqual(fg.addressRateDocId('a@b.com\u3002'), fg.addressRateDocId('a@b.com'));
});

test('L3: satsHold false or 0 is malformed and held', () => {
    const h = src('satsHold.js');
    assert.strictEqual(h.isHeld({ satsHold: false }, Date.now()), true);
    assert.strictEqual(h.isHeld({ satsHold: 0 }, Date.now()), true);
    assert.strictEqual(h.isHeld({}, Date.now()), false);
});

test('L5: restore planner raises dropped holds and never lowers one', () => {
    const { planHoldRestore } = require(path.join(root, 'functions', 'scripts', 'restore-holds-from-audit.js'));
    const now = Date.now();
    const rows = [{ uid: 'u1', holdUntil: now + 1000 }, { uid: 'u1', holdUntil: now + 5000 }, { uid: 'u2', holdUntil: now + 9000 }, { uid: 'u3', holdUntil: now - 1 }];
    const plan = planHoldRestore(rows, { u1: {}, u2: { satsHold: now + 20000 }, u3: {} }, now);
    assert.deepStrictEqual(plan, [{ uid: 'u1', satsHold: now + 5000 }]);
});

test('L2: credBoundaryMs backfill script exists and is dry-run by default', () => {
    const s = read('functions/scripts/backfill-cred-boundary.js');
    assert.ok(s.includes("process.argv.includes('--apply')"));
    assert.ok(s.includes('credBoundaryMs'));
});

test('QA M2: legacy lock under an old spelling owned by another uid blocks the canonical claim', async () => {
    const fg = src('faucetGuard.js');
    const docs = { 'lightning_addresses/bob@wallet.com.': { uid: 'bannedX' }, 'lightning_addresses/lightning:carol@wallet.com': { uid: 'otherC' } };
    const db = { collection: (c) => ({ doc: (id) => ({ _p: c + '/' + id }) }) };
    const reader = async (ref) => ({ exists: !!docs[ref._p], data: () => docs[ref._p] });
    assert.strictEqual((await fg.readAddressLocks(reader, db, 'bob@wallet.com', 'userY')).conflictUid, 'bannedX');
    assert.strictEqual((await fg.readAddressLocks(reader, db, 'CAROL@wallet.com', 'userZ')).conflictUid, 'otherC');
});

test('QA M3: +tag is kept on the paid address and stripped only for keys', () => {
    const fg = src('faucetGuard.js');
    assert.strictEqual(fg.normalizeLightningAddress('alice+tag@wallet.com'), 'alice+tag@wallet.com');
    assert.strictEqual(fg.lockDocId('alice+tag@wallet.com'), 'alice@wallet.com');
    assert.strictEqual(src('cipherSatsClaim.js').assessLockedAddress({ uid: 'u', saved: 'alice+tag@wallet.com', lockExists: true, lockOwner: 'u' }).address, 'alice+tag@wallet.com');
});

test('I2: Favor compares addresses by canonical key', () => {
    const f = read('functions/src/favorBlockClaims.js');
    const body = f.slice(f.indexOf('function normalizeLn(addr)'), f.indexOf('function validLn'));
    assert.ok(body.includes('canonicalLightningAddress'));
});

Promise.all(queue).then(() => {
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
