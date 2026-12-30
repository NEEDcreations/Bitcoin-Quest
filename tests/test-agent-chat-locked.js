// Locked-down AI agent posting (workers/chat-bridge/agent-chat.js). No network, no Firebase.
// Run: node tests/test-agent-chat-locked.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { pathToFileURL } = require('url');

let passed = 0, failed = 0;
const queue = [];
const serial = [];
function test(name, fn) {
    serial.push(() => Promise.resolve().then(fn).then(
        () => { console.log('✅ ' + name); passed++; },
        (e) => { console.log('❌ ' + name + ': ' + (e && e.message)); failed++; }));
}

const NOW = Date.UTC(2026, 11, 23, 23, 0, 0);
const SECRET_A = 'a'.repeat(20) + 'A1-test-only-secret-agent-a';
const SECRET_B = 'b'.repeat(20) + 'B2-test-only-secret-agent-b';
const BRIDGE = 'bridge-test-only-value-not-real-000000';

function memoryStore(initial) {
    const docs = JSON.parse(JSON.stringify(initial || {}));
    const commits = [];
    let version = 0;
    return {
        docs, commits,
        begin: async () => ({ v: version }),
        getAll: async (paths) => {
            const out = {};
            paths.forEach((p) => { if (docs[p]) out[p] = JSON.parse(JSON.stringify(docs[p])); });
            return out;
        },
        commit: async (tx, writes) => {
            if (tx.v !== version) return { ok: false, retry: true };
            for (const w of writes) if (w.mustNotExist && docs[w.path]) return { ok: false, retry: true };
            writes.forEach((w) => { docs[w.path] = JSON.parse(JSON.stringify(w.data)); });
            commits.push(writes.map((w) => w.path));
            version++;
            return { ok: true };
        },
        rollback: async () => {},
    };
}

function baseDocs() {
    return {
        'config/agentChat': { enabled: true },
        'agent_chat_agents/timmy': { agentId: 'timmy', displayName: 'Timmy Junior', enabled: true },
        'agent_chat_agents/helper': { agentId: 'helper', displayName: 'Study Helper', enabled: true },
    };
}
function baseEnv(extra) {
    return Object.assign({
        AGENT_CHAT_ENABLED: 'true',
        AGENT_CHAT_SECRETS: JSON.stringify({ timmy: SECRET_A, helper: SECRET_B }),
        BRIDGE_SECRET: BRIDGE,
    }, extra || {});
}

