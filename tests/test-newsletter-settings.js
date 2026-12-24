#!/usr/bin/env node
'use strict';
// Settings newsletter Subscribe / Turn off (Scholar > The Weekly Signal, and the old Signal tab).
// Loads the real newsletter functions and showSettingsPage branches from ranking.js into a stub page.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('  ok  ' + name); passed++; }
    catch (e) { console.log('  FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function slice(startMark, endMark) {
    const a = src.indexOf(startMark);
    assert.ok(a >= 0, 'missing ' + startMark);
    const b = src.indexOf(endMark, a);
    assert.ok(b > a, 'missing end ' + endMark);
    return src.slice(a, b);
}

// Minimal DOM for the bits the newsletter code touches.
function makeDom() {
    const buttons = [];
    return {
        buttons,
        document: {
            getElementById(id) {
                if (id === 'signalPanel') return this._panel || (this._panel = { style: { display: 'none' } });
                return null;
            },
            querySelectorAll(sel) {
                if (/newsletterOnBtn/.test(sel)) return buttons;
                return [];
            },
        },
    };
}

function makeCtx(opts) {
    opts = opts || {};
    const writes = [];
    const dom = makeDom();
    const store = { doc: Object.assign({}, opts.profile || {}) };
    const ctx = {
        console: { log() {} },
        document: dom.document,
        window: {},
        Date,
        setTimeout,
        clearTimeout,
        Promise,
        settingsTab: opts.tab || 'scholar',
        currentUser: opts.profile === null ? null : Object.assign({ uid: 'u1' }, opts.profile || {}),
        auth: { currentUser: opts.auth === null ? null : Object.assign({ uid: 'u1', isAnonymous: false, email: 'player@example.com' }, opts.auth || {}) },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => ({ __serverTimestamp: true }) } } },
        renders: [],
    };
    ctx.db = {
        collection() {
            return {
                doc(uid) {
                    return {
                        async update(patch) {
                            if (opts.failWith) { const e = new Error(opts.failWith.msg || 'fail'); e.code = opts.failWith.code; throw e; }
                            if (opts.delay) await new Promise(r => setTimeout(r, opts.delay));
                            if (opts.missingDoc && !store.created) { const e = new Error('No document to update'); e.code = 'not-found'; throw e; }
                            writes.push({ uid, op: 'update', patch });
                            Object.assign(store.doc, patch);
                        },
                        async set(patch, o) {
                            writes.push({ uid, op: 'set', patch, merge: o && o.merge });
                            store.created = true;
                            Object.assign(store.doc, patch);
                        },
                    };
                },
            };
        },
    };
    vm.createContext(ctx);
    const fns = slice('// ---- The Signal newsletter choice', 'function showSettingsPage(tab) {');
    vm.runInContext(fns, ctx);
    // showSettingsPage stub records the tab and renders the newsletter box for it.
    ctx.showSettingsPage = function (tab) { ctx.settingsTab = tab; ctx.renders.push({ tab, html: ctx.newsletterBoxHtml(tab) }); };
    ctx.window.setNewsletterChoice = ctx.setNewsletterChoice;
    ctx.writes = writes;
    ctx.store = store;
    ctx.html = (tab) => ctx.newsletterBoxHtml(tab || ctx.settingsTab);
    return ctx;
}

