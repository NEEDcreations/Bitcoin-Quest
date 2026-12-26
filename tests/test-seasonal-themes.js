#!/usr/bin/env node
// Seasonal homepage themes: date-gated hook, Christmas tree only for now.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const themes = require(path.join(root, 'seasonal-themes.js'));

function read(name) {
    return fs.readFileSync(path.join(root, name), 'utf8');
}

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e.message)); failed++; }
}

function etDate(isoUtc) {
    return new Date(isoUtc);
}

test('exports a themes map and ET date helpers', () => {
    assert.strictEqual(themes.TZ, 'America/New_York');
    assert.ok(Array.isArray(themes.THEMES));
    assert.strictEqual(typeof themes.activeTheme, 'function');
    assert.strictEqual(typeof themes.boot, 'function');
    const ids = themes.THEMES.map((t) => t.id);
    assert.ok(ids.includes('bitcoin-christmas'));
    assert.ok(ids.includes('genesis-whitepaper'));
});

test('Christmas tree and Genesis Block Day whitepaper are both implemented', () => {
    const xmas = themes.THEMES.find((t) => t.id === 'bitcoin-christmas');
    const genesis = themes.THEMES.find((t) => t.id === 'genesis-whitepaper');
    assert.strictEqual(typeof xmas.apply, 'function');
    assert.strictEqual(xmas.start.month, 12);
    assert.strictEqual(xmas.start.day, 1);
    assert.strictEqual(xmas.end.month, 12);
    assert.strictEqual(xmas.end.day, 31);
    assert.strictEqual(xmas.timeZone, 'America/New_York');
    assert.strictEqual(typeof genesis.apply, 'function', 'Genesis whitepaper theme is implemented');
    assert.strictEqual(genesis.start.month, 1);
    assert.strictEqual(genesis.start.day, 3);
    assert.strictEqual(genesis.end.month, 1);
    assert.strictEqual(genesis.end.day, 3);
});

test('date gate is inclusive Dec 1 through Dec 31 in America/New_York', () => {
    // Dec 1 00:00 ET = Dec 1 05:00 UTC (EST, UTC-5)
    assert.strictEqual(themes.activeTheme(etDate('2026-12-01T05:00:00Z')).id, 'bitcoin-christmas');
    // Mid-December
    assert.strictEqual(themes.activeTheme(etDate('2026-12-06T20:00:00Z')).id, 'bitcoin-christmas');
    // Dec 31 23:59 ET = Jan 1 04:59 UTC
    assert.strictEqual(themes.activeTheme(etDate('2027-01-01T04:59:00Z')).id, 'bitcoin-christmas');
    // Nov 30 23:59 ET = Dec 1 04:59 UTC — still November in ET
    assert.strictEqual(themes.activeTheme(etDate('2026-12-01T04:59:00Z')), null);
    // Jan 1 00:01 ET = Jan 1 05:01 UTC
    assert.strictEqual(themes.activeTheme(etDate('2027-01-01T05:01:00Z')), null);
    // Jan 3 (Genesis Block Day) activates the whitepaper theme
    assert.strictEqual(themes.activeTheme(etDate('2027-01-03T17:00:00Z')).id, 'genesis-whitepaper');
});

test('dateParts reads month/day in ET, not UTC', () => {
    // Jan 1 04:00 UTC is still Dec 31 23:00 ET
    const parts = themes.dateParts(etDate('2027-01-01T04:00:00Z'), 'America/New_York');
    assert.strictEqual(parts.month, 12);
    assert.strictEqual(parts.day, 31);
    const jan = themes.dateParts(etDate('2027-01-01T05:30:00Z'), 'America/New_York');
    assert.strictEqual(jan.month, 1);
    assert.strictEqual(jan.day, 1);
});

