#!/usr/bin/env node
'use strict';
// Badges & Progress (Phil, Dec 26, 2026):
//  - badge progress is private: another player's profile never shows "Badge progress"
//  - own badge progress shows in Settings > Stats (data tab), in "Badges & Progress"
//  - a Home "Badges" button opens the player's own Badges & Progress (desktop rail + phone Explore Apps)
//  - badge catalog/dropdowns, Badge Collections and Community Badge Distribution moved
//    out of the Leaderboard into that section; Leaderboard/Badges labels read Leaderboard again.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('✅ ' + name); passed++; } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; } }

const messaging = read('messaging.js');
const ranking = read('ranking.js');
const badges = read('badges.js');

function sliceFn(src, marker) {
    const start = src.indexOf(marker);
    assert.ok(start !== -1, 'missing ' + marker);
    let i = src.indexOf('{', start), depth = 0;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
    }
    throw new Error('unbalanced ' + marker);
}

// ---- privacy: run the real renderer against a tiny DOM ----
function mkEl(id) {
    const el = { id, innerHTML: '', children: [], attrs: {},
        querySelector() { return null; }, addEventListener() {}, setAttribute(k, v) { el.attrs[k] = v; } };
    return el;
}
function renderProgress(viewerUid, profileUid) {
    const boxes = { profileBadgeProgress: mkEl('profileBadgeProgress') };
    const ctx = {
        console,
        document: { getElementById: (id) => boxes[id] || null, addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement() { return { style: {} }; }, head: { appendChild() {} }, documentElement: { appendChild() {} }, body: { appendChild() {} } },
        auth: viewerUid ? { currentUser: { uid: viewerUid } } : null,
        currentUser: { uid: viewerUid, badges: ['streak_7'], points: 10 },
        localStorage: { getItem: () => '[]' },
        Set, Object, Array, Math, Number, String, JSON,
        setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('badge-tiers.data.js'), ctx);
    vm.runInContext(read('badges.catalog.js'), ctx);
    // _badgeTierHighest lives in badges.js; load badges.js if it defines it, else stub.
    try { vm.runInContext(badges, ctx); } catch (e) { /* badges.js may need more DOM; stub below */ }
    if (typeof ctx.window._badgeTierHighest !== 'function') {
        ctx.window._badgeTierHighest = () => ({ highest: 1, have: 3 });
    }
    vm.runInContext(sliceFn(messaging, 'window._renderProfileBadgeProgress = function('), ctx);
    ctx.window._renderProfileBadgeProgress(profileUid, { badges: ['streak_7'], visibleBadges: ['streak_7'] });
    return boxes.profileBadgeProgress.innerHTML;
}

