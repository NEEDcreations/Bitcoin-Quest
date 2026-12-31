// DMs for Nostr (nostr:<pubkey>) and Lightning (ln:<key>) accounts.
// Their uids contain ':', and the Nov 19 DM id check rejected ':' and capped
// conversation ids at 128 chars, so openDM/showDMWindow returned silently.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const SRC = H.read('messaging.js');
const NOSTR_A = 'nostr:' + 'a'.repeat(64);
const NOSTR_B = 'nostr:' + 'b'.repeat(64);
const LN = 'ln:' + 'c'.repeat(125);
const FB = 'viewer1';

function load(myUid) {
    const appended = [];
    const document = {
        body: { appendChild: function(el) { appended.push(el); return el; } },
        getElementById: function() { return null; },
        createElement: function() {
            const holder = H.makeEl('');
            Object.defineProperty(holder, 'firstChild', { get: function() { const e = H.makeEl('child'); e.html = holder.innerHTML; return e; } });
            return holder;
        },
    };
    const sandbox = {
        document: document,
        console: { log: function() {}, error: function() {}, warn: function() {} },
        setTimeout: function() { return 0; },
        auth: { currentUser: { uid: myUid, isAnonymous: false } },
        db: { collection: function() { return { doc: function() { return { get: function() { return { then: function() { return { catch: function() {} }; } }; } }; } }; } },
        escapeHtml: function(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); },
        MSG_CONFIG: { maxMsgLength: 500, maxNewConvosPerDay: 10 },
        currentUser: { username: 'viewer' },
        _canAccountDM: function() { return { ok: true }; },
        isUserBlocked: function() { return false; },
        _canStartNewConvo: function() { return true; },
        getConversationId: function(a, b) { return a < b ? a + '_' + b : b + '_' + a; },
        loadDMMessages: function() {},
        showToast: function() {},
        bqLoadPresence: function() {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const code = [
        H.sliceBetween(SRC, 'var DM_ID_RE =', 'window._dmIdOk = dmIdOk;'),
        H.sliceFunction(SRC, 'function dmActionTarget('),
        H.sliceFunction(SRC, 'window.openDM = function('),
        H.sliceFunction(SRC, 'function dmBindWindow('),
        H.sliceFunction(SRC, 'function showDMWindow('),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'messaging.js' });
    return { win: sandbox, appended: appended };
}

function opens(myUid, otherUid) {
    const t = load(myUid);
    t.win.openDM(otherUid, 'Ada');
    return t.appended.length === 1;
}

test('a Nostr account can open a DM with a regular account', function() {
    assert.ok(opens(NOSTR_A, FB));
});
test('a regular account can open a DM with a Nostr account', function() {
    assert.ok(opens(FB, NOSTR_A));
});
test('two Nostr accounts can DM (conversation id longer than 128)', function() {
    assert.ok((NOSTR_A + '_' + NOSTR_B).length > 128);
    assert.ok(opens(NOSTR_A, NOSTR_B));
});
test('a Lightning account with a long ln: uid can DM', function() {
    assert.ok(opens(LN, FB));
    assert.ok(opens(FB, LN));
});
test('regular accounts still open DMs', function() {
    assert.ok(opens(FB, 'userB2'));
});
test('markup-breaking ids still never open a DM window', function() {
    H.ODD_IDS.forEach(function(id) { assert.strictEqual(opens(FB, id), false, id); });
    ['nostr:abc/def', 'nostr:a b', 'ln:x?y', 'nostr:' + 'a'.repeat(130)].forEach(function(id) {
        assert.strictEqual(opens(FB, id), false, id);
    });
});
test('bundle carries the same DM id check as messaging.js', function() {
    const B = H.read('bundle.src.js');
    assert.ok(B.includes('var DM_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;'));
    assert.ok(B.includes("!dmConvoIdOk(String(convoId || ''))"));
});

run();
