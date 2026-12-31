#!/usr/bin/env node
// Channel 22 drip time (Red Team #507 MEDIUM, Dec 23, 2026): tctvDripCheckin
// runs the full ch22 gate with the entitlement read in the same transaction,
// so ch22 drip time needs Premium, trial and referral weeks included (or admin), refuses Kids and ineligible
// seats, and stays closed before Jan 3 for non-admins.
// Runs the real tctvDripCheckin against the Firestore + Auth emulators.
// The Originals list is empty in the repo, so this test adds one test-only
// Original in memory (nothing is written to the repo).
//
// Drip time only counts Bitcoin Quest Originals (originalOk needs
// originals.isOriginal), and an Original id points at channel 22
// (ch22Gate.isCh22VideoId), so every drip-eligible check-in goes through the
// ch22 gate, whatever station the presence or request names. The "another
// channel" case therefore pairs a free account (earns nothing) with a paid
// account on the same other station (earns).
//
// Test setup: accounts are imported into the Auth emulator with a creation
// date 30 days ago, so the real 3-day account-age check passes unchanged.
// Each case uses its own account, so cases never share a watch doc.
// The first check-in of a session credits (no 55 s gap needed), so there are
// no waits.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    cfg.emulators = cfg.emulators || {};
    const port = Number(process.env.DRIP_EMU_PORT) || 8094; // never 8085
    cfg.emulators.firestore = Object.assign({}, cfg.emulators.firestore, { port: port });
    cfg.emulators.auth = Object.assign({}, cfg.emulators.auth, { port: port + 1001 });
    cfg.firestore = Object.assign({}, cfg.firestore, { rules: path.join(root, 'firestore.rules') });
    const cfgPath = path.join('/tmp', 'firebase-ch22-drip-' + port + '.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const child = spawnSync('npx', ['--yes', 'firebase-tools', 'emulators:exec', '--config', cfgPath, '--only', 'firestore,auth',
        '--project', 'demo-ch22-drip', 'node tests/test-tctv-ch22-drip-entitlement-emulator.js'], {
        cwd: root, stdio: 'inherit', env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

const PHASE = process.env.CH22_PHASE === 'before' ? 'before' : 'after';
// After-launch phase: GCLOUD_PROJECT=bitcoin-quest-staging opens ch22 early
// (today is before Jan 3, 2027). Before-launch phase: live-like demo project.
process.env.GCLOUD_PROJECT = PHASE === 'after' ? 'bitcoin-quest-staging' : 'demo-ch22-drip';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: process.env.GCLOUD_PROJECT, storageBucket: process.env.GCLOUD_PROJECT + '.appspot.com' });
require('./totp-emulator-auth');
const originals = require('../functions/src/tctvOriginals');
const ORIG_ID = 'bqorig00000000000000000000000001';
originals.isOriginal = function (id) { return id === ORIG_ID; };
originals.taskEnabled = function () { return true; };
const admin = require('../functions/node_modules/firebase-admin');
const fns = require('../functions/index.js');
const db = admin.firestore();

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const DAY = 86400000;
const OLD = new Date(Date.now() - 30 * DAY).toUTCString();
const CH22 = 'bq-originals';
const OTHER = 'pleb-underground';

function ctx(uid, adminClaim) {
    return { auth: { uid: uid, token: Object.assign(adminClaim ? { admin: true } : {}, { firebase: { sign_in_provider: 'password' } }) }, app: { appId: 'test' } };
}

// kind -> { user, ent, admin }
function kindSpec(kind, now) {
    switch (kind) {
    case 'paid': return { user: {}, ent: { subscriptionUntilMs: now + 20 * DAY } };
    case 'admin': return { user: {}, ent: null, admin: true };
    case 'free': return { user: {}, ent: null };
    case 'expired': return { user: {}, ent: { subscriptionUntilMs: now - DAY } };
    case 'revoked': return { user: {}, ent: { founders: true, revoked: true } };
    case 'kid': return { user: { kids: true }, ent: { founders: true } };
    case 'seat': return { user: { familySeat: true }, ent: { founders: true } };
    default: throw new Error('unknown kind ' + kind);
    }
}

