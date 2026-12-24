'use strict';

// One monthly settleXp against the Firestore emulator. Refuses to run unless
// FIRESTORE_EMULATOR_HOST is set and the project id starts with demo-.
const host = process.env.FIRESTORE_EMULATOR_HOST || '';
const projectId = process.env.GCLOUD_PROJECT || '';
if (!host || !/^demo-/.test(projectId)) {
    console.log('SKIP: needs FIRESTORE_EMULATOR_HOST and a demo- project id');
    process.exit(process.env.EMU_REQUIRED ? 1 : 0);
}
if (/:(8085)$/.test(host)) {
    console.log('REFUSED: port 8085 is not used by this check');
    process.exit(1);
}

const assert = require('assert');
const path = require('path');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
const lb = require(path.join(__dirname, '..', 'functions', 'src', 'lbPrizes.js'));

admin.initializeApp({ projectId: projectId });
const db = admin.firestore();
const MONTH_END = new Date('2027-01-01T00:00:00.000Z');
const SAVE = 'faction_month_top/2026-M12';

let checks = 0;
function check(cond, msg) {
    assert.ok(cond, msg);
    checks++;
    console.log('CHECK ' + msg);
}

async function seed() {
    const batch = db.batch();
    const put = (uid, data) => batch.set(db.collection('users').doc(uid), Object.assign({ username: uid.toUpperCase(), monthlyXP: 0, weeklyXP: 3 }, data));
    for (let i = 1; i <= 14; i++) put('ch' + String(i).padStart(2, '0'), { faction: 'cyber_hornets', monthlyXP: 1000 - i * 10 });
    for (let i = 1; i <= 13; i++) put('hb' + String(i).padStart(2, '0'), { faction: 'honey_badgers', monthlyXP: 500 - i * 10 });
    put('chban', { faction: 'cyber_hornets', monthlyXP: 995, banned: true });
    put('hblock', { faction: 'honey_badgers', monthlyXP: 495 });
    batch.set(db.collection('account_locks').doc('hblock'), { locked: true });
    put('hbghost', { faction: 'honey_badgers', monthlyXP: 485, ghostMode: true });
    put('chsats', { faction: 'cyber_hornets', monthlyXP: 905 });
    batch.set(db.collection('faucet_ledger').doc('chsats'), { banned: true });
    put('none1', { monthlyXP: 5000 });
    put('none2', { faction: '', monthlyXP: 4000 });
    put('zero1', { faction: 'cyber_hornets', monthlyXP: 0 });
    put('nopxp', { faction: 'honey_badgers' });
    await batch.commit();
}

const ids = (list) => list.map((r) => r.uid);

async function main() {
    await seed();
    const first = await lb.settleXp(db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 });
    console.log('first run', JSON.stringify(first));

    const snap = await db.collection('faction_month_top').doc('2026-M12').get();
    check(snap.exists, 'save exists at ' + SAVE);
    const saved = snap.data();
    check(saved.periodKey === '2026-M12', 'periodKey 2026-M12');
    check(saved.savedAt && typeof saved.savedAt.toMillis === 'function', 'savedAt is a timestamp');
    const ch = saved.factions.cyber_hornets;
    const hb = saved.factions.honey_badgers;
    console.log('cyber_hornets', JSON.stringify(ch.map((r) => [r.uid, r.monthlyXP, r.qualifies, r.banned, r.locked, r.ghostMode])));
    console.log('honey_badgers', JSON.stringify(hb.map((r) => [r.uid, r.monthlyXP, r.qualifies, r.banned, r.locked, r.ghostMode])));
    check(ch.length === 10 && hb.length === 10, 'both factions have 10');
    check(JSON.stringify(ids(ch)) === JSON.stringify(['chban', 'ch01', 'ch02', 'ch03', 'ch04', 'ch05', 'ch06', 'ch07', 'ch08', 'ch09']), 'cyber_hornets in XP order');
    check(JSON.stringify(ids(hb)) === JSON.stringify(['hblock', 'hb01', 'hbghost', 'hb02', 'hb03', 'hb04', 'hb05', 'hb06', 'hb07', 'hb08']), 'honey_badgers in XP order');
    check(ch[0].banned === true && ch[0].qualifies === false, 'banned player kept, qualifies false');
    check(hb[0].locked === true && hb[0].qualifies === false, 'locked player kept, qualifies false');
    check(hb[2].ghostMode === true && hb[2].qualifies === true, 'ghost player kept with ghostMode true');
    check(ch[1].name === 'CH01' && ch[1].faction === 'cyber_hornets', 'name and faction stored');
    check(ch[1].monthlyXP === 990, 'monthly XP stored before the reset');
    check(ids(ch).concat(ids(hb)).every((id) => id.indexOf('none') !== 0), 'no-faction players left out');
    check(JSON.stringify(Object.keys(ch[0]).sort()) === JSON.stringify(['banned', 'faction', 'ghostMode', 'locked', 'monthlyXP', 'name', 'qualifies', 'uid']), 'entry fields');

    check(first.periodKey === '2026-M12' && first.action === 'pay', 'monthly payout ran');
    const marker = await db.collection('lb_prize_markers').doc('xp_2026-M12').get();
    check(marker.exists && marker.data().status === 'complete', 'prize marker complete');
    const winners = await db.collection('lb_prize_markers').doc('xp_2026-M12').collection('winners').get();
    const paidDocs = winners.docs.filter((d) => (d.data().tickets || 0) > 0);
    console.log('winner docs', winners.size, 'paid', paidDocs.length, 'result paid', first.paid);
    check(paidDocs.length === first.paid && first.paid > 0, 'winner docs match paid count');
    let ticketSum = 0;
    const users = await db.collection('users').get();
    users.forEach((d) => { ticketSum += Number((d.data() || {}).orangeTickets) || 0; });
    check(ticketSum === first.paid * 100, 'orange tickets paid: ' + ticketSum);
    const hist = await db.collection('leaderboard_winners').doc('2026-M12').get();
    check(hist.exists && hist.data().winners.length === first.paid, 'history written');
    let nonZero = 0;
    users.forEach((d) => { if ((Number((d.data() || {}).monthlyXP) || 0) !== 0) nonZero++; });
    check(nonZero === 0, 'every monthlyXP is 0 after the reset');
    check(first.reset === users.size, 'reset scanned all users');

    const before = JSON.stringify(saved.factions);
    const second = await lb.settleXp(db, admin, { period: 'monthly', now: MONTH_END, tickets: 100 });
    console.log('second run', JSON.stringify(second));
    const again = await db.collection('faction_month_top').doc('2026-M12').get();
    check(JSON.stringify(again.data().factions) === before, 'second run keeps the first save');
    check(again.data().savedAt.toMillis() === saved.savedAt.toMillis(), 'second run did not rewrite savedAt');
    let ticketSum2 = 0;
    (await db.collection('users').get()).forEach((d) => { ticketSum2 += Number((d.data() || {}).orangeTickets) || 0; });
    check(ticketSum2 === ticketSum, 'second run paid nothing more');
    const all = await db.collection('faction_month_top').get();
    check(all.size === 1, 'one save doc');
    console.log(checks + ' checks passed');
}

main().then(() => process.exit(0)).catch((e) => { console.log('FAILED', e && e.stack ? e.stack : e); process.exit(1); });
