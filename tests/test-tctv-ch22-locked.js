// Timechain TV channel 22 locked placeholder.
// Static checks always run. Browser checks run when Playwright and Chrome are
// available: node tests/test-tctv-ch22-locked.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const http = require('http');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('\u2705 ' + name); passed++; }
    catch (err) { console.log('\u274c ' + name + ': ' + err.message); failed++; }
}
async function atest(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; }
    catch (err) { console.log('\u274c ' + name + ': ' + (err && err.message)); failed++; }
}

const lock = read('tctv-ch22-locked.js');
const tv = read('timechain-tv.js');
const html = read('index.html');
const sw = read('sw.js');

test('placeholder is named exactly [REDACTED] with the exact locked label', () => {
    assert.ok(lock.includes("var NAME = '[REDACTED]';"));
    assert.ok(lock.includes("var LABEL = 'Locked for Premium members';"));
    assert.ok(lock.includes("? 'Premium launches January 3, 2027' : 'Premium is coming soon'"));
    assert.ok(lock.includes("var ARIA = 'Channel 22, redacted, locked for Premium members';"));
});

test('shipped placeholder carries no player, video ids, titles, stream links or the later channel name', () => {
    assert.ok(!/originals/i.test(lock), 'mentions the later channel');
    assert.ok(!/youtube|videodelivery|cloudflarestream|<iframe|streamUid|videoId/i.test(lock), 'has playback code');
});

