#!/usr/bin/env node
// Genesis Block Day (Jan 3) whitepaper homepage theme.
// Date-gated in America/New_York, ?theme=genesis preview, reduced motion,
// non-blocking background, dark/light contrast rules, badge text, and no
// interference with the Christmas theme or Christmas music.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const themes = require(path.join(root, 'seasonal-themes.js'));
const src = fs.readFileSync(path.join(root, 'seasonal-themes.js'), 'utf8');
const SQ = String.fromCharCode(39);
const DQ = String.fromCharCode(34);

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e.message)); failed++; }
}

// Minimal DOM good enough for boot(): tree structure, ids, classes, attributes.
function makeDoc() {
    const all = [];
    function El(tag) {
        const self = this;
        this.tagName = String(tag || '').toUpperCase();
        this.children = [];
        this.attrs = {};
        this.className = '';
        this.id = '';
        this._html = '';
        this.textContent = '';
        this.parentNode = null;
        this.style = {};
        this.classList = {
            contains: (c) => self.className.split(/\s+/).indexOf(c) >= 0,
            add: (c) => { if (!self.classList.contains(c)) self.className = (self.className + ' ' + c).trim(); },
            remove: (c) => { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(' '); }
        };
        all.push(this);
    }
    Object.defineProperty(El.prototype, 'innerHTML', {
        get() { return this._html; },
        set(v) { this._html = String(v); }
    });
    Object.defineProperty(El.prototype, 'firstChild', { get() { return this.children[0] || null; } });
    Object.defineProperty(El.prototype, 'nextSibling', {
        get() {
            if (!this.parentNode) return null;
            const i = this.parentNode.children.indexOf(this);
            return this.parentNode.children[i + 1] || null;
        }
    });
    El.prototype.setAttribute = function (k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); };
    El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
    El.prototype.appendChild = function (c) {
        if (c.parentNode) c.parentNode.removeChild(c);
        this.children.push(c); c.parentNode = this; return c;
    };
    El.prototype.insertBefore = function (c, ref) {
        if (c.parentNode) c.parentNode.removeChild(c);
        const i = ref ? this.children.indexOf(ref) : -1;
        if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
        c.parentNode = this; return c;
    };
    El.prototype.removeChild = function (c) {
        this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c;
    };
    El.prototype.addEventListener = function () {};
    El.prototype.removeEventListener = function () {};
    function hasClass(e, c) { return e.className.split(/\s+/).indexOf(c) >= 0; }
    El.prototype.querySelector = function (sel) {
        const stack = this.children.slice();
        while (stack.length) {
            const e = stack.shift();
            if (sel[0] === '.' && hasClass(e, sel.slice(1))) return e;
            if (sel[0] === '#' && e.id === sel.slice(1)) return e;
            stack.unshift.apply(stack, e.children);
        }
        return null;
    };
    El.prototype.querySelectorAll = function () { return []; };

    const head = new El('head');
    const home = new El('div'); home.id = 'home'; home.className = 'home-page';
    const inner = new El('div'); inner.className = 'home-inner'; home.appendChild(inner);
    const title = new El('h1'); title.className = 'home-title'; inner.appendChild(title);
    const links = new El('p'); links.className = 'bq-start-links'; inner.appendChild(links);
    const placeholder = new El('div'); placeholder.id = 'seasonalThemeSlot'; inner.appendChild(placeholder);
    const today = new El('section'); today.id = 'todayCard'; inner.appendChild(today);
    const favor = new El('div'); favor.id = 'todayFavorStrip'; today.appendChild(favor);

    return {
        head: head,
        documentElement: head,
        body: home,
        hidden: false,
        getElementById: (id) => all.find((e) => e.id === id && isAttached(e, head, home)) || null,
        createElement: (tag) => new El(tag),
        querySelector: (sel) => (sel === '#home' ? home : home.querySelector(sel)),
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        _home: home,
        _today: today,
        _inner: inner
    };
    function isAttached(e, h, root2) {
        let n = e;
        while (n) { if (n === h || n === root2) return true; n = n.parentNode; }
        return false;
    }
}

function countId(doc, id) {
    let n = 0;
    (function walk(e) { if (e.id === id) n++; (e.children || []).forEach(walk); })(doc._home);
    (function walk(e) { if (e.id === id) n++; (e.children || []).forEach(walk); })(doc.head);
    return n;
}

const d = (iso) => new Date(iso);

test('exports Genesis helpers and the genesis-whitepaper theme is implemented', () => {
    const g = themes.THEMES.find((t) => t.id === 'genesis-whitepaper');
    assert.ok(g);
    assert.strictEqual(typeof g.apply, 'function');
    assert.deepStrictEqual(g.start, { month: 1, day: 3 });
    assert.deepStrictEqual(g.end, { month: 1, day: 3 });
    assert.strictEqual(g.timeZone, 'America/New_York');
    assert.strictEqual(typeof themes.genesisBadgeText, 'function');
    assert.strictEqual(typeof themes.resolveTheme, 'function');
});

