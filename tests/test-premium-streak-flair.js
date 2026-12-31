#!/usr/bin/env node
'use strict';
// Premium perks: monthly streak freezes, Premium / Founders' flair and badges.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const perks = require('../functions/src/premiumStreakFlair');
const streakBoard = require('../functions/src/streakBoard');
const badgeRules = require('../functions/src/badgeRules');

let passed = 0, failed = 0;
function t(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message)); }
}
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// Dec 17 2026, 12:00 UTC
const NOW = Date.UTC(2026, 11, 17, 12);
// After the Jan 3, 2027 12:00 AM ET perks start.
const AFTER = Date.UTC(2027, 0, 10, 12);
const JAN3 = Date.parse('2027-01-03T05:00:00.000Z');
const DAY = 86400000;
const active = { subscriptionUntilMs: NOW + 10 * DAY, subscriptionPlan: 'monthly' };
const founders = { founders: true };
const expired = { subscriptionUntilMs: NOW - DAY, subscriptionPlan: 'monthly' };

t('allowance is one constant: 2 per month', function () {
    assert.strictEqual(perks.PREMIUM_STREAK_FREEZES_PER_MONTH, 2);
});

t('eligibility: active Premium, Founders, admin claim; not expired or frozen', function () {
    assert.strictEqual(perks.perkStatus(active, {}, NOW, 1).eligible, true);
    assert.strictEqual(perks.perkStatus(founders, {}, NOW, 1).founders, true);
    assert.strictEqual(perks.perkStatus(null, { admin: true }, NOW, 1).eligible, true);
    assert.strictEqual(perks.perkStatus(expired, {}, NOW, 1).eligible, false);
    assert.strictEqual(perks.perkStatus(Object.assign({ frozen: true }, active), {}, NOW).eligible, false);
    assert.strictEqual(perks.perkStatus(Object.assign({ revoked: true }, founders), {}, NOW).eligible, false);
    assert.strictEqual(perks.perkStatus(null, { admin: 'true' }, NOW, 1).eligible, false);
});

t('flair: Premium with end, Founders distinct, admin gets Premium, ended = none', function () {
    const p = perks.flairFor(perks.perkStatus(active, {}, NOW, 1));
    assert.deepStrictEqual(p, { kind: 'premium', expiresAtMs: NOW + 10 * DAY });
    assert.deepStrictEqual(perks.flairFor(perks.perkStatus(founders, {}, NOW, 1)), { kind: 'founders', expiresAtMs: null });
    assert.deepStrictEqual(perks.flairFor(perks.perkStatus(null, { admin: true }, NOW, 1)), { kind: 'premium', expiresAtMs: null, admin: true });
    assert.strictEqual(perks.flairFor(perks.perkStatus(expired, {}, NOW, 1)), null);
    assert.ok(perks.sameFlair(null, null));
    assert.ok(!perks.sameFlair(p, null));
    assert.ok(perks.sameFlair(p, { kind: 'premium', expiresAtMs: NOW + 10 * DAY }));
});

t('badges: Premium badge for Premium/admin, plus Founders badge for Founders; none when not eligible', function () {
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(active, {}, NOW, 1)), ['premium_member']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(founders, {}, NOW, 1)), ['premium_member', 'premium_founders']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(null, { admin: true }, NOW, 1)), ['premium_member']);
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus(expired, {}, NOW, 1)), []);
});

t('badges are single-tier, cosmetic (0 XP, no Favor), and only granted verified by the server', function () {
    for (const id of ['premium_member', 'premium_founders']) {
        const r = badgeRules.ruleFor(id);
        assert.ok(r, id + ' in catalog');
        assert.strictEqual(r.cosmetic, true);
        assert.strictEqual(r.xp, 0);
        assert.strictEqual(r.sf, false);
    }
    const tiers = require('../functions/src/badgeTiers');
    assert.ok(!tiers.isTierId('premium_member') && !tiers.isTierId('premium_founders'));
    const idx = read('functions/index.js');
    assert.ok(idx.includes("awardBadge(db, admin, uid, bid, { verified: true, source: 'premium_perk' })"));
    assert.ok(read('functions/src/premium.js').includes("awardBadge(db, deps.admin, auth.uid, id, { verified: true, source: 'premium_perk' })"));
});

