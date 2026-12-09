// © 2024-2026 603BTC LLC. All rights reserved.
// Browser side of the seed phrase guard (seed-guard.js holds the detector).
// - bqSeedCheckOutgoing(texts): true when a send must be stopped (seed phrase
//   or locked account); it shows the warning itself.
// - bqSeedMask(text): what to render for a message body.
// - Reads account_locks/{uid} once per sign-in so a locked account sees why.
(function () {
    'use strict';
    if (typeof window === 'undefined') return;
    var G = window.bqSeedGuard || null;
    window._bqAccountLocked = window._bqAccountLocked === true;

    function closeNotice() {
        var old = document.getElementById('bqSeedNotice');
        if (old && old.parentNode) old.parentNode.removeChild(old);
    }

    function notice(title, body) {
        closeNotice();
        var root = document.createElement('div');
        root.id = 'bqSeedNotice';
        root.setAttribute('role', 'alertdialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'bqSeedNoticeTitle');
        root.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:16px;';
        var card = document.createElement('div');
        card.style.cssText = 'max-width:380px;width:100%;background:var(--bg-card,#1a1a1a);color:var(--text,#fff);border:2px solid #ef4444;border-radius:14px;padding:18px 18px 14px;box-shadow:0 10px 40px rgba(0,0,0,0.5);font-family:inherit;';
        var h = document.createElement('div');
        h.id = 'bqSeedNoticeTitle';
        h.style.cssText = 'font-weight:800;font-size:1.05rem;margin-bottom:8px;color:#ef4444;';
        h.textContent = '\uD83D\uDD12 ' + title;
        var p = document.createElement('div');
        p.style.cssText = 'font-size:0.9rem;line-height:1.5;';
        p.textContent = body;
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'OK';
        b.style.cssText = 'margin-top:14px;width:100%;padding:10px;border:none;border-radius:10px;background:#ef4444;color:#fff;font-weight:700;font-size:0.95rem;cursor:pointer;';
        b.addEventListener('click', closeNotice);
        root.addEventListener('click', function (ev) { if (ev.target === root) closeNotice(); });
        card.appendChild(h); card.appendChild(p); card.appendChild(b);
        root.appendChild(card);
        (document.body || document.documentElement).appendChild(root);
        try { b.focus(); } catch (e) { /* focus is optional */ }
    }

    // The sender's own recent messages, in memory only, as shape codes (which
    // positions were list words, never the words). Catches a phrase split over
    // messages.
    var recentSent = [];
    function windowHitFor(list, nowMs) {
        if (!G || typeof G.windowHit !== 'function') return false;
        var stream = [];
        for (var i = 0; i < list.length; i++) {
            if (typeof list[i] !== 'string') continue;
            if (stream.length) stream.push({ c: 0 }); // text and caption never join into one run
            stream = stream.concat(G.seedTokens(G.tokenStream(list[i])));
        }
        var recent = recentSent.filter(function (e) { return nowMs - e.at <= G.WINDOW_MS; });
        recent = recent.concat([{ at: nowMs, stream: stream }]);
        return G.windowHit(recent.slice(-G.WINDOW_MSGS)).hit;
    }
    function rememberSent(list, nowMs) {
        var stream = [];
        for (var i = 0; i < list.length; i++) {
            if (typeof list[i] !== 'string') continue;
            if (stream.length) stream.push({ c: 0 }); // text and caption never join into one run
            stream = stream.concat(G.seedTokens(G.tokenStream(list[i])));
        }
        recentSent.push({ at: nowMs, stream: stream });
        recentSent = recentSent.slice(-G.WINDOW_MSGS);
    }

    window.bqSeedCheckOutgoing = function (texts) {
        G = G || window.bqSeedGuard || null;
        if (window._bqAccountLocked === true) {
            notice('Account locked', G ? G.LOCKED_TEXT : 'Your account is locked for your safety. Contact support at info.603btc@gmail.com.');
            return true;
        }
        if (!G) return false;
        var list = Array.isArray(texts) ? texts : [texts];
        for (var i = 0; i < list.length; i++) {
            if (typeof list[i] === 'string' && G.hasSeedPhrase(list[i])) {
                notice('Message not sent', G.WARNING);
                return true;
            }
        }
        var nowMs = Date.now();
        if (windowHitFor(list, nowMs)) {
            notice('Message not sent', G.WARNING);
            return true;
        }
        rememberSent(list, nowMs);
        return false;
    };

    window.bqSeedMask = function (text) {
        G = G || window.bqSeedGuard || null;
        if (!G || typeof text !== 'string' || text === G.BLOCKED_TEXT) return text;
        return G.hasSeedPhrase(text) ? G.BLOCKED_TEXT : text;
    };

    // A callable refused with code account_locked also flips the flag.
    window.bqNoteAccountLockedError = function (err) {
        var d = err && err.details;
        if (d && d.code === 'account_locked') {
            window._bqAccountLocked = true;
            return true;
        }
        return false;
    };

    var checkedUid = '';
    function checkLock(user) {
        if (!user || user.isAnonymous) { window._bqAccountLocked = false; checkedUid = ''; return; }
        if (user.uid === checkedUid) return;
        checkedUid = user.uid;
        try {
            firebase.firestore().collection('account_locks').doc(user.uid).get().then(function (snap) {
                var locked = !!(snap && snap.exists && (snap.data() || {}).locked === true);
                window._bqAccountLocked = locked;
                if (locked) notice('Account locked', G ? G.LOCKED_TEXT : 'Your account is locked for your safety. Contact support at info.603btc@gmail.com.');
            }).catch(function () { /* no read access yet: stay quiet */ });
        } catch (e) { /* firestore not ready */ }
    }

    var tries = 0;
    function arm() {
        try {
            if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length && firebase.auth) {
                firebase.auth().onAuthStateChanged(checkLock);
                return;
            }
        } catch (e) { /* retry below */ }
        if (++tries < 40) setTimeout(arm, 1500);
    }
    arm();
})();
