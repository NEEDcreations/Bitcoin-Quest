'use strict';

// Seed phrase guard, server side.
// 1. Chat triggers call handleMessage(): a message that looks like a seed phrase
//    is deleted at once (a bio field is cleared and the user document stays),
//    an incident row is written (ids, channel, time and word count only, never
//    the text), the account(s) are locked, and admins are alerted (masked
//    usernames only). The delete happens before the lock and the alert.
//    A reply that only quotes a seed phrase locks the account that posted the
//    reply. A marketplace message still locks the buyer and the listing seller.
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
// ---- Phil, Dec 9, 2026 ----
// DM lock scope: true = lock both people in a DM, false = lock the sender only.
// Phil: a recovery phrase in a DM locks both people. Keep true.
const LOCK_DM_RECIPIENT = true;
// Lock read error in the callable gate. Only the exact string 'open' fails
// open. Phil: if the lock list cannot be read, refuse with "try again".
const LOCK_READ_FAIL_MODE = 'closed';
// Marketplace messages. Phil, Dec 10, 2026: a recovery phrase locks both the
// buyer and the seller of the real listing. A missing listing still locks
// only the buyer, because there is no seller to lock.
const LOCK_MARKET_SELLER = true;
// ---------------------------

const WINDOWS = 'seed_guard_windows';
const WINDOW_KEEP_MS = 10 * 60 * 1000;
// A hidden newest message only "backs" a DM preview when it was created within
// this long of the preview write (#452 N9). Older ones are history.
const PREVIEW_BACKED_MS = 2 * 60 * 1000;
// Preview-only alerts: one incident (and one alert) per writer per hour (#452 N8).
const PREVIEW_ALERT_BUCKET_MS = 60 * 60 * 1000;
const HELD_GLOBAL_MAX = 10;
// How long a preview with no matching message waits before the newest message
// is read once more (#452 N11): the client writes the preview first, then the
// message. The preview is already hidden by then; only the lock and alert wait.
const PREVIEW_RECHECK_MS = 4000;
// Guard triggers retry on error; give up on an event older than this (#452 N7).
const RETRY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const UNLOCK_RATE_MAX = 20;
const UNLOCK_RATE_WINDOW_MS = 60 * 60 * 1000;
const NON_USER_UIDS = Object.freeze({ 'nacho-bot': true, 'nacho': true, 'system': true });
const SCAN_FIELDS = Object.freeze({
    global_chat: ['text', 'caption', 'replyToText'],
    announcements: ['text'],
    dm: ['text', 'caption'],
    dm_preview: ['lastMessage'],
    forum_post: ['title', 'body', 'link'],
    forum_reply: ['body', 'parentAuthorName'],
    marketplace: ['title', 'description'],
    marketplace_message: ['message'],
    notification: ['message'],
    bio: ['bio'],
    artist_bio: ['bio'],
    pvp_room: ['text'],
    guild_chat: ['text'],
    faction_chat: ['text', 'replyToText'],
});
// The cross-message window reads the sender's own words only (a reply quote is
// someone else's text and is checked on its own by scanFields).
const WINDOW_FIELDS = Object.freeze({
    global_chat: ['text', 'caption'],
    announcements: ['text'],
    dm: ['text', 'caption'],
    forum_post: ['title', 'body'],
    forum_reply: ['body'],
    marketplace: ['title', 'description'],
    marketplace_message: ['message'],
    notification: ['message'],
    bio: ['bio'],
    artist_bio: ['bio'],
    pvp_room: ['text'],
    guild_chat: ['text'],
    faction_chat: ['text'],
});
// One split window per sender across these channels: a phrase started in
// global chat and finished in a GGs post is one run.
// Guild chat and faction chat share the global chat window too, so a phrase
// split between global chat and either one is one run.
const WINDOW_GROUP = Object.freeze({ announcements: 'global_chat', guild_chat: 'global_chat', faction_chat: 'global_chat' });
// DM uses LOCK_DM_RECIPIENT. Marketplace seller lock is LOCK_MARKET_SELLER.
const PAIR_CHANNELS = Object.freeze({ dm: true });
const SURFACE_LABEL = Object.freeze({
    dm: 'a DM',
    global_chat: 'global chat',
    announcements: 'a GGs post',
    forum_post: 'a forum post',
    forum_reply: 'a forum reply',
    marketplace: 'a marketplace listing',
    marketplace_message: 'a marketplace message',
    notification: 'a notification',
    bio: 'a profile bio',
    artist_bio: 'an artist bio',
    pvp_room: 'a private PvP room',
    guild_chat: 'guild chat',
    faction_chat: 'faction chat',
});
const UID_RE = /^[A-Za-z0-9:_-]{4,128}$/;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;

// tg_<id> senders come from the Telegram bridge; an app lock does nothing there.
function failsOpen(mode) { return mode === 'open'; }

function uidOk(uid) { return typeof uid === 'string' && UID_RE.test(uid) && !NON_USER_UIDS[uid] && !/^tg_/.test(uid); }

// ctx.fieldMap renames a scanned field when the stored path is nested
// (artistProfile.bio). The value passed in ctx.data stays flat.
function writeFieldName(ctx, field) {
    return (ctx && ctx.fieldMap && ctx.fieldMap[field]) || field;
}
function storedFieldValue(doc, field, ctx) {
    const path = writeFieldName(ctx, field);
    if (!doc || typeof path !== 'string') return undefined;
    if (path.indexOf('.') === -1) return doc[path];
    const bits = path.split('.');
    let cur = doc;
    for (let i = 0; i < bits.length; i++) {
        if (!cur || typeof cur !== 'object') return undefined;
        cur = cur[bits[i]];
    }
    return cur;
}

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

