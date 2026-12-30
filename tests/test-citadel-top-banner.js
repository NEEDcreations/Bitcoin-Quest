#!/usr/bin/env node
// Citadel top banner: big copy of the More quests Citadel row at the very top of Home.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}
const pages = ['index.html', '404.html'].map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]);

for (const [f, h] of pages) {
    test(f + ': banner is the first element in .home-inner (top of Home)', () => {
        const inner = h.indexOf('<div class="home-inner">');
        assert.ok(inner > 0);
        const banner = h.indexOf('id="citadelTopBanner"');
        assert.ok(banner > inner, 'banner after .home-inner');
        const chip = h.indexOf('id="homeSignedInChip"');
        const wallet = h.indexOf('id="homeWalletStrip"');
        const raid = h.indexOf('id="todayRaidLine"');
        assert.ok(banner < chip && chip < wallet && wallet < raid, 'banner above signed-in chip, wallet strip and Raid line');
        const between = h.slice(inner + '<div class="home-inner">'.length, banner);
        assert.ok(/^\s*(<!--[\s\S]*?-->\s*)*<button[^>]*$/.test(between), 'nothing but the banner comment before the banner: ' + JSON.stringify(between));
    });
    test(f + ': exactly one banner, existing Citadel row kept', () => {
        assert.strictEqual(h.split('id="citadelTopBanner"').length - 1, 1);
        assert.ok(h.includes('id="todayCitadelBtn" class="today-more-item" onclick="if(window.openTodayQuest)window.openTodayQuest(\'citadel\')"'));
    });
    test(f + ': banner opens the same Citadel tab as the existing Citadel row', () => {
        const tag = h.match(/<button[^>]*id="citadelTopBanner"[^>]*>/)[0];
        assert.ok(tag.includes('type="button"'));
        assert.ok(tag.includes('onclick="if(window.openTodayQuest)window.openTodayQuest(\'citadel\')"'), tag);
        assert.ok(/aria-label="Citadel/.test(tag));
    });
    test(f + ': banner shows castle, Citadel, Coming soon and the Jan 3 cue', () => {
        const start = h.indexOf('<button type="button" id="citadelTopBanner"');
        const block = h.slice(start, h.indexOf('</button>', start));
        assert.ok(block.includes('🏰'));
        assert.ok(block.includes('class="ctb-title">Citadel Spark<'));
        assert.ok(block.includes('class="ctb-status">Coming soon<'));
        assert.ok(!/ongoing/i.test(block) && !/ongoing/i.test(h.match(/<button[^>]*id="citadelTopBanner"[^>]*>/)[0]), 'no Ongoing on the banner');
        // Launch-date switch (Dec 23): static subtitle is "Coming soon"; the inline script adds the date only when BQ_LAUNCH_DATE_PUBLIC is true.
        assert.ok(block.includes('id="citadelTopBannerSub">Coming soon<'), 'static subtitle is Coming soon');
        const sw = h.indexOf('window.BQ_LAUNCH_DATE_PUBLIC = true;');
        assert.ok(sw > 0 && h.indexOf("s.textContent='Launches January 3, 2027'", sw) > sw, 'switch true adds the Jan 3 cue');
    });
    test(f + ': big full-width purple glowing style, desktop and mobile', () => {
        assert.ok(h.includes('#citadelTopBanner.citadel-top-banner { display:flex;'));
        assert.ok(/#citadelTopBanner\.citadel-top-banner \{[^}]*width:100%/.test(h));
        assert.ok(/#citadelTopBanner\.citadel-top-banner \{[^}]*min-height:8\dpx/.test(h));
        assert.ok(/#citadelTopBanner\.citadel-top-banner \{[^}]*border:2px solid #a855f7/.test(h));
        assert.ok(h.includes('@keyframes ctbGlow'));
        assert.ok(h.includes('@media (max-width:420px) { #citadelTopBanner'));
        assert.ok(h.includes('prefers-reduced-motion:reduce) { #citadelTopBanner'));
    });
}
test('index.html and 404.html identical', () => assert.strictEqual(pages[0][1], pages[1][1]));
test('banner needs no bundle change (citadel-spark.js still glows the existing row)', () => {
    const cs = fs.readFileSync(path.join(root, 'citadel-spark.js'), 'utf8');
    assert.ok(cs.includes("document.getElementById('todayCitadelBtn')"));
});
for (const [f, h] of pages) {
    test(f + ': existing More quests Citadel row label changed from Ongoing to Coming soon', () => {
        assert.ok(h.includes('id="todayCadenceCitadel">Coming soon<'));
        assert.ok(!h.includes('id="todayCadenceCitadel">Ongoing<'));
    });
}
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
