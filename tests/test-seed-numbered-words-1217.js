'use strict';
// Rufus approved Dec 17: numbered word lists ("1) name") and
// "word qty" lists whose names are list words lock only when the words pass
// the BIP39 checksum or the message has a strong label. Otherwise block only.
const assert = require('assert');
const crypto = require('crypto');
const sg = require('../functions/src/seedGuard');
const client = require('../seed-guard.js');
const W = sg.words();
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('OK ' + name); passed++; } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message || e)); failed++; } }
function phrase(n, salt) {
    const bytes = crypto.createHash('sha256').update('nw-' + n + '-' + salt).digest().subarray(0, n * 4 / 3);
    const h = crypto.createHash('sha256').update(bytes).digest();
    const bits = Array.from(bytes).map(b => b.toString(2).padStart(8, '0')).join('') + Array.from(h).map(b => b.toString(2).padStart(8, '0')).join('').slice(0, n / 3);
    const out = []; for (let i = 0; i < bits.length; i += 11) out.push(W[parseInt(bits.slice(i, i + 11), 2)]);
    return out;
}
function rng(seed) { let s = crypto.createHash('sha256').update(seed).digest(), i = 0; return m => { if (i >= 30) { s = crypto.createHash('sha256').update(s).digest(); i = 0; } const v = s.readUInt16BE(i) % m; i += 2; return v; }; }
const both = t => [sg.scan(t), client.scan(t)];
const nouns = W.filter(w => w.length >= 4);

test('real seeds written as numbered or "word qty" lists still lock', function () {
    [12, 15, 18, 21, 24].forEach(function (n) {
        const P = phrase(n, 1);
        [P.map((w, i) => (i + 1) + ') ' + w).join('\n'), P.map((w, i) => (i + 1) + '. ' + w).join(' '),
         P.map((w, i) => w + ' ' + (i % 9 + 1)).join(', '), P.map(w => w + ' (' + (W.indexOf(w) + 1) + ')').join(' ')].forEach(function (t, k) {
            both(t).forEach(r => { assert.strictEqual(r.hit, true); assert.strictEqual(r.lock, true, n + ' form ' + k); });
        });
    });
});
test('random numbered / qty lists of list words: block, lock only on a valid checksum or strong label', function () {
    const r = rng('nw-rand');
    const shapes = {
        'n) name': () => Array.from({ length: 12 }, (_, i) => (i + 1) + ') ' + nouns[r(nouns.length)]).join('\n'),
        'n) name score': () => Array.from({ length: 12 }, (_, i) => (i + 1) + ') ' + nouns[r(nouns.length)] + ' ' + (r(99) + 1)).join('\n'),
        'word qty': () => Array.from({ length: 12 }, () => nouns[r(nouns.length)] + ' ' + (r(20) + 1)).join(', '),
        'qty word': () => Array.from({ length: 12 }, () => (r(20) + 1) + ' ' + nouns[r(nouns.length)]).join(', ')
    };
    Object.keys(shapes).forEach(function (k) {
        let b = 0, l = 0, cs = 0, lab = 0;
        for (let i = 0; i < 3000; i++) {
            const t = shapes[k]();
            const s = sg.scan(t);
            if (s.hit) b++;
            if (s.lock) l++;
            if (sg.validChecksum(t.match(/[a-z]+/g).filter(w => W.includes(w)))) cs++;
            if (sg.scan('my recovery phrase\n' + t).lock) lab++;
        }
        console.log('   ' + k + ': block ' + b + '/3000, lock ' + l + ', checksum-valid ' + cs + ', lock with strong label ' + lab);
        assert.strictEqual(b, 3000, k + ' still blocks');
        assert.strictEqual(l, cs, k + ' locks exactly the checksum-valid lists');
        assert.strictEqual(lab, 3000, k + ' locks with a strong label');
    });
});
test('plain 12 list words without numbers are unchanged (lock)', function () {
    const r = rng('nw-plain');
    for (let i = 0; i < 50; i++) {
        const t = Array.from({ length: 12 }, () => nouns[r(nouns.length)]).join('\n');
        both(t).forEach(x => assert.strictEqual(x.lock, true));
    }
});
// #487 table expectation: SEP_numbered ("1. word" form of test list P) is now
// BLOCK-ONLY, not DELETE+LOCK. P is the checksum-INVALID test list, so under
// the numbered-words rule it blocks (relay blocked, nobody locked). A
// checksum-valid numbered seed still locks.
test('#487 SEP_numbered: checksum-invalid numbered test list P blocks, does not lock', function () {
    const P = [57, 311, 902, 1440, 77, 1203, 1888, 420, 1650, 233, 1090, 760].map(function (i) { return W[i]; });
    assert.strictEqual(sg.validChecksum(P), false, 'test list P fails the checksum');
    both(P.map(function (w, i) { return (i + 1) + '. ' + w; }).join(' ')).forEach(function (r) {
        assert.strictEqual(r.hit, true, 'SEP_numbered still blocks');
        assert.strictEqual(r.lock, false, 'SEP_numbered no longer locks');
    });
});
console.log(passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
