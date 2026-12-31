#!/usr/bin/env node
'use strict';
// Public exposure (Dec 31, 2026): hosting allowlist, llms.txt, staging hostnames,
// staging-only noindex, backup log masking. Offline only.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('✅ ' + name); }
    catch (e) { failed++; console.log('❌ ' + name + ': ' + (e && e.message || e)); }
}
function walk(dir, base) {
    base = base || dir;
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out = out.concat(walk(p, base));
        else out.push(path.relative(base, p));
    }
    return out;
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-test-'));
const prod = path.join(tmp, 'prod');
const run = spawnSync('python3', [path.join(root, 'scripts/hosting-allowlist.py'), root, prod], { encoding: 'utf8' });

const DENIED = ['admin-panel.js.src', 'bundle.src.js', 'tools/tctv-import/shuffle_tctv_stations.js',
    'tools/tctv-import/export_tctv_youtube_ids.js', 'githooks/pre-commit', 'dev/home-preview.js',
    'dead_images_report.json', 'dead_links_report.json', 'sw-old.js', 'weekly_signal_draft.html',
    'assets/icons/preview.html', 'docs/KILL-SWITCH-RUNBOOK.md', 'README.md', 'SECURITY.md',
    'deploy.sh', 'firebase.json', 'firestore.rules'];

test('allowlist build succeeds', () => {
    assert.strictEqual(run.status, 0, run.stderr + run.stdout);
});
const files = fs.existsSync(prod) ? walk(prod) : [];

