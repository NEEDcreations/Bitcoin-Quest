// Firebase ID token and App Check verification for the Pocket Nacho Worker.
// Uses WebCrypto only. Public keys are fetched from Google and cached.

const PROJECT_ID = 'bitcoin-education-archive';
const PROJECT_NUMBER = '1055248200518';
const ID_JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const APPCHECK_JWKS = 'https://firebaseappcheck.googleapis.com/v1/jwks';

const keyCache = new Map();

function b64urlToBytes(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
}

async function loadKeys(url, fetchImpl) {
  const hit = keyCache.get(url);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.keys;
  const res = await (fetchImpl || fetch)(url);
  if (!res.ok) throw new Error('jwks');
  const body = await res.json();
  const keys = {};
  for (const k of body.keys || []) keys[k.kid] = k;
  keyCache.set(url, { at: Date.now(), keys });
  return keys;
}

async function verifyJwt(token, jwksUrl, fetchImpl) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = decodeJson(parts[0]); payload = decodeJson(parts[1]); } catch (e) { return null; }
  if (!header || header.alg !== 'RS256' || !header.kid) return null;
  const keys = await loadKeys(jwksUrl, fetchImpl);
  const jwk = keys[header.kid];
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (!(payload.exp > now) || (payload.iat && payload.iat > now + 300)) return null;
  return payload;
}

export async function verifyIdToken(token, fetchImpl) {
  try {
    const p = await verifyJwt(token, ID_JWKS, fetchImpl);
    if (!p) return null;
    if (p.aud !== PROJECT_ID || p.iss !== 'https://securetoken.google.com/' + PROJECT_ID) return null;
    if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 128) return null;
    const provider = p.firebase && p.firebase.sign_in_provider;
    if (provider === 'anonymous') return null;
    // checkRevoked: accounts:lookup rejects revoked, disabled, or deleted users.
    const lookup = await (fetchImpl || fetch)('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=AIzaSyDLwucmRxjoJp2KMBTi2ujf0mlVkgLHyKk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: token }),
    });
    if (!lookup.ok) return null;
    const info = await lookup.json();
    const user = info && Array.isArray(info.users) ? info.users[0] : null;
    if (!user || user.localId !== p.sub || user.disabled === true) return null;
    if (user.validSince && Number(p.auth_time) < Number(user.validSince)) return null;
    return { uid: p.sub, admin: p.admin === true };
  } catch (e) { return null; }
}

export async function verifyAppCheck(token, fetchImpl) {
  try {
    const p = await verifyJwt(token, APPCHECK_JWKS, fetchImpl);
    if (!p) return false;
    if (p.iss !== 'https://firebaseappcheck.googleapis.com/' + PROJECT_NUMBER) return false;
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
    return aud.includes('projects/' + PROJECT_NUMBER) || aud.includes('projects/' + PROJECT_ID);
  } catch (e) { return false; }
}

export function bearer(header) {
  const m = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
  return m ? m[1].trim() : '';
}