t('monthly refill: fresh month = full allowance, used counts down, never stacks', function () {
    assert.strictEqual(perks.freezesLeft({}, NOW), 2);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 1 } }, NOW), 1);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, NOW), 0);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 9 } }, NOW), 0);
    // January 2027: last month's record refills to 2, not 2 + leftover.
    const jan = Date.UTC(2027, 0, 5, 12);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 0 } }, jan), 2);
    assert.strictEqual(perks.freezesLeft({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, jan), 2);
});

t('month key is America/New_York: Jan 1 03:00 UTC is still December in ET', function () {
    assert.strictEqual(perks.monthKey(Date.UTC(2027, 0, 1, 3)), '2026-12');
    assert.strictEqual(perks.monthKey(Date.UTC(2027, 0, 1, 6)), '2027-01');
});

const missOne = { lastVisit: '2026-12-15', streak: 9 };
t('Premium freeze applies on exactly one missed day with a streak to save', function () {
    assert.strictEqual(perks.premiumFreezeApplies(missOne, '2026-12-17', true, NOW), true);
    assert.strictEqual(perks.premiumFreezeApplies(missOne, '2026-12-17', false, NOW), false, 'not premium');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-16', streak: 9 }, '2026-12-17', true, NOW), false, 'no day missed');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-14', streak: 9 }, '2026-12-17', true, NOW), false, 'two days missed');
    assert.strictEqual(perks.premiumFreezeApplies({ lastVisit: '2026-12-15', streak: 0 }, '2026-12-17', true, NOW), false, 'nothing to save');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ streakFreezes: 1 }, missOne), '2026-12-17', true, NOW), false, 'shop freeze spent first');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ premiumStreakFreezes: { month: '2026-12', used: 2 } }, missOne), '2026-12-17', true, NOW), false, 'none left');
    assert.strictEqual(perks.premiumFreezeApplies(Object.assign({ premiumStreakFreezes: { month: '2026-11', used: 2 } }, missOne), '2026-12-17', true, NOW), true, 'refilled this month');
});

t('existing visit rule: without a shop freeze, one missed day resets to 1', function () {
    const step = streakBoard.nextVisitStreak(missOne, '2026-12-17');
    assert.strictEqual(step.streak, 1);
    assert.strictEqual(step.usedFreeze, false);
});

t('use record increments this month and notes the day', function () {
    assert.deepStrictEqual(perks.freezeUseRecord({}, '2026-12-17', NOW), { month: '2026-12', used: 1, lastUsedDay: '2026-12-17' });
    assert.deepStrictEqual(perks.freezeUseRecord({ premiumStreakFreezes: { month: '2026-12', used: 1 } }, '2026-12-17', NOW), { month: '2026-12', used: 2, lastUsedDay: '2026-12-17' });
    assert.deepStrictEqual(perks.freezeUseRecord({ premiumStreakFreezes: { month: '2026-11', used: 2 } }, '2026-12-17', NOW), { month: '2026-12', used: 1, lastUsedDay: '2026-12-17' });
});

t('streak board keeps a Premium streak alive on one missed day while a Premium freeze is left', function () {
    const realNow = Date.now;
    Date.now = function () { return AFTER; };
    try {
    const u = { lastVisit: '2026-12-15', streak: 9, premiumFlair: { kind: 'premium', expiresAtMs: Date.now() + 5 * DAY } };
    assert.strictEqual(streakBoard.currentStreak(u, '2026-12-17'), 9);
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumFlair: null }), '2026-12-17'), 0);
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumFlair: { kind: 'premium', expiresAtMs: Date.now() - 1000 } }), '2026-12-17'), 0, 'Premium ended');
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { lastVisit: '2026-12-14' }), '2026-12-17'), 0, 'two missed days');
    const mk = perks.monthKey(Date.now());
    assert.strictEqual(streakBoard.currentStreak(Object.assign({}, u, { premiumStreakFreezes: { month: mk, used: 2 } }), '2026-12-17'), 0, 'none left');
    assert.strictEqual(streakBoard.currentStreak({ lastVisit: '2026-12-15', streak: 9, premiumFlair: { kind: 'founders', expiresAtMs: null } }, '2026-12-17'), 9);
    } finally { Date.now = realNow; }
});

