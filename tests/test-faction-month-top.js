'use strict';

// Each faction's top 10 of the closed month, saved by the monthly XP reset
// just before monthlyXP goes back to 0.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lb = require('../functions/src/lbPrizes');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push({ name: name, fn: fn }); }

const SAVE = 'faction_month_top/2026-M12';
const MONTH_END = new Date('2027-01-01T00:00:00.000Z');

const admin = {
    firestore: {
        FieldValue: {
            increment: function (n) { return { __inc: n }; },
            arrayUnion: function (v) { return { __arr: [v] }; },
            serverTimestamp: function () { return { __ts: true }; }
        },
        FieldPath: { documentId: function () { return '__name__'; } }
    }
};

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

function memoryDb(opts) {
    const o = opts || {};
    const store = {};
    const log = [];
    function apply(target, data) {
        Object.keys(data || {}).forEach(function (key) {
            const value = data[key];
            if (value && value.__inc != null) target[key] = (Number(target[key]) || 0) + value.__inc;
            else if (value && value.__arr) target[key] = (target[key] || []).concat(clone(value.__arr));
            else if (value && value.__ts) target[key] = 1;
            else target[key] = clone(value);
        });
    }
    function snap(p) {
        const exists = Object.prototype.hasOwnProperty.call(store, p);
        return { exists: exists, id: p.split('/').pop(), ref: ref(p), data: function () { return exists ? clone(store[p]) : undefined; } };
    }
    function set(p, data, options) {
        log.push({ op: 'set', path: p });
        if (options && options.merge && store[p]) apply(store[p], data);
        else { store[p] = {}; apply(store[p], data); }
    }
    function ref(p) {
        return {
            path: p,
            id: p.split('/').pop(),
            get: async function () { return snap(p); },
            set: async function (data, options) { set(p, data, options); },
            update: async function (data) {
                log.push({ op: 'update', path: p, zero: !!(data && (data.monthlyXP === 0 || data.weeklyXP === 0)) });
                if (!store[p]) throw new Error('missing ' + p);
                apply(store[p], data);
            },
            create: async function (data) {
                if (o.beforeCreate) await o.beforeCreate(store, p);
                if (Object.prototype.hasOwnProperty.call(store, p)) {
                    const err = new Error('Document already exists');
                    err.code = 6;
                    throw err;
                }
                log.push({ op: 'create', path: p });
                store[p] = {};
                apply(store[p], data);
            },
            collection: function (name) { return coll(p + '/' + name); }
        };
    }
    function coll(name) {
        const q = { name: name, order: null, dir: 'asc', lim: null, after: null };
        const api = {
            doc: function (id) { return ref(name + '/' + id); },
            orderBy: function (field, dir) { q.order = field; q.dir = dir || 'asc'; return api; },
            limit: function (n) { q.lim = n; return api; },
            startAfter: function (s) { q.after = s; return api; },
            get: async function () {
                if (name === 'users' && q.order === 'monthlyXP' && q.lim === 200 && o.failTopScan) throw new Error('scan unavailable');
                if (name === 'users' && q.order === 'monthlyXP' && q.lim === 200 && o.hangTopScan) await o.hangTopScan();
                let rows = Object.keys(store).filter(function (p) {
                    return p.indexOf(name + '/') === 0 && p.split('/').length === name.split('/').length + 1;
                }).map(function (p) { return { id: p.split('/').pop(), path: p }; });
                if (q.order === '__name__') rows.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
                else if (q.order) {
                    rows = rows.filter(function (r) { return store[r.path][q.order] !== undefined; });
                    rows.sort(function (a, b) {
                        const x = Number(store[a.path][q.order]) || 0;
                        const y = Number(store[b.path][q.order]) || 0;
                        if (x !== y) return q.dir === 'desc' ? y - x : x - y;
                        return a.id < b.id ? -1 : 1;
                    });
                }
                if (q.after) {
                    const i = rows.findIndex(function (r) { return r.id === q.after.id; });
                    rows = i === -1 ? rows : rows.slice(i + 1);
                }
                if (q.lim != null) rows = rows.slice(0, q.lim);
                const docs = rows.map(function (r) { return snap(r.path); });
                return { empty: !docs.length, size: docs.length, docs: docs, forEach: function (fn) { docs.forEach(fn); } };
            }
        };
        return api;
    }
    const db = {
        collection: coll,
        getAll: async function () {
            const refs = Array.prototype.slice.call(arguments);
            return refs.map(function (r) { return snap(r.path); });
        },
        batch: function () {
            const ops = [];
            return {
                update: function (r, data) { ops.push([r, data]); },
                commit: async function () { for (const op of ops) await op[0].update(op[1]); }
            };
        },
        runTransaction: async function (fn) {
            const tx = {
                get: async function (r) { return r.get(); },
                set: function (r, data, options) { set(r.path, data, options); },
                update: function (r, data) {
                    log.push({ op: 'update', path: r.path });
                    if (!store[r.path]) store[r.path] = {};
                    apply(store[r.path], data);
                }
            };
            return fn(tx);
        }
    };
    return { db: db, store: store, log: log };
}

