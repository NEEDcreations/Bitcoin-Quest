'use strict';

// Re-check of the 7-day account age and withdrawal holds INSIDE the payout
// transaction (Red Team #6, TOCTOU). Every payout path calls this after its
// transaction reads and before any reservation write.
//
// Reads (transactional): users/{uid} and config/ageGateHeld.
// Refuses (fail closed) when:
//   - the held list is missing or unreadable,
//   - the age is unknown or under 7 days on the transactional user snapshot,
//   - satsHold is in the future or malformed,
//   - the Auth credential boundary (tokensValidAfterTime / passwordUpdatedAt)
//     moved past the stored credBoundaryMs (password change/reset),
//   - the user profile is missing.
// Server time only.

const realAccountAge = require('./realAccountAge');
const ageGateHeld = require('./ageGateHeld');
const satsHold = require('./satsHold');

const MIN_AGE_DAYS = 7;
const HOLD_MSG = satsHold.HOLD_ERROR;

async function recheckInTx(t, db, opts) {
    const o = opts || {};
    const uid = String(o.uid || '');
    const now = Number(o.nowMs) || Date.now();
    const minDays = Number(o.minDays) || MIN_AGE_DAYS;
    if (!uid) return { ok: false, code: 'no_uid', error: 'Could not verify account age. Try again later.' };
    const userSnap = o.userSnap || await t.get(db.collection('users').doc(uid));
    if (!userSnap || userSnap.exists !== true) {
        return { ok: false, code: 'no_user', error: 'Could not verify account age. Try again later.' };
    }
    const user = userSnap.data() || {};
    const heldSnap = await t.get(db.collection(ageGateHeld.DOC_COLLECTION || 'config').doc(ageGateHeld.DOC_ID || 'ageGateHeld'));
    if (!heldSnap || heldSnap.exists !== true) {
        return { ok: false, code: 'held_unreadable', error: 'Try again later.' };
    }
    const parsed = ageGateHeld.parseHeldDoc(heldSnap.data() || {});
    if (!parsed || parsed.ok !== true) {
        return { ok: false, code: 'held_unreadable', error: 'Try again later.' };
    }
    const held = { ok: true, uids: parsed.uids, groups: parsed.groups };
    const h = satsHold.readHold(user, now);
    if (h.held) return { ok: false, code: h.malformed ? 'hold_malformed' : 'hold', error: HOLD_MSG };
    if (o.authUser) {
        const cred = satsHold.credentialChange(user, o.authUser);
        if (cred.hold) return { ok: false, code: 'credential_changed', error: HOLD_MSG, cred: cred };
    }
    const age = realAccountAge.ageFrom(o.authUser || null, user, now, held);
    if (!age.ageKnown) return { ok: false, code: 'age_unknown', error: 'Could not verify account age. Try again later.' };
    if (!(age.ageDays >= minDays)) {
        return { ok: false, code: 'too_young', error: realAccountAge.tooYoungMessage(minDays, age.ageDays, age.ageSource), age: age };
    }
    const createdMs = realAccountAge.createdMsOf(o.authUser || null);
    return { ok: true, user: user, age: age, createdMs: Number.isFinite(createdMs) ? createdMs : 0 };
}

module.exports = { MIN_AGE_DAYS, recheckInTx };
