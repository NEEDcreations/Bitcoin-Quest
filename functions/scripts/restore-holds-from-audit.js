#!/usr/bin/env node
'use strict';
// L5: after a restore, re-apply the latest hold per uid from payout_hold_audit
// before payouts resume. A hold is only ever raised, never lowered or removed.
// Dry run by default. Pass --apply to write.
//   node functions/scripts/restore-holds-from-audit.js --project <id> [--apply]
const admin = require('firebase-admin');
const satsHold = require('../src/satsHold');

function arg(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : '';
}

// Pure planner, exported for tests.
function planHoldRestore(auditRows, usersByUid, nowMs) {
    const latest = new Map();
    (auditRows || []).forEach((r) => {
        const uid = String((r && r.uid) || '');
        const until = Number(r && r.holdUntil);
        if (!uid || !Number.isFinite(until)) return;
        latest.set(uid, Math.max(latest.get(uid) || 0, until));
    });
    const plan = [];
    latest.forEach((until, uid) => {
        if (until <= nowMs) return; // already expired
        const user = usersByUid[uid] || {};
        const cur = satsHold.readHold(user, nowMs);
        const curUntil = cur.malformed ? Infinity : (Number(cur.until) || 0);
        if (curUntil >= until) return;
        plan.push({ uid, satsHold: until });
    });
    return plan;
}

async function main() {
    const project = arg('--project');
    if (!project) { console.error('--project is required'); process.exit(2); }
    const apply = process.argv.includes('--apply');
    admin.initializeApp({ projectId: project });
    const db = admin.firestore();
    const rows = [];
    const snap = await db.collection('payout_hold_audit').get();
    snap.forEach((d) => rows.push(d.data() || {}));
    const uids = Array.from(new Set(rows.map((r) => String(r.uid || '')).filter(Boolean)));
    const users = {};
    for (const uid of uids) {
        const s = await db.collection('users').doc(uid).get();
        if (s.exists) users[uid] = s.data() || {};
    }
    const plan = planHoldRestore(rows, users, Date.now());
    let written = 0;
    if (apply) {
        for (const p of plan) {
            const ref = db.collection('users').doc(p.uid);
            await db.runTransaction(async (t) => {
                const s = await t.get(ref);
                const cur = satsHold.readHold(s.exists ? (s.data() || {}) : {}, Date.now());
                const curUntil = cur.malformed ? Infinity : (Number(cur.until) || 0);
                if (curUntil >= p.satsHold) return;
                t.set(ref, { satsHold: p.satsHold, satsHoldReason: 'restore_reapply', satsHoldSetAt: Date.now() }, { merge: true });
            });
            written++;
        }
    }
    console.log(JSON.stringify({ apply, auditRows: rows.length, toRaise: plan.length, written }));
}

module.exports = { planHoldRestore };
if (require.main === module) main().catch((e) => { console.error(e && e.message); process.exit(1); });
