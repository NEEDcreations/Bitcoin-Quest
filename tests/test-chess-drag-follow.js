#!/usr/bin/env node
// FLEX chess drag: the piece follows the pointer (mouse and touch use the same
// pointer events), snaps on a legal drop, and slides back on an illegal one.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function slice(a, b) {
    const s = quests.indexOf(a);
    const e = quests.indexOf(b, s);
    assert.ok(s > 0 && e > s, a);
    return quests.slice(s, e);
}

function classList() {
    const set = new Set();
    return { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) };
}

function setup() {
    const handlers = {};
    const squares = {};
    function sqEl(sq) {
        if (!squares[sq]) squares[sq] = { sq: sq, getAttribute: (a) => a === 'data-sq' ? sq : null, parentNode: null };
        return squares[sq];
    }
    const pieces = {};
    function piece(sq) {
        if (!pieces[sq]) pieces[sq] = { classList: classList(), style: { transform: '', transition: '' }, isConnected: true, parentNode: sqEl(sq), getAttribute: () => null };
        return pieces[sq];
    }
    const board = {
        _chessWired: false,
        addEventListener: (t, fn) => { handlers[t] = fn; },
        querySelector: (q) => { const m = q.match(/data-sq="(\w+)"/); return m ? piece(m[1]) : null; },
        contains: () => true,
        setPointerCapture: () => {}
    };
    let point = null;
    const calls = [];
    const st = { solved: false, busy: false, selected: null, legal: [], puzzle: { turn: 'w' }, pieces: { e2: 'wP', e7: 'bP' } };
    const ctx = {
        document: {
            getElementById: (id) => id === 'chess-board-p1' ? board : null,
            elementFromPoint: () => point
        },
        setTimeout: (fn) => fn(),
        _chessState: () => st,
        _chessSelect: (id, sq) => {
            calls.push(sq);
            if (st.selected && st.legal.some((m) => m.to === sq)) { st.selected = null; st.legal = []; return; }
            st.selected = sq;
            st.legal = sq === 'e2' ? [{ to: 'e3' }, { to: 'e4' }] : [];
        }
    };
    vm.createContext(ctx);
    vm.runInContext(slice('function _chessWireBoard(id) {', 'function _chessSay('), ctx);
    ctx._chessWireBoard('p1');
    return {
        st, calls, piece,
        down: (sq, x, y) => handlers.pointerdown({ target: sqEl(sq), clientX: x, clientY: y, pointerId: 1 }),
        move: (x, y) => handlers.pointermove({ clientX: x, clientY: y }),
        up: (sq, x, y) => { point = sq ? sqEl(sq) : null; handlers.pointerup({ clientX: x, clientY: y }); },
        cancel: () => handlers.pointercancel({}),
        board
    };
}

test('the piece follows the pointer while dragging', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(110, 260);
    const p = t.piece('e2');
    assert.ok(p.classList.contains('cf-drag'));
    assert.strictEqual(p.style.transform, 'translate(10px,-40px)');
    t.move(102, 220);
    assert.strictEqual(p.style.transform, 'translate(2px,-80px)');
    assert.strictEqual(t.st.selected, 'e2', 'drag start selects the piece so targets show');
});

test('a legal drop snaps the move through the normal select path', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(100, 220);
    t.up('e4', 100, 220);
    assert.deepStrictEqual(t.calls, ['e2', 'e4']);
    assert.strictEqual(t.st.selected, null);
    assert.ok(t.board._chessDragged === false);
});

test('an illegal drop slides the piece back and keeps it selected', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(140, 200);
    t.up('e7', 140, 100);
    const p = t.piece('e2');
    assert.deepStrictEqual(t.calls, ['e2']);
    assert.strictEqual(p.style.transform, '');
    assert.ok(/transform/.test(p.style.transition));
    assert.ok(!p.classList.contains('cf-drag'));
    assert.strictEqual(t.st.selected, 'e2');
});

test('dropping off the board or on the start square returns the piece', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(400, 600);
    t.up(null, 400, 600);
    assert.strictEqual(t.piece('e2').style.transform, '');
    const u = setup();
    u.down('e2', 100, 300);
    u.move(120, 300);
    u.up('e2', 102, 300);
    assert.strictEqual(u.piece('e2').style.transform, '');
});

test('a tiny wobble is still a tap, and the other side cannot be dragged', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(102, 301);
    assert.ok(!t.piece('e2').classList.contains('cf-drag'));
    t.cancel();
    t.down('e7', 100, 100);
    t.move(100, 160);
    assert.ok(!t.piece('e7').classList.contains('cf-drag'));
});

test('pointer cancel (scroll or system gesture) resets the piece', function () {
    const t = setup();
    t.down('e2', 100, 300);
    t.move(100, 250);
    t.cancel();
    assert.strictEqual(t.piece('e2').style.transform, '');
});

test('only own pieces take the touch, and the dragged piece paints on top', function () {
    assert.ok(quests.includes("'.cf-own{touch-action:none;}'"));
    assert.ok(quests.includes("if (piece && piece[0] === turn && !st.solved) cls += ' cf-own';"));
    assert.ok(quests.includes('.cf-pc.cf-drag{position:relative;z-index:5;transition:none;}'));
    assert.ok(quests.includes('touch-action:manipulation'), 'board keeps manipulation for scroll');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
