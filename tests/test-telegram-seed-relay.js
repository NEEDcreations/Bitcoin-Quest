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

// One at a time: the Worker tests swap the global fetch.
let chain = Promise.resolve();
function test(name, fn) {
    chain = chain.then(fn).then(function () {
        console.log('✅ ' + name);
        passed++;
    }, function (e) {
        console.log('❌ ' + name + ': ' + e.message);
        failed++;
    });
    queue.push(chain);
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
    assert.ok(/const announceScan = announceSeedGuard\.scan\(text\);\s+if \(announceScan\.hit\) \{\s+try \{ await seedGuardServer\.alertRejected\('announcements', uid/.test(fn));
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


// Red Team #487 probes: invisible characters inside the words.
const RT_CHARS = [0xFE0F, 0x206A, 0xFFF0, 0x1BCA0, 0x1D173];
function spliced(cp) {
    const ch = String.fromCodePoint(cp);
    return PHRASE.split(' ').map(function (w) { return w[0] + ch + w.slice(1); }).join(' ');
}

test('1: invisible characters inside the words are still a seed phrase (detector, chat, GGs)', function () {
    RT_CHARS.forEach(function (cp) {
        const txt = spliced(cp);
        const tag = 'U+' + cp.toString(16).toUpperCase();
        assert.ok(seedGuard.hasSeedPhrase(txt), tag + ' detector');
        assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: txt } }).forward, false, tag + ' chat');
        assert.strictEqual(mirror.decideMirror({ collection: 'announcements', data: { uid: 'user_pat', name: 'Nacho', text: txt } }).forward, false, tag + ' GGs');
        assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.announcements).hits.length > 0, tag + ' guard');
    });
    assert.strictEqual(seedGuard.stripIgnorable('a\u2065b\uFE0Fc\u{E0061}d\u0007e'), 'abcde');
    assert.strictEqual(seedGuard.stripIgnorable('a\nb\tc'), 'a\nb\tc');
    assert.ok(seedGuard.hasSeedPhrase(PHRASE.split(' ').join('\n')));
});

test('1: no default-ignorable, format or control character lets the phrase through the mirror', function () {
    const through = [];
    for (let c = 0; c <= 0x10FFFF; c++) {
        if (c >= 0xD800 && c <= 0xDFFF) continue;
        const ch = String.fromCodePoint(c);
        if (!/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/u.test(ch)) continue;
        if (/[\t\n\u000B\u000C\r\u0085]/.test(ch)) continue;
        const txt = spliced(c);
        if (mirror.decideMirror({ collection: 'global_chat', data: { uid: 'user_pat', name: 'Pat', text: txt } }).forward
            || mirror.decideMirror({ collection: 'announcements', data: { uid: 'user_pat', name: 'Nacho', text: txt } }).forward) {
            through.push('U+' + c.toString(16).toUpperCase());
        }
    }
    assert.deepStrictEqual(through, []);
});

test('1: the browser and server detector copies stay identical', function () {
    assert.strictEqual(read('seed-guard.js'), read('functions/src/seedGuard.js'));
});