function addUser(mem, uid, data) {
    mem.store['users/' + uid] = Object.assign({ username: uid.toUpperCase(), monthlyXP: 0, weeklyXP: 0 }, data);
}

// 12 hornets, 11 badgers, 2 with no faction, plus banned, locked and ghost players.
function seedMonth(mem) {
    for (let i = 1; i <= 12; i++) addUser(mem, 'ch' + String(i).padStart(2, '0'), { faction: 'cyber_hornets', monthlyXP: 1000 - i * 10, weeklyXP: 5 });
    for (let i = 1; i <= 11; i++) addUser(mem, 'hb' + String(i).padStart(2, '0'), { faction: 'honey_badgers', monthlyXP: 500 - i * 10, weeklyXP: 5 });
    addUser(mem, 'none1', { monthlyXP: 5000 });
    addUser(mem, 'none2', { faction: '', monthlyXP: 4000 });
    addUser(mem, 'chban', { faction: 'cyber_hornets', monthlyXP: 995, banned: true });
    addUser(mem, 'hblock', { faction: 'honey_badgers', monthlyXP: 495 });
    mem.store['account_locks/hblock'] = { locked: true };
    addUser(mem, 'hbghost', { faction: 'honey_badgers', monthlyXP: 485, ghostMode: true });
    addUser(mem, 'chsats', { faction: 'cyber_hornets', monthlyXP: 5 });
    mem.store['faucet_ledger/chsats'] = { banned: true };
    addUser(mem, 'zero', { faction: 'cyber_hornets', monthlyXP: 0 });
}

function ids(list) { return list.map(function (row) { return row.uid; }); }

async function quiet(fn) {
    const saved = { log: console.log, warn: console.warn, error: console.error };
    const lines = [];
    console.log = console.warn = console.error = function () { lines.push(Array.prototype.join.call(arguments, ' ')); };
    try { return { value: await fn(), lines: lines }; }
    finally { Object.assign(console, saved); }
}

// Wall-clock stamps differ between two runs; compare everything else.
function dump(store) {
    const copy = JSON.parse(JSON.stringify(store, function (k, v) {
        return (k === 'awardedAt' || k === 'completedAt' || k === 'createdAt') ? 0 : v;
    }));
    const out = {};
    Object.keys(copy).sort().forEach(function (k) { out[k] = copy[k]; });
    return JSON.stringify(out);
}

