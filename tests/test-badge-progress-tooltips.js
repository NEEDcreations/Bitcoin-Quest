#!/usr/bin/env node
'use strict';
// Self-contained fake-DOM tests for Badges & Progress tooltips.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = process.env.BQ_TEST_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e.stack || e.message)); failed++; }
}

const decode = s => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k]));

function makeEnv(opts = {}) {
    let timers = [], timerId = 0, observers = [];
    class Node {
        constructor(tag) {
            this.nodeType = 1; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
            this.attrs = {}; this.style = {}; this.listeners = []; this._text = ''; this.hidden = false;
            this.rect = { left: 100, top: 100, width: 80, height: 18 };
        }
        get id() { return this.attrs.id || ''; }
        set id(v) { this.attrs.id = String(v); }
        get parentElement() { return this.parentNode; }
        setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
        removeAttribute(k) { delete this.attrs[k]; }
        appendChild(n) { if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = this; this.children.push(n); changed(); return n; }
        removeChild(n) { this.children = this.children.filter(c => c !== n); n.parentNode = null; changed(); return n; }
        contains(n) { for (let c = n; c; c = c.parentNode) if (c === this) return true; return false; }
        matches(sel) {
            if (sel === ':focus-visible') return true;
            return sel.split(',').some(part => {
                part = part.trim();
                if (!part) return false;
                const tokens = part.match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|^[\w-]+/g) || [];
                return tokens.every(t => {
                    if (t[0] === '#') return this.id === t.slice(1);
                    if (t[0] === '.') return (this.attrs.class || '').split(/\s+/).includes(t.slice(1));
                    if (t[0] === '[') {
                        const inner = t.slice(1, -1), eq = inner.indexOf('=');
                        if (eq < 0) return this.getAttribute(inner) !== null;
                        return this.getAttribute(inner.slice(0, eq)) === inner.slice(eq + 1).replace(/^["']|["']$/g, '');
                    }
                    return this.tagName.toLowerCase() === t.toLowerCase();
                });
            });
        }
        closest(sel) { for (let c = this; c; c = c.parentNode) if (c.nodeType === 1 && c.matches && c.matches(sel)) return c; return null; }
        all() { return this.children.flatMap(c => c.nodeType === 1 ? [c, ...c.all()] : []); }
        querySelectorAll(sel) { return this.all().filter(c => c.matches(sel)); }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        addEventListener(type, fn, o) {
            const capture = o === true || !!(o && o.capture);
            this.listeners.push({ type, fn, capture });
        }
        removeEventListener(type, fn) { this.listeners = this.listeners.filter(l => l.type !== type || l.fn !== fn); }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
        set textContent(v) { this.children.forEach(c => { c.parentNode = null; }); this.children = []; this._text = String(v); }
        set innerHTML(v) {
            this.children.forEach(c => { c.parentNode = null; });
            this.children = []; this._text = ''; this._html = String(v);
            parse(this, String(v)); changed();
        }
        get innerHTML() { return this._html || ''; }
        getBoundingClientRect() {
            if (this.id === 'pbpTooltip') {
                const w = parseFloat(this.style.width) || 260;
                return { left: parseFloat(this.style.left) || 0, top: parseFloat(this.style.top) || 0, width: w, height: 90,
                    right: (parseFloat(this.style.left) || 0) + w, bottom: (parseFloat(this.style.top) || 0) + 90 };
            }
            const r = this.rect;
            return Object.assign({ right: r.left + r.width, bottom: r.top + r.height }, r);
        }
        getClientRects() {
            for (let c = this; c; c = c.parentNode) if (c.hidden || (c.style && c.style.display === 'none')) return [];
            return document.body.contains(this) ? [this.getBoundingClientRect()] : [];
        }
        focus() {
            if (document.activeElement === this) return;
            const prev = document.activeElement;
            document.activeElement = this;
            if (prev && prev !== document.body) dispatch('focusout', prev, { relatedTarget: this });
            dispatch('focusin', this, { relatedTarget: prev });
        }
        blur() {
            if (document.activeElement !== this) return;
            document.activeElement = document.body;
            dispatch('focusout', this, { relatedTarget: null });
        }
    }
    class Text {
        constructor(t) { this.nodeType = 3; this._text = t; this.parentNode = null; }
        get textContent() { return this._text; }
        get parentElement() { return this.parentNode; }
    }
    function* tokenize(html) {
        let i = 0;
        while (i < html.length) {
            if (html[i] !== '<') {
                let end = html.indexOf('<', i);
                if (end < 0) end = html.length;
                yield { text: html.slice(i, end) };
                i = end;
                continue;
            }
            if (html.startsWith('<!--', i)) {
                const end = html.indexOf('-->', i + 4);
                if (end >= 0) { i = end + 3; continue; }
            }
            if (html.startsWith('<style>', i)) {
                const end = html.indexOf('</style>', i + 7);
                if (end >= 0) {
                    const stop = end + '</style>'.length;
                    yield { style: html.slice(i, stop) };
                    i = stop;
                    continue;
                }
            }
            let j = i + 1;
            const closing = html[j] === '/';
            if (closing) j++;
            const nameStart = j;
            if (/[a-zA-Z]/.test(html[j] || '')) {
                j++;
                while (j < html.length && /[\w-]/.test(html[j])) j++;
                const name = html.slice(nameStart, j);
                const attrStart = j;
                let quote = null;
                let valid = j < html.length && (html[j] === '>' || html[j] === '/' || /\s/.test(html[j]));
                if (valid) {
                    for (; j < html.length; j++) {
                        const ch = html[j];
                        if (quote) { if (ch === quote) quote = null; continue; }
                        if (ch === '"' || ch === "'") { quote = ch; continue; }
                        if (ch === '>') {
                            yield closing ? { close: name } : { open: name, attrs: html.slice(attrStart, j) };
                            i = j + 1;
                            break;
                        }
                    }
                    if (j < html.length) continue;
                }
            }
            yield { text: '<' };
            i++;
        }
    }
    function parse(parent, html) {
        const stack = [parent];
        for (const m of tokenize(html)) {
            const top = stack[stack.length - 1];
            if (m.style) { const n = new Node('style'); n._text = m.style; n.parentNode = top; top.children.push(n); continue; }
            if (m.close) {
                for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === m.close.toUpperCase()) { stack.length = i; break; }
                continue;
            }
            if (m.open) {
                const n = new Node(m.open);
                const ar = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
                for (const a of (m.attrs || '').matchAll(ar)) n.setAttribute(a[1], decode(a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : ''));
                n.parentNode = top; top.children.push(n); stack.push(n);
                continue;
            }
            if (m.text) { const t = new Text(decode(m.text)); t.parentNode = top; top.children.push(t); }
        }
    }
    function changed() { observers.forEach(o => { o.pending = true; }); }
    class MutationObserver {
        constructor(fn) { this.fn = fn; this.connected = false; }
        observe() { this.connected = true; if (!observers.includes(this)) observers.push(this); }
        disconnect() { this.connected = false; }
    }

    const document = new Node('#document');
    const body = document.appendChild(new Node('body'));
    document.body = body;
    document.documentElement = document;
    document.activeElement = body;
    document.createElement = tag => new Node(tag);
    document.getElementById = id => document.all().find(n => n.id === id) || null;
    const box = body.appendChild(new Node('div')); box.id = 'profileBadgeProgress';
    const outside = body.appendChild(new Node('button')); outside.id = 'outside';

    function dispatch(type, target, extra = {}) {
        const ev = Object.assign({ type, target, relatedTarget: null, defaultPrevented: false, stopped: false,
            preventDefault() { this.defaultPrevented = true; },
            stopPropagation() { this.stopped = true; },
            stopImmediatePropagation() { this.stopped = true; } }, extra);
        const chain = [];
        for (let c = target && target.nodeType === 3 ? target.parentNode : target; c; c = c.parentNode) chain.push(c);
        if (!chain.includes(document)) chain.push(document);
        const run = (node, capture) => {
            for (const l of node.listeners.slice()) {
                if (ev.stopped) return;
                if (l.type === type && l.capture === capture) l.fn.call(node, ev);
            }
        };
        for (let i = chain.length - 1; i >= 0 && !ev.stopped; i--) run(chain[i], true);
        for (let i = 0; i < chain.length && !ev.stopped; i++) {
            if (type === 'scroll' && chain[i] !== target && chain[i] !== document) continue;
            // Scroll does not bubble.
            if (type === 'scroll' && chain[i] === document && target !== document) continue;
            run(chain[i], false);
        }
        return ev;
    }

    const families = {};
    const labels = ['Explorer', 'Favor Contributor', 'Good Listener', 'Stacker', 'Nook Shopper', 'Sixth Badge', 'Seventh Badge'];
    labels.forEach((label, i) => {
        families['b' + i] = { label, emoji: '🧭', field: 'count', unitLabel: i === 0 ? 'topics visited' : 'days',
            how: i === 0 ? 'Open different topic channels in the archive.' : 'Do existing activity ' + i + '.',
            tiers: [[1, 10], [7, 50], [30, 150], [90, 500], [145, 2000]] };
    });
    if (opts.modify) opts.modify(families);
    const progress = { b0: { highest: 3, have: 84 } };
    const ctx = {
        console, document, Set, Object, Array, Math, Number, String, JSON, Date,
        innerWidth: opts.width || 1280, innerHeight: opts.height || 800,
        auth: { currentUser: { uid: 'me' } }, currentUser: { uid: 'me' },
        localStorage: { getItem: () => '[]' },
        setTimeout(fn) { const id = ++timerId; timers.push({ id, fn }); return id; },
        clearTimeout(id) { timers = timers.filter(t => t.id !== id); },
        BADGE_TIER_FAMILIES: families,
        BADGE_TIER_NAMES: ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond'].map(name => ({ name, color: '#fff' })),
        _badgeTierHighest(id) { return progress[id] || { highest: 0, have: id === 'b6' ? null : 0 }; }
    };
    ctx.window = ctx;
    if (!opts.noMutations) ctx.MutationObserver = MutationObserver;
    const win = { listeners: [] , addEventListener(type, fn) { this.listeners.push({ type, fn }); } };
    ctx.addEventListener = win.addEventListener.bind(win);
    if (!opts.legacy) ctx.PointerEvent = function PointerEvent() {};
    vm.createContext(ctx);
    const src = read('messaging.js');
    const startMarker = '// ---- Profile "Badge progress" section (batch 1223, fix #2) ----';
    let start = src.indexOf('// Shared tooltip for the Badge progress rows.');
    if (start < 0) start = src.indexOf(startMarker);
    const end = src.indexOf('// Look up a user profile by username', start);
    assert.ok(start >= 0 && end > start, 'badge progress renderer exists');
    vm.runInContext(src.slice(start, end), ctx, { filename: 'messaging.js' });

    const env = {
        ctx, document, body, box, outside, families, progress, dispatch,
        render(uid = 'me') { ctx._renderProfileBadgeProgress(uid, { uid }); },
        tip() { const t = document.getElementById('pbpTooltip'); return t && body.contains(t) ? t : null; },
        text() { const t = env.tip(); return t ? t.children.map(c => c.textContent).join(' | ') : ''; },
        flush() {
            for (let round = 0; round < 10; round++) {
                const q = timers; timers = [];
                q.forEach(t => t.fn());
                env.mutate();
                if (!timers.length) break;
            }
        },
        mutate() { observers.slice().forEach(o => { if (o.connected && o.pending) { o.pending = false; o.fn([]); } }); },
        hover(el) { dispatch(opts.legacy ? 'mouseover' : 'pointerover', el, { pointerType: opts.legacy ? undefined : 'mouse' }); },
        leave(el, to = outside) {
            dispatch(opts.legacy ? 'mouseout' : 'pointerout', el, { pointerType: opts.legacy ? undefined : 'mouse', relatedTarget: to });
            if (to && to !== outside) env.hover(to);
        },
        tap(el) {
            dispatch('pointerdown', el, { pointerType: 'touch' });
            dispatch('touchstart', el);
            dispatch('pointerover', el, { pointerType: 'touch' });
            if (opts.legacy) dispatch('mouseover', el);
            if (el.getAttribute('tabindex') !== null) el.focus();
            else if (document.activeElement && document.activeElement !== body) document.activeElement.blur();
            dispatch('click', el);
        },
        resize(w, h) { ctx.innerWidth = w; ctx.innerHeight = h; win.listeners.filter(l => l.type === 'resize').forEach(l => l.fn({ type: 'resize' })); }
    };
    env.render();
    return env;
}

