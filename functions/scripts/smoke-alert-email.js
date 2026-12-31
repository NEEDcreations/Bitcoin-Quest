#!/usr/bin/env node
'use strict';
// Post-deploy smoke check. Dry run by default; sends one email only with --send.
//   node functions/scripts/smoke-alert-email.js [--to address]
//   node functions/scripts/smoke-alert-email.js --send [--to address]
// The sending process needs MAIL_SMTP_HOST, MAIL_SMTP_USER, MAIL_FROM and
// MAIL_SMTP_PASSWORD in its environment. This local check verifies SMTP
// settings; it does not invoke a deployed Cloud Function.

const mail = require('../src/mail');

function parseArgs(args) {
    let send = false;
    let dryRun = false;
    let to = mail.ALERT_INBOX;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--send') send = true;
        else if (a === '--dry-run') dryRun = true;
        else if (a === '--to') {
            if (i + 1 >= args.length) throw new Error('--to needs an email address');
            to = args[++i];
        } else if (a.startsWith('--to=')) to = a.slice(5);
        else throw new Error('Unknown argument. Use [--dry-run | --send] [--to address].');
    }
    if (send && dryRun) throw new Error('Use either --send or --dry-run, not both.');
    if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(to)) throw new Error('Invalid recipient email address.');
    return { send: send, to: to };
}

async function run(args, deps) {
    const d = deps || {};
    const log = d.log || console.log;
    const sender = d.sendMail || mail.sendMail;
    const opts = parseArgs(args);
    const cfg = mail.publicConfig();
    const msg = {
        to: opts.to,
        subject: 'Bitcoin Quest: post-deploy alert email smoke check',
        text: 'This is a test of the Bitcoin Quest alert email transport after deployment.',
    };
    const view = {
        to: msg.to,
        from: cfg.from || '(not configured)',
        subject: msg.subject,
        text: msg.text,
        smtpHost: cfg.host,
        smtpPort: cfg.port,
    };
    if (!opts.send) {
        log('DRY RUN: no email sent. Would send one email:');
        log(JSON.stringify(view, null, 2));
        return 0;
    }
    const result = await sender(msg);
    if (result && result.skipped) {
        log('Not sent: missing ' + (result.missing || []).join(', '));
        return 1;
    }
    log('Sent one smoke-check email.');
    return 0;
}

if (require.main === module) {
    run(process.argv.slice(2)).then(function (code) {
        process.exitCode = code;
    }, function (e) {
        console.error(e && e.message ? e.message : 'Smoke check failed.');
        process.exitCode = 1;
    });
}

module.exports = { run: run };
