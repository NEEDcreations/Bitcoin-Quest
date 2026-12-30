// Timechain TV channel 22 "BQ Originals" catalog.
// Channel 22 plays only videos we host on Cloudflare R2 (Phil, Dec 30, 2026).
// Legacy YouTube ids remain only as metadata.
// Cross and its clips CR-1..CR-3: music cleared (Phil, Dec 17, 2026).
// Do not put YouTube ids in tctv-originals.js (that allowlist is Stream-only, for watch credit).
(function (root) {
    'use strict';

    // captionsVtt paths are relative to /home/box/shared/quest-tube/premium-channel/
    var ENTRIES = [
        {
            id: "bq-originals-01",
            title: "What Bitcoin Is, and the Whitepaper",
            durationSeconds: 635,
            kind: "full",
            sourceBot: "Timechain TV",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            hosted: true,
            captionsLang: "en",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2027-01-03",
            visibility: "public"
        },
        {
            id: "bq-originals-02",
            title: "21 Million, and Why Bitcoin Only",
            durationSeconds: 674,
            kind: "full",
            sourceBot: "Timechain TV",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            hosted: true,
            captionsLang: "en",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2027-01-03",
            visibility: "public"
        },
        {
            id: "bq-originals-03",
            title: "Nodes Check the Rules; Mining Secures Them",
            durationSeconds: 621,
            kind: "full",
            sourceBot: "Timechain TV",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            hosted: true,
            captionsLang: "en",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2027-01-03",
            visibility: "public"
        },
        {
            id: "bq-originals-04",
            title: "Lightning, and How a Lightning Node Works",
            durationSeconds: 634,
            kind: "full",
            sourceBot: "Timechain TV",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            hosted: true,
            captionsLang: "en",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2027-01-03",
            visibility: "public"
        },
        {
            id: "bq-originals-05",
            title: "Hold Your Own Keys, and Privacy",
            durationSeconds: 655,
            kind: "full",
            sourceBot: "Timechain TV",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            hosted: true,
            captionsLang: "en",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2027-01-03",
            visibility: "public"
        },
        {
            id: "start-here",
            title: "Bitcoin Quest Start Here: Your First Week Guide (XP, Sats, Tickets & More)",
            durationSeconds: 219,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "zOQetZgXz48",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-09",
            visibility: "unlisted"
        },
        {
            id: "daily-routine",
            title: "Bitcoin Quest Daily Routine: 3 Things to Do Every Day",
            durationSeconds: 31,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "OvJWkpzYINc",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-10-28",
            visibility: "public"
        },
        {
            id: "raid-boss",
            title: "Bitcoin Quest Raid Boss: 1 Poll Vote = 2 Damage",
            durationSeconds: 28,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "j5twFOn2Rq4",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-10-30",
            visibility: "public"
        },
        {
            id: "earn-sats",
            title: "Every Way to Earn Sats in Bitcoin Quest (7 Ways)",
            durationSeconds: 50,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "9py5vTHa_R8",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-01",
            visibility: "public"
        },
        {
            id: "satoshis-favor",
            title: "Bitcoin Quest Satoshi's Favor: Hash Under 20,000 = Block",
            durationSeconds: 44,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "2X-cUn5JuAk",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-02",
            visibility: "public"
        },
        {
            id: "price-prediction",
            title: "Bitcoin Quest Price Prediction: Up or Down in 24h?",
            durationSeconds: 19,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "E0fUmkk8ZO4",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-06",
            visibility: "public"
        },
        {
            id: "hype-montage",
            title: "A Real Daily in Bitcoin Quest: Spin, Gifts, Quiz, Raid",
            durationSeconds: 23,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "Dm9LSP2VwfM",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-13",
            visibility: "public"
        },
        {
            id: "five-things-fun",
            title: "5 Things That Make Bitcoin Quest Actually Fun",
            durationSeconds: 42,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "dOUL2hzLXJk",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-19",
            visibility: "public"
        },
        {
            id: "blocksurf",
            title: "Blocksurf: A Real Bitcoin Block Changes the Channel",
            durationSeconds: 70,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "nI5GX91aNrc",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "2026-11-27",
            visibility: "public"
        },
        {
            id: "badge-guide",
            title: "8 Fun Bitcoin Quest Badges & How to Earn Them",
            durationSeconds: 131,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "hype-speedrun",
            title: "Bitcoin Quest: 180 XP in One Sitting (Daily Spin, Gifts & Quiz)",
            durationSeconds: 28,
            kind: "full",
            sourceBot: "Quest Tube",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "glory-days-of-bitcoin",
            title: "Glory Days of Bitcoin",
            durationSeconds: 328,
            kind: "full",
            sourceBot: "Cool Ideas",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "cross-style-music-video",
            title: "Cross",
            durationSeconds: 242,
            kind: "full",
            sourceBot: "Cool Ideas",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "16:9",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "yellow-style-meme-short",
            title: "The Pleb Is Dead (Long Live the ePleb)",
            durationSeconds: 44,
            kind: "full",
            sourceBot: "Cool Ideas",
            parentId: "",
            parentTitle: "",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: true,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "GD-1",
            title: "All Those Dusty Bear Market Nights",
            durationSeconds: 55,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "glory-days-of-bitcoin",
            parentTitle: "Glory Days of Bitcoin",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/GD-1-glory-days-bear-market-nights.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "GD-2",
            title: "We Were Posting Through the Winter",
            durationSeconds: 48,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "glory-days-of-bitcoin",
            parentTitle: "Glory Days of Bitcoin",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/GD-2-glory-days-posting-through-the-winter.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "GD-3",
            title: "To Every GM in the Red",
            durationSeconds: 33,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "glory-days-of-bitcoin",
            parentTitle: "Glory Days of Bitcoin",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/GD-3-glory-days-to-every-gm-in-the-red.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "GD-4",
            title: "Cigars in the Courtyard",
            durationSeconds: 56,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "glory-days-of-bitcoin",
            parentTitle: "Glory Days of Bitcoin",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/GD-4-glory-days-cigars-in-the-courtyard.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "CR-1",
            title: "You Lift Me Up",
            durationSeconds: 43,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "cross-style-music-video",
            parentTitle: "Cross",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/CR-1-cross-you-lift-me-up.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "CR-2",
            title: "Fire, Guide Me",
            durationSeconds: 43,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "cross-style-music-video",
            parentTitle: "Cross",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/CR-2-cross-fire-guide-me.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "CR-3",
            title: "Leave Me Alone",
            durationSeconds: 60,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "cross-style-music-video",
            parentTitle: "Cross",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/CR-3-cross-leave-me-alone.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "YL-1",
            title: "Big BTC Shake",
            durationSeconds: 35,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "yellow-style-meme-short",
            parentTitle: "The Pleb Is Dead (Long Live the ePleb)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/YL-1-yellow-big-btc-shake.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: true,
            rightsPending: true,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "BS-1",
            title: "Watch a Real Bitcoin Block Land",
            durationSeconds: 32,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "blocksurf",
            parentTitle: "Blocksurf: A Real Bitcoin Block Changes the Channel",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/BS-1-blocksurf-watch-a-real-block-land.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "BS-2",
            title: "Blocksurf: The Chain Picks Your Channel",
            durationSeconds: 33,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "blocksurf",
            parentTitle: "Blocksurf: A Real Bitcoin Block Changes the Channel",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/BS-2-blocksurf-the-chain-picks-your-channel.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "BG-1",
            title: "Your First 2 Bitcoin Quest Badges",
            durationSeconds: 41,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "badge-guide",
            parentTitle: "8 Fun Bitcoin Quest Badges & How to Earn Them",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/BG-1-badges-your-first-2-badges.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "BG-2",
            title: "Jackpot, Streaks, Raids and Predictions: 5 Badges",
            durationSeconds: 50,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "badge-guide",
            parentTitle: "8 Fun Bitcoin Quest Badges & How to Earn Them",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/BG-2-badges-jackpot-streaks-raids-predictions.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "BG-3",
            title: "Timechain TV Watcher: Bronze to Diamond",
            durationSeconds: 42,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "badge-guide",
            parentTitle: "8 Fun Bitcoin Quest Badges & How to Earn Them",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/BG-3-badges-timechain-tv-watcher.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "HS-1",
            title: "180 XP in One Sitting",
            durationSeconds: 31,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "hype-speedrun",
            parentTitle: "Bitcoin Quest: 180 XP in One Sitting (Daily Spin, Gifts & Quiz)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/HS-1-180-xp-in-one-sitting.vtt",
            captionsDefaultOff: false,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "SH-1",
            title: "The Daily XP Rule Most New Players Miss",
            durationSeconds: 54,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "start-here",
            parentTitle: "Bitcoin Quest Start Here: Your First Week Guide (XP, Sats, Tickets & More)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/SH-1-start-here-daily-xp-rule.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "SH-2",
            title: "How the Community Raid Works",
            durationSeconds: 35,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "start-here",
            parentTitle: "Bitcoin Quest Start Here: Your First Week Guide (XP, Sats, Tickets & More)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/SH-2-start-here-community-raid.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "SH-3",
            title: "Orange Tickets and Your Week One Checklist",
            durationSeconds: 48,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "start-here",
            parentTitle: "Bitcoin Quest Start Here: Your First Week Guide (XP, Sats, Tickets & More)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/SH-3-start-here-orange-tickets-week-one.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "DR-1",
            title: "3 Things to Do Every Day",
            durationSeconds: 34,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "daily-routine",
            parentTitle: "Bitcoin Quest Daily Routine: 3 Things to Do Every Day",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/DR-1-daily-routine-3-things-to-do-every-day.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "ES-1",
            title: "Seven Ways to Stack Sats",
            durationSeconds: 49,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "earn-sats",
            parentTitle: "Every Way to Earn Sats in Bitcoin Quest (7 Ways)",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/ES-1-earn-sats-seven-ways-to-stack-sats.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "SF-1",
            title: "You Can Mine in Bitcoin Quest, Sort Of",
            durationSeconds: 46,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "satoshis-favor",
            parentTitle: "Bitcoin Quest Satoshi's Favor: Hash Under 20,000 = Block",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/SF-1-satoshis-favor-you-can-mine.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        },
        {
            id: "FT-1",
            title: "Five Reasons People Open This Game Every Day",
            durationSeconds: 43,
            kind: "clip",
            sourceBot: "Video Editor",
            parentId: "five-things-fun",
            parentTitle: "5 Things That Make Bitcoin Quest Actually Fun",
            youtubeId: "",
            streamUid: "",
            captionsVtt: "clips/FT-1-five-things-five-reasons-people-open.vtt",
            captionsDefaultOff: true,
            aspect: "9:16",
            titleProvisional: false,
            rightsPending: false,
            publishedAt: "",
            visibility: "unpublished"
        }
    ];

    // Same config rule as tctv-bq-originals-channel.js: the media host comes
    // from window.CH22_MEDIA_CONFIG.origin. Staging pages accept only the
    // staging media host.
    function mediaOrigin() {
        var cfg = root.CH22_MEDIA_CONFIG;
        var origin = cfg && typeof cfg.origin === 'string' ? cfg.origin.replace(/\/+$/, '') : '';
        var host = root.location ? String(root.location.hostname || '').toLowerCase() : '';
        var staging = host === 'dev.bitcoineducation.quest' || host === 'bq-staging.pages.dev' || /\.bq-staging\.pages\.dev$/.test(host);
        if (staging) return origin === 'https://media-staging.bitcoineducation.quest' ? origin : '';
        if (!origin) return 'https://media.bitcoineducation.quest';
        return /^https:\/\/[a-z0-9.-]+$/.test(origin) ? origin : '';
    }

    function isMediaUrl(url, extension) {
        var origin = mediaOrigin();
        if (!origin) return false;
        var prefix = origin + '/';
        if (typeof url !== 'string' || url.indexOf(prefix) !== 0 || url.indexOf('..') !== -1) return false;
        var rest = url.slice(prefix.length);
        return /^[A-Za-z0-9_.\/-]+$/.test(rest) && rest.slice(-extension.length) === extension;
    }

    function playbackSource(entry) {
        if (!entry || entry.rightsPending || !entry.id) return '';
        // Hosted Originals carry hosted: true. Their file keys live only on the
        // server; the player gets signed URLs from getCh22MediaUrl at play time.
        if (entry.hosted === true) return 'r2';
        return isMediaUrl(entry.mediaUrl, '.mp4') ? 'r2' : '';
    }

    function playbackId(entry) {
        return playbackSource(entry) === 'r2' ? String(entry.id) : '';
    }

    function isPlayable(entry) {
        return !!playbackId(entry);
    }

    function list() { return ENTRIES.slice(); }

    function playable() {
        var out = [];
        for (var i = 0; i < ENTRIES.length; i++) {
            if (isPlayable(ENTRIES[i])) out.push(ENTRIES[i]);
        }
        return out;
    }

    function avoidImmediateRepeat(items, lastId) {
        var out = items.slice();
        if (!lastId || out.length < 2) return out;
        var first = out[0];
        if (first && (first.id === lastId || playbackId(first) === lastId)) {
            var tmp = out[0];
            out[0] = out[1];
            out[1] = tmp;
        }
        return out;
    }

    function shuffleList(items, lastId, rand) {
        var rng = typeof rand === 'function' ? rand : Math.random;
        var out = items.slice();
        for (var i = out.length - 1; i > 0; i--) {
            var j = Math.floor(rng() * (i + 1));
            var tmp = out[i];
            out[i] = out[j];
            out[j] = tmp;
        }
        return avoidImmediateRepeat(out, lastId);
    }

    var api = {
        ENTRIES: ENTRIES,
        list: list,
        playable: playable,
        isPlayable: isPlayable,
        playbackId: playbackId,
        playbackSource: playbackSource,
        shuffleList: shuffleList,
        avoidImmediateRepeat: avoidImmediateRepeat
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root._tctvCh22Catalog = api;
}(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this)));
