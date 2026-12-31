// Convo system links (Dec 31, 2026): the Pleb Talk "Continue in <topic>" link
// and plain in-app hash links must land on the topic / post, not Home.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + e.message); failed++; }
}
function slice(src, start, end) {
    const a = src.indexOf(start);
    assert.ok(a !== -1, 'missing ' + start);
    const b = src.indexOf(end, a + start.length);
    assert.ok(b > a, 'missing end ' + end);
    return src.slice(a, b);
}

function continueLink(p) {
    const src = read('forum.js');
    const code = slice(src, 'function forumContinueLabel(', '// ---- View Post ----');
    const ctx = { fEsc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;') };
    vm.createContext(ctx);
    vm.runInContext(code + '\nthis.link = forumTopicContinueLink;', ctx);
    return ctx.link(p);
}
function onclickOf(html) {
    const m = html.match(/onclick="([^"]*)"/);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'") : '';
}
function runClick(onclick) {
    const calls = [];
    const ev = { prevented: false };
    const ctx = {
        event: { preventDefault: () => { ev.prevented = true; } },
        window: {
            bqOpenTopicPost: function () { calls.push(['topic'].concat([].slice.call(arguments))); return true; },
            location: { set hash(v) { calls.push(['hash', v]); } },
        },
    };
    vm.createContext(ctx);
    vm.runInContext(onclick, ctx);
    return { calls, prevented: ev.prevented };
}

test('Continue in topic (plain) opens that topic comment in-app and does not follow the hash', () => {
    const html = continueLink({ origin: 'topic', topicChannel: 'faq-glossary', topicPost: 'Xz1bs8R1mYmuZKwMps0M', title: 'Discussion: Faq glossary search ai calendar' });
    assert.ok(html.includes('href="#topic/faq-glossary/Xz1bs8R1mYmuZKwMps0M"'), html);
    assert.ok(html.includes('Continue in'), html);
    const r = runClick(onclickOf(html));
    assert.strictEqual(r.prevented, true);
    assert.deepStrictEqual(r.calls, [['topic', 'faq-glossary', 'Xz1bs8R1mYmuZKwMps0M']]);
});

test('Continue in topic (anchored) passes the paragraph anchor', () => {
    const html = continueLink({ origin: 'topic', topicChannel: 'one-stop-shop', topicPost: 'EKTAnHHWnaPK7kwLDMhG', anchorIndex: 7, anchorHash: '00g0klqo', title: 'Discussion: One stop shop' });
    assert.ok(html.includes('href="#topic/one-stop-shop/EKTAnHHWnaPK7kwLDMhG/7/00g0klqo"'), html);
    const r = runClick(onclickOf(html));
    assert.deepStrictEqual(r.calls, [['topic', 'one-stop-shop', 'EKTAnHHWnaPK7kwLDMhG', '7', '00g0klqo']]);
});

test('Continue in topic falls back to the stored topic link ids', () => {
    const html = continueLink({ origin: 'topic', topicLink: '#topic/mining/post123', title: '' });
    const r = runClick(onclickOf(html));
    assert.deepStrictEqual(r.calls, [['topic', 'mining', 'post123']]);
});

test('Continue in topic is not rendered for non-topic forum posts', () => {
    assert.strictEqual(continueLink({ origin: 'forum', topicChannel: 'mining', topicPost: 'x' }), '');
});

test('Continue in topic ids cannot break out of the click handler', () => {
    const html = continueLink({ origin: 'topic', topicChannel: "mining');alert(1)//", topicPost: 'p"x', title: 'x' });
    const click = onclickOf(html);
    assert.ok(!/alert\(|[);]\s*alert|"/.test(click), click);
    const r = runClick(click);
    assert.deepStrictEqual(r.calls, [['topic', 'miningalert1', 'px']]);
});

// popstate guard
function guardSource() {
    const src = read('app.js');
    const start = src.indexOf('// GUARD STATE: user tried to leave the app');
    assert.ok(start !== -1);
    return src.slice(start, start + 1200);
}
test('popstate exit guard only fires for the guard entry or a null state with no hash', () => {
    const g = guardSource();
    assert.ok(g.includes('if (state.guard || (!e.state && !hash)) {'), 'guard condition');
    assert.ok(!g.includes('if (!e.state || state.guard) {'), 'old guard condition still present');
});

test('popstate routes topic conversation deep links', () => {
    const src = read('app.js');
    const pop = src.indexOf("window.addEventListener('popstate', function(e) {");
    const block = src.slice(pop, src.indexOf('// Forum listing', pop));
    assert.ok(block.includes('var _topicPop = hash &&'), 'topic popstate route missing');
    const fn = slice(src, 'var _topicPop = hash &&', '// Forum listing');
    const opened = [];
    const ctx = { hash: '', CHANNELS: { mining: {}, 'faq-glossary': {} }, window: { bqOpenTopicPost: function () { opened.push([].slice.call(arguments)); } } };
    vm.createContext(ctx);
    const code = fn + '\n';
    for (const h of ['topic/mining/post123', 'topic/mining/post123/4/ab12cd34', 'topic=faq-glossary&post=abc', 'topic=faq-glossary&post=abc&i=2&h=ab12cd34', 'topic/not-a-topic/x', 'mining']) {
        ctx.hash = h;
        vm.runInContext('(function(){' + code.replace(/return;/g, 'return;') + '})()', ctx);
    }
    assert.deepStrictEqual(opened, [
        ['mining', 'post123', undefined, undefined],
        ['mining', 'post123', '4', 'ab12cd34'],
        ['faq-glossary', 'abc', undefined, undefined],
        ['faq-glossary', 'abc', '2', 'ab12cd34'],
    ]);
});

// chat announcement links (regression: these already worked)
test('chat announcement links for the topic and Pleb Talk call the in-app openers', () => {
    const src = read('global-chat.js');
    const fi = src.indexOf('function formatChatText(');
    let a = src.lastIndexOf('TIP_WALLET_INVITE_WORDS =', fi);
    a = src.lastIndexOf('\n', a) + 1;
    const b = src.indexOf('// ---- Autocomplete Engine ----', fi);
    const ctx = { console, window: {}, HASH_TARGETS: [], renderCustomEmojis: (t) => t, esc: (s) => String(s),
        _mentionRe: () => /(?!)/g, _mentionWordRe: () => /(?!)/g, _longestKnownUsername: () => null };
    vm.createContext(ctx);
    vm.runInContext(src.slice(a, b) + '\nthis.f = formatChatText;', ctx);
    const html = ctx.f('🦌 New comment in Faq glossary search ai calendar: "x" → [the topic](#topic/faq-glossary/Xz1bs8R1mYmuZKwMps0M/3/abcd1234) · [Pleb Talk](#forum/post/tdforum_faq-glossary_Xz1bs8R1mYmuZKwMps0M)');
    assert.ok(html.includes("window.bqOpenTopicPost('faq-glossary','Xz1bs8R1mYmuZKwMps0M','3','abcd1234')"), html);
    assert.ok(html.includes("window.bqOpenForumPost('tdforum_faq-glossary_Xz1bs8R1mYmuZKwMps0M')"), html);
    assert.ok(html.includes('>the topic</a>') && html.includes('>Pleb Talk</a>'), html);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
