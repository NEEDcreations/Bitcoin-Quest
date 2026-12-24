#!/usr/bin/env node
'use strict';
// Partnership level-up popup shows once per user, peer and level (Phil item 18,
// Dec 22, 2026). Ported from PR #390's notifications.js part, plus: the unread
// backlog replayed when the listener starts shows at most the newest one.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) { pending.push([name, fn]); }

const tick = () => new Promise((r) => setImmediate(r));

// Sandbox with a fake Firestore that records listeners and updates.
function sandbox(store) {
    store = store || {};
    const updates = [];
    const appended = [];
    let listener = null;
    const doc = {
        getElementById() { return null; },
        createElement() { return { style: {}, addEventListener() {}, remove() {}, set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; } }; },
        body: { appendChild(n) { appended.push(n); } },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        addEventListener() {},
        documentElement: { style: {} },
    };
    const sb = {
        console: { log() {}, warn() {}, error() {} }, setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
        Promise, JSON, Date, Math, Set, Array, Object, String, Number, isFinite,
        localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
        sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        document: doc, navigator: {}, location: { hash: '', search: '' },
        auth: { currentUser: { uid: 'userA' }, onAuthStateChanged() {} },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 0 } } },
        db: {
            collection(name) {
                const q = {
                    doc(id) {
                        return {
                            update(v) { updates.push({ name, id, v }); return Promise.resolve(); },
                            get() { return Promise.resolve({ exists: true, data: () => ({ username: 'j4y3' }) }); },
                            set() { return Promise.resolve(); },
                        };
                    },
                    where() { return q; }, orderBy() { return q; }, limit() { return q; },
                    onSnapshot(cb) { if (name === 'notifications') listener = cb; return () => {}; },
                    get() { return Promise.resolve({ exists: false, docs: [], forEach() {} }); },
                    add() { return Promise.resolve(); },
                };
                return q;
            },
        },
        escapeHtml: (s) => String(s),
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(read('notifications.js'), sb, { filename: 'notifications.js' });
    return { sb, store, updates, appended, fire: (snap) => listener(snap) };
}

function ts(ms) { return { toMillis: () => ms, seconds: Math.floor(ms / 1000) }; }
function lvlDoc(id, peerId, levelNum, ms) {
    return { id, data: () => ({ type: 'peer_level_up', recipientId: 'userA', peerId, levelNum, levelName: 'Opening Channel', read: false, createdAt: ts(ms) }) };
}
function snapOf(docs, changes) {
    return {
        forEach(cb) { docs.forEach((d) => cb(d)); },
        docChanges() { return (changes || docs).map((d) => ({ type: 'added', doc: d })); },
    };
}
const popupCount = (env) => env.appended.filter((n) => n.id === 'partnershipLevelUpModal').length;
const readIds = (env) => env.updates.filter((u) => u.name === 'notifications' && u.v && u.v.read === true).map((u) => u.id).sort();

test('live level-up shows once, marks the notification read, and stays hidden after reload', async () => {
    const env = sandbox();
    env.sb.initNotifications();
    env.fire(snapOf([]));
    const d = lvlDoc('n1', 'peerX', 2, 1000);
    env.fire(snapOf([d]));
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 1, 'shows live');
    assert.deepStrictEqual(readIds(env), ['n1'], 'marked read');
    assert.deepStrictEqual(Object.keys(env.updates[0].v), ['read'], 'writes only read'); assert.strictEqual(env.updates[0].v.read, true);
    // Reload: fresh page, same saved record, notification still unread (write failed).
    const env2 = sandbox(env.store);
    env2.sb.initNotifications();
    env2.fire(snapOf([d]));
    await tick(); await tick();
    assert.strictEqual(popupCount(env2), 0, 'no repeat after reload');
    assert.deepStrictEqual(readIds(env2), ['n1'], 'retries marking read');
});

test('reload with the notification marked read delivers nothing', async () => {
    const env = sandbox();
    env.sb.initNotifications();
    env.fire(snapOf([]));
    await tick();
    assert.strictEqual(popupCount(env), 0);
});

test('old unread backlog of several level-ups shows only the newest, once', async () => {
    const env = sandbox();
    env.sb.initNotifications();
    const docs = [lvlDoc('b3', 'peerC', 4, 3000), lvlDoc('b1', 'peerA', 2, 1000), lvlDoc('b2', 'peerB', 3, 2000)];
    env.fire(snapOf(docs));
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 1, 'one popup for the backlog');
    assert.deepStrictEqual(readIds(env), ['b1', 'b2', 'b3'], 'all backlog level-ups marked read');
    const env2 = sandbox(env.store);
    env2.sb.initNotifications();
    env2.fire(snapOf(docs));
    await tick(); await tick();
    assert.strictEqual(popupCount(env2), 0, 'nothing on the next open');
});

test('a new level with the same peer after the old one was seen still shows', async () => {
    const env = sandbox();
    env.sb.initNotifications();
    env.fire(snapOf([lvlDoc('c1', 'peerX', 2, 1000)]));
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 1);
    env.fire(snapOf([], [lvlDoc('c2', 'peerX', 3, 5000)]));
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 2, 'level 3 shows');
    env.fire(snapOf([], [lvlDoc('c2', 'peerX', 3, 5000)]));
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 2, 'same level again does not');
});

test('the same level with a different peer is a separate popup', async () => {
    const env = sandbox();
    env.sb.showPartnershipLevelUpPopup({ id: 'd1', peerId: 'peerX', levelNum: 2 });
    env.sb.showPartnershipLevelUpPopup({ id: 'd2', peerId: 'peerY', levelNum: 2 });
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 2);
});

test('saved record is keyed by user, so another account on the same device still sees its own', async () => {
    const env = sandbox();
    env.sb.showPartnershipLevelUpPopup({ id: 'e1', peerId: 'peerX', levelNum: 2 });
    env.sb.auth.currentUser = { uid: 'userB' };
    env.sb.showPartnershipLevelUpPopup({ id: 'e2', peerId: 'peerX', levelNum: 2 });
    await tick(); await tick();
    assert.strictEqual(popupCount(env), 2);
    const keys = JSON.parse(env.store['bq_partner_lvl_seen_v1']);
    assert.deepStrictEqual(keys.sort(), ['userA:peerX:2', 'userB:peerX:2']);
});

test('live notifications rule lets the recipient change only read', () => {
    const rules = read('firestore.rules');
    const at = rules.indexOf('match /notifications/{notifId} {', rules.indexOf('match /public_profiles'));
    const block = rules.slice(at, at + 3000);
    assert.ok(/allow update: if clientWritesOk\(\) && \(request\.auth != null\s*&& request\.auth\.uid == resource\.data\.recipientId\s*&& request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['read'\]\)/.test(block));
});

(async () => {
    for (const [name, fn] of pending) {
        try { await fn(); console.log('PASS ' + name); passed++; }
        catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); failed++; }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})();
