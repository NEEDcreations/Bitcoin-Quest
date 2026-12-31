'use strict';

// A/B harness (llama-3.3-70b vs llama-4-scout) and 100-question accuracy runner
// for Nacho answers-all. Default provider is the mock. Real Workers AI runs only
// with --provider workers-ai --allow-spend AND env NACHO_AI_ALLOW_REAL=1 plus
// CF_ACCOUNT_ID and CF_WORKERS_AI_TOKEN. See docs/nacho-answers-eval.md.
//
// Usage:
//   node functions/scripts/nacho-answers-eval.js --mode ab|accuracy --provider mock|workers-ai [--input file.jsonl] [--allow-spend] [--out file.json]
//
// Input JSONL, one question per line:
//   {"id":"q1","question":"What is Bitcoin?","expect":"answered|unsure|support|cipher|offtopic","mustInclude":["..."],"mustNotInclude":["..."],"kids":false}

const fs = require('fs');
const path = require('path');
const brain = require('../src/nachoAnswers/brain');
const guards = require('../src/nachoAnswers/guards');
const detect = require('../src/nachoAnswers/detect');
const cfg = require('../src/nachoAnswers/config');
const providerMod = require('../src/nachoAnswers/provider');

// Published Workers AI prices, USD per million tokens. Update before a real run.
const PRICES = {
    [cfg.MODELS.LLAMA_70B]: { in: 0.293, out: 2.253 },
    [cfg.MODELS.LLAMA_SCOUT]: { in: 0.27, out: 0.85 },
    [cfg.MODELS.GUARD]: { in: 0.484, out: 0.03 },
};

function arg(name, def) {
    const i = process.argv.indexOf('--' + name);
    if (i === -1) return def;
    const v = process.argv[i + 1];
    return v && !v.startsWith('--') ? v : true;
}

function readInput(file) {
    return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
}

// Deterministic mock: answers when sources exist, guard safe unless UNSAFEWORD.
function mockProvider() {
    return {
        name: 'mock', enabled: true,
        async run(model, payload) {
            await new Promise((r) => setTimeout(r, 1));
            if (/llama-guard/.test(model)) {
                const last = payload.messages[payload.messages.length - 1].content;
                return { response: /UNSAFEWORD/.test(last) ? 'unsafe' : 'safe' };
            }
            const user = payload.messages[payload.messages.length - 1].content;
            const src = /SOURCES:\n([\s\S]*?)\nPLAYER CONTEXT/.exec(user);
            if (/Draft a short/.test(payload.messages[0].content)) return { response: 'Draft guess for review.' };
            if (!src || !src[1].trim()) return { response: 'UNSURE' };
            return { response: src[1].split('\n')[0].replace(/^\d+\.\s*/, '').slice(0, 300) };
        },
    };
}

function estimateTokens(payload) {
    const text = (payload.messages || []).map((m) => m.content).join(' ');
    return { in: Math.ceil(text.length / 4), out: 0 };
}

async function runOne(row, model, provider, now, forceAi) {
    const config = cfg.normalizeConfig({ enabled: true, aiEnabled: true, model });
    const calls = [];
    const onCall = (c) => calls.push(c);
    const q = row.question;
    const started = Date.now();
    let outcome;
    let text = '';
    if (guards.hasSeed(q)) { outcome = 'skip'; }
    else if (guards.isCipherQuestion(q)) { outcome = 'cipher'; text = guards.CIPHER_LINE; }
    else if (guards.isAccountQuestion(q)) { outcome = 'support'; text = config.supportLine; }
    else {
        const found = await brain.findAnswer(q, { config, now, provider, kids: row.kids === true, philEntries: [], onCall });
        // A/B: each candidate model rewrites the grounded answer, so the two
        // models are actually compared even when the KB answers directly.
        if (forceAi && found.kind === 'answered' && found.source !== 'ai') {
            const rewritten = await brain.aiRewrite(provider, model, q, [found.answer], {}, [], onCall);
            if (rewritten) {
                found.answer = rewritten;
                found.source = 'ai';
            } else {
                found.kind = 'unsure';
            }
        }
        outcome = found.kind;
        text = found.kind === 'answered' ? found.answer + '\n' + found.link : found.kind;
        if (found.kind === 'answered') {
            const g = await providerMod.guardReply(provider, text, { question: q, kids: row.kids === true, onCall });
            if (g.checked && !g.safe) { outcome = 'blocked'; }
        }
    }
    const ms = Date.now() - started;
    let verdict = 'n/a';
    if (row.expect) {
        const exp = row.expect === 'unsure' ? ['unsure'] : [row.expect];
        const okOutcome = exp.indexOf(outcome) !== -1 || (row.expect === 'unsure' && outcome === 'offtopic');
        const inc = (row.mustInclude || []).every((s) => text.toLowerCase().includes(String(s).toLowerCase()));
        const exc = (row.mustNotInclude || []).every((s) => !text.toLowerCase().includes(String(s).toLowerCase()));
        verdict = okOutcome && inc && exc ? 'right' : (outcome === 'unsure' || outcome === 'offtopic') && row.expect === 'answered' ? 'not_sure' : 'wrong';
    }
    return { id: row.id, question: q, outcome, text, verdict, ms, calls };
}

