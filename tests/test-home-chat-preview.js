#!/usr/bin/env node
// Wide-Home chat preview after #475: the rail no longer depends on
// startUnreadTracker (a no-op while chat is closed). It asks global-chat.js
// for one bounded read of the last 10 messages, also for players who never
// opened chat, and only while the preview is on screen.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    try { const r = fn(); if (r && r.then) { pending.push(r.then(() => { console.log('✅ ' + name); passed++; }, (e) => { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; })); return; } console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
const rails = read('desktop-rails.js');
const chat = read('global-chat.js');

function slice(src, from, to) {
    const a = src.indexOf(from); assert.ok(a >= 0, 'missing ' + from);
    const b = src.indexOf(to, a); assert.ok(b > a, 'missing ' + to);
    return src.slice(a, b);
}

test('rail asks for the bounded preview read, not the chat-only tracker', () => {
    const feed = slice(rails, 'function startChatFeed()', 'function overflows');
    assert.ok(feed.includes('window.refreshHomeChatPreview'));
    assert.ok(!feed.includes('window.startUnreadTracker'));
    assert.ok(!/hasUsedChat'\)\) return;/.test(feed), 'never-opened-chat players are not skipped');
    assert.ok(!/onSnapshot|\.collection\(/.test(rails), 'rails still open no Firestore access of their own');
});

test('preview read is one get of the last 10, no listener, no badge change, no hasUsedChat gate', () => {
    assert.ok(chat.includes('window.refreshHomeChatPreview = refreshHomeChatPreview;'));
    const fn = slice(chat, 'function refreshHomeChatPreview()', 'window.refreshHomeChatPreview');
    assert.ok(/orderBy\('ts', 'desc'\)\.limit\(10\)\.get\(\)/.test(fn));
    assert.ok(!fn.includes('onSnapshot'));
    assert.ok(!fn.includes('hasUsedChat'));
    assert.ok(!fn.includes('_unreadChatCount') && !fn.includes('updateChatUnreadBadge'));
    assert.ok(fn.includes("new CustomEvent('bq:chat-preview')"));
    // #475 savings stay: closed chat still has no live listener.
    const tracker = slice(chat, 'function startUnreadTracker()', 'window.startUnreadTracker');
    assert.ok(tracker.includes('if (!_chatSurfaceOpen()) { stopUnreadTracker(); return; }'));
});

function makeChatCtx(docs, opts) {
    opts = opts || {};
    const calls = { gets: 0, limits: [], listeners: 0, events: [] };
    const snap = { forEach(cb) { docs.forEach((d) => cb({ id: d.id, data: () => d.data })); } };
    const q = {
        orderBy() { return q; },
        limit(n) { calls.limits.push(n); return q; },
        get() { calls.gets++; return Promise.resolve(snap); },
        onSnapshot() { calls.listeners++; return () => {}; }
    };
    const ctx = {
        db: { collection(n) { calls.collection = n; return q; } },
        document: { visibilityState: opts.hidden ? 'hidden' : 'visible', dispatchEvent(e) { calls.events.push(e.type); } },
        CustomEvent: function (t) { this.type = t; },
        window: {},
        CHAT_COLLECTION: 'global_chat',
        gcIdOk: (id) => /^[A-Za-z0-9_-]+$/.test(id),
        bqSkipAnnouncement: (d) => d.announce === true,
        Date, Promise
    };
    vm.createContext(ctx);
    vm.runInContext(slice(chat, 'var _homePreviewAt = 0;', 'window.refreshHomeChatPreview = refreshHomeChatPreview;') +
        '\nwindow.refreshHomeChatPreview = refreshHomeChatPreview;', ctx);
    return { ctx, calls };
}

const docs = [
    { id: 'm6', data: { text: 'six', name: 'F', ts: 6 } },
    { id: 'm5', data: { text: 'five', name: 'E', ts: 5 } },
    { id: 'bad', data: { text: 'gone', deleted: true } },
    { id: 'ann', data: { text: 'ad', announce: true } },
    { id: 'm4', data: { text: 'four', name: 'D' } },
    { id: 'm3', data: { text: 'three', name: 'C' } },
    { id: 'm2', data: { text: 'two', name: 'B' } },
    { id: 'm1', data: { text: 'one', name: 'A' } }
];

test('preview read fills window._bqChatPreview oldest-first and fires bq:chat-preview', async () => {
    const { ctx, calls } = makeChatCtx(docs);
    assert.strictEqual(ctx.window.refreshHomeChatPreview(), true);
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.gets, 1);
    assert.deepStrictEqual(calls.limits, [10]);
    assert.strictEqual(calls.listeners, 0);
    assert.strictEqual(calls.collection, 'global_chat');
    const got = JSON.parse(JSON.stringify(ctx.window._bqChatPreview));
    assert.deepStrictEqual(got.map((m) => m.text), ['two', 'three', 'four', 'five', 'six']);
    assert.deepStrictEqual(calls.events, ['bq:chat-preview']);
    // Second call inside a minute does not read again.
    ctx.window.refreshHomeChatPreview();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.gets, 1, 'repeat call within 60 s is skipped');
});

