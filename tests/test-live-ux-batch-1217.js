// Live UX batch (Dec 17): Ciphers never hangs on a loading line, Settings >
// Sats > Donate updates in place after a donation, and Daily Spin's Awesome
// opens Gifts as soon as they exist while the wheel ticks are audible again.
// Run: node tests/test-live-ux-batch-1217.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const TIMEOUT_MS = 60;
let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
    queue.push(function() {
        return Promise.resolve().then(fn).then(function() {
            console.log('✅ ' + name);
            passed++;
        }, function(e) {
            console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e));
            failed++;
        });
    });
}
function wait(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

// ─── 1. Ciphers loading ─────────────────────────────────────────────────────
function boot(opts) {
    opts = opts || {};
    const nodes = [];
    function detach(node) {
        (node.childNodes || []).forEach(detach);
        const at = nodes.indexOf(node);
        if (at !== -1) nodes.splice(at, 1);
    }
    function create(tag) {
        const node = {
            tagName: String(tag || 'div').toUpperCase(),
            style: {},
            className: '',
            id: '',
            textContent: '',
            type: '',
            disabled: false,
            onclick: null,
            nodeType: 1,
            parentNode: null,
            children: [],
            childNodes: [],
            attributes: {},
            appendChild: function(child) {
                child.parentNode = node;
                node.children.push(child);
                node.childNodes.push(child);
                return child;
            },
            removeChild: function(child) {
                node.children = node.children.filter(function(c) { return c !== child; });
                node.childNodes = node.childNodes.filter(function(c) { return c !== child; });
                child.parentNode = null;
                return child;
            },
            remove: function() {
                if (node.parentNode) node.parentNode.removeChild(node);
            },
            setAttribute: function(k, v) {
                node.attributes[k] = String(v);
                if (k === 'id') node.id = String(v);
            },
            getAttribute: function(k) { return Object.prototype.hasOwnProperty.call(node.attributes, k) ? node.attributes[k] : null; },
            removeAttribute: function(k) { delete node.attributes[k]; },
            addEventListener: function() {},
            focus: function() {},
        };
        Object.defineProperty(node, 'innerHTML', {
            configurable: true,
            get: function() { return node._html || ''; },
            set: function(v) {
                node._html = String(v);
                if (v === '') {
                    node.childNodes.forEach(detach);
                    node.children.length = 0;
                    node.childNodes.length = 0;
                }
            },
        });
        nodes.push(node);
        return node;
    }
    const document = {
        createElement: create,
        head: null,
        body: null,
        activeElement: null,
        getElementById: function(id) {
            for (let i = 0; i < nodes.length; i++) if (nodes[i].id === id) return nodes[i];
            return null;
        },
        querySelectorAll: function() { return []; },
        addEventListener: function() {},
    };
    document.head = create('head');
    document.body = create('body');
    const state = { gets: 0, lag: opts.lag || 0, opens: [], hang: !!opts.hang, intervals: [] };
    const user = {
        peers: [],
        satsDisabled: !!opts.satsDisabled,
        bonusSpins: 2,
        hashBoosters: 1,
        streakFreezes: 0,
        hintTokens: 0,
        doubleXPCharges: 0,
        raffleEntries: 0,
        secondRigCharges: 0,
        spamHasherCharges: 0,
        ownedCosmetics: ['chat_flair'],
        cipherSatsBalance: 40,
    };
    function rowsFor(name, status) {
        if (name === 'keys' && status === 'inventory') {
            return [{ id: 'k1', label: 'F6', status: 'inventory' }];
        }
        if (name === 'keys' && status === 'sent') return [];
        if (name === 'locked_ciphers') return [{ id: 'c1', label: 'F6', status: 'inventory' }];
        if (name === 'gifts') return [{ id: 'g1', status: 'unopened' }];
        return [];
    }
    function snap(rows) {
        return {
            docs: rows.map(function(row) {
                return {
                    id: row.id,
                    data: function() {
                        const copy = Object.assign({}, row);
                        delete copy.id;
                        return copy;
                    },
                };
            }),
            empty: rows.length === 0,
            exists: true,
            size: rows.length,
            data: function() { return Object.assign({}, user); },
        };
    }
    function query(name, status) {
        const q = {
            where: function(field, op, value) {
                return query(name, field === 'status' ? value : status);
            },
            limit: function() { return q; },
            get: function() {
                state.gets++;
                if (state.hang) return new Promise(function() {});
                const result = snap(rowsFor(name, status));
                if (state.lag <= 0) return Promise.resolve(result);
                return new Promise(function(resolve) {
                    setTimeout(function() { resolve(result); }, state.lag);
                });
            },
        };
        return q;
    }
    const sandbox = {
        console: console,
        document: document,
        setInterval: function(fn) { state.intervals.push(fn); return state.intervals.length; },
        clearInterval: function() {},
        setTimeout: setTimeout,
        clearTimeout: clearTimeout,
        Date: Date,
        auth: { currentUser: opts.signedOut ? null : { uid: 'me', isAnonymous: false } },
        currentUser: user,
        _myPeers: new Set(),
        db: {
            collection: function(name) {
                return {
                    doc: function() {
                        return { get: function() { return query(name, null).get(); } };
                    },
                    where: function(field, op, value) {
                        return query(name, field === 'status' ? value : null);
                    },
                };
            },
        },
        addEventListener: function() {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'gifting.js'), 'utf8').replace('var INV_VIEW_TIMEOUT_MS = 12000;', 'var INV_VIEW_TIMEOUT_MS = ' + TIMEOUT_MS + ';'), sandbox);
    sandbox.openCipherWithMatch = function(cipherId, label) {
        state.opens.push({ cipherId: cipherId, label: label });
    };
    sandbox.showPostSpinGiftModal = function() {};
    function walk(node, visit) {
        if (!node) return;
        visit(node);
        (node.childNodes || []).forEach(function(child) { walk(child, visit); });
    }
    function text(node) {
        const out = [];
        walk(node, function(n) { if (n.textContent) out.push(n.textContent); });
        return out.join('\n');
    }
    function tab(label) {
        const host = document.getElementById('inventorySheetTabs');
        assert.ok(host, 'tab bar is missing');
        const found = (host.childNodes || []).filter(function(node) { return node.textContent === label; })[0];
        assert.ok(found, 'missing tab ' + label);
        return found;
    }
    return { sandbox: sandbox, document: document, state: state, text: text, tab: tab };
}


