#!/usr/bin/env node
'use strict';
// The XP tab's daily line shows the same number as the home XP bar, for the
// same player and game day, and never the sum of this device's saved lines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'notifications.js'), 'utf8');
const a = src.indexOf("// Today's counted XP, from the copy");
const b = src.indexOf('\n}\n', src.indexOf('function _renderPointsTab()')) + 3;
assert.ok(a > 0 && b > a);
const NOW = Date.now();
function render(opts) {
    const store = { btc_points_log: JSON.stringify(opts.log || [{ pts: 8, reason: 'Quiz', ts: NOW }, { pts: 5, reason: 'Spin', ts: NOW }]) };
    if (opts.rec) store.btc_daily_xp_v1 = opts.raw || JSON.stringify(opts.rec);
    const body = { innerHTML: '' };
    const box = {
        window: { getDailyKey: function () { return '2026-12-24'; } },
        auth: { currentUser: opts.user === undefined ? { uid: 'me', isAnonymous: false } : opts.user },
        localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = v; } },
        document: { getElementById: function (id) { return id === 'notifPanelBody' ? body : null; } },
        _markAllPointsRead: function () {}, formatNotifTime: function () { return 'now'; },
        escapeHtml: String, console: console,
    };
    vm.createContext(box);
    vm.runInContext(src.slice(a, b) + '\n_renderPointsTab();', box);
    return body.innerHTML;
}
let n = 0;
function test(name, fn) { fn(); n++; console.log('✅ ' + name); }
const today = { uid: 'me', day: '2026-12-24', dailyXp: 42 };
test('shows the bar number, not the 13 XP the saved lines add up to', function () {
    const h = render({ rec: today });
    assert.ok(h.includes('>42/1000<'));
    assert.ok(h.includes("XP toward today's cap"));
    assert.ok(!h.includes("Today's earnings") && !h.includes('+13 XP'));
});
test('never shows above 1,000', function () { assert.ok(render({ rec: Object.assign({}, today, { dailyXp: 1400 }) }).includes('>1,000/1000<')); });
test('hides the line for another player, another day, a guest, or no reading', function () {
    [{ rec: Object.assign({}, today, { uid: 'other' }) }, { rec: Object.assign({}, today, { uid: '' }) }, { rec: Object.assign({}, today, { day: '2026-12-23' }) },
        { rec: today, user: null }, { rec: today, user: { uid: 'me', isAnonymous: true } }, {}, { rec: today, raw: '{bad' }, { rec: Object.assign({}, today, { dailyXp: 'x' }) }]
        .forEach(function (o) { const h = render(o); assert.ok(!h.includes('todayCapXpRow')); assert.ok(h.includes('Quiz')); });
});
test('zero shows as 0/1000', function () { assert.ok(render({ rec: Object.assign({}, today, { dailyXp: 0 }) }).includes('>0/1000<')); });
console.log(n + ' passed');
