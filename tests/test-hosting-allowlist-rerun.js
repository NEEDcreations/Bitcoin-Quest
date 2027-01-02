#!/usr/bin/env node
'use strict';

// deploy-dev.sh builds _site and firebase.json's hosting predeploy builds
// $PROJECT_DIR/_site again, so scripts/hosting-allowlist.py must accept its own
// earlier output (and the Firebase CLI's .firebase cache) inside SRC, while still
// refusing any other unlisted file.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, '..', 'scripts', 'hosting-allowlist.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-allowlist-'));
const scriptsDir = path.join(tmp, 'scripts');
const src = path.join(tmp, 'src');
fs.mkdirSync(scriptsDir);
fs.mkdirSync(src);
fs.copyFileSync(script, path.join(scriptsDir, 'hosting-allowlist.py'));
fs.writeFileSync(path.join(scriptsDir, 'hosting-allowlist.txt'), 'index.html\n404.html\nsw.js\napp.js\n');
fs.writeFileSync(path.join(scriptsDir, 'hosting-denylist.txt'), 'notes.md\n');
for (const f of ['index.html', '404.html', 'sw.js', 'app.js', 'notes.md']) {
    fs.writeFileSync(path.join(src, f), f);
}

function run() {
    return spawnSync('python3', [path.join(scriptsDir, 'hosting-allowlist.py'), src, path.join(src, '_site')], { encoding: 'utf8' });
}

try {
    let r = run();
    assert.strictEqual(r.status, 0, 'first build: ' + r.stderr);
    fs.mkdirSync(path.join(src, '.firebase'));
    fs.writeFileSync(path.join(src, '.firebase', 'hosting.X3NpdGU.cache'), 'x');
    r = run();
    assert.strictEqual(r.status, 0, 'second build with _site and .firebase present: ' + r.stderr);
    assert.deepStrictEqual(fs.readdirSync(path.join(src, '_site')).sort(), ['404.html', 'app.js', 'index.html', 'sw.js']);

    fs.writeFileSync(path.join(src, 'stray.js'), 'x');
    r = run();
    assert.notStrictEqual(r.status, 0, 'an unlisted source file must still fail the build');
    assert.ok(/stray\.js/.test(r.stderr), r.stderr);
    console.log('hosting allowlist rerun: ok');
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
