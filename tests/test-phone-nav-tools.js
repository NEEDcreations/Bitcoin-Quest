#!/usr/bin/env node
// Phone layout (900px and under): Chat is a bottom-nav slot, and AI Tools,
// Metrics, and Leaderboard are tiles at the top of Explore Apps. The floating
// buttons stay for 901px and up.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
function read(name) {
    return fs.readFileSync(path.join(root, name), 'utf8');
}

const html = read('index.html');
const ux = read('mobile-ux.js');
const chat = read('global-chat.js');
const nacho = read('nacho.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + e.message); failed++; }
}

test('bottom nav is Home, Explore Apps, Learn, Chat, Alerts, Settings', function () {
    const start = ux.indexOf("nav.id = 'bottomNav'");
    const end = ux.indexOf('document.head.appendChild(style)', start);
    const block = ux.slice(start, end);
    const ids = ['bnavHome', 'bnavApps', 'bnavLearn', 'bnavChat', 'bnavNotif', 'bnavSettings'];
    let at = 0;
    ids.forEach(function (id) {
        const next = block.indexOf('id="' + id + '"');
        assert.ok(next > at, id);
        at = next;
    });
    assert.ok(block.includes('>Home</span>'));
    assert.ok(block.includes('Explore<br>Apps'));
    assert.ok(block.includes('>Learn</span>'));
    assert.ok(block.includes('>Chat</span>'));
    assert.ok(block.includes('>Alerts</span>'));
    assert.ok(block.includes('>Settings</span>'));
    assert.ok(block.includes('id="bnavChatLive"'));
    assert.ok(block.includes('background:#22c55e'));
    assert.ok(block.includes(".bnav-label{font-size:12px;"));
    assert.ok(block.includes('toggleChatOverlay'));
    assert.ok(block.includes('window._pendingChatOpen=true'));
    assert.ok(block.includes('body.chat-fab-hidden #bnavChat{display:none!important;}'));
});

test('Explore Apps sheet opens with a TOOLS row that calls the old floating buttons', function () {
    const start = ux.indexOf('function appendExploreTools');
    const end = ux.indexOf('window.openMobileExploreApps', start);
    const block = ux.slice(start, end);
    assert.ok(block.includes("kicker.textContent = 'TOOLS'"));
    assert.ok(block.includes("'exploreToolAi', 'AI Tools'"));
    assert.ok(block.includes("'exploreToolMetrics', 'Metrics'"));
    assert.ok(block.includes("'exploreToolLb', 'Leaderboard'"));
    assert.ok(block.includes("'exploreToolBadges', 'Badges'"));
    assert.ok(block.includes('window.openMyBadges'));
    assert.ok(block.includes('window.toggleAITools'));
    assert.ok(block.includes('window.toggleDashboard'));
    assert.ok(block.includes('window.toggleLeaderboard'));
    assert.ok(ux.includes('appendExploreTools(menu)'));
    assert.ok(ux.includes("appsKicker.textContent = 'APPS'"));
    assert.ok(ux.includes('body.fab-tools-unavailable #exploreTools,body.fab-tools-unavailable #exploreAppsKicker{display:none!important;}'));
    assert.ok(ux.includes('body:has(#aiToolsBtn[data-em-hidden]) #exploreToolAi'));
    assert.ok(ux.includes('.explore-tools-row{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))'));
    const desk = ux.indexOf('window.renderDesktopAppsMenu');
    const deskEnd = ux.indexOf('window.renderDesktopHomeMenus', desk);
    assert.ok(ux.slice(desk, deskEnd).indexOf('appendExploreTools') === -1);
});

test('floating buttons are removed only at 900px and under', function () {
    const hideAt = html.indexOf('html body #chatOverlayBtn');
    assert.ok(hideAt > 0);
    const media = html.lastIndexOf('@media (max-width: 900px)', hideAt);
    assert.ok(media > 0 && hideAt - media < 800);
    const rule = html.slice(media, html.indexOf('</style>', hideAt));
    ['#chatOverlayBtn', '#fabExpandBtn', '#fabMinimizeBtn', '#aiToolsBtn', '#dashboardFloatBtn', '#lbFloatBtn'].forEach(function (sel) {
        assert.ok(rule.includes(sel), sel);
    });
    assert.ok(rule.includes('display: none !important'));
    assert.ok(rule.indexOf('@media (min-width:') === -1);
    assert.ok(html.includes('body.fab-hold:not(.kb-open) #chatOverlayBtn'));
});

test('phone panels clear the nav, and the Nacho bubble still clears the avatar', function () {
    assert.ok(html.includes('--above-fab: calc(var(--bnav-h) + env(safe-area-inset-bottom, 0px) + 8px);'));
    assert.ok(!html.includes('--above-fab: calc(var(--fab-bottom) + var(--fab-size) + var(--fab-gap));'));
    assert.ok(nacho.includes('bottom: calc(var(--bnav-h, 72px) + env(safe-area-inset-bottom, 0px) + var(--fab-gap, 12px) + var(--fab-size, 48px) + var(--fab-gap, 12px)) !important;'));
    assert.ok(ux.includes('bottom:var(--above-fab, 160px);'));
});

test('chat availability ignores a stylesheet hide and still sees experience mode', function () {
    const start = html.indexOf('function chatHidden()');
    const fn = html.slice(start, html.indexOf('function toolOffered', start));
    assert.ok(fn.includes("chat.hasAttribute('data-em-hidden')"));
    assert.ok(fn.includes("getPropertyPriority('display') === 'important'"));
    assert.ok(!fn.includes('getComputedStyle'));
    assert.ok(chat.includes('#bnavChat'));
    assert.ok(chat.includes('Sign in to chat'));
});

test('index.html and 404.html stay identical and the cache is v2892', function () {
    assert.strictEqual(html, read('404.html'));
    assert.ok(read('sw.js').includes("const CACHE_NAME = 'btc-archive-v2954'"));
    assert.ok(html.includes('bundle.min.js?v=20261230_v2944'));
    assert.ok(html.includes('global-chat.js?v=20261230_v2944'));
    assert.ok(html.includes('gifting.js?v=20261230_v2902'));

});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
