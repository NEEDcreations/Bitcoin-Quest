'use strict';
// No quiz button may give away the right answer, in the speech bubble or in Nacho's chat.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const nacho = read('nacho.js');
const code = nacho.slice(nacho.indexOf('window._presentBubbleQuiz = function'), nacho.indexOf('// ---- Context-Aware: Points Earned ----'));
assert.ok(code.length > 1000);

function load() {
    const box = { calls: [], html: '', bubbleTimeout: 0, clearTimeout() {}, localStorage: { setItem() {} }, sessionStorage: { setItem() {} } };
    const bubble = { classList: { contains: () => true }, setAttribute() {} };
    box.window = box;
    box.document = { getElementById: () => bubble, createElement: () => ({ style: {} }) };
    box.forceShowBubble = h => { box.html = h; };
    box.awardPoints = (...a) => box.calls.push(a);
    vm.runInNewContext(code, box);
    return box;
}
function row(html) {
    const added = [];
    const buttons = html.match(/<button[^>]*>/g).map(tag => ({
        style: {}, tag,
        getAttribute: n => (tag.match(new RegExp(n + '="([^"]*)"')) || [])[1] || null
    }));
    const parent = { querySelectorAll: () => buttons, appendChild: e => added.push(e) };
    buttons.forEach(b => { b.parentElement = parent; });
    return { buttons, added };
}
const quiz = answer => ({ question: 'Is 5% > 3%?', options: ['No', 'Yes, it is', 'true'], answer });

// The page is identical whichever choice is right, so nothing in it can give the answer away.
const pages = [0, 1, 2].map(a => { const b = load(); assert.strictEqual(b._presentBubbleQuiz(quiz(a)), 'shown'); return b.html; });
assert.strictEqual(pages[0], pages[1]);
assert.strictEqual(pages[1], pages[2]);

let box = load();
box._presentBubbleQuiz(quiz(1));
let r = row(box.html);
assert.strictEqual(r.buttons.length, 4, 'three choices and Not now');
box.nachoBubbleQuizAnswer(r.buttons[2]);
assert.strictEqual(box.calls.length, 0, 'a wrong pick claims no XP');
assert.strictEqual(r.buttons[1].style.background, '#22c55e', 'the right answer shows after a wrong pick');
assert.strictEqual(r.buttons[2].style.background, '#ef4444');
assert.strictEqual(r.buttons[0].style.background, undefined);
assert.ok(!box._btcBubbleQuizAwarded);

box = load();
box._presentBubbleQuiz(quiz(1));
r = row(box.html);
box.nachoBubbleQuizAnswer(r.buttons[1]);
assert.strictEqual(box.calls.length, 1);
assert.deepStrictEqual(box.calls[0].slice(0, 2), [5, '🎮 Quiz correct!']);
assert.strictEqual(box.calls[0][6].quizQuestion, 'Is 5% > 3%?');
assert.strictEqual(box.calls[0][6].quizChoice, 'Yes, it is');
assert.strictEqual(r.added[0].textContent, '✅ Correct!');
assert.strictEqual(box._presentBubbleQuiz(quiz(1)), false, 'a question answered right is not asked again');

['nacho.js', 'app.js'].forEach(f => {
    const src = read(f);
    assert.ok(!/data-correct/.test(src), f + ' marks the right answer');
    assert.ok(!/(?:nachoQuizAnswer|convoQuizAnswer|nachoBubbleQuizAnswer)\(this,/.test(src), f + ' passes the answer in a button');
});
console.log('Nacho quiz buttons give nothing away: all checks passed');
