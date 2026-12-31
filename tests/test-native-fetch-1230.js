'use strict';
// nativeFetch: Node's built-in fetch standing in for node-fetch v2 in functions.
// Checks the node-fetch options the functions use (timeout, size, redirect,
// signal) and that no functions source still loads node-fetch.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

const FN = path.join(__dirname, '..', 'functions');
const nativeFetch = require(path.join(FN, 'src', 'nativeFetch.js'));

let pass = 0, fail = 0;
const queue = [];
function test(name, fn) { queue.push({ name, fn }); }

const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/json') { res.writeHead(200, { 'content-type': 'application/json', 'x-test': 'yes' }); return res.end('{"ok":true}'); }
    if (p === '/slow-headers') { setTimeout(() => { res.writeHead(200); res.end('late'); }, 1500); return; }
    if (p === '/slow-body') { res.writeHead(200); res.write('a'); setTimeout(() => res.end('b'), 1500); return; }
    if (p === '/big') { res.writeHead(200); return res.end('y'.repeat(70000)); }
    if (p === '/redir') { res.writeHead(302, { location: '/json' }); return res.end(); }
    if (p === '/echo') { let b = ''; req.on('data', c => b += c); req.on('end', () => { res.writeHead(200); res.end(JSON.stringify({ method: req.method, body: b, h: req.headers['x-custom'] || null })); }); return; }
    res.writeHead(404); res.end();
});
let base = '';

test('GET json keeps status, ok, headers and json()', async () => {
    const r = await nativeFetch(base + '/json');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.headers.get('x-test'), 'yes');
    assert.deepStrictEqual(await r.json(), { ok: true });
});

test('POST sends method, body and headers', async () => {
    const r = await nativeFetch(base + '/echo', { method: 'POST', headers: { 'X-Custom': 'abc' }, body: 'payload' });
    assert.deepStrictEqual(await r.json(), { method: 'POST', body: 'payload', h: 'abc' });
});

test('404 gives ok=false', async () => {
    const r = await nativeFetch(base + '/missing', { timeout: 2000 });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.ok, false);
});

test('redirect manual returns the 3xx response with Location', async () => {
    const r = await nativeFetch(base + '/redir', { redirect: 'manual', timeout: 8000, size: 65536 });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(new URL(r.headers.get('location'), base + '/redir').pathname, '/json');
});

test('redirect follow (default) lands on the target', async () => {
    const r = await nativeFetch(base + '/redir');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { ok: true });
});

test('timeout while waiting for headers throws request-timeout', async () => {
    const t0 = Date.now();
    await assert.rejects(nativeFetch(base + '/slow-headers', { timeout: 300 }), (e) => e.name === 'FetchError' && e.type === 'request-timeout');
    assert.ok(Date.now() - t0 < 1200);
});

test('timeout while reading the body throws body-timeout', async () => {
    const r = await nativeFetch(base + '/slow-body', { timeout: 300 });
    assert.strictEqual(r.status, 200);
    await assert.rejects(r.text(), (e) => e.name === 'FetchError' && e.type === 'body-timeout');
});

test('size limit rejects a body over the limit with max-size', async () => {
    const r = await nativeFetch(base + '/big', { size: 65536, timeout: 8000 });
    await assert.rejects(r.text(), (e) => e.name === 'FetchError' && e.type === 'max-size');
});

test('size limit allows a body under the limit', async () => {
    const r = await nativeFetch(base + '/json', { size: 65536, timeout: 8000 });
    assert.deepStrictEqual(await r.json(), { ok: true });
});

test('caller AbortController signal still aborts', async () => {
    const c = new AbortController();
    setTimeout(() => c.abort(), 200);
    await assert.rejects(nativeFetch(base + '/slow-headers', { signal: c.signal, timeout: 5000 }), (e) => e.name === 'AbortError');
});

test('LNURL resolver default fetch is nativeFetch and needs no node-fetch', async () => {
    const src = fs.readFileSync(path.join(FN, 'src', 'lnurlResolve.js'), 'utf8');
    assert.ok(src.includes("require('./nativeFetch')"));
});

test('no functions source requires node-fetch, and package.json drops it', async () => {
    const files = [path.join(FN, 'index.js')];
    for (const f of fs.readdirSync(path.join(FN, 'src'))) if (f.endsWith('.js')) files.push(path.join(FN, 'src', f));
    const offenders = files.filter(f => /require\(['"]node-fetch['"]\)/.test(fs.readFileSync(f, 'utf8')));
    assert.deepStrictEqual(offenders, []);
    const pkg = JSON.parse(fs.readFileSync(path.join(FN, 'package.json'), 'utf8'));
    assert.ok(!pkg.dependencies['node-fetch']);
    const lock = JSON.parse(fs.readFileSync(path.join(FN, 'package-lock.json'), 'utf8'));
    assert.ok(!lock.packages['node_modules/node-fetch'], 'top-level node-fetch removed from lockfile');
    assert.ok(!pkg.dependencies['node-fetch']);
});

test('functions Node runtime is 18 or newer (built-in fetch)', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(FN, 'package.json'), 'utf8'));
    assert.ok(parseInt(pkg.engines.node, 10) >= 18, 'engines.node=' + pkg.engines.node);
});

(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + server.address().port;
    for (const { name, fn } of queue) {
        try { await fn(); pass++; console.log('PASS', name); }
        catch (e) { fail++; console.log('FAIL', name, e && e.message); }
    }
    server.close();
    console.log(pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})();
