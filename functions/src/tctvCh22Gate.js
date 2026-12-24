'use strict';

// Timechain TV channel 22 "BQ Originals" is Premium only (Phil, Dec 3, 2026;
// ships with Premium on Jan 3, 2027). Server gate for tctvWatchHeartbeat.
//
// While the caller's fresh presence is on bq-originals, watch credit needs:
//   1. server-side Premium: the premium_entitlements/{uid} doc is active
//      (premium.isPremiumActive, the same check behind premium.active), or the
//      Firebase admin custom claim; and
//   2. a Bitcoin Quest Original id (tctvOriginals.isOriginal). A YouTube id,
//      including the public Shorts used as stand-ins on ch22 today, never
//      earns credit on this channel.
// Kid accounts and kid/classroom student seats get no access. The paying
// adult (plan owner) on a Family or Classroom plan gets access like any
// Premium member. Channel 22 Premium includes trial and referral-week
// Premium (Phil, Dec 23, 2026, 8:14 PM ET); this is isPremiumActive, not paid-only.
// The client lock is never trusted: videoId and station come from the caller,
// but entitlement is read on the server.

const premium = require('./premium');
const originals = require('./tctvOriginals');
const kidsAccount = require('../kids-account');

const CH22_STATION = 'bq-originals';

// Kid seats and classroom student seats stay locked (Phil, Dec 17, 2026).
// The paying adult on a Family or Classroom plan (the plan owner) is not
// restricted. Family/Classroom plans are not sold yet (#322 refuses them
// until adult ID verification ships) and seats do not exist in this repo,
// so seats are recognised by explicit seat markers as well as the kids and
// student flags. Plan names alone (family_monthly, classroom) no longer lock.
const SEAT_BOOL_FLAGS = ['seat', 'isSeat', 'familySeat', 'classroomSeat', 'student', 'isStudent'];
const SEAT_LABELS = ['student', 'seat', 'family-seat', 'classroom-seat', 'family-child'];
const SEAT_ROLES = ['seat', 'member', 'child', 'kid', 'student'];

// Channel 22 itself ships Jan 3, 2027 12:00 AM ET (Phil, Dec 17, 2026). Before
// then, live refuses ch22 watch credit for non-admins. The staging project
// allows it early, matching the client staging override. Admins always pass
// this check (kids and seat rules still apply below).
const CH22_LAUNCH_MS = Date.parse('2027-01-03T05:00:00.000Z');
const STAGING_PROJECT = 'bitcoin-quest-staging';

function ch22LaunchOpen(nowMs, projectId) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (now >= CH22_LAUNCH_MS) return true;
    const pid = projectId || process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
    return pid === STAGING_PROJECT;
}

// Channel 22 YouTube stand-ins (public Shorts) from tctv-ch22-catalog.js.
// A test fails if the two lists drift apart.
const CH22_STANDIN_YT_IDS = [
    '2X-cUn5JuAk', '9py5vTHa_R8', 'Dm9LSP2VwfM', 'E0fUmkk8ZO4', 'OvJWkpzYINc',
    'dOUL2hzLXJk', 'j5twFOn2Rq4', 'nI5GX91aNrc', 'zOQetZgXz48',
];

function isCh22VideoId(videoId) {
    if (typeof videoId !== 'string' || !videoId) return false;
    return originals.isOriginal(videoId) || CH22_STANDIN_YT_IDS.indexOf(videoId) !== -1;
}

// True when the stored presence, a request station, or the requested video
// points at channel 22, so the gate does not depend on the presence station
// alone.
function ch22Indicated(input) {
    const i = input || {};
    return isCh22Station(i.presenceStation) || isCh22Station(i.requestStation) || isCh22VideoId(i.videoId);
}

function isCh22Station(station) {
    return station === CH22_STATION;
}

// TODO(admin-perks): switch to the shared admin-as-Premium helper from
// feat/premium-admin-perks-1217 (functions/src/premiumPerks.js,
// hasPremiumPerkAccess({ ent, nowMs, auth, perk: 'tctvCh22' })) once it lands
// on feat/premium-checkout. Until then the admin claim is checked here.
function isAdminClaim(auth) {
    return !!(auth && auth.token && auth.token.admin === true);
}

function isSeatMarker(obj) {
    if (!obj || typeof obj !== 'object') return false;
    for (const f of SEAT_BOOL_FLAGS) if (obj[f] === true) return true;
    const role = String(obj.seatRole || obj.role || '').toLowerCase();
    if (obj.seatRole && SEAT_ROLES.indexOf(role) !== -1) return true;
    if (typeof obj.seatOf === 'string' && obj.seatOf) return true;
    if (typeof obj.planOwnerUid === 'string' && obj.planOwnerUid) return true;
    return false;
}

