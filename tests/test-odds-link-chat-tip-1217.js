#!/usr/bin/env node
'use strict';
// P2 odds transparency + chat and tipping (Dec 17, 2026):
// 1. Timelines & Odds link under the home patch notes banner.
// 2. resets.html explains the server CSPRNG and links the public roll code.
// 3. Admins skip the chat send cooldown; everyone else keeps it.
// 4. @mention notices: no self, no blocked, per-pair cooldown, per-message cap.
// 5. Tip screen invite: posts "Hey @x, @y wants to tip you, add a lightning wallet",
//    links to the Lightning wallet screen, and has a cooldown.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.stack || e)); }
}
function between(src, a, b) {
    const i = src.indexOf(a);
    assert.ok(i !== -1, 'marker missing: ' + a);
    const j = src.indexOf(b, i + a.length);
    assert.ok(j !== -1, 'end marker missing: ' + b);
    return src.slice(i, j);
}

// ---------- 1. Home link ----------
const html = read('index.html');
test('index.html and 404.html stay identical', () => {
    assert.strictEqual(html, read('404.html'));
});
test('Timelines & Odds link sits inside the Bitcoin block card', () => {
    const cardAt = html.indexOf('<section class="bq-rail-card" id="bqRailBtcCard">');
    const cardEnd = html.indexOf('</section>', cardAt);
    const rowAt = html.indexOf('<p id="homeOddsLinkRow">');
    assert.ok(cardAt !== -1 && cardEnd !== -1 && rowAt !== -1);
    assert.ok(rowAt > cardAt && rowAt < cardEnd, 'inside the Bitcoin card');
    assert.ok(rowAt > html.indexOf('id="bqRailBlock"', cardAt), 'after the block height');
    assert.strictEqual(html.split('id="homeOddsLink"').length, 2, 'one main link only');
    const row = html.slice(rowAt, html.indexOf('</p>', rowAt));
    assert.ok(row.includes('<a id="homeOddsLink" href="/resets.html">'));
    assert.ok(row.includes('Timelines &amp; Odds'));
    assert.strictEqual(html.split('id="homeOddsLinkRow"').length, 2, 'one row only');
});
test('the link is outside #homeHero and is not moved into the hidden More list', () => {
    const topic = html.indexOf('id="homeTopicCount"');
    const heroClose = html.indexOf('</div>', topic);
    assert.ok(html.indexOf('id="homeOddsLinkRow"') < html.indexOf('<div id="homeHero">') && html.indexOf('<aside id="bqRailRight"') < html.indexOf('id="homeOddsLinkRow"'), 'in the right rail, not the hero');
    const moveList = between(html, "var more = document.getElementById('homeMore');", '.forEach(function (id)');
    assert.ok(!moveList.includes('homeOddsLinkRow'));
    assert.ok(html.includes('#homeOddsLinkRow { width:100%;'));
});
test('the older Resets link in the More list is kept', () => {
    assert.ok(html.includes('id="resetsTimelinesLink" href="/resets.html"'));
});
test('guided tour hides the new row with the patch notes while pending', () => {
    const core = require(path.join(ROOT, 'guided-tour.js'));
    assert.ok(core.HIDDEN_WHILE_PENDING.includes('#homeOddsLinkRow'));
    assert.ok(core.HIDDEN_WHILE_PENDING.includes('#patchNotesBanner'));
});

