#!/usr/bin/env node
'use strict';
// Video ad gate (draft, RLDA-215): spots, eligibility, repeat rules,
// fail-open, and switches off meaning no behavior change.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name, fn }); }

function memStore() {
    const m = {};
    return {
        getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
        setItem: (k, v) => { m[k] = String(v); },
        removeItem: (k) => { delete m[k]; },
        _m: m
    };
}

// Minimal DOM good enough for the overlay.
function makeDocument() {
    const listeners = {};
    function el(tag) {
        const e = {
            tagName: String(tag).toUpperCase(), id: '', children: [], parentNode: null, attrs: {}, style: { cssText: '' },
            _listeners: {}, textContent: '', muted: false, duration: 15, currentTime: 0, paused: true,
            className: '', offsetHeight: 10, clientHeight: 10, offsetParent: {}, disabled: false,
            setAttribute(k, v) { this.attrs[k] = String(v); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
            removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; },
            remove() { if (this.parentNode) this.parentNode.removeChild(this); },
            addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
            dispatch(t, ev) { (this._listeners[t] || []).forEach((fn) => fn(ev || {})); },
            querySelectorAll(sel) {
                const out = [];
                const want = sel.split(',').map((s) => s.trim());
                (function walk(n) { n.children.forEach((c) => { if (want.includes(c.tagName.toLowerCase())) out.push(c); walk(c); }); })(this);
                return out;
            },
            querySelector(sel) {
                let found = null;
                (function walk(n) { n.children.forEach((c) => { if (!found && sel[0] === '#' && c.id === sel.slice(1)) found = c; walk(c); }); })(this);
                return found;
            },
            focus() { doc.activeElement = this; },
            pause() { this.paused = true; },
            play() { this.paused = false; const self = this; setTimeout(() => self.dispatch('playing'), 0); return Promise.resolve(); },
            click() { this.dispatch('click'); }
        };
        return e;
    }
    const doc = {
        readyState: 'complete',
        body: el('body'),
        activeElement: null,
        createElement: el,
        addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
        removeEventListener(t, fn) { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
        key(k) { (listeners.keydown || []).slice().forEach((f) => f({ key: k, preventDefault() {} })); },
        getElementById(id) { return doc.body.querySelector('#' + id); }
    };
    return doc;
}

function load(opts) {
    opts = opts || {};
    const adult = { uid: 'u1', over18: true };
    const sandbox = {
        console, Date, Math, JSON, Promise, Number, String, Boolean, Array, Object, setTimeout, clearTimeout, setInterval, clearInterval,
        module: { exports: {} }, exports: {},
        localStorage: memStore(), sessionStorage: memStore(),
        location: { hostname: opts.host || 'bitcoineducation.quest', pathname: opts.pathname || '/', search: opts.search || '', hash: opts.hash || '', href: 'http://localhost/' },
        firebase: { auth: () => ({ currentUser: { uid: 'u1' } }) },
        favorState: { currentCycleId: opts.cycle || 'cycle-A', favorActive: true },
        getDailyKey: () => opts.day || '2026-12-23',
        _isAdminClaim: opts.admin === true
    };
    if (opts.dom !== false) sandbox.document = makeDocument();
    sandbox.window = sandbox;
    sandbox.global = sandbox;
    // ads.js stand-in with the same public helpers the gate calls.
    if (opts.ads !== false) {
        const user = Object.prototype.hasOwnProperty.call(opts, 'user') ? opts.user : adult;
        sandbox.bqAds = {
            getFreshUserDoc: () => user,
            isUserUnknown: () => opts.userUnknown === true,
            isAdminAccount: () => opts.admin === true,
            isKidsAccount: (u) => !!(u && (u.kids === true || u.isMinor === true)),
            isClassroomAccount: (u) => !!(u && u.classroom === true),
            isPremiumAccount: (u) => !!(u && u.premium && u.premium.active === true),
            hasKnownAdultAge: (u) => !!(u && u.uid && !u.isAnonymous && u.over18 === true && u.ageUnder18 !== true && u.ageConfirmBlocked !== true && u.kids !== true),
            isPrivacyShareOptedOut: () => opts.optOut === true,
            inHoldout: () => opts.holdout === true,
            assignmentId: () => 'u1',
            holdoutPct: () => 20,
            ensureGeo: () => Promise.resolve(),
            readCountry: () => (opts.country === null ? { known: false, value: null } : { known: true, value: opts.country || 'US' })
        };
    }
    const calls = { minerDoHash: 0, floatHash: 0, spin: 0, tctv: 0, chat: [], overlay: 0, go: [] };
    const pops = [];
    sandbox.addEventListener = function (t, fn) { if (t === 'popstate') pops.push(fn); };
    sandbox.removeEventListener = function (t, fn) { const i = pops.indexOf(fn); if (i !== -1) pops.splice(i, 1); };
    sandbox.history = {
        pushed: 0, backs: 0,
        pushState() { this.pushed++; },
        back() { this.backs++; }
    };
    sandbox._pops = pops;
    if (opts.dom !== false) {
        sandbox.minerDoHash = function () { calls.minerDoHash++; return 'hashed'; };
        sandbox._sfFloatHash = function () { calls.floatHash++; };
        sandbox.showSpinWheel = function () { calls.spin++; };
        sandbox.renderTimechainTV = function () { calls.tctv++; };
        sandbox.currentPage = 'home';
        // Like app.js go(): marks the page, then renders TCTV (which creates the player).
        sandbox.go = function (id) {
            calls.go.push(id);
            if (id === 'timechain-tv' || id === 'tv') { sandbox.currentPage = 'timechain-tv'; sandbox.renderTimechainTV(); }
            else sandbox.currentPage = id;
        };
        sandbox.switchStation = function () { calls.station = (calls.station || 0) + 1; };
        sandbox.renderChatHub = function (tab) { calls.chat.push(tab || 'global'); };
        sandbox.toggleChatOverlay = function () { calls.overlay++; sandbox._chatOverlayOpen = !sandbox._chatOverlayOpen; };
        sandbox._tctvCurrentSource = opts.tctvSource || 'youtube';
    }
    if (opts.preConfig) sandbox.BQ_VIDEO_AD_GATE_CONFIG = opts.preConfig;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'video-ad-gate.js'), 'utf8'), sandbox, { filename: 'video-ad-gate.js' });
    return { sb: sandbox, gate: sandbox.module.exports, calls, doc: sandbox.document, pops };
}

