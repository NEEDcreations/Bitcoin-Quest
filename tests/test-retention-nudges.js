// In-app retention nudges: second-quest prompt (80/20, sticky) and the
// existing streak banner retargeted to a 3+ day streak that has not played today.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function read(name) { return fs.readFileSync(path.join(root, name), 'utf8'); }

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
    function pass() { console.log('✅ ' + name); passed++; }
    function fail(e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
    try {
        const out = fn();
        if (out && typeof out.then === 'function') pending.push(out.then(pass, fail));
        else pass();
    } catch (e) { fail(e); }
}

const quests = read('quests.js');
const ux = read('mobile-ux.js');
const rules = read('firestore.rules');
const functionsIndex = read('functions/index.js');
const sw = read('sw.js');

function sliceBetween(src, startMark, endMark) {
    const start = src.indexOf(startMark);
    const end = src.indexOf(endMark, start + startMark.length);
    assert.ok(start !== -1 && end > start, startMark);
    return src.slice(start, end);
}

function loadQuestFns(extra) {
    const block = sliceBetween(quests, 'var SECOND_QUEST_NUDGE_COPY', 'async function submitQuest()');
    const store = {};
    const sandbox = {
        window: {},
        document: { getElementById: function () { return null; } },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); }
        },
        auth: null,
        db: null,
        currentUser: null,
        currentQuest: null,
        questCount: 0,
        completedQuests: new Set(),
        STATIC_QUESTS: [],
        isRetry: false,
        console: console,
        Math: Math,
        Date: Date,
        Set: Set,
        String: String,
        parseInt: parseInt
    };
    if (extra) Object.keys(extra).forEach(function (k) { sandbox[k] = extra[k]; });
    sandbox.window = extra && extra.window ? extra.window : {};
    vm.createContext(sandbox);
    vm.runInContext(block, sandbox, { filename: 'second-quest-nudge.js' });
    sandbox._store = store;
    return sandbox;
}

function loadStreakFns() {
    const block = sliceBetween(ux, 'function streakGameDay', '// ---- #11: Daily Challenge ----');
    const session = {};
    const els = {};
    const body = { children: [], appendChild: function (el) { el.parentNode = body; body.children.push(el); } };
    const sandbox = {
        window: {},
        currentUser: null,
        sessionStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(session, k) ? session[k] : null; },
            setItem: function (k, v) { session[k] = String(v); }
        },
        localStorage: { getItem: function () { return null; }, setItem: function () {} },
        document: {
            getElementById: function (id) { return els[id] || null; },
            createElement: function () {
                const el = {
                    style: {},
                    textContent: '',
                    parentNode: null,
                    _id: '',
                    setAttribute: function () {},
                    remove: function () { this.parentNode = null; }
                };
                Object.defineProperty(el, 'id', {
                    set: function (v) { el._id = v; els[v] = el; },
                    get: function () { return el._id; }
                });
                return el;
            },
            body: body
        },
        setTimeout: function () { return 0; },
        console: console,
        Math: Math,
        Date: Date,
        Number: Number,
        String: String
    };
    vm.createContext(sandbox);
    vm.runInContext(block, sandbox, { filename: 'streak-banner.js' });
    sandbox._session = session;
    sandbox._body = body;
    sandbox._els = els;
    return sandbox;
}

function shiftDay(day, delta) {
    const parts = day.split('-');
    const dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]) + delta));
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return dt.getUTCFullYear() + '-' + m + '-' + d;
}

const FORBIDDEN = /citadel|get paid|referral|free trial|\btrial\b/i;

test('second-quest arm is sticky and about 80 percent shown', function () {
    const box = loadQuestFns();
    const id = 'player-sticky-7';
    assert.strictEqual(box.secondQuestNudgeArm(id), box.secondQuestNudgeArm(id));
    assert.strictEqual(box.secondQuestNudgeBucket(id), box.secondQuestNudgeBucket(id));
    let shown = 0;
    for (let i = 0; i < 2000; i++) {
        const arm = box.secondQuestNudgeArm('uid-' + i);
        assert.ok(arm === 'shown' || arm === 'hidden');
        if (arm === 'shown') shown++;
    }
    const rate = shown / 2000;
    assert.ok(rate > 0.74 && rate < 0.86, 'shown rate ' + rate);
    assert.ok(shown < 2000, 'control arm exists');
});

