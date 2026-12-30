'use strict';
// SF countdown at zero: no re-entry loop while favorActive is still true.
// Follow-up to PR #590 (hub bar keeps ticking while Global chat is open).
// When the countdown reached zero and the server had not yet flipped
// favorActive to false, #590's tick found the hidden #todayFavorCountdown
// (still in the page), called updateAllUIs(), and renderChatBanner() /
// the fallback home banner restarted the countdown on the raw favorActive
// flag, which re-entered the tick until the stack overflowed and left many
// 1-second intervals running.
// Same vm + fake DOM + fake timers style as test-sf-countdown-chat-open-1229.js,
// with ids dropped by an innerHTML rewrite removed (like a real DOM) and
// firebase.functions().httpsCallable('checkFavorState') stubbed and counted.
// A cap stops a loop fast so a regression fails instead of hanging.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(process.env.SF_SRC || path.join(root, 'satoshi-favor.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}

const CAP_CALLS = 50;      // checkFavorState calls; a loop makes 1,000s
const CAP_INTERVALS = 50;  // live 1s intervals; a loop leaks ~1,500

function idsIn(html) {
    const out = []; const re = /id="([\w-]+)"/g; let m;
    while ((m = re.exec(html))) out.push(m[1]);
    return out;
}

// opts.strip = false drops the today-card strip so the fallback home banner is used.
// opts.overlay = false leaves out #satoshiFavorChatBanner (chat overlay not built).
function makeEnv(opts) {
    opts = opts || {};
    let now = Date.UTC(2026, 11, 29, 21, 0, 0);
    let nextId = 1;
    const timers = new Map();
    const els = {};
    let checkCalls = 0;
    let capped = false;
    const errors = [];
    function makeEl(id) {
        let html = '';
        const e = {
            id, textContent: '', hidden: false, dataset: {},
            style: {}, children: [],
            classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
            setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
            get innerHTML() { return html; },
            set innerHTML(v) {
                const before = idsIn(html);
                html = String(v);
                const after = idsIn(html);
                // Ids written through innerHTML are findable; ids dropped by the
                // rewrite are gone, like a real DOM.
                before.forEach((old) => { if (after.indexOf(old) === -1) delete els[old]; });
                after.forEach((n) => { if (!els[n]) els[n] = makeEl(n); });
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
    // global-chat.js initOverlay() builds the chat overlay (and
    // #satoshiFavorChatBanner) on every page load, even if chat is never opened.
    if (opts.overlay !== false) get('satoshiFavorChatBanner');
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
    const WINDOW_MS = 10000; // window ends 10 s after load
    const endMs = now + WINDOW_MS;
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
        // today-card.js paintFavor(): hides #todayFavorCountdown when not active but leaves it in the page.
        _paintTodayFavor(info) {
            const cd = els.todayFavorCountdown;
            if (!cd) return;
            if (info && info.active) { cd.hidden = false; return; }
            cd.hidden = true;
            cd.textContent = '';
        },
    };
    const firebase = {
        functions() {
            return {
                httpsCallable(name) {
                    return function () {
                        if (name === 'checkFavorState') {
                            checkCalls++;
                            if (checkCalls > CAP_CALLS) { capped = true; throw new Error('loop cap: checkFavorState called more than ' + CAP_CALLS + ' times'); }
                        }
                        return Promise.resolve({ data: {} });
                    };
                },
            };
        },
    };
    function liveCount() { return Array.from(timers.values()).filter((t) => t.every === 1000).length; }
    const ctx = {
        window: win, document, db, firebase,
        localStorage: {
            getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem(k, v) { store[k] = String(v); },
            removeItem(k) { delete store[k]; },
        },
        console: { log() {}, warn() {}, error() { errors.push(Array.from(arguments).map(String).join(' ')); }, info() {} },
        setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, at: now + (ms || 0), every: 0 }); return id; },
        setInterval(fn, ms) {
            const id = nextId++;
            timers.set(id, { fn, at: now + (ms || 0), every: ms || 1 });
            if (liveCount() > CAP_INTERVALS) { capped = true; timers.delete(id); throw new Error('loop cap: more than ' + CAP_INTERVALS + ' live intervals'); }
            return id;
        },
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
    win.firebase = firebase;
    vm.createContext(ctx);
    vm.runInContext(src, ctx, { filename: 'satoshi-favor.js' });

    const escaped = [];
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
            try { pick.fn(); } catch (e) { escaped.push(String(e && e.name ? e.name + ': ' + e.message : e)); }
        }
        now = end;
    }
    return {
        els, advance, WINDOW_MS,
        text: (id) => (els[id] ? els[id].textContent : null),
        liveIntervals: liveCount,
        checkCalls: () => checkCalls,
        capped: () => capped,
        escaped,
        errors,
        // A later satoshiFavor/current snapshot. favorActive stays true unless told otherwise.
        snapshot(patch) { snapCb({ exists: true, data: () => Object.assign({}, snapState, patch || {}) }); },
        openChat() { get('satoshiFavorChatBanner'); win._renderFavorChatBanner(); },
    };
}

