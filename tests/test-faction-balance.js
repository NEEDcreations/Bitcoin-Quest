// Faction race balance: scaling underdog boost, join bonus, per-member average, race reset plan.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const b = require('../functions/src/factionBalance');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}
const NOW = Date.UTC(2026, 10, 5);
// gap 1,698 -> next-race multiplier 1 + 1698/1000 = 2.698 (Phil, Dec 23, 7:13 PM ET: 1x per 1,000 behind, 3x total max)
const live = { cyber_hornets: 7259, honey_badgers: 5561, members_cyber_hornets: 60, members_honey_badgers: 40 };
// Same scores in the next race (race2), where the scaling boost applies.
const r2 = (t) => Object.assign({ raceId: 'race2' }, t);
const next = r2(live);
// Current race as of Dec 23, 2026, 5:03 PM ET. No raceId on the live doc, so it is race1.
const race1Now = { cyber_hornets: 9835.75, honey_badgers: 6618, unaffiliated: 0 };

test('next race: trailing faction gets 1 + gap/1,000', () => {
    assert.strictEqual(b.underdogMultiplier(next, 'honey_badgers'), 2.698);
    const r = b.racePoints(1, 'honey_badgers', next, { faction: 'honey_badgers' }, NOW);
    assert.strictEqual(r.points, 2.7); assert.ok(r.underdog);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', next, {}, NOW).points, 26.98);
});
test('next race: Phil\'s check values, no join bonus: 0 = 1x, 500 = 1.5x, 1,000 = 2x, 2,000+ = 3x', () => {
    const g = (gap) => r2({ cyber_hornets: 10000 + gap, honey_badgers: 10000 });
    const m = (gap) => b.racePoints(10, 'honey_badgers', g(gap), {}, NOW).points / 10;
    assert.strictEqual(m(0), 1);
    assert.strictEqual(m(500), 1.5);
    assert.strictEqual(m(1000), 2);
    assert.strictEqual(m(2000), 3);
    assert.strictEqual(m(2001), 3);
    assert.strictEqual(m(5000), 3);
    // ties and the leader: 1x
    assert.strictEqual(b.racePoints(10, 'cyber_hornets', g(0), {}, NOW).points, 10);
    assert.strictEqual(b.racePoints(10, 'cyber_hornets', g(500), {}, NOW).points, 10);
});
test('next race: Phil\'s check values with the join bonus: 0 = 1.25x, 1,000 = 2.5x, 1,400+ = 3x', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    const g = (gap) => r2({ cyber_hornets: 10000 + gap, honey_badgers: 10000 });
    const m = (gap, t) => b.racePoints(10, 'honey_badgers', t || g(gap), u, NOW).points / 10;
    assert.strictEqual(m(0), 1.25);
    assert.strictEqual(m(1000), 2.5);
    assert.strictEqual(m(1400), 3);
    assert.strictEqual(m(1401), 3);
    assert.strictEqual(m(2000), 3);
    assert.strictEqual(m(9000), 3);
    // leader / tie with the join bonus: 1.25x
    assert.strictEqual(b.racePoints(10, 'cyber_hornets', g(0), { faction: 'cyber_hornets', factionBonusUntil: NOW + 1000 }, NOW).points, 12.5);
    assert.strictEqual(b.racePoints(10, 'cyber_hornets', g(500), { faction: 'cyber_hornets', factionBonusUntil: NOW + 1000 }, NOW).points, 12.5);
});
test('next race: just below and just above the 3x cap, with and without the join bonus', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    const g = (gap) => r2({ cyber_hornets: gap, honey_badgers: 0 });
    // no join bonus: cap reached at 2,000 behind
    assert.strictEqual(b.cappedTotal(1 + 1999 / 1000, false), 2.999);
    assert.strictEqual(b.cappedTotal(1 + 2000 / 1000, false), 3);
    assert.strictEqual(b.cappedTotal(1 + 2001 / 1000, false), 3);
    assert.strictEqual(b.racePoints(100, 'honey_badgers', g(1999), {}, NOW).points, 299.9);
    assert.strictEqual(b.racePoints(100, 'honey_badgers', g(2000), {}, NOW).points, 300);
    assert.strictEqual(b.racePoints(100, 'honey_badgers', g(2001), {}, NOW).points, 300);
    // join bonus: cap reached at 1,400 behind; 1,399 is 2.399 x 1.25 = 2.99875
    assert.ok(Math.abs(b.cappedTotal(1 + 1399 / 1000, true) - 2.99875) < 1e-12);
    assert.strictEqual(b.cappedTotal(1 + 1400 / 1000, true), 3);
    assert.strictEqual(b.cappedTotal(1 + 1401 / 1000, true), 3);
    assert.strictEqual(b.racePoints(10000, 'honey_badgers', g(1399), u, NOW).points, 29987.5);
    assert.strictEqual(b.racePoints(10000, 'honey_badgers', g(1400), u, NOW).points, 30000);
    assert.strictEqual(b.racePoints(10000, 'honey_badgers', g(1401), u, NOW).points, 30000);
    // The cap is on the total AFTER the join bonus: capping only the underdog part
    // would give 3 x 1.25 = 3.75 here.
    assert.strictEqual(b.racePoints(10, 'honey_badgers', g(5000), u, NOW).points, 30);
    assert.strictEqual(b.MAX_TOTAL_MULT, 3);
    // nobody ever goes above 3x, any gap, any bonus state, any head start
    [0, 1, 99, 500, 999, 1399, 1400, 1999, 2000, 4321, 10000].forEach((gap) => [u, {}].forEach((user) => [0, 500, 995].forEach((used) => {
        const t = Object.assign(g(gap), { headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 }, headStartUsed_race2: used });
        const r = b.racePoints(10, 'honey_badgers', t, user, NOW);
        assert.ok(r.points <= 30 + 1e-9, JSON.stringify({ gap, used, points: r.points }));
    })));
});
test('leader gets no boost (race1 and next race)', () => {
    [live, next, race1Now, r2(race1Now)].forEach((t) => {
        assert.strictEqual(b.racePoints(1, 'cyber_hornets', t, { faction: 'cyber_hornets' }, NOW).points, 1);
        assert.strictEqual(b.underdogMultiplier(t, 'cyber_hornets'), 1);
    });
});
test('next race: boost still applies when the gap is under 1,000, and eases off when close', () => {
    const close = r2({ cyber_hornets: 7000, honey_badgers: 6001 }); // gap 999
    assert.strictEqual(b.underdogMultiplier(close, 'honey_badgers'), 1.999);
    assert.strictEqual(b.racePoints(1, 'honey_badgers', close, {}, NOW).points, 2);
    const nearly = r2({ cyber_hornets: 2, honey_badgers: 1 }); // gap 1
    assert.strictEqual(b.underdogMultiplier(nearly, 'honey_badgers'), 1.001);
    const small = r2({ cyber_hornets: 100.5, honey_badgers: 100 }); // gap 0.5
    assert.strictEqual(b.underdogMultiplier(small, 'honey_badgers'), 1.0005);
    assert.strictEqual(b.underdogMultiplier(r2({ cyber_hornets: 5, honey_badgers: 5 }), 'honey_badgers'), 1);
});
test('next race: gap of exactly 1,000 is 2x', () => {
    const edge = r2({ cyber_hornets: 2000, honey_badgers: 1000 });
    assert.strictEqual(b.underdogMultiplier(edge, 'honey_badgers'), 2);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', edge, {}, NOW).points, 20);
});
test('next race: cap edge. 1,999 is 2.999x, 2,000 is exactly 3x, anything above stays at 3x', () => {
    const g = (gap) => r2({ cyber_hornets: gap, honey_badgers: 0 });
    assert.strictEqual(b.MAX_TOTAL_MULT, 3);
    assert.strictEqual(b.underdogMultiplier(g(1999), 'honey_badgers'), 2.999);
    assert.strictEqual(b.underdogMultiplier(g(2000), 'honey_badgers'), 3);
    assert.strictEqual(b.underdogMultiplier(g(2001), 'honey_badgers'), 3);
    assert.strictEqual(b.underdogMultiplier(g(3000), 'honey_badgers'), 3);
    assert.strictEqual(b.underdogMultiplier(g(4000), 'honey_badgers'), 3);
    assert.strictEqual(b.underdogMultiplier(g(8000), 'honey_badgers'), 3);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', g(2000), {}, NOW).points, 30);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', g(8000), {}, NOW).points, 30);
    // Later races keep the same cap.
    assert.strictEqual(b.underdogMultiplier({ raceId: 'race3', cyber_hornets: 8000, honey_badgers: 0 }, 'honey_badgers'), 3);
    assert.strictEqual(b.underdogMultiplier({ raceId: 'race12', cyber_hornets: 500, honey_badgers: 0 }, 'honey_badgers'), 1.5);
});
test('race1 is unchanged: same race points as live gh-pages for every gap, join bonus and head start case', () => {
    const { execFileSync } = require('child_process');
    const liveSrc = execFileSync('git', ['show', 'origin/gh-pages:functions/src/factionBalance.js'], { cwd: root, encoding: 'utf8' });
    const livePath = path.join(require('os').tmpdir(), 'live-factionBalance-' + process.pid + '.js');
    fs.writeFileSync(livePath, liveSrc);
    const L = require(livePath);
    fs.unlinkSync(livePath);
    const gaps = [-3000, -1000, -1, 0, 0.5, 1, 250, 998, 999, 999.99, 1000, 1000.01, 1500, 1698, 1999, 2000, 2500, 3217.75, 4000, 6618, 9835.75];
    const ids = [undefined, null, '', 'race1'];
    const users = [{}, { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 }, { faction: 'honey_badgers', factionBonusUntil: NOW - 1 }];
    let cases = 0;
    ids.forEach((id) => gaps.forEach((gap) => users.forEach((u) => [1, 10, 0.25].forEach((base) => {
        const t = { cyber_hornets: Math.max(0, 5000 + gap), honey_badgers: Math.max(0, 5000 - gap) };
        if (id !== undefined) t.raceId = id;
        ['honey_badgers', 'cyber_hornets'].forEach((f) => {
            assert.deepStrictEqual(b.racePoints(base, f, t, u, NOW), L.racePoints(base, f, t, u, NOW), JSON.stringify({ id, gap, base, f }));
            assert.strictEqual(b.underdogActive(t, f), L.underdogActive(t, f));
            cases++;
        });
    }))));
    assert.ok(cases > 1000, 'cases ' + cases);
    // Today's race: Badgers trail by 3,217.75, so live 1.2x, not the next race's 3x rule.
    assert.strictEqual(b.underdogMultiplier(race1Now, 'honey_badgers'), 1.2);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', race1Now, {}, NOW).points, 12);
    assert.strictEqual(b.publicFactionTotals(race1Now).underdogMult, 1.2);
    // race1 after it is decided but before the next race starts: still the live rule.
    const decided = Object.assign({}, race1Now, { raceId: 'race1', headStart: { faction: 'honey_badgers', afterRaceId: 'race1' } });
    assert.strictEqual(b.racePoints(10, 'honey_badgers', decided, {}, NOW).points, 12);
    console.log('   race1 cases compared with gh-pages: ' + cases);
});
test('next race is boosted: same gap, race1 gets 1.2x, race2 gets up to 3x', () => {
    assert.strictEqual(b.underdogMultiplier(r2(race1Now), 'honey_badgers'), 3);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', r2(race1Now), {}, NOW).points, 30);
    const gap999 = { cyber_hornets: 7000, honey_badgers: 6001 };
    assert.strictEqual(b.underdogMultiplier(gap999, 'honey_badgers'), 1);
    assert.strictEqual(b.underdogMultiplier(r2(gap999), 'honey_badgers'), 1.999);
    assert.strictEqual(b.isLegacyBoostRace({}), true);
    assert.strictEqual(b.isLegacyBoostRace({ raceId: 'race1' }), true);
    assert.strictEqual(b.isLegacyBoostRace({ raceId: 'race2' }), false);
});
test('join bonus stacks only inside its window and for the same faction', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    // next race: 2.698 * 1.25 = 3.3725, capped at the 3x total
    assert.strictEqual(b.racePoints(1, 'honey_badgers', next, u, NOW).points, 3);
    assert.strictEqual(b.racePoints(1, 'honey_badgers', next, u, NOW + 2000).points, 2.7);
    // below the cap: gap 800 -> 1.8 x 1.25 = 2.25
    const g800 = r2({ cyber_hornets: 800, honey_badgers: 0 });
    assert.strictEqual(b.racePoints(1, 'honey_badgers', g800, u, NOW).points, 2.25);
    assert.strictEqual(b.racePoints(1, 'cyber_hornets', next, u, NOW).points, 1);
    // race1: live 1.2 * 1.25 = 1.5
    assert.strictEqual(b.racePoints(1, 'honey_badgers', live, u, NOW).points, 1.5);
    assert.strictEqual(b.racePoints(1, 'honey_badgers', live, u, NOW + 2000).points, 1.2);
});
test('next race: join bonus applies on top, and the 3x cap covers the total, max 3x', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    const far = r2({ cyber_hornets: 8000, honey_badgers: 0 });
    const r = b.racePoints(10, 'honey_badgers', far, u, NOW);
    assert.strictEqual(r.points, 30);
    assert.strictEqual(r.points / 10, b.MAX_TOTAL_MULT);
    assert.strictEqual(b.JOIN_BONUS_MULT, 1.25);
    // gap 1,200: 2.2 x 1.25 = 2.75, under the cap
    assert.strictEqual(b.racePoints(10, 'honey_badgers', r2({ cyber_hornets: 1200, honey_badgers: 0 }), u, NOW).points, 27.5);
});
test('no faction earns base points only', () => {
    assert.strictEqual(b.racePoints(3, null, live, {}, NOW).points, 3);
});
test('bad base is zero', () => {
    assert.strictEqual(b.racePoints(-5, 'honey_badgers', live, {}, NOW).points, 0);
    assert.strictEqual(b.racePoints('x', 'honey_badgers', live, {}, NOW).points, 0);
});
test('smaller faction uses members, then score', () => {
    assert.strictEqual(b.smallerFaction(live), 'honey_badgers');
    assert.strictEqual(b.smallerFaction({ cyber_hornets: 5, honey_badgers: 9 }), 'cyber_hornets');
    assert.strictEqual(b.smallerFaction({}), null);
});
test('per-member average', () => {
    assert.strictEqual(b.perMember(live, 'cyber_hornets'), 121);
    assert.strictEqual(b.perMember(live, 'honey_badgers'), 139);
    assert.strictEqual(b.perMember({}, 'honey_badgers'), 0);
});
test('rules block client writes to join time and bonus window', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes("'factionJoinedAt', 'factionBonusUntil'"));
    assert.ok(/match \/satoshiFavor\/factionTotals \{\s*allow read: if true;\s*allow write: if false;/.test(rules));
});
test('every server Favor write uses race points', () => {
    ['satoshiFavor.js', 'awardBadge.js', 'collectionBonus.js'].forEach((f) => {
        const src = fs.readFileSync(path.join(root, 'functions/src', f), 'utf8');
        assert.ok(src.includes('racePoints('), f);
    });
});
test('public totals include the scaling multiplier and no member counts', () => {
    const pub = b.publicFactionTotals(next);
    assert.strictEqual(pub.underdog, 'honey_badgers');
    assert.strictEqual(pub.underdogMult, 2.698);
    assert.strictEqual(pub.cyber_hornets, 7259);
    assert.strictEqual(pub.honey_badgers, 5561);
    assert.ok(!('members_cyber_hornets' in pub));
    assert.ok(!('members_honey_badgers' in pub));
    const close = b.publicFactionTotals(r2({ cyber_hornets: 10, honey_badgers: 9 }));
    assert.strictEqual(close.underdog, 'honey_badgers');
    assert.strictEqual(close.underdogMult, 1.001);
    const race1pub = b.publicFactionTotals(live); // no raceId: race1, live rule
    assert.strictEqual(race1pub.underdog, 'honey_badgers');
    assert.strictEqual(race1pub.underdogMult, 1.2);
    const race1close = b.publicFactionTotals({ cyber_hornets: 10, honey_badgers: 9 });
    assert.strictEqual(race1close.underdog, null);
    assert.strictEqual(race1close.underdogMult, 1);
    const tied = b.publicFactionTotals(r2({ cyber_hornets: 10, honey_badgers: 10 }));
    assert.strictEqual(tied.underdog, null);
    assert.strictEqual(tied.underdogMult, 1);
});
// Loser head start: 1.1x on the first 1,000 base points of the NEXT race.
const hs = (extra) => Object.assign({ raceId: 'race2', cyber_hornets: 0, honey_badgers: 0,
    headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 } }, extra || {});
