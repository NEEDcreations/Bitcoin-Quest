// Server-only abuse-watch lists. The values live in Firestore at
// private_banks/abuse_watch (Admin SDK only; clients cannot read it) and are
// read at request time and cached per instance for a few minutes. When the
// document is missing or malformed, every list is empty, so the admin reports
// simply show no matches.
'use strict';

const DOC_PATH = ['private_banks', 'abuse_watch'];
const MAX_ITEMS = 500;
const CACHE_MS = 5 * 60 * 1000;
let cache = null;
let cacheAt = 0;

function strList(v) {
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return typeof x === 'string' && x.trim(); })
        .map(function (x) { return x.trim(); })
        .slice(0, MAX_ITEMS);
}

function patternList(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const p of v.slice(0, MAX_ITEMS)) {
        if (!p || typeof p.source !== 'string' || !p.source) continue;
        const flags = typeof p.flags === 'string' ? p.flags.replace(/[^imsu]/g, '') : 'i';
        try { out.push(new RegExp(p.source, flags)); } catch (e) { /* skip invalid */ }
    }
    return out;
}

function rawCount(v) {
    return Array.isArray(v) ? Math.min(v.length, MAX_ITEMS) : 0;
}

// status: missing, unreadable, empty, partial (some entries dropped) or ok.
function statusOf(state, lists, raw) {
    if (state === 'missing' || state === 'unreadable') return state;
    const kept = lists.watchlistUids.length + lists.blacklistedLn.length + lists.knownEmailPatterns.length;
    const given = raw.watchlistUids + raw.blacklistedLn + raw.knownEmailPatterns;
    if (given === 0) return 'empty';
    if (kept < given) return 'partial';
    if (!lists.watchlistUids.length || !lists.blacklistedLn.length || !lists.knownEmailPatterns.length) return 'partial';
    return 'ok';
}

function normalize(data, state) {
    const d = data && typeof data === 'object' ? data : {};
    const lists = {
        watchlistUids: strList(d.watchlistUids),
        blacklistedLn: strList(d.blacklistedLn),
        knownEmailPatterns: patternList(d.knownEmailPatterns),
    };
    const raw = {
        watchlistUids: rawCount(d.watchlistUids),
        blacklistedLn: rawCount(d.blacklistedLn),
        knownEmailPatterns: rawCount(d.knownEmailPatterns),
    };
    lists.status = statusOf(state || 'present', lists, raw);
    lists.counts = {
        watchlistUids: lists.watchlistUids.length,
        blacklistedLn: lists.blacklistedLn.length,
        knownEmailPatterns: lists.knownEmailPatterns.length,
    };
    return lists;
}

function configAlert(cfg) {
    const s = cfg && cfg.status;
    if (!s || s === 'ok') return null;
    const why = {
        missing: 'is missing',
        unreadable: 'could not be read',
        empty: 'is empty',
        partial: 'is partly invalid or has an empty list',
    }[s] || s;
    return 'Abuse-watch config private_banks/abuse_watch ' + why + '. Watchlist checks may show no matches.';
}

async function readConfig(db) {
    try {
        const snap = await db.collection(DOC_PATH[0]).doc(DOC_PATH[1]).get();
        if (!snap.exists) {
            console.warn('[abuseWatchConfig] config document missing; using empty lists');
            return normalize(null, 'missing');
        }
        return normalize(snap.data(), 'present');
    } catch (e) {
        console.warn('[abuseWatchConfig] read failed; using empty lists');
        return null;
    }
}

async function loadAbuseWatchConfig(db) {
    if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
    const cfg = await readConfig(db);
    // A failed read is not cached, so the next request tries again.
    if (!cfg) return cache || normalize(null, 'unreadable');
    cache = cfg;
    cacheAt = Date.now();
    return cfg;
}

function clearAbuseWatchCache() { cache = null; cacheAt = 0; }

module.exports = { loadAbuseWatchConfig, clearAbuseWatchCache, normalize, configAlert, DOC_PATH };
