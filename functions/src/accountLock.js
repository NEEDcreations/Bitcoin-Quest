'use strict';

// Seed phrase guard, server side.
// 1. Chat triggers call handleMessage(): a message that looks like a seed phrase
//    is redacted at once, an incident row is written (ids, channel, time and
//    word count only, never the text), the account(s) are locked, and admins
//    are alerted (masked usernames only).
// 2. gateLockedCallables() wraps user callables so a locked account gets a
//    clear error from every claim, withdrawal and reward path.
// 3. makeAdminAccountLocks() is the admin-only list / unlock callable.
// The lock lives in account_locks/{uid} (server writes only; the owner may read
// it). Unlock deletes it and writes account_lock_history.

const seedGuard = require('./seedGuard');

const LOCKS = 'account_locks';
const HISTORY = 'account_lock_history';
const INCIDENTS = 'security_incidents';
const REASON = 'seed_phrase';
const LOCKED_TEXT = seedGuard.LOCKED_TEXT;
const BLOCKED_TEXT = seedGuard.BLOCKED_TEXT;
// ---- Decisions waiting on Phil (one-line change after he answers) ----
// DM lock scope: true = lock both people in a DM, false = lock the sender only.
const LOCK_DM_RECIPIENT = true;
// Lock read error in the callable gate: 'open' lets the call through (current),
// 'closed' refuses it with 503 "try again".
const LOCK_READ_FAIL_MODE = 'open';
// ----------------------------------------------------------------------

const WINDOWS = 'seed_guard_windows';
const WINDOW_KEEP_MS = 10 * 60 * 1000;
const UNLOCK_RATE_MAX = 20;
const UNLOCK_RATE_WINDOW_MS = 60 * 60 * 1000;
const NON_USER_UIDS = Object.freeze({ 'nacho-bot': true, 'nacho': true, 'system': true });
const SCAN_FIELDS = Object.freeze({
    global_chat: ['text', 'caption', 'replyToText'],
    dm: ['text', 'caption'],
    dm_preview: ['lastMessage'],
});
const UID_RE = /^[A-Za-z0-9:_-]{4,128}$/;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;

// tg_<id> senders come from the Telegram bridge; an app lock does nothing there.
function uidOk(uid) { return typeof uid === 'string' && UID_RE.test(uid) && !NON_USER_UIDS[uid] && !/^tg_/.test(uid); }

// "crewman_stencil" -> "cr…l (15)". Enough to recognise, not to copy.
function maskName(name) {
    const s = String(name || '').trim();
    if (!s) return 'unknown';
    if (s.length <= 3) return s.charAt(0) + '\u2026';
    return s.slice(0, 2) + '\u2026' + s.slice(-1);
}

function etStamp(ms) {
    try {
        return new Date(ms).toLocaleString('en-US', {
            timeZone: 'America/New_York', month: 'short', day: 'numeric',
            hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        });
    } catch (e) { return new Date(ms).toISOString(); }
}

// Which fields hit, and the longest run. Never returns the text.
function scanFields(data, fields) {
    const hits = [];
    let wordCount = 0;
    (fields || []).forEach(function (f) {
        const v = data ? data[f] : null;
        if (typeof v !== 'string' || v === BLOCKED_TEXT) return;
        const r = seedGuard.scan(v);
        if (r.hit) { hits.push(f); if (r.wordCount > wordCount) wordCount = r.wordCount; }
    });
    return { hits: hits, wordCount: wordCount };
}

function incidentId(channel, parts) {
    return ('seed_' + channel + '_' + parts.join('_')).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 300);
}

function alertText(inc) {
    const where = inc.channel === 'dm' ? 'a DM' : 'global chat';
    const who = inc.channel === 'dm'
        ? 'Sender ' + inc.senderMask + ', recipient ' + (inc.recipientMask || 'unknown') + '.'
        : 'Sender ' + inc.senderMask + '.';
    const locked = inc.lockedMasks && inc.lockedMasks.length
        ? ' Locked: ' + inc.lockedMasks.join(', ') + '.'
        : ' No account was locked.';
    const skipped = inc.skippedMasks && inc.skippedMasks.length
        ? ' Not locked (admin account): ' + inc.skippedMasks.join(', ') + '.'
        : '';
    return '\uD83D\uDEA8 Possible seed phrase blocked in ' + where + ' at ' + inc.whenEt + '. ' + who +
        ' ' + inc.wordCount + ' words. The message was hidden.' + locked + skipped +
        ' Review and unlock in the Admin panel > Locked accounts.';
}

