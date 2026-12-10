#!/usr/bin/env node
// Language setting (RLDA-118, Phil pick A): English reset clears cookies, Arabic sets lang and
// dir=rtl, success waits for the real translation, reload re-triggers, the pick follows the
// account (users.btc_lang, rules-checked), and user chat is marked notranslate.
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
    const appended = [];
    const timers = [];
    const writes = [];
    const store = Object.assign({}, opts.store || {});
    let combo = null;
    const html = {
        className: '',
        setAttribute: function (k, v) { attrs[k] = String(v); },
        getAttribute: function (k) { return attrs[k]; }
    };
    function el(tag) {
        return { tagName: tag, style: {}, id: '', innerHTML: '', appendChild: function (c) { appended.push(c); if (c.id) byId[c.id] = c; } };
    }
    const document = {
        documentElement: html,
        get cookie() { return cookies.join('\n'); },
        set cookie(v) { cookies.push(String(v)); },
        getElementById: function (id) { return byId[id] || null; },
        createElement: el,
        querySelector: function (sel) { return sel === '.goog-te-combo' ? combo : null; },
        head: null,
        body: null
    };
    document.head = el('head');
    document.body = el('body');
    const status = { innerHTML: '' };
    byId.langStatus = status;
    const listeners = {};
    const ctx = {
        document: document,
        location: { hostname: 'bitcoinquest.test', reload: function () { ctx.reloaded = true; } },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); }
        },
        setTimeout: function (fn) { fn(); return 0; },
        setInterval: function (fn) { timers.push(fn); return timers.length; },
        clearInterval: function (id) { if (id) timers[id - 1] = null; },
        Event: function (type) { this.type = type; },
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
        ctx: ctx, cookies: cookies, attrs: attrs, store: store, status: status, writes: writes, html: html, appended: appended, listeners: listeners,
        addCombo: function () { combo = { value: '', events: 0, dispatchEvent: function () { combo.events++; } }; return combo; },
        widgetReady: function () { if (typeof ctx.googleTranslateReady === 'function') ctx.googleTranslateReady(); },
        runTimers: function (n) { for (let i = 0; i < (n || 1); i++) timers.forEach(function (fn) { if (fn) fn(); }); },
        liveTimers: function () { return timers.filter(Boolean).length; }
    };
}

test('English reset clears googtrans cookies, restores lang=en dir=ltr, clears the account field', () => {
    const env = makeEnv({ signedIn: true, store: { btc_lang: 'ar' } });
    env.ctx.changeLanguage('');
    assert.strictEqual(env.store.btc_lang, '');
    assert.ok(env.cookies.filter(function (c) { return /^googtrans=; expires=Thu, 01 Jan 1970/.test(c); }).length >= 3, env.cookies.join(' | '));
    assert.strictEqual(env.attrs.lang, 'en');
    assert.strictEqual(env.attrs.dir, 'ltr');
    assert.strictEqual(env.writes[env.writes.length - 1].p.btc_lang, '__delete__');
    assert.ok(env.ctx.reloaded);
});

test('Arabic sets lang=ar and dir=rtl; other languages stay ltr', () => {
    const env = makeEnv();
    env.ctx.changeLanguage('ar');
    assert.strictEqual(env.attrs.lang, 'ar');
    assert.strictEqual(env.attrs.dir, 'rtl');
    env.ctx.changeLanguage('es');
    assert.strictEqual(env.attrs.lang, 'es');
    assert.strictEqual(env.attrs.dir, 'ltr');
});

test('success text waits until the translation actually applies', () => {
    const env = makeEnv();
    env.ctx.changeLanguage('es');
    assert.ok(env.status.innerHTML.indexOf('Translating') !== -1);
    env.widgetReady();
    assert.ok(env.status.innerHTML.indexOf('Translated!') === -1, 'not before the combo exists');
    const combo = env.addCombo();
    env.runTimers(1);
    assert.strictEqual(combo.value, 'es');
    assert.ok(combo.events >= 1, 'change dispatched');
    assert.ok(env.status.innerHTML.indexOf('Translated!') === -1, 'combo set is not success');
    env.html.className = 'translated-ltr';
    env.runTimers(1);
    assert.ok(env.status.innerHTML.indexOf('Translated!') !== -1, env.status.innerHTML);
    assert.strictEqual(env.liveTimers(), 0, 'retry loop stops');
});

test('a translation that never applies ends with a reload hint, not a false success', () => {
    const env = makeEnv();
    env.ctx.changeLanguage('fr');
    env.widgetReady();
    env.addCombo();
    env.runTimers(60);
    assert.ok(env.status.innerHTML.indexOf('Translated!') === -1);
    assert.ok(env.status.innerHTML.indexOf('reload once') !== -1, env.status.innerHTML);
});

