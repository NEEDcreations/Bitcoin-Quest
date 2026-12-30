/* Holiday week in-app prompts, Dec 24, 2026 - Jan 1, 2027 (ET).
 * Spec: quiet-week plan (Retention & Referrals). Phil approved building both on Dec 23.
 * - Prompt 1 (holiday pace): once, on the first visit Dec 24-26 or Dec 28-31 ET.
 * - Prompt 2 (new year): once, on the first visit Jan 1 ET.
 * - Nothing on Dec 27, before Dec 24 or after Jan 1.
 * - Small home-screen card, never a pop-up. One prompt per visit; a streak banner
 *   showing (or shown) this visit wins.
 * - Same stable 20% not-shown group as the second-quest nudge in PR #461
 *   (FNV-1a of "second-quest-nudge:" + uid, bucket >= 80).
 * - No rewards, no writes, no new Firestore reads. Signed-in players only.
 */
(function (root) {
    'use strict';

    var COPY = {
        p1: {
            text: 'Busy week? One short lesson keeps you moving. Your progress is saved.',
            primary: 'Start a lesson',
            secondary: 'Not now'
        },
        p2: {
            text: 'New year, first quest. Pick up where you left off.',
            primary: 'Continue',
            secondary: 'Not now'
        }
    };

    var NUDGE_SHOWN_PCT = 80; // bucket < 80 -> shown, >= 80 -> not-shown (20%)
    var NUDGE_SALT = 'second-quest-nudge:';
    var CARD_ID = 'bqHolidayPrompt';
    var STORE_PREFIX = 'btc_holiday_prompt_';
    // Audience (closest safe rule, see PR notes): account existed by the end of
    // Dec 20 ET, and the last visit before this session was on or after Dec 7.
    var CREATED_BEFORE_MS = Date.UTC(2026, 11, 21, 5, 0, 0); // Dec 21 00:00 ET
    var ACTIVE_SINCE_DAY = '2026-12-07';

    var KIDS_BOOL_FLAGS = ['isMinor', 'under13', 'kids', 'isKids', 'kidsMode'];
    var KIDS_AGE_BANDS = ['under13', 'minor', 'child', 'kids', 'kid'];
    var KIDS_LABELS = ['kids', 'kid', 'child', 'family-child', 'minor'];
    var CLASSROOM_FLAGS = ['classroom', 'isClassroom', 'classroomMode', 'familySeat', 'classroomSeat', 'minorSeat'];
    var CLASSROOM_LABELS = ['classroom', 'student', 'school', 'family', 'family-classroom'];

    function etDayKey(ms) {
        var d = new Date(typeof ms === 'number' ? ms : Date.now());
        try {
            var parts = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
            }).formatToParts(d);
            var o = {};
            parts.forEach(function (p) { o[p.type] = p.value; });
            if (o.year && o.month && o.day) return o.year + '-' + o.month + '-' + o.day;
        } catch (e) {}
        // Fallback: EST (UTC-5) holds for the whole Dec 24 - Jan 1 window.
        return new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 10);
    }

    // Which prompt, if any, belongs to this ET day.
    function promptForDay(dayKey) {
        if (dayKey >= '2026-12-24' && dayKey <= '2026-12-26') return 'p1';
        if (dayKey >= '2026-12-28' && dayKey <= '2026-12-31') return 'p1';
        if (dayKey === '2027-01-01') return 'p2';
        return null;
    }

    function fnv1a(str) {
        var h = 2166136261;
        str = String(str || '');
        for (var i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }

    function nudgeBucket(uid) {
        return fnv1a(NUDGE_SALT + String(uid || '')) % 100;
    }

    // 'shown' or 'hidden' (the not-shown 20%).
    function nudgeArm(uid) {
        return nudgeBucket(uid) < NUDGE_SHOWN_PCT ? 'shown' : 'hidden';
    }

    function labelOf(u) {
        return String(u.accountType || u.planType || u.plan || u.role || u.mode || '').toLowerCase();
    }

    function isKidsOrClassroom(u) {
        if (!u) return false;
        var i;
        for (i = 0; i < KIDS_BOOL_FLAGS.length; i++) if (u[KIDS_BOOL_FLAGS[i]] === true) return true;
        if (u.ageUnder18 === true) return true;
        for (i = 0; i < CLASSROOM_FLAGS.length; i++) if (u[CLASSROOM_FLAGS[i]] === true) return true;
        var band = String(u.ageBand || u.age_band || '').toLowerCase();
        if (band && KIDS_AGE_BANDS.indexOf(band) !== -1) return true;
        var label = labelOf(u);
        if (KIDS_LABELS.indexOf(label) !== -1 || CLASSROOM_LABELS.indexOf(label) !== -1) return true;
        var p = u.premium;
        if (p && typeof p === 'object') {
            if (p.family === true) return true;
            var plan = String(p.plan || p.planId || p.planType || '').toLowerCase();
            if (plan.indexOf('family') === 0 || plan.indexOf('classroom') !== -1) return true;
        }
        return false;
    }

    function toMs(raw) {
        if (raw == null || raw === '') return 0;
        var ms = 0;
        try {
            if (raw instanceof Date) ms = raw.getTime();
            else if (typeof raw === 'number' && isFinite(raw)) ms = raw < 1e12 ? raw * 1000 : raw;
            else if (typeof raw === 'string') {
                var n = Number(raw);
                if (isFinite(n) && /^\s*-?\d+(\.\d+)?\s*$/.test(raw)) ms = n < 1e12 ? n * 1000 : n;
                else ms = Date.parse(raw);
            } else if (typeof raw.toMillis === 'function') ms = raw.toMillis();
            else if (typeof raw.toDate === 'function') ms = raw.toDate().getTime();
            else if (typeof raw === 'object' && typeof raw.seconds === 'number') ms = raw.seconds * 1000;
        } catch (e) { ms = 0; }
        return isFinite(ms) ? ms : 0;
    }

    function dayOf(v) {
        var m = /^(\d{4}-\d{2}-\d{2})/.exec(v == null ? '' : String(v));
        return m ? m[1] : '';
    }

    // Game day key (5 AM UTC reset), the same key recordDailyVisit writes to lastVisit.
    function gameDayKey(ms) {
        return new Date((typeof ms === 'number' ? ms : Date.now()) - 5 * 3600000).toISOString().slice(0, 10);
    }

    // The last visit before this session's check-in. recordDailyVisit overwrites
    // lastVisit with today, so use the snapshot ranking.js keeps in
    // sessionStorage (btc_push_prev_visit) when the stored value is today.
    function priorVisitDay(user, env) {
        env = env || {};
        var today = gameDayKey(env.now);
        var last = dayOf(user && user.lastVisit);
        var snap = dayOf(env.prevVisit);
        if (last && last !== today) return last;
        if (snap) return snap;
        return last; // today (first visit of the day, snapshot lost) or ''
    }

    function inAudience(user, env) {
        if (!user) return false;
        var created = toMs(user.created);
        if (!created && env && env.authCreatedMs) created = env.authCreatedMs;
        if (!created || created >= CREATED_BEFORE_MS) return false;
        var prior = priorVisitDay(user, env);
        if (!prior || prior < ACTIVE_SINCE_DAY) return false;
        return true;
    }

    /* Pure decision. ctx:
     *   now (ms), uid, signedIn (bool), anonymous (bool), user (doc data),
     *   prevVisit (snapshot), authCreatedMs, seen {p1:bool,p2:bool},
     *   streakBanner (bool: showing or shown this visit), shownThisVisit (bool),
     *   onHome (bool)
     * returns { show: bool, prompt: 'p1'|'p2'|null, reason: string, arm: string }
     */
    function decide(ctx) {
        ctx = ctx || {};
        var day = etDayKey(ctx.now);
        var prompt = promptForDay(day);
        var out = { show: false, prompt: prompt, reason: '', arm: '' };
        if (!prompt) { out.reason = 'outside-window'; return out; }
        if (!ctx.signedIn || ctx.anonymous || !ctx.uid) { out.reason = 'guest'; return out; }
        if (!ctx.user) { out.reason = 'no-user-doc'; return out; }
        if (ctx.user._isLocal) { out.reason = 'guest'; return out; }
        if (isKidsOrClassroom(ctx.user)) { out.reason = 'kids-classroom'; return out; }
        if (!inAudience(ctx.user, { now: ctx.now, prevVisit: ctx.prevVisit, authCreatedMs: ctx.authCreatedMs })) {
            out.reason = 'not-audience'; return out;
        }
        out.arm = nudgeArm(ctx.uid);
        if (out.arm === 'hidden') { out.reason = 'holdout'; return out; }
        if (ctx.seen && ctx.seen[prompt]) { out.reason = 'already-seen'; return out; }
        if (ctx.shownThisVisit) { out.reason = 'one-per-visit'; return out; }
        if (ctx.streakBanner) { out.reason = 'streak-banner'; return out; }
        if (ctx.onHome === false) { out.reason = 'not-home'; return out; }
        out.show = true;
        out.reason = 'show';
        return out;
    }

    var api = {
        COPY: COPY,
        CARD_ID: CARD_ID,
        etDayKey: etDayKey,
        promptForDay: promptForDay,
        fnv1a: fnv1a,
        nudgeBucket: nudgeBucket,
        nudgeArm: nudgeArm,
        isKidsOrClassroom: isKidsOrClassroom,
        priorVisitDay: priorVisitDay,
        inAudience: inAudience,
        decide: decide
    };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (!root || !root.document) { if (root) root.bqHolidayPrompts = api; return; }
    root.bqHolidayPrompts = api;

    // ---------------- browser ----------------
    var doc = root.document;
    var shownThisVisit = false;
    var streakBannerSeen = false;
    var tries = 0;

    function lsGet(k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } }
    function lsSet(k, v) { try { root.localStorage.setItem(k, v); } catch (e) {} }
    function ssGet(k) { try { return root.sessionStorage.getItem(k); } catch (e) { return null; } }

    function seenKey(uid, p) { return STORE_PREFIX + p + '_' + uid; }

    function watchStreakBanner() {
        if (doc.getElementById('streakBanner')) { streakBannerSeen = true; return; }
        try {
            var mo = new MutationObserver(function () {
                if (doc.getElementById('streakBanner')) streakBannerSeen = true;
            });
            mo.observe(doc.documentElement, { childList: true, subtree: true });
        } catch (e) {}
    }

    function streakBannerActive() {
        return streakBannerSeen || !!doc.getElementById('streakBanner');
    }

    function onHome() {
        var home = doc.getElementById('home');
        if (!home) return false;
        if (home.classList.contains('hidden')) return false;
        if (doc.getElementById('questHubOverlay')) return false;
        return true;
    }

    function authUser() {
        try {
            if (typeof firebase !== 'undefined' && firebase.auth) return firebase.auth().currentUser || null;
        } catch (e) {}
        try { if (typeof auth !== 'undefined' && auth) return auth.currentUser || null; } catch (e2) {}
        return null;
    }

    function userDoc() {
        // ranking.js declares currentUser with let: a global lexical binding that
        // classic scripts share, but which is not a property of window.
        try { if (typeof currentUser !== 'undefined' && currentUser) return currentUser; } catch (e) {}
        return null;
    }

    function removeCard() {
        var c = doc.getElementById(CARD_ID);
        if (c && c.parentNode) c.parentNode.removeChild(c);
    }

    function openLesson() {
        removeCard();
        try {
            if (typeof root.openTodayQuest === 'function') { root.openTodayQuest('quiz'); return; }
            if (typeof root.showQuestHub === 'function') root.showQuestHub('quiz');
        } catch (e) {}
    }

    function openContinue() {
        removeCard();
        try {
            if (typeof root.showQuestHub === 'function') { root.showQuestHub(); return; }
            if (typeof root.openTodayQuest === 'function') root.openTodayQuest('quiz');
        } catch (e) {}
    }

    function render(prompt, uid) {
        if (doc.getElementById(CARD_ID)) return;
        var inner = doc.querySelector('#home .home-inner');
        if (!inner) return;
        var copy = COPY[prompt];
        var card = doc.createElement('section');
        card.id = CARD_ID;
        card.setAttribute('role', 'region');
        card.setAttribute('aria-label', prompt === 'p1' ? 'Holiday note' : 'New year note');
        card.setAttribute('data-prompt', prompt);
        card.style.cssText = 'max-width:520px;margin:10px auto 12px;padding:12px 14px;border-radius:12px;border:1px solid rgba(247,147,26,0.45);background:rgba(247,147,26,0.08);text-align:center;box-sizing:border-box;';
        var p = doc.createElement('p');
        p.style.cssText = 'margin:0 0 10px;font-size:0.92rem;line-height:1.4;font-weight:600;color:var(--heading, inherit);';
        p.textContent = copy.text;
        var row = doc.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;';
        var btnCss = 'flex:1 1 140px;max-width:200px;min-height:44px;padding:10px 14px;border-radius:10px;font-size:0.9rem;font-weight:700;cursor:pointer;';
        var a = doc.createElement('button');
        a.type = 'button';
        a.id = CARD_ID + 'Primary';
        a.textContent = copy.primary;
        a.style.cssText = btnCss + 'border:1px solid #f7931a;background:#f7931a;color:#fff;';
        a.onclick = prompt === 'p1' ? openLesson : openContinue;
        var b = doc.createElement('button');
        b.type = 'button';
        b.id = CARD_ID + 'NotNow';
        b.textContent = copy.secondary;
        b.style.cssText = btnCss + 'border:1px solid rgba(247,147,26,0.6);background:transparent;color:var(--heading, inherit);';
        b.onclick = function () { removeCard(); };
        row.appendChild(a);
        row.appendChild(b);
        card.appendChild(p);
        card.appendChild(row);
        var anchor = doc.getElementById('homeSignedInChip');
        if (anchor && anchor.parentNode === inner) inner.insertBefore(card, anchor.nextSibling);
        else inner.insertBefore(card, inner.firstChild);
        shownThisVisit = true;
        lsSet(seenKey(uid, prompt), '1');
    }

    function tick() {
        tries++;
        var now = Date.now();
        if (!promptForDay(etDayKey(now))) return; // outside the week: stop, no work
        var au = authUser();
        var u = userDoc();
        var ctx = {
            now: now,
            uid: au && au.uid,
            signedIn: !!au,
            anonymous: !!(au && au.isAnonymous) || !!(u && u._isLocal),
            user: u && (!au || !u.uid || u.uid === au.uid) ? u : null,
            prevVisit: ssGet('btc_push_prev_visit') || '',
            authCreatedMs: au && au.metadata ? (Date.parse(au.metadata.creationTime) || 0) : 0,
            seen: {},
            streakBanner: streakBannerActive(),
            shownThisVisit: shownThisVisit,
            onHome: onHome()
        };
        if (ctx.uid) {
            ctx.seen.p1 = lsGet(seenKey(ctx.uid, 'p1')) === '1';
            ctx.seen.p2 = lsGet(seenKey(ctx.uid, 'p2')) === '1';
        }
        var d = decide(ctx);
        root._bqHolidayPromptLast = d;
        if (d.show) { render(d.prompt, ctx.uid); return; }
        // Keep waiting while data loads or the player is off Home; give up after ~60 s.
        var retry = ['guest', 'no-user-doc', 'not-home', 'streak-banner'].indexOf(d.reason) !== -1;
        if (d.reason === 'streak-banner') retry = false; // the streak banner won this visit
        if (retry && tries < 40) setTimeout(tick, 1500);
    }

    function start() {
        if (!promptForDay(etDayKey(Date.now()))) return;
        watchStreakBanner();
        setTimeout(tick, 3500); // after initMobileUX shows the streak banner (2.5 s)
    }

    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
    else start();
})(typeof window !== 'undefined' ? window : null);