test('first completion is a passing score with no quest before it', function () {
    const box = loadQuestFns();
    assert.strictEqual(box.isFirstQuestCompletion(0, 3), true);
    assert.strictEqual(box.isFirstQuestCompletion(0, 5), true);
    assert.strictEqual(box.isFirstQuestCompletion(0, 2), false);
    assert.strictEqual(box.isFirstQuestCompletion(1, 5), false);
});

test('suggested next quest prefers the daily pick, then another unfinished quest', function () {
    const box = loadQuestFns();
    const topics = [
        { key: 'whitepaper||1', done: true },
        { key: 'mining||1', done: false },
        { key: 'history||1', done: false }
    ];
    assert.strictEqual(box.suggestNextQuestKey(topics, 'whitepaper||1', 'history||1'), 'history||1');
    assert.strictEqual(box.suggestNextQuestKey(topics, 'history||1', 'history||1'), 'mining||1');
    assert.strictEqual(box.suggestNextQuestKey([
        { key: 'whitepaper||1', done: true },
        { key: 'mining||1', done: true }
    ], 'whitepaper||1', 'whitepaper||1'), 'mining||1');
});

test('the nudge log is one owner field and does not read', function () {
    const box = loadQuestFns();
    const updates = [];
    const io = {
        update: function (patch) {
            updates.push(patch);
            assert.strictEqual(typeof io.get, 'undefined');
            return { catch: function () {} };
        }
    };
    box.logSecondQuestNudge('shown', io);
    box.logSecondQuestNudge('hidden', io);
    box.logSecondQuestNudge('other', io);
    assert.strictEqual(updates.length, 2);
    assert.deepStrictEqual(Object.keys(updates[0]), ['secondQuestNudge']);
    assert.strictEqual(updates[0].secondQuestNudge, 'shown');
    assert.deepStrictEqual(Object.keys(updates[1]), ['secondQuestNudge']);
    assert.strictEqual(updates[1].secondQuestNudge, 'hidden');
    const fn = sliceBetween(quests, 'function logSecondQuestNudge', 'function _storedSecondQuestNudgeArm');
    assert.ok(!fn.includes('.get('));
    assert.ok(!fn.includes('.onSnapshot'));
});

