'use strict';

// Faction race seasons (race2 onward). Server only.
//
// - seasonFor(): which season a declaration belongs to. While the current race
//   is decided and the next one has not started, declarations are for the NEXT
//   race. While a race is running, they are for that race.
// - declareSeasonFaction: one declaration per player per season. The player
//   picks Cyber Hornets or Honey Badgers (switch or stay). Points already
//   earned stay with the faction stamped on their contributor rows; only new
//   points go to the declared faction. No join bonus is granted by a
//   declaration, so switching cannot farm the +25% underdog join bonus.
// - planRaceStart(): pure plan that moves factionTotals to the next race
//   (raceId, scores to 0). Refuses unless the current race is decided.
// - History: faction_race_public/history (public read, server write) lists
//   finished races. Only race ids, factions, scores, target and end time.

const balance = require('./factionBalance');
const P = require('./factionRacePrizes');
const { rewardsBlocked } = require('./chooseFaction');

const FACTIONS = ['cyber_hornets', 'honey_badgers'];
const HISTORY_DOC = ['faction_race_public', 'history'];
const RACE_TARGET = balance.RACE_TARGET;

function isFaction(f) { return FACTIONS.indexOf(f) !== -1; }
function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; }

function nextRaceId(raceId) {
    const m = /^race(\d{1,6})$/.exec(String(raceId || 'race1'));
    return m ? 'race' + (Number(m[1]) + 1) : 'race2';
}

function raceNumber(raceId) {
    const m = /^race(\d{1,6})$/.exec(String(raceId || ''));
    return m ? Number(m[1]) : 0;
}

// Decided = a result doc exists for the current race, or the head start stored
// at race end names the current race as the one that just finished.
function raceDecided(totals, resultExists) {
    if (resultExists) return true;
    const t = totals || {};
    const hs = t.headStart;
    return !!(hs && isFaction(hs.faction) && String(hs.afterRaceId || '') === P.raceIdOf(t));
}

function seasonFor(totals, resultExists) {
    const current = P.raceIdOf(totals || {});
    const decided = raceDecided(totals, resultExists);
    return { seasonId: decided ? nextRaceId(current) : current, currentRaceId: current, betweenRaces: decided };
}

function targetOf(totals) {
    const n = Math.floor(Number(totals && totals.raceTarget));
    return Number.isFinite(n) && n >= 100 && n <= 1000000 ? n : RACE_TARGET;
}

// Pure check of a declaration against server data read in the transaction.
function checkDeclaration(user, faction, seasonId) {
    if (!isFaction(faction)) return { ok: false, code: 'invalid-argument', reason: 'Invalid faction.' };
    const u = user || {};
    const prev = u.factionSeason;
    if (prev && typeof prev === 'object' && String(prev.raceId || '') === String(seasonId)) {
        return { ok: false, code: 'failed-precondition', reason: 'You already declared your faction for this season.', declared: prev.faction };
    }
    return { ok: true, from: isFaction(u.faction) ? u.faction : null, to: faction, switched: isFaction(u.faction) && u.faction !== faction };
}

function historyEntry(raceId, result) {
    const r = result || {};
    if (!isFaction(r.winner)) return null;
    const ft = r.finalTotals || {};
    return {
        raceId: String(raceId),
        winner: r.winner,
        loser: isFaction(r.loser) ? r.loser : (r.winner === 'cyber_hornets' ? 'honey_badgers' : 'cyber_hornets'),
        finalTotals: { cyber_hornets: Math.round(num(ft.cyber_hornets) * 100) / 100, honey_badgers: Math.round(num(ft.honey_badgers) * 100) / 100 },
        decidedAtMs: Number(r.decidedAtMs) || 0,
        target: targetOf(r),
    };
}

function mergeHistory(historyDoc, entries) {
    const list = [];
    const seen = {};
    const add = function (e) {
        if (!e || !e.raceId || seen[e.raceId]) return;
        seen[e.raceId] = true;
        list.push(e);
    };
    ((historyDoc && historyDoc.races) || []).forEach(add);
    (entries || []).forEach(add);
    list.sort(function (a, b) { return raceNumber(a.raceId) - raceNumber(b.raceId); });
    return { races: list };
}

