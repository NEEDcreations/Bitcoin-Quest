// Plain-node tests with fakes (no emulator, no network) for the inbound
// Telegram -> Global Chat bridge and Phil's Telegram reactions.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fnRoot = path.join(__dirname, '..', 'functions');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-test';
const fbApp = require(path.join(fnRoot, 'node_modules', 'firebase-admin', 'lib', 'app', 'index.js'));
const fbAdmin = require(path.join(fnRoot, 'src', 'firebaseAdmin.js')); if (!fbAdmin.apps.length) fbAdmin.initializeApp({ projectId: 'demo-test' });

const mod = require(path.join(fnRoot, 'src', 'handleTelegramReaction.js'));
const I = mod._internal || {};
const mirror = require(path.join(fnRoot, 'src', 'chatTelegramMirror.js'));

// ---------- fake Firestore ----------
function createFakeDb(initial, opts) {
    const o = opts || {};
    const store = new Map();
    for (const [k, v] of Object.entries(initial || {})) store.set(k, JSON.parse(JSON.stringify(v)));
    const ref = (p) => ({
        id: p.split('/').pop(), path: p,
        async get() {
            if (o.failReads && o.failReads(p)) throw new Error('UNAVAILABLE');
            const ex = store.has(p);
            return { id: p.split('/').pop(), exists: ex, ref: ref(p), data: () => ex ? JSON.parse(JSON.stringify(store.get(p))) : undefined };
        },
        async set(d) { if (o.failChatSets && p.startsWith('global_chat/')) throw new Error('UNAVAILABLE'); store.set(p, JSON.parse(JSON.stringify(d))); },
        async update(patch) {
            if (o.failWrites) throw new Error('UNAVAILABLE');
            if (!store.has(p)) throw new Error('NOT_FOUND');
            const cur = store.get(p);
            for (const [k, v] of Object.entries(patch)) cur[k] = (v && v.__inc != null) ? (Number(cur[k]) || 0) + v.__inc : JSON.parse(JSON.stringify(v));
        },
    });
    return {
        _store: store,
        doc: (p) => ref(p),
        collection: (col) => ({
            doc: (id) => ref(col + '/' + id),
            where: (field, op, val) => ({
                limit: (n) => ({
                    async get() {
                        if (o.failReads && o.failReads(col)) throw new Error('UNAVAILABLE');
                        const docs = [];
                        for (const [p, v] of store.entries()) {
                            if (!p.startsWith(col + '/')) continue;
                            if (v[field] === val) { docs.push({ id: p.split('/').pop(), exists: true, ref: ref(p), data: () => JSON.parse(JSON.stringify(v)) }); if (docs.length >= n) break; }
                        }
                        return { empty: !docs.length, docs };
                    },
                }),
            }),
        }),
        async runTransaction(fn) {
            if (o.failWrites) throw new Error('UNAVAILABLE');
            const tx = {
                get: (r) => r.get(),
                set: (r, d) => { if (o.failChatSets && r.path.startsWith('global_chat/')) throw new Error('UNAVAILABLE'); store.set(r.path, JSON.parse(JSON.stringify(d))); },
                update: (r, patch) => {
                    const cur = store.get(r.path); if (!cur) throw new Error('NOT_FOUND');
                    for (const [k, v] of Object.entries(patch)) cur[k] = (v && v.__inc != null) ? (Number(cur[k]) || 0) + v.__inc : JSON.parse(JSON.stringify(v));
                },
            };
            return fn(tx);
        },
    };
}
function createFakeBucket(fail) {
    const saved = [];
    return { name: 'bitcoin-education-archive.firebasestorage.app', _saved: saved,
        file: (objectPath) => ({ async save(buf, o) { if (fail) throw new Error('storage down'); saved.push({ objectPath, bytes: buf.length, contentType: o.contentType }); } }) };
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 7)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(20, 7)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4, 0), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(12, 7)]);
const MP4 = Buffer.concat([Buffer.alloc(4, 0), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(20, 7)]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>', 'latin1');
function sampleBytes(p) {
    if (/\.png$/.test(p)) return PNG;
    if (/\.webp$/.test(p)) return WEBP;
    if (/\.gif$/.test(p)) return GIF;
    if (/\.mp4$/.test(p)) return MP4;
    return JPEG;
}
// files: file_id -> { path, status } ; status forces getFile HTTP status
function createFakeFetch(files, opt) {
    const o = opt || {};
    const calls = [];
    const fn = async (url, opts) => {
        calls.push(url.replace(/bot[^/]+\//, 'bot[x]/'));
        if (url.endsWith('/getFile')) {
            const id = JSON.parse(opts.body).file_id;
            const f = files[id];
            if (!f) return { ok: false, status: 400, json: async () => ({ ok: false }) };
            if (f.status) return { ok: false, status: f.status, json: async () => ({ ok: false }) };
            return { ok: true, status: 200, json: async () => ({ ok: true, result: { file_path: f.path } }) };
        }
        if (url.includes('/file/bot')) {
            if (o.downloadStatus) return { ok: false, status: o.downloadStatus };
            if (o.downloadThrows) throw new Error('network');
        const path = decodeURIComponent(url.split('/file/bot')[1].split('/').slice(1).join('/'));
        const bytes = o.downloadContent ? Buffer.from(o.downloadContent) : sampleBytes(path);
        const res = { ok: true, status: 200, headers: { 'content-length': String(bytes.length) }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
        if (!o.noStream) {
            res.body = { cancelled: false, async cancel() { this.cancelled = true; }, getReader() {
                let j = 0; const self = this;
                return { async read() { if (self.cancelled || j >= bytes.length) return { done: true }; const c = bytes.subarray(j, j + 65536); j += c.length; return { done: false, value: new Uint8Array(c) }; }, async cancel() { self.cancelled = true; } };
            } };
        }
        fn.lastDownload = res;
        return res;
        }
        return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };
    fn.calls = calls;
    return fn;
}

const CHAT = -1003827558565;
const BC = -1003745860336;
const PHIL = 719000369;
const PHIL_UID = 'philAppUid12345';
const OTHER = 555000111;
const ANON_BOT = 1087968824;
const TOKEN = '803000550:FAKE_TOKEN_FOR_TEST_ONLY';
const SECRET = 'fake-webhook-secret-987654321';
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const FILES = { p1: { path: 'photos/file_1.jpg' }, d1: { path: 'documents/a.png' }, dsvg: { path: 'documents/a.svg' }, a1: { path: 'animations/a.mp4' }, s1: { path: 'stickers/s.webp' }, big: { path: 'x.jpg', status: 400 }, rl: { path: 'x.jpg', status: 429 }, s5: { path: 'x', status: 503 } };

function deps(db, over) {
    return Object.assign({
        db, bucket: createFakeBucket(), fetch: createFakeFetch(FILES),
        env: { TG_WEBHOOK_SECRET: SECRET, TG_BOT_TOKEN: TOKEN },
        FieldValue: { increment: (n) => ({ __inc: n }) },
        Timestamp: { fromDate: (d) => ({ _iso: d.toISOString() }) },
        raceRetryMs: 0, skipConfigCache: true,
    }, over || {});
}
const CONFIG = { chatId: String(CHAT), philTelegramIds: [String(PHIL)], philAppUid: PHIL_UID, philDisplayName: 'Phil' };
function dbWithConfig(extra, opts, cfg) {
    return createFakeDb(Object.assign({ 'config/telegram_mirror': cfg === undefined ? CONFIG : cfg }, extra || {}), opts);
}
const from = (id, extra) => Object.assign({ id, is_bot: false, first_name: 'Name' + String(id).slice(0, 1) }, extra || {});
const msg = (id, f, extra) => ({ message: Object.assign({ message_id: id, date: 1798078000, chat: { id: CHAT, type: 'supergroup' }, from: f }, extra || {}) });
const docId = (chat, id) => 'tg_' + String(chat).replace('-', '-') + '_' + id;
const gdoc = (chat, id) => 'global_chat/tg_' + chat + '_' + id;

let passed = 0, failed = 0, chain = Promise.resolve();
const results = [];
function test(name, fn) {
    chain = chain.then(() => Promise.resolve().then(fn)).then(
        () => { passed++; console.log('  ok  ' + name); },
        (e) => { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message)); });
}
async function rejects(p) { try { await p; return false; } catch (e) { return !!(e && e.transient); } }

// capture logs to check they carry no ids/text
const logLines = [];
for (const lvl of ['log', 'warn', 'error']) { const orig = console[lvl]; console[lvl] = (...a) => { logLines.push(a.join(' ')); orig(...a); }; }

test('webhook secret: missing/wrong/unset rejected, exact accepted', () => {
    assert.strictEqual(I.verifyWebhookSecret({ headers: {} }, { TG_WEBHOOK_SECRET: SECRET }), false);
    assert.strictEqual(I.verifyWebhookSecret({ headers: { 'x-telegram-bot-api-secret-token': 'wrong' } }, { TG_WEBHOOK_SECRET: SECRET }), false);
    assert.strictEqual(I.verifyWebhookSecret({ headers: { 'x-telegram-bot-api-secret-token': SECRET } }, {}), false);
    assert.strictEqual(I.verifyWebhookSecret({ headers: { 'x-telegram-bot-api-secret-token': SECRET } }, { TG_WEBHOOK_SECRET: SECRET }), true);
});

test('Phil text: Phil app uid, source telegram, tgMsgId kept, NO telegramMsgId/telegramChatId/telegramMirrored', async () => {
    const db = dbWithConfig();
    const r = await I.processUpdate(msg(20001, from(PHIL), { text: 'gm plebs' }), deps(db));
    assert.strictEqual(r.created, true);
    const d = db._store.get(gdoc(CHAT, 20001));
    assert.ok(d);
    assert.strictEqual(d.uid, PHIL_UID);
    assert.strictEqual(d.name, 'Phil');
    assert.strictEqual(d.source, 'telegram');
    assert.strictEqual(d.tgMsgId, 20001);
    assert.ok(!('telegramMsgId' in d), 'must not write telegramMsgId');
    assert.ok(!('telegramChatId' in d), 'must not write telegramChatId');
    assert.ok(!('telegramMirrored' in d), 'must not write telegramMirrored');
});

test('real retractMirroredChat never deletes the Telegram original when the Global copy is deleted or hidden', async () => {
    const db = dbWithConfig();
    await I.processUpdate(msg(20002, from(PHIL), { text: 'keep me' }), deps(db));
    const before = db._store.get(gdoc(CHAT, 20002));
    const calls = [];
    const fakeFetch = async (url) => { calls.push(url.replace(/bot[^/]+\//, 'bot[x]/')); return { ok: true, json: async () => ({ ok: true }) }; };
    const r1 = await mirror.retractMirroredChat(db, before, null, { fetch: fakeFetch, token: 'fake' });
    const r2 = await mirror.retractMirroredChat(db, before, Object.assign({}, before, { hidden: true }), { fetch: fakeFetch, token: 'fake' });
    const r3 = await mirror.retractMirroredChat(db, before, Object.assign({}, before, { deleted: true }), { fetch: fakeFetch, token: 'fake' });
    assert.strictEqual(calls.length, 0, 'deleteMessage must not be called');
    assert.strictEqual(r1.reason, 'no_id'); assert.strictEqual(r2.deleted, false); assert.strictEqual(r3.deleted, false);
    // control: a Global-origin doc with telegramMsgId IS retracted (outbound retraction still works)
    const r4 = await mirror.retractMirroredChat(db, { telegramMsgId: '18191', telegramChatId: String(CHAT) }, null, { fetch: fakeFetch, token: 'fake' });
    assert.strictEqual(r4.deleted, true); assert.strictEqual(calls.length, 1);
    // outbound skip still holds for Telegram-origin docs
    assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: before, nowMs: Date.now() }).reason, 'telegram');
});

test('reactions-only update: real skip logic neither re-sends nor retracts; seed edit scan ignores reactions', async () => {
    const db = dbWithConfig();
    const b = { text: 'hello', uid: 'u1', telegramMsgId: '18191', telegramChatId: String(CHAT), reactions: {} };
    const a = Object.assign({}, b, { reactions: { '🔥': [PHIL_UID] } });
    assert.strictEqual(mirror.reactionCounterOnly(b, a), false, 'reactionCounterOnly exempts only partyCount');
    const calls = [];
    const r = await mirror.retractMirroredChat(db, b, a, { fetch: async (u) => { calls.push(u); return { ok: true, json: async () => ({ ok: true }) }; }, token: 'fake' });
    assert.strictEqual(r.reason, 'visible'); assert.strictEqual(calls.length, 0);
    // Telegram-origin doc (no telegramMsgId) -> no_id
    const r2 = await mirror.retractMirroredChat(db, { text: 'x', source: 'telegram', tgMsgId: 5 }, { text: 'x', source: 'telegram', tgMsgId: 5, reactions: { '👍': [PHIL_UID] } }, { fetch: async () => { throw new Error('no'); } });
    assert.strictEqual(r2.reason, 'no_id');
});

test('photo + caption, photo only, image document, album items; stored URL has no bot token', async () => {
    const db = dbWithConfig(); const d = deps(db);
    await I.processUpdate(msg(20010, from(PHIL), { photo: [{ file_id: 'x' }, { file_id: 'p1' }], caption: 'chart' }), d);
    await I.processUpdate(msg(20011, from(PHIL), { photo: [{ file_id: 'p1' }] }), d);
    await I.processUpdate(msg(20012, from(PHIL), { document: { file_id: 'd1', mime_type: 'image/png' }, caption: 'png' }), d);
    await I.processUpdate(msg(20013, from(PHIL), { media_group_id: 'mg1', photo: [{ file_id: 'p1' }], caption: 'album' }), d);
    await I.processUpdate(msg(20014, from(PHIL), { media_group_id: 'mg1', photo: [{ file_id: 'p1' }] }), d);
    const a = db._store.get(gdoc(CHAT, 20010));
    assert.strictEqual(a.text, 'chart');
    assert.ok(a.imageUrl.startsWith('https://us-central1-demo-test.cloudfunctions.net/handleTelegramWebhook/media/'));
    assert.ok(!a.imageUrl.includes(TOKEN) && !a.imageUrl.includes('api.telegram.org'));
    assert.ok(db._store.get(gdoc(CHAT, 20011)).imageUrl);
    assert.ok(db._store.get(gdoc(CHAT, 20012)).imageUrl);
    assert.strictEqual(db._store.get(gdoc(CHAT, 20013)).tgMediaGroupId, 'mg1');
    assert.ok(db._store.get(gdoc(CHAT, 20014)).imageUrl);
});

test('animations and stickers (Worker parity)', async () => {
    const db = dbWithConfig(); const d = deps(db);
    await I.processUpdate(msg(20015, from(OTHER), { animation: { file_id: 'a1' }, caption: 'gif' }), d);
    await I.processUpdate(msg(20016, from(OTHER), { sticker: { file_id: 's1', emoji: '😀' } }), d);
    await I.processUpdate(msg(20017, from(OTHER), { sticker: { file_id: 's2', is_animated: true, emoji: '🎉' } }), d);
    // Animations are MP4: not stored under the detected-type rule; the caption stays.
    const a = db._store.get(gdoc(CHAT, 20015)); assert.ok(!a.gifUrl && !a.imageUrl); assert.strictEqual(a.text, 'gif');
    assert.ok(d.bucket._saved.every((x) => /\.(jpg|png|gif|webp)$/.test(x.objectPath)));
    assert.ok(db._store.get(gdoc(CHAT, 20016)).imageUrl);
    assert.strictEqual(db._store.get(gdoc(CHAT, 20017)).text, '(sticker: 🎉)');
});

test('duplicate update is idempotent and does not re-download', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const u = msg(20020, from(PHIL), { photo: [{ file_id: 'p1' }], caption: 'retry' });
    await I.processUpdate(u, d);
    const n = d.fetch.calls.length;
    const r2 = await I.processUpdate(u, d);
    assert.strictEqual(r2.skipped, 'duplicate');
    assert.strictEqual(d.fetch.calls.length, n);
});

test('other members bridge under their own tg_<id>; anonymous admin keeps Worker identity; neither gets Phil uid', async () => {
    const db = dbWithConfig(); const d = deps(db);
    await I.processUpdate(msg(20030, from(OTHER, { first_name: 'Nat', last_name: 'D', username: 'nat' }), { text: 'hi all' }), d);
    await I.processUpdate(msg(20031, { id: ANON_BOT, is_bot: true, username: 'GroupAnonymousBot', first_name: 'Group' }, { sender_chat: { id: CHAT }, text: 'anon post' }), d);
    const o = db._store.get(gdoc(CHAT, 20030));
    assert.strictEqual(o.uid, 'tg_' + OTHER); assert.strictEqual(o.name, 'Nat D'); assert.strictEqual(o.userTag, '@nat');
    const an = db._store.get(gdoc(CHAT, 20031));
    assert.strictEqual(an.uid, 'tg_' + ANON_BOT); assert.strictEqual(an.name, 'Telegram');
    // no config doc at all: Phil also stays tg_<id>, never mapped
    const db2 = createFakeDb();
    await I.processUpdate(msg(20032, from(PHIL), { text: 'no config' }), deps(db2));
    assert.strictEqual(db2._store.get(gdoc(CHAT, 20032)).uid, 'tg_' + PHIL);
});

test('bots, own bot echo, wrong chat, echo prefixes skipped', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const r1 = await I.processUpdate(msg(20040, { id: 803000550, is_bot: true, first_name: 'bot' }, { text: 'x' }), d);
    const r2 = await I.processUpdate({ message: { message_id: 20041, date: 1, chat: { id: -100999 }, from: from(PHIL), text: 'x' } }, d);
    const r3 = await I.processUpdate(msg(20042, from(PHIL), { text: '[Global] Alice: hello' }), d);
    const r4 = await I.processUpdate(msg(20043, from(PHIL), { text: '[🌐 Alice]\nhello' }), d);
    const r5 = await I.processUpdate(msg(20044, from(PHIL), { text: '[GGs] Bob: hi' }), d);
    const r6 = await I.processUpdate(msg(20045, from(PHIL), { is_automatic_forward: true, text: 'fwd' }), d);
    assert.deepStrictEqual([r1, r2, r3, r4, r5, r6].map((r) => !!r.skipped), [true, true, true, true, true, true]);
    assert.strictEqual([...db._store.keys()].filter((k) => k.startsWith('global_chat/')).length, 0);
});