const ALL_ON = { masterEnabled: true, provider: 'test', spots: { sfHash: { enabled: true }, dailySpin: { enabled: true }, tctv: { enabled: true }, chat: { enabled: true } } };
const tick = (ms) => new Promise((r) => setTimeout(r, ms == null ? 5 : ms));

function fakeProvider(behavior) {
    return {
        load: () => {
            if (behavior === 'reject') return Promise.reject(new Error('no fill'));
            if (behavior === 'never') return new Promise(() => {});
            if (behavior === 'nofill') return Promise.resolve(null);
            return Promise.resolve({
                kind: 'element',
                mount: (stage, hooks) => {
                    if (behavior === 'throw') throw new Error('mount failed');
                    if (behavior === 'hold') { setTimeout(() => hooks.ready(), 5); return; }
                    setTimeout(() => {
                        hooks.ready();
                        if (behavior === 'error') hooks.error('x');
                        else if (behavior === 'complete') hooks.complete();
                    }, 5);
                }
            });
        }
    };
}

// ---------- switches off ----------
test('defaults: master and every spot off, provider none', () => {
    const { gate } = load();
    const c = gate.getConfig();
    assert.strictEqual(c.masterEnabled, false);
    assert.strictEqual(c.provider, 'none');
    ['sfHash', 'dailySpin', 'tctv', 'chat'].forEach((s) => assert.strictEqual(c.spots[s].enabled, false, s));
});

