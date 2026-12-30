// Seasonal / event background themes for the Bitcoin Quest homepage.
// Date-gated in America/New_York. The Christmas tree runs Dec 1-31, and the
// Genesis Block Day whitepaper theme runs on Jan 3.
//
// Genesis Block Day theme (Jan 3, every year):
//  - Faint typeset Bitcoin whitepaper excerpt (inline SVG, no network) behind
//    the homepage content. z-index -1 inside the isolated #home, so it never
//    covers the daily UI or Satoshi's Favor banner; pointer-events: none.
//  - Compact Genesis Block Day badge in the seasonal slot above Today:
//    "Genesis Block Day: Jan 3, 2009 → Jan 3, <year> (<n>th anniversary of
//    the Genesis Block)". Static, no animation.
//  - ?theme=genesis forces the theme on any date (staging preview). It wins
//    over the Christmas tree in December.
//
// Christmas theme:
//  - Compact inline SVG tree (fully visible, ~140–180px on mobile) in the
//    homepage flow directly above the Satoshi's Favor banner, after the
//    "New here?" links. #F7931A ₿ star, ₿ coins, orange blocks, Lightning
//    bolts, and a tiny Nacho-style deer ornament. No network requests.
//  - Countdown chip and a small 🔔 mute button sit with the tree.
//  - Light CSS snow (capped flake count) stays page-wide. Off under
//    prefers-reduced-motion. Paused when the tab is hidden.
//    pointer-events: none except the mute button.
//  - Quiet public-domain Jingle Bells via Web Audio (no audio file) at
//    110 BPM. Starts on the first homepage tap, very low gain, loops with
//    a pause, and fades out when leaving home, hiding the tab, or when
//    other media plays.
//  - Countdown to Dec 25, 2026 00:00 ET; Merry Christmas on the 25th;
//    hidden Dec 26–31 (the tree stays).
(function (root) {
    'use strict';

    var TZ = 'America/New_York';
    var STYLE_ID = 'seasonalThemeStyles';
    var SLOT_ID = 'seasonalThemeSlot';
    var ROOT_ID = 'seasonalThemeRoot';
    var CONTROLS_ID = 'seasonalThemeControls';
    var SNOW_ID = 'seasonalSnow';
    var GENESIS_BG_ID = 'genesisWhitepaperBg';
    var GENESIS_BADGE_ID = 'genesisDayBadge';
    var GENESIS_CLASS = 'has-genesis-theme';
    var GENESIS_YEAR = 2009;
    var COUNT_ID = 'seasonalCountdown';
    var TOGGLE_ID = 'seasonalMelodyToggle';
    var MUTE_KEY = 'bq_seasonal_melody_muted';
    var FLAKE_COUNT = 24;
    var MELODY_GAIN = 0.04;
    // 110 BPM is a normal Jingle Bells pace (quarter note ≈ 0.545s).
    // The previous ship used BEAT = 0.28s (~214 BPM); the loop rest
    // scales with the new quarter-note length so the pause feels the same.
    var MELODY_BPM = 110;
    var BEAT = 60 / MELODY_BPM;
    var LOOP_GAP_SEC = 5 * (BEAT / 0.28);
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
            // Faint Bitcoin whitepaper behind the homepage on Genesis Block
            // Day (January 3, every year), plus the anniversary badge.
            id: 'genesis-whitepaper',
            name: 'Genesis Block',
            start: { month: 1, day: 3 },
            end: { month: 1, day: 3 },
            timeZone: TZ,
            apply: applyGenesisWhitepaper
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
        return '🎄 Christmas in ' + state.days + 'd ' + state.hours + 'h ' + pad2(state.minutes) + 'm ' + pad2(state.seconds) + 's';
    }

    var CSS_TEXT = [
        '#' + SLOT_ID + '{',
        'position:relative;display:none;flex-direction:column;align-items:center;justify-content:center;',
        'width:100%;margin:4px auto 16px;padding:4px 8px 8px;box-sizing:border-box;',
        'z-index:1;overflow:visible;user-select:none;pointer-events:none;',
        '}',
        '.home-page.has-seasonal-theme #' + SLOT_ID + '{display:flex;}',
        '#' + ROOT_ID + '{',
        'position:relative;display:flex;align-items:flex-end;justify-content:center;',
        'width:100%;height:auto;overflow:visible;pointer-events:none;opacity:1;',
        '}',
        '#' + ROOT_ID + ' svg{display:block;width:auto;height:clamp(140px,42vw,180px);max-width:100%;max-height:180px;overflow:visible;}',
        '@media (min-width:901px){',
        '#' + ROOT_ID + ' svg{height:clamp(160px,16vw,220px);max-height:220px;}',
        '}',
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
        '#' + SNOW_ID + '[hidden]{display:none!important;}',
        '#' + CONTROLS_ID + '{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:6px;',
        'flex-wrap:wrap;pointer-events:none;}',
        '#' + COUNT_ID + '{',
        'display:inline-block;margin:0;padding:5px 12px;border-radius:999px;',
        'background:#F7931A;color:#3a1f00;font-weight:800;font-size:0.82rem;letter-spacing:.02em;',
        'line-height:1.3;font-family:Segoe UI,system-ui,sans-serif;pointer-events:none;',
        'white-space:nowrap;max-width:100%;box-sizing:border-box;',
        'box-shadow:0 2px 10px rgba(247,147,26,.28);}',
        '#' + COUNT_ID + '[hidden]{display:none!important;}',
        '#' + TOGGLE_ID + '{',
        'position:relative;z-index:2;pointer-events:auto;flex:0 0 auto;',
        'width:32px;height:32px;min-width:32px;min-height:32px;box-sizing:border-box;',
        'padding:0;border-radius:50%;border:2px solid #F7931A;',
        'background:#F7931A;color:#3a1f00;font-size:15px;line-height:1;',
        'display:inline-flex;align-items:center;justify-content:center;cursor:pointer;',
        'box-shadow:0 1px 4px rgba(0,0,0,.28);}',
        '[data-theme="light"] #' + TOGGLE_ID + '{background:#F7931A;color:#3a1f00;border-color:#c86a00;}',
        '@media (prefers-reduced-motion:reduce){',
        '#' + ROOT_ID + ' .bq-st-spark{animation:none!important;opacity:.45;}',
        '#' + SNOW_ID + '{display:none!important;}',
        '}',
        '@media (max-width:420px){',
        '#' + COUNT_ID + '{font-size:0.74rem;padding:4px 10px;}',
        '}',
        '@media (max-width:360px){',
        '#' + COUNT_ID + '{font-size:0.66rem;padding:4px 8px;letter-spacing:0;}',
        '}',
        /* Small 603BTC mark. Phones only. Beside the tree in December, and in */
        /* that same spot above Today when the tree is not on the page. */
        '#bqPhoneLogo{display:none;}',
        '@media (max-width:1279px){',
        '#bqPhoneLogo{display:flex;justify-content:center;align-items:center;pointer-events:none;}',
        '#bqPhoneLogo img{display:block;width:72px;height:72px;max-width:72px;object-fit:contain;}',
        '.home-inner > #bqPhoneLogo{width:100%;margin:6px auto 12px;}',
        '#' + SLOT_ID + '{flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:center;column-gap:10px;}',
        '#' + SLOT_ID + ' > #bqPhoneLogo{flex:0 0 72px;width:72px;margin:0;}',
        '#' + SLOT_ID + ' > #' + ROOT_ID + '{flex:0 1 auto;width:auto;}',
        '#' + SLOT_ID + ' > #' + CONTROLS_ID + '{flex:1 0 100%;}',
        '}',
        '@media (min-width:1280px){',
        '#bqPhoneLogo{display:none !important;}',
        '}',
        /* Genesis Block Day (Jan 3): whitepaper layer behind homepage content. */
        '#home.' + GENESIS_CLASS + '{position:relative;isolation:isolate;}',
        '#' + GENESIS_BG_ID + '{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden;',
        'display:flex;justify-content:center;align-items:flex-start;contain:paint;}',
        '#' + GENESIS_BG_ID + ' svg{display:block;width:min(760px,96%);height:auto;margin-top:8px;opacity:.10;}',
        '#' + GENESIS_BG_ID + ' text{fill:#f8fafc;}',
        '[data-theme="light"] #' + GENESIS_BG_ID + ' svg{opacity:.11;}',
        '[data-theme="light"] #' + GENESIS_BG_ID + ' text{fill:#1e293b;}',
        '.oled-theme #' + GENESIS_BG_ID + ' svg{opacity:.09;}',
        '#' + GENESIS_BADGE_ID + '{',
        'display:inline-block;max-width:100%;margin:0;padding:5px 12px;border-radius:999px;box-sizing:border-box;',
        'background:#1c1206;color:#ffd9a3;border:1px solid #F7931A;',
        'font-weight:800;font-size:0.8rem;line-height:1.35;letter-spacing:.01em;',
        'font-family:Segoe UI,system-ui,sans-serif;text-align:center;pointer-events:none;',
        'box-shadow:0 2px 10px rgba(247,147,26,.22);}',
        '[data-theme="light"] #' + GENESIS_BADGE_ID + '{background:#fff4e3;color:#5a2e00;border-color:#c86a00;}',
        '@media (max-width:420px){',
        '#' + GENESIS_BADGE_ID + '{font-size:0.72rem;padding:4px 10px;}',
        '}',
        '@media (prefers-reduced-motion:reduce){',
        '#' + GENESIS_BG_ID + ',#' + GENESIS_BG_ID + ' *,#' + GENESIS_BADGE_ID + '{animation:none!important;transition:none!important;}',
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

    function placeCountdown(parent, doc) {
        var existing = doc.getElementById(COUNT_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var el = doc.createElement('p');
        el.id = COUNT_ID;
        el.setAttribute('role', 'timer');
        el.setAttribute('aria-live', 'off');
        if (parent && parent.appendChild) parent.appendChild(el);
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
            if (otherMediaPlaying(doc)) stopMelody();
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
            // Snow lives on <body> (see applyChristmasTree), so leaving Home no
            // longer hides it with #home. Hide it while Home is not showing.
            snow.hidden = !homeIsVisible(doc);
        }
        if (hidden) {
            stopMelody();
            stopTick();
        } else {
            renderCountdown(doc);
            startTick(doc);
            if (audio.unlocked && !melodyMuted()) startMelody();
        }
    }

    // ---- melody ----
    var audio = {
        ctx: null,
        gain: null,
        timer: null,
        unlocked: false,
        playing: false,
        listenersBound: false,
        nodes: [],
        allNodes: [],
        gen: 0,
        AC: null,
        testDoc: null
    };

    function melodyDoc(doc) {
        return doc || audio.testDoc || (typeof document !== 'undefined' ? document : null);
    }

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
    function appAudioOff() {
        try {
            if (typeof window !== 'undefined' && window.audioEnabled === false) return true;
            if (typeof localStorage !== 'undefined' && localStorage.getItem('btc_audio') === 'false') return true;
        } catch (e) { /* private mode */ }
        return false;
    }

    // Set once the player presses the Christmas bell to unmute while the
    // app-wide sound is off. That press is an explicit request for the
    // Christmas music, so it plays for this page visit without turning the
    // app sound setting back on. A fresh page load follows the app setting.
    var bellOverride = false;

    function melodyMuted() {
        if (appAudioOff() && !bellOverride) return true;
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
        if (on) stopMelody();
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

    function paintToggle(doc, btn) {
        if (!doc) return;
        btn = btn || (doc.getElementById && doc.getElementById(TOGGLE_ID));
        if (!btn) return;
        var muted = melodyMuted();
        btn.textContent = muted ? '🔕' : '🔔';
        btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
        btn.setAttribute('aria-label', muted ? 'Unmute Christmas music' : 'Mute Christmas music');
        btn.title = muted ? 'Unmute Christmas music' : 'Mute Christmas music';
    }

    function placeToggle(parent, doc) {
        var existing = doc.getElementById(TOGGLE_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var btn = doc.createElement('button');
        btn.id = TOGGLE_ID;
        btn.type = 'button';
        if (btn.addEventListener) {
            // Stop the document-level first-tap listener so a first press
            // on the bell starts or mutes once, instead of starting then muting.
            // Also stop the lift events (pointerup/touchend): on iPhone the
            // melody starts on those, and the bell's own click decides.
            ['pointerdown', 'pointerup', 'touchend'].forEach(function (type) {
                btn.addEventListener(type, function (ev) {
                    ev.stopPropagation();
                });
            });
            btn.addEventListener('click', function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                onTogglePress();
            });
        }
        if (parent && parent.appendChild) parent.appendChild(btn);
        paintToggle(doc);
        return btn;
    }

    function onTogglePress() {
        audio.unlocked = true;
        if (melodyMuted()) {
            if (appAudioOff()) bellOverride = true;
            setMelodyMuted(false);
        }
        else if (!audio.playing) startMelody();
        else setMelodyMuted(true);
    }

    function ensureAudio() {
        if (audio.ctx) return audio.ctx;
        var AC = audio.AC || ((typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext));
        if (!AC) return null;
        audio.ctx = new AC();
        audio.gain = audio.ctx.createGain();
        audio.gain.gain.value = 0.0001;
        audio.gain.connect(audio.ctx.destination);
        return audio.ctx;
    }

    function trackNode(node) {
        if (!node) return node;
        audio.nodes.push(node);
        audio.allNodes.push(node);
        return node;
    }

    function stopTrackedNodes() {
        var nodes = audio.nodes || [];
        var i, n, ctxNow;
        ctxNow = audio.ctx ? audio.ctx.currentTime : 0;
        audio.nodes = [];
        for (i = 0; i < nodes.length; i++) {
            n = nodes[i];
            try {
                if (n && n.stop) n.stop(ctxNow);
            } catch (e) {
                try { if (n && n.stop) n.stop(); } catch (e2) { /* already stopped */ }
            }
            try { if (n && n.disconnect) n.disconnect(); } catch (e) { /* ignore */ }
            if (n) n._bqStopped = true;
        }
    }

    function clearMelodyScheduler() {
        audio.gen += 1;
        if (audio.timer) {
            clearTimeout(audio.timer);
            audio.timer = null;
        }
        stopTrackedNodes();
    }

    function stopMelody() {
        clearMelodyScheduler();
        if (audio.ctx && audio.gain) {
            var now = audio.ctx.currentTime;
            audio.gain.gain.cancelScheduledValues(now);
            try {
                audio.gain.gain.setValueAtTime(0.0001, now);
            } catch (e) {
                audio.gain.gain.value = 0.0001;
            }
        }
        audio.playing = false;
    }

    function liveNodeCount() {
        var n = 0, i, node;
        for (i = 0; i < (audio.nodes || []).length; i++) {
            node = audio.nodes[i];
            if (node && !node._bqStopped) n += 1;
        }
        return n;
    }

    function stoppedNodeCount() {
        var n = 0, i, node;
        for (i = 0; i < (audio.allNodes || []).length; i++) {
            node = audio.allNodes[i];
            if (node && node._bqStopped) n += 1;
        }
        return n;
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
                trackNode(osc);
                trackNode(osc2);
                trackNode(g);
            }
            t += dur;
        }
        return t;
    }

    function fadeMelody(on) {
        if (!on) {
            stopMelody();
            return;
        }
        if (!audio.ctx || !audio.gain) {
            audio.playing = false;
            return;
        }
        var ctx = audio.ctx;
        var now = ctx.currentTime;
        audio.gain.gain.cancelScheduledValues(now);
        audio.gain.gain.setValueAtTime(Math.max(audio.gain.gain.value, 0.0001), now);
        audio.gain.gain.linearRampToValueAtTime(MELODY_GAIN, now + 1.2);
        audio.playing = true;
    }

    function queueLoop() {
        if (!audio.ctx || !audio.playing || melodyMuted()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!homeIsVisible(melodyDoc())) return;
        if (otherMediaPlaying(melodyDoc())) {
            stopMelody();
            return;
        }
        var gen = audio.gen;
        if (audio.timer) {
            clearTimeout(audio.timer);
            audio.timer = null;
        }
        var end = scheduleLoop(audio.ctx.currentTime + 0.05);
        var waitMs = Math.max(200, (end - audio.ctx.currentTime + LOOP_GAP_SEC) * 1000);
        audio.timer = setTimeout(function () {
            if (gen !== audio.gen) return;
            audio.timer = null;
            queueLoop();
        }, waitMs);
    }

    function startMelody() {
        if (melodyMuted() || otherMediaPlaying(melodyDoc())) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!homeIsVisible(melodyDoc())) return;
        if (!ensureAudio()) return;
        // iOS also uses the non-standard 'interrupted' state.
        if (audio.ctx.state !== 'running' && audio.ctx.state !== 'closed' && audio.ctx.resume) {
            try {
                var rp = audio.ctx.resume();
                if (rp && rp.catch) rp.catch(function () { /* blocked until a gesture */ });
            } catch (e) { /* ignore */ }
        }
        // Already running a single loop — do not start another copy.
        if (audio.playing && audio.timer) return;
        stopMelody();
        if (melodyMuted() || otherMediaPlaying(melodyDoc())) return;
        fadeMelody(true);
        queueLoop();
    }

    function onFirstGesture() {
        audio.unlocked = true;
        if (homeIsVisible(typeof document !== 'undefined' ? document : null)) startMelody();
    }

    // iOS Safari gives a touch user activation only when the finger lifts
    // (pointerup / touchend), never on pointerdown / touchstart. A mouse
    // pointerdown does count, so desktop still starts on press.
    var GESTURE_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'keydown'];

    function bindMelodyListeners(doc) {
        if (audio.listenersBound || !doc || !doc.addEventListener) return;
        audio.listenersBound = true;
        for (var gi = 0; gi < GESTURE_EVENTS.length; gi++) {
            doc.addEventListener(GESTURE_EVENTS[gi], onFirstGesture, { passive: true });
        }
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility);
            document.addEventListener('play', onMediaPlay, true);
        }
    }

    function unbindMelodyListeners(doc) {
        if (!audio.listenersBound) return;
        audio.listenersBound = false;
        if (doc) {
            for (var gi = 0; gi < GESTURE_EVENTS.length; gi++) {
                doc.removeEventListener(GESTURE_EVENTS[gi], onFirstGesture);
            }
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
            stopMelody();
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

    var PHONE_LOGO_ID = 'bqPhoneLogo';

    function rescuePhoneLogo(doc) {
        var logo = doc.getElementById ? doc.getElementById(PHONE_LOGO_ID) : null;
        var today = doc.getElementById ? doc.getElementById('todayCard') : null;
        if (!logo || !today || !today.parentNode) return;
        if (logo.parentNode === today.parentNode) return;
        if (logo.parentNode && logo.parentNode.removeChild) logo.parentNode.removeChild(logo);
        today.parentNode.insertBefore(logo, today);
    }

    function ensurePhoneLogo(doc) {
        var today = doc.getElementById ? doc.getElementById('todayCard') : null;
        var logo = doc.getElementById ? doc.getElementById(PHONE_LOGO_ID) : null;
        if (!logo || !today || !today.parentNode) return null;
        if (logo.parentNode === today.parentNode) return logo;
        if (logo.parentNode && logo.parentNode.removeChild) logo.parentNode.removeChild(logo);
        today.parentNode.insertBefore(logo, today);
        return logo;
    }

    function parkPhoneLogo(doc, slot) {
        var logo = doc.getElementById ? doc.getElementById(PHONE_LOGO_ID) : null;
        if (!logo || !slot || !slot.insertBefore) return;
        if (logo.parentNode === slot) return;
        if (logo.parentNode && logo.parentNode.removeChild) logo.parentNode.removeChild(logo);
        slot.insertBefore(logo, slot.firstChild);
    }

    function themeInsertAnchor(home, doc) {
        var today = doc.getElementById ? doc.getElementById('todayCard') : null;
        if (today && today.parentNode) return { parent: today.parentNode, before: today };
        var favor = doc.getElementById ? doc.getElementById('todayFavorStrip') : null;
        if (favor && favor.parentNode) return { parent: favor.parentNode, before: favor };
        var links = home && home.querySelector ? home.querySelector('.bq-start-links') : null;
        if (links && links.parentNode) {
            return { parent: links.parentNode, before: links.nextSibling || null };
        }
        var inner = home && home.querySelector ? home.querySelector('.home-inner') : null;
        if (inner) return { parent: inner, before: null };
        return { parent: home, before: null };
    }


    function ordinal(n) {
        var m100 = n % 100;
        var m10 = n % 10;
        if (m100 >= 11 && m100 <= 13) return n + 'th';
        if (m10 === 1) return n + 'st';
        if (m10 === 2) return n + 'nd';
        if (m10 === 3) return n + 'rd';
        return n + 'th';
    }

    // Year of the Jan 3 the badge talks about: the current year up to and
    // including Jan 3 (ET), otherwise the coming Jan 3.
    function genesisTargetYear(date) {
        var p = dateParts(date, TZ);
        if (p.month === 1 && p.day <= 3) return p.year;
        return p.year + 1;
    }

    function genesisBadgeText(date) {
        var year = genesisTargetYear(date);
        var n = year - GENESIS_YEAR;
        return 'Genesis Block Day: Jan 3, ' + GENESIS_YEAR + ' \u2192 Jan 3, ' + year +
            ' (' + ordinal(n) + ' anniversary of the Genesis Block)';
    }

    function previewThemeParam(search) {
        if (search == null) {
            try {
                search = (typeof location !== 'undefined' && location) ? location.search : '';
            } catch (e) { search = ''; }
        }
        var m = /[?&]theme=([^&#]*)/.exec(String(search || ''));
        if (!m) return '';
        try { return decodeURIComponent(m[1]).toLowerCase(); } catch (e) { return m[1].toLowerCase(); }
    }

    function findTheme(id) {
        var i;
        for (i = 0; i < THEMES.length; i++) {
            if (THEMES[i].id === id && typeof THEMES[i].apply === 'function') return THEMES[i];
        }
        return null;
    }

    // ?theme=genesis previews Genesis Block Day on any date.
    function resolveTheme(date, search) {
        if (previewThemeParam(search) === 'genesis') {
            var g = findTheme('genesis-whitepaper');
            if (g) return g;
        }
        return activeTheme(date);
    }

    function xmlEscape(t) {
        return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    var WHITEPAPER_LINES = [
        ['t', 'Bitcoin: A Peer-to-Peer Electronic Cash System'],
        ['a', 'Satoshi Nakamoto'],
        ['h', 'Abstract'],
        ['p', 'A purely peer-to-peer version of electronic cash would allow online'],
        ['p', 'payments to be sent directly from one party to another without going'],
        ['p', 'through a financial institution. Digital signatures provide part of the'],
        ['p', 'solution, but the main benefits are lost if a trusted third party is still'],
        ['p', 'required to prevent double-spending.'],
        ['h', '1. Introduction'],
        ['p', 'Commerce on the Internet has come to rely almost exclusively on financial'],
        ['p', 'institutions serving as trusted third parties to process electronic payments.'],
        ['h', '2. Transactions'],
        ['p', 'We define an electronic coin as a chain of digital signatures.'],
        ['h', '3. Timestamp Server'],
        ['p', 'The solution we propose begins with a timestamp server.'],
        ['h', '4. Proof-of-Work'],
        ['p', 'To implement a distributed timestamp server on a peer-to-peer basis, we'],
        ['p', 'will need to use a proof-of-work system.'],
        ['h', '5. Network'],
        ['p', '1) New transactions are broadcast to all nodes.'],
        ['h', '11. Calculations'],
        ['p', 'The race between the honest chain and an attacker chain can be'],
        ['p', 'characterized as a Binomial Random Walk.'],
        ['f', 'The Times 03/Jan/2009 Chancellor on brink of second bailout for banks']
    ];

    function genesisWhitepaperSvg() {
        var out = ['<svg viewBox="0 0 760 1040" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMin meet">'];
        out.push('<rect x="20" y="10" width="720" height="1020" rx="6" fill="none" stroke="#F7931A" stroke-width="2" opacity=".5"/>');
        var y = 80;
        var i, kind, text, size, weight, anchor, x, family;
        for (i = 0; i < WHITEPAPER_LINES.length; i++) {
            kind = WHITEPAPER_LINES[i][0];
            text = xmlEscape(WHITEPAPER_LINES[i][1]);
            size = 17; weight = '400'; anchor = 'start'; x = 70;
            family = 'Georgia,Times New Roman,serif';
            if (kind === 't') { size = 30; weight = '700'; anchor = 'middle'; x = 380; y += 10; }
            else if (kind === 'a') { size = 19; anchor = 'middle'; x = 380; y += 14; }
            else if (kind === 'h') { size = 20; weight = '700'; y += 22; }
            else if (kind === 'f') { size = 15; anchor = 'middle'; x = 380; y += 30; family = 'Courier New,monospace'; }
            else { y += 4; }
            out.push('<text x="' + x + '" y="' + y + '" font-family="' + family + '" font-size="' + size +
                '" font-weight="' + weight + '" text-anchor="' + anchor + '">' + text + '</text>');
            y += size + 12;
        }
        out.push('</svg>');
        return out.join('');
    }

    function applyGenesisWhitepaper(home, doc, date) {
        doc = doc || document;
        ensureStyles(doc);
        var stale = doc.getElementById ? doc.getElementById(GENESIS_BG_ID) : null;
        if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
        var bg = doc.createElement('div');
        bg.id = GENESIS_BG_ID;
        bg.setAttribute('aria-hidden', 'true');
        bg.setAttribute('data-seasonal-theme', 'genesis-whitepaper');
        bg.innerHTML = genesisWhitepaperSvg();
        if (home && home.insertBefore) home.insertBefore(bg, home.firstChild || null);
        else if (home && home.appendChild) home.appendChild(bg);

        // Reuse the seasonal slot above Today for the compact badge, so the
        // badge sits in the homepage flow and never covers the daily UI.
        var slot = doc.getElementById ? doc.getElementById(SLOT_ID) : null;
        if (slot && slot.parentNode) slot.parentNode.removeChild(slot);
        slot = doc.createElement('div');
        slot.id = SLOT_ID;
        var badge = doc.createElement('div');
        badge.id = GENESIS_BADGE_ID;
        badge.setAttribute('data-seasonal-theme', 'genesis-whitepaper');
        badge.textContent = genesisBadgeText(date);
        slot.appendChild(badge);
        var anchor = themeInsertAnchor(home, doc);
        if (anchor.parent && anchor.before && anchor.parent.insertBefore) {
            anchor.parent.insertBefore(slot, anchor.before);
        } else if (anchor.parent && anchor.parent.appendChild) {
            anchor.parent.appendChild(slot);
        } else if (home && home.appendChild) {
            home.appendChild(slot);
        }
        if (home && home.classList) home.classList.add(GENESIS_CLASS);
        return bg;
    }

    function applyChristmasTree(home, doc) {
        doc = doc || document;
        rescuePhoneLogo(doc);
        ensureStyles(doc);
        var staleIds = [SLOT_ID, ROOT_ID, CONTROLS_ID, SNOW_ID, COUNT_ID, TOGGLE_ID];
        var s, stale;
        for (s = 0; s < staleIds.length; s++) {
            stale = doc.getElementById ? doc.getElementById(staleIds[s]) : null;
            if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
        }
        var slot = doc.createElement('div');
        slot.id = SLOT_ID;
        var root = doc.createElement('div');
        root.id = ROOT_ID;
        root.setAttribute('aria-hidden', 'true');
        root.setAttribute('data-seasonal-theme', 'bitcoin-christmas');
        root.innerHTML = christmasSvg();
        var controls = doc.createElement('div');
        controls.id = CONTROLS_ID;
        slot.appendChild(root);
        slot.appendChild(controls);
        placeCountdown(controls, doc);
        placeToggle(controls, doc);
        var anchor = themeInsertAnchor(home, doc);
        if (anchor.parent && anchor.before && anchor.parent.insertBefore) {
            anchor.parent.insertBefore(slot, anchor.before);
        } else if (anchor.parent && anchor.parent.appendChild) {
            anchor.parent.appendChild(slot);
        } else if (home && home.appendChild) {
            home.appendChild(slot);
        }
        var wrap = doc.createElement('div');
        wrap.innerHTML = snowHtml();
        var snow = wrap.firstChild;
        // Put snow on <body>, not inside #home. On screens up to 900px wide,
        // index.html sets `main { contain: content }`, which makes <main> the
        // containing block for position:fixed children and clips them. Snow
        // inside #home therefore scrolled away with the page on phones and
        // was cut off once Home scrolled. <body> has no such containment.
        var snowParent = (doc.body && doc.body.appendChild) ? doc.body : home;
        if (snow && snowParent && snowParent.appendChild) snowParent.appendChild(snow);
        paintToggle(doc);
        bindMelodyListeners(doc);
        bindHomeObserver(home, doc);
        startTick(doc);
        syncVisibility(doc);
        ensurePhoneLogo(doc);
        parkPhoneLogo(doc, slot);
        return root;
    }

    function clearTheme(home, doc) {
        doc = doc || document;
        stopTick();
        stopMelody();
        unbindMelodyListeners(doc);
        if (homeObserver) {
            homeObserver.disconnect();
            homeObserver = null;
        }
        rescuePhoneLogo(doc);
        if (home && home.classList) home.classList.remove(GENESIS_CLASS);
        var ids = [SLOT_ID, ROOT_ID, CONTROLS_ID, SNOW_ID, COUNT_ID, TOGGLE_ID, GENESIS_BG_ID, GENESIS_BADGE_ID];
        var i, el;
        for (i = 0; i < ids.length; i++) {
            el = doc.getElementById(ids[i]);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        if (home && home.classList) home.classList.remove('has-seasonal-theme');
    }

    function boot(date, doc, search) {
        doc = doc || (typeof document !== 'undefined' ? document : null);
        if (!doc) return null;
        var home = doc.getElementById('home');
        if (!home) return null;
        clearTheme(home, doc);
        ensureStyles(doc);
        ensurePhoneLogo(doc);
        var theme = resolveTheme(date, search);
        if (!theme) return null;
        theme.apply(home, doc, date || new Date());
        home.classList.add('has-seasonal-theme');
        return theme.id;
    }

    var api = {
        TZ: TZ,
        THEMES: THEMES,
        CHRISTMAS_AT: CHRISTMAS_AT,
        FLAKE_COUNT: FLAKE_COUNT,
        MELODY_GAIN: MELODY_GAIN,
        MELODY_BPM: MELODY_BPM,
        BEAT: BEAT,
        LOOP_GAP_SEC: LOOP_GAP_SEC,
        MUTE_KEY: MUTE_KEY,
        dateParts: dateParts,
        inInclusiveRange: inInclusiveRange,
        activeTheme: activeTheme,
        countdownState: countdownState,
        formatCountdown: formatCountdown,
        appAudioOff: appAudioOff,
        melodyMuted: melodyMuted,
        applyChristmasTree: applyChristmasTree,
        applyGenesisWhitepaper: applyGenesisWhitepaper,
        genesisBadgeText: genesisBadgeText,
        genesisTargetYear: genesisTargetYear,
        previewThemeParam: previewThemeParam,
        resolveTheme: resolveTheme,
        boot: boot,
        clearTheme: clearTheme,
        _testMelody: {
            install: function (opts) {
                opts = opts || {};
                stopMelody();
                audio.ctx = null;
                audio.gain = null;
                audio.timer = null;
                audio.playing = false;
                audio.nodes = [];
                audio.allNodes = [];
                audio.gen = 0;
                audio.AC = opts.AC || null;
                bellOverride = false;
                audio.testDoc = opts.doc || null;
                audio.unlocked = opts.unlocked !== false;
                try { if (typeof localStorage !== 'undefined') localStorage.removeItem(MUTE_KEY); } catch (e) {}
            },
            reset: function () {
                stopMelody();
                audio.ctx = null;
                audio.gain = null;
                audio.nodes = [];
                audio.allNodes = [];
                audio.timer = null;
                audio.playing = false;
                audio.unlocked = false;
                audio.AC = null;
                bellOverride = false;
                audio.testDoc = null;
                try { if (typeof localStorage !== 'undefined') localStorage.removeItem(MUTE_KEY); } catch (e) {}
            },
            start: startMelody,
            stop: stopMelody,
            setMuted: setMelodyMuted,
            press: onTogglePress,
            placeToggle: placeToggle,
            setUnlocked: function (v) { audio.unlocked = !!v; },
            state: function () {
                return {
                    playing: !!audio.playing,
                    schedulers: audio.timer ? 1 : 0,
                    liveNodes: liveNodeCount(),
                    stoppedNodes: stoppedNodeCount(),
                    totalNodes: (audio.allNodes || []).length,
                    gen: audio.gen
                };
            }
        }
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
