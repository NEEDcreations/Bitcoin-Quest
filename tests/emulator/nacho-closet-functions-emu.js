#!/usr/bin/env node
'use strict';
// Calls the real spendTickets, dailySpin and checkNachoCustomBlock handlers
// against the Firestore emulator (demo project). Never touches live data.
//   firebase emulators:exec --only firestore --project demo-nacho-closet "node tests/emulator/nacho-closet-functions-emu.js"
process.env.GCLOUD_PROJECT = 'demo-nacho-closet';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-nacho-closet', storageBucket: 'demo-nacho-closet.appspot.com' });
if (!process.env.FIRESTORE_EMULATOR_HOST) { console.error('FIRESTORE_EMULATOR_HOST not set'); process.exit(2); }
const assert = require('assert');
const path = require('path');
const fnDir = path.join(__dirname, '..', '..', 'functions');
const idx = require(path.join(fnDir, 'index.js'));
const { getFirestore } = require(path.join(fnDir, 'node_modules/firebase-admin/lib/firestore'));
const db = getFirestore();
const catalog = require(path.join(fnDir, 'src/nachoClosetCatalog.js'));

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok', name); } catch (e) { fail++; console.log('FAIL', name, '-', e && e.message); } }
const ctx = (uid, extra) => ({ auth: { uid, token: Object.assign({ firebase: { sign_in_provider: 'password' } }, extra || {}) } });
let FAKE = null;
// Offset clock for the whole test process while a fake date is set. Time still
// advances, so gRPC deadlines work, and background Firestore work started under
// the fake date never sees the clock jump back.
function applyClock() {
  if (FAKE == null) { Date.now = RealNow; return; }
  const off = FAKE - RealNow();
  Date.now = () => RealNow() + off;
}
async function call(fn, data, c) { applyClock(); return callInner(fn, data, c); }
async function callInner(fn, data, c) { try { return { ok: true, data: await fn.run(data, c) }; } catch (e) { return { ok: false, code: e.code, message: e.message, details: e.details }; } }
async function setUser(uid, data) { await db.collection('users').doc(uid).set(Object.assign({ displayName: uid, orangeTickets: 1000 }, data)); }
async function getUser(uid) { return (await db.collection('users').doc(uid).get()).data() || {}; }
async function setEnt(uid, data) { const ref = db.collection('premium_entitlements').doc(uid); if (data === null) await ref.delete(); else await ref.set(data); }

const RealNow = Date.now;
const LAUNCH = Date.UTC(2027, 0, 3, 5);
function atTime(ms) { FAKE = ms; applyClock(); } // offset clock: time still advances, so gRPC deadlines work
function realTime() { FAKE = null; applyClock(); }
const AFTER = Date.UTC(2027, 0, 4, 17);
const DAY = 86400000;