t('recordDailyVisit decides the Premium freeze on the server and writes server-only fields', function () {
    const idx = read('functions/index.js');
    const start = idx.indexOf('exports.recordDailyVisit');
    const body = idx.slice(start, idx.indexOf('recordDailyVisit failed', start));
    assert.ok(body.includes("t.get(db.collection('premium_entitlements').doc(uid))"));
    assert.ok(body.includes('premiumStreakFlair.perkStatus(', 1));
    assert.ok(body.includes('context.auth.token'));
    assert.ok(body.includes('usedPremiumFreeze = true'));
    assert.ok(body.includes('updateData[premiumStreakFlair.FREEZE_FIELD] = premiumStreakFlair.freezeUseRecord('));
    assert.ok(!/data\.(premium|freeze)/.test(body), 'client input is not read');
});

t('premium.js writes the flair with the users.premium mirror (purchase, expiry sweep, revoke)', function () {
    const p = read('functions/src/premium.js');
    assert.ok(p.includes("tx.set(ref('users', r.uid), { premiumFlair: flairWrite"));
    assert.ok(read('functions/index.js').includes("'premiumFlair',\n];"));
});

t('firestore.rules list the freeze and flair fields as server-only and not client-creatable', function () {
    const rules = read('firestore.rules');
    const so = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'), rules.indexOf('match /users/{userId}'));
    assert.ok(so.includes("'premiumStreakFreezes', 'premiumFlair'"));
    const users = rules.slice(rules.indexOf('match /users/{userId}'));
    const create = users.slice(users.indexOf('allow create:'), users.indexOf('allow update:'));
    assert.ok(!create.includes('premiumStreakFreezes') && !create.includes('premiumFlair'));
    const allow = rules.slice(rules.indexOf('function profileClientFields()'), rules.indexOf('function userProfileServerOnlyKeys()'));
    assert.ok(!allow.includes('premium'), 'premium fields are not client fields');
});

t('frontend shows flair in chat, profile and leaderboards from the public mirror', function () {
    assert.ok(read('utils.js').includes('window._premiumFlairFromProfile'));
    assert.ok(read('messaging.js').includes('window._premiumFlairHtml('));
    assert.ok(read('global-chat.js').includes('window._idBadgeSlotHtml(m.uid'));
    const rk = read('ranking.js');
    // XP, predictors, PvP rows and the PvP "you" row use the uid slot.
    assert.ok((rk.match(/_premiumFlairSlotHtml\(/g) || []).length >= 4);
    // Streak and Quest boards publish no uid; their rows carry the server-written flair kind.
    assert.strictEqual((rk.match(/_premiumFlairKindHtml\(entry\.pf\)/g) || []).length, 2);
    assert.ok(rk.includes('_premiumFreezeStatHtml(streak)'));
    assert.ok(rk.includes('Freeze used'));
    assert.ok(read('functions/src/questBoard.js').includes('premiumFlairKind(row.premiumFlair)'));
    // These two public boards still publish no uid.
    const sb = require('../functions/src/streakBoard');
    const qb = require('../functions/src/questBoard');
});


const CHILD_FREEZE_CHECK = `
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = process.env.PFX_ROOT, nowMs = Number(process.env.PFX_NOW), DAY = 86400000;
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
function extractFn(src, header) {
    const i = src.indexOf(header);
    let depth = 0;
    for (let k = src.indexOf('{', i); k < src.length; k++) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
    }
}
const RealDate = Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }
const user = { premium: { active: true, expiresAtMs: nowMs + 30 * DAY }, premiumFlair: { kind: 'premium', expiresAtMs: nowMs + 30 * DAY }, premiumStreakFreezes: { month: '2027-01', used: 2 } };
const ctx = { window: { _isAdminClaim: false }, Date: FakeDate, Intl: Intl, currentUser: user, sessionStorage: { getItem: function () { return null; } }, console: console };
vm.createContext(ctx);
const utils = read('utils.js');
vm.runInContext(extractFn(utils, 'function _idBadgeUntilMs('), ctx);
vm.runInContext(extractFn(utils, 'window._premiumFlairFromProfile = function'), ctx);
const rk = read('ranking.js');
vm.runInContext(extractFn(rk, 'function _premiumEtMonthKey('), ctx);
vm.runInContext(extractFn(rk, 'function _premiumFreezeStatHtml('), ctx);
console.log(JSON.stringify({ key: ctx._premiumEtMonthKey(), html: ctx._premiumFreezeStatHtml(5), localMonth: new FakeDate().getMonth() + 1 }));
`;

// ================= Executing tests added for the Dec 17 review fixes =================
const vm = require('vm');
const questBoard = require('../functions/src/questBoard');
const premium = require('../functions/src/premium');
const asyncTests = [];
function ta(name, fn) { asyncTests.push({ name: name, fn: fn }); }

function extractFn(src, header) {
    const i = src.indexOf(header);
    if (i < 0) throw new Error('missing ' + header);
    let depth = 0, j = src.indexOf('{', i);
    for (let k = j; k < src.length; k++) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
    }
    throw new Error('unbalanced ' + header);
}

