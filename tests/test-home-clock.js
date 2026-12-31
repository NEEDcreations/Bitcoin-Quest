#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const R = require(path.join(ROOT, 'reset-reminders.js'));
const C = require(path.join(ROOT, 'home-clock.js'));
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e.stack || e)); }
}
const ms = Date.parse;

function element(tag) {
  const e = {
    tagName: tag, children: [], attrs: {}, style: {}, title: '', hidden: false, scrollLeft: 0, _text: '',
    classList: { add(c) { this[c] = true; }, remove(c) { delete this[c]; }, contains(c) { return !!this[c]; } },
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); },
    set textContent(v) { this.children = []; this._text = String(v); }
  };
  return e;
}

async function boot(mode, deviceIso) {
  let device = ms(deviceIso || '2026-12-31T20:00:00Z'); // device clock is deliberately wrong
  const server = ms('2026-12-31T22:00:00Z');
  let timers = [], nextTimer = 1, calls = [];
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(device); }
    static now() { return device; }
  }
  const row = element('p'); row.id = 'homeOddsLinkRow';
  const head = element('head'), body = element('body'); body.appendChild(row);
  function find(e, id) {
    if (e.id === id) return e;
    for (const c of e.children) { const f = find(c, id); if (f) return f; }
    return null;
  }
  const document = {
    readyState: 'complete', hidden: false, head, body,
    createElement: element,
    createTextNode(t) { const e = element('#text'); e._text = t; return e; },
    getElementById(id) { return find(body, id) || find(head, id); },
    addEventListener() {}
  };
  const ctx = {
    document, Date: FakeDate, Intl, console, ResetReminders: R, AbortController,
    addEventListener() {},
    setTimeout(fn, delay) { const id = nextTimer++; timers.push({ id, fn, delay }); return id; },
    clearTimeout(id) { timers = timers.filter(t => t.id !== id); },
    fetch(url, init) {
      calls.push({ url, init });
      if (mode === 'fail') return Promise.reject(new Error('offline'));
      if (mode === 'hang') return new Promise(() => {});
      if (mode === 'slow') return new Promise(resolve => setTimeout(() => resolve({
        ok: true, headers: { get(k) { return k === 'Date' ? new Date(server).toUTCString() : null; } }
      }), 40));
      return Promise.resolve({
        ok: true,
        headers: { get(k) { return k === 'Date' ? (mode === 'missing' ? null : new Date(server).toUTCString()) : null; } }
      });
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('home-clock.js'), ctx);
  await new Promise(resolve => setImmediate(resolve));
  return {
    ctx, row, calls,
    get: id => document.getElementById(id),
    advance(delta) {
      device += delta;
      const due = timers.filter(t => t.delay <= 5000 && (delta >= 5000 || t.delay <= 1100));
      timers = timers.filter(t => !due.includes(t));
      due.forEach(t => t.fn());
    }
  };
}

