'use strict';

// Shared Lightning payout guard (Red Team #1, corrected Dec 31 2026).
//
// Full guard for every path that sends sats:
//   1. fee circuit breaker: refuse while sf_claim_counters/fee_halt is halted
//      (the same breaker Favor trips). Unreadable -> refuse (fail closed).
//   2. route-hint fee cap: Favor's checkRouteFees (max(10 sats, 1%)).
//   3. self-payment block: invoice payee == our own node pubkey (wallet getInfo).
//      getInfo failing or returning no object -> refuse. A blank pubkey inside a
//      real reply is treated as Favor does (Alby Hub hides it on some NWC
//      connections): the own-node check is skipped and reported as unchecked.
//   4. after payment: if the wallet reports a routing fee over the same limit,
//      trip the breaker and alert.
//
// Favor keeps its own inline copy of the same checks (favorBlockClaims.js);
// this helper reuses Favor's exported checkRouteFees / routeFeeLimitMsat so the
// numbers cannot drift.

const bolt11 = require('bolt11');
const favor = require('./favorBlockClaims');
const lnFee = require('./lnFee');

const HALT_COLLECTION = 'sf_claim_counters';
const HALT_DOC = favor.FEE_HALT_DOC_ID || 'fee_halt';

const MESSAGES = {
    fee_halt: 'Sats payouts are paused for a quick check. Try again later.',
    route_fee_high: 'That invoice asks for an unusually high routing fee, so it was not paid.',
    own_node: 'That invoice pays back to our own wallet, so it was not paid.',
    bad_invoice: 'That invoice could not be read.',
    wallet_unavailable: 'The payout wallet did not answer. Try again later.',
};

function haltRef(db) { return db.collection(HALT_COLLECTION).doc(HALT_DOC); }

async function checkHalt(db) {
    try {
        const snap = await haltRef(db).get();
        if (snap && snap.exists && (snap.data() || {}).halted === true) return { ok: false, code: 'fee_halt' };
        return { ok: true };
    } catch (e) {
        return { ok: false, code: 'fee_halt', reason: 'unreadable' };
    }
}

// Transactional version for callers that reserve inside a transaction.
async function checkHaltInTx(t, db) {
    try {
        const snap = await t.get(haltRef(db));
        if (snap && snap.exists && (snap.data() || {}).halted === true) return { ok: false, code: 'fee_halt' };
        return { ok: true };
    } catch (e) {
        return { ok: false, code: 'fee_halt', reason: 'unreadable' };
    }
}

function decode(invoice) {
    try { return bolt11.decode(invoice); } catch (e) { return null; }
}

// Before payInvoice. wallet must have getInfo.
async function checkBeforePay(db, wallet, invoice, invoiceSats, opts) {
    const o = opts || {};
    const halt = await checkHalt(db);
    if (!halt.ok) return { ok: false, code: 'fee_halt', error: MESSAGES.fee_halt };
    const decoded = o.decoded || decode(invoice);
    if (!decoded) return { ok: false, code: 'bad_invoice', error: MESSAGES.bad_invoice };
    const sats = Math.floor(Number(invoiceSats));
    if (!Number.isFinite(sats) || sats <= 0) return { ok: false, code: 'bad_invoice', error: MESSAGES.bad_invoice };
    const hint = favor.checkRouteFees(decoded, sats);
    if (!hint.ok) {
        return { ok: false, code: 'route_fee_high', error: MESSAGES.route_fee_high, worstMsat: hint.worstMsat, limitMsat: hint.limitMsat };
    }
    let info = null;
    try {
        if (!wallet || typeof wallet.getInfo !== 'function') throw new Error('no getInfo');
        info = await wallet.getInfo();
    } catch (e) {
        return { ok: false, code: 'wallet_unavailable', error: MESSAGES.wallet_unavailable };
    }
    if (!info || typeof info !== 'object') return { ok: false, code: 'wallet_unavailable', error: MESSAGES.wallet_unavailable };
    const own = String(info.pubkey || '').toLowerCase();
    const payee = String(decoded.payeeNodeKey || '').toLowerCase();
    if (own && !payee) return { ok: false, code: 'bad_invoice', error: MESSAGES.bad_invoice };
    if (own && payee === own) return { ok: false, code: 'own_node', error: MESSAGES.own_node };
    return { ok: true, ownNodeCheck: !!own, limitMsat: hint.limitMsat };
}

// After a successful payment. Trips the shared breaker on fee overspend.
async function checkAfterPay(db, payResult, invoiceSats, meta) {
    const paidSats = lnFee.feePaidSats(payResult);
    if (paidSats == null) return { ok: true, known: false };
    const limitMsat = favor.routeFeeLimitMsat(invoiceSats);
    if (paidSats * 1000 <= limitMsat) return { ok: true, known: true, paidSats: paidSats };
    const m = meta || {};
    try {
        await haltRef(db).set({
            halted: true,
            reason: 'routing_fee_over_limit',
            source: String(m.source || 'payout').slice(0, 40),
            routingFeeSats: paidSats,
            limitSats: Math.ceil(limitMsat / 1000),
            atMs: Date.now(),
        }, { merge: true });
    } catch (e) { /* alert still goes out */ }
    try {
        const payoutAlerts = require('./payoutAlerts');
        if (typeof payoutAlerts.emit === 'function') {
            await payoutAlerts.emit({ db: db, admin: m.admin }, {
                kind: 'fee_halt',
                key: 'fee_halt_' + String(m.source || 'payout'),
                text: 'Payouts HALTED: a ' + String(m.source || 'payout') + ' payment paid a ' + paidSats +
                    '-sat routing fee, over the ' + Math.ceil(limitMsat / 1000) + '-sat limit.',
                extra: {},
            });
        }
    } catch (e) { /* best effort */ }
    return { ok: false, known: true, paidSats: paidSats, halted: true };
}

module.exports = { MESSAGES, checkHalt, checkHaltInTx, checkBeforePay, checkAfterPay };
