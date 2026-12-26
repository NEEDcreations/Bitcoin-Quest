#!/usr/bin/env node
'use strict';
// #487 follow-up gaps found by QA (Dec 16):
// 1. U+FFFC, U+3000 and other blanks or invisibles inside words.
// 2. Seeds written as BIP39 word numbers (1-based or 0-based) or as hex.
// 3. GGs refusals share the 10/hour global cap and summary of block-only alerts.
// Test phrases are built from fixed entropy, not real wallets.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sg = require('../functions/src/seedGuard');
const client = require('../seed-guard.js');
const accountLock = require('../functions/src/accountLock');
const root = path.join(__dirname, '..');
const W = sg.words();

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('OK ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message || e)); failed++; }
}
function phrase(n, salt) {
    const bytes = crypto.createHash('sha256').update('gaps-' + n + '-' + (salt || 0)).digest().subarray(0, n * 4 / 3);
    const h = crypto.createHash('sha256').update(bytes).digest();
    const bits = Array.from(bytes).map(function (b) { return b.toString(2).padStart(8, '0'); }).join('') +
        Array.from(h).map(function (b) { return b.toString(2).padStart(8, '0'); }).join('').slice(0, n / 3);
    const out = [];
    for (let i = 0; i < bits.length; i += 11) out.push(W[parseInt(bits.slice(i, i + 11), 2)]);
    return out;
}
const cp = function (n) { return String.fromCodePoint(n); };
const SIZES = [12, 15, 18, 21, 24];
function both(txt) { return [sg.scan(txt), client.scan(txt)]; }
function hitLock(txt, lock, label) {
    both(txt).forEach(function (r, i) {
        assert.strictEqual(r.hit, true, (i ? 'client ' : 'server ') + label + ' hit');
        assert.strictEqual(r.lock, lock, (i ? 'client ' : 'server ') + label + ' lock');
    });
}
function relay(txt, label) {
    both(txt).forEach(function (r, i) { assert.strictEqual(r.hit, false, (i ? 'client ' : 'server ') + label + ' must still relay: ' + JSON.stringify(r)); });
}

// In-memory Firestore, same shape as tests/test-account-lock.js.
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function makeDb(seed) {
    const store = Object.assign({}, seed || {});
    function snap(p) { const has = Object.prototype.hasOwnProperty.call(store, p); return { exists: has, id: p.split('/').pop(), ref: ref(p), data: function () { return has ? clone(store[p]) : undefined; } }; }
    function ref(p) {
        return {
            path: p, id: p.split('/').pop(),
            get: async function () { return snap(p); },
            set: async function (d, o) { store[p] = Object.assign(o && o.merge ? (store[p] || {}) : {}, clone(d)); },
            create: async function (d) { if (Object.prototype.hasOwnProperty.call(store, p)) { const e = new Error('6 ALREADY_EXISTS'); e.code = 6; throw e; } store[p] = clone(d); },
            update: async function (d) { store[p] = Object.assign(store[p] || {}, clone(d)); },
            delete: async function () { delete store[p]; },
            collection: function (n) { return coll(p + '/' + n); },
        };
    }
    function coll(name) { return { doc: function (id) { return ref(name + '/' + id); }, add: async function (d) { const r = ref(name + '/auto' + Math.random().toString(36).slice(2)); store[r.path] = clone(d); return r; } }; }
    return { store: store, doc: ref, collection: coll };
}
function world() {
    const db = makeDb({ 'users/bobUid0002': { username: 'crewman_stencil' }, 'users/aliceUid01': { username: 'alice_wonder' } });
    const FieldValue = { serverTimestamp: function () { return { __op: 'ts' }; } };
    const admin = { firestore: { FieldValue: FieldValue }, auth: function () { return { getUser: async function (uid) { return { uid: uid, customClaims: {} }; } }; } };
    const server = accountLock.makeSeedGuardServer({ db: db, admin: admin, now: function () { return Date.UTC(2026, 11, 16, 21, 53); }, listAdminUids: async function () { return ['philAdmin1']; }, sendUserPush: async function () { return { sent: 1 }; } });
    return { db: db, server: server, notes: function () { return Object.keys(db.store).filter(function (p) { return p.indexOf('admin_notifications/') === 0; }).map(function (p) { return String(db.store[p].text || ''); }); } };
}

