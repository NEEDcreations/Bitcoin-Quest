'use strict';

// Firebase side of the faction race end prizes. Pure logic lives in
// factionRacePrizes.js. Every write here is Admin SDK; rules deny clients.

const crypto = require('crypto');
const P = require('./factionRacePrizes');
const monthlyBudget = require('./monthlySatsBudget');

// Max recipients per approval transaction. Each recipient gets up to two
// installment rows (Phil, Dec 23: prize paid over two calendar months), plus
// one audit row per batch: 200 x 2 + 1 = 401 writes, under Firestore's
// 500-write limit (Red Team #486 L1).
const APPROVE_BATCH_SIZE = 200;

const RESULTS = 'faction_race_results';
const PUBLIC_DOC = ['faction_race_public', 'current'];
const CONFIG_DOC = ['config', 'factionRace'];

function httpsError(functionsV1, code, msg) { return new functionsV1.https.HttpsError(code, msg); }

function requireAdmin(functionsV1, context) {
    if (!context || !context.auth) throw httpsError(functionsV1, 'unauthenticated', 'Must be signed in');
    if (!context.auth.token || context.auth.token.admin !== true) throw httpsError(functionsV1, 'permission-denied', 'Admin only');
}

async function readConfig(db) {
    const s = await db.collection(CONFIG_DOC[0]).doc(CONFIG_DOC[1]).get();
    return P.readConfig(s.exists ? s.data() : {});
}

async function getAllInChunks(db, refs) {
    const out = [];
    for (let i = 0; i < refs.length; i += 300) {
        const part = await db.getAll.apply(db, refs.slice(i, i + 300));
        out.push.apply(out, part);
    }
    return out;
}

// Read-only. Contribution = race points stamped with this faction on the
// contributor docs (factionPoints, falling back to pointsAdded).
// Only rows of raceId count (a missing raceId on a row means race1), so
// race2's pot never counts race1 points.
async function loadContributors(db, admin, faction, nowMs, raceId) {
    const snap = await db.collection('satoshiFavor').doc('current').collection('contributors')
        .where('faction', '==', faction).get();
    const rows = [];
    snap.forEach(function (d) { const row = d.data() || {}; if (P.rowInRace(row, raceId)) rows.push(row); });
    const by = P.tallyContributions(rows, faction);
    const uids = Object.keys(by);
    if (!uids.length) return [];
    const users = await getAllInChunks(db, uids.map(function (u) { return db.collection('users').doc(u); }));
    const locks = await getAllInChunks(db, uids.map(function (u) { return db.collection('account_locks').doc(u); }));
    const ledgers = await getAllInChunks(db, uids.map(function (u) { return db.collection('faucet_ledger').doc(u); }));
    const auth = {};
    for (let i = 0; i < uids.length; i += 100) {
        const res = await admin.auth().getUsers(uids.slice(i, i + 100).map(function (uid) { return { uid: uid }; }));
        res.users.forEach(function (r) {
            const created = new Date(r.metadata.creationTime).getTime();
            auth[r.uid] = { created: created, emailVerified: !!(r.email && r.emailVerified) };
        });
    }
    return uids.map(function (uid, i) {
        const user = users[i].exists ? (users[i].data() || {}) : null;
        const a = auth[uid];
        const ok = !!(a && Number.isFinite(a.created));
        return {
            uid: uid,
            contribution: by[uid],
            // The faction on the profile must still match (deleted or moved accounts drop out).
            user: user,
            factionMismatch: !!(user && user.faction !== faction),
            // Seed-guard lock (account_locks/{uid}.locked). Approval skips these.
            seedLocked: !!(locks[i] && locks[i].exists && (locks[i].data() || {}).locked === true),
            ledger: ledgers[i].exists ? (ledgers[i].data() || {}) : {},
            authKnown: ok,
            ageDays: ok ? Math.floor((nowMs - a.created) / 86400000) : 0,
            emailVerified: ok && a.emailVerified,
        };
    });
}