(async function () {
  await test('both homepage copies load the deferred clock and hosting serves it', () => {
    const html = read('index.html');
    assert.strictEqual(html, read('404.html'));
    assert.ok(html.includes('<script src="/home-clock.js?v=20261231_v2963" defer><\/script>'));
    assert.ok(html.indexOf('/reset-reminders.js?') < html.indexOf('/home-clock.js?'));
    assert.ok(read('scripts/hosting-allowlist.txt').split('\n').includes('home-clock.js'));
    new vm.Script(read('home-clock.js'));
  });

  await test('daily and weekly countdowns match the server reset schedule', () => {
    const now = ms('2026-12-31T22:00:00Z');
    const items = C.upcoming(C.EVENTS, now, { ResetReminders: R });
    assert.strictEqual(items.length, 4);
    const daily = items.find(i => i.id === 'daily');
    const weekly = items.find(i => i.id === 'weekly');
    assert.strictEqual(daily.at, ms('2027-01-01T05:00:00Z'));
    assert.strictEqual(weekly.at, ms('2027-01-04T05:00:00Z'));
    assert.strictEqual(weekly.label, 'Weekly reset Mon');
    assert.ok(read('functions/index.js').includes("exports.resetWeeklyXP = onSchedule({ schedule: '0 5 * * 1', timeZone: 'UTC'"));
    assert.strictEqual(require('../functions/src/offsetDay.js').RESET_HOUR_UTC, R.BY_ID['daily-quests'].when.hour);
  });

  await test('resets roll forward at the boundary and stay fixed through daylight saving', () => {
    const a = C.upcoming(C.EVENTS, ms('2027-07-01T05:00:00Z'), { ResetReminders: R });
    assert.strictEqual(a.find(i => i.id === 'daily').at, ms('2027-07-02T05:00:00Z'));
    assert.strictEqual(a.find(i => i.id === 'weekly').at, ms('2027-07-05T05:00:00Z'));
    const r = C.upcoming(C.EVENTS, ms('2027-07-15T00:00:00Z'), { ResetReminders: R });
    assert.ok(r.length <= 4);
    assert.strictEqual(R.nextReset(R.BY_ID['raid-boss'].when, ms('2027-07-15T00:00:00Z')), ms('2027-08-01T17:00:00Z'));
  });

  await test('unknown, expired, and not-yet-started events are omitted', () => {
    const now = ms('2026-12-31T22:00:00Z');
    const w = { ResetReminders: R };
    assert.ok(!C.upcoming(C.EVENTS, now, w).some(i => i.id === 'ny-gift' || i.id === 'epoch'));
    w.bqNyPeerGift = { ENDS_AT_MS: ms('2027-01-03T05:00:00Z') };
    const gift = C.upcoming(C.EVENTS, ms('2027-01-03T04:00:00Z'), w).find(i => i.id === 'ny-gift');
    assert.ok(gift);
    const events = [
      { id: 'past', label: 'Past', at: now },
      { id: 'unknown', label: 'Unknown', at: null },
      { id: 'future', label: 'Future', at: now + 2000, startsAt: now + 1000 },
      { id: 'broken', provider() { throw new Error('x'); } },
      { id: 'live', label: 'Live ends', at: now + 9000 }
    ];
    assert.deepStrictEqual(C.upcoming(events, now, w).map(i => i.id), ['live']);
  });

  await test('active Favor and raid data are reused', () => {
    const now = ms('2026-12-31T22:00:00Z');
    const w = {
      ResetReminders: R,
      _resolveFavorState: () => ({ favorActive: true, favorEndBaseMs: now + 60000, bonusMinutes: 2 }),
      _raidActiveEndMs: now + 120000,
      document: { getElementById: id => id === 'raidHomeCountdown' ? {} : null }
    };
    const items = C.upcoming(C.EVENTS, now, w);
    assert.strictEqual(items.length, 4);
    assert.strictEqual(items.find(i => i.id === 'favor').at, now + 180000);
    assert.strictEqual(items.find(i => i.id === 'raid').at, now + 120000);
  });

  await test('one HEAD request synchronizes the clock, then local ticks continue', async () => {
    const b = await boot('ok');
    assert.strictEqual(b.calls.length, 1);
    assert.strictEqual(b.calls[0].url, '/robots.txt');
    assert.strictEqual(b.calls[0].init.method, 'HEAD');
    assert.strictEqual(b.calls[0].init.cache, 'no-store');
    assert.strictEqual(b.get('bqServerTime').textContent, '5:00:00 PM ET');
    const expected = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(new Date(ms('2026-12-31T20:00:00Z')));
    assert.strictEqual(b.get('bqLocalTime').textContent, expected);
    b.advance(1000);
    assert.strictEqual(b.get('bqServerTime').textContent, '5:00:01 PM ET');
    assert.strictEqual(b.calls.length, 1);
    assert.strictEqual(b.row.children.length, 1);
    assert.strictEqual(b.get('bqHomeCountdowns').children.length, 4);
  });

  for (const mode of ['fail', 'missing', 'hang']) {
    await test('falls back to an estimated Eastern time when sync is ' + mode, async () => {
      const b = await boot(mode);
      if (mode === 'hang') { b.advance(5000); assert.strictEqual(b.get('bqServerTime').textContent, '3:00:05 PM ET (estimated)'); return; }
      assert.strictEqual(b.get('bqServerTime').textContent, '3:00:00 PM ET (estimated)');
      assert.ok(b.get('bqLocalTime').textContent.length > 0);
    });
  }

  await test('a device clock that runs ahead does not skip the next reset after sync', async () => {
    // Server is 22:00 UTC Dec 31. Device is 6h ahead, past the Jan 1 00:00 UTC monthly XP reset.
    const b = await boot('slow', '2027-01-01T04:00:00Z');
    const before = [...b.get('bqHomeCountdowns').children].map(e => e.getAttribute('data-event'));
    assert.ok(!before.includes('monthly-xp'), 'device time is past the monthly reset: ' + before.join(','));
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.strictEqual(b.get('bqServerTime').textContent, '5:00:00 PM ET');
    const after = [...b.get('bqHomeCountdowns').children].map(e => e.getAttribute('data-event'));
    assert.ok(after.includes('monthly-xp'), 'monthly reset is back after server sync: ' + after.join(','));
    const monthly = [...b.get('bqHomeCountdowns').children].find(e => e.getAttribute('data-event') === 'monthly-xp');
    assert.ok(/Monthly XP reset in 1h 59m|Monthly XP reset in 2h 0m/.test(monthly.textContent), monthly.textContent);
  });

  await test('countdown formatting', () => {
    assert.strictEqual(C.remaining(0), '0s');
    assert.strictEqual(C.remaining(61000), '1m 1s');
    assert.strictEqual(C.remaining((7 * 60 + 12) * 60000), '7h 12m');
    assert.strictEqual(C.remaining(49 * 3600000), '2d 1h');
  });


  await test('New Years gift countdown stays visible while Favor and Monthly XP are both sooner', () => {
    const freshCtx = { console, Intl, Date };
    freshCtx.window = freshCtx;
    vm.createContext(freshCtx);
    vm.runInContext(read('home-clock.js'), freshCtx);
    const F = freshCtx.bqHomeClock;
    const now = ms('2026-12-31T22:50:00Z');
    const w = {
      ResetReminders: R,
      _resolveFavorState: () => ({ favorActive: true, favorEndBaseMs: now + 50 * 60000, bonusMinutes: 0 }),
      bqNyPeerGift: { ENDS_AT_MS: ms('2027-01-03T05:00:00Z') }
    };
    const items = F.upcoming(F.EVENTS, now, w);
    assert.strictEqual(items.length, 4);
    assert.ok(items.some(i => i.id === 'ny-gift'), 'ny-gift missing: ' + items.map(i => i.id).join(','));
  });

  await test('desktop Bitcoin card fills Price and Block from cache and live _btcData without waiting 30s', async () => {
    let device = ms('2026-12-31T22:00:00Z');
    const store = { btc_last_price: '49500', btc_last_height: '982500' };
    const listeners = {};
    const head = element('head'), body = element('body');
    const card = element('section'); card.id = 'bqRailBtcCard';
    const priceEl = element('strong'); priceEl.id = 'bqRailPrice'; priceEl.textContent = '—';
    const blockEl = element('strong'); blockEl.id = 'bqRailBlock'; blockEl.textContent = '—';
    const row = element('p'); row.id = 'homeOddsLinkRow';
    card.appendChild(priceEl); card.appendChild(blockEl); card.appendChild(row);
    body.appendChild(card);
    function find(e, id) {
      if (e.id === id) return e;
      for (const c of e.children) { const f = find(c, id); if (f) return f; }
      return null;
    }
    const document = {
      readyState: 'complete', hidden: false, head, body,
      documentElement: { classList: { contains() { return false; } } },
      createElement: element,
      createTextNode(t) { const e = element('#text'); e._text = t; return e; },
      getElementById(id) { return find(body, id) || find(head, id); },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
    };
    const ctx = {
      document, Date, Intl, console, ResetReminders: R, AbortController,
      innerWidth: 1366,
      localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = String(v); } },
      addEventListener() {},
      setTimeout() { return 1; },
      clearTimeout() {},
      fetch() { return Promise.resolve({ ok: true, headers: { get: k => k === 'Date' ? new Date(device).toUTCString() : null } }); }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('home-clock.js'), ctx);
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(priceEl.textContent, '$49,500', 'desktop price stayed ' + priceEl.textContent);
    assert.strictEqual(blockEl.textContent, '982,500', 'desktop block stayed ' + blockEl.textContent);
    ctx._btcData = { price: 49612.4, height: 982530 };
    (listeners['bq:btc-data'] || []).forEach(fn => fn());
    assert.strictEqual(priceEl.textContent, '$49,612');
    assert.strictEqual(blockEl.textContent, '982,530');
    assert.strictEqual(store.btc_last_price, '49612.4');
    assert.strictEqual(store.btc_last_height, '982530');
  });

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
