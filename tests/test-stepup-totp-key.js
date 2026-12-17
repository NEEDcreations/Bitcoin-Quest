// Every deployed Cloud Function that can reach requireAdminStepUp,
// requireFreshStepUp or acceptTotp (directly, through a helper, through an
// injected callback, or through service().claim) must bind the Secret Manager
// secret TOTP_ENCRYPTION_KEY. Without it, decrypting the stored authenticator
// secret fails with missing-key and the call returns
// "Authenticator is temporarily unavailable." (adminAccountLocks unlock on
// staging, Dec 17 2026).
//
// Static source analysis only: tokenizes functions/**/*.js (no node_modules,
// no scripts), builds a function-level call graph, follows helpers, default
// step-up callbacks, callbacks injected through deps/options keys, and
// service().claim dispatch, then maps functions/index.js exports to handlers.
// Loads functions/index.js offline to read each export's bound secrets.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// ---- from tokenize.js

'use strict';
// Static reachability: which exported Cloud Functions can reach
// requireAdminStepUp / requireFreshStepUp / acceptTotp (directly or through
// helpers), and whether each one binds TOTP_ENCRYPTION_KEY.


function listFiles(root) {
    const out = [];
    (function walk(d) {
        fs.readdirSync(d).forEach(function (f) {
            if (f === 'node_modules' || f.startsWith('.')) return;
            const p = path.join(d, f);
            if (fs.statSync(p).isDirectory()) walk(p);
            else if (p.endsWith('.js')) out.push(p);
        });
    })(root);
    return out;
}

// Tokenize JS: identifiers, punctuation, and a marker for literals.
function tokenize(src) {
    const toks = [];
    let i = 0;
    const n = src.length;
    let prevSig = null; // previous significant token, for regex detection
    function regexAllowed() {
        if (!prevSig) return true;
        if (prevSig.type === 'id') return ['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await'].indexOf(prevSig.v) !== -1;
        if (prevSig.type === 'lit') return false;
        return [')', ']'].indexOf(prevSig.v) === -1;
    }
    while (i < n) {
        const c = src[i];
        if (/\s/.test(c)) { i++; continue; }
        if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
        if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < n && src[j] !== c) { if (src[j] === '\\') j++; j++; }
            const t = { type: 'str', v: src.slice(i + 1, j) };
            toks.push(t); prevSig = { type: 'lit' }; i = j + 1; continue;
        }
        if (c === '\x60') {
            // template literal: keep raw text; nested expressions treated as text (fine for this codebase's sinks)
            let j = i + 1; let depth = 0;
            while (j < n) {
                if (src[j] === '\\') { j += 2; continue; }
                if (src[j] === '$' && src[j + 1] === '{') depth++;
                if (depth > 0 && src[j] === '}') depth--;
                if (src[j] === '\x60' && depth === 0) break;
                j++;
            }
            toks.push({ type: 'str', v: src.slice(i + 1, j) }); prevSig = { type: 'lit' }; i = j + 1; continue;
        }
        if (c === '/' && regexAllowed()) {
            let j = i + 1; let cls = false;
            while (j < n) {
                if (src[j] === '\\') { j += 2; continue; }
                if (src[j] === '[') cls = true;
                else if (src[j] === ']') cls = false;
                else if (src[j] === '/' && !cls) break;
                else if (src[j] === '\n') break;
                j++;
            }
            j++;
            while (j < n && /[a-z]/.test(src[j])) j++;
            toks.push({ type: 'lit', v: 're' }); prevSig = { type: 'lit' }; i = j; continue;
        }
        if (/[A-Za-z_$]/.test(c)) {
            let j = i + 1;
            while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
            const t = { type: 'id', v: src.slice(i, j) };
            toks.push(t); prevSig = t; i = j; continue;
        }
        if (/[0-9]/.test(c)) {
            let j = i + 1;
            while (j < n && /[0-9a-fA-FxXoObBn._]/.test(src[j])) j++;
            toks.push({ type: 'lit', v: src.slice(i, j) }); prevSig = { type: 'lit' }; i = j; continue;
        }
        const t = { type: 'p', v: c };
        toks.push(t); prevSig = t; i++;
    }
    return toks;
}


// ---- from graph.js
'use strict';

const SINKS = new Set(['requireAdminStepUp', 'requireFreshStepUp', 'acceptTotp']);

function sourceFiles(fnRoot) {
    const out = [];
    (function walk(d) {
        fs.readdirSync(d).forEach(function (f) {
            if (f === 'node_modules' || f === 'scripts' || f.startsWith('.')) return;
            const p = path.join(d, f);
            if (fs.statSync(p).isDirectory()) walk(p);
            else if (p.endsWith('.js')) out.push(p);
        });
    })(fnRoot);
    return out;
}