test('December 2026 is saved as 2026-M12 with both factions in XP order', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const saved = mem.store[SAVE];
    assert.ok(saved, 'save exists at ' + SAVE);
    assert.strictEqual(saved.periodKey, '2026-M12');
    assert.deepStrictEqual(Object.keys(saved.factions).sort(), ['cyber_hornets', 'honey_badgers']);
    const ch = saved.factions.cyber_hornets;
    const hb = saved.factions.honey_badgers;
    assert.strictEqual(ch.length, 10);
    assert.strictEqual(hb.length, 10);
    assert.deepStrictEqual(ids(ch), ['chban', 'ch01', 'ch02', 'ch03', 'ch04', 'ch05', 'ch06', 'ch07', 'ch08', 'ch09']);
    assert.deepStrictEqual(ids(hb), ['hblock', 'hb01', 'hbghost', 'hb02', 'hb03', 'hb04', 'hb05', 'hb06', 'hb07', 'hb08']);
    assert.deepStrictEqual(ch.map(function (r) { return r.monthlyXP; }), [995, 990, 980, 970, 960, 950, 940, 930, 920, 910]);
    assert.deepStrictEqual(Object.keys(ch[0]).sort(), ['banned', 'faction', 'ghostMode', 'locked', 'monthlyXP', 'name', 'qualifies', 'uid']);
    assert.strictEqual(ch[1].name, 'CH01');
    assert.strictEqual(ch[1].faction, 'cyber_hornets');
    assert.strictEqual(hb[1].faction, 'honey_badgers');
    assert.ok(ids(ch).concat(ids(hb)).every(function (id) { return id.indexOf('none') !== 0; }));
});

test('banned, locked and sats-disabled players stay in the list flagged, ghost players stay with their own flag', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const ch = mem.store[SAVE].factions.cyber_hornets;
    const hb = mem.store[SAVE].factions.honey_badgers;
    const ban = ch.find(function (r) { return r.uid === 'chban'; });
    assert.deepStrictEqual([ban.qualifies, ban.banned, ban.locked], [false, true, false]);
    const lock = hb.find(function (r) { return r.uid === 'hblock'; });
    assert.deepStrictEqual([lock.qualifies, lock.banned, lock.locked], [false, false, true]);
    const ghost = hb.find(function (r) { return r.uid === 'hbghost'; });
    assert.deepStrictEqual([ghost.qualifies, ghost.ghostMode], [true, true]);
    assert.strictEqual(ch[1].qualifies, true);
    assert.strictEqual(ch[1].ghostMode, false);

    const small = memoryDb();
    addUser(small, 'chsats', { faction: 'cyber_hornets', monthlyXP: 50 });
    small.store['faucet_ledger/chsats'] = { banned: true };
    addUser(small, 'chok', { faction: 'cyber_hornets', monthlyXP: 40 });
    addUser(small, 'unlock', { faction: 'honey_badgers', monthlyXP: 30 });
    small.store['account_locks/unlock'] = { locked: false };
    await quiet(function () { return lb.settleXp(small.db, admin, { period: 'monthly', now: MONTH_END, tickets: 0 }); });
    const s = small.store[SAVE].factions;
    assert.deepStrictEqual([s.cyber_hornets[0].qualifies, s.cyber_hornets[0].banned], [false, true]);
    assert.strictEqual(s.honey_badgers[0].qualifies, true);
});

test('more than 150 players from one faction ahead of the other still fills the short faction', async function () {
    const mem = memoryDb();
    for (let i = 1; i <= 230; i++) addUser(mem, 'ch' + String(i).padStart(3, '0'), { faction: 'cyber_hornets', monthlyXP: 10000 - i });
    for (let i = 1; i <= 12; i++) addUser(mem, 'hb' + String(i).padStart(2, '0'), { faction: 'honey_badgers', monthlyXP: 100 - i });
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const f = mem.store[SAVE].factions;
    assert.deepStrictEqual(ids(f.cyber_hornets), ['ch001', 'ch002', 'ch003', 'ch004', 'ch005', 'ch006', 'ch007', 'ch008', 'ch009', 'ch010']);
    assert.deepStrictEqual(ids(f.honey_badgers), ['hb01', 'hb02', 'hb03', 'hb04', 'hb05', 'hb06', 'hb07', 'hb08', 'hb09', 'hb10']);
});

