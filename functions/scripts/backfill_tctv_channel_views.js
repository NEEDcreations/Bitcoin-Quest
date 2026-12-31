#!/usr/bin/env node
'use strict';

// One-off backfill for Timechain TV per-channel view counts
// (tctv_stats/channel_views). DRY RUN BY DEFAULT.
//
// tctvRecordTune() writes one tctv_view_days doc per viewer, channel and UTC
// day (id {YYYYMMDD}_{viewerId}_{station}) since Oct 22, 2026. The minute job
// folded those into one global total and deleted the docs after 3 days, so
// the per-channel history only survives in the daily Firestore exports.
//
// This script unions tctv_view_days from every daily export under
// gs://bitcoin-education-archive-backups/YYYY-MM-DD/ with the live
// tctv_view_days docs, dedupes by doc id, validates each doc the same way the
// minute job does, and counts per channel.
//
// Cross-check: tctv_stats/views started at a 2,000 baseline, so the summed
// per-channel count should equal views - 2000.
//
// Usage (from functions/):
//   node scripts/backfill_tctv_channel_views.js [--exports-dir DIR] [--no-download] [--project ID]
//   node scripts/backfill_tctv_channel_views.js --apply --confirm-phil-ok ...
//
// --apply also needs --confirm-phil-ok. It saves a pre-image of
// tctv_stats/channel_views to a local JSON file first, then writes:
//   counts[s]    = backfilled[s] + live adds already made after the cutoff
//   backfilled   = per-channel counts from history
//   backfilledThroughMs = scan start (the minute job skips tunes at or before it)
//   backfilledThrough   = ISO string of the same moment
//   total, updatedAt
// Downloads go to a temp dir and are deleted at the end.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const lib = require('../tctv-presence-lib');
const reader = require('./lib/firestore_export_reader');

const BUCKET = 'gs://bitcoin-education-archive-backups';
const VIEWS_BASELINE = 2000;
const DOC_PATH = 'tctv_stats/channel_views';

function parseArgs(argv) {
    const out = { apply: false, confirm: false, exportsDir: null, noDownload: false, project: 'bitcoin-education-archive', backupDir: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--apply') out.apply = true;
        else if (a === '--confirm-phil-ok') out.confirm = true;
        else if (a === '--exports-dir') out.exportsDir = argv[++i];
        else if (a === '--no-download') out.noDownload = true;
        else if (a === '--project') out.project = argv[++i];
        else if (a === '--backup-dir') out.backupDir = argv[++i];
        else throw new Error('Unknown argument ' + a);
    }
    return out;
}

function gsEnv() {
    // Daily exports are readable by the backup reader account.
    return Object.assign({}, process.env, { CLOUDSDK_CORE_ACCOUNT: process.env.BACKUP_GS_ACCOUNT || 'bq-backup-reader@bitcoin-education-archive.iam.gserviceaccount.com' });
}

function gsTool() {
    const candidates = ['gsutil', '/home/box/google-cloud-sdk/bin/gsutil'];
    for (const c of candidates) {
        try { execFileSync(c, ['version'], { stdio: 'ignore', env: gsEnv() }); return c; } catch (e) { /* next */ }
    }
    throw new Error('gsutil not found');
}

function listExportDays(gs) {
    const out = execFileSync(gs, ['ls', BUCKET + '/'], { encoding: 'utf8', env: gsEnv() });
    return out.split('\n').map(s => s.trim()).filter(s => /\/\d{4}-\d{2}-\d{2}\/$/.test(s))
        .map(s => s.replace(/\/$/, '').split('/').pop()).sort();
}

function findKindsDir(dayDir) {
    const direct = path.join(dayDir, 'all_namespaces', 'all_kinds');
    if (fs.existsSync(direct)) return direct;
    // exports-dir may point straight at a day or contain day folders
    return null;
}

// Adds valid docs to the map keyed by doc id. Returns counts of skipped docs.
function collectFromExport(kindsDir, seen, skipped) {
    for (const ent of reader.iterExport(kindsDir, new Set(['tctv_view_days']))) {
        if (ent.path.length !== 1) continue;
        const id = ent.path[0].name;
        addDoc(id, ent.props, seen, skipped);
    }
}

function tsMs(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    return null;
}

function addDoc(id, props, seen, skipped) {
    if (seen.has(id)) return;
    const data = Object.assign({}, props || {});
    // The minute job skips counted docs; history is counted docs, so ignore that flag here.
    delete data.counted;
    data.ts = tsMs(data.ts);
    if (!lib.validViewDoc(data, id, null)) { skipped.invalid++; return; }
    seen.set(id, data.station);
}

