// Chat keeps your place. Someone reading older messages is not moved when a new message,
// a reaction, an earlier page or a late picture changes the list.
// Runs the real renderChatMessages, live window and load-earlier code on a small layout model.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');
const { test, run } = H.runner();
const SRC = H.read('global-chat.js');

const ROW = 60, VIEW = 300;
function chatEl(heights) {
    const el = H.makeEl('globalChatMessages');
    let html = '', top = 0, rows = [];
    const rowH = (id) => heights[id] || ROW;
    const total = () => rows.reduce((n, id) => n + rowH(id), 0);
    const clamp = (v) => Math.max(0, Math.min(v, Math.max(0, total() - VIEW)));
    function rowEl(id) {
        return {
            getAttribute: () => id, firstElementChild: null,
            getBoundingClientRect: () => {
                let y = 0;
                for (const r of rows) { if (r === id) break; y += rowH(r); }
                return { top: y - top, bottom: y - top + rowH(id) };
            },
        };
    }
    Object.defineProperties(el, {
        innerHTML: { get: () => html, set: (v) => { html = v; rows = H.readTags(v).filter((t) => t.attrs['data-msg-id']).map((t) => t.attrs['data-msg-id']); top = 0; } },
        scrollTop: { get: () => top, set: (v) => { top = clamp(v); } },
        scrollHeight: { get: () => Math.max(total(), VIEW) },
        clientHeight: { get: () => VIEW },
    });
    el.getBoundingClientRect = () => ({ top: 0, bottom: VIEW });
    el.querySelectorAll = (sel) => sel === '[data-msg-id]' ? rows.map(rowEl) : [];
    el.querySelector = (sel) => { const m = /data-msg-id="([^"]+)"/.exec(sel); return m && rows.includes(m[1]) ? rowEl(m[1]) : null; };
    el.rows = () => rows.slice();
    el.onScreen = (id) => { const r = el.querySelector('[data-msg-id="' + id + '"]'); return r && r.getBoundingClientRect().top; };
    el.atBottom = () => top === clamp(1e9);
    return el;
}
const msg = (n, uid) => ({ _id: 'm' + n, uid: uid || 'other', name: 'Bea', text: 'hi ' + n, ts: { toMillis: () => n * 1000 } });
const range = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push(msg(i)); return o; };

