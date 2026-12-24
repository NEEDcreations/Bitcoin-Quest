#!/usr/bin/env node
// Admin ads timing + desktop right-rail ad clipping (Dec 20, 2026).
// 1) ranking.js re-runs bqAds.sync() when window._isAdminClaim changes.
// 2) Headless Chrome with a stubbed Firebase: an 18+ admin in a holdout
//    bucket is hidden (reason holdout) while the claim is pending, then
//    shows and fills #bqAadsHome once the admin claim settles, with no
//    duplicate slot or iframe on repeat sync.
// 3) Rail CSS leaves room for the ticker offset, and #bqRailAd's bottom is
//    inside the viewport at 1920x1080, 1440x900, 1366x768, 1280x720; mobile
//    390x844 keeps the rails hidden.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
function loadPlaywright() {
    try { return require('playwright'); } catch (e) {}
    try { return require('playwright-core'); } catch (e2) {}
    for (const p of ['/home/box/playwright-node/node_modules/playwright', '/home/box/playwright-node/node_modules/playwright-core', '/home/box/pwtool/node_modules/playwright-core']) {
        try { return require(p); } catch (e3) {}
    }
    return null;
}

// ---------- 1) ranking.js source + behavior ----------
function fnBody(src, name) {
    const i = src.indexOf('function ' + name + '(');
    assert.ok(i >= 0, name + ' not found');
    let depth = 0, j = src.indexOf('{', i);
    for (let k = j; k < src.length; k++) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
    }
    throw new Error('unbalanced ' + name);
}

async function rankingChecks() {
    const src = read('ranking.js');
    await test('ranking.js defines syncAdsAfterAdminClaim, which calls bqAds.sync() only when the claim flag changes', () => {
        const body = fnBody(src, 'syncAdsAfterAdminClaim');
        assert.ok(body.includes('window.bqAds.sync()'));
        const calls = [];
        const ctx = { window: { _isAdminClaim: false, bqAds: { sync() { calls.push(1); } } } };
        vm.createContext(ctx);
        vm.runInContext(body, ctx);
        ctx.window._isAdminClaim = false; ctx.syncAdsAfterAdminClaim(false);
        assert.strictEqual(calls.length, 0, 'no change, no sync');
        ctx.window._isAdminClaim = true; ctx.syncAdsAfterAdminClaim(false);
        assert.strictEqual(calls.length, 1, 'false -> true syncs');
        ctx.syncAdsAfterAdminClaim(true);
        assert.strictEqual(calls.length, 1, 'true -> true no sync');
        ctx.window._isAdminClaim = false; ctx.syncAdsAfterAdminClaim(true);
        assert.strictEqual(calls.length, 2, 'true -> false syncs');
        ctx.window.bqAds.sync = () => { throw new Error('boom'); };
        ctx.window._isAdminClaim = true; ctx.syncAdsAfterAdminClaim(false); // must not throw
        ctx.window.bqAds = undefined; ctx.window._isAdminClaim = false; ctx.syncAdsAfterAdminClaim(true);
    });

    await test('settleAdminClaim applyClaim re-syncs ads right after window._isAdminClaim is set from the token', async () => {
        const settle = fnBody(src, 'settleAdminClaim');
        const helper = fnBody(src, 'syncAdsAfterAdminClaim');
        const apply = settle.slice(settle.indexOf('function applyClaim'), settle.indexOf('// Non-forced'));
        assert.ok(apply.indexOf('window._isAdminClaim = !!(') < apply.indexOf('syncAdsAfterAdminClaim(wasAdmin)'), 'sync after claim set');

        async function run(adminAnswer) {
            const calls = [];
            const user = { uid: 'u1', isAnonymous: false, getIdTokenResult: () => Promise.resolve({ claims: { admin: adminAnswer } }) };
            const ctx = {
                window: { _isAdminClaim: false, bqAds: { sync() { calls.push(ctx.window._isAdminClaim); } } },
                auth: { currentUser: user },
                syncHomeAdminBtn() {}
            };
            vm.createContext(ctx);
            vm.runInContext(helper + '\n' + settle, ctx);
            ctx.settleAdminClaim();
            await new Promise((r) => setTimeout(r, 20));
            return { calls, claim: ctx.window._isAdminClaim };
        }
        const a = await run(true);
        assert.strictEqual(a.claim, true);
        assert.ok(a.calls.length >= 1, 'admin claim settling true triggers bqAds.sync');
        assert.strictEqual(a.calls[0], true, 'sync sees the settled admin claim');
        const n = await run(false);
        assert.strictEqual(n.claim, false);
        assert.strictEqual(n.calls.length, 0, 'non-admin stays false, no extra sync');
    });

    await test('auth change that drops a true admin claim also re-syncs ads', () => {
        const i = src.indexOf('auth.onAuthStateChanged(user => {');
        const chunk = src.slice(i, i + 1800);
        assert.ok(chunk.includes('syncAdsAfterAdminClaim(wasAdminAuth);'));
    });
}

