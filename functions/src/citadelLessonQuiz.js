'use strict';

// Server-graded lesson check for Citadel lesson parts (client: the quiz modal
// in citadel-shop.js). Pure core with injected deps; wiring is in
// citadelLessonQuizFns.js. NEVER DEPLOYED.
//
// issue:  { lessonPartId } -> 5 random questions from that part's private bank,
//         options shuffled, no answers and no answer key in the payload.
// submit: { quizId, answers: [5 option indexes] } -> graded here. 4 of 5 passes
//         and grants users/{uid}.citadel.lessonParts[lessonPartId] once.
//         A miss locks that part's check for RETRY_WAIT_MS.
//
// Grants run only after the same checks as claimLessonParts, reused from the
// shop service (lessonGrantPrecheck: signed in, not a guest, kill switch, shop
// open, account age) and lessonGrantBlocked (rewardBlocked ban rule) inside the
// transaction. App Check is enforced by the callable wiring, as for
// claimLessonParts.
//
// This is an extra way to earn a lesson part. claimLessonParts and its
// lqPassed grants are unchanged (see NOTES.md, open question for Phil).
//
// Collections (Admin SDK only; rules deny all client access):
//   citadel_quiz_sets/{quizId}               one issued set, tied to uid, single use
//   citadel_quiz_state/{uid}_{lessonPartId}  active set id and retry time
//   citadel_quiz_state/{uid}_issues          issue times for the rate limit (last 24h)
// Neither holds email, IP or wallet fields. expireAt is for a future TTL policy
// (none is created here).

const crypto = require('crypto');
const shop = require('./citadelShop');

const QUESTIONS_PER_QUIZ = 5;
// TODO(phil): pass mark (4 of 5 per the Learn/Quests note, Nov 19).
const PASS_MARK = 4;
// TODO(phil): wait after a failed check (10 minutes per the Learn/Quests note).
const RETRY_WAIT_MS = 10 * 60 * 1000;
// TODO(phil): how long an issued set stays valid (30 minutes is a guess).
const QUIZ_TTL_MS = 30 * 60 * 1000;
// TODO(phil): issue rate limit per uid. At most 3 new sets per part in any
// rolling hour and 10 per rolling day across all parts, so repeated calls
// cannot page through a part's 16 questions. Separate from the retry lock.
const ISSUE_LIMIT_PER_PART_HOUR = 3;
// TODO(phil): see above.
const ISSUE_LIMIT_PER_DAY = 10;
const HOUR_MS = 60 * 60 * 1000;
const KEEP_DAYS = 14;
const DAY_MS = 86400000;

// Mapping from /workspace/learn/citadel-lesson-parts.md (Learn/Quests/Topics,
// Nov 19). Keyed by the shop's existing lessonPartId (one free part per
// building). grantId is the id used in that file. sources are the quests the
// check is drawn from.
const QUIZ_PARTS = Object.freeze({
    lesson_keep: { grantId: 'keep_cornerstone', name: 'Keep Cornerstone', building: 'keep', sources: ['what-is-bitcoin', 'q__whitepaper__1', 'q__whitepaper__2'] },
    lesson_walls: { grantId: 'wall_banner', name: 'Wall Banner', building: 'walls', sources: ['scarcity', 'bitcoin-only'] },
    lesson_tower: { grantId: 'tower_lens', name: 'Tower Lens', building: 'tower', sources: ['nodes', 'mining'] },
    lesson_turret: { grantId: 'turret_coil', name: 'Turret Coil', building: 'turret', sources: ['lightning', 'q__lightning_node__1'] },
    lesson_vault: { grantId: 'vault_seal', name: 'Vault Seal', building: 'vault', sources: ['self-custody', 'privacy'] },
});