test('head start: 1.1x for the loser in the next race', () => {
    const r = b.racePoints(10, 'honey_badgers', hs(), {}, NOW);
    assert.strictEqual(r.points, 11); assert.ok(r.headStart);
    assert.strictEqual(r.headStartField, 'headStartUsed_race2'); assert.strictEqual(r.headStartBase, 10);
});
test('head start: not for the winner, not during the race that set it', () => {
    assert.strictEqual(b.racePoints(10, 'cyber_hornets', hs(), {}, NOW).points, 10);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ raceId: 'race1' }), {}, NOW).points, 10);
});
test('head start: ends after the first 1,000 base points (partial slice)', () => {
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ headStartUsed_race2: 995 }), {}, NOW).points, 10.5);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ headStartUsed_race2: 1000 }), {}, NOW).points, 10);
});
test('head start + underdog: max of the two, never multiplied', () => {
    // next race, gap 1,500 -> 2.5x, which is higher than 1.1x
    const r = b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 1500 }), {}, NOW);
    assert.strictEqual(r.points, 25);
    // next race, gap 50 -> 1.05x, below 1.1x, so the head start 1.1x applies
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 50 }), {}, NOW).points, 11);
    // next race, gap 100 -> 1.1x, equal to the head start
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 100 }), {}, NOW).points, 11);
    // next race at the cap: 3x, not 3 x 1.1
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 5000 }), {}, NOW).points, 30);
    // partial slice: 5 base points inside the head start at 1.1x, 5 outside at 1.05x
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 50, headStartUsed_race2: 995 }), {}, NOW).points, 10.75);
});
test('head start with the join bonus stays inside the 3x total', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    // 0-0: head start 1.1 x 1.25 = 1.375
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs(), u, NOW).points, 13.75);
    // gap 50: max(1.05, 1.1) x 1.25 = 1.375
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 50 }), u, NOW).points, 13.75);
    // gap 1,500: max(2.5, 1.1) x 1.25 = 3.125, capped at 3
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 1500 }), u, NOW).points, 30);
    // gap 5,000: capped at 3, never 3 x 1.1 or 3 x 1.25
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 5000 }), u, NOW).points, 30);
    // partial slice with join bonus: 5 at 1.375, 5 at 1.05 x 1.25 = 1.3125 -> 6.875 + 6.5625
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs({ cyber_hornets: 50, headStartUsed_race2: 995 }), u, NOW).points, 13.44);
});
test('next race starts boosted: reset from a decided race1 gives race2, which uses the 3x-capped boost', () => {
    const decided = Object.assign({}, race1Now, {
        raceId: 'race1',
        headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 },
    });
    const plan = b.planRaceReset(decided);
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.nextRaceId, 'race2');
    const started = Object.assign({}, decided, plan.write);
    assert.strictEqual(b.isLegacyBoostRace(started), false);
    // 0-0 at the start: head start 1.1x for the loser
    assert.strictEqual(b.racePoints(10, 'honey_badgers', started, {}, NOW).points, 11);
    // Badgers fall behind by 3,000: 3x (capped)
    const behind = Object.assign({}, started, { cyber_hornets: 3000, honey_badgers: 0, headStartUsed_race2: 1000 });
    assert.strictEqual(b.underdogMultiplier(behind, 'honey_badgers'), 3);
});
test('head start + join bonus: join bonus still applies on top', () => {
    const u = { faction: 'honey_badgers', factionBonusUntil: NOW + 1000 };
    assert.strictEqual(b.racePoints(10, 'honey_badgers', hs(), u, NOW).points, 13.75);
});
test('planRaceReset starts the next race only after a decision', () => {
    const decided = {
        raceId: 'race1', cyber_hornets: 8000, honey_badgers: 5000, unaffiliated: 2346,
        headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 },
    };
    const plan = b.planRaceReset(decided);
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.nearTarget, false);
    assert.strictEqual(plan.currentRaceId, 'race1');
    assert.strictEqual(plan.nextRaceId, 'race2');
    assert.strictEqual(plan.headStartFaction, 'honey_badgers');
    assert.strictEqual(plan.previousTotals.cyber_hornets, 8000);
    assert.strictEqual(plan.previousTotals.honey_badgers, 5000);
    assert.strictEqual(plan.previousTotals.unaffiliated, 2346);
    assert.deepStrictEqual(plan.write, { raceId: 'race2', cyber_hornets: 0, honey_badgers: 0, unaffiliated: 0, headStartUsed_race2: 0 });
    const next = Object.assign({}, decided, plan.write);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', next, {}, NOW).points, 11);
    assert.strictEqual(b.planRaceReset({ raceId: 'race1', cyber_hornets: 100, honey_badgers: 50 }).ok, false);
    assert.strictEqual(b.planRaceReset(next).ok, false);
    assert.strictEqual(b.nextRaceId({ raceId: 'race12' }), 'race13');
});
test('planRaceReset allows a decided near-finish race (the 10% guard is gone) and still refuses an undecided one', () => {
    const near = {
        raceId: 'race1', cyber_hornets: 10000, honey_badgers: 6352.2, unaffiliated: 2346,
        headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 },
    };
    const refused = b.planRaceReset(near);
    assert.strictEqual(refused.ok, true); // decided, winner at 10,000: a normal reset
    assert.strictEqual(refused.nearTarget, true);
    const forced = b.planRaceReset(near);
    assert.strictEqual(forced.ok, true);
    assert.strictEqual(forced.nearTarget, true);
    assert.deepStrictEqual(forced.write, { raceId: 'race2', cyber_hornets: 0, honey_badgers: 0, unaffiliated: 0, headStartUsed_race2: 0 });
    const next = Object.assign({}, near, forced.write);
    assert.strictEqual(b.racePoints(10, 'honey_badgers', next, {}, NOW).points, 11);
    const line = {
        raceId: 'race1', cyber_hornets: 9000, honey_badgers: 100,
        headStart: { faction: 'honey_badgers', afterRaceId: 'race1' },
    };
    assert.strictEqual(b.planRaceReset(line).ok, true);
    assert.strictEqual(b.planRaceReset(Object.assign({}, line, { cyber_hornets: 8999 })).ok, true);
    // force does not bypass an undecided race
    assert.strictEqual(b.planRaceReset({ raceId: 'race1', cyber_hornets: 10000 }, { force: true }).ok, false);
});
test('reset script is dry-run first and refuses the live project', () => {
    const src = fs.readFileSync(path.join(root, 'functions/scripts/reset_faction_race.js'), 'utf8');
    assert.ok(src.includes("process.argv.includes('--apply')"));
    assert.ok(src.includes("bitcoin-education-archive"));
    assert.ok(src.includes('Refusing --apply on the live project'));
    assert.ok(!src.includes("includes('--force')"));
    assert.ok(!src.includes('force: FORCE'));
    assert.ok(src.indexOf("if (!APPLY)") < src.indexOf("doc('factionTotals').set") || src.indexOf('if (!APPLY)') < src.indexOf('.set(plan.write') || src.indexOf('if (!APPLY)') < src.indexOf("doc('factionTotals')"));
    assert.ok(src.includes('planRaceReset'));
    assert.ok(!/members_/.test(src));
    assert.ok(!/\buid\b/.test(src));
    assert.ok(src.includes("require.main === module"));
});
test('scoreboard keeps the live race1 copy and describes the 3x scaling boost for later races', () => {
    const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
    assert.ok(quests.includes('gap / 1000'));
    assert.ok(!quests.includes('gap / 2000'));
    assert.ok(quests.includes('var MAX_TOTAL_MULT = 3'));
    assert.ok(!quests.includes('var MAX_UNDERDOG_MULT'));
    assert.ok(!/2\.5× for new joiners/.test(quests));
    assert.ok(!/up to 2×/.test(quests));
    assert.ok(quests.includes('Underdog boost'));
    assert.ok(quests.includes("String(data.raceId || 'race1') === 'race1'"));
    assert.ok(quests.includes('id="sfUnderdogRule"'));
    assert.ok(quests.includes('while a faction trails by 1,000 or more, its new points count 1.2×'));
    assert.ok(quests.includes("up to ' + MAX_TOTAL_MULT + '× in total, including the join bonus"));
    assert.ok(!quests.includes('members_'));
});

