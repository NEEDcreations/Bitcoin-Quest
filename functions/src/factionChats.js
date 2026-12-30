'use strict';

// Faction Chats (Jan 3, 2027 launch). Phil's Nov 23 rules:
//   - the Global Chat dropdown adds a Cyber Hornets chat and a Honey Badgers chat
//   - a signed-in (non-anonymous) player sees and posts only in their own
//     faction's chat (plus Global); admins (admin token claim) see and post in all
//   - global chat features carry over: replies, reactions, delete, pin, the seed
//     phrase guard, profanity masking, hate/scam/spam refusal and link blocking
//   - each faction has a Leader for the month (ET calendar month, YYYY-MM) who
//     picks 2 to 5 Officers from the same faction; the Leader and Officers can
//     delete, pin and post links in their own faction chat only
//
// The client is hostile. Every write runs here in one Firestore transaction
// that re-reads the caller, the leadership doc and the rate row. Firestore rules
// deny every client write to these collections and gate reads by the caller's
// current profile faction, so a faction switch loses the old chat at once.
//
// Monthly Leader: assigned by an admin (setLeader) for the current or next ET
// month. There is no monthly faction leaderboard in the repo to resolve a
// Leader automatically; see LEADER_SOURCE. A leadership doc is keyed by month,
// so when the month rolls over the old Leader and Officers simply stop matching
// (checked here on every call, and validUntilMs is on the doc for the client).
//
// Collections (server writes only):
//   faction_chats/{faction}                    pin: { msgId, text, name, atMs,
//                                              uid (author), byUid (who pinned) }
//   faction_chats/{faction}/messages/{mid}     uid, name, text, ts, atMs, role,
//                                              linksOk, replyTo*, reactions
//                                              replyToUid (quoted author) on replies
//   faction_leadership/{faction}__{YYYY-MM}    leaderUid, leaderName, officers,
//                                              officerUids, validFromMs, validUntilMs
//   faction_chat_meta/preview                  { enabled } on the staging project
//                                              only (rules use it for pre-launch reads)
//   rate_limits/fchat_{bucket}_{uid}           per-player rate windows

const chatProfanity = require('./chatProfanity');
const seedGuard = require('./seedGuard');
const rewardNotify = require('./rewardNotify');
const chatReports = require('./chatReports');

const FACTION_IDS = Object.freeze({ cyber_hornets: true, honey_badgers: true });
const FACTION_LABEL = Object.freeze({ cyber_hornets: 'Cyber Hornets', honey_badgers: 'Honey Badgers' });
const MSG_MAX = 300; // same as global chat
const REPLY_QUOTE_MAX = 100;
const USERNAME_MAX = 30;
const OFFICERS_MIN = 2;
const OFFICERS_MAX = 5;
const MAX_REACTION_KINDS = 20; // same cap as global chat rules
const MAX_REACTORS = 500;
const LEADER_SOURCE = 'admin'; // automatic resolution needs a monthly faction leaderboard (none yet)
// Jan 3, 2027 00:00 ET (05:00 UTC). Before then only admins and the staging
// project can use faction chats. Same instant as firestore.rules fcLaunched().
const LAUNCH_MS = Date.UTC(2027, 0, 3, 5, 0, 0);
const STAGING_PROJECTS = Object.freeze({ 'bitcoin-quest-staging': true });

// Rate windows: [max, windowMs].
const RATES = Object.freeze({
    chat: [8, 60 * 1000],
    react: [60, 60 * 1000],
    mod: [60, 10 * 60 * 1000],
    lead: [20, 60 * 60 * 1000],
});

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UID_RE = /^[A-Za-z0-9:_-]{4,128}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// Anything that reads as a link or a link-like scheme.
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|app|gg|me|co|ly|link|site|live|ru|info|biz|quest|tv|to|sh|dev|pages)\b)/i;
const BAD_SCHEME_RE = /\b(javascript|data|vbscript|file|blob|about|chrome|intent|filesystem)\s*:/i;
const SCHEME_RE = /\b[a-z][a-z0-9+.-]{1,20}:\/\//gi;
const HTTPS_URL_RE = /https:\/\/[^\s<>"'\x60]+/gi;
const SAFE_HTTPS_RE = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(:\d{2,5})?(\/[^\s<>"'\x60\\]*)?$/i;

function codePoints(s) { return Array.from(String(s || '')).length; }

// Strip control, zero-width and bidi characters; fold whitespace.
function cleanText(raw) {
    let s = typeof raw === 'string' ? raw : '';
    try { s = s.normalize('NFC'); } catch (e) {}
    s = s.replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, ' ')
        .replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF0-\uFFFB]/g, '')
        .replace(/\n+/g, ' ')
        .replace(/[ \u00A0\u2000-\u200A\u202F\u205F\u3000]{2,}/g, ' ')
        .trim();
    return s;
}

function safeUsername(user) {
    const u = user || {};
    const n = cleanText(typeof u.username === 'string' ? u.username : '');
    if (!n) return 'Player';
    return Array.from(n).slice(0, USERNAME_MAX).join('');
}

// ---- ET calendar month ----
const ET_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function etParts(ms) {
    const out = {};
    ET_FMT.formatToParts(new Date(ms)).forEach(function (p) { if (p.type !== 'literal') out[p.type] = Number(p.value); });
    return out;
}
function etOffsetMs(ms) {
    const p = etParts(ms);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second);
    return asUtc - (Math.floor(ms / 1000) * 1000);
}
function monthKeyOf(ms) {
    const p = etParts(ms);
    return p.year + '-' + String(p.month).padStart(2, '0');
}
// First instant (UTC ms) of an ET calendar month.
function monthStartMs(key) {
    const y = Number(key.slice(0, 4));
    const m = Number(key.slice(5, 7));
    const probe = Date.UTC(y, m - 1, 1, 4, 0, 0); // ~midnight ET on the 1st
    return Date.UTC(y, m - 1, 1, 0, 0, 0) - etOffsetMs(probe);
}
function nextMonthKey(key) {
    let y = Number(key.slice(0, 4));
    let m = Number(key.slice(5, 7)) + 1;
    if (m > 12) { m = 1; y++; }
    return y + '-' + String(m).padStart(2, '0');
}
function monthBounds(key) {
    return { fromMs: monthStartMs(key), untilMs: monthStartMs(nextMonthKey(key)) };
}
function leadershipId(faction, key) { return faction + '__' + key; }

// Pure: the caller's faction staff role right now, or ''. A role counts only
// for the current month's doc, inside its window, and while the caller's
// profile faction is still that faction.
function staffRole(lead, uid, userFaction, faction, nowMs) {
    if (!lead || !uid || userFaction !== faction || lead.faction !== faction) return '';
    if (lead.month !== monthKeyOf(nowMs)) return '';
    const from = Number(lead.validFromMs) || 0;
    const until = Number(lead.validUntilMs) || 0;
    if (!(nowMs >= from && nowMs < until)) return '';
    if (lead.leaderUid === uid) return 'leader';
    if (Array.isArray(lead.officerUids) && lead.officerUids.indexOf(uid) !== -1) return 'officer';
    return '';
}

