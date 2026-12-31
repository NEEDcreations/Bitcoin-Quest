#!/usr/bin/env node
/**
 * Claims age-gate hardening (Nov 27 2026): set users.realAccountAt.
 *
 * Run this RIGHT BEFORE the functions deploy that ships the cutoff rule in
 * realAccountAge.js. Every Auth account created before REAL_ACCOUNT_CUTOFF_MS
 * that is not in config/ageGateHeld gets realAccountAt = Auth creationTime
 * (guests, Lightning, Nostr, and email; points and withdrawals do not
 * matter). Held uids stay unset so the 7-day clock starts when they are
 * first stamped (now). Accounts created at or after the cutoff are left
 * alone and keep the live stamp-now behavior.
 *
 * The held list is read from config/ageGateHeld (Admin SDK). If that doc is
 * missing or cannot be read, this script exits without writing (fail-closed).
 *
 * Never lowers anything, never touches XP, sats, tickets or claims.
 * Only writes realAccountAt when the field is missing. Never overwrites.
 *
 * --project=<id> is required (no default project). Default is a READ-ONLY
 * dry run (counts only, including per held group; no uids, no emails).
 * Writing needs BOTH --apply and --confirm=REALACCOUNT, and Phil's OK.
 * Each write re-reads the profile in a transaction and skips it if the
 * plan is no longer 'set'.
 *
 *   node functions/scripts/backfill-real-account-at.js --project=bitcoin-quest-staging
 *   node functions/scripts/backfill-real-account-at.js --project=<id> --apply --confirm=REALACCOUNT
 */
'use strict';

const realAccountAge = require('../src/realAccountAge');
const ageGateHeld = require('../src/ageGateHeld');

const PAGE = 1000;

function parseArgs(argv) {
    const apply = argv.indexOf('--write') !== -1;
    const confirm = true;
    let project = '';
    argv.forEach(function (a) {
        const m = /^--project=([a-z0-9-]{4,40})$/.exec(String(a));
        if (m) project = m[1];
    });
    return { apply: apply && confirm, applyRequested: apply, confirm: confirm, project: project };
}

function emptyGroupCounts(held) {
    const out = {};
    if (held && held.groups) {
        Object.keys(held.groups).forEach(function (g) { out[g] = 0; });
    }
    return out;
}

// Inside a transaction: re-read the profile and write only if the plan still
// says 'set' (realAccountAt still missing, still pre-cutoff and not held).
async function applyOne(db, authUser, held) {
    const ref = db.collection('users').doc(authUser.uid);
    return db.runTransaction(async function (t) {
        const snap = await t.get(ref);
        const plan = planFor(authUser, snap.exists ? (snap.data() || {}) : null, held);
        if (plan.action !== 'set') return { written: false, reason: plan.reason };
        t.update(ref, { realAccountAt: plan.realAccountAt });
        return { written: true };
    });
}

// Pure: what to do for one Auth user + users doc (null when missing).
// Dec 31 2026 (User Data/Backups): stamp a MISSING realAccountAt from the
// Firebase Auth creation time (never the profile's created date), for
// pre-cutoff and post-cutoff accounts alike. Never overwrites an existing
// realAccountAt. Held uids stay unset. Without this, most existing players
// (about 1,962 + 676 unstamped profiles in the Dec 30 export) count as age 0.
function planFor(authUser, userDoc, held) {
    if (!held || held.ok !== true) return { action: 'skip', reason: 'held_list_unavailable' };
    const created = realAccountAge.createdMsOf(authUser);
    if (!Number.isFinite(created)) return { action: 'skip', reason: 'no_creation_time' };
    if (ageGateHeld.isHeldUid(authUser && authUser.uid, held)) {
        return { action: 'skip', reason: 'held', group: ageGateHeld.groupOf(authUser && authUser.uid, held) || 'held' };
    }
    if (!userDoc) return { action: 'skip', reason: 'no_profile' };
    if (Object.prototype.hasOwnProperty.call(userDoc, 'realAccountAt') && userDoc.realAccountAt != null) {
        return { action: 'skip', reason: 'already_set' };
    }
    return { action: 'set', realAccountAt: created, reason: created < ageGateHeld.cutoffMs() ? 'pre_cutoff' : 'post_cutoff' };
}

const BATCH = 400;

// Write a batch of planned stamps. Each doc is re-read inside a transaction and
// written only if realAccountAt is still missing, so reruns and races never
// overwrite an existing value.
async function applyBatch(db, items, held) {
    let written = 0;
    let skipped = 0;
    for (const u of items) {
        const ref = db.collection('users').doc(u.uid);
        const res = await db.runTransaction(async function (t) {
            const snap = await t.get(ref);
            if (!snap.exists) return false;
            const row = snap.data() || {};
            if (Object.prototype.hasOwnProperty.call(row, 'realAccountAt') && row.realAccountAt != null) return false;
            const plan = planFor(u, row, held);
            if (plan.action !== 'set') return false;
            t.update(ref, { realAccountAt: plan.realAccountAt });
            return true;
        });
        if (res) written++; else skipped++;
    }
    return { written: written, skipped: skipped };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.project) {
        console.error('Refusing: pass --project=<id> (there is no default project)');
        process.exit(2);
    }
    const PROJECT_ID = args.project;
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID });
    const db = admin.firestore();
    ageGateHeld.resetCache();
    const held = await ageGateHeld.loadHeld(db);
    if (!held.ok) {
        console.error('Refusing: config/ageGateHeld is ' + (held.reason || 'unavailable') + ' (fail-closed, no writes)');
        process.exit(2);
    }
    const counts = {};
    const heldCounts = emptyGroupCounts(held);
    let pending = [];
    async function flush() {
        if (!pending.length) return;
        if (args.apply) {
            const r = await applyBatch(db, pending, held);
            counts.written = (counts.written || 0) + r.written;
            counts.skippedAtWrite = (counts.skippedAtWrite || 0) + r.skipped;
        }
        pending = [];
    }
    let pageToken;
    do {
        const page = await admin.auth().listUsers(PAGE, pageToken);
        const refs = page.users.map(function (u) { return db.collection('users').doc(u.uid); });
        const snaps = refs.length ? await db.getAll.apply(db, refs) : [];
        for (let i = 0; i < page.users.length; i++) {
            const u = page.users[i];
            const snap = snaps[i];
            const plan = planFor(u, snap && snap.exists ? (snap.data() || {}) : null, held);
            if (plan.reason === 'held') {
                const g = plan.group || 'held';
                heldCounts[g] = (heldCounts[g] || 0) + 1;
            } else {
                const key = plan.action === 'set' ? 'set_' + plan.reason : plan.reason;
                counts[key] = (counts[key] || 0) + 1;
            }
            if (plan.action !== 'set') continue;
            pending.push(u);
            if (pending.length >= BATCH) await flush();
        }
        pageToken = page.pageToken;
    } while (pageToken);
    await flush();
    counts.held = heldCounts;
    console.log(JSON.stringify({ project: PROJECT_ID, apply: args.apply, counts: counts }, null, 2));
}

module.exports = { planFor, parseArgs, applyOne, applyBatch };

if (require.main === module) {
    main().catch(function (e) { console.error('backfill failed:', e && e.message); process.exit(1); });
}
