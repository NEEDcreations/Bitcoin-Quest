'use strict';
// Regression tests for Citadel Day-1 UI/state bugs (citadel-shop.js + quests.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');
const CS_SRC = fs.readFileSync(path.join(REPO, 'citadel-shop.js'), 'utf8');
const Q_SRC = fs.readFileSync(path.join(REPO, 'quests.js'), 'utf8');

function makeEl(tag) {
    const el = {
        tagName: String(tag || 'DIV').toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        innerHTML: '',
        style: { cssText: '' },
        attrs: {},
        children: [],
        parentNode: null,
        isConnected: true,
        disabled: false,
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
        removeChild(c) {
            const i = this.children.indexOf(c);
            if (i >= 0) this.children.splice(i, 1);
            c.parentNode = null;
            return c;
        },
        get firstChild() { return this.children[0] || null; },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        dispatch(ev, e) { (this.listeners[ev] || []).forEach(fn => fn(e || { target: this })); },
        closest(sel) {
            const keys = sel.split(',').map(s => s.trim().replace(/^\[|\]$/g, ''));
            for (const k of keys) if (this.hasAttribute(k)) return this;
            return null;
        },
        focus() {},
    };
    return el;
}

function loadShop(handlers) {
    const body = makeEl('body');
    const head = makeEl('head');
    const byId = {};
    const toasts = [];
    const doc = {
        body,
        head,
        createElement(t) { return makeEl(t); },
        getElementById(id) { return byId[id] || body.children.find(c => c.id === id) || head.children.find(c => c.id === id) || null; },
        addEventListener() {},
    };
    const ctx = {
        window: {},
        document: doc,
        currentUser: null,
        showToast(m) { toasts.push(m); },
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        Math,
        Number,
        String,
        Object,
        Array,
        console,
        firebase: {
            functions() {
                return {
                    httpsCallable(name) {
                        return function (payload) {
                            const h = handlers[name];
                            if (!h) return Promise.reject(new Error('no handler for ' + name));
                            return Promise.resolve(h(payload));
                        };
                    },
                };
            },
        },
    };
    ctx.window = ctx;
    vm.runInNewContext(CS_SRC, ctx, { filename: 'citadel-shop.js' });
    return { ctx, shop: ctx.CitadelShop, doc, toasts };
}

function findAll(node, pred, out) {
    out = out || [];
    if (!node) return out;
    if (pred(node)) out.push(node);
    (node.children || []).forEach(c => findAll(c, pred, out));
    return out;
}

