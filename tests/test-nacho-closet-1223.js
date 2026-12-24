#!/usr/bin/env node
'use strict';
// Nacho's Closet upgrade (Dec 23, 2026): migration, equip, colors, locks,
// secrets, seasons, new-item ownership, badges unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log('ok', name); }
    catch (e) { fail++; console.log('FAIL', name, '-', e && e.message); }
}

function makeEnv(store, now) {
    const ls = Object.assign({}, store || {});
    const localStorage = {
        getItem: k => (Object.prototype.hasOwnProperty.call(ls, k) ? ls[k] : null),
        setItem: (k, v) => { ls[k] = String(v); },
        removeItem: k => { delete ls[k]; },
    };
    function El(tag) {
        this.tagName = tag; this.children = []; this.style = {}; this.attrs = {}; this.className = ''; this.innerHTML = '';
        this.classList = { add() {}, remove() {}, contains() { return false; } };
    }
    El.prototype.appendChild = function (c) { this.children.push(c); return c; };
    El.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };
    El.prototype.getAttribute = function (k) { return this.attrs[k]; };
    El.prototype.querySelectorAll = function () { return []; };
    El.prototype.querySelector = function () { return null; };
    El.prototype.addEventListener = function () {};
    El.prototype.remove = function () {};
    const head = new El('head');
    const document = {
        readyState: 'complete', head,
        createElement: t => new El(t),
        getElementById: () => null,
        querySelectorAll: () => [],
        querySelector: () => null,
        addEventListener: () => {},
        contains: () => true,
    };
    const RealDate = Date;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(now || RealDate.now()); }
        static now() { return now || RealDate.now(); }
    }
    const toasts = [];
    const window = { localStorage };
    const ctx = {
        window, document, localStorage, console, JSON, Math, Object, Array, String, Number, Date: now ? FakeDate : RealDate,
        parseInt, setTimeout: () => 0, Intl,
        showToast: m => toasts.push(m),
    };
    ctx.window.document = document;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(root, 'functions/src/nachoClosetCatalog.js'), 'utf8'), ctx);
    let closetSrc = fs.readFileSync(path.join(root, 'nacho-closet.js.src'), 'utf8');
    const closeAt = closetSrc.lastIndexOf('})();');
    closetSrc = closetSrc.slice(0, closeAt) + 'window.__ncTest = { savedColorId, isSecretHidden, isListed, inSeason, esc, nn, ART, ITEMS, SLOTS, BY_ID };\n' + closetSrc.slice(closeAt);
    vm.runInContext(closetSrc, ctx);
    return { ctx, window, ls, toasts, run: code => vm.runInContext(code, ctx) };
}
const eq = env => JSON.parse(env.ls.btc_nacho_equipped_multi || '{}');
const DEC = Date.UTC(2026, 11, 23, 17);
const JUL = Date.UTC(2026, 6, 10, 17);

t('migration moves glasses-slot items to their own slots', () => {
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'lightning_chain', hat: 'crown' }) });
    assert.deepStrictEqual(eq(e), { neck: 'lightning_chain', hat: 'crown' });
    const e2 = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'steak' }) });
    assert.deepStrictEqual(eq(e2), { held: 'steak' });
    const e3 = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'diamond_hooves' }) });
    assert.deepStrictEqual(eq(e3), { shoes: 'diamond_hooves' });
    const e4 = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'flame_aura' }) });
    assert.deepStrictEqual(eq(e4), { effect: 'flame_aura' });
    const e5 = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'halving_pickaxe' }) });
    assert.deepStrictEqual(eq(e5), { held: 'halving_pickaxe' });
});
t('migration keeps real glasses and is safe twice', () => {
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'sunglasses', shirt: 'bowtie' }) });
    const once = JSON.stringify(eq(e));
    e.window.nachoClosetMigrate(); e.window.nachoClosetMigrate();
    assert.strictEqual(JSON.stringify(eq(e)), once);
    assert.deepStrictEqual(eq(e), { glasses: 'sunglasses', shirt: 'bowtie' });
});
t('migration tolerates malformed data', () => {
    for (const bad of ['not json', '[1,2]', '"str"', 'null', '42']) {
        const e = makeEnv({ btc_nacho_equipped_multi: bad });
        assert.deepStrictEqual(eq(e), {}, bad);
    }
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 5, hat: { a: 1 }, shirt: 'bowtie', neck: null }) });
    assert.deepStrictEqual(eq(e), { shirt: 'bowtie' });
});
t('migration keeps unknown ids in a known slot, drops them elsewhere', () => {
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ hat: 'future_hat', weird: 'future_x' }) });
    assert.deepStrictEqual(eq(e), { hat: 'future_hat' });
});
t('migration moves legacy single-item key', () => {
    const e = makeEnv({ btc_nacho_equipped: 'steak' });
    assert.deepStrictEqual(eq(e), { held: 'steak' });
    assert.strictEqual(e.ls.btc_nacho_equipped, undefined);
});
t('conflict: item already in its own slot wins over a moved one', () => {
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'steak', held: 'halving_pickaxe' }) });
    assert.deepStrictEqual(eq(e), { held: 'halving_pickaxe' });
});

