/**
 * Cloudflare Worker: Global Chat ↔ Telegram Bridge
 * Uses Firebase Admin (service account) for Firestore writes.
 *
 * Secrets (via wrangler secret put):
 *   TG_BOT_TOKEN         — Telegram bot token
 *   FIREBASE_SA_EMAIL     — service account email
 *   FIREBASE_SA_KEY       — PEM private key (with \n literals)
 *   BRIDGE_SECRET         — shared secret for app→telegram calls
 *
 * Vars:
 *   TG_CHAT_ID            — Telegram group chat ID
 *   FIREBASE_PROJECT_ID   — Firebase project ID
 */

import beatsCensorMod from '../../beats-censor.js';
var beatsCensor = (beatsCensorMod && beatsCensorMod.beatsCensor) || beatsCensorMod;
// Same seed phrase detector as the app and Cloud Functions (CommonJS, bundled).
import seedGuardMod from '../../seed-guard.js';
var seedGuard = seedGuardMod;

const TG_API = 'https://api.telegram.org/bot';
const SCOPES = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/devstorage.read_write';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

// In-memory token cache
var _accessToken = null;
var _tokenExpiry = 0;

// ---- Google OAuth2 via Service Account JWT ----
async function getAccessToken(env) {
  var now = Math.floor(Date.now() / 1000);
  if (_accessToken && now < _tokenExpiry) return _accessToken;

  var header = { alg: 'RS256', typ: 'JWT' };
  var payload = {
    iss: env.FIREBASE_SA_EMAIL,
    scope: SCOPES,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600
  };

  var jwt = await signJWT(header, payload, env.FIREBASE_SA_KEY);

  var resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt
  });

  var data = await resp.json();
  if (data.access_token) {
    _accessToken = data.access_token;
    _tokenExpiry = now + (data.expires_in || 3600) - 60;
    return _accessToken;
  }
  console.error('OAuth failed:', JSON.stringify(data));
  return null;
}

// Upload image bytes to the dedicated private Telegram media bucket.
// The Cloud Function serves the file only while its chat message is visible.
async function uploadImageToStorage(env, imgBuf, mimeType, fileName, chatId, messageId) {
  var token = await getAccessToken(env);
  if (!token) return null;
  var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
  var mediaBucket = String(env.TELEGRAM_MEDIA_BUCKET || '').trim() || (projectId + '-telegram-media');
  if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(mediaBucket)
      || mediaBucket.endsWith('.firebasestorage.app') || mediaBucket.endsWith('.appspot.com')
      || /-backups(-use1)?$/.test(mediaBucket) || mediaBucket.endsWith('-killswitch-exports')) {
    console.error('[Storage] Refusing a bucket that is not a dedicated Telegram media bucket');
    return null;
  }
  var allowedExt = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
  var safeExt = allowedExt[mimeType];
  if (!safeExt) {
    console.error('[Storage] Unsupported media type');
    return null;
  }
  var safeName = 'w_' + crypto.randomUUID() + '.' + safeExt;
  var objectPath = 'chat-images/tg/' + safeName;
  var mediaToken = crypto.randomUUID();
  var docId = 'tg_' + String(chatId).replace(/[^A-Za-z0-9_-]/g, '') + '_' + String(messageId).replace(/[^0-9]/g, '');
  var metadata = JSON.stringify({
    name: objectPath,
    contentType: mimeType,
    metadata: { telegramMediaToken: mediaToken, telegramDocId: docId }
  });
  var boundary = 'tgmedia' + crypto.randomUUID().replace(/-/g, '');
  var enc = new TextEncoder();
  var head = enc.encode('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + metadata
    + '\r\n--' + boundary + '\r\nContent-Type: ' + mimeType + '\r\n\r\n');
  var tail = enc.encode('\r\n--' + boundary + '--\r\n');
  var bytes = new Uint8Array(imgBuf);
  var body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);

  var uploadUrl = 'https://storage.googleapis.com/upload/storage/v1/b/' + mediaBucket + '/o?uploadType=multipart&ifGenerationMatch=0';
  var resp = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'multipart/related; boundary=' + boundary
    },
    body: body
  });
  if (!resp.ok) {
    console.error('[Storage] Upload failed:', resp.status);
    return null;
  }
  await resp.json();
  return 'https://us-central1-' + projectId + '.cloudfunctions.net/handleTelegramWebhook/media/' + safeName + '?t=' + mediaToken;
}

