// Daily task: Explore the channel of the day (Phil, Dec 7 2026).
// Open that day's topic and stay in it for one minute. A small timer shows
// while the topic is open and pauses while the tab is hidden or the player
// leaves the topic. The server keeps the real clock (exploreTopicTimer):
// this file only says start, pause and claim, and paints what the server says.
// The proof doc users/{uid}/daily_action_counts/{day}_explore_topic marks the
// Today tile done.
(function () {
    'use strict';
    if (window._exploreTopicLoaded) return;
    window._exploreTopicLoaded = true;

    var GOAL_MS = 60000;
    var REWARD_XP = 50;
    var state = { day: '', uid: '', done: false, remainingMs: GOAL_MS, running: false, inflight: false, claimWaitUntil: 0, lastTick: 0, failUntil: 0 };
    var proofUnsub = null;
    var proofKey = '';

    function dayKey() {
        try { if (typeof window.getDailyKey === 'function') return window.getDailyKey(); } catch (e) {}
        return new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
    }

    // Same rotation as the server: day of the year of the offset day, mod the topic list.
    function dayOfYear(day) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
        if (!m) return 0;
        var y = Number(m[1]);
        return Math.round((Date.UTC(y, Number(m[2]) - 1, Number(m[3])) - Date.UTC(y, 0, 0)) / 86400000);
    }
    function channelOfDay(day) {
        if (typeof CHANNELS === 'undefined' || !CHANNELS) return '';
        var keys = Object.keys(CHANNELS);
        var n = dayOfYear(day);
        return (n && keys.length) ? keys[n % keys.length] : '';
    }
    window._exploreTopicChannel = function () { return channelOfDay(dayKey()); };

    // app.js picks the channel of the day from the device's local date. Keep the
    // home card on the server's channel so the timer runs on the topic it shows.
    function syncChannelOfDay() {
        var id = channelOfDay(dayKey());
        if (!id || window._channelOfTheDay === id) return;
        window._channelOfTheDay = id;
        var ch = CHANNELS[id];
        var el = document.getElementById('dailyChannel');
        if (el && ch) {
            el.innerHTML = '<div class="daily-label">📅 Channel of the Day</div>' +
                '<div class="daily-title">' + esc(ch.title) + '</div>' +
                '<div class="daily-desc">' + esc(ch.desc) + '</div>';
            el.onclick = function () { if (typeof go === 'function') go(id); };
        }
        if (typeof window.paintHomeLearnCard === 'function') { try { window.paintHomeLearnCard(); } catch (e2) {} }
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function authUser() {
        try {
            if (typeof auth !== 'undefined' && auth && auth.currentUser && !auth.currentUser.isAnonymous) return auth.currentUser;
        } catch (e) {}
        return null;
    }

    function resetIfNewDay() {
        var day = dayKey();
        var u = authUser();
        var uid = u ? u.uid : '';
        if (state.day === day && state.uid === uid) return;
        state = { day: day, uid: uid, done: false, remainingMs: GOAL_MS, running: false, inflight: false, claimWaitUntil: 0, lastTick: 0, failUntil: 0 };
        watchProof();
        paintTile();
    }

    window._exploreTopicDone = function () {
        resetIfNewDay();
        return state.done === true;
    };

    function watchProof() {
        var u = authUser();
        var key = u ? (u.uid + '/' + state.day) : '';
        if (key === proofKey) return;
        if (typeof proofUnsub === 'function') { try { proofUnsub(); } catch (e) {} }
        proofUnsub = null;
        proofKey = key;
        if (!u || typeof db === 'undefined' || !db) { proofKey = ''; return; }
        try {
            proofUnsub = db.collection('users').doc(u.uid).collection('daily_action_counts').doc(state.day + '_explore_topic').onSnapshot(function (snap) {
                if (snap && snap.exists) markDone();
            }, function () {});
        } catch (e2) { proofKey = ''; }
    }

    function markDone() {
        if (state.done) return;
        state.done = true;
        state.running = false;
        state.remainingMs = 0;
        paintPill();
        paintTile();
        if (window._paintTodayCard) window._paintTodayCard({ tilesOnly: true });
    }

    function fmt(ms) {
        var s = Math.max(0, Math.ceil(ms / 1000));
        return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
    }

    function paintTile() {
        var sub = document.getElementById('todayExploreSub');
        var btn = document.getElementById('todayExploreBtn');
        if (!btn) return;
        var label;
        if (state.done) label = 'Done';
        else if (state.remainingMs < GOAL_MS) label = fmt(state.remainingMs) + ' left';
        else label = '1 min';
        if (sub) sub.textContent = label;
        btn.setAttribute('aria-label', state.done ? 'Explore the channel of the day, completed' : 'Explore the channel of the day: spend 1 minute in today\'s topic');
    }

    function pill() {
        var el = document.getElementById('exploreTopicTimer');
        if (el) return el;
        el = document.createElement('div');
        el.id = 'exploreTopicTimer';
        el.setAttribute('role', 'status');
        el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(78px + env(safe-area-inset-bottom, 0px));z-index:900;display:none;align-items:center;gap:6px;padding:7px 14px;border-radius:999px;background:#111827;border:1px solid #f7931a;color:#e2e8f0;font:700 0.8rem/1.2 inherit;font-family:inherit;box-shadow:0 6px 18px rgba(0,0,0,0.35);pointer-events:none;';
        document.body.appendChild(el);
        return el;
    }

    function onTopic() {
        var id = channelOfDay(dayKey());
        return !!id && window.currentPage === id;
    }

    function paintPill() {
        var el = document.getElementById('exploreTopicTimer');
        var show = !!authUser() && !state.done && onTopic();
        if (!show) {
            if (el) el.style.display = 'none';
            return;
        }
        el = pill();
        el.style.display = 'flex';
        var hidden = document.visibilityState === 'hidden';
        var text = (state.remainingMs <= 0 && state.inflight) ? 'Checking…' : fmt(state.remainingMs);
        el.textContent = '🧭 Explore today\'s topic: ' + text + (hidden ? ' (paused)' : '');
    }

    function call(action) {
        if (typeof firebase === 'undefined' || !firebase.functions) return Promise.reject(new Error('no functions'));
        return firebase.functions().httpsCallable('exploreTopicTimer')({ action: action, channelId: channelOfDay(dayKey()) }).then(function (res) {
            return (res && res.data) || {};
        });
    }

    function applyServer(d) {
        if (!d) return;
        if (d.done || d.code === 'already' || d.code === 'claimed') { markDone(); return; }
        if (typeof d.remainingMs === 'number' && d.remainingMs >= 0) state.remainingMs = Math.min(GOAL_MS, d.remainingMs);
    }

    function start() {
        if (state.inflight || state.running || state.done || Date.now() < state.failUntil) return;
        state.inflight = true;
        call('start').then(function (d) {
            state.inflight = false;
            applyServer(d);
            // The visible countdown starts only once the server clock is running.
            if (d && (d.code === 'started' || d.code === 'running') && onTopic() && document.visibilityState !== 'hidden') {
                state.running = true;
                state.lastTick = Date.now();
            } else if (d && d.running) {
                pause();
            } else if (d && d.ok === false) {
                state.failUntil = Date.now() + 30000;
            }
            paintPill();
        }).catch(function () {
            state.inflight = false;
            state.failUntil = Date.now() + 30000;
        });
    }

    function pause() {
        var wasRunning = state.running;
        state.running = false;
        paintPill();
        if (state.done || !authUser()) return;
        if (!wasRunning && state.inflight) return;
        call('pause').then(applyServer).catch(function () {}).then(function () { paintTile(); });
    }

    function claim() {
        if (state.inflight || state.done) return;
        state.inflight = true;
        paintPill();
        call('claim').then(function (d) {
            state.inflight = false;
            if (d && d.awarded) {
                var xp = parseInt(d.xp, 10) || 0;
                if (typeof showToast === 'function') showToast('🧭 Explored today\'s topic! ' + (xp > 0 ? '+' + xp + ' XP' : '') + (d.tickets ? (xp > 0 ? ' and ' : '') + '+' + d.tickets + ' OrangeTix' : ''));
            }
            applyServer(d);
            if (!state.done && d && d.code === 'too-early') {
                state.remainingMs = Math.max(500, Number(d.remainingMs) || 1000);
            } else if (!state.done && d && d.code === 'not-running') {
                state.running = false;
                state.remainingMs = Math.max(1000, Number(d.remainingMs) || GOAL_MS);
            } else if (!state.done) {
                state.claimWaitUntil = Date.now() + 15000;
            }
            paintPill();
            paintTile();
        }).catch(function () {
            state.inflight = false;
            state.claimWaitUntil = Date.now() + 15000;
        });
    }

    function tick() {
        resetIfNewDay();
        syncChannelOfDay();
        var active = !!authUser() && !state.done && onTopic() && document.visibilityState !== 'hidden';
        if (active && !state.running) start();
        else if (!active && state.running) pause();
        if (state.running) {
            var now = Date.now();
            state.remainingMs = Math.max(0, state.remainingMs - (now - (state.lastTick || now)));
            state.lastTick = now;
            if (state.remainingMs <= 0 && now >= state.claimWaitUntil) claim();
            paintTile();
        }
        paintPill();
    }

    // Tile tap: open today's topic. The timer appears once it is open.
    window.openExploreTopic = function () {
        var id = channelOfDay(dayKey()) || window._channelOfTheDay;
        if (id && typeof go === 'function') go(id);
        else if (typeof window.toggleMenu === 'function') window.toggleMenu();
    };

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden' && state.running) pause();
        else tick();
    });
    setInterval(tick, 1000);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
    else tick();
})();
