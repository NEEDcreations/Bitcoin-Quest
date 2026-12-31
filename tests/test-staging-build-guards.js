#!/usr/bin/env node
'use strict';

// The staging build is allowed to embed an App Check debug token and Cloudflare's
// always-pass Turnstile sitekey. These tests run scripts/build-staging.sh against a
// tiny fixture and run deploy.sh's staged-diff guard in a throwaway repo, so a
// production checkout cannot be deleted or shipped with those staging-only values.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const buildScript = fs.readFileSync(path.join(root, 'scripts/build-staging.sh'), 'utf8');
const deployScript = fs.readFileSync(path.join(root, 'deploy.sh'), 'utf8');
const liveConfig = fs.readFileSync(path.join(root, 'firebase-config.js'), 'utf8');

const liveKeyMatch = liveConfig.match(/apiKey:\s*"([^"]+)"/);
const projectMatch = liveConfig.match(/projectId:\s*"([^"]+)"/);
assert.ok(liveKeyMatch && projectMatch, 'firebase-config.js should expose apiKey and projectId');
const LIVE_API_KEY = liveKeyMatch[1];
const LIVE_PROJECT = projectMatch[1];

const liveTs = buildScript.match(/LIVE_TS_SITEKEY='([^']+)'/);
const testTs = buildScript.match(/TEST_TS_SITEKEY='([^']+)'/);
assert.ok(liveTs && testTs, 'build-staging.sh should name the live and test Turnstile sitekeys');
const LIVE_TS = liveTs[1];
const TEST_TS = testTs[1];

const guardStart = deployScript.indexOf('# Refuse staging build output');
const guardEnd = deployScript.indexOf('# Commit with message');
assert.ok(guardStart !== -1 && guardEnd > guardStart, 'deploy.sh staging guard is missing');
const deployGuard = deployScript.slice(guardStart, guardEnd);

const TOKEN = 'tok"en</not-a-tag>';

function cleanEnv(extra) {
    const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME || '/tmp',
        TMPDIR: os.tmpdir(),
        LANG: 'C'
    };
    if (extra) {
        Object.keys(extra).forEach(function (key) { env[key] = extra[key]; });
    }
    return env;
}

function git(dir, args) {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() });
    if (result.status !== 0) {
        throw new Error('git ' + args.join(' ') + '\n' + (result.stderr || '') + (result.stdout || ''));
    }
    return (result.stdout || '').trim();
}

function writeFixture(dir, opts) {
    opts = opts || {};
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'firebase-config.js'), opts.config || liveConfig);
    const sitekey = opts.sitekey === undefined ? LIVE_TS : opts.sitekey;
    const keyAttr = sitekey ? ' data-sitekey="' + sitekey + '"' : '';
    fs.writeFileSync(
        path.join(dir, 'index.html'),
        '<head><title>fixture</title></head><body><div id="turnstile"' + keyAttr + '></div></body>'
    );
    fs.writeFileSync(
        path.join(dir, 'premium.html'),
        '<head><title>extra</title></head><body></body>'
    );
    fs.writeFileSync(
        path.join(dir, 'ranking.js'),
        sitekey ? "var LN_TURNSTILE_SITEKEY = '" + sitekey + "';\n" : 'var LN_TURNSTILE_SITEKEY = null;\n'
    );
    git(dir, ['init']);
    git(dir, ['config', 'user.email', 'tests@example.com']);
    git(dir, ['config', 'user.name', 'Staging Guard Test']);
    git(dir, ['add', '.']);
    git(dir, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture']);
}

function runBuild(extra) {
    const result = spawnSync('bash', [path.join(root, 'scripts/build-staging.sh')], {
        cwd: root,
        encoding: 'utf8',
        env: cleanEnv(extra)
    });
    return result;
}

function treeHas(dir, needle) {
    const hits = [];
    function walk(current) {
        fs.readdirSync(current, { withFileTypes: true }).forEach(function (entry) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                return;
            }
            if (entry.isSymbolicLink()) return;
            const text = fs.readFileSync(full);
            if (text.includes(Buffer.from(needle))) hits.push(full);
        });
    }
    if (fs.existsSync(dir)) walk(dir);
    return hits;
}

function rm(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
}

let passed = 0;
let failed = 0;
function add(name, fn) {
    try {
        fn();
        console.log('✅ ' + name);
        passed++;
    } catch (e) {
        console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e));
        failed++;
    }
}