async function signJWT(header, payload, pemKey) {
  var enc = new TextEncoder();

  // Base64url encode header and payload
  var headerB64 = b64url(JSON.stringify(header));
  var payloadB64 = b64url(JSON.stringify(payload));
  var signingInput = headerB64 + '.' + payloadB64;

  // Import PEM private key
  var key = await importPEM(pemKey);

  // Sign
  var sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    enc.encode(signingInput)
  );

  return signingInput + '.' + b64url(sig);
}

async function importPEM(pem) {
  // Handle escaped newlines from env var
  pem = pem.replace(/\\n/g, '\n');
  var lines = pem.split('\n').filter(l => l && !l.startsWith('-----'));
  var der = Uint8Array.from(atob(lines.join('')), c => c.charCodeAt(0));

  return crypto.subtle.importKey(
    'pkcs8', der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign']
  );
}

function b64url(input) {
  var str;
  if (typeof input === 'string') {
    str = btoa(input);
  } else {
    // ArrayBuffer
    var bytes = new Uint8Array(input);
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    str = btoa(binary);
  }
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ---- Firestore Admin Write ----
async function writeToFirestore(env, doc, chatId) {
  var token = await getAccessToken(env);
  if (!token) { console.error('No access token'); return false; }

  var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
  var base = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents/global_chat';
  var docId = '';
  if (chatId != null && doc.fields && doc.fields.tgMsgId) {
    var cleanChat = String(chatId).replace(/[^A-Za-z0-9_-]/g, '');
    var cleanMsg = String(doc.fields.tgMsgId.integerValue || '').replace(/[^0-9]/g, '');
    if (cleanChat && cleanMsg) docId = 'tg_' + cleanChat + '_' + cleanMsg;
  }
  var url = base + (docId ? '?documentId=' + encodeURIComponent(docId) : '');

  var resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token
    },
    body: JSON.stringify(doc)
  });

  if (resp.status === 409 && docId) {
    // A redelivery or the Cloud Function already wrote this Telegram message.
    var existing = await readFirestoreDoc(env, 'global_chat/' + docId);
    if (existing && existing.fields && existing.fields.source && existing.fields.source.stringValue === 'telegram') return true;
    console.error('[Bridge] Firestore write failed: document id occupied or unreadable');
    return false;
  }
  if (!resp.ok) {
    console.error('[Bridge] Firestore write failed (' + resp.status + ')');
    return false;
  }
  return true;
}

// ---- Firestore Admin Read ----
async function readFirestoreDoc(env, path) {
  var token = await getAccessToken(env);
  if (!token) return null;
  var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
  var url = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents/' + path;
  var resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
  if (!resp.ok) return null;
  return resp.json();
}

async function updateFirestoreDoc(env, path, fields) {
  var token = await getAccessToken(env);
  if (!token) return false;
  var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
  var fieldPaths = Object.keys(fields).map(function(k) { return 'updateMask.fieldPaths=' + k; }).join('&');
  var url = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents/' + path + '?' + fieldPaths;
  var doc = { fields: {} };
  for (var k in fields) doc.fields[k] = fields[k];
  var resp = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: JSON.stringify(doc)
  });
  return resp.ok;
}

async function queryFirestore(env, collection, limit) {
  var token = await getAccessToken(env);
  if (!token) return [];
  var projectId = env.FIREBASE_PROJECT_ID || 'bitcoin-education-archive';
  var url = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents:runQuery';
  var resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], limit: limit || 100 } })
  });
  if (!resp.ok) return [];
  var results = await resp.json();
  return results.filter(function(r) { return r.document; }).map(function(r) {
    var f = r.document.fields || {};
    var obj = { _id: r.document.name.split('/').pop() };
    for (var k in f) {
      if (f[k].stringValue !== undefined) obj[k] = f[k].stringValue;
      else if (f[k].integerValue !== undefined) obj[k] = parseInt(f[k].integerValue);
      else if (f[k].doubleValue !== undefined) obj[k] = f[k].doubleValue;
      else if (f[k].booleanValue !== undefined) obj[k] = f[k].booleanValue;
      else if (f[k].timestampValue !== undefined) obj[k] = f[k].timestampValue;
    }
    return obj;
  });
}

