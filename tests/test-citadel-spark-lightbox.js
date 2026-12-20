#!/usr/bin/env node
// Citadel Spark gallery lightbox (RLDA-186): the 3 preview images under the teaser
// open full-size in a lightbox on tap/click or Enter/Space, cycle with prev/next
// (buttons, arrow keys), and close via the close button, backdrop tap or Escape.
// Runs desktop + mobile headless Chrome (puppeteer-core) against the real app.
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}
function loadPuppeteer() {
    for (const m of ['puppeteer-core', 'puppeteer', '/home/box/perf-tools/node_modules/puppeteer-core']) {
        try { return require(m); } catch (e) {}
    }
    throw new Error('puppeteer-core not found');
}
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.mp4': 'video/mp4', '.webp': 'image/webp' };
function startServer() {
    return new Promise((resolve) => {
        const s = http.createServer((q, r) => {
            let u = decodeURIComponent(q.url.split('?')[0]);
            if (u === '/') u = '/index.html';
            if (u.startsWith('/api/')) { r.writeHead(404); r.end('{}'); return; }
            fs.readFile(path.join(root, u), (e, d) => {
                if (e) { r.writeHead(404); r.end(); return; }
                r.writeHead(200, { 'Content-Type': MIME[path.extname(u)] || 'application/octet-stream' });
                r.end(d);
            });
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
    });
}

const IMGS = ['/images/waitlist/citadel-demo-1-overview.jpg', '/images/waitlist/citadel-demo-2-raid.jpg', '/images/waitlist/citadel-demo-3-nook-shop.jpg'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lbState(page) {
    return page.evaluate(() => {
        const lb = document.getElementById('csLightbox');
        if (!lb) return { present: false, open: false };
        const img = lb.querySelector('#csLightboxImg');
        const r = img.getBoundingClientRect();
        return {
            present: true, open: !lb.hidden && getComputedStyle(lb).display !== 'none',
            src: new URL(img.src).pathname, z: getComputedStyle(lb).zIndex,
            w: r.width, h: r.height, vw: innerWidth, vh: innerHeight,
            cx: r.left + r.width / 2, cy: r.top + r.height / 2,
            natural: img.naturalWidth,
            bodyOverflow: getComputedStyle(document.body).overflow,
            scrollY: window.pageYOffset,
            active: document.activeElement && (document.activeElement.className || document.activeElement.tagName)
        };
    });
}
async function hubOpen(page) {
    return page.evaluate(() => {
        const o = document.getElementById('questHubOverlay');
        return !!(o && getComputedStyle(o).display !== 'none' && o.offsetParent !== null || (o && o.classList.contains('open')));
    });
}
async function openCitadel(page, base) {
    await page.goto(base + '/?cs_preview=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.CitadelSpark && typeof window.openTodayQuest === 'function', { timeout: 45000 });
    await page.evaluate(() => window.openTodayQuest('citadel'));
    await page.waitForSelector('.cs-gallery .cs-thumb', { timeout: 20000 });
    await sleep(600);
}

async function runViewport(browser, base, label, vp, mobile) {
    const page = await browser.newPage();
    await page.setViewport(Object.assign({}, vp, { isMobile: mobile, hasTouch: mobile }));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        const u = req.url();
        if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(u) || u.startsWith('data:') || u.startsWith('blob:')) req.continue();
        else req.abort();
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await openCitadel(page, base);

    await test(label + ': gallery has 3 tappable thumb buttons with pointer cursor and aria-labels', async () => {
        const t = await page.evaluate(() => Array.from(document.querySelectorAll('.cs-gallery .cs-thumb')).map((b) => ({
            tag: b.tagName, type: b.type, label: b.getAttribute('aria-label'), cursor: getComputedStyle(b).cursor,
            src: new URL(b.querySelector('img').src).pathname
        })));
        assert.strictEqual(t.length, 3);
        t.forEach((x, i) => {
            assert.strictEqual(x.tag, 'BUTTON');
            assert.strictEqual(x.type, 'button');
            assert.ok(/^Expand image: /.test(x.label), x.label);
            assert.strictEqual(x.cursor, 'pointer');
            assert.strictEqual(x.src, IMGS[i]);
        });
        assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.cs-gallery img').length), 3);
    });

    for (let i = 0; i < 3; i++) {
        await test(label + ': ' + (mobile ? 'tapping' : 'clicking') + ' image ' + (i + 1) + ' opens it full-size, centered, above overlays', async () => {
            const thumbs = await page.$$('.cs-gallery .cs-thumb');
            if (mobile) await thumbs[i].tap(); else await thumbs[i].click();
            await sleep(250);
            const s = await lbState(page);
            assert.ok(s.open, 'lightbox open');
            assert.strictEqual(s.src, IMGS[i]);
            assert.ok(Number(s.z) >= 2147483000, 'z-index ' + s.z);
            assert.ok(s.natural > 0, 'image loaded');
            assert.ok(s.w <= s.vw * 0.94 + 1 && s.h <= s.vh * 0.88 + 1, 'fits ' + JSON.stringify(s));
            assert.ok(Math.abs(s.cx - s.vw / 2) < 3, 'centered x ' + s.cx + ' vs ' + s.vw / 2);
            assert.ok(s.w > s.vw * 0.5, 'shown large: ' + s.w);
            assert.strictEqual(s.bodyOverflow, 'hidden', 'background scroll locked');
            await page.keyboard.press('Escape');
            await sleep(150);
            const c = await lbState(page);
            assert.ok(!c.open, 'Escape closes');
            // body is overflow:hidden app-wide; the lock is set inline while open.
            assert.strictEqual(await page.evaluate(() => document.body.style.overflow + '|' + document.documentElement.style.overflow), '|', 'scroll lock released');
        });
    }

    await test(label + ': keyboard Enter and Space on a focused thumbnail open the lightbox', async () => {
        for (const key of ['Enter', ' ']) {
            await page.evaluate(() => document.querySelectorAll('.cs-gallery .cs-thumb')[1].focus());
            await page.keyboard.press(key);
            await sleep(200);
            const s = await lbState(page);
            assert.ok(s.open && s.src === IMGS[1], key + ' opens: ' + JSON.stringify(s));
            assert.ok(/cs-lb-close/.test(s.active), 'focus moves to close button: ' + s.active);
            await page.keyboard.press('Escape');
            await sleep(150);
            assert.ok(!(await lbState(page)).open);
            const back = await page.evaluate(() => document.activeElement && document.activeElement.className);
            assert.ok(/cs-thumb/.test(back), 'focus returns to thumbnail: ' + back);
        }
    });

    await test(label + ': next/prev buttons cycle through all 3 images and wrap around', async () => {
        const thumbs = await page.$$('.cs-gallery .cs-thumb');
        if (mobile) await thumbs[2].tap(); else await thumbs[2].click();
        await sleep(200);
        assert.strictEqual((await lbState(page)).src, IMGS[2]);
        const seq = [];
        for (let k = 0; k < 3; k++) { await page.click('#csLightbox .cs-lb-next'); await sleep(120); seq.push((await lbState(page)).src); }
        assert.deepStrictEqual(seq, [IMGS[0], IMGS[1], IMGS[2]]);
        const back = [];
        for (let k = 0; k < 3; k++) { await page.click('#csLightbox .cs-lb-prev'); await sleep(120); back.push((await lbState(page)).src); }
        assert.deepStrictEqual(back, [IMGS[1], IMGS[0], IMGS[2]]);
        assert.ok((await lbState(page)).open, 'still open while cycling');
    });

    await test(label + ': Left/Right arrow keys cycle images', async () => {
        await page.keyboard.press('ArrowRight');
        await sleep(120);
        assert.strictEqual((await lbState(page)).src, IMGS[0]);
        await page.keyboard.press('ArrowLeft');
        await sleep(120);
        assert.strictEqual((await lbState(page)).src, IMGS[2]);
        await page.keyboard.press('ArrowLeft');
        await sleep(120);
        assert.strictEqual((await lbState(page)).src, IMGS[1]);
    });

    await test(label + ': close button closes; Escape does not also close the Citadel hub behind it', async () => {
        const hubBefore = await hubOpen(page);
        await page.click('#csLightbox .cs-lb-close');
        await sleep(150);
        assert.ok(!(await lbState(page)).open, 'closed by button');
        const thumbs = await page.$$('.cs-gallery .cs-thumb');
        if (mobile) await thumbs[0].tap(); else await thumbs[0].click();
        await sleep(200);
        await page.keyboard.press('Escape');
        await sleep(250);
        assert.ok(!(await lbState(page)).open, 'closed by Escape');
        assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.cs-gallery .cs-thumb').length), 3, 'Citadel tab still rendered');
        if (hubBefore) assert.ok(await hubOpen(page), 'hub stays open after Escape closed only the lightbox');
    });

    await test(label + ': tapping the backdrop closes; tapping the image itself does not', async () => {
        const thumbs = await page.$$('.cs-gallery .cs-thumb');
        if (mobile) await thumbs[1].tap(); else await thumbs[1].click();
        await sleep(200);
        const s = await lbState(page);
        assert.ok(s.open);
        if (mobile) await page.touchscreen.tap(s.cx, s.cy); else await page.mouse.click(s.cx, s.cy);
        await sleep(150);
        assert.ok((await lbState(page)).open, 'image tap keeps it open');
        const x = Math.round(s.vw / 2), y = 6; // top strip of backdrop, clear of the prev/next buttons
        if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
        await sleep(150);
        assert.ok(!(await lbState(page)).open, 'backdrop tap closes');
    });

    await test(label + ': no page errors from the lightbox', async () => {
        const bad = errors.filter((e) => /cs|lightbox|Lightbox/i.test(e));
        assert.deepStrictEqual(bad, []);
    });
    await page.close();
}

(async () => {
    await test('static: citadel-spark.js wires the gallery to the lightbox; index.html = 404.html', async () => {
        const js = read('citadel-spark.js');
        assert.ok(js.includes("b.className = 'cs-thumb'" ) || js.includes("'button', 'cs-thumb'"));
        assert.ok(js.includes("lb.id = 'csLightbox'"));
        assert.strictEqual(read('index.html'), read('404.html'));
        assert.ok(!/citadel-spark\.js/.test(read('build.sh')), 'citadel-spark.js is not bundled');
    });
    const pp = loadPuppeteer();
    const server = await startServer();
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await pp.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p)), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
        await runViewport(browser, base, 'desktop 1280x800', { width: 1280, height: 800 }, false);
        await runViewport(browser, base, 'mobile 390x844', { width: 390, height: 844 }, true);
    } finally {
        await browser.close();
        server.close();
    }
    console.log('\nCitadel Spark lightbox: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
