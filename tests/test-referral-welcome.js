#!/usr/bin/env node
// Referral welcome (#301 rebuild): runs the real patched lookupReferralInvite
// (functions/src/referralService.js) against an in-memory Firestore, and the
// real patched welcome code from tickets.js in a small fake browser.
// Plain node, no network, no emulator.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');

const root = path.join(__dirname, '..');
const FN = path.join(root, 'functions');
const fnRequire = Module.createRequire(path.join(FN, 'index.js'));

// ---- in-memory Firestore ----
const store = new Map();
let failReads = false;
const reads = [];
function snap(p) {
    const has = store.has(p);
    const data = has ? JSON.parse(JSON.stringify(store.get(p))) : undefined;
    return { exists: has, id: p.split('/').pop(), data: function () { return data; } };
}
function docRef(p) {
    return {
        path: p,
        get: async function () {
            reads.push(p);
            if (failReads) throw new Error('firestore unavailable');
            return snap(p);
        },
    };
}
const fakeDb = {
    collection: function (c) { return { doc: function (id) { return docRef(c + '/' + id); } }; },
    runTransaction: async function (fn) {
        return fn({
            get: async function (ref) { if (failReads) throw new Error('firestore unavailable'); return snap(ref.path); },
            set: function (ref, data) { store.set(ref.path, Object.assign({}, data)); },
        });
    },
};
const fakeAdmin = { firestore: function () { return fakeDb; }, auth: function () { return {}; } };
const adminPath = path.join(FN, 'src', 'firebaseAdmin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: fakeAdmin };

const referralService = fnRequire('./src/referralService');
const referrals = fnRequire('./src/referrals');
const rateLimitSalt = fnRequire('./src/rateLimitSalt');
rateLimitSalt.clearRateLimitSaltCache && rateLimitSalt.clearRateLimitSaltCache();

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('PASS ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }
}

const OWNER = 'OwnerUidAAAAAAAAAAAAAAAAAAAA';
const CODE = 'OwnerUid';
function seed(extra) {
    store.clear();
    failReads = false;
    reads.length = 0;
    store.set('referralCodes/' + CODE, { uid: OWNER });
    store.set('users/' + OWNER, Object.assign({ username: 'Satoshi_1' }, (extra && extra.user) || {}));
    store.set('public_profiles/' + OWNER, Object.assign({ username: 'Satoshi_1', bio: 'hi', country: 'US' }, (extra && extra.pub) || {}));
    if (extra && extra.ledger) store.set('faucet_ledger/' + OWNER, extra.ledger);
    if (extra && extra.noUser) store.delete('users/' + OWNER);
    if (extra && extra.noPub) store.delete('public_profiles/' + OWNER);
}
let ipSeq = 0;
function ctx(opts) {
    const o = opts || {};
    const ip = o.ip || ('203.0.113.' + (++ipSeq % 250 + 1) + '-' + ipSeq);
    const c = { rawRequest: { headers: { 'x-forwarded-for': ip }, socket: {} } };
    if (o.uid) c.auth = { uid: o.uid, token: { firebase: { sign_in_provider: o.anon ? 'anonymous' : 'password' } } };
    return c;
}
const GUEST = { uid: 'GuestUidBBBBBBBBBBBBBBBBBBBB', anon: true };
function onlyName(res) {
    assert.deepStrictEqual(Object.keys(res).sort(), ['name']);
}

// ---- fake browser for tickets.js ----
const tickets = fs.readFileSync(path.join(root, 'tickets.js'), 'utf8');
function extract(src, start, end) {
    const a = src.indexOf(start);
    const b = src.indexOf(end, a);
    if (a < 0 || b < 0) throw new Error('extract failed for ' + start);
    return src.slice(a, b);
}
function makeEl(tag) {
    const el = {
        tagName: tag, id: '', children: [], attrs: {}, style: {}, listeners: {}, _text: '', _htmlWrites: 0,
        classList: { _s: new Set(), contains: function (c) { return this._s.has(c); }, add: function (c) { this._s.add(c); } },
        setAttribute: function (k, v) { this.attrs[k] = String(v); },
        appendChild: function (c) { this.children.push(c); c.parentNode = this; return c; },
        addEventListener: function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
        focus: function () {},
        get parentNode() { return this._parent || null; },
        set parentNode(v) { this._parent = v; },
        removeChild: function (c) { this.children = this.children.filter(function (x) { return x !== c; }); c._parent = null; },
    };
    Object.defineProperty(el, 'textContent', { get: function () { return this._text; }, set: function (v) { this._text = String(v); } });
    Object.defineProperty(el, 'innerHTML', { get: function () { return ''; }, set: function () { this._htmlWrites++; } });
    return el;
}
function browser(opts) {
    const o = opts || {};
    const ls = Object.assign({}, o.storage || {});
    const byId = {};
    const body = makeEl('body');
    const docListeners = {};
    const doc = {
        body: body,
        getElementById: function (id) {
            if (byId[id]) return byId[id];
            const stack = body.children.slice();
            while (stack.length) {
                const e = stack.shift();
                if (e.id === id) return e;
                stack.push.apply(stack, e.children);
            }
            return null;
        },
        createElement: function (t) { return makeEl(t); },
        addEventListener: function (t, f) { (docListeners[t] = docListeners[t] || []).push(f); },
        removeEventListener: function (t, f) { docListeners[t] = (docListeners[t] || []).filter(function (x) { return x !== f; }); },
    };
    const calls = [];
    const sb = {
        console: { log: function () {} },
        window: null,
        document: doc,
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(ls, k) ? ls[k] : null; },
            setItem: function (k, v) { ls[k] = String(v); },
            removeItem: function (k) { delete ls[k]; },
        },
        setInterval: function () { return 1; },
        clearInterval: function () {},
        setTimeout: function () { return 1; },
        clearTimeout: function () {},
        URLSearchParams: URLSearchParams,
        auth: { currentUser: o.user === undefined ? { uid: 'GuestUidBBBBBBBBBBBBBBBBBBBB', isAnonymous: true } : o.user, onAuthStateChanged: function () {} },
        firebase: {
            functions: function () {
                return {
                    httpsCallable: function (n) {
                        return async function (payload) {
                            calls.push({ name: n, payload: payload });
                            if (o.fail) throw new Error('unavailable');
                            if (typeof o.reply === 'function') return { data: await o.reply(payload) };
                            return { data: o.reply === undefined ? { name: 'Satoshi_1' } : o.reply };
                        };
                    },
                };
            },
        },
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(extract(tickets, '// First referral link wins', '// ---- Award daily login ticket ----'), sb);
    const api = vm.runInContext('({ storedReferralCode: storedReferralCode, maybeShowReferralWelcome: maybeShowReferralWelcome, formatReferralWelcome: formatReferralWelcome, referralWelcomeNameOk: referralWelcomeNameOk, showReferralWelcomePopup: showReferralWelcomePopup, closeReferralWelcomePopup: closeReferralWelcomePopup })', sb);
    return { sb: sb, ls: ls, calls: calls, doc: doc, byId: byId, api: api, overlay: function () { return doc.getElementById('referralWelcomeOverlay'); } };
}
function texts(el, out) {
    out = out || [];
    if (el._text) out.push(el._text);
    el.children.forEach(function (c) { texts(c, out); });
    return out;
}
function htmlWrites(el) {
    return el._htmlWrites + el.children.reduce(function (n, c) { return n + htmlWrites(c); }, 0);
}
const stored = { btc_referral_code: CODE, btc_referral_code_at: String(Date.now()) };

