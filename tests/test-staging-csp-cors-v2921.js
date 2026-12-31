// Staging CSP (seo-router) and BTC data CORS (nacho-search), v2921.
// Live CSP must stay byte-identical to the pre-change worker. Staging hosts get
// the staging Cloud Functions host in connect-src. Staging origins get their own
// CORS header on /btc-data and /btc-candles, including cache hits.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const STAGING_FN = 'https://us-central1-bitcoin-quest-staging.cloudfunctions.net';
const LIVE_FN = 'https://us-central1-bitcoin-education-archive.cloudfunctions.net';

class FakeRewriter {
    on() { return this; }
    transform(resp) { return resp; }
}
global.HTMLRewriter = FakeRewriter;

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e)); failed++; }
}

function htmlResponse() {
    return new Response('<!doctype html><html><head><script>1</script></head><body>ok</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
    });
}

async function cspFor(worker, host, pathname) {
    global.fetch = async () => htmlResponse();
    const res = await worker.fetch(new Request('https://' + host + pathname, { headers: { 'user-agent': 'Mozilla/5.0' } }));
    return res.headers.get('content-security-policy');
}

(async () => {
    const baseDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'seo-base-'));
    const baseSrc = execFileSync('git', ['show', 'f34dd98cc:workers/seo-router/worker.js'], { cwd: root });
    fs.writeFileSync(path.join(baseDir, 'worker.mjs'), baseSrc);
    // miniapp-cards import, if any
    const seoDir = path.join(root, 'workers', 'seo-router');
    for (const f of fs.readdirSync(seoDir)) {
        if (f !== 'worker.js') fs.copyFileSync(path.join(seoDir, f), path.join(baseDir, f));
    }
    const base = (await import(pathToFileURL(path.join(baseDir, 'worker.mjs')).href)).default;
    const cur = (await import(pathToFileURL(path.join(seoDir, 'worker.js')).href)).default;

    const liveHosts = ['bitcoineducation.quest', 'www.bitcoineducation.quest'];
    for (const host of liveHosts) {
        for (const p of ['/', '/premium', '/index.html']) {
            await test('live CSP unchanged on ' + host + p, async () => {
                const before = await cspFor(base, host, p);
                const after = await cspFor(cur, host, p);
                assert.ok(before, 'baseline CSP missing');
                assert.strictEqual(after, before);
                assert.ok(!after.includes(STAGING_FN));
                assert.ok(after.includes(LIVE_FN));
            });
        }
    }

    for (const host of ['dev.bitcoineducation.quest', 'bq-staging.pages.dev', 'abc123.bq-staging.pages.dev']) {
        for (const p of ['/', '/premium']) {
            await test('staging CSP allows staging functions on ' + host + p, async () => {
                const csp = await cspFor(cur, host, p);
                assert.ok(csp, 'no CSP');
                assert.ok(csp.includes(STAGING_FN), csp);
                assert.ok(csp.includes(LIVE_FN), 'live functions host should remain');
                const connect = csp.split(';').map(s => s.trim()).find(s => s.startsWith('connect-src'));
                assert.ok(connect && connect.includes(STAGING_FN), connect);
            });
        }
    }

    await test('lookalike host is not treated as staging', async () => {
        const csp = await cspFor(cur, 'dev.bitcoineducation.quest.example.com', '/');
        assert.ok(!csp.includes(STAGING_FN));
    });

    // CORS
    const store = new Map();
    global.caches = {
        default: {
            async match(key) {
                const hit = store.get(String(key));
                return hit ? hit.clone() : undefined;
            },
            async put(key, resp) { store.set(String(key), resp.clone()); }
        }
    };
    const nacho = (await import(pathToFileURL(path.join(root, 'workers', 'nacho-search', 'worker.js')).href)).default;

    async function btc(pathname, origin) {
        const headers = origin ? { Origin: origin } : {};
        return nacho.fetch(new Request('https://jolly-surf-219enacho-search.example/' + pathname, { headers }), {}, { waitUntil() {} });
    }

    await test('live origin still gets live ACAO on /btc-data', async () => {
        store.clear();
        const res = await btc('btc-data', 'https://bitcoineducation.quest');
        assert.strictEqual(res.headers.get('access-control-allow-origin'), 'https://bitcoineducation.quest');
    });

    for (const origin of ['https://dev.bitcoineducation.quest', 'https://bq-staging.pages.dev', 'https://preview.bq-staging.pages.dev']) {
        await test('staging origin echoed on /btc-data miss and cache hit: ' + origin, async () => {
            store.clear();
            // Fill cache as the live site, then request as staging.
            await btc('btc-data', 'https://bitcoineducation.quest');
            const miss = await btc('btc-data', origin);
            assert.strictEqual(miss.headers.get('access-control-allow-origin'), origin);
            const hit = await btc('btc-data', origin);
            assert.strictEqual(hit.headers.get('access-control-allow-origin'), origin);
        });
        await test('staging origin echoed on /btc-candles: ' + origin, async () => {
            store.clear();
            global.fetch = async () => new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
            const res = await btc('btc-candles', origin);
            assert.strictEqual(res.headers.get('access-control-allow-origin'), origin);
        });
    }

    await test('unknown origin is not echoed on /btc-data', async () => {
        store.clear();
        const res = await btc('btc-data', 'https://evil.example');
        assert.strictEqual(res.headers.get('access-control-allow-origin'), 'https://bitcoineducation.quest');
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
