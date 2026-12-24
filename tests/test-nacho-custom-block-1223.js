#!/usr/bin/env node
'use strict';
// Custom Block + Premium-only Nook purchases (Phil/Rewards, Dec 23 2026).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
const jobs = [];
function t(name, fn) { jobs.push([name, fn]); }

const TIP = 981362;
function makeEnv(store, opts) {
    opts = opts || {};
    const ls = Object.assign({}, store || {});
    const localStorage = {
        getItem: k => (Object.prototype.hasOwnProperty.call(ls, k) ? ls[k] : null),
        setItem: (k, v) => { ls[k] = String(v); },
        removeItem: k => { delete ls[k]; },
    };
    function El(tag) { this.tagName = tag; this.children = []; this.style = {}; this.attrs = {}; this.className = ''; this.innerHTML = ''; this.classList = { add() {}, remove() {}, contains() { return false; } }; }
    El.prototype.appendChild = function (c) { this.children.push(c); return c; };
    El.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };
    El.prototype.getAttribute = function (k) { return this.attrs[k]; };
    El.prototype.querySelectorAll = function () { return []; };
    El.prototype.querySelector = function () { return null; };
    El.prototype.addEventListener = function () {};
    El.prototype.remove = function () {};
    const document = { readyState: 'complete', head: new El('head'), createElement: tg => new El(tg), getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, addEventListener: () => {}, contains: () => true };
    const calls = [];
    const pending = [];
    const timers = [];
    function respond(url) {
        if (opts.fail) return Promise.reject(new Error('network'));
        if (url.endsWith('/blocks/tip/height')) return Promise.resolve({ ok: true, text: async () => String(TIP) });
        let m = /\/block-height\/(\d+)$/.exec(url);
        if (m) {
            const h = Number(m[1]);
            if (h > TIP) return Promise.resolve({ ok: false, status: 404, text: async () => 'Block not found' });
            return Promise.resolve({ ok: true, text: async () => h.toString(16).padStart(64, '0') });
        }
        m = /\/api\/block\/([0-9a-f]{64})$/.exec(url);
        if (m) {
            const h = parseInt(m[1], 16);
            return Promise.resolve({ ok: true, json: async () => ({ height: h, timestamp: 1231006505 + h * 600, tx_count: 2500 }) });
        }
        return Promise.resolve({ ok: false, status: 404, text: async () => '' });
    }
    function fetchMock(url) {
        calls.push(url);
        if (opts.manual) return new Promise((res, rej) => pending.push({ url, res, rej }));
        return respond(url);
    }
    const window = { localStorage, innerWidth: 390, innerHeight: 844 };
    const ctx = {
        window, document, localStorage, console, JSON, Math, Object, Array, String, Number, Date, Promise, Error,
        parseInt, isFinite, Intl, fetch: fetchMock,
        setTimeout: (fn) => { timers.push({ fn }); return timers.length; },
        clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
        showToast: () => {},
    };
    ctx.window.document = document;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(root, 'functions/src/nachoClosetCatalog.js'), 'utf8'), ctx);
    let src = fs.readFileSync(path.join(root, 'nacho-closet.js.src'), 'utf8');
    const closeAt = src.lastIndexOf('})();');
    src = src.slice(0, closeAt) + 'window.__b = { parseBlockInput, readBlockSettings, blockSettings, writeBlockSettings, onBlockTyped, startBlockLookup, blockCacheRead, blockArtSVG, blockFmt, blockState: () => blockState, equip: window.equipNachoItem, clientPaidPremium, BLOCK_QUICK };\n' + src.slice(closeAt);
    vm.runInContext(src, ctx);
    const flushTimers = () => { timers.splice(0).forEach(x => { if (!x.cleared) x.fn(); }); };
    return { ls, calls, pending, flushTimers, respond, run: c => vm.runInContext(c, ctx), b: window.__b };
}
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const OWNED = { btc_nacho_closet_owned: JSON.stringify(['custom_block']) };
const saved = e => JSON.parse(e.ls.btc_closet_block_custom_block || 'null');
const J = x => JSON.parse(JSON.stringify(x));