// True for kid accounts and kid/classroom student seats. The Family or
// Classroom plan owner is not restricted.
function isRestrictedAccount(user) {
    if (!user || typeof user !== 'object') return false;
    if (kidsAccount.isKidsAccount(user)) return true;
    if (isSeatMarker(user)) return true;
    if (SEAT_LABELS.indexOf(kidsAccount.accountLabel(user)) !== -1) return true;
    if (isSeatMarker(user.premium)) return true;
    return false;
}

// input: { station, videoId, entitlement, user, auth, nowMs }
// Returns { onCh22, allowed, premiumOk, originalOk, restricted, reason }.
function ch22CreditCheck(input) {
    const i = input || {};
    if (!isCh22Station(i.station)) {
        return { onCh22: false, allowed: true, reason: '' };
    }
    const admin = isAdminClaim(i.auth);
    if (!admin && !ch22LaunchOpen(i.nowMs, i.projectId)) {
        return {
            onCh22: true,
            allowed: false,
            premiumOk: false,
            originalOk: originals.isOriginal(i.videoId),
            restricted: isRestrictedAccount(i.user),
            reason: 'ch22-not-launched',
        };
    }
    const access = i.access === 'open' ? 'open' : 'premium'; // missing => premium (fail closed)
    if (access === 'open') {
        const restrictedOpen = isRestrictedAccount(i.user);
        // Open state: watching needs no Premium. Watch credit stays as today:
        // only Premium (incl. trial and referral week) or admin, and only for
        // hosted Originals. YouTube items never earn credit.
        const paidOpen = premium.isPremiumActive(i.entitlement || null, i.nowMs) === true;
        const creditOk = !restrictedOpen && (paidOpen || isAdminClaim(i.auth));
        const hostedOk = originals.isOriginal(i.videoId);
        return {
            onCh22: true,
            allowed: creditOk && hostedOk,
            premiumOk: creditOk,
            originalOk: hostedOk,
            restricted: restrictedOpen,
            access: 'open',
            reason: restrictedOpen ? 'ch22-restricted-account' : (!creditOk ? 'ch22-premium-required' : (hostedOk ? '' : 'ch22-not-original')),
        };
    }
    const restricted = isRestrictedAccount(i.user);
    const paid = premium.isPremiumActive(i.entitlement || null, i.nowMs) === true;
    const premiumOk = !restricted && (paid || isAdminClaim(i.auth));
    const originalOk = originals.isOriginal(i.videoId);
    let reason = '';
    if (restricted) reason = 'ch22-restricted-account';
    else if (!premiumOk) reason = 'ch22-premium-required';
    else if (!originalOk) reason = 'ch22-not-original';
    return {
        onCh22: true,
        allowed: premiumOk && originalOk,
        premiumOk: premiumOk,
        originalOk: originalOk,
        restricted: restricted,
        reason: reason,
    };
}

// Channel 22 access switch (Phil, Dec 23, 2026, 10:03 PM ET). Server-owned:
// premium_config/tctv_ch22 { access: 'open' | 'premium' }, which clients cannot
// read or write (firestore.rules). Default (no doc) is open.
//   open:    anyone who can use Timechain TV can watch, YouTube items included,
//            no Premium check. YouTube items earn no watch credit.
//   premium: today's Premium (incl. trial and referral week) or admin check;
//            only hosted (Stream) Originals are listed or played.
// Kid and seat rules apply in both states. A doc that cannot be read, or holds
// an unknown value, is treated as premium, so YouTube items are never shown
// behind a Premium check by accident.
const CH22_ACCESS_DOC = 'tctv_ch22';

function ch22AccessFromSnap(snap) {
    if (!snap || !snap.exists) return 'open';
    const d = snap.data() || {};
    if (d.access === 'open' || d.access === 'premium') return d.access;
    return 'unreadable';
}

function ch22AccessFromReadError() {
    return 'unreadable';
}

// What the client may be told: open, or premium (unreadable is reported as premium).
function ch22PublicAccess(access) {
    return access === 'open' ? 'open' : 'premium';
}

function isYoutubeCh22Id(videoId) {
    return typeof videoId === 'string' && CH22_STANDIN_YT_IDS.indexOf(videoId) !== -1;
}

module.exports = {
    CH22_STATION,
    CH22_LAUNCH_MS,
    ch22LaunchOpen,
    isCh22Station,
    isCh22VideoId,
    ch22Indicated,
    CH22_STANDIN_YT_IDS,
    isAdminClaim,
    isRestrictedAccount,
    ch22CreditCheck,
    CH22_ACCESS_DOC,
    ch22AccessFromSnap,
    ch22AccessFromReadError,
    ch22PublicAccess,
    isYoutubeCh22Id,
};