function bodyText(env) {
    return env.text(env.document.getElementById('inventorySheetBody'));
}
function findButton(node, label) {
    let hit = null;
    (function walk(n) {
        if (!n || hit) return;
        if (n.tagName === 'BUTTON' && n.textContent === label) { hit = n; return; }
        (n.childNodes || []).forEach(walk);
    })(node);
    return hit;
}

test('Ciphers: a read that never answers ends in a retry state, not "Loading inventory…" forever', async function() {
    const env = boot({ hang: true });
    env.sandbox._inventorySheetTab = 'ciphers';
    env.sandbox.openNookInventory();
    assert.ok(bodyText(env).indexOf('Loading inventory') !== -1, 'cold open shows the loading line first');
    await wait(TIMEOUT_MS * 3);
    const shown = bodyText(env);
    assert.ok(shown.indexOf('Loading inventory') === -1, 'still loading after the timeout: ' + shown);
    assert.ok(shown.indexOf('could not load') !== -1, 'no retry message: ' + shown);
    const again = findButton(env.document.getElementById('inventorySheetBody'), 'Try again');
    assert.ok(again, 'no Try again button');
    env.state.hang = false;
    again.onclick();
    await wait(20);
    assert.ok(bodyText(env).indexOf('You have the F6 key') !== -1, 'retry did not draw Ciphers: ' + bodyText(env));
});

test('Ciphers: a later open does not join the stuck read from an earlier open', async function() {
    const env = boot({ hang: true });
    env.sandbox._inventorySheetTab = 'ciphers';
    env.sandbox.openNookInventory();
    await wait(TIMEOUT_MS * 3);
    env.state.hang = false;
    env.sandbox.closeInventorySheet && env.sandbox.closeInventorySheet();
    const sheet = env.document.getElementById('inventorySheetOverlay');
    if (sheet && sheet.remove) sheet.remove();
    env.sandbox.openNookInventory();
    await wait(20);
    const shown = bodyText(env);
    assert.ok(shown.indexOf('Loading inventory') === -1, 'second open joined the hung read: ' + shown);
    assert.ok(shown.indexOf('You have the F6 key') !== -1, shown);
});

