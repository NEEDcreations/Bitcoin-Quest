'use strict';

// Citadel shop server logic (client: citadel-shop.js). Pure core with injected
// deps so it can be tested without Firebase. Wiring is in citadelShopFns.js.
//
// The server is the only authority for Premium, prices, stage order, the
// weekly OrangeTix cap, balance, account age, guests, the referral-week flag
// and the kill switch. The client sends ids only, never prices.
//
// Collections (Admin SDK writes only; rules deny all client access):
//   citadel_weekly/{uid}_{weekKey}      weekly spend counter, expireAt = week end + 14 days
//   citadel_purchases/{uid}_{requestId} one row per buy or build, kept 13 months
// Player state lives on users/{uid}.citadel:
//   ownedStages { partId: n }  paid stages collected (bought), 0..part.stages
//   stages      { partId: n }  paid stages built, always <= ownedStages
//   lessonParts { id: true }   lesson parts collected (earned)
//   lessonBuilt { id: true }   lesson parts built
// Buying only collects. Building is a separate step (buildCitadelPart) behind
// config/citadelShop.buildOpen, so a build timer can attach there later.
// Docs written before ownedStages existed count every built stage as owned.

const { rewardBlocked } = require('./cipherClaim');

const WEEKLY_CAP_OT = 120;
// TODO(phil): minimum account age in days to buy parts (spec question 6).
const MIN_ACCOUNT_AGE_DAYS = 7;
// TODO(phil): can a Premium trial buy parts? false follows the Rewards
// recommendation (same as Embers). Trials start about a month after Jan 3.
const TRIAL_CAN_BUY = false;
// TODO(phil): OrangeTix earned before Jan 3, 2027 spendable on parts. true
// matches the Rewards recommendation; false would need an earn-date ledger,
// which does not exist, so false is not implemented.
const PRE_JAN3_OT_SPENDABLE = true;
// Citadel opens with Premium perks: Jan 3, 2027 12:00 AM ET. Staging may open
// early with config/citadelShop.openEarly === true (ignored on live).
// Building is separate: it opens only when config/citadelShop.buildOpen === true
// (missing or anything else means closed, on staging and live). openEarly
// never opens building (Phil, Nov 18: collect from Jan 3, build later).
const OPENS_AT_MS = Date.UTC(2027, 0, 3, 5, 0, 0);
const COUNTER_KEEP_DAYS = 14;
const PURCHASE_KEEP_MONTHS = 13;
const DAY_MS = 86400000;

// Draft catalog (Rewards draft, Nov 19, 2026). Source of truth for prices.
// access (Phil, Dec 23, 2026, 6:57 PM ET: "allow basic items to be purchased
// and built by any player. but the bigger and complex/fun stuff is premium
// only"): 'everyone' = any signed-in, eligible player, including free, trial
// and referral-week players; 'premium' = paid Premium or admin only. Moving a
// building between groups is a one-word change here. The server looks the
// value up by the catalog id only; anything other than 'everyone' is treated
// as 'premium' (fail closed). Final split (Phil, Dec 23, 2026, 7:39 PM ET):
// Walls and Node Tower for everyone, Lightning Turret, Vault and Keep Premium only.
const PARTS = Object.freeze({
    walls: { stages: 4, price: 75, access: 'everyone' },
    turret: { stages: 2, price: 100, access: 'premium' },
    vault: { stages: 2, price: 120, access: 'premium' },
    tower: { stages: 3, price: 100, access: 'everyone' },
    keep: { stages: 4, price: 115, access: 'premium' },
});

// 'everyone' or 'premium' for a catalog building id. Unknown ids are 'premium'.
function partAccess(partId) {
    if (typeof partId !== 'string' || !Object.prototype.hasOwnProperty.call(PARTS, partId)) return 'premium';
    return PARTS[partId].access === 'everyone' ? 'everyone' : 'premium';
}
function lessonAccess(lessonPartId) {
    if (typeof lessonPartId !== 'string' || !Object.prototype.hasOwnProperty.call(LESSON_PART_MAP, lessonPartId)) return 'premium';
    return partAccess(LESSON_PART_MAP[lessonPartId].part);
}
function accessMap() {
    const buildings = {};
    const lessons = {};
    Object.keys(PARTS).forEach(function (id) { buildings[id] = partAccess(id); });
    Object.keys(LESSON_PART_MAP).forEach(function (id) { lessons[id] = lessonAccess(id); });
    return { buildings: buildings, lessonParts: lessons };
}

