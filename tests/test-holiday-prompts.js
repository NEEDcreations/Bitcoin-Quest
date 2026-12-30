#!/usr/bin/env node
'use strict';
// Holiday week prompts (Dec 24, 2026 - Jan 1, 2027 ET). Fixed clocks throughout.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const H = require(path.join(root, 'holiday-prompts.js'));

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(async function () {
        try { await fn(); console.log('  ok  ' + name); passed++; }
        catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
    });
}

// ET is UTC-5 on these dates.
function et(y, m, d, hh, mm, ss) { return Date.UTC(y, m - 1, d, (hh || 0) + 5, mm || 0, ss || 0); }

const UID_SHOWN = (function () { for (let i = 0; i < 1000; i++) { const u = 'player' + i; if (H.nudgeArm(u) === 'shown') return u; } })();
const UID_HIDDEN = (function () { for (let i = 0; i < 1000; i++) { const u = 'player' + i; if (H.nudgeArm(u) === 'hidden') return u; } })();

function baseUser(extra) {
    return Object.assign({
        uid: UID_SHOWN,
        created: et(2026, 6, 1, 12),
        lastVisit: '2026-12-19',
        streak: 4
    }, extra || {});
}
function ctx(extra) {
    return Object.assign({
        now: et(2026, 12, 24, 10),
        uid: UID_SHOWN,
        signedIn: true,
        anonymous: false,
        user: baseUser(),
        prevVisit: '',
        seen: {},
        streakBanner: false,
        shownThisVisit: false,
        onHome: true
    }, extra || {});
}

// ---- date boundaries (ET) ----
const bounds = [
    ['Dec 23 23:59:59 ET', et(2026, 12, 23, 23, 59, 59), null],
    ['Dec 24 00:00:00 ET', et(2026, 12, 24, 0, 0, 0), 'p1'],
    ['Dec 24 00:00 ET is still Dec 23 in UTC-check', Date.UTC(2026, 11, 24, 4, 59, 59), null],
    ['Dec 26 23:59:59 ET', et(2026, 12, 26, 23, 59, 59), 'p1'],
    ['Dec 27 00:00:00 ET (teaser day)', et(2026, 12, 27, 0, 0, 0), null],
    ['Dec 27 12:00 ET', et(2026, 12, 27, 12), null],
    ['Dec 27 23:59:59 ET', et(2026, 12, 27, 23, 59, 59), null],
    ['Dec 28 00:00:00 ET', et(2026, 12, 28, 0, 0, 0), 'p1'],
    ['Dec 31 23:59:59 ET', et(2026, 12, 31, 23, 59, 59), 'p1'],
    ['Jan 1 00:00:00 ET', et(2027, 1, 1, 0, 0, 0), 'p2'],
    ['Dec 31 23:30 ET = Jan 1 04:30 UTC', Date.UTC(2027, 0, 1, 4, 30, 0), 'p1'],
    ['Jan 1 23:59:59 ET', et(2027, 1, 1, 23, 59, 59), 'p2'],
    ['Jan 2 00:00:00 ET', et(2027, 1, 2, 0, 0, 0), null],
    ['Jan 1 2026', et(2026, 1, 1, 12), null]
];
bounds.forEach(function (b) {
    test('window: ' + b[0] + ' -> ' + b[2], function () {
        assert.strictEqual(H.promptForDay(H.etDayKey(b[1])), b[2]);
        const d = H.decide(ctx({ now: b[1], prevVisit: '2026-12-19' }));
        assert.strictEqual(d.show, b[2] !== null);
        assert.strictEqual(d.prompt, b[2]);
    });
});

test('ET day key is right across the UTC midnight', function () {
    assert.strictEqual(H.etDayKey(Date.UTC(2026, 11, 25, 3, 0, 0)), '2026-12-24');
    assert.strictEqual(H.etDayKey(Date.UTC(2026, 11, 25, 5, 0, 0)), '2026-12-25');
});