(async () => {
  // ---------- spendTickets ----------
  const item = 'btc_beanie'; const price = catalog.getItem(item).price;
  await t('before Jan 3: paid member refused, nothing charged', async () => {
    atTime(Date.UTC(2026, 11, 24, 17));
    await setUser('pre', {}); await setEnt('pre', { subscriptionUntilMs: AFTER + 30 * DAY });
    const r = await call(idx.spendTickets, { itemId: item }, ctx('pre'));
    const u = await getUser('pre');
    assert.strictEqual(r.ok, false); assert.strictEqual(u.orangeTickets, 1000); assert.deepStrictEqual(u.nachoClosetOwned || [], []);
  });
  await t('after launch: free player refused by direct call, nothing charged', async () => {
    atTime(AFTER);
    await setUser('free', {}); await setEnt('free', null);
    const r = await call(idx.spendTickets, { itemId: item }, ctx('free'));
    const u = await getUser('free');
    assert.strictEqual(r.ok, false, JSON.stringify(r)); assert.strictEqual(r.code, 'permission-denied');
    assert.strictEqual(u.orangeTickets, 1000); assert.deepStrictEqual(u.nachoClosetOwned || [], []);
  });
  await t('after launch: trial refused, nothing charged', async () => {
    await setUser('trial', {}); await setEnt('trial', { subscriptionUntilMs: AFTER + 7 * DAY, trialUntilMs: AFTER + 7 * DAY });
    const r = await call(idx.spendTickets, { itemId: item }, ctx('trial'));
    const u = await getUser('trial');
    assert.strictEqual(r.ok, false); assert.strictEqual(u.orangeTickets, 1000); assert.deepStrictEqual(u.nachoClosetOwned || [], []);
  });
  await t('after launch: referral week refused, nothing charged', async () => {
    await setUser('ref', {}); await setEnt('ref', { subscriptionUntilMs: AFTER + 7 * DAY, referralWeek: true });
    const r = await call(idx.spendTickets, { itemId: item }, ctx('ref'));
    const u = await getUser('ref');
    assert.strictEqual(r.ok, false); assert.strictEqual(u.orangeTickets, 1000);
  });
  await t('paid member buys once and is charged once', async () => {
    await setUser('paid', {}); await setEnt('paid', { subscriptionUntilMs: AFTER + 30 * DAY });
    const r = await call(idx.spendTickets, { itemId: item }, ctx('paid'));
    const u = await getUser('paid');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(u.orangeTickets, 1000 - price); assert.deepStrictEqual(u.nachoClosetOwned, [item]);
    const again = await call(idx.spendTickets, { itemId: item }, ctx('paid'));
    const u2 = await getUser('paid');
    assert.strictEqual(again.ok, false, 'second buy refused as owned');
    assert.strictEqual(u2.orangeTickets, 1000 - price);
  });
  await t('paid member: two calls at the same moment buy once and charge once', async () => {
    await setUser('race', {}); await setEnt('race', { subscriptionUntilMs: AFTER + 30 * DAY });
    const rs = await Promise.all([call(idx.spendTickets, { itemId: 'custom_block' }, ctx('race')), call(idx.spendTickets, { itemId: 'custom_block' }, ctx('race'))]);
    const u = await getUser('race');
    assert.strictEqual(rs.filter(r => r.ok).length, 1, JSON.stringify(rs));
    assert.strictEqual(u.orangeTickets, 1000 - 300); assert.deepStrictEqual(u.nachoClosetOwned, ['custom_block']);
  });
  await t('paid member too poor: refused, nothing charged', async () => {
    await setUser('poor', { orangeTickets: 10 }); await setEnt('poor', { subscriptionUntilMs: AFTER + 30 * DAY });
    const r = await call(idx.spendTickets, { itemId: item }, ctx('poor'));
    assert.strictEqual(r.ok, false); assert.strictEqual((await getUser('poor')).orangeTickets, 10);
  });
  await t('existing Nook item (nacho_skin_nook) still open to a free player', async () => {
    await setUser('free2', {}); await setEnt('free2', null);
    const r = await call(idx.spendTickets, { itemId: 'nacho_skin_nook', quantity: 1 }, ctx('free2'));
    const u = await getUser('free2');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(u.orangeTickets, 1000 - 75);
  });
  await t('Premium read fails: refused, nothing charged', async () => {
    await setUser('readfail', {}); await setEnt('readfail', { subscriptionUntilMs: AFTER + 30 * DAY });
    // Make only the entitlement lookup fail.
    const orig = db.collection.bind(db);
    db.collection = (name) => { if (name === 'premium_entitlements') throw new Error('simulated read failure'); return orig(name); };
    let r;
    try { r = await call(idx.spendTickets, { itemId: item }, ctx('readfail')); } finally { db.collection = orig; }
    const u = await getUser('readfail');
    assert.strictEqual(r.ok, false, JSON.stringify(r));
    assert.strictEqual(u.orangeTickets, 1000); assert.deepStrictEqual(u.nachoClosetOwned || [], []);
    const ok = await call(idx.spendTickets, { itemId: item }, ctx('readfail'));
    assert.strictEqual(ok.ok, true, 'works again once readable');
  });

  // ---------- checkNachoCustomBlock ----------
  await t('checkNachoCustomBlock: not owned refused', async () => {
    await setUser('noblock', { nachoClosetOwned: [] });
    const r = await call(idx.checkNachoCustomBlock, { height: 0, pos: 'under' }, ctx('noblock'));
    assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'permission-denied');
  });
  let tip = null;
  await t('checkNachoCustomBlock: 0 and tip accepted, date returned', async () => {
    await setUser('blk', { nachoClosetOwned: ['custom_block'] });
    const r0 = await call(idx.checkNachoCustomBlock, { height: 0, pos: 'under' }, ctx('blk'));
    assert.strictEqual(r0.ok, true, JSON.stringify(r0)); assert.strictEqual(r0.data.date, 1231006505);
    tip = r0.data.tip;
    const rt = await call(idx.checkNachoCustomBlock, { height: tip, pos: 'above' }, ctx('blk'));
    assert.strictEqual(rt.ok, true, JSON.stringify(rt));
  });
  await t('checkNachoCustomBlock: tip+1 refused as not mined', async () => {
    const r = await call(idx.checkNachoCustomBlock, { height: tip + 1, pos: 'left' }, ctx('blk'));
    assert.strictEqual(r.ok, false); assert.match(r.message, /not been mined yet/);
  });
  await t('checkNachoCustomBlock: negative, decimal, text refused', async () => {
    for (const h of [-1, 2.5, '840000', null]) {
      const r = await call(idx.checkNachoCustomBlock, { height: h, pos: 'left' }, ctx('blk'));
      assert.strictEqual(r.ok, false, JSON.stringify(h)); assert.strictEqual(r.code, 'invalid-argument');
    }
  });
  await t('checkNachoCustomBlock: bad position refused', async () => {
    const r = await call(idx.checkNachoCustomBlock, { height: 100, pos: 'below' }, ctx('blk'));
    assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'invalid-argument');
  });

  // ---------- dailySpin ----------
  await t('dailySpin: closet slice and 2% drop are saved on the server; closet:false for old clients', async () => {
    realTime();
    const stats = { spins: 0, slice: 0, sliceItem: 0, sliceFull: 0, drop: 0, dropNew: 0, dropFull: 0, closetTrue: 0 };
    for (let i = 0; i < 400; i++) {
      const uid = 'spin' + i;
      await setUser(uid, { orangeTickets: 0 });
      const r = await call(idx.dailySpin, {}, ctx(uid));
      if (!r.ok) { if (i < 3) console.log('   spin error', JSON.stringify(r)); continue; }
      stats.spins++;
      const d = r.data;
      if (d.closet === true) stats.closetTrue++;
      const u = await getUser(uid);
      if (d.closetSliceHit) {
        stats.slice++;
        assert.strictEqual(u.spinClosetAwards, 1);
        if (d.closetSlice && d.closetSlice.kind === 'old') { stats.sliceItem++; assert.ok((u.spinClosetItems || []).includes(d.closetSlice.itemId), 'slice item saved'); }
        else if (d.closetSlice && d.closetSlice.kind === 'oldFull') stats.sliceFull++;
        assert.strictEqual(d.pts >= 25, true);
      }
      if (d.closetDrop) {
        stats.drop++;
        if (d.closetDrop.kind === 'new') { stats.dropNew++; assert.ok((u.nachoClosetOwned || []).includes(d.closetDrop.itemId), 'drop saved'); }
        else stats.dropFull++;
      }
      assert.strictEqual(d.closetServerPick, true);
    }
    console.log('   spin stats', JSON.stringify(stats));
    assert.ok(stats.spins > 350, 'spins ran');
    assert.ok(stats.slice > 0, 'saw closet slice');
    assert.ok(stats.drop > 0, 'saw 2% drop');
    assert.strictEqual(stats.closetTrue, 0);
  });
  realTime();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
