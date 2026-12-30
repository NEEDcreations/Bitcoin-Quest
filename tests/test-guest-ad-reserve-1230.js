// The 18+ ads prompt's space is held from the first paint for likely guests,
// and ads.js lets it go once it knows the prompt won't show.
// Run: node tests/test-guest-ad-reserve-1230.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ads = fs.readFileSync(path.join(root, 'ads.js'), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('✅ ' + name); passed++; } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; } }

test('head marks likely guests before the body paints', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes("classList.add('bq-guest-ask-reserve')"));
    assert.ok(head.includes("localStorage.getItem('bq_ads_guest_choice')"));
    assert.ok(head.includes("localStorage.getItem('btc_last_signed_in') !== '1'"));
    assert.ok(head.includes("classList.remove('bq-guest-ask-reserve')"), 'backstop timer');
});
test('the prompt slot is in the page right after the hero', () => {
    const at = html.indexOf('<div id="bqGuestAdHomeSlot" class="bq-ad-slot" hidden></div>');
    assert.ok(at !== -1);
    assert.ok(html.indexOf('id="homeHero"') < at);
    assert.ok(html.indexOf('id="bqHomeModeBar"') === -1 || html.indexOf('id="bqHomeModeBar"') > at);
    assert.ok(/html\.bq-guest-ask-reserve #bqGuestAdHomeSlot \{ display: block !important; min-height: \d+px/.test(html));
});
test('404.html stays the same as index.html', () => {
    assert.strictEqual(fs.readFileSync(path.join(root, '404.html'), 'utf8'), html);
});
test('sync lets the space go unless the prompt is still coming', () => {
    const fn = ads.slice(ads.indexOf('function releaseGuestReserve'), ads.indexOf('function sync(input)'));
    assert.ok(fn.includes("if (isUserUnknown(input)) return;"));
    assert.ok(fn.includes("g.state === 'pending'"));
    assert.ok(fn.includes("g.state === 'ask'"));
    assert.ok(fn.includes("classList.remove('bq-guest-ask-reserve')"));
    const sync = ads.slice(ads.indexOf('function sync(input)'), ads.indexOf('function sync(input)') + 200);
    assert.ok(sync.includes('releaseGuestReserve(input)'));
});
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