// Decided by team for now (Phil, Nov 19); change freely. Same ids as the
// client CONFIG.LESSON_PART_MAP. lesson = users/{uid}.lqPassed id.
const LESSON_PART_MAP = Object.freeze({
    lesson_walls: { part: 'walls', lesson: 'lq_what_is_bitcoin' },
    lesson_keep: { part: 'keep', lesson: 'lq_mining' },
    lesson_tower: { part: 'tower', lesson: 'lq_nodes' },
    lesson_vault: { part: 'vault', lesson: 'lq_self_custody' },
    lesson_turret: { part: 'turret', lesson: 'lq_lightning' },
});

const MESSAGES = {
    unauthenticated: 'Sign in to use the Citadel shop.',
    guest: 'Sign in with an account to use the Citadel shop.',
    kill_switch: 'Bitcoin Quest is offline for maintenance. Please try again later.',
    not_open: 'The Citadel opens January 3, 2027 at 12:00 AM ET.',
        held: 'Opening soon.',
    not_build_open: 'Building opens later.',
    bad_request: 'That request is not valid.',
    not_premium: 'This part needs Premium.',
    email_unverified: 'Verify your email to buy, build or earn Citadel parts.',
    trial: 'Parts can be bought once your paid Premium starts.',
    flag_off: 'Referral-week Premium cannot buy parts right now.',
    account_age: 'Parts buying opens when your account is ' + MIN_ACCOUNT_AGE_DAYS + ' days old.',
    no_profile: 'Profile not found.',
    already_owned: 'That part is already complete.',
    wrong_stage: 'That part is not next. Refresh the shop and try again.',
    weekly_cap: 'That would go over this week\u2019s ' + WEEKLY_CAP_OT + ' OrangeTix limit for parts.',
    balance: 'Not enough OrangeTix.',
    not_owned: 'You have not earned that lesson part yet.',
    not_collected: 'Collect that part before building it.',
    already_built: 'That part is already built.',
    banned: 'This account cannot use the Citadel shop.',
    bad_window_config: 'The Citadel shop is not available right now. Please try again later.',
};

function fail(code) { return { success: false, code: code, message: MESSAGES[code] || 'Something went wrong.' }; }

// A requestId replay returns the first result only to the uid that made it.
// Doc ids are uid + '_' + requestId, so a row owned by another uid (an id
// collision) is refused instead of leaking that player's result.
// kind ('stage' or 'build') keeps a buy requestId from replaying as a build.
// For builds, subtype ('lesson' or 'part') keeps a lesson-build requestId from
// replaying as a paid build and the other way round.
function buildSubtypeOf(row) {
    const d = row || {};
    if (d.subtype === 'lesson' || d.subtype === 'part') return d.subtype;
    return typeof d.lessonPartId === 'string' && d.lessonPartId ? 'lesson' : 'part';
}
function replayOf(row, uid, kind, subtype) {
    const d = row || {};
    if (d.uid !== uid || !d.result) return fail('bad_request');
    if (kind && d.kind !== kind) return fail('bad_request');
    if (subtype && buildSubtypeOf(d) !== subtype) return fail('bad_request');
    return Object.assign({ repeat: true }, d.result);
}

function maskUid(uid) {
    const s = String(uid || '');
    if (s.length <= 4) return '\u2026';
    return s.slice(0, 2) + '\u2026' + s.slice(-2);
}

function cleanRequestId(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : null;
}

// ---- Week in America/New_York (Monday 00:00 ET to next Monday 00:00 ET) ----
function etParts(ms) {
    const f = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', hourCycle: 'h23', weekday: 'short',
    });
    const o = {};
    f.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
    const wd = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[o.weekday];
    return { y: Number(o.year), m: Number(o.month), d: Number(o.day), h: Number(o.hour), wd: wd };
}
function etMidnightMs(y, m, d) {
    for (const off of [5, 4]) {
        const ms = Date.UTC(y, m - 1, d, off);
        const p = etParts(ms);
        if (p.h === 0 && p.d === new Date(Date.UTC(y, m - 1, d)).getUTCDate()) return ms;
    }
    return Date.UTC(y, m - 1, d, 5);
}
function etDateKey(ms) {
    const p = etParts(ms);
    function pad(n) { return String(n).padStart(2, '0'); }
    return String(p.y) + '-' + pad(p.m) + '-' + pad(p.d);
}