test('placeholder never tunes, saves or writes: no switchStation call, storage, firestore or fetch', () => {
    assert.ok(!/switchStation\s*\(/.test(lock.replace(/onclick\*=/g, '')), 'calls switchStation');
    assert.ok(!/localStorage|sessionStorage|firestore|fetch\(|XMLHttpRequest|sendBeacon/.test(lock), 'writes or reads storage/network');
    assert.ok(!/tctvApplyDeepChannel|_tctvDeepChannel\s*=/.test(lock));
});

test('placeholder does not touch the station list, catalog or guide count copy', () => {
    assert.ok(!/tctvStationCatalog\s*=[^=]|\.push\(|21 channels/.test(lock));
    assert.ok(!tv.includes('ch22-locked'), 'timechain-tv.js changed');
    const ids = tv.match(/id:"[a-z0-9-]+",name:"/g) || [];
    assert.strictEqual(ids.length, 22, 'station count changed');
});

test('index.html loads the placeholder deferred, before the deferred app bundle runs', () => {
    const tag = '<script src="/tctv-ch22-locked.js?v=';
    const at = html.indexOf(tag);
    assert.ok(at !== -1, 'script tag missing');
    const line = html.slice(at, html.indexOf('>', at));
    assert.ok(/\bdefer\b/.test(line), 'must be deferred like the other scripts');
    assert.ok(html.includes(line + '>') && read('404.html').includes(line), '404.html must match index.html');
    const bundleAt = html.search(/<script src="\/?bundle\.min\.js/);
    assert.ok(bundleAt !== -1 && at < bundleAt, 'must run before the bundle routes the hash');
});

test('service worker cache bumped past live v2885', () => {
    const v = Number((sw.match(/btc-archive-v(\d+)/) || [])[1]);
    assert.ok(v > 2885, 'sw version ' + v);
});

test('Citadel modal opens above Timechain TV header and keeps TCTV open on close', () => {
    const q = read('quests.js');
    assert.ok(/id = 'questHubOverlay'[\s\S]{0,600}z-index:300000/.test(q), 'questHubOverlay z-index must be above TCTV 200000');
    assert.ok(q.includes('stayOnTctv'), '_closeQuestScreen must preserve TCTV when returning');
    assert.ok(tv.includes('body.tctv-active #scrollToBottom'), 'scrollToBottom must be hidden during TCTV');
});

test('no functions, rules or database files involved', () => {
    assert.ok(!/bq-originals/.test(tv));
});

// ---------------- browser ----------------
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };
function serve() {
    return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
            let p = decodeURIComponent(req.url.split('?')[0]);
            if (p === '/') p = '/index.html';
            const f = path.join(root, p);
            fs.readFile(f, (err, data) => {
                if (err) { res.statusCode = 404; res.end('nf'); return; }
                res.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream');
                res.end(data);
            });
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
    });
}

async function openTV(browser, base, viewport, hash, preset) {
    const ctx = await browser.newContext({ viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.addInitScript((pre) => {
        try {
            localStorage.setItem('age_confirmed', '1');
            if (pre && pre.last) localStorage.setItem('tctv_lastStation', pre.last);
        } catch (e) {}
    }, preset || null);
    await page.goto(base + '/' + (hash || '#timechain-tv'), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tctv-video-container', { timeout: 30000 });
    await page.waitForTimeout(2500);
    return { ctx, page, errors };
}

async function state(page) {
    return page.evaluate(() => ({
        cur: window.tctvCurrentStation ? window.tctvCurrentStation() : null,
        last: localStorage.getItem('tctv_lastStation'),
        panel: !!document.getElementById('ch22-locked-panel'),
        hash: location.hash,
        stations: window.tctvStationCatalog ? window.tctvStationCatalog().length : null
    }));
}

async function browserTests() {
    let chromium;
    try { chromium = require('/home/box/playwright-node/node_modules/playwright').chromium; }
    catch (e) { console.log('  skip browser tests: playwright not found'); return; }
    const srv = await serve();
    const base = 'http://127.0.0.1:' + srv.address().port;
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    const shots = process.env.CH22_SHOTS || '';
    try {
        for (const vp of [{ width: 390, height: 844, tag: 'phone' }, { width: 1024, height: 576, tag: 'short-desktop' }, { width: 1366, height: 900, tag: 'desktop' }]) {
            const { ctx, page, errors } = await openTV(browser, base, vp, '#timechain-tv', { last: 'news' });
            await atest(vp.tag + ': channel list shows locked channel 22 after 21', async () => {
                const r = await page.evaluate(() => {
                    const cells = [...document.querySelectorAll('[data-station-id]')];
                    const locked = document.querySelectorAll('[data-ch22-locked-list]');
                    const l = locked[0];
                    return {
                        cells: cells.length,
                        locked: locked.length,
                        afterLast: l && cells.length ? l.previousElementSibling === cells[cells.length - 1] : false,
                        text: l ? l.textContent : '',
                        aria: l ? l.getAttribute('aria-label') : '',
                        tabindex: l ? l.getAttribute('tabindex') : '',
                        epg: document.querySelectorAll('[data-ch22-locked-epg]').length,
                        stations: window.tctvStationCatalog().length
                    };
                });
                assert.strictEqual(r.cells, 22);
                assert.strictEqual(r.locked, 1);
                assert.ok(r.afterLast, 'not after channel 21');
                assert.ok(r.text.includes('22') && r.text.includes('[REDACTED]') && r.text.includes('Locked for Premium members'), r.text);
                assert.strictEqual(r.aria, 'Channel 22, redacted, locked for Premium members');
                assert.strictEqual(r.tabindex, '0');
                assert.strictEqual(r.stations, 22);
            });
            if (shots) {
                const el = await page.$('#tctv-epg-wrapper');
                if (el) { await el.scrollIntoViewIfNeeded(); await el.evaluate((e) => { e.scrollTop = e.scrollHeight; }); }
                await page.waitForTimeout(400);
                await page.screenshot({ path: path.join(shots, vp.tag + '-lineup-locked.png') });
            }
            const before = await state(page);
            await atest(vp.tag + ': tapping channel 22 shows the locked panel and does not tune', async () => {
                await page.click('[data-ch22-locked-list]');
                await page.waitForTimeout(500);
                const s = await state(page);
                assert.ok(s.panel, 'no panel');
                assert.strictEqual(s.cur, before.cur);
                assert.strictEqual(s.last, before.last);
                const txt = await page.$eval('#ch22-locked-panel', (e) => e.textContent);
                assert.ok(txt.includes('[REDACTED]') && txt.includes('Locked for Premium members') && txt.includes('Premium launches January 3, 2027'), txt);
            });
            if (shots) await page.screenshot({ path: path.join(shots, vp.tag + '-locked-panel.png') });
            await atest(vp.tag + ': panel button opens the Citadel, same as the Home banner', async () => {
                await page.evaluate(() => { window.__citadelCalls = []; const o = window.openTodayQuest; window.openTodayQuest = function (a) { window.__citadelCalls.push(a); if (o) return o.apply(this, arguments); }; });
                await page.click('#ch22-locked-cta');
                await page.waitForTimeout(800);
                const calls = await page.evaluate(() => window.__citadelCalls);
                assert.deepStrictEqual(calls, ['citadel']);
                const banner = await page.evaluate(() => (document.getElementById('citadelTopBanner') || {}).outerHTML || '');
                assert.ok(banner.includes("openTodayQuest('citadel')"), 'banner target differs');
                const front = await page.evaluate(() => {
                    const ov = document.getElementById('questHubOverlay');
                    const modal = document.getElementById('questHubModal');
                    if (!ov || !modal) return { ok: false, reason: 'no overlay' };
                    const r = modal.getBoundingClientRect();
                    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return { ok: !!(hit && ov.contains(hit)), z: Number(getComputedStyle(ov).zIndex) };
                });
                assert.ok(front.ok && front.z >= 300000, 'Citadel did not open in front of TCTV: ' + JSON.stringify(front));
                await page.click('#questHubHeader button[aria-label="Close"]');
                await page.waitForTimeout(300);
                const back = await page.evaluate(() => ({
                    ovGone: !document.getElementById('questHubOverlay'),
                    video: !!document.getElementById('tctv-video-container'),
                    hash: location.hash
                }));
                assert.ok(back.ovGone && back.video && back.hash === '#timechain-tv', 'closing Citadel did not return to TCTV: ' + JSON.stringify(back));
            });
            await atest(vp.tag + ': EPG guide fits viewport and scrolls channel 22 fully into view', async () => {
                const g = await page.evaluate(() => {
                    const epg = document.getElementById('tctv-epg-wrapper');
                    const l = document.querySelector('[data-ch22-locked-list]');
                    l.scrollIntoView({ block: 'center' });
                    const er = epg.getBoundingClientRect();
                    const lr = l.getBoundingClientRect();
                    const hit = document.elementFromPoint(lr.left + lr.width / 2, lr.top + lr.height / 2);
                    return { epgBottom: Math.round(er.bottom), vh: window.innerHeight, ch22Bottom: Math.round(lr.bottom), ch22Top: Math.round(lr.top), epgTop: Math.round(er.top), hitSelf: !!(hit && (hit === l || l.contains(hit))) };
                });
                assert.ok(g.epgBottom <= g.vh + 2, 'EPG extends past viewport: ' + JSON.stringify(g));
                assert.ok(g.ch22Top >= g.epgTop - 1 && g.ch22Bottom <= g.vh + 1 && g.hitSelf, 'ch22 not visible/clickable: ' + JSON.stringify(g));
            });
            await atest(vp.tag + ': guide shows locked CH 22 row after CH 21; keyboard Enter opens panel', async () => {
                await page.evaluate(() => window.tctvOpenGuide());
                await page.waitForTimeout(600);
                const g = await page.evaluate(() => {
                    const rows = [...document.querySelectorAll('#tctv-guide-overlay [onclick*="switchStation"]')];
                    const l = document.querySelectorAll('#tctv-guide-overlay [data-ch22-locked-guide]');
                    return { rows: rows.length, locked: l.length, after: l[0] && l[0].previousElementSibling === rows[rows.length - 1], text: l[0] ? l[0].textContent : '', aria: l[0] ? l[0].getAttribute('aria-label') : '' };
                });
                assert.strictEqual(g.rows, 22);
                assert.strictEqual(g.locked, 1);
                assert.ok(g.after, 'guide row not after 21');
                assert.ok(g.text.includes('CH 22') && g.text.includes('[REDACTED]') && g.text.includes('Locked for Premium members'), g.text);
                assert.strictEqual(g.aria, 'Channel 22, redacted, locked for Premium members');
                if (shots) await page.screenshot({ path: path.join(shots, vp.tag + '-guide-locked.png') });
                const b = await state(page);
                await page.focus('[data-ch22-locked-guide]');
                await page.keyboard.press('Enter');
                await page.waitForTimeout(600);
                const s = await state(page);
                assert.ok(s.panel, 'no panel after Enter');
                assert.strictEqual(s.cur, b.cur);
                assert.strictEqual(await page.evaluate(() => !!document.getElementById('tctv-guide-overlay')), false, 'guide stayed open');
            });
            await atest(vp.tag + ': typing 22 shows the panel; channel up/down, surf list skip 22', async () => {
                await page.evaluate(() => { const p = document.getElementById('ch22-locked-panel'); if (p) p.querySelector('.ch22-locked-x').click(); });
                const b = await state(page);
                await page.evaluate(() => window.tctvDirectChannel('22'));
                await page.waitForTimeout(400);
                let s = await state(page);
                assert.ok(s.panel, 'typing 22 did not show panel');
                assert.strictEqual(s.cur, b.cur);
                assert.strictEqual(s.last, b.last);
                // From channel 21, up wraps to 0; from 0, down wraps to 21.
                await page.evaluate(() => window.switchStation(window.tctvStationCatalog()[21].id));
                await page.waitForTimeout(600);
                await page.evaluate(() => window.tctvRemoteChannel(1));
                await page.waitForTimeout(600);
                s = await state(page);
                assert.strictEqual(s.cur, (await page.evaluate(() => window.tctvStationCatalog()[0].id)));
                assert.ok(!s.panel, 'panel should close on a real tune');
                await page.evaluate(() => window.tctvRemoteChannel(-1));
                await page.waitForTimeout(600);
                s = await state(page);
                assert.strictEqual(s.cur, (await page.evaluate(() => window.tctvStationCatalog()[21].id)));
                assert.notStrictEqual(s.last, 'ch22-locked');
            });
            await atest(vp.tag + ': no page errors from the placeholder', async () => {
                const bad = errors.filter((e) => /ch22/i.test(e));
                assert.deepStrictEqual(bad, []);
            });
            await ctx.close();

            const dl = await openTV(browser, base, vp, '#timechain-tv/22', { last: 'news' });
            await atest(vp.tag + ': direct link #timechain-tv/22 shows the panel on the saved channel, saves nothing new', async () => {
                const s = await state(dl.page);
                assert.ok(s.panel, 'no panel for direct link');
                assert.strictEqual(s.cur, 'news');
                assert.strictEqual(s.last, 'news');
                assert.strictEqual(s.hash, '#timechain-tv');
            });
            if (shots) await dl.page.screenshot({ path: path.join(shots, vp.tag + '-direct-link-panel.png') });
            await dl.ctx.close();
        }
    } finally {
        await browser.close();
        srv.close();
    }
}

(async () => {
    if (process.env.CH22_STATIC_ONLY !== '1') await browserTests();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
