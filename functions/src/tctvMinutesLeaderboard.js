'use strict';

// All-time Timechain TV Minutes Viewed leaderboard.
// One public doc, stats/tctv_minutes_leaderboard, rebuilt hourly by
// refreshTctvMinutesLeaderboard from users.tctvLifetimeSeconds (server watch
// counter, signed-in viewers). Ghost-mode and banned accounts are left out.
// Names and avatars come from public_profiles only; anything missing, blank,
// or email-shaped shows as "Anon". Rows carry no email or private field.

const BOARD_SIZE = 50;
const PIC_MAX = 8000;
const DOC_MAX = 800000;
const DOC_ID = 'tctv_minutes_leaderboard';

function displayName(username) {
    const name = String(username || '').replace(/\s+/g, ' ').trim();
    if (!name || /^(anon|anonymous)$/i.test(name)) return 'Anon';
    if (name.indexOf('@') !== -1) return 'Anon';
    return name.slice(0, 40);
}

function safePic(pic) {
    if (typeof pic !== 'string' || !pic || pic.length > PIC_MAX) return '';
    if (/^data:image\/(jpeg|jpg|png|webp);base64,[a-z0-9+/=]+$/i.test(pic)) return pic;
    if (/^https:\/\/[^\s"'<>]+$/i.test(pic) && pic.length < 500) return pic;
    return '';
}

function isBanned(user) {
    const u = user || {};
    return u.banned === true || !!u.ban_reason || u.flagged === true || u.satsDisabled === true;
}

function wholeSeconds(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(n);
}

// users: [{ id, data }], profiles: { uid: public_profiles data }
function buildDoc(users, profiles, nowMs) {
    const pubs = profiles || {};
    const eligible = [];
    (users || []).forEach(function (u) {
        const data = (u && u.data) || {};
        const uid = String((u && u.id) || '');
        if (!uid) return;
        const seconds = wholeSeconds(data.tctvLifetimeSeconds);
        if (seconds < 60) return; // under a minute shows as 0 min, left off
        const pub = pubs[uid] || null;
        if (data.ghostMode === true || (pub && pub.ghostMode === true)) return;
        if (isBanned(data)) return;
        eligible.push({
            uid: uid,
            name: displayName(pub && pub.username),
            avatar: safePic(pub && pub.profilePic),
            seconds: seconds,
            minutes: Math.floor(seconds / 60),
        });
    });
    eligible.sort(function (a, b) {
        if (b.seconds !== a.seconds) return b.seconds - a.seconds;
        const an = a.name.toLowerCase();
        const bn = b.name.toLowerCase();
        if (an !== bn) return an < bn ? -1 : 1;
        return a.uid.localeCompare(b.uid);
    });
    const totalMinutes = eligible.reduce(function (sum, r) { return sum + r.minutes; }, 0);
    const doc = {
        rows: eligible.slice(0, BOARD_SIZE).map(function (r, i) {
            return { rank: i + 1, uid: r.uid, name: r.name, avatar: r.avatar, minutes: r.minutes, seconds: r.seconds };
        }),
        totalUsers: eligible.length,
        totalMinutes: totalMinutes,
        updatedAt: Number(nowMs) || Date.now(),
    };
    if (JSON.stringify(doc).length > DOC_MAX) doc.rows.forEach(function (r) { r.avatar = ''; });
    return doc;
}

async function readAll(query) {
    const snap = await query.get();
    const rows = [];
    snap.forEach(function (doc) { rows.push({ id: doc.id, data: doc.data() || {} }); });
    return rows;
}

async function readProfiles(db, ids) {
    const out = {};
    for (let i = 0; i < ids.length; i += 300) {
        const chunk = ids.slice(i, i + 300);
        const refs = chunk.map(function (id) { return db.collection('public_profiles').doc(id); });
        const snaps = typeof db.getAll === 'function'
            ? await db.getAll.apply(db, refs)
            : await Promise.all(refs.map(function (ref) { return ref.get(); }));
        snaps.forEach(function (snap) {
            if (snap && snap.exists) out[snap.id] = snap.data() || {};
        });
    }
    return out;
}

async function refresh(db, nowMs) {
    const users = await readAll(db.collection('users').where('tctvLifetimeSeconds', '>', 0));
    const candidates = users.filter(function (u) {
        return wholeSeconds(u.data.tctvLifetimeSeconds) >= 60 && u.data.ghostMode !== true && !isBanned(u.data);
    });
    const profiles = await readProfiles(db, candidates.map(function (u) { return u.id; }));
    const doc = buildDoc(users, profiles, nowMs);
    await db.collection('stats').doc(DOC_ID).set(doc);
    return doc;
}

module.exports = {
    BOARD_SIZE: BOARD_SIZE,
    DOC_ID: DOC_ID,
    displayName: displayName,
    safePic: safePic,
    isBanned: isBanned,
    buildDoc: buildDoc,
    refresh: refresh,
};
