// Citadel shop client: Premium gate, weekly cap, lesson parts, footer, flags, SW pin. No network.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function read(f) { return fs.readFileSync(path.join(root, f), 'utf8'); }

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const src = read('citadel-shop.js');
const sandbox = { window: {}, console: console };
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'citadel-shop.js' });
const CS = sandbox.window.CitadelShop;
const NOW = Date.parse('2026-11-19T13:00:00Z');
const OLD = NOW - 30 * 86400000;
// Server access answer used by the view tests (final split, Dec 23).
const ACCESS = { buildings: { walls: 'everyone', tower: 'everyone', turret: 'premium', vault: 'premium', keep: 'premium' },
    lessonParts: { lesson_walls: 'everyone', lesson_tower: 'everyone', lesson_turret: 'premium', lesson_vault: 'premium', lesson_keep: 'premium' } };
function view(u, flags, extra) { return CS.computeView(u, Object.assign({ now: NOW, signedIn: true, flags: flags || CS.DEFAULT_FLAGS, open: true, buildOpen: true, access: ACCESS, premiumAvailable: true }, extra || {})); }
function html(u, flags, extra) { return CS.renderHtml(view(u, flags, extra)); }

const ALL_LESSONS = { lesson_walls: true, lesson_turret: true, lesson_vault: true, lesson_tower: true, lesson_keep: true };
const free = { orangeTickets: 500, created: OLD, citadel: { lessonParts: ALL_LESSONS } };
const prem = { orangeTickets: 210, created: OLD, premium: { active: true },
    citadel: { stages: { walls: 4, turret: 2, vault: 1 }, weekSpent: 45, lessonParts: ALL_LESSONS } };

test('footer battle line is exact', () => {
    assert.strictEqual(CS.CONFIG.BATTLE_LINE, 'Paying never buys wins or influence.');
    [free, prem].forEach(u => {
        assert.ok(html(u).includes('<p class="cs-foot" data-cs-battle="1">Paying never buys wins or influence.</p>'));
    });
});

test('referral-week flag defaults off', () => {
    assert.strictEqual(CS.DEFAULT_FLAGS.referralWeekPremiumBuy, false);
    assert.strictEqual(view(free).referralWeek, false);
    assert.ok(!html(free).includes('data-cs-referral'));
    assert.ok(src.includes('referralWeekPremiumBuy: d.flags.referralWeekPremiumBuy === true'), 'flag only on when the server says true');
    assert.ok(html(free, { referralWeekPremiumBuy: true }).includes('data-cs-referral'), 'staging can turn it on');
});

test('free player sees buy buttons on everyone buildings, Premium lock and Get Premium only on Premium buildings', () => {
    const v = view(free);
    assert.strictEqual(v.showGetPremium, true);
    const h = html(free);
    assert.ok(h.includes('data-cs-premium="1"') && h.includes('Get Premium'));
    assert.ok(h.includes('data-cs-buy="tower"'), 'free player can buy Node Tower');
    assert.ok(!h.includes('data-cs-buy="vault"') && !h.includes('data-cs-buy="keep"') && !h.includes('data-cs-buy="turret"'), 'Premium buildings have no buy button');
    v.parts.filter(p => p.access === 'premium' && !p.done).forEach(p => assert.strictEqual(p.action, 'locked'));
    assert.ok(h.indexOf('data-cs-group="everyone"') < h.indexOf('data-cs-group="premium"'), 'everyone buildings first');
    assert.ok(h.indexOf('>For everyone</h3>') < h.indexOf('data-cs-group="everyone"'));
    assert.ok(h.indexOf('data-cs-group="premium"') < h.indexOf('id="csGetPremium"'), 'Get Premium sits with the Premium buildings');
    assert.strictEqual((h.match(/data-cs-premium-tag="1"/g) || []).length, 3, 'Premium tag on the 3 Premium buildings');
    assert.ok(!h.includes('Premium unlocks buying') && !h.includes('Get Premium to buy Citadel parts.'));
    // Before the server answers, every building is treated as Premium.
    const pre = CS.computeView(free, { now: NOW, signedIn: true, open: true, buildOpen: true });
    pre.parts.filter(p => !p.done).forEach(p => assert.strictEqual(p.action, 'locked'));
});

