#!/usr/bin/env node
// Dec 29, 2026 ads fixes: holdout over, A-ADS while AdSense is unapproved,
// AdSense no-fill falls back to A-ADS, empty spots collapse, Home ad returns.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const code = fs.readFileSync(path.join(__dirname, '..', 'ads.js'), 'utf8');
function loadPlaywright() {
    for (const p of ['playwright', 'playwright-core', '/home/box/playwright-node/node_modules/playwright', '/home/box/playwright-node/node_modules/playwright-core', '/home/box/pwtool/node_modules/playwright-core']) {
        try { return require(p); } catch (e) {}
    }
    return null;
}
let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
const PAGE = '<!doctype html><html><head></head><body><div id="home"><div class="home-inner"><div id="homeHero"></div><div id="bqAadsHome" class="bq-ad-slot bq-ad-slot-home" hidden></div></div></div></body></html>';
function stub(o) {
    window.__doc = o.doc;
    window.__fails = o.fails || 0;
    if (o.approved) window.BQ_ADSENSE_APPROVED = true;
    if (o.gpc) Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true });
    const u = o.guest ? { uid: 'g1', isAnonymous: true } : { uid: 'holdout-admin-0', isAnonymous: false };
    const auth = { currentUser: u, onAuthStateChanged(cb) { setTimeout(() => cb(u), 0); } };
    const db = () => ({ collection: () => ({ doc: () => ({
        get: () => window.__fails-- > 0 ? Promise.reject(new Error('offline')) : Promise.resolve({ exists: true, data: () => Object.assign({}, window.__doc) }),
        set: () => Promise.resolve() }) }) });
    db.FieldValue = { increment: () => 1 };
    window.firebase = { auth: () => auth, firestore: db };
    window.renderLearningQuestHub = () => { const h = document.createElement('div'); h.id = 'lqHub'; h.innerHTML = '<div></div>'; document.body.appendChild(h); };
    window.enterProofOfPlay = () => { window._popActive = true; const h = document.createElement('div'); h.id = 'popOverlay'; h.innerHTML = '<div id="popBody"></div>'; document.body.appendChild(h); };
    window._popSwitchTab = () => document.querySelectorAll('iframe').forEach((f) => f.remove());
}
(async () => {
    const pw = loadPlaywright();
    if (!pw) { console.log('skip: playwright not installed'); return; }
    const srv = http.createServer((q, r) => { if (q.url.startsWith('/cdn-cgi/trace')) { r.end('loc=US\n'); return; } r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(PAGE); });
    await new Promise((r) => srv.listen(0, r));
    const base = 'http://127.0.0.1:' + srv.address().port;
    const exe = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((x) => fs.existsSync(x));
    const browser = await pw.chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
    async function open(o) {
        o = Object.assign({ doc: { over18: true, username: 't' } }, o);
        const p = await browser.newPage();
        p.google = 0;
        await p.route('**/*', (route) => {
            const u = route.request().url();
            if (u.startsWith(base)) return route.continue();
            if (u.includes('a-ads.com')) return o.block ? route.abort() : route.fulfill({ status: 200, contentType: 'text/html', body: 'ad' });
            if (u.includes('googlesyndication')) { p.google++; return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }); }
            return route.abort();
        });
        await p.addInitScript(stub, o);
        await p.goto(base + '/');
        await p.addScriptTag({ content: code });
        await p.waitForTimeout(400);
        return p;
    }
    const st = (p, id) => p.evaluate((id) => { const s = document.getElementById(id); if (!s) return 'none'; if (s.hidden) return s.innerHTML ? 'hidden-full' : 'hidden'; return s.querySelector('iframe[data-aa]') ? 'aads' : s.querySelector('ins.adsbygoogle') ? 'adsense' : 'empty'; }, id || 'bqAadsHome');
    const wait = (p, id, want, ms) => p.waitForFunction(([id, want]) => { const s = document.getElementById(id); const v = !s ? 'none' : s.hidden ? 'hidden' : s.querySelector('iframe[data-aa]') ? 'aads' : 'adsense'; return v === want; }, [id || 'bqAadsHome', want], { timeout: ms || 5000 });
    try {
        await test('former holdout user sees A-ADS on Home; repeat sync keeps the same iframe', async () => {
            const p = await open();
            assert.ok(await p.evaluate(() => bqAds.decide().bucket < 20));
            assert.strictEqual(await st(p), 'aads');
            assert.ok(await p.evaluate(() => { const f = document.querySelector('iframe'); bqAds.sync(); bqAds.sync(); return f === document.querySelector('iframe'); }));
            await p.close();
        });
        await test('guest, no age, Kids, Classroom and Premium still get no ad', async () => {
            for (const o of [{ guest: true }, { doc: { username: 't' } }, { doc: { over18: true, isKids: true } }, { doc: { over18: true, classroom: true } }, { doc: { over18: true, premium: { active: true } } }]) {
                const p = await open(o);
                if (o.guest) {
                    assert.strictEqual(await p.locator('#bqGuestAdPrompt').count(), 1, JSON.stringify(o));
                    assert.strictEqual(await p.locator('iframe[data-aa], ins.adsbygoogle').count(), 0, JSON.stringify(o));
                } else assert.strictEqual(await st(p), 'hidden', JSON.stringify(o));
                await p.close();
            }
        });
        await test('Learn and arcade use A-ADS while AdSense is unapproved; closing Learn restores Home', async () => {
            const p = await open();
            await p.evaluate(() => { window.currentPage = 'home'; renderLearningQuestHub(); });
            assert.strictEqual(await st(p, 'bqAdsenseLearn'), 'aads');
            assert.strictEqual(await st(p), 'hidden');
            await p.evaluate(() => document.getElementById('lqHub').remove());
            await wait(p, null, 'aads');
            await p.evaluate(() => enterProofOfPlay());
            assert.strictEqual(await st(p, 'bqAdsenseArcade'), 'aads');
            await p.evaluate(() => _popSwitchTab('arcade'));
            assert.strictEqual(await st(p, 'bqAdsenseArcade'), 'aads');
            assert.strictEqual(p.google, 0);
            await p.close();
        });
        await test('unreachable A-ADS host collapses the spot', async () => {
            const p = await open({ block: true }); await wait(p, null, 'hidden'); assert.strictEqual(await st(p), 'hidden'); await p.close();
        });
        await test('GPC viewer gets no A-ADS and no empty box', async () => {
            const p = await open({ gpc: true }); assert.strictEqual(await st(p), 'hidden'); await p.close();
        });
        await test('approved AdSense: unfilled falls back to A-ADS, filled stays', async () => {
            const p = await open({ approved: true });
            await p.evaluate(() => renderLearningQuestHub());
            assert.strictEqual(await st(p, 'bqAdsenseLearn'), 'adsense');
            await p.evaluate(() => document.querySelector('ins').setAttribute('data-ad-status', 'unfilled'));
            await wait(p, 'bqAdsenseLearn', 'aads');
            await p.evaluate(() => bqAds.sync({ surface: 'learning-quests' }));
            assert.strictEqual(await st(p, 'bqAdsenseLearn'), 'aads');
            await p.close();
            const q = await open({ approved: true });
            await q.evaluate(() => { renderLearningQuestHub(); document.querySelector('ins').setAttribute('data-ad-status', 'filled'); });
            await q.waitForTimeout(200);
            assert.strictEqual(await st(q, 'bqAdsenseLearn'), 'adsense');
            await q.close();
        });
        await test('approved AdSense: unfilled NPA collapses instead of using A-ADS', async () => {
            const p = await open({ approved: true, gpc: true });
            assert.strictEqual(await p.evaluate(() => document.querySelector('ins').getAttribute('data-ad-slot')), '4710182334');
            await p.evaluate(() => document.querySelector('ins').setAttribute('data-ad-status', 'unfilled'));
            await wait(p, null, 'hidden'); await p.close();
        });
        await test('confirming 18+ shows the ad without a reload; a failed read is retried', async () => {
            const p = await open({ doc: { username: 't' } });
            assert.strictEqual(await st(p), 'hidden');
            await p.evaluate(() => { window.__doc.over18 = true; window.dispatchEvent(new CustomEvent('bq-age-confirmed')); });
            await wait(p, null, 'aads'); await p.close();
            const q = await open({ fails: 1 }); await wait(q, null, 'aads', 6000); await q.close();
        });
    } finally { await browser.close(); srv.close(); }
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
