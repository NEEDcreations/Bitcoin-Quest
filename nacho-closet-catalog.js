'use strict';
// Wrapped so its top-level names (e.g. api) never clash with other classic scripts on the page.
(function () {

// =====================================================================
// Nacho's Closet — ONE shared config for the new closet items.
//
// Used by the server (functions/index.js: dailySpin, spendTickets) and copied
// to the site root by build.sh for the client (closet picker, Nook shop).
// Edit values HERE only.
//
// Numbers: Rewards proposal, Dec 23 6:40 PM ET correction, and
// /workspace/rewards/nacho-closet-items.json ("proposal, needs Phil OK").
// Phil must OK them before anything ships.
// =====================================================================

// Separate extra roll on every spin (daily and bonus). 2% total:
// Rare 1.4% + Epic 0.5% + Legendary 0.1%. Wheel odds are unchanged.
const SPIN_DROP = {
    enabled: true,
    chance: 0.02,
};

const TIERS = {
    rare:      { name: 'Rare',      spinPct: 1.4, price: 40,  allOwnedTickets: 5 },
    epic:      { name: 'Epic',      spinPct: 0.5, price: 75,  allOwnedTickets: 10 },
    legendary: { name: 'Legendary', spinPct: 0.1, price: 150, allOwnedTickets: 25 },
};
// Custom Block has its own price (Rewards/Phil, Dec 23: Legendary, 300 OrangeTix).
// Tier prices above stay the default for every other item.
const TIER_ORDER = ['rare', 'epic', 'legendary'];

// The wheel's existing 5% Closet slice also gives one existing closet item,
// from the gift list (GIFT_CLOSET_ITEMS in functions/src/gifting.js), saved to
// spinClosetItems the way gifts save it. All owned: 5 Orange Tickets instead.
const OLD_CLOSET_SLICE = {
    allOwnedTickets: 5,
    items: ['orange_scarf', 'sunglasses', 'bowtie', 'mining_helmet', 'lightning_chain', 'party_hat', 'hodl_hoodie',
        'laser_eyes', 'wizard_hat', 'crown', 'steak', 'diamond_hooves', 'astronaut', 'cape_permanent'],
};

// Colors. Each new item lists its own set; all free once the item is owned.
const COLORS = [
    { id: 'orange', name: 'Bitcoin Orange', hex: '#f7931a' },
    { id: 'black',  name: 'Black',          hex: '#1f1f23' },
    { id: 'white',  name: 'White',          hex: '#f4f4f5' },
    { id: 'red',    name: 'Red',            hex: '#dc2626' },
    { id: 'green',  name: 'Green',          hex: '#16a34a' },
    { id: 'blue',   name: 'Blue',           hex: '#2563eb' },
    { id: 'gold',   name: 'Gold',           hex: '#eab308' },
    { id: 'pink',   name: 'Pink',           hex: '#ec4899' },
    { id: 'purple', name: 'Purple',         hex: '#7c3aed' },
];

// Sale/win windows by theme, ET calendar dates, repeating yearly. null = all year.
// Christmas: Dec 1 through the end of Jan 6. Owned items stay wearable all year.
const THEME_WINDOWS = {
    bitcoin: null,
    fun: null,
    christmas: { from: '12-01', to: '01-06' },
};

const SLOTS = ['hat', 'glasses', 'shirt', 'neck', 'held', 'shoes', 'effect', 'block'];

const ALL_COLORS = COLORS.map(function (c) { return c.id; });

const ITEMS = [
    // Hats
    { id: 'btc_beanie',    slot: 'hat',     theme: 'bitcoin',   name: 'Bitcoin Beanie',     tier: 'rare', color: 'orange', desc: 'A warm knit beanie with a ₿ patch.' },
    { id: 'top_hat',       slot: 'hat',     theme: 'fun',       name: 'Top Hat',            tier: 'rare', color: 'black',  desc: 'Tall, shiny and very distinguished.' },
    { id: 'elf_hat',       slot: 'hat',     theme: 'christmas', name: 'Elf Hat',            tier: 'rare', color: 'green',  desc: 'A pointed elf hat with a jingly bell.' },
    // Glasses
    { id: 'btc_shades',    slot: 'glasses', theme: 'bitcoin',   name: 'Bitcoin Shades',     tier: 'epic', color: 'orange', desc: 'Shades with ₿ lenses. Number go up in style.' },
    { id: 'round_glasses', slot: 'glasses', theme: 'fun',       name: 'Round Glasses',      tier: 'rare', color: 'gold',   desc: 'Little round glasses for a clever deer.' },
    { id: 'ski_goggles',   slot: 'glasses', theme: 'christmas', name: 'Ski Goggles',        tier: 'rare', color: 'blue',   desc: 'Goggles for the snowiest slopes.' },
    // Outfits
    { id: 'btc_tee',       slot: 'shirt',   theme: 'bitcoin',   name: 'Bitcoin Tee',        tier: 'rare', color: 'orange', desc: 'A t-shirt with a big ₿ on the front.' },
    { id: 'xmas_sweater',  slot: 'shirt',   theme: 'christmas', name: 'Knitted Sweater',    tier: 'epic', color: 'red',    desc: 'A cozy knitted holiday sweater.' },
    { id: 'tuxedo',        slot: 'shirt',   theme: 'fun',       name: 'Tiny Tuxedo',        tier: 'epic', color: 'black',  desc: 'Black tie for a very fancy buck.' },
    // Neck
    { id: 'coin_pendant',  slot: 'neck',    theme: 'bitcoin',   name: 'Coin Pendant',       tier: 'epic', color: 'gold',   desc: 'A gold chain with a ₿ coin.' },
    { id: 'bell_collar',   slot: 'neck',    theme: 'christmas', name: 'Reindeer Bell Collar', tier: 'rare', color: 'red',  desc: 'A collar with a jingling bell, just like the reindeer.' },
    { id: 'bandana',       slot: 'neck',    theme: 'fun',       name: 'Bandana',            tier: 'rare', color: 'blue',   desc: 'A knotted bandana for trail days.' },
    // Held items
    { id: 'btc_coin',      slot: 'held',    theme: 'bitcoin',   name: 'Bitcoin Coin',       tier: 'rare', color: 'gold',   desc: 'A shiny coin to show off.' },
    { id: 'candy_cane',    slot: 'held',    theme: 'christmas', name: 'Candy Cane',         tier: 'rare', color: 'red',    desc: 'A striped candy cane. No licking.' },
    { id: 'gift_box',      slot: 'held',    theme: 'christmas', name: 'Wrapped Present',    tier: 'rare', color: 'green',  desc: 'A present with a bow on top.' },
    { id: 'balloon',       slot: 'held',    theme: 'fun',       name: 'Balloon',            tier: 'rare', color: 'pink',   desc: 'A balloon on a string. Party time!' },
    // Shoes (hooves)
    { id: 'btc_sneakers',  slot: 'shoes',   theme: 'bitcoin',   name: 'Orange Sneakers',    tier: 'epic', color: 'orange', desc: 'Comfy sneakers for running up charts.' },
    { id: 'snow_boots',    slot: 'shoes',   theme: 'christmas', name: 'Snow Boots',         tier: 'epic', color: 'red',    desc: 'Warm boots for deep snow.' },
    { id: 'rain_boots',    slot: 'shoes',   theme: 'fun',       name: 'Rain Boots',         tier: 'rare', color: 'blue',   desc: 'Splash-proof boots for puddle jumping.' },
    // Effects
    { id: 'hash_sparkles', slot: 'effect',  theme: 'bitcoin',   name: 'Hash Sparkles',      tier: 'legendary', color: 'orange', desc: 'Little ₿ sparkles floating around.' },
    { id: 'string_lights', slot: 'effect',  theme: 'christmas', name: 'String Lights',      tier: 'legendary', color: 'gold', desc: 'Twinkling holiday lights.' },
    { id: 'snowfall',      slot: 'effect',  theme: 'christmas', name: 'Snowfall',           tier: 'epic', color: 'white',  desc: 'Gentle snow falling all around.' },
    // Custom Block (Phil, Dec 23 6:55 PM ET). Own slot, so it can be worn with everything else.
    // Legendary, 300 OrangeTix (Phil/Rewards, Dec 23 ~6:53-6:57 PM ET). Shows only number and date.
    { id: 'custom_block',  slot: 'block',   theme: 'bitcoin',   name: 'Custom Block',       tier: 'legendary', price: 300, color: 'orange', desc: 'Show any Bitcoin block you like: under, above, left or right of ' + 'Nacho.' },
];
ITEMS.forEach(function (it) {
    if (it.price == null) it.price = TIERS[it.tier].price;
    it.spin = true;
    it.seasonal = it.theme === 'christmas';
    it.colors = ALL_COLORS.slice();
});

const BY_ID = {};
ITEMS.forEach(function (it) { BY_ID[it.id] = it; });

function getItem(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(BY_ID, id) ? BY_ID[id] : null;
}

function etMonthDay(nowMs) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit' }).formatToParts(new Date(nowMs));
    let m = '01', d = '01';
    parts.forEach(function (p) { if (p.type === 'month') m = p.value; if (p.type === 'day') d = p.value; });
    return m + '-' + d;
}

function inWindow(theme, nowMs) {
    const w = Object.prototype.hasOwnProperty.call(THEME_WINDOWS, theme) ? THEME_WINDOWS[theme] : null;
    if (!w) return true;
    const md = etMonthDay(nowMs == null ? Date.now() : nowMs);
    if (w.from <= w.to) return md >= w.from && md <= w.to;
    return md >= w.from || md <= w.to;
}

function stringList(raw) {
    return Array.isArray(raw) ? raw.filter(function (x) { return typeof x === 'string'; }) : [];
}
function ownedList(user) { return stringList(user && user.nachoClosetOwned); }
function oldOwnedList(user) { return stringList(user && user.spinClosetItems); }

function eligible(it, nowMs) {
    return !it.seasonal || inWindow(it.theme, nowMs);
}

function pickFrom(list, r) {
    return list[Math.min(list.length - 1, Math.floor(Math.max(0, r) * list.length))];
}

// Separate 2% new-item roll. r1 decides if it happens, rTier picks the tier, rItem the item.
//   null                                   no drop
//   { kind: 'new', tier, item }            new item won
//   { kind: 'tierFull', tier, tickets }    owns every item of that tier available today
//   { kind: 'none' }                       tier has nothing available today (not possible with this list)
function spinDrop(user, nowMs, r1, rTier, rItem) {
    if (!SPIN_DROP.enabled) return null;
    if (!(r1 < SPIN_DROP.chance)) return null;
    // Tier roll inside the 2%: weights 1.4 / 0.5 / 0.1 out of 2.
    const roll = rTier * 2;
    let tier = 'legendary';
    let acc = 0;
    for (const t of TIER_ORDER) {
        acc += TIERS[t].spinPct;
        if (roll < acc) { tier = t; break; }
    }
    const owned = ownedList(user);
    const tierItems = ITEMS.filter(function (it) { return it.tier === tier && eligible(it, nowMs); });
    if (!tierItems.length) return { kind: 'none', tier: tier };
    const fresh = tierItems.filter(function (it) { return owned.indexOf(it.id) === -1; });
    if (fresh.length) return { kind: 'new', tier: tier, item: pickFrom(fresh, rItem) };
    return { kind: 'tierFull', tier: tier, tickets: TIERS[tier].allOwnedTickets };
}

// Existing Closet slice: one gift-list item the player does not own.
//   { kind: 'old', itemId } | { kind: 'oldFull', tickets }
function closetSliceOldItem(user, rOld) {
    const owned = oldOwnedList(user);
    const fresh = OLD_CLOSET_SLICE.items.filter(function (id) { return owned.indexOf(id) === -1; });
    if (fresh.length) return { kind: 'old', itemId: pickFrom(fresh, rOld) };
    return { kind: 'oldFull', tickets: OLD_CLOSET_SLICE.allOwnedTickets };
}

function shopError(code, message) {
    const e = new Error(message);
    e.shopCode = code;
    return e;
}

function planPurchase(itemId, user, nowMs) {
    const it = getItem(itemId);
    if (!it) throw shopError('invalid-argument', 'Unknown item.');
    if (!eligible(it, nowMs)) throw shopError('failed-precondition', 'This item is not for sale right now.');
    if (ownedList(user).indexOf(it.id) !== -1) throw shopError('already-exists', 'You already own this item.');
    const have = Number((user || {}).orangeTickets) || 0;
    if (!Number.isFinite(have) || have < it.price) {
        throw shopError('failed-precondition', 'Not enough tickets. Have ' + Math.max(0, Math.floor(have)) + ', need ' + it.price + '.');
    }
    return { item: it, totalCost: it.price };
}

function publicCatalog(nowMs) {
    return {
        spinChance: SPIN_DROP.chance,
        tiers: TIERS,
        colors: COLORS,
        windows: THEME_WINDOWS,
        items: ITEMS.map(function (it) {
            return { id: it.id, slot: it.slot, theme: it.theme, name: it.name, tier: it.tier, price: it.price, spin: true,
                seasonal: !!it.seasonal, colors: it.colors, color: it.color, desc: it.desc, available: eligible(it, nowMs) };
        }),
    };
}

const api = { SPIN_DROP, TIERS, TIER_ORDER, OLD_CLOSET_SLICE, COLORS, THEME_WINDOWS, SLOTS, ITEMS, getItem, inWindow, etMonthDay,
    ownedList, oldOwnedList, eligible, spinDrop, closetSliceOldItem, planPurchase, publicCatalog, shopError };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.NACHO_CLOSET_CATALOG = api;
})();
