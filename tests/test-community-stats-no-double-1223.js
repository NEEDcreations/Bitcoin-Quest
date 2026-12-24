#!/usr/bin/env node
'use strict';
// Community stats (#6, Phil Dec 23, 2026): the browser no longer double counts
// quest completions or a player's first-ever open of a channel.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(Promise.resolve().then(fn).then(() => { console.log('PASS ' + name); passed++; }, (e) => { console.log('FAIL ' + name + ': ' + e.message); failed++; }));
}

function slice(src, startMark, endMark) {
    const a = src.indexOf(startMark);
    assert.ok(a !== -1, 'start marker missing: ' + startMark);
    const b = src.indexOf(endMark, a);
    assert.ok(b !== -1, 'end marker missing: ' + endMark);
    return src.slice(a, b);
}

// Channel counter block in go(), from its comment to the raid-boss comment.
const channelBlock = slice(app, '        // Increment global channel visit counter', '        // Raid Boss: track channel/topic visit');
// Quest completion sync in submitQuest().
const questBlock = slice(quests, "    try {\n        if (completedQuests.has(currentQuest.id)", '    // Hide submit and skip buttons');

function fakeDb(writes) {
    return {
        collection(col) {
            return { doc(id) {
                return {
                    set(data, opts) { writes.push({ col, id, data, opts }); return Promise.resolve(); },
                    update(data) { writes.push({ col, id, data, update: true }); return Promise.resolve(); },
                };
            } };
        },
    };
}
const firebase = { firestore: { FieldValue: { increment: (n) => ({ __inc: n }), arrayUnion: (v) => ({ __union: v }) } } };

function runChannel(opts) {
    const writes = [];
    const ctx = {
        id: opts.channel || 'history',
        db: fakeDb(writes),
        firebase,
        auth: { currentUser: opts.authUser === undefined ? { uid: 'u1', isAnonymous: false } : opts.authUser },
    };
    if (opts.profile !== undefined) ctx.currentUser = opts.profile;
    vm.createContext(ctx);
    vm.runInContext('(function(){' + channelBlock + '})()', ctx);
    return writes.filter(w => w.col === 'stats' && w.data && w.data.channelVisits);
}

function runQuest(opts) {
    const writes = [];
    const ctx = {
        db: fakeDb(writes),
        firebase,
        auth: { currentUser: opts.authUser === undefined ? { uid: 'u1', isAnonymous: false } : opts.authUser },
        completedQuests: new Set(['q1']),
        currentQuest: { id: 'q1' },
        console: { error() {} },
    };
    vm.createContext(ctx);
    return vm.runInContext('(async function(){' + questBlock + '})()', ctx).then(() => writes);
}

test('quest completed: browser does not add to stats/global.questsCompleted', async () => {
    const w = await runQuest({});
    assert.ok(w.some(x => x.col === 'users' && x.update && x.data.completedQuests), 'still saves completedQuests on the user');
    assert.strictEqual(w.filter(x => x.col === 'stats').length, 0, 'browser wrote stats');
});

test('first channel open: browser skips +1 (server counts it)', () => {
    assert.strictEqual(runChannel({ profile: { uid: 'u1', visitedChannelsList: ['mining'] } }).length, 0);
    assert.strictEqual(runChannel({ profile: { uid: 'u1' } }).length, 0, 'no list yet');
});

test('repeat channel open: browser still adds +1', () => {
    const w = runChannel({ profile: { uid: 'u1', visitedChannelsList: ['history', 'mining'] } });
    assert.strictEqual(w.length, 1);
    assert.deepStrictEqual(w[0].data.channelVisits, { __inc: 1 });
});

test('repeat open decided before onChannelOpen adds the channel', () => {
    const goStart = app.indexOf('window.go = async function go(');
    const count = app.indexOf('// Increment global channel visit counter', goStart);
    const open = app.indexOf('onChannelOpen(id)', goStart);
    assert.ok(count !== -1 && open !== -1 && count < open, 'counter must run before onChannelOpen');
});

test('profile not loaded or another account: skip +1 (no double count)', () => {
    assert.strictEqual(runChannel({ profile: undefined }).length, 0);
    assert.strictEqual(runChannel({ profile: { uid: 'other', visitedChannelsList: ['history'] } }).length, 0);
});

test('signed-out visitor: browser adds nothing', () => {
    assert.strictEqual(runChannel({ authUser: null, profile: { visitedChannelsList: ['history'] } }).length, 0);
});

test('anonymous (guest) account: browser adds nothing', () => {
    assert.strictEqual(runChannel({ authUser: { uid: 'g1', isAnonymous: true }, profile: { _isLocal: true, visitedChannelsList: ['history'] } }).length, 0);
});

test('no other browser writes to the two counters were added', () => {
    const files = fs.readdirSync(root).filter(f => f.endsWith('.js') && !/^bundle/.test(f));
    let q = 0, c = 0;
    for (const f of files) {
        const s = fs.readFileSync(path.join(root, f), 'utf8');
        q += (s.match(/questsCompleted: firebase\.firestore\.FieldValue\.increment/g) || []).length;
        c += (s.match(/channelVisits: firebase\.firestore\.FieldValue\.increment/g) || []).length;
    }
    assert.strictEqual(q, 0, 'browser questsCompleted increments: ' + q);
    assert.strictEqual(c, 1, 'browser channelVisits increments: ' + c);
});

Promise.all(pending).then(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
}, 200);
