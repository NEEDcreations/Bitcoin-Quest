#!/usr/bin/env node
'use strict';

// Behavioral checks for the nightly R2 copy and the weekly offline vault copy.
// The workflows shell out to gcloud and curl; these tests run the same scripts
// with stubs so a bad date, a late export, a prefix collision, or a 403 cannot
// quietly overwrite or skip a backup.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const r2Yaml = fs.readFileSync(path.join(root, '.github/workflows/r2-nightly-backup.yml'), 'utf8');
const vaultYaml = fs.readFileSync(path.join(root, '.github/workflows/vault-weekly-backup.yml'), 'utf8');

const SRC_BUCKET = 'bitcoin-education-archive-backups';
const VAULT_BUCKET = 'bitcoin-education-archive-offline-vault';
const R2_BUCKET = 'bq-user-backups';
const TOKEN = 'cf-token-not-real';

function extractRun(yaml, stepName) {
    const lines = yaml.split('\n');
    const header = '- name: ' + stepName;
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].indexOf(header) !== -1) {
            start = i;
            break;
        }
    }
    if (start < 0) throw new Error('missing step ' + stepName);
    let runAt = -1;
    for (let i = start + 1; i < lines.length; i++) {
        if (/^\s+- name:/.test(lines[i])) break;
        if (/^\s+run:\s*\|\s*$/.test(lines[i])) {
            runAt = i;
            break;
        }
    }
    if (runAt < 0) throw new Error('missing run block for ' + stepName);
    const runIndent = lines[runAt].match(/^\s*/)[0].length;
    const body = [];
    for (let i = runAt + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === '') {
            body.push('');
            continue;
        }
        const indent = line.match(/^\s*/)[0].length;
        if (indent <= runIndent) break;
        body.push(line.slice(runIndent + 2));
    }
    const script = body.join('\n').replace(
        /\$\{\{ steps\.d\.outputs\.date \}\}/g,
        '$RESOLVED_DATE'
    );
    if (!script.trim()) throw new Error('empty run block for ' + stepName);
    return script;
}

const r2Resolve = extractRun(r2Yaml, 'Resolve export date');
const r2Skip = extractRun(r2Yaml, 'Skip if already in R2');
const r2Download = extractRun(r2Yaml, 'Download export');
const r2Encrypt = extractRun(r2Yaml, 'Tar and encrypt (AES-256 zip)');
const r2Upload = extractRun(r2Yaml, 'Upload to R2');
const vaultResolve = extractRun(vaultYaml, 'Resolve export date');
const vaultSkip = extractRun(vaultYaml, 'Skip if already in vault');
const vaultCopy = extractRun(vaultYaml, 'Copy export to vault');

const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-backup-stubs-'));
const gcloudStub = path.join(stubDir, 'gcloud');
const curlStub = path.join(stubDir, 'curl');

