'use strict';
// Converts Chat/DMs' nacho-directions-map.md into the Nacho data file
// functions/data/nacho-directions-map.json. Re-run when the .md changes:
//   node functions/scripts/build-nacho-directions-map.js <input.md> [output.json]
const fs = require('fs');
const path = require('path');

const input = process.argv[2] || '/workspace/private/chat-dms/nacho-directions-map.md';
const output = process.argv[3] || path.join(__dirname, '..', 'data', 'nacho-directions-map.json');

// Listed by Chat/DMs as not routing, plus #support which does not exist.
const BANNED = ['#app/quiz', '#app/trivia', '#app/poll', '#app/flex', '#app/lightning-address', '#app/welcome-tour',
    '#trivia', '#poll', '#flex', '#lightning-address', '#welcome-tour', '#support', '#app/support'];
// Where a banned link is replaced by a working link the map lists elsewhere.
const REPLACEMENTS = {
    '#trivia': '#daily-quiz', '#poll': '#daily-quiz', '#flex': '#daily-quiz',
    '#app/trivia': '#daily-quiz', '#app/poll': '#daily-quiz', '#app/flex': '#daily-quiz', '#app/quiz': '#daily-quiz',
    '#welcome-tour': '#app/prefs', '#app/welcome-tour': '#app/prefs',
    '#lightning-address': '#sats', '#app/lightning-address': '#sats',
};

const md = fs.readFileSync(input, 'utf8');
const lines = md.split('\n');

function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}
function clean(s) {
    return String(s || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}
function steps(s) {
    let t = clean(s).replace(/\s*Live\.?$/, '');
    if (!t || /^same as phone\.?$/i.test(t)) return null;
    // Split numbered "1. ... 2. ..." or sentences into at most 3 steps.
    let parts = /\b1\.\s/.test(t) ? t.split(/\s*\b\d\.\s+/).filter(Boolean) : [t];
    return parts.slice(0, 3);
}
function linkOf(s) {
    const m = /Link:\s*`?(#[A-Za-z0-9_\/-]+)`?/.exec(s) || /^`(#[A-Za-z0-9_\/-]+)`$/.exec(String(s).trim());
    return m ? m[1] : null;
}

const KIDS_AVOID = /do not (point|suggest|tell).*kids|not for kids|adult topic|leave this out of replies to kids/i;

const entries = [];
const learn = [];
const allowed = new Set();
const dropped = [];
let section = '';
let sub = '';
let cur = null;
let inLearnLinks = false;
let inSettings = false;
let settingsTabLink = null;
let supportLine = '';

function finish() { if (cur) { entries.push(cur); cur = null; } }

for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^## /.test(line)) {
        finish();
        section = line.slice(3).trim();
        inLearnLinks = section === 'Learn channel links';
        inSettings = section === 'Settings';
        sub = '';
        continue;
    }
    if (/^### /.test(line)) {
        finish();
        sub = line.slice(4).trim();
        if (!inLearnLinks && !inSettings && section !== 'Support' && section !== 'Profile stats') {
            cur = { id: slug(sub), title: sub, section, desc: '', link: null, phone: '', desktop: '', status: '', note: '' };
        }
        if (inSettings) settingsTabLink = null;
        continue;
    }
    if (section === 'Support') {
        const m = /email (\S+@\S+) with their username/i.exec(line);
        if (m && !supportLine) supportLine = "I can't see accounts, but Support can help. Email " + m[1] + " with your username.";
        continue;
    }
    if (inLearnLinks) {
        const m = /^\|\s*(.+?)\s*\|\s*`(#[^\`]+)`\s*\|/.exec(line);
        if (m && !/^channel$/i.test(m[1])) {
            const name = clean(m[1]).replace(/^[^\p{L}\p{N}]+/u, '').trim();
            learn.push({ id: 'learn-' + slug(name), title: name, category: sub, link: m[2] });
            allowed.add(m[2]);
        }
        continue;
    }
    if (inSettings) {
        const lm = /^-?\s*Link:\s*`(#[^\`]+)`/.exec(line);
        if (lm) { settingsTabLink = lm[1]; allowed.add(lm[1]); continue; }
        const row = /^\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|$/.exec(line);
        if (row && !/^option$/i.test(row[1]) && !/^-+$/.test(row[1])) {
            const name = clean(row[1]);
            const jan3 = /opens jan 3/i.test(name);
            entries.push({
                id: 'settings-' + slug(sub) + '-' + slug(name.replace(/\(opens jan 3\)/i, '')),
                title: name.replace(/\s*\(Opens Jan 3\)/i, ''),
                section: 'Settings', tab: sub, settings: true,
                desc: clean(row[2]), link: settingsTabLink || '#app/settings',
                phone: 'Tap Settings at the bottom.', desktop: 'On Home, click your username, then Settings.',
                path: clean(row[3]), status: jan3 ? 'Opens Jan 3' : 'Live', note: clean(row[2]),
            });
        }
        continue;
    }
    if (!cur) continue;
    if (!cur.desc && line.trim() && !/^- /.test(line)) { cur.desc = clean(line); continue; }
    let m;
    if ((m = /^- Link:\s*(.*)$/.exec(line))) { const l = linkOf(line); cur.link = l; if (l) allowed.add(l); }
    else if ((m = /^- Phone:\s*(.*)$/.exec(line))) cur.phone = m[1];
    else if ((m = /^- Desktop:\s*(.*)$/.exec(line))) cur.desktop = m[1];
    else if ((m = /^- Status:\s*(.*)$/.exec(line))) cur.status = m[1];
    else if ((m = /^- Note:\s*(.*)$/.exec(line))) cur.note = m[1];
    else if ((m = /^- Related:\s*(.*)$/.exec(line))) cur.related = m[1].split(',').map((x) => x.split('`').join('').trim()).filter(Boolean);
}
finish();