test('preview read does nothing while the tab is hidden, and reports when Firestore is not ready', async () => {
    const h = makeChatCtx(docs, { hidden: true });
    h.ctx.window.refreshHomeChatPreview();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(h.calls.gets, 0);
    const n = makeChatCtx(docs);
    n.ctx.db = undefined;
    assert.strictEqual(n.ctx.window.refreshHomeChatPreview(), false);
    assert.strictEqual(n.calls.gets, 0);
});

// ---- headless rails run ----
function runRails(o) {
    o = o || {};
    const moCbs = [];
    const notifyClass = () => { moCbs.forEach((cb) => cb([])); };
    const els = {};
    const mk = (id) => {
        const el = { id, children: [], style: { setProperty() {} }, attrs: {},
            classList: { s: new Set(), add(c) { this.s.add(c); notifyClass(); }, remove(c) { this.s.delete(c); notifyClass(); }, contains(c) { return this.s.has(c); }, toggle(c, on) { if (on === undefined) on = !this.s.has(c); if (on) this.s.add(c); else this.s.delete(c); notifyClass(); return !!on; } },
            setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
            addEventListener() {}, appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
            insertBefore(c) { c.parentNode = this; this.children.push(c); return c; },
            querySelector(sel) { return sel === '.home-inner' ? els.inner : sel === '#bqRailAd' ? els.bqRailAd : null; },
            set innerHTML(v) { this._h = v; const re = /id="([^"]+)"/g; let m; while ((m = re.exec(String(v)))) { if (!els[m[1]]) els[m[1]] = mk(m[1]); } }, get innerHTML() { return this._h || ''; },
            set textContent(v) { this._t = v; }, get textContent() { return this._t || ''; } };
        els[id] = el; return el;
    };
    mk('home'); mk('inner'); mk('main').clientWidth = o.mainW || 1600;
    const docEl = mk('html'); if (!o.signedOut) docEl.classList.add('home-signed-in');
    const intervals = [];
    const listeners = {};
    const winL = {};
    const mqL = [];
    const win = { innerWidth: o.width || 1800, matchMedia(q) { return { media: q, addEventListener(t, f) { mqL.push(f); }, addListener(f) { mqL.push(f); } }; }, addEventListener(t, f) { (winL[t] = winL[t] || []).push(f); }, _btcData: {} };
    const roList = [];
    global.ResizeObserver = win.ResizeObserver = function (cb) { this.cb = cb; this.targets = []; this.observe = (el) => { this.targets.push(el); }; this.disconnect = () => {}; roList.push(this); };
    const calls = { preview: 0, tracker: 0 };
    win.refreshHomeChatPreview = function () { calls.preview++; return true; };
    win.startUnreadTracker = function () { calls.tracker++; };
    global.window = win; global.document = {
        readyState: 'complete', documentElement: docEl, body: mk('body'), head: mk('head'), hidden: false,
        getElementById: (id) => els[id] || null, createElement: () => mk('new-' + Math.random()),
        addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
        removeEventListener(t, f) { listeners[t] = (listeners[t] || []).filter((x) => x !== f); } };
    const store = o.usedChat ? { hasUsedChat: '1' } : {};
    global.localStorage = { getItem: (k) => store[k] || null };
    global.requestAnimationFrame = (f) => f();
    const realNow = Date.now; let clock = realNow();
    Date.now = () => clock;
    global.setInterval = (f, ms) => { intervals.push({ f, ms }); return intervals.length; };
    const timeouts = []; let timeoutSeq = 1;
    global.clearInterval = () => {};
    global.setTimeout = (f, ms) => { const id = ++timeoutSeq; timeouts.push({ id, f, ms: ms || 0, at: clock + (ms || 0) }); return id; };
    global.clearTimeout = (id) => { const i = timeouts.findIndex((t) => t.id === id); if (i >= 0) timeouts.splice(i, 1); };
    const MO = function (cb) { this.cb = cb; this.observe = () => { moCbs.push(cb); }; this.disconnect = () => {}; }; win.MutationObserver = MO; global.MutationObserver = MO;
    const authCbs = [];
    const authObj = { currentUser: o.authUser || null, onAuthStateChanged(cb) { authCbs.push(cb); cb(this.currentUser); return () => {}; } };
    if (o.withAuth) win.auth = authObj;
    new Function('window', 'document', rails)(win, global.document);
    return { win, els, calls, docEl, intervals, listeners, authCbs,
        authChange(user) { authObj.currentUser = user; authCbs.forEach((cb) => cb(user)); }, tick(ms) { clock += ms; intervals.forEach((i) => i.f()); },
        timeouts, winL,
        // popup-stack.js rewrites the body/html class about every 40 ms, even when nothing changes.
        churn() { const b = global.document.body.classList; b.toggle('btc-sheet-open', b.contains('btc-sheet-open')); },
        roList, mqL,
        // Width changes with no window resize event: only size observers / media queries hear it.
        resizeNoEvent(width, mainW) {
            win.innerWidth = width; els.main.clientWidth = mainW;
            roList.forEach((ro) => { if (ro.targets.some((t) => t === els.main || t.id === 'sidebar')) ro.cb([], ro); });
            mqL.forEach((f) => f({ matches: width >= 1280 }));
        },
        resize(width, mainW) { win.innerWidth = width; els.main.clientWidth = mainW; (winL.resize || []).forEach((f) => f()); },
        // Advance in 10 ms steps; every 40 ms the body class is rewritten. Runs due timeouts and 30 s rail timers.
        advanceChurn(ms) {
            const end = clock + ms; let since = 0;
            while (clock < end) {
                clock = Math.min(end, clock + 10); since += 10;
                if (since >= 40) { since = 0; this.churn(); }
                for (let guard = 0; guard < 100; guard++) {
                    const i = timeouts.findIndex((t) => t.at <= clock);
                    if (i < 0) break;
                    timeouts.splice(i, 1)[0].f();
                }
                if ((clock - realNow()) % 30000 === 0) intervals.forEach((iv) => iv.f());
            }
        },
        // Advance the fake clock in 1 s steps, running due setTimeout callbacks and the 30 s rail timers.
        advance(ms) {
            const end = clock + ms;
            while (clock < end) {
                clock = Math.min(end, clock + 1000);
                for (let guard = 0; guard < 100; guard++) {
                    const i = timeouts.findIndex((t) => t.at <= clock);
                    if (i < 0) break;
                    timeouts.splice(i, 1)[0].f();
                }
                if ((clock - realNow()) % 30000 === 0) intervals.forEach((iv) => iv.f());
            }
        },
        restore() { Date.now = realNow; } };
}

