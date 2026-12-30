// CIPHER sound toggle scope (Dec 30, 2026): the sound button on the Ciphers & Keys
// tab (nookSoundToggle) and in the gift popup (giftSoundToggle) share one setting
// that mutes only the gift chime and unlock sound. They must not flip the app-wide
// btc_audio switch, which the Christmas music follows.
// Run: node tests/test-cipher-sound-toggle-1230.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const giftingSrc = fs.readFileSync(path.join(root, 'gifting.js'), 'utf8');
const seasonalSrc = fs.readFileSync(path.join(root, 'seasonal-themes.js'), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message ? e.message : e)); failed++; }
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
function MockOsc(ctx) { this.ctx = ctx; this.frequency = new MockParam(); this._bqStopped = false; }
MockOsc.prototype.connect = function () {};
MockOsc.prototype.start = function () { this.ctx.started++; };
MockOsc.prototype.stop = function () { this._bqStopped = true; };
MockOsc.prototype.disconnect = function () {};
function MockParam() { return { value: 0, setValueAtTime: function () {}, linearRampToValueAtTime: function () {}, exponentialRampToValueAtTime: function () {}, cancelScheduledValues: function () {} }; }
function MockSource() { this.buffer = null; }
MockSource.prototype.connect = function () {};
MockSource.prototype.start = function () {};
MockSource.prototype.stop = function () {};
function MockFilter() { this.type = ''; this.frequency = MockParam(); this.Q = MockParam(); }
MockFilter.prototype.connect = function () {};
function MockAC() { this.currentTime = 0; this.state = 'running'; this.destination = {}; this.sampleRate = 22050; this.started = 0; this.oscs = []; }
// The unlock sound and gift chime start with noise bursts (createBuffer), so the
// mock needs the buffer, source and filter nodes or the sound throws before any oscillator.
MockAC.prototype.createBuffer = function (channels, length) { return { getChannelData: function () { return new Float32Array(length); } }; };
MockAC.prototype.createBufferSource = function () { return new MockSource(); };
MockAC.prototype.createBiquadFilter = function () { return new MockFilter(); };
MockAC.prototype.createOscillator = function () { const o = new MockOsc(this); this.oscs.push(o); return o; };
MockAC.prototype.createGain = function () { return new MockGain(); };
MockAC.prototype.resume = function () { this.state = 'running'; };

function makeEnv(initial) {
    const store = Object.assign({}, initial || {});
    const els = {};
    const sandbox = {
        Math, isFinite, parseFloat, Date, setTimeout, clearTimeout, Promise,
        console: { log: function () {} },
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); },
            removeItem: function (k) { delete store[k]; }
        },
        document: {
            hidden: false,
            visibilityState: 'visible',
            readyState: 'complete',
            getElementById: function (id) { return els[id] || null; },
            querySelectorAll: function () { return []; },
            addEventListener: function () {},
            removeEventListener: function () {}
        },
        addEventListener: function () {},
        removeEventListener: function () {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    // App-wide toggle, same writes as toggleAudio() in app.js.
    sandbox.toggleCalls = 0;
    sandbox.toggleAudio = function () {
        sandbox.toggleCalls++;
        sandbox.audioEnabled = !(sandbox.audioEnabled !== false);
        store.btc_audio = String(sandbox.audioEnabled);
    };
    sandbox.audioEnabled = store.btc_audio !== 'false';
    sandbox.audioVolume = 0.5;

    const s = giftingSrc.indexOf('function _soundOn()');
    const e = giftingSrc.indexOf('// "Checking the key..." hash', s);
    assert.ok(s > 0 && e > s, 'gifting sound block not found');
    vm.runInContext(giftingSrc.slice(s, e) +
        '\nwindow._t = { unlock: _playUnlockSound, gift: _playGiftChime, toggle: _toggleAppSound, paint: _paintSoundBtn, button: _soundButton };', sandbox);

    // Load seasonal-themes.js inside this sandbox so the Christmas music reads
    // this env's localStorage and window.audioEnabled (Node has neither global).
    vm.runInContext(seasonalSrc, sandbox);
    return { store, els, sandbox, t: sandbox._t, seasonal: sandbox.BQSeasonalThemes };
}

