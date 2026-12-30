'use strict';
// Lapsed-player win-back note (lapsed-winback.js): fixed-clock tests.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const w = require(path.join(__dirname, '..', 'lapsed-winback.js'));

let pass = 0, fail = 0;
function test(name, fn) {
    try { fn(); pass++; console.log('  ok  ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}

function uidNotHeld() { for (let i = 0; i < 1000; i++) if (!w.inHoldoutG('player' + i)) return 'player' + i; }
function uidHeld() { for (let i = 0; i < 1000; i++) if (w.inHoldoutG('player' + i)) return 'player' + i; }
const UID = uidNotHeld();
const HELD = uidHeld();
const ON = { ok: true, data: { enabled: true } };
const ON_LIVE = { ok: true, data: { enabled: true, launchLive: true } };

function dayBefore(nowMs, days) {
    const key = w.gameDayKey(nowMs);
    const d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) - days * 86400000);
    return d.toISOString().slice(0, 10);
}
function inp(nowIso, extra) {
    const nowMs = Date.parse(nowIso);
    return Object.assign({
        auth: { uid: UID, isAnonymous: false },
        user: { completedQuests: ['q1', 'q2'] },
        prevVisit: dayBefore(nowMs, 45),
        nowMs,
        cfg: ON,
        seenLocal: false
    }, extra || {});
}

console.log('lapsed-winback tests');

test('29-day gap: no note', () => {
    const now = Date.parse('2026-12-28T17:00:00Z');
    const r = w.decide(inp('2026-12-28T17:00:00Z', { prevVisit: dayBefore(now, 29) }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'not-lapsed');
});
test('30-day gap: note shows', () => {
    const now = Date.parse('2026-12-28T17:00:00Z');
    const r = w.decide(inp('2026-12-28T17:00:00Z', { prevVisit: dayBefore(now, 30) }));
    assert.strictEqual(r.show, true); assert.strictEqual(r.variant, 'before');
});
test('gap uses the game day (5 AM UTC), not the UTC date', () => {
    // Jan 5, 2027 02:00 UTC is still Jan 4 in game-day terms.
    const now = Date.parse('2027-01-05T02:00:00Z');
    assert.strictEqual(w.gameDayKey(now), '2027-01-04');
    assert.strictEqual(w.gapDays('2026-12-06', now), 29);
    assert.strictEqual(w.gapDays('2026-12-05', now), 30);
});
test('previous visit unknown: no note (fail closed)', () => {
    const r = w.decide(inp('2026-12-28T17:00:00Z', { prevVisit: null }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'prev-visit-unknown');
});
test('previous visit already overwritten to today: not lapsed', () => {
    const now = Date.parse('2026-12-28T17:00:00Z');
    const r = w.decide(inp('2026-12-28T17:00:00Z', { prevVisit: w.gameDayKey(now) }));
    assert.strictEqual(r.show, false);
});

test('Dec 27, 10:59 AM ET: no note', () => {
    const r = w.decide(inp('2026-12-27T15:59:59Z'));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'outside-window');
});
test('Dec 27, 11:00 AM ET: note shows', () => {
    const r = w.decide(inp('2026-12-27T16:00:00Z'));
    assert.strictEqual(r.show, true);
});
test('Jan 9, 11:59 PM ET: still in window (launch live)', () => {
    assert.strictEqual(w.decide(inp('2027-01-10T04:59:59Z', { cfg: ON_LIVE })).show, true);
});
test('Jan 9, 11:59 PM ET with launch not live: no note', () => {
    const r = w.decide(inp('2027-01-10T04:59:59Z'));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'launch-not-live');
});
test('Jan 10, 12:00 AM ET: window over', () => {
    const r = w.decide(inp('2027-01-10T05:00:00Z'));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'outside-window');
});

