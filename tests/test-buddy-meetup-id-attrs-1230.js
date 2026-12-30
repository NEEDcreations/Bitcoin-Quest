#!/usr/bin/env node
// #600 follow-up: the Buddy leave-pool button and Meetup Builder cards keep
// doc ids in data attributes, and a delegated listener passes them back.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const buddy = fs.readFileSync(path.join(root, 'bitcoin-buddy.js'), 'utf8');
const meetup = fs.readFileSync(path.join(root, 'meetup-builder.js'), 'utf8');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }
}

function slice(src, start, end) {
    const a = src.indexOf(start);
    const b = src.indexOf(end, a + start.length);
    assert.ok(a !== -1 && b !== -1, 'could not find ' + start);
    return src.slice(a, b);
}

const HOSTILE = 'x\')" onclick="alert(1)" data-x=\'<img src=x>&amp;';

function noHandlerContains(rootEl, id) {
    rootEl.querySelectorAll('*').forEach(function (el) {
        Array.from(el.attributes).forEach(function (a) {
            if (/^on/i.test(a.name)) assert.ok(a.value.indexOf(id) === -1 && a.value.indexOf('alert(1)') === -1, a.name + '=' + a.value);
        });
        assert.ok(!el.hasAttribute('data-x'), 'id broke out of its attribute');
    });
    assert.strictEqual(rootEl.querySelectorAll('img').length, 0);
}

function buddyPage(id) {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
    const w = dom.window;
    const calls = [];
    w._leavePool = function (v) { calls.push(v); };
    w.eval(slice(buddy, 'function _showWaitingInPool(', 'window._leavePool ='));
    w._showWaitingInPool({ id: id, data: function () { return { level: 'beginner', goal: 'learn' }; } });
    return { w: w, calls: calls, overlay: w.document.getElementById('buddyFinderOverlay') };
}

async function meetupPage(ids) {
    const dom = new JSDOM('<!doctype html><body><div id="meetupBuilderGrid"></div></body>', { runScripts: 'outside-only' });
    const w = dom.window;
    const calls = [];
    const snap = {
        empty: false,
        forEach: function (fn) {
            ids.forEach(function (id) { fn({ id: id, data: function () { return { title: 'Meetup', views: 1 }; } }); });
        }
    };
    const query = {
        orderBy: function () { return query; },
        limit: function () { return query; },
        get: function () { return Promise.resolve(snap); }
    };
    w.firebase = { firestore: function () { return { collection: function () { return query; } }; } };
    w.viewMeetupBuilderPost = function (v) { calls.push(v); };
    w.eval(slice(meetup, 'function loadMeetupBuilderPosts(', 'window.viewMeetupBuilderPost ='));
    w.loadMeetupBuilderPosts();
    await new Promise(function (r) { setImmediate(r); });
    return { w: w, calls: calls, grid: w.document.getElementById('meetupBuilderGrid') };
}

(async function () {
    await test('buddy: a hostile pool id stays in the data attribute and the click passes the raw id', function () {
        const t = buddyPage(HOSTILE);
        const btn = t.overlay.querySelector('[data-buddy-leave-pool]');
        assert.ok(btn);
        assert.strictEqual(btn.getAttribute('data-buddy-leave-pool'), HOSTILE);
        assert.ok(!btn.hasAttribute('onclick'));
        noHandlerContains(t.overlay, HOSTILE);
        assert.strictEqual(t.overlay.querySelectorAll('button').length, 2);
        const span = t.w.document.createElement('span');
        btn.appendChild(span);
        span.dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        assert.deepStrictEqual(t.calls, [HOSTILE]);
    });

    await test('buddy: other clicks in the waiting overlay do not leave the pool', function () {
        const t = buddyPage('pool_123');
        const buttons = t.overlay.querySelectorAll('button');
        assert.strictEqual(buttons[0].getAttribute('data-buddy-leave-pool'), 'pool_123');
        t.overlay.querySelector('h2').dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        buttons[1].dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        assert.deepStrictEqual(t.calls, []);
    });

    await test('meetup: a hostile post id stays in the data attribute and a nested click passes the raw id', async function () {
        const t = await meetupPage([HOSTILE, 'post_456']);
        const cards = t.grid.querySelectorAll('[data-meetup-builder-post]');
        assert.strictEqual(cards.length, 2);
        assert.strictEqual(cards[0].getAttribute('data-meetup-builder-post'), HOSTILE);
        assert.ok(!cards[0].hasAttribute('onclick'));
        noHandlerContains(t.grid, HOSTILE);
        cards[0].querySelector('span').dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        cards[1].dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        t.grid.dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        assert.deepStrictEqual(t.calls, [HOSTILE, 'post_456']);
    });

    await test('meetup: reloading the list does not open a post twice', async function () {
        const t = await meetupPage(['post_456']);
        t.w.loadMeetupBuilderPosts();
        await new Promise(function (r) { setImmediate(r); });
        t.grid.querySelector('[data-meetup-builder-post]').dispatchEvent(new t.w.MouseEvent('click', { bubbles: true }));
        assert.deepStrictEqual(t.calls, ['post_456']);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