function matchClose(toks, open) {
    let depth = 0;
    for (let i = open; i < toks.length; i++) {
        if (toks[i].type !== 'p') continue;
        const v = toks[i].v;
        if (v === '{' || v === '(' || v === '[') depth++;
        else if (v === '}' || v === ')' || v === ']') { depth--; if (depth === 0) return i; }
    }
    return toks.length - 1;
}
function matchOpen(toks, close) {
    let depth = 0;
    for (let i = close; i >= 0; i--) {
        if (toks[i].type !== 'p') continue;
        const v = toks[i].v;
        if (v === '}' || v === ')' || v === ']') depth++;
        else if (v === '{' || v === '(' || v === '[') { depth--; if (depth === 0) return i; }
    }
    return 0;
}

function build(fnRoot) {
    const mods = {};
    sourceFiles(fnRoot).forEach(function (f) {
        mods[f] = { file: f, toks: tokenize(fs.readFileSync(f, 'utf8')), units: [], top: {}, requires: {}, exportsNamed: {}, exportAll: null };
    });
    function resolveReq(from, spec) {
        if (!spec || spec[0] !== '.') return null;
        const p = path.resolve(path.dirname(from), spec);
        if (mods[p]) return p;
        if (mods[p + '.js']) return p + '.js';
        if (mods[path.join(p, 'index.js')]) return path.join(p, 'index.js');
        return null;
    }
    let uid = 0;
    function prev0(t, i) { return t[i - 1]; }
    function newUnit(m, name, kind, parent) {
        const u = { id: uid++, mod: m, name: name, kind: kind, parent: parent, pos: -1, calls: new Set(), refs: new Set(), props: [], strings: new Set(), assigns: {}, keys: [], anon: [], callsites: [], returnedNames: new Set() };
        m.units.push(u);
        return u;
    }
    function assignedName(t, at) {
        let k = at - 1;
        if (t[k] && t[k].type === 'id' && t[k].v === 'async') k--;
        if (t[k] && t[k].v === '=' && t[k - 1] && t[k - 1].type === 'id' && t[k - 2] && t[k - 2].v !== '.' ) return t[k - 1].v;
        if (t[k] && t[k].v === '=' && t[k - 1] && t[k - 1].type === 'id' && t[k - 2] && t[k - 2].v === '.') return t[k - 1].v === 'exports' ? null : null;
        if (t[k] && t[k].v === ':' && t[k - 1] && (t[k - 1].type === 'id' || t[k - 1].type === 'str')) return t[k - 1].v;
        // const NAME = opts.x || async function ...   /   return async function ...
        {
            let j = k;
            while (j > 0 && t[j] && t[j].type === 'p' && ['(', '|'].indexOf(t[j].v) !== -1) j--;
            if (j !== k) {
                // skip back over a default expression: NAME = options.x || ( async function
                let q = j; let guard = 0;
                while (q > 0 && guard < 20 && !(t[q].v === '=' && t[q].type === 'p') && !(t[q].type === 'p' && [';', '{', '}', ','].indexOf(t[q].v) !== -1)) { q--; guard++; }
                if (t[q] && t[q].v === '=' && t[q - 1] && t[q - 1].type === 'id') return t[q - 1].v;
            }
            // returned arrow/function from a named function: function defaultStepUp(name) { return async function ...
            if (t[k] && t[k].type === 'id' && t[k].v === 'return') return '@returned';
            if (t[k] && t[k].type === 'id' && t[k].v === 'return' && t[k - 1] && t[k - 1].v === '{') {
                // function enclosing: find its name
            }
        }
        // object key:  stepUp: async function ...
        if (t[k] && t[k].v === ':' && t[k - 1] && (t[k - 1].type === 'id' || t[k - 1].type === 'str')) return t[k - 1].v;
        // handler passed as an argument: NAME = ....onCall(async function ...
        if (t[k] && t[k].v === '(') {
            let j = k; let steps = 0;
            while (j > 0 && steps < 40) {
                j--; steps++;
                if (t[j].type === 'p' && t[j].v === ';') break;
                if (t[j].type === 'p' && [')', ']', '}'].indexOf(t[j].v) !== -1) { j = matchOpen(t, j); continue; }
                if (t[j].type === 'p' && (t[j].v === '{' || t[j].v === '(' || t[j].v === '[')) break;
                if (t[j].v === '=' && t[j - 1] && t[j - 1].type === 'id' && (!t[j + 1] || t[j + 1].v !== '=') && (!t[j - 2] || t[j - 2].v !== '.')) return t[j - 1].v;
            }
        }
        // onCallWithKey('name', async function ...)
        if (t[k] && t[k].v === ',' && t[k - 1] && t[k - 1].type === 'str' && t[k - 2] && t[k - 2].v === '(') return t[k - 1].v;
        return null;
    }

    Object.values(mods).forEach(function (m) {
        const t = m.toks;
        const mu = newUnit(m, '<module>', 'module', null);
        m.moduleUnit = mu;
        const stack = [{ unit: mu, close: Infinity, kind: 'unit' }];
        function top() { return stack[stack.length - 1]; }
        function owner() { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].kind === 'unit') return stack[i].unit; return mu; }
        for (let i = 0; i < t.length; i++) {
            while (stack.length > 1 && i > top().close) stack.pop();
            const tk = t[i];
            const o = owner();
            if (tk.type === 'str') { o.strings.add(tk.v); continue; }
            if (tk.type === 'p') {
                if (tk.v === '{' || tk.v === '(' || tk.v === '[') stack.push({ kind: 'brace', close: matchClose(t, i) });
                continue;
            }
            if (tk.type !== 'id') continue;

            // requires
            if (tk.v === 'require' && t[i + 1] && t[i + 1].v === '(' && t[i + 2] && t[i + 2].type === 'str' && t[i - 1] && t[i - 1].v === '=') {
                const target = resolveReq(m.file, t[i + 2].v);
                if (target) {
                    if (t[i - 2] && t[i - 2].type === 'id') m.requires[t[i - 2].v] = { mod: target, name: null };
                    else if (t[i - 2] && t[i - 2].v === '}') {
                        const open = matchOpen(t, i - 2);
                        const inner = t.slice(open + 1, i - 2);
                        let p = 0;
                        while (p < inner.length) {
                            if (inner[p].type === 'id') {
                                const a = inner[p].v; let local = a;
                                if (inner[p + 1] && inner[p + 1].v === ':' && inner[p + 2] && inner[p + 2].type === 'id') { local = inner[p + 2].v; p += 2; }
                                m.requires[local] = { mod: target, name: a };
                            }
                            p++;
                        }
                    }
                }
            }

            // function keyword
            let fk = -1;
            if (tk.v === 'function') fk = i;
            if (fk !== -1) {
                let q = fk + 1; let name = null;
                if (t[q] && t[q].v === '*') q++;
                if (t[q] && t[q].type === 'id') { name = t[q].v; q++; }
                if (t[q] && t[q].v === '(') {
                    const pc = matchClose(t, q);
                    if (t[pc + 1] && t[pc + 1].v === '{') {
                        if (!name) name = assignedName(t, fk);
                        const close = matchClose(t, pc + 1);
                        const parent = owner();
                        const u = newUnit(m, name, 'fn', parent); u.pos = i;
                        if (name) {
                            if (!parent.locals) parent.locals = {};
                            parent.locals[name] = u;
                            if (parent === m.moduleUnit) m.top[name] = u;
                        } else { parent.anon.push(u); u.pos = i; }
                        stack.push({ kind: 'unit', unit: u, close: close }); u.end = close;
                        i = pc + 1;
                        continue;
                    }
                }
            }
            // object method shorthand:  async name(args) {  /  name(args) {
            if ((tk.v === 'async' && t[i + 1] && t[i + 1].type === 'id' && t[i + 1].v !== 'function' && t[i + 2] && t[i + 2].v === '(') ||
                (tk.type === 'id' && t[i + 1] && t[i + 1].v === '(' && false && prev0(t, i) && ['if', 'for', 'while', 'switch', 'catch', 'function', 'return'].indexOf(tk.v) === -1)) {
                const nm = tk.v === 'async' ? t[i + 1].v : tk.v;
                const op = tk.v === 'async' ? i + 2 : i + 1;
                const pc = matchClose(t, op);
                if (t[pc + 1] && t[pc + 1].v === '{') {
                    const close = matchClose(t, pc + 1);
                    const parent = owner();
                    const u = newUnit(m, nm, 'fn', parent);
                    if (!parent.locals) parent.locals = {};
                    parent.locals[nm] = u;
                    stack.push({ kind: 'unit', unit: u, close: close }); u.end = close;
                    i = pc + 1;
                    continue;
                }
            }
            // arrow with block body
            if (tk.v === '=' && t[i + 1] && t[i + 1].v === '>' && t[i + 2] && t[i + 2].v === '{') {
                let start = i - 1; let name = null;
                if (t[start] && t[start].v === ')') { const op = matchOpen(t, start); name = assignedName(t, op); }
                else if (t[start] && t[start].type === 'id') name = assignedName(t, start);
                const close = matchClose(t, i + 2);
                const parent = owner();
                const u = newUnit(m, name, 'fn', parent); u.pos = i;
                if (name) {
                    if (!parent.locals) parent.locals = {};
                    parent.locals[name] = u;
                    if (parent === m.moduleUnit) m.top[name] = u;
                } else { parent.anon.push(u); u.pos = i; }
                stack.push({ kind: 'unit', unit: u, close: close }); u.end = close;
                i = i + 2;
                continue;
            }

            const prev = t[i - 1]; const next = t[i + 1];
            const isPropAccess = prev && prev.v === '.' ;
            if (next && next.v === '(') {
                const close = matchClose(t, i + 1);
                const args = [];
                let a = i + 2; let d = 0; let st = a;
                for (let j = a; j <= close; j++) {
                    const v = j === close ? ',' : (t[j].type === 'p' ? t[j].v : null);
                    if (j < close && (v === '(' || v === '{' || v === '[')) d++;
                    else if (j < close && (v === ')' || v === '}' || v === ']')) d--;
                    if (v === ',' && d === 0) {
                        const seg = t.slice(st, j);
                        const arg = { ids: [], obj: null, fnAt: null };
                        if (seg.length && seg[0].v === '{') {
                            arg.obj = {};
                            let dd = 0;
                            for (let q = 1; q < seg.length; q++) {
                                const w = seg[q].type === 'p' ? seg[q].v : null;
                                if (dd === 0 && (seg[q].type === 'id' || seg[q].type === 'str') && (seg[q - 1].v === '{' || seg[q - 1].v === ',')) {
                                    const key = seg[q].v;
                                    if (seg[q + 1] && seg[q + 1].v === ':') {
                                        const val = seg[q + 2];
                                        if (val && val.type === 'id' && !(seg[q + 3] && seg[q + 3].v === '.')) arg.obj[key] = { id: val.v };
                                        else if (val && val.type === 'id' && seg[q + 3] && seg[q + 3].v === '.' && seg[q + 4]) arg.obj[key] = { prop: [val.v, seg[q + 4].v] };
                                        else arg.obj[key] = { fnNear: null };
                                    } else arg.obj[key] = { id: key };
                                }
                                if (w === '{' || w === '(' || w === '[') dd++;
                                if (w === '}' || w === ')' || w === ']') dd--;
                            }
                        }
                        seg.forEach(function (x) { if (x.type === 'id') arg.ids.push(x.v); });
                        args.push(arg);
                        st = j + 1;
                    }
                }
                o.callsites.push({ callee: isPropAccess ? ((t[i - 2] && t[i - 2].type === 'id' ? t[i - 2].v : '?') + '.' + tk.v) : tk.v, name: tk.v, args: args, at: i });
            }
            if (isPropAccess) {
                o.props.push({ obj: t[i - 2] && t[i - 2].type === 'id' ? t[i - 2].v : null, name: tk.v, call: !!(next && next.v === '(') });
            } else {
                const isKey = next && next.v === ':' && (!prev || ['{', ','].indexOf(prev.v) !== -1);
                if (next && next.v === '(') o.calls.add(tk.v); else if (!isKey) o.refs.add(tk.v);
                if (next && next.v === '=' && t[i + 2] && t[i + 2].v !== '=' && t[i + 2].v !== '>') {
                    const rhs = [];
                    for (let j = i + 2; j < t.length && t[j].v !== ';' && j < i + 40; j++) {
                        if (t[j].type === 'id') rhs.push(t[j].v);
                    }
                    (o.assigns[tk.v] = o.assigns[tk.v] || []).push(rhs);
                }
            }
            // object literal key
            if (next && next.v === ':' && (!prev || [',', '{'].indexOf(prev.v) !== -1) && !(prev && prev.v === '.')) {
                const vals = []; const strs = [];
                let j = i + 2; let d = 0;
                for (; j < t.length; j++) {
                    const v = t[j].type === 'p' ? t[j].v : null;
                    if (d === 0 && (v === ',' || v === '}')) break;
                    if (v === '{' || v === '(' || v === '[') d++;
                    if (v === '}' || v === ')' || v === ']') { if (d === 0) break; d--; }
                    if (t[j].type === 'id') vals.push(t[j].v);
                    if (t[j].type === 'str') strs.push(t[j].v);
                    if (j > i + 80) break;
                }
                o.keys.push({ key: tk.v, vals: vals, strs: strs });
            }
        }
    });

    // exports
    Object.values(mods).forEach(function (m) {
        const t = m.toks;
        for (let i = 0; i < t.length; i++) {
            if (t[i].type !== 'id') continue;
            if (t[i].v === 'exports' && t[i - 1] && t[i - 1].v === '.' && t[i - 2] && t[i - 2].v === 'module') continue;
            if (t[i].v === 'exports' && t[i + 1] && t[i + 1].v === '.' && t[i + 2] && t[i + 2].type === 'id' && t[i + 3] && t[i + 3].v === '=' && (!t[i + 4] || t[i + 4].v !== '=')) {
                m.exportsNamed[t[i + 2].v] = rhs(m, i + 4);
            }
            if (t[i].v === 'module' && t[i + 1] && t[i + 1].v === '.' && t[i + 2] && t[i + 2].v === 'exports' && t[i + 3] && t[i + 3].v === '=' && (!t[i + 4] || t[i + 4].v !== '=')) {
                m.exportAll = rhs(m, i + 4);
            }
        }
    });
    function rhs(m, at) {
        const t = m.toks;
        if (t[at] && t[at].v === '{') {
            const close = matchClose(t, at);
            const keys = {};
            let k = at + 1; let dd = 0;
            while (k < close) {
                const v = t[k].type === 'p' ? t[k].v : null;
                if (dd === 0 && (t[k].type === 'id' || t[k].type === 'str') && t[k - 1] && [',', '{'].indexOf(t[k - 1].v) !== -1) {
                    const key = t[k].v;
                    if (t[k + 1] && t[k + 1].v === ':') {
                        const val = [];
                        let j = k + 2; let d2 = 0;
                        for (; j < close; j++) {
                            const w = t[j].type === 'p' ? t[j].v : null;
                            if (d2 === 0 && w === ',') break;
                            if (w === '{' || w === '(' || w === '[') d2++;
                            if (w === '}' || w === ')' || w === ']') d2--;
                            if (t[j].type === 'id') val.push(t[j].v);
                        }
                        keys[key] = val;
                    } else keys[key] = [key];
                }
                if (v === '{' || v === '(' || v === '[') dd++;
                if (v === '}' || v === ')' || v === ']') dd--;
                k++;
            }
            return { obj: keys };
        }
        const ids = [];
        for (let j = at; j < t.length && t[j].v !== ';' && j < at + 12; j++) if (t[j].type === 'id') ids.push(t[j].v);
        return { ids: ids };
    }
    return { mods: mods, resolveReq: resolveReq };
}


