#!/usr/bin/env node
// Dec 30, 2026 (Phil): guided Daily Trifecta popup between quiz, trivia and poll.
// Plain node, no network, no emulator.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
const today = fs.readFileSync(path.join(root, 'today-card.js'), 'utf8');
let passed = 0, failed = 0;
const queue = [];
function test(name, fn) {
    queue.push({ name, fn });
}
function extract(source, signature) {
    const lines = source.split('\n');
    const start = lines.findIndex(l => l.trimStart().startsWith(signature));
    assert.ok(start >= 0, 'missing ' + signature);
    const indent = lines[start].match(/^\s*/)[0];
    for (let i = start + 1; i < lines.length; i++) {
        if (lines[i] === indent + '}' || lines[i] === indent + '};') return lines.slice(start, i + 1).join('\n');
    }
    throw new Error('unterminated ' + signature);
}
const uiStart = src.indexOf('// TRIFECTA UI START');
const uiEnd = src.indexOf('// TRIFECTA UI END');
assert.ok(uiStart >= 0 && uiEnd > uiStart, 'trifecta UI missing');
const ui = src.slice(uiStart, uiEnd);

const fields = { quiz: 'lastQuizDate', trivia: 'lastTriviaDate', poll: 'lastPollDate' };
const tick = () => new Promise(r => setImmediate(r));

