'use strict';

// Private Citadel lesson-check bank. Same pattern as scholarBank.js: the file
// lives in functions/private-bank/ (gitignored, never committed, never in the
// hosting bundle) and is copied in at deploy time. Error text never includes a
// question or an answer.

const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, '..', 'private-bank', 'citadel-lesson-quiz.json');
const EXPECTED_PER_PART = 16;

let cached = null;
let loaded = false;

function bankPath() {
    return process.env.CITADEL_QUIZ_BANK_PATH || DEFAULT_PATH;
}

function isText(v) { return typeof v === 'string' && v.trim().length > 0; }

// partIds: the lesson part ids the bank must cover. Returns { ok, errors, counts }.
function validateBank(bank, partIds) {
    const errors = [];
    const counts = {};
    if (!bank || typeof bank !== 'object' || !bank.parts || typeof bank.parts !== 'object') {
        return { ok: false, errors: ['bank is not an object with parts'], counts: counts };
    }
    (partIds || []).forEach(function (id) {
        const list = bank.parts[id];
        if (!Array.isArray(list)) { errors.push(id + ' is missing'); return; }
        counts[id] = list.length;
        if (list.length !== EXPECTED_PER_PART) errors.push(id + ' has ' + list.length + ' questions, expected ' + EXPECTED_PER_PART);
        const seen = {};
        list.forEach(function (row) {
            if (!row || !isText(row.id) || !isText(row.q) || !isText(row.a)) { errors.push(id + ' has an incomplete question'); return; }
            if (seen[row.id]) errors.push(id + ' repeats a question id');
            seen[row.id] = true;
            if (!Array.isArray(row.w) || row.w.length !== 3 || !row.w.every(isText)) errors.push(id + ' question needs three wrong options');
            else if (row.w.indexOf(row.a) !== -1 || new Set(row.w).size !== 3) errors.push(id + ' repeats an option');
        });
    });
    return { ok: errors.length === 0, errors: errors, counts: counts };
}

// Loaded on first use and cached. Requiring this module reads nothing.
function getBank(partIds) {
    if (loaded) return cached;
    loaded = true;
    cached = null;
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(bankPath(), 'utf8'));
    } catch (e) {
        console.error('[CITADEL-QUIZ] bank unavailable');
        return null;
    }
    const check = validateBank(parsed, partIds);
    if (!check.ok) {
        console.error('[CITADEL-QUIZ] bank unavailable');
        return null;
    }
    cached = parsed;
    return cached;
}

function resetForTests() { loaded = false; cached = null; }

module.exports = { DEFAULT_PATH, EXPECTED_PER_PART, bankPath, validateBank, getBank, resetForTests };