// ---- from reach.js
'use strict';

function compute(fnRoot) {
    const { mods } = build(fnRoot);
    const units = [];
    Object.values(mods).forEach(function (m) { m.units.forEach(function (u) { units.push(u); }); });

    // name lookup within a module scope chain
    function lookupLocal(u, name) {
        let q = u;
        while (q) {
            if (q.locals && q.locals[name]) return q.locals[name];
            q = q.parent;
        }
        return null;
    }
    function moduleExportUnit(m, name) {
        // module.exports = { name: ident } or function name inside
        if (m.exportAll && m.exportAll.obj && m.exportAll.obj[name]) {
            const ids = m.exportAll.obj[name];
            for (const id of ids) { if (m.top[id]) return m.top[id]; }
        }
        if (m.exportsNamed[name]) {
            const e = m.exportsNamed[name];
            if (e.ids) for (const id of e.ids) if (m.top[id]) return m.top[id];
        }
        if (m.top[name]) return m.top[name];
        return null;
    }

    // names that appear only as values in a returned object literal of their parent
    // are exposed, not called, by the parent.
    const exposed = new Map(); // parent unit -> Set(names)
    Object.values(mods).forEach(function (m) {
        const t = m.toks;
        const fnUnits = m.units.filter(function (u) { return u.kind === 'fn' && u.pos >= 0; }).sort(function (a, b) { return a.pos - b.pos; });
        for (let i = 0; i < t.length; i++) {
            if (!(t[i].type === 'id' && t[i].v === 'return' && t[i + 1] && t[i + 1].v === '{')) continue;
            let d = 0; let close = i + 1;
            for (let j = i + 1; j < t.length; j++) { if (t[j].type !== 'p') continue; if (['{', '(', '['].includes(t[j].v)) d++; else if (['}', ')', ']'].includes(t[j].v)) { d--; if (d === 0) { close = j; break; } } }
            // enclosing fn: the innermost fn unit whose pos < i and that is the latest started... approximate by nearest preceding pos whose unit contains? use stack of units by scanning braces
            let owner = null;
            for (const u of fnUnits) { if (u.pos < i && u.end > i && (!owner || u.pos > owner.pos)) owner = u; }
            // verify owner really contains i: owner end unknown; accept nearest preceding function start that hasn't been closed before i
            if (!owner) continue;
            const names = new Set();
            for (let j = i + 2; j < close; j++) if (t[j].type === 'id') names.add(t[j].v);
            if (!exposed.has(owner)) exposed.set(owner, new Set());
            names.forEach(function (n) { exposed.get(owner).add(n); });
            if (false) console.error('exposed', owner.name, owner.id, [...names].join(','));
        }
    });

    const edges = new Map();
    function addEdge(a, b) { if (!b || a === b) return; if (!edges.has(a)) edges.set(a, new Set()); edges.get(a).add(b); }
    const reachesSinkDirect = new Set();

    // returned anonymous functions belong to the named function that returns them
    units.forEach(function (u) {
        if (u.name === '@returned' && u.parent && u.parent.kind === 'fn') addEdge(u.parent, u);
    });
    // anonymous callbacks (transactions, promises) run as part of their enclosing named unit
    units.forEach(function (u) {
        if (u.kind === 'fn' && !u.name && u.parent) {
            let p = u.parent;
            addEdge(p, u);
        }
    });

    units.forEach(function (u) {
        const m = u.mod;
        const names = new Set([...u.calls, ...u.refs]);
        names.forEach(function (n) {
            const loc = lookupLocal(u, n);
            if (loc) {
                const ex = exposed.get(u);
                if (ex && ex.has(n) && loc.parent === u && !u.calls.has(n)) return;
                addEdge(u, loc); return;
            }
            if (m.top[n]) { addEdge(u, m.top[n]); return; }
            const req = m.requires[n];
            if (req && req.name) {
                const tgt = mods[req.mod] && moduleExportUnit(mods[req.mod], req.name);
                if (tgt) addEdge(u, tgt);
            }
        });
        // aliases: const x = deps.y || ...; calls to x
        u.props.forEach(function (p) {
            if (SINKS.has(p.name)) reachesSinkDirect.add(u);
            if (p.obj && m.requires[p.obj]) {
                const req = m.requires[p.obj];
                const tm = mods[req.mod]; if (!tm) return;
                let tgt = null;
                if (req.name) tgt = moduleExportUnit(tm, req.name);
                else tgt = moduleExportUnit(tm, p.name);
                if (tgt) addEdge(u, tgt);
                // required module's factory return: secondFactor.X where secondFactor = initSecondFactor(...)
            }
            if (p.obj && m.top[p.obj]) {
                // module-level object? skip
            }
        });
        // local sink names
        names.forEach(function (n) { if (SINKS.has(n)) reachesSinkDirect.add(u); });
    });

    // returned api objects of factories: initSecondFactor returns api { totpSetup: totpSetup }
    // handled by export mapping below.

    return { mods, units, edges, reachesSinkDirect, lookupLocal, moduleExportUnit };
}