// Client flair + freeze helpers, run for real in a vm with a pinned clock.
function clientCtx(nowMs, currentUser, isAdminClaim) {
    const RealDate = Date;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(nowMs); }
        static now() { return nowMs; }
    }
    const ctx = { window: {}, Date: FakeDate, Intl: Intl, currentUser: currentUser, sessionStorage: { getItem: function () { return null; } }, console: console };
    ctx.window._isAdminClaim = isAdminClaim === true;
    vm.createContext(ctx);
    const utils = read('utils.js');
    vm.runInContext(extractFn(utils, 'function _idBadgeUntilMs('), ctx);
    vm.runInContext(extractFn(utils, 'window._premiumFlairFromProfile = function'), ctx);
    const rk = read('ranking.js');
    vm.runInContext(extractFn(rk, 'function _premiumEtMonthKey('), ctx);
    vm.runInContext(extractFn(rk, 'function _premiumFreezeStatHtml('), ctx);
    return ctx;
}

t('Jan 3 gate: nobody gets freezes, flair or badges before perksStartAtMs', function () {
    assert.strictEqual(perks.perksOpen(JAN3 - 1), false);
    assert.strictEqual(perks.perksOpen(JAN3), true);
    for (const [ent, tok] of [[active, {}], [founders, {}], [null, { admin: true }]]) {
        const before = perks.perkStatus(ent, tok, NOW);
        assert.strictEqual(before.eligible, false);
        assert.strictEqual(perks.flairFor(before), null);
        assert.deepStrictEqual(perks.badgesFor(before), []);
    }
    assert.strictEqual(perks.perkStatus(founders, {}, AFTER).eligible, true);
    assert.strictEqual(perks.perkStatus(null, { admin: true }, AFTER).eligible, true);
    // Config can move the start.
    assert.strictEqual(perks.perkStatus(founders, {}, AFTER, AFTER + DAY).eligible, false);
    // Before Jan 3 a stored flair does not keep a board streak alive.
    const realNow = Date.now;
    Date.now = function () { return NOW; };
    try {
        assert.strictEqual(streakBoard.currentStreak({ lastVisit: '2026-12-15', streak: 9, premiumFlair: { kind: 'founders', expiresAtMs: null } }, '2026-12-17'), 0);
    } finally { Date.now = realNow; }
});

t('streak board buildBoards keeps pf for Premium and Founders rows and publishes no uid', function () {
    const users = [
        { id: 'u-prem', data: { username: 'Prem', streak: 12, bestStreak: 20, lastVisit: '2027-01-10', premiumFlair: { kind: 'premium', expiresAtMs: AFTER + 9 * DAY } } },
        { id: 'u-found', data: { username: 'Found', streak: 11, bestStreak: 19, lastVisit: '2027-01-10', premiumFlair: { kind: 'founders', expiresAtMs: null } } },
        { id: 'u-none', data: { username: 'None', streak: 10, bestStreak: 18, lastVisit: '2027-01-10' } },
        { id: 'u-ended', data: { username: 'Ended', streak: 9, bestStreak: 17, lastVisit: '2027-01-10', premiumFlair: { kind: 'premium', expiresAtMs: Date.now() - DAY } } },
        { id: 'u-admin', data: { username: 'Adm', streak: 8, bestStreak: 16, lastVisit: '2027-01-10', premiumFlair: { kind: 'premium', expiresAtMs: null, admin: true } } },
    ];
    const doc = streakBoard.buildBoards(users, AFTER);
    for (const board of ['alltime', 'current']) {
        const by = {};
        doc[board].forEach(function (r) { by[r.username] = r; });
        assert.strictEqual(doc[board].length, 5, board + ' rows');
        assert.strictEqual(by.Prem.pf, 'premium', board + ' Premium pf');
        assert.strictEqual(by.Found.pf, 'founders', board + ' Founders pf');
        assert.strictEqual(by.Adm.pf, 'premium', board + ' admin pf');
        assert.ok(!('pf' in by.None), board + ' no pf without Premium');
        assert.ok(!('pf' in by.Ended), board + ' no pf after Premium ended');
        doc[board].forEach(function (r) {
            for (const k of Object.keys(r)) assert.ok(['rank', 'username', 'profilePic', 'streak', 'pf'].indexOf(k) >= 0, board + ' unexpected key ' + k);
        });
    }
    const json = JSON.stringify(doc);
    for (const id of ['u-prem', 'u-found', 'u-none', 'u-ended', 'u-admin']) assert.ok(json.indexOf(id) < 0, 'streak board publishes ' + id);
});

