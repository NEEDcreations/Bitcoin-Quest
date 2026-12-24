#!/usr/bin/env node
'use strict';
// Firestore rules proof for Faction Chats. Every faction chat and leadership
// doc is server-write only; reads follow the faction on the reader's profile
// right now (admins read all), behind the Jan 3 gate or the staging preview flag.
// Modules come from tests/rules (cd tests/rules && npm ci). Without them, or
// without the firebase CLI, this prints "skipped (no emulator)" and exits 0.
// The emulator runs on its own ports (default Firestore 8396, hub 4396,
// logging 4596; override with FACTION_CHAT_RULES_PORT), never the shared 8085.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const rulesDir = path.join(__dirname, 'rules');
const rulesModules = path.join(rulesDir, 'node_modules');

function skip() { console.log('skipped (no emulator)'); process.exit(0); }
function hasModule(name) {
    try { require.resolve(name, { paths: [rulesDir] }); return true; } catch (e) { return false; }
}
function firebaseCli() {
    const c = [];
    if (process.env.FIREBASE_BIN) c.push(process.env.FIREBASE_BIN);
    c.push(path.join(rulesModules, '.bin', 'firebase'));
    for (let i = 0; i < c.length; i++) if (c[i] && fs.existsSync(c[i])) return c[i];
    const found = spawnSync('sh', ['-c', 'command -v firebase'], { encoding: 'utf8' });
    const bin = (found.stdout || '').trim();
    return found.status === 0 && bin && fs.existsSync(bin) ? bin : '';
}

if (!hasModule('@firebase/rules-unit-testing') || !hasModule('firebase/firestore')) skip();

if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const firebase = firebaseCli();
    if (!firebase) skip();
    const port = Number(process.env.FACTION_CHAT_RULES_PORT || 8396);
    if (port === 8085) { console.error('refusing the shared port 8085'); process.exit(2); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fchat-rules-'));
    const cfg = path.join(dir, 'firebase.json');
    fs.writeFileSync(cfg, JSON.stringify({
        firestore: { rules: path.join(root, 'firestore.rules') },
        emulators: {
            firestore: { host: '127.0.0.1', port: port },
            hub: { host: '127.0.0.1', port: port - 4000 },
            logging: { host: '127.0.0.1', port: port - 3800 },
            ui: { enabled: false },
            singleProjectMode: true,
        },
    }));
    const env = Object.assign({}, process.env);
    env.NODE_PATH = env.NODE_PATH ? rulesModules + path.delimiter + env.NODE_PATH : rulesModules;
    const result = spawnSync(firebase, [
        'emulators:exec', '--config', cfg, '--only', 'firestore', '--project', 'demo-fchat-rules',
        'node ' + JSON.stringify(path.join(root, 'tests', 'test-faction-chats-rules.js')),
    ], { cwd: root, stdio: 'inherit', env: env });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    process.exit(result.status == null ? 1 : result.status);
}

module.paths.unshift(rulesModules);
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, addDoc, collection, query, where, orderBy, limit } = require('firebase/firestore');

const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
let failed = 0;
let passed = 0;
function check(name, fn) {
    return Promise.resolve().then(fn).then(function () { passed++; console.log('  ok  ' + name); },
        function (err) { failed++; console.log('  FAIL ' + name + ': ' + (err && err.message ? err.message : err)); });
}

