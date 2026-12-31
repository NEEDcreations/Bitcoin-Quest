'use strict';
// Pocket Nacho bridge. The Worker forwards the caller's verified tokens and the
// blocked text. This handler verifies both tokens, classifies the text again and
// uses the same responder as chat. It can act only on the caller's own account.
// The text is never stored.
function createPocketReportHandler(deps) {
    const { db, admin, responder, loadConfig } = deps;
    const policy = require('./policy');
    const limits = require('./limits');
    const response = require('./response');
    const kidsAccount = require('../../kids-account');

    function isTeen(u) {
        const band = String((u && (u.ageBand || u.age_band)) || '').toLowerCase();
        return /teen|under18|under_18|13-17|13_17/.test(band) || !!(u && (u.under18 === true || u.isTeen === true));
    }

    return async function pocketReport(req, res) {
        if (req.method !== 'POST') return res.status(405).json({ ok: false });
        try {
            const auth = String(req.get('Authorization') || '');
            const m = /^Bearer\s+(.+)$/i.exec(auth);
            const appTok = String(req.get('X-Firebase-AppCheck') || '');
            if (!m || !appTok) return res.status(401).json({ ok: false });
            let who;
            try {
                who = await admin.auth().verifyIdToken(m[1], true);
                const appCheck = typeof admin.appCheck === 'function' ? admin.appCheck() : require('firebase-admin/app-check').getAppCheck();
                await appCheck.verifyToken(appTok);
            } catch (e) {
                return res.status(401).json({ ok: false });
            }
            const uid = who && (who.uid || who.sub);
            if (!uid || (who.firebase && who.firebase.sign_in_provider === 'anonymous')) return res.status(401).json({ ok: false });
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const text = typeof body.text === 'string' ? body.text : '';
            if (!text || text.length > 4000) return res.status(400).json({ ok: false });
            const now = Date.now();
            const rl = await limits.take(limits.firestoreStore(db), [
                { key: 'pk_report_' + require('crypto').createHash('sha256').update(uid).digest('hex').slice(0, 32), windowMs: 10 * limits.MIN, max: 10, tag: 'report' },
            ], now);
            if (!rl.ok) return res.status(429).json({ ok: false });

            const direct = body.direct === true;
            const field = direct ? 'question' : (body.field === 'lang' ? 'lang' : body.field === 'kbContext' || body.field === 'appKnowledge' ? 'kbEntry' : 'thread');
            const v = await policy.classify(text, { field });
            if (v.level !== 'block' && v.level !== 'refuse') return res.status(200).json({ ok: true });
            const snap = await db.collection('users').doc(uid).get();
            const user = snap.exists ? (snap.data() || {}) : null;
            if (!user) return res.status(200).json({ ok: true });
            const lock = await db.collection('account_locks').doc(uid).get();
            if (lock.exists && (lock.data() || {}).locked !== false) return res.status(200).json({ ok: true });
            const config = await loadConfig(db);
            await responder(db, admin).onAttack({
                uid, verified: true, direct, level: v.level, rules: v.strong.concat(v.policy),
                surface: direct ? 'pocket' : 'pocket_context', messageId: '',
                ageGroup: response.ageGroup(user, kidsAccount, isTeen), guard: config.guard, now,
            });
            return res.status(200).json({ ok: true });
        } catch (e) {
            console.warn('[nachoGuard] pocket report failed');
            return res.status(500).json({ ok: false });
        }
    };
}

module.exports = { createPocketReportHandler };
