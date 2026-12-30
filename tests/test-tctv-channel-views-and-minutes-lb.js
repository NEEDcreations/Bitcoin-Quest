// TCTV per-channel view counts (+ Oct 22 backfill) and all-time
// TCTV Minutes Viewed leaderboard.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const lib = require('../functions/tctv-presence-lib');
const backfill = require('../functions/scripts/backfill_tctv_channel_views.js');
const minutes = require('../functions/src/tctvMinutesLeaderboard');

let passed = 0, failed = 0, started = false;
const pending = [];
function test(name, fn) {
    const run = async () => {
        try { await fn(); console.log('PASS ' + name); passed++; }
        catch (err) { console.log('FAIL ' + name + ': ' + (err && err.message)); failed++; }
    };
    if (started) return run();
    pending.push(run);
}
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('22 stations are known', () => assert.strictEqual(lib.TCTV_STATIONS.length, 22));

test('channel adds count each newly counted tune by station', () => {
    const adds = lib.channelViewAdds([{ station: 'news', ts: 10 }, { station: 'news', ts: 11 }, { station: 'mining', ts: 12 }], null);
    assert.deepStrictEqual(adds, { news: 2, mining: 1 });
});

test('channel adds ignore unknown stations', () => {
    assert.deepStrictEqual(lib.channelViewAdds([{ station: 'fake-channel', ts: 1 }, { station: '', ts: 1 }, null], null), {});
});

test('tunes at or before the backfill cutoff are not added again', () => {
    const adds = lib.channelViewAdds([{ station: 'news', ts: 100 }, { station: 'news', ts: 101 }, { station: 'music', ts: 99 }], 100);
    assert.deepStrictEqual(adds, { news: 1 });
});

test('cutoff comes only from a positive numeric backfilledThroughMs', () => {
    assert.strictEqual(lib.channelViewCutoffMs(null), null);
    assert.strictEqual(lib.channelViewCutoffMs({}), null);
    assert.strictEqual(lib.channelViewCutoffMs({ backfilledThroughMs: '5' }), null);
    assert.strictEqual(lib.channelViewCutoffMs({ backfilledThroughMs: 123 }), 123);
});

test('already-counted tune docs are not valid, so they never re-add', () => {
    const ts = Date.UTC(2026, 11, 1, 5);
    const day = lib.utcDayKey(ts);
    const id = lib.viewDocId(day, 'abc', 'news');
    const t = { toMillis: () => ts };
    assert.strictEqual(lib.validViewDoc({ viewerId: 'abc', station: 'news', day, ts: t }, id, ts + 1000), true);
    assert.strictEqual(lib.validViewDoc({ viewerId: 'abc', station: 'news', day, ts: t, counted: true }, id, ts + 1000), false);
});

test('minute job updates channel_views inside the same fold transaction', () => {
    const src = read('functions/index.js');
    const start = src.indexOf('exports.tctvAggregatePresence');
    const body = src.slice(start, start + 12000);
    assert.ok(body.includes("doc('channel_views')"), 'reads channel_views');
    assert.ok(body.indexOf('const channelSnap = await tx.get(channelViewsRef);') < body.indexOf('tx.update(freshRefs[i]'), 'channel read happens before writes');
    assert.ok(body.includes('tctvPresence.channelViewAdds(freshTunes, cutoff)'));
    assert.ok(body.includes("patch['counts.' + id] = admin.firestore.FieldValue.increment(adds[id]);"));
});

test('tctvRecordTune keeps once per viewer/channel/UTC day', () => {
    const src = read('timechain-tv.js');
    assert.ok(src.includes('function tctvRecordTune(station)'));
    assert.ok(src.includes('var id=day+"_"+viewer+"_"+station;'));
    const rules = read('firestore.rules');
    assert.ok(rules.includes("docId == request.resource.data.day + '_' + request.resource.data.viewerId + '_' + request.resource.data.station"));
});