fs.writeFileSync(gcloudStub, [
    '#!/bin/bash',
    'printf \'%s\\n\' "$*" >> "${CALL_LOG:-/dev/null}"',
    'url=""',
    'dest=""',
    'args=("$@")',
    'for i in "${!args[@]}"; do',
    '  case "${args[$i]}" in',
    '    gs://*)',
    '      if [ -z "$url" ]; then url="${args[$i]}"; else dest="${args[$i]}"; fi',
    '      ;;',
    '  esac',
    'done',
    'if [ -z "$dest" ] && [ -n "$url" ]; then',
    '  for i in "${!args[@]}"; do',
    '    if [ "${args[$i]}" = "$url" ]; then dest="${args[$((i+1))]:-}"; break; fi',
    '  done',
    'fi',
    'day=$(printf \'%s\\n\' "$url" | sed -n \'s#.*/\\([0-9]\\{4\\}-[0-9]\\{2\\}-[0-9]\\{2\\}\\)/[^/]*$#\\1#p\')',
    'if [ -z "$day" ]; then',
    '  day=$(printf \'%s\\n\' "$url" | sed -n \'s#.*/\\([0-9]\\{4\\}-[0-9]\\{2\\}-[0-9]\\{2\\}\\)$#\\1#p\')',
    'fi',
    'if [ "$1" = "storage" ] && [ "$2" = "cp" ]; then',
    '  if [ "${CP_NO_MARK:-}" != "1" ] && [ -n "$day" ]; then printf \'%s\\n\' "$day" > "$STATE_DIR/copied"; fi',
    '  if [ "$dest" = "." ] && [ -n "$day" ]; then',
    '    mkdir -p "$day"',
    '    i=1',
    '    while [ "$i" -le "${CP_FILES:-11}" ]; do : > "$day/f$i"; i=$((i+1)); done',
    '  fi',
    '  exit 0',
    'fi',
    'if [ "$1" = "storage" ] && [ "$2" = "ls" ] && [ "$3" = "-r" ]; then',
    '  printf \'gs://vault/%s/a\\ngs://vault/%s/b\\n\' "$day" "$day"',
    '  exit 0',
    'fi',
    'if [ -z "$day" ]; then',
    '  if [ "${LIST_EXIT:-0}" != "0" ]; then',
    '    printf \'%s\\n\' "${LIST_ERR:-AccessDeniedException: 403}" >&2',
    '    exit "$LIST_EXIT"',
    '  fi',
    '  IFS=\',\' read -ra days <<< "${LIST_DAYS:-}"',
    '  for d in "${days[@]}"; do',
    '    [ -n "$d" ] || continue',
    '    printf \'gs://bitcoin-education-archive-backups/%s/\\n\' "$d"',
    '  done',
    '  printf \'%s\\n\' \'gs://bitcoin-education-archive-backups/2026-12-09\'',
    '  printf \'%s\\n\' \'gs://bitcoin-education-archive-backups/notes/\'',
    '  exit 0',
    'fi',
    'if printf \'%s\' "$url" | grep -q "offline-vault"; then',
    '  copied=""',
    '  if [ -f "$STATE_DIR/copied" ]; then copied=$(cat "$STATE_DIR/copied"); fi',
    '  if [ "$copied" = "$day" ] || [ "${VAULT_HAS:-}" = "$day" ]; then printf \'%s\\n\' "$url"; exit 0; fi',
    '  if [ "${VAULT_DENY:-}" = "1" ]; then',
    '    printf \'%s\\n\' "${VAULT_DENY_MSG:-AccessDeniedException: 403 Forbidden}" >&2',
    '    exit 1',
    '  fi',
    '  printf \'%s\\n\' "ERROR: (gcloud.storage.ls) One or more URLs matched no objects." >&2',
    '  exit 1',
    'fi',
    'if [ "$day" = "${FAKE_TODAY:-}" ] && [ -n "${READY_ON_ATTEMPT:-}" ]; then',
    '  n=0',
    '  if [ -f "$ATTEMPT_FILE" ]; then n=$(cat "$ATTEMPT_FILE"); fi',
    '  n=$((n+1))',
    '  printf \'%s\\n\' "$n" > "$ATTEMPT_FILE"',
    '  if [ "$n" -lt "$READY_ON_ATTEMPT" ]; then echo "not ready" >&2; exit 1; fi',
    'fi',
    'ready=0',
    'IFS=\',\' read -ra ready_days <<< "${READY_DAYS:-}"',
    'for d in "${ready_days[@]}"; do',
    '  if [ "$d" = "$day" ]; then ready=1; fi',
    'done',
    'if [ "$ready" = "1" ]; then printf \'%s\\n\' "$url"; exit 0; fi',
    'echo "not found" >&2',
    'exit 1',
    ''
].join('\n'), { mode: 0o700 });

fs.writeFileSync(curlStub, [
    '#!/bin/bash',
    'redacted=$(printf \'%s\' "$*" | sed \'s/Bearer [^ ]*/Bearer REDACTED/g\')',
    'printf \'%s\\n\' "$redacted" >> "${CALL_LOG:-/dev/null}"',
    'put=0',
    'prev=""',
    'for a in "$@"; do',
    '  if [ "$prev" = "-X" ] && [ "$a" = "PUT" ]; then put=1; fi',
    '  prev="$a"',
    'done',
    'if [ "$put" = "1" ]; then printf \'%s\\n\' "${CURL_PUT_BODY:-}"',
    'else printf \'%s\\n\' "${CURL_BODY:-}"; fi',
    ''
].join('\n'), { mode: 0o700 });

