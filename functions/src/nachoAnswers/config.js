'use strict';

// Nacho answers-all: server config. Everything lives in one server-only doc,
// config/nachoAnswers (firestore.rules: config/* is not client-writable, and
// only killSwitch and survey are client-readable). A missing doc means OFF.
//
// Keys:
//   enabled              kill switch. Only the boolean true turns it on. Default OFF.
//   philUid              Phil's uid for the "doesn't know" DM flow. Never hard-coded.
//   model                answer model. Default llama-3.3-70b; llama-4-scout is the alternative.
//   guardModel           safety model. Default llama-guard-3-8b.
//   personalNachoName    the personal one-on-one Nacho name. Default "Pocket Nacho".
//   supportLine          line for account/sats/payout questions.
//   buddyLive            true once Find a Bitcoin Buddy is live (rotation No. 17).
//   rotationEnabled      daily rotation questions. Also needs enabled === true. Default OFF.
//   aiEnabled            allow model calls. Default false, so nothing is spent until Rufus turns it on.
//   limits               optional overrides of the internal limits below.

const CONFIG_PATH = ['config', 'nachoAnswers'];

const MODELS = Object.freeze({
    LLAMA_70B: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    LLAMA_SCOUT: '@cf/meta/llama-4-scout-17b-16e-instruct',
    GUARD: '@cf/meta/llama-guard-3-8b',
});
const ALLOWED_MODELS = Object.freeze([MODELS.LLAMA_70B, MODELS.LLAMA_SCOUT]);

// Internal starting values for Rufus and Security to tune. Not shown to players.
const DEFAULT_LIMITS = Object.freeze({
    dedupeWindowMs: 10 * 60 * 1000,
    perUserWindowMs: 10 * 60 * 1000,
    perUserMax: 3,
    perChatWindowMs: 10 * 60 * 1000,
    perChatMax: 20,
    globalWindowMs: 60 * 60 * 1000,
    globalMax: 120,
    mentionCapMs: 10 * 60 * 1000,
    philDailyDmCap: 10,
    philPerPlayerDailyCap: 2,
});

const guardDefaults = require('../nachoGuard/response').DEFAULT_GUARD;
const limitDefaults = require('../nachoGuard/limits').DEFAULT_LIMITS;

const DEFAULTS = Object.freeze({
    enabled: false,
    philUid: '',
    model: MODELS.LLAMA_70B,
    guardModel: MODELS.GUARD,
    personalNachoName: 'Pocket Nacho',
    supportLine: "I can't see accounts, but Support can help. Email info.603btc@gmail.com with your username.",
    buddyLive: false,
    rotationEnabled: false,
    aiEnabled: false,
});

function cleanString(v, max) {
    return typeof v === 'string' ? v.trim().slice(0, max || 300) : '';
}

function normalizeConfig(raw) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const out = Object.assign({}, DEFAULTS);
    out.enabled = d.enabled === true;
    out.philUid = /^[A-Za-z0-9:_-]{4,128}$/.test(cleanString(d.philUid, 128)) ? cleanString(d.philUid, 128) : '';
    out.model = ALLOWED_MODELS.indexOf(d.model) !== -1 ? d.model : DEFAULTS.model;
    out.guardModel = MODELS.GUARD;
    out.personalNachoName = cleanString(d.personalNachoName, 40) || DEFAULTS.personalNachoName;
    out.supportLine = cleanString(d.supportLine, 300) || DEFAULTS.supportLine;
    out.buddyLive = d.buddyLive === true;
    out.rotationEnabled = d.rotationEnabled === true;
    out.aiEnabled = d.aiEnabled === true;
    const limits = Object.assign({}, DEFAULT_LIMITS);
    if (d.limits && typeof d.limits === 'object') {
        for (const k of Object.keys(DEFAULT_LIMITS)) {
            const n = Number(d.limits[k]);
            if (Number.isFinite(n) && n > 0) limits[k] = n;
        }
    }
    out.limits = limits;
    out.guard = require('../nachoGuard/response').normalizeGuard(d.guard);
    out.guardLimits = require('../nachoGuard/limits').normalizeLimits(d.guardLimits);
    return out;
}

async function loadConfig(db) {
    try {
        const snap = await db.collection(CONFIG_PATH[0]).doc(CONFIG_PATH[1]).get();
        return normalizeConfig(snap.exists ? snap.data() : null);
    } catch (e) {
        return normalizeConfig(null);
    }
}

void guardDefaults; void limitDefaults;
module.exports = { CONFIG_PATH, MODELS, ALLOWED_MODELS, DEFAULTS, DEFAULT_LIMITS, normalizeConfig, loadConfig };
