#!/usr/bin/env node
'use strict';
// Static /premium page: standalone, card prices only, approved perks copy,
// no existing-player discount, ?src= passthrough, staging endpoint off-prod,
// no free trial copy, final-sale terms before payment, live launch gate.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'premium.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'premium.js'), 'utf8');
const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('✅ ' + name); }
    catch (e) { failed++; console.log('❌ ' + name + ': ' + e.message); }
}

test('standalone: no Firebase, no app bundle, no service worker', function () {
    ['firebase', 'ranking.js', 'utils.js', 'serviceWorker', 'sw.js'].forEach(function (w) {
        assert.strictEqual((html + js).indexOf(w), -1, w);
    });
});
test('card prices shown: $5/month, $50/year, $150 Founders, 500 seats', function () {
    assert.ok(/\$5 \/ month/.test(text));
    assert.ok(/\$50 \/ year/.test(text));
    assert.ok(/\$150 one time/.test(text));
    assert.ok(/500 seats/.test(text));
});
test('no existing-player discount and no BTC price line until enabled', function () {
    assert.ok(!/5%|5 percent|15%|existing (player|user)s? (get|save)|lock in/i.test(text));
    assert.ok(/var SHOW_BTC_LINE = false;/.test(js));
    assert.ok(/id="btcNote" hidden/.test(html));
    assert.ok(!/\$45|\$135|\$4\.50|\$42\.50|\$127\.50/.test(text));
});
test('"Choose a plan" legend is screen-reader-only, not visible', function () {
    assert.ok(/<legend class="sr">Choose a plan<\/legend>/.test(html));
    assert.ok(/legend\.sr\{[^}]*position:absolute[^}]*clip:rect\(0 0 0 0\)/.test(html));
});
test('Dec 30: What Premium includes leads with the rewards limit (Rebrand Marketing list)', function () {
    const ul = html.slice(html.indexOf('<ul class="perks">'), html.indexOf('</ul>', html.indexOf('<ul class="perks">')));
    const items = (ul.match(/<li[^>]*>[\s\S]*?<\/li>/g) || []).map(function (li) { return li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); });
    assert.deepStrictEqual(items, [
    "A higher rewards limit.",
    "The bigger Citadel parts: the Keep, the Lightning Turret and the Vault. Building opens later.",
    "100 Embers every month for Nook cosmetics.",
    "2 streak freezes a month.",
    "Premium flair and supporter badges.",
    "Private PvP rooms. Paying never changes who wins a battle.",
    "Timechain TV background audio: keep listening to Bitcoin Quest Originals when you switch apps or lock your screen.",
    "Epoch Passes: seasonal cosmetics and Embers.",
    "Go ad-free with Premium."
]);
    assert.ok(/<h2>What Premium includes<\/h2>/.test(html));
    assert.ok(html.indexOf('id="premiumIncludesFooter">Learning, quests, trivia and lesson parts stay free for everyone.</p>') !== -1);
    assert.ok(!/perk-noads/.test(ul), 'old No Ads perk line removed');
});
test('no referral-week reward and no in-app-only offers in public copy or source', function () {
    // The only allowed mention: the lifetime sats perk says referral weeks don't include it (Dec 23, 2026).
    assert.ok(!/referral|free week|1-week|one week/i.test(text.replace("Free trials and referral weeks don't include this.", '')));
    assert.ok(!/existing[- ](player|user)/i.test(html + js));
});
test('approved perks present, dropped perks absent, banned claims absent', function () {
    assert.ok(text.indexOf('Embers and Citadel cosmetics unlock with Citadel Spark on Jan 3. Every other perk starts the moment you buy.') !== -1);
    assert.ok(/Your Founders seat is held for 10 minutes once checkout opens/.test(text));
    // Phil, Dec 30: the five unbuilt perks and the held Nacho line stay off the list.
    [/pool fee/i, /username change/i, /faction change/i, /roadmap/i, /compute games/i, /nacho/i, /Higher chat limit/i, /OrangeTix/i, /Channel 22/i].forEach(function (re) {
        assert.ok(!re.test(text), 'unbuilt or dropped perk listed: ' + re);
    });
    assert.ok(!/build slot/i.test(text));
    assert.ok(!/parts? tickets?/i.test(text));
    assert.ok(!/unlimited|no ceiling|better odds|more raffle entries/i.test(text));
    // Lightning discount stays hidden behind the existing SHOW_BTC_LINE flag (off).
    assert.ok(/id="btcNote" hidden/.test(html));
    assert.ok(/var SHOW_BTC_LINE = false;/.test(js));
});
test('no free trial anywhere on the page (Phil, Nov 18)', function () {
    // The only allowed mention: the lifetime sats perk says free trials don't include it (Dec 23, 2026).
    assert.ok(!/free trial|trial/i.test(text.replace("Free trials and referral weeks don't include this.", '')), 'trial copy found');
    assert.ok(!/7-day/i.test(html + js));
    assert.ok(/Charged today, then monthly\./.test(text));
    assert.ok(/Charged today, then yearly\./.test(text));
});
test('Legal D8 terms, a required terms box and an unticked auto-renew box sit above the pay button', function () {
    const terms = html.indexOf('id="pmTerms"');
    const box = html.indexOf('id="pmAgree"');
    const auto = html.indexOf('id="pmAutoRenew"');
    const pay = html.indexOf('id="pmSubmit"');
    assert.ok(terms !== -1 && box !== -1 && auto !== -1 && pay !== -1 && terms < pay && box < pay && auto < pay);
    assert.ok(!/All sales are final/.test(text), 'old final-sale line gone');
    assert.ok(/Refunds for billing errors, such as a double charge or a charge after you canceled, or where the law requires one\./.test(text));
    assert.ok(/30 days' notice before any change to the price or the renewal terms/.test(text));
    const pricing = require('../functions/src/premiumPricing');
    assert.ok(text.indexOf(pricing.REFUND_POLICY.text) !== -1, 'page copy matches server REFUND_POLICY');
    assert.ok(text.indexOf(pricing.AUTO_RENEW_CONSENT.text) !== -1, 'page auto-renew label matches server');
    const autoTag = html.slice(html.lastIndexOf('<input', auto), html.indexOf('>', auto) + 1);
    assert.ok(!/\bchecked\b/.test(autoTag), 'auto-renew box starts unticked');
    assert.ok(/\.agree\[hidden\]\{display:none\}/.test(html), 'hidden rows really hide');
});
test("Phil Dec 17: I'm 18 or older box sits above the pay button, unticked", function () {
    const box = html.indexOf('id="pmAge18"'), btn = html.indexOf('id="pmSubmit"');
    assert.ok(box !== -1 && box < btn);
    assert.ok(text.indexOf("I'm 18 or older") !== -1);
    const tag = html.slice(html.lastIndexOf('<input', box), html.indexOf('>', box) + 1);
    assert.ok(!/\bchecked\b/.test(tag), 'starts unticked');
    assert.ok(/confirm18: true/.test(js));
});
test('L2-6: 18+ line sits above the pay button; server age reasons have copy', function () {
    const line = html.indexOf('id="pmAgeLine"'), btn = html.indexOf('id="pmSubmit"');
    assert.ok(line !== -1 && btn !== -1 && line < btn);
    assert.ok(text.indexOf('Premium is for players 18 and older.') !== -1);
    ['unconfirmed', 'under18', 'kids', 'age_18_required', 'blocked'].forEach(function (k) {
        assert.ok(new RegExp('\\b' + k + ': \\[').test(js), k);
    });
    assert.ok(js.indexOf('Premium is for players 18 and older.') !== -1);
});
test('not indexed until launch; live launch gate is closed', function () {
    assert.ok(/<meta name="robots" content="noindex,nofollow">/.test(html));
    assert.ok(/var PAGE_OPEN_ON_LIVE = false;/.test(js));
    const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
    assert.strictEqual(sitemap.indexOf('/premium'), -1);
});
test('Turnstile widget and plan values match the server', function () {
    assert.ok(/class="cf-turnstile" data-sitekey="0x4AAAAAAD-ivgpRkbXpgz86" data-action="premium_checkout"/.test(html));
    ['monthly', 'yearly', 'founders'].forEach(function (p) { assert.ok(html.indexOf('value="' + p + '"') !== -1, p); });
    assert.ok(/rail: 'card'/.test(js));
});

// Run premium.js in a tiny fake DOM to check endpoint choice, src and redirect guard.
function run(hostname, search, reply, plan, opts) {
    const o = opts || {};
    const sent = [];
    const nodes = {};
    function el(id) { return nodes[id] || (nodes[id] = { id: id, hidden: true, disabled: false, value: '', textContent: '', className: '', focus: function () {}, appendChild: function () {} }); }
    let submit = null;
    const form = el('premiumForm');
    form.addEventListener = function (t, fn) { if (t === 'submit') submit = fn; };
    form.querySelector = function (sel) { return sel.indexOf('plan') !== -1 ? { value: plan || 'yearly' } : null; };
    el('pmEmail').value = 'buyer@example.com';
    el('pmAgree').checked = o.agree !== false;
    el('pmAutoRenew').checked = o.autoRenew !== false;
    el('pmAge18').checked = o.age18 !== false;
    el('pmCheckout').hidden = false;
    let assigned = null;
    const ctx = {
        location: { hostname: hostname, search: search, assign: function (u) { assigned = u; } },
        URLSearchParams: URLSearchParams,
        document: { getElementById: el, createElement: function () { return {}; }, head: { appendChild: function () {} } },
        window: { turnstile: { getResponse: function () { return 'tok'; }, reset: function () {} } },
        fetch: function (url, init) { sent.push({ url: url, body: JSON.parse(init.body) }); return Promise.resolve({ json: function () { return Promise.resolve(reply); } }); },
    };
    vm.runInNewContext(o.js || js, ctx);
    submit({ preventDefault: function () {} });
    return new Promise(function (r) { setTimeout(function () { r({ sent: sent, assigned: assigned, msg: el('pmMsg'), nodes: nodes }); }, 20); });
}

(async function () {
    const okReply = { ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_1' };
    const a = await run('preview1.bitcoin-quest.pages.dev', '?src=YT-1217', okReply);
    test('preview host posts to staging with src tag', function () {
        assert.strictEqual(a.sent[0].url, 'https://us-central1-bitcoin-quest-staging.cloudfunctions.net/premiumPublicCheckout');
        assert.deepStrictEqual(a.sent[0].body, { plan: 'yearly', rail: 'card', email: 'buyer@example.com', turnstileToken: 'tok', acceptTerms: true, autoRenewConsent: true, confirm18: true, src: 'yt-1217' });
        assert.strictEqual(a.assigned, okReply.url);
    });
    const closed = await run('bitcoineducation.quest', '', okReply);
    test('live host: checkout closed until PAGE_OPEN_ON_LIVE (no post, no redirect)', function () {
        assert.strictEqual(closed.sent.length, 0);
        assert.strictEqual(closed.assigned, null);
        assert.strictEqual(closed.nodes.pmCheckout.hidden, true);
        assert.strictEqual(closed.nodes.pmClosed.hidden, false);
    });
    const openJs = js.replace('var PAGE_OPEN_ON_LIVE = false;', 'var PAGE_OPEN_ON_LIVE = true;');
    const b = await run('bitcoineducation.quest', '?src=%3Cscript%3E', okReply, null, { js: openJs });
    test('live host (after launch OK) posts to live; bad src dropped', function () {
        assert.strictEqual(b.sent[0].url, 'https://us-central1-bitcoin-education-archive.cloudfunctions.net/premiumPublicCheckout');
        assert.ok(!('src' in b.sent[0].body));
    });
    const c = await run('bitcoin-quest-staging.web.app', '', { ok: true, url: 'https://evil.example/pay' });
    test('never redirects anywhere but Stripe Checkout', function () {
        assert.strictEqual(c.assigned, null);
    });
    const d = await run('bitcoin-quest-staging.web.app', '', { ok: false, reason: 'checkout_closed' });
    test('closed checkout shows a friendly message', function () {
        assert.ok(/opens soon/.test(d.msg.textContent));
    });
    const noBox = await run('dev.bitcoineducation.quest', '', okReply, 'monthly', { agree: false });
    test('unticked terms box: no post, friendly message', function () {
        assert.strictEqual(noBox.sent.length, 0);
        assert.ok(/agree to the terms/i.test(noBox.msg.textContent));
    });
    const noAuto = await run('dev.bitcoineducation.quest', '', okReply, 'monthly', { autoRenew: false });
    test('Legal D8: unticked auto-renew box: no post, friendly message', function () {
        assert.strictEqual(noAuto.sent.length, 0);
        assert.ok(/auto-renew box/i.test(noAuto.msg.textContent));
    });
    const noAge = await run('dev.bitcoineducation.quest', '', okReply, 'yearly', { age18: false });
    test("Phil Dec 17: unticked I'm 18 or older box: no post, 18+ message", function () {
        assert.strictEqual(noAge.sent.length, 0);
        assert.strictEqual(noAge.msg.textContent, 'Premium is for players 18 and older.');
    });
    const f = await run('bitcoineducation.quest', '?src=yt-1217', okReply, 'founders', { js: openJs });
    test("Founders goes to app sign-in (with src), never the public email checkout", function () {
        assert.strictEqual(f.sent.length, 0);
        assert.strictEqual(f.assigned, '/?premium=founders&src=yt-1217');
        assert.ok(/Sign in to Bitcoin Quest to buy/.test(text));
    });
    const g = await run('bitcoin-quest-staging.web.app', '', { ok: false, reason: 'rate_limited_global' });
    test('global cap and Founders reasons have friendly messages', function () {
        assert.ok(/busy/.test(g.msg.textContent));
        ['founders_sign_in', 'founders_busy', 'hold_exists_ip', 'rate_limited_global'].forEach(function (k) { assert.ok(js.indexOf(k + ':') !== -1, k); });
    });

    const signIn = await run('bitcoin-quest-staging.web.app', '', { ok: true, signInRequired: true, url: null, message: 'Sign in to Bitcoin Quest to continue with this email.' }, 'monthly');
    const legacyPortal = await run('bitcoin-quest-staging.web.app', '', { ok: true, portal: true, url: null }, 'monthly');
    test('R3-L1: signInRequired with no URL tells the buyer to sign in, like the portal case', function () {
        assert.strictEqual(signIn.assigned, null);
        assert.strictEqual(signIn.msg.textContent, 'Sign in to Bitcoin Quest to continue with this email.');
        assert.strictEqual(signIn.msg.textContent, legacyPortal.msg.textContent);
        assert.strictEqual(signIn.msg.className, legacyPortal.msg.className);
        assert.strictEqual(signIn.nodes.pmSubmit.disabled, false);
        assert.strictEqual(signIn.sent.length, 1);
    });
    const unsafe = await run('bitcoin-quest-staging.web.app', '', { ok: false, signInRequired: true, url: null, reason: 'checkout_closed' }, 'monthly');
    test('R3-L1: signInRequired on a failed response still shows the error', function () {
        assert.strictEqual(unsafe.assigned, null);
        assert.ok(/opens soon/.test(unsafe.msg.textContent));
    });

    function loadReturn(search, href) {
        const nodes = {};
        function el(id) {
            return nodes[id] || (nodes[id] = { id: id, hidden: true, disabled: false, value: '', textContent: '', className: '', checked: false, children: [],
                focus: function () {}, appendChild: function (c) { this.children.push(c); return c; }, addEventListener: function (t, fn) { this['on' + t] = fn; } });
        }
        const form = el('premiumForm');
        form.addEventListener = function () {};
        form.querySelector = function () { return null; };
        el('pmReceived').hidden = true;
        el('pmReceivedPlan').hidden = true;
        el('pmReceivedPlan').textContent = '';
        el('pmCheckout').hidden = false;
        const replaced = [];
        const ctx = {
            location: { hostname: 'premium-322.bq-staging.pages.dev', search: search, href: href || ('https://premium-322.bq-staging.pages.dev/premium' + search), pathname: '/premium', hash: '', assign: function (u) { ctx.assigned = u; } },
            URL: URL,
            URLSearchParams: URLSearchParams,
            history: { replaceState: function (st, t, url) { replaced.push(url); }, state: null },
            document: { getElementById: el, createElement: function () { return {}; }, head: { appendChild: function () {} } },
            window: { history: { replaceState: function (st, t, url) { replaced.push(url); } } },
        };
        ctx.window.history = ctx.history;
        vm.runInNewContext(js, ctx);
        return { nodes: nodes, replaced: replaced, assigned: ctx.assigned, ctx: ctx };
    }

    test('public success, signed-out: Payment received, allowlisted plan, no URL params in the DOM', function () {
        const q = '?premium=success&order=ord_SECRET123&email=victim@example.com&name=Alice&amount=47.50&session_id=cs_test_SECRET&plan=yearly';
        const r = loadReturn(q);
        const rec = r.nodes.pmReceived;
        const plan = r.nodes.pmReceivedPlan;
        assert.strictEqual(rec.hidden, false);
        assert.strictEqual(plan.hidden, false);
        assert.strictEqual(plan.textContent, 'yearly');
        assert.strictEqual(r.nodes.pmReceivedTitle ? r.nodes.pmReceivedTitle.textContent : 'Payment received', 'Payment received');
        assert.ok(html.indexOf('Sign in with the email you paid with to claim your Premium') !== -1);
        assert.strictEqual(r.nodes.pmCheckout.hidden, true);
        assert.strictEqual(r.nodes.premiumForm.hidden, true);
        const dumped = JSON.stringify(r.nodes);
        ['ord_SECRET123', 'victim@example.com', 'Alice', '47.50', 'cs_test_SECRET'].forEach(function (bad) {
            assert.strictEqual(dumped.indexOf(bad), -1, 'leaked ' + bad);
        });
        assert.ok(r.replaced.length);
        assert.ok(r.replaced.every(function (u) { return !/ord_SECRET123|victim@example.com|plan=yearly|premium=success/.test(u); }));
        r.nodes.pmSignIn.onclick();
        assert.strictEqual(r.ctx.assigned, '/?premium=success&plan=yearly');
    });

    test('public success: unknown plan shows no plan name and does not echo the raw param', function () {
        const r = loadReturn('?premium=success&plan=enterprise&order=ord_LEAK');
        assert.strictEqual(r.nodes.pmReceived.hidden, false);
        assert.strictEqual(r.nodes.pmReceivedPlan.textContent, '');
        assert.strictEqual(r.nodes.pmReceivedPlan.hidden, true);
        const dumped = JSON.stringify(r.nodes);
        assert.strictEqual(dumped.indexOf('enterprise'), -1);
        assert.strictEqual(dumped.indexOf('ord_LEAK'), -1);
        r.nodes.pmSignIn.onclick();
        assert.strictEqual(r.ctx.assigned, '/?premium=success');
    });

    test('public Payment received screen has 44px Sign in and light/dark styles', function () {
        assert.ok(/#pmReceived \.signin\{min-height:44px;min-width:44px/.test(html));
        assert.ok(/@media \(prefers-color-scheme: light\)/.test(html));
        assert.ok(html.indexOf('Payment received') !== -1);
        assert.ok(/premium\.js\?v=20261231_v2954/.test(html));
    });

    test("Legal Founders' line (L5) is in the page, hidden until Founders' Lifetime is selected; shared text unchanged", function () {
        const pricing = require('../functions/src/premiumPricing');
        const L = pricing.FOUNDERS_REFUND_POLICY.text;
        assert.ok(/^One-time payment\. No auto-renew\. Refunds for billing errors/.test(L));
        assert.ok(html.indexOf('<span id="pmTermsFounders" hidden>' + L + '</span>') !== -1, 'Founders span hidden by default');
        assert.ok(html.indexOf('<span id="pmTermsShared">') !== -1, 'shared span present');
        assert.ok(js.indexOf('sharedEl.hidden = founders;') !== -1 && js.indexOf('foundersEl.hidden = !founders;') !== -1);
    });

    test("Legal Founders' line shows on /premium only while Founders' Lifetime is picked", function () {
        const nodes = {};
        const listeners = {};
        const plan = { value: 'monthly' };
        function el(id) { return nodes[id] || (nodes[id] = { id: id, hidden: false, value: '', textContent: '', appendChild: function () {}, addEventListener: function () {} }); }
        const form = el('premiumForm');
        form.addEventListener = function (t, fn) { (listeners[t] = listeners[t] || []).push(fn); };
        form.querySelector = function () { return { value: plan.value }; };
        const ctx = {
            location: { hostname: 'bitcoin-quest-staging.web.app', search: '', href: 'https://bitcoin-quest-staging.web.app/premium', pathname: '/premium', hash: '', assign: function () {} },
            URL: URL, URLSearchParams: URLSearchParams,
            history: { replaceState: function () {}, state: null },
            document: { getElementById: el, createElement: function () { return {}; }, head: { appendChild: function () {} } },
            window: {},
        };
        vm.runInNewContext(js, ctx);
        assert.strictEqual(nodes.pmTermsShared.hidden, false);
        assert.strictEqual(nodes.pmTermsFounders.hidden, true);
        function pick(v) { plan.value = v; (listeners.change || []).forEach(function (fn) { fn({ target: { name: 'plan' } }); }); }
        pick('founders');
        assert.strictEqual(nodes.pmTermsShared.hidden, true);
        assert.strictEqual(nodes.pmTermsFounders.hidden, false);
        pick('yearly');
        assert.strictEqual(nodes.pmTermsShared.hidden, false);
        assert.strictEqual(nodes.pmTermsFounders.hidden, true);
    });

test('Dec 30: premium.html lists the Rebrand Marketing What Premium includes lines, in order', function () {
    const ul = html.slice(html.indexOf('<ul class="perks">'), html.indexOf('</ul>', html.indexOf('<ul class="perks">')));
    const items = (ul.match(/<li[^>]*>[\s\S]*?<\/li>/g) || []).map(function (li) { return li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); });
    assert.strictEqual(items[0], 'A higher rewards limit.');
    assert.strictEqual(items.length, 9);
    assert.deepStrictEqual(items, [
    "A higher rewards limit.",
    "The bigger Citadel parts: the Keep, the Lightning Turret and the Vault. Building opens later.",
    "100 Embers every month for Nook cosmetics.",
    "2 streak freezes a month.",
    "Premium flair and supporter badges.",
    "Private PvP rooms. Paying never changes who wins a battle.",
    "Timechain TV background audio: keep listening to Bitcoin Quest Originals when you switch apps or lock your screen.",
    "Epoch Passes: seasonal cosmetics and Embers.",
    "Go ad-free with Premium."
]);
});
test('Dec 23: Legal terms and the 18+ box are unchanged', function () {
    assert.ok(html.indexOf('<p class="terms" id="pmTerms"><span id="pmTermsShared">Refunds for billing errors, such as a double charge or a charge after you canceled, or where the law requires one.') !== -1);
    assert.ok(html.indexOf('<p class="terms" id="pmAgeLine">Premium is for players 18 and older.</p>') !== -1);
    assert.ok(html.indexOf('<label class="agree" id="pmAge18Row"><input type="checkbox" id="pmAge18" name="confirm18" required> I\'m 18 or older</label>') !== -1);
});

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();