function makeSeedGuardServer(deps) {
    const db = deps.db;
    const admin = deps.admin;
    const FieldValue = admin.firestore.FieldValue;
    const now = deps.now || function () { return Date.now(); };
    const listAdminUids = deps.listAdminUids || (async function () { return []; });
    const sendUserPush = deps.sendUserPush || null;
    const sendPhilDm = deps.sendPhilDm || null;
    const auth = function () { return deps.auth ? deps.auth : admin.auth(); };

    async function usernameOf(uid) {
        if (!uidOk(uid)) return '';
        try {
            const s = await db.collection('users').doc(uid).get();
            return s.exists ? String((s.data() || {}).username || '') : '';
        } catch (e) { return ''; }
    }

    async function isAdminAccount(uid) {
        try {
            const rec = await auth().getUser(uid);
            return !!(rec && rec.customClaims && rec.customClaims.admin === true);
        } catch (e) { return false; }
    }

    // Lock one account. Idempotent: a second incident only appends its id.
    async function lockAccount(uid, incId, username) {
        const lockRef = db.collection(LOCKS).doc(uid);
        const userRef = db.collection('users').doc(uid);
        await db.runTransaction(async function (tx) {
            const lockSnap = await tx.get(lockRef);
            const userSnap = await tx.get(userRef);
            if (lockSnap.exists) {
                tx.set(lockRef, { incidentIds: FieldValue.arrayUnion(incId) }, { merge: true });
                return;
            }
            const u = userSnap.exists ? (userSnap.data() || {}) : {};
            tx.set(lockRef, {
                locked: true,
                reason: REASON,
                lockedAt: FieldValue.serverTimestamp(),
                lockedAtMs: now(),
                lockedBy: 'system',
                incidentId: incId,
                incidentIds: [incId],
                usernameMask: maskName(username),
                prior: {
                    satsDisabled: u.satsDisabled === true,
                    withdrawals_disabled: u.withdrawals_disabled === true,
                },
            });
            if (userSnap.exists) {
                tx.update(userRef, { satsDisabled: true, withdrawals_disabled: true });
            }
        });
        try { await auth().revokeRefreshTokens(uid); }
        catch (e) { console.warn('[seedGuard] token revoke failed'); }
    }

    async function alertAdmins(inc) {
        const text = alertText(inc);
        const out = { inApp: 0, push: 0, dm: false };
        try {
            await db.collection('admin_notifications').add({
                type: 'seed_phrase_blocked', text: text, incidentId: inc.id,
                channel: inc.channel, wordCount: inc.wordCount,
                createdAt: FieldValue.serverTimestamp(), read: false,
            });
        } catch (e) { console.warn('[seedGuard] admin_notifications failed'); }
        let admins = [];
        try { admins = (await listAdminUids()) || []; } catch (e) { admins = []; }
        for (let i = 0; i < admins.length; i++) {
            try {
                await db.collection('notifications').add({
                    recipientId: admins[i], senderName: 'Bitcoin Quest', type: 'security',
                    message: text, read: false, createdAt: FieldValue.serverTimestamp(),
                });
                out.inApp++;
            } catch (e) { /* one admin must not block the rest */ }
            if (sendUserPush) {
                try {
                    const r = await sendUserPush(admins[i], 'mentions', {
                        title: 'Seed phrase blocked',
                        body: text.slice(0, 220),
                        url: 'https://bitcoineducation.quest/#admin',
                    }, { ignorePrefs: true, rateCategory: 'security_seed' });
                    if (r && r.sent) out.push++;
                } catch (e) { /* best effort */ }
            }
        }
        if (sendPhilDm) {
            try { out.dm = !!(await sendPhilDm(text)); } catch (e) { out.dm = false; }
        }
        return out;
    }

    // A reply quote counts as someone else's only if replyTo is a real global
    // chat message that was itself hidden by the guard, or whose stored text
    // still matches the quote. Otherwise the quote is the sender's own text.
    async function quoteIsGenuine(data) {
        const replyTo = data && typeof data.replyTo === 'string' ? data.replyTo : '';
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(replyTo)) return false;
        try {
            const snap = await db.collection('global_chat').doc(replyTo).get();
            if (!snap.exists) return false;
            const orig = snap.data() || {};
            if (orig.seedBlocked === true) return true;
            return typeof orig.text === 'string' && orig.text === data.replyToText;
        } catch (e) { return false; }
    }

    function atMs(v) {
        if (!v) return 0;
        if (typeof v === 'number') return v;
        if (typeof v.toMillis === 'function') { try { return v.toMillis(); } catch (e) { return 0; } }
        if (v instanceof Date) return v.getTime();
        return 0;
    }

    // Per-sender window: join the list-like tokens of this sender's last
    // WINDOW_MSGS messages (within WINDOW_MS) in this channel. Only seed-like
    // tokens are kept, and only for 10 minutes. Returns { hit, wordCount, refs }.
    async function senderWindow(channel, senderUid, ref, data, fields) {
        const t = atMs(data.createdAt) || atMs(data.ts) || now();
        const mine = [];
        fields.forEach(function (f) {
            if (typeof data[f] === 'string' && data[f] !== BLOCKED_TEXT) mine.push.apply(mine, seedGuard.tokenStream(data[f]));
        });
        const entry = { path: ref.path, at: t, stream: seedGuard.seedTokens(mine) };
        const winRef = db.collection(WINDOWS).doc((channel + '_' + senderUid).replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 300));
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(winRef);
            const prev = snap.exists && Array.isArray((snap.data() || {}).entries) ? snap.data().entries : [];
            const kept = prev.filter(function (e) { return e && e.path !== ref.path && t - (e.at || 0) <= WINDOW_KEEP_MS; });
            const all = kept.concat([entry]).sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
            const recent = all.slice(-seedGuard.WINDOW_MSGS);
            const res = seedGuard.windowHit(recent);
            tx.set(winRef, { entries: all.slice(-seedGuard.WINDOW_MSGS), updatedAtMs: now(), expireAt: new Date(now() + WINDOW_KEEP_MS) });
            return { hit: res.hit, wordCount: res.wordCount, refs: recent.map(function (e) { return e.path; }) };
        });
    }

    // ctx: { channel: 'global_chat'|'dm'|'dm_preview', ref, data, senderUid,
    //        recipientUid, convoRef (dm), ids: [..] }
    async function handleMessage(ctx) {
        const channel = ctx.channel;
        const data = ctx.data || {};
        const fields = SCAN_FIELDS[channel] || ['text'];
        const scan = scanFields(data, fields);
        const id = incidentId(channel, ctx.ids || []);
        const incRef = db.collection(INCIDENTS).doc(id);
        let windowInfo = null;
        if (!scan.hits.length && data.seedBlocked !== true) {
            // Not a hit on its own: check the sender's recent messages together.
            if (!uidOk(ctx.senderUid) || channel === 'dm_preview') return { hit: false };
            try { windowInfo = await senderWindow(channel, ctx.senderUid, ctx.ref, data, fields); }
            catch (e) { console.warn('[seedGuard] window check failed'); return { hit: false }; }
            if (!windowInfo.hit) return { hit: false };
        }

        const quotedOnly = scan.hits.length > 0 && scan.hits.every(function (f) { return f === 'replyToText'; })
            && await quoteIsGenuine(data);

        // 1. Hide it first. Redaction + incident row in one atomic batch.
        if (scan.hits.length || windowInfo) {
            const batch = db.batch();
            if (scan.hits.length) {
                const patch = { seedBlocked: true, seedBlockedAt: FieldValue.serverTimestamp() };
                scan.hits.forEach(function (f) { patch[f] = BLOCKED_TEXT; });
                batch.update(ctx.ref, patch);
            } else {
                // Split across messages: hide every message in the window.
                for (let i = 0; i < windowInfo.refs.length; i++) {
                    // A DM conversation preview has no text field.
                    const path = windowInfo.refs[i];
                    const field = path.split('/').length === 2 && path.indexOf('dm_conversations/') === 0 ? 'lastMessage' : 'text';
                    const patch = { seedBlocked: true, seedBlockedAt: FieldValue.serverTimestamp() };
                    patch[field] = BLOCKED_TEXT;
                    batch.update(db.doc(path), patch);
                }
            }
            batch.set(incRef, {
                type: REASON,
                channel: channel,
                messagePath: ctx.ref.path,
                senderUid: uidOk(ctx.senderUid) ? ctx.senderUid : null,
                recipientUid: uidOk(ctx.recipientUid) ? ctx.recipientUid : null,
                wordCount: scan.wordCount || (windowInfo && windowInfo.wordCount) || 0,
                fields: scan.hits.length ? scan.hits : ['window'],
                splitAcrossMessages: !!windowInfo,
                quotedOnly: quotedOnly,
                createdAt: FieldValue.serverTimestamp(),
                createdAtMs: now(),
            }, { merge: true });
            await batch.commit();
            if (ctx.convoRef) {
                try {
                    const convo = await ctx.convoRef.get();
                    const last = convo.exists ? (convo.data() || {}).lastMessage : null;
                    if (typeof last === 'string' && seedGuard.hasSeedPhrase(last)) {
                        await ctx.convoRef.update({ lastMessage: BLOCKED_TEXT });
                    }
                } catch (e) { console.warn('[seedGuard] convo preview redact failed'); }
            }
        }

        const incSnap = await incRef.get();
        const inc = incSnap.exists ? (incSnap.data() || {}) : null;
        if (!inc) return { hit: true, redacted: scan.hits.length > 0 };
        if (inc.locksDone && inc.alerted) return { hit: true, redacted: scan.hits.length > 0, repeat: true };

        const senderUid = inc.senderUid;
        const recipientUid = inc.recipientUid;
        const senderName = await usernameOf(senderUid);
        const recipientName = (channel === 'dm' || channel === 'dm_preview') ? await usernameOf(recipientUid) : '';
        // Public channel: the sender. DM: both people (LOCK_DM_RECIPIENT).
        // A reply that only quotes a genuinely hidden original locks nobody.
        const targets = inc.quotedOnly === true ? [] : [senderUid];
        if ((channel === 'dm' || channel === 'dm_preview') && LOCK_DM_RECIPIENT && inc.quotedOnly !== true) targets.push(recipientUid);
        const lockedMasks = [];
        const skippedMasks = [];
        const lockedUids = [];
        for (let i = 0; i < targets.length; i++) {
            const uid = targets[i];
            if (!uidOk(uid)) continue;
            if (lockedUids.indexOf(uid) !== -1) continue;
            const name = uid === senderUid ? senderName : recipientName;
            if (await isAdminAccount(uid)) { skippedMasks.push(maskName(name)); continue; }
            if (!inc.locksDone) await lockAccount(uid, id, name);
            lockedUids.push(uid);
            lockedMasks.push(maskName(name));
        }
        if (!inc.locksDone) await incRef.set({ locksDone: true, lockedUids: lockedUids }, { merge: true });

        let alert = null;
        if (!inc.alerted) {
            alert = await alertAdmins({
                id: id,
                channel: (channel === 'dm_preview') ? 'dm' : channel,
                wordCount: inc.wordCount || scan.wordCount,
                whenEt: etStamp(inc.createdAtMs || now()),
                senderMask: maskName(senderName),
                recipientMask: (channel === 'dm' || channel === 'dm_preview') ? maskName(recipientName) : null,
                lockedMasks: lockedMasks,
                skippedMasks: skippedMasks,
            });
            await incRef.set({ alerted: true, alertedAtMs: now(), alertCounts: alert }, { merge: true });
        }
        return { hit: true, redacted: scan.hits.length > 0 || !!windowInfo, lockedUids: lockedUids, alert: alert };
    }

    return { handleMessage: handleMessage, lockAccount: lockAccount, alertAdmins: alertAdmins };
}

