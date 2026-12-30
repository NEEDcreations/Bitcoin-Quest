#!/usr/bin/env node
// #600 follow-up: announcement reactions, the GG party button,
// the announcement emoji picker, name-only @mentions, and Beats genre chips
// must not splice ids or names into inline handler strings.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const chat = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');
const beats = fs.readFileSync(path.join(root, 'beats.js'), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }
}

const BSQ = String.fromCharCode(92, 39);
test('announcement, GG party and mention markup does not splice into inline handlers', function () {
    for (const fn of ['_toggleAnnouncementReaction', '_showAnnReactPicker', 'window._toggleGgParty', 'lookupUserByName']) {
        assert.ok(!chat.includes(fn + '(' + BSQ), fn + ' still splices into an inline handler');
    }
    assert.ok(chat.includes('data-ann-action="react"'));
    assert.ok(chat.includes('data-ann-action="pick"'));
    assert.ok(chat.includes('data-ann-action="pick-react"'));
    assert.ok(chat.includes('data-ann-action="gg-party"'));
    assert.ok(chat.includes('data-gc-mention='));
    assert.ok(chat.includes("document.addEventListener('click', gcOnAnnAction, true)"));
});

test('genre chips read the genre from a data attribute', function () {
    assert.ok(!beats.includes('beatsSetGenre(' + BSQ + "' + g"), 'genre chip still splices the genre');
    assert.ok(beats.includes('beatsSetGenre(this.dataset.bqT1)'));
});

function loadChat() {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'https://bitcoineducation.quest/' });
    const w = dom.window;
    w.eval(chat);
    return w;
}

test('a hostile announcement id stays in the data attribute and the click passes the raw id', function () {
    const w = loadChat();
    const payload = 'x\' onclick=\'alert(1)';
    const calls = [];
    w._toggleAnnouncementReaction = function (id, emoji) { calls.push([id, emoji]); };
    w._showAnnReactPicker = function (btn, id) { calls.push(['pick', id]); };
    w._toggleGgParty = function (id) { calls.push(['party', id]); };
    const doc = { id: payload, data: function () { return { text: 'hello', reactions: { '🔥': ['u1'] } }; } };
    const el = w._renderAnnouncementItem(doc, 'panel');
    w.document.body.appendChild(el);
    const html = el.innerHTML;
    assert.ok(html.indexOf('onclick=') === -1 || !/onclick="[^"]*_toggleAnnouncementReaction/.test(html), html);
    const react = el.querySelector('[data-ann-action="react"]');
    assert.ok(react, 'reaction button missing');
    assert.strictEqual(react.getAttribute('data-ann-doc'), payload);
    assert.ok(!react.getAttribute('onclick'));
    react.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.deepStrictEqual(calls[0], [payload, '🔥']);
    const pick = el.querySelector('[data-ann-action="pick"]');
    assert.ok(pick && !pick.getAttribute('onclick'));
    pick.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.deepStrictEqual(calls[1], ['pick', payload]);
});

test('GG party click reads the announcement id from the data attribute', function () {
    const w = loadChat();
    const payload = 'badgegg_a\'b';
    const calls = [];
    w._toggleGgParty = function (id) { calls.push(id); };
    const doc = { id: payload, data: function () { return { text: 'earned a badge', ggKind: 'badge', partyCount: 2 }; } };
    const el = w._renderAnnouncementItem(doc, 'panel');
    w.document.body.appendChild(el);
    const btn = el.querySelector('[data-ann-action="gg-party"]');
    assert.ok(btn, 'party button missing: ' + el.innerHTML.slice(0, 300));
    assert.strictEqual(btn.getAttribute('data-ann-doc'), payload);
    assert.ok(!btn.getAttribute('onclick'));
    btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.deepStrictEqual(calls, [payload]);
});

test('picker emoji click uses the id stored on the picker, not inline JS', function () {
    const w = loadChat();
    const payload = 'ann\'id';
    const calls = [];
    w._toggleAnnouncementReaction = function (id, emoji) { calls.push([id, emoji]); };
    w._showAnnReactPicker(w.document.body, payload);
    const picker = w.document.getElementById('annReactPicker');
    assert.ok(picker, 'picker missing');
    assert.strictEqual(picker.dataset.annDoc, payload);
    const emojiBtn = picker.querySelector('[data-ann-action="pick-react"]');
    assert.ok(emojiBtn, 'picker emoji missing');
    assert.ok(!emojiBtn.getAttribute('onclick'));
    const emoji = emojiBtn.getAttribute('data-emoji');
    emojiBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.deepStrictEqual(calls, [[payload, emoji]]);
    assert.strictEqual(w.document.getElementById('annReactPicker'), null);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