// ---- Nacho DJ ----
async function nachoDJCheck(env) {
  // Read current DJ state
  var djDoc = await readFirestoreDoc(env, 'global_chat_meta/live_dj');
  var djData = djDoc ? djDoc.fields || {} : {};

  var isActive = djData.active && djData.active.booleanValue === true;
  var djUid = djData.djUid ? djData.djUid.stringValue : '';
  var isNacho = djUid === 'nacho-dj';

  // If a real DJ is active, do nothing
  if (isActive && !isNacho) return { status: 'real_dj_active', dj: djUid };

  // Get all tracks from beats
  var tracks = await queryFirestore(env, 'beats_tracks', 200);
  if (tracks.length === 0) return { status: 'no_tracks' };

  // Skip moderated tracks. Shared DJ text is always censored.
  tracks = tracks.filter(function(t) { return t.audioUrl && t.hidden !== true; });
  if (tracks.length === 0) return { status: 'no_playable_tracks' };

  // If Nacho is already DJing, check if current track has expired
  if (isNacho && isActive) {
    var startedAt = djData.trackStartedAt ? djData.trackStartedAt.timestampValue : null;
    var duration = djData.trackDuration ? (parseInt(djData.trackDuration.integerValue) || 240) : 240;

    if (startedAt) {
      var elapsed = (Date.now() - new Date(startedAt).getTime()) / 1000;
      if (elapsed < duration) {
        return { status: 'nacho_playing', elapsed: Math.round(elapsed), duration: duration };
      }
    }
    // Track expired — pick a new one
  }

  // Pick a random track
  var idx = Math.floor(Math.random() * tracks.length);
  var track = tracks[idx];

  // Estimate duration (default 4 min if unknown)
  var dur = track.duration || 240;

  var now = new Date().toISOString();

  await updateFirestoreDoc(env, 'global_chat_meta/live_dj', {
    djUid: { stringValue: 'nacho-dj' },
    djName: { stringValue: '🦌 Nacho' },
    trackTitle: { stringValue: beatsCensor(track.title || 'Untitled') },
    trackArtist: { stringValue: beatsCensor(track.artist || track.authorName || 'Unknown') },
    trackCoverArt: { stringValue: track.coverArt || '' },
    trackAudioUrl: { stringValue: track.audioUrl || '' },
    trackId: { stringValue: track._id || '' },
    artistUid: { stringValue: track.authorId || '' },
    trackDuration: { integerValue: String(dur) },
    trackStartedAt: { timestampValue: now },
    playbackTime: { doubleValue: 0 },
    songCount: { integerValue: '1' },
    startedAt: { timestampValue: now },
    active: { booleanValue: true },
    isNachoDJ: { booleanValue: true }
  });

  return { status: 'nacho_new_track', track: beatsCensor(track.title || ''), artist: beatsCensor(track.artist || track.authorName || '') };
}

// [SECURITY FIX] Constant-time string comparison — prevents timing oracle attacks on secrets.
function timingSafeEqual(a, b) {
    const ea = new TextEncoder().encode(a);
    const eb = new TextEncoder().encode(b);
    if (ea.length !== eb.length) return false;
    let diff = 0;
    for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
    return diff === 0;
}

// ---- Main Router ----
export default {
  async fetch(request, env) {
    var url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders() });
    }

    try {
      if (url.pathname === '/webhook/telegram' && request.method === 'POST') {
        // Validate Telegram webhook secret token (set via setWebhook secret_token parameter)
        // Fail CLOSED — secret must be configured and must match; no secret = reject everything.
        var tgSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
        if (!env.TG_WEBHOOK_SECRET || !timingSafeEqual(tgSecret, env.TG_WEBHOOK_SECRET)) {
          return corsResponse({ error: 'unauthorized' }, 401);
        }
        return handleTelegramWebhook(request, env);
      }
      if (url.pathname === '/webhook/firestore' && request.method === 'POST') {
        return handleFirestoreWebhook(request, env);
      }
      if (url.pathname === '/nacho-dj') {
        // Admin endpoint — reuse existing BRIDGE_SECRET; fail closed if unset
        var djAuth = request.headers.get('Authorization') || '';
        if (!env.BRIDGE_SECRET || !timingSafeEqual(djAuth, 'Bearer ' + env.BRIDGE_SECRET)) {
          return corsResponse({ error: 'unauthorized' }, 401);
        }
        var result = await nachoDJCheck(env);
        return corsResponse(result);
      }
      if (url.pathname === '/health') {
        return corsResponse({ ok: true, ts: Date.now() });
      }
      return new Response('Not found', { status: 404 });
    } catch (e) {
      console.error('Worker error:', e);
      return corsResponse({ error: e.message }, 500);
    }
  }
};

