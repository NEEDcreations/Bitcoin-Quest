'use strict';

// Question detection and skip rules (spec sections 2 and 3).

const QUESTION_START = /^(what|what's|whats|why|how|how's|hows|when|where|who|who's|which|can|could|should|would|is|are|am|does|do|did|will|explain|tell me|anyone know|does anyone|has anyone|anybody know)\b/i;

const SOCIAL = [
    /^(how'?s|how is|how was|what'?s|hows)\s+(your|everyone'?s|the|ur)\s+(weekend|day|week|night|morning|evening|life|family|summer|holiday|trip|vacation|monday|tuesday|wednesday|thursday|friday|saturday|sunday)[.!?,\s]*$/i,
    /^(how are you|how r u|how do you do|how you doing|how ya doing|how's it going|what'?s up|wassup|whats up|you good|you okay|how have you been|how'?s everyone doing|how'?s everybody|anyone (on|around|here)\??)[.!?,\s]*$/i,
];

// Today's rhetorical patterns from global-chat.js, kept as they are.
const RHETORICAL = [
    /^(my|your|our|his|her|their)\s+(seed phrase|private key|wallet|keys)[?!,.\s]/i,
    /never\s+share.*seed|never\s+give.*key|not your keys/i,
    /nice\s+try|just\s+kidding|lol|lmao|haha|\bj\/k\b/i,
    /not\s+your\s+keys.*not\s+your/i,
    /ya'?ll\s+are|you\s+(all|guys|all)\s+are/i,
];

const NACHO_TAG = /(^|\s)@(nacho|nacho-bot)\b/i;

function mentionsOf(text) {
    const out = [];
    const re = /(^|[^\p{L}\p{N}_])@([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,39})/gu;
    let m;
    while ((m = re.exec(String(text || '')))) out.push(m[2].trim());
    return out;
}

function tagsNacho(text) {
    return NACHO_TAG.test(String(text || ''));
}

function stripNachoTag(text) {
    return String(text || '').replace(/(^|\s)@(nacho|nacho-bot)\b[,:]?/gi, ' ').replace(/\s+/g, ' ').trim();
}

function wordCount(text) {
    return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

function isQuestion(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;
    if (tagsNacho(raw)) return true;
    const t = raw.replace(/[\s"'”’)]+$/, '');
    if (/\?\s*$/.test(t) || t.includes('?')) return !isSocial(raw);
    return QUESTION_START.test(t) && !isSocial(raw);
}

function isSocial(text) {
    const t = String(text || '').trim();
    return SOCIAL.some((re) => re.test(t));
}

function isRhetorical(text) {
    const t = String(text || '');
    return RHETORICAL.some((re) => re.test(t));
}

// Player-to-player: replies to or @mentions another player and not Nacho.
function isPlayerToPlayer(data, text) {
    if (tagsNacho(text)) return false;
    const mentions = mentionsOf(text).filter((n) => !/^nacho(-bot)?$/i.test(n));
    if (mentions.length) return true;
    if (data && data.replyTo && data.replyToName && !/nacho/i.test(String(data.replyToName))) return true;
    return false;
}

function hasLink(text) {
    return /(https?:\/\/|www\.)\S+/i.test(String(text || ''));
}

function normalizeQuestion(text) {
    return stripNachoTag(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function tokensOf(text) {
    const stop = new Set('the a an of to and or for in on is are was were be what why how does do did you your with from this that it i me my can could should would will please nacho'.split(' '));
    return normalizeQuestion(text).split(' ').filter((w) => w.length > 2 && !stop.has(w));
}

function similarity(a, b) {
    const A = new Set(tokensOf(a));
    const B = new Set(tokensOf(b));
    if (!A.size || !B.size) return normalizeQuestion(a) === normalizeQuestion(b) ? 1 : 0;
    let hit = 0;
    A.forEach((w) => { if (B.has(w)) hit++; });
    return hit / (A.size + B.size - hit);
}

module.exports = {
    QUESTION_START, mentionsOf, tagsNacho, stripNachoTag, wordCount, isQuestion, isSocial,
    isRhetorical, isPlayerToPlayer, hasLink, normalizeQuestion, tokensOf, similarity,
};
