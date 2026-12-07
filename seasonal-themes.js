// Seasonal / event background themes for the Bitcoin Quest homepage.
// Date-gated in America/New_York. Only the Christmas tree is implemented
// today (Dec 1–31). Jan 3 (Genesis block / whitepaper) is reserved in the
// map for a later pass — do not apply it yet.
//
// Christmas theme (behind homepage content):
//  - Inline SVG tree: #F7931A ₿ star, ₿ coins, orange blocks, Lightning bolts,
//    and a tiny Nacho-style deer ornament. No network requests.
//  - Light CSS snow (capped flake count). Off under prefers-reduced-motion.
//    Paused when the tab is hidden. pointer-events: none.
//  - Quiet public-domain Jingle Bells via Web Audio (no audio file). Starts
//    on the first homepage tap, very low gain, loops with a pause, and
//    fades out when leaving home, hiding the tab, or when other media plays.
//  - Countdown to Dec 25, 2026 00:00 ET; Merry Christmas on the 25th;
//    hidden Dec 26–31 (the tree stays).
(function (root) {
    'use strict';

    var TZ = 'America/New_York';
    var STYLE_ID = 'seasonalThemeStyles';
    var ROOT_ID = 'seasonalThemeRoot';
    var SNOW_ID = 'seasonalSnow';
    var COUNT_ID = 'seasonalCountdown';
    var TOGGLE_ID = 'seasonalMelodyToggle';
    var MUTE_KEY = 'bq_seasonal_melody_muted';
    var FLAKE_COUNT = 24;
    var MELODY_GAIN = 0.04;
    var LOOP_GAP_SEC = 5;
    // Dec 25, 2026 00:00 America/New_York is EST (UTC-5).
    var CHRISTMAS_AT = Date.parse('2026-12-25T00:00:00-05:00');
    var MERRY_END = Date.parse('2026-12-26T00:00:00-05:00');

    var THEMES = [
        {
            id: 'bitcoin-christmas',
            name: 'Bitcoin Christmas tree',
            start: { month: 12, day: 1 },
            end: { month: 12, day: 31 },
            timeZone: TZ,
            apply: applyChristmasTree
        },
        {
            // Reserved for a later pass: faint Bitcoin whitepaper behind the
            // homepage on Genesis Block day (January 3). Not implemented.
            id: 'genesis-whitepaper',
            name: 'Genesis Block',
            start: { month: 1, day: 3 },
            end: { month: 1, day: 3 },
            timeZone: TZ,
            apply: null
        }
    ];

    function dateParts(date, timeZone) {
        var parts = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || TZ,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric'
        }).formatToParts(date || new Date());
        var out = { year: 0, month: 0, day: 0 };
        var i, p;
        for (i = 0; i < parts.length; i++) {
            p = parts[i];
            if (p.type === 'year') out.year = +p.value;
            if (p.type === 'month') out.month = +p.value;
            if (p.type === 'day') out.day = +p.value;
        }
        return out;
    }

    function inInclusiveRange(parts, start, end) {
        if (!parts || !start || !end) return false;
        var key = parts.month * 100 + parts.day;
        var a = start.month * 100 + start.day;
        var b = end.month * 100 + end.day;
        if (a <= b) return key >= a && key <= b;
        return key >= a || key <= b;
    }

    function activeTheme(date, themes, timeZone) {
        var list = themes || THEMES;
        var i, t, tz, parts;
        for (i = 0; i < list.length; i++) {
            t = list[i];
            if (!t || typeof t.apply !== 'function') continue;
            tz = t.timeZone || timeZone || TZ;
            parts = dateParts(date, tz);
            if (inInclusiveRange(parts, t.start, t.end)) return t;
        }
        return null;
    }

    function countdownState(date) {
        var now = date ? date.getTime() : Date.now();
        if (now >= MERRY_END) return { mode: 'hidden' };
        if (now >= CHRISTMAS_AT) return { mode: 'merry' };
        var ms = CHRISTMAS_AT - now;
        if (ms < 0) ms = 0;
        var sec = Math.floor(ms / 1000);
        var days = Math.floor(sec / 86400);
        sec -= days * 86400;
        var hours = Math.floor(sec / 3600);
        sec -= hours * 3600;
        var minutes = Math.floor(sec / 60);
        var seconds = sec - minutes * 60;
        return {
            mode: 'countdown',
            days: days,
            hours: hours,
            minutes: minutes,
            seconds: seconds
        };
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function formatCountdown(state) {
        if (!state || state.mode === 'hidden') return '';
        if (state.mode === 'merry') return 'Merry Christmas 🎄₿';
        return '🎄 ' + state.days + 'd ' + pad2(state.hours) + 'h ' + pad2(state.minutes) + 'm ' + pad2(state.seconds) + 's ₿';
    }

    var CSS_TEXT = [
        '.home-page{position:relative;}',
        '.home-page .home-inner{position:relative;z-index:1;}',
        '#' + ROOT_ID + '{',
        'position:absolute;top:0;left:0;right:0;z-index:0;pointer-events:none;',
        'height:100dvh;max-height:100%;',
        'display:none;align-items:center;justify-content:center;',
        'overflow:hidden;contain:paint;user-select:none;',
        '}',
        '.home-page.has-seasonal-theme #' + ROOT_ID + '{display:flex;}',
        '#' + ROOT_ID + ' svg{width:min(92vw,560px);height:auto;max-height:92%;display:block;}',
        '#' + ROOT_ID + '{opacity:0.40;}',
        '[data-theme="light"] #' + ROOT_ID + '{opacity:0.26;}',
        '@keyframes bq-st-twinkle{0%,100%{opacity:.18}50%{opacity:.95}}',
        '#' + ROOT_ID + ' .bq-st-spark{animation:bq-st-twinkle 2.8s ease-in-out infinite;}',
        '#' + ROOT_ID + ' .bq-st-spark-2{animation-delay:.7s;animation-duration:3.4s;}',
        '#' + ROOT_ID + ' .bq-st-spark-3{animation-delay:1.4s;animation-duration:2.4s;}',
        '#' + ROOT_ID + ' .bq-st-spark-4{animation-delay:.3s;animation-duration:3.1s;}',
        '#' + ROOT_ID + ' .bq-st-spark-5{animation-delay:1.9s;animation-duration:2.6s;}',
        '#' + SNOW_ID + '{position:fixed;inset:0;z-index:8;pointer-events:none;overflow:hidden;contain:paint;}',
        '#' + SNOW_ID + ' .bq-st-flake{position:absolute;top:-12px;color:#fff;opacity:.75;line-height:1;',
        'font-size:10px;font-weight:700;animation:bq-st-snow linear infinite;text-shadow:0 0 4px rgba(247,147,26,.35);}',
        '[data-theme="light"] #' + SNOW_ID + ' .bq-st-flake{color:#64748b;opacity:.55;}',
        '@keyframes bq-st-snow{0%{transform:translate3d(0,-10px,0) rotate(0deg);opacity:0}',
        '8%{opacity:.8}92%{opacity:.8}100%{transform:translate3d(var(--bq-st-drift,20px),110vh,0) rotate(360deg);opacity:0}}',
        '#' + SNOW_ID + '.is-paused .bq-st-flake{animation-play-state:paused;}',
        '#' + COUNT_ID + '{',
        'display:inline-block;margin:0 auto 10px;padding:5px 12px;border-radius:999px;',
        'background:#F7931A;color:#3a1f00;font-weight:800;font-size:0.82rem;letter-spacing:.02em;',
        'line-height:1.3;font-family:Segoe UI,system-ui,sans-serif;pointer-events:none;',
        'box-shadow:0 2px 10px rgba(247,147,26,.28);}',
        '#' + COUNT_ID + '[hidden]{display:none!important;}',
        '#' + TOGGLE_ID + '{',
        'position:fixed;right:12px;z-index:200;pointer-events:auto;',
        'bottom:calc(var(--bq-mobile-bar-h, 72px) + env(safe-area-inset-bottom, 0px) + 10px);',
        'width:36px;height:36px;border-radius:50%;border:1px solid rgba(247,147,26,.55);',
        'background:rgba(15,23,42,.82);color:#F7931A;font-size:16px;line-height:1;',
        'display:flex;align-items:center;justify-content:center;cursor:pointer;',
        'box-shadow:0 2px 8px rgba(0,0,0,.28);}',
        '[data-theme="light"] #' + TOGGLE_ID + '{background:rgba(255,255,255,.92);color:#9a4500;border-color:rgba(154,69,0,.4);}',
        '@media (min-width:901px){#' + TOGGLE_ID + '{bottom:16px;right:88px;}}',
        '@media (prefers-reduced-motion:reduce){',
        '#' + ROOT_ID + ' .bq-st-spark{animation:none!important;opacity:.45;}',
        '#' + SNOW_ID + '{display:none!important;}',
        '}',
        '@media (max-width:420px){',
        '#' + ROOT_ID + '{opacity:0.34;}',
        '[data-theme="light"] #' + ROOT_ID + '{opacity:0.22;}',
        '#' + COUNT_ID + '{font-size:0.74rem;padding:4px 10px;margin-bottom:8px;}',
        '}'
    ].join('');

    function ensureStyles(doc) {
        doc = doc || document;
        if (doc.getElementById(STYLE_ID)) return;
        var style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS_TEXT;
        (doc.head || doc.documentElement).appendChild(style);
    }

    function christmasSvg() {
        return [
            '<svg viewBox="0 0 400 520" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">',
            '<defs>',
            '<linearGradient id="bqStTreeA" x1="0" y1="0" x2="0" y2="1">',
            '<stop offset="0%" stop-color="#3c8a4e"/><stop offset="100%" stop-color="#1b4a2c"/>',
            '</linearGradient>',
            '<linearGradient id="bqStTreeB" x1="0" y1="0" x2="0" y2="1">',
            '<stop offset="0%" stop-color="#2f7340"/><stop offset="100%" stop-color="#143321"/>',
            '</linearGradient>',
            '<linearGradient id="bqStTreeC" x1="0" y1="0" x2="0" y2="1">',
            '<stop offset="0%" stop-color="#286338"/><stop offset="100%" stop-color="#0f2a1a"/>',
            '</linearGradient>',
            '<linearGradient id="bqStStar" x1="0" y1="0" x2="0" y2="1">',
            '<stop offset="0%" stop-color="#ffd089"/><stop offset="55%" stop-color="#F7931A"/><stop offset="100%" stop-color="#d97706"/>',
            '</linearGradient>',
            '</defs>',
            '<rect x="186" y="428" width="28" height="62" rx="4" fill="#5a3a1c"/>',
            '<rect x="190" y="432" width="8" height="54" rx="2" fill="#7a5228" opacity=".45"/>',
            '<polygon points="200,78 78,214 322,214" fill="url(#bqStTreeA)"/>',
            '<polygon points="200,148 58,318 342,318" fill="url(#bqStTreeB)"/>',
            '<polygon points="200,238 48,430 352,430" fill="url(#bqStTreeC)"/>',
            '<polyline points="200,78 78,214" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".35" stroke-linecap="round"/>',
            '<polyline points="200,148 58,318" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".28" stroke-linecap="round"/>',
            '<polyline points="200,238 48,430" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".22" stroke-linecap="round"/>',
            '<path d="M118,200 C160,178 240,226 286,198" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".7" stroke-dasharray="7 5"/>',
            '<path d="M102,292 C160,262 248,322 304,286" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".65" stroke-dasharray="7 5"/>',
            '<path d="M96,372 C168,340 250,404 312,366" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".6" stroke-dasharray="7 5"/>',
            coin(150, 176, 12),
            coin(252, 184, 11),
            coin(168, 266, 12),
            coin(248, 252, 11),
            coin(130, 346, 12),
            coin(276, 338, 11),
            coin(200, 388, 12),
            block(200, 166, 16),
            block(122, 246, 15),
            block(286, 228, 15),
            block(200, 310, 16),
            bolt(214, 214, 1),
            bolt(108, 300, 0.95),
            bolt(300, 308, 1),
            bolt(156, 420, 0.9),
            bolt(250, 400, 0.95),
            nacho(78, 400, 1),
            nacho(322, 396, 1),
            '<g transform="translate(200,62)">',
            '<polygon points="0.00,-26.00 6.47,-8.90 24.73,-8.03 10.46,3.40 15.28,21.03 0.00,11.00 -15.28,21.03 -10.46,3.40 -24.73,-8.03 -6.47,-8.90" fill="url(#bqStStar)" stroke="#f59e0b" stroke-width="1.2" stroke-linejoin="round"/>',
            '<circle cx="0" cy="0" r="9.5" fill="#3a1f00" opacity=".15"/>',
            '<text x="0" y="5" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="800" font-size="15" fill="#3a1f00">₿</text>',
            '</g>',
            '<circle class="bq-st-spark bq-st-spark-1" cx="200" cy="28" r="3.2" fill="#F7931A"/>',
            '<circle class="bq-st-spark bq-st-spark-2" cx="86" cy="210" r="2.4" fill="#ffd089"/>',
            '<circle class="bq-st-spark bq-st-spark-3" cx="318" cy="214" r="2.4" fill="#ffd089"/>',
            '<circle class="bq-st-spark bq-st-spark-4" cx="64" cy="318" r="2.2" fill="#F7931A"/>',
            '<circle class="bq-st-spark bq-st-spark-5" cx="336" cy="318" r="2.2" fill="#F7931A"/>',
            '<circle class="bq-st-spark bq-st-spark-2" cx="52" cy="428" r="2.6" fill="#ffd089"/>',
            '<circle class="bq-st-spark bq-st-spark-3" cx="348" cy="428" r="2.6" fill="#ffd089"/>',
            '<circle class="bq-st-spark bq-st-spark-4" cx="200" cy="116" r="2" fill="#fff6d8"/>',
            '</svg>'
        ].join('');
    }

    function coin(cx, cy, r) {
        return [
            '<g transform="translate(', cx, ',', cy, ')">',
            '<circle r="', r, '" fill="#F7931A" stroke="#b45309" stroke-width="1.2"/>',
            '<circle r="', (r * 0.72).toFixed(1), '" fill="none" stroke="#7a4a00" stroke-width="0.8" opacity=".55"/>',
            '<text x="0" y="', (r * 0.4).toFixed(1), '" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="800" font-size="', Math.max(10, r + 2), '" fill="#3a1f00">₿</text>',
            '</g>'
        ].join('');
    }

    function block(cx, cy, s) {
        var h = Math.round(s * 0.72);
        var x = -s / 2, y = -h / 2;
        return [
            '<g transform="translate(', cx, ',', cy, ')">',
            '<rect x="', x, '" y="', y, '" width="', s, '" height="', h, '" rx="2.5" fill="#F7931A" stroke="#9a4500" stroke-width="1.1"/>',
            '<path d="M', (x + 2.5).toFixed(1), ',', (y + h * 0.35).toFixed(1), ' h', (s - 5).toFixed(1),
            ' M', (x + 2.5).toFixed(1), ',', (y + h * 0.58).toFixed(1), ' h', (s - 7).toFixed(1),
            ' M', (x + 2.5).toFixed(1), ',', (y + h * 0.78).toFixed(1), ' h', (s - 9).toFixed(1), '"',
            ' stroke="#3a1f00" stroke-width="0.9" opacity=".8" stroke-linecap="round"/>',
            '</g>'
        ].join('');
    }

    function bolt(cx, cy, scale) {
        var s = scale || 1;
        return [
            '<g transform="translate(', cx, ',', cy, ') scale(', s, ')">',
            '<path d="M3.5,-10 L-3,0.5 L1,0.5 L-3.5,10 L4.2,-1.2 L0.2,-1.2 Z" fill="#F7931A" stroke="#9a4500" stroke-width="0.8" stroke-linejoin="round"/>',
            '</g>'
        ].join('');
    }

    // Tiny Nacho-style deer head. Inline, no image request.
    function nacho(cx, cy, scale) {
        var s = (scale || 1) * 1.15;
        return [
            '<g transform="translate(', cx, ',', cy, ') scale(', s, ')">',
            '<path d="M-6,-10 L-8,-16 M-6,-10 L-4,-16 M6,-10 L4,-16 M6,-10 L8,-16" fill="none" stroke="#8B4513" stroke-width="1.3" stroke-linecap="round"/>',
            '<ellipse cx="0" cy="-2" rx="8" ry="7.5" fill="#c48a4a" stroke="#8B4513" stroke-width="0.9"/>',
            '<ellipse cx="0" cy="2" rx="4.5" ry="3" fill="#f3d2a8"/>',
            '<circle cx="-2.6" cy="-3.2" r="1.1" fill="#3a1f00"/>',
            '<circle cx="2.6" cy="-3.2" r="1.1" fill="#3a1f00"/>',
            '<text x="0" y="4.2" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="800" font-size="5.5" fill="#F7931A">B</text>',
            '</g>'
        ].join('');
    }

    function snowHtml() {
        // Deterministic positions so the markup stays stable in tests.
        var left = [3, 8, 14, 19, 25, 31, 36, 42, 47, 53, 58, 64, 69, 75, 80, 86, 91, 96, 11, 22, 44, 61, 73, 88];
        var dur = [11, 13, 15, 12, 16, 14, 18, 12, 15, 17, 13, 16, 14, 12, 18, 15, 13, 17, 14, 16, 12, 15, 18, 13];
        var delay = [0, 1.2, 3.4, 0.6, 5, 2.1, 4.3, 1.7, 6.1, 0.3, 2.8, 4.8, 3.1, 5.6, 1.4, 2.5, 0.9, 3.8, 6.5, 4.1, 1.9, 5.2, 0.4, 2.2];
        var drift = [18, -22, 14, -16, 24, -12, 20, -24, 10, 16, -18, 22, -14, 12, -20, 15, -10, 19, -15, 21, -8, 13, -19, 17];
        var glyphs = ['•', '•', '₿', '•', '•', '•', '✦', '•', '₿', '•', '•', '•', '✦', '•', '₿', '•', '•', '•', '•', '✦', '•', '₿', '•', '•'];
        var size = [9, 11, 8, 12, 7, 10, 8, 13, 9, 11, 7, 10, 8, 12, 9, 7, 11, 8, 10, 9, 12, 8, 7, 11];
        var html = ['<div id="', SNOW_ID, '" aria-hidden="true">'];
        var i, n = Math.min(FLAKE_COUNT, left.length);
        for (i = 0; i < n; i++) {
            html.push(
                '<span class="bq-st-flake" style="left:', left[i], '%;font-size:', size[i],
                'px;animation-duration:', dur[i], 's;animation-delay:', delay[i],
                's;--bq-st-drift:', drift[i], 'px">', glyphs[i], '</span>'
            );
        }
        html.push('</div>');
        return html.join('');
    }

    // ---- countdown ----
    var tickTimer = null;
    var homeObserver = null;

    function homeIsVisible(doc) {
        var home = doc && doc.getElementById('home');
        if (!home) return false;
        if (home.classList && typeof home.classList.contains === 'function' && home.classList.contains('hidden')) return false;
        return true;
    }

    function renderCountdown(doc, date) {
        doc = doc || document;
        var el = doc.getElementById(COUNT_ID);
        if (!el) return;
        var state = countdownState(date);
        if (state.mode === 'hidden') {
            el.hidden = true;
            el.textContent = '';
            return;
        }
        el.hidden = false;
        el.textContent = formatCountdown(state);
    }

    function placeCountdown(home, doc) {
        var existing = doc.getElementById(COUNT_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var el = doc.createElement('p');
        el.id = COUNT_ID;
        el.setAttribute('role', 'timer');
        el.setAttribute('aria-live', 'off');
        var title = home.querySelector ? home.querySelector('.home-title') : null;
        if (title && title.parentNode) {
            if (title.nextSibling) title.parentNode.insertBefore(el, title.nextSibling);
            else title.parentNode.appendChild(el);
        } else {
            var inner = home.querySelector ? home.querySelector('.home-inner') : null;
            if (inner) inner.insertBefore(el, inner.firstChild);
            else home.appendChild(el);
        }
        renderCountdown(doc);
        return el;
    }

    function stopTick() {
        if (tickTimer) {
            clearInterval(tickTimer);
            tickTimer = null;
        }
    }

    function startTick(doc) {
        stopTick();
        tickTimer = setInterval(function () {
            if (typeof document !== 'undefined' && document.hidden) return;
            renderCountdown(doc);
            if (otherMediaPlaying(doc)) fadeMelody(false);
        }, 1000);
    }

    // ---- snow pause / visibility ----
    function syncVisibility(doc) {
        doc = doc || document;
        var snow = doc.getElementById(SNOW_ID);
        var hidden = !!(typeof document !== 'undefined' && document.hidden) || !homeIsVisible(doc);
        if (snow) {
            if (hidden) snow.classList.add('is-paused');
            else snow.classList.remove('is-paused');
        }
        if (hidden) {
            fadeMelody(false);
            stopTick();
        } else {
            renderCountdown(doc);
            startTick(doc);
        }
    }

    // ---- melody ----
    var audio = {
        ctx: null,
        gain: null,
        timer: null,
        unlocked: false,
        playing: false,
        listenersBound: false
    };

    // Public-domain Jingle Bells, first strain + chorus, mid octave.
    var JINGLE_BELLS = [
        ['E4', 0.5], ['E4', 0.5], ['E4', 1],
        ['E4', 0.5], ['E4', 0.5], ['E4', 1],
        ['E4', 0.5], ['G4', 0.5], ['C4', 0.5], ['D4', 0.5], ['E4', 2],
        ['F4', 0.5], ['F4', 0.5], ['F4', 0.5], ['F4', 0.5],
        ['F4', 0.5], ['E4', 0.5], ['E4', 0.5], ['E4', 0.25], ['E4', 0.25],
        ['E4', 0.5], ['D4', 0.5], ['D4', 0.5], ['E4', 0.5], ['D4', 1], ['G4', 1],
        ['E4', 0.5], ['E4', 0.5], ['E4', 1],
        ['E4', 0.5], ['E4', 0.5], ['E4', 1],
        ['E4', 0.5], ['G4', 0.5], ['C4', 0.5], ['D4', 0.5], ['E4', 2],
        ['F4', 0.5], ['F4', 0.5], ['F4', 0.5], ['F4', 0.5],
        ['F4', 0.5], ['E4', 0.5], ['E4', 0.5], ['E4', 0.25], ['E4', 0.25],
        ['G4', 0.5], ['G4', 0.5], ['F4', 0.5], ['D4', 0.5], ['C4', 2]
    ];
    var NOTE_HZ = {
        C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.00,
        C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, G5: 783.99
    };
    var BEAT = 0.28;

    function appAudioOff() {
        try {
            if (typeof window !== 'undefined' && window.audioEnabled === false) return true;
            if (typeof localStorage !== 'undefined' && localStorage.getItem('btc_audio') === 'false') return true;
        } catch (e) { /* private mode */ }
        return false;
    }

    function melodyMuted() {
        if (appAudioOff()) return true;
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem(MUTE_KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    function setMelodyMuted(on) {
        try {
            if (typeof localStorage !== 'undefined') localStorage.setItem(MUTE_KEY, on ? '1' : '0');
        } catch (e) { /* private mode */ }
        paintToggle(typeof document !== 'undefined' ? document : null);
        if (on) fadeMelody(false);
        else if (audio.unlocked) startMelody();
    }

    function otherMediaPlaying(doc) {
        doc = doc || (typeof document !== 'undefined' ? document : null);
        if (!doc || !doc.querySelectorAll) return false;
        var nodes = doc.querySelectorAll('audio, video');
        var i, n;
        for (i = 0; i < nodes.length; i++) {
            n = nodes[i];
            if (n && n.paused === false && n.ended === false && (n.currentTime || 0) > 0) return true;
        }
        if (typeof window !== 'undefined') {
            if (window._beatsPlaying || window._tctvPlaying || window._bqMediaPlaying) return true;
        }
        return false;
    }

    function paintToggle(doc) {
        if (!doc) return;
        var btn = doc.getElementById(TOGGLE_ID);
        if (!btn) return;
        var muted = melodyMuted();
        btn.textContent = muted ? '🔕' : '🔔';
        btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
        btn.setAttribute('aria-label', muted ? 'Unmute Christmas melody' : 'Mute Christmas melody');
        btn.title = muted ? 'Unmute Christmas melody' : 'Mute Christmas melody';
    }

    function placeToggle(home, doc) {
        var existing = doc.getElementById(TOGGLE_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var btn = doc.createElement('button');
        btn.id = TOGGLE_ID;
        btn.type = 'button';
        if (btn.addEventListener) {
            btn.addEventListener('click', function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                audio.unlocked = true;
                setMelodyMuted(!melodyMuted());
            });
        }
        home.appendChild(btn);
        paintToggle(doc);
        return btn;
    }

    function ensureAudio() {
        if (audio.ctx) return audio.ctx;
        var AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
        if (!AC) return null;
        audio.ctx = new AC();
        audio.gain = audio.ctx.createGain();
        audio.gain.gain.value = 0.0001;
        audio.gain.connect(audio.ctx.destination);
        return audio.ctx;
    }

    function scheduleLoop(at) {
        var ctx = audio.ctx;
        if (!ctx || !audio.gain) return 0;
        var t = at;
        var i, note, freq, dur, osc, osc2, g;
        for (i = 0; i < JINGLE_BELLS.length; i++) {
            note = JINGLE_BELLS[i];
            freq = NOTE_HZ[note[0]];
            dur = note[1] * BEAT;
            if (freq) {
                osc = ctx.createOscillator();
                osc2 = ctx.createOscillator();
                g = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.value = freq;
                osc2.type = 'triangle';
                osc2.frequency.value = freq * 2.01;
                g.gain.setValueAtTime(0.0001, t);
                g.gain.exponentialRampToValueAtTime(0.7, t + 0.018);
                g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.12, dur * 0.98));
                osc.connect(g);
                osc2.connect(g);
                g.connect(audio.gain);
                osc.start(t);
                osc2.start(t);
                osc.stop(t + dur + 0.08);
                osc2.stop(t + dur + 0.08);
            }
            t += dur;
        }
        return t;
    }

    function fadeMelody(on) {
        if (!audio.ctx || !audio.gain) {
            audio.playing = false;
            return;
        }
        var ctx = audio.ctx;
        var now = ctx.currentTime;
        audio.gain.gain.cancelScheduledValues(now);
        if (on) {
            audio.gain.gain.setValueAtTime(Math.max(audio.gain.gain.value, 0.0001), now);
            audio.gain.gain.linearRampToValueAtTime(MELODY_GAIN, now + 1.2);
            audio.playing = true;
        } else {
            audio.gain.gain.setValueAtTime(Math.max(audio.gain.gain.value, 0.0001), now);
            audio.gain.gain.linearRampToValueAtTime(0.0001, now + 0.6);
            audio.playing = false;
            if (audio.timer) {
                clearTimeout(audio.timer);
                audio.timer = null;
            }
        }
    }

    function queueLoop() {
        if (!audio.ctx || !audio.playing || melodyMuted()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!homeIsVisible(typeof document !== 'undefined' ? document : null)) return;
        if (otherMediaPlaying()) {
            fadeMelody(false);
            return;
        }
        var end = scheduleLoop(audio.ctx.currentTime + 0.05);
        var waitMs = Math.max(200, (end - audio.ctx.currentTime + LOOP_GAP_SEC) * 1000);
        audio.timer = setTimeout(queueLoop, waitMs);
    }

    function startMelody() {
        if (melodyMuted() || otherMediaPlaying()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!homeIsVisible(typeof document !== 'undefined' ? document : null)) return;
        if (!ensureAudio()) return;
        if (audio.ctx.state === 'suspended' && audio.ctx.resume) audio.ctx.resume();
        if (audio.playing) return;
        fadeMelody(true);
        queueLoop();
    }

    function onFirstGesture() {
        audio.unlocked = true;
        if (homeIsVisible(typeof document !== 'undefined' ? document : null)) startMelody();
    }

    function bindMelodyListeners(doc) {
        if (audio.listenersBound || !doc || !doc.addEventListener) return;
        audio.listenersBound = true;
        doc.addEventListener('pointerdown', onFirstGesture, { passive: true });
        doc.addEventListener('keydown', onFirstGesture);
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility);
            document.addEventListener('play', onMediaPlay, true);
        }
    }

    function unbindMelodyListeners(doc) {
        if (!audio.listenersBound) return;
        audio.listenersBound = false;
        if (doc) {
            doc.removeEventListener('pointerdown', onFirstGesture);
            doc.removeEventListener('keydown', onFirstGesture);
        }
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibility);
            document.removeEventListener('play', onMediaPlay, true);
        }
    }

    function onVisibility() {
        syncVisibility(typeof document !== 'undefined' ? document : null);
    }

    function onMediaPlay(ev) {
        var t = ev && ev.target;
        if (t && (t.tagName === 'AUDIO' || t.tagName === 'VIDEO') && t.id !== TOGGLE_ID) {
            fadeMelody(false);
        }
    }

    function bindHomeObserver(home, doc) {
        if (homeObserver) {
            homeObserver.disconnect();
            homeObserver = null;
        }
        if (!home || typeof MutationObserver === 'undefined') return;
        homeObserver = new MutationObserver(function () {
            syncVisibility(doc);
        });
        homeObserver.observe(home, { attributes: true, attributeFilter: ['class'] });
    }

    function applyChristmasTree(home, doc) {
        doc = doc || document;
        ensureStyles(doc);
        var existing = doc.getElementById(ROOT_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var snowOld = doc.getElementById(SNOW_ID);
        if (snowOld && snowOld.parentNode) snowOld.parentNode.removeChild(snowOld);
        var root = doc.createElement('div');
        root.id = ROOT_ID;
        root.setAttribute('aria-hidden', 'true');
        root.setAttribute('data-seasonal-theme', 'bitcoin-christmas');
        root.innerHTML = christmasSvg();
        home.insertBefore(root, home.firstChild);
        var wrap = doc.createElement('div');
        wrap.innerHTML = snowHtml();
        var snow = wrap.firstChild;
        if (snow) home.appendChild(snow);
        placeCountdown(home, doc);
        placeToggle(home, doc);
        bindMelodyListeners(doc);
        bindHomeObserver(home, doc);
        startTick(doc);
        syncVisibility(doc);
        return root;
    }

    function clearTheme(home, doc) {
        doc = doc || document;
        stopTick();
        fadeMelody(false);
        unbindMelodyListeners(doc);
        if (homeObserver) {
            homeObserver.disconnect();
            homeObserver = null;
        }
        var ids = [ROOT_ID, SNOW_ID, COUNT_ID, TOGGLE_ID];
        var i, el;
        for (i = 0; i < ids.length; i++) {
            el = doc.getElementById(ids[i]);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        if (home && home.classList) home.classList.remove('has-seasonal-theme');
    }

    function boot(date, doc) {
        doc = doc || (typeof document !== 'undefined' ? document : null);
        if (!doc) return null;
        var home = doc.getElementById('home');
        if (!home) return null;
        clearTheme(home, doc);
        var theme = activeTheme(date);
        if (!theme) return null;
        theme.apply(home, doc);
        home.classList.add('has-seasonal-theme');
        return theme.id;
    }

    var api = {
        TZ: TZ,
        THEMES: THEMES,
        CHRISTMAS_AT: CHRISTMAS_AT,
        FLAKE_COUNT: FLAKE_COUNT,
        MELODY_GAIN: MELODY_GAIN,
        MUTE_KEY: MUTE_KEY,
        dateParts: dateParts,
        inInclusiveRange: inInclusiveRange,
        activeTheme: activeTheme,
        countdownState: countdownState,
        formatCountdown: formatCountdown,
        appAudioOff: appAudioOff,
        melodyMuted: melodyMuted,
        applyChristmasTree: applyChristmasTree,
        boot: boot,
        clearTheme: clearTheme
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root && root !== (typeof module !== 'undefined' ? module.exports : null)) {
        root.BQSeasonalThemes = api;
    }
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { boot(); });
        } else {
            boot();
        }
    }
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