// ---------- 2. resets.html ----------
const resets = read('resets.html');
const REPO = 'https://github.com/NEEDcreations/Bitcoin-Quest';
const linked = [...resets.matchAll(/href="https:\/\/github\.com\/NEEDcreations\/Bitcoin-Quest\/blob\/gh-pages\/([^"]+)"/g)].map((m) => m[1]);
test('resets.html states server-side CSPRNG randomness', () => {
    const box = between(resets, '<div class="callout" id="randomness">', '</div>');
    assert.ok(box.includes('True cryptographic randomness'));
    assert.ok(box.includes('(CSPRNG)'));
    assert.ok(box.includes('<code>crypto.randomInt</code>'));
    assert.ok(box.includes('<code>crypto.randomBytes</code>'));
    assert.ok(box.includes('never <code>Math.random</code>'));
    assert.ok(resets.includes('<a href="#randomness">Randomness</a>'));
    assert.ok(resets.indexOf('id="randomness"') > resets.indexOf('id="odds"'));
});
test('resets.html links the public repo and every roll file, and the files exist', () => {
    assert.ok(resets.includes('href="' + REPO + '"'));
    assert.deepStrictEqual(linked.sort(), ['functions/index.js', 'functions/src/cipherReward.js', 'functions/src/giftRoll.js', 'functions/src/satoshiFavor.js']);
    linked.forEach((f) => assert.ok(fs.existsSync(path.join(ROOT, f)), f));
    assert.ok(!/\u2014/.test(between(resets, 'id="randomness"', '</div>')), 'no em-dash');
});
const idx = read('functions/index.js');
const spin = between(idx, 'exports.dailySpin = functionsV1.https.onCall', 'exports.pvpStoreAnswerKey');
test('daily spin rolls with crypto.randomInt, not Math.random', () => {
    assert.ok(!spin.includes('Math.random'));
    assert.ok(spin.includes("require('crypto').randomInt(0, SPIN_RAND_SPAN) / SPIN_RAND_SPAN"));
    assert.ok(spin.includes('const SPIN_RAND_SPAN = 0xFFFFFFFFFFFF;'));
    assert.ok(spin.includes('let roll = spinUnitRandom() * totalWeight;'));
});
test('daily spin weighted pick still matches the weights', () => {
    const fnSrc = between(spin, '    const SPIN_RAND_SPAN', '\n    }\n\n') + '\n    }\n';
    const box = { require: require, out: null };
    vm.runInNewContext(fnSrc + '\nout = { spinUnitRandom: spinUnitRandom, weightedRandom: weightedRandom };', box);
    for (let i = 0; i < 2000; i++) { const u = box.out.spinUnitRandom(); assert.ok(u >= 0 && u < 1, String(u)); }
    const table = [{ k: 'a', weight: 3 }, { k: 'b', weight: 1 }];
    const n = { a: 0, b: 0 };
    for (let i = 0; i < 20000; i++) n[box.out.weightedRandom(table).k]++;
    const share = n.a / 20000;
    assert.ok(share > 0.72 && share < 0.78, 'a share ' + share);
});
test('the other linked roll code uses crypto, not Math.random', () => {
    ['functions/src/giftRoll.js', 'functions/src/cipherReward.js', 'functions/src/satoshiFavor.js'].forEach((f) => {
        const src = read(f);
        assert.ok(!src.includes('Math.random'), f);
        assert.ok(src.includes('crypto.randomInt'), f);
    });
    const raffle = between(idx, 'function secureRandInt(max)', 'const pick = secureRandInt(total);');
    assert.ok(raffle.includes('crypto.randomBytes') && !raffle.includes('Math.random'));
});

// ---------- global-chat.js sandbox ----------
function noop() {}
function loadChat() {
    const ctx = vm.createContext({
        document: { addEventListener: noop, removeEventListener: noop, getElementById: () => null, createElement: () => ({ style: {}, appendChild: noop, addEventListener: noop }) },
        console: { log: noop, warn: noop, error: noop },
        setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
        navigator: { userAgent: '' }, location: { hash: '', pathname: '/' },
        history: { pushState: noop, replaceState: noop },
        localStorage: { getItem: () => null, setItem: noop },
        fetch: () => Promise.resolve({ json: () => ({}) }),
        addEventListener: noop, removeEventListener: noop, innerWidth: 1024, innerHeight: 800,
    });
    ctx.window = ctx;
    const raw = read('global-chat.js').replace('var _chatUsers = {};', 'var _chatUsers = window.__testChatUsers = {};');
    for (let attempt = 0; attempt < 12; attempt++) {
        try { vm.runInContext(raw, ctx, { filename: 'global-chat.js' }); break; }
        catch (err) {
            const missing = String(err && err.message || '').match(/^(\w+) is not defined$/);
            if (!missing || attempt === 11) throw err;
            ctx[missing[1]] = noop;
        }
    }
    return ctx;
}
const chat = loadChat();
const chatSrc = read('global-chat.js');