test('starting repeat rules: hashing per Favor window, spin per day, TCTV and chat per session', () => {
    const c = load().gate.getConfig();
    assert.strictEqual(c.spots.sfHash.repeat, 'favor-window');
    assert.strictEqual(c.spots.dailySpin.repeat, 'day');
    assert.strictEqual(c.spots.tctv.repeat, 'session');
    assert.strictEqual(c.spots.chat.repeat, 'session');
    assert.strictEqual(c.spots.tctv.independent, true);
});

test('switches off: no feature function is wrapped (no behavior change)', () => {
    const { sb } = load();
    ['minerDoHash', '_sfFloatHash', 'showSpinWheel', 'renderTimechainTV', 'renderChatHub', 'toggleChatOverlay'].forEach((n) => {
        assert.ok(!sb[n]._bqVagWrapped, n + ' wrapped while off');
    });
});

test('switches off: calls go straight through, nothing stored, no overlay', async () => {
    const { sb, calls, doc } = load();
    sb.minerDoHash(1); sb.showSpinWheel(); sb.renderTimechainTV(); sb.renderChatHub('global');
    await tick();
    assert.strictEqual(calls.minerDoHash, 1);
    assert.strictEqual(calls.spin, 1);
    assert.strictEqual(calls.tctv, 1);
    assert.deepStrictEqual(calls.chat, ['global']);
    assert.strictEqual(doc.getElementById('bqVideoAdGate'), null);
    assert.strictEqual(Object.keys(sb.localStorage._m).length + Object.keys(sb.sessionStorage._m).length, 0);
});

test('master on but every spot off: still no wrapping', () => {
    const { sb } = load({ preConfig: { masterEnabled: true, provider: 'test' } });
    assert.ok(!sb.minerDoHash._bqVagWrapped);
});

test('spots on but master off: still no wrapping', () => {
    const { sb } = load({ preConfig: { spots: { sfHash: { enabled: true } }, provider: 'test' } });
    assert.ok(!sb.minerDoHash._bqVagWrapped);
});

test('truthy non-true values do not turn switches on', () => {
    const { sb, gate } = load({ preConfig: { masterEnabled: 1, provider: 'test', spots: { sfHash: { enabled: 'yes' } } } });
    assert.strictEqual(gate.getConfig().masterEnabled, false);
    assert.ok(!sb.minerDoHash._bqVagWrapped);
});

// ---------- decide: each spot ----------
function baseInput(spot, extra) {
    return Object.assign({
        spot,
        config: Object.assign(JSON.parse(JSON.stringify(load().gate.DEFAULTS)), JSON.parse(JSON.stringify(ALL_ON)), { spots: undefined }),
        user: { uid: 'u1', over18: true },
        countryKnown: true, country: 'US',
        tctvSource: 'stream'
    }, extra || {});
}
function cfgAllOn(gate) {
    const c = JSON.parse(JSON.stringify(gate.DEFAULTS));
    c.masterEnabled = true; c.provider = 'test';
    Object.keys(c.spots).forEach((k) => { c.spots[k].enabled = true; });
    return c;
}

['sfHash', 'dailySpin', 'tctv', 'chat'].forEach((spot) => {
    test('spot ' + spot + ': eligible adult sees the gate when switched on', () => {
        const { gate } = load({ ads: false });
        const input = baseInput(spot);
        input.config = cfgAllOn(gate);
        const d = gate.decide(input);
        assert.strictEqual(d.show, true, JSON.stringify(d));
    });
    test('spot ' + spot + ': off means no gate even with master on', () => {
        const { gate } = load({ ads: false });
        const input = baseInput(spot);
        input.config = cfgAllOn(gate);
        input.config.spots[spot].enabled = false;
        assert.strictEqual(gate.decide(input).reason, 'spot-off');
    });
});

test('spot list is configurable: a new spot can be added', () => {
    const { gate } = load({ ads: false });
    gate.configure({ masterEnabled: true, provider: 'test', spots: { leaderboard: { enabled: true, repeat: 'session' } } });
    const input = baseInput('leaderboard');
    input.config = gate.getConfig();
    assert.strictEqual(gate.decide(input).show, true);
});