test('auto-activates on Jan 3 in America/New_York with exact boundaries (2027)', () => {
    const at = (iso) => { const t = themes.activeTheme(d(iso)); return t ? t.id : null; };
    // Jan 2 11:59 PM ET = Jan 3 04:59 UTC
    assert.strictEqual(at('2027-01-03T04:59:00Z'), null, 'Jan 2 11:59 PM ET inactive');
    // Jan 3 12:00 AM ET = Jan 3 05:00 UTC
    assert.strictEqual(at('2027-01-03T05:00:00Z'), 'genesis-whitepaper', 'Jan 3 12:00 AM ET active');
    // Jan 3 11:59 PM ET = Jan 4 04:59 UTC
    assert.strictEqual(at('2027-01-04T04:59:00Z'), 'genesis-whitepaper', 'Jan 3 11:59 PM ET active');
    // Jan 4 12:00 AM ET = Jan 4 05:00 UTC
    assert.strictEqual(at('2027-01-04T05:00:00Z'), null, 'Jan 4 12:00 AM ET inactive');
});

test('activates every Jan 3, including future years', () => {
    assert.strictEqual(themes.activeTheme(d('2028-01-03T15:00:00Z')).id, 'genesis-whitepaper');
    assert.strictEqual(themes.activeTheme(d('2030-01-03T15:00:00Z')).id, 'genesis-whitepaper');
    assert.strictEqual(themes.activeTheme(d('2027-01-02T15:00:00Z')), null);
    assert.strictEqual(themes.activeTheme(d('2027-01-05T15:00:00Z')), null);
});

test('no collision with Christmas: Dec 1-31 ET stays the Christmas tree', () => {
    for (const iso of ['2026-12-01T05:00:00Z', '2026-12-17T20:00:00Z', '2026-12-25T15:00:00Z', '2027-01-01T04:59:00Z']) {
        assert.strictEqual(themes.activeTheme(d(iso)).id, 'bitcoin-christmas', iso);
    }
    const xmas = themes.THEMES.find((t) => t.id === 'bitcoin-christmas');
    assert.deepStrictEqual(xmas.start, { month: 12, day: 1 });
    assert.deepStrictEqual(xmas.end, { month: 12, day: 31 });
    assert.strictEqual(xmas.apply, themes.applyChristmasTree);
});

test('?theme=genesis previews the theme on non-Jan-3 dates such as Dec 17, 2026', () => {
    assert.strictEqual(themes.resolveTheme(d('2026-12-17T20:00:00Z'), '?theme=genesis').id, 'genesis-whitepaper');
    assert.strictEqual(themes.resolveTheme(d('2026-12-17T20:00:00Z'), '?foo=1&theme=Genesis').id, 'genesis-whitepaper');
    assert.strictEqual(themes.resolveTheme(d('2026-07-04T16:00:00Z'), '?theme=genesis').id, 'genesis-whitepaper');
    // Without the param, normal date gating applies.
    assert.strictEqual(themes.resolveTheme(d('2026-12-17T20:00:00Z'), '').id, 'bitcoin-christmas');
    assert.strictEqual(themes.resolveTheme(d('2026-07-04T16:00:00Z'), ''), null);
    // Other values do not force Genesis.
    assert.strictEqual(themes.resolveTheme(d('2026-07-04T16:00:00Z'), '?theme=other'), null);
    assert.strictEqual(themes.resolveTheme(d('2026-12-17T20:00:00Z'), '?theme=christmas').id, 'bitcoin-christmas');
    assert.strictEqual(themes.previewThemeParam('?a=1&theme=genesis&b=2'), 'genesis');
});

test('boot on Dec 17, 2026 with ?theme=genesis shows Genesis, not the tree or music controls', () => {
    const doc = makeDoc();
    const id = themes.boot(d('2026-12-17T20:00:00Z'), doc, '?theme=genesis');
    assert.strictEqual(id, 'genesis-whitepaper');
    assert.ok(doc.getElementById('genesisWhitepaperBg'), 'whitepaper background');
    assert.ok(doc.getElementById('genesisDayBadge'), 'badge');
    assert.ok(!doc.getElementById('seasonalThemeRoot'), 'no Christmas tree');
    assert.ok(!doc.getElementById('seasonalSnow'), 'no snow');
    assert.ok(!doc.getElementById('seasonalMelodyToggle'), 'no Christmas bell');
    assert.ok(!doc.getElementById('seasonalCountdown'), 'no Christmas countdown');
    assert.ok(doc._home.classList.contains('has-genesis-theme'));
    assert.ok(doc._home.classList.contains('has-seasonal-theme'));
});

