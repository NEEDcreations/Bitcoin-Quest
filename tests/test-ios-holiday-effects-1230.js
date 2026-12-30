#!/usr/bin/env node
// iPhone holiday effects (Dec 30, 2026): Phil reported the jingle bells and the
// snow missing on iPhone.
//  - Audio: the melody only listened for pointerdown/keydown. iOS Safari gives a
//    touch user activation only when the finger lifts (pointerup/touchend), so
//    resume() on pointerdown left the context suspended.
//  - Snow: snow was appended inside #home. On screens <= 900px, index.html sets
//    main { contain: content }, so the fixed snow scrolled away with <main>.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const themes = require(path.join(root, 'seasonal-themes.js'));
const DEC = new Date('2026-12-20T17:00:00Z');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e.message)); failed++; }
}

// ---------- fake DOM ----------
function walk(el, fn) {
    if (!el) return null;
    if (fn(el)) return el;
    const kids = el.children || [];
    for (let i = 0; i < kids.length; i++) { const hit = walk(kids[i], fn); if (hit) return hit; }
    return null;
}
function El(tag) {
    this.tagName = String(tag || '').toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this.id = '';
    this.hidden = false;
    this.parentNode = null;
    this.listeners = {};
    this.style = {};
    const self = this;
    let html = '';
    Object.defineProperty(this, 'innerHTML', {
        get: function () { return html; },
        set: function (v) {
            html = String(v);
            self.children = [];
            // Only the snow wrapper needs parsing: <div id="seasonalSnow">…</div>
            const m = html.match(/^<div id="([^"]+)"/);
            if (m) { const d = new El('div'); d.id = m[1]; self.appendChild(d); }
        }
    });
    this.classList = {
        contains: function (c) { return self.className.split(/\s+/).indexOf(c) >= 0; },
        add: function (c) { if (!this.contains(c)) self.className = (self.className + ' ' + c).trim(); },
        remove: function (c) { self.className = self.className.split(/\s+/).filter(function (x) { return x && x !== c; }).join(' '); }
    };
}
El.prototype.setAttribute = function (k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); };
El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
El.prototype.addEventListener = function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); };
El.prototype.removeEventListener = function (type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter(function (f) { return f !== fn; });
};
El.prototype.appendChild = function (c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    this.children.push(c); c.parentNode = this; return c;
};
El.prototype.insertBefore = function (c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.children.indexOf(ref) : 0;
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    c.parentNode = this;
    return c;
};
El.prototype.removeChild = function (c) {
    this.children = this.children.filter(function (x) { return x !== c; });
    c.parentNode = null;
    return c;
};
El.prototype.remove = function () { if (this.parentNode) this.parentNode.removeChild(this); };
El.prototype.querySelector = function (sel) {
    if (sel && sel[0] === '#') { const id = sel.slice(1); return walk(this, function (e) { return e !== this && e.id === id; }.bind(this)); }
    if (sel && sel[0] === '.') {
        const cls = sel.slice(1);
        return walk(this, function (e) { return String(e.className || '').split(/\s+/).indexOf(cls) >= 0; });
    }
    return null;
};
El.prototype.querySelectorAll = function () { return []; };
Object.defineProperty(El.prototype, 'firstChild', { get: function () { return this.children[0] || null; } });

function makeDoc() {
    const head = new El('head');
    const body = new El('body');
    const main = new El('main');
    const home = new El('div');
    home.id = 'home';
    home.className = 'home-page';
    const inner = new El('div');
    inner.className = 'home-inner';
    const today = new El('section');
    today.id = 'todayCard';
    inner.appendChild(today);
    home.appendChild(inner);
    main.appendChild(home);
    body.appendChild(main);
    const doc = {
        head: head, documentElement: head, body: body, hidden: false,
        listeners: {},
        getElementById: function (id) {
            return walk(head, function (c) { return c.id === id; }) || walk(body, function (c) { return c.id === id; });
        },
        createElement: function (tag) { return new El(tag); },
        querySelector: function (sel) { return body.querySelector(sel); },
        querySelectorAll: function () { return []; },
        addEventListener: function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
        removeEventListener: function (type, fn) {
            this.listeners[type] = (this.listeners[type] || []).filter(function (f) { return f !== fn; });
        }
    };
    doc.home = home;
    return doc;
}

// Dispatch with bubbling from target up to the document (stopPropagation honored).
function fire(doc, target, type) {
    let stopped = false;
    const ev = {
        type: type, target: target,
        preventDefault: function () {},
        stopPropagation: function () { stopped = true; }
    };
    ((target && target.listeners[type]) || []).slice().forEach(function (fn) { fn(ev); });
    if (stopped) return;
    let p = target && target.parentNode;
    while (p && !stopped) {
        ((p.listeners && p.listeners[type]) || []).slice().forEach(function (fn) { fn(ev); });
        p = p.parentNode;
    }
    if (stopped) return;
    (doc.listeners[type] || []).slice().forEach(function (fn) { fn(ev); });
}

