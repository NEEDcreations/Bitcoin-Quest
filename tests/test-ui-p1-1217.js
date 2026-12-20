// RLDA-169 (Dec 17, 2026): three live UI fixes.
//  1. Inventory Daily Spin: one button, and the wheel stays open after the
//     sheet's history.back() popstate.
//  2. "Open Global Chat" from the Send keys picker / Inventory Ciphers tab
//     opens chat on top, not closed again or hidden behind the sheet.
//  3. The notification bell on the sidebar user card opens Notifications
//     (never Settings), keeps a 44px tap area, and uses a bell, not a flame.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const gifting = read('gifting.js');
const notifications = read('notifications.js');
const ranking = read('ranking.js');
const index = read('index.html');
const notFound = read('404.html');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }
}
function slice(src, startMarker, endMarker) {
    const a = src.indexOf(startMarker);
    assert.ok(a !== -1, 'missing ' + startMarker);
    const b = src.indexOf(endMarker, a + startMarker.length);
    assert.ok(b !== -1, 'missing end for ' + startMarker);
    return src.slice(a, b);
}

// ─── 1. Inventory Daily Spin ─────────────────────────────────────────────
test('closing a gifting layer reports whether it called history.back()', function() {
    const fn = slice(gifting, 'function _dismissGiftingChild(', '\nfunction _topGiftingChild');
    assert.ok(/wentBack = true/.test(fn));
    assert.ok(/return wentBack;/.test(fn));
    assert.ok(/return window\.closeInventorySheet|return _dismissGiftingChild\('inventorySheetOverlay'/.test(gifting));
});

test('the next layer opens only after the close popstate has landed', function() {
    const fn = slice(gifting, 'function _afterGiftingHistorySettles(', '\n}\n');
    assert.ok(fn.includes("addEventListener('popstate', onPop)"));
    assert.ok(/setTimeout\(next, 0\)/.test(fn), 'runs after the other popstate listeners');
    assert.ok(/if \(!wentBack/.test(fn), 'opens right away when no history.back() happened');
});

test('Inventory Daily Spin closes the sheet, then opens the wheel after history settles', function() {
    const fn = slice(gifting, 'function _openDailySpin(', '\n}\n');
    assert.ok(fn.includes('var wentBack = window.closeInventorySheet();'));
    assert.ok(fn.includes('_afterGiftingHistorySettles(wentBack, _showDailySpin);'));
    const show = slice(gifting, 'function _showDailySpin(', '\n}\n');
    assert.ok(show.includes('showSpinWheel()'));
});

test('Inventory shows exactly one Daily Spin button in the empty Ready state', function() {
    const fn = slice(gifting, 'function _invEmpty(', '\n}\n');
    assert.ok(fn.includes('box.appendChild(button);'), 'inline empty-state button stays');
    assert.ok(/if \(actionLabel === 'Daily Spin'\) _setSheetPrimary\(null, null\);/.test(fn),
        'footer bar must not repeat the Daily Spin button');
    const opens = (gifting.match(/_invEmpty\(body, 'Nothing is ready to open or use\.', 'Daily Spin', _openDailySpin\)/g) || []).length;
    assert.strictEqual(opens, 1);
});

// ─── 2. Open Global Chat ─────────────────────────────────────────────────
test('Send keys picker "Open Global Chat" waits for the picker close popstate', function() {
    assert.ok(gifting.includes('var wentBack = _dismissGiftingChild(overlay);\n            _afterGiftingHistorySettles(wentBack, _openChatForKeys);'));
    assert.ok(!/_dismissGiftingChild\(overlay\);\n\s+_openChatForKeys\(\);/.test(gifting),
        'must not open chat in the same tick as the picker close');
});

test('Inventory Ciphers tab "Open Global Chat" closes the sheet before opening chat', function() {
    const fn = slice(gifting, 'function _openChatForKeys(', '\n}\n');
    assert.ok(fn.includes("document.getElementById('inventorySheetOverlay')"));
    assert.ok(fn.includes('_afterGiftingHistorySettles(wentBack, _openChatForKeys);'));
});

test('locked cipher "Open Global Chat" buttons close the Inventory sheet first', function() {
    const note = slice(gifting, 'function _lockedCipherNote(', '\n}\n');
    assert.ok(note.includes('window.closeInventorySheet()'));
    assert.ok(note.includes('_afterGiftingHistorySettles(wentBack'));
    const cards = gifting.split('chat.className = \'cipher-open-btn\';')[1] || '';
    assert.ok(cards.slice(0, 900).includes('_afterGiftingHistorySettles(wentBack'));
});

// ─── 3. Notification bell on the user card ───────────────────────────────
test('bell click stops propagation so the user card never opens Settings', function() {
    const fn = slice(notifications, 'btn.id = \'notifOverlayBtn\';', 'document.body.appendChild(btn);');
    assert.ok(/btn\.onclick = function\(e\) \{\s*if \(e && e\.stopPropagation\) e\.stopPropagation\(\);\s*toggleNotifOverlay\(\);/.test(fn));
});

test('user card click ignores taps on the bell or any button inside it', function() {
    const handlers = ranking.match(/el\.onclick = function\(e\) \{[^}]*show(Settings|SettingsPage)/g) || [];
    assert.ok(handlers.length >= 2, 'expected signed-in and guest card handlers');
    handlers.forEach(function(h) {
        assert.ok(h.includes("closest('button')"), h);
        assert.ok(h.includes("closest('#notifOverlayBtn')"), h);
    });
});

test('bell uses a bell icon, not the streak flame, and keeps it after closing', function() {
    assert.ok(/var NOTIF_BELL_SVG = '<svg /.test(notifications));
    assert.ok(notifications.includes("btn.innerHTML = NOTIF_BELL_SVG;"));
    assert.ok(notifications.includes("btn.innerHTML = _notifOverlayOpen ? '✕' : NOTIF_BELL_SVG;"));
    const bellBlock = slice(notifications, 'btn.id = \'notifOverlayBtn\';', 'document.body.appendChild(btn);');
    assert.ok(!bellBlock.includes('🔥'));
    assert.ok(notifications.includes("btn.setAttribute('aria-label', 'Notifications');"));
});

test('bell tap area is at least 44px on the docked user card', function() {
    [index, notFound].forEach(function(html) {
        const m = html.match(/#notifOverlayBtn\.bell-docked \{[^}]*\}/);
        assert.ok(m, 'docked bell rule');
        assert.ok(/width: 44px !important/.test(m[0]), m[0]);
        assert.ok(/height: 44px !important/.test(m[0]), m[0]);
    });
    const slots = ranking.match(/id="notifBellPlaceholder" style="[^"]*"/g) || [];
    assert.strictEqual(slots.length, 2);
    slots.forEach(function(s) { assert.ok(/width:44px;height:44px/.test(s), s); });
});

test('index.html and 404.html stay identical', function() {
    assert.strictEqual(index, notFound);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
