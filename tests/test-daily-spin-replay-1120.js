#!/usr/bin/env node
'use strict';
// Daily Spin: a counted spin can be shown again after an interrupted session,
// without rolling or paying a second time.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const fn = read('functions/index.js');
const app = read('app.js');
const start = fn.indexOf('exports.dailySpin = ');
const end = fn.indexOf('\n// ---- Update PVP Stats', start);
assert.ok(start >= 0 && end > start);
const spin = fn.slice(start, end);
const bip = require(path.join(root, 'functions/src/bipBreakthrough'));

const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setImmediate(r));
async function flush() { for (let i = 0; i < 12; i++) await tick(); }
let passed = 0, failed = 0;
async function test(name, f) {
    try { await f(); passed++; console.log('✅ ' + name); }
    catch (e) { failed++; console.log('❌ ' + name + ': ' + (e && e.stack || e)); }
}

function serverEnv() {
    const store = new Map();
    const versions = new Map();
    const env = {
        store, now: Date.UTC(2026, 11, 30, 15, 0, 0),
        writes: 0, rolls: 0, badges: 0, combos: 0, conflicts: 0,
        random: 0.05, mfaDenied: false, guest: false, barrier: 0, waiting: [],
    };
    store.set('users/u', { points: 40, orangeTickets: 1, streakFreezes: 2, sats: 7 });
    store.set('users/other', { points: 0, orangeTickets: 0, streakFreezes: 0 });

    const clone = (v) => v === undefined ? undefined : structuredClone(v);
    const snap = (p) => ({ exists: store.has(p), data: () => clone(store.get(p)) });
    function ref(p) {
        return {
            path: p,
            collection: (c) => ({ doc: (d) => ref(p + '/' + c + '/' + d) }),
            get: async () => snap(p),
        };
    }
    const FieldValue = {
        increment: (n) => ({ op: 'inc', n }),
        delete: () => ({ op: 'delete' }),
        serverTimestamp: () => ({ op: 'time' }),
        arrayUnion: (...v) => ({ op: 'union', v }),
    };
    function apply(p, values, mode) {
        if (mode === 'update' && !store.has(p)) throw new Error('Missing document ' + p);
        const cur = mode === 'set' ? {} : clone(store.get(p) || {});
        for (const [k, v] of Object.entries(values)) {
            if (v === undefined) throw new Error('Undefined Firestore value: ' + k);
            if (v && v.op === 'inc') cur[k] = (Number(cur[k]) || 0) + v.n;
            else if (v && v.op === 'delete') delete cur[k];
            else if (v && v.op === 'time') cur[k] = env.now;
            else if (v && v.op === 'union') cur[k] = Array.from(new Set((cur[k] || []).concat(v.v)));
            else cur[k] = clone(v);
        }
        store.set(p, cur);
        versions.set(p, (versions.get(p) || 0) + 1);
        env.writes++;
    }
    const db = {
        collection: (c) => ({ doc: (d) => ref(c + '/' + d) }),
        async runTransaction(callback) {
            for (let attempt = 0; attempt < 10; attempt++) {
                const seen = new Map();
                const pending = [];
                const tx = {
                    async get(r) {
                        if (pending.length) throw new Error('Read after write');
                        if (!seen.has(r.path)) seen.set(r.path, versions.get(r.path) || 0);
                        const s = snap(r.path);
                        await tick();
                        return s;
                    },
                    set(r, v, o) { pending.push([r.path, v, o && o.merge ? 'merge' : 'set']); },
                    update(r, v) { pending.push([r.path, v, 'update']); },
                };
                const result = await callback(tx);
                if (env.barrier && attempt === 0) {
                    await new Promise((resolve) => {
                        env.waiting.push(resolve);
                        if (env.waiting.length >= env.barrier) {
                            const all = env.waiting;
                            env.waiting = [];
                            env.barrier = 0;
                            all.forEach((go) => go());
                        }
                    });
                }
                const conflict = [...seen].some(([p, v]) => (versions.get(p) || 0) !== v);
                if (conflict) { env.conflicts++; continue; }
                pending.forEach(([p, v, mode]) => apply(p, v, mode));
                return result;
            }
            throw new Error('Too many transaction retries');
        },
    };
    class FakeDate extends Date {
        constructor(...args) { if (args.length) super(...args); else super(env.now); }
        static now() { return env.now; }
    }
    class HttpsError extends Error {
        constructor(code, message) { super(message); this.code = code; }
    }
    const exportsObj = {};
    env.kill = false;
    const sandbox = {
        exports: exportsObj,
        functionsV1: { https: { onCall: (h) => h, HttpsError } },
        db,
        admin: { firestore: { FieldValue } },
        Date: FakeDate,
        console: { log() {}, warn() {}, error() {} },
        secondFactor: {
            stamp: (d) => d,
            requireSecondFactor: async () => {
                if (env.mfaDenied) throw new HttpsError('failed-precondition', 'Authenticator session required');
            },
        },
        guestGate: { isGuestCaller: async () => env.guest },
        getOffsetDateKey: () => new FakeDate(env.now - 5 * 3600000).toISOString().split('T')[0],
        bipBreakthrough: bip,
        planXpGrant: ({ base, now }) => ({ awarded: base, doubled: false, dailyXp: base }),
        doubleXp: { untilMillis: () => 0 },
        rewardNotify: {
            readRankPrev: async () => ({}),
            plan: (x) => x,
            apply: (tx, dbArg, time, x) => tx.set(ref('notifications/' + x.uid + '_' + x.onceKey), { source: x.sourceLabel }),
        },
        familyFor: (x) => [x],
        grantFamily: async () => { env.badges++; },
        awardBadge: async () => { env.badges++; },
        require: (name) => {
            if (name === 'crypto') return { randomInt: (min, max) => { env.rolls++; return Math.floor(env.random * max); } };
            if (name === './src/comboActivity') return { noteComboZone: async () => { env.combos++; } };
            if (name === './src/collectionBonus') return { maybeGrantForBadge: async () => {} };
            throw new Error('Unexpected require ' + name);
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(spin, sandbox, { filename: 'dailySpin.js' });
    env.call = (data = {}, uid = 'u') => exportsObj.dailySpin(data, uid ? { auth: { uid } } : {});
    env.user = (uid = 'u') => store.get('users/' + uid);
    env.state = () => JSON.stringify({ db: [...store], writes: env.writes, rolls: env.rolls, badges: env.badges, combos: env.combos });
    return env;
}

function withoutReplay(r) {
    const out = plain(r);
    delete out.replay;
    return out;
}

function clientEnv(server) {
    const env = { calls: [], toasts: [], gifts: 0, notes: 0, updates: [], dropResponse: false, mode: '', frames: [], timers: [] };
    let body;
    class El {
        constructor(tag) {
            this.tagName = tag;
            this.style = {};
            this.attrs = {};
            this.children = [];
            this.listeners = {};
            this.parentNode = null;
            this._text = '';
            this.id = '';
            this.disabled = false;
        }
        setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
        appendChild(c) {
            if (c.parentNode) c.remove();
            c.parentNode = this;
            this.children.push(c);
            return c;
        }
        remove() {
            if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
            this.parentNode = null;
        }
        set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = String(v); }
        get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
        set innerHTML(html) {
            this.textContent = '';
            const stack = [this];
            const re = /<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
            let m;
            while ((m = re.exec(html))) {
                if (m[3]) { stack[stack.length - 1]._text += m[3]; continue; }
                if (m[0].startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
                const el = new El(m[1]);
                const ar = /([\w-]+)(?:="([^"]*)")?/g;
                let a;
                while ((a = ar.exec(m[2]))) el.setAttribute(a[1], a[2] || '');
                stack[stack.length - 1].appendChild(el);
                stack.push(el);
            }
        }
        getContext() {
            return new Proxy({}, { get: (target, key) => key in target ? target[key] : (target[key] = function() {}) });
        }
        addEventListener(name, f) { this.listeners[name] = f; }
        all() { return this.children.flatMap((c) => [c, ...c.all()]); }
        querySelector(sel) {
            return this.all().find((e) => matches(e, sel)) || null;
        }
    }
    function matches(e, sel) {
        const m = sel.match(/^#([\w-]+)$/);
        if (m) return e.id === m[1];
        const parts = sel.split(' ');
        if (parts.length === 2) {
            if (!matches(e, parts[1])) return false;
            for (let p = e.parentNode; p; p = p.parentNode) if (matches(p, parts[0])) return true;
            return false;
        }
        const attr = sel.match(/^\[([\w-]+)\]$/);
        return attr ? attr[1] in e.attrs : false;
    }
    body = new El('body');
    const document = {
        body, head: new El('head'),
        createElement: (tag) => new El(tag),
        getElementById: (id) => [...body.all(), ...document.head.all()].find((e) => e.id === id) || null,
        querySelector: (sel) => body.querySelector(sel),
    };
    const local = new Map();
    const sb = {
        console, Promise, JSON, Math, Date: class extends Date {
            constructor(...args) { if (args.length) super(...args); else super(server.now); }
            static now() { return server.now; }
        },
        isFinite, parseInt, document,
        auth: { currentUser: { uid: 'u', isAnonymous: false } },
        currentUser: plain(server.user()),
        db: {
            collection(c) {
                return { doc(d) {
                    return {
                        async get() {
                            if (env.hideProfile && c === 'users') return { exists: false };
                            const v = server.store.get(c + '/' + d);
                            return { exists: !!v, data: () => plain(v) };
                        },
                        update(v) { env.updates.push(v); return Promise.resolve(); },
                    };
                } };
            },
        },
        localStorage: {
            getItem: (k) => local.has(k) ? local.get(k) : null,
            setItem: (k, v) => local.set(k, String(v)),
            removeItem: (k) => local.delete(k),
        },
        setTimeout: (f, ms) => { const t = { f, ms, cleared: false }; env.timers.push(t); return t; },
        clearTimeout: (t) => { if (t) t.cleared = true; },
        requestAnimationFrame: (f) => { env.frames.push(f); },
        showToast: (m) => env.toasts.push(m),
        notifySelfSpin: () => { env.notes++; },
        updateRankUI() {},
        escapeHtml: (s) => String(s),
        firebase: {
            firestore: () => null,
            functions: () => ({
                httpsCallable: (name) => async (data) => {
                    env.calls.push({ name, data: plain(data) });
                    const result = await server.call(data);
                    if (env.dropResponse) {
                        env.dropResponse = false;
                        throw new Error('network drop');
                    }
                    return { data: result };
                },
            }),
        },
    };
    sb.firebase.firestore = () => sb.db;
    sb.window = sb;
    sb.awardDailyGifts = async () => { env.gifts++; return { gifts: [] }; };
    const a = app.indexOf('    window._dailySpinClock = (function()');
    const b = app.indexOf('    function _hasSpunToday()', a);
    assert.ok(a >= 0 && b > a);
    vm.createContext(sb);
    vm.runInContext(app.slice(a, b), sb, { filename: 'spin-client.js' });
    env.sb = sb;
    env.local = local;
    env.el = (id) => document.getElementById(id);
    env.open = async () => { sb.showSpinWheel(); await flush(); };
    env.click = async () => { const b = env.el('spinBtn'); b.listeners.click(); await flush(); };
    env.animate = async () => {
        for (let i = 0; i < 300 && env.frames.length; i++) {
            const fs = env.frames.splice(0);
            server.now += 50;
            fs.forEach((f) => f());
            await tick();
        }
        await flush();
    };
    return env;
}

async function main() {
    await test('saved result is written in the same transaction as the grant', () => {
        assert.ok(spin.includes("collection('spin_results').doc('latest')"));
        const txStart = spin.indexOf('db.runTransaction(');
        const grant = spin.indexOf('tx.update(userRef, update)', txStart);
        const save = spin.indexOf('tx.set(spinResultRef');
        const replayReturn = spin.indexOf('if (result && result.replay === true)');
        assert.ok(txStart > 0 && grant > txStart && save > grant && save < replayReturn);
        assert.ok(spin.indexOf('requireSecondFactor') < txStart);
        assert.ok(spin.indexOf('isGuestCaller') < txStart);
    });

    await test('first spin awards once for every kind of reward', async () => {
        const seen = new Set();
        for (const random of [0.05, 0.3, 0.5, 0.65, 0.75, 0.85, 0.9, 0.95, 0.98, 0.995]) {
            const s = serverEnv();
            s.random = random;
            const first = await s.call();
            assert.strictEqual(first.success, true);
            assert.ok(!first.replay);
            const r = first.reward;
            seen.add(r.rewardIndex);
            const u = s.user();
            assert.strictEqual(u.points, 40 + r.pts);
            assert.strictEqual(u.orangeTickets, 1 + r.tickets);
            assert.strictEqual(u.streakFreezes, 2 + r.freezes);
            assert.strictEqual(u.sats, 7);
            assert.strictEqual(u.spinDays, 1);
            assert.strictEqual(u.lastSpinDate, '2026-12-30');
            assert.strictEqual(s.store.get('stats/global').spins, 1);
            const before = s.state();
            const again = await s.call();
            assert.strictEqual(again.replay, true);
            assert.deepStrictEqual(withoutReplay(again.reward), plain(r));
            assert.strictEqual(s.state(), before);
        }
        assert.ok(seen.size >= 8);
    });

    await test('a second call the same day returns replay with the identical result and awards nothing', async () => {
        const s = serverEnv();
        const first = await s.call();
        const before = s.state();
        for (const data of [{}, { replayOnly: true }, {}]) {
            const again = await s.call(data);
            assert.strictEqual(again.success, true);
            assert.strictEqual(again.replay, true);
            assert.deepStrictEqual(withoutReplay(again.reward), plain(first.reward));
            assert.strictEqual(s.state(), before);
        }
        const other = await s.call({}, 'other');
        assert.ok(!other.replay);
        assert.strictEqual(s.user('other').spinDays, 1);
    });

    await test('a race between two concurrent calls awards once', async () => {
        const s = serverEnv();
        s.barrier = 2;
        const results = await Promise.all([s.call(), s.call()]);
        assert.ok(s.conflicts >= 1, 'the mock retried a conflicting transaction');
        assert.strictEqual(results.filter((r) => r.replay !== true).length, 1);
        assert.strictEqual(results.filter((r) => r.replay === true).length, 1);
        const first = results.find((r) => !r.replay).reward;
        const again = results.find((r) => r.replay).reward;
        assert.deepStrictEqual(withoutReplay(again), plain(first));
        assert.strictEqual(s.user().spinDays, 1);
        assert.strictEqual(s.user().points, 40 + first.pts);
        assert.strictEqual(s.user().orangeTickets, 1 + first.tickets);
        assert.strictEqual(s.user().streakFreezes, 2 + first.freezes);
        assert.strictEqual(s.store.get('stats/global').spins, 1);
        assert.strictEqual(s.badges, 1);
        assert.strictEqual(s.combos, 1);
    });

    await test('the next day spins normally, then replays that new result', async () => {
        const s = serverEnv();
        await s.call();
        s.now += 86400000;
        s.random = 0.5;
        const before = s.state();
        await assert.rejects(s.call({ replayOnly: true }), { code: 'not-found' });
        assert.strictEqual(s.state(), before);
        const next = await s.call();
        assert.ok(!next.replay);
        assert.strictEqual(next.reward.rewardIndex, 2);
        assert.strictEqual(s.user().spinDays, 2);
        assert.strictEqual(s.user().spinStreak, 2);
        assert.strictEqual(s.user().lastSpinDate, '2026-12-31');
        assert.strictEqual(s.store.get('stats/global').spins, 2);
        const again = await s.call();
        assert.strictEqual(again.replay, true);
        assert.deepStrictEqual(withoutReplay(again.reward), plain(next.reward));
    });

    await test('replayOnly lookup never writes, and legacy spins stay already counted', async () => {
        const s = serverEnv();
        let before = s.state();
        await assert.rejects(s.call({ replayOnly: true }), { code: 'not-found' });
        assert.strictEqual(s.state(), before);
        s.user().lastSpinDate = '2026-12-30';
        before = s.state();
        await assert.rejects(s.call(), { code: 'already-exists' });
        await assert.rejects(s.call({ replayOnly: true }), { code: 'not-found' });
        assert.strictEqual(s.state(), before);
    });

    await test('bonus spins still work and do not replace the daily result', async () => {
        const s = serverEnv();
        const first = await s.call();
        s.user().bonusSpinGranted = true;
        let before = s.state();
        const lookup = await s.call({ replayOnly: true });
        assert.strictEqual(lookup.replay, true);
        assert.strictEqual(s.state(), before);
        s.random = 0.5;
        const bonus = await s.call();
        assert.ok(!bonus.replay);
        assert.strictEqual(bonus.reward.countedDay, false);
        assert.strictEqual(s.user().bonusSpinGranted, undefined);
        before = s.state();
        const again = await s.call();
        assert.deepStrictEqual(withoutReplay(again.reward), plain(first.reward));
        assert.strictEqual(s.state(), before);
    });

    await test('replay keeps sign-in, second factor and guest checks', async () => {
        const s = serverEnv();
        await s.call();
        const before = s.state();
        for (const data of [{}, { replayOnly: true }]) {
            await assert.rejects(s.call(data, null), { code: 'unauthenticated' });
            s.mfaDenied = true;
            await assert.rejects(s.call(data), { code: 'failed-precondition' });
            s.mfaDenied = false;
            s.guest = true;
            await assert.rejects(s.call(data), { code: 'permission-denied' });
            s.guest = false;
        }
        assert.strictEqual(s.state(), before);
    });

    await test('client shows a first spin and credits it once', async () => {
        const s = serverEnv();
        const c = clientEnv(s);
        await c.open();
        assert.strictEqual(c.calls.length, 0);
        await c.click();
        await c.animate();
        assert.strictEqual(c.sb.currentUser.orangeTickets, 2);
        assert.strictEqual(c.notes, 1);
        assert.strictEqual(c.gifts, 1);
        assert.strictEqual(c.local.get('btc_spin_count'), '1');
    });

    await test('client retries after a lost response and shows the saved result without crediting twice', async () => {
        const s = serverEnv();
        const c = clientEnv(s);
        await c.open();
        c.dropResponse = true;
        await c.click();
        await c.animate();
        assert.strictEqual(s.user().spinDays, 1);
        const before = s.state();
        await c.click();
        await c.animate();
        assert.strictEqual(s.state(), before);
        assert.ok(c.el('spinCountedDetail').textContent.includes('1 Orange Ticket'));
        assert.strictEqual(c.el('spinBtn').style.display, 'none');
        assert.strictEqual(c.el('spinBtn').disabled, true);
        assert.strictEqual(c.sb.currentUser.orangeTickets, 2);
        assert.strictEqual(c.sb.currentUser.points, 40);
        assert.strictEqual(c.notes, 0);
        assert.strictEqual(c.gifts, 0);
        assert.strictEqual(c.updates.length, 0);
        assert.strictEqual(c.local.get('btc_spin_count'), undefined);
    });

    await test('client reopens next session with a read-only replay', async () => {
        const s = serverEnv();
        s.random = 0.5;
        await s.call();
        const before = s.state();
        const c = clientEnv(s);
        await c.open();
        await c.open();
        assert.deepStrictEqual(c.calls.map((x) => x.data), [{ replayOnly: true }, { replayOnly: true }]);
        const detail = c.el('spinCountedDetail');
        assert.ok(detail.textContent.includes('10 XP'), detail.textContent);
        assert.strictEqual(detail.getAttribute('data-spin-exact'), '1');
        assert.strictEqual(c.sb.currentUser.points, 50);
        assert.strictEqual(c.notes, 0);
        assert.strictEqual(s.state(), before);
    });

    await test('client finds the server spin on open and replays it', async () => {
        const s = serverEnv();
        await s.call();
        const c = clientEnv(s);
        delete c.sb.currentUser.lastSpinDate;
        await c.open();
        assert.deepStrictEqual(c.calls.map((x) => x.data), [{ replayOnly: true }]);
        assert.strictEqual(c.el('spinCountedDetail').getAttribute('data-spin-exact'), '1');
        assert.strictEqual(c.sb.currentUser.orangeTickets, 2);
    });

    await test('client handles a legacy already-spun state gracefully', async () => {
        const s = serverEnv();
        s.user().lastSpinDate = '2026-12-30';
        const c = clientEnv(s);
        delete c.sb.currentUser.lastSpinDate;
        c.hideProfile = true;
        await c.open();
        c.hideProfile = false;
        await c.click();
        await c.animate();
        assert.ok(c.el('spinResult').textContent.includes('Your spin already counted today'));
        assert.strictEqual(c.el('spinBtn').style.display, 'none');
        assert.strictEqual(c.toasts.length, 0);
        assert.strictEqual(c.updates.length, 0);
    });

    await test('client replays a closet reward without adding another closet item', async () => {
        const s = serverEnv();
        s.random = 0.87;
        const first = await s.call();
        assert.strictEqual(first.reward.closet, true);
        const c = clientEnv(s);
        await c.open();
        assert.ok(c.el('spinCountedDetail').textContent.includes('Closet drop'));
        assert.strictEqual(c.local.get('btc_spin_closet_items'), undefined);
    });

    await test('rebuilt bundle includes the replay client', () => {
        for (const file of ['bundle.src.js', 'bundle.min.js']) {
            const bundle = read(file);
            assert.ok(bundle.includes('replayOnly'), file);
            assert.ok(bundle.includes('data-spin-exact'), file);
        }
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
