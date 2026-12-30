'use strict';

// Chat and guild reports. Same shape as the private PvP room reports:
// the server writes the existing reports collection (admins read it) and an
// admin_notifications row, after charging a per-player report rate.
// Used for faction chat messages, guild chat messages and guild cards
// (name, symbol, description).
//
// Each new chat report also sends a short alert email to the support inbox.
// The email carries a short snippet, masked ids and a link to the admin
// queue. Mail uses the existing functions mail config; tests pass a stub.
//
// Callers read and write inside their own Firestore transaction (reads
// first), so this module only plans: it checks the rate row and builds docs.

const REPORT_REASONS = Object.freeze(['spam', 'scam', 'harassment', 'inappropriate', 'impersonation', 'cheating', 'other']);
const REPORTS_PER_HOUR = 10;
const REPORTS_PER_DAY = 10;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DEDUPE_MS = DAY_MS;
const CONTEXT_MESSAGES = 25;
const NOTE_MAX = 300;
const SNIPPET_MAX = 80;
const MAIL_TO = 'info.603btc@gmail.com';
const ADMIN_QUEUE_LINK = 'https://bitcoineducation.quest/#admin';
const GUILD_FIELDS = Object.freeze(['name', 'symbol', 'description']);

function maskId(id) {
    const s = String(id || '');
    if (!s) return '';
    return s.slice(0, 4) + '...';
}

function snippet(text, max) {
    const s = String(text || '')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
        .replace(/[\u0000-\u001F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const n = max || SNIPPET_MAX;
    return s.length <= n ? s : s.slice(0, n) + '...';
}

function escHtml(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildAlertEmail(r) {
    const where = r.source === 'guild_chat' ? 'Guild chat' : (r.source === 'faction_chat' ? 'Faction chat' : 'Guild');
    const lines = [
        'A new ' + where.toLowerCase() + ' report is waiting for review.',
        'Reason: ' + String(r.reason || ''),
        'Snippet: ' + snippet(r.snippetText),
        'Reporter: ' + maskId(r.reporterUid),
        'Reported player: ' + (r.reportedUid ? maskId(r.reportedUid) : 'n/a'),
        'Report: ' + maskId(r.reportId),
        'Admin queue: ' + ADMIN_QUEUE_LINK,
    ];
    return {
        to: MAIL_TO,
        subject: 'New ' + where.toLowerCase() + ' report (' + String(r.reason || '') + ')',
        text: lines.join('\n'),
        html: '<div style="font-family:sans-serif">' + lines.map(function (l) { return '<p>' + escHtml(l) + '</p>'; }).join('') +
            '<p><a href="' + ADMIN_QUEUE_LINK + '">Open the admin queue</a></p></div>',
    };
}

// Default sender: the mail config the forum notification already uses.
async function defaultSendMail(msg) {
    let cfg = null;
    try { cfg = require('firebase-functions').config().mail || null; } catch (e) { cfg = null; }
    if (!cfg || !cfg.user || !cfg.pass) return { sent: false, reason: 'no_mail_config' };
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: cfg.user, pass: cfg.pass } });
    await transporter.sendMail({
        from: '"Bitcoin Quest" <' + cfg.user + '>',
        to: msg.to, subject: msg.subject, text: msg.text, html: msg.html,
    });
    return { sent: true };
}

async function sendAlert(sendMail, report, reportId, snippetText) {
    const fn = typeof sendMail === 'function' ? sendMail : defaultSendMail;
    try { await fn(buildAlertEmail(Object.assign({}, report, { reportId: reportId, snippetText: snippetText }))); }
    catch (e) { console.error('[chatReports] alert mail failed'); }
}

function cleanReason(raw, fail) {
    const r = typeof raw === 'string' ? raw : '';
    if (REPORT_REASONS.indexOf(r) === -1) throw fail('invalid-argument', 'Pick a reason.');
    return r;
}
function cleanNote(raw) {
    return typeof raw === 'string' ? raw.trim().slice(0, NOTE_MAX) : '';
}

function rateRef(db, uid) { return db.collection('rate_limits').doc('report_' + uid); }

