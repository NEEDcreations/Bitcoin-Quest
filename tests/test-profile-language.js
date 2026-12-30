#!/usr/bin/env node
// Profile language setting (RLDA-118), follow-up on top of the Dec 10 fix:
// late paints and back/forward re-apply the saved language, Arabic keeps inputs left to right,
// and the Home rail chat preview plus the pinned chat banner stay untranslated.
// Also re-checks the five RLDA-118 behaviors: dynamic re-apply, Arabic RTL, toast timing,
// chat notranslate, and users.btc_lang persistence.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const ranking = read('ranking.js');
let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('\u2705 ' + name); passed++; } catch (e) { console.log('\u274C ' + name + ': ' + (e && e.message)); failed++; }
}

function makeEnv(opts) {
    opts = opts || {};
    const a = ranking.indexOf('/* LANG_START */');
    const b = ranking.indexOf('/* LANG_END */');
    assert.ok(a !== -1 && b > a, 'language block markers');
    const cookies = [];
    const attrs = {};
    const byId = {};
    const timers = [];
    const timeouts = [];
    const writes = [];
    const store = Object.assign({}, opts.store || {});
    let combo = null;
    const html = {
        className: '',
        setAttribute: function (k, v) { attrs[k] = String(v); },
        getAttribute: function (k) { return attrs[k]; }
    };
    function el(tag) {
        return { tagName: tag, style: {}, id: '', innerHTML: '', appendChild: function (c) { if (c.id) byId[c.id] = c; } };
    }
    const document = {
        documentElement: html,
        get cookie() { return cookies.join('\n'); },
        set cookie(v) { cookies.push(String(v)); },
        getElementById: function (id) { return byId[id] || null; },
        createElement: el,
        querySelector: function (sel) { return sel === '.goog-te-combo' ? combo : null; }
    };
    document.head = el('head');
    document.body = el('body');
    const status = { innerHTML: '' };
    byId.langStatus = status;
    const listeners = {};
    const observers = [];
    function FakeMutationObserver(cb) { this.cb = cb; this.target = null; }
    FakeMutationObserver.prototype.observe = function (t) { this.target = t; observers.push(this); };
    const ctx = {
        document: document,
        location: { hostname: 'bitcoinquest.test', reload: function () { ctx.reloaded = true; } },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); }
        },
        setTimeout: function (fn) { timeouts.push(fn); return timeouts.length; },
        setInterval: function (fn) { timers.push(fn); return timers.length; },
        clearInterval: function (id) { if (id) timers[id - 1] = null; },
        Event: function (type) { this.type = type; },
        MutationObserver: FakeMutationObserver,
        auth: opts.signedIn ? { currentUser: { uid: 'u1', isAnonymous: false } } : { currentUser: null },
        currentUser: opts.signedIn ? {} : null,
        db: {
            collection: function (c) { return { doc: function (id) { return { update: function (p) { writes.push({ c: c, id: id, p: p }); return Promise.resolve(); } }; } }; }
        },
        firebase: { firestore: { FieldValue: { delete: function () { return '__delete__'; } } } },
        google: { translate: { TranslateElement: function () {} } },
        Object: Object, Array: Array, String: String, Number: Number
    };
    ctx.window = ctx;
    ctx.addEventListener = function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); };
    vm.runInNewContext(ranking.slice(a, b), ctx);
    return {
        ctx: ctx, attrs: attrs, store: store, status: status, writes: writes, html: html, listeners: listeners, observers: observers, body: document.body,
        addCombo: function () { combo = { value: '', events: 0, dispatchEvent: function () { combo.events++; } }; return combo; },
        combo: function () { return combo; },
        widgetReady: function () { if (typeof ctx.googleTranslateReady === 'function') ctx.googleTranslateReady(); },
        runTimers: function (n) { for (let i = 0; i < (n || 1); i++) timers.forEach(function (fn) { if (fn) fn(); }); },
        liveTimers: function () { return timers.filter(Boolean).length; },
        flushTimeouts: function () { const list = timeouts.splice(0); list.forEach(function (fn) { fn(); }); },
        fire: function (type) { (listeners[type] || []).forEach(function (fn) { fn(); }); },
        mutate: function (nodes) { observers.forEach(function (o) { o.cb([{ addedNodes: nodes }]); }); }
    };
}

function node(tag, cls, id) { return { nodeType: 1, tagName: tag, className: cls || '', id: id || '' }; }

// Load with a saved language, widget ready, page translated.
function translatedEnv(lang) {
    const env = makeEnv({ store: { btc_lang: lang } });
    env.widgetReady();
    const combo = env.addCombo();
    env.html.className = 'translated-ltr';
    combo.value = lang;
    env.runTimers(1);
    assert.strictEqual(env.liveTimers(), 0, 'initial retry loop settled');
    return env;
}

function slipToEnglish(env) { env.html.className = ''; env.combo().value = ''; }

test('a late paint that brings English back re-applies the saved language (debounced)', () => {
    const env = translatedEnv('de');
    assert.strictEqual(env.observers.length, 1, 'observer installed');
    assert.strictEqual(env.observers[0].target, env.body, 'watches the body');
    slipToEnglish(env);
    env.mutate([node('DIV', 'quest-card')]);
    assert.strictEqual(env.combo().value, '', 'debounced, not instant');
    env.flushTimeouts();
    env.runTimers(1);
    assert.strictEqual(env.combo().value, 'de', 'saved language re-selected');
});

