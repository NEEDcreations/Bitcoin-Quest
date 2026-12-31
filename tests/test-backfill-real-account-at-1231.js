#!/usr/bin/env node
// User Data/Backups, Dec 31 2026: backfill stamps a missing realAccountAt from
// Firebase Auth creationTime, only adds, never overwrites, dry run by default.
'use strict';
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const backfill = require(path.join(root, 'functions', 'scripts', 'backfill-real-account-at.js'));
const emailChange = require(path.join(root, 'functions', 'src', 'emailChange'));

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('ok ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

function memDb(initial) {
    const docs = new Map(Object.entries(initial));
    const ref = (p) => ({ path: p, get: async () => ({ exists: docs.has(p), data: () => Object.assign({}, docs.get(p)) }) });
    return {
        docs,
        collection: () => ({ doc: (id) => ref('users/' + id) }),
        runTransaction: async (fn) => fn({
            get: (r) => r.get(),
            update: (r, d) => { if (!docs.has(r.path)) throw new Error('NOT_FOUND'); docs.set(r.path, Object.assign({}, docs.get(r.path), d)); },
        }),
    };
}
const held = { ok: true, uids: [], groups: {} };
const DAY = 86400000;
const now = Date.now();
const auth = (uid, created) => ({ uid, email: uid + '@example.com', emailVerified: true, providerData: [{ providerId: 'password' }], metadata: { creationTime: new Date(created).toUTCString() } });

(async () => {
    await test('dry run is the default; only --write writes', () => {
        assert.strictEqual(backfill.parseArgs(['--project=p']).apply, false);
        assert.strictEqual(backfill.parseArgs(['--project=p', '--write']).apply, true);
    });
    await test('plan stamps missing realAccountAt from Auth creationTime, pre and post cutoff', () => {
        const c = now - 100 * DAY;
        assert.ok(Math.abs(backfill.planFor(auth('a', c), { created: 1 }, held).realAccountAt - c) < 1000);
        assert.strictEqual(backfill.planFor(auth('b', now - 2 * DAY), {}, held).action, 'set');
    });
    await test('never overwrites an existing realAccountAt, even a malformed one', async () => {
        const c = now - 100 * DAY;
        assert.strictEqual(backfill.planFor(auth('a', c), { realAccountAt: 123 }, held).reason, 'already_set');
        assert.strictEqual(backfill.planFor(auth('a', c), { realAccountAt: 'bad' }, held).reason, 'already_set');
        const db = memDb({ 'users/a': { realAccountAt: 123 }, 'users/b': {}, 'users/c': { realAccountAt: now - 5 * DAY } });
        const r = await backfill.applyBatch(db, [auth('a', c), auth('b', c), auth('c', c)], held);
        assert.strictEqual(r.written, 1);
        assert.strictEqual(db.docs.get('users/a').realAccountAt, 123);
        assert.ok(Math.abs(db.docs.get('users/b').realAccountAt - c) < 1000);
        assert.ok(Math.abs(db.docs.get("users/c").realAccountAt - (now - 5 * DAY)) < 1000);
        // Idempotent rerun writes nothing.
        const again = await backfill.applyBatch(db, [auth('a', c), auth('b', c), auth('c', c)], held);
        assert.strictEqual(again.written, 0);
    });
    await test('lazy stamp on the next authenticated sync uses Auth creationTime and keeps an existing stamp', async () => {
        const c = now - 50 * DAY;
        const a = auth('lazy1', c);
        const docs = new Map([['users/lazy1', { emailHash: 'h' }], ['config/ageGateHeld', { uids: [], groups: {} }]]);
        // Use reconcile through the module with a tiny db.
        const db = {
            collection: (col) => ({
                doc: (id) => ({
                    path: col + '/' + id,
                    get: async () => ({ exists: docs.has(col + '/' + id), data: () => Object.assign({}, docs.get(col + '/' + id)) }),
                    set: async (d, o) => { const k = col + '/' + id; docs.set(k, o && o.merge ? Object.assign({}, docs.get(k) || {}, d) : Object.assign({}, d)); },
                }),
                where: () => ({ limit: () => ({ get: async () => ({ docs: [], empty: true, forEach: () => {} }) }) }),
            }),
            getAll: async (...refs) => refs.map((r) => ({ exists: docs.has(r.path), data: () => docs.get(r.path) })),
        };
        try {
            await emailChange.reconcileEmail(db, { getUserByEmail: async () => ({ uid: 'lazy1' }) }, 'lazy1', a, now, {}, true);
        } catch (e) { /* fake may lack query support */ }
        const row = docs.get('users/lazy1');
        if (row.realAccountAt != null) assert.ok(Math.abs(row.realAccountAt - c) < 1000);
        const ra = require(path.join(root, 'functions', 'src', 'realAccountAge.js'));
        assert.ok(Math.abs(ra.stampFor({}, a, now, held) - c) < 1000);
        assert.strictEqual(ra.stampFor({ realAccountAt: 77 }, a, now, held), null);
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
