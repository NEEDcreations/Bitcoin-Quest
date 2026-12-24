#!/usr/bin/env node
'use strict';
// Server decisions for Nacho closet items: 2% tiered new-item roll, Closet slice
// existing item, Nook purchase.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const c = require(path.join(root, 'functions/src/nachoClosetCatalog.js'));
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok', name); } catch (e) { fail++; console.log('FAIL', name, '-', e && e.message); } }
const throwsCode = (fn, code) => assert.throws(fn, e => e.shopCode === code);
const DEC = Date.UTC(2026, 11, 23, 17);
const JUL = Date.UTC(2026, 6, 10, 17);
const JAN6 = Date.UTC(2027, 0, 7, 3);   // Jan 6, 10 PM ET
const JAN7 = Date.UTC(2027, 0, 7, 6);   // Jan 7, 1 AM ET

t('catalog has the 22 items plus Custom Block, with Rewards tiers', () => {
    assert.strictEqual(c.ITEMS.length, 23);
    const by = tier => c.ITEMS.filter(i => i.tier === tier).map(i => i.id).sort();
    assert.deepStrictEqual(by('rare'), ['balloon','bandana','btc_beanie','btc_coin','btc_tee','candy_cane','elf_hat','gift_box','rain_boots','round_glasses','ski_goggles','bell_collar','top_hat'].sort());
    assert.deepStrictEqual(by('epic'), ['btc_shades','xmas_sweater','tuxedo','coin_pendant','btc_sneakers','snow_boots','snowfall'].sort());
    assert.deepStrictEqual(by('legendary'), ['hash_sparkles','string_lights','custom_block'].sort());
    assert.deepStrictEqual([c.TIERS.rare.price, c.TIERS.epic.price, c.TIERS.legendary.price], [40, 75, 150]);
});
t('no drop when the 2% roll misses', () => { assert.strictEqual(c.spinDrop({}, DEC, 0.02, 0.1, 0.1), null); assert.strictEqual(c.spinDrop({}, DEC, 0.5, 0.1, 0.1), null); });
t('tier split inside the 2%: 1.4 / 0.5 / 0.1 per spin', () => {
    const cnt = { rare: 0, epic: 0, legendary: 0 };
    const N = 20000;
    for (let i = 0; i < N; i++) cnt[c.spinDrop({}, DEC, 0.01, (i + 0.5) / N, 0.5).tier]++;
    assert.deepStrictEqual(cnt, { rare: 14000, epic: 5000, legendary: 1000 });
});
t('drop picks an unowned item of the tier', () => {
    const d = c.spinDrop({}, DEC, 0.001, 0.3, 0.3);
    assert.strictEqual(d.kind, 'new'); assert.strictEqual(d.item.tier, 'rare');
});
t('drop never repeats an owned item while others in the tier remain', () => {
    const rare = c.ITEMS.filter(i => i.tier === 'rare').map(i => i.id);
    const owned = rare.slice(0, rare.length - 1);
    for (let k = 0; k < 20; k++) {
        const d = c.spinDrop({ nachoClosetOwned: owned }, DEC, 0.001, 0.1, k / 20);
        assert.strictEqual(d.item.id, rare[rare.length - 1]);
    }
});
t('whole tier owned gives that tier tickets (5/10/25)', () => {
    for (const [tier, rTier, tickets] of [['rare', 0.1, 5], ['epic', 0.8, 10], ['legendary', 0.99, 25]]) {
        const owned = c.ITEMS.filter(i => i.tier === tier).map(i => i.id);
        const d = c.spinDrop({ nachoClosetOwned: owned }, DEC, 0.001, rTier, 0.5);
        assert.strictEqual(d.kind, 'tierFull', tier); assert.strictEqual(d.tickets, tickets);
    }
});
t('whole tier means available today: Christmas items ignored off season', () => {
    assert.strictEqual(c.inWindow('christmas', DEC), true);
    assert.strictEqual(c.inWindow('christmas', JAN6), true);
    assert.strictEqual(c.inWindow('christmas', JAN7), false);
    assert.strictEqual(c.inWindow('christmas', JUL), false);
    const rareSummer = c.ITEMS.filter(i => i.tier === 'rare' && c.eligible(i, JUL)).map(i => i.id);
    assert.ok(!rareSummer.includes('elf_hat'));
    const d = c.spinDrop({ nachoClosetOwned: rareSummer }, JUL, 0.001, 0.1, 0.5);
    assert.strictEqual(d.kind, 'tierFull');
    for (let k = 0; k < 50; k++) { const x = c.spinDrop({}, JUL, 0.001, k / 50, k / 50); if (x.kind === 'new') assert.notStrictEqual(x.item.theme, 'christmas'); }
});
t('closet slice gives an unowned gift-list item', () => {
    const p = c.closetSliceOldItem({}, 0.5);
    assert.strictEqual(p.kind, 'old');
    assert.ok(c.OLD_CLOSET_SLICE.items.includes(p.itemId));
    const all = c.OLD_CLOSET_SLICE.items;
    const p2 = c.closetSliceOldItem({ spinClosetItems: all.slice(1) }, 0.9);
    assert.strictEqual(p2.itemId, all[0]);
});
t('closet slice all owned gives 5 tickets', () => {
    const p = c.closetSliceOldItem({ spinClosetItems: c.OLD_CLOSET_SLICE.items }, 0.5);
    assert.deepStrictEqual(p, { kind: 'oldFull', tickets: 5 });
});
t('closet slice list equals the gift list', () => {
    const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
    const block = g.slice(g.indexOf('const GIFT_CLOSET_ITEMS = ['), g.indexOf('];', g.indexOf('const GIFT_CLOSET_ITEMS = [')));
    const ids = [...block.matchAll(/id: '([a-z_]+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(ids, c.OLD_CLOSET_SLICE.items);
});
t('purchase ok at tier price', () => {
    assert.strictEqual(c.planPurchase('btc_beanie', { orangeTickets: 40 }, DEC).totalCost, 40);
    assert.strictEqual(c.planPurchase('btc_shades', { orangeTickets: 75 }, DEC).totalCost, 75);
    assert.strictEqual(c.planPurchase('hash_sparkles', { orangeTickets: 150 }, DEC).totalCost, 150);
});
t('purchase too poor', () => throwsCode(() => c.planPurchase('btc_beanie', { orangeTickets: 39 }, DEC), 'failed-precondition'));
t('purchase already owned (double tap sees ownership)', () => throwsCode(() => c.planPurchase('btc_beanie', { orangeTickets: 999, nachoClosetOwned: ['btc_beanie'] }, DEC), 'already-exists'));
t('purchase unknown item', () => { throwsCode(() => c.planPurchase('crown', { orangeTickets: 999 }, DEC), 'invalid-argument'); throwsCode(() => c.planPurchase('__proto__', { orangeTickets: 999 }, DEC), 'invalid-argument'); throwsCode(() => c.planPurchase(undefined, {}, DEC), 'invalid-argument'); });
t('purchase outside sale dates', () => { throwsCode(() => c.planPurchase('snow_boots', { orangeTickets: 999 }, JUL), 'failed-precondition'); c.planPurchase('snow_boots', { orangeTickets: 999 }, JAN6); });
t('bad balance types refused', () => { throwsCode(() => c.planPurchase('btc_beanie', { orangeTickets: 'abc' }, DEC), 'failed-precondition'); throwsCode(() => c.planPurchase('btc_beanie', {}, DEC), 'failed-precondition'); });
t('public catalog lists all new items with tier and availability', () => { const p = c.publicCatalog(JUL); assert.strictEqual(p.items.length, 23); assert.strictEqual(p.items.find(i => i.id === 'elf_hat').available, false); assert.strictEqual(p.items.find(i => i.id === 'tuxedo').tier, 'epic'); });
t('client catalog copy matches server file', () => {
    assert.strictEqual(fs.readFileSync(path.join(root, 'functions/src/nachoClosetCatalog.js'), 'utf8'), fs.readFileSync(path.join(root, 'nacho-closet-catalog.js'), 'utf8'));
});
t('server wires picks; old clients never told closet:true', () => {
    const idx = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    assert.ok(idx.includes('nachoClosetCatalog.spinDrop('));
    assert.ok(idx.includes('nachoClosetCatalog.closetSliceOldItem('));
    assert.ok(idx.includes('nachoClosetCatalog.planPurchase('));
    assert.ok(idx.includes('closet: false,'));
    assert.ok(idx.includes('closetServerPick: true,'));
    assert.ok(idx.includes('if (reward.closet) update.spinClosetAwards = admin.firestore.FieldValue.increment(1);'));
    // Paid marker sits inside the pick's try block, so a failed pick stays owed.
    const slice = idx.slice(idx.indexOf('nachoClosetCatalog.closetSliceOldItem('), idx.indexOf('} catch (sliceErr)'));
    assert.ok(slice.includes('update.spinClosetServerPaid = admin.firestore.FieldValue.increment(1);'));
    assert.strictEqual(idx.split('update.spinClosetServerPaid').length, 2);
    assert.ok(fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8').includes("'spinClosetAwards', 'spinClosetServerPaid',"));
});
t('new client uses server lists, keeps old-server fallback', () => {
    const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.ok(app.includes('reward.closetServerPick'));
    assert.ok(app.includes('} else if (reward.closet) {'));
    assert.ok(app.includes('rewardText = closetLine(reward);'));
});
t('wheel weights unchanged vs base', () => {
    const base = require('child_process').execSync('git show ca3b89cb9:functions/index.js', { cwd: root }).toString();
    const cur = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const pick = s => s.slice(s.indexOf('const outcomes = ['), s.indexOf('// CSPRNG roll'));
    assert.strictEqual(pick(base), pick(cur));
});
t('rules name the new ownership field as server-only', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes("'nachoClosetOwned'"));
    const allow = rules.slice(rules.indexOf('function profileClientFields()'), rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(!allow.includes('nachoClosetOwned'));
});
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
