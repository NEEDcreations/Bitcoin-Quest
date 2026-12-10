#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
function read(name) { return fs.readFileSync(path.join(root, name), 'utf8'); }

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}

function stationIds(src) {
    const region = src.slice(0, src.indexOf('function u()'));
    const ids = [];
    const re = /\{id:"([^"]+)",name:"([^"]*)",emoji:"/g;
    let m;
    while ((m = re.exec(region))) ids.push(m[1]);
    return ids;
}

test('channel 22 is BQ Originals and 0-21 are unchanged', () => {
    const ids = stationIds(read('timechain-tv.js'));
    assert.strictEqual(ids.length, 23);
    assert.strictEqual(ids[22], 'bq-originals');
    assert.strictEqual(ids.indexOf('bq-originals'), 22);
    assert.strictEqual(ids.filter(id => id === 'bq-originals').length, 1);
    assert.ok(ids.slice(0, 22).indexOf('bq-originals') === -1);
    const lib = require('../functions/tctv-presence-lib');
    assert.deepStrictEqual(ids.slice().sort(), lib.TCTV_STATIONS.slice().sort());
    assert.ok(read('firestore.rules').includes('bq-originals'));
});

test('free viewers get a lock, no playback, and navigation skips channel 22', () => {
    const src = read('timechain-tv.js');
    assert.ok(src.includes('Upgrade to Premium'));
    assert.ok(src.includes('tctv-originals-lock'));
    assert.ok(src.includes('tctv-upgrade-premium'));
    assert.ok(src.includes('BQ Originals are coming soon.'));
    assert.ok(src.includes('function tctvOriginalsMayCount'));
    assert.ok(src.includes('if(!tctvOriginalsMayCount(i))return'));
    assert.ok(src.includes('if(!tctvOriginalsMayCount(station))return'));
    assert.ok(src.includes('window._tctvShowOriginalsState'));
    assert.ok(src.includes('i[e].id==="bq-originals"&&!(typeof isPremium==="function"&&isPremium()===!0)'));
    assert.ok(src.includes('i.id!=="bq-originals"||(typeof isPremium==="function"&&isPremium()===!0)'));
    assert.ok(src.includes('window.tctvRemoteChannel._tctvOriginalsWrap'));
    assert.ok(src.includes('isPremium()===!0'));
    assert.ok(!src.includes('embed.cloudflarestream.com'), 'this draft does not add a CSP host');
});

test('server credits channel 22 only when premium.active is true', () => {
    const src = read('functions/tctv-watch-callable.js');
    assert.ok(src.includes("presence.station === 'bq-originals'"));
    assert.ok(src.includes('user.premium && user.premium.active === true'));
    assert.ok(src.includes('!onOriginals || premiumActive'));
    const watch = read('functions/src/tctvWatch.js');
    assert.ok(watch.includes('const REWARD_XP = 100'));
    assert.ok(watch.includes('const GOAL_SECONDS = 600'));
});

test('Stream CSP hosts are not added in this draft', () => {
    const worker = read('workers/seo-router/worker.js');
    assert.ok(!worker.includes('cloudflarestream.com'));
    assert.ok(!worker.includes('videodelivery.net'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
