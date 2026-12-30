#!/usr/bin/env node
// Seed phrase guard: a locked account (account_locks/{uid}) cannot post in
// global chat, edit a chat message, or send DMs; nobody can write or clear a
// lock from the client; the owner can read their own lock and no one else's.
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
        '--project', 'demo-seed-lock',
        'node tests/rules/seed-lock-rules.js',
    ], {
        cwd: root,
        stdio: 'inherit',
        env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

const fs = require('fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, serverTimestamp } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
const parts = emu.split(':');

(async function main() {
    let failed = 0;
    const env = await initializeTestEnvironment({
        projectId: 'demo-seed-lock',
        firestore: { rules: rules, host: parts[0], port: Number(parts[1] || 8085) },
    });
    async function expect(name, run, shouldAllow) {
        try {
            if (shouldAllow) await assertSucceeds(run());
            else await assertFails(run());
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ✓');
        } catch (e) {
            failed++;
            console.log((shouldAllow ? 'ALLOW' : 'DENY ') + '  ' + name + '  ✗ ' + (e.message || e));
        }
    }
    const pw = { firebase: { sign_in_provider: 'password' } };
    const convoId = 'aliceuid_bobuid1'; // sorted pair: aliceuid < bobuid1
    try {
        await env.clearFirestore();
        await env.withSecurityRulesDisabled(async function (ctx) {
            const db = ctx.firestore();
            await setDoc(doc(db, 'users', 'aliceuid'), { username: 'alice' });
            await setDoc(doc(db, 'users', 'bobuid1'), { username: 'bobby' });
            await setDoc(doc(db, 'users', 'carouid'), { username: 'carol' });
            await setDoc(doc(db, 'dm_conversations', convoId), { participants: ['aliceuid', 'bobuid1'] });
            await setDoc(doc(db, 'dm_conversations', 'aliceuid_daveuid1'), { participants: ['aliceuid', 'daveuid1'], lastMessage: 'yo', lastSenderUid: 'daveuid1' });
            await setDoc(doc(db, 'global_chat', 'bobmsg01xxxxxxxxxxxx'), { uid: 'bobuid1', name: 'bobby', text: 'hi', ts: 1 });
            await setDoc(doc(db, 'global_chat', 'alicemsg1xxxxxxxxxxx'), { uid: 'aliceuid', name: 'alice', text: 'hello', ts: 1 });
            await setDoc(doc(db, 'global_chat', 'alicemsg2xxxxxxxxxxx'), { uid: 'aliceuid', name: 'alice', text: '[blocked: possible seed phrase]', ts: 1, seedBlocked: true });
            await setDoc(doc(db, 'account_locks', 'bobuid1'), { locked: true, reason: 'seed_phrase', lockedBy: 'system' });
        });
        const alice = env.authenticatedContext('aliceuid', pw).firestore();
        const bob = env.authenticatedContext('bobuid1', pw).firestore();
        const carol = env.authenticatedContext('carouid', pw).firestore();
        function chat(db, id, uid, name) {
            return setDoc(doc(db, 'global_chat', id), { uid: uid, name: name, text: 'gm', ts: serverTimestamp(), isNachoAuto: false });
        }
        await expect('unlocked user posts in global chat', function () { return chat(alice, 'a1aaaaaaaaaaaaaaaaaa', 'aliceuid', 'alice'); }, true);
        await expect('locked user posts in global chat', function () { return chat(bob, 'b1bbbbbbbbbbbbbbbbbb', 'bobuid1', 'bobby'); }, false);
        await expect('locked user edits own chat message', function () {
            return updateDoc(doc(bob, 'global_chat', 'bobmsg01xxxxxxxxxxxx'), { text: 'edited', editCount: 1, edited: true });
        }, false);
        await expect('unlocked user edits own chat message', function () {
            return updateDoc(doc(alice, 'global_chat', 'alicemsg1xxxxxxxxxxx'), { text: 'edited', editCount: 1, edited: true });
        }, true);
        await expect('owner cannot edit a message the server hid', function () {
            return updateDoc(doc(alice, 'global_chat', 'alicemsg2xxxxxxxxxxx'), { text: 'put it back', editCount: 1, edited: true });
        }, false);
        await expect('unlocked user sends a DM', function () {
            return setDoc(doc(alice, 'dm_conversations', convoId, 'messages', 'm1'), { senderUid: 'aliceuid', text: 'hey', createdAt: serverTimestamp() });
        }, true);
        await expect('locked user sends a DM', function () {
            return setDoc(doc(bob, 'dm_conversations', convoId, 'messages', 'm2'), { senderUid: 'bobuid1', text: 'hey', createdAt: serverTimestamp() });
        }, false);
        await expect('locked user rewrites the DM preview', function () {
            return updateDoc(doc(bob, 'dm_conversations', convoId), { lastMessage: 'x' });
        }, false);
        await expect('unlocked user updates the DM preview naming themselves', function () {
            return updateDoc(doc(alice, 'dm_conversations', convoId), { lastMessage: 'x', lastSenderUid: 'aliceuid' });
        }, true);
        // #452 N3: the preview can never name the other person as its writer.
        await expect('participant writes the DM preview naming the other person', function () {
            return updateDoc(doc(alice, 'dm_conversations', convoId), { lastMessage: 'y', lastSenderUid: 'bobuid1' });
        }, false);
        await expect('participant changes the preview while it still names the other person', function () {
            return updateDoc(doc(alice, 'dm_conversations', 'aliceuid_daveuid1'), { lastMessage: 'z' });
        }, false);
        await expect('participant re-points lastSenderUid only', function () {
            return updateDoc(doc(alice, 'dm_conversations', convoId), { lastSenderUid: 'bobuid1' });
        }, false);
        await expect('participant updates an unread counter only (no preview change)', function () {
            return updateDoc(doc(alice, 'dm_conversations', convoId), { unread_bobuid1: 1 });
        }, true);
        await expect('new DM whose preview names the other person', function () {
            return setDoc(doc(alice, 'dm_conversations', 'aliceuid_carouid'), { participants: ['aliceuid', 'carouid'], lastMessage: 'hi', lastSenderUid: 'carouid' });
        }, false);
        await expect('new DM whose preview names the creator', function () {
            return setDoc(doc(alice, 'dm_conversations', 'aliceuid_carouid'), { participants: ['aliceuid', 'carouid'], lastMessage: 'hi', lastSenderUid: 'aliceuid' });
        }, true);
        // #452 N6: DM message time is the server's.
        await expect('DM message with a backdated createdAt', function () {
            return setDoc(doc(alice, 'dm_conversations', convoId, 'messages', 'm5'), { senderUid: 'aliceuid', text: 'hey', createdAt: new Date(Date.now() - 3600 * 1000) });
        }, false);
        // #452 e4: a locked account cannot delete its messages; a hidden message stays for admins.
        await expect('locked user deletes own chat message', function () {
            return deleteDoc(doc(bob, 'global_chat', 'bobmsg01xxxxxxxxxxxx'));
        }, false);
        await expect('owner deletes a message the server hid', function () {
            return deleteDoc(doc(alice, 'global_chat', 'alicemsg2xxxxxxxxxxx'));
        }, false);
        await expect('unlocked user deletes own chat message', function () {
            return deleteDoc(doc(alice, 'global_chat', 'alicemsg1xxxxxxxxxxx'));
        }, true);
        await expect('locked user starts a new DM', function () {
            return setDoc(doc(bob, 'dm_conversations', 'bobuid1_carouid'), { participants: ['bobuid1', 'carouid'] });
        }, false);
        await expect('locked user reads own lock', function () { return getDoc(doc(bob, 'account_locks', 'bobuid1')); }, true);
        await expect('user reads someone else\'s lock', function () { return getDoc(doc(carol, 'account_locks', 'bobuid1')); }, false);
        await expect('locked user deletes own lock', function () { return deleteDoc(doc(bob, 'account_locks', 'bobuid1')); }, false);
        await expect('locked user clears own lock flag', function () {
            return setDoc(doc(bob, 'account_locks', 'bobuid1'), { locked: false });
        }, false);
        await expect('user writes a lock on someone else', function () {
            return setDoc(doc(carol, 'account_locks', 'aliceuid'), { locked: true });
        }, false);
        await expect('locked user sets a first Lightning address (update)', function () {
            return updateDoc(doc(bob, 'users', 'bobuid1'), { lightningAddress: 'bob@example.com' });
        }, false);
        await expect('unlocked user sets a first Lightning address (update)', function () {
            return updateDoc(doc(alice, 'users', 'aliceuid'), { lightningAddress: 'alice@example.com' });
        }, true);
        await expect('locked user creates own user doc with a Lightning address', function () {
            return setDoc(doc(bob, 'users', 'bobuid1'), { username: 'bobby', lightningAddress: 'bob@example.com' });
        }, false);
        await expect('DM message with an extra text field', function () {
            return setDoc(doc(alice, 'dm_conversations', convoId, 'messages', 'm3'), { senderUid: 'aliceuid', text: 'hey', createdAt: serverTimestamp(), note: 'extra' });
        }, false);
        await expect('DM image message with the known fields', function () {
            return setDoc(doc(alice, 'dm_conversations', convoId, 'messages', 'm4'), { senderUid: 'aliceuid', senderName: 'alice', text: '', imageUrl: 'https://firebasestorage.googleapis.com/v0/b/bitcoin-education-archive.firebasestorage.app/o/dm-images%2Faliceuid%2Fx.png?alt=media&token=abc', createdAt: serverTimestamp() });
        }, true);
        await env.withSecurityRulesDisabled(async function (ctx) {
            await setDoc(doc(ctx.firestore(), 'account_locks', 'carouid'), { locked: false });
        });
        await expect('a lock doc with locked:false does not block chat (same test as the callable gate)', function () {
            return chat(carol, 'c1cccccccccccccccccc', 'carouid', 'carol');
        }, true);
        await expect('locked user clears the server sats flags', function () {
            return updateDoc(doc(bob, 'users', 'bobuid1'), { satsDisabled: false, withdrawals_disabled: false });
        }, false);
        const forumPost = { title: 'A valid forum title', authorId: 'aliceuid', authorName: 'alice', createdAt: serverTimestamp() };
        await expect('unlocked user creates a forum post', function () {
            return setDoc(doc(alice, 'forum_posts', 'postalice1xxxxxxxxxx'), forumPost);
        }, true);
        await expect('locked user creates a forum post', function () {
            return setDoc(doc(bob, 'forum_posts', 'postbob001xxxxxxxxxx'), Object.assign({}, forumPost, { authorId: 'bobuid1', authorName: 'bobby' }));
        }, false);
        const reply = { postId: 'postalice1', body: 'A reply body', authorId: 'aliceuid', authorName: 'alice', createdAt: serverTimestamp() };
        await expect('unlocked user creates a forum reply', function () {
            return setDoc(doc(alice, 'forum_replies', 'replyalicexxxxxxxxxx'), reply);
        }, true);
        await expect('locked user creates a forum reply', function () {
            return setDoc(doc(bob, 'forum_replies', 'replybob01xxxxxxxxxx'), Object.assign({}, reply, { authorId: 'bobuid1', authorName: 'bobby' }));
        }, false);
        const listingId = 'abcdEFGHijklMNOPqrst';
        function listing(uid, name) {
            return {
                title: 'A book', description: 'nice', priceSats: 100, category: 'books', condition: 'good',
                imageUrl: null, lightningAddress: null, shipping: false, localPickup: false,
                sellerUid: uid, sellerName: name, sellerRank: '', status: 'active', views: 0, saves: 0,
                createdAt: serverTimestamp(),
            };
        }
        await expect('unlocked user creates a marketplace listing', function () {
            return setDoc(doc(alice, 'marketplace', listingId), listing('aliceuid', 'alice'));
        }, true);
        await expect('locked user creates a marketplace listing', function () {
            return setDoc(doc(bob, 'marketplace', 'bbbbbbbbbbbbbbbbbbbb'), listing('bobuid1', 'bobby'));
        }, false);
        const carolListing = 'cccccccccccccccccccc';
        await expect('unlocked seller creates a listing a buyer can message', function () {
            return setDoc(doc(carol, 'marketplace', carolListing), listing('carouid', 'carol'));
        }, true);
        await expect('buyer messages the listing seller', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmalice01'), {
                buyerUid: 'aliceuid', sellerUid: 'carouid', listingId: carolListing, message: 'hello',
                buyerName: 'alice', read: false, createdAt: serverTimestamp(),
            });
        }, true);
        await expect('locked user sends a marketplace message', function () {
            return setDoc(doc(bob, 'marketplace_messages', 'mmbob0001'), { buyerUid: 'bobuid1', sellerUid: 'carouid', listingId: carolListing, message: 'hello' });
        }, false);
        const anon = env.authenticatedContext('anonuid1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
        await expect('anonymous sign-in cannot send a marketplace message', function () {
            return setDoc(doc(anon, 'marketplace_messages', 'mmanon001'), { buyerUid: 'anonuid1', sellerUid: 'carouid', listingId: carolListing, message: 'hello' });
        }, false);
        await expect('marketplace message cannot name a different seller', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmspoof01'), { buyerUid: 'aliceuid', sellerUid: 'bobuid1', listingId: carolListing, message: 'hello' });
        }, false);
        await expect('marketplace message requires a real listing', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmmissing'), { buyerUid: 'aliceuid', sellerUid: 'carouid', listingId: 'zzzzzzzzzzzzzzzzzzzz', message: 'hello' });
        }, false);
        await expect('buyer cannot message their own listing', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmself001'), { buyerUid: 'aliceuid', sellerUid: 'aliceuid', listingId: listingId, message: 'hello' });
        }, false);
        await expect('marketplace message rejects an extra field', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmextra01'), { buyerUid: 'aliceuid', sellerUid: 'carouid', listingId: carolListing, message: 'hello', seedBlocked: true });
        }, false);
        await expect('marketplace message rejects an oversized body', function () {
            return setDoc(doc(alice, 'marketplace_messages', 'mmlong001'), { buyerUid: 'aliceuid', sellerUid: 'carouid', listingId: carolListing, message: 'x'.repeat(1001) });
        }, false);
        await expect('forum post rejects a client seed flag', function () {
            return setDoc(doc(alice, 'forum_posts', 'postseed01xxxxxxxxxx'), Object.assign({}, forumPost, { seedBlocked: true }));
        }, false);
        await expect('forum post rejects an oversized author name', function () {
            return setDoc(doc(alice, 'forum_posts', 'postname01xxxxxxxxxx'), Object.assign({}, forumPost, { authorName: 'a'.repeat(41) }));
        }, false);
        await expect('forum reply rejects a client seed flag', function () {
            return setDoc(doc(alice, 'forum_replies', 'replyseed1xxxxxxxxxx'), Object.assign({}, reply, { seedBlocked: true }));
        }, false);
        await expect('forum author cannot set seedBlocked on update', function () {
            return updateDoc(doc(alice, 'forum_posts', 'postalice1xxxxxxxxxx'), { seedBlocked: true });
        }, false);
        await expect('forum author edits title and body', function () {
            return updateDoc(doc(alice, 'forum_posts', 'postalice1xxxxxxxxxx'), {
                title: 'A revised forum title', body: 'Edited body.', edited: true, editedAt: serverTimestamp(),
            });
        }, true);
        await expect('forum author cannot add an extra key', function () {
            return updateDoc(doc(alice, 'forum_posts', 'postalice1xxxxxxxxxx'), { parentAuthorName: 'not a field' });
        }, false);
        await expect('forum reply author edits the body', function () {
            return updateDoc(doc(alice, 'forum_replies', 'replyalicexxxxxxxxxx'), { body: 'An edited reply body.', edited: true, editedAt: serverTimestamp() });
        }, true);
        await expect('forum reply author cannot add parentAuthorName', function () {
            return updateDoc(doc(alice, 'forum_replies', 'replyalicexxxxxxxxxx'), { parentAuthorName: 'pasted words' });
        }, false);
        await expect('someone else can upvote a forum post', function () {
            return updateDoc(doc(carol, 'forum_posts', 'postalice1xxxxxxxxxx'), { upvotes: 1, voters: ['carouid'] });
        }, true);
        const admin = env.authenticatedContext('adminuid', { admin: true, firebase: { sign_in_provider: 'password' } }).firestore();
        await expect('admin can hide a forum post', function () {
            return updateDoc(doc(admin, 'forum_posts', 'postalice1xxxxxxxxxx'), { hidden: true });
        }, true);
        function notice(sender) {
            return {
                recipientId: 'carouid', senderId: sender, senderName: 'x', type: 'mention',
                message: 'hello there', targetType: null, targetId: null,
                read: false, createdAt: serverTimestamp(),
            };
        }
        await expect('unlocked user creates a notification', function () {
            return setDoc(doc(alice, 'notifications', 'noticalice'), notice('aliceuid'));
        }, true);
        await expect('locked user creates a notification', function () {
            return setDoc(doc(bob, 'notifications', 'noticbob01'), notice('bobuid1'));
        }, false);
        await expect('unlocked user sets a bio', function () {
            return updateDoc(doc(alice, 'users', 'aliceuid'), { bio: 'learning bitcoin' });
        }, true);
        await expect('locked user sets a bio', function () {
            return updateDoc(doc(bob, 'users', 'bobuid1'), { bio: 'should not save' });
        }, false);
        await expect('locked user sets an artist bio', function () {
            return updateDoc(doc(bob, 'users', 'bobuid1'), { artistProfile: { bio: 'should not save' } });
        }, false);
        await expect('unlocked user sets an artist bio', function () {
            return updateDoc(doc(alice, 'users', 'aliceuid'), { artistProfile: { bio: 'plays guitar', stageName: 'Ada' } });
        }, true);
    } finally {
        await env.cleanup();
    }
    console.log(failed ? ('\n' + failed + ' rule check(s) failed') : '\nall seed lock rule checks passed');
    process.exit(failed ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
