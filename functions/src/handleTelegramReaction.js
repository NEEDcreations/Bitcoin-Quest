/**
 * handleTelegramWebhook - inbound Telegram -> Global Chat bridge, plus
 * Telegram emoji reactions -> Global Chat reactions.
 *
 * Telegram delivers a bot's updates to ONE webhook URL. The live webhook for
 * @GlobalChat_603BTC_bot points at the Cloudflare Worker chat-bridge, so this
 * function receives nothing today. This handler takes over the Worker's
 * inbound job (group messages and the broadcast channel) and adds reactions.
 *
 * Invariants:
 * - X-Telegram-Bot-Api-Secret-Token is checked first; wrong/missing -> 200, no work.
 * - Recovery-phrase check (seedGuard) runs on every inbound text path (text,
 *   caption, reply quote, forwarded sender name, edits, channel posts,
 *   sticker/animation captions) before any media download or write, fail closed.
 * - Phil's posts get Phil's app uid only when his Telegram id is allow-listed in
 *   config/telegram_mirror. Other members keep the Worker's tg_<id> identity.
 *   Anonymous admins keep the Worker's identity (tg_<GroupAnonymousBot id>) and
 *   never get Phil's uid. Reactions follow the same identity rules.
 * - Telegram-origin docs never carry telegramMsgId / telegramChatId, because
 *   retractMirroredChat deletes the Telegram message of any doc that has
 *   telegramMsgId once the doc is deleted or hidden. They carry tgMsgId only.
 * - Transient failures (Firestore, config read, Telegram 429/5xx, network,
 *   Storage) answer 500 so Telegram retries. Writes are idempotent.
 * - Logs carry skip/result reasons only: no ids, names, message text or tokens.
 *   Telegram file URLs contain the bot token and are never stored or logged.
 */

const functionsV1 = require('firebase-functions/v1');
const admin = require('./firebaseAdmin.js');
const crypto = require('crypto');
const seedGuard = require('./seedGuard');
const killSwitch = require('./killSwitch');
const { adminToken, adminTokenSecret, tgBotToken, tgBotTokenSecret } = require('./sensitiveSecrets');
const { runtimeSa } = require('./runtimeServiceAccounts');
const { projectFromEnv, telegramMediaBucketFromEnv } = require('./telegramMediaBucket');

const CHAT_COLLECTION = 'global_chat';
const CONFIG_DOC_PATH = 'config/telegram_mirror';
const DEFAULT_CHAT_ID = '-1003827558565';
const BROADCAST_CHANNEL_ID = '-1003745860336';
const GROUP_ANONYMOUS_BOT_ID = '1087968824';
const MAX_TEXT_LEN = 2000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// chatTelegramMirror.js MAX_BATCH_ITEMS: most docs one Telegram message can carry.
const MAX_BATCH_DOCS = 30;
const ALLOWED_UPDATES = ['message', 'edited_message', 'channel_post', 'message_reaction', 'message_reaction_count'];
const CONFIG_CACHE_TTL_MS = 60 * 1000;
const DOC_IMAGE_MIMES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
// When a client-made doc already sits at the deterministic id, the bridged
// copy goes to the same id plus this suffix.
const ALT_DOC_SUFFIX = '_m';
// Rate caps (fixed windows, counted in Firestore so they hold across instances).
const RATE_COLLECTION = 'telegram_mirror_rate';
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_SENDER_MAX = 20;      // per other sender, per 10 minutes
const RATE_PHIL_MAX = 120;       // Phil, per 10 minutes
const RATE_GLOBAL_MAX = 300;     // everyone together, per 10 minutes
// Retry budget for transient failures: after this many failed tries or this
// long since the first failure, answer 200 so later updates are not held up.
const RETRY_COLLECTION = 'telegram_mirror_retries';
const MAX_RETRY_ATTEMPTS = 10;
const MAX_RETRY_AGE_MS = 2 * 60 * 60 * 1000;

let _configCache = { at: 0, value: null };

class TransientError extends Error {
    constructor(reason) {
        super(reason);
        this.transient = true;
        this.reason = reason;
    }
}

function getDb(deps) { return (deps && deps.db) || admin.firestore(); }
function getStorageBucket(deps) {
    if (deps && deps.bucket) return deps.bucket;
    return admin.storage().bucket(telegramMediaBucketFromEnv());
}
function getFetch(deps) {
    if (deps && deps.fetch) return deps.fetch;
    if (typeof fetch === 'function') return fetch;
    return require('node-fetch');
}
function getFieldValue(deps) { return (deps && deps.FieldValue) || admin.firestore.FieldValue; }
function getTimestamp(deps) { return (deps && deps.Timestamp) || admin.firestore.Timestamp; }
function webhookSecret(env) { return ((env || process.env).TG_WEBHOOK_SECRET || ''); }
function botToken(env) {
    if (env && Object.prototype.hasOwnProperty.call(env, 'TG_BOT_TOKEN')) return env.TG_BOT_TOKEN || '';
    return tgBotToken();
}

function safeTimingEqual(a, b) {
    try {
        const ba = Buffer.from(String(a));
        const bb = Buffer.from(String(b));
        if (ba.length !== bb.length) return false;
        return crypto.timingSafeEqual(ba, bb);
    } catch (e) {
        return false;
    }
}

function verifyWebhookSecret(req, env) {
    const expected = webhookSecret(env);
    if (!expected) {
        console.error('[TG_WEBHOOK] TG_WEBHOOK_SECRET not set, rejecting all incoming requests');
        return false;
    }
    const header = (req.headers && req.headers['x-telegram-bot-api-secret-token']) || '';
    if (!header) return false;
    return safeTimingEqual(header, expected);
}

function parseAllowedIds(raw) {
    const out = new Set();
    const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
    for (const item of list) {
        const s = String(item == null ? '' : item).trim();
        if (/^\d+$/.test(s)) out.add(s);
    }
    return out;
}

/**
 * Config from config/telegram_mirror (60 s cache). A missing doc means "no
 * Phil mapping" (other members still bridge under tg_<id>). A FAILED read
 * throws TransientError and is never cached, so it can't look like a skip.
 */
async function loadBridgeConfig(deps) {
    const env = (deps && deps.env) || process.env;
    const now = (deps && typeof deps.now === 'number') ? deps.now : Date.now();
    const useCache = !(deps && deps.skipConfigCache);
    if (useCache && _configCache.value && (now - _configCache.at) < CONFIG_CACHE_TTL_MS) return _configCache.value;

    let docData = {};
    try {
        const snap = await getDb(deps).doc(CONFIG_DOC_PATH).get();
        if (snap && snap.exists) docData = snap.data() || {};
    } catch (e) {
        throw new TransientError('config_read_failed');
    }
    const cfg = {
        chatId: String(env.TG_CHAT_ID || docData.chatId || '').trim() || DEFAULT_CHAT_ID,
        philTelegramIds: parseAllowedIds(docData.philTelegramIds || docData.allowedUserIds || docData.philTelegramId),
        philAppUid: String(docData.philAppUid || '').trim(),
        philDisplayName: String(docData.philDisplayName || '').trim(),
    };
    if (useCache) _configCache = { at: now, value: cfg };
    return cfg;
}

