#!/usr/bin/env node
// Booth doc field allowlist and forum reply counter checks.
// Starts the Firestore emulator when FIRESTORE_EMULATOR_HOST is not set.
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..', '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const child = spawnSync('npx', [
        '--yes', 'firebase-tools',
        'emulators:exec',
        '--only', 'firestore',
        '--project', 'demo-dj-booth-fields',
        'node tests/rules/dj-booth-fields-0101.js',
    ], {
        cwd: root,
        stdio: 'inherit',
        env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

const fs = require('fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, updateDoc, serverTimestamp } = require('firebase/firestore');

const rules = fs.readFileSync(process.env.RULES_FILE || path.join(root, 'firestore.rules'), 'utf8');
const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
const parts = emu.split(':');

(async function main() {
    let failed = 0;
    const env = await initializeTestEnvironment({
        projectId: 'demo-dj-booth-fields',
        firestore: { rules: rules, host: parts[0], port: Number(parts[1] || 8085) },
    });
    async function expect(name, run, shouldAllow) {
        try {
            if (shouldAllow) await assertSucceeds(run());
            else await assertFails(run());
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ok');
        } catch (e) {
            failed++;
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  FAIL ' + (e.message || e));
        }
    }
    const password = { firebase: { sign_in_provider: 'password' } };
    const user = env.authenticatedContext('user1', password).firestore();
    const admin = env.authenticatedContext('admin1', Object.assign({ admin: true }, password)).firestore();
    const booth = (db) => doc(db, 'global_chat_meta', 'live_dj');
    const good = () => ({
        djUid: 'nacho-dj', djName: 'Nacho', isNachoDJ: true, active: true,
        trackId: 't1', trackTitle: 'Title', trackArtist: 'Artist', trackAudioUrl: 'https://x.invalid/a.mp3',
        trackCoverArt: 'https://x.invalid/a.png', trackDuration: 180, trackStartedAt: serverTimestamp(),
        artistUid: 'author1', songCount: 3, playbackTime: 0, playbackUpdatedAt: serverTimestamp(), startedAt: serverTimestamp(),
    });
    try {
        await env.clearFirestore();
        await expect('signed-in user cannot create the booth', () => setDoc(booth(user), Object.assign(good(), { djUid: 'user1', isNachoDJ: false })), false);
        await expect('admin creates the booth with the known fields', () => setDoc(booth(admin), good()), true);
        await expect('admin sets a whole-number song count', () => updateDoc(booth(admin), { songCount: 4 }), true);
        await expect('admin update with a text song count is rejected', () => updateDoc(booth(admin), { songCount: '<b>4</b>' }), false);
        await expect('admin update with a negative song count is rejected', () => updateDoc(booth(admin), { songCount: -1 }), false);
        await expect('admin update with a song count over the limit is rejected', () => updateDoc(booth(admin), { songCount: 1000001 }), false);
        await expect('admin update with a text active flag is rejected', () => updateDoc(booth(admin), { active: 'yes' }), false);
        await expect('admin update with an unknown field is rejected', () => updateDoc(booth(admin), { extraField: 'x' }), false);
        await expect('admin update with an over-long title is rejected', () => updateDoc(booth(admin), { trackTitle: 'x'.repeat(301) }), false);
        await expect('admin update with a text playback time is rejected', () => updateDoc(booth(admin), { playbackTime: 'soon' }), false);
        await expect('DJ sound effect fields are allowed', () => updateDoc(booth(admin), { sfx: 'applause', sfxAt: serverTimestamp() }), true);
        await expect('admin stops the booth', () => updateDoc(booth(admin), { active: false }), true);
        await expect('signed-in user cannot update the booth', () => updateDoc(booth(user), { active: false }), false);
        await expect('signed-in user cannot update the booth song count', () => updateDoc(booth(user), { songCount: 1 }), false);

        await expect('pinned doc stays admin-only (admin can write)', () => setDoc(doc(admin, 'global_chat_meta', 'pinned'), { messageId: 'm1' }), true);
        await expect('pinned doc stays admin-only (user cannot write)', () => setDoc(doc(user, 'global_chat_meta', 'pinned'), { messageId: 'm1' }), false);
        await expect('typing doc keeps its shape rule', () => setDoc(doc(user, 'global_chat_meta', 'typing'), { typing: { user1: 1 } }), true);

        const reply = (extra) => Object.assign({
            postId: 'p1', body: 'A normal reply.', authorId: 'user1', authorName: 'User',
            authorPoints: 0, upvotes: 0, voters: [], createdAt: serverTimestamp(),
        }, extra || {});
        await expect('reply with upvotes 0 and empty voters is allowed', () => setDoc(doc(user, 'forum_replies', 'ok1'), reply()), true);
        await expect('reply with a text upvotes value is rejected', () => setDoc(doc(user, 'forum_replies', 'bad1'), reply({ upvotes: '<b>1</b>' })), false);
        await expect('reply with upvotes above 0 is rejected', () => setDoc(doc(user, 'forum_replies', 'bad2'), reply({ upvotes: 3 })), false);
        await expect('reply with a non-empty voters list is rejected', () => setDoc(doc(user, 'forum_replies', 'bad3'), reply({ voters: ['user1'] })), false);
        await expect('reply vote by another user still works', () => updateDoc(doc(admin, 'forum_replies', 'ok1'), { upvotes: 1, voters: ['admin1'] }), true);

        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'forum_replies', 'mine1'), reply());
        });
        await expect('author cannot rewrite upvotes on their own reply', () => updateDoc(doc(user, 'forum_replies', 'mine1'), { upvotes: '<b>9</b>' }), false);
        await expect('author cannot rewrite voters on their own reply', () => updateDoc(doc(user, 'forum_replies', 'mine1'), { voters: ['user1'] }), false);
        await expect('author cannot edit body and upvotes together', () => updateDoc(doc(user, 'forum_replies', 'mine1'), { body: 'Edited reply.', upvotes: 5 }), false);
    } finally {
        await env.cleanup();
    }
    console.log(failed ? failed + ' failed' : 'all passed');
    process.exit(failed > 0 ? 1 : 0);
})().catch(function (e) {
    console.error(e);
    process.exit(1);
});
