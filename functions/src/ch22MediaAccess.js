'use strict';

// Who may receive Channel 22 signed media links. Pure decision, reusing the
// watch check-in gate (tctvCh22Gate): same Premium entitlement, admin claim,
// Kids and seat rules, launch gate and premium_config/tctv_ch22 switch.
//
// Differences from watch credit, on purpose:
//   - Signed-out and anonymous callers never get links.
//   - In the 'open' state anyone signed in may watch (Kids and seats still
//     out), matching the client. Watch credit stays Premium-only there.
//   - Only hosted Originals (bq-originals-01..05) get links.

const gate = require('./tctvCh22Gate');
const premium = require('./premium');
const originals = require('./tctvOriginals');

// input: { signedIn, user, entitlement, auth, access, videoId, nowMs, projectId }
// returns { allowed, reason }
function ch22MediaAccess(input) {
    const i = input || {};
    if (!i.signedIn) return { allowed: false, reason: 'signed-out' };
    if (!originals.isOriginal(i.videoId)) return { allowed: false, reason: 'ch22-not-original' };
    const user = i.user || {};
    if (gate.isRestrictedAccount(user)) return { allowed: false, reason: 'ch22-restricted-account' };
    const admin = gate.isAdminClaim(i.auth);
    if (!admin && !gate.ch22LaunchOpen(i.nowMs, i.projectId)) return { allowed: false, reason: 'ch22-not-launched' };
    const access = i.access === 'open' ? 'open' : 'premium';
    if (access === 'open') return { allowed: true, reason: '' };
    const paid = premium.isPremiumActive(i.entitlement || null, i.nowMs) === true;
    if (paid || admin) return { allowed: true, reason: '' };
    return { allowed: false, reason: 'ch22-premium-required' };
}

// Server-only map premium_config/tctv_ch22_media:
//   { items: { "bq-originals-01": { mp4: "o/<32hex>.mp4", vtt: "o/<32hex>.vtt", srt: "o/<32hex>.srt" }, ... } }
// Written at ship time by scripts/ch22-media-rekey.js output. Never in client code.
const MEDIA_MAP_DOC = 'tctv_ch22_media';
const token = require('./ch22MediaToken');

function mediaKeysFor(snap, videoId) {
    if (!snap || !snap.exists) return null;
    const d = snap.data() || {};
    const items = d.items && typeof d.items === 'object' ? d.items : {};
    const row = items[videoId];
    if (!row || typeof row !== 'object') return null;
    const mp4 = token.normalizeKey(row.mp4);
    const vtt = row.vtt ? token.normalizeKey(row.vtt) : '';
    const srt = row.srt ? token.normalizeKey(row.srt) : '';
    if (!mp4 || !mp4.endsWith('.mp4')) return null;
    if (row.vtt && (!vtt || !vtt.endsWith('.vtt'))) return null;
    if (row.srt && (!srt || !srt.endsWith('.srt'))) return null;
    return { mp4: mp4, vtt: vtt, srt: srt };
}

module.exports = { ch22MediaAccess, mediaKeysFor, MEDIA_MAP_DOC };