// ---- from inject.js
'use strict';
// Adds dependency-injection edges: a callback passed as an object key K to a
// factory is linked to every unit that calls deps.K / options.K or a local
// alias of it.
function linkKey(t, keyTok) {
    // keyTok index of key; find function value start or identifier
    return null;
}
function addInjectionEdges(G) {
    const { mods, units, edges } = G;
    function addEdge(a, b) { if (!b || a === b) return; if (!edges.has(a)) edges.set(a, new Set()); edges.get(a).add(b); }
    // index anonymous/named function units by position in each module
    const byPos = new Map();
    units.forEach(function (u) { if (u.kind === 'fn') byPos.set(u.mod.file + ':' + u.pos, u); });

    // find injected callbacks: scan tokens for  key : function  inside object literals that are call arguments
    const injected = {}; // key -> [units]
    Object.values(mods).forEach(function (m) {
        const t = m.toks;
        for (let i = 0; i < t.length; i++) {
            if (t[i].type !== 'id' && t[i].type !== 'str') continue;
            if (!(t[i + 1] && t[i + 1].v === ':' && t[i - 1] && ['{', ','].includes(t[i - 1].v))) continue;
            const key = t[i].v;
            // value: function literal?
            let j = i + 2;
            if (t[j] && t[j].v === 'async') j++;
            let fnPos = -1;
            if (t[j] && t[j].v === 'function') fnPos = j;
            else if (t[j] && t[j].v === '(') {
                // arrow? find => after close
                let d = 0; let q = j;
                for (; q < t.length; q++) { if (t[q].v === '(') d++; if (t[q].v === ')') { d--; if (d === 0) break; } }
                if (t[q + 1] && t[q + 1].v === '=' && t[q + 2] && t[q + 2].v === '>') fnPos = j;
            }
            if (fnPos !== -1) {
                const u = byPos.get(m.file + ':' + fnPos);
                if (u) (injected[key] = injected[key] || []).push(u);
                continue;
            }
            // value identifier or module.prop
            if (t[i + 2] && t[i + 2].type === 'id') {
                const id = t[i + 2].v;
                let target = null;
                if (t[i + 3] && t[i + 3].v === '.' && t[i + 4] && t[i + 4].type === 'id') {
                    // module export property: find unit named prop in required module
                    const req = m.requires[id];
                    if (req && mods[req.mod]) {
                        const tm = mods[req.mod];
                        target = tm.top[t[i + 4].v] || null;
                        if (!target) target = tm.units.find(function (x) { return x.name === t[i + 4].v && x.kind === 'fn'; }) || null;
                    }
                } else {
                    target = m.units.find(function (x) { return x.name === id && x.kind === 'fn'; }) || null;
                }
                if (target) (injected[key] = injected[key] || []).push(target);
            }
        }
    });

    // consumers
    units.forEach(function (u) {
        u.props.forEach(function (p) {
            if (p.call && p.obj && ['deps', 'options', 'opts'].includes(p.obj) && injected[p.name]) {
                injected[p.name].forEach(function (f) { addEdge(u, f); });
            }
        });
        Object.keys(u.assigns || {}).forEach(function (local) {
            u.assigns[local].forEach(function (rhs) {
                // rhs like options requireSecondFactor
                for (let k = 0; k < rhs.length - 1; k++) {
                    if (['deps', 'options', 'opts'].includes(rhs[k]) && injected[rhs[k + 1]]) {
                        injected[rhs[k + 1]].forEach(function (f) {
                            // local alias: units that call local
                            units.forEach(function (c) {
                                if (c.mod === u.mod && (c.calls.has(local))) {
                                    // only if local resolves to this alias: same function scope or nested
                                    let q = c; let ok = false;
                                    while (q) { if (q === u || q === u.parent) { ok = true; break; } q = q.parent; }
                                    if (ok) addEdge(c, f);
                                }
                            });
                        });
                    }
                }
            });
        });
    });
    return injected;
}