// Which fields hit, and the longest run. Never returns the text. lock is
// false when every hit rests only on words read run together with no
// passing checksum: callers still keep it out of relays, but the guard
// does not delete or lock.
function scanFields(data, fields) {
    const hits = [];
    let wordCount = 0;
    let lock = false;
    function consider(field, value) {
        if (typeof value !== 'string' || !value || value === BLOCKED_TEXT) return;
        const r = seedGuard.scan(value);
        if (!r.hit) return;
        if (r.lock) lock = true;
        if (hits.indexOf(field) === -1) hits.push(field);
        if (r.wordCount > wordCount) wordCount = r.wordCount;
    }
    (fields || []).forEach(function (f) { consider(f, data ? data[f] : null); });
    // One forum post: a phrase split across the title and the body.
    const list = fields || [];
    if (data && list.indexOf('title') !== -1 && list.indexOf('body') !== -1) {
        const title = data.title;
        const body = data.body;
        if (typeof title === 'string' && title && title !== BLOCKED_TEXT
            && typeof body === 'string' && body && body !== BLOCKED_TEXT) {
            const joined = seedGuard.scan(title + ' ' + body);
            // A phrase that sits in one field is already recorded. The join
            // only adds both fields when the phrase is split across them.
            if (joined.hit && hits.indexOf('title') === -1 && hits.indexOf('body') === -1) {
                hits.push('title');
                hits.push('body');
                if (joined.lock) lock = true;
                if (joined.wordCount > wordCount) wordCount = joined.wordCount;
            }
        }
    }
    // One chat message: a phrase split across the quoted reply and the text
    // (either order). Marked on both fields, so a genuine quote alone never
    // makes this hit count as quoted-only.
    if (data && list.indexOf('replyToText') !== -1 && list.indexOf('text') !== -1) {
        const quote = data.replyToText;
        const text = data.text;
        if (typeof quote === 'string' && quote && quote !== BLOCKED_TEXT
            && typeof text === 'string' && text && text !== BLOCKED_TEXT
            && hits.indexOf('replyToText') === -1 && hits.indexOf('text') === -1) {
            const joined = seedGuard.scan(quote + ' ' + text);
            const joinedRev = joined.hit ? joined : seedGuard.scan(text + ' ' + quote);
            if (joinedRev.hit) {
                hits.push('replyToText');
                hits.push('text');
                if (joinedRev.lock) lock = true;
                if (joinedRev.wordCount > wordCount) wordCount = joinedRev.wordCount;
            }
        }
    }
    return { hits: hits, wordCount: wordCount, lock: lock };
}

// True when a scanned field still holds the writer's text. The blocked line
// and an empty field do not. A seedBlocked flag alone must not hide this.
function hasOpenScanText(data, fields) {
    return (fields || []).some(function (f) {
        const v = data ? data[f] : '';
        return typeof v === 'string' && v.length > 0 && v !== BLOCKED_TEXT;
    });
}

// Create events must not trust a client-written seedBlocked flag. That flag
// would skip the cross-message window.
function withoutClientSeedFlags(data) {
    const copy = Object.assign({}, data || {});
    delete copy.seedBlocked;
    delete copy.seedBlockedAt;
    return copy;
}

// Seller on a marketplace message is the listing's seller, never the
// client-supplied field. Missing or unreadable listing: no seller.
async function resolveMarketMessageSeller(db, data) {
    const listingId = data && typeof data.listingId === 'string' ? data.listingId : '';
    const buyer = data && typeof data.buyerUid === 'string' ? data.buyerUid : '';
    if (!/^[A-Za-z0-9]{20}$/.test(listingId)) return '';
    try {
        const snap = await db.collection('marketplace').doc(listingId).get();
        if (!snap.exists) return '';
        const seller = String((snap.data() || {}).sellerUid || '');
        if (!uidOk(seller) || seller === buyer) return '';
        return seller;
    } catch (e) { return ''; }
}

// Admin forum notice. A phrase is not copied into the notice or the email.
function forumNoticeText(post) {
    const src = post || {};
    const title = typeof src.title === 'string' ? src.title : '';
    const body = typeof src.body === 'string' ? src.body : '';
    const seed = src.seedBlocked === true
        || seedGuard.hasSeedPhrase(title)
        || seedGuard.hasSeedPhrase(body)
        || (title && body && seedGuard.hasSeedPhrase(title + ' ' + body));
    if (!seed) {
        return { seed: false, title: title, body: body.slice(0, 200), emailBody: body.slice(0, 300) };
    }
    return { seed: true, title: '', body: '', emailBody: '' };
}

function incidentId(channel, parts) {
    return ('seed_' + channel + '_' + parts.join('_')).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 300);
}