const prelude = [
    'date() {',
    '  if [ "$1" = "-u" ] && [ "$2" = "+%F" ]; then printf "%s\\n" "$FAKE_TODAY"; return 0; fi',
    '  if [ "$1" = "-u" ] && [ "$2" = "-d" ] && [ "$3" = "yesterday" ] && [ "$4" = "+%F" ]; then printf "%s\\n" "$FAKE_YESTERDAY"; return 0; fi',
    '  echo "unexpected date: $*" >&2',
    '  return 97',
    '}',
    'sleep() { printf "%s\\n" "$1" >> "$SLEEP_LOG"; }',
    'gcloud() { bash "$GCLOUD_STUB" "$@"; }',
    'curl() { bash "$CURL_STUB" "$@"; }'
].join('\n');

function runStep(script, extra, prepare) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-backup-test-'));
    const ghOut = path.join(dir, 'github_output');
    fs.writeFileSync(ghOut, '');
    fs.writeFileSync(path.join(dir, 'sleep'), '');
    fs.writeFileSync(path.join(dir, 'calls'), '');
    if (prepare) prepare(dir);
    const env = Object.assign({
        PATH: process.env.PATH,
        HOME: process.env.HOME || '/tmp',
        TMPDIR: os.tmpdir(),
        BUCKET: SRC_BUCKET,
        R2_BUCKET: R2_BUCKET,
        SRC_BUCKET: SRC_BUCKET,
        VAULT_BUCKET: VAULT_BUCKET,
        GITHUB_OUTPUT: ghOut,
        SLEEP_LOG: path.join(dir, 'sleep'),
        CALL_LOG: path.join(dir, 'calls'),
        ATTEMPT_FILE: path.join(dir, 'attempt'),
        STATE_DIR: dir,
        GCLOUD_STUB: gcloudStub,
        CURL_STUB: curlStub,
        CF_TOKEN: TOKEN,
        CF_ACCOUNT: 'account-not-real'
    }, extra || {});
    const result = spawnSync('bash', ['-c', prelude + '\n' + script], {
        cwd: dir,
        env: env,
        encoding: 'utf8'
    });
    result.dir = dir;
    result.gh = fs.readFileSync(ghOut, 'utf8');
    result.sleeps = fs.readFileSync(path.join(dir, 'sleep'), 'utf8').split('\n').filter(Boolean);
    result.calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
    return result;
}

function finish(result) {
    fs.rmSync(result.dir, { recursive: true, force: true });
}

function blob(result) {
    return (result.stdout || '') + '\n' + (result.stderr || '') + '\n' + result.gh;
}

function assertNoToken(result) {
    assert.ok(!blob(result).includes(TOKEN), 'backup script echoed the R2 token');
    assert.ok(!result.calls.includes(TOKEN), 'curl log kept the R2 token');
}

let passed = 0;
let failed = 0;
function add(name, fn) {
    try {
        fn();
        console.log('✅ ' + name);
        passed++;
    } catch (e) {
        console.log('❌ ' + name + ': ' + (e && e.message ? e.message : e));
        failed++;
    }
}