// ---------- fake Web Audio with iOS-style gesture rules ----------
// mode 'ios': resume() only starts the context while a user activation is live
//   (set during pointerup/touchend/click/keydown, never pointerdown/touchstart).
//   Otherwise it stays suspended, like Safari holding the promise.
// mode 'ios-interrupted': same, but a blocked context reports 'interrupted'.
function makeAC(env) {
    function MockGain() {
        this.gain = {
            value: 0.0001,
            setValueAtTime: function (v) { this.value = v; },
            linearRampToValueAtTime: function () {},
            exponentialRampToValueAtTime: function () {},
            cancelScheduledValues: function () {}
        };
    }
    MockGain.prototype.connect = function () {};
    MockGain.prototype.disconnect = function () {};
    function MockOsc() { this.frequency = { value: 0 }; }
    MockOsc.prototype.connect = function () {};
    MockOsc.prototype.start = function () {};
    MockOsc.prototype.stop = function () {};
    MockOsc.prototype.disconnect = function () {};
    function AC() {
        this.currentTime = 0;
        this.state = env.blockedState;
        this.destination = {};
        this.resumeCalls = 0;
        env.contexts.push(this);
    }
    AC.prototype.createOscillator = function () { return new MockOsc(); };
    AC.prototype.createGain = function () { return new MockGain(); };
    AC.prototype.resume = function () {
        this.resumeCalls++;
        if (env.activation || env.mode === 'desktop') this.state = 'running';
        return Promise.resolve();
    };
    return AC;
}

const store = {};
global.localStorage = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); },
    removeItem: function (k) { delete store[k]; }
};

function setup(mode) {
    Object.keys(store).forEach(function (k) { delete store[k]; });
    const env = {
        mode: mode || 'ios',
        blockedState: mode === 'ios-interrupted' ? 'interrupted' : 'suspended',
        activation: false,
        contexts: []
    };
    const doc = makeDoc();
    global.document = doc;
    themes._testMelody.install({ AC: makeAC(env), doc: doc, unlocked: false });
    themes.boot(DEC, doc);
    env.doc = doc;
    env.ctx = function () { return env.contexts[env.contexts.length - 1]; };
    return env;
}

// One iPhone tap on an empty part of Home: pointerdown (no activation),
// pointerup + touchend (activation), no click on non-clickable content.
function iosTap(env, target) {
    const doc = env.doc;
    target = target || doc.home;
    env.activation = false;
    fire(doc, target, 'pointerdown');
    env.activation = true;
    fire(doc, target, 'pointerup');
    fire(doc, target, 'touchend');
    env.activation = false;
}
function desktopClick(env, target) {
    const doc = env.doc;
    target = target || doc.home;
    env.activation = true;
    fire(doc, target, 'pointerdown');
    fire(doc, target, 'pointerup');
    fire(doc, target, 'click');
    env.activation = false;
}
function bellTapIOS(env) {
    const doc = env.doc;
    const bell = doc.getElementById('seasonalMelodyToggle');
    env.activation = false;
    fire(doc, bell, 'pointerdown');
    env.activation = true;
    fire(doc, bell, 'pointerup');
    fire(doc, bell, 'touchend');
    fire(doc, bell, 'click');
    env.activation = false;
}
const melody = themes._testMelody;

// ---------- audio ----------
test('iPhone: melody does not start before any gesture', () => {
    const env = setup('ios');
    assert.strictEqual(env.contexts.length, 0, 'no AudioContext before a gesture');
    assert.strictEqual(melody.state().playing, false);
});

test('iPhone: one tap on Home starts the jingle when the finger lifts', () => {
    const env = setup('ios');
    iosTap(env);
    assert.ok(env.ctx(), 'AudioContext created on tap');
    assert.strictEqual(env.ctx().state, 'running', 'context running after the tap lifts');
    const s = melody.state();
    assert.ok(s.playing, 'melody playing');
    assert.strictEqual(s.schedulers, 1, 'exactly one loop');
});

test('iPhone (interrupted state): one tap starts the jingle', () => {
    const env = setup('ios-interrupted');
    iosTap(env);
    assert.strictEqual(env.ctx().state, 'running');
    assert.ok(melody.state().playing);
});

test('iPhone: pointerdown alone (finger still down, or a drag) does not unlock, later lift does', () => {
    const env = setup('ios');
    env.activation = false;
    fire(env.doc, env.doc.home, 'pointerdown');
    assert.notStrictEqual(env.ctx().state, 'running', 'no activation on pointerdown');
    env.activation = true;
    fire(env.doc, env.doc.home, 'pointerup');
    env.activation = false;
    assert.strictEqual(env.ctx().state, 'running', 'lift resumes the same context');
    assert.strictEqual(env.contexts.length, 1, 'still one context');
    assert.strictEqual(melody.state().schedulers, 1, 'still one loop');
});

