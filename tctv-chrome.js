// Timechain TV share row and guest sign-up line.
// Sits below the player, never over the video. No ads copy.
(function () {
    'use strict';

    var SIGNUP_LINE = 'Watching free. Sign up free for quests, trivia and more.';
    var SHARE_LABEL = 'Share Timechain TV';
    var SHARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-share-2" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="16" cy="19" r="3"></circle><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"></line><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"></line></svg>';

    function onTv() {
        return window._tctvActive === true && !!document.querySelector('.tctv-video-wrap');
    }

    function isGuest() {
        try {
            if (typeof firebase === 'undefined' || !firebase.auth) return true;
            var user = firebase.auth().currentUser;
            return !user || user.isAnonymous;
        } catch (e) {
            return true;
        }
    }

    function pageUrl() {
        try {
            var url = new URL(location.href);
            url.hash = '#timechain-tv';
            return url.toString();
        } catch (e) {
            return (location.origin || '') + '/#timechain-tv';
        }
    }

    function sharePage() {
        var url = pageUrl();
        var title = 'Timechain TV';
        if (navigator.share) {
            navigator.share({ title: title, url: url, text: title }).catch(function () {});
            return;
        }
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(url).then(function () {
                if (typeof window.showToast === 'function') window.showToast('Link copied');
            }).catch(function () {});
            return;
        }
        if (typeof window.showToast === 'function') window.showToast(url);
    }

    function paint() {
        var wrap = document.querySelector('.tctv-video-wrap');
        var existing = document.getElementById('tctv-chrome');
        if (!onTv() || !wrap) {
            if (existing) existing.remove();
            return;
        }
        if (!existing) {
            existing = document.createElement('div');
            existing.id = 'tctv-chrome';
            existing.className = 'tctv-chrome';
            var host = document.getElementById('tctv-video-container');
            if (host && host.parentNode === wrap) wrap.insertBefore(existing, host.nextSibling);
            else wrap.appendChild(existing);
        }
        var guest = isGuest();
        var html = '<button type="button" id="tctvShareBtn" class="tctv-share-btn" aria-label="' + SHARE_LABEL + '">' + SHARE_SVG + '<span>Share</span></button>';
        if (guest) {
            html += '<p id="tctvSignupLine" class="tctv-signup-line">' + SIGNUP_LINE + '</p>';
        }
        if (existing.getAttribute('data-guest') !== (guest ? '1' : '0') || !existing.firstChild) {
            existing.setAttribute('data-guest', guest ? '1' : '0');
            existing.innerHTML = html;
            var btn = existing.querySelector('#tctvShareBtn');
            if (btn) btn.onclick = sharePage;
            var line = existing.querySelector('#tctvSignupLine');
            if (line) {
                line.onclick = function () {
                    if (typeof window.showUsernamePrompt === 'function') window.showUsernamePrompt();
                };
            }
        }
    }

    function boot() {
        paint();
        setInterval(paint, 1000);
        document.addEventListener('visibilitychange', paint);
        try {
            if (typeof firebase !== 'undefined' && firebase.auth) {
                firebase.auth().onAuthStateChanged(function () { paint(); });
            }
        } catch (e) {}
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();

// ---------------------------------------------------------------------------
// Timechain TV per-channel view counts + compact Top Watchers (all-time minutes).
// Reads tctv_stats/channel_views once per TCTV open and
// stats/tctv_minutes_leaderboard once per TCTV open. Missing docs fall back
// quietly (no counts shown / "No watch time yet").
// ---------------------------------------------------------------------------
(function () {
    'use strict';
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window._tctvViewsLbInstalled) return;
    window._tctvViewsLbInstalled = true;

    var viewsDoc = null;      // { counts: {...} } or null
    var viewsLoaded = false;
    var minutesDoc = null;
    var minutesLoaded = false;
    var openSeen = false;
    var scheduled = false;

    function onTv() {
        return !!document.getElementById('tctv-page') || !!document.getElementById('tctv-video-container');
    }

    function db() {
        try {
            if (typeof firebase !== 'undefined' && firebase.firestore) return firebase.firestore();
        } catch (e) {}
        return null;
    }

    function fmt(n) {
        n = Math.floor(Number(n) || 0);
        try { return n.toLocaleString('en-US'); } catch (e) { return String(n); }
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function viewsFor(station) {
        if (!viewsDoc || !viewsDoc.counts || typeof viewsDoc.counts !== 'object') return null;
        var n = Number(viewsDoc.counts[station]);
        return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    }

    function stationIds() {
        var ids = [];
        try {
            if (typeof window.tctvStationCatalog === 'function') {
                (window.tctvStationCatalog() || []).forEach(function (s) { if (s && s.id) ids.push(s.id); });
            }
        } catch (e) {}
        if (!ids.length) {
            var nodes = document.querySelectorAll('[id^="tctv-viewers-"]');
            for (var i = 0; i < nodes.length; i++) ids.push(nodes[i].id.slice('tctv-viewers-'.length));
        }
        return ids;
    }

    function currentStation() {
        try { if (typeof window.tctvCurrentStation === 'function') return window.tctvCurrentStation() || ''; } catch (e) {}
        try { return window._tctvLastJoined || ''; } catch (e) { return ''; }
    }

    function loadOnce() {
        var d = db();
        if (!d) return;
        if (!viewsLoaded) {
            viewsLoaded = true;
            d.collection('tctv_stats').doc('channel_views').get().then(function (snap) {
                viewsDoc = snap && snap.exists ? (snap.data() || null) : null;
                schedule();
            }).catch(function () { viewsDoc = null; });
        }
        if (!minutesLoaded) {
            minutesLoaded = true;
            d.collection('stats').doc('tctv_minutes_leaderboard').get().then(function (snap) {
                minutesDoc = snap && snap.exists ? (snap.data() || null) : null;
                schedule();
            }).catch(function () { minutesDoc = null; schedule(); });
        }
    }

    // Guide's left channel column: "N watching · M views".
    function paintColumn() {
        if (!viewsDoc) return;
        stationIds().forEach(function (id) {
            var el = document.getElementById('tctv-viewers-' + id);
            if (!el) return;
            var n = viewsFor(id);
            if (n == null) return;
            var base = el.getAttribute('data-tctv-watch') ;
            var cur = el.textContent || '';
            if (base == null || cur.indexOf(' views') === -1) base = cur;
            else if (el.getAttribute('data-tctv-painted') !== cur) base = cur.replace(/\s*·?\s*[\d,]+ views$/, '');
            el.setAttribute('data-tctv-watch', base);
            var next = (base ? base + ' · ' : '') + fmt(n) + ' views';
            if (cur !== next) el.textContent = next;
            el.setAttribute('data-tctv-painted', next);
        });
    }

    // Channel Guide overlay: header count + "N views" on the right of each row.
    function paintGuide() {
        var overlay = document.getElementById('tctv-guide-overlay');
        if (!overlay) return;
        var ids = stationIds();
        var head = overlay.querySelector('[data-tctv-guide-count]') || (function () {
            var divs = overlay.querySelectorAll('div');
            for (var i = 0; i < divs.length; i++) {
                if (/^\d+ channels · click any channel/.test((divs[i].textContent || '').trim()) && divs[i].children.length === 0) return divs[i];
            }
            return null;
        })();
        if (head && ids.length) {
            head.setAttribute('data-tctv-guide-count', '1');
            var want = ids.length + ' channels · click any channel to tune in';
            if (head.textContent !== want) head.textContent = want;
        }
        if (!viewsDoc) return;
        var rows = overlay.querySelectorAll('[onclick*="switchStation"]');
        for (var r = 0; r < rows.length; r++) {
            var row = rows[r];
            var m = /switchStation\('([^']+)'\)/.exec(row.getAttribute('onclick') || '');
            if (!m) continue;
            var n = viewsFor(m[1]);
            if (n == null) continue;
            var tag = row.querySelector('.tctv-guide-views');
            if (!tag) {
                var line = row.querySelector('div > div > div');
                if (!line) continue;
                tag = document.createElement('span');
                tag.className = 'tctv-guide-views';
                tag.style.cssText = 'float:right;font-size:0.68rem;color:#22c55e;font-weight:700;margin-left:8px;white-space:nowrap;';
                line.appendChild(tag);
            }
            var txt = fmt(n) + ' views';
            if (tag.textContent !== txt) tag.textContent = txt;
        }
    }

    // Header Total/Peak tooltip: add this channel's views.
    function paintTip() {
        var tip = document.getElementById('tctv-peak-tip');
        if (!tip || !viewsDoc) return;
        var st = currentStation();
        var n = st ? viewsFor(st) : null;
        if (n == null) return;
        var row = tip.querySelector('#tctv-tip-channel-views');
        if (!row) {
            row = document.createElement('div');
            row.id = 'tctv-tip-channel-views';
            row.style.cssText = 'display:flex;justify-content:space-between;gap:18px;margin-top:4px;';
            tip.appendChild(row);
        }
        var html = '<span style="color:#aaa;">This channel:</span><strong style="color:#22c55e;">' + fmt(n) + ' views</strong>';
        if (row.innerHTML !== html) row.innerHTML = html;
    }

    function safeAvatar(pic) {
        if (typeof pic !== 'string' || !pic) return '';
        if (/^data:image\/(jpeg|jpg|png|webp);base64,[a-z0-9+/=]+$/i.test(pic)) return pic;
        if (/^https:\/\/[^\s"'<>]+$/i.test(pic) && pic.length < 500) return pic;
        return '';
    }

    function safeName(name) {
        var s = String(name || '').replace(/\s+/g, ' ').trim();
        if (!s || /^(anon|anonymous)$/i.test(s) || s.indexOf('@') !== -1) return 'Anon';
        return s.slice(0, 40);
    }

    window.tctvOpenFullLeaderboard = function () {
        var lb = document.getElementById('leaderboard');
        if (lb && lb.classList.contains('open') && !lb.classList.contains('minimized')) {
            // already open
        } else if (typeof window.toggleLeaderboard === 'function') {
            window.toggleLeaderboard();
        }
        setTimeout(function () {
            var sec = document.getElementById('tctvMinutesBoard');
            if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 900);
    };

    // Compact Top Watchers strip under the player controls.
    function paintTopWatchers() {
        var host = document.getElementById('tctv-chrome') || document.getElementById('tctv-video-container');
        if (!host || !host.parentNode) return;
        var box = document.getElementById('tctv-top-watchers');
        if (!minutesLoaded || (!minutesDoc && !box && !minutesTried())) return;
        if (!box) {
            box = document.createElement('div');
            box.id = 'tctv-top-watchers';
            box.className = 'tctv-top-watchers';
            box.style.cssText = 'margin:8px 6px 4px;padding:8px 10px;background:#111;border:1px solid #222;border-radius:10px;color:#ddd;font-size:0.72rem;';
            if (host.id === 'tctv-chrome') host.parentNode.insertBefore(box, host.nextSibling);
            else host.parentNode.insertBefore(box, host.nextSibling);
        }
        var rows = (minutesDoc && Array.isArray(minutesDoc.rows)) ? minutesDoc.rows.slice(0, 5) : [];
        var html = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
            '<strong style="color:#f7931a;font-size:0.78rem;">🏆 Top Watchers</strong>' +
            '<button type="button" onclick="tctvOpenFullLeaderboard()" style="background:none;border:1px solid rgba(247,147,26,0.4);border-radius:8px;color:#f7931a;font-size:0.66rem;font-weight:700;padding:3px 8px;cursor:pointer;font-family:inherit;">Full Leaderboard →</button></div>';
        if (!rows.length) {
            html += '<div class="tctv-top-watchers-empty" style="color:#888;">No watch time ranked yet. Keep watching to be first!</div>';
        } else {
            html += '<div style="display:flex;flex-wrap:wrap;gap:6px;">';
            rows.forEach(function (r, i) {
                var rank = i + 1;
                var medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '#' + rank;
                var name = safeName(r && r.name);
                var pic = safeAvatar(r && r.avatar);
                var mins = Math.max(0, Math.floor(Number(r && r.minutes) || 0));
                var isMe = typeof window._tctvViewerIsMe === 'function' && window._tctvViewerIsMe(r);
                // Never fall back to another player's minutes if ranking.js is unavailable.
                var watched = isMe ? fmt(mins) + ' min' :
                    typeof window._tctvViewerTier === 'function' ? window._tctvViewerTier(r) : '';
                html += '<span class="tctv-top-watcher" style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:14px;max-width:100%;">' +
                    '<span>' + medal + '</span>' +
                    (pic ? '<img alt="" width="18" height="18" src="' + esc(pic) + '" style="width:18px;height:18px;border-radius:50%;object-fit:cover;">' : '') +
                    '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px;">' + esc(name) + '</span>' +
                    '<strong style="color:#22c55e;">' + esc(watched) + '</strong></span>';
            });
            html += '</div>';
        }
        if (box.getAttribute('data-html') !== html) {
            box.innerHTML = html;
            box.setAttribute('data-html', html);
        }
    }
    function minutesTried() { return minutesLoaded; }

    function paintAll() {
        scheduled = false;
        var tv = onTv();
        if (!tv) {
            openSeen = false;
            viewsLoaded = false; minutesLoaded = false; viewsDoc = null; minutesDoc = null;
            var old = document.getElementById('tctv-top-watchers');
            if (old) old.remove();
            return;
        }
        openSeen = true;
        loadOnce();
        try { paintColumn(); } catch (e) {}
        try { paintGuide(); } catch (e) {}
        try { paintTip(); } catch (e) {}
        try { paintTopWatchers(); } catch (e) {}
    }

    function schedule() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(paintAll, 60);
    }

    try {
        var mo = new MutationObserver(function () { schedule(); });
        mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
    setInterval(function () { if (onTv() || openSeen) schedule(); }, 1500);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
    else schedule();
})();
