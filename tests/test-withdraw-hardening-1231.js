#!/usr/bin/env node
// Withdrawal hardening, Dec 31 2026: holds, ramp, canonical Lightning
// addresses, fee guard, payout spike pause, in-transaction recheck.
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const src = (f) => require(path.join(root, 'functions', 'src', f));
const fs = require('fs');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('ok ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.stack || e)); failed++; }
}

function memDb(initial) {
    const docs = new Map(Object.entries(initial || {}));
    const ref = (p) => ({
        path: p, id: p.split('/').pop(),
        get: async () => ({ exists: docs.has(p), data: () => docs.get(p) }),
        set: async (d, o) => { docs.set(p, o && o.merge ? Object.assign({}, docs.get(p) || {}, d) : Object.assign({}, d)); },
    });
    return {
        docs,
        collection: (c) => ({ doc: (id) => ref(c + '/' + id) }),
        runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o) }),
    };
}

(async () => {
    const hold = src('satsHold.js');
    const DAY = 86400000;
    await test('hold is 7 days', () => { assert.strictEqual(hold.HOLD_MS, 7 * DAY); });
    await test('hold never moves earlier', () => {
        const now = 1_800_000_000_000;
        const later = now + 10 * DAY;
        assert.strictEqual(hold.nextHoldUntil({ satsHold: later }, now), later);
        assert.strictEqual(hold.nextHoldUntil({ satsHold: now + DAY }, now), now + 7 * DAY);
        assert.strictEqual(hold.nextHoldUntil(undefined, now), now + 7 * DAY);
    });
    await test('malformed hold fails closed, absent hold does not hold', () => {
        const now = Date.now();
        assert.strictEqual(hold.isHeld({}, now), false);
        assert.strictEqual(hold.isHeld({ satsHold: 'soon' }, now), true);
        assert.strictEqual(hold.isHeld({ satsHold: { weird: 1 } }, now), true);
    });
    await test('every hold trigger is wired', () => {
        const sf = fs.readFileSync(path.join(root, 'functions/src/secondFactor.js'), 'utf8');
        for (const r of ['2fa_added', 'recovery']) assert.ok(sf.includes(r), r);
        assert.ok((sf.match(/applyHold/g) || []).length >= 5, 'secondFactor hold hooks');
        const ec = fs.readFileSync(path.join(root, 'functions/src/emailChange.js'), 'utf8');
        assert.ok(ec.includes('nextHoldUntil'));
        const rl = fs.readFileSync(path.join(root, 'functions/src/resetLightningAddress.js'), 'utf8');
        assert.ok(rl.includes('nextHoldUntil'));
    });

    const ramp = src('withdrawalRamp.js');
    const now = Date.UTC(2026, 11, 31);
    const young = now - 10 * DAY;
    await test('ramp: withdrawals 1-3 capped at 100 per claim', () => {
        assert.strictEqual(ramp.assess({}, { amount: 100, nowMs: now, accountStartMs: young }).ok, true);
        assert.strictEqual(ramp.assess({}, { amount: 101, nowMs: now, accountStartMs: young }).ok, false);
        assert.strictEqual(ramp.assess({ rampSettledCount: 2, rampFirstSettledAtMs: now - 5 * DAY }, { amount: 101, nowMs: now, accountStartMs: young }).ok, false);
    });
    await test('ramp: 48h between first and second', () => {
        const l = { rampSettledCount: 1, rampFirstSettledAtMs: now - 47 * 3600000 };
        assert.strictEqual(ramp.assess(l, { amount: 50, nowMs: now, accountStartMs: young }).code, 'ramp_gap');
        l.rampFirstSettledAtMs = now - 49 * 3600000;
        assert.strictEqual(ramp.assess(l, { amount: 50, nowMs: now, accountStartMs: young }).ok, true);
    });
    await test('ramp: 150 after 3 settled before day 30, 200 from day 30', () => {
        const l = { rampSettledCount: 3, rampFirstSettledAtMs: now - 9 * DAY, rampLastSettledAtMs: now - 2 * DAY };
        assert.strictEqual(ramp.assess(l, { amount: 150, nowMs: now, accountStartMs: young }).ok, true);
        assert.strictEqual(ramp.assess(l, { amount: 151, nowMs: now, accountStartMs: young }).ok, false);
        const old = now - 31 * DAY;
        assert.strictEqual(ramp.assess(l, { amount: 200, nowMs: now, accountStartMs: old }).ok, true);
        assert.strictEqual(ramp.assess(l, { amount: 201, nowMs: now, accountStartMs: old }).ok, false);
    });
    await test('ramp: in-flight withdrawal blocks another', () => {
        assert.strictEqual(ramp.assess({ rampReserved: 1 }, { amount: 10, nowMs: now, accountStartMs: young }).code, 'ramp_inflight');
    });

    const fg = src('faucetGuard.js');
    await test('canonical Lightning address variants share one lock key', () => {
        const base = fg.lockDocId('alice@example.com');
        const variants = ['Alice@Example.com', ' alice@example.com ', 'lightning:alice@example.com', 'LIGHTNING:alice@example.com',
            'alice@example.com.', 'alice+tips@example.com', 'alice@example.com..', 'ａｌｉｃｅ@example.com', 'mailto:alice@example.com'];
        for (const v of variants) assert.strictEqual(fg.lockDocId(v), base, v + ' -> ' + fg.lockDocId(v));
        assert.notStrictEqual(fg.lockDocId('bob@example.com'), base);
    });

    const spike = src('payoutSpike.js');
    await test('payout spike over threshold trips the kill switch', async () => {
        const db = memDb({});
        await spike.record(db, null, 5001);
        const r = await spike.check(db, null, 0, 'test');
        assert.strictEqual(r.ok, false);
        const ks = db.docs.get('config/killSwitch');
        assert.ok(ks && ks.enabled === true, JSON.stringify(ks));
    });
    await test('payout spike under threshold allows', async () => {
        const db = memDb({});
        await spike.record(db, null, 100);
        const r = await spike.check(db, null, 0, 'test');
        assert.strictEqual(r.ok, true);
    });

    await test('recheck is inside the transaction on all four payout paths', () => {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
        const f = fs.readFileSync(path.join(root, 'functions/src/favorBlockClaims.js'), 'utf8');
        assert.ok(idx.includes('payoutRecheck'));
        assert.ok((g.match(/recheckInTx/g) || []).length >= 2);
        assert.ok(f.includes('recheckInTx'));
    });
    await test('fee guard on faucet, cipher wins and cipher sats', () => {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
        assert.ok(idx.includes('invoiceFeeGuard.checkBeforePay'));
        assert.ok((g.match(/invoiceFeeGuard'\)\.checkBeforePay/g) || []).length >= 2);
    });
    await test('cipher win ignores caller invoice and address', () => {
        const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
        assert.ok(g.includes('lockedPrizeDestination'));
    });
    await test('admin unban static key path disabled; toggle and payout tools need step-up', () => {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        assert.ok(idx.includes('adminUnbanUserHttpDisabled'));
        const tf = idx.indexOf('exports.toggleFaucet');
        assert.ok(tf > 0 && idx.slice(tf, tf + 3000).includes('requireAdminStepUp'));
        const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
        assert.ok((g.match(/requireAdminStepUp/g) || []).length >= 2);
    });
    await test('faucet fails closed when settings doc missing', () => {
        const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
        assert.ok(idx.includes('paused === false') || idx.includes('paused !== false'));
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
