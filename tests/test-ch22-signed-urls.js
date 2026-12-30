'use strict';
// Channel 22 signed media links: token sign/verify, Worker, callable access.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const token = require('../functions/src/ch22MediaToken.js');
const media = require('../functions/src/ch22MediaAccess.js');

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
    try {
        const r = fn();
        if (r && typeof r.then === 'function') {
            pending.push(r.then(function () { console.log('✅ ' + name); passed++; }, function (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }));
            return;
        }
        console.log('✅ ' + name); passed++;
    } catch (err) { console.log('❌ ' + name + ': ' + err.message); failed++; }
}

const SECRET = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const KEY = 'o/' + '1'.repeat(32) + '.mp4';
const KEY2 = 'o/' + '2'.repeat(32) + '.mp4';
const NOW = Date.parse('2027-01-04T12:00:00Z');

function parts(u) {
    const url = new URL(u);
    return { pathname: url.pathname, exp: url.searchParams.get('exp'), sig: url.searchParams.get('sig') };
}

test('token: a fresh signed URL verifies, and lives about 15 minutes', function () {
    const u = token.signMediaUrl(SECRET, KEY, NOW);
    const p = parts(u);
    assert.strictEqual(p.pathname, '/' + KEY);
    assert.strictEqual(Number(p.exp) - Math.floor(NOW / 1000), 15 * 60);
    assert.deepStrictEqual(token.verifyMediaToken(SECRET, p.pathname, p, NOW), { ok: true, reason: '' });
    assert.ok(u.startsWith('https://media.bitcoineducation.quest/o/'));
});

test('token: expired link is refused', function () {
    const p = parts(token.signMediaUrl(SECRET, KEY, NOW));
    assert.strictEqual(token.verifyMediaToken(SECRET, p.pathname, p, NOW + 15 * 60 * 1000 - 1000).ok, true);
    const r = token.verifyMediaToken(SECRET, p.pathname, p, NOW + 15 * 60 * 1000);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'expired');
});

test('token: tampered signature, expiry or secret is refused', function () {
    const p = parts(token.signMediaUrl(SECRET, KEY, NOW));
    const flipped = p.sig.slice(0, -1) + (p.sig.slice(-1) === '0' ? '1' : '0');
    assert.strictEqual(token.verifyMediaToken(SECRET, p.pathname, { exp: p.exp, sig: flipped }, NOW).ok, false);
    assert.strictEqual(token.verifyMediaToken(SECRET, p.pathname, { exp: String(Number(p.exp) + 60), sig: p.sig }, NOW).ok, false);
    assert.strictEqual(token.verifyMediaToken(OTHER, p.pathname, p, NOW).ok, false);
    assert.strictEqual(token.verifyMediaToken(SECRET, p.pathname, { exp: p.exp, sig: '' }, NOW).ok, false);
    assert.strictEqual(token.verifyMediaToken('', p.pathname, p, NOW).reason, 'no-secret');
    assert.strictEqual(token.signMediaUrl('short', KEY, NOW), '');
});

test('token: a link for one object does not work for another path', function () {
    const p = parts(token.signMediaUrl(SECRET, KEY, NOW));
    assert.strictEqual(token.verifyMediaToken(SECRET, '/' + KEY2, p, NOW).reason, 'bad-signature');
    const vtt = '/' + KEY.replace('.mp4', '.vtt');
    assert.strictEqual(token.verifyMediaToken(SECRET, vtt, p, NOW).reason, 'bad-signature');
});

test('token: only random-key paths are accepted (old public names, traversal, listing refused)', function () {
    ['/originals/v1/old-public-name.mp4', '/o/' + '1'.repeat(31) + '.mp4', '/o/' + '1'.repeat(32) + '.exe',
        '/o/../o/' + '1'.repeat(32) + '.mp4', '/', '/o/' + 'A'.repeat(32) + '.mp4'].forEach(function (bad) {
        assert.strictEqual(token.normalizeKey(bad), '', bad);
        assert.strictEqual(token.signMediaUrl(SECRET, bad, NOW), '', bad);
    });
    const p = parts(token.signMediaUrl(SECRET, KEY, NOW));
    assert.strictEqual(token.verifyMediaToken(SECRET, '/' + KEY + '/', p, NOW).reason, 'bad-path');
});