test('Premium sees buy buttons and no Get Premium', () => {
    const h = html(prem);
    assert.ok(!h.includes('data-cs-premium="1"'));
    // 45 used leaves 75, below every open stage price, so nothing is buyable yet.
    assert.ok(!h.includes('data-cs-buy='));
    const fresh = JSON.parse(JSON.stringify(prem)); fresh.citadel.weekSpent = 15; // 105 left
    const hf = html(fresh);
    assert.ok(hf.includes('data-cs-buy="tower"'));
    assert.ok(!hf.includes('data-cs-buy="keep"'), 'keep stage is 115, over the 105 left');
    assert.ok(!hf.includes('data-cs-buy="vault"'), 'vault stage is 120, over the 105 left');
    assert.ok(!h.includes('data-cs-buy="walls"'), 'complete part has no buy');
    assert.ok(h.includes('7 / 15 parts'));
    assert.ok(h.includes('45 / 120 used this week'));
    assert.ok(h.includes('data-cs-remaining="75"'));
});

test('weekly cap disables buying', () => {
    const atCap = JSON.parse(JSON.stringify(prem)); atCap.citadel.weekSpent = 120;
    const v = view(atCap);
    assert.strictEqual(v.remaining, 0);
    assert.strictEqual(v.atCap, true);
    v.parts.filter(p => !p.done).forEach(p => { assert.strictEqual(p.action, 'disabled'); assert.strictEqual(p.reason, 'weekly_cap'); });
    const h = html(atCap);
    assert.ok(!h.includes('data-cs-buy'));
    assert.ok(h.includes('Weekly limit reached'));
    const near = JSON.parse(JSON.stringify(prem)); near.citadel.weekSpent = 110; // 10 left, cheapest stage 100
    assert.ok(!html(near).includes('data-cs-buy'));
    assert.strictEqual(CS.CONFIG.WEEKLY_CAP_OT, 120);
});

test('lesson parts show owned and earned from lessons for free players', () => {
    const v = view(free);
    assert.strictEqual(v.lessons.length, 5);
    v.lessons.forEach(l => assert.strictEqual(l.owned, true));
    const h = html(free);
    assert.strictEqual((h.match(/data-earned="1">Owned, earned from lessons</g) || []).length, 5);
});

test('lesson part build follows its building: everyone lesson parts open to free players, Premium ones locked', () => {
    const v = view(free);
    v.lessons.forEach(l => assert.strictEqual(l.action, l.access === 'everyone' ? 'build' : 'locked'));
    const h = html(free);
    assert.ok(h.includes('Everyone earns all five lesson parts. Building the ones from Premium buildings needs Premium.'));
    assert.strictEqual((h.match(/data-cs-build=/g) || []).length, 2, 'Wall Banner and Tower Lens can be built by a free player');
    const pv = view(prem);
    pv.lessons.forEach(l => assert.strictEqual(l.action, 'build'));
    assert.strictEqual((html(prem).match(/data-cs-build=/g) || []).length, 5);
});

test('unearned lesson parts are not shown as owned', () => {
    const none = { orangeTickets: 0, created: OLD };
    const h = html(none);
    assert.ok(!h.includes('earned from lessons</span>'));
    assert.strictEqual((h.match(/to earn it.</g) || []).length, 5);
    assert.ok(h.includes('Finish Bitcoin\u2019s Fixed Supply and Why Bitcoin, Not Crypto, then pass the lesson check (4 of 5) to earn it.'));
    assert.ok(h.includes('Part pictures are subject to change.'));
});

test('click handler leaves the per-building decision to the server', () => {
    assert.ok(!/u\.premium\.active === true\)\) \{ openPremium\(\); return; \}/.test(src));
    assert.ok(src.includes('No Premium check here: the server decides per building'));
});

test('callable stubs use httpsCallable names', () => {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(CS.CALLABLES)),
        { status: 'getCitadelShopStatus', buy: 'buyCitadelStage', build: 'buildCitadelPart', grant: 'claimLessonParts',
            quizIssue: 'issueLessonQuiz', quizSubmit: 'submitLessonQuiz' });
    assert.ok(src.includes('firebase.functions().httpsCallable(name)'));
});

test('TODO(phil) toggles are present with spec defaults', () => {
    assert.strictEqual((src.match(/\/\/ TODO\(phil\):/g) || []).length, 4);
    assert.strictEqual(CS.CONFIG.PROGRESS_LABEL_MODE, 'parts_built');
    assert.strictEqual(CS.CONFIG.LAPSED_PARTS_MODE, 'keep_paused');
    assert.strictEqual(CS.CONFIG.PRE_JAN3_OT_SPENDABLE, true);
    assert.strictEqual(CS.CONFIG.MIN_ACCOUNT_AGE_DAYS, 7);
    assert.strictEqual(CS.CONFIG.COSMETICS_TAB, false);
});

