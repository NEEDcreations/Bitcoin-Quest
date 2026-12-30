// Channel 22 media Worker for media.bitcoineducation.quest.
// Serves BQ Originals from the private R2 bucket bq-media only when the URL
// carries a valid, unexpired HMAC token minted by getCh22MediaUrl.
// Token: ?exp=<unix seconds>&sig=<hex HMAC-SHA256(secret, "bq-ch22-media-v1\n<path>\n<exp>")>
// Only random-key objects o/<32 hex>.(mp4|vtt|srt) are ever served. No listing.
// Range requests are passed through to R2 (206). Keep in sync with
// functions/src/ch22MediaToken.js (tested).

const SIG_CONTEXT = 'bq-ch22-media-v1';
const MAX_TTL_SECONDS = 20 * 60;
const CLOCK_SKEW_SECONDS = 30;
const KEY_PATH_RE = /^\/o\/[0-9a-f]{32}\.(mp4|vtt|srt)$/;
const ALLOWED_ORIGINS = [
    'https://bitcoineducation.quest',
    'https://www.bitcoineducation.quest',
    'https://bq-staging.pages.dev',
    'https://dev.bitcoineducation.quest',
];
const TYPES = { mp4: 'video/mp4', vtt: 'text/vtt; charset=utf-8', srt: 'application/x-subrip; charset=utf-8' };

function corsHeaders(request) {
    const origin = request.headers.get('Origin') || '';
    const h = new Headers();
    h.set('Vary', 'Origin');
    if (ALLOWED_ORIGINS.indexOf(origin) !== -1) {
        h.set('Access-Control-Allow-Origin', origin);
        h.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        h.set('Access-Control-Allow-Headers', 'Range, Content-Type');
        h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag');
        h.set('Access-Control-Max-Age', '600');
    }
    return h;
}

function deny(request, status, reason) {
    const h = corsHeaders(request);
    h.set('Cache-Control', 'private, no-store');
    h.set('Content-Type', 'text/plain; charset=utf-8');
    h.set('X-Content-Type-Options', 'nosniff');
    return new Response(reason + '\n', { status: status, headers: h });
}

function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
}

async function verify(secret, pathname, expStr, sig, nowSec) {
    if (typeof secret !== 'string' || secret.length < 32) return 'no-secret';
    if (!KEY_PATH_RE.test(pathname)) return 'bad-path';
    if (!/^[0-9]{9,11}$/.test(expStr || '')) return 'bad-exp';
    if (!/^[0-9a-f]{64}$/.test(sig || '')) return 'bad-sig';
    const exp = Number(expStr);
    if (exp <= nowSec) return 'expired';
    if (exp > nowSec + MAX_TTL_SECONDS + CLOCK_SKEW_SECONDS) return 'exp-too-far';
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', key, hexToBytes(sig), enc.encode(SIG_CONTEXT + '\n' + pathname + '\n' + expStr));
    return ok ? '' : 'bad-signature';
}

function parseRange(header, size) {
    // Returns null (no/ignored range), {offset,length}, or 'unsatisfiable'.
    if (!header) return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;
    if (m[1] === '') {
        const suffix = Number(m[2]);
        if (!suffix) return 'unsatisfiable';
        const length = Math.min(suffix, size);
        return { offset: size - length, length: length };
    }
    const start = Number(m[1]);
    let end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (start >= size || end < start) return 'unsatisfiable';
    return { offset: start, length: end - start + 1 };
}

async function handle(request, env) {
    const method = request.method;
    if (method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    if (method !== 'GET' && method !== 'HEAD') return deny(request, 405, 'method not allowed');
    let url;
    try { url = new URL(request.url); } catch (e) { return deny(request, 400, 'bad request'); }
    const pathname = url.pathname;
    if (!KEY_PATH_RE.test(pathname)) return deny(request, 404, 'not found');
    const reason = await verify(env.CH22_MEDIA_HMAC_SECRET, pathname, url.searchParams.get('exp'), url.searchParams.get('sig'), Math.floor(Date.now() / 1000));
    if (reason) return deny(request, 403, 'forbidden');
    if (!env.BQ_MEDIA) return deny(request, 500, 'unavailable');

    const key = pathname.slice(1);
    const ext = key.slice(key.lastIndexOf('.') + 1);
    const head = await env.BQ_MEDIA.head(key);
    if (!head) return deny(request, 404, 'not found');
    const size = head.size;
    const range = method === 'GET' ? parseRange(request.headers.get('Range'), size) : null;
    const headers = corsHeaders(request);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Type', (head.httpMetadata && head.httpMetadata.contentType) || TYPES[ext] || 'application/octet-stream');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('ETag', head.httpEtag);
    // Signed URLs are per-viewer and short-lived: never store in shared caches.
    headers.set('Cache-Control', 'private, no-store');
    if (range === 'unsatisfiable') {
        headers.set('Content-Range', 'bytes */' + size);
        return new Response(null, { status: 416, headers: headers });
    }
    if (method === 'HEAD') {
        headers.set('Content-Length', String(size));
        return new Response(null, { status: 200, headers: headers });
    }
    const obj = await env.BQ_MEDIA.get(key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
    if (!obj) return deny(request, 404, 'not found');
    if (range) {
        headers.set('Content-Range', 'bytes ' + range.offset + '-' + (range.offset + range.length - 1) + '/' + size);
        headers.set('Content-Length', String(range.length));
        return new Response(obj.body, { status: 206, headers: headers });
    }
    headers.set('Content-Length', String(size));
    return new Response(obj.body, { status: 200, headers: headers });
}

export default {
    fetch: function (request, env) { return handle(request, env); },
};

export const _test = { verify: verify, parseRange: parseRange };
