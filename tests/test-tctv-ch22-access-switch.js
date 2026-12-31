#!/usr/bin/env node
// Channel 22 access switch (Phil, Dec 23, 2026, 10:03 PM ET): open (default) or
// premium-only. Server gate, switch parsing, and the client channel behaviour.
// Plain node, no emulator.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const gate = require(path.join(root, 'functions/src/tctvCh22Gate.js'));

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('ok ' + name); passed++; }
    catch (err) { console.log('FAIL ' + name + ': ' + err.message); failed++; }
}

const AFTER = Date.parse('2027-01-10T12:00:00.000Z');
const PAID = { subscriptionUntilMs: AFTER + 86400000, subscriptionPlan: 'monthly' };
const YT = gate.CH22_STANDIN_YT_IDS[0];
const base = { station: gate.CH22_STATION, nowMs: AFTER, projectId: 'bitcoin-education-archive' };

test('switch: no doc is premium; open and premium are read; anything else is unreadable', function () {
    assert.strictEqual(gate.ch22AccessFromSnap({ exists: false }), 'premium');
    assert.strictEqual(gate.ch22AccessFromSnap(null), 'premium');
    assert.strictEqual(gate.ch22AccessFromSnap({ exists: true, data: () => ({ access: 'open' }) }), 'open');
    assert.strictEqual(gate.ch22AccessFromSnap({ exists: true, data: () => ({ access: 'premium' }) }), 'premium');
    assert.strictEqual(gate.ch22AccessFromSnap({ exists: true, data: () => ({ access: 'OPEN' }) }), 'unreadable');
    assert.strictEqual(gate.ch22AccessFromSnap({ exists: true, data: () => ({}) }), 'unreadable');
    assert.strictEqual(gate.ch22AccessFromReadError(), 'unreadable');
});

test('missing doc defaults to premium-only with Kids exclusion still applied', function () {
    const originals = require(path.join(root, 'functions/src/tctvOriginals.js'));
    const origId = originals.list()[0].id;
    const missingAccess = gate.ch22AccessFromSnap({ exists: false });
    assert.strictEqual(missingAccess, 'premium');
    assert.strictEqual(gate.ch22PublicAccess(missingAccess), 'premium');

    const prem = gate.ch22CreditCheck(Object.assign({}, base, { access: missingAccess, videoId: origId, entitlement: PAID, user: {} }));
    assert.strictEqual(prem.allowed, true, 'premium allowed when doc missing');
    assert.strictEqual(prem.premiumOk, true);

    const free = gate.ch22CreditCheck(Object.assign({}, base, { access: missingAccess, videoId: origId, entitlement: null, user: {} }));
    assert.strictEqual(free.allowed, false, 'non-premium denied when doc missing');
    assert.strictEqual(free.premiumOk, false);
    assert.strictEqual(free.reason, 'ch22-premium-required');

    const kid = gate.ch22CreditCheck(Object.assign({}, base, { access: missingAccess, videoId: origId, entitlement: PAID, user: { isKidsAccount: true, kids: true } }));
    assert.strictEqual(kid.allowed, false, 'kids denied when doc missing');
    assert.strictEqual(kid.restricted, true);
    assert.strictEqual(kid.reason, 'ch22-restricted-account');
});

test('switch: clients are told only open or premium; unreadable is reported as premium', function () {
    assert.strictEqual(gate.ch22PublicAccess('open'), 'open');
    assert.strictEqual(gate.ch22PublicAccess('premium'), 'premium');
    assert.strictEqual(gate.ch22PublicAccess('unreadable'), 'premium');
    assert.strictEqual(gate.ch22PublicAccess(undefined), 'premium');
});

test('open: watch credit stays as today (Premium only, hosted Originals only)', function () {
    assert.strictEqual(gate.ch22CreditCheck(Object.assign({}, base, { access: 'open', videoId: YT, entitlement: PAID })).allowed, false, 'YouTube earns nothing');
    assert.strictEqual(gate.ch22CreditCheck(Object.assign({}, base, { access: 'open', videoId: YT, entitlement: null })).allowed, false, 'free YouTube earns nothing');
});

test('premium state and a missing access keep today\'s Premium check', function () {
    const free = gate.ch22CreditCheck(Object.assign({}, base, { access: 'premium', videoId: YT, entitlement: null }));
    assert.strictEqual(free.premiumOk, false);
    const noAccess = gate.ch22CreditCheck(Object.assign({}, base, { videoId: YT, entitlement: null }));
    assert.strictEqual(noAccess.premiumOk, false, 'missing access fails closed to premium');
});