test('iPhone: repeated taps keep a single loop', () => {
    const env = setup('ios');
    iosTap(env);
    iosTap(env);
    iosTap(env);
    assert.strictEqual(env.contexts.length, 1);
    assert.strictEqual(melody.state().schedulers, 1);
});

test('desktop: mouse press still starts the jingle', () => {
    const env = setup('desktop');
    desktopClick(env);
    assert.strictEqual(env.ctx().state, 'running');
    assert.ok(melody.state().playing);
    assert.strictEqual(melody.state().schedulers, 1);
});

test('iPhone: app sound off is respected on tap', () => {
    const env = setup('ios');
    store.btc_audio = 'false';
    iosTap(env);
    assert.strictEqual(melody.state().playing, false, 'no melody when app sound is off');
});

test('iPhone: bell muted earlier is respected on tap', () => {
    const env = setup('ios');
    store.bq_seasonal_melody_muted = '1';
    iosTap(env);
    assert.strictEqual(melody.state().playing, false, 'no melody when the bell is muted');
});

test('iPhone: tapping the bell starts the jingle once and does not mute it', () => {
    const env = setup('ios');
    bellTapIOS(env);
    assert.ok(env.ctx(), 'context created by bell click');
    assert.strictEqual(env.ctx().state, 'running');
    assert.ok(melody.state().playing, 'bell tap starts music');
    assert.strictEqual(themes.melodyMuted(), false, 'bell tap did not mute');
    assert.strictEqual(melody.state().schedulers, 1);
});

test('iPhone: tapping the bell after a Home tap mutes, next bell tap unmutes', () => {
    const env = setup('ios');
    iosTap(env);
    assert.ok(melody.state().playing);
    bellTapIOS(env);
    assert.strictEqual(melody.state().playing, false, 'bell mutes');
    bellTapIOS(env);
    assert.ok(melody.state().playing, 'bell unmutes');
    assert.strictEqual(env.ctx().state, 'running');
});

test('listeners are removed when the theme is cleared', () => {
    const env = setup('ios');
    themes.clearTheme(env.doc.home, env.doc);
    ['pointerdown', 'pointerup', 'touchend', 'keydown'].forEach(function (t) {
        assert.strictEqual((env.doc.listeners[t] || []).length, 0, t + ' listener removed');
    });
});

// ---------- snow ----------
test('snow is attached to <body>, outside <main> (mobile main has contain: content)', () => {
    const env = setup('ios');
    const snow = env.doc.getElementById('seasonalSnow');
    assert.ok(snow, 'snow exists in December');
    assert.strictEqual(snow.parentNode, env.doc.body, 'snow parent is body');
    assert.strictEqual(snow.hidden, false, 'snow visible on Home');
});

test('snow is hidden when Home is hidden, shown again when Home returns', () => {
    const env = setup('ios');
    const snow = env.doc.getElementById('seasonalSnow');
    env.doc.home.classList.add('hidden');
    themes.applyChristmasTree(env.doc.home, env.doc); // re-apply runs syncVisibility
    const snow2 = env.doc.getElementById('seasonalSnow');
    assert.strictEqual(snow2.hidden, true, 'snow hidden off Home');
    env.doc.home.classList.remove('hidden');
    themes.applyChristmasTree(env.doc.home, env.doc);
    assert.strictEqual(env.doc.getElementById('seasonalSnow').hidden, false);
    assert.ok(snow);
});

test('clearing the theme removes body-level snow', () => {
    const env = setup('ios');
    themes.clearTheme(env.doc.home, env.doc);
    assert.ok(!env.doc.getElementById('seasonalSnow'), 'snow removed');
});

test('re-applying the theme leaves exactly one snow layer', () => {
    const env = setup('ios');
    themes.applyChristmasTree(env.doc.home, env.doc);
    themes.boot(DEC, env.doc);
    const count = env.doc.body.children.filter(function (c) { return c.id === 'seasonalSnow'; }).length;
    assert.strictEqual(count, 1);
});

test('reduced-motion still hides snow; hidden attribute hides it off Home', () => {
    const src = fs.readFileSync(path.join(root, 'seasonal-themes.js'), 'utf8');
    assert.ok(src.includes("'@media (prefers-reduced-motion:reduce){',"), 'reduced motion rule kept');
    assert.ok(/SNOW_ID \+ '\{display:none!important;\}'/.test(src), 'reduced motion hides snow');
    assert.ok(src.includes("SNOW_ID + '[hidden]{display:none!important;}'"), 'hidden snow is not displayed');
});

test('index.html mobile rule that causes the snow bug is the contain on main', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.ok(/@media \(max-width: 900px\)/.test(html));
    assert.ok(/main \{[^}]*contain: content; \}/.test(html), 'mobile main containment present (documented cause)');
    assert.strictEqual(html, fs.readFileSync(path.join(root, '404.html'), 'utf8'), 'index.html and 404.html identical');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
