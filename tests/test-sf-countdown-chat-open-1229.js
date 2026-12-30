'use strict';
// SF countdown keeps ticking on the hub bar while Global chat is open.
// Phil, Dec 29 2026: "opening the chat pauses the live display of the SF timer".
// Runs satoshi-favor.js in a vm with a tiny fake DOM and fake timers (no jsdom).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(process.env.SF_SRC || path.join(root, 'satoshi-favor.js'), 'utf8');
const chatSrc = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}

// opts.strip = false drops the today-card strip so the fallback home banner is used.
function makeEnv(opts) {
    opts = opts || {};
    let now = Date.UTC(2026, 11, 29, 21, 0, 0);
    let nextId = 1;
    const timers = new Map();
    const els = {};
    function makeEl(id) {
        let html = '';
        const e = {
            id, textContent: '', hidden: false, dataset: {},
            style: {}, children: [],
            classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
            setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
            get innerHTML() { return html; },
            set innerHTML(v) {
                html = String(v);
                // Nodes written through innerHTML become findable by id, like a real DOM.
                const re = /id="([\w-]+)"/g; let m;
                while ((m = re.exec(html))) { if (!els[m[1]]) els[m[1]] = makeEl(m[1]); }
                const c = /id="(\w+Countdown)"[^>]*>([^<]*)</.exec(html);
                if (c && els[c[1]]) els[c[1]].textContent = c[2];
            },
            appendChild(c) { this.children.push(c); return c; },
            prepend(c) { this.children.unshift(c); if (c && c.id && c.id !== '_anon') els[c.id] = c; return c; },
            insertBefore(c) { this.children.unshift(c); return c; },
            remove() { delete els[id]; },
            addEventListener() {}, removeEventListener() {},
            querySelector() { return null; }, querySelectorAll() { return []; },
            closest() { return null; },
            getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; },
        };
        return e;
    }
    function get(id) { if (!els[id]) els[id] = makeEl(id); return els[id]; }
    if (opts.strip !== false) { get('todayFavorStrip'); get('todayFavorCountdown'); }
    const homeInner = makeEl('_homeInner');

    const document = {
        readyState: 'complete',
        hidden: false,
        visibilityState: 'visible',
        body: makeEl('body'),
        documentElement: makeEl('html'),
        getElementById(id) { return els[id] || null; },
        querySelector(sel) {
            if (sel === '#home .home-inner') return homeInner;
            const m = /^#([\w-]+)$/.exec(sel || '');
            return m ? (els[m[1]] || null) : null;
        },
        querySelectorAll() { return []; },
        createElement() { return makeEl('_anon' + (nextId++)); },
        addEventListener() {}, removeEventListener() {},
    };
    const endMs = now + (60 * 60 + 47) * 1000; // 1:00:47, like Phil's screenshot
    const store = { btc_favor_state_cache: JSON.stringify({ points: 21, favorActive: true, favorEndBaseMs: endMs }) };
    const snapState = { points: 21, favorActive: true, favorEndBaseMs: endMs, currentCycleId: 'c1' };
    let snapCb = null;
    const docRef = {
        onSnapshot(cb) { snapCb = cb; cb({ exists: true, data: () => Object.assign({}, snapState) }); return function () {}; },
        get() { return Promise.resolve({ exists: false, data: () => ({}) }); },
    };
    const query = { orderBy() { return query; }, limit() { return query; }, where() { return query; },
        get() { return Promise.resolve({ empty: true, docs: [], forEach() {} }); },
        onSnapshot() { return function () {}; } };
    const db = { collection() { return { doc() { return docRef; }, orderBy() { return query; }, where() { return query; }, limit() { return query; }, get: query.get }; } };

    const win = {
        innerWidth: 1440, innerHeight: 900,
        addEventListener() {}, removeEventListener() {},
        getComputedStyle() { return { display: 'block', overflowX: 'visible', overflowY: 'visible' }; },
        _paintTodayFavor() {},
    };
    let intervalsStarted = 0;
    const ctx = {
        window: win, document, db,
        localStorage: {
            getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem(k, v) { store[k] = String(v); },
            removeItem(k) { delete store[k]; },
        },
        console: { log() {}, warn() {}, error() {}, info() {} },
        setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, at: now + (ms || 0), every: 0 }); return id; },
        setInterval(fn, ms) { const id = nextId++; if (ms === 1000) intervalsStarted++; timers.set(id, { fn, at: now + (ms || 0), every: ms || 1 }); return id; },
        clearTimeout(id) { timers.delete(id); },
        clearInterval(id) { timers.delete(id); },
        requestAnimationFrame(fn) { return ctx.setTimeout(fn, 16); },
        cancelAnimationFrame(id) { timers.delete(id); },
        Date: class extends Date { static now() { return now; } },
        Promise, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, isNaN, parseInt, parseFloat,
        navigator: { userAgent: 'node' },
        location: { pathname: '/', hash: '', href: 'https://example.test/' },
    };
    win.document = document;
    win.localStorage = ctx.localStorage;
    vm.createContext(ctx);
    vm.runInContext(src, ctx, { filename: 'satoshi-favor.js' });

    function advance(ms) {
        const end = now + ms;
        for (;;) {
            let pick = null, pickId = null;
            for (const [id, t] of timers) {
                if (t.at <= end && (!pick || t.at < pick.at)) { pick = t; pickId = id; }
            }
            if (!pick) break;
            now = pick.at;
            if (pick.every) pick.at = now + pick.every; else timers.delete(pickId);
            try { pick.fn(); } catch (e) { /* unrelated module errors */ }
        }
        now = end;
    }
    function fmt(ms) {
        const r = Math.max(0, ms);
        return Math.floor(r / 3600000) + ':' + String(Math.floor((r % 3600000) / 60000)).padStart(2, '0') + ':' + String(Math.floor((r % 60000) / 1000)).padStart(2, '0');
    }
    return {
        els, advance,
        text: (id) => (els[id] ? els[id].textContent : null),
        expect: () => fmt(endMs - now),
        liveIntervals: () => Array.from(timers.values()).filter((t) => t.every === 1000).length,
        intervalsStarted: () => intervalsStarted,
        // A later satoshiFavor/current snapshot: updateAllUIs = renderHomeBanner then renderChatBanner.
        snapshot() { snapCb({ exists: true, data: () => Object.assign({}, snapState) }); },
        // createChatOverlay() puts #satoshiFavorChatBanner in the chat header; opening
        // chat (toggleChatOverlay) then calls window._renderFavorChatBanner().
        openChat() { get('satoshiFavorChatBanner'); win._renderFavorChatBanner(); },
    };
}

