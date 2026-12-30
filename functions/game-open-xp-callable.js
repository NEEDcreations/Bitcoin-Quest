'use strict';

// Proof of Play game-open XP. See functions/src/gameOpenXp.js.
// The body may only name a game id. Day, amount and the daily maximum are
// the server's. App Check is required. Binds no secrets, so it stays on the
// default runtime account like exploreTopicTimer.

const functionsV1 = require('firebase-functions/v1');
const admin = require('./src/firebaseAdmin.js');
const gameOpenXp = require('./src/gameOpenXp');
const guestGate = require('./src/guestGate');

const db = admin.firestore();

const handler = gameOpenXp.createHandler({
    admin: admin,
    db: db,
    HttpsError: functionsV1.https.HttpsError,
    isGuest: function (context) { return guestGate.isGuestCaller(admin, context); },
});

const awardGameOpenXp = functionsV1.runWith({
    enforceAppCheck: true,
}).https.onCall(handler);

module.exports = {
    awardGameOpenXp: awardGameOpenXp,
};