test('boot on Jan 3, 2027 activates Genesis without any URL param', () => {
    const doc = makeDoc();
    assert.strictEqual(themes.boot(d('2027-01-03T15:00:00Z'), doc, ''), 'genesis-whitepaper');
    assert.ok(doc.getElementById('genesisWhitepaperBg'));
    assert.strictEqual(doc.getElementById('genesisDayBadge').textContent,
        'Genesis Block Day: Jan 3, 2009 \u2192 Jan 3, 2027 (18th anniversary of the Genesis Block)');
});

test('boot in December without the param keeps the Christmas tree and adds nothing Genesis', () => {
    const doc = makeDoc();
    assert.strictEqual(themes.boot(d('2026-12-17T20:00:00Z'), doc, ''), 'bitcoin-christmas');
    assert.ok(doc.getElementById('seasonalThemeRoot'), 'tree');
    assert.ok(doc.getElementById('seasonalMelodyToggle'), 'bell');
    assert.ok(!doc.getElementById('genesisWhitepaperBg'));
    assert.ok(!doc.getElementById('genesisDayBadge'));
    assert.ok(!doc._home.classList.contains('has-genesis-theme'));
});

test('switching between preview and Christmas leaves no leftovers or duplicate ids', () => {
    const doc = makeDoc();
    themes.boot(d('2026-12-17T20:00:00Z'), doc, '?theme=genesis');
    themes.boot(d('2026-12-17T20:00:00Z'), doc, '?theme=genesis');
    assert.strictEqual(countId(doc, 'genesisWhitepaperBg'), 1);
    assert.strictEqual(countId(doc, 'seasonalThemeSlot'), 1);
    assert.strictEqual(themes.boot(d('2026-12-17T20:00:00Z'), doc, ''), 'bitcoin-christmas');
    assert.ok(!doc.getElementById('genesisWhitepaperBg'), 'Genesis background removed');
    assert.ok(!doc.getElementById('genesisDayBadge'), 'Genesis badge removed');
    assert.ok(!doc._home.classList.contains('has-genesis-theme'));
    assert.ok(doc.getElementById('seasonalThemeRoot'));
    assert.strictEqual(countId(doc, 'seasonalThemeSlot'), 1);
    assert.strictEqual(themes.boot(d('2027-01-10T15:00:00Z'), doc, ''), null);
    assert.ok(!doc.getElementById('seasonalThemeRoot'));
    assert.ok(!doc._home.classList.contains('has-seasonal-theme'));
});

test('off-season boot removes Genesis elements', () => {
    const doc = makeDoc();
    themes.boot(d('2027-01-03T15:00:00Z'), doc, '');
    themes.boot(d('2027-02-01T15:00:00Z'), doc, '');
    assert.ok(!doc.getElementById('genesisWhitepaperBg'));
    assert.ok(!doc.getElementById('genesisDayBadge'));
    assert.ok(!doc._home.classList.contains('has-genesis-theme'));
});

test('background sits behind homepage content, never blocks taps, and is scoped to #home', () => {
    const doc = makeDoc();
    themes.boot(d('2027-01-03T15:00:00Z'), doc, '');
    const bg = doc.getElementById('genesisWhitepaperBg');
    assert.strictEqual(bg.parentNode, doc._home, 'background is a child of #home');
    assert.strictEqual(doc._home.children[0], bg, 'background is the first child of #home');
    assert.strictEqual(bg.getAttribute('aria-hidden'), 'true');
    assert.ok(src.includes(SQ + '#' + SQ + ' + GENESIS_BG_ID + ' + SQ + '{position:absolute;inset:0;z-index:-1;pointer-events:none;'));
    assert.ok(src.includes("#home.' + GENESIS_CLASS + '{position:relative;isolation:isolate;}"));
    // Badge is in the flow above Today, not over it.
    const slot = doc.getElementById('seasonalThemeSlot');
    assert.strictEqual(slot.parentNode, doc._inner);
    assert.ok(doc._inner.children.indexOf(slot) < doc._inner.children.indexOf(doc._today));
    assert.strictEqual(doc.getElementById('genesisDayBadge').parentNode, slot);
});

