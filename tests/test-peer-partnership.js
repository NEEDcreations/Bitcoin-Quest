// Partnership level text, and the sender's name on keys from peers.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = function(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); };
let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}
function cut(src, from, to) {
    const a = src.indexOf(from);
    const b = src.indexOf(to, a);
    assert.ok(a !== -1 && b > a, 'missing ' + from);
    return src.slice(a, b);
}
function el(tag) {
    const n = { tagName: tag.toUpperCase(), style: {}, children: [], attributes: {}, listeners: {}, _text: '' };
    n.appendChild = function(c) { n.children.push(c); return c; };
    n.setAttribute = function(k, v) { n.attributes[k] = String(v); };
    n.getAttribute = function(k) { return n.attributes[k]; };
    n.addEventListener = function(k, fn) { n.listeners[k] = fn; };
    Object.defineProperty(n, 'textContent', {
        get: function() { return n._text + n.children.map(function(c) { return c.textContent; }).join(''); },
        set: function(v) { n._text = String(v); n.children.length = 0; },
    });
    return n;
}
function box() {
    const opened = [];
    const s = {
        document: { createElement: el, createTextNode: function(t) { return { textContent: t }; } },
        currentUser: null,
        showUserProfile: function(uid) { opened.push(uid); },
        _installPeopleStacking: function() {},
        opened: opened,
    };
    s.window = s;
    vm.createContext(s);
    const utils = read('utils.js');
    vm.runInContext(cut(utils, '/* USERNAME_TAGS_START */', '/* USERNAME_TAGS_END */'), s);
    vm.runInContext(cut(utils, '/* PEER_PARTNERSHIP_START */', '/* PEER_PARTNERSHIP_END */'), s);
    const gifting = read('gifting.js');
    vm.runInContext(cut(gifting, 'function _times(', 'function _stackPhrase('), s);
    vm.runInContext(cut(gifting, 'function _tagKeySender(', 'window.renderKeysAndCiphersPanel ='), s);
    return s;
}
function titleFor(s, stack) {
    const copy = el('div');
    const title = copy.appendChild(el('div'));
    title.textContent = 'PLAIN';
    s._tagKeySender(copy, stack);
    return title;
}

test('level names match the server table', function() {
    const s = box();
    const rows = Array.from(read('functions/src/peerLevel.js').matchAll(/\{ level: (\d), name: '([^']+)'/g));
    assert.strictEqual(rows.length, 6);
    rows.forEach(function(r) { assert.strictEqual(s.PEER_PARTNERSHIP_NAMES[Number(r[1])], r[2]); });
    assert.strictEqual(s.PEER_PARTNERSHIP_NAMES.length, 7);
});

test('text shows level and count, and nothing before the first exchange', function() {
    const s = box();
    const data = { a: { level: 2, giftsExchanged: 1 }, b: { level: 3, giftsExchanged: 22 }, c: { level: 1, giftsExchanged: 0 }, d: { level: 'x' }, e: null, f: { level: 9, giftsExchanged: 500 } };
    assert.strictEqual(s.peerPartnershipText('a', data), 'Opening Channel · 1 exchange');
    assert.strictEqual(s.peerPartnershipText('b', data), 'Routing Nodes · 22 exchanges');
    assert.strictEqual(s.peerPartnershipText('f', data), 'Wumbo Channel · 500 exchanges');
    ['c', 'd', 'e', 'nobody', 'constructor', '', null].forEach(function(k) { assert.strictEqual(s.peerPartnershipText(k, data), ''); });
    assert.strictEqual(s.peerPartnershipText('a'), '');
    s.currentUser = { peerData: data };
    assert.strictEqual(s.peerPartnershipText('a'), 'Opening Channel · 1 exchange');
});

test('sender name opens the right profile and stays text', function() {
    const s = box();
    const nasty = '<img src=x onerror=alert(1)>';
    const title = titleFor(s, { label: '7F', sender: nasty, items: [{ sentBy: 'uid-1' }, { sentBy: 'uid-1' }] });
    assert.strictEqual(title.textContent, '7F ×2 from ' + nasty);
    assert.strictEqual(title.children.length, 1);
    title.children[0].listeners.click({ preventDefault: function() {}, stopPropagation: function() {} });
    assert.deepStrictEqual(Array.from(s.opened), ['uid-1']);
});

test('a key with no usable sender id keeps its plain title', function() {
    const s = box();
    assert.strictEqual(titleFor(s, { label: '7F', sender: 'Al', items: [{ sentBy: null }] }).textContent, 'PLAIN');
    assert.strictEqual(titleFor(s, { label: '7F', sender: 'Al', items: [{ sentBy: 'a"b' }] }).textContent, 'PLAIN');
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
