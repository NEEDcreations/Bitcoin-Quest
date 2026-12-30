#!/usr/bin/env node
// Dec 29, 2026 (Phil): on a peer's profile the Peers button reads "Peers/Keys"
// and opens the existing send-keys sheet (gifting.js showKeyPickerForPeer).
// Non-peers keep "Add Peer". Plain node, no network, no emulator.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'messaging.js'), 'utf8');
let passed = 0, failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(
        () => { passed++; console.log('  ok  ' + name); },
        (e) => { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }));
}
function extractFunction(signature) {
    const start = src.indexOf(signature);
    assert.ok(start >= 0, 'missing ' + signature);
    let i = src.indexOf('{', start);
    let depth = 0;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error('unterminated ' + signature);
}
function attrHelper() {
    const i = src.indexOf('function _msgAttr(');
    return src.slice(i, src.indexOf('\n}\n', i) + 3);
}
function renderPeerBtn(isPeer, uid, uName) {
    const lines = src.split('\n');
    const at = lines.findIndex(l => l.trim() === 'var _peerBtn = _isPeer');
    assert.ok(at >= 0, 'peer button block missing');
    const expr = lines.slice(at, at + 3).join('\n').trim().replace(/^var _peerBtn = /, '').replace(/;\s*$/, '');
    const ctx = { _isPeer: isPeer, uid: uid, uName: uName, _peerBtnId: 'peerActionBtn_' + uid };
    vm.createContext(ctx);
    vm.runInContext(attrHelper(), ctx);
    return String(vm.runInContext('(' + expr + ')', ctx));
}

test('peer profile button reads Peers/Keys and opens the send-keys sheet', function () {
    const html = renderPeerBtn(true, 'peer-1', 'j4y3');
    assert.ok(html.includes('Peers/Keys'), html);
    assert.ok(!/cursor:default/.test(html), 'peer button should be clickable');
    assert.ok(html.includes('onclick="window._openPeerKeysFromProfile(this.dataset.bqU1,this.dataset.bqName)"'), html);
    assert.ok(html.includes('data-bq-name="j4y3"'), html);
    assert.ok(!/\u2014/.test(html), 'no em dash in UI text');
});

test('non-peer profile button is unchanged (Add Peer sends a request)', function () {
    const html = renderPeerBtn(false, 'peer-2', 'Other');
    assert.ok(html.includes('Add Peer'), html);
    assert.ok(!html.includes('Peers/Keys'), html);
    assert.ok(html.includes('onclick="window._sendPeerRequest(this,this.dataset.bqU1)"'), html);
    assert.ok(!html.includes('_openPeerKeysFromProfile'), html);
});

test('a hostile uid or name stays inside escaped data attributes', function () {
    const html = renderPeerBtn(true, '"><b data-marker=1>', "x' onmouseover='marker(1)");
    assert.ok(!/<b\b/.test(html), html);
    assert.ok(!/onmouseover='marker/.test(html), html);
});

function harness(opts) {
    opts = opts || {};
    const calls = [];
    const toasts = [];
    const picker = opts.pickerZ === undefined ? null : { style: { zIndex: String(opts.pickerZ) } };
    const profile = opts.profileZ === undefined ? null : { style: { zIndex: String(opts.profileZ) } };
    const els = {};
    const sandbox = {
        console: console,
        setInterval: setInterval,
        clearInterval: clearInterval,
        Promise: Promise,
        showToast: (m) => toasts.push(m),
        document: {
            getElementById: (id) => id === 'keyPickerOverlay' ? els.picker || null : (id === 'userProfileModal' ? profile : null),
        },
        window: {},
    };
    sandbox.window._peerNames = opts.peerNames || {};
    if (opts.loaded !== false) {
        sandbox.window.showKeyPickerForPeer = function (uid, name) {
            calls.push({ uid: uid, name: name });
            if (picker) els.picker = picker;
            return Promise.resolve();
        };
    }
    vm.createContext(sandbox);
    vm.runInContext(extractFunction('window._paintPeerKeysBtn = function'), sandbox);
    vm.runInContext(extractFunction('window._openPeerKeysFromProfile = function'), sandbox);
    return { sandbox: sandbox, calls: calls, toasts: toasts, picker: picker, els: els };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('tap calls the existing showKeyPickerForPeer with the peer uid and name', async function () {
    const h = harness({});
    h.sandbox.window._openPeerKeysFromProfile('peer-1', 'j4y3');
    await tick();
    assert.deepStrictEqual(h.calls, [{ uid: 'peer-1', name: 'j4y3' }]);
});

test('sheet is lifted above a profile raised over chat or the leaderboard', async function () {
    const h = harness({ pickerZ: 480002, profileZ: 530000 });
    h.sandbox.window._openPeerKeysFromProfile('peer-1', 'j4y3');
    await tick();
    assert.strictEqual(h.picker.style.zIndex, '530002');
});

test('sheet already above the profile keeps its own layer', async function () {
    const h = harness({ pickerZ: 480002, profileZ: 400000 });
    h.sandbox.window._openPeerKeysFromProfile('peer-1', 'j4y3');
    await tick();
    assert.strictEqual(h.picker.style.zIndex, '480002');
});

test('mutual accept repaints the profile button as a clickable Peers/Keys', function () {
    const h = harness({ peerNames: { 'peer-9': 'Nine' } });
    const btn = { textContent: '🧡 Sent!', disabled: true, style: {}, _busy: '1',
        removeAttribute(n) { if (n === 'data-peer-busy') this._busy = null; } };
    h.sandbox.window._paintPeerKeysBtn(btn, 'peer-9');
    assert.strictEqual(btn.textContent, '🧡 Peers/Keys');
    assert.strictEqual(btn.disabled, false);
    assert.strictEqual(btn._busy, null);
    btn.onclick();
    assert.deepStrictEqual(h.calls, [{ uid: 'peer-9', name: 'Nine' }]);
    assert.ok(src.includes('window._paintPeerKeysBtn(btnEl, targetUid);'), 'mutual accept path uses the repaint');
});

test('waits for lazy gifting.js, then opens the sheet', async function () {
    const h = harness({ loaded: false });
    h.sandbox.window._openPeerKeysFromProfile('peer-1', 'j4y3');
    assert.strictEqual(h.calls.length, 0);
    assert.ok(h.toasts.some(t => /Loading keys/.test(t)));
    h.sandbox.window.showKeyPickerForPeer = (uid, name) => { h.calls.push({ uid: uid, name: name }); return Promise.resolve(); };
    await new Promise(r => setTimeout(r, 700));
    assert.deepStrictEqual(h.calls, [{ uid: 'peer-1', name: 'j4y3' }]);
});

Promise.all(queue).then(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