test('whitepaper layer is inline SVG text with no network requests', () => {
    const doc = makeDoc();
    themes.boot(d('2027-01-03T15:00:00Z'), doc, '');
    const html = doc.getElementById('genesisWhitepaperBg').innerHTML;
    assert.ok(html.startsWith('<svg'));
    assert.ok(html.includes('Bitcoin: A Peer-to-Peer Electronic Cash System'));
    assert.ok(html.includes('Satoshi Nakamoto'));
    assert.ok(html.includes('03/Jan/2009'));
    const urls = src.match(/https?:\/\/[^'"\s]+/g) || [];
    assert.ok(urls.every((u) => u === 'http://www.w3.org/2000/svg'), urls.join(','));
    assert.ok(!/\bsrc=['"]/.test(src));
});

test('dark, light and OLED modes have their own faint whitepaper and badge colors', () => {
    assert.ok(src.includes("'#' + GENESIS_BG_ID + ' text{fill:#f8fafc;}'"), 'dark text fill is light');
    assert.ok(src.includes('GENESIS_BG_ID + ' + SQ + ' text{fill:#1e293b;}' + SQ), 'light text fill is dark');
    assert.ok(src.includes('[data-theme=' + DQ + 'light' + DQ + ']'));
    assert.ok(src.includes("'#' + GENESIS_BADGE_ID + '{',") && src.includes('background:#1c1206;color:#ffd9a3;border:1px solid #F7931A;'));
    assert.ok(src.includes('GENESIS_BADGE_ID + ' + SQ + '{background:#fff4e3;color:#5a2e00;border-color:#c86a00;}' + SQ));
    const m = src.match(/GENESIS_BG_ID \+ ' svg\{[^}]*opacity:\.(\d+);/);
    assert.ok(m && Number('0.' + m[1]) <= 0.15, 'whitepaper stays faint');
});

function lum(hex) {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
test('badge text contrast is strong (WCAG AA or better) in dark and light mode', () => {
    assert.ok(contrast('#ffd9a3', '#1c1206') >= 7, 'dark badge');
    assert.ok(contrast('#5a2e00', '#fff4e3') >= 7, 'light badge');
});

test('prefers-reduced-motion disables any Genesis animation or transition', () => {
    assert.ok(src.includes("'#' + GENESIS_BG_ID + ',#' + GENESIS_BG_ID + ' *,#' + GENESIS_BADGE_ID + '{animation:none!important;transition:none!important;}'"));
    const blocks = src.match(/@media \(prefers-reduced-motion:reduce\)\{[^]*?\}',/g) || [];
    assert.ok(blocks.some((b) => b.includes('GENESIS_BG_ID')), 'Genesis rule is inside a reduced-motion block');
    // The Genesis layer has no animation of its own.
    assert.ok(!/genesis[^{]*\{[^}]*animation:(?!none)/i.test(src.replace(/GENESIS_BG_ID \+ /g, 'genesisWhitepaperBg')));
});

test('badge text: Jan 3, 2009 to Jan 3, 2027, 18th anniversary, no en or em dashes', () => {
    assert.strictEqual(themes.genesisBadgeText(d('2026-12-17T20:00:00Z')),
        'Genesis Block Day: Jan 3, 2009 \u2192 Jan 3, 2027 (18th anniversary of the Genesis Block)');
    assert.strictEqual(themes.genesisBadgeText(d('2027-01-03T15:00:00Z')),
        'Genesis Block Day: Jan 3, 2009 \u2192 Jan 3, 2027 (18th anniversary of the Genesis Block)');
    assert.strictEqual(themes.genesisBadgeText(d('2027-01-02T15:00:00Z')),
        'Genesis Block Day: Jan 3, 2009 \u2192 Jan 3, 2027 (18th anniversary of the Genesis Block)');
    assert.ok(themes.genesisBadgeText(d('2028-01-03T15:00:00Z')).includes('Jan 3, 2028 (19th anniversary'));
    assert.ok(themes.genesisBadgeText(d('2030-01-03T15:00:00Z')).includes('(21st anniversary'));
    assert.ok(themes.genesisBadgeText(d('2031-01-03T15:00:00Z')).includes('(22nd anniversary'));
    assert.ok(themes.genesisBadgeText(d('2032-01-03T15:00:00Z')).includes('(23rd anniversary'));
    assert.ok(!/[\u2013\u2014]/.test(themes.genesisBadgeText(d('2027-01-03T15:00:00Z'))));
});

test('Christmas music code paths are untouched by Genesis', () => {
    assert.strictEqual(themes.MELODY_BPM, 110);
    assert.strictEqual(themes.FLAKE_COUNT, 24);
    assert.strictEqual(typeof themes._testMelody.start, 'function');
    assert.ok(src.includes('JINGLE') || src.includes('Jingle'));
    // Genesis apply never starts, binds or stops the melody itself.
    const g = src.slice(src.indexOf('function applyGenesisWhitepaper'), src.indexOf('function applyChristmasTree'));
    assert.ok(!/Melody|melody|AudioContext/.test(g));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