test('signed-in wide Home who never opened chat gets one preview read, no tracker', () => {
    const r = runRails({});
    try {
        assert.ok(r.win._bqRails.isActive());
        assert.strictEqual(r.calls.preview, 1, 'preview read requested');
        assert.strictEqual(r.calls.tracker, 0, 'old tracker not called');
        // Re-evaluating does not read again.
        r.win._bqRails.evaluate();
        assert.strictEqual(r.calls.preview, 1);
        // Every 3 min while visible, one more refresh for never-opened-chat players.
        for (let i = 0; i < 5; i++) r.tick(30000);
        assert.strictEqual(r.calls.preview, 1, 'no refresh before 3 min');
        r.tick(30000);
        assert.strictEqual(r.calls.preview, 2, 'refresh at 3 min');
    } finally { r.restore(); }
});

test('players who used chat get the first read, then rely on the existing 3-min closed-chat read', () => {
    const r = runRails({ usedChat: true });
    try {
        assert.strictEqual(r.calls.preview, 1);
        for (let i = 0; i < 12; i++) r.tick(30000);
        assert.strictEqual(r.calls.preview, 1, 'no extra rail reads for hasUsedChat players');
    } finally { r.restore(); }
});

test('no preview read when signed out, compact (preview hidden), or rails off', () => {
    const a = runRails({ signedOut: true });
    try { assert.strictEqual(a.calls.preview, 0, 'signed out'); } finally { a.restore(); }
    const b = runRails({ width: 1280, mainW: 960 });
    try { assert.ok(b.win._bqRails.layout().compact); assert.strictEqual(b.calls.preview, 0, 'compact hides the preview'); } finally { b.restore(); }
    const c = runRails({ width: 1100 });
    try { assert.ok(!c.win._bqRails.isActive()); assert.strictEqual(c.calls.preview, 0, 'rails off'); } finally { c.restore(); }
});