function alertText(inc) {
    if (inc.heldSummary) {
        return '\uD83D\uDEA8 More than ' + HELD_GLOBAL_MAX + ' messages with possible seed phrases were kept out of the relay this hour without deleting the post or locking the account.' +
            ' Further notices of this kind are not sent until the next hour. Review recent chat and GGs posts.';
    }
    if (inc.held) {
        // Masked sender, message id and reason only.
        return '\uD83D\uDEA8 Possible seed phrase kept out of the relay in ' + (SURFACE_LABEL[inc.channel] || 'chat') +
            '. Sender ' + (inc.senderMask || 'unknown') + ', message ' + (inc.messageId || 'unknown') +
            '. Reason: run-together list words with no checksum over the whole run. The post stays and no account was locked.' +
            ' Repeats from the same sender are not alerted again for an hour.';
    }
    if (inc.rejected) {
        return '\uD83D\uDEA8 Possible seed phrase refused in ' + (SURFACE_LABEL[inc.channel] || 'chat') + ' at ' + inc.whenEt +
            '. Sender ' + (inc.senderMask || 'unknown') + '. ' + inc.wordCount + ' words. Nothing was posted and no account was locked.';
    }
    if (inc.retryDropped) {
        // #452 N12: text only. No message, user or path is named.
        return '\uD83D\uDEA8 The seed phrase guard gave up on one ' + (inc.label || 'chat') + ' event after ' +
            (RETRY_MAX_AGE_MS / 3600000) + ' hours of failed retries, so a message may not have been checked or hidden. ' +
            'Please look at recent chat and DMs and at the function logs. Repeats from the same trigger are not alerted again for an hour.';
    }
    if (inc.previewOnly) {
        // The rules make lastSenderUid the writer of a preview, so only that
        // account is ever locked; the other person in the DM never is.
        const lockedNote = inc.lockedMasks && inc.lockedMasks.length
            ? ' The account that wrote the preview was locked: ' + inc.lockedMasks.join(', ') + '.'
            : ' No account was locked.';
        const skippedNote = inc.skippedMasks && inc.skippedMasks.length
            ? ' Not locked (admin account): ' + inc.skippedMasks.join(', ') + '.'
            : '';
        return '\uD83D\uDEA8 Possible seed phrase in a DM preview with no matching message at ' + inc.whenEt +
            '. Participants ' + (inc.senderMask || 'unknown') + ', ' + (inc.recipientMask || 'unknown') + '. ' +
            inc.wordCount + ' words. The preview was hidden.' + lockedNote + skippedNote +
            ' Repeats from the same account are not alerted again for an hour. Review in the Admin panel > Locked accounts.';
    }
    const where = SURFACE_LABEL[inc.channel] || 'chat';
    const pair = !!PAIR_CHANNELS[inc.channel] || inc.channel === 'marketplace_message';
    const accountSurface = inc.channel === 'bio' || inc.channel === 'artist_bio';
    const who = pair
        ? 'Sender ' + inc.senderMask + ', recipient ' + (inc.recipientMask || 'unknown') + '.'
        : (accountSurface ? 'Account ' : 'Sender ') + inc.senderMask + '.';
    const locked = inc.lockedMasks && inc.lockedMasks.length
        ? ' Locked: ' + inc.lockedMasks.join(', ') + '.'
        : ' No account was locked.';
    const skipped = inc.skippedMasks && inc.skippedMasks.length
        ? ' Not locked (admin account): ' + inc.skippedMasks.join(', ') + '.'
        : '';
    const removed = accountSurface ? ' The field was cleared.' : ' The message was deleted.';
    return '\uD83D\uDEA8 Possible seed phrase blocked in ' + where + ' at ' + inc.whenEt + '. ' + who +
        ' ' + inc.wordCount + ' words.' + removed + locked + skipped +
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
    // Tests pass the switch values explicitly; production uses the constants.
    const sleep = deps.sleep || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    const lockDmRecipient = typeof deps.lockDmRecipient === 'boolean' ? deps.lockDmRecipient : LOCK_DM_RECIPIENT;
    const lockMarketSeller = typeof deps.lockMarketSeller === 'boolean' ? deps.lockMarketSeller : LOCK_MARKET_SELLER;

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
                channel: inc.channel, wordCount: inc.wordCount || 0,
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
    // chat message whose stored text still matches the quote exactly. A hidden
    // original no longer has its words, and the client quotes a hidden message
    // as the blocked placeholder, so seed words quoted "from" a hidden message
    // are the sender's own text.
    // quoteParent: the collection the reply points into (faction chats pass
    // their own messages collection; everything else is global chat).
    async function quoteIsGenuine(data, quoteParent) {
        const replyTo = data && typeof data.replyTo === 'string' ? data.replyTo : '';
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(replyTo)) return false;
        try {
            const parent = quoteParent || db.collection('global_chat');
            const snap = await parent.doc(replyTo).get();
            if (!snap.exists) return false;
            const orig = snap.data() || {};
            if (orig.seedBlocked === true) return false;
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

    // Per-sender window over this sender's last WINDOW_MSGS messages (within
    // WINDOW_MS) in this channel. The record keeps message paths, server times
    // and shape codes only (seedGuard.encodeShape: which positions were list
    // words), never words or word hashes. On a hit the incident row is written
    // in the same transaction (so a retry can finish the job) and the record is
    // cleared. Returns { hit, wordCount, refs }.
    async function senderWindow(channel, senderUid, recipientUid, ref, data, atMsIn, incRef) {
        const t = atMsIn || (channel === 'global_chat' ? atMs(data.ts) : 0) || now();
        const mine = [];
        (WINDOW_FIELDS[channel] || ['text']).forEach(function (f) {
            if (typeof data[f] !== 'string' || data[f] === BLOCKED_TEXT) return;
            if (mine.length) mine.push({ c: 0, w: '|' }); // fields never join into one run
            mine.push.apply(mine, seedGuard.tokenStream(data[f]));
        });
        const shape = seedGuard.seedTokens(mine);
        const entry = { path: ref.path, at: t, s: seedGuard.encodeShape(shape.slice(-64)) };
        const winRef = db.collection(WINDOWS).doc(((WINDOW_GROUP[channel] || channel) + '_' + senderUid).replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 300));
        return db.runTransaction(async function (tx) {
            const snap = await tx.get(winRef);
            const prev = snap.exists && Array.isArray((snap.data() || {}).entries) ? snap.data().entries : [];
            const kept = prev.filter(function (e) {
                return e && typeof e.path === 'string' && e.path !== ref.path && typeof e.s === 'string' && Math.abs(t - (e.at || 0)) <= WINDOW_KEEP_MS;
            });
            const all = kept.concat([entry]).sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
            const recent = all.slice(-seedGuard.WINDOW_MSGS);
            const res = seedGuard.windowHit(recent.map(function (e) {
                return { at: e.at, stream: e === entry ? shape : seedGuard.decodeShape(e.s) };
            }));
            const refs = res.hit ? res.msgs.map(function (i) { return recent[i].path; }) : [];
            if (res.hit) {
                tx.set(incRef, {
                    type: REASON,
                    channel: channel,
                    messagePath: ref.path,
                    windowPaths: refs,
                    senderUid: uidOk(senderUid) ? senderUid : null,
                    recipientUid: uidOk(recipientUid) ? recipientUid : null,
                    wordCount: res.wordCount,
                    fields: ['window'],
                    splitAcrossMessages: true,
                    quotedOnly: false,
                    createdAt: FieldValue.serverTimestamp(),
                    createdAtMs: now(),
                }, { merge: true });
                tx.set(winRef, { entries: [], updatedAtMs: now(), expireAt: new Date(now() + WINDOW_KEEP_MS) });
            } else {
                tx.set(winRef, { entries: all.slice(-seedGuard.WINDOW_MSGS), updatedAtMs: now(), expireAt: new Date(now() + WINDOW_KEEP_MS) });
            }
            return { hit: res.hit, wordCount: res.wordCount, refs: refs };
        });
    }

    // Hide a DM conversation's lastMessage when it is (a prefix of) the message
    // that was just hidden, or still shows a likely phrase. Transactional so a
    // newer preview is never overwritten. originals = the hidden message's own
    // text and caption (empty when only the phrase test applies); hiddenAlready
    // adds a 6+ list-word test for a retry, when the message no longer holds its
    // words. Returns an error to retry on, or null.
    async function hideConvoPreview(convoRef, originals, hiddenAlready) {
        try {
            await db.runTransaction(async function (tx) {
                const snap = await tx.get(convoRef);
                if (!snap.exists) return;
                const last = (snap.data() || {}).lastMessage;
                if (typeof last !== 'string' || !last || last === BLOCKED_TEXT) return;
                const own = (originals || []).some(function (o) {
                    return typeof o === 'string' && o && o !== BLOCKED_TEXT && (last === o || last === o.substring(0, 100));
                });
                const phrase = seedGuard.hasSeedPhrase(last) || (hiddenAlready === true && seedGuard.listRun(last) >= 6);
                if (!own && !phrase) return;
                tx.update(convoRef, { lastMessage: BLOCKED_TEXT });
            });
            return null;
        } catch (e) {
            const msg = String((e && (e.code || e.message)) || '');
            if (/NOT_FOUND|not-found|^5$/.test(msg) || (e && e.code === 5)) return null;
            console.warn('[seedGuard] convo preview redact failed');
            return e;
        }
    }

    function convoPathOf(p) {
        const m = /^(dm_conversations\/[A-Za-z0-9_-]+)\/messages\/[^/]+$/.exec(String(p || ''));
        return m ? m[1] : null;
    }

    // Posts are deleted as soon as the phrase is detected, before the lock
    // and the admin alert. A profile bio is a field on the user document,
    // so only that field is cleared. A DM preview is the conversation's last
    // line; the conversation stays and the line is replaced from memory.
    const DELETE_POST = Object.freeze({
        global_chat: true, announcements: true, dm: true, forum_post: true, forum_reply: true,
        marketplace: true, marketplace_message: true, notification: true,
        pvp_room: true,
        guild_chat: true,
        faction_chat: true,
    });

    function isMissingDoc(e) {
        const msg = String((e && (e.code || e.message)) || '');
        return /NOT_FOUND|not-found|^5$/.test(msg) || (e && e.code === 5);
    }

    // Last-resort hide when a delete cannot finish yet (a preview cleanup
    // still needs the document, or the delete itself failed). The words are
    // replaced so a retry can see seedBlocked and finish the real delete.
    // Faction chat: the admin copy (no text) and the delete go in one batch.
    // Returns true when it handled the path.
    async function seedCopyBeforeHide(path) {
        if (/^guilds\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) {
            const gl = require('./guilds');
            if (typeof gl.recordSeedHidden === 'function') await gl.recordSeedHidden(db, path, now());
            return;
        }
        if (!/^faction_chats\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) return;
        const fc = require('./factionChats');
        if (typeof fc.recordSeedHidden === 'function') await fc.recordSeedHidden(db, path, now());
    }

    async function seedCopyInstead(path) {
        if (/^guilds\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) {
            const gl = require('./guilds');
            if (typeof gl.recordSeedRemoval !== 'function') return false;
            return gl.recordSeedRemoval(db, path, now());
        }
        if (!/^faction_chats\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) return false;
        const fc = require('./factionChats');
        if (typeof fc.recordSeedRemoval !== 'function') return false;
        return fc.recordSeedRemoval(db, path, now());
    }

    // Adds the no-text admin copy of a faction chat message to the batch that
    // deletes it, so the copy and the delete commit together.
    async function addSeedCopy(batch, path, fallback) {
        if (/^guilds\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) {
            const gl = require('./guilds');
            if (typeof gl.buildSeedCopy !== 'function') return;
            let gm = fallback || {};
            try {
                const gs = await db.doc(path).get();
                if (gs && gs.exists) gm = gs.data() || {};
            } catch (e) { /* use the event data */ }
            const gc = gl.buildSeedCopy(path, gm, now());
            if (gc) batch.set(db.collection(gl.GUILD_DELETED_COPIES).doc(gc.id), gc.doc);
            return;
        }
        if (!/^faction_chats\/[^/]+\/messages\/[^/]+$/.test(String(path || ''))) return;
        const fc = require('./factionChats');
        if (typeof fc.buildSeedCopy !== 'function') return;
        let m = fallback || {};
        try {
            const snap = await db.doc(path).get();
            if (snap && snap.exists) m = snap.data() || {};
        } catch (e) { /* use the event data */ }
        const c = fc.buildSeedCopy(path, m, now());
        if (c) batch.set(db.collection(fc.DELETED_COPIES).doc(c.id), c.doc);
    }

    async function hideDoc(channel, ctx, path, docData) {
        try { await seedCopyBeforeHide(path); } catch (e) { return e; }
        const fields = SCAN_FIELDS[channel] || ['text'];
        const d = docData || {};
        const patch = {};
        fields.forEach(function (f) {
            const v = (path === (ctx.ref && ctx.ref.path) && typeof d[f] === 'string') ? d[f] : storedFieldValue(d, f, ctx);
            if (typeof v !== 'string' || !v || v === BLOCKED_TEXT) return;
            const listy = seedGuard.tokenStream(v).some(function (tk) { return tk.c !== 0; });
            if (listy) patch[writeFieldName(ctx, f)] = BLOCKED_TEXT;
        });
        if (!Object.keys(patch).length && d.seedBlocked === true) return null;
        patch.seedBlocked = true;
        patch.seedBlockedAt = FieldValue.serverTimestamp();
        try {
            await db.doc(path).update(patch);
            return null;
        } catch (e) {
            if (isMissingDoc(e)) return null;
            return e;
        }
    }

    // Delete one posted document, or clear a bio field. A missing document
    // is already gone. Returns an error when the drop did not finish.
    async function dropOne(channel, ctx, path) {
        try {
            if (DELETE_POST[channel]) {
                if (await seedCopyInstead(path)) return null;
                await db.doc(path).delete();
                return null;
            }
            if (channel === 'bio' || channel === 'artist_bio') {
                await db.doc(path).update({ [writeFieldName(ctx, 'bio')]: '' });
            }
            return null;
        } catch (e) {
            if (isMissingDoc(e)) return null;
            return e;
        }
    }

    // Drop every message a split phrase covers. The triggering message is
    // first. Another DM's preview is cleaned before that message is deleted,
    // because the preview match needs the original text. If that cleanup
    // fails, the message is hidden and kept so the retry can finish it.
    // Returns { error, held }. held means a post is still in the database.
    async function dropPostedWindow(channel, ctx, paths) {
        const order = [ctx.ref.path].concat((paths || []).filter(function (p) { return p !== ctx.ref.path; }));
        let firstError = null;
        let held = false;
        for (let i = 0; i < order.length; i++) {
            const p = order[i];
            try {
                let d = null;
                if (p === ctx.ref.path) d = ctx.data || {};
                else {
                    const snap = await db.doc(p).get();
                    if (!snap.exists) continue;
                    d = snap.data() || {};
                }
                // #452 N10: a DM window can reach into other conversations. The
                // newest message's conversation is cleaned by handleMessage;
                // clean the others here, before this message is deleted (the
                // original is needed to recognise the preview as its own).
                let previewError = null;
                if (channel === 'dm' && p !== ctx.ref.path) {
                    const cp = convoPathOf(p);
                    if (cp && !(ctx.convoRef && ctx.convoRef.path === cp)) {
                        previewError = await hideConvoPreview(db.doc(cp), [d.text, d.caption], d.seedBlocked === true);
                        if (previewError && !firstError) firstError = previewError;
                    }
                }
                if (previewError) {
                    held = true;
                    const herr = await hideDoc(channel, ctx, p, d);
                    if (herr && !firstError) firstError = herr;
                    continue;
                }
                const derr = await dropOne(channel, ctx, p);
                if (derr) {
                    held = true;
                    if (!firstError) firstError = derr;
                    const herr = await hideDoc(channel, ctx, p, d);
                    if (herr && !firstError) firstError = herr;
                }
            } catch (e) {
                if (isMissingDoc(e)) continue;
                held = true;
                if (!firstError) firstError = e;
            }
        }
        return { error: firstError, held: held };
    }

    function postedPaths(inc, ctx, windowInfo) {
        if (windowInfo && Array.isArray(windowInfo.refs) && windowInfo.refs.length) return windowInfo.refs;
        if (inc && Array.isArray(inc.windowPaths) && inc.windowPaths.length) return inc.windowPaths;
        return ctx && ctx.ref ? [ctx.ref.path] : [];
    }
    async function removePosted(channel, ctx, paths) {
        const list = [];
        (paths || []).forEach(function (p) {
            if (typeof p === 'string' && p && list.indexOf(p) === -1) list.push(p);
        });
        let firstError = null;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            try {
                if (DELETE_POST[channel]) {
                    if (!(await seedCopyInstead(p))) await db.doc(p).delete();
                } else if (channel === 'bio' || channel === 'artist_bio') {
                    await db.doc(p).update({ [writeFieldName(ctx, 'bio')]: '' });
                }
            } catch (e) {
                const msg = String((e && (e.code || e.message)) || '');
                if (/NOT_FOUND|not-found|^5$/.test(msg) || (e && e.code === 5)) continue;
                if (!firstError) firstError = e;
            }
        }
        return firstError;
    }

    // A removed or hidden faction chat message must not stay visible through
    // its pin copy or the quotes on replies. Runs after every drop, including
    // repeats, and is safe to run twice. A failure is thrown so the retry
    // finishes it. Only faction chat message paths are touched.
    async function scrubFactionCopies(channel, paths) {
        if (channel !== 'faction_chat' && channel !== 'global_chat' && channel !== 'announcements') return;
        const list = (paths || []).filter(function (p) { return typeof p === 'string' && p; });
        if (!list.length) return;
        await require('./factionChats').scrubRemovedPaths(db, list);
    }

    // ctx: { channel: 'global_chat'|'dm'|'dm_preview', ref, data, senderUid,
    //        recipientUid, convoRef (dm), ids: [..] }
    async function handleMessage(ctx) {
        const channel = ctx.channel;
        const data = ctx.freshCreate ? withoutClientSeedFlags(ctx.data || {}) : (ctx.data || {});
        const fields = SCAN_FIELDS[channel] || ['text'];
        const scan = scanFields(data, fields);
        const id = incidentId(channel, ctx.ids || []);
        const incRef = db.collection(INCIDENTS).doc(id);
        if (channel === 'dm_preview') return handlePreview(ctx);
        // Run-together words with no passing checksum: kept out of relays by
        // the callers, but not deleted and no lock.
        if (scan.hits.length && !scan.lock) {
            await alertHeld(channel, ctx, scan);
            return { hit: true, redacted: false, lockSkipped: true };
        }
        let windowInfo = null;
        // A document already marked seedBlocked still joins the split check
        // when a scanned field holds text other than empty or the blocked line.
        // That is an edit after an unlock. The blocked line itself does not.
        if (!scan.hits.length && hasOpenScanText(data, fields)) {
            // Not a hit on its own: check the sender's recent messages together.
            if (!uidOk(ctx.senderUid)) return { hit: false };
            // A retry after a window hit finds the incident written with it.
            const prevInc = await incRef.get();
            const pv = prevInc.exists ? (prevInc.data() || {}) : null;
            if (pv && pv.splitAcrossMessages === true && Array.isArray(pv.windowPaths)) {
                windowInfo = { hit: true, wordCount: pv.wordCount || 0, refs: pv.windowPaths };
            } else {
                try { windowInfo = await senderWindow(channel, ctx.senderUid, ctx.recipientUid, ctx.ref, data, ctx.atMs || 0, incRef); }
                catch (e) {
                    // Rethrow so the trigger (retry: true) runs again; a silent
                    // miss would let a split phrase through.
                    console.warn('[seedGuard] window check failed');
                    throw e;
                }
                if (!windowInfo.hit) return { hit: false };
            }
        }

        const quotedOnly = scan.hits.length > 0 && scan.hits.every(function (f) { return f === 'replyToText'; })
            && await quoteIsGenuine(data, ctx.quoteParent);

        // Delete as soon as the phrase is detected, before the lock and the
        // admin alert. Single message: the incident row and the delete (or
        // the bio clear) commit together. Split phrase: the incident row was
        // written with the window hit; each covered message is then deleted.
        // held means a post is still stored, so the lock waits for the retry.
        let dropError = null;
        let dropHeld = false;
        if (windowInfo) {
            const dropped = await dropPostedWindow(channel, ctx, windowInfo.refs);
            dropError = dropped.error;
            dropHeld = dropped.held === true;
        } else if (scan.hits.length) {
            const incident = {
                type: REASON,
                channel: channel,
                messagePath: ctx.ref.path,
                senderUid: uidOk(ctx.senderUid) ? ctx.senderUid : null,
                recipientUid: uidOk(ctx.recipientUid) ? ctx.recipientUid : null,
                wordCount: scan.wordCount || 0,
                fields: scan.hits,
                splitAcrossMessages: false,
                quotedOnly: quotedOnly,
                createdAt: FieldValue.serverTimestamp(),
                createdAtMs: now(),
            };
            const batch = db.batch();
            if (DELETE_POST[channel]) {
                await addSeedCopy(batch, ctx.ref.path, data);
                batch.delete(ctx.ref);
            }
            else if (channel === 'bio' || channel === 'artist_bio') {
                batch.update(ctx.ref, { [writeFieldName(ctx, 'bio')]: '' });
            }
            batch.set(incRef, incident, { merge: true });
            try {
                await batch.commit();
            } catch (e) {
                if (isMissingDoc(e)) {
                    try { await incRef.set(incident, { merge: true }); }
                    catch (e2) { dropError = e2; dropHeld = true; }
                } else {
                    dropError = e;
                    dropHeld = true;
                    try { await incRef.set(incident, { merge: true }); }
                    catch (e2) { /* the retry writes it again */ }
                    const herr = await hideDoc(channel, ctx, ctx.ref.path, data);
                    if (herr && !dropError) dropError = herr;
                }
            }
        }
        if ((scan.hits.length || windowInfo) && ctx.convoRef) {
            // Single hit: hide the preview if it shows a phrase. Window hit: also
            // hide it when it is this message's own text (the second half).
            // The post may already be gone; the match uses this event's text.
            const perr = await hideConvoPreview(ctx.convoRef, windowInfo ? [data.text] : [], false);
            if (perr && !dropError) dropError = perr;
        }

        const incSnap = await incRef.get();
        const inc = incSnap.exists ? (incSnap.data() || {}) : null;
        if (!inc) {
            if (dropError) throw dropError;
            return { hit: true, redacted: scan.hits.length > 0 };
        }
        // A retry that already locked and alerted still removes a post the
        // first delete missed, and still finishes a preview cleanup.
        if (inc.locksDone && inc.alerted) {
            const removeError = await removePosted(channel, ctx, postedPaths(inc, ctx, windowInfo));
            if (removeError || dropError) throw removeError || dropError;
            await scrubFactionCopies(channel, postedPaths(inc, ctx, windowInfo));
            return { hit: true, redacted: true, removed: true, repeat: true };
        }
        // The event no longer carries the phrase (already deleted, or hidden
        // after a failed delete). Finish that delete before the lock.
        if (!windowInfo && !scan.hits.length) {
            const removeError = await removePosted(channel, ctx, postedPaths(inc, ctx, windowInfo));
            if (removeError) { dropError = removeError; dropHeld = true; }
        }
        // A post still stored, or a preview that must be cleaned before that
        // post can be deleted: retry before locking or alerting.
        if (dropHeld) throw dropError || new Error('seed phrase post still stored');
        if (scan.hits.length || windowInfo) {
            await scrubFactionCopies(channel, windowInfo ? windowInfo.refs : postedPaths(inc, ctx, null));
        }

        const senderUid = inc.senderUid;
        const recipientUid = inc.recipientUid;
        const senderName = await usernameOf(senderUid);
        const showRecipient = PAIR_CHANNELS[channel] || channel === 'marketplace_message';
        const recipientName = showRecipient ? await usernameOf(recipientUid) : '';
        // The writer is always a lock target, including a reply whose only
        // hit is a genuine quote of an earlier message. That reply's author
        // posted the phrase. The original author is locked by the original
        // message's own trigger. A DM locks the other person when
        // LOCK_DM_RECIPIENT is true, and a marketplace message locks the
        // listing seller when LOCK_MARKET_SELLER is true. Neither of those
        // pair locks applies to a quote-only hit. Admin accounts are skipped
        // below, same as every other channel.
        const targets = [senderUid];
        if (PAIR_CHANNELS[channel] && lockDmRecipient && inc.quotedOnly !== true) targets.push(recipientUid);
        if (channel === 'marketplace_message' && lockMarketSeller && inc.quotedOnly !== true) targets.push(recipientUid);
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
                channel: channel,
                wordCount: inc.wordCount || scan.wordCount,
                whenEt: etStamp(inc.createdAtMs || now()),
                senderMask: maskName(senderName),
                recipientMask: showRecipient ? maskName(recipientName) : null,
                lockedMasks: lockedMasks,
                skippedMasks: skippedMasks,
            });
            await incRef.set({ alerted: true, alertedAtMs: now(), alertCounts: alert }, { merge: true });
        }
        // The post is already gone. A preview that failed after that delete
        // still retries, without leaving the phrase up during the lock.
        if (dropError) throw dropError;
        return { hit: true, redacted: scan.hits.length > 0 || !!windowInfo, removed: true, lockedUids: lockedUids, alert: alert };
    }

    // DM conversation preview (lastMessage on dm_conversations/{cid}). The
    // preview is hidden at once. The rules make lastSenderUid the account that
    // wrote it (whoever changes lastMessage must name themselves), and no
    // server code writes lastMessage, so lastSenderUid is trusted here as the
    // writer. When the newest real message (senderUid is rule-checked) carries
    // the phrase, or a hidden one was just created by the same account, the
    // message trigger owns the lock and alert. Otherwise (#452 N8):
    //  - only the writer is locked, never the other person in the DM (an admin
    //    writer is skipped, as everywhere), and
    //  - the incident id is per writer per hour, so a flood of preview writes
    //    gives one incident and one alert an hour, not one per write.
    //    The incident is claimed with create() before the 4-second wait, so
    //    writes that arrive at the same moment also give one (#452 N13).
    // ctx: { ref, data, participants, latestMessage, latestMessageAtMs, atMs, ids }
    async function handlePreview(ctx) {
        const data = ctx.data || {};
        const scan = scanFields(data, SCAN_FIELDS.dm_preview);
        if (!scan.hits.length) return { hit: false };
        const hitText = data.lastMessage;
        await db.runTransaction(async function (tx) {
            const cur = await tx.get(ctx.ref);
            if (!cur.exists) return;
            if ((cur.data() || {}).lastMessage !== hitText) return; // already replaced
            tx.update(ctx.ref, { lastMessage: BLOCKED_TEXT, previewSeedBlockedAt: FieldValue.serverTimestamp() });
        });
        if (!scan.lock) return { hit: true, redacted: true, lockSkipped: true };
        const participants = Array.isArray(ctx.participants) ? ctx.participants : [];
        const latest = ctx.latestMessage || null;
        const writer = typeof data.lastSenderUid === 'string' ? data.lastSenderUid : '';
        const writerOk = uidOk(writer) && participants.indexOf(writer) !== -1;
        // #452 N9: a newest message that is already hidden only backs this
        // preview when it was created right around the preview write. An old
        // hidden message (its incident long finished) must not swallow a new
        // phrase preview. A newest message that still carries the phrase is
        // being handled by its own trigger.
        const previewMs = ctx.atMs || now();
        const latestMs = Number(ctx.latestMessageAtMs) || 0;
        const isBacked = function (msg, msgMs) {
            const same = !!(msg && participants.indexOf(msg.senderUid) !== -1 && msg.senderUid === writer);
            return same && (
                scanFields(msg, SCAN_FIELDS.dm).hits.length > 0
                || (msg.seedBlocked === true && msgMs > 0 && Math.abs(previewMs - msgMs) <= PREVIEW_BACKED_MS));
        };
        let backed = isBacked(latest, latestMs);
        if (backed) return { hit: true, redacted: true, lockedUids: [], backedByMessage: true };
        // #452 N13: claim the per-writer-per-hour incident BEFORE the wait, with
        // create(), so parallel preview writes (the wait widens the window) give
        // one incident, one lock and one alert, not one per write. The claim is
        // marked working so the other writes return at once.
        // #452 N16: if that claim is left unfinished (the winner threw, and
        // working was cleared), a later event finishes the lock and the alert
        // once. A claim that is still working is left to its owner.
        // #452 N17: an admin unlock inside the same hour is a new offence. The
        // finished incident stays; the next preview uses the next id and locks
        // and alerts again. A writer who is still locked is not alerted again.
        const bucket = Math.floor(now() / PREVIEW_ALERT_BUCKET_MS);
        const eventId = String((ctx.ids && ctx.ids[2]) || '').slice(0, 120);
        const baseParts = [writerOk ? writer : (ctx.ids && ctx.ids[0]) || 'unknown', 'preview', String(bucket)];
        async function unlockedAgain(prevDoc) {
            if (!writerOk) return false;
            if (!prevDoc || !Array.isArray(prevDoc.lockedUids) || prevDoc.lockedUids.indexOf(writer) === -1) return false;
            try { return !(await isLocked(db, writer)); }
            catch (e) { return false; }
        }
        let id = '';
        let incRef = null;
        let claimed = false;
        let prev = {};
        for (let gen = 0; gen < 8; gen++) {
            const parts = gen === 0 ? baseParts : baseParts.concat(['r' + gen]);
            id = incidentId('dm_preview', parts);
            incRef = db.collection(INCIDENTS).doc(id);
            try {
                await incRef.create({
                    type: REASON, channel: 'dm_preview', messagePath: ctx.ref.path,
                    senderUid: writerOk ? writer : null, recipientUid: null, wordCount: scan.wordCount,
                    fields: scan.hits, splitAcrossMessages: false, quotedOnly: false, previewOnly: true,
                    locksDone: false, lockedUids: [], claimEvent: eventId, working: true,
                    createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
                });
                claimed = true;
                prev = {};
                break;
            } catch (e) {
                if (!(e && (e.code === 6 || /already exists/i.test(String(e.message || ''))))) throw e; // trigger retries
                const have = await incRef.get();
                prev = have.exists ? (have.data() || {}) : {};
                if (prev.locksDone === true && prev.alerted === true && await unlockedAgain(prev)) continue;
                claimed = false;
                break;
            }
        }
        let hold = false;
        const release = async function () {
            if (!hold || !incRef) return;
            hold = false;
            try {
                await db.runTransaction(async function (tx) {
                    const s = await tx.get(incRef);
                    if (!s.exists) return;
                    const d = s.data() || {};
                    if (d.locksDone === true && d.alerted === true) return;
                    const owner = d.finishEvent || d.claimEvent || '';
                    if (owner !== eventId || d.working !== true) return;
                    tx.set(incRef, { working: false }, { merge: true });
                });
            } catch (e2) { /* the same event's retry can finish a stuck claim */ }
        };
        try {
            if (!claimed) {
                const took = await db.runTransaction(async function (tx) {
                    const s = await tx.get(incRef);
                    if (!s.exists) return 'missing';
                    const d = s.data() || {};
                    if (d.backedByMessage === true) return 'backed';
                    if (d.locksDone === true && d.alerted === true) return 'done';
                    const owner = d.finishEvent || d.claimEvent || '';
                    if (d.working === true && owner && owner !== eventId) return 'busy';
                    tx.set(incRef, { working: true, finishEvent: eventId }, { merge: true });
                    return 'go';
                });
                if (took === 'backed') return { hit: true, redacted: true, lockedUids: [], backedByMessage: true, repeat: true };
                if (took !== 'go') {
                    return { hit: true, redacted: true, lockedUids: prev.lockedUids || [], previewOnly: true, repeat: true };
                }
                const again = await incRef.get();
                prev = again.exists ? (again.data() || {}) : prev;
            }
            hold = true;
            // #452 N11: the client writes the preview first and the message a moment
            // later. The preview is hidden already, so wait a few seconds and read
            // the newest message once more before locking and alerting from the
            // preview alone; if the message is there its trigger owns the lock and
            // the one alert, and this incident is only marked as backed by it.
            // Nothing found, or any error: carry on exactly as before (detection is
            // never skipped).
            if (typeof ctx.refetchLatest === 'function') {
                try {
                    await sleep(PREVIEW_RECHECK_MS);
                    const again = await ctx.refetchLatest();
                    if (again && again.message) backed = isBacked(again.message, Number(again.atMs) || 0);
                } catch (e) { backed = false; }
            }
            if (backed) {
                await incRef.set({ backedByMessage: true, backedAtMs: now(), working: false }, { merge: true });
                hold = false;
                return { hit: true, redacted: true, lockedUids: [], backedByMessage: true };
            }
            const freshSnap = await incRef.get();
            const fresh = freshSnap.exists ? (freshSnap.data() || {}) : {};
            if (fresh.backedByMessage === true) {
                hold = false;
                return { hit: true, redacted: true, lockedUids: [], backedByMessage: true, repeat: true };
            }
            if (fresh.locksDone === true && fresh.alerted === true) {
                hold = false;
                return { hit: true, redacted: true, lockedUids: fresh.lockedUids || [], previewOnly: true, repeat: true };
            }
            const names = [];
            for (let i = 0; i < participants.length && i < 2; i++) names.push(maskName(await usernameOf(participants[i])));
            const lockedMasks = [];
            const skippedMasks = [];
            let lockedUids = fresh.lockedUids || [];
            if (fresh.locksDone !== true) {
                lockedUids = [];
                if (writerOk) {
                    const wName = await usernameOf(writer);
                    if (await isAdminAccount(writer)) skippedMasks.push(maskName(wName));
                    else { await lockAccount(writer, id, wName); lockedUids.push(writer); lockedMasks.push(maskName(wName)); }
                }
                await incRef.set({ locksDone: true, lockedUids: lockedUids, lockedMasks: lockedMasks, skippedMasks: skippedMasks }, { merge: true });
            }
            let alert = null;
            if (fresh.alerted !== true) {
                alert = await alertAdmins({
                    id: id, channel: 'dm', previewOnly: true, wordCount: fresh.wordCount || scan.wordCount,
                    whenEt: etStamp(fresh.createdAtMs || prev.createdAtMs || now()),
                    senderMask: names[0] || 'unknown', recipientMask: names[1] || 'unknown',
                    lockedMasks: lockedMasks.length ? lockedMasks : (fresh.lockedMasks || []),
                    skippedMasks: skippedMasks.length ? skippedMasks : (fresh.skippedMasks || []),
                });
                await incRef.set({ alerted: true, alertedAtMs: now(), alertCounts: alert, working: false }, { merge: true });
            } else {
                await incRef.set({ working: false }, { merge: true });
            }
            hold = false;
            return { hit: true, redacted: true, lockedUids: lockedUids, previewOnly: true, alert: alert };
        } finally {
            await release();
        }
    }

    // #452 N12: the retry cutoff dropped an event. Alert admins with text only
    // (no message data), once per trigger per hour.
    async function alertRetryDrop(label) {
        const lab = String(label || 'chat').replace(/[^A-Za-z0-9 ]/g, '').slice(0, 40) || 'chat';
        const id = incidentId('retry_dropped', [lab, String(Math.floor(now() / PREVIEW_ALERT_BUCKET_MS))]);
        try {
            await db.collection(INCIDENTS).doc(id).create({
                type: 'retry_dropped', channel: 'retry_dropped', label: lab,
                createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
            });
        } catch (e) {
            if (e && (e.code === 6 || /already exists/i.test(String(e.message || '')))) return { repeat: true };
            // Could not record it: alert anyway, an extra alert is better than none.
        }
        return alertAdmins({ id: id, channel: 'retry_dropped', retryDropped: true, label: lab, wordCount: 0 });
    }

    // A hit that only blocks the relay (run-together words with no checksum
    // over the whole run): the post stays and nobody is locked, but admins
    // hear about it once per sender per hour. The claim uses create(), so
    // parallel events give one alert.
    async function claimOnce(id, data) {
        try {
            await db.collection(INCIDENTS).doc(id).create(data);
            return true;
        } catch (e) {
            if (e && (e.code === 6 || /already exists/i.test(String(e.message || '')))) return false;
            throw e;
        }
    }

    // Global cap on block-only alerts: at most HELD_GLOBAL_MAX per clock hour
    // across all senders and channels. Returns the slot taken (0..MAX-1), or
    // -1 when the hour is full.
    async function takeHeldSlot(bucket) {
        for (let i = 0; i < HELD_GLOBAL_MAX; i++) {
            if (await claimOnce(incidentId('held', ['slot', String(bucket), String(i)]), {
                type: REASON, channel: 'held_slot', heldOnly: true, senderUid: null,
                createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
            })) return i;
        }
        return -1;
    }

    async function alertHeld(channel, ctx, scan) {
        try {
            const sender = uidOk(ctx.senderUid) ? ctx.senderUid : '';
            const bucket = Math.floor(now() / PREVIEW_ALERT_BUCKET_MS);
            const id = incidentId(channel, ['held', sender || (ctx.ref && ctx.ref.id) || 'unknown', String(bucket)]);
            // heldSenderUid, not senderUid: the relay's sender flag reads
            // senderUid, and a block-only hit must not drop the sender's other
            // relay lines.
            if (!await claimOnce(id, {
                type: REASON, channel: channel, messagePath: ctx.ref ? ctx.ref.path : null,
                heldSenderUid: sender || null, heldOnly: true, wordCount: scan.wordCount || 0,
                createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
            })) return { repeat: true };
            const slot = await takeHeldSlot(bucket);
            if (slot === -1) {
                // Hour is full: one summary line for the hour, then nothing more.
                if (await claimOnce(incidentId('held', ['summary', String(bucket)]), {
                    type: REASON, channel: 'held_summary', heldOnly: true, senderUid: null,
                    createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
                })) {
                    await alertAdmins({ id: incidentId('held', ['summary', String(bucket)]), channel: channel, heldSummary: true });
                    return { summary: true };
                }
                return { capped: true };
            }
            const name = await usernameOf(sender);
            await alertAdmins({ id: id, channel: channel, held: true, senderMask: maskName(name),
                messageId: String((ctx.ref && ctx.ref.id) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) });
            return { alerted: true };
        } catch (e) {
            console.warn('[seedGuard] held alert failed');
            return { error: true };
        }
    }

    // A server check refused the text before anything was stored (nachoAnnounce).
    // Admins still hear about it; nothing is locked because nothing was posted.
    async function alertRejected(channel, senderUid, wordCount) {
      try {
        // Same global cap as block-only alerts (#487 QA): at most
        // HELD_GLOBAL_MAX per clock hour across held and refused posts, then
        // one summary for the hour.
        const bucket = Math.floor(now() / PREVIEW_ALERT_BUCKET_MS);
        const slot = await takeHeldSlot(bucket);
        if (slot === -1) {
            if (await claimOnce(incidentId('held', ['summary', String(bucket)]), {
                type: REASON, channel: 'held_summary', heldOnly: true, senderUid: null,
                createdAt: FieldValue.serverTimestamp(), createdAtMs: now(),
            })) {
                await alertAdmins({ id: incidentId('held', ['summary', String(bucket)]), channel: channel, heldSummary: true });
                return { summary: true };
            }
            return { capped: true };
        }
        const name = await usernameOf(senderUid);
        return alertAdmins({
            id: incidentId(channel, ['rejected', String(now())]),
            channel: channel, rejected: true, wordCount: wordCount || 0,
            whenEt: etStamp(now()), senderMask: maskName(name),
        });
      } catch (e) {
        console.warn('[seedGuard] refused alert failed');
        return { error: true };
      }
    }

    return { handleMessage: handleMessage, handlePreview: handlePreview, lockAccount: lockAccount, alertAdmins: alertAdmins, alertRetryDrop: alertRetryDrop, alertRejected: alertRejected, alertHeld: alertHeld };
}

