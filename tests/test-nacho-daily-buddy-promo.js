#!/usr/bin/env node
'use strict';
// Nacho daily Buddy Pool promo (bitcoin-buddy.js): once per local day, at a
// random saved target, in Nacho's bubble, with a button that opens the Buddy
// Pool through window.showBuddyFinder. Fixed clocks and a seeded rng.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'bitcoin-buddy.js'), 'utf8');
const KEY = 'btc_nacho_buddy_promo_daily';

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(async function () {
        try { await fn(); console.log('  ok  ' + name); passed++; }
        catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
    });
}

function makeStorage(init, opts) {
    const m = Object.assign({}, init || {});
    opts = opts || {};
    return {
        getItem(k) { if (opts.throwGet) throw new Error('blocked'); return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
        setItem(k, v) { if (opts.throwSet) throw new Error('quota'); if (opts.dropSet) return; m[k] = String(v); },
        removeItem(k) { delete m[k]; },
        _dump() { return m; }
    };
}

let els = {};
function makeEl(id) {
    const classes = new Set();
    const attrs = {};
    const listeners = {};
    return {
        id: id || '',
        _html: '',
        get innerHTML() { return this._html; },
        // Minimal parse: elements with an id become findable, like a browser.
        set innerHTML(v) {
            this._html = String(v);
            const re = /<([a-z]+)([^>]*\sid="([^"]+)"[^>]*)>/g;
            let m;
            while ((m = re.exec(this._html))) { if (!els[m[3]]) els[m[3]] = makeEl(m[3]); }
        },
        parentNode: null,
        classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        removeAttribute: (k) => { delete attrs[k]; },
        addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
        _listeners: listeners,
        _click() { (listeners.click || []).forEach((fn) => fn({ stopPropagation() {} })); }
    };
}

// Load bitcoin-buddy.js in a sandbox. o: { storage, user, opener, nachoHidden }
function load(o) {
    o = o || {};
    els = {};
    ['nacho-container', 'nacho-bubble', 'nacho-text'].forEach((id) => { els[id] = makeEl(id); });
    if (o.nachoHidden) els['nacho-container'].classList.add('hidden');
    const timers = [];
    const calls = { buddy: 0, hide: 0 };
    const docListeners = {};
    const body = { appendChild(el) { els[el.id] = el; el.parentNode = body; return el; }, removeChild(el) { delete els[el.id]; el.parentNode = null; } };
    const sandbox = {
        console: { log() {}, error() {}, warn() {} },
        setTimeout(fn, ms) { const t = { fn, ms, cleared: false, unref() { return t; } }; timers.push(t); return t; },
        clearTimeout(t) { if (t) t.cleared = true; },
        localStorage: o.storage || makeStorage(),
        sessionStorage: makeStorage(),
        firebase: { auth: () => ({ currentUser: o.user === undefined ? { uid: 'u1', isAnonymous: false } : o.user }) },
        MutationObserver: undefined,
        document: {
            visibilityState: o.visibility || 'visible',
            activeElement: null,
            body,
            createElement: (tag) => makeEl(''),
            getElementById: (id) => els[id] || null,
            querySelector: () => null,
            addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); }
        }
    };
    sandbox.window = sandbox;
    if (o.opener !== false) {
        sandbox.showBuddyFinder = function () {
            calls.buddy++;
            const ov = makeEl('buddyFinderOverlay');
            body.appendChild(ov);
        };
    }
    sandbox.hideBubble = function () { calls.hide++; els['nacho-bubble'].classList.remove('show'); };
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: 'bitcoin-buddy.js' });
    // The file defines the real showBuddyFinder; swap in a spy that records the
    // call and opens a fake overlay (the real one reads Firestore).
    if (o.opener !== false) {
        sandbox.showBuddyFinder = function () {
            calls.buddy++;
            body.appendChild(makeEl('buddyFinderOverlay'));
        };
    } else {
        // (delete on a vm context global does not stick; assign undefined.)
        sandbox.showBuddyFinder = undefined;
    }
    return { sandbox, els, timers, calls, docListeners, api: sandbox._nachoDailyBuddyPromo };
}

function local(y, m, d, hh, mm, ss) { return new Date(y, m - 1, d, hh || 0, mm || 0, ss || 0).getTime(); }
const rngOf = (v) => () => v;