test('fewer than 10 players in a faction saves what there is, and no-faction players are ignored', async function () {
    const mem = memoryDb();
    addUser(mem, 'ch1', { faction: 'cyber_hornets', monthlyXP: 30 });
    addUser(mem, 'ch2', { faction: 'cyber_hornets', monthlyXP: 20 });
    addUser(mem, 'hb1', { faction: 'honey_badgers', monthlyXP: 25 });
    addUser(mem, 'none', { monthlyXP: 900 });
    addUser(mem, 'other', { faction: 'solo', monthlyXP: 800 });
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const f = mem.store[SAVE].factions;
    assert.deepStrictEqual(ids(f.cyber_hornets), ['ch1', 'ch2']);
    assert.deepStrictEqual(ids(f.honey_badgers), ['hb1']);
});

test('tickets 0 still saves', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    const r = await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 0 }); });
    assert.strictEqual(r.value.paid, 0);
    assert.strictEqual(mem.store[SAVE].factions.cyber_hornets.length, 10);
    assert.strictEqual(mem.store['users/ch01'].monthlyXP, 0);
});

test('weekly run saves nothing', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'weekly', now: new Date('2026-12-28T05:00:00.000Z'), tickets: 25 }); });
    assert.deepStrictEqual(Object.keys(mem.store).filter(function (k) { return k.indexOf('faction_month_top') === 0; }), []);
    assert.strictEqual(mem.store['users/ch01'].weeklyXP, 0);
    assert.strictEqual(mem.store['users/ch01'].monthlyXP, 990);
});

test('save happens before monthlyXP is set to 0', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const created = mem.log.findIndex(function (e) { return e.op === 'create' && e.path === SAVE; });
    const zeroed = mem.log.findIndex(function (e) { return e.op === 'update' && e.zero && e.path.indexOf('users/') === 0; });
    assert.ok(created !== -1, 'save written');
    assert.ok(zeroed !== -1, 'users zeroed');
    assert.ok(created < zeroed, 'save before zeroing');
    assert.strictEqual(mem.store[SAVE].factions.cyber_hornets[1].monthlyXP, 990);
});

test('failed save still pays winners and resets XP', async function () {
    const mem = memoryDb({ failTopScan: true });
    seedMonth(mem);
    const r = await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    assert.strictEqual(mem.store[SAVE], undefined);
    assert.ok(r.lines.some(function (l) { return l.indexOf('SAVE FAILED') !== -1; }), 'failure logged');
    assert.ok(r.lines.every(function (l) { return l.indexOf('chban') === -1 && l.indexOf('CHBAN') === -1; }), 'no uid or name in logs');
    assert.strictEqual(r.value.paid, 9);
    assert.ok(mem.store['users/ch01'].orangeTickets === 100);
    assert.strictEqual(mem.store['users/ch01'].monthlyXP, 0);
    assert.strictEqual(mem.store['lb_prize_markers/xp_2026-M12'].status, 'complete');
});

test('second run after zeroing keeps the first save', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const first = dump(mem.store[SAVE]);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    assert.strictEqual(dump(mem.store[SAVE]), first);
});