test('recovery phrase blocked in text, caption, reply quote, forward name, edit, channel post, other member text', async () => {
    const db = dbWithConfig({ [gdoc(CHAT, 20053)]: { text: 'clean', source: 'telegram' } }); const d = deps(db);
    const rs = [];
    rs.push(await I.processUpdate(msg(20050, from(PHIL), { text: SEED }), d));
    rs.push(await I.processUpdate(msg(20051, from(PHIL), { photo: [{ file_id: 'p1' }], caption: SEED }), d));
    rs.push(await I.processUpdate(msg(20052, from(PHIL), { text: 'look', reply_to_message: { from: from(OTHER), text: SEED } }), d));
    rs.push(await I.processUpdate({ edited_message: Object.assign({}, msg(20053, from(PHIL)).message, { text: SEED }) }, d));
    rs.push(await I.processUpdate({ channel_post: { message_id: 90, date: 1, chat: { id: BC }, text: SEED } }, d));
    rs.push(await I.processUpdate(msg(20054, from(OTHER), { text: SEED }), d));
    rs.push(await I.processUpdate(msg(20055, from(PHIL), { text: 'fwd', forward_origin: { type: 'user', sender_user_name: SEED } }), d));
    rs.forEach((r) => assert.ok(String(r.skipped).startsWith('seed_guard'), JSON.stringify(r)));
    assert.strictEqual(d.fetch.calls.length, 0);
    assert.strictEqual(db._store.get(gdoc(CHAT, 20053)).text, 'clean');
});

