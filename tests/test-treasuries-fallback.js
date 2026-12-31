#!/usr/bin/env node
// Bitcoin Treasuries card: an empty or rate-limited CoinGecko answer must not wipe the last
// good company data (worker), and the card shows last good numbers with an "as of" line
// instead of "Treasury data unavailable" (client).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; } catch (e) { console.log('\u274C ' + name + ': ' + (e && e.message)); failed++; }
}

const GOOD = {
    total_holdings: 1000000, total_value_usd: 90000000000,
    companies: [
        { name: 'Strategy', symbol: 'MSTR.US', total_holdings: 600000, total_entry_value_usd: 40000000000 },
        { name: 'Miner Co', symbol: 'MINE', total_holdings: 50000, total_entry_value_usd: 1 }
    ]
};

function fakeFetch(mode) {
    return async function (url) {
        if (String(url).indexOf('public_treasury') === -1) return { ok: false, status: 503 };
        if (mode.treasury === 'good') return { ok: true, status: 200, json: async function () { return GOOD; } };
        if (mode.treasury === 'empty') return { ok: true, status: 200, json: async function () { return { companies: [] }; } };
        return { ok: false, status: 429, json: async function () { return {}; } };
    };
}

function loadClient(store) {
    const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
    const fmtA = src.indexOf('function fmtNum(');
    const fmtB = src.indexOf('function fmtCompact(');
    const a = src.indexOf("var TREASURY_LAST_GOOD_KEY = 'btc_treasury_last_good';");
    const b = src.indexOf('// ── Bitcoin ETF Holdings');
    assert.ok(fmtA !== -1 && fmtB > fmtA && a !== -1 && b > a, 'slice bounds');
    const container = { innerHTML: '' };
    const ctx = {
        Date: Date, JSON: JSON, Math: Math, Number: Number, String: String, Array: Array, Object: Object, isFinite: isFinite,
        document: {
            getElementById: function (id) {
                if (id === 'treasuryData') return container;
                if (id === 'treasuryCard') return { removeAttribute: function () {} };
                return null;
            }
        },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); }
        }
    };
    vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(a, b), ctx);
    ctx.container = container;
    return ctx;
}

