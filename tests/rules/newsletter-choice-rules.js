#!/usr/bin/env node
// Newsletter choice fields: owner only, bool + server time, guests denied.
'use strict';
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, updateDoc, serverTimestamp, Timestamp } = require('firebase/firestore');
const root = path.join(__dirname, '..', '..');
const rulesFile = process.env.RULES_FILE || path.join(root, 'firestore.rules');
const rules = fs.readFileSync(rulesFile, 'utf8');

(async function main() {
    let failed = 0;
    const env = await initializeTestEnvironment({ projectId: 'demo-newsletter-rules', firestore: { rules, host: '127.0.0.1', port: Number((process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181').split(':')[1]) } });
    async function expect(name, run, allow) {
        try { if (allow) await assertSucceeds(run()); else await assertFails(run()); console.log((allow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ok'); }
        catch (e) { failed++; console.log((allow ? 'ALLOW' : 'DENY ') + '  ' + name + '  FAIL ' + (e.message || e)); }
    }
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const a = ctx.firestore();
        await setDoc(doc(a, 'users', 'alice'), { username: 'alice', points: 0 });
        await setDoc(doc(a, 'users', 'bob'), { username: 'bob', points: 0, newsletterOptIn: true });
        await setDoc(doc(a, 'users', 'guest1'), { username: 'guest', points: 0 });
    });
    const pw = { firebase: { sign_in_provider: 'password' } };
    const anon = { firebase: { sign_in_provider: 'anonymous' } };
    const alice = env.authenticatedContext('alice', pw).firestore();
    const guest = env.authenticatedContext('guest1', anon).firestore();
    const now = serverTimestamp();
    await expect('owner subscribes with bool + server time', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptIn: true, newsletterOptInDate: now }), true);
    await expect('owner turns off with bool + server time', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptIn: false, newsletterOptInDate: serverTimestamp() }), true);
    await expect('owner writes string opt-in', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptIn: 'yes' }), false);
    await expect('owner writes number opt-in', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptIn: 1 }), false);
    await expect('owner writes client-chosen date', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptIn: true, newsletterOptInDate: Timestamp.fromMillis(0) }), false);
    await expect('owner writes date string', () => updateDoc(doc(alice, 'users', 'alice'), { newsletterOptInDate: '2026-12-23' }), false);
    await expect('other user writes alice opt-in', () => updateDoc(doc(env.authenticatedContext('bob', pw).firestore(), 'users', 'alice'), { newsletterOptIn: true, newsletterOptInDate: serverTimestamp() }), false);
    await expect('guest writes own opt-in', () => updateDoc(doc(guest, 'users', 'guest1'), { newsletterOptIn: true, newsletterOptInDate: serverTimestamp() }), false);
    await expect('guest writes own opt-in date only', () => updateDoc(doc(guest, 'users', 'guest1'), { newsletterOptInDate: serverTimestamp() }), false);
    await expect('guest writes unrelated own field (control)', () => updateDoc(doc(guest, 'users', 'guest1'), { ghostMode: true }), true);
    await expect('unauthenticated writes', () => updateDoc(doc(env.unauthenticatedContext().firestore(), 'users', 'alice'), { newsletterOptIn: true }), false);
    await expect('existing opted-in doc: owner edits bio, opt-in untouched', () => updateDoc(doc(env.authenticatedContext('bob', pw).firestore(), 'users', 'bob'), { country: 'Japan' }), true);
    await expect('create own profile with valid newsletter choice', () => setDoc(doc(env.authenticatedContext('carol', pw).firestore(), 'users', 'carol'), { displayName: 'C', points: 0, newsletterOptIn: true, newsletterOptInDate: serverTimestamp() }), true);
    await expect('create own profile with string opt-in', () => setDoc(doc(env.authenticatedContext('dave', pw).firestore(), 'users', 'dave'), { displayName: 'D', points: 0, newsletterOptIn: 'yes' }), false);
    await expect('guest creates profile with opt-in', () => setDoc(doc(env.authenticatedContext('guest2', anon).firestore(), 'users', 'guest2'), { displayName: 'G', points: 0, newsletterOptIn: true }), false);
    await expect('create own profile without newsletter fields (control)', () => setDoc(doc(env.authenticatedContext('erin', pw).firestore(), 'users', 'erin'), { displayName: 'E', points: 0 }), true);
    await env.cleanup();
    console.log(failed ? failed + ' failed' : 'all ok');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
