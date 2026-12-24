'use strict';

// Server-readable Timechain TV YouTube video list (server video-list hardening).
//
// tctvYoutubeIds.json is generated from timechain-tv.js by
// tools/tctv-import/export_tctv_youtube_ids.js. tests/test-tctv-ch22-server.js
// fails if the two drift apart.
//
// YouTube watch credit requires a well-shaped id that is in this list.
// While YOUTUBE_CATALOG_ENFORCE is false, the old shape-only check stays and
// a would-deny is logged (no uid in the log). If enforce is on and the list
// is missing or empty, YouTube credit fails closed.
// Bitcoin Quest Originals (Cloudflare Stream ids) are not in this list and
// stay on tctvOriginals.isOriginal.

const originals = require('./tctvOriginals');

// Flip to true only after a functions deploy with enforce off has shown no
// unexpected would-deny logs (rollout step in the server video-list plan).
const YOUTUBE_CATALOG_ENFORCE = false;

let cached = null;
function loadIds() {
    if (cached) return cached;
    let list = [];
    try {
        const raw = require('./tctvYoutubeIds.json');
        if (Array.isArray(raw)) list = raw;
    } catch (e) {
        list = [];
    }
    cached = new Set(list.filter((id) => typeof id === 'string' && id));
    return cached;
}

function catalogHas(videoId) {
    if (typeof videoId !== 'string' || !videoId) return false;
    return loadIds().has(videoId);
}

function catalogSize() {
    return loadIds().size;
}

// opts: { enforce?: boolean, log?: function }
// Returns { creditOk, wouldDeny }.
function youtubeCredit(videoId, opts) {
    const o = opts || {};
    const enforce = typeof o.enforce === 'boolean' ? o.enforce : YOUTUBE_CATALOG_ENFORCE;
    if (!originals.isYoutubeVideoId(videoId)) return { creditOk: false, wouldDeny: false };
    const listed = catalogSize() > 0 && catalogHas(videoId);
    if (listed) return { creditOk: true, wouldDeny: false };
    if (enforce) return { creditOk: false, wouldDeny: true };
    const log = typeof o.log === 'function' ? o.log : console.log;
    try { log('[tctvWatch] youtube id not in catalog (would deny when enforced)'); } catch (e) {}
    return { creditOk: true, wouldDeny: true };
}

module.exports = {
    YOUTUBE_CATALOG_ENFORCE,
    catalogHas,
    catalogSize,
    youtubeCredit,
};
