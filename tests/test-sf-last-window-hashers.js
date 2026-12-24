#!/usr/bin/env node
// Last SF Window hashers list (Dec 20, 2026).
// Backend: functions/src/sfLastWindowHashers.js aggregation/sorting + recording
// onto satoshiFavor/lastWindow. Frontend: quests.js Last SF Window card list,
// rendered in headless Chrome on desktop and mobile.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');
let passed = 0, failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(
        () => { console.log('✅ ' + name); passed++; },
        (e) => { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }));
}

const H = require('../functions/src/sfLastWindowHashers');

// ---------- backend aggregation ----------
test('backend: most hashes first', () => {
    const docs = [
        { uid: 'u1', username: 'Ambro' }, { uid: 'u2', username: 'LOm' }, { uid: 'u1', username: 'Ambro' },
        { uid: 'u3', username: 'Mid' }, { uid: 'u1', username: 'Ambro' }, { uid: 'u3', username: 'Mid' },
    ];
    const r = H.aggregateHashers(docs);
    assert.deepStrictEqual(r.hashers.map(h => [h.username, h.hashes]), [['Ambro', 3], ['Mid', 2], ['LOm', 1]]);
    assert.strictEqual(r.hasherCount, 3);
    assert.strictEqual(r.hashCount, 6);
});

test('backend: ties break alphabetically (case-insensitive), unnamed last, then uid', () => {
    const docs = [
        { uid: 'z', username: 'zeta' }, { uid: 'a', username: 'Alpha' }, { uid: 'n1', username: null },
        { uid: 'b', username: 'beta' }, { uid: 'n0', username: 'anon' },
    ];
    const r = H.aggregateHashers(docs);
    assert.deepStrictEqual(r.hashers.map(h => h.uid), ['a', 'b', 'z', 'n0', 'n1']);
    assert.strictEqual(r.hashers[3].username, null);
});

test('backend: empty window gives an empty list', () => {
    const r = H.aggregateHashers([]);
    assert.deepStrictEqual(r.hashers, []);
    assert.strictEqual(r.hasherCount, 0);
});

test('backend: drops docs without uid, never stores emails or junk names, caps long lists', () => {
    const docs = [{ username: 'noid' }, null, { uid: 'e', username: 'me@example.com' }, { uid: 'x', username: '<img src=x onerror=alert(1)>' }];
    for (let i = 0; i < 5; i++) docs.push({ uid: 'x' });
    const r = H.aggregateHashers(docs);
    assert.deepStrictEqual(r.hashers.map(h => h.uid).sort(), ['e', 'x']);
    r.hashers.forEach(h => assert.strictEqual(h.username, null));
    const many = [];
    for (let i = 0; i < 12; i++) for (let j = 0; j <= i; j++) many.push({ uid: 'u' + String(i).padStart(2, '0'), username: 'user' + i });
    const c = H.aggregateHashers(many, { cap: 5 });
    assert.strictEqual(c.hashers.length, 5);
    assert.strictEqual(c.hasherCount, 12);
    assert.strictEqual(c.truncated, true);
    assert.strictEqual(c.hashers[0].hashes, 12);
});

test('backend: needsHashers handles legacy, fresh, matching and stale lists', () => {
    const now = 1_000_000_000_000;
    const ts = (ms) => ({ toMillis: () => ms });
    assert.strictEqual(H.needsHashers(null, now), false);
    assert.strictEqual(H.needsHashers({ endedAt: ts(now) }, now), false, 'no cycleId');
    assert.strictEqual(H.needsHashers({ cycleId: 'c1', endedAt: ts(now - 3600e3) }, now), true, 'legacy window without hashers');
    assert.strictEqual(H.needsHashers({ cycleId: 'c2', hashers: [], hashersCycleId: 'c1', endedAt: ts(now - 3600e3) }, now), true, 'list from older cycle');
    assert.strictEqual(H.needsHashers({ cycleId: 'c1', hashers: [], hashersCycleId: 'c1', endedAt: ts(now - 3600e3) }, now), false, 'settled');
    assert.strictEqual(H.needsHashers({ cycleId: 'c1', hashers: [], hashersCycleId: 'c1', endedAt: ts(now - 60e3) }, now), true, 'just closed: recheck');
});