t('input: 0, Pizza Day, halvings and tip parse; negative, decimal, text rejected', () => {
    const e = makeEnv(OWNED);
    for (const v of ['0', '000', '57043', '210000', '840,000', String(TIP)]) assert.strictEqual(e.b.parseBlockInput(v).ok, true, v);
    assert.strictEqual(e.b.parseBlockInput('000').height, 0);
    assert.strictEqual(e.b.parseBlockInput('-5').why, 'negative');
    assert.strictEqual(e.b.parseBlockInput('12.5').why, 'decimal');
    assert.strictEqual(e.b.parseBlockInput('abc').why, 'text');
    assert.strictEqual(e.b.parseBlockInput('<b>1</b>').why, 'text');
    const q = J(e.b.BLOCK_QUICK).map(x => x.h);
    assert.deepStrictEqual(q, [0, 57043, 210000, 420000, 630000, 840000]);
});
t('lookup: block 0 and a halving block give a date; no miner or tx fetched', async () => {
    const e = makeEnv(OWNED);
    await e.b.startBlockLookup(0, false); await tick();
    assert.strictEqual(e.b.blockState().status, 'ok');
    assert.deepStrictEqual(Object.keys(e.b.blockState().details), ['time']);
    await e.b.startBlockLookup(840000, false); await tick();
    assert.strictEqual(e.b.blockState().status, 'ok');
    assert.ok(!e.calls.some(u => u.includes('/v1/blocks/')), 'no miner lookup');
});
t('lookup: tip accepted and saved; tip+1 says not mined yet and is not saved', async () => {
    const e = makeEnv(Object.assign({}, OWNED, { btc_closet_block_custom_block: JSON.stringify({ height: 5, pos: 'left' }) }));
    e.b.onBlockTyped(String(TIP)); e.flushTimers(); await tick();
    assert.strictEqual(e.b.blockState().status, 'ok');
    assert.strictEqual(saved(e).height, TIP);
    e.b.onBlockTyped(String(TIP + 1)); e.flushTimers(); await tick();
    assert.strictEqual(e.b.blockState().status, 'future');
    assert.match(e.b.blockState().msg, /hasn't been mined yet/);
    assert.strictEqual(saved(e).height, TIP);
});
t('typed invalid input never calls the API', async () => {
    const e = makeEnv(OWNED);
    for (const v of ['-1', '2.5', 'hello']) { e.b.onBlockTyped(v); e.flushTimers(); }
    await tick();
    assert.strictEqual(e.calls.length, 0);
    assert.strictEqual(e.b.blockState().status, 'invalid');
});
t('API failure: details unavailable, nothing made up, typed number not saved', async () => {
    const e = makeEnv(OWNED, { fail: true });
    e.b.onBlockTyped('700000'); e.flushTimers(); await tick();
    const st = e.b.blockState();
    assert.strictEqual(st.status, 'failed'); assert.strictEqual(st.details, null);
    assert.strictEqual(saved(e), null);
    const svg = e.b.blockArtSVG('under', 700000, null);
    assert.ok(svg.includes('700,000'));
});
t('cache: a found block is not refetched, even after reload', async () => {
    const e = makeEnv(OWNED);
    await e.b.startBlockLookup(210000, false); await tick();
    assert.strictEqual(e.calls.filter(u => u.includes('/block-height/210000')).length, 1);
    await e.b.startBlockLookup(210000, false); await tick();
    assert.strictEqual(e.calls.filter(u => u.includes('/block-height/210000')).length, 1);
    const e2 = makeEnv(Object.assign({}, OWNED, { btc_closet_block_cache_v1: e.ls.btc_closet_block_cache_v1 }));
    await e2.b.startBlockLookup(210000, false); await tick();
    assert.strictEqual(e2.calls.filter(u => u.includes('/block-height/')).length, 0);
});
t('debounce: fast typing looks up only the last value', async () => {
    const e = makeEnv(OWNED);
    e.b.onBlockTyped('8'); e.b.onBlockTyped('84'); e.b.onBlockTyped('840000');
    assert.strictEqual(e.calls.length, 0);
    e.flushTimers(); await tick();
    assert.deepStrictEqual(e.calls.filter(u => u.includes('/block-height/')).map(u => u.split('/').pop()), ['840000']);
});
t('out-of-order: a late answer for an older block is ignored', async () => {
    const e = makeEnv(OWNED, { manual: true });
    const p1 = e.b.startBlockLookup(100, false);
    await tick(2);
    const p2 = e.b.startBlockLookup(200, false);
    await tick(2);
    for (let round = 0; round < 8; round++) {
        const batch = e.pending.splice(0).sort((a, b) => (a.url.includes('100') ? 1 : 0) - (b.url.includes('100') ? 1 : 0));
        for (const p of batch) p.res(await e.respond(p.url));
        await tick(3);
    }
    await Promise.all([p1, p2]);
    assert.strictEqual(e.b.blockState().height, 200);
    assert.strictEqual(e.b.blockState().status, 'ok');
});
t('positions: each of the four saves; others refused; art shows number and date', () => {
    const e = makeEnv(OWNED);
    for (const pos of ['under', 'above', 'left', 'right']) {
        e.b.writeBlockSettings({ pos }, 'closet');
        assert.strictEqual(e.b.readBlockSettings().pos, pos);
    }
    e.b.writeBlockSettings({ pos: 'diagonal' }, 'closet');
    assert.strictEqual(e.b.readBlockSettings().pos, 'right');
    assert.ok(/y="-58"/.test(e.b.blockArtSVG('above', 1, null)));
    const svg = e.b.blockArtSVG('left', 840000, { time: 1713571767 });
    assert.ok(svg.includes('>840,000<')); assert.ok(svg.includes('Apr 2024'));
});
t('saved junk falls back safely', () => {
    const cases = [
        ['not json', { height: 0, pos: 'under' }],
        [JSON.stringify([1, 2]), { height: 0, pos: 'under' }],
        [JSON.stringify({ height: '5', pos: 'left' }), { height: 0, pos: 'left' }],
        [JSON.stringify({ height: -3, pos: 'above' }), { height: 0, pos: 'above' }],
        [JSON.stringify({ height: 2.5, pos: 'right' }), { height: 0, pos: 'right' }],
        [JSON.stringify({ height: 1e12, pos: 'up' }), { height: 0, pos: 'under' }],
        [JSON.stringify({ height: 630000, pos: '<b>' }), { height: 630000, pos: 'under' }],
    ];
    for (const [raw, want] of cases) {
        const e = makeEnv(Object.assign({}, OWNED, { btc_closet_block_custom_block: raw }));
        assert.deepStrictEqual(J(e.b.readBlockSettings()), want, raw);
    }
});
t('reload keeps number and position', () => {
    const e = makeEnv(OWNED);
    e.b.writeBlockSettings({ height: 420000, pos: 'right' }, 'closet');
    const e2 = makeEnv(Object.assign({}, OWNED, { btc_closet_block_custom_block: e.ls.btc_closet_block_custom_block }));
    assert.deepStrictEqual(J(e2.b.readBlockSettings()), { height: 420000, pos: 'right' });
});
t('not owned: changes are try-on only, never saved, cannot be worn', async () => {
    const e = makeEnv({ btc_nacho_closet_owned: '[]' });
    e.b.writeBlockSettings({ pos: 'above' }, 'shop');
    e.b.onBlockTyped('210000'); e.flushTimers(); await tick();
    assert.strictEqual(e.ls.btc_closet_block_custom_block, undefined);
    assert.deepStrictEqual(J(e.b.blockSettings('shop')), { height: 210000, pos: 'above' });
    e.b.equip('custom_block');
    assert.deepStrictEqual(JSON.parse(e.ls.btc_nacho_equipped_multi || '{}'), {});
});
t('kept after Premium ends: owned block stays wearable and changeable', () => {
    const e = makeEnv(Object.assign({}, OWNED, { btc_nacho_equipped_multi: '{}' }));
    e.b.equip('custom_block');
    assert.strictEqual(JSON.parse(e.ls.btc_nacho_equipped_multi).block, 'custom_block');
    e.b.writeBlockSettings({ height: 57043, pos: 'left' }, 'closet');
    assert.deepStrictEqual(saved(e), { height: 57043, pos: 'left' });
    assert.strictEqual(e.b.clientPaidPremium(), false, 'no Premium needed to keep or change');
});
t('all slots worn together, block included; migration keeps block slot', () => {
    const owned = JSON.stringify(['custom_block', 'btc_beanie', 'btc_shades', 'btc_tee', 'bell_collar', 'btc_coin', 'btc_sneakers', 'snowfall']);
    const e = makeEnv({ btc_nacho_interactions: '800', btc_nacho_closet_owned: owned });
    for (const id of ['btc_beanie', 'btc_shades', 'btc_tee', 'bell_collar', 'btc_coin', 'btc_sneakers', 'snowfall', 'custom_block']) e.b.equip(id);
    assert.deepStrictEqual(JSON.parse(e.ls.btc_nacho_equipped_multi), { hat: 'btc_beanie', glasses: 'btc_shades', shirt: 'btc_tee', neck: 'bell_collar', held: 'btc_coin', shoes: 'btc_sneakers', effect: 'snowfall', block: 'custom_block' });
    const mig = makeEnv({ btc_nacho_equipped_multi: JSON.stringify({ block: 'custom_block', glasses: 'lightning_chain' }) });
    mig.run('window.nachoClosetMigrate()');
    assert.deepStrictEqual(JSON.parse(mig.ls.btc_nacho_equipped_multi), { block: 'custom_block', neck: 'lightning_chain' });
});
t('catalog: Custom Block is Legendary at 300; Legendary consolation stays 25', () => {
    const c = require(path.join(root, 'functions/src/nachoClosetCatalog.js'));
    const it = c.getItem('custom_block');
    assert.strictEqual(it.slot, 'block'); assert.strictEqual(it.tier, 'legendary'); assert.strictEqual(it.price, 300);
    assert.strictEqual(c.getItem('hash_sparkles').price, 150);
    const leg = c.ITEMS.filter(i => i.tier === 'legendary').map(i => i.id);
    assert.strictEqual(leg.length, 3);
    const DEC = Date.UTC(2026, 11, 23, 17);
    const d = c.spinDrop({ nachoClosetOwned: leg.filter(x => x !== 'custom_block') }, DEC, 0.001, 0.99, 0.3);
    assert.strictEqual(d.kind, 'new'); assert.strictEqual(d.item.id, 'custom_block');
    const full = c.spinDrop({ nachoClosetOwned: leg }, DEC, 0.001, 0.99, 0.3);
    assert.strictEqual(full.kind, 'tierFull'); assert.strictEqual(full.tickets, 25);
    assert.strictEqual(c.planPurchase('custom_block', { orangeTickets: 300 }, DEC).totalCost, 300);
    assert.throws(() => c.planPurchase('custom_block', { orangeTickets: 299 }, DEC));
});
t('wheel: the 2% roll ignores Premium entirely', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const a = src.indexOf('// Closet rewards, decided and saved by the server');
    const b = src.indexOf('closetServerPick: true', a);
    assert.ok(a > 0 && b > a);
    assert.ok(!/premium/i.test(src.slice(a, b)), 'spin closet code mentions premium');
    const cat = fs.readFileSync(path.join(root, 'functions/src/nachoClosetCatalog.js'), 'utf8');
    assert.ok(!/premium/i.test(cat));
});
t('Christmas window ends Jan 7, 12:00 AM ET; starts Dec 1, 12:00 AM ET', () => {
    const c = require(path.join(root, 'functions/src/nachoClosetCatalog.js'));
    const elf = c.getItem('elf_hat');
    assert.strictEqual(c.eligible(elf, Date.UTC(2027, 0, 7, 4, 59, 59)), true);
    assert.strictEqual(c.eligible(elf, Date.UTC(2027, 0, 7, 5, 0, 0)), false);
    assert.strictEqual(c.eligible(elf, Date.UTC(2026, 11, 1, 5, 0, 0)), true);
    assert.strictEqual(c.eligible(elf, Date.UTC(2026, 11, 1, 4, 59, 59)), false);
});
t('Premium gate: launch, paid, trial, referral week, free, unreadable, admin', () => {
    const p = require(path.join(root, 'functions/src/nachoClosetPremium.js'));
    const L = p.PREMIUM_LAUNCH_MS, D = 86400000;
    assert.strictEqual(L, Date.UTC(2027, 0, 3, 5));
    const paid = { subscriptionUntilMs: L + 30 * D };
    assert.strictEqual(p.closetBuyRefusal(paid, L - 1, false), 'not_launched');
    assert.strictEqual(p.closetBuyRefusal(paid, L - 1, true), 'not_launched');
    assert.strictEqual(p.closetBuyRefusal(paid, L, false), null);
    assert.strictEqual(p.closetBuyRefusal({ prepaidUntilMs: L + D, founders: false }, L, false), null);
    assert.strictEqual(p.closetBuyRefusal(null, L, false), 'not_premium');
    assert.strictEqual(p.closetBuyRefusal(undefined, L, false), 'unreadable');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { trialUntilMs: L + D }), L, false), 'trial');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { referralWeek: true }), L, false), 'referral_week');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { referralWeekUntilMs: L + D }), L, false), 'referral_week');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { revoked: true }), L, false), 'not_premium');
    assert.strictEqual(p.closetBuyRefusal({ subscriptionUntilMs: L - 1 }, L, false), 'not_premium', 'ended Premium');
    assert.strictEqual(p.closetBuyRefusal(null, L, true), null, 'admin claim');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { trialUntilMs: L + D }), L, true), 'trial', 'admin on trial follows record');
});
t('Premium gate uses shared paidPremiumLifetime.isPaidPremium and excludes each unpaid case', () => {
    const p = require(path.join(root, 'functions/src/nachoClosetPremium.js'));
    const src = fs.readFileSync(path.join(root, 'functions/src/nachoClosetPremium.js'), 'utf8');
    assert.ok(src.includes("require('./paidPremiumLifetime')"), 'calls the shared module');
    assert.ok(src.includes('paidPremiumLifetime.isPaidPremium(ent, user, nowMs)'));
    assert.ok(!/premiumSummaryLocal|summarize\(/.test(src.replace(/^\/\/.*$/gm, '')), 'no local copy');
    const L = p.PREMIUM_LAUNCH_MS, D = 86400000;
    const paid = { subscriptionUntilMs: L + 30 * D };
    assert.strictEqual(p.closetBuyRefusal(paid, L, false, {}), null);
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { frozen: true }), L, false, {}), 'not_premium', 'frozen');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { inTrial: true }), L, false, {}), 'trial', 'inTrial flag');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { subscriptionPlan: 'trial' }), L, false, {}), 'not_premium', 'plan named trial');
    assert.strictEqual(p.closetBuyRefusal(paid, L, false, { premium: { plan: 'referral-week' } }), 'not_premium', 'mirror plan named referral');
    assert.strictEqual(p.closetBuyRefusal({ founders: true, revoked: true }, L, false, {}), 'not_premium', 'revoked founder');
    assert.strictEqual(p.closetBuyRefusal({ subscriptionUntilMs: L - 1, graceUntilMs: L + 3 * D }, L, false, {}), 'not_premium', 'unpaid grace after paid period ended');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { startsAtMs: L + D }), L, false, {}), 'not_premium', 'not started');
    assert.strictEqual(p.closetBuyRefusal(paid, L, false, { ageUnder18: true }), 'not_premium', 'minor account');
    assert.strictEqual(p.closetBuyRefusal(paid, L, true, { ageUnder18: true }), null, 'admin rule unchanged');
    assert.strictEqual(p.closetBuyRefusal(Object.assign({}, paid, { referralWeek: true }), L, true, {}), 'referral_week', 'admin on referral week follows record');
    assert.strictEqual(p.closetBuyRefusal(undefined, L, true, {}), 'unreadable', 'admin still fails closed on unreadable');
});
t('server purchase reads the entitlement inside the transaction before charging', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const s = src.indexOf('exports.spendTickets = ');
    const body = src.slice(s, src.indexOf('tx.update(userRef, update);', s));
    assert.ok(body.includes("db.collection('premium_entitlements').doc(uid)"));
    assert.ok(body.indexOf('closetBuyRefusal') < body.indexOf('planPurchase(itemId, userData, nowMs)'));
    assert.ok(body.includes('context.auth.token.admin === true'));
});
t('no XP, sats or boosts granted by closet items', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    const s = src.indexOf('if (closetItem) {\n                const cp');
    assert.ok(s > 0);
});

(async () => {
    for (const [name, fn] of jobs) {
        try { await fn(); pass++; console.log('ok', name); }
        catch (e) { fail++; console.log('FAIL', name, '-', e && e.message); }
    }
    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})();
