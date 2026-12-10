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

test('catalog YouTube ids are allowed and unknown ids are refused', () => {
    assert.ok(ids.length > 1000);
    assert.strictEqual(allow.size(), ids.length);
    assert.strictEqual(allow.isAllowed(ids[0]), true);
    assert.strictEqual(allow.isAllowed('abcdefghijk'), false);
    assert.strictEqual(allow.isAllowed('not-eleven'), false);
    assert.strictEqual(allow.isAllowed('pleb-underground'), false);
    assert.strictEqual(allow.isAllowed(''), false);
    assert.strictEqual(allow.isAllowed(null), false);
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
    const after = fs.readFileSync(out);
    assert.ok(before.equals(after));
    const body = fs.readFileSync(script, 'utf8');
    assert.ok(body.includes("process.argv.indexOf('--write')"));
    assert.ok(!body.includes('firebase deploy'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