function rowFor(scope, name) {
    const row = scope.querySelectorAll('.pbp-row').find(r => r.querySelector('.pbp-name').textContent === name);
    assert.ok(row, 'row ' + name);
    return row;
}

test('badge name and icon show the existing definition and metric', () => {
    const e = makeEnv();
    const row = rowFor(e.box, 'Explorer');
    for (const el of [row.querySelector('.pbp-name'), row.querySelector('.pbp-emoji')]) {
        e.hover(el);
        assert.strictEqual(e.text(), 'Explorer | Open different topic channels in the archive. | Tracks: topics visited · Current: 84.');
        assert.strictEqual(el.getAttribute('aria-describedby'), 'pbpTooltip');
        assert.strictEqual(e.tip().getAttribute('role'), 'tooltip');
        e.leave(el); e.flush();
        assert.strictEqual(e.tip(), null);
        assert.strictEqual(el.getAttribute('aria-describedby'), null);
    }
});

test('separate existing description and earning text are both used', () => {
    const e = makeEnv({ modify(f) { f.b0.description = 'Existing description.'; } });
    e.hover(rowFor(e.box, 'Explorer').querySelector('.pbp-name'));
    assert.ok(e.text().includes('Existing description. | Open different topic channels in the archive.'), e.text());
});

test('missing description falls back to the metric', () => {
    const e = makeEnv({ modify(f) { delete f.b0.how; } });
    e.hover(rowFor(e.box, 'Explorer').querySelector('.pbp-name'));
    assert.ok(e.text().includes('This badge tracks your topics visited.'), e.text());
    assert.ok(e.text().includes('First tier, Bronze: 1 topics visited.'), e.text());
});