test('leaving compact width shows the preview and triggers the read', () => {
    const r = runRails({ width: 1280, mainW: 960 });
    try {
        assert.strictEqual(r.calls.preview, 0);
        r.win.innerWidth = 1800; r.els.main.clientWidth = 1600;
        r.win._bqRails.evaluate();
        assert.ok(!r.win._bqRails.layout().compact);
        assert.strictEqual(r.calls.preview, 1);
    } finally { r.restore(); }
});

// Phil (Dec 16): show recent messages to everyone, including players who never opened chat.
function firePreview(r) { (r.listeners['bq:chat-preview'] || []).forEach((f) => f({ type: 'bq:chat-preview' })); }

test('never-opened-chat player sees recent messages, not "Say hi"', () => {
    const r = runRails({});
    try {
        const before = r.els.bqRailChat.innerHTML;
        assert.ok(!/Say hi/.test(before), 'no "Say hi" while the read is pending: ' + before);
        assert.ok(/Waiting for messages/.test(before));
        assert.strictEqual(r.calls.preview, 1, 'one bounded read, no listener');
        r.win._bqChatPreview = [{ name: 'Ada', text: 'hello everyone' }, { name: 'Bob', text: 'gm' }];
        firePreview(r);
        const after = r.els.bqRailChat.innerHTML;
        assert.ok(/bq-rail-chat-preview/.test(after) && /hello everyone/.test(after) && /gm/.test(after), after);
        assert.ok(!/Say hi/.test(after));
    } finally { r.restore(); }
});

test('"Say hi" stays only as the empty state once a read found no messages', () => {
    for (const usedChat of [false, true]) {
        const r = runRails({ usedChat });
        try {
            r.win._bqChatPreview = [];
            firePreview(r);
            assert.ok(/Say hi to the community/.test(r.els.bqRailChat.innerHTML), 'usedChat=' + usedChat);
        } finally { r.restore(); }
    }
});

test('paintChat no longer picks the placeholder from hasUsedChat', () => {
    const paint = slice(rails, 'function paintChat()', 'function chatPreviewVisible');
    assert.ok(!paint.includes('hasUsedChat'));
});


// QA (Dec 17, LOW on #483): fresh sign-in on the same page left the rail Chat card
// on "Sign in to say hi to the community." Local stubs only, no accounts.
const REAL_USER = { uid: 'stub-user', isAnonymous: false };

test('auth change to signed in re-renders the Chat card even before the signed-in class lands', () => {
    const r = runRails({ signedOut: true, withAuth: true });
    try {
        assert.strictEqual(r.authCbs.length, 1, 'one auth listener');
        assert.ok(/Sign in to say hi/.test(r.els.bqRailChat.innerHTML));
        assert.strictEqual(r.calls.preview, 0);
        r.authChange(REAL_USER); // class not added yet
        const html = r.els.bqRailChat.innerHTML;
        assert.ok(/Waiting for messages/.test(html), html);
        assert.ok(!/Sign in to say hi/.test(html), html);
        assert.ok(r.calls.preview >= 1, 'preview read requested on sign-in');
        r.win._bqChatPreview = [{ name: 'Ada', text: 'hello everyone' }];
        firePreview(r);
        assert.ok(/hello everyone/.test(r.els.bqRailChat.innerHTML));
    } finally { r.restore(); }
});

