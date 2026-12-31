
// Kids accounts do not see Telegram-mirrored images in Global Chat (Phil, Dec 30).
// Runs the real renderChatMessages from global-chat.js in a vm sandbox.
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const SRC = H.read('global-chat.js');

const TG_IMG = 'https://us-central1-bitcoin-education-archive.cloudfunctions.net/handleTelegramWebhook/media/abc123.jpg?t=0123456789abcdef';
const TG_MP4 = 'https://us-central1-bitcoin-education-archive.cloudfunctions.net/handleTelegramWebhook/media/anim456.mp4?t=0123456789abcdef';
const APP_IMG = 'https://firebasestorage.googleapis.com/v0/b/x/o/chat-images%2Fa.jpg?alt=media';

function flush() { return new Promise(function(r) { setImmediate(r); }); }

// profile: object returned for users/{uid}; 'fail' rejects; 'missing' means no doc.
function load(opts) {
    opts = opts || {};
    const els = {};
    const reads = [];
    const document = {
        getElementById: function(id) {
            if (id === 'chatPinnedBanner') return null;
            if (!els[id] && id === 'globalChatMessages') els[id] = H.makeEl(id);
            return els[id] || null;
        },
        createElement: function() { return H.makeEl(''); },
    };
    const sandbox = {
        document: document,
        console: console,
        setTimeout: function(fn) { if (typeof fn === 'function') fn(); return 0; },
        auth: { currentUser: opts.auth === undefined ? { uid: 'viewer1', isAnonymous: false } : opts.auth },
        currentUser: opts.currentUser,
        CHAT_INITIAL_SHOW: 50,
        _chatUsers: {},
        IMG_REGEX: /https?:\/\/[^\s<]+\.(?:gif|png|jpg|jpeg|webp)(\?[^\s<]*)?/i,
        bqSkipAnnouncement: function() { return false; },
        timeAgo: function() { return 'now'; },
        // Same inline-image behavior as the real formatChatText.
        formatChatText: function(s) {
            return String(s).replace(/(https?:\/\/[^\s<]+\.(?:gif|png|jpg|jpeg|webp)(?:\?[^\s<]*)?)/gi, function(url) {
                return '<a href="' + url + '"><img src="' + url + '"></a>';
            });
        },
    };
    if (opts.profile !== undefined) {
        sandbox.db = {
            collection: function(c) {
                return { doc: function(id) {
                    return { get: function() {
                        reads.push(c + '/' + id);
                        if (opts.profile === 'fail') return Promise.reject(new Error('denied'));
                        if (opts.profile === 'missing') return Promise.resolve({ exists: false });
                        return Promise.resolve({ exists: true, data: function() { return opts.profile; } });
                    } };
                } };
            },
        };
    }
    sandbox.window = sandbox;
    sandbox.isOfficialUpdatesSender = function(m) { return !!m && m.uid === 'tg_broadcast'; };
    sandbox.officialChatBodyMarkup = function() { return '<div><div data-official-body></div></div>'; };
    sandbox.attachOfficialChatCtas = function() {};
    sandbox._isAdminClaim = false;
    sandbox._factionNameStyle = function() { return ''; };
    vm.createContext(sandbox);
    const code = [
        H.sliceFunction(SRC, 'function esc('),
        H.sliceBetween(SRC, 'var GC_ID_RE =', 'window._gcBindActions = gcBindActions;'),
        H.sliceFunction(SRC, 'function _gcSeedMask('),
        H.sliceFunction(SRC, 'function attachFavorHashCtas('),
        
        H.sliceFunction(SRC, 'function renderChatMessages('),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'global-chat.js' });
    return { win: sandbox, els: els, reads: reads, html: function() { return els.globalChatMessages.innerHTML; } };
}

function tgMsgs() {
    return [
        { _id: 'tg_1', uid: 'tg_555', name: 'tg user', text: 'look', source: 'telegram', imageUrl: TG_IMG },
        { _id: 'tg_2', uid: 'tg_556', name: 'tg two', text: '', source: 'telegram', gifUrl: TG_MP4 },
        { _id: 'tg_3', uid: 'tg_broadcast', name: '📢 603BTC Updates', text: 'news', source: 'telegram', imageUrl: TG_IMG },
        { _id: 'tg_4', uid: 'tg_557', name: 'tg four', text: 'see https://example.com/pic.png ok', source: 'telegram' },
        { _id: 'app_1', uid: 'user2', name: 'Bea', text: 'mine', imageUrl: APP_IMG },
        { _id: 'app_2', uid: 'user3', name: 'Cy', text: 'https://example.com/app.gif', isGif: true },
    ];
}

