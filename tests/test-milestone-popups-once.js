#!/usr/bin/env node
// RLDA-108: archive-explored milestone pop-ups show once per account and only the highest
// newly reached milestone. Reward amounts unchanged; XP stays on the server awardPoints path.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'features.js'), 'utf8');
let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('\u2705 ' + name); passed++; } catch (e) { console.log('\u274C ' + name + ': ' + (e && e.message)); failed++; }
}

function channels(n) {
    const out = {};
    for (let i = 0; i < n; i++) out['ch' + i] = { title: 'c' + i };
    return out;
}

function load(opts) {
    const a = src.indexOf('// ========== EXPLORATION MAP MILESTONES ==========');
    const b = src.indexOf('// ========== MINI QUEST CELEBRATIONS');
    assert.ok(a !== -1 && b > a, 'milestone block');
    const store = Object.assign({}, opts.store || {});
    const visited = [];
    for (let i = 0; i < opts.visited; i++) visited.push('ch' + i);
    store.btc_visited_channels = JSON.stringify(visited);
    const awards = [];
    const shown = [];
    const writes = [];
    const ctx = {
        CHANNELS: channels(100),
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem: function (k, v) { store[k] = String(v); }
        },
        safeJSON: function (k, d) { try { return JSON.parse(store[k]); } catch (e) { return d; } },
        awardPoints: function (pts, reason) { awards.push({ pts: pts, reason: reason }); },
        awardOrangeTickets: function () { return { success: false, awarded: 0, tickets: 0 }; },
        showCelebration: function (o) { shown.push(o); },
        setTimeout: function (fn) { fn(); },
        auth: opts.signedIn === false ? { currentUser: null } : { currentUser: { uid: 'u1', isAnonymous: false } },
        currentUser: opts.user === undefined ? {} : opts.user,
        db: { collection: function () { return { doc: function () { return { update: function (p) { writes.push(p); return Promise.resolve(); } }; } }; } },
        JSON: JSON, Object: Object, Math: Math, parseInt: parseInt
    };
    ctx.window = ctx;
    ctx.renderExplorationMap = function () {};
    vm.runInNewContext(src.slice(a, b), ctx);
    return { ctx: ctx, store: store, awards: awards, shown: shown, writes: writes };
}

test('jumping from 0 to 80 percent shows one popup, for 75 percent', () => {
    const env = load({ visited: 80 });
    env.ctx._checkExplorationMilestones();
    assert.strictEqual(env.shown.length, 1);
    assert.strictEqual(env.shown[0].title, '75% EXPLORED!');
});

test('reward amounts are unchanged: each newly reached threshold still goes to the server once', () => {
    const env = load({ visited: 80 });
    env.ctx._checkExplorationMilestones();
    assert.deepStrictEqual(env.awards.map(function (a) { return a.pts + ' ' + a.reason; }), ['50 \u{1F5FA}\uFE0F 25% Explored', '100 \u{1F5FA}\uFE0F 50% Explored', '200 \u{1F5FA}\uFE0F 75% Explored']);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.writes)), [{ explorationMilestone_25: true, explorationMilestone_50: true, explorationMilestone_75: true }]);
});

test('a second check in the same browser shows nothing and awards nothing', () => {
    const env = load({ visited: 80 });
    env.ctx._checkExplorationMilestones();
    env.ctx._checkExplorationMilestones();
    assert.strictEqual(env.shown.length, 1);
    assert.strictEqual(env.awards.length, 3);
});

test('cleared site data with the account flag set does not show or award again', () => {
    const env = load({ visited: 80, store: {}, user: { explorationMilestone_25: true, explorationMilestone_50: true, explorationMilestone_75: true } });
    env.ctx._checkExplorationMilestones();
    assert.strictEqual(env.shown.length, 0);
    assert.strictEqual(env.awards.length, 0);
    assert.strictEqual(env.writes.length, 0);
    assert.strictEqual(env.store.btc_explore_50_celebrated, 'true', 'display cache refilled from the account');
});

test('only the newly reached milestone shows when lower ones are already on the account', () => {
    const env = load({ visited: 100, user: { explorationMilestone_25: true, explorationMilestone_50: true } });
    env.ctx._checkExplorationMilestones();
    assert.strictEqual(env.shown.length, 1);
    assert.strictEqual(env.shown[0].title, 'ARCHIVE COMPLETE!');
    assert.deepStrictEqual(env.awards.map(function (a) { return a.pts; }), [200, 500]);
});

test('signed out still uses the local cache and writes nothing to Firestore', () => {
    const env = load({ visited: 30, signedIn: false, user: null });
    env.ctx._checkExplorationMilestones();
    assert.strictEqual(env.shown.length, 1);
    assert.strictEqual(env.writes.length, 0);
    const again = load({ visited: 30, signedIn: false, user: null, store: { btc_explore_25_celebrated: 'true' } });
    again.ctx._checkExplorationMilestones();
    assert.strictEqual(again.shown.length, 0);
});

test('popup reward labels are unchanged', () => {
    const env = load({ visited: 50 });
    env.ctx._checkExplorationMilestones();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.shown[0].rewards)).map(function (r) { return r.label + ' ' + r.sub; }), ['100 PTS', '25 \u{1F3AB} TICKETS']);
});

test('server keeps each explore threshold one-time and evidence-checked', () => {
    const actions = fs.readFileSync(path.join(root, 'functions/src/awardActions.js'), 'utf8');
    const start = actions.indexOf("['explore_25', 50, '25']");
    assert.ok(start !== -1, 'explore rows');
    const block = actions.slice(start, actions.indexOf('return done(', start) + 400);
    assert.ok(/scope: 'once'/.test(block) && /dedupGroup: 'explore'/.test(block));
    ["['explore_50', 100, '50']", "['explore_75', 200, '75']", "['explore_100', 500, '100']"].forEach(function (row) {
        assert.ok(actions.indexOf(row) !== -1, 'amount row ' + row);
    });
    const evidence = fs.readFileSync(path.join(root, 'functions/src/awardEvidence.js'), 'utf8');
    assert.ok(/explore_75: \{ pct: 75 \}/.test(evidence));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
