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
        async set(d) { store.set(p, JSON.parse(JSON.stringify(d))); },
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
                set: (r, d) => { store.set(r.path, JSON.parse(JSON.stringify(d))); },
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
    assert.ok(a.imageUrl.startsWith('https://firebasestorage.googleapis.com/'));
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

test('reactions by other users, anonymous admins, reaction counts, unknown mapping are ignored', async () => {
    const db = dbWithConfig({ 'global_chat/g1': { text: 'app', telegramMsgId: '18191', reactions: {} } }); const d = deps(db);
    const r1 = await I.processUpdate(react(18191, from(OTHER), [], ['🔥']), d);
    const r2 = await I.processUpdate({ message_reaction: { chat: { id: CHAT }, message_id: 18191, actor_chat: { id: CHAT }, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '🔥' }] } }, d);
    const r3 = await I.processUpdate({ message_reaction_count: { chat: { id: CHAT }, message_id: 18191, reactions: [] } }, d);
    const r4 = await I.processUpdate(react(999999, from(PHIL), [], ['🔥']), d);
    assert.strictEqual(r1.skipped, 'reaction_sender_not_phil');
    assert.strictEqual(r2.skipped, 'reaction_sender_not_phil');
    assert.strictEqual(r3.skipped, 'anonymous_reaction_count');
    assert.strictEqual(r4.skipped, 'reaction_no_mapping');
    assert.deepStrictEqual(db._store.get('global_chat/g1').reactions, {});
    // Phil not configured: nobody's reaction counts
    const db2 = createFakeDb({ 'global_chat/g1': { text: 'app', telegramMsgId: '18191', reactions: {} } });
    const r5 = await I.processUpdate(react(18191, from(PHIL), [], ['🔥']), deps(db2));
    assert.strictEqual(r5.skipped, 'reaction_sender_not_phil');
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

chain.then(() => {
    const leak = logLines.filter((l) => /20001|20010|gm plebs|chart|philAppUid|719000369|FAKE_TOKEN|api\.telegram\.org/.test(l));
    if (leak.length) { failed++; console.log('  FAIL logs leak ids/text/tokens: ' + leak.length + ' lines'); } else { passed++; console.log('  ok  logs carry no ids, text or tokens'); }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