test('token: an expiry set far in the future is refused', function () {
    const exp = String(Math.floor(NOW / 1000) + 6 * 3600);
    const sig = require('crypto').createHmac('sha256', SECRET).update(token.signingString('/' + KEY, exp)).digest('hex');
    assert.strictEqual(token.verifyMediaToken(SECRET, '/' + KEY, { exp: exp, sig: sig }, NOW).reason, 'exp-too-far');
});

// ---------------- Worker
let workerMod = null;
function loadWorker() {
    if (!workerMod) workerMod = import(pathToFileURL(path.join(root, 'workers/ch22-media/worker.js')).href);
    return workerMod;
}

function fakeBucket(objects) {
    return {
        head: async function (k) { const o = objects[k]; return o ? { size: o.length, httpEtag: '"e"', httpMetadata: {} } : null; },
        get: async function (k, opts) {
            const o = objects[k];
            if (!o) return null;
            const buf = opts && opts.range ? o.subarray(opts.range.offset, opts.range.offset + opts.range.length) : o;
            return { body: buf, size: o.length, httpEtag: '"e"' };
        },
    };
}

const BODY = Buffer.alloc(1000, 7);
const workerEnv = { CH22_MEDIA_HMAC_SECRET: SECRET, BQ_MEDIA: fakeBucket({ [KEY]: BODY, ['o/' + '3'.repeat(32) + '.vtt']: Buffer.from('WEBVTT') }) };

async function wfetch(url, init) {
    const mod = await loadWorker();
    return mod.default.fetch(new Request(url, init || {}), workerEnv);
}

function signedNow(key) {
    return token.signMediaUrl(SECRET, key, Date.now());
}

test('worker: no token at all is refused with 403', async function () {
    const r = await wfetch('https://media.bitcoineducation.quest/' + KEY);
    assert.strictEqual(r.status, 403);
});

test('worker: valid token streams the object, Range gives 206', async function () {
    const u = signedNow(KEY);
    const full = await wfetch(u, { headers: { Origin: 'https://bitcoineducation.quest' } });
    assert.strictEqual(full.status, 200);
    assert.strictEqual((await full.arrayBuffer()).byteLength, 1000);
    assert.strictEqual(full.headers.get('Access-Control-Allow-Origin'), 'https://bitcoineducation.quest');
    assert.strictEqual(full.headers.get('Cache-Control'), 'private, no-store');
    const part = await wfetch(u, { headers: { Range: 'bytes=100-199' } });
    assert.strictEqual(part.status, 206);
    assert.strictEqual(part.headers.get('Content-Range'), 'bytes 100-199/1000');
    assert.strictEqual((await part.arrayBuffer()).byteLength, 100);
    const tail = await wfetch(u, { headers: { Range: 'bytes=-10' } });
    assert.strictEqual(tail.status, 206);
    assert.strictEqual(tail.headers.get('Content-Range'), 'bytes 990-999/1000');
    const bad = await wfetch(u, { headers: { Range: 'bytes=5000-' } });
    assert.strictEqual(bad.status, 416);
    const head = await wfetch(u, { method: 'HEAD' });
    assert.strictEqual(head.status, 200);
    assert.strictEqual(head.headers.get('Content-Length'), '1000');
});

test('worker: captions are served with a valid token', async function () {
    const r = await wfetch(signedNow('o/' + '3'.repeat(32) + '.vtt'));
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('Content-Type').startsWith('text/vtt'));
});

