// Chat reactions show at once. toggleReaction decides add or remove from the message
// already on screen, paints it, and writes only this user's entry (arrayUnion/arrayRemove,
// or a field delete for the last user of an emoji). It never reads the doc first.
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const SRC = H.read('global-chat.js');
const RULES = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');

function load(opts) {
    opts = opts || {};
    const els = { globalChatMessages: H.makeEl('globalChatMessages') };
    const toasts = [];
    const ops = { gets: 0, updates: [] };
    const store = opts.store || { m1: { uid: 'other', name: 'Bea', text: 'hi', reactions: { '👍': ['u2'] } }, m2: { uid: 'other', name: 'Cy', text: 'yo' }, m3: { uid: 'other', name: 'Di', text: 'solo', reactions: { '🔥': ['me'] } } };
    const storage = {};
    function FieldPath() { this.segs = [].slice.call(arguments); }
    const FV = {
        arrayUnion: function(v) { return { op: 'union', v: v }; },
        arrayRemove: function(v) { return { op: 'remove', v: v }; },
        delete: function() { return { op: 'delete' }; },
    };
    function applyUpdate(id, p, val) {
        const d = store[id];
        if (!d) { const e = new Error('nf'); e.code = 'not-found'; throw e; }
        const segs = p instanceof FieldPath ? p.segs : String(p).split('.');
        assert.strictEqual(segs[0], 'reactions');
        d.reactions = d.reactions || {};
        const key = segs.slice(1).join('.');
        if (val.op === 'delete') delete d.reactions[key];
        else if (val.op === 'union') { const a = d.reactions[key] || []; if (a.indexOf(val.v) === -1) a.push(val.v); d.reactions[key] = a; }
        else if (val.op === 'remove') { d.reactions[key] = (d.reactions[key] || []).filter(function(x) { return x !== val.v; }); }
    }
    const db = {
        runTransaction: function(fn) {
            ops.transactions = (ops.transactions || 0) + 1;
            const tx = {
                get: function(rf) { return rf.get(); },
                update: function(rf, p, val) { ops.txUpdates = (ops.txUpdates || []).concat([{ path: p, val: val }]); applyUpdate(rf.__id, p, val); },
            };
            return Promise.resolve().then(function() { return fn(tx); });
        },
        collection: function() {
            return { doc: function(id) {
                return {
                    __id: id,
                    get: function() { ops.gets++; return Promise.resolve({ exists: !!store[id], data: function() { return JSON.parse(JSON.stringify(store[id])); } }); },
                    update: function(p, val) {
                        ops.updates.push({ id: id, path: p, val: val, keys: Object.keys(arguments).length });
                        if (opts.reject) return Promise.reject(Object.assign(new Error('denied'), { code: opts.reject }));
                        applyUpdate(id, p, val);
                        return Promise.resolve();
                    },
                };
            } };
        },
    };
    const sandbox = {
        document: { getElementById: function(id) { return els[id] || null; }, createElement: function() { return H.makeEl(''); } },
        console: { log: function() {}, warn: function() {}, error: function() {} },
        setTimeout: function(fn) { if (typeof fn === 'function') fn(); return 0; },
        auth: opts.signedOut ? { currentUser: null } : { currentUser: { uid: opts.uid || 'me' } },
        db: db,
        CHAT_COLLECTION: 'global_chat',
        CHAT_INITIAL_SHOW: 50,
        _chatUsers: {},
        IMG_REGEX: /^https:\/\/x\.invalid\//,
        bqSkipAnnouncement: function() { return false; },
        timeAgo: function() { return 'now'; },
        formatChatText: function(s) { return s; },
        isOfficialUpdatesSender: function() { return false; },
        officialChatBodyMarkup: function() { return ''; },
        attachOfficialChatCtas: function() {},
        attachFavorHashCtas: function() {},
        _factionNameStyle: function() { return ''; },
        showToast: function(t) { toasts.push(t); },
        firebase: { firestore: { FieldValue: FV, FieldPath: opts.noFieldPath ? undefined : FieldPath } },
        localStorage: { getItem: function(k) { return storage[k] || null; }, setItem: function(k, v) { storage[k] = String(v); } },
        showReactPicker: function() {}, showUserProfile: function() {}, editChatMsg: function() {}, pinChatMessage: function() {}, deleteChatMsg: function() {}, showTipOverlay: function() {},
    };
    sandbox.window = sandbox;
    sandbox._isAdminClaim = false;
    vm.createContext(sandbox);
    const code = [
        H.sliceFunction(SRC, 'function esc('),
        H.sliceBetween(SRC, 'var GC_ID_RE =', 'window._gcBindActions = gcBindActions;'),
        // renderChatMessages masks message text through _gcSeedMask (seed phrase guard).
        H.sliceFunction(SRC, 'function _gcSeedMask('),
        H.sliceBetween(SRC, '// ---- Chat scroll helpers: keep', '// ---- Chat scroll helpers end ----'),
        H.sliceFunction(SRC, 'function renderChatMessages('),
        H.sliceBetween(SRC, '// Reaction helpers:', '// ---- GIF Picker ----'),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'global-chat.js' });
    // What the chat listener would hand to renderChatMessages.
    function snapshotMsgs() { return Object.keys(store).map(function(id) { const d = JSON.parse(JSON.stringify(store[id])); d._id = id; return d; }); }
    sandbox.renderChatMessages(snapshotMsgs());
    return { win: sandbox, els: els, toasts: toasts, ops: ops, store: store, storage: storage, FieldPath: FieldPath, html: function() { return els.globalChatMessages.innerHTML; }, rerender: function() { sandbox.renderChatMessages(snapshotMsgs()); } };
}
const flush = function() { return new Promise(function(r) { setImmediate(r); }); };
function chipFor(html, id, emoji) {
    return H.readTags(html).find(function(x) { return x.attrs['data-gc-action'] === 'react' && x.attrs['data-id'] === id && x.attrs['data-emoji'] === emoji; });
}