function isPhilUser(user, cfg) {
    if (!user || user.is_bot === true || !cfg) return false;
    if (!cfg.philAppUid || !cfg.philTelegramIds || cfg.philTelegramIds.size === 0) return false;
    const id = user.id != null ? String(user.id) : '';
    return /^\d+$/.test(id) && cfg.philTelegramIds.has(id);
}

function isAnonymousAdminPost(msg) {
    if (!msg || !msg.sender_chat) return false;
    const from = msg.from || {};
    return String(from.id) === GROUP_ANONYMOUS_BOT_ID || from.username === 'GroupAnonymousBot'
        || String(msg.sender_chat.id) === String(msg.chat && msg.chat.id);
}

/**
 * Who a group message is shown as. Returns null to skip.
 */
function resolveSender(msg, cfg, env) {
    const tok = botToken(env);
    const botId = tok && tok.includes(':') ? tok.split(':')[0] : '';
    const from = msg.from || null;
    if (from && botId && String(from.id) === botId) return null;
    if (isAnonymousAdminPost(msg)) {
        // Same identity the Worker used: never Phil's app uid.
        return { uid: 'tg_' + (from && from.id != null ? String(from.id) : 'anon'), name: 'Telegram', userTag: from && from.username ? '@' + from.username : '', phil: false };
    }
    if (!from || from.id == null || from.is_bot === true) return null;
    if (isPhilUser(from, cfg)) {
        return { uid: cfg.philAppUid, name: cfg.philDisplayName || displayName(from), userTag: from.username ? '@' + from.username : '', phil: true };
    }
    return { uid: 'tg_' + String(from.id), name: displayName(from), userTag: from.username ? '@' + from.username : '', phil: false };
}

function displayName(from) {
    let n = (from && from.first_name) || 'User';
    if (from && from.last_name) n += ' ' + from.last_name;
    return String(n).slice(0, 80);
}

function containsSeedPhrase(fields) {
    try {
        if (!seedGuard || typeof seedGuard.hasSeedPhrase !== 'function') return true;
        const parts = [];
        for (const f of (fields || [])) {
            const s = String(f == null ? '' : f).trim();
            if (!s) continue;
            if (seedGuard.hasSeedPhrase(s)) return true;
            parts.push(s);
        }
        if (parts.length > 1 && seedGuard.hasSeedPhrase(parts.join(' '))) return true;
        return false;
    } catch (e) {
        return true;
    }
}

function deterministicDocId(chatId, messageId) {
    const cleanChat = String(chatId || '').replace(/[^A-Za-z0-9_-]/g, '');
    const cleanMsg = String(messageId || '').replace(/[^0-9]/g, '');
    if (!cleanChat || !cleanMsg) return '';
    return 'tg_' + cleanChat + '_' + cleanMsg;
}

// Outbound copies look like "[Global] Name: text" (chatTelegramMirror.js) or
// "[GGs] Name: text". Older bridge copies started with "[🌐".
function isEchoText(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    return /^\[(?:🌐|Global\]|GGs\])/.test(t);
}

function isValidEmoji(emoji) {
    if (typeof emoji !== 'string' || !emoji || emoji.length > 10) return false;
    return !/[<>"'\\&;(){}]/.test(emoji);
}

function reactionToEmoji(reaction) {
    if (!reaction) return null;
    if (reaction.emoji) return isValidEmoji(reaction.emoji) ? reaction.emoji : null;
    if (reaction.custom_emoji_id) return '🎨';
    if (reaction.type === 'paid') return '⭐';
    return null;
}

/**
 * Media the Worker handled: photo, image document, animation (GIF/MP4), sticker.
 * Returns { fileId, kind: 'image'|'gif', ... } or { skip } for unsupported docs.
 */
function extractMediaSpec(msg) {
    if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        const photo = msg.photo[msg.photo.length - 1];
        if (photo && photo.file_id) {
            if (Number(photo.file_size || 0) > MAX_IMAGE_BYTES) return { permanent: 'photo_too_big' };
            return { fileId: photo.file_id, kind: 'image', fallbackExt: 'jpg', fallbackMime: 'image/jpeg' };
        }
    }
    if (msg.document && msg.document.file_id) {
        const mime = String(msg.document.mime_type || '').toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(DOC_IMAGE_MIMES, mime)) return { permanent: 'document_type_not_supported' };
        if (Number(msg.document.file_size || 0) > MAX_IMAGE_BYTES) return { permanent: 'document_too_big' };
        return { fileId: msg.document.file_id, kind: 'image', fallbackExt: DOC_IMAGE_MIMES[mime], fallbackMime: mime };
    }
    if (msg.animation && msg.animation.file_id) {
        if (Number(msg.animation.file_size || 0) > MAX_IMAGE_BYTES) return { permanent: 'animation_too_big' };
        return { fileId: msg.animation.file_id, kind: 'gif', fallbackExt: 'mp4', fallbackMime: 'video/mp4' };
    }
    if (msg.sticker && msg.sticker.file_id) {
        if (msg.sticker.is_animated || msg.sticker.is_video) return { stickerText: '(sticker: ' + (msg.sticker.emoji || '🎭') + ')' };
        if (Number(msg.sticker.file_size || 0) > MAX_IMAGE_BYTES) return { permanent: 'sticker_too_big' };
        return { fileId: msg.sticker.file_id, kind: 'image', fallbackExt: 'webp', fallbackMime: 'image/webp', stickerEmoji: msg.sticker.emoji || '' };
    }
    return null;
}

/**
 * Stored type comes only from the file's first bytes. Only JPEG, PNG, GIF and
 * WebP are stored; anything else (HTML, SVG, MP4/WEBM animations, TGS) is null.
 */
function detectImageType(buf) {
    if (!buf || buf.length < 6) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return { ext: 'png', mime: 'image/png' };
    const head6 = buf.slice(0, 6).toString('latin1');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return { ext: 'gif', mime: 'image/gif' };
    if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    return null;
}

function httpRetryable(status) {
    const s = Number(status) || 0;
    return s === 0 || s === 408 || s === 429 || s >= 500;
}

function headerValue(res, name) {
    const h = res && res.headers;
    if (!h) return null;
    if (typeof h.get === 'function') return h.get(name);
    return h[name] != null ? h[name] : null;
}