test('allowlist excludes *.src, bundle.src.js, tools/, githooks/, dev/, reports, docs, runbooks and .md', () => {
    for (const d of DENIED) assert.ok(!files.includes(d), d + ' should not be published');
    assert.ok(!files.some(f => /\.src(\..*)?$/.test(f)), 'no *.src files');
    assert.ok(!files.some(f => f.endsWith('.md')), 'no .md files');
    assert.ok(!files.some(f => /^(tools|githooks|dev|docs|functions|workers|scripts|tests)\//.test(f)), 'no internal dirs');
});

test('allowlist includes everything index.html and 404.html load, plus sw.js precache and manifest icons', () => {
    const refs = new Set();
    for (const page of ['index.html', '404.html', 'sw.js', 'manifest.json']) {
        const s = read(page);
        const re = /[A-Za-z0-9_./-]+\.(?:js|css|json|png|jpe?g|webp|svg|ico|html|webmanifest)/g;
        for (const m of s.match(re) || []) {
            const c = m.replace(/^\.?\//, '');
            if (fs.existsSync(path.join(root, c)) && fs.statSync(path.join(root, c)).isFile()) refs.add(c);
        }
    }
    assert.ok(refs.size > 20, 'found references: ' + refs.size);
    const missing = [...refs].filter(f => !files.includes(f));
    assert.deepStrictEqual(missing, []);
});

test('allowlist keeps lazy-loaded app files, asset folders, JSON data, audio and llms.txt', () => {
    for (const f of ['admin-panel.js', 'kill-switch.js', 'quests.js', 'nacho-qa.js', 'newsletter-data.json',
        'data/quotes.json', 'llms.txt', '.well-known/assetlinks.json', '_headers', 'premium.html', 'premium.js']) {
        assert.ok(files.includes(f), f + ' missing');
    }
    for (const d of ['assets/', 'images/', 'data/', 'sfx/']) {
        assert.ok(files.some(f => f.startsWith(d)), d + ' missing');
    }
    assert.ok(files.some(f => f.startsWith('assets/citadel-parts/')), 'citadel parts missing');
});

test('deploy paths use the allowlist: GitHub Pages workflow and staging build', () => {
    assert.ok(read('.github/workflows/deploy.yml').includes('scripts/hosting-allowlist.py . _site'));
    assert.ok(read('scripts/build-staging.sh').includes('scripts/hosting-allowlist.py'));
    const fb = JSON.parse(read('firebase.json'));
    for (const h of fb.hosting) for (const p of ['tools/**', 'githooks/**', 'dev/**']) assert.ok(h.ignore.includes(p), h.target + ' ignores ' + p);
});

test('llms.txt has no sats amounts, payout limits or payout terms', () => {
    const s = read('llms.txt').replace(/https?:\/\/\S+/g, '');
    assert.ok(!/\bsats?\b/i.test(s), 'mentions sats');
    assert.ok(!/payout|claim|cooldown|lifetime cap|daily max|\bfee\b|\d+\s*XP/i.test(s), 'mentions payout terms');
    assert.ok(!/\d[\d,]*\s*(sat|sats)\b/i.test(s));
    assert.ok(/free Bitcoin learning game/.test(s));
});

const HOSTS = /dev\.bitcoineducation\.quest|bq-staging|bitcoin-quest-staging|media-staging|bitcoin-education-dev/;
test('client JS and HTML in the production output name no staging hosts', () => {
    const bad = files.filter(f => /\.(js|html)$/.test(f) && HOSTS.test(fs.readFileSync(path.join(prod, f), 'utf8')));
    assert.deepStrictEqual(bad, []);
});
test('production output has no noindex meta added and no staging flag', () => {
    for (const f of ['index.html', '404.html']) {
        const s = fs.readFileSync(path.join(prod, f), 'utf8');
        assert.ok(!/BQ_STAGING_BUILD/.test(s), f);
        assert.ok(/<meta name="robots" content="index, follow/.test(s), f + ' keeps index, follow');
    }
    assert.ok(!/noindex/i.test(fs.readFileSync(path.join(prod, '_headers'), 'utf8')), '_headers');
    assert.ok(!files.some(f => /BQ_STAGING_BUILD/.test(f)));
});
test('index.html and 404.html stay byte-identical in the repo', () => {
    assert.ok(fs.readFileSync(path.join(root, 'index.html')).equals(fs.readFileSync(path.join(root, '404.html'))));
});

// Staging build from this checkout.
const sout = fs.mkdtempSync('/tmp/bq-staging-out.petest-');
fs.rmdirSync(sout);
const sb = spawnSync('bash', [path.join(root, 'scripts/build-staging.sh')], {
    cwd: root, encoding: 'utf8',
    env: Object.assign({}, process.env, { OUT: sout, SRC: root, PAGES_PROJECT: 'bq-staging', CLOUDFLARE_PAGES_PROJECT: 'bq-staging', STAGING_APPCHECK_DEBUG_TOKEN: '' }),
});
test('staging build succeeds', () => { assert.strictEqual(sb.status, 0, (sb.stderr || '') + (sb.stdout || '')); });
test('staging output has noindex meta on index.html, 404.html and premium.html, and the X-Robots-Tag header', () => {
    for (const f of ['index.html', '404.html', 'premium.html']) {
        const s = fs.readFileSync(path.join(sout, f), 'utf8');
        assert.ok(/<meta name="robots" content="noindex/.test(s), f + ' noindex meta');
        assert.ok(!/content="index, follow/.test(s), f + ' no conflicting index');
        assert.ok(/window\.BQ_STAGING_BUILD=true/.test(s), f + ' staging flag');
    }
    assert.ok(/X-Robots-Tag:\s*noindex/.test(fs.readFileSync(path.join(sout, '_headers'), 'utf8')));
    assert.ok(/BQ_PREMIUM_CHECKOUT_ENDPOINT="https:\/\/us-central1-bitcoin-quest-staging/.test(fs.readFileSync(path.join(sout, 'premium.html'), 'utf8')));
});
test('staging output also drops the internal files', () => {
    const sf = walk(sout);
    for (const d of DENIED) assert.ok(!sf.includes(d), d);
    assert.ok(sf.includes('admin-panel.js') && sf.includes('kill-switch.js'));
});
test('repo index.html and 404.html are unchanged by the staging build', () => {
    assert.ok(!/BQ_STAGING_BUILD|noindex/.test(read('index.html')));
});

test('backup workflows mask service account and bucket names before printing them', () => {
    for (const wf of ['.github/workflows/r2-nightly-backup.yml', '.github/workflows/vault-weekly-backup.yml']) {
        const s = read(wf);
        const mask = s.indexOf('::add-mask::');
        assert.ok(mask !== -1, wf + ' has add-mask');
        assert.ok(mask < s.indexOf('Show GCP account email'), wf + ' masks before printing the account');
        assert.ok(/client_email/.test(s), wf + ' masks the service account email');
    }
});

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(sout, { recursive: true, force: true });
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
