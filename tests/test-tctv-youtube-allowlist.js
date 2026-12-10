#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
function read(name) { return fs.readFileSync(path.join(root, name), 'utf8'); }

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}

const allow = require('../functions/src/tctvYoutubeAllowlist');
const ids = require('../functions/src/tctvYoutubeIds.json');

function catalogIds(src) {
    const end = src.indexOf('t=null,e=!1;');
    const region = end > 0 ? src.slice(0, end) : src;
    const seen = new Set();
    const found = [];
    const re = /\{id:"([A-Za-z0-9_-]{11})"/g;
    let match;
    while ((match = re.exec(region))) {
        if (!seen.has(match[1])) {
            seen.add(match[1]);
            found.push(match[1]);
        }
    }
    return found;
}

test('every live catalog YouTube id is allowed, and an unknown id is refused', () => {
    const catalog = catalogIds(read('timechain-tv.js'));
    const missing = catalog.filter(function (id) { return !allow.isAllowed(id); });
    assert.strictEqual(missing.length, 0, 'catalog ids missing from allowlist: ' + missing.length);
    assert.ok(catalog.length > 1000);
    // creditOk is originalOk || isAllowed. Originals are empty, so a catalog
    // video gets credit exactly when it is on the allowlist.
    assert.strictEqual(allow.isAllowed(catalog[0]), true);
    assert.strictEqual(allow.isAllowed('abcdefghijk'), false);
    assert.strictEqual(allow.isAllowed('not-eleven'), false);
    assert.strictEqual(allow.isAllowed('pleb-underground'), false);
    assert.strictEqual(allow.isAllowed(''), false);
    assert.strictEqual(allow.isAllowed(null), false);
});

test('ids added by the reliability catalog cleanup are allowed too', () => {
    const extra = require('../functions/src/tctvYoutubeIds.extra.json');
    assert.strictEqual(extra.length, 119);
    const missing = extra.filter(function (id) { return !allow.isAllowed(id); });
    assert.strictEqual(missing.length, 0);
    assert.strictEqual(allow.isAllowed(extra[0]), true);
    assert.strictEqual(allow.size(), ids.length);
});

test('the heartbeat accepts catalog ids and Originals, and refuses the rest', () => {
    const src = read('functions/tctv-watch-callable.js');
    assert.ok(src.includes('youtubeAllow.isAllowed(videoId)'));
    assert.ok(src.includes('const creditOk = originalOk || youtubeAllow.isAllowed(videoId)'));
    assert.ok(src.includes("require('./src/tctvOriginals')"));
    const watch = read('functions/src/tctvWatch.js');
    assert.ok(watch.includes('const REWARD_XP = 100'));
    assert.ok(watch.includes('const REWARD_TICKETS = ticketGrants.get(\'tctv_watch_ticket\').tickets') || watch.includes('REWARD_TICKETS'));
});

test('the generator is a dry-run unless --write is passed', () => {
    const out = path.join(root, 'functions/src/tctvYoutubeIds.json');
    const before = fs.readFileSync(out);
    const script = path.join(root, 'functions/scripts/generate-tctv-youtube-ids.js');
    const text = execFileSync(process.execPath, [script], { encoding: 'utf8' });
    assert.ok(text.includes('dry-run'));
    assert.ok(text.includes('catalog youtube ids: '));
    assert.ok(text.includes('catalog ids missing from allowlist: 0'));
    assert.ok(text.includes('extra ids missing from allowlist: 0'));
    const after = fs.readFileSync(out);
    assert.ok(before.equals(after));
    const body = fs.readFileSync(script, 'utf8');
    assert.ok(body.includes("process.argv.indexOf('--write')"));
    assert.ok(!body.includes('firebase deploy'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