async function cancelBody(res) {
    try {
        const b = res && res.body;
        if (b && typeof b.cancel === 'function') await b.cancel();
        else if (b && typeof b.destroy === 'function') b.destroy();
    } catch (e) { /* best effort */ }
}

/**
 * Read a download without holding more than maxBytes + one chunk in memory.
 * Returns { buf } or { tooBig: true }. Throws on stream errors.
 */
async function readBodyLimited(res, maxBytes) {
    const declared = Number(headerValue(res, 'content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
        await cancelBody(res);
        return { tooBig: true };
    }
    const body = res && res.body;
    const chunks = [];
    let total = 0;
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        while (true) {
            const step = await reader.read();
            if (step.done) break;
            const chunk = Buffer.from(step.value);
            total += chunk.length;
            if (total > maxBytes) {
                try { await reader.cancel(); } catch (e) { /* best effort */ }
                return { tooBig: true };
            }
            chunks.push(chunk);
        }
        return { buf: Buffer.concat(chunks, total) };
    }
    if (body && typeof body[Symbol.asyncIterator] === 'function') {
        for await (const part of body) {
            const chunk = Buffer.from(part);
            total += chunk.length;
            if (total > maxBytes) {
                if (typeof body.destroy === 'function') body.destroy();
                return { tooBig: true };
            }
            chunks.push(chunk);
        }
        return { buf: Buffer.concat(chunks, total) };
    }
    // Never buffer a response that cannot be read as a bounded stream.
    await cancelBody(res);
    return { noStream: true };
}

/**
 * Download from Telegram and store in Firebase Storage. Returns
 * { url, detectedKind } or { permanent: reason }. Throws TransientError on retryable failures.
 */
async function uploadTelegramMedia(spec, chatId, messageId, deps) {
    const token = botToken((deps && deps.env) || process.env);
    if (!token) throw new TransientError('bot_token_missing');
    const fetchImpl = getFetch(deps);
    let filePath;
    let declaredSize = 0;
    try {
        const metaRes = await fetchImpl('https://api.telegram.org/bot' + token + '/getFile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file_id: spec.fileId }),
        });
        const meta = metaRes ? await metaRes.json().catch(() => null) : null;
        if (!metaRes || !metaRes.ok || !meta || !meta.ok) {
            const status = metaRes ? metaRes.status : 0;
            if (httpRetryable(status)) throw new TransientError('getfile_retryable');
            // Telegram answers 400 "file is too big" for files over 20 MB.
            return { permanent: 'getfile_rejected' };
        }
        filePath = meta.result && meta.result.file_path;
        declaredSize = Number(meta.result && meta.result.file_size) || 0;
    } catch (e) {
        if (e instanceof TransientError) throw e;
        throw new TransientError('getfile_network');
    }
    if (!filePath || typeof filePath !== 'string' || filePath.includes('..')) return { permanent: 'bad_file_path' };
    if (declaredSize > MAX_IMAGE_BYTES) return { permanent: 'file_too_big' };

    let buf;
    try {
        const fileRes = await fetchImpl('https://api.telegram.org/file/bot' + token + '/' + filePath);
        if (!fileRes || !fileRes.ok) {
            const status = fileRes ? fileRes.status : 0;
            if (httpRetryable(status)) throw new TransientError('download_retryable');
            return { permanent: 'download_rejected' };
        }
        const read = await readBodyLimited(fileRes, MAX_IMAGE_BYTES);
        if (read.tooBig) return { permanent: 'file_too_big' };
        if (read.noStream) return { permanent: 'download_not_streamed' };
        buf = read.buf;
    } catch (e) {
        if (e instanceof TransientError) throw e;
        throw new TransientError('download_network');
    }
    if (!buf || buf.length === 0) return { permanent: 'empty_file' };
    if (buf.length > MAX_IMAGE_BYTES) return { permanent: 'file_too_big' };

    const detected = detectImageType(buf);
    if (!detected) return { permanent: 'file_type_not_allowed' };
    const ext = detected.ext;
    const contentType = detected.mime;
    const cleanChat = String(chatId || '').replace(/[^A-Za-z0-9_-]/g, '');
    const cleanMsg = String(messageId || '').replace(/[^0-9]/g, '');
    const objectPath = 'chat-images/tg/' + cleanChat + '_' + cleanMsg + '.' + ext;
    const downloadToken = crypto.randomUUID();
    const docId = deterministicDocId(chatId, messageId);
    try {
        const bucket = getStorageBucket(deps);
        const file = bucket.file(objectPath);
        let token = downloadToken;
        try {
            // Create only: the runtime account has no delete or overwrite permission.
            await file.save(buf, {
                resumable: false,
                contentType: contentType,
                preconditionOpts: { ifGenerationMatch: 0 },
                metadata: { metadata: { telegramMediaToken: downloadToken, telegramDocId: docId } },
            });
        } catch (saveErr) {
            const code = saveErr && Number(saveErr.code);
            if (![403, 409, 412].includes(code) || typeof file.getMetadata !== 'function') throw saveErr;
            // A previous delivery may have stored the image before its chat write failed.
            let existing;
            try { [existing] = await file.getMetadata(); } catch (_) { throw saveErr; }
            const meta = (existing && existing.metadata) || {};
            if (!meta.telegramMediaToken || meta.telegramDocId !== docId) throw saveErr;
            token = String(meta.telegramMediaToken);
        }
        const fileName = objectPath.slice('chat-images/tg/'.length);
        return {
            url: mediaUrl(fileName, token),
            detectedKind: ext === 'gif' ? 'gif' : 'image',
        };
    } catch (e) {
        throw new TransientError('storage_write_failed');
    }
}

function mediaUrl(fileName, token) {
    const project = projectFromEnv(process.env);
    return 'https://us-central1-' + project + '.cloudfunctions.net/handleTelegramWebhook/media/'
        + encodeURIComponent(fileName) + '?t=' + encodeURIComponent(token);
}

const SERVED_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm']);

/**
 * Serve one file from the private Telegram media bucket. The unguessable
 * link is stored on the Global Chat message; serving stops when that
 * message is deleted or hidden.
 */
