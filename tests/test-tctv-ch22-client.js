// Channel 22 client gating (admin claim, kids/family/classroom) and the
// launch-gated "21 channels" copy in the FAQ, search and Nacho (Dec 17, 2026).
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
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (err) { console.log('❌ ' + name + ': ' + err.message); failed++; }
}

const ch22src = read('tctv-bq-originals-channel.js');
function load(opts) {
    const sb = {
        currentUser: opts.user === undefined ? null : opts.user,
        console: console,
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        document: {
            getElementById: function () { return null; },
            querySelector: function () { return null; },
            querySelectorAll: function () { return []; },
            createElement: function () { return { style: {}, setAttribute: function () {}, addEventListener: function () {}, appendChild: function () {} }; },
            addEventListener: function () {},
            head: { appendChild: function () {} },
            documentElement: { appendChild: function () {} },
        },
    };
    if (opts.admin) sb._isAdminClaim = true;
    // These Premium-lock tests run as if channel 22 has launched (Jan 3 gate open).
    if (opts.launched !== false) sb.tctvCh22CopyLive = function () { return true; };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(ch22src, sb);
    return sb._tctvCh22;
}

test('client: premium.active unlocks; free and signed-out stay locked', function () {
    assert.strictEqual(load({ user: { premium: { active: true } } }).isUnlocked(), true);
    assert.strictEqual(load({ user: { premium: { active: false } } }).isUnlocked(), false);
    assert.strictEqual(load({ user: null }).isUnlocked(), false);
});

test('client: the admin claim counts as Premium', function () {
    assert.strictEqual(load({ user: { uid: 'a' }, admin: true }).isUnlocked(), true);
});

test('client: kid accounts and kid/classroom student seats stay locked even with Premium or admin', function () {
    const users = [
        { isMinor: true }, { under13: true }, { kids: true }, { ageBand: 'under13' }, { accountType: 'kids' },
        { accountType: 'student' }, { student: true }, { seat: true }, { familySeat: true }, { classroomSeat: true },
        { premium: { active: true, plan: 'family_monthly', seatRole: 'child' } },
        { premium: { active: true, seatOf: 'owner-uid' } }, { planOwnerUid: 'owner-uid' },
    ];
    for (const u of users) {
        u.premium = Object.assign({ active: true }, u.premium || {});
        assert.strictEqual(load({ user: u }).isUnlocked(), false, JSON.stringify(u));
        assert.strictEqual(load({ user: u, admin: true }).isUnlocked(), false, 'admin ' + JSON.stringify(u));
    }
});

test('client: the paying adult (plan owner) on a Family or Classroom plan unlocks with active Premium', function () {
    const owners = [
        { premium: { active: true, plan: 'family_monthly' } },
        { premium: { active: true, plan: 'family_months' } },
        { premium: { active: true, family: true } },
        { accountType: 'family', premium: { active: true, plan: 'family_monthly' } },
        { accountType: 'classroom', premium: { active: true, plan: 'family_monthly' } },
        { classroom: true, premium: { active: true } },
    ];
    for (const u of owners) {
        assert.strictEqual(load({ user: u }).isUnlocked(), true, JSON.stringify(u));
        const lapsed = JSON.parse(JSON.stringify(u));
        lapsed.premium.active = false;
        assert.strictEqual(load({ user: lapsed }).isUnlocked(), false, 'lapsed ' + JSON.stringify(u));
    }
});

test('client: locked ch22 means tctv-watch.js will not heartbeat (tctvCh22Locked)', function () {
    const api = load({ user: { isMinor: true, premium: { active: true } } });
    assert.ok(read('tctv-watch.js').includes('window.tctvCh22Locked() === true'));
    assert.strictEqual(typeof api.onLockedChannel, 'function');
});

test('client leaves a TODO to switch to the shared admin-as-Premium helper', function () {
    assert.ok(ch22src.includes('TODO(admin-perks)'));
    assert.ok(read('functions/src/tctvCh22Gate.js').includes('TODO(admin-perks)'));
});

const registry = require('../features.registry.js');
const JAN3 = Date.parse('2027-01-03T05:00:00.000Z');

test('FAQ/search copy stays "21 channels" before Jan 3, 2027 12:00 AM ET on live hosts', function () {
    assert.strictEqual(registry.tctvCh22CopyLive(JAN3 - 1), false);
    assert.strictEqual(registry.tctvCh22CopyLive(JAN3), true);
    const faq = JSON.stringify(global.BQ_FAQ);
    assert.ok(faq.includes('across 21 channels.'));
    assert.strictEqual(faq.includes('22 channels'), false);
});

test('after the launch gate the FAQ and search copy say 22 channels and name BQ Originals', function () {
    const a = registry.tctvCh22Rewrite('Timechain TV plays curated Bitcoin videos around the clock across 21 channels. Open Timechain TV.');
    assert.ok(a.includes('across 22 channels, including channel 22, BQ Originals, which is for Premium members.'));
    assert.strictEqual(registry.tctvCh22Rewrite('21 channels of Bitcoin video'), '22 channels of Bitcoin video');
});

test('Nacho worker copy gate: unchanged before Jan 3, updated from Jan 3', function () {
    const src = read('workers/nacho-search/worker.js');
    const start = src.indexOf('const TCTV_CH22_LAUNCH_MS');
    const end = src.indexOf('export {', start);
    assert.ok(start > 0 && end > start);
    const ctx = { Date: Date };
    vm.createContext(ctx);
    vm.runInContext(src.slice(start, end) + '\nthis.f = tctvCh22Copy;', ctx);
    const before = 'Timechain TV plays curated Bitcoin videos around the clock across 21 channels. Enjoy.';
    assert.strictEqual(ctx.f(before, JAN3 - 1), before);
    assert.ok(ctx.f(before, JAN3).includes('across 22 channels, including channel 22, BQ Originals'));
    assert.strictEqual(ctx.f('no channel count', JAN3), 'no channel count');
    assert.ok(src.includes('answer: tctvCh22Copy(result.answer)'));
});

test('sw.js is not changed by this branch', function () {
    assert.ok(read('sw.js').includes("const CACHE_NAME = 'btc-archive-v"));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
