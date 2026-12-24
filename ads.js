/**
 * Bitcoin Quest ads (RLDA-40).
 *
 * Homepage: A-ADS unit 2463147 (https iframe, in-flow, no z-index 99998).
 * Learn + arcade: AdSense script (ca-pub-7244515226002177) in reserved slots.
 * Every ad, including A-ADS, requires a signed-in user with a known adult
 * age (Phil, Nov 25, 9:15-9:16 PM ET: "let's require the 18+ check for
 * all ads including A-ADS" and "A. Guests see no ads until they sign up
 * and confirm 18+"). Guests, signed-out users, and accounts with no
 * known adult age get no ads at all: no script or iframe is loaded.
 * Hard rule (Phil, Nov 25): no ads of any kind on Timechain TV screens —
 * no paid ads, no ad breaks, nothing overlaying or pausing the player.
 *
 * Kids, Classroom, and Premium accounts never see ads.
 * A configurable ad-free holdout (default 20%; Phil, Nov 25: "A. Make
 * the ad-free group 20%") is assigned stably per signed-in user id.
 * Only eligible (18+) users are counted in holdout logging. Change
 * BQ_ADS_HOLDOUT_PCT only.
 * Admins (window._isAdminClaim, set from the Firebase admin custom
 * claim) skip the holdout and the Premium no-ads perk so they see the
 * same ads as the ads group. Kids, Classroom, age, geo, privacy, TCTV,
 * and other gates are unchanged. Never key this off a uid, email, or
 * user-doc field.
 *
 * Holdout vs ads is recorded as aggregate daily-active and next-day-return
 * counts only (ads_holdout_stats/{YYYY-MM-DD}). No per-user export.
 *
 * Privacy choices (feat/ads-privacy-choices-1126): honor Global Privacy
 * Control and a "Your Privacy Choices" opt-out. Opted-out users get
 * AdSense non-personalized ads (requestNonPersonalizedAds=1 / npa=1) and
 * never A-ADS (A-ADS's policy allows cookies, web beacons, and device
 * identifiers). Store the toggle in localStorage and, when signed in, on
 * the account via the setPrivacyShareOptOut callable (no rules change).
 * EEA, UK, and Switzerland (and unknown country) get no ads until
 * ADS_EEA_ENABLED / BQ_ADS_EEA_ENABLED is true, after AdSense Privacy &
 * messaging (Funding Choices) is on. Fail closed. Country comes from the
 * existing /cdn-cgi/trace endpoint; no worker publish is required for geo.
 */