// ---- Inbound Worker fallback: bounded downloads and basic limits ----
var WORKER_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
var WORKER_RATE_WINDOW_MS = 10 * 60 * 1000;
var _workerRate = { window: -1, total: 0, senders: new Map() };

// Per-isolate limit for the fallback Worker. The Cloud Function uses shared
// Firestore counters.
function workerRateAllowed(update) {
  var win = Math.floor(Date.now() / WORKER_RATE_WINDOW_MS);
  if (_workerRate.window !== win) _workerRate = { window: win, total: 0, senders: new Map() };
  var m = update.message || update.channel_post || {};
  var key = update.channel_post ? 'broadcast'
    : (m.sender_chat && m.sender_chat.id != null ? 'chat_' + m.sender_chat.id
      : (m.from && m.from.id != null ? 'user_' + m.from.id : 'unknown'));
  var count = _workerRate.senders.get(key) || 0;
  if (count >= 20 || _workerRate.total >= 300) return false;
  _workerRate.senders.set(key, count + 1);
  _workerRate.total++;
  return true;
}

async function cancelWorkerBody(resp) {
  try { if (resp && resp.body && typeof resp.body.cancel === 'function') await resp.body.cancel(); } catch (e) { /* ignore */ }
}

// Returns null for an oversized or non-streamed file; never buffers past 10 MB.
async function readWorkerMedia(resp, fileInfo) {
  if (Number(fileInfo && fileInfo.result && fileInfo.result.file_size || 0) > WORKER_MAX_IMAGE_BYTES
      || Number(resp.headers && resp.headers.get('content-length') || 0) > WORKER_MAX_IMAGE_BYTES) {
    await cancelWorkerBody(resp);
    console.warn('[Bridge] Media dropped: file too big');
    return null;
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    await cancelWorkerBody(resp);
    console.warn('[Bridge] Media dropped: download is not a stream');
    return null;
  }
  var reader = resp.body.getReader();
  var chunks = [];
  var total = 0;
  while (true) {
    var step = await reader.read();
    if (step.done) break;
    var chunk = new Uint8Array(step.value);
    total += chunk.length;
    if (total > WORKER_MAX_IMAGE_BYTES) {
      try { await reader.cancel(); } catch (e) { /* ignore */ }
      console.warn('[Bridge] Media dropped: file too big');
      return null;
    }
    chunks.push(chunk);
  }
  var out = new Uint8Array(total);
  var offset = 0;
  for (var i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return out.buffer;
}

async function workerInboundWrite(env, doc, chatId, kind) {
  var ok = false;
  try {
    ok = await writeToFirestore(env, doc, chatId);
  } catch (e) {
    console.error('[Bridge] ' + kind + ' Firestore write threw an error');
  }
  if (!ok) {
    console.error('[Bridge] ' + kind + ' was not written to Global Chat; asking Telegram to retry');
    return new Response('Retry', { status: 500 });
  }
  return new Response('OK');
}

// ---- Telegram → Firestore ----
async function handleTelegramWebhook(request, env) {
  if (env.TG_BRIDGE_DISABLED === 'true') {
    console.log('[Bridge] Inbound Telegram bridge disabled');
    return new Response('OK');
  }
  var update = await request.json();
  if ((update.message || update.channel_post) && !workerRateAllowed(update)) {
    console.warn('[Bridge] Inbound Telegram update rate limited');
    return new Response('OK');
  }

  // Handle channel posts from broadcast channel (one-way)
  if (update.channel_post) {
    return handleBroadcastPost(update.channel_post, env);
  }

  var msg = update.message;
  if (!msg) return new Response('OK');

  // Skip service messages
  if (msg.new_chat_members || msg.left_chat_member || msg.new_chat_participant || msg.left_chat_participant) {
    return new Response('OK');
  }

  // Skip bot's own messages (prevent loops)
  if (msg.from && msg.from.id === parseInt(env.TG_BOT_TOKEN.split(':')[0])) {
    return new Response('OK');
  }

  // Skip bridged messages from Global Chat (they start with [🌐)
  if (msg.text && msg.text.startsWith('[🌐')) {
    return new Response('OK');
  }

  // Skip auto-forwarded posts from the broadcast channel (handled by channel_post)
  if (msg.is_automatic_forward) {
    return new Response('OK');
  }
  if (msg.forward_origin && msg.forward_origin.type === 'channel') {
    return new Response('OK');
  }
  if (msg.sender_chat && String(msg.sender_chat.id) === '-1003745860336') {
    return new Response('OK');
  }

  // Sender info
  var senderName = 'Telegram User';
  if (msg.from && !msg.from.is_bot) {
    senderName = msg.from.first_name || 'User';
    if (msg.from.last_name) senderName += ' ' + msg.from.last_name;
  } else if (msg.from && msg.from.is_bot && msg.from.username === 'GroupAnonymousBot' && msg.sender_chat) {
    // Anonymous admin posting — use a cleaner name
    senderName = 'Telegram';
  } else if (msg.sender_chat) {
    senderName = msg.sender_chat.title || msg.sender_chat.username || 'Channel';
  }

  var senderUsername = (msg.from && msg.from.username) ? msg.from.username : '';

  // Content
  var text = msg.text || msg.caption || '';
  // A likely seed phrase from Telegram is not copied into the app (checked
  // before any media upload, and again below with the reply quote).
  if (seedGuard.hasSeedPhrase(senderName + ' ' + text)) return new Response('OK');
  var imageUrl = null;
  var gifUrl = null;

  if (msg.photo && msg.photo.length > 0) {
    // Use the largest available photo for best quality
    var photo = msg.photo[msg.photo.length - 1];
    var fileInfo = await tgApi(env.TG_BOT_TOKEN, 'getFile', { file_id: photo.file_id });
    if (fileInfo && fileInfo.ok && (Number(photo.file_size || 0) > WORKER_MAX_IMAGE_BYTES || Number((fileInfo.result && fileInfo.result.file_size) || 0) > WORKER_MAX_IMAGE_BYTES)) {
      console.warn('[Bridge] Media dropped before download: file too big');
      fileInfo = { ok: false };
    }
    if (fileInfo.ok) {
      var tmpUrl = 'https://api.telegram.org/file/bot' + env.TG_BOT_TOKEN + '/' + fileInfo.result.file_path;
      // Upload to Firebase Storage for a permanent, public URL (no expiry, no token leak)
      try {
        var imgResp = await fetch(tmpUrl);
        if (imgResp.ok) {
          var imgBuf = await readWorkerMedia(imgResp, fileInfo);
          if (!imgBuf) throw new Error('Media dropped before upload');
          var ext = (fileInfo.result.file_path || '').split('.').pop().toLowerCase() || 'jpg';
          var mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
          var fileName = Date.now() + '_' + photo.file_id.slice(-8) + '.' + ext;
          var storageUrl = await uploadImageToStorage(env, imgBuf, mime, fileName, msg.chat && msg.chat.id, msg.message_id);
          if (storageUrl) {
            imageUrl = storageUrl;
          } else {
            // Storage upload failed — skip image rather than leaking bot token in URL
            console.warn('[Bridge] Storage upload failed, image dropped for this message');
          }
        }
      } catch(e) {
        console.error('[Bridge] Image fetch/upload error:', e.message);
      }
    }
  }

  if (msg.animation) {
    var fileInfo2 = await tgApi(env.TG_BOT_TOKEN, 'getFile', { file_id: msg.animation.file_id });
    if (fileInfo2 && fileInfo2.ok && (Number(msg.animation.file_size || 0) > WORKER_MAX_IMAGE_BYTES || Number((fileInfo2.result && fileInfo2.result.file_size) || 0) > WORKER_MAX_IMAGE_BYTES)) {
      console.warn('[Bridge] Media dropped before download: file too big');
      fileInfo2 = { ok: false };
    }
    if (fileInfo2.ok) {
      // Upload GIF to Storage too
      try {
        var gifResp = await fetch('https://api.telegram.org/file/bot' + env.TG_BOT_TOKEN + '/' + fileInfo2.result.file_path);
        if (gifResp.ok) {
          var gifBuf = await readWorkerMedia(gifResp, fileInfo2);
          if (!gifBuf) throw new Error('Media dropped before upload');
          var gifExt = (fileInfo2.result.file_path || '').split('.').pop().toLowerCase() || 'mp4';
          var gifMime = gifExt === 'gif' ? 'image/gif' : 'video/mp4';
          var gifFileName = Date.now() + '_anim_' + msg.animation.file_id.slice(-8) + '.' + gifExt;
          var gifStorageUrl = await uploadImageToStorage(env, gifBuf, gifMime, gifFileName, msg.chat && msg.chat.id, msg.message_id);
          if (gifStorageUrl) gifUrl = gifStorageUrl;
        }
      } catch(e) {
        console.error('[Bridge] GIF upload error:', e.message);
      }
    }
  }

  if (msg.sticker) {
    if (msg.sticker.is_animated || msg.sticker.is_video) {
      text = '(sticker: ' + (msg.sticker.emoji || '🎭') + ')';
    } else {
      var fi = await tgApi(env.TG_BOT_TOKEN, 'getFile', { file_id: msg.sticker.file_id });
      if (fi && fi.ok && (Number(msg.sticker.file_size || 0) > WORKER_MAX_IMAGE_BYTES || Number((fi.result && fi.result.file_size) || 0) > WORKER_MAX_IMAGE_BYTES)) {
        console.warn('[Bridge] Media dropped before download: file too big');
        fi = { ok: false };
      }
      // [SECURITY FIX] Download sticker server-side → upload to Storage.
      // Previously stored api.telegram.org/file/bot<TOKEN>/... in Firestore,
      // exposing the bot token to every global-chat reader.
      if (fi.ok) {
        try {
          var stickerResp = await fetch('https://api.telegram.org/file/bot' + env.TG_BOT_TOKEN + '/' + fi.result.file_path);
          if (stickerResp.ok) {
            var stickerBuf = await readWorkerMedia(stickerResp, fi);
            if (!stickerBuf) throw new Error('Media dropped before upload');
            var stickerExt = (fi.result.file_path || '').split('.').pop().toLowerCase() || 'webp';
            var stickerMime = stickerExt === 'png' ? 'image/png' : 'image/webp';
            var stickerName = Date.now() + '_sticker_' + msg.sticker.file_id.slice(-8) + '.' + stickerExt;
            var stickerStorageUrl = await uploadImageToStorage(env, stickerBuf, stickerMime, stickerName, msg.chat && msg.chat.id, msg.message_id);
            if (stickerStorageUrl) imageUrl = stickerStorageUrl;
          }
        } catch(e) {
          console.error('[Bridge] Sticker upload error:', e.message);
        }
      }
      if (!text) text = msg.sticker.emoji || '';
    }
  }

  if (!text && !imageUrl && !gifUrl) return new Response('OK');

  // Filter out Telegram bot commands — don't bridge to Global Chat
  if (text && /^\/[a-zA-Z]/.test(text.trim())) return new Response('OK');

  var firestoreDoc = {
    fields: {
      text: { stringValue: text || '' },
      name: { stringValue: senderName },
      userTag: { stringValue: senderUsername ? '@' + senderUsername : '' },
      uid: { stringValue: 'tg_' + (msg.from ? msg.from.id : 'anon') },
      ts: { timestampValue: new Date(msg.date * 1000).toISOString() },
      source: { stringValue: 'telegram' },
      tgMsgId: { integerValue: String(msg.message_id) },
      isNachoAuto: { booleanValue: false }
    }
  };

  if (imageUrl) firestoreDoc.fields.imageUrl = { stringValue: imageUrl };
  if (gifUrl) firestoreDoc.fields.gifUrl = { stringValue: gifUrl };

  if (msg.reply_to_message) {
    var replyName = msg.reply_to_message.from ? (msg.reply_to_message.from.first_name || 'User') : 'User';
    var replyText = msg.reply_to_message.text || msg.reply_to_message.caption || '';

    // If replying to a bridged message from the web app, extract the real username
    // Bridged messages look like: "[🌐 Username]\nActual message text"
    // or with reply context: "[🌐 Username]\n↩️ ReplyTo: preview\n\nActual text"
    var bridgeMatch = replyText.match(/^\[🌐\s+([^\]]+)\]\n([\s\S]*)/);
    if (bridgeMatch) {
      replyName = bridgeMatch[1].trim();
      var bodyText = bridgeMatch[2].trim();
      // Strip reply context prefix if present
      var replyCtxMatch = bodyText.match(/^↩️\s+[^\n]+\n\n([\s\S]*)/);
      if (replyCtxMatch) {
        replyText = replyCtxMatch[1].trim();
      } else {
        replyText = bodyText;
      }
    }
    // If replying to another Telegram user's message (not bridged), use as-is

    firestoreDoc.fields.replyToName = { stringValue: replyName };
    firestoreDoc.fields.replyToText = { stringValue: replyText.substring(0, 100) };
  }

  // A likely seed phrase from Telegram is not copied into the app.
  var replyIn = firestoreDoc.fields.replyToText ? firestoreDoc.fields.replyToText.stringValue : '';
  if (seedGuard.hasSeedPhrase([senderName, replyIn, text || ''].join(' '))) {
    return new Response('OK');
  }

  return workerInboundWrite(env, firestoreDoc, msg.chat ? msg.chat.id : null, 'group message');
}

