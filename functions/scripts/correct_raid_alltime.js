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
 * skips it if raidDamageAllTime changed since the scan. Before each total
 * transaction starts, the before-value (pre-image) is appended to a private
 * rollback JSONL (mode 0600, fsync), then a result line follows the commit.
 * Badges are granted through awardBadge (normal XP, daily taper, Favor, guest
 * and ban checks). Each badge also gets a pre-image line before the grant and
 * a result line with XP, Favor and the before/after XP and Favor fields.
 * Reward-blocked accounts (rewardBlocked, account_locks, ageConfirmBlocked,
 * an active satsHold) get their total corrected but no badges.
 * A second run changes nothing that the first run already did.
 *
 *   node functions/scripts/correct_raid_alltime.js --apply --confirm-phil-ok --rollback-dir DIR
 *
 * Rollback (totals only, needs Phil's OK): restores each prior
 * raidDamageAllTime, but only where the value is still the one this script
 * wrote. A pre-image with no result line (crash mid-write) is restored only
 * if the total now equals the value this script meant to write. Granted
 * badges, XP and Favor are printed as a review list and never removed.
 *
 * Output files (--report, --rows) default to /workspace/private/raid-alltime-1216/.
 * --report, --rows and --rollback-dir must be under /workspace/private/;
 * /tmp is refused, and a symlink as the final path component is refused.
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
const PRIVATE_ROOT = '/workspace/private';
const DEFAULT_OUT_DIR = '/workspace/private/raid-alltime-1216';
const XP_FIELDS = ['points', 'weeklyXP', 'monthlyXP', 'unclaimableXp'];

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

// Resolve a path (following symlinks on the part that exists) and require it
// to be PRIVATE_ROOT or inside it. The final component is checked with lstat:
// if it is a symlink (even a dangling one, which existsSync reports as
// missing), the path is refused, so --report/--rows writes cannot follow it
// to a file outside. Rollback files keep exclusive create ('wx').
function privatePath(p, root) {
    const base = path.resolve(root || PRIVATE_ROOT);
    const orig = path.resolve(String(p || ''));
    try {
        if (fs.lstatSync(orig).isSymbolicLink()) return null;
    } catch (e) {
        if (!e || e.code !== 'ENOENT') return null;
    }
    let abs = orig;
    let probe = abs;
    const tail = [];
    while (!fs.existsSync(probe)) {
        tail.unshift(path.basename(probe));
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
    }
    let real = probe;
    try { real = fs.realpathSync(probe); } catch (e) { /* keep probe */ }
    abs = path.join.apply(path, [real].concat(tail));
    let realBase = base;
    try { realBase = fs.realpathSync(base); } catch (e) { /* keep base */ }
    return abs === realBase || abs.indexOf(realBase + path.sep) === 0 ? abs : null;
}

// Write a report/rows file without following a symlink at the final path.
function writePrivateFile(file, data) {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(file, flags, 0o600);
    try { fs.ftruncateSync(fd, 0); fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function holdMillis(value) {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

// Extra reward blocks beyond cipherClaim.rewardBlocked. Returns a reason or ''.
// lockDoc is the account_locks/{uid} data, or null when there is no lock doc.
function extraBlockReason(user, lockDoc, nowMs) {
    const u = user || {};
    if (lockDoc && lockDoc.locked === true) return 'account_locked';
    if (u.ageConfirmBlocked === true) return 'age_confirm_blocked';
    if (u.satsHold === true) return 'sats_hold';
    if (holdMillis(u.satsHold) > Number(nowMs || Date.now())) return 'sats_hold';
    return '';
}

function xpSnapshot(user) {
    const u = user || {};
    const out = {};
    XP_FIELDS.forEach(function (f) { out[f] = u[f] === undefined ? null : Number(u[f]) || 0; });
    return out;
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
        const lockSnap = await db.collection('account_locks').doc(row.uid).get();
        const extra = extraBlockReason(user, lockSnap.exists ? (lockSnap.data() || {}) : null, Date.now());
        if (extra) {
            totals.skippedBlocked = (totals.skippedBlocked || 0) + row.missing.length;
            totals.skippedBlockedByReason = totals.skippedBlockedByReason || {};
            totals.skippedBlockedByReason[extra] = (totals.skippedBlockedByReason[extra] || 0) + row.missing.length;
            row.grantSkip = extra;
            continue;
        }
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

// Reward-block check for one user. Returns a reason, or '' when not blocked.
// Any read error returns 'check_failed' (fail closed).
async function checkBlocked(db, rewardBlocked, uid) {
    try {
        const uSnap = await db.collection('users').doc(uid).get();
        const u = uSnap.exists ? (uSnap.data() || {}) : {};
        const lSnap = await db.collection('faucet_ledger').doc(uid).get();
        if (rewardBlocked(u, lSnap.exists ? (lSnap.data() || {}) : {})) return 'banned';
        const lockSnap = await db.collection('account_locks').doc(uid).get();
        return extraBlockReason(u, lockSnap.exists ? (lockSnap.data() || {}) : null, Date.now());
    } catch (e) { return 'check_failed'; }
}

async function readBadgeState(db, uid, badgeId) {
    const userSnap = await db.collection('users').doc(uid).get();
    const user = userSnap.exists ? (userSnap.data() || {}) : {};
    const award = await db.collection('users').doc(uid).collection('badge_awards').doc(badgeId).get();
    const contrib = await db.collection('satoshiFavor').doc('current').collection('contributors').doc(uid + '_badge_' + badgeId).get();
    const sf = await db.collection('satoshiFavor').doc('userSfPoints').collection('users').doc(uid).get();
    const lists = ['badges', 'visibleBadges', 'donationBadges'];
    return {
        xpFields: xpSnapshot(user),
        badgeOnProfile: lists.some(function (f) { return Array.isArray(user[f]) && user[f].indexOf(badgeId) !== -1; }),
        awardDocExists: award.exists,
        favorContributorExists: contrib.exists,
        userFavorPoints: sf.exists ? Number((sf.data() || {}).points) || 0 : null,
    };
}

// Apply. Every write is preceded by a flushed pre-image line in the rollback log.
// opts.awardBadge lets tests inject a fake grant.
async function applyPlan(db, admin, plan, rollbackDir, opts) {
    const o = opts || {};
    const awardBadge = o.awardBadge || require('../src/awardBadge').awardBadge;
    const { rewardBlocked } = require('../src/cipherClaim');
    fs.mkdirSync(rollbackDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(rollbackDir, 'raid-alltime-rollback-' + stamp + '.jsonl');
    const log = openLog(file);
    const res = { totalsWritten: 0, totalsSkippedChanged: 0, badgesGranted: 0, xpGranted: 0, favorGranted: 0, badgeResults: {}, badgesSkippedBlocked: 0, errors: 0, rollbackFile: file };
    log.write({ kind: 'header', at: new Date().toISOString(), source: SOURCE });
    let seq = 0;
    try {
        for (const row of plan.rows) {
            if (row.deleted) continue;
            if (row.totalChanges) {
                const ref = db.collection('users').doc(row.uid);
                const id = ++seq;
                try {
                    // Pre-image BEFORE the transaction, flushed to disk.
                    const pre = await ref.get();
                    const preData = pre.exists ? (pre.data() || {}) : {};
                    const preHas = preData.raidDamageAllTime !== undefined && preData.raidDamageAllTime !== null;
                    log.write({ kind: 'total_pre', seq: id, uid: row.uid, existed: pre.exists, hadField: preHas, prior: preHas ? preData.raidDamageAllTime : null, planned: row.corrected, at: new Date().toISOString() });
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
                    if (out === 'changed' || out === 'gone') {
                        res.totalsSkippedChanged += 1;
                        row.applySkipped = out;
                        log.write({ kind: 'total_result', seq: id, uid: row.uid, status: out });
                        continue;
                    }
                    log.write({ kind: 'total', seq: id, uid: row.uid, prior: out.prior, written: row.corrected, status: 'written' });
                    res.totalsWritten += 1;
                } catch (e) {
                    res.errors += 1;
                    try { log.write({ kind: 'total_result', seq: id, uid: row.uid, status: 'error' }); } catch (e2) { /* log closed */ }
                    continue;
                }
            }
            if (!row.missing.length) continue;
            // Re-check reward blocks before granting. Totals above are still corrected.
            // Checked again right before each badge grant below.
            const blockReason = await checkBlocked(db, rewardBlocked, row.uid);
            if (blockReason) {
                res.badgesSkippedBlocked += row.missing.length;
                res.badgeResults['skipped_' + blockReason] = (res.badgeResults['skipped_' + blockReason] || 0) + row.missing.length;
                continue;
            }
            let stopped = '';
            for (let bi = 0; bi < row.missing.length; bi += 1) {
                const badgeId = row.missing[bi];
                // Re-run the block check right before EACH grant; fail closed.
                const again = stopped || await checkBlocked(db, rewardBlocked, row.uid);
                if (again) {
                    stopped = again;
                    const left = row.missing.length - bi;
                    res.badgesSkippedBlocked += left;
                    res.badgeResults['skipped_' + again] = (res.badgeResults['skipped_' + again] || 0) + left;
                    break;
                }
                const id = ++seq;
                try {
                    const before = await readBadgeState(db, row.uid, badgeId);
                    log.write({ kind: 'badge_pre', seq: id, uid: row.uid, badgeId: badgeId, before: before, at: new Date().toISOString() });
                    const r = await awardBadge(db, admin, row.uid, badgeId, { source: SOURCE, backfill: true });
                    const key = r && r.granted ? 'granted' : ((r && r.reason) || 'unknown');
                    res.badgeResults[key] = (res.badgeResults[key] || 0) + 1;
                    const after = await readBadgeState(db, row.uid, badgeId);
                    if (r && r.granted) {
                        res.badgesGranted += 1;
                        res.xpGranted += Number(r.xp) || 0;
                        if (r.favor) res.favorGranted += 1;
                    }
                    log.write({ kind: r && r.granted ? 'badge' : 'badge_result', seq: id, uid: row.uid, badgeId: badgeId, status: key,
                        xp: r && r.granted ? (Number(r.xp) || 0) : 0, favor: !!(r && r.granted && r.favor), favorPoints: r && r.granted && r.favor ? 1 : 0,
                        before: before, after: after });
                } catch (e) {
                    res.errors += 1;
                    try { log.write({ kind: 'badge_result', seq: id, uid: row.uid, badgeId: badgeId, status: 'error' }); } catch (e2) { /* ignore */ }
                }
            }
        }
    } finally {
        log.close();
    }
    return res;
}

// Pure. Work out which totals to restore and list granted badges for review.
function planRollback(lines) {
    const pre = {};
    const done = {};
    const badgePre = {};
    const badges = [];
    const badgeDone = {};
    lines.forEach(function (l) {
        if (l.kind === 'total_pre') pre[l.seq] = l;
        else if (l.kind === 'total') done[l.seq] = l;
        else if (l.kind === 'total_result') done[l.seq] = l;
        else if (l.kind === 'badge_pre') badgePre[l.seq] = l;
        else if (l.kind === 'badge' || l.kind === 'badge_result') {
            // awardBadge can throw after it committed: an 'error' result does not
            // prove the grant failed, so it stays unknown for review.
            if (!(l.kind === 'badge_result' && l.status === 'error')) badgeDone[l.seq] = l;
            if (l.kind === 'badge') badges.push(l);
        }
    });
    const totals = [];
    // Old-format files (no seq) logged only committed totals.
    lines.forEach(function (l) {
        if (l.kind === 'total' && l.seq === undefined) totals.push({ uid: l.uid, prior: l.prior, written: l.written, unconfirmed: false });
    });
    Object.keys(pre).forEach(function (k) {
        const p = pre[k];
        const d = done[k];
        if (d && d.kind === 'total_result') return; // skipped or errored before commit
        if (d && d.kind === 'total') { totals.push({ uid: d.uid, prior: d.prior, written: d.written, unconfirmed: false }); return; }
        // No result line: crashed between pre-image and result. Restore only if the
        // current value equals the planned value.
        totals.push({ uid: p.uid, prior: p.hadField ? p.prior : null, written: p.planned, unconfirmed: true });
    });
    // Badge pre-images with no result: grant outcome unknown, list for review.
    const unknown = [];
    Object.keys(badgePre).forEach(function (k) { if (!badgeDone[k]) unknown.push(badgePre[k]); });
    return { totals: totals, badges: badges, unknownBadges: unknown };
}

function reviewList(badges, unknown) {
    const out = [];
    badges.forEach(function (b) {
        const bx = b.before && b.before.xpFields ? b.before.xpFields.points : null;
        const ax = b.after && b.after.xpFields ? b.after.xpFields.points : null;
        const bf = b.before ? b.before.userFavorPoints : null;
        const af = b.after ? b.after.userFavorPoints : null;
        out.push({ user: mask(b.uid), badgeId: b.badgeId, xp: Number(b.xp) || 0, favor: b.favor ? 1 : 0,
            pointsBefore: bx, pointsAfter: ax, favorPointsBefore: bf, favorPointsAfter: af });
    });
    (unknown || []).forEach(function (b) {
        out.push({ user: mask(b.uid), badgeId: b.badgeId, status: 'unknown (no result line or grant errored; check badge_awards)' });
    });
    return out;
}

async function rollback(db, file, apply) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
    const plan = planRollback(lines);
    const res = { totalsInFile: plan.totals.length, restored: 0, wouldRestore: 0, skippedChangedSince: 0, unconfirmedNotWritten: 0,
        badgesGrantedNotRemoved: plan.badges.length, badgeXpGranted: 0, badgeFavorGranted: 0, badgeOutcomesUnknown: plan.unknownBadges.length };
    plan.badges.forEach(function (b) { res.badgeXpGranted += Number(b.xp) || 0; if (b.favor) res.badgeFavorGranted += 1; });
    for (const t of plan.totals) {
        const ref = db.collection('users').doc(t.uid);
        const outcome = await db.runTransaction(async function (tx) {
            const snap = await tx.get(ref);
            if (!snap.exists) return 'skip';
            const data = snap.data() || {};
            const now = Number(data.raidDamageAllTime) || 0;
            if (Math.abs(now - Number(t.written)) > EPS) return t.unconfirmed ? 'notwritten' : 'skip';
            if (t.prior !== null && Math.abs(now - Number(t.prior)) <= EPS && t.unconfirmed) return 'notwritten';
            if (apply) {
                if (t.prior === null) tx.update(ref, { raidDamageAllTime: require('firebase-admin/firestore').FieldValue.delete() });
                else tx.update(ref, { raidDamageAllTime: t.prior });
            }
            return 'ok';
        });
        if (outcome === 'ok') { if (apply) res.restored += 1; else res.wouldRestore += 1; }
        else if (outcome === 'notwritten') res.unconfirmedNotWritten += 1;
        else res.skippedChangedSince += 1;
    }
    res.reviewGrantedBadges = reviewList(plan.badges, plan.unknownBadges);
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
    if (args.rollbackDir && !privatePath(args.rollbackDir)) {
        console.error('Refusing --rollback-dir outside /workspace/private/.');
        process.exit(2);
    }
    if (args.rollbackMode && args.rollbackFile && !privatePath(args.rollbackFile)) {
        console.error('Refusing --rollback file outside /workspace/private/.');
        process.exit(2);
    }
    for (const f of [args.report, args.rows]) {
        if (f && !privatePath(f)) {
            console.error('Refusing --report/--rows outside /workspace/private/.');
            process.exit(2);
        }
    }
    if (!args.rollbackMode) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const tag = args.apply ? 'apply' : 'dryrun';
        if (!args.report) args.report = path.join(DEFAULT_OUT_DIR, tag + '-raid-alltime-' + stamp + '.json');
        if (!args.rows) args.rows = path.join(DEFAULT_OUT_DIR, tag + '-raid-alltime-' + stamp + '-rows.md');
        fs.mkdirSync(DEFAULT_OUT_DIR, { recursive: true });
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
    if (args.report) { writePrivateFile(args.report, text + '\n'); console.error('report: ' + args.report); }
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
        writePrivateFile(args.rows, lines.join('\n') + '\n');
        console.error('rows: ' + args.rows);
    }
}

module.exports = { buildPlan: buildPlan, summarize: summarize, participantIsRaw: participantIsRaw, parseServiceAccount: parseServiceAccount, RAID_BADGES: RAID_BADGES,
    privatePath: privatePath, writePrivateFile: writePrivateFile, checkBlocked: checkBlocked, extraBlockReason: extraBlockReason, applyPlan: applyPlan, planRollback: planRollback, reviewList: reviewList, rollback: rollback, readBadgeState: readBadgeState };

if (require.main === module) {
    main().then(function () { process.exit(0); }).catch(function (e) { console.error('ERROR', e && e.message); process.exit(1); });
}