function button(env, id) {
    const b = { id: id, textContent: '', attrs: {}, setAttribute: function (k, v) { this.attrs[k] = String(v); } };
    env.els[id] = b;
    env.t.paint(b);
    return b;
}

function unlockOscillators(env) {
    const ctx = new MockAC();
    env.sandbox._sharedAudioCtx = ctx;
    env.sandbox.getSharedAudioContext = function () { return ctx; };
    env.t.unlock();
    return ctx.oscs.length;
}
function giftOscillators(env) {
    const ctx = new MockAC();
    env.sandbox._sharedAudioCtx = ctx;
    env.sandbox.getSharedAudioContext = function () { return ctx; };
    env.t.gift();
    return ctx.oscs.length;
}

test('CIPHER toggle off does not write the app-wide sound setting', function () {
    const env = makeEnv();
    const nook = button(env, 'nookSoundToggle');
    assert.ok(/Sound on/.test(nook.textContent), 'starts on');
    env.t.toggle(nook);
    assert.ok(/Sound off/.test(nook.textContent), 'CIPHER button reads off after press');
    assert.strictEqual(env.store.btc_audio, undefined, 'btc_audio untouched');
    assert.strictEqual(env.sandbox.audioEnabled, true, 'window.audioEnabled untouched');
    assert.strictEqual(env.sandbox.toggleCalls, 0, 'toggleAudio not called');
    assert.strictEqual(env.seasonal.appAudioOff(), false, 'Christmas music does not see app sound off');
    assert.strictEqual(env.seasonal.melodyMuted(), false, 'Christmas music stays unmuted');
});

test('CIPHER toggle off mutes the shared gift and CIPHER sounds', function () {
    const env = makeEnv();
    const nook = button(env, 'nookSoundToggle');
    assert.ok(unlockOscillators(env) > 0, 'unlock sound plays before');
    env.t.toggle(nook);
    assert.strictEqual(unlockOscillators(env), 0, 'unlock sound muted after CIPHER toggle off');
    assert.strictEqual(giftOscillators(env), 0, 'gift chime muted by the shared setting');
    env.t.toggle(nook);
    assert.ok(/Sound on/.test(nook.textContent), 'CIPHER button reads on again');
    assert.ok(unlockOscillators(env) > 0, 'unlock sound plays again');
    assert.strictEqual(env.store.btc_audio, undefined, 'btc_audio still untouched');
});

test('CIPHER setting persists under its own key and survives a reload', function () {
    const env = makeEnv();
    env.t.toggle(button(env, 'nookSoundToggle'));
    assert.strictEqual(env.store.bq_cipher_sound, 'false');
    const again = makeEnv(env.store);
    assert.strictEqual(unlockOscillators(again), 0, 'still muted after reload');
    assert.ok(/Sound off/.test(button(again, 'nookSoundToggle').textContent));
});

test('saved app-wide off setting is kept: CIPHER sound stays off and a press does not turn app sound on', function () {
    const env = makeEnv({ btc_audio: 'false' });
    const nook = button(env, 'nookSoundToggle');
    assert.ok(/Sound off/.test(nook.textContent), 'reads off while app sound is off');
    assert.strictEqual(unlockOscillators(env), 0);
    env.t.toggle(nook);
    assert.strictEqual(env.store.btc_audio, 'false', 'app sound stays off');
    assert.strictEqual(env.sandbox.toggleCalls, 0);
    assert.strictEqual(env.seasonal.melodyMuted(), true, 'Christmas music still follows app sound off');
});

test('app-wide sound off still mutes CIPHER sounds (site-wide mute intact)', function () {
    const env = makeEnv();
    env.sandbox.toggleAudio();
    assert.strictEqual(env.store.btc_audio, 'false');
    assert.strictEqual(unlockOscillators(env), 0, 'unlock sound follows app-wide mute');
    assert.ok(/Sound off/.test(button(env, 'nookSoundToggle').textContent));
});