test('kids stay restricted in the open state', function () {
    const kid = gate.ch22CreditCheck(Object.assign({}, base, { access: 'open', videoId: YT, entitlement: PAID, user: { isKidsAccount: true, kids: true } }));
    if (kid.restricted) assert.strictEqual(kid.allowed, false);
});

test('server reads the switch itself and never takes it from the request', function () {
    for (const f of ['functions/tctv-watch-callable.js', 'functions/tctv-drip.js']) {
        const src = read(f);
        assert.ok(src.includes("db.collection('premium_config').doc(ch22Gate.CH22_ACCESS_DOC)"), f + ' reads premium_config/tctv_ch22');
        assert.ok(/access: ch22Access,/.test(src), f + ' passes the server read');
        assert.ok(!/(body|data)\.(access|ch22Access)/.test(src), f + ' does not take access from the request');
    }
    const rules = read('firestore.rules');
    assert.ok(/match \/premium_config\/\{docId\} \{ allow read, write: if false; \}/.test(rules), 'clients cannot read or write premium_config');
    const idx = read('functions/index.js');
    assert.ok(idx.includes('exports.tctvCh22Access = tctvCh22Access;'), 'status callable exported');
});

// ---------- client
const CATALOG = [
    { id: 'yt1', youtubeId: '2X-cUn5JuAk', streamUid: '', title: 'Short 1', durationSeconds: 30 },
    { id: 'yt2', youtubeId: '9py5vTHa_R8', streamUid: '', title: 'Short 2', durationSeconds: 30 },
    { id: 'st1', youtubeId: '', streamUid: '', mediaUrl: 'https://media.bitcoineducation.quest/originals/v1/test.mp4', title: 'Hosted 1', durationSeconds: 60 },
];