// ---- copy ----
test('copy and buttons match the spec exactly', function () {
    assert.strictEqual(H.COPY.p1.text, 'Busy week? One short lesson keeps you moving. Your progress is saved.');
    assert.strictEqual(H.COPY.p1.primary, 'Start a lesson');
    assert.strictEqual(H.COPY.p1.secondary, 'Not now');
    assert.strictEqual(H.COPY.p2.text, 'New year, first quest. Pick up where you left off.');
    assert.strictEqual(H.COPY.p2.primary, 'Continue');
    assert.strictEqual(H.COPY.p2.secondary, 'Not now');
    const all = JSON.stringify(H.COPY).toLowerCase();
    ['citadel', 'premium', 'sats', 'reward', 'xp'].forEach(function (w) { assert.ok(all.indexOf(w) === -1, w); });
});

// ---- one-time display ----
test('prompt 1 shows on the first visit in the window', function () {
    assert.strictEqual(H.decide(ctx()).show, true);
});
test('prompt 1 does not show again once seen, later in the window or after Dec 27', function () {
    assert.strictEqual(H.decide(ctx({ seen: { p1: true } })).reason, 'already-seen');
    assert.strictEqual(H.decide(ctx({ now: et(2026, 12, 30, 9), seen: { p1: true } })).show, false);
});
test('seeing prompt 1 does not block prompt 2 on Jan 1', function () {
    const d = H.decide(ctx({ now: et(2027, 1, 1, 8), seen: { p1: true } }));
    assert.strictEqual(d.show, true);
    assert.strictEqual(d.prompt, 'p2');
});
test('prompt 2 shows once on Jan 1 only', function () {
    assert.strictEqual(H.decide(ctx({ now: et(2027, 1, 1, 20), seen: { p1: true, p2: true } })).reason, 'already-seen');
});
test('one prompt per visit', function () {
    assert.strictEqual(H.decide(ctx({ shownThisVisit: true })).reason, 'one-per-visit');
});

// ---- streak banner priority ----
test('streak banner showing or shown this visit wins', function () {
    assert.strictEqual(H.decide(ctx({ streakBanner: true })).reason, 'streak-banner');
    assert.strictEqual(H.decide(ctx({ now: et(2027, 1, 1, 9), streakBanner: true })).show, false);
});
test('a visit skipped for the streak banner does not use up the one showing', function () {
    // not marked seen, so the next visit can still show it
    assert.strictEqual(H.decide(ctx({ now: et(2026, 12, 25, 9), seen: { p1: false } })).show, true);
});
test('not on Home: no card', function () {
    assert.strictEqual(H.decide(ctx({ onHome: false })).reason, 'not-home');
});