test('a shown player gets the copy and a button; a hidden player gets neither', function () {
    const probe = loadQuestFns();
    let shownId = '';
    let hiddenId = '';
    for (let i = 0; i < 400; i++) {
        const id = 'arm-' + i;
        const arm = probe.secondQuestNudgeArm(id);
        if (!shownId && arm === 'shown') shownId = id;
        if (!hiddenId && arm === 'hidden') hiddenId = id;
    }
    assert.ok(shownId && hiddenId);

    function offer(uid) {
        const updates = [];
        const started = [];
        const box = loadQuestFns({
            auth: { currentUser: { uid: uid } },
            db: {
                collection: function () {
                    return { doc: function () { return { update: function (patch) {
                        updates.push(patch);
                        return { catch: function () {} };
                    } }; } };
                }
            },
            currentQuest: { topicKey: 'whitepaper', partNum: 1, id: 'q__whitepaper__1' },
            questCount: 0,
            completedQuests: new Set()
        });
        box.window._startQuestTopic = function (key) { started.push(key); };
        const state = box.maybeOfferSecondQuestNudge(0, 5);
        return { box: box, updates: updates, started: started, state: state };
    }

    const shown = offer(shownId);
    assert.strictEqual(shown.state.arm, 'shown');
    assert.strictEqual(shown.state.show, true);
    assert.strictEqual(shown.updates.length, 1);
    assert.deepStrictEqual(Object.keys(shown.updates[0]), ['secondQuestNudge']);
    assert.strictEqual(shown.updates[0].secondQuestNudge, 'shown');
    const html = shown.box.secondQuestNudgeHtml();
    assert.ok(html.includes('Nice work. Your next quest takes about 5 minutes.'));
    assert.ok(html.includes('Start the next quest'));
    assert.ok(html.includes('openSuggestedNextQuest()'));
    assert.ok(!FORBIDDEN.test(html));
    assert.strictEqual(shown.box._store.btc_second_quest_nudge, 'shown');
    const again = shown.box.maybeOfferSecondQuestNudge(0, 5);
    assert.strictEqual(again.show, false);
    assert.strictEqual(shown.updates.length, 1);
    assert.strictEqual(shown.box.secondQuestNudgeHtml(), '');

    const hidden = offer(hiddenId);
    assert.strictEqual(hidden.state.arm, 'hidden');
    assert.strictEqual(hidden.state.show, false);
    assert.strictEqual(hidden.updates.length, 1);
    assert.strictEqual(hidden.updates[0].secondQuestNudge, 'hidden');
    assert.strictEqual(hidden.box.secondQuestNudgeHtml(), '');

    const veteran = offer(shownId);
    veteran.box.questCount = 2;
    veteran.box.window._secondQuestNudge = null;
    veteran.box._store.btc_second_quest_nudge = '';
    delete veteran.box._store.btc_second_quest_nudge;
    const skipped = veteran.box.maybeOfferSecondQuestNudge(2, 5);
    assert.strictEqual(skipped.show, false);
    assert.strictEqual(veteran.updates.length, 1, 'the veteran call is a new sandbox with no log of its own');
});

test('a failing first try does not log or show, and the button opens the next quest', function () {
    const probe = loadQuestFns();
    let shownId = '';
    for (let i = 0; i < 400; i++) {
        if (probe.secondQuestNudgeArm('fail-' + i) === 'shown') { shownId = 'fail-' + i; break; }
    }
    const updates = [];
    const started = [];
    const box = loadQuestFns({
        auth: { currentUser: { uid: shownId } },
        db: { collection: function () { return { doc: function () { return { update: function (patch) {
            updates.push(patch);
            return { catch: function () {} };
        } }; } }; } },
        currentQuest: { topicKey: 'whitepaper', partNum: 1 },
        STATIC_QUESTS: [
            { id: 'q__whitepaper__1', topicKey: 'whitepaper', partNum: 1 },
            { id: 'q__mining__1', topicKey: 'mining', partNum: 1 }
        ],
        completedQuests: new Set(['q__whitepaper__1'])
    });
    const missed = box.maybeOfferSecondQuestNudge(0, 2);
    assert.strictEqual(missed.decided, false);
    assert.strictEqual(updates.length, 0);
    assert.strictEqual(box.secondQuestNudgeHtml(), '');

    box.window._secondQuestNudge = { decided: true, arm: 'shown', show: true, finishedKey: 'whitepaper||1' };
    box._getDailyRecommendedQuiz = function () { return { key: 'whitepaper||1', done: true }; };
    box.window._startQuestTopic = function (key) { started.push(key); };
    box.openSuggestedNextQuest();
    assert.deepStrictEqual(started, ['mining||1']);
    assert.strictEqual(box.window._bqSecondQuestBypass, true);
});

test('logged-out assignment sticks to one local player id', function () {
    const box = loadQuestFns();
    const a = box.secondQuestNudgePlayerId();
    const b = box.secondQuestNudgePlayerId();
    assert.strictEqual(a, b);
    assert.strictEqual(box.secondQuestNudgeArm(a), box.secondQuestNudgeArm(b));
    assert.ok(box._store.btc_second_quest_nudge_player);
});