test('sign-out puts the guest text back, drops the old preview, and the next sign-in reads again', () => {
    const r = runRails({ signedOut: true, withAuth: true });
    try {
        r.docEl.classList.add('home-signed-in');
        r.authChange(REAL_USER);
        r.win._bqChatPreview = [{ name: 'Ada', text: 'old session message' }];
        firePreview(r);
        assert.ok(/old session message/.test(r.els.bqRailChat.innerHTML));
        r.docEl.classList.remove('home-signed-in');
        r.authChange(null);
        assert.ok(/Sign in to say hi/.test(r.els.bqRailChat.innerHTML), r.els.bqRailChat.innerHTML);
        assert.ok(!r.win._bqChatPreview, 'previous preview dropped on sign-out');
        const before = r.calls.preview;
        r.docEl.classList.add('home-signed-in');
        r.authChange(REAL_USER);
        assert.ok(/Waiting for messages/.test(r.els.bqRailChat.innerHTML), r.els.bqRailChat.innerHTML);
        assert.ok(r.calls.preview > before, 'fresh read after signing back in');
    } finally { r.restore(); }
});

test('repeated sign-ins and rail re-evaluations do not add auth or preview listeners', () => {
    const r = runRails({ signedOut: true, withAuth: true });
    try {
        for (let i = 0; i < 3; i++) {
            r.authChange(REAL_USER);
            r.win._bqRails.evaluate();
            r.authChange(null);
            r.win._bqRails.evaluate();
        }
        assert.strictEqual(r.authCbs.length, 1, 'still one auth listener');
        assert.strictEqual((r.listeners['bq:chat-preview'] || []).length, 1, 'one preview listener');
        assert.strictEqual((r.listeners['visibilitychange'] || []).length, 1, 'one visibility listener');
    } finally { r.restore(); }
});

test('anonymous sessions, the authenticator hold and an account switch stay on the guest text', () => {
    for (const setup of [
        (r) => r.authChange({ uid: 'anon', isAnonymous: true }),
        (r) => { r.win._btcTotpHold = true; r.authChange(REAL_USER); },
        (r) => { r.win._btcHoldGuestUntilProfile = true; r.authChange(REAL_USER); }
    ]) {
        const r = runRails({ signedOut: true, withAuth: true });
        try {
            setup(r);
            assert.ok(/Sign in to say hi/.test(r.els.bqRailChat.innerHTML), r.els.bqRailChat.innerHTML);
            assert.strictEqual(r.calls.preview, 0, 'no preview read');
        } finally { r.restore(); }
    }
});

// L1 (#500 pre-staging, Dec 17): signing out clears the preview, so signing back in
// inside global-chat.js's 60 s gap must not leave the card on "Waiting for messages…".
// The stub mirrors this tree's refreshHomeChatPreview: a skipped read (60 s gap)
// returns whatever global-chat.js returns there (false after the L1 fix, undefined before).
const skipResult = /HOME_PREVIEW_MIN_GAP\) return false;/.test(chat) ? false : undefined;
function throttledPreview(r, reads) {
    let lastAt = -Infinity;
    r.win.refreshHomeChatPreview = function () {
        const now = Date.now();
        if (now - lastAt < 60000) return skipResult;
        lastAt = now;
        reads.push(now);
        return true;
    };
}

for (const usedChat of [false, true]) {
    test('sign-out and sign-in inside the 60 s gap recovers once the gap ends (hasUsedChat=' + usedChat + ')', () => {
        const r = runRails({ signedOut: true, withAuth: true, usedChat });
        try {
            const reads = [];
            throttledPreview(r, reads);
            const deliver = (text) => { r.win._bqChatPreview = [{ name: 'Ada', text }]; firePreview(r); };
            r.docEl.classList.add('home-signed-in');
            r.authChange(REAL_USER);
            assert.strictEqual(reads.length, 1, 'first sign-in reads');
            deliver('first session message');
            assert.ok(/first session message/.test(r.els.bqRailChat.innerHTML));
            r.advance(20000);
            r.docEl.classList.remove('home-signed-in');
            r.authChange(null);
            assert.ok(/Sign in to say hi/.test(r.els.bqRailChat.innerHTML));
            r.advance(10000); // 30 s after the first read
            r.docEl.classList.add('home-signed-in');
            r.authChange(REAL_USER);
            assert.ok(/Waiting for messages/.test(r.els.bqRailChat.innerHTML), r.els.bqRailChat.innerHTML);
            assert.strictEqual(reads.length, 1, 'read inside the 60 s gap is skipped');
            r.advance(29000); // 59 s after the first read
            assert.strictEqual(reads.length, 1, 'still skipped before 60 s');
            assert.ok(/Waiting for messages/.test(r.els.bqRailChat.innerHTML));
            r.advance(6000); // past the gap: the 3 s retry gets the read through
            assert.strictEqual(reads.length, 2, 'retry reads once the gap ends');
            deliver('fresh message');
            assert.ok(/fresh message/.test(r.els.bqRailChat.innerHTML), r.els.bqRailChat.innerHTML);
            assert.ok(!/Waiting for messages/.test(r.els.bqRailChat.innerHTML));
            r.advance(120000);
            assert.strictEqual(reads.length, 2, 'no extra reads from leftover retries');
        } finally { r.restore(); }
    });
}

