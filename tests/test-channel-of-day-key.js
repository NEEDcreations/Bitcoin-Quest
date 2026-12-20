#!/usr/bin/env node
'use strict';

// Home "Channel of the Day" card (#dailyChannel, app.js) must show the same
// channel that earns the Explore credit: the 5 AM UTC offset day and the
// server rotation (functions/src/exploreTopic.js channelOfDay). It used to
// pick by the device's local date, so it could disagree around local midnight
// and outside ET. Runs the real app.js block in child processes, each with its
// own TZ and a frozen clock.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
const et = require('../functions/src/exploreTopic');
const { offsetDateKey } = require('../functions/src/offsetDay');

const CHANNELS = new Function(fs.readFileSync(path.join(root, 'channel_index.js'), 'utf8') + ';return CHANNELS;')();
const KEYS = Object.keys(CHANNELS);

function appBlock() {
    const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    const start = src.indexOf('    // Daily featured channel');
    const end = src.indexOf('    // Daily Bitcoin quote', start);
    assert.ok(start !== -1 && end > start, 'daily featured channel block found in app.js');
    return src.slice(start, end);
}

function getDailyKeySrc() {
    const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    const m = /window\.getDailyKey = function\(\) \{[\s\S]*?\n {4}\};/.exec(src);
    assert.ok(m, 'window.getDailyKey found in app.js');
    return m[0];
}

// Runs the app.js card block with a frozen clock. Returns what the card shows.
function runCard(nowMs, opts) {
    opts = opts || {};
    const RealDate = Date;
    class FakeDate extends RealDate {
        constructor(...args) { if (args.length === 0) super(nowMs); else super(...args); }
        static now() { return nowMs; }
    }
    const card = { innerHTML: '', onclick: null };
    const gone = [];
    const win = {};
    const sandbox = {
        window: win,
        CHANNELS: CHANNELS,
        Date: FakeDate,
        document: { getElementById: function (id) { return id === 'dailyChannel' ? card : null; } },
        go: function (id) { gone.push(id); },
        console: console,
    };
    vm.createContext(sandbox);
    if (!opts.noGetDailyKey) vm.runInContext(getDailyKeySrc(), sandbox);
    if (opts.exploreHelper) {
        win._exploreTopicChannel = function () { return opts.exploreHelper; };
    }
    vm.runInContext(appBlock(), sandbox);
    const title = (/<div class="daily-title">([\s\S]*?)<\/div>/.exec(card.innerHTML) || [])[1] || '';
    if (typeof card.onclick === 'function') card.onclick();
    return { channel: win._channelOfTheDay, title: title, clicked: gone[0] || '', localDate: new FakeDate().toString() };
}

// The old app.js pick, kept here to prove each mismatch case really was one.
function oldLocalPick(nowMs) {
    const now = new Date(nowMs);
    const doy = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
    return KEYS[doy % KEYS.length];
}

const CASES = [
    { name: 'UTC+9 (Asia/Tokyo) just after local midnight', tz: 'Asia/Tokyo', iso: '2026-12-16T15:30:00Z', mismatch: true },
    { name: 'UTC+9 (Asia/Tokyo) local midnight on Jan 1', tz: 'Asia/Tokyo', iso: '2026-12-31T15:05:00Z', mismatch: true },
    { name: 'UTC-8 (America/Los_Angeles) late evening, before 5 AM UTC', tz: 'America/Los_Angeles', iso: '2026-12-17T06:30:00Z', mismatch: true },
    { name: 'UTC-8 (America/Los_Angeles) late evening after 5 AM UTC', tz: 'America/Los_Angeles', iso: '2026-12-17T07:30:00Z', mismatch: true },
    { name: 'ET summer (America/New_York, EDT) just after local midnight (control: DST hour cancels the old off-by-one)', tz: 'America/New_York', iso: '2026-07-16T04:30:00Z', mismatch: false },  // DST makes the old local day-of-year one short before 1 AM, which cancels out,
    { name: 'ET winter (America/New_York, EST) just after local midnight (control: reset is at midnight EST)', tz: 'America/New_York', iso: '2026-12-16T05:30:00Z', mismatch: false },
    { name: 'UTC+14 (Pacific/Kiritimati) early morning', tz: 'Pacific/Kiritimati', iso: '2026-12-16T11:00:00Z', mismatch: true },
    { name: 'UTC midday, local date equals server day (control)', tz: 'UTC', iso: '2026-12-16T12:00:00Z', mismatch: false },
    { name: 'ET midday (control)', tz: 'America/New_York', iso: '2026-12-16T17:00:00Z', mismatch: false },
];

if (process.argv[2] === '--case') {
    const c = CASES[Number(process.argv[3])];
    const nowMs = Date.parse(c.iso);
    const serverDay = offsetDateKey(nowMs);
    const expected = et.channelOfDay(serverDay);
    const plain = runCard(nowMs);
    const withHelper = runCard(nowMs, { exploreHelper: expected });
    const noKey = runCard(nowMs, { noGetDailyKey: true });
    const old = oldLocalPick(nowMs);
    process.stdout.write(JSON.stringify({
        tz: process.env.TZ, localDate: plain.localDate, serverDay: serverDay, expected: expected,
        card: plain.channel, title: plain.title, clicked: plain.clicked, expectedTitle: (CHANNELS[expected] || {}).title || '',
        helperCard: withHelper.channel, noKeyCard: noKey.channel, old: old,
    }));
    process.exit(0);
}

let passed = 0;
let failed = 0;
function check(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message)); failed++; }
}

CASES.forEach(function (c, i) {
    const r = spawnSync(process.execPath, [__filename, '--case', String(i)], { env: Object.assign({}, process.env, { TZ: c.tz }), encoding: 'utf8' });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch (e) {}
    check(c.name + ': card equals channelOfDay', function () {
        assert.ok(out, 'child failed: ' + (r.stderr || r.stdout));
        assert.strictEqual(out.tz, c.tz);
        assert.ok(out.expected, 'server channel exists');
        assert.strictEqual(out.card, out.expected, 'card ' + out.card + ' vs credit ' + out.expected + ' (local ' + out.localDate + ', server day ' + out.serverDay + ')');
        assert.strictEqual(out.title, out.expectedTitle, 'card title');
        assert.strictEqual(out.clicked, out.expected, 'card click opens the credited channel');
        assert.strictEqual(out.helperCard, out.expected, 'card when explore-topic helper is already loaded');
        assert.strictEqual(out.noKeyCard, out.expected, 'card without getDailyKey uses the 5 AM UTC fallback');
        if (c.mismatch) assert.notStrictEqual(out.old, out.expected, 'old local-date pick should differ in this case');
        else assert.strictEqual(out.old, out.expected, 'old pick agrees in the control case');
    });
});

check('rotation list unchanged: app.js still uses Object.keys(CHANNELS), same order as the server list', function () {
    assert.ok(appBlock().indexOf('Object.keys(CHANNELS)') !== -1);
    assert.deepStrictEqual(KEYS, et.CHANNEL_IDS.slice());
});

check('app.js card no longer reads the device local date', function () {
    const b = appBlock();
    assert.ok(!/getFullYear\(\)/.test(b), 'no local getFullYear in the card block');
    assert.ok(/getDailyKey/.test(b), 'card block uses getDailyKey');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
