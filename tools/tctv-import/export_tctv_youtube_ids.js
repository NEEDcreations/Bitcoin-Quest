#!/usr/bin/env node
// Export the unique YouTube ids in the Timechain TV catalog (timechain-tv.js)
// to the server list functions/src/tctvYoutubeIds.json.
//
// tctvWatchHeartbeat uses that list so a well-shaped YouTube id that is not
// in the catalog cannot earn watch credit (server video-list hardening).
//
//   node tools/tctv-import/export_tctv_youtube_ids.js [--file timechain-tv.js] [--out functions/src/tctvYoutubeIds.json] [--write]
//
// Dry run by default: prints counts and whether the list is in sync.
// Run it with --write whenever catalog membership changes (imports or
// dead-id removals), and deploy functions with or before the client catalog.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.resolve(opt('--file', path.join(ROOT, 'timechain-tv.js')));
const OUT = path.resolve(opt('--out', path.join(ROOT, 'functions', 'src', 'tctvYoutubeIds.json')));
const WRITE = args.includes('--write');
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

function matchClose(s, i) {
    let d = 0, inStr = false, q = '';
    for (let k = i; k < s.length; k++) {
        const c = s[k];
        if (inStr) { if (c === '\\') { k++; continue; } if (c === q) inStr = false; continue; }
        if (c === '"' || c === "'") { inStr = true; q = c; continue; }
        if (c === '[') d++;
        if (c === ']') { d--; if (d === 0) return k; }
    }
    return -1;
}

// Stations array at the top of timechain-tv.js. Channel 22 (bq-originals)
// has an empty videos list; its catalog is separate.
function stationsFromSource(src) {
    const marker = src.indexOf('var i=[');
    if (marker < 0) throw new Error('station array not found');
    const start = marker + 'var i='.length;
    const end = matchClose(src, start);
    if (end < 0) throw new Error('station array not closed');
    // Object-literal syntax (unquoted keys), evaluated as a literal only.
    const arr = vm.runInNewContext('(' + src.slice(start, end + 1) + ')', Object.create(null), { timeout: 5000 });
    if (!Array.isArray(arr)) throw new Error('station array is not an array');
    return arr;
}

function youtubeIdsFromSource(src) {
    const ids = new Set();
    for (const st of stationsFromSource(src)) {
        for (const v of (st && Array.isArray(st.videos) ? st.videos : [])) {
            if (!v || typeof v.id !== 'string' || !ID_RE.test(v.id)) {
                throw new Error('bad video id in station ' + (st && st.id) + ': ' + JSON.stringify(v && v.id));
            }
            ids.add(v.id);
        }
    }
    return Array.from(ids).sort();
}

function main() {
    const ids = youtubeIdsFromSource(fs.readFileSync(FILE, 'utf8'));
    if (!ids.length) { console.error('no ids found; refusing'); process.exit(1); }
    const text = JSON.stringify(ids) + '\n';
    let current = null;
    try { current = fs.readFileSync(OUT, 'utf8'); } catch (e) { current = null; }
    const inSync = current === text;
    if (WRITE && !inSync) fs.writeFileSync(OUT, text);
    console.log((WRITE ? (inSync ? 'UNCHANGED' : 'WROTE') : 'DRY RUN') + ' ' + ids.length + ' unique ids; ' + (inSync ? 'in sync' : 'out of sync'));
    if (!WRITE && !inSync) process.exitCode = 2;
}

module.exports = { stationsFromSource, youtubeIdsFromSource };
if (require.main === module) main();
