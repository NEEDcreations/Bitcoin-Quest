'use strict';

// Find a Bitcoin Buddy matching. The caller identity comes from auth.
// Username is read from the profile. Level, goal, intro, and timezone are
// the form fields the player just chose.

const { rewardBlocked } = require('./cipherClaim');
const kidsAccount = require('../kids-account');

const LEVELS = { beginner: true, intermediate: true, advanced: true };
const GOALS = { learn: true, teach: true };
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const POOL_SCAN = 40;
const INTRO_MAX = 200;
const TZ_MAX = 80;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 20;

function validUid(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(id);
}

function matchId(a, b) {
    return a < b ? a + '_' + b : b + '_' + a;
}

function cleanLevel(v) {
    const s = String(v || '');
    return LEVELS[s] ? s : 'beginner';
}

function cleanGoal(v) {
    const s = String(v || '');
    return GOALS[s] ? s : '';
}

function cleanIntro(v) {
    return String(v == null ? '' : v).trim().slice(0, INTRO_MAX);
}

function cleanTz(v) {
    const s = String(v == null ? '' : v).trim().slice(0, TZ_MAX);
    return s || 'Unknown';
}

function displayName(user) {
    const name = user && typeof user.username === 'string' ? user.username.trim() : '';
    return name || 'Bitcoiner';
}

function blockedList(user) {
    return user && Array.isArray(user.blockedUsers) ? user.blockedUsers : [];
}

function blockedEitherWay(a, b, uidA, uidB) {
    return blockedList(a).indexOf(uidB) !== -1 || blockedList(b).indexOf(uidA) !== -1;
}

function joinedMs(entry) {
    const ts = entry && entry.joinedAt;
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') {
        const d = ts.toDate();
        return d && d.getTime ? d.getTime() : 0;
    }
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    return 0;
}

function isStale(entry, nowMs) {
    const ms = joinedMs(entry);
    if (!ms) return false;
    return nowMs - ms > SEVEN_DAYS_MS;
}

function accountClosed(user, ledger) {
    return rewardBlocked(user, ledger);
}

function nextRate(prev, nowMs) {
    const start = prev && Number(prev.windowStartMs);
    const count = Math.max(0, Math.floor(Number(prev && prev.count) || 0));
    if (!Number.isFinite(start) || nowMs - start >= RATE_WINDOW_MS) {
        return { ok: true, windowStartMs: nowMs, count: 1 };
    }
    if (count >= RATE_MAX) return { ok: false, windowStartMs: start, count: count };
    return { ok: true, windowStartMs: start, count: count + 1 };
}

function publicMatch(id, data, uid) {
    const row = data || {};
    const user1 = row.user1 || {};
    const user2 = row.user2 || {};
    const mine = user1.uid === uid ? user1 : user2;
    const buddy = user1.uid === uid ? user2 : user1;
    return {
        ok: true,
        status: 'matched',
        created: false,
        matchId: id,
        me: mine,
        buddy: buddy,
        tz1: row.tz1 || 'Unknown',
        tz2: row.tz2 || 'Unknown',
    };
}

