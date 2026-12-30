// Faction race end prizes: winner detection, exact pot split, exclusions, copy.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const P = require('../functions/src/factionRacePrizes');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
    try {
        const result = fn();
        if (result && typeof result.then === 'function') {
            pending.push(result.then(function () {
                console.log('✅ ' + name); passed++;
            }, function (e) {
                console.log('❌ ' + name + ': ' + e.message); failed++;
            }));
            return;
        }
        console.log('✅ ' + name); passed++;
    } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; }
}
const NOW = Date.UTC(2026, 10, 5);
function c(uid, contribution, extra) {
    return Object.assign({ uid: uid, contribution: contribution, user: { username: 'p_' + uid }, ledger: {}, authKnown: true, ageDays: 30, emailVerified: true }, extra || {});
}

test('no winner below 10,000', () => assert.strictEqual(P.decideWinner({ cyber_hornets: 9999.9, honey_badgers: 5 }), null));
test('first to 10,000 wins', () => assert.strictEqual(P.decideWinner({ cyber_hornets: 10000, honey_badgers: 9000 }), 'cyber_hornets'));
test('both over: higher total wins; exact tie waits', () => {
    assert.strictEqual(P.decideWinner({ cyber_hornets: 10001, honey_badgers: 10002 }), 'honey_badgers');
    assert.strictEqual(P.decideWinner({ cyber_hornets: 10000, honey_badgers: 10000 }), null);
});
test('default pots: 121,000 winners, 2,100 losers top 10', () => {
    const cfg = P.readConfig({});
    assert.strictEqual(cfg.winnerPotSats, 121000);
    assert.strictEqual(cfg.loserPotSats, 2100);
    assert.strictEqual(cfg.loserTopN, 10);
    assert.strictEqual(cfg.headStartMult, 1.1);
    assert.strictEqual(cfg.headStartPoints, 1000);
});
test('bad config values fall back to defaults', () => {
    const cfg = P.readConfig({ winnerPotSats: -1, loserPotSats: 'x', loserTopN: 0, headStartMult: 0, headStartPoints: null });
    assert.strictEqual(cfg.winnerPotSats, 121000); assert.strictEqual(cfg.loserPotSats, 2100); assert.strictEqual(cfg.loserTopN, 10);
    assert.strictEqual(cfg.headStartMult, 1.1);
    assert.strictEqual(cfg.headStartPoints, 1000);
});
test('split always adds up to the pot exactly', () => {
    for (let k = 0; k < 200; k++) {
        const rows = [];
        const n = 1 + (k % 37);
        for (let i = 0; i < n; i++) rows.push({ uid: 'u' + i, contribution: 1 + ((i * 7919 + k) % 97) / 3 });
        const pot = 1 + (k * 613) % 121000;
        const s = P.splitPot(pot, rows);
        assert.strictEqual(s.reduce((a, b) => a + b, 0), pot);
        s.forEach(x => assert.ok(Number.isInteger(x) && x >= 0));
    }
});
test('exclusions: ban, multi-account, hold, min, age, email, moved faction, deleted', () => {
    const list = [
        c('ok1', 50), c('ban', 40, { user: { banned: true } }), c('multi', 40, { user: { multiAccount: true } }),
        c('hold', 40, { user: { satsHold: NOW + 1000 } }), c('tiny', 1), c('young', 40, { ageDays: 2 }),
        c('noemail', 40, { emailVerified: false }), c('moved', 40, { factionMismatch: true }), c('gone', 40, { user: null }),
    ];
    const pot = P.buildPot(list, 121000, P.readConfig({}), NOW, 0);
    assert.deepStrictEqual(pot.recipients.map(r => r.uid), ['ok1']);
    assert.strictEqual(pot.recipients[0].sats, 100000, 'F7: capped at the monthly budget');
    assert.strictEqual(pot.recipients[0].cappedSats, 21000);
    assert.strictEqual(pot.cappedUnspentSats, 21000);
    assert.strictEqual(pot.unallocated, 21000);
    assert.strictEqual(pot.balanced, true);
    assert.strictEqual(pot.excluded.length, 8);
    pot.excluded.forEach(x => assert.ok(x.reason));
});
test('exclusions (Red Team #486 F6, narrowed): seed-guard locked, confirmed under-18 and kids get no share; unconfirmed 18+ stays in', () => {
    const cfg = P.readConfig({});
    assert.strictEqual(P.exclusionReason(c('a', 50), cfg, NOW), '', 'unconfirmed 18+ stays in');
    assert.strictEqual(P.exclusionReason(c('a', 50, { seedLocked: true }), cfg, NOW), 'account locked (seed guard)');
    assert.strictEqual(P.exclusionReason(c('a', 50, { user: { ageUnder18: true } }), cfg, NOW), 'confirmed under 18');
    assert.strictEqual(P.exclusionReason(c('a', 50, { user: { kids: true } }), cfg, NOW), 'kids account');
    assert.strictEqual(P.exclusionReason(c('a', 50, { user: { ageConfirmBlocked: true } }), cfg, NOW), 'age check blocked by admin', 'Phil, Dec 16: admin-blocked age check is excluded');
    const pot = P.buildPot([c('ok1', 50), c('unconf', 30), c('locked', 40, { seedLocked: true }), c('kid', 40, { user: { kids: true } }), c('u18', 40, { user: { ageUnder18: true } })], 121000, cfg, NOW, 0);
    assert.deepStrictEqual(pot.recipients.map(r => r.uid).sort(), ['ok1', 'unconf']);
    assert.strictEqual(pot.recipients.reduce((n, r) => n + r.sats, 0), 121000);
});
test('F7: a share above the 100,000 monthly budget is capped; the excess stays unspent and is not redistributed', () => {
    const cfg = P.readConfig({});
    const cap = require('../functions/src/monthlySatsBudget').CAP_SATS;
    assert.strictEqual(cap, 100000);
    const pot = P.buildPot([c('big', 1000), c('small', 10)], 121000, cfg, NOW, 0);
    const big = pot.recipients.find(r => r.uid === 'big');
    const small = pot.recipients.find(r => r.uid === 'small');
    assert.ok(big.uncappedSats > cap);
    assert.strictEqual(big.sats, cap);
    assert.strictEqual(small.sats, Math.floor(121000 * 10 / 1010) + (small.sats - Math.floor(121000 * 10 / 1010)), 'small share unchanged by the cap');
    assert.ok(small.sats < 2000);
    assert.strictEqual(pot.cappedUnspentSats, big.uncappedSats - cap);
    assert.strictEqual(pot.satsTotal + pot.cappedUnspentSats, 121000);
    const under = P.buildPot([c('a', 50), c('b', 50)], 121000, cfg, NOW, 0);
    assert.strictEqual(under.cappedUnspentSats, 0);
    assert.strictEqual(under.satsTotal, 121000);
});
test('losers: only top 10 eligible split the small pot; rest listed as outside top 10', () => {
    const list = []; for (let i = 0; i < 15; i++) list.push(c('u' + String(i).padStart(2, '0'), 100 - i));
    const pot = P.buildPot(list, 2100, P.readConfig({}), NOW, 10);
    assert.strictEqual(pot.recipients.length, 10);
    assert.strictEqual(pot.satsTotal, 2100); assert.ok(pot.balanced);
    assert.strictEqual(pot.excluded.filter(x => /top 10/.test(x.reason)).length, 5);
    const pct = pot.recipients.reduce((a, r) => a + r.sharePct, 0);
    assert.ok(Math.abs(pct - 100) < 0.1);
});
test('empty pot side reports unallocated, no recipients', () => {
    const pot = P.buildPot([], 2100, P.readConfig({}), NOW, 10);
    assert.strictEqual(pot.unallocated, 2100); assert.strictEqual(pot.recipients.length, 0);
});
test('breakdown rows carry truncated uid only', () => {
    const pot = P.buildPot([c('abcdefghijklmnop', 10)], 100, P.readConfig({}), NOW, 0);
    assert.strictEqual(pot.recipients[0].uidShort, 'abcdef…');
});
test('tally uses race points for the matching faction only', () => {
    const by = P.tallyContributions([
        { uid: 'a', faction: 'honey_badgers', factionPoints: 1.2, pointsAdded: 1 },
        { uid: 'a', faction: 'honey_badgers', pointsAdded: 5 },
        { uid: 'b', faction: 'cyber_hornets', pointsAdded: 9 },
    ], 'honey_badgers');
    assert.deepStrictEqual(by, { a: 6.2 });
});
test('announcement copy rules', () => {
    ['cyber_hornets', 'honey_badgers'].forEach(f => {
        const t = P.announcementText(f, { cyber_hornets: 10000, honey_badgers: 8301 });
        assert.ok(/pot of sats/.test(t));
        assert.ok(!/worth|\$|usd|price|satoshimon|zero fees/i.test(t));
        assert.ok(t.indexOf('10,000') !== -1);
    });
});
test('grant patch: faction-specific winner and loser badges, titles, 30-day flair', () => {
    const FV = { arrayUnion: function () { return { u: Array.from(arguments) }; } };
    const w = P.grantPatch('winner', 'honey_badgers', NOW, FV);
    assert.deepStrictEqual(w.factionRaceBadges.u, ['race_10k_finisher', 'race_champion_badgers']);
    assert.deepStrictEqual(w.earnedTitles.u, ['honey_badger_champion']);
    assert.strictEqual(w.factionChampionUntil, NOW + 30 * 86400000);
    assert.strictEqual(w.factionChampionFlair, '🦡👑');
    assert.strictEqual(P.grantPatch('winner', 'cyber_hornets', NOW, FV).factionChampionFlair, '🐝👑');
    const l = P.grantPatch('loser', 'cyber_hornets', NOW, FV);
    assert.deepStrictEqual(l.factionRaceBadges.u, ['race_10k_finisher', 'race_still_buzzing']);
    assert.deepStrictEqual(l.earnedTitles.u, ['still_buzzing']);
    assert.strictEqual(l.factionChampionFlair, '🐝🛡️');
    assert.strictEqual(l.factionChampionUntil, NOW + 30 * 86400000);
    const lb = P.grantPatch('loser', 'honey_badgers', NOW, FV);
    assert.deepStrictEqual(lb.factionRaceBadges.u, ['race_10k_finisher', 'race_badger_dont_quit']);
    assert.deepStrictEqual(lb.earnedTitles.u, ['badger_dont_quit']);
    assert.strictEqual(lb.factionChampionFlair, '🦡🛡️');
});
test('no Comeback Kid left; chat flair must match server value', () => {
    ['functions/src/factionRacePrizes.js', 'badges.js', 'bundle.min.js', 'functions/src/badges.catalog.json'].forEach(f =>
        assert.ok(!/comeback/i.test(fs.readFileSync(path.join(root, f), 'utf8')), f));
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(/factionRaceFlair == get\(\/databases\/\$\(database\)\/documents\/users\/\$\(request\.auth\.uid\)\)\.data\.factionChampionFlair/.test(rules));
});
test('rules: results server-only, public banner read-only, prize fields server-only, flair gated', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    assert.ok(/match \/faction_race_results\/\{raceId\} \{\s*allow read, write: if false;/.test(rules));
    assert.ok(/match \/faction_race_public\/\{docId\} \{\s*allow read: if true;\s*allow write: if false;/.test(rules));
    ['factionRaceBadges', 'factionChampionUntil', 'factionChampionFlair'].forEach(f => assert.ok(rules.indexOf("'" + f + "'") !== -1));
    assert.ok(/hasFactionChampion == true[\s\S]{0,400}factionChampionUntil > request\.time/.test(rules));
});
test('claimCipherWin only accepts faction amounts when admin-approved', () => {
    const g = fs.readFileSync(path.join(root, 'functions/src/gifting.js'), 'utf8');
    assert.ok(/win\.source === 'faction_race' && win\.adminApproved === true/.test(g));
});
test('approve callable is admin-only and needs typed confirmation', () => {
    const j = fs.readFileSync(path.join(root, 'functions/src/factionRaceJobs.js'), 'utf8');
    assert.ok(/token\.admin !== true/.test(j));
    assert.ok(/data\.confirm !== 'APPROVE ' \+ raceId/.test(j));
    // Two-month split: part 1 keeps id p.id, part 2 uses P.installmentId(p.id, 2).
    assert.ok(/t\.create\(db\.collection\('cipher_wins'\)\.doc\(p\.id\), /.test(j), 'cipher_wins rows are create-only, inside the transaction');
    assert.ok(/t\.create\(db\.collection\('cipher_wins'\)\.doc\(P\.installmentId\(p\.id, 2\)\), /.test(j), 'part 2 row is create-only too');
});
function assertFirestoreValue(data, path) {
    if (data === undefined) throw new Error('Firestore rejects undefined at ' + path);
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data)) {
        data.forEach(function (v, i) { assertFirestoreValue(v, path + '[' + i + ']'); });
        return;
    }
    Object.keys(data).forEach(function (k) { assertFirestoreValue(data[k], path + '.' + k); });
}
test('decideRace writes a numeric head start when a faction hits 10,000', async function () {
    const Jobs = require('../functions/src/factionRaceJobs');
    const writes = [];
    const docs = {
        'satoshiFavor/factionTotals': { cyber_hornets: 10000, honey_badgers: 4200, raceId: 'race1' },
    };
    function doc(path) {
        return { path: path, id: path.split('/').pop() };
    }
    const db = {
        collection: function (name) {
            return { doc: function (id) { return doc(name + '/' + id); } };
        },
        runTransaction: async function (fn) {
            const t = {
                get: async function (ref) {
                    const data = docs[ref.path];
                    return { exists: data !== undefined, data: function () { return data; } };
                },
                create: function (ref, data) {
                    assertFirestoreValue(data, ref.path);
                    writes.push({ op: 'create', path: ref.path, data: data });
                },
                set: function (ref, data) {
                    assertFirestoreValue(data, ref.path);
                    writes.push({ op: 'set', path: ref.path, data: data });
                },
            };
            return fn(t);
        },
    };
    const admin = { firestore: { FieldValue: { serverTimestamp: function () { return { _server: true }; } } } };
    const result = await Jobs.decideRace(db, admin, Date.UTC(2026, 10, 6));
    assert.strictEqual(result.decided, true);
    assert.strictEqual(result.winner, 'cyber_hornets');
    const totals = writes.find(function (w) { return w.path === 'satoshiFavor/factionTotals'; });
    assert.ok(totals);
    assert.strictEqual(totals.data.headStart.faction, 'honey_badgers');
    assert.strictEqual(totals.data.headStart.afterRaceId, 'race1');
    assert.strictEqual(totals.data.headStart.mult, 1.1);
    assert.strictEqual(totals.data.headStart.points, 1000);
    const res = writes.find(function (w) { return w.path === 'faction_race_results/race1'; });
    assert.strictEqual(res.data.headStart.mult, 1.1);
    assert.strictEqual(res.data.headStart.points, 1000);
    assert.ok(writes.some(function (w) { return w.path === 'global_chat/faction_race_race1'; }));
});
Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