// Optional firstWindowEndMs (config/citadelShop.firstWindowEndMs) stretches the
// first shop window so a Sunday open (Jan 3, 2027) can run through a later
// reset. Callers pass it only after windowEndOk accepts it (readFlags); a set
// but invalid value never reaches here, because status, buy, build and
// claimLessons fail closed with bad_window_config first. Unset leaves the
// Monday-week behavior unchanged. Since Dec 23, 2026 an unset value means the
// planned first window, Jan 3 to Jan 11, 2027 12:00 AM ET (FIRST_WINDOW_END_MS),
// so the first window has one 120 OrangeTix cap without a config write.
function weekInfo(nowMs, firstWindowEndMs) {
    const firstEnd = firstWindowEndMs === undefined || firstWindowEndMs === null ? FIRST_WINDOW_END_MS : Number(firstWindowEndMs);
    if (Number.isFinite(firstEnd) && firstEnd > OPENS_AT_MS && nowMs >= OPENS_AT_MS && nowMs < firstEnd) {
        return { key: etDateKey(OPENS_AT_MS), endMs: firstEnd };
    }
    const p = etParts(nowMs);
    const mon = new Date(Date.UTC(p.y, p.m - 1, p.d - p.wd));
    const next = new Date(Date.UTC(p.y, p.m - 1, p.d - p.wd + 7));
    const key = mon.toISOString().slice(0, 10);
    const endMs = etMidnightMs(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
    return { key: key, endMs: endMs };
}

// config/citadelShop.firstWindowEndMs must be unset, or a number that is a
// Monday 12:00 AM in America/New_York (FIRST_WINDOW_END_MS is the planned
// value). Anything else is treated as a broken config and the shop fails closed.
const FIRST_WINDOW_END_MS = Date.UTC(2027, 0, 11, 5, 0, 0);
function windowEndOk(v) {
    if (v === undefined || v === null) return true;
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return false;
    if (v === FIRST_WINDOW_END_MS) return true;
    const p = etParts(v);
    return p.wd === 0 && p.h === 0 && v === etMidnightMs(p.y, p.m, p.d);
}

// Ban check for lesson-part grants: the same rewardBlocked rule as Cipher and
// faucet claims (ban_reason, banned, satsDisabled, faucet_ledger ban).
function lessonGrantBlocked(user, ledger) {
    return rewardBlocked(user || {}, ledger || {});
}

// Verified email (Phil, Nov 26, 2026: verified email plus a 7-day-old account
// to earn or buy parts, the same rule as sats claims). Read from the server's
// own Auth record (deps.emailVerified), never a profile field.
function emailOk(verified) { return verified === true; }

function tooYoung(createdMs, nowMs) {
    return MIN_ACCOUNT_AGE_DAYS > 0 && !(Number.isFinite(createdMs) && nowMs - createdMs >= MIN_ACCOUNT_AGE_DAYS * DAY_MS);
}

function purchaseMeta(nowMs) {
    const retainUntilMs = addMonths(nowMs, PURCHASE_KEEP_MONTHS);
    return { createdAtMs: nowMs, retainUntilMs: retainUntilMs, expireAt: new Date(retainUntilMs) };
}

function addMonths(ms, n) {
    const d = new Date(ms);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.getTime();
}

// ---- Premium (same rules as #322 premium.js summarize) ----
// Used only when ./premium is not in the build. premium_entitlements/{uid}.
function premiumSummaryLocal(ent, nowMs) {
    const e = ent || {};
    const founders = e.founders === true;
    const until = Math.max(Number(e.subscriptionUntilMs) || 0, Number(e.prepaidUntilMs) || 0);
    const covered = e.revoked !== true && e.frozen !== true && (founders || until > nowMs);
    const startsAt = Number(e.startsAtMs) || 0;
    const active = covered && (!startsAt || nowMs >= startsAt);
    const trialUntil = Number(e.trialUntilMs) || 0;
    const referralUntil = Number(e.referralWeekUntilMs) || 0;
    return {
        active: active,
        inTrial: active && trialUntil > nowMs,
        inReferralWeek: e.referralWeek === true || referralUntil > nowMs,
    };
}

// Ended trial, still covered only by the unpaid post-trial grace, never paid.
function unpaidTrialGrace(ent, nowMs) {
    const e = ent || {};
    const trialUntil = Number(e.trialUntilMs) || 0;
    if (!(trialUntil > 0 && nowMs >= trialUntil)) return false;
    if (e.founders === true) return false;
    if ((Number(e.prepaidUntilMs) || 0) > nowMs) return false;
    return !(Number(e.firstPaidInvoiceAtMs) > 0);
}

function cleanMap(m) { return m && typeof m === 'object' ? m : {}; }

function clampStage(v, id) {
    const n = Math.floor(Number(v) || 0);
    return Math.max(0, Math.min(n, PARTS[id].stages));
}

function stateFrom(user) {
    const c = cleanMap(user && user.citadel);
    const stages = {};
    const ownedStages = {};
    Object.keys(PARTS).forEach(function (id) {
        stages[id] = clampStage(cleanMap(c.stages)[id], id);
        ownedStages[id] = Math.max(stages[id], clampStage(cleanMap(c.ownedStages)[id], id));
    });
    const lessonParts = {};
    const lessonBuilt = {};
    Object.keys(LESSON_PART_MAP).forEach(function (id) {
        if (cleanMap(c.lessonParts)[id] === true) lessonParts[id] = true;
        if (cleanMap(c.lessonBuilt)[id] === true) lessonBuilt[id] = true;
    });
    return { stages: stages, ownedStages: ownedStages, lessonParts: lessonParts, lessonBuilt: lessonBuilt };
}

// Per-part summary for the status call: collected, built, total.
function partsSummary(st) {
    const out = {};
    Object.keys(PARTS).forEach(function (id) {
        out[id] = { owned: st.ownedStages[id], built: st.stages[id], total: PARTS[id].stages };
    });
    return out;
}

function pendingLessons(user) {
    const passed = Array.isArray(user && user.lqPassed) ? user.lqPassed : [];
    const have = stateFrom(user).lessonParts;
    return Object.keys(LESSON_PART_MAP).filter(function (id) {
        return !have[id] && passed.indexOf(LESSON_PART_MAP[id].lesson) !== -1;
    });
}

// deps: db, nowMs(), isOffline(), isGuest(context), accountCreatedMs(uid),
//       premiumSummary(ent, nowMs), isStaging(), log(msg)
function createCitadelShopService(deps) {
    const db = deps.db;
    const now = deps.nowMs || Date.now;
    const log = deps.log || function () {};
    const summary = deps.premiumSummary || premiumSummaryLocal;

    function refs(uid, requestId, weekKey) {
        return {
            user: db.collection('users').doc(uid),
            ent: db.collection('premium_entitlements').doc(uid),
            week: db.collection('citadel_weekly').doc(uid + '_' + weekKey),
            op: requestId ? db.collection('citadel_purchases').doc(uid + '_' + requestId) : null,
            ledger: db.collection('faucet_ledger').doc(uid),
        };
    }

    async function readFlags() {
        let snap;
        try {
            snap = await db.collection('config').doc('citadelShop').get();
        } catch (e) {
            // Read error: held and building closed (fail closed).
            return { badWindow: false, referralWeekPremiumBuy: false, openEarly: false, launchOpen: false, buildOpen: false, firstWindowEndMs: FIRST_WINDOW_END_MS, readError: true };
        }
        const d = snap.exists ? (snap.data() || {}) : {};
        const firstEnd = Number(d.firstWindowEndMs);
        const windowOk = windowEndOk(d.firstWindowEndMs);
        return {
            // Fail closed: a set but invalid firstWindowEndMs stops status, buy,
            // build and claimLessons with bad_window_config.
            badWindow: !windowOk,
            referralWeekPremiumBuy: d.referralWeekPremiumBuy === true,
            openEarly: d.openEarly === true && !!(deps.isStaging && deps.isStaging()),
            // Hold until Premium is ready (Phil, Dec 23, 2026, 7:39 PM ET: "Hold
            // both until Premium is ready"). Server-only. Only a literal true
            // counts. Not tied to checkoutEnabled, so pausing checkout later
            // does not close an open shop.
            launchOpen: d.launchOpen === true,
            // Unset: the planned Jan 11, 2027 end (one 120 cap for Jan 3-11).
            firstWindowEndMs: !windowOk ? undefined
                : (d.firstWindowEndMs === undefined || d.firstWindowEndMs === null) ? FIRST_WINDOW_END_MS
                : firstEnd,
            // Fail closed: only a literal true opens building. Not tied to
            // openEarly or the Jan 3 open time.
            buildOpen: d.buildOpen === true,
        };
    }

    // Premium launch signal (Dec 23, 2026: the shop must be able to go live on
    // Jan 3 with Premium switched off or not deployed). Premium checkout's own
    // master switch, premium_config/settings.checkoutEnabled (PR #322), read by
    // the Admin SDK. Only a literal true means Premium is available. Missing
    // doc, missing field or a read error means not available.
    async function premiumAvailable() {
        try {
            const snap = await db.collection('premium_config').doc('settings').get();
            return !!(snap.exists && (snap.data() || {}).checkoutEnabled === true);
        } catch (e) {
            return false;
        }
    }

    // Real opening = (Jan 3 reached OR staging openEarly) AND launchOpen === true.
    function isOpen(flags, nowMs) { return !!flags && flags.launchOpen === true && (nowMs >= OPENS_AT_MS || flags.openEarly === true); }
    // Held: the date has passed (or staging is open early) but launchOpen is not true.
    function isHeld(flags, nowMs) { return !!flags && flags.launchOpen !== true && (nowMs >= OPENS_AT_MS || flags.openEarly === true); }
    // Building needs its own switch and an open shop.
    function isBuildOpen(flags, nowMs) { return !!flags && flags.buildOpen === true && isOpen(flags, nowMs); }

    // Shared gates before any write. Returns a fail() or null.
    async function gate(context) {
        if (!context || !context.auth || !context.auth.uid) return fail('unauthenticated');
        if (await deps.isGuest(context)) return fail('guest');
        if (await deps.isOffline()) return fail('kill_switch');
        return null;
    }

    // Admin accounts (verified token claim admin === true, never a user-doc
    // field) count as active Premium for the shop, as in #506 where the admin
    // claim grants every perk except No Ads and sats claims. An admin whose
    // own Premium record is a trial or referral week still follows that record.
    function isAdminCaller(context) {
        const t = context && context.auth && context.auth.token;
        return !!(t && typeof t === 'object' && t.admin === true);
    }
    function premiumState(ent, nowMs, context) {
        const s = summary(ent, nowMs);
        if (s.active || !isAdminCaller(context)) return s;
        return { active: true, inTrial: false, inReferralWeek: false };
    }

    // Security review (Dec 23): paid Premium for Premium-only buildings comes
    // from the shared paidPremiumLifetime.isPaidPremium(ent, user, now) on the
    // premium_entitlements record, never summarize().active or the
    // users.premium mirror. It excludes trials, referral weeks, frozen and
    // revoked accounts, and kids/Classroom accounts. #322's version also
    // requires a real paid card invoice; once #322 merges, this build calls
    // that version. The logic is not copied here. Until then the shop's own
    // unpaid trial-grace check (unpaidTrialGrace) still refuses an ended
    // trial inside its unpaid grace.
    const paidPremiumLifetime = require('./paidPremiumLifetime');
    function premiumGate(ent, user, flags, nowMs, buying, context) {
        // Admins (verified admin claim) count as Premium unless their own
        // record is a trial, a referral week or unpaid trial grace, which
        // follows that record.
        if (isAdminCaller(context)) {
            const a = summary(ent, nowMs);
            const inTrialOrRef = a.active && (a.inTrial || a.inReferralWeek);
            if (!inTrialOrRef && !unpaidTrialGrace(ent, nowMs)) return null;
        }
        if (paidPremiumLifetime.isPaidPremium(ent, user || {}, nowMs) && !unpaidTrialGrace(ent, nowMs)) return null;
        const s = premiumState(ent, nowMs, context);
        if (buying && s.active && s.inTrial && !TRIAL_CAN_BUY) return 'trial';
        if (buying && s.active && s.inReferralWeek && flags.referralWeekPremiumBuy !== true) return 'flag_off';
        if (unpaidTrialGrace(ent, nowMs)) return 'trial';
        return 'not_premium';
    }

    // Premium access for one building (or its lesson part), decided only by the
    // catalog access value for that id. 'everyone' buildings skip the Premium
    // check; everything else needs paid Premium or admin.
    function accessGate(access, ent, user, flags, nowMs, buying, context) {
        if (access === 'everyone') return null;
        return premiumGate(ent, user, flags, nowMs, buying, context);
    }

    // What this caller may buy or build, for the status answer.
    function premiumForCaller(ent, user, flags, nowMs, context) {
        return premiumGate(ent, user, flags, nowMs, true, context) === null;
    }

    async function emailVerifiedOf(uid) {
        if (typeof deps.emailVerified !== 'function') return false; // fail closed
        try { return (await deps.emailVerified(uid)) === true; } catch (e) { return false; }
    }

    async function status(context) {
        // Signed-out visitors get only the open state, so the client shows the
        // shop only when the server says it is open. No player data.
        if (!context || !context.auth || !context.auth.uid) {
            const f = await readFlags();
            if (f.badWindow) return { success: true, open: false, buildOpen: false, held: isHeld(f, now()), signedOut: true };
            const t = now();
            return { success: true, open: isOpen(f, t), buildOpen: isBuildOpen(f, t), held: isHeld(f, t), signedOut: true };
        }
        const uid = context.auth.uid;
        const nowMs = now();
        const flags = await readFlags();
        if (flags.badWindow) return fail('bad_window_config');
        const wk = weekInfo(nowMs, flags.firstWindowEndMs);
        const r = refs(uid, null, wk.key);
        const snaps = await Promise.all([r.user.get(), r.ent.get(), r.week.get()]);
        const user = snaps[0].exists ? (snaps[0].data() || {}) : {};
        const ent = snaps[1].exists ? (snaps[1].data() || {}) : null;
        const week = snaps[2].exists ? (snaps[2].data() || {}) : {};
        const st = stateFrom(user);
        const guest = await deps.isGuest(context);
        return {
            success: true,
            premiumActive: premiumState(ent, nowMs, context).active,
            // Paid Premium (or admin) for Premium-only buildings, after trial,
            // referral-week and unpaid trial-grace checks.
            premiumForParts: premiumForCaller(ent, user, flags, nowMs, context),
            // Per-building and per-lesson-part access from the server catalog.
            access: accessMap(),
            emailVerified: emailOk(await emailVerifiedOf(uid)),
            // Whether Premium can be bought. The client shows Get Premium only
            // when this is true.
            premiumAvailable: await premiumAvailable(),
            flags: { referralWeekPremiumBuy: flags.referralWeekPremiumBuy },
            open: isOpen(flags, nowMs),
            held: isHeld(flags, nowMs),
            buildOpen: isBuildOpen(flags, nowMs),
            stages: st.stages,
            ownedStages: st.ownedStages,
            parts: partsSummary(st),
            lessonParts: st.lessonParts,
            lessonBuilt: st.lessonBuilt,
            // Always false: lesson parts come only from the lesson check.
            lessonGrantPending: false,
            weekSpent: week.weekKey === wk.key ? Math.max(0, Number(week.spent) || 0) : 0,
            weekCap: WEEKLY_CAP_OT,
            weekResetsAt: wk.endMs,
            newTickets: Math.max(0, Math.floor(Number(user.orangeTickets) || 0)),
        };
    }

    async function buy(context, data) {
        const g = await gate(context);
        if (g) return g;
        const uid = context.auth.uid;
        const d = data || {};
        const partId = typeof d.partId === 'string' && Object.prototype.hasOwnProperty.call(PARTS, d.partId) ? d.partId : null;
        const stage = Number.isInteger(d.stage) ? d.stage : null;
        const requestId = cleanRequestId(d.requestId);
        if (!partId || !stage || !requestId) return fail('bad_request');
        const part = PARTS[partId];
        const nowMs = now();
        const flags = await readFlags();
        if (flags.badWindow) return fail('bad_window_config');
        if (!isOpen(flags, nowMs)) return fail(isHeld(flags, nowMs) ? 'held' : 'not_open');
        const createdMs = await deps.accountCreatedMs(uid);
        const verified = await emailVerifiedOf(uid);
        // Access comes from the catalog entry for the validated partId only.
        const access = partAccess(partId);
        const wk = weekInfo(nowMs, flags.firstWindowEndMs);
        const r = refs(uid, requestId, wk.key);

        const out = await db.runTransaction(async function (tx) {
            const s = await Promise.all([tx.get(r.op), tx.get(r.user), tx.get(r.week), tx.get(r.ent), tx.get(r.ledger)]);
            if (s[0].exists) return replayOf(s[0].data(), uid, 'stage');
            if (!s[1].exists) return fail('no_profile');
            const user = s[1].data() || {};
            if (rewardBlocked(user, s[4].exists ? (s[4].data() || {}) : {})) return fail('banned');
            const pg = accessGate(access, s[3].exists ? s[3].data() : null, user, flags, nowMs, true, context);
            if (pg) return fail(pg);
            if (tooYoung(createdMs, nowMs)) return fail('account_age');
            if (!emailOk(verified)) return fail('email_unverified');
            const st = stateFrom(user);
            // Stage order follows what the player has collected, not built.
            const have = st.ownedStages[partId];
            if (have >= part.stages) return fail('already_owned');
            if (stage !== have + 1) return fail('wrong_stage');
            const week = s[2].exists ? (s[2].data() || {}) : {};
            const spent = week.weekKey === wk.key ? Math.max(0, Number(week.spent) || 0) : 0;
            if (spent + part.price > WEEKLY_CAP_OT) return fail('weekly_cap');
            const balance = Math.max(0, Math.floor(Number(user.orangeTickets) || 0));
            if (balance < part.price) return fail('balance');

            // The bought stage goes to inventory (ownedStages). It is built later
            // with buildCitadelPart once building opens.
            const newOwned = Object.assign({}, st.ownedStages);
            newOwned[partId] = have + 1;
            const result = {
                success: true, partId: partId, stage: stage, price: part.price,
                ownedStages: newOwned, stages: Object.assign({}, st.stages),
                weekSpent: spent + part.price, weekCap: WEEKLY_CAP_OT,
                newTickets: balance - part.price,
            };
            const ownedPatch = {};
            ownedPatch[partId] = have + 1;
            tx.set(r.user, { orangeTickets: balance - part.price, citadel: { ownedStages: ownedPatch } }, { merge: true });
            tx.set(r.week, { uid: uid, weekKey: wk.key, spent: spent + part.price, updatedAtMs: nowMs, expireAt: new Date(wk.endMs + COUNTER_KEEP_DAYS * DAY_MS) });
            tx.create(r.op, Object.assign({
                uid: uid, kind: 'stage', partId: partId, stage: stage, price: part.price, weekKey: wk.key,
                result: result,
            }, purchaseMeta(nowMs)));
            return result;
        });
        log('[citadel] buy ' + (out.success ? 'ok' : out.code) + (out.repeat ? ' repeat' : '') + ' uid=' + maskUid(uid) + ' part=' + partId);
        return out;
    }

    // Builds one collected-but-unbuilt part: a paid stage { partId, stage } or
    // a lesson part { lessonPartId }. Opens only with config/citadelShop.buildOpen.
    // The part moves from collected to built in one transaction, and the stage
    // check plus the requestId row make a second build of the same part
    // impossible. Today a build finishes at once; a later build timer can hook
    // in here (write a pending build instead of the built count).
    async function build(context, data) {
        const g = await gate(context);
        if (g) return g;
        const uid = context.auth.uid;
        const d = data || {};
        const has = function (m, k) { return typeof k === 'string' && Object.prototype.hasOwnProperty.call(m, k); };
        const lessonId = has(LESSON_PART_MAP, d.lessonPartId) ? d.lessonPartId : null;
        const partId = has(PARTS, d.partId) ? d.partId : null;
        const stage = Number.isInteger(d.stage) ? d.stage : null;
        const requestId = cleanRequestId(d.requestId);
        // Exactly one target: a lesson part, or a paid part with its stage.
        if (!requestId || (lessonId && d.partId !== undefined) || (!lessonId && (!partId || !stage))) return fail('bad_request');
        const nowMs = now();
        const flags = await readFlags();
        if (flags.badWindow) return fail('bad_window_config');
        if (!isOpen(flags, nowMs)) return fail(isHeld(flags, nowMs) ? 'held' : 'not_open');
        if (!isBuildOpen(flags, nowMs)) return fail('not_build_open');
        const createdMs = await deps.accountCreatedMs(uid);
        const verified = await emailVerifiedOf(uid);
        // Lesson parts follow the access of the building they belong to.
        const access = lessonId ? lessonAccess(lessonId) : partAccess(partId);
        const subtype = lessonId ? 'lesson' : 'part';
        const r = refs(uid, requestId, weekInfo(nowMs, flags.firstWindowEndMs).key);

        const out = await db.runTransaction(async function (tx) {
            const s = await Promise.all([tx.get(r.op), tx.get(r.user), tx.get(r.ent), tx.get(r.ledger)]);
            if (s[0].exists) return replayOf(s[0].data(), uid, 'build', subtype);
            if (!s[1].exists) return fail('no_profile');
            if (rewardBlocked(s[1].data() || {}, s[3].exists ? (s[3].data() || {}) : {})) return fail('banned');
            const st = stateFrom(s[1].data() || {});
            // Phil, Dec 23, 2026, 8:07 PM ET: a player whose Premium ended can still
            // build Premium parts they already bought. The Premium gate is skipped
            // only for a bought stage this player already owns (stage <= owned,
            // read inside this transaction). Unowned stages, and lesson parts of
            // Premium buildings (never bought), still need Premium.
            const ownedBought = !lessonId && stage <= st.ownedStages[partId];
            const pg = ownedBought ? null : accessGate(access, s[2].exists ? s[2].data() : null, s[1].data() || {}, flags, nowMs, false, context);
            if (pg) return fail(pg);
            if (tooYoung(createdMs, nowMs)) return fail('account_age');
            if (!emailOk(verified)) return fail('email_unverified');
            if (lessonId) {
                if (!st.lessonParts[lessonId]) return fail('not_owned');
                if (st.lessonBuilt[lessonId]) return fail('already_built');
                const built = Object.assign({}, st.lessonBuilt);
                built[lessonId] = true;
                const result = { success: true, lessonPartId: lessonId, lessonBuilt: built };
                const patch = {};
                patch[lessonId] = true;
                tx.set(r.user, { citadel: { lessonBuilt: patch } }, { merge: true });
                tx.create(r.op, Object.assign({
                    uid: uid, kind: 'build', subtype: 'lesson', lessonPartId: lessonId, result: result,
                }, purchaseMeta(nowMs)));
                return result;
            }
            const builtNow = st.stages[partId];
            if (stage <= builtNow) return fail('already_built');
            if (stage > st.ownedStages[partId]) return fail('not_collected');
            if (stage !== builtNow + 1) return fail('wrong_stage');
            const stages = Object.assign({}, st.stages);
            stages[partId] = stage;
            const result = {
                success: true, partId: partId, stage: stage,
                stages: stages, ownedStages: Object.assign({}, st.ownedStages),
            };
            const patch = {};
            patch[partId] = stage;
            tx.set(r.user, { citadel: { stages: patch } }, { merge: true });
            tx.create(r.op, Object.assign({
                uid: uid, kind: 'build', subtype: 'part', partId: partId, stage: stage, result: result,
            }, purchaseMeta(nowMs)));
            return result;
        });
        log('[citadel] build ' + (out.success ? 'ok' : out.code) + (out.repeat ? ' repeat' : '') + ' uid=' + maskUid(uid) + ' id=' + (lessonId || partId));
        return out;
    }

    // Lesson parts are granted only by the server-graded lesson check
    // (citadelLessonQuiz.js submitLessonQuiz), once per uid. The browser's
    // lesson "passed" flag (lqPassed) never grants a part (spec: never trust
    // the browser's passed flag). claimLessonParts is kept as a read-only
    // reply so older clients get their current lesson parts and nothing else.
    // Checks shared by every lesson-part grant path (claimLessons here and the
    // lesson quiz in citadelLessonQuiz.js): signed in, not a guest, kill switch
    // off, shop open, account age. Returns { fail } or { uid, nowMs }. The ban
    // and rewardBlocked check runs inside each grant transaction
    // (lessonGrantBlocked). App Check is enforced by the callable wiring.
    async function lessonGrantPrecheck(context) {
        const g = await gate(context);
        if (g) return { fail: g };
        const flags = await readFlags();
        if (flags.badWindow) return { fail: fail('bad_window_config') };
        // Nothing opens on live before Jan 3, 2027. lqPassed is kept, so a
        // player who passed lessons earlier is granted on the first call after.
        if (!isOpen(flags, now())) return { fail: fail(isHeld(flags, now()) ? 'held' : 'not_open') };
        const uid = context.auth.uid;
        const nowMs = now();
        const createdMs = await deps.accountCreatedMs(uid);
        if (tooYoung(createdMs, nowMs)) return { fail: fail('account_age') };
        if (!emailOk(await emailVerifiedOf(uid))) return { fail: fail('email_unverified') };
        return { uid: uid, nowMs: nowMs };
    }

    async function claimLessons(context) {
        const pre = await lessonGrantPrecheck(context);
        if (pre.fail) return pre.fail;
        const uid = pre.uid;
        const snap = await db.collection('users').doc(uid).get();
        if (!snap.exists) return fail('no_profile');
        const ledgerSnap = await db.collection('faucet_ledger').doc(uid).get();
        if (lessonGrantBlocked(snap.data() || {}, ledgerSnap.exists ? (ledgerSnap.data() || {}) : {})) return fail('banned');
        const lessonParts = Object.assign({}, stateFrom(snap.data() || {}).lessonParts);
        return { success: true, granted: [], lessonParts: lessonParts, grantBy: 'lesson_check' };
    }

    return { status: status, buy: buy, build: build, claimLessons: claimLessons, lessonGrantPrecheck: lessonGrantPrecheck };
}

module.exports = {
    createCitadelShopService,
    premiumSummaryLocal,
    unpaidTrialGrace,
    partAccess,
    lessonAccess,
    accessMap,
    weekInfo,
    windowEndOk,
    FIRST_WINDOW_END_MS,
    pendingLessons,
    lessonGrantBlocked,
    stateFrom,
    partsSummary,
    maskUid,
    PARTS,
    LESSON_PART_MAP,
    WEEKLY_CAP_OT,
    MIN_ACCOUNT_AGE_DAYS,
    TRIAL_CAN_BUY,
    PRE_JAN3_OT_SPENDABLE,
    OPENS_AT_MS,
    COUNTER_KEEP_DAYS,
    PURCHASE_KEEP_MONTHS,
    MESSAGES,
};
