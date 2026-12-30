#!/usr/bin/env node
'use strict';

// The live block height chip stays. This checks the timestamp #353 added,
// which live gh-pages did not show.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message)); failed++; }
}
function read(rel) {
    return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

test('a time chip sits next to the block height chip', function () {
    const src = read('timechain-tv.js');
    const i = src.indexOf('<span>BLOCKSURF</span>');
    const after = src.slice(i, i + 2400);
    const heightAt = after.indexOf('id="tctv-block-height"');
    const timeAt = after.indexOf('id="tctv-blocksurf-time"');
    const viewersAt = after.indexOf('tctv-main-viewers');
    assert.ok(heightAt > 0 && timeAt > heightAt && viewersAt > timeAt);
    assert.ok(src.includes('window.tctvFormatBlockTime'));
    assert.ok(src.includes('window.tctvNoteBlockTime'));
    assert.ok(src.includes('window.tctvFetchBlockTime'));
    assert.ok(src.includes('timeZone:"America/New_York"'));
    assert.ok(src.includes('time unavailable'));
    assert.ok(src.includes('https://mempool.space/api/v1/blocks/'));
    assert.ok(src.includes('t.block.timestamp||t.block.time'));
    assert.ok(!src.includes('Q=!0,z=!1'), 'desktop autoplay is not forced muted');
});

test('tctvFormatBlockTime labels a known UTC instant in ET', function () {
    const src = read('timechain-tv.js');
    const start = src.indexOf('window.tctvFormatBlockTime=');
    const end = src.indexOf('window.tctvFetchBlockTime=', start);
    assert.ok(start > 0 && end > start);
    const sandbox = { window: {}, Date: Date, isNaN: isNaN };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(src.slice(start, end), sandbox);
    const ts = Date.UTC(2026, 10, 17, 13, 45, 0) / 1000;
    const text = sandbox.window.tctvFormatBlockTime(ts);
    assert.ok(/ET$/.test(text), text);
    assert.ok(/8:45/.test(text) && /AM/.test(text), text);
    assert.ok(/Nov/.test(text), text);
    assert.strictEqual(sandbox.window.tctvFormatBlockTime('nope'), '');
});

test('tctvNoteBlockTime shows the time or the failure fallback', function () {
    const src = read('timechain-tv.js');
    const start = src.indexOf('window.tctvFormatBlockTime=');
    const end = src.indexOf('window.tctvSetBlockHeight=', start);
    const el = { textContent: '', title: '' };
    const sandbox = {
        window: {},
        Date: Date,
        isNaN: isNaN,
        Number: Number,
        isFinite: isFinite,
        document: { getElementById: function (id) { return id === 'tctv-blocksurf-time' ? el : null; } }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(src.slice(start, end), sandbox);
    sandbox.window.tctvNoteBlockTime(920000, Date.UTC(2026, 10, 17, 13, 45, 0) / 1000);
    assert.ok(/8:45/.test(el.textContent) && /ET/.test(el.textContent), el.textContent);
    assert.ok(el.title.indexOf('Block 920000') === 0, el.title);
    assert.ok(src.includes('time unavailable'));
    assert.ok(src.includes('else paint(null,!0)'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