add('OUT cannot be /, the repo, a symlink, a file, or a non-empty unmarked directory', function () {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-'));
    const canary = path.join(fixture, 'canary.txt');
    try {
        writeFixture(fixture);
        fs.writeFileSync(canary, 'keep');

        const rootOut = runBuild({ SRC: fixture, OUT: '/' });
        assert.notStrictEqual(rootOut.status, 0);
        assert.ok((rootOut.stderr || '').includes('REFUSING'), rootOut.stderr);
        assert.strictEqual(fs.readFileSync(canary, 'utf8'), 'keep');

        const tmpOut = runBuild({ SRC: fixture, OUT: '/tmp' });
        assert.notStrictEqual(tmpOut.status, 0);
        assert.ok((tmpOut.stderr || '').includes('contains the repo'), tmpOut.stderr);
        assert.strictEqual(fs.readFileSync(canary, 'utf8'), 'keep');

        const inside = path.join(root, 'out', 'staging-guard-canary');
        fs.mkdirSync(inside, { recursive: true });
        fs.writeFileSync(path.join(inside, 'keep.txt'), 'repo-canary');
        try {
            const inRepo = runBuild({ SRC: fixture, OUT: inside });
            assert.notStrictEqual(inRepo.status, 0);
            assert.ok((inRepo.stderr || '').includes('REFUSING'), inRepo.stderr);
            assert.strictEqual(fs.readFileSync(path.join(inside, 'keep.txt'), 'utf8'), 'repo-canary');
        } finally {
            rm(inside);
        }

        const fileOut = path.join(os.tmpdir(), 'bq-staging-out.file-' + process.pid);
        fs.writeFileSync(fileOut, 'plain-file');
        try {
            const asFile = runBuild({ SRC: fixture, OUT: fileOut });
            assert.notStrictEqual(asFile.status, 0);
            assert.ok((asFile.stderr || '').includes('REFUSING'), asFile.stderr);
            assert.strictEqual(fs.readFileSync(fileOut, 'utf8'), 'plain-file');
        } finally {
            fs.rmSync(fileOut, { force: true });
        }

        const target = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-out.real-'));
        const link = path.join(os.tmpdir(), 'bq-staging-out.link-' + process.pid);
        fs.writeFileSync(path.join(target, 'secret.txt'), 'do-not-delete');
        fs.symlinkSync(target, link);
        try {
            const viaLink = runBuild({ SRC: fixture, OUT: link });
            assert.notStrictEqual(viaLink.status, 0);
            assert.ok((viaLink.stderr || '').includes('REFUSING'), viaLink.stderr);
            assert.strictEqual(fs.readFileSync(path.join(target, 'secret.txt'), 'utf8'), 'do-not-delete');
        } finally {
            fs.rmSync(link, { force: true });
            rm(target);
        }

        const unmarked = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-out.keep-'));
        fs.writeFileSync(path.join(unmarked, 'keep.txt'), 'occupied');
        try {
            const occupied = runBuild({ SRC: fixture, OUT: unmarked });
            assert.notStrictEqual(occupied.status, 0);
            assert.ok((occupied.stderr || '').includes('not deleting'), occupied.stderr);
            assert.strictEqual(fs.readFileSync(path.join(unmarked, 'keep.txt'), 'utf8'), 'occupied');
        } finally {
            rm(unmarked);
        }

        const badMark = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-out.badmark-'));
        fs.writeFileSync(path.join(badMark, 'staging-build.txt'), 'built nope\n');
        fs.writeFileSync(path.join(badMark, 'keep.txt'), 'occupied');
        try {
            const marked = runBuild({ SRC: fixture, OUT: badMark });
            assert.notStrictEqual(marked.status, 0);
            assert.strictEqual(fs.readFileSync(path.join(badMark, 'keep.txt'), 'utf8'), 'occupied');
        } finally {
            rm(badMark);
        }
    } finally {
        rm(fixture);
    }
});

