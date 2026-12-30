#!/usr/bin/env node
// Live from the mine (miner cam) tile, Dec 30, 2026.
// Static checks always run. Browser checks run when Playwright + Chromium are available.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

let pass = 0, fail = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const html = read('index.html');
const html404 = read('404.html');
const js = read('miner-cam.js');
const sw = read('sw.js');

test('index.html and 404.html match', () => assert.strictEqual(html, html404));
test('miner-cam.js is loaded from index and 404 with the v2916 pin', () => {
    assert.ok(html.includes('<script src="/miner-cam.js?v=20261230_v2916" defer></script>'));
    assert.ok(html404.includes('<script src="/miner-cam.js?v=20261230_v2916" defer></script>'));
});
test('service worker cache is btc-archive-v2916', () => assert.ok(sw.includes("const CACHE_NAME = 'btc-archive-v2916'")));
test('feature flag MINER_CAM defaults OFF', () => assert.ok(/var MINER_CAM = false;/.test(js)));
test('channel id lives in one constant', () => {
    const m = js.match(/var MINER_CAM_CHANNEL_ID = '([^']+)';/);
    assert.ok(m, 'constant missing');
    assert.strictEqual(m[1], 'UCM8X-iXp7vzbIYZQaSyDrWg');
    assert.strictEqual((js.match(/UCM8X-iXp7vzbIYZQaSyDrWg/g) || []).length, 1);
    assert.ok(!html.includes('UCM8X-iXp7vzbIYZQaSyDrWg/live'));
});
test('embed uses youtube-nocookie channel live URL, muted', () => {
    assert.ok(js.includes('https://www.youtube-nocookie.com/embed/live_stream?channel='));
    assert.ok(js.includes('mute=1'));
});
test('no iframe in the static HTML (no autoload)', () => {
    assert.ok(!/miner-cam-stage[^]*<iframe/.test(html));
    assert.ok(!html.includes('id="minerCamTile"'));
});
test('no stream key anywhere in the tile', () => {
    assert.ok(!/stream[_-]?key/i.test(js));
    assert.ok(!/rtmps?:\/\//i.test(js));
});
test('Lite mode and Kids/Classroom hide the tile in CSS', () => {
    assert.ok(html.includes('body.bq-mode-lite #minerCamTile'));
    assert.ok(html.includes('body.kids-mode #minerCamTile'));
    assert.ok(html.includes('body.classroom-mode #minerCamTile'));
});
test('stage is responsive 16:9', () => assert.ok(/\.miner-cam-stage \{[^}]*aspect-ratio: 16 \/ 9/.test(html)));
test('offline copy exists', () => assert.ok(js.includes("'Miner cam offline'")));

// ---- Browser checks ----
function loadPlaywright() {
    for (const p of ['playwright', 'playwright-core', '/home/box/playwright-node/node_modules/playwright', '/home/box/playwright-node/node_modules/playwright-core', '/home/box/pwtool/node_modules/playwright-core']) {
        try { return require(p); } catch (e) {}
    }
    return null;
}

async function browserChecks() {
    const pw = loadPlaywright();
    if (!pw) { console.log('  (skip) Playwright not available; browser checks skipped'); return; }
    const http = require('http');
    const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
    const server = http.createServer((req, res) => {
        let p = decodeURIComponent(req.url.split('?')[0]);
        if (p === '/') p = '/index.html';
        const f = path.join(root, p);
        if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
        fs.createReadStream(f).pipe(res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    let browser;
    try { browser = await pw.chromium.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((x) => fs.existsSync(x)), headless: true, args: ['--no-sandbox'] }); } catch (e) { console.log('  (skip) Chromium launch failed: ' + e.message); server.close(); return; }

    async function open(opts) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const page = await ctx.newPage();
        const yt = [];
        await ctx.route(/youtube(-nocookie)?\.com|ytimg\.com/, (route) => {
            const u = route.request().url();
            yt.push(u);
            if (u.includes('/oembed')) {
                if (opts.live) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"title":"live"}' });
                return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'Not Found' });
            }
            if (u.includes('/embed/')) return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>stub player</body></html>' });
            return route.fulfill({ status: 204, body: '' });
        });
        if (opts.enabled) await page.addInitScript(() => { window.BQ_MINER_CAM_CONFIG = { enabled: true }; });
        await page.goto(base + '/index.html' + (opts.hash || ''), { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2500);
        return { ctx, page, yt };
    }
    async function btest(name, fn) {
        try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); }
    }

    await btest('flag OFF: no tile, no YouTube request', async () => {
        const { ctx, page, yt } = await open({});
        assert.strictEqual(await page.$('#minerCamTile'), null);
        assert.strictEqual(yt.length, 0, 'YouTube requested: ' + yt.join(','));
        await ctx.close();
    });
    await btest('flag ON: tile shows "Live from the mine" with a facade and no iframe', async () => {
        const { ctx, page, yt } = await open({ enabled: true });
        const tile = await page.$('#minerCamTile');
        assert.ok(tile, 'tile missing');
        assert.ok(await tile.isVisible(), 'tile not visible');
        assert.ok((await tile.innerText()).includes('Live from the mine'));
        assert.strictEqual(await page.$('#minerCamTile iframe'), null);
        assert.strictEqual(yt.length, 0, 'YouTube requested before tap: ' + yt.join(','));
        const box = await page.$eval('#minerCamTile .miner-cam-stage', (e) => { const r = e.getBoundingClientRect(); return r.width / r.height; });
        assert.ok(Math.abs(box - 16 / 9) < 0.05, 'ratio ' + box);
        const after = await page.$eval('#minerCamTile', (e) => e.previousElementSibling && e.previousElementSibling.id);
        assert.strictEqual(after, 'homeLearnCard');
        await ctx.close();
    });
    await btest('tap while live loads a muted youtube-nocookie iframe', async () => {
        const { ctx, page } = await open({ enabled: true, live: true });
        await page.click('#minerCamTile .miner-cam-facade');
        await page.waitForSelector('#minerCamTile iframe', { timeout: 5000 });
        const src = await page.$eval('#minerCamTile iframe', (f) => f.src);
        assert.ok(src.startsWith('https://www.youtube-nocookie.com/embed/live_stream?channel=UCM8X-iXp7vzbIYZQaSyDrWg'), src);
        assert.ok(src.includes('mute=1'), src);
        await ctx.close();
    });
    await btest('tap while offline shows "Miner cam offline"', async () => {
        const { ctx, page } = await open({ enabled: true, live: false });
        await page.click('#minerCamTile .miner-cam-facade');
        await page.waitForSelector('#minerCamTile .miner-cam-offline', { timeout: 5000 });
        assert.ok((await page.innerText('#minerCamTile')).includes('Miner cam offline'));
        assert.strictEqual(await page.$('#minerCamTile iframe'), null);
        await ctx.close();
    });
    await btest('Lite mode hides the tile', async () => {
        const { ctx, page } = await open({ enabled: true });
        await page.evaluate(() => { document.body.classList.remove('bq-mode-beginner', 'bq-mode-intermediate', 'bq-mode-advanced'); document.body.classList.add('bq-mode-lite'); });
        await page.waitForTimeout(200);
        assert.ok(!(await page.$eval('#minerCamTile', (e) => e.offsetParent !== null && getComputedStyle(e).display !== 'none')), 'visible in Lite');
        await ctx.close();
    });
    await btest('Kids and Classroom hide the tile', async () => {
        for (const cls of ['kids-mode', 'classroom-mode']) {
            const { ctx, page } = await open({ enabled: true });
            await page.evaluate((c) => document.body.classList.add(c), cls);
            await page.waitForTimeout(200);
            const shown = await page.$eval('#minerCamTile', (e) => !e.hidden && getComputedStyle(e).display !== 'none');
            assert.ok(!shown, 'visible with ' + cls);
            await ctx.close();
        }
        const { ctx, page } = await open({ enabled: true, hash: '#classroom' });
        const shown = await page.$eval('#minerCamTile', (e) => !e.hidden && getComputedStyle(e).display !== 'none');
        assert.ok(!shown, 'visible on #classroom');
        await ctx.close();
    });
    await btest('phone width 390: tile fits without horizontal overflow', async () => {
        const { ctx, page } = await open({ enabled: true });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        const w = await page.$eval('#minerCamTile', (e) => e.getBoundingClientRect().width);
        assert.ok(w <= 390, 'tile width ' + w);
        await ctx.close();
    });
    await browser.close();
    server.close();
}

(async () => {
    for (const [name, fn] of queue) {
        try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); }
    }
    await browserChecks();
    console.log('\nminer-cam: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})();