function assertHidden(html) {
    assert.ok(html.indexOf('handleTelegramWebhook/media/') === -1, 'telegram media link reached Kids markup');
    assert.ok(html.indexOf('<video') === -1, 'telegram video reached Kids markup');
    assert.ok(!/<(?:img|video)[^>]*example\.com\/pic\.png/.test(html), 'inline image link in Telegram text reached Kids markup');
    assert.ok(html.indexOf('[image link]') !== -1, 'inline image link was not replaced');
    assert.ok(html.indexOf('data-tg-image-hidden') !== -1, 'placeholder missing');
    assert.ok(html.indexOf('look') !== -1, 'telegram text should stay');
}
function assertShown(html) {
    assert.ok(html.indexOf(TG_IMG.replace(/&/g, '&amp;')) !== -1 || html.indexOf('handleTelegramWebhook/media/abc123.jpg') !== -1, 'telegram image missing for non-Kids');
    assert.ok(html.indexOf('<video') !== -1, 'telegram mp4 missing for non-Kids');
    assert.ok(html.indexOf('data-tg-image-hidden') === -1, 'placeholder shown to non-Kids');
}
function assertAppImagesKept(html) {
    assert.ok(html.indexOf('firebasestorage.googleapis.com') !== -1, 'app image hidden');
    assert.ok(html.indexOf('example.com/app.gif') !== -1, 'app gif hidden');
}

const KIDS_PROFILES = [
    { isMinor: true }, { under13: true }, { kids: true }, { isKids: true }, { kidsMode: true },
    { ageBand: 'under13' }, { age_band: 'minor' }, { accountType: 'kids' }, { accountType: 'family-child' },
    { classroom: true }, { familySeat: true },
];

test('each Kids flag hides Telegram images and keeps the text', async function() {
    for (const p of KIDS_PROFILES) {
        const t = load({ currentUser: { uid: 'viewer1', username: 'k' }, profile: p });
        t.win.renderChatMessages(tgMsgs());
        assertHidden(t.html());
        await flush(); await flush();
        t.win.renderChatMessages(tgMsgs());
        assertHidden(t.html());
        assertAppImagesKept(t.html());
    }
});

test('Kids flag already on currentUser hides immediately without a read', function() {
    const t = load({ currentUser: { uid: 'viewer1', isKids: true }, profile: {} });
    t.win.renderChatMessages(tgMsgs());
    assertHidden(t.html());
});

test('signed-in viewer is hidden until the profile read says not Kids, then images show', async function() {
    const t = load({ currentUser: { uid: 'viewer1', username: 'cached' }, profile: { username: 'adult', over18: true } });
    t.win.renderChatMessages(tgMsgs());
    assert.ok(t.html().indexOf('handleTelegramWebhook/media/') === -1, 'shown before the profile was known');
    await flush(); await flush();
    assertShown(t.html());
    assert.deepStrictEqual(t.reads, ['users/viewer1']);
});

test('adult viewer sees Telegram images', async function() {
    const t = load({ currentUser: { uid: 'viewer1' }, profile: { over18: true } });
    t.win.renderChatMessages(tgMsgs());
    await flush(); await flush();
    assertShown(t.html());
    assertAppImagesKept(t.html());
});

test('failed profile read keeps Telegram images hidden', async function() {
    const t = load({ currentUser: { uid: 'viewer1' }, profile: 'fail' });
    t.win.renderChatMessages(tgMsgs());
    await flush(); await flush();
    assertHidden(t.html());
});

test('signed-out visitor sees Telegram images and triggers no profile read', function() {
    const t = load({ auth: null, currentUser: null, profile: { isKids: true } });
    t.win.renderChatMessages(tgMsgs());
    assertShown(t.html());
    assert.strictEqual(t.reads.length, 0);
});

test('anonymous viewer with a Kids profile doc is hidden', async function() {
    const t = load({ auth: { uid: 'anon1', isAnonymous: true }, currentUser: { uid: 'anon1' }, profile: { kidsMode: true } });
    t.win.renderChatMessages(tgMsgs());
    await flush(); await flush();
    assertHidden(t.html());
});

test('Kids placeholder and hidden media carry no src', async function() {
    const t = load({ currentUser: { uid: 'viewer1', kids: true }, profile: {} });
    t.win.renderChatMessages(tgMsgs());
    const tags = H.readTags(t.html());
    tags.forEach(function(x) {
        if (x.attrs.src) assert.ok(String(x.attrs.src).indexOf('handleTelegramWebhook') === -1);
    });
});

run();
