#!/usr/bin/env node
// Christmas music (Dec 17, 2026): when the app-wide sound is off (btc_audio
// 'false'), the Christmas bell shows as muted, but pressing it did nothing:
// melodyMuted() stayed true because of the app setting, so the melody never
// started. Pressing the muted bell must now start the music for this visit,
// without changing the app sound setting, and the bell must still mute/unmute.
const assert = require('assert');
const path = require('path');

const themes = require(path.join(__dirname, '..', 'seasonal-themes.js'));

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e.message)); failed++; }
}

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
function MockOsc() { this.frequency = { value: 0 }; this._bqStopped = false; }
MockOsc.prototype.connect = function () {};
MockOsc.prototype.start = function () {};
MockOsc.prototype.stop = function () {};
MockOsc.prototype.disconnect = function () {};
function MockAC() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
MockAC.prototype.createOscillator = function () { return new MockOsc(); };
MockAC.prototype.createGain = function () { return new MockGain(); };
MockAC.prototype.resume = function () { this.state = 'running'; };

let toggleBtn = null;
const El = function (tag) {
    this.tagName = String(tag || '').toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this.id = '';
    this.innerHTML = '';
    this.textContent = '';
    this.parentNode = null;
    this.listeners = {};
    const self = this;
    this.classList = {
        contains: function (c) { return self.className.split(/\s+/).indexOf(c) >= 0; },
        add: function (c) { if (!this.contains(c)) self.className = (self.className + ' ' + c).trim(); },
        remove: function (c) { self.className = self.className.split(/\s+/).filter(function (x) { return x && x !== c; }).join(' '); }
    };
};
El.prototype.setAttribute = function (k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); };
El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
El.prototype.addEventListener = function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); };
El.prototype.removeEventListener = function (type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter(function (f) { return f !== fn; });
};
El.prototype.dispatch = function (type) {
    (this.listeners[type] || []).slice().forEach(function (fn) {
        fn({ type: type, preventDefault: function () {}, stopPropagation: function () {} });
    });
};
El.prototype.appendChild = function (c) { this.children.push(c); c.parentNode = this; return c; };
El.prototype.insertBefore = function (c, ref) {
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
function walk(el, fn) {
    if (!el) return null;
    if (fn(el)) return el;
    const kids = el.children || [];
    for (let i = 0; i < kids.length; i++) { const hit = walk(kids[i], fn); if (hit) return hit; }
    return null;
}
El.prototype.querySelector = function (sel) {
    if (sel && sel[0] === '#') { const id = sel.slice(1); return walk(this, function (e) { return e.id === id; }); }
    if (sel && sel[0] === '.') {
        const cls = sel.slice(1);
        return walk(this, function (e) { return String(e.className || '').split(/\s+/).indexOf(cls) >= 0; });
    }
    return null;
};
El.prototype.querySelectorAll = function () { return []; };
const home = new El('div');
home.id = 'home';
home.className = 'home-page';
const inner = new El('div');
inner.className = 'home-inner';
home.appendChild(inner);
const today = new El('section');
today.id = 'todayCard';
inner.appendChild(today);
const head = new El('head');
const doc = {
    head: head,
    documentElement: head,
    body: new El('body'),
    hidden: false,
    getElementById: function (id) {
        return walk(head, function (c) { return c.id === id; }) || walk(home, function (c) { return c.id === id; });
    },
    createElement: function (tag) { return new El(tag); },
    querySelector: function (sel) { return home.querySelector(sel); },
    querySelectorAll: function () { return []; },
    addEventListener: function () {},
    removeEventListener: function () {}
};
// paintToggle() paints through the global document.
global.document = doc;

function bootBell() {
    themes.boot(new Date('2026-12-17T17:00:00Z'), doc);
    toggleBtn = doc.getElementById('seasonalMelodyToggle');
    assert.ok(toggleBtn, 'Christmas bell button is on the page');
}
function pressBell() {
    if (!toggleBtn) bootBell();
    toggleBtn.dispatch('click');
}
function bellShowsMuted() {
    if (!toggleBtn) bootBell();
    return toggleBtn.textContent === '\u{1F515}';
}

// Minimal localStorage shared by seasonal-themes.js (reads the global).
const store = {};
global.localStorage = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); },
    removeItem: function (k) { delete store[k]; }
};
function setAppSound(on) {
    if (on) { delete store.btc_audio; if (global.window) delete global.window.audioEnabled; }
    else { store.btc_audio = 'false'; }
}
function fresh(unlocked) {
    Object.keys(store).forEach(function (k) { delete store[k]; });
    toggleBtn = null;
    themes._testMelody.install({ AC: MockAC, doc: doc, unlocked: unlocked !== false });
}
const melody = themes._testMelody;

test('app sound off: bell reads muted, and a plain start (first tap) stays silent', () => {
    fresh(true);
    setAppSound(false);
    assert.strictEqual(themes.melodyMuted(), true);
    melody.start();
    assert.strictEqual(melody.state().playing, false, 'auto start must still respect app sound off');
});

test('app sound off: pressing the muted bell starts the Christmas music', () => {
    fresh(false);
    setAppSound(false);
    assert.strictEqual(themes.melodyMuted(), true, 'bell shows muted before the press');
    bootBell();
    assert.ok(bellShowsMuted(), 'bell icon is the muted bell before the press');
    pressBell();
    const s = melody.state();
    assert.ok(s.playing, 'melody should play after pressing the muted bell');
    assert.strictEqual(s.schedulers, 1, 'exactly one loop');
    assert.ok(s.liveNodes > 0, 'notes scheduled');
    assert.strictEqual(themes.melodyMuted(), false, 'bell shows unmuted');
    assert.ok(!bellShowsMuted(), 'bell icon switches to the ringing bell');
    assert.strictEqual(store.btc_audio, 'false', 'app sound setting is left alone');
    assert.strictEqual(store.bq_seasonal_melody_muted, '0');
});

test('app sound off: after unmuting, the bell still mutes and unmutes', () => {
    fresh(false);
    setAppSound(false);
    pressBell();
    assert.ok(melody.state().playing);
    pressBell();
    assert.strictEqual(melody.state().playing, false, 'second press mutes');
    assert.strictEqual(melody.state().schedulers, 0);
    assert.strictEqual(themes.melodyMuted(), true);
    pressBell();
    assert.ok(melody.state().playing, 'third press unmutes again');
    assert.strictEqual(melody.state().schedulers, 1);
});

test('app sound off: bell muted by the player earlier still unmutes on press', () => {
    fresh(false);
    store.bq_seasonal_melody_muted = '1';
    setAppSound(false);
    pressBell();
    assert.ok(melody.state().playing);
    assert.strictEqual(store.bq_seasonal_melody_muted, '0');
});

test('app sound on: bell behaviour is unchanged (start, mute, unmute)', () => {
    fresh(false);
    setAppSound(true);
    pressBell();
    assert.ok(melody.state().playing, 'first press starts');
    pressBell();
    assert.strictEqual(melody.state().playing, false, 'second press mutes');
    pressBell();
    assert.ok(melody.state().playing, 'third press unmutes');
    assert.strictEqual(melody.state().schedulers, 1);
});

test('a new page visit follows the app sound setting again (override is not saved)', () => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'seasonal-themes.js'), 'utf8');
    assert.ok(!/setItem\([^)]*bellOverride/.test(src), 'override must not be persisted');
    fresh(true);
    setAppSound(false);
    assert.strictEqual(themes.melodyMuted(), true, 'install resets the override like a reload');
});

melody.reset();
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
