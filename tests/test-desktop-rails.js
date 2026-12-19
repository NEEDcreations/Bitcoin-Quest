#!/usr/bin/env node
// Desktop side rails: only the signed-in Home page at 1280px+ (and only when
// #main has room), no new Firestore listeners, phones unchanged.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
const rails = read('desktop-rails.js');
const html = read('index.html');
const ads = read('ads.js');
const chat = read('global-chat.js');

test('script is loaded by index.html and 404.html with the SW v2856 buster', () => {
    assert.ok(html.includes('<script src="/desktop-rails.js?v=20261219_v2869" defer></script>'));
    assert.ok(read('404.html').includes('<script src="/desktop-rails.js?v=20261219_v2869" defer></script>'));
    assert.strictEqual(read('index.html'), read('404.html'));
});
test('rails are gated to 1280px for signed-in and signed-out Home', () => {
    assert.ok(rails.includes('MIN_VIEWPORT = 1280'));
    assert.ok(rails.includes("classList.contains('home-signed-in')"));
    assert.ok(/if \(window\.innerWidth < MIN_VIEWPORT\) return false;/.test(rails));
    assert.ok(!/window\.innerWidth < MIN_VIEWPORT \|\| !isSignedIn\(\)/.test(rails));
    assert.ok(rails.includes('if (!isSignedIn()) return;'));
    // injected rules still hide rails until the page CSS or .bq-rails-on shows them
    assert.ok(rails.includes("'.bq-rail{display:none}'"));
    assert.ok(!/'\.home-inner\{/.test(rails));
});
test('first paint CSS and markup show the columns before desktop-rails.js runs', () => {
    const styleEnd = html.indexOf('</style>');
    const style = html.slice(0, styleEnd);
    const railsAt = html.indexOf('id="bqRailLeft"');
    const scriptAt = html.indexOf('<script src="/desktop-rails.js?');
    assert.ok(railsAt > 0 && railsAt < scriptAt, 'rail markup is in the document before the deferred script');
    assert.ok(html.indexOf('id="bqRailRight"') < scriptAt);
    assert.ok(style.includes('.bq-rail { display: none; }'));
    assert.ok(style.includes('@media (min-width: 1280px)'));
    assert.ok(style.includes('html:not(.bq-rails-off) #home:not(.bq-rails-off)'));
    assert.ok(style.includes('flex: 0 0 650px'));
    const start = style.indexOf('Desktop Home columns');
    const columns = style.slice(start, style.indexOf('.home-logos { display: flex', start));
    const flexAt = columns.indexOf('display: flex; flex-direction: column');
    const selector = columns.slice(columns.lastIndexOf('html:not(.bq-rails-off)', flexAt), flexAt);
    assert.ok(selector.includes('#home:not(.bq-rails-off) .bq-rail'));
    assert.ok(!selector.includes('home-signed-in'), 'wide columns do not wait for the signed-in class');
    assert.ok(html.includes('Sign in to start a streak.'));
    assert.ok(html.includes('Sign in to see the top 10.'));
    assert.ok(html.includes('Sign in to say hi to the community.'));
    assert.ok(html.includes('class="bq-rail-chat-preview bq-rail-member"'));
    assert.ok(html.includes('aria-label="Open full chat"'));
    // Large-ship merge of #474 and #476: the first-paint skeleton follows the #474 layout
    // (Go to, streak, Chat | Leaderboard, Tools, Bitcoin). Today stays in the center column.
    assert.strictEqual((html.match(/data-rail-tile="/g) || []).length, 0);
    assert.ok(!html.includes('id="bqRailQuests"'));
    const leftSk = html.slice(html.indexOf('id="bqRailLeft"'), html.indexOf('id="bqRailRight"'));
    assert.ok(leftSk.indexOf('>Go to<') < leftSk.indexOf('>Streak<') && leftSk.indexOf('>Streak<') < leftSk.indexOf('>Chat <'));
    const rightSk = html.slice(html.indexOf('id="bqRailRight"'), html.indexOf('<div class="home-inner">'));
    assert.ok(rightSk.indexOf('>Leaderboard <') < rightSk.indexOf('>Tools<') && rightSk.indexOf('>Tools<') < rightSk.indexOf('>Bitcoin<'));
    assert.ok(rightSk.includes('id="bqRailBtcCard"') && rightSk.includes('id="bqRailBtc"'));
    assert.ok(html.includes('id="bqRailAi"') && html.includes('data-rail="ai"'));
    assert.ok(html.includes('id="bqRailMetrics"') && html.includes('data-rail="metrics"'));
    assert.ok(rails.includes("k === 'ai'") && rails.includes('toggleAITools'));
    assert.ok(rails.includes("k === 'metrics'") && rails.includes('toggleDashboard'));
    const fabHide = style.slice(style.lastIndexOf('@media (min-width: 1280px)'));
    assert.ok(fabHide.includes('body:not(:has(#home.bq-rails-off)) #chatOverlayBtn'));
    assert.ok(fabHide.includes('#fabExpandBtn'));
    assert.ok(fabHide.includes('display: none !important'));
    assert.ok(read('features.registry.js').includes("'#aiToolsBtn, #bqRailAi'"));
    assert.ok(read('features.registry.js').includes("'#dashboardFloatBtn, #bqRailMetrics'"));
    assert.ok(html.includes('html.home-signed-in .bq-rail-guest'));
    assert.ok(style.indexOf('--bq-rail-w') > 0);
});
test('rails open no Firestore listeners and never touch db directly', () => {
    assert.ok(!/onSnapshot|\.collection\(|\bdb\./.test(rails));
});
test('rails reuse the shared data sources', () => {
    assert.ok(rails.includes('_lbSnapRead') && rails.includes("_lbSnapFetch('xpAll')"));
    assert.ok(rails.includes('window._btcData'));
    assert.ok(rails.includes('refreshHomeChatPreview'));
    assert.ok(!rails.includes('window.startUnreadTracker'));
    assert.ok(rails.includes('bq:chat-preview'));
});
test('chat preview shares the existing unread tracker listener', () => {
    // #475 moved the snapshot handler into _applyChatTail, which startUnreadTracker passes to its one onSnapshot.
    const tracker = chat.slice(chat.indexOf(chat.includes('function _applyChatTail') ? 'function _applyChatTail' : 'function startUnreadTracker'), chat.indexOf('window.markChatAsRead'));
    assert.strictEqual((tracker.match(/onSnapshot/g) || []).length, 1);
    assert.ok(tracker.includes('window._bqChatPreview'));
    assert.ok(tracker.includes("new CustomEvent('bq:chat-preview')"));
    assert.ok(tracker.includes('bqSkipAnnouncement(pd)'));
});
test('ad slot moves into the rail only while the rails are active', () => {
    assert.ok(ads.includes("getAttribute('data-active') === '1'"));
    assert.ok(ads.includes("getElementById('bqRailAd')"));
    assert.ok(rails.includes("adHost.setAttribute('data-active', '0')"));
    assert.ok(rails.includes("'#bqRailAd{display:none;flex:0 0 auto}'"));
});
test('rails script runs headless: builds once, then hides on a narrow viewport', () => {
    const els = {};
    const mk = (id) => {
        const el = { id, children: [], style: { setProperty() {} }, attrs: {}, listeners: {},
            classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, contains(c) { return this.s.has(c); }, toggle(c, on) { if (on === undefined) on = !this.s.has(c); if (on) this.s.add(c); else this.s.delete(c); return !!on; } },
            setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
            addEventListener() {}, appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
            insertBefore(c) { c.parentNode = this; this.children.push(c); return c; },
            querySelector(sel) { return sel === '.home-inner' ? els.inner : sel === '#bqRailAd' ? els.bqRailAd : null; },
            set innerHTML(v) {
                this._h = v;
                var re = /id="([^"]+)"/g, m;
                while ((m = re.exec(String(v)))) { if (!els[m[1]]) els[m[1]] = mk(m[1]); }
            }, get innerHTML() { return this._h || ''; },
            set textContent(v) { this._t = v; }, get textContent() { return this._t || ''; } };
        els[id] = el; return el;
    };
    mk('home'); mk('inner'); mk('main').clientWidth = 1600;
    const docEl = mk('html'); docEl.classList.add('home-signed-in');
    const win = { innerWidth: 1800, matchMedia() {}, addEventListener() {}, _btcData: { price: 97000, height: 900000 } };
    global.window = win; global.document = {
        readyState: 'complete', documentElement: docEl, body: mk('body'), head: mk('head'), hidden: false,
        getElementById: (id) => els[id] || null, createElement: (t) => mk('new-' + t + '-' + Math.random()),
        addEventListener() {}, removeEventListener() {} };
    global.localStorage = { getItem: () => null }; global.requestAnimationFrame = (f) => f();
    global.setInterval = () => 1; global.clearInterval = () => {}; global.setTimeout = () => 1; global.clearTimeout = () => {};
    const MO = function () { this.observe = () => {}; this.disconnect = () => {}; }; win.MutationObserver = MO; global.MutationObserver = MO;
    new Function('window', 'document', rails)(win, global.document);
    assert.ok(win._bqRails && win._bqRails.isActive(), 'active at 1800px wide signed-in');
    assert.ok(els.home.classList.contains('bq-rails-on'));
    win.innerWidth = 1100; win._bqRails.evaluate();
    assert.ok(!win._bqRails.isActive(), 'inactive below 1280');
    assert.ok(!els.home.classList.contains('bq-rails-on'));
    win.innerWidth = 1280; els.main.clientWidth = 960; win._bqRails.evaluate();
    assert.ok(win._bqRails.isActive(), 'active at 1280 viewport with sidebar open (main 960)');
    var slim = win._bqRails.layout();
    assert.ok(slim && slim.railW >= 112 && slim.railW <= 180, 'slim rail width at 1280+sidebar, got ' + (slim && slim.railW));
    assert.strictEqual(slim.railW, 139, '960 - 650 - 16 pad - 16 gap = 278, /2 = 139');
    assert.ok(slim.compact, 'compact mode at the 1280+sidebar width');
    assert.ok(els.home.classList.contains('bq-rails-compact'));
    win.innerWidth = 1400; els.main.clientWidth = 800; win._bqRails.evaluate();
    assert.ok(!win._bqRails.isActive(), 'inactive when #main is too narrow for 650px + two rails');
    assert.ok(!els.home.classList.contains('bq-rails-on'));
    assert.ok(els.home.classList.contains('bq-rails-off'));
    // Signed-out wide Home keeps the columns and does not read Firestore.
    win.innerWidth = 1800; els.main.clientWidth = 1600;
    docEl.classList.remove('home-signed-in');
    global.currentUser = { streak: 42 };
    var fetches = 0;
    var trackers = 0;
    win._lbSnapRead = function () { return null; };
    win._lbSnapFresh = function () { return false; };
    win._lbSnapFetch = function () { fetches++; return Promise.resolve(); };
    win.startUnreadTracker = function () { trackers++; };
    win._bqChatPreview = [{ name: 'Ada', text: 'hello from a signed-in session' }];
    try { global.localStorage = { getItem: function (k) { return k === 'hasUsedChat' ? '1' : null; } }; } catch (e) {}
    win._bqRails.evaluate();
    assert.ok(win._bqRails.isActive(), 'signed-out wide home still has the columns');
    assert.ok(els.home.classList.contains('bq-rails-on'));
    assert.strictEqual(fetches, 0, 'signed-out does not fetch the leaderboard');
    assert.strictEqual(trackers, 0, 'signed-out does not start the chat listener');
    assert.ok(els.bqRailStreak && /Sign in to start a streak/.test(els.bqRailStreak.innerHTML));
    assert.ok(!/42/.test(els.bqRailStreak.innerHTML || ''), 'signed-out streak is not the player streak');
    assert.ok(els.bqRailChat && /Sign in to say hi/.test(els.bqRailChat.innerHTML));
    assert.ok(!/Ada/.test(els.bqRailChat.innerHTML || ''), 'signed-out chat does not show the preview');
    assert.ok(els.bqRailTop && /Sign in to see the top 10/.test(els.bqRailTop.innerHTML));
    docEl.classList.add('home-signed-in');
    win._bqChatPreview = [
        { name: 'Ann', text: 'one' },
        { name: 'Bea', text: 'two' },
        { name: 'Cy', text: 'three' },
        { name: 'Dee', text: 'four' },
        { name: 'Eve', text: 'five' }
    ];
    win._bqRails.evaluate();
    assert.ok(win._bqRails.isActive(), 'signing back in keeps the columns');
    assert.ok(/🔥 42/.test(els.bqRailStreak.innerHTML), 'signed-in streak returns');
    assert.ok(fetches >= 1, 'signed-in may refresh the leaderboard snapshot');
    var preview = els.bqRailChat.innerHTML;
    assert.ok(preview.indexOf('bq-rail-chat-preview') !== -1, 'preview is a button');
    assert.ok(preview.indexOf('data-rail="chat"') !== -1, 'preview opens chat');
    assert.ok(preview.indexOf('aria-label="Open full chat"') !== -1);
    assert.strictEqual((preview.match(/bq-rail-msg/g) || []).length, 3);
    assert.ok(preview.indexOf('Cy') !== -1 && preview.indexOf('Dee') !== -1 && preview.indexOf('Eve') !== -1);
    assert.ok(preview.indexOf('Ann') === -1 && preview.indexOf('Bea') === -1);
    assert.ok(!/slice\(-4\)/.test(rails));
    assert.ok(/slice\(-3\)/.test(rails));
});
test('More quests is two columns on wide screens and one column on phones', () => {
    const wide = html.slice(html.indexOf('@media (min-width: 901px) {\n            #todayMorePanel'));
    assert.ok(wide.startsWith('@media (min-width: 901px)'), 'two-column rule is inside the desktop breakpoint');
    assert.ok(wide.includes("#todayMorePanel > [role=\"group\"] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }"));
    assert.ok(!/@media \(max-width: 900px\) \{[^}]*#todayMorePanel > \[role="group"\]/.test(html));
    assert.ok(html.includes('#todayMorePanel { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }'));
    assert.ok(html.includes('#todayMorePanel[hidden] { display: none !important; }'));
    ['todayCitadelBtn', 'todayNookBtn', 'todayStoryBtn', 'todayCadenceRaid', 'todayDotRaid', 'todayCadenceNook', 'todayDotStory'].forEach((id) => {
        assert.ok(html.includes('id="' + id + '"'), id);
    });
    assert.ok(html.includes("onclick=\"if(window.openTodayQuest)window.openTodayQuest('nook')\""));
    assert.ok(html.includes("localStorage.getItem('btc_today_more_open')==='1'"));
    assert.strictEqual(html, read('404.html'));
});
test('rails stay slim and compact only at the narrow end, and never shrink the center column', () => {
    assert.ok(rails.includes("RAIL_MIN = 112"));
    assert.ok(rails.includes("COMPACT_BELOW = 180"));
    assert.ok(rails.includes("min-width:' + CENTER + 'px"));
    assert.ok(rails.includes("flex:0 0 ' + CENTER + 'px"));
    assert.ok(rails.includes("#home.bq-rails-compact #bqRailChat{display:none}"));
    assert.ok(rails.includes("#home.bq-rails-compact .bq-rail-lb .x{display:none}"));
});
test('left rail is Go to, then streak, then Chat, with no side Today list', () => {
    const leftAt = rails.indexOf('left.innerHTML');
    const rightAt = rails.indexOf('right.innerHTML');
    assert.ok(leftAt > 0 && rightAt > leftAt);
    const leftHtml = rails.slice(leftAt, rightAt);
    assert.ok(leftHtml.indexOf('>Go to<') < leftHtml.indexOf('>Streak<'));
    assert.ok(leftHtml.indexOf('>Streak<') < leftHtml.indexOf('>Chat <'));
    assert.ok(leftHtml.includes('id="bqRailChat"'));
    assert.ok(leftHtml.includes('id="bqRailStreak"'));
    assert.ok(!leftHtml.includes('>Today'));
    assert.ok(!leftHtml.includes('bqRailQuests'));
    assert.ok(!leftHtml.includes('todayExploreBtn'));
    assert.ok(!rails.includes('QUEST_TILES'));
    assert.ok(!rails.includes('>Top 10'));
});
test('right rail is Leaderboard then Bitcoin, and the row count follows the screen', () => {
    const rightAt = rails.indexOf('right.innerHTML');
    const rightHtml = rails.slice(rightAt, rails.indexOf('adHost =', rightAt));
    assert.ok(rightHtml.indexOf('>Leaderboard <') < rightHtml.indexOf('>Bitcoin<'));
    assert.ok(rightHtml.includes('id="bqRailPrice"') && rightHtml.includes('id="bqRailBlock"'));
    assert.ok(!rightHtml.includes('id="bqRailChat"'));
    assert.ok(rails.includes('function rowsThatFit'));
    assert.ok(!rails.includes('rows.slice(0, 10)'));
    assert.ok(!rails.includes('rows.slice(0, 6)'));
    assert.ok(rails.includes('text-overflow:clip;font-size:1.05rem'));
    assert.ok(!rails.includes('.bq-rail-btc strong{font-size:.95rem;color:var(--heading,var(--text));overflow:hidden;text-overflow:ellipsis'));
    assert.ok(rails.includes('BTC_STACK_BELOW = 250'));
});
test('leaderboard rows scale with height and price stacks on a narrow rail', () => {
    const els = {};
    const mk = (id) => {
        const el = { id, children: [], style: { setProperty() {} }, attrs: {}, listeners: {},
            classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, contains(c) { return this.s.has(c); }, toggle(c, on) { if (on === undefined) on = !this.s.has(c); if (on) this.s.add(c); else this.s.delete(c); return !!on; } },
            setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
            addEventListener() {}, appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
            insertBefore(c) { c.parentNode = this; this.children.push(c); return c; },
            querySelector(sel) { return sel === '.home-inner' ? els.inner : sel === '#bqRailAd' ? els.bqRailAd : null; },
            set innerHTML(v) { this._h = v; if (/bqRailAd/.test(v)) els.bqRailAd = mk('bqRailAd'); }, get innerHTML() { return this._h || ''; },
            set textContent(v) { this._t = v; }, get textContent() { return this._t || ''; } };
        els[id] = el; return el;
    };
    mk('home'); mk('inner'); mk('main').clientWidth = 1600;
    const docEl = mk('html'); docEl.classList.add('home-signed-in');
    const win = { innerWidth: 1800, innerHeight: 900, matchMedia() {}, addEventListener() {}, _btcData: { price: 90478, height: 979533 } };
    global.window = win; global.document = {
        readyState: 'complete', documentElement: docEl, body: mk('body'), head: mk('head'), hidden: false,
        getElementById: (id) => els[id] || null, createElement: () => mk('new-' + Math.random()),
        addEventListener() {}, removeEventListener() {} };
    global.localStorage = { getItem: () => null }; global.requestAnimationFrame = (f) => f();
    global.setInterval = () => 1; global.clearInterval = () => {}; global.setTimeout = () => 1; global.clearTimeout = () => {};
    const MO = function () { this.observe = () => {}; this.disconnect = () => {}; }; win.MutationObserver = MO; global.MutationObserver = MO;
    new Function('window', 'document', rails)(win, global.document);
    assert.strictEqual(win._bqRails.rowsThatFit(900, 180, 36), 20);
    assert.strictEqual(win._bqRails.rowsThatFit(768, 520, 42), 5);
    assert.strictEqual(win._bqRails.rowsThatFit(400, 500, 42), 1);
    assert.strictEqual(win._bqRails.btcStacks(139), true);
    assert.strictEqual(win._bqRails.btcStacks(220), true);
    assert.strictEqual(win._bqRails.btcStacks(280), false);
    const rows = [];
    for (let i = 0; i < 20; i++) rows.push({ rank: i + 1, uid: 'u' + i, username: 'player' + i, points: 1000 - i });
    win._lbSnapRead = () => ({ rows: rows });
    win._lbSnapFresh = () => true;
    els.bqRailTop = mk('bqRailTop');
    els.bqRailBtcCard = { offsetHeight: 120 };
    els.bqRailAd = { getAttribute: () => '0', offsetHeight: 0 };
    win.innerHeight = 1000;
    win._bqRails.evaluate();
    const shown = Number(els.bqRailTop.getAttribute('data-shown'));
    assert.ok(shown >= 10, 'a tall screen shows at least the old top 10, got ' + shown);
    assert.ok(shown <= 20, 'does not draw rows the snapshot does not have, got ' + shown);
    assert.ok(!/Top 10/.test(els.right && els.right.innerHTML || ''));
});
test('the 7th daily task stays in the center Today row and is not hidden by the rails', () => {
    const start = html.indexOf('<div id="em-quick-actions"');
    const end = html.indexOf('<div id="todayTrifectaChooser"');
    const block = html.slice(start, end);
    assert.strictEqual((block.match(/class="today-tile"/g) || []).length, 7);
    assert.ok(block.indexOf('id="todayExploreBtn"') > block.indexOf('id="todayFlexBtn"'));
    assert.ok(block.includes('onclick="if(window.openExploreTopic)window.openExploreTopic()"'));
    assert.ok(html.includes('#em-quick-actions { display:grid; gap:8px; grid-template-columns: repeat(7, minmax(0, 1fr)); }'));
    assert.ok(!rails.includes('#todayExploreBtn{display:none'));
    assert.ok(!rails.includes('#em-quick-actions{display:none'));
    assert.ok(rails.includes('.bq-rail{display:none}'));
});
test('603BTC logo sits under Today on the wide layout and stays hidden below 1280', () => {
    assert.ok(fs.existsSync(path.join(root, '603btc-logo.png')));
    assert.ok(rails.includes("logo.id = 'bqHomeLogo'"));
    assert.ok(rails.includes('src="/603btc-logo.png"'));
    assert.ok(rails.includes('alt="603BTC. Live free with BTC."'));
    assert.ok(rails.includes('card.parentNode.insertBefore(logo, card.nextSibling)'));
    assert.ok(rails.includes("'#bqHomeLogo{display:none}'"));
    assert.ok(rails.includes('#home.bq-rails-on #bqHomeLogo{display:flex'));
    assert.ok(rails.includes('max-height:min(460px,calc(100dvh - 340px))'));
    assert.ok(rails.includes('MIN_VIEWPORT = 1280'));
    // The mark is not in the phone HTML. It is created only by the rails script.
    assert.ok(!html.includes('603btc-logo.png'));
    assert.ok(!html.includes('id="bqHomeLogo"'));
});
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