add('a marked build dir and a RUNNER_TEMP subdir can be rebuilt outside the checkout', function () {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-'));
    const marked = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-out.marked-'));
    const runner = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-runner-'));
    const runnerOut = path.join(runner, 'site');
    try {
        writeFixture(fixture);
        fs.writeFileSync(path.join(marked, 'staging-build.txt'), 'built abcdef1\n');
        fs.writeFileSync(path.join(marked, 'delete-me.txt'), 'gone');
        const sha = git(fixture, ['rev-parse', '--short', 'HEAD']);

        const rebuilt = runBuild({ SRC: fixture, OUT: marked });
        assert.strictEqual(rebuilt.status, 0, (rebuilt.stderr || '') + (rebuilt.stdout || ''));
        assert.ok(!fs.existsSync(path.join(marked, 'delete-me.txt')));
        assert.ok(!fs.existsSync(path.join(marked, 'staging-build.txt')), 'staging-build.txt is not published');
        assert.strictEqual(fs.readFileSync(marked + '.bq-staging-marker', 'utf8').trim(), 'built ' + sha);
        const config = fs.readFileSync(path.join(marked, 'firebase-config.js'), 'utf8');
        assert.ok(config.includes('projectId: "bitcoin-quest-staging"'));
        assert.ok(!config.includes(LIVE_PROJECT));
        assert.ok(!config.includes(LIVE_API_KEY));
        assert.strictEqual(treeHas(fixture, 'bitcoin-quest-staging').length, 0);

        fs.mkdirSync(runnerOut);
        const viaRunner = runBuild({ SRC: fixture, OUT: runnerOut, RUNNER_TEMP: runner });
        assert.strictEqual(viaRunner.status, 0, (viaRunner.stderr || '') + (viaRunner.stdout || ''));
        assert.ok(!fs.existsSync(path.join(runnerOut, 'staging-build.txt')), 'staging-build.txt is not published');
        assert.ok(fs.existsSync(runnerOut + '.bq-staging-marker'));

        const runnerRoot = runBuild({ SRC: fixture, OUT: runner, RUNNER_TEMP: runner });
        assert.notStrictEqual(runnerRoot.status, 0);
        assert.ok((runnerRoot.stderr || '').includes('REFUSING'), runnerRoot.stderr);
    } finally {
        rm(fixture);
        rm(marked);
        rm(runner);
    }
});

add('debug token and Turnstile test key are injected only for the bq-staging project', function () {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-'));
    const out = path.join(os.tmpdir(), 'bq-staging-out.inject-' + process.pid);
    try {
        writeFixture(fixture);
        const happy = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_APPCHECK_DEBUG_TOKEN: TOKEN,
            STAGING_TURNSTILE_TEST_SITEKEY: '1',
            CLOUDFLARE_PAGES_PROJECT: 'bq-staging'
        });
        assert.strictEqual(happy.status, 0, (happy.stderr || '') + (happy.stdout || ''));
        const index = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
        const extra = fs.readFileSync(path.join(out, 'premium.html'), 'utf8');
        const encoded = 'self.FIREBASE_APPCHECK_DEBUG_TOKEN=' + JSON.stringify(TOKEN);
        assert.ok(index.includes(encoded), 'token should be JSON-encoded in index.html');
        assert.ok(extra.includes(encoded), 'token should be injected into every html page');
        assert.ok(!index.includes('FIREBASE_APPCHECK_DEBUG_TOKEN="' + TOKEN + '"'));
        assert.ok(!index.includes(LIVE_TS));
        assert.ok(index.includes(TEST_TS));
        assert.ok(!fs.readFileSync(path.join(out, 'ranking.js'), 'utf8').includes(LIVE_TS));
        assert.ok(fs.readFileSync(path.join(out, 'ranking.js'), 'utf8').includes(TEST_TS));
        assert.strictEqual(treeHas(fixture, TOKEN).length, 0);
        assert.strictEqual(treeHas(fixture, TEST_TS).length, 0);
        assert.ok(index.includes('noindex,nofollow'));
        assert.strictEqual(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n');
        assert.ok(fs.readFileSync(path.join(out, '_headers'), 'utf8').includes('X-Robots-Tag: noindex, nofollow'));

        rm(out);
        const wrongProject = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_APPCHECK_DEBUG_TOKEN: TOKEN,
            STAGING_TURNSTILE_TEST_SITEKEY: '1',
            CLOUDFLARE_PAGES_PROJECT: 'bitcoin-education-archive',
            PAGES_PROJECT: 'bq-staging'
        });
        assert.notStrictEqual(wrongProject.status, 0);
        assert.ok((wrongProject.stderr || '').includes('not bq-staging'), wrongProject.stderr);
        assert.strictEqual(treeHas(out, TOKEN).length, 0);
        assert.strictEqual(treeHas(out, TEST_TS).length, 0);
        assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes(LIVE_TS));

        rm(out);
        const unsetProject = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_APPCHECK_DEBUG_TOKEN: TOKEN,
            STAGING_TURNSTILE_TEST_SITEKEY: '1'
        });
        assert.notStrictEqual(unsetProject.status, 0);
        assert.ok((unsetProject.stderr || '').includes('unset'), unsetProject.stderr);
        assert.strictEqual(treeHas(out, TOKEN).length, 0);
        assert.strictEqual(treeHas(out, TEST_TS).length, 0);

        rm(out);
        const pagesFallback = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_APPCHECK_DEBUG_TOKEN: TOKEN,
            PAGES_PROJECT: 'bq-staging'
        });
        assert.strictEqual(pagesFallback.status, 0, (pagesFallback.stderr || '') + (pagesFallback.stdout || ''));
        assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes(JSON.stringify(TOKEN)));
        assert.ok(fs.readFileSync(path.join(out, 'ranking.js'), 'utf8').includes(LIVE_TS));
    } finally {
        rm(fixture);
        rm(out);
    }
});