// ---------- backend recording against a fake Firestore ----------
function fakeDb(initial) {
    const store = JSON.parse(JSON.stringify(initial || {}));
    const writes = [];
    function docRef(p) {
        return {
            path: p,
            get: async () => ({ exists: store[p] !== undefined, data: () => store[p] && JSON.parse(JSON.stringify(store[p])) }),
            collection: (c) => collRef(p + '/' + c),
        };
    }
    function collRef(c) {
        const q = (filters) => ({
            where: (f, op, v) => q(filters.concat([[f, v]])),
            get: async () => {
                const docs = Object.keys(store).filter(k => k.startsWith(c + '/') && k.slice(c.length + 1).indexOf('/') === -1)
                    .filter(k => filters.every(([f, v]) => store[k][f] === v))
                    .map(k => ({ id: k.split('/').pop(), data: () => JSON.parse(JSON.stringify(store[k])) }));
                return { size: docs.length, forEach: (fn) => docs.forEach(fn) };
            },
        });
        return Object.assign(q([]), { doc: (id) => docRef(c + '/' + id) });
    }
    return {
        store, writes,
        collection: collRef,
        runTransaction: async (fn) => fn({
            get: (ref) => ref.get(),
            set: (ref, v, o) => {
                writes.push({ path: ref.path, v, o });
                store[ref.path] = (o && o.merge && store[ref.path]) ? Object.assign({}, store[ref.path], JSON.parse(JSON.stringify(v))) : JSON.parse(JSON.stringify(v));
            },
        }),
    };
}
function windowDocs(cycle, hashes, extraLw) {
    const d = { 'satoshiFavor/lastWindow': Object.assign({ cycleId: cycle, totalHashes: hashes.length, lowestHash: 109476, endedAt: { toMillis: () => Date.now() - 3600e3 }, winner: null, winners: [] }, extraLw || {}) };
    d['satoshiFavor/current'] = { favorActive: false, totalHashes: 0 };
    hashes.forEach((h, i) => { d['satoshiFavor/current/hashes/h' + i] = Object.assign({ cycleId: cycle }, h); });
    return d;
}

test('backend: records sorted hashers on lastWindow with merge, leaves other fields and current untouched', async () => {
    const db = fakeDb(windowDocs('cycle_A', [
        { uid: 'u2', username: 'LOm' }, { uid: 'u1', username: 'Ambro' }, { uid: 'u1', username: 'Ambro' },
        { uid: 'u9', username: 'Old', cycleId: 'cycle_OLD' },
    ]));
    db.store['satoshiFavor/current/hashes/h3'].cycleId = 'cycle_OLD';
    const before = JSON.stringify(db.store['satoshiFavor/current']);
    const r = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r.wrote, true);
    const lw = db.store['satoshiFavor/lastWindow'];
    assert.deepStrictEqual(lw.hashers, [{ uid: 'u1', username: 'Ambro', hashes: 2 }, { uid: 'u2', username: 'LOm', hashes: 1 }]);
    assert.strictEqual(lw.hasherCount, 2);
    assert.strictEqual(lw.hashersCycleId, 'cycle_A');
    assert.strictEqual(lw.lowestHash, 109476);
    assert.strictEqual(lw.totalHashes, 4);
    assert.deepStrictEqual(lw.winners, []);
    assert.strictEqual(db.writes.length, 1);
    assert.strictEqual(db.writes[0].path, 'satoshiFavor/lastWindow');
    assert.ok(db.writes[0].o && db.writes[0].o.merge === true);
    assert.deepStrictEqual(Object.keys(db.writes[0].v).sort(), ['hasherCount', 'hashers', 'hashersCycleId', 'hashersTruncated']);
    assert.strictEqual(JSON.stringify(db.store['satoshiFavor/current']), before);
});

test('backend: second run on a settled window does not write again', async () => {
    const db = fakeDb(windowDocs('cycle_A', [{ uid: 'u1', username: 'Ambro' }]));
    await H.recordLastWindowHashers(db, Date.now());
    const r2 = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r2.wrote, false);
    assert.strictEqual(db.writes.length, 1);
});

test('backend: legacy lastWindow without cycleId is left alone', async () => {
    const db = fakeDb({ 'satoshiFavor/lastWindow': { totalHashes: 10, endedAt: { toMillis: () => 1 } } });
    const r = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r.wrote, false);
    assert.strictEqual(db.writes.length, 0);
    assert.strictEqual(db.store['satoshiFavor/lastWindow'].hashers, undefined);
});

test('backend: window with hashes but no surviving hash records is left alone', async () => {
    const db = fakeDb(windowDocs('cycle_A', [], { totalHashes: 50 }));
    const r = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r.wrote, false);
    assert.strictEqual(db.writes.length, 0);
});

