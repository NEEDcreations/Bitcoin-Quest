#!/usr/bin/env node
'use strict';
// Read-only pre-ship check: faction_chat_meta/preview must not exist on the
// live project. Reads one document and writes nothing.
// Usage: node tests/check-faction-preview-absent.js [--project bitcoin-education-archive]
// Credentials come from GOOGLE_APPLICATION_CREDENTIALS (never printed).
// Exit 0: absent. Exit 1: present. Exit 2: could not check.
const path = require('path');

const LIVE = 'bitcoin-education-archive';
const i = process.argv.indexOf('--project');
const projectId = i !== -1 ? String(process.argv[i + 1] || '') : LIVE;
if (projectId !== LIVE) {
    console.error('This check is for the live project ' + LIVE + ' only.');
    process.exit(2);
}

async function main() {
    let admin;
    try { admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin')); }
    catch (e) { console.error('firebase-admin not installed in functions/.'); process.exit(2); }
    try {
        const app = admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: projectId }, 'preview-check');
        const snap = await app.firestore().collection('faction_chat_meta').doc('preview').get();
        await app.delete();
        if (snap.exists) {
            console.log('FAIL: faction_chat_meta/preview exists on ' + projectId + '. Remove it before shipping faction chat rules.');
            process.exit(1);
        }
        console.log('OK: faction_chat_meta/preview does not exist on ' + projectId + '.');
        process.exit(0);
    } catch (e) {
        console.error('Could not check faction_chat_meta/preview: ' + String(e && e.code ? e.code : 'error'));
        process.exit(2);
    }
}
main();