(async function () {
    await test('source: no button still calls the removed optInNewsletter', () => {
        assert.ok(!/typeof optInNewsletter/.test(src), 'optInNewsletter call still present');
        assert.ok(src.includes("newsletterBoxHtml('scholar')"));
        assert.ok(src.includes("newsletterBoxHtml('signal')"));
    });

    await test('signed-in with email, not opted in: Subscribe button, nothing saved on render', () => {
        for (const tab of ['scholar', 'signal']) {
            const c = makeCtx({ tab });
            assert.strictEqual(c.newsletterState(), 'out');
            const h = c.html(tab);
            assert.ok(/setNewsletterChoice\(true/.test(h), h);
            assert.ok(!/Turn off/.test(h));
            assert.strictEqual(c.writes.length, 0);
        }
    });

    await test('Subscribe saves own choice true with server time, then shows success and Turn off', async () => {
        const c = makeCtx();
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 1);
        assert.strictEqual(c.writes[0].uid, 'u1');
        assert.strictEqual(c.writes[0].patch.newsletterOptIn, true);
        assert.deepStrictEqual(c.writes[0].patch.newsletterOptInDate, { __serverTimestamp: true });
        assert.strictEqual(Object.keys(c.writes[0].patch).length, 2);
        const last = c.renders[c.renders.length - 1].html;
        assert.ok(/Saved\. You chose to get The Signal by email\./.test(last), last);
        assert.ok(/Turn off/.test(last));
        assert.strictEqual(c.currentUser.newsletterOptIn, true);
    });

    await test('success is not shown before the save finishes', async () => {
        const c = makeCtx({ delay: 40 });
        const p = c.setNewsletterChoice(true, 'scholar');
        await new Promise(r => setTimeout(r, 10));
        assert.strictEqual(c.renders.length, 0);
        assert.ok(!/Saved/.test(c.html()));
        await p;
        assert.strictEqual(c.renders.length, 1);
    });

    await test('save fails: error shown, state unchanged, no success', async () => {
        const c = makeCtx({ failWith: { code: 'unavailable', msg: 'offline' } });
        await c.setNewsletterChoice(true, 'signal');
        assert.strictEqual(c.writes.length, 0);
        assert.ok(!c.currentUser.newsletterOptIn);
        const last = c.renders[c.renders.length - 1].html;
        assert.ok(/Could not save your choice\. Nothing was changed\./.test(last), last);
        assert.ok(!/Saved/.test(last));
        assert.ok(/setNewsletterChoice\(true/.test(last));
    });

    await test('double tap while saving writes once', async () => {
        const c = makeCtx({ delay: 30 });
        await Promise.all([c.setNewsletterChoice(true, 'scholar'), c.setNewsletterChoice(true, 'scholar'), c.setNewsletterChoice(true, 'scholar')]);
        assert.strictEqual(c.writes.length, 1);
    });

    await test('opted in: shows choice saved and Turn off; Turn off saves false with time', async () => {
        const c = makeCtx({ profile: { newsletterOptIn: true } });
        assert.strictEqual(c.newsletterState(), 'in');
        assert.ok(/Turn off/.test(c.html()));
        await c.setNewsletterChoice(false, 'scholar');
        assert.strictEqual(c.writes.length, 1);
        assert.strictEqual(c.writes[0].patch.newsletterOptIn, false);
        assert.deepStrictEqual(c.writes[0].patch.newsletterOptInDate, { __serverTimestamp: true });
        const last = c.renders[c.renders.length - 1].html;
        assert.ok(/Saved\. You turned off The Signal by email\./.test(last), last);
        assert.ok(/setNewsletterChoice\(true/.test(last));
    });

    await test('reload: state comes from the saved profile field', () => {
        assert.strictEqual(makeCtx({ profile: { newsletterOptIn: true } }).newsletterState(), 'in');
        assert.strictEqual(makeCtx({ profile: { newsletterOptIn: false } }).newsletterState(), 'out');
        assert.strictEqual(makeCtx({ profile: {} }).newsletterState(), 'out');
        // odd legacy values are not treated as opted in
        assert.strictEqual(makeCtx({ profile: { newsletterOptIn: 'yes' } }).newsletterState(), 'out');
    });

    await test('no email on the account: says so, points to Account settings, saves nothing', async () => {
        const c = makeCtx({ auth: { email: null } });
        assert.strictEqual(c.newsletterState(), 'noemail');
        const h = c.html();
        assert.ok(/no email address/.test(h), h);
        assert.ok(/Add an email in Account settings/.test(h));
        assert.ok(!/setNewsletterChoice\(true/.test(h));
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 0);
    });

    await test('opted-in account that lost its email can still turn off', async () => {
        const c = makeCtx({ auth: { email: null }, profile: { newsletterOptIn: true } });
        assert.strictEqual(c.newsletterState(), 'in');
        await c.setNewsletterChoice(false, 'scholar');
        assert.strictEqual(c.writes.length, 1);
        assert.strictEqual(c.writes[0].patch.newsletterOptIn, false);
    });

    await test('guest: no Subscribe button, direct call saves nothing', async () => {
        const c = makeCtx({ auth: { isAnonymous: true, email: null } });
        assert.strictEqual(c.newsletterState(), 'guest');
        const h = c.html();
        assert.ok(!/setNewsletterChoice/.test(h), h);
        assert.ok(/Sign in/.test(h));
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 0);
    });

    await test('signed out: treated as guest', () => {
        const c = makeCtx({ auth: null });
        assert.strictEqual(c.newsletterState(), 'guest');
    });

    await test('Kids and Classroom accounts: no Subscribe button, direct call saves nothing', async () => {
        const kids = [{ isMinor: true }, { under13: true }, { kidsMode: true }, { ageBand: 'under13' }, { accountType: 'kids' }, { classroom: true }, { accountType: 'classroom' }, { premium: { plan: 'family_monthly' } }, { premium: { family: true } }];
        for (const k of kids) {
            const c = makeCtx({ profile: k });
            assert.strictEqual(c.newsletterState(), 'minor', JSON.stringify(k));
            assert.ok(!/setNewsletterChoice/.test(c.html()), JSON.stringify(k));
            await c.setNewsletterChoice(true, 'scholar');
            assert.strictEqual(c.writes.length, 0, JSON.stringify(k));
        }
        assert.strictEqual(makeCtx({ profile: { premium: { plan: 'premium_monthly' } } }).newsletterState(), 'out');
    });

    await test('profile still loading or for another uid: no write', async () => {
        const c = makeCtx({ profile: null });
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 0);
        const d = makeCtx({ profile: { uid: 'other' } });
        d.currentUser.uid = 'other';
        await d.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(d.writes.length, 0);
    });

    await test('missing profile doc: falls back to merge set', async () => {
        const c = makeCtx({ missingDoc: true });
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 1);
        assert.strictEqual(c.writes[0].op, 'set');
        assert.strictEqual(c.writes[0].merge, true);
    });

    await test('Scholar panel stays open after a tap', async () => {
        const c = makeCtx({ tab: 'scholar' });
        c.document.getElementById('signalPanel').style.display = 'block';
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.document.getElementById('signalPanel').style.display, 'block');
    });

    await test('offline: nothing is written and the player is told', async () => {
        const c = makeCtx();
        c.navigator = { onLine: false };
        await c.setNewsletterChoice(true, 'scholar');
        assert.strictEqual(c.writes.length, 0);
        const last = c.renders[c.renders.length - 1].html;
        assert.ok(/offline, so your choice was not saved/.test(last), last);
    });

    await test('slow save: after 12 s says not confirmed, then shows saved if it lands late', async () => {
        const c = makeCtx({ delay: 12400 });
        const t0 = Date.now();
        await c.setNewsletterChoice(true, 'scholar');
        assert.ok(Date.now() - t0 >= 11500);
        let last = c.renders[c.renders.length - 1].html;
        assert.ok(/Could not confirm your choice was saved/.test(last), last);
        assert.ok(!c.currentUser.newsletterOptIn);
        await new Promise(r => setTimeout(r, 800));
        last = c.renders[c.renders.length - 1].html;
        assert.ok(/Saved\. You chose to get The Signal by email\./.test(last), last);
        assert.strictEqual(c.currentUser.newsletterOptIn, true);
    });

    await test('copy promises no schedule or confirmation email', () => {
        const fns = slice('// ---- The Signal newsletter choice', 'function showSettingsPage(tab) {');
        const code = fns.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
        assert.ok(!/weekly/i.test(code), 'weekly');
        assert.ok(!/confirmation/i.test(code), 'confirmation');
        assert.ok(!/inbox|check your email/i.test(code), 'inbox');
    });

    await test('rules: newsletter fields checked for type, server time, and no guests', () => {
        const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
        assert.ok(rules.includes('request.resource.data.newsletterOptIn is bool'));
        assert.ok(rules.includes('request.resource.data.newsletterOptInDate == request.time'));
        assert.ok((rules.match(/sign_in_provider != 'anonymous'/g) || []).length >= 1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