test('each tier shows its name, threshold and earned or remaining state', () => {
    const e = makeEnv();
    const tiers = rowFor(e.box, 'Explorer').querySelectorAll('.pbp-t');
    const expected = [
        'Bronze: 1 topics visited | Explorer | Earned',
        'Silver: 7 topics visited | Explorer | Earned',
        'Gold: 30 topics visited | Explorer | Earned',
        'Platinum: 90 topics visited | Explorer | Not earned yet · 6 more topics visited needed',
        'Diamond: 145 topics visited | Explorer | Not earned yet · 61 more topics visited needed'
    ];
    assert.strictEqual(tiers.length, 5);
    tiers.forEach((t, i) => {
        e.hover(t);
        assert.strictEqual(e.text(), expected[i]);
        assert.strictEqual(t.getAttribute('aria-hidden'), null);
        assert.strictEqual(t.parentNode.getAttribute('role'), 'group');
    });
    e.hover(rowFor(e.box, 'Seventh Badge').querySelectorAll('.pbp-t')[0]);
    assert.strictEqual(e.text(), 'Bronze: 1 day | Seventh Badge | Not earned yet');
});

test('Nearly Completed, All badges and expanded Show all badges all have working tooltips', () => {
    const e = makeEnv();
    const rows = e.box.querySelectorAll('.pbp-row');
    const more = e.box.querySelector('[data-pbp-more]');
    assert.ok(more && more.hidden);
    const initial = rows.filter(r => !more.contains(r));
    assert.strictEqual(initial.length, 6, 'one nearly completed row plus five all-badge rows');
    const check = list => list.forEach(r => {
        const targets = r.querySelectorAll('[data-pbp-tip]');
        assert.strictEqual(targets.length, 7);
        targets.forEach(t => {
            e.hover(t);
            assert.ok(e.tip(), 'tooltip opens');
            assert.ok(e.text().includes(r.querySelector('.pbp-name').textContent), e.text());
        });
        assert.ok(e.tip());
    });
    check(initial);
    e.dispatch('click', e.box.querySelector('[data-pbp-toggle]'));
    assert.strictEqual(more.hidden, false);
    assert.strictEqual(more.querySelectorAll('.pbp-row').length, 2);
    check(more.querySelectorAll('.pbp-row'));
    e.dispatch('click', e.box.querySelector('[data-pbp-toggle]'));
    assert.strictEqual(more.hidden, true);
    assert.strictEqual(e.tip(), null);
});

