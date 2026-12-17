#!/usr/bin/env node
/**
 * Correct users.raidDamageAllTime to the sum of each user's per-boss damage,
 * and grant the raid damage badges the corrected total qualifies for but the
 * player does not hold. Phil, Dec 16 2026: correct the totals and award the
 * newly qualifying badges after Security sign-off. Players who hold a badge
 * above their corrected total KEEP it: this script never removes a badge.
 *
 * Corrected total for a user = sum over every real (non-placeholder) raid boss
 * of that user's participants.contributed, scaled by the boss damageScale when
 * the participant value is a raw metric count (Streak-Sage, Flash-Flash,
 * XP-Hoarder, Badge-Builder), and used as-is when it is already damage
 * (Poll-Patroller, Chat-Charger, Cipher-Cracker and every server-scored boss).
 * Deleted accounts (participant docs with no user doc) are skipped.
 *
 * DRY RUN IS THE DEFAULT AND WRITES NOTHING. Output is counts and totals plus
 * per-user rows with the uid masked to 4 characters. No emails.
 *
 *   node functions/scripts/correct_raid_alltime.js --dry-run [--report FILE] [--rows FILE]
 *
 * --apply needs Phil's OK and Security sign-off, and also --confirm-phil-ok.
 * Each user is corrected in one transaction that re-reads the user doc and
 * skips it if raidDamageAllTime changed since the scan. Before each total is
 * written, the prior value is appended to a private rollback JSONL (mode 0600,
 * fsync). Badges are granted through awardBadge (normal XP, daily taper,
 * Favor, guest and ban checks), one rollback line per granted badge.
 * A second run changes nothing that the first run already did.
 *
 *   node functions/scripts/correct_raid_alltime.js --apply --confirm-phil-ok --rollback-dir DIR
 *
 * Rollback (totals only, needs Phil's OK): restores each prior
 * raidDamageAllTime, but only where the value is still the one this script
 * wrote. Granted badges are listed in the rollback file for review and are
 * not removed automatically.
 *
 *   node functions/scripts/correct_raid_alltime.js --rollback FILE [--apply --confirm-phil-ok]
 */
'use strict';

const fs = require('fs');
const path = require('path');

const RAID_BADGES = [
    ['raid_first', 1],
    ['raid_5', 5],
    ['raid_10', 10],
    ['raid_25', 25],
    ['raid_50', 50],
    ['raid_100', 100],
];
// Bosses whose participants.contributed is a raw metric count.
const RAW_COUNT_METRICS = new Set(['streakUsers', 'flashcardCompletions', 'totalXP', 'badgesEarned']);
const EPS = 0.0005;
const SOURCE = 'raid_alltime_correction';

function mask(uid) {
    const s = String(uid || '');
    return s.slice(0, 4) + '…';
}

function round3(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
}

function parseArgs(argv) {
    const val = function (flag) {
        const i = argv.indexOf(flag);
        return i !== -1 && argv[i + 1] && argv[i + 1].indexOf('--') !== 0 ? argv[i + 1] : '';
    };
    const rb = val('--rollback');
    return {
        help: argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1,
        apply: argv.indexOf('--apply') !== -1,
        confirm: argv.indexOf('--confirm-phil-ok') !== -1,
        rollbackFile: rb,
        rollbackMode: argv.indexOf('--rollback') !== -1,
        report: val('--report'),
        rows: val('--rows'),
        rollbackDir: val('--rollback-dir'),
    };
}

function parseServiceAccount(raw) {
    try { return JSON.parse(raw); } catch (e) { /* not plain JSON */ }
    const out = {};
    String(raw || '').split(/\r?\n/).forEach(function (line) {
        const m = /^([A-Za-z_]+)\t+(".*")\s*$/.exec(line);
        if (m) out[m[1]] = JSON.parse(m[2]);
    });
    if (!out.private_key || !out.client_email) throw new Error('FIREBASE_SA_JSON could not be parsed');
    return out;
}