test('quest completion wires the nudge and the one-quest bypass', function () {
    const submit = sliceBetween(quests, 'async function submitQuest()', 'function playHooraySound()');
    assert.ok(submit.includes('var priorQuestCompletions = _priorQuestCompletionCount();'));
    assert.ok(submit.includes('maybeOfferSecondQuestNudge(priorQuestCompletions, score);'));
    assert.ok(submit.includes('secondQuestNudgeHtml()'));
    const gen = sliceBetween(quests, 'function generateAndShowQuest', 'function _getStaticQuestTitle');
    assert.ok(gen.includes('window._bqSecondQuestBypass === true'));
    assert.ok(gen.includes('!secondQuestBypass'));
    assert.ok(quests.includes("var SECOND_QUEST_NUDGE_COPY = 'Nice work. Your next quest takes about 5 minutes.'"));
    assert.ok(!FORBIDDEN.test(quests.slice(quests.indexOf('var SECOND_QUEST_NUDGE_COPY'), quests.indexOf('async function submitQuest()'))));
});

test('the nudge field is an owner write, not a new public read', function () {
    const client = sliceBetween(rules, 'function profileClientFields()', 'function userProfileServerOnlyKeys()');
    assert.ok(client.includes("'secondQuestNudge'"));
    assert.ok(rules.includes("request.resource.data.secondQuestNudge == 'shown'"));
    assert.ok(rules.includes("request.resource.data.secondQuestNudge == 'hidden'"));
    assert.ok(rules.includes("resource.data.secondQuestNudge == request.resource.data.secondQuestNudge"));
    const serverOnly = sliceBetween(rules, 'function userProfileServerOnlyKeys()', 'match /users/{userId}');
    assert.ok(!serverOnly.includes("'secondQuestNudge'"));
    const pub = sliceBetween(functionsIndex, 'const PUBLIC_PROFILE_FIELDS = [', '];');
    assert.ok(!pub.includes('secondQuestNudge'));
    assert.ok(!rules.includes('match /second_quest'));
    assert.ok(!rules.includes('match /retention_nudges'));
    const analytics = sliceBetween(rules, 'match /analytics/{docId}', 'match /ads_holdout_stats');
    assert.ok(analytics.includes('allow read, write: if false'));
});

test('streak banner day rules use the 5 AM UTC game day and the server grace', function () {
    const box = loadStreakFns();
    assert.strictEqual(box.streakGameDay(Date.parse('2026-12-10T04:30:00Z')), '2026-12-09');
    assert.strictEqual(box.streakGameDay(Date.parse('2026-12-10T05:30:00Z')), '2026-12-10');
    const today = '2026-12-10';
    const yesterday = shiftDay(today, -1);
    const twoAgo = shiftDay(today, -2);
    const days = function (streak, lastVisit, freezes) {
        return box.streakBannerDays({ streak: streak, lastVisit: lastVisit, streakFreezes: freezes || 0 }, today);
    };
    assert.strictEqual(days(4, yesterday), 5);
    assert.strictEqual(days(3, yesterday), 4);
    assert.strictEqual(days(2, yesterday), 0);
    assert.strictEqual(days(6, today), 0);
    assert.strictEqual(days(6, ''), 0);
    assert.strictEqual(days(10, shiftDay(today, -9)), 0);
    assert.strictEqual(days(10, twoAgo, 0), 0);
    assert.strictEqual(days(10, twoAgo, 1), 11);
    assert.strictEqual(days(10, shiftDay(today, -3), 2), 0);
    assert.strictEqual(days(10, shiftDay(today, 1), 2), 0);
    assert.strictEqual(box.streakAtRiskCopy(3), 'Keep your 3-day streak going. One quest does it.');
    assert.ok(!FORBIDDEN.test(box.streakAtRiskCopy(9)));
});

