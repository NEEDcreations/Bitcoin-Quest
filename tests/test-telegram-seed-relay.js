// Seed phrase checks on the Telegram relay: GGs posts, the player-line hold,
// the send-time recheck and the chat-bridge worker. No Firebase.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mirror = require('../functions/src/chatTelegramMirror');
const accountLock = require('../functions/src/accountLock');
const seedGuard = require('../functions/src/seedGuard');

const root = path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(function () {
        console.log('✅ ' + name);
        passed++;
    }, function (e) {
        console.log('❌ ' + name + ': ' + e.message);
        failed++;
    }));
}

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

// 12 list words in a row. Not a real wallet.
const PHRASE = seedGuard.words().slice(100, 112).join(' ');

function memoryDb(seed) {
    const docs = Object.assign({}, seed || {});
    let chain = Promise.resolve();
    function copy(d) { return d == null ? undefined : JSON.parse(JSON.stringify(d)); }
    function ref(p) {
        return {
            path: p,
            id: p.split('/').pop(),
            get: async function () {
                const d = docs[p];
                return { exists: d != null, id: p.split('/').pop(), data: function () { return copy(d); } };
            },
        };
    }
    function collectionAt(prefix) {
        const filters = [];
        const query = {
            doc: function (id) { return ref(prefix + '/' + id); },
            where: function (field, op, value) { filters.push([field, op, value]); return query; },
            orderBy: function () { return query; },
            limit: function () { return query; },
            get: async function () {
                const list = Object.keys(docs).filter(function (p) {
                    if (p.indexOf(prefix + '/') !== 0 || p.slice(prefix.length + 1).indexOf('/') !== -1) return false;
                    return filters.every(function (f) {
                        const v = docs[p][f[0]];
                        if (f[1] === '==') return v === f[2];
                        if (f[1] === '<') return Number(v) < Number(f[2]);
                        if (f[1] === '<=') return Number(v) <= Number(f[2]);
                        return false;
                    });
                }).map(function (p) {
                    return { id: p.split('/').pop(), exists: true, data: function () { return copy(docs[p]); } };
                });
                return { empty: !list.length, size: list.length, docs: list, forEach: function (fn) { list.forEach(fn); } };
            },
        };
        return query;
    }
    return {
        docs: docs,
        collection: function (name) { return collectionAt(name); },
        runTransaction: function (fn) {
            const run = chain.then(async function () {
                const staged = [];
                const t = {
                    get: function (r) { return r.get(); },
                    set: function (r, d) { staged.push([r.path, copy(d), false]); },
                    update: function (r, d) { staged.push([r.path, copy(d), true]); },
                };
                const out = await fn(t);
                staged.forEach(function (w) { docs[w[0]] = w[2] ? Object.assign({}, docs[w[0]], w[1]) : w[1]; });
                return out;
            });
            chain = run.then(function () { return null; }, function () { return null; });
            return run;
        },
    };
}

function sender() {
    const sent = [];
    return {
        sent: sent,
        options: {
            token: 'test-token-value',
            chatId: '-1001',
            log: function () {},
            fetch: async function (url, init) {
                sent.push(JSON.parse(init.body).text);
                return { ok: true, status: 200, json: async function () { return { ok: true, result: { message_id: sent.length, chat: { id: -1001 } } }; } };
            },
        },
    };
}

const NOW = 1700000000000;

test('the test phrase is detected', function () {
    assert.ok(seedGuard.hasSeedPhrase(PHRASE));
});

// A. GGs posts
test('A: a GGs post with a seed phrase is not mirrored', async function () {
    const d = mirror.decideMirror({ collection: 'announcements', data: { uid: 'user_pat', name: 'Nacho', text: 'gg ' + PHRASE } });
    assert.strictEqual(d.forward, false);
    assert.strictEqual(d.reason, 'seed');
    const db = memoryDb();
    const q = await mirror.enqueueChatMirror(db, 'announcements', 'a1', { uid: 'user_pat', name: 'Nacho', text: PHRASE }, null, NOW);
    assert.strictEqual(q.queued, false);
    assert.strictEqual(db.docs['telegram_mirror_queue/announcements__a1'], undefined);
    assert.strictEqual(db.docs['telegram_mirror_claims/announcements__a1'].reason, 'seed');
});

test('A: global chat text, caption and reply quote are all checked', function () {
    ['text', 'caption', 'replyToText'].forEach(function (f) {
        const data = { uid: 'user_pat', name: 'Pat', text: 'hi' };
        data[f] = PHRASE;
        if (f === 'caption') data.imageUrl = 'https://firebasestorage.googleapis.com/x.png';
        assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: data }).forward, false, f);
    });
});

