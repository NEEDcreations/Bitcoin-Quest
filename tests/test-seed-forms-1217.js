'use strict';
// Seed guard: the three gaps Red Team left open on #499 (Rufus, Dec 17).
// 1. Padded and fullwidth lists (blanks, invisibles, NBSP, fullwidth letters
//    and digits, other-script digits, zero-padded indexes).
// 2. More hex forms (0x and \x bytes, other separators), private keys
//    (labeled 64-hex, xprv/tprv family, WIF).
// 3. Mixed lists of list words and numbers.
// Test phrases and keys are built from fixed entropy, not real wallets.
// Run: node tests/test-seed-forms-1217.js
const assert = require('assert');
const crypto = require('crypto');
const sg = require('../functions/src/seedGuard');
const client = require('../seed-guard.js');
const W = sg.words();

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('OK ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message || e)); failed++; }
}
function phrase(n, salt) {
    const bytes = crypto.createHash('sha256').update('forms-' + n + '-' + (salt || 0)).digest().subarray(0, n * 4 / 3);
    const h = crypto.createHash('sha256').update(bytes).digest();
    const bits = Array.from(bytes).map(function (b) { return b.toString(2).padStart(8, '0'); }).join('') +
        Array.from(h).map(function (b) { return b.toString(2).padStart(8, '0'); }).join('').slice(0, n / 3);
    const out = [];
    for (let i = 0; i < bits.length; i += 11) out.push(W[parseInt(bits.slice(i, i + 11), 2)]);
    return out;
}
const SIZES = [12, 15, 18, 21, 24];
function both(txt) { return [sg.scan(txt), client.scan(txt)]; }
function hitLock(txt, lock, label) {
    both(txt).forEach(function (r, i) {
        assert.strictEqual(r.hit, true, (i ? 'client ' : 'server ') + label + ' hit');
        assert.strictEqual(r.lock, lock, (i ? 'client ' : 'server ') + label + ' lock');
    });
}
function relay(txt, label) {
    both(txt).forEach(function (r, i) { assert.strictEqual(r.hit, false, (i ? 'client ' : 'server ') + label + ' must relay'); });
}
function rng(seed) {
    let s = crypto.createHash('sha256').update(seed).digest(), i = 0;
    return function (m) { if (i >= 30) { s = crypto.createHash('sha256').update(s).digest(); i = 0; } const v = s.readUInt16BE(i) % m; i += 2; return v; };
}
const fw = function (s) { return s.replace(/[!-~]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0xFEE0); }); };
const digits = {
    fullwidth: function (s) { return s.replace(/[0-9]/g, function (d) { return String.fromCharCode(0xFF10 + +d); }); },
    arabic: function (s) { return s.replace(/[0-9]/g, function (d) { return String.fromCharCode(0x0660 + +d); }); },
    persian: function (s) { return s.replace(/[0-9]/g, function (d) { return String.fromCharCode(0x06F0 + +d); }); },
    devanagari: function (s) { return s.replace(/[0-9]/g, function (d) { return String.fromCharCode(0x0966 + +d); }); },
    superscript: function (s) { return s.replace(/[0-9]/g, function (d) { return '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079'[d]; }); }
};
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(buf) { let x = BigInt('0x' + buf.toString('hex')); let s = ''; while (x > 0n) { s = B58[Number(x % 58n)] + s; x /= 58n; } for (const b of buf) { if (b === 0) s = '1' + s; else break; } return s; }
const dsha = function (b) { return crypto.createHash('sha256').update(crypto.createHash('sha256').update(b).digest()).digest(); };
const b58c = function (b) { return b58(Buffer.concat([b, dsha(b).subarray(0, 4)])); };
const KEY = crypto.createHash('sha256').update('forms-key').digest();
function xkey(ver, priv) { return b58c(Buffer.concat([Buffer.from(ver, 'hex'), Buffer.from([0]), Buffer.alloc(8), crypto.createHash('sha256').update('cc').digest(), priv ? Buffer.concat([Buffer.from([0]), KEY]) : Buffer.concat([Buffer.from([2]), KEY])])); }
function wif(ver, compressed) { return b58c(Buffer.concat([Buffer.from([ver]), KEY, compressed ? Buffer.from([1]) : Buffer.alloc(0)])); }
const STRONG = ['seed phrase', 'recovery phrase', 'seed words', 'bip39', 'mnemonic'];
const WEAK = ['seed', 'words', 'wallet', 'backup', 'phrase', 'recovery'];

