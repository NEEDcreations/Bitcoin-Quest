// Dedicated Telegram media bucket: config, upload target, serving and IAM plan.
// Fakes only; no network.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.GCLOUD_PROJECT = 'bitcoin-quest-staging';
delete process.env.TELEGRAM_MEDIA_BUCKET;
const root = path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');
const admin = require(path.join(fnRoot, 'src', 'firebaseAdmin.js'));
if (!admin.apps.length) admin.initializeApp({ projectId: 'bitcoin-quest-staging' });
const cfg = require(path.join(fnRoot, 'src', 'telegramMediaBucket.js'));
const I = require(path.join(fnRoot, 'src', 'handleTelegramReaction.js'))._internal;

let passed = 0, failed = 0, chain = Promise.resolve();
function test(name, fn) {
    chain = chain.then(fn).then(
        () => { passed++; console.log('  ok  ' + name); },
        (e) => { failed++; console.log('  FAIL ' + name + ': ' + (e && e.stack || e)); });
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 7)]);
const CHAT = -1003827558565;

function setup() {
    const buckets = new Map();
    const requested = [];
    const named = (name) => {
        if (!buckets.has(name)) {
            const objects = new Map();
            buckets.set(name, {
                name, objects,
                file(p) {
                    const missing = () => Object.assign(new Error('missing'), { code: 404 });
                    return {
                        async save(buf, o) {
                            if (objects.has(p)) throw Object.assign(new Error('exists'), { code: 412 });
                            objects.set(p, { buf, o });
                        },
                        async getMetadata() {
                            if (!objects.has(p)) throw missing();
                            const x = objects.get(p);
                            return [{ contentType: x.o.contentType, size: String(x.buf.length), metadata: x.o.metadata.metadata }];
                        },
                        async download() {
                            if (!objects.has(p)) throw missing();
                            return [objects.get(p).buf];
                        },
                    };
                },
            });
        }
        return buckets.get(name);
    };
    const docs = new Map();
    const ref = (p) => ({
        id: p.split('/').pop(), path: p,
        async get() { return { exists: docs.has(p), ref: ref(p), data: () => docs.has(p) ? JSON.parse(JSON.stringify(docs.get(p))) : undefined }; },
    });
    const db = {
        doc: (p) => ref(p),
        collection: (c) => ({ doc: (id) => ref(c + '/' + id) }),
        async runTransaction(fn) {
            return fn({ get: (r) => r.get(), set: (r, d) => docs.set(r.path, d), update: (r, d) => docs.set(r.path, Object.assign({}, docs.get(r.path), d)) });
        },
    };
    const fetchFake = async (url) => {
        if (url.endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/a.jpg', file_size: JPEG.length } }));
        if (url.includes('/file/bot')) return new Response(JPEG);
        throw new Error('unexpected fetch');
    };
    const deps = { db, fetch: fetchFake, env: { TG_BOT_TOKEN: '803000550:FAKE', TG_WEBHOOK_SECRET: 'hook' }, skipConfigCache: true, Timestamp: { fromDate: (d) => d.toISOString() } };
    return { buckets, named, requested, docs, db, deps };
}

async function withStorage(s, fn) {
    const real = admin.storage;
    const fake = () => ({ bucket: (name) => { s.requested.push(name); return s.named(name); } });
    try {
        admin.storage = fake;
        return await fn();
    } finally {
        admin.storage = real;
    }
}
const photo = (id) => ({ message: { message_id: id, date: 1798078000, chat: { id: CHAT }, from: { id: 555, first_name: 'Tom' }, photo: [{ file_id: 'p' }], caption: 'pic' } });

test('bucket defaults to <project>-telegram-media and accepts a dedicated override', () => {
    assert.strictEqual(cfg.telegramMediaBucketFromEnv({ GCLOUD_PROJECT: 'bitcoin-education-archive' }), 'bitcoin-education-archive-telegram-media');
    assert.strictEqual(cfg.telegramMediaBucketFromEnv({ GCLOUD_PROJECT: 'bitcoin-quest-staging' }), 'bitcoin-quest-staging-telegram-media');
    assert.strictEqual(cfg.telegramMediaBucketFromEnv({ FIREBASE_CONFIG: JSON.stringify({ projectId: 'bitcoin-quest-staging' }) }), 'bitcoin-quest-staging-telegram-media');
    assert.strictEqual(cfg.telegramMediaBucketFromEnv({ GCLOUD_PROJECT: 'bitcoin-quest-staging', TELEGRAM_MEDIA_BUCKET: 'custom-tg-media' }), 'custom-tg-media');
    assert.strictEqual(cfg.telegramMediaBucketFromEnv({ GCLOUD_PROJECT: 'bitcoin-quest-staging', FIREBASE_STORAGE_BUCKET: 'bitcoin-education-archive.firebasestorage.app' }), 'bitcoin-quest-staging-telegram-media');
    for (const bad of ['bitcoin-education-archive.firebasestorage.app', 'x.appspot.com', 'bitcoin-education-archive-backups', 'bitcoin-quest-staging-backups-use1', 'bitcoin-education-archive-killswitch-exports', 'gs://bad', '../bad', 'Upper-Case']) {
        assert.throws(() => cfg.telegramMediaBucketFromEnv({ GCLOUD_PROJECT: 'bitcoin-education-archive', TELEGRAM_MEDIA_BUCKET: bad }), /invalid dedicated/, bad);
    }
});

test('webhook uploads to the dedicated bucket and serves a private link until the message is hidden or deleted', async () => {
    const s = setup();
    process.env.FIREBASE_STORAGE_BUCKET = 'bitcoin-education-archive.firebasestorage.app';
    try {
        await withStorage(s, async () => {
            await I.processUpdate(photo(1001), s.deps);
            assert.deepStrictEqual(s.requested, ['bitcoin-quest-staging-telegram-media']);
            const b = s.buckets.get('bitcoin-quest-staging-telegram-media');
            const [objectPath, saved] = Array.from(b.objects.entries())[0];
            assert.strictEqual(objectPath, 'chat-images/tg/' + CHAT + '_1001.jpg');
            assert.deepStrictEqual(saved.o.preconditionOpts, { ifGenerationMatch: 0 });
            assert.ok(!saved.o.metadata.metadata.firebaseStorageDownloadTokens);
            assert.ok(!saved.o.public && !saved.o.predefinedAcl);

            const docPath = 'global_chat/tg_' + CHAT + '_1001';
            const d = s.docs.get(docPath);
            const u = new URL(d.imageUrl);
            assert.strictEqual(u.host, 'us-central1-bitcoin-quest-staging.cloudfunctions.net');
            const req = { method: 'GET', path: u.pathname.replace('/handleTelegramWebhook', ''), query: { t: u.searchParams.get('t') } };
            const ok = await I.serveTelegramMedia(req, s.deps);
            assert.strictEqual(ok.status, 200);
            assert.deepStrictEqual(ok.body, JPEG);
            assert.strictEqual(ok.headers['Content-Type'], 'image/jpeg');
            assert.strictEqual(ok.headers['X-Content-Type-Options'], 'nosniff');

            assert.strictEqual((await I.serveTelegramMedia(Object.assign({}, req, { query: { t: '00000000-0000-0000-0000-000000000000' } }), s.deps)).status, 404);
            assert.strictEqual((await I.serveTelegramMedia(Object.assign({}, req, { query: {} }), s.deps)).status, 404);
            assert.strictEqual(await I.serveTelegramMedia({ method: 'GET', path: '/media/../secret' }, s.deps), null);

            s.docs.set(docPath, Object.assign({}, d, { hidden: true }));
            assert.strictEqual((await I.serveTelegramMedia(req, s.deps)).status, 404);
            s.docs.delete(docPath);
            assert.strictEqual((await I.serveTelegramMedia(req, s.deps)).status, 404);

            // Retry after the image was stored but the chat write failed reuses the link.
            const again = await I.uploadTelegramMedia({ fileId: 'p', kind: 'image' }, CHAT, 1001, s.deps);
            assert.strictEqual(again.url, d.imageUrl);

            process.env.TELEGRAM_MEDIA_BUCKET = 'custom-tg-media';
            await I.processUpdate(photo(1002), s.deps);
            assert.strictEqual(s.requested[s.requested.length - 1], 'custom-tg-media');
            assert.strictEqual(s.buckets.get('custom-tg-media').objects.size, 1);

            process.env.TELEGRAM_MEDIA_BUCKET = 'bitcoin-education-archive.firebasestorage.app';
            await assert.rejects(I.processUpdate(photo(1003), s.deps));
            assert.ok(!s.buckets.has('bitcoin-education-archive.firebasestorage.app'));
        });
    } finally {
        delete process.env.TELEGRAM_MEDIA_BUCKET;
        delete process.env.FIREBASE_STORAGE_BUCKET;
    }
});

test('IAM plan grants only creator and viewer on the dedicated bucket, live and staging', () => {
    for (const project of ['bitcoin-education-archive', 'bitcoin-quest-staging']) {
        const env = Object.assign({}, process.env);
        delete env.GCLOUD_PROJECT;
        delete env.FIREBASE_CONFIG;
        delete env.BQ_BACKUP_BUCKET;
        const out = execFileSync(process.execPath, [path.join(fnRoot, 'scripts', 'runtime-sa-plan.js'), '--project', project, '--json'], { env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
        const plan = JSON.parse(out.slice(out.indexOf('{\n  "project"')));
        const f = plan.functions.handleTelegramWebhook;
        assert.deepStrictEqual(f.bucketRoles, [
            { bucket: project + '-telegram-media', role: 'roles/storage.objectCreator' },
            { bucket: project + '-telegram-media', role: 'roles/storage.objectViewer' },
        ]);
        assert.deepStrictEqual(f.projectRoles, ['roles/datastore.user']);
        for (const [name, other] of Object.entries(plan.functions)) {
            assert.ok(!other.projectRoles.some((r) => r === undefined || String(r).includes('storage')), name + ' has a project-wide storage role');
            if (name !== 'handleTelegramWebhook') {
                assert.ok(!other.bucketRoles.some((b) => b.bucket === project + '-telegram-media'), name);
            }
        }
        const bi = plan.batches.findIndex((b) => b.fns.includes('handleTelegramWebhook'));
        const g = execFileSync(process.execPath, [path.join(fnRoot, 'scripts', 'runtime-sa-plan.js'), '--project', project, '--gcloud', String(bi + 1)], { env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
        for (const role of ['roles/storage.objectCreator', 'roles/storage.objectViewer']) {
            assert.ok(g.includes('gcloud storage buckets add-iam-policy-binding gs://' + project + '-telegram-media --member serviceAccount:fn-handle-telegram-webhook@' + project + '.iam.gserviceaccount.com --role ' + role), role);
        }
    }
});

test('lifecycle files delete Telegram media after 90 days live and 7 days on staging', () => {
    const read = (n) => JSON.parse(fs.readFileSync(path.join(root, 'docs', n), 'utf8'));
    assert.deepStrictEqual(read('telegram-media-lifecycle.json'), { rule: [{ action: { type: 'Delete' }, condition: { age: 90 } }] });
    assert.deepStrictEqual(read('telegram-media-lifecycle-staging.json'), { rule: [{ action: { type: 'Delete' }, condition: { age: 7 } }] });
});

chain.then(() => {
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
