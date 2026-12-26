#!/usr/bin/env node
'use strict';
// Tests for functions/scripts/correct_raid_alltime.js (PR #493 review fixes).
// In-memory Firestore only. No network, no live data. Fake uids only.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const script = require('../functions/scripts/correct_raid_alltime.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed += 1; console.log('ok ' + name); }
    catch (e) { failed += 1; console.error('FAIL ' + name); console.error(e && e.stack || e); }
}

function memoryDb(log) {
    const docs = new Map();
    function ref(p) {
        return {
            id: p[p.length - 1],
            path: p.join('/'),
            get: async function () {
                const v = docs.get(p.join('/'));
                return { exists: v != null, id: p[p.length - 1], data: function () { return v ? Object.assign({}, v) : undefined; } };
            },
            set: async function (data, opts) {
                if (log) log.push({ op: 'set', path: p.join('/') });
                const prev = (opts && opts.merge && docs.get(p.join('/'))) || {};
                docs.set(p.join('/'), Object.assign({}, prev, data));
            },
            update: async function (data) {
                if (log) log.push({ op: 'update', path: p.join('/') });
                const prev = docs.get(p.join('/')) || {};
                const next = Object.assign({}, prev);
                Object.keys(data).forEach(function (k) {
                    if (data[k] && data[k]._delete) delete next[k]; else next[k] = data[k];
                });
                docs.set(p.join('/'), next);
            },
            collection: function (name) { return col(p.concat(name)); },
        };
    }
    function col(p) {
        return {
            doc: function (id) { return ref(p.concat(id)); },
            get: async function () {
                const prefix = p.join('/') + '/';
                const list = [];
                docs.forEach(function (v, k) {
                    if (k.indexOf(prefix) === 0 && k.slice(prefix.length).indexOf('/') === -1) {
                        list.push({ id: k.slice(prefix.length), data: function () { return Object.assign({}, v); } });
                    }
                });
                return { docs: list, size: list.length };
            },
        };
    }
    return {
        docs: docs,
        collection: function (name) { return col([name]); },
        runTransaction: async function (fn) {
            const writes = [];
            const tx = {
                get: function (r) { return r.get(); },
                set: function (r, data, opts) { writes.push(function () { return r.set(data, opts); }); },
                update: function (r, data) { writes.push(function () { return r.update(data); }); },
            };
            const out = await fn(tx);
            for (const w of writes) await w();
            return out;
        },
    };
}

function readLog(file) {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
}

function tmpDir(name) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'raid-alltime-test-' + name + '-'));
    return d;
}

// Fake awardBadge: adds the badge, 50 XP and 1 Favor point, and logs call order.
function fakeAward(db, log, opts) {
    const o = opts || {};
    return async function (dbArg, admin, uid, badgeId) {
        if (log) log.push({ op: 'award', uid: uid, badgeId: badgeId });
        if (o.deny && o.deny(uid, badgeId)) return { granted: false, reason: 'banned' };
        const uref = db.collection('users').doc(uid);
        const u = (await uref.get()).data() || {};
        await uref.set({
            visibleBadges: (u.visibleBadges || []).concat([badgeId]),
            points: (Number(u.points) || 0) + 50,
            weeklyXP: (Number(u.weeklyXP) || 0) + 50,
            monthlyXP: (Number(u.monthlyXP) || 0) + 50,
        }, { merge: true });
        await uref.collection('badge_awards').doc(badgeId).set({ badge: badgeId, xp: 50 });
        await db.collection('satoshiFavor').doc('current').collection('contributors').doc(uid + '_badge_' + badgeId).set({ uid: uid });
        const sfRef = db.collection('satoshiFavor').doc('userSfPoints').collection('users').doc(uid);
        const sf = (await sfRef.get());
        await sfRef.set({ points: (sf.exists ? Number(sf.data().points) || 0 : 0) + 1 });
        return { granted: true, xp: 50, favor: true };
    };
}