// ---------- 3. Admin rate limit ----------
test('non-admins keep the 3 second send cooldown', () => {
    chat._isAdminClaim = false;
    assert.strictEqual(chat._gcSendTooSoon(1000), true);
    assert.strictEqual(chat._gcSendTooSoon(5000), false);
    chat._isAdminClaim = 'true';
    assert.strictEqual(chat._gcSendTooSoon(1000), true, 'only the boolean claim counts');
});
test('admins (verified claim true) are never rate limited', () => {
    chat._isAdminClaim = true;
    assert.strictEqual(chat._gcSendTooSoon(1), false);
    assert.strictEqual(chat._gcSendTooSoon(2999), false);
    chat._isAdminClaim = false;
});
test('every chat send path uses the shared cooldown check', () => {
    assert.strictEqual((chatSrc.match(/if \(_gcSendTooSoon\(now\)\) \{/g) || []).length, 3);
    assert.strictEqual((chatSrc.match(/now - _lastSendTime < RATE_LIMIT_MS/g) || []).length, 1, 'only inside the helper');
    const helper = between(chatSrc, 'function _gcSendTooSoon(now) {', '\n}');
    assert.ok(helper.includes('window._isAdminClaim === true'));
});
test('chat create rules gained nothing an admin flag could spoof', () => {
    const rules = read('firestore.rules');
    const chatRule = between(rules, 'match /global_chat/{msgId}', 'match /notifications/{notifId}');
    assert.ok(!/isChatAdmin|_isAdminClaim/.test(chatRule));
});

// ---------- 4. Mentions ----------
const notifSrc = read('notifications.js');
function loadNotify(opts) {
    const writes = [];
    let clock = opts.now || 1000000;
    const box = {
        writes: writes,
        Date: { now: () => clock },
        auth: { currentUser: { uid: 'me1' } },
        db: { collection: (c) => ({ add: (d) => { writes.push([c, d]); return Promise.resolve({}); } }) },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
        localStorage: { getItem: () => opts.mode || null },
    };
    box.window = box;
    box.window.isUserBlocked = (uid) => (opts.blocked || []).indexOf(uid) !== -1;
    vm.createContext(box);
    vm.runInContext(between(notifSrc, '// Social notices written by another', 'function notifCardHtml(') +
        between(notifSrc, '// Notify @mention in global chat', '// Tab switching UI') +
        '\nwindow.__listed = notifListedInMode;', box);
    box.tick = (ms) => { clock += ms; };
    return box;
}
test('mention notifies the tagged user once with the chat_mention type', () => {
    const b = loadNotify({});
    b.notifyChatMention('them1', 'Ada', 'hi @them1');
    assert.strictEqual(b.writes.length, 1);
    assert.strictEqual(b.writes[0][0], 'notifications');
    assert.strictEqual(b.writes[0][1].type, 'chat_mention');
    assert.strictEqual(b.writes[0][1].recipientId, 'them1');
    assert.strictEqual(b.writes[0][1].senderId, 'me1');
    assert.ok(b.writes[0][1].message.length <= 200);
});
test('tagging yourself sends nothing', () => {
    const b = loadNotify({});
    b.notifyChatMention('me1', 'Ada', 'hi');
    assert.strictEqual(b.writes.length, 0);
});
test('a user you blocked is not notified by you', () => {
    const b = loadNotify({ blocked: ['them1'] });
    b.notifyChatMention('them1', 'Ada', 'hi');
    assert.strictEqual(b.writes.length, 0);
});
test('repeat tags of the same person are held for a minute', () => {
    const b = loadNotify({});
    b.notifyChatMention('them1', 'Ada', 'one');
    b.notifyChatMention('them1', 'Ada', 'two');
    b.notifyChatMention('them2', 'Ada', 'other person');
    assert.strictEqual(b.writes.length, 2);
    b.tick(59999);
    b.notifyChatMention('them1', 'Ada', 'three');
    assert.strictEqual(b.writes.length, 2);
    b.tick(2);
    b.notifyChatMention('them1', 'Ada', 'four');
    assert.strictEqual(b.writes.length, 3);
});
test('notices from a sender the recipient blocked stay hidden', () => {
    const b = loadNotify({ blocked: ['bad1'] });
    assert.strictEqual(b.__listed({ type: 'chat_mention', senderId: 'bad1' }), false);
    assert.strictEqual(b.__listed({ type: 'chat_mention', senderId: 'good1' }), true);
    assert.strictEqual(b.__listed({ type: 'reward', senderId: 'system' }), true);
    assert.strictEqual(b.__listed({ type: 'reward' }), true);
});
test('one message notifies at most 5 tagged users', () => {
    assert.ok(chatSrc.includes('var CHAT_MENTION_NOTIFY_CAP = 5;'));
    assert.ok(chatSrc.includes('_mti < _mentionTargets.length && _mti < CHAT_MENTION_NOTIFY_CAP; _mti++'));
});

// ---------- 5. Tip invite ----------
const LT = read('lightning-tips.js.src');
function loadInvite(o) {
    o = o || {};
    const posts = [], notes = [], toasts = [], store = {};
    let clock = o.now || 5000000000;
    const box = {
        Date: { now: () => clock }, JSON: JSON, Promise: Promise, String: String, Object: Object,
        auth: { currentUser: o.anon ? { uid: 'me1', isAnonymous: true } : { uid: 'me1', isAnonymous: false } },
        currentUser: { username: o.username === undefined ? 'Sender Y' : o.username },
        db: { collection: (c) => ({ add: (d) => { posts.push([c, d]); return o.fail ? Promise.reject(new Error('denied')) : Promise.resolve({ id: 'm' + posts.length }); } }) },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
        localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
        showToast: (m) => toasts.push(m),
    };
    box.window = box;
    box.window.isUserBlocked = (uid) => (o.blocked || []).indexOf(uid) !== -1;
    box.window.notifyChatMention = (uid, name, preview) => notes.push([uid, name, preview]);
    vm.createContext(box);
    vm.runInContext(between(LT, 'var TIP_UID_RE', 'var TIP_BOLT11_RE') + between(LT, '// \u2500\u2500\u2500 Invite to add a Lightning wallet', '// \u2500\u2500\u2500 Tip options'), box);
    box.posts = posts; box.notes = notes; box.toasts = toasts; box.store = store;
    box.tick = (ms) => { clock += ms; };
    return box;
}
const results = [];
function runAsync(name, fn) { results.push(fn().then(() => { passed++; console.log('  ok ' + name); }, (e) => { failed++; console.log('  FAIL ' + name + ': ' + (e && e.stack || e)); })); }

test('invite text is the exact requested line', () => {
    const b = loadInvite();
    assert.strictEqual(b.bqTipWalletInviteText('Target X', 'Sender Y'), 'Hey @Target X, @Sender Y wants to tip you, add a lightning wallet');
});
runAsync('invite posts one plain chat message and notifies the tagged player', async () => {
    const b = loadInvite();
    const r = await b.bqTipWalletInvite({ uid: 'target1', name: 'Target X' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(b.posts.length, 1);
    assert.strictEqual(b.posts[0][0], 'global_chat');
    const d = b.posts[0][1];
    assert.deepStrictEqual(Object.keys(d).sort(), ['isNachoAuto', 'name', 'text', 'ts', 'uid']);
    assert.strictEqual(d.uid, 'me1');
    assert.strictEqual(d.name, 'Sender Y');
    assert.strictEqual(d.isNachoAuto, false);
    assert.strictEqual(d.text, 'Hey @Target X, @Sender Y wants to tip you, add a lightning wallet');
    assert.ok(d.text.length <= 300);
    assert.deepStrictEqual(b.notes, [['target1', 'Sender Y', d.text.substring(0, 60)]]);
});
runAsync('invite cooldown: 5 minutes for any invite, a day for the same player', async () => {
    const b = loadInvite();
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target1', name: 'T1' })).ok, true);
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target2', name: 'T2' })).reason, 'cooldown');
    b.tick(5 * 60 * 1000);
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target1', name: 'T1' })).reason, 'cooldown_pair');
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target2', name: 'T2' })).ok, true);
    b.tick(24 * 60 * 60 * 1000);
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target1', name: 'T1' })).ok, true);
    assert.strictEqual(b.posts.length, 3);
});
runAsync('invite refuses self, blocked, anonymous, no username and bad ids', async () => {
    assert.strictEqual((await loadInvite().bqTipWalletInvite({ uid: 'me1', name: 'Me' })).reason, 'target');
    assert.strictEqual((await loadInvite({ blocked: ['target1'] }).bqTipWalletInvite({ uid: 'target1', name: 'T' })).reason, 'blocked');
    assert.strictEqual((await loadInvite({ anon: true }).bqTipWalletInvite({ uid: 'target1', name: 'T' })).reason, 'auth');
    assert.strictEqual((await loadInvite({ username: '' }).bqTipWalletInvite({ uid: 'target1', name: 'T' })).reason, 'username');
    assert.strictEqual((await loadInvite().bqTipWalletInvite({ uid: 'bad id<', name: 'T' })).reason, 'target');
    assert.strictEqual((await loadInvite().bqTipWalletInvite({ uid: 'target1', name: '' })).reason, 'target');
    const b = loadInvite();
    await b.bqTipWalletInvite({ uid: 'me1', name: 'Me' });
    assert.strictEqual(b.posts.length, 0);
});
runAsync('a failed post still keeps the cooldown and says so', async () => {
    const b = loadInvite({ fail: true });
    const r = await b.bqTipWalletInvite({ uid: 'target1', name: 'T' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'write');
    assert.strictEqual(b.notes.length, 0);
    assert.strictEqual((await b.bqTipWalletInvite({ uid: 'target1', name: 'T' })).reason, 'cooldown');
});
test('tip screen shows the invite button only in the no Lightning Address panels', () => {
    const btn = between(LT, 'function tipInviteButton(opts) {', '\n}');
    assert.ok(btn.includes('data-tip-action="invite"'));
    assert.ok(btn.includes('tipUidOk('));
    assert.ok(!/recipientName|recipientUid \+|\+ opts\./.test(btn.replace("String(opts.recipientUid || '')", '')), 'no names or ids in markup');
    assert.strictEqual((LT.match(/tipInviteButton\(opts\) \+/g) || []).length, 2);
    const noWallet = between(LT, "Can\\'t tip yet", '} catch(e) {');
    assert.ok(noWallet.includes('tipInviteButton(opts)') && noWallet.includes('tipBindDm(res, opts, amount);'));
    const weblnPanel = between(LT, 'No Lightning Address found', 'tipBindDm(res, opts, amount);');
    assert.ok(weblnPanel.includes('tipInviteButton(opts)'));
});
test('invite button routes through tipBindDm with the in-memory uid and name', () => {
    const calls = [];
    const box = { window: null, console: console, Promise: Promise };
    box.window = box;
    box.bqTipWalletInvite = (t) => { calls.push(t); return Promise.resolve({ ok: true }); };
    vm.createContext(box);
    vm.runInContext(between(LT, 'var TIP_UID_RE', 'var TIP_BOLT11_RE') + between(LT, 'function tipBindDm(', '\n}\n') + '\n}\nwindow.__bind = tipBindDm;', box);
    let handler = null;
    const res = { addEventListener: (ev, fn) => { handler = fn; }, contains: () => true };
    box.__bind(res, { recipientUid: 'target1', recipientName: 'Target X' }, 21);
    const el = { disabled: false, getAttribute: (a) => (a === 'data-tip-action' ? 'invite' : null) };
    handler({ target: { closest: () => el } });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [{ uid: 'target1', name: 'Target X' }]);
    assert.strictEqual(el.disabled, true);
    handler({ target: { closest: () => el } });
    assert.strictEqual(calls.length, 1, 'no double post while in flight');
});
const escChat = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
test('the invite renders a safe link to the Lightning wallet screen', () => {
    const out = chat.formatChatText(escChat('Hey @Target X, @Sender Y wants to tip you, add a lightning wallet'));
    assert.ok(out.includes('data-bq-ln-setup="1"'));
    assert.ok(out.includes("go(\\'lightning\\')") || out.includes("go('lightning')"));
    assert.ok(out.includes('>add a lightning wallet</a>'));
    assert.ok(!out.includes('%%INAPPLINK'));
});
test('hostile names stay escaped text, and other messages get no link', () => {
    const out = chat.formatChatText(escChat('Hey @<img src=x onerror=alert(1)>, @"><script>x<\/script> wants to tip you, add a lightning wallet'));
    assert.ok(!/<img|<script/i.test(out));
    assert.ok(out.includes('data-bq-ln-setup="1"'));
    const plain = chat.formatChatText(escChat('please add a lightning wallet'));
    assert.ok(!plain.includes('data-bq-ln-setup'));
    const mid = chat.formatChatText(escChat('Hey @a, @b wants to tip you, add a lightning wallet now'));
    assert.ok(!mid.includes('data-bq-ln-setup'));
});
test('the link markup is a constant with no message text inside', () => {
    const link = between(chatSrc, "var TIP_WALLET_INVITE_LINK = '", "';\n");
    assert.ok(link.includes("' + TIP_WALLET_INVITE_WORDS + '"));
    assert.ok(!/ \+ /.test(link.replace("' + TIP_WALLET_INVITE_WORDS + '", '')), 'only the fixed words are joined in');
});

Promise.all(results).then(() => {
    console.log('\nodds-link-chat-tip-1217: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
