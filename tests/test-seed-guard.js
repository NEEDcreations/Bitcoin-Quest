#!/usr/bin/env node
'use strict';
// Seed phrase guard: shared detector, browser block, and send-path wiring.
// Positives use published BIP39 test-vector style phrases only (never a funded seed).
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = function (f) { return fs.readFileSync(path.join(root, f), 'utf8'); };
const guard = require(path.join(root, 'seed-guard.js'));

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}

// Trezor python-mnemonic vectors (public test data).
const V12 = 'scheme spot photo card baby mountain device kick cradle pact join borrow';
const V12B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const V24 = 'void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold';
const V24B = 'beyond stage sleep clip because twist token leaf atom beauty genius food business side grid unable middle armed observe pair crouch tonight away coconut';

test('browser and server copies are byte-identical', function () {
    assert.strictEqual(read('seed-guard.js'), read('functions/src/seedGuard.js'));
});

test('word list is the official BIP39 English list (2048 words)', function () {
    const words = guard.words();
    assert.strictEqual(words.length, 2048);
    assert.strictEqual(guard.WORD_COUNT, 2048);
    const digest = crypto.createHash('sha256').update(words.join('\n') + '\n').digest('hex');
    assert.strictEqual(digest, '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
    assert.deepStrictEqual(words, require(path.join(root, 'functions/src/bip39-en.json')));
});

test('word list is vendored, never fetched', function () {
    const src = read('seed-guard.js');
    assert.ok(!/fetch\(|XMLHttpRequest|import\(|https?:\/\//.test(src));
});

function words(s) { return s.split(' '); }
const positives = {
    '12 words': V12,
    '12 words (repeats allowed)': V12B,
    '24 words': V24,
    '24 words (b)': V24B,
    '15 words': words(V24).slice(0, 15).join(' '),
    '18 words': words(V24).slice(0, 18).join(' '),
    '21 words': words(V24).slice(0, 21).join(' '),
    'numbered "1. word"': words(V12).map(function (w, i) { return (i + 1) + '. ' + w; }).join(' '),
    'numbered "1) word" on new lines': words(V24).map(function (w, i) { return (i + 1) + ') ' + w; }).join('\n'),
    'numbered "#1 word"': words(V12).map(function (w, i) { return '#' + (i + 1) + ' ' + w; }).join(' '),
    'glued numbers "1abandon"': words(V12).map(function (w, i) { return (i + 1) + w; }).join(' '),
    'commas': words(V12).join(', '),
    'newlines': words(V12).join('\n'),
    'tabs and extra spaces': words(V12).join(' \t  '),
    'upper case': V12.toUpperCase(),
    'mixed case': words(V12).map(function (w, i) { return i % 2 ? w.toUpperCase() : w; }).join(' '),
    'hyphens': words(V12).join('-'),
    'pipes': words(V12).join(' | '),
    'wrapped in a sentence': 'hey can you check my wallet? ' + V12 + ' thanks!!',
    'four-letter abbreviations': words(V12).map(function (w) { return w.slice(0, 4); }).join(' '),
    'one typo (bad checksum)': V12.replace('mountain', 'mountian'),
    'two typos': V12.replace('mountain', 'mountian').replace('cradle', 'cradel'),
    'zero-width spaces inside words': V12.replace('photo', 'ph\u200Boto').replace('device', 'dev\u200Dice'),
    'Cyrillic look-alike letters': V12.replace('card', 'c\u0430rd').replace('pact', 'p\u0430ct'),
    'last word swapped (checksum fails)': V12.replace('borrow', 'zoo'),
};
Object.keys(positives).forEach(function (name) {
    test('blocks: ' + name, function () {
        const r = guard.scan(positives[name]);
        assert.strictEqual(r.hit, true, JSON.stringify(r));
        assert.ok(r.wordCount >= 12);
    });
});

test('24-word run reports 24 words', function () {
    assert.strictEqual(guard.scan(V24).wordCount, 24);
});

const negatives = {
    'empty': '',
    'short': 'gm',
    '11 seed words': words(V12).slice(0, 11).join(' '),
    'two 6-word halves split by a sentence': words(V12).slice(0, 6).join(' ') + '. I think that is it. ' + words(V12).slice(6).join(' '),
    'normal chat': 'hey everyone, good morning! has anyone figured out the cipher puzzle for today yet? I am stuck on the third clue',
    'seed safety advice': 'I bought a new hardware wallet today and wrote my seed down on steel, never share your seed with anybody folks',
    'long English': 'the quick brown fox jumps over the lazy dog again and again while the cat watches from the window above the garden and the birds sing',
    'bitcoin talk': 'stack sats, run a node, verify do not trust. the halving is coming and the hash rate keeps going up every single month this year',
    'repeated word spam': new Array(30).fill('bacon').join(' '),
    'repeated pair spam': new Array(15).fill('moon lambo').join(' '),
    'numbers only': '1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24',
    'blocked placeholder': guard.BLOCKED_TEXT,
    'long chat message (500 chars)': ('Just finished the Lightning module and honestly it clicked for me this time. ' +
        'Channels, liquidity, routing fees, all of it. Going to open my first channel this weekend with a small amount ' +
        'and see how it goes. If anyone has tips on picking a good peer let me know! Also the raid boss today was brutal, ' +
        'our faction barely made a dent. We need more people answering trivia in the evening. Who is up for a push ' +
        'tonight around 8 eastern? Bring friends, bring snacks, and remember to claim your daily spin first.'),
};
Object.keys(negatives).forEach(function (name) {
    test('allows: ' + name, function () {
        assert.strictEqual(guard.scan(negatives[name]).hit, false);
    });
});

test('long content corpus has no false positives', function () {
    let n = 0;
    let hits = 0;
    function chk(s) { n++; if (guard.hasSeedPhrase(s)) hits++; }
    function walk(v) {
        if (typeof v === 'string') { if (v.length >= 36) v.split(/\n\n+/).forEach(chk); }
        else if (v && typeof v === 'object') Object.keys(v).forEach(function (k) { walk(v[k]); });
    }
    fs.readdirSync(path.join(root, 'data')).filter(function (f) { return /\.json$/.test(f); }).slice(0, 400).forEach(function (f) {
        try { walk(JSON.parse(read('data/' + f))); } catch (e) { /* non-JSON data file */ }
    });
    assert.ok(n > 1000, 'corpus too small: ' + n);
    assert.strictEqual(hits, 0);
});

test('anyField checks only the named string fields', function () {
    assert.strictEqual(guard.anyField({ text: 'hi', caption: V12 }, ['text', 'caption']), true);
    assert.strictEqual(guard.anyField({ text: 'hi', other: V12 }, ['text', 'caption']), false);
    assert.strictEqual(guard.anyField(null, ['text']), false);
});

test('scan result never carries the words', function () {
    const r = guard.scan(V12);
    assert.deepStrictEqual(Object.keys(r).sort(), ['hit', 'lock', 'wordCount']);
});

// ---- Red Team #452 follow-up: breaks, lookalikes, letter spacing, base64, window
const w12 = words(V12);
const evasionPositives = {
    'one break word inside the run': w12.slice(0, 6).concat(['hello'], w12.slice(6)).join(' '),
    'two breaks (number + word) inside the run': w12.slice(0, 4).concat(['1234'], w12.slice(4, 8), ['and'], w12.slice(8)).join(' '),
    'Armenian look-alike o': V12.replace('spot', 'sp\u0585t'),
    'combining accent': V12.replace('photo', 'pho\u0301to'),
    'letter-spaced words': w12.map(function (x) { return x.split('').join(' '); }).join('   '),
    'base64 of the phrase': Buffer.from(V12).toString('base64'),
    'base64url of the phrase': Buffer.from(V12).toString('base64url'),
};
Object.keys(evasionPositives).forEach(function (name) {
    test('blocks: ' + name, function () { assert.strictEqual(guard.scan(evasionPositives[name]).hit, true); });
});
test('allows: three break words inside the run', function () {
    assert.strictEqual(guard.scan(w12.slice(0, 3).concat(['lol'], w12.slice(3, 6), ['guys'], w12.slice(6, 9), ['folks'], w12.slice(9)).join(' ')).hit, false);
});
test('non-English BIP39 gap is documented in code', function () {
    assert.ok(/only the English BIP39 list is checked/.test(read('seed-guard.js')));
});
test('cross-message window: 6 + 6 within 2 minutes is a hit, after 2 minutes is not', function () {
    const a = guard.seedTokens(guard.tokenStream(w12.slice(0, 6).join(' ')));
    const b = guard.seedTokens(guard.tokenStream(w12.slice(6).join(' ')));
    assert.strictEqual(guard.windowHit([{ at: 0, stream: a }, { at: 60000, stream: b }]).hit, true);
    assert.strictEqual(guard.windowHit([{ at: 0, stream: a }, { at: 3 * 60000, stream: b }]).hit, false);
    assert.strictEqual(guard.windowHit([{ at: 0, stream: a }]).hit, false);
    assert.ok(JSON.stringify(a).indexOf('scheme') === -1, 'fingerprints only');
});
// ---- Dec 9 fix round (N1, N2, 4x3 split, push previews)
function win(msgs, gap) {
    return guard.windowHit(msgs.map(function (m, k) { return { at: k * (gap || 15000), stream: guard.seedTokens(guard.tokenStream(m)) }; }));
}
test('N2: ordinary chat across 3 messages is not a window hit (Red Team example)', function () {
    assert.strictEqual(win(['gm everyone, hope you all have a good day', 'thanks, you too! did you see the new quiz about wallets?', 'yes I did, the one about backup and recovery was really good']).hit, false);
});
test('N2: plain words between the halves end the run; a run must cross the message boundary', function () {
    assert.strictEqual(win([w12.slice(0, 6).join(' ') + ' hmm lol brb', w12.slice(6).join(' ')]).hit, false, '3+ plain words after the first half');
    assert.strictEqual(win([w12.slice(0, 6).join(' '), 'hmm lol ok, ' + w12.slice(6).join(' ')]).hit, false, '3+ plain words before the second half');
    assert.strictEqual(win([w12.slice(0, 6).join(' '), w12.slice(6).join(' ')]).hit, true);
    assert.strictEqual(win([w12.slice(0, 6).join(' ') + ' ok', w12.slice(6).join(' ')]).hit, true, 'one plain word is a tolerated break');
});
test('N2: near-miss typos do not count in the window (exact list words only)', function () {
    const typo = w12.slice(6).map(function (x, i) { return i < 3 ? x + 'x' : x; }).join(' ');
    assert.strictEqual(win([w12.slice(0, 6).join(' '), typo]).hit, false);
});
// words of 4 letters with a unique prefix or shorter than 4 letters have no near-miss form
function missWord(x) {
    for (let k = x.length - 1; k >= 0; k--) {
        const y = x.slice(0, k) + x.slice(k + 1);
        if (guard.tokenStream(y)[0].c === 1) return y;
    }
    throw new Error('no near-miss form for ' + x);
}
test('R1: a split phrase with one near-miss word is a hit, two near-misses is not', function () {
    function typo(words, idx) { return words.map(function (x, i) { return idx.indexOf(i) !== -1 ? missWord(x) : x; }); }
    // the damaged words must be near-misses (code 1), not exact words and not plain words
    typo(w12, [2, 8]).forEach(function (x, i) {
        assert.strictEqual(guard.tokenStream(x)[0].c, (i === 2 || i === 8) ? 1 : 2);
    });
    [0, 2, 5, 6, 8, 11].forEach(function (i) {
        const w = typo(w12, [i]);
        assert.strictEqual(win([w.slice(0, 6).join(' '), w.slice(6).join(' ')]).hit, true, 'one near-miss at ' + i);
    });
    assert.strictEqual(win([typo(w12, [2]).slice(0, 6).join(' '), w12.slice(6).join(' ')]).hit, true, 'typo in the first half only');
    assert.strictEqual(win([typo(w12, [2, 8]).slice(0, 6).join(' '), typo(w12, [2, 8]).slice(6).join(' ')]).hit, false, 'two near-misses, one per half');
    assert.strictEqual(win([typo(w12, [0, 2]).slice(0, 6).join(' '), w12.slice(6).join(' ')]).hit, false, 'two near-misses in one half');
    assert.strictEqual(win([typo(w12, [0, 11]).slice(0, 6).join(' '), typo(w12, [0, 11]).slice(6).join(' ')]).hit, false, 'two near-misses at the ends');
    const three = typo(w12, [2, 5, 11]);
    assert.strictEqual(win([three.slice(0, 6).join(' '), three.slice(6).join(' ')]).hit, false, 'three near-misses');
    // a 4 x 3 split with one typo still counts
    const one = typo(w12, [8]);
    assert.strictEqual(win([0, 3, 6, 9].map(function (i) { return one.slice(i, i + 3).join(' '); })).hit, true, '4 x 3 with one near-miss');
});
test('R1: a near-miss is a shape code only (1); no words in the window record, and it round-trips', function () {
    const w = w12.slice(0, 5).concat([missWord(w12[5])]);
    const sh = guard.seedTokens(guard.tokenStream(w.join(' ')));
    const enc = guard.encodeShape(sh);
    assert.strictEqual(enc, '222221');
    assert.deepStrictEqual(guard.decodeShape(enc).map(function (t) { return t.c; }), [2, 2, 2, 2, 2, 1]);
    assert.ok(JSON.stringify(sh).indexOf(missWord(w12[5])) === -1 && JSON.stringify(sh).indexOf(w12[0]) === -1, 'codes only');
});
test('R1: a near-miss does not change listRun (push preview guard counts exact words)', function () {
    assert.strictEqual(guard.listRun(w12.slice(0, 5).concat([missWord(w12[5])]).join(' ')), 5);
});
test('R1: a near-miss in ordinary chat is still not a window hit', function () {
    assert.strictEqual(win(['gm everyone, hope you all have a good day', missWord(w12[5]) + ' ' + w12[4] + ' and thanks for the quiz tips', 'yes the wallet backup quiz was good']).hit, false);
});
// #452 N14: R1 made a typo block the start of a run, so a 24-word phrase with 2+ typos
// lost detection. A near-miss word may now start a run (one per run still).
test('N14: 24 words split 12/12 with two near-misses is a hit, for every pair of damaged words', function () {
    const w24 = words(V24);
    const damaged = w24.map(function (x) { try { return missWord(x); } catch (e) { return null; } });
    let n = 0;
    for (let i = 0; i < 24; i++) for (let j = i + 1; j < 24; j++) {
        if (!damaged[i] || !damaged[j]) continue;
        const w = w24.map(function (x, k) { return (k === i || k === j) ? damaged[k] : x; });
        assert.strictEqual(win([w.slice(0, 12).join(' '), w.slice(12).join(' ')]).hit, true, 'near-misses at ' + i + ' and ' + j);
        n++;
    }
    assert.ok(n > 150, 'pairs tried: ' + n);
    // a typo at the very start of the second half, and at the very end of the first half
    const w = w24.map(function (x, k) { return (k === 11 || k === 13) ? damaged[k] : x; });
    assert.ok(damaged[11] && damaged[13]);
    assert.strictEqual(win([w.slice(0, 12).join(' '), w.slice(12).join(' ')]).hit, true);
});
test('N14: WINDOW_TYPOS stays 1 in both copies of the detector', function () {
    assert.ok(/WINDOW_TYPOS = 1;/.test(read('seed-guard.js')) && /WINDOW_TYPOS = 1;/.test(read('functions/src/seedGuard.js')));
});
test('N14: 12-word behavior is unchanged: one near-miss is a hit, two are not (other tests above), and ordinary chat is not', function () {
    const pairs = [[0, 2], [5, 6], [8, 11]];
    pairs.forEach(function (p) {
        const w = w12.map(function (x, k) { return p.indexOf(k) !== -1 ? missWord(x) : x; });
        assert.strictEqual(win([w.slice(0, 6).join(' '), w.slice(6).join(' ')]).hit, false, 'two near-misses in 12 words: ' + p);
    });
    assert.strictEqual(win(['gm everyone, hope you all have a good day', missWord(w12[5]) + ' ' + missWord(w12[2]) + ' thanks for the quiz tips', 'yes the wallet backup quiz was good']).hit, false);
});
test('4 x 3 split is a hit (window is 4 messages); 6 x 2 is a documented gap', function () {
    assert.strictEqual(guard.WINDOW_MSGS, 4);
    assert.strictEqual(win([0, 3, 6, 9].map(function (i) { return w12.slice(i, i + 3).join(' '); })).hit, true);
    const r = win([0, 3, 6, 9].map(function (i) { return w12.slice(i, i + 3).join(' '); }));
    assert.deepStrictEqual(r.msgs, [0, 1, 2, 3]);
});
test('window hit reports only the messages the run covers', function () {
    const r = win(['gm, hmm lol', w12.slice(0, 6).join(' '), w12.slice(6).join(' ')]);
    assert.strictEqual(r.hit, true);
    assert.deepStrictEqual(r.msgs, [1, 2]);
});
test('N1: window shape codes hold no words and no word hashes, and round-trip', function () {
    const sh = guard.seedTokens(guard.tokenStream(V12 + ' scheme'));
    const enc = guard.encodeShape(sh);
    assert.ok(/^[023]+$/.test(enc), enc);
    assert.strictEqual(enc, '2222222222223');
    assert.deepStrictEqual(guard.decodeShape(enc).map(function (t) { return t.c; }), sh.map(function (t) { return t.c; }));
    assert.ok(!/fingerprint|FP_KEY|createHmac/.test(read('seed-guard.js')), 'no keyed word hashes left');
});
test('repeated words across a window do not make a phrase (distinct check)', function () {
    assert.strictEqual(win(['bacon bacon bacon bacon bacon bacon', 'bacon bacon bacon bacon bacon bacon']).hit, false);
});
test('listRun: longest run of list words in one message (push preview guard)', function () {
    assert.strictEqual(guard.listRun(w12.slice(0, 6).join(' ')), 6);
    assert.ok(guard.listRun('gm stackers, who is raiding tonight?') < 6);
});
test('client: split 6 + 6 is stopped on the second message with the warning', function () {
    const p = fakePage();
    assert.strictEqual(p.win.bqSeedCheckOutgoing([w12.slice(0, 6).join(' ')]), false);
    assert.strictEqual(p.win.bqSeedCheckOutgoing([w12.slice(6).join(' ')]), true);
    const text = JSON.stringify(p.nodes.bqSeedNotice, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(text.indexOf('Never share your seed phrase with anyone') !== -1);
});
test('client: a plain list of 12 animal words is blocked before send with the warning', function () {
    const animals = 'cat dog horse lion tiger zebra whale wolf fox turtle bird fish';
    assert.strictEqual(guard.scan(animals).hit, true, 'all 12 are BIP39 words');
    const p = fakePage();
    assert.strictEqual(p.win.bqSeedCheckOutgoing([animals]), true);
    const text = JSON.stringify(p.nodes.bqSeedNotice, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(text.indexOf('Never share your seed phrase with anyone') !== -1);
});
test('client masks GIF/image captions and the DM inbox preview', function () {
    assert.ok(/formatChatText\(esc\(_gcSeedMask\(m\.caption\)\)/.test(read('global-chat.js')));
    assert.ok(/window\.bqSeedMask\(lastMsg\)/.test(read('messaging.js')));
});

test('user-facing messages', function () {
    assert.strictEqual(guard.BLOCKED_TEXT, '[blocked: possible seed phrase]');
    assert.ok(/Never share your seed phrase with anyone/.test(guard.WARNING));
    assert.ok(/staff will never ask for it/.test(guard.WARNING));
    assert.strictEqual(guard.LOCKED_TEXT, 'Your account is locked for your safety. Contact support at info.603btc@gmail.com.');
});

// ---- browser block (seed-guard.js + seed-guard-ui.js in a fake page)
function fakePage() {
    const nodes = {};
    function el(tag) {
        const node = {
            tagName: tag, style: {}, children: [], attrs: {}, listeners: {}, parentNode: null, textContent: '',
            setAttribute: function (k, v) { node.attrs[k] = v; },
            appendChild: function (c) { c.parentNode = node; node.children.push(c); if (c.id) nodes[c.id] = c; return c; },
            removeChild: function (c) { node.children = node.children.filter(function (x) { return x !== c; }); if (c.id) delete nodes[c.id]; },
            addEventListener: function (t, fn) { node.listeners[t] = fn; },
            focus: function () {},
        };
        return node;
    }
    const body = el('body');
    const document = {
        body: body, documentElement: body,
        createElement: el,
        getElementById: function (id) { return nodes[id] || null; },
    };
    const sandbox = { document: document, console: console, setTimeout: function () {} };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('seed-guard.js'), sandbox);
    vm.runInContext(read('seed-guard-ui.js'), sandbox);
    return { win: sandbox, nodes: nodes };
}

test('client: a seed phrase is stopped with the warning', function () {
    const p = fakePage();
    assert.strictEqual(p.win.bqSeedCheckOutgoing([V12]), true);
    const box = p.nodes.bqSeedNotice;
    assert.ok(box, 'warning shown');
    const text = JSON.stringify(box, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(text.indexOf('Never share your seed phrase with anyone') !== -1);
    assert.ok(text.indexOf('scheme spot') === -1, 'the warning never echoes the words');
});

test('client: normal text is sent', function () {
    const p = fakePage();
    assert.strictEqual(p.win.bqSeedCheckOutgoing(['gm everyone']), false);
    assert.ok(!p.nodes.bqSeedNotice);
});

test('client: a locked account cannot send anything', function () {
    const p = fakePage();
    p.win._bqAccountLocked = true;
    assert.strictEqual(p.win.bqSeedCheckOutgoing(['gm']), true);
    const text = JSON.stringify(p.nodes.bqSeedNotice, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(text.indexOf('Your account is locked for your safety') !== -1);
});

test('client: received seed text renders as the blocked line', function () {
    const p = fakePage();
    assert.strictEqual(p.win.bqSeedMask(V24), '[blocked: possible seed phrase]');
    assert.strictEqual(p.win.bqSeedMask('hello'), 'hello');
});

test('client: account_locked callable error flips the lock flag', function () {
    const p = fakePage();
    assert.strictEqual(p.win.bqNoteAccountLockedError({ details: { code: 'account_locked' } }), true);
    assert.strictEqual(p.win._bqAccountLocked, true);
});

// ---- every chat send path checks before writing
function body(src, startRe) {
    const m = startRe.exec(src);
    assert.ok(m, 'missing ' + startRe);
    return src.slice(m.index, m.index + 6000);
}
function checkedBeforeWrite(src, startRe, writeNeedle) {
    const b = body(src, startRe);
    const guardAt = b.indexOf('bqSeedCheckOutgoing(');
    const writeAt = b.indexOf(writeNeedle);
    assert.ok(guardAt !== -1, 'no guard in ' + startRe);
    assert.ok(writeAt === -1 || guardAt < writeAt, 'guard after write in ' + startRe);
}
test('DM send checks before writing', function () {
    checkedBeforeWrite(read('messaging.js'), /window\.sendDM = function/, ".collection('messages').add(");
});
test('global and faction chat send checks before writing', function () {
    const src = read('global-chat.js');
    checkedBeforeWrite(src, /window\.sendGlobalChat = function/, 'sendWithFreshUsername(');
    const b = body(src, /window\.sendGlobalChat = function/);
    assert.ok(b.indexOf('bqSeedCheckOutgoing(') < b.indexOf('window._chatPendingImage = null'), 'image caption checked before the pending image is cleared');
});
test('GIF and image captions check before writing', function () {
    const src = read('global-chat.js');
    checkedBeforeWrite(src, /window\.sendGifMessage = function/, '.add(');
    checkedBeforeWrite(src, /function sendImageMessage\(/, '.add(');
});
test('chat edit checks before writing', function () {
    checkedBeforeWrite(read('global-chat.js'), /window\.editChatMsg = function/, '.update(');
});
test('replies never copy a seed phrase into replyToText', function () {
    const src = read('global-chat.js');
    const copies = src.match(/replyToText\s*[:=]\s*[^,;}\n]+/g) || [];
    const fromOriginal = copies.filter(function (c) { return /_replyTo\.text|replyCopy\.text/.test(c); });
    assert.ok(fromOriginal.length >= 3);
    fromOriginal.forEach(function (c) { assert.ok(/bqSeedMask/.test(c), c); });
});
test('chat and DM bodies render through the mask', function () {
    assert.ok(/formatChatText\(esc\(_gcSeedMask\(m\.text/.test(read('global-chat.js')));
    assert.ok(/esc\(_gcSeedMask\(m\.replyToText/.test(read('global-chat.js')));
    assert.ok(/bqSeedMask\(m\.text\)/.test(read('messaging.js')));
});
test('forum, marketplace, notifications and bios check before writing', function () {
    checkedBeforeWrite(read('forum.js'), /window\.forumSubmitPost = async function/, "collection('forum_posts').add");
    checkedBeforeWrite(read('forum.js'), /window\.forumSubmitReply = async function/, "collection('forum_replies').add");
    checkedBeforeWrite(read('marketplace.js'), /window\.submitListing = function/, 'sendWithFreshUsername(');
    checkedBeforeWrite(read('marketplace.js'), /window\.sendMarketMessage = function/, "collection('marketplace_messages').add");
    checkedBeforeWrite(read('marketplace.js'), /window\.updateExistingListing = function/, "collection('marketplace').doc");
    checkedBeforeWrite(read('notifications.js'), /window\.sendNotification = async function/, "collection('notifications').add");
    checkedBeforeWrite(read('ranking.js'), /async function saveProfile\(/, "collection('users').doc");
    checkedBeforeWrite(read('ranking.js'), /window\.saveArtistProfile = function/, 'artistProfile: profile');
});
test('bundle ships the guard ahead of messaging', function () {
    const build = read('build.sh');
    const m = /SOURCES="([^"]+)"/.exec(build);
    const list = m[1].split(/\s+/);
    assert.ok(list.indexOf('seed-guard.js') !== -1 && list.indexOf('seed-guard-ui.js') !== -1);
    assert.ok(list.indexOf('seed-guard-ui.js') < list.indexOf('messaging.js'));
    const bundle = read('bundle.min.js');
    assert.ok(bundle.indexOf('[blocked: possible seed phrase]') !== -1, 'bundle rebuilt');
    assert.ok(bundle.indexOf('bqSeedCheckOutgoing') !== -1);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
