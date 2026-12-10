#!/usr/bin/env node
'use strict';

// Build functions/src/tctvYoutubeIds.json from the Timechain TV catalog.
// Dry-run unless --write is passed. Does not deploy anything.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const tvPath = path.join(root, 'timechain-tv.js');
const outPath = path.join(__dirname, '..', 'src', 'tctvYoutubeIds.json');
const write = process.argv.indexOf('--write') !== -1;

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

const src = fs.readFileSync(tvPath, 'utf8');
const ids = catalogIds(src);
const next = JSON.stringify(ids) + '\n';
let prev = '';
if (fs.existsSync(outPath)) prev = fs.readFileSync(outPath, 'utf8');
const same = prev === next;

console.log('catalog youtube ids: ' + ids.length);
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