// Links: members never; Leader/Officer/admin only full https:// links to a
// real host (no userinfo, no other scheme, no bare domains).
function linkCheck(s, linksOk) {
    if (BAD_SCHEME_RE.test(s)) return { ok: false, reason: 'That link type is not allowed.' };
    const hasLink = URL_RE.test(s) || (s.match(SCHEME_RE) || []).length > 0;
    if (!hasLink) return { ok: true, links: 0 };
    if (!linksOk) return { ok: false, reason: 'Only faction Leaders and Officers can post links here.' };
    const schemes = s.match(SCHEME_RE) || [];
    for (let i = 0; i < schemes.length; i++) {
        if (schemes[i].toLowerCase() !== 'https://') return { ok: false, reason: 'Links must start with https://' };
    }
    const urls = s.match(HTTPS_URL_RE) || [];
    for (let i = 0; i < urls.length; i++) {
        const u = urls[i].replace(/[),.!?;:]+$/, '');
        if (!SAFE_HTTPS_RE.test(u) || /@/.test(u.split('/').slice(0, 3).join('/'))) {
            return { ok: false, reason: 'That link is not allowed.' };
        }
    }
    // Anything still link-like outside a full https:// URL (www.x.com, x.io).
    const rest = s.replace(HTTPS_URL_RE, ' ');
    if (URL_RE.test(rest)) return { ok: false, reason: 'Links must be full https:// links.' };
    return { ok: true, links: urls.length };
}

// Chat follows global chat: hate, scam and spam are refused, ordinary
// profanity is masked. Seed phrases are refused before storage; the
// onFactionChatSeedGuard trigger still runs the cross-message window and lock.
function validateMessage(raw, opts) {
    const o = opts || {};
    const s = cleanText(raw);
    const n = codePoints(s);
    if (n < 1) return { ok: false, reason: 'Message is empty.' };
    if (n > MSG_MAX) return { ok: false, reason: 'Message must be ' + MSG_MAX + ' characters or less.' };
    if (seedGuard.hasSeedPhrase(s)) return { ok: false, code: 'seed', reason: 'That looks like a seed phrase. Never share one, not even with your faction.' };
    const lk = linkCheck(s, o.linksOk === true);
    if (!lk.ok) return { ok: false, reason: lk.reason };
    const kind = chatProfanity.classifyChatText(s);
    if (kind === 'hate' || kind === 'scam' || kind === 'spam') return { ok: false, reason: 'Message blocked by chat safety.' };
    const text = kind === 'profanity' ? chatProfanity.maskChatProfanity(s) : s;
    return { ok: true, value: text, links: lk.links };
}

