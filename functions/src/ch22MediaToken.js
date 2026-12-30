'use strict';

// Channel 22 signed media links (HMAC-SHA256). Shared format between the
// Firebase callable getCh22MediaUrl (signer) and the ch22-media Cloudflare
// Worker (verifier). Keep workers/ch22-media/worker.js in sync (tested).
//
// URL: https://media.bitcoineducation.quest/o/<32 hex>.<mp4|vtt|srt>?exp=<unix s>&sig=<64 hex>
// sig = HMAC-SHA256(secret, "bq-ch22-media-v1\n" + pathname + "\n" + exp)
// The signature covers the object path and the expiry, so a token for one
// object cannot be replayed for another, and exp cannot be extended.

const crypto = require('crypto');

const MEDIA_ORIGIN = 'https://media.bitcoineducation.quest';
const STAGING_PROJECT = 'bitcoin-quest-staging';
const STAGING_MEDIA_ORIGIN = 'https://media-staging.bitcoineducation.quest';
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+$/;

function currentProjectId() {
    if (process.env.GCLOUD_PROJECT) return process.env.GCLOUD_PROJECT;
    if (process.env.GCP_PROJECT) return process.env.GCP_PROJECT;
    try {
        const cfg = JSON.parse(process.env.FIREBASE_CONFIG || '{}');
        if (cfg && typeof cfg.projectId === 'string') return cfg.projectId;
    } catch (e) { /* no config */ }
    return '';
}

// Media host comes from config (CH22_MEDIA_ORIGIN), never from the caller.
// Live (CH22_MEDIA_ORIGIN unset): the live media host, as before.
// Staging project: CH22_MEDIA_ORIGIN is required and must be the staging media
// host. Missing, malformed, or the live host means no links are signed.
function mediaOrigin(env, projectId) {
    const e = env || process.env;
    const pid = typeof projectId === 'string' ? projectId : currentProjectId();
    const configured = typeof e.CH22_MEDIA_ORIGIN === 'string' ? e.CH22_MEDIA_ORIGIN.trim().replace(/\/+$/, '') : '';
    if (pid === STAGING_PROJECT) {
        if (configured !== STAGING_MEDIA_ORIGIN) return '';
        return configured;
    }
    if (!configured) return MEDIA_ORIGIN;
    return ORIGIN_RE.test(configured) ? configured : '';
}
const TOKEN_TTL_SECONDS = 15 * 60; // Red Team: links expire within minutes.
const MAX_TTL_SECONDS = 20 * 60; // verifier refuses tokens minted further out
const CLOCK_SKEW_SECONDS = 30;
const SIG_CONTEXT = 'bq-ch22-media-v1';
const KEY_RE = /^o\/[0-9a-f]{32}\.(mp4|vtt|srt)$/;
const MIN_SECRET_LENGTH = 32;

function normalizeKey(key) {
    if (typeof key !== 'string') return '';
    const k = key.charAt(0) === '/' ? key.slice(1) : key;
    return KEY_RE.test(k) ? k : '';
}

function signingString(pathname, exp) {
    return SIG_CONTEXT + '\n' + pathname + '\n' + String(exp);
}

function hmacHex(secret, message) {
    return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

function secretOk(secret) {
    return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH;
}

// Returns the signed URL, or '' when the key or secret is unusable.
function signMediaUrl(secret, key, nowMs, ttlSeconds) {
    const k = normalizeKey(key);
    if (!k || !secretOk(secret)) return '';
    const ttl = Math.min(Math.max(1, Math.floor(ttlSeconds || TOKEN_TTL_SECONDS)), TOKEN_TTL_SECONDS);
    const exp = Math.floor((typeof nowMs === 'number' ? nowMs : Date.now()) / 1000) + ttl;
    const sig = hmacHex(secret, signingString('/' + k, exp));
    const origin = mediaOrigin();
    if (!origin) return '';
    return origin + '/' + k + '?exp=' + exp + '&sig=' + sig;
}

function safeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// pathname: "/o/<hex>.mp4"; params: { exp, sig } strings.
// Returns { ok, reason }.
function verifyMediaToken(secret, pathname, params, nowMs) {
    if (!secretOk(secret)) return { ok: false, reason: 'no-secret' };
    const k = normalizeKey(pathname);
    if (!k || pathname !== '/' + k) return { ok: false, reason: 'bad-path' };
    const p = params || {};
    const expStr = typeof p.exp === 'string' ? p.exp : '';
    const sig = typeof p.sig === 'string' ? p.sig : '';
    if (!/^[0-9]{9,11}$/.test(expStr)) return { ok: false, reason: 'bad-exp' };
    if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: 'bad-sig' };
    const exp = Number(expStr);
    const now = Math.floor((typeof nowMs === 'number' ? nowMs : Date.now()) / 1000);
    if (exp <= now) return { ok: false, reason: 'expired' };
    if (exp > now + MAX_TTL_SECONDS + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'exp-too-far' };
    const want = hmacHex(secret, signingString(pathname, expStr));
    if (!safeEqualHex(want, sig)) return { ok: false, reason: 'bad-signature' };
    return { ok: true, reason: '' };
}

module.exports = {
    MEDIA_ORIGIN,
    STAGING_MEDIA_ORIGIN,
    STAGING_PROJECT,
    mediaOrigin,
    TOKEN_TTL_SECONDS,
    MAX_TTL_SECONDS,
    CLOCK_SKEW_SECONDS,
    SIG_CONTEXT,
    KEY_RE,
    MIN_SECRET_LENGTH,
    normalizeKey,
    signingString,
    secretOk,
    signMediaUrl,
    verifyMediaToken,
};