test('tctv_stats/* is public read, no client write', () => {
    const rules = read('firestore.rules');
    const m = /match \/tctv_stats\/\{docId\} \{([\s\S]*?)\}/.exec(rules);
    assert.ok(m);
    assert.ok(/allow read: if true;/.test(m[1]));
    assert.ok(/allow write: if false;/.test(m[1]));
});

test('stats/tctv_minutes_leaderboard is readable and not client-writable', () => {
    const rules = read('firestore.rules');
    const start = rules.indexOf('match /stats/{statId} {');
    const block = rules.slice(start, rules.indexOf('\n    }\n', start));
    assert.ok(/allow read: if !statId\.matches\('lb_\.\*'\) \|\| request\.auth != null;/.test(block));
    const writes = block.match(/allow (write|create|update|delete)[^;]*;/g) || [];
    assert.ok(writes.length > 0);
    // Every stats write rule is limited to specific ids (visits, global); none names the TCTV board.
    writes.forEach(w => assert.ok(/statId == '(visits|global)'/.test(w), 'unexpected stats write rule: ' + w));
    writes.forEach(w => assert.ok(!w.includes('tctv_minutes')));
});

function tune(day, viewer, station, counted) {
    const d = { viewerId: viewer, station, day, ts: Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8), 3) };
    if (counted) d.counted = true;
    return { id: day + '_' + viewer + '_' + station, data: d };
}

test('backfill dedupes by doc id across exports and live docs, counted docs included', () => {
    const seen = new Map();
    const skipped = { invalid: 0 };
    const a = tune('20261022', 'u1', 'news', true);
    const b = tune('20261023', 'u1', 'news', true);
    const c = tune('20261023', 'v_abc123', 'mining', false);
    [a, b, a].forEach(x => backfill.addDoc(x.id, x.data, seen, skipped));
    [b, c].forEach(x => backfill.addDoc(x.id, x.data, seen, skipped));
    assert.strictEqual(seen.size, 3);
    const counts = backfill.tally(seen);
    assert.strictEqual(counts.news, 2);
    assert.strictEqual(counts.mining, 1);
    assert.strictEqual(counts.tutorials, 0);
    assert.strictEqual(backfill.sum(counts), 3);
    assert.strictEqual(skipped.invalid, 0);
});

test('backfill skips docs whose id does not match day_viewer_station or unknown station', () => {
    const seen = new Map();
    const skipped = { invalid: 0 };
    const a = tune('20261022', 'u1', 'news');
    backfill.addDoc('20261022_u1_mining', a.data, seen, skipped);
    const b = tune('20261022', 'u2', 'not-a-station');
    backfill.addDoc(b.id, b.data, seen, skipped);
    assert.strictEqual(seen.size, 0);
    assert.strictEqual(skipped.invalid, 2);
});

test('backfill accepts Firestore Timestamp-like ts from live docs', () => {
    const seen = new Map();
    const skipped = { invalid: 0 };
    const a = tune('20261022', 'u1', 'news', true);
    const ms = a.data.ts;
    a.data.ts = { toMillis: () => ms };
    backfill.addDoc(a.id, a.data, seen, skipped);
    assert.strictEqual(seen.size, 1);
});

test('mergeApply on a missing doc writes the backfill as counts', () => {
    const out = backfill.mergeApply(null, { news: 29, mining: 5 }, 1000);
    assert.strictEqual(out.counts.news, 29);
    assert.strictEqual(out.backfilled.mining, 5);
    assert.strictEqual(out.total, 34);
    assert.strictEqual(out.backfilledThroughMs, 1000);
    assert.strictEqual(out.backfilledThrough, new Date(1000).toISOString());
});

test('mergeApply keeps live adds made before the backfill ran, without double counting', () => {
    const out = backfill.mergeApply({ counts: { news: 3 }, total: 3 }, { news: 29 }, 1000);
    assert.strictEqual(out.counts.news, 32);
    const again = backfill.mergeApply(Object.assign({}, out), { news: 29 }, 2000);
    assert.strictEqual(again.counts.news, 32);
});