(async () => {
    let passed = 0;
    async function test(name, fn) {
        await fn();
        passed++;
        console.log('✅ ' + name);
    }

    // 1. Signed-out probe() followed by sign-in before render() must refresh, not reuse signed-out _lastStatus
    await test('signed-out probe then sign-in refreshes access instead of locking everyone parts', async () => {
        let calls = 0;
        const { ctx, shop } = loadShop({
            getCitadelShopStatus() {
                calls++;
                if (!ctx.currentUser) {
                    return { data: { success: true, open: true, buildOpen: false, held: false, signedOut: true } };
                }
                return {
                    data: {
                        success: true, open: true, buildOpen: false, held: false,
                        premiumActive: false, premiumForParts: false, emailVerified: true,
                        access: {
                            buildings: { walls: 'everyone', tower: 'everyone', turret: 'premium', vault: 'premium', keep: 'premium' },
                            lessonParts: { lesson_walls: 'everyone', lesson_tower: 'everyone', lesson_turret: 'premium', lesson_vault: 'premium', lesson_keep: 'premium' },
                        },
                        weekSpent: 0, weekCap: 120, newTickets: 200,
                    },
                };
            },
        });
        await shop.probe();
        assert.strictEqual(calls, 1);
        // User signs in before render()
        ctx.currentUser = { uid: 'u_free_1', orangeTickets: 200 };
        const host = makeEl('div');
        await shop.render(host);
        assert.strictEqual(calls, 2, 'must re-fetch status for newly signed-in user');
        const html = host.children[0].innerHTML;
        assert.ok(html.includes('data-cs-group="everyone"'), 'everyone group must be shown');
        assert.ok(html.includes('data-cs-buy="walls"'), 'walls buy button must be active for free user');
    });

    // 2. Account switch (Premium User A -> Free User B) resets cached user-scoped state
    await test('account switch resets premiumForParts and emailVerifiedSrv before refresh settles', async () => {
        let resolveB;
        const { ctx, shop } = loadShop({
            getCitadelShopStatus() {
                if (ctx.currentUser && ctx.currentUser.uid === 'u_prem') {
                    return {
                        data: {
                            success: true, open: true, buildOpen: false, held: false,
                            premiumActive: true, premiumForParts: true, emailVerified: true,
                            access: { buildings: { walls: 'everyone', tower: 'everyone', turret: 'premium', vault: 'premium', keep: 'premium' } },
                            weekSpent: 0, weekCap: 120, newTickets: 500,
                        },
                    };
                }
                return new Promise(r => { resolveB = r; });
            },
        });
        ctx.currentUser = { uid: 'u_prem', premium: { active: true }, orangeTickets: 500 };
        const host1 = makeEl('div');
        await shop.render(host1);
        assert.ok(host1.children[0].innerHTML.includes('data-cs-buy="turret"'), 'Premium user A can buy turret');

        // Switch to Free User B; refresh() is still pending
        ctx.currentUser = { uid: 'u_free_2', premium: { active: false }, orangeTickets: 500 };
        const host2 = makeEl('div');
        const p = shop.render(host2);
        const initialHtml = host2.children[0].innerHTML;
        assert.ok(!initialHtml.includes('data-cs-buy="turret"'), 'Free user B must NOT inherit User A premiumForParts');
        resolveB({
            data: {
                success: true, open: true, buildOpen: false, held: false,
                premiumActive: false, premiumForParts: false, emailVerified: false,
                access: { buildings: { walls: 'everyone', tower: 'everyone', turret: 'premium', vault: 'premium', keep: 'premium' } },
                weekSpent: 0, weekCap: 120, newTickets: 500,
            },
        });
        await p;
        assert.ok(host2.children[0].innerHTML.includes('data-cs-email="1"'), 'User B unverified email notice shown');
    });

    // 3. resetProbe() clears closed/held cached status so launch flip takes effect without reload
    await test('resetProbe clears closed/held status and probe deduplicates concurrent calls', async () => {
        let calls = 0;
        let openNow = false;
        let releaseFirst;
        const { shop } = loadShop({
            getCitadelShopStatus() {
                calls++;
                if (calls === 1) {
                    return new Promise(r => {
                        releaseFirst = () => r({ data: { success: true, open: openNow, held: true, buildOpen: false, signedOut: true } });
                    });
                }
                return { data: { success: true, open: openNow, held: false, buildOpen: false, signedOut: true } };
            },
        });
        const p1 = shop.probe();
        const p2 = shop.probe();
        assert.strictEqual(p1, p2, 'concurrent probe() calls must share one in-flight promise');
        assert.strictEqual(calls, 1);
        releaseFirst();
        const s1 = await p1;
        assert.strictEqual(s1.open, false);
        assert.strictEqual(s1.held, true);

        // Now shop opens; resetProbe() must clear held/closed status
        openNow = true;
        shop.resetProbe();
        assert.strictEqual(shop.status, null, 'resetProbe must clear closed/held cached status');
        const s2 = await shop.probe();
        assert.strictEqual(s2.open, true);
        assert.strictEqual(calls, 2);
    });

    // 4. Late .catch() from a closed Quiz A does not overwrite newly opened Quiz B
    await test('late openQuiz rejection from closed quiz does not clobber new quiz modal', async () => {
        let rejectA;
        const { shop, doc } = loadShop({
            issueLessonQuiz(p) {
                if (p.lessonPartId === 'lesson_walls') {
                    return new Promise((_, rej) => { rejectA = rej; });
                }
                return {
                    data: {
                        success: true, quizId: 'a'.repeat(32), lessonPartId: 'lesson_tower',
                        partName: 'Tower Lens', passMark: 4, total: 5,
                        questions: [{ q: 'Q1?', options: ['A', 'B', 'C', 'D'] }],
                    },
                };
            },
        });
        shop.openQuiz('lesson_walls');
        shop.openQuiz('lesson_tower');
        await new Promise(r => setTimeout(r, 20));
        rejectA(new Error('network blip on A'));
        await new Promise(r => setTimeout(r, 20));
        const overlay = doc.body.children.find(c => c.id === 'csQuizOverlay');
        assert.ok(overlay, 'Quiz B overlay still open');
        const legends = findAll(overlay, n => n.className === 'cs-q-legend');
        assert.strictEqual(legends.length, 1, 'Quiz B questions must remain intact');
        assert.strictEqual(legends[0].textContent, '1. Q1?');
        shop.closeQuiz();
    });

    // 6. Concurrent buy clicks while first buy is in flight fire only one callable
    await test('concurrent buy clicks while first request is in flight are blocked', async () => {
        let buyCalls = 0;
        let finishBuy;
        const { ctx, shop } = loadShop({
            getCitadelShopStatus() {
                return {
                    data: {
                        success: true, open: true, buildOpen: false, held: false,
                        premiumActive: false, premiumForParts: false, emailVerified: true,
                        access: { buildings: { walls: 'everyone', tower: 'everyone', turret: 'premium', vault: 'premium', keep: 'premium' } },
                        weekSpent: 0, weekCap: 120, newTickets: 500,
                    },
                };
            },
            buyCitadelStage() {
                buyCalls++;
                return new Promise(r => { finishBuy = r; });
            },
        });
        ctx.currentUser = { uid: 'u_buy', orangeTickets: 500 };
        const host = makeEl('div');
        await shop.render(host);
        const root = host.children[0];
        const btn1 = makeEl('button');
        btn1.setAttribute('data-cs-buy', 'walls');
        btn1.setAttribute('data-stage', '1');
        const btn2 = makeEl('button');
        btn2.setAttribute('data-cs-buy', 'tower');
        btn2.setAttribute('data-stage', '1');
        root.dispatch('click', { target: btn1 });
        root.dispatch('click', { target: btn2 });
        assert.strictEqual(buyCalls, 1, 'second buy click while first is in flight must be ignored');
        finishBuy({ data: { success: true, partId: 'walls', stage: 1, ownedStages: { walls: 1 }, weekSpent: 75, newTickets: 425 } });
        await new Promise(r => setTimeout(r, 20));
    });

    // 7. quests.js _renderCitadelTab binds script load/error once (_csBound)
    await test('quests.js binds citadel-shop.js load/error listeners only once', async () => {
        assert.ok(Q_SRC.includes('if (!s._csBound)'), '_csBound guard present in quests.js');
    });

    console.log('\n' + passed + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
