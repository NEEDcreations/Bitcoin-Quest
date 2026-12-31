'use strict';

// Activity proofs (claimReqs) for every payout path, not just the faucet
// (Red Team #8). Same rules as claimSats: chat message still live, plus TCTV
// or a lesson/quiz, unless the account predates CLAIM_REQS_START.

const claimReqs = require('./claimReqs');

async function chatStillLive(db, user, uid, reader) {
    const ids = claimReqs.chatMsgIdsOf(user && user.claimReq);
    if (!ids.length) return false;
    const rows = [];
    for (let i = 0; i < ids.length; i++) {
        const snap = await reader(db.collection('global_chat').doc(ids[i]));
        rows.push({ id: ids[i], exists: !!(snap && snap.exists), data: snap && snap.exists ? snap.data() : null });
    }
    return claimReqs.chatRequirementMet(Object.assign({}, user || {}, { uid: String(uid || '') }), rows);
}

// reader(ref) -> snapshot. Returns { ok, error }.
async function check(db, user, uid, createdMs, reader) {
    const missing = claimReqs.missingItems(user || {}, createdMs);
    if (!claimReqs.isExempt(createdMs) && missing.indexOf('chat') === -1) {
        let live = false;
        try { live = await chatStillLive(db, user || {}, uid, reader); } catch (e) { live = false; }
        if (!live) missing.push('chat');
    }
    if (missing.length) return { ok: false, error: claimReqs.missingError(missing), missing: missing };
    return { ok: true };
}

module.exports = { check: check };
