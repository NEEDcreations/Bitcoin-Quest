// TCTV mini-player (Jan 3): config switch, access gating, same-player docking,
// and heartbeat reuse. Plain node, no emulator.
// Run: node tests/test-tctv-mini-player.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('ok ' + name); passed++; }
    catch (err) { console.log('FAIL ' + name + ': ' + err.message); failed++; }
}

// Load the client in a bare sandbox and return its pure API.
function loadClient() {
    const sandbox = {
        window: {}, document: undefined, console,
        setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    // document undefined makes the IIFE bail? It checks window only. Guard calls happen in boot.
    sandbox.document = { getElementById: () => null, addEventListener: () => {}, createElement: () => ({ style: {} }), body: null, querySelector: () => null, querySelectorAll: () => [] };
    vm.runInContext(read('tctv-mini-player.js'), sandbox);
    return sandbox.tctvMini || sandbox.window.tctvMini;
}

const api = loadClient();
function same(a, b) { assert.strictEqual(a.allow, b.allow); assert.strictEqual(a.line, b.line); }

// ---------- config switch (server)
function helperFromSource() {
    const src = read('functions/tctv-watch-callable.js');
    const start = src.indexOf('function miniPlayerPremiumOnlyFromSnap');
    assert.ok(start > 0, 'server helper exists');
    const end = src.indexOf('\n}', start) + 2;
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(src.slice(start, end) + '\nthis.f = miniPlayerPremiumOnlyFromSnap;', ctx);
    return ctx.f;
}

test('server: missing doc means premium_only true (default)', function () {
    const f = helperFromSource();
    assert.strictEqual(f({ exists: false }), true);
    assert.strictEqual(f(null), true);
});
test('server: premium_only true stays true; false opens it', function () {
    const f = helperFromSource();
    assert.strictEqual(f({ exists: true, data: () => ({ premium_only: true }) }), true);
    assert.strictEqual(f({ exists: true, data: () => ({ premium_only: false }) }), false);
});
test('server: unknown or non-boolean values fall back to true', function () {
    const f = helperFromSource();
    assert.strictEqual(f({ exists: true, data: () => ({}) }), true);
    assert.strictEqual(f({ exists: true, data: () => ({ premium_only: 'false' }) }), true);
    assert.strictEqual(f({ exists: true, data: () => ({ premium_only: 0 }) }), true);
});
test('server: switch is read from premium_config/tctv_mini_player and served by tctvCh22Access', function () {
    const src = read('functions/tctv-watch-callable.js');
    assert.ok(src.includes("const MINI_PLAYER_DOC = 'tctv_mini_player';"));
    assert.ok(src.includes("db.collection('premium_config').doc(MINI_PLAYER_DOC)"));
    assert.ok(src.includes('miniPlayerPremiumOnly: miniPremiumOnly'));
    assert.ok(/catch \(e\) \{\s*miniPremiumOnly = true;/.test(src), 'read error = true');
});
test('client: only an explicit false opens the mini-player; no answer = true', function () {
    assert.strictEqual(api.readConfigAnswer(undefined), true);
    assert.strictEqual(api.readConfigAnswer({}), true);
    assert.strictEqual(api.readConfigAnswer({ miniPlayerPremiumOnly: true }), true);
    assert.strictEqual(api.readConfigAnswer({ miniPlayerPremiumOnly: 'false' }), true);
    assert.strictEqual(api.readConfigAnswer({ miniPlayerPremiumOnly: false }), false);
    assert.strictEqual(api.premiumOnly(), true, 'default before the server answers');
});

// ---------- access gating
test('premium_only true: Premium gets it', function () {
    same(api.decideAccess({ premiumOnly: true, premium: true, kid: false }), { allow: true, line: false });
});
test('premium_only true: free and signed-out get no mini-player, and see the Premium line', function () {
    same(api.decideAccess({ premiumOnly: true, premium: false, kid: false, signedIn: true }), { allow: false, line: true });
    same(api.decideAccess({ premiumOnly: true, premium: false, kid: false, signedIn: false }), { allow: false, line: true });
});
test('kids and seats never get it, even Premium or with premium_only false', function () {
    same(api.decideAccess({ premiumOnly: true, premium: true, kid: true }), { allow: false, line: false });
    same(api.decideAccess({ premiumOnly: false, premium: false, kid: true }), { allow: false, line: false });
});
test('premium_only false: free and signed-out get it, kids still do not', function () {
    same(api.decideAccess({ premiumOnly: false, premium: false, kid: false }), { allow: true, line: false });
});
test('kid detection matches the Channel 22 flags', function () {
    assert.strictEqual(api.isKidOrSeat({ isMinor: true }), true);
    assert.strictEqual(api.isKidOrSeat({ ageBand: 'under13' }), true);
    assert.strictEqual(api.isKidOrSeat({ accountType: 'kids' }), true);
    assert.strictEqual(api.isKidOrSeat({ classroomSeat: true }), true);
    assert.strictEqual(api.isKidOrSeat({ premium: { active: true, planOwnerUid: 'x' } }), true);
    assert.strictEqual(api.isKidOrSeat({ premium: { active: true } }), false);
    assert.strictEqual(api.isKidOrSeat(null), false);
});
test('Legal line wording, and Channel 22 drops the second sentence', function () {
    assert.strictEqual(api.LINE_FREE, 'Mini-player (Premium): keep watching while you browse the app. Every video is still free to watch in the full player.');
    assert.strictEqual(api.LINE_FREE_CH22, 'Mini-player (Premium): keep watching while you browse the app.');
});

// ---------- same player, no second player
test('mini-player never creates a player, iframe or video element', function () {
    const src = read('tctv-mini-player.js');
    assert.ok(!/YT\.Player\b/.test(src), 'no new YT.Player');
    assert.ok(!/createElement\(['"](iframe|video)['"]\)/.test(src), 'no new iframe/video');
    assert.ok(!/youtube\.com\/embed/.test(src), 'no new embed');
});
test('docking keeps the live container in place (no appendChild/moveBefore of the player)', function () {
    const src = read('tctv-mini-player.js');
    assert.ok(!src.includes(".moveBefore("));
    assert.ok(!/\.appendChild\(vb\)|\.appendChild\(videoBox\(\)\)/.test(src));
});

// ---------- heartbeat reuse
test('tctv-watch.js treats the docked mini-player as on TV, same rules otherwise', function () {
    const src = read('tctv-watch.js');
    assert.ok(src.includes('window._tctvMiniPlayerActive === true'));
    assert.strictEqual((src.match(/setInterval\(monitor, 1000\)/g) || []).length, 1, 'one monitor');
    assert.strictEqual((src.match(/httpsCallable\('tctvWatchHeartbeat'\)/g) || []).length, 1, 'one heartbeat call site');
});
test('mini-player sends no heartbeat and writes no rewards of its own', function () {
    const src = read('tctv-mini-player.js');
    assert.ok(!/tctvWatchHeartbeat|httpsCallable\('(?!tctvCh22Access)/.test(src));
    assert.ok(!/firestore\(/.test(src), 'no Firestore access');
    assert.ok(!/setInterval\(sendHeartbeat/.test(src));
});
test('server heartbeat is unchanged by the mini-player', function () {
    const src = read('functions/tctv-watch-callable.js');
    const hb = src.slice(src.indexOf('const tctvWatchHeartbeat'), src.indexOf('const tctvCh22Access'));
    assert.ok(!/mini/i.test(hb), 'heartbeat logic does not know about the mini-player');
});

// ---------- wiring and pins
test('script is loaded with timechain-tv.js in index.html and 404.html, which stay identical', function () {
    const idx = read('index.html'), f = read('404.html');
    assert.strictEqual(idx, f);
    assert.ok(idx.includes('tctv-mini-player.js?v=20261230_v2940'));
});
test('controls are labelled and the video stays at least 200x200', function () {
    const src = read('tctv-mini-player.js');
    ['Pause', 'Mute', 'Expand to full Timechain TV', 'Close mini-player'].forEach((l) => assert.ok(src.includes('aria-label="' + l + '"'), l));
    assert.ok(src.includes('var MIN_SIZE = 200;'));
    assert.ok(src.includes('prefers-reduced-motion'));
    assert.ok(src.includes("e.key === 'Escape'"));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