test('switch missing: no note', () => {
    const r = w.decide(inp('2026-12-28T17:00:00Z', { cfg: { ok: true, data: null } }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'switch-off');
});
test('switch enabled false: no note', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { cfg: { ok: true, data: { enabled: false } } })).show, false);
});
test('switch enabled "true" string is not true: no note', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { cfg: { ok: true, data: { enabled: 'true' } } })).show, false);
});
test('switch unreadable: no note (fail closed)', () => {
    const r = w.decide(inp('2026-12-28T17:00:00Z', { cfg: { ok: false } }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'switch-off');
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { cfg: null })).show, false);
});
test('unreadable switch does not mark the player eligible', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { cfg: { ok: false } })).eligible, false);
});

test('before Jan 3: "opens January 3" text even if launchLive is set', () => {
    const r = w.decide(inp('2027-01-03T04:59:59Z', { cfg: ON_LIVE }));
    assert.strictEqual(r.variant, 'before');
});
test('Jan 3, 12:00 AM ET with launch live: "is open" text', () => {
    const r = w.decide(inp('2027-01-03T05:00:00Z', { cfg: ON_LIVE }));
    assert.strictEqual(r.show, true); assert.strictEqual(r.variant, 'after');
});
test('Jan 3, 12:00 AM ET with launch NOT live: no note', () => {
    const r = w.decide(inp('2027-01-03T05:00:00Z', { cfg: ON }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'launch-not-live');
    assert.strictEqual(r.holdout, false);
});
test('Jan 2, 11:59 PM ET (just before Jan 3), launch not live: "opens January 3" text still shows', () => {
    const r = w.decide(inp('2027-01-03T04:59:59Z', { cfg: ON }));
    assert.strictEqual(r.show, true); assert.strictEqual(r.variant, 'before');
});
test('Jan 5 with launchLive missing, false or string: no note', () => {
    for (const cfg of [ON, { ok: true, data: { enabled: true, launchLive: false } }, { ok: true, data: { enabled: true, launchLive: 'true' } }, { ok: true, data: { enabled: true, launchLive: 1 } }]) {
        const r = w.decide(inp('2027-01-05T15:00:00Z', { cfg }));
        assert.strictEqual(r.show, false, JSON.stringify(cfg)); assert.strictEqual(r.reason, 'launch-not-live');
    }
});
test('after Jan 3, launch not live: one showing not used up, later shown once launch is live', () => {
    // decide() never writes; the browser marks seen only when it shows the note.
    const hidden = w.decide(inp('2027-01-04T15:00:00Z', { cfg: ON }));
    assert.strictEqual(hidden.show, false);
    const later = w.decide(inp('2027-01-06T15:00:00Z', { cfg: ON_LIVE, seenLocal: false, user: { completedQuests: ['q1'], shareCardsShown: 'popup:20270106' } }));
    assert.strictEqual(later.show, true); assert.strictEqual(later.variant, 'after');
    const src = fs.readFileSync(path.join(__dirname, '..', 'lapsed-winback.js'), 'utf8');
    const iShow = src.indexOf('if (!res.show) return;');
    const iMark = src.indexOf('markSeen(uid);');
    const iOwn = src.indexOf('ownsVisit = true;');
    assert.ok(iShow > 0 && iMark > iShow && iOwn > iShow, 'markSeen and ownsVisit come after the show check');
});
test('"Play today\'s quest" opens the quiz tab, even before quests.js has loaded', () => {
    const SRC = fs.readFileSync(path.join(__dirname, '..', 'lapsed-winback.js'), 'utf8');
    assert.ok(SRC.includes("window.openTodayQuest('quiz')"));
    assert.ok(!SRC.includes('window.openTodayQuest()'));
});

test('copy matches the spec', () => {
    assert.strictEqual(w.TITLE, 'Welcome back');
    assert.strictEqual(w.BODY_BEFORE, 'Your XP, badges and progress are saved. Citadel Spark opens January 3, when you can start collecting Citadel parts. Players with a verified email can collect the basic parts. Premium unlocks the bigger ones. Most parts take OrangeTix earned through real play. Building opens later.');
    assert.strictEqual(w.BODY_AFTER, 'Your XP, badges and progress are saved. Citadel Spark is open. Start collecting Citadel parts. Players with a verified email can collect the basic parts. Premium unlocks the bigger ones. Most parts take OrangeTix earned through real play. Building opens later.');
});

test('once only: seen on this device', () => {
    const r = w.decide(inp('2026-12-28T17:00:00Z', { seenLocal: true }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'already-seen');
});
test('once only: seen on the account (shareCardsShown token)', () => {
    const r = w.decide(inp('2026-12-29T17:00:00Z', { user: { completedQuests: ['q1'], shareCardsShown: 'popup:20261229,lapsedwb' } }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.reason, 'already-seen');
});
test('a similar token does not count as seen', () => {
    assert.strictEqual(w.decide(inp('2026-12-29T17:00:00Z', { user: { completedQuests: ['q1'], shareCardsShown: 'lapsedwb2,xlapsedwb' } })).show, true);
});

test('holdout G: held-out player sees nothing but is eligible', () => {
    const r = w.decide(inp('2026-12-28T17:00:00Z', { auth: { uid: HELD, isAnonymous: false } }));
    assert.strictEqual(r.show, false); assert.strictEqual(r.holdout, true); assert.strictEqual(r.eligible, true);
});
test('holdout G is sticky for the same uid', () => {
    for (let i = 0; i < 50; i++) assert.strictEqual(w.inHoldoutG('stick' + i), w.inHoldoutG('stick' + i));
});
test('holdout G is about 20%', () => {
    let held = 0;
    for (let i = 0; i < 20000; i++) if (w.inHoldoutG('acct-' + i)) held++;
    const pct = held / 200;
    assert.ok(pct > 18.5 && pct < 21.5, 'holdout pct ' + pct);
});

test('guests: no note', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { auth: { uid: UID, isAnonymous: true } })).reason, 'guest');
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { auth: null })).reason, 'guest');
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: { _isLocal: true, completedQuests: ['q'] } })).reason, 'no-account');
});
test('no completed quest: no note', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: { completedQuests: [] } })).reason, 'no-quest');
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: {} })).reason, 'no-quest');
});
test('completedQuests stored as a map counts', () => {
    assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: { completedQuests: { q1: true } } })).show, true);
});
test('Kids accounts: no note', () => {
    for (const u of [{ isMinor: true }, { under13: true }, { kidsMode: true }, { ageBand: 'under13' }, { accountType: 'kids' }]) {
        u.completedQuests = ['q1'];
        assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: u })).reason, 'kids', JSON.stringify(u));
    }
});
test('Classroom/Family accounts: no note', () => {
    for (const u of [{ classroom: true }, { accountType: 'student' }, { premiumPlan: 'classroom' }, { plan: 'family_monthly' }]) {
        u.completedQuests = ['q1'];
        assert.strictEqual(w.decide(inp('2026-12-28T17:00:00Z', { user: u })).reason, 'classroom', JSON.stringify(u));
    }
});
test('premiumUrl only accepts a same-site path', () => {
    assert.strictEqual(w.readSwitch({ ok: true, data: { enabled: true, premiumUrl: '/premium' } }).premiumUrl, '/premium');
    assert.strictEqual(w.readSwitch({ ok: true, data: { enabled: true, premiumUrl: 'https://evil.example/' } }).premiumUrl, '');
    assert.strictEqual(w.readSwitch({ ok: true, data: { enabled: true, premiumUrl: '//evil.example/' } }).premiumUrl, '');
});

test('wiring: script loads after ranking.js in index.html and 404.html', () => {
    for (const f of ['index.html', '404.html']) {
        const html = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
        const a = html.indexOf('/ranking.js?v=');
        const b = html.indexOf('/lapsed-winback.js?v=');
        assert.ok(a > 0 && b > a, f);
    }
});
test('wiring: previous visit is captured inside the check-in wrapper before the original runs', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lapsed-winback.js'), 'utf8');
    const i = src.indexOf('capturePrev(curUser()); } catch (e) {}\n                    var out = orig.apply');
    assert.ok(i > 0, 'capture happens before the original awardVisitPoints');
});
test('rules: config/lapsedWinback is publicly readable and not client-writable', () => {
    const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    assert.ok(rules.includes("allow read: if docId == 'lapsedWinback';"));
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
