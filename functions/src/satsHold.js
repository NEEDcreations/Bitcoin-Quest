'use strict';

// Withdrawal hold (stopgap 1 restart), Dec 31 2026.
//
// Any security-relevant account change restarts a FULL 7-day hold on sats
// withdrawals: email change, sign-in method (provider) change, Lightning
// address set/reset, 2FA added or removed, recovery-code use, admin 2FA
// reset, password change/reset (seen as tokensValidAfterTime advancing) and
// account recovery.
//
// Rules:
//   - hold end times use server time only (Date.now() in the function);
//   - a hold never moves earlier: the stored value is max(existing, now + 7d);
//   - a restore can therefore only keep or extend a hold, never shorten it;
//   - a present but malformed satsHold fails CLOSED (treated as held);
//   - the write happens in a transaction with the read, so two changes at
//     once cannot drop the later hold.
//
// users.satsHold stays server-only (firestore.rules userProfileServerOnlyKeys).

const HOLD_MS = 7 * 24 * 60 * 60 * 1000;
const HOLD_ERROR = 'Sats withdrawals are paused on this account. Try again later.';

function toMs(value) {
    if (value == null || value === '') return NaN;
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (typeof value.toMillis === 'function') {
        try { return Number(value.toMillis()); } catch (e) { return NaN; }
    }
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'string') {
        const n = Number(value);
        if (Number.isFinite(n) && value.trim() !== '') return n;
        const p = Date.parse(value);
        return Number.isFinite(p) ? p : NaN;
    }
    return NaN;
}

// Reads users.satsHold.
//   absent (undefined/null)  -> { held: false }   (no hold was ever set)
//   valid number/Timestamp   -> held when it is in the future
//   anything else            -> malformed -> held (fail closed)
function readHold(user, nowMs) {
    const now = Number(nowMs) || Date.now();
    if (!user || typeof user !== 'object' || !Object.prototype.hasOwnProperty.call(user, 'satsHold')) {
        return { held: false, until: 0, malformed: false };
    }
    const raw = user.satsHold;
    if (raw === undefined || raw === null) return { held: false, until: 0, malformed: false };
    // L3: false / 0 / '0' are not valid "no hold" markers; treat as malformed (held).
    const ms = toMs(raw);
    if (!Number.isFinite(ms) || ms <= 0) return { held: true, until: Infinity, malformed: true };
    return { held: ms > now, until: ms, malformed: false };
}

function isHeld(user, nowMs) {
    return readHold(user, nowMs).held;
}

// Next hold value: never earlier than what is stored. A malformed stored
// value is replaced by the new (later) hold, which is still fail closed.
function nextHoldUntil(existingUser, nowMs) {
    const now = Number(nowMs) || Date.now();
    const proposed = now + HOLD_MS;
    const cur = readHold(existingUser, now);
    if (cur.malformed) return proposed;
    return Math.max(Number(cur.until) || 0, proposed);
}

// Password change / reset / token revocation detection.
// Firebase sets tokensValidAfterTime forward on password change, password
// reset and revokeRefreshTokens. Returns the current boundary in ms, or 0.
function tokensValidAfterMs(authUser) {
    const raw = authUser && authUser.tokensValidAfterTime;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

function passwordUpdatedMs(authUser) {
    const raw = (authUser && (authUser.passwordUpdatedAt
        || (authUser.metadata && authUser.metadata.passwordUpdatedAt))) || null;
    if (!raw) return 0;
    const ms = typeof raw === 'number' ? raw : Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

// Decide whether the credential boundary moved since we last saw it.
//   stored missing  -> first sight (NEW-4): if the credential time is more
//                      than 5 minutes after account creation and less than
//                      7 days old, that is a recent password reset -> hold.
//                      Otherwise seed only.
//   stored malformed -> hold (fail closed) and reseed
//   current > stored + 2s -> password/credential change -> hold
const FIRST_SIGHT_GRACE_MS = 5 * 60 * 1000;

function credentialChange(user, authUser, nowMs) {
    const now = Number(nowMs) || Date.now();
    const cur = Math.max(tokensValidAfterMs(authUser), 0);
    const pwd = passwordUpdatedMs(authUser);
    const seen = Math.max(cur, pwd);
    const has = user && Object.prototype.hasOwnProperty.call(user, 'credBoundaryMs')
        && user.credBoundaryMs !== undefined && user.credBoundaryMs !== null;
    if (!has) {
        const created = require('./realAccountAge').createdMsOf(authUser);
        const afterCreation = Number.isFinite(created) ? seen > created + FIRST_SIGHT_GRACE_MS : seen > 0;
        if (seen > 0 && afterCreation && now - seen < HOLD_MS) {
            return { seed: seen, hold: true, changed: true, firstSight: true };
        }
        return { seed: seen, hold: false, changed: false };
    }
    const stored = user.credBoundaryMs;
    if (typeof stored !== 'number' || !Number.isFinite(stored) || stored < 0) {
        return { seed: seen, hold: true, changed: false, malformed: true };
    }
    if (seen > stored + 2000) return { seed: seen, hold: true, changed: true };
    // Never move the stored boundary earlier (restore safety).
    return { seed: Math.max(stored, seen), hold: false, changed: false };
}

// Apply a 7-day hold to users/{uid}. reason is a short code, never an address.
// Returns the hold end in ms. Throws on write failure so callers can decide;
// security-change callers let it throw (fail closed).
async function applyHold(db, uid, reason, nowMs) {
    const now = Number(nowMs) || Date.now();
    const ref = db.collection('users').doc(uid);
    let until = 0;
    await db.runTransaction(async function (tx) {
        const snap = await tx.get(ref);
        const user = snap && snap.exists ? (snap.data() || {}) : {};
        until = nextHoldUntil(user, now);
        tx.set(ref, {
            satsHold: until,
            satsHoldReason: String(reason || 'security_change').slice(0, 60),
            satsHoldSetAt: now,
        }, { merge: true });
    });
    try {
        await db.collection('payout_hold_audit').add({
            uid: uid,
            reason: String(reason || 'security_change').slice(0, 60),
            holdUntil: until,
            atMs: now,
        });
    } catch (e) { /* audit is best-effort */ }
    return until;
}

module.exports = {
    HOLD_MS: HOLD_MS,
    HOLD_ERROR: HOLD_ERROR,
    toMs: toMs,
    readHold: readHold,
    isHeld: isHeld,
    nextHoldUntil: nextHoldUntil,
    tokensValidAfterMs: tokensValidAfterMs,
    credentialChange: credentialChange,
    applyHold: applyHold,
};