add('workflow gates stay copy-only and do not check out the repo', function () {
    assert.strictEqual(r2Resolve.split('\n')[0], 'set +x');
    assert.ok(r2Resolve.includes('sleep 600'));
    assert.ok(!r2Yaml.includes('actions/checkout'));
    assert.ok(!vaultYaml.includes('actions/checkout'));
    assert.ok(r2Yaml.includes('cancel-in-progress: false'));
    assert.ok(vaultYaml.includes('cancel-in-progress: false'));
    assert.ok(r2Yaml.includes('BUCKET: ' + SRC_BUCKET));
    assert.ok(r2Yaml.includes('R2_BUCKET: ' + R2_BUCKET));
    assert.ok(vaultYaml.includes('SRC_BUCKET: ' + SRC_BUCKET));
    assert.ok(vaultYaml.includes('VAULT_BUCKET: ' + VAULT_BUCKET));
    ['Download export', 'Tar and encrypt (AES-256 zip)', 'Upload to R2'].forEach(function (name) {
        const at = r2Yaml.indexOf('- name: ' + name);
        assert.ok(at !== -1, name);
        assert.ok(r2Yaml.slice(at, at + 220).includes("if: steps.r2.outputs.skip != 'true'"), name + ' must skip when R2 already has the zip');
    });
    const copyAt = vaultYaml.indexOf('- name: Copy export to vault');
    assert.ok(vaultYaml.slice(copyAt, copyAt + 220).includes("if: steps.vault.outputs.skip != 'true'"));
    assert.ok(r2Encrypt.includes('assert len(pw) >= 20'));
    assert.ok(r2Encrypt.includes('assert z.testzip() is None'));
    assert.ok(r2Encrypt.includes('rm -rf "$D" "bq-firestore-$D.tar.gz"'));
    assert.ok(vaultCopy.includes('Do not use rsync'));
    assert.ok(!vaultCopy.split('\n').some(function (line) {
        return /^\s*(rsync|gcloud\s+storage\s+rsync)\b/.test(line);
    }));
    assert.ok(!vaultCopy.includes('--delete'));
    assert.ok(!vaultCopy.includes('storage rm'));
});

add('scheduled R2 copy uses today when the export is already complete', function () {
    const result = runStep(r2Resolve, {
        FAKE_TODAY: '2026-12-06',
        FAKE_YESTERDAY: '2026-12-05',
        READY_DAYS: '2026-12-06'
    });
    try {
        assert.strictEqual(result.status, 0, blob(result));
        assert.strictEqual(result.gh, 'date=2026-12-06\n');
        assert.deepStrictEqual(result.sleeps, []);
        assert.ok(!result.calls.includes('2026-12-05'));
        assertNoToken(result);
    } finally { finish(result); }
});

add('scheduled R2 copy waits out a late export, then takes today', function () {
    const result = runStep(r2Resolve, {
        FAKE_TODAY: '2026-12-06',
        FAKE_YESTERDAY: '2026-12-05',
        READY_DAYS: '2026-12-06',
        READY_ON_ATTEMPT: '3'
    });
    try {
        assert.strictEqual(result.status, 0, blob(result));
        assert.strictEqual(result.gh, 'date=2026-12-06\n');
        assert.deepStrictEqual(result.sleeps, ['600', '600']);
        assert.ok(result.stdout.includes('attempt 3/6'));
        assertNoToken(result);
    } finally { finish(result); }
});

add('scheduled R2 copy falls back to yesterday only after today never appears', function () {
    const result = runStep(r2Resolve, {
        FAKE_TODAY: '2026-12-06',
        FAKE_YESTERDAY: '2026-12-05',
        READY_DAYS: '2026-12-05',
        READY_ON_ATTEMPT: '99'
    });
    try {
        assert.strictEqual(result.status, 0, blob(result));
        assert.strictEqual(result.gh, 'date=2026-12-05\n');
        assert.deepStrictEqual(result.sleeps, ['600', '600', '600', '600', '600']);
        assert.ok(result.stdout.includes('falling back to 2026-12-05'));
        assertNoToken(result);
    } finally { finish(result); }
});

add('scheduled R2 copy fails closed when neither today nor yesterday is complete', function () {
    const result = runStep(r2Resolve, {
        FAKE_TODAY: '2026-12-06',
        FAKE_YESTERDAY: '2026-12-05',
        READY_DAYS: '',
        READY_ON_ATTEMPT: '99'
    });
    try {
        assert.notStrictEqual(result.status, 0);
        assert.ok(blob(result).includes('No completed export for 2026-12-06 or 2026-12-05'));
        assert.ok(!result.gh.includes('date='));
        assertNoToken(result);
    } finally { finish(result); }
});

