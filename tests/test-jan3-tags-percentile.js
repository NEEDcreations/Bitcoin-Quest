// Jan 3: TOP 10 rank tag contrast, and badge community percentile rank.
// Contrast checks compute real WCAG ratios from the chip styles in utils.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('OK ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

// ---- color helpers ----
function parseColor(s) {
    s = String(s).trim();
    let m = s.match(/^#([0-9a-f]{6})$/i);
    if (m) { const h = m[1]; return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 }; }
    m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] };
    throw new Error('bad color ' + s);
}
function over(fg, bg) {
    return { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 };
}
function lum(c) {
    const ch = [c.r, c.g, c.b].map(function (v) { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function ratio(a, b) {
    const la = lum(a), lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function styleProp(style, name) {
    const m = String(style).match(new RegExp('(?:^|;)' + name + ':([^;]+)'));
    return m ? m[1].trim() : '';
}
function borderColor(style) {
    const b = styleProp(style, 'border');
    const m = b.match(/(#[0-9a-f]{6}|rgba?\([^)]*\))/i);
    return m ? m[1] : '';
}
function hue(c) {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return 0;
    let h;
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60; return h < 0 ? h + 360 : h;
}
function hueGap(a, b) { const d = Math.abs(hue(a) - hue(b)) % 360; return d > 180 ? 360 - d : d; }

// Page surfaces: dark page, dark side panel, OLED, light page, light side panel.
const SURFACES = { dark: '#020617', 'dark side': '#0f172a', oled: '#000000', light: '#f8fafc', 'light side': '#ffffff' };

function loadIdBadges() {
    const src = read('utils.js');
    const a = src.indexOf('// ---- ID badges');
    const b = src.indexOf('// ---- end ID badges ----');
    assert.ok(a !== -1 && b > a, 'ID badge helper bounds');
    const windowObj = { _idBadgeCache: Object.create(null), _idBadgeInflight: Object.create(null) };
    const ctx = { window: windowObj, Date: Date, Object: Object, Array: Array, String: String, isFinite: isFinite };
    vm.runInNewContext(src.slice(a, b + '// ---- end ID badges ----'.length), ctx);
    return ctx.window;
}
function chip(w, tag) {
    const c = Array.from(w._idBadgesFromProfile({ rankTag: tag }))[0];
    assert.ok(c && c.kind === 'rank', tag + ' chip');
    return { label: c.label, ink: parseColor(styleProp(c.style, 'color')), fill: parseColor(styleProp(c.style, 'background')), border: parseColor(borderColor(c.style)), style: c.style };
}

const W = loadIdBadges();

test('TOP 10 label is at least 4.5:1 against its fill on dark, OLED, and light', () => {
    const c = chip(W, 'top10');
    Object.keys(SURFACES).forEach(function (name) {
        const bg = over(c.fill, parseColor(SURFACES[name]));
        const r = ratio(over(c.ink, bg), bg);
        console.log('   TOP 10 text on ' + name + ': ' + r.toFixed(2) + ':1');
        assert.ok(r >= 4.5, 'TOP 10 text on ' + name + ' is ' + r.toFixed(2));
    });
});

test('TOP 10 chip edge stands out from every page surface (fill or border at least 3:1)', () => {
    const c = chip(W, 'top10');
    Object.keys(SURFACES).forEach(function (name) {
        const s = parseColor(SURFACES[name]);
        const rf = ratio(over(c.fill, s), s), rb = ratio(over(c.border, s), s);
        console.log('   TOP 10 edge on ' + name + ': fill ' + rf.toFixed(2) + ':1, border ' + rb.toFixed(2) + ':1');
        assert.ok(Math.max(rf, rb) >= 3, 'TOP 10 edge on ' + name + ' is ' + Math.max(rf, rb).toFixed(2));
    });
});

test('TOP 10 stays clearly distinct from TOP 25 and TOP 50', () => {
    const t10 = chip(W, 'top10'), t25 = chip(W, 'top25'), t50 = chip(W, 'top50');
    assert.deepStrictEqual([t10.label, t25.label, t50.label], ['TOP 10', 'TOP 25', 'TOP 50']);
    assert.notStrictEqual(t10.style, t25.style);
    assert.notStrictEqual(t10.style, t50.style);
    const h = hue(t10.fill);
    assert.ok(h >= 40 && h <= 60, 'TOP 10 fill stays gold/yellow, hue ' + h.toFixed(0));
    assert.ok(hueGap(t10.fill, t50.fill) >= 15, 'TOP 10 vs TOP 50 hue gap ' + hueGap(t10.fill, t50.fill).toFixed(1));
    assert.ok(ratio(t10.fill, t25.fill) >= 1.2 || hueGap(t10.fill, t25.fill) >= 30, 'TOP 10 vs silver TOP 25');
});

test('TOP 25 and TOP 50 labels still clear 4.5:1', () => {
    ['top25', 'top50'].forEach(function (tag) {
        const c = chip(W, tag);
        Object.keys(SURFACES).forEach(function (name) {
            const bg = over(c.fill, parseColor(SURFACES[name]));
            assert.ok(ratio(over(c.ink, bg), bg) >= 4.5, tag + ' on ' + name);
        });
    });
});

test('TOP 10 chip renders the same style in chat, profiles, and the tag picker (one source)', () => {
    const html = W._idBadgeChipsHtml(W._idBadgesFromProfile({ rankTag: 'top10' }));
    assert.ok(html.indexOf('TOP 10') !== -1);
    assert.ok(html.indexOf(chip(W, 'top10').style) !== -1, 'chip html uses the rank map style');
    const picker = W._shownTagSettingsHtml({ rankTag: 'top10' });
    assert.ok(picker.indexOf(chip(W, 'top10').style) !== -1, 'picker preview uses the same style');
});

// ---- percentile ----
function loadPct() {
    const src = read('ranking.js');
    const a = src.indexOf('// ---- Badge community percentile rank (Jan 3) ----');
    const endMark = '// ---- end Badge community percentile rank ----';
    const b = src.indexOf(endMark);
    assert.ok(a !== -1 && b > a, 'percentile helper bounds');
    const store = {};
    const windowObj = { BADGE_CATALOG: { hidden_one: { hidden: true }, block_42: { hidden: true }, first_channel: { hidden: false } } };
    const ctx = {
        window: windowObj, Date: Date, Object: Object, Array: Array, String: String, Number: Number, Math: Math, JSON: JSON, isFinite: isFinite,
        localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    };
    vm.runInNewContext(src.slice(a, b + endMark.length), ctx);
    return ctx.window;
}
const P = loadPct();
const plain = (x) => JSON.parse(JSON.stringify(x));

// 10 Maxi players: 2 with 0 badges, 3 with 2, 2 with 5, 2 with 9, 1 with 20.
const HIST = { 0: 2, 2: 3, 5: 2, 9: 2, 20: 1 };

test('0 badges hides the percentile and the tier', () => {
    assert.strictEqual(P._badgePctCompute(0, HIST), null);
    assert.strictEqual(P._badgePctCompute(-1, HIST), null);
    assert.strictEqual(P._badgePctRowHtml(null), '');
    assert.strictEqual(P._badgePctPlaceholderHtml({ visibleBadges: [] }, new Set()), '');
    assert.strictEqual(P._badgePctPlaceholderHtml({ visibleBadges: ['hidden_one', 'block_42'] }, new Set()), '', 'only hidden badges counts as 0 public badges');
    assert.ok(P._badgePctPlaceholderHtml({ visibleBadges: ['first_channel'] }, new Set()).indexOf('bqBadgePctSlot') !== -1);
});

test('tied players share the exact same percentile and tier', () => {
    const a = plain(P._badgePctCompute(5, HIST));
    const b = plain(P._badgePctCompute(5, { 20: 1, 9: 2, 5: 2, 2: 3, 0: 2 }));
    assert.deepStrictEqual(a, b);
    // 5 badges: 2 + 3 = 5 of 10 players strictly below = 50th percentile.
    assert.strictEqual(a.percentile, 50);
    const nine1 = plain(P._badgePctCompute(9, HIST)), nine2 = plain(P._badgePctCompute(9, HIST));
    assert.deepStrictEqual(nine1, nine2);
    assert.strictEqual(nine1.percentile, 70);
});

test('percentile is the share of the community strictly below the player', () => {
    assert.strictEqual(P._badgePctCompute(2, HIST).percentile, 20);
    assert.strictEqual(P._badgePctCompute(20, HIST).percentile, 90);
    assert.strictEqual(P._badgePctCompute(21, HIST).percentile, 100);
    assert.strictEqual(P._badgePctCompute(1, HIST).percentile, 20);
});

test('denominator is the Maxi cohort histogram written by the server (2,140+ XP only)', () => {
    const dist = require('../functions/src/badgeDistribution');
    assert.strictEqual(dist.QUALIFIED_MIN_POINTS, 2140);
    assert.strictEqual(dist.isQualifiedPlayer({ points: 2139 }), false);
    assert.strictEqual(dist.isQualifiedPlayer({ points: 2140 }), true);
    const src = read('functions/src/badgeDistribution.js');
    const i = src.indexOf('qualifiedBadgeCountHist[heldKey]');
    assert.ok(i !== -1, 'server writes the histogram');
    const before = src.lastIndexOf('if (qualified) {', i);
    assert.ok(before !== -1 && i - before < 120, 'histogram only counts qualified (2,140+ XP) players');
    assert.ok(src.indexOf('qualifiedBadgeCountHist: qualifiedBadgeCountHist') !== -1, 'histogram is published');
});

test('80 / 90 / 99 tier thresholds', () => {
    const h = {};
    for (let i = 0; i < 100; i++) h[i + 1] = 1; // 100 players holding 1..100 badges
    const tier = (n) => { const r = P._badgePctCompute(n, h); return r.tier ? r.tier.label : null; };
    // player holding k badges has k-1 below: percentile k-1
    assert.strictEqual(P._badgePctCompute(80, h).percentile, 79);
    assert.strictEqual(tier(80), null);
    assert.strictEqual(tier(81), 'TOP 20%');
    assert.strictEqual(tier(90), 'TOP 20%');
    assert.strictEqual(tier(91), 'TOP 10%');
    assert.strictEqual(tier(99), 'TOP 10%');
    assert.strictEqual(tier(100), 'TOP 1%');
    assert.strictEqual(tier(101), 'TOP 1%');
});

test('missing histogram hides the row instead of guessing', () => {
    assert.strictEqual(P._badgePctCompute(5, null), null);
    assert.strictEqual(P._badgePctCompute(5, {}), null);
    assert.strictEqual(P._badgePctCompute(5, []), null);
});

test('row shows the percentile and tier tag, and tier tags clear 4.5:1', () => {
    const h = {};
    for (let i = 0; i < 100; i++) h[i + 1] = 1;
    const html = P._badgePctRowHtml(P._badgePctCompute(100, h));
    assert.ok(html.indexOf('99th percentile') !== -1, html);
    assert.ok(html.indexOf('TOP 1%') !== -1);
    const noTier = P._badgePctRowHtml(P._badgePctCompute(50, h));
    assert.ok(noTier.indexOf('49th percentile') !== -1 && noTier.indexOf('bq-badge-pct-tier') === -1, noTier);
    const styles = html.match(/background:(#[0-9a-f]{6});border:1px solid (#[0-9a-f]{6});color:(#[0-9a-f]{6})/i);
    assert.ok(styles, 'tier chip style');
    Object.keys(SURFACES).forEach(function (name) {
        const bg = over(parseColor(styles[1]), parseColor(SURFACES[name]));
        assert.ok(ratio(parseColor(styles[3]), bg) >= 4.5, 'tier on ' + name);
    });
});

test('public badge count drops hidden badges and duplicates', () => {
    const n = P._badgePctPublicCount({ visibleBadges: ['first_channel', 'quest_1', 'hidden_one'] }, new Set(['quest_1', 'explorer_10', 'block_42']));
    assert.strictEqual(n, 3);
});

test('stats page places the row after Badges Earned and fills it on the data tab', () => {
    const src = read('ranking.js');
    const a = src.indexOf("statRow('Badges Earned'");
    const b = src.indexOf('window._badgePctPlaceholderHtml(currentUser', a);
    assert.ok(a !== -1 && b > a && b - a < 200);
    assert.ok(src.indexOf("if (settingsTab === 'data' && typeof window._badgePctFill === 'function')") !== -1);
});

// Executed check: run the real refresh against a fake db and read the histogram.
function fakeWorld(users, awards, anon) {
    const writes = [];
    const db = {
        collectionGroup: function () {
            const docs = [];
            Object.keys(awards).forEach(function (uid) {
                awards[uid].forEach(function (id) { docs.push({ id: id, ref: { path: 'users/' + uid + '/badge_awards/' + id }, data: function () { return {}; } }); });
            });
            return { get: async function () { return { empty: !docs.length, size: docs.length, docs: docs, forEach: function (fn) { docs.forEach(fn); } }; } };
        },
        collection: function (name) {
            if (name === 'stats') return { doc: function () { return { set: async function (p) { writes.push(p); } }; } };
            const limited = function (cursor, n) {
                return {
                    startAfter: function (d) { return limited(d && d.id, n); },
                    limit: function (m) { return limited(cursor, m); },
                    get: async function () {
                        const ids = Object.keys(users).sort();
                        const start = cursor ? ids.indexOf(cursor) + 1 : 0;
                        const docs = ids.slice(start, start + n).map(function (id) { return { id: id, data: function () { return users[id]; } }; });
                        return { empty: !docs.length, size: docs.length, docs: docs };
                    },
                };
            };
            return { orderBy: function () { return limited(null, 200); } };
        },
    };
    const auth = { getUsers: async function (ids) {
        return { users: ids.map(function (r) { return anon[r.uid] ? { uid: r.uid, providerData: [] } : { uid: r.uid, providerData: [{ providerId: 'google.com' }] }; }), notFound: [] };
    } };
    return { db: db, auth: auth, writes: writes };
}

async function atest(name, fn) {
    try { await fn(); console.log('OK ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

(async function () {
await atest('server histogram counts only 2,140+ XP players, includes Maxi players with 0 badges, skips anon and banned', async () => {
    const dist = require('../functions/src/badgeDistribution');
    const adminSdk = {
        firestore: { FieldPath: { documentId: function () { return '__name__'; } }, FieldValue: { serverTimestamp: function () { return 1; } } },
        auth: function () { throw new Error('no auth'); },
    };
    const users = {
        maxiA: { points: 2140, visibleBadges: ['first_channel', 'explorer_25'] },
        maxiB: { points: 5000, visibleBadges: ['first_channel'] },
        maxiC: { points: 3000 },
        maxiD: { points: 2500, visibleBadges: ['first_channel', 'explorer_25'] },
        under: { points: 2139, visibleBadges: ['first_channel', 'explorer_25', 'quest_1'] },
        ghost: { points: 9000, visibleBadges: ['first_channel'] },
        banned: { points: 9000, banned: true, visibleBadges: ['first_channel'] },
    };
    const w = fakeWorld(users, { maxiA: ['block_42'] }, { ghost: true });
    await dist.refreshBadgeDistribution(w.db, adminSdk, { auth: w.auth, log: function () {} });
    const hist = w.writes[0].qualifiedBadgeCountHist;
    // maxiA: 2 public (hidden block_42 not counted), maxiD: 2, maxiB: 1, maxiC: 0
    assert.deepStrictEqual(hist, { '0': 1, '1': 1, '2': 2 });
    const sum = Object.keys(hist).reduce(function (a, k) { return a + hist[k]; }, 0);
    assert.strictEqual(sum, w.writes[0].qualifiedUsers);
    const r = P._badgePctCompute(2, hist);
    assert.strictEqual(r.percentile, 50);
});
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
})();