// ---------- eligibility ----------
const ELIG = [
    ['Kids account', { user: { uid: 'u1', over18: true, kids: true } }, 'kids'],
    ['Classroom account', { user: { uid: 'u1', over18: true, classroom: true } }, 'classroom'],
    ['under-18 answer', { user: { uid: 'u1', over18: false, ageUnder18: true } }, 'no-adult-confirm'],
    ['no 18+ confirmation', { user: { uid: 'u1' } }, 'no-adult-confirm'],
    ['guest / anonymous', { user: { uid: 'g1', isAnonymous: true } }, 'guest'],
    ['signed out', { user: null }, 'guest'],
    ['paid Premium', { user: { uid: 'u1', over18: true, premium: { active: true } } }, 'premium'],
    ['Germany (EU)', { country: 'DE' }, 'geo'],
    ['United Kingdom', { country: 'GB' }, 'geo'],
    ['Switzerland', { country: 'CH' }, 'geo'],
    ['unknown country', { countryKnown: false, country: null }, 'country-unknown'],
    ['ad-free holdout group', { holdout: true }, 'holdout'],
    ['privacy opt-out', { privacyOptOut: true }, 'privacy-opt-out'],
    ['already watched this period', { alreadyWatched: true }, 'already-watched'],
    ['no provider configured', {}, 'no-provider']
];
ELIG.forEach(([name, extra, reason]) => {
    test('eligibility: ' + name + ' -> no ad (' + reason + ')', () => {
        const { gate } = load({ ads: false });
        const input = baseInput('dailySpin', extra);
        input.config = cfgAllOn(gate);
        if (reason === 'no-provider') input.config.provider = 'none';
        const d = gate.decide(input);
        assert.strictEqual(d.show, false, JSON.stringify(d));
        assert.strictEqual(d.reason, reason);
    });
});

test('eligibility: admin sees it even with Premium and in the holdout group', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('chat', { admin: true, holdout: true, user: { uid: 'a1', over18: true, premium: { active: true } } });
    input.config = cfgAllOn(gate);
    assert.strictEqual(gate.decide(input).show, true);
});

test('eligibility: admin without 18+ confirmation still gets no ad', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('chat', { admin: true, user: { uid: 'a1' } });
    input.config = cfgAllOn(gate);
    assert.strictEqual(gate.decide(input).show, false);
});

test('eligibility: US adult is allowed', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('sfHash');
    input.config = cfgAllOn(gate);
    assert.strictEqual(gate.decide(input).show, true);
});

// ---------- TCTV: between-screens ad before TCTV opens ----------
const TCTV_ONLY = { provider: 'test', spots: { tctv: { enabled: true } } };
async function tctvEnv(behavior, opts) {
    const o = Object.assign({ host: 'staging.example', preConfig: TCTV_ONLY }, opts || {});
    const env = load(o);
    env.gate.registerProvider('fake', fakeProvider(behavior));
    env.gate.configure({ provider: 'fake' });
    return env;
}

test('TCTV: off by default, with its own switch', () => {
    const { gate, sb } = load();
    assert.strictEqual(gate.getConfig().spots.tctv.enabled, false);
    assert.ok(!sb.go._bqVagWrapped);
});

test('TCTV: its switch works without the master switch', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('tctv');
    input.config = cfgAllOn(gate);
    input.config.masterEnabled = false;
    assert.strictEqual(gate.decide(input).show, true);
});

test('TCTV: master on does not turn TCTV on by itself', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('tctv');
    input.config = cfgAllOn(gate);
    input.config.spots.tctv.enabled = false;
    assert.strictEqual(gate.decide(input).reason, 'spot-off');
});

