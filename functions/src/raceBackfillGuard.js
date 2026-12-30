'use strict';

// Badge backfill scripts write contributor rows with no raceId (they count as
// race1) and add to the current race totals. From race2 on, old badges must
// not score in the new race, so these scripts only add race points while the
// current race is race1. Their other work (XP, badge counters, the player's
// own Favor counter) still runs. A missing raceId on the totals doc is race1.
const { raceIdOf } = require('./factionRacePrizes');

function totalsRefOf(db) { return db.collection('satoshiFavor').doc('factionTotals'); }

async function currentRaceId(db) {
    const snap = await totalsRefOf(db).get();
    return raceIdOf(snap.exists ? snap.data() : {});
}

// Apply one user's race writes (contributor rows and/or the factionTotals
// increment) in ONE transaction that reads factionTotals first. If the
// current race is not race1, those writes are dropped and result.skipped is
// true. otherWrites always run, in the same transaction.
// writes: [{ ref, data, merge, op: 'set'|'update' }]
async function commitRaceWrites(db, raceWrites, otherWrites) {
    const race = raceWrites || [];
    const other = otherWrites || [];
    if (!race.length && !other.length) return { skipped: false, raceId: null, wroteRace: false };
    return db.runTransaction(async function (t) {
        let raceId = 'race1';
        if (race.length) {
            const snap = await t.get(totalsRefOf(db));
            raceId = raceIdOf(snap.exists ? snap.data() : {});
        }
        const allowRace = !race.length || raceId === 'race1';
        const writes = (allowRace ? race : []).concat(other);
        writes.forEach(function (w) {
            if (w.op === 'update') t.update(w.ref, w.data);
            else if (w.merge) t.set(w.ref, w.data, { merge: true });
            else t.set(w.ref, w.data);
        });
        return { skipped: race.length > 0 && !allowRace, raceId: raceId, wroteRace: race.length > 0 && allowRace };
    });
}

function skipLine(points, raceId, dryRun) {
    return 'race points ' + (dryRun ? 'that would be skipped' : 'skipped') + ': ' + points
        + ' (current race is ' + raceId + '; badge backfills add race points only during race1, so no contributor rows or race totals were '
        + (dryRun ? 'to be ' : '') + 'changed for the new race)';
}

module.exports = { currentRaceId, commitRaceWrites, skipLine, totalsRefOf };