test('Ciphers: the Nook keys panel never leaves "Loading keys and ciphers…" up', async function() {
    const env = boot({ hang: true });
    env.sandbox._myPeers = null;
    env.sandbox.currentUser = null;
    env.sandbox._satsDisabled = undefined;
    const host = env.document.createElement('div');
    host.id = 'nookKeysCiphers';
    env.document.body.appendChild(host);
    const run = env.sandbox.renderKeysAndCiphersPanel(host);
    assert.ok(String(host.innerHTML).indexOf('Loading keys and ciphers') !== -1);
    await Promise.race([run, wait(TIMEOUT_MS * 3)]);
    assert.ok(String(host.innerHTML).indexOf('Loading keys and ciphers') === -1 || host.childNodes.length > 0, 'still loading: ' + host.innerHTML);
    const again = findButton(host, 'Try again');
    assert.ok(again, 'no Try again button on the keys panel');
    env.state.hang = false;
    again.onclick();
    await wait(20);
    assert.ok(env.text(host).indexOf('Locked ciphers') !== -1, 'retry did not draw the panel: ' + env.text(host));
});

test('Ciphers: opening before sign-in finished repaints once auth arrives', async function() {
    const env = boot({ signedOut: true });
    env.sandbox._inventorySheetTab = 'ciphers';
    env.sandbox.openNookInventory();
    assert.ok(bodyText(env).indexOf('Sign in') !== -1, bodyText(env));
    env.sandbox.auth.currentUser = { uid: 'me', isAnonymous: false };
    env.sandbox.checkPendingGifts = function() {};
    env.state.intervals.forEach(function(fn) { try { fn(); } catch (e) {} });
    await wait(20);
    assert.ok(bodyText(env).indexOf('You have the F6 key') !== -1, 'sheet stayed signed out: ' + bodyText(env));
});

// ─── 2. Donate XP in Settings > Sats ────────────────────────────────────────
const ranking = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');

function el(attrs) {
    const node = {
        attributes: Object.assign({}, attrs || {}),
        textContent: '',
        style: {},
        children: [],
        setAttribute: function(k, v) { node.attributes[k] = String(v); },
        getAttribute: function(k) { return Object.prototype.hasOwnProperty.call(node.attributes, k) ? node.attributes[k] : null; },
        querySelector: function(sel) { return sel === 'span' ? node.span : null; },
    };
    return node;
}
function donateDom(user) {
    const avail = el({ 'data-sats-charity-avail': '' });
    const breakdown = el({ 'data-sats-charity-breakdown': '' });
    const donatedTotal = el({ 'data-sats-donated-total': '' });
    const input = el({ id: 'satsCharityAmtInput' });
    input.value = '';
    const pcts = [5, 10, 25, 50, 100].map(function(p) {
        const b = el({ 'data-sats-charity-pct': String(p) });
        b.span = el();
        return b;
    });
    const modal = {
        querySelector: function(sel) {
            if (sel === '[data-sats-charity-avail]') return avail;
            if (sel === '[data-sats-charity-breakdown]') return breakdown;
            if (sel === '[data-sats-donated-total]') return donatedTotal;
            if (sel === '#satsCharityAmtInput') return input;
            return null;
        },
        querySelectorAll: function(sel) { return sel === '[data-sats-charity-pct]' ? pcts : []; },
    };
    return { modal: modal, avail: avail, breakdown: breakdown, donatedTotal: donatedTotal, input: input, pcts: pcts };
}

