#!/usr/bin/env node
'use strict';
// L2: seed users.credBoundaryMs for existing accounts at deploy, so a password
// reset made before an account's first sync is not absorbed as "first sight".
// Dry run by default. Pass --apply to write. Never moves an existing boundary.
//   node functions/scripts/backfill-cred-boundary.js --project <id> [--apply]
const admin = require('firebase-admin');

function arg(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : '';
}

async function main() {
    const project = arg('--project');
    if (!project) { console.error('--project is required'); process.exit(2); }
    const apply = process.argv.includes('--apply');
    admin.initializeApp({ projectId: project });
    const db = admin.firestore();
    const auth = admin.auth();
    let scanned = 0, missing = 0, written = 0, noAuth = 0;
    let pageToken;
    do {
        const page = await auth.listUsers(1000, pageToken);
        pageToken = page.pageToken;
        for (const u of page.users) {
            scanned++;
            const ref = db.collection('users').doc(u.uid);
            const snap = await ref.get();
            if (!snap.exists) continue;
            const row = snap.data() || {};
            if (typeof row.credBoundaryMs === 'number' && Number.isFinite(row.credBoundaryMs)) continue;
            missing++;
            const tv = u.tokensValidAfterTime ? Date.parse(u.tokensValidAfterTime) : 0;
            const boundary = Number.isFinite(tv) && tv > 0 ? tv : 0;
            if (apply) {
                await db.runTransaction(async (t) => {
                    const s = await t.get(ref);
                    const cur = s.exists ? (s.data() || {}) : {};
                    if (typeof cur.credBoundaryMs === 'number') return;
                    t.set(ref, { credBoundaryMs: boundary }, { merge: true });
                });
                written++;
            }
        }
    } while (pageToken);
    console.log(JSON.stringify({ apply, scanned, missing, written, noAuth }));
}

main().catch((e) => { console.error(e && e.message); process.exit(1); });
