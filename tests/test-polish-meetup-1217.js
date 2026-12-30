// P3 polish (Dec 17): cipher peer auto-match, Total-row luck on the Satoshi's Favor
// Difficulty History table, random "Checking the key..." hex, and the Meetup-in-a-Box
// 1-hour first-time-host agenda with a "Running late?" skip note.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const gifting = read('gifting.js');
const quests = read('quests.js');
const meetup = read('meetup-box.js');
const fnGifting = read('functions/src/gifting.js');
const fnIndex = read('functions/index.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
}
function slice(src, start, end) {
    const a = src.indexOf(start);
    const b = src.indexOf(end, a + 1);
    assert.ok(a !== -1, 'missing marker: ' + start);
    assert.ok(b > a, 'missing end marker: ' + end);
    return src.slice(a, b);
}

// ── Minimal DOM for the peer-match painter (textContent only, no HTML parsing) ──
function fakeDocument() {
    function el(tag) {
        const node = {
            tagName: String(tag).toUpperCase(),
            childNodes: [],
            attrs: {},
            style: {},
            className: '',
            _text: '',
            isConnected: true,
            classList: { add(c) { node.className = (node.className ? node.className + ' ' : '') + c; } },
            appendChild(c) { node.childNodes.push(c); c.parentNode = node; return c; },
            removeChild(c) { node.childNodes = node.childNodes.filter(x => x !== c); return c; },
            setAttribute(k, v) { node.attrs[k] = String(v); },
            getAttribute(k) { return node.attrs[k]; },
            get firstChild() { return node.childNodes[0] || null; },
            get textContent() { return node._text + node.childNodes.map(c => c.textContent).join(''); },
            set textContent(v) { node._text = String(v); node.childNodes = []; },
            set innerHTML(v) { throw new Error('innerHTML used: ' + v); },
        };
        return node;
    }
    return {
        createElement: el,
        createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
    };
}
function walk(node, out) {
    out = out || [];
    out.push(node);
    (node.childNodes || []).forEach(c => walk(c, out));
    return out;
}

function peerCtx(extra) {
    const ctx = Object.assign({
        console, Promise, setTimeout, clearTimeout, Date, Math, JSON, Set,
        window: {},
        document: fakeDocument(),
        _spentKeys: {},
        _spentCiphers: {},
        _isSignedIn: () => true,
        _getUid: () => 'me',
        _callCF: () => Promise.resolve({ data: { matches: [] } }),
        _btn: function(label) { const b = ctx.document.createElement('button'); b.textContent = label; b.style = {}; return b; },
        _card: function(el) { const d = ctx.document.createElement('div'); d.className = 'kc-card'; el.appendChild(d); return d; },
        _emptyEl: function(el) { el.childNodes = []; el._text = ''; },
        _holdingsCache: null,
        _filteredHoldings: function(d) { d = d || {}; return { ownKeys: d.ownKeys || [], peerKeys: d.peerKeys || [], ciphers: d.ciphers || [] }; },
    }, extra || {});
    vm.createContext(ctx);
    vm.runInContext(slice(gifting, '// ─── Peer matches ─', 'async function _loadHoldings() {'), ctx);
    vm.runInContext(slice(gifting, 'function _labelsForKeyIds(ids) {', 'window.showPeerPickerForKeys = async function'), ctx);
    return ctx;
}

// ═══ Item 3: random hex on every unlock ═══
function hexSrc() { return slice(gifting, 'var KEY_CHECK_HEX_LEN', 'function _playGiftOpen('); }
function hexCtx(cryptoImpl) {
    const ctx = { Math, Uint8Array, window: {}, setTimeout, setInterval, clearInterval };
    if (cryptoImpl !== undefined) ctx.crypto = cryptoImpl;
    vm.createContext(ctx);
    vm.runInContext(hexSrc(), ctx);
    return ctx;
}

