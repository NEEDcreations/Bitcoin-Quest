#!/usr/bin/env node
// Top 5 Premium perks (+ AND MORE!) on the Citadel top banner at the top of Home.
// Markup checks, then headless Chrome (Playwright) at desktop 1440x900 and mobile 390x844 (+ 360x740).
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const root = path.join(__dirname, '..');
const SHOT_DIR = process.env.BQ_SHOT_DIR || '/workspace/private/tiny-rufus';
let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}
const pages = ['index.html', '404.html'].map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]);
const PERKS = [
    "A higher rewards limit.",
    "The bigger Citadel parts: the Keep, the Lightning Turret and the Vault. Building opens later.",
    "100 Embers every month for Nook cosmetics.",
    "2 streak freezes a month.",
    "Premium flair and supporter badges.",
    "Private PvP rooms. Paying never changes who wins a battle.",
    "Timechain TV background audio: keep listening to Bitcoin Quest Originals when you switch apps or lock your screen.",
    "Epoch Passes: seasonal cosmetics and Embers.",
    "Go ad-free with Premium."
];

function bannerBlock(h) {
    const start = h.indexOf('<button type="button" id="citadelTopBanner"');
    assert.ok(start > 0, 'banner button present');
    return h.slice(start, h.indexOf('</button>', start));
}
function perkTexts(block) {
    const a = block.indexOf('id="citadelTopBannerPerks"');
    assert.ok(a > 0, 'perks list present');
    const list = block.slice(a);
    // Each item runs to its own closing </span>, allowing nested tags such as <wbr> and the decorative lock <span>.
    const out = [];
    const open = /<span role="listitem"[^>]*>/g;
    let m;
    while ((m = open.exec(list))) {
        let depth = 1;
        const tag = /<(\/?)span\b[^>]*>/g;
        tag.lastIndex = m.index + m[0].length;
        let t, end = -1;
        while ((t = tag.exec(list))) { depth += t[1] ? -1 : 1; if (depth === 0) { end = t.index; break; } }
        if (end < 0) break;
        out.push(list.slice(m.index + m[0].length, end).replace(/<wbr\s*\/?>/gi, '').replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
        open.lastIndex = end;
    }
    return out;
}

(async function () {
    for (const [f, h] of pages) {
        await test(f + ': perks sit inside #citadelTopBanner, under the Citadel copy', () => {
            const b = bannerBlock(h);
            assert.ok(b.includes('id="citadelTopBannerPerks"'));
            assert.ok(b.indexOf('class="ctb-sub"') < b.indexOf('id="citadelTopBannerPerks"'), 'perks after the Jan 3 cue');
            assert.ok(b.includes('class="ctb-title">Citadel Spark<') && b.includes('class="ctb-status">Coming soon<'), 'Citadel Spark title and Coming soon kept');
        });
        await test(f + ': leads with a higher rewards limit', () => {
            assert.strictEqual(perkTexts(bannerBlock(h))[0], PERKS[0]);
        });
        await test(f + ': shows the 9 What Premium includes lines in order', () => {
            assert.deepStrictEqual(perkTexts(bannerBlock(h)), PERKS);
        });
        await test(f + ': 9 items, no Channel 22 line and no AND MORE!, footer under the list', () => {
            const t = perkTexts(bannerBlock(h));
            assert.strictEqual(t.length, 9, JSON.stringify(t));
            assert.ok(!t.some((x) => /AND MORE|Channel 22/i.test(x)));
            assert.ok(bannerBlock(h).includes('id="citadelTopBannerIncludesFoot">Learning, quests, trivia and lesson parts stay free for everyone.</span>'));
        });
        await test(f + ': excludes the five unbuilt perks, the Nacho line and unconfirmed branch perks', () => {
            const b = bannerBlock(h);
            for (const bad of [/orange\s*tix/i, /pool fee/i, /chat limit/i, /compute games/i, /research page/i, /username change/i, /faction change/i, /roadmap/i, /nacho/i, /10% off/i]) {
                assert.ok(!bad.test(b), 'unexpected perk: ' + bad);
            }
        });
        await test(f + ': perks use spans (valid inside a button) and cohesive banner styling kept', () => {
            const b = bannerBlock(h);
            assert.ok(!/<ul|<li|<button(?![^>]*id="citadelTopBanner")|<a\s/i.test(b.slice(7)), 'no nested interactive or list elements');
            assert.ok(h.includes('#citadelTopBanner.citadel-top-banner { display:flex;'));
            assert.ok(h.includes('#citadelTopBanner .ctb-perks { display:flex; flex-wrap:wrap;'));
        });
        await test(f + ': no SW or ?v= pin changes needed (banner is inline HTML/CSS)', () => {
            assert.ok(!/citadelTopBannerPerks/.test(fs.readFileSync(path.join(root, 'sw.js'), 'utf8')));
        });
    }
    await test('index.html and 404.html identical', () => assert.strictEqual(pages[0][1], pages[1][1]));

    function loadPlaywright() {
        try { return require('playwright'); } catch (e) {}
        try { return require('playwright-core'); } catch (e2) {}
        return null;
    }
    const pw = loadPlaywright();
    if (!pw) { console.log('FAIL Playwright not available for headless Chrome checks'); failed++; }
    else {
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
        const server = await new Promise((resolve) => {
            const s = http.createServer((req, res) => {
                let u = decodeURIComponent((req.url || '/').split('?')[0]);
                if (u === '/') u = '/index.html';
                fs.readFile(path.normalize(path.join(root, u)), (err, data) => {
                    if (err) { res.writeHead(404); res.end('missing'); return; }
                    res.writeHead(200, { 'Content-Type': types[path.extname(u)] || 'application/octet-stream' });
                    res.end(data);
                });
            });
            s.listen(0, '127.0.0.1', () => resolve(s));
        });
        const base = 'http://127.0.0.1:' + server.address().port;
        const exe = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));
        const browser = await pw.chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
        const views = [
            { name: 'desktop', width: 1440, height: 900, shot: 'premium-banner-desktop-1220.png' },
            { name: 'mobile', width: 390, height: 844, shot: 'premium-banner-mobile-1220.png', mobile: true },
            { name: 'small phone', width: 360, height: 740, shot: null, mobile: true },
        ];
        for (const v of views) {
            const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.mobile, isMobile: !!v.mobile });
            const page = await ctx.newPage();
            await page.addInitScript(() => { try { localStorage.setItem('btc_intro_seen', '1'); localStorage.setItem('btc_onboarding_done', '1'); } catch (e) {} });
            await page.goto(base + '/', { waitUntil: 'load', timeout: 60000 });
            await page.waitForSelector('#citadelTopBanner', { state: 'attached', timeout: 30000 });
            await page.waitForTimeout(2500);
            // Dismiss any first-visit overlay that covers Home, without clicking the banner itself.
            await page.evaluate(() => {
                for (const sel of ['#introOverlay', '#onboardingOverlay', '#termsOverlay', '#welcomeOverlay']) {
                    const el = document.querySelector(sel);
                    if (el) el.style.display = 'none';
                }
            });
            const m = await page.evaluate(() => {
                const b = document.getElementById('citadelTopBanner');
                const perks = document.getElementById('citadelTopBannerPerks');
                const r = b.getBoundingClientRect();
                const cs = getComputedStyle(b);
                const items = [...perks.querySelectorAll(':scope > span')].map((el) => {
                    const ir = el.getBoundingClientRect();
                    const ics = getComputedStyle(el);
                    return { text: el.textContent.trim(), w: ir.width, h: ir.height, left: ir.left, right: ir.right,
                        font: parseFloat(ics.fontSize), clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
                        visible: ics.visibility !== 'hidden' && ics.display !== 'none' && parseFloat(ics.opacity) > 0 };
                });
                const de = document.documentElement;
                return { display: cs.display, visibility: cs.visibility, rect: { x: r.x, y: r.y, w: r.width, h: r.height },
                    items, docScroll: de.scrollWidth, docClient: de.clientWidth, bodyScroll: document.body.scrollWidth,
                    bannerScroll: b.scrollWidth, bannerClient: b.clientWidth, perksScroll: perks.scrollWidth, perksClient: perks.clientWidth,
                    vw: window.innerWidth };
            });
            await test(v.name + ' ' + v.width + 'x' + v.height + ': #citadelTopBanner visible with non-zero box', () => {
                assert.notStrictEqual(m.display, 'none');
                assert.notStrictEqual(m.visibility, 'hidden');
                assert.ok(m.rect.w > 0 && m.rect.h > 0, JSON.stringify(m.rect));
            });
            await test(v.name + ' ' + v.width + 'x' + v.height + ': no horizontal overflow', () => {
                assert.ok(m.docScroll <= m.docClient, 'document ' + m.docScroll + ' > ' + m.docClient);
                assert.ok(m.bannerScroll <= m.bannerClient + 1, 'banner ' + m.bannerScroll + ' > ' + m.bannerClient);
                assert.ok(m.perksScroll <= m.perksClient + 1, 'perks ' + m.perksScroll + ' > ' + m.perksClient);
                assert.ok(m.rect.x >= 0 && m.rect.x + m.rect.w <= m.vw + 1, 'banner outside viewport ' + JSON.stringify(m.rect));
            });
            await test(v.name + ' ' + v.width + 'x' + v.height + ': 9 What Premium includes lines render, readable, not clipped', () => {
                assert.deepStrictEqual(m.items.map((i) => i.text.replace(/^\uD83D\uDD12\s*/, '')), PERKS);
                for (const i of m.items) {
                    assert.ok(i.visible && i.w > 0 && i.h > 0, i.text + ' not visible');
                    assert.ok(!i.clipped, i.text + ' clipped');
                    assert.ok(i.font >= 10, i.text + ' font ' + i.font);
                    assert.ok(i.left >= m.rect.x - 1 && i.right <= m.rect.x + m.rect.w + 1, i.text + ' outside banner');
                }
            });
            if (v.shot) {
                fs.mkdirSync(SHOT_DIR, { recursive: true });
                const out = path.join(SHOT_DIR, v.shot);
                await page.screenshot({ path: out, clip: { x: 0, y: 0, width: v.width, height: Math.min(v.height, Math.ceil(m.rect.y + m.rect.h + 260)) } });
                await test(v.name + ': screenshot saved ' + out, () => assert.ok(fs.statSync(out).size > 1000));
            }
            await ctx.close();
        }
        await browser.close();
        server.close();
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