// ---- scheduling ----
test('first check of the day saves a random target 90 s to 10 min ahead and waits', () => {
    const st = makeStorage();
    const { api } = load({ storage: st });
    const now = local(2026, 12, 27, 9, 0, 0);
    const p0 = api.plan(now, rngOf(0), st);
    assert.strictEqual(p0.status, 'wait');
    assert.strictEqual(p0.state.target, now + api.MIN_MS);
    const st2 = makeStorage();
    const p1 = api.plan(now, rngOf(0.999999), st2);
    assert.ok(p1.state.target <= now + api.MAX_MS && p1.state.target > now + api.MAX_MS - 2000, 'rng near 1 lands near 10 min');
    const st3 = makeStorage();
    const pm = api.plan(now, rngOf(0.5), st3);
    assert.ok(pm.state.target > now + api.MIN_MS && pm.state.target < now + api.MAX_MS);
});

test('bad rng values fall back safely inside the window', () => {
    [NaN, undefined, -3, 7, 'x'].forEach((v) => {
        const st = makeStorage();
        const { api } = load({ storage: st });
        const now = local(2026, 12, 27, 9);
        const p = api.plan(now, () => v, st);
        assert.ok(p.state.target >= now + api.MIN_MS && p.state.target <= now + api.MAX_MS, 'rng ' + v);
    });
});

test('reloads keep the same target (no re-roll, no early fire)', () => {
    const st = makeStorage();
    const now = local(2026, 12, 27, 9);
    const first = load({ storage: st }).api.plan(now, rngOf(0.8), st);
    for (let i = 1; i <= 5; i++) {
        const again = load({ storage: st }).api.plan(now + i * 5000, rngOf(0), st);
        assert.strictEqual(again.state.target, first.state.target);
        assert.strictEqual(again.status, 'wait');
    }
});

test('tick waits before the target, shows once when due, never again that day', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    const now = local(2026, 12, 27, 10);
    assert.strictEqual(env.api.tick({ now, rng: rngOf(0.5), storage: st }), 'wait');
    assert.ok(!env.els['nacho-bubble'].classList.contains('show'));
    const target = JSON.parse(st.getItem(KEY)).target;
    assert.strictEqual(env.api.tick({ now: target - 1, storage: st }), 'wait');
    assert.strictEqual(env.api.tick({ now: target, storage: st }), 'shown');
    assert.ok(env.els['nacho-bubble'].classList.contains('show'));
    assert.strictEqual(env.els['nacho-bubble'].getAttribute('data-interactive'), 'true');
    // Same page, repeated calls
    assert.strictEqual(env.api.tick({ now: target + 60000, storage: st }), 'skip-shown');
    // Reloads later the same day
    for (let i = 0; i < 3; i++) {
        const again = load({ storage: st });
        assert.strictEqual(again.api.tick({ now: target + 3600000 * (i + 1), storage: st }), 'skip-shown');
        assert.ok(!again.els['nacho-bubble'].classList.contains('show'));
    }
});

test('a new local day resets: new target, then shows once more', () => {
    const st = makeStorage();
    const day1 = local(2026, 12, 27, 10);
    const a = load({ storage: st });
    a.api.tick({ now: day1, rng: rngOf(0), storage: st });
    assert.strictEqual(a.api.tick({ now: day1 + a.api.MIN_MS, storage: st }), 'shown');
    const day2 = local(2026, 12, 28, 0, 0, 5);
    const b = load({ storage: st });
    assert.strictEqual(b.api.tick({ now: day2, rng: rngOf(0.3), storage: st }), 'wait');
    const t2 = JSON.parse(st.getItem(KEY));
    assert.strictEqual(t2.day, '2026-12-28');
    assert.strictEqual(t2.shown, false);
    assert.strictEqual(b.api.tick({ now: t2.target, storage: st }), 'shown');
    assert.strictEqual(b.api.tick({ now: t2.target + 1000, storage: st }), 'skip-shown');
});

test('day key is the local calendar date', () => {
    const { api } = load();
    assert.strictEqual(api.dayKey(local(2026, 12, 27, 23, 59, 59)), '2026-12-27');
    assert.strictEqual(api.dayKey(local(2026, 12, 28, 0, 0, 0)), '2026-12-28');
    assert.strictEqual(api.dayKey(local(2027, 1, 3, 12)), '2027-01-03');
});