test('hex: the fixed 3045022100F77B0DE3… string and fixed prefix are gone', () => {
    assert.strictEqual(gifting.indexOf('3045022100F77B0DE307ADB13937B1A965DBE9F156'), -1);
    assert.strictEqual(gifting.indexOf("'3045022100'"), -1);
});
test('hex: crypto.getRandomValues builds a 42-char uppercase hex string', () => {
    let calls = 0;
    const ctx = hexCtx({ getRandomValues(a) { calls++; for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 255; return a; } });
    const h = ctx._randomHex(ctx.KEY_CHECK_HEX_LEN);
    assert.strictEqual(ctx.KEY_CHECK_HEX_LEN, 42);
    assert.ok(/^[0-9A-F]{42}$/.test(h), h);
    assert.ok(calls >= 1, 'getRandomValues used');
});
test('hex: two unlocks get different strings (real crypto)', () => {
    const ctx = hexCtx(require('crypto').webcrypto);
    const seen = new Set();
    for (let i = 0; i < 20; i++) seen.add(ctx._randomHex(42));
    assert.strictEqual(seen.size, 20);
});
test('hex: falls back to Math.random when crypto is missing or throws', () => {
    const none = hexCtx(undefined);
    assert.ok(/^[0-9A-F]{42}$/.test(none._randomHex(42)));
    const broken = hexCtx({ getRandomValues() { throw new Error('nope'); } });
    assert.ok(/^[0-9A-F]{42}$/.test(broken._randomHex(42)));
    assert.strictEqual(none._randomHex(0), '');
});
test('hex: _playHex paints a random hash at once, then every frame', () => {
    const play = slice(gifting, 'function _playHex(el, ms) {', 'function _playGiftOpen(');
    assert.ok(/el\.textContent = _randomHex\(KEY_CHECK_HEX_LEN\);\s*var timer = setInterval/.test(play));
    assert.ok(play.indexOf('Math.random') === -1);
});

