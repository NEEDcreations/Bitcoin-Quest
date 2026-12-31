#!/usr/bin/env node
// deleteAccount keeps withdrawal, payout, reward and audit history forever:
// copied to retained_payout_history with the uid replaced by a one-way hash
// and personal fields masked. User Data/Backups, Dec 31 2026.
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const del = require(path.join(root, 'functions', 'src', 'deleteAccount'));

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('ok ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

function fakeDb(initial) {
    const docs = new Map(Object.entries(initial).map(([k, v]) => [k, Object.assign({}, v)]));
    function docRef(p) {
        return {
            path: p, id: p.split('/').pop(),
            collection: (n) => col(p + '/' + n),
            get: async () => ({ exists: docs.has(p), id: p.split('/').pop(), ref: docRef(p), data: () => docs.has(p) ? Object.assign({}, docs.get(p)) : undefined }),
            set: async (d) => { docs.set(p, Object.assign({}, d)); },
            delete: async () => { docs.delete(p); },
            listCollections: async () => {
                const names = new Set();
                for (const k of docs.keys()) if (k.startsWith(p + '/')) { const r = k.slice(p.length + 1); if (r.includes('/')) names.add(r.split('/')[0]); }
                return Array.from(names).map((n) => col(p + '/' + n));
            },
        };
    }
    function col(p) {
        return {
            path: p, id: p.split('/').pop(),
            doc: (id) => docRef(p + '/' + id),
            get: async () => {
                const out = [];
                for (const [k, v] of docs) if (k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')) out.push({ id: k.split('/').pop(), ref: docRef(k), data: () => Object.assign({}, v) });
                out.sort((a, b) => a.id < b.id ? -1 : 1);
                return { docs: out, empty: !out.length, size: out.length };
            },
            orderBy() { return this; }, limit() { return this; }, startAfter() { return this; }, where() { return this; },
        };
    }
    return { docs, collection: col, doc: docRef };
}

(async () => {
    process.env.DELETION_HMAC_SECRET = 'unit-deletion-secret-0123456789';
    const uid = 'aliceUID123';
    await test('history is archived with hashed uid and masked personal fields', async () => {
        const db = fakeDb({
            ['users/' + uid + '/sats_withdrawals/w1']: { amount: 100, status: 'paid', invoice: 'lnbc1xyz', lightningAddress: 'alice@walletofsatoshi.com', uid: uid, note: 'paid to ' + uid },
            ['users/' + uid + '/xp_ledger/x1']: { amount: 50, source: 'quest', email: 'alice@example.com' },
            ['users/' + uid + '/badge_awards/b1']: { badge: 'first', username: 'Alice' },
            ['users/' + uid + '/cert_bonuses/c1']: { sats: 10 },
            ['users/' + uid + '/shop_purchases/s1']: { item: 'hat', nested: { uid: uid, ip: '1.2.3.4' } },
            ['users/' + uid + '/lifetime_awards/l1']: { award: 'og' },
        });
        const r = await del.archivePayoutHistory(db, uid, '__name__');
        assert.strictEqual(r.copied, 6);
        assert.ok(!r.uidHash.includes(uid));
        assert.strictEqual(r.uidHash, del.historyUidHash(uid));
        const rows = Array.from(db.docs.entries()).filter(([k]) => k.startsWith('retained_payout_history/'));
        assert.strictEqual(rows.length, 6);
        const text = JSON.stringify(rows);
        assert.ok(!text.includes(uid), 'uid leaked: ' + text);
        assert.ok(!text.includes('alice@'), 'email leaked');
        assert.ok(!text.includes('lnbc1xyz'), 'invoice leaked');
        assert.ok(!text.includes('walletofsatoshi'), 'address leaked');
        assert.ok(!text.includes('1.2.3.4'), 'ip leaked');
        const w = rows.find(([k]) => k.includes('_sats_withdrawals_w1'))[1];
        assert.strictEqual(w.amount, 100);
        assert.strictEqual(w.status, 'paid');
        assert.strictEqual(w.uid, r.uidHash);
        assert.strictEqual(w.retainedForever, true);
        // Idempotent: a retry overwrites the same ids.
        await del.archivePayoutHistory(db, uid, '__name__');
        assert.strictEqual(Array.from(db.docs.keys()).filter((k) => k.startsWith('retained_payout_history/')).length, 6);
    });
    await test('different accounts get different hashes and the hash is stable', async () => {
        assert.notStrictEqual(del.historyUidHash('a1'), del.historyUidHash('b1'));
        assert.strictEqual(del.historyUidHash('a1'), del.historyUidHash('a1'));
    });
    await test('retained_payout_history is protected from deletion and purge archives before removing the tree', async () => {
        const fs = require('fs');
        assert.ok(del.RETAINED_COLLECTIONS.indexOf('retained_payout_history') !== -1);
        const src = fs.readFileSync(path.join(root, 'functions', 'src', 'deleteAccount.js'), 'utf8');
        const a = src.indexOf('await archivePayoutHistory(db, uid, documentIdField);');
        const b = src.indexOf("await deleteUserTree(batcher, db.collection('users').doc(uid), documentIdField);");
        assert.ok(a > 0 && b > a);
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