test('TCTV: turning TCTV on does not turn Favor, spin or chat on', () => {
    const { sb } = load({ preConfig: TCTV_ONLY });
    assert.ok(sb.go._bqVagWrapped);
    // Other hooks may be wrapped, but with their spots off they change nothing.
    assert.strictEqual(sb.bqVideoAdGate.getConfig().spots.sfHash.enabled, false);
    sb.minerDoHash(1); sb.showSpinWheel(); sb.renderChatHub('global');
});
test('TCTV on only: Favor, spin and chat calls go straight through', async () => {
    const env = await tctvEnv('hold');
    env.sb.minerDoHash(1); env.sb.showSpinWheel(); env.sb.renderChatHub('global');
    await tick(20);
    assert.strictEqual(env.calls.minerDoHash, 1);
    assert.strictEqual(env.calls.spin, 1);
    assert.deepStrictEqual(env.calls.chat, ['global']);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: YouTube channels are no longer excluded (between-screens ad, judgment call)', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('tctv', { tctvSource: 'youtube' });
    input.config = cfgAllOn(gate);
    assert.strictEqual(gate.decide(input).show, true);
});

test('TCTV: direct link to TCTV, a channel or a video skips the ad', () => {
    const { gate } = load({ ads: false });
    const input = baseInput('tctv', { directLink: true });
    input.config = cfgAllOn(gate);
    assert.strictEqual(gate.decide(input).reason, 'tctv-direct-link');
});

[['hash #timechain-tv', { hash: '#timechain-tv' }], ['hash #tv', { hash: '#tv' }], ['path /timechain-tv', { pathname: '/timechain-tv' }],
 ['share link ?ch=', { search: '?ref=abc&src=tctv-news&ch=news' }], ['share link src=tctv', { search: '?src=tctv' }]].forEach(([name, loc]) => {
    test('TCTV: opened from a direct link (' + name + ') shows no ad', async () => {
        const env = await tctvEnv('hold', loc);
        env.sb.go('timechain-tv');
        await tick(20);
        assert.strictEqual(env.calls.tctv, 1);
        assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
    });
});

test('TCTV: shows before go() runs, so the TCTV screen and player are not created yet', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    assert.ok(env.doc.getElementById('bqVideoAdGate'), 'ad shown');
    assert.strictEqual(env.calls.tctv, 0, 'renderTimechainTV not called yet');
    assert.deepStrictEqual(env.calls.go, []);
    env.doc.getElementById('bqVagLeave').click();
    await tick(20);
});

test('TCTV: visible Skip works right away and opens TCTV', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    const skip = env.doc.getElementById('bqVagLeave');
    assert.strictEqual(skip.textContent, 'Skip ad');
    skip.click();
    await tick(20);
    assert.strictEqual(env.calls.tctv, 1);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: Escape moves on and opens TCTV', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    env.doc.key('Escape');
    await tick(20);
    assert.strictEqual(env.calls.tctv, 1);
});

test('TCTV: phone Back moves on and opens TCTV', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    assert.strictEqual(env.sb.history.pushed, 1, 'history entry for Back');
    env.pops.slice().forEach((fn) => fn({}));
    await tick(20);
    assert.strictEqual(env.calls.tctv, 1);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: opens by itself when the ad ends', async () => {
    const env = await tctvEnv('complete');
    env.sb.go('timechain-tv');
    await tick(40);
    assert.strictEqual(env.calls.tctv, 1);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: opens by itself when the ad fails', async () => {
    const env = await tctvEnv('reject');
    env.sb.go('timechain-tv');
    await tick(30);
    assert.strictEqual(env.calls.tctv, 1);
});

test('TCTV: opens by itself when no ad loads within a few seconds', async () => {
    const env = await tctvEnv('never', { preConfig: Object.assign({}, TCTV_ONLY, { loadTimeoutMs: 30 }) });
    env.sb.go('timechain-tv');
    await tick(10);
    assert.strictEqual(env.calls.tctv, 0);
    await tick(60);
    assert.strictEqual(env.calls.tctv, 1);
});

