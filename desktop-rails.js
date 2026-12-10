// © 2024-2026 603BTC LLC. All rights reserved.
// Desktop side rails for Home at 1280px and wider, signed in or signed out.
// The column layout itself is in the page CSS so it paints before this
// deferred script runs. This file fills the columns and turns them off only
// when #main is too narrow for the 650px center plus two rails.
// Shows only when the viewport is 1280px or wider AND #main is wide enough to
// hold the 650px home column (never shrunk) plus two rails. Rails scale from
// a slim compact width (sidebar open at 1280) up to 280px. At the narrow end
// typography tightens, names truncate, TOP 10 hides XP, and the chat preview
// hides (the Open chat button stays). Phones and narrow layouts never
// show any of this. Signed-out visitors get the same columns with public
// navigation and sign-in prompts. No Firestore read or listener is started
// for them. Signed-in, it adds no Firestore listeners and no new reads
// beyond the leaderboard snapshot doc the leaderboard already caches:
//   quests   -> mirrors the Today tiles (#em-quick-actions) already on the page
//   streak   -> currentUser.streak
//   TOP 10   -> localStorage cache btc_lb_snap_lb_xp_alltime (ranking.js), one
//               stats/lb_xp_alltime get() only when that cache is stale
//   chat     -> the existing 10-message unread tracker in global-chat.js
//   BTC      -> window._btcData (nacho-live.js already polls it every minute)
//   ad       -> the existing #bqAadsHome slot, moved here by ads.js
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
    var layout = null;
    var LB_DOC = 'lb_xp_alltime';
    var LB_INTERVAL = 15 * 60 * 1000;
    var built = false;
    var active = false;
    var left, right, adHost;
    var timers = [];
    var obs = [];
    var lastLbTry = 0;
    var chatTries = 0;
    var authShown = null;

    var QUEST_TILES = [
        ['todayTrifectaBtn', '🎯', 'Daily Trifecta', '', 'Trifecta'],
        ['nqSpinBtn', '🎡', 'Daily Spin', '', 'Spin'],
        ['tctvWatchBtn', '📺', 'Watch Timechain TV', 'tctvWatchSub', 'Watch TV'],
        ['todayPredictBtn', '📈', 'Predict Price', '', 'Predict'],
        ['sayHiBtn', '👋', 'Say hi!', '', 'Say hi'],
        ['todayFlexBtn', '🏆', 'Flex', 'todayFlexSub', 'Flex'],
        ['todayExploreBtn', '🧭', 'Explore', 'todayExploreSub', 'Explore']
    ];

    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function $(id) { return document.getElementById(id); }
    function isSignedIn() {
        var h = document.documentElement, b = document.body;
        return !!((h && h.classList.contains('home-signed-in')) || (b && b.classList.contains('home-signed-in')));
    }

    // ---- CSS (everything is behind the active class, so narrow = untouched) ----
    function injectCss() {
        if ($('bqRailsCss')) return;
        var st = document.createElement('style');
        st.id = 'bqRailsCss';
        st.textContent =
            '.bq-rail{display:none}' +
            '#home.bq-rails-on{flex-direction:row;align-items:flex-start;justify-content:center;' +
                'gap:var(--bq-rail-gap,8px);padding-left:var(--bq-rail-pad,8px);padding-right:var(--bq-rail-pad,8px)}' +
            '#home.bq-rails-on .home-inner{flex:0 0 ' + CENTER + 'px;min-width:' + CENTER + 'px;max-width:' + CENTER + 'px;width:' + CENTER + 'px}' +
            '#home.bq-rails-on .bq-rail{display:flex;flex-direction:column;gap:14px;flex:0 0 var(--bq-rail-w,260px);width:var(--bq-rail-w,260px);min-width:0;' +
                'position:sticky;top:16px;align-self:flex-start;max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow-x:hidden;overflow-y:auto;text-align:left;' +
                'scrollbar-width:thin;font-size:.85rem;color:var(--text)}' +
            '.bq-rail-card{background:var(--card-bg);border:1px solid var(--border);border-radius:14px;padding:12px;min-width:0;overflow:hidden}' +
            '.bq-rail-card h3{margin:0 0 8px;font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--text-muted);font-weight:800;display:flex;justify-content:space-between;align-items:center;gap:8px}' +
            '.bq-rail-card h3 small{font-size:.65rem;font-weight:700;letter-spacing:0;text-transform:none;color:var(--text-faint)}' +
            '.bq-rail button.bq-rail-row{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border-radius:9px;cursor:pointer;color:var(--text);font-size:.85rem;font-weight:600;min-width:0;overflow:hidden}' +
            '.bq-rail button.bq-rail-row:hover,.bq-rail button.bq-rail-row:focus-visible{background:var(--accent-bg,rgba(247,147,26,.1))}' +
            '.bq-rail button.bq-rail-row:focus-visible{outline:2px solid var(--accent)}' +
            '.bq-rr-full,.bq-rr-short{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
            '.bq-rr-short{display:none}' +
            '.bq-rail-row .bq-rr-sub{margin-left:auto;font-size:.7rem;color:var(--text-faint);font-weight:600;white-space:nowrap}' +
            '.bq-rail-row.is-done{opacity:.6}' +
            '.bq-rail-row.is-done .bq-rr-check{color:#22c55e}' +
            '.bq-rr-check{width:1.1em;flex:0 0 auto;text-align:center;color:var(--text-faint)}' +
            '.bq-rail-streak{display:flex;align-items:baseline;gap:8px}' +
            '.bq-rail-streak b{font-size:1.6rem;color:var(--accent);line-height:1}' +
            '.bq-rail-streak span{color:var(--text-muted);font-size:.8rem}' +
            '.bq-rail-lb{display:flex;align-items:center;gap:8px;padding:5px 6px}' +
            '.bq-rail-lb .r{width:2.2em;flex:0 0 auto;color:var(--text-muted);font-weight:800;font-size:.75rem}' +
            '.bq-rail-lb .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
            '.bq-rail-lb .x{color:var(--text-faint);font-size:.72rem;white-space:nowrap;flex:0 0 auto}' +
            '.bq-rail-msg{padding:5px 0;border-top:1px solid var(--border);line-height:1.3;word-break:break-word}' +
            '.bq-rail-msg:first-of-type{border-top:0}' +
            '.bq-rail-msg b{color:#6366f1;font-size:.75rem}' +
            '.bq-rail-empty{color:var(--text-faint);font-size:.78rem}' +
            '.bq-rail-btc{display:grid;grid-template-columns:1fr 1fr;gap:8px}' +
            '.bq-rail-btc div{background:var(--bg-side,transparent);border:1px solid var(--border);border-radius:10px;padding:8px;min-width:0}' +
            '.bq-rail-btc small{display:block;color:var(--text-faint);font-size:.65rem;font-weight:700;text-transform:uppercase}' +
            '.bq-rail-btc strong{font-size:.95rem;color:var(--heading,var(--text));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}' +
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
            '#home.bq-rails-compact #bqRailChat{display:none}' +
            '#home.bq-rails-compact .bq-rail-streak b{font-size:1.25rem}' +
            '#home.bq-rails-compact .bq-rail-btc{grid-template-columns:1fr;gap:4px}' +
            '#home.bq-rails-compact .bq-rail-btc div{padding:5px 6px;display:flex;align-items:baseline;justify-content:space-between;gap:8px}' +
            '#home.bq-rails-compact .bq-rail-btc small{display:inline}' +
            '#home.bq-rails-compact .bq-rail-btc strong{font-size:.85rem;overflow:visible;text-overflow:unset}' +
            /* the ad host takes no space unless the ad slot inside it is showing */
            'body.bq-rails-on #chatOverlayBtn{right:calc(var(--bq-rail-w,0px) + var(--bq-rail-pad,8px) + 10px)!important}' +            'body.bq-rails-on #fabExpandBtn,body.bq-rails-on #fabMinimizeBtn,body.bq-rails-on.fab-tools-open #aiToolsBtn,body.bq-rails-on.fab-tools-open #dashboardFloatBtn,body.bq-rails-on.fab-tools-open #lbFloatBtn{right:calc(var(--bq-rail-w,0px) + var(--bq-rail-pad,8px) + 10px + 48px + 10px)!important}' +            '#bqRailAd{display:none}' +
            '#bqRailAd[data-active="1"]:has(.bq-ad-slot:not([hidden])){display:block}' +
            '#bqRailAd .bq-ad-slot{margin:0 auto;max-width:100%}' +
            '.bq-rail-row .bq-rr-badge{margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#ef4444;color:#fff;font-size:.68rem;font-weight:800;line-height:18px;text-align:center;flex:0 0 auto}' +
            '.bq-rail-row .bq-rr-badge[hidden]{display:none !important}';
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
            built = true;
            return;
        }
        left = document.createElement('aside');
        left.id = 'bqRailLeft';
        left.className = 'bq-rail';
        left.setAttribute('aria-label', 'Quick navigation and today');
        left.innerHTML =
            '<section class="bq-rail-card"><h3>Go to</h3>' +
                nav('learn', '🎓', 'Learn') + nav('quests', '⚔️', 'Quests') + nav('tctv', '📺', 'Timechain TV', 'TCTV') +
                nav('chat', '💬', 'Chat') + nav('citadel', '🏰', 'Citadel') + nav('inventory', '🎒', 'Inventory') +
            '</section>' +
            '<section class="bq-rail-card"><h3>Today <small id="bqRailDone"></small></h3><div id="bqRailQuests"></div></section>' +
            '<section class="bq-rail-card"><h3>Streak</h3><div class="bq-rail-streak" id="bqRailStreak"></div></section>';
        right = document.createElement('aside');
        right.id = 'bqRailRight';
        right.className = 'bq-rail';
        right.setAttribute('aria-label', 'Leaderboard, chat and Bitcoin');
        right.innerHTML =
            '<section class="bq-rail-card"><h3>Top 10 <small>XP, all time</small></h3><div id="bqRailTop"><div class="bq-rail-empty">Loading…</div></div></section>' +
            '<section class="bq-rail-card"><h3>Chat <small>live</small></h3><div id="bqRailChat"></div>' +
                '<button type="button" class="bq-rail-row" data-rail="chat" style="margin-top:6px"><span aria-hidden="true">💬</span><span class="bq-rr-full">Open chat</span><span class="bq-rr-short">Chat</span></button></section>' +
            '<section class="bq-rail-card" id="bqRailTools"><h3>Tools</h3>' +
                '<button type="button" class="bq-rail-row" id="bqRailAi" data-rail="ai"><span aria-hidden="true">🤖</span><span class="bq-rr-full">AI Tools</span><span class="bq-rr-short">AI</span></button>' +
                '<button type="button" class="bq-rail-row" id="bqRailMetrics" data-rail="metrics"><span aria-hidden="true">📊</span><span class="bq-rr-full">Bitcoin Metrics</span><span class="bq-rr-short">Metrics</span></button>' +
            '</section>' +
            '<section class="bq-rail-card"><h3>Bitcoin</h3><div class="bq-rail-btc"><div><small>Price</small><strong id="bqRailPrice">—</strong></div>' +
                '<div><small>Block</small><strong id="bqRailBlock">—</strong></div></div></section>' +
            '<div id="bqRailAd" aria-label="Advertisement"></div>';
        adHost = right.querySelector('#bqRailAd');
        home.insertBefore(left, inner);
        home.insertBefore(right, inner.nextSibling);
        [left, right].forEach(function (r) { r.addEventListener('click', onClick); });
        built = true;
    }
    function nav(key, emoji, label, short) {
        var lab = '<span class="bq-rr-full">' + esc(label) + '</span>';
        if (short && short !== label) lab += '<span class="bq-rr-short">' + esc(short) + '</span>';
        var badge = key === 'inventory' ? '<span class="bq-rr-badge" data-inv-badge hidden></span>' : '';
        return '<button type="button" class="bq-rail-row" data-rail="' + key + '"><span aria-hidden="true">' + emoji + '</span>' + lab + badge + '</button>';
    }

    // ---- actions: reuse the app's own handlers ----
    function onClick(e) {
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
            } else if (k === 'citadel' && window.openTodayQuest) window.openTodayQuest('citadel');
            else if (k === 'inventory') {
                if (typeof window.openNookInventory === 'function') window.openNookInventory();
                else { window._pendingInventoryOpen = true; if (typeof window._loadDeferred === 'function') window._loadDeferred(); }
            } else if (k === 'ai') {
                if (typeof window.toggleAITools === 'function') window.toggleAITools();
                else if (typeof window.showToast === 'function') window.showToast('AI Tools loading...');
            } else if (k === 'metrics') {
                if (typeof window.toggleDashboard === 'function') window.toggleDashboard();
            }
            else if (t.getAttribute('data-rail-tile')) { var tile = $(t.getAttribute('data-rail-tile')); if (tile) tile.click(); }
            else if (t.getAttribute('data-rail-uid') && typeof window.showUserProfile === 'function') window.showUserProfile(t.getAttribute('data-rail-uid'));
        } catch (err) {}
    }

    // ---- paint: quests + streak (local reads only) ----
    function paintQuests() {
        var box = $('bqRailQuests');
        if (!box) return;
        var signed = isSignedIn();
        var done = 0, shown = 0, html = '';
        QUEST_TILES.forEach(function (q) {
            var el = $(q[0]);
            if (!el) return;
            if (el.getAttribute('data-em-hidden') || el.getAttribute('data-simplified-hidden')) return;
            var isDone = signed && el.classList.contains('is-done');
            var sub = signed && q[3] && $(q[3]) ? $(q[3]).textContent : '';
            shown++; if (isDone) done++;
            var name = '<span class="bq-rr-full">' + esc(q[2]) + '</span>';
            if (q[4] && q[4] !== q[2]) name += '<span class="bq-rr-short">' + esc(q[4]) + '</span>';
            html += '<button type="button" class="bq-rail-row' + (isDone ? ' is-done' : '') + '" data-rail-tile="' + q[0] + '">' +
                '<span class="bq-rr-check" aria-hidden="true">' + (isDone ? '✓' : q[1]) + '</span>' + name +
                (sub ? '<span class="bq-rr-sub">' + esc(sub) + '</span>' : '') + '</button>';
        });
        box.innerHTML = html || '<div class="bq-rail-empty">No quests yet.</div>';
        var d = $('bqRailDone');
        if (d) d.textContent = shown ? done + '/' + shown + ' done' : '';
    }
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

    // ---- paint: TOP 10 from the shared leaderboard snapshot ----
    function paintTop() {
        var box = $('bqRailTop');
        if (!box) return;
        var doc = typeof window._lbSnapRead === 'function' ? window._lbSnapRead(LB_DOC) : null;
        var rows = (doc && doc.rows) || [];
        if (!rows.length) {
            box.innerHTML = '<div class="bq-rail-empty">' + (isSignedIn() ? 'Leaderboard loading…' : 'Sign in to see the top 10.') + '</div>';
            return;
        }
        box.innerHTML = rows.slice(0, 10).map(function (r, i) {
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

    // ---- paint: chat preview from the existing unread-tracker listener ----
    function paintChat() {
        var box = $('bqRailChat');
        if (!box) return;
        if (!isSignedIn()) {
            box.innerHTML = '<div class="bq-rail-empty">Sign in to say hi to the community.</div>';
            return;
        }
        var msgs = window._bqChatPreview;
        if (!msgs || !msgs.length) {
            var used = false;
            try { used = !!localStorage.getItem('hasUsedChat'); } catch (e) {}
            box.innerHTML = '<div class="bq-rail-empty">' + (used ? 'Waiting for messages…' : 'Say hi to the community.') + '</div>';
            return;
        }
        var last = msgs.slice(-3);
        box.innerHTML = '<button type="button" class="bq-rail-chat-preview" data-rail="chat" aria-label="Open full chat">' +
            last.map(function (m) {
                return '<span class="bq-rail-msg"><b>' + esc(m.name) + '</b> ' + esc(m.text) + '</span>';
            }).join('') + '</button>';
    }
    function startChatFeed() {
        if (!isSignedIn()) return;
        // Same rule global-chat.js uses: the tracker only runs for people who have used chat.
        var used = false;
        try { used = !!localStorage.getItem('hasUsedChat'); } catch (e) {}
        if (!used) return;
        if (typeof window.startUnreadTracker === 'function') { try { window.startUnreadTracker(); } catch (e) {} return; }
        if (chatTries++ < 8) setTimeout(function () { if (active) startChatFeed(); }, 3000);
    }

    // ---- paint: BTC from nacho-live's existing poll ----
    function paintBtc() {
        var d = window._btcData || {};
        var p = $('bqRailPrice'), b = $('bqRailBlock');
        if (p) p.textContent = d.price ? '$' + Math.round(d.price).toLocaleString() : '—';
        if (b) b.textContent = d.height ? Number(d.height).toLocaleString() : '—';
    }

    // ---- on/off ----
    var raf = 0;
    function paintLocal() {
        if (!active || raf) return;
        raf = requestAnimationFrame(function () { raf = 0; paintQuests(); paintStreak(); });
    }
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
        paintQuests(); paintStreak(); paintTop(); paintChat(); paintBtc();
        if (!signed) { hideInvBadge(); return; }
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
        var tiles = $('em-quick-actions');
        if (tiles && window.MutationObserver) {
            var mo = new MutationObserver(paintLocal);
            mo.observe(tiles, { subtree: true, attributes: true, characterData: true, childList: true });
            obs.push(mo);
        }
        document.addEventListener('bq:chat-preview', paintChat);
        timers.push(setInterval(function () {
            var h = $('home');
            if (document.hidden || !h || h.classList.contains('hidden')) return;
            paintStreak(); paintBtc(); refreshTop();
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
        if (active) { paintStreak(); paintBtc(); }
    }
    function evaluate() {
        if (fits()) {
            var first = !active;
            activate();
            applyLayout();
            if (!first) syncAuthContent(false);
        } else deactivate();
        if (typeof window.syncFabToolsToggle === 'function') window.syncFabToolsToggle();
    }

    var tick = 0;
    function schedule() { clearTimeout(tick); tick = setTimeout(evaluate, 120); }
    function init() {
        if (!window.matchMedia) return;
        window.addEventListener('resize', schedule);
        var sb = $('sidebar');
        if (sb) sb.addEventListener('transitionend', schedule);
        if (window.MutationObserver) {
            var cls = new MutationObserver(schedule);
            cls.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            if (document.body) cls.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
        evaluate();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
    window._bqRails = { evaluate: evaluate, isActive: function () { return active; }, layout: function () { return layout; } };
})();
