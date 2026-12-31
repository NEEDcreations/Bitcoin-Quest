#!/usr/bin/env node
// Lightning login key format: lnAuthCallback must refuse a key, k1 or sig that
// is not a plain hex string of the expected shape, before any database read,
// account lookup or write. Accepted keys keep their format and case, so every
// existing Lightning account maps to exactly the same uid as before.
// Plain node, no emulator, no network. Firebase modules are replaced in-memory.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const Module = require('module');

const root = path.join(__dirname, '..');
const L = require(path.join(root, 'functions/src/lnAuthKey'));

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

function uidFor(key) {
    return ('ln:' + key).length <= 128 ? 'ln:' + key : 'ln:' + crypto.createHash('sha256').update(key).digest('hex');
}

// ---- unit checks on the helper ----
const VALID = '02' + 'ab'.repeat(32);
const VALID3 = '03' + 'cd'.repeat(32);
const UNCOMP = '04' + 'ef'.repeat(64);
const MARK = 'MARKER<>"\'';

test('valid compressed keys pass unchanged (lower, upper, mixed case)', function () {
    [VALID, VALID3, VALID.toUpperCase(), VALID3.toUpperCase(), '02' + 'aB'.repeat(32)].forEach(function (k) {
        assert.strictEqual(L.checkLnAuthKey(k), k);
    });
});
test('uncompressed 04 keys pass unchanged (existing accounts keep working)', function () {
    [UNCOMP, UNCOMP.toUpperCase()].forEach(function (k) { assert.strictEqual(L.checkLnAuthKey(k), k); });
});
test('each accepted format maps to exactly the same uid as the live rule', function () {
    [VALID, VALID3, VALID.toUpperCase(), UNCOMP, UNCOMP.toUpperCase()].forEach(function (k) {
        const u = uidFor(L.checkLnAuthKey(k));
        assert.strictEqual(u, uidFor(k));
        assert.ok(L.isLnUid(u), 'uid shape accepted');
    });
    assert.strictEqual(uidFor(VALID).length, 69);
    assert.strictEqual(uidFor(UNCOMP).length, 67);
});
test('extra text after a real key is refused', function () {
    [VALID, UNCOMP].forEach(function (k) {
        [MARK, '"', "'", '<', ' ', '\n', 'a', '%22', '/'].forEach(function (t) {
            assert.strictEqual(L.checkLnAuthKey(k + t), null, JSON.stringify(t));
        });
    });
});
test('arrays, objects, numbers, empty, wrong prefix, wrong length, mixed chars refused', function () {
    [undefined, null, '', [VALID], [VALID, VALID], { 0: VALID, length: 66 }, { toString: function () { return VALID; } }, 5,
     VALID.slice(0, 65), VALID + '00', '01' + 'ab'.repeat(32), '05' + 'ab'.repeat(64), '04' + 'ab'.repeat(32),
     '02' + 'zz'.repeat(32), '02' + 'ab'.repeat(31) + 'ag', ' ' + VALID, '0x' + 'ab'.repeat(32), UNCOMP.slice(0, 129)
    ].forEach(function (k) { assert.strictEqual(L.checkLnAuthKey(k), null, JSON.stringify(k)); });
});
test('k1 and sig must be plain hex strings of the expected shape', function () {
    const k1 = crypto.randomBytes(32).toString('hex');
    assert.ok(L.isLnAuthK1(k1));
    assert.ok(L.isLnAuthK1(k1.toUpperCase()));
    [undefined, '', [k1], { k1: k1 }, k1 + 'a', k1.slice(0, 63), k1.slice(0, 62) + 'zz', k1 + MARK, 'x'.repeat(64), '../' + k1.slice(3)].forEach(function (v) {
        assert.ok(!L.isLnAuthK1(v), JSON.stringify(v));
    });
    const der = '3044' + '0220' + 'ab'.repeat(32) + '0220' + 'cd'.repeat(32);
    assert.ok(L.isLnAuthSig(der));
    assert.ok(L.isLnAuthSig(der.toUpperCase()));
    [undefined, '', [der], { s: der }, der + 'a', der + MARK, 'zz' + der, '30', 'ab'.repeat(80)].forEach(function (v) {
        assert.ok(!L.isLnAuthSig(v), JSON.stringify(v));
    });
});