test('broadcast channel_post still bridges as 📢 603BTC Updates / tg_broadcast', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const r = await I.processUpdate({ channel_post: { message_id: 70, date: 1798078000, chat: { id: BC }, photo: [{ file_id: 'p1' }] } }, d);
    assert.strictEqual(r.created, true);
    const b = db._store.get(gdoc(BC, 70));
    assert.strictEqual(b.uid, 'tg_broadcast'); assert.strictEqual(b.name, '📢 603BTC Updates'); assert.strictEqual(b.text, '📢 [Image]');
    assert.ok(!('telegramMsgId' in b));
    const r2 = await I.processUpdate({ channel_post: { message_id: 71, date: 1, chat: { id: -100123 }, text: 'other' } }, d);
    assert.strictEqual(r2.skipped, 'other_channel');
});

test('reply quote to a Global-origin copy shows the real author, not the bot', () => {
    const a = I.extractReplyInfo({ reply_to_message: { from: { first_name: 'GlobalChat Bot', is_bot: true }, text: '[Global] Alice: gm everyone' } });
    assert.deepStrictEqual(a, { replyToName: 'Alice', replyToText: 'gm everyone' });
    const b = I.extractReplyInfo({ reply_to_message: { from: { first_name: 'Bot' }, text: '[🌐 Bob]\nhello' } });
    assert.deepStrictEqual(b, { replyToName: 'Bob', replyToText: 'hello' });
});

