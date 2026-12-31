'use strict';

// One alert email to the support inbox for every new player report.
// Hooked once on reports/{reportId} create, so every report type that lands
// in the shared reports collection is covered: profile reports, faction chat
// and guild chat message reports, guild name/symbol/description reports, and
// private PvP room reports.
//
// The email has a short snippet (about 80 chars), masked ids only (no full
// uids, no emails) and a link to the admin queue.
//
// SMTP auth comes from the shared mail module (Secret Manager: MAIL_SMTP_PASSWORD),
// the same pattern as the open report-mail PR. Tests pass a stub sender.
//
// No spam: each report doc gets one report_alert_state/{reportId} marker,
// claimed in a transaction, so trigger retries and duplicate deliveries send
// nothing more. Rate-limited reports are never written, so they send nothing.

const SNIPPET_MAX = 80;
const MAIL_TO = 'info.603btc@gmail.com';
// The app has no in-app reports queue (and #admin is not a route), so link
// straight to the reports collection in the Firebase console (admin sign-in).
const ADMIN_QUEUE_LINK = 'https://console.firebase.google.com/project/bitcoin-education-archive/firestore/databases/-default-/data/~2Freports';
const STATE = 'report_alert_state';

const SOURCE_LABEL = Object.freeze({
    faction_chat: 'Faction chat message',
    guild_chat: 'Guild chat message',
    guild: 'Guild',
    pvp_private_room: 'Private PvP room',
});

function maskId(id) {
    const s = String(id || '');
    if (!s) return '';
    return s.slice(0, 4) + '...';
}

