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

async function main() {
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp();
    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
    if (process.argv.includes('--apply') && (projectId === LIVE_PROJECT || !projectId)) {
        console.error('Refusing --apply on the live project.');
        process.exit(1);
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

module.exports = { buildPlan, LIVE_PROJECT };