test('edit updates the bridged copy', async () => {
    const db = dbWithConfig(); const d = deps(db);
    await I.processUpdate(msg(20060, from(PHIL), { text: 'v1' }), d);
    const r = await I.processUpdate({ edited_message: Object.assign({}, msg(20060, from(PHIL)).message, { text: 'v2' }) }, d);
    assert.strictEqual(r.updated, true);
    assert.strictEqual(db._store.get(gdoc(CHAT, 20060)).text, 'v2');
});

const react = (mid, user, oldR, newR, chat) => ({ message_reaction: { chat: { id: chat || CHAT }, message_id: mid, user, old_reaction: oldR.map((e) => ({ type: 'emoji', emoji: e })), new_reaction: newR.map((e) => ({ type: 'emoji', emoji: e })) } });

test('reactions add/change/remove/retry on Global-origin and Telegram-origin messages, attributed to Phil app uid', async () => {
    const db = dbWithConfig({ 'global_chat/g1': { text: 'app', uid: 'u2', telegramMsgId: '18191', telegramChatId: String(CHAT), reactions: { '🔥': ['u3'] } } });
    const d = deps(db);
    await I.processUpdate(msg(20070, from(PHIL), { text: 'mine' }), d);
    await I.processUpdate(react(18191, from(PHIL), [], ['🔥']), d);
    await I.processUpdate(react(18191, from(PHIL), [], ['🔥']), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions['🔥'], ['u3', PHIL_UID]);
    await I.processUpdate(react(18191, from(PHIL), ['🔥'], ['⚡']), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '🔥': ['u3'], '⚡': [PHIL_UID] });
    await I.processUpdate(react(18191, from(PHIL), ['⚡'], []), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '🔥': ['u3'] });
    await I.processUpdate(react(20070, from(PHIL), [], ['👍']), d);
    assert.deepStrictEqual(db._store.get(gdoc(CHAT, 20070)).reactions, { '👍': [PHIL_UID] });
    await I.processUpdate(react(20070, from(PHIL), ['👍'], []), d);
    assert.deepStrictEqual(db._store.get(gdoc(CHAT, 20070)).reactions, {});
    // legacy Worker doc (tgMsgId number)
    db._store.set('global_chat/legacy1', { text: 'old', source: 'telegram', tgMsgId: 15000, uid: 'tg_1' });
    await I.processUpdate(react(15000, from(PHIL), [], ['❤']), d);
    assert.deepStrictEqual(db._store.get('global_chat/legacy1').reactions, { '❤': [PHIL_UID] });
});

test('reactions by other users and anonymous admins use their own identities; bots, counts and unknown mappings are ignored', async () => {
    const db = dbWithConfig({ 'global_chat/g1': { text: 'app', telegramMsgId: '18191', reactions: {} } }); const d = deps(db);
    const anon = (oldR, newR) => ({ message_reaction: { chat: { id: CHAT }, message_id: 18191, actor_chat: { id: CHAT }, old_reaction: oldR, new_reaction: newR } });
    const fire = [{ type: 'emoji', emoji: '🔥' }];
    const r1 = await I.processUpdate(react(18191, from(OTHER), [], ['🔥']), d);
    const r2 = await I.processUpdate(anon([], fire), d);
    const r3 = await I.processUpdate({ message_reaction_count: { chat: { id: CHAT }, message_id: 18191, reactions: [] } }, d);
    const r4 = await I.processUpdate(react(999999, from(PHIL), [], ['🔥']), d);
    const r5 = await I.processUpdate(react(18191, from(777, { is_bot: true }), [], ['🔥']), d);
    assert.strictEqual(r1.updated, 1);
    assert.strictEqual(r2.updated, 1);
    assert.strictEqual(r3.skipped, 'anonymous_reaction_count');
    assert.strictEqual(r4.skipped, 'reaction_no_mapping');
    assert.strictEqual(r5.skipped, 'reaction_sender_skipped');
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '🔥': ['tg_' + OTHER, 'tg_' + ANON_BOT] });
    await I.processUpdate(react(18191, from(OTHER), ['🔥'], []), d);
    await I.processUpdate(anon(fire, []), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, {});
    // Without the Phil mapping, his reaction still shows, under his Telegram identity.
    const db2 = createFakeDb({ 'global_chat/g1': { text: 'app', telegramMsgId: '18191', reactions: {} } });
    await I.processUpdate(react(18191, from(PHIL), [], ['🔥']), deps(db2));
    assert.deepStrictEqual(db2._store.get('global_chat/g1').reactions, { '🔥': ['tg_' + PHIL] });
    db2._store.set('config/telegram_mirror', CONFIG);
    await I.processUpdate(react(18191, from(PHIL), ['🔥'], []), deps(db2));
    assert.deepStrictEqual(db2._store.get('global_chat/g1').reactions, {});
});

test('same telegramMsgId in another chat does not match; several docs sharing one id all get the reaction', async () => {
    const db = dbWithConfig({
        'global_chat/other': { text: 'other chat', telegramMsgId: '19000', telegramChatId: '-1009999', reactions: {} },
        'global_chat/b1': { text: 'a', telegramMsgId: '19001', telegramChatId: String(CHAT), reactions: {} },
        'global_chat/b2': { text: 'b', telegramMsgId: '19001', telegramChatId: String(CHAT), reactions: { '🔥': ['u9'] } },
    });
    const d = deps(db);
    const r = await I.processUpdate(react(19000, from(PHIL), [], ['🔥']), d);
    assert.strictEqual(r.skipped, 'reaction_no_mapping');
    assert.deepStrictEqual(db._store.get('global_chat/other').reactions, {});
    const r2 = await I.processUpdate(react(19001, from(PHIL), [], ['🔥']), d);
    assert.strictEqual(r2.updated, 2);
    await I.processUpdate(react(19001, from(PHIL), [], ['🔥']), d);
    assert.deepStrictEqual(db._store.get('global_chat/b1').reactions, { '🔥': [PHIL_UID] });
    assert.deepStrictEqual(db._store.get('global_chat/b2').reactions, { '🔥': ['u9', PHIL_UID] });
    await I.processUpdate(react(19001, from(PHIL), ['🔥'], []), d);
    assert.deepStrictEqual(db._store.get('global_chat/b1').reactions, {});
    assert.deepStrictEqual(db._store.get('global_chat/b2').reactions, { '🔥': ['u9'] });
});