function initAdmin() {
    const admin = require('../src/firebaseAdmin.js');
    if (!admin.apps.length) {
        if (process.env.FIREBASE_SA_JSON) {
            admin.initializeApp({ credential: admin.credential.cert(parseServiceAccount(process.env.FIREBASE_SA_JSON)) });
        } else {
            admin.initializeApp();
        }
    }
    return admin;
}

// Decide whether a boss stores raw counts or damage in participants.contributed.
function participantIsRaw(boss, sumContributed) {
    const scale = typeof boss.damageScale === 'number' ? boss.damageScale : 1;
    if (scale === 1) return false;
    const current = Number(boss.current) || 0;
    const asDamage = Math.abs(sumContributed - current);
    const asRaw = Math.abs(sumContributed * scale - current);
    if (asRaw + 1 < asDamage) return true;
    if (asDamage + 1 < asRaw) return false;
    return RAW_COUNT_METRICS.has(String(boss.metric || ''));
}

// Pure. Build the per-user plan from plain data.
// input: { bosses: [{id,name,metric,damageScale,current,placeholder}],
//          parts: [{boss, uid, contributed}],
//          users: { uid: data|null }, awards: { uid: [ids] } }
function buildPlan(input) {
    const bossById = {};
    input.bosses.forEach(function (b) { bossById[b.id] = b; });
    const sumByBoss = {};
    input.parts.forEach(function (p) { sumByBoss[p.boss] = (sumByBoss[p.boss] || 0) + (Number(p.contributed) || 0); });
    const rawByBoss = {};
    const bossInfo = [];
    input.bosses.forEach(function (b) {
        if (b.placeholder) return;
        const raw = participantIsRaw(b, sumByBoss[b.id] || 0);
        rawByBoss[b.id] = raw;
        bossInfo.push({ id: b.id, name: b.name, metric: b.metric, damageScale: b.damageScale, participantValue: raw ? 'raw count' : 'damage' });
    });
    const dmg = {};
    input.parts.forEach(function (p) {
        const b = bossById[p.boss];
        if (!b || b.placeholder) return;
        const scale = typeof b.damageScale === 'number' ? b.damageScale : 1;
        const v = (Number(p.contributed) || 0) * (rawByBoss[p.boss] ? scale : 1);
        if (!dmg[p.uid]) dmg[p.uid] = { total: 0, byBoss: {} };
        dmg[p.uid].total += v;
        dmg[p.uid].byBoss[b.name] = round3((dmg[p.uid].byBoss[b.name] || 0) + v);
    });
    const uids = new Set(Object.keys(dmg));
    Object.keys(input.users).forEach(function (u) {
        const d = input.users[u];
        if (d && Number(d.raidDamageAllTime) > 0) uids.add(u);
    });
    const rows = [];
    uids.forEach(function (uid) {
        const user = input.users[uid];
        const exists = !!user;
        const corrected = round3(dmg[uid] ? dmg[uid].total : 0);
        if (!exists) {
            rows.push({ uid: uid, deleted: true, corrected: corrected });
            return;
        }
        const hadField = user.raidDamageAllTime !== undefined && user.raidDamageAllTime !== null;
        const stored = Number(user.raidDamageAllTime) || 0;
        const held = new Set();
        ['badges', 'visibleBadges', 'donationBadges'].forEach(function (f) {
            (Array.isArray(user[f]) ? user[f] : []).forEach(function (id) { held.add(id); });
        });
        (input.awards[uid] || []).forEach(function (id) { held.add(id); });
        const missing = RAID_BADGES.filter(function (b) { return corrected + 1e-9 >= b[1] && !held.has(b[0]); }).map(function (b) { return b[0]; });
        const missingAlreadyOnStored = missing.filter(function (id) {
            const t = RAID_BADGES.find(function (b) { return b[0] === id; })[1];
            return stored + 1e-9 >= t;
        });
        const keptBelow = RAID_BADGES.filter(function (b) { return held.has(b[0]) && corrected + 1e-9 < b[1]; }).map(function (b) { return b[0]; });
        rows.push({
            uid: uid,
            deleted: false,
            username: user.username || '',
            hadField: hadField,
            stored: stored,
            corrected: corrected,
            totalChanges: !hadField ? corrected > 0 : Math.abs(stored - corrected) > EPS,
            byBoss: dmg[uid] ? dmg[uid].byBoss : {},
            held: RAID_BADGES.map(function (b) { return b[0]; }).filter(function (id) { return held.has(id); }),
            missing: missing,
            missingAlreadyOnStored: missingAlreadyOnStored,
            keptBelow: keptBelow,
        });
    });
    rows.sort(function (a, b) { return (b.stored || 0) - (a.stored || 0) || b.corrected - a.corrected; });
    return { rows: rows, bosses: bossInfo };
}

