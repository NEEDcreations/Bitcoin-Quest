'use strict';

// Automatic payout pause on a spike (Spam/Abuse F), Dec 31 2026.
//
// Every payout reservation records its gross sats in a per-minute bucket
// (payout_spike_minutes/{minute}). Before reserving, a payout path sums the
// last 60 minutes. If the sum plus this payout is over the threshold
// (config/payoutSpike.hourlyMaxSats, default 5,000), the app kill switch
// (config/killSwitch) is turned on with no auto-return, an audit row and an
// admin alert are written, and the payout is refused.
//
// Fails closed: if the buckets or config cannot be read, the payout is refused.
// After a restore the buckets are whatever was restored; the kill switch, once
// on, is never turned off here.

const WINDOW_MIN = 60;
const DEFAULT_HOURLY_MAX_SATS = 5000;

function minuteId(ms) { return 'm' + Math.floor(ms / 60000); }

async function readThreshold(db) {
    const snap = await db.collection('config').doc('payoutSpike').get();
    if (!snap.exists) return DEFAULT_HOURLY_MAX_SATS;
    const v = (snap.data() || {}).hourlyMaxSats;
    if (v === undefined || v === null) return DEFAULT_HOURLY_MAX_SATS;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0; // malformed -> everything trips (fail closed)
    return n;
}

async function sumWindow(db, nowMs) {
    const refs = [];
    const cur = Math.floor(nowMs / 60000);
    for (let i = 0; i < WINDOW_MIN; i++) refs.push(db.collection('payout_spike_minutes').doc('m' + (cur - i)));
    const snaps = typeof db.getAll === 'function'
        ? await db.getAll.apply(db, refs)
        : await Promise.all(refs.map(function (r) { return r.get(); }));
    let sum = 0;
    (snaps || []).forEach(function (s) {
        if (s && s.exists) {
            const n = Number((s.data() || {}).sats);
            if (Number.isFinite(n) && n > 0) sum += n;
        }
    });
    return sum;
}

async function trip(db, admin, info) {
    const ref = db.collection('config').doc('killSwitch');
    await db.runTransaction(async function (t) {
        const snap = await t.get(ref);
        const cur = snap.exists ? (snap.data() || {}) : {};
        if (cur.enabled === true && cur.autoReenableAt == null) return;
        t.set(ref, {
            enabled: true,
            mode: 'offline',
            autoReenableAt: null,
            reason: 'Automatic pause: payouts in one hour passed the spike limit.',
            updatedAt: admin && admin.firestore ? admin.firestore.FieldValue.serverTimestamp() : new Date(),
            updatedBy: 'payout-spike-guard',
        }, { merge: true });
        t.set(db.collection('kill_switch_audit').doc(), {
            action: 'auto_pause_payout_spike',
            windowSats: info.windowSats,
            thresholdSats: info.threshold,
            source: info.source || '',
            atMs: info.nowMs,
        });
    });
    try {
        await db.collection('admin_notifications').add({
            type: 'payout_spike_pause',
            message: 'Payouts were paused automatically: ' + info.windowSats + ' sats in the last hour, limit ' + info.threshold + '.',
            read: false,
            createdAt: admin && admin.firestore ? admin.firestore.FieldValue.serverTimestamp() : new Date(),
        });
    } catch (e) { /* pause already applied */ }
}

// Returns { ok } . Call before reserving.
async function check(db, admin, amount, source, nowMs) {
    const now = Number(nowMs) || Date.now();
    let threshold;
    let sum;
    try {
        threshold = await readThreshold(db);
        sum = await sumWindow(db, now);
    } catch (e) {
        return { ok: false, code: 'spike_unreadable', error: 'Sats claims are paused for a moment. Try again later.' };
    }
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (sum + amt > threshold) {
        try { await trip(db, admin, { windowSats: sum + amt, threshold: threshold, source: source, nowMs: now }); }
        catch (e) { /* still refuse */ }
        return { ok: false, code: 'spike_pause', error: 'Sats payouts are paused for a quick check. Try again later.' };
    }
    return { ok: true, windowSats: sum, threshold: threshold };
}

// Record a reserved payout. Best effort; a failed record is logged by caller.
async function record(db, admin, amount, nowMs) {
    const now = Number(nowMs) || Date.now();
    const inc = admin && admin.firestore ? admin.firestore.FieldValue.increment(Math.max(0, Math.floor(Number(amount) || 0))) : Math.max(0, Math.floor(Number(amount) || 0));
    await db.collection('payout_spike_minutes').doc(minuteId(now)).set({ sats: inc, minute: Math.floor(now / 60000) }, { merge: true });
}

module.exports = { WINDOW_MIN, DEFAULT_HOURLY_MAX_SATS, check, record, minuteId };
