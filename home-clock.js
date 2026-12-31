// Homepage clocks and countdown strip, shown beside the Timelines & Odds link.
// Server time comes from one uncached same-origin HEAD request; ticks are local.
(function (root) {
    'use strict';
    var MAX_ITEMS = 4;

    // Add events here. A reset refers to ResetReminders in reset-reminders.js.
    // One-off events use { id, label, at, startsAt? } with millisecond timestamps.
    // A provider returns that event (or null) from data the app already loaded.
    var EVENTS = [
        { id: 'daily', reset: 'daily-quests', label: 'Daily reset', pinned: true },
        { id: 'weekly', reset: 'weekly-xp', label: 'Weekly reset', weekday: true, pinned: true },
        { id: 'favor', provider: function (w) {
            var s = typeof w._resolveFavorState === 'function' ? w._resolveFavorState() : null;
            if (!s || !s.favorActive) return null;
            var end = s.favorEndBase && typeof s.favorEndBase.toMillis === 'function' ? s.favorEndBase.toMillis() : s.favorEndBaseMs;
            if (typeof end !== 'number' || !isFinite(end) || end <= 0) return null;
            return { label: "Satoshi's Favor ends", at: end + (Number(s.bonusMinutes) || 0) * 60000 };
        } },
        // Appears automatically once the New Year's gift script is part of the site.
        { id: 'ny-gift', pinned: true, provider: function (w) {
            var g = w.bqNyPeerGift;
            if (!g || typeof g.ENDS_AT_MS !== 'number') return null;
            return { label: "New Year's gift ends " + etDate(g.ENDS_AT_MS), at: g.ENDS_AT_MS };
        } },
        { id: 'raid', provider: function (w) {
            if (!w.document || !w.document.getElementById('raidHomeCountdown')) return null;
            return { label: 'Raid boss ends', at: w._raidActiveEndMs };
        } },
        { id: 'raid-next', provider: function (w) {
            if (!w.document || !w.document.getElementById('raidHomeUpcomingCountdown')) return null;
            return { label: 'Next raid boss arrives', at: w._raidUpcomingStartMs };
        } },
        { id: 'monthly-xp', reset: 'monthly-xp', label: 'Monthly XP reset' },
        { id: 'raffle', reset: 'monthly-raffle', label: 'Orange Ticket raffle' },
        { id: 'raid-monthly', reset: 'raid-boss', label: 'New raid boss' }
    ];

    var dateFmt = null;
    function etDate(ms) {
        try {
            if (!dateFmt) dateFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            return dateFmt.format(new Date(ms)) + ' ET';
        } catch (e) { return ''; }
    }

    function remaining(ms) {
        var s = Math.max(0, Math.ceil(ms / 1000));
        var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
        s = s % 60;
        if (d > 0) return d + 'd ' + h + 'h';
        if (h > 0) return h + 'h ' + m + 'm';
        if (m > 0) return m + 'm ' + s + 's';
        return s + 's';
    }

    var resetCache = {};
    var resetBasis = '';
    function upcoming(events, now, w) {
        var basis = clockBasis();
        var items = [];
        events.forEach(function (e, order) {
            try {
                var v = e;
                if (e.reset) {
                    var R = w.ResetReminders;
                    var def = R && R.BY_ID && R.BY_ID[e.reset];
                    if (!def || !def.when) return;
                    if (resetBasis !== basis) { resetCache = {}; resetBasis = basis; }
                var c = resetCache[e.reset];
                    if (!c || c <= now) {
                        c = R.nextReset(def.when, now);
                        resetCache[e.reset] = c;
                    }
                    v = { label: e.label, at: c };
                    if (e.weekday && c) {
                        v.label += ' ' + new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(new Date(c));
                    }
                } else if (e.provider) {
                    v = e.provider(w);
                }
                if (!v || !v.label || typeof v.at !== 'number' || !isFinite(v.at) || v.at <= now) return;
                if (v.startsAt != null && (!(typeof v.startsAt === 'number') || now < v.startsAt)) return;
                items.push({ id: e.id, label: v.label, at: v.at, pinned: !!e.pinned, order: order });
            } catch (err) { /* skip an unavailable event */ }
        });
        function byTime(a, b) { return a.at - b.at || a.order - b.order; }
        items.sort(function (a, b) { return (Number(b.pinned) - Number(a.pinned)) || byTime(a, b); });
        return items.slice(0, MAX_ITEMS).sort(byTime);
    }

    // HTTP Date has one-second precision. Use the midpoint of the round trip.
    function serverSample(response, sent, received) {
        if (!response || !response.ok) throw new Error('time request failed');
        var date = Date.parse(response.headers.get('Date') || '');
        if (!isFinite(date)) throw new Error('no server date');
        var age = Number(response.headers.get('Age') || 0);
        if (!isFinite(age) || age < 0) age = 0;
        var rtt = Math.max(0, received - sent);
        // The header drops fractional seconds, so add half a second on average.
        return date + 500 + age * 1000 + rtt / 2;
    }

    var clockBasis = function () { return 'device'; };

    var api = { add: addEvent, EVENTS: EVENTS, upcoming: upcoming, remaining: remaining, serverSample: serverSample };
    function addEvent(e) {
        if (!e || !e.id) return false;
        for (var i = 0; i < EVENTS.length; i++) {
            if (EVENTS[i].id === e.id) { EVENTS[i] = e; refresh(); return true; }
        }
        EVENTS.push(e);
        refresh();
        return true;
    }
    var render = null;
    function refresh() { if (render) render(); }
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.bqHomeClock = api;

    var doc = root.document;
    if (!doc) return;

    var CSS =
        "#homeOddsLinkRow.bq-has-clock{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:4px 8px;width:100%;max-width:100%;min-width:0;margin:8px 0 0;padding:8px 0 0;border-top:1px solid var(--border,#334155);box-sizing:border-box;text-align:left;color:var(--text-muted,#94a3b8);font-size:.72rem;line-height:1.35;}" +
        "#homeOddsLinkRow .bqc-inner{display:contents;}" +
        "#homeOddsLinkRow .bqc-clocks{display:flex;flex:0 0 100%;flex-direction:column;align-items:flex-start;gap:2px;max-width:100%;min-width:0;font-variant-numeric:tabular-nums;order:0;}" +
        "#homeOddsLinkRow .bqc-clock{display:inline-block;max-width:100%;overflow-wrap:anywhere;}" +
        "#homeOddsLinkRow .bqc-clock time{color:var(--text,#e2e8f0);font-weight:600;}" +
        "#homeOddsLinkRow .bqc-list{display:flex;flex:0 0 100%;flex-direction:column;align-items:stretch;gap:3px;max-width:100%;min-width:0;box-sizing:border-box;padding:0;order:1;}" +
        "#homeOddsLinkRow .bqc-list[hidden]{display:none;}" +
        "#homeOddsLinkRow .bqc-item{display:flex;align-items:center;min-height:22px;padding:2px 6px;border:1px solid var(--border,#334155);border-radius:8px;color:var(--text,#e2e8f0);font-size:.69rem;font-weight:500;line-height:1.25;white-space:normal;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;text-decoration:none;box-sizing:border-box;max-width:100%;}" +
        "#homeOddsLinkRow #homeOddsLink{order:2;font-size:.75rem;min-height:26px;max-width:100%;}" +
        "#homeOddsLinkRow a.bqc-item:focus-visible,#homeOddsLinkRow .bqc-list:focus-visible{outline:2px solid var(--accent,#f7931a);outline-offset:2px;}" +
        "#bqRailBtcCard.bqc-center{width:100%;max-width:100%;box-sizing:border-box;flex:0 0 auto;margin:0 0 12px;padding:10px 12px;text-align:left;color:var(--text,#e2e8f0);}" +
        "#bqRailBtcCard.bqc-center > h3{display:none;}" +
        "#bqRailBtcCard.bqc-center #bqRailBtc{display:grid;grid-template-columns:1fr 1fr;gap:6px;}" +
        "#bqRailBtcCard.bqc-center #bqRailBtc > div{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px;padding:5px 8px;}" +
        "#bqRailBtcCard.bqc-center #bqRailBtc strong{font-size:.9rem!important;}" +
        "#bqRailBtcCard.bqc-center #homeOddsLinkRow{justify-content:flex-start;margin-top:6px;padding-top:6px;}" +
        "#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-clocks{flex:1 1 320px;flex-direction:row;flex-wrap:wrap;gap:2px 12px;}" +
        "#bqRailBtcCard.bqc-center #homeOddsLinkRow #homeOddsLink{order:1;margin-left:auto;}" +
        "#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-list{order:2;flex-direction:row;align-items:center;gap:6px;flex-wrap:wrap;padding-top:3px;}" +
        "#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-item{white-space:nowrap;padding:2px 8px;border-radius:999px;}" +
        "@media(min-width:1280px){" +
        "html:not(.bq-rails-off) #home:not(.bq-rails-off) #bqRailRight{overflow-y:auto;}" +
        "html:not(.bq-rails-off) #home:not(.bq-rails-off) #bqRailRight>*{flex-shrink:0;}" +
        "html:not(.bq-rails-off) #home:not(.bq-rails-off) #bqRailRight>.bq-rail-fill{min-height:auto;}" +
        "html:not(.bq-rails-off) #home:not(.bq-rails-off) #bqRailRight>.bq-rail-fill #bqRailTop{flex:0 0 auto;overflow:visible;}" +
        "}" +
        "@media(max-width:640px){#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-clocks{flex-basis:100%;font-size:.7rem;gap:2px 10px;}#bqRailBtcCard.bqc-center #homeOddsLinkRow #homeOddsLink{margin-left:0;}#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-list{justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin;padding:3px 1px 4px;-webkit-overflow-scrolling:touch;}#bqRailBtcCard.bqc-center #homeOddsLinkRow .bqc-item{flex:0 0 auto;}}";

    function start() {
        var row = doc.getElementById('homeOddsLinkRow');
        if (!row || doc.getElementById('bqHomeClock')) return;

        var style = doc.createElement('style');
        style.id = 'bqHomeClockStyle';
        style.textContent = CSS;
        doc.head.appendChild(style);

        var inner = doc.createElement('span');
        inner.id = 'bqHomeClock';
        inner.className = 'bqc-inner';
        var clocks = doc.createElement('span');
        clocks.className = 'bqc-clocks';

        function clock(label, id) {
            var el = doc.createElement('span');
            el.className = 'bqc-clock';
            el.appendChild(doc.createTextNode(label + ' '));
            var t = doc.createElement('time');
            t.id = id;
            el.appendChild(t);
            clocks.appendChild(el);
            return t;
        }
        var serverEl = clock('Server time', 'bqServerTime');
        var localEl = clock('Your time', 'bqLocalTime');
        var list = doc.createElement('span');
        list.className = 'bqc-list';
        list.id = 'bqHomeCountdowns';
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', 'Upcoming resets and events');
        list.tabIndex = 0;
        inner.appendChild(clocks);
        inner.appendChild(list);
        row.appendChild(inner);
        row.classList.add('bq-has-clock');

        // One cluster beside the block height. Desktop rails exist only on wide screens;
        // on phones and narrow windows the same Bitcoin card moves into the center column.
        var card = doc.getElementById('bqRailBtcCard');
        var right = doc.getElementById('bqRailRight');
        var anchor = doc.getElementById('bqBitcoinCardHome');
        var railAnchor = doc.getElementById('bqRailAd');
        function paintBtc() {
            if (!card) return;
            var d = root._btcData || {};
            var height = Number(d.height) || 0, price = Number(d.price) || 0;
            if (height > 0 || price > 0) {
                try {
                    if (height > 0) root.localStorage.setItem('btc_last_height', String(height));
                    if (price > 0) root.localStorage.setItem('btc_last_price', String(price));
                } catch (e) {}
            }
            if (!height || !price) {
                try {
                    if (!height) height = parseInt(root.localStorage.getItem('btc_last_height'), 10) || 0;
                    if (!price) price = parseFloat(root.localStorage.getItem('btc_last_price')) || 0;
                } catch (e) {}
            }
            var b = doc.getElementById('bqRailBlock'), p = doc.getElementById('bqRailPrice');
            if (b && height > 0 && b.textContent !== height.toLocaleString()) b.textContent = height.toLocaleString();
            var pt = '$' + Math.round(price).toLocaleString();
            if (p && price > 0 && p.textContent !== pt) p.textContent = pt;
        }
        function place() {
            if (!card || !right || !anchor || !anchor.parentNode) return;
            var home = doc.getElementById('home');
            var rails = root.innerWidth >= 1280 &&
                !doc.documentElement.classList.contains('bq-rails-off') &&
                !(home && home.classList.contains('bq-rails-off'));
            if (rails) {
                // While the fixed Invite pill is showing (signed in), put the Bitcoin card at
                // the top of the right rail so the block height, clocks, countdowns and link
                // start clear of the pill. Otherwise keep the original order, above the ad.
                if (inviteBox()) {
                    if (right.firstElementChild !== card) right.insertBefore(card, right.firstElementChild);
                } else if (card.parentNode !== right || card.nextElementSibling !== (railAnchor && railAnchor.parentNode === right ? railAnchor : null)) {
                    right.insertBefore(card, railAnchor && railAnchor.parentNode === right ? railAnchor : null);
                }

                card.classList.remove('bqc-center');
            } else {
                if (card.parentNode !== anchor.parentNode) anchor.parentNode.insertBefore(card, anchor);
                card.classList.add('bqc-center');
            }
            paintBtc();
            fitRail();
        }

        // The signed-in Invite pill is fixed on the right edge, over the right rail.
        // Keep the rail's cards at full height (CSS above) and add bottom room so the
        // rail can scroll every card, including the clocks and the Timelines link,
        // clear of the pill.
        var fitQueued = false;
        function visibleBox(el) {
            if (!el) return null;
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            var cs = root.getComputedStyle(el);
            if (cs.visibility === 'hidden' || cs.display === 'none') return null;
            return r;
        }
        function inviteBox() {
            var pill = visibleBox(doc.getElementById('invitePill'));
            if (pill) return pill;
            return visibleBox(doc.getElementById('inviteGuestPill'));
        }
        function fitRail() {
            if (!right) return;
            var rr = right.getBoundingClientRect();
            var inRail = card && card.parentNode === right && rr.width > 0 && rr.height > 0;
            var pad = 0;
            if (inRail) {
                var ib = inviteBox();
                if (ib && ib.left < rr.right && ib.right > rr.left && ib.top < rr.bottom && ib.bottom > rr.top) {
                    pad = Math.ceil(rr.bottom - ib.top + 12);
                }
            }
            var want = pad ? pad + 'px' : '';
            if (right.style.paddingBottom !== want) right.style.paddingBottom = want;
            clearInviteBand(inRail ? inviteBox() : null);
        }

        // Bottom padding lets the rail scroll clear of the pill, but the first view can
        // still have a card under it. Put a spacer in front of the first card that runs
        // into the pill's band, so that card and everything after it start below the pill.
        var gapEl = null;
        function clearInviteBand(ib) {
            if (!gapEl) {
                gapEl = doc.getElementById('bqRailInviteGap');
                if (!gapEl) {
                    gapEl = doc.createElement('div');
                    gapEl.id = 'bqRailInviteGap';
                    gapEl.setAttribute('aria-hidden', 'true');
                    gapEl.style.cssText = 'flex:0 0 auto;height:0;display:none;pointer-events:none';
                }
            }
            var kids = [].slice.call(right.children).filter(function (el) { return el !== gapEl; });
            var target = null, shift = 0;
            if (ib && kids.length) {
                var rr = right.getBoundingClientRect();
                if (ib.left < rr.right && ib.right > rr.left) {
                    var gap = parseFloat(root.getComputedStyle(right).rowGap) || 0;
                    var cur = gapEl.parentNode === right && gapEl.style.display !== 'none' ? (gapEl.getBoundingClientRect().height + gap) : 0;
                    var before = gapEl.parentNode === right ? gapEl.nextElementSibling : null;
                    for (var i = 0; i < kids.length; i++) {
                        var k = kids[i];
                        var kr = k.getBoundingClientRect();
                        if (!kr.height) continue;
                        // Position this card would have with no spacer.
                        var after = before && (k === before || !!(before.compareDocumentPosition(k) & 4));
                        var natural = kr.top - (cur && after ? cur : 0);
                        var naturalBottom = kr.bottom - (cur && after ? cur : 0);
                        if (naturalBottom > ib.top - 6 && natural < ib.bottom + 6) {
                            // Only push a card that starts inside or just above the band's top edge
                            // and is not the Bitcoin card (never push the block height down).
                            if (k !== card) {
                                target = k;
                                shift = Math.ceil(ib.bottom + 10 - natural);
                            }
                            break;
                        }
                    }
                }
            }
            if (!target || shift <= 0) {
                if (gapEl.parentNode) gapEl.parentNode.removeChild(gapEl);
                gapEl.style.display = 'none';
                return;
            }
            var gapPx = parseFloat(root.getComputedStyle(right).rowGap) || 0;
            var h = Math.max(0, shift - gapPx);
            if (gapEl.nextElementSibling !== target || gapEl.parentNode !== right) right.insertBefore(gapEl, target);
            gapEl.style.display = 'block';
            if (gapEl.style.height !== h + 'px') gapEl.style.height = h + 'px';
        }
        function queueFit() {
            if (fitQueued) return;
            fitQueued = true;
            root.requestAnimationFrame(function () { fitQueued = false; fitRail(); });
        }
        root.addEventListener('resize', queueFit);
        if (root.MutationObserver) {
            var fitObs = new root.MutationObserver(queueFit);
            var ic = doc.getElementById('inviteCard');
            if (ic) fitObs.observe(ic, { attributes: true, attributeFilter: ['data-state', 'data-show', 'style', 'hidden'] });
            var gp = doc.getElementById('inviteGuestPill');
            if (gp) fitObs.observe(gp, { attributes: true, attributeFilter: ['hidden', 'style'] });
            // Sign-in shows the pill; re-place the Bitcoin card when it appears or goes away.
            var placeObs = new root.MutationObserver(function () { root.requestAnimationFrame(place); });
            if (ic) placeObs.observe(ic, { attributes: true, attributeFilter: ['data-state', 'data-show', 'style', 'hidden'] });
            if (gp) placeObs.observe(gp, { attributes: true, attributeFilter: ['hidden', 'style'] });
            placeObs.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
            fitObs.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
            if (right) fitObs.observe(right, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-active'] });
        }
        root.addEventListener('resize', place);
        if (root.MutationObserver) {
            var observer = new root.MutationObserver(place);
            var filter = { attributes: true, attributeFilter: ['class'] };
            observer.observe(doc.documentElement, filter);
            var homeEl = doc.getElementById('home');
            if (homeEl) observer.observe(homeEl, filter);
        }
        doc.addEventListener('bq:btc-data', paintBtc);
        place();

        var opts = { hour: 'numeric', minute: '2-digit', second: '2-digit' };
        var serverFmt = null, localFmt = null;
        try {
            serverFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: opts.hour, minute: opts.minute, second: opts.second });
            localFmt = new Intl.DateTimeFormat('en-US', { hour: opts.hour, minute: opts.minute, second: opts.second, timeZoneName: 'short' });
        } catch (e) {}

        var state = 'pending', offset = 0, timer = null, lastMinute = -1, nodes = {};
        clockBasis = function () { return state === 'synced' ? 'server' : 'device'; };

        function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

        render = function () {
            paintBtc();
            var device = Date.now();
            var now = state === 'synced' ? device + offset : device;
            var minute = Math.floor(device / 60000);
            if (minute !== lastMinute) {
                lastMinute = minute;
                // Pick up travel or a changed device time zone.
                try {
                    localFmt = new Intl.DateTimeFormat('en-US', { hour: opts.hour, minute: opts.minute, second: opts.second, timeZoneName: 'short' });
                } catch (e) {}
            }
            try {
                if (state === 'pending') {
                    setText(serverEl, '…');
                } else {
                    var st = serverFmt ? serverFmt.format(new Date(now)) : new Date(now).toLocaleTimeString('en-US', { timeZone: 'America/New_York' });
                    setText(serverEl, st + ' ET' + (state === 'fallback' ? ' (estimated)' : ''));
                    serverEl.dateTime = new Date(now).toISOString();
                }
                setText(localEl, localFmt ? localFmt.format(new Date(device)) : new Date(device).toLocaleTimeString());
                localEl.dateTime = new Date(device).toISOString();
            } catch (e) {}

            var items = upcoming(EVENTS, now, root);
            var key = items.map(function (i) { return i.id; }).join('|');
            if (list.getAttribute('data-key') !== key) {
                var scroll = list.scrollLeft;
                list.textContent = '';
                nodes = {};
                items.forEach(function (item) {
                    var a = doc.createElement('a');
                    a.className = 'bqc-item';
                    a.href = '/resets.html';
                    a.setAttribute('data-event', item.id);
                    list.appendChild(a);
                    nodes[item.id] = a;
                });
                list.setAttribute('data-key', key);
                list.scrollLeft = scroll;
            }
            list.hidden = items.length === 0;
            items.forEach(function (item) {
                var a = nodes[item.id];
                setText(a, item.label + ' in ' + remaining(item.at - now));
                var title = etDate(item.at);
                if (a.title !== title) a.title = title;
            });
        };

        function tick() {
            timer = null;
            if (doc.hidden) return;
            render();
            timer = root.setTimeout(tick, 1000 - (Date.now() % 1000) + 10);
        }
        doc.addEventListener('visibilitychange', function () {
            if (doc.hidden) {
                if (timer) root.clearTimeout(timer);
                timer = null;
            } else if (!timer) {
                lastMinute = -1;
                tick();
            }
        });

        tick();

        function fallback() {
            if (state === 'synced') return;
            state = 'fallback';
            serverEl.title = 'Server time is unavailable. Showing Eastern time from your device.';
            render();
        }

        if (typeof root.fetch !== 'function') { fallback(); return; }
        var mono = function () { return root.performance && typeof root.performance.now === 'function' ? root.performance.now() : Date.now(); };
        var ctrl = typeof root.AbortController === 'function' ? new root.AbortController() : null;
        var done = false;
        var timeout = root.setTimeout(function () {
            if (done) return;
            done = true;
            if (ctrl) ctrl.abort();
            fallback();
        }, 5000);
        var sent = mono();
        try {
            var init = { method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'follow' };
            if (ctrl) init.signal = ctrl.signal;
            root.fetch('/robots.txt', init).then(function (response) {
                if (done) return;
                var server = serverSample(response, sent, mono());
                offset = server - Date.now();
                state = 'synced';
                done = true;
                root.clearTimeout(timeout);
                serverEl.title = 'Synchronized with the server. Bitcoin Quest uses Eastern Time.';
                render();
            }).catch(function () {
                if (done) return;
                done = true;
                root.clearTimeout(timeout);
                fallback();
            });
        } catch (e) {
            done = true;
            root.clearTimeout(timeout);
            fallback();
        }
    }

    // The script is deferred. Render as soon as the document is ready so narrow
    // layouts get the Bitcoin card without waiting for every page resource.
    function later() {
        if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true });
        else start();
    }
    later();
})(typeof window !== 'undefined' ? window : globalThis);