(function (root) {
    'use strict';

    // Phase 2 (Phil, Dec 23, 9:06 PM ET): the 20% no-ads group ends.
    // Set window.BQ_ADS_HOLDOUT_PCT = 20 to bring it back.
    var HOLDOUT_PCT = 0;
    var AADS_UNIT = '2463147';
    var AADS_SRC = 'https://acceptable.a-ads.com/2463147/?size=Adaptive';
    var ADSENSE_CLIENT = 'ca-pub-7244515226002177';
    var ADSENSE_SRC = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7244515226002177';
    var DEVICE_KEY = 'bq_ads_device';
    var AGG_TODAY_KEY = 'bq_ads_agg_today';
    var AGG_YDAY_KEY = 'bq_ads_agg_yday';
    var ALLOWED_SURFACES = {
        home: true,
        'learning-quests': true,
        'proof-of-play': true,
        arcade: true
    };
    var ADSENSE_SURFACES = {
        'learning-quests': true,
        'proof-of-play': true,
        arcade: true
    };
    var TCTV_SURFACES = {
        'timechain-tv': true,
        tv: true,
        tctv: true
    };
    var KIDS_SURFACES = {
        kids: true,
        'kids-family': true,
        'kids-and-family': true
    };
    var SENSITIVE_SURFACES = {
        claim: true,
        withdraw: true,
        wallet: true,
        nwc: true,
        login: true,
        signin: true,
        'sign-in': true,
        admin: true,
        faucet: true
    };

    // Server-sourced users/{uid} snapshot used for the 18+ gate. Never
    // filled from localStorage btc_profile_cache or window flags.
    var freshUserDoc = null;

    // Hold one firebase object for the life of this file. index.html and
    // 404.html load firebase-*-compat.js and firebase-config.js (all defer)
    // before ads.js, so the object is already on the page when this runs.
    // If it is missing at load (tests or an unexpected order), take it on
    // first use and then keep that same object.
    var firebaseRef = null;
    function adsFirebase() {
        if (firebaseRef) return firebaseRef;
        try {
            if (typeof firebase !== 'undefined' && firebase) firebaseRef = firebase;
            else if (root && root.firebase) firebaseRef = root.firebase;
        } catch (e) {}
        return firebaseRef;
    }
    adsFirebase();

    function isNodeProcess() {
        try {
            return typeof process !== 'undefined' && !!process.versions && !!process.versions.node;
        } catch (e) {
            return false;
        }
    }

    var OPT_OUT_KEY = 'bq_privacy_share_opt_out';
    var OPT_OUT_AT_KEY = 'bq_privacy_share_opt_out_at';
    var COUNTRY_SESSION_KEY = 'bq_ads_country';
    var TRACE_PATH = '/cdn-cgi/trace';
    var ACCOUNT_OPTOUT_FIELD = 'privacyShareOptOut';
    var CALLABLE_NAME = 'setPrivacyShareOptOut';
    // EEA + UK + Switzerland, plus EU outermost regions Cloudflare may return.
    // ADS_EEA_ENABLED / BQ_ADS_EEA_ENABLED stays false until AdSense Privacy &
    // messaging (Funding Choices) is on and verified. Unknown country = no ads.
    var RESTRICTED_COUNTRIES = {
        AT: 1, BE: 1, BG: 1, HR: 1, CY: 1, CZ: 1, DK: 1, EE: 1, FI: 1, FR: 1,
        DE: 1, GR: 1, HU: 1, IS: 1, IE: 1, IT: 1, LV: 1, LI: 1, LT: 1, LU: 1,
        MT: 1, NL: 1, NO: 1, PL: 1, PT: 1, RO: 1, SK: 1, SI: 1, ES: 1, SE: 1,
        GB: 1, CH: 1, AX: 1, GF: 1, GP: 1, MQ: 1, RE: 1, YT: 1, MF: 1, BL: 1
    };
    var UNKNOWN_COUNTRY_CODES = { XX: 1, T1: 1 };
    var geoState = { started: false, resolved: false, country: null };

    function eeaAdsEnabled() {
        var raw = null;
        if (root) {
            if (root.BQ_ADS_EEA_ENABLED != null) raw = root.BQ_ADS_EEA_ENABLED;
            else if (root.ADS_EEA_ENABLED != null) raw = root.ADS_EEA_ENABLED;
        }
        return raw === true || raw === 1 || raw === 'true' || raw === '1';
    }

    function isRestrictedCountry(code) {
        if (!code) return false;
        return RESTRICTED_COUNTRIES[String(code).toUpperCase()] === 1;
    }

    function hasGpc(input) {
        if (input && input.gpc === true) return true;
        if (input && input.gpc === false) return false;
        try {
            var nav = (typeof navigator !== 'undefined') ? navigator : (root && root.navigator);
            return !!(nav && nav.globalPrivacyControl === true);
        } catch (e) {
            return false;
        }
    }

    function localOptedOut() {
        return storageGet(OPT_OUT_KEY) === '1';
    }

    function accountOptedOut(user) {
        if (!user) user = freshUserDoc;
        return !!(user && user[ACCOUNT_OPTOUT_FIELD] === true);
    }

    function isPrivacyShareOptedOut(input) {
        input = input || {};
        if (hasGpc(input)) return true;
        if (localOptedOut()) return true;
        var user = null;
        try { user = userForAge(input); } catch (e) { user = freshUserDoc; }
        if (accountOptedOut(user) || accountOptedOut(input.user)) return true;
        return false;
    }

    function persistAccountOptOut(optedOut) {
        try {
            if (!signedInUid()) return Promise.resolve(false);
            var fb = adsFirebase();
            if (!fb || !fb.functions) return Promise.resolve(false);
            var fn = fb.functions().httpsCallable(CALLABLE_NAME);
            return Promise.resolve(fn({ optedOut: !!optedOut })).then(function () {
                return true;
            }).catch(function () {
                return false;
            });
        } catch (e) {
            return Promise.resolve(false);
        }
    }

    var personalizedAdsLive = false;
    var lastSeenGpc = false;

    var pendingPrivacyReload = false;

    function personalizedArtifactsLive() {
        if (typeof document === 'undefined') return false;
        var scripts = document.getElementsByTagName('script');
        var i, src, ins;
        for (i = 0; i < scripts.length; i++) {
            src = scripts[i].src || '';
            if (src.indexOf('adsbygoogle.js') !== -1 && src.indexOf('npa=1') === -1 && scripts[i].getAttribute('data-npa') !== '1') {
                return true;
            }
        }
        ins = document.querySelectorAll ? document.querySelectorAll('ins.adsbygoogle') : [];
        for (i = 0; i < ins.length; i++) {
            if (ins[i].getAttribute('data-npa-on-unknown') !== '1') return true;
        }
        return false;
    }

    function flushDeferredPrivacyReload() {
        if (!pendingPrivacyReload) return false;
        if (sensitiveUiOpen()) return false;
        pendingPrivacyReload = false;
        return requestPrivacyReload();
    }

    function requestPrivacyReload() {
        try {
            if (root && typeof root.BQ_ADS_RELOAD === 'function') {
                root.BQ_ADS_RELOAD();
                return true;
            }
        } catch (e) {}
        try {
            if (typeof location !== 'undefined' && location && typeof location.reload === 'function') {
                location.reload();
                return true;
            }
        } catch (e2) {}
        return false;
    }

    // Mid-page opt-out or GPC: drop personalized slots immediately. If a
    // personalized AdSense tag already loaded, reload so the old library
    // cannot keep requesting personalized ads. Tests may stub BQ_ADS_RELOAD.
    function applyPrivacyChoiceNow(input) {
        var opted = isPrivacyShareOptedOut(input);
        applyNonPersonalizedAds(opted);
        if (!opted) pendingPrivacyReload = false;
        if (opted) {
            // Inspect the page before hideAllSlots() strips the tags.
            var mustReload = personalizedAdsLive || pendingPrivacyReload || personalizedArtifactsLive();
            // Personalized AdSense must be dropped (and usually reloaded) so
            // the next inject is npa=1. For A-ADS-only Home, skip the hide
            // and let sync() switch the slot to NPA AdSense instead.
            if (mustReload) {
                hideAllSlots();
                // Keep a deferred reload armed if one is already waiting, so a
                // later apply() during claim/withdraw cannot fall through to
                // sync() and refill slots.
                personalizedAdsLive = false;
                if (sensitiveUiOpen()) {
                    pendingPrivacyReload = true;
                    try { updatePrivacyChoicesUi(); } catch (e) {}
                    return { reloaded: false, optedOut: true, deferredReload: true };
                }
                pendingPrivacyReload = false;
                if (requestPrivacyReload()) {
                    try { updatePrivacyChoicesUi(); } catch (e2) {}
                    return { reloaded: true, optedOut: true };
                }
            } else {
                personalizedAdsLive = false;
            }
        }
        var decision = sync(input);
        try { updatePrivacyChoicesUi(); } catch (e2) {}
        return { reloaded: false, optedOut: opted, decision: decision };
    }

    function setShareOptOut(optedOut) {
        optedOut = !!optedOut;
        storageSet(OPT_OUT_KEY, optedOut ? '1' : '0');
        storageSet(OPT_OUT_AT_KEY, String(Date.now()));
        if (freshUserDoc) freshUserDoc[ACCOUNT_OPTOUT_FIELD] = optedOut;
        persistAccountOptOut(optedOut);
        // Mid-session opt-out must drop a personalized tag already on the
        // page. removeAdsenseArtifacts + clear slots live in hideAllSlots,
        // so the next fill injects npa=1 instead of returning early.
        if (optedOut) hideAllSlots();
        return applyPrivacyChoiceNow();
    }

    function watchPrivacySignals() {
        var now = hasGpc();
        if (now && !lastSeenGpc) applyPrivacyChoiceNow();
        lastSeenGpc = now;
        flushDeferredPrivacyReload();
    }

    function parseTraceCountry(text) {
        if (!text) return null;
        var m = String(text).match(/(?:^|\n)loc=([A-Za-z]{2})(?:\n|$)/);
        if (!m) return null;
        return m[1].toUpperCase();
    }

    function readCountry(input) {
        input = input || {};
        // A console caller must not override geo with { country: 'US' }.
        // Node unit tests still pass country through allowExplicitUser().
        if (allowExplicitUser(input) && Object.prototype.hasOwnProperty.call(input, 'country')) {
            var c = input.country;
            if (c == null || c === '') return { apply: true, known: false, value: null };
            var up = String(c).toUpperCase();
            if (UNKNOWN_COUNTRY_CODES[up] === 1) return { apply: true, known: false, value: up };
            return { apply: true, known: true, value: up };
        }
        if (geoState.resolved) {
            return { apply: true, known: !!geoState.country, value: geoState.country };
        }
        if (geoState.started) {
            return { apply: true, known: false, value: null };
        }
        // Browser / document path: geo has not started, so fills and
        // decide() fail closed. Node unit tests with no document keep the
        // previous contract unless they pass country or start a lookup.
        if (typeof document !== 'undefined') {
            return { apply: true, known: false, value: null };
        }
        return { apply: false, known: false, value: null };
    }

    function isGeoBlocked(input) {
        var info = readCountry(input);
        if (!info.apply) return false;
        if (!info.known) return true;
        if (!isRestrictedCountry(info.value)) return false;
        return !eeaAdsEnabled();
    }

    // Fills (and sync) must not run while country is unknown or the
    // lookup has not started or finished, even if decide() was given no
    // country in a Node test. An explicit input.country wins only when
    // allowExplicitUser() is true (Node tests, never the browser).
    function fillsBlocked(input) {
        if (isGeoBlocked(input)) return true;
        var info = readCountry(input);
        if (!info.apply) return true;
        if (!info.known) return true;
        return false;
    }

    function rememberCountry(code) {
        var known = !!(code && UNKNOWN_COUNTRY_CODES[code] !== 1);
        geoState.started = true;
        geoState.resolved = true;
        geoState.country = known ? code : null;
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) {
                if (geoState.country) sessionStorage.setItem(COUNTRY_SESSION_KEY, geoState.country);
                else sessionStorage.removeItem(COUNTRY_SESSION_KEY);
            }
        } catch (e) {}
        return geoState.country;
    }

    function fetchCountrySignal() {
        var fetchFn = (root && root.fetch) || (typeof fetch === 'function' ? fetch : null);
        if (!fetchFn) return Promise.resolve(null);
        return Promise.resolve(fetchFn(TRACE_PATH, { credentials: 'omit', cache: 'no-store' })).then(function (res) {
            if (!res || !res.ok) return null;
            if (typeof res.text === 'function') return res.text();
            return null;
        }).then(function (text) {
            return parseTraceCountry(text);
        }).catch(function () {
            return null;
        });
    }

    function ensureGeo() {
        if (geoState.resolved) return Promise.resolve(geoState.country);
        geoState.started = true;
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) {
                var cached = sessionStorage.getItem(COUNTRY_SESSION_KEY);
                if (cached && /^[A-Z]{2}$/.test(cached) && UNKNOWN_COUNTRY_CODES[cached] !== 1) {
                    // Session cache is a hint only after a live check in this
                    // document. Still fail closed until this page's fetch returns,
                    // except in tests that set the cache then mark resolved.
                }
            }
        } catch (e) {}
        return fetchCountrySignal().then(function (code) {
            rememberCountry(code);
            return geoState.country;
        });
    }

    function adsenseScriptSrc(npa) {
        if (npa) {
            return ADSENSE_SRC + (ADSENSE_SRC.indexOf('?') >= 0 ? '&' : '?') + 'npa=1';
        }
        // Official client tag. When ADS_EEA_ENABLED is on and AdSense Privacy
        // & messaging is published, Funding Choices attaches to this tag. No
        // custom CMP.
        return ADSENSE_SRC;
    }

    function applyNonPersonalizedAds(npa) {
        if (!root) return;
        root.adsbygoogle = root.adsbygoogle || [];
        if (npa) root.adsbygoogle.requestNonPersonalizedAds = 1;
    }

    function shouldSkipAads(input) {
        return isPrivacyShareOptedOut(input);
    }

    function privacyChoicesOpenRequested() {
        var open = false;
        try {
            // Peek only. ranking.js reads this flag to scroll Settings, then
            // removes it. Consuming it here dropped the scroll.
            if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('btc_open_privacy_choices') === '1') {
                open = true;
            }
        } catch (e) {}
        try {
            var loc = (root && root.location) || (typeof location !== 'undefined' ? location : null);
            var hash = loc && loc.hash ? String(loc.hash).replace(/^#/, '') : '';
            var first = hash.split('/')[0];
            if (first === 'privacy-choices' || first === 'settings-privacy-choices') open = true;
        } catch (e2) {}
        return open;
    }

    function updatePrivacyChoicesUi() {
        if (typeof document === 'undefined') return;
        var opted = isPrivacyShareOptedOut();
        var gpc = hasGpc();
        var box = document.getElementById('bqPrivacyShareOptOut');
        if (box) {
            box.checked = opted;
            if (gpc) box.setAttribute('aria-description', 'Your browser sent a Global Privacy Control signal.');
        }
        var note = document.getElementById('bqPrivacyChoicesGpcNote');
        if (note) note.hidden = !gpc;
        var modalNote = document.getElementById('bqPrivacyChoicesModalGpcNote');
        if (modalNote) modalNote.hidden = !gpc;
        var modalBox = document.getElementById('bqPrivacyChoicesModalOptOut');
        if (modalBox) modalBox.checked = opted;
    }

    function openPrivacyChoices() {
        if (typeof document === 'undefined') return;
        var existing = document.getElementById('bqPrivacyChoicesModal');
        if (existing) {
            existing.hidden = false;
            updatePrivacyChoicesUi();
            try { existing.focus(); } catch (e) {}
            return;
        }
        var wrap = document.createElement('div');
        wrap.id = 'bqPrivacyChoicesModal';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-labelledby', 'bqPrivacyChoicesTitle');
        wrap.tabIndex = -1;
        wrap.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:16px;';
        var opted = isPrivacyShareOptedOut();
        var gpc = hasGpc();
        wrap.innerHTML = '<div style="background:var(--card-bg,#111);color:var(--text,#eee);border:1px solid var(--border,#333);border-radius:12px;padding:20px;max-width:420px;width:100%;font-family:inherit;">' +
            '<h2 id="bqPrivacyChoicesTitle" style="margin:0 0 10px;font-size:1.1rem;">Your Privacy Choices</h2>' +
            '<p style="margin:0 0 12px;font-size:0.9rem;line-height:1.5;color:var(--text-muted,#bbb);">Opt out of sharing cookie and device identifiers for personalized ads. Eligible users still see non-personalized ads. We also honor Global Privacy Control (GPC) from your browser.</p>' +
            '<label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:0.9rem;">' +
            '<input type="checkbox" id="bqPrivacyChoicesModalOptOut"' + (opted ? ' checked' : '') + '>' +
            '<span>Do not sell or share my personal information</span></label>' +
            '<p id="bqPrivacyChoicesModalGpcNote" style="margin:10px 0 0;font-size:0.8rem;color:var(--text-muted,#bbb);"' + (gpc ? '' : ' hidden') + '>Your browser sent a Global Privacy Control signal, so personalized ads are already off.</p>' +
            '<div style="margin-top:16px;text-align:right;"><button type="button" id="bqPrivacyChoicesClose" style="padding:8px 14px;border-radius:8px;border:1px solid var(--border,#333);background:var(--bg-side,#222);color:inherit;cursor:pointer;font-family:inherit;">Close</button></div>' +
            '</div>';
        document.body.appendChild(wrap);
        var box = document.getElementById('bqPrivacyChoicesModalOptOut');
        if (box) box.addEventListener('change', function () { setShareOptOut(box.checked); });
        var close = document.getElementById('bqPrivacyChoicesClose');
        if (close) close.addEventListener('click', function () { wrap.hidden = true; });
        wrap.addEventListener('click', function (ev) { if (ev.target === wrap) wrap.hidden = true; });
        try { wrap.focus(); } catch (e3) {}
    }

    function holdoutPct() {
        var raw = (root && root.BQ_ADS_HOLDOUT_PCT != null) ? root.BQ_ADS_HOLDOUT_PCT : HOLDOUT_PCT;
        var n = Number(raw);
        if (!isFinite(n) || n < 0) n = HOLDOUT_PCT;
        if (n > 100) n = 100;
        return n;
    }

    function etDateKey(d) {
        d = d || new Date();
        try {
            var parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'America/New_York',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).formatToParts(d);
            var y = '', m = '', day = '';
            for (var i = 0; i < parts.length; i++) {
                if (parts[i].type === 'year') y = parts[i].value;
                if (parts[i].type === 'month') m = parts[i].value;
                if (parts[i].type === 'day') day = parts[i].value;
            }
            if (y && m && day) return y + '-' + m + '-' + day;
        } catch (e) {}
        return d.toISOString().slice(0, 10);
    }

    function previousEtDateKey(d) {
        var today = etDateKey(d);
        var parts = String(today).split('-');
        if (parts.length !== 3) return today;
        var prev = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]) - 1, 12, 0, 0));
        var y = prev.getUTCFullYear();
        var m = ('0' + (prev.getUTCMonth() + 1)).slice(-2);
        var day = ('0' + prev.getUTCDate()).slice(-2);
        return y + '-' + m + '-' + day;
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

    function bucket(id) {
        return fnv1a(String(id || '')) % 100;
    }

    function inHoldout(id, pct) {
        if (pct == null) pct = holdoutPct();
        return bucket(id) < pct;
    }

    function storageGet(key) {
        try {
            if (typeof localStorage === 'undefined') return null;
            return localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    function storageSet(key, value) {
        try {
            if (typeof localStorage === 'undefined') return;
            localStorage.setItem(key, value);
        } catch (e) {}
    }

    function deviceId() {
        var id = storageGet(DEVICE_KEY);
        if (id && /^[a-f0-9]{16,64}$/i.test(id)) return id;
        var bytes = [];
        var i;
        if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
            var buf = new Uint8Array(16);
            crypto.getRandomValues(buf);
            for (i = 0; i < buf.length; i++) bytes.push((buf[i] + 256).toString(16).slice(-2));
        } else {
            for (i = 0; i < 16; i++) bytes.push(('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2));
        }
        id = bytes.join('');
        storageSet(DEVICE_KEY, id);
        return id;
    }

    function assignmentId(user) {
        if (user && user.uid && user.isAnonymous !== true) return String(user.uid);
        if (user && user.uid) return 'anon:' + String(user.uid);
        return 'dev:' + deviceId();
    }

    function isPremiumAccount(user) {
        return !!(user && user.premium && user.premium.active === true);
    }

    // Same flag the rest of the app uses (settleAdminClaim in ranking.js
    // after getIdTokenResult). A user-doc admin/role field is ignored.
    function isAdminAccount() {
        try {
            return !!(root && root._isAdminClaim === true);
        } catch (e) {
            return false;
        }
    }

    function accountLabel(user) {
        if (!user) return '';
        return String(
            user.accountType || user.planType || user.plan || user.role || user.mode || ''
        ).toLowerCase();
    }

    function ageBandOf(user) {
        if (!user) return '';
        return String(user.ageBand || user.age_band || '').toLowerCase();
    }

    function isKidsAccount(user) {
        if (!user) return false;
        // isMinor, under13, and ageBand ('under13' | 'minor') are not set
        // anywhere in this repo yet. When Family/Classroom seats ship, the
        // server must set these exact fields, plus premium.plan
        // family_monthly / family_months, on the user doc.
        if (user.isMinor === true || user.under13 === true) return true;
        if (user.kids === true || user.isKids === true || user.kidsMode === true) return true;
        var band = ageBandOf(user);
        if (band === 'under13' || band === 'minor' || band === 'child' || band === 'kids' || band === 'kid') return true;
        var t = accountLabel(user);
        return t === 'kids' || t === 'kid' || t === 'child' || t === 'family-child' || t === 'minor';
    }

    // Every ad, including A-ADS, is only for a signed-in user whose own
    // fresh Firestore user doc says over18===true, and does not say
    // ageUnder18 or ageConfirmBlocked. Guests, anonymous sessions, kids
    // accounts, and accounts with no age fields get no ads. This function
    // reads only the provided doc-shaped object; it never reads
    // localStorage btc_profile_cache, window._bqAgeConfirmed18, or any
    // other client flag, so an admin un-confirm sticks and the console
    // cannot turn ads on by setting a flag.
    function hasKnownAdultAge(user) {
        if (!user || user.isAnonymous === true || !user.uid) return false;
        if (isKidsAccount(user)) return false;
        return user.over18 === true && user.ageUnder18 !== true && user.ageConfirmBlocked !== true;
    }

    function allowExplicitUser(input) {
        input = input || {};
        // Honor a caller-supplied user, and the test-only
        // _bqAdsAllowExplicitUser flag, only in Node tests. In the
        // browser, ignore both so a console caller cannot turn ads on.
        if (typeof document !== 'undefined') return false;
        return true;
    }

    function signedInUid() {
        try {
            var u = null;
            var fb = adsFirebase();
            if (fb && fb.auth) u = fb.auth().currentUser;
            else if (typeof auth !== 'undefined' && auth) u = auth.currentUser;
            if (u && u.uid && u.isAnonymous !== true) return String(u.uid);
        } catch (e) {}
        return '';
    }

    function adsFirestore(db) {
        if (db) return db;
        var fb = adsFirebase();
        if (fb && fb.firestore) {
            try { return fb.firestore(); } catch (e) { return null; }
        }
        return null;
    }

    function applyFreshUserSnap(uid, snap) {
        var id = String(uid || '');
        var signed = signedInUid();
        if (!id || !signed || signed !== id || !snap || !snap.exists) {
            freshUserDoc = null;
            return null;
        }
        if (snap.metadata && snap.metadata.fromCache === true) {
            return freshUserDoc;
        }
        var data = {};
        try { data = snap.data() || {}; } catch (e) { data = {}; }
        freshUserDoc = { uid: id };
        var key;
        for (key in data) {
            if (Object.prototype.hasOwnProperty.call(data, key)) freshUserDoc[key] = data[key];
        }
        return freshUserDoc;
    }

    function fetchFreshUserDoc(uid, firestore) {
        // Browser callers cannot inject a fake db. Node tests may still pass one.
        if (!allowExplicitUser({})) firestore = null;
        var id = String(uid || signedInUid() || '');
        if (!id) {
            freshUserDoc = null;
            return Promise.resolve(null);
        }
        var signed = signedInUid();
        if (signed && signed !== id) {
            freshUserDoc = null;
            return Promise.resolve(null);
        }
        var db = adsFirestore(firestore);
        if (!db) return Promise.resolve(null);
        var ref = db.collection('users').doc(id);
        var req;
        try { req = ref.get({ source: 'server' }); } catch (e) { req = ref.get(); }
        return Promise.resolve(req).then(function (snap) {
            if (signedInUid() !== id) return null;
            applyFreshUserSnap(id, snap);
            return copyFreshUserDoc();
        }).catch(function () {
            if (signedInUid() === id) freshUserDoc = null;
            return null;
        });
    }

    function copyFreshUserDoc() {
        return freshUserDoc ? Object.freeze(Object.assign({}, freshUserDoc)) : null;
    }

    function getFreshUserDoc() {
        return copyFreshUserDoc();
    }

    // The 18+ gate uses only an explicit test/doc user (non-DOM) or the
    // server-sourced snapshot. Never currentUser (may be cache-painted),
    // never btc_profile_cache, never window._bqAgeConfirmed18.
    function userForAge(input) {
        input = input || {};
        if (allowExplicitUser(input) && Object.prototype.hasOwnProperty.call(input, 'user')) {
            return input.user;
        }
        return freshUserDoc;
    }

    function isGuestUser(user) {
        if (!user) return true;
        if (user.isAnonymous === true) return true;
        if (!user.uid) return true;
        return false;
    }

    function premiumPlanId(user) {
        if (!user || !user.premium) return '';
        return String(user.premium.plan || user.premium.planId || user.premium.planType || '').toLowerCase();
    }

    function isFamilyOrClassroomPlan(user) {
        if (!user) return false;
        if (user.premium && user.premium.family === true) return true;
        var plan = premiumPlanId(user);
        if (!plan) return false;
        if (plan === 'family_monthly' || plan === 'family_months' || plan === 'family' || plan === 'classroom') return true;
        return plan.indexOf('family') === 0 || plan.indexOf('classroom') === 0;
    }

    function isClassroomAccount(user) {
        if (!user) return false;
        if (user.classroom === true || user.isClassroom === true || user.classroomMode === true) return true;
        if (isFamilyOrClassroomPlan(user)) return true;
        var t = accountLabel(user);
        return t === 'classroom' || t === 'student' || t === 'school' || t === 'family' || t === 'family-classroom';
    }

    function normalizeToken(value) {
        return String(value || '').toLowerCase().replace(/_/g, '-');
    }

    function tokenLooksLikeKids(value) {
        var s = normalizeToken(value);
        if (!s) return false;
        if (KIDS_SURFACES[s]) return true;
        if (s === 'kids-family' || s.indexOf('kids-family') !== -1) return true;
        return /(^|[\/?#&=-])kids([\/?#&=-]|$)/.test(s);
    }

    function isKidsSurface(ctx) {
        ctx = ctx || {};
        if (tokenLooksLikeKids(ctx.surface) || tokenLooksLikeKids(ctx.page) || tokenLooksLikeKids(ctx.category) || tokenLooksLikeKids(ctx.channel) || tokenLooksLikeKids(ctx.topic) || tokenLooksLikeKids(ctx.section)) return true;
        var path = pathOf(ctx);
        var extra = '';
        if (ctx.hash) extra = String(ctx.hash);
        else if (typeof location !== 'undefined') extra = String(location.hash || '') + String(location.search || '');
        if (tokenLooksLikeKids(path) || tokenLooksLikeKids(extra)) return true;
        if (/(marketplace\/kids|\/kids-family\b|[?&#]category=kids\b|[?&#]channel=kids-family\b)/i.test(path + extra)) return true;
        if (typeof currentPage !== 'undefined' && tokenLooksLikeKids(currentPage)) return true;
        if (root && (tokenLooksLikeKids(root._mktCategory) || tokenLooksLikeKids(root._tctvChannel) || tokenLooksLikeKids(root._lqTopic))) return true;
        return false;
    }

    function isSensitiveSurface(ctx) {
        ctx = ctx || {};
        var surface = normalizeToken(ctx.surface || ctx.page || '');
        if (SENSITIVE_SURFACES[surface]) return true;
        if (typeof currentPage !== 'undefined' && SENSITIVE_SURFACES[normalizeToken(currentPage)]) return true;
        var path = normalizeToken(pathOf(ctx));
        if (/\/(claim|withdraw|wallet|nwc|admin|login|sign-in|signin|faucet)(\/|$)/.test(path)) return true;
        return false;
    }

    function sensitiveUiOpen() {
        if (typeof document === 'undefined') return false;
        var ids = ['claimModal', 'withdrawModal', 'walletModal', 'nwcModal', 'adminPanel', 'admin-panel', 'loginModal', 'usernamePrompt', 'btcClaimSessionPopup'];
        var i, el;
        for (i = 0; i < ids.length; i++) {
            el = document.getElementById(ids[i]);
            if (el && !el.hidden && !el.classList.contains('hidden')) return true;
        }
        return !!(document.querySelector('.bq-claim-modal:not(.hidden), .bq-wallet-modal:not(.hidden), .bq-admin-panel:not(.hidden)'));
    }

    function isUserUnknown(input) {
        input = input || {};
        if (allowExplicitUser(input) && Object.prototype.hasOwnProperty.call(input, 'user')) return false;
        if (input.userUnknown === true) return true;
        if (input.userUnknown === false) return false;
        if (root && root._bqAdsUserUnknown === true) return true;
        if (freshUserDoc && freshUserDoc.uid) return false;
        if (root && root._bqAdsAuthReady === true) return false;
        // In the browser, ads stay off until auth (and a fresh user doc, when signed in) is ready.
        if (typeof document !== 'undefined' && !(root && root._bqAdsAuthReady === true)) return true;
        return false;
    }

    function pathOf(ctx) {
        if (ctx && ctx.path) return String(ctx.path);
        if (typeof location === 'undefined') return '';
        return String(location.pathname || '');
    }

    function isTimechainTvSurface(ctx) {
        ctx = ctx || {};
        var surface = String(ctx.surface || ctx.page || '');
        if (TCTV_SURFACES[surface]) return true;
        if (ctx.tctvActive === true) return true;
        var path = pathOf(ctx).replace(/\/+$/, '') || '/';
        if (path === '/timechain-tv' || path === '/tv') return true;
        if (typeof document !== 'undefined' && document.body && document.body.classList.contains('tctv-active')) return true;
        if (root && root._tctvActive === true) return true;
        if (typeof currentPage !== 'undefined' && TCTV_SURFACES[currentPage]) return true;
        return false;
    }

    function currentSurface(ctx) {
        ctx = ctx || {};
        if (isTimechainTvSurface(ctx)) return 'timechain-tv';
        if (ctx.surface) return ctx.surface;
        if (ctx.page) return ctx.page;
        if (typeof currentPage !== 'undefined' && currentPage) return currentPage;
        if (root && root._popActive === true) return 'proof-of-play';
        if (typeof document !== 'undefined') {
            if (document.getElementById('lqHub')) return 'learning-quests';
            if (document.getElementById('popOverlay')) return 'proof-of-play';
            var home = document.getElementById('home');
            if (home && !home.classList.contains('hidden')) return 'home';
        }
        var path = pathOf(ctx);
        if (path === '/' || path === '' || path === '/index.html') return 'home';
        return '';
    }

    function isAllowedSurface(surface) {
        return !!ALLOWED_SURFACES[surface];
    }

    // Username-only accounts are Firebase anonymous sessions (RLDA-57), but
    // they can answer the server 18+ check once they have a username. Their
    // fresh server doc counts when it has a username and over18 === true.
    function anonDocAdult(doc) {
        if (!doc || typeof doc.username !== 'string' || !doc.username.trim()) return false;
        if (isKidsAccount(doc) || isClassroomAccount(doc)) return false;
        return doc.over18 === true && doc.ageUnder18 !== true && doc.ageConfirmBlocked !== true;
    }

    /**
     * Decide whether ads may show, and which experiment group (if any)
     * this daily-active belongs to. Guests, users without a known adult
     * age, and restricted accounts are ad-free and are left out of the
     * holdout-vs-ads comparison.
     */
    function decide(input) {
        input = input || {};
        var user = userForAge(input);
        var surface = currentSurface(input);
        // Phase 2: an open overlay (profile, leaderboard, topics, Learn sheet,
        // Quests/Nook) or a topic page is the screen the player sees.
        if (typeof document !== 'undefined' && P2.phase2On() && !isTimechainTvSurface(input)) {
            var p2s = P2.phase2Surface();
            if (p2s) surface = p2s;
        } else if (input && input.phase2Surface && P2.PHASE2_SURFACES[input.phase2Surface]) {
            surface = input.phase2Surface;
        }
        var tctv = isTimechainTvSurface(input) || surface === 'timechain-tv';
        var kidsSurface = isKidsSurface(input);
        var sensitive = isSensitiveSurface(input);
        var pct = input.holdoutPct != null ? Number(input.holdoutPct) : holdoutPct();
        if (!isFinite(pct) || pct < 0) pct = HOLDOUT_PCT;
        if (pct > 100) pct = 100;
        var unknown = isUserUnknown(input);
        var guest = isGuestUser(user);
        var adult = hasKnownAdultAge(user);
        // Phase 2 visitors: signed-out visitors and bare guests who answered
        // "I'm 18 or older" on the inline check (only when visitor ads are on).
        var visitorState = null;
        if (guest && P2.visitorAdsOn()) {
            visitorState = P2.visitorAgeState(input);
        } else if (guest && P2.visitorAdsOn() && allowExplicitUser(input) && Object.prototype.hasOwnProperty.call(input, 'visitor')) {
            visitorState = input.visitor || null;
        }
        var visitor = false;
        var aDoc = guest ? P2.anonDoc() : null;
        var visitorBlockedDoc = !!(aDoc && (isKidsAccount(aDoc) || isClassroomAccount(aDoc) || (isPremiumAccount(aDoc) && !isAdminAccount()) || aDoc.ageUnder18 === true || aDoc.ageConfirmBlocked === true));
        if (guest && aDoc && anonDocAdult(aDoc) && !visitorBlockedDoc) {
            // Username-only anonymous account that confirmed 18+ on the server.
            guest = false;
            adult = true;
            user = aDoc;
        }
        var id = unknown ? null : assignmentId(user);
        var admin = isAdminAccount();
        var holdout = !unknown && !guest && adult && !admin && inHoldout(id, pct);
        var geoBlocked = isGeoBlocked(input);
        var optedOut = isPrivacyShareOptedOut(input);
        var reason = null;
        var experimentGroup = null;
        var show = false;

        if (unknown) {
            reason = 'unknown';
        } else if (tctv) {
            reason = 'tctv';
        } else if (isKidsAccount(user) || (aDoc && isKidsAccount(aDoc))) {
            reason = 'kids';
        } else if (isClassroomAccount(user) || (aDoc && isClassroomAccount(aDoc))) {
            reason = 'classroom';
        } else if ((isPremiumAccount(user) || (aDoc && isPremiumAccount(aDoc))) && !admin) {
            reason = 'premium';
        } else if (guest && visitorState === 'adult' && !visitorBlockedDoc) {
            if (geoBlocked) {
                reason = 'geo';
            } else if (kidsSurface) {
                reason = 'kids-surface';
            } else if (sensitive) {
                reason = 'sensitive';
            } else if (!isAllowedSurface(surface) && !PHASE2_SURFACES[surface]) {
                reason = 'surface';
            } else {
                show = true;
                visitor = true;
            }
        } else if (guest) {
            reason = visitorState === 'under' ? 'age' : 'guest';
        } else if (!adult) {
            reason = 'age';
        } else if (geoBlocked) {
            reason = 'geo';
        } else if (kidsSurface) {
            reason = 'kids-surface';
        } else if (sensitive) {
            reason = 'sensitive';
        } else if (holdout) {
            reason = 'holdout';
            experimentGroup = 'holdout';
        } else if (!isAllowedSurface(surface) && !(P2.phase2On() && P2.PHASE2_SURFACES[surface])) {
            reason = 'surface';
        } else {
            show = true;
            experimentGroup = 'ads';
        }

        // Eligible (signed-in, known adult age, not kids/classroom/premium,
        // not on TCTV) users in the experiment still belong to holdout or
        // ads even when the current surface has no slot, so daily-active
        // return can be compared later. Guests and no-age users are left
        // out, so holdout logging counts only eligible (18+) users.
        // Admins skip holdout and the Premium no-ads perk, so a signed-in
        // adult admin is counted in the ads group when otherwise eligible.
        if (!unknown && !tctv && !guest && adult && !isKidsAccount(user) && !isClassroomAccount(user) && !(isPremiumAccount(user) && !admin) && !geoBlocked) {
            experimentGroup = holdout ? 'holdout' : 'ads';
            if (holdout) reason = 'holdout';
            else if (!show) reason = reason || (kidsSurface ? 'kids-surface' : (sensitive ? 'sensitive' : 'surface'));
        }

        return {
            show: show,
            reason: reason,
            surface: surface,
            experimentGroup: experimentGroup,
            assignmentId: id,
            holdoutPct: pct,
            bucket: unknown ? null : bucket(id),
            npa: !!(show && optedOut),
            skipAads: !!(show && optedOut),
            privacyOptOut: !!optedOut,
            visitor: visitor,
            visitorState: visitorState,
            geoBlocked: !!geoBlocked,
            country: readCountry(input).value || null
        };
    }

    function shouldShowAds(input) {
        return decide(input).show === true;
    }

    function aadsIframeHtml() {
        return '<iframe data-aa="' + AADS_UNIT + '" src="' + AADS_SRC + '"' +
            ' sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"' +
            ' referrerpolicy="no-referrer"' +
            ' style="border:0;padding:0;width:100%;height:auto;overflow:hidden;display:block;max-width:100%;position:relative;z-index:0;"' +
            ' title="Advertisement" loading="lazy"></iframe>';
    }

    function adsenseAllowed(decision, input) {
        if (!decision || decision.show !== true) return false;
        if (!ADSENSE_SURFACES[decision.surface]) return false;
        if (isSensitiveSurface(input) || sensitiveUiOpen()) return false;
        input = input || {};
        var user = userForAge(input);
        if (!hasKnownAdultAge(user)) return false;
        return true;
    }

    // Home is not an AdSense surface by default (it stays A-ADS). When A-ADS
    // is skipped because of GPC or a privacy opt-out, allow the same NPA
    // AdSense fallback Learn and the arcade already use.
    function npaFallbackAllowed(decision, input) {
        if (!decision || decision.show !== true) return false;
        if (isSensitiveSurface(input) || sensitiveUiOpen()) return false;
        input = input || {};
        var user = userForAge(input);
        if (!hasKnownAdultAge(user)) return false;
        if (ADSENSE_SURFACES[decision.surface]) return true;
        return decision.surface === 'home';
    }

    // Desktop side rails (desktop-rails.js): at 1280px+ with the rails on, the
    // one home ad slot lives in the right rail instead of the center column.
    // The rails script sets data-active="1" on #bqRailAd only while they show.
    function railAdHost() {
        if (typeof document === 'undefined') return null;
        var host = document.getElementById('bqRailAd');
        return host && host.getAttribute('data-active') === '1' ? host : null;
    }

    function placeHomeSlot(slot) {
        if (typeof document === 'undefined' || !slot) return slot;
        var railHost = railAdHost();
        if (railHost) {
            if (slot.parentNode !== railHost) railHost.appendChild(slot);
            return slot;
        }
        var hero = document.getElementById('homeHero');
        var parent = hero && hero.parentNode;
        if (!parent) return slot;
        // Signed-in Home hides #homeHero (html.home-signed-in { display:none }),
        // so the slot must be a sibling after the hero, not a child of it.
        var insideHero = false;
        if (typeof hero.contains === 'function') {
            try { insideHero = !!hero.contains(slot); } catch (eC) { insideHero = false; }
        }
        if (!insideHero) {
            var walk = slot.parentNode;
            while (walk) {
                if (walk === hero) { insideHero = true; break; }
                walk = walk.parentNode;
            }
        }
        if (insideHero || slot.parentNode !== parent || slot.previousElementSibling !== hero) {
            if (hero.nextSibling) parent.insertBefore(slot, hero.nextSibling);
            else parent.appendChild(slot);
        }
        return slot;
    }

    function ensureHomeSlot() {
        var slot = typeof document !== 'undefined' ? document.getElementById('bqAadsHome') : null;
        if (slot) return placeHomeSlot(slot);
        if (typeof document === 'undefined') return null;
        var hero = document.getElementById('homeHero');
        var after = hero || document.querySelector('#home .home-inner') || (document.body || null);
        if (!after) return null;
        slot = document.createElement('div');
        slot.id = 'bqAadsHome';
        slot.className = 'bq-ad-slot bq-ad-slot-home';
        slot.hidden = true;
        slot.setAttribute('aria-label', 'Advertisement');
        if (hero && hero.parentNode) {
            if (hero.nextSibling) hero.parentNode.insertBefore(slot, hero.nextSibling);
            else hero.parentNode.appendChild(slot);
        } else if (after.appendChild) {
            after.appendChild(slot);
        }
        var railHostNew = railAdHost();
        if (railHostNew) railHostNew.appendChild(slot);
        return slot;
    }

    function ensureSurfaceSlot(id, parent) {
        if (typeof document === 'undefined' || !parent) return null;
        var slot = document.getElementById(id);
        if (slot && parent.contains(slot)) return slot;
        if (slot && slot.parentNode) slot.parentNode.removeChild(slot);
        slot = document.createElement('div');
        slot.id = id;
        slot.className = 'bq-ad-slot';
        slot.hidden = true;
        slot.setAttribute('aria-label', 'Advertisement');
        if (parent.firstChild) parent.insertBefore(slot, parent.firstChild);
        else parent.appendChild(slot);
        return slot;
    }

    var HOME_RESERVED_CLASS = 'bq-ad-reserved';

    function isHomeSlot(slot) {
        if (!slot) return false;
        if (slot.id === 'bqAadsHome') return true;
        try {
            return !!(slot.classList && slot.classList.contains('bq-ad-slot-home'));
        } catch (e) {
            return (' ' + (slot.className || '') + ' ').indexOf(' bq-ad-slot-home ') !== -1;
        }
    }

    // Reserve #bqAadsHome height up front for signed-in adults so the
    // creative cannot shift the page (CLS). clearSlot drops the class so
    // signed-out visitors stay at zero size via [hidden].
    function reserveHomeSlot(slot, on) {
        if (!isHomeSlot(slot)) return;
        try {
            if (slot.classList) {
                if (on) slot.classList.add(HOME_RESERVED_CLASS);
                else slot.classList.remove(HOME_RESERVED_CLASS);
            }
        } catch (e) {}
    }

    function clearSlot(slot) {
        if (!slot) return;
        slot._bqFillKey = null;
        slot._bqFillHtml = null;
        if (slot.classList) slot.classList.remove('bq-ad-collapsed');
        if (slot.removeAttribute) slot.removeAttribute('data-bq-age-ask');
        reserveHomeSlot(slot, false);
        slot.hidden = true;
        slot.innerHTML = '';
    }

    // Phase 2: a visitor (signed-out or bare guest) who answered the inline
    // 18+ check, or a username-only account whose server doc says 18+.
    function phase2AdultFill(input) {
        try {
            var u = userForAge(input);
            if (!isGuestUser(u)) return false;
            var a = P2.anonDoc();
            if (a && anonDocAdult(a)) return true;
            if (a && (isKidsAccount(a) || isClassroomAccount(a) || a.ageUnder18 === true || a.ageConfirmBlocked === true)) return false;
            return P2.visitorAdsOn() && P2.visitorAgeState(input) === 'adult';
        } catch (e) { return false; }
    }

    function fillAllowed(input) {
        if (!hasKnownAdultAge(userForAge(input)) && !phase2AdultFill(input)) return false;
        if (fillsBlocked(input)) return false;
        return true;
    }

    function fillAads(slot, input) {
        if (!slot) return;
        if (!fillAllowed(input) || shouldSkipAads(input)) {
            clearSlot(slot);
            return;
        }
        reserveHomeSlot(slot, true);
        slot.innerHTML = '<p class="bq-ad-label">Ad</p>' + aadsIframeHtml();
        slot.hidden = false;
    }

    function adsenseScriptPresent() {
        if (typeof document === 'undefined') return false;
        var scripts = document.getElementsByTagName('script');
        for (var i = 0; i < scripts.length; i++) {
            if (scripts[i].src && scripts[i].src.indexOf('adsbygoogle.js') !== -1) return true;
        }
        return false;
    }

    function injectAdsenseScript(npa) {
        if (typeof document === 'undefined') return;
        if (npa == null) npa = isPrivacyShareOptedOut();
        // Request NPA before the official client tag loads so Funding Choices
        // and AdSense both see the opt-out. When npa is off, leave the flag
        // unset so a later Funding Choices message can manage consent.
        applyNonPersonalizedAds(npa);
        var wanted = adsenseScriptSrc(npa);
        if (adsenseScriptPresent()) {
            var existingNpa = false;
            var scripts = document.getElementsByTagName('script');
            var si, src;
            for (si = 0; si < scripts.length; si++) {
                src = scripts[si].src || '';
                if (src.indexOf('adsbygoogle.js') !== -1) {
                    existingNpa = src.indexOf('npa=1') !== -1 || scripts[si].getAttribute('data-npa') === '1';
                    break;
                }
            }
            if (existingNpa === !!npa) return;
            // Mismatch (typically personalized already loaded, now npa=1):
            // drop our artifacts so the next inject is the npa tag.
            removeAdsenseArtifacts();
            scripts = document.getElementsByTagName('script');
            for (si = scripts.length - 1; si >= 0; si--) {
                src = scripts[si].src || '';
                if (src.indexOf('adsbygoogle.js') !== -1 && scripts[si].parentNode) {
                    scripts[si].parentNode.removeChild(scripts[si]);
                }
            }
        }
        var s = document.createElement('script');
        s.async = true;
        s.src = wanted;
        s.crossOrigin = 'anonymous';
        s.setAttribute('data-bq-adsense', '1');
        if (npa) s.setAttribute('data-npa', '1');
        else personalizedAdsLive = true;
        (document.head || document.documentElement).appendChild(s);
    }

    function removeAdsenseArtifacts() {
        if (typeof document === 'undefined') return;
        var nodes = document.querySelectorAll(
            'ins.adsbygoogle, iframe[src*="googlesyndication"], iframe[src*="doubleclick"], [id^="google_ads_"], [id^="aswift_"]'
        );
        for (var i = 0; i < nodes.length; i++) {
            if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
        }
        var scripts = document.querySelectorAll('script[data-bq-adsense="1"]');
        for (var j = 0; j < scripts.length; j++) {
            if (scripts[j].parentNode) scripts[j].parentNode.removeChild(scripts[j]);
        }
    }

    function fillAdsense(slot, input) {
        if (!slot) return;
        if (!fillAllowed(input)) {
            clearSlot(slot);
            return;
        }
        var npa = isPrivacyShareOptedOut(input);
        if (!npa) personalizedAdsLive = true;
        injectAdsenseScript(npa);
        reserveHomeSlot(slot, true);
        slot.innerHTML = '<p class="bq-ad-label">Ad</p>' +
            '<ins class="adsbygoogle" style="display:block;position:relative;z-index:0;"' +
            ' data-ad-client="' + ADSENSE_CLIENT + '"' +
            ' data-ad-format="horizontal"' +
            (slot.id === 'bqAadsHome' && P2.ADSENSE_SLOT_IDS.home ? ' data-ad-slot="' + P2.ADSENSE_SLOT_IDS.home + '"' : '') +
            ' data-full-width-responsive="true"' +
            (npa ? ' data-npa-on-unknown="1"' : '') +
            '></ins>';
        slot.hidden = false;
        try {
            applyNonPersonalizedAds(npa);
            root.adsbygoogle = root.adsbygoogle || [];
            root.adsbygoogle.push({});
        } catch (e) {}
    }

    function fillSlot(slot, decision, input, preferAdsense) {
        if (!slot) return;
        if (!fillAllowed(input) || fillsBlocked(input) || !decision || decision.show !== true) {
            clearSlot(slot);
            return;
        }
        // Phase 2: AdSense display units wait for Google's approval. Until
        // then every display spot uses A-ADS, and an opted-out (NPA) viewer
        // gets no ad instead of an empty AdSense box.
        var adsenseReady = P2.adsenseDisplayOn();
        // Learn quests and the arcade keep their existing AdSense units (they
        // collapse when nothing fills). New phase-2 spots use A-ADS for now.
        // Until Google approves the site, adsbygoogle.js is never loaded, so
        // AdSense Auto ads (on for the site) cannot run anywhere. Learn quests
        // and the arcade use A-ADS until then too.
        var useAdsense = !!preferAdsense && adsenseReady && adsenseAllowed(decision, input);
        var kind = '';
        if (decision.skipAads) {
            if (adsenseReady && npaFallbackAllowed(decision, input)) { fillAdsense(slot, input); kind = 'adsense'; }
            else clearSlot(slot);
        } else if (useAdsense) {
            fillAdsense(slot, input); kind = 'adsense';
        } else {
            fillAads(slot, input); kind = 'aads';
        }
        if (kind && !slot.hidden && slot.id !== PHASE2_SLOT_ID) {
            var key = kind + '|' + slot.innerHTML.length;
            if (slot._bqFillKey !== key || slot._bqFillHtml !== slot.innerHTML) {
                slot._bqFillKey = key;
                slot._bqFillHtml = slot.innerHTML;
                P2.watchFill(slot, kind);
            } else if (slot.classList && slot.classList.contains('bq-ad-collapsed')) {
                slot.hidden = true;
            }
        }
    }

    function hideAllSlots() {
        if (typeof document === 'undefined') return;
        var slots = document.querySelectorAll('.bq-ad-slot');
        for (var i = 0; i < slots.length; i++) clearSlot(slots[i]);
        removeAdsenseArtifacts();
    }

    function incPayload(field) {
        var data = {};
        data[field] = 1;
        return data;
    }

    function incrementAggregate(day, field, firestore) {
        if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return Promise.resolve(false);
        if (['holdoutDau', 'adsDau', 'holdoutReturned', 'adsReturned'].indexOf(field) < 0) {
            return Promise.resolve(false);
        }
        var db = firestore;
        var fb = adsFirebase();
        if (!db && fb && fb.firestore) {
            try { db = fb.firestore(); } catch (e) { db = null; }
        }
        if (!db || !fb || !fb.firestore || !fb.firestore.FieldValue) return Promise.resolve(false);
        var ref = db.collection('ads_holdout_stats').doc(day);
        var inc = fb.firestore.FieldValue.increment(1);
        var patch = {};
        patch[field] = inc;
        return ref.set(patch, { merge: true }).then(function () { return true; }).catch(function () {
            // First-write fallback if merge increment on a missing doc is denied.
            return ref.set(incPayload(field)).then(function () { return true; }).catch(function () { return false; });
        });
    }

    /**
     * Record this daily-active's experiment group, and if they were active
     * yesterday, increment that cohort's next-day return count. Writes only
     * four aggregate counters. Never writes a user or device id.
     */
    function recordDailyAggregate(decision, now, firestore) {
        decision = decision || decide();
        var group = decision.experimentGroup;
        if (group !== 'holdout' && group !== 'ads') {
            return { recorded: false, returned: false, group: null, day: null };
        }
        var today = etDateKey(now);
        var yesterday = previousEtDateKey(now);
        var todayMem = null;
        var ydayMem = null;
        try { todayMem = JSON.parse(storageGet(AGG_TODAY_KEY) || 'null'); } catch (e) { todayMem = null; }
        try { ydayMem = JSON.parse(storageGet(AGG_YDAY_KEY) || 'null'); } catch (eY) { ydayMem = null; }
        var recorded = false;
        var returned = false;

        if (todayMem && todayMem.date && todayMem.date !== today) {
            ydayMem = todayMem;
            storageSet(AGG_YDAY_KEY, JSON.stringify(ydayMem));
            todayMem = null;
        }
        if (!(todayMem && todayMem.date === today && todayMem.group === group)) {
            var field = group === 'holdout' ? 'holdoutDau' : 'adsDau';
            incrementAggregate(today, field, firestore);
            storageSet(AGG_TODAY_KEY, JSON.stringify({ date: today, group: group }));
            recorded = true;
        }
        if (ydayMem && ydayMem.date === yesterday && (ydayMem.group === 'holdout' || ydayMem.group === 'ads') && ydayMem.returnedOn !== today) {
            var rfield = ydayMem.group === 'holdout' ? 'holdoutReturned' : 'adsReturned';
            incrementAggregate(yesterday, rfield, firestore);
            ydayMem.returnedOn = today;
            storageSet(AGG_YDAY_KEY, JSON.stringify(ydayMem));
            returned = true;
        }

        return { recorded: recorded, returned: returned, group: group, day: today };
    }

    function sync(input) {
        if (pendingPrivacyReload) {
            hideAllSlots();
            if (flushDeferredPrivacyReload()) return { show: false, reason: 'privacy-reload' };
            return { show: false, reason: 'privacy-reload' };
        }
        if (fillsBlocked(input)) {
            hideAllSlots();
            var blocked = decide(input);
            if (blocked.show) {
                blocked = {
                    show: false,
                    reason: 'geo',
                    surface: blocked.surface,
                    experimentGroup: null,
                    assignmentId: blocked.assignmentId,
                    holdoutPct: blocked.holdoutPct,
                    bucket: blocked.bucket,
                    npa: false,
                    skipAads: false,
                    privacyOptOut: blocked.privacyOptOut,
                    geoBlocked: true,
                    country: blocked.country
                };
            }
            return blocked;
        }
        var decision = decide(input);
        recordDailyAggregate(decision, input && input.now, input && input.firestore);
        if (!decision.show) {
            if (phase2Ask(decision)) return decision;
            hideAllSlots();
            return decision;
        }
        if (decision.surface === 'home') {
            fillSlot(ensureHomeSlot(), decision, input, false);
            var learn = typeof document !== 'undefined' ? document.getElementById('bqAdsenseLearn') : null;
            var arcade = typeof document !== 'undefined' ? document.getElementById('bqAdsenseArcade') : null;
            clearSlot(learn);
            clearSlot(arcade);
        } else if (decision.surface === 'learning-quests') {
            var hub = typeof document !== 'undefined' ? document.getElementById('lqHub') : null;
            var host = hub && (hub.querySelector('div') || hub);
            var learnSlot = ensureSurfaceSlot('bqAdsenseLearn', host);
            fillSlot(learnSlot, decision, input, true);
            clearSlot(typeof document !== 'undefined' ? document.getElementById('bqAadsHome') : null);
            clearSlot(typeof document !== 'undefined' ? document.getElementById('bqAdsenseArcade') : null);
        } else if (decision.surface === 'proof-of-play' || decision.surface === 'arcade') {
            var overlay = typeof document !== 'undefined' ? document.getElementById('popOverlay') : null;
            var popHost = null;
            if (overlay) {
                popHost = overlay.querySelector('.pop-header') ? overlay : overlay;
                var body = overlay.querySelector('#popBody') || overlay;
                popHost = body.parentNode || overlay;
            }
            var arcadeSlot = ensureSurfaceSlot('bqAdsenseArcade', popHost || overlay);
            fillSlot(arcadeSlot, decision, input, true);
            clearSlot(typeof document !== 'undefined' ? document.getElementById('bqAadsHome') : null);
            clearSlot(typeof document !== 'undefined' ? document.getElementById('bqAdsenseLearn') : null);
        } else if (P2.PHASE2_SURFACES[decision.surface]) {
            phase2Fill(decision, input);
        } else {
            hideAllSlots();
        }
        return decision;
    }

    var PHASE2_SLOT_ID = 'bqAdPhase2';
    function questHubTabSafe() {
        try { return document.getElementById('questHubBody') ? String(root._questHubTab || 'quiz') : ''; } catch (e) { return ''; }
    }

    function clearOtherSlots(keepId) {
        if (typeof document === 'undefined') return;
        var slots = document.querySelectorAll('.bq-ad-slot');
        for (var i = 0; i < slots.length; i++) {
            if (slots[i].id !== keepId) clearSlot(slots[i]);
        }
    }

    // One ad per screen: the phase-2 slot is the only one filled, placed at
    // the end of the visible list/page, in normal flow.
    function phase2Fill(decision, input) {
        var hostInfo = P2.phase2Host(decision.surface);
        if (!hostInfo || !hostInfo.el) { hideAllSlots(); return; }
        P2.ensurePhase2Style();
        var slot = P2.ensureEndSlot(PHASE2_SLOT_ID, hostInfo.el, decision.surface);
        clearOtherSlots(PHASE2_SLOT_ID);
        P2.clearAskMark(slot);
        var before = slot.innerHTML;
        var wasHidden = slot.hidden;
        fillSlot(slot, decision, input, false);
        if (!slot.hidden && slot.innerHTML) {
            var kind = slot.querySelector('ins.adsbygoogle') ? 'adsense' : (slot.querySelector('iframe[data-aa]') ? 'aads' : '');
            if (!(before === slot.innerHTML && !wasHidden)) P2.watchFill(slot, kind);
            else if (slot.classList.contains('bq-ad-collapsed')) slot.hidden = true;
        }
    }

    function phase2Ask(decision) {
        if (typeof document === 'undefined') return false;
        if (!decision || !decision.visitorState || decision.visitorState !== 'ask') return false;
        if (!P2.visitorAdsOn()) return false;
        var surface = decision.surface;
        var slot = null;
        if (P2.PHASE2_SURFACES[surface]) {
            var h = P2.phase2Host(surface);
            if (!h || !h.el) return false;
            slot = P2.ensureEndSlot(PHASE2_SLOT_ID, h.el, surface);
        } else if (surface === 'home') {
            slot = ensureHomeSlot();
        } else if (surface === 'learning-quests') {
            var hub = document.getElementById('lqHub');
            slot = ensureSurfaceSlot('bqAdsenseLearn', hub && (hub.querySelector('div') || hub));
        } else if (surface === 'proof-of-play' || surface === 'arcade') {
            var overlay = document.getElementById('popOverlay');
            if (!overlay) return false;
            var body = overlay.querySelector('#popBody') || overlay;
            slot = ensureSurfaceSlot('bqAdsenseArcade', body.parentNode || overlay);
        } else {
            return false;
        }
        if (!slot) return false;
        clearOtherSlots(slot.id);
        reserveHomeSlot(slot, false);
        P2.renderAgeAsk(slot);
        return true;
    }

    function hookFn(obj, name, after) {
        if (!obj || typeof obj[name] !== 'function' || obj[name]._bqAdsHooked) return;
        var orig = obj[name];
        var wrapped = function () {
            var result = orig.apply(this, arguments);
            try {
                if (result && typeof result.then === 'function') {
                    return result.then(function (v) { after(); return v; });
                }
            } catch (e) {}
            after();
            return result;
        };
        wrapped._bqAdsHooked = true;
        obj[name] = wrapped;
    }

    function markUserKnown() {
        if (root) {
            root._bqAdsAuthReady = true;
            root._bqAdsUserUnknown = false;
        }
        sync();
    }

    function markUserUnknown() {
        if (root) {
            root._bqAdsUserUnknown = true;
        }
        hideAllSlots();
    }

    function userDocLooksLoaded(user, uid) {
        if (!user || !uid || user.uid !== uid) return false;
        return user.premium !== undefined || user.isMinor !== undefined || user.ageBand !== undefined || user.under13 !== undefined || user.username !== undefined || user.points !== undefined || user.displayName !== undefined;
    }

    function hookAuth() {
        if (typeof window === 'undefined' || window._bqAdsAuthHooked) return;
        var authObj = null;
        try {
            var fb = adsFirebase();
            if (fb && fb.auth) authObj = fb.auth();
        } catch (e) { authObj = null; }
        if (!authObj && typeof auth !== 'undefined') authObj = auth;
        if (!authObj || typeof authObj.onAuthStateChanged !== 'function') return;
        window._bqAdsAuthHooked = true;
        authObj.onAuthStateChanged(function (signed) {
            if (!signed || signed.isAnonymous === true) {
                freshUserDoc = null;
                // Phase 2: read an anonymous session's own doc (server) so a
                // username-only account that confirmed 18+ can be recognised,
                // and Kids / Classroom / Premium / under-18 flags still apply.
                if (signed && signed.isAnonymous === true && signed.uid) {
                    var auid = String(signed.uid);
                    P2.setAnon(auid);
                    markUserKnown();
                    P2.fetchAnonDoc(auid).then(function () { sync(); });
                    return;
                }
                P2.resetAnon();
                markUserKnown();
                return;
            }
            P2.resetAnon();
            var uid = String(signed.uid || '');
            if (root) root._bqAdsAuthReady = true;
            // A later auth event must not blank a slot that was already
            // filled from a valid user doc for this same account.
            if (userDocLooksLoaded(freshUserDoc, uid)) {
                if (root) root._bqAdsUserUnknown = false;
                sync();
            } else {
                if (root) root._bqAdsUserUnknown = true;
                sync({ userUnknown: true });
            }
            fetchFreshUserDoc(uid).then(function (doc) {
                if (signedInUid() !== uid) return;
                if (doc) markUserKnown();
            });
        });
        hookFn(window, 'loadUser', function () {
            var uid = signedInUid();
            if (!uid) {
                freshUserDoc = null;
                markUserKnown();
                return;
            }
            fetchFreshUserDoc(uid).then(function (doc) {
                if (signedInUid() !== uid) return;
                if (doc) markUserKnown();
            });
        });
    }

    function ensurePrivacyChoicesFooter() {
        if (typeof document === 'undefined' || !document.body) return;
        var el = document.getElementById('bqSitePrivacyFooter');
        if (!el) {
            el = document.createElement('p');
            el.id = 'bqSitePrivacyFooter';
            el.className = 'bq-site-privacy-footer';
            el.innerHTML = '<a href="#privacy-choices">Your Privacy Choices</a>';
            document.body.appendChild(el);
        }
        if (!el.getAttribute('data-bq-bound')) {
            el.setAttribute('data-bq-bound', '1');
            el.addEventListener('click', function (ev) {
                var a = ev.target && ev.target.closest ? ev.target.closest('a') : ev.target;
                if (!a) return;
                ev.preventDefault();
                try { sessionStorage.setItem('btc_open_privacy_choices', '1'); } catch (e) {}
                openPrivacyChoices();
            });
        }
    }

    function hookNavigation() {
        if (typeof window === 'undefined') return;
        hookAuth();
        ensurePrivacyChoicesFooter();
        watchPrivacySignals();
        flushDeferredPrivacyReload();
        hookFn(window, 'go', function () { sync(); });
        hookFn(window, 'enterProofOfPlay', function () { sync({ surface: 'proof-of-play' }); });
        hookFn(window, 'exitProofOfPlay', function () { sync(); });
        hookFn(window, 'renderLearningQuestHub', function () { sync({ surface: 'learning-quests' }); });
        hookFn(window, 'leaveTimechainTV', function () { sync(); });
        hookFn(window, 'renderTimechainTV', function () { hideAllSlots(); });
        hookFn(window, 'renderMarketplace', function () { sync({ surface: 'marketplace' }); });
        // Phase 2 overlays and tabs.
        ['toggleLeaderboard', 'minimizeLeaderboard', 'showUserProfile', 'openTopicsBrowser', 'renderMobileLearnMenu', 'renderTopicsBrowser',
         'closeTopicsBrowser', 'toggleMobileLearnMenu', 'closeMobileSheets', 'showQuestHub',
         '_renderQuestHubTab', '_closeQuestScreen', 'openNookInventory', 'goHome'].forEach(function (name) {
            hookFn(window, name, function () { setTimeout(function () { sync(); }, 60); });
        });
        if (!window._bqAdsP2Clicks) {
            window._bqAdsP2Clicks = true;
            document.addEventListener('click', function () { setTimeout(function () { sync(); }, 250); }, true);
            // Overlays are added/removed from <body>; re-sync when that happens.
            if (typeof MutationObserver === 'function' && document.body) {
                var lastP2 = '';
                var mo2 = new MutationObserver(function () {
                    var now = '';
                    try {
                        var p2now = P2.phase2Surface();
                        var slotMissing = '';
                        if (p2now) {
                            var hs = P2.phase2Host(p2now);
                            var sl = document.getElementById(PHASE2_SLOT_ID);
                            // Menus re-render and drop the slot; put it back.
                            slotMissing = (!hs || !hs.el || !sl || sl.parentNode !== hs.el || (p2now === 'topic' ? !P2.topicSlotPlaced(hs.el, sl) : hs.el.lastElementChild !== sl)) ? '|missing' : '';
                        }
                        now = p2now + slotMissing + '|' + (document.getElementById('msgs') ? document.getElementById('msgs').children.length : 0) + '|' + questHubTabSafe();
                    } catch (e) {}
                    if (now !== lastP2) { lastP2 = now; setTimeout(function () { sync(); }, 80); }
                });
                mo2.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
            }
        }
        if (!window._bqAdsPopstate) {
            window._bqAdsPopstate = true;
            window.addEventListener('popstate', function () { sync(); });
        }
        if (typeof document !== 'undefined' && document.body && !window._bqAdsMo) {
            window._bqAdsMo = new MutationObserver(function () {
                if (document.body.classList.contains('tctv-active')) hideAllSlots();
            });
            window._bqAdsMo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
    }

    function boot() {
        if (root && root.BQ_ADS_NO_BOOT) return;
        if (root && root._bqAdsAuthReady !== true) {
            root._bqAdsUserUnknown = true;
        }
        hookNavigation();
        lastSeenGpc = hasGpc();
        ensurePrivacyChoicesFooter();
        // Fail closed until /cdn-cgi/trace returns a country. No worker change.
        // Start the lookup before any fill; sync() itself also refuses fills
        // until the country is known.
        ensureGeo().then(function () { sync(); });
        sync();
        try { if (privacyChoicesOpenRequested()) openPrivacyChoices(); } catch (e) {}
        if (typeof setInterval === 'function') {
            setInterval(function () { hookNavigation(); watchPrivacySignals(); }, 2000);
        }
        if (typeof document !== 'undefined' && document.addEventListener && !root._bqAdsVisHook) {
            root._bqAdsVisHook = true;
            document.addEventListener('visibilitychange', function () { watchPrivacySignals(); });
        }
        if (typeof document !== 'undefined') {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', function () {
                    hookNavigation();
                    ensureGeo().then(function () { sync(); });
                    sync();
                    try { if (privacyChoicesOpenRequested()) openPrivacyChoices(); } catch (e2) {}
                });
            }
        }
    }

    // ---- AdSense Auto ads guard (Dec 23, 2026) -----------------------------
    // Auto ads is ON for the site in AdSense. It only runs once adsbygoogle.js is
    // on the page. Until Google approves the site, adsbygoogle.js is never loaded
    // (see fillSlot), so Auto ads cannot run. If it is ever loaded (after approval,
    // or by something else), this guard:
    //  - removes Google ads that Auto ads placed outside our own slots, and any
    //    vignette or anchor overlay, whenever the viewer may not see ads (Kids,
    //    Classroom, paid Premium, guests, not confirmed 18+, wallet/claim pages,
    //    TCTV), and reloads once if Auto ads ran earlier in this tab;
    //  - hides Google vignette/anchor overlays and pauses ad requests while chat,
    //    a Learn/Explore menu, a sheet, profile, leaderboard, topics browser or
    //    quest screen is open;
    //  - removes Auto ads in-page placements everywhere, so only our chosen spots
    //    show ads (Home stays at one spot, after the Citadel banner).
    var AUTO_ADS_OVERLAY_SELECTOR = '#google_vignette, ins.adsbygoogle[data-anchor-status], ins.adsbygoogle[data-anchor-shown], [data-vignette-loaded], .grippy-host';
    var AUTO_ADS_PLACED_SELECTOR = '.google-auto-placed, ins.adsbygoogle[data-ad-slot=""]';
    var adsenseEverLoaded = false;

    function adsenseLibraryLive() {
        if (adsenseEverLoaded || personalizedAdsLive) return true;
        if (adsenseScriptPresent()) { adsenseEverLoaded = true; return true; }
        try { if (root.adsbygoogle && root.adsbygoogle.loaded) { adsenseEverLoaded = true; return true; } } catch (e) {}
        return false;
    }

    function nodeInOurSlot(el) {
        try { return !!(el && el.closest && el.closest('.bq-ad-slot')); } catch (e) { return false; }
    }

    function removeAutoAdsNodes(overlaysOnly) {
        if (typeof document === 'undefined' || !document.querySelectorAll) return 0;
        var sel = overlaysOnly ? AUTO_ADS_OVERLAY_SELECTOR : (AUTO_ADS_OVERLAY_SELECTOR + ', ' + AUTO_ADS_PLACED_SELECTOR + ', ins.adsbygoogle, iframe[src*="googlesyndication"], iframe[src*="doubleclick"], [id^="google_ads_"], [id^="aswift_"]');
        var nodes = document.querySelectorAll(sel);
        var n = 0, i, el, top;
        for (i = 0; i < nodes.length; i++) {
            el = nodes[i];
            if (!overlaysOnly && nodeInOurSlot(el)) continue;
            top = el;
            // Remove the outer Auto ads wrapper when there is one.
            try {
                var wrap = el.closest && el.closest('.google-auto-placed, #google_vignette, .grippy-host');
                if (wrap && !nodeInOurSlot(wrap)) top = wrap;
            } catch (e) {}
            if (top.parentNode) { top.parentNode.removeChild(top); n++; }
        }
        return n;
    }

    function setAutoOverlayHidden(hide) {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        var nodes = document.querySelectorAll(AUTO_ADS_OVERLAY_SELECTOR + ', ' + AUTO_ADS_PLACED_SELECTOR);
        var i, el;
        for (i = 0; i < nodes.length; i++) {
            el = nodes[i];
            if (!el || !el.style) continue;
            if (hide) {
                if (el.getAttribute('data-bq-auto-hidden') === '1') continue;
                el.setAttribute('data-bq-auto-hidden', '1');
                el.style.setProperty('display', 'none', 'important');
            } else if (el.getAttribute('data-bq-auto-hidden') === '1') {
                el.removeAttribute('data-bq-auto-hidden');
                el.style.removeProperty('display');
            }
        }
    }

    function shown(el) {
        if (!el || el.hidden) return false;
        try {
            var cs = root.getComputedStyle ? root.getComputedStyle(el) : null;
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch (e) {}
        return true;
    }

    // Chat, menus, sheets and dialogs that an Auto ads overlay could cover.
    function autoAdsUiOpen() {
        if (typeof document === 'undefined') return false;
        var b = document.body;
        if (b && b.classList && b.classList.contains('chat-panel-open')) return true;
        var chat = document.getElementById('chatOverlay');
        if (chat && chat.classList && chat.classList.contains('chat-panel-open')) return true;
        var ids = ['mobileLearnMenu', 'appsMenu', 'userProfileModal', 'questHubOverlay', 'topicsBrowser', 'lqHub', 'popOverlay'];
        var i, el;
        for (i = 0; i < ids.length; i++) {
            el = document.getElementById(ids[i]);
            if (el && shown(el)) return true;
        }
        var menus = ['homeLearnMenu', 'homeAppsMenu'];
        for (i = 0; i < menus.length; i++) {
            el = document.getElementById(menus[i]);
            if (el && el.style && el.style.display && el.style.display !== 'none') return true;
        }
        var lb = document.getElementById('leaderboard');
        if (lb && lb.classList && lb.classList.contains('open') && !lb.classList.contains('minimized')) return true;
        var quest = document.getElementById('questModal');
        if (quest && shown(quest) && ((quest.classList && quest.classList.contains('open')) || (quest.style && (quest.style.display === 'flex' || quest.style.display === 'block')) || quest.getAttribute('aria-hidden') === 'false')) return true;
        return sensitiveUiOpen();
    }

    var AUTO_RELOAD_KEY = 'bq_ads_auto_reload';
    function guardAutoAds(decision) {
        if (typeof document === 'undefined') return;
        var live = adsenseLibraryLive();
        var d = decision || null;
        if (!d) { try { d = decide({}); } catch (e) { d = null; } }
        var allowed = !!(d && d.show === true);
        if (!allowed) {
            // Viewer or page may not see ads: take out every Google ad.
            removeAutoAdsNodes(false);
            var reason = d ? d.reason : '';
            if (live && reason && reason !== 'unknown' && reason !== 'surface') {
                var already = false;
                try { already = sessionStorage.getItem(AUTO_RELOAD_KEY) === '1'; } catch (e) {}
                if (!already && root.location && typeof root.location.reload === 'function') {
                    try { sessionStorage.setItem(AUTO_RELOAD_KEY, '1'); } catch (e2) {}
                    try { root.location.reload(); } catch (e3) {}
                }
            }
            return;
        }
        // Allowed viewer: Auto ads may not add placements of its own.
        removeAutoAdsNodes(false);
        setAutoOverlayHidden(autoAdsUiOpen());
    }

    var P2 = {};

// ===== Ads phase 2 (Dec 23, 2026) =====
// Phil, Dec 23, 9:06 PM ET: "unleash the next phase of ads, I want all users
// seeing ads now and more of them throughout the app".
//  - The 20% no-ads comparison group ends: HOLDOUT_PCT is 0. Set
//    window.BQ_ADS_HOLDOUT_PCT = 20 (one line) to bring it back.
//  - More in-flow display spots: topic pages, Quests list end, Nook, profile,
//    leaderboard, and the Learn menus (desktop Browse topics, phone Learn sheet).
//    window.BQ_ADS_PHASE2 = false turns the new spots off (Home, Learn quests
//    and arcade keep working as before).
//  - Signed-out visitors, bare guests and username-only accounts can answer the
//    same two-button 18+ check inline, in the ad spot, once. Only an "I'm 18 or
//    older" answer saved on that account (server) or, for signed-out visitors,
//    in this browser, unlocks ads. OFF by default (VISITOR_ADS = false) because
//    the Privacy Policy says "We never show ads to guests" and Phil chose on
//    Nov 25 "Guests see no ads until they sign up and confirm 18+".
//  - AdSense display units stay off (ADSENSE_DISPLAY_APPROVED = false) until
//    Google approves the site. Until then every spot uses A-ADS unit 2463147.
//  - A spot that gets no ad collapses fully (no empty "Ad" box).
    var PHASE2 = true;
    var VISITOR_ADS = false;
    var ADSENSE_DISPLAY_APPROVED = false;
    // Known AdSense ad unit ids only. Never invent ids.
    var ADSENSE_SLOT_IDS = { home: '4710182334' };

    function phase2On() {
        try { if (root && root.BQ_ADS_PHASE2 === false) return false; } catch (e) {}
        return PHASE2;
    }
    function visitorAdsOn() {
        try { if (root && root.BQ_ADS_VISITOR_ADS === true) return true; } catch (e) {}
        return VISITOR_ADS;
    }
    function adsenseDisplayOn() {
        try { if (root && root.BQ_ADSENSE_DISPLAY_APPROVED === true) return true; } catch (e) {}
        return ADSENSE_DISPLAY_APPROVED;
    }

    var VISITOR_AGE_KEY = 'bq_ads_visitor_age18';
    var VISITOR_UNDER_KEY = 'bq_ads_visitor_under18';
    var visitorLaterThisPage = false;
    var anonAccount = null; // { uid, anon: true, doc|null, loaded }

    function sessionGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
    function sessionSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }

    function authCurrent() {
        try {
            var fb = adsFirebase();
            if (fb && fb.auth) return fb.auth().currentUser || null;
            if (typeof auth !== 'undefined' && auth) return auth.currentUser || null;
        } catch (e) {}
        return null;
    }

    // 'account'  signed-in, non-anonymous account (existing rules)
    // 'anon'     Firebase anonymous session (bare guest or username-only)
    // 'signedout' no Firebase user
    function viewerKind() {
        var u = authCurrent();
        if (!u) return 'signedout';
        if (u.isAnonymous === true) return 'anon';
        return 'account';
    }

    function anonDoc() {
        var u = authCurrent();
        if (!u || u.isAnonymous !== true || !anonAccount || anonAccount.uid !== String(u.uid)) return null;
        return anonAccount.doc || null;
    }

    function fetchAnonDoc(uid) {
        var db = adsFirestore(null);
        if (!db || !uid) return Promise.resolve(null);
        var req;
        try { req = db.collection('users').doc(uid).get({ source: 'server' }); } catch (e) { req = db.collection('users').doc(uid).get(); }
        return Promise.resolve(req).then(function (snap) {
            var u = authCurrent();
            if (!u || String(u.uid) !== uid) return null;
            var data = null;
            if (snap && snap.exists) {
                if (snap.metadata && snap.metadata.fromCache === true) return anonAccount;
                data = {};
                var d = snap.data() || {};
                for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) data[k] = d[k];
            }
            anonAccount = { uid: uid, doc: data, loaded: true };
            return anonAccount;
        }).catch(function () {
            anonAccount = { uid: uid, doc: null, loaded: true };
            return anonAccount;
        });
    }

    function hasUsernameField(doc) {
        return !!(doc && typeof doc.username === 'string' && doc.username.trim().length > 0);
    }

    // Visitor age state: 'adult', 'under', 'later', 'ask', or null (not a visitor case).
    function visitorAgeState(input) {
        if (!visitorAdsOn()) return null;
        input = input || {};
        if (allowExplicitUser(input) && Object.prototype.hasOwnProperty.call(input, 'visitor')) {
            return input.visitor || null;
        }
        if (typeof document === 'undefined') return null;
        var kind = viewerKind();
        if (kind === 'account') return null;
        if (kind === 'anon') {
            var doc = anonDoc();
            if (doc) {
                if (doc.ageUnder18 === true || doc.ageConfirmBlocked === true) return 'under';
                if (isKidsAccount(doc) || isClassroomAccount(doc)) return 'under';
                if (hasUsernameField(doc)) {
                    // Username-only account: the normal server age check applies.
                    return doc.over18 === true ? 'adult' : null;
                }
            } else if (!anonAccount || !anonAccount.loaded) {
                return null; // doc not loaded yet: no ads, no prompt
            }
        }
        if (storageGet(VISITOR_UNDER_KEY) === '1' || sessionGet(VISITOR_UNDER_KEY) === '1') return 'under';
        if (storageGet(VISITOR_AGE_KEY) === '1') return 'adult';
        if (visitorLaterThisPage) return 'later';
        return 'ask';
    }

    function visitorAnswer(answer) {
        if (answer === 'adult') {
            storageSet(VISITOR_AGE_KEY, '1');
            try { storageRemove(VISITOR_UNDER_KEY); } catch (e) {}
        } else if (answer === 'under') {
            storageSet(VISITOR_UNDER_KEY, '1');
            try { storageRemove(VISITOR_AGE_KEY); } catch (e2) {}
        } else {
            visitorLaterThisPage = true;
        }
        sync();
    }

    function storageRemove(k) { try { localStorage.removeItem(k); } catch (e) {} }

    // ---- extra surfaces -------------------------------------------------
    function elVisible(el) {
        if (!el) return false;
        if (el.hidden) return false;
        try {
            var cs = root.getComputedStyle ? root.getComputedStyle(el) : null;
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch (e) {}
        return true;
    }

    var APP_ROUTES = { forum: 1, marketplace: 1, 'bitcoin-beats': 1, 'irl-sync': 1, dms: 1, lightning: 1, chat: 1, 'first-purchase': 1, trails: 1, 'learning-quests': 1, 'timechain-tv': 1, tv: 1, home: 1, wallet: 1, claim: 1, withdraw: 1 };

    function topicPageShowing() {
        if (typeof document === 'undefined') return false;
        var page = '';
        try { page = String((typeof currentPage !== 'undefined' && currentPage) || ''); } catch (e) {}
        if (!page || APP_ROUTES[page]) return false;
        var home = document.getElementById('home');
        if (!home || !home.classList.contains('hidden')) return false;
        var msgs = document.getElementById('msgs');
        if (!msgs || !elVisible(msgs)) return false;
        if (!msgs.children || msgs.children.length === 0) return false;
        var fc = document.getElementById('forumContainer');
        if (fc && elVisible(fc) && fc.children.length) return false;
        return true;
    }

    var QUEST_LIST_TABS = { quiz: 1, trivia: 1, poll: 1 };

    function questHubTab() {
        var body = typeof document !== 'undefined' ? document.getElementById('questHubBody') : null;
        if (!body) return '';
        var ov = document.getElementById('questHubOverlay');
        if (ov && !elVisible(ov)) return '';
        var t = '';
        try { t = String(root._questHubTab || 'quiz'); } catch (e) { t = 'quiz'; }
        return t;
    }

    // Returns the extra phase-2 surface on screen, or ''.
    function phase2Surface() {
        if (typeof document === 'undefined' || !phase2On()) return '';
        if (document.getElementById('userProfileModal')) return 'profile';
        var lb = document.getElementById('leaderboard');
        if (lb && lb.classList && lb.classList.contains('open') && !lb.classList.contains('minimized')) return 'leaderboard';
        var tb = document.getElementById('topicsBrowser');
        if (tb && !tb.hidden) return 'topics';
        if (document.getElementById('mobileLearnMenu')) return 'learn-menu';
        var qt = questHubTab();
        if (qt === 'nook') return 'nook';
        if (QUEST_LIST_TABS[qt]) return 'quests';
        if (qt) return '';
        if (topicPageShowing()) return 'topic';
        return '';
    }

    var PHASE2_SURFACES = { topic: 1, quests: 1, nook: 1, profile: 1, leaderboard: 1, topics: 1, 'learn-menu': 1 };

    function phase2Host(surface) {
        var d = document;
        if (surface === 'topic') return { el: d.getElementById('msgs'), where: 'end' };
        if (surface === 'quests' || surface === 'nook') return { el: d.getElementById('questHubBody'), where: 'end' };
        if (surface === 'profile') {
            var pm = d.getElementById('userProfileModal');
            var card = pm && pm.firstElementChild;
            return { el: card || null, where: 'end' };
        }
        if (surface === 'leaderboard') return { el: d.getElementById('leaderboard'), where: 'end' };
        if (surface === 'topics') return { el: d.getElementById('topicsBrowserBody') || d.getElementById('topicsBrowser'), where: 'end' };
        if (surface === 'learn-menu') return { el: d.getElementById('mobileLearnMenu'), where: 'end' };
        return { el: null };
    }

    // Phone topic pages: Nacho's welcome bubble is a fixed sheet across the
    // bottom, so an ad at the end of #msgs sits under it. Put the ad near the
    // top instead, after the first content block (not right after breadcrumbs).
    function topicPhoneTop() {
        try { return !!(root.matchMedia && root.matchMedia('(max-width: 900px)').matches); } catch (e) { return false; }
    }
    function topicAnchor(host) {
        var kids = host.children, first = null, i;
        for (i = 0; i < kids.length; i++) {
            if (kids[i].id === PHASE2_SLOT_ID) continue;
            if (!first) { first = kids[i]; if (!(kids[i].classList && kids[i].classList.contains('breadcrumbs'))) return kids[i]; continue; }
            return kids[i];
        }
        return first;
    }
    function topicSlotPlaced(host, slot) {
        if (!slot || slot.parentNode !== host) return false;
        if (!topicPhoneTop()) return host.lastElementChild === slot;
        var a = topicAnchor(host);
        if (!a) return true;
        return a.nextElementSibling === slot;
    }
    function placeTopicSlot(host, slot) {
        if (topicSlotPlaced(host, slot)) return;
        if (!topicPhoneTop()) { host.appendChild(slot); return; }
        var a = topicAnchor(host);
        if (a && a.nextSibling) host.insertBefore(slot, a.nextSibling);
        else if (a) host.appendChild(slot);
        else host.appendChild(slot);
    }

    function ensureEndSlot(id, host, surface) {
        if (!host) return null;
        var slot = document.getElementById(id);
        var topicTop = surface === 'topic';
        if (slot && slot.parentNode === host && (topicTop ? topicSlotPlaced(host, slot) : host.lastElementChild === slot)) return slot;
        if (!slot) {
            slot = document.createElement('div');
            slot.id = id;
            slot.className = 'bq-ad-slot bq-ad-slot-p2';
            slot.hidden = true;
            slot.setAttribute('aria-label', 'Advertisement');
        }
        if (topicTop) placeTopicSlot(host, slot);
        else host.appendChild(slot);
        return slot;
    }

    // ---- styles ----------------------------------------------------------
    function ensurePhase2Style() {
        if (typeof document === 'undefined' || document.getElementById('bqAdsPhase2Css')) return;
        var s = document.createElement('style');
        s.id = 'bqAdsPhase2Css';
        s.textContent =
            '.bq-ad-slot-p2{margin:16px auto;max-width:728px;width:100%;box-sizing:border-box;padding:0 4px;}' +
            '#leaderboard .bq-ad-slot-p2{margin:10px auto;}' +
            '.bq-ad-slot.bq-ad-collapsed{display:none!important;}' +
            '.bq-ad-slot iframe,.bq-ad-slot ins.adsbygoogle{min-height:0;}' +
            '.bq-ad-age{border:1px solid rgba(247,147,26,0.35);border-radius:12px;padding:10px 12px;text-align:center;font-size:0.85rem;color:var(--text,#e2e8f0);background:rgba(247,147,26,0.05);}' +
            '.bq-ad-age p{margin:0 0 8px;}' +
            '.bq-ad-age button{font:inherit;font-weight:700;border-radius:10px;padding:8px 12px;margin:2px 4px;cursor:pointer;min-height:40px;border:1px solid rgba(247,147,26,0.6);background:transparent;color:var(--heading,#fff);}' +
            '.bq-ad-age button.bq-ad-age-later{border-color:transparent;color:var(--text-muted,#94a3b8);font-weight:600;}';
        (document.head || document.documentElement).appendChild(s);
    }

    // ---- collapse when no ad loads ---------------------------------------
    var NO_FILL_MS = 6000;
    function collapseSlot(slot) {
        if (!slot) return;
        slot.classList && slot.classList.add('bq-ad-collapsed');
        slot.hidden = true;
    }
    function uncollapseSlot(slot) {
        if (slot && slot.classList) slot.classList.remove('bq-ad-collapsed');
    }

    function watchAdsenseFill(slot) {
        var ins = slot.querySelector && slot.querySelector('ins.adsbygoogle');
        if (!ins) return;
        var check = function () {
            var st = ins.getAttribute && ins.getAttribute('data-ad-status');
            if (st === 'unfilled') { collapseSlot(slot); return true; }
            if (st === 'filled') { uncollapseSlot(slot); return true; }
            return false;
        };
        if (check()) return;
        if (typeof MutationObserver === 'function') {
            var mo = new MutationObserver(function () { if (check()) mo.disconnect(); });
            mo.observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
        }
        setTimeout(function () {
            if (!slot.isConnected) return;
            if (check()) return;
            // No status and no iframe after the wait: nothing loaded.
            if (!(ins.querySelector && ins.querySelector('iframe'))) collapseSlot(slot);
        }, NO_FILL_MS);
    }

    function watchAadsFill(slot) {
        var f = slot.querySelector && slot.querySelector('iframe[data-aa]');
        if (!f) return;
        var settled = false;
        var measure = function () {
            if (!slot.isConnected || slot.hidden && !slot.classList.contains('bq-ad-collapsed')) return;
            var h = 0;
            try { h = f.getBoundingClientRect().height; } catch (e) {}
            if (h >= 20) { settled = true; uncollapseSlot(slot); slot.hidden = false; }
        };
        f.addEventListener('load', function () { setTimeout(measure, 300); setTimeout(measure, 1500); });
        f.addEventListener('error', function () { collapseSlot(slot); });
        if (typeof ResizeObserver === 'function') {
            try { new ResizeObserver(measure).observe(f); } catch (e) {}
        }
        setTimeout(function () {
            if (!slot.isConnected) return;
            var h = 0;
            try { h = f.getBoundingClientRect().height; } catch (e) {}
            if (h < 20) collapseSlot(slot);
        }, NO_FILL_MS);
    }

    function watchFill(slot, kind) {
        if (!slot) return;
        uncollapseSlot(slot);
        try {
            if (kind === 'adsense') watchAdsenseFill(slot);
            else if (kind === 'aads') watchAadsFill(slot);
        } catch (e) {}
    }

    // ---- inline 18+ check ------------------------------------------------
    function renderAgeAsk(slot) {
        if (!slot) return;
        ensurePhase2Style();
        uncollapseSlot(slot);
        if (slot.getAttribute('data-bq-age-ask') === '1' && slot.querySelector('.bq-ad-age')) { slot.hidden = false; return; }
        slot.innerHTML = '<div class="bq-ad-age" role="group" aria-label="Quick age check">' +
            '<p>Quick age check: ads only show to people 18 or older.</p>' +
            '<button type="button" data-bq-age="adult">I\'m 18 or older</button>' +
            '<button type="button" data-bq-age="under">I\'m under 18</button>' +
            '<button type="button" class="bq-ad-age-later" data-bq-age="later">Not now</button>' +
            '</div>';
        slot.setAttribute('data-bq-age-ask', '1');
        slot.hidden = false;
        var btns = slot.querySelectorAll('button[data-bq-age]');
        for (var i = 0; i < btns.length; i++) {
            btns[i].addEventListener('click', function (ev) {
                visitorAnswer(ev.currentTarget.getAttribute('data-bq-age'));
            });
        }
    }

    function clearAskMark(slot) {
        if (slot && slot.getAttribute && slot.getAttribute('data-bq-age-ask') === '1') slot.removeAttribute('data-bq-age-ask');
    }

    // expose to outer scope through root-less closure: attach to api holder
    P2.phase2On = phase2On;
    P2.visitorAdsOn = visitorAdsOn;
    P2.adsenseDisplayOn = adsenseDisplayOn;
    P2.visitorAgeState = visitorAgeState;
    P2.visitorAnswer = visitorAnswer;
    P2.phase2Surface = phase2Surface;
    P2.phase2Host = phase2Host;
    P2.ensureEndSlot = ensureEndSlot;
    P2.topicSlotPlaced = topicSlotPlaced;
    P2.ensurePhase2Style = ensurePhase2Style;
    P2.watchFill = watchFill;
    P2.renderAgeAsk = renderAgeAsk;
    P2.clearAskMark = clearAskMark;
    P2.fetchAnonDoc = fetchAnonDoc;
    P2.viewerKind = viewerKind;
    P2.anonDoc = anonDoc;
    P2.PHASE2_SURFACES = PHASE2_SURFACES;
    P2.ADSENSE_SLOT_IDS = ADSENSE_SLOT_IDS;
    P2.collapseSlot = collapseSlot;
    P2.resetAnon = function () { anonAccount = null; };
    P2.setAnon = function (uid) { anonAccount = { uid: uid, doc: null, loaded: false }; };

    var api = {
        HOLDOUT_PCT: HOLDOUT_PCT,
        AADS_UNIT: AADS_UNIT,
        AADS_SRC: AADS_SRC,
        ADSENSE_CLIENT: ADSENSE_CLIENT,
        holdoutPct: holdoutPct,
        etDateKey: etDateKey,
        previousEtDateKey: previousEtDateKey,
        fnv1a: fnv1a,
        bucket: bucket,
        inHoldout: inHoldout,
        deviceId: deviceId,
        assignmentId: assignmentId,
        isPremiumAccount: isPremiumAccount,
        isAdminAccount: isAdminAccount,
        isKidsAccount: isKidsAccount,
        hasKnownAdultAge: hasKnownAdultAge,
        fetchFreshUserDoc: fetchFreshUserDoc,
        getFreshUserDoc: getFreshUserDoc,
        isGuestUser: isGuestUser,
        isClassroomAccount: isClassroomAccount,
        isFamilyOrClassroomPlan: isFamilyOrClassroomPlan,
        isKidsSurface: isKidsSurface,
        isSensitiveSurface: isSensitiveSurface,
        isUserUnknown: isUserUnknown,
        adsenseAllowed: adsenseAllowed,
        isTimechainTvSurface: isTimechainTvSurface,
        currentSurface: currentSurface,
        isAllowedSurface: isAllowedSurface,
        decide: decide,
        shouldShowAds: shouldShowAds,
        aadsIframeHtml: aadsIframeHtml,
        recordDailyAggregate: recordDailyAggregate,
        incrementAggregate: incrementAggregate,
        sync: sync,
        hideAllSlots: hideAllSlots,
        hookNavigation: hookNavigation,
        boot: boot,
        OPT_OUT_KEY: OPT_OUT_KEY,
        TRACE_PATH: TRACE_PATH,
        CALLABLE_NAME: CALLABLE_NAME,
        ACCOUNT_OPTOUT_FIELD: ACCOUNT_OPTOUT_FIELD,
        RESTRICTED_COUNTRIES: RESTRICTED_COUNTRIES,
        eeaAdsEnabled: eeaAdsEnabled,
        isRestrictedCountry: isRestrictedCountry,
        hasGpc: hasGpc,
        isPrivacyShareOptedOut: isPrivacyShareOptedOut,
        setShareOptOut: setShareOptOut,
        applyPrivacyChoiceNow: applyPrivacyChoiceNow,
        watchPrivacySignals: watchPrivacySignals,
        parseTraceCountry: parseTraceCountry,
        readCountry: readCountry,
        isGeoBlocked: isGeoBlocked,
        fillsBlocked: fillsBlocked,
        ensureGeo: ensureGeo,
        adsenseScriptSrc: adsenseScriptSrc,
        applyNonPersonalizedAds: applyNonPersonalizedAds,
        shouldSkipAads: shouldSkipAads,
        openPrivacyChoices: openPrivacyChoices,
        privacyChoicesOpenRequested: privacyChoicesOpenRequested,
        updatePrivacyChoicesUi: updatePrivacyChoicesUi,
        ensurePrivacyChoicesFooter: ensurePrivacyChoicesFooter
    };

    // Console must not get fill/rememberCountry hooks (same class as
    // allowExplicitUser). Node tests with no document get them on the
    // public api. Browser-like tests opt in with BQ_ADS_TEST_EXPORTS,
    // which adds the hooks to module.exports only, never window.bqAds.
    if (typeof document === 'undefined') {
        api.rememberCountry = rememberCountry;
        api.fillAads = fillAads;
        api.fillAdsense = fillAdsense;
        api.fillSlot = fillSlot;
    }

    var syncBeforeAutoGuard = sync;
    sync = function (input) {
        var result;
        try { result = syncBeforeAutoGuard(input); } finally {
            try { guardAutoAds(result && typeof result.show === 'boolean' ? result : null); } catch (e) {}
        }
        return result;
    };
    try {
        if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
            var autoMo = new MutationObserver(function (list) {
                var hit = false;
                for (var i = 0; i < list.length && !hit; i++) {
                    var added = list[i].addedNodes || [];
                    for (var j = 0; j < added.length; j++) {
                        var n = added[j];
                        if (!n || n.nodeType !== 1) continue;
                        var id = n.id || '';
                        if (id === 'google_vignette' || (n.classList && n.classList.contains('google-auto-placed')) || (n.matches && n.matches('ins.adsbygoogle, iframe[src*="googlesyndication"], [id^="aswift_"]'))) { hit = true; break; }
                    }
                }
                if (hit) { try { guardAutoAds(null); } catch (e) {} }
            });
            autoMo.observe(document.body, { childList: true, subtree: true });
        }
    } catch (e) {}

    root.bqAds = api;
    if (typeof module !== 'undefined' && module.exports) {
        if (isNodeProcess() && root && root.BQ_ADS_TEST_EXPORTS && typeof document !== 'undefined') {
            module.exports = Object.assign({}, api, {
                rememberCountry: rememberCountry,
                fillAads: fillAads,
                fillAdsense: fillAdsense,
                fillSlot: fillSlot
            });
        } else {
            module.exports = api;
        }
    }
    if (!root.BQ_ADS_NO_BOOT) {
        if (typeof document !== 'undefined' && document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', boot);
        } else {
            try { boot(); } catch (e) {}
        }
    }
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