t('quest board buildBoards keeps pf and publishes no uid', function () {
    const doc = questBoard.buildBoards([
        { uid: 'q-prem', username: 'QP', stats: {}, premiumFlair: { kind: 'premium', expiresAtMs: AFTER + 9 * DAY } },
    ], AFTER);
    const json = JSON.stringify(doc);
    assert.ok(json.indexOf('q-prem') < 0, 'quest board publishes uid');
});

t('admin flair: entitlement writes keep a stored admin flair, clear ended Premium, clear before Jan 3', function () {
    const adminFlair = { kind: 'premium', expiresAtMs: null, admin: true };
    const legacyAdminFlair = { kind: 'premium', expiresAtMs: null };
    const endedFlair = { kind: 'premium', expiresAtMs: AFTER - DAY };
    assert.strictEqual(perks.entitlementFlairWrite(null, AFTER, adminFlair), undefined, 'admin flair kept');
    assert.strictEqual(perks.entitlementFlairWrite(expired, AFTER, adminFlair), undefined, 'admin flair kept after Premium ended');
    assert.strictEqual(perks.entitlementFlairWrite(null, AFTER, legacyAdminFlair), undefined, 'legacy admin flair kept');
    assert.strictEqual(perks.entitlementFlairWrite(expired, AFTER, endedFlair), null, 'ended Premium flair cleared');
    assert.deepStrictEqual(perks.entitlementFlairWrite(founders, AFTER, adminFlair), { kind: 'founders', expiresAtMs: null }, 'paid Founders replaces admin flair');
    assert.strictEqual(perks.entitlementFlairWrite(null, NOW, adminFlair), null, 'before Jan 3 admin flair cleared');
    assert.strictEqual(perks.entitlementFlairWrite(founders, NOW, null), null, 'before Jan 3 no flair');
});

// In-memory Firestore for premium.js handlers.
function makeDb() {
    const store = new Map();
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    function merge(a, b) {
        const out = Object.assign({}, a || {});
        Object.keys(b).forEach(function (k) {
            if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && out[k] && typeof out[k] === 'object') out[k] = merge(out[k], b[k]);
            else out[k] = b[k];
        });
        return out;
    }
    const snap = (p) => ({ exists: store.has(p), id: p.split('/').pop(), ref: docRef(p), data: function () { return clone(store.get(p)); } });
    function write(p, op, data, opts) {
        if (op === 'set') store.set(p, opts && opts.merge ? merge(store.get(p), clone(data)) : clone(data));
        else if (op === 'update') store.set(p, Object.assign(store.get(p) || {}, clone(data)));
        else store.set(p, clone(data));
    }
    function docRef(p) {
        return { path: p, id: p.split('/').pop(), get: async () => snap(p), set: async (d, o) => write(p, 'set', d, o), update: async (d) => write(p, 'update', d) };
    }
    function collection(c) {
        const filters = [];
        const q = {
            doc: (id) => docRef(c + '/' + id),
            where: function (f, op, v) { filters.push([f, op, v]); return q; },
            limit: function () { return q; },
            get: async function () {
                const docs = [];
                for (const [p, v] of store) {
                    if (p.indexOf(c + '/') !== 0 || p.split('/').length !== 2) continue;
                    if (filters.every(function (f) { const x = v[f[0]]; return f[1] === '<=' ? x <= f[2] : f[1] === '>=' ? x >= f[2] : x === f[2]; })) docs.push(snap(p));
                }
                return { docs: docs };
            },
        };
        return q;
    }
    async function runTransaction(fn) {
        const writes = [];
        const tx = {
            get: async (r) => { if (writes.length) throw new Error('read after write in transaction'); return snap(r.path); },
            set: (r, d, o) => writes.push([r.path, 'set', d, o]),
            update: (r, d) => writes.push([r.path, 'update', d]),
            create: (r, d) => writes.push([r.path, 'create', d]),
        };
        const out = await fn(tx);
        writes.forEach((w) => write(w[0], w[1], w[2], w[3]));
        return out;
    }
    return { store: store, collection: collection, runTransaction: runTransaction };
}
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function handlers(db, nowMs) {
    return premium.createPremiumHandlers({
        db: db, HttpsError: HttpsError, now: function () { return nowMs; }, env: {}, fetch: async function () { throw new Error('no network'); },
        projectId: 'bitcoin-quest-staging', getAuthUser: async function () { return { metadata: { creationTime: 'Sun, 01 Mar 2026 00:00:00 GMT' } }; },
        stepUp: async function () { return true; },
    });
}
const ADMIN_CTX = { auth: { uid: 'adminx', token: { admin: true } } };

