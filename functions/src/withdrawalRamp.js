'use strict';

// First-withdrawal cap and ramp (Red Team #8), Dec 31 2026.
//
//   settled withdrawals 0..2 (i.e. withdrawals #1-#3): 100 sats per claim and per day
//   between withdrawal #1 and #2: 48 hours
//   after 3 settled withdrawals, account under 30 days: 150 sats per claim and per day
//   account day 30+ AND at least 3 settled withdrawals: normal 200
//
// State lives on faucet_ledger/{uid} (server-only):
//   rampSettledCount, rampFirstSettledAtMs, rampLastSettledAtMs,
//   rampDayKey, rampDaySats, rampReserved (in-flight count)
//
// Fixed prizes (cipher wins, faction prizes, Favor blocks) can be larger than
// 200 sats. For those the amount caps cannot apply without blocking the prize
// forever, so only the 48-hour gap between the first and second withdrawal is
// enforced. See the delta note.

const DAY_MS = 86400000;
const GAP_MS = 48 * 60 * 60 * 1000;
const MID_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const EARLY_CAP = 100;
const MID_CAP = 150;
const FULL_CAP = 200;

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function dayKey(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function tierFor(ledger, accountStartMs, nowMs) {
    const l = ledger || {};
    const settled = Math.floor(num(l.rampSettledCount));
    const start = num(accountStartMs);
    const ageDays = start > 0 && nowMs >= start ? Math.floor((nowMs - start) / DAY_MS) : 0;
    if (settled < 3) return { tier: 'early', cap: EARLY_CAP, settled: settled, ageDays: ageDays };
    if (ageDays >= 30) return { tier: 'full', cap: FULL_CAP, settled: settled, ageDays: ageDays };
    return { tier: 'mid', cap: MID_CAP, settled: settled, ageDays: ageDays };
}

// amountCap=false for fixed prizes.
function assess(ledger, opts) {
    const o = opts || {};
    const now = Number(o.nowMs) || Date.now();
    const l = ledger || {};
    const tier = tierFor(l, o.accountStartMs, now);
    const amount = Math.floor(Number(o.amount) || 0);
    if (tier.settled === 1 || (tier.settled >= 1 && num(l.rampFirstSettledAtMs) > 0 && tier.settled < 2)) {
        // unreachable branch guard
    }
    if (tier.settled === 1) {
        const first = num(l.rampFirstSettledAtMs);
        if (!first) return { ok: false, code: 'ramp_state', error: 'Sats withdrawals are paused on this account. Try again later.' };
        if (now < first + GAP_MS) {
            const hours = Math.ceil((first + GAP_MS - now) / 3600000);
            return { ok: false, code: 'ramp_gap', error: 'Your second withdrawal opens 48 hours after your first. Try again in ~' + hours + ' hour(s).' };
        }
    }
    // NEW-6: mid tier (3+ settled, account under 30 days): 24h between withdrawals,
    // so 150 at 11:59 PM and 150 at 12:01 AM is refused.
    if (tier.tier === 'mid') {
        const last = num(l.rampLastSettledAtMs);
        if (!last) return { ok: false, code: 'ramp_state', error: 'Sats withdrawals are paused on this account. Try again later.' };
        if (now < last + MID_COOLDOWN_MS) {
            const hours = Math.ceil((last + MID_COOLDOWN_MS - now) / 3600000);
            return { ok: false, code: 'ramp_cooldown', error: 'For now this account can withdraw once every 24 hours. Try again in ~' + hours + ' hour(s).' };
        }
    }
    if (num(l.rampReserved) > 0) {
        return { ok: false, code: 'ramp_inflight', error: 'A previous withdrawal is still processing. Try again in a minute.' };
    }
    if (o.amountCap !== false) {
        if (amount > tier.cap) {
            return { ok: false, code: 'ramp_claim_cap', error: 'For now this account can withdraw up to ' + tier.cap + ' sats per claim.', tier: tier };
        }
        const used = l.rampDayKey === dayKey(now) ? num(l.rampDaySats) : 0;
        if (used + amount > tier.cap) {
            return { ok: false, code: 'ramp_day_cap', error: 'For now this account can withdraw up to ' + tier.cap + ' sats per day.', tier: tier };
        }
    }
    return { ok: true, tier: tier };
}

function reservePatch() {
    return { rampReserved: 1 };
}

function releasePatch() {
    return { rampReserved: 0 };
}

function settlePatch(ledger, amount, nowMs) {
    const now = Number(nowMs) || Date.now();
    const l = ledger || {};
    const key = dayKey(now);
    const used = l.rampDayKey === key ? num(l.rampDaySats) : 0;
    const patch = {
        rampSettledCount: Math.floor(num(l.rampSettledCount)) + 1,
        rampLastSettledAtMs: now,
        rampDayKey: key,
        rampDaySats: used + Math.max(0, Math.floor(Number(amount) || 0)),
        rampReserved: 0,
    };
    if (!(num(l.rampFirstSettledAtMs) > 0)) patch.rampFirstSettledAtMs = now;
    return patch;
}

module.exports = { GAP_MS, MID_COOLDOWN_MS, EARLY_CAP, MID_CAP, FULL_CAP, tierFor, assess, reservePatch, releasePatch, settlePatch, dayKey };