test('A: GGs posts have a seed guard, nachoAnnounce refuses phrases and locked accounts', function () {
    const index = read('functions/index.js');
    assert.ok(/exports\.onAnnouncementsSeedGuard = onDocumentCreated\(\{ document: 'announcements\/\{msgId\}', retry: true \}, _seedGuardRetry\(/.test(index));
    assert.ok(/channel: 'announcements', ref: event\.data\.ref/.test(index));
    const fn = index.slice(index.indexOf('exports.nachoAnnounce'), index.indexOf("await db.collection('announcements').add(msgData);"));
    assert.ok(/announceSeedGuard\.hasSeedPhrase\(text\)/.test(fn));
    assert.ok(accountLock.lockGatedNames([]).indexOf('nachoAnnounce') !== -1);
    assert.deepStrictEqual(accountLock.SCAN_FIELDS.announcements, ['text']);
    assert.ok(accountLock.scanFields({ text: PHRASE }, accountLock.SCAN_FIELDS.announcements).hits.length > 0);
});

// B. Player lines wait out the split window
test('B: a player line is held past the split window, then sent once', async function () {
    assert.ok(mirror.USER_HOLD_MS > seedGuard.WINDOW_MS);
    const db = memoryDb({ 'global_chat/m1': { uid: 'user_pat', name: 'Pat', text: 'hello' } });
    const s = sender();
    const q = await mirror.handleChatMirror(db, 'global_chat', 'm1', db.docs['global_chat/m1'], NOW, s.options);
    assert.strictEqual(q.queued, true);
    assert.strictEqual(db.docs['telegram_mirror_queue/global_chat__m1'].nextAttemptAt, NOW + mirror.USER_HOLD_MS);
    await mirror.flushTelegramMirror(db, NOW + seedGuard.WINDOW_MS, s.options);
    assert.strictEqual(s.sent.length, 0);
    await mirror.flushTelegramMirror(db, NOW + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(s.sent.length, 1);
    assert.ok(s.sent[0].indexOf('hello') !== -1);
});

test('B: a held part the guard deletes is never sent', async function () {
    const half = PHRASE.split(' ');
    const db = memoryDb({
        'global_chat/p1': { uid: 'user_pat', name: 'Pat', text: half.slice(0, 6).join(' ') },
        'global_chat/p2': { uid: 'user_pat', name: 'Pat', text: half.slice(6).join(' ') },
    });
    const s = sender();
    await mirror.handleChatMirror(db, 'global_chat', 'p1', db.docs['global_chat/p1'], NOW, s.options);
    await mirror.handleChatMirror(db, 'global_chat', 'p2', db.docs['global_chat/p2'], NOW + mirror.USER_GAP_MS, s.options);
    assert.strictEqual(s.sent.length, 0);
    // The split check deletes both parts within the window.
    delete db.docs['global_chat/p1'];
    delete db.docs['global_chat/p2'];
    await mirror.flushTelegramMirror(db, NOW + mirror.USER_HOLD_MS + mirror.USER_GAP_MS, s.options);
    assert.strictEqual(s.sent.length, 0);
    assert.strictEqual(db.docs['telegram_mirror_queue/global_chat__p1'].status, 'skipped');
    assert.strictEqual(db.docs['telegram_mirror_queue/global_chat__p2'].status, 'skipped');
});

test('B: server lines are not held', async function () {
    const db = memoryDb({ 'announcements/n1': { uid: 'nacho-bot', name: 'Nacho', text: 'Pat earned a badge' } });
    const s = sender();
    await mirror.handleChatMirror(db, 'announcements', 'n1', db.docs['announcements/n1'], NOW, s.options);
    assert.strictEqual(s.sent.length, 1);
});

// C. Send-time recheck
test('C: an edit into a seed phrase while queued is dropped at send', async function () {
    const db = memoryDb({ 'global_chat/e1': { uid: 'user_pat', name: 'Pat', text: 'harmless' } });
    const s = sender();
    await mirror.handleChatMirror(db, 'global_chat', 'e1', db.docs['global_chat/e1'], NOW, s.options);
    db.docs['global_chat/e1'] = Object.assign({}, db.docs['global_chat/e1'], { text: PHRASE, edited: true, editCount: 1 });
    await mirror.flushTelegramMirror(db, NOW + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(s.sent.length, 0);
    assert.strictEqual(db.docs['telegram_mirror_queue/global_chat__e1'].status, 'skipped');
});

// D. Chat-bridge worker
function loadWorker() {
    const dir = path.join(root, 'workers', 'chat-bridge');
    let src = read('workers/chat-bridge/worker.js');
    src = src.replace(/^import (\w+) from '([^']+)';$/mg, function (m, name, rel) {
        return 'const ' + name + ' = require(' + JSON.stringify(path.join(dir, rel)) + ');';
    });
    assert.ok(src.indexOf('export default {') !== -1);
    src = src.replace('export default {', 'module.exports = {');
    const mod = { exports: {} };
    new Function('require', 'module', src)(require, mod);
    return mod.exports;
}

test('D: the bridge route refuses a seed phrase and still relays normal text', async function () {
    const worker = loadWorker();
    const calls = [];
    const realFetch = global.fetch;
    global.fetch = async function (url, init) {
        calls.push(init && init.body);
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    };
    try {
        const env = { BRIDGE_SECRET: 'bridge-test', TG_BOT_TOKEN: 'tg-test', TG_CHAT_ID: '-1001' };
        function post(body) {
            return worker.fetch(new Request('https://bridge.example/webhook/firestore', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer bridge-test', 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }), env);
        }
        for (const field of ['text', 'replyToText', 'user']) {
            const body = { user: 'Pat', text: 'hi', replyToName: 'Sam', replyToText: 'yo' };
            body[field] = PHRASE;
            const res = await post(body);
            const json = await res.json();
            assert.strictEqual(json.skipped, 'seed', field);
        }
        assert.strictEqual(calls.length, 0);
        const ok = await post({ user: 'Pat', text: 'hello' });
        assert.strictEqual((await ok.json()).ok, true);
        assert.strictEqual(calls.length, 1);
    } finally {
        global.fetch = realFetch;
    }
});

Promise.all(queue).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
