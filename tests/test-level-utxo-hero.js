// UTXO Hero: top rank at 20,999,999 XP (Phil, Dec 21, 2026; was 21,000,000), one above Pepe Stack (2,100,000 XP).
// Checks the boundary (20,999,998 vs 20,999,999), max-level progress, and that
// every synced copy of the ladder lists UTXO Hero at 20,999,999. The server copies (functions/) change
// separately on fix/utxo-hero-functions-1223.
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

// ranking.js LEVELS + getLevel, evaluated on their own.
const ranking = read('ranking.js');
const levelsSrc = block(ranking, 'const LEVELS = [', '];');
const getLevelSrc = block(ranking, 'function getLevel(points) {', '\n}');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(levelsSrc + '\n' + getLevelSrc + '\nthis.LEVELS = LEVELS; this.getLevel = getLevel;', ctx);
const LEVELS = ctx.LEVELS;
const getLevel = ctx.getLevel;
const TOP = LEVELS[LEVELS.length - 1];
const PREV = LEVELS[LEVELS.length - 2];

test('ladder ends with Pepe Stack (2,100,000) then UTXO Hero (20,999,999)', function () {
    assert.strictEqual(LEVELS.length, 19);
    assert.deepStrictEqual({ name: PREV.name, emoji: PREV.emoji, min: PREV.min }, { name: 'Pepe Stack', emoji: '\u{1F438}', min: 2100000 });
    assert.deepStrictEqual({ name: TOP.name, emoji: TOP.emoji, min: TOP.min }, { name: 'UTXO Hero', emoji: '\u{1F9B8}', min: 20999999 });
    for (let i = 1; i < LEVELS.length; i++) assert.ok(LEVELS[i].min > LEVELS[i - 1].min, 'thresholds ascend');
});

test('20,999,998 XP is still Pepe Stack and points at UTXO Hero', function () {
    const lv = getLevel(20999998);
    assert.strictEqual(lv.name, 'Pepe Stack');
    assert.ok(lv.next, 'Pepe Stack is not the max level');
    assert.strictEqual(lv.next.name, 'UTXO Hero');
    assert.strictEqual(lv.next.min, 20999999);
    assert.strictEqual(lv.next.min - 20999998, 1);
    assert.strictEqual(getLevel(2100000).name, 'Pepe Stack');
});

test('20,999,999 XP is UTXO Hero, the max level, and stays there above it', function () {
    for (const xp of [20999999, 21000000, 21000001, 100000000]) {
        const lv = getLevel(xp);
        assert.strictEqual(lv.name, 'UTXO Hero', 'xp ' + xp);
        assert.strictEqual(lv.next, null, 'max level has no next');
    }
});

test('rank bar progress: Pepe Stack shows a bar toward UTXO Hero, UTXO Hero shows none', function () {
    // Same math as updateRankUI: pct = (points - min) / (next.min - min).
    const sat = getLevel(20999998);
    const pct = Math.min(100, ((20999998 - sat.min) / (sat.next.min - sat.min)) * 100);
    assert.ok(pct > 99 && pct < 100, 'pct ' + pct);
    const hero = getLevel(20999999);
    assert.strictEqual(hero.next, null);
    assert.ok(ranking.includes("if (lv.next) {"), 'rank bar only draws progress when there is a next level');
});

test('auth-display signed-in snapshot agrees at the boundary', function () {
    const display = require('../auth-display.js');
    assert.strictEqual(display.levelForXp(20999998), 'Pepe Stack');
    assert.strictEqual(display.levelForXp(20999999), 'UTXO Hero');
    assert.strictEqual(display.levelMeta(20999999).emoji, '\u{1F9B8}');
    // Display clamp is 100,000,000, well above 21,000,000.
    assert.ok(read('auth-display.js').includes('Math.min(100000000'));
});

test('server rewardNotify.LEVELS matches ranking.js (minus Normie), except UTXO Hero until the functions branch ships', function () {
    const rn = require('../functions/src/rewardNotify');
    const rest = LEVELS.slice(1);
    assert.strictEqual(rn.LEVELS.length, rest.length);
    rest.forEach(function (l, i) {
        assert.strictEqual(rn.LEVELS[i].name, l.name);
        if (l.name === 'UTXO Hero') return; // server copy moves with fix/utxo-hero-functions-1223
        assert.strictEqual(rn.LEVELS[i].min, l.min);
    });
    assert.deepStrictEqual(rn.levelsCrossed(20999999, 1).map(function (l) { return l.name; }), ['UTXO Hero']);
    assert.deepStrictEqual(rn.levelsCrossed(20999998, 1).map(function (l) { return l.name; }), []);
});

test('rankReached stamps utxo_hero at 21,000,000', function () {
    const rankReached = require('../functions/src/rankReached');
    assert.deepStrictEqual(rankReached.rankIdsToStamp(20999999, 21000000, {}), ['utxo_hero']);
});

test("Satoshi's Favor level-up tier lists UTXO Hero at 21,000,000 (10 points)", function () {
    const favor = require('../functions/src/satoshiFavor');
    assert.ok(favor.LEVEL_TIERS.level_up_10.includes('UTXO Hero'));
    const rows = favor.planLevelFavor(20999999, 21000000);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'UTXO Hero');
    assert.strictEqual(rows[0].source, 'level_up_10');
    assert.strictEqual(rows[0].points, 10);
    assert.strictEqual(favor.planLevelFavor(20999998, 20999999).length, 0);
    assert.strictEqual(favor.levelNameForPoints(20999999), 'Pepe Stack');
    assert.strictEqual(favor.levelNameForPoints(21000000), 'UTXO Hero');
    assert.ok(ranking.includes("'Satoshi','Pepe Stack','UTXO Hero'].includes(levelName)"), 'client sends level_up_10 for UTXO Hero');
});

test('achievement share notable ranks end with UTXO Hero', function () {
    const share = require('../achievement-share.js');
    const last = share.NOTABLE_RANKS[share.NOTABLE_RANKS.length - 1];
    assert.deepStrictEqual({ min: last.min, name: last.name, slug: last.slug }, { min: 20999999, name: 'UTXO Hero', slug: 'utxo_hero' });
});

test('FAQ, in-app search, Nacho tip, and Terms name UTXO Hero as the top rank', function () {
    const reg = read('features.registry.js');
    assert.ok(reg.includes('up to UTXO Hero at 20,999,999 XP'));
    assert.ok(!reg.includes('up to Satoshi.'));
    assert.ok(read('nacho.js').includes('19 rank levels from Normie to UTXO Hero'));
    assert.ok(read('terms.html').includes('up to UTXO Hero (20,999,999 XP)'));
});

test('bundle carries the Nacho tip change', function () {
    for (const f of ['bundle.src.js', 'bundle.js', 'bundle.min.js']) {
        assert.ok(read(f).includes('19 rank levels from Normie to UTXO Hero'), f);
    }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