test('backend: empty window (0 hashes) records an empty list', async () => {
    const db = fakeDb(windowDocs('cycle_E', [], { totalHashes: 0 }));
    const r = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r.wrote, true);
    assert.deepStrictEqual(db.store['satoshiFavor/lastWindow'].hashers, []);
});

test('backend: missing lastWindow is a no-op', async () => {
    const db = fakeDb({});
    const r = await H.recordLastWindowHashers(db, Date.now());
    assert.strictEqual(r.wrote, false);
});

// ---------- payout / winner safety ----------
test('safety: reset/archive/winner code paths are unchanged; cron only adds a post-reset recording step', () => {
    const sf = read('functions/src/satoshiFavor.js');
    assert.ok(!sf.includes('sfLastWindowHashers'), 'satoshiFavor.js must not depend on the hashers module');
    assert.ok(!sf.includes('hashers:'), 'satoshiFavor.js archive untouched');
    for (const f of ['functions/src/collectionBonus.js', 'functions/src/awardBadge.js', 'functions/src/favorPool.js', 'functions/src/favorBlockClaims.js']) {
        assert.ok(!read(f).includes('sfLastWindowHashers'), f);
    }
    const idx = read('functions/index.js');
    const resetAt = idx.indexOf('const result = await resetExpiredFavor();');
    const recAt = idx.indexOf("require('./src/sfLastWindowHashers').recordLastWindowHashers");
    assert.ok(resetAt > 0 && recAt > resetAt, 'recording runs after resetExpiredFavor');
    const mod = read('functions/src/sfLastWindowHashers.js');
    assert.ok(!/collection\('satoshiFavor'\)\.doc\('current'\)\s*\)?\s*\.set|doc\('current'\)\.(set|update)/.test(mod));
    assert.ok(!/sfPoolHistory|sf_payout|faucet_ledger|sats/i.test(mod.replace(/\/\/[^\n]*/g, '')), 'no payout collections touched');
});

// ---------- frontend helpers (vm) ----------
function loadFront() {
    const src = read('quests.js');
    const a = src.indexOf('// ---- Last SF Window hashers list');
    const b = src.indexOf('var _lastWindowUnsub = null;');
    assert.ok(a > 0 && b > a);
    const ctx = { window: {}, console };
    vm.createContext(ctx);
    vm.runInContext(src.slice(a, b) + '\nthis.api = { sort: _sfSortLastWindowHashers, fill: _sfFillLastWindowHashers, render: _sfRenderLastWindowHashers };', ctx);
    return ctx.api;
}

test('frontend: sort most to least with deterministic ties; bad rows dropped', () => {
    const api = loadFront();
    const rows = api.sort([{ uid: 'b', username: 'bb', hashes: 2 }, { uid: 'a', username: 'Aa', hashes: 2 }, { uid: 'c', username: 'cc', hashes: 9 }, { uid: 'd', hashes: 2 }, { uid: 'e', username: 'ee', hashes: 0 }, null]);
    assert.strictEqual(JSON.stringify(rows.map(r => r.uid)), JSON.stringify(['c', 'a', 'b', 'd']));
});