async function loadLive(db) {
    const bosses = [];
    const parts = [];
    const bossSnap = await db.collection('raid_bosses').get();
    for (const b of bossSnap.docs) {
        const d = b.data() || {};
        bosses.push({ id: b.id, name: d.name, metric: d.metric, damageScale: d.damageScale, current: d.current, placeholder: d.placeholder === true });
        const ps = await b.ref.collection('participants').get();
        ps.forEach(function (p) { parts.push({ boss: b.id, uid: p.id, contributed: (p.data() || {}).contributed }); });
    }
    const cg = await db.collectionGroup('participants').get();
    const users = {};
    const storedSnap = await db.collection('users').where('raidDamageAllTime', '>', 0).get();
    storedSnap.forEach(function (u) { users[u.id] = u.data() || {}; });
    const need = Array.from(new Set(parts.map(function (p) { return p.uid; }))).filter(function (u) { return users[u] === undefined; });
    for (let i = 0; i < need.length; i += 200) {
        const refs = need.slice(i, i + 200).map(function (u) { return db.collection('users').doc(u); });
        const snaps = await db.getAll.apply(db, refs);
        snaps.forEach(function (s) { users[s.id] = s.exists ? (s.data() || {}) : null; });
    }
    const awards = {};
    for (const uid of Object.keys(users)) {
        if (!users[uid]) continue;
        const a = await db.collection('users').doc(uid).collection('badge_awards').get();
        awards[uid] = a.docs.map(function (x) { return x.id; });
        awards[uid + '#src'] = a.docs.map(function (x) { return { id: x.id, source: (x.data() || {}).source || '' }; });
    }
    return { bosses: bosses, parts: parts, users: users, awards: awards, cgParticipants: cg.size, bossParticipants: parts.length };
}