test('the streak banner reads the pre-visit state, before or after recordDailyVisit returns', function () {
    const today = loadStreakFns().streakGameDay();
    const yesterday = shiftDay(today, -1);
    const twoAgo = shiftDay(today, -2);
    const stale = shiftDay(today, -9);

    function show(user, pre, extra) {
        const box = loadStreakFns();
        box.currentUser = Object.assign({ uid: 'p1' }, user);
        box.window = Object.assign({}, extra || {});
        if (pre) box.window._bqStreakPreVisit = Object.assign({ uid: 'p1' }, pre);
        box.showStreakBanner();
        return box._body.children.map(function (el) { return el.textContent; });
    }
    const copy11 = ['Keep your 11-day streak going. One quest does it.'];

    // Alive streak: the same text before and after the callable returns.
    const alivePre = { streak: 10, lastVisit: yesterday, streakFreezes: 0 };
    assert.deepStrictEqual(show(alivePre, alivePre), copy11);
    assert.deepStrictEqual(show({ streak: 11, lastVisit: today, streakFreezes: 0 }, alivePre), copy11);
    assert.deepStrictEqual(show(alivePre, null), copy11);

    // Broken or stale streak: never shown, before or after the callable returns.
    const stalePre = { streak: 10, lastVisit: stale, streakFreezes: 0 };
    assert.deepStrictEqual(show(stalePre, stalePre), []);
    assert.deepStrictEqual(show({ streak: 1, lastVisit: today, streakFreezes: 0 }, stalePre), []);
    assert.deepStrictEqual(show(stalePre, null), []);
    const twoAgoPre = { streak: 10, lastVisit: twoAgo, streakFreezes: 0 };
    assert.deepStrictEqual(show(twoAgoPre, twoAgoPre), []);
    assert.deepStrictEqual(show({ streak: 1, lastVisit: today, streakFreezes: 0 }, twoAgoPre), []);

    // Freeze: the client spends it before the callable returns, so the live
    // user already shows 0 freezes. The snapshot still has it.
    const freezePre = { streak: 10, lastVisit: twoAgo, streakFreezes: 1 };
    assert.deepStrictEqual(show({ streak: 10, lastVisit: twoAgo, streakFreezes: 0 }, freezePre), copy11);
    assert.deepStrictEqual(show({ streak: 11, lastVisit: today, streakFreezes: 0 }, freezePre), copy11);

    // Played today: a reload after the visit has no stale snapshot to lean on.
    assert.deepStrictEqual(show({ streak: 8, lastVisit: today, streakFreezes: 0 }, null), []);
    assert.deepStrictEqual(show({ streak: 8, lastVisit: today, streakFreezes: 0 }, { streak: 8, lastVisit: today, streakFreezes: 0 }), []);
    // A snapshot from another account is ignored.
    assert.deepStrictEqual(show({ streak: 11, lastVisit: today, streakFreezes: 0 }, { uid: 'other', streak: 10, lastVisit: yesterday, streakFreezes: 0 }), []);
    const other = loadStreakFns();
    other.currentUser = { uid: 'p1', streak: 11, lastVisit: today, streakFreezes: 0 };
    other.window = { _bqStreakPreVisit: { uid: 'other', streak: 10, lastVisit: yesterday, streakFreezes: 0 } };
    other.showStreakBanner();
    assert.strictEqual(other._body.children.length, 0);

    // One banner per session, and none in lite mode.
    const once = loadStreakFns();
    once.currentUser = { uid: 'p1', streak: 10, lastVisit: yesterday, streakFreezes: 0 };
    once.window = {};
    once.showStreakBanner();
    once.showStreakBanner();
    assert.strictEqual(once._body.children.length, 1);
    assert.deepStrictEqual(show(alivePre, alivePre, { getExperienceMode: function () { return 'lite'; } }), []);
});

test('awardVisitPoints saves the pre-visit streak state before it changes anything', function () {
    const ranking = read('ranking.js');
    const award = sliceBetween(ranking, 'async function awardVisitPoints()', 'var visitResult');
    const snap = award.indexOf('window._bqStreakPreVisit = {');
    assert.ok(snap > 0);
    assert.ok(award.indexOf('streakFreezes: currentUser.streakFreezes || 0') > snap);
    assert.ok(award.indexOf('currentUser.streakFreezes--') > snap);
    assert.ok(award.indexOf('currentUser.lastVisit === yesterday') > snap);
});