test('rerun after a crash halfway through zeroing keeps the first save, and with no save writes nothing empty', async function () {
    const mem = memoryDb();
    seedMonth(mem);
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const first = dump(mem.store[SAVE]);
    // Crash halfway: some players still hold their XP.
    mem.store['users/hb01'].monthlyXP = 490;
    mem.store['users/hb02'].monthlyXP = 480;
    await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    assert.strictEqual(dump(mem.store[SAVE]), first);

    const lost = memoryDb();
    seedMonth(lost);
    await quiet(function () { return lb.settleXp(lost.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    delete lost.store[SAVE];
    const r = await quiet(function () { return lb.settleXp(lost.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    assert.strictEqual(lost.store[SAVE], undefined, 'no empty save');
    assert.ok(r.lines.some(function (l) { return l.indexOf('nothing saved') !== -1; }));
});

test('a run that loses the race to another run keeps the other save', async function () {
    const other = { periodKey: '2026-M12', factions: { cyber_hornets: [{ uid: 'winner' }], honey_badgers: [] }, savedAt: 1 };
    const mem = memoryDb({
        beforeCreate: function (store, p) { if (p === SAVE && !store[p]) store[p] = clone(other); }
    });
    seedMonth(mem);
    const r = await quiet(function () { return lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    assert.deepStrictEqual(mem.store[SAVE], other);
    assert.ok(r.lines.every(function (l) { return l.indexOf('SAVE FAILED') === -1; }));
    assert.strictEqual(mem.store['users/ch01'].monthlyXP, 0);
});

test('payouts, tickets, markers and history are identical with and without the feature', async function () {
    const withFeature = memoryDb();
    seedMonth(withFeature);
    const a = await quiet(function () { return lb.settleXp(withFeature.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
    const weekly = memoryDb();
    seedMonth(weekly);
    const w = await quiet(function () { return lb.settleXp(weekly.db, admin, { period: 'weekly', now: new Date('2026-12-28T05:00:00.000Z'), tickets: 25 }); });

    const strip = function (store) {
        const copy = {};
        Object.keys(store).forEach(function (k) { if (k.indexOf('faction_month_top/') !== 0) copy[k] = store[k]; });
        return dump(copy);
    };
    // Same data through the gh-pages code, loaded from GH_LB_PRIZES when given, else by skipping the save.
    const basePath = process.env.GH_LB_PRIZES;
    if (basePath) {
        const base = require(path.resolve(process.cwd(), basePath));
        const plain = memoryDb();
        seedMonth(plain);
        const b = await quiet(function () { return base.settleXp(plain.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 }); });
        assert.deepStrictEqual(a.value, b.value);
        assert.strictEqual(strip(withFeature.store), strip(plain.store));
        const plainW = memoryDb();
        seedMonth(plainW);
        const bw = await quiet(function () { return base.settleXp(plainW.db, admin, { period: 'weekly', now: new Date('2026-12-28T05:00:00.000Z'), tickets: 25 }); });
        assert.deepStrictEqual(w.value, bw.value);
        assert.strictEqual(dump(weekly.store), dump(plainW.store));
    } else {
        assert.ok(withFeature.store[SAVE]);
    }
    assert.strictEqual(a.value.periodKey, '2026-M12');
    assert.strictEqual(a.value.paid, 9);
    assert.ok(withFeature.store['leaderboard_winners/2026-M12']);
    assert.strictEqual(withFeature.store['leaderboard_winners/2026-M12'].winners.length, 9);
});

function withGuard(promise, ms) {
    let t;
    const guard = new Promise(function (resolve) { t = setTimeout(function () { resolve('guard'); }, ms); });
    return Promise.race([promise.then(function (v) { clearTimeout(t); return v; }), guard]);
}

function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

test('a read that never finishes still reaches the reset, with one failure logged and nothing saved', async function () {
    const mem = memoryDb({ hangTopScan: function () { return new Promise(function () {}); } });
    seedMonth(mem);
    const r = await quiet(function () {
        return withGuard(lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100, factionSaveLimitMs: 200 }), 5000);
    });
    assert.notStrictEqual(r.value, 'guard', 'settleXp did not finish: the save has no time limit');
    assert.strictEqual(r.value.paid, 9);
    assert.ok(mem.store['users/ch01'].orangeTickets === 100, 'winners paid');
    assert.strictEqual(mem.store['users/ch01'].monthlyXP, 0, 'XP reset');
    assert.strictEqual(mem.store['users/hb01'].monthlyXP, 0, 'XP reset');
    assert.strictEqual(mem.store['lb_prize_markers/xp_2026-M12'].status, 'complete');
    assert.strictEqual(mem.store[SAVE], undefined, 'nothing saved');
    const fails = r.lines.filter(function (l) { return l.indexOf('SAVE FAILED') !== -1; });
    assert.strictEqual(fails.length, 1, 'one failure logged');
    assert.ok(fails[0].indexOf('2026-M12') !== -1);
    assert.ok(r.lines.every(function (l) { return l.indexOf('chban') === -1 && l.indexOf('CHBAN') === -1; }), 'no uid or name in logs');
});

test('a read that finishes after the limit writes nothing, and logs no second failure', async function () {
    let release;
    const gate = new Promise(function (resolve) { release = resolve; });
    const mem = memoryDb({ hangTopScan: function () { return gate; } });
    seedMonth(mem);
    const r = await quiet(async function () {
        const result = await withGuard(lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100, factionSaveLimitMs: 200 }), 5000);
        assert.notStrictEqual(result, 'guard', 'settleXp did not finish: the save has no time limit');
        assert.strictEqual(mem.store['users/ch01'].monthlyXP, 0, 'XP reset');
        release();
        await sleep(300);
        return result;
    });
    assert.strictEqual(mem.store[SAVE], undefined, 'late save wrote nothing');
    const fails = r.lines.filter(function (l) { return l.indexOf('SAVE FAILED') !== -1; });
    assert.strictEqual(fails.length, 1, 'no second failure logged');
});

test('a late read that fails after the limit is not an unhandled rejection', async function () {
    let reject;
    const gate = new Promise(function (resolve, rej) { reject = rej; });
    const mem = memoryDb({ hangTopScan: function () { return gate; } });
    seedMonth(mem);
    const seen = [];
    const onUnhandled = function (err) { seen.push(err); };
    process.on('unhandledRejection', onUnhandled);
    try {
        const r = await quiet(async function () {
            const result = await withGuard(lb.settleXp(mem.db, admin, { period: 'monthly', now: MONTH_END, tickets: 100, factionSaveLimitMs: 200 }), 5000);
            assert.notStrictEqual(result, 'guard', 'settleXp did not finish: the save has no time limit');
            reject(new Error('late read failed'));
            await sleep(300);
        });
        assert.strictEqual(seen.length, 0, 'unhandled rejection');
        assert.strictEqual(r.lines.filter(function (l) { return l.indexOf('SAVE FAILED') !== -1; }).length, 1);
        assert.strictEqual(mem.store[SAVE], undefined);
    } finally {
        process.removeListener('unhandledRejection', onUnhandled);
    }
});

test('the default save limit is 60 seconds', function () {
    const src = fs.readFileSync(path.join(__dirname, '..', 'functions/src/lbPrizes.js'), 'utf8');
    assert.ok(src.indexOf('const FACTION_SAVE_LIMIT_MS = 60000;') !== -1);
    const idx = fs.readFileSync(path.join(__dirname, '..', 'functions/index.js'), 'utf8');
    assert.strictEqual(idx.indexOf('factionSaveLimitMs'), -1, 'production caller does not set the limit');
});

test('rules keep the new collection server-only', function () {
    const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    const rulesBlock = rules.split('match /faction_month_top/{periodKey} {');
    assert.strictEqual(rulesBlock.length, 2, 'one explicit rule for faction_month_top');
    assert.strictEqual(rules.split('faction_month_top').length, 2, 'no other rule grants access to faction_month_top');
    assert.ok(/^\s*allow read, write: if false;\s*\}/.test(rulesBlock[1]), 'no client reads or writes');
    const tail = rules.split('match /{document=**}')[1];
    assert.ok(tail.indexOf('allow read, write: if false') !== -1);
});

async function run() {
    for (let i = 0; i < queue.length; i++) {
        try {
            await queue[i].fn();
            console.log('PASS ' + queue[i].name);
            passed++;
        } catch (e) {
            console.log('FAIL ' + queue[i].name + ': ' + (e && e.stack ? e.stack : e));
            failed++;
        }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
}

run();
