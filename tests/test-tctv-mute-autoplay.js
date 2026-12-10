#!/usr/bin/env node
'use strict';

// Live mute rule: autoplay starts muted only on iPhone, iPad, iPod, and
// touch Macs. A desktop user agent must not be forced muted, because
// tctv-watch.js does not count minutes while the video is muted.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'timechain-tv.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}

function muteFor(userAgent, maxTouchPoints) {
    const start = src.indexOf('Q=function(){');
    assert.ok(start > 0, 'Q must be the live user-agent function, not a forced true');
    const end = src.indexOf('}(),', start);
    assert.ok(end > start);
    const expr = src.slice(start + 2, end + 1);
    const sandbox = { navigator: { userAgent: userAgent, maxTouchPoints: maxTouchPoints } };
    vm.createContext(sandbox);
    return vm.runInContext('(' + expr + ')()', sandbox);
}

test('Q is not forced true for every browser', () => {
    assert.ok(!src.includes('Q=!0,z=!1'), 'Q=!0 mutes desktop viewers and blocks watch credit');
    assert.ok(src.includes('if(/iPhone|iPad|iPod/i.test(i))return!0'));
    assert.ok(src.includes('if(/Macintosh/i.test(i)&&"number"==typeof navigator.maxTouchPoints&&navigator.maxTouchPoints>1)return!0'));
});

test('a desktop user agent does not start muted', () => {
    const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    assert.strictEqual(muteFor(desktop, 0), false);
    assert.strictEqual(muteFor(mac, 0), false);
    assert.strictEqual(muteFor(mac, 1), false);
});

test('iPhone, iPad, iPod, and a touch Mac still start muted', () => {
    assert.strictEqual(muteFor('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5), true);
    assert.strictEqual(muteFor('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5), true);
    assert.strictEqual(muteFor('Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)', 5), true);
    assert.strictEqual(muteFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