test('worker: expired, tampered and wrong-path tokens are refused', async function () {
    const expired = token.signMediaUrl(SECRET, KEY, Date.now() - 16 * 60 * 1000);
    assert.strictEqual((await wfetch(expired)).status, 403);
    const u = new URL(signedNow(KEY));
    const sig = u.searchParams.get('sig');
    u.searchParams.set('sig', sig.slice(0, -1) + (sig.slice(-1) === '0' ? '1' : '0'));
    assert.strictEqual((await wfetch(u.href)).status, 403);
    const other = new URL(signedNow(KEY2));
    other.pathname = '/' + KEY;
    assert.strictEqual((await wfetch(other.href)).status, 403);
    const stretched = new URL(signedNow(KEY));
    stretched.searchParams.set('exp', String(Number(stretched.searchParams.get('exp')) + 120));
    assert.strictEqual((await wfetch(stretched.href)).status, 403);
});

test('worker: old public names, other paths and listing are never served', async function () {
    for (const p of ['/originals/v1/old-public-name.mp4', '/', '/o/', '/originals/v1/']) {
        const r = await wfetch('https://media.bitcoineducation.quest' + p + '?list-type=2');
        assert.strictEqual(r.status, 404, p);
    }
    const missing = await wfetch(signedNow('o/' + '9'.repeat(32) + '.mp4'));
    assert.strictEqual(missing.status, 404);
    const post = await wfetch(signedNow(KEY), { method: 'POST' });
    assert.strictEqual(post.status, 405);
});

test('worker: a missing Worker secret fails closed', async function () {
    const mod = await loadWorker();
    const r = await mod.default.fetch(new Request(signedNow(KEY)), { BQ_MEDIA: workerEnv.BQ_MEDIA });
    assert.strictEqual(r.status, 403);
});

test('worker and function agree on the signing format', async function () {
    const mod = await loadWorker();
    const u = new URL(signedNow(KEY));
    const now = Math.floor(Date.now() / 1000);
    assert.strictEqual(await mod._test.verify(SECRET, u.pathname, u.searchParams.get('exp'), u.searchParams.get('sig'), now), '');
    assert.strictEqual(await mod._test.verify(OTHER, u.pathname, u.searchParams.get('exp'), u.searchParams.get('sig'), now), 'bad-signature');
    const src = fs.readFileSync(path.join(root, 'workers/ch22-media/worker.js'), 'utf8');
    assert.ok(src.includes("'" + token.SIG_CONTEXT + "'"));
});

// ---------------- access decision
const LATER = Date.parse('2027-01-10T12:00:00Z');
const PAID = { prepaidUntilMs: LATER + 86400000, prepaidPlan: 'monthly' };
const USER = { uid: 'u', token: {} };
function acc(o) { return media.ch22MediaAccess(Object.assign({ signedIn: true, user: {}, auth: USER, access: 'premium', videoId: 'bq-originals-01', nowMs: LATER }, o)); }