t('equip and unequip per type, one item per slot', () => {
    const e = makeEnv({ btc_nacho_interactions: '800', btc_nacho_closet_owned: JSON.stringify(['btc_beanie', 'top_hat', 'bell_collar', 'snow_boots', 'candy_cane', 'snowfall', 'btc_shades', 'btc_tee']) });
    const wear = id => e.window.equipNachoItem(id);
    wear('btc_beanie'); wear('sunglasses'); wear('btc_tee'); wear('bell_collar'); wear('candy_cane'); wear('snow_boots'); wear('snowfall');
    assert.deepStrictEqual(eq(e), { hat: 'btc_beanie', glasses: 'sunglasses', shirt: 'btc_tee', neck: 'bell_collar', held: 'candy_cane', shoes: 'snow_boots', effect: 'snowfall' });
    wear('top_hat');
    assert.strictEqual(eq(e).hat, 'top_hat');
    wear('top_hat');
    assert.strictEqual(eq(e).hat, undefined);
    assert.strictEqual(eq(e).neck, 'bell_collar');
    wear('sunglasses');
    assert.strictEqual(eq(e).glasses, undefined, 'glasses and neck are separate slots now');
});

t('locked items cannot be saved or worn', () => {
    const e = makeEnv({ btc_nacho_interactions: '0' });
    e.window.equipNachoItem('crown');
    assert.deepStrictEqual(eq(e), {});
    e.window.equipNachoItem('btc_beanie');
    assert.deepStrictEqual(eq(e), {});
    assert.ok(e.toasts.length >= 2);
});
t('won spin items bypass friendship level (existing behavior kept)', () => {
    const e = makeEnv({ btc_nacho_interactions: '0', btc_spin_closet_items: JSON.stringify(['crown']) });
    e.window.equipNachoItem('crown');
    assert.deepStrictEqual(eq(e), { hat: 'crown' });
});
t('new items owned only via server list', () => {
    const e = makeEnv({ btc_nacho_interactions: '5000', btc_spin_closet_items: JSON.stringify(['btc_beanie']) });
    e.window.equipNachoItem('btc_beanie');
    assert.deepStrictEqual(eq(e), {}, 'level or old spin list must not unlock new items');
    e.window.nachoClosetSetOwned(['btc_beanie'], true);
    e.window.equipNachoItem('btc_beanie');
    assert.deepStrictEqual(eq(e), { hat: 'btc_beanie' });
});
t('saved outfit of existing items is kept', () => {
    const e = makeEnv({ btc_nacho_interactions: '800', btc_nacho_equipped_multi: JSON.stringify({ hat: 'santa_hat', shirt: 'orange_scarf', glasses: 'laser_eyes' }) });
    assert.deepStrictEqual(eq(e), { hat: 'santa_hat', shirt: 'orange_scarf', glasses: 'laser_eyes' });
});

