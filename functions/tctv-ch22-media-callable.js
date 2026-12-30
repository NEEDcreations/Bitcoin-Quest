'use strict';

// getCh22MediaUrl({ videoId }): returns short-lived (15 min) HMAC-signed
// URLs for one Channel 22 Original and its captions, after the server checks
// sign-in, Premium, Kids and seats. The HMAC secret lives in Secret Manager
// (CH22_MEDIA_HMAC_SECRET) and as a Worker secret; it never reaches clients.
// The id-to-key map is the server-only doc premium_config/tctv_ch22_media.

const functionsV1 = require('firebase-functions/v1');
const admin = require('./src/firebaseAdmin.js');
if (!admin.apps || !admin.apps.length) admin.initializeApp();
const gate = require('./src/tctvCh22Gate');
const killSwitch = require('./src/killSwitch');
const token = require('./src/ch22MediaToken');
const media = require('./src/ch22MediaAccess');
const { defineSecret } = require('firebase-functions/params');
const { runtimeSa } = require('./src/runtimeServiceAccounts');

const ch22MediaHmacSecret = defineSecret('CH22_MEDIA_HMAC_SECRET');
const db = admin.firestore();

function providerOf(auth) {
    return auth && auth.token && auth.token.firebase ? auth.token.firebase.sign_in_provider : '';
}

// deps lets tests inject db, secret and clock.
function createHandler(deps) {
    const d = deps || {};
    const store = d.db || db;
    const HttpsError = functionsV1.https.HttpsError;
    return async function getCh22MediaUrlHandler(data, context) {
        const auth = context && context.auth;
        if (!auth || !auth.uid || providerOf(auth) === 'anonymous') {
            throw new HttpsError('unauthenticated', 'Sign in required');
        }
        if (await (d.isOffline || killSwitch.isOffline)(store)) {
            throw new HttpsError('unavailable', killSwitch.OFFLINE_MESSAGE || 'Offline');
        }
        const body = data && typeof data === 'object' ? data : {};
        const videoId = typeof body.videoId === 'string' ? body.videoId.slice(0, 80) : '';
        const uid = auth.uid;
        const nowMs = d.nowMs ? d.nowMs() : Date.now();

        const userSnap = await store.collection('users').doc(uid).get();
        const user = userSnap.exists ? (userSnap.data() || {}) : {};
        const entSnap = await store.collection('premium_entitlements').doc(uid).get();
        const entitlement = entSnap.exists ? (entSnap.data() || {}) : null;
        let access;
        try {
            access = gate.ch22AccessFromSnap(await store.collection('premium_config').doc(gate.CH22_ACCESS_DOC).get());
        } catch (e) {
            access = gate.ch22AccessFromReadError();
        }
        const decision = media.ch22MediaAccess({
            signedIn: true,
            user: user,
            entitlement: entitlement,
            auth: auth,
            access: access,
            videoId: videoId,
            nowMs: nowMs,
        });
        if (!decision.allowed) {
            if (decision.reason === 'ch22-not-original') {
                throw new HttpsError('invalid-argument', 'Unknown Channel 22 video');
            }
            throw new HttpsError('permission-denied', decision.reason);
        }
        let keys = null;
        try {
            keys = media.mediaKeysFor(await store.collection('premium_config').doc(media.MEDIA_MAP_DOC).get(), videoId);
        } catch (e) {
            keys = null;
        }
        if (!keys) throw new HttpsError('failed-precondition', 'ch22-media-unavailable');
        const secret = d.secret ? d.secret() : ch22MediaHmacSecret.value();
        if (!token.secretOk(secret)) throw new HttpsError('failed-precondition', 'ch22-media-unavailable');
        const out = {
            videoId: videoId,
            mediaUrl: token.signMediaUrl(secret, keys.mp4, nowMs),
            captionsVtt: keys.vtt ? token.signMediaUrl(secret, keys.vtt, nowMs) : '',
            captionsSrt: keys.srt ? token.signMediaUrl(secret, keys.srt, nowMs) : '',
            expiresAtMs: (Math.floor(nowMs / 1000) + token.TOKEN_TTL_SECONDS) * 1000,
            ttlSeconds: token.TOKEN_TTL_SECONDS,
        };
        return out;
    };
}

const getCh22MediaUrl = functionsV1.runWith({
    enforceAppCheck: true,
    secrets: [ch22MediaHmacSecret],
    serviceAccount: runtimeSa('getCh22MediaUrl'),
}).https.onCall(createHandler());

module.exports = { getCh22MediaUrl, createHandler };