async function serveTelegramMedia(req, deps) {
    const notFound = { status: 404, body: 'Not found' };
    const rawPath = String((req && (req.path || req.url)) || '').split('?')[0];
    const m = /(?:^|\/)media\/([A-Za-z0-9_-]{1,180}\.(?:jpg|jpeg|png|gif|webp|mp4|webm))$/.exec(rawPath);
    if (!m) return null;
    const fileName = m[1];
    const token = req.query && req.query.t;
    if (typeof token !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(token)) return notFound;
    try {
        const bucket = getStorageBucket(deps);
        const file = bucket.file('chat-images/tg/' + fileName);
        let meta;
        try { [meta] = await file.getMetadata(); }
        catch (e) { if (e && Number(e.code) === 404) return notFound; throw e; }
        const custom = (meta && meta.metadata) || {};
        if (!custom.telegramMediaToken || !safeTimingEqual(token, String(custom.telegramMediaToken))) return notFound;
        const docId = String(custom.telegramDocId || '');
        if (!docId.startsWith('tg_') || docId.includes('/')) return notFound;

        const db = getDb(deps);
        const expected = mediaUrl(fileName, token);
        let visible = false;
        for (const id of [docId, docId + ALT_DOC_SUFFIX]) {
            const snap = await db.collection(CHAT_COLLECTION).doc(id).get();
            if (!snap || !snap.exists) continue;
            const d = snap.data() || {};
            if (d.source !== 'telegram') continue;
            if (d.deleted === true || d.uid === 'deleted' || d.hidden === true || d.moderated === true
                || d.moderationRejected === true || d.spam === true || d.seedBlocked === true) continue;
            if (d.imageUrl === expected || d.gifUrl === expected) { visible = true; break; }
        }
        if (!visible) return notFound;
        const contentType = String((meta && meta.contentType) || '');
        if (!SERVED_MEDIA_TYPES.has(contentType)) return notFound;
        if (Number(meta.size || 0) > MAX_IMAGE_BYTES) return notFound;
        const headers = {
            'Content-Type': contentType,
            'Cache-Control': 'private, max-age=60',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Referrer-Policy': 'no-referrer',
            'Cross-Origin-Resource-Policy': 'cross-origin',
        };
        if (req.method === 'HEAD') return { status: 200, body: '', headers };
        const [data] = await file.download();
        if (!data || data.length > MAX_IMAGE_BYTES) return notFound;
        return { status: 200, body: data, headers };
    } catch (e) {
        console.error('[TG_WEBHOOK] media read failed');
        return { status: 503, body: 'Unavailable' };
    }
}

// Reply quotes: strip the outbound prefix so the quote shows the real author.
function extractReplyInfo(msg) {
    const r = msg && msg.reply_to_message;
    if (!r) return null;
    let replyName = (r.from && (r.from.first_name || r.from.username)) || 'User';
    let replyText = String(r.text || r.caption || '').trim();
    const m = replyText.match(/^\[(?:Global|GGs)\]\s+([^\n:]{1,80}):\s*([\s\S]*)$/)
        || replyText.match(/^\[🌐\s+([^\]\n]+)\]\s*\n?([\s\S]*)$/);
    if (m) {
        replyName = m[1].trim();
        let body = m[2].trim();
        const ctx = body.match(/^↩️\s+[^\n]+\n\n([\s\S]*)$/);
        if (ctx) body = ctx[1].trim();
        replyText = body;
    }
    return { replyToName: String(replyName).slice(0, 60), replyToText: String(replyText).slice(0, 100) };
}

function forwardSenderName(msg) {
    const fo = msg && msg.forward_origin;
    return (fo && (fo.sender_user_name || (fo.sender_user && (fo.sender_user.first_name || fo.sender_user.username)) || (fo.chat && fo.chat.title) || (fo.sender_chat && fo.sender_chat.title)))
        || (msg && msg.forward_sender_name) || '';
}

function logSkip(reason) { console.log('[TG_WEBHOOK] skipped: ' + reason); }

async function createOnce(db, docRef, docData) {
    let created = false;
    let existing = null;
    try {
        await db.runTransaction(async (tx) => {
            created = false;
            existing = null;
            const snap = await tx.get(docRef);
            if (snap && snap.exists) { existing = snap.data() || {}; return; }
            tx.set(docRef, docData);
            created = true;
        });
    } catch (e) {
        throw new TransientError('chat_write_failed');
    }
    return { created, existing };
}

/**
 * Where a bridged copy goes. The deterministic id tg_<chat>_<msg> is used when
 * it is free or already holds the Telegram copy. If a doc made by someone
 * else (not source 'telegram') sits there, the copy goes to the alternate id
 * tg_<chat>_<msg>_m, and that is logged. Returns { ref, id, duplicate } or
 * { occupied: true } when both ids are taken by non-Telegram docs.
 */
async function pickBridgedSlot(db, docId) {
    const col = db.collection(CHAT_COLLECTION);
    const ref = col.doc(docId);
    const snap = await readDoc(ref);
    if (!snap || !snap.exists) return { ref, id: docId, duplicate: false };
    if ((snap.data() || {}).source === 'telegram') return { ref, id: docId, duplicate: true };
    console.warn('[TG_WEBHOOK] bridged id already used by a non-Telegram doc, using the alternate id');
    const altId = docId + ALT_DOC_SUFFIX;
    const altRef = col.doc(altId);
    const altSnap = await readDoc(altRef);
    if (!altSnap || !altSnap.exists) return { ref: altRef, id: altId, duplicate: false };
    if ((altSnap.data() || {}).source === 'telegram') return { ref: altRef, id: altId, duplicate: true };
    console.warn('[TG_WEBHOOK] alternate bridged id also used by a non-Telegram doc, skipped');
    return { occupied: true };
}

/** Create the bridged copy, handling a doc that appears at the id meanwhile. */
async function writeBridged(db, slot, docId, docData) {
    const first = await createOnce(db, slot.ref, docData);
    if (first.created) return { created: true };
    if (first.existing && first.existing.source === 'telegram') return { duplicate: true };
    if (slot.id !== docId) {
        console.warn('[TG_WEBHOOK] alternate bridged id also used by a non-Telegram doc, skipped');
        return { occupied: true };
    }
    console.warn('[TG_WEBHOOK] bridged id already used by a non-Telegram doc, using the alternate id');
    const altRef = db.collection(CHAT_COLLECTION).doc(docId + ALT_DOC_SUFFIX);
    const second = await createOnce(db, altRef, docData);
    if (second.created) return { created: true };
    if (second.existing && second.existing.source === 'telegram') return { duplicate: true };
    console.warn('[TG_WEBHOOK] alternate bridged id also used by a non-Telegram doc, skipped');
    return { occupied: true };
}

/** The Telegram copy for an edit: deterministic id, else the alternate id. */
async function findBridgedDocForEdit(db, docId) {
    for (const id of [docId, docId + ALT_DOC_SUFFIX]) {
        const ref = db.collection(CHAT_COLLECTION).doc(id);
        const snap = await readDoc(ref);
        if (snap && snap.exists && (snap.data() || {}).source === 'telegram') return { ref, data: snap.data() || {} };
    }
    return null;
}

async function readDoc(ref) {
    try { return await ref.get(); } catch (e) { throw new TransientError('chat_read_failed'); }
}

/**
 * Build media + text for a message. Returns { text, imageUrl, gifUrl, drop } .
 */
