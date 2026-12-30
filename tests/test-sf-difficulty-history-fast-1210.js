// Satoshi's Favor Difficulty History: the hashes and luck listener starts at once instead of
// waiting for the winner query, the last known values paint first from localStorage, and the
// winner query is still what fills the block counts.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const Q = H.read('quests.js');

const RETARGET_MS = 1794655819097;
const HISTORY = [
    { date: '2026-10-01', target: 20000, label: '-50%', hashes: 5000000, since: 1790000000000 },
    { date: '2026-11-07', target: 25000, label: '-20%', liveStats: true, since: 1794013380658 },
    { date: '2026-11-14', target: 6837, label: '+265.7%', since: RETARGET_MS },
];

function load(opts) {
    opts = opts || {};
    const els = {};
    const log = [];
    const store = opts.storage || {};
    function el(id) { return els[id] || (els[id] = { id: id, textContent: '\u2026', style: {} }); }
    ['sfDifficultyHistoryBody', 'sfTotalBlocks', 'sfTotalHashes'].forEach(el);
    HISTORY.forEach(function(r, i) { el('sfBlocksRow' + i); el('sfHashesRow' + i); el('sfLuckRow' + i); });
    let statsCb = null, statsErr = null, unsubbed = 0, winnerResolve = null, winnerReject = null;
    const db = {
        collection: function(c) {
            return { doc: function(d) {
                if (c === 'satoshiFavor' && d === 'difficultyStats') {
                    return { onSnapshot: function(cb, err) { statsCb = cb; statsErr = err; log.push('stats-listener'); return function() { unsubbed++; }; } };
                }
                return { collection: function() { return { where: function(f, op, v) {
                    log.push('winner-query:' + f + op + v);
                    return { get: function() { return new Promise(function(res, rej) { winnerResolve = res; winnerReject = rej; }); } };
                } }; } };
            } };
        },
    };
    const sandbox = {
        document: { getElementById: function(id) { return opts.noTable && id === 'sfDifficultyHistoryBody' ? null : (els[id] || null); } },
        db: db,
        localStorage: { getItem: function(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; }, setItem: function(k, v) { store[k] = String(v); } },
        Date: Date,
        console: console,
        _sfShortDate: function(s) { return s; },
    };
    sandbox.window = sandbox;
    sandbox.SF_DIFFICULTY_HISTORY = JSON.parse(JSON.stringify(HISTORY));
    vm.createContext(sandbox);
    const code = [
        H.sliceFunction(Q, 'function _sfCompactNum('),
        H.sliceBetween(Q, 'var _difficultyCurrentUnsub = null;', 'var _lastWindowUnsub = null;'),
        'this._load = _loadDifficultyHistoryBlocks; this._counts = function() { return _sfDhCounts; };',
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'quests.js' });
    function winners(list) { return { forEach: function(fn) { list.forEach(function(d) { fn({ data: function() { return d; } }); }); } }; }
    return {
        els: els, log: log, store: store, win: sandbox,
        txt: function(id) { return els[id].textContent; },
        open: function() { sandbox._load(); },
        snap: function(data) { statsCb({ exists: true, data: function() { return data; } }); },
        resolveWinners: function(list) { winnerResolve(winners(list)); },
        rejectWinners: function() { winnerReject(new Error('x')); },
        failStats: function() { statsErr(); },
        unsubbed: function() { return unsubbed; },
    };
}
const flush = function() { return new Promise(function(r) { setImmediate(r); }); };
const W1 = { timestamp: RETARGET_MS + 1000, difficultyTarget: 6837 };
const W2 = { timestamp: RETARGET_MS + 2000, difficultyTarget: 6837 };
const WOLD = { timestamp: 1794013380658 + 1000, difficultyTarget: 25000 };
const STATS = { target_6837: 100000000, target_25000: 40000000, other: 5 };

test('the hashes listener starts in the same tick as the winner query, not after it', function() {
    const t = load();
    t.open();
    assert.deepStrictEqual(t.log, ['stats-listener', 'winner-query:isWinner==true']);
});

test('hashes and total hashes paint from the first snapshot while the winner query is still pending', function() {
    const t = load();
    t.open();
    t.snap(STATS);
    assert.strictEqual(t.txt('sfHashesRow2'), '100M');
    assert.strictEqual(t.txt('sfHashesRow1'), '40M');
    assert.strictEqual(t.txt('sfTotalHashes'), '145M');
    assert.strictEqual(t.txt('sfTotalBlocks'), '\u2026', 'block total still waits for the query');
    assert.strictEqual(t.txt('sfLuckRow2'), '\u2026', 'luck is not guessed without counts');
    assert.strictEqual(t.txt('sfLuckRow1'), '\u2026');
});

test('when the winner query lands, blocks, totals and luck fill in', async function() {
    const t = load();
    t.open();
    t.snap(STATS);
    t.resolveWinners([W1, W2, WOLD]);
    await flush();
    assert.strictEqual(t.txt('sfBlocksRow2'), '2');
    assert.strictEqual(t.txt('sfBlocksRow1'), '1');
    assert.strictEqual(t.txt('sfBlocksRow0'), '0');
    assert.strictEqual(t.txt('sfTotalBlocks'), '3');
    const cur = (2 * (100000000 / 6837) / 100000000 * 100).toFixed(1) + '%';
    const old = (1 * (100000000 / 25000) / 40000000 * 100).toFixed(1) + '%';
    assert.strictEqual(t.txt('sfLuckRow2'), cur);
    assert.strictEqual(t.txt('sfLuckRow1'), old);
});