function load() {
    const heights = {};
    const els = { globalChatMessages: chatEl(heights), chatNewMsgPill: H.makeEl('chatNewMsgPill') };
    const el = els.globalChatMessages;
    const timers = [];
    let page = [];
    let onPage = null;
    const q = { orderBy: () => q, endBefore: () => q, limitToLast: () => q, get: () => { const p = page.shift() || []; if (onPage) { const f = onPage; onPage = null; f(); } return Promise.resolve({ forEach: (f) => p.forEach((m) => f({ id: m._id, data: () => Object.assign({}, m) })) }); } };
    const sb = {
        document: { getElementById: (id) => els[id] || null, createElement: () => H.makeEl('') },
        console: console, requestAnimationFrame: (f) => { f(); }, setTimeout: (f) => { timers.push(f); return 0; },
        auth: { currentUser: { uid: 'me' } }, db: { collection: () => q },
        CHAT_COLLECTION: 'c', CHAT_INITIAL_SHOW: 20, CHAT_LOAD_MORE_COUNT: 20, _chatUsers: {}, IMG_REGEX: /^$/,
        bqSkipAnnouncement: () => false, timeAgo: () => 'now', formatChatText: (s) => s,
        isOfficialUpdatesSender: () => false, officialChatBodyMarkup: () => '', attachOfficialChatCtas: () => {}, attachFavorHashCtas: () => {},
        _factionNameStyle: () => '', showToast: () => {}, localStorage: { getItem: () => null, setItem: () => {} },
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext([
        H.sliceFunction(SRC, 'function esc('),
        H.sliceBetween(SRC, 'var GC_ID_RE =', 'window._gcBindActions = gcBindActions;'),
        H.sliceFunction(SRC, 'function _gcSeedMask('),
        H.sliceFunction(SRC, 'function _gcFindMsgRow('),
        H.sliceBetween(SRC, '// ---- Chat scroll helpers: keep', '// ---- Chat scroll helpers end ----'),
        H.sliceFunction(SRC, 'function renderChatMessages('),
        H.sliceFunction(SRC, 'window.loadEarlierMessages = function('),
    ].join('\n'), sb);
    const fire = (type) => (el.listeners[type] || []).forEach((f) => f({}));
    return {
        sb, el, heights, pill: els.chatNewMsgPill, pages: (p) => { page = p; }, duringPage: (f) => { onPage = f; },
        live: (m, fresh) => sb.chatApplyLiveWindow(m, !!fresh),
        scrollTo: (y) => { el.scrollTop = y; el._loadingMore = true; fire('scroll'); },
        media: () => fire('load'), timers: () => { while (timers.length) timers.shift()(); },
    };
}

test('opens at the newest message, and again once the panel has settled', () => {
    const t = load();
    t.live(range(1, 20), true);
    assert.ok(t.el.atBottom());
    t.el.scrollTop = 0; // hidden panel lost its position, no reader scroll
    t.timers();
    assert.ok(t.el.atBottom());
});

test('a new message does not move someone reading higher up, and the button counts it', () => {
    const t = load();
    t.live(range(1, 20), true); t.scrollTo(300);
    const before = t.el.onScreen('m7');
    t.live(range(2, 21));
    assert.strictEqual(t.el.onScreen('m7'), before);
    assert.strictEqual(t.pill.textContent, 'New message ↓');
    t.live(range(3, 22));
    assert.strictEqual(t.el.onScreen('m7'), before);
    assert.strictEqual(t.pill.textContent, '2 new messages ↓');
    assert.strictEqual(t.pill.style.display, 'block');
    t.sb._jumpToLatestChatMsgs();
    assert.ok(t.el.atBottom());
    assert.strictEqual(t.pill.style.display, 'none');
});

test('at the bottom, new messages keep showing', () => {
    const t = load();
    t.live(range(1, 20), true); t.scrollTo(1e9);
    t.live(range(2, 21));
    assert.ok(t.el.atBottom());
    assert.strictEqual(t.el.rows().length, 20);
});

test('loaded history survives a new message, and the same message stays on screen', async () => {
    const t = load();
    t.live(range(21, 40), true); t.scrollTo(60);
    const before = t.el.onScreen('m23');
    t.pages([range(1, 20)]);
    await t.sb.loadEarlierMessages();
    assert.strictEqual(t.el.rows().length, 40);
    assert.strictEqual(t.el.onScreen('m23'), before);
    t.live(range(22, 41));
    assert.strictEqual(t.el.rows().length, 41);
    assert.strictEqual(t.el.rows()[0], 'm1');
    assert.strictEqual(t.el.onScreen('m23'), before);
});

test('a message landing while a page loads leaves no hole', async () => {
    const t = load();
    t.live(range(21, 40), true); t.scrollTo(60);
    t.pages([range(1, 20), range(2, 21)]);
    t.duringPage(() => t.live(range(22, 41)));
    await t.sb.loadEarlierMessages();
    assert.deepStrictEqual(t.el.rows(), range(2, 41).map((m) => m._id));
});

test('sending a message goes to the bottom, and it stays last before it has a server time', () => {
    const t = load();
    t.live(range(1, 20), true); t.scrollTo(120);
    t.live(range(2, 20).concat({ _id: 'mine', uid: 'me', name: 'Me', text: 'yo', ts: null }));
    assert.ok(t.el.atBottom());
    assert.strictEqual(t.el.rows().pop(), 'mine');
});

test('a failed send and a deleted message leave the list', () => {
    const t = load();
    const ex = range(1, 5).concat({ _id: 'ghost', ts: null });
    const out = t.sb.chatMergeLiveSnapshot(ex, [msg(2), msg(4), msg(5)]);
    assert.strictEqual(out.msgs.map((m) => m._id).join(), 'm1,m2,m4,m5');
});

test('after a long disconnect the list restarts at the live window instead of hiding a gap', async () => {
    const t = load();
    t.live(range(21, 40), true); t.scrollTo(60);
    t.pages([range(1, 20)]);
    await t.sb.loadEarlierMessages();
    t.sb._chatReachedBeginning = true;
    t.live(range(101, 120));
    assert.deepStrictEqual(t.el.rows(), range(101, 120).map((m) => m._id));
    assert.strictEqual(t.sb._chatReachedBeginning, false);
});

test('a picture that loads late does not move the reader, and the bottom stays the bottom', () => {
    const t = load();
    t.live(range(1, 20), true); t.scrollTo(300);
    t.live(range(2, 21));
    const before = t.el.onScreen('m7');
    t.heights.m3 = 240; t.media();
    assert.strictEqual(t.el.onScreen('m7'), before);
    t.scrollTo(1e9); t.heights.m21 = 240; t.media();
    assert.ok(t.el.atBottom());
});

test('both chat screens have the button, and both live queries use the merge', () => {
    assert.strictEqual(SRC.split('_chatNewMsgPillHtml() +').length - 1, 2);
    const l = H.sliceFunction(SRC, 'function startChatListener(');
    assert.strictEqual(l.split('chatApplyLiveWindow(msgs, fresh)').length - 1, 2);
    assert.ok(!l.includes('renderChatMessages('));
});

run();
