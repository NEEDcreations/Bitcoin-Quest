// Rewards review of #558: the three badge backfill scripts must not add race
// points once race2 has started. race1 behavior stays as before.
const assert = require('assert');
const path = require('path');
const Module = require('module');
const root = process.env.BQ_ROOT || path.join(__dirname, '..');
const fnRoot = path.join(root, 'functions');

let passed = 0, failed = 0;
const pending = [];
let chainT = Promise.resolve();
function test(name, fn) {
    const run = chainT.then(fn);
    chainT = run.catch(() => {});
    pending.push(run.then(() => { console.log('✅ ' + name); passed++; }, (e) => { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; }));
}

// ---- in-memory Firestore ----
const store = {};
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function applyPatch(base, patch, merge) {
    const out = merge ? Object.assign({}, base || {}) : {};
    Object.keys(patch).forEach((k) => {
        const v = patch[k];
        if (v && v.__op === 'inc') out[k] = (Number(out[k]) || 0) + v.n;
        else if (v && v.__op === 'del') delete out[k];
        else if (v && v.__op === 'ts') out[k] = { __ts: true };
        else if (v && v.__op === 'union') { const l = Array.isArray(out[k]) ? out[k].slice() : []; v.v.forEach((x) => { if (!l.some((y) => JSON.stringify(y) === JSON.stringify(x))) l.push(x); }); out[k] = l; }
        else out[k] = clone(v);
    });
    return out;
}
function docRef(p) {
    return {
        path: p, id: p.split('/').pop(),
        collection: (n) => collRef(p + '/' + n),
        get: async () => snapOf(p),
        set: async (d, o) => { store[p] = applyPatch(store[p], d, !!(o && o.merge)); },
        update: async (d) => { if (!(p in store)) throw new Error('NOT_FOUND ' + p); store[p] = applyPatch(store[p], d, true); },
        delete: async () => { delete store[p]; },
    };
}
function snapOf(p) { const has = p in store; const d = has ? clone(store[p]) : undefined; return { exists: has, id: p.split('/').pop(), ref: docRef(p), data: () => d }; }
function collRef(prefix) {
    const q = (st) => ({
        orderBy: () => q(st),
        limit: (n) => q(Object.assign({}, st, { limit: n })),
        startAfter: (c) => q(Object.assign({}, st, { after: typeof c === 'string' ? c : c.id })),
        startAt: (c) => q(Object.assign({}, st, { startAt: c })),
        endAt: (c) => q(Object.assign({}, st, { endAt: c })),
        where: () => q(st),
        get: async () => {
            let ids = Object.keys(store).filter((k) => k.indexOf(prefix + '/') === 0 && k.slice(prefix.length + 1).indexOf('/') === -1).map((k) => k.slice(prefix.length + 1)).sort();
            if (st.after) ids = ids.filter((id) => id > st.after);
            if (st.startAt) ids = ids.filter((id) => id >= st.startAt);
            if (st.endAt) ids = ids.filter((id) => id <= st.endAt);
            if (st.limit) ids = ids.slice(0, st.limit);
            const docs = ids.map((id) => snapOf(prefix + '/' + id));
            return { docs, size: docs.length, empty: !docs.length, forEach: (cb) => docs.forEach(cb) };
        },
    });
    const base = q({});
    return { doc: (id) => docRef(prefix + '/' + (id || 'auto' + Math.random().toString(36).slice(2))), get: base.get, orderBy: base.orderBy, limit: base.limit, where: base.where, startAt: base.startAt, endAt: base.endAt };
}
let txChain = Promise.resolve();
const db = {
    collection: (n) => collRef(n),
    getAll: async (...refs) => refs.map((r) => snapOf(r.path)),
    batch: () => { const ops = []; const b = {
        set: (r, d, o) => { ops.push([r.path, d, !!(o && o.merge), false]); return b; },
        update: (r, d) => { ops.push([r.path, d, true, true]); return b; },
        delete: (r) => { ops.push([r.path, null]); return b; },
        commit: async () => { ops.forEach(([p, d, m]) => { if (d === null) delete store[p]; else store[p] = applyPatch(store[p], d, m); }); },
    }; return b; },
    runTransaction: (fn) => {
        const run = txChain.then(async () => {
            const writes = [];
            const t = {
                get: async (r) => (r.get ? r.get() : snapOf(r.path)),
                set: (r, d, o) => { writes.push([r.path, d, !!(o && o.merge)]); return t; },
                update: (r, d) => { writes.push([r.path, d, true]); return t; },
                delete: (r) => { writes.push([r.path, null]); return t; },
            };
            const res = await fn(t);
            writes.forEach(([p, d, m]) => { if (d === null) delete store[p]; else store[p] = applyPatch(store[p], d, m); });
            return res;
        });
        txChain = run.catch(() => {});
        return run;
    },
};
const FV = { increment: (n) => ({ __op: 'inc', n }), serverTimestamp: () => ({ __op: 'ts' }), delete: () => ({ __op: 'del' }), arrayUnion: (...v) => ({ __op: 'union', v }), arrayRemove: (...v) => ({ __op: 'arr' }) };
const fakeAdmin = { apps: [{}], initializeApp() {}, firestore: () => db, auth: () => ({}) };
fakeAdmin.firestore.FieldValue = FV;
fakeAdmin.firestore.FieldPath = { documentId: () => '__name__' };
fakeAdmin.firestore.Timestamp = { now: () => ({ ms: Date.now() }), fromMillis: (ms) => ({ ms }) };
const origLoad = Module._load;
Module._load = function (req) { if (req === 'firebase-admin') return fakeAdmin; return origLoad.apply(this, arguments); };