// Server/client agreement: run the scoreboard's own boost code from quests.js
// against the server multiplier for many scores, in race1 and later races.
function clientBoostBlock() {
    const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
    const start = quests.indexOf('// Keep in sync with functions/src/factionBalance.js. A missing raceId');
    const end = quests.indexOf('        });', start);
    assert.ok(start > 0 && end > start, 'scoreboard boost block found');
    const block = quests.slice(start, end);
    return block.slice(0, block.lastIndexOf('}')); // drop the closing brace of if (boostEl)
}
function runClient(block, data, f) {
    const els = {};
    const mk = () => ({ style: {}, textContent: '', innerHTML: '' });
    const key = f === 'cyber_hornets' ? 'Hornets' : 'Badgers';
    els['sfBoost' + key] = mk();
    els.sfUnderdogRule = mk();
    const document = { getElementById: (id) => els[id] || null };
    const mine = Number(data[f]) || 0, theirs = Number(data[f === 'cyber_hornets' ? 'honey_badgers' : 'cyber_hornets']) || 0;
    new Function('document', 'data', 'f', 'mine', 'theirs', 'var boostEl = document.getElementById("sfBoost' + key + '");\n' + block)(document, data, f, mine, theirs);
    const el = els['sfBoost' + key];
    const shown = el.style.display === 'block';
    const m = shown ? Number(String(el.textContent).replace(/[^0-9.]/g, '')) : 1;
    return { shown: shown, mult: m, rule: els.sfUnderdogRule.innerHTML };
}
test('server and scoreboard agree on the boost for race1 and later races', () => {
    const block = clientBoostBlock();
    const gaps = [-3000, -1000, -1, 0, 0.5, 1, 100, 250, 998, 999, 1000, 1200, 1500, 1698, 1999, 2000, 2001, 2500, 3217.75, 4000, 6000, 9835.75];
    const ids = [undefined, 'race1', 'race2', 'race3'];
    let n = 0;
    ids.forEach((id) => gaps.forEach((gap) => ['honey_badgers', 'cyber_hornets'].forEach((f) => {
        const hi = 6000 + Math.max(0, gap), lo = 6000 - Math.max(0, -gap);
        const data = f === 'honey_badgers' ? { cyber_hornets: hi, honey_badgers: lo } : { cyber_hornets: lo, honey_badgers: hi };
        if (id !== undefined) data.raceId = id;
        const serverMult = b.underdogMultiplier(data, f);
        const c = runClient(block, data, f);
        const legacy = !id || id === 'race1';
        // From race2 on, the label is hidden when the shown value rounds to 1.
        const serverActive = b.underdogActive(data, f) && (legacy || Math.round(serverMult * 100) / 100 > 1);
        assert.strictEqual(c.shown, serverActive, JSON.stringify({ id, gap, f }));
        assert.ok(Math.abs(c.mult - Math.round(serverMult * 100) / 100) < 1e-9, JSON.stringify({ id, gap, f, client: c.mult, server: serverMult }));
        assert.ok(legacy ? c.rule.includes('trails by 1,000 or more') : c.rule.includes('up to 3×'), 'rule text ' + id);
        n++;
    })));
    // today's race on the scoreboard: Badgers show the live 1.2x
    const today = runClient(block, race1Now, 'honey_badgers');
    assert.ok(today.shown); assert.strictEqual(today.mult, 1.2);
    console.log('   server/client cases: ' + n);
});
test('reset plan zeros unaffiliated and keeps the old value in previousTotals; no contributor row is touched', () => {
    const decided = {
        raceId: 'race1', cyber_hornets: 10000, honey_badgers: 6352.2, unaffiliated: 2346,
        headStart: { faction: 'honey_badgers', afterRaceId: 'race1', mult: 1.1, points: 1000 },
    };
    const plan = b.planRaceReset(decided);
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.write.unaffiliated, 0);
    assert.strictEqual(plan.previousTotals.unaffiliated, 2346);
    const started = Object.assign({}, decided, plan.write);
    assert.strictEqual(started.unaffiliated, 0);
    assert.strictEqual(started.raceId, 'race2');
    const script = fs.readFileSync(path.join(root, 'functions/scripts/reset_faction_race.js'), 'utf8');
    assert.ok(!script.includes('contributors'), 'reset script never touches contributor rows');
    const bal = fs.readFileSync(path.join(root, 'functions/src/factionBalance.js'), 'utf8');
    assert.ok(!bal.includes('contributors'), 'planRaceReset never touches contributor rows');
    assert.ok(script.includes("' -> 0'"));
});
test('scoreboard hides the next-race boost label when it would show 1x (gaps 0, 4, 5, 10; gap 5 gives 1.005, which the label rounds to 1); race1 label unchanged', () => {
    const block = clientBoostBlock();
    const at = (gap, id) => { const d = { cyber_hornets: 6000 + gap, honey_badgers: 6000 }; if (id) d.raceId = id; return d; };
    [undefined, 'race1'].forEach((id) => {
        [0, 4, 5, 10, 999].forEach((gap) => {
            const c = runClient(block, at(gap, id), 'honey_badgers');
            assert.strictEqual(c.shown, false, 'race1 gap ' + gap);
        });
        const live = runClient(block, at(1000, id), 'honey_badgers');
        assert.ok(live.shown); assert.strictEqual(live.mult, 1.2);
    });
    [['race2', 0, false, null], ['race2', 4, false, null], ['race2', 4.9, false, null], ['race2', 5, false, null], ['race2', 5.1, true, 1.01], ['race2', 10, true, 1.01],
     ['race3', 4, false, null], ['race3', 5, false, null], ['race3', 5.1, true, 1.01] ].forEach(([id, gap, shown, mult]) => {
        const c = runClient(block, at(gap, id), 'honey_badgers');
        assert.strictEqual(c.shown, shown, id + ' gap ' + gap);
        if (shown) assert.strictEqual(c.mult, mult, id + ' gap ' + gap + ' label');
        // the leader never shows a boost
        assert.strictEqual(runClient(block, at(gap, id), 'cyber_hornets').shown, false);
    });
    // scoring itself is unchanged for small gaps: gap 4 still earns 1.004x
    assert.strictEqual(b.racePoints(1000, 'honey_badgers', at(4, 'race2'), {}, NOW).points, 1004);
});
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