(async function () {
    const logic = await import(pathToFileURL(path.join(root, 'workers/nacho-search/nacho-logic.mjs')).href);
    const realNow = Date.now;

    await test('worker: treasuryLastGood keeps a recent good payload, marked stale, and drops empty or old ones', () => {
        const now = 1765000000000;
        const good = { at: now - 3600000, data: { treasury: { companies: [{ name: 'A', total_holdings: 1 }], asOf: now - 3600000 }, mstr: { btc: 1 } } };
        const out = logic.treasuryLastGood(good, now);
        assert.ok(out && out.treasury.stale === true);
        assert.strictEqual(out.treasury.asOf, now - 3600000);
        assert.strictEqual(out.treasury.companies.length, 1);
        assert.ok(!good.data.treasury.stale, 'memo entry not mutated');
        assert.strictEqual(logic.treasuryLastGood(null, now), null);
        assert.strictEqual(logic.treasuryLastGood({ at: now, data: { treasury: { companies: [] } } }, now), null);
        assert.strictEqual(logic.treasuryLastGood({ at: now - 8 * 86400000, data: good.data }, now), null);
    });

    await test('worker: a 429 or an empty 200 after a good fetch still returns the last good companies with asOf', async () => {
        const t0 = realNow();
        try {
            Date.now = function () { return t0; };
            const first = await logic.collectBtcData(fakeFetch({ treasury: 'good' }));
            assert.ok(first.treasury && first.treasury.companies.length === 2, 'good fetch fills treasury');
            assert.strictEqual(first.treasury.asOf, t0);
            assert.ok(!first.treasury.stale);

            Date.now = function () { return t0 + 2 * 3600000; };
            const limited = await logic.collectBtcData(fakeFetch({ treasury: '429' }));
            assert.ok(limited.treasury && limited.treasury.companies.length === 2, '429 keeps last good');
            assert.strictEqual(limited.treasury.stale, true);
            assert.strictEqual(limited.treasury.asOf, t0);
            assert.ok(limited.mstr && limited.mstr.btc === 600000, 'Strategy row kept');

            Date.now = function () { return t0 + 3 * 3600000; };
            const empty = await logic.collectBtcData(fakeFetch({ treasury: 'empty' }));
            assert.ok(empty.treasury && empty.treasury.companies.length === 2, 'empty 200 does not wipe');

            Date.now = function () { return t0 + 8 * 86400000; };
            const old = await logic.collectBtcData(fakeFetch({ treasury: '429' }));
            assert.ok(!old.treasury, 'after a week with no good fetch the card falls back to unavailable');
        } finally {
            Date.now = realNow;
        }
    });

    await test('client: live companies render and are saved as last good', () => {
        const store = {};
        const ctx = loadClient(store);
        ctx._renderTreasuryFromSnapshot({ companies: [{ name: 'Strategy', total_holdings: 600000 }], totalHoldings: 1000000, totalValueUsd: 9e10, asOf: 1765000000000 }, 90000);
        assert.ok(ctx.container.innerHTML.indexOf('Strategy') !== -1);
        assert.ok(ctx.container.innerHTML.indexOf('Treasury data unavailable') === -1);
        assert.ok(ctx.container.innerHTML.indexOf('treasury-asof') === -1, 'fresh data has no stale line');
        const saved = JSON.parse(store.btc_treasury_last_good);
        assert.strictEqual(saved.at, 1765000000000);
    });

    await test('client: an empty snapshot with last good data renders companies and an as-of line, not the error', () => {
        const store = { btc_treasury_last_good: JSON.stringify({ treasury: { companies: [{ name: 'Strategy', total_holdings: 600000 }], totalHoldings: 1000000, totalValueUsd: 9e10 }, at: 1765000000000 }) };
        const ctx = loadClient(store);
        ctx._renderTreasuryFromSnapshot(null, 90000);
        assert.ok(ctx.container.innerHTML.indexOf('Strategy') !== -1, 'companies shown');
        assert.ok(ctx.container.innerHTML.indexOf('Treasury data unavailable') === -1, 'no error string');
        assert.ok(/class="treasury-asof"[^>]*>Company data as of [^<]+ · live feed unavailable</.test(ctx.container.innerHTML), 'as-of line');
        ctx._renderTreasuryFromSnapshot({ companies: [] }, 90000);
        assert.ok(ctx.container.innerHTML.indexOf('Strategy') !== -1, 'empty companies array also falls back');
    });

    await test('client: a stale worker payload shows its as-of line', () => {
        const store = {};
        const ctx = loadClient(store);
        ctx._renderTreasuryFromSnapshot({ companies: [{ name: 'Strategy', total_holdings: 1 }], stale: true, asOf: 1765000000000 }, 90000);
        assert.ok(ctx.container.innerHTML.indexOf('treasury-asof') !== -1);
    });

    await test('client: with no last good data at all it still says unavailable', () => {
        const ctx = loadClient({});
        ctx._renderTreasuryFromSnapshot({ companies: [] }, 90000);
        assert.ok(ctx.container.innerHTML.indexOf('Treasury data unavailable') !== -1);
        const bad = loadClient({ btc_treasury_last_good: '{not json' });
        bad._renderTreasuryFromSnapshot(null, 90000);
        assert.ok(bad.container.innerHTML.indexOf('Treasury data unavailable') !== -1, 'corrupt cache is ignored');
    });


    await test('client: direct CoinGecko fallback fetches live companies when worker omits treasury', async () => {
        const store = {};
        const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
        const fmtA = src.indexOf('function fmtNum(');
        const fmtB = src.indexOf('function fmtCompact(');
        const a = src.indexOf("var TREASURY_LAST_GOOD_KEY = 'btc_treasury_last_good';");
        const b = src.indexOf('// ── Bitcoin ETF Holdings');
        const container = { innerHTML: '' };
        const ctx = {
            Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, setTimeout,
            fetch: async function (url) {
                if (String(url).indexOf('api.coingecko.com') !== -1) {
                    return { ok: true, status: 200, json: async () => GOOD };
                }
                return { ok: false, status: 404 };
            },
            document: {
                getElementById: (id) => id === 'treasuryData' ? container : (id === 'treasuryCard' ? { removeAttribute() {} } : null)
            },
            localStorage: {
                getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
                setItem: (k, v) => { store[k] = String(v); }
            }
        };
        vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(a, b), ctx);
        ctx._renderTreasuryFromSnapshot(null, 50000);
        await new Promise(r => setTimeout(r, 30));
        assert.ok(container.innerHTML.indexOf('Strategy') !== -1, 'renders live Strategy row');
        assert.ok(container.innerHTML.indexOf('Treasury data unavailable') === -1);
        assert.ok(store.btc_treasury_last_good, 'caches live fetch in localStorage');
    });

    await test('client: falls back to static treasury-snapshot.json when worker and CoinGecko both fail', async () => {
        const store = {};
        const snap = JSON.parse(fs.readFileSync(path.join(root, 'data/treasury-snapshot.json'), 'utf8'));
        const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
        const fmtA = src.indexOf('function fmtNum(');
        const fmtB = src.indexOf('function fmtCompact(');
        const a = src.indexOf("var TREASURY_LAST_GOOD_KEY = 'btc_treasury_last_good';");
        const b = src.indexOf('// ── Bitcoin ETF Holdings');
        const container = { innerHTML: '' };
        const ctx = {
            Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, setTimeout,
            fetch: async function (url) {
                if (String(url).indexOf('treasury-snapshot.json') !== -1) {
                    return { ok: true, status: 200, json: async () => snap };
                }
                return { ok: false, status: 429 };
            },
            document: {
                getElementById: (id) => id === 'treasuryData' ? container : (id === 'treasuryCard' ? { removeAttribute() {} } : null)
            },
            localStorage: {
                getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
                setItem: (k, v) => { store[k] = String(v); }
            }
        };
        vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(a, b), ctx);
        ctx._renderTreasuryFromSnapshot(null, 50000);
        await new Promise(r => setTimeout(r, 30));
        assert.ok(container.innerHTML.indexOf('Strategy') !== -1, 'renders snapshot companies');
        assert.ok(container.innerHTML.indexOf('snapshot') !== -1, 'marks snapshot honestly');
        assert.ok(container.innerHTML.indexOf('Treasury data unavailable') === -1);
    });

    await test('client: ETF holdings card renders Dec 31, 2026 data, caches it, and uses honest fallback date', async () => {
        const etfData = JSON.parse(fs.readFileSync(path.join(root, 'data/etf-holdings.json'), 'utf8'));
        assert.strictEqual(etfData.totalBtc, 1157149);
        assert.strictEqual(etfData.holdings[0].ticker, 'IBIT');
        assert.strictEqual(etfData.holdings[0].btc, 703824);
        const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
        const fmtA = src.indexOf('function fmtNum(');
        const fmtB = src.indexOf('function fmtCompact(');
        const etfA = src.indexOf('// ── Bitcoin ETF Holdings');
        const etfB = src.indexOf('// Live halving countdown ticker');
        const store = {};
        const container = { innerHTML: '' };
        const ctx = {
            Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, parseFloat,
            fetch: async () => ({ ok: true, status: 200, json: async () => etfData }),
            document: { getElementById: (id) => id === 'etfHoldingsData' ? container : null },
            localStorage: {
                getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
                setItem: (k, v) => { store[k] = String(v); }
            }
        };
        vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(etfA, etfB), ctx);
        ctx._renderEtfHoldings(49502, 20120000);
        await new Promise(r => setTimeout(r, 30));
        assert.ok(container.innerHTML.indexOf('1,157,149 BTC') !== -1, 'renders total BTC');
        assert.ok(container.innerHTML.indexOf('IBIT') !== -1 && container.innerHTML.indexOf('703,824 BTC') !== -1);
        assert.ok(container.innerHTML.indexOf('Updated Dec 31, 2026') !== -1, 'shows updated date');
        assert.ok(container.innerHTML.indexOf('As-of date missing') === -1);
        assert.ok(store.btc_etf_holdings_cache, 'caches ETF JSON in localStorage');

        // Fallback when fetch fails and cache is empty still shows honest Dec 31 date
        const fbContainer = { innerHTML: '' };
        const fbCtx = {
            Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, parseFloat,
            fetch: async () => { throw new Error('offline'); },
            document: { getElementById: (id) => id === 'etfHoldingsData' ? fbContainer : null },
            localStorage: { getItem: () => null, setItem: () => {} }
        };
        vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(etfA, etfB), fbCtx);
        fbCtx._renderEtfHoldings(49502, 20120000);
        await new Promise(r => setTimeout(r, 30));
        assert.ok(fbContainer.innerHTML.indexOf('1,157,149 BTC') !== -1, 'fallback total');
        assert.ok(fbContainer.innerHTML.indexOf('Updated Dec 31, 2026') !== -1, 'fallback honest date');
        assert.ok(fbContainer.innerHTML.indexOf('As-of date missing') === -1);
    });


    await test('client: treasury and ETF holdings display as whole BTC on live, cached and snapshot paths', async () => {
        const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
        const fmtA = src.indexOf('function fmtNum(');
        const fmtB = src.indexOf('function fmtCompact(');
        const a = src.indexOf("var TREASURY_LAST_GOOD_KEY = 'btc_treasury_last_good';");
        const b = src.indexOf('// Live halving countdown ticker');
        for (const mode of ['worker', 'direct', 'cached', 'snapshot']) {
            const initial = {
                totalHoldings: 1283316.67, totalValueUsd: 63566184426, asOf: Date.now(),
                companies: [
                    { name: 'Twenty One Capital', total_holdings: 44035.14 },
                    { name: 'Round Up Co', total_holdings: 1234.56 },
                    { name: 'Missing Co', total_holdings: null }
                ]
            };
            const store = {};
            if (mode === 'cached') store.btc_treasury_last_good = JSON.stringify({ treasury: initial, at: Date.now() });
            const treasury = { innerHTML: '' };
            const etf = { innerHTML: '' };
            const ctx = {
                Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, setTimeout, parseFloat, Intl,
                fetch: async (url) => {
                    if (mode === 'direct' && String(url).indexOf('api.coingecko.com') !== -1)
                        return { ok: true, status: 200, json: async () => ({ total_holdings: initial.totalHoldings, total_value_usd: initial.totalValueUsd, companies: initial.companies }) };
                    if (mode === 'snapshot' && String(url).indexOf('treasury-snapshot.json') !== -1)
                        return { ok: true, status: 200, json: async () => Object.assign({ updated: '2026-12-31T22:30:00Z' }, initial) };
                    return { ok: false, status: 429 };
                },
                document: { getElementById: (id) => id === 'treasuryData' ? treasury : (id === 'etfHoldingsData' ? etf : (id === 'treasuryCard' ? { removeAttribute() {} } : null)) },
                localStorage: {
                    getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
                    setItem: (k, v) => { store[k] = String(v); }
                }
            };
            vm.runInNewContext(src.slice(fmtA, fmtB) + String.fromCharCode(10) + src.slice(a, b) +
                String.fromCharCode(10) + 'globalThis.gov = GOV_HOLDINGS;', ctx);
            ctx.gov[0].btc = 325293.49;
            ctx.gov[1].btc = 190000.5;
            ctx._renderTreasuryFromSnapshot(mode === 'worker' ? initial : null, 50000);
            await new Promise(r => setTimeout(r, 30));
            const text = treasury.innerHTML.replace(/<[^>]+>/g, ' ');
            for (const expected of ['44,035 BTC', '1,235 BTC', '325,293 BTC', '190,001 BTC', '1,283,317', 'Total: 1,933,181 BTC'])
                assert.ok(text.indexOf(expected) !== -1, mode + ': expected ' + expected + ' in ' + text);
            if (mode !== 'direct') assert.ok(treasury.innerHTML.indexOf('font-weight:700;">— BTC') !== -1, mode + ': missing value stays a dash');
            assert.ok(!treasury.innerHTML.includes('44,035.14') && !treasury.innerHTML.includes('1,234.56'), mode + ': fractional company holdings');
            assert.strictEqual(initial.companies[0].total_holdings, 44035.14, mode + ': stored data unchanged');
            if (mode === 'snapshot') assert.ok(treasury.innerHTML.includes('· snapshot'), 'snapshot path rendered');
            if (mode === 'cached') assert.ok(treasury.innerHTML.includes('live feed unavailable'), 'cached path rendered');

            const etfData = JSON.parse(fs.readFileSync(path.join(root, 'data/etf-holdings.json'), 'utf8'));
            assert.ok(Number.isInteger(etfData.totalBtc), 'ETF total is whole');
            for (const h of etfData.holdings) assert.ok(Number.isInteger(h.btc), h.ticker + ' is whole');
            ctx._renderEtfData(etf, [{ ticker: 'IBIT', name: 'BlackRock', btc: 703824.4, color: '#6366f1' }], 1157149.6, 49502, 20120000, etfData.updated);
            assert.ok(etf.innerHTML.indexOf('703,824 BTC') !== -1, 'ETF row rounded');
            assert.ok(etf.innerHTML.indexOf('1,157,150 BTC') !== -1, 'ETF total rounded');
        }
    });

    function loadBothCards(store, responses) {
        const src = fs.readFileSync(path.join(root, 'bitcoin-dashboard.js'), 'utf8');
        const fmtA = src.indexOf('function fmtNum(');
        const fmtB = src.indexOf('function fmtCompact(');
        const a = src.indexOf("var TREASURY_LAST_GOOD_KEY = 'btc_treasury_last_good';");
        const b = src.indexOf('// Live halving countdown ticker');
        const treasury = { innerHTML: '' };
        const etf = { innerHTML: '' };
        const ctx = {
            Date, JSON, Math, Number, String, Array, Object, Promise, isFinite, parseFloat,
            setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; },
            fetch: async (url) => {
                for (const key of Object.keys(responses || {})) {
                    if (String(url).indexOf(key) !== -1) return { ok: true, status: 200, json: async () => responses[key] };
                }
                return { ok: false, status: 429 };
            },
            document: { getElementById: (id) => id === 'treasuryData' ? treasury : (id === 'etfHoldingsData' ? etf : (id === 'treasuryCard' ? { removeAttribute() {} } : null)) },
            localStorage: {
                getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
                setItem: (k, v) => { store[k] = String(v); }
            }
        };
        vm.runInNewContext(src.slice(fmtA, fmtB) + '\n' + src.slice(a, b) + '\nglobalThis.gov = GOV_HOLDINGS;', ctx);
        return { ctx, treasury, etf, store };
    }
    const settle = () => new Promise(r => setTimeout(r, 30));
    const MARKUP = '<img src="x" alt=\'sample\'> & Co';
    const ESCAPED = '&lt;img src=&quot;x&quot; alt=&#39;sample&#39;&gt; &amp; Co';

    function count(text, part) { return text.split(part).length - 1; }
    function assertEscaped(actual, baseline, occurrences, label) {
        assert.ok(!/<img\b/i.test(actual), label + ': no img element');
        assert.deepStrictEqual(actual.match(/<[^>]*>/g), baseline.match(/<[^>]*>/g), label + ': same elements and attributes as plain text');
        assert.strictEqual(count(actual, ESCAPED), occurrences, label + ': escaped text occurrences');
    }

    for (const mode of ['worker', 'direct', 'cached', 'snapshot']) {
        await test('client: treasury names and notes render escaped from ' + mode, async () => {
            async function render(name, government) {
                const data = {
                    totalHoldings: 1000, totalValueUsd: 50000000, total_holdings: 1000, total_value_usd: 50000000,
                    updated: '2026-12-31T22:30:00Z', asOf: Date.now(), source: name, label: name,
                    companies: [{ name: name, total_holdings: 1000 }]
                };
                const store = {};
                if (mode === 'cached') store.btc_treasury_last_good = JSON.stringify({ treasury: data, at: Date.now() });
                const responses = {};
                if (mode === 'direct') responses['api.coingecko.com'] = data;
                if (mode === 'snapshot') responses['treasury-snapshot.json'] = data;
                const h = loadBothCards(store, responses);
                h.ctx.gov[0].name = government;
                h.ctx._renderTreasuryFromSnapshot(mode === 'worker' ? data : null, 50000);
                await settle();
                return h;
            }
            const base = await render('Plain Company', 'Plain Government');
            const h = await render(MARKUP, MARKUP);
            assertEscaped(h.treasury.innerHTML, base.treasury.innerHTML, 2, mode);

            if (mode === 'direct') {
                const saved = JSON.parse(h.store.btc_treasury_last_good);
                assert.strictEqual(saved.treasury.companies[0].name, MARKUP, 'cache keeps raw text; escaping is at render time');
                const again = loadBothCards(h.store, {});
                again.ctx.gov[0].name = MARKUP;
                again.ctx._renderTreasuryFromSnapshot(null, 50000);
                await settle();
                assert.strictEqual(count(again.treasury.innerHTML, ESCAPED), 2, 'cached value escaped again');
                assert.ok(!/<img\b/i.test(again.treasury.innerHTML));
            }

            const noteData = { totalHoldings: 1, totalValueUsd: 1, companies: [{ name: 'Plain Company', total_holdings: 1 }] };
            h.ctx._paintTreasury(h.treasury, noteData, 50000, MARKUP);
            base.ctx._paintTreasury(base.treasury, noteData, 50000, 'Plain note');
            assertEscaped(h.treasury.innerHTML, base.treasury.innerHTML, 2, mode + ' note and government');
        });
    }

    for (const mode of ['fetch', 'cached']) {
        await test('client: ETF ticker, issuer and color render escaped from ' + mode, async () => {
            async function render(text, color) {
                const data = {
                    updated: '2026-12-31T21:00:00Z', totalBtc: 1000, source: text, label: text,
                    holdings: [{ ticker: text, name: text, btc: 1000, color: color }]
                };
                const store = mode === 'cached' ? { btc_etf_holdings_cache: JSON.stringify(data) } : {};
                const h = loadBothCards(store, mode === 'fetch' ? { 'etf-holdings.json': data } : {});
                h.ctx._renderEtfHoldings(50000, 20120000);
                await settle();
                return h;
            }
            const base = await render('Plain ETF', '#6366f1');
            const h = await render(MARKUP, '#123456;color:red');
            assertEscaped(h.etf.innerHTML, base.etf.innerHTML, 2, 'ETF ' + mode);
            const normal = await render('IBIT', '#22c55e');
            assert.ok(normal.etf.innerHTML.indexOf('background:#22c55e;') !== -1, 'valid hex color kept');
        });
    }

    await test('client: CoinGecko names become strings capped at 80 characters; holdings are finite numbers', async () => {
        const h = loadBothCards({}, {
            'api.coingecko.com': {
                total_holdings: 1000, total_value_usd: 'Infinity',
                companies: [
                    { name: 'Invalid text', total_holdings: 'not a number' },
                    { name: 'Invalid infinity', total_holdings: 'Infinity' },
                    { name: 'Invalid negative infinity', total_holdings: -Infinity },
                    { name: 'Missing holdings' },
                    null,
                    { name: 'A'.repeat(120), total_holdings: '123.5' },
                    { name: 12345, total_holdings: 0 },
                    { name: 'B'.repeat(80), total_holdings: 10 },
                    { total_holdings: 5 }
                ]
            }
        });
        h.ctx._renderTreasuryFromSnapshot(null, 50000);
        await settle();
        const live = JSON.parse(h.store.btc_treasury_last_good).treasury;
        assert.deepStrictEqual(live.companies, [
            { name: 'A'.repeat(80), total_holdings: 123.5 },
            { name: '12345', total_holdings: 0 },
            { name: 'B'.repeat(80), total_holdings: 10 },
            { name: '', total_holdings: 5 }
        ]);
        assert.strictEqual(live.totalValueUsd, 0);
        assert.ok(h.treasury.innerHTML.indexOf('A'.repeat(80) + '<') !== -1);
        assert.ok(h.treasury.innerHTML.indexOf('A'.repeat(81)) === -1);
        assert.ok(h.treasury.innerHTML.indexOf('Invalid') === -1);
    });

    await test('client: CoinGecko mapping keeps at most 20 company rows and displays the top 5', async () => {
        const companies = Array.from({ length: 30 }, (_, i) => ({ name: 'Company ' + (i + 1), total_holdings: 1000 - i }));
        const h = loadBothCards({}, { 'api.coingecko.com': { total_holdings: 30000, total_value_usd: 1, companies: companies } });
        h.ctx._renderTreasuryFromSnapshot(null, 50000);
        await settle();
        const rows = JSON.parse(h.store.btc_treasury_last_good).treasury.companies;
        assert.strictEqual(rows.length, 20);
        assert.deepStrictEqual(rows.map(c => c.name), companies.slice(0, 20).map(c => c.name));
        assert.ok(h.treasury.innerHTML.indexOf('>Company 5<') !== -1);
        assert.ok(h.treasury.innerHTML.indexOf('>Company 6<') === -1);

        const snap = JSON.parse(fs.readFileSync(path.join(root, 'data/treasury-snapshot.json'), 'utf8'));
        const allBad = loadBothCards({}, {
            'api.coingecko.com': { companies: [{ name: 'Bad', total_holdings: 'bad' }] },
            'treasury-snapshot.json': snap
        });
        allBad.ctx._renderTreasuryFromSnapshot(null, 50000);
        await settle();
        assert.ok(allBad.treasury.innerHTML.indexOf('Strategy') !== -1, 'no valid rows falls back to snapshot');
    });


    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
