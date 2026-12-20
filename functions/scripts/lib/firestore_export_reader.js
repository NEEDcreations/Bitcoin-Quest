'use strict';

// Minimal reader for Firestore managed exports (LevelDB log files of
// EntityProto records). Read-only, local files, no dependencies.
// Only the fields the TCTV backfill needs are decoded.

const fs = require('fs');
const path = require('path');

const BLOCK = 32768;

function* readRecords(file) {
    const data = fs.readFileSync(file);
    let buf = [];
    let pos = 0;
    const n = data.length;
    while (pos < n) {
        const boff = pos % BLOCK;
        if (BLOCK - boff < 7) { pos += BLOCK - boff; continue; }
        const length = data.readUInt16LE(pos + 4);
        const typ = data[pos + 6];
        const chunk = data.subarray(pos + 7, pos + 7 + length);
        pos += 7 + length;
        if (typ === 1) yield chunk;
        else if (typ === 2) buf = [chunk];
        else if (typ === 3 || typ === 4) { buf.push(chunk); if (typ === 4) { yield Buffer.concat(buf); buf = []; } }
    }
}

function varint(b, i) {
    let x = 0n, s = 0n;
    for (;;) {
        const c = b[i]; i++;
        x |= BigInt(c & 0x7f) << s;
        if (!(c & 0x80)) return [x, i];
        s += 7n;
    }
}

function fields(b, start, end) {
    let i = start || 0;
    const stop = end == null ? b.length : end;
    const out = [];
    while (i < stop) {
        let key; [key, i] = varint(b, i);
        const fn = Number(key >> 3n), wt = Number(key & 7n);
        let v;
        if (wt === 0) { [v, i] = varint(b, i); }
        else if (wt === 1) { v = b.subarray(i, i + 8); i += 8; }
        else if (wt === 2) { let l; [l, i] = varint(b, i); l = Number(l); v = b.subarray(i, i + l); i += l; }
        else if (wt === 5) { v = b.subarray(i, i + 4); i += 4; }
        else if (wt === 3) { const g = fields(b, i, stop); v = { group: g.out }; i = g.i; }
        else if (wt === 4) { return { out, i }; }
        else throw new Error('bad wire type ' + wt);
        out.push({ fn, wt, v });
    }
    return { out, i };
}

function parsePath(pb) {
    const els = [];
    for (const f of fields(pb).out) {
        if (f.fn === 1 && f.wt === 3) {
            const d = {};
            for (const g of f.v.group) d[g.fn] = g.v;
            const type = d[2] ? d[2].toString('utf8') : '';
            const name = d[4] != null ? d[4].toString('utf8') : (d[3] != null ? String(d[3]) : null);
            els.push({ type, name });
        }
    }
    return els;
}

function decodeValue(meaning, vb) {
    const fs2 = fields(vb).out;
    if (!fs2.length) return null;
    const f = fs2[0];
    if (f.fn === 1) {
        let v = f.v;
        if (v >= (1n << 63n)) v -= (1n << 64n);
        if (meaning === 7) return Number(v / 1000n); // microseconds -> ms
        return Number(v);
    }
    if (f.fn === 2) return !!f.v;
    if (f.fn === 3) {
        if (meaning === 19) return parseEntity(f.v);
        return f.v.toString('utf8');
    }
    if (f.fn === 4) return f.v.readDoubleLE(0);
    return null;
}

function parseEntity(rec) {
    let p = [];
    const props = {};
    for (const f of fields(rec).out) {
        if (f.fn === 13) {
            for (const g of fields(f.v).out) if (g.fn === 14) p = parsePath(g.v);
        } else if (f.fn === 14 || f.fn === 15) {
            let meaning = 0, name = null, vb = null, mult = false;
            for (const g of fields(f.v).out) {
                if (g.fn === 1) meaning = Number(g.v);
                else if (g.fn === 3) name = g.v.toString('utf8');
                else if (g.fn === 5) vb = g.v;
                else if (g.fn === 4) mult = !!g.v;
            }
            let val = null;
            try { val = vb ? decodeValue(meaning, vb) : null; } catch (e) { val = null; }
            if (meaning === 24) val = [];
            if (mult) {
                if (!Array.isArray(props[name])) props[name] = props[name] === undefined ? [] : [props[name]];
                props[name].push(val);
            } else props[name] = val;
        }
    }
    return { path: p, props };
}

// Yields { path, props } for every entity in kindsDir whose last path
// element type is in wantSet (a Set), or all when wantSet is null.
function* iterExport(kindsDir, wantSet) {
    const files = fs.readdirSync(kindsDir).filter(f => /^output-/.test(f)).sort();
    for (const f of files) {
        for (const rec of readRecords(path.join(kindsDir, f))) {
            let ent;
            try { ent = parseEntity(rec); } catch (e) { continue; }
            if (!ent.path.length) continue;
            const kind = ent.path[ent.path.length - 1].type;
            if (wantSet && !wantSet.has(kind)) continue;
            yield ent;
        }
    }
}

module.exports = { readRecords, parseEntity, iterExport };
