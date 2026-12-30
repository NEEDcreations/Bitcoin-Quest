#!/usr/bin/env node
'use strict';

const assert = require('assert');
const path = require('path');
const bip = require('../functions/src/bipBreakthrough');

function msOnNyDay(ymd, hourEt) {
    // Approximate: construct as UTC then adjust — for tests we only need stable keys.
    // Use noon ET ≈ 17:00 UTC in November (EST).
    const [y, m, d] = ymd.split('-').map(Number);
    const utc = Date.UTC(y, m - 1, d, 17, 0, 0);
    return utc;
}

function testCatalog() {
    const list = bip.catalog();
    assert.ok(list.length >= 10);
    const nums = list.map((x) => x.number);
    assert.ok(nums.includes(360));
    assert.ok(nums.includes(119));
    assert.ok(nums.includes(347));
    assert.ok(nums.includes(443));
    list.forEach((row) => {
        assert.ok(row.id && row.title && row.plain && row.short);
        assert.strictEqual(row.id, 'bip_' + row.number);
    });
}

function testSameBipPerWeek() {
    const a = bip.bipForWeek('2026-11-03');
    const b = bip.bipForWeek('2026-11-03');
    assert.deepStrictEqual(a, b);
    const c = bip.bipForWeek('2026-11-10');
    // Different week may or may not differ; just ensure valid.
    assert.ok(c && c.id);
}

function mondays(from, n) {
    const out = [];
    for (let i = 0; i < n; i++) out.push(new Date(Date.parse(from + 'T12:00:00Z') + i * 7 * 86400000).toISOString().slice(0, 10));
    return out;
}

function testRotation() {
    const start = bip.ORDER_START_WEEK;
    assert.strictEqual(bip.weekKeyAt(Date.parse(start + 'T17:00:00Z')), start, 'the new order starts on a week boundary');
    assert.ok(start > '2026-12-21', 'the new order starts after the week of Dec 21');
    // Order: every BIP once.
    assert.deepStrictEqual(bip.CYCLE_ORDER.slice().sort(), bip.BIP_CATALOG.map((b) => b.id).sort());
    // What players have really seen since launch. These must never change.
    const seen = { '2026-11-02': 85, '2026-11-09': 360, '2026-11-16': 119, '2026-11-23': 347, '2026-11-30': 118,
        '2026-12-07': 324, '2026-12-14': 85, '2026-12-21': 86 };
    Object.keys(seen).forEach((k) => assert.strictEqual(bip.bipForWeek(k).number, seen[k], k));
    mondays('2026-11-02', 60).filter((k) => k < start).forEach((k) => {
        assert.deepStrictEqual(bip.bipForWeek(k), bip.hashBipForWeek(k), k + ' keeps the old pick');
    });
    mondays(bip.CYCLE_ANCHOR_WEEK, bip.SHOWN_BEFORE_START).forEach((k, i) => {
        assert.strictEqual(bip.bipForWeek(k).id, bip.CYCLE_ORDER[i], k);
    });
    // The five BIPs nobody has seen yet come first.
    assert.deepStrictEqual(mondays(start, 5).map((k) => bip.bipForWeek(k).number), [352, 348, 349, 443, 353]);
    // Any 12 weeks in a row from the start week hold all 12 BIPs.
    const weeks = mondays(start, 160);
    for (let i = 0; i + 12 <= weeks.length; i++) {
        assert.strictEqual(new Set(weeks.slice(i, i + 12).map((k) => bip.bipForWeek(k).id)).size, 12, weeks[i]);
    }
    // One BIP for all 7 days of a week, across the start and a clock change.
    [start, '2027-03-08', '2027-11-01'].forEach((k) => {
        let user = {};
        const ids = [];
        for (let d = 0; d < 7; d++) {
            const plan = bip.planStreak(user, Date.parse(k + 'T17:00:00Z') + d * 86400000);
            ids.push(plan.bip.id);
            user = Object.assign({}, user, plan.update);
        }
        assert.strictEqual(new Set(ids).size, 1, k);
        assert.strictEqual(user.bipBreakthroughStreak, 7, k);
    });
    assert.ok(bip.bipForWeek('').id && bip.bipForWeek(null).id && bip.bipForWeek('junk').id, 'a bad key still returns a BIP');
}