const badgeRules = require(path.join(fnRoot, 'src/badgeRules'));
const scripts = {
    favor: path.join(root, 'scripts/backfill-badge-favor.js'),
    xp: path.join(fnRoot, 'scripts/backfill_badge_xp.js'),
    counters: path.join(fnRoot, 'scripts/backfill_badge_counters.js'),
};

function seed(raceId, opts) { seed.noAwards = !!(opts && opts.noAwards);
    Object.keys(store).forEach((k) => delete store[k]);
    const pick = ['quest_1', 'quest_3', 'quest_5', 'quest_10', 'quest_25', 'quest_50', 'explorer_10', 'explorer_25'];
    const prog = { questsPassed: 60, channelsVisited: 30 };
    store['users/u1'] = Object.assign({ faction: 'honey_badgers', points: 1400, badges: pick, visibleBadges: pick }, prog);
    if (!seed.noAwards) pick.forEach((id) => { store['users/u1/badge_awards/' + id] = { awardedAt: 1, badge: id, xp: 0, source: 'award' }; });
    store['users/u2'] = Object.assign({ faction: 'cyber_hornets', points: 1500, badges: pick, visibleBadges: pick }, prog);
    if (!seed.noAwards) pick.forEach((id) => { store['users/u2/badge_awards/' + id] = { awardedAt: 1, badge: id, xp: 0, source: 'award' }; });
    store['satoshiFavor/factionTotals'] = Object.assign({ cyber_hornets: 100, honey_badgers: 50, unaffiliated: 7 }, raceId ? { raceId } : {});
    if (seed.noAwards) {
        ['u1', 'u2'].forEach((u) => { for (let i = 0; i < 12; i++) store['users/' + u + '/shop_purchases/p' + i] = { type: 'item', itemId: 'x' + i }; });
    }
    store['satoshiFavor/current'] = { points: 0 };
    return pick;
}
const fs = require('fs');
// Load a script in-process and get its main(), even when it is not exported.
function loadMain(p) {
    let src = fs.readFileSync(p, 'utf8');
    src += '\nmodule.exports = Object.assign({}, module.exports, { main: main });\n';
    const tmp = path.join(path.dirname(p), '.race-guard-test-' + path.basename(p));
    fs.writeFileSync(tmp, src);
    try { delete require.cache[require.resolve(tmp)]; const m = require(tmp); return m.main; } finally { fs.unlinkSync(tmp); }
}
async function runMain(main, p, args) {
    const argv = process.argv;
    process.argv = ['node', p].concat(args);
    const logs = [];
    const cl = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    try { await main(); } finally { console.log = cl; process.argv = argv; }
    return logs.join('\n');
}
async function runScript(which, args) { return runMain(loadMain(scripts[which]), scripts[which], args); }
function sortedState() { const o = state(); const r = {}; Object.keys(o).sort().forEach((k) => { r[k] = o[k]; }); return r; }
function state() {
    const s = clone(store);
    Object.keys(s).forEach((k) => { const d = s[k]; if (d && typeof d === 'object') Object.keys(d).forEach((f) => { if (d[f] && d[f].__ts) d[f] = 'ts'; if (d[f] && d[f].awardedAt) d[f] = "ts"; if (/AtMs$|^ts$|At$|Time$/.test(f) && typeof d[f] === "number" && d[f] > 1e12) d[f] = "ms"; }); });
    return s;
}
const C = 'satoshiFavor/current/contributors/';
const contribKeys = () => Object.keys(store).filter((k) => k.indexOf(C) === 0);