test('reload path loads the widget and triggers the saved language', () => {
    const env = makeEnv({ store: { btc_lang: 'de' } });
    assert.ok(env.appended.some(function (n) { return n.id === 'gtranslate'; }), 'widget script added');
    assert.ok(env.cookies.some(function (c) { return c.indexOf('googtrans=/en/de') === 0; }));
    env.widgetReady();
    const combo = env.addCombo();
    env.runTimers(1);
    assert.strictEqual(combo.value, 'de', 'saved language selected after reload');
});

test('a route change re-applies the language if the page slipped back to English', () => {
    const env = makeEnv({ store: { btc_lang: 'pt' } });
    env.widgetReady();
    const combo = env.addCombo();
    env.html.className = 'translated-ltr';
    combo.value = 'pt';
    env.runTimers(1);
    env.html.className = '';
    combo.value = '';
    (env.listeners.hashchange || []).forEach(function (fn) { fn(); });
    env.runTimers(1);
    assert.strictEqual(combo.value, 'pt');
});

test('signed-in pick is saved to users.btc_lang; unknown codes are ignored', () => {
    const env = makeEnv({ signedIn: true });
    env.ctx.changeLanguage('zh-CN');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.writes[0])), { c: 'users', id: 'u1', p: { btc_lang: 'zh-CN' } });
    env.ctx.changeLanguage('xx');
    assert.strictEqual(env.writes.length, 1, 'unknown language not written');
    assert.strictEqual(env.store.btc_lang, 'zh-CN');
});

test('the account language applies on a new device', () => {
    const env = makeEnv({ store: {} });
    assert.strictEqual(env.ctx.bqSyncLangFromAccount({ btc_lang: 'ja' }), true);
    assert.strictEqual(env.store.btc_lang, 'ja');
    assert.ok(env.cookies.some(function (c) { return c.indexOf('googtrans=/en/ja') === 0; }));
    assert.strictEqual(env.ctx.bqSyncLangFromAccount({ btc_lang: 'ja' }), false, 'no repeat work');
    assert.strictEqual(env.ctx.bqSyncLangFromAccount({ btc_lang: '<b>' }), false, 'bad value ignored');
    assert.ok(ranking.indexOf("window.bqSyncLangFromAccount(currentUser)") !== -1, 'loadUser calls it');
});

test('global chat names, message text, and reply previews are marked notranslate', () => {
    const chat = read('global-chat.js');
    const render = chat.slice(chat.indexOf("var _factionStyle = !isNacho && m.faction"), chat.indexOf('var reactions = m.reactions || {};'));
    assert.ok(render.indexOf('<span class="notranslate" translate="no" style="\' + nameStyle') !== -1, 'name');
    assert.strictEqual((render.match(/<div class="notranslate" translate="no" style="color:var\(--text\);font-size:0\.85rem;line-height:1\.5;word-break:break-word;/g) || []).length, 3, 'three text bodies');
    // Reply preview text goes through the ship's _gcSeedMask; accept it masked or unmasked.
    assert.ok(/<span class="notranslate" translate="no" style="color:var\(--text-muted\);">' \+ esc\((?:_gcSeedMask\()?m\.replyToText/.test(render), 'reply preview');
});

test('rules allow btc_lang only as a known language code', () => {
    const rules = read('firestore.rules');
    const fields = rules.slice(rules.indexOf('function profileClientFields()'), rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(fields.indexOf("'btc_lang'") !== -1, 'allowlisted');
    const shape = rules.slice(rules.indexOf('function profileShapeOk()'));
    const m = shape.match(/request\.resource\.data\.btc_lang in \[([^\]]+)\]/);
    assert.ok(m, 'value check present');
    const codes = m[1].split(',').map(function (s) { return s.trim().replace(/'/g, ''); });
    const selStart = ranking.indexOf('<select id="langSelect"');
    const select = ranking.slice(selStart, ranking.indexOf('</select>', selStart));
    const options = (select.match(/<option value="([^"]+)"/g) || []).map(function (o) { return o.replace(/<option value="|"/g, ''); });
    assert.deepStrictEqual(codes.slice().sort(), options.slice().sort(), 'rules list matches the Settings dropdown');
    const list = ranking.match(/var BQ_LANGS = \[([^\]]+)\]/)[1].split(',').map(function (s) { return s.trim().replace(/'/g, ''); });
    assert.deepStrictEqual(list.slice().sort(), options.slice().sort(), 'client list matches the dropdown');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