// Read-only estimate of what awardBadge would pay for each missing badge.
async function estimateGrants(db, admin, live, plan) {
    const badgeRules = require('../src/badgeRules');
    const badgeXp = require('../src/badgeXpTable');
    const { rewardBlocked } = require('../src/cipherClaim');
    const { isGuestUid } = require('../src/guestGate');
    const { hiddenOnlyBadge } = require('../src/badgeProfile');
    const { planXpGrant } = require('../src/grantXp');
    const { offsetDateKey } = require('../src/offsetDay');
    const day = offsetDateKey(Date.now());
    const totals = { badges: 0, catalogXp: 0, estimatedXp: 0, favor: 0, users: 0, skippedGuest: 0, skippedBanned: 0, legacyNoXp: 0, byBadge: {} };
    for (const row of plan.rows) {
        row.grants = [];
        if (row.deleted || !row.missing.length) continue;
        const user = live.users[row.uid] || {};
        const userRef = db.collection('users').doc(row.uid);
        const ledgerSnap = await db.collection('faucet_ledger').doc(row.uid).get();
        const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
        if (rewardBlocked(user, ledger)) { totals.skippedBanned += row.missing.length; row.grantSkip = 'banned'; continue; }
        if (await isGuestUid(admin, row.uid)) { totals.skippedGuest += row.missing.length; row.grantSkip = 'guest'; continue; }
        const dailySnap = await userRef.collection('daily_points').doc(day).get();
        let used = dailySnap.exists ? Number((dailySnap.data() || {}).total || 0) : 0;
        const awardSrc = {};
        (live.awards[row.uid + '#src'] || []).forEach(function (a) { awardSrc[a.id] = a.source; });
        let any = false;
        for (const id of row.missing) {
            const rule = badgeRules.ruleFor(id) || {};
            // awardBadge records a held badge without an award row as legacy: 0 XP, no Favor.
            const heldOnProfile = ['badges', 'visibleBadges', 'donationBadges'].some(function (f) {
                return Array.isArray(user[f]) && user[f].indexOf(id) !== -1;
            });
            let catalog = Number(rule.xp) || 0;
            if (!heldOnProfile && hiddenOnlyBadge(user, id)) {
                const old = badgeXp.oldXpOf ? badgeXp.oldXpOf(id) : null;
                catalog = Math.max(0, catalog - (old == null ? 0 : old));
            }
            const contrib = await db.collection('satoshiFavor').doc('current').collection('contributors').doc(row.uid + '_badge_' + id).get();
            const g = { id: id, catalogXp: catalog, xp: 0, favor: false, legacy: heldOnProfile };
            if (!heldOnProfile) {
                const p = planXpGrant({ base: catalog, user: user, now: Date.now(), dailyUsed: used, kind: 'xp' });
                g.xp = p.awarded > 0 ? p.awarded : 0;
                used = typeof p.dailyXp === 'number' ? p.dailyXp : used;
                g.favor = !rule.cosmetic && !contrib.exists;
            } else {
                totals.legacyNoXp += 1;
            }
            row.grants.push(g);
            totals.badges += heldOnProfile ? 0 : 1;
            totals.catalogXp += heldOnProfile ? 0 : catalog;
            totals.estimatedXp += g.xp;
            totals.favor += g.favor ? 1 : 0;
            if (!heldOnProfile) {
                totals.byBadge[id] = (totals.byBadge[id] || 0) + 1;
                any = true;
            }
        }
        if (any) totals.users += 1;
    }
    return totals;
}

function summarize(plan) {
    const s = { rows: plan.rows.length, existingAccounts: 0, deletedAccountsSkipped: 0, totalsChanged: 0, totalsRaised: 0, totalsLowered: 0,
        totalsUnchanged: 0, usersWithMissingBadges: 0, missingBadges: 0, missingBadgesAlreadyQualifiedOnStoredTotal: 0,
        usersKeepingBadgesBelowCorrectedTotal: 0, badgesKeptBelowCorrectedTotal: 0 };
    plan.rows.forEach(function (r) {
        if (r.deleted) { s.deletedAccountsSkipped += 1; return; }
        s.existingAccounts += 1;
        if (r.totalChanges) { s.totalsChanged += 1; if (r.corrected > r.stored) s.totalsRaised += 1; else s.totalsLowered += 1; }
        else s.totalsUnchanged += 1;
        if (r.missing.length) { s.usersWithMissingBadges += 1; s.missingBadges += r.missing.length; }
        s.missingBadgesAlreadyQualifiedOnStoredTotal += r.missingAlreadyOnStored.length;
        if (r.keptBelow.length) { s.usersKeepingBadgesBelowCorrectedTotal += 1; s.badgesKeptBelowCorrectedTotal += r.keptBelow.length; }
    });
    return s;
}

function openLog(file) {
    const fd = fs.openSync(file, 'wx', 0o600);
    return {
        write: function (obj) { fs.writeSync(fd, JSON.stringify(obj) + '\n'); fs.fsyncSync(fd); },
        close: function () { try { fs.fsyncSync(fd); } catch (e) {} try { fs.closeSync(fd); } catch (e) {} },
    };
}

