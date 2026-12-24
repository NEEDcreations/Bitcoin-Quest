#!/usr/bin/env node
// Reproduce Find a Bitcoin Buddy matching against the live Firestore rules.
// A waiting player owns buddy_pool/{their uid}. The other player then tries
// the same writes submitBuddyRequest uses today.
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..', '..');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const child = spawnSync('npx', [
        '--yes', 'firebase-tools',
        'emulators:exec',
        '--only', 'firestore',
        '--project', 'demo-buddy-pool',
        'node tests/rules/buddy-pool-match.js',
    ], {
        cwd: root,
        stdio: 'inherit',
        env: Object.assign({}, process.env, { CI: 'true' }),
    });
    process.exit(child.status == null ? 1 : child.status);
}

const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, deleteDoc, getDoc, serverTimestamp } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const emu = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
const parts = emu.split(':');

const TEACHER = 'teacherWait1';
const LEARNER = 'learnerAsk01';

function matchId(a, b) {
    return a < b ? a + '_' + b : b + '_' + a;
}

(async function main() {
    let failed = 0;
    const env = await initializeTestEnvironment({
        projectId: 'demo-buddy-pool',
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

    try {
        await env.clearFirestore();

        const teacherDb = env.authenticatedContext(TEACHER, {
            firebase: { sign_in_provider: 'password' },
        }).firestore();
        const learnerDb = env.authenticatedContext(LEARNER, {
            firebase: { sign_in_provider: 'password' },
        }).firestore();

        await expect('teacher can write their own pool entry', function () {
            return setDoc(doc(teacherDb, 'buddy_pool', TEACHER), {
                uid: TEACHER,
                username: 'TeacherOne',
                level: 'advanced',
                goal: 'teach',
                intro: 'Happy to help',
                tz: 'UTC',
                joinedAt: serverTimestamp(),
            });
        }, true);

        await expect('learner can read the waiting teacher', function () {
            return getDoc(doc(learnerDb, 'buddy_pool', TEACHER));
        }, true);

        // submitBuddyRequest deletes the matched player's pool doc from the browser.
        await expect('learner cannot delete the waiting teacher pool entry', function () {
            return deleteDoc(doc(learnerDb, 'buddy_pool', TEACHER));
        }, false);

        const stillWaiting = await getDoc(doc(learnerDb, 'buddy_pool', TEACHER));
        if (!stillWaiting.exists()) {
            failed++;
            console.log('DENY   waiting teacher pool entry remains after failed delete  ✗');
        } else {
            console.log('DENY   waiting teacher pool entry remains after failed delete  ✓');
        }

        await expect('teacher can delete their own pool entry', function () {
            return deleteDoc(doc(teacherDb, 'buddy_pool', TEACHER));
        }, true);

        await expect('teacher can join the pool again', function () {
            return setDoc(doc(teacherDb, 'buddy_pool', TEACHER), {
                uid: TEACHER,
                username: 'TeacherOne',
                level: 'advanced',
                goal: 'teach',
                intro: 'Happy to help',
                tz: 'UTC',
                joinedAt: serverTimestamp(),
            });
        }, true);

        const convoId = matchId(LEARNER, TEACHER);
        await expect('learner can still create the match record after a failed pool delete', function () {
            return setDoc(doc(learnerDb, 'buddy_matches', convoId), {
                user1: { uid: LEARNER, username: 'LearnerOne', level: 'beginner', goal: 'learn', intro: '' },
                user2: { uid: TEACHER, username: 'TeacherOne', level: 'advanced', goal: 'teach', intro: 'Happy to help' },
                matchedAt: serverTimestamp(),
                tz1: 'UTC',
                tz2: 'UTC',
            });
        }, true);
    } finally {
        await env.cleanup();
    }

    if (failed) {
        console.log('\n' + failed + ' failed');
        process.exit(1);
    }
    console.log('\nAll buddy pool rule checks passed');
})().catch(function (err) {
    console.error(err);
    process.exit(1);
});