function donateSandbox(user, dom) {
    const calls = [];
    const pages = [];
    const sandbox = {
        console: console,
        Math: Math, Number: Number, parseInt: parseInt, isFinite: isFinite, String: String,
        currentUser: user,
        localStorage: { getItem: function() { return null; }, setItem: function() {} },
        showToast: function() {},
        showSettingsPage: function(t) { pages.push(t); },
        document: {
            getElementById: function(id) {
                if (id === 'usernameModal') return dom.modal;
                if (id === 'satsCharityAmtInput') return dom.input;
                if (id === 'satsCharityAnonToggle') return null;
                return null;
            },
            querySelector: function(sel) {
                if (sel.indexOf('#settingsModal') === 0) return null; // no such element in the app
                if (sel === '[onclick="window._satsCharitySubmit()"]') return null;
                return dom.modal.querySelector(sel);
            },
        },
        firebase: {
            functions: function() {
                return {
                    httpsCallable: function(name) {
                        return function(payload) {
                            calls.push({ name: name, payload: payload });
                            return Promise.resolve({ data: { newBadges: [], bonusPts: 0, donationTicket: 0 } });
                        };
                    },
                };
            },
        },
    };
    sandbox.window = sandbox;
    sandbox._satsSubTab = 'donate';
    vm.createContext(sandbox);
    const head = ranking.slice(ranking.indexOf('function spendableXp(user)'), ranking.indexOf("if (typeof escapeHtml !== 'function')"));
    const s = ranking.indexOf('        window._satsCharitySetAmt = function(amt) {');
    const e = ranking.indexOf('    // Load referral stats if on data tab');
    assert.ok(s > 0 && e > s, 'donate helpers not found');
    vm.runInContext(head + '\n' + ranking.slice(s, e).replace(/\n    }\s*$/, '\n'), sandbox);
    return { sandbox: sandbox, calls: calls, pages: pages };
}

