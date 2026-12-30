#!/usr/bin/env node
// Bonus spin Use from Inventory or the Quest Hub opens the wheel on top of it,
// even when that screen was raised to 450000 (Settings) or 480000+ (gift screen),
// and the floating buttons stay hidden while the wheel is open.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const quests = read('quests.js');
const html = read('index.html');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function slice(src, startNeedle, endNeedle) {
    const s = src.indexOf(startNeedle);
    assert.ok(s >= 0, 'missing ' + startNeedle);
    const e = src.indexOf(endNeedle, s);
    assert.ok(e > s, 'missing ' + endNeedle);
    return src.slice(s, e);
}

function run(layers) {
    const els = {};
    Object.keys(layers).forEach(function (id) { els[id] = { id: id, style: { zIndex: String(layers[id]) } }; });
    const timers = [];
    const ctx = {
        window: {},
        document: { getElementById: function (id) { return els[id] || null; } },
        currentUser: { bonusSpins: 2 },
        showToast: function () {},
        _renderNookSubTabs: function () {},
        setTimeout: function (fn) { timers.push(fn); },
        showSpinWheel: function () { els.spinModal = { id: 'spinModal', style: { zIndex: '110000' } }; },
        firebase: { functions: function () { return { httpsCallable: function () { return function () { return { then: function (ok) { ok({ data: { success: true, bonusSpins: 1 } }); return { catch: function () {} }; } }; }; } }; } }
    };
    ctx.window = ctx;
    ctx.getComputedStyle = function (el) { return { zIndex: el.style.zIndex }; };
    vm.createContext(ctx);
    const src = slice(quests, 'function _raiseSpinOverOpenLayers()', 'function _renderNookHistory()');
    vm.runInContext(src, ctx);
    ctx._nookUseBonusSpin({ disabled: false, textContent: 'Use' });
    timers.forEach(function (fn) { fn(); });
    assert.ok(els.spinModal, 'wheel opened');
    return Number(els.spinModal.style.zIndex);
}

test('Use from Inventory over a gift screen puts the wheel above the sheet', function () {
    const z = run({ inventorySheetOverlay: 480002 });
    assert.ok(z > 480002, 'wheel z ' + z);
});

test('Use from the Quest Hub opened via Settings puts the wheel above the hub', function () {
    const z = run({ questHubOverlay: 450000 });
    assert.ok(z > 450000, 'wheel z ' + z);
});

test('both open: the wheel goes above the higher one', function () {
    const z = run({ questHubOverlay: 450000, inventorySheetOverlay: 480004 });
    assert.ok(z > 480004, 'wheel z ' + z);
});

test('nothing raised: the wheel keeps its 110000 floor', function () {
    assert.strictEqual(run({ questHubOverlay: 100000 }), 110000);
    assert.strictEqual(run({}), 110000);
});

test('the wheel is lifted right after showSpinWheel, inside the same timer', function () {
    const body = slice(quests, 'window._nookUseBonusSpin = function', 'function _renderNookHistory()');
    assert.ok(/showSpinWheel\(\);\s*_raiseSpinOverOpenLayers\(\);/.test(body));
});

test('floating buttons are hidden while #spinModal is open', function () {
    assert.ok(html.includes('body:has(#spinModal) .fab-btn,'));
    assert.ok(html.includes('body:has(#spinModal) #fabMinimizeBtn,'));
    assert.ok(/body:has\(#spinModal\) #fabExpandBtn \{ visibility:hidden !important; pointer-events:none !important; \}/.test(html));
    assert.strictEqual(html, read('404.html'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