test('backfill script is dry-run by default and gated', () => {
    const src = read('functions/scripts/backfill_tctv_channel_views.js');
    assert.strictEqual(backfill.parseArgs([]).apply, false);
    assert.throws(() => backfill.parseArgs(['--wat']));
    assert.ok(src.includes('if (args.apply && !args.confirm)'));
    assert.ok(src.includes("'--confirm-phil-ok'"));
    assert.ok(src.indexOf('Pre-image saved') < src.indexOf('await writeChannelViews('));
    assert.ok(src.includes('DRY RUN: nothing written'));
    const a = backfill.parseArgs(['--apply']);
    assert.ok(a.apply && !a.confirm);
});

test('REST value round trip keeps maps and ints', () => {
    const doc = { counts: { news: 3 }, total: 3, backfilledThrough: 'x' };
    const fields = {};
    Object.keys(doc).forEach(k => { fields[k] = backfill.toRestValue(doc[k]); });
    assert.deepStrictEqual(backfill.fromRestDoc({ fields }), doc);
});

test('export reader returns nothing for an empty dir', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tctv-reader-'));
    const reader = require('../functions/scripts/lib/firestore_export_reader');
    assert.deepStrictEqual(Array.from(reader.iterExport(dir, null)), []);
    fs.rmSync(dir, { recursive: true, force: true });
});

const U = (id, data) => ({ id, data });

test('minutes builder sorts by watch time desc and floors to minutes', () => {
    const doc = minutes.buildDoc([
        U('a', { tctvLifetimeSeconds: 600 }),
        U('b', { tctvLifetimeSeconds: 3600 }),
        U('c', { tctvLifetimeSeconds: 125 }),
    ], { a: { username: 'Ann' }, b: { username: 'Bob' }, c: { username: 'Cy' } }, 5);
    assert.deepStrictEqual(doc.rows.map(r => r.uid), ['b', 'a', 'c']);
    assert.deepStrictEqual(doc.rows.map(r => r.minutes), [60, 10, 2]);
    assert.deepStrictEqual(doc.rows.map(r => r.rank), [1, 2, 3]);
    assert.strictEqual(doc.totalUsers, 3);
    assert.strictEqual(doc.totalMinutes, 72);
    assert.strictEqual(doc.updatedAt, 5);
});

test('minutes builder excludes ghost-mode (user or profile) and banned users', () => {
    const doc = minutes.buildDoc([
        U('g', { tctvLifetimeSeconds: 9000, ghostMode: true }),
        U('gp', { tctvLifetimeSeconds: 9000 }),
        U('b1', { tctvLifetimeSeconds: 9000, banned: true }),
        U('b2', { tctvLifetimeSeconds: 9000, ban_reason: 'spam' }),
        U('b3', { tctvLifetimeSeconds: 9000, flagged: true }),
        U('ok', { tctvLifetimeSeconds: 600 }),
        U('zero', { tctvLifetimeSeconds: 30 }),
    ], { gp: { username: 'Ghosty', ghostMode: true }, ok: { username: 'Ok' } }, 1);
    assert.deepStrictEqual(doc.rows.map(r => r.uid), ['ok']);
    assert.strictEqual(doc.totalUsers, 1);
    assert.strictEqual(doc.totalMinutes, 10);
});

test('minutes builder falls back to Anon and never exposes email or private fields', () => {
    const doc = minutes.buildDoc([
        U('a', { tctvLifetimeSeconds: 600, email: 'secret@example.com', username: 'PrivateName' }),
        U('b', { tctvLifetimeSeconds: 500 }),
        U('c', { tctvLifetimeSeconds: 400 }),
    ], { a: { username: 'mail@example.com' }, c: { username: 'anonymous' } }, 1);
    assert.deepStrictEqual(doc.rows.map(r => r.name), ['Anon', 'Anon', 'Anon']);
    const json = JSON.stringify(doc);
    assert.ok(!json.includes('@example.com'));
    assert.ok(!json.includes('PrivateName'));
    doc.rows.forEach(r => assert.deepStrictEqual(Object.keys(r).sort(), ['avatar', 'minutes', 'name', 'rank', 'seconds', 'uid']));
});

