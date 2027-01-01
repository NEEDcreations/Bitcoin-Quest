#!/usr/bin/env node
// DJ booth and forum reply display: stored field values are coerced or
// escaped before they reach markup.
'use strict';
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers-markup.js');

const { test, run } = H.runner();
const GC = H.read('global-chat.js');
const BE = H.read('beats.js');
const FO = H.read('forum.js');

// A value that must never become markup.
const BAD = '"><img src=x onerror=MARKBAD>';
const BAD2 = "<b onmouseover=MARKBAD>x</b>";

function hasBadMarkup(html) {
    return /<img src=x/i.test(html) || /<b onmouseover/i.test(html) || /onerror=MARKBAD/i.test(html) && !/&lt;/.test(html);
}

// ---------- global-chat.js DJ bar ----------
function loadBar() {
    const els = {};
    const document = {
        getElementById: function(id) {
            if (!els[id] && (id === 'globalChatMessages' || id === 'djNowPlaying')) els[id] = H.makeEl(id);
            return els[id] || null;
        },
        createElement: function() { return H.makeEl(''); },
    };
    const sandbox = {
        document: document,
        console: { log: function() {}, warn: function() {} },
        auth: { currentUser: { uid: 'viewer1' } },
        DJ_MAX_SONGS_WITH_QUEUE: 5,
        _djListening: false,
        _djQueuePosition: 0,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const code = [
        H.sliceFunction(GC, 'function esc('),
        H.sliceBetween(GC, 'var GC_ID_RE =', 'window._gcBindActions = gcBindActions;'),
        H.sliceFunction(GC, 'function djSafeCount('),
        H.sliceFunction(GC, 'function djSafeText('),
        H.sliceFunction(GC, 'function djSafeCoverUrl('),
        H.sliceFunction(GC, 'function showDJBar('),
        H.sliceBetween(GC, '// One tip hook for the DJ bar.', 'window._bqDJBarTipPending = null;\n}'),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'global-chat.js' });
    return { win: sandbox, els: els };
}
function baseDj(extra) {
    return Object.assign({ active: true, djUid: 'djuser1', djName: 'Dee', trackTitle: 'Song A', trackArtist: 'Art', songCount: 2 }, extra || {});
}

test('DJ bar shows a normal song count', function() {
    const t = loadBar();
    t.win.showDJBar(baseDj({ songCount: 2 }));
    assert.ok(t.els.djNowPlaying.innerHTML.indexOf('Song 2') !== -1, t.els.djNowPlaying.innerHTML);
    t.win.showDJBar(baseDj({ songCount: 5 }));
    assert.ok(t.els.djNowPlaying.innerHTML.indexOf('Song 5/5') !== -1);
});

test('DJ bar renders a string song count as a number or not at all', function() {
    const t = loadBar();
    [BAD, BAD2, '3<img>', {}, [], true, -4, NaN, Infinity].forEach(function(v) {
        t.win.showDJBar(baseDj({ songCount: v }));
        const html = t.els.djNowPlaying.innerHTML;
        assert.ok(!hasBadMarkup(html), 'markup from songCount ' + JSON.stringify(v) + ': ' + html);
        assert.ok(html.indexOf('MARKBAD') === -1, 'songCount text leaked: ' + html);
        assert.ok(html.indexOf('· Song') === -1, 'bad songCount shown: ' + html);
    });
    t.win.showDJBar(baseDj({ songCount: '3' }));
    assert.ok(t.els.djNowPlaying.innerHTML.indexOf('Song 3') !== -1, 'numeric string still shows');
});