// ---------- browser helpers ----------
function startServer() {
    return new Promise((resolve) => {
        const s = http.createServer((q, r) => {
            let u = decodeURIComponent(q.url.split('?')[0]);
            if (u === '/') u = '/index.html';
            if (u === '/cdn-cgi/trace') { r.writeHead(200); r.end('loc=US\n'); return; }
            fs.readFile(path.join(root, u), (e, d) => {
                if (e) { r.writeHead(404); r.end(); return; }
                const t = u.endsWith('.js') ? 'text/javascript' : u.endsWith('.html') ? 'text/html' : u.endsWith('.css') ? 'text/css' : u.endsWith('.json') ? 'application/json' : 'application/octet-stream';
                r.writeHead(200, { 'Content-Type': t });
                r.end(d);
            });
        });
        s.listen(0, () => resolve(s));
    });
}
async function routeCommon(p, base) {
    await p.route('**/*', (route) => {
        const u = route.request().url();
        if (u.startsWith(base)) return route.continue();
        if (u.includes('a-ads.com')) return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>ad</body></html>' });
        if (u.includes('firebasejs')) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
        return route.abort();
    });
}
// Stub Firebase: signed-out until __signIn(); the admin token claim stays
// pending until __releaseClaim(), like a slow getIdTokenResult.
function firebaseStub(uid) {
    const user = { uid, isAnonymous: false, emailVerified: true,
        getIdTokenResult: () => new Promise((res) => { (window.__claimResolvers = window.__claimResolvers || []).push(() => res({ claims: { admin: window.__admin === true } })); }),
        getIdToken: () => Promise.resolve('t') };
    window.__authCbs = [];
    const authObj = { currentUser: null,
        onAuthStateChanged(cb) { window.__authCbs.push(cb); setTimeout(() => cb(authObj.currentUser), 0); return () => {}; },
        onIdTokenChanged() { return () => {}; }, getRedirectResult: () => Promise.resolve({ user: null }),
        setPersistence: () => Promise.resolve(), isSignInWithEmailLink: () => false, signInAnonymously: () => Promise.resolve({ user: null }) };
    window.__signIn = () => { authObj.currentUser = user; window.__authCbs.forEach((cb) => cb(user)); };
    window.__releaseClaim = (admin) => { window.__admin = !!admin; (window.__claimResolvers || []).forEach((f) => f()); };
    const snap = (data) => ({ exists: !!data, data: () => data, id: 'x' });
    const userDoc = { uid, username: 't', over18: true, points: 10 };
    const docRef = (col, id) => ({ id,
        get: () => Promise.resolve(snap(col === 'users' ? userDoc : null)),
        onSnapshot: (cb) => { setTimeout(() => cb(snap(col === 'users' ? userDoc : null)), 0); return () => {}; },
        set: () => Promise.resolve(), update: () => Promise.resolve(), delete: () => Promise.resolve(),
        collection: (c) => colRef(col + '/' + id + '/' + c) });
    const q = { get: () => Promise.resolve({ docs: [], empty: true, forEach() {}, size: 0 }),
        onSnapshot: (cb) => { setTimeout(() => cb({ docs: [], empty: true, forEach() {}, size: 0, docChanges: () => [] }), 0); return () => {}; } };
    ['where', 'orderBy', 'limit', 'startAfter', 'limitToLast'].forEach((k) => { q[k] = () => q; });
    const colRef = (col) => Object.assign({ doc: (id) => docRef(col, id), add: () => Promise.resolve({}) }, q);
    const fs = () => ({ collection: colRef, collectionGroup: () => q,
        doc: (pth) => { const a = pth.split('/'); return docRef(a[0], a[1]); },
        batch: () => ({ set() {}, update() {}, delete() {}, commit: () => Promise.resolve() }),
        runTransaction: (f) => Promise.resolve(f({ get: () => Promise.resolve(snap(null)), set() {}, update() {} })) });
    fs.FieldValue = { increment: (n) => ({ _inc: n }), serverTimestamp: () => new Date(), arrayUnion: () => ({}), arrayRemove: () => ({}), delete: () => ({}) };
    const fb = { apps: [{}], initializeApp: () => ({}), app: () => ({}), auth: () => authObj, firestore: fs,
        functions: () => ({ httpsCallable: () => () => Promise.resolve({ data: {} }) }), storage: () => ({ ref: () => ({}) }),
        messaging: () => ({}), appCheck: () => ({ activate() {} }) };
    fb.auth.Auth = { Persistence: { LOCAL: 'local' } };
    window.firebase = fb;
}