// ═══ Item 1: peer auto-match ═══
let pm = null;
try { pm = require('../functions/src/cipherPeerMatch'); } catch (e) { pm = new Proxy({}, { get() { throw new Error('functions/src/cipherPeerMatch.js missing'); } }); }
test('server match: only accepted peers, only labels that line up with your holdings', () => {
    const out = pm.buildPeerMatches({
        peers: ['peerA', 'peerB'],
        myKeyLabels: ['F6', '3a'],
        myCipherLabels: ['B2'],
        peerCiphers: [
            { ownerId: 'peerA', label: 'F6' }, { ownerId: 'peerA', label: 'D9' },
            { ownerId: 'stranger', label: 'F6' },
            { ownerId: 'peerB', label: ' 3A ' },
        ],
        peerKeys: [{ ownerId: 'peerB', label: 'b2' }, { ownerId: 'peerB', label: '7F' }],
        names: { peerA: 'alice', peerB: 'bob' },
        allowedLabels: ['3A', '7F', 'B2', 'D9', '1C', '8E', 'A4', 'F6'],
    });
    assert.deepStrictEqual(out, [
        { uid: 'peerB', name: 'bob', needsYourKeys: ['3A'], hasKeysForYou: ['B2'] },
        { uid: 'peerA', name: 'alice', needsYourKeys: ['F6'], hasKeysForYou: [] },
    ]);
});
test('server match: labels are case/space-normalized and invalid labels dropped', () => {
    assert.strictEqual(pm.normLabel(' f 6 '), 'F6');
    assert.deepStrictEqual(Array.from(pm.labelSet(['f6', 'zz', 'B2 '], ['F6', 'B2'])).sort(), ['B2', 'F6']);
});
test('server match: peer list drops self, junk, dupes and caps at 60', () => {
    const many = Array.from({ length: 80 }, (_, i) => 'peer' + i);
    const list = pm.peerList(['me', 'abc', 42, 'peer1', 'peer1'].concat(many), 'me');
    assert.strictEqual(list.indexOf('me'), -1);
    assert.strictEqual(list.indexOf('abc'), -1);
    assert.strictEqual(list.filter(x => x === 'peer1').length, 1);
    assert.strictEqual(list.length, 60);
    assert.deepStrictEqual(pm.chunk(list, 30).map(c => c.length), [30, 30]);
});
test('server match: no holdings means no matches; results capped at 20', () => {
    assert.deepStrictEqual(pm.buildPeerMatches({ peers: ['p1'], peerCiphers: [{ ownerId: 'p1', label: 'F6' }] }), []);
    const peers = Array.from({ length: 30 }, (_, i) => 'peer' + i);
    const rows = peers.map(p => ({ ownerId: p, label: 'F6' }));
    assert.strictEqual(pm.buildPeerMatches({ peers, myKeyLabels: ['F6'], peerCiphers: rows }).length, 20);
});
test('server callable: signed-in real account, peers only, Admin SDK read-only, exported', () => {
    const fn = slice(fnGifting, 'const findCipherPeerMatches = ', 'const decryptCipher = ');
    assert.ok(fn.indexOf('requireUser(context)') !== -1);
    assert.ok(fn.indexOf('cipherPeerMatch.peerList(') !== -1);
    assert.ok(fn.indexOf("where('ownerId', 'in', group)") !== -1);
    assert.ok(fn.indexOf(".select('ownerId', 'label')") !== -1);
    assert.ok(fn.indexOf('allowedLabels: CIPHER_LABELS') !== -1);
    assert.ok(fn.indexOf('safeName(') !== -1);
    assert.ok(!/\.(set|update|add|delete)\(/.test(fn.replace(/_peerMatchRecent\.(set|delete)\(/g, 'MEM(')), 'callable must not write to Firestore');
    assert.ok(fnGifting.indexOf('findCipherPeerMatches: findCipherPeerMatches,') !== -1);
    assert.ok(fnIndex.indexOf('exports.findCipherPeerMatches = findCipherPeerMatches;') !== -1);
});
test('client: firestore rules still keep peers\' keys/ciphers owner-only', () => {
    const rules = read('firestore.rules');
    const c = slice(rules, 'match /locked_ciphers/{cipherId} {', 'allow write: if false;');
    assert.ok(c.indexOf('resource.data.ownerId == request.auth.uid') !== -1);
});
test('client: server reply is cleaned (labels normalized, junk dropped)', () => {
    const ctx = peerCtx();
    const out = ctx._cleanPeerMatches({ data: { matches: [
        { uid: 'p1', name: 'alice', needsYourKeys: ['f6', 'F6', ''], hasKeysForYou: [] },
        { uid: '', name: 'x', needsYourKeys: ['A4'] },
        { uid: 'p2', name: 'bob', needsYourKeys: [], hasKeysForYou: [] },
        null,
    ] } });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), [{ uid: 'p1', name: 'alice', needsYourKeys: ['F6'], hasKeysForYou: [] }]);
});
test('client: matches are filtered to what you can act on now (spent keys drop out)', () => {
    const ctx = peerCtx();
    ctx._spentKeys.k2 = true;
    const list = [{ uid: 'p1', name: 'alice', needsYourKeys: ['F6', 'D9'], hasKeysForYou: ['B2', '1C'] }];
    const out = ctx._actionablePeerMatches(list, {
        ownKeys: [{ id: 'k1', label: 'f6' }, { id: 'k2', label: 'D9' }],
        ciphers: [{ id: 'c1', label: 'B2' }],
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), [{ uid: 'p1', name: 'alice', needsYourKeys: ['F6'], hasKeysForYou: ['B2'] }]);
});
test('client: peer names render as text with notranslate + translate="no" (XSS-safe)', () => {
    const opened = [];
    const ctx = peerCtx();
    ctx.window.showKeyPickerForPeer = function(uid, name, label) { opened.push([uid, name, label]); };
    ctx.window.openDM = function() {};
    const host = ctx.document.createElement('div');
    const evil = '<img src=x onerror=alert(1)>';
    ctx._paintPeerMatches(host, [{ uid: 'p1', name: evil, needsYourKeys: ['F6'], hasKeysForYou: ['B2'] }], {
        ownKeys: [{ id: 'k1', label: 'F6' }], ciphers: [{ id: 'c1', label: 'B2' }],
    });
    const nodes = walk(host);
    const names = nodes.filter(n => n.className === 'notranslate');
    assert.strictEqual(names.length, 2);
    names.forEach(n => { assert.strictEqual(n.attrs.translate, 'no'); assert.strictEqual(n.textContent, evil); });
    assert.ok(!nodes.some(n => n.tagName === 'IMG'));
    const send = nodes.find(n => n.className && n.className.indexOf('kc-peer-send') !== -1);
    assert.ok(send && typeof send.onclick === 'function');
    send.onclick();
    assert.deepStrictEqual(opened, [['p1', evil, 'F6']]);
    assert.ok(nodes.some(n => n.className === 'kc-peer-ask'));
    assert.notStrictEqual(host.style.display, 'none');
});
test('client: nothing actionable keeps the section hidden', () => {
    const ctx = peerCtx();
    const host = ctx.document.createElement('div');
    ctx._paintPeerMatches(host, [{ uid: 'p1', name: 'a', needsYourKeys: ['F6'], hasKeysForYou: [] }], { ownKeys: [], ciphers: [] });
    assert.strictEqual(host.style.display, 'none');
});
test('client: send-keys picker puts peers who need these keys first and adds matched peers', () => {
    const ctx = peerCtx();
    const ranked = ctx._rankPeersForKeys(
        [{ uid: 'p1', name: 'a' }, { uid: 'p2', name: 'b' }, { uid: 'p3', name: 'c' }],
        [{ uid: 'p3', name: 'c', needsYourKeys: ['F6'], hasKeysForYou: [] },
         { uid: 'p9', name: 'z', needsYourKeys: ['F6'], hasKeysForYou: [] },
         { uid: 'p2', name: 'b', needsYourKeys: ['D9'], hasKeysForYou: [] }],
        ['F6']);
    assert.deepStrictEqual(ranked.map(p => p.uid), ['p3', 'p9', 'p1', 'p2']);
    assert.deepStrictEqual(Array.from(ranked[0].needs), ['F6']);
    assert.strictEqual(ranked[3].needs.length, 0);
    assert.strictEqual(ctx._rankPeersForKeys([{ uid: 'p1', name: 'a' }], null, ['F6']).length, 1);
});
test('client: key labels for the picker come from the holdings cache, normalized', () => {
    const ctx = peerCtx();
    vm.runInContext("_holdingsCache = { ownKeys: [{ id: 'k1', label: 'f6' }, { id: 'k2', label: 'F6' }, { id: 'k3', label: 'B2' }] };", ctx);
    assert.deepStrictEqual(Array.from(ctx._labelsForKeyIds(['k1', 'k2'])), ['F6']);
});
test('client: match lookup times out to the last good list, never throws', () => {
    const src = slice(gifting, 'function _loadPeerMatches(force) {', '// Keep only labels');
    assert.ok(src.indexOf('PEER_MATCH_TIMEOUT_MS') !== -1);
    assert.ok(src.indexOf('resolve(null)') !== -1);
    assert.ok(src.indexOf("_callCF('findCipherPeerMatches'") !== -1);
});
test('client: Ciphers panel auto-mounts peer matches on open (inventory + settings + send keys)', () => {
    const panel = slice(gifting, 'function _paintKeysAndCiphers(el, data, satsOff, peerCount) {', "heading.textContent = 'Locked ciphers';");
    assert.ok(panel.indexOf('_mountPeerMatches(el, data);') !== -1);
    const mount = slice(gifting, 'function _mountPeerMatches(el, data) {', 'async function _isPeerFresh');
    assert.ok(mount.indexOf('isConnected === false') !== -1, 'stale panel guard');
    assert.ok(mount.indexOf('innerHTML') === -1);
    const refresh = slice(gifting, 'async function _refreshHoldingsViews() {', '}');
    assert.ok(refresh.indexOf('_invalidatePeerMatches();') !== -1);
});
test('Android Chrome: picker sheets use dvh + safe-area so Send/Close stay on screen', () => {
    const fit = slice(gifting, 'function _fitSheet(sheet) {', 'async function _loadHoldings');
    assert.ok(fit.indexOf("'80dvh'") !== -1);
    assert.ok(fit.indexOf('safe-area-inset-bottom') !== -1);
    const peerPicker = slice(gifting, 'window.showPeerPickerForKeys = async function', 'window.showKeyPickerForPeer = async function');
    const keyPicker = slice(gifting, 'window.showKeyPickerForPeer = async function', '// ─── Settings blurb');
    assert.ok(peerPicker.indexOf('_fitSheet(sheet);') !== -1);
    assert.ok(keyPicker.indexOf('_fitSheet(sheet);') !== -1);
});
test('Android Chrome: a stale/unloaded peer list re-reads users/{uid} before refusing', () => {
    const keyPicker = slice(gifting, 'window.showKeyPickerForPeer = async function', '// ─── Settings blurb');
    assert.ok(keyPicker.indexOf('if (!isPeer) isPeer = await _isPeerFresh(recipientUid);') !== -1);
    assert.ok(keyPicker.indexOf('preferLabel') !== -1);
    assert.ok(/send\.disabled = selected\.length === 0;\s*send\.style\.opacity/.test(keyPicker));
});