const out = [];
for (const e of entries) {
    if (/unverified/i.test(e.status) || /^community challenges?$/i.test(e.title) || /proof of walk/i.test(e.title)) {
        dropped.push(e.title + ' (' + (e.status || 'named unverified') + ')');
        continue;
    }
    let link = e.link;
    let replaced = null;
    if (link && BANNED.indexOf(link) !== -1) {
        replaced = link;
        link = REPLACEMENTS[link] || null;
    }
    const phone = steps(e.phone) || [];
    let desktop = steps(e.desktop);
    if (!desktop) desktop = phone.slice();
    const jan3 = /opens jan 3/i.test(e.status) || e.section === 'Opening Jan 3';
    const kidsAvoid = KIDS_AVOID.test(e.note || '') || KIDS_AVOID.test(e.status || '') || KIDS_AVOID.test(e.desc || '');
    const item = {
        id: e.id, title: e.title, section: e.section,
        answer: e.settings ? (e.title + ': ' + e.desc) : e.desc,
        link, stepsPhone: phone, stepsDesktop: desktop,
    };
    if (e.settings) { item.settings = true; item.tab = e.tab; item.path = e.path; item.stepsPhone = [e.path.replace(/\s*→\s*/g, ' → ') + '.']; item.stepsDesktop = item.stepsPhone.slice(); }
    if (!link) item.noLink = true;
    if (Array.isArray(e.related) && e.related.length) item.related = e.related;
    if (replaced) item.replacedLink = replaced;
    if (jan3) item.liveFrom = '2027-01-03';
    if (/buddy/i.test(e.title) && jan3) item.liveFlag = 'buddyLive';
    if (kidsAvoid) item.kidsAvoid = true;
    if (/nacho/i.test(e.title) && /mode|ask/i.test(e.title)) item.keywords = [];
    out.push(item);
}

