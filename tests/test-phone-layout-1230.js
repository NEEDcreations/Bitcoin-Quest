const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const MARKER = '// Timechain TV phone channel picker';

class El {
  constructor(id, doc) {
    this.id = id; this.doc = doc; this.children = []; this.parentNode = null;
    this.attrs = {}; this.events = {}; this.textContent = ''; this.scrollTop = 0;
    const set = new Set();
    this.classList = {
      toggle(c, on) { if (on) set.add(c); else set.delete(c); },
      contains(c) { return set.has(c); }
    };
  }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.children.splice(c.parentNode.children.indexOf(c), 1);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    c.parentNode = this; return c;
  }
  get nextSibling() { if (!this.parentNode) return null; const a = this.parentNode.children; return a[a.indexOf(this) + 1] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  set innerHTML(v) {
    for (const m of v.matchAll(/<(span|button)([^>]*)>([^<]*)</g)) {
      const id = /id="([^"]+)"/.exec(m[2])[1];
      const e = new El(id, this.doc);
      for (const a of m[2].matchAll(/([a-z-]+)="([^"]*)"/g)) e.attrs[a[1]] = a[2];
      e.tagName = m[1].toUpperCase(); e.textContent = m[3]; this.appendChild(e);
    }
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(k, f) { (this.events[k] ||= []).push(f); }
  fire(k, ev = {}) { for (const f of this.events[k] || []) f(ev); }
  querySelector(s) { const e = this.doc.getElementById(s.slice(1)); return e; }
  querySelectorAll() { return find(this, e => e.getAttribute('data-station-id') !== null); }
  closest(s) {
    const ids = s.split(',').map(x => x.trim().slice(1));
    for (let e = this; e; e = e.parentNode) if (ids.includes(e.id)) return e;
    return null;
  }
  focus() { this.doc.activeElement = this; }
  getBoundingClientRect() { return { top: this.id === 'row-b' ? 200 : 0 }; }
}
function find(e, fn, out = []) {
  if (!e) return out;
  if (fn(e)) out.push(e);
  for (const c of e.children) find(c, fn, out);
  return out;
}

function env(opts = {}) {
  const store = opts.store || {};
  const doc = { events: {}, addEventListener(k, f) { (this.events[k] ||= []).push(f); }, fire(k, ev) { for (const f of this.events[k] || []) f(ev); } };
  doc.body = new El('body', doc); doc.head = new El('head', doc);
  doc.createElement = () => new El('', doc);
  doc.getElementById = id => find(doc.body, e => e.id === id)[0] || find(doc.head, e => e.id === id)[0] || null;
  let current = 'a', renders = 0;
  const changes = [];
  const mq = { matches: opts.phone !== false, addEventListener(k, f) { changes.push(f); } };
  const win = {
    matchMedia: () => mq,
    localStorage: {
      getItem(k) { if (opts.blocked) throw Error('blocked'); return k in store ? store[k] : null; },
      setItem(k, v) { if (opts.blocked) throw Error('blocked'); store[k] = v; }
    },
    tctvCurrentStation: () => current,
    tctvStationCatalog: () => [{ n: 0, id: 'a', name: 'Alpha' }, { n: 1, id: 'b', name: '<b>Beta</b>' }],
    switchStation(id) { current = id; return 'switched'; },
    renderTimechainTV() {
      renders++;
      const old = doc.getElementById('tctv-page');
      if (old) doc.body.children.splice(doc.body.children.indexOf(old), 1);
      const el = id => new El(id, doc);
      const page = el('tctv-page'), grid = el('tctv-epg-wrapper');
      page.appendChild(el('tctv-sticky-header')); page.appendChild(grid);
      for (const id of ['a', 'b']) { const r = el('row-' + id); r.setAttribute('data-station-id', id); grid.appendChild(r); }
      grid.appendChild(el('tctv-ad-mobile')); grid.appendChild(el('tctv-disclaimer')); grid.appendChild(el('spacer'));
      doc.body.appendChild(page);
      return 'rendered';
    }
  };
  win.window = win; win.document = doc;
  const tv = read('timechain-tv.js');
  const start = tv.indexOf(MARKER);
  assert(start >= 0, 'collapsible channel picker missing');
  vm.runInNewContext(tv.slice(start), win);
  return { win, doc, store, $: id => doc.getElementById(id),
    resize(phone) { mq.matches = phone; changes.forEach(f => f()); },
    renders: () => renders };
}

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); }
}
const collapsed = e => e.$('tctv-page').classList.contains('tctv-channels-collapsed');

