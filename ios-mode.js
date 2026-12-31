// iOS app mode. The Capacitor wrapper opens /?client=ios-app and appends
// BitcoinQuestIOS to the user agent. Premium checkout, the Donate modal,
// and Kids / Classroom are not offered in that mode (App Store 3.1.1).
// Existing web-paid Premium perks still apply for a signed-in account.
// On the plain website and in the Android TWA this file only defines
// window.bqIsIosApp() (returns false) and changes nothing else.
(function (w, d) {
    'use strict';
    var KEY = 'bq_ios';
    var UA_RE = /BitcoinQuestIOS/i;
    var PAID_PATH_RE = /^\/(premium|checkout)(\.html)?(\/|$)/i;
    var KIDS_PATH_RE = /^\/(kids|classroom)(\.html)?(\/|$)/i;
    var PAID_HASH_RE = /^#\/?(premium|checkout|upgrade|billing)(\/|\?|$)/i;
    var KIDS_HASH_RE = /^#\/?(kids|classroom)(\/|\?|$)/i;
    var PAID_QUERY = ['premium', 'plan', 'session_id', 'checkout'];
    var PAID_CALLABLE_RE = /premium\w*checkout|checkout\w*premium|^createPremiumPortal$/i;
    var PAID_URL_RE = /premium\w*checkout|(checkout|billing)\.stripe\.com/i;
    var HIDE_CSS = [
        '[data-ios-hide]', '[data-twa-hide]', '[data-premium-entry]', '[data-kids-entry]', '[data-classroom-entry]',
        '#settingsPremiumBilling', '.premium-cta', '.kids-entry', '.classroom-entry',
        '#citadelTopBanner', '.citadel-top-banner', '#todayCitadelBtn',
        '.donate-circle', '#donateModal',
        'a[href^="/premium"]', 'a[href*="premium.html"]', 'a[href*="?premium="]', 'a[href*="&premium="]',
        'a[href^="/checkout"]', 'a[href*="checkout.stripe.com"]', 'a[href*="billing.stripe.com"]',
        'a[href^="/kids"]', 'a[href^="/classroom"]', 'a[href^="#premium"]', 'a[href^="#kids"]', 'a[href^="#classroom"]',
        'button[onclick*="showDonateModal"]', '[onclick*="showDonateModal"]'
    ];
    var COPY = {
        paid: 'Premium is not available in the iOS app.',
        kids: 'Kids and Classroom are not available in the iOS app.',
        donate: 'Donations are not available in the iOS app.'
    };

    function store() { try { return w.sessionStorage; } catch (e) { return null; } }
    function ua() {
        try { return String((w.navigator && w.navigator.userAgent) || ''); } catch (e) { return ''; }
    }
    function isNativeShell() {
        try {
            if (w.Capacitor && typeof w.Capacitor.isNativePlatform === 'function' && w.Capacitor.isNativePlatform()) {
                var platform = typeof w.Capacitor.getPlatform === 'function' ? w.Capacitor.getPlatform() : '';
                if (platform === 'ios') return true;
            }
        } catch (e) {}
        return UA_RE.test(ua());
    }
    function queryWantsIos() {
        try {
            var params = new URLSearchParams(w.location.search || '');
            return params.get('client') === 'ios-app';
        } catch (e) { return false; }
    }
    // ?client=ios-app is honored only inside the native iOS shell (UA or
    // Capacitor). A crafted link in Safari must not hide Premium on the website.
    function detect() {
        if (!isNativeShell()) return false;
        if (queryWantsIos()) return true;
        try {
            var s = store();
            if (s && s.getItem(KEY) === '1') return true;
        } catch (e) {}
        return isNativeShell();
    }

    var on = detect();
    w.bqIsIosApp = function () { return on; };
    if (!on) return;

    try { var s0 = store(); if (s0) { s0.setItem(KEY, '1'); s0.removeItem('bq_premium_pending'); } } catch (e) {}
    d.documentElement.classList.add('bq-ios');

    var noticeShown = {};
    function notice(kind) {
        var text = COPY[kind] || COPY.paid;
        if (noticeShown[kind]) return;
        noticeShown[kind] = true;
        setTimeout(function () { noticeShown[kind] = false; }, 3000);
        function show() {
            if (typeof w.showToast === 'function') { try { w.showToast(text); return; } catch (e) {} }
            if (!d.body) return;
            var el = d.createElement('div');
            el.setAttribute('role', 'status');
            el.className = 'bq-ios-notice';
            el.textContent = text;
            el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100000;background:#111827;color:#fff;border:1px solid #f7931a;border-radius:10px;padding:10px 14px;font:600 14px/1.3 system-ui,sans-serif;max-width:90vw;text-align:center;';
            d.body.appendChild(el);
            setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 4000);
        }
        if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', show); else show();
    }
    w.bqIosNotice = notice;

    var style = d.createElement('style');
    style.id = 'bqIosHide';
    style.textContent = HIDE_CSS.map(function (sel) { return 'html.bq-ios ' + sel; }).join(',\n') + '{display:none!important}' +
        '\nhtml.bq-ios #appleSignInBtn{display:flex!important}' +
        '\nhtml.bq-ios .bq-ios-sats-note{display:block!important}';
    (d.head || d.documentElement).appendChild(style);
    function markBody() {
        if (!d.body) return;
        d.body.classList.add('bq-ios');
        var apple = d.getElementById('appleSignInBtn');
        if (apple) apple.hidden = false;
        var cta = d.getElementById('homeGuestCta');
        if (cta) cta.textContent = 'Sign up free. Optional promotional sats for players 18+.';
    }
    if (d.body) markBody(); else d.addEventListener('DOMContentLoaded', markBody);

    function hideGetPremium() {
        if (!d.body) return;
        var nodes = d.body.querySelectorAll('button, a, [role="button"]');
        for (var i = 0; i < nodes.length; i++) {
            var t = String(nodes[i].textContent || '').replace(/\s+/g, ' ').trim();
            if (/^get premium$/i.test(t) || /^upgrade to premium$/i.test(t)) {
                nodes[i].setAttribute('data-ios-hide', '1');
                nodes[i].style.setProperty('display', 'none', 'important');
            }
        }
    }
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', hideGetPremium);
    else hideGetPremium();
    try {
        var obs = new MutationObserver(hideGetPremium);
        obs.observe(d.documentElement, { childList: true, subtree: true });
    } catch (e) {}

    function cleanUrl(path, search, hash) {
        try { w.history.replaceState(w.history.state, '', path + search + hash); } catch (e) {}
    }
    function guardRoute() {
        var loc = w.location;
        var path = loc.pathname || '/';
        var hash = loc.hash || '';
        var kind = '';
        if (PAID_PATH_RE.test(path)) kind = 'paid';
        else if (KIDS_PATH_RE.test(path)) kind = 'kids';
        if (kind) { notice(kind); try { loc.replace('/'); } catch (e) {} return kind; }
        if (PAID_HASH_RE.test(hash)) kind = 'paid';
        else if (KIDS_HASH_RE.test(hash)) kind = 'kids';
        var search = loc.search || '';
        var params;
        try { params = new URLSearchParams(search); } catch (e) { params = null; }
        var strip = false;
        if (params) {
            PAID_QUERY.forEach(function (k) { if (params.has(k)) { params.delete(k); strip = true; } });
        }
        if (strip && !kind) kind = 'paid';
        if (!kind) return '';
        var q = params ? params.toString() : '';
        cleanUrl(path, q ? '?' + q : '', (PAID_HASH_RE.test(hash) || KIDS_HASH_RE.test(hash)) ? '' : hash);
        notice(kind);
        return kind;
    }
    guardRoute();
    w.addEventListener('hashchange', guardRoute);
    w.addEventListener('popstate', guardRoute);

    d.addEventListener('click', function (e) {
        var t = e.target;
        while (t && t !== d && !(t.getAttribute && (t.tagName === 'A' || t.getAttribute('onclick')))) t = t.parentNode;
        if (!t || t === d) return;
        var href = (t.getAttribute && t.getAttribute('href')) || '';
        var onclick = (t.getAttribute && t.getAttribute('onclick')) || '';
        var path = href;
        var hash = href.charAt(0) === '#' ? href : '';
        try {
            var u = new URL(href, w.location.href);
            if (u.host === w.location.host) { path = u.pathname; hash = u.hash; }
        } catch (err) {}
        var kind = '';
        if (/showDonateModal/.test(onclick)) kind = 'donate';
        else if (/^(https?:)?\/\/(checkout|billing)\.stripe\.com/i.test(href) || /[?&]premium=/i.test(href) || PAID_PATH_RE.test(path) || PAID_HASH_RE.test(hash)) kind = 'paid';
        else if (KIDS_PATH_RE.test(path) || KIDS_HASH_RE.test(hash)) kind = 'kids';
        if (!kind) return;
        e.preventDefault();
        e.stopPropagation();
        notice(kind);
    }, true);

    function blockedOpener(kind) {
        return function () { notice(kind || 'paid'); return false; };
    }
    ['bqOpenPremium', 'bqPremiumBilling'].forEach(function (name) {
        try {
            Object.defineProperty(w, name, {
                configurable: true,
                get: function () { return blockedOpener('paid'); },
                set: function () {}
            });
        } catch (e) {}
    });
    try {
        Object.defineProperty(w, 'showDonateModal', {
            configurable: true,
            get: function () { return blockedOpener('donate'); },
            set: function () {}
        });
    } catch (e) {}

    function blockedError(kind) {
        var err = new Error(COPY[kind] || COPY.paid);
        err.code = 'ios-blocked';
        return err;
    }
    function guardCallables() {
        if (typeof w.firebase === 'undefined' || !w.firebase.functions) return false;
        var probe;
        try { probe = w.firebase.functions(); } catch (e) { return false; }
        var proto = probe && Object.getPrototypeOf(probe);
        if (!proto || typeof proto.httpsCallable !== 'function') return false;
        if (proto.httpsCallable._bqIosGuard) return true;
        var orig = proto.httpsCallable;
        var guarded = function (name) {
            if (PAID_CALLABLE_RE.test(String(name || ''))) {
                return function () { notice('paid'); return Promise.reject(blockedError('paid')); };
            }
            return orig.apply(this, arguments);
        };
        guarded._bqIosGuard = true;
        if (orig._mfaPatched) guarded._mfaPatched = true;
        if (orig._bqTwaGuard) guarded._bqTwaGuard = true;
        proto.httpsCallable = guarded;
        return true;
    }
    w.bqIosGuardCallables = guardCallables;
    if (!guardCallables()) {
        d.addEventListener('DOMContentLoaded', guardCallables);
        w.addEventListener('load', guardCallables);
    }
    if (typeof w.fetch === 'function') {
        var origFetch = w.fetch;
        w.fetch = function (input) {
            var url = '';
            try { url = typeof input === 'string' ? input : (input && input.url) || String(input || ''); } catch (e) {}
            if (PAID_URL_RE.test(url)) { notice('paid'); return Promise.reject(blockedError('paid')); }
            return origFetch.apply(w, arguments);
        };
    }

    function plugins() {
        try { return (w.Capacitor && w.Capacitor.Plugins) || {}; } catch (e) { return {}; }
    }

    w.bqNativeShare = function (payload) {
        var Share = plugins().Share;
        if (!Share || typeof Share.share !== 'function') return Promise.resolve(false);
        return Share.share({
            title: payload && payload.title,
            text: payload && payload.text,
            url: payload && payload.url,
            dialogTitle: (payload && payload.dialogTitle) || 'Share'
        }).then(function () { return true; }).catch(function () { return false; });
    };

    w.bqHaptic = function (kind) {
        var Haptics = plugins().Haptics;
        if (!Haptics) return Promise.resolve(false);
        try {
            if (kind === 'success' && Haptics.notification) {
                return Haptics.notification({ type: 'SUCCESS' }).then(function () { return true; }).catch(function () { return false; });
            }
            if (Haptics.impact) {
                return Haptics.impact({ style: 'LIGHT' }).then(function () { return true; }).catch(function () { return false; });
            }
        } catch (e) {}
        return Promise.resolve(false);
    };

    if (typeof w.navigator !== 'undefined' && w.navigator.share) {
        var origShare = w.navigator.share.bind(w.navigator);
        w.navigator.share = function (data) {
            return w.bqNativeShare(data || {}).then(function (ok) {
                if (ok) return;
                return origShare(data);
            });
        };
    }

    // Native push: permission is requested only from the existing in-context
    // enable flow (notifications.js), never at launch.
    w.bqNativePush = {
        available: function () { return !!(plugins().PushNotifications || plugins().FirebaseMessaging); },
        permissionState: function () {
            var Push = plugins().PushNotifications;
            if (!Push || typeof Push.checkPermissions !== 'function') return Promise.resolve('unsupported');
            return Push.checkPermissions().then(function (res) {
                var receive = res && (res.receive || res.permission);
                if (receive === 'granted') return 'granted';
                if (receive === 'denied') return 'denied';
                return 'default';
            }).catch(function () { return 'default'; });
        },
        requestAndRegister: function () {
            var Push = plugins().PushNotifications;
            var Messaging = plugins().FirebaseMessaging;
            var ask = Promise.resolve({ receive: 'granted' });
            if (Push && typeof Push.requestPermissions === 'function') ask = Push.requestPermissions();
            return ask.then(function (res) {
                var receive = res && (res.receive || res.permission);
                if (receive && receive !== 'granted') return { ok: false, reason: 'denied' };
                if (Push && typeof Push.register === 'function') {
                    return Push.register().then(function () { return waitForToken(Push, Messaging); });
                }
                return waitForToken(Push, Messaging);
            });
        }
    };

    function waitForToken(Push, Messaging) {
        if (Messaging && typeof Messaging.getToken === 'function') {
            return Messaging.getToken().then(function (res) {
                var token = res && (res.token || res);
                return { ok: !!token, token: token || '', via: 'fcm' };
            }).catch(function () { return listenPushToken(Push); });
        }
        return listenPushToken(Push);
    }
    function listenPushToken(Push) {
        return new Promise(function (resolve) {
            if (!Push || typeof Push.addListener !== 'function') {
                resolve({ ok: false, reason: 'no-plugin' });
                return;
            }
            var done = false;
            var timer = setTimeout(function () {
                if (done) return;
                done = true;
                resolve({ ok: false, reason: 'timeout' });
            }, 12000);
            Push.addListener('registration', function (ev) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve({ ok: true, token: (ev && (ev.value || ev.token)) || '', via: 'apns' });
            });
            Push.addListener('registrationError', function () {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve({ ok: false, reason: 'registration' });
            });
        });
    }

    w.bqNativeAppleSignIn = function () {
        var Apple = plugins().SignInWithApple;
        if (!Apple || typeof Apple.authorize !== 'function') {
            return Promise.reject(new Error('Sign in with Apple is not available in this build yet.'));
        }
        var nonce = '';
        try {
            var bytes = new Uint8Array(16);
            w.crypto.getRandomValues(bytes);
            nonce = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        } catch (e) { nonce = String(Date.now()); }
        return sha256(nonce).then(function (hashed) {
            return Apple.authorize({
                clientId: 'quest.bitcoineducation.app',
                redirectURI: 'https://bitcoineducation.quest/',
                scopes: 'email name',
                nonce: hashed
            }).then(function (result) {
                var resp = (result && result.response) || result || {};
                return {
                    identityToken: resp.identityToken || resp.idToken || '',
                    nonce: nonce,
                    givenName: resp.givenName || '',
                    familyName: resp.familyName || '',
                    email: resp.email || ''
                };
            });
        });
    };

    function sha256(text) {
        if (!w.crypto || !w.crypto.subtle) return Promise.resolve(text);
        var enc = new TextEncoder().encode(text);
        return w.crypto.subtle.digest('SHA-256', enc).then(function (buf) {
            return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        });
    }
})(window, document);
