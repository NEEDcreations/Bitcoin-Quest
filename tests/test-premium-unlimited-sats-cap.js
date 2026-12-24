// Paid Premium unlimited lifetime sats cap (Option A, Dec 20, 2026).
// Paid Premium: no 15,000 lifetime cap. Free, free trial, referral week and
// minor/Classroom keep 15,000. All other caps and Faucet King stay as they are.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(root, n), 'utf8');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.message)); failed++; }
}

const paid = require('../functions/src/paidPremiumLifetime');
const NOW = Date.UTC(2027, 0, 10);
const DAY = 86400000;
const adult = { over18: true };
// A paid card subscription carries proof of a paid invoice (firstPaidInvoiceAtMs).
const paidEnt = { subscriptionUntilMs: NOW + 20 * DAY, stripeSubscriptionId: 'sub_1', autoRenew: true, firstPaidInvoiceAtMs: NOW - 10 * DAY };

// Pull the real lifetime-cap block out of claimSats and run it against a fake tx.
function loadLifetimeGate() {
    const src = read('functions/index.js');
    const start = src.indexOf('const unlimitedLifetime = await paidPremiumLifetime.unlimitedLifetimeInTx');
    const endMark = "deny('Lifetime cap reached. You can withdraw ' + remaining + ' more sats.');";
    const end = src.indexOf(endMark, start);
    assert.ok(start > 0 && end > start, 'lifetime gate block missing from functions/index.js');
    const block = src.slice(start, end + endMark.length + '\n            }'.length);
    const FAUCET = { MAX_LIFETIME_PER_USER_SATS: 15000 };
    const fn = new Function('paidPremiumLifetime', 'FAUCET', 't', 'db', 'uid', 'user', 'satsWithdrawn', 'amount', 'deny',
        'return (async () => {\n' + block + '\n})();');
    return async (opts) => {
        const store = opts.store || {};
        const db = { collection: (c) => ({ doc: (id) => ({ path: c + '/' + id }) }) };
        const t = { get: async (r) => {
            if (opts.readError) throw new Error('unavailable');
            const has = Object.prototype.hasOwnProperty.call(store, r.path);
            return { exists: has, data: () => store[r.path] };
        } };
        let denied = null;
        await fn(paid, FAUCET, t, db, 'u1', opts.user || adult, opts.withdrawn, opts.amount, (m) => { denied = m; throw new Error('DENY'); })
            .catch((e) => { if (e.message !== 'DENY') throw e; });
        return denied;
    };
}

function loadClientCap() {
    const utils = read('utils.js');
    const start = utils.indexOf('var SAT_LIFETIME_CAP');
    const marker = 'window.claimableSats = claimableSats;';
    const end = utils.indexOf(marker);
    const chunk = utils.slice(start, end + marker.length);
    return (user) => {
        const win = {};
        const fn = new Function('isPremium', 'window', 'currentUser', chunk +
            '\nreturn { getSatCap: getSatCap, claimableSats: claimableSats, isPaidPremiumUnlimitedSats: isPaidPremiumUnlimitedSats };');
        return fn(() => !!(user && user.premium && user.premium.active), win, user);
    };
}

