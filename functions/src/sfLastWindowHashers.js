// Last SF Window hashers list (Dec 20, 2026).
//
// Phil: "from now on show a list of users who hashed and their total hashes
// from the last window ... in order from most hashes to least per window".
//
// Recording only. This module reads the per-hash records already written by
// hashForFavor (satoshiFavor/current/hashes, each with uid, username, cycleId)
// and adds a `hashers` array to the public satoshiFavor/lastWindow summary doc.
// It never writes satoshiFavor/current, never touches winner selection, the
// difficulty target, pool epochs, block claims, sats or any payout math.
//
// Why the hash records and not session_hashes: session_hashes keeps one doc per
// user that is overwritten when that user hashes in a later window, so it is not
// a durable per-window record. The hash records keep their cycleId.
'use strict';

const { cleanSolverName } = require('./satoshiFavor');

const MAX_STORED_HASHERS = 500;
// Re-check a freshly closed window for a few minutes in case a hash write that
// was in flight at close time lands just after the first pass.
const RECHECK_MS = 5 * 60 * 1000;

function millisOf(v) {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (v instanceof Date) return v.getTime();
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nameKey(h) {
  return String(h.username || '').toLowerCase();
}

// Most hashes first. Ties: alphabetical by username (case-insensitive, unnamed
// last), then uid, so the order is stable between runs.
function compareHashers(a, b) {
  if ((b.hashes || 0) !== (a.hashes || 0)) return (b.hashes || 0) - (a.hashes || 0);
  const an = nameKey(a), bn = nameKey(b);
  if (!an !== !bn) return an ? -1 : 1;
  if (an !== bn) return an < bn ? -1 : 1;
  const au = String(a.uid || ''), bu = String(b.uid || '');
  return au < bu ? -1 : au > bu ? 1 : 0;
}

function sortHashers(list) {
  return (Array.isArray(list) ? list.slice() : []).sort(compareHashers);
}

// hashDocs: array of hash record data ({ uid, username }).
// Returns { hashers: [{ uid, username, hashes }] sorted, hasherCount, hashCount }.
function aggregateHashers(hashDocs, opts) {
  const cap = (opts && opts.cap) || MAX_STORED_HASHERS;
  const byUid = new Map();
  let hashCount = 0;
  for (const d of Array.isArray(hashDocs) ? hashDocs : []) {
    if (!d || typeof d !== 'object') continue;
    const uid = typeof d.uid === 'string' ? d.uid : '';
    if (!uid) continue;
    hashCount++;
    let row = byUid.get(uid);
    if (!row) { row = { uid: uid, username: null, hashes: 0 }; byUid.set(uid, row); }
    row.hashes++;
    const name = cleanSolverName(d.username);
    if (name) row.username = name; // latest clean name wins
  }
  const all = sortHashers(Array.from(byUid.values()));
  return {
    hashers: all.slice(0, cap).map(h => ({ uid: h.uid, username: h.username || null, hashes: h.hashes })),
    hasherCount: all.length,
    hashCount: hashCount,
    truncated: all.length > cap,
  };
}

// Should this lastWindow doc get (or refresh) its hashers list?
function needsHashers(lw, nowMs) {
  if (!lw || typeof lw !== 'object') return false;
  if (!lw.cycleId || typeof lw.cycleId !== 'string') return false; // legacy/stub without a cycle
  if (!Array.isArray(lw.hashers)) return true;
  if (lw.hashersCycleId !== lw.cycleId) return true;
  const ended = millisOf(lw.endedAt);
  return ended > 0 && (Number(nowMs) || Date.now()) - ended < RECHECK_MS;
}

// Fill satoshiFavor/lastWindow.hashers for the closed window if needed.
// Merge-writes only the hashers fields, and only if lastWindow still describes
// the same cycle when the write happens.
async function recordLastWindowHashers(store, nowMs) {
  const db = store;
  const lwRef = db.collection('satoshiFavor').doc('lastWindow');
  const snap = await lwRef.get();
  if (!snap.exists) return { wrote: false, reason: 'missing' };
  const lw = snap.data() || {};
  if (!needsHashers(lw, nowMs)) return { wrote: false, reason: 'skip' };
  const cycleId = lw.cycleId;

  const hashesSnap = await db.collection('satoshiFavor').doc('current').collection('hashes')
    .where('cycleId', '==', cycleId).get();
  const docs = [];
  hashesSnap.forEach(d => docs.push(d.data() || {}));
  const agg = aggregateHashers(docs);

  // Nothing recorded and nothing to record: leave the doc alone (legacy window
  // whose hash records are gone) so the UI shows its normal fallback.
  if (agg.hashCount === 0 && !(Number(lw.totalHashes) === 0)) {
    return { wrote: false, reason: 'no-hash-records' };
  }

  return db.runTransaction(async (t) => {
    const cur = await t.get(lwRef);
    if (!cur.exists) return { wrote: false, reason: 'missing' };
    const now = cur.data() || {};
    if (now.cycleId !== cycleId) return { wrote: false, reason: 'cycle-changed' };
    if (Array.isArray(now.hashers) && now.hashersCycleId === cycleId &&
        JSON.stringify(now.hashers) === JSON.stringify(agg.hashers) &&
        now.hasherCount === agg.hasherCount) {
      return { wrote: false, reason: 'unchanged' };
    }
    t.set(lwRef, {
      hashers: agg.hashers,
      hasherCount: agg.hasherCount,
      hashersCycleId: cycleId,
      hashersTruncated: agg.truncated,
    }, { merge: true });
    return { wrote: true, hasherCount: agg.hasherCount, hashCount: agg.hashCount };
  });
}

module.exports = {
  MAX_STORED_HASHERS,
  RECHECK_MS,
  aggregateHashers,
  sortHashers,
  compareHashers,
  needsHashers,
  recordLastWindowHashers,
};
