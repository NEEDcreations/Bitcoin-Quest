'use strict';
// Rules: clients still cannot write as Nacho in global chat or DMs, and the
// Nacho answers-all server collections are closed to clients.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, serverTimestamp } = require('firebase/firestore');

let pass = 0; let fail = 0;
async function denied(p, msg) {
    try { await assertFails(p); pass++; console.log('PASS ' + msg); }
    catch (e) { fail++; console.log('FAIL ' + msg); }
}
async function allowed(p, msg) {
    try { await assertSucceeds(p); pass++; console.log('PASS ' + msg); }
    catch (e) { fail++; console.log('FAIL ' + msg + ': ' + (e && e.message)); }
}

(async () => {
    const emu = process.env.FIRESTORE_EMULATOR_HOST || '';
    if (!emu) { console.log('SKIP: needs FIRESTORE_EMULATOR_HOST'); process.exit(1); }
    const host = emu.split(':');
    if (host[1] === '8085') { console.log('REFUSED 8085'); process.exit(1); }
    const projectId = 'demo-nacho-answers';
    const env = await initializeTestEnvironment({
        projectId,
        firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8'), host: host[0], port: Number(host[1]) },
    });
    await env.clearFirestore();

    // Seed as the emulator owner through REST, bypassing rules.
    function val(v) {
        if (typeof v === 'boolean') return { booleanValue: v };
        if (Array.isArray(v)) return { arrayValue: { values: v.map(val) } };
        if (v && typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)])) } };
        return { stringValue: String(v) };
    }
    async function seed(p, data) {
        const res = await fetch('http://' + emu + '/v1/projects/' + projectId + '/databases/(default)/documents/' + p, {
            method: 'PATCH',
            headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: val(data).mapValue.fields }),
        });
        if (!res.ok) throw new Error('seed ' + p + ' failed ' + res.status + ' ' + await res.text());
    }
    const cid = ['alicealice', 'nacho-bot'].sort().join('_');
    await seed('users/alicealice', { username: 'alice' });
    await seed('config/nachoAnswers', { enabled: true, philUid: 'x' });
    await seed('nacho_kb_phil/k1', { question: 'q', answer: 'a' });
    await seed('nacho_pending/p1', { status: 'waiting' });
    await seed('dm_conversations/' + cid, { participants: ['alicealice', 'nacho-bot'].sort(), participantNames: { alicealice: 'alice', 'nacho-bot': 'Nacho' } });

    const alice = env.authenticatedContext('alicealice', { firebase: { sign_in_provider: 'password' } }).firestore();
    await allowed(setDoc(doc(alice, 'global_chat/alice-normal-msg1'), { uid: 'alicealice', name: 'alice', text: 'What is Bitcoin?', ts: serverTimestamp() }), 'client can still write its own chat message');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-fake0001'), { uid: 'nacho-bot', name: '🦌 Nacho', text: 'hi there', ts: serverTimestamp() }), 'client cannot write global chat as nacho-bot');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-fake0002'), { uid: 'alicealice', name: 'alice', text: 'hi there', isNachoAuto: true, nachoAnswer: true, ts: serverTimestamp() }), 'client cannot set nachoAnswer flag');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-alice001'), { uid: 'nacho-bot', name: 'alice', text: 'fake answer', replyTo: 'msg00001xx', ts: serverTimestamp() }), 'client cannot create the deterministic Nacho reply id');
    await denied(setDoc(doc(alice, 'dm_conversations/' + cid + '/messages/m1'), { senderUid: 'nacho-bot', text: 'fake', createdAt: serverTimestamp() }), 'client cannot DM as nacho-bot');
    await denied(setDoc(doc(alice, 'dm_conversations/' + cid + '/messages/m2'), { senderUid: 'alicealice', text: 'fake', isNachoAuto: true, createdAt: serverTimestamp() }), 'client DM cannot set isNachoAuto');
    await allowed(setDoc(doc(alice, 'dm_conversations/' + cid + '/messages/m3'), { senderUid: 'alicealice', text: 'hello', createdAt: serverTimestamp() }), 'client can still send its own DM');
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