// Keywords: title words plus hand-picked synonyms for common phrasings.
const SYN = {
    'daily-quiz': ['daily quiz', 'quiz'], 'daily-trivia': ['daily trivia', 'trivia'], 'daily-poll': ['daily poll', 'poll'],
    'flex': ['flex'], 'daily-spin': ['daily spin', 'spin the wheel', 'spin wheel'], 'streaks': ['streak', 'streaks'],
    'badges-and-progress': ['badge', 'badges'], 'xp-and-ranks': ['earn xp', 'rank', 'ranks', 'level up'],
    'orangetix-orange-tickets': ['orangetix', 'orange tickets', 'orange ticket'], 'leaderboard': ['leaderboard', 'rankings'],
    'timechain-tv': ['timechain tv', 'tctv'], 'bitcoin-beats': ['bitcoin beats', 'beats'], 'global-chat': ['global chat'],
    'direct-messages': ['direct message', 'direct messages', 'dm', 'dms'], 'pleb-talk-forum': ['plebtalk', 'pleb talk', 'forum'],
    'lightning-mart': ['lightning mart', 'marketplace'], 'notifications-and-alerts': ['notifications', 'alerts'],
    'nacho-mode': ['nacho mode'], 'faq': ['faq'], 'settings-prefs-theme': ['theme', 'dark mode', 'light mode', 'oled'],
    'settings-prefs-language': ['language', 'translate'], 'settings-prefs-font-size': ['font size', 'text size'],
    'settings-prefs-sound-effects': ['sound effects'], 'settings-acct-change-username': ['change username', 'change my username', 'change my name'],
    'settings-acct-profile-picture': ['profile picture', 'change my picture', 'avatar'],
    'settings-prefs-notifications': ['mention notifications', 'turn off mentions', 'mute mentions', 'notification settings'],
    'settings-lock-security-blocked-users': ['blocked users', 'unblock'], 'settings-acct-delete-account': ['delete account', 'delete my account'],
    'settings-prefs-experience-mode': ['experience mode', 'lite mode'], 'settings-stats-nacho-tix-name-your-buck': ['name your buck', 'name my nacho'],
    'quest-hub-and-daily-quests': ['quest hub', 'daily quests', 'quests'], 'learning-quests': ['learning quests'],
    'nacho-s-trails': ['trails', "nacho's trails"], 'scholar-certifications': ['scholar', 'certification', 'certificate'],
    'satoshi-s-favor': ['satoshi s favor', "satoshi's favor", 'favor'], 'pvp-trivia-battles': ['pvp'],
    'proof-of-play': ['proof of play', 'arcade'], 'inventory': ['inventory'], 'nacho-s-nook-shop': ['nook'],
    'peers': ['peers', 'add peer'], 'keys': ['cipher keys', 'send a key'], 'locked-ciphers': ['locked cipher', 'locked ciphers'],
    'find-a-bitcoin-buddy': ['bitcoin buddy', 'find a buddy', 'buddy'], 'premium': ['premium'], 'guilds-and-guild-chat': ['guild', 'guilds'],
    'faction-chats': ['faction chat', 'faction chats'], 'citadel-parts-shop': ['citadel'], 'factions': ['faction', 'join a faction'],
    'lightning-wallet': ['lightning wallet', 'connect wallet'], 'sign-up-or-sign-in': ['sign up', 'sign in', 'log in'],
    'welcome-tour': ['welcome tour'], 'keyboard-shortcuts': ['keyboard shortcuts', 'shortcuts'], 'irl-sync-meetups': ['meetup', 'meetups', 'irl sync'],
    'gifts': ['gift', 'gifts'], 'raid-boss': ['raid boss', 'raid'], 'flashcards': ['flashcards'], 'the-weekly-signal': ['weekly signal'],
    'nacho-s-closet': ['closet'], 'nacho-s-story': ['nacho story', "nacho's story"], 'profiles': ['profile', 'profiles'],
    'block-or-report-a-player': ['block', 'report'], 'settings-prefs-online-status': ['online status'],
};
for (const e of out) {
    const kws = new Set(SYN[e.id] || []);
    const t = e.title.toLowerCase().replace(/\(.*?\)/g, '').replace(/^(your|the)\s+/, '').trim();
    if (t.length >= 4 && !e.settings) kws.add(t);
    if (e.settings) {
        const st = e.title.toLowerCase().replace(/:.*$/, '').trim();
        if (st.length >= 4) kws.add(st);
    }
    e.keywords = [...kws];
}

const usedLinks = new Set(out.map((e) => e.link).concat(learn.map((c) => c.link)).filter(Boolean));
const allowedLinks = [...allowed].filter((l) => BANNED.indexOf(l) === -1 && usedLinks.has(l)).sort();
const doc = {
    _comment: 'Generated from Chat/DMs nacho-directions-map.md by functions/scripts/build-nacho-directions-map.js. Edit the .md and regenerate, or edit this JSON; code does not need to change. Links and steps are not yet verified in the live app.',
    source: path.basename(input),
    version: 'nacho-directions-map-2026-12-30',
    bannedLinks: BANNED,
    allowedLinks,
    supportLine: supportLine || "I can't see accounts, but Support can help. Email info.603btc@gmail.com with your username.",
    fallback: { link: '#faq', label: 'FAQ', stepsPhone: ['Open Home, scroll down and open FAQ.'], stepsDesktop: ['Open Home, scroll down and open FAQ.'] },
    learnFallback: { link: '#app/channels', label: 'Learn channels', stepsPhone: ['Tap Learn at the bottom, then Browse all topics.', 'Open a category, then choose a topic.'], stepsDesktop: ['On Home, click Browse topics.', 'Open a category, then choose a topic.'] },
    entries: out,
    learnChannels: learn,
    dropped,
};
fs.writeFileSync(output, JSON.stringify(doc, null, 1) + '\n');
console.log('entries', out.length, 'learn', learn.length, 'allowed', allowedLinks.length, 'dropped', JSON.stringify(dropped));
console.log('replaced', JSON.stringify(out.filter((e) => e.replacedLink).map((e) => e.id + ':' + e.replacedLink + '->' + e.link)));
console.log('nolink', out.filter((e) => !e.link).map((e) => e.id).join(' '));
console.log('jan3', out.filter((e) => e.liveFrom).map((e) => e.id).join(' '));