test('gift modal sound button mutes gift sounds without muting Christmas music', function () {
    const env = makeEnv({ btc_audio: 'true' });
    const gift = button(env, 'giftSoundToggle');
    const writes = [];
    const setItem = env.sandbox.localStorage.setItem;
    const removeItem = env.sandbox.localStorage.removeItem;
    env.sandbox.localStorage.setItem = function (k, v) { writes.push(k); return setItem(k, v); };
    env.sandbox.localStorage.removeItem = function (k) { writes.push(k); return removeItem(k); };
    assert.strictEqual(giftOscillators(env), 3, 'gift chime plays before');
    assert.strictEqual(unlockOscillators(env), 2, 'unlock sound plays before');

    env.t.toggle(gift);
    assert.deepStrictEqual(writes, ['bq_cipher_sound'], 'only the shared gift and CIPHER setting is written');
    assert.strictEqual(env.sandbox.toggleCalls, 0, 'toggleAudio not called');
    assert.strictEqual(env.store.btc_audio, 'true', 'btc_audio untouched');
    assert.strictEqual(env.sandbox.audioEnabled, true, 'window.audioEnabled untouched');
    assert.strictEqual(env.store.bq_cipher_sound, 'false');
    assert.strictEqual(env.seasonal.appAudioOff(), false);
    assert.strictEqual(env.seasonal.melodyMuted(), false, 'Christmas music stays unmuted');
    assert.strictEqual(giftOscillators(env), 0, 'gift chime muted');
    assert.strictEqual(unlockOscillators(env), 0, 'unlock sound muted');
    assert.ok(/Sound off/.test(gift.textContent));
    assert.strictEqual(gift.attrs['aria-pressed'], 'false');

    env.t.toggle(gift);
    assert.deepStrictEqual(writes, ['bq_cipher_sound', 'bq_cipher_sound']);
    assert.strictEqual(env.store.btc_audio, 'true');
    assert.strictEqual(env.sandbox.toggleCalls, 0);
    assert.strictEqual(env.seasonal.melodyMuted(), false);
    assert.strictEqual(giftOscillators(env), 3, 'gift chime plays again');
    assert.strictEqual(unlockOscillators(env), 2, 'unlock sound plays again');
    assert.ok(/Sound on/.test(gift.textContent));
    assert.strictEqual(gift.attrs['aria-pressed'], 'true');
});

test('gift and CIPHER buttons keep their displayed state in sync', function () {
    const env = makeEnv();
    const nook = button(env, 'nookSoundToggle');
    const gift = button(env, 'giftSoundToggle');
    function check(on) {
        assert.strictEqual(gift.textContent, nook.textContent);
        assert.strictEqual(gift.attrs['aria-pressed'], String(on));
        assert.strictEqual(nook.attrs['aria-pressed'], String(on));
        assert.ok((on ? /Sound on/ : /Sound off/).test(gift.textContent));
    }
    check(true);
    env.t.toggle(gift);
    check(false);
    env.t.toggle(nook);
    check(true);
    env.t.toggle(nook);
    check(false);
    assert.ok(/Sound off/.test(button(makeEnv(env.store), 'giftSoundToggle').textContent), 'persists after reload');
    env.t.toggle(gift);
    check(true);
    assert.strictEqual(env.store.btc_audio, undefined, 'default btc_audio stays unset');
});

test('app-wide sound off silences gift and CIPHER sounds in both directions', function () {
    const env = makeEnv({ btc_audio: 'false' });
    const gift = button(env, 'giftSoundToggle');
    const nook = button(env, 'nookSoundToggle');
    for (let i = 0; i < 3; i++) {
        assert.strictEqual(giftOscillators(env), 0);
        assert.strictEqual(unlockOscillators(env), 0);
        assert.ok(/Sound off/.test(gift.textContent));
        assert.strictEqual(gift.textContent, nook.textContent);
        env.t.toggle(gift);
        assert.strictEqual(env.store.btc_audio, 'false');
        assert.strictEqual(env.sandbox.audioEnabled, false);
        assert.strictEqual(env.sandbox.toggleCalls, 0);
        assert.strictEqual(env.seasonal.melodyMuted(), true);
    }
});

test('gift button never changes app-wide sound when its toggle function is unavailable', function () {
    const env = makeEnv();
    delete env.sandbox.toggleAudio;
    const gift = button(env, 'giftSoundToggle');
    env.t.toggle(gift);
    assert.strictEqual(env.store.btc_audio, undefined);
    assert.strictEqual(env.sandbox.audioEnabled, true);
    assert.strictEqual(env.seasonal.melodyMuted(), false);
    assert.strictEqual(giftOscillators(env), 0);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
