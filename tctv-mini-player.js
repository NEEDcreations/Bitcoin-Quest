// © 2024-2026 603BTC LLC. All rights reserved.
// tctv-mini-player.js: Timechain TV mini-player (Jan 3 launch).
// Spec: TCTV mini-player spec for Jan 3 (Dec 30, 2026).
//
// When an eligible viewer leaves the TCTV screen while something is playing,
// the SAME player keeps going, shrunk into a docked mini-player. No second
// player or iframe is ever created: cleanupTimechainTV is skipped for that
// leave, and forumContainer writes are filtered so the live
// #tctv-video-container (and the ancestor chain down to it) is never removed
// or moved. Moving an iframe reloads it, and Safari has no moveBefore(), so
// the node is kept in place and only restyled (position: fixed).
//
// Who gets it: premium_config/tctv_mini_player { premium_only: true|false },
// read on the server and served by the existing tctvCh22Access callable as
// miniPlayerPremiumOnly. Missing doc, unreadable doc, or no answer = true
// (Premium only). Kid accounts and kid/classroom seats never get it.
//
// Rewards: no new heartbeat. tctv-watch.js keeps its single monitor and
// treats the docked mini-player as "on TV" (window._tctvMiniPlayerActive),
// with the same playing / visible / unmuted / 1x rules and the same server
// callable. The pot (tctv-drip.js) stays tied to the full TCTV screen.
(function () {
    'use strict';
    if (typeof window === 'undefined' || window.tctvMini) return;

    var MIN_SIZE = 200;            // YouTube Required Minimum Functionality: viewport >= 200x200
    var DESKTOP_W = 320;
    var DESKTOP_VIDEO_H = 200;     // spec says 180; YouTube needs >= 200 (see notes)
    var PHONE_BOX = 200;
    var BAR_H = 40;
    var MARGIN_DESKTOP = 24;
    var MARGIN_PHONE = 12;
    var TAP = 44;
    var CLOSED_KEY = 'tctv_mini_closed_session';
    var CORNER_KEY = 'tctv_mini_corner';
    var NOTE_KEY = 'tctv_mini_premium_line_dismissed';
    var ROOT_ID = 'tctvMini';
    var NOTE_ID = 'tctvMiniNote';
    var Z = 99990;                 // under the Premium checkout overlay (100000)

    var LINE_FREE = 'Mini-player (Premium): keep watching while you browse the app. Every video is still free to watch in the full player.';
    var LINE_FREE_CH22 = 'Mini-player (Premium): keep watching while you browse the app.';

    // ---------------------------------------------------------------- config
    // null = not answered yet (treated as the default, true).
    var premiumOnly = null;
    var configAsked = false;

    function premiumOnlyNow() { return premiumOnly !== false; }

    function readConfigAnswer(data) {
        // Only an explicit false opens the mini-player to everyone.
        return !(data && data.miniPlayerPremiumOnly === false);
    }

    function fetchConfig(cb) {
        var fns = null;
        try {
            if (typeof firebase !== 'undefined' && firebase && typeof firebase.functions === 'function') fns = firebase.functions();
        } catch (e) { fns = null; }
        if (!fns || typeof fns.httpsCallable !== 'function') { if (cb) cb(); return; }
        configAsked = true;
        try {
            fns.httpsCallable('tctvCh22Access')({}).then(function (res) {
                premiumOnly = readConfigAnswer(res && res.data);
                if (cb) cb();
            }, function () { premiumOnly = true; if (cb) cb(); });
        } catch (e2) { premiumOnly = true; if (cb) cb(); }
    }

    // ---------------------------------------------------------------- access
    var KIDS_BOOL_FLAGS = ['isMinor', 'under13', 'kids', 'isKids', 'kidsMode'];
    var KIDS_AGE_BANDS = ['under13', 'minor', 'child', 'kids', 'kid'];
    var KIDS_LABELS = ['kids', 'kid', 'child', 'family-child', 'minor'];
    var SEAT_BOOL_FLAGS = ['seat', 'isSeat', 'familySeat', 'classroomSeat', 'student', 'isStudent'];
    var SEAT_LABELS = ['student', 'seat', 'family-seat', 'classroom-seat', 'family-child'];
    var SEAT_ROLES = ['seat', 'member', 'child', 'kid', 'student'];

    function labelOf(u) {
        return String(u.accountType || u.planType || u.plan || u.role || u.mode || '').toLowerCase();
    }
    function isSeatMarker(o) {
        if (!o || typeof o !== 'object') return false;
        for (var i = 0; i < SEAT_BOOL_FLAGS.length; i++) if (o[SEAT_BOOL_FLAGS[i]] === true) return true;
        if (o.seatRole && SEAT_ROLES.indexOf(String(o.seatRole).toLowerCase()) !== -1) return true;
        if (typeof o.seatOf === 'string' && o.seatOf) return true;
        if (typeof o.planOwnerUid === 'string' && o.planOwnerUid) return true;
        return false;
    }
    // Same kids / seat rules as Channel 22 (tctv-bq-originals-channel.js).
    function isKidOrSeat(u) {
        if (!u || typeof u !== 'object') return false;
        var i;
        for (i = 0; i < KIDS_BOOL_FLAGS.length; i++) if (u[KIDS_BOOL_FLAGS[i]] === true) return true;
        var band = String(u.ageBand || u.age_band || '').toLowerCase();
        if (band && KIDS_AGE_BANDS.indexOf(band) !== -1) return true;
        if (KIDS_LABELS.indexOf(labelOf(u)) !== -1) return true;
        if (SEAT_LABELS.indexOf(labelOf(u)) !== -1) return true;
        if (isSeatMarker(u) || isSeatMarker(u.premium)) return true;
        try {
            var k = window.bqKidsAccount;
            if (k && typeof k.isKidsAccount === 'function' && k.isKidsAccount(u)) return true;
        } catch (e) {}
        try { if (document.body && document.body.classList.contains('kids-mode')) return true; } catch (e2) {}
        return false;
    }
    function userDoc() {
        try { if (typeof currentUser !== 'undefined' && currentUser) return currentUser; } catch (e) {}
        return window.currentUser || null;
    }
    function signedIn() {
        try { return !!(typeof firebase !== 'undefined' && firebase.auth && firebase.auth().currentUser); } catch (e) { return !!userDoc(); }
    }
    function isPremiumViewer() {
        try { if (typeof window.hasPremiumPerk === 'function' && window.hasPremiumPerk() === true) return true; } catch (e) {}
        var u = userDoc();
        if (u && u.premium && u.premium.active === true) return true;
        try { if (window._isAdminClaim === true) return true; } catch (e2) {}
        return false;
    }

    // Pure decision, tested in tests/test-tctv-mini-player.js.
    // input: { premiumOnly, premium, kid, signedIn }
    // returns { allow, line }  line = show the Legal Premium line instead.
    function decideAccess(inp) {
        var i = inp || {};
        if (i.kid) return { allow: false, line: false };
        if (i.premiumOnly === false) return { allow: true, line: false };
        if (i.premium) return { allow: true, line: false };
        return { allow: false, line: true };
    }
    function accessNow() {
        var u = userDoc();
        return decideAccess({ premiumOnly: premiumOnlyNow(), premium: isPremiumViewer(), kid: isKidOrSeat(u), signedIn: signedIn() });
    }

    // ---------------------------------------------------------------- state
    var s = {
        docked: false,
        kept: [],          // forumContainer child nodes that hold the live player
        path: [],          // ancestors from the kept child down to (not incl.) the video container
        hidden: [],
        ancStyles: [],        // siblings hidden while docked
        stationId: '',
        stationName: '',
        videoTitle: '',
        corner: 'br',
        autoMuted: false,
        wasMutedBeforeAuto: false,
        monitor: null,
        fcObserver: null,
        modalHidden: false,
        dragging: false
    };

    function fc() { return document.getElementById('forumContainer'); }
    function videoBox() { return document.getElementById('tctv-video-container'); }
    function root() { return document.getElementById(ROOT_ID); }
    function isPhone() { return Math.min(window.innerWidth, window.innerHeight) < 768 || window.innerWidth < 768; }

    function ss(key, val) {
        try {
            if (val === undefined) return sessionStorage.getItem(key);
            if (val === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, val);
        } catch (e) {}
        return null;
    }

    function currentStation() {
        try { if (typeof window.tctvCurrentStation === 'function') return String(window.tctvCurrentStation() || ''); } catch (e) {}
        return String(window._currentStation || '');
    }
    function stationName(id) {
        try {
            if (typeof window.tctvGetStation === 'function') {
                var st = window.tctvGetStation(id);
                if (st && st.name) return String(st.name);
            }
        } catch (e) {}
        var el = document.getElementById('tctv-station-name') || document.querySelector('.tctv-station-name');
        return el && el.textContent ? el.textContent.trim() : (id === 'bq-originals' ? 'BQ Originals' : 'Timechain TV');
    }
    function videoTitle() {
        var cands = ['tctv-now-playing-title', 'tctv-now-title', 'tctv-video-title'];
        for (var i = 0; i < cands.length; i++) {
            var el = document.getElementById(cands[i]);
            if (el && el.textContent && el.textContent.trim()) return el.textContent.trim();
        }
        var yt = window._tctvYtPlayer;
        try {
            if (yt && typeof yt.getVideoData === 'function') {
                var d = yt.getVideoData();
                if (d && d.title) return String(d.title);
            }
        } catch (e) {}
        var np = document.querySelector('#tctv-now-playing .tctv-np-title, #tctv-now-playing');
        if (np && np.textContent && np.textContent.trim().length < 160) return np.textContent.trim();
        return '';
    }

    function streamEl() {
        var m = window._tctvStreamPlayer;
        return m && typeof m.paused === 'boolean' ? m : null;
    }
    function isPlaying() {
        var m = streamEl();
        if (m) return !m.paused && !m.ended;
        var p = window._tctvYtPlayer;
        if (p && typeof p.getPlayerState === 'function') {
            try { var st = p.getPlayerState(); return st === 1 || st === 3; } catch (e) { return false; }
        }
        return false;
    }
    function isMuted() {
        var m = streamEl();
        if (m) return !!m.muted || m.volume === 0;
        var p = window._tctvYtPlayer;
        try { if (p && typeof p.isMuted === 'function') return !!p.isMuted(); } catch (e) {}
        return false;
    }
    function setMuted(on) {
        var m = streamEl();
        if (m) { try { m.muted = !!on; } catch (e) {} return; }
        var p = window._tctvYtPlayer;
        try {
            if (p && on && typeof p.mute === 'function') p.mute();
            else if (p && !on && typeof p.unMute === 'function') p.unMute();
        } catch (e2) {}
    }
    function setPaused(pause) {
        var m = streamEl();
        if (m) { try { if (pause) m.pause(); else { var pr = m.play(); if (pr && pr.catch) pr.catch(function () {}); } } catch (e) {} return; }
        var p = window._tctvYtPlayer;
        try {
            if (p && pause && typeof p.pauseVideo === 'function') p.pauseVideo();
            else if (p && !pause && typeof p.playVideo === 'function') p.playVideo();
        } catch (e2) {}
    }

    // ------------------------------------------------- keep the player alive
    // forumContainer writes are filtered while docked: kept nodes stay where
    // they are (never detached, so the iframe never reloads), everything else
    // is replaced by the new content.
    var guardInstalled = false;
    function installGuard() {
        if (guardInstalled) return;
        var box = fc();
        if (!box) return;
        guardInstalled = true;
        var ih = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
        var tc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
        function keptSet() { return s.kept; }
        function dropOthers() {
            var keep = keptSet();
            Array.prototype.slice.call(box.childNodes).forEach(function (n) {
                if (keep.indexOf(n) === -1) box.removeChild(n);
            });
        }
        Object.defineProperty(box, 'innerHTML', {
            configurable: true,
            get: function () { return ih.get.call(this); },
            set: function (v) {
                if (!s.docked || this !== box) { ih.set.call(this, v); return; }
                dropOthers();
                if (v === '' || v == null) return;
                var tpl = document.createElement('template');
                ih.set.call(tpl, String(v));
                box.appendChild(tpl.content);
            }
        });
        Object.defineProperty(box, 'textContent', {
            configurable: true,
            get: function () { return tc.get.call(this); },
            set: function (v) {
                if (!s.docked || this !== box) { tc.set.call(this, v); return; }
                dropOthers();
                if (v) box.appendChild(document.createTextNode(String(v)));
            }
        });
        if (typeof box.replaceChildren === 'function') {
            box.replaceChildren = function () {
                if (!s.docked) { Node.prototype.replaceChildren.apply(this, arguments); return; }
                dropOthers();
                for (var i = 0; i < arguments.length; i++) {
                    var a = arguments[i];
                    box.appendChild(typeof a === 'string' ? document.createTextNode(a) : a);
                }
            };
        }
        var origRemoveChild = box.removeChild;
        box.removeChild = function (child) {
            if (s.docked && s.kept.indexOf(child) !== -1) return child;
            return origRemoveChild.call(this, child);
        };
        // Pages that hide forumContainer (Home, channel pages) must not hide the
        // docked player: the class below forces it visible.
        if (typeof MutationObserver === 'function') {
            s.fcObserver = new MutationObserver(function () {
                if (!s.docked) return;
                if (!box.classList.contains('tctv-mini-fc')) box.classList.add('tctv-mini-fc');
                if (!videoBox() || !videoBox().isConnected) undock(true);
            });
            s.fcObserver.observe(box, { attributes: true, attributeFilter: ['style', 'class'], childList: true });
        }
    }

    function keepPlayerInPlace() {
        var box = fc();
        var vb = videoBox();
        if (!box || !vb || !box.contains(vb)) return false;
        s.kept = Array.prototype.slice.call(box.childNodes);
        // Ancestors between the kept child and the video container.
        s.path = [];
        var n = vb.parentNode;
        while (n && n !== box) { s.path.push(n); n = n.parentNode; }
        // Hide every sibling along the path so only the video shows.
        s.hidden = [];
        var child = vb;
        var parent = vb.parentNode;
        while (parent) {
            Array.prototype.slice.call(parent.children).forEach(function (sib) {
                if (sib !== child && sib.id !== ROOT_ID) {
                    s.hidden.push([sib, sib.style.getPropertyValue('display'), sib.style.getPropertyPriority('display')]);
                    sib.style.setProperty('display', 'none', 'important');
                    sib.setAttribute('data-tctv-mini-hidden', '1');
                }
            });
            if (parent === box) break;
            child = parent;
            parent = parent.parentNode;
        }
        s.path.forEach(function (a) {
            if (!a.classList) return;
            a.classList.add('tctv-mini-ancestor');
            // Page CSS sets display:flex !important on #tctv-page and the sticky
            // header; an inline !important wins over any stylesheet rule.
            s.ancStyles.push([a, a.style.getPropertyValue('display'), a.style.getPropertyPriority('display')]);
            a.style.setProperty('display', 'contents', 'important');
        });
        box.classList.add('tctv-mini-fc');
        vb.classList.add('tctv-mini-dock');
        // #main uses contain:content, which traps position:fixed descendants in
        // its stacking context, so body overlays such as #lqHub (z 9500) paint
        // over the docked video. Lift containment on ancestors while docked.
        s.containLift = [];
        var up = box.parentNode;
        while (up && up.nodeType === 1 && up !== document.documentElement) {
            var cs = window.getComputedStyle(up);
            if (cs.contain && cs.contain !== 'none') {
                s.containLift.push([up, up.style.getPropertyValue('contain'), up.style.getPropertyPriority('contain')]);
                up.style.setProperty('contain', 'none', 'important');
            }
            up = up.parentNode;
        }
        return true;
    }

    function restorePlayerPlace() {
        var box = fc();
        var vb = videoBox();
        s.hidden.forEach(function (h) {
            h[0].removeAttribute('data-tctv-mini-hidden');
            if (h[1]) h[0].style.setProperty('display', h[1], h[2]); else h[0].style.removeProperty('display');
        });
        s.hidden = [];
        s.path.forEach(function (a) { if (a.classList) a.classList.remove('tctv-mini-ancestor'); });
        s.ancStyles.forEach(function (h) {
            if (h[1]) h[0].style.setProperty('display', h[1], h[2]); else h[0].style.removeProperty('display');
        });
        s.ancStyles = [];
        s.path = [];
        (s.containLift || []).forEach(function (h) {
            if (h[1]) h[0].style.setProperty('contain', h[1], h[2]); else h[0].style.removeProperty('contain');
        });
        s.containLift = [];
        if (box) box.classList.remove('tctv-mini-fc');
        if (vb) {
            vb.classList.remove('tctv-mini-dock');
            ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'z-index', 'border-radius', 'box-shadow', 'visibility'].forEach(function (p) {
                vb.style.removeProperty(p);
            });
        }
        s.kept = [];
    }

    // ---------------------------------------------------------------- layout
    function css() {
        if (document.getElementById('tctvMiniCSS')) return;
        var st = document.createElement('style');
        st.id = 'tctvMiniCSS';
        st.textContent =
            '#forumContainer.tctv-mini-fc{display:block!important;position:relative!important;z-index:' + Z + '!important;animation:none!important;}' +
            '.tctv-mini-ancestor{display:contents!important;}' +
            '#tctv-video-container.tctv-mini-dock{position:fixed!important;z-index:' + Z + '!important;margin:0!important;padding:0!important;' +
                'aspect-ratio:auto!important;flex:none!important;background:#000;overflow:hidden;border-radius:12px 12px 0 0;' +
                'box-shadow:0 6px 24px rgba(0,0,0,.45);}' +
            '#tctv-video-container.tctv-mini-dock.tctv-mini-behind{visibility:hidden!important;}' +
            '#tctv-video-container.tctv-mini-dock #tctv-swipe-overlay{display:none!important;}' +
            '#tctv-video-container.tctv-mini-dock #tctv-sync-btn,#tctv-video-container.tctv-mini-dock #tctv-sponsor-overlay,#tctv-video-container.tctv-mini-dock #tctv-unmute-hint{display:none!important;}' +
            '#tctv-video-container.tctv-mini-dock video,#tctv-video-container.tctv-mini-dock iframe{width:100%!important;height:100%!important;object-fit:contain;}' +
            '#' + ROOT_ID + '{position:fixed;z-index:' + (Z + 1) + ';display:flex;flex-direction:column;background:#0f172a;color:#f1f5f9;border:1px solid #334155;border-top:0;' +
                'border-radius:0 0 12px 12px;box-shadow:0 6px 24px rgba(0,0,0,.45);font:inherit;box-sizing:border-box;touch-action:none;}' +
            '#' + ROOT_ID + '.tctv-mini-behind{visibility:hidden!important;}' +
            '#' + ROOT_ID + ' .tctv-mini-title{font-size:.75rem;line-height:1.2;padding:4px 8px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:grab;}' +
            '#' + ROOT_ID + ' .tctv-mini-ctrls{display:flex;align-items:center;justify-content:space-around;gap:2px;flex:1;}' +
            '#' + ROOT_ID + ' button{min-width:' + TAP + 'px;min-height:32px;border:0;background:transparent;color:inherit;font-size:1rem;cursor:pointer;border-radius:8px;}' +
            '#' + ROOT_ID + ' button:focus-visible{outline:2px solid #f7931a;outline-offset:-2px;}' +
            '#' + NOTE_ID + '{position:fixed;z-index:' + (Z + 1) + ';max-width:300px;padding:10px 36px 10px 12px;border-radius:10px;background:#0f172a;color:#f1f5f9;' +
                'border:1px solid #f7931a;font-size:.8rem;line-height:1.35;box-shadow:0 6px 24px rgba(0,0,0,.45);}' +
            '#' + NOTE_ID + ' button{position:absolute;right:2px;top:2px;width:32px;height:32px;border:0;background:transparent;color:inherit;cursor:pointer;}' +
            'body[data-theme="light"] #' + ROOT_ID + ',body[data-theme="light"] #' + NOTE_ID + '{background:#fff;color:#0f172a;border-color:#cbd5e1;}' +
            '@media (prefers-reduced-motion:no-preference){#' + ROOT_ID + '{transition:left .18s ease,top .18s ease;}#tctv-video-container.tctv-mini-dock{transition:left .18s ease,top .18s ease;}}';
        document.head.appendChild(st);
    }

    function rectOf(el) {
        if (!el) return null;
        try {
            var cs = window.getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return null;
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            return r;
        } catch (e) { return null; }
    }

    function size() {
        if (isPhone()) return { w: PHONE_BOX, vh: PHONE_BOX, m: MARGIN_PHONE };
        return { w: DESKTOP_W, vh: DESKTOP_VIDEO_H, m: MARGIN_DESKTOP };
    }

    // Space reserved at the bottom: bottom nav, chat input, toasts.
    function bottomReserve() {
        var vh = window.innerHeight;
        var reserve = 0;
        var ids = ['bottomNav', 'chatInputBar', 'chat-input-bar', 'globalChatInput'];
        ids.forEach(function (id) {
            var r = rectOf(document.getElementById(id));
            if (r && r.top < vh && r.bottom >= vh - 2 && vh - r.top > reserve) reserve = vh - r.top;
        });
        var nav = document.querySelector('#bottomNav, .bottom-nav, nav.bottom-nav');
        var r2 = rectOf(nav);
        if (r2 && r2.bottom >= vh - 2 && vh - r2.top > reserve) reserve = vh - r2.top;
        var toasts = document.querySelectorAll('.toast, #toast, .toast-container, [class*="toast"]');
        for (var i = 0; i < toasts.length; i++) {
            var rt = rectOf(toasts[i]);
            if (rt && rt.bottom > vh - reserve - 120 && rt.top < vh && vh - rt.top > reserve) reserve = vh - rt.top;
        }
        if (isPhone() && reserve < 64) reserve = 64;
        return reserve;
    }
    function topReserve() {
        var r = 0;
        ['.mobile-bar', '#mobileBar', '.top-bar'].forEach(function (sel) {
            var b = rectOf(document.querySelector(sel));
            if (b && b.top <= 2 && b.bottom > r) r = b.bottom;
        });
        return r;
    }

    function cornerPos(corner) {
        var z = size();
        var total = z.vh + BAR_H + 22; // title line inside the bar area
        var vw = window.innerWidth, vh = window.innerHeight;
        var left = corner.indexOf('r') !== -1 ? vw - z.w - z.m : z.m;
        var top = corner.indexOf('b') !== -1 ? vh - bottomReserve() - total - z.m : topReserve() + z.m;
        left = Math.max(4, Math.min(left, vw - z.w - 4));
        top = Math.max(4, Math.min(top, vh - total - 4));
        return { left: left, top: top, w: z.w, vh: z.vh, total: total };
    }

    function place(corner) {
        if (drag && drag.moved) return;   // don't fight an in-progress drag
        var vb = videoBox();
        var r = root();
        if (!vb || !r) return;
        s.corner = corner || s.corner;
        var p = cornerPos(s.corner);
        vb.style.setProperty('left', p.left + 'px', 'important');
        vb.style.setProperty('top', p.top + 'px', 'important');
        vb.style.setProperty('right', 'auto', 'important');
        vb.style.setProperty('bottom', 'auto', 'important');
        vb.style.setProperty('width', p.w + 'px', 'important');
        vb.style.setProperty('height', p.vh + 'px', 'important');
        vb.style.setProperty('min-width', MIN_SIZE + 'px', 'important');
        vb.style.setProperty('min-height', MIN_SIZE + 'px', 'important');
        vb.style.setProperty('max-width', 'none', 'important');
        vb.style.setProperty('max-height', 'none', 'important');
        var barH = p.total - p.vh;
        r.style.left = p.left + 'px';
        r.style.top = (p.top + p.vh) + 'px';
        r.style.width = p.w + 'px';
        r.style.height = barH + 'px';
        var note = document.getElementById(NOTE_ID);
        if (note) placeNote(note);
    }

    function placeNote(note) {
        var vw = window.innerWidth, vh = window.innerHeight;
        var m = isPhone() ? MARGIN_PHONE : MARGIN_DESKTOP;
        note.style.right = m + 'px';
        note.style.bottom = (bottomReserve() + m) + 'px';
        note.style.left = 'auto';
        if (vw < 340) note.style.maxWidth = (vw - 2 * m) + 'px';
        void vh;
    }

    function savedCorner() {
        try { var c = localStorage.getItem(CORNER_KEY); if (/^(tl|tr|bl|br)$/.test(c || '')) return c; } catch (e) {}
        return 'br';
    }
    function saveCorner(c) { try { localStorage.setItem(CORNER_KEY, c); } catch (e) {} }

    // ---------------------------------------------------------------- controls
    function esc(t) {
        return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function buildBar() {
        var old = root();
        if (old) old.remove();
        var r = document.createElement('div');
        r.id = ROOT_ID;
        r.className = 'tctv-mini';
        r.setAttribute('role', 'region');
        r.setAttribute('aria-label', 'Timechain TV mini-player');
        var title = (s.stationName || 'Timechain TV') + (s.videoTitle ? ' · ' + s.videoTitle : '');
        r.innerHTML =
            '<div class="tctv-mini-title" data-tctv-mini-drag="1" title="' + esc(title) + '">' + esc(title) + '</div>' +
            '<div class="tctv-mini-ctrls">' +
            '<button type="button" data-tctv-mini="toggle" aria-label="Pause">&#10074;&#10074;</button>' +
            '<button type="button" data-tctv-mini="mute" aria-label="Mute">&#128266;</button>' +
            '<button type="button" data-tctv-mini="expand" aria-label="Expand to full Timechain TV">&#10530;</button>' +
            '<button type="button" data-tctv-mini="close" aria-label="Close mini-player">&#10005;</button>' +
            '</div>';
        r.addEventListener('click', onBarClick);
        r.addEventListener('pointerdown', onDragStart);
        document.body.appendChild(r);
        syncButtons();
    }

    function syncButtons() {
        var r = root();
        if (!r) return;
        var playing = isPlaying();
        var t = r.querySelector('[data-tctv-mini="toggle"]');
        if (t) { t.setAttribute('aria-label', playing ? 'Pause' : 'Play'); t.innerHTML = playing ? '&#10074;&#10074;' : '&#9654;'; }
        var muted = isMuted();
        var m = r.querySelector('[data-tctv-mini="mute"]');
        if (m) { m.setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); m.innerHTML = muted ? '&#128263;' : '&#128266;'; }
        var title = (s.stationName || 'Timechain TV');
        var vt = videoTitle() || s.videoTitle;
        if (vt) { s.videoTitle = vt; title += ' · ' + vt; }
        var tl = r.querySelector('.tctv-mini-title');
        if (tl && tl.textContent !== title) { tl.textContent = title; tl.setAttribute('title', title); }
    }

    function onBarClick(e) {
        if (s.dragMoved) { s.dragMoved = false; return; }
        var b = e.target && e.target.closest ? e.target.closest('[data-tctv-mini]') : null;
        if (!b) return;
        var a = b.getAttribute('data-tctv-mini');
        if (a === 'toggle') { setPaused(isPlaying()); setTimeout(syncButtons, 150); }
        else if (a === 'mute') { setMuted(!isMuted()); s.autoMuted = false; setTimeout(syncButtons, 150); }
        else if (a === 'expand') expand();
        else if (a === 'close') closeByUser();
    }

    // Tap on the video = expand.
    function onVideoTap(e) {
        if (!s.docked) return;
        var vb = videoBox();
        if (!vb || !(e.target === vb || vb.contains(e.target))) return;
        expand();
    }

    // Drag (bar or title) and snap to the nearest corner.
    var drag = null;
    function onDragStart(e) {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        var r = root();
        if (!r) return;
        drag = { x: e.clientX, y: e.clientY, left: parseFloat(r.style.left) || 0, top: (parseFloat(r.style.top) || 0) - size().vh, moved: false };
        try { r.setPointerCapture(e.pointerId); } catch (x) {}
        document.addEventListener('pointermove', onDragMove);
        document.addEventListener('pointerup', onDragEnd);
        document.addEventListener('pointercancel', onDragEnd);
    }
    function onDragMove(e) {
        if (!drag) return;
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
        if (!drag.moved) return;
        var vb = videoBox(), r = root();
        var left = drag.left + dx, top = drag.top + dy;
        if (vb) { vb.style.setProperty('left', left + 'px', 'important'); vb.style.setProperty('top', top + 'px', 'important'); }
        if (r) { r.style.left = left + 'px'; r.style.top = (top + size().vh) + 'px'; }
    }
    function onDragEnd() {
        document.removeEventListener('pointermove', onDragMove);
        document.removeEventListener('pointerup', onDragEnd);
        document.removeEventListener('pointercancel', onDragEnd);
        if (!drag) return;
        var moved = drag.moved;
        drag = null;
        if (!moved) return;
        s.dragMoved = true;
        var vb = videoBox();
        var rr = vb ? vb.getBoundingClientRect() : null;
        if (!rr) return;
        var cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
        var corner = (cy < window.innerHeight / 2 ? 't' : 'b') + (cx < window.innerWidth / 2 ? 'l' : 'r');
        saveCorner(corner);
        place(corner);
    }

    function onKey(e) {
        if (!s.docked) return;
        if (e.key === 'Escape') {
            var r = root();
            if (r && (r.contains(document.activeElement) || document.activeElement === document.body)) closeByUser();
        }
    }

    // ---------------------------------------------------------------- modals
    function modalOpen() {
        var sels = ['[aria-modal="true"]', '.modal-overlay', '.modal.active', '.modal.show', '#premiumModal', '[id*="premium"][class*="overlay"]', '#searchOverlay[data-open="1"]'];
        for (var i = 0; i < sels.length; i++) {
            var list = document.querySelectorAll(sels[i]);
            for (var j = 0; j < list.length; j++) {
                var el = list[j];
                if (el.id === ROOT_ID) continue;
                var r = rectOf(el);
                if (r && r.width >= window.innerWidth * 0.6 && r.height >= window.innerHeight * 0.5) return true;
            }
        }
        return false;
    }

    // ---------------------------------------------------------------- sound screens
    var SOUND_PAGES = ['pvp', 'beats', 'quiz', 'daily-quiz', 'cipher', 'ciphers', 'proof-of-play'];
    function onSoundScreen() {
        var page = String(window.currentPage || '').toLowerCase();
        var hash = String(window.location.hash || '').replace(/^#/, '').split(/[\/?]/)[0].toLowerCase();
        var p = page || hash;
        for (var i = 0; i < SOUND_PAGES.length; i++) if (p === SOUND_PAGES[i] || p.indexOf(SOUND_PAGES[i]) === 0) return true;
        if (document.querySelector('.quiz-answer, .quiz-answers, [data-quiz-answer], #quizContainer')) return true;
        return otherMediaPlaying();
    }
    function otherMediaPlaying() {
        var vb = videoBox();
        var list = document.querySelectorAll('video, audio');
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (vb && vb.contains(m)) continue;
            if (!m.paused && !m.ended && !m.muted && m.volume > 0) return true;
        }
        return false;
    }
    function applyAutoMute() {
        if (!s.docked) return;
        var want = onSoundScreen();
        if (want && !s.autoMuted && !isMuted()) {
            s.wasMutedBeforeAuto = false;
            setMuted(true);
            s.autoMuted = true;
        } else if (want && !s.autoMuted && isMuted()) {
            s.autoMuted = true;
            s.wasMutedBeforeAuto = true;
        } else if (!want && s.autoMuted) {
            if (!s.wasMutedBeforeAuto) setMuted(false);
            s.autoMuted = false;
        }
        // Another video or audio started: pause the mini-player.
        if (otherMediaPlaying() && isPlaying()) setPaused(true);
    }

    // ---------------------------------------------------------------- dock / undock
    function dock() {
        if (s.docked) return true;
        installGuard();
        css();
        if (!keepPlayerInPlace()) return false;
        s.docked = true;
        window._tctvMiniPlayerActive = true;
        s.stationId = currentStation();
        s.stationName = stationName(s.stationId);
        s.videoTitle = videoTitle();
        s.corner = savedCorner();
        buildBar();
        place(s.corner);
        document.addEventListener('click', onVideoTap, true);
        document.addEventListener('keydown', onKey);
        window.addEventListener('resize', onResize);
        s.monitor = setInterval(monitor, 1000);
        return true;
    }

    function onResize() { if (s.docked) place(s.corner); }

    function monitor() {
        if (!s.docked) return;
        var vb = videoBox();
        if (!vb || !vb.isConnected) { undock(true); return; }
        // Premium ended mid-session: checked on route change (see onRoute).
        applyAutoMute();
        var behind = modalOpen();
        if (behind !== s.modalHidden) {
            s.modalHidden = behind;
            var r = root();
            vb.classList.toggle('tctv-mini-behind', behind);
            if (r) r.classList.toggle('tctv-mini-behind', behind);
        }
        syncButtons();
        place(s.corner);
    }

    // Remove the mini-player UI and restore the kept nodes' styles.
    // stop=true also stops playback the way leaving TCTV does today.
    function undock(stop) {
        if (!s.docked) return;
        s.docked = false;
        window._tctvMiniPlayerActive = false;
        if (s.monitor) { clearInterval(s.monitor); s.monitor = null; }
        document.removeEventListener('click', onVideoTap, true);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('resize', onResize);
        if (s.autoMuted && !s.wasMutedBeforeAuto) setMuted(false);
        s.autoMuted = false;
        var r = root();
        if (r) r.remove();
        var kept = s.kept.slice();
        restorePlayerPlace();
        if (stop) {
            // Same as a normal leave: run the real cleanup, then drop the kept nodes.
            var real = window._tctvMiniRealCleanup;
            if (typeof real === 'function') { try { real(); } catch (e) {} }
            kept.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
            window._tctvActive = false;
            try { document.body.classList.remove('tctv-active'); } catch (e2) {}
        }
    }

    function closeByUser() {
        ss(CLOSED_KEY, '1');
        undock(true);
    }

    function expand() {
        var id = s.stationId || currentStation();
        try { if (id) localStorage.setItem('tctv_lastStation', id); } catch (e) {}
        s.expanding = true;
        if (typeof window.go === 'function') window.go('timechain-tv');
        else window.location.hash = '#timechain-tv';
    }

    // Returning to TCTV: put the same player back into a fresh full TCTV page.
    function restoreFull() {
        var box = fc();
        var kept = s.kept.slice();
        undock(false);
        if (!box) return;
        // Drop whatever is in forumContainer, then put the kept TCTV nodes back
        // (they were never detached, so the player keeps its position).
        Array.prototype.slice.call(box.childNodes).forEach(function (n) {
            if (kept.indexOf(n) === -1) box.removeChild(n);
        });
        box.style.display = 'block';
        window._tctvActive = true;
        document.body.classList.add('tctv-active');
        ss(CLOSED_KEY, null);
        s.expanding = false;
    }

    // ---------------------------------------------------------------- free line
    function showPremiumLine() {
        if (ss(NOTE_KEY) === '1') return;
        if (document.getElementById(NOTE_ID)) return;
        css();
        var n = document.createElement('div');
        n.id = NOTE_ID;
        n.setAttribute('role', 'note');
        var ch22 = currentStation() === 'bq-originals' || s.lastStation === 'bq-originals';
        var txt = document.createElement('span');
        txt.textContent = ch22 ? LINE_FREE_CH22 : LINE_FREE;
        n.appendChild(txt);
        var b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', 'Dismiss');
        b.innerHTML = '&#10005;';
        b.onclick = function () { ss(NOTE_KEY, '1'); n.remove(); };
        n.appendChild(b);
        document.body.appendChild(n);
        placeNote(n);
        setTimeout(function () { if (n.parentNode) n.remove(); }, 12000);
    }

    // ---------------------------------------------------------------- hooks
    function wrapLeave() {
        var leave = window.leaveTimechainTV;
        var cleanup = window.cleanupTimechainTV;
        // cleanupTimechainTV comes from the lazy timechain-tv.js, which can load
        // after leaveTimechainTV, so wrap it on its own whenever it shows up
        // (or is replaced).
        if (typeof cleanup === 'function' && !cleanup._tctvMini) {
            window._tctvMiniRealCleanup = cleanup;
            var wrappedCleanup = function () {
                if (s.docked) return;            // already docked: nothing to tear down
                if (s.pendingDock) {
                    s.pendingDock = false;
                    if (dock()) return;          // keep the same player running
                }
                return cleanup.apply(this, arguments);
            };
            wrappedCleanup._tctvMini = true;
            window.cleanupTimechainTV = wrappedCleanup;
        }
        if (typeof leave !== 'function' || leave._tctvMini) return;
        var wrappedLeave = function (nextId) {
            if (nextId === 'timechain-tv' || nextId === 'tv') return leave.apply(this, arguments);
            var active = !!(document.body && document.body.classList.contains('tctv-active')) || window._tctvActive === true;
            if (active && !s.docked) {
                s.lastStation = currentStation();
                var playing = isPlaying();
                var closed = ss(CLOSED_KEY) === '1';
                var acc = accessNow();
                if (playing && !closed && acc.allow && videoBox()) s.pendingDock = true;
                var showLine = playing && acc.line;
                var ret = leave.apply(this, arguments);
                s.pendingDock = false;
                if (showLine && !s.docked) showPremiumLine();
                return ret;
            }
            return leave.apply(this, arguments);
        };
        wrappedLeave._tctvMini = true;
        window.leaveTimechainTV = wrappedLeave;
    }

    function wrapRender() {
        var render = window.renderTimechainTV;
        if (typeof render !== 'function' || render._tctvMini) return;
        var wrapped = function () {
            if (s.docked) { restoreFull(); return; }
            ss(CLOSED_KEY, null);
            return render.apply(this, arguments);
        };
        wrapped._tctvMini = true;
        window.renderTimechainTV = wrapped;
    }

    // Route changes while docked: Premium ended -> close at the next route change.
    function onRoute() {
        if (!s.docked) return;
        var page = String(window.currentPage || '');
        if (page === 'timechain-tv' || page === 'tv') return;
        if (!accessNow().allow) { undock(true); return; }
        applyAutoMute();
        place(s.corner);
    }

    function hookGo() {
        var go = window.go;
        if (typeof go !== 'function' || go._tctvMini) return;
        var wrapped = function () {
            var r = go.apply(this, arguments);
            if (r && typeof r.then === 'function') r.then(function () { setTimeout(onRoute, 0); }, function () {});
            else setTimeout(onRoute, 0);
            return r;
        };
        wrapped._tctvMini = true;
        window.go = wrapped;
        window.addEventListener('popstate', function () { setTimeout(onRoute, 50); });
    }

    function boot() {
        wrapLeave();
        wrapRender();
        hookGo();
        if (!configAsked) fetchConfig();
    }
    // timechain-tv.js loads lazily; wrap as soon as it defines its hooks.
    var tries = 0;
    var wait = setInterval(function () {
        tries++;
        boot();
        if ((window.leaveTimechainTV && window.leaveTimechainTV._tctvMini && window.renderTimechainTV && window.renderTimechainTV._tctvMini) || tries > 600) clearInterval(wait);
    }, 250);
    boot();

    window.tctvMini = {
        decideAccess: decideAccess,
        readConfigAnswer: readConfigAnswer,
        isKidOrSeat: isKidOrSeat,
        isDocked: function () { return s.docked; },
        close: closeByUser,
        expand: expand,
        setPremiumOnly: function (v) { premiumOnly = v !== false; },
        premiumOnly: premiumOnlyNow,
        LINE_FREE: LINE_FREE,
        LINE_FREE_CH22: LINE_FREE_CH22,
        MIN_SIZE: MIN_SIZE
    };
})();