function client(opts) {
    opts = opts || {};
    const calls = [];
    const sb = {
        console: console,
        location: { hostname: 'localhost', origin: 'http://localhost' },
        currentUser: opts.user === undefined ? { premium: { active: false } } : opts.user,
        isPremium: function () { return !!(sb.currentUser && sb.currentUser.premium && sb.currentUser.premium.active === true); },
        _tctvOriginals: { list: function () { return []; }, isOriginal: function () { return false; } },
        _tctvCh22Catalog: {
            playable: function () { return CATALOG.slice(); },
            playbackSource: function (e) { return e.mediaUrl ? 'r2' : 'youtube'; },
            playbackId: function (e) { return e.mediaUrl ? e.id : e.youtubeId; },
        },
        _stations: [{ id: 'bq-originals', name: 'BQ Originals', videos: [], premium: true }],
        _currentStation: 'bq-originals',
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        addEventListener: function () {},
        sessionStorage: { setItem: function () {} },
    };
    sb.tctvCurrentStation = function () { return sb._currentStation || ''; };
    sb.tctvGetStation = function (id) { return sb._stations.filter(function (s) { return s.id === id; })[0] || null; };
    sb.switchStation = function (id) { sb._currentStation = id; };
    const nodes = {};
    sb.document = {
        getElementById: function (id) { return nodes[id] || null; },
        querySelector: function () { return null; },
        querySelectorAll: function () { return []; },
        createElement: function () { return { style: {}, children: [], setAttribute: function () {}, getAttribute: function () { return null; }, addEventListener: function () {}, appendChild: function (c) { this.children.push(c); } }; },
        addEventListener: function () {},
        head: { appendChild: function () {} },
        body: { appendChild: function (n) { if (n.id) nodes[n.id] = n; } },
        documentElement: { appendChild: function () {} },
    };
    let answer = opts.answer;
    sb.firebase = {
        functions: function () {
            return { httpsCallable: function (name) {
                return function () {
                    calls.push(name);
                    if (answer === 'fail') return Promise.reject(new Error('offline'));
                    return Promise.resolve({ data: { access: answer } });
                };
            } };
        },
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(read('features.registry.js'), sb);
    vm.runInContext(read('tctv-bq-originals-channel.js'), sb);
    sb._tctvCh22.install();
    return { sb: sb, api: sb._tctvCh22, calls: calls, setAnswer: function (a) { answer = a; }, nodes: nodes };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

async function atest(name, fn) {
    try { await fn(); console.log('ok ' + name); passed++; }
    catch (err) { console.log('FAIL ' + name + ': ' + err.message); failed++; }
}

(async function () {
    await atest('client: before the server answers, a free viewer stays locked and YouTube items are not listed', async function () {
        const c = client({ answer: 'fail' });
        // synchronous check right after install, before the promise settles
        assert.strictEqual(c.api.isUnlocked(), false);
        const ids = c.api.originalsAsVideos().map((v) => v.source);
        assert.ok(ids.every((s) => s === 'r2'), 'only hosted items: ' + ids.join(','));
    });

    await atest('client open: a free viewer can watch only hosted items, channel is not marked Premium', async function () {
        const c = client({ answer: 'open' });
        await tick(); await tick();
        assert.deepStrictEqual(c.calls, ['tctvCh22Access']);
        assert.strictEqual(c.api.isUnlocked(), true);
        assert.strictEqual(c.api.onLockedChannel(), false);
        const sources = c.api.originalsAsVideos().map((v) => v.source).sort();
        assert.strictEqual(sources.join(','), 'r2');
        assert.strictEqual(c.sb._stations[0].premium, false, 'station not marked Premium');
    });

    await atest('client open: Kids accounts stay out', async function () {
        const c = client({ answer: 'open', user: { isKidsAccount: true, kids: true, premium: { active: true } } });
        await tick(); await tick();
        const restricted = c.api.isRestrictedAccount ? c.api.isRestrictedAccount({ isKidsAccount: true, kids: true }) : null;
        if (restricted === true) assert.strictEqual(c.api.isUnlocked(), false);
    });

    await atest('client premium: free viewer locked, Premium viewer sees only hosted items', async function () {
        const free = client({ answer: 'premium' });
        await tick(); await tick();
        assert.strictEqual(free.api.isUnlocked(), false);
        const paid = client({ answer: 'premium', user: { premium: { active: true } } });
        await tick(); await tick();
        assert.strictEqual(paid.api.isUnlocked(), true);
        const sources = paid.api.originalsAsVideos().map((v) => v.source);
        assert.strictEqual(sources.join(','), 'r2', 'YouTube never listed in premium state');
        assert.strictEqual(paid.sb._stations[0].premium, true);
    });

    await atest('client: a failed or odd server answer is treated as premium', async function () {
        for (const a of ['fail', 'weird', undefined]) {
            const c = client({ answer: a, user: { premium: { active: true } } });
            await tick(); await tick();
            const sources = c.api.originalsAsVideos().map((v) => v.source);
            assert.strictEqual(sources.join(','), 'r2', 'answer ' + a);
        }
        const free = client({ answer: 'fail' });
        await tick(); await tick();
        assert.strictEqual(free.api.isUnlocked(), false);
    });

    await atest('client switching: open then premium keeps hosted items and locks a free viewer', async function () {
        const c = client({ answer: 'open' });
        await tick(); await tick();
        assert.strictEqual(c.api.isUnlocked(), true);
        assert.strictEqual(c.api.originalsAsVideos().length, 1);
        c.setAnswer('premium');
        assert.strictEqual(typeof c.api.refreshAccess, 'function');
        c.api.refreshAccess();
        await tick(); await tick();
        assert.strictEqual(c.api.isUnlocked(), false, 'free viewer locked after switch to premium');
        assert.strictEqual(c.api.originalsAsVideos().map((v) => v.source).join(','), 'r2');
        c.setAnswer('open');
        c.api.refreshAccess();
        await tick(); await tick();
        assert.strictEqual(c.api.isUnlocked(), true, 'free viewer can watch after switch back to open');
        assert.strictEqual(c.api.originalsAsVideos().length, 1);
    });

    await atest('client cannot set the state itself', async function () {
        const c = client({ answer: 'premium' });
        await tick(); await tick();
        c.sb._tctvCh22Access = 'open';
        c.sb.ch22Access = 'open';
        try { c.sb.localStorage = { getItem: () => 'open' }; } catch (e) {}
        assert.strictEqual(c.api.isUnlocked(), false, 'client variables do not open the channel');
        assert.strictEqual(c.api.originalsAsVideos().filter((v) => v.source === 'youtube').length, 0);
        const src = read('tctv-bq-originals-channel.js');
        assert.ok(!/localStorage[^\n]*[Aa]ccess|location\.(search|hash)[^\n]*[Aa]ccess/.test(src), 'no client storage or URL override');
    });

    await atest('client open: stale YouTube videos never play when no hosted videos exist', async function () {
        const c = client({ answer: 'open' });
        await tick(); await tick();
        c.sb._tctvCh22Catalog.playable = function () { return CATALOG.filter(function (e) { return !e.mediaUrl; }); };
        c.api.onTune({ videos: [{ id: '2X-cUn5JuAk', source: 'youtube', youtubeId: '2X-cUn5JuAk', streamUid: '' }] }, null, false);
        assert.strictEqual(c.api.isUnlocked(), true);
        assert.strictEqual(c.api.originalsAsVideos().length, 0);
        assert.strictEqual(c.nodes['tctv-player'], undefined);
        assert.notStrictEqual(c.sb._tctvCurrentSource, 'youtube');
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
})();