// ═══ Item 2: overall luck on the Total row ═══
function luckCtx() {
    const ctx = { window: {}, isFinite, Number, parseFloat };
    vm.createContext(ctx);
    vm.runInContext(slice(quests, '// Overall luck for the Total row', 'function _sfDhPaintTotalLuck(lv) {'), ctx);
    return ctx;
}
test('luck: Total row has a luck cell', () => {
    const row = slice(quests, '<tr id="sfDifficultyTotalsRow"', "'</tr>';");
    assert.ok(row.indexOf('<span id="sfTotalLuck">…</span>') !== -1);
});
test('luck: same formula as the rows (expected / actual * 100) over known periods', () => {
    const ctx = luckCtx();
    // Frozen rows: expected = luck% * hashes; live rows: blocks * (1e8 / target)
    const parts = [
        { hashes: 17388, expected: ctx._sfDhExpectedHashes({ target: 1000, luck: null }, 17388, 0) },
        { hashes: 10363, expected: ctx._sfDhExpectedHashes({ target: 30000, luck: 128.7 }, 10363, 4) },
        { hashes: 9000, expected: ctx._sfDhExpectedHashes({ target: 25000 }, 9000, 2) },
    ];
    const expected = 0 + 128.7 / 100 * 10363 + 2 * (1e8 / 25000);
    const lv = ctx._sfDhOverallLuck(parts);
    assert.ok(Math.abs(lv - expected / (17388 + 10363 + 9000) * 100) < 1e-9);
    assert.strictEqual(lv.toFixed(1), (expected / 36751 * 100).toFixed(1));
});
test('luck: divide-by-zero / no blocks give null (shown as —)', () => {
    const ctx = luckCtx();
    assert.strictEqual(ctx._sfDhOverallLuck([]), null);
    assert.strictEqual(ctx._sfDhOverallLuck([{ hashes: 0, expected: 5 }]), null);
    assert.strictEqual(ctx._sfDhOverallLuck([{ hashes: 100, expected: 0 }]), null);
    assert.strictEqual(ctx._sfDhOverallLuck(null), null);
    assert.strictEqual(ctx._sfDhExpectedHashes({ target: 0 }, 10, 3), 0);
});
test('luck: painter matches row formatting (toFixed(1)%, green >=100, red <100, — faint)', () => {
    const paint = slice(quests, 'function _sfDhPaintTotalLuck(lv) {', 'function _startDifficultyCurrentListener');
    assert.ok(paint.indexOf("lv.toFixed(1) + '%'") !== -1);
    assert.ok(paint.indexOf("lv >= 100 ? '#22c55e' : '#ef4444'") !== -1);
    assert.ok(paint.indexOf("el.textContent = '\\u2014'") !== -1);
    assert.ok(paint.indexOf("'var(--text-faint)'") !== -1);
    const listener = slice(quests, 'function _startDifficultyCurrentListener(seedStats) {', 'function _sfPeriodStartMs');
    assert.ok(listener.indexOf('_sfDhPaintTotalLuck(_sfDhOverallLuck(luckParts))') !== -1);
    assert.ok(/if \(haveCounts\) \{\s*luckParts\.push\(\{ hashes: eraHashes/.test(listener));
});

// ═══ Item 4: Meetup-in-a-Box first-time host agenda ═══
function meetupTemplates() {
    const ctx = { window: {}, console: { log() {} }, document: {} };
    vm.createContext(ctx);
    const src = meetup.replace("console.log('[MEETUP BOX]", "window.__T = TEMPLATES; console.log('[MEETUP BOX]");
    vm.runInContext(src, ctx);
    return ctx.window.__T;
}
test('meetup: first template is a 1-hour agenda for a first-time Alliance host, new-to-Bitcoin group', () => {
    const t = meetupTemplates()[0];
    assert.strictEqual(t.duration, '1 hour');
    assert.ok(/first-time Alliance host/.test(t.desc));
    assert.ok(/new to Bitcoin/.test(t.desc));
    const total = t.agenda.reduce((s, a) => s + a.mins, 0);
    assert.strictEqual(total, 60);
    let clock = 0;
    t.agenda.forEach(a => {
        const parts = a.time.split(':').map(Number);
        assert.strictEqual(parts[0] * 60 + parts[1], clock, 'time for ' + a.item);
        clock += a.mins;
    });
});
test('meetup: exactly ONE activity is marked skippable and it is not Q&A', () => {
    const t = meetupTemplates()[0];
    const skips = t.agenda.filter(a => a.skip);
    assert.strictEqual(skips.length, 1);
    assert.ok(!/Q&A/.test(skips[0].item));
    assert.ok(t.runningLate.indexOf('Running late?') === 0);
    assert.ok(t.runningLate.indexOf('Why People Use It') !== -1);
    assert.ok(/Q&A/.test(t.runningLate));
    const qa = t.agenda.find(a => /Q&A/.test(a.item));
    assert.ok(qa && qa.mins >= 10);
});
test('meetup: modal shows a visible "Running late?" note and SKIP IF LATE tag; download includes it', () => {
    const modal = slice(meetup, 'window.showMeetupTemplate = function', 'window.downloadMeetupTemplate = function');
    assert.ok(modal.indexOf('RUNNING LATE?') !== -1);
    assert.ok(modal.indexOf('SKIP IF LATE') !== -1);
    assert.ok(modal.indexOf('esc(t.runningLate') !== -1);
    const dl = slice(meetup, 'window.downloadMeetupTemplate = function', '// Hook into meetup builder render');
    assert.ok(dl.indexOf("(SKIP IF LATE)") !== -1);
    assert.ok(dl.indexOf('t.runningLate') !== -1);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
