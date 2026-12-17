// #487 follow-up (Dec 16): words read run together lock only with a passing
// BIP39 checksum, split halves are read like whole messages, markup inside
// words, and long bracket text stays fast. Test phrases are built here and
// hold no funds.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sg = require('../functions/src/seedGuard');
const client = require('../seed-guard.js');
const mirror = require('../functions/src/chatTelegramMirror');
const accountLock = require('../functions/src/accountLock');
const root = path.join(__dirname, '..');
const W = sg.words();
let passed = 0, failed = 0;
function test(name, fn) {
    return Promise.resolve().then(fn).then(function () { console.log('OK ' + name); passed++; },
        function (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; });
}

// Words for some entropy, with a correct checksum.
function phraseFor(entropy) {
    const h = crypto.createHash('sha256').update(entropy).digest();
    let bits = '';
    for (const b of entropy) bits += b.toString(2).padStart(8, '0');
    bits += h[0].toString(2).padStart(8, '0').slice(0, entropy.length / 4);
    const out = [];
    for (let i = 0; i < bits.length; i += 11) out.push(W[parseInt(bits.slice(i, i + 11), 2)]);
    return out;
}
function rng(seed) { let s = seed >>> 0; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function distinctWords(r, n, minLen) {
    const pool = W.filter(function (w) { return w.length >= (minLen || 3); });
    const out = [];
    while (out.length < n) { const w = pool[Math.floor(r() * pool.length)]; if (out.indexOf(w) === -1) out.push(w); }
    return out;
}
function anyWindowValid(words) {
    for (const len of [12, 15, 18, 21, 24]) for (let s = 0; s + len <= words.length; s++) if (sg.validChecksum(words.slice(s, s + len))) return true;
    return false;
}
const V = phraseFor(Buffer.from('6d696e692d727566757320746573742d', 'hex'));
// 12 distinct words that fail the checksum
let X = null;
(function () { const r = rng(487); while (!X) { const c = distinctWords(r, 12, 4); if (!anyWindowValid(c) && sg.scan(c.join('')).hit) X = c; } })();

function memoryDb() {
    const docs = {}; let chain = Promise.resolve();
    const copy = function (d) { return d == null ? undefined : JSON.parse(JSON.stringify(d)); };
    const merge = function (p, d) { const cur = docs[p] || {}; const out = Object.assign({}, cur);
        Object.keys(d).forEach(function (k) { const v = d[k]; out[k] = v && v.__au ? Array.from(new Set([].concat(cur[k] || [], v.__au))) : v; }); docs[p] = out; };
    const ref = function (p) { return { path: p, id: p.split('/').pop(), create: async function (d) { if (Object.prototype.hasOwnProperty.call(docs, p)) { const e = new Error('6 ALREADY_EXISTS'); e.code = 6; throw e; } docs[p] = copy(d); }, delete: async function () { delete docs[p]; },
        set: async function (d, o) { if (o && o.merge) merge(p, d); else docs[p] = copy(d); },
        update: async function (d) { if (docs[p] == null) throw new Error('NOT_FOUND'); merge(p, d); },
        get: async function () { return { exists: docs[p] != null, id: p.split('/').pop(), data: function () { return copy(docs[p]); }, ref: ref(p) }; } }; };
    let autoId = 0;
    const coll = function (prefix) { const q = { add: async function (d) { const r = ref(prefix + '/auto' + (autoId++)); docs[r.path] = copy(d); return r; }, doc: function (id) { return ref(prefix + '/' + id); }, where: function () { return q; }, orderBy: function () { return q; }, limit: function () { return q; },
        get: async function () { const list = Object.keys(docs).filter(function (p) { return p.indexOf(prefix + '/') === 0 && p.slice(prefix.length + 1).indexOf('/') === -1; })
            .map(function (p) { return { id: p.split('/').pop(), exists: true, data: function () { return copy(docs[p]); }, ref: ref(p) }; });
            return { empty: !list.length, size: list.length, docs: list }; } }; return q; };
    return { docs: docs, collection: coll, doc: ref,
        batch: function () { const ops = []; return { delete: function (r) { ops.push(['d', r.path]); }, set: function (r, d, o) { ops.push(['s', r.path, d, o]); }, update: function (r, d) { ops.push(['u', r.path, d]); },
            commit: async function () { ops.forEach(function (o) { if (o[0] === 'd') delete docs[o[1]]; else if (o[0] === 's') { if (o[3] && o[3].merge) merge(o[1], o[2]); else docs[o[1]] = copy(o[2]); } else { if (docs[o[1]] == null) throw new Error('NOT_FOUND'); merge(o[1], o[2]); } }); } }; },
        runTransaction: function (fn) { const run = chain.then(async function () { const st = [];
            const t = { get: function (r) { return r.get(); }, set: function (r, d, o) { st.push([r.path, copy(d), !!(o && o.merge)]); }, update: function (r, d) { st.push([r.path, copy(d), true]); } };
            const out = await fn(t); st.forEach(function (x) { if (x[2]) merge(x[0], x[1]); else docs[x[0]] = x[1]; }); return out; });
            chain = run.then(function () { return null; }, function () { return null; }); return run; } };
}
const FV = { serverTimestamp: function () { return 0; }, arrayUnion: function () { return { __au: Array.prototype.slice.call(arguments) }; }, delete: function () { return null; } };
function guardFor(db) {
    return accountLock.makeSeedGuardServer({ db: db, admin: { firestore: { FieldValue: FV, Timestamp: { fromMillis: function (m) { return m; } } } },
        auth: { getUser: async function () { return { customClaims: {} }; }, revokeRefreshTokens: async function () {} }, listAdminUids: async function () { return ['adminTest1']; }, sendUserPush: async function () {} });
}
const UID = 'user_pat1';
// Posts each step through the guard; returns { left, locked }.
async function run(steps) {
    const db = memoryDb(); db.docs['users/' + UID] = { username: 'patplayer' }; const g = guardFor(db); const paths = [];
    for (let i = 0; i < steps.length; i++) {
        const col = steps[i][0], text = steps[i][1];
        const p = col + '/m' + i; paths.push(p);
        const data = col === 'announcements' ? { uid: UID, name: 'Nacho', text: text, postedByUid: UID } : { uid: UID, name: 'Pat', text: text };
        db.docs[p] = JSON.parse(JSON.stringify(data));
        await g.handleMessage({ channel: col, ref: db.doc(p), data: db.docs[p], senderUid: UID, ids: ['m' + i], atMs: 1700000000000 + i * 5000, freshCreate: true });
    }
    return { left: paths.filter(function (p) { return db.docs[p] != null; }).length, locked: db.docs['account_locks/' + UID] != null,
        notes: Object.keys(db.docs).filter(function (p) { return p.indexOf('admin_notifications/') === 0; }).map(function (p) { return String(db.docs[p].text || ''); }), db: db, g: g };
}
function skipped(col, text) {
    return mirror.decideMirror({ collection: col, data: { uid: UID, name: 'Pat', text: text } }).forward === false;
}

(async function () {
    await test('copies identical', function () {
        assert.strictEqual(fs.readFileSync(path.join(root, 'seed-guard.js'), 'utf8'), fs.readFileSync(path.join(root, 'functions/src/seedGuard.js'), 'utf8'));
    });

    await test('checksum: known BIP39 vectors and built phrases', function () {
        assert.ok(sg.validChecksum('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ')));
        assert.ok(sg.validChecksum('legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ')));
        assert.ok(sg.validChecksum('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote'.split(' ')));
        assert.ok(!sg.validChecksum('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon'.split(' ')));
        [16, 20, 24, 28, 32].forEach(function (n) {
            for (let k = 0; k < 20; k++) {
                const words = phraseFor(crypto.randomBytes(n));
                assert.ok(sg.validChecksum(words), 'valid ' + n);
                assert.ok(client.validChecksum(words), 'client valid ' + n);
            }
        });
        assert.ok(sg.validChecksum(V));
        assert.ok(!sg.validChecksum(X));
    });

    await test('run-together words with a passing checksum: hit, deleted, locked', async function () {
        const r = sg.scan(V.join(''));
        assert.ok(r.hit && r.lock);
        assert.ok(client.scan(V.join('')).lock);
        assert.ok(skipped('global_chat', V.join('')));
        const out = await run([['global_chat', V.join('')]]);
        assert.deepStrictEqual({ left: out.left, locked: out.locked }, { left: 0, locked: true });
        const inv = V.map(function (w, i) { return i % 2 ? w : w[0] + '\u3164' + w.slice(1); }).join('\u200b');
        assert.deepStrictEqual(await (async function () { const o_ = await run([['global_chat', inv]]); return { left: o_.left, locked: o_.locked }; })(), { left: 0, locked: true });
    });

    await test('spaced 12 list words still lock without a checksum (unchanged)', async function () {
        const r = sg.scan(X.join(' '));
        assert.ok(r.hit && r.lock);
        assert.deepStrictEqual(await (async function () { const o_ = await run([['global_chat', X.join(' ')]]); return { left: o_.left, locked: o_.locked }; })(), { left: 0, locked: true });
    });

    await test('false positives: run-together list words with no checksum are blocked from relay, not deleted or locked', async function () {
        const cases = [
            ['username', '@' + X.join('')],
            ['URL slug', 'https://example.com/' + X.join('')],
            ['URL slug in a sentence', 'read this https://example.com/blog/' + X.join('') + ' later'],
            ['camelCase', X.map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join('')],
            ['bare run', X.join('')],
            ['handle with suffix', '@' + X.join('') + '_2026'],
        ];
        const r = rng(1216);
        let made = 0;
        while (made < 5) { const c = distinctWords(r, 12); if (anyWindowValid(c)) continue; cases.push(['random 12 #' + made, c.join('')]); made++; }
        made = 0;
        while (made < 3) { const c = distinctWords(r, 14, 6); if (anyWindowValid(c)) continue; cases.push(['random 14 long #' + made, c.join('')]); made++; }
        let blocked = 0;
        for (const c of cases) {
            const s = sg.scan(c[1]);
            assert.strictEqual(s.lock, false, 'no lock: ' + c[0]);
            assert.strictEqual(client.scan(c[1]).lock, false, 'client no lock: ' + c[0]);
            const f = accountLock.scanFields({ text: c[1] }, accountLock.SCAN_FIELDS.global_chat);
            assert.strictEqual(f.lock, false, 'scanFields no lock: ' + c[0]);
            if (s.hit) {
                blocked++;
                assert.ok(skipped('global_chat', c[1]), 'relay blocked: ' + c[0]);
                assert.ok(skipped('announcements', c[1]), 'GGs relay blocked: ' + c[0]);
            }
            assert.deepStrictEqual(await (async function () { const o_ = await run([['global_chat', c[1]]]); return { left: o_.left, locked: o_.locked }; })(), { left: 1, locked: false }, 'chat: ' + c[0]);
            assert.deepStrictEqual(await (async function () { const o_ = await run([['announcements', c[1]]]); return { left: o_.left, locked: o_.locked }; })(), { left: 1, locked: false }, 'GGs: ' + c[0]);
        }
        assert.strictEqual(cases.length, 14);
        assert.ok(blocked >= 10, 'most are still relay hits: ' + blocked);
    });

    await test('split halves: chat+chat, chat+GGs, GGs+chat, both orders, deleted and locked', async function () {
        const qa = function (ws) { return ws.map(function (w) { return w.length > 2 ? w[0] + '\u3164' + w.slice(1) : w; }).join('\u200b'); };
        const forms = {
            plain: function (ws) { return ws.join(' '); },
            mixed: qa,
            markup: function (ws) { return ws.map(function (w) { return w[0] + '_' + w.slice(1); }).join(' '); },
        };
        const P = X; // spaced phrase rule: no checksum needed
        const pairs = [['global_chat', 'global_chat'], ['global_chat', 'announcements'], ['announcements', 'global_chat']];
        let n = 0;
        for (const fk of Object.keys(forms)) {
            const h1 = forms[fk](P.slice(0, 6)), h2 = forms[fk](P.slice(6));
            assert.ok(!sg.scan(h1).hit && !sg.scan(h2).hit, 'halves alone are clean: ' + fk);
            for (const pr of pairs) {
                for (const order of [[h1, h2], [h2, h1]]) {
                    const out = await run([[pr[0], order[0]], [pr[1], order[1]]]);
                    assert.deepStrictEqual({ left: out.left, locked: out.locked }, { left: 0, locked: true }, fk + ' ' + pr.join('+'));
                    n++;
                }
            }
        }
        assert.strictEqual(n, 18);
        // unrelated chat lines next to a half do not add up
        assert.deepStrictEqual(await (async function () { const o_ = await run([['global_chat', qa(P.slice(0, 6))], ['global_chat', 'gm all, see you at the meetup tonight']]); return { left: o_.left, locked: o_.locked }; })(), { left: 2, locked: false });
    });

    await test('markup inside words: underscore, bold, html tags, long link labels', async function () {
        const forms = {
            underscore: function (w) { return w[0] + '_' + w.slice(1); },
            bold: function (w) { return w[0] + '**' + w.slice(1); },
            html: function (w) { return w[0] + '<b></b>' + w.slice(1); },
            label4: function (w) { return w.slice(0, 2) + '[abcd](https://bitcoineducation.quest)' + w.slice(2); },
            label20: function (w) { return w.slice(0, 2) + '[a much longer label](https://bitcoineducation.quest)' + w.slice(2); },
        };
        for (const k of Object.keys(forms)) {
            const txt = X.map(forms[k]).join(' ');
            const s = sg.scan(txt);
            assert.ok(s.hit && s.lock, 'scan ' + k);
            assert.ok(client.hasSeedPhrase(txt), 'client ' + k);
            assert.ok(accountLock.scanFields({ text: txt }, accountLock.SCAN_FIELDS.announcements).hits.length > 0, 'GGs ' + k);
            assert.deepStrictEqual(await (async function () { const o_ = await run([['global_chat', txt]]); return { left: o_.left, locked: o_.locked }; })(), { left: 0, locked: true }, 'chat ' + k);
        }
        // ordinary markup stays clean
        ['this is **really** cool, see [the guide](https://bitcoineducation.quest/guide)', 'snake_case_names and __init__ are fine', '<b>gm</b> everyone'].forEach(function (t) {
            assert.ok(!sg.hasSeedPhrase(t), t);
        });
    });

    await test('whole-run checksum: prefix or suffix label plus a run-together seed locks', async function () {
        const forms = ['seed:' + V.join(''), 'seed: ' + V.join(''), V.join('') + ' thanks', 'my phrase ' + V.join('') + ' ok',
            V.map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join('')];
        for (const f of forms) {
            const s = sg.scan(f);
            assert.ok(s.hit && s.lock, 'locks: ' + f.slice(0, 8));
            const out = await run([['global_chat', f]]);
            assert.deepStrictEqual({ left: out.left, locked: out.locked }, { left: 0, locked: true }, f.slice(0, 8));
        }
        for (const n of [20, 24, 28, 32]) {
            const w = phraseFor(crypto.randomBytes(n));
            const s = sg.scan('seed:' + w.join(''));
            assert.ok(s.hit && s.lock, 'valid ' + w.length + ' run-together with label');
        }
    });

    await test('partial-window checksum: 13, 14 and 24-word runs that hold a valid window only block the relay', async function () {
        const rr = rng(77);
        let cases = [], tries = 0;
        while (cases.length < 9 && tries++ < 5000) {
            const n = [13, 14, 24][cases.length % 3];
            const c = distinctWords(rr, n, n === 14 ? 6 : 3);
            if (!anyWindowValid(c)) continue;
            // the whole run itself must not be a valid checksum phrase
            if ([12, 15, 18, 21, 24].indexOf(c.length) !== -1 && sg.validChecksum(c)) continue;
            cases.push(c);
        }
        assert.strictEqual(cases.length, 9);
        for (const c of cases) {
            const t = c.join('');
            const s = sg.scan(t);
            if (!s.hit) continue; // not read as a run-together phrase at all
            assert.strictEqual(s.lock, false, 'partial window does not lock, ' + c.length + ' words');
            assert.strictEqual(client.scan(t).lock, false, 'client');
            assert.ok(skipped('global_chat', t), 'relay blocked');
            const out = await run([['global_chat', t]]);
            assert.deepStrictEqual({ left: out.left, locked: out.locked }, { left: 1, locked: false });
        }
    });

    await test('admin alert for blocked-but-not-locked hits: once per sender per hour, no list words in the text', async function () {
        const out = await run([['global_chat', X.join('')]]);
        assert.deepStrictEqual({ left: out.left, locked: out.locked }, { left: 1, locked: false });
        assert.strictEqual(out.notes.length, 1, 'one alert');
        const text = out.notes[0];
        assert.ok(text.indexOf('message m0') !== -1, 'message id');
        assert.ok(text.indexOf('pa\u2026r') !== -1, 'masked sender');
        assert.ok(text.indexOf('patplayer') === -1, 'no full name');
        // The alert template uses only words outside the BIP39 list. The
        // masked sender and message id are checked apart from the template.
        // No word of the posted run, spaced or joined, appears in the alert.
        // (The fixed template names the reason in general words, as the other
        // seed alerts do.)
        const low = text.toLowerCase();
        assert.ok(low.indexOf(X.join('')) === -1, 'no joined run');
        X.forEach(function (w) { assert.ok(text.indexOf(w) === -1, 'no posted word'); });
        // same sender again within the hour: no second alert
        const db = out.db;
        db.docs['global_chat/m9'] = { uid: UID, name: 'Pat', text: X.slice().reverse().join('') };
        await out.g.handleMessage({ channel: 'global_chat', ref: db.doc('global_chat/m9'), data: db.docs['global_chat/m9'], senderUid: UID, ids: ['m9'], atMs: 1700000010000, freshCreate: true });
        const notes2 = Object.keys(db.docs).filter(function (p) { return p.indexOf('admin_notifications/') === 0; });
        assert.strictEqual(notes2.length, 1, 'rate limited');
        // another sender gets its own alert
        db.docs['users/user_other2'] = { username: 'otherperson' };
        db.docs['global_chat/m8'] = { uid: 'user_other2', name: 'Other', text: X.join('') };
        await out.g.handleMessage({ channel: 'global_chat', ref: db.doc('global_chat/m8'), data: db.docs['global_chat/m8'], senderUid: 'user_other2', ids: ['m8'], atMs: 1700000010000, freshCreate: true });
        const notes3 = Object.keys(db.docs).filter(function (p) { return p.indexOf('admin_notifications/') === 0; });
        assert.strictEqual(notes3.length, 2, 'other sender alerted');
        // a locking hit does not use the held alert
        const lk = await run([['global_chat', V.join(' ')]]);
        assert.ok(lk.notes.every(function (n) { return n.indexOf('kept out of the relay') === -1; }), 'no held alert on lock');
    });

    await test('long bracket text finishes fast', function () {
        const inputs = ['['.repeat(100000), 'a['.repeat(50000), '[a]('.repeat(25000), '[a](https://'.repeat(8000)];
        inputs.forEach(function (t) {
            const t0 = Date.now();
            sg.scan(t); client.scan(t);
            const ms = Date.now() - t0;
            assert.ok(ms < 2000, 'took ' + ms + ' ms for ' + t.slice(0, 12));
        });
        const t1 = Date.now();
        sg.scan('['.repeat(100000));
        assert.ok(Date.now() - t1 < 500, '100k [ took ' + (Date.now() - t1) + ' ms');
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