async function applyPlan(db, admin, plan, rollbackDir) {
    const { awardBadge } = require('../src/awardBadge');
    fs.mkdirSync(rollbackDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(rollbackDir, 'raid-alltime-rollback-' + stamp + '.jsonl');
    const log = openLog(file);
    const res = { totalsWritten: 0, totalsSkippedChanged: 0, badgesGranted: 0, xpGranted: 0, favorGranted: 0, badgeResults: {}, errors: 0, rollbackFile: file };
    log.write({ kind: 'header', at: new Date().toISOString(), source: SOURCE });
    try {
        for (const row of plan.rows) {
            if (row.deleted) continue;
            if (row.totalChanges) {
                const ref = db.collection('users').doc(row.uid);
                try {
                    const out = await db.runTransaction(async function (tx) {
                        const snap = await tx.get(ref);
                        if (!snap.exists) return 'gone';
                        const cur = snap.data() || {};
                        const has = cur.raidDamageAllTime !== undefined && cur.raidDamageAllTime !== null;
                        const now = Number(cur.raidDamageAllTime) || 0;
                        if (has !== row.hadField || Math.abs(now - row.stored) > EPS) return 'changed';
                        tx.set(ref, { raidDamageAllTime: row.corrected }, { merge: true });
                        return { ok: true, prior: has ? cur.raidDamageAllTime : null };
                    });
                    if (out === 'changed' || out === 'gone') { res.totalsSkippedChanged += 1; row.applySkipped = out; continue; }
                    log.write({ kind: 'total', uid: row.uid, prior: out.prior, written: row.corrected });
                    res.totalsWritten += 1;
                } catch (e) { res.errors += 1; continue; }
            }
            for (const id of row.missing) {
                try {
                    const r = await awardBadge(db, admin, row.uid, id, { source: SOURCE, backfill: true });
                    const key = r && r.granted ? 'granted' : ((r && r.reason) || 'unknown');
                    res.badgeResults[key] = (res.badgeResults[key] || 0) + 1;
                    if (r && r.granted) {
                        res.badgesGranted += 1;
                        res.xpGranted += Number(r.xp) || 0;
                        if (r.favor) res.favorGranted += 1;
                        log.write({ kind: 'badge', uid: row.uid, badgeId: id, xp: Number(r.xp) || 0, favor: r.favor === true });
                    }
                } catch (e) { res.errors += 1; }
            }
        }
    } finally {
        log.close();
    }
    return res;
}

async function rollback(db, file, apply) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
    const totals = lines.filter(function (l) { return l.kind === 'total'; });
    const badges = lines.filter(function (l) { return l.kind === 'badge'; });
    const res = { totalsInFile: totals.length, restored: 0, wouldRestore: 0, skippedChangedSince: 0, badgesListedNotRemoved: badges.length };
    for (const t of totals) {
        const ref = db.collection('users').doc(t.uid);
        const outcome = await db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            if (!snap.exists) return 'skip';
            const now = Number((snap.data() || {}).raidDamageAllTime) || 0;
            if (Math.abs(now - Number(t.written)) > EPS) return 'skip';
            if (apply) {
                if (t.prior === null) tx.update(ref, { raidDamageAllTime: require('firebase-admin/firestore').FieldValue.delete() });
                else tx.update(ref, { raidDamageAllTime: t.prior });
            }
            return 'ok';
        });
        if (outcome === 'ok') { if (apply) res.restored += 1; else res.wouldRestore += 1; }
        else res.skippedChangedSince += 1;
    }
    return res;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log('node functions/scripts/correct_raid_alltime.js [--dry-run] [--report FILE] [--rows FILE]');
        console.log('node functions/scripts/correct_raid_alltime.js --apply --confirm-phil-ok --rollback-dir DIR');
        console.log('node functions/scripts/correct_raid_alltime.js --rollback FILE [--apply --confirm-phil-ok]');
        return;
    }
    if (args.apply && !args.confirm) {
        console.error('Refusing --apply without --confirm-phil-ok (needs Phil\'s OK and Security sign-off).');
        process.exit(2);
    }
    if (args.apply && !args.rollbackMode && !args.rollbackDir) {
        console.error('Refusing --apply without --rollback-dir DIR.');
        process.exit(2);
    }
    const admin = initAdmin();
    const db = admin.firestore();
    if (args.rollbackMode) {
        if (!args.rollbackFile) { console.error('--rollback needs a file'); process.exit(2); }
        const r = await rollback(db, args.rollbackFile, args.apply);
        console.log(JSON.stringify(Object.assign({ mode: args.apply ? 'rollback-apply' : 'rollback-dry-run' }, r), null, 2));
        return;
    }
    const live = await loadLive(db);
    const plan = buildPlan(live);
    const summary = summarize(plan);
    const grants = await estimateGrants(db, admin, live, plan);
    const out = {
        mode: args.apply ? 'apply' : 'dry-run',
        readAt: new Date().toISOString(),
        bosses: plan.bosses,
        participantsInBosses: live.bossParticipants,
        participantsCollectionGroup: live.cgParticipants,
        summary: summary,
        badgeGrantsEstimate: grants,
    };
    if (live.cgParticipants !== live.bossParticipants) out.warning = 'collection-group participants count differs from per-boss count';
    if (args.apply) out.apply = await applyPlan(db, admin, plan, args.rollbackDir);
    const text = JSON.stringify(out, null, 2);
    console.log(text);
    if (args.report) fs.writeFileSync(args.report, text + '\n');
    if (args.rows) {
        const lines = ['| # | User | uid | Stored | Corrected | Change | Boss damage | Held raid badges | Missing badges to grant | Of which already qualified on stored | Kept (held, below corrected) | Est. XP | Est. Favor |'];
        lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
        let n = 0;
        plan.rows.forEach(function (r) {
            n += 1;
            if (r.deleted) {
                lines.push('| ' + n + ' | (deleted account, skipped) | ' + mask(r.uid) + ' | - | ' + r.corrected.toFixed(2) + ' | - | - | - | - | - | - | - | - |');
                return;
            }
            const boss = Object.keys(r.byBoss).map(function (k) { return k + ' ' + r.byBoss[k].toFixed(2); }).join('; ');
            const xp = (r.grants || []).reduce(function (a, g) { return a + g.xp; }, 0);
            const fav = (r.grants || []).filter(function (g) { return g.favor; }).length;
            lines.push('| ' + n + ' | ' + (r.username || '(no username)') + ' | ' + mask(r.uid) + ' | ' + r.stored + ' | ' + r.corrected.toFixed(2) + ' | ' + (r.corrected - r.stored >= 0 ? '+' : '') + (r.corrected - r.stored).toFixed(2) + ' | ' + boss + ' | ' + (r.held.join(', ') || '-') + ' | ' + (r.missing.join(', ') || '-') + (r.grantSkip ? ' (skipped: ' + r.grantSkip + ')' : '') + ' | ' + (r.missingAlreadyOnStored.join(', ') || '-') + ' | ' + (r.keptBelow.join(', ') || '-') + ' | ' + xp + ' | ' + fav + ' |');
        });
        fs.writeFileSync(args.rows, lines.join('\n') + '\n');
    }
}

module.exports = { buildPlan: buildPlan, summarize: summarize, participantIsRaw: participantIsRaw, parseServiceAccount: parseServiceAccount, RAID_BADGES: RAID_BADGES };

if (require.main === module) {
    main().then(function () { process.exit(0); }).catch(function (e) { console.error('ERROR', e && e.message); process.exit(1); });
}