function harness(opts) {
    opts = opts || {};
    const store = opts.store || {};
    const calls = [];
    const timers = new Map();
    let timerId = 0;
    const state = { day: '2026-12-30', response: null, fail: false, earlySync: false };

    class El {
        constructor(tag) {
            this.tagName = tag;
            this.children = [];
            this.parentNode = null;
            this.attrs = {};
            this.style = {};
            this.listeners = {};
            this._text = '';
            this.id = '';
            const classes = new Set();
            this.classList = {
                add: c => classes.add(c),
                remove: c => classes.delete(c),
                contains: c => classes.has(c)
            };
        }
        set textContent(v) { this._text = String(v); this.children = []; }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(' '); }
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
        remove() {
            if (this.parentNode) {
                this.parentNode.children = this.parentNode.children.filter(c => c !== this);
                this.parentNode = null;
            }
        }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return this.attrs[k]; }
        addEventListener(k, fn) { this.listeners[k] = fn; }
        focus() { document.activeElement = this; }
        insertBefore(c) { return this.appendChild(c); }
        scrollTo() {}
        querySelector() { return null; }
        querySelectorAll() { return []; }
        all() { return [this].concat(...this.children.map(c => c.all())); }
    }

    const body = new El('body');
    const document = {
        body,
        activeElement: null,
        createElement: tag => new El(tag),
        getElementById: id => body.all().find(e => e.id === id) || null,
        querySelector: () => null,
        querySelectorAll: () => []
    };
    function add(id) {
        const e = new El('div');
        e.id = id;
        body.appendChild(e);
        return e;
    }
    const modal = add('questModal');
    add('questHubOverlay');
    add('questHubBody');

    const localStorage = {
        getItem: k => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
        setItem: (k, v) => {
            if (opts.failUiStorage && k === 'btc_daily_trifecta_ui') throw new Error('storage unavailable');
            store[k] = String(v);
        }
    };
    const ctx = {
        console, document, localStorage, Promise, Date,
        auth: { currentUser: { uid: 'test-user', isAnonymous: false } },
        currentUser: { uid: 'test-user' },
        completedQuests: new Set(),
        currentQuest: null,
        isRetry: false,
        questCount: 0,
        CustomEvent: function(name) { this.type = name; },
        dispatchEvent() {},
        setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
        clearTimeout(id) { timers.delete(id); },
        safeJSON(k, fallback) {
            try { return localStorage.getItem(k) ? JSON.parse(localStorage.getItem(k)) : fallback; }
            catch (e) { return fallback; }
        },
        getDailyKey: () => state.day,
        showToast() {},
        _getTriviaToday: () => ({ index: 0, trivia: { q: 'Q', options: ['A', 'B'] } }),
        _getPollToday: () => ({ index: 0, poll: { id: 'p', options: ['A', 'B'] } }),
        _triviaCanGrade: () => true,
        _markTriviaChecking() {},
        _captureTriviaBaseline() {},
        _capturePollBaseline(id, n, cb) { cb(); },
        _renderTriviaTab() { calls.push('render:trivia'); },
        _renderPollTab() { calls.push('render:poll'); },
        awardTickets: n => calls.push('tickets:' + n),
        contributeSatoshiFavor: () => { calls.push('favor'); return Promise.resolve(null); }
    };
    ctx.window = ctx;
    ctx.getDailyKey = () => state.day;

    function defaults(type) {
        if (type === 'quiz') return { graded: true, pts: 50, awarded: 50, score: 3 };
        if (type === 'trivia') return { success: true, correct: true, awarded: 20, answerIndex: 0 };
        return { awarded: 10 };
    }
    ctx.firebase = {
        functions: () => ({
            httpsCallable: name => async () => {
                const type = { gradeQuest: 'quiz', answerTrivia: 'trivia', dailyPollVote: 'poll' }[name];
                if (!type) return { data: {} };
                if (state.fail) throw new Error('offline');
                const data = state.response || defaults(type);
                const counted = type === 'quiz' ? (data.graded && !data.banned) :
                    type === 'trivia' ? (!data.banned && data.reason !== 'unavailable' && (data.success !== false || data.reason === 'incorrect')) : true;
                if (counted && state.earlySync) ctx.currentUser[fields[type]] = state.day;
                if (counted) ctx.syncLater = () => { ctx.currentUser[fields[type]] = state.day; };
                return { data };
            }
        })
    };
    ctx.showQuestHub = tab => calls.push('open:' + tab);
    ctx.goHome = () => calls.push('home');
    ctx._closeQuestScreen = () => {
        calls.push('close:hub');
        const hub = document.getElementById('questHubOverlay');
        if (hub) hub.remove();
        const hubBody = document.getElementById('questHubBody');
        if (hubBody) hubBody.remove();
    };
    vm.createContext(ctx);
    [
        '_getDailyActivities', '_markDailyActivity', '_announceDailyTrifecta', '_trifectaTail',
        '_checkDailyAllThree', '_triggerDailyAllThreeSF', '_gradeQuestOnServer', 'submitQuest',
        '_getTriviaState', '_setTriviaState', '_triviaStatIndex', '_getPollState', '_setPollState', '_markPollSaving', 'closeQuest'
    ].forEach(name => {
        const sig = (name === 'submitQuest' || name === '_gradeQuestOnServer' ? 'async ' : '') + 'function ' + name + '(';
        vm.runInContext(extract(src, sig), ctx);
    });
    vm.runInContext(extract(src, 'window.triviaAnswer = function'), ctx);
    vm.runInContext(extract(src, 'window.pollVote = function'), ctx);
    // The extracted closeQuest is the same function the browser attaches to window.
    ctx.closeQuestWrapped = ctx.closeQuest;
    vm.runInContext(extract(today, 'window.openTodayQuest = function'), ctx);
    vm.runInContext(extract(today, 'window._todayTrifectaProgress = function'), Object.assign(ctx, {
        quizDone: () => ctx.currentUser.lastQuizDate === state.day,
        triviaDone: () => ctx.currentUser.lastTriviaDate === state.day,
        pollDone: () => ctx.currentUser.lastPollDate === state.day
    }));
    vm.runInContext(ui, ctx);
    (opts.done || []).forEach(t => { ctx.currentUser[fields[t]] = state.day; });

    function popup() { return document.getElementById('dailyTrifectaPopup'); }
    function popups() { return body.all().filter(e => e.id === 'dailyTrifectaPopup'); }
    function button(action) {
        const p = popup();
        return p ? p.all().find(e => e.attrs['data-trifecta-action'] === action) || null : null;
    }
    function flush() {
        const list = Array.from(timers.entries());
        timers.clear();
        list.forEach(([, fn]) => fn());
    }
    async function complete(type, options) {
        options = options || {};
        state.response = options.response || null;
        state.fail = !!options.fail;
        state.earlySync = !!options.earlySync;
        if (type === 'quiz') {
            ctx.currentQuest = { id: 'q1', title: 'Quiz', questions: [{ q: 'Q', options: ['A', 'B'] }] };
            modal.classList.add('open');
            ctx._questSubmitted = false;
            ctx._questAnswers = [0];
            ctx._questCorrect = [0];
            await ctx.submitQuest();
        } else if (type === 'trivia') {
            if (options.resetLocal) delete store.btc_trivia_state;
            ctx._triviaSubmitting = false;
            ctx.triviaAnswer(0);
        } else {
            if (options.resetLocal) delete store.btc_poll_state;
            ctx._pollSubmitting = false;
            ctx._pollVoteReady = true;
            ctx.pollVote(0);
        }
        for (let i = 0; i < 5; i++) await tick();
        if (ctx.syncLater) { ctx.syncLater(); ctx.syncLater = null; }
        if (!options.noFlush) flush();
    }
    return { ctx, store, calls, state, document, modal, popup, popups, button, flush, complete, timers };
}

