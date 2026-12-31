'use strict';

// Automatic payout pause on a spike (Spam/Abuse F), Dec 31 2026.
//
// Every payout reservation records its gross sats in a per-minute bucket
// (payout_spike_minutes/{minute}). The last 60 minutes are summed. If the sum
// plus this payout is over the threshold (config/payoutSpike.hourlyMaxSats,
// default 5,000), the app kill switch (config/killSwitch) is turned on with no
// auto-return, an audit row and an admin alert are written, and the payout is
// refused.
//
// Red Team NEW-3 (Dec 31): the check and the record happen in ONE step inside
// the payout's reserving transaction (reserveInTx). The buckets are read with
// the transaction, and the current minute is written back as a plain sum
// (read + add), so it always adds to the bucket and never overwrites it, and
// two concurrent reservations conflict on the minute doc and retry.
//
// Fails closed: if the buckets or config cannot be read, the payout is refused.
// After a restore the buckets are whatever was restored; the kill switch, once
// on, is never turned off here.

const WINDOW_MIN = 60;
const ALERT_FRACTION = 0.6;
const DEFAULT_HOURLY_MAX_SATS = 5000;
const PAUSE_ERROR = 'Sats payouts are paused for a quick check. Try again later.';
const UNREADABLE_ERROR = 'Sats claims are paused for a moment. Try again later.';

function minuteId(ms) { return 'm' + Math.floor(ms / 60000); }

function thresholdOf(snap) {
    if (!snap || !snap.exists) return DEFAULT_HOURLY_MAX_SATS;
    const v = (snap.data() || {}).hourlyMaxSats;
    if (v === undefined || v === null) return DEFAULT_HOURLY_MAX_SATS;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0; // malformed -> everything trips (fail closed)
    return n;
}