add('Turnstile swap refuses a missing live key and ignores any flag other than 1', function () {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-'));
    const out = path.join(os.tmpdir(), 'bq-staging-out.turnstile-' + process.pid);
    try {
        writeFixture(fixture, { sitekey: '' });
        const missing = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_TURNSTILE_TEST_SITEKEY: '1',
            CLOUDFLARE_PAGES_PROJECT: 'bq-staging'
        });
        assert.notStrictEqual(missing.status, 0);
        assert.ok((missing.stderr || '').includes('live sitekey was not found'), missing.stderr);
        assert.strictEqual(treeHas(out, TEST_TS).length, 0);

        rm(fixture);
        writeFixture(fixture);
        rm(out);
        const notOne = runBuild({
            SRC: fixture,
            OUT: out,
            STAGING_TURNSTILE_TEST_SITEKEY: 'true',
            CLOUDFLARE_PAGES_PROJECT: 'bq-staging'
        });
        assert.strictEqual(notOne.status, 0, (notOne.stderr || '') + (notOne.stdout || ''));
        assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes(LIVE_TS));
        assert.strictEqual(treeHas(out, TEST_TS).length, 0);

        const other = path.join(os.tmpdir(), 'bq-staging-out.otherproject-' + process.pid);
        const otherSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-other-'));
        try {
            writeFixture(otherSrc, {
                config: 'var FIREBASE_CONFIG = { projectId: "not-the-staging-project", apiKey: "local-only" };\n'
            });
            const refused = runBuild({
                SRC: otherSrc,
                OUT: other,
                STAGING_APPCHECK_DEBUG_TOKEN: TOKEN,
                CLOUDFLARE_PAGES_PROJECT: 'bq-staging'
            });
            assert.notStrictEqual(refused.status, 0);
            assert.strictEqual(treeHas(other, TOKEN).length, 0);
            assert.ok(!fs.readFileSync(path.join(other, 'firebase-config.js'), 'utf8').includes('bitcoin-quest-staging'));
        } finally {
            rm(otherSrc);
            rm(other);
        }
    } finally {
        rm(fixture);
        rm(out);
    }
});

add('the default OUT directory is /tmp/bq-staging-out.* and is not the checkout', function () {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-staging-src-'));
    const before = new Set(fs.readdirSync('/tmp').filter(function (name) {
        return name.indexOf('bq-staging-out.') === 0 && !name.endsWith('.bq-staging-marker');
    }));
    try {
        writeFixture(fixture);
        const built = runBuild({ SRC: fixture });
        assert.strictEqual(built.status, 0, (built.stderr || '') + (built.stdout || ''));
        const created = fs.readdirSync('/tmp').filter(function (name) {
            return name.indexOf('bq-staging-out.') === 0 && !before.has(name) && !name.endsWith('.bq-staging-marker');
        });
        assert.strictEqual(created.length, 1, 'expected one new staging out dir, got ' + created.join(','));
        const out = path.join('/tmp', created[0]);
        try {
            assert.ok(!fs.existsSync(path.join(out, 'staging-build.txt')), 'staging-build.txt is not published');
            assert.ok(fs.existsSync(out + '.bq-staging-marker'));
            assert.ok(fs.readFileSync(path.join(out, 'firebase-config.js'), 'utf8').includes('bitcoin-quest-staging'));
            assert.ok(!out.startsWith(root));
        } finally {
            rm(out);
        }
    } finally {
        rm(fixture);
    }
});

function runGuard(setup) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-deploy-guard-'));
    try {
        git(dir, ['init']);
        git(dir, ['config', 'user.email', 'tests@example.com']);
        git(dir, ['config', 'user.name', 'Staging Guard Test']);
        setup(dir);
        return spawnSync('bash', ['-c', deployGuard + '\necho GUARD_PASSED\n'], {
            cwd: dir,
            encoding: 'utf8',
            env: cleanEnv()
        });
    } finally {
        rm(dir);
    }
}

