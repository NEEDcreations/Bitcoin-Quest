'use strict';

// Bitcoin Quest Premium: Alby (NWC) backup invoice provider.
// Phil, Dec 30, 2026: Start9 BTCPay is the main bitcoin path; Alby is the backup.
//
// Off unless PREMIUM_ALBY=on, and only ever used while BTCPay is off, so BTCPay
// stays the main path whenever it is on. The wallet connection string lives in
// Secret Manager as ALBY_PREMIUM_NWC and is bound only on the functions that
// create or look up Alby invoices while the flag is on. It is never logged:
// errors are reduced to a short code (safeNwcError) before anything is written.
//
// The connection only needs make_invoice, lookup_invoice and get_info. It
// should be a receive-only Alby connection (no pay_invoice permission).

const LIVE_PROJECT = 'bitcoin-education-archive';
const STAGING_PROJECT = 'bitcoin-quest-staging';

const ALBY_SECRET_NAME = 'ALBY_PREMIUM_NWC';
const ALBY_INVOICE_SECONDS = 15 * 60; // same 15 minutes as the BTCPay invoice
const ALBY_CALL_TIMEOUT_MS = 15000;
const PRICE_TIMEOUT_MS = 8000;
const PRICE_CACHE_MS = 60000;
// Sanity band for BTC/USD. Outside it the price is treated as bad and checkout fails closed.
const MIN_BTC_USD = 1000;
const MAX_BTC_USD = 10000000;
const PRICE_SOURCES = Object.freeze([
    { name: 'coingecko', url: 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd', pick: function (j) { return j && j.bitcoin && j.bitcoin.usd; } },
    { name: 'coinbase', url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot', pick: function (j) { return j && j.data && Number(j.data.amount); } },
]);
// Where the buyer's invoice page is served (a Cloud Functions HTTPS URL, so the
// existing app check that pins bitcoin links to one exact host keeps working).
const ALBY_PAGE_HOSTS = Object.freeze({
    'bitcoin-education-archive': 'us-central1-bitcoin-education-archive.cloudfunctions.net',
    'bitcoin-quest-staging': 'us-central1-bitcoin-quest-staging.cloudfunctions.net',
});

function envProject(env) {
    if (env.GCLOUD_PROJECT) return env.GCLOUD_PROJECT;
    try { return (JSON.parse(env.FIREBASE_CONFIG || '{}').projectId) || ''; } catch (e) { return ''; }
}

// On only with PREMIUM_ALBY=on, on the live or staging project. Unknown or
// unset projects are always off (fails closed).
function albyOn(env) {
    const e = env || {};
    const project = envProject(e);
    if (project !== LIVE_PROJECT && project !== STAGING_PROJECT) return false;
    return e.PREMIUM_ALBY === 'on';
}

function albyPageHost(projectId) {
    return ALBY_PAGE_HOSTS[projectId] || null;
}

function albyPageUrl(projectId, orderId) {
    const host = albyPageHost(projectId);
    if (!host) return null;
    return 'https://' + host + '/premiumAlbyInvoice?order=' + encodeURIComponent(orderId);
}

// Shape check only. Never returns or logs the value.
function nwcStringOk(v) {
    if (typeof v !== 'string' || v.length < 40 || v.length > 2000) return false;
    if (!/^nostr\+walletconnect:\/\//i.test(v)) return false;
    try {
        const u = new URL(v.replace(/^nostr\+walletconnect:/i, 'https:'));
        const pub = (u.hostname || '').toLowerCase();
        return /^[0-9a-f]{64}$/.test(pub) && !!u.searchParams.get('secret') && u.searchParams.getAll('relay').length > 0;
    } catch (e) { return false; }
}

// Short, fixed error label. Never the error message, which could echo the
// connection string or relay URL.
function safeNwcError(e) {
    if (!e) return 'error';
    const name = typeof e.name === 'string' ? e.name : '';
    const code = typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : '';
    const msg = typeof e.message === 'string' ? e.message : '';
    if (/timeout/i.test(name) || /timeout/i.test(msg) || code === 'alby_timeout') return 'timeout';
    if (/NOT_FOUND/i.test(code) || /not.?found/i.test(msg)) return 'not_found';
    const label = (name || 'error') + (code ? ':' + code : '');
    return label.replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 60) || 'error';
}

function withTimeout(promise, ms, label) {
    let timer = null;
    const timeout = new Promise(function (_, rej) {
        timer = setTimeout(function () { const err = new Error(label + '_timeout'); err.code = 'alby_timeout'; rej(err); }, ms);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(function () { if (timer) clearTimeout(timer); });
}

// USD cents -> sats at btcUsd, rounded up so we never undercharge.
function centsToSats(cents, btcUsd) {
    const c = Number(cents);
    const p = Number(btcUsd);
    if (!Number.isInteger(c) || c <= 0) throw new Error('bad_amount');
    if (!Number.isFinite(p) || p < MIN_BTC_USD || p > MAX_BTC_USD) throw new Error('bad_btc_price');
    const sats = Math.ceil((c / 100) / p * 1e8 - 1e-6);
    if (!Number.isSafeInteger(sats) || sats < 1) throw new Error('bad_sats');
    return sats;
}

let priceCache = { at: 0, usd: 0, source: null };
async function fetchBtcUsd(fetchImpl, nowMs) {
    if (priceCache.usd && nowMs - priceCache.at < PRICE_CACHE_MS) return { usd: priceCache.usd, source: priceCache.source };
    if (!fetchImpl) throw new Error('no_fetch');
    for (const src of PRICE_SOURCES) {
        try {
            const res = await withTimeout(fetchImpl(src.url, { method: 'GET', redirect: 'error' }), PRICE_TIMEOUT_MS, 'price');
            if (!res || !res.ok) continue;
            const j = await res.json();
            const usd = Number(src.pick(j));
            if (Number.isFinite(usd) && usd >= MIN_BTC_USD && usd <= MAX_BTC_USD) {
                priceCache = { at: nowMs, usd: usd, source: src.name };
                return { usd: usd, source: src.name };
            }
        } catch (e) { /* try the next source */ }
    }
    throw new Error('btc_price_unavailable');
}
function clearPriceCache() { priceCache = { at: 0, usd: 0, source: null }; }

function defaultNwcFactory(url) {
    const { NWCClient } = require('@getalby/sdk');
    return new NWCClient({ nostrWalletConnectUrl: url });
}

// Bolt11 cross-check: the invoice the wallet returned must carry the amount we
// asked for and the payment hash it reported. Returns { ok, reason }.
function bolt11Matches(invoice, paymentHash, sats) {
    if (typeof invoice !== 'string' || !/^ln(bc|tb|bcrt)/i.test(invoice)) return { ok: false, reason: 'bad_invoice' };
    let d;
    try { d = require('bolt11').decode(invoice); } catch (e) { return { ok: false, reason: 'undecodable' }; }
    const msat = d && d.millisatoshis != null ? Number(d.millisatoshis) : (d && d.satoshis != null ? Number(d.satoshis) * 1000 : NaN);
    if (!Number.isFinite(msat) || msat !== sats * 1000) return { ok: false, reason: 'amount' };
    const tags = (d && d.tags) || [];
    const ph = tags.find(function (t) { return t.tagName === 'payment_hash'; });
    if (!ph || String(ph.data).toLowerCase() !== String(paymentHash).toLowerCase()) return { ok: false, reason: 'payment_hash' };
    return { ok: true };
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

module.exports = {
    ALBY_SECRET_NAME,
    ALBY_INVOICE_SECONDS,
    ALBY_CALL_TIMEOUT_MS,
    ALBY_PAGE_HOSTS,
    MIN_BTC_USD,
    MAX_BTC_USD,
    albyOn,
    albyPageHost,
    albyPageUrl,
    nwcStringOk,
    safeNwcError,
    withTimeout,
    centsToSats,
    fetchBtcUsd,
    clearPriceCache,
    defaultNwcFactory,
    bolt11Matches,
    escapeHtml,
};
