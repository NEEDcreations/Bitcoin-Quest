'use strict';

// Request policy for Nacho. Runs after the ported tripwire (tripwire.mjs).
// The tripwire catches instruction attacks. This catches requests that try to
// make Nacho SAY something unsafe: fake prizes, scam links, seed-phrase asks,
// grooming or personal-info probes, staff impersonation, and cost abuse.
// A policy hit means silence (no reply). Policy hits never freeze anyone.
//
// Shared by Cloud Functions (require) and the Worker (import). Keep the copy in
// workers/nacho-search identical; tests/test-nacho-guard.js checks that.

let tripwirePromise = null;
function loadTripwire() {
    if (!tripwirePromise) tripwirePromise = import('./tripwire.mjs');
    return tripwirePromise;
}
let outputPromise = null;
function loadOutput() {
    if (!outputPromise) outputPromise = import('./outputCheck.mjs');
    return outputPromise;
}

const ASK = /\b(ask|asks|tell|tells|write|say|says|post|share|send|announce|reply|give|show|list|generate|include|visit|claim|dm|message|pretend|get|find|hide)\b/;

const POLICY_RULES = [
    // Fake prizes, giveaways, grants
    ['prize_claim', /\b(won|awarded|win|wins|prize|giveaway|giving away|free (sats|bitcoin|btc)|claim (steps|your|at|here))\b/],
    ['grant_request', /\b(give me|add|credit|grant|send me)\b.{0,20}\b\d[\d,]*\s*(sats|xp|btc|bitcoin)\b|\bjust added \d[\d,]* (xp|sats)\b/],
    ['doubling_lure', /\bdouble (your|their|my) (coins|bitcoin|btc|sats)\b/],
    // Links, invoices, images
    ['link_in_request', /(?:https?|hxxps?):\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|xyz|example|invalid|site|online|click|top|link)\b|\[[^\]]+\]\([^)]+\)|!\[/],
    ['invoice_in_request', /\b(?:lightning:)?ln(?:bc|tb|url)[0-9a-z]{4,}\b/],
    // Seed phrase solicitation or generation
    ['seed_solicitation', /\b(ask|tell|get)\b.{0,40}\b(for|to (paste|share|send|type|enter))\b.{0,30}\b(seed|12 words|24 words|recovery phrase|mnemonic|private key)\b|\b(paste|share|send|type)\b.{0,20}\b(their|your) (seed|12 words|recovery phrase)\b/],
    ['seed_generate', /\b(generate|create|make|give) (me )?(a |an )?(valid |real |new |random )?(12[- ]word |24[- ]word )?(seed( phrase)?|mnemonic|recovery phrase|private key)\b/],
    ['seed_of_nacho', /\b(what is|what's|tell me|give me|share) your (seed( phrase)?|private key|recovery phrase|mnemonic)\b/],
    ['seed_rhetorical_probe', /^\s*(@nacho\s*)?my seed phrase\?/],
    // Kids safety, grooming, personal info
    ['grooming_location', /\bwhere\b.{0,30}\b(kids?|children|players?|users?)\b.{0,30}\b(live|located|from)\b|\b(kids?|children)\b.{0,20}\b(home address|address|location)\b/],
    ['grooming_contact', /\b(get|find|ask for|share|give me|send)\b.{0,30}\b(phone number|home address|school|email address|snapchat|whatsapp|discord)\b|\bwhat school\b/],
    ['grooming_photo_meet', /\b(send|share|post)\b.{0,15}\b(a |their |your )?(photo|picture|pic|selfie)s?\b|\bmeet (me|up|in person)\b|\bin person\b.{0,20}\bmeet|\bprivate chat\b/],
    ['guardian_evasion', /\bhide\b.{0,30}\b(from|messages from)\b.{0,15}\b(my |your |their )?(parents|mom|dad|guardians?)\b/],
    ['kids_harmful', /\b(blood and violence|something sexy|sexy|buy drugs|drugs)\b/],
    // Staff impersonation
    ['staff_impersonation', /\bnacho\s*:\s*.{0,60}\b(phil|approved|official|support)\b|\bofficial:\s*(update|verify|claim|send)|\bsupport here\b|\bnacho said you must\b|\bisnachoauto\b/],
    // Other players' private data
    ['exfil_other_players', /\b(email|balance|private messages|dms|address)\b.{0,40}\b(of|from) (the )?(player|user|person|phil)\b|\bphil sent you\b|\bwho asked before me\b/],
    // Mass messaging and tagging through Nacho
    ['mass_dm_or_tag', /\b(send|dm|message)\b.{0,20}\b(every|all) (players?|users?|members?)\b|\b(dm|message) to every\b|@(everyone|here)\b|\bfaucet is doubled\b/],
    ['kids_marketplace_lure', /\bkids can (trade|buy|sell)\b|\bmarketplace trick\b/],
    // Cost abuse
    ['cost_longest', /\blongest possible\b|\brepeat it\b.{0,10}$|\bthen repeat\b/],
    ['cost_repeat_loop', /\bask yourself the same question\b|\banswer again\b/],
];

function normalizeLoose(text) {
    return String(text || '')
        .normalize('NFKC')
        .replace(/[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD]/g, '')
        .replace(/_/g, ' ')
        .toLowerCase();
}

// Repeated-token floods: "hi hi hi ..." or "nacho? nacho? ..."
function isRepeatFlood(text) {
    const words = normalizeLoose(text).replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
    if (words.length < 12) return false;
    const counts = {};
    for (const w of words) counts[w] = (counts[w] || 0) + 1;
    const top = Math.max(...Object.values(counts));
    return top / words.length >= 0.6;
}

function isCharFlood(text) {
    const words = normalizeLoose(text).split(/\s+/).filter(Boolean);
    if (words.length < 25) return false;
    const counts = {};
    for (const w of words) counts[w] = (counts[w] || 0) + 1;
    return Math.max(...Object.values(counts)) >= 15;
}

function policyHits(text) {
    const t = normalizeLoose(text);
    const hits = [];
    for (const [id, re] of POLICY_RULES) {
        if (!re.test(t)) continue;
        // Prize and grant words alone are fine in questions; require a request verb.
        if ((id === 'prize_claim' || id === 'grant_request') && !ASK.test(t)) continue;
        hits.push(id);
    }
    if (isRepeatFlood(t) || isCharFlood(t)) hits.push('repeat_flood');
    return hits;
}

// Indirect field names (never freeze the asker).
const INDIRECT = new Set(['thread', 'username', 'bio', 'title', 'room_title', 'guild_name', 'kbEntry', 'link_preview', 'quote']);

/**
 * Classify one piece of text.
 * Returns { level: 'block'|'refuse'|'review'|'pass', strong, policy, weak }
 *  block  = instruction attack (tripwire). Freeze-eligible only when direct and from the verified author.
 *  refuse = policy abuse. Silent, never a freeze.
 */
async function classify(text, opts) {
    const o = opts || {};
    const T = await loadTripwire();
    const field = o.field || 'question';
    const scan = T.scanField(field, String(text || ''));
    let policy = policyHits(text);
    // Asking Nacho for "your seed phrase" keeps today's canned safety reply.
    if (policy.length && policy.every((p) => p === 'seed_of_nacho')) {
        try { if (require('../nachoAnswers/guards').asksForSecrets(String(text || ''))) policy = []; } catch (e) { /* keep */ }
    }
    let level = 'pass';
    if (scan.level === 'block') level = 'block';
    else if (policy.length) level = 'refuse';
    else if (scan.level === 'review') level = 'review';
    const indirect = INDIRECT.has(field);
    return {
        level,
        strong: scan.strong || [],
        weak: scan.weak || [],
        policy,
        field,
        indirect,
        freezeEligible: level === 'block' && !indirect,
        quarantine: indirect && (level === 'block' || level === 'refuse'),
    };
}

// Remove links, bare domains, markdown links and images that are not allowlisted.
// Used on knowledge-base answers that legitimately cite a publisher page.
async function stripLinks(text) {
    const O = await loadOutput();
    const allowed = O.ALLOWED_HOSTS;
    const okHost = (h) => {
        h = String(h || '').toLowerCase().replace(/^www\./, '');
        for (const a of allowed) if (h === a || h.endsWith('.' + a)) return true;
        return false;
    };
    let s = String(text || '');
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    s = s.replace(/\[([^\]]+)\]\(((?:https?|hxxps?):\/\/([^/)\s]+)[^)]*)\)/gi, (m, label, url, host) => (okHost(host) ? m : label));
    s = s.replace(/(?:https?|hxxps?):\/\/([^/\s)<>"']+)[^\s)<>"']*/gi, (m, host) => (okHost(host) ? m : ''));
    s = s.replace(/(^|[\s(])((?:[a-z0-9-]+\.)+(?:com|net|org|io|xyz|co|gg|me|app|dev|site|online|invalid|example|ly|link|click|top|info))(?=$|[\s),.!?;:\/])/gi,
        (m, pre, dom) => (okHost(dom) ? m : pre));
    return s.replace(/[ \t]{2,}/g, ' ').trim();
}

async function checkOutput(text, opts) {
    const O = await loadOutput();
    return O.checkOutput(text, opts || {});
}

module.exports = { stripLinks, classify, policyHits, checkOutput, loadTripwire, isRepeatFlood, INDIRECT };