// 3 and 4: player lines
test('3: player lines are sent one per message and keep a retractable id', async function () {
    const db = memoryDb({
        'global_chat/x1': { uid: 'user_pat', name: 'Pat', text: 'one' },
        'global_chat/x2': { uid: 'user_sam', name: 'Sam', text: 'two' },
    });
    const s = sender();
    await mirror.enqueueChatMirror(db, 'global_chat', 'x1', db.docs['global_chat/x1'], null, NOW);
    await mirror.enqueueChatMirror(db, 'global_chat', 'x2', db.docs['global_chat/x2'], null, NOW + 1);
    await mirror.flushTelegramMirror(db, NOW + 1 + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(s.sent.length, 2);
    s.sent.forEach(function (line) { assert.strictEqual(line.indexOf('\n'), -1); });
    assert.ok(db.docs['global_chat/x1'].telegramMsgId);
    assert.ok(db.docs['global_chat/x2'].telegramMsgId);
    assert.strictEqual(db.docs['global_chat/x1'].telegramBatched, undefined);
});

test('4: the hold is the split window plus at least 3 minutes', function () {
    assert.ok(mirror.USER_HOLD_MS >= seedGuard.WINDOW_MS + 3 * 60 * 1000);
    assert.ok(mirror.USER_HOLD_MS <= seedGuard.WINDOW_MS + 5 * 60 * 1000);
});

test('4: a locked sender, or one with a recent seed incident, is dropped at send', async function () {
    const s = sender();
    const locked = memoryDb({ 'global_chat/l1': { uid: 'user_pat', name: 'Pat', text: 'fine words' } });
    await mirror.enqueueChatMirror(locked, 'global_chat', 'l1', locked.docs['global_chat/l1'], null, NOW);
    locked.docs['account_locks/user_pat'] = { locked: true };
    await mirror.flushTelegramMirror(locked, NOW + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(locked.docs['telegram_mirror_queue/global_chat__l1'].status, 'skipped');

    const inc = memoryDb({ 'global_chat/i1': { uid: 'user_pat', name: 'Pat', text: 'fine words' } });
    await mirror.enqueueChatMirror(inc, 'global_chat', 'i1', inc.docs['global_chat/i1'], null, NOW);
    inc.docs['security_incidents/seed_x'] = { senderUid: 'user_pat', splitAcrossMessages: true, createdAtMs: NOW + 60000 };
    await mirror.flushTelegramMirror(inc, NOW + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(inc.docs['telegram_mirror_queue/global_chat__i1'].status, 'skipped');

    const old = memoryDb({
        'global_chat/o1': { uid: 'user_pat', name: 'Pat', text: 'fine words' },
        'security_incidents/seed_old': { senderUid: 'user_pat', createdAtMs: NOW - 60 * 60 * 1000 },
    });
    await mirror.enqueueChatMirror(old, 'global_chat', 'o1', old.docs['global_chat/o1'], null, NOW);
    await mirror.flushTelegramMirror(old, NOW + mirror.USER_HOLD_MS, s.options);
    assert.strictEqual(old.docs['telegram_mirror_queue/global_chat__o1'].status, 'sent');
    assert.strictEqual(s.sent.length, 1);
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
        const words = PHRASE.split(' ');
        const joined = [
            { user: 'Pat', text: words.slice(6).join(' '), replyToName: 'Sam', replyToText: words.slice(0, 6).join(' ') },
            { user: words.slice(0, 3).join(' '), text: words.slice(3).join(' ') },
        ];
        for (const body of joined) {
            assert.strictEqual((await (await post(body)).json()).skipped, 'seed', 'joined');
        }
        for (const cp of RT_CHARS) {
            assert.strictEqual((await (await post({ user: 'Pat', text: spliced(cp) })).json()).skipped, 'seed', 'U+' + cp.toString(16));
        }
        assert.strictEqual(calls.length, 0);
        const ok = await post({ user: 'Pat', text: 'hello' });
        assert.strictEqual((await ok.json()).ok, true);
        assert.strictEqual(calls.length, 1);
    } finally {
        global.fetch = realFetch;
    }
});

test('D: Telegram messages with a seed phrase are not written to the app', async function () {
    const worker = loadWorker();
    const { generateKeyPairSync } = require('crypto');
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    const writes = [];
    const realFetch = global.fetch;
    global.fetch = async function (url) {
        if (String(url).indexOf('oauth2') !== -1) return new Response(JSON.stringify({ access_token: 'test-access', expires_in: 3600 }), { status: 200 });
        if (String(url).indexOf('firestore.googleapis.com') !== -1) writes.push(url);
        return new Response('{}', { status: 200 });
    };
    try {
        const env = { TG_WEBHOOK_SECRET: 'hook-test', TG_BOT_TOKEN: '123:test', TG_CHAT_ID: '-1001', FIREBASE_SA_EMAIL: 'sa-test', FIREBASE_SA_KEY: pem };
        let id = 1;
        function hook(text, reply) {
            const message = { message_id: id++, date: 1700000000, chat: { id: -1001 }, from: { id: 9, first_name: 'Tom' }, text: text };
            if (reply) message.reply_to_message = { from: { first_name: 'Ann' }, text: reply };
            return worker.fetch(new Request('https://bridge.example/webhook/telegram', {
                method: 'POST',
                headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hook-test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: message }),
            }), env);
        }
        const words = PHRASE.split(' ');
        await hook(PHRASE);
        await hook(spliced(0xFE0F));
        await hook(words.slice(6).join(' '), words.slice(0, 6).join(' '));
        assert.strictEqual(writes.length, 0);
        await hook('hello from telegram');
        assert.strictEqual(writes.length, 1);
    } finally {
        global.fetch = realFetch;
    }
});

Promise.all(queue).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