function testNyDateKey() {
    const key = bip.nyDateKey(Date.parse('2026-11-05T18:00:00Z')); // 1pm ET
    assert.strictEqual(key, '2026-11-05');
}

function testStreakAndClaim() {
    const week = bip.weekKeyAt(Date.parse('2026-11-05T18:00:00Z')); // Thu
    assert.ok(week);

    // Simulate Mon..Sun spins within one week.
    // Find Monday of that week from weekKey YYYY-MM-DD
    const start = week; // already Monday date
    let user = {};
    let last = null;
    for (let i = 0; i < 7; i++) {
        const dayMs = Date.parse(start + 'T17:00:00Z') + i * 86400000;
        const plan = bip.planStreak(user, dayMs);
        assert.ok(plan.update);
        assert.strictEqual(plan.alreadyToday, false);
        user = Object.assign({}, user, plan.update);
        if (plan.completes) {
            Object.assign(user, bip.claimFields(plan.bip, dayMs, {
                arrayUnion: function (v) { return ['__union__', v]; }
            }));
            last = plan;
        }
    }
    assert.ok(last, 'day 7 should complete');
    assert.strictEqual(last.streak, 7);
    assert.ok(last.bip && last.bip.number);
    assert.strictEqual(user.bipBreakthroughClaimedWeek, week);
    // Fixed clock: the title runs 7 days from the day-7 claim, not from today.
    const claimMs = Date.parse(start + 'T17:00:00Z') + 6 * 86400000;
    assert.strictEqual(user.coreContributorUntil, claimMs + bip.TITLE_DAYS_MS);

    // Idempotent: another spin same day does not re-complete
    const again = bip.planStreak(user, Date.parse(start + 'T17:00:00Z') + 6 * 86400000);
    assert.strictEqual(again.alreadyToday, true);
    assert.strictEqual(again.completes, false);

    // New week resets streak
    const nextWeekMs = Date.parse(start + 'T17:00:00Z') + 8 * 86400000;
    const reset = bip.planStreak(user, nextWeekMs);
    assert.strictEqual(reset.streak, 1);
    assert.strictEqual(reset.completes, false);
}

function testMissedDayBreaks() {
    const week = bip.weekKeyAt(Date.parse('2026-11-03T17:00:00Z'));
    let user = {};
    // Mon
    let plan = bip.planStreak(user, Date.parse(week + 'T17:00:00Z'));
    user = Object.assign({}, user, plan.update);
    // Wed (skip Tue)
    plan = bip.planStreak(user, Date.parse(week + 'T17:00:00Z') + 2 * 86400000);
    assert.strictEqual(plan.streak, 1);
}

function testIndexWiresBreakthrough() {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
    const spin = src.slice(src.indexOf('exports.dailySpin'), src.indexOf('exports.pvpStoreAnswerKey'));
    assert.ok(spin.includes('bipBreakthrough.planStreak'));
    assert.ok(spin.includes('forcedTopTier'));
    assert.ok(spin.includes('claimFields'));
    assert.ok(spin.includes("source: 'bip_breakthrough'"));
}

testCatalog();
testSameBipPerWeek();
testRotation();
testNyDateKey();
testStreakAndClaim();
testMissedDayBreaks();
testIndexWiresBreakthrough();
testRulesAndChat();
console.log('test-bip-breakthrough: ok');

function testRulesAndChat() {
    const fs = require('fs');
    const rules = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
    const keys = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'), rules.indexOf('match /users/{userId}'));
    ['bipBreakthroughLastDay','bipBreakthroughStreak','bipBadges','coreContributorUntil','coreContributorTitle'].forEach(function (k) {
        assert.ok(keys.includes("'" + k + "'"), 'server-only missing ' + k);
    });
    assert.ok(rules.includes("'hasCoreContributor'"), 'chat allowlist hasCoreContributor');
    assert.ok(rules.includes('coreContributorUntil > request.time.toMillis()'), 'chat verifies until');
    const badges = fs.readFileSync(path.join(__dirname, '../badges.js'), 'utf8');
    assert.ok(badges.includes("id: 'bip_360'") && badges.includes('P2MR'));
    assert.ok(badges.includes("id: 'core_contributor'") && badges.includes('requiredBadge: null'));
}

