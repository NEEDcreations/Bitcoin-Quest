// Timechain TV channel 22 locked placeholder (until Premium launches January 3, 2027).
// Adds a locked "channel 22" entry after channel 21 in the channel guide and the
// channel list / schedule grid. It is NOT added to the station list, so channel
// up/down, swipe, surf, random start, the catalog, share links and saved channel
// all keep working on channels 0-21 only. Selecting it on purpose (tap, Enter,
// typing 22, a #timechain-tv/22 link) shows a small locked panel and changes
// nothing else: no tune, no presence, no views, no watch time, and the channel
// already playing keeps playing.
// Remove this file and its <script> tag when the real channel 22 ships.
(function (root) {
    'use strict';
    if (!root || !root.document) return;
    var doc = root.document;

    var CH_NUM = 22;
    var ENTRY_ID = 'ch22-locked';
    var NAME = '[REDACTED]';
    var LABEL = 'Locked for Premium members';
    // Launch date switch: window.BQ_LAUNCH_DATE_PUBLIC (set in index.html / 404.html). Only true shows the date.
    var LAUNCH = root.BQ_LAUNCH_DATE_PUBLIC === true ? 'Premium launches January 3, 2027' : 'Premium is coming soon';
    var ARIA = 'Channel 22, redacted, locked for Premium members';
    var LOCK = '\uD83D\uDD12';
    var GUIDE_ATTR = 'data-ch22-locked-guide';
    var LIST_ATTR = 'data-ch22-locked-list';
    var EPG_ATTR = 'data-ch22-locked-epg';

    // ---- Early: catch a #timechain-tv/22 (or #tv/22) link before the app routes it.
    // The share-link code would otherwise treat 22 as unknown and fall back to
    // channel 0, saving channel 0 as the last channel. Rewriting the hash to plain
    // #timechain-tv opens TCTV on the usual channel; the panel shows once it renders.
    var pendingPanel = false;
    function isLockedHash(h) {
        h = String(h || '').replace(/^#/, '').split('?')[0].replace(/\/+$/, '').toLowerCase();
        return h === 'timechain-tv/22' || h === 'tv/22' || h === 'timechain-tv/' + ENTRY_ID || h === 'tv/' + ENTRY_ID;
    }
    function realChannel22Exists() {
        try {
            if (typeof root.tctvStationCatalog === 'function') {
                var list = root.tctvStationCatalog() || [];
                for (var i = 0; i < list.length; i++) if (list[i] && Number(list[i].n) === CH_NUM) return true;
            }
        } catch (e) {}
        return false;
    }
    function takeLockedHash() {
        try {
            if (!isLockedHash(root.location.hash)) return false;
            if (realChannel22Exists()) return false;
            root.history.replaceState(root.history.state, '', root.location.pathname + root.location.search + '#timechain-tv');
            pendingPanel = true;
            return true;
        } catch (e) { return false; }
    }
    takeLockedHash();
    root.addEventListener('hashchange', function () {
        if (takeLockedHash()) {
            if (typeof root.go === 'function' && !doc.getElementById('tctv-video-container')) {
                try { root.go('timechain-tv'); } catch (e) {}
            }
            schedule();
        }
    });

    // ---- Styles
    function ensureStyle() {
        if (doc.getElementById('ch22-locked-style')) return;
        var s = doc.createElement('style');
        s.id = 'ch22-locked-style';
        s.textContent =
            '[' + GUIDE_ATTR + ']:focus-visible,[' + LIST_ATTR + ']:focus-visible,#ch22-locked-panel button:focus-visible{outline:3px solid #f7931a;outline-offset:2px;}' +
            '[' + GUIDE_ATTR + '] .ch22-locked-label,[' + LIST_ATTR + '] .ch22-locked-label{color:#f7c878;}' +
            'body.ch22-locked-open #nachoAskHint{visibility:hidden!important;}' +
            '#ch22-locked-panel{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.88);padding:10px;box-sizing:border-box;}' +
            '#ch22-locked-panel .ch22-locked-card{position:relative;max-width:22rem;width:100%;text-align:center;background:#0f0f0f;border:2px solid #f7931a;border-radius:14px;padding:14px 16px 16px;box-sizing:border-box;color:#fff;}' +
            '#ch22-locked-panel .ch22-locked-x{position:absolute;top:4px;right:6px;background:transparent;border:0;color:#aaa;font-size:1.1rem;cursor:pointer;padding:4px 8px;}' +
            '#ch22-locked-panel .ch22-locked-ch{font-family:"Courier New",monospace;color:#f7931a;font-weight:700;font-size:0.8rem;}' +
            '#ch22-locked-panel h2{margin:2px 0 6px;font-size:1.15rem;font-weight:900;color:#fff;}' +
            '#ch22-locked-panel .ch22-locked-main{margin:0;font-size:0.95rem;font-weight:800;color:#f7931a;}' +
            '#ch22-locked-panel .ch22-locked-date{margin:4px 0 12px;font-size:0.82rem;color:#d1d5db;}' +
            '#ch22-locked-cta{background:#f7931a;color:#111;font-weight:800;border:0;border-radius:999px;padding:8px 18px;font-size:0.9rem;cursor:pointer;}';
        (doc.head || doc.documentElement).appendChild(s);
    }

    function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }

    function onKeyActivate(fn) {
        return function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); fn(); }
        };
    }

    // ---- Channel guide overlay
    function addGuideRow() {
        var overlay = doc.getElementById('tctv-guide-overlay');
        if (!overlay || overlay.querySelector('[' + GUIDE_ATTR + ']')) return;
        var rows = overlay.querySelectorAll('[onclick*="switchStation"]');
        if (!rows.length) return;
        var last = rows[rows.length - 1];
        var row = doc.createElement('div');
        row.setAttribute(GUIDE_ATTR, '1');
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-label', ARIA);
        row.style.cssText = 'padding:12px 14px;margin:4px;border-radius:10px;background:#161616;border:1px dashed #444;cursor:pointer;transition:0.15s;';
        row.innerHTML = '<div style="display:flex;align-items:center;gap:10px;">' +
            '<div aria-hidden="true" style="flex:0 0 44px;height:44px;border-radius:8px;background:#2a2a2a;display:flex;align-items:center;justify-content:center;font-size:1.4rem;">' + LOCK + '</div>' +
            '<div style="flex:1;min-width:0;"><div style="font-size:0.95rem;font-weight:800;color:#fff;"><span style="color:#f7931a;font-family:Courier New,monospace;font-weight:700;">CH ' + CH_NUM + '</span> \u00b7 ' + esc(NAME) + '</div>' +
            '<div class="ch22-locked-label" style="font-size:0.75rem;margin-top:3px;line-height:1.4;">' + LOCK + ' ' + esc(LABEL) + '</div></div></div>';
        var open = function () {
            if (typeof root.tctvCloseGuide === 'function') { try { root.tctvCloseGuide(); } catch (e) {} }
            showPanel(true);
        };
        row.addEventListener('click', open);
        row.addEventListener('keydown', onKeyActivate(open));
        last.parentNode.insertBefore(row, last.nextSibling);
    }

    // ---- Channel list (left column) and schedule grid
    function addListRows() {
        var cells = doc.querySelectorAll('[data-station-id]');
        if (!cells.length) return;
        var lastCell = cells[cells.length - 1];
        var column = lastCell.parentNode;
        if (!column.querySelector('[' + LIST_ATTR + ']')) {
            var cell = doc.createElement('div');
            cell.setAttribute(LIST_ATTR, '1');
            cell.setAttribute('role', 'button');
            cell.setAttribute('tabindex', '0');
            cell.setAttribute('aria-label', ARIA);
            cell.style.cssText = 'height:64px;display:flex;align-items:center;gap:4px;padding:0 6px;cursor:pointer;border-bottom:1px solid #1a1a1a;background:transparent;box-sizing:border-box;';
            cell.innerHTML = '<span aria-hidden="true" style="font-size:0.65rem;font-weight:800;color:#666;min-width:14px;text-align:right;flex-shrink:0;">' + CH_NUM + '</span>' +
                '<span aria-hidden="true" style="font-size:1rem;flex-shrink:0;">' + LOCK + '</span>' +
                '<div style="min-width:0;display:flex;flex-direction:column;justify-content:center;">' +
                '<div data-ch-name style="font-size:0.65rem;font-weight:700;color:#ccc;line-height:1.3;">' + esc(NAME) + '</div>' +
                '<span class="ch22-locked-label" style="font-size:0.5rem;font-weight:600;line-height:1.1;">' + esc(LABEL) + '</span></div>';
            var open = function () { showPanel(true); };
            cell.addEventListener('click', open);
            cell.addEventListener('keydown', onKeyActivate(open));
            column.insertBefore(cell, lastCell.nextSibling);
        }
        var slider = doc.getElementById('tctv-epg-slider');
        if (slider && !slider.querySelector('[' + EPG_ATTR + ']')) {
            var er = doc.createElement('div');
            er.setAttribute(EPG_ATTR, '1');
            er.setAttribute('aria-hidden', 'true');
            er.style.cssText = 'height:64px;position:relative;border-bottom:1px solid #1a1a1a;cursor:pointer;';
            er.innerHTML = '<div style="position:absolute;left:6px;top:6px;height:42px;display:flex;align-items:center;padding:0 10px;border:1px dashed #333;border-radius:4px;color:#888;font-size:0.7rem;white-space:nowrap;">' + LOCK + ' ' + esc(LABEL) + '</div>';
            er.addEventListener('click', function () { showPanel(true); });
            slider.appendChild(er);
        }
    }

    // ---- Locked panel over the video
    var lastFocus = null;
    function showPanel(focusIt) {
        var wrap = doc.getElementById('tctv-video-container');
        if (!wrap) { pendingPanel = true; return; }
        ensureStyle();
        pendingPanel = false;
        var p = doc.getElementById('ch22-locked-panel');
        if (!p) {
            if (focusIt) lastFocus = doc.activeElement;
            p = doc.createElement('div');
            p.id = 'ch22-locked-panel';
            p.setAttribute('role', 'dialog');
            p.setAttribute('aria-modal', 'false');
            p.setAttribute('aria-label', ARIA);
            p.innerHTML = '<div class="ch22-locked-card">' +
                '<button type="button" class="ch22-locked-x" aria-label="Close">\u2715</button>' +
                '<div class="ch22-locked-ch">CH ' + CH_NUM + '</div>' +
                '<h2>' + LOCK + ' ' + esc(NAME) + '</h2>' +
                '<p class="ch22-locked-main">' + esc(LABEL) + '</p>' +
                '<p class="ch22-locked-date">' + esc(LAUNCH) + '</p>' +
                '<button type="button" id="ch22-locked-cta">See the Citadel</button></div>';
            if (root.getComputedStyle && root.getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
            wrap.appendChild(p);
            fitPanel(p, wrap);
            // Nacho's "Tap me to ask a question" bubble is fixed at z-index 261 and sat over the card on phones.
            doc.body.classList.add('ch22-locked-open');
            p.querySelector('.ch22-locked-x').addEventListener('click', function () { hidePanel(true); });
            p.querySelector('#ch22-locked-cta').addEventListener('click', function () {
                hidePanel(false);
                try {
                    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') doc.exitFullscreen().catch(function () {});
                    else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') doc.webkitExitFullscreen();
                } catch (e) {}
                // Same place the Citadel banner on Home opens.
                if (typeof root.openTodayQuest === 'function') { try { root.openTodayQuest('citadel'); } catch (e) {} }
            });
            p.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { ev.stopPropagation(); hidePanel(true); } });
        }
        if (focusIt) { try { p.querySelector('#ch22-locked-cta').focus(); } catch (e) {} }
    }
    // Phones: the video container starts above the visible player (under the TV button rows), and
    // #tctv-video-row clips it, which cut off the card's top edge and the X. Start the panel at the
    // visible top (plus a small gap) and end it at the visible bottom.
    function visibleBand(el) {
        var r = el.getBoundingClientRect();
        var top = Math.max(r.top, 0), bottom = Math.min(r.bottom, root.innerHeight || r.bottom);
        var n = el.parentElement;
        while (n && n !== doc.documentElement) {
            var cs = root.getComputedStyle(n);
            if (cs.overflow !== 'visible' || cs.overflowY !== 'visible') {
                var pr = n.getBoundingClientRect();
                top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom);
            }
            n = n.parentElement;
        }
        return { top: top - r.top, bottom: r.bottom - bottom };
    }
    function fitPanel(p, wrap) {
        try {
            var b = visibleBand(wrap);
            p.style.top = (b.top > 0 ? Math.round(b.top) + 8 : 0) + 'px';
            p.style.bottom = (b.bottom > 0 ? Math.round(b.bottom) : 0) + 'px';
        } catch (e) {}
    }
    var refitTimer = null;
    function refit() {
        var p = doc.getElementById('ch22-locked-panel');
        var wrap = doc.getElementById('tctv-video-container');
        if (p && wrap) fitPanel(p, wrap);
    }
    root.addEventListener('resize', function () { clearTimeout(refitTimer); refitTimer = setTimeout(refit, 100); });
    root.addEventListener('orientationchange', function () { clearTimeout(refitTimer); refitTimer = setTimeout(refit, 250); });

    function hidePanel(restoreFocus) {
        var p = doc.getElementById('ch22-locked-panel');
        if (p && p.parentNode) p.parentNode.removeChild(p);
        doc.body.classList.remove('ch22-locked-open');
        if (restoreFocus && lastFocus && lastFocus.focus && doc.contains(lastFocus)) { try { lastFocus.focus(); } catch (e) {} }
        lastFocus = null;
    }

    // ---- Remote: typing 22 + Enter is a deliberate pick. Channel up/down never reach it.
    function wrapRemote() {
        var direct = root.tctvDirectChannel;
        if (typeof direct === 'function' && !direct._ch22Locked) {
            var wrapped = function (t) {
                var n = parseInt(t, 10);
                if (n === CH_NUM && !realChannel22Exists()) {
                    ['remote-ch-input', 'remote-ch-input-inline'].forEach(function (id) {
                        var el = doc.getElementById(id);
                        if (el) { el.value = ''; try { el.blur(); } catch (e) {} }
                    });
                    showPanel(true);
                    return;
                }
                return direct.apply(this, arguments);
            };
            wrapped._ch22Locked = true;
            root.tctvDirectChannel = wrapped;
        }
        var sw = root.switchStation;
        if (typeof sw === 'function' && !sw._ch22Locked) {
            var w2 = function (id) {
                if (id === ENTRY_ID) { showPanel(true); return; }
                // A tune hides the panel, except the TV's own first tune while a
                // #timechain-tv/22 link is still waiting to show it.
                if (!(arguments[1] === true && pendingPanel)) hidePanel(false);
                return sw.apply(this, arguments);
            };
            w2._ch22Locked = true;
            root.switchStation = w2;
        }
    }

    function refresh() {
        try {
            if (realChannel22Exists()) { removeAll(); return; }
            ensureStyle();
            wrapRemote();
            addGuideRow();
            addListRows();
            if (pendingPanel && doc.getElementById('tctv-video-container')) showPanel(false);
            if (!doc.getElementById('tctv-video-container') && doc.getElementById('ch22-locked-panel')) hidePanel(false);
        } catch (e) {}
    }
    function removeAll() {
        var nodes = doc.querySelectorAll('[' + GUIDE_ATTR + '],[' + LIST_ATTR + '],[' + EPG_ATTR + '],#ch22-locked-panel');
        for (var i = 0; i < nodes.length; i++) if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
        doc.body.classList.remove('ch22-locked-open');
    }

    var timer = 0;
    function schedule() {
        if (timer) return;
        timer = root.setTimeout(function () { timer = 0; refresh(); }, 60);
    }
    function start() {
        refresh();
        if (typeof root.MutationObserver === 'function' && doc.body) {
            new root.MutationObserver(schedule).observe(doc.body, { childList: true, subtree: true });
        }
        // The remote functions appear when the lazy TCTV script loads.
        var tries = 0;
        var boot = root.setInterval(function () {
            tries++;
            if (typeof root.tctvDirectChannel === 'function') { wrapRemote(); if (root.switchStation && root.switchStation._ch22Locked) root.clearInterval(boot); }
            if (tries > 600) root.clearInterval(boot);
        }, 250);
    }
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
    else start();

    root._ch22LockedPlaceholder = { show: showPanel, hide: hidePanel, isLockedHash: isLockedHash };
}(typeof window !== 'undefined' ? window : null));