test('minutes builder drops unsafe avatar values', () => {
    const doc = minutes.buildDoc([U('a', { tctvLifetimeSeconds: 600 }), U('b', { tctvLifetimeSeconds: 500 })],
        { a: { username: 'A1', profilePic: 'javascript:alert(1)' }, b: { username: 'B1', profilePic: 'https://example.com/p.png' } }, 1);
    assert.strictEqual(doc.rows[0].avatar, '');
    assert.strictEqual(doc.rows[1].avatar, 'https://example.com/p.png');
});

test('minutes builder caps at top 50 but totals count everyone eligible', () => {
    const users = [], pubs = {};
    for (let i = 0; i < 60; i++) { users.push(U('u' + i, { tctvLifetimeSeconds: (i + 1) * 60 })); pubs['u' + i] = { username: 'N' + i }; }
    const doc = minutes.buildDoc(users, pubs, 1);
    assert.strictEqual(doc.rows.length, 50);
    assert.strictEqual(doc.rows[0].minutes, 60);
    assert.strictEqual(doc.rows[49].minutes, 11);
    assert.strictEqual(doc.totalUsers, 60);
});

test('scheduled refreshTctvMinutesLeaderboard is hourly and writes stats/tctv_minutes_leaderboard', () => {
    const src = read('functions/index.js');
    const i = src.indexOf('exports.refreshTctvMinutesLeaderboard = onSchedule({');
    assert.ok(i > 0);
    assert.ok(src.slice(i, i + 200).includes("schedule: 'every 60 minutes'"));
    assert.ok(src.slice(i, i + 600).includes("require('./src/tctvMinutesLeaderboard').refresh"));
    const mod = read('functions/src/tctvMinutesLeaderboard.js');
    assert.ok(mod.includes("db.collection('stats').doc(DOC_ID).set(doc)"));
    assert.strictEqual(minutes.DOC_ID, 'tctv_minutes_leaderboard');
});

test('refresh reads users, profiles and writes the doc (fake db)', async () => {
    const users = [U('a', { tctvLifetimeSeconds: 600 }), U('b', { tctvLifetimeSeconds: 1200, ghostMode: true })];
    let written = null;
    const db = {
        collection(name) {
            if (name === 'users') return { where: () => ({ get: async () => ({ forEach: cb => users.forEach(u => cb({ id: u.id, data: () => u.data })) }) }) };
            if (name === 'public_profiles') return { doc: id => ({ id }) };
            if (name === 'stats') return { doc: id => ({ set: async d => { written = { id, d }; } }) };
            throw new Error('unexpected ' + name);
        },
        getAll: async (...refs) => refs.map(r => ({ id: r.id, exists: true, data: () => ({ username: 'Ann' }) })),
    };
    const doc = await minutes.refresh(db, 7);
    assert.strictEqual(written.id, 'tctv_minutes_leaderboard');
    assert.deepStrictEqual(doc.rows.map(r => r.name), ['Ann']);
});

test('ranking.js adds TCTV Minutes Viewed right after Quests', () => {
    const src = read('ranking.js');
    const q = src.indexOf('<div id="questBoard" class="quest-board">');
    const t = src.indexOf('<div id="tctvMinutesBoard"');
    const p = src.indexOf('<div id="predictorBoard"');
    assert.ok(q > 0 && t > q && p > t, 'order quest -> tctv -> predictors');
    assert.ok(src.includes('TCTV Minutes Viewed'));
    assert.ok(src.includes('_loadTctvMinutesLeaderboard();'));
    assert.ok(src.includes("collection('stats').doc(TCTV_MINUTES_LB_DOC)"));
});