test('the order does not matter: counts first then snapshot gives the same screen', async function() {
    const a = load(); a.open(); a.snap(STATS); a.resolveWinners([W1, W2, WOLD]); await flush();
    const b = load(); b.open(); b.resolveWinners([W1, W2, WOLD]); await flush(); b.snap(STATS);
    Object.keys(a.els).forEach(function(id) { assert.strictEqual(b.els[id].textContent, a.els[id].textContent, id); });
});

test('a later stats snapshot keeps luck live with the stored counts', async function() {
    const t = load();
    t.open(); t.snap(STATS); t.resolveWinners([W1, W2]); await flush();
    t.snap({ target_6837: 200000000, target_25000: 40000000 });
    assert.strictEqual(t.txt('sfHashesRow2'), '200M');
    assert.strictEqual(t.txt('sfLuckRow2'), (2 * (100000000 / 6837) / 200000000 * 100).toFixed(1) + '%');
});

test('the winner query is still the source of block counts', function() {
    const fn = H.sliceFunction(Q, 'function _loadDifficultyHistoryBlocks(');
    assert.ok(fn.indexOf(".where('isWinner', '==', true)") !== -1);
    assert.ok(fn.indexOf("collection('hashes')") !== -1);
    // The listener is started before the query, and the query callback does not start it.
    assert.ok(fn.indexOf('_startDifficultyCurrentListener(') < fn.indexOf(".where('isWinner'"));
    const afterQuery = fn.slice(fn.indexOf(".where('isWinner'"));
    assert.ok(afterQuery.indexOf('_startDifficultyCurrentListener') === -1);
});

test('the last known values are saved after a visit and paint before any network on the next', async function() {
    const t = load();
    t.open(); t.snap(STATS); t.resolveWinners([W1, W2, WOLD]); await flush();
    const saved = JSON.parse(t.store.bq_sf_dh_cache_v1);
    assert.deepStrictEqual(saved.counts, [0, 1, 2]);
    assert.strictEqual(saved.rows, 3);
    assert.deepStrictEqual(saved.stats, { target_6837: 100000000, target_25000: 40000000 });
    const t2 = load({ storage: t.store });
    t2.open();
    // No snapshot and no query result yet, only the saved copy.
    assert.strictEqual(t2.txt('sfBlocksRow2'), '2');
    assert.strictEqual(t2.txt('sfTotalBlocks'), '3');
    assert.strictEqual(t2.txt('sfHashesRow2'), '100M');
    assert.strictEqual(t2.txt('sfTotalHashes'), '145M');
    assert.strictEqual(t2.txt('sfLuckRow2'), t.txt('sfLuckRow2'));
    // Live data then replaces it.
    t2.snap({ target_6837: 300000000, target_25000: 40000000 });
    assert.strictEqual(t2.txt('sfHashesRow2'), '300M');
});

test('saved values are ignored when the table shape changed or the copy is damaged', function() {
    const wrongRows = { bq_sf_dh_cache_v1: JSON.stringify({ rows: 7, counts: [1, 1, 1, 1, 1, 1, 1], stats: { target_6837: 9 } }) };
    const t = load({ storage: wrongRows });
    t.open();
    assert.strictEqual(t.txt('sfBlocksRow2'), '\u2026');
    assert.strictEqual(t.txt('sfHashesRow2'), '\u2026');
    ['not json', '{"rows":3,"counts":"x","stats":{"evil":1,"target_6837":"-4"}}'].forEach(function(bad) {
        const u = load({ storage: { bq_sf_dh_cache_v1: bad } });
        u.open();
        assert.strictEqual(u.txt('sfTotalBlocks'), '\u2026');
        assert.strictEqual(u.txt('sfBlocksRow2'), '\u2026');
    });
});

test('a failed winner query shows ? without saved counts and keeps saved counts when there are some', async function() {
    const t = load();
    t.open(); t.rejectWinners(); await flush();
    assert.strictEqual(t.txt('sfBlocksRow2'), '?');
    const t2 = load({ storage: { bq_sf_dh_cache_v1: JSON.stringify({ rows: 3, counts: [0, 1, 2], stats: {} }) } });
    t2.open(); t2.rejectWinners(); await flush();
    assert.strictEqual(t2.txt('sfBlocksRow2'), '2');
});

test('a failed stats listener still shows ? on the current row', function() {
    const t = load();
    t.open(); t.failStats();
    assert.strictEqual(t.txt('sfHashesRow2'), '?');
    assert.strictEqual(t.txt('sfLuckRow2'), '?');
});

test('when the table is gone the listener unsubscribes', function() {
    const t = load({ noTable: true });
    t.open(); t.snap(STATS);
    assert.strictEqual(t.unsubbed(), 1);
});

test('opening the tab twice replaces the old listener', function() {
    const t = load();
    t.open(); t.open();
    assert.strictEqual(t.unsubbed(), 1);
});

run();