test('phones start collapsed with the current channel and an accessible toggle', () => {
  const e = env();
  assert.strictEqual(e.win.renderTimechainTV(), 'rendered');
  assert(collapsed(e));
  assert.strictEqual(e.$('tctv-channel-current').textContent, '0 · Alpha');
  const b = e.$('tctv-channel-toggle');
  assert.strictEqual(b.tagName, 'BUTTON');
  assert.strictEqual(b.getAttribute('type'), 'button');
  assert.strictEqual(b.getAttribute('aria-controls'), 'tctv-epg-wrapper');
  assert.strictEqual(b.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(e.$('tctv-epg-wrapper').getAttribute('aria-hidden'), 'true');
  assert.strictEqual(e.$('tctv-disclaimer').parentNode.id, 'tctv-page');
});

test('toggle opens the existing grid, restores the disclaimer, and remembers the choice', () => {
  const store = {};
  const e = env({ store });
  e.win.renderTimechainTV();
  const player = e.$('tctv-sticky-header');
  e.$('tctv-channel-toggle').fire('click');
  assert(!collapsed(e));
  assert.strictEqual(e.$('tctv-channel-toggle').getAttribute('aria-expanded'), 'true');
  assert.strictEqual(e.$('tctv-epg-wrapper').getAttribute('aria-hidden'), null);
  assert.strictEqual(e.$('tctv-epg-wrapper').getAttribute('inert'), null);
  assert.deepStrictEqual(e.$('tctv-epg-wrapper').children.slice(-3).map(x => x.id), ['tctv-ad-mobile', 'tctv-disclaimer', 'spacer']);
  assert.strictEqual(e.$('tctv-sticky-header'), player);
  assert.strictEqual(e.renders(), 1);
  assert.strictEqual(store.tctv_channels_open, '1');
  const again = env({ store });
  again.win.renderTimechainTV();
  assert(!collapsed(again));
});

test('channel changes update the label and rerendering keeps one bar', () => {
  const e = env();
  e.win.renderTimechainTV();
  assert.strictEqual(e.win.switchStation('b'), 'switched');
  assert.strictEqual(e.$('tctv-channel-current').textContent, '1 · <b>Beta</b>');
  e.win.renderTimechainTV();
  assert.strictEqual(find(e.doc.body, x => x.id === 'tctv-channel-bar').length, 1);
  assert(collapsed(e));
  assert.strictEqual(e.$('tctv-channel-current').textContent, '1 · <b>Beta</b>');
});

test('Escape closes the open guide and returns focus to the toggle', () => {
  const e = env();
  e.win.renderTimechainTV();
  e.$('tctv-channel-toggle').fire('click');
  let prevented = false;
  e.doc.fire('keydown', { key: 'Escape', target: e.$('row-a'), preventDefault() { prevented = true; }, stopPropagation() {} });
  assert(prevented && collapsed(e));
  assert.strictEqual(e.doc.activeElement, e.$('tctv-channel-toggle'));
  assert.strictEqual(e.store.tctv_channels_open, '0');
});

test('desktop keeps the guide visible across resizes', () => {
  const e = env({ phone: false });
  e.win.renderTimechainTV();
  assert(!collapsed(e));
  assert.strictEqual(e.$('tctv-disclaimer').parentNode.id, 'tctv-epg-wrapper');
  e.resize(true); assert(collapsed(e));
  e.resize(false); assert(!collapsed(e));
  assert.strictEqual(e.$('tctv-epg-wrapper').getAttribute('aria-hidden'), null);
});

test('blocked storage still allows opening and closing', () => {
  const e = env({ blocked: true });
  e.win.renderTimechainTV();
  assert(collapsed(e));
  e.$('tctv-channel-toggle').fire('click'); assert(!collapsed(e));
  e.$('tctv-channel-toggle').fire('click'); assert(collapsed(e));
});

test('phone banners, alerts and dialogs clear the navigation and use dynamic height', () => {
  const html = read('index.html');
  const start = html.indexOf('/* Phone layout: keep banners');
  assert(start >= 0, 'phone layout CSS missing');
  const css = html.slice(start, html.indexOf('</style>', start));
  assert(css.includes('@media (max-width: 900px)'));
  for (const id of ['pwaInstallBanner', '_swUpdateBanner', 'guideReturnFloat']) assert(css.includes('html body #' + id));
  assert(css.includes('var(--fab-bottom'));
  assert(css.includes('html body #notifPanel'));
  assert(css.includes('env(safe-area-inset-bottom, 0px)'));
  assert(css.includes('100dvh - 140px'));
});

test('embedded chat uses dvh after the vh fallback', () => {
  const chat = read('global-chat.js');
  const m = /height:calc\(100(d?vh) - 120px - env\(safe-area-inset-top, 0px\)\);height:calc\(100(d?vh) - 120px/.exec(chat);
  assert(m);
  assert.deepStrictEqual([m[1], m[2]], ['vh', 'dvh']);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
