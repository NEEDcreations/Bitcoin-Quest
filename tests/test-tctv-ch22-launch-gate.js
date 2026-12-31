// TCTV channel 22 itself is behind the Jan 3, 2027 12:00 AM ET launch gate
// (Phil, Dec 17, 2026). Admins and staging/preview hosts see it early.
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
const ch22src = read('tctv-bq-originals-channel.js');
const registrySrc = read('features.registry.js');

function fakeEl(attrs) {
    const a = Object.assign({}, attrs || {});
    return {
        style: { display: '' },
        children: [],
        textContent: a.text || '',
        getAttribute: function (k) { return k in a ? a[k] : null; },
        setAttribute: function (k, v) { a[k] = String(v); },
        removeAttribute: function (k) { delete a[k]; },
        querySelector: function () { return null; },
    };
}

// Loads the real registry (for the shared Jan 3 gate) and the ch22 module in
// one fake page with a fixed clock and host.
function page(opts) {
    const RealDate = Date;
    const now = opts.now;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(now); }
        static now() { return now; }
        static parse(s) { return RealDate.parse(s); }
    }
    const row = fakeEl({ 'data-station-id': 'bq-originals', onclick: "switchStation('bq-originals')" });
    const epg = fakeEl({ onclick: "switchStation('bq-originals')" });
    const other = fakeEl({ 'data-station-id': 'mining', onclick: "switchStation('mining')" });
    const label = fakeEl({ text: '23 channels \u00b7 click any channel to tune in' });
    const switched = [];
    const sb = {
        currentUser: opts.user === undefined ? null : opts.user,
        console: console,
        Date: FakeDate,
        location: { hostname: opts.host },
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        document: {
            getElementById: function () { return null; },
            querySelector: function () { return null; },
            querySelectorAll: function (sel) {
                if (sel.indexOf('bq-originals') !== -1) return [row, epg];
                if (sel.indexOf('tctv-guide-overlay') !== -1) return [label];
                return [];
            },
            createElement: function () { return fakeEl(); },
            addEventListener: function () {},
            head: { appendChild: function () {} },
            documentElement: { appendChild: function () {} },
        },
    };
    if (opts.admin) sb._isAdminClaim = true;
    sb._currentStation = opts.station || '';
    sb.switchStation = function (id) { switched.push(id); sb._currentStation = id; };
    sb.tctvStationCatalog = function () { return [{ n: 21, id: 'tutorials' }, { n: 22, id: 'bq-originals' }]; };
    sb.window = sb;
    if (opts.stagingBuild) sb.BQ_STAGING_BUILD = true;
    vm.createContext(sb);
    if (opts.registry !== false) vm.runInContext(registrySrc, sb);
    vm.runInContext(ch22src, sb);
    sb._tctvCh22.install();
    return { sb: sb, api: sb._tctvCh22, row: row, epg: epg, other: other, label: label, switched: switched };
}

const LIVE = 'bitcoineducation.quest';
const PREMIUM = { premium: { active: true } };

test('registry exposes the shared Jan 3 gate on window', function () {
    const p = page({ now: JAN3 - 1, host: LIVE });
    assert.strictEqual(typeof p.sb.tctvCh22CopyLive, 'function');
});

test('live before Jan 3: a non-admin (even Premium) does not see ch22', function () {
    for (const host of [LIVE, 'www.bitcoineducation.quest']) {
        const p = page({ now: JAN3 - 1, host: host, user: PREMIUM });
        assert.strictEqual(p.api.isVisible(), false, host);
        assert.strictEqual(p.api.isUnlocked(), false, host);
        assert.strictEqual(p.row.style.display, 'none', host);
        assert.strictEqual(p.epg.style.display, 'none', host);
        assert.strictEqual(p.label.textContent, '22 channels \u00b7 click any channel to tune in', host);
        assert.deepStrictEqual(p.sb.tctvStationCatalog().map(function (s) { return s.id; }), ['tutorials']);
    }
    const free = page({ now: JAN3 - 1, host: LIVE, user: null });
    assert.strictEqual(free.api.isVisible(), false);
});

test('live before Jan 3: a hidden ch22 sends no heartbeat and a tune to it goes elsewhere', function () {
    const p = page({ now: JAN3 - 1, host: LIVE, user: PREMIUM, station: 'bq-originals' });
    // install() already moved the viewer off the hidden channel.
    assert.ok(p.switched.indexOf('pleb-underground') !== -1, 'moved off hidden ch22');
    assert.notStrictEqual(p.sb._currentStation, 'bq-originals');
    p.sb._currentStation = 'bq-originals';
    assert.strictEqual(p.sb.tctvCh22Locked(), true, 'if still on ch22, heartbeat stays blocked');
    const q = page({ now: JAN3 - 1, host: LIVE, user: PREMIUM });
    q.sb.switchStation('bq-originals');
    assert.deepStrictEqual(q.switched, ['pleb-underground']);
});