add('deploy.sh refuses staged out/_site output and a staged Turnstile test key or debug token', function () {
    const outDir = runGuard(function (dir) {
        fs.mkdirSync(path.join(dir, 'out'));
        fs.writeFileSync(path.join(dir, 'out', 'index.html'), 'hello');
        git(dir, ['add', 'out/index.html']);
    });
    assert.notStrictEqual(outDir.status, 0);
    assert.ok((outDir.stdout || '').includes('out/ or _site/'), outDir.stdout);
    assert.ok(!(outDir.stdout || '').includes('GUARD_PASSED'));

    const siteDir = runGuard(function (dir) {
        fs.mkdirSync(path.join(dir, '_site'));
        fs.writeFileSync(path.join(dir, '_site', 'index.html'), 'hello');
        git(dir, ['add', '_site/index.html']);
    });
    assert.notStrictEqual(siteDir.status, 0);
    assert.ok((siteDir.stdout || '').includes('out/ or _site/'), siteDir.stdout);

    const nested = runGuard(function (dir) {
        fs.mkdirSync(path.join(dir, 'src', 'out'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'out', 'readme.txt'), 'not a staging key');
        git(dir, ['add', 'src/out/readme.txt']);
    });
    assert.strictEqual(nested.status, 0, (nested.stdout || '') + (nested.stderr || ''));
    assert.ok((nested.stdout || '').includes('GUARD_PASSED'));

    function stagedLine(rel, line) {
        return runGuard(function (dir) {
            const full = path.join(dir, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, line + '\n');
            git(dir, ['add', rel]);
        });
    }

    [TEST_TS,
        'self.FIREBASE_APPCHECK_DEBUG_TOKEN="abc"',
        'FIREBASE_APPCHECK_DEBUG_TOKEN = "abc"',
        'FIREBASE_APPCHECK_DEBUG_TOKEN: "abc"',
        '"FIREBASE_APPCHECK_DEBUG_TOKEN": "abc"',
        "config['FIREBASE_APPCHECK_DEBUG_TOKEN'] = 'abc'"
    ].forEach(function (line) {
        const refused = stagedLine('ranking.js', line);
        assert.notStrictEqual(refused.status, 0, 'should refuse: ' + line);
        assert.ok((refused.stdout || '').includes('staging-only'), refused.stdout || refused.stderr);
    });

    const mention = stagedLine('ranking.js', 'const name = "FIREBASE_APPCHECK_DEBUG_TOKEN"');
    assert.strictEqual(mention.status, 0, (mention.stdout || '') + (mention.stderr || ''));

    const removed = runGuard(function (dir) {
        fs.writeFileSync(path.join(dir, 'page.js'), 'var k = "' + TEST_TS + '";\n');
        git(dir, ['add', 'page.js']);
        git(dir, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'add key']);
        fs.writeFileSync(path.join(dir, 'page.js'), 'var k = "live";\n');
        git(dir, ['add', 'page.js']);
    });
    assert.strictEqual(removed.status, 0, (removed.stdout || '') + (removed.stderr || ''));

    const excluded = runGuard(function (dir) {
        fs.mkdirSync(path.join(dir, 'scripts'));
        fs.writeFileSync(path.join(dir, 'scripts', 'build-staging.sh'), 'TEST=' + TEST_TS + '\n');
        fs.writeFileSync(path.join(dir, 'deploy.sh'), 'FIREBASE_APPCHECK_DEBUG_TOKEN="abc"\n');
        fs.writeFileSync(path.join(dir, 'index.html'), '<p>ok</p>\n');
        git(dir, ['add', 'scripts/build-staging.sh', 'deploy.sh', 'index.html']);
    });
    assert.strictEqual(excluded.status, 0, (excluded.stdout || '') + (excluded.stderr || ''));

    const notExcluded = runGuard(function (dir) {
        fs.mkdirSync(path.join(dir, 'scripts'));
        fs.writeFileSync(path.join(dir, 'scripts', 'build-staging.sh'), 'TEST=' + TEST_TS + '\n');
        fs.writeFileSync(path.join(dir, 'index.html'), TEST_TS + '\n');
        git(dir, ['add', 'scripts/build-staging.sh', 'index.html']);
    });
    assert.notStrictEqual(notExcluded.status, 0);
    assert.ok((notExcluded.stdout || '').includes('staging-only'), notExcluded.stdout);
});

console.log('Passed: ' + passed + ', Failed: ' + failed);
process.exit(failed ? 1 : 0);
