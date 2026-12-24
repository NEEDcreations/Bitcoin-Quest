// Launch date switch: window.BQ_LAUNCH_DATE_PUBLIC (one line in index.html and 404.html)
// drives the Citadel banner subtitle and the locked Channel 22 panel.
//   true  -> "Launches January 3, 2027" / "Premium launches January 3, 2027"
//   false -> "Coming soon" / "Premium is coming soon", with no date anywhere a visitor or screen reader can read.
// Run: node tests/test-launch-date-public.js   (browser checks need Playwright + Chrome; LAUNCH_SHOTS=<dir> saves phone pictures)
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const http = require('http');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('✅ ' + name); passed++; } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; } }
async function atest(name, fn) { try { await fn(); console.log('✅ ' + name); passed++; } catch (e) { console.log('❌ ' + name + ': ' + (e && e.message)); failed++; } }

const pages = ['index.html', '404.html'].map((f) => [f, read(f)]);
const lock = read('tctv-ch22-locked.js');
const DATE = /Januarys*3|Jan.?s*3/i;

for (const [f, h] of pages) {
    test(f + ': one shared setting line, left at true', () => {
        const m = h.match(/window.BQ_LAUNCH_DATE_PUBLIC = (true|false);/g) || [];
        assert.strictEqual(m.length, 1, 'setting lines: ' + m.length);
        assert.strictEqual(m[0], 'window.BQ_LAUNCH_DATE_PUBLIC = true;');
    });
    test(f + ': static banner subtitle says "Coming soon" (no date before scripts run)', () => {
        const m = /<span class="ctb-sub" id="citadelTopBannerSub">([^<]*)<\/span>/.exec(h);
        assert.ok(m, 'subtitle span missing');
        assert.strictEqual(m[1], 'Coming soon');
    });
    test(f + ': banner button aria-label has no date', () => {
        const a = h.indexOf('<button type="button" id="citadelTopBanner"');
        const tag = h.slice(a, h.indexOf('>', a));
        assert.ok(!DATE.test(tag), tag);
    });
    test(f + ': setting is defined before the deferred Channel 22 script runs', () => {
        assert.ok(h.indexOf('window.BQ_LAUNCH_DATE_PUBLIC =') < h.indexOf('/tctv-ch22-locked.js'));
    });
}
test('index.html and 404.html identical', () => assert.strictEqual(pages[0][1], pages[1][1]));
test('Channel 22 reads the shared setting and only shows the date when it is true', () => {
    assert.ok(lock.includes("root.BQ_LAUNCH_DATE_PUBLIC === true ? 'Premium launches January 3, 2027' : 'Premium is coming soon'"));
});

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serve(setting) {
    return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
            let p = decodeURIComponent(req.url.split('?')[0]);
            if (p === '/') p = '/index.html';
            fs.readFile(path.join(root, p), (err, data) => {
                if (err) { res.statusCode = 404; res.end('nf'); return; }
                if (/.html$/.test(p) && setting === false) data = Buffer.from(data.toString('utf8').replace('window.BQ_LAUNCH_DATE_PUBLIC = true;', 'window.BQ_LAUNCH_DATE_PUBLIC = false;'));
                res.setHeader('content-type', MIME[path.extname(p)] || 'application/octet-stream');
                res.end(data);
            });
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
    });
}

// Everything a visitor or screen reader can get: rendered text, plus aria-label, title, alt, placeholder and aria-description on every element (including hidden ones).
async function readable(page) {
    return page.evaluate(() => {
        const out = [document.body ? document.body.innerText : '', document.title];
        for (const el of document.querySelectorAll('*')) for (const a of ['aria-label', 'title', 'alt', 'placeholder', 'aria-description', 'aria-valuetext']) { const v = el.getAttribute(a); if (v) out.push(v); }
        return out.join('\n');
    });
}

