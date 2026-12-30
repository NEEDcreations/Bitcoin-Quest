#!/usr/bin/env node
// Buddy pool and match writes now go through the server. Clients may read
// and leave only their own pool entry.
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
        await env.withSecurityRulesDisabled(async function (ctx) {
            await setDoc(doc(ctx.firestore(), 'buddy_pool', TEACHER), {
                uid: TEACHER,
                username: 'TeacherOne',
                level: 'advanced',
                goal: 'teach',
                intro: 'Happy to help',
                tz: 'UTC',
                joinedAt: new Date(),
            });
        });

        const teacherDb = env.authenticatedContext(TEACHER, {
            firebase: { sign_in_provider: 'password' },
        }).firestore();
        const learnerDb = env.authenticatedContext(LEARNER, {
            firebase: { sign_in_provider: 'password' },
        }).firestore();

        await expect('client cannot create a pool entry', function () {
            return setDoc(doc(teacherDb, 'buddy_pool', TEACHER), {
                uid: TEACHER,
                username: 'TeacherOne',
                level: 'advanced',
                goal: 'teach',
                intro: 'Happy to help',
                tz: 'UTC',
                joinedAt: serverTimestamp(),
            });
        }, false);

        await expect('owner can read their own pool entry', function () {
            return getDoc(doc(teacherDb, 'buddy_pool', TEACHER));
        }, true);

        await expect('another player cannot read that pool entry', function () {
            return getDoc(doc(learnerDb, 'buddy_pool', TEACHER));
        }, false);

        await expect('another player cannot delete that pool entry', function () {
            return deleteDoc(doc(learnerDb, 'buddy_pool', TEACHER));
        }, false);

        await expect('owner can leave the pool', function () {
            return deleteDoc(doc(teacherDb, 'buddy_pool', TEACHER));
        }, true);

        const convoId = matchId(LEARNER, TEACHER);
        await expect('client cannot create a match record', function () {
            return setDoc(doc(learnerDb, 'buddy_matches', convoId), {
                user1: { uid: LEARNER, username: 'LearnerOne', level: 'beginner', goal: 'learn', intro: '' },
                user2: { uid: TEACHER, username: 'TeacherOne', level: 'advanced', goal: 'teach', intro: 'Happy to help' },
                matchedAt: serverTimestamp(),
                tz1: 'UTC',
                tz2: 'UTC',
            });
        }, false);

        await env.withSecurityRulesDisabled(async function (ctx) {
            await setDoc(doc(ctx.firestore(), 'buddy_matches', convoId), {
                user1: { uid: LEARNER, username: 'LearnerOne', level: 'beginner', goal: 'learn', intro: '' },
                user2: { uid: TEACHER, username: 'TeacherOne', level: 'advanced', goal: 'teach', intro: '' },
                matchedAt: new Date(),
                tz1: 'UTC',
                tz2: 'UTC',
            });
        });

        await expect('a matched player can end the match', function () {
            return deleteDoc(doc(learnerDb, 'buddy_matches', convoId));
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