// Same shape test as the global chat react picker: 1-10 chars, no markup or
// ASCII words, at least one non-ASCII character.
function emojiOk(e) {
    if (typeof e !== 'string' || !e || e.length > 10) return false;
    if (/[<>"'\\&;(){}\sA-Za-z0-9]/.test(e)) return false;
    return /[^\x00-\x7F]/.test(e);
}

function planRate(existing, nowMs, max, windowMs) {
    const now = Number(nowMs) || 0;
    if (!existing || !existing.windowStartMs || (now - existing.windowStartMs) >= windowMs) {
        return { ok: true, windowStartMs: now, count: 1 };
    }
    const count = Math.floor(Number(existing.count) || 0);
    if (count >= max) return { ok: false, windowStartMs: existing.windowStartMs, count: count };
    return { ok: true, windowStartMs: existing.windowStartMs, count: count + 1 };
}

// Officer roster rules for a batch set: 2-5 distinct uids, never the Leader.
function validateOfficerSet(uids, leaderUid) {
    if (!Array.isArray(uids)) return { ok: false, reason: 'Pick 2 to 5 Officers.' };
    const seen = {};
    const out = [];
    for (let i = 0; i < uids.length; i++) {
        const u = uids[i];
        if (typeof u !== 'string' || !UID_RE.test(u)) return { ok: false, reason: 'Invalid player.' };
        if (seen[u]) return { ok: false, reason: 'Each Officer can be picked once.' };
        if (u === leaderUid) return { ok: false, reason: 'The Leader cannot also be an Officer.' };
        seen[u] = true;
        out.push(u);
    }
    if (out.length < OFFICERS_MIN || out.length > OFFICERS_MAX) return { ok: false, reason: 'Pick ' + OFFICERS_MIN + ' to ' + OFFICERS_MAX + ' Officers.' };
    return { ok: true, value: out };
}

function createFactionChatHandlers(deps) {
    const options = deps || {};
    const db = options.db;
    const sendMail = options.sendMail;
    const admin = options.admin;
    const HttpsError = options.HttpsError || function (code, message) {
        const err = new Error(message);
        err.code = code;
        return err;
    };
    const nowMs = typeof options.nowMs === 'function' ? options.nowMs : function () { return Date.now(); };
    const isOffline = typeof options.isOffline === 'function' ? options.isOffline : async function () { return false; };
    const projectId = options.projectId || process.env.GCLOUD_PROJECT || '';
    // Real (non-anonymous) account check for a Leader or Officer pick.
    const getAuthUser = typeof options.getAuthUser === 'function' ? options.getAuthUser : async function (uid) {
        return admin.auth().getUser(uid);
    };

    function fail(code, message) { return new HttpsError(code, message); }
    function stamp() {
        if (admin && admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp) {
            return admin.firestore.FieldValue.serverTimestamp();
        }
        return new Date();
    }
    function expireAt(ms) {
        if (admin && admin.firestore && admin.firestore.Timestamp && admin.firestore.Timestamp.fromMillis) {
            return admin.firestore.Timestamp.fromMillis(ms);
        }
        return new Date(ms);
    }

    const chatDoc = function (f) { return db.collection('faction_chats').doc(f); };
    const msgs = function (f) { return chatDoc(f).collection('messages'); };
    const leadRef = function (f, key) { return db.collection('faction_leadership').doc(leadershipId(f, key)); };

    function isAdminCtx(context) {
        const token = (context && context.auth && context.auth.token) || {};
        return token.admin === true;
    }
    function isStaging() { return !!STAGING_PROJECTS[projectId]; }
    function launchOpen(context) {
        if (isAdminCtx(context)) return true;
        if (isStaging()) return true;
        return nowMs() >= LAUNCH_MS;
    }
    function requireCaller(context) {
        if (!context || !context.auth || !context.auth.uid) throw fail('unauthenticated', 'Must be signed in.');
        const token = context.auth.token || {};
        const fb = token.firebase || {};
        if (fb.sign_in_provider === 'anonymous') throw fail('permission-denied', 'Account required.');
        if (!launchOpen(context)) throw fail('failed-precondition', 'Faction chats open on Jan 3.');
        return context.auth.uid;
    }
    function requireFaction(v) {
        if (typeof v !== 'string' || !FACTION_IDS[v]) throw fail('invalid-argument', 'Invalid faction.');
        return v;
    }
    function requireId(v, label) {
        if (typeof v !== 'string' || !ID_RE.test(v)) throw fail('invalid-argument', 'Invalid ' + label + '.');
        return v;
    }
    function snapData(s) { return s && s.exists ? (s.data() || {}) : null; }

    async function readCaller(t, uid) {
        const userSnap = await t.get(db.collection('users').doc(uid));
        const lockSnap = await t.get(db.collection('account_locks').doc(uid));
        return { user: snapData(userSnap), lock: snapData(lockSnap) };
    }
    // Account, ban, seed lock. Admins skip the faction check, nobody skips the lock.
    function assertCallerOk(c, adminCaller) {
        if (!c.user) throw fail('not-found', 'Account not found.');
        if (c.lock && c.lock.locked === true) throw fail('permission-denied', 'This account is locked. Contact support.');
        if (!adminCaller && (c.user.banned === true || c.user.ban_reason)) throw fail('permission-denied', 'This account cannot use faction chat.');
        return String(c.user.faction || '');
    }
    // Channel access: admins any faction chat; everyone else only their own.
    function assertChannel(userFaction, faction, adminCaller) {
        if (adminCaller) return;
        if (!FACTION_IDS[userFaction]) throw fail('failed-precondition', 'Choose a faction first.');
        if (userFaction !== faction) throw fail('permission-denied', 'You can only use your own faction\'s chat.');
    }

    async function readRate(t, bucket, uid) {
        const ref = db.collection('rate_limits').doc('fchat_' + bucket + '_' + uid);
        const snap = await t.get(ref);
        return { ref: ref, data: snapData(snap), bucket: bucket };
    }
    function applyRate(t, rate, now) {
        const cfg = RATES[rate.bucket];
        const plan = planRate(rate.data, now, cfg[0], cfg[1]);
        if (!plan.ok) throw fail('resource-exhausted', 'Slow down a little and try again.');
        return function write() {
            t.set(rate.ref, { windowStartMs: plan.windowStartMs, count: plan.count, expireAt: expireAt(plan.windowStartMs + cfg[1] + 60 * 1000) });
        };
    }
    async function readLead(t, faction, key) {
        const snap = await t.get(leadRef(faction, key));
        return snapData(snap);
    }

    // Moderation powers in one faction chat: admin anywhere, Leader/Officer of
    // the current month in their own faction only.
    function modRole(uid, adminCaller, userFaction, faction, lead, now) {
        if (adminCaller) return 'admin';
        return staffRole(lead, uid, userFaction, faction, now);
    }

    // Staging only: the flag firestore.rules reads so non-admin QA accounts
    // can read faction chats before Jan 3. Never written on any other project.
    let previewFlagged = false;
    async function ensurePreviewFlag() {
        if (!isStaging() || previewFlagged) return;
        try {
            await db.collection('faction_chat_meta').doc('preview').set({ enabled: true, project: projectId }, { merge: true });
            previewFlagged = true;
        } catch (e) { console.warn('[factionChats] preview flag write failed'); }
    }

    // ---- account deletion ----
    // Called by deleteAccount (purgeAccount) before the profile doc is
    // deleted. Safe to run twice. Uses deleteAccount's batcher (400 writes
    // per commit) and its "[deleted]" label. The two faction message
    // collections are read directly, so no other "messages" collection is
    // touched and no collection-group index is needed.
    const RATE_BUCKETS = Object.keys(RATES);
    const FACTIONS = Object.keys(FACTION_IDS);

    async function allDocs(query) {
        const snap = await query.get();
        return snap && snap.docs ? snap.docs : [];
    }

    async function purgeDeletedAccount(uid, username, batcher, helpers) {
        const h = helpers || {};
        const label = h.deletedLabel || '[deleted]';
        const out = { messages: 0, quotes: 0, reactions: 0, pins: 0, leadership: 0 };
        if (typeof uid !== 'string' || !uid) return out;
        const myName = typeof username === 'string' ? username.trim() : '';
        for (let f = 0; f < FACTIONS.length; f++) {
            const faction = FACTIONS[f];
            const col = msgs(faction);
            const all = await allDocs(col);
            const mineIds = new Set();
            all.forEach(function (d) { if ((d.data() || {}).uid === uid) mineIds.add(d.id); });
            // Pins of their messages go before the messages, so a retry
            // still knows which pin belonged to them.
            const chatRef = chatDoc(faction);
            const chat = snapData(await chatRef.get());
            // An orphan pin (its message already gone) matches on the stored
            // author uid; the name is only a fallback for pins with no uid.
            const pinUid = chat && chat.pin && typeof chat.pin.uid === 'string' && chat.pin.uid ? chat.pin.uid : '';
            const pinOrphan = chat && chat.pin && chat.pin.msgId
                && !all.some(function (d) { return d.id === chat.pin.msgId; })
                && (pinUid ? pinUid === uid : !!(myName && chat.pin.name === myName));
            if (chat && chat.pin && (mineIds.has(chat.pin.msgId) || pinOrphan)) {
                await batcher.update(chatRef, { pin: null });
                out.pins++;
            }
            const ids = new Set(all.map(function (d) { return d.id; }));
            // Quotes and reactions first, then the messages, so a retry
            // after a crash can still find the quoted message ids. A quote
            // of a message that is already gone and carries the deleted
            // player's name is tombstoned too (usernames are unique).
            const mineNames = new Set();
            all.forEach(function (d) { const m = d.data() || {}; if (m.uid === uid && m.name) mineNames.add(m.name); });
            if (myName) mineNames.add(myName);
            for (let i = 0; i < all.length; i++) {
                const d = all[i];
                const m = d.data() || {};
                if (m.uid === uid) continue;
                const patch = {};
                const quotedUid = typeof m.replyToUid === 'string' && m.replyToUid ? m.replyToUid : '';
                const quotedMine = m.replyTo && (mineIds.has(m.replyTo)
                    || (!ids.has(m.replyTo) && (quotedUid
                        ? quotedUid === uid
                        : !!(m.replyToName && mineNames.has(m.replyToName)))));
                if (quotedMine && (m.replyToName !== label || m.replyToText !== label)) {
                    patch.replyToName = label;
                    patch.replyToText = label;
                    out.quotes++;
                }
                const reactions = m.reactions && typeof m.reactions === 'object' && !Array.isArray(m.reactions) ? m.reactions : null;
                if (reactions) {
                    const next = {};
                    let changed = false;
                    Object.keys(reactions).forEach(function (emoji) {
                        const list = reactions[emoji];
                        if (!Array.isArray(list)) { next[emoji] = list; return; }
                        const kept = list.filter(function (u) { return u !== uid; });
                        if (kept.length !== list.length) changed = true;
                        if (kept.length) next[emoji] = kept;
                    });
                    if (changed) { patch.reactions = next; out.reactions++; }
                }
                if (Object.keys(patch).length) await batcher.update(d.ref, patch);
            }
            await batcher.flush();
            for (let i = 0; i < all.length; i++) {
                if (!mineIds.has(all[i].id)) continue;
                await batcher.remove(all[i].ref);
                out.messages++;
            }
        }
        // Leadership: a deleted Leader leaves the month without a Leader
        // (an admin can name a new one); a deleted Officer is dropped.
        const leads = await allDocs(db.collection('faction_leadership'));
        for (let i = 0; i < leads.length; i++) {
            const ref = leads[i].ref;
            await db.runTransaction(async function (t) {
                const lead = snapData(await t.get(ref));
                if (!lead) return;
                const patch = {};
                if (lead.leaderUid === uid) {
                    patch.leaderUid = '';
                    patch.leaderName = label;
                }
                const officers = Array.isArray(lead.officers) ? lead.officers : [];
                const officerUids = Array.isArray(lead.officerUids) ? lead.officerUids : [];
                if (officers.some(function (o) { return o && o.uid === uid; }) || officerUids.indexOf(uid) !== -1) {
                    const kept = officers.filter(function (o) { return !(o && o.uid === uid); });
                    patch.officers = kept;
                    patch.officerUids = officerUids.filter(function (u) { return u !== uid; });
                }
                if (!Object.keys(patch).length) return;
                t.update(ref, patch);
                out.leadership++;
            });
        }
        for (let b = 0; b < RATE_BUCKETS.length; b++) {
            await batcher.remove(db.collection('rate_limits').doc('fchat_' + RATE_BUCKETS[b] + '_' + uid));
        }
        // Deleted-message copies: copies of their own messages go entirely.
        // On copies of other people's messages that they removed, their uid
        // and name as the remover are cleared; the role stays.
        const copies = await allDocs(db.collection(DELETED_COPIES));
        for (let i = 0; i < copies.length; i++) {
            const c = copies[i].data() || {};
            if (c.authorUid === uid) {
                await batcher.remove(copies[i].ref);
                out.copies = (out.copies || 0) + 1;
            } else if (c.removedByUid === uid) {
                await batcher.update(copies[i].ref, { removedByUid: '', removedByName: label });
                out.copies = (out.copies || 0) + 1;
            }
        }
        // Monthly top lists: drop their uid and name from every saved month.
        // A missing collection reads as empty. Each doc is rewritten in a
        // transaction so two deletions at once cannot bring a name back.
        // Capped like the leaderboard_winners scan: the newest months first.
        let tops = [];
        try {
            let tq = db.collection('faction_month_top');
            if (typeof tq.orderBy === 'function') tq = tq.orderBy('savedAt', 'desc');
            if (typeof tq.limit === 'function') tq = tq.limit(FACTION_TOP_SCAN_CAP);
            tops = await allDocs(tq);
        } catch (e) { tops = []; }
        for (let i = 0; i < tops.length; i++) {
            const ref = tops[i].ref;
            await db.runTransaction(async function (t) {
                const d = snapData(await t.get(ref));
                if (!d || !d.factions || typeof d.factions !== 'object') return;
                let changed = false;
                const next = {};
                Object.keys(d.factions).forEach(function (f) {
                    const list = d.factions[f];
                    if (!Array.isArray(list)) { next[f] = list; return; }
                    next[f] = list.filter(function (row) {
                        const mine = row && row.uid === uid;
                        if (mine) changed = true;
                        return !mine;
                    });
                });
                if (changed) t.set(ref, { factions: next }, { merge: true });
            });
        }
        return out;
    }

    // ---- actions ----

    async function actStatus(uid, data, context) {
        const adminCaller = isAdminCtx(context);
        await ensurePreviewFlag();
        const now = nowMs();
        const key = monthKeyOf(now);
        const userSnap = await db.collection('users').doc(uid).get();
        const user = snapData(userSnap) || {};
        const userFaction = String(user.faction || '');
        const channels = adminCaller ? Object.keys(FACTION_IDS) : (FACTION_IDS[userFaction] ? [userFaction] : []);
        const out = { ok: true, month: key, channels: channels, admin: adminCaller, faction: FACTION_IDS[userFaction] ? userFaction : '', leadership: {} };
        for (let i = 0; i < channels.length; i++) {
            const f = channels[i];
            const lead = snapData(await leadRef(f, key).get());
            const role = modRole(uid, adminCaller, userFaction, f, lead, now);
            const officers = lead && Array.isArray(lead.officers) ? lead.officers : [];
            out.leadership[f] = {
                leaderUid: lead ? String(lead.leaderUid || '') : '',
                leaderName: lead ? String(lead.leaderName || '') : '',
                officers: officers.map(function (o) { return { uid: String(o.uid || ''), name: String(o.name || '') }; }),
                officerCount: officers.length,
                understaffed: !!lead && officers.length < OFFICERS_MIN,
                validUntilMs: lead ? Number(lead.validUntilMs) || 0 : 0,
                myRole: role,
                canModerate: !!role,
                canManageOfficers: role === 'leader' || role === 'admin',
            };
        }
        return out;
    }

    async function actSend(uid, data, context) {
        const adminCaller = isAdminCtx(context);
        const faction = requireFaction(data.faction);
        const replyTo = data.replyTo == null || data.replyTo === '' ? '' : requireId(data.replyTo, 'reply');
        const ref = msgs(faction).doc();
        await db.runTransaction(async function (t) {
            const now = nowMs();
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            assertChannel(userFaction, faction, adminCaller);
            const lead = await readLead(t, faction, monthKeyOf(now));
            const rate = await readRate(t, 'chat', uid);
            const orig = replyTo ? snapData(await t.get(msgs(faction).doc(replyTo))) : null;
            if (replyTo && (!orig || orig.seedBlocked === true)) throw fail('not-found', 'That message is gone.');
            const role = modRole(uid, adminCaller, userFaction, faction, lead, now);
            const msg = validateMessage(data.text, { linksOk: !!role });
            if (!msg.ok) throw fail(msg.code === 'seed' ? 'failed-precondition' : 'invalid-argument', msg.reason);
            applyRate(t, rate, now)();
            const doc = {
                uid: uid, name: safeUsername(c.user), text: msg.value, ts: stamp(), atMs: now,
                faction: faction, role: role || 'member', linksOk: !!role && msg.links > 0, reactions: {},
            };
            if (orig) {
                doc.replyTo = replyTo;
                doc.replyToName = Array.from(String(orig.name || 'Player')).slice(0, USERNAME_MAX).join('');
                doc.replyToText = Array.from(String(orig.text || '')).slice(0, REPLY_QUOTE_MAX).join('');
                doc.replyToUid = String(orig.uid || '');
            }
            t.create(ref, doc);
        });
        // After saving a reply, check the quoted message again and label the
        // quote if that message is no longer available.
        if (replyTo) {
            await db.runTransaction(async function (t) {
                const orig = snapData(await t.get(msgs(faction).doc(replyTo)));
                if (orig && orig.seedBlocked !== true) return;
                const saved = snapData(await t.get(ref));
                if (!saved || saved.replyTo !== replyTo) return;
                if (saved.replyToName === saved.replyToText &&
                    (saved.replyToText === REMOVED_LABEL || saved.replyToText === '[deleted]')) return;
                t.update(ref, { replyToName: REMOVED_LABEL, replyToText: REMOVED_LABEL });
            });
        }
        return { ok: true, id: ref.id };
    }

    async function actReact(uid, data, context) {
        const adminCaller = isAdminCtx(context);
        const faction = requireFaction(data.faction);
        const mid = requireId(data.msgId, 'message');
        const emoji = data.emoji;
        if (!emojiOk(emoji)) throw fail('invalid-argument', 'Invalid reaction.');
        let on = false;
        await db.runTransaction(async function (t) {
            const now = nowMs();
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            assertChannel(userFaction, faction, adminCaller);
            const ref = msgs(faction).doc(mid);
            const m = snapData(await t.get(ref));
            const rate = await readRate(t, 'react', uid);
            if (!m || m.seedBlocked === true) throw fail('not-found', 'That message is gone.');
            const reactions = m.reactions && typeof m.reactions === 'object' ? Object.assign({}, m.reactions) : {};
            const list = Array.isArray(reactions[emoji]) ? reactions[emoji].slice() : [];
            const i = list.indexOf(uid);
            if (i === -1) {
                if (!reactions[emoji] && Object.keys(reactions).length >= MAX_REACTION_KINDS) throw fail('resource-exhausted', 'Too many reactions on this message.');
                if (list.length >= MAX_REACTORS) throw fail('resource-exhausted', 'Too many reactions on this message.');
                list.push(uid);
                on = true;
            } else {
                list.splice(i, 1);
            }
            if (list.length) reactions[emoji] = list; else delete reactions[emoji];
            applyRate(t, rate, now)();
            t.update(ref, { reactions: reactions });
        });
        return { ok: true, on: on };
    }

    async function actDelete(uid, data, context) {
        const adminCaller = isAdminCtx(context);
        const faction = requireFaction(data.faction);
        const mid = requireId(data.msgId, 'message');
        let gone = false;
        let removedRole = '';
        const reason = cleanReason(data.reason);
        await db.runTransaction(async function (t) {
            gone = false;
            const now = nowMs();
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            assertChannel(userFaction, faction, adminCaller);
            const lead = await readLead(t, faction, monthKeyOf(now));
            const ref = msgs(faction).doc(mid);
            const m = snapData(await t.get(ref));
            const chat = snapData(await t.get(chatDoc(faction)));
            const rate = await readRate(t, 'mod', uid);
            const copyRef = db.collection(DELETED_COPIES).doc(faction + '__' + mid);
            const copyExists = !!(await t.get(copyRef)).exists;
            // Already gone: a retry still finishes the pin and quote cleanup.
            if (!m) { gone = true; return; }
            const role = modRole(uid, adminCaller, userFaction, faction, lead, now);
            const own = m.uid === uid;
            removedRole = adminCaller ? 'admin' : (own && role !== 'leader' && role !== 'officer' ? 'author' : (role || 'author'));
            if (role === 'admin') {
                // ok
            } else if (role === 'leader' || role === 'officer') {
                if (m.role === 'admin' && !own) throw fail('permission-denied', 'Only an admin can remove that message.');
                if (role === 'officer' && m.role === 'leader' && !own) throw fail('permission-denied', 'Only the Leader or an admin can remove that message.');
            } else if (!own) {
                throw fail('permission-denied', 'You can only delete your own messages.');
            }
            if (m.seedBlocked === true && role !== 'admin') throw fail('permission-denied', 'Only an admin can remove that message.');
            applyRate(t, rate, now)();
            // The copy and the delete commit together.
            if (!copyExists) {
                t.set(copyRef, buildDeletedCopy(faction, mid, m, {
                    byUid: uid, byName: safeUsername(c.user), byRole: removedRole, reason: reason, seed: looksLikeSeed(m),
                }, now));
            }
            t.delete(ref);
            if (chat && chat.pin && chat.pin.msgId === mid) t.set(chatDoc(faction), { pin: null }, { merge: true });
        });
        await scrubRemovedMessage(db, faction, mid);
        if (gone) throw fail('not-found', 'That message is gone.');
        return { ok: true };
    }

    async function actPin(uid, data, context, unpin) {
        const adminCaller = isAdminCtx(context);
        const faction = requireFaction(data.faction);
        const mid = unpin ? '' : requireId(data.msgId, 'message');
        await db.runTransaction(async function (t) {
            const now = nowMs();
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            assertChannel(userFaction, faction, adminCaller);
            const lead = await readLead(t, faction, monthKeyOf(now));
            const m = unpin ? null : snapData(await t.get(msgs(faction).doc(mid)));
            const rate = await readRate(t, 'mod', uid);
            const role = modRole(uid, adminCaller, userFaction, faction, lead, now);
            if (!role) throw fail('permission-denied', 'Only this month\'s faction Leader, Officers or an admin can pin.');
            if (!unpin && (!m || m.seedBlocked === true)) throw fail('not-found', 'That message is gone.');
            applyRate(t, rate, now)();
            t.set(chatDoc(faction), {
                pin: unpin ? null : {
                    msgId: mid,
                    uid: String(m.uid || ''),
                    name: Array.from(String(m.name || 'Player')).slice(0, USERNAME_MAX).join(''),
                    text: Array.from(String(m.text || '')).slice(0, MSG_MAX).join(''),
                    atMs: now,
                    byRole: role,
                    byUid: String(uid || ''),
                },
            }, { merge: true });
        });
        return { ok: true };
    }

    // A Leader or Officer pick: real account, same faction, not banned, not locked.
    // officerRules: the level 10+ and verified email rule is for Officers
    // only. Leader picks pass false.
    async function assertPickable(t, faction, targetUid, officerRules) {
        if (typeof targetUid !== 'string' || !UID_RE.test(targetUid)) throw fail('invalid-argument', 'Invalid player.');
        const u = snapData(await t.get(db.collection('users').doc(targetUid)));
        const lock = snapData(await t.get(db.collection('account_locks').doc(targetUid)));
        if (!u) throw fail('not-found', 'Player not found.');
        if (String(u.faction || '') !== faction) throw fail('failed-precondition', 'That player is not in this faction.');
        if (u.banned === true || u.ban_reason) throw fail('failed-precondition', 'That player cannot hold a faction role.');
        if (lock && lock.locked === true) throw fail('failed-precondition', 'That player cannot hold a faction role.');
        if (officerRules) {
            if (playerLevel(u.points) < OFFICER_MIN_LEVEL) throw fail('failed-precondition', 'Officers must be level ' + OFFICER_MIN_LEVEL + ' or higher.');
            let rec = null;
            try { rec = await getAuthUser(targetUid); } catch (e) { rec = null; }
            if (!rec || rec.emailVerified !== true) throw fail('failed-precondition', 'Officers need a verified email.');
        }
        return u;
    }
    async function assertRealAccount(targetUid) {
        let rec = null;
        try { rec = await getAuthUser(targetUid); } catch (e) { rec = null; }
        const providers = rec && Array.isArray(rec.providerData) ? rec.providerData.length : 0;
        if (!rec || (!providers && !rec.email && !rec.phoneNumber)) throw fail('failed-precondition', 'Faction roles need a signed-in account.');
    }
    function resolveMonth(raw, now) {
        const cur = monthKeyOf(now);
        if (raw == null || raw === '' || raw === 'current') return cur;
        if (raw === 'next') return nextMonthKey(cur);
        if (typeof raw !== 'string' || !MONTH_RE.test(raw)) throw fail('invalid-argument', 'Invalid month.');
        if (raw !== cur && raw !== nextMonthKey(cur)) throw fail('invalid-argument', 'Leaders can be set for this month or next month only.');
        return raw;
    }

    async function actSetLeader(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Admins only.');
        const faction = requireFaction(data.faction);
        const target = data.uid;
        if (typeof target !== 'string' || !UID_RE.test(target)) throw fail('invalid-argument', 'Invalid player.');
        await assertRealAccount(target);
        const key = resolveMonth(data.month, nowMs());
        await db.runTransaction(async function (t) {
            const now = nowMs();
            const u = await assertPickable(t, faction, target);
            const prev = await readLead(t, faction, key);
            const rate = await readRate(t, 'lead', uid);
            applyRate(t, rate, now)();
            const b = monthBounds(key);
            const keepOfficers = prev && prev.leaderUid === target && Array.isArray(prev.officers) ? prev.officers : [];
            t.set(leadRef(faction, key), {
                faction: faction, month: key, source: LEADER_SOURCE,
                leaderUid: target, leaderName: safeUsername(u),
                officers: keepOfficers, officerUids: keepOfficers.map(function (o) { return o.uid; }),
                validFromMs: b.fromMs, validUntilMs: b.untilMs,
                setBy: 'admin', updatedAtMs: now, ts: stamp(),
            });
        });
        return { ok: true, month: key };
    }

    async function actClearLeader(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Admins only.');
        const faction = requireFaction(data.faction);
        const key = resolveMonth(data.month, nowMs());
        await db.runTransaction(async function (t) {
            const rate = await readRate(t, 'lead', uid);
            applyRate(t, rate, nowMs())();
            t.delete(leadRef(faction, key));
        });
        return { ok: true, month: key };
    }

    // Officer changes: the current month's Leader of the faction, or an admin.
    async function officerTxn(uid, data, context, mutate) {
        const adminCaller = isAdminCtx(context);
        const now0 = nowMs();
        let faction = data.faction;
        const key = monthKeyOf(now0);
        const pickUids = mutate.pickUids(data);
        for (let i = 0; i < pickUids.length; i++) await assertRealAccount(pickUids[i]);
        let result = null;
        await db.runTransaction(async function (t) {
            const now = nowMs();
            if (monthKeyOf(now) !== key) throw fail('aborted', 'The month just changed. Try again.');
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            if (!adminCaller) faction = userFaction;
            faction = requireFaction(faction);
            const lead = await readLead(t, faction, key);
            const rate = await readRate(t, 'lead', uid);
            if (!lead) throw fail('failed-precondition', 'This faction has no Leader this month.');
            const role = modRole(uid, adminCaller, userFaction, faction, lead, now);
            if (role !== 'leader' && role !== 'admin') throw fail('permission-denied', 'Only this month\'s faction Leader can choose Officers.');
            const picked = {};
            for (let i = 0; i < pickUids.length; i++) picked[pickUids[i]] = await assertPickable(t, faction, pickUids[i], true);
            const officers = Array.isArray(lead.officers) ? lead.officers.slice() : [];
            const next = mutate.apply(officers, lead, picked, now);
            applyRate(t, rate, now)();
            t.update(leadRef(faction, key), {
                officers: next, officerUids: next.map(function (o) { return o.uid; }), updatedAtMs: now, ts: stamp(),
            });
            result = { ok: true, faction: faction, officerCount: next.length, understaffed: next.length < OFFICERS_MIN };
        });
        return result;
    }

    function actSetOfficers(uid, data, context) {
        return officerTxn(uid, data, context, {
            pickUids: function (d) {
                if (!Array.isArray(d.uids)) throw fail('invalid-argument', 'Pick ' + OFFICERS_MIN + ' to ' + OFFICERS_MAX + ' Officers.');
                if (d.uids.length > OFFICERS_MAX) throw fail('invalid-argument', 'Pick ' + OFFICERS_MIN + ' to ' + OFFICERS_MAX + ' Officers.');
                return d.uids.filter(function (u) { return typeof u === 'string'; }).slice(0, OFFICERS_MAX);
            },
            apply: function (officers, lead, picked, now) {
                const v = validateOfficerSet(data.uids, lead.leaderUid);
                if (!v.ok) throw fail('invalid-argument', v.reason);
                const prevSince = {};
                officers.forEach(function (o) { prevSince[o.uid] = o.sinceMs; });
                return v.value.map(function (u) { return { uid: u, name: safeUsername(picked[u]), sinceMs: prevSince[u] || now }; });
            },
        });
    }

    function actAddOfficer(uid, data, context) {
        return officerTxn(uid, data, context, {
            pickUids: function (d) {
                if (typeof d.uid !== 'string' || !UID_RE.test(d.uid)) throw fail('invalid-argument', 'Invalid player.');
                return [d.uid];
            },
            apply: function (officers, lead, picked, now) {
                const u = data.uid;
                if (u === lead.leaderUid) throw fail('invalid-argument', 'The Leader cannot also be an Officer.');
                if (officers.some(function (o) { return o.uid === u; })) throw fail('already-exists', 'Already an Officer.');
                if (officers.length >= OFFICERS_MAX) throw fail('resource-exhausted', 'A faction can have at most ' + OFFICERS_MAX + ' Officers.');
                return officers.concat([{ uid: u, name: safeUsername(picked[u]), sinceMs: now }]);
            },
        });
    }

    function actRemoveOfficer(uid, data, context) {
        return officerTxn(uid, data, context, {
            pickUids: function (d) {
                if (typeof d.uid !== 'string' || !UID_RE.test(d.uid)) throw fail('invalid-argument', 'Invalid player.');
                return [];
            },
            apply: function (officers) {
                const next = officers.filter(function (o) { return o.uid !== data.uid; });
                if (next.length === officers.length) throw fail('not-found', 'Not an Officer.');
                return next;
            },
        });
    }

    // Admin Leader panel: last month's top player per faction, from the
    // server-only monthly save faction_month_top/{periodKey}. The save's
    // periodKey is the UTC month that closed (YYYY-Mmm). The monthly reset
    // runs at 00:00 UTC on the 1st (7 PM ET on the last day), while Leader
    // months are ET months, so the save for ET month K is keyed by K - 1 and
    // is offered for K from the reset until K ends.
    const FACTION_MONTH_TOP = 'faction_month_top';
    function periodKeyBefore(leaderMonth) {
        let y = Number(leaderMonth.slice(0, 4));
        let m = Number(leaderMonth.slice(5, 7)) - 1;
        if (m < 1) { m = 12; y -= 1; }
        return y + '-M' + String(m).padStart(2, '0');
    }

    // Same checks setLeader applies, read outside a transaction.
    async function leaderRefusal(faction, targetUid) {
        if (typeof targetUid !== 'string' || !UID_RE.test(targetUid)) return 'invalid player';
        try { await assertRealAccount(targetUid); } catch (e) { return 'not a signed-in account or deleted'; }
        const u = snapData(await db.collection('users').doc(targetUid).get());
        const lock = snapData(await db.collection('account_locks').doc(targetUid).get());
        if (!u) return 'account deleted';
        if (String(u.faction || '') !== faction) return 'left the faction';
        if (u.banned === true || u.ban_reason) return 'banned';
        if (lock && lock.locked === true) return 'account locked';
        return '';
    }

    async function actLeaderCandidates(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Admins only.');
        const now = nowMs();
        const cur = monthKeyOf(now);
        let months;
        if (data.month == null || data.month === '') months = [cur, nextMonthKey(cur)];
        else months = [resolveMonth(data.month, now)];
        const factions = data.faction ? [requireFaction(data.faction)] : Object.keys(FACTION_IDS);
        const out = { ok: true, months: [] };
        for (let k = 0; k < months.length; k++) {
            const key = months[k];
            const periodKey = periodKeyBefore(key);
            const save = snapData(await db.collection(FACTION_MONTH_TOP).doc(periodKey).get());
            const entry = { month: key, periodKey: periodKey, saved: !!save, factions: {} };
            for (let f = 0; f < factions.length; f++) {
                const faction = factions[f];
                const lead = snapData(await leadRef(faction, key).get());
                const res = {
                    currentLeader: lead && lead.leaderUid ? { uid: String(lead.leaderUid), name: String(lead.leaderName || '') } : null,
                    saved: !!save,
                    pick: null,
                    skipped: [],
                    checked: 0,
                };
                const list = save && save.factions && Array.isArray(save.factions[faction]) ? save.factions[faction].slice(0, 10) : [];
                for (let i = 0; i < list.length; i++) {
                    const row = list[i] || {};
                    res.checked++;
                    const why = await leaderRefusal(faction, row.uid);
                    const info = {
                        rank: i + 1, name: String(row.name || 'Player'),
                        ghostMode: row.ghostMode === true, bannedAtSave: row.banned === true, lockedAtSave: row.locked === true,
                    };
                    if (why) { res.skipped.push(Object.assign(info, { reason: why })); continue; }
                    const u = snapData(await db.collection('users').doc(row.uid).get()) || {};
                    let rec = null;
                    try { rec = await getAuthUser(row.uid); } catch (e) { rec = null; }
                    res.pick = {
                        uid: row.uid,
                        name: safeUsername(u),
                        rank: i + 1,
                        monthlyXP: Number(row.monthlyXP) || 0,
                        ghostMode: row.ghostMode === true,
                        level: playerLevel(u.points),
                        emailVerified: !!(rec && rec.emailVerified === true),
                        alreadyLeader: !!(lead && lead.leaderUid === row.uid),
                    };
                    break;
                }
                entry.factions[faction] = res;
            }
            out.months.push(entry);
        }
        return out;
    }

    // Admins only. Expired copies are not shown, because TTL deletion can lag.
    async function actDeletedMessages(uid, data, context) {
        if (!isAdminCtx(context)) throw fail('permission-denied', 'Admins only.');
        const now = nowMs();
        const faction = data.faction ? requireFaction(data.faction) : '';
        const docs = await allDocs(db.collection(DELETED_COPIES));
        const rows = [];
        docs.forEach(function (d) {
            const c = d.data() || {};
            if (faction && c.faction !== faction) return;
            const exp = c.expireAt;
            const expMs = exp && typeof exp.toMillis === 'function' ? exp.toMillis()
                : (exp instanceof Date ? exp.getTime() : (exp && typeof exp.ms === 'number' ? exp.ms : (typeof exp === 'number' ? exp : (typeof exp === 'string' ? (Date.parse(exp) || 0) : (exp && typeof exp._seconds === 'number' ? exp._seconds * 1000 : 0)))));
            if (expMs && expMs <= now) return;
            const row = {
                id: d.id, faction: c.faction, msgId: c.msgId,
                authorUid: c.authorUid || '', authorName: c.authorName || '', authorRole: c.authorRole || '',
                removedByUid: c.removedByUid || '', removedByName: c.removedByName || '', removedByRole: c.removedByRole || '',
                removedAtMs: c.removedAtMs || 0, seedRemoved: c.seedRemoved === true, expireAtMs: expMs,
            };
            if (c.seedRemoved !== true) {
                row.text = c.text || '';
                if (c.replyToText) { row.replyToName = c.replyToName || ''; row.replyToText = c.replyToText; }
                if (c.reason) row.reason = c.reason;
            }
            rows.push(row);
        });
        rows.sort(function (a, b) { return b.removedAtMs - a.removedAtMs; });
        return { ok: true, messages: rows.slice(0, 200) };
    }

    // Report one faction chat message. Members of that faction chat (and
    // admins) can report. Same reports collection, rate and admin queue as
    // the private PvP room reports, plus an alert email.
    async function actReport(uid, data, context) {
        const adminCaller = isAdminCtx(context);
        const faction = requireFaction(data.faction);
        const mid = requireId(data.msgId, 'message');
        const reason = chatReports.cleanReason(data.reason, fail);
        let reportId = '';
        let snippetText = '';
        let saved = null;
        await db.runTransaction(async function (t) {
            const c = await readCaller(t, uid);
            const userFaction = assertCallerOk(c, adminCaller);
            assertChannel(userFaction, faction, adminCaller);
            const msgs = chatDoc(faction).collection('messages');
            const m = snapData(await t.get(msgs.doc(mid)));
            if (!m) throw fail('not-found', 'That message is gone.');
            if (m.uid === uid) throw fail('invalid-argument', 'You cannot report your own message.');
            let ctx = [];
            try { ctx = chatReports.contextOf(((await t.get(msgs.orderBy('atMs', 'desc').limit(chatReports.CONTEXT_MESSAGES))) || {}).docs || []); } catch (e) { ctx = []; }
            const rateSnap = await t.get(chatReports.rateRef(db, uid));
            const ddRef = chatReports.dedupeRef(db, uid, 'factionmsg_' + faction + '_' + mid);
            const ddSnap = await t.get(ddRef);
            const now = nowMs();
            if (chatReports.dedupeActive(ddSnap && ddSnap.exists ? (ddSnap.data() || {}) : null, now)) throw fail('already-exists', 'Already reported');
            const plan = chatReports.planReportRate(snapData(rateSnap), now);
            if (!plan.ok) throw fail('resource-exhausted', 'You sent a lot of reports. Try again later.');
            t.set(ddRef, chatReports.dedupeRow(uid, now, expireAt(now + 24 * 60 * 60 * 1000 + 60000)));
            const ref = db.collection('reports').doc();
            reportId = ref.id;
            snippetText = typeof m.text === 'string' ? m.text : '';
            saved = chatReports.baseReport({
                source: 'faction_chat', faction: faction, messageId: mid,
                reportedUid: typeof m.uid === 'string' ? m.uid : null,
                reportedName: typeof m.name === 'string' ? m.name.slice(0, 40) : '',
                reporterUid: uid, reporterName: safeUsername(c.user), reason: reason, note: chatReports.cleanNote(data.note),
                messageText: snippetText.slice(0, MSG_MAX), contextMessages: ctx, contextCount: ctx.length,
            }, now, stamp());
            t.set(chatReports.rateRef(db, uid), chatReports.rateRow(plan, expireAt(Math.max(plan.windowStartMs + 60 * 60 * 1000, plan.dayStartMs + 24 * 60 * 60 * 1000) + 60000)));
            t.set(ref, saved);
            t.set(db.collection('admin_notifications').doc(), chatReports.notification(saved, ref.id, stamp()));
        });
        return { reported: true, reportId: reportId };
    }

    const ACTIONS = {
        report: actReport,
        status: actStatus,
        leaderCandidates: actLeaderCandidates,
        deletedMessages: actDeletedMessages,
        send: actSend,
        react: actReact,
        delete: actDelete,
        pin: function (u, d, c) { return actPin(u, d, c, false); },
        unpin: function (u, d, c) { return actPin(u, d, c, true); },
        setLeader: actSetLeader,
        clearLeader: actClearLeader,
        setOfficers: actSetOfficers,
        addOfficer: actAddOfficer,
        removeOfficer: actRemoveOfficer,
    };

    async function factionChatAction(data, context) {
        const uid = requireCaller(context);
        const body = data && typeof data === 'object' ? data : {};
        const action = typeof body.action === 'string' ? body.action : '';
        if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) throw fail('invalid-argument', 'Unknown faction chat action.');
        if (action !== 'status' && await isOffline()) throw fail('unavailable', 'The app is in maintenance. Try again soon.');
        return ACTIONS[action](uid, body, context);
    }

    return { factionChatAction: factionChatAction, purgeDeletedAccount: purgeDeletedAccount };
}

// A faction chat message that is gone (deleted by its author or a moderator,
// or removed or hidden by the seed guard) must not stay visible through the
// pin copy or through reply quotes. Clears the pin if it pins that message and
// labels the quote on every reply whose replyTo is that message, in batches.
// Safe to run twice. Reads the faction messages collection directly, so no index.
const REMOVED_LABEL = '[removed]';
const SCRUB_BATCH = 400;

// Player level as the app numbers it: Normie is level 1, then one level per
// server threshold in rewardNotify.LEVELS that the server-side points reach.
const OFFICER_MIN_LEVEL = 10;
function playerLevel(points) {
    const p = typeof points === 'number' && isFinite(points) ? points : 0;
    let n = 1;
    rewardNotify.LEVELS.forEach(function (l) { if (p >= l.min) n++; });
    return n;
}

function factionMessagePath(p) {
    const m = /^faction_chats\/([^/]+)\/messages\/([^/]+)$/.exec(String(p || ''));
    return m && FACTION_IDS[m[1]] ? { faction: m[1], msgId: m[2] } : null;
}

async function scrubRemovedMessage(db, faction, msgId) {
    const out = { pin: false, quotes: 0 };
    if (!db || !FACTION_IDS[faction] || typeof msgId !== 'string' || !msgId) return out;
    const chatRef = db.collection('faction_chats').doc(faction);
    await db.runTransaction(async function (t) {
        const snap = await t.get(chatRef);
        const chat = snap && snap.exists ? (snap.data() || {}) : null;
        if (chat && chat.pin && chat.pin.msgId === msgId) {
            t.set(chatRef, { pin: null }, { merge: true });
            out.pin = true;
        }
    });
    const col = chatRef.collection('messages');
    // Every reply to that message, read straight from the messages
    // collection and filtered by replyTo. No query, so no index is needed.
    // Labels are written in batches of SCRUB_BATCH.
    const all = await col.get();
    const todo = (all && all.docs ? all.docs : []).filter(function (d) {
        const m = d.data() || {};
        return m.replyTo === msgId && !(m.replyToText === REMOVED_LABEL && m.replyToName === REMOVED_LABEL);
    });
    for (let i = 0; i < todo.length; i += SCRUB_BATCH) {
        const chunk = todo.slice(i, i + SCRUB_BATCH);
        await db.runTransaction(async function (t) {
            chunk.forEach(function (d) { t.update(d.ref, { replyToName: REMOVED_LABEL, replyToText: REMOVED_LABEL }); });
        });
        out.quotes += chunk.length;
    }
    return out;
}

// Called by the seed guard after it removes or hides posted docs. Only
// faction chat message paths are handled.
async function scrubRemovedPaths(db, paths) {
    const seen = new Set();
    let n = 0;
    for (let i = 0; i < (paths || []).length; i++) {
        const hit = factionMessagePath(paths[i]);
        if (!hit || seen.has(paths[i])) continue;
        seen.add(paths[i]);
        await scrubRemovedMessage(db, hit.faction, hit.msgId);
        n++;
    }
    return n;
}

// Copies of removed faction chat messages, for admins only (rules deny all
// client access; admins read them through the deletedMessages action).
//   faction_chat_deleted/{faction}__{msgId}
// Seed-phrase removals, and any message that looks like a seed phrase, are
// saved without text, quote or reason.
const DELETED_COPIES = 'faction_chat_deleted';
const DELETED_COPY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const FACTION_TOP_SCAN_CAP = 240;
const REASON_MAX = 200;

// A Firestore timestamp, which a TTL policy can use.
function copyTimestamp(ms) {
    try { return require('firebase-admin/firestore').Timestamp.fromMillis(ms); } catch (e) { return new Date(ms); }
}

function looksLikeSeed(m) {
    if (!m) return false;
    if (m.seedBlocked === true) return true;
    const text = typeof m.text === 'string' ? m.text : '';
    const quote = typeof m.replyToText === 'string' ? m.replyToText : '';
    if (text && seedGuard.hasSeedPhrase(text)) return true;
    if (quote && seedGuard.hasSeedPhrase(quote)) return true;
    if (text && quote && seedGuard.hasSeedPhrase(quote + ' ' + text)) return true;
    return false;
}

function cleanReason(raw) {
    if (typeof raw !== 'string') return '';
    const r = cleanText(raw).trim();
    if (!r) return '';
    if (seedGuard.hasSeedPhrase(r)) return '';
    return Array.from(r).slice(0, REASON_MAX).join('');
}

function buildDeletedCopy(faction, mid, m, by, now) {
    const seed = by.seed === true;
    const doc = {
        faction: faction,
        msgId: mid,
        authorUid: String(m.uid || ''),
        authorName: Array.from(String(m.name || 'Player')).slice(0, USERNAME_MAX).join(''),
        authorRole: String(m.role || 'member'),
        removedByUid: String(by.byUid || ''),
        removedByName: String(by.byName || ''),
        removedByRole: String(by.byRole || ''),
        removedAtMs: now,
        seedRemoved: seed,
        expireAt: copyTimestamp(now + DELETED_COPY_TTL_MS),
    };
    if (!seed) {
        doc.text = String(m.text || '');
        if (m.replyTo) {
            doc.replyToName = String(m.replyToName || '');
            doc.replyToText = String(m.replyToText || '');
        }
        if (by.reason) doc.reason = by.reason;
    }
    return doc;
}

function docAt(db, p) {
    if (typeof db.doc === 'function') return db.doc(p);
    const parts = p.split('/');
    let ref = db.collection(parts[0]).doc(parts[1]);
    for (let i = 2; i < parts.length; i += 2) ref = ref.collection(parts[i]).doc(parts[i + 1]);
    return ref;
}

// Seed guard: save a copy without any text, then delete, in one batch. A
// message already gone is left alone. Safe to run twice.
async function recordSeedRemoval(db, path, now) {
    const hit = factionMessagePath(path);
    if (!db || !hit || typeof db.batch !== 'function') return false;
    const ref = docAt(db, path);
    const snap = await ref.get();
    if (!snap || !snap.exists) return false;
    const m = snap.data() || {};
    const copyRef = db.collection(DELETED_COPIES).doc(hit.faction + '__' + hit.msgId);
    const batch = db.batch();
    batch.set(copyRef, buildDeletedCopy(hit.faction, hit.msgId, m, { byUid: '', byName: '', byRole: 'seed_guard', seed: true }, now));
    batch.delete(ref);
    await batch.commit();
    return true;
}

function buildSeedCopy(path, m, now) {
    const hit = factionMessagePath(path);
    if (!hit) return null;
    return {
        id: hit.faction + '__' + hit.msgId,
        doc: buildDeletedCopy(hit.faction, hit.msgId, m || {}, { byUid: '', byName: '', byRole: 'seed_guard', seed: true }, now),
    };
}

// A delete that cannot finish yet hides the message instead. Keep the no-text
// copy now, while the message is still stored. Never replaces an existing copy.
async function recordSeedHidden(db, path, now) {
    const c = buildSeedCopy(path, null, now);
    if (!db || !c) return false;
    const copyRef = db.collection(DELETED_COPIES).doc(c.id);
    if ((await copyRef.get()).exists) return false;
    const snap = await docAt(db, path).get();
    if (!snap || !snap.exists) return false;
    const full = buildSeedCopy(path, snap.data() || {}, now);
    await copyRef.set(full.doc);
    return true;
}

function bindFactionChats(functionsV1, deps) {
    const handlers = createFactionChatHandlers(Object.assign({ HttpsError: functionsV1.https.HttpsError }, deps || {}));
    const opts = { enforceAppCheck: true, timeoutSeconds: 30 };
    return {
        factionChatAction: functionsV1.runWith(opts).https.onCall(handlers.factionChatAction),
    };
}

module.exports = {
    FACTION_IDS: FACTION_IDS,
    FACTION_LABEL: FACTION_LABEL,
    MSG_MAX: MSG_MAX,
    OFFICERS_MIN: OFFICERS_MIN,
    OFFICERS_MAX: OFFICERS_MAX,
    LAUNCH_MS: LAUNCH_MS,
    LEADER_SOURCE: LEADER_SOURCE,
    RATES: RATES,
    cleanText: cleanText,
    linkCheck: linkCheck,
    validateMessage: validateMessage,
    validateOfficerSet: validateOfficerSet,
    emojiOk: emojiOk,
    planRate: planRate,
    playerLevel: playerLevel,
    OFFICER_MIN_LEVEL: OFFICER_MIN_LEVEL,
    REMOVED_LABEL: REMOVED_LABEL,
    scrubRemovedMessage: scrubRemovedMessage,
    scrubRemovedPaths: scrubRemovedPaths,
    recordSeedRemoval: recordSeedRemoval,
    recordSeedHidden: recordSeedHidden,
    buildSeedCopy: buildSeedCopy,
    DELETED_COPIES: DELETED_COPIES,
    DELETED_COPY_TTL_MS: DELETED_COPY_TTL_MS,
    staffRole: staffRole,
    monthKeyOf: monthKeyOf,
    monthStartMs: monthStartMs,
    nextMonthKey: nextMonthKey,
    monthBounds: monthBounds,
    leadershipId: leadershipId,
    createFactionChatHandlers: createFactionChatHandlers,
    bindFactionChats: bindFactionChats,
};
