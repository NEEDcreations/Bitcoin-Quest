// #507 review fixes: the client Jan 3 gate fails closed on hosts (M1), and
// the server ch22 gate also looks at the requested video (L1).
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

function gateOn(opts) {
    const RealDate = Date;
    const now = opts.now;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(now); }
        static now() { return now; }
        static parse(s) { return RealDate.parse(s); }
    }
    const sb = {
        console: console,
        Date: FakeDate,
        location: { hostname: opts.host },
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
    };
    if (opts.projectId) sb.FIREBASE_CONFIG = { projectId: opts.projectId };
    sb.window = sb;
    if (opts.stagingBuild) sb.BQ_STAGING_BUILD = true;
    if (opts.user !== undefined) sb.currentUser = opts.user;
    if (opts.admin) sb._isAdminClaim = true;
    sb.document = {
        getElementById: function () { return null; },
        querySelector: function () { return null; },
        querySelectorAll: function () { return []; },
        createElement: function () { return { style: {}, setAttribute: function () {}, getAttribute: function () { return null; }, addEventListener: function () {}, appendChild: function () {} }; },
        addEventListener: function () {},
        head: { appendChild: function () {} },
        documentElement: { appendChild: function () {} },
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(read('features.registry.js'), sb);
    vm.runInContext(read('tctv-bq-originals-channel.js'), sb);
    return { copyLive: sb.tctvCh22CopyLive(), visible: sb._tctvCh22.isVisible(), unlocked: sb._tctvCh22.isUnlocked() };
}

const LIVE_PROJECT = 'bitcoin-education-archive';
const PREMIUM = { premium: { active: true } };
const LIVE_MIRRORS = ['bitcoin-quest.pages.dev', 'preview1.bitcoin-quest.pages.dev', 'abc-123.bitcoin-quest.pages.dev', 'bitcoin-quest.pages.dev.'];
const STAGING_HOSTS = ['dev.bitcoineducation.quest', 'bq-staging.pages.dev', 'premium-322.bq-staging.pages.dev', 'bitcoin-quest-staging.web.app', 'localhost', '127.0.0.1'];

test('M1: bitcoin-quest.pages.dev and its preview subdomains stay gated before Jan 3', function () {
    for (const host of LIVE_MIRRORS) {
        const r = gateOn({ now: JAN3 - 1, host: host, projectId: LIVE_PROJECT, user: PREMIUM });
        assert.strictEqual(r.copyLive, false, host + ' copy');
        assert.strictEqual(r.visible, false, host + ' visible');
        assert.strictEqual(r.unlocked, false, host + ' unlocked');
    }
});

test('M1: a live mirror stays gated even if the staging projectId were present', function () {
    const r = gateOn({ now: JAN3 - 1, host: 'bitcoin-quest.pages.dev', projectId: 'bitcoin-quest-staging', user: PREMIUM, stagingBuild: true });
    assert.strictEqual(r.copyLive, false);
    assert.strictEqual(r.visible, false);
});

test('M1: unknown hosts and live hosts stay gated before Jan 3', function () {
    for (const host of ['bitcoineducation.quest', 'www.bitcoineducation.quest', 'bitcoineducation.quest.', 'example.com', 'bq-staging.pages.dev.evil.example', 'evilbq-staging.pages.dev', '']) {
        const r = gateOn({ now: JAN3 - 1, host: host, projectId: LIVE_PROJECT, user: PREMIUM });
        assert.strictEqual(r.copyLive, false, host);
        assert.strictEqual(r.visible, false, host);
    }
});

test('M1: staging builds unlock early; staging hostnames alone do not', function () {
    for (const host of STAGING_HOSTS) {
        const local = host === 'localhost' || host === '127.0.0.1';
        const plain = gateOn({ now: JAN3 - 1, host: host, projectId: LIVE_PROJECT, user: PREMIUM });
        assert.strictEqual(plain.copyLive, local, host + ' without the staging build flag');
        const r = gateOn({ now: JAN3 - 1, host: host, projectId: LIVE_PROJECT, user: PREMIUM, stagingBuild: true });
        assert.strictEqual(r.copyLive, true, host);
        assert.strictEqual(r.visible, true, host);
    }
});

test('M1: the staging build flag unlocks early on any non-live-mirror host', function () {
    const r = gateOn({ now: JAN3 - 1, host: 'some-preview.example', projectId: 'bitcoin-quest-staging', user: PREMIUM, stagingBuild: true });
    assert.strictEqual(r.copyLive, true);
    assert.strictEqual(r.visible, true);
});

test('M1: admins still see ch22 early on live mirrors', function () {
    const r = gateOn({ now: JAN3 - 1, host: 'bitcoin-quest.pages.dev', projectId: LIVE_PROJECT, user: { uid: 'a' }, admin: true });
    assert.strictEqual(r.visible, true);
});

