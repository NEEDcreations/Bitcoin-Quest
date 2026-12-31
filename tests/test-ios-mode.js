#!/usr/bin/env node
'use strict';

// ios-mode.js: iOS app mode hides Premium / checkout, Donate, and Kids /
// Classroom. The plain website and a crafted ?client=ios-app link stay unchanged.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(root, 'ios-mode.js'), 'utf8');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(function () {
        console.log('✅ ' + name); passed++;
    }, function (e) {
        console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++;
    }));
}

function classList() {
    const set = new Set();
    return { add: function (c) { set.add(c); }, contains: function (c) { return set.has(c); }, size: function () { return set.size; } };
}

function makeEnv(opts) {
    const o = opts || {};
    const url = new URL(o.url || 'https://bitcoineducation.quest/');
    const log = { replaceState: [], replace: [], listeners: [], docListeners: [], appended: [], toasts: [], fetches: [], callables: [] };
    const storage = Object.assign({}, o.session || {});
    const sessionStorage = {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
        setItem: function (k, v) { storage[k] = String(v); },
        removeItem: function (k) { delete storage[k]; },
    };
    const location = {
        get href() { return url.href; },
        get host() { return url.host; },
        get hostname() { return url.hostname; },
        get pathname() { return url.pathname; },
        get search() { return url.search; },
        get hash() { return url.hash; },
        replace: function (to) { log.replace.push(to); },
    };
    const head = { appendChild: function (el) { log.appended.push(el); } };
    const body = { classList: classList(), appendChild: function (el) { log.appended.push(el); }, querySelectorAll: function () { return []; } };
    const document = {
        referrer: o.referrer || '',
        readyState: o.readyState || 'loading',
        documentElement: { classList: classList(), appendChild: function (el) { log.appended.push(el); } },
        head: head,
        body: o.noBody ? null : body,
        getElementById: function () { return null; },
        createElement: function (tag) {
            return { tagName: tag.toUpperCase(), style: { setProperty: function () {} }, setAttribute: function () {}, textContent: '', id: '' };
        },
        addEventListener: function (type, fn, cap) { log.docListeners.push({ type: type, fn: fn, cap: cap }); },
    };
    function realFetch(input) { log.fetches.push(String(input)); return Promise.resolve({ ok: true }); }
    function FakeFunctions() {}
    FakeFunctions.prototype.httpsCallable = function (name) {
        return function (data) { log.callables.push(name); return Promise.resolve({ data: { name: name, data: data } }); };
    };
    const fnInstance = new FakeFunctions();
    const window = {
        location: location,
        history: {
            state: null,
            replaceState: function (s, t, u) {
                log.replaceState.push(u);
                const next = new URL(u, url.href);
                url.pathname = next.pathname; url.search = next.search; url.hash = next.hash;
            },
        },
        sessionStorage: sessionStorage,
        addEventListener: function (type, fn) { log.listeners.push({ type: type, fn: fn }); },
        navigator: { userAgent: o.ua || 'Mozilla/5.0', share: o.share },
        Capacitor: o.capacitor || undefined,
        fetch: realFetch,
        firebase: o.firebase === false ? undefined : { functions: function () { return fnInstance; } },
        crypto: { getRandomValues: function (arr) { for (let i = 0; i < arr.length; i++) arr[i] = i + 1; return arr; } },
        MutationObserver: function () { this.observe = function () {}; },
        showToast: function (t) { log.toasts.push(t); },
    };
    window.window = window;
    const ctx = vm.createContext({
        window: window,
        document: document,
        navigator: window.navigator,
        URL: URL,
        URLSearchParams: URLSearchParams,
        Promise: Promise,
        setTimeout: setTimeout,
        MutationObserver: window.MutationObserver,
        TextEncoder: TextEncoder,
    });
    return {
        window: window,
        document: document,
        log: log,
        session: storage,
        run: function () { vm.runInContext(SRC, ctx, { filename: 'ios-mode.js' }); return this; },
        click: function (href) {
            const handler = log.docListeners.filter(function (l) { return l.type === 'click' && l.cap === true; })[0];
            if (!handler) return false;
            let prevented = false;
            handler.fn({
                target: { tagName: 'A', getAttribute: function (k) { return k === 'href' ? href : ''; }, parentNode: document },
                preventDefault: function () { prevented = true; },
                stopPropagation: function () {},
            });
            return prevented;
        },
    };
}

