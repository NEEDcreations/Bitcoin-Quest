// Plain-node tests for the fallback Cloudflare Worker (fakes only).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { generateKeyPairSync } = require('crypto');
const root = path.join(__dirname, '..');
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });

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

const env = { TG_WEBHOOK_SECRET: 'hook-test', TG_BOT_TOKEN: '123:fakefake', TG_CHAT_ID: '-1001', FIREBASE_SA_EMAIL: 'sa-test', FIREBASE_SA_KEY: pem };
let passed = 0, failed = 0;
async function test(name, fn) {
    const state = { docs: new Map(), posts: [], uploads: 0, downloads: 0, status: 200, throwWrite: false, oauthFail: false, fileSize: 10, body: () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), logs: [] };
    const real = { fetch: global.fetch, log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => state.logs.push(a.map(String).join(' '));
    global.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com')) {
            return new Response(JSON.stringify(state.oauthFail ? { error: 'invalid_grant' } : { access_token: 'test-access', expires_in: 3600 }), { status: state.oauthFail ? 400 : 200 });
        }
        if (url.includes('firestore.googleapis.com')) {
            const u = new URL(url);
            if (init && init.method === 'POST') {
                if (state.throwWrite) throw new Error('network');
                if (state.status !== 200) return new Response('write rejected', { status: state.status });
                const id = u.searchParams.get('documentId') || ('random' + state.docs.size);
                if (state.docs.has(id)) return new Response('exists', { status: 409 });
                const doc = JSON.parse(init.body);
                state.posts.push(doc);
                state.docs.set(id, doc);
                return new Response('{}', { status: 200 });
            }
            const id = decodeURIComponent(u.pathname.split('/').pop());
            return state.docs.has(id) ? new Response(JSON.stringify(state.docs.get(id))) : new Response('{}', { status: 404 });
        }
        if (url.endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/a.jpg', file_size: state.fileSize } }));
        if (url.includes('/file/bot')) { state.downloads++; return state.body(); }
        if (url.includes('storage.googleapis.com')) { state.uploads++; (state.uploadUrls = state.uploadUrls || []).push(url); (state.uploadBodies = state.uploadBodies || []).push(init && init.body); return new Response('{}'); }
        throw new Error('unexpected fetch');
    };
    const worker = loadWorker();
    const send = (update, extra) => worker.fetch(new Request('https://bridge.example/webhook/telegram', {
        method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hook-test', 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
    }), Object.assign({}, env, extra || {}));
    try {
        await fn(state, send);
        passed++; real.log('  ok  ' + name);
    } catch (e) {
        failed++; real.log('  FAIL ' + name + ': ' + (e && e.stack));
    } finally {
        global.fetch = real.fetch; console.log = real.log; console.warn = real.warn; console.error = real.error;
    }
}
const CHAT = -1001, BC = -1003745860336;
const message = (id, extra) => ({ message: Object.assign({ message_id: id, date: 1700000000, chat: { id: CHAT }, from: { id: 9, first_name: 'Tom' }, text: 'hello' }, extra || {}) });
const broadcast = (id, extra) => ({ channel_post: Object.assign({ message_id: id, date: 1700000000, chat: { id: BC }, text: 'news' }, extra || {}) });