async function resolveContent(msg, chatId, deps) {
    let text = String(msg.text || msg.caption || '').trim();
    const spec = extractMediaSpec(msg);
    let imageUrl = null;
    let gifUrl = null;
    if (spec && spec.stickerText) {
        if (!text) text = spec.stickerText;
        return { text, imageUrl, gifUrl };
    }
    if (spec) {
        let res;
        if (spec.permanent) res = { permanent: spec.permanent };
        else res = await uploadTelegramMedia(spec, chatId, msg.message_id, deps);
        if (res.url) {
            if (spec.kind === 'gif' || res.detectedKind === 'gif') gifUrl = res.url; else imageUrl = res.url;
            if (!text && spec.stickerEmoji) text = spec.stickerEmoji;
        } else {
            console.warn('[TG_WEBHOOK] media dropped: ' + res.permanent);
        }
    }
    return { text, imageUrl, gifUrl };
}

async function handleIncomingMessage(msg, deps) {
    if (!msg || !msg.chat || msg.message_id == null) { logSkip('malformed'); return { skipped: 'malformed' }; }
    if (msg.new_chat_members || msg.left_chat_member || msg.new_chat_participant || msg.left_chat_participant
        || msg.group_chat_created || msg.migrate_to_chat_id || msg.pinned_message) {
        logSkip('service'); return { skipped: 'service' };
    }
    if (msg.is_automatic_forward) { logSkip('auto_forward'); return { skipped: 'auto_forward' }; }
    if (msg.forward_origin && msg.forward_origin.type === 'channel') { logSkip('channel_forward'); return { skipped: 'channel_forward' }; }
    if (msg.sender_chat && String(msg.sender_chat.id) === BROADCAST_CHANNEL_ID) { logSkip('broadcast_copy'); return { skipped: 'broadcast_copy' }; }

    const cfg = await loadBridgeConfig(deps);
    if (String(msg.chat.id) !== String(cfg.chatId)) { logSkip('wrong_chat'); return { skipped: 'wrong_chat' }; }

    const sender = resolveSender(msg, cfg, (deps && deps.env) || process.env);
    if (!sender) { logSkip('sender_skipped'); return { skipped: 'sender_skipped' }; }

    const rawText = String(msg.text || msg.caption || '').trim();
    if (isEchoText(rawText)) { logSkip('echo_prefix'); return { skipped: 'echo_prefix' }; }
    if (rawText && /^\/[a-zA-Z]/.test(rawText)) { logSkip('bot_command'); return { skipped: 'bot_command' }; }

    const replyInfo = extractReplyInfo(msg);
    if (containsSeedPhrase([
        sender.name,
        rawText,
        replyInfo ? replyInfo.replyToName : '',
        replyInfo ? replyInfo.replyToText : '',
        forwardSenderName(msg),
    ])) {
        logSkip('seed_guard'); return { skipped: 'seed_guard' };
    }

    const docId = deterministicDocId(msg.chat.id, msg.message_id);
    if (!docId) { logSkip('bad_doc_id'); return { skipped: 'bad_doc_id' }; }
    const db = getDb(deps);
    const slot = await pickBridgedSlot(db, docId);
    if (slot.duplicate) { logSkip('duplicate'); return { skipped: 'duplicate' }; }
    if (slot.occupied) { logSkip('id_occupied'); return { skipped: 'id_occupied' }; }

    const content = await resolveContent(msg, msg.chat.id, deps);
    if (!content.text && !content.imageUrl && !content.gifUrl) { logSkip('empty_or_media_unavailable'); return { skipped: 'empty_or_media_unavailable' }; }

    const Timestamp = getTimestamp(deps);
    const tsDate = typeof msg.date === 'number' && msg.date > 0 ? new Date(msg.date * 1000) : new Date();
    // Same shape the Worker wrote, plus nothing that lets retractMirroredChat
    // delete the original Telegram post.
    const docData = {
        text: content.text.slice(0, MAX_TEXT_LEN),
        name: sender.name,
        userTag: sender.userTag || '',
        uid: sender.uid,
        ts: Timestamp && typeof Timestamp.fromDate === 'function' ? Timestamp.fromDate(tsDate) : tsDate,
        source: 'telegram',
        tgMsgId: Number(msg.message_id),
        isNachoAuto: false,
    };
    if (content.imageUrl) docData.imageUrl = content.imageUrl;
    if (content.gifUrl) docData.gifUrl = content.gifUrl;
    if (msg.media_group_id) docData.tgMediaGroupId = String(msg.media_group_id).slice(0, 64);
    if (replyInfo) {
        docData.replyToName = replyInfo.replyToName;
        docData.replyToText = replyInfo.replyToText;
    }
    const w = await writeBridged(db, slot, docId, docData);
    if (!w.created) { const why = w.occupied ? 'id_occupied' : 'duplicate'; logSkip(why); return { skipped: why }; }
    console.log('[TG_WEBHOOK] bridged inbound message, image:', !!content.imageUrl, 'gif:', !!content.gifUrl, 'phil:', !!sender.phil);
    return { created: true };
}

/**
 * Broadcast channel -> Global Chat (one way), same as the Worker's handleBroadcastPost.
 */
async function handleBroadcastPost(post, deps) {
    if (!post || !post.chat || post.message_id == null) { logSkip('malformed_channel_post'); return { skipped: 'malformed_channel_post' }; }
    if (String(post.chat.id) !== BROADCAST_CHANNEL_ID) { logSkip('other_channel'); return { skipped: 'other_channel' }; }
    const rawText = String(post.text || post.caption || '').trim();
    const name = '📢 603BTC Updates';
    if (containsSeedPhrase([name, rawText, forwardSenderName(post)])) { logSkip('seed_guard_channel'); return { skipped: 'seed_guard_channel' }; }
    const docId = deterministicDocId(post.chat.id, post.message_id);
    if (!docId) { logSkip('bad_doc_id'); return { skipped: 'bad_doc_id' }; }
    const db = getDb(deps);
    const slot = await pickBridgedSlot(db, docId);
    if (slot.duplicate) { logSkip('duplicate'); return { skipped: 'duplicate' }; }
    if (slot.occupied) { logSkip('id_occupied'); return { skipped: 'id_occupied' }; }
    const content = await resolveContent(post, post.chat.id, deps);
    const text = content.text || (content.imageUrl || content.gifUrl ? '📢 [Image]' : '');
    if (!text) { logSkip('empty_channel_post'); return { skipped: 'empty_channel_post' }; }
    const Timestamp = getTimestamp(deps);
    const tsDate = typeof post.date === 'number' && post.date > 0 ? new Date(post.date * 1000) : new Date();
    const docData = {
        text: text.slice(0, MAX_TEXT_LEN),
        name: name,
        uid: 'tg_broadcast',
        ts: Timestamp && typeof Timestamp.fromDate === 'function' ? Timestamp.fromDate(tsDate) : tsDate,
        source: 'telegram',
        tgMsgId: Number(post.message_id),
        isNachoAuto: false,
    };
    if (content.imageUrl) docData.imageUrl = content.imageUrl;
    if (content.gifUrl) docData.gifUrl = content.gifUrl;
    const w = await writeBridged(db, slot, docId, docData);
    if (!w.created) { const why = w.occupied ? 'id_occupied' : 'duplicate'; logSkip(why); return { skipped: why }; }
    console.log('[TG_WEBHOOK] bridged broadcast post, image:', !!content.imageUrl);
    return { created: true };
}