(async () => {
    const gate = loadLifetimeGate();
    const entPath = 'premium_entitlements/u1';
    const realNow = Date.now;
    Date.now = () => NOW;

    await test('paid Premium (Stripe active) can claim past 15,000 lifetime', async () => {
        assert.strictEqual(await gate({ store: { [entPath]: paidEnt }, withdrawn: 15000, amount: 200 }), null);
        assert.strictEqual(await gate({ store: { [entPath]: { prepaidUntilMs: NOW + 5 * DAY } }, withdrawn: 40000, amount: 200 }), null);
        assert.strictEqual(await gate({ store: { [entPath]: { founders: true } }, withdrawn: 99000, amount: 200 }), null);
    });
    await test('free user is still blocked at 15,000', async () => {
        assert.match(await gate({ store: {}, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
        assert.strictEqual(await gate({ store: {}, withdrawn: 14800, amount: 200 }), null);
    });
    await test('free trial user is still blocked at 15,000', async () => {
        const ent = Object.assign({}, paidEnt, { trialUntilMs: NOW + 3 * DAY });
        assert.match(await gate({ store: { [entPath]: ent }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
        // Red Team #322 F-1: trial ended, no paid invoice yet (grace): still capped.
        const over = Object.assign({}, paidEnt, { trialUntilMs: NOW - 1, firstPaidInvoiceAtMs: null });
        assert.match(await gate({ store: { [entPath]: over }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
        // Once the first invoice is paid, the perk applies.
        const paidOver = Object.assign({}, paidEnt, { trialUntilMs: NOW - 1 });
        assert.strictEqual(await gate({ store: { [entPath]: paidOver }, withdrawn: 15000, amount: 100 }), null);
    });
    await test('referral-week Premium user is still blocked at 15,000', async () => {
        assert.match(await gate({ store: { [entPath]: Object.assign({}, paidEnt, { referralWeek: true }) }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
        assert.match(await gate({ store: { [entPath]: Object.assign({}, paidEnt, { referralWeekUntilMs: NOW + DAY }) }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
    });
    await test('minor / Classroom seat user is still blocked at 15,000', async () => {
        const s = { [entPath]: paidEnt };
        for (const u of [{ isMinor: true }, { under13: true }, { kids: true }, { ageBand: 'minor' }, { classroom: true }, { isClassroom: true }, { accountType: 'classroom' }, { ageUnder18: true }, { familySeat: true }, { premium: { active: true, plan: 'family_monthly' } }]) {
            assert.match(await gate({ store: s, user: u, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/, JSON.stringify(u));
        }
        assert.match(await gate({ store: { [entPath]: Object.assign({}, paidEnt, { subscriptionPlan: 'family_monthly' }) }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
    });
    await test('expired, revoked, frozen, not-started and malformed entitlements keep 15,000 (fail closed)', async () => {
        for (const ent of [{ subscriptionUntilMs: NOW - 1 }, Object.assign({}, paidEnt, { revoked: true }), Object.assign({}, paidEnt, { frozen: true }), Object.assign({}, paidEnt, { startsAtMs: NOW + DAY }), { founders: 'yes' }, {}, null, 'x']) {
            assert.match(await gate({ store: { [entPath]: ent }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/, JSON.stringify(ent));
        }
        assert.match(await gate({ store: { [entPath]: paidEnt }, readError: true, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
    });
    await test('admin claim alone grants nothing', async () => {
        assert.strictEqual(paid.isPaidPremium(null, adult, NOW), false);
        assert.ok(!/admin/.test(read('functions/src/paidPremiumLifetime.js').replace(/admin claim adds nothing/g, '')), 'no admin path');
    });
    Date.now = realNow;

    await test('per-claim, 24h daily, global daily and 100k/month caps still apply to everyone', async () => {
        const src = read('functions/index.js');
        assert.match(src, /if \(amount > faucetGuard\.MAX_PER_CLAIM_SATS\) \{\s*return \{ success: false, error: 'Claim exceeds maximum/);
        assert.match(src, /if \(dailyUsed \+ amount > FAUCET\.MAX_DAILY_PER_USER_SATS\) \{/);
        assert.match(src, /if \(globalUsed \+ amount > FAUCET\.GLOBAL_DAILY_MAX_SATS\) \{/);
        assert.match(src, /const budgetPlan = monthlyBudget\.reserveIn\(t, db, budgetPre, budgetDoc, amount\);/);
        assert.match(src, /MAX_LIFETIME_PER_USER_SATS: 15000,/);
        // Those checks are not conditioned on the Premium flag.
        const lines = src.split('\n').filter((l) => /MAX_PER_CLAIM_SATS|MAX_DAILY_PER_USER_SATS\)|GLOBAL_DAILY_MAX_SATS\)|reserveIn\(/.test(l));
        lines.forEach((l) => assert.ok(!/unlimitedLifetime/.test(l), l));
        const guard = require('../functions/src/faucetGuard');
        assert.ok(guard.MAX_PER_CLAIM_SATS > 0 && guard.MAX_DAILY_PER_USER_SATS > 0);
        const budget = require('../functions/src/monthlySatsBudget');
        assert.ok(JSON.stringify(Object.keys(budget)).length > 2);
        assert.strictEqual(require('../functions/src/payoutAlerts').MONTHLY_BUDGET_SATS, 100000);
    });

    await test('Faucet King (sats_maxed) still earned at 15,000 lifetime sats', async () => {
        assert.match(read('functions/src/badgeRules.js'), /if \(id === 'sats_maxed'\) return counter\('satsWithdrawn', 15000\);/);
        assert.ok(!/unlimitedLifetime|paidPremiumLifetime/.test(read('functions/src/badgeRules.js')));
        assert.ok(!/unlimitedLifetime|paidPremiumLifetime/.test(read('functions/src/grantBadge.js')));
    });

    await test('client: paid Premium sees no lifetime cap; others keep 15,000', async () => {
        const load = loadClientCap();
        const now = Date.now();
        const paidUser = { premium: { active: true, plan: 'monthly', founders: false, expiresAtMs: now + 10 * DAY, inTrial: false } };
        const a = load(paidUser);
        assert.strictEqual(a.getSatCap(), Infinity);
        const m = a.claimableSats({ points: 500000, satsWithdrawn: 20000 });
        assert.strictEqual(m.claimable, 50000);
        assert.strictEqual(load({ premium: { active: true, founders: true, inTrial: false } }).getSatCap(), Infinity);
        const capped = [
            null, {}, { premium: { active: false } },
            { premium: { active: true, inTrial: true } },
            { premium: { active: true, referralWeek: true } },
            { premium: { active: true, referralWeekUntilMs: now + DAY } },
            { premium: { active: true, expiresAtMs: now - 1 } },
            { premium: { active: true, plan: 'family_monthly' } },
            { premium: { active: true }, isMinor: true },
            { premium: { active: true }, classroom: true },
        ];
        capped.forEach((u) => {
            const c = load(u);
            assert.strictEqual(c.getSatCap(), 15000, JSON.stringify(u));
            assert.strictEqual(c.claimableSats({ points: 500000, satsWithdrawn: 15000 }).claimable, 0, JSON.stringify(u));
        });
    });

    await test('client faucet copy switches for paid Premium only', async () => {
        const r = read('ranking.js');
        assert.ok(r.includes("_satCap === Infinity ? 'Lifetime withdrawn: '"));
        assert.ok(r.includes("label: 'Lifetime limit: none (Premium)'"));
        assert.ok(r.includes("'• <strong>Lifetime max: none</strong> for paid Premium"));
        assert.ok(r.includes('No lifetime cap with paid Premium'));
        assert.ok(r.includes("(LIFETIME_MAX === Infinity ? ' sats (Premium: no lifetime cap)'"));
        // Non-Premium copy unchanged.
        assert.ok(r.includes("'Lifetime withdrawn: ' + satsWithdrawn.toLocaleString() + ' / 15,000 sats'"));
        assert.ok(r.includes("label: 'Lifetime limit 15,000 sats'"));
        assert.ok(r.includes("'• <strong>Lifetime max: 15,000 sats</strong> per account<br>'"));
        const u = read('utils.js');
        assert.ok(u.includes('window.isPaidPremiumUnlimitedSats = isPaidPremiumUnlimitedSats;'));
    });

    await test('bundles carry the utils.js change', async () => {
        ['bundle.src.js', 'bundle.js', 'bundle.min.js'].forEach((f) => {
            assert.ok(read(f).includes('isPaidPremiumUnlimitedSats'), f);
        });
    });

    // Security Team defense-in-depth notes (Dec 20, 2026).
    Date.now = () => NOW;
    await test('polish 1: lapsed Premium user over 15,000 sees 0, never a negative remaining', async () => {
        const lapsed = { [entPath]: { subscriptionUntilMs: NOW - DAY } };
        assert.strictEqual(await gate({ store: lapsed, withdrawn: 20000, amount: 100 }), 'Lifetime cap reached. You can withdraw 0 more sats.');
        assert.strictEqual(await gate({ store: {}, withdrawn: 15000, amount: 100 }), 'Lifetime cap reached. You can withdraw 0 more sats.');
        assert.strictEqual(await gate({ store: {}, withdrawn: 14900, amount: 200 }), 'Lifetime cap reached. You can withdraw 100 more sats.');
        assert.match(read('functions/index.js'), /const remaining = Math\.max\(0, FAUCET\.MAX_LIFETIME_PER_USER_SATS - satsWithdrawn\);/);
    });
    await test('polish 2: entitlement inTrial === true keeps 15,000 even without trialUntilMs', async () => {
        assert.strictEqual(paid.inTrial(Object.assign({}, paidEnt, { inTrial: true }), NOW), true);
        assert.strictEqual(paid.isPaidPremium(Object.assign({}, paidEnt, { inTrial: true }), adult, NOW), false);
        assert.strictEqual(paid.isPaidPremium(Object.assign({}, paidEnt, { founders: true, inTrial: true }), adult, NOW), false);
        assert.match(await gate({ store: { [entPath]: Object.assign({}, paidEnt, { inTrial: true }) }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/);
        assert.strictEqual(paid.isPaidPremium(Object.assign({}, paidEnt, { inTrial: false }), adult, NOW), true);
    });
    await test('polish 3: plan / subscriptionPlan / prepaidPlan naming trial or referral keeps 15,000', async () => {
        for (const field of ['plan', 'subscriptionPlan', 'prepaidPlan']) {
            for (const name of ['trial_monthly', 'Free-TRIAL', 'referral_week', 'REFERRAL-bonus']) {
                const ent = Object.assign({}, paidEnt, { [field]: name });
                assert.strictEqual(paid.isPaidPremium(ent, adult, NOW), false, field + '=' + name);
                assert.match(await gate({ store: { [entPath]: ent }, withdrawn: 15000, amount: 100 }) || '', /Lifetime cap reached/, field + '=' + name);
            }
            assert.strictEqual(paid.isPaidPremium(Object.assign({}, paidEnt, { [field]: 'monthly' }), adult, NOW), true, field + '=monthly');
        }
        for (const m of [{ plan: 'Trial' }, { subscriptionPlan: 'referral' }, { prepaidPlan: 'prepaid_trial' }, { planId: 'trial_annual' }, { planType: 'referral' }]) {
            const user = { over18: true, premium: Object.assign({ active: true }, m) };
            assert.strictEqual(paid.isPaidPremium(paidEnt, user, NOW), false, JSON.stringify(m));
        }
        assert.strictEqual(paid.isPaidPremium(paidEnt, { over18: true, premium: { active: true, plan: 'annual' } }, NOW), true);
    });
    Date.now = realNow;

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