test('Google Translate output and text nodes do not retrigger translation', () => {
    const env = translatedEnv('de');
    slipToEnglish(env);
    env.mutate([node('FONT'), node('DIV', 'skiptranslate'), node('DIV', 'goog-te-spinner'), { nodeType: 3 }]);
    env.flushTimeouts();
    env.runTimers(1);
    assert.strictEqual(env.combo().value, '', 'ignored');
});

test('a late paint while the page is still translated does not restart the retry loop', () => {
    const env = translatedEnv('fr');
    env.mutate([node('DIV', 'chat-row')]);
    env.flushTimeouts();
    assert.strictEqual(env.liveTimers(), 0, 'no retry loop');
});

test('back/forward (popstate) re-applies the language if the page slipped to English', () => {
    const env = translatedEnv('pt');
    slipToEnglish(env);
    env.fire('popstate');
    env.runTimers(1);
    assert.strictEqual(env.combo().value, 'pt');
});

test('route change restores Arabic dir=rtl if something reset it', () => {
    const env = translatedEnv('ar');
    env.attrs.dir = 'ltr';
    env.fire('hashchange');
    assert.strictEqual(env.attrs.dir, 'rtl');
    assert.strictEqual(env.attrs.lang, 'ar');
});

test('Arabic sets lang=ar and dir=rtl; leaving Arabic restores ltr; inputs stay ltr', () => {
    const env = makeEnv();
    env.ctx.changeLanguage('ar');
    assert.strictEqual(env.attrs.lang, 'ar');
    assert.strictEqual(env.attrs.dir, 'rtl');
    env.ctx.changeLanguage('es');
    assert.strictEqual(env.attrs.dir, 'ltr');
    ['index.html', '404.html'].forEach(function (f) {
        assert.ok(/html\[dir="rtl"\] input[^{]*\{ direction: ltr; \}/.test(read(f)), f + ' keeps inputs ltr in RTL');
    });
});

test('success text waits until the translation actually applies', () => {
    const env = makeEnv();
    env.ctx.changeLanguage('es');
    assert.ok(env.status.innerHTML.indexOf('Translating') !== -1);
    env.widgetReady();
    const combo = env.addCombo();
    env.runTimers(1);
    assert.strictEqual(combo.value, 'es');
    assert.ok(env.status.innerHTML.indexOf('Translated!') === -1, 'not before the page is translated');
    env.html.className = 'translated-ltr';
    env.runTimers(1);
    assert.ok(env.status.innerHTML.indexOf('Translated!') !== -1, env.status.innerHTML);
});

test('user chat stays untranslated: messages, Home rail preview, pinned banner', () => {
    const chat = read('global-chat.js');
    assert.strictEqual((chat.match(/<div class="notranslate" translate="no" style="color:var\(--text\);font-size:0\.85rem;line-height:1\.5;word-break:break-word;/g) || []).length, 3, 'three message bodies');
    const pin = chat.slice(chat.indexOf('function _renderPinnedBanner('));
    const pinBody = pin.slice(0, pin.indexOf('\n}\n'));
    assert.ok(pinBody.indexOf('<span class="notranslate" translate="no" style="font-size:0.65rem;') !== -1, 'pinned author');
    assert.ok(pinBody.indexOf('<span class="notranslate" translate="no" style="font-size:0.72rem;') !== -1, 'pinned text');
    const rails = read('desktop-rails.js');
    assert.ok(rails.indexOf('<span class="bq-rail-msg notranslate" translate="no"><b>') !== -1, 'Home rail chat preview');
});

test('signed-in pick is saved to users.btc_lang and the account value loads on a new device', () => {
    const env = makeEnv({ signedIn: true });
    env.ctx.changeLanguage('ja');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.writes[0])), { c: 'users', id: 'u1', p: { btc_lang: 'ja' } });
    const fresh = makeEnv({ store: {} });
    assert.strictEqual(fresh.ctx.bqSyncLangFromAccount({ btc_lang: 'ja' }), true);
    assert.strictEqual(fresh.store.btc_lang, 'ja');
    assert.ok(ranking.indexOf('window.bqSyncLangFromAccount(currentUser)') !== -1, 'loadUser calls it');
});

test('rules allow btc_lang on the owner user doc, known codes only (rules unchanged)', () => {
    const rules = read('firestore.rules');
    const fields = rules.slice(rules.indexOf('function profileClientFields()'), rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(fields.indexOf("'btc_lang'") !== -1, 'allowlisted');
    const m = rules.slice(rules.indexOf('function profileShapeOk()')).match(/request\.resource\.data\.btc_lang in \[([^\]]+)\]/);
    assert.ok(m, 'value check present');
    const codes = m[1].split(',').map(function (s) { return s.trim().replace(/'/g, ''); });
    const list = ranking.match(/var BQ_LANGS = \[([^\]]+)\]/)[1].split(',').map(function (s) { return s.trim().replace(/'/g, ''); });
    assert.deepStrictEqual(codes.slice().sort(), list.slice().sort(), 'rules list matches client list');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