test('live before Jan 3: an admin sees ch22', function () {
    const p = page({ now: JAN3 - 1, host: LIVE, user: { uid: 'a' }, admin: true });
    assert.strictEqual(p.api.isVisible(), true);
    assert.strictEqual(p.api.isUnlocked(), true);
    assert.notStrictEqual(p.row.style.display, 'none');
    assert.strictEqual(p.label.textContent, '23 channels \u00b7 click any channel to tune in');
    p.sb.switchStation('bq-originals');
    assert.deepStrictEqual(p.switched, ['bq-originals']);
});

test('staging and preview hosts see ch22 before Jan 3', function () {
    const p = page({ now: JAN3 - 86400000, host: 'bitcoin-quest-staging.web.app', user: PREMIUM, stagingBuild: true });
    assert.strictEqual(p.api.isVisible(), true);
    assert.strictEqual(p.api.isUnlocked(), true);
    assert.notStrictEqual(p.row.style.display, 'none');
});

test('from Jan 3 everyone sees ch22, still Premium-locked as before', function () {
    const prem = page({ now: JAN3, host: LIVE, user: PREMIUM });
    assert.strictEqual(prem.api.isVisible(), true);
    assert.strictEqual(prem.api.isUnlocked(), true);
    assert.notStrictEqual(prem.row.style.display, 'none');
    const free = page({ now: JAN3 + 1000, host: LIVE, user: null });
    assert.strictEqual(free.api.isVisible(), true);
    assert.strictEqual(free.api.isUnlocked(), false);
    free.sb._currentStation = 'bq-originals';
    assert.strictEqual(free.api.onLockedChannel(), true);
    assert.strictEqual(free.label.textContent, '23 channels \u00b7 click any channel to tune in');
});

test('if the shared gate is missing, ch22 stays hidden for non-admins', function () {
    const p = page({ now: JAN3 + 1000, host: LIVE, user: PREMIUM, registry: false });
    assert.strictEqual(p.api.isVisible(), false);
});

const gate = require('../functions/src/tctvCh22Gate.js');
const BEFORE = JAN3 - 1;
const PAID = { prepaidUntilMs: JAN3 + 30 * 86400000, prepaidPlan: 'monthly' };
const USER = { uid: 'u', token: {} };
const ADMIN = { uid: 'a', token: { admin: true } };

function withProject(pid, fn) {
    const prev = process.env.GCLOUD_PROJECT;
    if (pid === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = pid;
    try { return fn(); } finally {
        if (prev === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = prev;
    }
}

test('server: live before Jan 3 refuses ch22 credit for a Premium non-admin', function () {
    withProject('bitcoin-education-archive', function () {
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: {}, auth: USER, nowMs: BEFORE });
        assert.strictEqual(r.allowed, false);
        assert.strictEqual(r.reason, 'ch22-not-launched');
    });
});

test('server: live before Jan 3 still credits an admin on ch22 when the video is an Original', function () {
    withProject('bitcoin-education-archive', function () {
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: null, user: {}, auth: ADMIN, nowMs: BEFORE });
        assert.notStrictEqual(r.reason, 'ch22-not-launched');
    });
});

test('server: staging allows ch22 before Jan 3 under the normal Premium rules', function () {
    withProject('bitcoin-quest-staging', function () {
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: {}, auth: USER, nowMs: BEFORE });
        assert.notStrictEqual(r.reason, 'ch22-not-launched');
        const free = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: null, user: {}, auth: USER, nowMs: BEFORE });
        assert.strictEqual(free.reason, 'ch22-premium-required');
    });
});

test('server: from Jan 3 the launch check no longer refuses ch22', function () {
    withProject('bitcoin-education-archive', function () {
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: {}, auth: USER, nowMs: JAN3 });
        assert.notStrictEqual(r.reason, 'ch22-not-launched');
        const other = gate.ch22CreditCheck({ station: 'mining', videoId: 'abcdefghijk', entitlement: null, user: {}, auth: USER, nowMs: BEFORE });
        assert.strictEqual(other.allowed, true);
    });
});

test('server: drip check-in does not count a non-admin ch22 presence before launch', function () {
    const drip = read('functions/tctv-drip.js');
    assert.ok(drip.includes("ch22Gate.ch22Indicated({"));
    // Dec 23: the drip check-in runs the full ch22 gate (launch, Premium, Kids, seats).
    assert.ok(drip.includes("ch22Gate.ch22CreditCheck({"));
    assert.ok(drip.includes("&& ch22Allowed,"));
    // Red Team #507 (Dec 23): both watch paths gate on the channel 22 station constant.
    const stationArg = /ch22Gate\.ch22CreditCheck\(\{[^}]*\bstation:\s*ch22Gate\.CH22_STATION,/;
    assert.ok(stationArg.test(drip), 'drip gate call uses station: ch22Gate.CH22_STATION');
    const watch = read('functions/tctv-watch-callable.js');
    assert.ok(stationArg.test(watch), 'watch heartbeat gate call uses station: ch22Gate.CH22_STATION');
    assert.strictEqual(gate.CH22_STATION, 'bq-originals');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
