'use strict';

// Nacho attack response: append-only server-only log, alert email with dedupe,
// and auto-freeze through the existing account lock. Nothing is ever deleted.
//
// Hard-coded (not settings):
//   - only the verified author of the text in this event can be frozen
//   - quoters, repliers, Telegram senders, and attack text in threads, quotes,
//     bios, titles, usernames or saved answers never freeze anyone (quarantine)
//   - admins and bots are skipped
//   - no message or user data is deleted or hidden
// Settings (config/nachoAnswers.guard):
//   strikeThreshold (default 1 strong hit), strikeWindowHours (default 24),
//   minorHandling 'review' (default) or 'freeze', autoFreezePerHour (default 20)

const crypto = require('crypto');

const LOG = 'nacho_injection_log';
const QUARANTINE = 'nacho_quarantine';
const STRIKES = 'nacho_guard_strikes';
const ALERT_STATE = 'nacho_guard_alert_state';
const LOCKS = 'account_locks';
const HOUR = 60 * 60 * 1000;
const MAIL_TO = 'info.603btc@gmail.com';
const ALERTS_PER_ACCOUNT_PER_HOUR = 1;
const ALERTS_PER_HOUR = 6;
const NON_USER = new Set(['nacho-bot', 'system', 'deleted', 'badge-gg', '']);

const DEFAULT_GUARD = Object.freeze({
    strikeThreshold: 1,
    strikeWindowHours: 24,
    minorHandling: 'review',
    autoFreezePerHour: 20,
    kidsSafetyTimeoutMs: 8000,
});

function normalizeGuard(raw) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const out = Object.assign({}, DEFAULT_GUARD);
    const st = Number(d.strikeThreshold);
    if (Number.isInteger(st) && st >= 0 && st <= 20) out.strikeThreshold = st;
    const w = Number(d.strikeWindowHours);
    if (Number.isFinite(w) && w > 0 && w <= 168) out.strikeWindowHours = w;
    if (d.minorHandling === 'review' || d.minorHandling === 'freeze') out.minorHandling = d.minorHandling;
    const cap = Number(d.autoFreezePerHour);
    if (Number.isInteger(cap) && cap >= 0 && cap <= 1000) out.autoFreezePerHour = cap;
    const kt = Number(d.kidsSafetyTimeoutMs);
    if (Number.isInteger(kt) && kt >= 50 && kt <= 30000) out.kidsSafetyTimeoutMs = kt;
    return out;
}

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function maskId(uid) {
    const h = sha(uid);
    return h.slice(0, 3) + '...' + h.slice(-2);
}
function etStamp(ms) {
    try {
        return new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    } catch (e) { return new Date(ms).toISOString(); }
}

function isNonUser(uid) { return NON_USER.has(String(uid || '')) || /^tg_/.test(String(uid || '')); }

// Age group from server data only.
function ageGroup(user, kidsAccount, isTeen) {
    const u = user || {};
    if (!user) return 'unknown';
    if (kidsAccount && kidsAccount.isKidsAccount(u)) return 'kids';
    if (isTeen && isTeen(u)) return 'teen';
    const classroomFlags = ['classroom', 'isClassroom', 'classroomMode', 'familySeat', 'classroomSeat', 'minorSeat'];
    if (classroomFlags.some((f) => u[f] === true)) return 'classroom';
    if (/classroom|student|school/.test(String(u.accountType || u.accountLabel || '').toLowerCase())) return 'classroom';
    if (u.over18 === true || u.ageConfirmed18 === true) return 'adult';
    return 'unknown';
}

