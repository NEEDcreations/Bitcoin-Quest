'use strict';

// =====================================================================
// Epoch Passes - Seasonal Rewards: season, tier and reward table.
// THE ONE FILE TO EDIT for Phil and the Rewards bot.
// =====================================================================
//
// Rules (Phil, Dec 17, 2026):
// - Seasons are quarterly. Season 1 runs Jan 3 to Mar 31, 2027 (ET).
// - Rewards are COSMETICS AND EMBERS ONLY. No sats, no XP, nothing
//   withdrawable. epochPass.js refuses to load any other reward type.
// - Everyone has the Free track. Premium (or the admin claim) unlocks the
//   Premium track. Embers follow the Premium Embers rules (no Embers in a
//   trial, a referral week, or after a card subscription is canceled) and
//   the 300 Embers wallet cap.
// - Tiers advance from normal play: the XP the server already credits each
//   reward day (users/{uid}/daily_points/{day}.total, after the daily cap)
//   during the season.
// - Each tier and track is claimed once, on the server.
//
// Reward shapes:
//   { type: 'embers', amount: <whole number 1..100> }
//   { type: 'cosmetic', id: 'epoch_s1_<name>', name: '<shown name>',
//     kind: 'badge' | 'title' | 'flair' | 'frame' | 'nacho' | 'sticker',
//     placeholder: true }
//
// PLACEHOLDERS: every reward with placeholder: true is a name and kind only.
// The art and the in-app effect do not exist yet. The pass shows it as
// "Coming soon" and the server refuses to claim it (the tier stays
// claimable). To make one real: build the cosmetic, keep or change its id,
// and delete "placeholder: true". The claim then adds the id to
// users/{uid}.ownedCosmetics.

const SEASONS = [
    {
        id: 's1_2027',
        number: 1,
        name: 'Season 1',
        title: 'Epoch Passes - Seasonal Rewards',
        // Reward-day keys (offset day, 05:00 UTC = 12:00 AM EST), inclusive.
        startDay: '2027-01-03',
        endDay: '2027-03-31',
        // Jan 3, 2027 12:00 AM ET (EST, UTC-5). The pass is hidden before this.
        startMs: Date.UTC(2027, 0, 3, 5, 0, 0),
        // Apr 1, 2027 12:00 AM ET (EDT, UTC-4). Progress stops here.
        endMs: Date.UTC(2027, 3, 1, 4, 0, 0),
        // Earned tiers can still be claimed for 7 days after the season ends.
        claimUntilMs: Date.UTC(2027, 3, 8, 4, 0, 0),
        xpPerTier: 750,
        tiers: [
            { tier: 1,  free: { type: 'cosmetic', id: 'epoch_s1_badge', name: 'Season 1 badge', kind: 'badge', placeholder: true },
                        premium: { type: 'embers', amount: 20 } },
            { tier: 2,  free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_flair_genesis', name: 'Genesis Spark chat flair', kind: 'flair', placeholder: true } },
            { tier: 3,  free: { type: 'cosmetic', id: 'epoch_s1_title_rookie', name: 'Epoch Rookie title', kind: 'title', placeholder: true },
                        premium: { type: 'embers', amount: 20 } },
            { tier: 4,  free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_nacho_hoodie', name: 'Nacho Epoch Hoodie', kind: 'nacho', placeholder: true } },
            { tier: 5,  free: { type: 'cosmetic', id: 'epoch_s1_frame_block0', name: 'Block 0 profile frame', kind: 'frame', placeholder: true },
                        premium: { type: 'embers', amount: 20 } },
            { tier: 6,  free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_flair_timechain', name: 'Timechain chat flair', kind: 'flair', placeholder: true } },
            { tier: 7,  free: { type: 'cosmetic', id: 'epoch_s1_sticker_ticktock', name: 'Tick Tock Next Block sticker', kind: 'sticker', placeholder: true },
                        premium: { type: 'embers', amount: 20 } },
            { tier: 8,  free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_nacho_hourglass', name: 'Nacho Hourglass', kind: 'nacho', placeholder: true } },
            { tier: 9,  free: null,
                        premium: { type: 'embers', amount: 20 } },
            { tier: 10, free: { type: 'cosmetic', id: 'epoch_s1_title_regular', name: 'Epoch Regular title', kind: 'title', placeholder: true },
                        premium: { type: 'cosmetic', id: 'epoch_s1_frame_orange', name: 'Orange Epoch profile frame', kind: 'frame', placeholder: true } },
            { tier: 11, free: null,
                        premium: { type: 'embers', amount: 20 } },
            { tier: 12, free: { type: 'cosmetic', id: 'epoch_s1_sticker_humble', name: 'Stay Humble sticker', kind: 'sticker', placeholder: true },
                        premium: { type: 'cosmetic', id: 'epoch_s1_nacho_miner', name: 'Nacho Miner Helmet', kind: 'nacho', placeholder: true } },
            { tier: 13, free: null,
                        premium: { type: 'embers', amount: 20 } },
            { tier: 14, free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_flair_difficulty', name: 'Difficulty Adjustment chat flair', kind: 'flair', placeholder: true } },
            { tier: 15, free: { type: 'cosmetic', id: 'epoch_s1_frame_halving', name: 'Halving profile frame', kind: 'frame', placeholder: true },
                        premium: { type: 'embers', amount: 20 } },
            { tier: 16, free: null,
                        premium: { type: 'cosmetic', id: 'epoch_s1_nacho_golden', name: 'Golden Epoch Nacho', kind: 'nacho', placeholder: true } },
            { tier: 17, free: null,
                        premium: { type: 'embers', amount: 20 } },
            { tier: 18, free: { type: 'cosmetic', id: 'epoch_s1_title_veteran', name: 'Epoch Veteran title', kind: 'title', placeholder: true },
                        premium: { type: 'cosmetic', id: 'epoch_s1_title_elder', name: 'Epoch Elder title', kind: 'title', placeholder: true } },
            { tier: 19, free: null,
                        premium: { type: 'embers', amount: 40 } },
            { tier: 20, free: { type: 'cosmetic', id: 'epoch_s1_badge_complete', name: 'Season 1 Complete badge', kind: 'badge', placeholder: true },
                        premium: { type: 'cosmetic', id: 'epoch_s1_frame_champion', name: 'Season 1 Champion profile frame', kind: 'frame', placeholder: true } },
        ],
    },
];

module.exports = { SEASONS: SEASONS };
