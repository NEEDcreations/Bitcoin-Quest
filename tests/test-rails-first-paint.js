#!/usr/bin/env node
// First paint of Home at 1280px and wider is the multi-column layout for
// signed-out and signed-in visitors, before desktop-rails.js runs.
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const PORT = 8877;
let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let p = decodeURIComponent(u.pathname);
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(root, p));
    if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('missing'); return; }
        const ext = path.extname(file);
        const type = ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(data);
    });
});

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

let nextId = 1;
const pending = new Map();
function send(ws, method, params, sessionId) {
    const id = nextId++;
    const msg = { id, method, params: params || {} };
    if (sessionId) msg.sessionId = sessionId;
    ws.send(JSON.stringify(msg));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('timeout ' + method));
        }, 20000);
        pending.set(id, { resolve: resolve, reject: reject, timer: timer });
    });
}
function takeWaiter(rawId) {
    if (typeof rawId !== 'number' || !Number.isInteger(rawId) || rawId < 1 || rawId >= nextId) return null;
    const waiter = pending.get(rawId);
    if (!waiter) return null;
    pending.delete(rawId);
    clearTimeout(waiter.timer);
    return waiter;
}
function onCdpMessage(raw) {
    let message;
    try { message = JSON.parse(String(raw || '')); } catch (e) { return; }
    const waiter = takeWaiter(message && message.id);
    if (!waiter) return;
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result || {});
}

const MEASURE = `(() => {
  const home = document.getElementById('home');
  const inner = document.querySelector('#home .home-inner');
  const left = document.getElementById('bqRailLeft');
  const right = document.getElementById('bqRailRight');
  const guest = document.querySelector('#bqRailStreak .bq-rail-guest');
  const member = document.querySelector('#bqRailStreak .bq-rail-member');
  const todayGuest = document.getElementById('bqRailTodayGuest');
  const topGuest = document.querySelector('#bqRailTop .bq-rail-guest');
  const chatGuest = document.querySelector('#bqRailChat .bq-rail-guest');
  const cs = (el) => el ? getComputedStyle(el) : null;
  const box = (el) => el ? el.getBoundingClientRect() : null;
  return {
    signed: document.documentElement.classList.contains('home-signed-in'),
    railsOnClass: !!(home && home.classList.contains('bq-rails-on')),
    flexDirection: cs(home) && cs(home).flexDirection,
    alignItems: cs(home) && cs(home).alignItems,
    innerWidth: inner ? Math.round(inner.getBoundingClientRect().width) : 0,
    railDisplay: cs(left) && cs(left).display,
    rightDisplay: cs(right) && cs(right).display,
    railWidth: box(left) ? Math.round(box(left).width) : 0,
    rightWidth: box(right) ? Math.round(box(right).width) : 0,
    leftX: box(left) ? Math.round(box(left).x) : 0,
    innerX: box(inner) ? Math.round(box(inner).x) : 0,
    rightX: box(right) ? Math.round(box(right).x) : 0,
    guestDisplay: cs(guest) && cs(guest).display,
    memberDisplay: cs(member) && cs(member).display,
    todayGuest: cs(todayGuest) && cs(todayGuest).display,
    topGuest: cs(topGuest) && cs(topGuest).display,
    chatGuest: cs(chatGuest) && cs(chatGuest).display,
    guestText: guest ? guest.textContent : '',
    chatFab: cs(document.getElementById('chatOverlayBtn')) && cs(document.getElementById('chatOverlayBtn')).display,
    moreFab: cs(document.getElementById('fabExpandBtn')) && cs(document.getElementById('fabExpandBtn')).display,
    aiFab: cs(document.getElementById('aiToolsBtn')) && cs(document.getElementById('aiToolsBtn')).display,
    metricsFab: cs(document.getElementById('dashboardFloatBtn')) && cs(document.getElementById('dashboardFloatBtn')).display,
    lbFab: cs(document.getElementById('lbFloatBtn')) && cs(document.getElementById('lbFloatBtn')).display,
    hasAi: !!document.getElementById('bqRailAi'),
    hasMetrics: !!document.getElementById('bqRailMetrics')
  };
})()`;

