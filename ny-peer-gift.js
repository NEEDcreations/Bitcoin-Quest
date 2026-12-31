/* New Year's peer gift pop-up, Dec 31, 2026 - Jan 2, 2027 ET (ends Jan 3, 2027 00:00 ET).
 * Phil, Dec 31 4:11 PM ET: signed-in players see a gift pop-up on login and can send it
 * to one peer. With no peers, it offers "Add a peer" with suggested active players.
 * The server (nyPeerGiftStatus / sendNyPeerGift) decides eligibility and enforces the end time.
 * Shown at most once per player per ET day, dismissible, and only after the first-sign-in
 * queue (gifts, terms, age check, quiz, pace, quest) is finished and no other sheet is open.
 */
(function (root) {
    'use strict';

    var ENDS_AT_MS = Date.UTC(2027, 0, 3, 5, 0, 0);
    var STORE_PREFIX = 'btc_ny_gift_seen_';
    var OVERLAY_ID = 'nyGiftOverlay';
    var doc = root.document;
    var started = false;
    var loadedAt = Date.now();
    var shownThisLoad = false;

    function now() {
        return typeof root.__nyGiftNow === 'function' ? root.__nyGiftNow() : Date.now();
    }

    function etDayKey(ms) {
        try {
            var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
            var o = {};
            parts.forEach(function (p) { o[p.type] = p.value; });
            return o.year + '-' + o.month + '-' + o.day;
        } catch (e) {
            return new Date(ms - 5 * 3600 * 1000).toISOString().slice(0, 10);
        }
    }

    function signedInUser() {
        try {
            var a = root.firebase && root.firebase.auth && root.firebase.auth();
            var u = a && a.currentUser;
            if (!u || u.isAnonymous) return null;
            return u;
        } catch (e) { return null; }
    }

    function seenToday(uid) {
        try { return root.localStorage.getItem(STORE_PREFIX + uid) === etDayKey(now()); } catch (e) { return false; }
    }
    function markSeen(uid) {
        try { root.localStorage.setItem(STORE_PREFIX + uid, etDayKey(now())); } catch (e) {}
    }

    function visible(el) {
        if (!el) return false;
        if (el.hidden) return false;
        try {
            var cs = root.getComputedStyle(el);
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch (e) {}
        return true;
    }

    var BLOCKING_IDS = ['tosModal', 'usernameModal', 'btcIntroOverlay', 'mfaSignInOverlay', 'totpSignInOverlay',
        'usernameRepick', 'postSpinGiftOverlay', 'ageConfirmModal', 'ageConfirmOverlay', 'giftingOverlay'];

    function blocked() {
        var q = root.btcOnboardingQueue;
        if (q && typeof q.stateOf === 'function') {
            var order = q.order || ['gift', 'terms', 'age', 'quiz', 'pace', 'quest'];
            for (var i = 0; i < order.length; i++) {
                var s = q.stateOf(order[i]);
                if (s === 'showing' || s === 'ready') return true;
                // A step still 'pending' only holds the pop-up for a short grace period,
                // because later steps can stay pending for returning players.
                if (s === 'pending' && Date.now() - loadedAt < 15000) return true;
            }
        }
        for (var j = 0; j < BLOCKING_IDS.length; j++) {
            var el = doc.getElementById(BLOCKING_IDS[j]);
            if (!el) continue;
            if (el.classList && (el.id === 'tosModal' || el.id === 'usernameModal') && !el.classList.contains('open')) continue;
            if (visible(el)) return true;
        }
        if (doc.querySelector('[id^="ageConfirm"], [id*="age-gate"], [id*="ageGate"]')) {
            var ages = doc.querySelectorAll('[id^="ageConfirm"], [id*="age-gate"], [id*="ageGate"]');
            for (var k = 0; k < ages.length; k++) if (visible(ages[k]) && ages[k].offsetParent !== null) return true;
        }
        if (doc.body && doc.body.classList.contains('btc-sheet-open')) return true;
        if (doc.querySelector('.gifting-overlay')) return true;
        return false;
    }

    function call(name, data) {
        return root.firebase.functions().httpsCallable(name)(data || {}).then(function (r) { return (r && r.data) || {}; });
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function injectCss() {
        if (doc.getElementById('nyGiftCSS')) return;
        var s = doc.createElement('style');
        s.id = 'nyGiftCSS';
        s.textContent = ''
            + '#' + OVERLAY_ID + '{position:fixed;inset:0;z-index:2000000;background:rgba(2,6,23,0.72);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;}'
            + '#' + OVERLAY_ID + ' .nyg-card{position:relative;width:100%;max-width:420px;max-height:88vh;overflow:auto;border-radius:20px;padding:26px 20px 18px;box-sizing:border-box;'
            + 'background:radial-gradient(circle at 20% 0%,rgba(250,204,21,0.18),transparent 55%),linear-gradient(160deg,#1e1b4b,#0f172a 60%,#111827);color:#f8fafc;'
            + 'border:1px solid rgba(250,204,21,0.55);box-shadow:0 20px 60px rgba(0,0,0,0.55);font-family:inherit;text-align:center;}'
            + '#' + OVERLAY_ID + ' .nyg-close{position:absolute;top:8px;right:10px;background:transparent;border:none;color:#fde68a;font-size:26px;line-height:1;cursor:pointer;padding:6px;}'
            + '#' + OVERLAY_ID + ' .nyg-gift{font-size:64px;line-height:1;display:inline-block;animation:nygBob 1.6s ease-in-out infinite;}'
            + '@keyframes nygBob{0%,100%{transform:translateY(0) rotate(-4deg);}50%{transform:translateY(-8px) rotate(4deg);}}'
            + '@media (prefers-reduced-motion:reduce){#' + OVERLAY_ID + ' .nyg-gift{animation:none;}}'
            + '#' + OVERLAY_ID + ' h2{margin:10px 0 6px;font-size:1.35rem;color:#fde68a;}'
            + '#' + OVERLAY_ID + ' p{margin:0 0 12px;font-size:0.98rem;color:#e2e8f0;}'
            + '#' + OVERLAY_ID + ' .nyg-list{list-style:none;margin:0 0 12px;padding:0;text-align:left;}'
            + '#' + OVERLAY_ID + ' .nyg-row{display:flex;align-items:center;gap:10px;padding:8px 6px;border-bottom:1px solid rgba(148,163,184,0.18);}'
            + '#' + OVERLAY_ID + ' .nyg-ava{width:36px;height:36px;border-radius:50%;object-fit:cover;background:#334155;display:flex;align-items:center;justify-content:center;font-weight:700;flex:none;}'
            + '#' + OVERLAY_ID + ' .nyg-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;}'
            + '#' + OVERLAY_ID + ' .nyg-btn{background:linear-gradient(135deg,#f59e0b,#f97316);color:#111827;border:none;border-radius:999px;padding:8px 14px;font-weight:800;cursor:pointer;font-family:inherit;}'
            + '#' + OVERLAY_ID + ' .nyg-btn[disabled]{opacity:0.6;cursor:default;}'
            + '#' + OVERLAY_ID + ' .nyg-later{background:transparent;border:none;color:#cbd5e1;text-decoration:underline;cursor:pointer;font-family:inherit;font-size:0.92rem;padding:6px;}'
            + '#' + OVERLAY_ID + ' .nyg-msg{min-height:1.2em;font-size:0.92rem;color:#fde68a;margin:6px 0;}'
            + '#' + OVERLAY_ID + ' .nyg-ends{font-size:0.8rem;color:#94a3b8;margin-top:4px;}';
        doc.head.appendChild(s);
    }

    var closeFn = null;
    function close() {
        var ov = doc.getElementById(OVERLAY_ID);
        if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
        doc.removeEventListener('keydown', onKey);
        closeFn = null;
    }
    function onKey(e) { if (e.key === 'Escape') close(); }

    function avatar(p) {
        if (p.pic) return '<img class="nyg-ava" alt="" src="' + esc(p.pic) + '" loading="lazy">';
        return '<span class="nyg-ava" aria-hidden="true">' + esc(String(p.name || '?').charAt(0).toUpperCase()) + '</span>';
    }

    function render(data) {
        injectCss();
        close();
        var ov = doc.createElement('div');
        ov.id = OVERLAY_ID;
        ov.setAttribute('role', 'dialog');
        ov.setAttribute('aria-modal', 'true');
        ov.setAttribute('aria-labelledby', 'nyGiftTitle');
        var peers = Array.isArray(data.peers) ? data.peers : [];
        var sugg = Array.isArray(data.suggestions) ? data.suggestions : [];
        var html = '<div class="nyg-card"><button type="button" class="nyg-close" aria-label="Close">&times;</button>'
            + '<div class="nyg-gift" aria-hidden="true">🎁</div>';
        if (data.sent) {
            html += '<h2 id="nyGiftTitle">Happy New Year! 🎉</h2><p>You sent your New Year\'s gift' + (data.sentToName ? ' to ' + esc(data.sentToName) : '') + '. 🧡</p>';
        } else if (peers.length) {
            html += '<h2 id="nyGiftTitle">Happy New Year! You have a gift to send</h2>'
                + '<p>Pick one peer to receive your free gift (' + esc(data.giftLabel || 'a surprise') + ').</p><ul class="nyg-list">';
            peers.forEach(function (p) {
                html += '<li class="nyg-row">' + avatar(p) + '<span class="nyg-name">' + esc(p.name) + '</span>'
                    + '<button type="button" class="nyg-btn" data-nyg-send="' + esc(p.uid) + '">Send 🎁</button></li>';
            });
            html += '</ul>';
        } else if (data.knownPeersOnly === true) {
            html += '<h2 id="nyGiftTitle">Happy New Year! You have a gift to send</h2>'
                + "<p><strong>Add peers you know to send your gift.</strong></p>";
            if (data.pendingRequests) {
                html += '<p style="font-size:0.9rem;">You have a peer request waiting. Once it is accepted, come back and send your gift.</p>';
            }
        } else {
            html += '<h2 id="nyGiftTitle">Happy New Year! You have a gift to send</h2>'
                + '<p><strong>Add a peer to send your gift.</strong>' + (sugg.length ? ' Here are some active players you could add:' : '') + '</p>';
            if (sugg.length) {
                html += '<ul class="nyg-list">';
                sugg.forEach(function (p) {
                    html += '<li class="nyg-row">' + avatar(p) + '<span class="nyg-name">' + esc(p.name) + '</span>'
                        + '<button type="button" class="nyg-btn" data-nyg-peer="' + esc(p.uid) + '">Add peer 🧡</button></li>';
                });
                html += '</ul><p style="font-size:0.88rem;">Once they accept, come back and send your gift.</p>';
            } else if (data.pendingRequests) {
                html += '<p style="font-size:0.9rem;">You have a peer request waiting. Once it is accepted, come back and send your gift.</p>';
            }
        }
        html += '<div class="nyg-msg" role="status" aria-live="polite"></div>'
            + '<button type="button" class="nyg-later">' + (data.sent ? 'Close' : 'Maybe later') + '</button>'
            + '<div class="nyg-ends">Ends Jan 2 at 11:59 PM ET</div></div>';
        ov.innerHTML = html;
        doc.body.appendChild(ov);
        ov.querySelector('.nyg-close').onclick = close;
        ov.querySelector('.nyg-later').onclick = close;
        ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
        doc.addEventListener('keydown', onKey);
        closeFn = close;
        try { ov.querySelector('.nyg-close').focus(); } catch (e) {}

        var msg = ov.querySelector('.nyg-msg');
        Array.prototype.forEach.call(ov.querySelectorAll('[data-nyg-send]'), function (btn) {
            btn.onclick = function () {
                var to = btn.getAttribute('data-nyg-send');
                Array.prototype.forEach.call(ov.querySelectorAll('[data-nyg-send]'), function (b) { b.disabled = true; });
                msg.textContent = 'Sending…';
                call('sendNyPeerGift', { recipientUid: to }).then(function (r) {
                    var name = btn.parentNode.querySelector('.nyg-name');
                    msg.textContent = '🎁 Gift sent to ' + ((name && name.textContent) || r.recipientName || 'your peer') + '! They can open it from their gifts.';
                    btn.textContent = 'Sent ✓';
                    var later = ov.querySelector('.nyg-later');
                    if (later) later.textContent = 'Close';
                }).catch(function (e) {
                    msg.textContent = (e && e.message) ? String(e.message).replace(/^.*?:\s*/, '') : 'Could not send. Try again.';
                    if (e && /already-exists/.test(String(e.code || ''))) return;
                    Array.prototype.forEach.call(ov.querySelectorAll('[data-nyg-send]'), function (b) { b.disabled = false; });
                });
            };
        });
        Array.prototype.forEach.call(ov.querySelectorAll('[data-nyg-peer]'), function (btn) {
            btn.onclick = function () {
                var to = btn.getAttribute('data-nyg-peer');
                btn.disabled = true;
                msg.textContent = 'Sending peer request…';
                // Call the existing peer-request callable directly (same one window.managePeer uses).
                var p = call('managePeer', { action: 'send', targetUid: to });
                p.then(function () {
                    btn.textContent = 'Requested ✓';
                    msg.textContent = 'Peer request sent! Once they accept, come back and send your gift.';
                }).catch(function (e) {
                    btn.disabled = false;
                    msg.textContent = (e && e.message) ? String(e.message) : 'Could not send the request.';
                });
            };
        });
        return ov;
    }

    function maybeShow(tries) {
        var u = signedInUser();
        if (!u || shownThisLoad) return;
        if (now() >= ENDS_AT_MS) return;
        if (seenToday(u.uid)) return;
        if (blocked()) {
            if (tries < 150) root.setTimeout(function () { maybeShow(tries + 1); }, 2000);
            return;
        }
        call('nyPeerGiftStatus').then(function (d) {
            if (!d || d.open !== true || d.eligible === false) return;
            var u2 = signedInUser();
            if (!u2 || u2.uid !== u.uid || shownThisLoad || now() >= ENDS_AT_MS) return;
            if (blocked()) { root.setTimeout(function () { maybeShow(tries + 1); }, 2000); return; }
            shownThisLoad = true;
            markSeen(u.uid);
            render(d);
        }).catch(function () { /* function missing or offline: show nothing */ });
    }

    function start() {
        if (started) return;
        started = true;
        if (now() >= ENDS_AT_MS) return;
        var tries = 0;
        (function waitAuth() {
            var fb = root.firebase;
            if (fb && fb.auth && fb.functions) {
                fb.auth().onAuthStateChanged(function (u) {
                    if (u && !u.isAnonymous) root.setTimeout(function () { maybeShow(0); }, 4000);
                });
                return;
            }
            if (++tries < 60) root.setTimeout(waitAuth, 500);
        })();
    }

    root.bqNyPeerGift = { maybeShow: maybeShow, render: render, close: close, blocked: blocked, etDayKey: etDayKey, ENDS_AT_MS: ENDS_AT_MS };

    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
    else start();
})(window);