// ---- handler checks: load functions/index.js with in-memory Firebase stubs ----
const calls = [];
const store = {}; // "col/id" -> data
function snap(col, id) {
    const k = col + '/' + id;
    const has = Object.prototype.hasOwnProperty.call(store, k);
    return { exists: has, id: id, data: function () { return has ? store[k] : undefined; } };
}
function docRef(col, id) {
    return {
        id: id,
        get: async function () { calls.push(['read', col]); return snap(col, id); },
        set: async function (d) { calls.push(['write', col]); store[col + '/' + id] = Object.assign({}, store[col + '/' + id], d); },
        update: async function (d) { calls.push(['write', col]); store[col + '/' + id] = Object.assign({}, store[col + '/' + id], d); },
        delete: async function () { calls.push(['write', col]); delete store[col + '/' + id]; },
    };
}
const fakeDb = {
    collection: function (col) { return { doc: function (id) { if (typeof id !== 'string' || !id) throw new Error('bad doc id'); return docRef(col, id); } }; },
    settings: function () {},
    // Rate limit (Red Team #3) runs in a transaction.
    runTransaction: async function (fn) {
        return fn({
            get: async function (ref) { return ref.get(); },
            set: function (ref, data) { ref.set(data); },
        });
    },
};
const users = {};
const fakeAuth = {
    getUser: async function (uid) { calls.push(['auth-read']); if (!users[uid]) { const e = new Error('no user'); e.code = 'auth/user-not-found'; throw e; } return users[uid]; },
    createUser: async function (u) { calls.push(['auth-write']); users[u.uid] = u; return u; },
    createCustomToken: async function (uid) { calls.push(['token']); return 'tok-' + uid.length; },
};
const FV = { serverTimestamp: function () { return 'TS'; }, increment: function (n) { return n; }, arrayUnion: function () { return []; }, delete: function () { return null; } };
const adminStub = {
    initializeApp: function () {},
    firestore: Object.assign(function () { return fakeDb; }, { FieldValue: FV, Timestamp: { now: function () { return { toDate: function () { return new Date(); } }; }, fromDate: function (d) { return d; } }, FieldPath: { documentId: function () { return "__name__"; } } }),
    auth: function () { return fakeAuth; },
    messaging: function () { return {}; },
    storage: function () { return { bucket: function () { return {}; } }; },
    credential: {},
};
const mkCall = function (a, b) { const h = typeof a === 'function' ? a : b; const w = async function () { return h.apply(this, arguments); }; w.__endpoint = { callableTrigger: {} }; return w; };
const onReq = function (a, b) { const h = typeof a === 'function' ? a : b; h.__isReq = true; return h; };
const passthrough = function () { const f = function () { return passthrough(); }; return new Proxy(f, { get: function (t, k) { if (k === 'onRequest') return onReq; if (k === 'onCall') return mkCall; if (k === 'https') return { onRequest: onReq, onCall: mkCall }; return passthrough(); }, apply: function () { return passthrough(); } }); };
const ffStub = passthrough();