function tally(seen) {
    const counts = {};
    lib.TCTV_STATIONS.forEach(s => { counts[s] = 0; });
    for (const station of seen.values()) counts[station] = (counts[station] || 0) + 1;
    return counts;
}

function sum(counts) {
    return Object.keys(counts).reduce((a, k) => a + (Number(counts[k]) || 0), 0);
}

// Pure merge used by --apply and by tests.
// existing: current channel_views doc (or null). backfilled: history counts.
function mergeApply(existing, backfilled, cutoffMs) {
    const prev = existing || {};
    const prevCounts = prev.counts && typeof prev.counts === 'object' ? prev.counts : {};
    const prevBackfilled = prev.backfilled && typeof prev.backfilled === 'object' ? prev.backfilled : {};
    const counts = {};
    const stations = new Set([].concat(lib.TCTV_STATIONS, Object.keys(prevCounts), Object.keys(backfilled)));
    stations.forEach(s => {
        // Live adds already recorded = what the doc holds minus the previous backfill.
        const liveAdds = Math.max(0, (Number(prevCounts[s]) || 0) - (Number(prevBackfilled[s]) || 0));
        counts[s] = (Number(backfilled[s]) || 0) + liveAdds;
    });
    return {
        counts,
        backfilled: Object.assign({}, backfilled),
        backfilledThroughMs: cutoffMs,
        backfilledThrough: new Date(cutoffMs).toISOString(),
        total: sum(counts),
    };
}


function accessToken() {
    if (process.env.FIRESTORE_ACCESS_TOKEN) return process.env.FIRESTORE_ACCESS_TOKEN.trim();
    const account = process.env.FIRESTORE_GCLOUD_ACCOUNT || 'rufus2-deploy@bitcoin-education-archive.iam.gserviceaccount.com';
    const gcloud = fs.existsSync('/home/box/google-cloud-sdk/bin/gcloud') ? '/home/box/google-cloud-sdk/bin/gcloud' : 'gcloud';
    return execFileSync(gcloud, ['auth', 'print-access-token', '--account=' + account], { encoding: 'utf8' }).trim();
}

function fromRestValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return v.stringValue;
    if ('booleanValue' in v) return !!v.booleanValue;
    if ('timestampValue' in v) return Date.parse(v.timestampValue);
    if ('nullValue' in v) return null;
    if ('mapValue' in v) {
        const o = {};
        const f = (v.mapValue && v.mapValue.fields) || {};
        Object.keys(f).forEach(k => { o[k] = fromRestValue(f[k]); });
        return o;
    }
    if ('arrayValue' in v) return ((v.arrayValue && v.arrayValue.values) || []).map(fromRestValue);
    return null;
}

function fromRestDoc(doc) {
    const o = {};
    const f = (doc && doc.fields) || {};
    Object.keys(f).forEach(k => { o[k] = fromRestValue(f[k]); });
    return o;
}

function toRestValue(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (v instanceof Date) return { timestampValue: v.toISOString() };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(toRestValue) } };
    const fields = {};
    Object.keys(v).forEach(k => { fields[k] = toRestValue(v[k]); });
    return { mapValue: { fields } };
}

async function restGet(project, docPath, token) {
    const url = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/' + docPath;
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('GET ' + docPath + ' failed: HTTP ' + res.status);
    return res.json();
}

async function readLive(project) {
    const token = accessToken();
    const viewDays = [];
    let pageToken = '';
    do {
        const url = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/tctv_view_days?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
        const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
        if (!res.ok) throw new Error('list tctv_view_days failed: HTTP ' + res.status);
        const body = await res.json();
        (body.documents || []).forEach(d => viewDays.push({ id: d.name.split('/').pop(), data: fromRestDoc(d) }));
        pageToken = body.nextPageToken || '';
    } while (pageToken);
    const views = await restGet(project, 'tctv_stats/views', token);
    const cv = await restGet(project, DOC_PATH, token);
    return {
        viewDays,
        viewsCount: views ? Number(fromRestDoc(views).count) : null,
        channelViews: cv ? fromRestDoc(cv) : null,
    };
}

