// QA staging findings on #487 (Dec 16): separator and inside-word combinations,
// blanks inside words, markdown splices, and a phrase split across a reply
// quote and the text. Test phrase: 12 distinct list words, not a real wallet.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sg = require('../functions/src/seedGuard');
const client = require('../seed-guard.js');
const mirror = require('../functions/src/chatTelegramMirror');
const accountLock = require('../functions/src/accountLock');
const root = path.join(__dirname, '..');
const P = sg.words().filter(function (w, i) { return i % 170 === 5; }).slice(0, 12);
let passed = 0, failed = 0;
function test(name, fn) {
    return Promise.resolve().then(fn).then(function () { console.log('OK ' + name); passed++; },
        function (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; });
}
function inside(w, ch) { return w[0] + ch + w.slice(1); }
function phrase(sep, ch) { return P.map(function (w) { return ch ? inside(w, ch) : w; }).join(sep); }
const cp = function (n) { return String.fromCodePoint(n); };
const SEPS = { space: [0x20], zw: [0x200B, 0x200C, 0x2060, 0xFEFF], blank: [0x3164, 0x115F, 0x2800, 0x00A0], other: [0xFE0F, 0x206A, 0x034F, 0x00AD] };
const INS = { none: [0], zw: [0x200B, 0x200C, 0x2060, 0xFEFF], blank: [0x3164, 0x115F, 0x2800, 0x00A0], other: [0xFE0F, 0x206A, 0x034F, 0x00AD] };

(async function () {
    await test('copies identical', function () {
        assert.strictEqual(fs.readFileSync(path.join(root, 'seed-guard.js'), 'utf8'), fs.readFileSync(path.join(root, 'functions/src/seedGuard.js'), 'utf8'));
    });

    await test('grid: every separator class x inside-word class is a hit, server and client', function () {
        let n = 0;
        Object.keys(SEPS).forEach(function (s) {
            SEPS[s].forEach(function (sc) {
                Object.keys(INS).forEach(function (k) {
                    INS[k].forEach(function (ic) {
                        const txt = phrase(cp(sc), ic ? cp(ic) : '');
                        const tag = s + ' U+' + sc.toString(16) + ' between, ' + k + (ic ? ' U+' + ic.toString(16) : '') + ' inside';
                        assert.ok(sg.hasSeedPhrase(txt), 'server ' + tag);
                        assert.ok(client.hasSeedPhrase(txt), 'client ' + tag);
                        n++;
                    });
                });
            });
        });
        assert.strictEqual(n, 169);
    });

    await test('QA MX: ZWSP between words plus Hangul filler inside words, chat and GGs guard and mirror', function () {
        [0x200B, 0x200C, 0x2060, 0xFEFF].forEach(function (sep) {
            [0x3164, 0x115F, 0x1160, 0xFFA0].forEach(function (inn) {
                const txt = phrase(cp(sep), cp(inn));
                assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.global_chat).hits.length > 0, 'chat guard');
                assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.announcements).hits.length > 0, 'GGs guard');
                assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: txt } }).forward, false, 'chat mirror');
                assert.strictEqual(mirror.decideMirror({ collection: 'announcements', data: { uid: 'nacho', name: 'Nacho', text: txt } }).forward, false, 'GGs mirror');
            });
        });
    });

    await test('braille blank and NBSP inside words: guard hits like the mirror', function () {
        [0x2800, 0x00A0, 0x2003, 0x202F].forEach(function (inn) {
            const txt = phrase(' ', cp(inn));
            assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.global_chat).hits.length > 0, 'chat U+' + inn.toString(16));
            assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.announcements).hits.length > 0, 'GGs U+' + inn.toString(16));
            assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: txt } }).forward, false, 'mirror');
        });
    });

    await test('markdown splice inside words: guard hits like the mirror', function () {
        const txt = P.map(function (w) { return inside(w, '[x](https://bitcoineducation.quest)'); }).join(' ');
        assert.ok(sg.hasSeedPhrase(txt), 'detector');
        assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.announcements).hits.length > 0, 'GGs guard');
        assert.strictEqual(mirror.decideMirror({ collection: 'announcements', data: { uid: 'nacho', name: 'Nacho', text: txt } }).forward, false, 'mirror');
        const ticks = P.map(function (w) { return inside(w, '\u0060'); }).join(' ');
        assert.ok(sg.hasSeedPhrase(ticks), 'backticks');
    });

    await test('seed words run together with no separator are a hit', function () {
        assert.ok(sg.hasSeedPhrase(P.join('')));
        assert.ok(client.hasSeedPhrase(P.join('')));
    });

    await test('phrase split across replyToText and text: guard hits on both fields, both orders', function () {
        const a = P.slice(0, 6).join(' '), b = P.slice(6).join(' ');
        const f = accountLock.SCAN_FIELDS.global_chat;
        const h1 = accountLock.scanFields({ text: b, replyTo: 'orig0001', replyToText: a }, f).hits;
        assert.ok(h1.indexOf('text') !== -1 && h1.indexOf('replyToText') !== -1, 'quote then text');
        const h2 = accountLock.scanFields({ text: a, replyTo: 'orig0001', replyToText: b }, f).hits;
        assert.ok(h2.indexOf('text') !== -1 && h2.indexOf('replyToText') !== -1, 'text then quote');
        // harmless reply to a harmless quote stays clean
        assert.strictEqual(accountLock.scanFields({ text: 'nice one, thanks', replyTo: 'orig0001', replyToText: 'gm everyone, have a good day' }, f).hits.length, 0);
        // halves that do not add up to a phrase stay clean
        assert.strictEqual(accountLock.scanFields({ text: 'see you later', replyTo: 'orig0001', replyToText: P.slice(0, 4).join(' ') }, f).hits.length, 0);
    });

    await test('false positives stay clear', function () {
        const ok = [
            '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} family day at the park',
            '\u2764\uFE0F love this \u{1F44D}\u{1F3FD} nice',
            '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} scotland',
            'caf\u00E9 r\u00E9sum\u00E9 na\u00EFve jalape\u00F1o Zo\u00EB',
            'My wallet can hold any amount, and the ability to send value across the world is what I love about bitcoin.',
            'Please abandon the old idea that you must trust a bank. The ability to verify is the point.',
            'hello\u00A0there friends, see\u00A0you soon in the chat with everyone here today',
            'Today\u2800we\u2800talked\u2800about\u2800lightning\u2800channels\u2800and\u2800fees\u2800with\u2800the\u2800group.',
            'check [the guide](https://bitcoineducation.quest/guide) for more on wallets and backups',
            'youcanhaveallthetimeintheworldbutyouwillnevergetthisdayback',
            'pneumonoultramicroscopicsilicovolcanoconiosis antidisestablishmentarianism floccinaucinihilipilification',
        ];
        ok.forEach(function (t) {
            assert.ok(!sg.hasSeedPhrase(t), 'server ' + t.slice(0, 20));
            assert.ok(!client.hasSeedPhrase(t), 'client ' + t.slice(0, 20));
        });
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
