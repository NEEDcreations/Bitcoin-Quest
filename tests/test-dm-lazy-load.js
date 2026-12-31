#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        console.log('  ok  ' + name);
        passed++;
    } catch (e) {
        console.log('  FAIL ' + name);
        console.log('       ' + e.message);
        failed++;
    }
}

function read(rel) {
    return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

test('a conversation opens with the newest page and older messages use startAfter', function () {
    const src = read('messaging.js');
    assert.ok(src.includes('pageSize: 30'));
    const loadAt = src.indexOf('function loadDMMessages');
    const load = src.slice(loadAt, src.indexOf('// Send a DM', loadAt));
    assert.ok(load.includes("orderBy('createdAt', 'desc')"));
    assert.ok(load.includes('.limit(pageSize)'));
    assert.ok(!/orderBy\('createdAt', 'asc'\)\s*\n\s*\.limit\(MSG_CONFIG\.maxConvoHistory\)/.test(src));
    const olderAt = src.indexOf('function loadOlderDMMessages');
    assert.ok(olderAt > 0);
    const older = src.slice(olderAt, olderAt + 1600);
    assert.ok(older.includes("orderBy('createdAt', 'desc')"));
    assert.ok(older.includes('.startAfter(paging.oldestDoc)'));
    assert.ok(src.includes('container.scrollTop < 80') || src.includes('scrollTop < 80'));
    assert.ok(src.includes('Load earlier messages'));
});

test('no new Firestore indexes or rules are required for message paging', function () {
    const src = read('messaging.js');
    const older = src.slice(src.indexOf('function loadOlderDMMessages'), src.indexOf('function loadDMMessages'));
    assert.ok(older.includes("collection('messages')"));
    assert.ok(older.includes("orderBy('createdAt', 'desc')"));
    assert.ok(!older.includes('.where('));
    const rules = read('firestore.rules');
    // This PR does not touch rules.
    assert.ok(rules.includes('match /dm_conversations'));
});


const vm = require('vm');
const asyncTests = [];
function asyncTest(name, fn) { asyncTests.push({ name: name, fn: fn }); }

function setup(count) {
    const src = read('messaging.js');
    const start = src.indexOf('function loadOlderDMMessages');
    const end = src.indexOf('// Send a DM', start);
    const env = { messages: [], queries: [], listeners: [], readCount: 0, overlap: false, failOlder: false, hold: false };
    for (let i = 1; i <= count; i++) env.messages.push(makeDoc(i));

    function makeDoc(i, sender, text) {
        const data = { senderUid: sender || 'other', text: text || ('MSG-' + i + ';'), createdAt: new Date(2026, 11, 1, 0, 0, i).getTime() };
        return { id: 'm' + i, n: i, data: function () { return data; } };
    }
    function snapshot(docs) {
        return { docs: docs, empty: docs.length === 0, forEach: function (fn) { docs.forEach(fn); } };
    }
    function select(q) {
        let docs = env.messages.slice().sort(function (a, b) { return q.dir === 'desc' ? b.n - a.n : a.n - b.n; });
        if (q.after) docs = docs.filter(function (d) { return d.n < q.after.n; });
        if (q.after && env.overlap) {
            const olderOverlap = env.messages.find(function (d) { return d.n === q.after.n; });
            docs = [olderOverlap].concat(docs).slice(0, q.limit);
        }
        return docs.slice(0, q.limit);
    }

    let html = '';
    let button = null;
    const container = {
        scrollTop: 0, clientHeight: 400, events: {},
        get innerHTML() { return html; },
        set innerHTML(v) { html = v; button = null; this.scrollTop = 0; },
        get scrollHeight() { return (html.match(/MSG-\d+;/g) || []).length * 50 + (button ? 20 : 0); },
        get firstChild() { return null; },
        addEventListener: function (type, fn) { this.events[type] = fn; },
        removeEventListener: function (type) { delete this.events[type]; },
        insertBefore: function (wrap) { button = wrap.child; },
        querySelector: function (sel) { return sel === '[data-dm-older]' ? button : null; },
        querySelectorAll: function (sel) {
            const out = [];
            const re = /<div data-optimistic>.*?<\/div>/g;
            let m;
            while ((m = re.exec(html))) out.push({ outerHTML: m[0] });
            return out;
        }
    };
    env.container = container;
    env.button = function () { return button; };
    env.doc = { visible: true, getElementById: function (id) { return id === 'dmMessages' && this.visible ? container : null; },
        createElement: function () {
            const el = { style: {}, attrs: {}, events: {},
                setAttribute: function (k, v) { this.attrs[k] = v; },
                addEventListener: function (k, fn) { this.events[k] = fn; },
                appendChild: function (child) { this.child = child; }
                };
            return el;
        } };
    const ctx = {
        document: env.doc, window: {}, console: console, Date: Date, Set: Set, Array: Array,
        MSG_CONFIG: { pageSize: 30 }, DM_IMG_BOX: '',
        escapeHtml: function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
        linkifyText: function (v) { return v; },
        sanitizeUrl: function (v) { return v; },
        containsScamPattern: function () { return false; },
        containsSuspiciousLink: function () { return false; },
        containsPII: function () { return false; },
        isUserBlocked: function (uid) { return uid === 'blocked'; },
        markDMRead: function () { env.readCount++; },
        db: { collection: function (name) {
            assert.strictEqual(name, 'dm_conversations');
            return { doc: function (id) {
                return { collection: function (sub) {
                    assert.strictEqual(sub, 'messages');
                    const q = { convoId: id };
                    const api = {
                        orderBy: function (field, dir) { q.field = field; q.dir = dir; return api; },
                        limit: function (n) { q.limit = n; return api; },
                        startAfter: function (d) { q.after = d; return api; },
                        onSnapshot: function (next, error) {
                            env.queries.push(q);
                            const l = { q: q, next: next, error: error };
                            env.listeners.push(l);
                            next(snapshot(select(q)));
                            return function () {};
                        },
                        get: function () {
                            env.queries.push(q);
                            if (env.failOlder) { env.failOlder = false; return Promise.reject(new Error('offline')); }
                            const result = snapshot(select(q));
                            if (env.hold) return new Promise(function (resolve) { env.release = function () { resolve(result); }; });
                            return Promise.resolve(result);
                        }
                    };
                    return api;
                } };
            } };
        } }
    };
    vm.createContext(ctx);
    vm.runInContext(src.slice(start, end), ctx);
    env.ctx = ctx;
    env.open = function () { ctx.loadDMMessages('conv', 'me', 'other', 'Other'); };
    env.emit = function () {
        env.listeners.forEach(function (l) { l.next(snapshot(select(l.q))); });
    };
    env.add = function (sender, text) {
        env.messages.push(makeDoc(env.messages.length + 1, sender, text));
        env.emit();
    };
    env.shown = function () {
        return (html.match(/MSG-(\d+);/g) || []).map(function (s) { return Number(s.slice(4, -1)); });
    };
    env.tick = function () { return new Promise(function (resolve) { setImmediate(resolve); }); };
    env.open();
    return env;
}

function range(a, b) { const out = []; for (let i = a; i <= b; i++) out.push(i); return out; }

asyncTest('initial query gets the newest 30 descending and renders oldest to newest', async function () {
    const e = setup(75);
    assert.strictEqual(e.queries.length, 1);
    assert.strictEqual(e.queries[0].field, 'createdAt');
    assert.strictEqual(e.queries[0].dir, 'desc');
    assert.strictEqual(e.queries[0].limit, 30);
    assert.deepStrictEqual(e.shown(), range(46, 75));
    assert.strictEqual(e.container.scrollTop, e.container.scrollHeight);
    assert.ok(e.button());
    assert.strictEqual(e.readCount, 1);
});

asyncTest('scrolling to top and the button load older pages with startAfter', async function () {
    const e = setup(75);
    e.container.scrollTop = 10;
    e.container.events.scroll();
    e.container.events.scroll();
    assert.strictEqual(e.queries.length, 2, 'only one older request at a time');
    const q = e.queries[1];
    assert.strictEqual(q.after.id, 'm46');
    assert.strictEqual(q.dir, 'desc');
    assert.strictEqual(q.limit, 30);
    await e.tick();
    assert.deepStrictEqual(e.shown(), range(16, 75));
    e.button().events.click();
    assert.strictEqual(e.queries[2].after.id, 'm16');
    await e.tick();
    assert.deepStrictEqual(e.shown(), range(1, 75));
    assert.strictEqual(e.button(), null, 'no more history after the last page');
    e.container.scrollTop = 0;
    e.container.events.scroll();
    assert.strictEqual(e.queries.length, 3);
});

asyncTest('loading older messages preserves the scroll position and pending messages', async function () {
    const e = setup(75);
    e.container.scrollTop = 35;
    const savedButton = e.button();
    e.container.innerHTML += '<div data-optimistic>pending</div>';
    e.container.insertBefore({ child: savedButton }, null);
    e.container.scrollTop = 35;
    e.ctx.loadOlderDMMessages();
    const before = 30 * 50 + 20;
    await e.tick();
    assert.strictEqual(e.container.scrollTop, 35 + (e.container.scrollHeight - before));
    assert.strictEqual(e.container.scrollTop, 1535);
    assert.ok(e.container.innerHTML.includes('<div data-optimistic>pending</div>'));

    e.container.scrollTop = 1200;
    e.add();
    assert.strictEqual(e.container.scrollTop, 1200, 'live message keeps a reader in older history');
});

asyncTest('live messages append and overlapping pages never duplicate messages', async function () {
    const e = setup(75);
    e.add();
    assert.deepStrictEqual(e.shown(), range(46, 76), 'message pushed out of the live window stays visible');
    assert.strictEqual(e.container.scrollTop, e.container.scrollHeight);
    e.overlap = true;
    e.ctx.loadOlderDMMessages();
    await e.tick();
    let shown = e.shown();
    assert.strictEqual(new Set(shown).size, shown.length);
    assert.deepStrictEqual(shown, range(17, 76));
    e.emit();
    e.add();
    shown = e.shown();
    assert.deepStrictEqual(shown, range(17, 77));
    assert.strictEqual(e.readCount, 4, 'loading older history does not add read writes');
});

asyncTest('empty, short, blocked and escaped messages keep existing rendering', async function () {
    const empty = setup(0);
    assert.ok(empty.container.innerHTML.includes('Start a conversation with Other'));
    assert.strictEqual(empty.readCount, 0);
    empty.add('me', '<b>hello</b>');
    assert.ok(empty.container.innerHTML.includes('&lt;b&gt;hello&lt;/b&gt;'));
    assert.strictEqual(empty.button(), null);

    const short = setup(3);
    assert.strictEqual(short.button(), null);
    short.add('blocked');
    assert.deepStrictEqual(short.shown(), range(1, 3));
});

asyncTest('failed older requests can be retried and closed windows ignore results', async function () {
    const e = setup(75);
    e.failOlder = true;
    e.ctx.loadOlderDMMessages();
    await e.tick();
    assert.strictEqual(e.button().disabled, false);
    assert.strictEqual(e.button().textContent, 'Load earlier messages');

    e.hold = true;
    e.ctx.loadOlderDMMessages();
    const before = e.container.innerHTML;
    e.doc.visible = false;
    e.release();
    await e.tick();
    assert.strictEqual(e.container.innerHTML, before);
});

test('the bundle contains the same messaging code', function () {
    const src = read('messaging.js');
    const start = src.indexOf('function loadOlderDMMessages');
    const end = src.indexOf('// Send a DM', start);
    assert.ok(read('bundle.src.js').includes(src.slice(start, end)));
});

(async function () {
    for (const t of asyncTests) {
        try {
            await t.fn();
            console.log('  ok  ' + t.name);
            passed++;
        } catch (e) {
            console.log('  FAIL ' + t.name);
            console.log('       ' + (e.stack || e.message));
            failed++;
        }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
})();