(async function () {
    await test('client and server guards are byte-identical', function () {
        const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
        assert.strictEqual(fs.readFileSync(path.join(root, 'seed-guard.js'), 'utf8'), fs.readFileSync(path.join(root, 'functions/src/seedGuard.js'), 'utf8'));
    });

    // ---- Gap 1
    await test('gap 1: written-out words with padding, invisibles, NBSP or fullwidth letters lock', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 1);
            hitLock(fw(P.join(' ')), true, n + ' fullwidth');
            hitLock(P.map(fw).join('\u3000'), true, n + ' fullwidth + ideographic space');
            hitLock(P.join('    '), true, n + ' extra spaces');
            hitLock('  ' + P.join(' \t ') + '  ', true, n + ' tabs and padding');
            hitLock(P.join('\u00A0'), true, n + ' NBSP');
            hitLock(P.join(' \u200B'), true, n + ' ZWSP + space');
            hitLock(P.join('\u200B\u00A0\u200C'), true, n + ' ZWSP NBSP ZWNJ');
            hitLock(P.map(function (w, i) { return i % 2 ? fw(w) : w; }).join(' '), true, n + ' mixed fullwidth');
        });
    });
    await test('gap 1: index lists in fullwidth, Arabic-Indic, Persian, Devanagari or superscript digits: block, lock only with a strong label', function () {
        SIZES.forEach(function (n) {
            const i1 = phrase(n, 2).map(function (w) { return W.indexOf(w) + 1; }).join(' ');
            Object.keys(digits).forEach(function (k) {
                const t = digits[k](i1);
                hitLock(t, false, n + ' ' + k);
                STRONG.forEach(function (s) { hitLock(s + ' ' + t, true, n + ' ' + k + ' ' + s); });
                WEAK.forEach(function (s) { hitLock(s + ' ' + t, false, n + ' ' + k + ' weak ' + s); });
            });
            hitLock(fw('seed phrase ' + i1), true, n + ' fullwidth label and digits');
            hitLock('seed phrase ' + digits.fullwidth(i1).split(' ').join('\u3000'), true, n + ' fullwidth digits, ideographic spaces');
        });
    });
    await test('gap 1: zero-padded separated index lists (3 or 4 digits): block, lock only with a strong label', function () {
        SIZES.forEach(function (n) {
            const i1 = phrase(n, 3).map(function (w) { return W.indexOf(w) + 1; });
            const i0 = phrase(n, 3).map(function (w) { return W.indexOf(w); });
            [4, 3].forEach(function (L) {
                if (L === 3 && i1.some(function (v) { return v > 999; })) return;
                [' ', ', ', '\n', ' - '].forEach(function (sep) {
                    const t = i1.map(function (v) { return String(v).padStart(L, '0'); }).join(sep);
                    hitLock(t, false, n + ' pad' + L + ' ' + JSON.stringify(sep));
                    hitLock('my recovery phrase: ' + t, true, n + ' pad' + L + ' label ' + JSON.stringify(sep));
                    hitLock('wallet ' + t, false, n + ' pad' + L + ' weak ' + JSON.stringify(sep));
                });
            });
            hitLock('mnemonic ' + i0.map(function (v) { return String(v).padStart(4, '0'); }).join(' '), true, n + ' pad4 0-based');
        });
        // Mixed widths or 2-digit padding are not read as padded lists.
        const i1 = phrase(12, 3).map(function (w) { return W.indexOf(w) + 1; });
        both('seed phrase ' + i1.map(function (v, i) { return String(v).padStart(i % 2 ? 4 : 5, '0'); }).join(' ')).forEach(function (r) { assert.strictEqual(r.hit, false, 'mixed widths'); });
    });
    await test('gap 1: random lists in other digits behave like ASCII lists; fullwidth and CJK chat stays clean', function () {
        const r = rng('forms-digits');
        let asc = 0, fwb = 0, fwl = 0, mism = 0;
        for (let i = 0; i < 2000; i++) {
            const t = Array.from({ length: 12 }, function () { return r(2048) + 1; }).join(' ');
            const a = sg.scan(t).hit, f = sg.scan(digits.fullwidth(t));
            if (a) asc++;
            if (f.hit) fwb++;
            if (f.lock || sg.scan('wallet ' + digits.arabic(t)).lock) fwl++;
            if (a !== f.hit || a !== sg.scan(digits.arabic(t)).hit) mism++;
        }
        console.log('   random 12 lists: ASCII block ' + asc + '/2000, fullwidth block ' + fwb + ', locks ' + fwl + ', reading differs ' + mism);
        assert.strictEqual(fwl, 0); assert.strictEqual(mism, 0);
        const cjk = ['\u4eca\u65e5\u306f', '\u30d3\u30c3\u30c8\u30b3\u30a4\u30f3', '\u4fa1\u683c', '\u6bd4\u7279\u5e01', '\u4eca\u5929', '\uc548\ub155\ud558\uc138\uc694'];
        for (let i = 0; i < 500; i++) {
            relay(Array.from({ length: 14 }, function () { return cjk[r(cjk.length)] + digits.fullwidth(String(r(2048) + 1)); }).join('\u3000'), 'CJK + fullwidth numbers ' + i);
            relay(digits.fullwidth('2026') + '\u5e74' + digits.fullwidth(String(r(12) + 1)) + '\u6708\u3000\u4fa1\u683c' + digits.fullwidth(String(r(2000))) + '\u5186', 'fullwidth date/price ' + i);
        }
        relay(fw('gm everyone, my wallet has 2100 sats and 12 friends joined today'), 'fullwidth English');
        // Clock times keep their old rate (2-digit padding is not read).
        let clock = 0;
        for (let i = 0; i < 2000; i++) if (sg.scan(Array.from({ length: 6 }, function () { return String(r(24)).padStart(2, '0') + ':' + String(r(60)).padStart(2, '0'); }).join(' ')).hit) clock++;
        assert.ok(clock < 20, 'clock times ' + clock);
    });

    // ---- Gap 2
    await test('gap 2: more hex forms of a phrase: 0x bytes, \\x bytes, fullwidth hex lock; slash, pipe, semicolon block', function () {
        const hex = function (t) { return Buffer.from(t, 'utf8').toString('hex'); };
        SIZES.forEach(function (n) {
            const h = hex(phrase(n, 4).join(' '));
            hitLock(h.replace(/(..)/g, '0x$1 ').trim(), true, n + ' 0x bytes spaced');
            hitLock(h.replace(/(..)/g, '0x$1, ').slice(0, -2) + ' ', true, n + ' 0x bytes comma-space');
            hitLock('0x' + h, false, n + ' 0x run together');
            hitLock(h.replace(/(..)/g, '\\x$1'), true, n + ' \\x escapes');
            hitLock(fw(h.replace(/(..)/g, '$1 ').trim()), true, n + ' fullwidth spaced hex');
            ['/', '|', ';'].forEach(function (sep) { hitLock(h.replace(/(..)/g, '$1' + sep).slice(0, -1), false, n + ' joined by ' + sep); });
            const i1 = phrase(n, 4).map(function (w) { return W.indexOf(w) + 1; }).join(' ');
            hitLock(hex(i1).replace(/(..)/g, '0x$1 ').trim(), false, n + ' 0x hex of an index list');
            hitLock('seed phrase ' + hex(i1).replace(/(..)/g, '0x$1 ').trim(), true, n + ' 0x hex of an index list, labeled');
        });
    });
    await test('gap 2: a 64-hex key blocks (no lock) only with a key or strong seed label', function () {
        const kh = KEY.toString('hex');
        const forms = { run: kh, '0x': '0x' + kh, bytes: kh.replace(/(..)/g, '$1 ').trim(), colon: kh.replace(/(..)/g, '$1:').slice(0, -1), g4: kh.replace(/(.{4})/g, '$1 ').trim(), g8: kh.replace(/(.{8})/g, '$1 ').trim(), upper: kh.toUpperCase(), fullwidth: fw(kh) };
        const labels = ['private key: ', 'my privkey ', 'priv: ', 'Secret Key = ', 'PRIVATE KEY ', 'wif ', 'seed phrase entropy ', 'mnemonic '];
        Object.keys(forms).forEach(function (f) {
            labels.forEach(function (l) { hitLock(l + forms[f], false, f + ' with ' + l); });
            relay(forms[f], f + ' bare');
            ['txid: ', 'tx ', 'block hash ', 'sha256: ', 'server seed: ', 'seed ', 'hash of my wallet backup '].forEach(function (l) { relay(l + forms[f], f + ' with ' + l); });
        });
        // BIP39 entropy lengths (32 to 56 hex) count only with a strong label.
        [16, 20, 24, 28].forEach(function (b) {
            const h = KEY.subarray(0, b).toString('hex');
            hitLock('bip39 entropy ' + h, false, b + '-byte entropy, strong label');
            relay('private key ' + h, b + '-byte hex with key label is not a key length');
            relay('commit ' + h, b + '-byte hex');
        });
        // Labeled decimal lists are not hex.
        const r = rng('forms-dec');
        for (let i = 0; i < 300; i++) {
            const t = Array.from({ length: 12 }, function () { return r(2048) + 1; }).join(' ');
            assert.strictEqual(sg.scan('private key ' + t).hit, sg.scan(t).hit, 'decimal list with key label ' + i);
            assert.strictEqual(sg.scan('seed phrase ' + t).hit, sg.scan(t).hit, 'decimal list with strong label ' + i);
        }
    });
    await test('gap 2: random 64-hex (tx ids, hashes) never hit, with or without txid-like context', function () {
        const r = rng('forms-hex');
        let hits = 0;
        for (let i = 0; i < 3000; i++) {
            const h = Array.from({ length: 32 }, function () { return r(256).toString(16).padStart(2, '0'); }).join('');
            ['', 'txid: ', '0x', 'block ', 'server seed: ', 'seed '].forEach(function (p) { if (sg.scan(p + h).hit || client.scan(p + h.replace(/(..)/g, '$1 ')).hit) hits++; });
        }
        assert.strictEqual(hits, 0);
    });
    await test('gap 2: xprv family and WIF keys with a valid checksum lock; xpub, addresses and bad checksums relay', function () {
        ['0488ade4', '04358394', '049d7878', '04b2430c', '0295b005', '02aa7a99', '044a4e28', '045f18bc'].forEach(function (v) {
            const k = xkey(v, true);
            hitLock(k, true, k.slice(0, 4));
            hitLock('here: ' + k + ' thanks', true, k.slice(0, 4) + ' in a sentence');
            hitLock(k.slice(0, 50) + '\u200B' + k.slice(50), true, k.slice(0, 4) + ' split by ZWSP');
            hitLock(fw(k), true, k.slice(0, 4) + ' fullwidth');
            relay(k.slice(0, -1) + (k.slice(-1) === 'a' ? 'b' : 'a'), k.slice(0, 4) + ' bad checksum');
        });
        ['0488b21e', '04b24746', '043587cf'].forEach(function (v) { relay(xkey(v, false), 'public ' + v); });
        [[0x80, true], [0x80, false], [0xef, true], [0xef, false]].forEach(function (c) {
            const k = wif(c[0], c[1]);
            hitLock(k, true, 'WIF ' + k.charAt(0));
            hitLock('import ' + k + ' please', true, 'WIF ' + k.charAt(0) + ' in a sentence');
            relay(k.slice(0, -2) + (k.slice(-2) === 'zz' ? 'yy' : 'zz'), 'WIF ' + k.charAt(0) + ' bad checksum');
        });
        const r = rng('forms-b58');
        const rb = function (n) { return Buffer.from(Array.from({ length: n }, function () { return r(256); })); };
        for (let i = 0; i < 500; i++) {
            relay(b58c(Buffer.concat([Buffer.from([i % 2 ? 5 : 0]), rb(20)])), 'address ' + i);
            relay(b58c(Buffer.concat([Buffer.from('0488b21e', 'hex'), rb(9), rb(32), Buffer.from([2]), rb(32)])), 'xpub ' + i);
            relay('KL5'[r(3)] + Array.from({ length: 51 }, function () { return B58[r(58)]; }).join(''), 'random base58 ' + i);
        }
    });

    // ---- Gap 3
    await test('gap 3: words with positions or their own indexes lock', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 5);
            const idx = function (w) { return W.indexOf(w) + 1; };
            const forms = {
                'n word': P.map(function (w, i) { return (i + 1) + ' ' + w; }).join(' '),
                'word+n': P.map(function (w, i) { return w + (i + 1); }).join(' '),
                'word+n commas': P.map(function (w, i) { return w + (i + 1); }).join(', '),
                'n.word': P.map(function (w, i) { return (i + 1) + '.' + w; }).join(' '),
                'n.word lines': P.map(function (w, i) { return (i + 1) + '.' + w; }).join('\n'),
                'n)word': P.map(function (w, i) { return (i + 1) + ')' + w; }).join(' '),
                '#n word': P.map(function (w, i) { return '#' + (i + 1) + ' ' + w; }).join(' '),
                'word-n': P.map(function (w, i) { return w + '-' + (i + 1); }).join(' '),
                'word (idx)': P.map(function (w) { return w + ' (' + idx(w) + ')'; }).join(' '),
                'idx word': P.map(function (w) { return idx(w) + ' ' + w; }).join(' '),
                'word=idx': P.map(function (w) { return w + '=' + idx(w); }).join(' '),
                'idx:word 0-based': P.map(function (w) { return (idx(w) - 1) + ':' + w; }).join(' '),
                'fullwidth word+n': fw(P.map(function (w, i) { return w + (i + 1); }).join(' '))
            };
            Object.keys(forms).forEach(function (f) {
                hitLock(forms[f], true, n + ' ' + f);
                hitLock('hi ' + forms[f], true, n + ' ' + f + ' after a word');
            });
        });
    });
    await test('gap 3: half words half indexes, or alternating: only with a strong label, then lock', function () {
        SIZES.forEach(function (n) {
            const P = phrase(n, 6);
            const half = P.slice(0, n / 2).join(' ') + ' ' + P.slice(n / 2).map(function (w) { return W.indexOf(w) + 1; }).join(' ');
            const alt = P.map(function (w, i) { return i % 2 ? String(W.indexOf(w) + 1) : w; }).join(' ');
            [['half', half], ['alternating', alt]].forEach(function (c) {
                STRONG.forEach(function (s) { hitLock(s + ': ' + c[1], true, n + ' ' + c[0] + ' ' + s); });
                // A 24-word half has 12 written-out words in a row, which is a
                // written-out seed on its own (locks without any label).
                if (c[0] === 'half' && n / 2 >= 12) return;
                WEAK.forEach(function (s) { both(s + ' ' + c[1]).forEach(function (r) { assert.strictEqual(r.lock, false, n + ' ' + c[0] + ' weak ' + s); }); });
            });
        });
    });
    await test('gap 3: item lists, stats, leaderboards and tags with numbers do not hit through the mixed reading', function () {
        const r = rng('forms-mixed');
        const nouns = W.filter(function (w) { return w.length >= 4; });
        let stats = 0, statsWeak = 0, items = 0, tags = 0, board = 0;
        for (let i = 0; i < 3000; i++) {
            const st = Array.from({ length: 6 }, function () { return nouns[r(nouns.length)] + ' ' + (r(2048) + 1); }).join(' ');
            if (sg.scan(st).hit) stats++;
            if (sg.scan('my wallet ' + st).lock) statsWeak++;
            if (sg.scan(Array.from({ length: 6 }, function () { return nouns[r(nouns.length)] + ' ' + (r(20) + 1); }).join(' ')).hit) items++;
            if (sg.scan(Array.from({ length: 11 }, function () { return nouns[r(nouns.length)] + (r(9) + 1); }).join(' ')).hit) tags++;
            if (sg.scan(Array.from({ length: 12 }, function (_, k) { return (k + 1) + '. ' + nouns[r(nouns.length)] + ' ' + (r(2000) + 1); }).join('\n')).hit) board++;
        }
        console.log('   mixed innocent: stats ' + stats + '/3000, stats+wallet locks ' + statsWeak + ', items ' + items + ', tags ' + tags + ', scored leaderboards ' + board);
        assert.strictEqual(stats, 0); assert.strictEqual(statsWeak, 0); assert.strictEqual(items, 0); assert.strictEqual(tags, 0); assert.strictEqual(board, 0);
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    if (failed) process.exitCode = 1;
})();
