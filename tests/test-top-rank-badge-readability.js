// TOP X rank badge readability: chat name spans add a faction outline with text-shadow
// (Cyber Hornets black, Honey Badgers white). text-shadow inherits, so the outline was
// drawn around the dark TOP 10 / TOP 25 / TOP 50 letters and smeared them together.
// ID badge chips and the badge percentile tier chips must reset text-shadow.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('ok ' + name); passed++; } catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; } }

function loadIdBadges() {
    const src = read('utils.js');
    const a = src.indexOf('// ---- ID badges');
    const b = src.indexOf('// ---- end ID badges ----');
    assert.ok(a !== -1 && b > a, 'ID badge helper bounds');
    const ctx = { window: { _idBadgeCache: Object.create(null), _idBadgeInflight: Object.create(null) }, Date, Object, Array, String, isFinite };
    vm.runInNewContext(src.slice(a, b + '// ---- end ID badges ----'.length), ctx);
    ctx.base = vm.runInNewContext(src.slice(a, b) + ';ID_BADGE_CHIP_BASE', ctx);
    return ctx;
}
function lum(hex) {
    const h = hex.replace('#', '');
    const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
function prop(style, name) { const m = style.match(new RegExp('(?:^|;)' + name + ':([^;]+)')); return m ? m[1].trim() : null; }

const ctx = loadIdBadges();
const W = ctx.window;

test('faction name styles still outline the name with text-shadow (the source of the inherited blur)', () => {
    const u = read('utils.js');
    assert.ok(/cyber_hornets[\s\S]{0,120}text-shadow:/.test(u));
    assert.ok(/honey_badgers[\s\S]{0,120}text-shadow:/.test(u));
    assert.ok(read('global-chat.js').includes("_factionStyle || ('color:' + nameColor)"), 'chat name span carries the faction style');
});

test('ID badge chip base resets inherited text-shadow and text stroke', () => {
    assert.strictEqual(prop(ctx.base, 'text-shadow'), 'none');
    assert.strictEqual(prop(ctx.base, '-webkit-text-stroke'), '0');
    assert.ok(!/blur|filter/.test(ctx.base), 'no blur or filter on chips');
});

test('chip base uses crisp spacing: weight 700, letter-spacing 0.03em to 0.05em', () => {
    assert.strictEqual(prop(ctx.base, 'font-weight'), '700');
    const ls = parseFloat(prop(ctx.base, 'letter-spacing'));
    assert.ok(ls >= 0.03 && ls <= 0.05, 'letter-spacing ' + ls);
});

['top10', 'top25', 'top50'].forEach((tag) => {
    test(tag + ' chip HTML carries text-shadow:none and keeps dark ink at 4.5:1 or better', () => {
        const html = W._idBadgeChipsHtml(W._idBadgesFromProfile({ rankTag: tag }));
        assert.ok(html.includes('text-shadow:none'), tag + ' html');
        const c = Array.from(W._idBadgesFromProfile({ rankTag: tag }))[0];
        const ink = prop(c.style, 'color'), fill = prop(c.style, 'background');
        assert.ok(!/text-shadow|stroke|blur/.test(c.style), tag + ' tier style adds no shadow');
        const r = contrast(ink, fill);
        console.log('   ' + c.label + ' ' + ink + ' on ' + fill + ': ' + r.toFixed(2) + ':1');
        assert.ok(r >= 4.5, tag + ' contrast ' + r.toFixed(2));
    });
});

test('role chips (Core Contributor, ADMIN, ...) share the same reset', () => {
    const html = W._idBadgeChipsHtml(W._idBadgesFromProfile({}, { hasCoreContributor: true }));
    assert.ok(html.includes('Core Contributor') && html.includes('text-shadow:none'));
});

test('badge percentile tier chips (TOP 1% / TOP 10% / TOP 20%) reset text-shadow too', () => {
    const r = read('ranking.js');
    const i = r.indexOf('class="bq-badge-pct-tier"');
    assert.ok(i !== -1);
    const seg = r.slice(i, i + 400);
    assert.ok(seg.includes('text-shadow:none'), 'percentile tier chip resets text-shadow');
});

test('shipped bundle.min.js contains the chip reset', () => {
    assert.ok(read('bundle.min.js').includes('text-shadow:none;-webkit-text-stroke:0;letter-spacing:0.04em;'), 'bundle rebuilt');
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
