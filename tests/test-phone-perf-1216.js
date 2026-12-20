// Phone perf fixes 12/16: small phone logo, early Sign up tap, featured logos, invite observer, #chat lazy hold.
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
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function loadPlaywright() {
    try { return require('playwright'); } catch (e) {}
    try { return require('playwright-core'); } catch (e2) {}
    const bundled = 'playwright-core';
    if (fs.existsSync(bundled)) return require(bundled);
    return null;
}
function startServer() {
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            if (urlPath === '/') urlPath = '/index.html';
            const file = path.normalize(path.join(root, urlPath));
            fs.readFile(file, (err, data) => {
                if (err) { res.writeHead(404); res.end('missing'); return; }
                res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
                res.end(data);
            });
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

(async function () {
    const index = read('index.html');
    await test('index.html and 404.html stay identical', () => assert.strictEqual(index, read('404.html')));

    // Fix 2
    await test('phone logo uses the small 144px asset; wide logo keeps the original', () => {
        const rails = read('desktop-rails.js');
        assert.ok(rails.includes('src="/603btc-logo-144.png"'));
        assert.ok(rails.includes('src="/603btc-logo.png"'));
        const b = fs.readFileSync(path.join(root, '603btc-logo-144.png'));
        assert.strictEqual(b.readUInt32BE(16), 144);
        assert.strictEqual(b.readUInt32BE(20), 144);
        assert.ok(b.length < 20000, 'small logo is ' + b.length + ' bytes');
    });

    // Fix 3 markup
    await test('Sign up button routes an early tap through the inline stub', () => {
        assert.ok(index.includes('id="homeGuestCta" class="home-guest-cta" onclick="if(window._bqGuestSignupTap)window._bqGuestSignupTap();else showUsernamePrompt()"'));
        const stubAt = index.indexOf('window._bqGuestSignupTap = function');
        const rankingAt = index.indexOf('<script src="/ranking.js');
        assert.ok(stubAt > 0 && stubAt < rankingAt, 'stub is inline before ranking.js');
    });

    // Fix 4 markup
    await test('featured logos are data-src and load through the section observer', () => {
        const sec = index.slice(index.indexOf('id="featuredOnSection"'), index.indexOf('id="featuredOnMini"'));
        for (const f of ['pleb-underground-logo.webp', 'stackchain-magazine-logo.jpg', 'bitcoin-today-logo.webp', 'crucible-logo.jpg']) {
            assert.ok(sec.includes('data-src="/' + f + '"'), f);
            assert.ok(!sec.includes(' src="/' + f + '"'), f + ' still eager');
        }
        assert.ok(sec.includes("io.observe(document.getElementById('featuredOnSection'))"));
    });

    // Fix 5
    await test('invite observer ignores unrelated body mutations but keeps popup ones', () => {
        const t = read('tickets.js');
        const start = t.indexOf('var popupSel =');
        assert.ok(start > 0);
        const src = t.slice(start, t.indexOf('new MutationObserver(function(records)', start));
        const fakeDoc = { body: {}, documentElement: {}, getElementById: () => null };
        const api = new Function('document', src + '; return { inviteMutationMatters: inviteMutationMatters };')(fakeDoc);
        const el = (props, closest) => Object.assign({ nodeType: 1, className: '', id: '', matches: function (sel) { return /modal|overlay|dialog|lightbox|leaderboard|popup/.test(this.className + ' ' + this.id); }, querySelector: () => null, parentElement: { closest: () => closest || null } }, props);
        assert.strictEqual(api.inviteMutationMatters({ type: 'childList', addedNodes: [el({ className: 'chat-msg' })], removedNodes: [] }), false);
        assert.strictEqual(api.inviteMutationMatters({ type: 'attributes', attributeName: 'class', target: el({ className: 'tick' }), oldValue: 'tock' }), false);
        assert.strictEqual(api.inviteMutationMatters({ type: 'childList', addedNodes: [el({ matches: (s) => s.includes('modal') })], removedNodes: [] }), true);
        assert.strictEqual(api.inviteMutationMatters({ type: 'attributes', attributeName: 'class', target: el({ className: 'username-modal open' }), oldValue: 'username-modal' }), true);
        assert.strictEqual(api.inviteMutationMatters({ type: 'attributes', attributeName: 'hidden', target: el({}) }), true);
        assert.strictEqual(api.inviteMutationMatters({ type: 'attributes', attributeName: 'class', target: el({ className: 'sheet open' }), oldValue: 'sheet' }), true);
    });

    // Chat hold markup
    await test('#chat lazy hold covers quests, nacho-qa and timechain-tv and leaves reCAPTCHA alone', () => {
        assert.ok(index.includes('function _isChatHeld(src) { return /^(quests|nacho-qa|timechain-tv)\\.js/.test(src); }'));
        assert.ok(!/recaptcha/i.test(index.slice(index.indexOf('#chat deep link: hold back'), index.indexOf('function _next()', index.indexOf('#chat deep link: hold back')))));
    });

    const pw = loadPlaywright();
    if (!pw) { console.log('SKIP: Playwright not installed, browser checks skipped'); }
    else {
        const server = await startServer();
        const base = 'http://127.0.0.1:' + server.address().port;
        const browser = await pw.chromium.launch({ executablePath: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find(p => fs.existsSync(p)), headless: true, args: ['--no-sandbox'] });
        async function phone(opts) {
            const ctx = await browser.newContext({ viewport: { width: 412, height: 823 }, hasTouch: true, isMobile: true });
            const page = await ctx.newPage();
            await page.addInitScript(() => { localStorage.setItem('btc_intro_seen', '1'); localStorage.setItem('btc_onboarding_done', '1'); });
            if (opts && opts.holdRanking) {
                let release;
                const gate = new Promise(r => { release = r; });
                await page.route(/\/ranking\.js/, async (route) => { await gate; route.continue(); });
                page._release = release;
            }
            page._reqs = [];
            page.on('request', r => page._reqs.push(r.url()));
            return page;
        }
        const btn = '#homeGuestCta';
        const modalOpen = (page) => page.evaluate(() => { const m = document.getElementById('usernameModal'); return !!m && getComputedStyle(m).display !== 'none'; });

        await test('Sign up: immediate open when showUsernamePrompt already exists', async () => {
            const page = await phone();
            await page.goto(base + '/', { waitUntil: 'load' });
            await page.waitForFunction(() => typeof window.showUsernamePrompt === 'function', null, { timeout: 30000 });
            await page.evaluate(() => { window.__calls = 0; const o = window.showUsernamePrompt; window.showUsernamePrompt = function () { window.__calls++; return o.apply(this, arguments); }; });
            await page.click(btn);
            await page.waitForTimeout(300);
            assert.strictEqual(await page.evaluate(() => window.__calls), 1);
            assert.ok(await modalOpen(page), 'modal open');
            assert.notStrictEqual((await page.textContent(btn)).trim(), 'Opening sign-up…');
            await page.context().close();
        });

        await test('Sign up: early tap shows "Opening sign-up…" then opens once ranking.js is ready', async () => {
            const page = await phone({ holdRanking: true });
            await page.goto(base + '/', { waitUntil: 'commit' });
            await page.waitForSelector(btn, { state: 'attached' });
            assert.strictEqual(await page.evaluate(() => typeof window.showUsernamePrompt), 'undefined');
            const label = (await page.textContent(btn)).trim();
            await page.$eval(btn, b => b.click());
            await page.$eval(btn, b => b.click());
            assert.strictEqual((await page.textContent(btn)).trim(), 'Opening sign-up…');
            assert.ok(!(await modalOpen(page)), 'modal not opened early');
            await page.evaluate(() => { window.__calls = 0; });
            page._release();
            await page.waitForFunction(() => { const m = document.getElementById('usernameModal'); return typeof window.showUsernamePrompt === 'function' && m && getComputedStyle(m).display !== 'none'; }, null, { timeout: 30000 });
            assert.strictEqual((await page.textContent(btn)).trim(), label);
            await page.context().close();
        });

        await test('Sign up: button resets if sign-up has not opened after about 15 s', async () => {
            const page = await phone({ holdRanking: true });
            await page.goto(base + '/', { waitUntil: 'commit' });
            await page.waitForSelector(btn, { state: 'attached' });
            const label = (await page.textContent(btn)).trim();
                        await page.$eval(btn, b => b.click());
            assert.strictEqual((await page.textContent(btn)).trim(), 'Opening sign-up…');
            await page.waitForTimeout(15500);
            assert.strictEqual((await page.textContent(btn)).trim(), label, 'label restored');
            await page.$eval(btn, b => b.click());
            assert.strictEqual((await page.textContent(btn)).trim(), 'Opening sign-up…', 'tap works again');
            page._release();
            await page.context().close();
        });

        await test('featured logos are not requested on a phone Home load, and load when shown', async () => {
            const page = await phone();
            await page.goto(base + '/', { waitUntil: 'load' });
            await page.waitForTimeout(2500);
            const logos = /pleb-underground-logo|stackchain-magazine-logo|bitcoin-today-logo|crucible-logo/;
            assert.ok(!page._reqs.some(u => logos.test(u)), 'logos requested: ' + page._reqs.filter(u => logos.test(u)));
            await page.click('#homeMoreToggle');
            await page.evaluate(() => { const f = document.getElementById('featuredOnFull'); if (f && f.style.display === 'none') f.style.display = ''; document.getElementById('featuredOnSection').scrollIntoView(); });
            await page.waitForFunction(() => !document.querySelector('#featuredOnSection img[data-src]'), null, { timeout: 5000 });
            await page.context().close();
        });

        await test('#chat load holds quests, nacho-qa and timechain-tv until after chat, and a normal load does not', async () => {
            const heavy = /\/(quests|nacho-qa|timechain-tv)\.js/;
            const chat = await phone();
            await chat.goto(base + '/#chat', { waitUntil: 'domcontentloaded' });
            await chat.waitForTimeout(6000);
            const early = chat._reqs.filter(u => heavy.test(u));
            const loadedAt = await chat.evaluate(() => performance.timing.loadEventEnd ? performance.timing.loadEventEnd - performance.timing.navigationStart : -1);
            console.log('   #chat: heavy scripts requested within 6 s: ' + early.length + ', load at ' + loadedAt + ' ms');
            await chat.evaluate(() => { location.hash = '#home'; });
            await chat.waitForFunction(() => ['quests.js', 'nacho-qa.js', 'timechain-tv.js'].every(n => document.querySelector('script[src*="' + n + '"]')), null, { timeout: 10000 });
            await chat.context().close();
            const held = await phone();
            const cdp = await held.context().newCDPSession(held);
            await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1638.4 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
            await held.goto(base + '/#chat', { waitUntil: 'commit' });
            await held.waitForTimeout(9000);
            const before = held._reqs.filter(u => heavy.test(u));
            assert.deepStrictEqual(before, [], 'held on throttled #chat: ' + before);
            await held.evaluate(() => { location.hash = '#home'; });
            await held.waitForTimeout(4000);
            const names = ['quests.js', 'nacho-qa.js', 'timechain-tv.js'].filter(n => held._reqs.some(u => u.includes('/' + n)));
            assert.strictEqual(names.length, 3, 'released after leaving #chat: ' + names);
            await held.context().close();
            const home = await phone();
            await home.goto(base + '/', { waitUntil: 'load' });
            await home.waitForTimeout(5000);
            assert.ok(home._reqs.some(u => /quests\.js/.test(u)), 'quests loads normally on Home');
            await home.context().close();
        });
        await browser.close();
        server.close();
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
