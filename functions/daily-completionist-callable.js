'use strict';

// Daily Completionist sync. The body is ignored: the player, the day, the
// proofs and the amounts all come from the server. Calling it is safe at any
// time. It reports today's progress and credits the day once when every daily
// task has a server proof (see functions/src/dailyCompletionist.js).

const functionsV1 = require('firebase-functions/v1');
const admin = require('./src/firebaseAdmin.js');
const completionist = require('./src/dailyCompletionist');
const guestGate = require('./src/guestGate');

const db = admin.firestore();

const dailyCompletionistSync = functionsV1.runWith({
    enforceAppCheck: true,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functionsV1.https.HttpsError('unauthenticated', 'Must be signed in');
    }
    if (await guestGate.isGuestCaller(admin, context)) {
        throw new functionsV1.https.HttpsError('permission-denied', 'Sign in required');
    }
    const uid = context.auth.uid;
    const nowMs = Date.now();
    if (!(await completionist.takeRate(db, admin, uid, nowMs))) {
        throw new functionsV1.https.HttpsError('resource-exhausted', 'Slow down');
    }
    return completionist.sync({ db: db, admin: admin, uid: uid, nowMs: nowMs });
});

module.exports = {
    dailyCompletionistSync: dailyCompletionistSync,
};
