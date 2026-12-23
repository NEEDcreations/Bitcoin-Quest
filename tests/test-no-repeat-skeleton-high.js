// =============================================
// NO REPEAT SKELETON / LOADING FLASH — PR A (High)
// Verifies the 9 High-priority repeat-flash fixes (behavior via extracted
// functions in a tiny fake DOM, plus regression assertions on source).
// Run: node tests/test-no-repeat-skeleton-high.js
// =============================================
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const market = src('marketplace.js');
const forum = src('forum.js');
const notif = src('notifications.js');
const beats = src('beats.js');
const messaging = src('messaging.js');
const quests = src('quests.js');
const gifting = src('gifting.js');
const bundleSrc = src('bundle.src.js');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}

// Extract a function starting at `header` by brace matching.
function extract(code, header) {
    const i = code.indexOf(header);
    assert.ok(i !== -1, 'missing ' + header);
    const j = code.indexOf('{', i);
    let depth = 0, k = j, inStr = null;
    for (; k < code.length; k++) {
        const c = code[k];
        if (inStr) { if (c === '\\') { k++; continue; } if (c === inStr) inStr = null; continue; }
        if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) break; }
    }
    return code.slice(i, k + 1);
}

function makeEl(tag) {
    return {
        tagName: tag, children: [], attrs: {}, style: {}, innerHTML: '', textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

(async () => {

// ================= 1. Lightning Mart =================
await test('1a Mart: forced 300ms skeleton delay removed', () => {
    assert.ok(!/_actualRenderMarketplace\(options\), 300\)/.test(market), 'still delays render by 300ms');
    assert.ok(!/_actualRenderMarketplace\(options\), 300\)/.test(bundleSrc), 'bundle still delays render');
});

await test('1b Mart: full-page skeleton only on cold load (not when Mart already rendered)', () => {
    const fn = extract(market, 'window.renderMarketplace = function(options) {');
    assert.ok(/alreadyRendered = !!container\.querySelector\('\[data-mkt-root\]'\)/.test(fn));
    assert.ok(/if \(!alreadyRendered && typeof showSkeletonLoader/.test(fn));
    assert.ok(/data-mkt-root="1"/.test(market), 'Mart root marker missing');
});

await test('1c Mart: loadMarketListings keeps existing grid instead of 6 skeleton cards', () => {
    const fn = extract(market, 'function loadMarketListings(category, search, sort, section) {');
    assert.ok(/_gridHasContent = grid\.children\.length > 0 && !grid\.querySelector\('\.skeleton'\)/.test(fn));
    assert.ok(/if \(_gridHasContent\) \{\s*_mktGridBusy\(grid, true\);\s*\} else \{\s*grid\.innerHTML = skeletonHtml;/.test(fn));
});

await test('1d Mart: browse state (section/category/sort/search) preserved (behavior)', () => {
    const fn = extract(market, 'function _mktApplyBrowseMemory(options, container) {');
    const ctx = { _mktLastBrowse: null, Object };
    vm.createContext(ctx);
    vm.runInContext(fn + '\nfunction rem(s,c,q,o){_mktLastBrowse={section:s,category:c,search:q,sort:o};}', ctx);
    vm.runInContext("rem('general','merch','hat','popular')", ctx);
    let r = vm.runInContext('_mktApplyBrowseMemory({ _noHistory: true }, null)', ctx);
    assert.strictEqual(r.section, 'general'); assert.strictEqual(r.category, 'merch');
    assert.strictEqual(r.sort, 'popular'); assert.strictEqual(r.search, 'hat');
    r = vm.runInContext('_mktApplyBrowseMemory({}, null)', ctx);
    assert.strictEqual(r.section, 'general', 'bare refresh (post/delete) should restore section');
    r = vm.runInContext("_mktApplyBrowseMemory({ search: 'x', category: 'all', sort: 'newest' }, null)", ctx);
    assert.strictEqual(r.section, 'general'); assert.strictEqual(r.search, 'x');
    r = vm.runInContext("_mktApplyBrowseMemory({ section: 'educational', category: 'all', search: '', sort: 'newest' }, null)", ctx);
    assert.strictEqual(r.section, 'educational');
    vm.runInContext('_mktLastBrowse = null', ctx);
    r = vm.runInContext('_mktApplyBrowseMemory({}, null)', ctx);
    assert.strictEqual(r.section, undefined, 'first visit keeps defaults');
});

await test('1e Mart: browse state remembered when listings view renders; grid carried over rebuilds', () => {
    assert.ok(/_mktRememberBrowse\(activeSection, activeCategory, searchQuery, sortBy\)/.test(market));
    assert.ok(/if \(_mktCarryGridHtml\) \{/.test(market));
    assert.ok(/_mktLastGridHtml = g\.innerHTML/.test(market));
    const fn = extract(market, 'window.renderMarketplace = function(options) {');
    assert.ok(/options = _mktApplyBrowseMemory\(options, container\)/.test(fn));
});

await test('1f Mart: save heart updates in place, no full re-render (behavior)', () => {
    const fn = extract(market, 'window.toggleMarketSave = function(listingId) {');
    const store = { btc_market_saved: '[]' };
    const heart = makeEl('span'); heart.setAttribute('data-listing-id', 'L1'); heart.textContent = '🤍';
    let renders = 0;
    const chain = { update: () => Promise.resolve(), doc() { return chain; }, collection() { return chain; } };
    const ctx = {
        auth: { currentUser: { uid: 'u1', isAnonymous: false } },
        db: chain,
        safeJSON: (k, d) => { try { return JSON.parse(store[k]); } catch (e) { return d; } },
        localStorage: { setItem: (k, v) => { store[k] = v; } },
        JSON, Promise, console, firebase: { firestore: { FieldValue: { increment: (n) => n, arrayUnion: (x) => x, arrayRemove: (x) => x } } },
        document: {
            querySelectorAll: (sel) => sel === '[data-mkt-action="save"]' ? [heart] : [],
            getElementById: () => ({ innerHTML: 'marketListings' }),
        },
        renderMarketplace: () => { renders++; },
        showToast: () => {},
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fn, ctx);
    vm.runInContext("window.toggleMarketSave('L1')", ctx);
    assert.strictEqual(heart.textContent, '❤️');
    assert.strictEqual(renders, 0, 'save re-rendered the Mart');
    vm.runInContext("window.toggleMarketSave('L1')", ctx);
    assert.strictEqual(heart.textContent, '🤍');
    assert.strictEqual(renders, 0);
});

// ================= 2. Forum post upvote =================
await test('2 Forum upvote updates button in place / silent fallback', () => {
    const fn = extract(forum, 'window.forumVotePost = async function(postId) {');
    assert.ok(/_forumUpdatePostVoteInPlace\(postId, doc\.data\(\)\)/.test(fn));
    assert.ok(/forumViewPost\(postId, \{ silent: true \}\)/.test(fn));
    assert.ok(!/forumViewPost\(postId\);/.test(fn), 'vote still does a full post re-render');
});

await test('2b Forum in-place vote toggles count and style (behavior)', () => {
    const fn = extract(forum, 'function _forumUpdatePostVoteInPlace(postId, serverData) {');
    const btn = makeEl('button'); btn.setAttribute('data-id', 'P1');
    const ctx = {
        document: { querySelectorAll: () => [btn] },
        forumCurrentPost: { id: 'P1', upvotes: 3, voters: [] },
        auth: { currentUser: { uid: 'u1' } },
        forumCount: (v) => (typeof v === 'number' ? v : 0),
        Array,
    };
    vm.createContext(ctx);
    vm.runInContext(fn, ctx);
    let ok = vm.runInContext("_forumUpdatePostVoteInPlace('P1', { upvotes: 3, voters: [] })", ctx);
    assert.strictEqual(ok, true);
    assert.strictEqual(btn.textContent, '👍 4');
    assert.strictEqual(ctx.forumCurrentPost.upvotes, 4);
    vm.runInContext("_forumUpdatePostVoteInPlace('P1', { upvotes: 4, voters: ['u1'] })", ctx);
    assert.strictEqual(btn.textContent, '👍 3');
    assert.strictEqual(btn.style.color, 'var(--text-muted)');
    // unknown post -> false so caller falls back to silent refresh
    assert.strictEqual(vm.runInContext("_forumUpdatePostVoteInPlace('ZZ', { upvotes: 1, voters: [] })", ctx), false);
});

await test('2c Forum silent refresh skips skeletons and keeps replies', () => {
    const fn = extract(forum, 'window.forumViewPost = async function(postId, fromPopState) {');
    assert.ok(/fromPopState\.silent/.test(fn));
    assert.ok(/if \(!silent\) fc\.innerHTML = '<div style="max-width:700px;margin:0 auto;padding:20px 16px;"><div style="text-align:center;padding:100px 40px/.test(fn));
    assert.ok(/_fr2\.innerHTML = _silentReplies/.test(fn));
});

// ================= 3. Article upvote / edit / pin =================
await test('3 Article upvote, edit and pin refresh silently', () => {
    for (const name of ['window.articleVote = async function(articleId) {', 'window.articleTogglePin = async function(articleId, pinState) {']) {
        const fn = extract(forum, name);
        assert.ok(/articleView\(articleId, \{ silent: true \}\)/.test(fn), name + ' not silent');
    }
    const saves = forum.match(/articleView\(articleId, \{ silent: true \}\)/g) || [];
    assert.strictEqual(saves.length, 3, 'expected upvote, edit, pin to refresh silently');
    assert.ok(!/\n\s+articleView\(articleId\);/.test(forum), 'a bare articleView refresh remains');
});

await test('3b articleView silent mode skips "Loading article..." and keeps comments/scroll', () => {
    const fn = extract(forum, 'window.articleView = async function(articleId, opts) {');
    assert.ok(/var silent = !!\(opts && typeof opts === 'object' && opts\.silent/.test(fn));
    assert.ok(/\} else \{\s*fc\.innerHTML = '<div[^']*Loading article\.\.\./.test(fn));
    assert.ok(/_ac2\.innerHTML = _silentComments/.test(fn));
    assert.ok(/_am2\.scrollTop = _silentScroll/.test(fn));
});

// ================= 4. Notifications =================
await test('4 Notifications list kept visible while refreshing (behavior)', () => {
    const has = extract(notif, 'function _notifBodyHasContent(body) {');
    const busy = extract(notif, 'function _notifBodyBusy(body, busy) {');
    const ctx = {}; vm.createContext(ctx); vm.runInContext(has + '\n' + busy, ctx);
    const body = makeEl('div'); body.children = [{}]; body.textContent = 'Alice upvoted';
    assert.strictEqual(vm.runInContext('_notifBodyHasContent', ctx)(body), true);
    const loading = makeEl('div'); loading.children = [{}]; loading.textContent = 'Loading...';
    assert.strictEqual(vm.runInContext('_notifBodyHasContent', ctx)(loading), false);
    const empty = makeEl('div');
    assert.strictEqual(vm.runInContext('_notifBodyHasContent', ctx)(empty), false);
    vm.runInContext('_notifBodyBusy', ctx)(body, true);
    assert.strictEqual(body.getAttribute('aria-busy'), 'true');
    assert.strictEqual(body.style.opacity, '0.6');
    vm.runInContext('_notifBodyBusy', ctx)(body, false);
    assert.strictEqual(body.getAttribute('aria-busy'), null);
});

await test('4b renderNotifList only writes Loading... when nothing is rendered', () => {
    const fn = extract(notif, 'window.renderNotifList = async function() {');
    assert.ok(/var _keepVisible = _notifBodyHasContent\(body\);/.test(fn));
    assert.ok(/if \(_keepVisible\) \{\s*_notifBodyBusy\(body, true\);\s*\} else \{\s*body\.innerHTML = '[^']*Loading\.\.\./.test(fn));
    assert.ok(/if \(_keepVisible\) return;/.test(fn), 'error path should keep visible list');
    assert.ok(/if \(!_notifBodyHasContent\(body\)\) body\.innerHTML/.test(fn), 'auth retry should keep visible list');
    assert.ok(/renderNotifList\(\)/.test(notif.slice(notif.indexOf('notifTabAll'))), 'tab wiring intact');
});

// ================= 5. Beats list =================
await test('5 Beats list cache helpers (behavior)', () => {
    const code = [
        'var _beatsListCache = {};',
        extract(beats, 'function _beatsListCacheKey(tab) {'),
        extract(beats, 'function _beatsListHasRows(listEl) {'),
        extract(beats, 'function _beatsListBusy(listEl, busy) {'),
        extract(beats, 'function _beatsListShowCachedOrKeep(listEl, tab) {'),
    ].join('\n');
    const ctx = { window: { _beatsDiscoverSort: 'newest', _beatsGenreFilter: '', _beatsHideAI: false, _beatsSourceFilter: '' }, auth: { currentUser: { uid: 'u1' } }, safeJSON: () => [] };
    vm.createContext(ctx); vm.runInContext(code, ctx);
    const show = vm.runInContext('_beatsListShowCachedOrKeep', ctx);
    const keyOf = vm.runInContext('_beatsListCacheKey', ctx);
    const list = makeEl('div');
    assert.strictEqual(show(list, 'discover'), false, 'cold load should still show Loading');
    const key = keyOf('discover');
    vm.runInContext('_beatsListCache', ctx)[key] = '<div class="beats-track-row">A</div>';
    assert.strictEqual(show(list, 'discover'), true);
    assert.ok(list.innerHTML.includes('beats-track-row'));
    assert.strictEqual(list.getAttribute('aria-busy'), 'true');
    ctx.window._beatsDiscoverSort = 'trending';
    const list2 = makeEl('div'); list2.innerHTML = 'rows'; list2.querySelector = (s) => s === '.beats-track-row' ? {} : null;
    assert.strictEqual(show(list2, 'discover'), true, 'rows on screen should be kept for a new filter');
    assert.strictEqual(list2.innerHTML, 'rows');
    assert.notStrictEqual(keyOf('discover'), key);
    assert.notStrictEqual(keyOf('likes'), keyOf('mymusic'));
    ctx.window._beatsHideAI = true;
    assert.ok(/ai:1/.test(keyOf('discover')));
});

await test('5b Both beatsLoadTracks implementations use the cache instead of Loading...', () => {
    assert.strictEqual((beats.match(/_beatsListShowCachedOrKeep\(listEl, tab\)\)\) \{/g) || []).length, 2);
    assert.strictEqual((beats.match(/_beatsListWatch\(listEl, tab\);/g) || []).length, 2);
    assert.ok(/new MutationObserver/.test(beats));
});

// ================= 6. Beats comments =================
await test('6 Posting/deleting a Beats comment refreshes silently', () => {
    assert.ok(/window\.beatsLoadComments = function\(trackId, opts\)/.test(beats));
    assert.strictEqual((beats.match(/beatsLoadComments\(trackId, \{ silent: true \}\)/g) || []).length, 2);
    const fn = extract(beats, 'window.beatsLoadComments = function(trackId, opts) {');
    assert.ok(/if \(silent\) \{\s*listEl\.style\.opacity = '0\.7';/.test(fn));
    assert.ok(/window\._beatsCommentsShownFor === trackId/.test(fn));
    // opening the panel still loads normally (with its loading line)
    assert.ok(/\n    beatsLoadComments\(trackId\);/.test(beats));
});

// ================= 7. DM image / GIF =================
await test('7 DM image and GIF sends guard re-subscribe like text sends', () => {
    const guarded = messaging.match(/document\.getElementById\('dmMessages'\) && !window\._dmUnsubscribe\) \{\s*loadDMMessages\(/g) || [];
    assert.strictEqual(guarded.length, 3, 'text + image + GIF sends should all be guarded, got ' + guarded.length);
    const unguarded = messaging.match(/document\.getElementById\('dmMessages'\)\) \{\s*loadDMMessages\(/g) || [];
    assert.strictEqual(unguarded.length, 0, 'unguarded loadDMMessages after send remains');
});

// ================= 8. Raid sub-tabs =================
await test('8 Raid Current/All-time switch paints cached rows first (behavior)', () => {
    const remember = extract(quests, 'function _raidRememberTabRows(tab) {');
    const sw = extract(quests, 'window._switchRaidTab = function(tab) {');
    const el = makeEl('div'); el.innerHTML = '<div>Alice 10 dmg</div>';
    const calls = [];
    const ctx = {
        window: { _raidActiveTab: 'current', _raidTabRowsCache: {}, _currentRaidBoss: { _id: 'b1' }, _raidAllTimeUnsub: null, _raidParticipantsUnsub: null },
        document: { getElementById: (id) => id === 'raidParticipants' ? el : null },
        _listenRaidParticipants: () => calls.push('current'),
        _listenAllTimeRaiders: () => calls.push('alltime'),
    };
    vm.createContext(ctx);
    vm.runInContext(remember + '\n' + sw, ctx);
    vm.runInContext("window._switchRaidTab('alltime')", ctx);
    assert.strictEqual(ctx.window._raidTabRowsCache.current, '<div>Alice 10 dmg</div>');
    assert.ok(/Loading\.\.\./.test(el.innerHTML), 'first visit to all-time may show Loading');
    el.innerHTML = '<div>Bob 99 dmg</div>';
    vm.runInContext("window._switchRaidTab('current')", ctx);
    assert.strictEqual(el.innerHTML, '<div>Alice 10 dmg</div>', 'switching back should paint cached current rows');
    assert.strictEqual(el.getAttribute('aria-busy'), 'true');
    vm.runInContext("window._switchRaidTab('alltime')", ctx);
    assert.strictEqual(el.innerHTML, '<div>Bob 99 dmg</div>');
    assert.deepStrictEqual(calls, ['alltime', 'current', 'alltime']);
});

// ================= 9. Keys & Ciphers =================
await test('9 Keys & Ciphers paints from in-memory holdings first', () => {
    const fn = extract(gifting, 'window.renderKeysAndCiphersPanel = async function(container) {');
    const memIdx = fn.indexOf('_paintKeysAndCiphers(el, _filteredHoldings(_holdingsCache)');
    const loadIdx = fn.indexOf(">Loading keys and ciphers…</div>");
    assert.ok(memIdx !== -1, 'no in-memory paint');
    assert.ok(/if \(!paintedFromMemory\) \{/.test(fn));
    assert.ok(memIdx < loadIdx, 'memory paint should be attempted before the loading line');
    assert.ok(/if \(paintedFromMemory && el\.children && el\.children\.length\) return;/.test(fn));
    // refresh path still forces server holdings
    assert.ok(/_forceServerHoldings = true;\s*await window\.renderKeysAndCiphersPanel\(host\)/.test(gifting));
});

// ================= Guardrails =================
await test('G1 bundle.src.js contains the bundled fixes; bundle.min.js is minified and in sync', () => {
    for (const needle of ['_mktApplyBrowseMemory', '_forumUpdatePostVoteInPlace', 'articleView(articleId, { silent: true })', '!window._dmUnsubscribe']) {
        assert.ok(bundleSrc.includes(needle), 'bundle.src.js missing ' + needle);
    }
    assert.strictEqual(src('bundle.js'), src('bundle.min.js'), 'bundle.js and bundle.min.js differ');
    assert.ok(src('bundle.min.js').split('\n').length < 50, 'bundle.min.js does not look minified');
});

await test('G2 service worker and cache-buster pins bumped to v2882 for ship', () => {
    // Ship: sw.js is btc-archive-v2882 and every pin that loads a file changed by PR A is 20261220_v2882.
    const fs = require('fs');
    const rd = (f) => fs.readFileSync(require('path').join(root, f), 'utf8');
    assert.ok(rd('sw.js').includes("const CACHE_NAME = 'btc-archive-v2886'"), 'sw.js CACHE_NAME is btc-archive-v2886');
    const pins = {
        'index.html': ['bundle.min.js', 'quests.js', 'beats.js', 'notifications.js', 'gifting.js', 'ranking.js', 'global-chat.js', 'reset-reminder-ui.js'],
        '404.html': ['bundle.min.js', 'quests.js', 'beats.js', 'notifications.js', 'gifting.js', 'ranking.js', 'global-chat.js', 'reset-reminder-ui.js'],
        'ranking.js': ['notifications.js', 'admin-panel.js'],
        'admin-panel.js': ['quests.js'],
        'global-chat.js': ['quests.js'],
        'reset-reminder-ui.js': ['notifications.js'],
    };
    for (const [file, names] of Object.entries(pins)) {
        const src = rd(file);
        for (const name of names) {
            const re = new RegExp('(?<![\\w-])' + name.replace('.', '\\.') + '\\?v=([0-9A-Za-z_]+)', 'g');
            const found = [...src.matchAll(re)].map((m) => m[1]);
            assert.ok(found.length > 0, file + ' references ' + name);
            // PR #552 changed ranking.js, so its own script tag moved on to 20261220_v2884.
            // PR #552 changed ranking.js, so its own script tag moved on to 20261220_v2884.
            // PR #431 (faction boost, Dec 23) changed quests.js; its loaders global-chat.js and
            // admin-panel.js, and ranking.js which loads admin-panel.js, moved to 20261223_v2886.
            let want = ((file === 'index.html' || file === '404.html') && name === 'ranking.js') ? '20261220_v2884' : '20261220_v2882';
            if (name === 'quests.js' || name === 'global-chat.js' || name === 'admin-panel.js' || name === 'ranking.js') want = '20261223_v2886';
            assert.ok(found.every((v) => v === want), file + ' ' + name + ' pins: ' + found.join(','));
        }
    }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
})();