async function adminChecks(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    await routeCommon(p, base);
    await p.addInitScript(firebaseStub, 'holdout-admin-0');
    await p.goto(base + '/', { waitUntil: 'load' });
    await p.waitForTimeout(3000);
    await p.evaluate(() => window.__signIn());
    await p.waitForTimeout(2500);
    // Phase 2 (Dec 23): the default holdout is 0, so bring the 20% group
    // back for this check of the pending-claim holdout path.
    const defaultPct = await p.evaluate(() => window.bqAds.holdoutPct());
    await test('phase 2: default holdout is 0 (no-ads group ended)', () => { assert.strictEqual(defaultPct, 0); });
    await p.evaluate(() => { window.BQ_ADS_HOLDOUT_PCT = 20; window.bqAds.sync(); });
    await p.waitForTimeout(800);
    const before = await p.evaluate(() => {
        const d = window.bqAds.decide({});
        const slot = document.getElementById('bqAadsHome');
        return { claim: window._isAdminClaim === true, pending: (window.__claimResolvers || []).length, show: d.show, reason: d.reason, bucket: d.bucket,
            filled: !!(slot && !slot.hidden && slot.querySelector('iframe')) };
    });
    await test('holdout-bucket 18+ admin: while the admin claim is pending, ads decide show:false reason holdout', () => {
        console.log('   before claim:', JSON.stringify(before));
        assert.strictEqual(before.claim, false);
        assert.ok(before.pending >= 1, 'claim request pending');
        assert.ok(before.bucket < 20, 'uid is in the holdout bucket');
        assert.strictEqual(before.show, false);
        assert.strictEqual(before.reason, 'holdout');
        assert.strictEqual(before.filled, false);
    });
    await p.evaluate(() => window.__releaseClaim(true));
    await p.waitForTimeout(1500);
    const after = await p.evaluate(() => {
        const d = window.bqAds.decide({});
        const slot = document.getElementById('bqAadsHome');
        return { claim: window._isAdminClaim === true, show: d.show, reason: d.reason, group: d.experimentGroup,
            hidden: slot ? slot.hidden : null, iframes: slot ? slot.querySelectorAll('iframe').length : 0,
            slots: document.querySelectorAll('#bqAadsHome').length, parent: slot && slot.parentNode ? slot.parentNode.id : null,
            parentActive: slot && slot.parentNode ? slot.parentNode.getAttribute('data-active') : null };
    });
    await test('admin claim settling true re-syncs ads: show:true, #bqAadsHome unhidden and filled with one A-ADS iframe', () => {
        console.log('   after claim:', JSON.stringify(after));
        assert.strictEqual(after.claim, true);
        assert.strictEqual(after.show, true);
        assert.strictEqual(after.group, 'ads');
        assert.strictEqual(after.hidden, false);
        assert.strictEqual(after.iframes, 1);
        assert.strictEqual(after.slots, 1);
        assert.strictEqual(after.parent, 'bqRailAd', 'desktop home slot lives in the right rail');
    });
    await p.evaluate(() => { window.bqAds.sync(); window.bqAds.sync(); window.bqAds.sync(); });
    const rep = await p.evaluate(() => ({ slots: document.querySelectorAll('#bqAadsHome').length, iframes: document.querySelectorAll('#bqAadsHome iframe').length,
        railIframes: document.querySelectorAll('#bqRailAd iframe').length, hidden: document.getElementById('bqAadsHome').hidden }));
    await test('repeat bqAds.sync() keeps one #bqAadsHome and one iframe (no duplicates)', () => {
        console.log('   repeat sync:', JSON.stringify(rep));
        assert.deepStrictEqual(rep, { slots: 1, iframes: 1, railIframes: 1, hidden: false });
    });
    await ctx.close();
}