const MESSAGES = Object.assign({}, shop.MESSAGES, {
    already_owned: 'You already have that lesson part.',
    quiz_unavailable: 'Lesson checks are not available right now.',
    quiz_rate_limited: 'You have started a lot of checks. Please try again later.',
    retry_wait: 'You can try this check again in 10 minutes.',
    quiz_invalid: 'That check is not valid. Start a new one.',
    quiz_used: 'That check was already used. Start a new one.',
    quiz_expired: 'That check expired. Start a new one.',
});

function fail(code, extra) {
    return Object.assign({ success: false, code: code, message: MESSAGES[code] || 'Something went wrong.' }, extra || {});
}

function cleanQuizId(v) { return typeof v === 'string' && /^[a-f0-9]{32}$/.test(v) ? v : null; }

function cleanAnswers(v) {
    if (!Array.isArray(v) || v.length !== QUESTIONS_PER_QUIZ) return null;
    for (let i = 0; i < v.length; i++) {
        if (!Number.isInteger(v[i]) || v[i] < 0 || v[i] > 3) return null;
    }
    return v.slice();
}

function defaultRandInt(n) { return crypto.randomInt(n); }
function defaultNewId() { return crypto.randomBytes(16).toString('hex'); }

function shuffle(list, randInt) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = randInt(i + 1);
        const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
}

// Picks 5 questions and shuffles each one's options. Returns the public
// questions (text and options only) and the private key (correct indexes).
function buildSet(rows, randInt) {
    const picked = shuffle(rows, randInt).slice(0, QUESTIONS_PER_QUIZ);
    const questions = [];
    const key = [];
    const ids = [];
    picked.forEach(function (row) {
        const opts = shuffle([row.a].concat(row.w), randInt);
        questions.push({ q: String(row.q), options: opts.map(String) });
        key.push(opts.indexOf(row.a));
        ids.push(String(row.id));
    });
    return { questions: questions, key: key, ids: ids };
}

// Rolling-window issue limit. issues: [{ p: lessonPartId, t: ms }] from the
// uid's rate doc. Returns { ok, kept } or { ok: false, retryAtMs }. When both
// the hour and the day limit are hit, retryAtMs is the later of the two, so a
// call at that time is not refused again.
function issueAllowed(issues, lessonPartId, nowMs) {
    const dayAgo = nowMs - 24 * HOUR_MS;
    const hourAgo = nowMs - HOUR_MS;
    const kept = (Array.isArray(issues) ? issues : []).filter(function (e) {
        return e && typeof e.p === 'string' && Number.isFinite(Number(e.t)) && Number(e.t) > dayAgo && Number(e.t) <= nowMs;
    }).map(function (e) { return { p: e.p, t: Number(e.t) }; }).sort(function (a, b) { return a.t - b.t; });
    const inHour = kept.filter(function (e) { return e.p === lessonPartId && e.t > hourAgo; });
    let retryAtMs = 0;
    if (kept.length >= ISSUE_LIMIT_PER_DAY) {
        retryAtMs = Math.max(retryAtMs, kept[kept.length - ISSUE_LIMIT_PER_DAY].t + 24 * HOUR_MS);
    }
    if (inHour.length >= ISSUE_LIMIT_PER_PART_HOUR) {
        retryAtMs = Math.max(retryAtMs, inHour[inHour.length - ISSUE_LIMIT_PER_PART_HOUR].t + HOUR_MS);
    }
    if (retryAtMs) return { ok: false, retryAtMs: retryAtMs };
    return { ok: true, kept: kept };
}

function grade(key, answers) {
    let score = 0;
    for (let i = 0; i < key.length; i++) if (answers[i] === key[i]) score++;
    return score;
}

