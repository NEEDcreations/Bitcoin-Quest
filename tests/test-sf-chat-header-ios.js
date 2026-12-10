#!/usr/bin/env node
// Chat panel on phones (iPhone Safari): height follows the visible viewport
// (dvh) and stops under the top safe-area inset, so the Satoshi's Favor header
// and Minimize stay on screen. Desktop sizing is unchanged.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function injectedCss() {
    const start = src.indexOf('style.textContent = ');
    const end = src.indexOf('document.head.appendChild(style)', start);
    assert.ok(start > 0 && end > start);
    const expr = src.slice(start + 'style.textContent = '.length, end).replace(/;\s*$/, '');
    return vm.runInNewContext(expr, {});
}

function mobileRule() {
    const m = injectedCss().match(/@media\(max-width:900px\)\{#chatOverlay\{([^}]+)\}\}/);
    assert.ok(m, 'mobile #chatOverlay rule');
    return m[1];
}

test('mobile height uses dvh with a vh fallback first', function () {
    const r = mobileRule();
    const vh = r.indexOf('height:92vh!important');
    const dvh = r.indexOf('height:92dvh!important');
    assert.ok(vh === 0 && dvh > vh, r);
});

test('mobile max-height subtracts the top safe-area inset, dvh after the vh fallback', function () {
    const r = mobileRule();
    const a = r.indexOf('max-height:calc(100vh - env(safe-area-inset-top, 0px))!important');
    const b = r.indexOf('max-height:calc(100dvh - env(safe-area-inset-top, 0px))!important');
    assert.ok(a > 0 && b > a, r);
});

test('desktop rule is unchanged', function () {
    const css = injectedCss();
    assert.ok(css.includes('@media(min-width:901px){#chatOverlay{max-width:400px;right:16px;left:auto;border-radius:16px 16px 0 0;height:calc(100vh - var(--chat-title-bottom, 12px) - 8px)!important;max-height:none!important;}}'));
    assert.ok(!/@media\(max-width:900px\)[^}]*chat-title-bottom/.test(css));
});

test('header with the SF banner and Minimize is still the first child of the panel', function () {
    const s = src.indexOf("panel.id = 'chatOverlay';");
    const block = src.slice(s, src.indexOf('document.body.appendChild(panel);', s));
    assert.ok(block.includes('satoshiFavorChatBanner'));
    assert.ok(block.indexOf('panel.appendChild(header);') < block.indexOf('panel.appendChild(body);'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