// Approval re-check for FROZEN recipients (Red Team #555 F1, race2 B1/B2).
// Shares are frozen at race end in the stored breakdown. Load the user, lock,
// ledger and auth data by the frozen uids and run every abuse check; only the
// membership checks are skipped (factionMismatch is never set here).
async function loadFrozenRecipients(db, admin, uids, nowMs) {
    const out = {};
    if (!uids.length) return out;
    const users = await getAllInChunks(db, uids.map(function (u) { return db.collection('users').doc(u); }));
    const locks = await getAllInChunks(db, uids.map(function (u) { return db.collection('account_locks').doc(u); }));
    const ledgers = await getAllInChunks(db, uids.map(function (u) { return db.collection('faucet_ledger').doc(u); }));
    const auth = {};
    for (let i = 0; i < uids.length; i += 100) {
        const res = await admin.auth().getUsers(uids.slice(i, i + 100).map(function (uid) { return { uid: uid }; }));
        res.users.forEach(function (r) {
            const created = new Date(r.metadata.creationTime).getTime();
            auth[r.uid] = { created: created, emailVerified: !!(r.email && r.emailVerified) };
        });
    }
    uids.forEach(function (uid, i) {
        const a = auth[uid];
        const ok = !!(a && Number.isFinite(a.created));
        out[uid] = {
            uid: uid,
            user: users[i].exists ? (users[i].data() || {}) : null,
            factionMismatch: false,
            seedLocked: !!(locks[i] && locks[i].exists && (locks[i].data() || {}).locked === true),
            ledger: ledgers[i].exists ? (ledgers[i].data() || {}) : {},
            authKnown: ok,
            ageDays: ok ? Math.floor((nowMs - a.created) / 86400000) : 0,
            emailVerified: ok && a.emailVerified,
        };
    });
    return out;
}

async function computeBreakdown(db, admin, raceId, winner, nowMs) {
    const cfg = await readConfig(db);
    const [w, l] = await Promise.all([
        loadContributors(db, admin, winner, nowMs, raceId),
        loadContributors(db, admin, P.other(winner), nowMs, raceId),
    ]);
    return P.buildBreakdown({ raceId: raceId, winner: winner, config: cfg, nowMs: nowMs, winnerContributors: w, loserContributors: l });
}

// Exactly once: create-only result doc + public banner + Nacho post, one transaction.
async function decideRace(db, admin, nowMs) {
    const totalsRef = db.collection('satoshiFavor').doc('factionTotals');
    return db.runTransaction(async function (t) {
        const ts = await t.get(totalsRef);
        const totals = ts.exists ? (ts.data() || {}) : {};
        const winner = P.decideWinner(totals);
        if (!winner) return { decided: false, reason: 'not_yet' };
        const raceId = P.raceIdOf(totals);
        const resRef = db.collection(RESULTS).doc(raceId);
        const existing = await t.get(resRef);
        if (existing.exists) return { decided: false, reason: 'exists', raceId: raceId };
        // History list (public, no uids). Read before any write.
        const S = require('./factionSeason');
        const histRef = db.collection(S.HISTORY_DOC[0]).doc(S.HISTORY_DOC[1]);
        const histSnap = await t.get(histRef);
        // Carry earlier finished races (race1 ended before history existed).
        const priorEntries = [];
        for (let n = 1; n < S.raceNumber(raceId); n++) {
            const pr = await t.get(db.collection(RESULTS).doc('race' + n));
            if (pr.exists) priorEntries.push(S.historyEntry('race' + n, pr.data() || {}));
        }
        const stamp = admin.firestore.FieldValue.serverTimestamp();
        const loser = P.other(winner);
        const finalTotals = { cyber_hornets: Number(totals.cyber_hornets) || 0, honey_badgers: Number(totals.honey_badgers) || 0 };
        const cfg = P.readConfig({});
        t.create(resRef, {
            raceId: raceId, winner: winner, loser: loser, finalTotals: finalTotals,
            decidedAt: stamp, decidedAtMs: nowMs,
            awardsDone: false, breakdownDone: false,
            payoutStatus: 'awaiting_admin_approval',
            headStart: { faction: loser, mult: cfg.headStartMult, points: cfg.headStartPoints },
        });
        // Next-race head start for the loser. Applies only once totals move to a
        // new raceId (see factionBalance.headStartActive).
        t.set(totalsRef, { headStart: { faction: loser, afterRaceId: raceId, mult: cfg.headStartMult, points: cfg.headStartPoints } }, { merge: true });
        t.set(db.collection(PUBLIC_DOC[0]).doc(PUBLIC_DOC[1]), {
            raceId: raceId, winner: winner, loser: loser, finalTotals: finalTotals, decidedAtMs: nowMs, active: true,
        });
        t.set(histRef, S.mergeHistory(histSnap.exists ? histSnap.data() : null, priorEntries.concat([
            S.historyEntry(raceId, { winner: winner, loser: loser, finalTotals: finalTotals, decidedAtMs: nowMs, raceTarget: S.targetOf(totals) }),
        ])));
        t.create(db.collection('global_chat').doc('faction_race_' + raceId), {
            uid: 'nacho-bot', name: '🦌 Nacho', text: P.announcementText(winner, finalTotals),
            isNachoAuto: false, ts: stamp, factionRaceWinner: winner,
        });
        return { decided: true, raceId: raceId, winner: winner };
    });
}