// ---- from dispatch.js
'use strict';
// service().claim(...) runs the `claim` method of the object the factory returns.
function addDispatchEdges(G) {
    const { units, edges } = G;
    function addEdge(a, b) { if (!b || a === b) return; if (!edges.has(a)) edges.set(a, new Set()); edges.get(a).add(b); }
    const named = Object.create(null);
    units.forEach(function (u) { if (u.kind === 'fn' && u.name) (named[u.name] = named[u.name] || []).push(u); });
    units.forEach(function (u) {
        u.props.forEach(function (p) {
            if (!p.call || p.obj !== null || p.name !== 'claim') return;
            if (p.obj && ['db', 'admin', 'console', 'Math', 'JSON', 'Object', 'Promise', 'crypto', 'functionsV1', 'Buffer', 'process'].includes(p.obj)) return;
            (named[p.name] || []).forEach(function (f) { if (f.mod === u.mod || true) addEdge(u, f); });
        });
    });
}

// ---- from map.js
'use strict';

function analyzeExports(fnRoot) {
    const G = compute(fnRoot);
    addInjectionEdges(G);
    addDispatchEdges(G);
    const { mods, units, edges, reachesSinkDirect } = G;
    const reach = new Set(reachesSinkDirect);
    let changed = true;
    while (changed) { changed = false; for (const [a, bs] of edges) { if (reach.has(a)) continue; for (const b of bs) if (reach.has(b)) { reach.add(a); changed = true; break; } } }
    const reachNames = new Set();
    reach.forEach(function (u) { if (u.name && u.name !== '<module>') reachNames.add(u.name); });
    // factory makers that return a reaching handler: makers whose name is makeX/bindX and that reach
    const idx = mods[path.join(fnRoot, 'index.js')];
    const t = idx.toks;
    const results = {};
    // top-level vars assigned from factory calls: const V = ....factory(  or bindX(
    const varFactory = {};
    for (let i = 0; i < t.length; i++) {
        if (t[i].type === 'id' && t[i + 1] && t[i + 1].v === '=' && t[i - 1] && t[i - 1].v === 'const') {
            const ids = [];
            for (let j = i + 2; j < t.length && t[j].v !== ';'; j++) if (t[j].type === 'id') ids.push(t[j].v);
            varFactory[t[i].v] = ids;
        }
    }
    for (let i = 0; i < t.length; i++) {
        if (!(t[i].type === 'id' && t[i].v === 'exports' && t[i + 1] && t[i + 1].v === '.' && t[i + 2] && t[i + 2].type === 'id' && t[i + 3] && t[i + 3].v === '=')) continue;
        if (t[i - 1] && t[i - 1].v === '.') continue;
        const name = t[i + 2].v;
        let end = i + 4; let d = 0;
        for (; end < t.length; end++) {
            const v = t[end].type === 'p' ? t[end].v : null;
            if (v === '(' || v === '{' || v === '[') d++;
            else if (v === ')' || v === '}' || v === ']') { if (d === 0) break; d--; }
            else if (v === ';' && d === 0) break;
        }
        const rhs = t.slice(i + 4, end);
        const ids = rhs.filter(function (x) { return x.type === 'id'; }).map(function (x) { return x.v; });
        let why = null;
        if (reachNames.has(name)) why = 'handler named ' + name;
        // rhs references reaching maker/handler
        ids.forEach(function (id) {
            if (why) return;
            if (reachNames.has(id) && !['require', 'requireSecondFactor'].includes(id)) why = 'rhs ' + id;
        });
        // rhs is V.prop
        if (!why && rhs.length >= 3 && rhs[0].type === 'id' && rhs[1].v === '.' && rhs[2].type === 'id') {
            const prop = rhs[2].v;
            if (reachNames.has(prop)) why = 'prop ' + prop;
        }
        results[name] = { reaches: !!why, why: why, ids: ids.slice(0, 8) };
    }
    // Object.assign(exports, registerOnboarding(...))
    return { results, reachNames, reach };
}

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + e.message); }
}