/**
 * Edited Telegram message/caption: update the bridged copy if it exists.
 * Seed check on the new text and caption, fail closed (leave the old text).
 */
async function handleEditedMessage(msg, deps) {
    if (!msg || !msg.chat || msg.message_id == null) return { skipped: 'malformed' };
    const isBroadcast = String(msg.chat.id) === BROADCAST_CHANNEL_ID;
    const cfg = await loadBridgeConfig(deps);
    if (!isBroadcast && String(msg.chat.id) !== String(cfg.chatId)) { logSkip('wrong_chat_edit'); return { skipped: 'wrong_chat_edit' }; }
    const rawText = String(msg.text || msg.caption || '').trim();
    if (containsSeedPhrase([rawText])) { logSkip('seed_guard_edit'); return { skipped: 'seed_guard_edit' }; }
    if (isEchoText(rawText)) { logSkip('echo_prefix_edit'); return { skipped: 'echo_prefix_edit' }; }
    const docId = deterministicDocId(msg.chat.id, msg.message_id);
    const db = getDb(deps);
    const found = await findBridgedDocForEdit(db, docId);
    if (!found) { logSkip('edit_not_bridged'); return { skipped: 'edit_not_bridged' }; }
    const data = found.data;
    if (!rawText && !(data.imageUrl || data.gifUrl)) { logSkip('edit_empty'); return { skipped: 'edit_empty' }; }
    const FieldValue = getFieldValue(deps);
    try {
        await found.ref.update({
            text: rawText.slice(0, MAX_TEXT_LEN),
            editCount: FieldValue && typeof FieldValue.increment === 'function' ? FieldValue.increment(1) : ((data.editCount || 0) + 1),
        });
    } catch (e) {
        throw new TransientError('edit_write_failed');
    }
    console.log('[TG_WEBHOOK] applied Telegram edit');
    return { updated: true };
}

/**
 * Find the Global Chat docs a Telegram message maps to:
 *  - Telegram-origin: deterministic doc id (group or broadcast channel), or
 *    its alternate id, and ONLY if that doc has source 'telegram'. A doc at
 *    that id made by someone else is ignored.
 *  - Global-origin: app messages properly mapped by the outbound mirror,
 *    i.e. telegramMsgId == id (string), same chat when telegramChatId is
 *    stored. Batched sends store no telegramMsgId, so a reaction on a
 *    batched Telegram message finds nothing.
 */
async function findMappedChatDocs(db, chatId, messageId) {
    const direct = deterministicDocId(chatId, messageId);
    if (direct) {
        for (const id of [direct, direct + ALT_DOC_SUFFIX]) {
            const ref = db.collection(CHAT_COLLECTION).doc(id);
            const snap = await readDoc(ref);
            if (snap && snap.exists && (snap.data() || {}).source === 'telegram') return [ref];
        }
    }
    let q;
    try {
        q = await db.collection(CHAT_COLLECTION).where('telegramMsgId', '==', String(messageId)).limit(MAX_BATCH_DOCS + 1).get();
    } catch (e) {
        throw new TransientError('mapping_read_failed');
    }
    const refs = [];
    for (const d of (q && q.docs) || []) {
        const data = d.data() || {};
        if (data.source === 'telegram') continue;
        if (String(d.id).startsWith('tg_')) continue;
        if (data.telegramChatId && String(data.telegramChatId) !== String(chatId)) continue;
        refs.push(d.ref);
    }
    if (refs.length) return refs.slice(0, MAX_BATCH_DOCS);

    // Older Telegram-origin docs written by the Worker carry tgMsgId (number).
    const numId = Number(messageId);
    if (Number.isFinite(numId)) {
        let legacy;
        try {
            legacy = await db.collection(CHAT_COLLECTION).where('tgMsgId', '==', numId).limit(5).get();
        } catch (e) {
            throw new TransientError('mapping_read_failed');
        }
        for (const d of (legacy && legacy.docs) || []) {
            const data = d.data() || {};
            if (data.source === 'telegram') refs.push(d.ref);
        }
    }
    return refs.slice(0, 1);
}

/** Mapping re-checked at write time: Telegram copy, or app message with this telegramMsgId. */
function stillMapped(ref, data, chatId, messageId) {
    const direct = deterministicDocId(chatId, messageId);
    if (direct && (ref.id === direct || ref.id === direct + ALT_DOC_SUFFIX)) return data.source === 'telegram';
    if (String(ref.id).startsWith('tg_') && data.source !== 'telegram') return false;
    if (data.source === 'telegram') return data.tgMsgId != null && String(data.tgMsgId) === String(messageId);
    if (data.telegramMsgId == null || String(data.telegramMsgId) !== String(messageId)) return false;
    if (data.telegramChatId && String(data.telegramChatId) !== String(chatId)) return false;
    return true;
}

function applyReactionChange(reactions, oldList, newList, uid) {
    const out = {};
    for (const k of Object.keys(reactions || {})) out[k] = Array.isArray(reactions[k]) ? reactions[k].slice() : [];
    for (const r of (Array.isArray(oldList) ? oldList : [])) {
        const emoji = reactionToEmoji(r);
        if (emoji && out[emoji]) {
            out[emoji] = out[emoji].filter((u) => u !== uid);
            if (out[emoji].length === 0) delete out[emoji];
        }
    }
    for (const r of (Array.isArray(newList) ? newList : [])) {
        const emoji = reactionToEmoji(r);
        if (!emoji) continue;
        if (!out[emoji]) out[emoji] = [];
        if (!out[emoji].includes(uid)) out[emoji].push(uid);
    }
    return out;
}