add('an explicit backfill date is shape-checked and does not fall back', function () {
    const bad = runStep(r2Resolve, { IN_DATE: '2026-12-3', READY_DAYS: '2026-12-03,2026-12-02' });
    try {
        assert.notStrictEqual(bad.status, 0);
        assert.ok(blob(bad).includes('bad date'));
        assert.strictEqual(bad.calls, '');
        assert.ok(!bad.gh.includes('date='));
    } finally { finish(bad); }

    const pwn = path.join(os.tmpdir(), 'bq-backup-pwn-' + process.pid);
    fs.rmSync(pwn, { force: true });
    const injected = runStep(r2Resolve, { IN_DATE: '$(touch ' + pwn + ')' });
    try {
        assert.notStrictEqual(injected.status, 0);
        assert.ok(blob(injected).includes('bad date'));
        assert.ok(!fs.existsSync(pwn));
        assert.strictEqual(injected.calls, '');
    } finally { finish(injected); }

    const slash = runStep(r2Resolve, { IN_DATE: '2026-12-03/../../../etc', READY_DAYS: '2026-12-03' });
    try {
        assert.notStrictEqual(slash.status, 0);
        assert.ok(blob(slash).includes('bad date'));
        assert.strictEqual(slash.calls, '');
    } finally { finish(slash); }

    const missing = runStep(r2Resolve, { IN_DATE: '2026-12-01', READY_DAYS: '2026-12-06' });
    try {
        assert.notStrictEqual(missing.status, 0);
        assert.ok(blob(missing).includes('No completed export for 2026-12-01'));
        assert.ok(!missing.gh.includes('date='));
        assert.deepStrictEqual(missing.sleeps, []);
    } finally { finish(missing); }

    const ok = runStep(r2Resolve, { IN_DATE: '2026-12-01', READY_DAYS: '2026-12-01,2026-12-06' });
    try {
        assert.strictEqual(ok.status, 0, blob(ok));
        assert.strictEqual(ok.gh, 'date=2026-12-01\n');
        assert.deepStrictEqual(ok.sleeps, []);
    } finally { finish(ok); }
});

add('R2 skip is an exact key match and a list failure does not continue', function () {
    const present = runStep(r2Skip, {
        RESOLVED_DATE: '2026-12-03',
        CURL_BODY: JSON.stringify({
            success: true,
            result: [
                { key: 'firestore/2026-12-03/bq-user-backup-2026-12-03.zip.partial' },
                { key: 'firestore/2026-12-03/bq-user-backup-2026-12-03.zip' }
            ]
        })
    });
    try {
        assert.strictEqual(present.status, 0, blob(present));
        assert.strictEqual(present.gh, 'skip=true\n');
        assert.ok(present.calls.includes('prefix=firestore/2026-12-03/bq-user-backup-2026-12-03.zip'));
        assert.ok(present.calls.includes('/accounts/account-not-real/r2/buckets/' + R2_BUCKET + '/objects'));
        assert.ok(!present.calls.includes('PUT'));
        assertNoToken(present);
    } finally { finish(present); }

    const neighbor = runStep(r2Skip, {
        RESOLVED_DATE: '2026-12-03',
        CURL_BODY: JSON.stringify({
            success: true,
            result: [{ key: 'firestore/2026-12-03/bq-user-backup-2026-12-03.zip.extra' }]
        })
    });
    try {
        assert.strictEqual(neighbor.status, 0, blob(neighbor));
        assert.strictEqual(neighbor.gh, 'skip=false\n');
        assert.ok(neighbor.stdout.includes('does not yet have'));
    } finally { finish(neighbor); }

    const empty = runStep(r2Skip, {
        RESOLVED_DATE: '2026-12-03',
        CURL_BODY: JSON.stringify({ success: true })
    });
    try {
        assert.strictEqual(empty.status, 0, blob(empty));
        assert.strictEqual(empty.gh, 'skip=false\n');
    } finally { finish(empty); }

    const denied = runStep(r2Skip, {
        RESOLVED_DATE: '2026-12-03',
        CURL_BODY: JSON.stringify({ success: false, errors: [{ message: 'nope' }] })
    });
    try {
        assert.notStrictEqual(denied.status, 0);
        assert.ok(blob(denied).includes('R2 list failed'));
        assert.ok(!denied.gh.includes('skip='));
        assertNoToken(denied);
    } finally { finish(denied); }

    const junk = runStep(r2Skip, { RESOLVED_DATE: '2026-12-03', CURL_BODY: '{' });
    try {
        assert.notStrictEqual(junk.status, 0);
        assert.ok(blob(junk).includes('R2 list failed'));
        assert.ok(!junk.gh.includes('skip='));
    } finally { finish(junk); }
});