// ---------- 3) rail clipping ----------
function railChecks() {
    return (async () => {
        for (const f of ['index.html', '404.html']) {
            await test(f + ': with the ticker on, rail height/max-height is 100vh - 64px (48px top + 16px bottom)', () => {
                const h = read(f);
                assert.ok(h.includes('html:not(.bq-rails-off) body.ticker-visible #home:not(.bq-rails-off) .bq-rail {'));
                const i = h.indexOf('body.ticker-visible #home:not(.bq-rails-off) .bq-rail {');
                const block = h.slice(i, h.indexOf('}', i));
                assert.ok(block.includes('height: calc(100vh - 64px); height: calc(100dvh - 64px);'));
                assert.ok(block.includes('max-height: calc(100vh - 64px); max-height: calc(100dvh - 64px);'));
            });
        }
        await test('desktop-rails.js injects the same ticker-aware rail height', () => {
            const s = read('desktop-rails.js');
            assert.ok(s.includes("'body.ticker-visible #home.bq-rails-on .bq-rail{height:calc(100vh - 64px);height:calc(100dvh - 64px);' +"));
        });
    })();
}

async function viewportChecks(browser, base) {
    for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 720], [390, 844]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h } });
        const p = await ctx.newPage();
        await routeCommon(p, base);
        await p.goto(base + '/', { waitUntil: 'load' });
        await p.waitForTimeout(4000);
        await p.evaluate(() => {
            document.documentElement.classList.add('home-signed-in'); document.body.classList.add('home-signed-in');
            const host = document.getElementById('bqRailAd');
            if (!host) return;
            host.setAttribute('data-active', '1');
            let slot = document.getElementById('bqAadsHome');
            if (!slot) { slot = document.createElement('div'); slot.id = 'bqAadsHome'; slot.className = 'bq-ad-slot bq-ad-slot-home'; }
            slot.classList.add('bq-ad-reserved'); slot.hidden = false;
            slot.innerHTML = '<p class="bq-ad-label">Ad</p><iframe src="https://acceptable.a-ads.com/2463147/?size=Adaptive" style="width:100%;height:150px;border:0" title="Advertisement"></iframe>';
            host.appendChild(slot);
        });
        await p.waitForTimeout(1200);
        const m = await p.evaluate(() => {
            const rr = document.getElementById('bqRailRight'), ad = document.getElementById('bqRailAd');
            const r1 = rr.getBoundingClientRect(), r2 = ad.getBoundingClientRect(), cs = getComputedStyle(rr);
            return { ih: window.innerHeight, ticker: document.body.classList.contains('ticker-visible'),
                railDisplay: cs.display, railTop: +r1.top.toFixed(1), railBottom: +r1.bottom.toFixed(1), railH: cs.height,
                adDisplay: getComputedStyle(ad).display, adTop: +r2.top.toFixed(1), adBottom: +r2.bottom.toFixed(1) };
        });
        if (w >= 1280) {
            await test(w + 'x' + h + ': #bqRailAd fully inside the viewport (bottom <= innerHeight)', () => {
                console.log('   ', JSON.stringify(m));
                assert.strictEqual(m.railDisplay, 'flex', 'right rail visible on desktop');
                assert.strictEqual(m.adDisplay, 'block', 'rail ad host visible');
                assert.ok(m.adBottom <= m.ih, '#bqRailAd bottom ' + m.adBottom + ' > viewport ' + m.ih);
                assert.ok(m.railBottom <= m.ih, '#bqRailRight bottom ' + m.railBottom + ' > viewport ' + m.ih);
                assert.ok(m.ticker, 'ticker visible (the 48px-top case)');
                assert.strictEqual(m.railTop + parseFloat(m.railH) + 16 <= m.ih + 0.5, true, 'rail top + height leaves the 16px bottom gap');
            });
        } else {
            await test(w + 'x' + h + ' mobile: rails hidden, no rail ad', () => {
                console.log('   ', JSON.stringify(m));
                assert.strictEqual(m.railDisplay, 'none');
            });
        }
        await ctx.close();
    }
}

(async function () {
    await rankingChecks();
    await railChecks();
    const pw = loadPlaywright();
    if (!pw) { console.log('FAIL Playwright not available, browser checks could not run'); failed++; }
    else {
        const server = await startServer();
        const base = 'http://127.0.0.1:' + server.address().port;
        const exe = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((x) => fs.existsSync(x));
        const browser = await pw.chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
        try { await adminChecks(browser, base); await viewportChecks(browser, base); }
        finally { await browser.close(); server.close(); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