test('access: Premium member is allowed', function () { assert.strictEqual(acc({ entitlement: PAID }).allowed, true); });
test('access: free signed-in user is refused in premium state', function () {
    const r = acc({ entitlement: null });
    assert.strictEqual(r.allowed, false);
    assert.strictEqual(r.reason, 'ch22-premium-required');
    assert.strictEqual(acc({ entitlement: { prepaidUntilMs: LATER - 1000 } }).allowed, false);
});
test('access: signed-out is refused, even in open state', function () {
    assert.strictEqual(acc({ signedIn: false, entitlement: PAID }).reason, 'signed-out');
    assert.strictEqual(acc({ signedIn: false, access: 'open' }).allowed, false);
});
test('access: Kids accounts are refused even with Premium or admin', function () {
    [{ isMinor: true }, { under13: true }, { kidsMode: true }, { ageBand: 'minor' }, { accountType: 'kids' }].forEach(function (user) {
        assert.strictEqual(acc({ user: user, entitlement: PAID }).reason, 'ch22-restricted-account', JSON.stringify(user));
        assert.strictEqual(acc({ user: user, auth: { uid: 'k', token: { admin: true } } }).allowed, false);
    });
});
test('access: kid and classroom seats are refused', function () {
    [{ seat: true }, { familySeat: true }, { classroomSeat: true }, { student: true }, { role: 'student' },
        { premium: { active: true, seatRole: 'child' } }, { planOwnerUid: 'owner' }].forEach(function (user) {
        assert.strictEqual(acc({ user: user, entitlement: PAID }).allowed, false, JSON.stringify(user));
    });
});
test('access: admin claim counts as Premium', function () {
    assert.strictEqual(acc({ auth: { uid: 'a', token: { admin: true } } }).allowed, true);
});
test('access: open state lets signed-in non-Kids watch without Premium', function () {
    assert.strictEqual(acc({ access: 'open', entitlement: null }).allowed, true);
    assert.strictEqual(acc({ access: 'open', user: { isMinor: true } }).allowed, false);
});
test('access: before Jan 3 non-admins are refused on live, allowed on staging', function () {
    const before = Date.parse('2026-12-31T12:00:00Z');
    assert.strictEqual(acc({ entitlement: PAID, nowMs: before, projectId: 'bitcoin-education-archive' }).reason, 'ch22-not-launched');
    assert.strictEqual(acc({ entitlement: PAID, nowMs: before, projectId: 'bitcoin-quest-staging' }).allowed, true);
});
test('access: unknown or YouTube ids get no links', function () {
    assert.strictEqual(acc({ entitlement: PAID, videoId: 'zOQetZgXz48' }).reason, 'ch22-not-original');
    assert.strictEqual(acc({ entitlement: PAID, videoId: '' }).allowed, false);
});

test('map: only well-formed random keys are used', function () {
    const snap = function (data) { return { exists: true, data: function () { return data; } }; };
    const good = { items: { 'bq-originals-01': { mp4: KEY, vtt: 'o/' + '3'.repeat(32) + '.vtt', srt: 'o/' + '4'.repeat(32) + '.srt' } } };
    assert.deepStrictEqual(media.mediaKeysFor(snap(good), 'bq-originals-01'), { mp4: KEY, vtt: 'o/' + '3'.repeat(32) + '.vtt', srt: 'o/' + '4'.repeat(32) + '.srt' });
    assert.strictEqual(media.mediaKeysFor({ exists: false }, 'bq-originals-01'), null);
    assert.strictEqual(media.mediaKeysFor(snap(good), 'bq-originals-02'), null);
    assert.strictEqual(media.mediaKeysFor(snap({ items: { 'bq-originals-01': { mp4: 'originals/v1/x.mp4' } } }), 'bq-originals-01'), null);
    assert.strictEqual(media.mediaKeysFor(snap({ items: { 'bq-originals-01': { mp4: KEY, vtt: 'o/' + '3'.repeat(32) + '.mp4' } } }), 'bq-originals-01'), null);
});

// ---------------- callable
function fakeDb(state) {
    return {
        collection: function (name) {
            return { doc: function (id) { return { get: async function () {
                const v = (state[name] || {})[id];
                return { exists: v !== undefined, data: function () { return v; } };
            } }; } };
        },
    };
}
const MAP = { items: {
    'bq-originals-01': { mp4: KEY, vtt: 'o/' + '3'.repeat(32) + '.vtt', srt: 'o/' + '4'.repeat(32) + '.srt' },
} };

async function call(state, auth, data) {
    const { createHandler } = require('../functions/tctv-ch22-media-callable.js');
    const h = createHandler({ db: fakeDb(state), secret: function () { return SECRET; }, nowMs: function () { return LATER; }, isOffline: async function () { return false; } });
    try { return { ok: await h(data || { videoId: 'bq-originals-01' }, { auth: auth }) }; }
    catch (e) { return { err: e }; }
}
function baseState(extra) {
    return Object.assign({ users: { u: {} }, premium_entitlements: { u: PAID }, premium_config: { tctv_ch22: { access: 'premium' }, tctv_ch22_media: MAP } }, extra || {});
}
const AUTH = { uid: 'u', token: { firebase: { sign_in_provider: 'password' } } };