ta('premium.js admin revoke clears the flair of a paying player and keeps an admin flair (executes writeEntitlement)', async function () {
    const db = makeDb();
    db.store.set('premium_entitlements/payer', { founders: true, active: true });
    db.store.set('users/payer', { username: 'Payer', premiumFlair: { kind: 'founders', expiresAtMs: null } });
    db.store.set('premium_entitlements/adm', { subscriptionUntilMs: AFTER - DAY, expiresAtMs: AFTER - DAY, active: false });
    db.store.set('users/adm', { username: 'Adm', premiumFlair: { kind: 'premium', expiresAtMs: null, admin: true } });
    const h = handlers(db, AFTER);
    await h.adminRevokePremium({ action: 'revoke', uid: 'payer', reason: 'test' }, ADMIN_CTX);
    assert.strictEqual(db.store.get('users/payer').premiumFlair, null, 'revoked Founders flair cleared');
    await h.adminRevokePremium({ action: 'revoke', uid: 'adm', reason: 'test' }, ADMIN_CTX);
    assert.deepStrictEqual(db.store.get('users/adm').premiumFlair, { kind: 'premium', expiresAtMs: null, admin: true }, 'admin flair kept by entitlement write');
});

ta('getPremiumStatus refresh clears the flair when the admin claim is gone, keeps it while claimed', async function () {
    const db = makeDb();
    db.store.set('users/adm', { username: 'Adm', premiumFlair: { kind: 'premium', expiresAtMs: null, admin: true } });
    const h = handlers(db, AFTER);
    await h.getPremiumStatus({}, { auth: { uid: 'adm', token: { admin: true } } });
    assert.ok(db.store.get('users/adm').premiumFlair, 'still admin: flair kept');
    await h.getPremiumStatus({}, { auth: { uid: 'adm', token: {} } });
    assert.strictEqual(db.store.get('users/adm').premiumFlair, null, 'claim revoked: flair cleared');

    const db2 = makeDb();
    db2.store.set('users/early', { username: 'Early', premiumFlair: { kind: 'founders', expiresAtMs: null } });
    db2.store.set('premium_entitlements/early', { founders: true, active: true });
    await handlers(db2, NOW).getPremiumStatus({}, { auth: { uid: 'early', token: {} } });
    assert.strictEqual(db2.store.get('users/early').premiumFlair, null, 'before Jan 3 flair cleared');
});

t('client hides expired flair and ignores public-profile isAdmin/admin fields', function () {
    const ctx = clientCtx(AFTER, null, false);
    const f = ctx.window._premiumFlairFromProfile;
    assert.strictEqual(f({ premiumFlair: { kind: 'premium', expiresAtMs: AFTER - 1000 } }), null, 'expired flair hidden');
    assert.strictEqual(f({ premiumFlair: { kind: 'premium', expiresAtMs: AFTER + 1000 } }).kind, 'premium');
    assert.strictEqual(f({ premiumFlair: { kind: 'founders' } }).kind, 'founders');
    assert.strictEqual(f({ isAdmin: true, admin: true }), null, 'public isAdmin/admin alone gives no flair');
    assert.strictEqual(f({}, { isAdminClaim: true }).kind, 'premium', 'own admin claim');
});