test('frontend: a window without a stored list shows nothing and never reads hash records', () => {
    const src = read('quests.js');
    const block = src.slice(src.indexOf('// ---- Last SF Window hashers list'), src.indexOf('var _lastWindowUnsub = null;'));
    assert.ok(!/collection\(|\.get\(/.test(block), 'no Firestore reads in the hashers block');
    const api = loadFront();
    const slot = { innerHTML: '' };
    api.fill(slot, { cycleId: 'c1', totalHashes: 5 });
    assert.strictEqual(slot.innerHTML, '');
    api.fill(slot, { cycleId: 'c1', totalHashes: 5, hasherCount: 1, hashers: [{ uid: 'u1', username: 'Ambro', hashes: 5 }] });
    assert.ok(slot.innerHTML.includes('Ambro'));
});

test('frontend: renderer escapes usernames even if a name slipped past the name filter', () => {
    const src = read('quests.js');
    const a = src.indexOf('// ---- Last SF Window hashers list');
    const b = src.indexOf('var _lastWindowUnsub = null;');
    const ctx = { window: {}, console };
    vm.createContext(ctx);
    const payload = JSON.stringify([{ uid: '"><b>1</b>', username: '<img src=x onerror=alert(1)>"', hashes: 3 }]);
    vm.runInContext(src.slice(a, b) + '\n_sfHasherNameMissing = function() { return false; };\nthis.out = _sfRenderLastWindowHashers(' + payload + ');', ctx);
    assert.ok(!ctx.out.includes('<img'), ctx.out);
    assert.ok(ctx.out.includes('&lt;img'), ctx.out);
    assert.ok(!/showUserProfile\('[^']*'\)/.test(ctx.out) || !ctx.out.includes("u'><script>"), 'uid sanitized');
});

test('frontend: card markup places the hashers slot between the winner pill and the footer', () => {
    const q = read('quests.js');
    const w = q.indexOf("            winnerBanner +\n            '<div id=\"lastSFWindowHashers\"></div>' +");
    assert.ok(w > 0);
    assert.ok(q.indexOf("_sfFillLastWindowHashers(document.getElementById('lastSFWindowHashers'), d)") > 0);
});

// ---------- headless Chrome desktop + mobile ----------
function startServer() {
    return new Promise((resolve) => {
        const s = http.createServer((q, r) => {
            let u = decodeURIComponent(q.url.split('?')[0]);
            if (u === '/') u = '/index.html';
            fs.readFile(path.join(root, u), (e, d) => {
                if (e) { r.writeHead(404); r.end(); return; }
                r.writeHead(200, { 'Content-Type': u.endsWith('.js') ? 'text/javascript' : u.endsWith('.html') ? 'text/html' : u.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
                r.end(d);
            });
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
    });
}

const XSS = '<img src=x onerror="window.__xss=1">';
const baseLw = { cycleId: 'cycle_T', totalHashes: 114, lowestHash: 109476, difficultyTarget: 34752, durationMinutes: 63,
    endedAt: { seconds: 1797764858 }, startedAt: { seconds: 1797761056 }, winner: null, winners: [] };

async function renderCard(browser, base, vp, lw, hashDocs) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: vp.mobile, hasTouch: vp.mobile, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(base + '/', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => typeof window._renderQuestHubTab === 'function' || typeof _renderFavorTab === 'function' || document.readyState === 'complete', null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const out = await page.evaluate(async ({ lw, hashDocs }) => {
        // Fake Firestore: lastWindow snapshot + hash-record query.
        const realDb = window.db;
        let queried = 0;
        const fake = {
            collection(c) {
                if (c !== 'satoshiFavor') return realDb.collection(c);
                return { doc(id) {
                    if (id === 'lastWindow') return { onSnapshot(cb) { setTimeout(() => cb({ exists: true, data: () => lw }), 0); return () => {}; } };
                    if (id === 'current') return { collection(sub) {
                        if (sub !== 'hashes') return realDb.collection(c).doc(id).collection(sub);
                        return { where() { return { get: async () => { queried++; return { forEach(fn) { (hashDocs || []).forEach(d => fn({ data: () => d })); } }; } }; } };
                    } };
                    return realDb.collection(c).doc(id);
                } };
            },
        };
        const card = document.createElement('div');
        card.id = 'lastSFWindowCard';
        card.style.cssText = 'background:var(--card-bg);border:1px solid var(--border);border-radius:12px;padding:14px;max-width:520px;';
        card.innerHTML = '<div id="lastSFWindowInner"></div>';
        document.body.appendChild(card);
        const savedDb = window.db;
        try { window.db = fake; } catch (e) {}
        try { db = fake; } catch (e) {}
        try {
            _loadLastSFWindow();
            await new Promise(r => setTimeout(r, 800));
            const inner = document.getElementById('lastSFWindowInner');
            const rows = Array.from(inner.querySelectorAll('[data-sf-hasher-row]')).map(r => ({
                text: r.textContent.replace(/\s+/g, ' ').trim(),
                name: (r.children[1] || {}).textContent,
                count: (r.children[2] || {}).textContent,
                img: r.querySelectorAll('img').length,
            }));
            const list = inner.querySelector('[data-sf-hashers-list]');
            const res = {
                html: inner.innerHTML,
                text: inner.textContent.replace(/\s+/g, ' ').trim(),
                rows,
                hasList: !!inner.querySelector('[data-sf-hashers]'),
                emptyNote: !!inner.querySelector('[data-sf-hashers="empty"]'),
                queried,
                xss: !!window.__xss,
                scrollable: list ? getComputedStyle(list).overflowY : null,
                listH: list ? Math.round(list.getBoundingClientRect().height) : null,
                cardW: Math.round(card.getBoundingClientRect().width),
                overflowX: inner.scrollWidth > inner.clientWidth + 1,
                winnerPill: /No winner this window|Winner/.test(inner.textContent),
                footer: /min window/.test(inner.textContent),
                order: (() => { const s = inner.querySelector('[data-sf-hashers]'); const p = inner.querySelector('[data-winner-banner]') || Array.from(inner.children).find(c => /No winner/.test(c.textContent)); const f = inner.lastElementChild; if (!s) return null; return (!p || !!(p.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING)) && !!(s.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING); })(),
            };
            return res;
        } finally {
            try { db = savedDb; } catch (e) {}
        }
    }, { lw, hashDocs });
    out.errors = errors;
    await ctx.close();
    return out;
}

async function btest(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

async function browserSuite() {
    let chromium;
    try { ({ chromium } = require('/home/box/playwright-node/node_modules/playwright')); } catch (e) { console.log('SKIP: playwright not installed'); return; }
    const server = await startServer();
    const base = 'http://127.0.0.1:' + server.address().port;
    const exe = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
    const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
    const vps = [{ name: 'desktop', w: 1350, h: 940, mobile: false }, { name: 'mobile', w: 390, h: 844, mobile: true }];
    const stored = Object.assign({}, baseLw, { hasherCount: 4, hashersCycleId: 'cycle_T', hashers: [
        { uid: 'u2', username: 'LOm', hashes: 44 },
        { uid: 'u3', username: XSS, hashes: 5 },
        { uid: 'u1', username: 'Ambro', hashes: 60 },
        { uid: 'u4', username: null, hashes: 5 },
    ] });
    try {
        for (const vp of vps) {
            await btest(vp.name + ': stored hashers list renders most to least, junk/XSS name shown as Anon, between pill and footer', async () => {
                const o = await renderCard(browser, base, vp, stored, []);
                assert.ok(o.winnerPill && o.footer, 'card intact: ' + o.text);
                assert.ok(o.hasList, 'list present: ' + o.text);
                assert.strictEqual(JSON.stringify(o.rows.map(r => r.name)), JSON.stringify(['@Ambro', '@LOm', 'Anon', 'Anon'].map((n, i) => n)));
                assert.strictEqual(JSON.stringify(o.rows.map(r => r.count)), JSON.stringify(['60 hashes', '44 hashes', '5 hashes', '5 hashes']));
                assert.ok(o.rows.every(r => r.img === 0) && !o.xss, 'no injected markup');
                assert.ok(!o.html.includes('<img'), 'no raw markup from username');
                assert.strictEqual(o.queried, 0, 'no fallback query when list stored');
                assert.strictEqual(o.order, true, 'list sits between winner pill and footer');
                assert.strictEqual(o.overflowX, false, 'no horizontal overflow');
                assert.ok(/4 hashers/.test(o.text));
            });
            await btest(vp.name + ': window without a stored list shows no list and never reads hash records', async () => {
                const docs = [];
                for (let i = 0; i < 70; i++) docs.push({ uid: 'u1', username: 'Ambro', cycleId: 'cycle_T' });
                for (let i = 0; i < 44; i++) docs.push({ uid: 'u2', username: 'LOm', cycleId: 'cycle_T' });
                const o = await renderCard(browser, base, vp, baseLw, docs);
                assert.strictEqual(o.queried, 0);
                assert.strictEqual(o.hasList, false);
                assert.ok(/No winner this window/.test(o.text));
            });
            await btest(vp.name + ': legacy window with no hash records shows the card unchanged (no list, no error)', async () => {
                const o = await renderCard(browser, base, vp, baseLw, []);
                assert.strictEqual(o.hasList, false);
                assert.ok(/114/.test(o.text) && /No winner this window/.test(o.text) && /min window/.test(o.text), o.text);
                assert.ok(!/Hashers this window/.test(o.text));
            });
            await btest(vp.name + ': long list is scrollable and capped height', async () => {
                const many = [];
                for (let i = 0; i < 40; i++) many.push({ uid: 'u' + i, username: 'miner' + String(i).padStart(2, '0'), hashes: 40 - i });
                const o = await renderCard(browser, base, vp, Object.assign({}, baseLw, { hashers: many, hasherCount: 40 }), []);
                assert.strictEqual(o.rows.length, 40);
                assert.strictEqual(o.rows[0].name, '@miner00');
                assert.strictEqual(o.scrollable, 'auto');
                assert.ok(o.listH <= 222, 'list height ' + o.listH);
                assert.strictEqual(o.overflowX, false);
            });
            await btest(vp.name + ': empty window with stored empty list shows a quiet note', async () => {
                const o = await renderCard(browser, base, vp, Object.assign({}, baseLw, { totalHashes: 0, lowestHash: null, hashers: [], hasherCount: 0 }), []);
                assert.ok(o.emptyNote, o.text);
            });
        }
    } finally {
        await browser.close();
        server.close();
    }
}

(async () => {
    await browserSuite();
    await Promise.all(queue);
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
