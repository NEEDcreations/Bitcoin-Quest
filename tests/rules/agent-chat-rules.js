#!/usr/bin/env node
// Locked-down AI agent chat: clients cannot forge an agent label or write agent records.
// Starts the Firestore emulator when FIRESTORE_EMULATOR_HOST is not set.
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..', '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const child = spawnSync('npx', [
        '--yes', 'firebase-tools', 'emulators:exec', '--only', 'firestore',
        '--project', 'demo-agent-chat', 'node tests/rules/agent-chat-rules.js',
    ], { cwd: root, stdio: 'inherit', env: Object.assign({}, process.env, { CI: 'true' }) });
    process.exit(child.status == null ? 1 : child.status);
}

const fs = require('fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, serverTimestamp } = require('firebase/firestore');
const rules = fs.readFileSync(process.env.RULES_FILE || path.join(root, 'firestore.rules'), 'utf8');
const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
const parts = emu.split(':');

(async function main() {
    let failed = 0, passed = 0;
    const env = await initializeTestEnvironment({
        projectId: 'demo-agent-chat',
        firestore: { rules, host: parts[0], port: Number(parts[1] || 8085) },
    });
    async function expect(name, run, shouldAllow) {
        try {
            if (shouldAllow) await assertSucceeds(run()); else await assertFails(run());
            passed++;
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ok');
        } catch (e) {
            failed++;
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  FAIL ' + (e.message || e));
        }
    }
    try {
        await env.clearFirestore();
        const agentMsg = { text: 'hello from agent', name: 'Timmy Junior', uid: 'agent:timmy', ts: new Date(), source: 'agent', isAgent: true, agentId: 'timmy', isNachoAuto: false };
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            await setDoc(doc(db, 'users', 'user1'), { username: 'phil' });
            await setDoc(doc(db, 'users', 'collider'), { username: 'collider' });
            await setDoc(doc(db, 'global_chat', 'agent_timmy_msg-00000001'), agentMsg);
            await setDoc(doc(db, 'global_chat', 'agent_collide_0001'), Object.assign({}, agentMsg, { uid: 'collider' }));
            await setDoc(doc(db, 'global_chat', 'own1'), { uid: 'user1', name: 'phil', text: 'mine', ts: new Date(), isNachoAuto: false });
            await setDoc(doc(db, 'agent_chat_agents', 'timmy'), { agentId: 'timmy', displayName: 'Timmy Junior', enabled: true });
            await setDoc(doc(db, 'config', 'agentChat'), { enabled: true });
        });
        const password = { firebase: { sign_in_provider: 'password' } };
        const user = env.authenticatedContext('user1', password).firestore();
        const collider = env.authenticatedContext('collider', password).firestore();
        const admin = env.authenticatedContext('admin1', Object.assign({ admin: true }, password)).firestore();
        const anon = env.unauthenticatedContext().firestore();
        const base = { uid: 'user1', name: 'phil', text: 'hello', ts: serverTimestamp(), isNachoAuto: false };

        await expect('player posts a normal message', () => setDoc(doc(user, 'global_chat', 'n1'), base), true);
        await expect('player forges isAgent label', () => setDoc(doc(user, 'global_chat', 'f1'), Object.assign({}, base, { isAgent: true })), false);
        await expect('player forges source agent', () => setDoc(doc(user, 'global_chat', 'f2'), Object.assign({}, base, { source: 'agent' })), false);
        await expect('player forges source telegram', () => setDoc(doc(user, 'global_chat', 'f3'), Object.assign({}, base, { source: 'telegram' })), false);
        await expect('player forges agentId', () => setDoc(doc(user, 'global_chat', 'f4'), Object.assign({}, base, { agentId: 'timmy' })), false);
        await expect('player posts with agent uid', () => setDoc(doc(user, 'global_chat', 'f5'), Object.assign({}, base, { uid: 'agent:timmy', name: 'Timmy Junior' })), false);
        await expect('admin client forges agent label', () => setDoc(doc(admin, 'global_chat', 'f6'), Object.assign({}, base, { uid: 'admin1', isAgent: true, source: 'agent' })), false);
        await expect('admin client writes telegram-branch agent label', () => setDoc(doc(admin, 'global_chat', 'f7'), { uid: 'agent:timmy', name: 'Timmy Junior', text: 'x', source: 'agent', isAgent: true }), false);
        await expect('player adds agent label by update', () => updateDoc(doc(user, 'global_chat', 'own1'), { isAgent: true }), false);
        await expect('player adds source agent by reaction update', () => updateDoc(doc(user, 'global_chat', 'own1'), { reactions: {}, source: 'agent' }), false);

        await expect('player deletes own message', () => deleteDoc(doc(user, 'global_chat', 'own1')), true);
        await expect('player deletes agent message', () => deleteDoc(doc(user, 'global_chat', 'agent_timmy_msg-00000001')), false);
        await expect('account whose uid equals the agent post uid cannot delete it', () => deleteDoc(doc(collider, 'global_chat', 'agent_collide_0001')), false);
        await expect('account whose uid equals the agent post uid cannot edit it', () => updateDoc(doc(collider, 'global_chat', 'agent_collide_0001'), { text: 'edited', editCount: 1, edited: true }), false);
        await expect('admin deletes agent message (moderation)', () => deleteDoc(doc(admin, 'global_chat', 'agent_timmy_msg-00000001')), true);
        await expect('anyone can read chat (label visible)', () => getDoc(doc(anon, 'global_chat', 'agent_collide_0001')), true);

        for (const who of [['player', user], ['admin', admin], ['anon', anon]]) {
            const [label, db] = who;
            await expect(label + ' reads agent record', () => getDoc(doc(db, 'agent_chat_agents', 'timmy')), false);
            await expect(label + ' writes agent record', () => setDoc(doc(db, 'agent_chat_agents', 'timmy'), { enabled: true }), false);
            await expect(label + ' enables agent record', () => updateDoc(doc(db, 'agent_chat_agents', 'timmy'), { enabled: true }), false);
            await expect(label + ' deletes agent record', () => deleteDoc(doc(db, 'agent_chat_agents', 'timmy')), false);
            await expect(label + ' writes nonce', () => setDoc(doc(db, 'agent_chat_nonces', 'timmy__x'), { a: 1 }), false);
            await expect(label + ' reads nonce', () => getDoc(doc(db, 'agent_chat_nonces', 'timmy__x')), false);
            await expect(label + ' writes rate counter', () => setDoc(doc(db, 'agent_chat_limits', '_global'), { stamps: [] }), false);
            await expect(label + ' writes config/agentChat', () => setDoc(doc(db, 'config', 'agentChat'), { enabled: true }), false);
            await expect(label + ' reads config/agentChat', () => getDoc(doc(db, 'config', 'agentChat')), false);
        }
    } finally {
        await env.cleanup();
    }
    console.log(passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
