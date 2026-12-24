#!/usr/bin/env node
// Home right-rail LEADERBOARD header opens the full Leaderboard UI (Dec 20, 2026).
// Clicking (or Enter/Space on) the LEADERBOARD / "XP, all time" header opens the
// existing #leaderboard panel through toggleLeaderboard, the same path the Home
// level/XP chip uses, and never closes it when it is already open.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
const rails = read('desktop-rails.js');
const HEAD = '<h3 class="bq-rail-lb-head" id="bqRailLbHead" role="button" tabindex="0" aria-label="Open the full Leaderboard/Badges" title="Open the full Leaderboard/Badges">Leaderboard/<wbr>Badges <small>XP, all time</small></h3>';

test('index.html, 404.html and desktop-rails.js mark the LEADERBOARD header as a button', () => {
    for (const f of ['index.html', '404.html', 'desktop-rails.js']) {
        const s = read(f);
        assert.ok(s.includes('<section class="bq-rail-card bq-rail-fill" id="bqRailTopCard">' + HEAD), f + ' header');
        assert.ok(!s.includes('id="bqRailTopCard"><h3>Leaderboard'), f + ' still has the plain header');
    }
    assert.strictEqual(read('index.html'), read('404.html'));
});
test('header shows a pointer cursor and a subtle hover style', () => {
    for (const f of ['index.html', '404.html', 'desktop-rails.js']) {
        assert.ok(/\.bq-rail-card h3\.bq-rail-lb-head\s*\{[^}]*cursor:\s*pointer/.test(read(f)), f + ' cursor');
        assert.ok(/h3\.bq-rail-lb-head:hover/.test(read(f)), f + ' hover');
    }
});

// ---- run desktop-rails.js against a tiny DOM and fire real events ----
function mk(id) {
    const el = { id, children: [], attrs: {}, listeners: {}, style: {}, className: '', _cls: new Set(),
        classList: { add(c) { el._cls.add(c); }, remove(c) { el._cls.delete(c); }, contains(c) { return el._cls.has(c); }, toggle() {} },
        setAttribute(k, v) { el.attrs[k] = String(v); }, getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; }, removeAttribute(k) { delete el.attrs[k]; },
        addEventListener(t, f) { (el.listeners[t] = el.listeners[t] || []).push(f); }, removeEventListener() {},
        appendChild(c) { el.children.push(c); return c; }, insertBefore(c) { el.children.push(c); return c; },
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
        getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
        set innerHTML(v) { el._h = v; }, get innerHTML() { return el._h || ''; },
        set textContent(v) { el._t = v; }, get textContent() { return el._t || ''; } };
    return el;
}
function boot(opts) {
    opts = opts || {};
    const els = {};
    ['home', 'bqRailLeft', 'bqRailRight', 'bqRailTop', 'leaderboard'].forEach((id) => { els[id] = mk(id); });
    const inner = mk('inner'); inner.className = 'home-inner';
    els.home.querySelector = (s) => (s === '.home-inner' ? inner : null);
    if (opts.lbOpen) els.leaderboard._cls.add('open');
    if (opts.lbMinimized) { els.leaderboard._cls.add('open'); els.leaderboard._cls.add('minimized'); }
    const docEl = mk('html'); docEl.classList.add('home-signed-in');
    const calls = { toggle: 0, auto: 0 };
    const win = { innerWidth: 1800, innerHeight: 900, matchMedia() { return null; }, addEventListener() {}, removeEventListener() {} };
    if (!opts.noToggle) win.toggleLeaderboard = function () { calls.toggle++; els.leaderboard._cls.add('open'); els.leaderboard._cls.delete('minimized'); };
    win.showLeaderboardAuto = function () { calls.auto++; };
    const doc = { readyState: 'complete', documentElement: docEl, body: mk('body'), head: mk('head'), hidden: false,
        getElementById: (id) => els[id] || null, createElement: () => mk('new'), querySelector: () => null, querySelectorAll: () => [],
        addEventListener() {}, removeEventListener() {} };
    const MO = function () { this.observe = () => {}; this.disconnect = () => {}; };
    const ctx = { window: win, document: doc, localStorage: { getItem: () => null }, requestAnimationFrame: (f) => f(),
        MutationObserver: MO, setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {}, console };
    win.MutationObserver = MO;
    vm.createContext(ctx);
    vm.runInContext(rails, ctx);
    // The header and its <small>, as the browser would hand them to closest().
    const head = mk('bqRailLbHead');
    const small = mk('small'); small.closest = (sel) => (sel === '#bqRailTopCard h3.bq-rail-lb-head' ? head : null);
    head.closest = small.closest;
    const fire = (type, target, extra) => {
        let prevented = false;
        const ev = Object.assign({ type, target, preventDefault() { prevented = true; }, stopPropagation() {} }, extra || {});
        (els.bqRailRight.listeners[type] || []).forEach((f) => f(ev));
        return prevented;
    };
    return { els, calls, fire, head, small };
}

test('desktop-rails.js wires click and keyboard on the right rail', () => {
    const b = boot();
    assert.ok((b.els.bqRailRight.listeners.click || []).length >= 1, 'click listener');
    assert.ok((b.els.bqRailRight.listeners.keydown || []).length >= 1, 'keydown listener');
});
test('clicking the LEADERBOARD header opens the full Leaderboard', () => {
    const b = boot();
    b.fire('click', b.head);
    assert.strictEqual(b.calls.toggle, 1);
    assert.ok(b.els.leaderboard.classList.contains('open'));
});
test('clicking the "XP, all time" label inside the header opens it too', () => {
    const b = boot();
    b.fire('click', b.small);
    assert.strictEqual(b.calls.toggle, 1);
});
test('Enter and Space on the header open the full Leaderboard', () => {
    for (const key of ['Enter', ' ']) {
        const b = boot();
        const prevented = b.fire('keydown', b.head, { key });
        assert.strictEqual(b.calls.toggle, 1, key);
        assert.ok(prevented, key + ' default prevented');
    }
    const b = boot();
    b.fire('keydown', b.head, { key: 'a' });
    assert.strictEqual(b.calls.toggle, 0, 'other keys do nothing');
});
test('an already open Leaderboard is not closed by the header', () => {
    const b = boot({ lbOpen: true });
    b.fire('click', b.head);
    assert.strictEqual(b.calls.toggle, 0);
    assert.ok(b.els.leaderboard.classList.contains('open'));
});
test('a minimized Leaderboard is reopened by the header', () => {
    const b = boot({ lbMinimized: true });
    b.fire('click', b.head);
    assert.strictEqual(b.calls.toggle, 1);
});
test('falls back to showLeaderboardAuto when toggleLeaderboard is not loaded yet', () => {
    const b = boot({ noToggle: true });
    b.fire('click', b.head);
    assert.strictEqual(b.calls.auto, 1);
});
test('clicking elsewhere in the rail does not open the Leaderboard', () => {
    const b = boot();
    const other = mk('other'); other.closest = () => null;
    b.fire('click', other);
    assert.strictEqual(b.calls.toggle, 0);
});
test('Nacho trivia still shows every answer with no Show all answers button', () => {
    const js = read('nacho-engage.js');
    assert.ok(!js.includes('Show all answers'));
    assert.ok(!js.includes('nachoTriviaExpand'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