test('every shipped badge family uses its existing earning text', () => {
    const data = { window: {} };
    vm.createContext(data);
    vm.runInContext(read('badge-tiers.data.js'), data);
    const shipped = data.window.BADGE_TIER_DATA.families;
    assert.ok(shipped.length > 100);
    const e = makeEnv({ modify(f) {
        Object.keys(f).forEach(k => delete f[k]);
        shipped.forEach(d => { f[d.id] = { label: d.label, emoji: d.emoji, unitLabel: d.unit, how: d.how, tiers: d.tiers.map(n => [n, 0]) }; });
    } });
    const rows = e.box.querySelectorAll('.pbp-row');
    shipped.forEach(d => {
        assert.ok(d.how && d.how.trim(), d.id + ' has earning text');
        const row = rows.find(r => r.querySelector('.pbp-name').textContent === d.label);
        assert.ok(row, d.label);
        const lines = JSON.parse(row.querySelector('.pbp-name').getAttribute('data-pbp-tip'));
        assert.ok(lines.includes(d.how.trim()), d.id);
    });
});

test('tooltip text is escaped in attributes and in the rendered tooltip', () => {
    const evil = '<img src=x onerror="alert(1)"> & \'quote\'';
    const e = makeEnv({ modify(f) {
        f.b0.label = evil; f.b0.emoji = '<b>x</b>'; f.b0.how = '<script>alert(2)<\/script>';
        f.b0.description = '<svg onload=alert(3)>'; f.b0.unitLabel = '<i>units</i>';
    } });
    e.ctx.BADGE_TIER_NAMES[3].name = '<u>Platinum</u>';
    e.render();
    const injected = ['img', 'script', 'svg', 'b', 'i', 'u'];
    assert.ok(!e.box.all().some(n => injected.includes(n.tagName.toLowerCase())), 'panel contains no injected markup');
    const lowerHtml = e.box.innerHTML.toLowerCase();
    assert.ok(!injected.some(tag => lowerHtml.includes('<' + tag + '>') || lowerHtml.includes('<' + tag + ' ')), 'panel contains no injected markup');
    const row = rowFor(e.box, evil);
    for (const el of [row.querySelector('.pbp-name'), row.querySelector('.pbp-emoji'), row.querySelectorAll('.pbp-t')[3]]) {
        e.hover(el);
        const tip = e.tip();
        assert.ok(tip);
        assert.ok(tip.all().every(n => n.tagName === 'DIV'), 'only plain div wrappers');
        assert.ok(tip.children.length > 0);
        assert.ok(e.text().includes(evil), e.text());
        assert.ok(tip.innerHTML.includes('&lt;img'), tip.innerHTML);
        assert.ok(!tip.innerHTML.includes('<img'), tip.innerHTML);
    }
});

