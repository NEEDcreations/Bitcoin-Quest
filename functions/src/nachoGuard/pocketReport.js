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
            const now = Date.now();
            const workerSecret = String(process.env.NACHO_WORKER_SECRET || '');
            const workerHeader = String(req.get('X-Nacho-Worker') || '');
            const fromWorker = workerSecret.length >= 16 && workerHeader === workerSecret;
            if (body.kind === 'budget' || body.kind === 'report_failed') {
                if (!fromWorker) return res.status(403).json({ ok: false });
            }
            if (body.kind === 'budget') {
                const config = await loadConfig(db);
                const L = config.guardLimits || limits.DEFAULT_LIMITS;
                let reserved = false;
                try {
                    const taken = await limits.take(limits.firestoreStore(db), limits.modelChecks(L), now);
                    reserved = !!(taken && taken.ok);
                } catch (e) { reserved = false; }
                return res.status(200).json({ ok: true, reserved });
            }
            if (body.kind === 'report_failed') {
                const hour = Math.floor(now / (60 * 60 * 1000));
                await db.collection('nacho_guard_alert_state').doc('hour_' + hour).set({
                    held: require('firebase-admin/firestore').FieldValue.increment(1),
                }, { merge: true });
                await db.collection('nacho_injection_log').add({
                    atMs: now, surface: 'pocket', kind: 'report_failed', level: 'block', rules: [], account: '',
                });
                return res.status(200).json({ ok: true });
            }
            const text = typeof body.text === 'string' ? body.text : '';
            if (!text || text.length > 4000) return res.status(400).json({ ok: false });
            const rl = await limits.take(limits.firestoreStore(db), [
                { key: 'pk_report_' + require('crypto').createHash('sha256').update(uid).digest('hex').slice(0, 32), windowMs: 10 * limits.MIN, max: 10, tag: 'report' },
            ], now);
            if (!rl.ok) return res.status(429).json({ ok: false });

            // The server decides whether the text is the author's own question.
            // The caller never chooses the field. Only the Worker, with its own credential, can mark a report as the author's question.
            const claimed = fromWorker && body.field === 'question' ? 'question' : 'thread';
            const field = claimed;
            const direct = fromWorker && field === 'question';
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