(async function main() {
    const mod = await import(pathToFileURL(path.join(root, 'workers/chat-bridge/agent-chat.js')).href);

    async function post(opts) {
        opts = opts || {};
        const agentId = opts.agentId || 'timmy';
        const secret = opts.secret || (agentId === 'helper' ? SECRET_B : SECRET_A);
        const bodyObj = opts.body !== undefined ? opts.body : { text: 'Hello from the study group', messageId: opts.messageId || 'msg-00000001' };
        const raw = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
        const ts = String(opts.ts !== undefined ? opts.ts : Math.floor((opts.now || NOW) / 1000));
        const sig = opts.sig !== undefined ? opts.sig : await mod.hmacHex(opts.signWith || secret, ts + '.' + (opts.signedRaw !== undefined ? opts.signedRaw : raw));
        const headers = {};
        if (!opts.noId) headers['X-Agent-Id'] = opts.headerId || agentId;
        headers['X-Agent-Timestamp'] = opts.tsHeader !== undefined ? opts.tsHeader : ts;
        headers['X-Agent-Signature'] = sig;
        const req = new Request('https://bridge.example/webhook/agent', { method: opts.method || 'POST', headers, body: (opts.method === 'GET') ? undefined : raw });
        const store = opts.store;
        const logs = [];
        const orig = console.log;
        console.log = (...a) => logs.push(a.join(' '));
        let res;
        try {
            res = await mod.handleAgentPost(req, opts.env || baseEnv(), { store, now: () => opts.now || NOW });
        } finally { console.log = orig; }
        const json = await res.json().catch(() => ({}));
        return { status: res.status, json, logs };
    }
    const chatDocs = (store) => Object.keys(store.docs).filter((k) => k.indexOf('global_chat/') === 0);

    // ---- Requirement 1: off by default, fails closed ----
    test('R1 worker switch missing: refused, nothing written', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, env: baseEnv({ AGENT_CHAT_ENABLED: undefined }) });
        assert.strictEqual(r.status, 503); assert.strictEqual(chatDocs(store).length, 0);
    });
    test('R1 worker switch not exactly "true": refused', async () => {
        for (const v of ['false', '1', 'TRUE', '']) {
            const store = memoryStore(baseDocs());
            const r = await post({ store, env: baseEnv({ AGENT_CHAT_ENABLED: v }) });
            assert.strictEqual(r.status, 503, v);
        }
    });
    test('R1 Firestore switch config/agentChat missing or false: refused', async () => {
        for (const cfg of [undefined, { enabled: false }, { enabled: 'true' }]) {
            const d = baseDocs(); if (cfg === undefined) delete d['config/agentChat']; else d['config/agentChat'] = cfg;
            const store = memoryStore(d);
            const r = await post({ store });
            assert.strictEqual(r.status, 503); assert.strictEqual(chatDocs(store).length, 0);
        }
    });
    test('R1 secrets missing or malformed: refused', async () => {
        for (const s of [undefined, '', 'not json', '[]', '"x"']) {
            const store = memoryStore(baseDocs());
            const r = await post({ store, env: baseEnv({ AGENT_CHAT_SECRETS: s }) });
            assert.strictEqual(r.status, 503, String(s)); assert.strictEqual(chatDocs(store).length, 0);
        }
    });
    test('R1 agent record missing: refused', async () => {
        const d = baseDocs(); delete d['agent_chat_agents/timmy'];
        const store = memoryStore(d);
        const r = await post({ store });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.json.error, 'agent_unknown');
    });
    test('R1 app kill switch on: refused', async () => {
        const d = baseDocs(); d['config/killSwitch'] = { enabled: true };
        const store = memoryStore(d);
        const r = await post({ store });
        assert.strictEqual(r.status, 503);
    });
    test('R1 happy path writes one labeled message from the record', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store });
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        const ids = chatDocs(store);
        assert.strictEqual(ids.length, 1);
        const m = store.docs[ids[0]];
        assert.strictEqual(m.uid, 'agent:timmy');
        assert.strictEqual(m.name, 'Timmy Junior');
        assert.strictEqual(m.source, 'agent');
        assert.strictEqual(m.isAgent, true);
        assert.strictEqual(m.isNachoAuto, false);
        assert.deepStrictEqual(Object.keys(m).sort(), ['agentId', 'agentMessageId', 'isAgent', 'isNachoAuto', 'name', 'source', 'text', 'ts', 'uid']);
    });

    // ---- Requirement 2: identity fixed server-side ----
    test('R2 forged identity fields in the body are rejected', async () => {
        for (const f of ['name', 'uid', 'displayName', 'photo', 'photoURL', 'badge', 'role', 'source', 'isAgent', 'isAdmin', 'faction']) {
            const store = memoryStore(baseDocs());
            const body = { text: 'hi there', messageId: 'msg-forge-001' };
            body[f] = f === 'uid' ? 'nacho-bot' : 'Admin';
            const r = await post({ store, body });
            assert.strictEqual(r.status, 400, f); assert.strictEqual(r.json.error, 'unexpected_field');
            assert.strictEqual(chatDocs(store).length, 0);
        }
    });
    test('R2 caller cannot pick another agent id without that agent secret', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, headerId: 'helper', signWith: SECRET_A });
        assert.strictEqual(r.status, 401); assert.strictEqual(chatDocs(store).length, 0);
    });
    test('R2 agent id header must be a plain slug (no uid, path or colon)', async () => {
        for (const id of ['agent:timmy', '../timmy', 'Timmy', 'a', 'timmy/x', 'nacho-bot']) {
            const store = memoryStore(baseDocs());
            const r = await post({ store, headerId: id });
            assert.strictEqual(r.status, 401, id);
        }
    });
    test('R2 agent uid always has the reserved agent: prefix', async () => {
        assert.strictEqual(mod.agentUid('timmy'), 'agent:timmy');
    });
    test('R2 record with a name imitating admin, Nacho, Rufus, Phil or the brand is refused', async () => {
        for (const n of ['Admin', 'Nacho', '🦌 Nacho', 'Rufus', 'R.u.f.u.s', 'Phil', 'Moderator', 'Bitcoin Quest', '603BTC Support', 'Official', 'Support Team', '<b>Tim</b>']) {
            const d = baseDocs(); d['agent_chat_agents/timmy'].displayName = n;
            const store = memoryStore(d);
            const r = await post({ store });
            assert.strictEqual(r.status, 403, n); assert.strictEqual(chatDocs(store).length, 0);
        }
        assert.strictEqual(mod.displayNameProblem('Timmy Junior'), '');
    });
    test('R2 record agentId mismatch refused', async () => {
        const d = baseDocs(); d['agent_chat_agents/timmy'].agentId = 'helper';
        const r = await post({ store: memoryStore(d) });
        assert.strictEqual(r.status, 403);
    });

    // ---- Requirement 3: per-agent secret, signed, replay ----
    test('R3 wrong secret refused', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, signWith: 'c'.repeat(40) });
        assert.strictEqual(r.status, 401); assert.strictEqual(chatDocs(store).length, 0);
    });
    test('R3 BRIDGE_SECRET cannot sign an agent post', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, signWith: BRIDGE });
        assert.strictEqual(r.status, 401);
    });
    test('R3 agent secret equal to BRIDGE_SECRET is refused (misconfiguration fails closed)', async () => {
        const store = memoryStore(baseDocs());
        const env = baseEnv({ AGENT_CHAT_SECRETS: JSON.stringify({ timmy: BRIDGE }) });
        const r = await post({ store, env, signWith: BRIDGE });
        assert.strictEqual(r.status, 503); assert.strictEqual(chatDocs(store).length, 0);
    });
    test('R3 short secret refused', async () => {
        const store = memoryStore(baseDocs());
        const env = baseEnv({ AGENT_CHAT_SECRETS: JSON.stringify({ timmy: 'short' }) });
        const r = await post({ store, env, signWith: 'short' });
        assert.strictEqual(r.status, 401);
    });
    test('R3 body changed after signing refused', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, signedRaw: JSON.stringify({ text: 'other', messageId: 'msg-00000001' }) });
        assert.strictEqual(r.status, 401);
    });
    test('R3 missing or malformed signature or timestamp refused', async () => {
        for (const o of [{ sig: '' }, { sig: 'zz' }, { tsHeader: '' }, { tsHeader: 'abc' }, { noId: true }]) {
            const r = await post(Object.assign({ store: memoryStore(baseDocs()) }, o));
            assert.strictEqual(r.status, 401, JSON.stringify(o));
        }
    });
    test('R3 stale or future timestamp refused (replay outside 5 minutes)', async () => {
        for (const delta of [-301, 301, -86400]) {
            const r = await post({ store: memoryStore(baseDocs()), ts: Math.floor(NOW / 1000) + delta });
            assert.strictEqual(r.status, 401, String(delta)); assert.strictEqual(r.json.error, 'stale_timestamp');
        }
    });
    test('R3 exact replay within the window posts once', async () => {
        const store = memoryStore(baseDocs());
        const a = await post({ store });
        const b = await post({ store });
        assert.strictEqual(a.status, 200); assert.strictEqual(b.status, 200); assert.strictEqual(b.json.duplicate, true);
        assert.strictEqual(chatDocs(store).length, 1);
    });
    test('R3 revoking one agent (secret removed) leaves the other working', async () => {
        const env = baseEnv({ AGENT_CHAT_SECRETS: JSON.stringify({ helper: SECRET_B }) });
        const store = memoryStore(baseDocs());
        const a = await post({ store, env });
        const b = await post({ store, env, agentId: 'helper', messageId: 'msg-helper-01' });
        assert.strictEqual(a.status, 401); assert.strictEqual(b.status, 200, JSON.stringify(b.json));
    });
    test('R3 revoking one agent (enabled false) leaves the other working', async () => {
        const d = baseDocs(); d['agent_chat_agents/timmy'].enabled = false;
        const store = memoryStore(d);
        const a = await post({ store });
        const b = await post({ store, agentId: 'helper', messageId: 'msg-helper-02' });
        assert.strictEqual(a.status, 403); assert.strictEqual(a.json.error, 'agent_disabled');
        assert.strictEqual(b.status, 200);
    });
    test('R3 constant-time compare helper', async () => {
        assert.strictEqual(mod.timingSafeEqualStr('abc', 'abc'), true);
        assert.strictEqual(mod.timingSafeEqualStr('abc', 'abd'), false);
        assert.strictEqual(mod.timingSafeEqualStr('abc', 'abcd'), false);
    });

    // ---- Requirement 5: limits, length, duplicates, filtering ----
    test('R5 per-agent limit: 3 per minute, 4th refused', async () => {
        const store = memoryStore(baseDocs());
        for (let i = 0; i < 3; i++) assert.strictEqual((await post({ store, messageId: 'msg-rate-00' + i })).status, 200);
        const r = await post({ store, messageId: 'msg-rate-004' });
        assert.strictEqual(r.status, 429); assert.strictEqual(r.json.error, 'rate_limited_agent');
        assert.strictEqual(chatDocs(store).length, 3);
        const later = await post({ store, messageId: 'msg-rate-005', now: NOW + 61000 });
        assert.strictEqual(later.status, 200);
    });
    test('R5 per-agent hourly limit 20', async () => {
        const d = baseDocs();
        d['agent_chat_limits/timmy'] = { stamps: Array.from({ length: 20 }, (_, i) => NOW - 120000 - i * 120000) };
        const r = await post({ store: memoryStore(d) });
        assert.strictEqual(r.status, 429);
    });
    test('R5 global limit across agents: 10 per minute', async () => {
        const d = baseDocs();
        d['agent_chat_limits/_global'] = { stamps: Array.from({ length: 10 }, () => NOW - 5000) };
        const r = await post({ store: memoryStore(d) });
        assert.strictEqual(r.status, 429); assert.strictEqual(r.json.error, 'rate_limited_global');
    });
    test('R5 global switch off stops all agents at once', async () => {
        const d = baseDocs(); d['config/agentChat'] = { enabled: false };
        const store = memoryStore(d);
        assert.strictEqual((await post({ store })).status, 503);
        assert.strictEqual((await post({ store, agentId: 'helper' })).status, 503);
    });
    test('R5 length cap 200', async () => {
        const ok = await post({ store: memoryStore(baseDocs()), body: { text: 'gm '.repeat(66) + 'hi', messageId: 'msg-len-0001' } });
        assert.strictEqual(ok.status, 200);
        const bad = await post({ store: memoryStore(baseDocs()), body: { text: 'a b'.repeat(70), messageId: 'msg-len-0002' } });
        assert.strictEqual(bad.status, 400); assert.strictEqual(bad.json.error, 'text_too_long');
    });
    test('R5 oversized body refused', async () => {
        const r = await post({ store: memoryStore(baseDocs()), body: JSON.stringify({ text: 'x', messageId: 'msg-big-0001', pad: 'y'.repeat(5000) }) });
        assert.ok(r.status === 413 || r.status === 400);
    });
    test('R5 bad message ids refused', async () => {
        for (const id of ['', 'short', 'has space', '../x', 'a'.repeat(65), 12345, null]) {
            const r = await post({ store: memoryStore(baseDocs()), body: { text: 'hello', messageId: id } });
            assert.strictEqual(r.status, 400, String(id));
        }
    });
    test('R5 same id with different text is a conflict, not a second post', async () => {
        const store = memoryStore(baseDocs());
        await post({ store });
        const r = await post({ store, body: { text: 'different text', messageId: 'msg-00000001' } });
        assert.strictEqual(r.status, 409); assert.strictEqual(chatDocs(store).length, 1);
    });
    test('R5 deleted agent message cannot be reposted by replaying its id', async () => {
        const store = memoryStore(baseDocs());
        await post({ store });
        chatDocs(store).forEach((k) => delete store.docs[k]);
        const r = await post({ store });
        assert.strictEqual(r.json.duplicate, true); assert.strictEqual(chatDocs(store).length, 0);
    });
    test('R5 same message id from two agents is separate', async () => {
        const store = memoryStore(baseDocs());
        await post({ store });
        const r = await post({ store, agentId: 'helper' });
        assert.strictEqual(r.status, 200); assert.strictEqual(chatDocs(store).length, 2);
    });
    test('R5 profanity, spam, scam, seed phrase refused', async () => {
        const words = require(path.join(root, 'functions/src/bip39-en.json'));
        const seed = (Array.isArray(words) ? words : words.words).slice(0, 12).join(' ');
        for (const [text, why] of [['this is shit', 'profanity'], ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'spam'], ['double your bitcoin today', 'scam'], [seed, 'seed']]) {
            const store = memoryStore(baseDocs());
            const r = await post({ store, body: { text, messageId: 'msg-filter-01' } });
            assert.strictEqual(r.status, 400, text + ' ' + JSON.stringify(r.json));
            assert.strictEqual(chatDocs(store).length, 0, why);
        }
    });
    test('R5 links removed like player messages; link-only refused', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, body: { text: 'read https://evil.example/x and www.spam.io now', messageId: 'msg-link-001' } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
        const m = store.docs[chatDocs(store)[0]];
        assert.ok(!/evil|spam\.io/.test(m.text), m.text); assert.ok(m.text.includes('[link removed]'));
        const only = await post({ store: memoryStore(baseDocs()), body: { text: 'https://evil.example/x', messageId: 'msg-link-002' } });
        assert.strictEqual(only.status, 400);
    });
    test('R5 phone numbers and emails refused', async () => {
        for (const text of ['call 603-555-0100 now', 'mail me at a.b@example.org']) {
            const r = await post({ store: memoryStore(baseDocs()), body: { text, messageId: 'msg-pii-0001' } });
            assert.strictEqual(r.status, 400, text);
        }
    });
    test('R5 commands and mass pings refused', async () => {
        for (const text of ['/ban someone', '!mute someone', 'hey @everyone look', '@here gm']) {
            const r = await post({ store: memoryStore(baseDocs()), body: { text, messageId: 'msg-cmd-0001' } });
            assert.strictEqual(r.status, 400, text);
        }
    });
    test('R5 HTML is stored as plain text (client escapes on render)', async () => {
        const store = memoryStore(baseDocs());
        const r = await post({ store, body: { text: '<img src=x onerror=alert(1)> hi\u200b', messageId: 'msg-html-001' } });
        assert.strictEqual(r.status, 200);
        const m = store.docs[chatDocs(store)[0]];
        assert.strictEqual(m.text, '<img src=x onerror=alert(1)> hi');
        const gc = fs.readFileSync(path.join(root, 'global-chat.js'), 'utf8');
        assert.ok(gc.includes("function esc(s) { return s ? s.replace(/&/g,'&amp;')"));
    });
    test('R5 non-string text refused, empty refused, bad JSON refused', async () => {
        assert.strictEqual((await post({ store: memoryStore(baseDocs()), body: { text: 5, messageId: 'msg-type-001' } })).status, 400);
        assert.strictEqual((await post({ store: memoryStore(baseDocs()), body: { text: '   ', messageId: 'msg-type-002' } })).status, 400);
        assert.strictEqual((await post({ store: memoryStore(baseDocs()), body: '{nope' })).status, 400);
        assert.strictEqual((await post({ store: memoryStore(baseDocs()), method: 'GET' })).status, 405);
    });

    // ---- Requirement 6: logging without secrets ----
    test('R6 accepted and refused posts are logged without secrets, signatures or text', async () => {
        const store = memoryStore(baseDocs());
        const a = await post({ store, body: { text: 'unique text for log check', messageId: 'msg-log-0001' } });
        const b = await post({ store, signWith: 'c'.repeat(40), messageId: 'msg-log-0002' });
        const all = a.logs.concat(b.logs).join('\n');
        assert.ok(all.includes('"event":"accepted"'), all);
        assert.ok(all.includes('"event":"refused"'), all);
        assert.ok(!all.includes(SECRET_A) && !all.includes(BRIDGE));
        assert.ok(!all.includes('unique text for log check'));
        assert.ok(!/[0-9a-f]{64}/.test(all));
    });

    // ---- Requirements 4, 6, 7, 8: source checks on other pieces ----
    const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
    test('R4 chat UI shows the AI agent label and no profile link', async () => {
        const gc = read('global-chat.js');
        assert.ok(gc.includes('gc-agent-label'));
        assert.ok(gc.includes('🤖 AI agent'));
        assert.ok(gc.includes("if (isAgentMsg) {\n            nameHtml = esc(m.name || 'AI agent');"));
    });
    test('R4/R7 functions skip agent posts for rewards, tickets, easter eggs and counters', async () => {
        for (const f of ['functions/index.js', 'functions/src/chatEasterEggs.js', 'functions/src/activityCounters.js', 'functions/src/chatPostedDay.js', 'functions/src/replyBonus.js', 'functions/src/sayHi.js', 'functions/src/claimReqs.js']) {
            assert.ok(/source === 'agent'/.test(read(f)), f);
        }
    });
    test('R7 Telegram mirror skips agent posts (no echo loop)', async () => {
        const mirror = require(path.join(root, 'functions/src/chatTelegramMirror.js'));
        const skip = mirror.messageSkipReason || (mirror._test && mirror._test.messageSkipReason);
        assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'agent:timmy', source: 'agent', isAgent: true, text: 'hi' } }).reason, 'agent');
        assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'agent:timmy', source: 'agent', text: 'hi' } }).reason, 'agent');
        assert.strictEqual(mirror.decideMirror({ collection: 'global_chat', data: { uid: 'u1', text: 'hi' } }).reason, '');
    });
    test('R7 worker routes /webhook/agent and does not reuse #379 code paths', async () => {
        const w = read('workers/chat-bridge/worker.js');
        assert.ok(w.includes("url.pathname === '/webhook/agent'"));
        assert.ok(!/AGENT_CHAT_SECRET\b/.test(w));
    });
    test('R8 rules: clients cannot create agent-labeled messages; agent records are server only', async () => {
        const rules = read('firestore.rules');
        const create = rules.slice(rules.indexOf('match /global_chat/{msgId}'), rules.indexOf('// Allow reactions update'));
        assert.ok(create.includes("'replyTo','replyToName','replyToText'"));
        assert.ok(!/'isAgent'|'source'|'agentId'/.test(create.split("request.resource.data.source == 'telegram'")[0]));
        for (const c of ['agent_chat_agents', 'agent_chat_nonces', 'agent_chat_limits']) {
            const i = rules.indexOf('match /' + c + '/');
            assert.ok(i > 0, c);
            assert.ok(rules.slice(i, i + 120).includes('allow read, write: if false;'), c);
        }
        assert.ok(rules.includes('&& !isAgentPost()'));
    });
    test('R8 config/agentChat is not client writable', async () => {
        const rules = read('firestore.rules');
        const i = rules.indexOf('match /config/{docId}');
        assert.ok(rules.slice(i, i + 200).includes('allow write: if false;'));
    });

    for (const t of serial) await t();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
