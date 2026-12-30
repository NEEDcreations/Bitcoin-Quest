// Lapsed-player win-back note (inapp-lapsed-1227). Draft, Dec 23, 2026.
//
// Who: signed-in (non-guest) players with 1+ completed quest whose previous
// visit was 30+ days before today. Not for Kids or Classroom accounts,
// because the note mentions Premium.
// When: first sign-in from Sun Dec 27, 2026, 11:00 AM ET up to (not
// including) Sun Jan 10, 2027, 12:00 AM ET. Shown once per account.
// Switch: Firestore config/lapsedWinback, read-only for clients.
//   { enabled: true }            turns the note on (off when missing/false)
//   { launchLive: true }         set only when Citadel Spark is really open
//   { premiumUrl: '/...' }       optional same-site Premium link
// If the doc can't be read, is missing, or enabled isn't true: no note.
// The "Citadel Spark is open" text needs launchLive === true as well as the
// clock being on/after Jan 3, 2027, 12:00 AM ET. The "opens January 3" text
// shows only before Jan 3. From Jan 3 with launchLive not exactly true, no
// note shows at all (the date has passed), and the player's one showing is
// not used up, so the "is open" note can still show once launchLive is set.
// Holdout G: sticky 20%, the same group as the second-quest nudge (#461) and
// the holiday prompts (#554): FNV-1a of "second-quest-nudge:" + uid, bucket >= 80.
// players see nothing, and other prompts are not suppressed for them.
(function () {
    'use strict';

    var CONFIG_DOC = 'config/lapsedWinback';
    var TAG = 'inapp-lapsed-1227';
    var START_MS = Date.UTC(2026, 11, 27, 16, 0, 0); // Dec 27, 2026, 11:00 AM ET
    var LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0);   // Jan 3, 2027, 12:00 AM ET
    var END_MS = Date.UTC(2027, 0, 10, 5, 0, 0);     // Jan 10, 2027, 12:00 AM ET (exclusive)
    var LAPSED_DAYS = 30;
    var HOLDOUT_PCT = 20;
    var SEEN_TOKEN = 'lapsedwb';
    var LS_PREFIX = 'bq_lapsed_winback_seen_';
    var PREV_PREFIX = 'bq_winback_prev_';
    var RESET_HOUR_UTC = 5; // game day, same as awardVisitPoints
    var NOTE_ID = 'bqLapsedWinback';

    var TITLE = 'Welcome back';
    var BODY_BEFORE = 'Your XP, badges and progress are saved. Citadel Spark opens January 3, when you can start collecting Citadel parts. Players with a verified email can collect the basic parts. Premium unlocks the bigger ones. Most parts take OrangeTix earned through real play. Building opens later.';
    var BODY_AFTER = 'Your XP, badges and progress are saved. Citadel Spark is open. Start collecting Citadel parts. Players with a verified email can collect the basic parts. Premium unlocks the bigger ones. Most parts take OrangeTix earned through real play. Building opens later.';

    var KIDS_AGE_BANDS = ['under13', 'minor', 'child', 'kids', 'kid'];
    var KIDS_LABELS = ['kids', 'kid', 'child', 'family-child', 'minor'];
    var CLASSROOM_LABELS = ['classroom', 'student', 'school', 'family', 'family-classroom'];

    // ── Pure helpers ──
    function fnv1a(str) {
        var h = 2166136261;
        str = String(str || '');
        for (var i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }

    function inHoldoutG(uid) {
        if (!uid) return true; // no id: treat as held out (show nothing)
        return fnv1a('second-quest-nudge:' + String(uid)) % 100 >= 100 - HOLDOUT_PCT;
    }

    function gameDayKey(ms) {
        return new Date(ms - RESET_HOUR_UTC * 3600000).toISOString().slice(0, 10);
    }

    function dayNumber(key) {
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(key || ''));
        if (!m) return null;
        return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
    }

    // Days between the previous visit key and today's game-day key.
    function gapDays(prevKey, nowMs) {
        var a = dayNumber(prevKey);
        var b = dayNumber(gameDayKey(nowMs));
        if (a == null || b == null) return null;
        return b - a;
    }

    function inWindow(nowMs) {
        return nowMs >= START_MS && nowMs < END_MS;
    }

    function completedQuestCount(user) {
        if (!user) return 0;
        var cq = user.completedQuests;
        if (Array.isArray(cq)) return cq.length;
        if (cq && typeof cq === 'object') return Object.keys(cq).length;
        var n = Number(user.questsCompleted || user.totalQuestsCompleted || 0);
        return isFinite(n) ? n : 0;
    }

    function labelOf(user) {
        return String(user.accountType || user.planType || user.plan || user.role || user.mode || '').toLowerCase();
    }

    function isKids(user) {
        if (!user) return false;
        if (user.isMinor === true || user.under13 === true) return true;
        if (user.kids === true || user.isKids === true || user.kidsMode === true) return true;
        var band = String(user.ageBand || user.age_band || '').toLowerCase();
        if (KIDS_AGE_BANDS.indexOf(band) !== -1) return true;
        return KIDS_LABELS.indexOf(labelOf(user)) !== -1;
    }

    function isClassroom(user) {
        if (!user) return false;
        if (user.classroom === true || user.isClassroom === true || user.classroomMode === true) return true;
        if (user.classroomSeat === true || user.familySeat === true) return true;
        var plan = String(user.premiumPlan || user.plan || '').toLowerCase();
        if (plan === 'family_monthly' || plan === 'family_months' || plan === 'family' || plan === 'classroom') return true;
        if (plan.indexOf('family') === 0 || plan.indexOf('classroom') === 0) return true;
        return CLASSROOM_LABELS.indexOf(labelOf(user)) !== -1;
    }

    // Reads the switch. Anything other than a clean read with enabled === true is off.
    function readSwitch(cfg) {
        if (!cfg || cfg.ok !== true || !cfg.data) return { on: false, launchLive: false, premiumUrl: '' };
        var d = cfg.data;
        var url = typeof d.premiumUrl === 'string' && /^\/[a-z0-9_\-\/.]*$/i.test(d.premiumUrl) && d.premiumUrl.indexOf('//') !== 0 ? d.premiumUrl : '';
        return { on: d.enabled === true, launchLive: d.launchLive === true, premiumUrl: url };
    }

    function variantFor(nowMs, launchLive) {
        return (nowMs >= LAUNCH_MS && launchLive === true) ? 'after' : 'before';
    }

    function seenOnServer(user) {
        var s = user && user.shareCardsShown;
        if (typeof s !== 'string') return false;
        return s.split(',').indexOf(SEEN_TOKEN) !== -1;
    }

    // Decide for one visit. Input is plain data so tests can fix the clock.
    //   auth: { uid, isAnonymous } or null
    //   user: the account record
    //   prevVisit: previous lastVisit captured before check-in (or null)
    //   nowMs, cfg: { ok, data }, seenLocal
    // Returns { show, eligible, holdout, variant, reason }
    function decide(input) {
        var r = { show: false, eligible: false, holdout: false, variant: null, reason: '' };
        var auth = input.auth;
        var user = input.user;
        var now = input.nowMs;
        if (!auth || !auth.uid || auth.isAnonymous === true) { r.reason = 'guest'; return r; }
        if (!user || user._isLocal === true) { r.reason = 'no-account'; return r; }
        if (!inWindow(now)) { r.reason = 'outside-window'; return r; }
        var sw = readSwitch(input.cfg);
        if (!sw.on) { r.reason = 'switch-off'; return r; }
        if (isKids(user)) { r.reason = 'kids'; return r; }
        if (isClassroom(user)) { r.reason = 'classroom'; return r; }
        if (completedQuestCount(user) < 1) { r.reason = 'no-quest'; return r; }
        var gap = gapDays(input.prevVisit, now);
        if (gap == null) { r.reason = 'prev-visit-unknown'; return r; }
        if (gap < LAPSED_DAYS) { r.reason = 'not-lapsed'; return r; }
        r.eligible = true;
        if (input.seenLocal === true || seenOnServer(user)) { r.reason = 'already-seen'; return r; }
        if (now >= LAUNCH_MS && sw.launchLive !== true) { r.reason = 'launch-not-live'; return r; }
        r.variant = variantFor(now, sw.launchLive);
        r.premiumUrl = sw.premiumUrl;
        if (inHoldoutG(auth.uid)) { r.holdout = true; r.reason = 'holdout'; return r; }
        r.show = true;
        r.reason = 'show';
        return r;
    }

    var api = {
        decide: decide,
        inHoldoutG: inHoldoutG,
        gapDays: gapDays,
        gameDayKey: gameDayKey,
        inWindow: inWindow,
        variantFor: variantFor,
        isKids: isKids,
        isClassroom: isClassroom,
        readSwitch: readSwitch,
        completedQuestCount: completedQuestCount,
        START_MS: START_MS,
        LAUNCH_MS: LAUNCH_MS,
        END_MS: END_MS,
        BODY_BEFORE: BODY_BEFORE,
        BODY_AFTER: BODY_AFTER,
        TITLE: TITLE,
        TAG: TAG
    };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // ── Browser ──
    var prevByUid = {};
    var evaluatedUid = null;
    var ownsVisit = false; // this visit belongs to the lapsed note (shown or pending)

    function nowMs() {
        return typeof window._bqWinbackNow === 'number' ? window._bqWinbackNow : Date.now();
    }

    function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
    function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
    function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

    function curUser() {
        try { return (typeof currentUser !== 'undefined') ? currentUser : null; } catch (e) { return null; }
    }
    function curAuth() {
        try { return (typeof auth !== 'undefined' && auth) ? auth.currentUser : null; } catch (e) { return null; }
    }
    function curDb() {
        try { return (typeof db !== 'undefined' && db) ? db : null; } catch (e) { return null; }
    }

    // Save the previous visit before check-in overwrites lastVisit.
    function capturePrev(u) {
        if (!u || !u.uid) return;
        var uid = String(u.uid);
        if (prevByUid[uid]) return;
        var lv = u.lastVisit ? String(u.lastVisit).slice(0, 10) : '';
        var today = gameDayKey(nowMs());
        if (lv && dayNumber(lv) != null && lv !== today) {
            prevByUid[uid] = lv;
            ssSet(PREV_PREFIX + uid, lv);
            return;
        }
        // Same-tab reload after today's check-in: reuse what this tab saved.
        var saved = ssGet(PREV_PREFIX + uid);
        if (saved && dayNumber(saved) != null) { prevByUid[uid] = saved; return; }
        // ranking.js keeps its own pre-check-in snapshot for the push prompt.
        var snap = ssGet('btc_push_prev_visit');
        snap = snap ? String(snap).slice(0, 10) : '';
        if (snap && dayNumber(snap) != null && snap !== today) {
            prevByUid[uid] = snap;
            ssSet(PREV_PREFIX + uid, snap);
            return;
        }
        if (!lv) {
            // Never visited before (or unknown): not a returning player.
            prevByUid[uid] = '';
        }
    }

    function wrapCheckIn() {
        var names = ['awardVisitPoints', 'loadUser'];
        names.forEach(function (name) {
            var orig;
            try { orig = (name === 'awardVisitPoints') ? awardVisitPoints : loadUser; } catch (e) { orig = null; }
            if (typeof orig !== 'function' || orig._bqWinback) return;
            var wrapped;
            if (name === 'awardVisitPoints') {
                wrapped = function () {
                    try { capturePrev(curUser()); } catch (e) {}
                    var out = orig.apply(this, arguments);
                    try { Promise.resolve(out).then(scheduleEvaluate, scheduleEvaluate); } catch (e2) { scheduleEvaluate(); }
                    return out;
                };
            } else {
                wrapped = function () {
                    var out = orig.apply(this, arguments);
                    // loadUser sets currentUser from the server doc before it
                    // calls awardVisitPoints only after more awaits in some
                    // paths; capture as soon as it resolves too.
                    try { Promise.resolve(out).then(function () { capturePrev(curUser()); scheduleEvaluate(); }, function () {}); } catch (e) {}
                    return out;
                };
            }
            wrapped._bqWinback = true;
            try {
                if (name === 'awardVisitPoints') awardVisitPoints = wrapped; else loadUser = wrapped;
            } catch (e3) {}
            try { window[name] = wrapped; } catch (e4) {}
        });
    }

    var evalTimer = null;
    function scheduleEvaluate() {
        if (evalTimer) return;
        evalTimer = setTimeout(function () { evalTimer = null; evaluate(); }, 50);
    }

    function readConfig() {
        var d = curDb();
        if (!d) return Promise.resolve({ ok: false });
        var timer = new Promise(function (resolve) { setTimeout(function () { resolve({ ok: false, timeout: true }); }, 8000); });
        var read = d.doc(CONFIG_DOC).get().then(function (snap) {
            return { ok: true, data: snap && snap.exists ? (snap.data() || {}) : null };
        }, function () { return { ok: false }; });
        return Promise.race([read, timer]);
    }

    function markSeen(uid) {
        lsSet(LS_PREFIX + uid, '1');
        var d = curDb();
        if (!d) return;
        try {
            var ref = d.collection('users').doc(uid);
            d.runTransaction(function (tx) {
                return tx.get(ref).then(function (snap) {
                    if (!snap.exists) return;
                    var s = snap.data().shareCardsShown;
                    s = typeof s === 'string' ? s : '';
                    if (s.split(',').indexOf(SEEN_TOKEN) !== -1) return;
                    var next = s ? s + ',' + SEEN_TOKEN : SEEN_TOKEN;
                    if (next.length > 1500) return;
                    tx.update(ref, { shareCardsShown: next });
                });
            }).catch(function () {});
        } catch (e) {}
    }

    // One prompt per visit: while this visit belongs to the lapsed note,
    // hold back the streak banner and the welcome-back bubble.
    function suppressOthers() {
        ['showStreakBanner', 'showWelcomeBack'].forEach(function (name) {
            var orig = window[name];
            if (typeof orig !== 'function' || orig._bqWinback) return;
            var wrapped = function () {
                if (ownsVisit) {
                    if (name === 'showWelcomeBack') { try { sessionStorage.setItem('btc_welcomed_back', 'true'); } catch (e) {} }
                    return;
                }
                return orig.apply(this, arguments);
            };
            wrapped._bqWinback = true;
            window[name] = wrapped;
        });
        if (!ownsVisit) return;
        // Holiday prompts (separate branch) render a card with this id.
        ['streakBanner', 'bqHolidayPrompt'].forEach(function (id) {
            var b = document.getElementById(id);
            if (b && b.parentNode) b.parentNode.removeChild(b);
        });
        if (!otherPromptObserver && typeof MutationObserver === 'function') {
            otherPromptObserver = new MutationObserver(function () {
                if (!ownsVisit) return;
                ['streakBanner', 'bqHolidayPrompt'].forEach(function (id) {
                    var b = document.getElementById(id);
                    if (b && b.parentNode) b.parentNode.removeChild(b);
                });
            });
            otherPromptObserver.observe(document.documentElement, { childList: true, subtree: true });
        }
    }
    var otherPromptObserver = null;

    function logTap(button) {
        try {
            window.dispatchEvent(new CustomEvent('bq-winback-tap', { detail: { tag: TAG, button: button } }));
        } catch (e) {}
        try {
            if (typeof window.bqTrack === 'function') window.bqTrack(TAG, { button: button });
        } catch (e2) {}
    }

    function ensureStyle() {
        if (document.getElementById('bqLapsedWinbackStyle')) return;
        var s = document.createElement('style');
        s.id = 'bqLapsedWinbackStyle';
        s.textContent =
            '#' + NOTE_ID + '{position:fixed;inset:0;z-index:450000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,23,.72);font-family:inherit}' +
            '#' + NOTE_ID + ' .lw-card{background:linear-gradient(160deg,#1e1b4b,#0f172a);border:1px solid #a855f777;border-radius:18px;box-shadow:0 0 0 2px rgba(168,85,247,.35),0 18px 48px rgba(0,0,0,.5);max-width:420px;width:100%;box-sizing:border-box;padding:24px 20px 18px;color:#e2e8f0;text-align:center}' +
            '#' + NOTE_ID + ' .lw-title{margin:0 0 10px;font-size:1.4rem;font-weight:800;color:#fff}' +
            '#' + NOTE_ID + ' .lw-body{margin:0 0 18px;font-size:1rem;line-height:1.55}' +
            '#' + NOTE_ID + ' .lw-actions{display:flex;flex-direction:column;gap:10px}' +
            '#' + NOTE_ID + ' button{min-height:46px;border-radius:12px;font-weight:800;font-size:1rem;cursor:pointer;font-family:inherit;padding:10px 16px}' +
            '#' + NOTE_ID + ' .lw-primary{background:#f7931a;color:#111;border:none}' +
            '#' + NOTE_ID + ' .lw-secondary{background:transparent;color:#e9d5ff;border:1px solid #a855f7}' +
            '#' + NOTE_ID + ' .lw-close{background:none;border:none;color:#94a3b8;font-weight:600;font-size:.9rem;min-height:36px}' +
            '@media (min-width:900px){#' + NOTE_ID + ' .lw-actions{flex-direction:row;flex-wrap:wrap;justify-content:center}#' + NOTE_ID + ' .lw-actions button{flex:1 1 auto}#' + NOTE_ID + ' .lw-close{flex-basis:100%}}';
        (document.head || document.documentElement).appendChild(s);
    }

    function closeNote() {
        var el = document.getElementById(NOTE_ID);
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    function showNote(variant, premiumUrl) {
        if (document.getElementById(NOTE_ID)) return;
        ensureStyle();
        var wrap = document.createElement('div');
        wrap.id = NOTE_ID;
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-labelledby', NOTE_ID + 'Title');
        wrap.setAttribute('data-tag', TAG);
        wrap.setAttribute('data-variant', variant);
        var card = document.createElement('div');
        card.className = 'lw-card';
        var h = document.createElement('h2');
        h.className = 'lw-title';
        h.id = NOTE_ID + 'Title';
        h.textContent = TITLE;
        var p = document.createElement('p');
        p.className = 'lw-body';
        p.textContent = variant === 'after' ? BODY_AFTER : BODY_BEFORE;
        var actions = document.createElement('div');
        actions.className = 'lw-actions';

        var play = document.createElement('button');
        play.type = 'button';
        play.className = 'lw-primary';
        play.id = NOTE_ID + 'Play';
        play.textContent = "Play today's quest";
        play.onclick = function () {
            logTap('play');
            closeNote();
            try {
                if (typeof window.openTodayQuest === 'function') window.openTodayQuest('quiz');
                else if (typeof window.openDailyQuests === 'function') window.openDailyQuests();
            } catch (e) {}
        };
        actions.appendChild(play);

        if (variant === 'after') {
            var see = document.createElement('button');
            see.type = 'button';
            see.className = 'lw-secondary';
            see.id = NOTE_ID + 'Citadel';
            see.textContent = 'Start collecting Citadel parts';
            see.onclick = function () {
                logTap('citadel');
                closeNote();
                try { if (typeof window.openTodayQuest === 'function') window.openTodayQuest('citadel'); } catch (e) {}
            };
            actions.appendChild(see);
        }

        if (premiumUrl) {
            var prem = document.createElement('button');
            prem.type = 'button';
            prem.className = 'lw-secondary';
            prem.id = NOTE_ID + 'Premium';
            prem.textContent = 'See Premium';
            prem.onclick = function () {
                logTap('premium');
                closeNote();
                try { location.assign(premiumUrl); } catch (e) {}
            };
            actions.appendChild(prem);
        }

        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'lw-close';
        close.id = NOTE_ID + 'Close';
        close.textContent = 'Close';
        close.onclick = function () { logTap('close'); closeNote(); };
        actions.appendChild(close);

        card.appendChild(h);
        card.appendChild(p);
        card.appendChild(actions);
        wrap.appendChild(card);
        document.body.appendChild(wrap);
        try { play.focus(); } catch (e) {}
    }

    var busy = false;
    function evaluate() {
        if (busy) return;
        var a = curAuth();
        var u = curUser();
        if (!a || a.isAnonymous || !u || !u.uid || String(u.uid) !== String(a.uid)) return;
        if (evaluatedUid === String(a.uid)) return;
        var now = nowMs();
        if (!inWindow(now)) { evaluatedUid = String(a.uid); return; }
        capturePrev(u);
        var uid = String(a.uid);
        // Wait until check-in has run or the previous visit is known.
        var prev = prevByUid[uid];
        if (prev === undefined) return;
        evaluatedUid = uid;
        busy = true;
        readConfig().then(function (cfg) {
            busy = false;
            var res = decide({
                auth: { uid: uid, isAnonymous: !!a.isAnonymous },
                user: u,
                prevVisit: prev || null,
                nowMs: nowMs(),
                cfg: cfg,
                seenLocal: lsGet(LS_PREFIX + uid) === '1'
            });
            window._bqLapsedWinbackResult = { reason: res.reason, variant: res.variant, holdout: res.holdout };
            if (!res.eligible || res.holdout) return;
            if (res.reason === 'already-seen') return;
            if (!res.show) return;
            ownsVisit = true;
            window._bqLapsedWinbackOwnsVisit = true;
            suppressOthers();
            showNote(res.variant, res.premiumUrl);
            markSeen(uid);
        }, function () { busy = false; });
    }

    function boot() {
        wrapCheckIn();
        suppressOthers();
        // Poll briefly: currentUser is a script-scoped variable, and check-in
        // may finish without our wrapper if load order ever changes.
        var tries = 0;
        var iv = setInterval(function () {
            tries++;
            wrapCheckIn();
            suppressOthers();
            try { capturePrev(curUser()); } catch (e) {}
            evaluate();
            if (evaluatedUid || tries > 240) clearInterval(iv);
        }, 250);
    }

    window.BQLapsedWinback = api;
    api._showNote = showNote;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
