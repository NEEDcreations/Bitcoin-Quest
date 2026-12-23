#!/usr/bin/env node
// ⋯ More tools toggle: a transient visibility hold on the chat button (keyboard
// open, fab-hold) must not latch chat-fab-hidden / fab-tools-unavailable, which
// set the toggle to display:none until the next chat button change (the blink).
// A real hide (display:none) still removes the toggle.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function toggleScript() {
    const anchor = html.indexOf("var TOOL_IDS = ['aiToolsBtn', 'dashboardFloatBtn', 'lbFloatBtn'];");
    assert.ok(anchor > 0, 'toggle script');
    const start = html.lastIndexOf('<script>', anchor) + '<script>'.length;
    const end = html.indexOf('<\/script>', anchor);
    return html.slice(start, end);
}

function classList() {
    const set = new Set();
    return {
        set: set,
        add: function (c) { set.add(c); },
        remove: function (c) { set.delete(c); },
        contains: function (c) { return set.has(c); },
        toggle: function (c, on) { if (on === undefined) on = !set.has(c); if (on) set.add(c); else set.delete(c); return on; }
    };
}

function el(id, computed) {
    const props = {};
    return {
        id: id,
        computed: computed,
        attrs: {},
        style: {
            getPropertyValue: function (k) { return props[k] ? props[k].v : ''; },
            getPropertyPriority: function (k) { return props[k] ? props[k].p : ''; }
        },
        hasAttribute: function (a) { return Object.prototype.hasOwnProperty.call(this.attrs, a); },
        setAttribute: function (a, v) { this.attrs[a] = String(v); },
        focus: function () {}
    };
}

function boot() {
    const els = {
        chatOverlayBtn: el('chatOverlayBtn', { display: 'flex', visibility: 'visible' }),
        fabExpandBtn: el('fabExpandBtn', { display: 'flex', visibility: 'visible' }),
        aiToolsBtn: el('aiToolsBtn', { display: 'none', visibility: 'visible' }),
        dashboardFloatBtn: el('dashboardFloatBtn', { display: 'none', visibility: 'visible' }),
        lbFloatBtn: el('lbFloatBtn', { display: 'none', visibility: 'visible' })
    };
    const body = { classList: classList() };
    // Phone width, so the wide-column rails check (railsCoverFabs) stays off and
    // the toggle follows the chat button as these tests expect.
    const win = { innerWidth: 390, addEventListener: function () {} };
    const ctx = {
        window: win,
        document: {
            body: body,
            // railsCoverFabs reads the <html> classes.
            documentElement: { classList: classList() },
            getElementById: function (id) { return els[id] || null; },
            addEventListener: function () {}
        },
        MutationObserver: function () { this.observe = function () {}; }
    };
    win.getComputedStyle = function (e) { return e.computed; };
    vm.createContext(ctx);
    vm.runInContext(toggleScript(), ctx);
    return { els: els, body: body.classList, win: win };
}

test('a keyboard or fab-hold visibility hold on chat does not hide the ⋯ toggle', function () {
    const t = boot();
    t.els.chatOverlayBtn.computed = { display: 'flex', visibility: 'hidden' };
    t.win.syncFabToolsToggle();
    assert.ok(!t.body.contains('chat-fab-hidden'));
    assert.ok(!t.body.contains('fab-tools-unavailable'));
    t.els.chatOverlayBtn.computed = { display: 'flex', visibility: 'visible' };
    t.win.syncFabToolsToggle();
    assert.ok(!t.body.contains('chat-fab-hidden'));
});

test('the menu still opens and closes with only aria-expanded and the tools class changing', function () {
    const t = boot();
    t.win.toggleFabMinimize();
    assert.ok(t.body.contains('fab-tools-open'));
    assert.strictEqual(t.els.fabExpandBtn.attrs['aria-expanded'], 'true');
    assert.ok(!t.body.contains('chat-fab-hidden') && !t.body.contains('fab-tools-unavailable'));
    t.win.toggleFabMinimize();
    assert.ok(!t.body.contains('fab-tools-open'));
    assert.strictEqual(t.els.fabExpandBtn.attrs['aria-expanded'], 'false');
});

test('the menu can open while chat is under a visibility hold', function () {
    const t = boot();
    t.els.chatOverlayBtn.computed = { display: 'flex', visibility: 'hidden' };
    t.win.toggleFabMinimize();
    assert.ok(t.body.contains('fab-tools-open'));
});

test('a real chat hide (data-em-hidden) still removes the toggle', function () {
    const t = boot();
    // Since the phone-nav change, chatHidden() no longer reads computed display;
    // a real hide is data-em-hidden or an important inline display:none.
    t.els.chatOverlayBtn.attrs['data-em-hidden'] = 'lite';
    t.win.syncFabToolsToggle();
    assert.ok(t.body.contains('chat-fab-hidden'));
    assert.ok(t.body.contains('fab-tools-unavailable'));
});

test('no tools offered still removes the toggle', function () {
    const t = boot();
    ['aiToolsBtn', 'dashboardFloatBtn', 'lbFloatBtn'].forEach(function (id) { t.els[id].attrs['data-em-hidden'] = 'lite'; });
    t.win.syncFabToolsToggle();
    assert.ok(t.body.contains('fab-tools-unavailable'));
});

test('the keyboard and fab-hold rules still hide the toggle themselves', function () {
    assert.ok(html.includes('body.kb-open #fabExpandBtn,'));
    assert.ok(html.includes('body.fab-hold #fabExpandBtn,'));
    assert.strictEqual(html, fs.readFileSync(path.join(root, '404.html'), 'utf8'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