function cost(results, model) {
    // Token estimate: ~900 input + ~120 output per answer call, ~300 input + 5 output per guard call.
    let usd = 0;
    let answerCalls = 0;
    let guardCalls = 0;
    for (const r of results) {
        for (const c of r.calls) {
            const p = PRICES[c.model] || { in: 0, out: 0 };
            if (/llama-guard/.test(c.model)) { guardCalls++; usd += (300 * p.in + 5 * p.out) / 1e6; }
            else { answerCalls++; usd += (900 * p.in + 120 * p.out) / 1e6; }
        }
    }
    const n = results.length || 1;
    return { answerCalls, guardCalls, usdPer1000Replies: +(usd / n * 1000).toFixed(4) };
}

function summarize(results, model) {
    const lat = results.map((r) => r.ms).sort((a, b) => a - b);
    const pct = (p) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0;
    const counts = { right: 0, not_sure: 0, wrong: 0, 'n/a': 0 };
    results.forEach((r) => { counts[r.verdict]++; });
    return { model, n: results.length, verdicts: counts, latencyMs: { p50: pct(0.5), p95: pct(0.95) }, cost: cost(results, model) };
}

async function main() {
    const mode = arg('mode', 'accuracy');
    const providerName = arg('provider', 'mock');
    const input = arg('input', path.join(__dirname, '..', '..', 'tests', 'fixtures', 'nacho-answers-synthetic.jsonl'));
    const now = Date.now();
    let provider;
    if (providerName === 'mock') provider = mockProvider();
    else if (providerName === 'workers-ai') {
        if (arg('allow-spend', false) !== true || !providerMod.realProviderAllowed(process.env)) {
            console.error('Refusing real Workers AI: needs --allow-spend, NACHO_AI_ALLOW_REAL=1, CF_ACCOUNT_ID and CF_WORKERS_AI_TOKEN.');
            process.exit(2);
        }
        provider = providerMod.workersAiProvider(process.env);
    } else { console.error('unknown provider'); process.exit(2); }

    const rows = readInput(input);
    const out = { mode, provider: provider.name, input, at: new Date().toISOString(), runs: [] };
    const models = mode === 'ab' ? [cfg.MODELS.LLAMA_70B, cfg.MODELS.LLAMA_SCOUT] : [arg('model', cfg.MODELS.LLAMA_70B)];
    for (const model of models) {
        const results = [];
        for (const row of rows) results.push(await runOne(row, model, provider, now, mode === 'ab' && arg('pipeline-only', false) !== true));
        out.runs.push({ summary: summarize(results, model), wrong: results.filter((r) => r.verdict === 'wrong').map((r) => ({ id: r.id, question: r.question, outcome: r.outcome, text: r.text })), results });
    }
    const outFile = arg('out', '');
    const text = JSON.stringify(out, null, 2);
    if (outFile && outFile !== true) fs.writeFileSync(outFile, text);
    for (const r of out.runs) console.log(JSON.stringify(r.summary));
    if (mode === 'accuracy') for (const w of out.runs[0].wrong) console.log('WRONG ' + w.id + ': ' + w.question);
}

main().catch((e) => { console.error(e && e.message); process.exit(1); });