test('tctv-chrome.js wires channel views, guide rows, tooltip, header count and Top Watchers', () => {
    const src = read('tctv-chrome.js');
    ["doc('channel_views')", "doc('tctv_minutes_leaderboard')", "'tctv-viewers-'", 'tctv-guide-overlay', 'tctv-peak-tip', 'channels · click any channel to tune in', 'tctv-top-watchers', 'Top Watchers'].forEach(s => {
        assert.ok(src.includes(s), 'missing ' + s);
    });
    new vm.Script(src);
});

test('index.html and 404.html stay byte-identical', () => {
    assert.ok(fs.readFileSync(path.join(root, 'index.html')).equals(fs.readFileSync(path.join(root, '404.html'))));
});

test('changed files are not in the bundle', () => {
    const b = read('build.sh');
    const line = /SOURCES="([^"]*)"/.exec(b)[1].split(/\s+/);
    ['ranking.js', 'timechain-tv.js', 'tctv-chrome.js'].forEach(f => assert.ok(!line.includes(f), f + ' bundled'));
});

async function browserTests() {
    let puppeteer;
    try { puppeteer = require('/home/box/perf-tools/node_modules/puppeteer-core'); } catch (e) { puppeteer = null; }
    if (!puppeteer) { console.log('SKIP browser tests: puppeteer-core not found'); failed++; return; }
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
    try {
        const chromeSrc = read('tctv-chrome.js');
        const rankingSrc = read('ranking.js');
        const stations = lib.TCTV_STATIONS;

        async function openTv(opts) {
            const page = await browser.newPage();
            page.on('pageerror', e => console.log('   [pageerror] ' + e.message));
            await page.setViewport(opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 });
            const reads = [];
            await page.exposeFunction('__rec', s => reads.push(s));
            const html = '<!doctype html><html><body>'
              + '<div id="tctv-page"><span id="tctv-main-viewers"></span>'
              + '<div>' + stations.map(s => '<span id="tctv-viewers-' + s + '">' + (s === 'news' ? '' : '2 watching') + '</span>').join('') + '</div>'
              + '<div id="tctv-video-container"></div><div id="tctv-chrome"></div></div>'
              + '<div id="leaderboard"></div></body></html>';
            await page.setContent(html);
            await page.evaluate((docs, stations) => {
                window.firebase = { firestore: function () { return { collection: function (c) { return { doc: function (d) { return { get: function () { __rec(c + '/' + d); var v = docs[c + '/' + d]; return Promise.resolve({ exists: v != null, data: function () { return v; } }); } }; } }; } }; } };
                window.tctvStationCatalog = function () { return stations.map(function (s, n) { return { n: n, id: s, name: s }; }); };
                window.tctvCurrentStation = function () { return 'mining'; };
                window.tctvOpenGuide = function () {
                    var t = document.createElement('div'); t.id = 'tctv-guide-overlay';
                    var h = '<div><div>CHANNEL GUIDE</div><div style="font-size:0.7rem;">21 channels · click any channel to tune in</div></div>';
                    stations.forEach(function (s, n) { h += '<div onclick="tctvCloseGuide();window.switchStation(' + String.fromCharCode(39) + s + String.fromCharCode(39) + ')"><div style="display:flex;"><div></div><div style="flex:1;"><div style="font-size:0.95rem;"><span>CH ' + (n + 1) + '</span> · ' + s + '</div></div></div></div>'; });
                    t.innerHTML = h; document.body.appendChild(t);
                };
            }, opts.docs, stations);
            await page.addScriptTag({ content: read('badge-tiers.data.js') });
            await page.addScriptTag({ content: rankingSrc.split('// One shared tier label')[1] ? rankingSrc.slice(rankingSrc.indexOf('// One shared tier label'), rankingSrc.indexOf('function _renderTctvMinutesBoard()')) : '' });
            await page.addScriptTag({ content: chromeSrc });

            await new Promise(r => setTimeout(r, 900));
            return { page, reads };
        }

        const counts = {};
        stations.forEach((s, i) => { counts[s] = i === 0 ? 188 : 10 + i; });
        const docs = {
            'tctv_stats/channel_views': { counts, total: 1411 },
            'stats/tctv_minutes_leaderboard': { rows: [
                { uid: 'u1', name: 'Satoshi', avatar: '', minutes: 1151, seconds: 69060 },
                { uid: 'u2', name: '<b>x</b>', avatar: 'javascript:alert(1)', minutes: 625, seconds: 37500 },
                { uid: 'u3', name: '', avatar: '', minutes: 559, seconds: 33540 },
                { uid: 'u4', name: 'Dee', avatar: '', minutes: 521, seconds: 31260 },
                { uid: 'u5', name: 'Eve', avatar: '', minutes: 428, seconds: 25680 },
                { uid: 'u6', name: 'Six', avatar: '', minutes: 400, seconds: 24000 },
            ] },
        };

        for (const mobile of [false, true]) {
            const label = mobile ? 'mobile' : 'desktop';
            const { page, reads } = await openTv({ docs, mobile });
            await test('UI ' + label + ': guide column shows "N watching · M views"', async () => {
                const t0 = await page.$eval('#tctv-viewers-' + stations[0], e => e.textContent);
                assert.strictEqual(t0, '2 watching · 188 views');
                const tn = await page.$eval('#tctv-viewers-news', e => e.textContent);
                assert.ok(/^\d+ views$/.test(tn), tn);
            });
            await test('UI ' + label + ': each stats doc is read once', async () => {
                assert.strictEqual(reads.filter(r => r === 'tctv_stats/channel_views').length, 1, JSON.stringify(reads));
                assert.strictEqual(reads.filter(r => r === 'stats/tctv_minutes_leaderboard').length, 1, JSON.stringify(reads));
            });
            await test('UI ' + label + ': Channel Guide header says 22 channels and rows show views', async () => {
                await page.evaluate(() => window.tctvOpenGuide());
                await new Promise(r => setTimeout(r, 600));
                const head = await page.evaluate(() => document.getElementById('tctv-guide-overlay').textContent);
                assert.ok(head.includes('22 channels · click any channel to tune in'), head.slice(0, 200));
                assert.ok(!head.includes('21 channels'));
                const tags = await page.$$eval('#tctv-guide-overlay .tctv-guide-views', els => els.map(e => e.textContent));
                assert.strictEqual(tags.length, 22);
                assert.strictEqual(tags[0], '188 views');
            });
            await test('UI ' + label + ': Total/Peak tooltip adds this channel\'s views', async () => {
                await page.evaluate(() => { const t = document.createElement('div'); t.id = 'tctv-peak-tip'; t.innerHTML = '<div>Total:</div>'; document.body.appendChild(t); });
                await new Promise(r => setTimeout(r, 600));
                const txt = await page.$eval('#tctv-tip-channel-views', e => e.textContent);
                const idx = stations.indexOf('mining');
                assert.strictEqual(txt, 'This channel:' + (10 + idx) + ' views');
            });
            await test('UI ' + label + ': Top Watchers shows top 5, escaped, with leaderboard link', async () => {
                const box = await page.$eval('#tctv-top-watchers', e => ({ text: e.textContent, chips: e.querySelectorAll('.tctv-top-watcher').length, bold: e.querySelectorAll('b').length, imgs: e.querySelectorAll('img').length, btn: !!e.querySelector('button') }));
                assert.ok(box.text.includes('Top Watchers'));
                assert.strictEqual(box.chips, 5);
                assert.ok(box.text.includes('Timechain TV Watcher · Silver'), box.text);
                assert.ok(!box.text.includes('1,151 min'), box.text);
                assert.ok(!box.text.includes('Six'));
                assert.strictEqual(box.bold, 0);
                assert.strictEqual(box.imgs, 0);
                assert.ok(box.text.includes('Anon'));
                assert.ok(box.btn);
                const placed = await page.evaluate(() => { const b = document.getElementById('tctv-top-watchers'); return !!(b && b.previousElementSibling && (b.previousElementSibling.id === 'tctv-chrome' || b.previousElementSibling.id === 'tctv-video-container')); });
                assert.strictEqual(placed, true);
            });
            await page.close();
        }

        await test('UI: missing docs fall back quietly (no views text, empty Top Watchers)', async () => {
            const { page } = await openTv({ docs: {}, mobile: false });
            const t0 = await page.$eval('#tctv-viewers-' + stations[0], e => e.textContent);
            assert.strictEqual(t0, '2 watching');
            await page.evaluate(() => window.tctvOpenGuide());
            await new Promise(r => setTimeout(r, 600));
            const head = await page.evaluate(() => document.getElementById('tctv-guide-overlay').textContent);
            assert.ok(head.includes('22 channels'));
            assert.strictEqual(await page.$$eval('#tctv-guide-overlay .tctv-guide-views', e => e.length), 0);
            const empty = await page.$eval('#tctv-top-watchers .tctv-top-watchers-empty', e => e.textContent).catch(() => null);
            assert.ok(empty && /No watch time/.test(empty), String(empty));
            await page.close();
        });

        async function renderBoard(doc) {
            const page = await browser.newPage();
            await page.setRequestInterception(true);
            page.on('request', r => r.respond({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
            page.on('pageerror', e => console.log('   [pageerror] ' + e.message));
            await page.goto('http://lb.test/'); await page.setContent('<!doctype html><html><body><div id="tctvMinutesBoard" class="quest-board"></div></body></html>');
            await page.evaluate((doc) => {
                window.firebase = { firestore: function () { return window.__fakeDb; } };
                window.__fakeDb = { collection: function () { return { doc: function () { return { get: function () { return Promise.resolve({ exists: doc != null, data: function () { return doc; } }); } }; } }; } };
            }, doc);
            await page.addScriptTag({ content: read('badge-tiers.data.js') });
            await page.addScriptTag({ content: rankingSrc });
            await page.evaluate(() => { db = window.__fakeDb; return window._loadTctvMinutesLeaderboard(); });
            await new Promise(r => setTimeout(r, 300));
            const out = await page.$eval('#tctvMinutesBoard', e => ({ text: e.textContent, rows: e.querySelectorAll('.lb-row').length, html: e.innerHTML }));
            await page.close();
            return out;
        }

        await test('Leaderboard: TCTV Minutes Viewed renders rows in minute order', async () => {
            const out = await renderBoard({ rows: [
                { uid: 'a', name: 'Low', minutes: 10, seconds: 600 },
                { uid: 'b', name: 'High', minutes: 99, seconds: 5940 },
                { uid: 'c', name: 'me@example.com', minutes: 50, seconds: 3000 },
            ] });
            assert.ok(out.text.includes('TCTV Minutes Viewed'), out.text);
            assert.strictEqual(out.rows, 3, out.html.slice(0, 500));
            assert.ok(out.text.indexOf('High') < out.text.indexOf('Low'));
            assert.ok(out.text.includes('Timechain TV Watcher · Bronze'), out.text);
            assert.ok(!out.text.includes('99 min'), out.text);
            assert.ok(!out.html.includes('me@example.com'));
        });

        await test('Leaderboard: empty state when snapshot has not run', async () => {
            const out = await renderBoard(null);
            assert.ok(out.text.includes('No watch time ranked yet.'), out.text);
        });
    } finally {
        await browser.close();
    }
}

(async () => {
    started = true;
    for (const p of pending) await p();
    try { await browserTests(); } catch (e) { console.log('FAIL browser tests: ' + e.message); failed++; }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