function snippet(text, max) {
    const s = String(text || '')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
        .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
        .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|xyz|me|app|co|info|biz|quest|dev|gg|ly|to|link)\b(?:\/\S*)?/gi, '[link]')
        .replace(/\+?\d[\d\s().-]{5,}\d/g, function (m) { return (m.replace(/\D/g, '').length >= 7) ? '[phone]' : m; })
        .replace(/[\u0000-\u001F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const n = max || SNIPPET_MAX;
    return s.length <= n ? s : s.slice(0, n) + '...';
}

function escHtml(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sourceLabel(r) {
    const src = typeof r.source === 'string' ? r.source : '';
    if (src === 'guild') return 'Guild ' + (typeof r.guildField === 'string' ? r.guildField : 'details');
    return SOURCE_LABEL[src] || 'Player profile';
}

// What the snippet shows: the reported message, the reported guild field,
// or the reason for a profile report.
function snippetSource(r) {
    const src = typeof r.source === 'string' ? r.source : '';
    if ((src === 'faction_chat' || src === 'guild_chat') && typeof r.messageText === 'string') return r.messageText;
    if (src === 'guild') {
        const f = r.guildField;
        if (f === 'description') return r.guildDescription;
        if (f === 'symbol') return r.guildSymbol;
        return r.guildName;
    }
    if (src === 'pvp_private_room' && Array.isArray(r.contextMessages) && r.messageId) {
        const hit = r.contextMessages.filter(function (m) { return m && m.id === r.messageId; })[0];
        if (hit && typeof hit.text === 'string') return hit.text;
    }
    return typeof r.note === 'string' && r.note ? r.note : '';
}

function buildAlertEmail(r, reportId) {
    const label = sourceLabel(r);
    const lines = [
        'A new report is waiting for review.',
        'Type: ' + label,
        'Reason: ' + snippet(r.reason, 40),
        'Snippet: ' + snippet(snippetSource(r)),
        'Reporter: ' + maskId(r.reporterUid),
        'Reported player: ' + (r.reportedUid ? maskId(r.reportedUid) : 'n/a'),
        'Report: ' + maskId(reportId),
        'Admin queue: ' + ADMIN_QUEUE_LINK,
    ];
    return {
        to: MAIL_TO,
        subject: 'New report: ' + label,
        text: lines.join('\n'),
        html: '<div style="font-family:sans-serif">' + lines.map(function (l) { return '<p>' + escHtml(l) + '</p>'; }).join('') + '</div>',
    };
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PER_REPORTER_EMAILS_PER_DAY = 5;
const GLOBAL_EMAILS_PER_HOUR = 20;
const GLOBAL_DOC = '_global';

function hourOf(ms) { return Math.floor(ms / HOUR_MS); }

function buildDigestEmail(n, hour) {
    const count = n + (n === 1 ? ' more report' : ' more reports');
    const lines = [
        count + ', see the queue.',
        'Individual alert emails are paused for this hour because the alert limit was reached.',
        'Admin queue: ' + ADMIN_QUEUE_LINK,
    ];
    return {
        to: MAIL_TO,
        subject: 'Report digest: ' + count,
        text: lines.join('\n'),
        html: '<div style="font-family:sans-serif">' + lines.map(function (l) { return '<p>' + escHtml(l) + '</p>'; }).join('') + '</div>',
        hour: hour,
    };
}

function createReportAlerts(deps) {
    const d = deps || {};
    const db = d.db;
    const sendMail = d.sendMail;
    const nowMs = typeof d.nowMs === 'function' ? d.nowMs : function () { return Date.now(); };

    function dataOf(snap) { return snap && snap.exists ? (snap.data() || {}) : null; }

    // Returns { sent: true } or { sent: false, reason }.
    // Caps: 5 alert emails per reporter per day and 20 per hour overall.
    // Past a cap the report is counted for that hour's digest. The first report
    // of a later hour sends that hour's digest with the final count. Counters move in one transaction with
    // the per-report marker. A failed send is recorded and not retried.
    async function onReportCreated(event) {
        const snap = event && event.data;
        if (!snap) return { sent: false, reason: 'no_data' };
        const reportId = String((event.params && event.params.reportId) || snap.id || '');
        if (!reportId || reportId.indexOf('/') !== -1) return { sent: false, reason: 'bad_id' };
        const r = (typeof snap.data === 'function' ? snap.data() : null) || {};
        const reporter = typeof r.reporterUid === 'string' && r.reporterUid && r.reporterUid.indexOf('/') === -1 ? r.reporterUid : '_unknown';
        const stateRef = db.collection(STATE).doc(reportId);
        const globalRef = db.collection(STATE).doc(GLOBAL_DOC);
        const reporterRef = db.collection(STATE).doc('_reporter_' + reporter);
        let plan = null;
        await db.runTransaction(async function (t) {
            plan = null;
            const st = await t.get(stateRef);
            if (st && st.exists) return;
            const g = dataOf(await t.get(globalRef)) || {};
            const rp = dataOf(await t.get(reporterRef)) || {};
            const now = nowMs();
            const hour = hourOf(now);
            const sends = [];
            const next = {
                hour: hour,
                hourCount: g.hour === hour && typeof g.hourCount === 'number' ? g.hourCount : 0,
                digestHour: typeof g.digestHour === 'number' ? g.digestHour : null,
                digestCount: typeof g.digestCount === 'number' ? g.digestCount : 0,
                digestSent: g.digestSent === true,
            };
            // A digest left unsent from an earlier hour goes out once now.
            if (next.digestHour !== null && next.digestHour < hour && next.digestCount > 0 && !next.digestSent) {
                sends.push({ kind: 'digest', n: next.digestCount, hour: next.digestHour });
                next.digestSent = true;
            }
            if (next.digestHour !== hour && !(next.digestHour !== null && next.digestHour > hour)) {
                next.digestHour = hour;
                next.digestCount = 0;
                next.digestSent = false;
            }
            const dayStart = typeof rp.dayStartMs === 'number' ? rp.dayStartMs : now;
            let dayCount = typeof rp.dayCount === 'number' ? rp.dayCount : 0;
            let newDayStart = dayStart;
            if (now - dayStart >= DAY_MS) { newDayStart = now; dayCount = 0; }
            const allowed = dayCount < PER_REPORTER_EMAILS_PER_DAY && next.hourCount < GLOBAL_EMAILS_PER_HOUR;
            let status = 'capped';
            if (allowed) {
                status = 'claimed';
                next.hourCount += 1;
                dayCount += 1;
                sends.push({ kind: 'alert' });
            } else if (next.digestHour === hour) {
                next.digestCount += 1;
            }
            t.set(stateRef, { status: status, atMs: now });
            t.set(globalRef, next);
            t.set(reporterRef, { dayStartMs: newDayStart, dayCount: dayCount });
            plan = { allowed: allowed, sends: sends };
        });
        if (!plan) return { sent: false, reason: 'duplicate' };
        let sentAlert = false;
        let failed = false;
        let digestSent = false;
        for (let i = 0; i < plan.sends.length; i++) {
            const job = plan.sends[i];
            try {
                await sendMail(job.kind === 'alert' ? buildAlertEmail(r, reportId) : buildDigestEmail(job.n, job.hour));
                if (job.kind === 'alert') sentAlert = true; else digestSent = true;
            } catch (e) {
                failed = true;
                console.error('[reportAlerts] alert mail failed');
            }
        }
        if (plan.allowed) {
            try { await stateRef.set({ status: failed && !sentAlert ? 'failed' : 'sent', atMs: nowMs() }); } catch (e) { /* already handled */ }
        }
        if (sentAlert) return { sent: true, digest: digestSent };
        if (!plan.allowed) return { sent: false, reason: 'capped', digest: digestSent };
        return { sent: false, reason: 'send_failed' };
    }

    // Hourly fallback when no later report arrives to send a finished hour's
    // digest. Claims the same digestSent marker as onReportCreated.
    async function flushDigest() {
        const globalRef = db.collection(STATE).doc(GLOBAL_DOC);
        let job = null;
        await db.runTransaction(async function (t) {
            job = null;
            const g = dataOf(await t.get(globalRef));
            if (!g) return;
            const hour = hourOf(nowMs());
            if (typeof g.digestHour === 'number' && g.digestHour < hour && typeof g.digestCount === 'number' && g.digestCount > 0 && g.digestSent !== true) {
                job = { n: g.digestCount, hour: g.digestHour };
                t.set(globalRef, Object.assign({}, g, { digestSent: true }));
            }
        });
        if (!job) return { sent: false, reason: 'none' };
        try {
            await sendMail(buildDigestEmail(job.n, job.hour));
            return { sent: true };
        } catch (e) {
            console.error('[reportAlerts] alert mail failed');
            return { sent: false, reason: 'send_failed' };
        }
    }

    return { onReportCreated: onReportCreated, flushDigest: flushDigest };
}

module.exports = {
    SNIPPET_MAX: SNIPPET_MAX,
    MAIL_TO: MAIL_TO,
    STATE: STATE,
    maskId: maskId,
    snippet: snippet,
    buildAlertEmail: buildAlertEmail,
    createReportAlerts: createReportAlerts,
    buildDigestEmail: buildDigestEmail,
    PER_REPORTER_EMAILS_PER_DAY: PER_REPORTER_EMAILS_PER_DAY,
    GLOBAL_EMAILS_PER_HOUR: GLOBAL_EMAILS_PER_HOUR,
};