// ---- Broadcast Channel → Firestore (one-way) ----
async function handleBroadcastPost(post, env) {
  var BROADCAST_ID = '-1003745860336';
  if (String(post.chat.id) !== BROADCAST_ID) return new Response('OK');

  if (!post.text && !post.caption && !post.photo && !post.animation) return new Response('OK');

  var text = post.text || post.caption || '';
  var imageUrl = null;
  if (seedGuard.hasSeedPhrase(text)) return new Response('OK');

  if (post.photo && post.photo.length > 0) {
    var photo = post.photo[post.photo.length - 1];
    var fileInfo = await tgApi(env.TG_BOT_TOKEN, 'getFile', { file_id: photo.file_id });
    if (fileInfo && fileInfo.ok && (Number(photo.file_size || 0) > WORKER_MAX_IMAGE_BYTES || Number((fileInfo.result && fileInfo.result.file_size) || 0) > WORKER_MAX_IMAGE_BYTES)) {
      console.warn('[Bridge] Media dropped before download: file too big');
      fileInfo = { ok: false };
    }
    // [SECURITY FIX] Download broadcast photo server-side → upload to Storage.
    // Previously stored api.telegram.org/file/bot<TOKEN>/... in Firestore,
    // exposing the bot token to every global-chat reader.
    if (fileInfo.ok) {
      try {
        var bcResp = await fetch('https://api.telegram.org/file/bot' + env.TG_BOT_TOKEN + '/' + fileInfo.result.file_path);
        if (bcResp.ok) {
          var bcBuf = await readWorkerMedia(bcResp, fileInfo);
          if (!bcBuf) throw new Error('Media dropped before upload');
          var bcExt = (fileInfo.result.file_path || '').split('.').pop().toLowerCase() || 'jpg';
          var bcName = Date.now() + '_bc_' + photo.file_id.slice(-8) + '.' + bcExt;
          var bcStorageUrl = await uploadImageToStorage(env, bcBuf, 'image/jpeg', bcName, post.chat && post.chat.id, post.message_id);
          if (bcStorageUrl) imageUrl = bcStorageUrl;
        }
      } catch(e) {
        console.error('[Bridge] Broadcast photo upload error:', e.message);
      }
    }
  }

  if (!text && !imageUrl) return new Response('OK');

  var firestoreDoc = {
    fields: {
      text: { stringValue: (imageUrl && !text) ? '📢 [Image]' : text },
      name: { stringValue: '📢 603BTC Updates' },
      uid: { stringValue: 'tg_broadcast' },
      ts: { timestampValue: new Date(post.date * 1000).toISOString() },
      source: { stringValue: 'telegram' },
      tgMsgId: { integerValue: String(post.message_id) },
      isNachoAuto: { booleanValue: false }
    }
  };

  if (imageUrl) firestoreDoc.fields.imageUrl = { stringValue: imageUrl };

  return workerInboundWrite(env, firestoreDoc, post.chat.id, 'broadcast message');
}