add('download refuses a missing export and an export of 10 files or fewer', function () {
    const missing = runStep(r2Download, { RESOLVED_DATE: '2026-12-03', READY_DAYS: '' });
    try {
        assert.notStrictEqual(missing.status, 0);
        assert.ok(blob(missing).includes('No completed export for 2026-12-03'));
        assert.ok(!missing.calls.includes(' cp '));
    } finally { finish(missing); }

    const short = runStep(r2Download, { RESOLVED_DATE: '2026-12-03', READY_DAYS: '2026-12-03', CP_FILES: '10' });
    try {
        assert.notStrictEqual(short.status, 0);
        assert.ok(/incomplete/.test(blob(short)));
        assert.ok(!/files=\s*11\b/.test(short.stdout));
    } finally { finish(short); }

    const ok = runStep(r2Download, { RESOLVED_DATE: '2026-12-03', READY_DAYS: '2026-12-03', CP_FILES: '11' });
    try {
        assert.strictEqual(ok.status, 0, blob(ok));
        assert.ok(/files=\s*11\b/.test(ok.stdout), ok.stdout);
    } finally { finish(ok); }
});

add('upload fails closed on an R2 error or a size mismatch and does not print the token', function () {
    function prep(dir) {
        fs.mkdirSync(path.join(dir, 'work'));
        fs.writeFileSync(path.join(dir, 'work', 'bq-user-backup-2026-12-03.zip'), 'zip-bytes');
    }
    const ok = runStep(r2Upload, {
        RESOLVED_DATE: '2026-12-03',
        CURL_PUT_BODY: JSON.stringify({ success: true, result: { size: 9 } })
    }, prep);
    try {
        assert.strictEqual(ok.status, 0, blob(ok));
        assert.ok(ok.stdout.includes('uploaded firestore/2026-12-03/bq-user-backup-2026-12-03.zip size=9'));
        assert.ok(ok.calls.includes('PUT'));
        assert.ok(ok.calls.includes('firestore%2F2026-12-03%2Fbq-user-backup-2026-12-03.zip'));
        assertNoToken(ok);
    } finally { finish(ok); }

    const mismatch = runStep(r2Upload, {
        RESOLVED_DATE: '2026-12-03',
        CURL_PUT_BODY: JSON.stringify({ success: true, result: { size: 8 } })
    }, prep);
    try {
        assert.notStrictEqual(mismatch.status, 0);
        assert.ok(blob(mismatch).includes('size mismatch'));
        assertNoToken(mismatch);
    } finally { finish(mismatch); }

    const denied = runStep(r2Upload, {
        RESOLVED_DATE: '2026-12-03',
        CURL_PUT_BODY: JSON.stringify({ success: false, errors: [{ message: 'denied' }] })
    }, prep);
    try {
        assert.notStrictEqual(denied.status, 0);
        assert.ok(blob(denied).includes('R2 upload failed'));
        assertNoToken(denied);
    } finally { finish(denied); }
});

