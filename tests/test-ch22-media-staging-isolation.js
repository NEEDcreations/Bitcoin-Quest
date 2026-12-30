'use strict';
// Channel 22 signed media: staging and live stay separate.
// Staging must never bind the live bucket bq-media or use the live media host
// media.bitcoineducation.quest. Live stays as #599 intended.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const LIVE_HOST = 'media.bitcoineducation.quest';
const STAGING_HOST = 'media-staging.bitcoineducation.quest';
const LIVE_ORIGIN = 'https://' + LIVE_HOST;
const STAGING_ORIGIN = 'https://' + STAGING_HOST;
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const liveMentions = (s) => s.split(STAGING_HOST).join('').split(LIVE_HOST).length - 1;

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    try {
        const r = fn();
        if (r && typeof r.then === 'function') {
            pending.push(r.then(() => { console.log('ok ' + name); passed++; }, (e) => { console.log('FAIL ' + name + ': ' + e.message); failed++; }));
            return;
        }
        console.log('ok ' + name); passed++;
    } catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

function wranglerJs() {
    const candidates = [process.env.WRANGLER_JS,
        '/home/box/.npm/_npx/32026684e21afda6/node_modules/wrangler/bin/wrangler.js',
        path.join(root, 'node_modules/wrangler/bin/wrangler.js')].filter(Boolean);
    for (const c of candidates) if (fs.existsSync(c)) return c;
    return '';
}

test('wrangler: staging env binds only bq-media-staging, live binds bq-media', () => {
    const w = wranglerJs();
    assert.ok(w, 'wrangler not found');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch22-wcfg-'));
    const script = path.join(dir, 'read.cjs');
    const pkg = path.dirname(path.dirname(w));
    fs.writeFileSync(script, [
        'const w = require(' + JSON.stringify(pkg) + ');',
        'const cfg = ' + JSON.stringify(path.join(root, 'workers/ch22-media/wrangler.toml')) + ';',
        'const out = {};',
        'for (const env of [undefined, "staging"]) {',
        '  const c = w.unstable_readConfig({ config: cfg, ...(env ? { env } : {}) }, { hideWarnings: true });',
        '  out[env || "default"] = { name: c.name, r2: c.r2_buckets, routes: c.routes || [] };',
        '}',
        'process.stdout.write(JSON.stringify(out));',
    ].join('\n'));
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, WRANGLER_SEND_METRICS: 'false' } });
    fs.rmSync(dir, { recursive: true, force: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const cfg = JSON.parse(r.stdout);
    const stagingBuckets = (cfg.staging.r2 || []).map((b) => b.bucket_name);
    assert.deepStrictEqual(stagingBuckets, ['bq-media-staging']);
    assert.strictEqual(cfg.staging.name, 'ch22-media-staging');
    assert.notStrictEqual(cfg.staging.name, cfg.default.name);
    assert.deepStrictEqual(cfg.staging.routes.map((x) => x.pattern || x), [STAGING_HOST]);
    assert.strictEqual(liveMentions(JSON.stringify(cfg.staging)), 0);
    assert.deepStrictEqual((cfg.default.r2 || []).map((b) => b.bucket_name), ['bq-media']);
    assert.strictEqual(cfg.default.name, 'ch22-media');
    assert.deepStrictEqual(cfg.default.routes, []);
});

test('wrangler.toml: staging section names no live bucket or live media host', () => {
    const toml = read('workers/ch22-media/wrangler.toml');
    const i = toml.indexOf('[env.staging]');
    assert.ok(i > 0, 'no [env.staging]');
    const staging = toml.slice(i);
    assert.ok(!/bucket_name\s*=\s*"bq-media"/.test(staging));
    assert.strictEqual(liveMentions(staging), 0);
    const live = toml.slice(0, i);
    assert.ok(/bucket_name = "bq-media"/.test(live));
    assert.ok(!live.includes('bq-media-staging'));
});