(async function () {
    // ---- server: lookupReferralInvite ----
    await test('server: valid code returns only the public username (guest caller)', async () => {
        seed();
        const res = await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST));
        onlyName(res);
        assert.strictEqual(res.name, 'Satoshi_1');
        assert.ok(!reads.some(function (p) { return p.indexOf('users/') === 0 && p !== 'users/' + OWNER; }));
    });

    await test('server: valid code works for a signed-out caller', async () => {
        seed();
        const res = await referralService.lookupReferralInvite({ refCode: CODE }, ctx({}));
        assert.deepStrictEqual(res, { name: 'Satoshi_1' });
    });

    await test('server: reply never carries uid, email or other profile fields', async () => {
        seed({ user: { email: 'owner@example.invalid' }, pub: { displayName: 'Other', orangeTickets: 9 } });
        const res = await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST));
        onlyName(res);
        const json = JSON.stringify(res);
        assert.ok(json.indexOf(OWNER) === -1 && json.indexOf('@') === -1 && json.indexOf('Other') === -1);
    });

    const neutral = [];
    let lookupFailure;
    await test('server: bad, unknown, self, banned and hidden codes get one identical neutral answer', async () => {
        const cases = [];
        seed(); cases.push(['invalid format', await referralService.lookupReferralInvite({ refCode: '<bad>' }, ctx(GUEST))]);
        cases.push(['missing code', await referralService.lookupReferralInvite({}, ctx(GUEST))]);
        cases.push(['no data', await referralService.lookupReferralInvite(null, ctx(GUEST))]);
        seed(); cases.push(['unknown code', await referralService.lookupReferralInvite({ refCode: 'NoSuch99' }, ctx(GUEST))]);
        seed(); cases.push(['own code (same uid)', await referralService.lookupReferralInvite({ refCode: CODE }, ctx({ uid: OWNER }))]);
        seed(); cases.push(['own code (uid prefix)', await referralService.lookupReferralInvite({ refCode: CODE }, ctx({ uid: CODE + 'ZZZZZZZZZZZZZZZZZZZZ' }))]);
        seed({ user: { banned: true } }); cases.push(['banned user', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ user: { satsDisabled: true } }); cases.push(['sats disabled', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ user: { ban_reason: 'x' } }); cases.push(['ban reason', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ ledger: { banned: true } }); cases.push(['ledger banned', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ noUser: true }); cases.push(['deleted inviter', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ noPub: true }); cases.push(['no public profile', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ user: { mergedInto: 'SomeoneElse' } }); cases.push(['merged inviter', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ user: { usernameNeedsRepick: true } }); cases.push(['name needs repick', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ pub: { username: 'Anonymous' } }); cases.push(['anonymous name', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ pub: { username: '' } }); cases.push(['empty name', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ pub: { username: 'me@example.invalid' } }); cases.push(['email as name', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        seed({ pub: { username: '<img src=x onerror=alert(1)>' } }); cases.push(['html name', await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST))]);
        failReads = true; lookupFailure = await referralService.lookupReferralInvite({ refCode: CODE }, ctx(GUEST));
        failReads = false;
        cases.forEach(function (c) {
            onlyName(c[1]);
            assert.deepStrictEqual(c[1], { name: null }, c[0]);
            neutral.push(JSON.stringify(c[1]));
        });
        assert.strictEqual(new Set(neutral).size, 1);
        // A failed lookup is not final: it asks the client to try again later.
        assert.deepStrictEqual(lookupFailure, { name: null, retry: true });
    });

    await test('server: per-network limit returns the same neutral answer after 30 lookups an hour', async () => {
        seed();
        const ip = '198.51.100.7';
        for (let i = 0; i < 30; i++) {
            assert.deepStrictEqual(await referralService.lookupReferralInvite({ refCode: CODE }, ctx({ ip: ip })), { name: 'Satoshi_1' });
        }
        // Over the limit is not final either, so the welcome is not marked shown.
        assert.deepStrictEqual(await referralService.lookupReferralInvite({ refCode: CODE }, ctx({ ip: ip })), { name: null, retry: true });
        assert.deepStrictEqual(await referralService.lookupReferralInvite({ refCode: CODE }, ctx({ ip: '198.51.100.8' })), { name: 'Satoshi_1' });
        const rows = Array.from(store.keys()).filter(function (k) { return k.indexOf('rate_limits/refinvite_') === 0; });
        assert.ok(rows.length >= 2);
        rows.forEach(function (k) {
            assert.ok(k.indexOf('198.51.100') === -1, 'raw address stored');
            assert.ok(store.get(k).expireAt instanceof Date, 'rate row has no expireAt for cleanup');
        });
    });

    await test('server: callable is exported with App Check enforced and no secret', async () => {
        const idx = fs.readFileSync(path.join(FN, 'index.js'), 'utf8');
        const m = idx.match(/exports\.lookupReferralInvite = ([^\n]*)/);
        assert.ok(m, 'export missing');
        assert.ok(m[1].indexOf('enforceAppCheck: true') !== -1);
        assert.ok(m[1].indexOf('secrets') === -1);
        assert.ok(idx.indexOf("runtimeSa('lookupReferralInvite')") === -1);
    });

    // ---- client: tickets.js welcome ----
    await test('client: valid code shows the welcome once, with Phil\'s wording', async () => {
        const b = browser({ storage: stored });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), true);
        assert.strictEqual(b.calls.length, 1);
        assert.strictEqual(b.calls[0].name, 'lookupReferralInvite');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(b.calls[0].payload)), { refCode: CODE });
        const t = texts(b.overlay());
        assert.ok(t.indexOf('Satoshi_1 invited you to Bitcoin Quest!') !== -1, t.join(' | '));
        assert.ok(t.indexOf('Reach Maxi rank to earn 50 Orange Tickets for you and Satoshi_1.') !== -1);
        assert.ok(t.indexOf('Tickets unlock once your account is 7 days old and you\'ve been active on 3 days. Scholar exam points don\'t count.') !== -1, 'payout line missing');
        assert.strictEqual(b.ls['btc_referral_welcome_shown_' + CODE], '1');
        b.api.closeReferralWelcomePopup();
        assert.strictEqual(b.overlay(), null);
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.calls.length, 1, 'asked again after shown');
    });

    await test('client: signed-out visitor can be greeted', async () => {
        const b = browser({ storage: stored, user: null });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), true);
    });

    await test('client: neutral answer (invalid, unknown, own, banned) shows nothing and asks once', async () => {
        const b = browser({ storage: stored, reply: { name: null } });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.overlay(), null);
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.calls.length, 1);
    });

    await test('client: no stored code means no lookup', async () => {
        const b = browser({ storage: {} });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.calls.length, 0);
        const bad = browser({ storage: { btc_referral_code: '<x>', btc_referral_code_at: String(Date.now()) } });
        assert.strictEqual(await bad.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(bad.calls.length, 0);
    });

    await test('client: name with HTML is never shown and never written as HTML', async () => {
        const evil = '<img src=x onerror=alert(1)>';
        const b = browser({ storage: stored, reply: { name: evil } });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.overlay(), null);
        // Even if the check were bypassed, the popup writes text only.
        const c = browser({ storage: stored });
        c.api.showReferralWelcomePopup('Bob & "Al"');
        assert.strictEqual(c.overlay(), null, 'quote/& name should be refused by the name check');
        const d = browser({ storage: stored });
        d.api.showReferralWelcomePopup('Bob-Al_2.0');
        assert.ok(texts(d.overlay()).indexOf('Bob-Al_2.0 invited you to Bitcoin Quest!') !== -1);
        assert.strictEqual(htmlWrites(d.overlay()), 0);
        assert.ok(tickets.indexOf('.innerHTML') === -1 || extract(tickets, '// ---- One-time referral welcome', '// ---- Award daily login ticket ----').indexOf('innerHTML') === -1);
    });

    await test('client: lookup failure shows nothing, is not marked shown, and keeps the code for sign-up', async () => {
        const b = browser({ storage: stored, fail: true });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.overlay(), null);
        assert.strictEqual(b.ls['btc_referral_welcome_shown_' + CODE], undefined);
        assert.strictEqual(b.ls.btc_referral_code, CODE);
        assert.strictEqual(b.api.storedReferralCode(), CODE);
    });

    await test('client: retryable no-name answer (rate limit or server error) is not marked shown', async () => {
        const b = browser({ storage: stored, reply: { name: null, retry: true } });
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.overlay(), null);
        assert.strictEqual(b.ls['btc_referral_welcome_shown_' + CODE], undefined);
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.calls.length, 2);
    });

    await test('client: waits while another sheet (sign-up or Terms) is open', async () => {
        const b = browser({ storage: stored });
        b.doc.body.classList.add('btc-sheet-open');
        assert.strictEqual(await b.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(b.calls.length, 0);
        const c = browser({ storage: stored });
        const modal = makeEl('div'); modal.id = 'usernameModal'; modal.classList.add('open');
        c.byId.usernameModal = modal;
        assert.strictEqual(await c.api.maybeShowReferralWelcome(), false);
        assert.strictEqual(c.calls.length, 0);
    });

    await test('client: welcome code never touches referral records or attach', async () => {
        const chunk = extract(tickets, '// ---- One-time referral welcome', '// ---- Award daily login ticket ----');
        ['collection(', 'registerReferral', '_clearStoredReferral', 'attachReferral'].forEach(function (w) {
            assert.ok(chunk.indexOf(w) === -1, 'welcome uses ' + w);
        });
        assert.ok(tickets.indexOf('captureReferralCode();\n    scheduleReferralWelcome();') !== -1);
    });

    // ---- rewards unchanged ----
    await test('rewards: referral stays 50 OrangeTix each side at 2,140 activity XP after 7 days', async () => {
        assert.strictEqual(referrals.REFERRAL_TICKETS, 50);
        assert.strictEqual(referrals.MAXI_POINTS, 2140);
        assert.strictEqual(referrals.PAYOUT_MIN_AGE_MS, 7 * 24 * 60 * 60 * 1000);
        const svc = fs.readFileSync(path.join(FN, 'src', 'referralService.js'), 'utf8');
        assert.ok(svc.indexOf('const tickets = referrals.REFERRAL_TICKETS;') !== -1);
        const copy = browser({}).api.formatReferralWelcome('Alex');
        assert.strictEqual(copy.body, 'Reach Maxi rank to earn 50 Orange Tickets for you and Alex.');
        assert.strictEqual(copy.note, 'Tickets unlock once your account is 7 days old and you\'ve been active on 3 days. Scholar exam points don\'t count.');
        assert.strictEqual(referrals.MIN_ACTIVE_DAYS, 3);
        assert.ok(copy.body.indexOf(String(referrals.REFERRAL_TICKETS)) !== -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