// deps: db, nowMs(), shopService (createCitadelShopService result),
//       getBank(partIds), randInt(n), newId(), log(msg)
function createLessonQuizService(deps) {
    const db = deps.db;
    const now = deps.nowMs || Date.now;
    const log = deps.log || function () {};
    const randInt = deps.randInt || defaultRandInt;
    const newId = deps.newId || defaultNewId;
    const partIds = Object.keys(QUIZ_PARTS);

    function refs(uid, lessonPartId, quizId) {
        return {
            user: db.collection('users').doc(uid),
            ledger: db.collection('faucet_ledger').doc(uid),
            state: db.collection('citadel_quiz_state').doc(uid + '_' + lessonPartId),
            rate: db.collection('citadel_quiz_state').doc(uid + '_issues'),
            set: quizId ? db.collection('citadel_quiz_sets').doc(quizId) : null,
        };
    }

    function data(snap) { return snap && snap.exists ? (snap.data() || {}) : null; }
    function expireAt(ms) { return new Date(ms + KEEP_DAYS * DAY_MS); }

    async function issue(context, input) {
        const pre = await deps.shopService.lessonGrantPrecheck(context);
        if (pre.fail) return pre.fail;
        const uid = pre.uid;
        const lessonPartId = input && typeof input.lessonPartId === 'string' && QUIZ_PARTS[input.lessonPartId] ? input.lessonPartId : null;
        if (!lessonPartId) return fail('bad_request');
        const bank = deps.getBank(partIds);
        const rows = bank && bank.parts && bank.parts[lessonPartId];
        if (!Array.isArray(rows) || rows.length < QUESTIONS_PER_QUIZ) return fail('quiz_unavailable');
        const quizId = newId();
        const r = refs(uid, lessonPartId, quizId);
        const out = await db.runTransaction(async function (tx) {
            const nowMs = now();
            const s = await Promise.all([tx.get(r.user), tx.get(r.ledger), tx.get(r.state), tx.get(r.rate)]);
            const user = data(s[0]);
            if (!user) return fail('no_profile');
            if (shop.lessonGrantBlocked(user, data(s[1]) || {})) return fail('banned');
            if (shop.stateFrom(user).lessonParts[lessonPartId]) return fail('already_owned');
            const st = data(s[2]) || {};
            const retryAtMs = Number(st.retryAtMs) || 0;
            if (retryAtMs > nowMs) return fail('retry_wait', { retryAtMs: retryAtMs });
            // Rate limit: checked before any write, so a refused call leaves the
            // current newest set valid.
            const rate = issueAllowed((data(s[3]) || {}).issues, lessonPartId, nowMs);
            if (!rate.ok) return fail('quiz_rate_limited', { retryAtMs: rate.retryAtMs, availableAtMs: rate.retryAtMs });
            const built = buildSet(rows, randInt);
            const expiresAtMs = nowMs + QUIZ_TTL_MS;
            tx.create(r.set, {
                uid: uid, lessonPartId: lessonPartId, questionIds: built.ids, key: built.key,
                issuedAtMs: nowMs, expiresAtMs: expiresAtMs, used: false, expireAt: expireAt(expiresAtMs),
            });
            tx.set(r.rate, {
                uid: uid, issues: rate.kept.concat([{ p: lessonPartId, t: nowMs }]),
                expireAt: expireAt(nowMs + 24 * HOUR_MS),
            });
            tx.set(r.state, {
                uid: uid, lessonPartId: lessonPartId, activeQuizId: quizId, issuedAtMs: nowMs,
                retryAtMs: retryAtMs, expireAt: expireAt(expiresAtMs),
            }, { merge: true });
            return {
                success: true, quizId: quizId, lessonPartId: lessonPartId, partName: QUIZ_PARTS[lessonPartId].name,
                passMark: PASS_MARK, total: QUESTIONS_PER_QUIZ, expiresAtMs: expiresAtMs, questions: built.questions,
            };
        });
        log('[citadel-quiz] issue ' + (out.success ? 'ok' : out.code) + ' uid=' + shop.maskUid(uid) + ' part=' + lessonPartId);
        return out;
    }

    async function submit(context, input) {
        const pre = await deps.shopService.lessonGrantPrecheck(context);
        if (pre.fail) return pre.fail;
        const uid = pre.uid;
        const quizId = cleanQuizId(input && input.quizId);
        const answers = cleanAnswers(input && input.answers);
        if (!quizId || !answers) return fail('bad_request');
        const setRef = db.collection('citadel_quiz_sets').doc(quizId);
        const out = await db.runTransaction(async function (tx) {
            const nowMs = now();
            const set = data(await tx.get(setRef));
            // Unknown id and another player's id get the same answer, so the
            // call cannot be used to probe for other players' sets.
            if (!set || set.uid !== uid || !QUIZ_PARTS[set.lessonPartId]) return fail('quiz_invalid');
            if (set.used === true) return fail('quiz_used');
            if (!Array.isArray(set.key) || set.key.length !== QUESTIONS_PER_QUIZ) return fail('quiz_invalid');
            const lessonPartId = set.lessonPartId;
            const r = refs(uid, lessonPartId, quizId);
            const s = await Promise.all([tx.get(r.user), tx.get(r.ledger), tx.get(r.state)]);
            const used = { uid: uid, lessonPartId: lessonPartId, questionIds: set.questionIds || [], issuedAtMs: set.issuedAtMs,
                expiresAtMs: set.expiresAtMs, used: true, usedAtMs: nowMs, expireAt: set.expireAt || expireAt(nowMs) };
            if (!(nowMs <= Number(set.expiresAtMs))) {
                tx.set(r.set, Object.assign(used, { result: 'expired' }));
                return fail('quiz_expired');
            }
            const st = data(s[2]) || {};
            if (st.activeQuizId !== quizId) {
                tx.set(r.set, Object.assign(used, { result: 'superseded' }));
                return fail('quiz_used');
            }
            const user = data(s[0]);
            if (!user) return fail('no_profile');
            if (shop.lessonGrantBlocked(user, data(s[1]) || {})) return fail('banned');
            const retryAtMsOld = Number(st.retryAtMs) || 0;
            if (retryAtMsOld > nowMs) return fail('retry_wait', { retryAtMs: retryAtMsOld });
            const score = grade(set.key, answers);
            const passed = score >= PASS_MARK;
            const lessonParts = Object.assign({}, shop.stateFrom(user).lessonParts);
            const already = lessonParts[lessonPartId] === true;
            const granted = passed && !already;
            if (granted) {
                const patch = {};
                patch[lessonPartId] = true;
                lessonParts[lessonPartId] = true;
                tx.set(r.user, { citadel: { lessonParts: patch } }, { merge: true });
            }
            const retryAtMs = passed ? 0 : nowMs + RETRY_WAIT_MS;
            // The answer key is dropped once the set is used.
            tx.set(r.set, Object.assign(used, { result: passed ? 'passed' : 'failed', score: score }));
            tx.set(r.state, {
                uid: uid, lessonPartId: lessonPartId, activeQuizId: null, lastResultMs: nowMs,
                retryAtMs: retryAtMs, passedAtMs: passed ? nowMs : (Number(st.passedAtMs) || 0),
                expireAt: expireAt(Math.max(nowMs, retryAtMs)),
            }, { merge: true });
            const res = { success: true, lessonPartId: lessonPartId, passed: passed, score: score, total: QUESTIONS_PER_QUIZ,
                passMark: PASS_MARK, granted: granted, lessonParts: lessonParts };
            if (!passed) res.retryAtMs = retryAtMs;
            return res;
        });
        log('[citadel-quiz] submit ' + (out.success ? (out.passed ? 'pass' : 'miss') + (out.granted ? ' granted' : '') : out.code) + ' uid=' + shop.maskUid(uid));
        return out;
    }

    return { issue: issue, submit: submit };
}

module.exports = {
    createLessonQuizService,
    buildSet,
    grade,
    issueAllowed,
    ISSUE_LIMIT_PER_PART_HOUR,
    ISSUE_LIMIT_PER_DAY,
    QUIZ_PARTS,
    QUESTIONS_PER_QUIZ,
    PASS_MARK,
    RETRY_WAIT_MS,
    QUIZ_TTL_MS,
    KEEP_DAYS,
    MESSAGES,
};