test('adding a reaction paints before any server call and never reads the doc', function() {
    const t = load();
    assert.ok(!chipFor(t.html(), 'm2', '🎉'));
    t.win.toggleReaction('m2', '🎉');
    // Synchronous: the chip is on screen and the write was queued, nothing awaited yet.
    assert.ok(chipFor(t.html(), 'm2', '🎉'), 'chip painted at once');
    assert.strictEqual(t.ops.gets, 0, 'no pre-read');
    assert.strictEqual(t.ops.updates.length, 1);
    assert.strictEqual(t.storage.btc_chat_reactions, '1');
});

test('the write is one field path with arrayUnion, not the whole reactions map', async function() {
    const t = load();
    t.win.toggleReaction('m2', '🎉');
    await flush();
    const u = t.ops.updates[0];
    assert.ok(u.path instanceof t.FieldPath);
    assert.deepStrictEqual(u.path.segs, ['reactions', '🎉']);
    assert.deepStrictEqual(u.val, { op: 'union', v: 'me' });
    assert.deepStrictEqual(t.store.m2.reactions, { '🎉': ['me'] });
});

test('tapping a chip I already used removes only me with arrayRemove', async function() {
    const t = load();
    t.store.m1.reactions['👍'].push('me');
    t.rerender();
    assert.ok(/border:1px solid var\(--accent/.test(t.html()) || chipFor(t.html(), 'm1', '👍'));
    t.win.toggleReaction('m1', '👍');
    assert.deepStrictEqual(t.ops.updates[0].val, { op: 'remove', v: 'me' });
    await flush();
    assert.deepStrictEqual(t.store.m1.reactions['👍'], ['u2']);
    assert.ok(chipFor(t.html(), 'm1', '👍'), 'other user keeps the chip');
    assert.strictEqual(t.storage.btc_chat_reactions, undefined, 'removing does not bump the counter');
});

test('removing the last user of an emoji writes arrayRemove, then the transaction drops the empty key', async function() {
    const t = load();
    assert.ok(chipFor(t.html(), 'm3', '🔥'));
    t.win.toggleReaction('m3', '🔥');
    assert.ok(!chipFor(t.html(), 'm3', '🔥'), 'chip gone at once');
    assert.deepStrictEqual(t.ops.updates[0].val, { op: 'remove', v: 'me' });
    await flush(); await flush(); await flush();
    assert.deepStrictEqual(t.store.m3.reactions, {});
    assert.strictEqual(t.ops.transactions, 1);
});

test('screen shows only me but the stored doc also has another user: my removal keeps theirs', async function() {
    const t = load();
    // m3 on screen has only me on the fire emoji.
    assert.deepStrictEqual(t.win._chatAllMsgs.find(function(m) { return m._id === 'm3'; }).reactions['🔥'], ['me']);
    // Someone else added the same emoji after the screen last updated.
    t.store.m3.reactions['🔥'] = ['me', 'u7'];
    t.win.toggleReaction('m3', '🔥');
    assert.deepStrictEqual(t.ops.updates[0].val, { op: 'remove', v: 'me' }, 'removal is arrayRemove, never a key delete');
    await flush(); await flush(); await flush();
    assert.deepStrictEqual(t.store.m3.reactions['🔥'], ['u7'], 'the other user survives');
    assert.ok(!(t.ops.txUpdates || []).some(function(u) { return u.val.op === 'delete'; }));
});

test('a removal never sends a key delete in its own write', function() {
    const fn = H.sliceBetween(SRC, 'window.toggleReaction = function', '// ---- GIF Picker ----');
    assert.ok(fn.indexOf('FV.delete()') === -1);
    const clean = H.sliceFunction(SRC, 'function _gcCleanEmptyReaction(');
    assert.ok(clean.indexOf('runTransaction') !== -1);
    assert.ok(clean.indexOf('r[emoji].length !== 0') !== -1);
});

test('two people reacting at once do not overwrite each other', async function() {
    const a = load();
    const b = load({ store: a.store, uid: 'u9' });
    // Both screens still show the old state, both react to the same message and emoji.
    a.win.toggleReaction('m2', '🎉');
    b.win.toggleReaction('m2', '🎉');
    await flush();
    assert.deepStrictEqual(a.store.m2.reactions['🎉'].sort(), ['me', 'u9']);
    // And one reacting while the other removes an older reaction on the same doc.
    b.win.toggleReaction('m1', '👍');
    a.win.toggleReaction('m1', '❤️');
    await flush();
    assert.deepStrictEqual(a.store.m1.reactions['👍'].sort(), ['u2', 'u9']);
    assert.deepStrictEqual(a.store.m1.reactions['❤️'], ['me']);
});

test('a failed write undoes the paint and keeps the failure toast', async function() {
    const t = load({ reject: 'permission-denied' });
    t.win.toggleReaction('m2', '🎉');
    assert.ok(chipFor(t.html(), 'm2', '🎉'));
    await flush();
    assert.ok(!chipFor(t.html(), 'm2', '🎉'), 'paint reverted');
    assert.strictEqual(t.toasts.length, 1);
    assert.ok(/Reaction failed/.test(t.toasts[0]));
});

test('a failed remove puts my reaction back', async function() {
    const t = load({ reject: 'unavailable' });
    t.win.toggleReaction('m3', '🔥');
    assert.ok(!chipFor(t.html(), 'm3', '🔥'));
    await flush();
    assert.ok(chipFor(t.html(), 'm3', '🔥'), 'chip restored');
    assert.strictEqual(t.toasts.length, 1);
});

test('a deleted message does not toast, it just undoes the paint', async function() {
    const t = load({ reject: 'not-found' });
    t.win.toggleReaction('m2', '🎉');
    await flush();
    assert.ok(!chipFor(t.html(), 'm2', '🎉'));
    assert.strictEqual(t.toasts.length, 0);
});

test('the listener echo after the write renders once with the same chip and no duplicate', async function() {
    const t = load();
    t.win.toggleReaction('m2', '🎉');
    await flush();
    const before = t.html();
    t.rerender(); // the snapshot the listener delivers
    const after = t.html();
    const count = function(h) { return H.readTags(h).filter(function(x) { return x.attrs['data-gc-action'] === 'react' && x.attrs['data-id'] === 'm2'; }).length; };
    assert.strictEqual(count(before), 1);
    assert.strictEqual(count(after), 1);
    assert.strictEqual(before, after);
});

test('signed out and bad emoji never write', function() {
    const out = load({ signedOut: true });
    out.win.toggleReaction('m2', '🎉');
    assert.strictEqual(out.ops.updates.length, 0);
    assert.ok(/Sign in/.test(out.toasts[0]));
    const t = load();
    ['', '<b>', 'a"b', 'x'.repeat(11), "o'k", 'a;b'].forEach(function(e) { t.win.toggleReaction('m2', e); });
    assert.strictEqual(t.ops.updates.length, 0);
    assert.strictEqual(t.ops.gets, 0);
});

test('an emoji key with a dot stays one path segment', async function() {
    const t = load();
    t.win.toggleReaction('m2', 'a.b');
    await flush();
    assert.deepStrictEqual(t.ops.updates[0].path.segs, ['reactions', 'a.b']);
});

test('without FieldPath the dotted form is used and unsafe keys are refused', function() {
    const t = load({ noFieldPath: true });
    t.win.toggleReaction('m2', '🎉');
    assert.strictEqual(t.ops.updates[0].path, 'reactions.🎉');
    t.win.toggleReaction('m2', 'a.b');
    assert.strictEqual(t.ops.updates.length, 1);
});

test('a message not in memory is read once, then written with the same one-entry shape', async function() {
    const t = load();
    t.store.zz = { uid: 'other', name: 'Zed', text: 'old', reactions: { '❤️': ['u5'] } };
    t.win.toggleReaction('zz', '❤️');
    await flush();
    assert.strictEqual(t.ops.gets, 1);
    assert.deepStrictEqual(t.ops.updates[0].val, { op: 'union', v: 'me' });
    assert.deepStrictEqual(t.store.zz.reactions['❤️'].sort(), ['me', 'u5']);
});

test('source: no whole-map write, sign-in check, validation and counter are kept', function() {
    const fn = H.sliceBetween(SRC, 'window.toggleReaction = function', '// ---- GIF Picker ----');
    assert.ok(!/ref\.update\(\s*\{\s*reactions/.test(fn), 'no whole map write');
    assert.ok(fn.indexOf('arrayUnion') !== -1 && fn.indexOf('arrayRemove') !== -1);
    assert.ok(fn.indexOf("showToast('Sign in to react!')") !== -1);
    assert.ok(fn.indexOf('/[<>"\'\\\\&;(){}]/.test(emoji)') !== -1);
    assert.ok(fn.indexOf('btc_chat_reactions') !== -1);
    assert.ok(fn.indexOf('Reaction failed') !== -1);
    // The first statement after the memory lookup is the write path, not a read.
    assert.ok(fn.indexOf('_gcReactMsg(msgId)') < fn.indexOf('ref.get()'));
});

test('rules still accept this write shape: only reactions changes, a map, at most 20 keys, not anonymous', function() {
    const i = RULES.indexOf('match /global_chat/{msgId}');
    const block = RULES.slice(i, RULES.indexOf('match /', i + 20));
    assert.ok(block.indexOf("affectedKeys().hasOnly(['reactions'])") !== -1);
    assert.ok(block.indexOf('request.resource.data.reactions is map') !== -1);
    assert.ok(block.indexOf('request.resource.data.reactions.size() <= 20') !== -1);
    assert.ok(block.indexOf("sign_in_provider.matches('anonymous')") !== -1);
    // A single dotted-field update leaves only the top level key reactions affected.
    const t = load();
    return (async function() {
        t.win.toggleReaction('m3', '🔥');
        t.win.toggleReaction('m2', '🎉');
        await flush();
        Object.keys(t.store).forEach(function(id) {
            const r = t.store[id].reactions || {};
            assert.ok(Object.keys(r).length <= 20);
            Object.keys(r).forEach(function(k) { assert.ok(r[k].length > 0, 'no empty arrays left behind'); });
        });
    })();
});

run();