test('closed shop (server open=false) disables buy and build with no buttons', () => {
    const fresh = JSON.parse(JSON.stringify(prem)); fresh.citadel.weekSpent = 0;
    const v = CS.computeView(fresh, { now: NOW, signedIn: true, flags: CS.DEFAULT_FLAGS, open: false });
    v.parts.filter(p => !p.done).forEach(p => { assert.strictEqual(p.action, 'disabled'); assert.strictEqual(p.reason, 'not_open'); });
    v.lessons.forEach(l => assert.strictEqual(l.action, 'soon'));
    const h = CS.renderHtml(v);
    assert.ok(!h.includes('data-cs-buy=') && !h.includes('data-cs-build='));
    assert.ok(h.includes('data-cs-closed="1"') && h.includes('Start collecting parts Jan 3, 2027. Building opens later.'));
    assert.ok(!h.includes('Building opens Jan 3'), 'no promise that building opens on Jan 3');
    assert.ok(h.indexOf('Start collecting parts Jan 3, 2027') < h.indexOf('cs-progress'), 'banner is at the top');
    const freeClosed = CS.renderHtml(CS.computeView(free, { now: NOW, signedIn: true, flags: CS.DEFAULT_FLAGS, open: false, access: ACCESS, premiumAvailable: true }));
    // Closed or held shop: no Get Premium button, price or Premium copy.
    assert.ok(!freeClosed.includes('data-cs-premium="1"') && !freeClosed.includes('Get Premium'));
    assert.ok(!/\$\d/.test(freeClosed));
    assert.ok(!freeClosed.includes('when building opens'), 'Premium copy does not tie buying to building');
    assert.ok(!freeClosed.includes('January 3, 2027'), 'date is not buried in the Premium copy');
    assert.ok(src.includes("if (typeof d.open === 'boolean') shopOpen = d.open;"), 'open comes from the server status');
    assert.ok(src.includes('shopOpen === true'), 'unknown open state is treated as closed');
});

test('unknown or missing server open state defaults to closed', () => {
    const v = CS.computeView(prem, { now: NOW, signedIn: true, flags: CS.DEFAULT_FLAGS });
    v.parts.filter(p => !p.done).forEach(p => { assert.strictEqual(p.action, 'disabled'); assert.strictEqual(p.reason, 'not_open'); });
    v.lessons.forEach(l => assert.strictEqual(l.action, 'soon'));
    const h = CS.renderHtml(v);
    assert.ok(!h.includes('data-cs-buy=') && !h.includes('data-cs-build='));
    assert.ok(h.includes('data-cs-closed="1"') && h.includes('Start collecting parts Jan 3, 2027. Building opens later.'));
    assert.strictEqual(v.buildOpen, false, 'unknown build state is closed');
    assert.ok(src.includes("if (typeof d.buildOpen === 'boolean') buildOpen = d.buildOpen === true;"));
});

// ---- Collect now, build later (Phil, Nov 18) ----
const collector = { orangeTickets: 500, created: OLD, premium: { active: true },
    citadel: { ownedStages: { walls: 3, turret: 2 }, stages: { walls: 1 }, weekSpent: 0, lessonParts: { lesson_keep: true } } };

test('open but building closed: buy works, banner and locked Build say Building opens later', () => {
    const v = view(collector, null, { buildOpen: false });
    assert.strictEqual(v.open, true);
    assert.strictEqual(v.buildOpen, false);
    const walls = v.parts.find(p => p.id === 'walls');
    assert.strictEqual(walls.have, 3);
    assert.strictEqual(walls.built, 1);
    assert.strictEqual(walls.toBuild, 2);
    assert.strictEqual(walls.action, 'buy');
    assert.strictEqual(walls.buildAction, 'soon');
    v.lessons.filter(l => l.owned).forEach(l => assert.strictEqual(l.action, 'soon'));
    const h = CS.renderHtml(v);
    assert.ok(h.includes('data-cs-build-closed="1" role="status">Building opens later.</div>'));
    assert.ok(!h.includes('data-cs-closed="1"'));
    assert.ok(h.includes('data-cs-buy="walls" data-stage="4"'), 'next buy follows collected stages');
    assert.ok(!h.includes('data-cs-build-part=') && !h.includes('data-cs-build='), 'no live build buttons');
    assert.ok(h.includes('data-reason="not_build_open">' ) && h.includes('Building opens later</button>'));
    assert.ok(h.includes('All parts collected'), 'turret fully collected, not built');
});