const orders = [
    ['quiz', 'trivia', 'poll'],
    ['trivia', 'poll', 'quiz'],
    ['poll', 'quiz', 'trivia'],
    ['quiz', 'poll', 'trivia'],
    ['trivia', 'quiz', 'poll'],
    ['poll', 'trivia', 'quiz']
];
const canonical = ['quiz', 'trivia', 'poll'];

orders.forEach(order => {
    test('guided flow in order ' + order.join(' > '), async () => {
        const h = harness();
        const done = [];
        for (let i = 0; i < order.length; i++) {
            await h.complete(order[i], { earlySync: i === 1 });
            done.push(order[i]);
            assert.strictEqual(h.popups().length, 1);
            assert.strictEqual(h.document.getElementById('dailyTrifectaTitle').textContent, 'Daily Trifecta');
            assert.ok(h.popup().textContent.includes((i + 1) + ' of 3 done'), h.popup().textContent);
            assert.ok(h.button('home'));
            assert.ok(!/\u2014/.test(h.popup().textContent));
            if (i < 2) {
                const start = canonical.indexOf(order[i]);
                let expected = null;
                for (let j = 1; j <= 3; j++) {
                    const candidate = canonical[(start + j) % 3];
                    if (!done.includes(candidate)) { expected = candidate; break; }
                }
                h.button('next').onclick();
                assert.strictEqual(h.popup(), null);
                assert.strictEqual(h.calls[h.calls.length - 1], 'open:' + expected);
                assert.ok(!h.modal.classList.contains('open'), 'previous quiz must close');
            } else {
                assert.strictEqual(h.button('next'), null);
                assert.ok(h.popup().textContent.includes('Daily Trifecta complete!'));
                h.button('home').onclick();
                assert.strictEqual(h.popup(), null);
                assert.ok(h.calls.includes('home'));
            }
        }
        assert.strictEqual(h.calls.filter(c => c === 'tickets:1').length, 1);
        assert.strictEqual(h.calls.filter(c => c === 'favor').length, 1);
    });
});

canonical.forEach(type => {
    test('Home from ' + type + ' closes quiz and quest screen', async () => {
        const h = harness();
        await h.complete(type);
        h.button('home').onclick();
        assert.strictEqual(h.popup(), null);
        assert.ok(!h.modal.classList.contains('open'));
        assert.strictEqual(h.document.getElementById('questHubOverlay'), null);
        assert.ok(h.calls.includes('home'));
        assert.ok(!h.calls.some(c => c.startsWith('open:')));
    });
});

