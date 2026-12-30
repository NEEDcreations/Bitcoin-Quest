#!/usr/bin/env node
'use strict';

// TCTV header time chip + Nacho couch quote (Dec 30, 2026).
// The chip is "Time of the current Bitcoin block". mempool's websocket "init"
// sends recent blocks oldest first, and the old code took blocks[0], so the
// chip showed the time of a block 7 behind the height next to it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const tv = fs.readFileSync(path.join(root, 'timechain-tv.js'), 'utf8');

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(Promise.resolve().then(fn).then(
        function () { console.log('✅ ' + name); passed++; },
        function (err) { console.log('❌ ' + name + ': ' + (err && err.message)); failed++; }
    ));
}
const flush = () => new Promise(r => setTimeout(r, 10));

function moduleSrc() {
    const start = tv.indexOf('/* TCTV live block height chip');
    assert.ok(start > 0, 'block height module missing');
    const end = tv.indexOf('}();', start);
    return tv.slice(start, end + 4);
}

function wsHandlerSrc() {
    const start = tv.indexOf('i.onmessage=function(i){try{var t=JSON.parse(i.data);if(t&&t.block');
    assert.ok(start > 0, 'blocksurf websocket handler missing');
    const end = tv.indexOf(',i.onclose=', start);
    assert.ok(end > start);
    return tv.slice(start + 'i.onmessage='.length, end);
}

// Real block times (unix seconds) from mempool.space.
const T_981981 = 1798449615; // Dec 28, 2026, 4:20 AM ET
const T_981988 = 1798453698; // Dec 28, 2026, 5:28 AM ET
const T_982309 = 1798635294; // Dec 30, 2026, 7:54 AM ET

function harness(opts) {
    opts = opts || {};
    const timeEl = { textContent: '', title: '' };
    const heightEl = { textContent: '—' };
    const fetched = [];
    const sb = {
        Number, isFinite, Math, parseInt, Promise, Date, isNaN, JSON,
        document: {
            hidden: false,
            getElementById: function (id) {
                if (id === 'tctv-block-height') return {};
                if (id === 'tctv-block-height-val') return heightEl;
                if (id === 'tctv-blocksurf-time') return timeEl;
                return null;
            },
            addEventListener: function () {}
        },
        setInterval: function () { return 1; },
        setTimeout: function () { return 2; },
        clearTimeout: function () {},
        fetch: function (url) {
            fetched.push(url);
            const m = /\/api\/v1\/blocks\/(\d+)$/.exec(url);
            if (m && opts.times && opts.times[m[1]]) {
                const h = Number(m[1]);
                return Promise.resolve({ ok: true, json: function () { return Promise.resolve([{ height: h, timestamp: opts.times[m[1]] }]); } });
            }
            if (url.indexOf('/blocks/tip/height') >= 0 && opts.tip) {
                return Promise.resolve({ ok: true, text: function () { return Promise.resolve(String(opts.tip)); } });
            }
            return Promise.reject(new Error('unexpected ' + url));
        }
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(moduleSrc(), sb);
    // Websocket handler with E stubbed (Blocksurf channel surf is not under test).
    const surfed = [];
    sb.E = function (h) { surfed.push(h); };
    sb.__handler = vm.runInContext('(' + wsHandlerSrc() + ')', sb);
    return { sb, timeEl, heightEl, fetched, surfed };
}

function wsInit(heights, times) {
    return { data: JSON.stringify({ blocks: heights.map(function (h, k) { return { height: h, timestamp: times[k] }; }) }) };
}

test('chip label is the ET block time without the ", 26" year', function () {
    const { sb } = harness();
    const text = sb.tctvFormatBlockTime(T_981988);
    assert.strictEqual(text, 'Dec 28, 5:28 AM ET');
    assert.strictEqual(sb.tctvFormatBlockTime(T_982309), 'Dec 30, 7:54 AM ET');
    assert.ok(!/, \d\d,/.test(text), text);
});

test('websocket init list (oldest first) records the newest block, not blocks[0]', function () {
    const { sb, surfed } = harness();
    sb.__handler(wsInit([981981, 981982, 981983, 981984, 981985, 981986, 981987, 981988],
        [T_981981, 0, 0, 0, 0, 0, 0, T_981988]));
    assert.strictEqual(sb._tctvIncomingBlockTime, T_981988);
    assert.strictEqual(sb._tctvIncomingBlockTimeHeight, 981988);
    assert.deepStrictEqual(surfed, [981988]);
});

test('single new-block websocket message records that block and its height', function () {
    const { sb } = harness();
    sb.__handler({ data: JSON.stringify({ block: { height: 981988, timestamp: T_981988 } }) });
    assert.strictEqual(sb._tctvIncomingBlockTime, T_981988);
    assert.strictEqual(sb._tctvIncomingBlockTimeHeight, 981988);
});

test('Phil screenshot case: height 981,988 shows 5:28 AM, not 4:20 AM', async function () {
    const { sb, timeEl, heightEl } = harness({ tip: 981988, times: { 981988: T_981988 } });
    sb.tctvSetBlockHeight(981988);
    await flush();
    // init arrives with the 8 recent blocks, oldest first
    sb.__handler(wsInit([981981, 981982, 981983, 981984, 981985, 981986, 981987, 981988],
        [T_981981, 0, 0, 0, 0, 0, 0, T_981988]));
    // next 45s poll sets the same tip height again
    sb.tctvBlockHeightTick();
    await flush(); await flush();
    assert.strictEqual(heightEl.textContent, '981,988');
    assert.strictEqual(timeEl.textContent, 'Dec 28, 5:28 AM ET');
    assert.ok(timeEl.title.indexOf('Block 981988 at ') === 0, timeEl.title);
});

test('a websocket time for a different height is not painted on the shown block', async function () {
    const { sb, timeEl } = harness({ times: { 981988: T_981988 } });
    sb._tctvIncomingBlockTime = T_981981;
    sb._tctvIncomingBlockTimeHeight = 981981;
    sb.tctvSetBlockHeight(981988);
    await flush(); await flush();
    assert.strictEqual(timeEl.textContent, 'Dec 28, 5:28 AM ET');
    assert.strictEqual(sb._tctvIncomingBlockTime, null);
});

test('a matching websocket time is used without a refetch', async function () {
    const { sb, timeEl, fetched } = harness({ times: {} });
    sb._tctvIncomingBlockTime = T_982309;
    sb._tctvIncomingBlockTimeHeight = 982309;
    sb.tctvSetBlockHeight(982309);
    await flush();
    assert.strictEqual(timeEl.textContent, 'Dec 30, 7:54 AM ET');
    assert.strictEqual(fetched.length, 0);
});

test('chip title still says it is the current block time', function () {
    assert.ok(tv.includes('title="Time of the current Bitcoin block"'));
});

test('Nacho news quote reads exactly "Bullish as Heaven!" and the old line is gone', function () {
    assert.ok(!/bullish as hell/i.test(tv), 'old quote still present');
    const news = /news:\["Another day, another adoption milestone\. 📰","Boomers are starting to get it\. 😅","([^"]*)"\]/.exec(tv);
    assert.ok(news, 'news quote list not found');
    assert.strictEqual(news[1], 'Bullish as Heaven!');
    assert.strictEqual(tv.split('Bullish as Heaven!').length - 1, 1);
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
