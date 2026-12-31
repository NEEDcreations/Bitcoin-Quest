'use strict';
// Rules: clients still cannot write as Nacho in global chat or DMs, and the
// Nacho answers-all server collections are closed to clients.
const fs = require('fs');
const { initializeTestEnvironment, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, serverTimestamp } = require('firebase/firestore');

let pass = 0; let fail = 0;
async function denied(p, msg) {
    try { await assertFails(p); pass++; console.log('PASS ' + msg); }
    catch (e) { fail++; console.log('FAIL ' + msg); }
}

(async () => {
    const host = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8795').split(':');
    if (host[1] === '8085') { console.log('REFUSED 8085'); process.exit(1); }
    const env = await initializeTestEnvironment({
        projectId: 'demo-nacho-answers',
        firestore: { rules: fs.readFileSync('/tmp/tiny-nacho-answers/wt/firestore.rules', 'utf8'), host: host[0], port: Number(host[1]) },
    });
    console.log('init ok');
    await env.clearFirestore();
    console.log('clear ok');
    const admin = require('/workspace/private/bq-functions-deps/node_modules/firebase-admin');
    admin.initializeApp({ projectId: 'demo-nacho-answers' });
    const adb = admin.firestore();
    await adb.doc('users/alicealice').set({ username: 'alice' });
    await adb.doc('config/nachoAnswers').set({ enabled: true, philUid: 'x' });
    await adb.doc('nacho_kb_phil/k1').set({ question: 'q', answer: 'a' });
    await adb.doc('nacho_pending/p1').set({ status: 'waiting' });
    const alice = env.authenticatedContext('alicealice', { firebase: { sign_in_provider: 'password' } }).firestore();
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-fake0001'), { uid: 'nacho-bot', name: '🦌 Nacho', text: 'hi there', ts: serverTimestamp() }), 'client cannot write global chat as nacho-bot');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-fake0002'), { uid: 'alicealice', name: 'alice', text: 'hi there', isNachoAuto: true, nachoAnswer: true, ts: serverTimestamp() }), 'client cannot set nachoAnswer flag');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-alice001'), { uid: 'nacho-bot', name: 'alice', text: 'fake answer', replyTo: 'msg00001xx', ts: serverTimestamp() }), 'client cannot create the deterministic Nacho reply id');
    const cid = ['alicealice', 'nacho-bot'].sort().join('_');
    await denied(setDoc(doc(alice, 'dm_conversations/' + cid + '/messages/m1'), { senderUid: 'nacho-bot', text: 'fake', createdAt: serverTimestamp() }), 'client cannot DM as nacho-bot');
    await denied(setDoc(doc(alice, 'dm_conversations/' + cid + '/messages/m2'), { senderUid: 'alicealice', text: 'fake', isNachoAuto: true, createdAt: serverTimestamp() }), 'client DM cannot set isNachoAuto');
    await denied(getDoc(doc(alice, 'config/nachoAnswers')), 'client cannot read config/nachoAnswers (philUid, limits)');
    await denied(setDoc(doc(alice, 'config/nachoAnswers'), { enabled: true }), 'client cannot write config/nachoAnswers');
    await denied(getDoc(doc(alice, 'nacho_kb_phil/k1')), 'client cannot read saved Phil answers');
    await denied(setDoc(doc(alice, 'nacho_kb_phil/k2'), { question: 'q', answer: 'a' }), 'client cannot write saved Phil answers');
    await denied(getDoc(doc(alice, 'nacho_pending/p1')), 'client cannot read pending questions');
    await denied(setDoc(doc(alice, 'nacho_answer_state/global'), { count: 0 }), 'client cannot reset rate limits');
    console.log('RULES RESULT ' + pass + ' passed, ' + fail + ' failed');
    await env.cleanup();
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e, e && e.stack); process.exit(1); });