for (const legacy of [false, true]) {
    test('touch tap shows, switches and hides on outside tap' + (legacy ? ' (legacy mouse events)' : ''), () => {
        const e = makeEnv({ width: 390, height: 844, legacy });
        const row = rowFor(e.box, 'Explorer');
        const name = row.querySelector('.pbp-name'), icon = row.querySelector('.pbp-emoji'), tier = row.querySelectorAll('.pbp-t')[3];
        e.tap(name);
        assert.ok(e.text().startsWith('Explorer | Open different'), e.text());
        e.flush();
        assert.ok(e.tip(), 'touch tooltip stays open');
        e.tap(tier);
        assert.ok(e.text().startsWith('Platinum: 90'), e.text());
        e.tap(icon);
        assert.ok(e.text().startsWith('Explorer |'), e.text());
        e.tap(e.outside);
        assert.strictEqual(e.tip(), null);
        const more = e.box.querySelector('[data-pbp-more]');
        e.tap(e.box.querySelector('[data-pbp-toggle]'));
        e.tap(more.querySelector('.pbp-name'));
        assert.ok(e.tip(), 'expanded row works on touch');
        e.tap(e.outside);
        assert.strictEqual(e.tip(), null);
    });
}

test('keyboard focus shows tooltips and blur or Escape hides them', () => {
    const e = makeEnv();
    const row = rowFor(e.box, 'Explorer');
    const name = row.querySelector('.pbp-name'), tier = row.querySelectorAll('.pbp-t')[4];
    assert.strictEqual(name.getAttribute('tabindex'), '0');
    assert.strictEqual(tier.getAttribute('tabindex'), '0');
    assert.strictEqual(row.querySelector('.pbp-emoji').getAttribute('tabindex'), null);
    name.focus();
    assert.ok(e.text().startsWith('Explorer | Open different'), e.text());
    tier.focus();
    assert.ok(e.text().startsWith('Diamond: 145'), e.text());
    e.dispatch('keydown', tier, { key: 'Escape' });
    assert.strictEqual(e.tip(), null);
    e.dispatch('keydown', tier, { key: 'Enter' });
    assert.ok(e.tip());
    tier.blur();
    assert.strictEqual(e.tip(), null);
});

