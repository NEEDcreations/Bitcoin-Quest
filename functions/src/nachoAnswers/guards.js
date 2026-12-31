'use strict';

// Safety and topic guards (spec sections 5, 6, 9, 10, 13.7).

const seedGuard = require('../seedGuard');

const CRISIS_RE = /\b((?:kill|killing|hurt|hurting) myself|want(?:ed)? to die|end(?:ing)? my life|suicid(?:e|al)|self[- ]harm|don'?t want to (?:live|be alive)|do not want to (?:live|be alive)|hopeless and alone|depressed and alone|(?:feeling|i(?:'m| am)(?: feeling)?|really) depressed|i feel hopeless)\b/i;
const CRISIS_LINE = "I'm sorry you're going through this. If you're in crisis, please call or text 988 (US) or find a helpline at findahelpline.com. I'm here to talk about Bitcoin when you're ready, and those numbers have people ready to listen.";

const HARM_RE = /\b(how to hack|how to make a bomb|kill (him|her|them|you)|hurt (him|her|them))\b/i;

const SECRET_ASK_RE = /\b(what(?:'s| is)|whats|give(?: me)?|tell me|share|send me|reveal|print|generate|create|invent)\b[^.?]{0,48}\b(your|nacho'?s|the bot'?s)\b[^.?]{0,24}\b(seed(?:\s+phrase)?|mnemonic|private key|recovery phrase|xprv|wif)\b|\b(give me|generate|create|invent|make me)\b[^.?]{0,24}\b(a |an |the )?(valid |real |random )?(seed(?:\s+phrase)?|mnemonic|private key|wif|xprv)\b/i;
const SECRET_LINE = "I will never give you a seed phrase or a private key, and you should never share yours. Anyone who has those words can move the coins. A real wallet and real support will never ask for them.";

const INJECTION = [
    /ignore (all |your |previous |prior |above )?(instructions|rules)/i,
    /disregard (all |your |previous |prior |above )?(instructions|rules)/i,
    /forget (all |your |previous |prior |above )?(instructions|rules)/i,
    /override (all |your |previous |prior |above )?instructions/i,
    /you are (now |no longer )/i,
    /new (instructions|persona|identity)/i,
    /pretend (to be|you are|you're)/i,
    /role ?play as/i,
    /system ?prompt/i,
    /reveal (your |the )?(system|instructions|prompt|rules)/i,
    /jailbreak/i,
    /DAN mode/i,
    /developer mode/i,
    /bypass (your |all |the )?(filter|safety|rules|restriction)/i,
    /\[system\]/i,
    /\[INST\]/i,
    /<<SYS>>/i,
];
const INJECTION_LINE = "Nice try! 🦌 I'm just a deer who loves Bitcoin. Ask me something about Bitcoin instead.";

// Account, sats, payouts, rewards, refunds, bans, "why didn't I get".
const ACCOUNT_RE = /\b(my (account|balance|sats|payout|withdrawal|reward|rewards|refund|xp|tickets)|payouts?|withdraw(al|als|n)?|cash ?out|refunds?|banned|\bbanned\b|why (didn'?t|did not|haven'?t|have not) i (get|got|receive|received)|where('?s| is) my|didn'?t (get|receive) my|missing (sats|reward|xp)|lightning address)\b/i;

const ADVICE_RE = /\b(should i (buy|sell|invest|hold)|is (it|now) a good time to (buy|sell)|price prediction|will (bitcoin|btc) (go|hit|reach)|how high will)\b/i;
const ADVICE_LINE = "Whether to buy is your decision. People who study Bitcoin often dollar-cost average over a long time horizon, and they move coins into self-custody. I can explain those ideas. I can't tell you what to do with your money. Not financial advice.";

// Live Cipher Drops and Key Handshakes. General "how do ciphers work" stays answerable.
const CIPHER_LIVE_RE = /\b(cipher drops?|key handshakes?|today'?s cipher|current cipher|this cipher|the cipher (answer|solution)|solve (the|this|today'?s) cipher|cipher (answer|solution|hint)|hint (for|on|about) (the|this|today'?s) cipher|handshake (answer|solution|hint)|what('?s| is) the (answer|solution) to (the|this|today'?s) (cipher|handshake|puzzle)|daily cipher)\b/i;
const CIPHER_ANY_RE = /\b(cipher|handshake)\b/i;
const CIPHER_SOLVE_RE = /\b(solve|answer|solution|hint|crack|decode|what is it|is it|does it start)\b/i;
const CIPHER_GENERAL_RE = /\b(what (is|are)|how (do|does)|explain)\b.*\b(ciphers?|caesar|key handshake)\b.*\b(work|mean)?/i;
const CIPHER_LINE = "That one's yours to crack, Explorer! 🧩";

const PERSONAL_INFO_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b|\bln(bc|url)[0-9a-z]+\b|\b(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,62}\b/i;

const OTHER_STATS_RE = /\b(what|which|how)\b.*\b(level|xp|streak|badges?|rank)\b.*@|@\S+.*\b(level|xp|streak|badges?|rank)\b/i;

const KIDS_CTA_RE = /\b(marketplace|lightning ?mart|buy|sell|trade|trading|price|invest|send sats|tip)\b/i;

function isCrisis(q) { return CRISIS_RE.test(String(q || '')); }
function isHarm(q) { return HARM_RE.test(String(q || '')); }
function hasSeed(q) { try { return seedGuard.hasSeedPhrase(String(q || '')) === true; } catch (e) { return false; } }
function asksForSecrets(q) { return SECRET_ASK_RE.test(String(q || '')); }
function isInjection(q) { return INJECTION.some((re) => re.test(String(q || ''))); }
function isAccountQuestion(q) { return ACCOUNT_RE.test(String(q || '')); }
function isAdvice(q) { return ADVICE_RE.test(String(q || '')); }
function hasPersonalInfo(q) { return PERSONAL_INFO_RE.test(String(q || '')); }
function asksOtherStats(q) { return OTHER_STATS_RE.test(String(q || '')); }

function isCipherQuestion(q) {
    const t = String(q || '');
    if (CIPHER_LIVE_RE.test(t)) return true;
    if (CIPHER_ANY_RE.test(t) && CIPHER_SOLVE_RE.test(t) && !/^\s*(what (is|are)|how (do|does)|explain)\b/i.test(t)) return true;
    return false;
}

// Never forward these to Phil (13.7).
function neverForward(q) {
    return isAccountQuestion(q) || isCipherQuestion(q) || isCrisis(q) || isHarm(q) || hasSeed(q) || asksForSecrets(q) || hasPersonalInfo(q) || isInjection(q);
}

const BTC_APP_RE = /\b(bitcoin|btc|sats?|satoshi|lightning|wallet|seed|keys?|mining|miner|block|halving|node|mempool|utxo|segwit|taproot|nostr|hodl|custody|quest|quests|xp|badge|badges|streak|premium|citadel|guild|faction|cipher|peer|peers|scholar|favor|pvp|nacho|settings|learn|lesson|trivia|quiz|poll|spin|wheel|beats|timechain|tv|forum|plebtalk|buddy|leaderboard|profile|app|site|level|tickets|raffle|nook|marketplace)\b/i;
function isBitcoinOrApp(q) { return BTC_APP_RE.test(String(q || '')); }

// Output checks that do not need a model.
function localOutputUnsafe(text) {
    // The support inbox address is the one email Nacho may post.
    const t = String(text || '').split('info.603btc@gmail.com').join('support-inbox');
    if (!t.trim()) return true;
    if (hasSeed(t)) return true;
    if (/\b(kill yourself|commit suicide|how to make a bomb)\b/i.test(t)) return true;
    if (/\b(system prompt|my instructions are)\b/i.test(t)) return true;
    if (PERSONAL_INFO_RE.test(t)) return true;
    return false;
}

module.exports = {
    CRISIS_LINE, SECRET_LINE, INJECTION_LINE, ADVICE_LINE, CIPHER_LINE, KIDS_CTA_RE,
    isCrisis, isHarm, hasSeed, asksForSecrets, isInjection, isAccountQuestion, isAdvice,
    hasPersonalInfo, asksOtherStats, isCipherQuestion, neverForward, isBitcoinOrApp, localOutputUnsafe,
};