test('batched outbound sends store no telegramMsgId, so reactions there find nothing (documented)', async () => {
    const db = dbWithConfig({ 'global_chat/n1': { text: 'nacho', uid: 'nacho-bot', telegramBatched: true, telegramMirrored: true } });
    const r = await I.processUpdate(react(19002, from(PHIL), [], ['🔥']), deps(db));
    assert.strictEqual(r.skipped, 'reaction_no_mapping');
});

test('transient failures throw (webhook answers 500 so Telegram retries); config failure is not cached or read as skip', async () => {
    I.resetConfigCache();
    let fail = true;
    const db = dbWithConfig({}, { failReads: (p) => fail && p === 'config/telegram_mirror' });
    const d = deps(db, { skipConfigCache: false });
    assert.strictEqual(await rejects(I.processUpdate(msg(20080, from(PHIL), { text: 'x' }), d)), true);
    fail = false;
    const r = await I.processUpdate(msg(20080, from(PHIL), { text: 'x' }), d);
    assert.strictEqual(r.created, true, 'config must be re-read after a failed read');
    const db2 = dbWithConfig({}, { failWrites: true });
    assert.strictEqual(await rejects(I.processUpdate(msg(20081, from(PHIL), { text: 'x' }), deps(db2))), true);
    const db3 = dbWithConfig({}, { failReads: (p) => p.startsWith('global_chat/') });
    assert.strictEqual(await rejects(I.processUpdate(msg(20082, from(PHIL), { text: 'x' }), deps(db3))), true);
    // retryable media errors
    for (const fid of ['rl', 's5']) {
        const dbx = dbWithConfig();
        assert.strictEqual(await rejects(I.processUpdate(msg(20083, from(PHIL), { photo: [{ file_id: fid }], caption: 'c' }), deps(dbx))), true, fid);
    }
    const dbn = dbWithConfig();
    assert.strictEqual(await rejects(I.processUpdate(msg(20084, from(PHIL), { photo: [{ file_id: 'p1' }] }), deps(dbn, { fetch: createFakeFetch(FILES, { downloadThrows: true }) }))), true);
    const dbs = dbWithConfig();
    assert.strictEqual(await rejects(I.processUpdate(msg(20085, from(PHIL), { photo: [{ file_id: 'p1' }] }), deps(dbs, { bucket: createFakeBucket(true) }))), true);
});

test('permanent media failures: keep the caption, or skip with a reason; image docs limited to jpeg/png/webp/gif', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const r1 = await I.processUpdate(msg(20090, from(PHIL), { photo: [{ file_id: 'big' }], caption: 'too big but caption' }), d);
    assert.strictEqual(r1.created, true);
    const a = db._store.get(gdoc(CHAT, 20090)); assert.strictEqual(a.text, 'too big but caption'); assert.ok(!a.imageUrl);
    const r2 = await I.processUpdate(msg(20091, from(PHIL), { photo: [{ file_id: 'big' }] }), d);
    assert.strictEqual(r2.skipped, 'empty_or_media_unavailable');
    const r3 = await I.processUpdate(msg(20092, from(PHIL), { document: { file_id: 'dsvg', mime_type: 'image/svg+xml' }, caption: 'svg' }), d);
    assert.strictEqual(r3.created, true); assert.ok(!db._store.get(gdoc(CHAT, 20092)).imageUrl);
    const r4 = await I.processUpdate(msg(20093, from(PHIL), { document: { file_id: 'pdf', mime_type: 'application/pdf' } }), d);
    assert.strictEqual(r4.skipped, 'empty_or_media_unavailable');
    assert.strictEqual(d.fetch.calls.filter((u) => u.endsWith('getFile')).length, 2, 'only the two too-big photos calls getFile; unsupported doc types are not downloaded');
});

test('HTTP handler source: transient -> 500, wrong secret -> 200 with no work, non-POST -> 405', () => {
    const src = fs.readFileSync(path.join(fnRoot, 'src', 'handleTelegramReaction.js'), 'utf8');
    const start = src.indexOf('exports.handleTelegramReaction');
    const h = src.slice(start, src.indexOf('exports.setTelegramWebhook'));
    const src2 = src.slice(src.indexOf('async function handleWebhookRequest'), src.indexOf('async function processUpdate(update, deps)'));
    const catchBlock = src2.slice(src2.indexOf('} catch (err) {'));
    assert.ok(catchBlock.includes('status: 500'), 'catch must answer 500 while retries remain');
    assert.ok(h.includes('handleWebhookRequest(req)'), 'handler delegates to handleWebhookRequest');
    const secretBlock = src2.slice(src2.indexOf('if (!verifyWebhookSecret(req, deps && deps.env))'), src2.indexOf('const update = req.body;'));
    assert.ok(secretBlock.includes('status: 200'), 'wrong secret stays 200');
    assert.ok(src2.includes('status: 405'), 'non-POST stays 405');
});

test('allowed_updates lists message, edited_message, channel_post, message_reaction, message_reaction_count', () => {
    assert.deepStrictEqual(I.ALLOWED_UPDATES, ['message', 'edited_message', 'channel_post', 'message_reaction', 'message_reaction_count']);
});


// ---------- v2 review tests ----------
const reqOf = (body, secret) => ({ method: 'POST', headers: secret === undefined ? { 'x-telegram-bot-api-secret-token': SECRET } : (secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret }), body });
const withId = (u, id) => Object.assign({ update_id: id }, u);
const chatDocs = (db) => [...db._store.keys()].filter((k) => k.startsWith('global_chat/'));

test('v2 false file type: HTML bytes labelled image/png are not stored; caption kept, no caption skipped', async () => {
    const db = dbWithConfig();
    const d = deps(db, { fetch: createFakeFetch(Object.assign({}, FILES, { d1: { path: 'documents/a.png' } }), { downloadContent: HTML }) });
    const r1 = await I.processUpdate(msg(30001, from(OTHER), { document: { file_id: 'd1', mime_type: 'image/png' }, caption: 'look' }), d);
    assert.strictEqual(r1.created, true);
    const a = db._store.get(gdoc(CHAT, 30001)); assert.strictEqual(a.text, 'look'); assert.ok(!a.imageUrl && !a.gifUrl);
    const r2 = await I.processUpdate(msg(30002, from(OTHER), { photo: [{ file_id: 'p1' }] }), d);
    assert.strictEqual(r2.skipped, 'empty_or_media_unavailable');
    assert.strictEqual(d.bucket._saved.length, 0);
});

