#!/usr/bin/env node
'use strict';
// Firebase uploads only functions/, so Cloud Functions ship a copy of the Worker KB.
// Fail if those copies, or the module the Worker actually bundles, differ.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const workerDir = path.join(root, 'workers/nacho-search/kb');
const functionsDir = path.join(root, 'functions/data/nacho-kb');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; }
    catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); }
}
function files(dir) { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); }
function readAll(dir) {
    return files(dir).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

(async () => {
    test('Worker and functions KB have the same files', () => {
        assert.deepStrictEqual(files(functionsDir), files(workerDir));
    });
    test('Worker and functions KB files are identical', () => {
        const differ = [...new Set(files(workerDir).concat(files(functionsDir)))].filter((f) => {
            const a = path.join(workerDir, f), b = path.join(functionsDir, f);
            return !fs.existsSync(a) || !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b));
        });
        assert.deepStrictEqual(differ, [], 'KB differs. Copy workers/nacho-search/kb/ to functions/data/nacho-kb/');
    });
    const worker = await import(pathToFileURL(path.join(root, 'workers/nacho-search/kb-data.mjs')).href);
    test('Worker bundled KB matches the functions KB', () => {
        const byId = (rows) => new Map(rows.map((e) => [e.id, e]));
        const a = byId(worker.KB), b = byId(readAll(functionsDir));
        assert.strictEqual(worker.KB.length, a.size, 'duplicate ids in Worker KB');
        assert.strictEqual(a.size, b.size, 'different entry counts');
        for (const [id, e] of a) assert.deepStrictEqual(b.get(id), e, 'KB entry differs: ' + id);
    });
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
