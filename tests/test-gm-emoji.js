#!/usr/bin/env node
// Orange GM custom emoji: in the picker Custom tab, found by gm / good morning / hello,
// sent as the :gm: shortcode (never raw HTML), and rendered from a fixed same-origin SVG.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');

function load() {
    const regStart = src.indexOf('var CUSTOM_EMOJIS = {');
    const regEnd = src.indexOf('window.CUSTOM_EMOJIS = CUSTOM_EMOJIS;');
    const start = src.indexOf('var EMOJI_CATEGORIES = {');
    const end = src.indexOf('window.showEmojiPicker = function() {');
    if (regStart < 0 || regEnd <= regStart || start < 0 || end <= start) throw new Error('could not slice emoji code');
    const code = src.slice(regStart, regEnd) + '\n' + src.slice(start, end);
    const store = {};
    const sandbox = {
        auth: { currentUser: null },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); },
            removeItem: function (k) { delete store[k]; }
        },
        Date: Date, Object: Object, Array: Array, String: String, Number: Number, JSON: JSON, console: console
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox;
}

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('\u2705 ' + name); passed++; } catch (e) { console.log('\u274C ' + name + ': ' + (e && e.message)); failed++; }
}

test('gm is a registered custom emoji with a fixed same-origin src', function () {
    const ctx = load();
    assert.ok(ctx.CUSTOM_EMOJIS.gm, 'gm entry');
    assert.strictEqual(ctx.CUSTOM_EMOJIS.gm.src, '/assets/emoji/gm.svg');
    assert.ok(ctx.CUSTOM_EMOJIS.btc, 'btc entry kept');
});

test('the Custom picker tab lists :gm: as a shortcode', function () {
    const ctx = load();
    const custom = Array.from(ctx.EMOJI_INPUT_CATEGORIES.Custom);
    assert.ok(custom.indexOf(':gm:') !== -1, 'Custom tab: ' + custom.join(','));
    assert.ok(custom.every(function (e) { return /^:[a-z0-9_]+:$/.test(e); }), 'only shortcodes, no markup');
});

test('searching gm, good morning, and hello finds :gm:', function () {
    const ctx = load();
    ['gm', 'good morning', 'hello', 'morning'].forEach(function (q) {
        const hits = Array.from(ctx._emojiSearchMatches(q));
        assert.ok(hits.indexOf(':gm:') !== -1, q + ' should find :gm:, got ' + hits.slice(0, 12).join(','));
    });
});

test('hello still finds the waving hand too', function () {
    const ctx = load();
    const hits = Array.from(ctx._emojiSearchMatches('hello'));
    assert.ok(hits.indexOf('\u{1F44B}') !== -1);
});

test(':gm: renders the orange SVG; typed GM and attributes are left alone', function () {
    const ctx = load();
    const html = ctx.renderCustomEmojis('gm all :gm:');
    assert.ok(/<img class="bq-cemoji" src="\/assets\/emoji\/gm\.svg" alt=":gm:"/.test(html), html);
    assert.ok(html.indexOf('gm all ') === 0, 'plain typed gm stays text');
    assert.strictEqual(ctx.renderCustomEmojis('GM friends'), 'GM friends');
    const attr = '<a title=":gm:">x</a>';
    assert.strictEqual(ctx.renderCustomEmojis(attr), attr, 'attributes untouched');
});

test('gm.svg is a small static SVG in orange with no script or handlers', function () {
    const svg = fs.readFileSync(path.join(root, 'assets/emoji/gm.svg'), 'utf8');
    assert.ok(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg));
    assert.ok(/#f7931a/i.test(svg), 'orange ink');
    assert.ok(!/<script|on\w+=|href=|<image|<foreignObject/i.test(svg), 'no active content');
    assert.ok(svg.length < 2000, 'small asset');
});

console.log('Passed ' + passed + ', failed ' + failed);
process.exit(failed ? 1 : 0);