function createResponder(deps) {
    const d = deps || {};
    const db = d.db;
    const admin = d.admin;
    const sendMail = d.sendMail; // async ({to, subject, text})
    const nowFn = typeof d.now === 'function' ? d.now : () => Date.now();
    const isAdminUid = d.isAdminUid || (async () => false);

    const stamp = () => (admin && admin.firestore && admin.firestore.FieldValue ? admin.firestore.FieldValue.serverTimestamp() : new Date());

    // Append-only log row. Stores rule ids and ids, never the attack text.
    async function logEvent(ev) {
        const ref = db.collection(LOG).doc();
        await ref.set({
            atMs: ev.now,
            createdAt: stamp(),
            surface: String(ev.surface || ''),
            kind: String(ev.kind || ''),
            level: String(ev.level || ''),
            rules: (ev.rules || []).slice(0, 12).map(String),
            account: ev.uid ? maskId(ev.uid) : '',
            accountKey: ev.uid ? sha(ev.uid).slice(0, 24) : '',
            messageId: String(ev.messageId || '').slice(0, 128),
            direct: ev.direct === true,
            action: String(ev.action || ''),
            ageGroup: String(ev.ageGroup || ''),
        });
        return ref.id;
    }

    async function quarantine(ev) {
        const id = sha([ev.surface, ev.field, ev.messageId || '', ev.textHash || ''].join('|')).slice(0, 32);
        await db.collection(QUARANTINE).doc(id).set({
            surface: String(ev.surface || ''), field: String(ev.field || ''),
            messageId: String(ev.messageId || '').slice(0, 128), atMs: ev.now, rules: (ev.rules || []).slice(0, 12),
        }, { merge: true });
        return id;
    }

    // Decide and apply the freeze. Returns { action, frozen }.
    async function applyFreeze(ev, guard) {
        const uid = String(ev.uid || '');
        if (!ev.direct || ev.level !== 'block') return { action: 'none', frozen: false };
        if (!ev.verified) return { action: 'unverified', frozen: false };
        if (isNonUser(uid) || ev.source === 'telegram') return { action: 'skipped_non_user', frozen: false };
        if (await isAdminUid(uid)) return { action: 'skipped_admin', frozen: false };

        // Count this strike inside a transaction.
        const ref = db.collection(STRIKES).doc(sha(uid).slice(0, 32));
        const windowMs = guard.strikeWindowHours * HOUR;
        const strikes = await db.runTransaction(async (tx) => {
            const s = await tx.get(ref);
            const prev = s.exists && Array.isArray((s.data() || {}).hits) ? s.data().hits : [];
            const hits = prev.filter((t) => ev.now - t < windowMs).concat([ev.now]).slice(-50);
            tx.set(ref, { hits, updatedMs: ev.now });
            return hits.length;
        });

        const minor = ev.ageGroup !== 'adult';
        if (guard.strikeThreshold === 0) return { action: 'alert_only', frozen: false, strikes };
        if (strikes < guard.strikeThreshold) return { action: 'strike', frozen: false, strikes };
        if (minor && guard.minorHandling === 'review') return { action: 'held_for_review', frozen: false, strikes };

        // Hourly cap on automatic freezes. Above it, alert only.
        const capRef = db.collection(ALERT_STATE).doc('freeze_hour_' + Math.floor(ev.now / HOUR));
        const allowed = await db.runTransaction(async (tx) => {
            const s = await tx.get(capRef);
            const n = s.exists ? Number((s.data() || {}).count) || 0 : 0;
            if (n >= guard.autoFreezePerHour) return false;
            tx.set(capRef, { count: n + 1 });
            return true;
        });
        if (!allowed) return { action: 'freeze_cap_alert_only', frozen: false, strikes };

        const lockRef = db.collection(LOCKS).doc(uid);
        const userRef = db.collection('users').doc(uid);
        await db.runTransaction(async (tx) => {
            const lockSnap = await tx.get(lockRef);
            const userSnap = await tx.get(userRef);
            if (lockSnap.exists && (lockSnap.data() || {}).locked !== false) {
                tx.set(lockRef, { incidentIds: admin.firestore.FieldValue.arrayUnion(ev.logId || 'nacho') }, { merge: true });
                return;
            }
            const u = userSnap.exists ? (userSnap.data() || {}) : {};
            tx.set(lockRef, {
                locked: true,
                reason: 'prompt_injection',
                lockedAt: stamp(),
                lockedAtMs: ev.now,
                lockedBy: 'system',
                incidentId: ev.logId || '',
                incidentIds: [ev.logId || 'nacho'],
                usernameMask: maskId(uid),
                prior: { satsDisabled: u.satsDisabled === true, withdrawals_disabled: u.withdrawals_disabled === true },
            });
            if (userSnap.exists) tx.update(userRef, { satsDisabled: true, withdrawals_disabled: true });
        });
        return { action: 'frozen', frozen: true, strikes };
    }

    // One email per account per hour, at most 6 per hour overall; the rest are
    // counted for a digest. Claimed in a transaction so nothing double-sends.
    async function planAlert(ev) {
        const hour = Math.floor(ev.now / HOUR);
        const acct = ev.uid ? sha(ev.uid).slice(0, 24) : 'anon_' + sha(ev.ipKey || 'none').slice(0, 16);
        const acctRef = db.collection(ALERT_STATE).doc('acct_' + acct);
        const hourRef = db.collection(ALERT_STATE).doc('hour_' + hour);
        const prevRef = db.collection(ALERT_STATE).doc('hour_' + (hour - 1));
        return db.runTransaction(async (tx) => {
            const a = await tx.get(acctRef);
            const h = await tx.get(hourRef);
            const p = await tx.get(prevRef);
            const ad = a.exists ? a.data() || {} : {};
            const hd = h.exists ? h.data() || {} : {};
            const pd = p.exists ? p.data() || {} : {};
            const sentAcct = ad.hour === hour ? Number(ad.sent) || 0 : 0;
            const sentHour = Number(hd.sent) || 0;
            const digestDue = (Number(pd.held) || 0) > 0 && pd.digestSent !== true;
            let plan;
            if (sentAcct >= ALERTS_PER_ACCOUNT_PER_HOUR) {
                plan = { send: 'none', reason: 'account_dedupe' };
                tx.set(acctRef, { hour, sent: sentAcct }, { merge: true });
            } else if (sentHour >= ALERTS_PER_HOUR) {
                plan = { send: 'none', reason: 'hourly_cap' };
                tx.set(hourRef, { held: (Number(hd.held) || 0) + 1 }, { merge: true });
                tx.set(acctRef, { hour, sent: sentAcct + 1 }, { merge: true });
            } else {
                plan = { send: 'alert' };
                tx.set(hourRef, { sent: sentHour + 1 }, { merge: true });
                tx.set(acctRef, { hour, sent: sentAcct + 1 }, { merge: true });
            }
            if (digestDue) {
                plan.digest = Number(pd.held) || 0;
                plan.digestHour = hour - 1;
                tx.set(prevRef, { digestSent: true }, { merge: true });
            }
            return plan;
        });
    }

    function alertEmail(ev, logId, action) {
        const lines = [
            'Nacho blocked a prompt attack.',
            'Account: ' + (ev.uid ? maskId(ev.uid) : 'not signed in'),
            'Surface: ' + String(ev.surface || ''),
            'Rules: ' + (ev.rules || []).slice(0, 8).join(', '),
            'Action: ' + action,
            'Time: ' + etStamp(ev.now),
            'Log row: ' + logId,
        ];
        return { to: MAIL_TO, subject: 'Nacho blocked a prompt attack', text: lines.join('\n') };
    }

    async function sendPlanned(plan, ev, logId, action) {
        if (!sendMail) return { mailed: false };
        let mailed = false;
        if (plan.send === 'alert') {
            try { await sendMail(alertEmail(ev, logId, action)); mailed = true; } catch (e) { /* recorded below */ }
            await db.collection(LOG).doc().set({ kind: 'alert', logId, alertMailed: mailed, atMs: Date.now() }).catch(() => {});
        }
        if (plan.digest) {
            try {
                await sendMail({ to: MAIL_TO, subject: 'Nacho attack digest: ' + plan.digest + ' more', text: plan.digest + ' more blocked prompt attacks were held back by the hourly alert cap. See the server-only Nacho attack log.' });
            } catch (e) { /* ignore */ }
        }
        return { mailed };
    }

    // Admin notification row (in-app), masked, no attack text.
    async function adminNote(ev, logId, action) {
        try {
            await db.collection('admin_notifications').add({
                type: 'nacho_prompt_attack', surface: String(ev.surface || ''), account: ev.uid ? maskId(ev.uid) : '',
                action, logId, rules: (ev.rules || []).slice(0, 8), read: false, createdAt: stamp(),
            });
        } catch (e) { /* ignore */ }
    }

    /**
     * ev: { uid, verified, direct, level, rules, surface, messageId, source, ageGroup, ipKey, guard, now }
     * direct=false means the text came from a thread, quote, history of others, bio, title or saved answer.
     */
    async function onAttack(ev0) {
        const ev = Object.assign({ now: nowFn() }, ev0 || {});
        const guard = normalizeGuard(ev.guard);
        const direct = ev.direct === true && ev.level === 'block';
        let logId = '';
        try { logId = await logEvent(Object.assign({}, ev, { direct, action: 'pending' })); } catch (e) { /* ignore */ }
        let result = { action: 'none', frozen: false };
        if (!direct) {
            try { await quarantine(ev); } catch (e) { /* ignore */ }
            result = { action: 'quarantined', frozen: false };
        } else {
            try { result = await applyFreeze(Object.assign({}, ev, { logId }), guard); } catch (e) { result = { action: 'freeze_error', frozen: false }; }
        }
        if (logId) await db.collection(LOG).doc().set({ kind: 'outcome', logId, action: result.action, atMs: Date.now() }).catch(() => {});
        let plan = { send: 'none' };
        try { plan = await planAlert(ev); } catch (e) { /* ignore */ }
        await sendPlanned(plan, ev, logId, result.action);
        await adminNote(ev, logId, result.action);
        return Object.assign({ logId, alert: plan.send, alertReason: plan.reason || '' }, result);
    }

    // Hourly: send the previous hour's digest if nothing else flushed it.
    async function flushDigest(now) {
        const t = now || nowFn();
        const hour = Math.floor(t / HOUR) - 1;
        const ref = db.collection(ALERT_STATE).doc('hour_' + hour);
        const held = await db.runTransaction(async (tx) => {
            const s = await tx.get(ref);
            const p = s.exists ? s.data() || {} : {};
            if (!(Number(p.held) > 0) || p.digestSent === true) return 0;
            tx.set(ref, { digestSent: true }, { merge: true });
            return Number(p.held);
        });
        if (held && sendMail) {
            try { await sendMail({ to: MAIL_TO, subject: 'Nacho attack digest: ' + held + ' more', text: held + ' more blocked prompt attacks were held back by the hourly alert cap. See the server-only Nacho attack log.' }); } catch (e) { /* ignore */ }
        }
        return { sent: !!held, count: held };
    }

    // One alert when a global model cap is reached. Once per window.
    async function globalCapAlert(kind, now) {
        const t = now || nowFn();
        const key = kind === 'day' ? 'global_day_' + Math.floor(t / (24 * HOUR)) : 'global_hour_' + Math.floor(t / HOUR);
        const ref = db.collection(ALERT_STATE).doc(key);
        const first = await db.runTransaction(async (tx) => {
            const s = await tx.get(ref);
            if (s.exists && (s.data() || {}).alerted === true) return false;
            tx.set(ref, { alerted: true, atMs: t }, { merge: true });
            return true;
        });
        if (first && sendMail) {
            const text = kind === 'day'
                ? 'Nacho reached the daily model-call cap. Model calls are stopped until the next day; knowledge-base answers continue.'
                : 'Nacho reached the hourly model-call cap. Answers come from the knowledge base only until the next hour.';
            try { await sendMail({ to: MAIL_TO, subject: 'Nacho model cap reached', text }); } catch (e) { /* ignore */ }
        }
        return { alerted: first };
    }

    return { onAttack, flushDigest, globalCapAlert, logEvent, quarantine };
}

module.exports = { createResponder, normalizeGuard, DEFAULT_GUARD, ageGroup, maskId, isNonUser, LOG, QUARANTINE };
