// The server's "You received N gifts" notice gets an Open Gift button, and says Opened
// once the gift list was read after it arrived and nothing is left.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');
const { test, run } = H.runner();
const SRC = H.read('notifications.js');
const GIFTS = H.read('gifting.js');

function load() {
    const sb = { formatNotifTime: () => 'now', notifIcon: () => '', notifAmountChips: () => '', calls: [], writes: [], reply: false };
    sb.window = sb;
    sb.openGiftModal = (id) => { sb.calls.push(id); return Promise.resolve(sb.reply); };
    sb.db = { collection: () => ({ doc: (id) => ({ update: (v) => sb.writes.push([id, v]) }) }) };
    vm.createContext(sb);
    vm.runInContext(H.sliceBetween(SRC, 'var NOTIF_TARGET_TYPES', 'function bindNotifCards(').replace(/function bindNotifCards\($/, '') + '\n' + H.sliceFunction(SRC, 'function bindNotifCards('), sb);
    return sb;
}
// Same fields functions/src/rewardNotify.js writes for awardDailyGifts.
const notice = (o) => Object.assign({ type: 'gift_received', targetType: 'gift', targetId: 'g1', message: 'You received 2 gifts.', read: false, createdAt: { toDate: () => new Date(1000) } }, o);

test('the server notice has the button', () => {
    const h = load().notifCardHtml('n1', notice(), 'sheet');
    assert.ok(h.includes('data-gift-id="g1"'));
});
test('gifts left, an older check or no check keep the button', () => {
    const t = load();
    t._inventoryGiftCache = [{ id: 'g2' }]; t._inventoryGiftCacheAt = 2000;
    assert.ok(t.notifCardHtml('n1', notice(), 'sheet').includes('notif-open-gift'));
    t._inventoryGiftCache = []; t._inventoryGiftCacheAt = 500;
    assert.ok(t.notifCardHtml('n1', notice(), 'sheet').includes('notif-open-gift'));
});
test('all opened since it arrived says Opened with no button', () => {
    const t = load();
    t._inventoryGiftCache = []; t._inventoryGiftCacheAt = 2000;
    const h = t.notifCardHtml('n1', notice(), 'panel');
    assert.ok(h.includes('>Opened<') && !h.includes('notif-open-gift'));
});
test('a bad gift id or another notice type gets no button', () => {
    const t = load();
    assert.ok(!t.notifCardHtml('n1', notice({ targetId: "x');alert(1)//" }), 'sheet').includes('notif-open-gift'));
    assert.ok(!t.notifCardHtml('n1', notice({ type: 'reward' }), 'sheet').includes('notif-open-gift'));
});
async function tap(left, reply) {
    const t = load();
    t.reply = reply; t._inventoryGiftCache = left;
    const btn = H.makeEl(''); btn.attrs = { 'data-gift-id': 'g1', 'data-notif-id': 'n1' }; btn.parentNode = { outerHTML: 'button' };
    const root = { querySelectorAll: (s) => s === '.notif-open-gift' ? [btn] : [] };
    t.bindNotifCards(root, true);
    btn.listeners.click[0]({ stopPropagation() {} });
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(t.calls, ['g1']);
    return btn.parentNode.outerHTML;
}
test('tapping with nothing left turns the button into Opened', async () => { assert.ok((await tap([], false)).includes('Opened')); });
test('tapping with gifts left, or when the check failed, keeps it', async () => {
    assert.strictEqual(await tap([{ id: 'g1' }], true), 'button');
    assert.strictEqual(await tap(undefined, false), 'button');
});
test('every gift list read is remembered with its time', () => {
    assert.strictEqual(GIFTS.split('_rememberOpenableGifts(').length - 1, 4);
    assert.strictEqual(GIFTS.split('window._inventoryGiftCache = ').length - 1, 1);
});
run();