const token = require('../functions/src/ch22MediaToken.js');
const KEY = 'o/' + '1'.repeat(32) + '.mp4';
const SECRET = 'a'.repeat(64);
function withEnv(vars, fn) {
    const saved = {};
    for (const k of ['GCLOUD_PROJECT', 'GCP_PROJECT', 'FIREBASE_CONFIG', 'CH22_MEDIA_ORIGIN']) { saved[k] = process.env[k]; delete process.env[k]; }
    Object.assign(process.env, vars);
    try { return fn(); } finally {
        for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
}

test('signer: live project with no config signs the live media host (unchanged)', () => {
    withEnv({ GCLOUD_PROJECT: 'bitcoin-education-archive' }, () => {
        assert.ok(token.signMediaUrl(SECRET, KEY, Date.now()).startsWith(LIVE_ORIGIN + '/o/'));
    });
    withEnv({}, () => {
        assert.ok(token.signMediaUrl(SECRET, KEY, Date.now()).startsWith(LIVE_ORIGIN + '/o/'));
    });
});

test('signer: staging project uses CH22_MEDIA_ORIGIN from the staging env file', () => {
    const envFile = read('functions/.env.bitcoin-quest-staging');
    const m = /^CH22_MEDIA_ORIGIN=(\S+)$/m.exec(envFile);
    assert.ok(m, 'staging env file has no CH22_MEDIA_ORIGIN');
    assert.strictEqual(m[1], STAGING_ORIGIN);
    assert.strictEqual(liveMentions(envFile), 0, 'staging env file references the live media host');
    withEnv({ GCLOUD_PROJECT: 'bitcoin-quest-staging', CH22_MEDIA_ORIGIN: m[1] }, () => {
        const u = token.signMediaUrl(SECRET, KEY, Date.now());
        assert.ok(u.startsWith(STAGING_ORIGIN + '/o/'), u);
        assert.strictEqual(liveMentions(u), 0);
    });
    withEnv({ FIREBASE_CONFIG: JSON.stringify({ projectId: 'bitcoin-quest-staging' }), CH22_MEDIA_ORIGIN: m[1] }, () => {
        assert.ok(token.signMediaUrl(SECRET, KEY, Date.now()).startsWith(STAGING_ORIGIN + '/o/'));
    });
});

test('signer: staging never falls back to the live media host', () => {
    for (const vars of [
        { GCLOUD_PROJECT: 'bitcoin-quest-staging' },
        { GCLOUD_PROJECT: 'bitcoin-quest-staging', CH22_MEDIA_ORIGIN: LIVE_ORIGIN },
        { GCLOUD_PROJECT: 'bitcoin-quest-staging', CH22_MEDIA_ORIGIN: 'https://evil.example' },
        { GCP_PROJECT: 'bitcoin-quest-staging', CH22_MEDIA_ORIGIN: '' },
    ]) {
        withEnv(vars, () => assert.strictEqual(token.signMediaUrl(SECRET, KEY, Date.now()), '', JSON.stringify(vars)));
    }
});

test('signer: live has no env file that could change its host', () => {
    assert.ok(!fs.existsSync(path.join(root, 'functions/.env.bitcoin-education-archive')));
    assert.ok(!fs.existsSync(path.join(root, 'functions/.env')));
});

function loadCatalog(hostname, config) {
    const sb = { console, location: { hostname } };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(read('firebase-config.js'), sb);
    if (config !== undefined) sb.CH22_MEDIA_CONFIG = config;
    vm.runInContext(read('tctv-ch22-catalog.js'), sb);
    return sb._tctvCh22Catalog;
}

test('player: live config names the live media host', () => {
    assert.ok(read('firebase-config.js').includes('var CH22_MEDIA_CONFIG = { origin: "' + LIVE_ORIGIN + '" };'));
});

test('player: staging page accepts only staging-host media URLs', () => {
    for (const host of ['dev.bitcoineducation.quest', 'bq-staging.pages.dev', 'abc123.bq-staging.pages.dev']) {
        const sb = loadCatalog(host, { origin: STAGING_ORIGIN });
        assert.strictEqual(sb.playbackSource({ id: 'x', mediaUrl: STAGING_ORIGIN + '/a.mp4' }), 'r2', host);
        assert.strictEqual(sb.playbackSource({ id: 'x', mediaUrl: LIVE_ORIGIN + '/a.mp4' }), '', host + ' accepted live host');
        const missing = loadCatalog(host, undefined);
        assert.strictEqual(missing.playbackSource({ id: 'x', mediaUrl: LIVE_ORIGIN + '/a.mp4' }), '', host);
        assert.strictEqual(missing.playbackSource({ id: 'x', mediaUrl: STAGING_ORIGIN + '/a.mp4' }), '', host + ' accepted staging host without staging config');
    }
});

test('player: live page keeps accepting live-host media URLs', () => {
    const sb = loadCatalog('bitcoineducation.quest', undefined);
    assert.strictEqual(sb.playbackSource({ id: 'x', mediaUrl: LIVE_ORIGIN + '/a.mp4' }), 'r2');
});

test('staging build output never references the live media host and uses the staging host', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-out.ch22iso-'));
    fs.rmSync(out, { recursive: true, force: true });
    try {
        const r = spawnSync('bash', [path.join(root, 'scripts/build-staging.sh')], {
            cwd: root, encoding: 'utf8',
            env: { PATH: process.env.PATH, HOME: os.tmpdir(), SRC: root, OUT: out },
        });
        assert.strictEqual(r.status, 0, (r.stderr || '') + (r.stdout || ''));
        const offenders = [];
        const stagingSeen = [];
        (function walk(dir) {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) { walk(p); continue; }
                if (!/\.(js|html|json|txt|xml|webmanifest)$/.test(e.name)) continue;
                const s = fs.readFileSync(p, 'utf8');
                if (liveMentions(s) > 0) offenders.push(path.relative(out, p));
                if (s.includes(STAGING_HOST)) stagingSeen.push(path.relative(out, p));
            }
        })(out);
        assert.deepStrictEqual(offenders, []);
        assert.ok(stagingSeen.includes('firebase-config.js'));
        assert.ok(fs.readFileSync(path.join(out, 'firebase-config.js'), 'utf8').includes('origin: "' + STAGING_ORIGIN + '"'));
    } finally {
        fs.rmSync(out, { recursive: true, force: true });
    }
});

test('CSP: staging policy drops the live media host, live policy text unchanged', () => {
    const src = read('workers/seo-router/worker.js');
    const guard = '(opts && opts.staging ? "" : " https://' + LIVE_HOST + '")';
    assert.strictEqual(src.split(guard).length - 1, 2, 'expected staging guards on connect-src and media-src');
    const live = spawnSync('git', ['show', 'e2aec1a40:workers/seo-router/worker.js'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(live.status, 0, live.stderr);
    const pick = (s) => s.split('\n').filter((l) => l.includes("connect-src 'self'") || l.includes('"media-src')).map((l) => l.split('" + ' + guard).join(' https://' + LIVE_HOST + '"').trim());
    assert.deepStrictEqual(pick(src), pick(live.stdout));
});

test('rekey: staging copies land in bq-media-staging, and --apply needs --project', () => {
    const src = read('functions/scripts/ch22-media-rekey.js');
    assert.ok(src.includes("'bitcoin-quest-staging': 'bq-media-staging'"));
    assert.ok(src.includes("'bitcoin-education-archive': 'bq-media'"));
    assert.ok(src.includes('--apply needs --project'));
});

Promise.all(pending).then(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