const fnRoot = path.join(__dirname, '..', 'functions');
process.env.GCLOUD_PROJECT = 'bitcoin-education-archive';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'bitcoin-education-archive', storageBucket: 'bitcoin-education-archive.firebasestorage.app' });
const endpoints = require(path.join(fnRoot, 'scripts', 'runtime-sa-plan.js')).loadEndpoints();
const analysis = analyzeExports(fnRoot);
const reaching = Object.keys(analysis.results).filter(function (n) { return analysis.results[n].reaches; }).sort();

// Known step-up callables. If the analysis stops finding one of these, the
// analysis is broken and the coverage check below could pass by accident.
const KNOWN = [
    'adminAccountLocks', 'adminFreezeFavorEpoch', 'adminGetSitewideCaps', 'adminResetAge18',
    'adminResetSecondFactor', 'adminResolveFavorReview', 'adminSetFavorClaims', 'adminSetKillSwitch',
    'adminSetSitewideCaps', 'adminUnconfirmAge18', 'claimFavorBlock', 'confirmAccountLink',
    'deleteAccount', 'prepareEmailChange', 'recordKnownPhoneFactor', 'regenerateRecoveryCodes',
    'resetLightningAddressOnce', 'totpCheck', 'totpDisable', 'totpStepUp',
];
// Functions that only check the MFA session (requireSecondFactor) never decrypt
// the authenticator secret and must not be pulled in.
const SESSION_ONLY = ['claimSats', 'awardPoints', 'linkGuestAccount', 'contributeRaid'];