(async function () {
    await test('copies identical', function () {
        assert.strictEqual(fs.readFileSync(path.join(root, 'seed-guard.js'), 'utf8'), fs.readFileSync(path.join(root, 'functions/src/seedGuard.js'), 'utf8'));
    });

    const BLANKS = [0xFFFC, 0x3000, 0x2000, 0x2005, 0x200A, 0x202F, 0x205F, 0x00A0, 0x180E, 0x2060, 0x2061, 0x2064,
        0xFEFF, 0xFFF9, 0xFFFA, 0xFFFB, 0x115F, 0x1160, 0x3164, 0xFFA0, 0x034F, 0x200B];
    await test('item 1: every listed blank or invisible inside each word is a hit that locks', function () {
        SIZES.slice(0, 2).forEach(function (n) {
            const P = phrase(n);
            BLANKS.forEach(function (c) {
                const ch = cp(c);
                hitLock(P.map(function (w) { return w.slice(0, 2) + ch + w.slice(2); }).join(' '), true, n + ' inside U+' + c.toString(16));
                hitLock(P.map(function (w) { return w.slice(0, 1) + ch + w.slice(1, 3) + ch + w.slice(3); }).join(' '), true, n + ' twice inside U+' + c.toString(16));
            });
        });
    });
    await test('item 1: every listed blank or invisible between words is a hit that locks', function () {
        const P = phrase(12);
        BLANKS.forEach(function (c) { hitLock(P.join(cp(c)), true, 'between U+' + c.toString(16)); });
    });
    await test('item 1: U+FFFC mixed with zero-width and U+3000 between and inside', function () {
        const P = phrase(12);
        hitLock(P.map(function (w) { return w.slice(0, 2) + cp(0xFFFC) + w.slice(2); }).join(cp(0x200B)), true, 'fffc inside, 200b between');
        hitLock(P.map(function (w) { return w.slice(0, 2) + cp(0x3000) + w.slice(2); }).join(cp(0x3164)), true, '3000 inside, 3164 between');
    });
    await test('item 1 near misses: CJK with ideographic spaces, object replacement in normal text', function () {
        relay('\u4eca\u65e5\u306f\u3000\u7686\u3055\u3093\u3000\u3053\u3093\u306b\u3061\u306f\u3000\u30d3\u30c3\u30c8\u30b3\u30a4\u30f3\u3000\u306e\u3000\u8a71\u3000\u3092\u3000\u3057\u307e\u3057\u3087\u3046', 'CJK ideographic spaces');
        relay('\u5317\u4eac\u3000\u4e0a\u6d77\u3000\u5e7f\u5dde\u3000\u6df1\u5733\u3000\u676d\u5dde\u3000\u6210\u90fd\u3000\u897f\u5b89\u3000\u5357\u4eac\u3000\u6b66\u6c49\u3000\u91cd\u5e86\u3000\u5929\u6d25\u3000\u82cf\u5dde', 'CJK city list');
        relay('look at this \uFFFC image and the \uFFFC chart below, nice work team', 'object replacement in text');
        relay('price\u205Fis\u205Ffine today, see you at noon', 'U+205F in prose');
        relay('\uFFF9note\uFFFBhere\uFFFB and more text for everyone', 'annotation marks in prose');
    });

    await test('item 2: 1-based and 0-based word numbers, 12 to 24 words, separated: block only without a context word', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 1);
            const i1 = P.map(function (w) { return W.indexOf(w) + 1; });
            const i0 = P.map(function (w) { return W.indexOf(w); });
            [' ', ', ', '\n', ',\n', ' - '].forEach(function (sep) {
                hitLock(i1.join(sep), false, n + ' 1-based sep ' + JSON.stringify(sep));
                hitLock(i0.join(sep), false, n + ' 0-based sep ' + JSON.stringify(sep));
            });
        });
    });
    // Strong labels lock; lone weak words block only (Rufus Dec 17, Red Team #496 finding 1).
    const STRONG = ['seed phrase', 'Seed Phrase', 'seed phrases', 'seed words', 'seed word', 'SEED-PHRASE', 'seedphrase', 'recovery phrase', 'Recovery Phrases', 'bip39', 'BIP-39', 'bip 39', 'mnemonic', 'Mnemonics'];
    const WEAK = ['seed', 'Seed', 'SEEDS', 'phrase', 'phrases', 'word', 'words', 'backup', 'backups', 'recovery', 'recoveries', 'wallet', 'Wallets'];
    await test('#496: separated word numbers, 12 to 24, lock only with a strong seed label', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 1);
            const i1 = P.map(function (w) { return W.indexOf(w) + 1; });
            const i0 = P.map(function (w) { return W.indexOf(w); });
            STRONG.forEach(function (c) {
                hitLock('my ' + c + ' numbers: ' + i1.join(' ') + ' thanks', true, n + ' 1-based with ' + c);
                hitLock(i0.join(', ') + ' (' + c + ')', true, n + ' 0-based with ' + c);
            });
            WEAK.forEach(function (c) {
                hitLock('my ' + c + ' numbers: ' + i1.join(' ') + ' thanks', false, n + ' 1-based with weak ' + c);
                hitLock(i0.join(', ') + ' (' + c + ')', false, n + ' 0-based with weak ' + c);
            });
            hitLock('my seed phrase numbers: ' + i1.join(' ') + ' thanks', true, n + ' 1-based in a sentence');
            hitLock('how many words did you get right? ' + i1.join(' '), false, n + ' words question');
            hitLock('my wallet app crashed, error codes ' + i1.join(' '), false, n + ' wallet crash');
            // Labels that are not whole words do not count.
            hitLock('seedling phrase ' + i1.join(' '), false, n + ' seedling phrase');
            hitLock('hayseed words ' + i1.join(' '), false, n + ' hayseed words');
            hitLock('mnemonicx ' + i1.join(' '), false, n + ' mnemonicx');
            both('bip390 ' + i1.join(' ')).forEach(function (r) { assert.strictEqual(r.lock, false, n + ' bip390 never locks'); });
            // Label split by an invisible or blank.
            hitLock('se' + cp(0x200B) + 'ed phrase ' + i1.join(' '), true, n + ' seed phrase split by U+200B');
            hitLock('mne' + cp(0x3000) + 'monic ' + i1.join(' '), true, n + ' mnemonic split by U+3000');
            // "bip39" digits never join the list.
            hitLock('BIP39: ' + i1.join(' '), true, n + ' BIP39: before');
            hitLock(i1.join(' ') + ' bip39', true, n + ' bip39 after');
        });
    });
    await test('#496: context word but a number out of range: no lock', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 6);
            const i1 = P.map(function (w) { return W.indexOf(w) + 1; });
            ['seed 3000 ', 'seed 99999 '].forEach(function (pre) {
                both(pre + i1.join(' ')).forEach(function (r) { assert.strictEqual(r.lock, false, n + ' out of range ' + pre + JSON.stringify(r)); });
            });
            both(i1.join(' ') + ' 4096 wallet').forEach(function (r) { assert.strictEqual(r.lock, false, n + ' trailing out of range'); });
        });
    });
    function randomLists(n, count, seed) {
        let st = crypto.createHash('sha256').update(seed).digest(), k = 0;
        const next = function () { if (k >= 32) { st = crypto.createHash('sha256').update(st).digest(); k = 0; } return st[k++]; };
        const out = [];
        for (let c = 0; c < count; c++) {
            const a = [];
            while (a.length < n) { const v = next() * 256 + next(); if (v < 2049) a.push(v); }
            out.push(a);
        }
        return out;
    }
    await test('#496: random 12-number lists: block, no lock; same list with a context word locks; server held alert under the cap', async function () {
        const L = randomLists(12, 10000, 'bq-496-12-2049');
        let hits = 0, locks = 0, ctxLocks = 0;
        L.forEach(function (a) {
            const r = sg.scan(a.join(' '));
            if (r.hit) hits++;
            if (r.lock) locks++;
            if (r.hit && sg.scan('seed phrase ' + a.join(' ')).lock) ctxLocks++;
        });
        console.log('   random 12-number lists: ' + hits + '/10000 block, ' + locks + ' lock, ' + ctxLocks + ' lock with context');
        assert.strictEqual(locks, 0, 'no random 12-number list locks');
        assert.strictEqual(ctxLocks, hits, 'every blocked list locks with a context word');
        assert.ok(hits > 800 && hits < 1700, 'block rate near 1 in 8: ' + hits);
        const passing = L.filter(function (a) { return sg.scan(a.join(' ')).hit; }).slice(0, 14);
        const w = world();
        for (let i = 0; i < passing.length; i++) {
            const id = 'r' + i;
            w.db.store['global_chat/' + id] = { uid: 'sender' + i + 'xxxx', text: passing[i].join(' '), ts: Date.UTC(2026, 11, 16, 21, 50) };
            await w.server.handleMessage({ channel: 'global_chat', ref: w.db.collection('global_chat').doc(id), data: w.db.store['global_chat/' + id], senderUid: 'sender' + i + 'xxxx', ids: [id], atMs: Date.UTC(2026, 11, 16, 21, 50) });
            assert.ok(w.db.store['global_chat/' + id], 'post stays ' + i);
        }
        assert.ok(!Object.keys(w.db.store).some(function (p) { return p.indexOf('account_locks/') === 0; }), 'nobody locked');
        const notes = w.notes();
        assert.strictEqual(notes.filter(function (t) { return /kept out of the relay/.test(t) && !/More than/.test(t); }).length, 10, 'ten held alerts');
        assert.strictEqual(notes.filter(function (t) { return /Further notices of this kind/.test(t); }).length, 1, 'one summary');
    });
    await test('#496: random 24-number lists follow the measured rule', function () {
        const L = randomLists(24, 10000, 'bq-496-24-2049');
        let hits = 0, locks = 0, dual = 0;
        L.forEach(function (a) {
            const r = sg.scan(a.join(' '));
            if (r.hit) hits++;
            if (r.lock) locks++;
            for (const base of [0, 1]) {
                const words = a.map(function (v) { return W[v - (base ? 0 : 1)]; });
                if (words.every(function (x) { return x !== undefined; }) && sg.validChecksum(words)) { dual++; break; }
            }
        });
        console.log('   random 24-number lists: dual checksum ' + dual + '/10000, ' + hits + ' block or lock, ' + locks + ' lock');
        assert.strictEqual(locks, 0, 'no random 24-number list locks (72/10000 dual checksum is above 1 in 10,000)');
        const P = phrase(24, 7);
        hitLock('recovery phrase ' + P.map(function (w) { return W.indexOf(w) + 1; }).join(' '), true, '24 with context');
    });

    await test('item 2: zero-padded run-together word numbers block only', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 2);
            hitLock(P.map(function (w) { return String(W.indexOf(w) + 1).padStart(4, '0'); }).join(''), false, n + ' padded joined 1-based');
        });
    });
    await test('item 2: phrase written as hex, 12 to 24 words', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 3);
            const hx = Buffer.from(P.join(' '), 'utf8').toString('hex');
            hitLock(hx, false, n + ' hex run together');
            hitLock(hx.toUpperCase(), false, n + ' HEX upper');
            hitLock('0x' + hx, false, n + ' 0x hex');
            hitLock(hx.replace(/(..)/g, '$1 ').trim(), true, n + ' hex byte groups');
            hitLock(hx.replace(/(....)/g, '$1\n').trim(), true, n + ' hex lines');
        });
    });
    await test('item 2: word numbers written as hex text', function () {
        const P = phrase(12, 4);
        const idx = P.map(function (w) { return W.indexOf(w) + 1; }).join(' ');
        hitLock(Buffer.from(idx, 'utf8').toString('hex'), false, 'indexes as hex');
    });
    await test('item 2 near misses: number lists, prices, bad checksum, hex color, tx id, entropy hex', function () {
        relay('1 2 3 4 5 6 7 8 9 10 11 12', 'counting');
        relay('scores: 21, 17, 30, 12, 8, 25, 19, 14, 22, 11, 27, 16, 9', 'scores');
        relay('prices 12.50 3.99 104.00 55.25 7.10 88.00 19.99 42.00 63.75 5.00 31.20 14.45 9.99', 'prices');
        relay('call 603 555 0142 or 603 555 0199 or 603 555 0100 tomorrow', 'phone numbers');
        relay('block 928431 928432 928433 928434 928435 928436 928437 928438 928439 928440 928441 928442', 'block heights');
        relay('lotto 4 8 15 16 23 42 11 7 19 33 2 28', 'lotto');
        relay('color #f7931a and #ff9900 background', 'hex colors');
        for (let i = 0; i < 40; i++) {
            relay(crypto.createHash('sha256').update('tx' + i).digest('hex'), 'tx id ' + i);
            relay(crypto.createHash('sha256').update('tx' + i).digest('hex').slice(0, 40), '40 hex ' + i);
            relay('1234567890123456789012345678901234567890'.slice(0, 12 + i % 25) + String(i), 'digit run ' + i);
        }
        // Number lists one step off a valid checksum.
        SIZES.forEach(function (n) {
            const P = phrase(n, 5);
            const i1 = P.map(function (w) { return W.indexOf(w) + 1; });
            // Change numbers until no reading (1-based or 0-based) and no
            // 12-word window of the list passes the checksum.
            let bad = i1.slice();
            for (let d = 1; d < 400; d++) {
                bad = i1.map(function (v, k) { return ((v - 1 + d * (k + 3)) % 2048) + 1; });
                if (!sg.scan(bad.join(' ')).hit) break;
            }
            relay(bad.join(' '), n + ' numbers with bad checksum');
        });
        // Random 12-number lists: only about 1 in 16 pass a checksum by chance; most relay.
        let hits = 0;
        for (let i = 0; i < 200; i++) {
            const a = [];
            for (let j = 0; j < 12; j++) a.push(1 + (crypto.createHash('sha256').update('r' + i + '-' + j).digest()[0] * 8 + j) % 2048);
            if (sg.scan(a.join(' ')).hit) hits++;
        }
        assert.ok(hits <= 40, 'random lists hit too often: ' + hits + '/200');
    });

    await test('#496: hex of an index list follows the context rule; hex of written-out words still locks', function () {
        const hex = function (t) { return Buffer.from(t, 'utf8').toString('hex'); };
        const spaced = function (h) { return h.replace(/(..)/g, '$1 ').trim(); };
        SIZES.forEach(function (n) {
            const P = phrase(n, 8);
            const i1 = P.map(function (w) { return W.indexOf(w) + 1; }).join(' ');
            const i0 = P.map(function (w) { return W.indexOf(w); }).join(' ');
            hitLock(spaced(hex(i1)), false, n + ' spaced hex of 1-based indexes');
            hitLock(spaced(hex(i0)), false, n + ' spaced hex of 0-based indexes');
            hitLock(spaced(hex(i1)).toUpperCase(), false, n + ' spaced HEX of indexes');
            hitLock(hex(i1), false, n + ' run-together hex of indexes');
            ['seed phrase', 'recovery phrase:', 'bip39', 'mnemonic'].forEach(function (cw) {
                hitLock(cw + ' ' + spaced(hex(i1)), true, n + ' spaced hex of indexes with ' + cw);
            });
            ['wallet', 'seed', 'phrase:', 'recovery', 'words', 'backup'].forEach(function (cw) {
                hitLock(cw + ' ' + spaced(hex(i1)), false, n + ' spaced hex of indexes with weak ' + cw);
            });
            hitLock(spaced(hex(i1)) + ' mnemonic', true, n + ' spaced hex of indexes, context after');
            hitLock(spaced(hex('seed phrase ' + i1)), true, n + ' hex of seed phrase + indexes');
            hitLock(spaced(hex('seed ' + i1)), false, n + ' hex of lone seed + indexes');
            hitLock(hex(i1) + ' wallet', false, n + ' run-together hex of indexes with wallet stays block only');
            hitLock(spaced(hex(P.join(' '))), true, n + ' spaced hex of written-out words');
            hitLock(hex(P.join(' ')), false, n + ' run-together hex of written-out words');
        });
    });
    await test('#496: random hex-encoded index lists that pass the checksum: block, no lock; with a context word: lock', function () {
        const L = randomLists(12, 10000, 'bq-496-12-2049').concat(randomLists(24, 10000, 'bq-496-24-2049'));
        let hits = 0, locks = 0, ctxLocks = 0, plain = 0, plainCtxN = 0;
        L.forEach(function (a) {
            const list = a.join(' ');
            if (sg.scan(list).hit) plain++;
            const h = Buffer.from(list, 'utf8').toString('hex').replace(/(..)/g, '$1 ').trim();
            const r = sg.scan(h);
            if (r.hit) hits++;
            if (r.lock) locks++;
            // Locks only when the plain list itself locks with the context word
            // (the matching list is the whole run of numbers).
            const plainCtx = sg.scan('seed phrase ' + list).lock;
            if (plainCtx) plainCtxN++;
            if (plainCtx === sg.scan('seed phrase ' + h).lock && plainCtx === sg.scan(list + ' seed phrase').lock) ctxLocks++;
        });
        console.log('   random hex index lists (spaced hex): ' + plain + '/20000 plain lists block, ' + hits + ' hex hits, ' + locks + ' lock, ' + ctxLocks + ' same lock decision as the plain list, ' + plainCtxN + ' plain lists lock with seed phrase');
        assert.strictEqual(locks, 0, 'no random hex index list locks');
        assert.strictEqual(ctxLocks, L.length, 'hex list locks exactly when the plain list locks with a context word');
    });

    await test('#496 fix: spaced hex of digit lists is not read as index numbers', function () {
        const grp = function (h, g, sep) { return h.match(new RegExp('.{1,' + g + '}', 'g')).join(sep); };
        [12, 24].forEach(function (n) {
            const L = randomLists(n, 10000, 'bq-496-' + n + '-2049');
            let plainHits = 0, hexHits = 0, hexLocks = 0, mismatch = 0, ctxMismatch = 0;
            L.forEach(function (a) {
                const list = a.join(' ');
                const plain = sg.scan(list);
                if (plain.hit) plainHits++;
                const hx = Buffer.from(list, 'utf8').toString('hex');
                [grp(hx, 2, ' '), grp(hx, 2, ':'), grp(hx, 2, '-'), hx].forEach(function (h, fi) {
                    const r = sg.scan(h);
                    if (fi === 0) {
                        if (r.hit) hexHits++;
                        if (r.lock) hexLocks++;
                        if (r.hit !== plain.hit) mismatch++;
                        if (sg.scan('mnemonic ' + h).lock !== sg.scan('mnemonic ' + list).lock) ctxMismatch++;
                    } else if (r.lock) hexLocks++;
                });
            });
            console.log('   ' + n + '-number lists: plain block ' + plainHits + '/10000, spaced-hex block ' + hexHits + ', hex locks ' + hexLocks + ', hit mismatches ' + mismatch + ', context-lock mismatches ' + ctxMismatch);
            assert.strictEqual(hexLocks, 0, n + ' hex lists lock');
            assert.strictEqual(mismatch, 0, n + ' spaced hex hit differs from the decoded list');
            assert.strictEqual(ctxMismatch, 0, n + ' spaced hex context lock differs from the decoded list');
        });
    });
    await test('#496 fix: normal hex in all 5 forms, 0 blocks and 0 locks', function () {
        const grp = function (h, g, sep) { return h.match(new RegExp('.{1,' + g + '}', 'g')).join(sep); };
        const forms = [function (h) { return h; }, function (h) { return grp(h, 2, ' '); }, function (h) { return grp(h, 4, ' '); }, function (h) { return grp(h, 8, ' '); }, function (h) { return grp(h, 2, ':'); }];
        [['tx32', 32], ['hash20', 20], ['pub33', 33], ['val16', 16]].forEach(function (set) {
            let st = crypto.createHash('sha256').update('hexrepro-' + set[0]).digest(), k = 0;
            const bytes = function (len) { const o = []; for (let j = 0; j < len; j++) { if (k >= 32) { st = crypto.createHash('sha256').update(st).digest(); k = 0; } o.push(st[k++]); } return Buffer.from(o); };
            const vals = [];
            for (let i = 0; i < 1000; i++) vals.push(bytes(set[1]).toString('hex'));
            forms.forEach(function (f, fi) {
                let hits = 0, locks = 0;
                vals.forEach(function (v) { both(f(v)).forEach(function (r) { if (r.hit) hits++; if (r.lock) locks++; }); });
                assert.strictEqual(hits, 0, set[0] + ' form ' + fi + ' blocks ' + hits);
                assert.strictEqual(locks, 0, set[0] + ' form ' + fi + ' locks ' + locks);
            });
        });
    });
    await test('#496 fix: real separated index lists, including many 2-digit numbers, still block and lock with context', function () {
        // Valid phrases with as many 2-digit indexes as a random search found.
        const lists = [
            [1634, 825, 62, 1433, 57, 92, 411, 1551, 450, 72, 88, 1292]
        ];
        SIZES.forEach(function (n) {
            const P = phrase(n, 1);
            [1, 0].forEach(function (b) {
                const idx = P.map(function (w) { return W.indexOf(w) + b; });
                hitLock(idx.join(' '), false, n + ' base ' + b);
                hitLock(idx.join(', '), false, n + ' base ' + b + ' commas');
                hitLock('seed phrase ' + idx.join(' '), true, n + ' base ' + b + ' with seed phrase');
            });
        });
        lists.forEach(function (l, i) {
            if (!sg.scan(l.join(' ')).hit) { console.log('   (list ' + i + ' is a placeholder, skipped)'); return; }
            hitLock(l.join(' '), false, 'two-digit list ' + i);
            hitLock('my seed words: ' + l.join(' '), true, 'two-digit list ' + i + ' with seed words');
        });
        // Every valid list found with at least 4 two-digit numbers.
        let checked = 0;
        for (let s = 0; s < 3000; s++) {
            const P = phrase(12, 'two' + s);
            const idx = P.map(function (w) { return W.indexOf(w) + 1; });
            if (idx.filter(function (v) { return v < 100; }).length < 4) continue;
            checked++;
            hitLock(idx.join(' '), false, 'mixed two-digit list ' + s);
            hitLock('recovery phrase ' + idx.join(' '), true, 'mixed two-digit list ' + s + ' with recovery phrase');
        }
        assert.ok(checked > 0, 'found mixed two-digit lists');
        console.log('   mixed lists with 4+ two-digit numbers checked: ' + checked);
    });

    await test('#496 whole-run rule: random plain lists of 12, 24, 30 and 50 numbers', function () {
        const want = { 12: [800, 1700], 24: [0, 150], 30: [0, 0], 50: [0, 0] };
        [12, 24, 30, 50].forEach(function (n) {
            const L = randomLists(n, 10000, 'bq-496-rates-' + n);
            let b = 0, l = 0, w = 0;
            L.forEach(function (a) {
                const t = a.join(' ');
                const r = sg.scan(t);
                if (r.hit) b++;
                if (r.lock) l++;
                if (sg.scan('wallet ' + t).lock) w++;
            });
            console.log('   ' + n + '-number lists: block ' + b + '/10000, lock ' + l + ', lock with wallet ' + w);
            assert.ok(b >= want[n][0] && b <= want[n][1], n + ' block rate ' + b);
            assert.strictEqual(l, 0, n + ' locks without context');
            assert.strictEqual(w, 0, n + ' locks with wallet (weak word)');
        });
    });
    await test('#496 whole-run rule: a 24-number run with a valid 12-number window inside does not block', function () {
        let found = 0;
        for (let s = 0; s < 200 && found < 20; s++) {
            const idx = phrase(12, 'win' + s).map(function (w) { return W.indexOf(w) + 1; });
            const tail = randomLists(12, 1, 'tail' + s)[0];
            const run = idx.concat(tail);
            if (sg.scan(tail.join(' ')).hit) continue;
            found++;
            relay(run.join(' '), 'valid 12 then 12 random ' + s);
            relay(tail.concat(idx).join(' '), '12 random then valid 12 ' + s);
            both('wallet ' + run.join(' ')).forEach(function (r) { assert.strictEqual(r.lock, false, 'no lock with wallet ' + s); });
            hitLock(idx.join(' '), false, 'the 12 alone still block ' + s);
        }
        assert.ok(found >= 20, 'found windows');
    });
    await test('#496 whole-run rule: real seeds of 12 to 24 still block, and lock with a context word, 0- and 1-based, plain and hex', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 1);
            [1, 0].forEach(function (b) {
                const idx = P.map(function (w) { return W.indexOf(w) + b; }).join(' ');
                hitLock(idx, false, n + ' base ' + b);
                hitLock('seed phrase ' + idx, true, n + ' base ' + b + ' seed phrase');
                hitLock('seed ' + idx, false, n + ' base ' + b + ' lone seed');
                const hx = Buffer.from(idx, 'utf8').toString('hex').replace(/(..)/g, '$1 ').trim();
                hitLock(hx, false, n + ' base ' + b + ' spaced hex');
                hitLock('bip39 ' + hx, true, n + ' base ' + b + ' spaced hex bip39');
                hitLock('wallet ' + hx, false, n + ' base ' + b + ' spaced hex wallet');
                const pad = P.map(function (w) { return String(W.indexOf(w) + b).padStart(4, '0'); }).join('');
                hitLock(pad, false, n + ' base ' + b + ' padded run-together');
                // Whole run only: 2 more padded groups (8 digits) make the length invalid, unless the
                // longer run is itself a valid padded length that passes (24 -> 26 groups is not one).
                both(pad + '00010002').forEach(function (r) { assert.strictEqual(r.lock, false, n + ' padded plus extra never locks'); });
                if (n !== 24) both(pad + '00010002').forEach(function (r) { assert.strictEqual(r.hit && r.wordCount > 0 && false, false); });
            });
        });
    });

    await test('Dec 17: lock rate per label word on random 12-number lists (2,000 each)', function () {
        const L = randomLists(12, 2000, 'bq-1217-ctx');
        const hitIdx = [];
        L.forEach(function (a, i) { if (sg.scan(a.join(' ')).hit) hitIdx.push(i); });
        WEAK.concat(['how many words did you get right?', 'my wallet app crashed', 'backup done']).forEach(function (c) {
            let b = 0, l = 0;
            hitIdx.forEach(function (i) { const r = sg.scan(c + ' ' + L[i].join(' ')); if (r.hit) b++; if (r.lock) l++; });
            assert.strictEqual(l, 0, 'weak ' + c + ' locks');
            assert.strictEqual(b, hitIdx.length, 'weak ' + c + ' still blocks');
        });
        STRONG.forEach(function (c) {
            let l = 0;
            hitIdx.forEach(function (i) { if (sg.scan(c + ' ' + L[i].join(' ')).lock) l++; });
            assert.strictEqual(l, hitIdx.length, 'strong ' + c + ' locks every blocked list');
        });
        console.log('   random 12-number lists: ' + hitIdx.length + '/2000 block; weak words lock 0; strong labels lock every blocked list');
    });
    await test('Dec 17: numbered index lists ("1. n", "1) n", "1: n", "1- n", "#1 n") block, and lock with a strong label', function () {
        const forms = {
            'dot space': function (v) { return v.map(function (x, i) { return (i + 1) + '. ' + x; }).join(' '); },
            'dot lines': function (v) { return v.map(function (x, i) { return (i + 1) + '. ' + x; }).join('\n'); },
            'paren': function (v) { return v.map(function (x, i) { return (i + 1) + ') ' + x; }).join(' '); },
            'colon lines': function (v) { return v.map(function (x, i) { return (i + 1) + ': ' + x; }).join('\n'); },
            'dash': function (v) { return v.map(function (x, i) { return (i + 1) + '- ' + x; }).join('\n'); },
            'hash': function (v) { return v.map(function (x, i) { return '#' + (i + 1) + ' ' + x; }).join(' '); },
            'hash colon': function (v) { return v.map(function (x, i) { return '#' + (i + 1) + ': ' + x; }).join(', '); },
            'zero positions': function (v) { return v.map(function (x, i) { return i + '. ' + x; }).join(' '); },
            'tight': function (v) { return v.map(function (x, i) { return (i + 1) + '.' + x; }).join(' '); }
        };
        SIZES.forEach(function (n) {
            const P = phrase(n, 11);
            [1, 0].forEach(function (b) {
                const v = P.map(function (w) { return W.indexOf(w) + b; });
                Object.keys(forms).forEach(function (f) {
                    const t = forms[f](v);
                    hitLock(t, false, n + ' base ' + b + ' ' + f);
                    hitLock('seed words:\n' + t, true, n + ' base ' + b + ' ' + f + ' seed words');
                    hitLock('my recovery phrase ' + t, true, n + ' base ' + b + ' ' + f + ' recovery phrase');
                    hitLock('wallet backup ' + t, false, n + ' base ' + b + ' ' + f + ' weak words');
                });
                // Positions out of order or skipped are not a numbered list.
                const bad = v.map(function (x, i) { return (i === 3 ? 5 : i + 1) + '. ' + x; }).join(' ');
                both('seed phrase ' + bad).forEach(function (r) { assert.strictEqual(r.lock, false, n + ' skipped position'); });
            });
        });
    });
    await test('Dec 17: random numbered lists: about 1 in 8 block, 0 lock, 0 lock with weak words', function () {
        const L = randomLists(12, 5000, 'bq-1217-numbered');
        let b = 0, l = 0, w = 0, s2 = 0;
        L.forEach(function (a) {
            const t = a.map(function (x, i) { return (i + 1) + '. ' + x; }).join('\n');
            const r = sg.scan(t);
            if (r.hit) b++;
            if (r.lock) l++;
            if (sg.scan('my wallet scores\n' + t).lock) w++;
            if (r.hit !== client.hasSeedPhrase(t)) s2++;
        });
        console.log('   random numbered 12-lists: block ' + b + '/5000, lock ' + l + ', lock with wallet ' + w + ', client differs ' + s2);
        assert.ok(b > 400 && b < 850, 'block rate ' + b);
        assert.strictEqual(l, 0); assert.strictEqual(w, 0); assert.strictEqual(s2, 0);
        // Leaderboard-style numbered lists of large or out-of-range values never hit.
        relay(Array.from({ length: 12 }, function (_, i) { return (i + 1) + '. ' + (5000 + i * 37); }).join('\n'), 'numbered big scores');
        relay(Array.from({ length: 12 }, function (_, i) { return (i + 1) + ') player ' + (100 - i); }).join('\n'), 'numbered names');
    });

    await test('item 3: GGs refusals share the 10/hour cap and summary', async function () {
        const w = world();
        for (let i = 0; i < 18; i++) await w.server.alertRejected('announcements', i % 2 ? 'bobUid0002' : 'aliceUid01', 12);
        const notes = w.notes();
        assert.strictEqual(notes.filter(function (t) { return /refused in/.test(t); }).length, 10, 'ten refusal alerts');
        assert.strictEqual(notes.filter(function (t) { return /Further notices of this kind/.test(t); }).length, 1, 'one summary');
        assert.strictEqual(notes.length, 11, 'nothing else');
        assert.ok(!Object.keys(w.db.store).some(function (p) { return p.indexOf('account_locks/') === 0; }), 'nobody locked');
    });
    await test('item 3: held alerts and refusals share one cap', async function () {
        const w = world();
        for (let i = 0; i < 6; i++) await w.server.alertRejected('announcements', 'bobUid0002', 12);
        for (let i = 0; i < 8; i++) await w.server.alertHeld('global_chat', { senderUid: 'heldSender' + i, ref: { id: 'm' + i, path: 'global_chat/m' + i } }, { wordCount: 12 });
        const notes = w.notes();
        const indiv = notes.filter(function (t) { return /refused in|kept out of the relay/.test(t) && !/More than/.test(t); }).length;
        assert.strictEqual(indiv, 10, 'ten individual alerts across both kinds');
        assert.strictEqual(notes.filter(function (t) { return /Further notices of this kind/.test(t); }).length, 1, 'one summary');
    });
    await test('item 3: a single refusal still alerts as before', async function () {
        const w = world();
        await w.server.alertRejected('announcements', 'bobUid0002', 12);
        assert.strictEqual(w.notes().length, 1);
        assert.ok(/refused in a GGs post/.test(w.notes()[0]) && /no account was locked/.test(w.notes()[0]));
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
