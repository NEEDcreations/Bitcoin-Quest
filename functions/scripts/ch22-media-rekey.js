#!/usr/bin/env node
'use strict';

// Ship-time step for Channel 22 signed media. NOT run during development.
//
// Copies each BQ Originals object in R2 bucket bq-media to a random,
// unguessable key o/<32 hex>.<ext> (5 mp4 + 5 vtt + 5 srt = 15 objects) and
// writes the id-to-key map to a local file for upload to the server-only doc
// premium_config/tctv_ch22_media. The map file must never be committed or
// placed in a hosted folder.
//
// Default is a dry run: prints the plan, copies nothing, generates no keys.
//   node scripts/ch22-media-rekey.js                       # dry run
//   node scripts/ch22-media-rekey.js --apply --out /secure/path/ch22-media-map.json
//   node scripts/ch22-media-rekey.js --apply --upload-map --out ...   # also writes Firestore
//
// Needs CLOUDFLARE_API_TOKEN with R2 edit on the account, or a wrangler login.
// Copies are server-side (wrangler r2 object get -> put), originals untouched.
// This script never deletes the old keys. Deleting them needs Phil's yes.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BUCKET = 'bq-media';
const SOURCES = {
    'bq-originals-01': 'originals/v1/bitcoin-quest-originals-01-what-bitcoin-is-and-the-whitepaper',
    'bq-originals-02': 'originals/v1/bitcoin-quest-originals-02-twenty-one-million-and-why-bitcoin-only',
    'bq-originals-03': 'originals/v1/bitcoin-quest-originals-03-nodes-check-the-rules-mining-secures-them',
    'bq-originals-04': 'originals/v1/bitcoin-quest-originals-04-lightning-and-how-a-lightning-node-works',
    'bq-originals-05': 'originals/v1/bitcoin-quest-originals-05-hold-your-own-keys-and-privacy',
};
const PARTS = [
    { field: 'mp4', suffix: '.mp4', type: 'video/mp4' },
    { field: 'vtt', suffix: '.en.vtt', type: 'text/vtt; charset=utf-8' },
    { field: 'srt', suffix: '.srt', type: 'application/x-subrip; charset=utf-8' },
];

function plan(rand) {
    const random = rand || function () { return crypto.randomBytes(16).toString('hex'); };
    const items = {};
    const copies = [];
    Object.keys(SOURCES).forEach(function (id) {
        items[id] = {};
        PARTS.forEach(function (p) {
            const dest = 'o/' + random() + '.' + p.field;
            items[id][p.field] = dest;
            copies.push({ id: id, from: SOURCES[id] + p.suffix, to: dest, type: p.type });
        });
    });
    return { items: items, copies: copies };
}

function wrangler(args) {
    execFileSync('npx', ['wrangler'].concat(args), { stdio: ['ignore', 'inherit', 'inherit'] });
}

async function uploadMap(map, projectId) {
    const admin = require('../src/firebaseAdmin.js');
    await admin.firestore().collection('premium_config').doc('tctv_ch22_media').set(map);
    console.log('Wrote premium_config/tctv_ch22_media' + (projectId ? ' (' + projectId + ')' : ''));
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function isInside(root, target) {
    const rel = path.relative(root, target);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// Resolve symlinks in existing parts of a path, including a dangling final link.
function canonicalPath(input, depth) {
    depth = depth || 0;
    if (depth > 40) throw new Error('too many symlinks in output path');
    const abs = path.resolve(input);
    let current = path.parse(abs).root;
    const segments = abs.slice(current.length).split(path.sep).filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
        const next = path.join(current, segments[i]);
        let st;
        try {
            st = fs.lstatSync(next);
        } catch (e) {
            if (e.code === 'ENOENT') return path.join.apply(path, [next].concat(segments.slice(i + 1)));
            throw e;
        }
        if (st.isSymbolicLink()) {
            const target = path.resolve(current, fs.readlinkSync(next));
            return canonicalPath(path.join.apply(path, [target].concat(segments.slice(i + 1))), depth + 1);
        }
        current = next;
    }
    return current;
}

function checkOutputPath(out) {
    if (!out || !path.isAbsolute(out)) throw new Error('--apply needs --out <absolute path outside the repo>');
    const resolved = path.resolve(out);
    const real = canonicalPath(resolved);
    const realRoot = canonicalPath(REPO_ROOT);
    if (isInside(REPO_ROOT, resolved) || isInside(realRoot, real) || isInside(REPO_ROOT, real) || isInside(realRoot, resolved)) {
        throw new Error('--out must be outside the repo');
    }
    return resolved;
}

async function main() {
    const argv = process.argv.slice(2);
    const apply = argv.indexOf('--apply') !== -1;
    const outIdx = argv.indexOf('--out');
    const out = outIdx !== -1 ? argv[outIdx + 1] : '';
    if (!apply) {
        const p = plan(function () { return '<random 32 hex at apply time>'; });
        console.log('DRY RUN: ' + p.copies.length + ' copies in bucket ' + BUCKET + '. Nothing copied.');
        p.copies.forEach(function (c) { console.log('  ' + c.from + '  ->  ' + c.to); });
        console.log('Map target: premium_config/tctv_ch22_media (server-only).');
        return;
    }
    if (!out || !path.isAbsolute(out)) throw new Error('--apply needs --out <absolute path outside the repo>');
    checkOutputPath(out);
    const p = plan();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch22-rekey-'));
    for (const c of p.copies) {
        const file = path.join(tmp, path.basename(c.to));
        wrangler(['r2', 'object', 'get', BUCKET + '/' + c.from, '--file', file, '--remote']);
        wrangler(['r2', 'object', 'put', BUCKET + '/' + c.to, '--file', file, '--content-type', c.type, '--remote']);
        fs.unlinkSync(file);
        console.log('copied ' + c.id + ' ' + path.extname(c.to));
    }
    fs.rmdirSync(tmp);
    const map = { items: p.items, createdAt: new Date().toISOString() };
    fs.writeFileSync(out, JSON.stringify(map, null, 2), { mode: 0o600 });
    console.log('Map written to ' + out + ' (keep private).');
    if (argv.indexOf('--upload-map') !== -1) await uploadMap(map);
}

if (require.main === module) {
    main().catch(function (e) { console.error(e && e.message || e); process.exit(1); });
}

module.exports = { plan, SOURCES, PARTS, checkOutputPath };