// ---- Firestore → Telegram (called from app) ----
async function handleFirestoreWebhook(request, env) {
  var authHeader = request.headers.get('Authorization') || '';
  if (!env.BRIDGE_SECRET || !timingSafeEqual(authHeader, 'Bearer ' + env.BRIDGE_SECRET)) {
    return corsResponse({ error: 'unauthorized' }, 401);
  }

  var data = await request.json();

  if (data.source === 'telegram') {
    return corsResponse({ ok: true, skipped: 'from_telegram' });
  }

  var username = data.user || 'Anonymous';
  var text = data.text || '';
  var imageUrl = data.imageUrl || null;
  var imageBase64 = data.imageBase64 || null;
  var gifUrl = data.gifUrl || null;

  var tgText = '[🌐 ' + username + ']\n' + text;
  var caption = '[🌐 ' + username + ']' + (text ? '\n' + text : '');

  if (data.replyToName) {
    tgText = '[🌐 ' + username + ']\n↩️ ' + data.replyToName + ': ' + (data.replyToText || '').substring(0, 60) + '\n\n' + text;
  }

  // Never relay a likely seed phrase: check all fields joined, and the text
  // exactly as Telegram would show it.
  if (seedGuard.hasSeedPhrase(tgText) || seedGuard.hasSeedPhrase(caption)
      || seedGuard.hasSeedPhrase([username, data.replyToName || '', data.replyToText || '', text].join(' '))) {
    return corsResponse({ ok: false, skipped: 'seed' });
  }

  var result;

  if (gifUrl) {
    result = await tgApi(env.TG_BOT_TOKEN, 'sendAnimation', {
      chat_id: env.TG_CHAT_ID,
      animation: gifUrl,
      caption: caption
    });
  } else if (imageBase64) {
    // Upload base64 image via multipart form
    result = await tgSendPhotoBase64(env.TG_BOT_TOKEN, env.TG_CHAT_ID, imageBase64, caption);
  } else if (imageUrl) {
    result = await tgApi(env.TG_BOT_TOKEN, 'sendPhoto', {
      chat_id: env.TG_CHAT_ID,
      photo: imageUrl,
      caption: caption
    });
  } else if (text) {
    result = await tgApi(env.TG_BOT_TOKEN, 'sendMessage', {
      chat_id: env.TG_CHAT_ID,
      text: tgText,
      disable_web_page_preview: true
    });
  }

  return corsResponse({ ok: true, result: result });
}

