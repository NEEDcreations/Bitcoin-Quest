// Desktop guest invite: placeInvitePill must not push #todayCard down with margin-top.
// Phones keep the 52px margin. tickets.js ships in bundle.min.js (rebuilt at ship time),
// so this test builds the bundle from current sources in memory.
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
function loadPlaywright() {
    try { return require('playwright'); } catch (e) {}
    try { return require('playwright-core'); } catch (e2) {}
    return null;
}
function bundle() {
    const sh = fs.readFileSync(path.join(root, 'build.sh'), 'utf8');
    return sh.match(/^SOURCES="([^"]+)"/m)[1].split(/\s+/).map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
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
async function run(browser, base, vp) {
    const ctx = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
        window.__ls = [];
        new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls.push({ v: e.value, ids: (e.sources || []).map(s => s.node && s.node.id) }); }).observe({ type: 'layout-shift', buffered: true });
        window.__mt = [];
        window.__iv = setInterval(() => { const t = document.getElementById('todayCard'); if (t) window.__mt.push(t.style.marginTop || ''); }, 50);
    });
    await page.goto(base + '/', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => { const c = document.getElementById('inviteCard'); return c && c.getAttribute('data-state') === 'guest' && c.getAttribute('data-show') === '1'; }, null, { timeout: 60000 });
    await page.waitForTimeout(2500);
    const out = await page.evaluate(() => {
        const t = document.getElementById('todayCard');
        const g = document.getElementById('todayInviteGuest');
        const c = document.getElementById('inviteCard');
        return {
            margins: Array.from(new Set(window.__mt)),
            finalMargin: t.style.marginTop || '',
            todayShifts: window.__ls.filter(s => s.ids.includes('todayCard')).map(s => +s.v.toFixed(4)),
            guestBtn: getComputedStyle(g).display,
            cardDisplay: getComputedStyle(c).display,
            signedIn: document.body.classList.contains('home-signed-in')
        };
    });
    await ctx.close();
    return out;
}
(async function () {
    await test('tickets.js skips the Today margin on desktop only', () => {
        const src = fs.readFileSync(path.join(root, 'tickets.js'), 'utf8');
        assert.ok(src.includes("today.style.marginTop = (window.innerWidth || 0) > 900 ? '' : Math.round(pillH + 12) + 'px';"));
    });
    const pw = loadPlaywright();
    if (!pw) console.log('SKIP: Playwright not installed, browser checks skipped');
    else {
        const server = await startServer();
        const base = 'http://127.0.0.1:' + server.address().port;
        const browser = await pw.chromium.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find(p => fs.existsSync(p)), headless: true, args: ['--no-sandbox'] });
        await test('desktop 1350x940 guest: no Today margin, no Today layout shift, inline invite button shows', async () => {
            const r = await run(browser, base, { width: 1350, height: 940 });
            console.log('   desktop', JSON.stringify(r));
            assert.strictEqual(r.signedIn, false);
            assert.deepStrictEqual(r.margins, [''], 'Today margin changed: ' + r.margins);
            assert.deepStrictEqual(r.todayShifts, [], 'Today shifted');
            assert.strictEqual(r.guestBtn, 'flex', 'inline guest invite button missing');
            assert.strictEqual(r.cardDisplay, 'none', 'guest card should stay hidden');
        });
        await test('phone 412x823 guest: Today margin still applied (unchanged)', async () => {
            const r = await run(browser, base, { width: 412, height: 823 });
            console.log('   phone', JSON.stringify(r));
            assert.ok(/^[0-9]+px$/.test(r.finalMargin), 'phone margin missing: ' + r.finalMargin);
        });
        await browser.close();
        server.close();
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
