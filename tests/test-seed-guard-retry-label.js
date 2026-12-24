#!/usr/bin/env node
'use strict';
// Seed guard retry labels: every seed-guard trigger wraps its handler in
// _seedGuardRetry(fn, label), and the label names the channel in the admin
// alert when an event is dropped after 6 hours. A missing label falls back to
// "chat" (accountLock alertRetryDrop). This test runs the real wrapper and
// trigger declarations from functions/index.js with stubbed Firestore trigger
// factories, forces the drop path, and checks the label each trigger passes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
const NL = String.fromCharCode(10);

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + e.message); failed++; }
}

const EXPECTED = {
    onGlobalChatSeedGuard: 'global chat',
    onGuildChatSeedGuard: 'guild chat',
    onFactionChatSeedGuard: 'faction chat',
    onAnnouncementsSeedGuard: 'GGs',
    onGlobalChatSeedGuardEdit: 'global chat edit',
    onDmSeedGuardEdit: 'DM edit',
    onDmConvoSeedGuard: 'DM preview',
    onDmSeedGuard: 'DM',
    onForumPostSeedGuard: 'forum post',
    onForumPostSeedGuardEdit: 'forum post edit',
    onForumReplySeedGuard: 'forum reply',
    onForumReplySeedGuardEdit: 'forum reply edit',
    onMarketplaceSeedGuard: 'marketplace listing',
    onMarketplaceSeedGuardEdit: 'marketplace listing edit',
    onMarketplaceMessageSeedGuard: 'marketplace message',
    onNotificationSeedGuard: 'notification',
    onUserBioSeedGuard: 'profile bio',
};

function extractBlock() {
    const start = src.indexOf('function _seedGuardRetry(fn, label)');
    assert.ok(start !== -1, '_seedGuardRetry not found');
    // End at the profile bio trigger's closing line (old or fixed form).
    const lastExport = src.indexOf('exports.onUserBioSeedGuard', start);
    assert.ok(lastExport !== -1, 'onUserBioSeedGuard not found');
    const tail = src.slice(lastExport);
    let stop = -1;
    [NL + "}, 'profile bio'));", NL + "}), 'profile bio');"].forEach(function (end) {
        const at = tail.indexOf(end);
        if (at !== -1 && (stop === -1 || at + end.length < stop)) stop = at + end.length;
    });
    assert.ok(stop !== -1, 'end of seed guard triggers not found');
    return src.slice(start, lastExport + stop);
}

async function labelsByTrigger() {
    const factory = function (opts, handler) {
        return { opts: opts, handler: handler };
    };
    const labels = [];
    const sandbox = {
        exports: {},
        onDocumentCreated: factory,
        onDocumentUpdated: factory,
        onDocumentWritten: factory,
        accountLock: {
            withRetryCutoff: async function (time, fn, undef, onDrop) { await onDrop(); return null; },
        },
        seedGuardServer: {
            alertRetryDrop: async function (label) { labels.push(label); },
        },
        // The guild faction-change trigger sits in this block but is not a
        // seed guard; it returns early when the profile has no faction change.
        guildsLib: { factionChangeFromEvent: function () { return null; } },
    };
    vm.createContext(sandbox);
    vm.runInContext(extractBlock(), sandbox);
    const out = {};
    // Only seed guard triggers count; the guild faction-change trigger is not one.
    for (const name of Object.keys(sandbox.exports).filter(function (n) { return n !== 'onUserGuildFactionChange'; })) {
        labels.length = 0;
        await sandbox.exports[name].handler({ time: new Date(0).toISOString() });
        out[name] = labels.length === 1 ? labels[0] : labels.slice();
    }
    return out;
}

(async function () {
    let got = {};
    await test('seed guard trigger block runs with stubbed trigger factories', async function () {
        got = await labelsByTrigger();
        assert.strictEqual(Object.keys(got).length, Object.keys(EXPECTED).length, 'trigger count: ' + Object.keys(got).join(', '));
    });
    for (const name of Object.keys(EXPECTED)) {
        await test(name + ' passes its own label "' + EXPECTED[name] + '"', function () {
            assert.strictEqual(got[name], EXPECTED[name], name + ' passed label ' + JSON.stringify(got[name]));
        });
    }
    await test('no seed guard trigger falls back to the "chat" label', function () {
        assert.strictEqual(Object.keys(got).length, Object.keys(EXPECTED).length, 'triggers captured');
        const bad = Object.keys(got).filter(function (n) { return got[n] === undefined || got[n] === 'chat'; });
        assert.deepStrictEqual(bad, [], 'missing label: ' + bad.join(', '));
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