// ---------------------------------------------------------------- callable gate

function lockedError(HttpsError) {
    return new HttpsError('permission-denied', LOCKED_TEXT, { code: 'account_locked' });
}

async function isLocked(db, uid) {
    if (!uidOk(uid)) return false;
    const snap = await db.collection(LOCKS).doc(uid).get();
    return !!(snap.exists && (snap.data() || {}).locked === true);
}

function bearer(req) {
    const h = req && req.headers ? (req.headers.authorization || req.headers.Authorization || '') : '';
    const m = /^Bearer\s+(.+)$/i.exec(String(h));
    return m ? m[1].trim() : '';
}

// Wrap a v1 callable so a locked account is refused before the handler runs.
// No token or a bad token passes through: the callable itself rejects those.
function gateCallable(fn, opts) {
    const o = opts || {};
    const ep = fn && fn.__endpoint ? fn.__endpoint : {};
    if (typeof fn !== 'function' || !ep.callableTrigger) return fn;
    const name = o.name || fn.name || 'fn';
    const getDb = o.getDb;
    const verify = o.verifyIdToken || function (t) { return require('./firebaseAdmin.js').auth().verifyIdToken(t); };
    const wrapped = async function (req, res) {
        if (req && req.method === 'OPTIONS') return fn(req, res);
        const token = bearer(req);
        let uid = '';
        if (token) {
            try { uid = (await verify(token)).uid || ''; } catch (e) { uid = ''; }
        }
        let locked = false;
        let readFailed = false;
        if (uid) {
            try { locked = await isLocked(getDb(), uid); }
            catch (e) {
                console.warn('[accountLock] lock read failed for ' + name);
                readFailed = true;
            }
        }
        if (readFailed && LOCK_READ_FAIL_MODE === 'closed') {
            const origin0 = req && req.headers ? req.headers.origin : null;
            if (origin0 && res && typeof res.set === 'function') {
                res.set('Access-Control-Allow-Origin', origin0);
                res.set('Vary', 'Origin');
            }
            if (res && typeof res.status === 'function') {
                res.status(503).json({ error: { status: 'UNAVAILABLE', message: 'Could not check your account. Please try again.' } });
                return;
            }
            throw new o.HttpsError('unavailable', 'Could not check your account. Please try again.');
        }
        if (!locked) return fn(req, res);
        console.warn('[accountLock] refused ' + name + ' (locked account)');
        const origin = req && req.headers ? req.headers.origin : null;
        if (origin && res && typeof res.set === 'function') {
            res.set('Access-Control-Allow-Origin', origin);
            res.set('Vary', 'Origin');
        }
        if (res && typeof res.status === 'function') {
            res.status(403).json({ error: { status: 'PERMISSION_DENIED', message: LOCKED_TEXT, details: { code: 'account_locked' } } });
            return;
        }
        throw lockedError(o.HttpsError);
    };
    Object.getOwnPropertyNames(fn).forEach(function (k) {
        if (k === 'length' || k === 'name' || k === 'prototype' || k === 'run') return;
        const d = Object.getOwnPropertyDescriptor(fn, k);
        if (d) Object.defineProperty(wrapped, k, d);
    });
    if (typeof fn.run === 'function') {
        wrapped.run = async function (data, context) {
            const uid = context && context.auth ? context.auth.uid : '';
            if (uid) {
                let locked = false;
                try { locked = await isLocked(getDb(), uid); }
                catch (e) {
                    if (LOCK_READ_FAIL_MODE === 'closed') throw new o.HttpsError('unavailable', 'Could not check your account. Please try again.');
                }
                if (locked) throw lockedError(o.HttpsError);
            }
            return fn.run.apply(fn, arguments);
        };
    }
    Object.defineProperty(wrapped, 'name', { value: name, configurable: true });
    Object.defineProperty(wrapped, '__bqAccountLockGate', { value: true, enumerable: false });
    return wrapped;
}