function columnsShowing(m, label) {
    assert.strictEqual(m.railDisplay, 'flex', label + ' left rail display ' + m.railDisplay);
    assert.strictEqual(m.rightDisplay, 'flex', label + ' right rail display');
    assert.strictEqual(m.flexDirection, 'row', label + ' home flex direction');
    assert.strictEqual(m.alignItems, 'flex-start', label + ' home align');
    assert.strictEqual(m.innerWidth, 650, label + ' center width ' + m.innerWidth);
    assert.ok(m.railWidth >= 112, label + ' left rail width ' + m.railWidth);
    assert.ok(m.rightWidth >= 112, label + ' right rail width ' + m.rightWidth);
    assert.ok(m.leftX < m.innerX && m.innerX < m.rightX, label + ' column order ' + [m.leftX, m.innerX, m.rightX].join(','));
    assert.strictEqual(m.chatFab, 'none', label + ' chat button still showing');
    assert.strictEqual(m.moreFab, 'none', label + ' more-tools button still showing');
    assert.strictEqual(m.aiFab, 'none', label + ' AI button still showing');
    assert.strictEqual(m.metricsFab, 'none', label + ' metrics button still showing');
    assert.strictEqual(m.lbFab, 'none', label + ' leaderboard button still showing');
    assert.strictEqual(m.hasAi, true, label + ' missing AI Tools row');
    assert.strictEqual(m.hasMetrics, true, label + ' missing Metrics row');
}
function columnsOn(m, label) {
    columnsShowing(m, label);
    assert.strictEqual(m.railsOnClass, false, label + ' must not need the JS class bq-rails-on');
}
function fabsStay(m, label) {
    assert.notStrictEqual(m.chatFab, 'none', label + ' chat button display ' + m.chatFab);
    assert.notStrictEqual(m.moreFab, 'none', label + ' more-tools button display ' + m.moreFab);
}

