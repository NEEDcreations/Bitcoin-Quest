'use strict';

// Daily task: Explore the channel of the day. See functions/src/exploreTopic.js.
// The body may only name an action (start, pause, claim, status) and a
// channel id. Time, day, the channel of the day and the reward are the server's.

const functionsV1 = require('firebase-functions/v1');
const admin = require('./src/firebaseAdmin.js');
const exploreTopic = require('./src/exploreTopic');
const guestGate = require('./src/guestGate');

const db = admin.firestore();

const handler = exploreTopic.createHandler({
    admin: admin,
    db: db,
    HttpsError: functionsV1.https.HttpsError,
    isGuest: function (context) { return guestGate.isGuestCaller(admin, context); },
});

const exploreTopicTimer = functionsV1.runWith({
    enforceAppCheck: true,
}).https.onCall(handler);

module.exports = {
    exploreTopicTimer: exploreTopicTimer,
};