// Every user-facing claim / payout / reward callable. Admin tools and
// schedules are left alone (admins resolve reviews for other people).
function lockGatedNames(killSwitchGated) {
    const extra = ['claimSats', 'claimCipherSats', 'claimCipherWin', 'claimFavorBlock', 'confirmTipSent',
        'resetLightningAddressOnce', 'resetLightningAddress', 'openGift', 'dailySpin', 'claimNachoChatTicket',
        'activateSpamHasher', 'pvpCreateMatch', 'requestTipInvoice'];
    const all = (killSwitchGated || []).concat(extra);
    const seen = {};
    return all.filter(function (n) {
        if (seen[n] || /^admin/.test(n)) return false;
        seen[n] = true;
        return true;
    });
}

function gateLockedCallables(target, names, opts) {
    const gated = [];
    names.forEach(function (n) {
        const fn = target[n];
        if (typeof fn !== 'function') return;
        const w = gateCallable(fn, Object.assign({}, opts, { name: n }));
        if (w !== fn) { target[n] = w; gated.push(n); }
    });
    return gated;
}

// ---------------------------------------------------------------- admin callable

// Per-admin unlock rate limit (UNLOCK_RATE_MAX per hour).
async function checkUnlockRate(db, adminUid, HttpsError) {
    const ref = db.collection('rate_limits').doc('account_unlock_' + adminUid);
    const nowMs = Date.now();
    const ok = await db.runTransaction(async function (tx) {
        const snap = await tx.get(ref);
        const v = snap.exists ? (snap.data() || {}) : {};
        const start = typeof v.windowStartMs === 'number' ? v.windowStartMs : 0;
        const count = nowMs - start < UNLOCK_RATE_WINDOW_MS ? (Number(v.count) || 0) : 0;
        if (count >= UNLOCK_RATE_MAX) return false;
        tx.set(ref, { windowStartMs: count === 0 ? nowMs : start, count: count + 1 });
        return true;
    });
    if (!ok) {
        throw new HttpsError('resource-exhausted', 'Too many unlocks. Try again later.');
    }
}
function makeAdminAccountLocks(deps) {
    const functionsV1 = deps.functionsV1;
    const admin = deps.admin;
    const getDb = deps.getDb;
    const HttpsError = functionsV1.https.HttpsError;
    const stepUp = deps.requireAdminStepUp;

    return functionsV1.runWith(deps.runWith || { enforceAppCheck: true }).https.onCall(async function (data, context) {
        if (!context || !context.auth || !context.auth.uid) throw new HttpsError('unauthenticated', 'Sign in');
        if (!context.auth.token || context.auth.token.admin !== true) throw new HttpsError('permission-denied', 'Admin only');
        const db = getDb();
        const action = data && data.action === 'unlock' ? 'unlock' : 'list';
        if (action === 'list') {
            const snap = await db.collection(LOCKS).where('locked', '==', true).limit(100).get();
            const rows = [];
            snap.forEach(function (d) {
                const v = d.data() || {};
                rows.push({
                    uid: d.id,
                    usernameMask: v.usernameMask || '',
                    reason: v.reason || '',
                    lockedAtMs: v.lockedAtMs || null,
                    incidentId: v.incidentId || null,
                    incidents: Array.isArray(v.incidentIds) ? v.incidentIds.length : 1,
                });
            });
            rows.sort(function (a, b) { return (b.lockedAtMs || 0) - (a.lockedAtMs || 0); });
            return { locks: rows };
        }
        const uid = data && typeof data.uid === 'string' ? data.uid : '';
        if (!UID_RE.test(uid)) throw new HttpsError('invalid-argument', 'Bad uid');
        if (uid === context.auth.uid) throw new HttpsError('permission-denied', 'You cannot unlock your own account. Ask another admin.');
        if (typeof stepUp === 'function') await stepUp(data, context, 'adminAccountLocks');
        await checkUnlockRate(db, context.auth.uid, HttpsError);
        const lockRef = db.collection(LOCKS).doc(uid);
        const userRef = db.collection('users').doc(uid);
        const ledgerRef = db.collection('faucet_ledger').doc(uid);
        const changed = await db.runTransaction(async function (tx) {
            const lockSnap = await tx.get(lockRef);
            if (!lockSnap.exists) return false;
            const lock = lockSnap.data() || {};
            const userSnap = await tx.get(userRef);
            const ledgerSnap = await tx.get(ledgerRef);
            const prior = lock.prior || {};
            if (userSnap.exists) {
                // Put back only what the lock changed. An admin ban (set before
                // or during the lock) stays.
                const u = userSnap.data() || {};
                const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
                const banned = u.flagged === true || !!u.ban_reason || u.banned === true || ledger.banned === true;
                tx.update(userRef, {
                    satsDisabled: banned || prior.satsDisabled === true,
                    withdrawals_disabled: banned || prior.withdrawals_disabled === true,
                });
            }
            tx.set(db.collection(HISTORY).doc(), {
                uid: uid,
                reason: lock.reason || null,
                incidentIds: Array.isArray(lock.incidentIds) ? lock.incidentIds : [],
                lockedAtMs: lock.lockedAtMs || null,
                unlockedAt: admin.firestore.FieldValue.serverTimestamp(),
                unlockedBy: context.auth.uid,
            });
            tx.delete(lockRef);
            return true;
        });
        return { ok: true, changed: changed };
    });
}

module.exports = {
    LOCK_DM_RECIPIENT: LOCK_DM_RECIPIENT,
    LOCK_READ_FAIL_MODE: LOCK_READ_FAIL_MODE,
    LOCKS: LOCKS,
    INCIDENTS: INCIDENTS,
    LOCKED_TEXT: LOCKED_TEXT,
    BLOCKED_TEXT: BLOCKED_TEXT,
    SCAN_FIELDS: SCAN_FIELDS,
    maskName: maskName,
    scanFields: scanFields,
    alertText: alertText,
    incidentId: incidentId,
    makeSeedGuardServer: makeSeedGuardServer,
    isLocked: isLocked,
    gateCallable: gateCallable,
    lockGatedNames: lockGatedNames,
    gateLockedCallables: gateLockedCallables,
    makeAdminAccountLocks: makeAdminAccountLocks,
};
