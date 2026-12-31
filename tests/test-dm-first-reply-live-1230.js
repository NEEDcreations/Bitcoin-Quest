// Brand-new DM: initial messages onSnapshot errors on permissions before the
// conversation doc exists. Verify the error clears _dmUnsubscribe, first send
// re-attaches a single live listener, and the first reply renders live without
// reopening the window (including fast-send race and existing-convo non-resub).
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const _tests = [];
function test(name, fn) { _tests.push({ name: name, fn: fn }); }
async function run() {
    let passed = 0, failed = 0;
    for (const t of _tests) {
        try {
            await t.fn();
            console.log('✅ ' + t.name);
            passed++;
        } catch (err) {
            console.log('❌ ' + t.name + ': ' + (err && err.stack ? err.stack : err));
            failed++;
        }
    }
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}
const SRC = H.read('messaging.js');

function makeHarness(opts) {
    opts = opts || {};
    let convoExists = !!opts.convoExists;
    const messages = [];
    const listeners = [];
    let unsubCount = 0;

    const dmMessages = {
        innerHTML: '',
        scrollTop: 0,
        scrollHeight: 100,
        children: [],
        querySelector: function(sel) {
            if (sel === '[data-optimistic]') {
                return this.innerHTML.indexOf('data-optimistic') !== -1 ? { remove: function() {} } : null;
            }
            return null;
        },
    };
    const dmInput = { value: '' };
    const dmWindow = { remove: function() { windowRemoved = true; } };
    let windowRemoved = false;

    const document = {
        getElementById: function(id) {
            if (id === 'dmMessages') return windowRemoved ? null : dmMessages;
            if (id === 'dmInput') return dmInput;
            if (id === 'dmWindow') return windowRemoved ? null : dmWindow;
            return null;
        },
    };

    function makeSnap() {
        return {
            empty: messages.length === 0,
            forEach: function(fn) {
                messages.forEach(function(m, i) {
                    fn({ id: 'm' + i, data: function() { return m; } });
                });
            },
        };
    }

    function emitToActiveListeners() {
        listeners.forEach(function(l) {
            if (!l.active) return;
            l.onNext(makeSnap());
        });
    }

    const convoRef = {
        update: function() {
            if (!convoExists) {
                const err = new Error('NOT_FOUND');
                err.code = 'not-found';
                return Promise.reject(err);
            }
            return Promise.resolve();
        },
        set: function() {
            convoExists = true;
            return Promise.resolve();
        },
        collection: function(sub) {
            assert.strictEqual(sub, 'messages');
            return {
                orderBy: function() { return this; },
                limit: function() { return this; },
                onSnapshot: function(onNext, onError) {
                    const entry = {
                        active: true,
                        onNext: onNext,
                        onError: onError,
                        unsub: function() {
                            if (entry.active) {
                                entry.active = false;
                                unsubCount++;
                            }
                        },
                    };
                    listeners.push(entry);
                    if (convoExists) {
                        if (!opts.deferInitialSnapshot) {
                            onNext(makeSnap());
                        }
                    } else if (!opts.deferInitialError) {
                        entry.active = false;
                        const err = new Error('Missing or insufficient permissions');
                        err.code = 'permission-denied';
                        onError(err);
                    }
                    return entry.unsub;
                },
                add: function(data) {
                    messages.push(Object.assign({}, data, { createdAt: new Date() }));
                    emitToActiveListeners();
                    return Promise.resolve({ id: 'm' + (messages.length - 1) });
                },
            };
        },
    };

    const sandbox = {
        document: document,
        console: { log: function() {}, error: function() {}, warn: function() {} },
        localStorage: { _m: {}, getItem: function(k) { return this._m[k] || null; }, setItem: function(k, v) { this._m[k] = String(v); } },
        setTimeout: function() { return 0; },
        auth: { currentUser: { uid: 'alice', isAnonymous: false } },
        currentUser: { username: 'Alice' },
        firebase: { firestore: { FieldValue: { serverTimestamp: function() { return new Date(); }, increment: function(n) { return n; } } } },
        db: { collection: function(c) { assert.strictEqual(c, 'dm_conversations'); return { doc: function() { return convoRef; } }; } },
        MSG_CONFIG: { maxConvoHistory: 50, maxMsgLength: 500 },
        sanitizeMessage: function(s) { return String(s || ''); },
        escapeHtml: function(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
        linkifyText: function(s) { return s; },
        containsScamPattern: function() { return false; },
        containsSuspiciousLink: function() { return false; },
        _isDuplicateMessage: function() { return false; },
        containsBlockedContent: function() { return false; },
        containsSuspiciousLink: function() { return false; },
        checkRateLimit: function() { return true; },
        _msgSentTimestamps: [],
        _logNewConvo: function() {},
        containsPII: function() { return false; },
        isUserBlocked: function() { return false; },
        _canAccountDM: function() { return { ok: true }; },
        _canSendMessage: function() { return { allowed: true }; },
        _recordMessageSent: function() {},
        _recordNewConvo: function() {},
        markDMRead: function() {},
        showToast: function() {},
        sendNotification: function() {},
        DM_IMG_BOX: '',
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const code = [
        H.sliceFunction(SRC, 'window.closeDM = function('),
        H.sliceFunction(SRC, 'function loadDMMessages('),
        H.sliceFunction(SRC, 'window.sendDM = function('),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'messaging.js' });

    return {
        win: sandbox,
        dmMessages: dmMessages,
        dmInput: dmInput,
        listeners: listeners,
        getUnsubCount: function() { return unsubCount; },
        pushIncomingReply: function(text) {
            messages.push({ senderUid: 'bob', senderName: 'Bob', text: text, createdAt: new Date() });
            emitToActiveListeners();
        },
        flush: function() {
            return new Promise(function(r) { setImmediate(function() { setImmediate(r); }); });
        },
    };
}

test('new DM: error clears _dmUnsubscribe, first send re-attaches, first reply renders live', async function() {
    const h = makeHarness({ convoExists: false });
    h.win.loadDMMessages('alice_bob', 'alice', 'bob', 'Bob');
    assert.strictEqual(h.win._dmUnsubscribe, null, 'error callback must clear _dmUnsubscribe');
    assert.strictEqual(h.listeners.length, 1);

    h.dmInput.value = 'hello bob';
    h.win.sendDM('alice_bob', 'bob', 'Bob');
    await h.flush();

    assert.strictEqual(h.listeners.length, 2, 'must re-attach listener after creating convo');
    assert.strictEqual(h.listeners.filter(function(l) { return l.active; }).length, 1, 'exactly one active listener');
    assert.ok(h.dmMessages.innerHTML.includes('hello bob'));

    // Recipient replies while sender window stays open
    h.pushIncomingReply('hey alice first reply');
    assert.ok(h.dmMessages.innerHTML.includes('hey alice first reply'), 'first reply must appear live');

    // Second send in now-existing convo must NOT re-subscribe
    h.dmInput.value = 'second msg';
    h.win.sendDM('alice_bob', 'bob', 'Bob');
    await h.flush();
    assert.strictEqual(h.listeners.length, 2, 'must not re-subscribe once convo exists');
    assert.strictEqual(h.listeners.filter(function(l) { return l.active; }).length, 1);
});

test('new DM fast-send race: send completes before initial error fires, stale error ignored, no double listener', async function() {
    const h = makeHarness({ convoExists: false, deferInitialError: true });
    h.win.loadDMMessages('alice_bob', 'alice', 'bob', 'Bob');
    assert.strictEqual(typeof h.win._dmUnsubscribe, 'function', 'initial listener still pending');
    assert.strictEqual(h.listeners.length, 1);

    // Send before initial permission-denied error arrives
    h.dmInput.value = 'fast hello';
    h.win.sendDM('alice_bob', 'bob', 'Bob');
    await h.flush();

    assert.strictEqual(h.listeners.length, 2, 'convoCreated must trigger re-attach');
    assert.strictEqual(h.listeners[0].active, false, 'stale listener must be unsubscribed');
    assert.strictEqual(h.listeners[1].active, true, 'new listener must be active');
    assert.strictEqual(h.getUnsubCount(), 1, 'old listener unsubscribed once');

    // Late permission-denied arrives on stale listener #0 — must be ignored
    h.listeners[0].onError({ code: 'permission-denied' });
    assert.strictEqual(typeof h.win._dmUnsubscribe, 'function', 'stale error must not clear active _dmUnsubscribe');
    assert.ok(h.dmMessages.innerHTML.includes('fast hello'), 'stale error must not wipe messages');

    // First reply still arrives live
    h.pushIncomingReply('live reply after race');
    assert.ok(h.dmMessages.innerHTML.includes('live reply after race'));
});

test('existing DM: send does not re-subscribe or duplicate listeners', async function() {
    const h = makeHarness({ convoExists: true });
    h.win.loadDMMessages('alice_bob', 'alice', 'bob', 'Bob');
    assert.strictEqual(h.listeners.length, 1);
    assert.strictEqual(h.listeners[0].active, true);

    h.dmInput.value = 'existing convo msg';
    h.win.sendDM('alice_bob', 'bob', 'Bob');
    await h.flush();

    assert.strictEqual(h.listeners.length, 1, 'existing convo must keep its single listener');
    assert.strictEqual(h.listeners[0].active, true);
    assert.ok(h.dmMessages.innerHTML.includes('existing convo msg'));
});

test('index.html and 404.html stay byte-identical with unscoped mobile DM composer CSS', function() {
    const idx = H.read('index.html');
    const f04 = H.read('404.html');
    assert.strictEqual(idx, f04, 'index.html and 404.html must be byte-identical');
    assert.ok(idx.includes('#dmWindow > div > div:has(> #dmInput)'), 'composer CSS must apply to all DMs');
    assert.ok(idx.includes('#dmWindow #dmInput'), 'input CSS must apply to all DMs');
    assert.ok(idx.includes('overflow-x: clip !important;'), 'DM panel must clip horizontal overflow');
    assert.ok(!idx.includes('#dmWindow > div:has(> .buddy-dm-banner) > div:has(> #dmInput)'), 'buddy-only composer scope must be dropped');
});

test('bundle.src.js carries the DM listener re-attach fix', function() {
    const B = H.read('bundle.src.js');
    assert.ok(B.includes('window._dmListenSeq'));
    assert.ok(B.includes('(!window._dmUnsubscribe || convoCreated)'));
});

run();