test('v2 stored extension and Content-Type come only from the bytes (PNG bytes named .jpg)', async () => {
    const db = dbWithConfig();
    const d = deps(db, { fetch: createFakeFetch({ p1: { path: 'photos/file_1.jpg' } }, { downloadContent: PNG }) });
    await I.processUpdate(msg(30003, from(OTHER), { photo: [{ file_id: 'p1' }] }), d);
    assert.strictEqual(d.bucket._saved.length, 1);
    assert.ok(d.bucket._saved[0].objectPath.endsWith('.png'), d.bucket._saved[0].objectPath);
    assert.strictEqual(d.bucket._saved[0].contentType, 'image/png');
    for (const [buf, t] of [[JPEG, 'jpg'], [PNG, 'png'], [GIF, 'gif'], [WEBP, 'webp']]);
    assert.strictEqual(I.detectImageType(MP4), null);
    assert.strictEqual(I.detectImageType(HTML), null);
    assert.strictEqual(I.detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
});

test('v2 animations: MP4 keeps caption only; a real GIF animation is stored as .gif', async () => {
    const db = dbWithConfig();
    const d = deps(db);
    await I.processUpdate(msg(30004, from(OTHER), { animation: { file_id: 'a1' } }), d);
    assert.ok(!db._store.has(gdoc(CHAT, 30004)), 'MP4 animation without caption is skipped');
    const d2 = deps(db, { fetch: createFakeFetch({ a1: { path: 'animations/a.mp4' } }, { downloadContent: GIF }) });
    await I.processUpdate(msg(30005, from(OTHER), { animation: { file_id: 'a1' }, caption: 'gif' }), d2);
    const a = db._store.get(gdoc(CHAT, 30005)); assert.ok(a.gifUrl && a.gifUrl.includes('.gif'));
    assert.strictEqual(d2.bucket._saved[0].contentType, 'image/gif');
});

test('v2 oversized sticker: declared sticker size over 10 MB is not downloaded; caption kept', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const r = await I.processUpdate(msg(30006, from(OTHER), { sticker: { file_id: 's1', emoji: '😀', file_size: 11 * 1024 * 1024 }, caption: 'big sticker' }), d);
    assert.strictEqual(r.created, true);
    assert.strictEqual(d.fetch.calls.length, 0, 'no getFile or download');
    const a = db._store.get(gdoc(CHAT, 30006)); assert.strictEqual(a.text, 'big sticker'); assert.ok(!a.imageUrl);
    const r2 = await I.processUpdate(msg(30007, from(OTHER), { sticker: { file_id: 's1', emoji: '😀', file_size: 11 * 1024 * 1024 } }), d);
    assert.strictEqual(r2.skipped, 'empty_or_media_unavailable', 'no caption: skipped');
    assert.strictEqual(d.fetch.calls.length, 0, 'no getFile or download');
});

test('v2 oversized file: getFile file_size over 10 MB skips the download', async () => {
    const db = dbWithConfig();
    const base = createFakeFetch(FILES);
    const f = async (url, o) => {
        if (url.endsWith('/getFile')) { f.calls.push('getFile'); return { ok: true, status: 200, json: async () => ({ ok: true, result: { file_path: 'photos/x.jpg', file_size: 15 * 1024 * 1024 } }) }; }
        f.calls.push('download'); return base(url, o);
    };
    f.calls = [];
    const d = deps(db, { fetch: f });
    const r = await I.processUpdate(msg(30008, from(OTHER), { photo: [{ file_id: 'p1' }], caption: 'huge' }), d);
    assert.strictEqual(r.created, true);
    assert.deepStrictEqual(f.calls, ['getFile']);
    assert.ok(!db._store.get(gdoc(CHAT, 30008)).imageUrl);
});

test('v2 stream passing 10 MB stops reading and cancels; nothing stored', async () => {
    const db = dbWithConfig();
    const big = Buffer.concat([JPEG, Buffer.alloc(11 * 1024 * 1024, 3)]);
    const d = deps(db, { fetch: createFakeFetch(FILES, { downloadContent: big }) });
    const r = await I.processUpdate(msg(30009, from(OTHER), { photo: [{ file_id: 'p1' }], caption: 'stream' }), d);
    assert.strictEqual(r.created, true);
    assert.strictEqual(d.bucket._saved.length, 0);
    assert.ok(!db._store.get(gdoc(CHAT, 30009)).imageUrl);
    // unit: reader stops early and cancels
    let reads = 0, cancelled = false;
    const chunk = new Uint8Array(1024 * 1024);
    const res = { body: { getReader: () => ({ async read() { reads++; return { done: false, value: chunk }; }, async cancel() { cancelled = true; } }) } };
    const out = await I.readBodyLimited(res, 10 * 1024 * 1024);
    assert.strictEqual(out.tooBig, true); assert.strictEqual(cancelled, true); assert.ok(reads <= 11, 'reads ' + reads);
    // content-length over the limit: not read at all
    let got = false;
    const res2 = { headers: { get: () => String(20 * 1024 * 1024) }, body: { cancel: async () => {}, getReader: () => ({ async read() { got = true; return { done: true }; } }) } };
    assert.strictEqual((await I.readBodyLimited(res2, 10 * 1024 * 1024)).tooBig, true);
    assert.strictEqual(got, false);
});

test('v2 same update twice through the webhook: one doc, second is a duplicate', async () => {
    const db = dbWithConfig(); const d = deps(db);
    const u = withId(msg(30010, from(PHIL), { text: 'twice' }), 900001);
    const a = await I.handleWebhookRequest(reqOf(u), d);
    const b = await I.handleWebhookRequest(reqOf(u), d);
    assert.strictEqual(a.status, 200); assert.strictEqual(b.status, 200);
    assert.deepStrictEqual(chatDocs(db), [gdoc(CHAT, 30010)]);
});

test('v2 wrong or missing secret: 200, no reads, writes, downloads or rate counts', async () => {
    for (const secret of ['wrong-secret', null]) {
        const db = dbWithConfig(); const d = deps(db);
        const before = db._store.size;
        const r = await I.handleWebhookRequest(reqOf(withId(msg(30011, from(PHIL), { photo: [{ file_id: 'p1' }] }), 900002), secret), d);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(db._store.size, before);
        assert.strictEqual(d.fetch.calls.length, 0);
    }
    const db = dbWithConfig(); const d = deps(db, { env: { TG_BOT_TOKEN: TOKEN } });
    const before = db._store.size;
    assert.strictEqual((await I.handleWebhookRequest(reqOf(msg(30012, from(PHIL), { text: 'x' })), d)).status, 200);
    assert.strictEqual(db._store.size, before, 'unset secret rejects');
    assert.strictEqual((await I.handleWebhookRequest({ method: 'GET', headers: {} }, deps(db))).status, 405);
});