let seq = 0;
const accounts = {}; // uid -> spec
// Creates a fresh account of this kind, 30 days old, and returns its uid.
async function account(kind) {
    const uid = PHASE + '_' + kind + '_' + (++seq);
    const spec = kindSpec(kind, Date.now());
    accounts[uid] = spec;
    const imp = await admin.auth().importUsers([{ uid: uid, email: uid + '@example.test', metadata: { creationTime: OLD } }]);
    assert.strictEqual(imp.successCount, 1, 'import ' + uid);
    const rec = await admin.auth().getUser(uid);
    assert.ok(Date.now() - new Date(rec.metadata.creationTime).getTime() > 4 * DAY, 'account ' + uid + ' is old enough');
    await db.collection('users').doc(uid).set(Object.assign({ username: uid }, spec.user));
    if (spec.ent) await db.collection('premium_entitlements').doc(uid).set(spec.ent);
    return uid;
}

async function setup() {
    await db.collection('tctv_drip_pot').doc('current').set({ potId: 'pot1', status: 'filling' });
    await db.collection('tctv_drip_config').doc('settings').set({ enabled: true });
}

// One check-in on a fresh account. Returns { res, seconds, ageOk }.
async function checkin(uid, station) {
    await db.collection('tctv_presence').doc(uid).set({ station: station, ts: admin.firestore.Timestamp.now() });
    const body = { deviceId: 'dev-' + uid.replace(/[^A-Za-z0-9_-]/g, '') + '-0000000001', videoId: ORIG_ID, playing: true, visible: true, station: station, playbackRate: 1 };
    const res = await fns.tctvDripCheckin.run(body, ctx(uid, accounts[uid].admin));
    const w = (await db.collection('tctv_drip_watch').doc('pot1_' + uid).get()).data() || {};
    return { res: res, seconds: Number(w.seconds) || 0, ageOk: w.ageOk, credited: Number(res && res.credited) || 0 };
}

async function earns(kind, station) {
    const r = await checkin(await account(kind), station);
    assert.strictEqual(r.ageOk, true, kind + ' passed the age check: ' + JSON.stringify(r));
    assert.ok(r.credited > 0 && r.seconds > 0, kind + ' on ' + station + ' should earn, got ' + JSON.stringify(r));
    return r;
}
async function earnsNothing(kind, station) {
    const r = await checkin(await account(kind), station);
    assert.strictEqual(r.res && r.res.ok, true, kind + ' check-in answered ok: ' + JSON.stringify(r));
    // A gate-blocked check-in writes no watch doc, so ageOk is not stored;
    // account() already checked this account's Auth creation date is 30 days old.
    assert.strictEqual(r.ageOk, undefined, kind + ' blocked before any watch doc write: ' + JSON.stringify(r));
    assert.strictEqual(r.res.reason, 'no-presence', kind + ' blocked by the ch22 gate: ' + JSON.stringify(r));
    assert.strictEqual(r.credited, 0, kind + ' on ' + station + ' credited: ' + JSON.stringify(r));
    assert.strictEqual(r.seconds, 0, kind + ' on ' + station + ' seconds: ' + JSON.stringify(r));
    return r;
}

test('setup', setup);