test('TCTV: once per session', async () => {
    const env = await tctvEnv('complete');
    env.sb.go('timechain-tv');
    await tick(40);
    env.sb.go('home');
    env.sb.go('timechain-tv');
    await tick(30);
    assert.strictEqual(env.calls.tctv, 2);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: skipped ad also counts for once per session', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    env.doc.getElementById('bqVagLeave').click();
    await tick(20);
    env.sb.go('home');
    env.sb.go('timechain-tv');
    await tick(20);
    assert.strictEqual(env.calls.tctv, 2);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: no ad when already on TCTV (re-render)', async () => {
    const env = await tctvEnv('hold');
    env.sb.currentPage = 'timechain-tv';
    env.sb.go('timechain-tv');
    await tick(20);
    assert.strictEqual(env.calls.tctv, 1);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: no ad when changing channels or between videos', async () => {
    const env = await tctvEnv('hold');
    env.sb.currentPage = 'timechain-tv';
    env.sb.switchStation('news');
    env.sb.renderTimechainTV();
    await tick(20);
    assert.ok(!env.sb.renderTimechainTV._bqVagWrapped);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});

test('TCTV: going to other screens is never delayed', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('forum');
    assert.deepStrictEqual(env.calls.go, ['forum']);
});

test('TCTV: no reward and no text saying the ad unlocks TCTV or a video', async () => {
    const env = await tctvEnv('hold');
    env.sb.go('timechain-tv');
    await tick(20);
    const ov = env.doc.getElementById('bqVideoAdGate');
    const texts = [];
    (function walk(n) { if (n.textContent && !n.children.length) texts.push(n.textContent); n.children.forEach(walk); })(ov);
    const all = texts.join(' | ');
    assert.ok(!/unlock|reward|watch this ad to|to continue|earn/i.test(all), all);
    assert.ok(/Skip ad/.test(all));
    env.doc.getElementById('bqVagLeave').click();
    await tick(20);
});

[['Premium', { user: { uid: 'u1', over18: true, premium: { active: true } } }],
 ['Kids', { user: { uid: 'u1', over18: true, kids: true } }],
 ['Classroom', { user: { uid: 'u1', over18: true, classroom: true } }],
 ['under-18', { user: { uid: 'u1', ageUnder18: true } }],
 ['not confirmed 18+', { user: { uid: 'u1' } }],
 ['EU', { country: 'DE' }]].forEach(([name, o]) => {
    test('TCTV: ' + name + ' sees no ad', async () => {
        const env = await tctvEnv('hold', o);
        env.sb.go('timechain-tv');
        await tick(20);
        assert.strictEqual(env.calls.tctv, 1);
        assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
    });
});

// ---------- repeat rules ----------
test('repeat: hashing once per Favor window', () => {
    const { gate, sb } = load({ dom: false });
    assert.strictEqual(gate.alreadyWatched('sfHash', { favorWindowId: 'w1' }), false);
    gate.markWatched('sfHash', { favorWindowId: 'w1' });
    assert.strictEqual(gate.alreadyWatched('sfHash', { favorWindowId: 'w1' }), true);
    assert.strictEqual(gate.alreadyWatched('sfHash', { favorWindowId: 'w2' }), false);
    sb.favorState.currentCycleId = 'w1';
    assert.strictEqual(gate.alreadyWatched('sfHash'), true);
});
test('repeat: spin once per game day', () => {
    const { gate } = load({ dom: false, day: '2026-12-23' });
    gate.markWatched('dailySpin');
    assert.strictEqual(gate.alreadyWatched('dailySpin'), true);
    const next = load({ dom: false, day: '2026-12-24' });
    // separate sandbox storage, so check the key changes instead
    assert.notStrictEqual(gate.repeatKey('dailySpin'), next.gate.repeatKey('dailySpin'));
});
test('repeat: TCTV and chat once per session (sessionStorage)', () => {
    const { gate, sb } = load({ dom: false });
    gate.markWatched('tctv'); gate.markWatched('chat');
    assert.strictEqual(gate.alreadyWatched('tctv'), true);
    assert.strictEqual(gate.alreadyWatched('chat'), true);
    assert.strictEqual(Object.keys(sb.localStorage._m).length, 0);
    assert.strictEqual(Object.keys(sb.sessionStorage._m).length, 2);
});
test('repeat: keys are per account', () => {
    const { gate } = load({ dom: false });
    const k1 = gate.repeatKey('chat');
    assert.ok(k1.indexOf('u1') !== -1);
});

