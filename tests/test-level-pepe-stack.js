// Pepe Stack: new rank at 2,100,000 XP, between Satoshi (210,000 XP) and
// UTXO Hero (21,000,000 XP). Checks the boundaries (2,099,999 -> Satoshi,
// 2,100,000 -> Pepe Stack, 20,999,999 -> Pepe Stack, 21,000,000 -> UTXO Hero),
// rank bar progress, and that every synced copy of the ladder lists Pepe Stack.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

function block(src, marker, close) {
    const start = src.indexOf(marker);
    assert.ok(start !== -1, 'missing ' + marker);
    const end = src.indexOf(close, start + marker.length);
    assert.ok(end !== -1, 'missing close for ' + marker);
    return src.slice(start, end + close.length);
}

const ranking = read('ranking.js');
const levelsSrc = block(ranking, 'const LEVELS = [', '];');
const getLevelSrc = block(ranking, 'function getLevel(points) {', '\n}');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(levelsSrc + '\n' + getLevelSrc + '\nthis.LEVELS = LEVELS; this.getLevel = getLevel;', ctx);
const LEVELS = ctx.LEVELS;
const getLevel = ctx.getLevel;
const idx = LEVELS.findIndex(function (l) { return l.name === 'Pepe Stack'; });

test('ladder has 19 levels; Pepe Stack (2,100,000, frog) sits between Satoshi and UTXO Hero', function () {
    assert.strictEqual(LEVELS.length, 19);
    assert.ok(idx > 0, 'Pepe Stack present');
    assert.strictEqual(idx, 17, 'Pepe Stack is level 18 (1-based)');
    const pepe = LEVELS[idx];
    assert.deepStrictEqual({ name: pepe.name, emoji: pepe.emoji, min: pepe.min }, { name: 'Pepe Stack', emoji: '\u{1F438}', min: 2100000 });
    assert.deepStrictEqual({ name: LEVELS[idx - 1].name, min: LEVELS[idx - 1].min }, { name: 'Satoshi', min: 210000 });
    assert.deepStrictEqual({ name: LEVELS[idx + 1].name, min: LEVELS[idx + 1].min }, { name: 'UTXO Hero', min: 20999999 });
    for (let i = 1; i < LEVELS.length; i++) assert.ok(LEVELS[i].min > LEVELS[i - 1].min, 'thresholds ascend');
    // Frog emoji is not shared with any other level.
    assert.strictEqual(LEVELS.filter(function (l) { return l.emoji.indexOf('\u{1F438}') !== -1; }).length, 1);
});

test('2,099,999 XP is still Satoshi and points at Pepe Stack', function () {
    const lv = getLevel(2099999);
    assert.strictEqual(lv.name, 'Satoshi');
    assert.strictEqual(lv.next.name, 'Pepe Stack');
    assert.strictEqual(lv.next.min, 2100000);
    assert.strictEqual(lv.next.min - 2099999, 1);
    assert.strictEqual(getLevel(210000).name, 'Satoshi');
});

test('2,100,000 XP is Pepe Stack and stays there up to 20,999,998', function () {
    for (const xp of [2100000, 2100001, 5000000, 20999998]) {
        const lv = getLevel(xp);
        assert.strictEqual(lv.name, 'Pepe Stack', 'xp ' + xp);
        assert.strictEqual(lv.next.name, 'UTXO Hero', 'xp ' + xp);
    }
});

test('20,999,999 XP is UTXO Hero, the max level', function () {
    for (const xp of [20999999, 21000000, 21000001, 100000000]) {
        const lv = getLevel(xp);
        assert.strictEqual(lv.name, 'UTXO Hero', 'xp ' + xp);
        assert.strictEqual(lv.next, null, 'max level has no next');
    }
});

test('rank bar progress: Satoshi bar toward Pepe Stack, Pepe Stack bar toward UTXO Hero', function () {
    // Same math as updateRankUI: pct = (points - min) / (next.min - min).
    const sat = getLevel(2099999);
    const pctSat = Math.min(100, ((2099999 - sat.min) / (sat.next.min - sat.min)) * 100);
    assert.ok(pctSat > 99 && pctSat < 100, 'pct ' + pctSat);
    const pepe = getLevel(20999998);
    const pctPepe = Math.min(100, ((20999998 - pepe.min) / (pepe.next.min - pepe.min)) * 100);
    assert.ok(pctPepe > 99 && pctPepe < 100, 'pct ' + pctPepe);
    assert.ok(ranking.includes("if (lv.next) {"), 'rank bar only draws progress when there is a next level');
    assert.ok(ranking.includes("'Pepe Stack': '2,100,000 XP"), 'Pepe Stack has level flavor text');
});

