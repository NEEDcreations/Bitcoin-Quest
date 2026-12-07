// Seasonal / event background themes for the Bitcoin Quest homepage.
// Date-gated in America/New_York. Only the Christmas tree is implemented
// today (Dec 1–31). Jan 3 (Genesis block / whitepaper) is reserved in the
// map for a later pass — do not apply it yet.
// The layer is decorative only: pointer-events:none, out of document flow,
// no network requests, no layout shift.
(function (root) {
    'use strict';

    var TZ = 'America/New_York';
    var STYLE_ID = 'seasonalThemeStyles';
    var ROOT_ID = 'seasonalThemeRoot';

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
        '@media (prefers-reduced-motion:reduce){',
        '#' + ROOT_ID + ' .bq-st-spark{animation:none!important;opacity:.45;}',
        '}',
        '@media (max-width:420px){',
        '#' + ROOT_ID + '{opacity:0.34;}',
        '[data-theme="light"] #' + ROOT_ID + '{opacity:0.22;}',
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
            /* trunk */
            '<rect x="186" y="428" width="28" height="62" rx="4" fill="#5a3a1c"/>',
            '<rect x="190" y="432" width="8" height="54" rx="2" fill="#7a5228" opacity=".45"/>',
            /* tree layers */
            '<polygon points="200,78 78,214 322,214" fill="url(#bqStTreeA)"/>',
            '<polygon points="200,148 58,318 342,318" fill="url(#bqStTreeB)"/>',
            '<polygon points="200,238 48,430 352,430" fill="url(#bqStTreeC)"/>',
            /* faint orange rim light on the left edge of each layer */
            '<polyline points="200,78 78,214" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".35" stroke-linecap="round"/>',
            '<polyline points="200,148 58,318" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".28" stroke-linecap="round"/>',
            '<polyline points="200,238 48,430" fill="none" stroke="#F7931A" stroke-width="2.2" opacity=".22" stroke-linecap="round"/>',
            /* chain garland */
            '<path d="M118,200 C160,178 240,226 286,198" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".7" stroke-dasharray="7 5"/>',
            '<path d="M102,292 C160,262 248,322 304,286" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".65" stroke-dasharray="7 5"/>',
            '<path d="M96,372 C168,340 250,404 312,366" fill="none" stroke="#F7931A" stroke-width="2.4" stroke-linecap="round" opacity=".6" stroke-dasharray="7 5"/>',
            /* chain link ticks */
            '<g fill="none" stroke="#F7931A" stroke-width="1.6" opacity=".8">',
            '<ellipse cx="130" cy="196" rx="5" ry="3.2" transform="rotate(-18 130 196)"/>',
            '<ellipse cx="168" cy="192" rx="5" ry="3.2" transform="rotate(8 168 192)"/>',
            '<ellipse cx="214" cy="208" rx="5" ry="3.2" transform="rotate(16 214 208)"/>',
            '<ellipse cx="258" cy="204" rx="5" ry="3.2" transform="rotate(-10 258 204)"/>',
            '<ellipse cx="120" cy="286" rx="5" ry="3.2" transform="rotate(-16 120 286)"/>',
            '<ellipse cx="170" cy="276" rx="5" ry="3.2" transform="rotate(10 170 276)"/>',
            '<ellipse cx="228" cy="300" rx="5" ry="3.2" transform="rotate(14 228 300)"/>',
            '<ellipse cx="278" cy="292" rx="5" ry="3.2" transform="rotate(-8 278 292)"/>',
            '<ellipse cx="118" cy="366" rx="5" ry="3.2" transform="rotate(-14 118 366)"/>',
            '<ellipse cx="180" cy="358" rx="5" ry="3.2" transform="rotate(8 180 358)"/>',
            '<ellipse cx="244" cy="384" rx="5" ry="3.2" transform="rotate(12 244 384)"/>',
            '<ellipse cx="292" cy="374" rx="5" ry="3.2" transform="rotate(-10 292 374)"/>',
            '</g>',
            /* coin ornaments */
            coin(150, 178, 11),
            coin(250, 186, 10),
            coin(168, 268, 11),
            coin(246, 254, 10),
            coin(132, 348, 11),
            coin(274, 340, 10),
            coin(200, 390, 11),
            /* block ornaments */
            block(200, 168, 14),
            block(126, 248, 13),
            block(284, 230, 13),
            block(200, 312, 14),
            block(168, 408, 13),
            block(236, 412, 13),
            /* ₿ star */
            '<g transform="translate(200,62)">',
            '<polygon points="0.00,-26.00 6.47,-8.90 24.73,-8.03 10.46,3.40 15.28,21.03 0.00,11.00 -15.28,21.03 -10.46,3.40 -24.73,-8.03 -6.47,-8.90" fill="url(#bqStStar)" stroke="#f59e0b" stroke-width="1.2" stroke-linejoin="round"/>',
            '<circle cx="0" cy="0" r="9.5" fill="#3a1f00" opacity=".15"/>',
            '<text x="0" y="5" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="800" font-size="15" fill="#3a1f00">₿</text>',
            '</g>',
            /* twinkles */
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
            '<circle r="', r, '" fill="#F7931A" stroke="#d97706" stroke-width="1.1"/>',
            '<circle r="', (r * 0.72).toFixed(1), '" fill="none" stroke="#7a4a00" stroke-width="0.7" opacity=".45"/>',
            '<text x="0" y="', (r * 0.38).toFixed(1), '" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="800" font-size="', Math.max(9, r + 1), '" fill="#3a1f00">₿</text>',
            '</g>'
        ].join('');
    }

    function block(cx, cy, s) {
        var h = Math.round(s * 0.7);
        var x = -s / 2, y = -h / 2;
        return [
            '<g transform="translate(', cx, ',', cy, ')">',
            '<rect x="', x, '" y="', y, '" width="', s, '" height="', h, '" rx="2" fill="#1e293b" stroke="#F7931A" stroke-width="1.2"/>',
            '<path d="M', (x + 2).toFixed(1), ',', (y + h * 0.32).toFixed(1), ' h', (s - 4).toFixed(1),
            ' M', (x + 2).toFixed(1), ',', (y + h * 0.55).toFixed(1), ' h', (s - 6).toFixed(1),
            ' M', (x + 2).toFixed(1), ',', (y + h * 0.76).toFixed(1), ' h', (s - 8).toFixed(1), '"',
            ' stroke="#F7931A" stroke-width="0.8" opacity=".85" stroke-linecap="round"/>',
            '</g>'
        ].join('');
    }

    function applyChristmasTree(home, doc) {
        doc = doc || document;
        ensureStyles(doc);
        var existing = doc.getElementById(ROOT_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var root = doc.createElement('div');
        root.id = ROOT_ID;
        root.setAttribute('aria-hidden', 'true');
        root.setAttribute('data-seasonal-theme', 'bitcoin-christmas');
        root.innerHTML = christmasSvg();
        home.insertBefore(root, home.firstChild);
        return root;
    }

    function clearTheme(home, doc) {
        doc = doc || document;
        var existing = doc.getElementById(ROOT_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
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
        dateParts: dateParts,
        inInclusiveRange: inInclusiveRange,
        activeTheme: activeTheme,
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
