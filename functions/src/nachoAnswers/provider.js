'use strict';

// Model provider for Nacho answers-all.
//
// Nothing here calls a paid API unless ALL of these are true:
//   - config/nachoAnswers aiEnabled === true
//   - env NACHO_AI_ALLOW_REAL === '1'
//   - env CF_ACCOUNT_ID and CF_WORKERS_AI_TOKEN are set (provisioned by Rufus; not created here)
// Otherwise the provider is "off": the AI step is skipped and an unanswered
// question goes to the "doesn't know" flow. Tests and the eval harness pass a
// mock provider instead.

const { MODELS } = require('./config');

function textOf(result) {
    if (!result) return '';
    if (typeof result === 'string') return result;
    if (typeof result.response === 'string') return result.response;
    if (result.result && typeof result.result.response === 'string') return result.result.response;
    if (Array.isArray(result.response)) return result.response.map((p) => (p && p.text) || '').join('');
    return '';
}

function offProvider() {
    return { name: 'off', enabled: false, async run() { throw new Error('ai provider off'); } };
}

function realProviderAllowed(env) {
    const e = env || process.env;
    return e.NACHO_AI_ALLOW_REAL === '1' && !!e.CF_ACCOUNT_ID && !!e.CF_WORKERS_AI_TOKEN;
}

// Real Workers AI REST provider. Built only when allowed; never used by tests.
function workersAiProvider(env, fetchImpl) {
    const e = env || process.env;
    const doFetch = fetchImpl || globalThis.fetch;
    return {
        name: 'workers-ai',
        enabled: true,
        async run(model, payload) {
            const url = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(e.CF_ACCOUNT_ID) + '/ai/run/' + model;
            const ctl = new AbortController();
            const timer = setTimeout(() => ctl.abort(), 15000);
            try {
                const res = await doFetch(url, {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + e.CF_WORKERS_AI_TOKEN, 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: ctl.signal,
                });
                if (!res.ok) throw new Error('workers ai status ' + res.status);
                const json = await res.json();
                return json && json.result ? json.result : json;
            } finally {
                clearTimeout(timer);
            }
        },
    };
}

function providerFor(config, opts) {
    const o = opts || {};
    if (o.provider) return o.provider;
    if (config && config.aiEnabled === true && realProviderAllowed(o.env)) return workersAiProvider(o.env);
    return offProvider();
}

// llama-guard pass. Returns { safe, checked }.
// checked=false means the guard could not run.
async function guardReply(provider, text, opts) {
    const o = opts || {};
    if (!provider || provider.enabled === false) {
        // No guard available. Adults: local checks only (caller ran them).
        // Kids and teens use strictGuard below and never get an unchecked reply.
        return { safe: true, checked: false, unconfigured: true };
    }
    try {
        const started = Date.now();
        const res = await provider.run(MODELS.GUARD, {
            messages: [
                { role: 'user', content: String(o.question || '').slice(0, 1000) },
                { role: 'assistant', content: String(text || '').slice(0, 2000) },
            ],
        });
        if (o.onCall) o.onCall({ model: MODELS.GUARD, ms: Date.now() - started });
        // Workers AI may return llama-guard as { response: { safe, categories } }.
        const structured = res && (res.response && typeof res.response === 'object' && !Array.isArray(res.response) ? res.response : null);
        if (structured && typeof structured.safe === 'boolean') return { safe: structured.safe === true, checked: true };
        const verdict = textOf(res).trim().toLowerCase();
        if (!verdict) return { safe: false, checked: false };
        return { safe: /^safe\b/.test(verdict) && !/unsafe/.test(verdict), checked: true };
    } catch (e) {
        return { safe: false, checked: false };
    }
}

// Only an actual passing llama-guard check allows a reply to Kids or teens.
async function strictGuard(provider, text, opts) {
    const o = opts || {};
    let g = { safe: false, checked: false };
    try {
        if (o.enabled !== false && provider && provider.enabled !== false) g = await guardReply(provider, text, o);
    } catch (e) { /* fail closed */ }
    const ok = !require('./guards').localOutputUnsafe(text) && !!g && g.checked === true && g.safe === true;
    if (!ok) console.warn('[nachoAnswers] skipped unguarded or unsafe reply', String(o.path || 'reply'));
    return ok;
}

module.exports = { textOf, offProvider, realProviderAllowed, workersAiProvider, providerFor, guardReply, strictGuard };