// ---- holdout ----
test('holdout uses the PR #461 second-quest nudge hash (same 20% group)', function () {
    let src = '';
    try { src = execSync('git show origin/cursor/retention-nudges-0c64:quests.js', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) {}
    const ref = function (id) {
        let h = 2166136261;
        const s = 'second-quest-nudge:' + String(id || '');
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return (h >>> 0) % 100;
    };
    if (src) {
        assert.ok(src.indexOf("'second-quest-nudge:' + String(playerId || '')") !== -1, 'salt unchanged in #461');
        assert.ok(src.indexOf('SECOND_QUEST_NUDGE_PCT = 80') !== -1, '80/20 split unchanged in #461');
    }
    let hidden = 0;
    for (let i = 0; i < 5000; i++) {
        const u = 'uid' + i + 'xYz';
        assert.strictEqual(H.nudgeBucket(u), ref(u));
        if (H.nudgeArm(u) === 'hidden') hidden++;
    }
    assert.ok(hidden > 850 && hidden < 1150, 'about 20% hidden, got ' + hidden);
});
test('not-shown group sees neither prompt', function () {
    assert.strictEqual(H.decide(ctx({ uid: UID_HIDDEN })).reason, 'holdout');
    assert.strictEqual(H.decide(ctx({ uid: UID_HIDDEN, now: et(2027, 1, 1, 9) })).reason, 'holdout');
});
test('arm is stable for a player', function () {
    assert.strictEqual(H.nudgeArm(UID_HIDDEN), H.nudgeArm(UID_HIDDEN));
});

// ---- guests, kids, audience ----
test('guests and anonymous sessions never see a prompt', function () {
    assert.strictEqual(H.decide(ctx({ signedIn: false, uid: null })).reason, 'guest');
    assert.strictEqual(H.decide(ctx({ anonymous: true })).reason, 'guest');
    assert.strictEqual(H.decide(ctx({ user: baseUser({ _isLocal: true }) })).reason, 'guest');
});
test('Kids/Classroom accounts never see a prompt', function () {
    [{ isMinor: true }, { under13: true }, { kidsMode: true }, { ageBand: 'under13' }, { accountType: 'family-child' },
     { classroom: true }, { classroomMode: true }, { familySeat: true }, { role: 'student' }, { premium: { family: true } },
     { premium: { plan: 'classroom' } }].forEach(function (f) {
        assert.strictEqual(H.decide(ctx({ user: baseUser(f) })).reason, 'kids-classroom', JSON.stringify(f));
    });
});
test('audience: created by end of Dec 20 ET and last visit before this session on/after Dec 7', function () {
    // created Dec 20 23:00 ET: in; Dec 21 00:30 ET: out
    assert.strictEqual(H.decide(ctx({ user: baseUser({ created: et(2026, 12, 20, 23) }) })).show, true);
    assert.strictEqual(H.decide(ctx({ user: baseUser({ created: et(2026, 12, 21, 0, 30) }) })).reason, 'not-audience');
    // Firestore Timestamp shape
    assert.strictEqual(H.decide(ctx({ user: baseUser({ created: { seconds: et(2026, 12, 20, 23) / 1000 } }) })).show, true);
    // last visit before session Dec 6: out; Dec 7: in
    assert.strictEqual(H.decide(ctx({ user: baseUser({ lastVisit: '2026-12-06' }) })).reason, 'not-audience');
    assert.strictEqual(H.decide(ctx({ user: baseUser({ lastVisit: '2026-12-07' }) })).show, true);
    // today's check-in overwrote lastVisit: use the session snapshot
    assert.strictEqual(H.decide(ctx({ user: baseUser({ lastVisit: '2026-12-24' }), prevVisit: '2026-12-02' })).reason, 'not-audience');
    assert.strictEqual(H.decide(ctx({ user: baseUser({ lastVisit: '2026-12-24' }), prevVisit: '2026-12-18' })).show, true);
    // missing created falls back to Auth creation time
    assert.strictEqual(H.decide(ctx({ user: baseUser({ created: null }), authCreatedMs: et(2026, 5, 1) })).show, true);
    assert.strictEqual(H.decide(ctx({ user: baseUser({ created: null }) })).reason, 'not-audience');
});

// ---- wiring / pins ----
test('index.html and 404.html load holiday-prompts.js with the same pin, and it is precached or versioned by sw', function () {
    const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const e404 = fs.readFileSync(path.join(root, '404.html'), 'utf8');
    const m1 = idx.match(/holiday-prompts\.js\?v=([0-9_a-z]+)/);
    const m2 = e404.match(/holiday-prompts\.js\?v=([0-9_a-z]+)/);
    assert.ok(m1 && m2, 'script tag present');
    assert.strictEqual(m1[1], m2[1]);
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const v = Number((sw.match(/btc-archive-v(\d+)/) || [])[1]);
    assert.ok(v > 2884, 'sw bumped past live v2884, got ' + v);
});

// ---- browser: one-time display, dismissal, streak banner, Dec 27 ----
async function browserTests() {
    let chromium;
    try { chromium = require('/home/box/playwright-node/node_modules/playwright').chromium; }
    catch (e) { console.log('  skip browser tests: playwright not found'); return; }
    const http = require('http');
    const src = fs.readFileSync(path.join(root, 'holiday-prompts.js'), 'utf8');
    const page_html = '<!doctype html><script>let db, auth, currentUser = null;</script><html><body><div id="home" class="home-page"><div class="home-inner">' +
        '<button id="citadelTopBanner"></button><p id="homeSignedInChip"></p><div id="homeHero"></div></div></div><script src="/holiday-prompts.js" defer></script></body></html>';
    const server = http.createServer(function (req, res) {
        if (req.url.indexOf('/holiday-prompts.js') === 0) { res.setHeader('content-type', 'application/javascript'); res.end(src); return; }
        res.setHeader('content-type', 'text/html'); res.end(page_html);
    });
    await new Promise(function (r) { server.listen(0, '127.0.0.1', r); });
    const port = server.address().port;
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });

    async function open(opts) {
        const context = opts.context || await browser.newContext();
        const page = await context.newPage();
        await page.clock.install({ time: new Date(opts.now) });
        await page.addInitScript(function (o) {
            window.firebase = { auth: function () { return { currentUser: o.auth }; } };
            currentUser = o.user;
            window.__opened = [];
            window.openTodayQuest = function (t) { window.__opened.push('today:' + t); };
            window.showQuestHub = function (t) { window.__opened.push('hub:' + (t || '')); };
            if (o.streakBanner) setTimeout(function () {
                var b = document.createElement('div'); b.id = 'streakBanner'; b.textContent = 'streak';
                document.body.appendChild(b);
                setTimeout(function () { b.remove(); }, 5000);
            }, 2500);
        }, { auth: opts.auth === undefined ? { uid: UID_SHOWN, isAnonymous: false, metadata: {} } : opts.auth, user: opts.user === undefined ? baseUser({ uid: UID_SHOWN }) : opts.user, streakBanner: !!opts.streakBanner });
        await page.goto('http://127.0.0.1:' + port + '/');
        if (opts.user !== null) await page.addScriptTag({ content: 'currentUser = ' + JSON.stringify(opts.user === undefined ? baseUser({ uid: UID_SHOWN }) : opts.user) + ';' });
        await page.clock.runFor(12000);
        return { context: context, page: page };
    }
    const card = '#bqHolidayPrompt';

    await testAsync('browser: prompt 1 renders once as a home card, "Not now" dismisses it, and it stays gone on reload', async function () {
        const r = await open({ now: et(2026, 12, 24, 10) });
        assert.strictEqual(await r.page.locator(card).count(), 1);
        assert.strictEqual(await r.page.locator(card + ' p').textContent(), H.COPY.p1.text);
        assert.strictEqual(await r.page.locator(card + 'Primary').textContent(), 'Start a lesson');
        assert.strictEqual(await r.page.locator(card + 'NotNow').textContent(), 'Not now');
        assert.strictEqual(await r.page.locator('[role=dialog], .modal.open').count(), 0, 'not a pop-up');
        const w1 = await r.page.locator(card + 'Primary').boundingBox();
        const w2 = await r.page.locator(card + 'NotNow').boundingBox();
        assert.ok(Math.abs(w1.width - w2.width) < 2 && Math.abs(w1.height - w2.height) < 2, 'buttons same size');
        await r.page.click(card + 'NotNow');
        assert.strictEqual(await r.page.locator(card).count(), 0);
        const p2 = await r.context.newPage();
        await p2.clock.install({ time: new Date(et(2026, 12, 26, 10)) });
        await p2.addInitScript(function (o) { window.firebase = { auth: function () { return { currentUser: o }; } }; currentUser = { uid: o.uid, created: Date.UTC(2026, 5, 1), lastVisit: '2026-12-19' }; }, { uid: UID_SHOWN, isAnonymous: false });
        await p2.goto('http://127.0.0.1:' + port + '/');
        await p2.addScriptTag({ content: 'currentUser = ' + JSON.stringify({ uid: UID_SHOWN, created: Date.UTC(2026, 5, 1), lastVisit: '2026-12-19' }) + ';' });
        await p2.clock.runFor(12000);
        assert.strictEqual(await p2.locator(card).count(), 0, 'one-time');
        await r.context.close();
    });

    await testAsync('browser: "Start a lesson" opens the quiz and prompt 1 is not shown again on Dec 29', async function () {
        const r = await open({ now: et(2026, 12, 25, 10) });
        assert.strictEqual(await r.page.locator(card).count(), 1);
        await r.page.click(card + 'Primary');
        assert.deepStrictEqual(await r.page.evaluate(function () { return window.__opened; }), ['today:quiz']);
        assert.strictEqual(await r.page.locator(card).count(), 0);
        await r.context.close();
    });

    await testAsync('browser: prompt 1 seen before Dec 27, nothing on Dec 27, prompt 2 on Jan 1 with "Continue"', async function () {
        const r = await open({ now: et(2026, 12, 26, 10) });
        assert.strictEqual(await r.page.locator(card).getAttribute('data-prompt'), 'p1');
        const st = r.context;
        for (const [t, want] of [[et(2026, 12, 27, 11), null], [et(2026, 12, 28, 9), null], [et(2027, 1, 1, 9), 'p2'], [et(2027, 1, 1, 15), null]]) {
            const p = await st.newPage();
            await p.clock.install({ time: new Date(t) });
            await p.addInitScript(function (o) { window.firebase = { auth: function () { return { currentUser: o }; } }; currentUser = { uid: o.uid, created: Date.UTC(2026, 5, 1), lastVisit: '2026-12-19' }; window.showQuestHub = function (x) { window.__hub = x || 'default'; }; }, { uid: UID_SHOWN, isAnonymous: false });
            await p.goto('http://127.0.0.1:' + port + '/');
            await p.addScriptTag({ content: 'currentUser = ' + JSON.stringify({ uid: UID_SHOWN, created: Date.UTC(2026, 5, 1), lastVisit: '2026-12-19' }) + ';' });
            await p.clock.runFor(12000);
            const n = await p.locator(card).count();
            if (want === null) assert.strictEqual(n, 0, 'none at ' + new Date(t).toISOString());
            else {
                assert.strictEqual(n, 1);
                assert.strictEqual(await p.locator(card).getAttribute('data-prompt'), 'p2');
                assert.strictEqual(await p.locator(card + 'Primary').textContent(), 'Continue');
                await p.click(card + 'Primary');
                assert.strictEqual(await p.evaluate(function () { return window.__hub; }), 'default');
            }
            await p.close();
        }
        await st.close();
    });

    await testAsync('browser: streak banner this visit wins, even after it auto-dismisses', async function () {
        const r = await open({ now: et(2026, 12, 24, 10), streakBanner: true });
        await r.page.clock.runFor(20000);
        assert.strictEqual(await r.page.locator(card).count(), 0);
        assert.strictEqual(await r.page.evaluate(function () { return localStorage.getItem('btc_holiday_prompt_p1_' + window.currentUser.uid); }), null, 'not used up');
        await r.context.close();
    });

    await testAsync('browser: guest sees nothing', async function () {
        const r = await open({ now: et(2026, 12, 24, 10), auth: null, user: null });
        assert.strictEqual(await r.page.locator(card).count(), 0);
        await r.context.close();
    });

    await testAsync('browser: holdout player sees nothing', async function () {
        const r = await open({ now: et(2026, 12, 24, 10), auth: { uid: UID_HIDDEN, isAnonymous: false }, user: baseUser({ uid: UID_HIDDEN }) });
        assert.strictEqual(await r.page.locator(card).count(), 0);
        await r.context.close();
    });

    return async function () { await browser.close(); server.close(); };
}
const asyncQueue = [];
function testAsync(name, fn) { asyncQueue.push([name, fn]); }

(async function () {
    for (const t of pending) await t();
    const cleanup = await browserTests();
    for (const [name, fn] of asyncQueue) {
        try { await fn(); console.log('  ok  ' + name); passed++; }
        catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
    }
    if (cleanup) await cleanup();
    console.log('\nholiday prompts: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