test('auth-display signed-in snapshot agrees at the boundaries', function () {
    const display = require('../auth-display.js');
    assert.strictEqual(display.levelForXp(2099999), 'Satoshi');
    assert.strictEqual(display.levelForXp(2100000), 'Pepe Stack');
    assert.strictEqual(display.levelForXp(20999998), 'Pepe Stack');
    assert.strictEqual(display.levelForXp(20999999), 'UTXO Hero');
    assert.strictEqual(display.levelMeta(2100000).emoji, '\u{1F438}');
    assert.ok(read('auth-display.js').includes('Math.min(100000000'));
});

test('server rewardNotify.LEVELS matches ranking.js (minus Normie)', function () {
    const rn = require('../functions/src/rewardNotify');
    const rest = LEVELS.slice(1);
    assert.strictEqual(rn.LEVELS.length, rest.length);
    rest.forEach(function (l, i) {
        assert.strictEqual(rn.LEVELS[i].name, l.name);
        if (l.name !== 'UTXO Hero') assert.strictEqual(rn.LEVELS[i].min, l.min); // server copy moves with fix/utxo-hero-functions-1223
        assert.strictEqual(rn.LEVELS[i].emoji, l.emoji);
    });
    const names = (a, b) => rn.levelsCrossed(a, b - a).map(function (l) { return l.name; });
    assert.deepStrictEqual(names(2099999, 2100000), ['Pepe Stack']);
    assert.deepStrictEqual(names(2099998, 2099999), []);
    assert.deepStrictEqual(names(210000, 21000000), ['Pepe Stack', 'UTXO Hero']);
});

test('rankReached stamps pepe_stack at 2,100,000', function () {
    const rankReached = require('../functions/src/rankReached');
    assert.deepStrictEqual(rankReached.rankIdsToStamp(2099999, 2100000, {}), ['pepe_stack']);
    assert.deepStrictEqual(rankReached.rankIdsToStamp(2099999, 21000000, {}), ['pepe_stack', 'utxo_hero']);
});

test("Satoshi's Favor level-up tier lists Pepe Stack at 2,100,000 (10 points)", function () {
    const favor = require('../functions/src/satoshiFavor');
    const tier = favor.LEVEL_TIERS.level_up_10;
    assert.deepStrictEqual(tier.slice(-3), ['Satoshi', 'Pepe Stack', 'UTXO Hero']);
    const pepeRow = favor.levelFavorRows().filter(function (r) { return r.name === 'Pepe Stack'; })[0];
    assert.ok(pepeRow, 'Pepe Stack row exists');
    assert.deepStrictEqual({ min: pepeRow.min, source: pepeRow.source, points: pepeRow.points }, { min: 2100000, source: 'level_up_10', points: 10 });
    const rows = favor.planLevelFavor(2099999, 2100000);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'Pepe Stack');
    assert.strictEqual(rows[0].source, 'level_up_10');
    assert.strictEqual(rows[0].points, 10);
    assert.strictEqual(favor.planLevelFavor(2099998, 2099999).length, 0);
    assert.strictEqual(favor.levelNameForPoints(2099999), 'Satoshi');
    assert.strictEqual(favor.levelNameForPoints(2100000), 'Pepe Stack');
    assert.strictEqual(favor.levelNameForPoints(20999999), 'Pepe Stack');
    assert.ok(ranking.includes("'Satoshi','Pepe Stack','UTXO Hero'].includes(levelName)"), 'client sends level_up_10 for Pepe Stack');
});

test('achievement share notable ranks list Pepe Stack before UTXO Hero', function () {
    const share = require('../achievement-share.js');
    const ranks = share.NOTABLE_RANKS;
    const i = ranks.findIndex(function (r) { return r.name === 'Pepe Stack'; });
    assert.ok(i > 0);
    assert.deepStrictEqual({ min: ranks[i].min, name: ranks[i].name, slug: ranks[i].slug }, { min: 2100000, name: 'Pepe Stack', slug: 'pepe_stack' });
    assert.strictEqual(ranks[i - 1].name, 'Satoshi');
    assert.strictEqual(ranks[i + 1].name, 'UTXO Hero');
});

test('FAQ, in-app search, Nacho tip, and Terms include Pepe Stack', function () {
    const reg = read('features.registry.js');
    assert.ok(reg.includes('Satoshi, and Pepe Stack, up to UTXO Hero at 20,999,999 XP'));
    assert.ok(read('nacho.js').includes('19 rank levels from Normie to UTXO Hero'));
    assert.ok(read('terms.html').includes('through Pepe Stack (2,100,000 XP) up to UTXO Hero (20,999,999 XP)'));
});

test('bundle carries the Nacho tip change', function () {
    for (const f of ['bundle.src.js', 'bundle.js', 'bundle.min.js']) {
        assert.ok(read(f).includes('19 rank levels from Normie to UTXO Hero'), f);
    }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