test('opening chat re-renders the chat Favor banner (global-chat.js toggleChatOverlay)', () => {
    assert.ok(chatSrc.includes('window._renderFavorChatBanner()'));
});

test('hub bar countdown ticks before chat is opened', () => {
    const e = makeEnv();
    e.advance(3000);
    assert.strictEqual(e.text('todayFavorCountdown'), e.expect());
});

test('hub bar countdown keeps ticking while chat is open', () => {
    const e = makeEnv();
    e.advance(5000);
    e.openChat();
    assert.ok(e.els.chatCountdown, 'chat banner has #chatCountdown');
    const before = e.text('todayFavorCountdown');
    e.advance(10000);
    assert.notStrictEqual(e.text('todayFavorCountdown'), before, 'hub countdown froze at ' + before + ' while chat was open');
    assert.strictEqual(e.text('todayFavorCountdown'), e.expect(), 'hub shows ' + e.text('todayFavorCountdown') + ', expected ' + e.expect());
    assert.strictEqual(e.text('chatCountdown'), e.expect(), 'chat banner shows ' + e.text('chatCountdown') + ', expected ' + e.expect());
});

test('hub bar shows the right time and keeps ticking after chat closes, and on a second open', () => {
    const e = makeEnv();
    e.advance(5000);
    e.openChat();
    e.advance(20000);
    // Closing chat does not re-render the Favor banners.
    e.advance(15000);
    assert.strictEqual(e.text('todayFavorCountdown'), e.expect(), 'after close hub shows ' + e.text('todayFavorCountdown') + ', expected ' + e.expect());
    e.openChat();
    e.advance(5000);
    assert.strictEqual(e.text('todayFavorCountdown'), e.expect(), 'second open hub shows ' + e.text('todayFavorCountdown') + ', expected ' + e.expect());
    assert.strictEqual(e.text('chatCountdown'), e.expect(), 'second open chat shows ' + e.text('chatCountdown') + ', expected ' + e.expect());
});

test('a favor state update after chat was opened leaves the hub bar ticking', () => {
    const e = makeEnv();
    e.advance(2000);
    e.openChat();
    e.advance(3000);
    e.snapshot();
    e.advance(8000);
    assert.strictEqual(e.text('todayFavorCountdown'), e.expect(), 'hub shows ' + e.text('todayFavorCountdown') + ', expected ' + e.expect());
    assert.strictEqual(e.text('chatCountdown'), e.expect(), 'chat shows ' + e.text('chatCountdown') + ', expected ' + e.expect());
});

test('fallback home banner countdown (#homeCountdown) keeps ticking with chat open', () => {
    const e = makeEnv({ strip: false });
    e.advance(2000);
    assert.ok(e.els.homeCountdown, 'fallback banner rendered #homeCountdown');
    assert.strictEqual(e.text('homeCountdown'), e.expect());
    e.openChat();
    e.advance(7000);
    assert.strictEqual(e.text('homeCountdown'), e.expect(), 'home banner shows ' + e.text('homeCountdown') + ', expected ' + e.expect());
    assert.strictEqual(e.text('chatCountdown'), e.expect());
});

test('still only one 1-second countdown interval after chat opens', () => {
    const e = makeEnv();
    e.advance(2000);
    const before = e.liveIntervals();
    e.openChat();
    e.advance(2000);
    assert.strictEqual(e.liveIntervals(), before, 'live 1s intervals before ' + before + ', after ' + e.liveIntervals());
    assert.strictEqual(before, 1);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