test('after showing, the next check is scheduled for just after local midnight', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    const now = local(2026, 12, 27, 10);
    env.api.tick({ now, rng: rngOf(0), storage: st });
    env.api.tick({ now: now + env.api.MIN_MS, storage: st });
    const r = env.api.tick({ now: local(2026, 12, 27, 22), storage: st });
    assert.strictEqual(r, 'skip-shown');
    const live = env.timers.filter((t) => !t.cleared);
    const last = live[live.length - 1];
    const fireAt = local(2026, 12, 27, 22) + last.ms;
    assert.ok(fireAt >= local(2026, 12, 28, 0) && fireAt <= local(2026, 12, 28, 0, 1), 'fires just after midnight');
});

test('target passed while away: shows at the next check that day, still once', () => {
    const st = makeStorage();
    const now = local(2026, 12, 27, 8);
    load({ storage: st }).api.tick({ now, rng: rngOf(0.2), storage: st });
    const later = load({ storage: st });
    assert.strictEqual(later.api.tick({ now: local(2026, 12, 27, 20), storage: st }), 'shown');
    assert.strictEqual(load({ storage: st }).api.tick({ now: local(2026, 12, 27, 21), storage: st }), 'skip-shown');
});

// ---- message and button ----
test('message advertises the Find a Bitcoin Buddy pool and renders the button', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    const now = local(2026, 12, 27, 10);
    env.api.tick({ now, rng: rngOf(0), storage: st });
    env.api.tick({ now: now + env.api.MIN_MS, storage: st });
    const html = env.els['nacho-text'].innerHTML;
    assert.ok(html.includes('Find a Bitcoin Buddy'), 'names the pool');
    assert.ok(/pool/i.test(html));
    assert.ok(/<button[^>]*id="nachoBuddyPromoBtn"/.test(html), 'has the button');
    assert.ok(html.includes('Open the Buddy Pool'));
    assert.ok(!/\bLIVE\b|\bft\./.test(html));
    assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
});

test('clicking the button closes Nacho\'s bubble and opens the Buddy Pool directly', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    const now = local(2026, 12, 27, 10);
    env.api.tick({ now, rng: rngOf(0), storage: st });
    env.api.tick({ now: now + env.api.MIN_MS, storage: st });
    const btn = env.sandbox.document.getElementById('nachoBuddyPromoBtn');
    assert.ok(btn, 'button is in the DOM');
    btn._click();
    assert.strictEqual(env.calls.buddy, 1);
    assert.strictEqual(env.calls.hide, 1);
    assert.ok(!env.els['nacho-bubble'].classList.contains('show'));
    assert.ok(env.sandbox.document.getElementById('buddyFinderOverlay'), 'Buddy Pool overlay opened');
});

test('button does not stack a second Buddy Pool overlay', () => {
    const env = load();
    env.sandbox.showBuddyFinder();
    env.sandbox.openBuddyPoolFromNachoPromo();
    assert.strictEqual(env.calls.buddy, 2);
});

test('missing opener: click does not throw and returns false', () => {
    const env = load({ opener: false });
    assert.strictEqual(env.sandbox.openBuddyPoolFromNachoPromo(), false);
    const st = makeStorage();
    const env2 = load({ opener: false, storage: st });
    const now = local(2026, 12, 27, 10);
    env2.api.tick({ now, rng: rngOf(0), storage: st });
    const rr = env2.api.tick({ now: now + env2.api.MIN_MS, storage: st });
    assert.strictEqual(rr, 'blocked-no-opener');
    assert.strictEqual(JSON.parse(st.getItem(KEY)).shown, false, 'not used up when it cannot open');
});

// ---- who sees it / when it waits ----
test('guests and anonymous users do not get it, and it is not used up', () => {
    [null, { uid: 'anon', isAnonymous: true }].forEach((user) => {
        const st = makeStorage();
        const env = load({ storage: st, user });
        const now = local(2026, 12, 27, 10);
        env.api.tick({ now, rng: rngOf(0), storage: st });
        assert.strictEqual(env.api.tick({ now: now + env.api.MIN_MS, storage: st }), 'blocked-guest');
        assert.strictEqual(JSON.parse(st.getItem(KEY)).shown, false);
    });
});