// Runs the real awardVisitPoints and the real banner functions in one sandbox,
// with a fake recordDailyVisit that the test settles by hand.
function loadVisitFlow(user, today) {
    const box = loadStreakFns();
    const ranking = read('ranking.js');
    const block = sliceBetween(ranking, 'function streakVisitNotCounted()', 'function inferAwardActionKey');
    box.currentUser = Object.assign({ uid: 'p1' }, user);
    box.window = {};
    box.optimisticProfilePending = function () { return false; };
    box.POINTS = { visit: 5, streak: 5 };
    box.awardPoints = function () { return Promise.resolve(); };
    box.showToast = function () {};
    box.updateRankUI = function () {};
    box.refreshLeaderboardIfOpen = function () {};
    box.calls = 0;
    box.settle = null;
    box.firebase = {
        functions: function () {
            return {
                httpsCallable: function (name) {
                    assert.strictEqual(name, 'recordDailyVisit');
                    return function () {
                        box.calls += 1;
                        return new Promise(function (resolve, reject) { box.settle = { resolve: resolve, reject: reject }; });
                    };
                }
            };
        }
    };
    vm.runInContext(block, box, { filename: 'award-visit.js' });
    box.shown = function () {
        return box._body.children.filter(function (el) { return el.parentNode; }).map(function (el) { return el.textContent; });
    };
    return box;
}

test('a failed recordDailyVisit keeps the streak banner away, or takes it down', async function () {
    const today = loadStreakFns().streakGameDay();
    const yesterday = shiftDay(today, -1);
    const alive = { streak: 10, lastVisit: yesterday, streakFreezes: 0 };
    const copy11 = ['Keep your 11-day streak going. One quest does it.'];
    const flick = function () { return new Promise(function (resolve) { setImmediate(resolve); }); };

    // Control: the visit counts, the banner shows the same before and after.
    const ok = loadVisitFlow(alive);
    const okRun = ok.awardVisitPoints();
    await flick();
    ok.showStreakBanner();
    assert.deepStrictEqual(ok.shown(), copy11);
    ok.settle.resolve({ data: { success: true, streak: 11, bestStreak: 11, bonusTickets: 0, totalVisits: 20 } });
    await okRun;
    assert.deepStrictEqual(ok.shown(), copy11);
    assert.ok(!ok.window._bqStreakPreVisit.visitNotCounted);

    // Failure kinds: a thrown error (the kill switch answers a callable with
    // an unavailable error), a resolved failure, a missing body, and a visit
    // the server already counted today.
    const kinds = {
        'kill switch (callable throws unavailable)': function (box) { box.settle.reject(Object.assign(new Error('Bitcoin Quest is temporarily offline for maintenance.'), { code: 'functions/unavailable' })); },
        'network error': function (box) { box.settle.reject(new Error('network down')); },
        'resolves with success false': function (box) { box.settle.resolve({ data: { success: false, error: 'Visit recording failed' } }); },
        'resolves with no body': function (box) { box.settle.resolve({}); },
        'already counted today': function (box) { box.settle.resolve({ data: { success: true, alreadyVisited: true } }); }
    };
    for (const name of Object.keys(kinds)) {
        // Fails before the banner opens: it never shows.
        const early = loadVisitFlow(alive);
        const earlyRun = early.awardVisitPoints();
        await flick();
        kinds[name](early);
        await earlyRun;
        early.showStreakBanner();
        assert.deepStrictEqual(early.shown(), [], name + ': hidden when it fails first');
        assert.strictEqual(early.window._bqStreakPreVisit.visitNotCounted, true, name);

        // Fails after the banner opened: the banner comes down.
        const late = loadVisitFlow(alive);
        const lateRun = late.awardVisitPoints();
        await flick();
        late.showStreakBanner();
        assert.deepStrictEqual(late.shown(), copy11, name + ': shown while the call is pending');
        kinds[name](late);
        await lateRun;
        assert.deepStrictEqual(late.shown(), [], name + ': taken down when it fails after');
        late.showStreakBanner();
        assert.deepStrictEqual(late.shown(), [], name + ': stays hidden');
    }

    // Freeze case: the same hide rule.
    const frozen = loadVisitFlow({ streak: 10, lastVisit: shiftDay(today, -2), streakFreezes: 1 });
    const frozenRun = frozen.awardVisitPoints();
    await flick();
    frozen.settle.reject(new Error('offline'));
    await frozenRun;
    frozen.showStreakBanner();
    assert.deepStrictEqual(frozen.shown(), []);

    // Another account's failure does not hide this account's banner.
    const box = loadStreakFns();
    box.currentUser = Object.assign({ uid: 'p1' }, alive);
    box.window = { _bqStreakPreVisit: Object.assign({ uid: 'other', visitNotCounted: true }, alive) };
    box.showStreakBanner();
    assert.deepStrictEqual(box._body.children.map(function (el) { return el.textContent; }), copy11);
});