(async () => {
    await test('Worker writes text once and does not duplicate a redelivery', async (s, send) => {
        assert.strictEqual((await send(message(1))).status, 200);
        assert.strictEqual((await send(message(1))).status, 200);
        assert.strictEqual(s.posts.length, 1);
        const f = s.docs.get('tg_-1001_1').fields;
        assert.strictEqual(f.text.stringValue, 'hello');
        assert.strictEqual(f.source.stringValue, 'telegram');
        assert.ok(!f.telegramMsgId && !f.telegramChatId);
    });
    for (const [kind, make] of [['group', message], ['broadcast', broadcast]]) {
        await test('Worker logs failed ' + kind + ' writes and returns 500', async (s, send) => {
            s.status = 403;
            assert.strictEqual((await send(make(2))).status, 500);
            assert.ok(s.logs.some(l => l.includes('Firestore write failed (403)')));
            s.status = 200; s.throwWrite = true;
            assert.strictEqual((await send(make(2))).status, 500);
            s.throwWrite = false;
            assert.strictEqual((await send(make(2))).status, 200);
            assert.strictEqual(s.posts.length, 1);
        });
    }
    await test('Worker returns 500 when Firebase sign-in fails', async (s, send) => {
        s.oauthFail = true;
        assert.strictEqual((await send(message(3))).status, 500);
        assert.strictEqual(s.posts.length, 0);
    });
    await test('Worker stores a photo with its caption', async (s, send) => {
        assert.strictEqual((await send(message(4, { text: undefined, photo: [{ file_id: 'p' }], caption: 'picture' }))).status, 200);
        const f = s.docs.get('tg_-1001_4').fields;
        assert.strictEqual(s.uploads, 1);
        assert.strictEqual(f.text.stringValue, 'picture');
        assert.ok(f.imageUrl.stringValue.startsWith('https://us-central1-demo-test.cloudfunctions.net/') || f.imageUrl.stringValue.startsWith('https://us-central1-bitcoin-education-archive.cloudfunctions.net/'));
        assert.ok(f.imageUrl.stringValue.includes('/handleTelegramWebhook/media/'));
        assert.deepStrictEqual(s.uploadUrls, ['https://storage.googleapis.com/upload/storage/v1/b/bitcoin-education-archive-telegram-media/o?uploadType=multipart&ifGenerationMatch=0']);
        const body = Buffer.from(s.uploadBodies[0]).toString('latin1');
        assert.ok(body.includes('"telegramDocId":"tg_-1001_4"'));
        const token = new URL(f.imageUrl.stringValue).searchParams.get('t');
        assert.ok(token && body.includes('"telegramMediaToken":"' + token + '"'));
    });
    await test('Worker does not download a file declared over 10 MB', async (s, send) => {
        s.fileSize = 11 * 1024 * 1024;
        assert.strictEqual((await send(message(5, { photo: [{ file_id: 'p' }] }))).status, 200);
        assert.strictEqual((await send(broadcast(5, { photo: [{ file_id: 'p' }] }))).status, 200);
        assert.strictEqual(s.downloads, 0);
        assert.strictEqual(s.uploads, 0);
    });
    await test('Worker cancels an oversized photo, animation, sticker or broadcast download', async (s, send) => {
        s.fileSize = 0;
        let cancelled = 0;
        s.body = () => {
            let n = 0;
            return new Response(new ReadableStream({
                pull(c) { if (n++ < 20) c.enqueue(new Uint8Array(1024 * 1024)); else c.close(); },
                cancel() { cancelled++; },
            }));
        };
        const updates = [
            message(6, { photo: [{ file_id: 'p' }] }),
            message(7, { animation: { file_id: 'a' } }),
            message(8, { sticker: { file_id: 's' } }),
            broadcast(6, { photo: [{ file_id: 'p' }] }),
        ];
        for (const u of updates) assert.strictEqual((await send(u)).status, 200);
        assert.strictEqual(cancelled, 4);
        assert.strictEqual(s.uploads, 0);
    });
    await test('Worker rate limit and kill switch stop writes', async (s, send) => {
        assert.strictEqual((await send(message(100), { TG_BRIDGE_DISABLED: 'true' })).status, 200);
        assert.strictEqual(s.posts.length, 0);
        for (let i = 0; i < 21; i++) assert.strictEqual((await send(message(101 + i))).status, 200);
        assert.strictEqual(s.posts.length, 20);
        assert.ok(s.logs.some(l => l.includes('rate limited')));
    });
    await test('Worker blocks a recovery phrase in a broadcast post', async (s, send) => {
        const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
        assert.strictEqual((await send(broadcast(9, { text: phrase, photo: [{ file_id: 'p' }], caption: phrase }))).status, 200);
        assert.strictEqual(s.posts.length, 0);
        assert.strictEqual(s.downloads, 0);
    });
    await test('Worker uploads to the configured dedicated bucket and refuses the default bucket', async (s, send) => {
        const ph = { text: undefined, photo: [{ file_id: 'p' }], caption: 'pic' };
        await send(message(200, ph), { FIREBASE_PROJECT_ID: 'bitcoin-quest-staging' });
        await send(message(201, ph), { TELEGRAM_MEDIA_BUCKET: 'custom-tg-media' });
        await send(message(202, ph), { TELEGRAM_MEDIA_BUCKET: 'bitcoin-education-archive.firebasestorage.app' });
        assert.strictEqual(s.uploads, 2);
        assert.ok(s.uploadUrls[0].includes('/b/bitcoin-quest-staging-telegram-media/'));
        assert.ok(s.uploadUrls[1].includes('/b/custom-tg-media/'));
        assert.ok(!s.docs.get('tg_-1001_202').fields.imageUrl);
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