test('tooltip stays within mobile and desktop viewports', () => {
    for (const [w, h] of [[320, 568], [390, 844], [1280, 800]]) {
        const e = makeEnv({ width: w, height: h });
        const el = rowFor(e.box, 'Explorer').querySelectorAll('.pbp-t')[4];
        for (const [left, top] of [[0, 0], [w - 18, 0], [0, h - 18], [w - 18, h - 18], [w / 2, h / 2]]) {
            el.rect = { left, top, width: 18, height: 18 };
            e.hover(el);
            e.ctx._pbpTooltip.hide();
            e.hover(el);
            const t = e.tip().getBoundingClientRect();
            assert.ok(t.left >= 8 && t.right <= w - 8, JSON.stringify({ w, h, left, top, t }));
            assert.ok(t.top >= 8 && t.bottom <= h - 8, JSON.stringify({ w, h, left, top, t }));
            if (top === h - 18) assert.ok(t.bottom <= top, 'opens above near the bottom');
            assert.strictEqual(e.tip().parentNode, e.body);
            assert.ok(e.tip().style.cssText.includes('position:fixed'));
        }
        el.rect = { left: w - 18, top: 100, width: 18, height: 18 };
        e.resize(320, 568);
        const t = e.tip();
        if (t) {
            const r = t.getBoundingClientRect();
            assert.ok(r.left >= 8 && r.right <= 312 && r.top >= 8 && r.bottom <= 560);
        }
    }
});

test('moving the mouse into the tooltip keeps it readable', () => {
    const e = makeEnv();
    const name = rowFor(e.box, 'Explorer').querySelector('.pbp-name');
    e.hover(name);
    e.leave(name, e.tip());
    e.flush();
    assert.ok(e.tip());
    e.leave(e.tip(), e.outside);
    e.flush();
    assert.strictEqual(e.tip(), null);
});

test('rerendering, removing the panel and hiding private progress close the tooltip', () => {
    const e = makeEnv();
    const listenerCount = e.document.listeners.length;
    e.hover(rowFor(e.box, 'Explorer').querySelector('.pbp-name'));
    e.render();
    assert.strictEqual(e.tip(), null);
    assert.strictEqual(e.document.listeners.length, listenerCount, 'listeners are not duplicated');
    e.hover(rowFor(e.box, 'Explorer').querySelector('.pbp-name'));
    e.box.id = 'profileBadgeProgress';
    e.render('someone-else');
    assert.strictEqual(e.box.innerHTML, '');
    assert.strictEqual(e.tip(), null);

    const e2 = makeEnv();
    e2.hover(rowFor(e2.box, 'Explorer').querySelector('.pbp-name'));
    assert.ok(e2.tip());
    e2.body.removeChild(e2.box);
    e2.mutate();
    assert.strictEqual(e2.tip(), null);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