test('the banner day rule returns 0 once the visit is flagged as not counted', function () {
    const box = loadStreakFns();
    const today = '2026-12-10';
    const base = { streak: 10, lastVisit: shiftDay(today, -1), streakFreezes: 0 };
    assert.strictEqual(box.streakBannerDays(base, today), 11);
    assert.strictEqual(box.streakBannerDays(Object.assign({ visitNotCounted: true }, base), today), 0);
    assert.strictEqual(box.streakBannerDays(Object.assign({ visitNotCounted: false }, base), today), 11);
    const ranking = read('ranking.js');
    const award = sliceBetween(ranking, 'async function awardVisitPoints()', 'function inferAwardActionKey');
    assert.strictEqual((award.match(/streakVisitNotCounted\(\)/g) || []).length, 2);
    assert.ok(ux.includes('if (pre && pre.visitNotCounted) return 0;'));
});

test('there is one streak banner, with the plan copy', function () {
    assert.strictEqual((ux.match(/function showStreakBanner/g) || []).length, 1);
    assert.strictEqual((ux.match(/banner\.id = 'streakBanner'/g) || []).length, 1);
    assert.ok(!ux.includes('Keep it alive'));
    assert.ok(ux.includes('if (streakMode === \'lite\') return;'));
    assert.ok(ux.includes("return 'Keep your ' + Math.floor(Number(streak) || 0) + '-day streak going. One quest does it.';"));
    const bannerFn = sliceBetween(ux, 'function showStreakBanner', '// ---- #11: Daily Challenge ----');
    assert.ok(bannerFn.includes('streakBannerDays('));
    assert.ok(bannerFn.includes('streakAtRiskCopy('));
    assert.ok(!bannerFn.includes('sendUserPush'));
    assert.ok(!bannerFn.includes('Notification'));
    assert.ok(!bannerFn.includes('mailto'));
    assert.ok(functionsIndex.includes('if (streak < 2 || !lastVisit || lastVisit === today) return null;'));
    assert.ok(functionsIndex.includes("title: 'Your ' + streak + '-day streak is about to expire'"));
});

test('service worker stays at the base v2860 pins until Rufus names a fresh version', function () {
    assert.ok(sw.includes("const CACHE_NAME = 'btc-archive-v2860'"));
    assert.ok(!sw.includes("const CACHE_NAME = 'btc-archive-v2846'"));
    assert.ok(!sw.includes("const CACHE_NAME = 'btc-archive-v2836'"));
    const index = read('index.html');
    const missing = read('404.html');
    assert.strictEqual(index, missing);
    assert.ok(index.includes('bundle.min.js?v=20261210_v2860'));
    assert.ok(index.includes('quests.js?v=20261210_v2860'));
    assert.ok(index.includes('ranking.js?v=20261210_v2860'));
    const notes = read('patch-notes.html');
    assert.ok(notes.includes('data-sw-cache="v2860"'));
    assert.ok(notes.includes('id="pnAppVersionNum">v2860<'));
    const bundle = read('bundle.min.js');
    assert.ok(bundle.includes('Keep your '));
    assert.ok(bundle.includes('-day streak going. One quest does it.'));
    assert.ok(!bundle.includes('Keep it alive'));
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
