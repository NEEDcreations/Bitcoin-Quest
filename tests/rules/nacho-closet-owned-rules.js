#!/usr/bin/env node
'use strict';
// Clients cannot grant themselves new Nacho closet items.
//   NODE_PATH=/tmp/minirufus-factions/tests/rules/node_modules npx --yes firebase-tools emulators:exec \
//     --only firestore --project demo-nacho-closet "node tests/rules/nacho-closet-owned-rules.js"
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, updateDoc } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8');
const emu = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok', name); } catch (e) { fail++; console.log('FAIL', name, '-', e && e.message); } }

(async () => {
    const env = await initializeTestEnvironment({ projectId: 'demo-nacho-closet', firestore: { rules, host: emu[0], port: Number(emu[1]) } });
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users/alice'), { displayName: 'Alice', nachoClosetOwned: ['btc_beanie'], spinClosetItems: ['crown'], ownedCosmetics: [] });
    });
    const alice = env.authenticatedContext('alice', { firebase: { sign_in_provider: 'password' } }).firestore();
    await t('owner cannot add a new closet item', () => assertFails(updateDoc(doc(alice, 'users/alice'), { nachoClosetOwned: ['btc_beanie', 'snow_boots'] })));
    await t('owner cannot clear or replace the list', () => assertFails(updateDoc(doc(alice, 'users/alice'), { nachoClosetOwned: [] })));
    await t('owner cannot write spinClosetItems', () => assertFails(updateDoc(doc(alice, 'users/alice'), { spinClosetItems: ['crown', 'steak'] })));
    await t('owner can still save a normal profile field', () => assertSucceeds(updateDoc(doc(alice, 'users/alice'), { displayName: 'Alicia' })));
    await t('owner cannot create a profile with closet items', () => {
        const bob = env.authenticatedContext('bob', { firebase: { sign_in_provider: 'password' } }).firestore();
        return assertFails(setDoc(doc(bob, 'users/bob'), { displayName: 'Bob', nachoClosetOwned: ['btc_coin'] }));
    });
    await t('another user cannot write it', () => {
        const eve = env.authenticatedContext('eve', { firebase: { sign_in_provider: 'password' } }).firestore();
        return assertFails(updateDoc(doc(eve, 'users/alice'), { nachoClosetOwned: ['tuxedo'] }));
    });
    await env.cleanup();
    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