test('tree markup is inline SVG with Bitcoin touches and no network URLs', () => {
    const src = read('seasonal-themes.js');
    assert.ok(src.includes('#F7931A') || src.includes('#f7931a'));
    assert.ok(src.includes('₿'));
    assert.ok(src.includes('pointer-events:none') || src.includes('pointer-events: none'));
    assert.ok(src.includes('prefers-reduced-motion'));
    assert.ok(src.includes('bq-st-twinkle'));
    assert.ok(src.includes('bq-st-snow') && src.includes('seasonalSnow'));
    assert.ok(src.includes("M3.5,-10 L-3,0.5") || src.includes('Lightning'), 'Lightning bolt ornaments');
    assert.ok(src.includes('Nacho') || src.includes('c48a4a'), 'tiny Nacho-style deer ornament');
    assert.ok(src.includes('Jingle') || src.includes('JINGLE_BELLS'));
    assert.ok(src.includes('AudioContext'));
    assert.ok(themes.FLAKE_COUNT <= 24);
    assert.ok(themes.MELODY_GAIN >= 0.03 && themes.MELODY_GAIN <= 0.05);
    assert.strictEqual(themes.MELODY_BPM, 110);
    assert.ok(Math.abs(themes.BEAT - (60 / 110)) < 1e-9);
    assert.ok(themes.BEAT > 0.54 && themes.BEAT < 0.55);
    assert.ok(Math.abs(themes.LOOP_GAP_SEC - 5 * (themes.BEAT / 0.28)) < 1e-9);
    const urls = src.match(/https?:\/\/[^'"\s]+/g) || [];
    assert.ok(urls.every(function (u) { return u === 'http://www.w3.org/2000/svg'; }),
        'theme file must not make network requests (SVG xmlns only): ' + urls);
    assert.ok(!/\bsrc=['"]/.test(src), 'no external images');
});

test('boot injects a compact in-flow tree above the Favor banner with countdown and mute', () => {
    const { JSDOM } = (function () {
        try { return require('jsdom'); }
        catch (e) { return {}; }
    })();

    function fakeDoc() {
        if (JSDOM) {
            return new JSDOM('<div id="home" class="home-page"><div class="home-inner"><h1 class="home-title">BITCOIN QUEST</h1><p class="bq-start-links">New here?</p><section id="todayCard"><div id="todayFavorStrip">Satoshi\'s Favor</div></section></div></div>').window.document;
        }
        // Minimal DOM stub when jsdom is not installed.
        const El = function (tag) {
            this.tagName = String(tag || '').toUpperCase();
            this.children = [];
            this.attrs = {};
            this.className = '';
            this.id = '';
            this.innerHTML = '';
            this.textContent = '';
            this.classList = {
                _el: this,
                add: function (c) {
                    var p = this._el.className.split(/\s+/).filter(Boolean);
                    if (p.indexOf(c) < 0) p.push(c);
                    this._el.className = p.join(' ');
                },
                remove: function (c) {
                    this._el.className = this._el.className.split(/\s+/).filter(function (x) { return x && x !== c; }).join(' ');
                }
            };
            this.setAttribute = function (k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); };
            this.getAttribute = function (k) { return this.attrs[k] || null; };
            this.appendChild = function (c) { this.children.push(c); c.parentNode = this; return c; };
            this.insertBefore = function (c, ref) {
                var i = ref ? this.children.indexOf(ref) : 0;
                if (i < 0) i = this.children.length;
                this.children.splice(i, 0, c);
                c.parentNode = this;
                return c;
            };
            this.removeChild = function (c) {
                this.children = this.children.filter(function (x) { return x !== c; });
                c.parentNode = null;
                return c;
            };
        };
        function walk(el, fn) {
            if (!el) return null;
            if (fn(el)) return el;
            var kids = el.children || [];
            for (var i = 0; i < kids.length; i++) {
                var hit = walk(kids[i], fn);
                if (hit) return hit;
            }
            return null;
        }
        El.prototype.querySelector = function (sel) {
            if (sel === '.home-inner') return walk(this, function (e) { return e.className === 'home-inner' || (e.className && e.className.indexOf('home-inner') >= 0); });
            if (sel === '.bq-start-links') return walk(this, function (e) { return e.className === 'bq-start-links' || (e.className && e.className.indexOf('bq-start-links') >= 0); });
            if (sel === '.home-title') return walk(this, function (e) { return e.className === 'home-title' || (e.className && e.className.indexOf('home-title') >= 0); });
            if (sel && sel[0] === '#') {
                var id = sel.slice(1);
                return walk(this, function (e) { return e.id === id; });
            }
            return null;
        };
        const home = new El('div');
        home.id = 'home';
        home.className = 'home-page';
        const inner = new El('div');
        inner.className = 'home-inner';
        home.appendChild(inner);
        const title = new El('h1');
        title.className = 'home-title';
        title.textContent = 'BITCOIN QUEST';
        inner.appendChild(title);
        const links = new El('p');
        links.className = 'bq-start-links';
        links.textContent = 'New here?';
        inner.appendChild(links);
        const today = new El('section');
        today.id = 'todayCard';
        const favor = new El('div');
        favor.id = 'todayFavorStrip';
        favor.textContent = "Satoshi's Favor";
        today.appendChild(favor);
        inner.appendChild(today);
        const head = new El('head');
        const doc = {
            head: head,
            documentElement: head,
            getElementById: function (id) {
                if (id === 'seasonalThemeStyles') return walk(head, function (c) { return c.id === id; });
                return walk(home, function (c) { return c.id === id; });
            },
            createElement: function (tag) { return new El(tag); },
            querySelector: function (sel) { return home.querySelector(sel); },
            _home: home
        };
        return doc;
    }

    const doc = fakeDoc();
    const home = doc.getElementById('home');
    const id = themes.boot(etDate('2026-12-06T20:00:00Z'), doc);
    assert.strictEqual(id, 'bitcoin-christmas');
    assert.ok(home.className.indexOf('has-seasonal-theme') >= 0);
    const layer = doc.getElementById('seasonalThemeRoot');
    assert.ok(layer, 'tree layer should be in the document');
    assert.strictEqual(layer.getAttribute('aria-hidden'), 'true');
    assert.strictEqual(layer.getAttribute('data-seasonal-theme'), 'bitcoin-christmas');
    const html = String(layer.innerHTML || '');
    if (html) {
        assert.ok(html.indexOf('<svg') >= 0);
        assert.ok(html.indexOf('₿') >= 0);
        assert.ok(html.indexOf('bq-st-spark') >= 0);
        const urls = html.match(/https?:\/\/[^'"\s>]+/g) || [];
        assert.ok(urls.every(function (u) { return u === 'http://www.w3.org/2000/svg'; }),
            'injected SVG must not load remote assets: ' + urls);
    }
    const slot = doc.getElementById('seasonalThemeSlot');
    assert.ok(slot, 'tree should live in an in-flow slot');
    const today = doc.getElementById('todayCard');
    if (today && today.parentNode && today.parentNode.children) {
        const kids = today.parentNode.children;
        assert.ok(kids.indexOf(slot) >= 0 && kids.indexOf(slot) < kids.indexOf(today),
            'slot should sit directly above the Satoshi\'s Favor / today card');
    }
    const count = doc.getElementById('seasonalCountdown');
    const mute = doc.getElementById('seasonalMelodyToggle');
    assert.ok(count, 'countdown should sit with the tree');
    assert.ok(mute, 'mute button should sit with the tree');
    if (count && count.parentNode) assert.strictEqual(count.parentNode.id, 'seasonalThemeControls');
    if (mute && mute.parentNode) assert.strictEqual(mute.parentNode.id, 'seasonalThemeControls');
    if (count && count.textContent) {
        assert.ok(/Christmas in \d+d/.test(count.textContent) || /Merry Christmas/.test(count.textContent));
        assert.ok(count.textContent.indexOf('🎄') >= 0 || /Merry Christmas/.test(count.textContent));
    }
    if (mute) {
        assert.ok(mute.getAttribute('aria-label') === 'Mute Christmas music' || mute.getAttribute('aria-label') === 'Unmute Christmas music');
    }
    const srcCss = read('seasonal-themes.js');
    assert.ok(srcCss.includes('clamp(140px,42vw,180px)'));
    assert.ok(!srcCss.includes('100dvh'));
    assert.ok(srcCss.includes('Mute Christmas music'));
    assert.ok(!/position:fixed;right:12px/.test(srcCss));

    // Off-season clears the layer, countdown, snow and stops timers
    const off = themes.boot(etDate('2026-07-04T16:00:00Z'), doc);
    assert.strictEqual(off, null);
    assert.ok(home.className.indexOf('has-seasonal-theme') < 0);
    assert.ok(!doc.getElementById('seasonalThemeRoot'));
    assert.ok(!doc.getElementById('seasonalCountdown'));
    assert.ok(!doc.getElementById('seasonalSnow'));
    assert.ok(!doc.getElementById('seasonalMelodyToggle'));
});

test('small 603BTC logo sits beside the tree on phones and stays when the tree is gone', () => {
    const src = read('seasonal-themes.js');
    assert.ok(src.includes('#bqPhoneLogo{display:none;}'));
    assert.ok(src.includes('@media (max-width:1279px)'));
    assert.ok(src.includes('@media (min-width:1280px)'));
    assert.ok(src.includes('#bqPhoneLogo{display:none !important;}'));
    assert.ok(src.includes("#bqPhoneLogo{flex:0 0 72px"));
    assert.ok(!/\bsrc=['"]/.test(src), 'the tree file still has no image src');
    const { JSDOM } = (function () { try { return require('jsdom'); } catch (e) { return {}; } })();
    if (!JSDOM) return;
    const doc = new JSDOM('<div id="home" class="home-page"><div class="home-inner"><section id="todayCard"></section></div></div>').window.document;
    const today = doc.getElementById('todayCard');
    const logo = doc.createElement('div');
    logo.id = 'bqPhoneLogo';
    today.parentNode.insertBefore(logo, today);
    const id = themes.boot(etDate('2026-12-10T17:00:00Z'), doc);
    assert.strictEqual(id, 'bitcoin-christmas');
    const slot = doc.getElementById('seasonalThemeSlot');
    const parked = doc.getElementById('bqPhoneLogo');
    assert.ok(slot && parked);
    assert.strictEqual(parked.parentNode, slot);
    assert.strictEqual(slot.firstChild, parked);
    const root = doc.getElementById('seasonalThemeRoot');
    assert.ok(root && root.innerHTML.indexOf('603btc-logo') < 0);
    const off = themes.boot(etDate('2026-07-04T16:00:00Z'), doc);
    assert.strictEqual(off, null);
    const kept = doc.getElementById('bqPhoneLogo');
    assert.ok(kept, 'phone logo stays after the tree is cleared');
    assert.ok(!doc.getElementById('seasonalThemeSlot'));
    assert.strictEqual(kept.parentNode, today.parentNode);
    assert.ok(today.parentNode.children ? true : kept.nextSibling === today || kept.nextElementSibling === today);
});

test('countdown is to Dec 25, 2026 00:00 ET, merry on the 25th, hidden Dec 26–31', () => {
    assert.strictEqual(themes.CHRISTMAS_AT, Date.parse('2026-12-25T00:00:00-05:00'));
    const eve = themes.countdownState(etDate('2026-12-24T00:00:00-05:00'));
    assert.strictEqual(eve.mode, 'countdown');
    assert.strictEqual(eve.days, 1);
    assert.strictEqual(eve.hours, 0);
    assert.strictEqual(eve.minutes, 0);
    assert.strictEqual(eve.seconds, 0);
    assert.strictEqual(themes.formatCountdown(eve), '🎄 Christmas in 1d 0h 00m 00s');
    const almost = themes.countdownState(etDate('2026-12-24T23:59:59-05:00'));
    assert.strictEqual(almost.mode, 'countdown');
    assert.strictEqual(almost.days, 0);
    assert.strictEqual(almost.hours, 0);
    assert.strictEqual(almost.minutes, 0);
    assert.strictEqual(almost.seconds, 1);
    const day = themes.countdownState(etDate('2026-12-25T00:00:00-05:00'));
    assert.strictEqual(day.mode, 'merry');
    assert.strictEqual(themes.formatCountdown(day), 'Merry Christmas 🎄₿');
    const late = themes.countdownState(etDate('2026-12-25T18:30:00-05:00'));
    assert.strictEqual(late.mode, 'merry');
    assert.strictEqual(themes.countdownState(etDate('2026-12-26T00:00:00-05:00')).mode, 'hidden');
    assert.strictEqual(themes.countdownState(etDate('2026-12-31T12:00:00-05:00')).mode, 'hidden');
    assert.strictEqual(themes.formatCountdown({ mode: 'hidden' }), '');
    const mid = themes.countdownState(etDate('2026-12-06T20:00:00-05:00'));
    assert.strictEqual(mid.mode, 'countdown');
    assert.strictEqual(mid.days, 18);
    assert.strictEqual(mid.hours, 4);
});

test('countdown chip uses high-contrast Bitcoin orange, and snow/melody stay non-blocking', () => {
    const src = read('seasonal-themes.js');
    assert.ok(src.includes('background:#F7931A') && src.includes('color:#3a1f00'));
    assert.ok(src.includes('is-paused'));
    assert.ok(src.includes('document.hidden'));
    assert.ok(src.includes("SNOW_ID + '{display:none!important;}'") || src.includes('seasonalSnow{display:none'));
    assert.ok(src.includes('btc_audio'));
    assert.ok(src.includes('bq_seasonal_melody_muted'));
    assert.strictEqual(themes.MUTE_KEY, 'bq_seasonal_melody_muted');
    assert.ok(src.includes('Mute Christmas music') && src.includes('Unmute Christmas music'));
    assert.ok(src.includes('todayCard') && src.includes('bq-start-links'));
    assert.ok(src.includes('clamp(140px,42vw,180px)'));
    assert.ok(src.includes('min-width:32px') && src.includes('min-height:32px'));
    assert.ok(!src.includes('100dvh'));
    const urls = src.match(/https?:\/\/[^'"\s]+/g) || [];
    assert.ok(urls.every(function (u) { return u === 'http://www.w3.org/2000/svg'; }));
    assert.ok(!/audio\/|\.mp3|\.ogg|\.wav/.test(src));
});

test('countdown label says Christmas in, stays compact, and keeps merry/hidden states', () => {
    const src = read('seasonal-themes.js');
    assert.ok(src.includes('Christmas in'));
    assert.ok(src.includes('max-width:360px') && src.includes('0.66rem'));
    assert.strictEqual(themes.formatCountdown(themes.countdownState(etDate('2026-12-06T20:00:00-05:00'))), '🎄 Christmas in 18d 4h 00m 00s');
    assert.strictEqual(themes.formatCountdown({ mode: 'merry' }), 'Merry Christmas 🎄₿');
    assert.strictEqual(themes.formatCountdown({ mode: 'hidden' }), '');
});

test('mute then unmute never layers a second melody loop', () => {
    function MockGain() {
        this.gain = {
            value: 0.0001,
            setValueAtTime: function (v) { this.value = v; },
            linearRampToValueAtTime: function () {},
            exponentialRampToValueAtTime: function () {},
            cancelScheduledValues: function () {}
        };
        this.disconnected = false;
    }
    MockGain.prototype.connect = function () {};
    MockGain.prototype.disconnect = function () { this.disconnected = true; };

    function MockOsc() {
        this.started = false;
        this.stopCalls = 0;
        this.disconnected = false;
        this._bqStopped = false;
        this.type = 'sine';
        this.frequency = { value: 0 };
    }
    MockOsc.prototype.connect = function () {};
    MockOsc.prototype.start = function () { this.started = true; };
    MockOsc.prototype.stop = function () { this.stopCalls += 1; };
    MockOsc.prototype.disconnect = function () { this.disconnected = true; };

    function MockAC() {
        this.currentTime = 0;
        this.state = 'running';
        this.destination = {};
    }
    MockAC.prototype.createOscillator = function () { return new MockOsc(); };
    MockAC.prototype.createGain = function () { return new MockGain(); };
    MockAC.prototype.resume = function () { this.state = 'running'; };

    const home = { id: 'home', classList: { contains: function () { return false; } } };
    const doc = {
        getElementById: function (id) { return id === 'home' ? home : null; },
        querySelectorAll: function () { return []; }
    };

    const melody = themes._testMelody;
    melody.install({ AC: MockAC, doc: doc, unlocked: true });
    melody.start();
    const first = melody.state();
    assert.ok(first.playing, 'melody should start');
    assert.strictEqual(first.schedulers, 1, 'exactly one scheduler after start');
    assert.ok(first.liveNodes > 0, 'notes should be scheduled');
    const firstLive = first.liveNodes;

    for (let i = 0; i < 5; i++) {
        melody.setMuted(true);
        const off = melody.state();
        assert.strictEqual(off.playing, false, 'muted pass ' + i);
        assert.strictEqual(off.schedulers, 0, 'no scheduler while muted, pass ' + i);
        assert.strictEqual(off.liveNodes, 0, 'all live nodes stopped, pass ' + i);
        assert.ok(off.stoppedNodes >= firstLive, 'old nodes marked stopped, pass ' + i);
        melody.setMuted(false);
        const on = melody.state();
        assert.ok(on.playing, 'unmuted pass ' + i);
        assert.strictEqual(on.schedulers, 1, 'exactly one scheduler after unmute, pass ' + i);
        assert.ok(on.liveNodes > 0, 'a fresh loop scheduled, pass ' + i);
    }

    const after = melody.state();
    assert.strictEqual(after.schedulers, 1);
    assert.ok(after.stoppedNodes >= firstLive * 5, 'each mute stops the previous loop');
    // Leave/return and hide/show go through stopMelody + startMelody; same singleton.
    melody.stop();
    assert.strictEqual(melody.state().schedulers, 0);
    assert.strictEqual(melody.state().liveNodes, 0);
    melody.setUnlocked(true);
    melody.start();
    assert.strictEqual(melody.state().schedulers, 1);
    melody.start();
    melody.start();
    assert.strictEqual(melody.state().schedulers, 1, 'calling start three times still leaves one scheduler');
    melody.reset();
});

test('index.html and 404.html load the hook with the current buster and stay in sync', () => {
    const html = read('index.html');
    const html404 = read('404.html');
    assert.ok(html.includes('seasonal-themes.js?v=20261220_v2878'));
    assert.ok(html404.includes('seasonal-themes.js?v=20261220_v2878'));
    assert.ok(html.includes('class="home-page"') && html.includes('class="home-inner"'));
    assert.strictEqual(
        html.includes('seasonal-themes.js?v=20261220_v2878'),
        html404.includes('seasonal-themes.js?v=20261220_v2878')
    );
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
