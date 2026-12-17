#!/usr/bin/env node
'use strict';
// Premium perks: monthly streak freezes, Premium / Founders' flair and badges.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const perks = require('../functions/src/premiumStreakFlair');
const streakBoard = require('../functions/src/streakBoard');
const badgeRules = require('../functions/src/badgeRules');

let passed = 0, failed = 0;
function t(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message)); }
}
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// Dec 17 2026, 12:00 UTC
const NOW = Date.UTC(2026, 11, 17, 12);
const DAY = 86400000;
const active = { subscriptionUntilMs: NOW + 10 * DAY, subscriptionPlan: 'monthly' };
const founders = { founders: true };
const expired = { subscriptionUntilMs: NOW - DAY, subscriptionPlan: 'monthly' };

t('allowance is one constant: 2 per month', function () {
    assert.strictEqual(perks.PREMIUM_STREAK_FREEZES_PER_MONTH, 2);
});

t('eligibility: active Premium, Founders, admin claim; not expired or frozen', function () {
    assert.strictEqual(perks.perkStatus(active, {}, NOW).eligible, true);
    assert.strictEqual(perks.perkStatus(founders, {}, NOW).founders, true);
    assert.strictEqual(perks.perkStatus(null, { admin: true }, NOW).eligible, true);
    assert.strictEqual(perks.perkStatus(expired, {}, NOW).eligible, false);
    assert.strictEqual(perks.perkStatus(Object.assign({ frozen: true }, active), {}, NOW).eligible, false);
    assert.strictEqual(perks.perkStatus(Object.assign({ revoked: true }, founders), {}, NOW).eligible, false);
    assert.strictEqual(perks.perkStatus(null, { admin: 'true' }, NOW).eligible, false);
});

t('flair: Premium with end, Founders distinct, admin gets Premium, ended = none', function () {
    const p = perks.flairFor(perks.perkStatus(active, {}, NOW));
    assert.deepStrictEqual(p, { kind: 'premium', expiresAtMs: NOW + 10 * DAY });
    assert.deepStrictEqual(perks.flairFor(perks.perkStatus(founders, {}, NOW)), { kind: 'founders', expiresAtMs: null });
    assert.deepStrictEqual(perks.flairFor(perks.perkStatus(null, { admin: true }, NOW)), { kind: 'premium', expiresAtMs: null });
    assert.strictEqual(perks.flairFor(perks.perkStatus(expired, {}, NOW)), null);
    assert.ok(perks.sameFlair(null, null));
    assert.ok(!perks.sameFlair(p, null));
    assert.ok(perks.sameFlair(p, { kind: 'premium', expiresAtMs: NOW + 10 * DAY }));
});

t('badges: Premium badge for Premium/admin, plus Founders badge for Founders; none when not eligible', function () {
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(active, {}, NOW)), ['premium_member']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(founders, {}, NOW)), ['premium_member', 'premium_founders']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(null, { admin: true }, NOW)), ['premium_member']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(expired, {}, NOW)), []);
});

t('badges are single-tier, cosmetic (0 XP, no Favor), and only granted verified by the server', function () {
    for (const id of ['premium_member', 'premium_founders']) {
        const r = badgeRules.ruleFor(id);
        assert.ok(r, id + ' in catalog');
        assert.strictEqual(r.cosmetic, true);
        assert.strictEqual(r.xp, 0);
        assert.strictEqual(r.sf, false);
    }
    const tiers = require('../functions/src/badgeTiers');
    assert.ok(!tiers.isTierId('premium_member') && !tiers.isTierId('premium_founders'));
    const idx = read('functions/index.js');
    assert.ok(idx.includes("awardBadge(db, admin, uid, bid, { verified: true, source: 'premium_perk' })"));
    assert.ok(read('functions/src/premium.js').includes("awardBadge(db, deps.admin, auth.uid, id, { verified: true, source: 'premium_perk' })"));
});

t('monthly refill: fresh month = full allowance, used counts down, never stacks', function () {
    assert.strictEqual(perks.freezesLeft({}, NOW), 2);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 1 } }, NOW), 1);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, NOW), 0);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 9 } }, NOW), 0);
    // January 2027: last month's record refills to 2, not 2 + leftover.
    const jan = Date.UTC(2027, 0, 5, 12);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 0 } }, jan), 2);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, jan), 2);
});

t('month key is America/New_York: Jan 1 03:00 UTC is still December in ET', function () {
    assert.strictEqual(perks.monthKey(Date.UTC(2027, 0, 1, 3)), '2026-12');
    assert.strictEqual(perks.monthKey(Date.UTC(2027, 0, 1, 6)), '2027-01');
});

const missOne = { lastVisit: '2026-12-15', streak: 9 };
t('Premium freeze applies on exactly one missed day with a streak to save', function () {
    assert.strictEqual(perks.premiumFreezeApplies(missOne, '2026-12-17', true, NOW), true);
    assert.strictEqual(perks.premiumFreezeApplies(missOne, '2026-12-17', false, NOW), false, 'not premium');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-16', streak: 9 }, '2026-12-17', true, NOW), false, 'no day missed');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-14', streak: 9 }, '2026-12-17', true, NOW), false, 'two days missed');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-15', streak: 0 }, '2026-12-17', true, NOW), false, 'nothing to save');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ streakFreezes: 1 }, missOne), '2026-12-17', true, NOW), false, 'shop freeze spent first');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, missOne), '2026-12-17', true, NOW), false, 'none left');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ premiumStreakFreezes: { month: '2026-11', used: 2 } }, missOne), '2026-12-17', true, NOW), true, 'refilled this month');
});