test('v2 anonymous admin post stays "Telegram"; reaction from someone other than Phil never gets Phil uid', async () => {
    const db = dbWithConfig({ 'global_chat/g1': { text: 'from app', uid: 'u1', telegramMsgId: '30020', telegramChatId: String(CHAT) } });
    const d = deps(db);
    await I.handleWebhookRequest(reqOf(msg(30013, { id: ANON_BOT, is_bot: true, username: 'GroupAnonymousBot', first_name: 'Group' }, { sender_chat: { id: CHAT }, text: 'anon' })), d);
    const an = db._store.get(gdoc(CHAT, 30013));
    assert.strictEqual(an.uid, 'tg_' + ANON_BOT); assert.strictEqual(an.name, 'Telegram');
    await I.handleWebhookRequest(reqOf(react(30020, from(OTHER), [], ['🔥'])), d);
    await I.handleWebhookRequest(reqOf({ message_reaction: { chat: { id: CHAT }, message_id: 30020, actor_chat: { id: CHAT }, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '🔥' }] } }), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '🔥': ['tg_' + OTHER, 'tg_' + ANON_BOT] }, 'other senders never react as Phil');
    await I.handleWebhookRequest(reqOf(react(30020, from(PHIL), [], ['🔥'])), d);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '🔥': ['tg_' + OTHER, 'tg_' + ANON_BOT, PHIL_UID] }, 'Phil reaction on a Global-origin message still shows');
});

test('v2 client-made tg_ doc: not a duplicate, copy goes to alternate id, reactions never touch the client doc', async () => {
    const squat = { text: 'mine', uid: 'u5', name: 'Someone' };
    const db = dbWithConfig({ [gdoc(CHAT, 30030)]: squat, 'global_chat/g2': { text: 'app', uid: 'u1', telegramMsgId: '30031', telegramChatId: String(CHAT) }, [gdoc(CHAT, 30031)]: Object.assign({}, squat) });
    const d = deps(db);
    const r = await I.processUpdate(msg(30030, from(OTHER), { text: 'real telegram post' }), d);
    assert.strictEqual(r.created, true);
    assert.deepStrictEqual(db._store.get(gdoc(CHAT, 30030)), squat, 'client doc untouched');
    const alt = db._store.get(gdoc(CHAT, 30030) + '_m');
    assert.ok(alt && alt.source === 'telegram' && alt.text === 'real telegram post');
    const again = await I.processUpdate(msg(30030, from(OTHER), { text: 'real telegram post' }), d);
    assert.strictEqual(again.skipped, 'duplicate');
    // reaction on the Telegram post goes to the alternate copy only
    await I.processUpdate(react(30030, from(PHIL), [], ['👍']), d);
    assert.deepStrictEqual(db._store.get(gdoc(CHAT, 30030) + '_m').reactions, { '👍': [PHIL_UID] });
    assert.ok(!db._store.get(gdoc(CHAT, 30030)).reactions);
    // reaction on a Global-origin message whose tg_ id is squatted goes to the app message
    await I.processUpdate(react(30031, from(PHIL), [], ['👍']), d);
    assert.deepStrictEqual(db._store.get('global_chat/g2').reactions, { '👍': [PHIL_UID] });
    assert.ok(!db._store.get(gdoc(CHAT, 30031)).reactions);
    // edit reaches the alternate copy
    await I.processUpdate({ edited_message: msg(30030, from(OTHER), { text: 'edited' }).message }, d);
    assert.strictEqual(db._store.get(gdoc(CHAT, 30030) + '_m').text, 'edited');
    assert.strictEqual(db._store.get(gdoc(CHAT, 30030)).text, 'mine');
    // both ids squatted: skipped and logged
    const db2 = dbWithConfig({ [gdoc(CHAT, 30032)]: squat, [gdoc(CHAT, 30032) + '_m']: squat });
    const r2 = await I.processUpdate(msg(30032, from(OTHER), { text: 'x' }), deps(db2));
    assert.strictEqual(r2.skipped, 'id_occupied');
    assert.ok(logLines.some((l) => l.includes('alternate bridged id also used')));
});

test('v2 rate caps: other sender 20 per 10 min, overall 300, Phil 120; capped returns 200; redelivery not counted twice', async () => {
    assert.strictEqual(I.RATE_SENDER_MAX, 20); assert.strictEqual(I.RATE_GLOBAL_MAX, 300); assert.strictEqual(I.RATE_PHIL_MAX, 120);
    const db = dbWithConfig(); const d = deps(db, { now: 1798078000000 });
    for (let i = 0; i < 20; i++) assert.strictEqual((await I.handleWebhookRequest(reqOf(withId(msg(30100 + i, from(OTHER), { text: 'm' + i }), 910000 + i)), d)).status, 200);
    assert.strictEqual(chatDocs(db).length, 20);
    // redelivery of an already counted update is not counted again (still a duplicate)
    await I.handleWebhookRequest(reqOf(withId(msg(30100, from(OTHER), { text: 'm0' }), 910000)), d);
    const r = await I.handleWebhookRequest(reqOf(withId(msg(30150, from(OTHER), { text: 'over' }), 910050)), d);
    assert.strictEqual(r.status, 200);
    assert.ok(!db._store.has(gdoc(CHAT, 30150)), 'capped sender post not written');
    // Phil still allowed, with his own higher cap
    await I.handleWebhookRequest(reqOf(withId(msg(30151, from(PHIL), { text: 'phil' }), 910051)), d);
    assert.ok(db._store.has(gdoc(CHAT, 30151)));
    // next window resets
    const d2 = deps(db, { now: 1798078000000 + I.RATE_WINDOW_MS });
    await I.handleWebhookRequest(reqOf(withId(msg(30152, from(OTHER), { text: 'later' }), 910052)), d2);
    assert.ok(db._store.has(gdoc(CHAT, 30152)));
});

test('v2 overall cap 300 across senders; Phil cap 120', async () => {
    const db = dbWithConfig(); const d = deps(db, { now: 1798078000000 });
    for (let i = 0; i < 300; i++) {
        const sender = 600000000 + Math.floor(i / 20);
        await I.handleWebhookRequest(reqOf(withId(msg(31000 + i, from(sender), { text: 'x' }), 920000 + i)), d);
    }
    assert.strictEqual(chatDocs(db).length, 300);
    await I.handleWebhookRequest(reqOf(withId(msg(31500, from(PHIL), { text: 'phil over overall' }), 920500)), d);
    assert.ok(!db._store.has(gdoc(CHAT, 31500)), 'overall cap applies to everyone');
    const db2 = dbWithConfig(); const d2 = deps(db2, { now: 1798078000000 });
    for (let i = 0; i < 121; i++) await I.handleWebhookRequest(reqOf(withId(msg(32000 + i, from(PHIL), { text: 'p' }), 930000 + i)), d2);
    assert.strictEqual(chatDocs(db2).length, 120);
});