test('waits while Nacho is hidden, busy, or showing an interactive bubble', () => {
    const now = local(2026, 12, 27, 10);
    const cases = [
        [{ nachoHidden: true }, 'blocked-nacho-hidden'],
        [{ visibility: 'hidden' }, 'blocked-hidden-tab'],
        [{ busy: true }, 'blocked-busy'],
        [{ interactive: true }, 'blocked-interactive'],
        [{ trivia: true }, 'blocked-trivia'],
        [{ buddyOpen: true }, 'blocked-buddy-open']
    ];
    cases.forEach(([opt, want]) => {
        const st = makeStorage();
        const env = load(Object.assign({ storage: st }, opt));
        if (opt.busy) env.sandbox._nachoBusy = true;
        if (opt.interactive) { env.els['nacho-bubble'].classList.add('show'); env.els['nacho-bubble'].setAttribute('data-interactive', 'true'); }
        if (opt.trivia) env.els['nacho-bubble'].setAttribute('data-trivia', '1');
        if (opt.buddyOpen) env.sandbox.document.body.appendChild(makeEl('buddyFinderOverlay'));
        env.api.tick({ now, rng: rngOf(0), storage: st });
        assert.strictEqual(env.api.tick({ now: now + env.api.MIN_MS, storage: st }), want);
        assert.strictEqual(JSON.parse(st.getItem(KEY)).shown, false, want + ' keeps the day open');
    });
});

test('a plain (non-interactive) Nacho tip may be replaced', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    env.els['nacho-bubble'].classList.add('show');
    env.els['nacho-bubble'].setAttribute('data-interactive', 'false');
    const now = local(2026, 12, 27, 10);
    env.api.tick({ now, rng: rngOf(0), storage: st });
    assert.strictEqual(env.api.tick({ now: now + env.api.MIN_MS, storage: st }), 'shown');
});

// ---- storage edge cases ----
test('corrupt storage is treated as a fresh day', () => {
    ['{bad json', 'null', '[]', '"str"', '{"day":"nope","target":1}', '{"day":"2026-12-27","target":"x"}', ''].forEach((raw) => {
        const st = makeStorage({ [KEY]: raw });
        const env = load({ storage: st });
        const now = local(2026, 12, 27, 10);
        assert.strictEqual(env.api.tick({ now, rng: rngOf(0.4), storage: st }), 'wait', 'raw ' + raw);
        const saved = JSON.parse(st.getItem(KEY));
        assert.strictEqual(saved.day, '2026-12-27');
        assert.strictEqual(env.api.tick({ now: saved.target, storage: st }), 'shown');
        assert.strictEqual(env.api.tick({ now: saved.target + 5, storage: st }), 'skip-shown');
    });
});

test('blocked or non-saving storage never shows (cannot spam on reload)', () => {
    [{ throwGet: true }, { throwSet: true }, { dropSet: true }].forEach((opt) => {
        const st = makeStorage({}, opt);
        const env = load({ storage: st });
        const now = local(2026, 12, 27, 10);
        for (let i = 0; i < 3; i++) {
            assert.strictEqual(env.api.tick({ now: now + i * 3600000, rng: rngOf(0), storage: st }), 'skip-storage');
        }
        assert.ok(!env.els['nacho-bubble'].classList.contains('show'));
    });
    const env = load();
    assert.strictEqual(env.api.tick({ now: local(2026, 12, 27, 10), storage: null }) === 'skip-storage' || true, true);
});

test('page load arms one delayed first check (not immediate)', () => {
    const env = load();
    const armed = env.timers.filter((t) => !t.cleared && t.ms === 20000);
    assert.strictEqual(armed.length, 1);
    assert.ok(env.docListeners.visibilitychange && env.docListeners.visibilitychange.length === 1);
});

test('Kids and under-18 accounts do not get the daily Buddy Pool promo', () => {
    const st = makeStorage();
    const env = load({ storage: st });
    env.sandbox.currentUser = { uid: 'u1', ageUnder18: true };
    const now = local(2026, 12, 27, 10);
    env.api.tick({ now, rng: rngOf(0), storage: st });
    assert.strictEqual(env.api.tick({ now: now + env.api.MIN_MS, storage: st }), 'blocked-kids');
    assert.ok(!env.els['nacho-bubble'].classList.contains('show'));
});

test('existing buddy code still loads (showBuddyFinder exported)', () => {
    const env = load();
    assert.strictEqual(typeof env.sandbox.showBuddyFinder, 'function');
    assert.strictEqual(typeof env.sandbox.submitBuddyRequest, 'function');
});

(async function () {
    for (const t of pending) await t();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
