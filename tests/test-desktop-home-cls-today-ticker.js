#!/usr/bin/env node
// Desktop Home CLS: the news ticker, the Christmas tree slot above Today and the
// Experience bar keep their space from the first paint. Static checks on index.html
// and 404.html, plus the inline scripts run against small fakes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('ok ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }
}

const index = read('index.html');
const notFound = read('404.html');

function inlineScripts(html) {
    return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}
function findScript(html, marker) {
    const s = inlineScripts(html).find((x) => x.includes(marker));
    assert.ok(s, 'inline script missing: ' + marker);
    return s;
}

test('index.html and 404.html stay identical', () => {
    assert.strictEqual(index, notFound);
});

for (const [name, html] of [['index.html', index], ['404.html', notFound]]) {
    test(name + ': ticker space is reserved on desktop by body.ticker-visible', () => {
        assert.ok(/@media \(min-width: 901px\) \{\s*body\.ticker-visible main \{ padding-top: 32px; \}\s*body\.ticker-visible aside \{ padding-top: 32px; \}/.test(html));
        assert.ok(/body\.ticker-visible > #btcTicker \{[^}]*position: fixed;[^}]*height: 32px;/.test(html));
        const body = html.indexOf('<body>');
        const script = html.indexOf('reserve the news ticker');
        const ticker = html.indexOf('<div id="btcTicker"');
        assert.ok(body >= 0 && script > body && script < ticker, 'ticker script runs right after <body>, before the ticker');
    });

    test(name + ': Christmas tree slot placeholder sits right above #todayCard, desktop only, December only', () => {
        const slot = html.indexOf('<div id="seasonalThemeSlot" aria-hidden="true"></div>');
        const today = html.indexOf('<section id="todayCard"');
        assert.ok(slot >= 0 && today > slot, 'placeholder before Today');
        assert.ok(!/<section|<div/.test(html.slice(slot + 10, today).replace('<div id="seasonalThemeSlot" aria-hidden="true"></div>', '')), 'nothing between the slot and Today');
        assert.strictEqual((html.match(/id="seasonalThemeSlot"/g) || []).length, 1);
        assert.ok(/@media \(min-width: 901px\) \{\s*html\.bq-season-reserve #seasonalThemeSlot \{[^}]*min-height: calc\(clamp\(160px, 16vw, 220px\) \+ 50px\);/.test(html));
        assert.ok(/html\.bq-season-reserve #seasonalThemeSlot \{[^}]*margin: 4px auto 16px; padding: 4px 8px 8px;/.test(html));
    });

    test(name + ': Experience bar placeholder sits right after #homeHero and reserves 44px + 12px on desktop', () => {
        const hero = html.indexOf('<div id="homeHero">');
        const bar = html.indexOf('<section id="bqHomeModeBar" aria-label="Experience Mode"></section>');
        assert.ok(hero >= 0 && bar > hero);
        assert.strictEqual((html.match(/id="bqHomeModeBar"/g) || []).length, 1);
        assert.ok(/#home \.home-inner > #bqHomeModeBar \{ width: 100%; min-height: 44px; margin: 0 0 12px;/.test(html));
    });

    test(name + ': no reserved space below 901px (phones unchanged)', () => {
        const blocks = [...html.matchAll(/@media \(min-width: 901px\) \{([\s\S]*?)\n        \}/g)].map((m) => m[1]).join('\n');
        for (const sel of ['body.ticker-visible main { padding-top: 32px', 'html.bq-season-reserve #seasonalThemeSlot', '#home .home-inner > #bqHomeModeBar']) {
            const at = html.indexOf(sel);
            assert.ok(at >= 0 && blocks.includes(sel), sel + ' must be inside @media (min-width: 901px)');
        }
    });

    test(name + ': ticker script follows the nacho-live.js on/off rule', () => {
        const src = findScript(html, 'reserve the news ticker');
        const run = (width, pref) => {
            const classes = new Set();
            const ctx = {
                window: { innerWidth: width },
                localStorage: { getItem: (k) => (k === 'btc_ticker_enabled' ? pref : null) },
                document: { body: { classList: { add: (c) => classes.add(c) } } }
            };
            vm.runInNewContext(src, ctx);
            return classes.has('ticker-visible');
        };
        assert.strictEqual(run(1350, null), true, 'desktop default on');
        assert.strictEqual(run(901, null), true);
        assert.strictEqual(run(1350, 'true'), true);
        assert.strictEqual(run(1350, 'false'), false, 'user turned the ticker off');
        assert.strictEqual(run(900, null), false, 'phone default off');
        assert.strictEqual(run(390, 'true'), false, 'phones untouched');
        const live = read('nacho-live.js');
        assert.ok(live.includes("document.body.classList.remove('ticker-visible');"), 'nacho-live.js still clears the class when the ticker is off');
    });

    test(name + ': December check uses America/New_York', () => {
        const src = findScript(html, 'bq-season-reserve');
        const run = (iso) => {
            const classes = new Set();
            const RealDate = Date;
            class FakeDate extends RealDate { constructor() { super(iso); } }
            vm.runInNewContext(src, { Date: FakeDate, Intl, document: { documentElement: { classList: { add: (c) => classes.add(c) } } } });
            return classes.has('bq-season-reserve');
        };
        assert.strictEqual(run('2026-12-16T23:00:00Z'), true);
        assert.strictEqual(run('2026-12-01T05:30:00Z'), true, 'Dec 1 00:30 ET');
        assert.strictEqual(run('2026-12-01T04:30:00Z'), false, 'Nov 30 23:30 ET');
        assert.strictEqual(run('2027-01-01T04:30:00Z'), true, 'Dec 31 23:30 ET');
        assert.strictEqual(run('2027-01-01T05:30:00Z'), false, 'Jan 1 ET');
    });
}

test('seasonal-themes.js still swaps the placeholder slot for the real tree above Today', () => {
    const src = read('seasonal-themes.js');
    assert.ok(src.includes("var staleIds = [SLOT_ID, ROOT_ID, CONTROLS_ID, SNOW_ID, COUNT_ID, TOGGLE_ID];"));
    assert.ok(src.includes("'.home-page.has-seasonal-theme #' + SLOT_ID + '{display:flex;}'"));
});

test('onboarding.js still reuses an existing #bqHomeModeBar', () => {
    const src = read('onboarding.js.src');
    assert.ok(/var bar = document\.getElementById\('bqHomeModeBar'\);\s*if \(!bar\) \{/.test(src));
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