test('v2 kill switch on: 200, no writes, no downloads', async () => {
    const db = dbWithConfig({ 'config/killSwitch': { enabled: true, mode: 'offline' } });
    const d = deps(db);
    const before = db._store.size;
    const r = await I.handleWebhookRequest(reqOf(withId(msg(30300, from(PHIL), { photo: [{ file_id: 'p1' }], caption: 'c' }), 940000)), d);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(db._store.size, before);
    assert.strictEqual(d.fetch.calls.length, 0);
    assert.strictEqual(d.bucket._saved.length, 0);
    const db2 = dbWithConfig({ 'config/killSwitch': { enabled: false } });
    await I.handleWebhookRequest(reqOf(withId(msg(30301, from(PHIL), { text: 'on' }), 940001)), deps(db2));
    assert.ok(db2._store.has(gdoc(CHAT, 30301)), 'switch off: normal');
    // unreadable kill switch fails closed
    const db3 = dbWithConfig({}, { failReads: (p) => p === 'config/killSwitch' });
    const b3 = db3._store.size;
    assert.strictEqual((await I.handleWebhookRequest(reqOf(msg(30302, from(PHIL), { text: 'x' })), deps(db3))).status, 200);
    assert.strictEqual(db3._store.size, b3);
});

test('v2 permanent error: 500 while retries remain, 200 after 10 tries or 2 hours; log has no text', async () => {
    const db = dbWithConfig({}, { failChatSets: true });
    const d = deps(db, { now: 1798078000000 });
    const u = withId(msg(30400, from(PHIL), { text: 'secret words here' }), 950000);
    const codes = [];
    for (let i = 0; i < 10; i++) codes.push((await I.handleWebhookRequest(reqOf(u), d)).status);
    assert.deepStrictEqual(codes.slice(0, 9), Array(9).fill(500));
    assert.strictEqual(codes[9], 200);
    assert.ok(logLines.some((l) => l.includes('dropped update after repeated failures')));
    assert.ok(!logLines.some((l) => l.includes('secret words here')));
    // age: second failure after 2 hours drops
    const db2 = dbWithConfig({}, { failChatSets: true });
    const u2 = withId(msg(30401, from(PHIL), { text: 'y' }), 950001);
    assert.strictEqual((await I.handleWebhookRequest(reqOf(u2), deps(db2, { now: 1798078000000 }))).status, 500);
    assert.strictEqual((await I.handleWebhookRequest(reqOf(u2), deps(db2, { now: 1798078000000 + 2 * 60 * 60 * 1000 }))).status, 200);
});

test('v2 rules: clients cannot create global_chat ids starting with tg_', () => {
    const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /global_chat/{msgId} {'));
    const create = block.slice(block.indexOf('allow create:'), block.indexOf('allow update:'));
    assert.ok(create.includes('!tgReservedId()'));
    assert.ok(block.includes("msgId.matches('^tg_.*')"));
});

test('unstreamable download is refused without reading the whole file', async () => {
    let readWhole = false;
    const res = { arrayBuffer: async () => { readWhole = true; return new ArrayBuffer(1); } };
    const out = await I.readBodyLimited(res, 10 * 1024 * 1024);
    assert.strictEqual(out.noStream, true);
    assert.strictEqual(readWhole, false);
    const db = dbWithConfig();
    const d = deps(db, { fetch: createFakeFetch(FILES, { noStream: true }) });
    await I.processUpdate(msg(30500, from(PHIL), { photo: [{ file_id: 'p1' }], caption: 'caption stays' }), d);
    assert.strictEqual(d.bucket._saved.length, 0);
    const doc = db._store.get(gdoc(CHAT, 30500));
    assert.strictEqual(doc.text, 'caption stays');
    assert.ok(!doc.imageUrl);
});

test('webhook write failures: image and reaction writes return 500, then succeed on retry', async () => {
    const opts = { failChatSets: true };
    const db = dbWithConfig({ 'global_chat/g1': { text: 'app', telegramMsgId: '30510', reactions: {} } }, opts);
    const d = deps(db);
    const image = withId(msg(30511, from(PHIL), { photo: [{ file_id: 'p1' }], caption: 'retry image' }), 950100);
    assert.strictEqual((await I.handleWebhookRequest(reqOf(image), d)).status, 500);
    assert.ok(!db._store.has(gdoc(CHAT, 30511)));
    opts.failChatSets = false;
    assert.strictEqual((await I.handleWebhookRequest(reqOf(image), d)).status, 200);
    assert.ok(db._store.get(gdoc(CHAT, 30511)).imageUrl);

    const original = db.runTransaction.bind(db);
    db.runTransaction = async (fn) => original(async (tx) => fn(Object.assign({}, tx, {
        update: (r, patch) => { if (r.path === 'global_chat/g1') throw new Error('UNAVAILABLE'); return tx.update(r, patch); },
    })));
    const reaction = withId(react(30510, from(PHIL), [], ['👍']), 950101);
    assert.strictEqual((await I.handleWebhookRequest(reqOf(reaction), d)).status, 500);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, {});
    db.runTransaction = original;
    assert.strictEqual((await I.handleWebhookRequest(reqOf(reaction), d)).status, 200);
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, { '👍': [PHIL_UID] });
});

test('rules: only admin-claimed clients can mark a new message as Telegram', () => {
    const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /global_chat/{msgId} {'));
    const b = block.slice(0, block.indexOf('allow delete:'));
    const create = b.slice(b.indexOf('allow create:'), b.indexOf('allow update:'));
    const parts = create.split('// Telegram bridge messages');
    assert.strictEqual(parts.length, 2);
    const allowed = parts[0].slice(parts[0].indexOf('keys().hasOnly('), parts[0].indexOf('])') + 2);
    assert.ok(!allowed.includes("'source'") && !allowed.includes("'tgMsgId'") && !allowed.includes("'telegramMsgId'"));
    assert.ok(parts[1].includes('isAdmin()'));
    const update = b.slice(b.indexOf('allow update:'));
    assert.ok(!update.includes("'source'") && !update.includes("'tgMsgId'"));
});

chain.then(() => {
    const leak = logLines.filter((l) => /20001|20010|gm plebs|chart|philAppUid|719000369|FAKE_TOKEN|api\.telegram\.org/.test(l));
    if (leak.length) { failed++; console.log('  FAIL logs leak ids/text/tokens: ' + leak.length + ' lines'); } else { passed++; console.log('  ok  logs carry no ids, text or tokens'); }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