t('colors are stored per item and old hue values still read', () => {
    const e = makeEnv({ btc_nacho_interactions: '5', btc_closet_color_bowtie: '270deg', btc_closet_color_orange_scarf: 'blue' });
    const r = e.run("JSON.stringify([window.__ncTest.savedColorId(window.__ncTest.BY_ID.bowtie), window.__ncTest.savedColorId(window.__ncTest.BY_ID.orange_scarf), window.__ncTest.savedColorId(window.__ncTest.BY_ID.party_hat)])");
    assert.strictEqual(r, JSON.stringify(['purple', 'blue', 'default']));
    e.window._applyClosetColor('bowtie', 'green');
    assert.strictEqual(e.ls.btc_closet_color_bowtie, 'green');
    assert.strictEqual(e.ls.btc_closet_color_orange_scarf, 'blue');
});
t('color change on a locked item is refused', () => {
    const e = makeEnv({ btc_nacho_interactions: '0' });
    e.window._applyClosetColor('btc_beanie', 'black');
    assert.strictEqual(e.ls.btc_closet_color_btc_beanie, undefined);
});
t('color no longer tints the whole overlay', () => {
    const src = fs.readFileSync(path.join(root, 'nacho-closet.js.src'), 'utf8');
    assert.ok(!/nacho-overlay"\)/.test(src));
    assert.ok(!src.includes('hue-rotate('));
});

t('secret items stay hidden until unlocked', () => {
    const e = makeEnv({ btc_nacho_interactions: '400' });
    assert.strictEqual(e.run("window.__ncTest.isSecretHidden(window.__ncTest.BY_ID.golden_antlers)"), true);
    assert.strictEqual(e.run("window.__ncTest.isListed(window.__ncTest.BY_ID.satoshi_cloak, {})"), false);
    const e2 = makeEnv({ btc_nacho_interactions: '750' });
    assert.strictEqual(e2.run("window.__ncTest.isSecretHidden(window.__ncTest.BY_ID.golden_antlers)"), false);
    assert.strictEqual(e2.run("window.__ncTest.isListed(window.__ncTest.BY_ID.golden_antlers, {})"), true);
});
t('seasonal items: santa hat only listed in December', () => {
    const dec = makeEnv({ btc_nacho_interactions: '5' }, DEC);
    assert.strictEqual(dec.run("window.__ncTest.inSeason(window.__ncTest.BY_ID.santa_hat)"), true);
    const jul = makeEnv({ btc_nacho_interactions: '5' }, JUL);
    assert.strictEqual(jul.run("window.__ncTest.inSeason(window.__ncTest.BY_ID.santa_hat)"), false);
    assert.strictEqual(jul.run("window.__ncTest.isListed(window.__ncTest.BY_ID.santa_hat, {})"), false);
    assert.strictEqual(jul.run("window.__ncTest.isListed(window.__ncTest.BY_ID.pumpkin, {})"), false);
});
t('christmas new items: unowned hidden outside window, owned listed all year', () => {
    const jul = makeEnv({ btc_nacho_closet_owned: JSON.stringify(['snow_boots']) }, JUL);
    assert.strictEqual(jul.run("window.__ncTest.isListed(window.__ncTest.BY_ID.elf_hat, {})"), false);
    assert.strictEqual(jul.run("window.__ncTest.isListed(window.__ncTest.BY_ID.snow_boots, {})"), true);
    const dec = makeEnv({}, DEC);
    assert.strictEqual(dec.run("window.__ncTest.isListed(window.__ncTest.BY_ID.elf_hat, {})"), true);
});
t('friendship label matches unlock thresholds', () => {
    const cases = [[0, 'Strangers'], [1, 'Just Met'], [10, 'Getting Acquainted'], [60, 'Getting Acquainted'], [100, 'Good Friends'], [350, 'Close Friends'], [750, 'Best Buds']];
    for (const [n, name] of cases) {
        const e = makeEnv({ btc_nacho_interactions: String(n) });
        assert.strictEqual(e.window.getNachoFriendship().name, name, String(n));
    }
});
t('earnNachoClosetItem no longer throws', () => {
    const e = makeEnv({ btc_nacho_interactions: '0' });
    e.window.earnNachoClosetItem();
    const won = JSON.parse(e.ls.btc_spin_closet_items || '[]');
    assert.strictEqual(won.length, 1);
});
t('nickname is escaped', () => {
    const e = makeEnv({ btc_nacho_nickname: '<img src=x onerror=alert(1)>"\'' });
    const out = e.run("window.__ncTest.esc(window.__ncTest.nn())");
    assert.ok(!out.includes('<') && !out.includes('"') && !out.includes("'"));
});
t('every item has art and at least 3 per type', () => {
    const e = makeEnv({});
    const missing = e.run("window.__ncTest.ITEMS.filter(i => !window.__ncTest.ART[i.id]).map(i => i.id).join(',')");
    assert.strictEqual(missing, '');
    const counts = JSON.parse(e.run("JSON.stringify(window.__ncTest.SLOTS.map(s => window.__ncTest.ITEMS.filter(i => i.slot === s.id).length))"));
    counts.forEach((c, i) => assert.ok(c >= 3 || e.run('window.__ncTest.SLOTS[' + i + '].id') === 'block', 'slot count ' + c)); // Blocks holds only the Custom Block
    assert.strictEqual(e.run("window.__ncTest.ITEMS.length"), 45);
});

// badges unchanged
t('badge inputs untouched: spin pools, gift pool, badge checks', () => {
    const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.ok(app.includes("var allClosetItems = ['orange_scarf','sunglasses','bowtie','mining_helmet','lightning_chain','party_hat','hodl_hoodie','crown','steak','diamond_hooves'];"));
    const gift = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
    const cat = require(path.join(root, 'functions/src/nachoClosetCatalog.js'));
    cat.ITEMS.forEach(it => { assert.ok(!gift.includes("'" + it.id + "'"), 'gift pool has ' + it.id); assert.ok(!app.includes("'" + it.id + "'"), 'spin client pool has ' + it.id); });
    const base = require('child_process').execSync('git show ca3b89cb9:badges.js', { cwd: root }).toString();
    assert.strictEqual(base, fs.readFileSync(path.join(root, 'badges.js'), 'utf8'));
    const baseF = require('child_process').execSync('git show ca3b89cb9:features.js', { cwd: root }).toString();
    assert.strictEqual(baseF, fs.readFileSync(path.join(root, 'features.js'), 'utf8'));
});
t('equipped badge counts slots: moving items keeps it earned', () => {
    const e = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ glasses: 'lightning_chain' }) });
    e.window.nachoClosetMigrate();
    assert.ok(Object.keys(eq(e)).length >= 1);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
