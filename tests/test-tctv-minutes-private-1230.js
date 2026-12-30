#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = n => fs.readFileSync(path.join(root, n), 'utf8');

function slice(src, start, end) {
    const a = src.indexOf(start), b = src.indexOf(end, a);
    assert.ok(a >= 0 && b > a, 'missing source: ' + start);
    return src.slice(a, b);
}

const rows = [
    { uid: 'low', name: 'LowPlayer', minutes: 7, seconds: 427 },
    { uid: 'me', name: 'MyPlayer', minutes: 1234, seconds: 74041 },
    { uid: 'tie1', name: 'TieOne', minutes: 345, seconds: 20701 },
    { uid: 'tie2', name: 'TieTwo', minutes: 345, seconds: 20759 },
    { uid: 'top', name: '<TopPlayer>', minutes: 6123, seconds: 367391 }
];

function setup(withRanking = true, withTiers = true) {
    const elements = {};
    const make = id => ({
        id, attrs: {}, innerHTML: '', style: {}, className: '', children: [],
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        remove() { delete elements[id]; }
    });
    elements.tctvMinutesBoard = make('tctvMinutesBoard');
    elements['tctv-page'] = make('tctv-page');
    const host = make('tctv-chrome');
    host.parentNode = { insertBefore(el) { elements[el.id] = el; } };
    elements['tctv-chrome'] = host;
    let interval = null;
    const listeners = [];
    const auth = {
        currentUser: { uid: 'me' },
        onAuthStateChanged(fn) { listeners.push(fn); fn(auth.currentUser); }
    };
    const window = {};
    const document = {
        readyState: 'complete',
        documentElement: {},
        getElementById: id => elements[id] || null,
        createElement: () => make(''),
        querySelectorAll: () => []
    };
    const firebase = { firestore: () => ({ collection: c => ({ doc: d => ({
        get: async () => ({ exists: true, data: () => c === 'stats' ? { rows: rows.slice() } : { counts: {} } })
    }) }) }) };
    const ctx = { window, document, auth, firebase, console, setTimeout: fn => setImmediate(fn),
        setInterval: fn => { interval = fn; return 1; } };
    window.window = window;
    vm.createContext(ctx);
    if (withTiers) vm.runInContext(read('badge-tiers.data.js'), ctx);
    const ranking = read('ranking.js');
    if (withRanking) {
        const tierStart = ranking.indexOf("// One shared tier label");
        const begin = ranking.indexOf('var TCTV_MINUTES_LB_DOC');
        const end = ranking.indexOf('// PVP leaderboard. One snapshot', begin);
        assert.ok(begin >= 0 && end > begin);
        vm.runInContext(ranking.slice(begin, end), ctx);
    }
    const chrome = read('tctv-chrome.js');
    vm.runInContext(chrome.slice(chrome.indexOf('// Timechain TV per-channel view counts')), ctx);
    const settle = async () => {
        for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
        interval();
        for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
    };
    return {
        window, ctx, auth, elements, settle,
        async render() {
            if (withRanking) {
                window._tctvMinutesLbCache = { time: Date.now(), data: { rows: rows.slice() } };
                await window._loadTctvMinutesLeaderboard();
            }
        },
        change(uid) { auth.currentUser = uid ? { uid } : null; listeners.forEach(fn => fn(auth.currentUser)); }
    };
}

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('PASS ' + name); }

const board = s => s.elements.tctvMinutesBoard.innerHTML;
const strip = s => { const e = s.elements['tctv-top-watchers']; return e.innerHTML + JSON.stringify(e.attrs); };

function hideOthers(html, own) {
    const values = { low: '7 min', me: '1,234 min', tie1: '345 min', tie2: '345 min', top: '6,123 min' };
    for (const [k, v] of Object.entries(values)) {
        if (k !== own && !(k.startsWith('tie') && own && own.startsWith('tie'))) {
            assert.ok(!html.includes(v), 'found ' + v + ' in ' + html);
        }
    }
}

(async () => {
    await test('tiers match the Timechain TV badge thresholds', async () => {
        const s = setup();
        const cases = [[0, 'No tier yet'], [9, 'No tier yet'], [10, 'Bronze'], [299, 'Bronze'], [300, 'Silver'],
            [6000, 'Gold'], [30000, 'Platinum'], [126000, 'Diamond']];
        for (const [m, t] of cases) {
            const want = t === 'No tier yet' ? t : 'Timechain TV Watcher · ' + t;
            assert.strictEqual(s.window._tctvViewerTier({ minutes: m, seconds: m * 60 }), want);
            assert.strictEqual(s.window._tctvViewerTier({ minutes: m }), want);
        }
    });

    await test('old leaderboard keeps minute order and shows exact minutes only for self', async () => {
        const s = setup();
        await s.render();
        const h = board(s);
        const order = ['TopPlayer', 'MyPlayer', 'TieTwo', 'TieOne', 'LowPlayer'];
        const at = order.map(n => h.indexOf(n));
        assert.ok(at.every((n, i) => n >= 0 && (i === 0 || at[i - 1] < n)), h);
        assert.ok(h.includes('1,234 min'));
        assert.ok(h.includes('Timechain TV Watcher · Gold'));
        assert.ok(h.includes('Timechain TV Watcher · Silver'));
        assert.ok(h.includes('No tier yet'));
        assert.ok(!h.includes('<TopPlayer>'));
        hideOthers(h, 'me');
    });

    await test('Top Watchers keeps its order and shows exact minutes only for self', async () => {
        const s = setup();
        await s.settle();
        const h = s.elements['tctv-top-watchers'].innerHTML;
        assert.ok(h.includes('1,234 min'), h);
        hideOthers(strip(s), 'me');
        const at = ['LowPlayer', 'MyPlayer', 'TieOne', 'TieTwo', 'TopPlayer'].map(n => h.indexOf(n));
        assert.ok(at.every((n, i) => n >= 0 && (i === 0 || at[i - 1] < n)), h);
    });

    await test('both views hide previous exact minutes after switching accounts or signing out', async () => {
        const s = setup();
        await s.render(); await s.settle();
        s.change('top'); await s.settle();
        for (const h of [board(s), strip(s)]) {
            assert.ok(h.includes('6,123 min'), h);
            hideOthers(h, 'top');
        }
        s.change(null); await s.settle();
        for (const h of [board(s), strip(s)]) hideOthers(h, null);
    });

    await test('deferred rows do not reveal minutes after the account changes', async () => {
        const s = setup();
        let deferred = [];
        s.ctx._lbSplitRows = (rs, render) => ({ html: render(rs[0], 0), rest: rs.slice(1) });
        s.ctx._lbRestMarker = (id, split, render) => { deferred = split.rest.map(x => () => render(x, 0)); return ''; };
        await s.render();
        s.auth.currentUser = { uid: 'top' };
        assert.ok(!deferred.map(f => f()).join('').includes('1,234 min'));
    });

    await test('missing scripts never reveal minutes', async () => {
        const noRanking = setup(false, true);
        await noRanking.settle();
        hideOthers(strip(noRanking), null);
        const noTiers = setup(true, false);
        await noTiers.render(); await noTiers.settle();
        hideOthers(board(noTiers), 'me');
        hideOthers(strip(noTiers), 'me');
    });

    console.log(passed + ' tests passed');
})().catch(e => { console.error(e); process.exit(1); });
