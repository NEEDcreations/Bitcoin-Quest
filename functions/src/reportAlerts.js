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
// SMTP auth comes from Secret Manager (REPORT_MAIL_USER / REPORT_MAIL_PASS),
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

function createReportAlerts(deps) {
    const d = deps || {};
    const db = d.db;
    const sendMail = d.sendMail;
    const nowMs = typeof d.nowMs === 'function' ? d.nowMs : function () { return Date.now(); };

    // Returns { sent: true } or { sent: false, reason }.
    async function onReportCreated(event) {
        const snap = event && event.data;
        if (!snap) return { sent: false, reason: 'no_data' };
        const reportId = String((event.params && event.params.reportId) || snap.id || '');
        if (!reportId || reportId.indexOf('/') !== -1) return { sent: false, reason: 'bad_id' };
        const r = (typeof snap.data === 'function' ? snap.data() : null) || {};
        const stateRef = db.collection(STATE).doc(reportId);
        let claimed = false;
        await db.runTransaction(async function (t) {
            claimed = false;
            const st = await t.get(stateRef);
            if (st && st.exists) return;
            t.set(stateRef, { status: 'claimed', atMs: nowMs() });
            claimed = true;
        });
        if (!claimed) return { sent: false, reason: 'duplicate' };
        try {
            await sendMail(buildAlertEmail(r, reportId));
        } catch (e) {
            try { await stateRef.set({ status: 'failed', atMs: nowMs() }); } catch (e2) { /* marker stays claimed */ }
            console.error('[reportAlerts] alert mail failed');
            return { sent: false, reason: 'send_failed' };
        }
        try { await stateRef.set({ status: 'sent', atMs: nowMs() }); } catch (e) { /* already sent */ }
        return { sent: true };
    }

    return { onReportCreated: onReportCreated };
}

module.exports = {
    SNIPPET_MAX: SNIPPET_MAX,
    MAIL_TO: MAIL_TO,
    STATE: STATE,
    maskId: maskId,
    snippet: snippet,
    buildAlertEmail: buildAlertEmail,
    createReportAlerts: createReportAlerts,
};
