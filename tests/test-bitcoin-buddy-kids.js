// Find a Buddy is hidden for Kids accounts, and opening it shows a short message.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const SRC = H.read('bitcoin-buddy.js');

function load(user) {
    const appended = [];
    const toasts = [];
    const nodes = {};
    const header = H.makeEl('chatHeader');
    header.appendChild = function (el) {
        header.children.push(el);
        if (el && el.id) nodes[el.id] = el;
        return el;
    };
    const chat = H.makeEl('globalChatMessages');
    chat.parentElement = {
        querySelector: function () { return header; },
        firstElementChild: header,
    };
    const sandbox = {
        console: { log: function () {}, error: function () {}, warn: function () {} },
        currentUser: user,
        showToast: function (msg) { toasts.push(String(msg)); },
        document: {
            createElement: function () {
                const el = H.makeEl('');
                el.remove = function () {
                    if (el.id) delete nodes[el.id];
                    header.children = header.children.filter(function (c) { return c !== el; });
                };
                return el;
            },
            getElementById: function (id) { return nodes[id] || null; },
            querySelector: function (sel) {
                if (sel === '#globalChatMessages') return chat;
                return null;
            },
            querySelectorAll: function () { return []; },
            body: { appendChild: function (el) { appended.push(el); if (el && el.id) nodes[el.id] = el; return el; } },
        },
        firebase: {
            auth: function () {
                return { currentUser: { uid: user && user.uid ? user.uid : 'u1', isAnonymous: false } };
            },
            firestore: function () {
                const emptySnap = { empty: true, docs: [], forEach: function () {} };
                const query = {
                    where: function () { return query; },
                    limit: function () { return query; },
                    get: function () { return Promise.resolve(emptySnap); },
                };
                return {
                    collection: function () {
                        return {
                            doc: function () {
                                return { get: function () { return Promise.resolve({ exists: true, data: function () { return user; } }); } };
                            },
                            where: function () { return query; },
                            limit: function () { return query; },
                            get: function () { return Promise.resolve(emptySnap); },
                        };
                    },
                };
            },
        },
        setTimeout: function (fn) { if (typeof fn === 'function') fn(); return 0; },
        MutationObserver: function () { this.observe = function () {}; },
        localStorage: { getItem: function () { return '0'; }, setItem: function () {} },
        sessionStorage: { getItem: function () { return null; }, setItem: function () {} },
        renderChatHub: function () {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: 'bitcoin-buddy.js' });
    return { win: sandbox, appended: appended, toasts: toasts, header: header, nodes: nodes };
}

test('Find a Buddy stays available for a regular account', function () {
    const t = load({ uid: 'adult1', username: 'Ada' });
    t.win.renderChatHub('global');
    assert.ok(t.win.document.getElementById('buddyBtn'));
    t.win.showBuddyFinder();
    assert.strictEqual(t.toasts.filter(function (msg) { return /Kids accounts/.test(msg); }).length, 0);
});

test('Find a Buddy is refused for a Kids account with a short message', function () {
    const t = load({ uid: 'kid1', username: 'Kim', isMinor: true });
    t.win.showBuddyFinder();
    assert.strictEqual(t.appended.length, 0);
    assert.ok(t.toasts.some(function (msg) { return /Kids accounts/.test(msg); }));
});

test('the chat Find a Buddy button is not added for a Kids account', function () {
    const t = load({ uid: 'kid1', username: 'Kim', kidsMode: true });
    t.win.renderChatHub('global');
    assert.strictEqual(t.win.document.getElementById('buddyBtn'), null);
});

test('Find a Buddy is refused when ageUnder18 is set', function () {
    const t = load({ uid: 'teen1', username: 'Tee', ageUnder18: true });
    t.win.showBuddyFinder();
    assert.strictEqual(t.appended.length, 0);
    assert.ok(t.toasts.some(function (msg) { return /Kids accounts/.test(msg); }));
    t.win.renderChatHub('global');
    assert.strictEqual(t.win.document.getElementById('buddyBtn'), null);
});

test('an existing Find a Buddy button is removed for a Kids account', function () {
    const adult = load({ uid: 'adult1', username: 'Ada' });
    adult.win.renderChatHub('global');
    assert.ok(adult.win.document.getElementById('buddyBtn'));
    adult.win.currentUser = { uid: 'adult1', username: 'Ada', ageBand: 'under13' };
    adult.win.renderChatHub('global');
    assert.strictEqual(adult.win.document.getElementById('buddyBtn'), null);
});

run();