const fnDir = path.join(root, 'functions');
// Load only lnAuthCallback and parseDERSignature from functions/index.js into a
// sandbox with in-memory Firebase, so the whole functions bundle need not load.
const vm = require('vm');
let fns = null, loadErr = null;
try {
    const src = fs.readFileSync(path.join(fnDir, 'index.js'), 'utf8');
    const a = src.indexOf('exports.lnAuthCallback =');
    const b = src.indexOf('exports.lnAuthVerify =');
    const c = src.indexOf('function parseDERSignature');
    const d = src.indexOf('\n}\n', c) + 3;
    if (a < 0 || b < a || c < 0) throw new Error('could not locate lnAuthCallback');
    const joinDate = require(path.join(fnDir, 'src/joinDate.js'));
    const sandbox = {
        exports: {}, admin: adminStub, db: fakeDb, joinDate: joinDate, faucetGuard: require(path.join(fnDir, 'src/faucetGuard.js')),
        functionsV1: { https: { onRequest: onReq } },
        require: function (m) { if (m === '@noble/secp256k1') return secp; return require(m.startsWith('.') ? path.join(fnDir, m) : m); },
        console: { error: function () {}, log: function () {}, warn: function () {} },
        process: process, Buffer: Buffer,
    };
    vm.createContext(sandbox);
    vm.runInContext(src.slice(a, b) + '\n' + src.slice(c, d), sandbox, { filename: 'lnAuthCallback-slice.js' });
    fns = { lnAuthCallback: sandbox.exports.lnAuthCallback };
    if (typeof fns.lnAuthCallback !== 'function') throw new Error('lnAuthCallback not exported');
} catch (e) { loadErr = e; }

function mkRes() {
    const r = { body: null, headers: {}, set: function (k, v) { r.headers[k] = v; return r; }, json: function (b) { r.body = b; return r; }, status: function () { return r; }, send: function (b) { r.body = b; return r; } };
    return r;
}
async function call(query) {
    calls.length = 0;
    const res = mkRes();
    await fns.lnAuthCallback({ query: query, method: 'GET', headers: {}, ip: '127.0.0.1' }, res);
    return { body: res.body, calls: calls.slice() };
}
function freshChallenge() {
    const k1 = crypto.randomBytes(32).toString('hex');
    store['lnauth_challenges/' + k1] = { status: 'pending', expiresAt: { toDate: function () { return new Date(Date.now() + 60000); } } };
    return k1;
}

let secp = null;
try { secp = require(path.join(root, 'functions/node_modules/@noble/secp256k1')); } catch (e) { try { secp = require('/workspace/bqrepo/functions/node_modules/@noble/secp256k1'); } catch (e2) {} }
if (secp) {
    if (!secp.utils.sha256Sync) secp.utils.sha256Sync = function () { const h = crypto.createHash('sha256'); for (const m of arguments) h.update(m); return Uint8Array.from(h.digest()); };
    if (!secp.utils.hmacSha256Sync) secp.utils.hmacSha256Sync = function (key) { const h = crypto.createHmac('sha256', key); for (let i = 1; i < arguments.length; i++) h.update(arguments[i]); return Uint8Array.from(h.digest()); };
}
function derSig(priv, k1hex) { return Buffer.from(secp.signSync(Buffer.from(k1hex, 'hex'), priv, { canonical: true, der: true })).toString('hex'); }

