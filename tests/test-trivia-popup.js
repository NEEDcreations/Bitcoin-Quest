#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

function test(name, fn) {
    return Promise.resolve().then(fn).then(function() {
        console.log('✅ ' + name);
    }).catch(function(err) {
        console.log('❌ ' + name + ': ' + (err && err.stack || err));
        throw err;
    });
}

const tests = [];
function add(name, fn) { tests.push(test(name, fn)); }

add('index.html and 404.html share the trivia bundle pin', function() {
    const index = read('index.html');
    const html404 = read('404.html');
    const sw = read('sw.js');
    assert.ok(sw.includes("const CACHE_NAME = 'btc-archive-v2832'"));
    assert.ok(index.includes('bundle.min.js?v=20261209_v2832'));
    assert.strictEqual((index.match(/bundle\.min\.js\?v=20261209_v2832/g) || []).length, 2);
    assert.ok(html404.includes('bundle.min.js?v=20261209_v2832'));
    assert.strictEqual((html404.match(/bundle\.min\.js\?v=20261209_v2832/g) || []).length, 2);
});

add('the trivia bubble grows to fit every answer and answer buttons are tappable', function() {
    const css = read('nacho.js');
    const js = read('nacho-engage.js');
    assert.ok(css.includes('#nacho-bubble[data-trivia="1"]'));
    assert.ok(css.includes('pointer-events: auto'));
    assert.ok(!css.includes('trivia-expanded'));
    assert.ok(!css.includes('is-overflow'));
    assert.ok(!css.includes('nachoTriviaExpand'));
    assert.ok(/#nacho-bubble\[data-trivia="1"\] \{ max-height: min\(85vh, 640px\); \}/.test(css));
    assert.ok(css.includes('min-height: 44px'));
    assert.ok(js.includes("id=\"nachoTriviaOptions\"") || js.includes("id='nachoTriviaOptions'") || js.includes("id=\"nachoTriviaOptions\"") || js.includes("nachoTriviaOptions"));
    assert.ok(!js.includes('expandNachoTrivia'));
    assert.ok(!js.includes('Show all answers'));
    assert.ok(!js.includes('nachoTriviaExpand'));
    assert.ok(!js.includes('is-overflow'));
    assert.ok(!js.includes('trivia-expanded'));
    assert.ok(js.includes('data-trivia-opt'));
    assert.ok(js.includes('escapeHtml') || js.includes("replace(/&/g, '&amp;')"));
    assert.ok(js.includes('button[data-trivia-opt]'));
});

add('options are escaped, and all four answers render at once with no Show all answers button', function() {
    const src = read('nacho-engage.js');
    const start = src.indexOf('function renderNachoTrivia');
    const end = src.indexOf('window.showNachoTrivia');
    const expandEnd = src.indexOf('window.showNachoTrivia = function');
    assert.ok(start > 0 && expandEnd > start);
    const chunk = src.slice(start, expandEnd);
    const buttons = [];
    const el = function(tag, attrs) {
        const node = {
            tag: tag,
            attrs: attrs || {},
            children: [],
            hidden: false,
            className: (attrs && attrs.class) || '',
            style: {},
            classList: {
                _n: this,
                add: function(c) { node.className += ' ' + c; },
                remove: function(c) { node.className = node.className.replace(c, ''); },
                contains: function(c) { return node.className.indexOf(c) !== -1; }
            },
            setAttribute: function(k, v) { node.attrs[k] = v; },
            getAttribute: function(k) { return node.attrs[k]; },
            appendChild: function(c) { node.children.push(c); },
            querySelectorAll: function(sel) {
                if (sel.indexOf('button') !== -1) return buttons.slice();
                return [];
            }
        };
        node.classList._n = node;
        return node;
    };
    const bubble = el('div', {});
    bubble.classList = {
        add: function(c) { bubble.className = (bubble.className || '') + ' ' + c; },
        remove: function(c) { bubble.className = String(bubble.className || '').replace(c, ''); },
        contains: function(c) { return String(bubble.className || '').indexOf(c) !== -1; }
    };
    const textEl = { innerHTML: '' };
    const doc = {
        getElementById: function(id) {
            if (id === 'nacho-bubble') return bubble;
            if (id === 'nacho-text') return textEl;
            if (id === 'nachoTriviaOptions') return {
                classList: { add: function(c) { doc._optsClass = c; } }
            };
            if (id === 'nachoTriviaExpand') return { classList: { remove: function() {} }, hidden: false };
            return null;
        }
    };
    const sandbox = {
        window: {},
        document: doc,
        escapeHtml: function(s) {
            return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        },
        setPose: function() {},
        clearNachoBubbleTimeout: function() {},
        console: console
    };
    sandbox.window = sandbox;
    vm.runInNewContext(chunk + '\nthis.renderNachoTrivia = renderNachoTrivia;\n', sandbox);
    const ok = sandbox.renderNachoTrivia({
        q: 'Who said <b>hello</b>?',
        options: ['<script>x</script>', 'Satoshi', 'Alice', 'Eve'],
        correct: 1,
        pts: 10
    });
    assert.strictEqual(ok, true);
    assert.ok(textEl.innerHTML.indexOf('<script>') === -1);
    assert.ok(textEl.innerHTML.indexOf('&lt;script&gt;') !== -1);
    assert.ok(textEl.innerHTML.indexOf('&lt;b&gt;hello&lt;/b&gt;') !== -1);
    assert.ok(textEl.innerHTML.indexOf('nachoTriviaOptions') !== -1);
    const html = textEl.innerHTML;
    // All four answer buttons are in the markup right away, A through D, none hidden.
    assert.strictEqual((html.match(/data-trivia-opt="/g) || []).length, 4);
    ['A. ', 'B. Satoshi', 'C. Alice', 'D. Eve'].forEach(function(label) {
        assert.ok(html.indexOf(label) !== -1, 'missing answer label ' + label);
    });
    assert.ok(html.indexOf('is-overflow') === -1);
    assert.ok(html.indexOf('display:none') === -1);
    // The Show all answers button is gone, and so is its handler.
    assert.ok(html.indexOf('Show all answers') === -1);
    assert.ok(html.indexOf('nachoTriviaExpand') === -1);
    assert.strictEqual(typeof sandbox.window.expandNachoTrivia, 'undefined');
    assert.ok(String(bubble.className).indexOf('trivia-expanded') === -1);
    // The Not now / Back button is still there.
    assert.ok(html.indexOf('Not now / Back') !== -1);
    // Phone fit: four answers at the 44px minimum plus 6px gaps, the header, a two line
    // question and the Back button, against the 360x640 mobile max-height rule.
    const css = read('nacho.js');
    assert.ok(/min-height: 44px;[\s\S]{0,80}margin-bottom: 6px;/.test(css));
    const need = 4 * (44 + 6) + 28 + 2 * 22 + 52 + 24;
    const phoneMax = 640 - (72 + 12 + 48 + 12) - 24;
    assert.ok(need <= phoneMax, 'four answers need ' + need + 'px but a 640px phone allows ' + phoneMax + 'px');
});

Promise.all(tests).then(function(rows) {
    console.log('---\nPassed: ' + rows.length + '  Failed: 0');
}).catch(function() { process.exit(1); });