// Idempotent follow-up: badges/titles/flair, then the stored breakdown.
async function finishRace(db, admin, raceId, nowMs) {
    const resRef = db.collection(RESULTS).doc(raceId);
    const res = await resRef.get();
    if (!res.exists) return { ok: false, reason: 'no_result' };
    const r = res.data() || {};
    if (!r.awardsDone) {
        const FV = admin.firestore.FieldValue;
        for (const side of ['winner', 'loser']) {
            const faction = side === 'winner' ? r.winner : r.loser;
            const snap = await db.collection('satoshiFavor').doc('current').collection('contributors').where('faction', '==', faction).get();
            const uids = {};
            // Only players who contributed in THIS race get its awards.
            snap.forEach(function (d) { const row = d.data() || {}; if (!P.rowInRace(row, raceId)) return; const u = row.uid; if (u) uids[u] = true; });
            const list = Object.keys(uids);
            const flairStart = Number(r.decidedAtMs) || nowMs;
            for (let i = 0; i < list.length; i += 400) {
                const userSnaps = await getAllInChunks(db, list.slice(i, i + 400).map(function (u) { return db.collection('users').doc(u); }));
                const batch = db.batch();
                userSnaps.forEach(function (s) {
                    if (!s.exists || (s.data() || {}).faction !== faction) return;
                    batch.update(s.ref, P.grantPatch(side, faction, flairStart, FV));
                });
                await batch.commit();
            }
        }
        await resRef.update({ awardsDone: true });
    }
    if (!r.breakdownDone) {
        const bd = await computeBreakdown(db, admin, raceId, r.winner, Number(r.decidedAtMs) || nowMs);
        await resRef.collection('breakdown').doc('winners').set(bd.winners);
        await resRef.collection('breakdown').doc('losers').set(bd.losers);
        await resRef.update({ breakdownDone: true, config: bd.config });
    }
    return { ok: true };
}

async function onTotals(db, admin, after) {
    if (!P.decideWinner(after)) return null;
    const now = Date.now();
    const d = await decideRace(db, admin, now);
    const raceId = d.raceId || P.raceIdOf(after);
    await finishRace(db, admin, raceId, now);
    return d;
}