test('duplicate events, repeat quiz, and reload do not reopen the popup', async () => {
    const h = harness();
    const before = h.ctx._dailyTrifecta.begin('quiz');
    await h.complete('quiz', { noFlush: true });
    h.ctx._dailyTrifecta.complete(before);
    h.flush();
    assert.strictEqual(h.popups().length, 1);
    h.popup().children[0].children[0].children[1].onclick();
    assert.strictEqual(h.popup(), null);
    h.ctx._dailyTrifecta.complete(before);
    h.flush();
    assert.strictEqual(h.popup(), null);
    await h.complete('quiz');
    assert.strictEqual(h.popup(), null);
    const reloaded = harness({ store: h.store });
    await reloaded.complete('quiz');
    assert.strictEqual(reloaded.popup(), null);
});

test('already completed trifecta never shows the popup, including another device', async () => {
    const h = harness({ done: ['quiz', 'trivia', 'poll'] });
    await h.complete('quiz');
    await h.complete('trivia');
    await h.complete('poll');
    assert.strictEqual(h.popup(), null);

    const after = harness();
    for (const t of canonical) await after.complete(t);
    after.button('home').onclick();
    await after.complete('quiz');
    assert.strictEqual(after.popup(), null);
});

test('Next skips requirements already completed on another device', async () => {
    const h = harness({ done: ['trivia'] });
    await h.complete('quiz');
    assert.ok(h.popup().textContent.includes('2 of 3 done'));
    h.button('next').onclick();
    assert.ok(h.calls.includes('open:poll'));

    const late = harness();
    await late.complete('quiz');
    late.ctx.currentUser.lastTriviaDate = late.state.day;
    late.button('next').onclick();
    assert.ok(late.calls.includes('open:poll'));
});

test('zero-point graded quiz counts for navigation without changing reward state', async () => {
    const h = harness();
    await h.complete('quiz', { response: { graded: true, pts: 0, awarded: 0, score: 0 } });
    assert.ok(h.popup());
    assert.ok(h.popup().textContent.includes('1 of 3 done'));
    assert.ok(!JSON.parse(h.store.btc_daily_activities || '{}').quiz);
});

test('failed, banned, and previously recorded attempts do not show the popup', async () => {
    const cases = [
        ['quiz', { fail: true }],
        ['quiz', { response: { graded: false, pts: 0 } }],
        ['quiz', { response: { graded: true, banned: true, pts: 0 } }],
        ['trivia', { fail: true }],
        ['trivia', { response: { banned: true, reason: 'banned' } }],
        ['trivia', { response: { success: true, correct: true, alreadyClaimed: true, reason: 'already-claimed' } }],
        ['poll', { fail: true }],
        ['poll', { response: { already: true } }]
    ];
    for (const [type, options] of cases) {
        const h = harness();
        await h.complete(type, options);
        assert.strictEqual(h.popup(), null, type + ' ' + JSON.stringify(options));
    }
    const wrong = harness();
    await wrong.complete('trivia', { response: { success: false, correct: false, reason: 'incorrect' } });
    assert.ok(wrong.popup(), 'answering trivia incorrectly still completes the daily trivia');
});

test('new day starts a new guided flow', async () => {
    const h = harness({ done: ['quiz', 'trivia', 'poll'] });
    h.state.day = '2026-12-31';
    await h.complete('poll');
    assert.ok(h.popup());
    assert.ok(h.popup().textContent.includes('1 of 3 done'));
});

test('popup and rewards still work if only the UI dedupe storage fails', async () => {
    const h = harness({ failUiStorage: true });
    for (const t of canonical) await h.complete(t);
    assert.ok(h.popup().textContent.includes('3 of 3 done'));
    assert.strictEqual(h.calls.filter(c => c === 'tickets:1').length, 1);
    h.button('home').onclick();
    await h.complete('quiz');
    assert.strictEqual(h.popup(), null);
});

test('account change before display suppresses the popup', async () => {
    const h = harness();
    await h.complete('trivia', { noFlush: true });
    h.ctx.auth.currentUser = { uid: 'other-user', isAnonymous: false };
    h.flush();
    assert.strictEqual(h.popup(), null);
});

(async () => {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('  ok  ' + t.name); }
        catch (e) { failed++; console.log('  FAIL ' + t.name + ': ' + (e && e.stack || e)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