async function main() {
    const host = String(process.env.FIRESTORE_EMULATOR_HOST).split(':');
    const env = await initializeTestEnvironment({
        projectId: 'demo-fchat-rules',
        firestore: { rules: rules, host: host[0], port: Number(host[1]) },
    });
    // Default contexts carry the staging project as the token audience, so the
    // preview flag applies to them. Live-audience contexts are made below.
    function as(uid, extra) {
        return env.authenticatedContext(uid, Object.assign({ aud: 'bitcoin-quest-staging', firebase: { sign_in_provider: 'google.com' } }, extra || {})).firestore();
    }
    function asLive(uid, extra) {
        return env.authenticatedContext(uid, Object.assign({ aud: 'bitcoin-education-archive', firebase: { sign_in_provider: 'google.com' } }, extra || {})).firestore();
    }
    const HB = 'cyber_hornets';
    const BG = 'honey_badgers';
    async function seed(withPreview) {
        await env.clearFirestore();
        await env.withSecurityRulesDisabled(async function (ctx) {
            const d = ctx.firestore();
            const put = function (p, v) { return setDoc(doc(d, p), v); };
            await put('users/hLead', { faction: HB, username: 'HLead' });
            await put('users/hOff', { faction: HB, username: 'HOff' });
            await put('users/hMem', { faction: HB, username: 'HMem' });
            await put('users/bMem', { faction: BG, username: 'BMem' });
            await put('users/drift', { username: 'Drift' });
            await put('faction_chats/' + HB, { pin: { msgId: 'h1', text: 'pinned', name: 'HLead', atMs: 1 } });
            await put('faction_chats/' + BG, { pin: null });
            await put('faction_chats/' + HB + '/messages/h1', { uid: 'hMem', name: 'HMem', text: 'buzz', role: 'member', ts: new Date(), atMs: 1, reactions: {} });
            await put('faction_chats/' + BG + '/messages/b1', { uid: 'bMem', name: 'BMem', text: 'dig', role: 'member', ts: new Date(), atMs: 1, reactions: {} });
            await put('faction_leadership/' + HB + '__2027-01', { faction: HB, month: '2027-01', leaderUid: 'hLead', leaderName: 'HLead', officerUids: ['hOff'], officers: [{ uid: 'hOff', name: 'HOff' }], validFromMs: 0, validUntilMs: 9e15 });
            await put('faction_leadership/' + BG + '__2027-01', { faction: BG, month: '2027-01', leaderUid: 'bMem', leaderName: 'BMem', officerUids: [], officers: [], validFromMs: 0, validUntilMs: 9e15 });
            await put('global_chat/g1', { uid: 'hMem', name: 'HMem', text: 'global hello', ts: new Date() });
            if (withPreview) await put('faction_chat_meta/preview', { enabled: true, project: 'bitcoin-quest-staging' });
        });
    }
    const hLead = as('hLead');
    const hOff = as('hOff');
    const hMem = as('hMem');
    const bMem = as('bMem');
    const drift = as('drift');
    const adminDb = as('root', { admin: true });
    const anon = env.authenticatedContext('hAnon', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
    const nobody = env.unauthenticatedContext().firestore();
    const hMsgs = function (db) { return query(collection(db, 'faction_chats/' + HB + '/messages'), orderBy('ts', 'desc'), limit(60)); };
    const bMsgs = function (db) { return query(collection(db, 'faction_chats/' + BG + '/messages'), orderBy('ts', 'desc'), limit(60)); };
    const live = Date.now() >= Date.UTC(2027, 0, 3, 5, 0, 0);

    // ---- Before Jan 3 with no preview flag (the live project) ----
    await seed(false);
    if (!live) {
        await check('pre-launch live: players cannot read their own faction chat, pin or leadership', async function () {
            await assertFails(getDocs(hMsgs(hMem)));
            await assertFails(getDoc(doc(hMem, 'faction_chats/' + HB)));
            await assertFails(getDoc(doc(hLead, 'faction_leadership/' + HB + '__2027-01')));
        });
    }
    await check('admins read both faction chats and leadership any time', async function () {
        await assertSucceeds(getDocs(hMsgs(adminDb)));
        await assertSucceeds(getDocs(bMsgs(adminDb)));
        await assertSucceeds(getDoc(doc(adminDb, 'faction_chats/' + BG)));
        await assertSucceeds(getDoc(doc(adminDb, 'faction_leadership/' + HB + '__2027-01')));
    });

    // ---- Staging preview flag on (or after launch) ----
    await seed(true);
    await check('a Hornet reads Hornet chat, pin and leadership', async function () {
        await assertSucceeds(getDocs(hMsgs(hMem)));
        await assertSucceeds(getDoc(doc(hMem, 'faction_chats/' + HB + '/messages/h1')));
        await assertSucceeds(getDoc(doc(hMem, 'faction_chats/' + HB)));
        await assertSucceeds(getDoc(doc(hMem, 'faction_leadership/' + HB + '__2027-01')));
    });
    await check('cross-faction: a Hornet cannot read Badger chat, pin or leadership', async function () {
        await assertFails(getDocs(bMsgs(hMem)));
        await assertFails(getDoc(doc(hLead, 'faction_chats/' + BG + '/messages/b1')));
        await assertFails(getDoc(doc(hOff, 'faction_chats/' + BG)));
        await assertFails(getDoc(doc(hLead, 'faction_leadership/' + BG + '__2027-01')));
    });
    await check('cross-faction: a Badger cannot read Hornet chat', async function () {
        await assertSucceeds(getDocs(bMsgs(bMem)));
        await assertFails(getDocs(hMsgs(bMem)));
        await assertFails(getDoc(doc(bMem, 'faction_chats/' + HB + '/messages/h1')));
    });
    await check('no faction, anonymous and signed-out cannot read any faction chat', async function () {
        await assertFails(getDocs(hMsgs(drift)));
        await assertFails(getDocs(bMsgs(drift)));
        await assertFails(getDocs(hMsgs(anon)));
        await assertFails(getDocs(hMsgs(nobody)));
        await assertFails(getDoc(doc(nobody, 'faction_chats/' + HB)));
    });
    await check('an unfiltered collection-group read of all messages is denied', function () {
        return assertFails(getDocs(collection(hMem, 'faction_chats')));
    });
    await check('clients cannot post, edit, react, delete or pin (server callable only)', async function () {
        await assertFails(addDoc(collection(hMem, 'faction_chats/' + HB + '/messages'), { uid: 'hMem', name: 'HMem', text: 'hi', ts: new Date() }));
        await assertFails(setDoc(doc(hLead, 'faction_chats/' + HB + '/messages/h2'), { uid: 'hLead', text: 'https://evil.example' }));
        await assertFails(updateDoc(doc(hMem, 'faction_chats/' + HB + '/messages/h1'), { reactions: { x: ['hMem'] } }));
        await assertFails(updateDoc(doc(hMem, 'faction_chats/' + HB + '/messages/h1'), { text: 'edited' }));
        await assertFails(deleteDoc(doc(hMem, 'faction_chats/' + HB + '/messages/h1')));
        await assertFails(deleteDoc(doc(hLead, 'faction_chats/' + HB + '/messages/h1')));
        await assertFails(deleteDoc(doc(hOff, 'faction_chats/' + HB + '/messages/h1')));
        await assertFails(setDoc(doc(hLead, 'faction_chats/' + HB), { pin: { msgId: 'h1', text: 'x' } }));
        await assertFails(updateDoc(doc(hOff, 'faction_chats/' + HB), { pin: null }));
    });
    await check('no client self-promotion: leadership docs are server-write only (even for the Leader)', async function () {
        await assertFails(setDoc(doc(hMem, 'faction_leadership/' + HB + '__2027-02'), { faction: HB, month: '2027-02', leaderUid: 'hMem' }));
        await assertFails(updateDoc(doc(hLead, 'faction_leadership/' + HB + '__2027-01'), { officerUids: ['hOff', 'hMem'] }));
        await assertFails(updateDoc(doc(hOff, 'faction_leadership/' + HB + '__2027-01'), { leaderUid: 'hOff' }));
        await assertFails(deleteDoc(doc(hLead, 'faction_leadership/' + HB + '__2027-01')));
    });
    await check('nobody can read or write the preview flag from a client', async function () {
        await assertFails(getDoc(doc(hMem, 'faction_chat_meta/preview')));
        await assertFails(setDoc(doc(hMem, 'faction_chat_meta/preview'), { enabled: true }));
        await assertFails(setDoc(doc(bMem, 'faction_chat_meta/other'), { enabled: true }));
    });
    await check('faction Leader and Officers get zero moderation in Global Chat', async function () {
        await assertFails(deleteDoc(doc(hLead, 'global_chat/g1')));
        await assertFails(deleteDoc(doc(hOff, 'global_chat/g1')));
        await assertFails(setDoc(doc(hLead, 'global_chat_meta/pinned'), { msgId: 'g1', text: 'global hello' }));
        await assertSucceeds(deleteDoc(doc(adminDb, 'global_chat/g1')));
    });
    await check('a player cannot plant a faction on their profile to read the other chat', function () {
        return assertFails(updateDoc(doc(hMem, 'users/hMem'), { faction: BG }));
    });
    await check('faction switch: the old chat is lost on the next read', async function () {
        await env.withSecurityRulesDisabled(async function (ctx) { await setDoc(doc(ctx.firestore(), 'users/hMem'), { faction: BG, username: 'HMem' }); });
        await assertFails(getDocs(hMsgs(hMem)));
        await assertFails(getDoc(doc(hMem, 'faction_leadership/' + HB + '__2027-01')));
        await assertSucceeds(getDocs(bMsgs(hMem)));
    });
    // ---- Preview flag is bound to the staging project ----
    await seed(true);
    if (!live) {
        await check('preview flag on, live-project token: players still cannot read faction chats, pins or leadership', async function () {
            const lh = asLive('hLead');
            const lm = asLive('hMem');
            const lb = asLive('bMem');
            await assertFails(getDocs(hMsgs(lm)));
            await assertFails(getDoc(doc(lm, 'faction_chats/' + HB + '/messages/h1')));
            await assertFails(getDoc(doc(lh, 'faction_chats/' + HB)));
            await assertFails(getDoc(doc(lh, 'faction_leadership/' + HB + '__2027-01')));
            await assertFails(getDocs(bMsgs(lb)));
        });
        await check('preview flag on, token with no audience claim: still denied', async function () {
            const nm = env.authenticatedContext('hMem', { firebase: { sign_in_provider: 'google.com' } }).firestore();
            await assertFails(getDocs(hMsgs(nm)));
        });
    }
    await check('preview flag on, staging token: member reads own faction chat only', async function () {
        await assertSucceeds(getDocs(hMsgs(hMem)));
        await assertFails(getDocs(bMsgs(hMem)));
    });
    await check('preview flag on, live-project admin token still reads', async function () {
        await assertSucceeds(getDocs(hMsgs(asLive('root', { admin: true }))));
    });
    await seed(false);
    if (!live) {
        await check('no preview flag, staging token: players cannot read before launch (date gate unchanged)', async function () {
            await assertFails(getDocs(hMsgs(hMem)));
            await assertFails(getDoc(doc(hMem, 'faction_chats/' + HB)));
            await assertFails(getDocs(bMsgs(asLive('bMem'))));
        });
    }
    await check('no preview flag: admins still read', async function () {
        await assertSucceeds(getDocs(hMsgs(adminDb)));
    });

    // ---- Deleted-message copies and monthly top lists ----
    await env.withSecurityRulesDisabled(async function (ctx) {
        const d = ctx.firestore();
        await setDoc(doc(d, 'faction_chat_deleted/' + HB + '__m1'), { faction: HB, msgId: 'm1', text: 'removed text', authorUid: 'hMem' });
        await setDoc(doc(d, 'faction_month_top/2026-M12'), { periodKey: '2026-M12', factions: {} });
    });
    await check('deleted-message copies: admins can read, nobody writes', async function () {
        await assertSucceeds(getDoc(doc(adminDb, 'faction_chat_deleted/' + HB + '__m1')));
        await assertSucceeds(getDocs(collection(adminDb, 'faction_chat_deleted')));
        await assertFails(setDoc(doc(adminDb, 'faction_chat_deleted/' + HB + '__m2'), { text: 'x' }));
        await assertFails(deleteDoc(doc(adminDb, 'faction_chat_deleted/' + HB + '__m1')));
    });
    await check('deleted-message copies: players, Leaders, Officers, anonymous and signed-out cannot read or list', async function () {
        for (const who of [hMem, hLead, hOff, bMem, anon, nobody]) {
            await assertFails(getDoc(doc(who, 'faction_chat_deleted/' + HB + '__m1')));
            await assertFails(getDocs(collection(who, 'faction_chat_deleted')));
            await assertFails(setDoc(doc(who, 'faction_chat_deleted/' + HB + '__m1'), { text: 'changed' }));
        }
    });
    await check('monthly top lists are server-only, even for admins', async function () {
        for (const who of [adminDb, hMem, hLead, nobody]) {
            await assertFails(getDoc(doc(who, 'faction_month_top/2026-M12')));
            await assertFails(setDoc(doc(who, 'faction_month_top/2026-M12'), { x: 1 }));
        }
    });

    await check('preview flag disabled: back to admin-only before launch', async function () {
        await env.withSecurityRulesDisabled(async function (ctx) { await setDoc(doc(ctx.firestore(), 'faction_chat_meta/preview'), { enabled: false }); });
        if (!live) await assertFails(getDocs(bMsgs(bMem)));
        await assertSucceeds(getDocs(bMsgs(adminDb)));
    });

    await env.cleanup();
    console.log('\nfaction chat rules: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

main().catch(function (e) { console.error(e); process.exit(1); });