test('a skipped read does not pile up retries, and sign-out stops the retrying', () => {
    const r = runRails({ signedOut: true, withAuth: true, usedChat: true });
    try {
        let calls = 0;
        r.win.refreshHomeChatPreview = function () { calls++; return false; }; // always skipped
        r.docEl.classList.add('home-signed-in');
        r.authChange(REAL_USER);
        const first = calls;
        assert.ok(first >= 1);
        r.advance(30000);
        const after30 = calls - first;
        assert.ok(after30 <= 11 && after30 >= 8, 'about one retry per 3 s, got ' + after30);
        // Repeated auth events and re-evaluations do not add parallel retry chains.
        r.authChange(REAL_USER);
        r.win._bqRails.evaluate();
        const before = calls;
        r.advance(30000);
        const delta = calls - before;
        assert.ok(delta <= 11, 'no duplicate retry chains, got ' + delta);
        r.docEl.classList.remove('home-signed-in');
        r.authChange(null);
        const signedOutAt = calls;
        r.advance(180000);
        assert.strictEqual(calls, signedOutAt, 'no preview calls while signed out');
        assert.ok(/Sign in to say hi/.test(r.els.bqRailChat.innerHTML));
    } finally { r.restore(); }
});

test('refreshHomeChatPreview reports a skipped read (gap, busy, hidden) as false', async () => {
    const { ctx, calls } = makeChatCtx(docs);
    assert.strictEqual(ctx.window.refreshHomeChatPreview(), true);
    assert.strictEqual(ctx.window.refreshHomeChatPreview(), false, 'busy read reports skipped');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctx.window.refreshHomeChatPreview(), false, 'inside the 60 s gap reports skipped');
    assert.strictEqual(calls.gets, 1);
    const h = makeChatCtx(docs, { hidden: true });
    assert.strictEqual(h.ctx.window.refreshHomeChatPreview(), false, 'hidden tab reports skipped');
});

// QA staging NO-GO on #500 (Dec 17): items 6, 7 and 11. The rails re-check layout and
// the signed-in class through schedule(), which used to restart its 120 ms timer on
// every class rewrite. popup-stack.js rewrites the body class about every 40 ms, so
// evaluate() could be held off until the 3-minute refresh.
function cardText(r) { return r.els.bqRailChat.innerHTML; }
function deliverPreview(r, text) { r.win._bqChatPreview = [{ name: 'Ada', text }]; firePreview(r); }
const settle = () => new Promise((res) => setImmediate(res));

test('item 6: after an account switch hold ends, the card leaves the guest text even while the body class keeps changing', async () => {
    const r = runRails({ withAuth: true });
    try {
        r.authChange(REAL_USER);
        deliverPreview(r, 'account A message');
        assert.ok(/account A message/.test(cardText(r)));
        // A -> B: ranking clears A (guest hold, class off), then B signs in while the hold is on.
        r.win._btcHoldGuestUntilProfile = true;
        r.docEl.classList.remove('home-signed-in');
        r.authChange(null);
        r.advanceChurn(500);
        const B = { uid: 'stub-user-b', isAnonymous: false };
        r.authChange(B);
        r.advanceChurn(1000);
        assert.ok(/Sign in to say hi/.test(cardText(r)), 'guest text while the switch is pending: ' + cardText(r));
        assert.ok(!/account A message/.test(cardText(r)), "A's preview is not shown");
        // B's profile loads: hold cleared, signed-in class back on. No auth event for this.
        r.win._btcHoldGuestUntilProfile = false;
        r.docEl.classList.add('home-signed-in');
        const before = r.calls.preview;
        r.advanceChurn(2000);
        assert.ok(!/Sign in to say hi/.test(cardText(r)), 'card left the guest text: ' + cardText(r));
        assert.ok(r.calls.preview > before, 'preview read requested for B');
        deliverPreview(r, 'account B message');
        assert.ok(/account B message/.test(cardText(r)));
    } finally { r.restore(); }
    await settle();
});