test('DJ bar escapes the DJ name, title, artist and cover URL', function() {
    const t = loadBar();
    t.win.showDJBar(baseDj({ djName: BAD, trackTitle: BAD2, trackArtist: BAD, trackCoverArt: 'https://x.invalid/a.png" onerror="MARKBAD' }));
    const html = t.els.djNowPlaying.innerHTML;
    assert.ok(!hasBadMarkup(html), html);
    assert.ok(html.indexOf('<img src=x') === -1 && html.indexOf('<b onmouseover') === -1, html);
    t.win.showDJBar(baseDj({ trackCoverArt: 'javascript:MARKBAD' }));
    assert.ok(t.els.djNowPlaying.innerHTML.indexOf('javascript:MARKBAD') === -1);
    t.win.showDJBar(baseDj({ djName: { a: 1 }, trackTitle: ['x'], trackArtist: BAD2 }));
    assert.ok(!hasBadMarkup(t.els.djNowPlaying.innerHTML));
});

test('DJ bar still shows plain names', function() {
    const t = loadBar();
    t.win.showDJBar(baseDj({ djName: 'Dee', trackTitle: 'Song A', trackArtist: 'Art' }));
    const html = t.els.djNowPlaying.innerHTML;
    assert.ok(html.indexOf('@Dee') !== -1 && html.indexOf('Song A') !== -1 && html.indexOf('Art') !== -1, html);
});

// ---------- beats.js livestream tab ----------
function loadLive(withEscape) {
    const els = {};
    let snapData = null;
    const document = {
        getElementById: function(id) {
            if (!els[id] && id === 'beatsTrackList') els[id] = H.makeEl(id);
            return els[id] || null;
        },
        createElement: function() { return H.makeEl(''); },
        body: {},
    };
    const chain = {
        where: function() { return chain; }, orderBy: function() { return chain; }, limit: function() { return chain; },
        doc: function() { return chain; },
        get: function() { return Promise.resolve({ exists: !!snapData, data: function() { return snapData; }, docs: [], forEach: function() {} }); },
    };
    const sandbox = {
        document: document, console: console, Promise: Promise,
        db: { collection: function() { return chain; } },
        auth: { currentUser: { uid: 'viewer1' } },
        setTimeout: setTimeout,
    };
    sandbox.window = sandbox;
    if (withEscape) {
        sandbox.escapeHtml = function(s) {
            return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        };
    }
    vm.createContext(sandbox);
    const code = [
        'window._beatsTextStore = {}; window._beatsTextSeq = 0;',
        H.sliceFunction(BE, 'function beatsSlot('),
        H.sliceFunction(BE, 'function djSafeName('),
        H.sliceFunction(BE, 'function djSafeCount('),
        H.sliceFunction(BE, 'window.beatsRenderLivestream = function('),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'beats.js' });
    return { win: sandbox, els: els, set: function(d) { snapData = d; } };
}

[true, false].forEach(function(withEscape) {
    const label = withEscape ? 'with escapeHtml' : 'without escapeHtml (local fallback)';
    test('livestream tab escapes DJ name and song count ' + label, async function() {
        const t = loadLive(withEscape);
        t.set({ active: true, djUid: 'djuser1', djName: BAD, trackTitle: 'T', trackArtist: 'A', songCount: BAD2 });
        t.win.beatsRenderLivestream();
        await new Promise(function(r) { setTimeout(r, 20); });
        const html = t.els.beatsTrackList.innerHTML;
        assert.ok(html.indexOf('NOW LIVE') !== -1, 'rendered: ' + html.slice(0, 300));
        assert.ok(html.indexOf('<img src=x') === -1 && html.indexOf('<b onmouseover') === -1, html);
        assert.ok(html.indexOf('MARKBAD') === -1 || html.indexOf('&lt;') !== -1, html);
        assert.ok(html.indexOf('Song ') === -1, 'bad song count shown: ' + html);

        t.set({ active: true, djUid: 'djuser1', djName: 'Dee', trackTitle: 'T', trackArtist: 'A', songCount: 3 });
        t.win.beatsRenderLivestream();
        await new Promise(function(r) { setTimeout(r, 20); });
        const ok = t.els.beatsTrackList.innerHTML;
        assert.ok(ok.indexOf('@Dee') !== -1 && ok.indexOf('Song 3') !== -1, ok);
    });
});