test('Donate: render marks the breakdown line, quick % buttons and donated total for in-place updates', function() {
    const s = ranking.indexOf('// ===== DONATE XP SUB-TAB =====');
    const block = ranking.slice(s, ranking.indexOf('No XP Available to Donate', s));
    assert.ok(block.indexOf('data-sats-charity-breakdown') !== -1, 'breakdown line has no hook');
    assert.ok(block.indexOf('data-sats-charity-pct="') !== -1, 'quick % buttons have no hook');
    assert.ok(/html \+= '<div data-sats-donated-total/.test(block) && block.indexOf("if (pointsDonated > 0) {\n                    html += '<div data-sats-donated-total") === -1, 'donated total is only drawn when already > 0');
    assert.ok(ranking.indexOf("#settingsModal [data-sats") === -1, 'still patches the non-existent #settingsModal');
});

test('Donate: a successful donation updates Available, breakdown, % buttons and total right away', async function() {
    const user = { points: 2000, pointsClaimed: 500, pointsDonated: 0, pointsExchanged: 0, unclaimableXp: 500 };
    const dom = donateDom(user);
    const env = donateSandbox(user, dom);
    dom.input.value = '250';
    env.sandbox._satsCharitySubmit();
    await wait(5);
    assert.strictEqual(env.calls.length, 1);
    assert.strictEqual(env.calls[0].payload.amount, 250);
    assert.ok(dom.avail.textContent.indexOf('750 XP') !== -1, 'Available stayed stale: ' + dom.avail.textContent);
    assert.ok(dom.breakdown.textContent.indexOf('250 donated') !== -1, 'breakdown stale: ' + dom.breakdown.textContent);
    assert.ok(dom.donatedTotal.textContent.indexOf('250 XP already donated') !== -1, 'donated total stale: ' + dom.donatedTotal.textContent);
    const hundred = dom.pcts[4];
    assert.strictEqual(hundred.span.textContent, '750');
    assert.strictEqual(hundred.getAttribute('onclick'), 'window._satsCharitySetAmt(750)');
    assert.strictEqual(dom.pcts[2].span.textContent, '187');
    assert.strictEqual(Number(dom.input.max), 750);
});

test('Donate: the next donation in the same session uses the new balance', async function() {
    const user = { points: 2000, pointsClaimed: 500, pointsDonated: 0, pointsExchanged: 0, unclaimableXp: 500 };
    const dom = donateDom(user);
    const env = donateSandbox(user, dom);
    dom.input.value = '250';
    env.sandbox._satsCharitySubmit();
    await wait(5);
    // Tap 100%: the button now carries the new amount.
    const amt = Number(/\((\d+)\)/.exec(dom.pcts[4].getAttribute('onclick'))[1]);
    env.sandbox._satsCharitySetAmt(amt);
    env.sandbox._satsCharitySubmit();
    await wait(5);
    assert.strictEqual(env.calls.length, 2, 'second donation was blocked');
    assert.strictEqual(env.calls[1].payload.amount, 750);
    assert.ok(dom.avail.textContent.indexOf(' 0 XP') !== -1, dom.avail.textContent);
    assert.ok(env.pages.indexOf('sats') !== -1, 'empty balance did not redraw into the No XP card');
});

// ─── 3. Daily Spin: Awesome → Gifts, and wheel sound ────────────────────────
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

function awesomeChunk() {
    const s = app.indexOf("doneBtn.textContent = 'Awesome! 🎉';");
    const e = app.indexOf("if (!isBonusSpin) {\n                    Promise.resolve(startDailyGifts())", s);
    assert.ok(s > 0 && e > s, 'Awesome block not found');
    return app.slice(s, e);
}
function fakeNode() {
    const n = { style: {}, textContent: '', parentNode: null, children: [], disabled: false };
    n.appendChild = function(c) { c.parentNode = n; n.children.push(c); return c; };
    return n;
}
function runAwesome() {
    const calls = { modal: [], closed: 0, toasts: [] };
    let spinModal = { removed: false, remove: function() { spinModal.removed = true; } };
    const sandbox = {
        doneBtn: fakeNode(), wrap: fakeNode(), big: fakeNode(), line: fakeNode(), giftReady: fakeNode(), openGiftBtn: fakeNode(), resultDiv: fakeNode(),
        isBonusSpin: false, reward: {}, rewardText: 'x',
        notifySelfSpin: function() {},
        showToast: function(t) { calls.toasts.push(t); },
        _closeSpinModal: function() {
            calls.closed++;
            spinModal.remove();
            const d = sandbox.window._deferredSpinGifts;
            if (d && d.length) { sandbox.window._deferredSpinGifts = null; calls.modal.push(d); }
        },
        document: { getElementById: function(id) { return id === 'spinModal' && !spinModal.removed ? spinModal : null; } },
        Array: Array,
    };
    sandbox.window = sandbox;
    sandbox.showPostSpinGiftModal = function(g) { calls.modal.push(g); };
    vm.createContext(sandbox);
    const api = vm.runInContext('(function(){\n' + awesomeChunk() + '\nreturn { paint: paintSpinGifts };\n})()', sandbox);
    // Mirror the real DOM: removing the wheel detaches the result wrap.
    const realRemove = spinModal.remove;
    spinModal.remove = function() { realRemove(); sandbox.giftReady.parentNode = null; };
    return { sandbox: sandbox, api: api, calls: calls, modal: function() { return spinModal; } };
}

test('Spin: Awesome before gifts arrive closes the wheel and opens Gifts the moment they land', function() {
    const env = runAwesome();
    env.sandbox.doneBtn.onclick();
    assert.ok(env.modal().removed, 'wheel stayed open');
    assert.strictEqual(env.calls.modal.length, 0, 'nothing to show yet');
    env.api.paint({ giftsAdded: 2, gifts: [{ id: 'a' }, { id: 'b' }] });
    assert.strictEqual(env.calls.modal.length, 1, 'Gifts never opened after Awesome');
    assert.deepStrictEqual(env.calls.modal[0].map(function(g) { return g.id; }), ['a', 'b']);
    assert.ok(!env.sandbox._deferredSpinGifts, 'gifts left deferred');
});

test('Spin: Awesome after gifts arrived opens Gifts at once (no wait)', function() {
    const env = runAwesome();
    env.api.paint({ giftsAdded: 1, gifts: [{ id: 'g' }] });
    env.sandbox.doneBtn.onclick();
    assert.strictEqual(env.calls.closed, 1);
    assert.strictEqual(env.calls.modal.length, 1);
});

test('Spin: Awesome with no gifts coming just closes', function() {
    const env = runAwesome();
    env.sandbox.doneBtn.onclick();
    env.api.paint({ alreadyAwarded: true });
    assert.strictEqual(env.calls.modal.length, 0);
});

function soundSandbox(opts) {
    opts = opts || {};
    const made = [];
    function Ctx() {
        const ctx = this;
        ctx.state = opts.startState || 'suspended';
        ctx.currentTime = 42;
        ctx.resumes = 0;
        ctx.oscs = [];
        ctx.gains = [];
        ctx.destination = {};
        ctx.resume = function() { ctx.resumes++; ctx.state = 'running'; return Promise.resolve(); };
        ctx.createOscillator = function() {
            const o = { frequency: {}, connect: function() {}, start: function(t) { o.startAt = t; }, stop: function() {} };
            ctx.oscs.push(o);
            return o;
        };
        ctx.createGain = function() {
            const g = { events: [], connect: function() {} };
            g.gain = {
                set value(v) { g.events.push(['value', v]); },
                setValueAtTime: function(v, t) { g.events.push(['set', v, t]); },
                exponentialRampToValueAtTime: function(v, t) { g.events.push(['ramp', v, t]); },
            };
            ctx.gains.push(g);
            return g;
        };
        ctx.createBuffer = function() { return {}; };
        ctx.createBufferSource = function() { return { connect: function() {}, start: function() { ctx.silentStarts = (ctx.silentStarts || 0) + 1; } }; };
        made.push(ctx);
    }
    const store = { btc_audio: opts.audio };
    const sandbox = {
        Math: Math, isFinite: isFinite,
        AudioContext: Ctx,
        localStorage: { getItem: function(k) { return store[k] == null ? null : store[k]; } },
        document: { hidden: false },
        audioEnabled: opts.enabled,
        audioVolume: opts.volume,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const s = app.indexOf('// ---- Spin Wheel Sound');
    const e = app.indexOf('// Timechain TV Watch Time Tracker');
    const w = app.indexOf('window.playSpinWin = function()');
    const we = app.indexOf('// 🤖 AI Tools Panel', w);
    vm.runInContext(app.slice(s, e) + '\n' + app.slice(w, we), sandbox);
    return { sandbox: sandbox, made: made };
}

test('Spin sound: the SPIN tap unlocks audio before the wheel starts', function() {
    const s = app.indexOf("spinBtn.addEventListener('click', function() {");
    const handler = app.slice(s, app.indexOf("var serverSpinPromise", s));
    assert.ok(/unlockSpinAudio\(\)/.test(handler), 'SPIN tap does not unlock audio');
    const env = soundSandbox();
    assert.strictEqual(typeof env.sandbox.unlockSpinAudio, 'function');
    const ctx = env.sandbox.unlockSpinAudio();
    assert.ok(ctx && ctx.resumes === 1 && ctx.state === 'running', 'context not resumed in the tap');
    assert.strictEqual(ctx.silentStarts, 1, 'no silent unlock buffer');
});

test('Spin sound: ticks schedule an audible gain at the start time and resume a sleeping context', function() {
    const env = soundSandbox({ startState: 'running' });
    env.sandbox.unlockSpinAudio();
    const ctx = env.made[0];
    ctx.state = 'suspended'; // device slept between spins
    env.sandbox.playSpinTick();
    assert.ok(ctx.resumes >= 1, 'suspended context never resumed');
    const g = ctx.gains[ctx.gains.length - 1];
    assert.ok(g, 'no tick played');
    assert.strictEqual(g.events[0][0], 'set', 'gain is not scheduled before the ramp: ' + JSON.stringify(g.events));
    assert.ok(g.events[0][1] > 0.01 && g.events[0][2] === 42, JSON.stringify(g.events));
    assert.strictEqual(g.events[1][0], 'ramp');
    assert.strictEqual(env.made.length, 1, 'a new context per sound');
});

test('Spin sound: the win chime uses the same context with scheduled gain', function() {
    const env = soundSandbox({ startState: 'running' });
    env.sandbox.playSpinTick();
    env.sandbox.playSpinWin();
    assert.strictEqual(env.made.length, 1);
    const gains = env.made[0].gains.slice(1);
    assert.strictEqual(gains.length, 4);
    gains.forEach(function(g) { assert.strictEqual(g.events[0][0], 'set', JSON.stringify(g.events)); });
});

test('Spin sound: respects sound off and zero volume', function() {
    [{ audio: 'false' }, { enabled: false }, { volume: 0 }].forEach(function(o) {
        const env = soundSandbox(Object.assign({ startState: 'running' }, o));
        env.sandbox.playSpinTick();
        env.sandbox.playSpinWin();
        const oscs = env.made.reduce(function(n, c) { return n + c.oscs.length; }, 0);
        assert.strictEqual(oscs, 0, 'played with ' + JSON.stringify(o));
    });
});

(async function() {
    for (const run of queue) await run();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
