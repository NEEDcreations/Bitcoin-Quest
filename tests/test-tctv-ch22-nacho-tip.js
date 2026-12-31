// TCTV channel 22: the Nacho tip "Timechain TV streams 21 curated channels"
// (nacho.js TIPS, also inside the bundle) follows the same Jan 3 copy gate.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('ok ' + name); passed++; }
    catch (err) { console.log('FAIL ' + name + ': ' + err.message); failed++; }
}

const JAN3 = Date.parse('2027-01-03T05:00:00.000Z');
const TIP = '📺 Tip: Timechain TV streams 21 curated channels 24/7, earn points! <span>Tune in</span>';
const TIP22 = TIP.replace('21 curated', '22 curated');

// Runs features.registry.js in a fake page. Returns the #nacho-text element
// and a function that acts like Nacho writing a bubble into it.
function page(opts) {
    const RealDate = Date;
    const now = opts.now;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(now); }
        static now() { return now; }
    }
    const textEl = { innerHTML: '' };
    let observerCb = null;
    const sb = {
        console: console,
        Date: FakeDate,
        location: { hostname: opts.host },
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        MutationObserver: function (cb) { observerCb = cb; this.observe = function () {}; },
        document: {
            readyState: 'complete',
            documentElement: {},
            getElementById: function (id) { return id === 'nacho-text' ? textEl : null; },
            querySelector: function () { return null; },
            querySelectorAll: function () { return []; },
            createElement: function () { return { style: {}, setAttribute: function () {}, addEventListener: function () {}, appendChild: function () {} }; },
            addEventListener: function () {},
            head: { appendChild: function () {} },
        },
    };
    sb.window = sb;
    if (opts.stagingBuild) sb.BQ_STAGING_BUILD = true;
    vm.createContext(sb);
    vm.runInContext(read('features.registry.js'), sb);
    return {
        textEl: textEl,
        show: function (html) { textEl.innerHTML = html; if (observerCb) observerCb([]); },
        watching: function () { return observerCb !== null; },
    };
}

test('the Nacho tip text exists in nacho.js and in the bundle copies', function () {
    for (const f of ['nacho.js', 'bundle.src.js', 'bundle.js', 'bundle.min.js']) {
        assert.ok(read(f).includes('streams 21 curated channels'), f);
    }
});

test('before Jan 3 on live hosts the Nacho tip stays 21 curated channels', function () {
    for (const host of ['bitcoineducation.quest', 'www.bitcoineducation.quest']) {
        const p = page({ now: JAN3 - 1, host: host });
        p.show(TIP);
        assert.strictEqual(p.textEl.innerHTML, TIP, host);
    }
});

test('from Jan 3 12:00 AM ET the Nacho tip says 22 curated channels', function () {
    const p = page({ now: JAN3, host: 'bitcoineducation.quest' });
    p.show(TIP);
    assert.strictEqual(p.textEl.innerHTML, TIP22);
    const later = page({ now: JAN3 + 86400000, host: 'www.bitcoineducation.quest' });
    later.show(TIP);
    assert.strictEqual(later.textEl.innerHTML, TIP22);
});

test('on staging and preview hosts the Nacho tip says 22 before Jan 3', function () {
    const p = page({ now: JAN3 - 86400000, host: 'bitcoin-quest-staging.web.app', stagingBuild: true });
    p.show(TIP);
    assert.strictEqual(p.textEl.innerHTML, TIP22);
});

test('other Nacho bubbles are left alone after Jan 3', function () {
    const p = page({ now: JAN3, host: 'bitcoineducation.quest' });
    const other = '🛋️ Tip: Couch with me on Timechain TV!';
    p.show(other);
    assert.strictEqual(p.textEl.innerHTML, other);
});

test('the FAQ and search rewrite still works and now also handles the curated tip', function () {
    const registry = require('../features.registry.js');
    assert.strictEqual(registry.tctvCh22Rewrite('21 channels of Bitcoin video'), '22 channels of Bitcoin video');
    assert.strictEqual(registry.tctvCh22Rewrite('streams 21 curated channels'), 'streams 22 curated channels');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
