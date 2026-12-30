// Regression test for Bitcoin Quest app audio (Dec 26, 2026)
// Covers: shared AudioContext (no unclosed context leaks), async ctx.resume(),
// closed & iOS 'interrupted' state recovery, toggleAudio/setVolume(0)/NaN recovery,
// and spin + gift + cipher + other SFX playback.
// Run: node tests/test-app-audio-1226.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
    queue.push(function() {
        return Promise.resolve().then(fn).then(function() {
            console.log('✅ ' + name);
            passed++;
        }, function(e) {
            console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e));
            failed++;
        });
    });
}
function wait(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

const appSrc = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const giftingSrc = fs.readFileSync(path.join(root, 'gifting.js'), 'utf8');

function makeAsyncAudioCtxClass(opts) {
    opts = opts || {};
    const made = [];
    function Ctx() {
        const ctx = this;
        ctx.state = opts.startState || 'suspended';
        ctx.currentTime = opts.startTime != null ? opts.startTime : 10;
        ctx.sampleRate = 44100;
        ctx.resumes = 0;
        ctx.oscs = [];
        ctx.bufs = [];
        ctx.gains = [];
        ctx.destination = {};
        ctx.resume = function() {
            ctx.resumes++;
            if (opts.asyncResumeMs) {
                return new Promise(function(resolve) {
                    setTimeout(function() {
                        if (ctx.state !== 'closed') {
                            ctx.state = 'running';
                            ctx.currentTime += 0.05;
                        }
                        resolve();
                    }, opts.asyncResumeMs);
                });
            }
            if (ctx.state !== 'closed') ctx.state = 'running';
            return Promise.resolve();
        };
        ctx.createOscillator = function() {
            const o = {
                frequency: { value: 0, setValueAtTime: function() {}, linearRampToValueAtTime: function() {}, exponentialRampToValueAtTime: function() {} },
                type: 'sine',
                connect: function() {},
                start: function(t) { o.startAt = t; o.stateAtStart = ctx.state; },
                stop: function(t) { o.stopAt = t; },
            };
            ctx.oscs.push(o);
            return o;
        };
        ctx.createGain = function() {
            const g = {
                events: [],
                connect: function() {},
                gain: {
                    value: 1,
                    setValueAtTime: function(v, t) { g.events.push(['set', v, t]); },
                    linearRampToValueAtTime: function(v, t) { g.events.push(['lin', v, t]); },
                    exponentialRampToValueAtTime: function(v, t) { g.events.push(['exp', v, t]); },
                },
            };
            ctx.gains.push(g);
            return g;
        };
        ctx.createBiquadFilter = function() {
            return { type: '', frequency: { value: 0 }, Q: { value: 0 }, connect: function() {} };
        };
        ctx.createBuffer = function(ch, len) {
            return { getChannelData: function() { return new Float32Array(Math.max(1, len || 1)); } };
        };
        ctx.createBufferSource = function() {
            const b = { buffer: null, connect: function() {}, start: function(t) { b.startAt = t; b.stateAtStart = ctx.state; }, stop: function() {} };
            ctx.bufs.push(b);
            return b;
        };
        made.push(ctx);
    }
    return { Ctx, made };
}

function bootAppAudio(opts) {
    opts = opts || {};
    const { Ctx, made } = makeAsyncAudioCtxClass(opts);
    const store = Object.assign({}, opts.store || {});
    const listeners = {};
    const sandbox = {
        Math, isFinite, Date, setTimeout, clearTimeout, Promise, Float32Array,
        AudioContext: Ctx,
        localStorage: {
            getItem: function(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function(k, v) { store[k] = String(v); },
        },
        document: {
            visibilityState: 'visible',
            hidden: false,
            getElementById: function() { return null; },
            querySelectorAll: function() { return []; },
            addEventListener: function(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        },
        showToast: function() {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    const s1 = appSrc.indexOf('    // Audio system — single shared AudioContext');
    const e1 = appSrc.indexOf('    window.goNext = function()', s1);
    assert.ok(s1 > 0 && e1 > s1, 'app.js audio block not found');
    const s2 = appSrc.indexOf('// ---- Spin Wheel Sound');
    const e2 = appSrc.indexOf('// Timechain TV Watch Time Tracker', s2);
    const s3 = appSrc.indexOf('window.playSpinWin = function()');
    const e3 = appSrc.indexOf('// 🤖 AI Tools Panel', s3);
    assert.ok(s2 > 0 && e2 > s2 && s3 > 0 && e3 > s3, 'app.js spin sound blocks not found');

    vm.runInContext(
        '(function(){\n' + appSrc.slice(s1, e1) +
        '\nwindow.toggleAudio = toggleAudio; window.setVolume = setVolume;\n})();\n' +
        appSrc.slice(s2, e2) + '\n' + appSrc.slice(s3, e3),
        sandbox
    );
    return { sandbox, made, store, listeners };
}

test('Static: no SFX module leaks new AudioContext() directly without sharing window._sharedAudioCtx', function() {
    const files = [
        'app.js', 'gifting.js', 'ranking.js', 'badges.js', 'quests.js',
        'nacho.js', 'nacho-engage.js', 'learning-quests.js', 'pvp-enhance.js', 'global-chat.js'
    ];
    files.forEach(function(f) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        const lines = src.split('\n');
        lines.forEach(function(line, idx) {
            if (/new\s*\(\s*window\.AudioContext\s*\|\|\s*window\.webkitAudioContext\s*\)\s*\(\s*\)/.test(line)) {
                assert.ok(
                    line.indexOf('_sharedAudioCtx') !== -1 || line.indexOf('getSharedAudioContext') !== -1,
                    f + ':' + (idx + 1) + ' creates an unshared AudioContext: ' + line.trim()
                );
            }
        });
    });
});

test('Static: patches.js and audit-fixes-v2.js preserve existing window.getSharedAudioContext and use window._sharedAudioCtx', function() {
    ['patches.js', 'audit-fixes-v2.js'].forEach(function(f) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        assert.ok(src.indexOf('window.getSharedAudioContext=window.getSharedAudioContext||function()') !== -1, f + ' overwrites window.getSharedAudioContext');
        assert.ok(src.indexOf('window._sharedAudioCtx') !== -1, f + ' does not sync with window._sharedAudioCtx');
    });
});

test('Volume recovery: setVolume(0) then toggleAudio() restores audible volume instead of staying muted at 0', function() {
    const env = bootAppAudio({ startState: 'running' });
    env.sandbox.setVolume('0.7');
    assert.strictEqual(env.sandbox.audioVolume, 0.7);
    env.sandbox.setVolume('0');
    assert.strictEqual(env.sandbox.audioEnabled, false);
    assert.strictEqual(env.sandbox.audioVolume, 0);
    assert.strictEqual(env.sandbox.canPlaySound(), false);
    assert.strictEqual(env.sandbox._spinSoundAllowed(), false);

    // Turning sound back ON via toggleAudio() must restore non-zero volume
    env.sandbox.toggleAudio();
    assert.strictEqual(env.sandbox.audioEnabled, true);
    assert.strictEqual(env.sandbox.audioVolume, 0.7);
    assert.strictEqual(env.sandbox.canPlaySound(), true);
    assert.strictEqual(env.sandbox._spinSoundAllowed(), true);
    assert.strictEqual(env.store.btc_audio, 'true');
    assert.strictEqual(env.store.btc_volume, '0.7');
});

test('Volume recovery: corrupted btc_volume (NaN / non-numeric) falls back to 0.5', function() {
    const env = bootAppAudio({ startState: 'running', store: { btc_volume: 'NaN' } });
    assert.strictEqual(env.sandbox.audioVolume, 0.5);
    assert.strictEqual(env.sandbox.canPlaySound(), true);
});

test('Shared context: playChannelSound, playCoinSound, playSpinTick, and playSpinWin all reuse 1 AudioContext', function() {
    const env = bootAppAudio({ startState: 'running' });
    env.sandbox.playChannelSound();
    env.sandbox.playCoinSound();
    env.sandbox.unlockSpinAudio();
    env.sandbox.playSpinTick();
    env.sandbox.playSpinWin();
    assert.strictEqual(env.made.length, 1, 'expected 1 shared context, got ' + env.made.length);
    assert.ok(env.made[0].oscs.length >= 9, 'expected oscillators from all 4 sound functions, got ' + env.made[0].oscs.length);
});

test('Async resume & iOS interrupted state: playSpinTick and playSpinWin wait for resume() before scheduling', async function() {
    const env = bootAppAudio({ startState: 'interrupted', asyncResumeMs: 20 });
    env.sandbox.playSpinTick();
    env.sandbox.playSpinWin();
    assert.strictEqual(env.made.length, 1);
    assert.strictEqual(env.made[0].oscs.length, 0, 'scheduled before async resume resolved');
    await wait(50);
    assert.strictEqual(env.made[0].state, 'running');
    assert.strictEqual(env.made[0].oscs.length, 5, 'expected 1 tick + 4 win oscillators after resume');
    env.made[0].oscs.forEach(function(o) {
        assert.strictEqual(o.stateAtStart, 'running', 'oscillator started while context was not running');
    });
});

test('Closed context recovery: spin and shared audio recreate a fresh context if previous context was closed', function() {
    const env = bootAppAudio({ startState: 'running' });
    env.sandbox.playSpinTick();
    assert.strictEqual(env.made.length, 1);
    env.made[0].state = 'closed';
    env.sandbox.playSpinWin();
    assert.strictEqual(env.made.length, 2, 'did not recreate closed context');
    assert.strictEqual(env.made[1].oscs.length, 4);
});

test('Gifting audio: _playGiftChime and _playUnlockSound recover from interrupted/closed states and wait for async resume', async function() {
    const { Ctx, made } = makeAsyncAudioCtxClass({ startState: 'interrupted', asyncResumeMs: 20 });
    const sandbox = {
        Math, isFinite, Date, setTimeout, clearTimeout, Promise, Float32Array,
        AudioContext: Ctx,
        localStorage: { getItem: function() { return null; }, setItem: function() {} },
        document: { hidden: false, getElementById: function() { return null; } },
        audioEnabled: true,
        audioVolume: 0.5,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    const s = giftingSrc.indexOf('function _soundOn()');
    const e = giftingSrc.indexOf('function _paintSoundBtn(btn)', s);
    assert.ok(s > 0 && e > s, 'gifting audio block not found');
    vm.runInContext(giftingSrc.slice(s, e) + '\nwindow._tGift = _playGiftChime; window._tUnlock = _playUnlockSound;', sandbox);

    sandbox._tGift();
    sandbox._tUnlock();
    assert.strictEqual(made.length, 1);
    assert.strictEqual(made[0].oscs.length, 0, 'gifting scheduled oscillators before async resume resolved');
    await wait(50);
    assert.strictEqual(made[0].state, 'running');
    // _playGiftChime: 3 tones, _playUnlockSound: 1 whoosh + 1 tone = 5 oscillators
    assert.strictEqual(made[0].oscs.length, 5, 'expected 5 oscillators from gift chime + cipher unlock, got ' + made[0].oscs.length);
    made[0].oscs.forEach(function(o) {
        assert.strictEqual(o.stateAtStart, 'running', 'gifting oscillator started while not running');
    });

    // Closed context recovery
    made[0].state = 'closed';
    sandbox._tGift();
    await wait(50);
    assert.strictEqual(made.length, 2, 'gifting did not recover from closed _sharedAudioCtx');
    assert.strictEqual(made[1].oscs.length, 3);
});

(async function() {
    for (const run of queue) await run();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed > 0) process.exit(1);
})();
