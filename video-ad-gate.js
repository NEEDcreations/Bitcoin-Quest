/**
 * Bitcoin Quest video ad gate (draft, RLDA-215). Off by default.
 *
 * Phil, Dec 23, 2026, 9:06-9:07 PM ET: "must watch a video ad before
 * starting hashing in SF", "must watch a video ad before the daily spin",
 * "must watch a video ad before tctv fully loads", "must watch a video ad
 * before opening chat".
 *
 * One shared gate in front of configured "spots". Every switch is off
 * until turned on, and with every switch off this file wraps nothing and
 * changes no behavior.
 *
 * Switches (all default off):
 *   - DEFAULTS.masterEnabled: one master switch for every spot.
 *   - DEFAULTS.spots.<id>.enabled: one switch per spot. The spot list is
 *     data, so more spots can be added without changing the gate.
 *   - A page or a later loader may set window.BQ_VIDEO_AD_GATE_CONFIG
 *     before this file runs, or call window.bqVideoAdGate.configure().
 *     Only the literal true turns a switch on.
 *   - Staging preview only: on a staging, localhost or preview host,
 *     ?vagTest=1 turns the master switch and every spot on with the
 *     labeled staging test video. It does nothing on the live host.
 *
 * Repeat rules (config, Phil's starting values):
 *   sfHash once per Favor window, dailySpin once per game day (the 5 AM
 *   UTC day key the spin itself uses), tctv once per session, chat once
 *   per session. Never before each hash or each chat open.
 *
 * Who never sees it: Kids, Classroom, under-18 answers, anyone without a
 * confirmed 18+ on their own fresh user doc, guests, paid Premium
 * ("No ads anywhere"), the EU/EEA, UK and Switzerland, unknown country,
 * the 20% ad-free holdout group, and opted-out privacy choices. Admins
 * see it (they skip the holdout and the Premium no-ads perk, as in
 * ads.js). The account checks reuse window.bqAds (ads.js), which this
 * file calls and does not change.
 *
 * Fail open: if no ad loads within a few seconds, the ad errors, the
 * player uses an ad blocker, the provider is missing, or anything in the
 * gate throws, the player goes straight to the feature. An ad is only
 * "watched" when it plays to the end. Leaving early does not count, and
 * the gate shows again on the next try.
 *
 * Timechain TV (Phil, Dec 23, 2026, after 9:44 PM ET): an ad before TCTV
 * opens, as its own step before the TCTV screen, not before a video. It
 * is a normal between-screens ad:
 *   - shown when someone goes from another screen to TCTV, once per
 *     session, by wrapping window.go before it runs, so the TCTV screen
 *     and any YouTube player are not created while it shows;
 *   - never required: a visible Skip works right away, Escape and phone
 *     Back move on, and TCTV opens by itself when the ad ends, fails or
 *     does not load in a few seconds;
 *   - no reward, no text saying it unlocks anything;
 *   - never on channel changes or between videos;
 *   - direct links to TCTV, a channel or a video skip it;
 *   - its own switch (spots.tctv.enabled), off by default. It does not
 *     need the master switch, and turning the master switch off does not
 *     turn it off; set spots.tctv.enabled false to turn it off.
 * YouTube policy: III.F.3 item 2 says an API Client must not gate access
 * to a video by requiring an action other than pressing play. III.G
 * permitted action 3 allows ad-enabled API Clients that follow the other
 * terms. A skippable ad before the TCTV screen is a judgment call; what
 * is at risk is Timechain TV's YouTube access. See RESEARCH.md.
 *
 * The gate runs only in the browser. Anyone can bypass it (devtools, a
 * modified script, calling the wrapped function's saved original). It is
 * not a security control and nothing on the server checks it.
 */