async function browserTests() {
    let chromium;
    try { chromium = require('/home/box/playwright-node/node_modules/playwright').chromium; }
    catch (e) { console.log('  skip browser tests: playwright not found'); return; }
    const shots = process.env.LAUNCH_SHOTS || '';
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    try {
        for (const setting of [true, false]) {
            const srv = await serve(setting);
            const base = 'http://127.0.0.1:' + srv.address().port;
            const tag = 'setting ' + setting;
            let ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
            let page = await ctx.newPage();
            await page.addInitScript(() => { try { localStorage.setItem('age_confirmed', '1'); localStorage.setItem('btc_intro_seen', '1'); localStorage.setItem('btc_onboarding_done', '1'); } catch (e) {} });
            await page.goto(base + '/', { waitUntil: 'load' });
            await page.waitForSelector('#citadelTopBanner', { timeout: 30000 });
            await page.waitForTimeout(2500);
            await page.evaluate(() => { for (const sel of ['#introOverlay', '#onboardingOverlay', '#termsOverlay', '#welcomeOverlay', '#ageConfirmOverlay', '#ageGate']) { const el = document.querySelector(sel); if (el) el.style.display = 'none'; } });
            const wantSub = setting ? 'Launches January 3, 2027' : 'Coming soon';
            await atest(tag + ': banner subtitle reads "' + wantSub + '"', async () => {
                assert.strictEqual((await page.textContent('#citadelTopBannerSub')).trim(), wantSub);
            });
            if (!setting) await atest(tag + ': Home has no January 3 in visible text or labels', async () => {
                const t = await readable(page); const m = t.split('\n').filter((l) => DATE.test(l));
                assert.strictEqual(m.length, 0, JSON.stringify(m.slice(0, 5)));
            });
            if (shots && !setting) { const b = await page.$('#citadelTopBanner'); await b.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, 'banner-coming-soon-phone.png') }); }
            // Channel 22
            await ctx.close();
            ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
            page = await ctx.newPage();
            await page.addInitScript(() => { try { localStorage.setItem('age_confirmed', '1'); localStorage.setItem('tctv_lastStation', 'news'); } catch (e) {} });
            await page.goto(base + '/#timechain-tv', { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#tctv-video-container', { timeout: 30000 });
            await page.waitForTimeout(3500);
            await page.evaluate(() => window.tctvDirectChannel('22'));
            await page.waitForTimeout(800);
            const wantDate = setting ? 'Premium launches January 3, 2027' : 'Premium is coming soon';
            await atest(tag + ': Channel 22 locked panel reads "' + wantDate + '"', async () => {
                const t = await page.evaluate(() => { const p = document.querySelector('#ch22-locked-panel .ch22-locked-date'); return p ? p.textContent.trim() : null; });
                assert.strictEqual(t, wantDate);
            });
            if (shots && !setting) await page.screenshot({ path: path.join(shots, 'ch22-coming-soon-phone.png') });
            if (!setting) {
                await atest(tag + ': Channel 22 panel and page have no January 3 in visible text or labels', async () => {
                    const t = await readable(page); const m = t.split('\n').filter((l) => DATE.test(l));
                    assert.strictEqual(m.length, 0, JSON.stringify(m.slice(0, 5)));
                });
                await page.evaluate(() => { const x = document.querySelector('#ch22-locked-panel .ch22-locked-x'); if (x) x.click(); });
                await page.evaluate(() => window.tctvOpenGuide && window.tctvOpenGuide());
                await page.waitForTimeout(800);
                await atest(tag + ': channel guide (with locked Channel 22 row) has no January 3', async () => {
                    assert.ok(await page.evaluate(() => !!document.querySelector('[data-ch22-locked-guide]')), 'locked guide row missing');
                    const t = await readable(page); const m = t.split('\n').filter((l) => DATE.test(l));
                    assert.strictEqual(m.length, 0, JSON.stringify(m.slice(0, 5)));
                });
            }
            await ctx.close();
            srv.close();
        }
        // Static HTML before any script runs: serve with scripts blocked.
        const srv = await serve(true);
        const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
        const page = await ctx.newPage();
        await page.goto('http://127.0.0.1:' + srv.address().port + '/', { waitUntil: 'domcontentloaded' });
        await atest('scripts blocked: banner subtitle shows "Coming soon"', async () => {
            assert.strictEqual((await page.textContent('#citadelTopBannerSub')).trim(), 'Coming soon');
        });
        await ctx.close(); srv.close();
    } finally { await browser.close(); }
}

(async () => { await browserTests(); console.log('\n' + passed + ' passed, ' + failed + ' failed'); process.exitCode = failed ? 1 : 0; })();
