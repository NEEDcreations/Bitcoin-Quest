#!/usr/bin/env node
'use strict';
// Firestore rules proof for Guilds inside Factions. Every guild collection is
// server-write only; reads follow faction (guild cards), the seat (roster and
// chat), and the invitee/requester or guild staff (invites and requests).
// Modules come from tests/rules (cd tests/rules && npm ci). Without them, or
// without the firebase CLI, this prints "skipped (no emulator)" and exits 0.
// The emulator runs on its own ports (default Firestore 8395, hub 4395,
// logging 4595; override with GUILDS_RULES_PORT), never the shared 8085.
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
    const port = Number(process.env.GUILDS_RULES_PORT || 8395);
    if (port === 8085) { console.error('refusing the shared port 8085'); process.exit(2); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guild-rules-'));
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
        'emulators:exec', '--config', cfg, '--only', 'firestore', '--project', 'demo-guild-rules',
        'node ' + JSON.stringify(path.join(root, 'tests', 'test-guilds-rules.js')),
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
        projectId: 'demo-guild-rules',
        firestore: { rules: rules, host: host[0], port: Number(host[1]) },
    });
    // Default contexts are staging tokens, and the preview flag is on, so the
    // access checks below also run before Jan 3. Live-audience contexts and
    // the launch gate are checked separately.
    function as(uid, extra) {
        return env.authenticatedContext(uid, Object.assign({ aud: 'bitcoin-quest-staging', firebase: { sign_in_provider: 'google.com' } }, extra || {})).firestore();
    }
    function asLive(uid, extra) {
        return env.authenticatedContext(uid, Object.assign({ aud: 'bitcoin-education-archive', firebase: { sign_in_provider: 'google.com' } }, extra || {})).firestore();
    }
    const preLaunch = Date.now() < Date.UTC(2027, 0, 3, 5, 0, 0);
    await env.withSecurityRulesDisabled(async function (ctx) {
        const d = ctx.firestore();
        const put = function (p, v) { return setDoc(doc(d, p), v); };
        await put('users/alice', { faction: 'cyber_hornets', username: 'Alice' });
        await put('users/bob', { faction: 'cyber_hornets', username: 'Bob' });
        await put('users/eve', { faction: 'cyber_hornets', username: 'Eve' });
        await put('users/frank', { faction: 'cyber_hornets', username: 'Frank' });
        await put('users/carol', { faction: 'honey_badgers', username: 'Carol' });
        await put('users/dave', { faction: 'honey_badgers', username: 'Dave' });
        await put('guilds/g1', { faction: 'cyber_hornets', status: 'active', name: 'Hive Mind', symbol: 'x', description: '', memberCount: 3, officerCount: 0, leaderName: 'Alice' });
        await put('guilds/g2', { faction: 'honey_badgers', status: 'active', name: 'Den', symbol: 'x', description: '', memberCount: 1, officerCount: 0, leaderName: 'Carol' });
        await put('faction_chat_meta/preview', { enabled: true });
        await put('guild_members/alice', { guildId: 'g1', faction: 'cyber_hornets', role: 'leader' });
        await put('guild_members/eve', { guildId: 'g1', faction: 'cyber_hornets', role: 'member' });
        // Dave switched faction; his seat is stale until the trigger clears it.
        await put('guild_members/dave', { guildId: 'g1', faction: 'cyber_hornets', role: 'officer' });
        await put('guild_members/carol', { guildId: 'g2', faction: 'honey_badgers', role: 'leader' });
        await put('guilds/g1/members/alice', { uid: 'alice', name: 'Alice', role: 'leader' });
        await put('guilds/g1/members/eve', { uid: 'eve', name: 'Eve', role: 'member' });
        await put('guilds/g1/messages/m1', { uid: 'alice', name: 'Alice', role: 'leader', text: 'gm', ts: new Date(), atMs: 1 });
        await put('guild_invites/g1__bob', { guildId: 'g1', inviteeUid: 'bob', faction: 'cyber_hornets', guildName: 'Hive Mind' });
        await put('guild_requests/g1__frank', { guildId: 'g1', uid: 'frank', faction: 'cyber_hornets', name: 'Frank' });
        await put('guild_names/cyber_hornets__hivemind', { guildId: 'g1' });
        await put('rate_limits/guild_chat_alice', { windowStartMs: 1, count: 1 });
    });
    const alice = as('alice');
    const bob = as('bob');
    const eve = as('eve');
    const frank = as('frank');
    const carol = as('carol');
    const dave = as('dave');
    const adminDb = as('root', { admin: true });
    const anon = env.authenticatedContext('anon1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
    const nobody = env.unauthenticatedContext().firestore();

    // Guild cards
    await check('same-faction player reads a guild card', function () { return assertSucceeds(getDoc(doc(bob, 'guilds/g1'))); });
    await check('other faction cannot read the card', function () { return assertFails(getDoc(doc(carol, 'guilds/g1'))); });
    await check('anonymous and signed-out cannot read cards', async function () {
        await assertFails(getDoc(doc(anon, 'guilds/g1')));
        await assertFails(getDoc(doc(nobody, 'guilds/g1')));
    });
    await check('Active Guilds query for my faction succeeds', function () {
        return assertSucceeds(getDocs(query(collection(bob, 'guilds'), where('faction', '==', 'cyber_hornets'), where('status', '==', 'active'), limit(100))));
    });
    await check('Active Guilds query for the other faction is denied', function () {
        return assertFails(getDocs(query(collection(bob, 'guilds'), where('faction', '==', 'honey_badgers'), limit(100))));
    });
    await check('unfiltered guild list is denied', function () { return assertFails(getDocs(collection(bob, 'guilds'))); });
    await check('admin reads any card', function () { return assertSucceeds(getDoc(doc(adminDb, 'guilds/g2'))); });

    // Roster and chat
    await check('members read the roster and chat', async function () {
        await assertSucceeds(getDocs(collection(alice, 'guilds/g1/members')));
        await assertSucceeds(getDocs(collection(eve, 'guilds/g1/members')));
        await assertSucceeds(getDoc(doc(eve, 'guilds/g1/messages/m1')));
        await assertSucceeds(getDocs(query(collection(eve, 'guilds/g1/messages'), orderBy('ts', 'desc'), limit(50))));
    });
    await check('same-faction non-member cannot read roster or chat', async function () {
        await assertFails(getDocs(collection(bob, 'guilds/g1/members')));
        await assertFails(getDoc(doc(bob, 'guilds/g1/messages/m1')));
        await assertFails(getDocs(query(collection(bob, 'guilds/g1/messages'), orderBy('ts', 'desc'), limit(50))));
    });
    await check('other-faction leader cannot read another guild chat', function () { return assertFails(getDoc(doc(carol, 'guilds/g1/messages/m1'))); });
    await check('stale seat after a faction switch cannot read chat', async function () {
        await assertFails(getDoc(doc(dave, 'guilds/g1/messages/m1')));
        await assertFails(getDocs(collection(dave, 'guilds/g1/members')));
    });
    await check('anonymous cannot read chat', function () { return assertFails(getDoc(doc(anon, 'guilds/g1/messages/m1'))); });
    await check('admin reads chat for moderation', function () { return assertSucceeds(getDoc(doc(adminDb, 'guilds/g1/messages/m1'))); });

    // Seats
    await check('player reads only their own seat', async function () {
        await assertSucceeds(getDoc(doc(alice, 'guild_members/alice')));
        await assertFails(getDoc(doc(bob, 'guild_members/alice')));
    });

    // Invites and requests
    await check('invitee reads their invite and lists their invites', async function () {
        await assertSucceeds(getDoc(doc(bob, 'guild_invites/g1__bob')));
        await assertSucceeds(getDocs(query(collection(bob, 'guild_invites'), where('inviteeUid', '==', 'bob'), limit(20))));
    });
    await check('Leader lists the guild invites and requests', async function () {
        await assertSucceeds(getDocs(query(collection(alice, 'guild_invites'), where('guildId', '==', 'g1'), limit(50))));
        await assertSucceeds(getDocs(query(collection(alice, 'guild_requests'), where('guildId', '==', 'g1'), limit(60))));
    });
    await check('plain member and stale officer cannot list invites or requests', async function () {
        await assertFails(getDocs(query(collection(eve, 'guild_invites'), where('guildId', '==', 'g1'), limit(50))));
        await assertFails(getDocs(query(collection(eve, 'guild_requests'), where('guildId', '==', 'g1'), limit(60))));
        await assertFails(getDocs(query(collection(dave, 'guild_requests'), where('guildId', '==', 'g1'), limit(60))));
    });
    await check('requester reads their own request; strangers cannot', async function () {
        await assertSucceeds(getDoc(doc(frank, 'guild_requests/g1__frank')));
        await assertSucceeds(getDocs(query(collection(frank, 'guild_requests'), where('uid', '==', 'frank'), limit(20))));
        await assertFails(getDoc(doc(bob, 'guild_requests/g1__frank')));
        await assertFails(getDoc(doc(carol, 'guild_invites/g1__bob')));
        await assertFails(getDocs(query(collection(bob, 'guild_requests'), where('uid', '==', 'frank'), limit(20))));
    });
    await check('name reservations and guild rate rows are unreadable', async function () {
        await assertFails(getDoc(doc(alice, 'guild_names/cyber_hornets__hivemind')));
        await assertFails(getDoc(doc(alice, 'rate_limits/guild_chat_alice')));
    });

    await check('invite sender records are server only', async function () {
        await env.withSecurityRulesDisabled(async function (ctx) {
            await setDoc(doc(ctx.firestore(), 'guild_invite_senders/g1__bob'), { invitedByUid: 'alice', guildId: 'g1' });
        });
        for (const who of [alice, bob, eve, carol, adminDb]) {
            await assertFails(getDoc(doc(who, 'guild_invite_senders/g1__bob')));
            await assertFails(setDoc(doc(who, 'guild_invite_senders/g1__bob'), { invitedByUid: 'bob' }));
        }
    });

    await check('invite sender records cannot be listed by clients, even admins', async function () {
        for (const who of [alice, bob, eve, carol, adminDb]) {
            await assertFails(getDocs(collection(who, 'guild_invite_senders')));
            await assertFails(getDocs(query(collection(who, 'guild_invite_senders'), where('invitedByUid', '==', 'alice'))));
        }
    });

    // ---- Jan 3 gate ----
    if (preLaunch) {
        await check('before Jan 3, live-project token: guild cards, roster, chat, seat, invites and requests are denied', async function () {
            const la = asLive('alice');
            const le = asLive('eve');
            await assertFails(getDoc(doc(la, 'guilds/g1')));
            await assertFails(getDocs(collection(la, 'guilds')));
            await assertFails(getDoc(doc(le, 'guilds/g1/members/alice')));
            await assertFails(getDocs(collection(le, 'guilds/g1/messages')));
            await assertFails(getDoc(doc(la, 'guild_members/alice')));
            await assertFails(getDocs(query(collection(la, 'guild_invites'), where('inviteeUid', '==', 'alice'))));
            await assertFails(getDocs(query(collection(la, 'guild_requests'), where('uid', '==', 'alice'))));
        });
        await check('before Jan 3, staging token without the preview flag: denied; with it: allowed', async function () {
            await assertSucceeds(getDoc(doc(alice, 'guilds/g1')));
            await env.withSecurityRulesDisabled(async function (ctx) { await setDoc(doc(ctx.firestore(), 'faction_chat_meta/preview'), { enabled: false }); });
            await assertFails(getDoc(doc(alice, 'guilds/g1')));
            await assertFails(getDoc(doc(alice, 'guild_members/alice')));
            await env.withSecurityRulesDisabled(async function (ctx) { await setDoc(doc(ctx.firestore(), 'faction_chat_meta/preview'), { enabled: true }); });
        });
        await check('before Jan 3, live-project token with the preview flag on: still denied', async function () {
            await assertFails(getDoc(doc(asLive('alice'), 'guilds/g1')));
        });
    }
    await check('admins read guild cards before and after launch', async function () {
        await assertSucceeds(getDoc(doc(adminDb, 'guilds/g1')));
        await assertSucceeds(getDoc(doc(asLive('root', { admin: true }), 'guilds/g1')));
    });

    // No client writes anywhere
    const card = { faction: 'cyber_hornets', status: 'active', name: 'Mine', symbol: 'x', description: '', memberCount: 1, officerCount: 0, leaderName: 'Bob' };
    await check('clients cannot create, edit or delete guild cards (admins included)', async function () {
        await assertFails(setDoc(doc(bob, 'guilds/g9'), card));
        await assertFails(addDoc(collection(bob, 'guilds'), card));
        await assertFails(updateDoc(doc(alice, 'guilds/g1'), { memberCount: 1 }));
        await assertFails(updateDoc(doc(alice, 'guilds/g1'), { status: 'closed' }));
        await assertFails(deleteDoc(doc(alice, 'guilds/g1')));
        await assertFails(setDoc(doc(adminDb, 'guilds/g9'), card));
    });
    await check('clients cannot write seats or roles', async function () {
        await assertFails(setDoc(doc(bob, 'guild_members/bob'), { guildId: 'g1', faction: 'cyber_hornets', role: 'leader' }));
        await assertFails(updateDoc(doc(eve, 'guild_members/eve'), { role: 'leader' }));
        await assertFails(deleteDoc(doc(eve, 'guild_members/eve')));
        await assertFails(setDoc(doc(alice, 'guilds/g1/members/bob'), { uid: 'bob', role: 'member' }));
        await assertFails(updateDoc(doc(alice, 'guilds/g1/members/eve'), { role: 'officer' }));
        await assertFails(deleteDoc(doc(alice, 'guilds/g1/members/eve')));
    });
    await check('members cannot write chat directly (server callable only)', async function () {
        await assertFails(addDoc(collection(eve, 'guilds/g1/messages'), { uid: 'eve', name: 'Eve', role: 'member', text: 'hi', ts: new Date() }));
        await assertFails(setDoc(doc(alice, 'guilds/g1/messages/m2'), { uid: 'alice', text: 'hi' }));
        await assertFails(updateDoc(doc(alice, 'guilds/g1/messages/m1'), { text: 'edited' }));
        await assertFails(deleteDoc(doc(alice, 'guilds/g1/messages/m1')));
    });
    await check('clients cannot write invites, requests or name reservations', async function () {
        await assertFails(setDoc(doc(alice, 'guild_invites/g1__carol'), { guildId: 'g1', inviteeUid: 'carol' }));
        await assertFails(deleteDoc(doc(bob, 'guild_invites/g1__bob')));
        await assertFails(setDoc(doc(bob, 'guild_requests/g1__bob'), { guildId: 'g1', uid: 'bob' }));
        await assertFails(updateDoc(doc(frank, 'guild_requests/g1__frank'), { uid: 'frank', guildId: 'g2' }));
        await assertFails(setDoc(doc(bob, 'guild_names/cyber_hornets__bobs'), { guildId: 'g9' }));
    });
    await check('a player cannot plant a faction to read another faction', function () {
        return assertFails(updateDoc(doc(bob, 'users/bob'), { faction: 'honey_badgers' }));
    });


    // Guild moderation collections and server-written reports
    await env.withSecurityRulesDisabled(async function (ctx) {
        const d = ctx.firestore();
        await setDoc(doc(d, 'guild_audit/a1'), { guildId: 'g1', uid: 'alice', role: 'leader', changes: {} });
        await setDoc(doc(d, 'guild_moderation/g1'), { guildId: 'g1', name: 'Hive Mind' });
        await setDoc(doc(d, 'guild_chat_deleted/g1__m1'), { guildId: 'g1', msgId: 'm1', text: 'removed' });
        await setDoc(doc(d, 'report_alert_state/r1'), { status: 'sent' });
        await setDoc(doc(d, 'reports/r1'), { reporterUid: 'bob', source: 'guild', serverWritten: true });
    });
    await check('guild audit: admins read, players cannot read, nobody writes', async function () {
        await assertSucceeds(getDoc(doc(adminDb, 'guild_audit/a1')));
        await assertFails(getDoc(doc(alice, 'guild_audit/a1')));
        await assertFails(getDocs(collection(bob, 'guild_audit')));
        await assertFails(setDoc(doc(alice, 'guild_audit/a2'), { uid: 'alice' }));
        await assertFails(updateDoc(doc(adminDb, 'guild_audit/a1'), { uid: 'x' }));
        await assertFails(deleteDoc(doc(adminDb, 'guild_audit/a1')));
    });
    await check('guild moderation originals: no client read or write, admins included', async function () {
        await assertFails(getDoc(doc(alice, 'guild_moderation/g1')));
        await assertFails(getDoc(doc(adminDb, 'guild_moderation/g1')));
        await assertFails(setDoc(doc(adminDb, 'guild_moderation/g1'), { name: 'x' }));
    });
    await check('clients cannot set or clear the hidden flag on a guild card', async function () {
        await assertFails(updateDoc(doc(alice, 'guilds/g1'), { hidden: true }));
        await assertFails(updateDoc(doc(alice, 'guilds/g1'), { hidden: false }));
        await assertFails(updateDoc(doc(adminDb, 'guilds/g1'), { hidden: false }));
    });
    await check('guild chat deleted copies: admins read, nobody writes', async function () {
        await assertSucceeds(getDoc(doc(adminDb, 'guild_chat_deleted/g1__m1')));
        await assertFails(getDoc(doc(eve, 'guild_chat_deleted/g1__m1')));
        await assertFails(setDoc(doc(adminDb, 'guild_chat_deleted/g1__m2'), { text: 'x' }));
        await assertFails(deleteDoc(doc(alice, 'guild_chat_deleted/g1__m1')));
    });
    await check('report alert markers: server only', async function () {
        await assertFails(getDoc(doc(adminDb, 'report_alert_state/r1')));
        await assertFails(setDoc(doc(bob, 'report_alert_state/r2'), { status: 'sent' }));
    });
    await check('reports: no client creates, profile reports included; status and note cannot be set by clients', async function () {
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', reportedUid: 'alice', reason: 'spam', status: 'pending' }));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', reportedUid: 'alice', reason: 'spam' }));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', reportedUid: 'alice', reason: 'spam', status: 'handled', note: 'x' }));
        await assertFails(addDoc(collection(adminDb, 'reports'), { reporterUid: 'admin', reportedUid: 'alice', reason: 'spam', status: 'pending' }));
        await assertFails(setDoc(doc(bob, 'report_dedupe/bob__profile_alice'), { reporterUid: 'bob' }));
        await assertFails(getDoc(doc(bob, 'report_dedupe/bob__profile_alice')));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', source: 'guild', guildId: 'g1', guildField: 'name' }));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', source: 'faction_chat', messageId: 'm1' }));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', serverWritten: true }));
        await assertFails(addDoc(collection(bob, 'reports'), { reporterUid: 'bob', contextMessages: [] }));
        await assertFails(addDoc(collection(alice, 'reports'), { reporterUid: 'bob', reason: 'spam' }));
        await assertSucceeds(getDoc(doc(adminDb, 'reports/r1')));
        await assertFails(getDoc(doc(bob, 'reports/r1')));
    });

    await env.cleanup();
    console.log('\nguild rules: ' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

main().catch(function (e) { console.error(e); process.exit(1); });
