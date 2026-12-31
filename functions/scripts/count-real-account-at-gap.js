#!/usr/bin/env node
'use strict';

/**
 * READ-ONLY count for Spam/Abuse A1/A5 (Dec 31 2026).
 *
 * Counts profiles whose 7-day clock used to fall back to Auth creationTime
 * because users.realAccountAt is missing:
 *   - post-cutoff accounts with emailHash or providersHash but no realAccountAt (A1)
 *   - pre-cutoff accounts with no realAccountAt (A5)
 *   - of those, how many have withdrawn sats (users.satsWithdrawn > 0)
 *
 * This script NEVER writes. It has no --apply flag.
 * --project=<id> is required. Do NOT run it against production without Phil's OK.
 *
 *   node functions/scripts/count-real-account-at-gap.js --project=bitcoin-quest-staging
 *
 * Output is counts only: no uids, no emails.
 */

const realAccountAge = require('../src/realAccountAge');

function parseProject(argv) {
    let project = '';
    argv.forEach(function (a) {
        const m = /^--project=([a-z0-9-]{4,40})$/.exec(String(a));
        if (m) project = m[1];
    });
    return project;
}

async function main() {
    const argv = process.argv.slice(2);
    if (argv.indexOf('--apply') !== -1) {
        console.error('This script is read-only.');
        process.exit(2);
    }
    const project = parseProject(argv);
    if (!project) {
        console.error('Pass --project=<id>.');
        process.exit(2);
    }
    const admin = require('firebase-admin');
    admin.initializeApp({ projectId: project });
    const db = admin.firestore();
    const auth = admin.auth();
    const cutoff = realAccountAge.cutoffMs();
    const counts = {
        authUsers: 0,
        noProfile: 0,
        stamped: 0,
        postCutoffLegacyNoStamp: 0,
        postCutoffLegacyNoStampWithdrawn: 0,
        preCutoffNoStamp: 0,
        preCutoffNoStampWithdrawn: 0,
        unstampedNoIdentity: 0,
        unknownCreation: 0,
    };
    let pageToken;
    do {
        const page = await auth.listUsers(1000, pageToken);
        const users = page.users || [];
        for (let i = 0; i < users.length; i += 200) {
            const slice = users.slice(i, i + 200);
            const snaps = await db.getAll.apply(db, slice.map(function (u) { return db.collection('users').doc(u.uid); }));
            slice.forEach(function (u, j) {
                counts.authUsers++;
                const created = realAccountAge.createdMsOf(u);
                if (!Number.isFinite(created)) { counts.unknownCreation++; return; }
                const snap = snaps[j];
                if (!snap || !snap.exists) { counts.noProfile++; return; }
                const d = snap.data() || {};
                if (realAccountAge.millisOf(d.realAccountAt) > 0) { counts.stamped++; return; }
                const withdrawn = Number(d.satsWithdrawn) > 0;
                if (created < cutoff) {
                    counts.preCutoffNoStamp++;
                    if (withdrawn) counts.preCutoffNoStampWithdrawn++;
                } else if (d.emailHash || d.providersHash) {
                    counts.postCutoffLegacyNoStamp++;
                    if (withdrawn) counts.postCutoffLegacyNoStampWithdrawn++;
                } else {
                    counts.unstampedNoIdentity++;
                }
            });
        }
        pageToken = page.pageToken;
    } while (pageToken);
    console.log(JSON.stringify({ project: project, readOnly: true, counts: counts }, null, 2));
}

main().catch(function (e) {
    console.error('count failed:', e && e.message);
    process.exit(1);
});
