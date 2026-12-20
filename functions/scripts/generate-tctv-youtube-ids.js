#!/usr/bin/env node
'use strict';

// Build functions/src/tctvYoutubeIds.json from the Timechain TV catalog,
// plus functions/src/tctvYoutubeIds.extra.json (ids #462 adds that are not
// in this branch's catalog yet). Dry-run unless --write is passed.
// Does not deploy anything.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const tvPath = path.join(root, 'timechain-tv.js');
const outPath = path.join(__dirname, '..', 'src', 'tctvYoutubeIds.json');
const extraPath = path.join(__dirname, '..', 'src', 'tctvYoutubeIds.extra.json');
const write = process.argv.indexOf('--write') !== -1;
const YT = /^[A-Za-z0-9_-]{11}$/;

function catalogIds(src) {
    const end = src.indexOf('t=null,e=!1;');
    const region = end > 0 ? src.slice(0, end) : src;
    const seen = new Set();
    const ids = [];
    const re = /\{id:"([A-Za-z0-9_-]{11})"/g;
    let match;
    while ((match = re.exec(region))) {
        if (!seen.has(match[1])) {
            seen.add(match[1]);
            ids.push(match[1]);
        }
    }
    ids.sort();
    return ids;
}

function extraIds() {
    if (!fs.existsSync(extraPath)) return [];
    const list = JSON.parse(fs.readFileSync(extraPath, 'utf8'));
    return list.filter(function (id) { return YT.test(id); });
}

const src = fs.readFileSync(tvPath, 'utf8');
const catalog = catalogIds(src);
const extra = extraIds();
const ids = Array.from(new Set(catalog.concat(extra))).sort();
const next = JSON.stringify(ids) + '\n';
let prev = '';
if (fs.existsSync(outPath)) prev = fs.readFileSync(outPath, 'utf8');
const current = prev ? JSON.parse(prev) : [];
const have = new Set(current);
const catalogMissing = catalog.filter(function (id) { return !have.has(id); });
const extraMissing = extra.filter(function (id) { return !have.has(id); });
const same = prev === next;

console.log('catalog youtube ids: ' + catalog.length);
console.log('extra youtube ids: ' + extra.length);
console.log('catalog ids missing from allowlist: ' + catalogMissing.length);
console.log('extra ids missing from allowlist: ' + extraMissing.length);
console.log(same ? 'allowlist matches the catalog' : 'allowlist differs from the catalog');

if (!write) {
    console.log('dry-run (pass --write to update functions/src/tctvYoutubeIds.json)');
    process.exit(0);
}

if (same) {
    console.log('no write needed');
    process.exit(0);
}

fs.writeFileSync(outPath, next);
console.log('wrote ' + path.relative(root, outPath));