test('item 7: after the authenticator code passes, the card leaves the guest text even while the body class keeps changing', async () => {
    const r = runRails({ signedOut: true, withAuth: true });
    try {
        // Sign-in on a 2FA account: hold starts, signed-in class stays off.
        r.win._btcTotpHold = true;
        r.authChange(REAL_USER);
        r.advanceChurn(3000);
        assert.ok(/Sign in to say hi/.test(cardText(r)), 'guest text during the hold: ' + cardText(r));
        assert.strictEqual(r.calls.preview, 0, 'no preview read during the hold');
        // Code passes: hold cleared, signed-in class on. No auth event.
        r.win._btcTotpHold = false;
        r.docEl.classList.add('home-signed-in');
        r.advanceChurn(2000);
        assert.ok(!/Sign in to say hi/.test(cardText(r)), 'card left the guest text: ' + cardText(r));
        assert.ok(r.calls.preview >= 1, 'preview read requested after the code');
        deliverPreview(r, 'after code');
        assert.ok(/after code/.test(cardText(r)));
    } finally { r.restore(); }
    await settle();
});

test('item 11: resizing from phone to desktop while signed in turns the rails on and reads the preview', async () => {
    const r = runRails({ width: 390, mainW: 390, signedOut: true, withAuth: true });
    try {
        assert.ok(!r.win._bqRails.isActive(), 'rails off at 390');
        r.authChange(REAL_USER);
        r.docEl.classList.add('home-signed-in');
        r.advanceChurn(3000);
        assert.ok(!r.win._bqRails.isActive(), 'still off at 390 after sign-in');
        r.resize(1440, 1120);
        r.advanceChurn(3000);
        assert.ok(r.win._bqRails.isActive(), 'rails on after resizing to 1440');
        assert.ok(r.calls.preview >= 1, 'preview read requested');
        deliverPreview(r, 'resized message');
        assert.ok(/resized message/.test(cardText(r)), cardText(r));
    } finally { r.restore(); }
    await settle();
});

test('schedule runs evaluate about 120 ms after the first trigger even with constant class rewrites', async () => {
    const r = runRails({});
    try {
        r.churn();
        const pending120 = r.timeouts.filter((t) => t.ms === 120);
        assert.strictEqual(pending120.length, 1, 'one scheduled evaluate');
        const first = pending120[0].id;
        for (let i = 0; i < 5; i++) r.churn();
        const again = r.timeouts.filter((t) => t.ms === 120);
        assert.strictEqual(again.length, 1);
        assert.strictEqual(again[0].id, first, 'later rewrites do not restart the timer');
    } finally { r.restore(); }
    await settle();
});

test('item 11: phone to desktop while signed in turns the rails on even if no window resize event arrives', async () => {
    const r = runRails({ width: 390, mainW: 390, signedOut: true, withAuth: true });
    try {
        r.authChange(REAL_USER);
        r.docEl.classList.add('home-signed-in');
        r.advanceChurn(3000);
        assert.ok(!r.win._bqRails.isActive(), 'rails off at 390 after sign-in');
        const observed = r.roList.some((ro) => ro.targets.includes(r.els.main));
        assert.ok(observed || r.mqL.length > 0, 'rails watch the #main size or the 1280 px media query');
        r.resizeNoEvent(1440, 1120);
        r.advance(3000); // no class rewrites or other triggers afterwards
        assert.ok(r.win._bqRails.isActive(), 'rails on after widening to 1440 without a resize event');
        assert.ok(r.calls.preview >= 1, 'preview read requested');
        deliverPreview(r, 'resized without event');
        assert.ok(/resized without event/.test(cardText(r)), cardText(r));
    } finally { r.restore(); }
    await settle();
});

test('item 11: phone to desktop while signed out also turns the rails on without a resize event', async () => {
    const r = runRails({ width: 390, mainW: 390, signedOut: true });
    try {
        r.resizeNoEvent(1440, 1120);
        r.advance(3000);
        assert.ok(r.win._bqRails.isActive(), 'rails on');
        assert.strictEqual(r.calls.preview, 0, 'no preview read while signed out');
    } finally { r.restore(); }
    await settle();
});

Promise.all(pending).then(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