// Plan the rate charge from the row read inside the transaction.
// Hourly window (10/hour) plus a daily window (10/day) on the same row.
function planReportRate(cur, now) {
    let start = cur && typeof cur.windowStartMs === 'number' ? cur.windowStartMs : now;
    let count = cur && typeof cur.count === 'number' ? cur.count : 0;
    if (!cur || now - start >= HOUR_MS) { start = now; count = 0; }
    let dayStart = cur && typeof cur.dayStartMs === 'number' ? cur.dayStartMs : now;
    let dayCount = cur && typeof cur.dayCount === 'number' ? cur.dayCount : 0;
    if (!cur || now - dayStart >= DAY_MS) { dayStart = now; dayCount = 0; }
    if (count >= REPORTS_PER_HOUR || dayCount >= REPORTS_PER_DAY) return { ok: false };
    return { ok: true, windowStartMs: start, count: count + 1, dayStartMs: dayStart, dayCount: dayCount + 1 };
}

// The rate row to write after a planned charge.
function rateRow(plan, expireAt) {
    return { windowStartMs: plan.windowStartMs, count: plan.count, dayStartMs: plan.dayStartMs, dayCount: plan.dayCount, expireAt: expireAt };
}

// One report per reporter and target (message, guild field or profile) per
// 24 hours. The marker is server only.
function dedupeRef(db, uid, target) {
    const key = (String(uid) + '__' + String(target)).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 1200);
    return db.collection('report_dedupe').doc(key);
}
function dedupeActive(cur, now) {
    return !!(cur && typeof cur.atMs === 'number' && now - cur.atMs < DEDUPE_MS);
}
function dedupeRow(uid, now, expireAt) {
    return { reporterUid: uid, atMs: now, expireAt: expireAt };
}

function contextOf(docs) {
    return (docs || []).map(function (x) {
        const m = (typeof x.data === 'function' ? x.data() : x) || {};
        const out = {
            id: x.id || '',
            name: typeof m.name === 'string' ? m.name.slice(0, 40) : '',
            text: typeof m.text === 'string' ? m.text.slice(0, 280) : '',
            createdAtMs: Number(m.atMs) || 0,
        };
        // Admin-only reports keep the author id so account deletion can
        // anonymize this copy, also after a rename.
        if (typeof m.uid === 'string' && m.uid) out.uid = m.uid;
        return out;
    }).sort(function (a, b) { return a.createdAtMs - b.createdAtMs; });
}

function baseReport(report, now, stamp) {
    return Object.assign({
        serverWritten: true,
        createdAt: stamp,
        createdAtMs: now,
        status: 'pending',
    }, report);
}

function notification(report, reportId, stamp) {
    const label = report.source === 'guild' ? ('guild ' + report.guildField)
        : report.source === 'profile' ? 'player profile'
        : (report.source === 'guild_chat' ? 'guild chat message' : 'faction chat message');
    return {
        type: report.source + '_report',
        text: 'A ' + label + ' was reported (' + report.reason + ').',
        reportId: reportId,
        createdAt: stamp,
        read: false,
    };
}

module.exports = {
    REPORT_REASONS: REPORT_REASONS,
    REPORTS_PER_HOUR: REPORTS_PER_HOUR,
    REPORTS_PER_DAY: REPORTS_PER_DAY,
    rateRow: rateRow,
    dedupeRef: dedupeRef,
    dedupeActive: dedupeActive,
    dedupeRow: dedupeRow,
    CONTEXT_MESSAGES: CONTEXT_MESSAGES,
    SNIPPET_MAX: SNIPPET_MAX,
    MAIL_TO: MAIL_TO,
    GUILD_FIELDS: GUILD_FIELDS,
    maskId: maskId,
    snippet: snippet,
    buildAlertEmail: buildAlertEmail,
    sendAlert: sendAlert,
    cleanReason: cleanReason,
    cleanNote: cleanNote,
    rateRef: rateRef,
    planReportRate: planReportRate,
    contextOf: contextOf,
    baseReport: baseReport,
    notification: notification,
};
