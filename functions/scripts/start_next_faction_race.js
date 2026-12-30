#!/usr/bin/env node
'use strict';

// Start the next faction race (race2: race to 10,000) on
// satoshiFavor/factionTotals. Sets raceId to the next race, raceTarget 10,000,
// and both faction scores to 0. Leaves unaffiliated, headStart and member
// counts alone. Also copies finished races into faction_race_public/history.
//
// The Honey Badgers' 1.1x head start (first 1,000 base points) is dormant
// while headStart.afterRaceId equals the current raceId. Changing raceId is
// what turns it on.
//
// Dry run by default. --apply is refused on the live project
// (bitcoin-education-archive). Starting the live race needs Phil's OK and is
// done as a reviewed, approved step, not by this script.
//
//   node functions/scripts/start_next_faction_race.js

const LIVE_PROJECT = 'bitcoin-education-archive';
const S = require('../src/factionSeason');

async function buildPlan(db) {
    const totalsRef = db.collection('satoshiFavor').doc('factionTotals');
    const snap = await totalsRef.get();
    const totals = snap.exists ? (snap.data() || {}) : {};
    const current = S.seasonFor(totals, false).currentRaceId;
    const res = await db.collection('faction_race_results').doc(current).get();
    const plan = S.planRaceStart(totals, res.exists, { target: 10000 });
    const finished = [];
    const all = await db.collection('faction_race_results').get();
    all.forEach(function (d) { const e = S.historyEntry(d.id, d.data() || {}); if (e) finished.push(e); });
    const hist = await db.collection(S.HISTORY_DOC[0]).doc(S.HISTORY_DOC[1]).get();
    plan.history = S.mergeHistory(hist.exists ? hist.data() : null, finished);
    plan.carriedOver = plan.previousTotals;
    return plan;
}

// Every project id the SDK or environment could point this process at.
// firebase-admin resolves the project from the app options, then the
// service-account credential's project_id, then GOOGLE_CLOUD_PROJECT, then
// GCLOUD_PROJECT; FIREBASE_CONFIG and the credentials file can also name it.
// Collect all of them so no single env var can hide the live project
// (Red Team race2 review B4).
function candidateProjectIds(admin, env) {
    env = env || process.env;
    const ids = [];
    const add = function (v) { if (typeof v === 'string' && v.trim()) ids.push(v.trim()); };
    try {
        const app = admin.app();
        const opts = (app && app.options) || {};
        add(opts.projectId);
        if (opts.credential) add(opts.credential.projectId);
    } catch (e) { /* no app */ }
    add(env.GOOGLE_CLOUD_PROJECT);
    add(env.GCLOUD_PROJECT);
    add(env.GCP_PROJECT);
    const readJson = function (text) { try { return JSON.parse(text); } catch (e) { return null; } };
    if (env.FIREBASE_CONFIG) {
        const cfg = readJson(env.FIREBASE_CONFIG) || (function () {
            try { return readJson(require('fs').readFileSync(env.FIREBASE_CONFIG, 'utf8')); } catch (e) { return null; }
        })();
        if (cfg) add(cfg.projectId);
    }
    if (env.GOOGLE_APPLICATION_CREDENTIALS) {
        try {
            const sa = readJson(require('fs').readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
            if (sa) add(sa.project_id);
        } catch (e) { /* unreadable: treated as unknown below */ }
    }
    return ids;
}

// --apply is allowed only when at least one project id is known and none of
// the known ids is the live project.
function applyRefusal(admin, env) {
    const ids = candidateProjectIds(admin, env);
    if (!ids.length) return 'Refusing --apply: the target project is unknown.';
    if (ids.indexOf(LIVE_PROJECT) !== -1) return 'Refusing --apply on the live project.';
    return '';
}

async function main() {
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp();
    if (process.argv.includes('--apply')) {
        const refusal = applyRefusal(admin, process.env);
        if (refusal) {
            console.error(refusal);
            process.exit(1);
        }
    }
    const db = admin.firestore();
    const plan = await buildPlan(db);
    console.log(JSON.stringify({ mode: 'dry run', ok: plan.ok, reason: plan.reason, currentRaceId: plan.currentRaceId, nextRaceId: plan.nextRaceId, previousTotals: plan.previousTotals, headStartFaction: plan.headStartFaction, write: plan.write, history: plan.history }, null, 2));
    if (process.argv.includes('--apply') && plan.ok) {
        await db.collection('satoshiFavor').doc('factionTotals').set(plan.write, { merge: true });
        await db.collection(S.HISTORY_DOC[0]).doc(S.HISTORY_DOC[1]).set(plan.history);
        console.log('written ' + plan.nextRaceId);
    }
}

if (require.main === module) main().catch(function (e) { console.error(e && e.message); process.exit(1); });

module.exports = { buildPlan, LIVE_PROJECT, candidateProjectIds, applyRefusal };
