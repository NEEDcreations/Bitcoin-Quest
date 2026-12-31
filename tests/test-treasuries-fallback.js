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

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