test('web: a normal visit leaves iOS mode off', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/' }).run();
    assert.strictEqual(env.window.bqIsIosApp(), false);
    assert.strictEqual(env.document.documentElement.classList.contains('bq-ios'), false);
});

test('web: ?client=ios-app alone does not turn iOS mode on', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app' }).run();
    assert.strictEqual(env.window.bqIsIosApp(), false);
});

test('web: look-alike client values do not turn iOS mode on', function () {
    ['?client=ios', '?client=IOS-APP', '?src=ios-app', '?client=ios-app-x'].forEach(function (q) {
        const env = makeEnv({ url: 'https://bitcoineducation.quest/' + q }).run();
        assert.strictEqual(env.window.bqIsIosApp(), false, q);
    });
});

test('iOS: native UA plus ?client=ios-app turns it on and marks the page', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app', ua: 'Mozilla/5.0 BitcoinQuestIOS' }).run();
    assert.strictEqual(env.window.bqIsIosApp(), true);
    assert.strictEqual(env.document.documentElement.classList.contains('bq-ios'), true);
    assert.strictEqual(env.session.bq_ios, '1');
});

test('iOS: Capacitor native platform turns it on', function () {
    const env = makeEnv({
        url: 'https://bitcoineducation.quest/?client=ios-app',
        capacitor: { isNativePlatform: function () { return true; }, getPlatform: function () { return 'ios'; }, Plugins: {} },
    }).run();
    assert.strictEqual(env.window.bqIsIosApp(), true);
});

test('iOS: CSS hides Premium, checkout, Donate, Kids and Classroom', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app', ua: 'BitcoinQuestIOS' }).run();
    const css = env.log.appended.map(function (el) { return el.textContent || ''; }).join('\n');
    ['[data-premium-entry]', '[data-kids-entry]', '.donate-circle', '#donateModal', '#citadelTopBanner', 'a[href^="/premium"]', 'a[href^="/kids"]', '#appleSignInBtn'].forEach(function (sel) {
        assert.ok(css.indexOf(sel) !== -1, sel);
    });
});

test('iOS: Premium and Donate openers are replaced', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app', ua: 'BitcoinQuestIOS' }).run();
    env.window.bqOpenPremium = function () { return 'opened'; };
    env.window.showDonateModal = function () { return 'donated'; };
    assert.strictEqual(env.window.bqOpenPremium('buy'), false);
    assert.strictEqual(env.window.showDonateModal(), false);
});

test('iOS: checkout callables and fetches reject before any request', async function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app', ua: 'BitcoinQuestIOS' }).run();
    await assert.rejects(function () { return env.window.firebase.functions().httpsCallable('createPremiumCheckout')(); });
    const kept = await env.window.firebase.functions().httpsCallable('deleteAccount')();
    assert.strictEqual(kept.data.name, 'deleteAccount');
    await assert.rejects(function () { return env.window.fetch('https://checkout.stripe.com/c/pay/x'); });
    const ok = await env.window.fetch('https://bitcoineducation.quest/privacy.html');
    assert.strictEqual(ok.ok, true);
});

test('iOS: deep links to Premium or Kids pages go home with a notice', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/premium?client=ios-app', ua: 'BitcoinQuestIOS', readyState: 'complete' }).run();
    assert.deepStrictEqual(env.log.replace, ['/']);
});

test('iOS: clicks on hidden Premium, Donate, or Kids links are cancelled', function () {
    const env = makeEnv({ url: 'https://bitcoineducation.quest/?client=ios-app', ua: 'BitcoinQuestIOS' }).run();
    ['/premium', 'https://checkout.stripe.com/c/pay/x', '/kids', '#classroom'].forEach(function (href) {
        assert.strictEqual(env.click(href), true, href);
    });
    ['/forum', '/terms.html'].forEach(function (href) {
        assert.strictEqual(env.click(href), false, href);
    });
});

test('index.html and 404.html load ios-mode.js early, after twa-mode.js', function () {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.strictEqual(html, fs.readFileSync(path.join(root, '404.html'), 'utf8'));
    const tag = '<script src="/ios-mode.js?v=20261231_v2940"></script>';
    assert.strictEqual(html.split(tag).length - 1, 1);
    const at = html.indexOf(tag);
    assert.ok(at > html.indexOf('twa-mode.js'));
    assert.ok(at < html.indexOf('firebase-app-compat.js'));
    assert.ok(html.includes('id="appleSignInBtn"'));
});

Promise.all(queue).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
