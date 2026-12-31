'use strict';
// Shared mail transport, legacy config ban, secret bindings and smoke check.
// All transports are mocks; this test never sends email.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');
let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.stack || e)); }
}

const FAKE_PASS = 'fake-password-for-unit-test';
const fakeEnv = {
    MAIL_SMTP_HOST: 'smtp.example.test',
    MAIL_SMTP_USER: 'sender@example.test',
    MAIL_FROM: 'Bitcoin Quest <alerts@example.test>',
    MAIL_SMTP_PASSWORD: FAKE_PASS,
};
for (const k of Object.keys(fakeEnv)) delete process.env[k];
process.env.GCLOUD_PROJECT = 'bitcoin-education-archive';
function resetEnv() { for (const k of Object.keys(fakeEnv)) delete process.env[k]; }

function files(dir, out) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) files(p, out);
        else if (e.isFile() && /\.(?:js|cjs|mjs|ts|cts|mts)$/.test(e.name)) out.push(p);
    }
    return out;
}

function findLegacy(file, src) {
    const aliases = ['functions', 'functionsV1', 'functionsV2', 'firebaseFunctions'];
    const direct = [];
    let m;
    const req = /(const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]*\})\s*=\s*require\(\s*['"]firebase-functions(?:\/v[12])?['"]\s*\)/g;
    while ((m = req.exec(src))) {
        if (m[2][0] !== '{') aliases.push(m[2]);
        else m[2].slice(1, -1).split(',').forEach(function (part) {
            const c = /^\s*config(?:\s*:\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
            if (c) direct.push(c[1] || 'config');
        });
    }
    const imp = /import\s+(.+?)\s+from\s*['"]firebase-functions(?:\/v[12])?['"]/g;
    while ((m = imp.exec(src))) {
        const a = /^\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(m[1]) || /^([A-Za-z_$][\w$]*)/.exec(m[1]);
        if (a) aliases.push(a[1]);
        const c = /[{,]\s*config(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*[,}]/.exec(m[1]);
        if (c) direct.push(c[1] || 'config');
    }
    const esc = function (s) { return s.replace(/\$/g, '\\$'); };
    const access = /^\s*(?:(?:\?\.|\.)\s*(?:v1|v2)\s*)?(?:(?:\?\.|\.)\s*config\b|\[\s*['"]config['"]\s*\])/;
    const base = new RegExp('(?:\\b(?:' + aliases.slice().sort(function (a, b) { return b.length - a.length; }).map(esc).join('|') + ')|require\\(\\s*[\\x27"]firebase-functions(?:\\/v1|\\/v2)?[\\x27"]\\s*\\))', 'g');
    const lines = new Set();
    function hit(i) { lines.add(src.slice(0, i).split('\n').length); }
    while ((m = base.exec(src))) {
        if (access.test(src.slice(m.index + m[0].length, m.index + m[0].length + 100))) hit(m.index);
    }
    direct.forEach(function (d) {
        const p = new RegExp('\\b' + esc(d) + '\\s*\\(', 'g');
        while ((m = p.exec(src))) hit(m.index);
    });
    return Array.from(lines).sort(function (a, b) { return a - b; }).map(function (n) { return file + ':' + n; });
}

async function main() {
    await test('functions source does not use removed firebase-functions config()', function () {
        const hits = [];
        for (const f of files(fnRoot, [])) hits.push.apply(hits, findLegacy(path.relative(root, f), fs.readFileSync(f, 'utf8')));
        assert.deepStrictEqual(hits, [], 'Use Secret Manager secrets and deployment params instead:\n' + hits.join('\n'));
    });

    await test('legacy config scan detects direct, aliased, destructured and bracket access', function () {
        const samples = [
            'functions.config().mail',
            'functionsV1.config()',
            'functions.v1.config()',
            'functionsV2?.config()',
            "functions['config']()",
            "const fb = require('firebase-functions'); fb.config()",
            "const { config: cfg } = require('firebase-functions/v1'); cfg()",
            "require('firebase-functions').config()",
            "import * as fb2 from 'firebase-functions'; fb2.config()",
            "import { config } from 'firebase-functions'; config()",
        ];
        samples.forEach(function (s) { assert.strictEqual(findLegacy('x.js', s).length, 1, s); });
        assert.deepStrictEqual(findLegacy('x.js', 'async function f() { await loadConfig(); }'), []);
    });

    await test('only the shared mail module creates SMTP transports', function () {
        const hits = [];
        for (const f of files(fnRoot, [])) {
            const src = fs.readFileSync(f, 'utf8');
            if (src.includes('createTransport') || /require\(\s*['"]nodemailer['"]\s*\)/.test(src)) hits.push(path.relative(root, f));
        }
        assert.deepStrictEqual(hits, ['functions/src/mail.js']);
    });

    const mail = require(path.join(fnRoot, 'src', 'mail.js'));
    let created = [], sent = [];
    let failSend = false;
    const mock = mail.createMailer({
        createTransport: function (options) {
            created.push(options);
            return { sendMail: async function (msg) {
                if (failSend) { const e = new Error('server echoed ' + FAKE_PASS); e.code = 'EAUTH'; throw e; }
                sent.push(msg); return { messageId: 'mock' };
            } };
        },
    });
    mail.setMailerForTests(mock);

    await test('missing configuration skips sending and logs only the missing names', async function () {
        resetEnv();
        created = []; sent = [];
        const logs = [];
        const warn = console.warn;
        console.warn = function () { logs.push(Array.from(arguments).join(' ')); };
        let result;
        try { result = await mail.sendMail({ subject: 's', text: 't' }); }
        finally { console.warn = warn; }
        assert.strictEqual(result.skipped, true);
        assert.deepStrictEqual(result.missing, ['MAIL_SMTP_USER', 'MAIL_SMTP_PASSWORD']);
        assert.strictEqual(created.length, 0);
        assert.strictEqual(sent.length, 0);
        assert.ok(logs.join('\n').includes('MAIL_SMTP_PASSWORD'));
    });

    await test('shared sender uses the configured host, account and sender at call time', async function () {
        Object.assign(process.env, fakeEnv);
        created = []; sent = [];
        await mail.sendMail({ to: mail.ALERT_INBOX, subject: 'subject', html: '<p>x</p>' });
        assert.strictEqual(created.length, 1);
        assert.strictEqual(created[0].host, 'smtp.example.test');
        assert.strictEqual(created[0].port, 465);
        assert.strictEqual(created[0].secure, true);
        assert.deepStrictEqual(created[0].auth, { user: fakeEnv.MAIL_SMTP_USER, pass: FAKE_PASS });
        assert.deepStrictEqual(sent, [{ from: fakeEnv.MAIL_FROM, to: 'info.603btc@gmail.com', subject: 'subject', html: '<p>x</p>' }]);

        delete process.env.MAIL_SMTP_HOST;
        delete process.env.MAIL_FROM;
        await mail.sendMail({ subject: 'defaults', text: 't' });
        assert.strictEqual(created[1].host, 'smtp.gmail.com');
        assert.strictEqual(sent[1].from, '"Bitcoin Education Archive" <sender@example.test>');
        assert.strictEqual(sent[1].to, mail.ALERT_INBOX);

        process.env.MAIL_SMTP_HOST = 'smtp.example.test:587';
        await mail.sendMail({ subject: 'tls', text: 't' });
        assert.strictEqual(created[2].port, 587);
        assert.strictEqual(created[2].secure, false);
        assert.strictEqual(created[2].requireTLS, true);
        Object.assign(process.env, fakeEnv);
    });

    await test('SMTP errors do not expose credentials', async function () {
        failSend = true;
        try {
            await assert.rejects(mail.sendMail({ subject: 's', text: 't' }), function (e) {
                assert.strictEqual(e.message, '[mail] SMTP send failed (EAUTH)');
                assert.ok(!String(e.stack).includes(FAKE_PASS));
                return true;
            });
        } finally { failSend = false; }
    });

    await test('mail secret is bound only to forum and report mail functions; GIF key only to searchGifs', function () {
        const plan = require(path.join(fnRoot, 'scripts', 'runtime-sa-plan.js'));
        const ep = plan.loadEndpoints();
        assert.deepStrictEqual(Object.keys(ep).filter(function (n) { return ep[n].secrets.includes('MAIL_SMTP_PASSWORD'); }).sort(), ['flushReportDigest', 'onForumPost', 'onReportAlert']);
        assert.deepStrictEqual(Object.keys(ep).filter(function (n) { return ep[n].secrets.includes('GIPHY_API_KEY'); }), ['searchGifs']);
        const sa = require(path.join(fnRoot, 'src', 'runtimeServiceAccounts.js')).RUNTIME_SERVICE_ACCOUNTS;
        assert.deepStrictEqual(sa.onForumPost, { id: 'fn-on-forum-post', extra: ['authViewer'] });
        assert.deepStrictEqual(sa.searchGifs, { id: 'fn-search-gifs', extra: [] });
    });

    await test('forum post handler sends its alert through the shared sender', async function () {
        const vm = require('vm');
        const src = fs.readFileSync(path.join(fnRoot, 'index.js'), 'utf8');
        const start = src.indexOf('exports.onForumPost =');
        const end = src.indexOf('// Nacho announces a new top-level', start);
        assert.ok(start > 0 && end > start);
        let handler;
        const notices = [];
        const query = {};
        query.where = query.limit = function () { return query; };
        query.get = async function () { return { size: 0 }; };
        const db = { collection: function (name) {
            if (name === 'forum_posts') return { doc: function () { return { get: async function () { return { exists: true, data: function () { return { authorId: 'author', title: 'Hello' }; } }; } }; } };
            return Object.assign(Object.create(query), { add: async function (n) { notices.push(n); } });
        } };
        vm.runInNewContext(src.slice(start, end), {
            exports: {}, _escHtml: String, db: db, console: { log: console.log, warn: console.warn, error: function (e, err) { throw err || e; } },
            onDocumentCreated: function (opts, fn) { handler = fn; },
            sharedMail: mail, runtimeSa: function () { return 'sa'; },
            killSwitchIsOn: async function () { return false; },
            activityCounters: { forumActivityAwardable: function () { return true; } }, grantServerTickets: async function () { return { tickets: 1 }; },
            admin: { firestore: { FieldValue: { serverTimestamp: function () { return 1; } } } },
            require: function (name) {
                assert.strictEqual(name, './src/accountLock');
                return { forumNoticeText: function () { return { title: 'Hello', body: 'Body' }; } };
            },
        });
        Object.assign(process.env, fakeEnv);
        sent = [];
        await handler({ params: { postId: 'post1' } });
        assert.strictEqual(notices.length, 1);
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(sent[0].to, mail.ALERT_INBOX);
        assert.ok(sent[0].subject.includes('Hello'));
    });

    const smoke = require(path.join(fnRoot, 'scripts', 'smoke-alert-email.js'));
    await test('smoke check is a dry run by default and prints no secrets', async function () {
        Object.assign(process.env, fakeEnv);
        created = []; sent = [];
        const logs = [];
        assert.strictEqual(await smoke.run([], { log: function (s) { logs.push(s); } }), 0);
        const out = logs.join('\n');
        assert.ok(out.includes('DRY RUN'));
        assert.ok(out.includes(mail.ALERT_INBOX));
        assert.ok(!out.includes(FAKE_PASS));
        assert.strictEqual(created.length, 0);
        assert.strictEqual(sent.length, 0);

        const child = spawnSync(process.execPath, [path.join(fnRoot, 'scripts', 'smoke-alert-email.js'), '--to', 'other@example.test'], {
            encoding: 'utf8',
            env: Object.assign({ PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH || '' }, fakeEnv),
        });
        assert.strictEqual(child.status, 0, child.stderr);
        assert.ok(child.stdout.includes('DRY RUN'));
        assert.ok(child.stdout.includes('other@example.test'));
        assert.ok(!(child.stdout + child.stderr).includes(FAKE_PASS));
    });

    await test('smoke check sends exactly one email with an injected mock sender', async function () {
        sent = [];
        const logs = [];
        const code = await smoke.run(['--send', '--to=other@example.test'], {
            sendMail: mock.sendMail, log: function (s) { logs.push(s); },
        });
        assert.strictEqual(code, 0);
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(sent[0].to, 'other@example.test');
        assert.ok(!logs.join('\n').includes(FAKE_PASS));
        const skipped = await smoke.run(['--send'], {
            sendMail: async function () { return { skipped: true, missing: ['MAIL_SMTP_PASSWORD'] }; },
            log: function () {},
        });
        assert.strictEqual(skipped, 1);
    });

    await test('smoke check rejects invalid or conflicting arguments without sending', async function () {
        for (const args of [['--unknown'], ['--to'], ['--to', 'bad'], ['--to', 'a@example.test,b@example.test'], ['--send', '--dry-run']]) {
            await assert.rejects(smoke.run(args, {
                sendMail: async function () { throw new Error('must not send'); },
                log: function () {},
            }), function (e) { return !/must not send/.test(e.message); });
        }
    });

    mail.setMailerForTests(null);
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}
main().catch(function (e) { console.error(e); process.exit(1); });