// ---- Helpers ----
async function tgSendPhotoBase64(token, chatId, dataUrl, caption) {
  // Convert data URL to binary
  var base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
  var binary = Uint8Array.from(atob(base64), function(c) { return c.charCodeAt(0); });
  var mime = (dataUrl.match(/^data:([^;]+)/) || [])[1] || 'image/jpeg';
  var ext = mime === 'image/png' ? 'png' : 'jpg';

  // Build multipart form
  var boundary = '----ChatBridge' + Date.now();
  var body = '';
  body += '--' + boundary + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + chatId + '\r\n';
  body += '--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\n' + caption + '\r\n';
  body += '--' + boundary + '\r\nContent-Disposition: form-data; name="photo"; filename="image.' + ext + '"\r\nContent-Type: ' + mime + '\r\n\r\n';
  var footer = '\r\n--' + boundary + '--\r\n';

  var enc = new TextEncoder();
  var headerBytes = enc.encode(body);
  var footerBytes = enc.encode(footer);
  var combined = new Uint8Array(headerBytes.length + binary.length + footerBytes.length);
  combined.set(headerBytes, 0);
  combined.set(binary, headerBytes.length);
  combined.set(footerBytes, headerBytes.length + binary.length);

  var resp = await fetch(TG_API + token + '/sendPhoto', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: combined
  });
  return resp.json();
}

async function tgApi(token, method, params) {
  var resp = await fetch(TG_API + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  return resp.json();
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': 'https://bitcoineducation.quest',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  };
}

function corsResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() }
  });
}
