'use strict';
// Shared SMTP transport for every Cloud Function that sends email.
// Bind mail.secrets only to the functions that actually send mail.
// All values are read at call time, never when the module loads.

const { defineSecret, defineString } = require('firebase-functions/params');

const mailSmtpPassword = defineSecret('MAIL_SMTP_PASSWORD');
const mailSmtpHost = defineString('MAIL_SMTP_HOST', { default: 'smtp.gmail.com', description: 'SMTP host, optionally host:port' });
const mailSmtpUser = defineString('MAIL_SMTP_USER', { default: '', description: 'SMTP account username' });
const mailFrom = defineString('MAIL_FROM', { default: '', description: 'Sender address; empty derives it from MAIL_SMTP_USER' });

const ALERT_INBOX = 'info.603btc@gmail.com';

function publicConfig() {
    const hostValue = String(mailSmtpHost.value() || 'smtp.gmail.com').trim();
    const m = /^([^:]+):(\d+)$/.exec(hostValue);
    const host = m ? m[1] : hostValue;
    const port = m ? Number(m[2]) : 465;
    const user = String(mailSmtpUser.value() || '').trim();
    const configuredFrom = String(mailFrom.value() || '').trim();
    const from = configuredFrom || (user ? '"Bitcoin Education Archive" <' + user + '>' : '');
    return { host: host, port: port, user: user, from: from };
}

function createMailer(deps) {
    const d = deps || {};
    function transportFactory() {
        if (d.createTransport) return d.createTransport;
        return function (options) { return require('nodemailer').createTransport(options); };
    }
    function settings() {
        const c = publicConfig();
        const pass = String(mailSmtpPassword.value() || '');
        const missing = [];
        if (!c.host) missing.push('MAIL_SMTP_HOST');
        if (!c.user) missing.push('MAIL_SMTP_USER');
        if (!pass) missing.push('MAIL_SMTP_PASSWORD');
        return { c: c, pass: pass, missing: missing };
    }
    async function sendMail(msg) {
        const s = settings();
        if (s.missing.length) {
            console.warn('[mail] email skipped: missing ' + s.missing.join(', '));
            return { skipped: true, missing: s.missing };
        }
        if (!Number.isInteger(s.c.port) || s.c.port < 1 || s.c.port > 65535) throw new Error('MAIL_SMTP_HOST has an invalid port');
        const message = {
            from: s.c.from,
            to: msg.to || ALERT_INBOX,
            subject: msg.subject,
        };
        if (msg.text !== undefined) message.text = msg.text;
        if (msg.html !== undefined) message.html = msg.html;
        const transporter = transportFactory()({
            host: s.c.host,
            port: s.c.port,
            secure: s.c.port === 465,
            requireTLS: true,
            auth: { user: s.c.user, pass: s.pass },
        });
        try {
            return await transporter.sendMail(message);
        } catch (e) {
            // SMTP responses may echo account details; keep those out of logs.
            const code = e && typeof e.code === 'string' && /^[A-Z0-9_]+$/.test(e.code) ? ' (' + e.code + ')' : '';
            const err = new Error('[mail] SMTP send failed' + code);
            err.code = e && e.code;
            throw err;
        }
    }
    return { sendMail: sendMail };
}

let testMailer = null;
const defaultMailer = createMailer();
function sendMail(msg) {
    return (testMailer || defaultMailer).sendMail(msg);
}
function setMailerForTests(mailer) {
    testMailer = mailer || null;
}

module.exports = {
    ALERT_INBOX: ALERT_INBOX,
    mailSmtpPassword: mailSmtpPassword,
    secrets: [mailSmtpPassword],
    publicConfig: publicConfig,
    createMailer: createMailer,
    sendMail: sendMail,
    setMailerForTests: setMailerForTests,
};
