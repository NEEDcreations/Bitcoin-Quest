/* Live from the mine: S9 miner + Start9 server camera tile on Home (Dec 30, 2026).
 * Behind the MINER_CAM feature flag, default OFF. Nothing is rendered and no
 * YouTube request is made while the flag is off.
 * Click to load: the YouTube iframe (youtube-nocookie, muted) is only created
 * after a visitor taps the thumbnail. Before that, a tap checks YouTube's
 * public oEmbed for the channel's /live page: 200 = live, 404 = offline.
 * Hidden in Lite mode (body.bq-mode-lite) and for Kids/Classroom. */
(function () {
    'use strict';

    // Feature flag. Flip to true only when the stream is set up and Phil OKs it.
    var MINER_CAM = false;
    // The one place the channel id lives. 603BTC channel.
    var MINER_CAM_CHANNEL_ID = 'UCM8X-iXp7vzbIYZQaSyDrWg';

    var TILE_ID = 'minerCamTile';

    function cfg() {
        // Optional runtime override for staging checks: window.BQ_MINER_CAM_CONFIG = { enabled: true }
        var o = window.BQ_MINER_CAM_CONFIG || {};
        return {
            enabled: typeof o.enabled === 'boolean' ? o.enabled : MINER_CAM,
            channelId: typeof o.channelId === 'string' && /^UC[\w-]{22}$/.test(o.channelId) ? o.channelId : MINER_CAM_CHANNEL_ID
        };
    }

    function isLite() {
        return !!(document.body && document.body.classList.contains('bq-mode-lite'));
    }

    function isKidsOrClassroom() {
        var b = document.body;
        if (b && (b.classList.contains('kids-mode') || b.classList.contains('classroom-mode') ||
                  b.classList.contains('bq-kids') || b.classList.contains('bq-classroom'))) return true;
        var hay = String(location.pathname || '') + ' ' + String(location.search || '') + ' ' + String(location.hash || '');
        if (/(^|[\/?#&=_\s-])(classroom|kids)([\/?#&=_.\s-]|$)/i.test(hay)) return true;
        try {
            if (localStorage.getItem('bq_kids_mode') === '1' || localStorage.getItem('bq_classroom_mode') === '1') return true;
        } catch (e) {}
        var u = window.bqUserDoc || window._bqUserDoc || null;
        if (u) {
            if (window.bqKidsAccount && typeof window.bqKidsAccount.isKidsAccount === 'function' && window.bqKidsAccount.isKidsAccount(u)) return true;
            if (u.classroom === true || u.isClassroom === true || u.classroomMode === true) return true;
            var plan = String((u.premium && u.premium.plan) || u.plan || '').toLowerCase();
            if (plan.indexOf('family') === 0 || plan.indexOf('classroom') === 0) return true;
        }
        return false;
    }

    function embedUrl(channelId) {
        return 'https://www.youtube-nocookie.com/embed/live_stream?channel=' + encodeURIComponent(channelId) +
            '&autoplay=1&mute=1&playsinline=1&rel=0';
    }

    function livePageUrl(channelId) {
        return 'https://www.youtube.com/channel/' + encodeURIComponent(channelId) + '/live';
    }

    function checkLive(channelId) {
        if (typeof fetch !== 'function') return Promise.resolve(null);
        var url = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(livePageUrl(channelId));
        return fetch(url, { credentials: 'omit' }).then(function (r) {
            if (r.status === 200) return true;
            if (r.status === 404 || r.status === 401 || r.status === 403) return false;
            return null;
        }).catch(function () { return null; });
    }

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text) e.textContent = text;
        return e;
    }

    function buildTile() {
        var tile = el('section', 'miner-cam');
        tile.id = TILE_ID;
        tile.setAttribute('aria-label', 'Live from the mine');
        tile.hidden = true;

        var head = el('div', 'miner-cam-head');
        head.appendChild(el('span', 'miner-cam-title', 'Live from the mine'));
        var badge = el('span', 'miner-cam-badge', 'LIVE');
        badge.hidden = true;
        head.appendChild(badge);
        tile.appendChild(head);

        var stage = el('div', 'miner-cam-stage');
        tile.appendChild(stage);
        tile.appendChild(el('p', 'miner-cam-note', 'Live cameras on the Bitcoin Quest S9 miner and Start9 server. No audio.'));
        tile._stage = stage;
        tile._badge = badge;
        return tile;
    }

    function showFacade(tile) {
        var stage = tile._stage;
        stage.innerHTML = '';
        tile._badge.hidden = true;
        var btn = el('button', 'miner-cam-facade');
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Watch the miner cam live');
        var art = el('span', 'miner-cam-art');
        art.setAttribute('aria-hidden', 'true');
        art.textContent = '\u26CF\uFE0F';
        var play = el('span', 'miner-cam-play');
        play.setAttribute('aria-hidden', 'true');
        play.textContent = '\u25B6';
        btn.appendChild(art);
        btn.appendChild(play);
        btn.appendChild(el('span', 'miner-cam-cta', 'Tap to watch live'));
        btn.addEventListener('click', function () { onTap(tile); });
        stage.appendChild(btn);
    }

    function showLoading(tile) {
        tile._stage.innerHTML = '';
        var p = el('div', 'miner-cam-msg', 'Checking the miner cam\u2026');
        p.setAttribute('role', 'status');
        tile._stage.appendChild(p);
    }

    function showOffline(tile, channelId) {
        var stage = tile._stage;
        stage.innerHTML = '';
        tile._badge.hidden = true;
        var box = el('div', 'miner-cam-msg miner-cam-offline');
        box.setAttribute('role', 'status');
        box.appendChild(el('strong', '', 'Miner cam offline'));
        box.appendChild(el('span', '', 'The cameras are taking a break. Check back soon.'));
        var again = el('button', 'miner-cam-retry', 'Check again');
        again.type = 'button';
        again.addEventListener('click', function () { onTap(tile); });
        box.appendChild(again);
        stage.appendChild(box);
        stage.setAttribute('data-state', 'offline');
    }

    function showPlayer(tile, channelId) {
        var stage = tile._stage;
        stage.innerHTML = '';
        var f = document.createElement('iframe');
        f.src = embedUrl(channelId);
        f.title = 'Live from the mine: Bitcoin Quest S9 miner and Start9 server cameras';
        f.setAttribute('frameborder', '0');
        f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
        f.setAttribute('allowfullscreen', '');
        f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
        stage.appendChild(f);
        stage.setAttribute('data-state', 'live');
        tile._badge.hidden = false;
    }

    function onTap(tile) {
        var c = cfg();
        showLoading(tile);
        checkLive(c.channelId).then(function (live) {
            if (live === false) showOffline(tile, c.channelId);
            else showPlayer(tile, c.channelId); // live, or unknown: let the player decide
        });
    }

    function place(tile) {
        var anchor = document.getElementById('homeLearnCard');
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(tile, anchor.nextSibling);
        else {
            var home = document.querySelector('#home .home-inner') || document.getElementById('home');
            if (home) home.appendChild(tile);
        }
    }

    function refresh() {
        var tile = document.getElementById(TILE_ID);
        if (!tile) return;
        var c = cfg();
        var hide = !c.enabled || isLite() || isKidsOrClassroom();
        tile.hidden = hide;
        if (hide && tile._stage && tile._stage.querySelector('iframe')) showFacade(tile);
    }

    function init() {
        if (!cfg().enabled) return;
        if (document.getElementById(TILE_ID)) return;
        var tile = buildTile();
        place(tile);
        showFacade(tile);
        refresh();
        if (window.MutationObserver && document.body) {
            new MutationObserver(refresh).observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
        window.addEventListener('hashchange', refresh);
    }

    window.bqMinerCam = { refresh: refresh, checkLive: checkLive, embedUrl: embedUrl, isKidsOrClassroom: isKidsOrClassroom };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