function bucketSats(s) {
    if (!s || !s.exists) return 0;
    const n = Number((s.data() || {}).sats);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function bucketRefs(db, nowMs) {
    const refs = [];
    const cur = Math.floor(nowMs / 60000);
    for (let i = 0; i < WINDOW_MIN; i++) refs.push(db.collection('payout_spike_minutes').doc('m' + (cur - i)));
    return refs;
}

async function readThreshold(db) {
    return thresholdOf(await db.collection('config').doc('payoutSpike').get());
}

async function sumWindow(db, nowMs) {
    const refs = bucketRefs(db, nowMs);
    const snaps = typeof db.getAll === 'function'
        ? await db.getAll.apply(db, refs)
        : await Promise.all(refs.map(function (r) { return r.get(); }));
    let sum = 0;
    (snaps || []).forEach(function (s) { sum += bucketSats(s); });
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

// Read-only pre-check (kept for callers that want an early refusal).
async function check(db, admin, amount, source, nowMs) {
    const now = Number(nowMs) || Date.now();
    let threshold;
    let sum;
    try {
        threshold = await readThreshold(db);
        sum = await sumWindow(db, now);
    } catch (e) {
        return { ok: false, code: 'spike_unreadable', error: UNREADABLE_ERROR };
    }
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (sum + amt > threshold) {
        try { await trip(db, admin, { windowSats: sum + amt, threshold: threshold, source: source, nowMs: now }); }
        catch (e) { /* still refuse */ }
        return { ok: false, code: 'spike_pause', error: PAUSE_ERROR };
    }
    return { ok: true, windowSats: sum, threshold: threshold };
}

// ---- In-transaction reservation (NEW-3).
// Call readInTx FIRST, before any write in the transaction. Then, once the
// payout is otherwise approved and before the transaction writes its
// reservation, call commitInTx. If commitInTx returns ok:false the caller must
// make NO writes (throw or return) and then call afterRefusal.
async function readInTx(t, db, nowMs) {
    const now = Number(nowMs) || Date.now();
    try {
        const cfg = await t.get(db.collection('config').doc('payoutSpike'));
        const refs = bucketRefs(db, now);
        const snaps = [];
        for (let i = 0; i < refs.length; i++) snaps.push(await t.get(refs[i]));
        let sum = 0;
        snaps.forEach(function (s) { sum += bucketSats(s); });
        return { ok: true, nowMs: now, threshold: thresholdOf(cfg), sum: sum, current: bucketSats(snaps[0]), ref: refs[0] };
    } catch (e) {
        return { ok: false, code: 'spike_unreadable', error: UNREADABLE_ERROR };
    }
}

function commitInTx(t, state, amount, source) {
    if (!state || state.ok !== true) return { ok: false, code: 'spike_unreadable', error: UNREADABLE_ERROR };
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (state.sum + amt > state.threshold) {
        return { ok: false, code: 'spike_pause', error: PAUSE_ERROR, trip: { windowSats: state.sum + amt, threshold: state.threshold, source: source || '', nowMs: state.nowMs } };
    }
    t.set(state.ref, { sats: state.current + amt, minute: Math.floor(state.nowMs / 60000) }, { merge: true });
    const alertAt = state.threshold * ALERT_FRACTION;
    return {
        ok: true,
        windowSats: state.sum + amt,
        threshold: state.threshold,
        minute: Math.floor(state.nowMs / 60000),
        alert: state.sum + amt >= alertAt && state.sum < alertAt,
    };
}

// After the transaction refused (and wrote nothing): trip the kill switch if
// the limit was passed.
async function afterRefusal(db, admin, result) {
    if (result && result.trip) {
        try { await trip(db, admin, result.trip); } catch (e) { /* still refused */ }
    }
}

// Legacy best-effort record. Adds to the bucket with a transaction (never
// overwrites), even when admin is null.
async function record(db, admin, amount, nowMs) {
    const now = Number(nowMs) || Date.now();
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    const ref = db.collection('payout_spike_minutes').doc(minuteId(now));
    await db.runTransaction(async function (t) {
        const snap = await t.get(ref);
        t.set(ref, { sats: bucketSats(snap) + amt, minute: Math.floor(now / 60000) }, { merge: true });
    });
}

// Undo a counted reservation that was released without paying (M1). Only
// subtracts while the bucket is still inside the rolling window.
async function releaseCounted(db, minute, amount) {
    const m = Number(minute);
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (!Number.isFinite(m) || m <= 0 || amt <= 0) return;
    if (Math.floor(Date.now() / 60000) - m >= WINDOW_MIN) return;
    const ref = db.collection('payout_spike_minutes').doc('m' + m);
    await db.runTransaction(async function (t) {
        const snap = await t.get(ref);
        t.set(ref, { sats: Math.max(0, bucketSats(snap) - amt), minute: m }, { merge: true });
    });
}

// Alert-only tier (M1): once the rolling hour passes 60% of the limit, alert
// admins without pausing. At most one alert per 10 minutes.
async function alertOnly(db, admin, result, source) {
    if (!result || result.alert !== true) return;
    try {
        const ref = db.collection('payout_spike_state').doc('alert');
        let send = false;
        await db.runTransaction(async function (t) {
            const snap = await t.get(ref);
            const last = snap.exists ? Number((snap.data() || {}).atMs) || 0 : 0;
            if (Date.now() - last < 10 * 60000) return;
            send = true;
            t.set(ref, { atMs: Date.now() }, { merge: true });
        });
        if (!send) return;
        const noteRef = db.collection('admin_notifications').doc('spike_warning_' + Date.now());
        await db.runTransaction(async function (t) { t.set(noteRef, {
            type: 'payout_spike_warning',
            message: 'Payouts in the last hour reached ' + result.windowSats + ' sats, over 60% of the ' + result.threshold + '-sat pause limit (' + String(source || '') + '). Not paused.',
            read: false,
            createdAt: new Date(),
        }); });
    } catch (e) { /* alert only */ }
}

module.exports = { WINDOW_MIN, DEFAULT_HOURLY_MAX_SATS, check, record, minuteId, readInTx, commitInTx, afterRefusal, trip, releaseCounted, alertOnly, ALERT_FRACTION };
