// Locked-down posting for approved AI agents in Global chat (draft, replaces closed PR #379).
//
// POST /webhook/agent on the chat-bridge worker.
//   Headers: X-Agent-Id, X-Agent-Timestamp (unix seconds), X-Agent-Signature
//            (hex HMAC-SHA256 of "<timestamp>.<raw body>" with that agent's secret)
//   Body:    JSON with exactly { "text": "...", "messageId": "..." }
//
// Off by default. Everything fails closed: the worker var AGENT_CHAT_ENABLED must be
// "true", config/agentChat.enabled must be true, the agent record must exist and be
// enabled, and the agent must have its own secret in AGENT_CHAT_SECRETS that is not
// BRIDGE_SECRET. Name, uid, photo, badge, role and source always come from the
// server-side agent record, never from the caller.

import chatProfanityMod from '../../functions/src/chatProfanity.js';
import seedGuardMod from '../../seed-guard.js';

var chatProfanity = (chatProfanityMod && chatProfanityMod.containsProfanity) ? chatProfanityMod : (chatProfanityMod && chatProfanityMod.default) || {};
var seedGuard = (seedGuardMod && seedGuardMod.hasSeedPhrase) ? seedGuardMod : (seedGuardMod && seedGuardMod.default) || {};

export var LIMITS = {
    MAX_TEXT: 200,            // players may send 300; agents get a shorter cap
    MAX_BODY_BYTES: 4096,
    AGENT_PER_MINUTE: 3,
    AGENT_PER_HOUR: 20,
    GLOBAL_PER_MINUTE: 10,
    GLOBAL_PER_HOUR: 60,
    MAX_SKEW_SEC: 300,        // timestamp must be within 5 minutes
    MAX_TX_ATTEMPTS: 4,
};

var AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
var MESSAGE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
var TS_RE = /^[0-9]{10}$/;
var SIG_RE = /^[0-9a-fA-F]{64}$/;
var UID_PREFIX = 'agent:';
export var AGENT_LABEL = 'AI agent';

// Names that imitate a player-facing trusted role or brand are refused even if
// an admin typed them into the record.
var RESERVED_NAME_RE = /(needcreations|bitcoin\s*quest|bitcoin\s*education|rufus|nacho|admin|moderator|\bmod\b|staff|official|support|603\s*btc|phil|system|telegram|\bteam\b|dev(eloper)?\b|owner|founder)/i;

var LINK_RE = /https?:\/\/\S+|www\.\S+|\S+\.(com|org|net|io|co|xyz|me|info|dev|app)\b/i;
var PHONE_RE = /\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/;
var EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/i;
var MASS_PING_RE = /@\s*(everyone|here|all|channel)\b/i;
// Control characters, zero-width and bidi overrides.
var INVISIBLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

function jsonResponse(body, status) {
    return new Response(JSON.stringify(body), {
        status: status || 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

export function timingSafeEqualStr(a, b) {
    var ea = new TextEncoder().encode(String(a));
    var eb = new TextEncoder().encode(String(b));
    // Compare against a fixed-length digest instead so length does not leak.
    var diff = ea.length ^ eb.length;
    var n = Math.max(ea.length, eb.length);
    for (var i = 0; i < n; i++) diff |= (ea[i] || 0) ^ (eb[i] || 0);
    return diff === 0;
}

function hex(buf) {
    var b = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
}

export async function hmacHex(secret, message) {
    var enc = new TextEncoder();
    var key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

export async function sha256Hex(message) {
    return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message)));
}

// AGENT_CHAT_SECRETS is a JSON object { "<agentId>": "<secret>", ... }.
export function parseSecrets(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
        var obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
        return obj;
    } catch (e) {
        return null;
    }
}

export function agentUid(agentId) {
    return UID_PREFIX + agentId;
}

