// Timechain TV channel 22: BQ Originals. Premium only. Jan 3, 2027 rollout.
// Plays the ch22 catalog (YouTube stand-ins now, Cloudflare Stream once streamUid is set).
// Entitlement: the #322 users/{uid}.premium mirror (premium.active), or the admin claim.
// Kid accounts and kid/classroom student seats get no access; the paying adult
// on a Family or Classroom plan does (Phil, Dec 17, 2026).
(function (root) {
    'use strict';

    var STATION_ID = 'bq-originals';
    var STATION_NAME = 'BQ Originals';
    var STREAM_IFRAME_BASE = 'https://iframe.videodelivery.net/';
    var YT_EMBED_BASE = 'https://www.youtube-nocookie.com/embed/';
    var POLL_MS = 1000;
    var pollTimer = null;
    var lastUnlocked = null;
    // Channel 22 access switch, read from the server (tctvCh22Access). Only the
    // server answer counts: 'open' or 'premium'. Until it answers, or if it
    // fails, the channel behaves as premium, so YouTube items are never shown
    // behind the Premium check. Nothing the client stores can set it.
    var ch22Access = null;
    var accessFetching = false;
    function accessOpen() { return ch22Access === 'open'; }
    var installed = false;
    var sessionQueue = [];
    var sessionLastId = '';
    var playingVideo = null;
    var captionsOn = null;
    var endedListening = false;

    // Kid accounts get no access. Same kids flag lists as kids-account.js.
    var KIDS_BOOL_FLAGS = ['isMinor', 'under13', 'kids', 'isKids', 'kidsMode'];
    var KIDS_AGE_BANDS = ['under13', 'minor', 'child', 'kids', 'kid'];
    var KIDS_LABELS = ['kids', 'kid', 'child', 'family-child', 'minor'];

    function labelOf(user) {
        return String(user.accountType || user.planType || user.plan || user.role || user.mode || '').toLowerCase();
    }

    // Kid seats and classroom student seats stay locked (Phil, Dec 17, 2026).
    // The paying adult on a Family or Classroom plan (the plan owner) is not
    // restricted. Seats do not exist in this repo yet, so they are recognised
    // by explicit seat markers plus the kids and student flags.
    var SEAT_BOOL_FLAGS = ['seat', 'isSeat', 'familySeat', 'classroomSeat', 'student', 'isStudent'];
    var SEAT_LABELS = ['student', 'seat', 'family-seat', 'classroom-seat', 'family-child'];
    var SEAT_ROLES = ['seat', 'member', 'child', 'kid', 'student'];

    function isSeatMarker(obj) {
        if (!obj || typeof obj !== 'object') return false;
        var i;
        for (i = 0; i < SEAT_BOOL_FLAGS.length; i++) if (obj[SEAT_BOOL_FLAGS[i]] === true) return true;
        if (obj.seatRole && SEAT_ROLES.indexOf(String(obj.seatRole).toLowerCase()) !== -1) return true;
        if (typeof obj.seatOf === 'string' && obj.seatOf) return true;
        if (typeof obj.planOwnerUid === 'string' && obj.planOwnerUid) return true;
        return false;
    }

    function isRestrictedAccount(user) {
        if (!user) return false;
        var i;
        for (i = 0; i < KIDS_BOOL_FLAGS.length; i++) if (user[KIDS_BOOL_FLAGS[i]] === true) return true;
        var band = String(user.ageBand || user.age_band || '').toLowerCase();
        if (band && KIDS_AGE_BANDS.indexOf(band) !== -1) return true;
        if (KIDS_LABELS.indexOf(labelOf(user)) !== -1) return true;
        if (SEAT_LABELS.indexOf(labelOf(user)) !== -1) return true;
        if (isSeatMarker(user) || isSeatMarker(user.premium)) return true;
        try {
            var k = root.bqKidsAccount;
            if (k && typeof k.isKidsAccount === 'function' && k.isKidsAccount(user)) return true;
        } catch (e) {}
        return false;
    }

    function userDoc() {
        try {
            if (typeof currentUser !== 'undefined' && currentUser) return currentUser;
        } catch (e) {}
        return root.currentUser || null;
    }

    // Admin claim counts as Premium (Phil, Dec 3). window._isAdminClaim is set
    // from the Firebase ID token claim admin === true.
    // TODO(admin-perks): switch to the shared admin-as-Premium helper from
    // feat/premium-admin-perks-1217 (client hasPremiumPerk / server
    // premiumPerks.hasPremiumPerkAccess with perk 'tctvCh22') once it lands on
    // feat/premium-checkout.
    function isAdminClaim() {
        return root._isAdminClaim === true;
    }

    // Gate: premium.active (the #322 users/{uid}.premium mirror), or the admin
    // claim. Kid accounts and kid/classroom student seats never unlock.
    function isUnlocked() {
        if (!isVisible()) return false;
        var user = userDoc();
        if (isRestrictedAccount(user)) return false;
        if (accessOpen()) return true; // open to everyone (Phil, Dec 23, 10:03 PM ET); Kids and seats stay out
        if (isAdminClaim()) return true;
        try {
            if (typeof isPremium === 'function' && isPremium()) return true;
        } catch (e) {}
        try {
            if (user && user.premium && user.premium.active === true) return true;
        } catch (e2) {}
        return false;
    }

    // Channel 22 itself ships with Premium on Jan 3, 2027 (Phil, Dec 17, 2026).
    // Before Jan 3, 2027 12:00 AM ET on live hosts, only admins see it. Staging
    // and preview hosts show it early through the same gate as the copy rewrite
    // (features.registry.js tctvCh22CopyLive). If that helper is missing, ch22
    // stays hidden for non-admins.
    function isLaunched() {
        try {
            if (typeof root.tctvCh22CopyLive === 'function') return root.tctvCh22CopyLive() === true;
        } catch (e) {}
        return false;
    }

    function isVisible() {
        return isAdminClaim() || isLaunched();
    }

    function currentStationId() {
        try {
            if (typeof root.tctvCurrentStation === 'function') {
                var id = root.tctvCurrentStation();
                if (id) return String(id);
            }
        } catch (e) {}
        return root._currentStation ? String(root._currentStation) : '';
    }

    function onLockedChannel() {
        if (currentStationId() !== STATION_ID) return false;
        return !isVisible() || !isUnlocked();
    }

    function fallbackStationId() {
        return 'pleb-underground';
    }

    // Move a viewer who is on a hidden ch22 (deep link, saved last station,
    // random start, channel number 22) back to the first station.
    function leaveHiddenChannel() {
        if (isVisible() || currentStationId() !== STATION_ID) return;
        hideLock();
        hideEmpty();
        if (typeof root.switchStation === 'function') {
            try { root.switchStation(fallbackStationId(), true); } catch (e) {}
        }
    }

    // Hide every rendered ch22 entry (channel list rows, guide rows, EPG rows)
    // and lower the guide's "N channels" count while ch22 is hidden.
    function applyVisibility() {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        var visible = isVisible();
        var nodes = document.querySelectorAll('[data-station-id="bq-originals"], [onclick*="bq-originals"]');
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            if (el.getAttribute && el.getAttribute('data-station-id') !== STATION_ID && String(el.getAttribute('onclick') || '').indexOf(STATION_ID) === -1) continue;
            if (visible) {
                if (el.getAttribute('data-ch22-hidden') === '1') {
                    el.style.display = el.getAttribute('data-ch22-display') || '';
                    el.removeAttribute('data-ch22-hidden');
                }
            } else if (el.getAttribute('data-ch22-hidden') !== '1') {
                el.setAttribute('data-ch22-display', el.style.display || '');
                el.setAttribute('data-ch22-hidden', '1');
                el.style.display = 'none';
            }
        }
        var labels = document.querySelectorAll('#tctv-guide-overlay div');
        for (var k = 0; k < labels.length; k++) {
            var t = labels[k].textContent || '';
            var m = /^(\d+) channels \u00b7 click any channel to tune in$/.exec(t);
            if (!m || labels[k].children.length) continue;
            if (labels[k].getAttribute('data-ch22-total') === null) labels[k].setAttribute('data-ch22-total', m[1]);
            var total = parseInt(labels[k].getAttribute('data-ch22-total'), 10);
            var want = (visible ? total : total - 1) + ' channels \u00b7 click any channel to tune in';
            if (t !== want) labels[k].textContent = want;
        }
        leaveHiddenChannel();
    }

    function catalogApi() {
        return root._tctvCh22Catalog || null;
    }

    function asVideoFromOriginal(v) {
        var dur = Math.floor(Number(v.durationSeconds != null ? v.durationSeconds : v.duration) || 0);
        return {
            id: String(v.id),
            catalogId: String(v.id),
            title: v.title ? String(v.title) : STATION_NAME,
            duration: dur > 0 ? dur : 1,
            source: 'stream',
            youtubeId: '',
            streamUid: String(v.id),
            captionsDefaultOff: false,
            captionsVtt: '',
            aspect: '16:9',
            kind: 'full',
            parentId: ''
        };
    }

    function asVideoFromCatalog(entry) {
        var cat = catalogApi();
        var source = cat ? cat.playbackSource(entry) : (entry.streamUid ? 'stream' : (entry.youtubeId ? 'youtube' : ''));
        var id = cat ? cat.playbackId(entry) : (entry.streamUid || entry.youtubeId || '');
        var dur = Math.floor(Number(entry.durationSeconds != null ? entry.durationSeconds : entry.duration) || 0);
        return {
            id: String(id),
            catalogId: String(entry.id || id),
            title: entry.title ? String(entry.title) : STATION_NAME,
            duration: dur > 0 ? dur : 1,
            source: source,
            youtubeId: entry.youtubeId ? String(entry.youtubeId) : '',
            streamUid: entry.streamUid ? String(entry.streamUid) : '',
            captionsDefaultOff: !!entry.captionsDefaultOff,
            captionsVtt: entry.captionsVtt ? String(entry.captionsVtt) : '',
            aspect: entry.aspect ? String(entry.aspect) : '16:9',
            kind: entry.kind ? String(entry.kind) : 'full',
            parentId: entry.parentId ? String(entry.parentId) : ''
        };
    }

    function playableVideos() {
        var cat = catalogApi();
        if (cat && typeof cat.playable === 'function') {
            var list = cat.playable();
            var out = [];
            for (var i = 0; i < list.length; i++) out.push(asVideoFromCatalog(list[i]));
            return out;
        }
        var api = root._tctvOriginals;
        var raw = api && typeof api.list === 'function' ? api.list() : [];
        var streamOut = [];
        for (var j = 0; j < raw.length; j++) {
            if (raw[j] && raw[j].id) streamOut.push(asVideoFromOriginal(raw[j]));
        }
        return streamOut;
    }

    // Kept as the public catalog-to-station mapper used by tests and fillCatalog.
    // Premium-only (or unknown) state: only hosted (Stream) items are listed or played.
    function allowedInState(v) {
        if (!v) return false;
        if (accessOpen()) return true;
        return v.source === 'stream';
    }

    function originalsAsVideos() {
        return playableVideos().filter(allowedInState);
    }

    function fillCatalog() {
        if (typeof root.tctvGetStation !== 'function') return null;
        var station = root.tctvGetStation(STATION_ID);
        if (!station) return null;
        station.videos = originalsAsVideos();
        station.premium = !accessOpen();
        // Open state: the guide must not call the channel Premium only.
        if (station.desc === 'Bitcoin Quest Originals. Premium only.' || station.desc === 'Bitcoin Quest Originals.') {
            station.desc = accessOpen() ? 'Bitcoin Quest Originals.' : 'Bitcoin Quest Originals. Premium only.';
        }
        if (!station.name) station.name = STATION_NAME;
        return station;
    }

    function resetSession() {
        sessionQueue = [];
    }

    function nextShuffled(videos) {
        var cat = catalogApi();
        var items = videos ? videos.slice() : [];
        if (!items.length) return null;
        if (!sessionQueue.length) {
            if (cat && typeof cat.shuffleList === 'function') {
                sessionQueue = cat.shuffleList(items, sessionLastId);
            } else {
                sessionQueue = items.slice();
            }
        }
        var video = sessionQueue.shift();
        sessionLastId = video && (video.catalogId || video.id) || '';
        return video || null;
    }

    function ensureStyle() {
        if (document.getElementById('tctv-ch22-style')) return;
        var s = document.createElement('style');
        s.id = 'tctv-ch22-style';
        s.textContent =
            '#tctv-ch22-lock{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;' +
            'background:rgba(8,8,8,0.94);color:#fff;text-align:center;padding:24px 18px;box-sizing:border-box;}' +
            '#tctv-ch22-lock[hidden]{display:none!important;}' +
            '#tctv-ch22-lock h2{margin:0 0 8px;font-size:1.35rem;font-weight:900;color:#f7931a;letter-spacing:0.5px;}' +
            '#tctv-ch22-lock p{margin:0 0 16px;font-size:0.92rem;color:#d1d5db;line-height:1.45;max-width:28rem;}' +
            '#tctv-ch22-lock button{background:#f7931a;color:#111;font-weight:800;border:0;border-radius:999px;' +
            'padding:10px 18px;cursor:pointer;font-family:inherit;font-size:0.95rem;}' +
            '#tctv-ch22-lock button:hover{filter:brightness(1.08);}' +
            '#tctv-ch22-empty{position:absolute;inset:0;z-index:12;display:flex;align-items:center;justify-content:center;' +
            'background:#111;color:#d1d5db;text-align:center;padding:24px;font-size:0.95rem;}' +
            '#tctv-ch22-empty[hidden]{display:none!important;}' +
            '.tctv-ch22-lock-badge{display:inline-block;margin-left:6px;font-size:0.65rem;font-weight:800;color:#f7931a;' +
            'border:1px solid #f7931a;border-radius:999px;padding:1px 6px;vertical-align:middle;}' +
            '#tctv-ch22-frame{position:absolute;inset:0;z-index:1;background:#000;display:flex;align-items:center;justify-content:center;}' +
            '#tctv-ch22-frame.tctv-ch22-portrait iframe{height:100%;width:auto;aspect-ratio:9/16;max-width:100%;max-height:100%;border:0;}' +
            '#tctv-ch22-frame.tctv-ch22-landscape iframe{width:100%;height:100%;border:0;}' +
            '#tctv-ch22-cc{position:absolute;right:12px;bottom:12px;z-index:22;background:rgba(17,17,17,0.85);color:#fff;' +
            'border:1px solid #6b7280;border-radius:999px;padding:6px 10px;font:700 0.75rem inherit;cursor:pointer;}' +
            '#tctv-ch22-cc[aria-pressed="true"]{border-color:#f7931a;color:#f7931a;}' +
            '#tctv-ch22-cc[hidden]{display:none!important;}';
        (document.head || document.documentElement).appendChild(s);
    }

    function videoWrap() {
        return document.getElementById('tctv-video-container') || document.querySelector('.tctv-video-wrap');
    }

    function stopPlayback() {
        try {
            if (root._tctvYtPlayer && typeof root._tctvYtPlayer.stopVideo === 'function') root._tctvYtPlayer.stopVideo();
        } catch (e) {}
        try {
            if (root._tctvYtPlayer && typeof root._tctvYtPlayer.destroy === 'function') root._tctvYtPlayer.destroy();
        } catch (e2) {}
        root._tctvYtPlayer = null;
        try {
            if (typeof root._tctvDropYtPlayer === 'function') root._tctvDropYtPlayer();
        } catch (e6) {}
        try {
            if (typeof root._tctvClearOriginalsPlayer === 'function') root._tctvClearOriginalsPlayer();
        } catch (e3) {}
        root._tctvCurrentVideoId = '';
        root._tctvCurrentSource = '';
        root._tctvStreamPlayer = null;
        playingVideo = null;
        var frame = document.getElementById('tctv-ch22-frame');
        if (frame && frame.parentNode) {
            try { frame.parentNode.removeChild(frame); } catch (e4) {}
        }
        var node = document.getElementById('tctv-player');
        if (node && node.parentNode) {
            try { node.parentNode.removeChild(node); } catch (e5) {}
        }
        hideCaptionToggle();
    }

    function openUpsell() {
        if (typeof root.bqOpenPremium === 'function') {
            root.bqOpenPremium('tctv-ch22');
            return;
        }
        try { sessionStorage.setItem('bq_premium_pending', 'tctv-ch22'); } catch (e) {}
        if (typeof root.showSignInOnly === 'function') root.showSignInOnly();
        else if (typeof root.showUsernamePrompt === 'function') root.showUsernamePrompt();
    }

    function showLock() {
        ensureStyle();
        var wrap = videoWrap();
        if (!wrap) return;
        if (window.getComputedStyle && window.getComputedStyle(wrap).position === 'static') {
            wrap.style.position = 'relative';
        } else if (!wrap.style.position) {
            wrap.style.position = 'relative';
        }
        hideEmpty();
        stopPlayback();
        var el = document.getElementById('tctv-ch22-lock');
        if (!el) {
            el = document.createElement('div');
            el.id = 'tctv-ch22-lock';
            el.setAttribute('role', 'dialog');
            el.setAttribute('aria-label', STATION_NAME + ' is Premium only');
            var h = document.createElement('div');
            var title = document.createElement('h2');
            title.textContent = STATION_NAME;
            var p = document.createElement('p');
            p.textContent = 'This channel is for Bitcoin Quest Premium members. Upgrade to watch BQ Originals.';
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = 'Upgrade to Premium';
            btn.addEventListener('click', function (ev) {
                if (ev && ev.preventDefault) ev.preventDefault();
                openUpsell();
            });
            h.appendChild(title);
            h.appendChild(p);
            h.appendChild(btn);
            el.appendChild(h);
            wrap.appendChild(el);
        }
        el.hidden = false;
        el.removeAttribute('hidden');
    }

    function hideLock() {
        var el = document.getElementById('tctv-ch22-lock');
        if (el) el.hidden = true;
    }

    function showEmpty() {
        ensureStyle();
        hideLock();
        var wrap = videoWrap();
        if (!wrap) return;
        if (!wrap.style.position) wrap.style.position = 'relative';
        var el = document.getElementById('tctv-ch22-empty');
        if (!el) {
            el = document.createElement('div');
            el.id = 'tctv-ch22-empty';
            el.textContent = 'BQ Originals are coming soon.';
            wrap.appendChild(el);
        }
        el.hidden = false;
        el.removeAttribute('hidden');
    }

    function hideEmpty() {
        var el = document.getElementById('tctv-ch22-empty');
        if (el) el.hidden = true;
    }

    function captionsEnabledFor(video) {
        if (captionsOn !== null) return !!captionsOn;
        return !(video && video.captionsDefaultOff);
    }

    function hideCaptionToggle() {
        var btn = document.getElementById('tctv-ch22-cc');
        if (btn) btn.hidden = true;
    }

    function ensureCaptionToggle(video) {
        ensureStyle();
        var wrap = videoWrap();
        if (!wrap) return;
        var btn = document.getElementById('tctv-ch22-cc');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'tctv-ch22-cc';
            btn.type = 'button';
            btn.textContent = 'CC';
            btn.setAttribute('aria-label', 'Captions');
            btn.addEventListener('click', function (ev) {
                if (ev && ev.preventDefault) ev.preventDefault();
                captionsOn = !captionsEnabledFor(playingVideo);
                if (playingVideo) remount(playingVideo);
            });
            wrap.appendChild(btn);
        }
        var on = captionsEnabledFor(video);
        btn.hidden = false;
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.title = on ? 'Captions on' : 'Captions off';
    }

    function remount(video) {
        if (!video) return;
        if (video.source === 'youtube') mountYoutube(video);
        else mountOriginal(video);
    }

    function attachFrame(video, iframe) {
        var wrap = videoWrap();
        if (!wrap) return;
        if (!wrap.style.position) wrap.style.position = 'relative';
        var frame = document.createElement('div');
        frame.id = 'tctv-ch22-frame';
        frame.className = video.aspect === '9:16' ? 'tctv-ch22-portrait' : 'tctv-ch22-landscape';
        iframe.id = 'tctv-player';
        iframe.setAttribute('title', video.title || STATION_NAME);
        iframe.setAttribute('allow', 'accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen');
        iframe.setAttribute('allowfullscreen', '');
        iframe.style.cssText = 'border:0;';
        frame.appendChild(iframe);
        wrap.appendChild(frame);
        ensureCaptionToggle(video);
    }

    function mountOriginal(video, offset) {
        hideLock();
        hideEmpty();
        var wrap = videoWrap();
        if (!wrap || !video || !video.id) return;
        stopPlayback();
        var iframe = document.createElement('iframe');
        var src = STREAM_IFRAME_BASE + encodeURIComponent(video.streamUid || video.id);
        var params = ['autoplay=true', 'letterbox=true'];
        if (captionsEnabledFor(video)) params.push('defaultTextTrack=en');
        iframe.src = src + '?' + params.join('&');
        attachFrame(video, iframe);
        playingVideo = video;
        root._tctvCurrentSource = 'stream';
        root._tctvCurrentVideoId = video.streamUid || video.id;
        if (typeof root._tctvMountOriginal === 'function') {
            root._tctvMountOriginal(root._tctvCurrentVideoId, iframe);
        }
    }

    function mountYoutube(video) {
        hideLock();
        hideEmpty();
        var wrap = videoWrap();
        if (!wrap || !video || !video.id) return;
        stopPlayback();
        var iframe = document.createElement('iframe');
        var id = video.youtubeId || video.id;
        var cc = captionsEnabledFor(video) ? '1' : '0';
        var origin = '';
        try { origin = encodeURIComponent(root.location && root.location.origin ? root.location.origin : ''); } catch (e) {}
        iframe.src = YT_EMBED_BASE + encodeURIComponent(id) +
            '?autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&cc_load_policy=' + cc +
            (origin ? '&origin=' + origin : '');
        attachFrame(video, iframe);
        playingVideo = video;
        root._tctvCurrentSource = 'youtube';
        root._tctvCurrentVideoId = id;
        root._tctvYtPlayer = iframe;
    }

    function mountVideo(video) {
        if (!video) return;
        if (!allowedInState(video)) return;
        captionsOn = null;
        if (video.source === 'youtube') mountYoutube(video);
        else mountOriginal(video);
    }

    function maybeEnded(data) {
        var ev = data;
        if (typeof ev === 'string') {
            if (ev === 'ended' || ev === 'endedEvent') return true;
            if (!ev || ev.charAt(0) !== '{') return false;
            try { ev = JSON.parse(ev); } catch (e) { return false; }
        }
        if (!ev || typeof ev !== 'object') return false;
        if (ev.event === 'ended' || ev.state === 'ended' || ev.type === 'ended') return true;
        var info = ev.info;
        if (ev.event === 'onStateChange' && (info === 0 || (info && info.playerState === 0))) return true;
        if (ev.event === 'infoDelivery' && info && info.playerState === 0) return true;
        if (typeof ev.playerState === 'number' && ev.playerState === 0) return true;
        return false;
    }

    function onPlayerMessage(ev) {
        try {
            if (currentStationId() === STATION_ID && isUnlocked() && playingVideo && maybeEnded(ev && ev.data)) {
                playingVideo = null;
                playNext();
            }
        } catch (e) {}
    }

    function playNext() {
        fillCatalog();
        var videos = originalsAsVideos();
        if (!videos.length) {
            stopPlayback();
            showEmpty();
            return;
        }
        var video = nextShuffled(videos);
        mountVideo(video);
    }

    function onTune(station, slot, force) {
        root._currentStation = STATION_ID;
        fillCatalog();
        if (!isUnlocked()) {
            lastUnlocked = false;
            sessionQueue = [];
            showLock();
            return;
        }
        lastUnlocked = true;
        hideLock();
        var videos = (station && station.videos && station.videos.length) ? station.videos.filter(allowedInState) : originalsAsVideos();
        if (!videos.length) {
            stopPlayback();
            showEmpty();
            return;
        }
        // Ignore the shared catalog clock (slot/offset). CH 22 uses a per-session shuffle.
        if (playingVideo && currentStationId() === STATION_ID && force) return;
        playNext();
    }

    function refreshAccess() {
        if (accessFetching) return;
        var fns = null;
        try {
            if (typeof root.firebase !== 'undefined' && root.firebase && typeof root.firebase.functions === 'function') fns = root.firebase.functions();
        } catch (e) { fns = null; }
        if (!fns || typeof fns.httpsCallable !== 'function') return;
        accessFetching = true;
        var done = function (next) {
            accessFetching = false;
            next = next === 'open' ? 'open' : 'premium';
            if (next === ch22Access) return;
            ch22Access = next;
            sessionQueue = [];
            try { fillCatalog(); } catch (e1) {}
            try { applyVisibility(); } catch (e2) {}
            lastUnlocked = null;
            if (currentStationId() === STATION_ID) {
                stopPlayback();
                try { onTune(null, null, false); } catch (e3) {}
            }
            try { markGuideLocks(); } catch (e4) {}
        };
        try {
            fns.httpsCallable('tctvCh22Access')({}).then(function (res) {
                done(res && res.data && res.data.access);
            }, function () { done('premium'); });
        } catch (e5) { done('premium'); }
    }
    function syncEntitlement() {
        if (currentStationId() !== STATION_ID) {
            hideLock();
            hideEmpty();
            lastUnlocked = isUnlocked();
            return;
        }
        var unlocked = isUnlocked();
        if (lastUnlocked === unlocked) {
            if (!unlocked) showLock();
            return;
        }
        lastUnlocked = unlocked;
        if (!unlocked) {
            showLock();
            return;
        }
        hideLock();
        if (typeof root.switchStation === 'function') root.switchStation(STATION_ID, true);
    }

    function startPoll() {
        if (pollTimer) return;
        pollTimer = setInterval(function () { refreshAccess(); syncEntitlement(); try { applyVisibility(); } catch (e) {} }, POLL_MS);
    }

    function markGuideLocks() {
        var box = document.getElementById('tctv-guide-list') || document.getElementById('tctv-guide');
        var rootEl = document.querySelector('[id^="tctv-guide"]') || document.body;
        if (!rootEl) return;
        var nodes = rootEl.querySelectorAll('div[onclick*="bq-originals"]');
        for (var i = 0; i < nodes.length; i++) {
            var oldBadge = nodes[i].querySelector('.tctv-ch22-lock-badge');
            if (isUnlocked()) {
                if (oldBadge && oldBadge.parentNode) oldBadge.parentNode.removeChild(oldBadge);
                continue;
            }
            if (oldBadge) continue;
            var badge = document.createElement('span');
            badge.className = 'tctv-ch22-lock-badge';
            badge.textContent = 'Premium';
            var name = nodes[i].querySelector('div[style*="font-weight:800"]') || nodes[i];
            name.appendChild(badge);
        }
    }

    function wrapApis() {
        if (typeof root.switchStation === 'function' && !root.switchStation._ch22) {
            var origSwitch = root.switchStation;
            root.switchStation = function (id, force) {
                var args = Array.prototype.slice.call(arguments);
                if (id === STATION_ID && !isVisible()) {
                    id = fallbackStationId();
                    args[0] = id;
                }
                    // Leaving channel 22: stop its video and remove its frame before the
                // original switchStation builds the next station's player.
                if (id !== STATION_ID && currentStationId() === STATION_ID) {
                    try { stopPlayback(); } catch (eL) {}
                }
            root._currentStation = id;
                var result = origSwitch.apply(this, args);
                if (id === STATION_ID) {
                    // Playback is handled by _tctvOnBqOriginalsTune from timechain-tv.js.
                    if (typeof root._tctvOnBqOriginalsTune !== 'function') {
                        onTune(fillCatalog(), null, force);
                    }
                } else {
                    hideLock();
                    hideEmpty();
                    hideCaptionToggle();
                    try {
                        if (root._tctvCurrentSource === 'stream' && typeof root._tctvClearOriginalsPlayer === 'function') {
                            root._tctvClearOriginalsPlayer();
                        }
                    } catch (e) {}
                }
                return result;
            };
            root.switchStation._ch22 = true;
        }
        if (typeof root.tctvOpenGuide === 'function' && !root.tctvOpenGuide._ch22) {
            var origGuide = root.tctvOpenGuide;
            root.tctvOpenGuide = function () {
                var r = origGuide.apply(this, arguments);
                try { markGuideLocks(); } catch (e) {}
                try { applyVisibility(); } catch (e) {}
                return r;
            };
            root.tctvOpenGuide._ch22 = true;
        }
        if (typeof root.renderTimechainTV === 'function' && !root.renderTimechainTV._ch22) {
            var origRender = root.renderTimechainTV;
            root.renderTimechainTV = function () {
                fillCatalog();
                var r = origRender.apply(this, arguments);
                try { syncEntitlement(); } catch (e) {}
                try { wrapCatalog(); applyVisibility(); } catch (e) {}
                return r;
            };
            root.renderTimechainTV._ch22 = true;
        }
    }

    // Share cards list stations from tctvStationCatalog; drop ch22 while hidden.
    function wrapCatalog() {
        if (typeof root.tctvStationCatalog !== 'function' || root.tctvStationCatalog._ch22) return;
        var orig = root.tctvStationCatalog;
        root.tctvStationCatalog = function () {
            var list = orig.apply(this, arguments);
            if (isVisible() || !Array.isArray(list)) return list;
            return list.filter(function (st) { return !st || st.id !== STATION_ID; });
        };
        root.tctvStationCatalog._ch22 = true;
    }

    function listen() {
        startPoll();
        if (!endedListening && document && typeof document.addEventListener === 'function') {
            endedListening = true;
            root.addEventListener && root.addEventListener('message', onPlayerMessage);
        }
        try {
            if (root.firebase && root.firebase.auth) {
                root.firebase.auth().onAuthStateChanged(function () { syncEntitlement(); });
            }
        } catch (e) {}
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) syncEntitlement();
        });
    }

    function install() {
        root._tctvOnBqOriginalsTune = onTune;
        refreshAccess();
        root.tctvCh22Unlocked = isUnlocked;
        root.tctvCh22Locked = onLockedChannel;
        root.tctvCh22Visible = isVisible;
        fillCatalog();
        wrapApis();
        wrapCatalog();
        try { applyVisibility(); } catch (e) {}
        if (typeof root.switchStation === 'function') {
            if (installed) {
                syncEntitlement();
                return true;
            }
            installed = true;
            listen();
            syncEntitlement();
            return true;
        }
        return false;
    }

    var inBrowser = root && root.document && typeof root.document.addEventListener === 'function' && typeof root.setInterval === 'function';
    if (inBrowser && !(typeof module !== 'undefined' && module.exports)) {
        var tries = 0;
        var bootTimer = root.setInterval(function () {
            if (install() || ++tries > 200) root.clearInterval(bootTimer);
        }, 50);
    }

    var api = {
        STATION_ID: STATION_ID,
        STATION_NAME: STATION_NAME,
        STREAM_IFRAME_BASE: STREAM_IFRAME_BASE,
        isUnlocked: isUnlocked,
        isVisible: isVisible,
        isLaunched: isLaunched,
        applyVisibility: applyVisibility,
        isRestrictedAccount: isRestrictedAccount,
        isAdminClaim: isAdminClaim,
        onLockedChannel: onLockedChannel,
        originalsAsVideos: originalsAsVideos,
        refreshAccess: refreshAccess,
        playableVideos: playableVideos,
        fillCatalog: fillCatalog,
        nextShuffled: nextShuffled,
        resetSession: resetSession,
        captionsEnabledFor: captionsEnabledFor,
        maybeEnded: maybeEnded,
        install: install,
        openUpsell: openUpsell,
        onTune: onTune
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) {
        root._tctvCh22 = api;
        root._tctvInstallCh22 = install;
        root.tctvCh22Unlocked = isUnlocked;
        root.tctvCh22Locked = onLockedChannel;
    }
}(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this)));