add('weekly vault picks the newest completed date and ignores non-date names', function () {
    const newest = runStep(vaultResolve, {
        LIST_DAYS: '2026-12-01,2026-12-05,2026-12-04',
        READY_DAYS: '2026-12-09,2026-12-04,2026-12-01'
    });
    try {
        assert.strictEqual(newest.status, 0, blob(newest));
        assert.strictEqual(newest.gh, 'date=2026-12-04\n');
        assert.ok(newest.stdout.includes('Newest completed export is 2026-12-04'));
    } finally { finish(newest); }

    const none = runStep(vaultResolve, { LIST_DAYS: '2026-12-05,2026-12-04', READY_DAYS: '' });
    try {
        assert.notStrictEqual(none.status, 0);
        assert.ok(blob(none).includes('No completed export found'));
        assert.ok(!none.gh.includes('date='));
    } finally { finish(none); }

    const denied = runStep(vaultResolve, { LIST_EXIT: '1', LIST_ERR: 'AccessDeniedException: 403 Forbidden', READY_DAYS: '2026-12-04' });
    try {
        assert.notStrictEqual(denied.status, 0);
        assert.ok(!denied.gh.includes('date='));
    } finally { finish(denied); }

    const explicit = runStep(vaultResolve, {
        IN_DATE: '2026-12-01',
        LIST_DAYS: '2026-12-06',
        READY_DAYS: '2026-12-01,2026-12-06'
    });
    try {
        assert.strictEqual(explicit.status, 0, blob(explicit));
        assert.strictEqual(explicit.gh, 'date=2026-12-01\n');
        assert.ok(!explicit.calls.includes('storage ls gs://' + SRC_BUCKET + '/\n') && !explicit.calls.includes('storage ls gs://' + SRC_BUCKET + '/ '));
    } finally { finish(explicit); }

    const explicitMissing = runStep(vaultResolve, { IN_DATE: '2026-12-02', READY_DAYS: '2026-12-04' });
    try {
        assert.notStrictEqual(explicitMissing.status, 0);
        assert.ok(blob(explicitMissing).includes('No completed export for 2026-12-02'));
        assert.ok(!explicitMissing.gh.includes('date='));
    } finally { finish(explicitMissing); }
});

add('vault skip treats 403 as a hard stop and a missing object as copy-needed', function () {
    const has = runStep(vaultSkip, { RESOLVED_DATE: '2026-12-04', VAULT_HAS: '2026-12-04' });
    try {
        assert.strictEqual(has.status, 0, blob(has));
        assert.strictEqual(has.gh, 'skip=true\n');
        assert.ok(has.stdout.includes('skipping to avoid overwrite'));
        assert.ok(!has.calls.includes(' cp '));
    } finally { finish(has); }

    const missing = runStep(vaultSkip, { RESOLVED_DATE: '2026-12-04' });
    try {
        assert.strictEqual(missing.status, 0, blob(missing));
        assert.strictEqual(missing.gh, 'skip=false\n');
        assert.ok(missing.stdout.includes('does not yet have'));
    } finally { finish(missing); }

    const forbidden = runStep(vaultSkip, {
        RESOLVED_DATE: '2026-12-04',
        VAULT_DENY: '1',
        VAULT_DENY_MSG: 'access DENIED by policy'
    });
    try {
        assert.notStrictEqual(forbidden.status, 0);
        assert.ok(blob(forbidden).includes('No permission to list the vault bucket'));
        assert.ok(!forbidden.gh.includes('skip='));
    } finally { finish(forbidden); }
});

add('vault copy is one recursive cp and fails if the metadata object did not land', function () {
    const ok = runStep(vaultCopy, { RESOLVED_DATE: '2026-12-04' });
    try {
        assert.strictEqual(ok.status, 0, blob(ok));
        const copies = ok.calls.split('\n').filter(function (line) { return line.indexOf(' cp ') !== -1; });
        assert.deepStrictEqual(copies, [
            'storage cp -r gs://' + SRC_BUCKET + '/2026-12-04 gs://' + VAULT_BUCKET + '/firestore/ --quiet'
        ]);
        assert.ok(!ok.calls.includes('rm'));
        assert.ok(!ok.calls.includes('--delete'));
        assert.ok(ok.stdout.includes('copied gs://' + SRC_BUCKET + '/2026-12-04 -> gs://' + VAULT_BUCKET + '/firestore/2026-12-04'));
    } finally { finish(ok); }

    const incomplete = runStep(vaultCopy, { RESOLVED_DATE: '2026-12-04', CP_NO_MARK: '1' });
    try {
        assert.notStrictEqual(incomplete.status, 0);
        assert.ok(blob(incomplete).includes('Vault copy missing overall_export_metadata for 2026-12-04'));
        assert.ok(incomplete.calls.includes('storage cp -r'));
    } finally { finish(incomplete); }
});

fs.rmSync(stubDir, { recursive: true, force: true });
console.log('Passed: ' + passed + ', Failed: ' + failed);
process.exit(failed ? 1 : 0);