// ---------- run: fail open and completion ----------
async function runWith(behavior, opts) {
    const o = Object.assign({ host: 'staging.example', preConfig: ALL_ON }, opts || {});
    const env = load(o);
    env.gate.registerProvider('fake', fakeProvider(behavior));
    env.gate.configure({ provider: 'fake' });
    if (o.tctvSource) env.sb._tctvCurrentSource = o.tctvSource;
    return env;
}

test('run: completed ad lets the player through and records the watch', async () => {
    const env = await runWith('complete');
    const r = await env.gate.run('dailySpin');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'watched');
    assert.strictEqual(env.gate.alreadyWatched('dailySpin'), true);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});
test('run: second spin the same day is not gated again', async () => {
    const env = await runWith('complete');
    await env.gate.run('dailySpin');
    const r = await env.gate.run('dailySpin');
    assert.strictEqual(r.shown, false);
    assert.strictEqual(r.reason, 'already-watched');
});
test('run: provider error -> let through, not recorded', async () => {
    const env = await runWith('reject');
    const r = await env.gate.run('sfHash');
    assert.strictEqual(r.proceed, true);
    assert.ok(/^fail-open/.test(r.reason), r.reason);
    assert.strictEqual(env.gate.alreadyWatched('sfHash'), false);
});
test('run: no fill -> let through', async () => {
    const env = await runWith('nofill');
    const r = await env.gate.run('chat');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'fail-open:no-fill');
});
test('run: ad error while playing -> let through', async () => {
    const env = await runWith('error');
    const r = await env.gate.run('chat');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'fail-open:error');
});
test('run: mount throws -> let through', async () => {
    const env = await runWith('throw');
    const r = await env.gate.run('chat');
    assert.strictEqual(r.proceed, true);
    assert.ok(/^fail-open/.test(r.reason));
});
test('run: no ad ready within the load timeout -> let through', async () => {
    const env = await runWith('never', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 30 }) });
    const r = await env.gate.run('sfHash');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'fail-open:timeout');
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});
test('run: ad blocker suspected -> let through without showing', async () => {
    const env = await runWith('complete');
    env.sb._bqAdBlockDetected = true;
    const r = await env.gate.run('sfHash');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'adblock');
});
test('run: missing provider name -> let through', async () => {
    const env = load({ host: 'staging.example', preConfig: Object.assign({}, ALL_ON, { provider: 'not-registered' }) });
    const r = await env.gate.run('sfHash');
    assert.strictEqual(r.proceed, true);
    assert.strictEqual(r.reason, 'no-provider');
});
test('run: test provider refuses to run on the live host -> let through', async () => {
    const env = load({ host: 'bitcoineducation.quest', preConfig: ALL_ON });
    const r = await env.gate.run('sfHash');
    assert.strictEqual(r.proceed, true);
    assert.ok(/^fail-open|no-provider/.test(r.reason), r.reason);
});
test('run: "Not now" does not continue and does not record a watch', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    const p = env.gate.run('dailySpin');
    await tick(20);
    const leave = env.doc.getElementById('bqVagLeave');
    assert.ok(leave, 'overlay shown');
    leave.click();
    const r = await p;
    assert.strictEqual(r.proceed, false);
    assert.strictEqual(r.reason, 'left');
    assert.strictEqual(env.gate.alreadyWatched('dailySpin'), false);
});
test('run: Escape leaves without continuing', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    const p = env.gate.run('sfHash');
    await tick(20);
    env.doc.key('Escape');
    const r = await p;
    assert.strictEqual(r.proceed, false);
});
test('overlay: shows "Ad" label, countdown text, sound off by default, Not now button', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    const p = env.gate.run('sfHash');
    await tick(20);
    assert.strictEqual(env.doc.getElementById('bqVagAdLabel').textContent, 'Ad');
    assert.ok(env.doc.getElementById('bqVagCountdown'));
    assert.strictEqual(env.doc.getElementById('bqVagSound').textContent, 'Sound off');
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate').attrs['aria-modal'], 'true');
    env.doc.getElementById('bqVagLeave').click();
    await p;
});
test('overlay: chat gate offers Open DMs, which goes to DMs without an ad', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    env.gate.installHooks();
    env.sb.renderChatHub('global');
    await tick(20);
    const dm = env.doc.getElementById('bqVagDms');
    assert.ok(dm, 'Open DMs button');
    dm.click();
    await tick(20);
    assert.deepStrictEqual(env.calls.chat, ['dms']);
});