test('building open: no banner, Build buttons for the next collected stage and lesson parts', () => {
    const v = view(collector);
    const h = CS.renderHtml(v);
    assert.ok(!h.includes('cs-banner'), 'no banner once building opens');
    assert.ok(h.includes('data-cs-build-part="walls" data-stage="2"'));
    assert.ok(h.includes('data-cs-build-part="turret" data-stage="1"'));
    assert.ok(!h.includes('data-cs-build-part="vault"'), 'nothing collected, nothing to build');
    assert.ok(h.includes('data-cs-build="lesson_keep"'));
    assert.ok(src.includes("runAction(CALLABLES.build, { partId: t.getAttribute('data-cs-build-part'), stage: Number(t.getAttribute('data-stage')), requestId: reqId() }, t);"));
});

test('inventory shows collected but unbuilt stages; progress counts built', () => {
    const v = view(collector, null, { buildOpen: false });
    assert.strictEqual(v.built, 1);
    assert.strictEqual(v.collected, 5);
    assert.strictEqual(v.waiting, 4);
    const h = CS.renderHtml(v);
    assert.ok(h.includes('5 / 15 parts collected'), 'building closed: progress counts collected parts');
    assert.ok(h.includes('data-cs-waiting="4"'));
    assert.ok(h.includes('data-cs-unbuilt="2">2 collected, not built yet'));
    assert.ok(h.includes('3 / 4 collected · 1 built'));
    assert.ok(!h.includes('No parts yet'));
    const onlyCollected = { orangeTickets: 0, created: OLD, citadel: { ownedStages: { vault: 1 } } };
    const ho = html(onlyCollected, null, { buildOpen: false });
    assert.ok(ho.includes('1 / 2 collected · 0 built'), 'free or lapsed players still see collected parts');
    assert.ok(!ho.includes('data-cs-build-part'));
});

test('lapsed player can build bought parts of every building once building is open; buying Premium parts stays locked', () => {
    const lapsed = JSON.parse(JSON.stringify(collector)); lapsed.premium = { active: false, lapsedAt: 1 };
    const v = view(lapsed);
    v.parts.filter(p => p.toBuild > 0).forEach(p => assert.strictEqual(p.buildAction, 'build', p.id));
    v.parts.filter(p => p.access === 'premium' && !p.done).forEach(p => assert.strictEqual(p.action, 'locked', p.id + ' buy stays locked'));
    const h = CS.renderHtml(v);
    assert.ok(h.includes('you can still build the parts you already bought'));
    const closed = view(lapsed, null, { buildOpen: false });
    closed.parts.filter(p => p.toBuild > 0).forEach(p => assert.strictEqual(p.buildAction, 'soon', p.id));
});

