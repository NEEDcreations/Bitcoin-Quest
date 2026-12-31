// Channel 22 server gate + server video-list hardening (Dec 17, 2026).
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (err) { console.log('❌ ' + name + ': ' + err.message); failed++; }
}

const gate = require('../functions/src/tctvCh22Gate');
const catalog = require('../functions/src/tctvYoutubeCatalog');
const originals = require('../functions/src/tctvOriginals');
const presence = require('../functions/tctv-presence-lib');
const exporter = require('../tools/tctv-import/export_tctv_youtube_ids');

const NOW = Date.parse('2027-01-10T12:00:00Z');
const PAID = { prepaidUntilMs: NOW + 86400000, prepaidPlan: 'monthly' };
const EXPIRED = { prepaidUntilMs: NOW - 1000 };
const ADMIN = { uid: 'a', token: { admin: true } };
const USER = { uid: 'u', token: {} };

test('bq-originals is a real station in the presence allowlist', function () {
    assert.strictEqual(presence.isTctvStation('bq-originals'), true);
    assert.strictEqual(presence.TCTV_STATIONS ? presence.TCTV_STATIONS.length : 23, 23);
});

test('firestore.rules lets tctv_view_days record a tune on bq-originals', function () {
    const rules = read('firestore.rules');
    const line = rules.slice(rules.indexOf('function tctvStationOk'), rules.indexOf('function tctvStationOk') + 800);
    assert.ok(line.includes('|tutorials|bq-originals)$'));
});

test('other stations are not affected by the ch22 gate', function () {
    const r = gate.ch22CreditCheck({ station: 'mining', videoId: 'abcdefghijk', entitlement: null, user: {}, auth: USER, nowMs: NOW });
    assert.strictEqual(r.onCh22, false);
    assert.strictEqual(r.allowed, true);
});

test('ch22: non-Premium, signed-in free and missing entitlement are refused', function () {
    for (const ent of [null, {}, EXPIRED, { premium: { active: true } }]) {
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: ent, user: {}, auth: USER, nowMs: NOW });
        assert.strictEqual(r.allowed, false);
        assert.strictEqual(r.reason, 'ch22-premium-required');
    }
});

test('ch22: paid Premium still needs a Bitcoin Quest Original id; YouTube ids never credit', function () {
    const yt = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'zOQetZgXz48', entitlement: PAID, user: {}, auth: USER, nowMs: NOW });
    assert.strictEqual(yt.allowed, false);
    assert.strictEqual(yt.reason, 'ch22-not-original');
    // Only the five hosted R2 Originals are eligible; an unknown id still earns nothing.
    assert.strictEqual(originals.count(), 5);
    const orig = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: {}, auth: USER, nowMs: NOW });
    assert.strictEqual(orig.allowed, false);
    const hosted = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'bq-originals-01', entitlement: PAID, user: {}, auth: USER, nowMs: Date.parse('2027-01-03T05:00:00Z') });
    assert.strictEqual(hosted.allowed, true);
});

test('ch22: the admin claim counts as Premium, but still needs an Original id', function () {
    const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'zOQetZgXz48', entitlement: null, user: {}, auth: ADMIN, nowMs: NOW });
    assert.strictEqual(r.premiumOk, true);
    assert.strictEqual(r.allowed, false);
    const fake = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'x', entitlement: null, user: { admin: true, isAdmin: true }, auth: { uid: 'u', token: { admin: 'true' } }, nowMs: NOW });
    assert.strictEqual(fake.premiumOk, false);
});

test('ch22: kid accounts and kid/classroom student seats get no access, even with paid Premium or admin', function () {
    const users = [
        { isMinor: true }, { under13: true }, { kidsMode: true }, { ageBand: 'minor' }, { accountType: 'kids' },
        { role: 'student' }, { student: true }, { seat: true }, { familySeat: true }, { classroomSeat: true },
        { premium: { active: true, plan: 'family_monthly', seatRole: 'child' } },
        { premium: { active: true, plan: 'family_months', seatOf: 'owner-uid' } },
        { planOwnerUid: 'owner-uid', premium: { active: true } },
    ];
    for (const user of users) {
        for (const auth of [USER, ADMIN]) {
            const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: user, auth: auth, nowMs: NOW });
            assert.strictEqual(r.allowed, false, JSON.stringify(user));
            assert.strictEqual(r.reason, 'ch22-restricted-account', JSON.stringify(user));
        }
    }
});