// Pure plan for starting the next race. Does not write.
function planRaceStart(totals, resultExists, opts) {
    const t = totals || {};
    const currentRaceId = P.raceIdOf(t);
    const next = nextRaceId(currentRaceId);
    const target = Math.floor(Number(opts && opts.target)) || RACE_TARGET;
    const previousTotals = { cyber_hornets: num(t.cyber_hornets), honey_badgers: num(t.honey_badgers), unaffiliated: num(t.unaffiliated) };
    const base = { currentRaceId: currentRaceId, nextRaceId: next, previousTotals: previousTotals };
    if (!raceDecided(t, resultExists)) {
        return Object.assign({ ok: false, reason: 'The current race is not decided yet.' }, base);
    }
    const usedField = 'headStartUsed_' + next.replace(/[^A-Za-z0-9_-]/g, '_');
    const write = { raceId: next, raceTarget: target, cyber_hornets: 0, honey_badgers: 0 };
    write[usedField] = 0;
    const hs = t.headStart;
    return Object.assign({
        ok: true,
        reason: null,
        write: write,
        headStartFaction: hs && isFaction(hs.faction) && String(hs.afterRaceId || '') === currentRaceId ? hs.faction : null,
    }, base);
}

function createSeasonHandlers(deps) {
    const options = deps || {};
    const db = options.db;
    const admin = options.admin;
    const HttpsError = options.HttpsError || function (code, message) {
        const err = new Error(message);
        err.code = code;
        return err;
    };

    async function declareSeasonFaction(data, context) {
        if (!context || !context.auth || !context.auth.uid) throw new HttpsError('unauthenticated', 'Must be signed in.');
        const token = context.auth.token || {};
        if ((token.firebase || {}).sign_in_provider === 'anonymous') throw new HttpsError('permission-denied', 'Account required.');
        const body = data || {};
        const faction = typeof body.faction === 'string' ? body.faction.trim() : '';
        if (!isFaction(faction)) throw new HttpsError('invalid-argument', 'Invalid faction.');
        // The client may say which season it saw. It never decides the season.
        const claimedSeason = typeof body.seasonId === 'string' ? body.seasonId : '';

        const uid = context.auth.uid;
        const userRef = db.collection('users').doc(uid);
        const ledgerRef = db.collection('faucet_ledger').doc(uid);
        const totalsRef = db.collection('satoshiFavor').doc('factionTotals');
        const membersRef = db.collection('satoshiFavor').doc('factionMembers');
        const syncRef = db.collection('satoshiFavor').doc('factionSyncs').collection('users').doc(uid);
        const contributorsQuery = db.collection('satoshiFavor').doc('current').collection('contributors').where('uid', '==', uid);

        const out = {};
        await db.runTransaction(async function (t) {
            const totalsSnap = await t.get(totalsRef);
            const totals = totalsSnap.exists ? (totalsSnap.data() || {}) : {};
            const currentRaceId = P.raceIdOf(totals);
            const resSnap = await t.get(db.collection('faction_race_results').doc(currentRaceId));
            const season = seasonFor(totals, resSnap.exists);
            if (claimedSeason && claimedSeason !== season.seasonId) {
                throw new HttpsError('failed-precondition', 'The season changed. Refresh and try again.');
            }
            const userSnap = await t.get(userRef);
            if (!userSnap.exists) throw new HttpsError('not-found', 'Account not found.');
            const user = userSnap.data() || {};
            const ledgerSnap = await t.get(ledgerRef);
            if (rewardsBlocked(user, ledgerSnap && ledgerSnap.exists ? ledgerSnap.data() : {})) {
                throw new HttpsError('permission-denied', 'This account cannot change factions.');
            }
            const check = checkDeclaration(user, faction, season.seasonId);
            if (!check.ok) throw new HttpsError(check.code, check.reason);

            const membersSnap = await t.get(membersRef);
            const firstChoice = !isFaction(user.faction);
            const syncSnap = firstChoice ? await t.get(syncRef) : null;
            const contribSnap = firstChoice ? await t.get(contributorsQuery) : null;

            const nowMs = typeof options.nowMs === 'function' ? options.nowMs() : Date.now();
            const stamp = admin.firestore.FieldValue.serverTimestamp();
            const counts = balance.memberCounts(membersSnap.exists ? membersSnap.data() : null, membersSnap.exists, totals);
            const nextMembers = {
                members_cyber_hornets: counts.members_cyber_hornets,
                members_honey_badgers: counts.members_honey_badgers,
                updatedAt: stamp,
            };
            const userWrite = {
                faction: faction,
                factionSeason: { raceId: season.seasonId, faction: faction, from: check.from, declaredAtMs: nowMs },
            };

            let moved = 0;
            // Between races the current race is finished: its untagged points
            // belong to that finished race and must not be moved or stamped
            // (Red Team race2 review B3). Points earned between races are not
            // moved either; they never count for the next race.
            const movePoints = !season.betweenRaces && season.seasonId === currentRaceId;
            if (firstChoice) {
                // Same as chooseFaction for a player who never picked: move this
                // season's untagged points and grant the join bonus once.
                const untagged = [];
                let sum = 0;
                if (movePoints && !(syncSnap && syncSnap.exists)) {
                    contribSnap.forEach(function (doc) {
                        const row = doc.data() || {};
                        if (row.uid && row.uid !== uid) return;
                        if (row.faction) return;
                        if (!P.rowInRace(row, currentRaceId)) return;
                        sum += require('./chooseFaction').docPoints(row);
                        untagged.push(doc.ref);
                    });
                }
                const pool = num(totals.unaffiliated);
                moved = Math.min(sum, pool);
                if (moved > 0) {
                    t.set(totalsRef, { unaffiliated: pool - moved, [faction]: num(totals[faction]) + moved, lastUpdated: stamp }, { merge: true });
                }
                untagged.forEach(function (ref) { t.update(ref, { faction: faction }); });
                if (!(syncSnap && syncSnap.exists)) {
                    t.create(syncRef, { uid: uid, faction: faction, pointsSynced: moved, syncedAt: stamp });
                }
                const smaller = balance.smallerFrom(membersSnap.exists ? membersSnap.data() : null, membersSnap.exists, totals) === faction;
                userWrite.factionJoinedAt = admin.firestore.Timestamp.fromMillis(nowMs);
                if (smaller) userWrite.factionBonusUntil = admin.firestore.Timestamp.fromMillis(nowMs + balance.JOIN_BONUS_MS);
                nextMembers[balance.memberField(faction)] += 1;
                out.underdogJoin = smaller;
            } else if (check.switched) {
                const fromField = balance.memberField(check.from);
                nextMembers[fromField] = Math.max(0, nextMembers[fromField] - 1);
                nextMembers[balance.memberField(faction)] += 1;
                userWrite.factionJoinedAt = admin.firestore.Timestamp.fromMillis(nowMs);
                // N1: a switch drops any open join bonus from the old faction,
                // so it cannot be carried to the new faction.
                userWrite.factionBonusUntil = admin.firestore.FieldValue.delete();
            }
            t.set(userRef, userWrite, { merge: true });
            if (firstChoice || check.switched) t.set(membersRef, nextMembers, { merge: true });
            t.set(db.collection('faction_season_declarations').doc(season.seasonId + '_' + uid), {
                uid: uid, seasonId: season.seasonId, faction: faction, from: check.from, switched: !!check.switched, declaredAtMs: nowMs, at: stamp,
            });
            out.seasonId = season.seasonId;
            out.faction = faction;
            out.switched = !!check.switched;
            out.moved = moved;
        });
        return Object.assign({ success: true }, out);
    }

    return { declareSeasonFaction: declareSeasonFaction };
}

function bindFactionSeason(functionsV1, deps) {
    const handlers = createSeasonHandlers(Object.assign({ HttpsError: functionsV1.https.HttpsError }, deps || {}));
    return {
        declareSeasonFaction: functionsV1.runWith({ enforceAppCheck: true, timeoutSeconds: 60 }).https.onCall(handlers.declareSeasonFaction),
    };
}

module.exports = {
    FACTIONS, HISTORY_DOC, RACE_TARGET, nextRaceId, raceNumber, raceDecided, seasonFor, targetOf,
    checkDeclaration, historyEntry, mergeHistory, planRaceStart, createSeasonHandlers, bindFactionSeason,
};