if (loadErr) {
    test('functions/index.js loads with stubs', function () { throw new Error(loadErr.stack); });
} else if (!secp) {
    test('@noble/secp256k1 available for handler signature checks', function () { throw new Error('secp256k1 not found'); });
} else {
    const priv = crypto.randomBytes(32);
    const pub = Buffer.from(secp.getPublicKey(priv, true)).toString('hex');
    const pubU = Buffer.from(secp.getPublicKey(priv, false)).toString('hex');

    test('handler: valid compressed key passes and creates the same uid as today', async function () {
        const k1 = freshChallenge();
        const r = await call({ k1: k1, sig: derSig(priv, k1), key: pub, tag: 'login' });
        assert.strictEqual(r.body && r.body.status, 'OK', JSON.stringify(r.body));
        const uid = uidFor(pub);
        assert.ok(users[uid], 'auth user created with ln:+key');
        assert.ok(store['users/' + uid], 'users doc written');
        assert.strictEqual(store['lnauth_challenges/' + k1].uid, uid);
    });
    test('handler: upper-case compressed key logs in to the same upper-case uid as today', async function () {
        const k1 = freshChallenge();
        const up = pub.toUpperCase();
        const r = await call({ k1: k1, sig: derSig(priv, k1), key: up, tag: 'login' });
        assert.strictEqual(r.body && r.body.status, 'OK', JSON.stringify(r.body));
        assert.ok(users[uidFor(up)], 'uid keeps case');
        assert.ok(users[uidFor(pub)], 'lower-case account still present');
    });
    test('handler: uncompressed key logs in to the same hashed uid as today', async function () {
        const k1 = freshChallenge();
        const r = await call({ k1: k1, sig: derSig(priv, k1), key: pubU, tag: 'login' });
        assert.strictEqual(r.body && r.body.status, 'OK', JSON.stringify(r.body));
        const uid = uidFor(pubU);
        assert.strictEqual(uid.length, 67);
        assert.ok(users[uid], 'hashed uid created');
    });
    test('handler: second login with the same key reuses the account (no second account)', async function () {
        const before = Object.keys(users).length;
        const k1 = freshChallenge();
        const r = await call({ k1: k1, sig: derSig(priv, k1), key: pub });
        assert.strictEqual(r.body && r.body.status, 'OK', JSON.stringify(r.body));
        assert.strictEqual(Object.keys(users).length, before);
    });

    const bad = [];
    const k1ok = function () { return freshChallenge(); };
    test('handler: bad key, k1 or sig refused before any read or write', async function () {
        const k1 = k1ok();
        const sig = derSig(priv, k1);
        const cases = [
            ['extra text after key', { k1: k1, sig: sig, key: pub + MARK }],
            ['extra quote after key', { k1: k1, sig: sig, key: pub + "'" }],
            ['key array', { k1: k1, sig: sig, key: [pub] }],
            ['key object', { k1: k1, sig: sig, key: { k: pub } }],
            ['key empty', { k1: k1, sig: sig, key: '' }],
            ['key wrong prefix', { k1: k1, sig: sig, key: '01' + pub.slice(2) }],
            ['key wrong length', { k1: k1, sig: sig, key: pub.slice(0, 64) }],
            ['key mixed chars', { k1: k1, sig: sig, key: pub.slice(0, 60) + 'zzzz' + pub.slice(64) }],
            ['uncompressed + extra text', { k1: k1, sig: sig, key: pubU + MARK }],
            ['k1 array', { k1: [k1], sig: sig, key: pub }],
            ['k1 object', { k1: { toString: function () { return k1; } }, sig: sig, key: pub }],
            ['k1 with extra text', { k1: k1 + MARK, sig: sig, key: pub }],
            ['sig array', { k1: k1, sig: [sig], key: pub }],
            ['sig object', { k1: k1, sig: { s: sig }, key: pub }],
            ['sig with extra text', { k1: k1, sig: sig + MARK, key: pub }],
        ];
        for (const [name, q] of cases) {
            const usersBefore = Object.keys(users).length;
            const r = await call(q);
            assert.ok(r.body && r.body.status === 'ERROR', name + ': expected ERROR, got ' + JSON.stringify(r.body));
            assert.strictEqual(r.calls.length, 0, name + ': touched Firebase: ' + JSON.stringify(r.calls));
            assert.strictEqual(Object.keys(users).length, usersBefore, name + ': created a user');
            assert.strictEqual(store['lnauth_challenges/' + k1].status, 'pending', name + ': challenge changed');
            bad.push(name);
        }
        assert.strictEqual(bad.length, cases.length);
    });
    test('handler: missing params still refused with no reads', async function () {
        const r = await call({ k1: '', sig: '', key: '' });
        assert.strictEqual(r.body.status, 'ERROR');
        assert.strictEqual(r.calls.length, 0);
    });
}

(async function () {
    for (const [name, fn] of queue) {
        try { await fn(); passed++; console.log('  ok  ' + name); }
        catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
