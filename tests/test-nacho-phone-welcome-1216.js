// Fix 1 (Phil's pick): on phones the Nacho welcome bubble waits for the first tap or scroll.
// Desktop keeps the old timing (after window load + idle).
// nacho.js ships inside bundle.min.js, which is rebuilt at ship time, so this test builds the
// bundle from the current sources in memory and serves it in place of bundle.min.js.
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;

function loadPlaywright() {
    try { return require('playwright'); } catch (e) {}
    try { return require('playwright-core'); } catch (e2) {}
    return null;
}
function buildBundle() {
    const sh = fs.readFileSync(path.join(root, 'build.sh'), 'utf8');
    const m = sh.match(/^SOURCES="([^"]+)"/m);
    return m[1].split(/\s+/).map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}
function startServer(bundle) {
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            let u = decodeURIComponent((req.url || '/').split('?')[0]);
            if (u === '/') u = '/index.html';
            if (u === '/bundle.min.js' || u === '/bundle.js') {
                res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
                res.end(bundle);
                return;
            }
            fs.readFile(path.normalize(path.join(root, u)), (err, data) => {
                if (err) { res.writeHead(404); res.end('missing'); return; }
                res.writeHead(200, { 'Content-Type': types[path.extname(u)] || 'application/octet-stream' });
                res.end(data);
            });
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}
const bubbleShown = (page) => page.evaluate(() => {
    const b = document.getElementById('nacho-bubble');
    if (!b || !b.classList.contains('show')) return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden';
});
async function waitShown(page, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await bubbleShown(page)) return true; await page.waitForTimeout(200); }
    return false;
}
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}

(async function () {
    await test('nacho.js gates the phone welcome on first tap or scroll', () => {
        const src = fs.readFileSync(path.join(root, 'nacho.js'), 'utf8');
        assert.ok(src.includes('function nachoPhoneWelcomeGate(fn)'));
        assert.ok(src.includes('nachoPhoneWelcomeGate(nachoWelcomeBubble);'));
        assert.ok(/if \(!isNachoMobile\(\) \|\| _nachoPhoneInteracted\)/.test(src));
    });
    const pw = loadPlaywright();
    if (!pw) {
        console.log('SKIP: Playwright not installed, browser checks skipped');
    } else {
        const server = await startServer(buildBundle());
        const base = 'http://127.0.0.1:' + server.address().port;
        const browser = await pw.chromium.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find(p => fs.existsSync(p)), headless: true, args: ['--no-sandbox'] });
        async function open(phone) {
            const ctx = await browser.newContext(phone
                ? { viewport: { width: 412, height: 823 }, hasTouch: true, isMobile: true }
                : { viewport: { width: 1440, height: 900 } });
            const page = await ctx.newPage();
            await page.addInitScript(() => {
                localStorage.setItem('btc_intro_seen', '1');
                localStorage.setItem('btc_onboarding_done', '1');
                localStorage.removeItem('btc_nacho_hidden');
            });
            await page.goto(base + '/', { waitUntil: 'load', timeout: 90000 });
            await page.waitForSelector('#nacho-avatar', { state: 'attached', timeout: 30000 });
            return page;
        }
        // Time for the old schedule (load + idle, 2 s cap) plus margin.
        const SETTLE = 6000;

        await test('phone: bubble stays hidden before any tap or scroll', async () => {
            const page = await open(true);
            await page.waitForTimeout(SETTLE);
            assert.strictEqual(await bubbleShown(page), false, 'bubble showed before interaction');
            await page.context().close();
        });
        await test('phone: bubble shows after a tap', async () => {
            const page = await open(true);
            await page.waitForTimeout(SETTLE);
            assert.strictEqual(await bubbleShown(page), false, 'bubble showed before interaction');
            // Tap an empty spot in the hero area.
            await page.touchscreen.tap(200, 120);
            assert.ok(await waitShown(page, 5000), 'bubble did not show after tap');
            await page.context().close();
        });
        await test('phone: bubble shows after a scroll', async () => {
            const page = await open(true);
            await page.waitForTimeout(SETTLE);
            assert.strictEqual(await bubbleShown(page), false, 'bubble showed before interaction');
            await page.evaluate(() => {
                const main = document.getElementById('main');
                if (main && main.scrollHeight > main.clientHeight) main.scrollTop = 200;
                window.scrollTo(0, 200);
                (main || window).dispatchEvent(new Event('scroll'));
                window.dispatchEvent(new Event('scroll'));
            });
            assert.ok(await waitShown(page, 5000), 'bubble did not show after scroll');
            await page.context().close();
        });
        await test('phone: a tap before load still lets the bubble show on the usual schedule', async () => {
            const ctx = await browser.newContext({ viewport: { width: 412, height: 823 }, hasTouch: true, isMobile: true });
            const page = await ctx.newPage();
            await page.addInitScript(() => { localStorage.setItem('btc_intro_seen', '1'); localStorage.setItem('btc_onboarding_done', '1'); });
            await page.goto(base + '/', { waitUntil: 'commit', timeout: 90000 });
            // Tap before window load.
            await page.waitForTimeout(300);
            const beforeLoad = await page.evaluate(() => document.readyState);
            await page.touchscreen.tap(200, 120);
            await page.waitForLoadState('load', { timeout: 90000 });
            assert.ok(await waitShown(page, SETTLE + 6000), 'bubble did not show after an early tap (readyState ' + beforeLoad + ')');
            await ctx.close();
        });
        await test('desktop: bubble shows after load with no interaction (unchanged)', async () => {
            const page = await open(false);
            assert.ok(await waitShown(page, SETTLE + 6000), 'desktop bubble did not show on its own');
            await page.context().close();
        });
        await browser.close();
        server.close();
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
