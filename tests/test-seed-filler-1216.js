// Blank-looking ignorables (Hangul fillers) between seed words. No Firebase.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sg = require('../functions/src/seedGuard');
const mirror = require('../functions/src/chatTelegramMirror');
const accountLock = require('../functions/src/accountLock');
const root = path.join(__dirname, '..');
const P = sg.words().slice(100, 112);
const FILLERS = [0x3164, 0x115F, 0x1160, 0xFFA0];
let passed = 0, failed = 0;
function test(name, fn) {
    return Promise.resolve().then(fn).then(function () { console.log('OK ' + name); passed++; },
        function (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; });
}
function between(cp) { return P.join(String.fromCodePoint(cp)); }
function inside(cp) { const ch = String.fromCodePoint(cp); return P.map(function (w) { return w[0] + ch + w.slice(1); }).join(' '); }

(async function () {
    await test('copies identical', function () {
        assert.strictEqual(fs.readFileSync(path.join(root, 'seed-guard.js'), 'utf8'), fs.readFileSync(path.join(root, 'functions/src/seedGuard.js'), 'utf8'));
    });
    await test('fillers between words are a hit in the detector', function () {
        FILLERS.forEach(function (cp) { assert.ok(sg.hasSeedPhrase(between(cp)), 'U+' + cp.toString(16)); });
        FILLERS.forEach(function (cp) { assert.ok(sg.hasSeedPhrase(inside(cp)), 'inside U+' + cp.toString(16)); });
        [0xFE0F, 0x206A, 0xFFF0, 0x1BCA0, 0x1D173].forEach(function (cp) { assert.ok(sg.hasSeedPhrase(inside(cp)), 'inside U+' + cp.toString(16)); });
    });
    await test('mirror skips fillers between words in chat and GGs', function () {
        FILLERS.forEach(function (cp) {
            const txt = between(cp);
            assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: txt } }).forward, false, 'chat U+' + cp.toString(16));
            assert.strictEqual(mirror.decideMirror({ collection: 'announcements', data: { uid: 'user_pat', name: 'Nacho', text: txt } }).forward, false, 'GGs U+' + cp.toString(16));
            assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.global_chat).hits.length > 0, 'guard');
        });
    });
    await test('emoji, accents and list words in prose stay allowed', function () {
        const ok = [
            '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} family day at the park',
            '\u2764\uFE0F love this \u{1F44D}\u{1F3FD} nice \u0031\uFE0F\u20E3',
            '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} scotland',
            'caf\u00E9 r\u00E9sum\u00E9 na\u00EFve jalape\u00F1o Zo\u00EB',
            'My wallet can hold any amount, and the ability to send value across the world is what I love about bitcoin.',
            'Please abandon the old idea that you must trust a bank. The ability to verify is the point.',
        ];
        ok.forEach(function (t) {
            assert.ok(!sg.hasSeedPhrase(t), t.slice(0, 20));
            assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: t } }).forward, true, t.slice(0, 20));
        });
    });
    await test('plain text unchanged', function () {
        assert.ok(sg.hasSeedPhrase(P.join(' ')));
        assert.ok(!sg.hasSeedPhrase('we went to the zoo and saw a lion and a bear today with my family'));
    });

    function loadWorker() {
        const dir = path.join(root, 'workers', 'chat-bridge');
        let src = fs.readFileSync(path.join(dir, 'worker.js'), 'utf8');
        src = src.replace(/^import (\w+) from '([^']+)';$/mg, function (m, name, rel) {
            return 'const ' + name + ' = require(' + JSON.stringify(path.join(dir, rel)) + ');';
        });
        src = src.replace('export default {', 'module.exports = {');
        const mod = { exports: {} };
        new Function('require', 'module', src)(require, mod);
        return mod.exports;
    }
    await test('Worker outbound refuses fillers between words', async function () {
        const worker = loadWorker();
        const calls = [];
        const real = global.fetch;
        global.fetch = async function (url, init) { calls.push(url); return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }); };
        try {
            const env = { BRIDGE_SECRET: 'bridge-test', TG_BOT_TOKEN: 'tg-test', TG_CHAT_ID: '-1001' };
            for (const cp of FILLERS) {
                const res = await worker.fetch(new Request('https://bridge.example/webhook/firestore', {
                    method: 'POST', headers: { Authorization: 'Bearer bridge-test', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'Pat', text: between(cp) }),
                }), env);
                assert.strictEqual((await res.json()).skipped, 'seed', 'U+' + cp.toString(16));
            }
            assert.strictEqual(calls.length, 0);
        } finally { global.fetch = real; }
    });
    await test('Worker inbound drops fillers between words', async function () {
        const worker = loadWorker();
        const { generateKeyPairSync } = require('crypto');
        const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
        const writes = [];
        const real = global.fetch;
        global.fetch = async function (url) {
            if (String(url).indexOf('oauth2') !== -1) return new Response(JSON.stringify({ access_token: 'test-access', expires_in: 3600 }), { status: 200 });
            if (String(url).indexOf('firestore.googleapis.com') !== -1) writes.push(url);
            return new Response('{}', { status: 200 });
        };
        try {
            const env = { TG_WEBHOOK_SECRET: 'hook-test', TG_BOT_TOKEN: '123:test', TG_CHAT_ID: '-1001', FIREBASE_SA_EMAIL: 'sa-test', FIREBASE_SA_KEY: pem };
            let id = 1;
            const hook = function (text) {
                return worker.fetch(new Request('https://bridge.example/webhook/telegram', {
                    method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hook-test', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message: { message_id: id++, date: 1700000000, chat: { id: -1001 }, from: { id: 9, first_name: 'Tom' }, text: text } }),
                }), env);
            };
            for (const cp of FILLERS) await hook(between(cp));
            assert.strictEqual(writes.length, 0);
            await hook('hello from telegram');
            assert.strictEqual(writes.length, 1);
        } finally { global.fetch = real; }
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