async function main() {
    await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
    const udd = fs.mkdtempSync('/tmp/chrome-rails-paint-');
    const chrome = spawn('google-chrome', [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
        '--remote-debugging-port=0', '--user-data-dir=' + udd, 'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let dbg = '';
    const browserWs = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no devtools port')), 15000);
        chrome.stderr.on('data', (b) => {
            dbg += b.toString();
            const m = dbg.match(/DevTools listening on (ws:\/\/\S+)/);
            if (m) { clearTimeout(timer); resolve(m[1]); }
        });
    });
    const ws = new WebSocket(browserWs);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (ev) => { onCdpMessage(ev.data); };
    const { targetId } = await send(ws, 'Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send(ws, 'Target.attachToTarget', { targetId, flatten: true });
    await send(ws, 'Page.enable', {}, sessionId);
    await send(ws, 'Runtime.enable', {}, sessionId);
    await send(ws, 'Emulation.setScriptExecutionDisabled', { value: true }, sessionId);

    async function load(width, height) {
        await send(ws, 'Emulation.setDeviceMetricsOverride', {
            width: width, height: height, deviceScaleFactor: 1, mobile: width < 900
        }, sessionId);
        await send(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
        await wait(800);
        const r = await send(ws, 'Runtime.evaluate', { expression: MEASURE, returnByValue: true }, sessionId);
        return r.result.value;
    }

    const signedOut = await load(1440, 900);
    test('signed-out first paint at 1440 is the multi-column layout', () => {
        assert.strictEqual(signedOut.signed, false);
        columnsOn(signedOut, 'signed-out');
        assert.notStrictEqual(signedOut.guestDisplay, 'none');
        assert.strictEqual(signedOut.memberDisplay, 'none');
        assert.notStrictEqual(signedOut.todayGuest, 'none');
        assert.notStrictEqual(signedOut.topGuest, 'none');
        assert.notStrictEqual(signedOut.chatGuest, 'none');
        assert.ok(/Sign in to start a streak/.test(signedOut.guestText));
    });

    await send(ws, 'Runtime.evaluate', {
        expression: "document.documentElement.classList.add('home-signed-in'); document.body && document.body.classList.add('home-signed-in');",
        returnByValue: true
    }, sessionId);
    const signedInRaw = await send(ws, 'Runtime.evaluate', { expression: MEASURE, returnByValue: true }, sessionId);
    const signedIn = signedInRaw.result.value;
    test('signed-in first paint at 1440 is the same multi-column layout', () => {
        assert.strictEqual(signedIn.signed, true);
        columnsOn(signedIn, 'signed-in');
        assert.strictEqual(signedIn.guestDisplay, 'none', 'signed-in hides the sign-in prompts');
        assert.notStrictEqual(signedIn.memberDisplay, 'none');
        assert.strictEqual(signedIn.todayGuest, 'none');
        assert.strictEqual(signedIn.topGuest, 'none');
        assert.strictEqual(signedIn.chatGuest, 'none');
    });

    await send(ws, 'Emulation.setDeviceMetricsOverride', {
        width: 390, height: 800, deviceScaleFactor: 1, mobile: true
    }, sessionId);
    await wait(200);
    const phoneRaw = await send(ws, 'Runtime.evaluate', { expression: MEASURE, returnByValue: true }, sessionId);
    const phone = phoneRaw.result.value;
    test('a phone width keeps the single column and the floating buttons', () => {
        assert.strictEqual(phone.railDisplay, 'none', 'left rail ' + phone.railDisplay);
        assert.strictEqual(phone.rightDisplay, 'none');
        assert.ok(phone.innerWidth < 650, 'center is not locked to 650 on a phone, got ' + phone.innerWidth);
        assert.strictEqual(phone.railWidth, 0);
        fabsStay(phone, '390');
    });

    await send(ws, 'Emulation.setDeviceMetricsOverride', {
        width: 1100, height: 800, deviceScaleFactor: 1, mobile: false
    }, sessionId);
    await wait(200);
    const midRaw = await send(ws, 'Runtime.evaluate', { expression: MEASURE, returnByValue: true }, sessionId);
    const mid = midRaw.result.value;
    test('1100px stays the single column and keeps the floating buttons', () => {
        assert.strictEqual(mid.railDisplay, 'none');
        assert.strictEqual(mid.rightDisplay, 'none');
        fabsStay(mid, '1100');
    });

    await send(ws, 'Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
    }, sessionId);
    await wait(200);
    const edgeRaw = await send(ws, 'Runtime.evaluate', { expression: MEASURE, returnByValue: true }, sessionId);
    const edge = edgeRaw.result.value;
    test('1280px first paint is already multi-column', () => {
        columnsOn(edge, '1280');
    });

    chrome.kill('SIGKILL');
    await openFromColumns();
    server.close();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

async function openFromColumns() {
    const udd = fs.mkdtempSync('/tmp/chrome-rails-tools-');
    const chrome = spawn('google-chrome', [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
        '--remote-debugging-port=0', '--user-data-dir=' + udd, 'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let dbg = '';
    const browserWs = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no devtools port')), 15000);
        chrome.stderr.on('data', (b) => {
            dbg += b.toString();
            const found = dbg.match(/DevTools listening on (ws:\/\/\S+)/);
            if (found) { clearTimeout(timer); resolve(found[1]); }
        });
    });
    const ws = new WebSocket(browserWs);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (ev) => { onCdpMessage(ev.data); };
    const { targetId } = await send(ws, 'Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send(ws, 'Target.attachToTarget', { targetId, flatten: true });
    await send(ws, 'Page.enable', {}, sessionId);
    await send(ws, 'Runtime.enable', {}, sessionId);
    await send(ws, 'Page.addScriptToEvaluateOnNewDocument', {
        source: 'Object.defineProperty(window, "db", { configurable: true, get: function () { return null; }, set: function () {} });'
    }, sessionId);
    async function shot(name) {
        const img = await send(ws, 'Page.captureScreenshot', { format: 'png' }, sessionId);
        fs.writeFileSync('/opt/cursor/artifacts/' + name + '.png', Buffer.from(img.data, 'base64'));
    }
    async function evalJson(expr) {
        const r = await send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId);
        return r.result && r.result.value;
    }
    async function atWidth(width, signed) {
        await send(ws, 'Emulation.setDeviceMetricsOverride', {
            width: width, height: 900, deviceScaleFactor: 1, mobile: width < 900
        }, sessionId);
        const klass = signed ? "document.documentElement.classList.add('home-signed-in');" : "document.documentElement.classList.remove('home-signed-in');";
        await evalJson(klass + ' true');
        await wait(250);
        return evalJson(MEASURE);
    }
    await send(ws, 'Emulation.setDeviceMetricsOverride', {
        width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
    }, sessionId);
    await send(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' }, sessionId);
    var ready = false;
    for (var i = 0; i < 40 && !ready; i++) {
        await wait(250);
        ready = await evalJson("typeof toggleAITools === 'function' && typeof toggleDashboard === 'function' && !!document.getElementById('bqRailAi')");
    }
    test('AI Tools and Metrics handlers are available', () => {
        assert.strictEqual(ready, true);
    });
    const wideOut = await atWidth(1440, false);
    await shot('after-tools-signed-out-1440');
    test('signed-out 1440 hides the floating buttons while the columns show', () => {
        columnsShowing(wideOut, 'open-signed-out-1440');
    });
    const ai = await evalJson(`(() => {
      var row = document.getElementById('bqRailAi');
      var err = '';
      try { row.click(); } catch (e) { err = String(e); }
      var panel = document.getElementById('aiToolsPanel');
      return { err: err, open: !!window._aiToolsOpen, transform: panel ? panel.style.transform : '', em: row.getAttribute('data-em-hidden'), display: getComputedStyle(row).display };
    })()`);
    if (!ai || ai.open !== true) console.log('AI click', JSON.stringify(ai));
    test('signed-out AI Tools opens from the column', () => { assert.strictEqual(ai && ai.open, true); });
    await evalJson("if (window._aiToolsOpen && typeof toggleAITools === 'function') toggleAITools(); document.getElementById('bqRailMetrics').click();");
    await wait(400);
    const metrics = await evalJson("!!document.getElementById('btcDashOverlay')");
    test('signed-out Bitcoin Metrics opens from the column', () => { assert.strictEqual(metrics, true); });
    await evalJson("var d = document.getElementById('btcDashOverlay'); if (d) d.remove();");
    await evalJson("var dash=document.getElementById('btcDashOverlay'); if(dash) dash.remove(); var ai=document.getElementById('aiToolsPanel'); if(ai) ai.style.transform='translateY(100%)';");
    const wideIn = await atWidth(1440, true);
    await shot('after-tools-signed-in-1440');
    test('signed-in 1440 hides the floating buttons while the columns show', () => {
        columnsShowing(wideIn, 'open-signed-in-1440');
    });
    const aiIn = await evalJson(`(() => {
      if (window._aiToolsOpen && typeof toggleAITools === 'function') toggleAITools();
      document.getElementById('bqRailAi').click();
      var panel = document.getElementById('aiToolsPanel');
      return { open: !!window._aiToolsOpen, transform: panel ? panel.style.transform : '' };
    })()`);
    if (!aiIn || aiIn.open !== true) console.log('signed-in AI', JSON.stringify(aiIn));
    test('signed-in AI Tools opens from the column', () => { assert.strictEqual(aiIn && aiIn.open, true); });
    await evalJson("var dash=document.getElementById('btcDashOverlay'); if(dash) dash.remove(); if(window._aiToolsOpen && typeof toggleAITools==='function') toggleAITools(); document.getElementById('bqRailMetrics').click();");
    await wait(300);
    const metricsIn = await evalJson("!!document.getElementById('btcDashOverlay')");
    test('signed-in Bitcoin Metrics opens from the column', () => { assert.strictEqual(metricsIn, true); });
    await evalJson("var dash=document.getElementById('btcDashOverlay'); if(dash) dash.remove();");
    const wide1280 = await atWidth(1280, false);
    await shot('after-tools-1280');
    test('1280 hides the floating buttons while the columns show', () => {
        columnsShowing(wide1280, 'open-1280');
    });
    const mid = await atWidth(1100, false);
    await shot('after-tools-1100');
    test('1100 keeps the floating buttons', () => { fabsStay(mid, 'open-1100'); });
    const phone = await atWidth(390, false);
    await shot('after-tools-390');
    test('390 keeps the floating buttons', () => { fabsStay(phone, 'open-390'); });
    chrome.kill('SIGKILL');
}

main().catch((e) => { console.error(e); process.exit(1); });