export function displayNameProblem(name) {
    if (typeof name !== 'string') return 'name_missing';
    var n = name.trim();
    if (n.length < 2 || n.length > 32) return 'name_length';
    if (INVISIBLE_RE.test(n)) { INVISIBLE_RE.lastIndex = 0; return 'name_invisible'; }
    INVISIBLE_RE.lastIndex = 0;
    if (/[<>@\/\\{}`]/.test(n)) return 'name_chars';
    // Fold look-alike letters loosely: keep letters and digits only.
    var folded = n.normalize ? n.normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, '') : n;
    if (RESERVED_NAME_RE.test(n) || RESERVED_NAME_RE.test(folded)) return 'name_reserved';
    return '';
}

// Same checks player messages get in global-chat.js sendGlobalChat, applied on
// the server: profanity and hate refused, links removed, spam refused, phone
// numbers and emails refused, seed phrases refused. Also refuses commands and
// mass pings.
export function filterAgentText(input) {
    if (typeof input !== 'string') return { ok: false, reason: 'text_type' };
    var text = input.replace(INVISIBLE_RE, '').replace(/\r\n?/g, '\n').trim();
    if (!text) return { ok: false, reason: 'text_empty' };
    if (text.length > LIMITS.MAX_TEXT) return { ok: false, reason: 'text_too_long' };
    if (/^[\/!]/.test(text)) return { ok: false, reason: 'command' };
    if (MASS_PING_RE.test(text)) return { ok: false, reason: 'mass_ping' };
    if (seedGuard.hasSeedPhrase && seedGuard.hasSeedPhrase(text)) return { ok: false, reason: 'seed' };
    if (chatProfanity.classifyChatText) {
        var kind = chatProfanity.classifyChatText(text);
        if (kind) return { ok: false, reason: kind };
    } else if (chatProfanity.containsProfanity && chatProfanity.containsProfanity(text)) {
        return { ok: false, reason: 'profanity' };
    }
    if (chatProfanity.isSpammy && chatProfanity.isSpammy(text)) return { ok: false, reason: 'spam' };
    // Before link removal, which would otherwise hide an email's domain.
    if (PHONE_RE.test(text) || EMAIL_RE.test(text)) return { ok: false, reason: 'pii' };
    var linksRemoved = false;
    if (LINK_RE.test(text)) {
        text = text.replace(/https?:\/\/\S+/gi, '[link removed]').replace(/www\.\S+/gi, '[link removed]').replace(/\S+\.(com|org|net|io|co|xyz|me|info|dev|app)\S*/gi, '[link removed]');
        linksRemoved = true;
        if (text.replace(/\[link removed\]/g, '').trim().length === 0) return { ok: false, reason: 'links_only' };
    }
    return { ok: true, text: text, linksRemoved: linksRemoved };
}

// ---- Firestore REST helpers (value encoding) ----
function fsValue(v) {
    if (typeof v === 'string') return { stringValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(fsValue) } };
    if (v && typeof v === 'object' && v.__ts) return { timestampValue: v.__ts };
    if (v && typeof v === 'object') {
        var f = {};
        for (var k in v) f[k] = fsValue(v[k]);
        return { mapValue: { fields: f } };
    }
    return { nullValue: null };
}
function fsFields(obj) {
    var f = {};
    for (var k in obj) f[k] = fsValue(obj[k]);
    return f;
}
function fromValue(v) {
    if (!v) return undefined;
    if ('stringValue' in v) return v.stringValue;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return parseInt(v.integerValue, 10);
    if ('doubleValue' in v) return v.doubleValue;
    if ('timestampValue' in v) return v.timestampValue;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
    if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
    return null;
}
function fromFields(fields) {
    var o = {};
    for (var k in fields) o[k] = fromValue(fields[k]);
    return o;
}

export function makeFirestoreStore(env, getAccessToken) {
    var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
    var base = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents';
    var prefix = 'projects/' + projectId + '/databases/(default)/documents/';
    async function auth() {
        var token = await getAccessToken(env);
        if (!token) throw new Error('no_token');
        return { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' };
    }
    return {
        begin: async function () {
            var r = await fetch(base + ':beginTransaction', { method: 'POST', headers: await auth(), body: '{}' });
            if (!r.ok) throw new Error('begin_failed');
            return (await r.json()).transaction;
        },
        getAll: async function (paths, tx) {
            var r = await fetch(base + ':batchGet', {
                method: 'POST', headers: await auth(),
                body: JSON.stringify({ documents: paths.map(function (p) { return prefix + p; }), transaction: tx }),
            });
            if (!r.ok) throw new Error('read_failed');
            var rows = await r.json();
            var out = {};
            rows.forEach(function (row) {
                if (row.found) out[row.found.name.slice(prefix.length)] = fromFields(row.found.fields || {});
            });
            return out;
        },
        commit: async function (tx, writes) {
            var body = {
                transaction: tx,
                writes: writes.map(function (w) {
                    var out = { update: { name: prefix + w.path, fields: fsFields(w.data) } };
                    if (w.mustNotExist) out.currentDocument = { exists: false };
                    return out;
                }),
            };
            var r = await fetch(base + ':commit', { method: 'POST', headers: await auth(), body: JSON.stringify(body) });
            if (r.ok) return { ok: true };
            var t = await r.text();
            // Contention (ABORTED) or a create precondition that lost a race
            // (ALREADY_EXISTS / FAILED_PRECONDITION): retry; the next read sees
            // the nonce and answers duplicate.
            if (r.status === 409 || (r.status === 400 && /ABORTED|ALREADY_EXISTS|FAILED_PRECONDITION|contention|exists/i.test(t))) return { ok: false, retry: true };
            throw new Error('commit_failed');
        },
        rollback: async function (tx) {
            try { await fetch(base + ':rollback', { method: 'POST', headers: await auth(), body: JSON.stringify({ transaction: tx }) }); } catch (e) {}
        },
    };
}

function log(entry) {
    // Never logs secrets, signatures or message text.
    try { console.log('[agent-chat] ' + JSON.stringify(entry)); } catch (e) {}
}

function recent(list, nowMs, windowMs) {
    return (Array.isArray(list) ? list : []).map(Number).filter(function (t) { return Number.isFinite(t) && nowMs - t < windowMs && t <= nowMs + 60000; });
}

function rateCheck(doc, nowMs, perMinute, perHour) {
    var stamps = recent(doc && doc.stamps, nowMs, 3600000);
    var minute = stamps.filter(function (t) { return nowMs - t < 60000; }).length;
    if (minute >= perMinute) return { ok: false, stamps: stamps };
    if (stamps.length >= perHour) return { ok: false, stamps: stamps };
    return { ok: true, stamps: stamps };
}

export async function handleAgentPost(request, env, deps) {
    deps = deps || {};
    var nowMs = deps.now ? deps.now() : Date.now();
    var store = deps.store;
    var refuse = function (status, reason, agentId, extra) {
        log(Object.assign({ event: 'refused', reason: reason, agentId: agentId || null, at: nowMs }, extra || {}));
        return jsonResponse({ ok: false, error: reason }, status);
    };

    if (request.method !== 'POST') return refuse(405, 'method');

    // 1. Server-side switch, off by default.
    if (!env || env.AGENT_CHAT_ENABLED !== 'true') return refuse(503, 'disabled');
    var secrets = parseSecrets(env.AGENT_CHAT_SECRETS);
    if (!secrets) return refuse(503, 'not_configured');

    var agentId = request.headers.get('X-Agent-Id') || '';
    var tsHeader = request.headers.get('X-Agent-Timestamp') || '';
    var sig = request.headers.get('X-Agent-Signature') || '';
    if (!AGENT_ID_RE.test(agentId)) return refuse(401, 'unauthorized');

    var raw = await request.text();
    if (new TextEncoder().encode(raw).length > LIMITS.MAX_BODY_BYTES) return refuse(413, 'body_too_large', agentId);

    // 2. Per-agent secret, never BRIDGE_SECRET, constant-time compare.
    var secret = Object.prototype.hasOwnProperty.call(secrets, agentId) ? secrets[agentId] : null;
    if (typeof secret !== 'string' || secret.length < 32) return refuse(401, 'unauthorized', agentId);
    if (env.BRIDGE_SECRET && timingSafeEqualStr(secret, env.BRIDGE_SECRET)) return refuse(503, 'not_configured', agentId, { detail: 'agent secret equals BRIDGE_SECRET' });
    if (!TS_RE.test(tsHeader) || !SIG_RE.test(sig)) return refuse(401, 'unauthorized', agentId);
    var ts = parseInt(tsHeader, 10);
    if (Math.abs(Math.floor(nowMs / 1000) - ts) > LIMITS.MAX_SKEW_SEC) return refuse(401, 'stale_timestamp', agentId);
    var expected = await hmacHex(secret, tsHeader + '.' + raw);
    if (!timingSafeEqualStr(expected, sig.toLowerCase())) return refuse(401, 'unauthorized', agentId);

    // 3. Body: only text and messageId.
    var body;
    try { body = JSON.parse(raw); } catch (e) { return refuse(400, 'bad_json', agentId); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'bad_json', agentId);
    var keys = Object.keys(body);
    for (var i = 0; i < keys.length; i++) {
        if (keys[i] !== 'text' && keys[i] !== 'messageId') return refuse(400, 'unexpected_field', agentId, { field: keys[i].slice(0, 40) });
    }
    if (typeof body.messageId !== 'string' || !MESSAGE_ID_RE.test(body.messageId)) return refuse(400, 'bad_message_id', agentId);
    var filtered = filterAgentText(body.text);
    if (!filtered.ok) return refuse(400, filtered.reason, agentId, { messageId: body.messageId });
    var messageId = body.messageId;

    // 4. Switch and agent record in Firestore, checked inside the write transaction.
    var cfgPath = 'config/agentChat';
    var agentPath = 'agent_chat_agents/' + agentId;
    var noncePath = 'agent_chat_nonces/' + agentId + '__' + messageId;
    var agentRatePath = 'agent_chat_limits/' + agentId;
    var globalRatePath = 'agent_chat_limits/_global';
    var chatPath = 'global_chat/agent_' + agentId + '_' + messageId;
    var killPath = 'config/killSwitch';
    var bodyHash = await sha256Hex(filtered.text);

    for (var attempt = 0; attempt < LIMITS.MAX_TX_ATTEMPTS; attempt++) {
        var tx;
        try {
            tx = await store.begin();
            var docs = await store.getAll([cfgPath, agentPath, noncePath, agentRatePath, globalRatePath, chatPath, killPath], tx);
        } catch (e) {
            if (tx) await store.rollback(tx);
            return refuse(503, 'unavailable', agentId);
        }
        var cfg = docs[cfgPath];
        var agent = docs[agentPath];
        var ks = docs[killPath];
        var problem = null;
        if (!cfg || cfg.enabled !== true) problem = [503, 'disabled'];
        else if (ks && ks.enabled === true) problem = [503, 'app_offline'];
        else if (!agent) problem = [403, 'agent_unknown'];
        else if (agent.enabled !== true) problem = [403, 'agent_disabled'];
        else if (agent.agentId !== undefined && agent.agentId !== agentId) problem = [403, 'agent_record_mismatch'];
        else {
            var nameProblem = displayNameProblem(agent.displayName);
            if (nameProblem) problem = [403, nameProblem];
        }
        if (problem) {
            await store.rollback(tx);
            return refuse(problem[0], problem[1], agentId, { messageId: messageId });
        }

        var nonce = docs[noncePath];
        if (nonce || docs[chatPath]) {
            await store.rollback(tx);
            if (nonce && nonce.bodyHash && nonce.bodyHash !== bodyHash) return refuse(409, 'duplicate_id_different_text', agentId, { messageId: messageId });
            log({ event: 'duplicate', agentId: agentId, messageId: messageId, at: nowMs });
            return jsonResponse({ ok: true, duplicate: true }, 200);
        }

        var aRate = rateCheck(docs[agentRatePath], nowMs, LIMITS.AGENT_PER_MINUTE, LIMITS.AGENT_PER_HOUR);
        var gRate = rateCheck(docs[globalRatePath], nowMs, LIMITS.GLOBAL_PER_MINUTE, LIMITS.GLOBAL_PER_HOUR);
        if (!aRate.ok || !gRate.ok) {
            await store.rollback(tx);
            return refuse(429, !aRate.ok ? 'rate_limited_agent' : 'rate_limited_global', agentId, { messageId: messageId });
        }

        var displayName = String(agent.displayName).trim();
        var writes = [
            { path: chatPath, mustNotExist: true, data: {
                text: filtered.text,
                name: displayName,
                uid: agentUid(agentId),
                ts: { __ts: new Date(nowMs).toISOString() },
                source: 'agent',
                isAgent: true,
                agentId: agentId,
                agentMessageId: messageId,
                isNachoAuto: false,
            } },
            { path: noncePath, mustNotExist: true, data: { agentId: agentId, messageId: messageId, bodyHash: bodyHash, at: nowMs, expireAt: { __ts: new Date(nowMs + 2 * 86400000).toISOString() } } },
            { path: agentRatePath, data: { stamps: aRate.stamps.concat([nowMs]) } },
            { path: globalRatePath, data: { stamps: gRate.stamps.concat([nowMs]) } },
        ];
        var res;
        try { res = await store.commit(tx, writes); } catch (e) { return refuse(503, 'unavailable', agentId); }
        if (res && res.ok) {
            log({ event: 'accepted', agentId: agentId, messageId: messageId, chars: filtered.text.length, linksRemoved: !!filtered.linksRemoved, at: nowMs });
            return jsonResponse({ ok: true, id: chatPath.split('/')[1] }, 200);
        }
    }
    return refuse(503, 'busy', agentId, { messageId: messageId });
}
