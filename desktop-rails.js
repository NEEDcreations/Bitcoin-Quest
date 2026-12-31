// © 2024-2026 603BTC LLC. All rights reserved.
// Desktop side rails for Home at 1280px and wider, signed in or signed out.
// The column layout itself is in the page CSS so it paints before this
// deferred script runs. This file fills the columns and turns them off only
// when #main is too narrow for the 650px center plus two rails.
// Shows only when the viewport is 1280px or wider AND #main is wide enough to
// hold the 650px home column (never shrunk) plus two rails. Rails scale from
// a slim compact width (sidebar open at 1280) up to 280px. At the narrow end
// typography tightens, names truncate, the leaderboard hides XP, and the chat preview
// hides (the Open chat button stays). Phones and narrow layouts never
// show any of this. Signed-out visitors get the same columns with public
// navigation and sign-in prompts. No Firestore read or listener is started
// for them. Signed-in, it adds no Firestore listeners and no new reads
// beyond the leaderboard snapshot doc the leaderboard already caches:
//   left     -> Go to, streak (currentUser.streak), then Chat
//   right    -> Leaderboard (as many snapshot rows as the screen fits),
//               Tools (AI Tools, Bitcoin Metrics), Bitcoin price and block,
//               then the home ad
//   chat     -> one bounded read of the last 10 messages (refreshHomeChatPreview
//               in global-chat.js) while the preview is on screen, no listener
//   BTC      -> window._btcData (nacho-live.js already polls it every minute)
//   ad       -> the existing #bqAadsHome slot, moved here by ads.js
// Today stays in the center column. The rails do not repeat those tiles.
(function () {
    'use strict';
    var MIN_VIEWPORT = 1280;
    var CENTER = 650;      // .home-inner is locked at 650px when rails are on
    var RAIL_MAX = 280;
    var RAIL_MIN = 112;    // icon + truncated label; fits 1280 with sidebar open
    var PAD_MIN = 8;
    var PAD_MAX = 24;
    var GAP_MIN = 8;
    var GAP_MAX = 24;
    var COMPACT_BELOW = 180; // hide chat preview, XP, long labels below this
    var BTC_STACK_BELOW = 250; // two price/block columns only when each value fits
    var LB_ROW_COMFORT = 42;   // roomy row so a tall screen is not a wall of text
    var LB_ROW_COMPACT = 32;
    var layout = null;
    var LB_DOC = 'lb_xp_alltime';
    var LB_INTERVAL = 15 * 60 * 1000;
    var built = false;
    var active = false;
    var left, right, adHost;
    var timers = [];
    var obs = [];
    var lastLbTry = 0;
    var lastPreviewTry = 0;
    var PREVIEW_INTERVAL = 3 * 60 * 1000;
    var chatTries = 0;
    var chatRetryTimer = null;
    function clearPreviewRetry() {
        if (chatRetryTimer) { clearTimeout(chatRetryTimer); chatRetryTimer = null; }
    }
    var authShown = null;
    var fitQueued = 0;


    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function $(id) { return document.getElementById(id); }
    function isSignedIn() {
        var h = document.documentElement, b = document.body;
        if ((h && h.classList.contains('home-signed-in')) || (b && b.classList.contains('home-signed-in'))) return true;
        return authUserSignedIn();
    }
    // QA (Dec 17): after a fresh sign-in on the same page, the signed-in class
    // can lag behind Firebase Auth, so the Chat card kept the guest text.
    // A real (non-anonymous) auth user counts as signed in, except while the
    // authenticator check or an account switch keeps the guest home on purpose.
    function authUserSignedIn() {
        try {
            if (window._btcTotpHold || window._btcHoldGuestUntilProfile) return false;
            var a = window.auth || (window.firebase && typeof window.firebase.auth === 'function' ? window.firebase.auth() : null);
            var u = a && a.currentUser;
            return !!(u && !u.isAnonymous);
        } catch (e) { return false; }
    }
    // One auth listener for the page. It only re-syncs the rail content.
    var authWatched = false;
    var authWatchTries = 0;
    function watchAuth() {
        if (authWatched) return;
        var a = null;
        try { a = window.auth || (window.firebase && typeof window.firebase.auth === 'function' ? window.firebase.auth() : null); } catch (e) { a = null; }
        if (!a || typeof a.onAuthStateChanged !== 'function') {
            // Firebase Auth not loaded yet: check again for up to about a minute.
            if (authWatchTries++ < 60) setTimeout(watchAuth, 1000);
            return;
        }
        authWatched = true;
        try {
            a.onAuthStateChanged(function () {
                if (!active) return;
                syncAuthContent(false);
                syncChatPreview();
            });
        } catch (e) {}
    }
    // How many leaderboard rows fit in the rail once the other right-rail
    // blocks (bitcoin, ad, gaps, heading) have taken their space. Never 0.
    function rowsThatFit(railHeight, reserved, rowH) {
        var n = Math.floor((Number(railHeight) - Number(reserved)) / (rowH || LB_ROW_COMFORT));
        return n < 1 ? 1 : n;
    }

    // ---- CSS (everything is behind the active class, so narrow = untouched) ----
    function injectCss() {
        if ($('bqRailsCss')) return;
        var st = document.createElement('style');
        st.id = 'bqRailsCss';
        st.textContent =
            '.bq-rail{display:none}' +
            '#home.bq-rails-on{flex-direction:row;align-items:flex-start;justify-content:center;min-height:0;' +
                'gap:var(--bq-rail-gap,8px);padding-top:16px;padding-bottom:16px;padding-left:var(--bq-rail-pad,8px);padding-right:var(--bq-rail-pad,8px)}' +
            '#home.bq-rails-on .home-inner{flex:0 0 ' + CENTER + 'px;min-width:' + CENTER + 'px;max-width:' + CENTER + 'px;width:' + CENTER + 'px}' +
            '#home.bq-rails-on .bq-rail{display:flex;flex-direction:column;gap:14px;flex:0 0 var(--bq-rail-w,260px);width:var(--bq-rail-w,260px);min-width:0;' +
                'position:sticky;top:16px;align-self:flex-start;height:calc(100vh - 32px);height:calc(100dvh - 32px);' +
                'max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow-x:hidden;overflow-y:auto;text-align:left;' +
                'scrollbar-width:thin;font-size:.9rem;color:var(--text)}' +
            // Ticker on: rails start 48px down, so leave 64px (48 top + 16 bottom).
            'body.ticker-visible #home.bq-rails-on .bq-rail{height:calc(100vh - 64px);height:calc(100dvh - 64px);' +
                'max-height:calc(100vh - 64px);max-height:calc(100dvh - 64px)}' +
            '.bq-rail-card{background:var(--card-bg);border:1px solid var(--border);border-radius:14px;padding:14px;min-width:0}' +
            '.bq-rail-fill{flex:1 1 auto;display:flex;flex-direction:column;min-height:0}' +
            '.bq-rail-card h3{margin:0 0 10px;font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--text-muted);font-weight:800;display:flex;justify-content:space-between;align-items:center;gap:8px}' +
            '.bq-rail-card h3 small{font-size:.65rem;font-weight:700;letter-spacing:0;text-transform:none;color:var(--text-faint)}' +
            '.bq-rail-card h3.bq-rail-lb-head{cursor:pointer;border-radius:6px;flex-wrap:wrap;row-gap:2px}transition:color .15s ease}' +
            '.bq-rail-card h3.bq-rail-lb-head:hover,.bq-rail-card h3.bq-rail-lb-head:focus-visible{color:var(--accent,#f7931a)}' +
            '.bq-rail-card h3.bq-rail-lb-head:focus-visible{outline:2px solid var(--accent,#f7931a);outline-offset:2px}' +
            '.bq-rail button.bq-rail-row{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:9px 10px;border-radius:9px;cursor:pointer;color:var(--text);font-size:.92rem;font-weight:600;min-width:0;overflow:hidden}' +
            '.bq-rail button.bq-rail-row:hover,.bq-rail button.bq-rail-row:focus-visible{background:var(--accent-bg,rgba(247,147,26,.1))}' +
            '.bq-rail button.bq-rail-row:focus-visible{outline:2px solid var(--accent)}' +
            '.bq-rr-full,.bq-rr-short{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
            '.bq-rr-short{display:none}' +
            '.bq-rail-row .bq-rr-sub{margin-left:auto;font-size:.7rem;color:var(--text-faint);font-weight:600;white-space:nowrap}' +
            '.bq-rail-row .bq-rr-badge{margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#ef4444;color:#fff;font-size:.68rem;font-weight:800;line-height:18px;text-align:center;flex:0 0 auto}' +
            '.bq-rail-row .bq-rr-badge[hidden]{display:none !important}' +
            '.bq-rail-row.is-done{opacity:.6}' +
            '.bq-rail-row.is-done .bq-rr-check{color:#22c55e}' +
            '.bq-rr-check{width:1.1em;flex:0 0 auto;text-align:center;color:var(--text-faint)}' +
            '.bq-rail-streak{display:flex;align-items:baseline;gap:10px}' +
            '.bq-rail-streak b{font-size:2.15rem;color:var(--accent);line-height:1}' +
            '.bq-rail-streak span{color:var(--text-muted);font-size:.92rem}' +
            '.bq-rail-lb{display:flex;align-items:center;gap:8px;padding:8px 8px}' +
            '.bq-rail-lb .r{width:2.4em;flex:0 0 auto;color:var(--text-muted);font-weight:800;font-size:.8rem}' +
            '.bq-rail-lb .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
            '.bq-rail-lb .x{color:var(--text-faint);font-size:.75rem;white-space:nowrap;flex:0 0 auto}' +
            '#bqRailChat{flex:1 1 auto}' +
            '.bq-rail-chat-card .bq-rail-open{margin-top:auto}' +
            '.bq-rail-msg{padding:7px 0;border-top:1px solid var(--border);line-height:1.35;font-size:.9rem;word-break:break-word}' +
            '.bq-rail-msg:first-of-type{border-top:0}' +
            '.bq-rail-msg b{color:#6366f1;font-size:.78rem}' +
            '.bq-rail-empty{color:var(--text-faint);font-size:.82rem}' +
            /* Price and block: full numbers, never ellipsis. Narrow rails stack. */
            '.bq-rail-btc{display:grid;grid-template-columns:1fr 1fr;gap:8px}' +
            '.bq-rail-btc.is-stacked{grid-template-columns:1fr}' +
            '.bq-rail-btc div{background:var(--bg-side,transparent);border:1px solid var(--border);border-radius:10px;padding:8px 10px;min-width:0}' +
            '.bq-rail-btc small{display:block;color:var(--text-faint);font-size:.65rem;font-weight:700;text-transform:uppercase}' +
            '.bq-rail-btc strong{font-variant-numeric:tabular-nums;letter-spacing:-0.01em;line-height:1.2;color:var(--heading,var(--text));display:block;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:clip;font-size:1.05rem}' +
            /* Slim / sidebar-open at 1280: denser cards, truncated names, no chat preview or XP. */
            '#home.bq-rails-compact .bq-rail{gap:10px;font-size:.78rem}' +
            '#home.bq-rails-compact .bq-rail-card{padding:8px;border-radius:12px}' +
            '#home.bq-rails-compact .bq-rail-card h3{margin-bottom:6px}' +
            '#home.bq-rails-compact .bq-rail-card h3 small{display:none}' +
            '#home.bq-rails-compact .bq-rail button.bq-rail-row{padding:5px 4px;gap:5px;font-size:.78rem}' +
            '#home.bq-rails-compact .bq-rail-row:has(.bq-rr-short) .bq-rr-full{display:none}' +
            '#home.bq-rails-compact .bq-rr-short{display:inline}' +
            '#home.bq-rails-compact .bq-rr-sub{display:none}' +
            '#home.bq-rails-compact .bq-rail-lb{padding:3px 2px;gap:4px}' +
            '#home.bq-rails-compact .bq-rail-lb .r{width:1.6em;font-size:.7rem}' +
            '#home.bq-rails-compact .bq-rail-lb .x{display:none}' +
            '#home.bq-rails-compact .bq-rail-chat-card{flex:0 0 auto}' +
            '#home.bq-rails-compact #bqRailChat{display:none}' +
            '#home.bq-rails-compact .bq-rail-streak b{font-size:1.35rem}' +
            '#home.bq-rails-compact .bq-rail-btc{grid-template-columns:1fr;gap:4px}' +
            '#home.bq-rails-compact .bq-rail-btc div{padding:6px 8px}' +
            '#home.bq-rails-compact .bq-rail-btc strong{font-size:.95rem}' +
            /* Keep the fixed scroll arrows and chat button off the right rail. */
            'body.bq-rails-on #chatOverlayBtn,body.bq-rails-on #backToTop,body.bq-rails-on #scrollToBottom{right:calc(var(--bq-rail-w,0px) + var(--bq-rail-pad,8px) + 10px)!important}' +
            'body.bq-rails-on #fabExpandBtn,body.bq-rails-on #fabMinimizeBtn,body.bq-rails-on.fab-tools-open #aiToolsBtn,body.bq-rails-on.fab-tools-open #dashboardFloatBtn,body.bq-rails-on.fab-tools-open #lbFloatBtn{right:calc(var(--bq-rail-w,0px) + var(--bq-rail-pad,8px) + 10px + 48px + 10px)!important}' +
            /* 603BTC mark sits under Today only while the rails are on. Hidden otherwise. */
            '#bqHomeLogo{display:none}' +
            '#home.bq-rails-on #bqHomeLogo{display:flex;justify-content:center;align-items:flex-start;width:100%;max-width:100%;margin:18px 0 8px;pointer-events:none}' +
            '#home.bq-rails-on #bqHomeLogo img{display:block;width:auto;height:auto;max-width:min(460px,100%);max-height:min(460px,calc(100dvh - 340px));object-fit:contain}' +
            '#bqRailAd{display:none;flex:0 0 auto}' +
            '#bqRailAd[data-active="1"]:has(.bq-ad-slot:not([hidden])){display:block}' +
            '#bqRailAd .bq-ad-slot{margin:0 auto;max-width:100%}' +
            '#bqRailBtcCard{flex:0 0 auto}';
        document.head.appendChild(st);
    }

    // ---- build DOM once ----
    function build() {
        if (built) return;
        var home = $('home');
        var inner = home && home.querySelector('.home-inner');
        if (!inner) return;
        injectCss();
        left = $('bqRailLeft');
        right = $('bqRailRight');
        if (left && right) {
            adHost = $('bqRailAd');
            left.addEventListener('click', onClick);
            right.addEventListener('click', onClick);
            left.addEventListener('keydown', onLbHeadKey);
            right.addEventListener('keydown', onLbHeadKey);
            placeLogo();
            built = true;
            return;
        }
        left = document.createElement('aside');
        left.id = 'bqRailLeft';
        left.className = 'bq-rail';
        left.setAttribute('aria-label', 'Go to, streak and chat');
        left.innerHTML =
            '<section class="bq-rail-card"><h3>Go to</h3>' +
                nav('learn', '🎓', 'Learn') + nav('quests', '⚔️', 'Quests') + nav('tctv', '📺', 'Timechain TV', 'TCTV') +
                nav('chat', '💬', 'Chat') + nav('citadel', '🏰', 'Citadel') + nav('inventory', '🎒', 'Inventory') +
            '</section>' +
            '<section class="bq-rail-card"><h3>Streak</h3><div class="bq-rail-streak" id="bqRailStreak"></div></section>' +
            '<section class="bq-rail-card bq-rail-fill bq-rail-chat-card"><h3>Chat <small>live</small></h3><div id="bqRailChat"></div>' +
                '<button type="button" class="bq-rail-row bq-rail-open" data-rail="chat"><span aria-hidden="true">💬</span><span class="bq-rr-full">Open chat</span><span class="bq-rr-short">Chat</span></button></section>';
        right = document.createElement('aside');
        right.id = 'bqRailRight';
        right.className = 'bq-rail';
        right.setAttribute('aria-label', 'Leaderboard, tools and Bitcoin');
        right.innerHTML =
            '<section class="bq-rail-card bq-rail-fill" id="bqRailTopCard"><h3 class="bq-rail-lb-head" id="bqRailLbHead" role="button" tabindex="0" aria-label="Open the full Leaderboard" title="Open the full Leaderboard">Leaderboard <small>XP, all time</small></h3><div id="bqRailTop"><div class="bq-rail-empty">Loading…</div></div></section>' +
            '<section class="bq-rail-card" id="bqRailTools"><h3>Tools</h3>' +
                '<button type="button" class="bq-rail-row" id="bqRailAi" data-rail="ai"><span aria-hidden="true">🤖</span><span class="bq-rr-full">AI Tools</span><span class="bq-rr-short">AI</span></button>' +
                '<button type="button" class="bq-rail-row" id="bqRailMetrics" data-rail="metrics"><span aria-hidden="true">📊</span><span class="bq-rr-full">Bitcoin Metrics</span><span class="bq-rr-short">Metrics</span></button>' +
                '<button type="button" class="bq-rail-row" id="bqRailBadges" data-rail="badges"><span aria-hidden="true">🏅</span><span class="bq-rr-full">Badges &amp; Progress</span><span class="bq-rr-short">Badges</span></button>' +
            '</section>' +
            '<section class="bq-rail-card" id="bqRailBtcCard"><h3>Bitcoin</h3><div class="bq-rail-btc" id="bqRailBtc"><div><small>Price</small><strong id="bqRailPrice">—</strong></div>' +
                '<div><small>Block</small><strong id="bqRailBlock">—</strong></div></div></section>' +
            '<div id="bqRailAd" aria-label="Advertisement"></div>';
        adHost = right.querySelector('#bqRailAd');
        home.insertBefore(left, inner);
        home.insertBefore(right, inner.nextSibling);
        [left, right].forEach(function (r) { r.addEventListener('click', onClick); r.addEventListener('keydown', onLbHeadKey); });
        placeLogo();
        built = true;
    }
    // Big 603BTC badge directly under the Today card. The wide layout is the
    // only place it shows; the CSS stays display:none until .bq-rails-on.
    function placeLogo() {
        var card = $('todayCard');
        if (!card || !card.parentNode) return;
        var logo = $('bqHomeLogo');
        if (!logo) {
            logo = document.createElement('div');
            logo.id = 'bqHomeLogo';
            logo.innerHTML = '<img src="/603btc-logo.png" alt="603BTC. Live free with BTC." width="500" height="500">';
        }
        if (card.nextSibling !== logo) card.parentNode.insertBefore(logo, card.nextSibling);
        fitHomeLogo();
    }
    function fitHomeLogo() {
        var logo = $('bqHomeLogo');
        var img = logo && logo.querySelector ? logo.querySelector('img') : null;
        if (!img || !img.style || !logo.getBoundingClientRect) return;
        img.style.maxHeight = '';
        var top = logo.getBoundingClientRect().top;
        var avail = (window.innerHeight || 800) - top - 20;
        if (avail > 460) avail = 460;
        if (avail < 140) avail = 140;
        img.style.maxHeight = Math.round(avail) + 'px';
    }
    // Small mark for phones, beside the Christmas tree when that slot exists,
    // otherwise in the same spot above Today. Wide screens hide it in CSS.
    function placePhoneLogo() {
        var today = $('todayCard');
        if (!today || !today.parentNode) return;
        var logo = $('bqPhoneLogo');
        if (!logo) {
            logo = document.createElement('div');
            logo.id = 'bqPhoneLogo';
            // Phone mark is 72px (seasonal-themes.js), so use the 144px copy instead of the 268 KB 500px PNG.
            logo.innerHTML = '<img src="/603btc-logo-144.png" alt="603BTC. Live free with BTC." width="144" height="144" decoding="async">';
        }
        var slot = $('seasonalThemeSlot');
        if (slot) {
            if (logo.parentNode !== slot) {
                if (logo.parentNode && logo.parentNode.removeChild) logo.parentNode.removeChild(logo);
                slot.insertBefore(logo, slot.firstChild);
            }
            return;
        }
        if (logo.parentNode !== today.parentNode) {
            if (logo.parentNode && logo.parentNode.removeChild) logo.parentNode.removeChild(logo);
            today.parentNode.insertBefore(logo, today);
        }
    }
    function nav(key, emoji, label, short) {
        var lab = '<span class="bq-rr-full">' + esc(label) + '</span>';
        if (short && short !== label) lab += '<span class="bq-rr-short">' + esc(short) + '</span>';
        var badge = key === 'inventory' ? '<span class="bq-rr-badge" data-inv-badge hidden></span>' : '';
        return '<button type="button" class="bq-rail-row" data-rail="' + key + '"><span aria-hidden="true">' + emoji + '</span>' + lab + badge + '</button>';
    }

    // ---- actions: reuse the app's own handlers ----
    // LEADERBOARD header on the Home right rail opens the full Leaderboard UI
    // (all leaderboards). Same path as the Home level/XP chip in auth-display.js:
    // open the existing #leaderboard panel via toggleLeaderboard, never close it.
    function openFullLeaderboard() {
        try {
            var panel = document.getElementById('leaderboard');
            var showing = panel && panel.classList.contains('open') && !panel.classList.contains('minimized');
            if (showing) return;
            if (typeof window.toggleLeaderboard === 'function') window.toggleLeaderboard();
            else if (typeof window.showLeaderboardAuto === 'function') window.showLeaderboardAuto();
        } catch (err) {}
    }
    function onLbHeadKey(e) {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        var lbHead = e.target && e.target.closest && e.target.closest('#bqRailTopCard h3.bq-rail-lb-head');
        if (!lbHead) return;
        e.preventDefault();
        openFullLeaderboard();
    }

    function onClick(e) {
        var lbHead = e.target.closest && e.target.closest('#bqRailTopCard h3.bq-rail-lb-head');
        if (lbHead) { openFullLeaderboard(); return; }
        var t = e.target.closest && e.target.closest('[data-rail],[data-rail-tile],[data-rail-uid]');
        if (!t) return;
        var k = t.getAttribute('data-rail');
        try {
            if (k === 'learn' && window.openHomeLearn) window.openHomeLearn();
            else if (k === 'quests' && window.showQuestHub) window.showQuestHub();
            else if (k === 'tctv' && typeof window.go === 'function') window.go('timechain-tv');
            else if (k === 'chat') {
                if (typeof window.toggleChatOverlay === 'function') window.toggleChatOverlay();
                else { window._pendingChatOpen = true; if (typeof window._loadDeferred === 'function') window._loadDeferred(); }
            }             else if (k === 'citadel' && window.openTodayQuest) window.openTodayQuest('citadel');
            else if (k === 'inventory') {
                // Nook/Inventory opens the Nook first; Inventory is its second tab.
                if (window.openTodayQuest) window.openTodayQuest('nook', 'shop');
                else if (typeof window.openNookInventory === 'function') window.openNookInventory();
            } else if (k === 'ai') {
                if (typeof window.toggleAITools === 'function') window.toggleAITools();
                else if (typeof window.showToast === 'function') window.showToast('AI Tools loading...');
            } else if (k === 'metrics') {
                if (typeof window.toggleDashboard === 'function') window.toggleDashboard();
            } else if (k === 'badges') {
                // Dec 26, 2026: Home Badges button opens the player's own Badges & Progress.
                if (typeof window.openMyBadges === 'function') window.openMyBadges();
                else if (typeof window.showToast === 'function') window.showToast('Badges loading...');
            }
            else if (t.getAttribute('data-rail-tile')) { var tile = $(t.getAttribute('data-rail-tile')); if (tile) tile.click(); }
            else if (t.getAttribute('data-rail-uid') && typeof window.showUserProfile === 'function') window.showUserProfile(t.getAttribute('data-rail-uid'));
        } catch (err) {}
    }

    // ---- paint: streak (local reads only) ----
    function paintStreak() {
        var el = $('bqRailStreak');
        if (!el) return;
        if (!isSignedIn()) {
            el.innerHTML = '<span class="bq-rail-guest"><span class="bq-rr-full">Sign in to start a streak.</span><span class="bq-rr-short">Sign in to start.</span></span>';
            return;
        }
        var s = 0;
        try { if (typeof currentUser !== 'undefined' && currentUser) s = currentUser.streak || 0; } catch (e) {}
        var compact = layout && layout.compact;
        if (s > 0) el.innerHTML = '<b>🔥 ' + s + '</b>' + (compact ? '' : '<span>day' + (s === 1 ? '' : 's') + ' in a row</span>');
        else el.innerHTML = compact ? '<span>No streak yet</span>' : '<span>Finish a quest today to start a streak.</span>';
    }

    function leaderboardSlots() {
        var rowH = layout && layout.compact ? LB_ROW_COMPACT : LB_ROW_COMFORT;
        var railH = (window.innerHeight || 800) - 32;
        var btc = $('bqRailBtcCard');
        var ad = $('bqRailAd');
        var btcH = (btc && btc.offsetHeight) ? btc.offsetHeight : 132;
        var tools = $('bqRailTools');
        if (tools && tools.offsetHeight) btcH += tools.offsetHeight + 14;
        var adH = 0;
        if (ad && ad.getAttribute('data-active') === '1' && ad.offsetHeight) adH = ad.offsetHeight;
        // Heading, card padding, the two gaps, and a few pixels so the last row is not cut.
        var reserved = btcH + adH + 14 * 2 + 56 + 8;
        return rowsThatFit(railH, reserved, rowH);
    }

    // ---- paint: leaderboard from the shared snapshot, as many rows as fit ----
    function paintTop() {
        var box = $('bqRailTop');
        if (!box) return;
        var doc = typeof window._lbSnapRead === 'function' ? window._lbSnapRead(LB_DOC) : null;
        var rows = (doc && doc.rows) || [];
        if (!rows.length) {
            box.innerHTML = '<div class="bq-rail-empty">' + (isSignedIn() ? 'Leaderboard loading…' : 'Sign in to see the top 10.') + '</div>';
            box.setAttribute('data-shown', '0');
            return;
        }
        var n = Math.min(leaderboardSlots(), rows.length);
        box.setAttribute('data-shown', String(n));
        box.innerHTML = rows.slice(0, n).map(function (r, i) {
            var rank = r.rank || i + 1;
            var medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '#' + rank;
            var uid = String(r.uid || '').replace(/[^A-Za-z0-9_-]/g, '');
            var xp = Number(r.points) || Number(r.value) || 0;
            return '<button type="button" class="bq-rail-row bq-rail-lb" data-rail-uid="' + uid + '" title="View profile">' +
                '<span class="r">' + medal + '</span><span class="n">' + esc(r.username || 'Anon') + '</span><span class="x">' + xp.toLocaleString() + ' XP</span></button>';
        }).join('');
    }
    function refreshTop() {
        paintTop();
        if (!isSignedIn()) return;
        if (typeof window._lbSnapRead !== 'function' || typeof window._lbSnapFetch !== 'function') return;
        var doc = window._lbSnapRead(LB_DOC);
        var fresh = doc && window._lbSnapFresh && window._lbSnapFresh(doc, LB_INTERVAL);
        var now = Date.now();
        if (fresh || now - lastLbTry < LB_INTERVAL / 3) return;
        lastLbTry = now;
        window._lbSnapFetch('xpAll').then(paintTop, function () {});
    }

    // ---- paint: chat preview from window._bqChatPreview (refreshHomeChatPreview) ----
    function paintChat() {
        var box = $('bqRailChat');
        if (!box) return;
        if (!isSignedIn()) {
            box.innerHTML = '<div class="bq-rail-empty">Sign in to say hi to the community.</div>';
            return;
        }
        var msgs = window._bqChatPreview;
        // Phil (Dec 16): everyone sees recent messages. "Say hi" is only the
        // empty state after a read found no messages; before any read lands,
        // show "Waiting for messages…" for every signed-in player.
        if (!msgs) {
            box.innerHTML = '<div class="bq-rail-empty">Waiting for messages…</div>';
            return;
        }
        if (!msgs.length) {
            box.innerHTML = '<div class="bq-rail-empty">Say hi to the community.</div>';
            return;
        }
        var last = msgs.slice(-3);
        box.innerHTML = '<button type="button" class="bq-rail-chat-preview" data-rail="chat" aria-label="Open full chat">' +
            last.map(function (m) {
                return '<span class="bq-rail-msg notranslate" translate="no"><b>' + esc(m.name) + '</b> ' + esc(m.text) + '</span>';
            }).join('') + '</button>';
    }
    // The preview is on screen only while the rails are active, signed in,
    // not compact (compact hides #bqRailChat), Home is showing, and the tab is visible.
    function chatPreviewVisible() {
        if (!active || !isSignedIn()) return false;
        if (layout && layout.compact) return false;
        if (document.hidden) return false;
        var h = $('home');
        if (!h || h.classList.contains('hidden')) return false;
        return true;
    }
    function startChatFeed() {
        if (!chatPreviewVisible()) return;
        // #475 made startUnreadTracker a no-op while chat is closed, so ask
        // global-chat.js for one bounded read of the last messages instead.
        if (typeof window.refreshHomeChatPreview === 'function') {
            var started = false;
            try { started = window.refreshHomeChatPreview() !== false; } catch (e) { started = true; }
            if (started) { lastPreviewTry = Date.now(); chatTries = 0; clearPreviewRetry(); return; }
        }
        // global-chat.js or Firestore not ready yet, or the read was skipped (60 s gap,
        // a read already running, hidden tab; L1 on #500): keep one retry chain going,
        // every 3 s, while the preview is on screen and still has no messages.
        if (chatRetryTimer || window._bqChatPreview) return;
        if (chatTries++ < 40) chatRetryTimer = setTimeout(function () {
            chatRetryTimer = null;
            if (active && !window._bqChatPreview) startChatFeed();
        }, 3000);
    }
    var previewWasVisible = false;
    function syncChatPreview() {
        if (!active) { previewWasVisible = false; return; }
        var vis = chatPreviewVisible();
        if (vis && !previewWasVisible) startChatFeed();
        previewWasVisible = vis;
    }

    function overflows(el) {
        // Leave a couple of pixels so the last digit is not flush with the clip edge.
        return !!(el && el.scrollWidth && el.clientWidth && el.scrollWidth > el.clientWidth + 1);
    }
    function fitBtc(el, stacked) {
        if (!el || !el.style) return;
        var size = stacked ? 18 : 16;
        var min = 12;
        el.style.fontSize = size + 'px';
        if (!el.scrollWidth || !el.clientWidth) return;
        var guard = 0;
        // Keep a few pixels of slack so the last digit is not flush with the box.
        while (el.scrollWidth + 4 > el.clientWidth && size > min && guard++ < 24) {
            size -= 0.5;
            el.style.fontSize = size + 'px';
        }
    }
    // Shrink the type until the whole price and the whole block height fit.
    // Stack to one column when the rail is narrow or a two-column value still overflows.
    function layoutBtc() {
        var box = $('bqRailBtc');
        if (!box || !box.classList) return;
        var railW = layout && layout.railW ? layout.railW : 280;
        var stack = railW < BTC_STACK_BELOW;
        box.classList.toggle('is-stacked', stack);
        fitBtc($('bqRailPrice'), stack);
        fitBtc($('bqRailBlock'), stack);
        if (!stack && (overflows($('bqRailPrice')) || overflows($('bqRailBlock')))) {
            box.classList.add('is-stacked');
            fitBtc($('bqRailPrice'), true);
            fitBtc($('bqRailBlock'), true);
        }
    }

    // ---- paint: BTC from nacho-live's existing poll ----
    function paintBtc() {
        var d = window._btcData || {};
        var price = Number(d.price) || 0, height = Number(d.height) || 0;
        if (!price || !height) {
            try {
                if (!price) price = parseFloat(localStorage.getItem('btc_last_price')) || 0;
                if (!height) height = parseInt(localStorage.getItem('btc_last_height'), 10) || 0;
            } catch (e) {}
        }
        var p = $('bqRailPrice'), b = $('bqRailBlock');
        if (p) p.textContent = price > 0 ? '$' + Math.round(price).toLocaleString() : '—';
        if (b) b.textContent = height > 0 ? Number(height).toLocaleString() : '—';
        layoutBtc();
    }

    function scheduleFit() {
        if (fitQueued || !active) return;
        fitQueued = 1;
        requestAnimationFrame(function () {
            fitQueued = 0;
            if (!active) return;
            paintTop();
            layoutBtc();
            fitHomeLogo();
        });
    }

    // ---- on/off ----
    function hideInvBadge() {
        var b = left && left.querySelector && left.querySelector('[data-inv-badge]');
        if (!b) return;
        if (b.setAttribute) b.setAttribute('hidden', '');
        b.hidden = true;
        if ('textContent' in b) b.textContent = '';
    }
    function syncAuthContent(force) {
        var signed = isSignedIn();
        if (!force && authShown === signed) return;
        authShown = signed;
        paintStreak(); paintTop(); paintChat(); paintBtc();
        if (!signed) {
            hideInvBadge();
            // Signed out: drop the previous player's preview so the next sign-in
            // starts from "Waiting for messages…" and asks for a fresh read.
            if (window._bqChatPreview) { try { window._bqChatPreview = null; } catch (e) {} }
            previewWasVisible = false;
            chatTries = 0;
            clearPreviewRetry();
            return;
        }
        refreshTop(); startChatFeed();
        if (typeof window.paintInventoryBadge === 'function') window.paintInventoryBadge();
    }
    function publishVars() {
        if (!layout) return;
        var root = document.documentElement;
        if (root && root.style && root.style.setProperty) {
            root.style.setProperty('--bq-rail-w', layout.railW + 'px');
            root.style.setProperty('--bq-rail-pad', layout.pad + 'px');
            root.style.setProperty('--bq-rail-gap', layout.gap + 'px');
        }
    }
    function activate() {
        if (active) return;
        build();
        if (!built) return;
        active = true;
        publishVars();
        var home = $('home');
        if (home) {
            home.classList.remove('bq-rails-off');
            home.classList.add('bq-rails-on');
        }
        if (document.documentElement && document.documentElement.classList) document.documentElement.classList.remove('bq-rails-off');
        if (document.body) document.body.classList.add('bq-rails-on');
        if (adHost) adHost.setAttribute('data-active', '1');
        // Move the one existing home ad slot into the rail.
        var slot = $('bqAadsHome');
        if (slot && adHost && slot.parentNode !== adHost) adHost.appendChild(slot);
        syncAuthContent(true);
        placeLogo();
        scheduleFit();
        if (window.ResizeObserver && adHost) {
            var ro = new ResizeObserver(scheduleFit);
            ro.observe(adHost);
            var btcCard = $('bqRailBtcCard');
            if (btcCard) ro.observe(btcCard);
            var toolsCard = $('bqRailTools');
            if (toolsCard) ro.observe(toolsCard);
            obs.push(ro);
        }
        document.addEventListener('bq:chat-preview', paintChat);
        document.addEventListener('bq:btc-data', paintBtc);
        document.addEventListener('visibilitychange', syncChatPreview);
        previewWasVisible = chatPreviewVisible();
        timers.push(setInterval(function () {
            var h = $('home');
            if (document.hidden || !h || h.classList.contains('hidden')) return;
            paintStreak(); paintBtc(); refreshTop();
            // Preview refresh every 3 min while it is on screen. Players who
            // have used chat already get the 3-min closed-chat read.
            var usedChat = false;
            try { usedChat = !!localStorage.getItem('hasUsedChat'); } catch (e) {}
            if (!usedChat && Date.now() - lastPreviewTry >= PREVIEW_INTERVAL && chatPreviewVisible()) {
                startChatFeed();
            }
        }, 30000));
    }
    function deactivate() {
        if (!active) return;
        active = false;
        authShown = null;
        var home = $('home');
        if (home) {
            home.classList.remove('bq-rails-on');
            home.classList.remove('bq-rails-compact');
            home.classList.add('bq-rails-off');
        }
        if (document.body) document.body.classList.remove('bq-rails-on');
        if (document.documentElement && document.documentElement.classList) {
            document.documentElement.classList.remove('bq-rails-compact');
        }
        if (adHost) adHost.setAttribute('data-active', '0');
        // Give the ad slot back to the center column, right after the hero.
        var slot = $('bqAadsHome'), hero = $('homeHero');
        if (slot && hero && hero.parentNode && slot.parentNode === adHost) {
            hero.parentNode.insertBefore(slot, hero.nextSibling);
        }
        obs.forEach(function (o) { o.disconnect(); }); obs = [];
        timers.forEach(clearInterval); timers = [];
        document.removeEventListener('bq:chat-preview', paintChat);
        document.removeEventListener('bq:btc-data', paintBtc);
        document.removeEventListener('visibilitychange', syncChatPreview);
        previewWasVisible = false;
        clearPreviewRetry();
    }
    function fits() {
        if (window.innerWidth < MIN_VIEWPORT) return false;
        var main = $('main');
        var w = (main && main.clientWidth) || window.innerWidth;
        // Border-box: horizontal padding and gaps come out of #main's width.
        // Give leftover to the rails first, then grow gap and padding, never the 650px column.
        var railW = Math.floor((w - CENTER - 2 * PAD_MIN - 2 * GAP_MIN) / 2);
        if (railW < RAIL_MIN) { layout = null; return false; }
        var pad = PAD_MIN, gap = GAP_MIN;
        if (railW > RAIL_MAX) {
            var extra = w - CENTER - 2 * RAIL_MAX - 2 * PAD_MIN - 2 * GAP_MIN;
            var gapAdd = Math.min(GAP_MAX - GAP_MIN, Math.floor(extra / 2));
            gap = GAP_MIN + gapAdd;
            extra -= gapAdd * 2;
            var padAdd = Math.min(PAD_MAX - PAD_MIN, Math.floor(extra / 2));
            pad = PAD_MIN + padAdd;
            railW = RAIL_MAX;
        }
        layout = { railW: railW, pad: pad, gap: gap, compact: railW < COMPACT_BELOW, mainW: w };
        return true;
    }
    function applyLayout() {
        if (!layout) return;
        publishVars();
        var home = $('home');
        if (home && home.classList) home.classList.toggle('bq-rails-compact', !!layout.compact);
        if (document.documentElement && document.documentElement.classList) {
            document.documentElement.classList.toggle('bq-rails-compact', !!layout.compact);
        }
        if (active) { paintStreak(); paintBtc(); scheduleFit(); }
    }
    function evaluate() {
        if (fits()) {
            var first = !active;
            activate();
            applyLayout();
            if (!first) syncAuthContent(false);
        } else deactivate();
        if (typeof window.syncFabToolsToggle === 'function') window.syncFabToolsToggle();
        syncChatPreview();
    }

    var tick = 0;
    // Trailing throttle, not a debounce (QA Dec 17, #500 items 6, 7, 11). Other code
    // rewrites the body class every ~40 ms (popup-stack.js sync), and restarting the
    // 120 ms timer on every rewrite meant evaluate() could wait minutes. Now the first
    // trigger runs evaluate() 120 ms later, and triggers in between do not delay it.
    function schedule() {
        if (tick) return;
        tick = setTimeout(function () { tick = 0; evaluate(); }, 120);
    }
    function init() {
        if (!window.matchMedia) return;
        window.addEventListener('resize', schedule);
        var sb = $('sidebar');
        if (sb) sb.addEventListener('transitionend', schedule);
        // QA item 11 (#500, Dec 17): after a phone -> desktop resize while signed in, the
        // rails never turned on. Watch the size of #main and the sidebar too, so a width
        // change re-checks the layout even when no resize event reaches the window.
        if (window.ResizeObserver) {
            try {
                var sizeRo = new ResizeObserver(schedule);
                var mainEl = $('main');
                if (mainEl) sizeRo.observe(mainEl);
                if (sb) sizeRo.observe(sb);
            } catch (e) {}
        }
        try {
            var wideMq = window.matchMedia('(min-width: ' + MIN_VIEWPORT + 'px)');
            if (wideMq) {
                if (wideMq.addEventListener) wideMq.addEventListener('change', schedule);
                else if (wideMq.addListener) wideMq.addListener(schedule);
            }
        } catch (e) {}
        if (window.MutationObserver) {
            var cls = new MutationObserver(schedule);
            cls.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            if (document.body) cls.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
        placePhoneLogo();
        evaluate();
        watchAuth();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
    window._bqRails = {
        evaluate: evaluate,
        isActive: function () { return active; },
        layout: function () { return layout; },
        rowsThatFit: rowsThatFit,
        btcStacks: function (railW) { return railW < BTC_STACK_BELOW; }
    };
})();
