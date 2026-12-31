// Inventory bag: actionable badge count, and the I / comma shortcut remap.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function read(rel) {
    return fs.readFileSync(path.join(root, rel), 'utf8');
}

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) {
    queue.push(Promise.resolve().then(fn).then(function() {
        console.log('✅ ' + name);
        passed++;
    }, function(e) {
        console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e));
        failed++;
    }));
}

function bootBadge() {
    const badges = [];
    function create(tag) {
        const node = {
            tagName: String(tag || 'div').toUpperCase(),
            id: '',
            className: '',
            textContent: '',
            attributes: {},
            style: {},
            setAttribute: function(k, v) {
                node.attributes[k] = String(v);
                if (k === 'id') node.id = String(v);
            },
            getAttribute: function(k) { return Object.prototype.hasOwnProperty.call(node.attributes, k) ? node.attributes[k] : null; },
            removeAttribute: function(k) { delete node.attributes[k]; },
        };
        if (tag === 'badge') badges.push(node);
        return node;
    }
    const buttons = {
        inventoryBagBtn: create('button'),
        inventoryBagBtnDesktop: create('button'),
    };
    buttons.inventoryBagBtn.id = 'inventoryBagBtn';
    buttons.inventoryBagBtnDesktop.id = 'inventoryBagBtnDesktop';
    const document = {
        getElementById: function(id) { return buttons[id] || null; },
        querySelectorAll: function(sel) {
            return sel === '[data-inv-badge]' ? badges : [];
        },
        createElement: create,
        head: create('head'),
        body: create('body'),
    };
    const sandbox = {
        console: console,
        document: document,
        setInterval: function() { return 0; },
        clearInterval: function() {},
        setTimeout: function() { return 0; },
        clearTimeout: function() {},
        auth: { currentUser: null },
        currentUser: { bonusSpins: 0 },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('gifting.js'), sandbox);
    const mobile = create('badge');
    mobile.setAttribute('data-inv-badge', '');
    mobile.setAttribute('hidden', '');
    const rail = create('badge');
    rail.setAttribute('data-inv-badge', '');
    rail.setAttribute('hidden', '');
    return { sandbox: sandbox, badges: [mobile, rail], buttons: buttons };
}

test('badge count is pairs plus openable gifts plus bonus spins, and 0 hides it', function() {
    const env = bootBadge();
    const count = env.sandbox.inventoryActionableCount;
    assert.strictEqual(count({ matches: 2, gifts: 1, spins: 3 }), 6);
    assert.strictEqual(count({ matches: 0, gifts: 0, spins: 0 }), 0);
    assert.strictEqual(count({ matches: -4, gifts: 2, spins: 0.2 }), 2);
    assert.strictEqual(count({}), 0);

    const painted = env.sandbox.paintInventoryBadge({ matches: 1, gifts: 0, spins: 1 });
    assert.strictEqual(painted, 2);
    env.badges.forEach(function(badge) {
        assert.strictEqual(badge.getAttribute('hidden'), null);
        assert.strictEqual(badge.textContent, '2');
    });
    assert.strictEqual(env.buttons.inventoryBagBtn.getAttribute('aria-label'), 'Inventory, 2 ready');
    assert.strictEqual(env.buttons.inventoryBagBtnDesktop.getAttribute('aria-label'), 'Inventory, 2 ready');

    env.sandbox.paintInventoryBadge({ matches: 0, gifts: 0, spins: 0 });
    env.badges.forEach(function(badge) {
        assert.strictEqual(badge.getAttribute('hidden'), '');
        assert.strictEqual(badge.textContent, '');
    });
    assert.strictEqual(env.buttons.inventoryBagBtn.getAttribute('aria-label'), 'Inventory');
});

test('I opens Inventory and comma opens Settings, including inside the help', function() {
    const app = read('app.js');
    const start = app.indexOf('window.bqShortcutAction = function');
    const end = app.indexOf('// END bqShortcutAction');
    assert.ok(start !== -1 && end > start);
    const sandbox = { window: {} };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(app.slice(start, end), sandbox);
    const action = sandbox.bqShortcutAction;
    assert.strictEqual(action({ key: 'i', target: { tagName: 'BODY' } }), 'inventory');
    assert.strictEqual(action({ key: 'I', target: { tagName: 'DIV' } }), 'inventory');
    assert.strictEqual(action({ key: ',', target: { tagName: 'BODY' } }), 'settings');
    assert.strictEqual(action({ key: 'i', target: { tagName: 'INPUT' } }), null);
    assert.strictEqual(action({ key: 'i', target: { tagName: 'TEXTAREA' } }), null);
    assert.strictEqual(action({ key: ',', target: { tagName: 'DIV', isContentEditable: true } }), null);
    assert.strictEqual(action({ key: 'i', ctrlKey: true, target: { tagName: 'BODY' } }), null);
    assert.strictEqual(action({ key: 'k', target: { tagName: 'BODY' } }), null);

    assert.ok(app.includes("shortcut === 'inventory'"));
    assert.ok(app.includes('window.openNookInventory'));
    assert.ok(app.includes("shortcut === 'settings'"));
    assert.ok(app.includes("showSettingsPage('account')"));
    assert.ok(!app.includes("if (key === 'i') { if (typeof showSettingsPage === 'function') showSettingsPage('account'); return; }"));
    assert.ok(app.includes("kbRow('I','Inventory')"));
    assert.ok(app.includes("kbRow(',','Settings')"));
    assert.ok(!app.includes("kbRow('I','Settings')"));
});

test('bag buttons and the rail entry are wired, and the service worker is v2859', function() {
    const html = read('index.html');
    assert.strictEqual(html, read('404.html'));
    assert.ok(html.includes('id="inventoryBagBtn"'));
    assert.ok(html.includes('id="inventoryBagBtnDesktop"'));
    assert.ok(html.includes('data-inv-badge'));
    assert.ok(html.includes('min-width:44px; min-height:44px'));
    assert.ok(html.includes('gifting.js?v=20261218_v2868'));
    assert.ok(html.includes('desktop-rails.js?v=20261220_v2884'));
    assert.ok(html.includes('today-card.js?v=20261231_v2940'));
    assert.ok(html.includes('bundle.min.js?v=20261220_v2872'));
    const rails = read('desktop-rails.js');
    assert.ok(rails.includes("nav('inventory', '🎒', 'Inventory')"));
    assert.ok(rails.includes('data-inv-badge'));
    assert.ok(rails.includes("k === 'inventory'"));
    assert.ok(!rails.includes('MIN_VIEWPORT = 1279'));
    const sw = read('sw.js');
    assert.ok(sw.includes("const CACHE_NAME = 'btc-archive-v2873'"));    assert.ok(read('bundle.min.js').includes('bqShortcutAction'));
    const card = read('today-card.js');
    assert.ok(card.includes("if (tab === 'nook' && !sub) sub = 'shop';"));
    assert.ok(rails.includes("window.openTodayQuest('nook', 'shop')"));
});

Promise.all(queue).then(function() {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
