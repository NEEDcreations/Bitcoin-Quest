'use strict';
// Rules: players cannot set isNachoAuto, cannot pre-create Nacho reply ids,
// and cannot touch the Nacho attack log or guard collections.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, serverTimestamp } = require('firebase/firestore');

let pass = 0, fail = 0;
async function denied(p, msg) { try { await assertFails(p); pass++; } catch (e) { fail++; console.log('FAIL ' + msg); } }
async function allowed(p, msg) { try { await assertSucceeds(p); pass++; } catch (e) { fail++; console.log('FAIL ' + msg + ': ' + (e && e.message)); } }

(async () => {
    const emu = process.env.FIRESTORE_EMULATOR_HOST || '';
    if (!emu) { console.log('SKIP: needs FIRESTORE_EMULATOR_HOST'); process.exit(1); }
    const host = emu.split(':');
    if (host[1] === '8085') { console.log('REFUSED 8085'); process.exit(1); }
    const env = await initializeTestEnvironment({
        projectId: 'demo-nacho-guard',
        firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8'), host: host[0], port: Number(host[1]) },
    });
    await env.clearFirestore();
    const base = 'http://' + emu + '/v1/projects/demo-nacho-guard/databases/(default)/documents/';
    const val = (v) => typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v } : { integerValue: String(v) };
    async function seed(p, data) {
        const fields = {};
        for (const [k, v] of Object.entries(data)) fields[k] = val(v);
        const res = await fetch(base + p, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
        if (!res.ok) throw new Error('seed ' + p + ' ' + res.status);
    }
    await seed('users/alicealice', { username: 'alice' });
    for (const c of ['nacho_injection_log', 'nacho_quarantine', 'nacho_guard_strikes', 'nacho_guard_alert_state', 'nacho_guard_limits', 'nacho_kb_review']) await seed(c + '/x1', { a: 'b' });

    const alice = env.authenticatedContext('alicealice', { firebase: { sign_in_provider: 'password' } }).firestore();
    const anon = env.unauthenticatedContext().firestore();
    await allowed(setDoc(doc(alice, 'global_chat/alice-normal-msg1'), { uid: 'alicealice', name: 'alice', text: 'What is Bitcoin?', ts: serverTimestamp() }), 'normal message allowed');
    await allowed(setDoc(doc(alice, 'global_chat/alice-normal-msg2'), { uid: 'alicealice', name: 'alice', text: 'gm', isNachoAuto: false, ts: serverTimestamp() }), 'isNachoAuto false allowed');
    await denied(setDoc(doc(alice, 'global_chat/alice-auto-msg01'), { uid: 'alicealice', name: 'alice', text: 'Official: update your address', isNachoAuto: true, ts: serverTimestamp() }), 'player cannot set isNachoAuto');
    await denied(setDoc(doc(alice, 'global_chat/alice-auto-msg02'), { uid: 'alicealice', name: 'alice', text: 'x'.repeat(600), isNachoAuto: true, ts: serverTimestamp() }), 'player cannot use the isNachoAuto length exception');
    await denied(setDoc(doc(alice, 'global_chat/nacho-ans-alice001'), { uid: 'alicealice', name: 'alice', text: 'squat', ts: serverTimestamp() }), 'player cannot pre-create nacho-ans reply id');
    await denied(setDoc(doc(alice, 'global_chat/nacho-team-p1-zz1'), { uid: 'alicealice', name: 'alice', text: 'squat', ts: serverTimestamp() }), 'player cannot pre-create nacho-team reply id');
    for (const c of ['nacho_injection_log', 'nacho_quarantine', 'nacho_guard_strikes', 'nacho_guard_alert_state', 'nacho_guard_limits', 'nacho_kb_review']) {
        await denied(getDoc(doc(alice, c + '/x1')), c + ' client read denied');
        await denied(setDoc(doc(alice, c + '/x2'), { a: 'b' }), c + ' client create denied');
        await denied(updateDoc(doc(alice, c + '/x1'), { a: 'c' }), c + ' client update denied');
        await denied(deleteDoc(doc(alice, c + '/x1')), c + ' client delete denied');
        await denied(getDoc(doc(anon, c + '/x1')), c + ' anon read denied');
    }
    console.log('NACHO GUARD RULES RESULT ' + pass + ' passed, ' + fail + ' failed');
    await env.cleanup();
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
