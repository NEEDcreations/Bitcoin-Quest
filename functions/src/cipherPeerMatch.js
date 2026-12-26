'use strict';

// Pure helpers for findCipherPeerMatches (functions/src/gifting.js).
// A caller sees only labels that line up with their own holdings, and only for
// accepted peers. Nothing else about a peer's inventory leaves the server.

const MAX_PEERS = 60;
const IN_CHUNK = 30;
const MAX_MATCHES = 20;
const MAX_LABELS = 10;

function normLabel(label) {
    return String(label == null ? '' : label).replace(/\s+/g, '').toUpperCase().slice(0, 12);
}

function peerList(peers, selfUid) {
    const out = [];
    const seen = new Set();
    (Array.isArray(peers) ? peers : []).forEach(function(p) {
        if (typeof p !== 'string') return;
        const id = p.trim();
        if (id.length < 4 || id.length > 128 || id === selfUid || seen.has(id)) return;
        seen.add(id);
        out.push(id);
    });
    return out.slice(0, MAX_PEERS);
}

function labelSet(labels, allowed) {
    const ok = Array.isArray(allowed) ? new Set(allowed.map(normLabel)) : null;
    const out = new Set();
    (Array.isArray(labels) ? labels : []).forEach(function(l) {
        const n = normLabel(l);
        if (!n) return;
        if (ok && !ok.has(n)) return;
        out.add(n);
    });
    return out;
}

function chunk(list, size) {
    const n = Math.max(1, size || IN_CHUNK);
    const out = [];
    for (let i = 0; i < (list || []).length; i += n) out.push(list.slice(i, i + n));
    return out;
}

// rows: [{ ownerId, label }] from peers' inventory keys / locked ciphers.
function buildPeerMatches(opts) {
    const o = opts || {};
    const peers = new Set(Array.isArray(o.peers) ? o.peers : []);
    const myKeys = labelSet(o.myKeyLabels, o.allowedLabels);
    const myCiphers = labelSet(o.myCipherLabels, o.allowedLabels);
    const names = o.names || {};
    const by = new Map();
    function slot(uid) {
        if (!by.has(uid)) by.set(uid, { needs: new Set(), has: new Set() });
        return by.get(uid);
    }
    (o.peerCiphers || []).forEach(function(r) {
        if (!r || !peers.has(r.ownerId)) return;
        const l = normLabel(r.label);
        if (l && myKeys.has(l)) slot(r.ownerId).needs.add(l);
    });
    (o.peerKeys || []).forEach(function(r) {
        if (!r || !peers.has(r.ownerId)) return;
        const l = normLabel(r.label);
        if (l && myCiphers.has(l)) slot(r.ownerId).has.add(l);
    });
    const out = [];
    by.forEach(function(v, uid) {
        const needs = Array.from(v.needs).sort().slice(0, MAX_LABELS);
        const has = Array.from(v.has).sort().slice(0, MAX_LABELS);
        if (!needs.length && !has.length) return;
        out.push({ uid: uid, name: String(names[uid] || 'Bitcoiner'), needsYourKeys: needs, hasKeysForYou: has });
    });
    out.sort(function(a, b) {
        const d = (b.needsYourKeys.length + b.hasKeysForYou.length) - (a.needsYourKeys.length + a.hasKeysForYou.length);
        if (d) return d;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : (a.uid < b.uid ? -1 : 1));
    });
    return out.slice(0, MAX_MATCHES);
}

module.exports = { normLabel, peerList, labelSet, chunk, buildPeerMatches, MAX_PEERS, IN_CHUNK, MAX_MATCHES, MAX_LABELS };