async function handleMessageReaction(ru, deps) {
    if (!ru || !ru.chat || ru.message_id == null) return { skipped: 'malformed' };
    const cfg = await loadBridgeConfig(deps);
    const inGroup = String(ru.chat.id) === String(cfg.chatId);
    const inBroadcast = String(ru.chat.id) === BROADCAST_CHANNEL_ID;
    if (!inGroup && !inBroadcast) { logSkip('wrong_chat_reaction'); return { skipped: 'wrong_chat_reaction' }; }
    // Same identity rules as posts: only Phil posting as himself gets his app uid.
    // Other members and anonymous admins react under their own Telegram identity.
    let uid = null;
    if (ru.actor_chat && ru.actor_chat.id != null) {
        uid = String(ru.actor_chat.id) === String(cfg.chatId)
            ? 'tg_' + GROUP_ANONYMOUS_BOT_ID
            : 'tg_' + String(ru.actor_chat.id);
    } else if (isPhilUser(ru.user, cfg)) {
        uid = cfg.philAppUid;
    } else if (ru.user && ru.user.id != null && ru.user.is_bot !== true && /^[0-9]+$/.test(String(ru.user.id))) {
        uid = 'tg_' + String(ru.user.id);
    }
    if (!uid) { logSkip('reaction_sender_skipped'); return { skipped: 'reaction_sender_skipped' }; }

    const db = getDb(deps);
    let refs = await findMappedChatDocs(db, ru.chat.id, ru.message_id);
    if (!refs.length) {
        // The reaction can arrive before the outbound mirror stamps telegramMsgId.
        const wait = (deps && typeof deps.raceRetryMs === 'number') ? deps.raceRetryMs : 1500;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        refs = await findMappedChatDocs(db, ru.chat.id, ru.message_id);
    }
    if (!refs.length) { logSkip('reaction_no_mapping'); return { skipped: 'reaction_no_mapping' }; }

    try {
        await db.runTransaction(async (tx) => {
            const snaps = [];
            for (const ref of refs) snaps.push(await tx.get(ref));
            snaps.forEach((snap, i) => {
                if (!snap || !snap.exists) return;
                const data = snap.data() || {};
                if (!stillMapped(refs[i], data, ru.chat.id, ru.message_id)) return;
                let previous = data.reactions || {};
                if (!ru.actor_chat && ru.user && uid === cfg.philAppUid) {
                    const alias = 'tg_' + String(ru.user.id);
                    const all = [].concat(Array.isArray(ru.old_reaction) ? ru.old_reaction : [], Array.isArray(ru.new_reaction) ? ru.new_reaction : []);
                    previous = applyReactionChange(previous, all, [], alias);
                }
                tx.update(refs[i], { reactions: applyReactionChange(previous, ru.old_reaction, ru.new_reaction, uid) });
            });
        });
    } catch (e) {
        throw new TransientError('reaction_write_failed');
    }
    console.log('[TG_WEBHOOK] applied Telegram reaction to docs:', refs.length);
    return { updated: refs.length };
}

function nowMs(deps) { return (deps && typeof deps.now === 'number') ? deps.now : Date.now(); }

/** Kill switch: fail closed (killSwitch.isOffline returns true if it can't read). */
async function bridgeOffline(deps) {
    if (deps && typeof deps.isOffline === 'function') return !!(await deps.isOffline());
    try {
        return await killSwitch.isOffline(getDb(deps), () => nowMs(deps));
    } catch (e) {
        return true;
    }
}

function updateSender(update) {
    const m = (update && (update.message || update.edited_message || update.channel_post || update.edited_channel_post)) || null;
    if (m) {
        if (m.sender_chat && m.sender_chat.id != null && (!m.from || String(m.from.id) === GROUP_ANONYMOUS_BOT_ID)) return { key: 'c' + String(m.sender_chat.id), user: null };
        if (m.from && m.from.id != null) return { key: String(m.from.id), user: m.from };
        if (m.chat && m.chat.id != null) return { key: 'c' + String(m.chat.id), user: null };
    }
    const ru = update && update.message_reaction;
    if (ru) {
        if (ru.user && ru.user.id != null) return { key: String(ru.user.id), user: ru.user };
        if (ru.actor_chat && ru.actor_chat.id != null) return { key: 'c' + String(ru.actor_chat.id), user: null };
    }
    return { key: 'unknown', user: null };
}

/**
 * Count this update against the per-sender and overall caps in one
 * transaction. A redelivery of the same update_id is not counted twice.
 * Returns { allowed, reason }.
 */
async function checkRateCaps(update, deps) {
    const db = getDb(deps);
    const now = nowMs(deps);
    const win = Math.floor(now / RATE_WINDOW_MS);
    const sender = updateSender(update);
    let cfg = null;
    try { cfg = await loadBridgeConfig(deps); } catch (e) { cfg = null; }
    const phil = !!(cfg && sender.user && isPhilUser(sender.user, cfg));
    const senderMax = phil ? RATE_PHIL_MAX : RATE_SENDER_MAX;
    const safeKey = String(sender.key).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
    const gRef = db.collection(RATE_COLLECTION).doc('all_' + win);
    const sRef = db.collection(RATE_COLLECTION).doc('s_' + safeKey + '_' + win);
    const upd = update && update.update_id != null ? String(update.update_id) : '';
    let allowed = true;
    let reason = '';
    try {
        await db.runTransaction(async (tx) => {
            allowed = true; reason = '';
            const gSnap = await tx.get(gRef);
            const sSnap = await tx.get(sRef);
            const g = gSnap && gSnap.exists ? (gSnap.data() || {}) : {};
            const sd = sSnap && sSnap.exists ? (sSnap.data() || {}) : {};
            const seen = Array.isArray(sd.seen) ? sd.seen : [];
            if (upd && seen.includes(upd)) return;
            const gCount = Number(g.count) || 0;
            const sCount = Number(sd.count) || 0;
            if (sCount >= senderMax) { allowed = false; reason = phil ? 'rate_phil' : 'rate_sender'; return; }
            if (gCount >= RATE_GLOBAL_MAX) { allowed = false; reason = 'rate_overall'; return; }
            const nextSeen = upd ? seen.concat([upd]).slice(-Math.max(senderMax, 1)) : seen;
            tx.set(gRef, { count: gCount + 1, window: win, updatedAtMs: now });
            tx.set(sRef, { count: sCount + 1, window: win, updatedAtMs: now, seen: nextSeen });
        });
    } catch (e) {
        throw new TransientError('rate_write_failed');
    }
    return { allowed, reason };
}

function retryDocId(updateId) {
    const s = String(updateId == null ? '' : updateId).replace(/[^0-9]/g, '').slice(0, 32);
    return s || '';
}

/**
 * Record a failed try for this update. Returns true when the retry budget is
 * used up (tries or age), so the caller answers 200 and the update is dropped.
 */
async function recordFailureAndShouldDrop(update, deps) {
    const id = retryDocId(update && update.update_id);
    if (!id) return false;
    const db = getDb(deps);
    const now = nowMs(deps);
    const ref = db.collection(RETRY_COLLECTION).doc(id);
    let drop = false;
    let attempts = 0;
    try {
        await db.runTransaction(async (tx) => {
            drop = false;
            const snap = await tx.get(ref);
            const prev = snap && snap.exists ? (snap.data() || {}) : {};
            const firstAtMs = typeof prev.firstAtMs === 'number' ? prev.firstAtMs : now;
            attempts = (Number(prev.attempts) || 0) + 1;
            drop = attempts >= MAX_RETRY_ATTEMPTS || (now - firstAtMs) >= MAX_RETRY_AGE_MS;
            tx.set(ref, { firstAtMs, attempts, updatedAtMs: now });
        });
    } catch (e) {
        return false;
    }
    if (drop) console.error('[TG_WEBHOOK] dropped update after repeated failures, tries: ' + attempts);
    return drop;
}