// #452 N7: a guard trigger has retry: true so a failed window check or
// redaction runs again. A persistent error would retry for days, so an event
// older than RETRY_MAX_AGE_MS is logged and dropped instead. eventTime is the
// CloudEvent time (ISO string); a missing or bad time keeps the retry.
async function withRetryCutoff(eventTime, fn, nowMs, onDrop) {
    try { return await fn(); }
    catch (e) {
        const t = Date.parse(String(eventTime || ''));
        const n = typeof nowMs === 'number' ? nowMs : Date.now();
        if (t && n - t > RETRY_MAX_AGE_MS) {
            console.error('[seedGuard] giving up on an event older than ' + (RETRY_MAX_AGE_MS / 3600000) + 'h');
            // #452 N12: tell the admins (text only). A failing alert must not
            // turn the drop back into a retry.
            if (typeof onDrop === 'function') { try { await onDrop(); } catch (e2) { console.error('[seedGuard] drop alert failed'); } }
            return null;
        }
        throw e;
    }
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
    const failOpen = failsOpen(typeof o.failMode === 'string' ? o.failMode : LOCK_READ_FAIL_MODE);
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
        if (readFailed && !failOpen) {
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
                    if (!failOpen) throw new o.HttpsError('unavailable', 'Could not check your account. Please try again.');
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
        'activateSpamHasher', 'pvpCreateMatch', 'requestTipInvoice', 'nachoAnnounce',
        // #322 N-1 (Red Team): seed-locked accounts cannot buy Premium, claim a
        // Premium purchase by email, or claim the Premium allowance.
        // createPremiumPortal is deliberately NOT listed so a locked user can
        // still cancel a subscription (see index.js).
        'createPremiumCheckout', 'claimPremiumByEmail', 'claimPremiumAllowance'];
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
            // The sender's cross-message window records (shape codes only).
            ['global_chat', 'dm', 'forum_post', 'forum_reply', 'marketplace', 'marketplace_message', 'notification', 'bio', 'artist_bio'].forEach(function (ch) {
                tx.delete(db.collection(WINDOWS).doc((ch + '_' + uid).replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 300)));
            });
            return true;
        });
        return { ok: true, changed: changed };
    });
}

module.exports = {
    LOCK_DM_RECIPIENT: LOCK_DM_RECIPIENT,
    LOCK_MARKET_SELLER: LOCK_MARKET_SELLER,
    LOCK_READ_FAIL_MODE: LOCK_READ_FAIL_MODE,
    withoutClientSeedFlags: withoutClientSeedFlags,
    resolveMarketMessageSeller: resolveMarketMessageSeller,
    forumNoticeText: forumNoticeText,
    failsOpen: failsOpen,
    withRetryCutoff: withRetryCutoff,
    RETRY_MAX_AGE_MS: RETRY_MAX_AGE_MS,
    PREVIEW_BACKED_MS: PREVIEW_BACKED_MS,
    PREVIEW_RECHECK_MS: PREVIEW_RECHECK_MS,
    WINDOWS: WINDOWS,
    WINDOW_FIELDS: WINDOW_FIELDS,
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
