// Inventory tabs must paint from data already in memory.
// A server round trip on every tab was the slow path: each click cleared the
// sheet, waited on holdings + gifts + the user doc, and Ciphers waited again.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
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

function boot(opts) {
    opts = opts || {};
    const nodes = [];
    function detach(node) {
        (node.childNodes || []).forEach(detach);
        const at = nodes.indexOf(node);
        if (at !== -1) nodes.splice(at, 1);
    }
    function create(tag) {
        const node = {
            tagName: String(tag || 'div').toUpperCase(),
            style: {},
            className: '',
            id: '',
            textContent: '',
            type: '',
            disabled: false,
            onclick: null,
            nodeType: 1,
            parentNode: null,
            children: [],
            childNodes: [],
            attributes: {},
            appendChild: function(child) {
                child.parentNode = node;
                node.children.push(child);
                node.childNodes.push(child);
                return child;
            },
            removeChild: function(child) {
                node.children = node.children.filter(function(c) { return c !== child; });
                node.childNodes = node.childNodes.filter(function(c) { return c !== child; });
                child.parentNode = null;
                return child;
            },
            remove: function() {
                if (node.parentNode) node.parentNode.removeChild(node);
            },
            setAttribute: function(k, v) {
                node.attributes[k] = String(v);
                if (k === 'id') node.id = String(v);
            },
            getAttribute: function(k) { return Object.prototype.hasOwnProperty.call(node.attributes, k) ? node.attributes[k] : null; },
            removeAttribute: function(k) { delete node.attributes[k]; },
            addEventListener: function() {},
            focus: function() {},
        };
        Object.defineProperty(node, 'innerHTML', {
            configurable: true,
            get: function() { return node._html || ''; },
            set: function(v) {
                node._html = String(v);
                if (v === '') {
                    node.childNodes.forEach(detach);
                    node.children.length = 0;
                    node.childNodes.length = 0;
                }
            },
        });
        nodes.push(node);
        return node;
    }
    const document = {
        createElement: create,
        head: null,
        body: null,
        activeElement: null,
        getElementById: function(id) {
            for (let i = 0; i < nodes.length; i++) if (nodes[i].id === id) return nodes[i];
            return null;
        },
        querySelectorAll: function() { return []; },
        addEventListener: function() {},
    };
    document.head = create('head');
    document.body = create('body');
    const state = { gets: 0, lag: opts.lag || 0, opens: [] };
    const user = {
        peers: [],
        satsDisabled: !!opts.satsDisabled,
        bonusSpins: 2,
        hashBoosters: 1,
        streakFreezes: 0,
        hintTokens: 0,
        doubleXPCharges: 0,
        raffleEntries: 0,
        secondRigCharges: 0,
        spamHasherCharges: 0,
        ownedCosmetics: ['chat_flair'],
        cipherSatsBalance: 40,
    };
    function rowsFor(name, status) {
        if (name === 'keys' && status === 'inventory') {
            return [{ id: 'k1', label: 'F6', status: 'inventory' }];
        }
        if (name === 'keys' && status === 'sent') return [];
        if (name === 'locked_ciphers') return [{ id: 'c1', label: 'F6', status: 'inventory' }];
        if (name === 'gifts') return [{ id: 'g1', status: 'unopened' }];
        return [];
    }
    function snap(rows) {
        return {
            docs: rows.map(function(row) {
                return {
                    id: row.id,
                    data: function() {
                        const copy = Object.assign({}, row);
                        delete copy.id;
                        return copy;
                    },
                };
            }),
            empty: rows.length === 0,
            exists: true,
            size: rows.length,
            data: function() { return Object.assign({}, user); },
        };
    }
    function query(name, status) {
        const q = {
            where: function(field, op, value) {
                return query(name, field === 'status' ? value : status);
            },
            limit: function() { return q; },
            get: function() {
                state.gets++;
                const result = snap(rowsFor(name, status));
                if (state.lag <= 0) return Promise.resolve(result);
                return new Promise(function(resolve) {
                    setTimeout(function() { resolve(result); }, state.lag);
                });
            },
        };
        return q;
    }
    const sandbox = {
        console: console,
        document: document,
        setInterval: function() { return 0; },
        clearInterval: function() {},
        setTimeout: setTimeout,
        clearTimeout: clearTimeout,
        Date: Date,
        auth: { currentUser: { uid: 'me', isAnonymous: false } },
        currentUser: user,
        _myPeers: new Set(),
        db: {
            collection: function(name) {
                return {
                    doc: function() {
                        return { get: function() { return query(name, null).get(); } };
                    },
                    where: function(field, op, value) {
                        return query(name, field === 'status' ? value : null);
                    },
                };
            },
        },
        addEventListener: function() {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'gifting.js'), 'utf8'), sandbox);
    sandbox.openCipherWithMatch = function(cipherId, label) {
        state.opens.push({ cipherId: cipherId, label: label });
    };
    sandbox.showPostSpinGiftModal = function() {};
    function walk(node, visit) {
        if (!node) return;
        visit(node);
        (node.childNodes || []).forEach(function(child) { walk(child, visit); });
    }
    function text(node) {
        const out = [];
        walk(node, function(n) { if (n.textContent) out.push(n.textContent); });
        return out.join('\n');
    }
    function tab(label) {
        const host = document.getElementById('inventorySheetTabs');
        assert.ok(host, 'tab bar is missing');
        const found = (host.childNodes || []).filter(function(node) { return node.textContent === label; })[0];
        assert.ok(found, 'missing tab ' + label);
        return found;
    }
    return { sandbox: sandbox, document: document, state: state, text: text, tab: tab };
}

