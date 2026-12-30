'use strict';

// YouTube ids that appear in the Timechain TV catalog. Heartbeats for any
// other 11-character id are refused. Originals are not in this list; the
// caller still accepts originals.isOriginal(videoId).
// Regenerate with: node functions/scripts/generate-tctv-youtube-ids.js --write
// That script is a dry-run unless --write is passed.

const ids = require('./tctvYoutubeIds.json');

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const set = new Set(ids);

function isAllowed(videoId) {
    return typeof videoId === 'string' && YOUTUBE_ID.test(videoId) && set.has(videoId);
}

module.exports = {
    isAllowed: isAllowed,
    size: function () { return set.size; },
};