test('analysis finds every known step-up callable', function () {
    const missed = KNOWN.filter(function (n) { return reaching.indexOf(n) === -1; });
    assert.deepStrictEqual(missed, [], 'analysis missed: ' + missed.join(', '));
});

test('analysis does not pull in session-only (requireSecondFactor) callables', function () {
    const wrong = SESSION_ONLY.filter(function (n) { return reaching.indexOf(n) !== -1; });
    assert.deepStrictEqual(wrong, [], 'wrongly flagged: ' + wrong.join(', '));
});

test('every export reaching requireAdminStepUp, requireFreshStepUp or acceptTotp binds TOTP_ENCRYPTION_KEY', function () {
    const missing = reaching.filter(function (n) {
        return !endpoints[n] || endpoints[n].secrets.indexOf('TOTP_ENCRYPTION_KEY') === -1;
    });
    assert.deepStrictEqual(missing, [], 'these reach step-up decryption but do not bind TOTP_ENCRYPTION_KEY: ' + missing.join(', '));
});

test('the step-up functions changed on Dec 17 run as their own runtime account', function () {
    const { RUNTIME_SERVICE_ACCOUNTS } = require(path.join(fnRoot, 'src', 'runtimeServiceAccounts.js'));
    ['adminAccountLocks', 'adminUnconfirmAge18', 'adminResetAge18', 'adminSetFavorClaims', 'adminFreezeFavorEpoch', 'adminResolveFavorReview', 'claimFavorBlock'].forEach(function (n) {
        assert.ok(RUNTIME_SERVICE_ACCOUNTS[n], n + ' missing from the runtime SA manifest');
        const want = RUNTIME_SERVICE_ACCOUNTS[n].id + '@bitcoin-education-archive.iam.gserviceaccount.com';
        assert.strictEqual(endpoints[n].serviceAccount, want, n);
    });
});

test('claimFavorBlock keeps its existing secrets', function () {
    const s = endpoints.claimFavorBlock.secrets;
    assert.ok(s.indexOf('DELETION_HMAC_SECRET') !== -1, 'DELETION_HMAC_SECRET');
    assert.ok(s.indexOf('NWC_URL') !== -1, 'NWC_URL (live; staging omits it)');
});

console.log('  reaching step-up (' + reaching.length + '): ' + reaching.join(' '));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