if (PHASE === 'after') {
    test('after Jan 3: Premium on channel 22 earns drip time', () => earns('paid', CH22));
    test('after Jan 3: an admin without Premium earns drip time on channel 22', () => earns('admin', CH22));
    test('after Jan 3: a free account on channel 22 earns no drip time (paid earns)', async () => {
        await earns('paid', CH22);
        await earnsNothing('free', CH22);
    });
    test('after Jan 3: expired Premium earns no drip time on channel 22 (paid earns)', async () => {
        await earns('paid', CH22);
        await earnsNothing('expired', CH22);
    });
    test('after Jan 3: revoked Premium earns no drip time on channel 22 (paid earns)', async () => {
        await earns('paid', CH22);
        await earnsNothing('revoked', CH22);
    });
    test('after Jan 3: a Kids account with Premium earns no drip time on channel 22 (paid earns)', async () => {
        await earns('paid', CH22);
        await earnsNothing('kid', CH22);
    });
    test('after Jan 3: an ineligible seat with Premium earns no drip time on channel 22 (paid earns)', async () => {
        await earns('paid', CH22);
        await earnsNothing('seat', CH22);
    });
    test('another channel: a paid account earns drip time there', () => earns('paid', OTHER));
    test('another channel: a free account earns no drip time with an Original (paid earns on the same station)', async () => {
        await earns('paid', OTHER);
        const r = await earnsNothing('free', OTHER);
        assert.strictEqual(r.res.reason, 'no-presence', 'blocked by the ch22 gate: ' + JSON.stringify(r));
    });
} else {
    test('before Jan 3: an admin earns drip time on channel 22', () => earns('admin', CH22));
    test('before Jan 3: Premium earns no drip time on channel 22 (launch gate kept; admin earns)', async () => {
        await earns('admin', CH22);
        await earnsNothing('paid', CH22);
    });
    test('before Jan 3: a free account earns no drip time on channel 22 (admin earns)', async () => {
        await earns('admin', CH22);
        await earnsNothing('free', CH22);
    });
    test('before Jan 3: another channel, admin still earns drip time', () => earns('admin', OTHER));
}

// Red Team #507 (Dec 23): if reading the Premium record fails, the drip
// check-in must fail closed and credit nobody, Premium included.
let failEntRead = false;
const realRunTransaction = db.runTransaction.bind(db);
db.runTransaction = function (fn, opts) {
    return realRunTransaction(function (tx) {
        const realGet = tx.get.bind(tx);
        tx.get = function (ref) {
            if (failEntRead && ref && typeof ref.path === 'string' && ref.path.indexOf('premium_entitlements/') === 0) {
                return Promise.reject(new Error('forced premium_entitlements read failure'));
            }
            return realGet(ref);
        };
        return fn(tx);
    }, opts);
}
async function readFails(kind, station) {
    const uid = await account(kind);
    failEntRead = true;
    let r = null, err = null;
    try { r = await checkin(uid, station); } catch (e) { err = e; }
    finally { failEntRead = false; }
    const w = (await db.collection('tctv_drip_watch').doc('pot1_' + uid).get()).data() || {};
    assert.ok(err || (r && r.res && !(Number(r.res.credited) > 0)), kind + ' read failure credited: ' + JSON.stringify(r));
    assert.strictEqual(Number(w.seconds) || 0, 0, kind + ' read failure wrote seconds: ' + JSON.stringify(w));
    assert.ok(!(r && r.credited > 0), kind + ' read failure credited');
}
if (PHASE === 'after') {
    test('after Jan 3: Premium record read fails: a Premium account on channel 22 is credited nothing', () => readFails('paid', CH22));
    test('after Jan 3: Premium record read fails: an admin on channel 22 is credited nothing', () => readFails('admin', CH22));
    test('after Jan 3: Premium record read works again afterwards: Premium still earns', () => earns('paid', CH22));
} else {
    test('before Jan 3: Premium record read fails: an admin on channel 22 is credited nothing', () => readFails('admin', CH22));
}
test('source: the drip check reads the entitlement inside the transaction and uses the full gate', function () {
    const src = fs.readFileSync(path.join(root, 'functions/tctv-drip.js'), 'utf8');
    const txAt = src.indexOf('return db.runTransaction(async (tx) => {');
    const entAt = src.indexOf("tx.get(db.collection('premium_entitlements').doc(uid))");
    const writeAt = src.indexOf('tx.set(wRef');
    assert.ok(txAt > 0 && entAt > txAt && entAt < writeAt, 'entitlement read inside the transaction before writes');
    assert.ok(src.indexOf('ch22Gate.ch22CreditCheck({') > 0);
});

(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); passed++; console.log('ok ' + name); }
        catch (e) { failed++; console.log('FAIL ' + name + ': ' + (e && e.message)); }
    }
    console.log('\n[' + PHASE + ' launch] ' + passed + ' passed, ' + failed + ' failed');
    if (PHASE === 'after') {
        const c = spawnSync(process.execPath, [__filename], { stdio: 'inherit', env: Object.assign({}, process.env, { CH22_PHASE: 'before' }) });
        if (c.status !== 0) failed++;
    }
    process.exit(failed ? 1 : 0);
})();