test('another player\'s profile does not render Badge progress', () => {
    const html = renderProgress('me', 'someone-else');
    assert.strictEqual(html, '', 'other profile progress must be empty');
});
test('a guest viewing a profile does not see Badge progress', () => {
    assert.strictEqual(renderProgress(null, 'someone-else'), '');
});
test('your own profile still renders Badge progress (Nearly Completed / All badges)', () => {
    const html = renderProgress('me', 'me');
    assert.ok(html.includes('Badge progress'), 'own progress title');
    assert.ok(html.includes('Nearly Completed') && html.includes('All badges'), 'own progress sections');
});
test('progress styles follow the block, so it looks the same outside the profile window', () => {
    assert.ok(messaging.includes('class="pbp pbp-host"'));
    assert.ok(!/#profileBadgeProgress \.pbp/.test(messaging));
});

// ---- Settings > Stats holds the section ----
test('Settings > Stats (data tab) has the Badges & Progress section with progress + catalog', () => {
    const a = ranking.indexOf("} else if (settingsTab === 'data') {");
    const b = ranking.indexOf("} else if (settingsTab === '", a + 10);
    const data = ranking.slice(a, b > a ? b : undefined);
    assert.ok(data.includes('id="myBadgesSection"'), 'section');
    assert.ok(data.includes('Badges &amp; Progress'), 'heading');
    assert.ok(data.includes('id="myBadgesProgress"'), 'own progress host');
    assert.ok(data.includes('id="myBadgesCatalog"'), 'catalog host');
    assert.ok(ranking.includes("if (settingsTab === 'data' && typeof window._fillMyBadgesSection === 'function') window._fillMyBadgesSection();"));
});
test('the section fills own progress and the full badge catalog (collections + distribution)', () => {
    const fill = sliceFn(ranking, 'window._fillMyBadgesSection = function()');
    assert.ok(fill.includes('getBadgeHTML()'), 'catalog from getBadgeHTML');
    assert.ok(fill.includes('_renderProfileBadgeProgress(uid'), 'own progress');
    // getBadgeHTML ends with collections + community distribution dropdowns.
    const g = badges.slice(badges.indexOf('function getBadgeHTML()'), badges.indexOf('// Old set bonuses stay'));
    assert.ok(g.includes('Badge Collections'));
    assert.ok(g.includes('Community Badge Distribution'));
});

// ---- Leaderboard no longer has badges ----
test('Leaderboard no longer renders the badge catalog, collections or distribution', () => {
    const lb = sliceFn(ranking, 'async function toggleLeaderboard()');
    assert.ok(!lb.includes('getBadgeHTML'));
    assert.ok(!lb.includes('lbBadgesSlot'));
    assert.ok(!ranking.includes('_lbBadgeShellHtml'));
    assert.ok(ranking.includes('<div id="myBadgesCatalog"><h4 style="margin:0 0 8px;">Your Badges</h4></div>'), 'Your Badges heading lives in Badges & Progress');
});

// ---- Home buttons ----
test('desktop Home rail: Leaderboard header reads Leaderboard, Tools has Badges & Progress', () => {
    for (const f of ['index.html', '404.html', 'desktop-rails.js']) {
        const s = read(f);
        assert.ok(!s.includes('Leaderboard/Badges') && !s.includes('Leaderboard/<wbr>Badges'), f + ' old label');
        assert.ok(s.includes('id="bqRailBadges" data-rail="badges"'), f + ' badges button');
    }
    assert.strictEqual(read('index.html'), read('404.html'));
    assert.ok(read('desktop-rails.js').includes("k === 'badges'") && read('desktop-rails.js').includes('window.openMyBadges()'));
});
test('phone Explore Apps tools: Leaderboard plus a Badges button', () => {
    const ux = read('mobile-ux.js');
    const block = ux.slice(ux.indexOf('function appendExploreTools'), ux.indexOf('window.openMobileExploreApps'));
    assert.ok(block.includes("'exploreToolLb', 'Leaderboard'"));
    assert.ok(block.includes("'exploreToolBadges', 'Badges'"));
    assert.ok(!ux.includes('Leaderboard/Badges'));
});
test('openMyBadges sends signed-in players to Settings > Stats and guests to the Badges window', () => {
    const open = sliceFn(ranking, 'window.openMyBadges = function()');
    assert.ok(open.includes("showSettingsPage('data')"));
    assert.ok(open.includes('_scrollToMyBadges'));
    assert.ok(open.includes('_openMyBadgesGuestPanel'));
    const guest = sliceFn(ranking, 'window._openMyBadgesGuestPanel = function()');
    assert.ok(guest.includes('id="myBadgesSection"') && guest.includes('id="myBadgesCatalog"'));
});
test('badge notifications and raid "badges" guidance open Badges & Progress, not the Leaderboard', () => {
    const n = sliceFn(read('notifications.js'), 'function presentBadgeCollection()');
    assert.ok(n.includes('window.openMyBadges'));
    const q = read('quests.js');
    const r = q.slice(q.indexOf("if (guidance.nav === 'badges') {"), q.indexOf("} else if (guidance.nav === 'chat')"));
    assert.ok(r.includes('window.openMyBadges'));
    assert.ok(!r.includes('toggleLeaderboard'));
});
test('bundle carries the change', () => {
    const b = read('bundle.min.js');
    assert.ok(b.includes('openMyBadges'));
    assert.ok(b.includes('exploreToolBadges'));
    assert.ok(!b.includes('Leaderboard/Badges'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