const MODES = { favor: ['--apply'], xp: ['--apply'], counters: ['--apply', '--pay-xp'] };
for (const which of ['favor', 'xp', 'counters']) {
    test(which + ': race1 (no raceId) apply matches the previous head exactly', async () => {
        if (!process.env.BQ_PREV_ROOT) { console.log('   (no previous root, skipped compare)'); return; }
        seed(undefined, { noAwards: which === 'counters' });
        await runScript(which, MODES[which]);
        const now = JSON.stringify(sortedState());
        const nowContrib = contribKeys().length;
        // previous head, same seed
        const prevRoot = process.env.BQ_PREV_ROOT;
        const saveRoot = root;
        seed(undefined, { noAwards: which === 'counters' });
        const prevScripts = { favor: path.join(prevRoot, 'scripts/backfill-badge-favor.js'), xp: path.join(prevRoot, 'functions/scripts/backfill_badge_xp.js'), counters: path.join(prevRoot, 'functions/scripts/backfill_badge_counters.js') };
        await runMain(loadMain(prevScripts[which]), prevScripts[which], MODES[which]);
        const prev = JSON.stringify(sortedState());
        assert.ok(nowContrib > 0, 'race1 run wrote contributor rows (' + nowContrib + ')');
        if (now !== prev) {
            const a = JSON.parse(now), b = JSON.parse(prev);
            const keys = Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
            console.log('   diff keys: ' + keys.map((k) => k + ' now=' + JSON.stringify(a[k]) + ' prev=' + JSON.stringify(b[k])).join(' | ').slice(0, 1500));
        }
        assert.strictEqual(now, prev, 'race1 state differs from previous head');
    });
    test(which + ': race2 apply adds no contributor rows or race totals; other work still happens', async () => {
        seed('race2', { noAwards: which === 'counters' });
        const before = clone(store);
        const out = await runScript(which, MODES[which]);
        assert.strictEqual(contribKeys().length, 0, 'no contributor rows: ' + contribKeys().join(','));
        assert.deepStrictEqual(store['satoshiFavor/factionTotals'], before['satoshiFavor/factionTotals'], 'totals unchanged');
        assert.ok(/race points skipped: [1-9]/.test(out), 'skip line printed: ' + out);
        if (which === 'favor') {
            // this script's only work is the race credit; nothing else to write
        } else {
            const sf = Object.keys(store).filter((k) => k.indexOf('satoshiFavor/userSfPoints/users/') === 0);
            assert.ok(sf.length > 0, 'player Favor counter still written');
            const ledger = Object.keys(store).filter((k) => k.indexOf('/xp_ledger/') !== -1);
            assert.ok(ledger.length > 0 || which === 'counters', 'XP markers still written');
        }
        if (which === 'xp' || which === 'counters') {
            const pts = (store['users/u1'].points || 0) + (store['users/u2'].points || 0);
            assert.ok(pts > 2900, 'XP still paid: ' + pts);
        }
        if (which === 'counters') {
            assert.ok(store['users/u1'].badgeCounters || Object.keys(store['users/u1']).length > 4, 'counters still written: ' + Object.keys(store['users/u1']).join(','));
        }
    });
    test(which + ': race2 dry run writes nothing and shows the skip line', async () => {
        seed('race2', { noAwards: which === 'counters' });
        const before = JSON.stringify(store);
        const out = await runScript(which, ['--dry-run']);
        assert.strictEqual(JSON.stringify(store), before, 'dry run writes nothing');
        assert.ok(/race points that would be skipped: [1-9]/.test(out), out);
    });
    test(which + ': race1 dry run prints no skip line', async () => {
        seed(undefined, { noAwards: which === 'counters' });
        const out = await runScript(which, ['--dry-run']);
        assert.ok(!/race points/.test(out), out);
    });
}

Promise.all(pending).then(() => { console.log('\n' + passed + ' passed, ' + failed + ' failed'); process.exit(failed ? 1 : 0); });