t('existing visit rule: without a shop freeze, one missed day resets to 1', function () {
    const step = streakBoard.nextVisitStreak(missOne, '2026-12-17');
    assert.strictEqual(step.streak, 1);
    assert.strictEqual(step.usedFreeze, false);
});

t('use record increments this month and notes the day', function () {
    assert.deepStrictEqual(perks.freezeUseRecord({}, '2026-12-17', NOW), { month: '2026-12', used: 1, lastUsedDay: '2026-12-17' });
    assert.deepStrictEqual(perks.freezeUseRecord({ premiumStreakFreezes: { month: '2026-12', used: 1 } }, '2026-12-17', NOW), { month: '2026-12', used: 2, lastUsedDay: '2026-12-17' });
    assert.deepStrictEqual(perks.freezeUseRecord({ premiumStreakFreezes: { month: '2026-11', used: 2 } }, '2026-12-17', NOW), { month: '2026-12', used: 1, lastUsedDay: '2026-12-17' });
});

t('streak board keeps a Premium streak alive on one missed day while a Premium freeze is left', function () {
    const u = { lastVisit: '2026-12-15', streak: 9, premiumFlair: { kind: 'premium', expiresAtMs: Date.now() + 5 * DAY } };
    assert.strictEqual(streakBoard.currentStreak(u, '2026-12-17'), 9);
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumFlair: null }), '2026-12-17'), 0);
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumFlair: { kind: 'premium', expiresAtMs: Date.now() - 1000 } }), '2026-12-17'), 0, 'Premium ended');
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { lastVisit: '2026-12-14' }), '2026-12-17'), 0, 'two missed days');
    const mk = perks.monthKey(Date.now());
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumStreakFreezes: { month: mk, used: 2 } }), '2026-12-17'), 0, 'none left');
    assert.strictEqual(streakBoard.currentStreak({ lastVisit: '2026-12-15', streak: 9, premiumFlair: { kind: 'founders', expiresAtMs: null } }, '2026-12-17'), 9);
});

t('recordDailyVisit decides the Premium freeze on the server and writes server-only fields', function () {
    const idx = read('functions/index.js');
    const start = idx.indexOf('exports.recordDailyVisit');
    const body = idx.slice(start, idx.indexOf('recordDailyVisit failed', start));
    assert.ok(body.includes("t.get(db.collection('premium_entitlements').doc(uid))"));
    assert.ok(body.includes('premiumPerks.perkStatus('));
    assert.ok(body.includes('context.auth.token'));
    assert.ok(body.includes('usedPremiumFreeze = true'));
    assert.ok(body.includes('updateData[premiumPerks.FREEZE_FIELD] = premiumPerks.freezeUseRecord('));
    assert.ok(!/data\.(premium|freeze)/.test(body), 'client input is not read');
});

t('premium.js writes the flair with the users.premium mirror (purchase, expiry sweep, revoke)', function () {
    const p = read('functions/src/premium.js');
    assert.ok(p.includes("tx.set(ref('users', r.uid), { premiumFlair: perkFlair.flairFor("));
    assert.ok(read('functions/index.js').includes("'premiumFlair',\n];"));
});

t('firestore.rules list the freeze and flair fields as server-only and not client-creatable', function () {
    const rules = read('firestore.rules');
    const so = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'), rules.indexOf('match /users/{userId}'));
    assert.ok(so.includes("'premiumStreakFreezes', 'premiumFlair'"));
    const users = rules.slice(rules.indexOf('match /users/{userId}'));
    const create = users.slice(users.indexOf('allow create:'), users.indexOf('allow update:'));
    assert.ok(!create.includes('premiumStreakFreezes') && !create.includes('premiumFlair'));
    const allow = rules.slice(rules.indexOf('function profileClientFields()'), rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(!allow.includes('premium'), 'premium fields are not client fields');
});

t('frontend shows flair in chat, profile and leaderboards from the public mirror', function () {
    assert.ok(read('utils.js').includes('window._premiumFlairFromProfile'));
    assert.ok(read('messaging.js').includes('window._premiumFlairHtml('));
    assert.ok(read('global-chat.js').includes('window._idBadgeSlotHtml(m.uid'));
    const rk = read('ranking.js');
    // XP, predictors, PvP rows and the PvP "you" row use the uid slot.
    assert.ok((rk.match(/_premiumFlairSlotHtml\(/g) || []).length >= 4);
    // Streak and Quest boards publish no uid; their rows carry the server-written flair kind.
    assert.strictEqual((rk.match(/_premiumFlairKindHtml\(entry\.pf\)/g) || []).length, 2);
    assert.ok(rk.includes('_premiumFreezeStatHtml(streak)'));
    assert.ok(rk.includes('Freeze used'));
    assert.ok(read('functions/src/streakBoard.js').includes('premiumFlairKind(row.premiumFlair)'));
    assert.ok(read('functions/src/questBoard.js').includes('premiumFlairKind(row.premiumFlair)'));
    // These two public boards still publish no uid.
    const sb = require('../functions/src/streakBoard');
    const qb = require('../functions/src/questBoard');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