test('buttons stay 44px and the new copy has no unsafe markup', () => {
    assert.ok(src.includes('.cs-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;'));
    assert.ok(src.includes('.cs-row{display:flex;align-items:flex-start;flex-wrap:wrap;'), 'rows wrap at 375px');
    assert.ok(src.includes('overflow-wrap:anywhere;}'));
    assert.ok(!/insertAdjacentHTML|document\.write|eval\(/.test(src));
});

test('new account cannot buy before the minimum age', () => {
    const young = JSON.parse(JSON.stringify(prem)); young.created = NOW - 2 * 86400000;
    view(young).parts.filter(p => !p.done).forEach(p => assert.strictEqual(p.reason, 'account_age'));
});

test('no em-dashes in the shop source', () => {
    assert.ok(!src.includes('\u2014'));
    assert.ok(!/\\u2014/.test(src));
});

test('SW is v2943 and quests.js loads citadel-shop.js at v2902', () => {
    assert.ok(read('sw.js').includes("const CACHE_NAME = 'btc-archive-v2943'"));
    const q = read('quests.js');
    assert.ok(q.includes("var CITADEL_SHOP_SRC = '/citadel-shop.js?v=20261230_v2902';"));
    assert.strictEqual(read('index.html'), read('404.html'));
    assert.ok(read('index.html').includes('ranking.js?v=20261230_v2907'));
    assert.ok(read('index.html').includes('quests.js?v=20261230_v2902'));
    assert.ok(!read('index.html').includes('quests.js?v=20261220_v2882'));
});

test('Citadel tab keeps the live Citadel Spark view and only asks the server after Jan 3', () => {
    const q = read('quests.js');
    const fnStart = q.indexOf('function _renderCitadelTab(body)');
    const fn = q.slice(fnStart, q.indexOf('// \u2500\u2500 CHARITY TAB \u2500\u2500'));
    assert.ok(q.includes('var CITADEL_SHOP_OPENS_AT_MS = Date.UTC(2027, 0, 3, 5, 0, 0);'));
    assert.ok(fn.indexOf('if (!mayAsk) { _citadelSparkView(body); return; }') > 0);
    assert.ok(fn.indexOf('_citadelSparkView(body)') < fn.indexOf("createElement('script')"));
    assert.ok(fn.includes('st.open === true'), 'server open flag decides');
    const spark = q.slice(q.indexOf('function _citadelSparkView(body)'), fnStart);
    assert.ok(spark.includes('window.CitadelSpark.renderTab(body)'));
    assert.ok(spark.includes('COLLECT CITADEL PARTS WITH ORANGETIX'));
    assert.ok(!spark.includes('USE XP'), 'parts take OrangeTix, not XP');
});
function fakeDom() {
    function node() {
        return { children: [], listeners: {}, isConnected: true, innerHTML: '', style: {},
            addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
            appendChild(c) { this.children.push(c); return c; } };
    }
    const byId = {};
    return { node, document: { head: node(), createElement: () => node(), getElementById: id => byId[id] || null } };
}

test('one server call on open, saved Premium first, server confirms', async () => {
    const dom = fakeDom();
    const calls = [];
    const user = { orangeTickets: 210, created: OLD, premium: { active: false }, citadel: {} };
    const ctx = { window: {}, document: dom.document, console, currentUser: user,
        auth: { currentUser: { isAnonymous: false } },
        firebase: { functions: () => ({ httpsCallable: name => payload => {
            calls.push(name);
            return Promise.resolve({ data: name === 'getCitadelShopStatus'
                ? { success: true, premiumActive: true, premiumForParts: true, premiumAvailable: true, access: ACCESS, flags: { referralWeekPremiumBuy: false }, stages: {}, weekSpent: 0 }
                : { success: true } });
        } }) } };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const body = dom.node();
    const p = ctx.window.CitadelShop.render(body);
    const root = body.children[0];
    assert.ok(!root.innerHTML.includes('data-cs-premium="1"'), 'first paint: Premium not available until the server says so');
    await p;
    assert.deepStrictEqual(calls, ['getCitadelShopStatus']);
    assert.ok(!root.innerHTML.includes('data-cs-premium="1"'), 'server confirmed Premium');
    assert.strictEqual((root.listeners.click || []).length, 1);
    assert.ok(!body.listeners.click, 'no listener on the shared hub body');
});


test('Phil Dec 23 wording: players see parts, not stages; names kept; Wall Banner line', () => {
    const server = read('functions/src/citadelShop.js');
    const cases = [html(prem), CS.renderHtml(view(collector, null, { buildOpen: false })), CS.renderHtml(view(collector, null, { buildOpen: true }))];
    cases.forEach((h) => {
        const text = h.replace(/<[^>]*>/g, ' ').replace(/Build stage \d+/g, '');
        const labels = (h.match(/aria-label="[^"]*"/g) || []).join(' ').replace('Citadel stages built', '');
        assert.ok(!/\bstages?\b/i.test(text), 'no "stage" in visible shop copy: ' + (text.match(/.{0,30}\bstages?\b.{0,30}/i) || [''])[0]);
        assert.ok(!/\bstages?\b/i.test(labels), 'no "stage" in aria-labels except building progress');
    });
    assert.ok(cases[1].includes('4 collected parts waiting to be built'), 'waiting copy uses parts');
    const fresh = JSON.parse(JSON.stringify(prem)); fresh.citadel.ownedStages = {};
    assert.ok(html(fresh).includes('part 1 of 4'), 'card says part N of M');
    assert.ok(html(prem).includes('A full Citadel is 15 bought parts across five buildings, plus 5 from lessons.'));
    assert.ok(html(prem).includes('Premium doesn\u2019t raise the weekly limit.'));
    assert.ok(html(free, null, { buildOpen: true }).includes('Get Premium to buy and build the parts marked Premium.'));
    assert.ok(html(free, null, { buildOpen: false }).includes('Get Premium to buy the parts marked Premium.'), 'no "build" while building is closed');
    assert.ok(html(prem).includes('Node Tower') && html(prem).includes('Lightning Turret'), 'names kept');
    assert.strictEqual((html(prem).match(/data-cs-desc=/g) || []).length, 1, 'only one description line');
    assert.ok(html(prem).includes('data-cs-desc="lesson_walls">A glowing orange banner for players who know why supply matters.</div>'));
    assert.ok(server.includes("wrong_stage: 'That part is not next. Refresh the shop and try again.'"), 'server message players see uses part');
    assert.ok(read('functions/index.js').includes('exports.buyCitadelStage'), 'callable name unchanged');
});

test('part art: 90 files, 128 in lists, lazy, alt text, icon fallback, note kept', () => {
    const fs2 = require('fs');
    const paid = ['01-stone-footing','02-wall-blocks','03-battlement-crown','04-iron-gate','05-turret-base','06-bolt-cannon','07-vault-frame','08-vault-door','09-tower-footing','10-tower-shaft','11-lookout-deck','12-keep-foundation','13-great-hall','14-corner-towers','15-keep-roof-and-banner'];
    const lesson = ['16-wall-banner','17-turret-coil','18-vault-seal','19-tower-lens','20-keep-cornerstone'];
    const want = new Set();
    paid.forEach((f) => ['', '-locked', '-premium'].forEach((v) => want.add('citadel-part-' + f + v + '.png')));
    lesson.forEach((f) => ['', '-locked', '-lesson'].forEach((v) => want.add('citadel-part-' + f + v + '.png')));
    [128, 512].forEach((sz) => {
        const got = fs2.readdirSync(path.join(root, 'assets/citadel-parts/' + sz));
        assert.strictEqual(got.length, sz === 128 ? 60 : 45, sz + ' file count (128 adds 15 Premium badge versions)');
        got.forEach((g) => assert.ok(want.has(g), 'unexpected file ' + g));
    });
    const h = html(prem);
    function cases_states() { const c = JSON.parse(JSON.stringify(prem)); c.citadel = { ownedStages: { walls: 2 } }; return html(c) + html(prem); }
    const imgs = h.match(/<img class="cs-art"[^>]*>/g) || [];
    assert.ok(imgs.length >= 20, 'shop lists show part pictures');
    imgs.forEach((i) => {
        assert.ok(i.includes('/assets/citadel-parts/128/'), 'lists use the 128 size');
        assert.ok(i.includes('loading="lazy"'), 'lazy');
        assert.ok(/alt="[^"]+"/.test(i), 'alt text');
    });
    assert.ok(!h.includes('/assets/citadel-parts/512/'), 'the 512 size is not in the list markup');
    assert.ok(src.includes("artSrc(x.file, x.state, 512)"), 'detail view loads 512');
    const states = cases_states();
    ['owned', 'locked', 'lesson'].forEach((st) => assert.ok(states.includes('data-cs-art-state="' + st + '"'), st + ' state'));
    assert.ok(h.includes('data-cs-all-parts="20"'), 'all 20 parts');
    assert.ok(src.includes("t.classList.contains('cs-art') && t.parentNode) t.parentNode.removeChild(t)"), 'missing picture falls back to icon');
    assert.ok(h.includes('Part pictures are subject to change.'));
    ['index.html', 'quests.js'].forEach((f) => assert.ok(!read(f).includes('assets/citadel-parts'), f + ' does not preload part pictures'));// ---------- Premium switched off or not deployed (Dec 23) ----------
test('Premium not available: free player buys everyone parts, Premium parts locked with no Get Premium, price list, date or link', () => {
    [undefined, false, 'true', 1].forEach(function (sig) {
        const extra = { premiumAvailable: sig };
        const v = view(free, null, extra);
        const h = html(free, null, extra);
        assert.strictEqual(v.showGetPremium, false, 'signal ' + sig);
        assert.ok(!h.includes('data-cs-premium="1"'), 'no Get Premium button or link, signal ' + sig);
        assert.ok(!h.includes('Get Premium') && !h.includes('id="csGetPremium"'));
        assert.ok(!/\$\d/.test(h) && !h.includes('Founders'), 'no Premium prices');
        assert.ok(h.includes('data-cs-buy="tower"'), 'everyone building still buyable');
        v.parts.filter(p => p.access === 'premium' && !p.done).forEach(p => assert.strictEqual(p.action, 'locked'));
        assert.ok(h.includes('data-cs-group="premium"'), 'Premium parts still shown, locked');
    });
    // Missing signal entirely (older server) is also "not available".
    const h0 = CS.renderHtml(CS.computeView(free, { now: NOW, signedIn: true, open: true, buildOpen: true, access: ACCESS }));
    assert.ok(!h0.includes('Get Premium') && !/\$\d/.test(h0));
});

test('Premium available: the normal Get Premium button shows for a free player', () => {
    const h = html(free, null, { premiumAvailable: true });
    assert.ok(h.includes('data-cs-premium="1"') && h.includes('Get Premium'));
    assert.ok(src.includes('premiumAvailable = d.premiumAvailable === true;'), 'client takes the signal only from the server status');
});


});


test('held after Jan 3: "Opening soon", no date, no price list, no Get Premium, no buy buttons', () => {
    const h = CS.renderHtml(CS.computeView(free, { now: NOW, signedIn: true, flags: CS.DEFAULT_FLAGS, open: false, held: true, access: ACCESS, premiumAvailable: true }));
    assert.ok(h.includes('data-cs-held="1"') && h.includes('Opening soon.'));
    assert.ok(!/Jan(uary)? (3|11)/.test(h.replace(/<[^>]*>/g, ' ')), 'no date');
    assert.ok(!h.includes('data-cs-premium="1"') && !h.includes('Get Premium'));
    assert.ok(!h.includes('data-cs-buy='));
    assert.ok(h.includes('Opening soon</button>'), 'disabled buttons say Opening soon');
});

test('progress: building closed counts collected parts out of 15, building open counts built parts', () => {
    const u = { orangeTickets: 0, created: OLD, citadel: { ownedStages: { walls: 3, vault: 1 }, stages: { walls: 1 } } };
    const closed = CS.computeView(u, { now: NOW, signedIn: true, open: true, buildOpen: false, access: ACCESS });
    assert.strictEqual(closed.progressLabel, '4 / 15 parts collected');
    assert.strictEqual(closed.pct, Math.round(4 / 15 * 100));
    const hc = CS.renderHtml(closed);
    assert.ok(hc.includes('aria-label="Citadel parts collected"') && hc.includes('aria-valuenow="4"'));
    assert.ok(hc.includes('<b>Walls</b> 3 / 4 collected'));
    const open = CS.computeView(u, { now: NOW, signedIn: true, open: true, buildOpen: true, access: ACCESS });
    assert.strictEqual(open.progressLabel, '1 / 15 parts');
    const ho = CS.renderHtml(open);
    assert.ok(ho.includes('aria-label="Citadel parts built"') && ho.includes('aria-valuenow="1"'));
    assert.ok(ho.includes('<b>Walls</b> 1 / 4'));
});

test('finished-building previews: six lazy webp pictures with alt text, labeled Preview, subject to change', () => {
    const h = html(free);
    assert.ok(h.includes('data-cs-previews="6"'));
    const imgs = h.match(/<img[^>]*\/assets\/citadel-parts\/preview\/[^>]*>/g) || [];
    assert.strictEqual(imgs.length, 6);
    imgs.forEach(i => { assert.ok(i.includes('loading="lazy"') && /alt="Preview of the finished [^"]+, subject to change"/.test(i) && i.includes('.webp')); });
    assert.ok(h.includes('Preview, subject to change'));
    const fs2 = require('fs');
    ['walls', 'node-tower', 'lightning-turret', 'vault', 'keep'].forEach(b => assert.ok(fs2.existsSync(require('path').join(__dirname, '..', 'assets', 'citadel-parts', 'preview', 'citadel-building-' + b + '-preview.webp')), b));
    assert.ok(fs2.existsSync(require('path').join(__dirname, '..', 'assets', 'citadel-parts', 'preview', 'citadel-complete-preview.webp')));
});

test('Premium badge icons (128) only on Turret, Vault and Keep parts', () => {
    const h = html(free);
    const prem = h.match(/citadel-part-\d\d-[a-z0-9-]+-premium\.png/g) || [];
    assert.ok(prem.length > 0);
    prem.forEach(f => { assert.ok(/citadel-part-(05|06|07|08|12|13|14|15)-/.test(f), f); assert.ok(h.includes('/128/' + f)); });
    const fs2 = require('fs');
    prem.forEach(f => assert.ok(fs2.existsSync(require('path').join(__dirname, '..', 'assets', 'citadel-parts', '128', f)), f));
});

test('pace: "One part a week" near the weekly limit', () => {
    assert.ok(html(free).includes('One part a week.'));
    const capped = JSON.parse(JSON.stringify(free)); capped.citadel.weekSpent = 120;
    assert.strictEqual(html(capped).split('One part a week.').length - 1, 1, 'said once at the weekly limit');
});

test('ended Premium is recognised from expiresAtMs, the field Premium saves', () => {
    const u = JSON.parse(JSON.stringify(free)); u.premium = { active: false, expiresAtMs: NOW - 1000 };
    assert.ok(html(u).includes('you can still build the parts you already bought'));
    assert.strictEqual(view(free).lapsed, false, 'never had Premium');
});

test('signed-out visitor sees the real shop state, and Walls and Node Tower are not Premium', () => {
    const v = CS.computeView({}, { now: NOW, signedIn: false, open: true, buildOpen: false });
    v.parts.filter(p => p.id === 'walls' || p.id === 'tower').forEach(p => assert.strictEqual(p.reason, 'signed_out', p.id));
    v.parts.filter(p => p.access === 'premium').forEach(p => assert.strictEqual(p.action, 'locked', p.id));
    const h = CS.renderHtml(v);
    assert.ok(h.includes('Sign in to buy<') && !h.includes('data-cs-buy='));
    assert.strictEqual((h.match(/data-cs-premium-tag="1"/g) || []).length, 3);
    const apply = src.slice(src.indexOf('function applyStatus(d)'), src.indexOf('function openPremium()'));
    assert.ok(apply.indexOf('shopOpen = d.open') < apply.indexOf('if (!u) return;'), 'open state applies before the signed-in check');
    assert.ok(apply.includes("typeof d.premiumAvailable === 'boolean'"), 'a buy reply does not switch Get Premium off');
});

test('held shop is shown by the Citadel tab (quests.js), closed-before-date stays the Spark view', () => {
    const q = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
    assert.ok(q.includes('st.open === true || st.held === true'), 'tab shows the shop when the server says held');
    assert.ok(src.includes('_status = { open: d.open === true, held: d.held === true, failed: false };'), 'probe keeps held');
});

function probeCtx(answers) {
    const calls = [];
    const ctx = { window: {}, console, currentUser: null, setTimeout,
        firebase: { functions: () => ({ httpsCallable: name => () => {
            calls.push(name);
            const a = answers.shift();
            if (a === 'fail') { const e = new Error('Security check did not load.'); e.code = 'app-check-unavailable'; return Promise.reject(e); }
            return Promise.resolve({ data: a });
        } }) } };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    return { CS: ctx.window.CitadelShop, calls };
}

test('status call fails early (App Check not ready): probe retries and uses the later open answer', async () => {
    const t = probeCtx(['fail', 'fail', { success: true, open: true, held: false }]);
    const st = await t.CS.probe();
    assert.strictEqual(t.calls.length, 3, 'two retries after the first failure');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st)), { open: true, held: false, failed: false });
});

test('status call keeps failing: probe reports failed, not closed, and the next open asks again', async () => {
    const t = probeCtx(['fail', 'fail', 'fail', 'fail', { success: true, open: true, held: false }]);
    const st = await t.CS.probe();
    assert.strictEqual(t.calls.length, 4, 'first call plus three retries');
    assert.strictEqual(st.failed, true);
    assert.strictEqual(t.CS.status.failed, true);
    t.CS.resetProbe();
    assert.strictEqual(t.CS.status, null, 'failed answer cleared');
    const again = await t.CS.probe();
    assert.strictEqual(again.open, true);
    assert.strictEqual(again.failed, false);
});

test('Citadel tab shows Try again when the status call failed, never the closed view', () => {
    const q = read('quests.js');
    const fn = q.slice(q.indexOf('function _renderCitadelTab(body)'), q.indexOf('// ── CHARITY TAB ──'));
    assert.ok(fn.includes('st.failed === true) { showFailed(); return; }'));
    assert.ok(fn.includes("'Try again'") || fn.includes("textContent = 'Try again'"));
    assert.ok(fn.includes('data-cs-load-retry'));
    assert.ok(fn.includes('resetProbe'));
});

test('phone padding: shop rows and cards keep the 12px side padding of the Citadel window', () => {
    assert.ok(src.includes('@media (max-width:430px){.bq-cshop{padding-left:12px !important;padding-right:12px !important;box-sizing:border-box;}}'));
    assert.ok(read('quests.js').includes("'#questHubHeader{padding:16px 12px 0!important;}'"), 'window header uses 12px');
});

test('building off: cards count collected parts and the everyone line says collect', () => {
    const u = { orangeTickets: 500, created: OLD, citadel: { ownedStages: { walls: 2 }, stages: { walls: 2 } } };
    const off = html(u, null, { buildOpen: false });
    assert.ok(off.includes('2 of 4 collected'), 'building off counts collected');
    assert.ok(!off.includes('2 of 4 built'), 'no built count while building is off');
    assert.ok(off.includes('Any player can collect these'));
    assert.ok(!off.includes('Any player can buy and build these'));
    const on = html(u, null, { buildOpen: true });
    assert.ok(on.includes('Any player can buy and build these'));
    assert.ok(!on.includes('2 of 4 collected'));
});

test('floating-buttons hide control does not cover the Citadel window on phones', () => {
    const q = read('quests.js');
    assert.ok(q.includes('body:has(#questHubOverlay) #fabMinimizeBtn'));
});

test('Draft prices label only before launch: gone once the shop is open', () => {
    const open = html(free, null, { open: true });
    assert.ok(!open.includes('Draft prices'), 'no draft label when open');
    const held = html(free, null, { open: false, held: true });
    assert.ok(held.includes('Draft prices'), 'held state keeps the draft label');
});

(async () => {
    for (const [name, fn] of queue) {
        try { await fn(); console.log('✅ ' + name); passed++; }
        catch (e) { console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})();