function factory(deps) {
    const { functionsV1, admin, db, onDocumentWritten } = deps;

    const onFactionTotalsWritten = onDocumentWritten({ document: 'satoshiFavor/factionTotals', retry: true, maxInstances: 1 }, async function (event) {
        const after = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
        if (!after) return null;
        await onTotals(db, admin, after);
        return null;
    });

    // Admin: stored breakdown + payout status, or a live dry run when the race is still open.
    const adminFactionRaceBreakdown = functionsV1.https.onCall(async function (data, context) {
        requireAdmin(functionsV1, context);
        const totalsSnap = await db.collection('satoshiFavor').doc('factionTotals').get();
        const totals = totalsSnap.exists ? totalsSnap.data() : {};
        // Optional raceId (Red Team #555 F7): once race2 starts, race1's stored
        // breakdown and payout status can still be read with { raceId: 'race1' }.
        // No raceId keeps today's behavior (the current race).
        if (data && data.raceId != null && typeof data.raceId !== 'string') throw httpsError(functionsV1, 'invalid-argument', 'Invalid raceId.');
        const asked = data && data.raceId != null && data.raceId !== '' ? String(data.raceId) : '';
        if (asked && !/^[A-Za-z0-9_-]{1,40}$/.test(asked)) throw httpsError(functionsV1, 'invalid-argument', 'Invalid raceId.');
        const raceId = asked || P.raceIdOf(totals);
        const res = await db.collection(RESULTS).doc(raceId).get();
        if (asked && !res.exists) throw httpsError(functionsV1, 'not-found', 'No stored result for that race.');
        if (res.exists && res.data().breakdownDone) {
            const r = res.data();
            const [w, l, pays] = await Promise.all([
                res.ref.collection('breakdown').doc('winners').get(),
                res.ref.collection('breakdown').doc('losers').get(),
                res.ref.collection('payouts').get(),
            ]);
            const status = {};
            pays.forEach(function (p) { status[p.id] = p.data(); });
            const ids = Object.keys(status);
            const wins = ids.length ? await getAllInChunks(db, ids.map(function (id) { return db.collection('cipher_wins').doc(id); })) : [];
            const wins2 = ids.length ? await getAllInChunks(db, ids.map(function (id) { return db.collection('cipher_wins').doc(P.installmentId(id, 2)); })) : [];
            wins.forEach(function (s) {
                if (!s.exists) return;
                const w = s.data() || {};
                status[s.id].claimStatus = w.status || '';
                if (w.installments === P.INSTALLMENTS) {
                    status[s.id].installmentPlan = { shareSats: w.shareSats, firstSats: w.amount, firstMonth: w.installmentMonth || '', secondMonth: w.secondMonth || '' };
                } else {
                    status[s.id].installmentPlan = { legacySingle: true, shareSats: w.amount };
                }
            });
            wins2.forEach(function (s, i) {
                if (!s.exists || !status[ids[i]]) return;
                const w = s.data() || {};
                status[ids[i]].secondClaimStatus = w.status || '';
                if (status[ids[i]].installmentPlan) status[ids[i]].installmentPlan.secondSats = w.amount;
            });
            // Preview of the two-month split if approved now (ET month of this read).
            const preview = P.installmentPlan(Date.now());
            return { dryRun: false, raceId: raceId, winner: r.winner, loser: r.loser, payoutStatus: r.payoutStatus,
                splitPreview: { firstMonth: preview.firstMonth, secondMonth: preview.secondMonth, secondFromMs: preview.secondFromMs },
                winners: w.data(), losers: l.data(), payouts: status };
        }
        const leader = (Number(totals.cyber_hornets) || 0) >= (Number(totals.honey_badgers) || 0) ? 'cyber_hornets' : 'honey_badgers';
        const bd = await computeBreakdown(db, admin, raceId, leader, Date.now());
        const preview = P.installmentPlan(Date.now());
        return Object.assign({ dryRun: true, note: 'Race not decided. Preview assumes the current leader wins.',
            splitPreview: { firstMonth: preview.firstMonth, secondMonth: preview.secondMonth, secondFromMs: preview.secondFromMs } }, bd);
    });

    // Admin: one tap plus a fresh authenticator code. Creates claimable cipher_wins rows (create-only ids) after
    // re-checking each recipient. Retry = call again; existing rows are skipped.
    // Fresh admin 2FA on every call (single-use): a freshProofId from
    // totpStepUp is consumed once for this action, or a fresh 6-digit code is
    // accepted once (lastAcceptedStep replay guard). Sessions and trusted
    // devices are not enough. Tests may inject deps.stepUp.
    const stepUp = deps.stepUp || (async function (data, context) {
        const sf = require('./secondFactor');
        return sf.requireAdminStepUp(sf.stamp(data, context), 'adminApproveFactionPayout');
    });
    const adminApproveFactionPayout = functionsV1.https.onCall(async function (data, context) {
        requireAdmin(functionsV1, context);
        const raceId = String((data && data.raceId) || '');
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(raceId) || !data || data.confirm !== 'APPROVE ' + raceId) {
            throw httpsError(functionsV1, 'invalid-argument', 'Confirmation text does not match.');
        }
        // Checked after the cheap input check so a typo does not burn the proof.
        await stepUp(data, context);
        const resRef = db.collection(RESULTS).doc(raceId);
        const res = await resRef.get();
        if (!res.exists || !res.data().breakdownDone) throw httpsError(functionsV1, 'failed-precondition', 'Race has no stored breakdown yet.');
        const r = res.data();
        const cfg = P.readConfig(r.config || {});
        const now = Date.now();
        // Two-month split, fixed by the ET month of this approval. A retry in a
        // later month never moves dates: existing rows are kept as created.
        const plan2 = P.installmentPlan(now);
        const results = [];
        const plans = [];
        for (const side of ['winners', 'losers']) {
            const bd = (await resRef.collection('breakdown').doc(side).get()).data() || {};
            const list = bd.recipients || [];
            // Frozen recipients (Red Team race2 review B1/B2): the stored
            // breakdown decided who earned this race's prize. Load each frozen
            // uid directly, so a Race 2 approval never looks at Race 1 rows,
            // and a recipient who switched factions for a later season (or
            // whose contributor rows changed) is still paid. Every abuse check
            // in exclusionReason still runs; only the two membership checks are
            // skipped (factionMismatch is never set, and a missing contributor
            // row is not "no longer a contributor").
            const frozenUids = [];
            list.forEach(function (rec) { if (rec && typeof rec.uid === 'string' && rec.uid && frozenUids.indexOf(rec.uid) === -1) frozenUids.push(rec.uid); });
            const byUid = await loadFrozenRecipients(db, admin, frozenUids, now);
            for (const rec of list) {
                const id = P.winId(raceId, side, rec.uid);
                const c = byUid[rec.uid] || { uid: rec.uid, user: null };
                const reason = P.exclusionReason(Object.assign({}, c, { contribution: rec.contribution }), cfg, now);
                // F7: never create a faction share above the monthly budget,
                // even if the stored breakdown predates the cap.
                const stored = Math.max(0, Math.floor(Number(rec.sats) || 0));
                const amount = Math.min(stored, monthlyBudget.CAP_SATS);
                plans.push({ id: id, side: side, rec: rec, reason: reason, amount: amount, cappedSats: stored - amount, uncappedSats: stored });
            }
        }
        // Approval is split into batches. Each batch is one transaction that
        // writes its new cipher_wins rows and its own create-only audit row
        // together, or not at all. A batch writes at most APPROVE_BATCH_SIZE +
        // 1 docs, well under Firestore's 500-write limit (Red Team #486 L1).
        // Audit ids: faction_payout_approved_{raceId}_b{n}.
        const outs = [];
        const batches = Math.ceil(plans.length / APPROVE_BATCH_SIZE);
        for (let b = 0; b < batches; b++) {
            const chunk = plans.slice(b * APPROVE_BATCH_SIZE, (b + 1) * APPROVE_BATCH_SIZE);
            const auditRef = db.collection('admin_audit_log').doc('faction_payout_approved_' + raceId + '_b' + (b + 1));
            const part = await db.runTransaction(async function (t) {
                const auditSnap = await t.get(auditRef);
                const snaps = [];
                for (const p of chunk) snaps.push(await t.get(db.collection('cipher_wins').doc(p.id)));
                const snaps2 = [];
                for (const p of chunk) snaps2.push(await t.get(db.collection('cipher_wins').doc(P.installmentId(p.id, 2))));
                const res = [];
                chunk.forEach(function (p, i) {
                    const rec = p.rec;
                    const parts = P.splitInstallments(p.amount);
                    let out;
                    // A row created by an earlier approval stays created, even if the
                    // recipient became ineligible since. Never report it as blocked.
                    // A part-1 row without installments came from a single-payment
                    // approval (full share): never add a part 2 on top of it.
                    if (snaps[i].exists || snaps2[i].exists) {
                        out = { ok: true, status: 'already_approved' };
                        if (snaps[i].exists && (snaps[i].data() || {}).installments !== P.INSTALLMENTS) out.legacySingle = true;
                    } else if (p.reason) {
                        out = { ok: false, status: 'blocked', error: p.reason };
                    } else if (!(p.amount > 0)) {
                        out = { ok: false, status: 'skipped', error: 'zero sats' };
                    } else {
                        const base = {
                            uid: rec.uid, username: rec.username,
                            source: 'faction_race', adminApproved: true, approvedBy: context.auth.uid,
                            raceId: raceId, side: p.side,
                            installments: P.INSTALLMENTS, shareSats: p.amount,
                            installmentMonth: plan2.firstMonth, secondMonth: plan2.secondMonth,
                            createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        };
                        // Part 1: claimable now (the month of approval).
                        // A share under 200 sats is paid whole here and has no
                        // part 2 (Rewards, Dec 23): mark it singlePayment so the
                        // player text never says "part 1 of 2". installments
                        // stays 2, because the retry check reads it.
                        const singleRow = !(parts[1] > 0) ? { singlePayment: true } : {};
                        t.create(db.collection('cipher_wins').doc(p.id), Object.assign({}, base, singleRow, {
                            status: 'claimable',
                            amount: parts[0], installment: 1,
                            cipherLabel: singleRow.singlePayment ? 'Faction race pot of sats' : 'Faction race pot of sats, part 1 of 2',
                        }));
                        // Part 2: claimable from 00:00 ET on the 1st of the next month.
                        // Status 'scheduled' (Red Team #555 F2): the live claim and
                        // mark-paid code from before the split only accepts
                        // claimable / held_budget rows, so it refuses a scheduled
                        // part 2 even if claimCipherWin were rolled back. The new
                        // claim code accepts 'scheduled' from claimableFromMs.
                        // A 1-sat share has no part 2.
                        if (parts[1] > 0) {
                            t.create(db.collection('cipher_wins').doc(P.installmentId(p.id, 2)), Object.assign({}, base, {
                                status: P.SCHEDULED_STATUS,
                                amount: parts[1], installment: 2,
                                claimableFromMs: plan2.secondFromMs,
                                cipherLabel: 'Faction race pot of sats, part 2 of 2',
                            }));
                        }
                        out = { ok: true, status: 'claimable', installments: [
                            { part: 1, sats: parts[0], month: plan2.firstMonth },
                            { part: 2, sats: parts[1], month: plan2.secondMonth, claimableFromMs: plan2.secondFromMs },
                        ] };
                    }
                    if (p.cappedSats > 0) { out.cappedSats = p.cappedSats; out.uncappedSats = p.uncappedSats; }
                    res.push(out);
                });
                const failedN = res.filter(function (x) { return !x.ok; }).length;
                // Audit trail: the first approval's record is kept as is. A retry
                // that creates rows (e.g. a blocked player was cleared) writes its
                // own audit row, one per such run (Red Team #555 F4). A retry that
                // creates nothing writes none.
                const created = res.filter(function (x) { return x.status === 'claimable'; });
                if (!auditSnap.exists || created.length) {
                    const rowRef = auditSnap.exists
                        ? db.collection('admin_audit_log').doc('faction_payout_approved_' + raceId + '_b' + (b + 1) + '_retry_' + now + '_' + crypto.randomBytes(4).toString('hex'))
                        : auditRef;
                    t.create(rowRef, Object.assign(auditSnap.exists ? { retry: true, retryOf: auditRef.id } : {}, {
                        action: 'approveFactionPayout',
                        raceId: raceId,
                        batch: b + 1,
                        batches: batches,
                        adminUid: context.auth.uid,
                        recipients: res.length,
                        created: created.length,
                        installments: P.INSTALLMENTS,
                        firstMonth: plan2.firstMonth,
                        secondMonth: plan2.secondMonth,
                        secondFromMs: plan2.secondFromMs,
                        alreadyApproved: res.filter(function (x) { return x.status === 'already_approved'; }).length,
                        failed: failedN,
                        totalSats: res.reduce(function (n, x, i) { return n + (x.ok ? chunk[i].amount : 0); }, 0),
                        createdSats: res.reduce(function (n, x, i) { return n + (x.status === 'claimable' ? chunk[i].amount : 0); }, 0),
                        cappedUnspentSats: chunk.reduce(function (n, p) { return n + (p.cappedSats || 0); }, 0),
                        createdIds: res.map(function (x, i) { return x.status === 'claimable' ? chunk[i].id : null; }).filter(Boolean),
                        ts: admin.firestore.FieldValue.serverTimestamp(),
                    }));
                }
                return res;
            });
            part.forEach(function (x) { outs.push(x); });
        }
        plans.forEach(function (p, i) {
            results.push(Object.assign({ id: p.id, uidShort: p.rec.uidShort, username: p.rec.username, sats: p.amount, side: p.side }, outs[i]));
        });
        for (const x of results) {
            const pay = Object.assign({}, x);
            delete pay.id;
            await resRef.collection('payouts').doc(x.id).set(Object.assign({ at: now }, pay));
        }
        const failed = results.filter(function (x) { return !x.ok; }).length;
        await resRef.update({ payoutStatus: failed ? 'approved_with_failures' : 'approved', approvedAt: now, approvedBy: context.auth.uid });
        return { raceId: raceId, results: results, failed: failed };
    });

    return { onFactionTotalsWritten, adminFactionRaceBreakdown, adminApproveFactionPayout };
}

module.exports = { factory, decideRace, finishRace, computeBreakdown, loadContributors, loadFrozenRecipients, onTotals, RESULTS, PUBLIC_DOC, CONFIG_DOC };