(function (root) {
    'use strict';

    var VERSION = 'video-ad-gate-1223';

    var DEFAULTS = {
        masterEnabled: false,
        provider: 'none',          // 'none' | 'test' (staging only) | a registered adapter name
        loadTimeoutMs: 4000,       // no ad ready within this -> let through
        maxAdMs: 60000,            // safety cap on one ad
        spots: {
            sfHash:    { enabled: false, repeat: 'favor-window', label: 'starting hashing in Satoshi\'s Favor' },
            dailySpin: { enabled: false, repeat: 'day',          label: 'your daily spin' },
            tctv:      { enabled: false, repeat: 'session',      label: 'Timechain TV', independent: true },
            chat:      { enabled: false, repeat: 'session',      label: 'Global chat' }
        }
    };

    var TEST_VIDEO = {
        webm: '/assets/video-ad-gate/test-ad-staging.webm',
        mp4: '/assets/video-ad-gate/test-ad-staging.mp4',
        vtt: '/assets/video-ad-gate/test-ad-staging.vtt'
    };

    // Same list ads.js uses for the EU/EEA, UK and Switzerland (plus EEA
    // territories). Kept here so a missing ads.js still fails closed.
    var RESTRICTED_COUNTRIES = {
        AT: 1, BE: 1, BG: 1, HR: 1, CY: 1, CZ: 1, DK: 1, EE: 1, FI: 1, FR: 1,
        DE: 1, GR: 1, HU: 1, IS: 1, IE: 1, IT: 1, LV: 1, LI: 1, LT: 1, LU: 1,
        MT: 1, NL: 1, NO: 1, PL: 1, PT: 1, RO: 1, SK: 1, SI: 1, ES: 1, SE: 1,
        GB: 1, CH: 1, AX: 1, GF: 1, GP: 1, MQ: 1, RE: 1, YT: 1, MF: 1, BL: 1
    };

    var STORE_PREFIX = 'bq_vag_';
    var config = clone(DEFAULTS);
    var providers = {};
    var country = { known: false, value: null };
    var geoPromise = null;
    var active = null; // one gate at a time

    function clone(o) { return JSON.parse(JSON.stringify(o)); }
    function isTrue(v) { return v === true; }

    function mergeConfig(base, over) {
        if (!over || typeof over !== 'object') return base;
        ['masterEnabled'].forEach(function (k) { if (k in over) base[k] = over[k] === true; });
        if (typeof over.provider === 'string') base.provider = over.provider;
        if (typeof over.loadTimeoutMs === 'number' && over.loadTimeoutMs > 0) base.loadTimeoutMs = over.loadTimeoutMs;
        if (typeof over.maxAdMs === 'number' && over.maxAdMs > 0) base.maxAdMs = over.maxAdMs;
        if (over.spots && typeof over.spots === 'object') {
            Object.keys(over.spots).forEach(function (id) {
                var s = over.spots[id];
                if (!s || typeof s !== 'object') return;
                var cur = base.spots[id] || { enabled: false, repeat: 'session', label: id };
                if ('enabled' in s) cur.enabled = s.enabled === true;
                if (typeof s.repeat === 'string' && /^(favor-window|day|session|always)$/.test(s.repeat)) cur.repeat = s.repeat;
                if (typeof s.label === 'string') cur.label = s.label;
                base.spots[id] = cur;
            });
        }
        return base;
    }

    function configure(over) {
        mergeConfig(config, over);
        installHooks();
        return getConfig();
    }

    function getConfig() { return clone(config); }

    // ---------- hosts ----------
    function hostName() {
        try { return String((root.location && root.location.hostname) || '').toLowerCase(); } catch (e) { return ''; }
    }
    function isStagingHost() {
        var h = hostName();
        if (!h) return false;
        if (h === 'localhost' || h === '127.0.0.1') return true;
        if (h.indexOf('staging') !== -1) return true;
        if (/\.pages\.dev$/.test(h) && h.indexOf('staging') !== -1) return true;
        return false;
    }
    function stagingPreviewRequested() {
        try {
            var q = String((root.location && root.location.search) || '');
            return isStagingHost() && /[?&]vagTest=1(&|$)/.test(q);
        } catch (e) { return false; }
    }

    // ---------- storage ----------
    function ls() { try { return root.localStorage || null; } catch (e) { return null; } }
    function ss() { try { return root.sessionStorage || null; } catch (e) { return null; } }
    function sget(store, k) { try { return store ? store.getItem(k) : null; } catch (e) { return null; } }
    function sset(store, k, v) { try { if (store) store.setItem(k, v); } catch (e) {} }

    function uid() {
        try {
            var fb = root.firebase;
            var u = fb && fb.auth && fb.auth().currentUser;
            if (u && u.uid && u.isAnonymous !== true) return String(u.uid);
        } catch (e) {}
        return '';
    }

    function dayKey() {
        try { if (typeof root.getDailyKey === 'function') return String(root.getDailyKey()); } catch (e) {}
        var shifted = new Date(Date.now() - 5 * 3600000);
        return shifted.toISOString().split('T')[0];
    }

    function favorWindowId() {
        try {
            var fs = root.favorState;
            if (fs && fs.currentCycleId) return String(fs.currentCycleId);
        } catch (e) {}
        return '';
    }

    // Returns the storage key for "already watched" or null when the
    // repeat rule cannot be keyed (then the gate is skipped: fail open).
    function repeatKey(spotId, ctx) {
        var spot = config.spots[spotId] || {};
        var rule = spot.repeat || 'session';
        var id = uid() || 'anon';
        ctx = ctx || {};
        if (rule === 'always') return null;
        if (rule === 'favor-window') {
            var w = ctx.favorWindowId != null ? String(ctx.favorWindowId) : favorWindowId();
            if (!w || w === 'unknown') return STORE_PREFIX + spotId + '_' + id + '_nowindow';
            return STORE_PREFIX + spotId + '_' + id + '_' + w;
        }
        if (rule === 'day') return STORE_PREFIX + spotId + '_' + id + '_' + dayKey();
        return STORE_PREFIX + spotId + '_' + id;
    }

    function alreadyWatched(spotId, ctx) {
        var spot = config.spots[spotId] || {};
        var key = repeatKey(spotId, ctx);
        if (!key) return false;
        var store = (spot.repeat === 'session') ? ss() : ls();
        return sget(store, key) === '1';
    }

    function markWatched(spotId, ctx) {
        var spot = config.spots[spotId] || {};
        var key = repeatKey(spotId, ctx);
        if (!key) return;
        var store = (spot.repeat === 'session') ? ss() : ls();
        sset(store, key, '1');
    }

    // ---------- eligibility ----------
    function ads() { return root.bqAds || null; }

    function geoBlocked() {
        if (!country.known) return true; // unknown country: no ad
        return RESTRICTED_COUNTRIES[String(country.value || '').toUpperCase()] === 1;
    }

    function ensureCountry() {
        if (country.known) return Promise.resolve(country.value);
        if (geoPromise) return geoPromise;
        var a = ads();
        var p;
        if (a && typeof a.ensureGeo === 'function') {
            p = Promise.resolve().then(function () { return a.ensureGeo(); }).then(function () {
                var info = typeof a.readCountry === 'function' ? a.readCountry() : null;
                if (info && info.known && info.value) return info.value;
                return null;
            });
        } else if (typeof root.fetch === 'function') {
            p = root.fetch('/cdn-cgi/trace', { credentials: 'omit', cache: 'no-store' }).then(function (r) {
                return r && r.ok ? r.text() : '';
            }).then(function (t) {
                var m = String(t || '').match(/(?:^|\n)loc=([A-Za-z]{2})(?:\n|$)/);
                return m ? m[1].toUpperCase() : null;
            });
        } else {
            p = Promise.resolve(null);
        }
        geoPromise = p.then(function (c) {
            if (c && c !== 'XX' && c !== 'T1') { country.known = true; country.value = String(c).toUpperCase(); }
            return country.value;
        }).catch(function () { return null; });
        return geoPromise;
    }

    function holdoutFor(a, user, admin) {
        try {
            if (admin) return false;
            if (!a || typeof a.inHoldout !== 'function' || typeof a.assignmentId !== 'function') return false;
            var pct = typeof a.holdoutPct === 'function' ? Number(a.holdoutPct()) : 20;
            if (!isFinite(pct)) pct = 20;
            return !!a.inHoldout(a.assignmentId(user), pct);
        } catch (e) { return false; }
    }

    /**
     * Pure decision. input:
     *   spot, config, user (fresh user doc or null), userUnknown, admin,
     *   countryKnown, country, holdout, privacyOptOut, tctvSource,
     *   alreadyWatched
     * Returns { show: boolean, reason: string }.
     */
    function decide(input) {
        input = input || {};
        var cfg = input.config || config;
        var spotId = String(input.spot || '');
        var spot = cfg.spots && cfg.spots[spotId];
        var no = function (reason) { return { show: false, reason: reason }; };
        // TCTV has its own switch and does not depend on the master switch.
        if (!isTrue(cfg.masterEnabled) && !(spot && spot.independent === true)) return no('master-off');
        if (!spot) return no('unknown-spot');
        if (!isTrue(spot.enabled)) return no('spot-off');
        if (!cfg.provider || cfg.provider === 'none') return no('no-provider');
        if (spotId === 'tctv' && input.directLink === true) return no('tctv-direct-link');
        if (spotId === 'tctv' && input.alreadyOnTctv === true) return no('tctv-already-open');
        if (input.userUnknown === true) return no('unknown-user');
        var user = input.user;
        var a = ads();
        if (!user || !user.uid || user.isAnonymous === true) return no('guest');
        var admin = input.admin === true;
        if (a) {
            try {
                if (typeof a.isKidsAccount === 'function' && a.isKidsAccount(user)) return no('kids');
                if (typeof a.isClassroomAccount === 'function' && a.isClassroomAccount(user)) return no('classroom');
                if (!admin && typeof a.isPremiumAccount === 'function' && a.isPremiumAccount(user)) return no('premium');
                if (typeof a.hasKnownAdultAge === 'function' && !a.hasKnownAdultAge(user)) return no('no-adult-confirm');
            } catch (e) { return no('eligibility-error'); }
        } else {
            if (user.isMinor === true || user.under13 === true || user.kids === true || user.isKids === true || user.kidsMode === true) return no('kids');
            if (user.classroom === true || user.isClassroom === true || user.classroomMode === true) return no('classroom');
            if (!admin && user.premium && user.premium.active === true) return no('premium');
            if (!(user.over18 === true && user.ageUnder18 !== true && user.ageConfirmBlocked !== true)) return no('no-adult-confirm');
        }
        if (user.ageUnder18 === true) return no('under-18');
        if (!input.countryKnown) return no('country-unknown');
        if (RESTRICTED_COUNTRIES[String(input.country || '').toUpperCase()] === 1) return no('geo');
        if (input.holdout === true && !admin) return no('holdout');
        if (input.privacyOptOut === true) return no('privacy-opt-out');
        if (input.alreadyWatched === true) return no('already-watched');
        return { show: true, reason: 'eligible' };
    }

    function tctvSource() {
        try { return String(root._tctvCurrentSource || ''); } catch (e) { return ''; }
    }

    function gather(spotId, ctx) {
        var a = ads();
        var user = null, unknown = true, admin = false, optOut = false;
        try { admin = !!(a && typeof a.isAdminAccount === 'function' ? a.isAdminAccount() : root._isAdminClaim === true); } catch (e) {}
        try { user = a && typeof a.getFreshUserDoc === 'function' ? a.getFreshUserDoc() : null; } catch (e) { user = null; }
        try { unknown = a && typeof a.isUserUnknown === 'function' ? !!a.isUserUnknown({}) : true; } catch (e) { unknown = true; }
        if (!a || !user) unknown = true; // without ads.js or a fresh user doc, fail open (no ad)
        try { optOut = !!(a && typeof a.isPrivacyShareOptedOut === 'function' && a.isPrivacyShareOptedOut({})); } catch (e) { optOut = false; }
        return {
            spot: spotId,
            config: config,
            user: user,
            userUnknown: unknown,
            admin: admin,
            countryKnown: country.known,
            country: country.value,
            holdout: holdoutFor(a, user, admin),
            privacyOptOut: optOut,
            directLink: !!(ctx && ctx.directLink),
            alreadyOnTctv: !!(ctx && ctx.alreadyOnTctv),
            alreadyWatched: alreadyWatched(spotId, ctx)
        };
    }

    // ---------- providers ----------
    /**
     * Adapter contract: { load(ctx) -> Promise<creative> }, where creative is
     *   { kind: 'video', sources: [{src, type}], captions: url|null, label }
     *   or { kind: 'element', mount: function (container, hooks), label }
     * hooks: ready(), complete(), error(reason).
     * A network adapter must be registered with its real unit ids from the
     * approved account. None is included here.
     */
    function registerProvider(name, adapter) {
        if (typeof name === 'string' && adapter && typeof adapter.load === 'function') providers[name] = adapter;
    }

    registerProvider('test', {
        testOnly: true,
        load: function () {
            if (!isStagingHost()) return Promise.reject(new Error('test provider is staging only'));
            return Promise.resolve({
                kind: 'video',
                test: true,
                label: 'TEST AD (staging only)',
                sources: [
                    { src: TEST_VIDEO.webm, type: 'video/webm' },
                    { src: TEST_VIDEO.mp4, type: 'video/mp4' }
                ],
                captions: TEST_VIDEO.vtt
            });
        }
    });

    function currentProvider() {
        var name = config.provider;
        if (stagingPreviewRequested() && (!name || name === 'none')) name = 'test';
        return providers[name] || null;
    }

    function effectiveConfig() {
        if (!stagingPreviewRequested()) return config;
        var c = clone(config);
        c.masterEnabled = true;
        Object.keys(c.spots).forEach(function (id) { c.spots[id].enabled = true; });
        if (!c.provider || c.provider === 'none') c.provider = 'test';
        return c;
    }

    // ---------- ad blocker hint ----------
    function adBlockSuspected() {
        try {
            if (root._bqAdBlockDetected === true) return true;
            var d = root.document;
            if (!d || !d.body) return false;
            var bait = d.createElement('div');
            bait.className = 'adsbox ad-banner adsbygoogle';
            bait.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;';
            d.body.appendChild(bait);
            var blocked = bait.offsetHeight === 0 || bait.clientHeight === 0 ||
                (root.getComputedStyle && root.getComputedStyle(bait).display === 'none');
            bait.remove();
            return !!blocked;
        } catch (e) { return false; }
    }

    // ---------- UI ----------
    function doc() { return root.document; }

    function buildOverlay(spotId, creative) {
        var d = doc();
        var spot = config.spots[spotId] || {};
        var wrap = d.createElement('div');
        wrap.id = 'bqVideoAdGate';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-labelledby', 'bqVagTitle');
        wrap.tabIndex = -1;
        wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;';
        var card = d.createElement('div');
        card.style.cssText = 'background:#111827;color:#f3f4f6;border:1px solid #374151;border-radius:14px;padding:14px;max-width:680px;width:100%;box-sizing:border-box;font-family:inherit;max-height:96vh;overflow:auto;';
        var head = d.createElement('div');
        head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;';
        var badge = d.createElement('span');
        badge.id = 'bqVagAdLabel';
        badge.textContent = creative && creative.test ? 'Ad · TEST' : 'Ad';
        badge.style.cssText = 'font-size:0.72rem;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;background:#f7931a;color:#111;border-radius:4px;padding:2px 6px;';
        var count = d.createElement('span');
        count.id = 'bqVagCountdown';
        count.setAttribute('aria-live', 'off');
        count.style.cssText = 'font-size:0.85rem;color:#d1d5db;';
        count.textContent = 'Loading ad…';
        head.appendChild(badge);
        head.appendChild(count);
        var title = d.createElement('h2');
        title.id = 'bqVagTitle';
        title.style.cssText = 'font-size:1rem;margin:0 0 8px;';
        // TCTV: a plain between-screens ad. No "watch to continue" wording.
        title.textContent = spotId === 'tctv' ? 'Timechain TV opens after this ad' : 'Watch this ad to continue to ' + (spot.label || 'this feature');
        var stage = d.createElement('div');
        stage.id = 'bqVagStage';
        stage.style.cssText = 'position:relative;width:100%;background:#000;border-radius:8px;overflow:hidden;aspect-ratio:16/9;';
        var note = d.createElement('p');
        note.id = 'bqVagNote';
        note.style.cssText = 'font-size:0.78rem;color:#9ca3af;margin:8px 0;line-height:1.4;';
        note.textContent = spotId === 'tctv'
            ? 'The ad plays muted. You can turn sound on or skip it.'
            : 'The ad plays muted. You can turn sound on. If the ad does not load, you continue automatically.';
        var actions = d.createElement('div');
        actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;';
        function btn(id, text) {
            var b = d.createElement('button');
            b.type = 'button';
            b.id = id;
            b.textContent = text;
            b.style.cssText = 'padding:10px 14px;border-radius:8px;border:1px solid #4b5563;background:#1f2937;color:#f3f4f6;font:inherit;font-size:0.85rem;cursor:pointer;min-height:40px;';
            return b;
        }
        var sound = btn('bqVagSound', 'Sound off');
        sound.setAttribute('aria-pressed', 'false');
        var leave = btn('bqVagLeave', spotId === 'tctv' ? 'Skip ad' : (spotId === 'chat' ? 'Not now (DMs stay open)' : 'Not now'));
        if (spotId === 'tctv') {
            leave.setAttribute('aria-label', 'Skip ad and open Timechain TV');
            leave.style.background = '#f7931a';
            leave.style.color = '#111';
            leave.style.fontWeight = '800';
        }
        if (spotId === 'chat') {
            var dm = btn('bqVagDms', 'Open DMs');
            actions.appendChild(dm);
        }
        actions.appendChild(sound);
        actions.appendChild(leave);
        card.appendChild(head);
        card.appendChild(title);
        card.appendChild(stage);
        card.appendChild(note);
        card.appendChild(actions);
        wrap.appendChild(card);
        return wrap;
    }

    function trapFocus(wrap, ev) {
        if (ev.key !== 'Tab') return;
        var f = wrap.querySelectorAll('button, video, [href], [tabindex]:not([tabindex="-1"])');
        var list = Array.prototype.filter.call(f, function (el) { return !el.disabled && el.offsetParent !== null; });
        if (!list.length) return;
        var first = list[0], last = list[list.length - 1];
        if (ev.shiftKey && doc().activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && doc().activeElement === last) { ev.preventDefault(); first.focus(); }
    }

    /**
     * Show the ad. Resolves { watched: boolean, outcome: string, action }.
     * outcome 'left' means the player chose Not now; 'dms' means Open DMs.
     */
    function present(spotId, provider, ctx) {
        return new Promise(function (resolve) {
            var d = doc();
            var settled = false;
            var wrap = null;
            var video = null;
            var loadTimer = null;
            var capTimer = null;
            var prevFocus = null;
            var ready = false;
            var betweenScreens = spotId === 'tctv';
            var pushedHistory = false;

            function onPop(ev) {
                // Phone Back (or browser Back) while the TCTV ad shows: move on.
                if (!betweenScreens) return;
                // Keep the app's own Back handling from also navigating away.
                try { if (ev && ev.stopImmediatePropagation) ev.stopImmediatePropagation(); } catch (e) {}
                finish({ watched: false, outcome: 'skip', fromBack: true });
            }

            function finish(result) {
                if (settled) return;
                settled = true;
                if (betweenScreens) {
                    try { root.removeEventListener('popstate', onPop, true); } catch (e) {}
                    if (pushedHistory && !result.fromBack) {
                        try { root.history.back(); } catch (e) {}
                    }
                }
                clearTimeout(loadTimer);
                clearTimeout(capTimer);
                try { if (video) { video.pause(); video.removeAttribute('src'); } } catch (e) {}
                try { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (e) {}
                try { d.removeEventListener('keydown', onKey, true); } catch (e) {}
                try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) {}
                active = null;
                resolve(result);
            }
            function onKey(ev) {
                if (!wrap) return;
                if (ev.key === 'Escape') { ev.preventDefault(); finish({ watched: false, outcome: betweenScreens ? 'skip' : 'left' }); return; }
                trapFocus(wrap, ev);
            }

            var provider_;
            try { provider_ = provider; } catch (e) { provider_ = null; }
            if (!provider_) { finish({ watched: false, outcome: 'no-provider' }); return; }

            loadTimer = setTimeout(function () { finish({ watched: false, outcome: 'timeout' }); }, config.loadTimeoutMs);

            var loadP;
            try { loadP = Promise.resolve(provider_.load({ spot: spotId, ctx: ctx || {} })); }
            catch (e) { loadP = Promise.reject(e); }

            loadP.then(function (creative) {
                if (settled) return;
                if (!creative || (creative.kind !== 'video' && creative.kind !== 'element')) { finish({ watched: false, outcome: 'no-fill' }); return; }
                try { prevFocus = d.activeElement; } catch (e) {}
                wrap = buildOverlay(spotId, creative);
                d.body.appendChild(wrap);
                d.addEventListener('keydown', onKey, true);
                active = { finish: finish };
                var stage = wrap.querySelector('#bqVagStage');
                var count = wrap.querySelector('#bqVagCountdown');
                var sound = wrap.querySelector('#bqVagSound');
                var leave = wrap.querySelector('#bqVagLeave');
                var dm = wrap.querySelector('#bqVagDms');
                leave.addEventListener('click', function () { finish({ watched: false, outcome: betweenScreens ? 'skip' : 'left' }); });
                if (betweenScreens) {
                    // Give phone Back something to pop without leaving the page.
                    try {
                        root.history.pushState({ bqVagTctvAd: 1 }, '', root.location.href);
                        pushedHistory = true;
                        root.addEventListener('popstate', onPop, true);
                    } catch (e) { pushedHistory = false; }
                }
                if (dm) dm.addEventListener('click', function () { finish({ watched: false, outcome: 'dms' }); });

                function markReady() {
                    if (ready || settled) return;
                    ready = true;
                    clearTimeout(loadTimer);
                    capTimer = setTimeout(function () { finish({ watched: false, outcome: 'ad-too-long' }); }, config.maxAdMs);
                }

                if (creative.kind === 'video') {
                    video = d.createElement('video');
                    video.id = 'bqVagVideo';
                    video.muted = true;
                    video.defaultMuted = true;
                    video.playsInline = true;
                    video.setAttribute('playsinline', '');
                    video.setAttribute('muted', '');
                    video.controls = false;
                    video.preload = 'auto';
                    video.setAttribute('aria-label', (creative.test ? 'Test ad' : 'Advertisement') + ', plays muted');
                    video.style.cssText = 'width:100%;height:100%;display:block;background:#000;';
                    (creative.sources || []).forEach(function (s) {
                        var src = d.createElement('source');
                        src.src = s.src; if (s.type) src.type = s.type;
                        src.addEventListener('error', function () {});
                        video.appendChild(src);
                    });
                    if (creative.captions) {
                        var tr = d.createElement('track');
                        tr.kind = 'captions';
                        tr.srclang = 'en';
                        tr.label = 'English';
                        tr.src = creative.captions;
                        tr.default = true;
                        video.appendChild(tr);
                    }
                    stage.appendChild(video);
                    sound.addEventListener('click', function () {
                        video.muted = !video.muted;
                        sound.textContent = video.muted ? 'Sound off' : 'Sound on';
                        sound.setAttribute('aria-pressed', video.muted ? 'false' : 'true');
                    });
                    video.addEventListener('playing', markReady);
                    video.addEventListener('timeupdate', function () {
                        markReady();
                        var left = Math.max(0, Math.ceil((video.duration || 0) - (video.currentTime || 0)));
                        if (isFinite(left) && video.duration) count.textContent = 'Ad · ' + left + 's left';
                    });
                    video.addEventListener('ended', function () { finish({ watched: true, outcome: 'completed' }); });
                    video.addEventListener('error', function () { finish({ watched: false, outcome: 'error' }); });
                    var p;
                    try { p = video.play(); } catch (e) { p = Promise.reject(e); }
                    if (p && typeof p.catch === 'function') {
                        p.catch(function () {
                            // Autoplay refused even muted: do not block the player.
                            finish({ watched: false, outcome: 'autoplay-blocked' });
                        });
                    }
                    try { if (video.textTracks && video.textTracks[0]) video.textTracks[0].mode = 'showing'; } catch (e) {}
                } else {
                    sound.style.display = 'none';
                    try {
                        creative.mount(stage, {
                            ready: markReady,
                            complete: function () { finish({ watched: true, outcome: 'completed' }); },
                            error: function () { finish({ watched: false, outcome: 'error' }); },
                            countdown: function (text) { count.textContent = String(text || ''); }
                        });
                    } catch (e) { finish({ watched: false, outcome: 'error' }); }
                }
                try { leave.focus(); } catch (e) {}
            }).catch(function () {
                finish({ watched: false, outcome: 'error' });
            });
        });
    }

    // ---------- gate ----------
    /**
     * Run the gate for a spot. Always resolves with
     * { proceed: boolean, shown: boolean, reason: string }.
     * proceed=false only when the player chose "Not now" (or Open DMs).
     */
    function run(spotId, ctx) {
        return new Promise(function (resolve) {
            var done = false;
            function out(proceed, shown, reason) { if (!done) { done = true; resolve({ proceed: proceed, shown: shown, reason: reason }); } }
            try {
                var saved = config;
                config = effectiveConfig();
                var cfgNow = config;
                config = saved;
                var spot = cfgNow.spots[spotId];
                if (!isTrue(cfgNow.masterEnabled) && !(spot && spot.independent === true)) { out(true, false, 'master-off'); return; }
                if (!spot || !isTrue(spot.enabled)) { out(true, false, spot ? 'spot-off' : 'unknown-spot'); return; }
                if (active) { out(true, false, 'busy'); return; }
                if (typeof doc() === 'undefined') { out(true, false, 'no-document'); return; }
                if (alreadyWatched(spotId, ctx)) { out(true, false, 'already-watched'); return; }
                ensureCountry().then(function () {
                    try {
                        var savedCfg = config;
                        config = cfgNow;
                        var input = gather(spotId, ctx);
                        var decision = decide(input);
                        if (!decision.show) { config = savedCfg; out(true, false, decision.reason); return; }
                        if (adBlockSuspected()) { config = savedCfg; out(true, false, 'adblock'); return; }
                        var provider = currentProvider();
                        config = savedCfg;
                        if (!provider) { out(true, false, 'no-provider'); return; }
                        present(spotId, provider, ctx).then(function (r) {
                            if (spotId === 'tctv') {
                                // Never required: every outcome opens TCTV. Shown once per session.
                                markWatched(spotId, ctx);
                                out(true, true, r.watched ? 'watched' : (r.outcome === 'skip' ? 'skipped' : 'fail-open:' + r.outcome));
                                return;
                            }
                            if (r.watched) {
                                markWatched(spotId, ctx);
                                out(true, true, 'watched');
                            } else if (r.outcome === 'left' || r.outcome === 'dms') {
                                out(false, true, r.outcome);
                            } else {
                                out(true, true, 'fail-open:' + r.outcome);
                            }
                        }, function () { out(true, true, 'fail-open:exception'); });
                    } catch (e) { out(true, false, 'fail-open:exception'); }
                }, function () { out(true, false, 'fail-open:geo'); });
            } catch (e) { out(true, false, 'fail-open:exception'); }
        });
    }

    // ---------- hooks ----------
    function openDms() {
        try {
            if (typeof root.renderChatHub === 'function') { root.renderChatHub('dms'); return; }
        } catch (e) {}
    }

    function wrapFn(name, spotFor) {
        var orig = root[name];
        if (typeof orig !== 'function' || orig._bqVagWrapped) return false;
        var wrapped = function () {
            var self = this, args = arguments;
            var spotId = null, ctx = {};
            try { var s = spotFor.apply(null, [args, orig]); if (s) { spotId = s.spot; ctx = s.ctx || {}; if (s.skip) spotId = null; } } catch (e) { spotId = null; }
            if (!spotId) return orig.apply(self, args);
            if (wrapped._bqVagPending) return undefined;
            wrapped._bqVagPending = true;
            return run(spotId, ctx).then(function (r) {
                wrapped._bqVagPending = false;
                if (r.proceed) return orig.apply(self, args);
                if (r.reason === 'dms') openDms();
                return undefined;
            }, function () {
                wrapped._bqVagPending = false;
                return orig.apply(self, args);
            });
        };
        wrapped._bqVagWrapped = true;
        wrapped._bqVagOriginal = orig;
        root[name] = wrapped;
        return true;
    }

    function anyOn() {
        var c = effectiveConfig();
        return Object.keys(c.spots).some(function (id) {
            var sp = c.spots[id];
            if (!isTrue(sp.enabled)) return false;
            return isTrue(c.masterEnabled) || sp.independent === true;
        });
    }

    // Direct link to TCTV, a channel or a video: /timechain-tv, /tv,
    // #timechain-tv, #tv, or share links with ch= or src=tctv...
    var directTctv = false;
    function detectDirectTctv() {
        try {
            var path = String(root.location.pathname || '').replace(/\/+$/, '');
            var hash = String(root.location.hash || '').replace(/^#/, '').split('/')[0].split('?')[0];
            var search = String(root.location.search || '');
            if (path === '/timechain-tv' || path === '/tv' || /\/tv\.html$/.test(path)) return true;
            if (hash === 'timechain-tv' || hash === 'tv') return true;
            if (/[?&](ch|v|video)=/.test(search) || /[?&]src=tctv/.test(search)) return true;
        } catch (e) {}
        return false;
    }
    function onTctvNow() {
        try {
            if (root._tctvActive === true) return true;
            if (root.currentPage === 'timechain-tv' || root.currentPage === 'tv') return true;
            var d = doc();
            if (d && d.body && d.body.classList && d.body.classList.contains('tctv-active')) return true;
        } catch (e) {}
        return false;
    }

    var chatDmsIntent = false;
    function installHooks() {
        if (typeof root === 'undefined' || typeof doc() === 'undefined') return;
        if (!anyOn()) return; // switches off: wrap nothing, no behavior change
        function favorSkip() {
            // No ad when the hash itself would be refused (Favor not active,
            // sats off, signed out).
            try {
                if (!root.favorState || !root.favorState.favorActive) return true;
                if (!uid()) return true;
            } catch (e) {}
            return false;
        }
        wrapFn('minerDoHash', function () { return favorSkip() ? { skip: true } : { spot: 'sfHash' }; });
        wrapFn('_sfFloatHash', function () { return favorSkip() ? { skip: true } : { spot: 'sfHash' }; });
        wrapFn('showSpinWheel', function () {
            // Already spun today (and not a bonus spin): the wheel only shows
            // "already spun", so no ad first.
            try {
                if (!root._bonusSpinActive) {
                    var today = dayKey();
                    var local = sget(ls(), 'btc_last_spin_date');
                    var server = (root.currentUser && root.currentUser.lastSpinDate) ? String(root.currentUser.lastSpinDate) : '';
                    if (local === today || server === today) return { skip: true };
                }
            } catch (e) {}
            return { spot: 'dailySpin' };
        });
        // TCTV: wrap go(), so the step runs before go hides the current
        // screen, loads TCTV scripts or creates the TCTV screen or player.
        // switchStation and video changes never call go, so no ad there.
        wrapFn('go', function (args) {
            var id = args && args.length ? args[0] : '';
            if (id !== 'timechain-tv' && id !== 'tv') return { skip: true };
            if (directTctv) { directTctv = false; return { skip: true }; }
            if (onTctvNow()) return { skip: true };
            return { spot: 'tctv', ctx: { directLink: false, alreadyOnTctv: false } };
        });
        wrapFn('renderChatHub', function (args) {
            var tab = args && args.length ? args[0] : 'global';
            if (tab === 'dms' || chatDmsIntent) return { skip: true };
            return { spot: 'chat' };
        });
        wrapFn('toggleChatOverlay', function () {
            var open = false;
            try { open = root._chatOverlayOpen === true; } catch (e) {}
            if (open) return { skip: true }; // closing is never gated
            return { spot: 'chat' };
        });
    }

    function watchDmsLinks() {
        // A direct-message deep link (#dm, #dms, ?dm=) must open without an ad.
        try {
            var h = String(root.location.hash || '') + ' ' + String(root.location.search || '');
            if (/dm/i.test(h)) chatDmsIntent = true;
        } catch (e) {}
    }

    function boot() {
        try {
            if (root.BQ_VIDEO_AD_GATE_CONFIG) mergeConfig(config, root.BQ_VIDEO_AD_GATE_CONFIG);
            watchDmsLinks();
            directTctv = detectDirectTctv();
            installHooks();
            if (!anyOn()) return;
            // Lazy-loaded features define their functions later.
            var tries = 0;
            var t = setInterval(function () {
                tries++;
                try { installHooks(); } catch (e) {}
                if (tries > 600) clearInterval(t);
            }, 500);
            ensureCountry();
        } catch (e) {}
    }

    var api = {
        VERSION: VERSION,
        DEFAULTS: clone(DEFAULTS),
        configure: configure,
        getConfig: getConfig,
        decide: decide,
        run: run,
        registerProvider: registerProvider,
        installHooks: installHooks,
        repeatKey: repeatKey,
        alreadyWatched: alreadyWatched,
        markWatched: markWatched,
        isStagingHost: isStagingHost,
        stagingPreviewRequested: stagingPreviewRequested,
        adBlockSuspected: adBlockSuspected,
        RESTRICTED_COUNTRIES: RESTRICTED_COUNTRIES,
        _setCountryForTest: function (c) {
            if (typeof document !== 'undefined') return;
            if (c) { country.known = true; country.value = String(c).toUpperCase(); } else { country.known = false; country.value = null; }
        }
    };
    root.bqVideoAdGate = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
        else boot();
    }
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
