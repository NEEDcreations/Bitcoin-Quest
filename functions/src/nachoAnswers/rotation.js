'use strict';

// Daily rotation of Phil's 21 approved Nacho chat questions.
// Behind the same kill switch (config/nachoAnswers.enabled) plus rotationEnabled,
// both default OFF, so nothing posts until launch testing is done and Rufus turns them on.
// Gates: fromDate (America/New_York) and requiresFlag (a config key).

const fs = require('fs');
const path = require('path');
const brain = require('./brain');

const FILE = path.join(__dirname, '..', '..', 'data', 'nacho-rotation-questions.json');

function loadQuestions() {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(d.questions) ? d.questions : [];
}

function eligibleQuestions(config, now, questions) {
    const today = brain.nyDate(now);
    return (questions || loadQuestions()).filter((q) => {
        if (q.fromDate && today < q.fromDate) return false;
        if (q.requiresFlag && !(config && config[q.requiresFlag] === true)) return false;
        return true;
    });
}

function pickQuestion(config, now, questions) {
    const list = eligibleQuestions(config, now, questions);
    if (!list.length) return null;
    const day = brain.nyDate(now);
    const dayNum = Math.floor(Date.parse(day + 'T00:00:00Z') / 86400000);
    return list[((dayNum % list.length) + list.length) % list.length];
}

function fillName(text, config) {
    return String(text || '').split('{personalNachoName}').join((config && config.personalNachoName) || 'Pocket Nacho');
}

async function postDaily(db, admin, config, now, opts) {
    const t = now || Date.now();
    if (!config || config.enabled !== true || config.rotationEnabled !== true) return { posted: false, reason: 'off' };
    const q = pickQuestion(config, t);
    if (!q) return { posted: false, reason: 'none' };
    const day = brain.nyDate(t);
    const ref = db.collection('global_chat').doc('nacho-rotation-' + day);
    const text = fillName(q.text, config).slice(0, 500);
    // Global chat is visible to Kids and teens.
    const o = opts || {};
    const providerMod = require('./provider');
    const ok = await providerMod.strictGuard(providerMod.providerFor(config, o), text, {
        question: 'Daily discussion question for everyone in Global chat, including Kids and teens.',
        kids: true, enabled: config.aiEnabled === true, path: 'rotation',
    });
    if (!ok) return { posted: false, reason: 'guard' };
    try {
        await ref.create({
            uid: 'nacho-bot', name: '🦌 Nacho', text: text,
            isNachoAuto: false, nachoRotation: true, rotationN: q.n,
            ts: admin.firestore.FieldValue.serverTimestamp(),
        });
    } catch (e) {
        if (e && (e.code === 6 || /already exists/i.test(String(e.message)))) return { posted: false, reason: 'already' };
        throw e;
    }
    return { posted: true, n: q.n, day };
}

module.exports = { loadQuestions, eligibleQuestions, pickQuestion, postDaily, fillName };