// Only reached with --apply --confirm-phil-ok.
async function writeChannelViews(project, doc) {
    const token = accessToken();
    const fields = {};
    Object.keys(doc).forEach(k => { fields[k] = toRestValue(doc[k]); });
    const url = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/' + DOC_PATH;
    const res = await fetch(url, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
    if (!res.ok) throw new Error('write ' + DOC_PATH + ' failed: HTTP ' + res.status);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.apply && !args.confirm) {
        console.error('Refusing: --apply also needs --confirm-phil-ok. Nothing written.');
        process.exit(2);
    }
    const scanStartMs = Date.now();
    const seen = new Map();
    const skipped = { invalid: 0 };
    let tmp = null;
    const daysDone = [];
    try {
        let days = [];
        let root = args.exportsDir;
        if (!args.noDownload) {
            const gs = gsTool();
            days = listExportDays(gs);
            if (!root) { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tctv-views-exports-')); root = tmp; }
            for (const day of days) {
                const dayDir = path.join(root, day);
                if (!findKindsDir(dayDir)) {
                    fs.mkdirSync(dayDir, { recursive: true });
                    execFileSync(gs, ['-q', '-m', 'cp', '-r', BUCKET + '/' + day, root], { stdio: 'ignore', env: gsEnv() });
                }
                const kinds = findKindsDir(dayDir);
                if (!kinds) { console.warn('missing export for ' + day); continue; }
                collectFromExport(kinds, seen, skipped);
                daysDone.push(day);
                if (tmp) fs.rmSync(dayDir, { recursive: true, force: true });
            }
        } else if (root) {
            days = fs.readdirSync(root).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
            for (const day of days) {
                const kinds = findKindsDir(path.join(root, day));
                if (!kinds) continue;
                collectFromExport(kinds, seen, skipped);
                daysDone.push(day);
            }
        }
        const fromExports = seen.size;

        // Live docs (read-only), through the Firestore REST API.
        // Cutoff = just before the live read. Every tune at or before it is
        // either in an export, in the live docs, or already deleted after
        // being counted. A live doc written after the cutoff that the minute
        // job has not counted yet is left out here; the job adds it later.
        const cutoffMs = Date.now();
        const live = await readLive(args.project);
        let deferred = 0;
        live.viewDays.forEach(d => {
            const ts = tsMs(d.data && d.data.ts);
            const counted = !!(d.data && d.data.counted === true);
            if (!counted && typeof ts === 'number' && ts > cutoffMs) { deferred++; return; }
            addDoc(d.id, d.data, seen, skipped);
        });
        const viewsCount = live.viewsCount;
        const existing = live.channelViews;

        const counts = tally(seen);
        const total = sum(counts);
        const expected = viewsCount == null ? null : viewsCount - VIEWS_BASELINE;
        console.log('Exports read: ' + daysDone.length + (daysDone.length ? ' (' + daysDone[0] + ' .. ' + daysDone[daysDone.length - 1] + ')' : ''));
        console.log('Unique tune docs: ' + seen.size + ' (from exports ' + fromExports + ', live docs ' + live.viewDays.length + ', deferred to minute job ' + deferred + '), invalid skipped ' + skipped.invalid);
        Object.keys(counts).sort((a, b) => counts[b] - counts[a]).forEach(s => console.log('  ' + s.padEnd(24) + counts[s]));
        console.log('Per-channel total: ' + total);
        console.log('tctv_stats/views: ' + viewsCount + ' -> views - ' + VIEWS_BASELINE + ' = ' + expected + (expected === total ? '  MATCH' : '  MISMATCH (diff ' + (total - expected) + ')'));
        console.log('Current ' + DOC_PATH + ': ' + (existing ? JSON.stringify({ total: existing.total, backfilledThrough: existing.backfilledThrough || null }) : '(missing)'));

        const next = mergeApply(existing, counts, cutoffMs);
        if (!args.apply) {
            console.log('DRY RUN: nothing written. Would write ' + DOC_PATH + ' total ' + next.total + '.');
            return;
        }
        const backupDir = args.backupDir || path.join(os.homedir(), 'tctv-channel-views-backups');
        fs.mkdirSync(backupDir, { recursive: true });
        const backupFile = path.join(backupDir, 'channel_views-preimage-' + new Date(scanStartMs).toISOString().replace(/[:.]/g, '-') + '.json');
        fs.writeFileSync(backupFile, JSON.stringify({ path: DOC_PATH, exists: existingSnap.exists, data: existing, savedAt: new Date().toISOString() }, null, 2));
        console.log('Pre-image saved: ' + backupFile);
        next.updatedAt = new Date();
        await writeChannelViews(args.project, next);
        console.log('Wrote ' + DOC_PATH + ' total ' + next.total);
    } finally {
        if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    }
}

module.exports = { addDoc, tally, sum, mergeApply, parseArgs, fromRestDoc, toRestValue, VIEWS_BASELINE };

if (require.main === module) {
    main().then(() => process.exit(0)).catch(err => { console.error(err && err.stack || err); process.exit(1); });
}
