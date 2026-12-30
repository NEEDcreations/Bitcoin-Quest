// Emulator check (needs Java + firebase emulators).
//   firebase emulators:exec --only firestore "node tests/rules/public-read-hardening-rules.js"
// Uses the modular Firestore API, like the other tests/rules suites.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, collection, getDocs } = require('firebase/firestore');

const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const parts = emu.split(':');

(async function () {
    const env = await initializeTestEnvironment({
        projectId: 'demo-public-read',
        firestore: {
            rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'),
            host: parts[0],
            port: Number(parts[1] || 8080),
        },
    });
    await env.withSecurityRulesDisabled(async function (ctx) {
        const db = ctx.firestore();
        const { setDoc } = require('firebase/firestore');
        await setDoc(doc(db, 'visits', 'alice'), { lastVisit: '2026-11-17', fp: 'alice' });
        await setDoc(doc(db, 'stats', 'visits'), { total: 10 });
        await setDoc(doc(db, 'presence', 'alice'), { uid: 'alice', name: 'a', lastSeen: new Date() });
        await setDoc(doc(db, 'timechain_viewers', 's1'), { n: 1 });
    });
    const anonOut = env.unauthenticatedContext().firestore();
    const bob = env.authenticatedContext('bob').firestore();
    const alice = env.authenticatedContext('alice').firestore();
    const anonSess = env.authenticatedContext('anon1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();

    let failed = 0;
    async function check(name, run, shouldAllow) {
        try {
            if (shouldAllow) await assertSucceeds(run()); else await assertFails(run());
            console.log((shouldAllow ? 'ALLOW  ' : 'DENY   ') + name + '  ok');
        } catch (e) {
            failed++;
            console.log((shouldAllow ? 'ALLOW  ' : 'DENY   ') + name + '  FAIL ' + (e && e.message));
        }
    }
    await check('signed-out visitor lists visits', function () { return getDocs(collection(anonOut, 'visits')); }, false);
    await check('signed-out visitor reads a visits doc', function () { return getDoc(doc(anonOut, 'visits', 'alice')); }, false);
    await check('another user lists visits', function () { return getDocs(collection(bob, 'visits')); }, false);
    await check('another user reads a visits doc', function () { return getDoc(doc(bob, 'visits', 'alice')); }, false);
    await check('owner reads own visits doc', function () { return getDoc(doc(alice, 'visits', 'alice')); }, true);
    await check('owner lists visits', function () { return getDocs(collection(alice, 'visits')); }, false);
    await check('signed-out visitor reads stats/visits', function () { return getDoc(doc(anonOut, 'stats', 'visits')); }, true);
    await check('signed-out visitor lists presence', function () { return getDocs(collection(anonOut, 'presence')); }, false);
    // Live presence: one-doc get stays public for profile dots; listing is closed for everyone.
    await check('anonymous session lists presence', function () { return getDocs(collection(anonSess, 'presence')); }, false);
    await check('signed-in user lists presence', function () { return getDocs(collection(bob, 'presence')); }, false);
    await check('signed-out visitor reads one presence doc', function () { return getDoc(doc(anonOut, 'presence', 'alice')); }, true);
    await check('signed-in user reads one presence doc', function () { return getDoc(doc(bob, 'presence', 'alice')); }, true);
    await check('signed-in user reads timechain_viewers', function () { return getDoc(doc(bob, 'timechain_viewers', 's1')); }, false);
    await env.cleanup();
    console.log('public-read-hardening-rules: ' + (13 - failed) + '/13 ok');
    process.exit(failed ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
