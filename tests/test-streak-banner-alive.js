// Streak banner: judge the pre-visit streak and show only after check-in.\n'use strict';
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

const ux = read('mobile-ux.js');
const functionsIndex = read('functions/index.js');

function sliceBetween(src, startMark, endMark) {
    const start = src.indexOf(startMark);
    const end = src.indexOf(endMark, start + startMark.length);
    assert.ok(start !== -1 && end > start, startMark);
    return src.slice(start, end);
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
    assert.strictEqual(box.streakAtRiskCopy(3), '3-day streak! You\'re checked in for today.');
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
        if (pre) box.window._bqStreakPreVisit = Object.assign({ uid: 'p1', visitConfirmed: true }, pre);
        else box.window._bqStreakPreVisit = null;
        box.showStreakBanner();
        return box._body.children.map(function (el) { return el.textContent; });
    }
    const copy11 = ['11-day streak! You\'re checked in for today.'];

    // Alive streak: the same text before and after the callable returns.
    const alivePre = { streak: 10, lastVisit: yesterday, streakFreezes: 0 };
    assert.deepStrictEqual(show(alivePre, alivePre), copy11);
    assert.deepStrictEqual(show({ streak: 11, lastVisit: today, streakFreezes: 0 }, alivePre), copy11);
    assert.deepStrictEqual(show(alivePre, null), []);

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
    once.window = { _bqStreakPreVisit: { uid: 'p1', visitConfirmed: true, streak: 10, lastVisit: yesterday, streakFreezes: 0 } };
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
    box.window.showStreakBanner = box.showStreakBanner;
    box.shown = function () {
        return box._body.children.filter(function (el) { return el.parentNode; }).map(function (el) { return el.textContent; });
    };
    return box;
}

test('a failed recordDailyVisit keeps the streak banner away, or takes it down', async function () {
    const today = loadStreakFns().streakGameDay();
    const yesterday = shiftDay(today, -1);
    const alive = { streak: 10, lastVisit: yesterday, streakFreezes: 0 };
    const copy11 = ['11-day streak! You\'re checked in for today.'];
    const flick = function () { return new Promise(function (resolve) { setImmediate(resolve); }); };

    // Control: the banner waits for a confirmed check-in.
    const ok = loadVisitFlow(alive);
    const okRun = ok.awardVisitPoints();
    await flick();
    ok.showStreakBanner();
    assert.deepStrictEqual(ok.shown(), [], 'hidden while the call is pending');
    ok.settle.resolve({ data: { success: true, streak: 11, bestStreak: 11, bonusTickets: 0, totalVisits: 20 } });
    await okRun;
    assert.deepStrictEqual(ok.shown(), copy11, 'shown once check-in is confirmed');

    const kinds = {
        'kill switch': function (box) { box.settle.reject(Object.assign(new Error('Temporarily offline.'), { code: 'functions/unavailable' })); },
        'network error': function (box) { box.settle.reject(new Error('network down')); },
        'resolves with success false': function (box) { box.settle.resolve({ data: { success: false } }); },
        'resolves with no body': function (box) { box.settle.resolve({}); },
        'already counted today': function (box) { box.settle.resolve({ data: { success: true, alreadyVisited: true } }); }
    };
    for (const name of Object.keys(kinds)) {
        const early = loadVisitFlow(alive);
        const earlyRun = early.awardVisitPoints();
        await flick();
        kinds[name](early);
        await earlyRun;
        early.showStreakBanner();
        assert.deepStrictEqual(early.shown(), [], name);
        assert.strictEqual(early.window._bqStreakPreVisit.visitNotCounted, true, name);

        const late = loadVisitFlow(alive);
        const lateRun = late.awardVisitPoints();
        await flick();
        late.showStreakBanner();
        kinds[name](late);
        await lateRun;
        assert.deepStrictEqual(late.shown(), [], name);
    }

    // Freeze case: the same hide rule.
    const frozen = loadVisitFlow({ streak: 10, lastVisit: shiftDay(today, -2), streakFreezes: 1 });
    const frozenRun = frozen.awardVisitPoints();
    await flick();
    frozen.settle.reject(new Error('offline'));
    await frozenRun;
    frozen.showStreakBanner();
    assert.deepStrictEqual(frozen.shown(), []);

    // Another account's failure does not change this account's saved state.
    const box = loadVisitFlow(alive);
    box.window._bqStreakPreVisit = Object.assign({ uid: 'other' }, alive);
    box.currentUser = Object.assign({ uid: 'p1' }, alive);
    box.streakVisitNotCounted();
    assert.ok(!box.window._bqStreakPreVisit.visitNotCounted);
    box.window._bqStreakPreVisit = Object.assign({ uid: 'p1', visitConfirmed: true }, alive);
    box.showStreakBanner();
    assert.deepStrictEqual(box.shown(), copy11);
    box.streakVisitNotCounted();
    assert.deepStrictEqual(box.shown(), []);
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
    assert.ok(ux.includes('return Math.floor(Number(streak) || 0) + "-day streak! You\'re checked in for today.";'));
    const bannerFn = sliceBetween(ux, 'function showStreakBanner', '// ---- #11: Daily Challenge ----');
    assert.ok(bannerFn.includes('streakBannerDays('));
    assert.ok(bannerFn.includes('streakAtRiskCopy('));
    assert.ok(!bannerFn.includes('sendUserPush'));
    assert.ok(!bannerFn.includes('Notification'));
    assert.ok(!bannerFn.includes('mailto'));
    assert.ok(functionsIndex.includes('if (streak < 2 || !lastVisit || lastVisit === today) return null;'));
    assert.ok(functionsIndex.includes("title: 'Your ' + streak + '-day streak is about to expire'"));
});


Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
