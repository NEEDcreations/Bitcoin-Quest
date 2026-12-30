'use strict';

// Find a Bitcoin Buddy matching. The caller identity comes from auth.
// Username is read from the profile. Level, goal, intro, and timezone are
// the form fields the player just chose.

const { rewardBlocked } = require('./cipherClaim');
const kidsAccount = require('../kids-account');

const LEVELS = { beginner: true, intermediate: true, advanced: true };
const GOALS = { learn: true, teach: true };
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const PAGE_SIZE = 40;
const SCAN_CAP = 400;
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

// Find a Buddy treats the shared Kids flags and ageUnder18 the same way.
// isKidsAccount itself is unchanged for other features.
function buddyKidsOrUnder18(user) {
    if (kidsAccount.isKidsAccount(user)) return true;
    return !!(user && user.ageUnder18 === true);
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

function namedPerson(person) {
    const p = person || {};
    return {
        uid: typeof p.uid === 'string' ? p.uid : '',
        username: typeof p.username === 'string' ? p.username : '',
        level: cleanLevel(p.level),
        goal: cleanGoal(p.goal) || '',
        intro: cleanIntro(p.intro),
    };
}

function publicMatch(id, data, uid) {
    const row = data || {};
    const user1 = namedPerson(row.user1);
    const user2 = namedPerson(row.user2);
    const mine = user1.uid === uid ? user1 : user2;
    const buddy = user1.uid === uid ? user2 : user1;
    return {
        ok: true,
        status: 'matched',
        created: false,
        matchId: id,
        me: mine,
        buddy: buddy,
        tz1: cleanTz(row.tz1),
        tz2: cleanTz(row.tz2),
    };
}

function readForm(data, HttpsError) {
    const body = data && typeof data === 'object' ? data : {};
    const goal = cleanGoal(body.goal);
    if (!goal) throw new HttpsError('invalid-argument', 'Choose learn or teach.');
    return {
        goal: goal,
        level: cleanLevel(body.level),
        intro: cleanIntro(body.intro),
        tz: cleanTz(body.tz),
    };
}

function requireCaller(context, HttpsError, isGuest) {
    if (!context || !context.auth || !context.auth.uid) {
        throw new HttpsError('unauthenticated', 'Must be signed in.');
    }
    const provider = context.auth.token && context.auth.token.firebase
        ? context.auth.token.firebase.sign_in_provider
        : '';
    if (provider === 'anonymous') {
        throw new HttpsError('permission-denied', 'Sign in required.');
    }
    const uid = context.auth.uid;
    if (!validUid(uid)) throw new HttpsError('permission-denied', 'Sign in required.');
    return { uid: uid, guestCheck: isGuest(context) };
}

async function applyRateLimit(db, admin, uid, nowMs, HttpsError) {
    const rateRef = db.collection('rate_limits').doc('buddymatch_' + uid);
    const rate = await db.runTransaction(async function (tx) {
        const snap = await tx.get(rateRef);
        const next = nextRate(snap.exists ? (snap.data() || {}) : {}, nowMs);
        if (!next.ok) return next;
        tx.set(rateRef, {
            windowStartMs: next.windowStartMs,
            count: next.count,
            expireAt: admin.firestore.Timestamp.fromMillis(next.windowStartMs + 24 * 3600 * 1000),
        });
        return next;
    });
    if (!rate.ok) throw new HttpsError('resource-exhausted', 'Slow down.');
}

function createHandlers(opts) {
    const admin = opts.admin;
    const db = opts.db;
    const now = opts.now || function () { return Date.now(); };
    const HttpsError = opts.HttpsError;
    const isGuest = opts.isGuest || function () { return false; };

    async function prepareCaller(data, context) {
        const caller = requireCaller(context, HttpsError, isGuest);
        if (await caller.guestCheck) {
            throw new HttpsError('permission-denied', 'Sign in required.');
        }
        const form = readForm(data, HttpsError);
        const nowMs = now();
        await applyRateLimit(db, admin, caller.uid, nowMs, HttpsError);
        return { uid: caller.uid, form: form, nowMs: nowMs };
    }

    async function loadCaller(uid) {
        const userSnap = await db.collection('users').doc(uid).get();
        const ledgerSnap = await db.collection('faucet_ledger').doc(uid).get();
        if (!userSnap.exists) throw new HttpsError('not-found', 'Account not found.');
        const user = userSnap.data() || {};
        const ledger = ledgerSnap.exists ? (ledgerSnap.data() || {}) : {};
        if (accountClosed(user, ledger)) {
            throw new HttpsError('permission-denied', 'This account cannot find a buddy right now.');
        }
        if (buddyKidsOrUnder18(user)) {
            throw new HttpsError('permission-denied', 'Find a Buddy is not available on this account.');
        }
        return user;
    }

    async function joinBuddyPool(data, context) {
        const prepared = await prepareCaller(data, context);
        const user = await loadCaller(prepared.uid);
        const uid = prepared.uid;
        const form = prepared.form;
        const poolRef = db.collection('buddy_pool').doc(uid);
        const match1 = db.collection('buddy_matches').where('user1.uid', '==', uid).limit(1);
        const match2 = db.collection('buddy_matches').where('user2.uid', '==', uid).limit(1);

        return db.runTransaction(async function (tx) {
            const [poolSnap, matchSnap1, matchSnap2] = await Promise.all([
                tx.get(poolRef), tx.get(match1), tx.get(match2),
            ]);
            if (!matchSnap1.empty) return publicMatch(matchSnap1.docs[0].id, matchSnap1.docs[0].data(), uid);
            if (!matchSnap2.empty) return publicMatch(matchSnap2.docs[0].id, matchSnap2.docs[0].data(), uid);
            tx.set(poolRef, {
                uid: uid,
                username: displayName(user),
                level: form.level,
                goal: form.goal,
                intro: form.intro,
                tz: form.tz,
                joinedAt: poolSnap.exists && poolSnap.data() && poolSnap.data().joinedAt
                    ? poolSnap.data().joinedAt
                    : admin.firestore.FieldValue.serverTimestamp(),
            });
            return {
                ok: true,
                status: 'waiting',
                created: false,
                level: form.level,
                goal: form.goal,
                intro: form.intro,
            };
        });
    }

    async function requestBuddyMatch(data, context) {
        const prepared = await prepareCaller(data, context);
        const user = await loadCaller(prepared.uid);
        const uid = prepared.uid;
        const form = prepared.form;
        const complementary = form.goal === 'learn' ? 'teach' : 'learn';
        const nowMs = prepared.nowMs;
        const poolRef = db.collection('buddy_pool').doc(uid);
        const myMatch1 = db.collection('buddy_matches').where('user1.uid', '==', uid).limit(1);
        const myMatch2 = db.collection('buddy_matches').where('user2.uid', '==', uid).limit(1);

        const result = await db.runTransaction(async function (tx) {
            const [poolSnap, matchSnap1, matchSnap2] = await Promise.all([
                tx.get(poolRef), tx.get(myMatch1), tx.get(myMatch2),
            ]);

            if (!matchSnap1.empty) {
                return publicMatch(matchSnap1.docs[0].id, matchSnap1.docs[0].data(), uid);
            }
            if (!matchSnap2.empty) {
                return publicMatch(matchSnap2.docs[0].id, matchSnap2.docs[0].data(), uid);
            }

            const dropIds = [];
            let chosen = null;
            let cursor = null;
            let scanned = 0;

            while (!chosen && scanned < SCAN_CAP) {
                let query = db.collection('buddy_pool')
                    .where('goal', '==', complementary)
                    .orderBy('joinedAt')
                    .limit(PAGE_SIZE);
                if (cursor) query = query.startAfter(cursor);
                const page = await tx.get(query);
                if (page.empty) break;
                scanned += page.size;
                cursor = page.docs[page.docs.length - 1];

                const pageCandidates = [];
                page.forEach(function (doc) {
                    const entry = doc.data() || {};
                    const otherUid = typeof entry.uid === 'string' ? entry.uid : doc.id;
                    if (!validUid(otherUid) || otherUid === uid) return;
                    if (entry.goal !== complementary) return;
                    if (isStale(entry, nowMs)) {
                        dropIds.push(doc.id);
                        return;
                    }
                    pageCandidates.push({ id: doc.id, uid: otherUid, entry: entry });
                });

                const reads = [];
                pageCandidates.forEach(function (c) {
                    reads.push(tx.get(db.collection('users').doc(c.uid)));
                    reads.push(tx.get(db.collection('faucet_ledger').doc(c.uid)));
                    reads.push(tx.get(db.collection('buddy_pool').doc(c.id)));
                    reads.push(tx.get(db.collection('buddy_matches').where('user1.uid', '==', c.uid).limit(1)));
                    reads.push(tx.get(db.collection('buddy_matches').where('user2.uid', '==', c.uid).limit(1)));
                    reads.push(tx.get(db.collection('buddy_matches').doc(matchId(uid, c.uid))));
                });
                const snaps = reads.length ? await Promise.all(reads) : [];

                for (let i = 0; i < pageCandidates.length; i++) {
                    const c = pageCandidates[i];
                    const base = i * 6;
                    const otherUserSnap = snaps[base];
                    const otherLedgerSnap = snaps[base + 1];
                    const otherPoolSnap = snaps[base + 2];
                    const otherMatch1 = snaps[base + 3];
                    const otherMatch2 = snaps[base + 4];
                    const pairMatch = snaps[base + 5];
                    if (!otherPoolSnap.exists) continue;
                    const live = otherPoolSnap.data() || {};
                    if ((live.uid || otherPoolSnap.id) !== c.uid) continue;
                    if (live.goal !== complementary) continue;
                    if (isStale(live, nowMs)) {
                        dropIds.push(otherPoolSnap.id);
                        continue;
                    }
                    if (!otherMatch1.empty || !otherMatch2.empty) continue;
                    if (!otherUserSnap.exists) continue;
                    const otherUser = otherUserSnap.data() || {};
                    const otherLedger = otherLedgerSnap.exists ? (otherLedgerSnap.data() || {}) : {};
                    if (buddyKidsOrUnder18(otherUser)) {
                        dropIds.push(otherPoolSnap.id);
                        continue;
                    }
                    if (accountClosed(otherUser, otherLedger)) continue;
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

                if (page.size < PAGE_SIZE) break;
            }

            dropIds.forEach(function (id) {
                if (id && id !== uid) tx.delete(db.collection('buddy_pool').doc(id));
            });

            const username = displayName(user);
            if (chosen) {
                const id = matchId(uid, chosen.uid);
                const matchRef = db.collection('buddy_matches').doc(id);
                const existing = chosen.pairMatch;
                if (existing && existing.exists) {
                    if (poolSnap.exists) tx.delete(poolRef);
                    return publicMatch(id, existing.data(), uid);
                }
                const record = {
                    user1: {
                        uid: uid,
                        username: username,
                        level: form.level,
                        goal: form.goal,
                        intro: form.intro,
                    },
                    user2: {
                        uid: chosen.uid,
                        username: displayName(chosen.user),
                        level: cleanLevel(chosen.entry.level),
                        goal: cleanGoal(chosen.entry.goal) || complementary,
                        intro: cleanIntro(chosen.entry.intro),
                    },
                    matchedAt: admin.firestore.FieldValue.serverTimestamp(),
                    tz1: form.tz,
                    tz2: cleanTz(chosen.entry.tz),
                };
                if (poolSnap.exists) tx.delete(poolRef);
                tx.delete(db.collection('buddy_pool').doc(chosen.poolId));
                tx.set(matchRef, record);
                return {
                    ok: true,
                    status: 'matched',
                    created: true,
                    matchId: id,
                    me: namedPerson(record.user1),
                    buddy: namedPerson(record.user2),
                    tz1: record.tz1,
                    tz2: record.tz2,
                };
            }

            tx.set(poolRef, {
                uid: uid,
                username: username,
                level: form.level,
                goal: form.goal,
                intro: form.intro,
                tz: form.tz,
                joinedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            return {
                ok: true,
                status: 'waiting',
                created: false,
                level: form.level,
                goal: form.goal,
                intro: form.intro,
            };
        });

        return result;
    }

    return {
        requestBuddyMatch: requestBuddyMatch,
        joinBuddyPool: joinBuddyPool,
    };
}

module.exports = {
    matchId: matchId,
    cleanGoal: cleanGoal,
    cleanLevel: cleanLevel,
    blockedEitherWay: blockedEitherWay,
    isStale: isStale,
    buddyKidsOrUnder18: buddyKidsOrUnder18,
    namedPerson: namedPerson,
    publicMatch: publicMatch,
    createHandler: function (opts) { return createHandlers(opts).requestBuddyMatch; },
    createHandlers: createHandlers,
};
