// Unit tests for Hash Booster UI, cooldown display, live banner sync,
// floating button concurrency guard, and cooldown-free copy (RLDA-238).
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const sfSrc = fs.readFileSync(path.join(root, 'satoshi-favor.js'), 'utf8');
const questsSrc = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
const giftSrc = fs.readFileSync(path.join(root, 'gifting.js'), 'utf8');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok ' + name);
  } catch (err) {
    failed++;
    console.error('  FAIL ' + name + ': ' + (err && err.message ? err.message : err));
  }
}

function makeEl(id) {
  return {
    id,
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    disabled: false,
    children: [],
    parentNode: null,
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c) { c.parentNode = this; this.children.push(c); return c; },
    remove() { this.parentNode = null; },
    querySelector() { return null; },
  };
}

function createFavorEnv(opts) {
  const elements = {};
  const addEl = (id) => { const e = makeEl(id); elements[id] = e; return e; };
  const toasts = [];
  let hashCalls = 0;
  let releaseHash = null;

  const doc = {
    body: makeEl('body'),
    head: makeEl('head'),
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,
    addEventListener: () => {},
  };

  const sandbox = {
    console,
    Date,
    Math,
    Number,
    isFinite,
    parseInt,
    setTimeout: (fn) => { return 1; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } },
    document: doc,
    window: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    currentUser: { uid: 'u1', username: 'j4y3', hashBoosters: 2, hashBoosterHashes: opts.boosterHashes || 0 },
    auth: { currentUser: { uid: 'u1', isAnonymous: false } },
    db: (() => {
      const q = {
        where: () => q,
        orderBy: () => q,
        limit: () => q,
        get: () => Promise.resolve({ empty: true, docs: [], exists: true, data: () => ({ hashBoosterHashes: sandbox.currentUser.hashBoosterHashes }) }),
        onSnapshot: () => () => {},
        doc: () => q,
        collection: () => q,
      };
      return { collection: () => q };
    })(),
    firebase: {
      functions: () => ({
        httpsCallable: (name) => {
          if (name === 'hashForFavor') {
            return async () => {
              hashCalls++;
              if (opts.holdHash) {
                await new Promise((r) => { releaseHash = r; });
              }
              return { data: { value: 500000, isWinner: false, hashId: 'h' + hashCalls } };
            };
          }
          return async () => ({ data: {} });
        },
      }),
    },
    showToast: (m) => toasts.push(m),
    bqModeAllows: opts.bqModeAllows || (() => true),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sfSrc, sandbox, { filename: 'satoshi-favor.js' });

  return {
    sandbox,
    elements,
    addEl,
    toasts,
    getHashCalls: () => hashCalls,
    releaseHash: () => { if (releaseHash) { const r = releaseHash; releaseHash = null; r(); } },
  };
}

(async () => {
  console.log('Running test-hash-booster-ui.js...');

  await test('banner renders even when favorBanner mode gate is false and updates live via _sfUpdateBoosterUI', () => {
    const env = createFavorEnv({ boosterHashes: 100, bqModeAllows: (id) => id !== 'favorBanner' });
    assert.strictEqual(typeof env.sandbox._sfUpdateBoosterUI, 'function');

    const banner = env.addEl('sfBoosterBanner');
    env.sandbox._sfUpdateBoosterUI();
    assert.strictEqual(banner.style.display, '');
    assert.ok(banner.textContent.includes('100 cooldown-free hashes left'), 'got: ' + banner.textContent);

    env.sandbox.currentUser.hashBoosterHashes = 1;
    env.sandbox._sfUpdateBoosterUI();
    assert.ok(banner.textContent.includes('1 cooldown-free hash left'), 'singular form expected, got: ' + banner.textContent);

    env.sandbox.currentUser.hashBoosterHashes = 0;
    env.sandbox._sfUpdateBoosterUI();
    assert.strictEqual(banner.style.display, 'none');
  });

  await test('updateCooldownDisplay shows booster badge instead of red cooldown timer while booster is active', () => {
    const env = createFavorEnv({ boosterHashes: 87 });
    const cd1 = env.addEl('hashCooldown');
    const cd2 = env.addEl('hashCooldown2');

    env.sandbox._sfUpdateBoosterUI();
    assert.strictEqual(cd1.textContent, '⚡ 87 booster');
    assert.strictEqual(cd1.style.color, '#f7931a');
    assert.strictEqual(cd2.textContent, '⚡ 87 booster');
    assert.strictEqual(cd2.style.color, '#f7931a');

    // Once booster hits 0, falls back to normal rate display
    env.sandbox.currentUser.hashBoosterHashes = 0;
    env.sandbox._sfUpdateBoosterUI();
    assert.ok(cd1.textContent.includes('/'), 'expected normal rate display, got: ' + cd1.textContent);
  });

  await test('floating hash button shows booster count at full opacity instead of dimming/countdown', () => {
    const env = createFavorEnv({ boosterHashes: 42 });
    const btn = env.addEl('sfFloatBtn');
    const label = env.addEl('sfFloatLabel');

    env.sandbox._sfUpdateBoosterUI();
    assert.strictEqual(label.textContent, '⚡ 42');
    assert.strictEqual(btn.style.opacity, '1');
  });

  await test('_sfFloatHash serializes rapid taps with an in-flight guard and decrements booster count', async () => {
    // Source-level + runtime check of _sfFloatHashing lock
    assert.ok(sfSrc.includes('var _sfFloatHashing = false;'), 'missing _sfFloatHashing guard');
    assert.ok(sfSrc.includes('if (_sfFloatHashing) return;'), 'missing early return when in flight');

    // Inject favorState.favorActive = true via a tiny hook on the IIFE source
    const activeSfSrc = sfSrc.replace('let favorState = null;', 'let favorState = { favorActive: true, currentCycleId: "c1", totalHashes: 0 };');
    const env = createFavorEnv({ boosterHashes: 100, holdHash: true });
    vm.runInContext(activeSfSrc, env.sandbox, { filename: 'satoshi-favor-active.js' });
    const banner = env.addEl('sfBoosterBanner');
    env.addEl('sfFloatBtn');
    env.addEl('sfFloatLabel');

    const p1 = env.sandbox._sfFloatHash();
    const p2 = env.sandbox._sfFloatHash(); // should be ignored while p1 is in flight
    const p3 = env.sandbox._sfFloatHash(); // should be ignored while p1 is in flight

    await Promise.resolve();
    assert.strictEqual(env.getHashCalls(), 1, 'rapid taps must not fire concurrent hashForFavor calls');

    env.releaseHash();
    await Promise.all([p1, p2, p3]);
    assert.strictEqual(env.sandbox.currentUser.hashBoosterHashes, 99);
    assert.ok(banner.textContent.includes('99 cooldown-free hashes left'), 'banner should update to 99, got: ' + banner.textContent);
  });

  await test('quests.js and gifting.js copy says cooldown-free hashes (not misleading instant hashes) and calls _sfUpdateBoosterUI', () => {
    assert.ok(!questsSrc.includes('+100 instant hashes'), 'quests.js shop should not say "+100 instant hashes"');
    assert.ok(!questsSrc.includes('100 instant hashes ready'), 'quests.js toast should not say "100 instant hashes ready"');
    assert.ok(questsSrc.includes('window._sfUpdateBoosterUI'), 'quests.js _nookActivateHashBooster must call _sfUpdateBoosterUI');
    assert.ok(giftSrc.includes('cooldown-free hashes'), 'gifting.js note should clarify cooldown-free hashes');
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