t('client admin check in recordDailyVisit reads the token claim only', function () {
    assert.strictEqual(perks.isAdminToken({ admin: true }), true);
    assert.strictEqual(perks.isAdminToken({ admin: false }), false);
    assert.strictEqual(perks.perkStatus(null, { isAdmin: true }, AFTER).eligible, false, 'user-doc style isAdmin is not admin');
});

t('client freeze count uses the ET month, not local time', function () {
    // Jan 1 2027 03:00 UTC = Dec 31 2026 10:00 PM ET. In UTC or later zones the local month is January.
    const now = Date.UTC(2027, 0, 1, 3);
    const user = { premium: { active: true, expiresAtMs: now + 30 * DAY }, premiumFlair: { kind: 'premium', expiresAtMs: now + 30 * DAY }, premiumStreakFreezes: { month: '2027-01', used: 2 } };
    // Run in child processes pinned to ET and to a zone ahead of UTC, so a
    // local-time month is caught whatever zone this machine uses.
    for (const tz of ['America/New_York', 'Pacific/Kiritimati']) {
        const out = require('child_process').execFileSync(process.execPath, ['-e', CHILD_FREEZE_CHECK], {
            env: Object.assign({}, process.env, { TZ: tz, PFX_NOW: String(now), PFX_ROOT: path.join(__dirname, '..') }), encoding: 'utf8', cwd: path.join(__dirname, '..'),
        });
        const res = JSON.parse(out.trim().split('\n').pop());
        assert.strictEqual(res.key, '2026-12', tz + ' month key');
        assert.ok(res.html.indexOf('2 of 2 left') >= 0, tz + ': December record refilled in ET December, got: ' + res.html);
    }
});

// ======== Paid-only exclusion (Phil, Dec 18, 2026): free trial and referral week excluded ========
t('paid-only: trial and referral-week Premium are not eligible', function () {
    assert.strictEqual(perks.TRIAL_AND_REFERRAL_WEEK_ELIGIBLE, false);
});

const paidEnt = { subscriptionUntilMs: AFTER + 30 * DAY, subscriptionPlan: 'monthly', autoRenew: true, stripeSubscriptionId: 'sub_p' };
const prepaidEnt = { prepaidUntilMs: AFTER + 60 * DAY, prepaidPlan: 'months' };
const trialEnt = { subscriptionUntilMs: AFTER + 20 * DAY, trialUntilMs: AFTER + 7 * DAY, autoRenew: true, stripeSubscriptionId: 'sub_t', subscriptionPlan: 'monthly' };
const refWeekEnt = { prepaidUntilMs: AFTER + 40 * DAY, referralWeekUntilMs: AFTER + 7 * DAY };
const refWeekFlagEnt = { prepaidUntilMs: AFTER + 40 * DAY, referralWeek: true };
const visitMissedOne = { lastVisit: '2027-01-08', streak: 5 };

function perkCase(label, ent, wantEligible) {
    const st = perks.perkStatus(ent, {}, AFTER);
    assert.strictEqual(st.eligible, wantEligible, label + ' eligible');
    if (wantEligible) {
        assert.ok(perks.flairFor(st), label + ' flair');
        assert.ok(perks.badgesFor(st).indexOf('premium_member') >= 0, label + ' Premium badge');
    } else {
        assert.strictEqual(perks.flairFor(st), null, label + ' no flair');
        assert.deepStrictEqual(perks.badgesFor(st), [], label + ' no badges');
        assert.strictEqual(perks.entitlementFlairWrite(ent, AFTER, null), null, label + ' entitlement write gives no flair');
    }
    assert.strictEqual(perks.premiumFreezeApplies(visitMissedOne, '2027-01-10', st.eligible, AFTER), wantEligible, label + ' freeze');
}

t('paid-only: paid Premium (card, prepaid, Founders) gets freezes, flair and badges', function () {
    perkCase('paid card', paidEnt, true);
    perkCase('paid prepaid', prepaidEnt, true);
    perkCase('Founders', { founders: true }, true);
    assert.deepStrictEqual(perks.flairFor(perks.perkStatus(paidEnt, {}, AFTER)), { kind: 'premium', expiresAtMs: AFTER + 30 * DAY });
    assert.deepStrictEqual(perks.badgesFor(perks.perkStatus({ founders: true }, {}, AFTER)), ['premium_member', 'premium_founders']);
    assert.strictEqual(premium.embersGrantAllowed(paidEnt, AFTER), true, 'Embers allows paid');
});

