#!/usr/bin/env node
// Daily Spin on phones: the card fits above the bottom nav, beats the
// 100vh - 80px cap in patches.js, compacts after a spin so Open gift and
// Awesome stay on screen, and the floating buttons are hidden under it.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const app = read('app.js');
const patches = read('patches.js');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function spinBlock() {
    const start = html.indexOf('/* Daily Spin on phones:');
    assert.ok(start > 0, 'spin block');
    const media = html.indexOf('@media (max-width: 900px) {', start);
    const end = html.indexOf('\n        }\n', media);
    assert.ok(media > start && end > media);
    return html.slice(media, end);
}

test('the spin overlay pads for the top inset and the bottom nav on phones', function () {
    const css = spinBlock();
    assert.ok(css.includes('#spinModal { padding: calc(env(safe-area-inset-top, 0px) + 8px) 12px calc(var(--bnav-h, 72px) + env(safe-area-inset-bottom, 0px) + 8px) !important; }'));
});

test('the card is capped to the padded overlay and scrolls inside', function () {
    const css = spinBlock();
    assert.ok(css.includes('body #spinModal > div { max-height: 100% !important; overflow-y: auto !important;'));
});

test('the cap out-ranks the patches.js 100vh - 80px rule', function () {
    // patches.js injects its style at runtime, after index.html, with the same
    // !important; a higher specificity selector is what makes ours win.
    assert.ok(patches.includes('#spinModal > div, #donateModal > div {    max-height: calc(100vh - 80px) !important;'));
    assert.ok(spinBlock().includes('body #spinModal > div {'));
});

test('after a spin the intro, SPIN button and big wheel step aside', function () {
    const css = spinBlock();
    assert.ok(css.includes('#spinModal > div:has(#spinOpenGiftBtn) .spin-gift-note,'));
    assert.ok(css.includes('#spinModal > div:has(#spinOpenGiftBtn) #spinBtn { display: none !important; }'));
    assert.ok(css.includes('#spinModal > div:has(#spinOpenGiftBtn) #spinWheelContainer { width: 120px !important; height: 120px !important;'));
    // #spinOpenGiftBtn exists only once a spin result is painted.
    assert.ok(app.includes("openGiftBtn.id = 'spinOpenGiftBtn';"));
    assert.strictEqual((app.match(/spinOpenGiftBtn/g) || []).length, 1);
});

test('result buttons keep their 44px tap height', function () {
    assert.ok(!/spin-open-gift-btn[^}]*min-height:\s*(?:[0-3]?\d|4[0-3])px/.test(spinBlock()));
    assert.ok(app.includes("#spinModal .spin-open-gift-btn{") && app.includes('min-height:44px;}'));
});

test('floating buttons are hidden while #spinModal is open', function () {
    assert.ok(/body:has\(#spinModal\) #fabExpandBtn \{ visibility:hidden !important; pointer-events:none !important; \}/.test(html));
    assert.ok(html.includes('body:has(#spinModal) .fab-btn,'));
});

test('desktop is untouched and 404.html matches index.html', function () {
    const start = html.indexOf('/* Daily Spin on phones:');
    const pre = html.slice(start, html.indexOf('@media (max-width: 900px) {', start));
    assert.ok(!pre.includes('#spinModal {'), 'no spin rules outside the phone media query');
    assert.strictEqual(html, read('404.html'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
