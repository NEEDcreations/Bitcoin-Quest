#!/usr/bin/env node
// #507 Timechain TV review (Dec 23): leaving channel 22 stops its video before the
// next station's player is built, removes #tctv-ch22-frame and drops the old
// player variable P in timechain-tv.js; the shuffle's end check also accepts
// YouTube's infoDelivery message with info.playerState 0. Plain node, no emulator.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('ok ' + name); passed++; }
    catch (err) { console.log('FAIL ' + name + ': ' + err.message); failed++; }
}

function fakeDom() {
    const nodes = {};
    function el(id) {
        return { id: id, parentNode: { removeChild: function (n) { delete nodes[n.id]; n.parentNode = null; } }, remove: function () { delete nodes[id]; } };
    }
    return {
        nodes: nodes,
        add: function (id) { nodes[id] = el(id); nodes[id].parentNode = { removeChild: function (n) { delete nodes[n.id]; } }; return nodes[id]; },
        document: {
            getElementById: function (id) { return nodes[id] || null; },
            querySelector: function () { return null; },
            querySelectorAll: function () { return []; },
            createElement: function () { return { style: {}, setAttribute: function () {}, getAttribute: function () { return null; }, addEventListener: function () {}, appendChild: function () {} }; },
            addEventListener: function () {},
            head: { appendChild: function () {} },
            documentElement: { appendChild: function () {} },
        },
    };
}

function load(opts) {
    opts = opts || {};
    const dom = fakeDom();
    const log = [];
    const sb = {
        console: console,
        location: { hostname: 'localhost' },
        currentUser: { premium: { active: true } },
        isPremium: function () { return true; },
        tctvCh22Unlocked: function () { return true; },
        _tctvOriginals: { list: function () { return []; }, isOriginal: function () { return false; } },
        _stations: [{ id: 'bq-originals', name: 'BQ Originals', videos: [], premium: true }],
        _currentStation: opts.station || 'bq-originals',
        document: dom.document,
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        addEventListener: function () {},
    };
    sb.tctvCurrentStation = function () { return sb._currentStation || ''; };
    sb.tctvGetStation = function (id) { return sb._stations.filter(function (s) { return s.id === id; })[0] || null; };
    sb.switchStation = function (id) { log.push('switch:' + id + ':frame=' + (dom.nodes['tctv-ch22-frame'] ? 'present' : 'gone') + ':P=' + (sb._P ? 'set' : 'null')); sb._currentStation = id; };
    sb._P = { destroy: function () { log.push('P.destroy'); } };
    sb._tctvYtPlayer = sb._P;
    sb._tctvDropYtPlayer = function () { log.push('dropP'); if (sb._tctvYtPlayer === sb._P) sb._tctvYtPlayer = null; sb._P = null; };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(read('features.registry.js'), sb);
    vm.runInContext(read('tctv-bq-originals-channel.js'), sb);
    sb._tctvCh22.install();
    dom.add('tctv-ch22-frame');
    return { sb: sb, dom: dom, log: log };
}

test('leaving channel 22 stops its video before the original switchStation runs', function () {
    const { sb, log } = load();
    sb.switchStation('coin-bureau', true);
    const sw = log.findIndex(function (l) { return l.indexOf('switch:coin-bureau') === 0; });
    assert.ok(sw >= 0, 'original switchStation ran: ' + log.join(','));
    const drop = log.indexOf('dropP');
    assert.ok(drop >= 0 && drop < sw, 'player dropped before the switch: ' + log.join(','));
    assert.ok(log[sw].indexOf('frame=gone') > 0, '#tctv-ch22-frame removed before the switch: ' + log[sw]);
});

test('leaving channel 22 removes #tctv-ch22-frame and drops P', function () {
    const { sb, dom } = load();
    sb.switchStation('coin-bureau', true);
    assert.strictEqual(dom.nodes['tctv-ch22-frame'], undefined, 'frame removed');
    assert.strictEqual(sb._P, null, 'P dropped');
    assert.strictEqual(sb._tctvYtPlayer, null, 'window player cleared');
});

test('switching to channel 22 itself does not stop playback first', function () {
    const { sb, log } = load({ station: 'coin-bureau' });
    sb.switchStation('bq-originals', true);
    assert.strictEqual(log.indexOf('dropP'), -1, 'no drop on entering: ' + log.join(','));
});

test('switching between other stations does not touch the player', function () {
    const { sb, log } = load({ station: 'coin-bureau' });
    sb.switchStation('tftc', true);
    assert.strictEqual(log.indexOf('dropP'), -1, 'no drop: ' + log.join(','));
});

test('timechain-tv.js defines _tctvDropYtPlayer next to its player variable P and sets P to null', function () {
    const tv = read('timechain-tv.js');
    const decl = tv.indexOf('var P=null,W=null,D=null,R=!1,L=!1,F=0,O=null,N=null,H=!1;');
    assert.ok(decl > 0, 'player variable P declared');
    const hook = tv.indexOf('window._tctvDropYtPlayer=function(){');
    assert.ok(hook > decl && hook - decl < 120, 'hook defined in the same scope as P');
    const body = tv.slice(hook, tv.indexOf('};', hook));
    assert.ok(/P=null/.test(body), 'hook sets P to null');
});

test('stopPlayback drops P through _tctvDropYtPlayer', function () {
    const src = read('tctv-bq-originals-channel.js');
    const a = src.indexOf('function stopPlayback()');
    const body = src.slice(a, src.indexOf('function mountVideo', a));
    assert.ok(/root\._tctvDropYtPlayer\(\)/.test(body), 'stopPlayback calls _tctvDropYtPlayer');
    assert.ok(body.indexOf("getElementById('tctv-ch22-frame')") > 0, 'stopPlayback removes the frame');
});

test('the end check accepts infoDelivery with info.playerState 0', function () {
    const { sb } = load();
    const ended = sb._tctvCh22.maybeEnded;
    assert.strictEqual(ended({ event: 'infoDelivery', info: { playerState: 0 } }), true);
    assert.strictEqual(ended(JSON.stringify({ event: 'infoDelivery', info: { playerState: 0 } })), true);
    assert.strictEqual(ended({ event: 'infoDelivery', info: { playerState: 1 } }), false);
    assert.strictEqual(ended({ event: 'infoDelivery', info: { currentTime: 3 } }), false);
    assert.strictEqual(ended({ event: 'onStateChange', info: 0 }), true);
    assert.strictEqual(ended({ event: 'onReady' }), false);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