test('callable: Premium member gets signed video and caption links that verify', async function () {
    const r = await call(baseState(), AUTH);
    assert.ok(r.ok, r.err && r.err.message);
    const p = parts(r.ok.mediaUrl);
    assert.strictEqual(token.verifyMediaToken(SECRET, p.pathname, p, LATER).ok, true);
    const c = parts(r.ok.captionsVtt);
    assert.ok(c.pathname.endsWith('.vtt'));
    assert.strictEqual(token.verifyMediaToken(SECRET, c.pathname, c, LATER).ok, true);
    assert.ok(parts(r.ok.captionsSrt).pathname.endsWith('.srt'));
    assert.strictEqual(r.ok.expiresAtMs - LATER <= 15 * 60 * 1000, true);
    assert.strictEqual(JSON.stringify(r.ok).includes(SECRET), false);
});
test('callable: free user is refused', async function () {
    const r = await call(baseState({ premium_entitlements: {} }), AUTH);
    assert.strictEqual(r.err && r.err.code, 'permission-denied');
});
test('callable: Kids account is refused', async function () {
    const r = await call(baseState({ users: { u: { isMinor: true } } }), AUTH);
    assert.strictEqual(r.err && r.err.code, 'permission-denied');
});
test('callable: seat is refused', async function () {
    const r = await call(baseState({ users: { u: { familySeat: true } } }), AUTH);
    assert.strictEqual(r.err && r.err.code, 'permission-denied');
});
test('callable: signed-out and anonymous are refused', async function () {
    assert.strictEqual((await call(baseState(), null)).err.code, 'unauthenticated');
    assert.strictEqual((await call(baseState(), { uid: 'anon', token: { firebase: { sign_in_provider: 'anonymous' } } })).err.code, 'unauthenticated');
});
test('callable: missing key map fails closed', async function () {
    const r = await call(baseState({ premium_config: { tctv_ch22: { access: 'premium' } } }), AUTH);
    assert.strictEqual(r.err && r.err.code, 'failed-precondition');
});
test('callable: unreadable access switch is treated as premium', async function () {
    const r = await call(baseState({ premium_entitlements: {}, premium_config: { tctv_ch22: { access: 'weird' }, tctv_ch22_media: MAP } }), AUTH);
    assert.strictEqual(r.err && r.err.code, 'permission-denied');
});
test('callable enforces App Check and binds the secret with its own service account', function () {
    const src = fs.readFileSync(path.join(root, 'functions/tctv-ch22-media-callable.js'), 'utf8');
    assert.ok(src.includes('enforceAppCheck: true'));
    assert.ok(src.includes("defineSecret('CH22_MEDIA_HMAC_SECRET')"));
    assert.ok(src.includes("runtimeSa('getCh22MediaUrl')"));
    assert.ok(fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8').includes('exports.getCh22MediaUrl = getCh22MediaUrl;'));
    assert.ok(fs.readFileSync(path.join(root, 'ranking.js'), 'utf8').includes('getCh22MediaUrl: 1'));
});

// ---------------- public files carry no media URLs or keys
test('no public static file contains an Originals media URL or object key', function () {
    const ignore = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');
    assert.ok(ignore.includes('"functions/**"'));
    const offenders = [];
    // Server-only and non-hosted folders (see firebase.json).
    const privateDirs = ['functions', 'workers', 'tests', 'docs'];
    function scan(dir) {
        fs.readdirSync(path.join(root, dir), { withFileTypes: true }).forEach(function (entry) {
            const name = dir ? dir + '/' + entry.name : entry.name;
            if (entry.isDirectory()) {
                if (!dir && privateDirs.indexOf(entry.name) !== -1) return;
                if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.oss-scanner') return;
                scan(name);
                return;
            }
            if (!/\.(js|html|json|txt|xml)$/.test(name)) return;
            if (!fs.statSync(path.join(root, name)).isFile()) return;
            const s = fs.readFileSync(path.join(root, name), 'utf8');
            if (/media\.bitcoineducation\.quest\/originals\//.test(s) || /bitcoin-quest-originals-0[1-5]/.test(s) || /media\.bitcoineducation\.quest\/o\/[0-9a-f]{32}/.test(s)) offenders.push(name);
        });
    }
    scan('');
    assert.deepStrictEqual(offenders, []);
    ['tctv-originals.js', 'tctv-ch22-catalog.js', 'tctv-bq-originals-channel.js'].forEach(function (f) {
        const s = fs.readFileSync(path.join(root, f), 'utf8');
        assert.strictEqual(/CH22_MEDIA_HMAC_SECRET/.test(s), false, f + ' mentions the secret name');
    });
});

// ---------------- rekey script
test('rekey script plans 15 copies to distinct random keys and is dry by default', function () {
    const rk = require('../functions/scripts/ch22-media-rekey.js');
    const p = rk.plan();
    assert.strictEqual(p.copies.length, 15);
    const dests = p.copies.map(function (c) { return c.to; });
    assert.strictEqual(new Set(dests).size, 15);
    dests.forEach(function (d) { assert.ok(token.normalizeKey(d), d); });
    assert.strictEqual(Object.keys(p.items).length, 5);
    const src = fs.readFileSync(path.join(root, 'functions/scripts/ch22-media-rekey.js'), 'utf8');
    assert.ok(!/object['"\s,]+delete|r2 object delete/.test(src), 'script never deletes');
});

test('worker: both staging origins are allowed, unknown origins are not', async function () {
    for (const origin of ['https://bq-staging.pages.dev', 'https://dev.bitcoineducation.quest']) {
        const r = await wfetch(signedNow('o/' + '3'.repeat(32) + '.vtt'), { headers: { Origin: origin } });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('Access-Control-Allow-Origin'), origin);
        const pre = await wfetch('https://media.bitcoineducation.quest/' + KEY, { method: 'OPTIONS', headers: { Origin: origin } });
        assert.strictEqual(pre.status, 204);
        assert.strictEqual(pre.headers.get('Access-Control-Allow-Origin'), origin);
    }
    const bad = await wfetch(signedNow(KEY), { headers: { Origin: 'https://dev.bitcoineducation.quest.example.com' } });
    assert.strictEqual(bad.headers.get('Access-Control-Allow-Origin'), null);
});

test('rekey script refuses every map output path inside the repo root', function () {
    const os = require('os');
    const rk = require('../functions/scripts/ch22-media-rekey.js');
    const refused = [
        root,
        root + path.sep,
        path.join(root, 'map.json'),
        path.join(root, '..map.json'),
        path.join(root, 'assets', 'nested', 'map.json'),
        path.join(root, 'functions', 'map.json'),
        path.join(root, 'functions', '..', 'map.json'),
        root + '/../' + path.basename(root) + '/map.json'
    ];
    refused.forEach(function (p) {
        assert.throws(function () { rk.checkOutputPath(p); }, /--out must be outside the repo/, p);
    });
    assert.throws(function () { rk.checkOutputPath('map.json'); }, /absolute path/);
    assert.throws(function () { rk.checkOutputPath(''); }, /absolute path/);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch22-outpath-test-'));
    try {
        const outside = path.join(tmp, 'map.json');
        assert.strictEqual(rk.checkOutputPath(outside), outside);
        assert.strictEqual(rk.checkOutputPath(root + '-private-map.json'), root + '-private-map.json');

        const dirLink = path.join(tmp, 'repo-link');
        fs.symlinkSync(root, dirLink, 'dir');
        assert.throws(function () { rk.checkOutputPath(dirLink); }, /--out must be outside the repo/);
        assert.throws(function () { rk.checkOutputPath(path.join(dirLink, 'assets', 'map.json')); }, /--out must be outside the repo/);
        const dangling = path.join(tmp, 'dangling-link');
        fs.symlinkSync(path.join(root, 'ch22-test-nonexistent-map.json'), dangling);
        assert.throws(function () { rk.checkOutputPath(dangling); }, /--out must be outside the repo/);

    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
