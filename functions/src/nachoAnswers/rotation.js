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

async function postDaily(db, admin, config, now) {
    const t = now || Date.now();
    if (!config || config.enabled !== true || config.rotationEnabled !== true) return { posted: false, reason: 'off' };
    const q = pickQuestion(config, t);
    if (!q) return { posted: false, reason: 'none' };
    const day = brain.nyDate(t);
    const ref = db.collection('global_chat').doc('nacho-rotation-' + day);
    try {
        await ref.create({
            uid: 'nacho-bot', name: '🦌 Nacho', text: fillName(q.text, config).slice(0, 500),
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