// ---------- hooks ----------
test('hooks: switched on, hashing waits for the ad, then runs once', async () => {
    const env = await runWith('complete');
    assert.ok(env.sb.minerDoHash._bqVagWrapped);
    env.sb.minerDoHash(1);
    assert.strictEqual(env.calls.minerDoHash, 0);
    await tick(40);
    assert.strictEqual(env.calls.minerDoHash, 1);
    env.sb.minerDoHash(1);
    await tick(10);
    assert.strictEqual(env.calls.minerDoHash, 2, 'second hash in same window not gated');
});
test('hooks: DMs tab of the chat hub is never gated', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    env.sb.renderChatHub('dms');
    await tick(10);
    assert.deepStrictEqual(env.calls.chat, ['dms']);
    assert.strictEqual(env.doc.getElementById('bqVideoAdGate'), null);
});
test('hooks: closing the chat overlay is never gated', async () => {
    const env = await runWith('hold', { preConfig: Object.assign({}, ALL_ON, { loadTimeoutMs: 5000 }) });
    env.sb._chatOverlayOpen = true;
    env.sb.toggleChatOverlay();
    await tick(10);
    assert.strictEqual(env.calls.overlay, 1);
});
test('hooks: ad failure still runs the feature', async () => {
    const env = await runWith('reject');
    env.sb.showSpinWheel();
    await tick(30);
    assert.strictEqual(env.calls.spin, 1);
});

// ---------- staging preview ----------
test('staging preview ?vagTest=1 turns it on only on staging hosts', () => {
    const st = load({ host: 'bitcoin-quest-staging.web.app', search: '?vagTest=1' });
    assert.strictEqual(st.gate.stagingPreviewRequested(), true);
    assert.ok(st.sb.minerDoHash._bqVagWrapped);
    const live = load({ host: 'bitcoineducation.quest', search: '?vagTest=1' });
    assert.strictEqual(live.gate.stagingPreviewRequested(), false);
    assert.ok(!live.sb.minerDoHash._bqVagWrapped);
});

// ---------- files ----------
test('index.html and 404.html load video-ad-gate.js after ads.js, deferred', () => {
    ['index.html', '404.html'].forEach((f) => {
        const h = fs.readFileSync(path.join(root, f), 'utf8');
        const a = h.indexOf('/ads.js?');
        const g = h.indexOf('<script src="/video-ad-gate.js?v=20261223_v2894" defer><\/script>');
        assert.ok(a !== -1 && g > a, f);
    });
});
test('staging test video and captions exist and are labeled', () => {
    ['test-ad-staging.webm', 'test-ad-staging.mp4', 'test-ad-staging.vtt'].forEach((f) => {
        assert.ok(fs.existsSync(path.join(root, 'assets/video-ad-gate', f)), f);
    });
    assert.ok(/Test ad for staging only/.test(fs.readFileSync(path.join(root, 'assets/video-ad-gate/test-ad-staging.vtt'), 'utf8')));
});
test('no invented ad unit ids and ads.js untouched by this file', () => {
    const s = fs.readFileSync(path.join(root, 'video-ad-gate.js'), 'utf8');
    assert.ok(!/ca-pub-\d{6,}/.test(s));
    assert.ok(!/\/\d{6,}\//.test(s));
});
test('gate does not touch payout, spin or hashing server code', () => {
    const s = fs.readFileSync(path.join(root, 'video-ad-gate.js'), 'utf8');
    assert.ok(!/httpsCallable/.test(s));
});

(async () => {
    for (const t of queue) {
        try { await t.fn(); passed++; console.log('PASS ' + t.name); }
        catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e)); }
    }
    console.log('\nvideo-ad-gate: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