function bodyText(env) {
    return env.text(env.document.getElementById('inventorySheetBody'));
}

function buttonTexts(env) {
    const out = [];
    (function walk(node) {
        if (!node) return;
        if (node.tagName === 'BUTTON' && node.textContent) out.push(node.textContent);
        (node.childNodes || []).forEach(walk);
    })(env.document.getElementById('inventorySheetBody'));
    return out;
}

test('a warm inventory paints every tab without waiting on the server', async function() {
    const env = boot();
    await env.sandbox.refreshGiftBadges();
    env.state.lag = 500;
    env.state.gets = 0;
    const opened = Date.now();
    env.sandbox.openNookInventory();
    const openMs = Date.now() - opened;
    const ready = bodyText(env);
    assert.ok(openMs < 50, 'open took ' + openMs + 'ms');
    assert.ok(ready.indexOf('Loading inventory') === -1, ready);
    assert.ok(ready.indexOf('Open F6 cipher') !== -1, ready);
    const getsAfterOpen = env.state.gets;
    assert.ok(getsAfterOpen > 0, 'opening still refreshes once in the background');

    const tabs = [
        ['Ciphers & Keys', 'You have the F6 key'],
        ['Gifts & Spins', 'Gift 1'],
        ['Items', 'Hash Boosters'],
        ['Cosmetics', 'Chat Flair'],
        ['Ready', 'Open F6 cipher'],
    ];
    const times = [];
    tabs.forEach(function(pair) {
        const t = Date.now();
        env.tab(pair[0]).onclick();
        const ms = Date.now() - t;
        const shown = bodyText(env);
        times.push(pair[0] + ' ' + ms + 'ms');
        assert.ok(ms < 50, pair[0] + ' took ' + ms + 'ms');
        assert.ok(shown.indexOf('Loading inventory') === -1, pair[0] + ' showed a loading gate: ' + shown);
        assert.ok(shown.indexOf('Loading keys and ciphers') === -1, pair[0] + ' reloaded keys: ' + shown);
        assert.ok(shown.indexOf(pair[1]) !== -1, pair[0] + ' missing "' + pair[1] + '" in ' + shown);
    });
    assert.strictEqual(env.state.gets, getsAfterOpen, 'tab switches started more reads');
    const ciphersAt = Date.now();
    env.tab('Ciphers & Keys').onclick();
    const cipherMs = Date.now() - ciphersAt;
    const ciphers = bodyText(env);
    assert.ok(cipherMs < 50, 'second ciphers visit took ' + cipherMs + 'ms');
    assert.ok(ciphers.indexOf('Open F6') !== -1, ciphers);
    assert.ok(ciphers.indexOf('No peers yet') !== -1, ciphers);
    env.tab('Ready').onclick();
    const openBtn = [];
    (function walk(node) {
        if (!node) return;
        if (node.tagName === 'BUTTON' && String(node.className || '').indexOf('cipher-open-btn') !== -1 && node.textContent === 'Open') openBtn.push(node);
        (node.childNodes || []).forEach(walk);
    })(env.document.getElementById('inventorySheetBody'));
    assert.strictEqual(openBtn.length, 1, 'Ready should have one cipher Open');
    openBtn[0].onclick();
    assert.deepStrictEqual(env.state.opens, [{ cipherId: 'c1', label: 'F6' }]);
    console.log('    warm open ' + openMs + 'ms; switches ' + times.join(', ') + '; ciphers again ' + cipherMs + 'ms; reads during switches stayed at ' + getsAfterOpen);
});