async function clearRetryRecord(update, deps) {
    const id = retryDocId(update && update.update_id);
    if (!id) return;
    try {
        const ref = getDb(deps).collection(RETRY_COLLECTION).doc(id);
        const snap = await ref.get();
        if (snap && snap.exists && typeof ref.delete === 'function') await ref.delete();
    } catch (e) { /* best effort */ }
}

/**
 * Decide the HTTP answer for one webhook request. Secret first; then the kill
 * switch and the rate caps, both answered 200 so Telegram does not retry.
 */
async function handleWebhookRequest(req, deps) {
    if (!req || req.method !== 'POST') return { status: 405, body: 'Method not allowed' };
    if (!verifyWebhookSecret(req, deps && deps.env)) {
        console.warn('[TG_WEBHOOK] Rejected: missing or invalid X-Telegram-Bot-Api-Secret-Token');
        return { status: 200, body: 'OK' };
    }
    const update = req.body;
    if (await bridgeOffline(deps)) {
        logSkip('kill_switch_on');
        return { status: 200, body: 'OK' };
    }
    try {
        if (update && typeof update === 'object') {
            const caps = await checkRateCaps(update, deps);
            if (!caps.allowed) {
                logSkip(caps.reason);
                return { status: 200, body: 'OK' };
            }
        }
        await processUpdate(update, deps);
        return { status: 200, body: 'OK' };
    } catch (err) {
        const reason = err && err.transient ? err.reason : 'unexpected_error';
        if (await recordFailureAndShouldDrop(update, deps)) {
            return { status: 200, body: 'OK' };
        }
        console.error('[TG_WEBHOOK] transient failure, asking Telegram to retry: ' + reason);
        return { status: 500, body: 'Retry' };
    }
}

async function processUpdate(update, deps) {
    if (!update || typeof update !== 'object') return { skipped: 'empty_update' };
    if (update.message) return handleIncomingMessage(update.message, deps);
    if (update.channel_post) return handleBroadcastPost(update.channel_post, deps);
    if (update.edited_message) return handleEditedMessage(update.edited_message, deps);
    if (update.edited_channel_post) return handleEditedMessage(update.edited_channel_post, deps);
    if (update.message_reaction) return handleMessageReaction(update.message_reaction, deps);
    if (update.message_reaction_count) { logSkip('anonymous_reaction_count'); return { skipped: 'anonymous_reaction_count' }; }
    return { skipped: 'unsupported_update' };
}

exports.handleTelegramReaction = functionsV1.runWith({
    secrets: ['TG_WEBHOOK_SECRET', tgBotTokenSecret],
    serviceAccount: runtimeSa('handleTelegramWebhook'),
}).https.onRequest(async (req, res) => {
    if (req && (req.method === 'GET' || req.method === 'HEAD')) {
        const media = await serveTelegramMedia(req);
        if (media) {
            for (const [k, v] of Object.entries(media.headers || { 'Cache-Control': 'no-store' })) res.set(k, v);
            if (Buffer.isBuffer(media.body)) res.status(media.status).end(media.body);
            else res.status(media.status).send(media.body);
            return;
        }
    }
    // Transient failures answer 500 so Telegram redelivers (writes are
    // idempotent), until the retry budget is used up; then 200.
    const out = await handleWebhookRequest(req);
    res.status(out.status).send(out.body);
});

/**
 * setTelegramWebhook - re-points the bot webhook. Running it as written moves
 * the webhook OFF the chat-bridge Worker and onto this function.
 * Admin token in x-admin-token only. Sends secret_token.
 */
exports.setTelegramWebhook = functionsV1.runWith({
    secrets: ['TG_WEBHOOK_SECRET', tgBotTokenSecret, adminTokenSecret],
    serviceAccount: runtimeSa('setTelegramWebhook'),
}).https.onRequest(async (req, res) => {
    if (req.query && Object.prototype.hasOwnProperty.call(req.query, 'token')) {
        res.status(400).json({ error: 'Send the admin token in the x-admin-token header, not the URL' });
        return;
    }
    const provided = req.headers['x-admin-token'] || '';
    const expectedAdmin = adminToken();
    if (!expectedAdmin || !safeTimingEqual(provided, expectedAdmin)) {
        res.status(403).json({ error: 'Forbidden' });
        return;
    }
    const token = tgBotToken();
    if (!token) {
        res.status(500).send('TG_BOT_TOKEN not configured');
        return;
    }
    const hookSecret = webhookSecret();
    if (!hookSecret) {
        res.status(500).send('TG_WEBHOOK_SECRET not configured');
        return;
    }
    const projectId = process.env.GCLOUD_PROJECT || 'bitcoin-education-archive';
    const functionUrl = 'https://us-central1-' + projectId + '.cloudfunctions.net/handleTelegramWebhook';
    try {
        const tgRes = await getFetch()('https://api.telegram.org/bot' + token + '/setWebhook', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: functionUrl, allowed_updates: ALLOWED_UPDATES, secret_token: hookSecret }),
        });
        const result = await tgRes.json();
        console.log('[setTelegramWebhook] Result:', result.ok, result.description);
        res.json({ success: result.ok, result, webhookUrl: functionUrl });
    } catch (err) {
        console.error('[setTelegramWebhook] request failed');
        res.status(500).json({ error: 'Webhook registration failed' });
    }
});

exports._internal = {
    ALLOWED_UPDATES,
    TransientError,
    verifyWebhookSecret,
    loadBridgeConfig,
    isPhilUser,
    resolveSender,
    containsSeedPhrase,
    deterministicDocId,
    isEchoText,
    reactionToEmoji,
    extractMediaSpec,
    extractReplyInfo,
    handleIncomingMessage,
    handleBroadcastPost,
    handleEditedMessage,
    handleMessageReaction,
    findMappedChatDocs,
    processUpdate,
    detectImageType,
    readBodyLimited,
    serveTelegramMedia,
    uploadTelegramMedia,
    pickBridgedSlot,
    stillMapped,
    bridgeOffline,
    updateSender,
    checkRateCaps,
    recordFailureAndShouldDrop,
    handleWebhookRequest,
    RATE_SENDER_MAX, RATE_PHIL_MAX, RATE_GLOBAL_MAX, RATE_WINDOW_MS,
    MAX_RETRY_ATTEMPTS, MAX_RETRY_AGE_MS,
    resetConfigCache: () => { _configCache = { at: 0, value: null }; },
};
