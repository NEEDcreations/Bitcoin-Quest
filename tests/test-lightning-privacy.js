// Another player's Lightning Address never reaches the browser. Last seen and
// online stay public. Profile lists are capped. Tips go through the server.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const boards = require('../functions/src/boardSnapshots');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(async () => {
        try { await fn(); console.log('✅ ' + name); passed++; }
        catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
    });
}
const between = (s, a, b) => {
    const i = s.indexOf(a);
    const j = s.indexOf(b, i + 1);
    assert.ok(i !== -1 && j !== -1, 'slice ' + a);
    return s.slice(i, j);
};

function publicFields() {
    const src = between(read('functions/index.js'), 'const PUBLIC_PROFILE_FIELDS = [', '];') + '];';
    return vm.runInNewContext(src.replace('const PUBLIC_PROFILE_FIELDS =', 'x ='));
}
const USER = {
    username: 'Ada', username_lower: 'ada', points: 50, weeklyXP: 5, pvpWins: 2, faction: 'hornets',
    lastSeen: 1700000000000, isOnline: true,
    lightningAddress: 'ada@secret.test', lightning: 'ada@secret.test', lnAddress: 'ada@secret.test',
};

test('the public profile drops the address and keeps last seen and online', () => {
    const pub = boards.publicProfileOf(USER, publicFields());
    assert.strictEqual(JSON.stringify(pub).indexOf('secret.test'), -1);
    assert.strictEqual(pub.lastSeen, USER.lastSeen);
    assert.strictEqual(pub.isOnline, true);
    assert.strictEqual(pub.username, 'Ada');
});

test('the backfill replaces old public profiles, so stored addresses go away', async () => {
    const writes = [];
    const db = {
        batch: () => ({ set: (ref, data, opt) => writes.push({ data, opt }), commit: async () => {} }),
        collection: () => ({ doc: (id) => id }),
    };
    await boards.backfillPublicProfiles(db, [{ id: 'ada', data: () => USER }], publicFields(), 400);
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].opt.merge, false);
    assert.strictEqual(JSON.stringify(writes[0].data).indexOf('secret.test'), -1);
});

test('boards and user search never carry an address', () => {
    const rows = [{ id: 'ada', data: USER }];
    const xp = boards.buildXpDoc(rows, boards.BOARDS.xpAll, 1);
    assert.strictEqual(xp.rows[0].lastSeen, USER.lastSeen);
    [xp, boards.buildPvpDoc(rows, [], 1), boards.userSearchEntries(rows, rows, 'ada')].forEach((out) => {
        const raw = JSON.stringify(out);
        assert.ok(raw.indexOf('Ada') !== -1);
        assert.strictEqual(raw.indexOf('secret.test'), -1);
    });
});

test('profile lists are capped and one profile can still be opened', () => {
    const block = between(read('firestore.rules'), 'match /public_profiles/{uid} {', 'match /visits/');
    assert.ok(/allow get: if request\.auth != null;/.test(block));
    assert.ok(/allow list: if request\.auth != null && request\.query\.limit <= 10;/.test(block));
    assert.ok(!/allow read/.test(block));
    assert.ok(/pageSize = Math\.min\(50,/.test(between(read('functions/index.js'), 'exports.searchUsers =', 'hasMore = page.length')));
});

test('every list the app makes fits under the cap', () => {
    const files = fs.readdirSync(path.join(__dirname, '..')).filter((f) => /\.(js|src|html)$/.test(f) && !/^bundle/.test(f));
    let lists = 0;
    files.forEach((f) => {
        const src = read(f);
        const re = /collection\(['"]public_profiles['"]\)(?!\s*\.doc\()/g;
        let m;
        while ((m = re.exec(src))) {
            const rest = src.slice(m.index, m.index + 400);
            const chain = rest.slice(0, rest.search(/\.get\(/));
            const lim = /\.limit\((\d+)\)/.exec(chain);
            assert.ok(lim && Number(lim[1]) <= 10, f + ' lists profiles without a small limit');
            lists++;
        }
    });
    assert.ok(lists >= 10, 'found ' + lists);
});

test('pages do not read an address off another player', () => {
    ['ranking.js', 'messaging.js', 'global-chat.js', 'forum.js'].forEach((f) => {
        assert.ok(!/\b(u|r|d|p)\.(lightningAddress|lightning)\b/.test(read(f).split('\n').filter((l) => !/clientLn|_savedLn|u\.lnAddress|String\(u\.lightning/.test(l)).join('\n')), f);
    });
    assert.ok(read('beats.js').indexOf('(hasAppProfile ? !isOwner :') !== -1, 'artist Tip button does not need the address');
});

function tipPage(file, err, reads) {
    const els = {};
    const mk = (id) => (els[id] = els[id] || { id, innerHTML: '', textContent: '', disabled: false, value: '500', style: {}, addEventListener() {}, querySelector() { return null; } });
    const win = {};
    const calls = [];
    const sb = {
        window: win, console: { log() {}, warn() {} }, setTimeout: () => 0, crypto: globalThis.crypto, TextEncoder, Uint8Array,
        document: { addEventListener() {}, getElementById: (id) => mk(id) },
        localStorage: { getItem: () => null },
        escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
        fetch: async (u) => { calls.push(u); throw new Error('no'); },
        db: { collection: (c) => { reads.push(c); throw new Error('no'); } },
        firebase: { functions: () => ({ httpsCallable: () => async () => { throw err; } }) },
    };
    vm.createContext(sb);
    vm.runInContext(read(file), sb);
    win._tipOpts = { recipientUid: 'ada1', recipientName: 'Ada<b>' };
    return { run: () => win.executeTip(), els, calls };
}
const fail = (code, message) => Object.assign(new Error(message), { code: 'functions/' + code });
['lightning-tips.js.src', 'lightning-tips.js'].forEach((file) => {
    [
        [fail('failed-precondition', 'That wallet has no Lightning address'), /hasn't added a Lightning Address/, true],
        [fail('failed-precondition', 'That wallet is not on the tip list'), /can't take tips here yet/, false],
        [fail('unavailable', 'Could not reach that wallet'), /Could not reach Ada/, false],
        [fail('invalid-argument', 'Amount is below that wallet minimum'), /below that wallet minimum/, false],
        [fail('permission-denied', 'Sign in to record a tip'), /Sign in to send a tip/, false],
        [fail('permission-denied', 'Not allowed'), /could not be sent/, false],
        [fail('internal', 'INTERNAL'), /could not be sent/, false],
    ].forEach(([err, want, invite]) => {
        test(file + ': "' + err.message + '" is explained without an address', async () => {
            const reads = [];
            const t = tipPage(file, err, reads);
            await t.run();
            const html = t.els.tipResult.innerHTML;
            assert.ok(want.test(html), html);
            assert.strictEqual(/data-tip-action="invite"/.test(html), invite);
            assert.strictEqual(html.indexOf('<b>'), -1, 'name is escaped');
            assert.strictEqual(html.indexOf('Copy Lightning Address'), -1);
            assert.deepStrictEqual(reads, []);
            assert.deepStrictEqual(t.calls, []);
            assert.strictEqual(t.els.tipPayBtn.disabled, false);
        });
    });
});

(async () => {
    for (const run of pending) await run();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