function runToZero(opts) {
    const e = makeEnv(opts);
    e.advance(3000);
    if (opts && opts.chatOpen) e.openChat();
    e.advance(2000);
    const before = { calls: e.checkCalls(), live: e.liveIntervals() };
    // Cross zero (window ends at 10 s) and let the next few seconds run,
    // with the ending snapshot held back (favorActive stays true).
    e.advance(e.WINDOW_MS - 5000 + 500);
    const atZero = { calls: e.checkCalls(), live: e.liveIntervals() };
    e.advance(3000);
    const later = { calls: e.checkCalls(), live: e.liveIntervals() };
    return { e, before, atZero, later };
}

function describe(r) {
    return 'checkFavorState calls before zero ' + r.before.calls + ', at zero ' + r.atZero.calls + ', +3 s ' + r.later.calls +
        '; live 1s intervals at zero ' + r.atZero.live + ', +3 s ' + r.later.live +
        (r.e.capped() ? '; loop cap hit' : '') +
        (r.e.escaped.length ? '; escaped: ' + r.e.escaped.join(' | ') : '') +
        (r.e.errors.length ? '; console errors: ' + r.e.errors.slice(0, 2).join(' | ') : '');
}

for (const chatOpen of [false, true]) {
    const label = chatOpen ? 'chat open' : 'chat closed';
    test('no loop at zero while favorActive is still true (' + label + ')', () => {
        const r = runToZero({ chatOpen });
        assert.ok(!r.e.capped(), 'loop at zero: ' + describe(r));
        assert.strictEqual(r.e.escaped.length, 0, 'error escaped to the timer: ' + describe(r));
        assert.ok(!r.e.errors.some((m) => /stack/i.test(m)), 'stack overflow: ' + describe(r));
        assert.ok(r.later.calls <= 2, 'checkFavorState called too often: ' + describe(r));
        assert.ok(r.atZero.calls >= 1, 'expiry should ask the server once: ' + describe(r));
    });
    test('at most one 1-second interval left after zero (' + label + ')', () => {
        const r = runToZero({ chatOpen });
        assert.ok(r.atZero.live <= 1, 'too many intervals right after zero: ' + describe(r));
        assert.ok(r.later.live <= 1, 'too many intervals 3 s after zero: ' + describe(r));
        assert.strictEqual(r.later.live, 0, 'interval still running 3 s after zero: ' + describe(r));
    });
}

test('no loop at zero on the fallback home banner (no today strip), chat closed and open', () => {
    for (const chatOpen of [false, true]) {
        const r = runToZero({ chatOpen, strip: false });
        assert.ok(!r.e.capped(), 'loop (chatOpen=' + chatOpen + '): ' + describe(r));
        assert.strictEqual(r.e.escaped.length, 0, 'error escaped (chatOpen=' + chatOpen + '): ' + describe(r));
        assert.ok(r.later.calls <= 2, 'checkFavorState called too often (chatOpen=' + chatOpen + '): ' + describe(r));
        assert.ok(r.later.live <= 1, 'too many intervals (chatOpen=' + chatOpen + '): ' + describe(r));
    }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
