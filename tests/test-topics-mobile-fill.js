#!/usr/bin/env node
// Topics on phones: the open sheet only clears the bottom nav (the floating
// row is hidden while it is open), and category rows are bigger tap targets.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const app = read('app.js');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function asideOpenRule() {
    const m = html.match(/\n\s*aside\.open \{ display: flex; padding-bottom: ([^;]+); \}/);
    assert.ok(m, 'aside.open rule');
    return m[1];
}

test('toggleMenu still hides the floating row while Topics is open', function () {
    const s = app.indexOf('function toggleMenu()');
    const body = app.slice(s, app.indexOf('\n    }\n', s));
    assert.ok(body.includes("sidebar.classList.toggle('open')"));
    assert.ok(body.includes("setFloatingElementsVisible(!sidebar.classList.contains('open'))"));
});

test('open sheet bottom padding is the nav plus safe area plus 8px, no FAB clearance', function () {
    const pad = asideOpenRule();
    assert.strictEqual(pad, 'calc(var(--bnav-h, 72px) + env(safe-area-inset-bottom, 0px) + 8px)');
    assert.ok(!pad.includes('--above-fab') && !pad.includes('--fab-gap') && !pad.includes('44px'));
});

test('bottom padding is at most nav + safe area + 16px (about 124px less than before)', function () {
    const pad = asideOpenRule();
    const extra = pad.replace('var(--bnav-h, 72px)', '').replace('env(safe-area-inset-bottom, 0px)', '').match(/(\d+)px/g) || [];
    const sum = extra.reduce(function (a, v) { return a + parseInt(v, 10); }, 0);
    assert.ok(sum <= 16, 'extra px ' + sum);
});

test('category rows are 48px tap targets with larger text on phones', function () {
    assert.ok(html.includes('aside.open .cat-toggle { min-height: 48px;'));
    assert.ok(/aside\.open \.cat-toggle \{[^}]*font-size: 0\.9rem/.test(html));
});

test('the rule lives in the phone media query and 404.html matches', function () {
    const i = html.indexOf('aside.open { display: flex;');
    const media = html.lastIndexOf('@media (max-width: 900px) {', i);
    assert.ok(media > 0 && html.lastIndexOf('/* Mobile breakpoint */', i) < media);
    assert.strictEqual(html, read('404.html'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