test('ch22: the paying adult (plan owner) on a Family or Classroom plan is treated as paid Premium', function () {
    const owners = [
        { premium: { active: true, plan: 'family_monthly' } },
        { premium: { active: true, plan: 'family_months' } },
        { premium: { active: true, family: true } },
        { accountType: 'family', premium: { active: true, plan: 'family_monthly' } },
        { accountType: 'classroom', premium: { active: true, plan: 'family_monthly' } },
        { classroom: true, premium: { active: true } },
    ];
    for (const user of owners) {
        assert.strictEqual(gate.isRestrictedAccount(user), false, JSON.stringify(user));
        const r = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: PAID, user: user, auth: USER, nowMs: NOW });
        assert.strictEqual(r.premiumOk, true, JSON.stringify(user));
        // Still needs a Bitcoin Quest Original id, same as any Premium member.
        assert.strictEqual(r.reason, 'ch22-not-original');
        const lapsed = gate.ch22CreditCheck({ station: 'bq-originals', videoId: 'streamorig1', entitlement: EXPIRED, user: user, auth: USER, nowMs: NOW });
        assert.strictEqual(lapsed.premiumOk, false, 'lapsed owner ' + JSON.stringify(user));
    }
});

test('callable reads premium_entitlements only on bq-originals and gates daily + lifetime credit', function () {
    const src = read('functions/tctv-watch-callable.js');
    assert.ok(src.includes("db.collection('premium_entitlements').doc(uid)"));
    assert.ok(src.includes('ch22Gate.ch22CreditCheck('));
    assert.strictEqual((src.match(/presenceFresh: freshOk && stationOk && ch22Ok/g) || []).length, 2);
    assert.strictEqual((src.match(/creditOk: creditOk && ch22Ok/g) || []).length, 2);
    // Live gh-pages allowlist (enforced) replaced #507's log-only catalog check.
    assert.ok(src.includes('youtubeAllow.isAllowed(videoId)'));
    assert.ok(!src.includes('youtubeCatalog.youtubeCredit(videoId)'));
    // Never trust the users mirror for the server decision.
    assert.strictEqual(/user\.premium\s*&&\s*user\.premium\.active/.test(src), false);
});

test('server YouTube list matches the client catalog exactly', function () {
    const ids = exporter.youtubeIdsFromSource(read('timechain-tv.js'));
    const bundled = JSON.parse(read('functions/src/tctvYoutubeIds.json'));
    // Live list = client catalog + tctvYoutubeIds.extra.json (reliability ids, live generator).
    const extra = JSON.parse(read('functions/src/tctvYoutubeIds.extra.json'));
    // The live generator also picks up station ids that are 11 chars long
    // (kids-family, orange-pill). They are not video ids; allow only those.
    const stationIds = exporter.stationsFromSource(read('timechain-tv.js')).map(function (st) { return st.id; })
        .filter(function (id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id); });
    const expected = Array.from(new Set(ids.concat(extra, stationIds))).sort();
    assert.deepStrictEqual(bundled, expected);
    ids.forEach(function (id) { assert.ok(bundled.indexOf(id) !== -1, 'catalog id missing: ' + id); });
    assert.strictEqual(catalog.catalogSize(), expected.length);
    assert.ok(ids.length > 7000);
});

test('ch22 YouTube stand-ins are not in the Timechain TV catalog, so they cannot credit elsewhere', function () {
    const cat = require('../tctv-ch22-catalog.js');
    for (const e of cat.playable()) {
        if (e.youtubeId) assert.strictEqual(catalog.catalogHas(e.youtubeId), false, e.id);
    }
});

test('video list: enforce off keeps shape check and flags would-deny; enforce on refuses unknown ids', function () {
    const real = JSON.parse(read('functions/src/tctvYoutubeIds.json'))[0];
    const quiet = function () {};
    assert.strictEqual(catalog.YOUTUBE_CATALOG_ENFORCE, false);
    assert.deepStrictEqual(catalog.youtubeCredit(real, { enforce: false, log: quiet }), { creditOk: true, wouldDeny: false });
    assert.deepStrictEqual(catalog.youtubeCredit('zzzzzzzzzzz', { enforce: false, log: quiet }), { creditOk: true, wouldDeny: true });
    assert.deepStrictEqual(catalog.youtubeCredit('zzzzzzzzzzz', { enforce: true, log: quiet }), { creditOk: false, wouldDeny: true });
    assert.deepStrictEqual(catalog.youtubeCredit(real, { enforce: true, log: quiet }), { creditOk: true, wouldDeny: false });
    assert.strictEqual(catalog.youtubeCredit('short', { enforce: false, log: quiet }).creditOk, false);
    assert.strictEqual(catalog.youtubeCredit('', { enforce: true }).creditOk, false);
});

test('video list: would-deny log carries no uid', function () {
    let line = '';
    catalog.youtubeCredit('zzzzzzzzzzz', { enforce: false, log: function (m) { line = m; } });
    assert.ok(line.includes('would deny'));
    assert.strictEqual(/uid/i.test(line), false);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