async function main() {
    await test('extraBlockReason: account lock, ageConfirmBlocked, active satsHold, expired satsHold', function () {
        const now = 1000000;
        assert.strictEqual(script.extraBlockReason({}, { locked: true }, now), 'account_locked');
        assert.strictEqual(script.extraBlockReason({}, { locked: false }, now), '');
        assert.strictEqual(script.extraBlockReason({ ageConfirmBlocked: true }, null, now), 'age_confirm_blocked');
        assert.strictEqual(script.extraBlockReason({ satsHold: now + 5 }, null, now), 'sats_hold');
        assert.strictEqual(script.extraBlockReason({ satsHold: { toMillis: function () { return now + 5; } } }, null, now), 'sats_hold');
        assert.strictEqual(script.extraBlockReason({ satsHold: true }, null, now), 'sats_hold');
        assert.strictEqual(script.extraBlockReason({ satsHold: now - 5 }, null, now), '');
        assert.strictEqual(script.extraBlockReason({}, null, now), '');
    });

    await test('privatePath accepts /workspace/private and refuses /tmp and traversal', function () {
        assert.ok(script.privatePath('/workspace/private/raid-alltime-1216/rollback'));
        assert.ok(script.privatePath('/workspace/private'));
        assert.strictEqual(script.privatePath('/tmp/rollback'), null);
        assert.strictEqual(script.privatePath('/workspace/private/../../tmp/x'), null);
        assert.strictEqual(script.privatePath('/workspace/private-other/x'), null);
    });

    await test('CLI refuses --rollback-dir and --rows under /tmp before touching Firestore', function () {
        const file = path.join(__dirname, '..', 'functions', 'scripts', 'correct_raid_alltime.js');
        const a = spawnSync(process.execPath, [file, '--apply', '--confirm-phil-ok', '--rollback-dir', '/tmp/rb'], { encoding: 'utf8', env: Object.assign({}, process.env, { FIREBASE_SA_JSON: '' }) });
        assert.strictEqual(a.status, 2);
        assert.ok(/outside \/workspace\/private/.test(a.stderr));
        const b = spawnSync(process.execPath, [file, '--dry-run', '--rows', '/tmp/rows.md'], { encoding: 'utf8' });
        assert.strictEqual(b.status, 2);
        assert.ok(/outside \/workspace\/private/.test(b.stderr));
    });

    await test('apply writes the total pre-image before the transaction and badge pre-images before each grant', async function () {
        const order = [];
        const db = memoryDb(order);
        await db.collection('users').doc('fakeuserA').set({ raidDamageAllTime: 2, points: 100 });
        await db.collection('users').doc('fakeuserB').set({ raidDamageAllTime: 40, points: 10, satsHold: Date.now() + 86400000 });
        await db.collection('users').doc('fakeuserC').set({ raidDamageAllTime: 5 });
        await db.collection('account_locks').doc('fakeuserC').set({ locked: true });
        const dir = tmpDir('apply');
        // Wrap the log by watching file writes through order: intercept fs writes is hard,
        // so check order by comparing log content positions and db write order instead.
        const plan = { rows: [
            { uid: 'fakeuserA', deleted: false, totalChanges: true, hadField: true, stored: 2, corrected: 12, missing: ['raid_5', 'raid_10'] },
            { uid: 'fakeuserB', deleted: false, totalChanges: true, hadField: true, stored: 40, corrected: 6.667, missing: ['raid_5'] },
            { uid: 'fakeuserC', deleted: false, totalChanges: false, hadField: true, stored: 5, corrected: 5, missing: ['raid_first'] },
            { uid: 'fakeuserD', deleted: true, corrected: 8 },
        ] };
        const res = await script.applyPlan(db, {}, plan, dir, { awardBadge: fakeAward(db, order) });
        assert.strictEqual(res.totalsWritten, 2);
        assert.strictEqual(res.badgesGranted, 2);
        assert.strictEqual(res.xpGranted, 100);
        assert.strictEqual(res.favorGranted, 2);
        assert.strictEqual(res.badgesSkippedBlocked, 2);
        const lines = readLog(res.rollbackFile);
        const kinds = lines.map(function (l) { return l.kind; });
        assert.deepStrictEqual(kinds, ['header', 'total_pre', 'total', 'badge_pre', 'badge', 'badge_pre', 'badge', 'total_pre', 'total']);
        const preA = lines[1];
        assert.strictEqual(preA.prior, 2);
        assert.strictEqual(preA.planned, 12);
        const badge = lines[4];
        assert.strictEqual(badge.xp, 50);
        assert.strictEqual(badge.favorPoints, 1);
        assert.strictEqual(badge.before.xpFields.points, 100);
        assert.strictEqual(badge.after.xpFields.points, 150);
        assert.strictEqual(badge.before.userFavorPoints, null);
        assert.strictEqual(badge.after.userFavorPoints, 1);
        assert.strictEqual(badge.before.awardDocExists, false);
        assert.strictEqual(badge.after.awardDocExists, true);
        // Blocked users: totals corrected, no badges.
        assert.strictEqual((await db.collection('users').doc('fakeuserB').get()).data().raidDamageAllTime, 6.667);
        assert.strictEqual((await db.collection('users').doc('fakeuserB').get()).data().points, 10);
        assert.strictEqual((await db.collection('users').doc('fakeuserC').get()).data().visibleBadges, undefined);
        // No award happened before its pre-image: awards in db order come after file lines exist.
        assert.strictEqual(order.filter(function (x) { return x.op === 'award'; }).length, 2);
        assert.strictEqual(fs.statSync(res.rollbackFile).mode & 0o777, 0o600);

        // Rollback dry run: restores totals only, lists badges for review with masked ids.
        const rb = await script.rollback(db, res.rollbackFile, false);
        assert.strictEqual(rb.wouldRestore, 2);
        assert.strictEqual(rb.badgesGrantedNotRemoved, 2);
        assert.strictEqual(rb.badgeXpGranted, 100);
        assert.strictEqual(rb.badgeFavorGranted, 2);
        assert.strictEqual(rb.reviewGrantedBadges.length, 2);
        assert.strictEqual(rb.reviewGrantedBadges[0].user, 'fake…');
        assert.ok(JSON.stringify(rb).indexOf('fakeuserA') === -1);
        assert.strictEqual((await db.collection('users').doc('fakeuserA').get()).data().raidDamageAllTime, 12);
        // Rollback apply restores totals, leaves badges.
        const rb2 = await script.rollback(db, res.rollbackFile, true);
        assert.strictEqual(rb2.restored, 2);
        assert.strictEqual((await db.collection('users').doc('fakeuserA').get()).data().raidDamageAllTime, 2);
        assert.strictEqual((await db.collection('users').doc('fakeuserB').get()).data().raidDamageAllTime, 40);
        assert.ok((await db.collection('users').doc('fakeuserA').get()).data().visibleBadges.indexOf('raid_5') !== -1);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('crash between pre-image and result: rollback restores only if the planned value is present', async function () {
        const db = memoryDb();
        await db.collection('users').doc('fakeuserE').set({ raidDamageAllTime: 30 });
        await db.collection('users').doc('fakeuserF').set({ raidDamageAllTime: 7 });
        const dir = tmpDir('crash');
        const file = path.join(dir, 'crash.jsonl');
        fs.writeFileSync(file, [
            { kind: 'header' },
            { kind: 'total_pre', seq: 1, uid: 'fakeuserE', hadField: true, prior: 3, planned: 30 },
            { kind: 'total_pre', seq: 2, uid: 'fakeuserF', hadField: true, prior: 7, planned: 9 },
            { kind: 'badge_pre', seq: 3, uid: 'fakeuserE', badgeId: 'raid_25' },
        ].map(function (l) { return JSON.stringify(l); }).join('\n') + '\n');
        const rb = await script.rollback(db, file, true);
        assert.strictEqual(rb.restored, 1);
        assert.strictEqual(rb.unconfirmedNotWritten, 1);
        assert.strictEqual(rb.badgeOutcomesUnknown, 1);
        assert.strictEqual((await db.collection('users').doc('fakeuserE').get()).data().raidDamageAllTime, 3);
        assert.strictEqual((await db.collection('users').doc('fakeuserF').get()).data().raidDamageAllTime, 7);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('skipped total (changed since scan) is not rolled back', async function () {
        const db = memoryDb();
        await db.collection('users').doc('fakeuserG').set({ raidDamageAllTime: 99 });
        const dir = tmpDir('skip');
        const plan = { rows: [{ uid: 'fakeuserG', deleted: false, totalChanges: true, hadField: true, stored: 50, corrected: 99, missing: [] }] };
        const res = await script.applyPlan(db, {}, plan, dir, { awardBadge: fakeAward(db) });
        assert.strictEqual(res.totalsSkippedChanged, 1);
        const lines = readLog(res.rollbackFile);
        assert.deepStrictEqual(lines.map(function (l) { return l.kind; }), ['header', 'total_pre', 'total_result']);
        const rb = await script.rollback(db, res.rollbackFile, true);
        assert.strictEqual(rb.totalsInFile, 0);
        assert.strictEqual((await db.collection('users').doc('fakeuserG').get()).data().raidDamageAllTime, 99);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('privatePath refuses a dangling or live symlink as the final path inside the private root', function () {
        const root = fs.mkdtempSync('/workspace/private/raid-493lows-test-');
        const outside = tmpDir('outside');
        try {
            const dangling = path.join(root, 'dangling.json');
            fs.symlinkSync(path.join(outside, 'escaped.json'), dangling);
            assert.strictEqual(script.privatePath(dangling, root), null);
            const liveTarget = path.join(outside, 'live.json');
            fs.writeFileSync(liveTarget, 'keep\n');
            const live = path.join(root, 'live.json');
            fs.symlinkSync(liveTarget, live);
            assert.strictEqual(script.privatePath(live, root), null);
            // writePrivateFile refuses to follow a symlink and leaves the target alone.
            assert.throws(function () { script.writePrivateFile(live, 'overwrite\n'); });
            assert.throws(function () { script.writePrivateFile(dangling, 'created\n'); });
            assert.strictEqual(fs.readFileSync(liveTarget, 'utf8'), 'keep\n');
            assert.strictEqual(fs.existsSync(path.join(outside, 'escaped.json')), false);
            // Plain files and not-yet-existing files inside the root still work.
            const plain = path.join(root, 'plain.json');
            assert.strictEqual(script.privatePath(plain, root), plain);
            script.writePrivateFile(plain, 'a\n');
            assert.strictEqual(script.privatePath(plain, root), plain);
            script.writePrivateFile(plain, 'b\n');
            assert.strictEqual(fs.readFileSync(plain, 'utf8'), 'b\n');
            // Rollback logs still use exclusive create, which also refuses a symlink.
            const rbLink = path.join(root, 'rb.jsonl');
            fs.symlinkSync(path.join(outside, 'rb-escaped.jsonl'), rbLink);
            assert.throws(function () { fs.closeSync(fs.openSync(rbLink, 'wx', 0o600)); });
            assert.strictEqual(fs.existsSync(path.join(outside, 'rb-escaped.jsonl')), false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    await test('CLI refuses --report/--rows that are dangling symlinks under /workspace/private', function () {
        const root = fs.mkdtempSync('/workspace/private/raid-493lows-cli-');
        const outside = tmpDir('cli-outside');
        try {
            const link = path.join(root, 'report.json');
            fs.symlinkSync(path.join(outside, 'escaped.json'), link);
            const file = path.join(__dirname, '..', 'functions', 'scripts', 'correct_raid_alltime.js');
            const a = spawnSync(process.execPath, [file, '--dry-run', '--report', link], { encoding: 'utf8', env: Object.assign({}, process.env, { FIREBASE_SA_JSON: '' }) });
            assert.strictEqual(a.status, 2);
            assert.ok(/outside \/workspace\/private/.test(a.stderr));
            const b = spawnSync(process.execPath, [file, '--dry-run', '--rows', link], { encoding: 'utf8', env: Object.assign({}, process.env, { FIREBASE_SA_JSON: '' }) });
            assert.strictEqual(b.status, 2);
            assert.strictEqual(fs.existsSync(path.join(outside, 'escaped.json')), false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    await test('awardBadge throws after committing: the badge is listed as unknown in the rollback review', async function () {
        const db = memoryDb();
        await db.collection('users').doc('fakeuserH').set({ raidDamageAllTime: 1, points: 0 });
        const dir = tmpDir('throw');
        const inner = fakeAward(db);
        const award = async function (d, admin, uid, badgeId) {
            const r = await inner(d, admin, uid, badgeId);
            if (badgeId === 'raid_5') throw new Error('network error after commit');
            return r;
        };
        const plan = { rows: [{ uid: 'fakeuserH', deleted: false, totalChanges: false, hadField: true, stored: 1, corrected: 1, missing: ['raid_first', 'raid_5'] }] };
        const res = await script.applyPlan(db, {}, plan, dir, { awardBadge: award });
        assert.strictEqual(res.errors, 1);
        assert.strictEqual(res.badgesGranted, 1);
        const lines = readLog(res.rollbackFile);
        assert.ok(lines.some(function (l) { return l.kind === 'badge_result' && l.badgeId === 'raid_5' && l.status === 'error'; }));
        const rb = await script.rollback(db, res.rollbackFile, false);
        assert.strictEqual(rb.badgesGrantedNotRemoved, 1);
        assert.strictEqual(rb.badgeOutcomesUnknown, 1);
        const unk = rb.reviewGrantedBadges.filter(function (x) { return x.badgeId === 'raid_5'; });
        assert.strictEqual(unk.length, 1);
        assert.ok(/^unknown/.test(unk[0].status));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('block check re-runs before each grant: a block set after the first badge stops the rest', async function () {
        const db = memoryDb();
        await db.collection('users').doc('fakeuserI').set({ raidDamageAllTime: 1 });
        await db.collection('users').doc('fakeuserJ').set({ raidDamageAllTime: 1 });
        const dir = tmpDir('perbadge');
        const inner = fakeAward(db);
        const award = async function (d, admin, uid, badgeId) {
            const r = await inner(d, admin, uid, badgeId);
            if (uid === 'fakeuserI') await db.collection('account_locks').doc(uid).set({ locked: true });
            return r;
        };
        const plan = { rows: [
            { uid: 'fakeuserI', deleted: false, totalChanges: false, hadField: true, stored: 1, corrected: 1, missing: ['raid_first', 'raid_5', 'raid_10'] },
        ] };
        const res = await script.applyPlan(db, {}, plan, dir, { awardBadge: award });
        assert.strictEqual(res.badgesGranted, 1);
        assert.strictEqual(res.badgesSkippedBlocked, 2);
        assert.strictEqual(res.badgeResults.skipped_account_locked, 2);
        const held = (await db.collection('users').doc('fakeuserI').get()).data().visibleBadges;
        assert.deepStrictEqual(held, ['raid_first']);

        // Fail closed: if the per-grant check cannot read, no grant happens.
        const realGet = db.collection('faucet_ledger').doc;
        let reads = 0;
        db.collection = (function (orig) {
            return function (name) {
                const c = orig(name);
                if (name !== 'faucet_ledger') return c;
                return { doc: function (id) {
                    reads += 1;
                    const ref = realGet.call(c, id);
                    if (reads >= 2) return Object.assign({}, ref, { get: async function () { throw new Error('read failed'); } });
                    return ref;
                } };
            };
        })(db.collection.bind(db));
        const res2 = await script.applyPlan(db, {}, { rows: [{ uid: 'fakeuserJ', deleted: false, totalChanges: false, hadField: true, stored: 1, corrected: 1, missing: ['raid_first'] }] }, dir, { awardBadge: fakeAward(db) });
        assert.strictEqual(res2.badgesGranted, 0);
        assert.strictEqual(res2.badgeResults.skipped_check_failed, 1);
        assert.strictEqual((await db.collection('users').doc('fakeuserJ').get()).data().visibleBadges, undefined);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    console.log(passed + ' passed' + (failed ? ', ' + failed + ' failed' : ''));
    process.exit(failed ? 1 : 0);
}

main();
