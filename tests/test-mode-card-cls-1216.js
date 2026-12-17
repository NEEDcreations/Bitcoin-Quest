#!/usr/bin/env node
// Experience Mode card CLS (12/16): #bqModeHomeCard ("New: choose how much you see") used to be
// inserted late by onboarding.js and pushed Home down ~700px. index.html now reserves the card's
// space before first paint with an inert copy (#bqModeCardReserve) when the card will show, and
// onboarding.js swaps the real card in (or drops the copy) in the same task.
// onboarding.js is a separate defer script (not bundled); the bundle is built from sources in memory.
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
function loadPlaywright() {
    try { return require('playwright'); } catch (e) {}
    try { return require('playwright-core'); } catch (e2) {}
    return null;
}
function bundle() {
    const sh = read('build.sh');
    return sh.match(/^SOURCES="([^"]+)"/m)[1].split(/\s+/).map(f => read(f)).join('\n');
}
function startServer() {
    const b = bundle();
    return new Promise((resolve) => {
        const s = http.createServer((q, r) => {
            let u = decodeURIComponent(q.url.split('?')[0]);
            if (u === '/') u = '/index.html';
            if (u === '/bundle.min.js' || u === '/bundle.js') { r.writeHead(200, { 'Content-Type': 'text/javascript' }); r.end(b); return; }
            fs.readFile(path.join(root, u), (e, d) => {
                if (e) { r.writeHead(404); r.end(); return; }
                r.writeHead(200, { 'Content-Type': u.endsWith('.js') ? 'text/javascript' : u.endsWith('.html') ? 'text/html' : u.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
                r.end(d);
            });
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
    });
}
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}

function staticChecks() {
    const index = read('index.html');
    return [
        ['index.html and 404.html stay identical', () => assert.strictEqual(index, read('404.html'))],
        ['reserve script sits after #homeHero (and after #bqHomeModeBar when that placeholder exists)', () => {
            for (const f of ['index.html', '404.html']) {
                const h = read(f);
                const at = h.indexOf('bqModeCardReserveStyles');
                assert.ok(at > 0, f + ' reserve script missing');
                assert.ok(at > h.indexOf('<div id="homeHero">'), f);
                const bar = h.indexOf('<section id="bqHomeModeBar"');
                if (bar > 0) assert.ok(at > bar, f + ' reserve script before the bar placeholder');
                assert.ok(at < h.indexOf('<div id="bqAadsHome"'), f);
            }
        }],
        ['onboarding.js swaps or releases the reserve', () => {
            const js = read('onboarding.js');
            assert.ok(js.includes('bqModeCardReserve'), 'onboarding.js');
            assert.ok(read('onboarding.js.src').includes('releaseModeCardReserve'), 'onboarding.js.src');
        }],
        ];
}

// opts: store (localStorage), vp, mobile, holdOnboarding (delay onboarding.js), beforeOnboarding (fn run while held)
async function run(browser, base, opts) {
    const vp = opts.vp || { width: 1350, height: 940 };
    const ctx = await browser.newContext({ viewport: vp, isMobile: !!opts.mobile, hasTouch: !!opts.mobile, serviceWorkers: 'block' });
    let release;
    const held = new Promise(r => { release = r; });
    if (opts.holdOnboarding) await ctx.route('**/onboarding.js*', async r => { await held; return r.continue(); });
    const page = await ctx.newPage();
    await page.addInitScript((store) => {
        for (const k in store) localStorage.setItem(k, store[k]);
        window.__ls = [];
        new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls.push({ t: Math.round(e.startTime), v: e.value, ids: (e.sources || []).map(s => s.node && (s.node.id || s.node.tagName)) }); }).observe({ type: 'layout-shift', buffered: true });
        // Track the top of the content right below the card slot.
        window.__below = [];
        const snap = () => {
            const below = document.getElementById('todayCard');
            const res = document.getElementById('bqModeCardReserve');
            const card = document.getElementById('bqModeHomeCard');
            if (below) window.__below.push({ t: Math.round(performance.now()), y: Math.round(below.getBoundingClientRect().top + scrollY), res: !!res, card: !!card });
            requestAnimationFrame(snap);
        };
        requestAnimationFrame(snap);
    }, opts.store || {});
    await page.goto(base + '/', { waitUntil: opts.holdOnboarding ? 'commit' : 'load', timeout: 120000 });
    if (opts.holdOnboarding) {
        await page.waitForTimeout(1500);
        if (opts.beforeOnboarding) await opts.beforeOnboarding(page);
        opts.heldState = await page.evaluate(() => {
            const r = document.getElementById('bqModeCardReserve');
            return { reserve: !!r, reserveH: r ? Math.round(r.getBoundingClientRect().height) : 0, card: !!document.getElementById('bqModeHomeCard') };
        });
        release();
        await page.waitForLoadState('load');
    }
    await page.waitForTimeout(5000);
    const out = await page.evaluate(() => {
        const card = document.getElementById('bqModeHomeCard');
        const res = document.getElementById('bqModeCardReserve');
        const today = document.getElementById('todayCard');
        return {
            card: !!card,
            cardText: card ? (card.querySelector('.bq-mode-card-title') || {}).textContent : null,
            cardDismiss: card ? !!card.querySelector('.bq-mode-card-dismiss') : false,
            reserveLeft: !!res,
            todayY: today ? Math.round(today.getBoundingClientRect().top + scrollY) : null,
            below: window.__below,
            ls: window.__ls
        };
    });
    out.heldState = opts.heldState;
    await ctx.close();
    return out;
}

// How far #todayCard moved between the last frame that had the reserve and the
// first frame that had the real card (the swap), and after the card is in.
function swapMove(below) {
    let lastRes = -1, firstCard = -1;
    for (let i = 0; i < below.length; i++) {
        if (below[i].res && !below[i].card) lastRes = i;
        if (firstCard < 0 && below[i].card) firstCard = i;
    }
    if (lastRes < 0 || firstCard < 0) return { swap: null, after: null };
    let after = 0;
    for (let i = firstCard + 1; i < below.length; i++) after = Math.max(after, Math.abs(below[i].y - below[firstCard].y));
    return { swap: Math.abs(below[firstCard].y - below[lastRes].y), after };
}

(async function () {
    for (const [name, fn] of staticChecks()) await test(name, fn);
    const pw = loadPlaywright();
    if (!pw) console.log('SKIP: Playwright not installed, browser checks skipped');
    else {
        const server = await startServer();
        const base = 'http://127.0.0.1:' + server.address().port;
        const browser = await pw.chromium.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find(p => fs.existsSync(p)), headless: true, args: ['--no-sandbox'] });
        const views = [
            ['desktop 1350x940', { width: 1350, height: 940 }, false],
            ['phone 412x823', { width: 412, height: 823 }, true]
        ];
        let freshToday = {};
        for (const [label, vp, mobile] of views) {
            await test(label + ' shown: space reserved before first paint, no late jump when the card swaps in', async () => {
                const r = await run(browser, base, { vp, mobile, store: { btc_intro_seen: '1' }, holdOnboarding: true });
                console.log('   held', JSON.stringify(r.heldState), 'swap', JSON.stringify(swapMove(r.below)), 'todayY', r.todayY); if (process.env.DUMP) console.log(JSON.stringify(r.below.filter((x,i,a)=>i===0||x.y!==a[i-1].y||x.res!==a[i-1].res||x.card!==a[i-1].card)), JSON.stringify(r.ls));
                assert.ok(r.heldState.reserve, 'no reserve while onboarding.js is held');
                assert.ok(r.heldState.reserveH > 500, 'reserve too short: ' + r.heldState.reserveH);
                assert.ok(r.card, 'card missing');
                assert.strictEqual(r.cardText, 'New: choose how much you see');
                assert.ok(r.cardDismiss, 'dismiss button missing');
                assert.ok(!r.reserveLeft, 'reserve left behind');
                const mv = swapMove(r.below);
                assert.ok(mv.swap !== null && mv.swap <= 60, 'Today moved at the swap: ' + JSON.stringify(mv));
            });
            await test(label + ' dismissed: no reserve, no gap, no card', async () => {
                const r = await run(browser, base, { vp, mobile, store: { btc_intro_seen: '1', btc_mode_card_dismissed: '1' }, holdOnboarding: true });
                console.log('   held', JSON.stringify(r.heldState), 'todayY', r.todayY);
                assert.ok(!r.heldState.reserve, 'reserve shown for dismissed card');
                assert.ok(!r.card, 'card shown after dismiss');
                assert.ok(!r.reserveLeft);
            });
            await test(label + ' intro not seen: no reserve, no gap, no card', async () => {
                const r = await run(browser, base, { vp, mobile, store: {}, holdOnboarding: true });
                freshToday[label] = r.todayY;
                console.log('   held', JSON.stringify(r.heldState), 'todayY', r.todayY);
                assert.ok(!r.heldState.reserve, 'reserve shown before intro');
                assert.ok(!r.card, 'card shown before intro');
                assert.ok(!r.reserveLeft);
            });
            await test(label + ' release path: reserved, then card ends up not showing, space released', async () => {
                const r = await run(browser, base, {
                    vp, mobile, store: { btc_intro_seen: '1' }, holdOnboarding: true,
                    beforeOnboarding: async (page) => { await page.evaluate(() => localStorage.setItem('btc_mode_card_dismissed', '1')); }
                });
                console.log('   held', JSON.stringify(r.heldState), 'todayY', r.todayY, 'fresh todayY', freshToday[label]);
                assert.ok(r.heldState.reserve, 'reserve missing before release');
                assert.ok(!r.card, 'card shown');
                assert.ok(!r.reserveLeft, 'reserve not released');
                if (freshToday[label] != null) assert.ok(Math.abs(r.todayY - freshToday[label]) < 40, 'gap left: Today at ' + r.todayY + ' vs ' + freshToday[label]);
            });
        }
        await test('desktop shown: dismiss still removes the card', async () => {
            const ctx = await browser.newContext({ viewport: { width: 1350, height: 940 }, serviceWorkers: 'block' });
            const page = await ctx.newPage();
            await page.addInitScript(() => localStorage.setItem('btc_intro_seen', '1'));
            await page.goto(base + '/', { waitUntil: 'load', timeout: 120000 });
            await page.waitForSelector('#bqModeHomeCard .bq-mode-card-dismiss', { timeout: 60000 });
            await page.click('#bqModeHomeCard .bq-mode-card-dismiss');
            await page.waitForTimeout(500);
            const st = await page.evaluate(() => ({ card: !!document.getElementById('bqModeHomeCard'), reserve: !!document.getElementById('bqModeCardReserve'), dismissed: localStorage.getItem('btc_mode_card_dismissed') }));
            await ctx.close();
            assert.deepStrictEqual(st, { card: false, reserve: false, dismissed: '1' });
        });
        await browser.close();
        server.close();
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