test('M1: from Jan 3 every host unlocks the copy, and ch22 is Premium-locked as before', function () {
    for (const host of LIVE_MIRRORS.concat(['bitcoineducation.quest', 'example.com'])) {
        const prem = gateOn({ now: JAN3, host: host, projectId: LIVE_PROJECT, user: PREMIUM });
        assert.strictEqual(prem.copyLive, true, host);
        assert.strictEqual(prem.visible, true, host);
        assert.strictEqual(prem.unlocked, true, host);
        const free = gateOn({ now: JAN3 + 1, host: host, projectId: LIVE_PROJECT, user: null });
        assert.strictEqual(free.visible, true, host);
        assert.strictEqual(free.unlocked, false, host);
    }
});

const gate = require('../functions/src/tctvCh22Gate.js');
const USER = { uid: 'u', token: {} };
const ADMIN = { uid: 'a', token: { admin: true } };
const PAID = { prepaidUntilMs: JAN3 + 86400000 * 30, prepaidPlan: 'monthly' };

function withProject(pid, fn) {
    const prev = process.env.GCLOUD_PROJECT;
    process.env.GCLOUD_PROJECT = pid;
    try { return fn(); } finally {
        if (prev === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = prev;
    }
}

test('L1: the server stand-in list matches the ch22 client catalog', function () {
    const ids = [];
    const re = /youtubeId: "([^"]+)"/g;
    const src = read('tctv-ch22-catalog.js');
    let m;
    while ((m = re.exec(src))) if (ids.indexOf(m[1]) === -1) ids.push(m[1]);
    assert.deepStrictEqual(gate.CH22_STANDIN_YT_IDS.slice().sort(), ids.sort());
});

test('L1: ch22 is indicated by presence, request station, Original id or stand-in id', function () {
    assert.strictEqual(gate.ch22Indicated({ presenceStation: 'bq-originals', videoId: 'abcdefghijk' }), true);
    assert.strictEqual(gate.ch22Indicated({ presenceStation: 'mining', requestStation: 'bq-originals' }), true);
    assert.strictEqual(gate.ch22Indicated({ presenceStation: 'mining', videoId: 'zOQetZgXz48' }), true);
    assert.strictEqual(gate.ch22Indicated({ presenceStation: 'mining', videoId: 'abcdefghijk' }), false);
    assert.strictEqual(gate.ch22Indicated({ presenceStation: 'mining', videoId: '' }), false);
});

test('L1: heartbeat applies the ch22 check whenever ch22 is indicated', function () {
    const src = read('functions/tctv-watch-callable.js');
    assert.ok(src.includes('const ch22Hit = ch22Gate.ch22Indicated({'));
    assert.ok(src.includes('if (ch22Hit) {'));
    assert.ok(src.includes('station: ch22Gate.CH22_STATION,'));
});

test('L1: live before Jan 3 refuses a stand-in or Original claimed from another station, non-admin', function () {
    withProject('bitcoin-education-archive', function () {
        for (const videoId of ['zOQetZgXz48', 'OvJWkpzYINc']) {
            assert.strictEqual(gate.ch22Indicated({ presenceStation: 'mining', videoId: videoId }), true, videoId);
            const r = gate.ch22CreditCheck({ station: gate.CH22_STATION, videoId: videoId, entitlement: PAID, user: {}, auth: USER, nowMs: JAN3 - 1 });
            assert.strictEqual(r.allowed, false, videoId);
            assert.strictEqual(r.reason, 'ch22-not-launched', videoId);
        }
    });
});

test('L1: after launch a stand-in claimed from another station still needs the ch22 Premium and Original rules', function () {
    withProject('bitcoin-education-archive', function () {
        const free = gate.ch22CreditCheck({ station: gate.CH22_STATION, videoId: 'zOQetZgXz48', entitlement: null, user: {}, auth: USER, nowMs: JAN3 });
        assert.strictEqual(free.allowed, false);
        const paid = gate.ch22CreditCheck({ station: gate.CH22_STATION, videoId: 'zOQetZgXz48', entitlement: PAID, user: {}, auth: USER, nowMs: JAN3 });
        assert.strictEqual(paid.allowed, false);
        assert.strictEqual(paid.reason, 'ch22-not-original');
    });
});

test('L1: admin and staging are not refused by the launch check', function () {
    withProject('bitcoin-education-archive', function () {
        const a = gate.ch22CreditCheck({ station: gate.CH22_STATION, videoId: 'zOQetZgXz48', entitlement: null, user: {}, auth: ADMIN, nowMs: JAN3 - 1 });
        assert.notStrictEqual(a.reason, 'ch22-not-launched');
    });
    withProject('bitcoin-quest-staging', function () {
        const s = gate.ch22CreditCheck({ station: gate.CH22_STATION, videoId: 'zOQetZgXz48', entitlement: PAID, user: {}, auth: USER, nowMs: JAN3 - 1 });
        assert.notStrictEqual(s.reason, 'ch22-not-launched');
    });
});

test('L1: drip check-in applies the launch gate whenever ch22 is indicated', function () {
    const drip = read('functions/tctv-drip.js');
    assert.ok(drip.includes('ch22Gate.ch22Indicated({'));
    assert.ok(drip.includes('videoId: videoId,'));
    assert.ok(!drip.includes('ch22Gate.isCh22Station(pres.station) &&'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