function createHandler(opts) {
    const admin = opts.admin;
    const db = opts.db;
    const now = opts.now || function () { return Date.now(); };
    const HttpsError = opts.HttpsError;
    const isGuest = opts.isGuest || function () { return false; };

    return async function requestBuddyMatch(data, context) {
        if (!context || !context.auth || !context.auth.uid) {
            throw new HttpsError('unauthenticated', 'Must be signed in.');
        }
        const provider = context.auth.token && context.auth.token.firebase
            ? context.auth.token.firebase.sign_in_provider
            : '';
        if (provider === 'anonymous' || (await isGuest(context))) {
            throw new HttpsError('permission-denied', 'Sign in required.');
        }

        const uid = context.auth.uid;
        if (!validUid(uid)) throw new HttpsError('permission-denied', 'Sign in required.');

        const body = data && typeof data === 'object' ? data : {};
        const goal = cleanGoal(body.goal);
        if (!goal) throw new HttpsError('invalid-argument', 'Choose learn or teach.');
        const level = cleanLevel(body.level);
        const intro = cleanIntro(body.intro);
        const tz = cleanTz(body.tz);
        const complementary = goal === 'learn' ? 'teach' : 'learn';
        const nowMs = now();

        const userRef = db.collection('users').doc(uid);
        const ledgerRef = db.collection('faucet_ledger').doc(uid);
        const poolRef = db.collection('buddy_pool').doc(uid);
        const rateRef = db.collection('rate_limits').doc('buddymatch_' + uid);
        const myMatch1 = db.collection('buddy_matches').where('user1.uid', '==', uid).limit(1);
        const myMatch2 = db.collection('buddy_matches').where('user2.uid', '==', uid).limit(1);
        const waiting = db.collection('buddy_pool').where('goal', '==', complementary).limit(POOL_SCAN);

        const result = await db.runTransaction(async function (tx) {
            const [userSnap, ledgerSnap, poolSnap, rateSnap, matchSnap1, matchSnap2, waitSnap] = await Promise.all([
                tx.get(userRef),
                tx.get(ledgerRef),
                tx.get(poolRef),
                tx.get(rateRef),
                tx.get(myMatch1),
                tx.get(myMatch2),
                tx.get(waiting),
            ]);

            const rate = nextRate(rateSnap.exists ? (rateSnap.data() || {}) : {}, nowMs);
            if (!rate.ok) return { rate: true };

            if (!userSnap.exists) throw new HttpsError('not-found', 'Account not found.');
            const user = userSnap.data() || {};
            const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
            if (accountClosed(user, ledger)) {
                throw new HttpsError('permission-denied', 'This account cannot find a buddy right now.');
            }
            if (kidsAccount.isKidsAccount(user)) {
                throw new HttpsError('permission-denied', 'Find a Buddy is not available on this account.');
            }

            const candidates = [];
            waitSnap.forEach(function (doc) {
                const entry = doc.data() || {};
                const otherUid = typeof entry.uid === 'string' ? entry.uid : doc.id;
                if (!validUid(otherUid) || otherUid === uid) return;
                if (entry.goal !== complementary) return;
                if (isStale(entry, nowMs)) return;
                candidates.push({ id: doc.id, uid: otherUid, entry: entry });
            });

            const otherReads = [];
            candidates.forEach(function (c) {
                otherReads.push(tx.get(db.collection('users').doc(c.uid)));
                otherReads.push(tx.get(db.collection('faucet_ledger').doc(c.uid)));
                otherReads.push(tx.get(db.collection('buddy_pool').doc(c.id)));
                otherReads.push(tx.get(db.collection('buddy_matches').where('user1.uid', '==', c.uid).limit(1)));
                otherReads.push(tx.get(db.collection('buddy_matches').where('user2.uid', '==', c.uid).limit(1)));
                otherReads.push(tx.get(db.collection('buddy_matches').doc(matchId(uid, c.uid))));
            });
            const otherSnaps = otherReads.length ? await Promise.all(otherReads) : [];

            tx.set(rateRef, {
                windowStartMs: rate.windowStartMs,
                count: rate.count,
                expireAt: admin.firestore.Timestamp.fromMillis(rate.windowStartMs + 24 * 3600 * 1000),
            });

            if (!matchSnap1.empty) {
                const doc = matchSnap1.docs[0];
                return publicMatch(doc.id, doc.data(), uid);
            }
            if (!matchSnap2.empty) {
                const doc = matchSnap2.docs[0];
                return publicMatch(doc.id, doc.data(), uid);
            }

            let chosen = null;
            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                const base = i * 6;
                const otherUserSnap = otherSnaps[base];
                const otherLedgerSnap = otherSnaps[base + 1];
                const otherPoolSnap = otherSnaps[base + 2];
                const otherMatch1 = otherSnaps[base + 3];
                const otherMatch2 = otherSnaps[base + 4];
                const pairMatch = otherSnaps[base + 5];
                if (!otherPoolSnap.exists) continue;
                const live = otherPoolSnap.data() || {};
                if ((live.uid || otherPoolSnap.id) !== c.uid) continue;
                if (live.goal !== complementary) continue;
                if (isStale(live, nowMs)) continue;
                if (!otherMatch1.empty || !otherMatch2.empty) continue;
                if (!otherUserSnap.exists) continue;
                const otherUser = otherUserSnap.data() || {};
                const otherLedger = otherLedgerSnap.exists ? (otherLedgerSnap.data() || {}) : {};
                if (accountClosed(otherUser, otherLedger)) continue;
                if (kidsAccount.isKidsAccount(otherUser)) continue;
                if (blockedEitherWay(user, otherUser, uid, c.uid)) continue;
                chosen = {
                    uid: c.uid,
                    poolId: otherPoolSnap.id,
                    entry: live,
                    user: otherUser,
                    pairMatch: pairMatch,
                };
                break;
            }

            const username = displayName(user);
            if (chosen) {
                const id = matchId(uid, chosen.uid);
                const matchRef = db.collection('buddy_matches').doc(id);
                const existing = chosen.pairMatch;
                if (existing && existing.exists) {
                    if (poolSnap.exists) tx.delete(poolRef);
                    return publicMatch(id, existing.data(), uid);
                }
                const otherName = displayName(chosen.user);
                const otherLevel = cleanLevel(chosen.entry.level);
                const otherGoal = cleanGoal(chosen.entry.goal) || complementary;
                const otherIntro = cleanIntro(chosen.entry.intro);
                const otherTz = cleanTz(chosen.entry.tz);
                const record = {
                    user1: { uid: uid, username: username, level: level, goal: goal, intro: intro },
                    user2: { uid: chosen.uid, username: otherName, level: otherLevel, goal: otherGoal, intro: otherIntro },
                    matchedAt: admin.firestore.FieldValue.serverTimestamp(),
                    tz1: tz,
                    tz2: otherTz,
                };
                if (poolSnap.exists) tx.delete(poolRef);
                tx.delete(db.collection('buddy_pool').doc(chosen.poolId));
                tx.set(matchRef, record);
                return {
                    ok: true,
                    status: 'matched',
                    created: true,
                    matchId: id,
                    me: record.user1,
                    buddy: record.user2,
                    tz1: tz,
                    tz2: otherTz,
                };
            }

            tx.set(poolRef, {
                uid: uid,
                username: username,
                level: level,
                goal: goal,
                intro: intro,
                tz: tz,
                joinedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            return {
                ok: true,
                status: 'waiting',
                created: false,
                level: level,
                goal: goal,
                intro: intro,
            };
        });

        if (result && result.rate) throw new HttpsError('resource-exhausted', 'Slow down.');
        return result;
    };
}

module.exports = {
    matchId: matchId,
    cleanGoal: cleanGoal,
    cleanLevel: cleanLevel,
    blockedEitherWay: blockedEitherWay,
    isStale: isStale,
    createHandler: createHandler,
};
