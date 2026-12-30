#!/usr/bin/env node
'use strict';
// Report alert emails: one trigger on reports/{reportId} covers every report
// type. The mail sender is stubbed; no real email is sent.
const assert = require('assert');
const alerts = require('../functions/src/reportAlerts');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('\u2705 ' + name); passed++; }
    catch (e) { console.log('\u274C ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); failed++; }
}

function memDb() {
    const store = {};
    function doc(p) {
        return {
            path: p,
            set: async function (d) { store[p] = Object.assign({}, d); },
        };
    }
    return {
        store: store,
        db: {
            collection: function (c) { return { doc: function (id) { return doc(c + '/' + id); } }; },
            runTransaction: async function (fn) {
                const writes = [];
                await fn({
                    get: async function (ref) { const d = store[ref.path]; return { exists: d !== undefined, data: function () { return d; } }; },
                    set: function (ref, d) { writes.push([ref.path, d]); },
                });
                writes.forEach(function (w) { store[w[0]] = Object.assign({}, w[1]); });
            },
        },
    };
}

function event(id, data) {
    return { params: { reportId: id }, data: { id: id, data: function () { return data; } } };
}

const TYPES = {
    profile: { reporterUid: 'reporterAAAA1111', reportedUid: 'reportedBBBB2222', reportedName: 'Bob', reason: 'spam', status: 'pending' },
    faction_chat: { source: 'faction_chat', faction: 'cyber_hornets', messageId: 'm1', messageText: 'bad words here', reporterUid: 'reporterAAAA1111', reportedUid: 'reportedBBBB2222', reason: 'harassment' },
    guild_chat: { source: 'guild_chat', guildId: 'g1', messageId: 'm2', messageText: 'scam link', reporterUid: 'reporterAAAA1111', reportedUid: 'reportedBBBB2222', reason: 'scam' },
    guild: { source: 'guild', guildId: 'g1', guildField: 'name', guildName: 'Bitcoin Quest Mods', reporterUid: 'reporterAAAA1111', reason: 'impersonation' },
    pvp_private_room: { source: 'pvp_private_room', serverWritten: true, roomId: 'r1', messageId: 'm3', contextMessages: [{ id: 'm3', text: 'room message' }], reporterUid: 'reporterAAAA1111', reportedUid: 'reportedBBBB2222', reason: 'other' },
};

(async function main() {
    for (const kind of Object.keys(TYPES)) {
        await test('alert: a new ' + kind + ' report sends exactly one email; a duplicate delivery sends none', async function () {
            const m = memDb();
            const sent = [];
            const h = alerts.createReportAlerts({ db: m.db, sendMail: async function (msg) { sent.push(msg); } });
            const r1 = await h.onReportCreated(event('rep_' + kind, TYPES[kind]));
            const r2 = await h.onReportCreated(event('rep_' + kind, TYPES[kind]));
            assert.strictEqual(r1.sent, true);
            assert.strictEqual(r2.sent, false);
            assert.strictEqual(r2.reason, 'duplicate');
            assert.strictEqual(sent.length, 1);
            const msg = sent[0];
            assert.strictEqual(msg.to, 'info.603btc@gmail.com');
            assert.ok(msg.text.indexOf('reporterAAAA1111') === -1 && msg.text.indexOf('reportedBBBB2222') === -1);
            assert.ok(msg.text.indexOf('repo...') !== -1);
            assert.ok(msg.text.indexOf('Admin queue: https://console.firebase.google.com/project/bitcoin-education-archive/firestore/databases/-default-/data/~2Freports') !== -1);
            const snip = msg.text.split('Snippet: ')[1].split('\n')[0];
            assert.ok(snip.length <= 83);
            if (kind === 'guild') assert.ok(snip.indexOf('Bitcoin Quest Mods') !== -1);
            if (kind === 'pvp_private_room') assert.ok(snip.indexOf('room message') !== -1);
        });
    }

    await test('alert: rate-limited reports are never stored, so no alert; failed sends are not retried into spam', async function () {
        const m = memDb();
        let calls = 0;
        const h = alerts.createReportAlerts({ db: m.db, sendMail: async function () { calls++; throw new Error('smtp down'); } });
        const r = await h.onReportCreated(event('rep_fail', TYPES.profile));
        assert.strictEqual(r.sent, false);
        const again = await h.onReportCreated(event('rep_fail', TYPES.profile));
        assert.strictEqual(again.reason, 'duplicate');
        assert.strictEqual(calls, 1);
    });

    await test('alert: long snippets are cut to about 80 chars and emails in text are redacted', function () {
        const mail = alerts.buildAlertEmail({ source: 'faction_chat', reason: 'spam', messageText: 'mail me at someone@example.com ' + 'y'.repeat(150) }, 'abcdef123');
        const snip = mail.text.split('Snippet: ')[1].split('\n')[0];
        assert.ok(snip.length <= 83, String(snip.length));
        assert.ok(mail.text.indexOf('someone@example.com') === -1);
        assert.ok(mail.text.indexOf('abcdef123') === -1);
    });

    function digests(sent) {
        return sent.filter(function (x) { return x.subject.indexOf('Report digest') === 0; });
    }
    function individuals(sent) {
        return sent.filter(function (x) { return x.subject.indexOf('New report') === 0; });
    }

    await test('M1b flood: one reporter gets at most 5 alert emails a day, then one digest with the final count', async function () {
        const m = memDb();
        const sent = [];
        let clock = Date.UTC(2027, 0, 4, 10, 5, 0);
        const h = alerts.createReportAlerts({ db: m.db, nowMs: function () { return clock; }, sendMail: async function (msg) { sent.push(msg); } });
        for (let i = 0; i < 40; i++) {
            await h.onReportCreated(event('flood_' + i, Object.assign({}, TYPES.profile, { reportedUid: 'target' + i })));
            clock += 1000;
        }
        assert.strictEqual(individuals(sent).length, 5);
        assert.strictEqual(digests(sent).length, 0);
        assert.strictEqual(m.store['report_alert_state/_global'].digestCount, 35);
        // Next hour: the first report sends the previous hour's final count.
        clock += 60 * 60 * 1000;
        await h.onReportCreated(event('flood_next_0', TYPES.profile));
        let digest = digests(sent);
        assert.strictEqual(digest.length, 1);
        assert.strictEqual(digest[0].subject, 'Report digest: 35 more reports');
        assert.ok(digest[0].text.indexOf('35 more reports, see the queue.') === 0, digest[0].text);
        assert.ok(digest[0].html.indexOf('35 more reports, see the queue.') !== -1);
        assert.strictEqual(digest[0].to, 'info.603btc@gmail.com');
        assert.strictEqual(individuals(sent).length, 5);
        // One held report gives a singular digest.
        clock += 60 * 60 * 1000;
        await h.onReportCreated(event('flood_next_1', TYPES.profile));
        digest = digests(sent);
        assert.strictEqual(digest.length, 2);
        assert.strictEqual(digest[1].subject, 'Report digest: 1 more report');
        assert.ok(digest[1].text.indexOf('1 more report, see the queue.') === 0, digest[1].text);
        assert.ok(digest[1].html.indexOf('1 more report, see the queue.') !== -1);
        await h.onReportCreated(event('flood_next_1', TYPES.profile));
        assert.strictEqual(digests(sent).length, 2);
        // Next day: alerts resume and the remaining digest goes out once.
        clock += 24 * 60 * 60 * 1000;
        await h.onReportCreated(event('flood_day2', TYPES.profile));
        assert.strictEqual(individuals(sent).length, 6);
        assert.strictEqual(digests(sent).length, 3);
        clock += 60 * 60 * 1000;
        await h.onReportCreated(event('flood_day2_b', TYPES.profile));
        assert.strictEqual(digests(sent).length, 3);
    });

    await test('M1b global cap: 20 alert emails an hour across reporters, then one digest', async function () {
        const m = memDb();
        const sent = [];
        let clock = Date.UTC(2027, 0, 4, 12, 0, 0);
        const h = alerts.createReportAlerts({ db: m.db, nowMs: function () { return clock; }, sendMail: async function (msg) { sent.push(msg); } });
        for (let i = 0; i < 35; i++) {
            await h.onReportCreated(event('glob_' + i, Object.assign({}, TYPES.faction_chat, { reporterUid: 'reporter_' + i })));
        }
        assert.strictEqual(individuals(sent).length, 20);
        assert.strictEqual(sent.length, 20);
        // A duplicate delivery of a capped report changes nothing.
        await h.onReportCreated(event('glob_30', TYPES.faction_chat));
        assert.strictEqual(sent.length, 20);
        clock += 3 * 60 * 60 * 1000;
        await h.onReportCreated(event('glob_later', Object.assign({}, TYPES.profile, { reporterUid: 'later_reporter' })));
        assert.strictEqual(digests(sent).length, 1);
        assert.strictEqual(digests(sent)[0].subject, 'Report digest: 15 more reports');
        assert.strictEqual(sent.length, 22);
    });

    await test('M1b a failed digest send is not retried', async function () {
        const m = memDb();
        const calls = [];
        let clock = Date.UTC(2027, 0, 4, 12, 0, 0);
        const h = alerts.createReportAlerts({ db: m.db, nowMs: function () { return clock; }, sendMail: async function (msg) {
            calls.push(msg.subject);
            if (msg.subject.indexOf('Report digest') === 0) throw new Error('smtp down');
        } });
        for (let i = 0; i < 8; i++) await h.onReportCreated(event('fail_' + i, TYPES.profile));
        assert.strictEqual(calls.length, 5);
        clock += 60 * 60 * 1000;
        for (let i = 0; i < 3; i++) await h.onReportCreated(event('fail_later_' + i, TYPES.profile));
        assert.deepStrictEqual(calls.slice(5), ['Report digest: 3 more reports']);
    });

    await test('digest from an earlier state that was already sent is not sent again', async function () {
        const m = memDb();
        const clock = Date.UTC(2027, 0, 4, 13, 0, 0);
        m.store['report_alert_state/_global'] = { hour: Math.floor(clock / 3600000) - 1, hourCount: 20, digestHour: Math.floor(clock / 3600000) - 1, digestCount: 4, digestSent: true };
        const sent = [];
        const h = alerts.createReportAlerts({ db: m.db, nowMs: function () { return clock; }, sendMail: async function (msg) { sent.push(msg); } });
        await h.onReportCreated(event('legacy', TYPES.profile));
        assert.strictEqual(digests(sent).length, 0);
        assert.strictEqual(individuals(sent).length, 1);
    });

    await test('L4 snippet strips phone numbers and links as well as emails', function () {
        const out = alerts.snippet('call 603-555-0142 or +1 (603) 555 0142 see https://evil.example/x www.bad.com bob@example.com');
        assert.ok(out.indexOf('555') === -1, out);
        assert.ok(out.indexOf('evil.example') === -1 && out.indexOf('bad.com') === -1, out);
        assert.ok(out.indexOf('bob@example.com') === -1, out);
        assert.ok(alerts.snippet('won 21 sats in 2026').indexOf('21 sats') !== -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})().catch(function (e) { console.error(e); process.exit(1); });