// ---------- forum.js reply cards ----------
function loadForum() {
    const els = {};
    let replies = [];
    const document = {
        getElementById: function(id) {
            if (!els[id] && id === 'forumReplies') els[id] = H.makeEl(id);
            return els[id] || null;
        },
        createElement: function() { return H.makeEl(''); },
        querySelectorAll: function() { return []; },
    };
    const chain = {
        where: function() { return chain; }, orderBy: function() { return chain; }, limit: function() { return chain; },
        get: function() {
            return Promise.resolve({ forEach: function(fn) { replies.forEach(function(r) { fn({ id: r.id, data: function() { const c = Object.assign({}, r); delete c.id; return c; } }); }); } });
        },
    };
    const sandbox = {
        document: document, console: { log: function() {}, warn: function() {}, error: function() {} }, Promise: Promise,
        db: { collection: function() { return chain; } },
        auth: { currentUser: { uid: 'viewer1', isAnonymous: false } },
        _factionNameStyle: function() { return ''; },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const code = [
        FO.slice(FO.indexOf('var FORUM_ID_RE'), FO.indexOf('\n', FO.indexOf('var FORUM_ID_RE'))),
        H.sliceFunction(FO, 'function isForumAdmin('),
        H.sliceFunction(FO, 'function fEsc('),
        H.sliceFunction(FO, 'function forumCount('),
        H.sliceFunction(FO, 'function forumLevel('),
        H.sliceFunction(FO, 'function forumIdOk('),
        H.sliceFunction(FO, 'function forumIdSkip('),
        H.sliceFunction(FO, 'function forumProfileAttrs('),
        H.sliceFunction(FO, 'function forumWhen('),
        H.sliceFunction(FO, 'function forumExactTime('),
        H.sliceFunction(FO, 'function forumRenderMentions('),
        H.sliceFunction(FO, 'async function forumLoadReplies('),
    ].join('\n');
    vm.runInContext(code, sandbox, { filename: 'forum.js' });
    return { win: sandbox, els: els, set: function(r) { replies = r; } };
}

test('forum reply vote count is a number even when stored as text', async function() {
    const t = loadForum();
    t.set([
        { id: 'r1', postId: 'p1', body: 'hello', authorId: 'a1', authorName: 'Ann', upvotes: BAD, voters: [] },
        { id: 'r2', postId: 'p1', body: 'hi', authorId: 'a2', authorName: 'Bob', upvotes: BAD2, voters: [] },
        { id: 'r3', postId: 'p1', body: 'ok', authorId: 'a3', authorName: 'Cy', upvotes: 4, voters: [] },
        { id: 'r4', postId: 'p1', body: 'ok', authorId: 'a4', authorName: 'Di', upvotes: '7', voters: [] },
    ]);
    await t.win.forumLoadReplies('p1');
    const html = t.els.forumReplies.innerHTML;
    assert.ok(html.indexOf('<img src=x') === -1 && html.indexOf('<b onmouseover') === -1, html);
    assert.ok(html.indexOf('MARKBAD') === -1, html);
    assert.ok(/\uD83D\uDC4D 4</.test(html) || html.indexOf(' 4</button>') !== -1, 'normal count: ' + html);
    assert.ok(html.indexOf(' 7</button>') !== -1, 'numeric string count: ' + html);
});

test('forum reply text fields stay escaped', async function() {
    const t = loadForum();
    t.set([{ id: 'r1', postId: 'p1', body: BAD, authorId: 'a1', authorName: BAD2, parentAuthorName: BAD, upvotes: 0, voters: [] }]);
    await t.win.forumLoadReplies('p1');
    const html = t.els.forumReplies.innerHTML;
    assert.ok(html.indexOf('<img src=x') === -1 && html.indexOf('<b onmouseover') === -1, html);
});

run();