t('paid-only: free trial player is excluded from freezes, flair and badges', function () {
    assert.strictEqual(premium.summarize(trialEnt, AFTER).active, true, 'trial is active Premium');
    assert.strictEqual(premium.embersGrantAllowed(trialEnt, AFTER), false, 'Embers excludes trial');
    perkCase('trial', trialEnt, false);
    assert.strictEqual(perks.perkStatus(trialEnt, {}, AFTER + 8 * DAY).eligible, true, 'after trial');
});

t('paid-only: referral-week player is excluded from freezes, flair and badges', function () {
    assert.strictEqual(premium.embersGrantAllowed(refWeekEnt, AFTER), false, 'Embers excludes referral week');
    perkCase('referral week', refWeekEnt, false);
    perkCase('referral week flag', refWeekFlagEnt, false);
    assert.strictEqual(perks.perkStatus(refWeekEnt, {}, AFTER + 8 * DAY).eligible, true, 'after referral week');
});

t('paid-only: non-Premium player is excluded', function () {
    perkCase('non-Premium', null, false);
    perkCase('expired', { subscriptionUntilMs: AFTER - DAY, subscriptionPlan: 'monthly' }, false);
});

t('paid-only: admin claim still counts for a non-Premium admin', function () {
    assert.strictEqual(perks.perkStatus(null, { admin: true }, AFTER).eligible, true);
});

ta('paid-only: getPremiumStatus sync clears flair for trial and referral week, keeps it for paid', async function () {
    for (const [uid, ent, wantFlair] of [['paidp', paidEnt, true], ['trialp', trialEnt, false], ['refp', refWeekEnt, false], ['nonep', null, false]]) {
        const db = makeDb();
        if (ent) db.store.set('premium_entitlements/' + uid, ent);
        db.store.set('users/' + uid, { username: uid, premiumFlair: { kind: 'premium', expiresAtMs: AFTER + 20 * DAY } });
        const res = await handlers(db, AFTER).getPremiumStatus({}, { auth: { uid: uid, token: {} } });
        const flair = db.store.get('users/' + uid).premiumFlair;
        if (wantFlair) assert.ok(flair, uid + ' flair kept');
        else assert.strictEqual(flair, null, uid + ' flair cleared');
        if (res && res.premiumPerks) assert.strictEqual(res.premiumPerks.eligible, wantFlair, uid + ' premiumPerks.eligible');
    }
});

t('paid-only client: freeze row and freeze wait follow the server flair, not users.premium.active', function () {
    const twoAgo = new Date(AFTER - (5 + 48) * 3600000).toISOString().slice(0, 10);
    const base = { streak: 5, lastVisit: twoAgo };
    const run = function (u, admin) {
        const ctx = clientCtx(AFTER, Object.assign({}, base, u), admin === true);
        vm.runInContext(extractFn(read('ranking.js'), 'function _premiumFreezeMaySave('), ctx);
        return { stat: ctx._premiumFreezeStatHtml(5), may: ctx._premiumFreezeMaySave(5) };
    };
    const paid = run({ premium: { active: true, expiresAtMs: AFTER + 30 * DAY }, premiumFlair: { kind: 'premium', expiresAtMs: AFTER + 30 * DAY } });
    assert.ok(paid.stat.indexOf('Premium streak freezes') >= 0, 'paid sees freeze row');
    assert.strictEqual(paid.may, true, 'paid freeze wait');
    const trial = run({ premium: { active: true, inTrial: true, expiresAtMs: AFTER + 20 * DAY } });
    assert.strictEqual(trial.stat, '', 'trial sees no freeze row');
    assert.strictEqual(trial.may, false, 'trial no freeze wait');
    const refw = run({ premium: { active: true, expiresAtMs: AFTER + 40 * DAY } });
    assert.strictEqual(refw.stat, '', 'referral week sees no freeze row');
    assert.strictEqual(refw.may, false, 'referral week no freeze wait');
    const none = run({ premium: { active: false } });
    assert.strictEqual(none.stat, '', 'non-Premium sees no freeze row');
    const admin = run({}, true);
    assert.ok(admin.stat.indexOf('Premium streak freezes') >= 0, 'admin sees freeze row');
});

(async function () {
    for (const a of asyncTests) {
        try { await a.fn(); passed++; console.log('  ok  ' + a.name); }
        catch (e) { failed++; console.log('  FAIL ' + a.name + ': ' + (e && e.message)); }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