test('a cold inventory loads once, and tab switches do not start another read', async function() {
    const env = boot({ lag: 350 });
    const started = Date.now();
    env.sandbox.openNookInventory();
    assert.ok(bodyText(env).indexOf('Loading inventory') !== -1);
    const afterOpen = env.state.gets;
    assert.ok(afterOpen >= 4 && afterOpen <= 8, 'one view started ' + afterOpen + ' reads');
    ['Ciphers & Keys', 'Gifts & Spins', 'Items', 'Cosmetics'].forEach(function(label) {
        env.tab(label).onclick();
    });
    assert.strictEqual(env.state.gets, afterOpen, 'switching while loading multiplied reads: ' + env.state.gets);
    const shown = await new Promise(function(resolve) {
        (function poll() {
            const text = bodyText(env);
            if (text.indexOf('Chat Flair') !== -1) return resolve(text);
            if (Date.now() - started > 2000) return resolve(text);
            setTimeout(poll, 20);
        })();
    });
    const waited = Date.now() - started;
    assert.ok(shown.indexOf('Chat Flair') !== -1, shown);
    assert.ok(waited < 700, 'cold paint took ' + waited + 'ms, more than one round trip');
    console.log('    cold paint ' + waited + 'ms after one shared read (' + afterOpen + ' queries)');
});

test('sats-disabled still hides Open on Ready and on Ciphers, immediately', async function() {
    const env = boot({ satsDisabled: true });
    await env.sandbox.refreshGiftBadges();
    env.state.lag = 500;
    env.sandbox.openNookInventory();
    const ready = bodyText(env);
    assert.ok(ready.indexOf('Sats are disabled') !== -1, ready);
    assert.ok(ready.indexOf('Open F6 cipher') !== -1, ready);
    env.tab('Ciphers & Keys').onclick();
    const ciphers = bodyText(env);
    const labels = buttonTexts(env);
    assert.ok(ciphers.indexOf('Sats are disabled on this account.') !== -1, ciphers);
    assert.ok(labels.indexOf('Open cipher') === -1, labels.join('|'));
    assert.ok(labels.indexOf('Open F6') === -1, labels.join('|'));
    assert.ok(ciphers.indexOf('You have the F6 key') !== -1, ciphers);
    env.tab('Ready').onclick();
    const cipherOpens = [];
    ['Ready', 'Ciphers & Keys'].forEach(function(label) {
        env.tab(label).onclick();
        (function walk(node) {
            if (!node) return;
            if (node.tagName === 'BUTTON' && String(node.className || '').indexOf('cipher-open-btn') !== -1 && node.textContent !== 'Open Global Chat') {
                cipherOpens.push(label + ':' + node.textContent);
            }
            (node.childNodes || []).forEach(walk);
        })(env.document.getElementById('inventorySheetBody'));
    });
    assert.deepStrictEqual(cipherOpens, []);
    assert.deepStrictEqual(env.state.opens, []);
});

Promise.all(queue).then(function() {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
