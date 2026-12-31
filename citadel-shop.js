// Citadel shop (client only). Lazy-loaded with quests.js and drawn into the
// Quest Hub Citadel tab. Everyone can see it. Phil, Dec 23, 2026: any player
// can buy and build the basic parts; the bigger parts are Premium only. Which
// building is which comes from the server's status answer (access). The server is the authority for Premium, prices, the weekly OrangeTix
// cap, part ownership, account age and the referral-week flag; this file only
// shows what it is told and calls the callables listed in NOTES.md.
(function () {
    'use strict';
    if (window.CitadelShop) return;

    var CONFIG = {
        WEEKLY_CAP_OT: 120,
        BATTLE_LINE: 'Paying never buys wins or influence.',
        // Phil, Dec 23, 2026: players see "parts", not "stages". The label
        // shows built parts out of 15, e.g. "7 / 15 parts". "Stages" is kept
        // only for the later building feature.
        PROGRESS_LABEL_MODE: 'parts_built',
        // TODO(phil): parts after Premium lapses. 'keep_paused' keeps bought
        // stages on show with buying paused until renewal (spec recommends);
        // 'hide' hides bought stages while lapsed.
        LAPSED_PARTS_MODE: 'keep_paused',
        // TODO(phil): can OrangeTix earned before Jan 3, 2027 be spent on
        // parts? true matches the Rewards recommendation. Client copy only;
        // the server decides the spendable balance.
        PRE_JAN3_OT_SPENDABLE: true,
        // TODO(phil): minimum account age in days to buy parts. 7 matches the
        // spec question; 0 turns the client notice off. Server enforces.
        MIN_ACCOUNT_AGE_DAYS: 7,
        // TODO(phil): cosmetics tab here or Nook only. false keeps cosmetics in
        // the Nook and only mentions them in copy (spec default).
        COSMETICS_TAB: false,
        // Decided by team for now (Phil, Nov 19); change freely.
        // Lesson part -> Learning Quest that grants it (learning-quests.js LQ_TOPICS).
        LESSON_PART_MAP: [
            { id: 'lesson_walls',  part: 'walls',  name: 'Wall Banner',      lesson: 'lq_what_is_bitcoin', slug: 'what-is-bitcoin', title: 'What is Bitcoin?', check: 'Bitcoin\u2019s Fixed Supply and Why Bitcoin, Not Crypto' },
            { id: 'lesson_keep',   part: 'keep',   name: 'Keep Cornerstone', lesson: 'lq_mining', slug: 'mining', title: 'Mining & Proof of Work', check: 'What is Bitcoin? and the whitepaper' },
            { id: 'lesson_tower',  part: 'tower',  name: 'Tower Lens',       lesson: 'lq_nodes',  slug: 'nodes', title: 'Nodes & Decentralization', check: 'Nodes & Decentralization and Mining & Proof of Work' },
            { id: 'lesson_vault',  part: 'vault',  name: 'Vault Seal',       lesson: 'lq_self_custody', slug: 'self-custody', title: 'Self-Custody & Your Keys', check: 'Self-Custody & Your Keys and Privacy & Sovereignty' },
            { id: 'lesson_turret', part: 'turret', name: 'Turret Coil',      lesson: 'lq_lightning', slug: 'lightning', title: 'The Lightning Network', check: 'The Lightning Network and running a Lightning node' }
        ],
        // Phil, Dec 23, 2026: description lines shown under a lesson part's name.
        // Only Wall Banner has one; the others get no invented line.
        LESSON_PART_DESC: { lesson_walls: 'A glowing orange banner for players who know why supply matters.' },
        // Names and `check` (lesson check topics) follow
        // /workspace/learn/citadel-lesson-parts.md (Nov 19). `lesson`/`slug`/`title`
        // are the older lqPassed grant used by claimLessonParts, left unchanged.
    };

    // Feature flags. Defaults are the live values. The server sends the real
    // values (config/citadelShop) inside getCitadelShopStatus, so opening the
    // shop costs one call and no direct Firestore read. Errors keep defaults.
    var DEFAULT_FLAGS = { referralWeekPremiumBuy: false };
    var flags = { referralWeekPremiumBuy: false };
    // Open state from getCitadelShopStatus (server clock, Jan 3, 2027 12:00 AM
    // ET on live). Closed until the server answers, and closed if the server
    // omits open, so a missing flag cannot look like an open shop.
    var shopOpen = false;
    // Held after the date until Premium is ready (server held === true).
    var shopHeld = false;
    // Building is a separate step with its own server switch (buildOpen in
    // getCitadelShopStatus). Closed until the server says true. Buying collects
    // parts into inventory; building turns collected parts into built stages.
    var buildOpen = false;

    // Draft catalog (Rewards draft, Nov 19, 2026). Server owns the real prices.
    var PARTS = [
        { id: 'walls',  name: 'Walls',            stages: 4, price: 75,  icon: 'brick' },
        { id: 'turret', name: 'Lightning Turret', stages: 2, price: 100, icon: 'zap' },
        { id: 'vault',  name: 'Vault',            stages: 2, price: 120, icon: 'vault' },
        { id: 'tower',  name: 'Node Tower',       stages: 3, price: 100, icon: 'radio' },
        { id: 'keep',   name: 'Keep',             stages: 4, price: 115, icon: 'castle' }
    ];
    var TOTAL_STAGES = 15;

    // Per-building access from getCitadelShopStatus: { buildings: {id: 'everyone'|'premium'},
    // lessonParts: {id: ...} }. Until the server answers, every building counts
    // as Premium (fail closed), so a free player never sees a buy button the
    // server would refuse.
    var access = null;
    var premiumForParts = null;
    var emailVerifiedSrv = null;
    var _lastUid = null;
    var _statusUid = null;
    var _lastStatusUid = null;
    var _probing = null;
    var _probingUid = null;
    var _busy = false;
    function uidOf(u) { return (u && typeof u.uid === 'string') ? u.uid : ''; }
    function resetUserState(uid) {
        access = null;
        premiumForParts = null;
        emailVerifiedSrv = null;
        flags = { referralWeekPremiumBuy: false };
        _lastStatus = null;
        _lastStatusUid = null;
        _lastUid = uid;
    }
    function syncUid() {
        var cur = uidOf(user());
        if (_lastUid !== null && _lastUid !== cur) resetUserState(cur);
        else if (_lastUid === null) _lastUid = cur;
        return cur;
    }
    // Premium launch signal from getCitadelShopStatus (premium_config/settings
    // .checkoutEnabled). Missing or not true: Premium is not available, so no
    // Get Premium button, Premium copy or prices are shown.
    var premiumAvailable = false;
    // Labels only, for visitors who are not signed in (the server sends them no
    // access list). They cannot buy; the server still decides every purchase.
    var SIGNED_OUT_ACCESS = { buildings: { walls: 'everyone', tower: 'everyone' } };
    function buildingAccess(id, acc) {
        acc = acc || access;
        var a = acc && acc.buildings && acc.buildings[id];
        return a === 'everyone' ? 'everyone' : 'premium';
    }
    function lessonPartAccess(id, part, acc) {
        acc = acc || access;
        var a = acc && acc.lessonParts && acc.lessonParts[id];
        if (a === 'everyone' || a === 'premium') return a;
        return buildingAccess(part, acc);
    }

    // The 5 lesson parts. Free and Premium players both earn and keep them.
    // Building with them follows the building they belong to. Each is earned by passing one Learning
    // Quest; `lesson` is the server-only lqPassed id, `slug` the lqProgress key.
    var LESSON_PARTS = CONFIG.LESSON_PART_MAP;

    var CALLABLES = {
        status: 'getCitadelShopStatus',
        buy: 'buyCitadelStage',
        build: 'buildCitadelPart',
        grant: 'claimLessonParts',
        quizIssue: 'issueLessonQuiz',
        quizSubmit: 'submitLessonQuiz'
    };

    var ICONS = {
        lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        ticket: '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/>',
        sparkles: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>',
        brick: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 9v6"/><path d="M3 15h18"/><path d="M3 9h18"/><path d="M9 3v6"/><path d="M15 15v6"/>',
        zap: '<path d="M15.914 4a1.5 1.5 0 00-2.474-1.561l-9 9A1.5 1.5 0 005.5 14h4.002a.5.5 0 01.471.666L8.086 20a1.5 1.5 0 002.475 1.56l9-9A1.5 1.5 0 0018.5 10h-3.997a.5.5 0 01-.472-.667z"/>',
        vault: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/><path d="m7.9 7.9 2.7 2.7"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/><path d="m13.4 10.6 2.7-2.7"/><circle cx="7.5" cy="16.5" r=".5" fill="currentColor"/><path d="m7.9 16.1 2.7-2.7"/><circle cx="16.5" cy="16.5" r=".5" fill="currentColor"/><path d="m13.4 13.4 2.7 2.7"/><circle cx="12" cy="12" r="2"/>',
        radio: '<path d="M16.247 7.761a6 6 0 0 1 0 8.478"/><path d="M19.075 4.933a10 10 0 0 1 0 14.134"/><path d="M4.925 19.067a10 10 0 0 1 0-14.134"/><path d="M7.753 16.239a6 6 0 0 1 0-8.478"/><circle cx="12" cy="12" r="2"/>',
        castle: '<path d="M10 5V3"/><path d="M14 5V3"/><path d="M15 21v-3a3 3 0 0 0-6 0v3"/><path d="M18 3v8"/><path d="M18 5H6"/><path d="M22 11H2"/><path d="M22 9v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9"/><path d="M6 3v8"/>',
        book: '<path d="M12 5v16"/><path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"/>'
    };
    function icon(name, size) {
        return '<svg class="cs-icon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
    }
    function n(v) { v = Number(v); return isFinite(v) && v > 0 ? Math.floor(v) : 0; }
    function fmt(v) { return n(v).toLocaleString('en-US'); }

    function toMs(t) {
        if (!t) return 0;
        if (typeof t.toMillis === 'function') return t.toMillis();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        var ms = typeof t === 'number' ? t : Date.parse(t);
        return isFinite(ms) ? ms : 0;
    }

    // Pure: user doc fields + flags -> what the screen shows. No DOM.
    function computeView(user, opt) {
        var u = user || {};
        var f = (opt && opt.flags) || flags;
        var open = (opt && typeof opt.open === 'boolean') ? opt.open : shopOpen === true;
        var canBuild = (opt && typeof opt.buildOpen === 'boolean') ? opt.buildOpen : buildOpen === true;
        var held = (opt && typeof opt.held === 'boolean') ? opt.held : shopHeld === true;
        var now = (opt && opt.now) || Date.now();
        var c = u.citadel || {};
        var premium = !!(u.premium && u.premium.active === true);
        // Paid Premium for Premium-only buildings, as the server decided it
        // (trials, referral weeks and unpaid trial grace excluded). Falls back
        // to the plain Premium flag only if an older server omits it.
        var premParts = (opt && typeof opt.premiumForParts === 'boolean') ? opt.premiumForParts
            : (typeof premiumForParts === 'boolean' ? premiumForParts : premium);
        // Premium (#322) saves active + expiresAtMs, not lapsedAt.
        var endedAt = u.premium ? Number(u.premium.expiresAtMs) || 0 : 0;
        var lapsed = !premParts && !!u.premium && u.premium.active !== true && (!!u.premium.lapsedAt || (endedAt > 0 && endedAt <= now));
        var emailUnverified = (opt && typeof opt.emailVerified === 'boolean') ? opt.emailVerified === false : emailVerifiedSrv === false;
        var signedIn = !!(opt && opt.signedIn !== undefined ? opt.signedIn : (u && Object.keys(u).length));
        var stagesIn = c.stages || {};
        var ownedIn = c.ownedStages || {};
        var hideOwned = lapsed && CONFIG.LAPSED_PARTS_MODE === 'hide';
        // owned = collected stages (bought), builtBy = built stages. A built
        // stage always counts as collected.
        var owned = {}, builtBy = {};
        var built = 0, collected = 0, partsDone = 0;
        PARTS.forEach(function (p) {
            var b = hideOwned ? 0 : Math.min(n(stagesIn[p.id]), p.stages);
            var have = hideOwned ? 0 : Math.max(b, Math.min(n(ownedIn[p.id]), p.stages));
            owned[p.id] = have;
            builtBy[p.id] = b;
            built += b;
            collected += have;
            if (b >= p.stages) partsDone++;
        });
        var cap = n(c.weekCap) || CONFIG.WEEKLY_CAP_OT;
        var spent = Math.min(n(c.weekSpent), cap);
        var remaining = cap - spent;
        var balance = n(u.orangeTickets);
        var ageDays = toMs(u.created) ? (now - toMs(u.created)) / 86400000 : Infinity;
        var tooNew = CONFIG.MIN_ACCOUNT_AGE_DAYS > 0 && ageDays < CONFIG.MIN_ACCOUNT_AGE_DAYS;
        var lessonOwned = c.lessonParts || {};
        var lessonBuilt = c.lessonBuilt || {};

        var accessIn = (opt && opt.access) || access || (signedIn ? null : SIGNED_OUT_ACCESS);
        var parts = PARTS.map(function (p) {
            var have = owned[p.id];
            var done = have >= p.stages;
            var acc = buildingAccess(p.id, accessIn);
            var allowed = acc === 'everyone' ? signedIn : premParts;
            var action = 'locked';
            var reason = '';
            if (allowed && !done) {
                if (!open) { action = 'disabled'; reason = held ? 'held' : 'not_open'; }
                else if (tooNew) { action = 'disabled'; reason = 'account_age'; }
                else if (emailUnverified) { action = 'disabled'; reason = 'email_unverified'; }
                else if (p.price > remaining) { action = 'disabled'; reason = 'weekly_cap'; }
                else if (p.price > balance) { action = 'disabled'; reason = 'balance'; }
                else action = 'buy';
            } else if (done) action = 'complete';
            else if (!signedIn && acc === 'everyone') { action = 'disabled'; reason = open ? 'signed_out' : (held ? 'held' : 'not_open'); }
            var b = builtBy[p.id];
            var toBuild = have - b;
            // Bought parts can be built even after Premium ends (Phil, Dec 23, 2026).
            var buildAction = toBuild <= 0 ? 'none' : (canBuild ? 'build' : 'soon');
            return { id: p.id, name: p.name, icon: p.icon, price: p.price, stages: p.stages, have: have, done: done, action: action, reason: reason,
                access: acc, allowed: allowed, built: b, toBuild: toBuild, buildStage: b + 1, buildAction: buildAction, buildOpen: canBuild };
        });
        var lessons = LESSON_PARTS.map(function (lp) {
            var has = lessonOwned[lp.id] === true;
            var isBuilt = lessonBuilt[lp.id] === true;
            var lacc = lessonPartAccess(lp.id, lp.part, accessIn);
            var lallowed = lacc === 'everyone' ? signedIn : premParts;
            var action = !has ? 'not_earned' : (isBuilt ? 'built' : (!lallowed ? 'locked' : (canBuild ? 'build' : 'soon')));
            // The lesson check earns a part (never builds one). Free for everyone
            // signed in once the shop is open; building stays behind buildOpen.
            var quiz = !has && open && signedIn;
            return { id: lp.id, name: lp.name, part: lp.part, lesson: lp.lesson, title: lp.title, check: lp.check, owned: has, built: isBuilt, action: action, quiz: quiz, access: lacc };
        });
        return {
            premium: premium, premiumForParts: premParts, lapsed: lapsed, signedIn: signedIn, open: open, held: held, buildOpen: canBuild,
            emailUnverified: emailUnverified,
            premiumAvailable: (opt && typeof opt.premiumAvailable === 'boolean') ? opt.premiumAvailable : premiumAvailable === true,
            showGetPremium: open && !premParts && ((opt && typeof opt.premiumAvailable === 'boolean') ? opt.premiumAvailable : premiumAvailable === true),
            hasPremiumParts: parts.some(function (p) { return p.access === 'premium'; }),
            referralWeek: f.referralWeekPremiumBuy === true,
            built: built, collected: collected, waiting: collected - built, partsDone: partsDone,
            // While building is closed, progress counts collected parts (Phil,
            // Dec 23, 2026). Once buildOpen is true it counts built parts.
            progressByCollected: !canBuild,
            progressCount: canBuild ? built : collected,
            progressLabel: !canBuild
                ? (collected + ' / ' + TOTAL_STAGES + ' parts collected')
                : CONFIG.PROGRESS_LABEL_MODE === 'parts'
                ? (partsDone + ' / ' + PARTS.length + ' part types')
                : (built + ' / ' + TOTAL_STAGES + ' parts'),
            pct: Math.round((canBuild ? built : collected) / TOTAL_STAGES * 100),
            cap: cap, spent: spent, remaining: remaining, atCap: remaining <= 0,
            balance: balance, tooNew: tooNew,
            parts: parts, lessons: lessons
        };
    }

    // Part pictures from Citadels (Dec 23, 2026), in assets/citadel-parts/.
    // The 15 paid parts are the stages of the five buildings, in this order.
    var ART_PAID = {
        walls: ['01-stone-footing', '02-wall-blocks', '03-battlement-crown', '04-iron-gate'],
        turret: ['05-turret-base', '06-bolt-cannon'],
        vault: ['07-vault-frame', '08-vault-door'],
        tower: ['09-tower-footing', '10-tower-shaft', '11-lookout-deck'],
        keep: ['12-keep-foundation', '13-great-hall', '14-corner-towers', '15-keep-roof-and-banner']
    };
    var ART_LESSON = { lesson_walls: '16-wall-banner', lesson_turret: '17-turret-coil', lesson_vault: '18-vault-seal', lesson_tower: '19-tower-lens', lesson_keep: '20-keep-cornerstone' };
    function artTitle(file) {
        return file.slice(3).split('-').map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ');
    }
    function artSrc(file, state, size) {
        return '/assets/citadel-parts/' + size + '/citadel-part-' + file + (state === 'owned' ? '' : '-' + state) + '.png';
    }
    // Premium badge versions (Citadels, Dec 23, 2026), 128 px. Only for the
    // Premium buildings (Lightning Turret, Vault, Keep), where the shop marks
    // the part as Premium.
    function isPremiumArt(file) { return /^(05|06|07|08|12|13|14|15)-/.test(file || ''); }
    function premArt(file, state, access) { return access === 'premium' && isPremiumArt(file) ? 'premium' : state; }
    // Small (128) picture for lists. loading=lazy, and it is only in the page
    // once the shop itself is drawn, so nothing loads before the shop opens.
    // If a picture fails, the icon placeholder stays.
    function artImg(file, state, label, fallbackIcon, px) {
        if (!file) return icon(fallbackIcon, Math.round(px / 2));
        return icon(fallbackIcon, Math.round(px / 2)) + '<img class="cs-art" src="' + artSrc(file, state, 128) + '" width="' + px + '" height="' + px +
            '" loading="lazy" decoding="async" alt="' + label + '" data-cs-art="' + file + '" data-cs-art-state="' + state + '">';
    }
    var BUILDING_PREVIEWS = [
        ['citadel-building-walls-preview.webp', 'Walls'],
        ['citadel-building-node-tower-preview.webp', 'Node Tower'],
        ['citadel-building-lightning-turret-preview.webp', 'Lightning Turret'],
        ['citadel-building-vault-preview.webp', 'Vault'],
        ['citadel-building-keep-preview.webp', 'Keep'],
        ['citadel-complete-preview.webp', 'Complete Citadel']
    ];
    // All 20 parts: 15 paid stages plus 5 lesson parts.
    function allParts(v) {
        var out = [];
        v.parts.forEach(function (p) {
            (ART_PAID[p.id] || []).forEach(function (file, i) {
                var stage = i + 1;
                var owned = p.have >= stage;
                out.push({ file: file, name: artTitle(file), group: p.name, state: owned ? 'owned' : 'locked', lesson: false,
                    premium: p.access === 'premium',
                    note: owned ? 'Collected' : 'Not collected yet · ' + p.price + ' OrangeTix · part ' + stage + ' of ' + p.stages });
            });
        });
        v.lessons.forEach(function (l) {
            var file = ART_LESSON[l.id];
            out.push({ file: file, name: l.name, group: 'Lesson part', state: l.owned ? 'owned' : 'lesson', lesson: true,
                note: l.owned ? 'Earned from lessons' : 'Earned by finishing ' + l.check + ' and passing the lesson check' });
        });
        return out;
    }
    function artStateText(x) { return x.state === 'owned' ? 'collected' : (x.state === 'lesson' ? 'not earned yet, earned from lessons' : 'locked, not collected yet'); }
    function artTile(x, i) {
        return '<button type="button" class="cs-tile" data-cs-art-open="' + i + '" aria-label="' + x.name + ', ' + artStateText(x) + '. Open picture">' +
            '<span class="cs-tile-img cs-part-icon">' + artImg(x.file, premArt(x.file, x.state, x.premium ? 'premium' : ''), x.name + ' (' + artStateText(x) + ')', x.lesson ? 'book' : 'brick', 64) + '</span>' +
            '<span class="cs-tile-name">' + x.name + '</span></button>';
    }

    function buildBtn(p) {
        if (p.buildAction === 'build') {
            return '<button class="cs-btn cs-buy" type="button" data-cs-build-part="' + p.id + '" data-stage="' + p.buildStage + '">' + icon('castle', 18) + ' Build part ' + p.buildStage + '</button>';
        }
        if (p.buildAction === 'soon') return '<button class="cs-btn cs-locked" type="button" disabled aria-disabled="true" data-reason="not_build_open">' + icon('lock', 18) + ' Building opens later</button>';
        if (p.buildAction === 'locked') return '<button class="cs-btn cs-locked" type="button" disabled aria-disabled="true">' + icon('lock', 18) + ' Premium only</button>';
        return '';
    }

    function partCard(p) {
        var sub = p.done ? (p.price * p.stages) + ' OrangeTix total \u00b7 all collected'
            : p.price + ' OrangeTix \u00b7 part ' + (p.have + 1) + ' of ' + p.stages + ' \u00b7 ' + (p.price * p.stages) + ' total';
        // While building is closed, cards count collected parts, like the progress label.
        if (p.have > 0) sub += p.buildOpen === false ? ' \u00b7 ' + p.have + ' of ' + p.stages + ' collected' : ' \u00b7 ' + p.built + ' of ' + p.stages + ' built';
        var btn;
        if (p.action === 'locked') {
            btn = '<button class="cs-btn cs-locked" type="button" disabled aria-disabled="true">' + icon('lock', 18) + ' Premium only</button>';
        } else if (p.action === 'complete') {
            btn = p.built >= p.stages
                ? '<div class="cs-btn cs-owned">' + icon('check', 18) + ' Complete</div>'
                : '<div class="cs-btn cs-owned" data-cs-collected="1">' + icon('check', 18) + ' All parts collected</div>';
        } else if (p.action === 'disabled') {
            var why = p.reason === 'not_open' ? 'Opens Jan 3, 2027' : p.reason === 'held' ? 'Opening soon' : p.reason === 'weekly_cap' ? 'Weekly limit reached' : p.reason === 'account_age' ? 'Account too new' : p.reason === 'email_unverified' ? 'Verify your email' : p.reason === 'signed_out' ? 'Sign in to buy' : 'Not enough OrangeTix';
            btn = '<button class="cs-btn cs-locked" type="button" disabled aria-disabled="true" data-reason="' + p.reason + '">' + why + '</button>';
        } else {
            btn = '<button class="cs-btn cs-buy" type="button" data-cs-buy="' + p.id + '" data-stage="' + (p.have + 1) + '">' + icon('ticket', 18) + ' Buy \u00b7 ' + p.price + ' OrangeTix</button>';
        }
        // A locked "Premium only" build button would repeat the buy one.
        var bb = p.buildAction === 'locked' && p.action === 'locked' ? '' : buildBtn(p);
        return '<article class="cs-card" data-part="' + p.id + '"><div class="cs-card-top"><div class="cs-part-icon cs-art-box">' + (function () {
                var list = ART_PAID[p.id] || [];
                var idx = Math.min(p.have, p.stages - 1);
                var file = list[idx];
                var st = premArt(file, p.have > idx ? 'owned' : 'locked', p.access);
                return artImg(file, st, (file ? artTitle(file) : p.name) + (st === 'owned' ? ' (collected)' : ' (locked, not collected yet)'), p.icon, 44);
            })() + '</div>' +
            '<div><h3>' + p.name + (p.access === 'premium' ? ' <span class="cs-tag cs-prem" data-cs-premium-tag="1">Premium</span>' : '') + '</h3><div class="cs-sub">' + sub + '</div></div></div>' + btn + bb + '</article>';
    }

    var v0signedIn = true;
    function lessonRow(l) {
        var right;
        if (!l.owned) right = '<span class="cs-dim">Finish ' + l.check + ', then pass the lesson check (4 of 5) to earn it.</span>' +
            (l.quiz ? '<button class="cs-btn cs-owned cs-small" type="button" data-cs-quiz="' + l.id + '">Take the check</button>'
                : (!v0signedIn ? '<span class="cs-dim">Sign in to take the check</span>' : ''));
        else if (l.action === 'built') right = '<div class="cs-btn cs-owned cs-small">' + icon('check', 16) + ' Built</div>';
        else if (l.action === 'soon') right = '<button class="cs-btn cs-locked cs-small" type="button" disabled aria-disabled="true" data-reason="not_build_open">Building opens later</button>';
        else if (l.action === 'build') right = '<button class="cs-btn cs-buy cs-small" type="button" data-cs-build="' + l.id + '">Build</button>';
        else right = '<button class="cs-btn cs-locked cs-small" type="button" disabled aria-disabled="true">' + icon('lock', 16) + ' Premium only</button>';
        return '<div class="cs-row" data-lesson="' + l.id + '"><div class="cs-part-icon cs-sm cs-art-box">' + artImg(ART_LESSON[l.id], l.owned ? 'owned' : 'lesson', l.name + (l.owned ? ' (earned)' : ' (not earned yet, earned from lessons)'), 'book', 36) + '</div>' +
            '<div class="cs-row-name">' + l.name + (l.owned ? '<span class="cs-tag" data-earned="1">Owned, earned from lessons</span>' : '') + (CONFIG.LESSON_PART_DESC[l.id] ? '<div class="cs-desc" data-cs-desc="' + l.id + '">' + CONFIG.LESSON_PART_DESC[l.id] + '</div>' : '') + '</div>' + right + '</div>';
    }

    function renderHtml(v) {
        v0signedIn = v.signedIn !== false;
        var h = '<div class="bq-cshop">';
        if (!v.open && v.held) h += '<div class="cs-banner" data-cs-closed="1" data-cs-held="1" role="status">Opening soon.</div>';
        else if (!v.open) h += '<div class="cs-banner" data-cs-closed="1" role="status">Start collecting parts Jan 3, 2027. Building opens later.</div>';
        else if (!v.buildOpen) h += '<div class="cs-banner" data-cs-build-closed="1" role="status">Building opens later.</div>';
        h += '<section class="cs-panel cs-progress" aria-label="Citadel progress"><div class="cs-prow"><div class="cs-plabel">' + v.progressLabel + '</div>' +
            '<div class="cs-meta">' + (v.signedIn
                ? fmt(v.balance) + ' OrangeTix \u00b7 ' + v.spent + ' / ' + v.cap + ' used this week'
                : 'Sign in to buy parts') + '</div></div>' +
            '<div class="cs-track" role="progressbar" aria-valuemin="0" aria-valuemax="' + TOTAL_STAGES + '" aria-valuenow="' + v.progressCount + '" aria-label="' + (v.progressByCollected ? 'Citadel parts collected' : 'Citadel parts built') + '" aria-valuetext="' + v.progressLabel + '"><div class="cs-fill" style="width:' + v.pct + '%"></div></div>';
        if (v.waiting > 0) h += '<p class="cs-note" data-cs-waiting="' + v.waiting + '">' + v.waiting + ' collected ' + (v.waiting === 1 ? 'part' : 'parts') + ' waiting to be built.</p>';
        if (v.premium || v.collected > 0) {
            h += '<div class="cs-breakdown">' + v.parts.map(function (p) { return '<div><b>' + p.name + '</b> ' + (v.progressByCollected ? p.have + ' / ' + p.stages + ' collected' : p.built + ' / ' + p.stages) + '</div>'; }).join('') + '</div>' +
                '<p class="cs-note">A full Citadel is 15 bought parts across five buildings, plus 5 from lessons. Parts are paid with OrangeTix you\u2019ve earned. Premium doesn\u2019t raise the weekly limit.</p>';
        }
        if (v.signedIn) {
            h += '<p class="cs-note" data-cs-remaining="' + v.remaining + '">' + (v.atCap
                ? 'You\u2019ve used this week\u2019s ' + v.cap + ' OrangeTix for parts. Buying opens again next week.'
                : v.remaining + ' OrangeTix left for parts this week.') + ' One part a week.</p>';
            if (v.tooNew) h += '<p class="cs-note">Parts buying opens when your account is ' + CONFIG.MIN_ACCOUNT_AGE_DAYS + ' days old.</p>';
            if (v.emailUnverified) h += '<p class="cs-note" data-cs-email="1">Verify your email to buy, build or earn Citadel parts.</p>';
        }
        if (v.lapsed && CONFIG.LAPSED_PARTS_MODE === 'keep_paused') h += '<p class="cs-note">Your parts are kept, and you can still build the parts you already bought. You can keep buying the parts marked for everyone; renew Premium to buy the parts marked Premium.</p>';
        h += '</section>';

        var premiumCta = '';
        if (v.showGetPremium && v.hasPremiumParts) {
            premiumCta = '<section class="cs-panel cs-cta" id="csGetPremium"><div class="cs-kicker">Premium</div>' +
                '<p class="cs-copy">Get Premium to ' + (v.buildOpen ? 'buy and build' : 'buy') + ' the parts marked Premium. Plans from $5 a month, $50 a year, or Founders\u2019 Lifetime for $150 (500 seats). Your other Premium perks start when you buy.</p>' +
                (v.referralWeek ? '<p class="cs-copy" data-cs-referral="1">Referral week: Premium can be bought here this week.</p>' : '') +
                '<button class="cs-btn cs-primary" type="button" data-cs-premium="1">' + icon('sparkles', 18) + ' Get Premium</button></section>';
        }

        h += '<div class="cs-head"><h2>Lesson parts</h2><span class="cs-hint">Earned from lessons, kept for good</span></div>' +
            '<section class="cs-panel cs-list">' + v.lessons.map(lessonRow).join('') +
            (v.lessons.some(function (l) { return l.access === 'premium'; }) && !v.premiumForParts ? '<p class="cs-note">Everyone earns all five lesson parts. Building the ones from Premium buildings needs Premium.</p>' : '') + '</section>';

        var all = allParts(v);
        _allParts = all;
        h += '<div class="cs-head"><h2>All 20 parts</h2><span class="cs-hint">15 bought with OrangeTix · 5 from lessons</span></div>' +
            '<section class="cs-panel"><div class="cs-tiles" data-cs-all-parts="' + all.length + '">' + all.map(artTile).join('') + '</div>' +
            '<p class="cs-note" data-cs-art-note="1">Part pictures are subject to change.</p></section>';
        var everyone = v.parts.filter(function (p) { return p.access === 'everyone'; });
        var premOnly = v.parts.filter(function (p) { return p.access !== 'everyone'; });
        // Draft label only before launch: once the shop is open (launchOpen true) it goes away.
        h += '<div class="cs-head"><h2>Parts shop</h2>' + (v.open ? '' : '<span class="cs-hint" data-cs-draft="1">Draft prices \u00b7 OrangeTix</span>') + '</div>';
        if (everyone.length) {
            h += '<div class="cs-head cs-subhead"><h3>For everyone</h3><span class="cs-hint">' + (v.buildOpen ? 'Any player can buy and build these' : 'Any player can collect these') + '</span></div>' +
                '<div class="cs-grid" data-cs-group="everyone">' + everyone.map(partCard).join('') + '</div>';
        }
        if (premOnly.length) {
            h += '<div class="cs-head cs-subhead"><h3>Premium parts</h3><span class="cs-hint">Paid Premium</span></div>' +
                '<div class="cs-grid" data-cs-group="premium">' + premOnly.map(partCard).join('') + '</div>' + premiumCta;
        }

        h += '<div class="cs-head"><h2>Parts inventory</h2><span class="cs-hint">Collected and built parts</span></div><section class="cs-panel cs-inv">';
        if (v.collected === 0) {
            h += '<div class="cs-empty"><strong>No parts yet</strong>When you buy a part with OrangeTix you\u2019ve earned, it will show up here.</div>';
        } else {
            h += '<div class="cs-list">' + v.parts.map(function (p) {
                var tag = p.toBuild > 0 ? '<span class="cs-tag" data-cs-unbuilt="' + p.toBuild + '">' + p.toBuild + ' collected, not built yet</span>' : '';
                return '<div class="cs-row" data-inv="' + p.id + '"><div class="cs-part-icon cs-sm cs-art-box">' + (function () {
                    var list = ART_PAID[p.id] || [];
                    var file = list[Math.max(0, Math.min(p.have, p.stages) - 1)];
                    return artImg(file, premArt(file, p.have > 0 ? 'owned' : 'locked', p.access), (file ? artTitle(file) : p.name), p.icon, 36);
                })() + '</div><div class="cs-row-name">' + p.name + tag + '</div>' +
                    '<div class="cs-count">' + p.have + ' / ' + p.stages + ' collected \u00b7 ' + p.built + ' built</div></div>';
            }).join('') + '</div>';
        }
        h += '</section>';
        if (CONFIG.COSMETICS_TAB) h += '<div class="cs-head"><h2>Cosmetics</h2><span class="cs-hint">Looks only</span></div><section class="cs-panel"><div class="cs-empty">Coming soon.</div></section>';
        h += '<div class="cs-head"><h2>Finished buildings</h2><span class="cs-hint" data-cs-preview-note="1">Preview, subject to change</span></div>' +
            '<section class="cs-panel cs-previews" data-cs-previews="6"><div class="cs-preview-grid">' + BUILDING_PREVIEWS.map(function (bp) {
                return '<figure class="cs-preview"><img src="/assets/citadel-parts/preview/' + bp[0] + '" loading="lazy" decoding="async" alt="Preview of the finished ' + bp[1] + ', subject to change"><figcaption>' + bp[1] + '</figcaption></figure>';
            }).join('') + '</div><p class="cs-note">Preview, subject to change.</p></section>';
        h += '<p class="cs-foot">Changing your Lightning address stays free and is not sold here. Citadel cosmetics are for looks only. There is no parts bonus for Premium.</p>' +
            '<p class="cs-foot" data-cs-battle="1">' + CONFIG.BATTLE_LINE + '</p></div>';
        return h;
    }

    var STYLE = [
        '@media (max-width:430px){.bq-cshop{padding-left:12px !important;padding-right:12px !important;box-sizing:border-box;}}',
        '.bq-cshop{--cs-surface:var(--bg-side,#0f172a);--cs-bg:var(--bg,#020617);--cs-dim:#94a3b8;--cs-accent:#F7931A;--cs-accent-fg:#1A1208;--cs-glow:rgba(247,147,26,0.30);--cs-ok:#22c55e;text-align:left;padding:4px 0 16px;max-width:100%;overflow-x:hidden;box-sizing:border-box;}',
        '[data-theme="light"] .bq-cshop{--cs-surface:#ffffff;--cs-bg:#f8fafc;--cs-dim:#475569;--cs-glow:rgba(194,65,12,0.18);--cs-ok:#15803d;}',
        '.bq-cshop .cs-icon{display:inline-block;flex-shrink:0;vertical-align:middle;}',
        '.bq-cshop .cs-banner{margin:0 0 16px;padding:12px 14px;border-radius:12px;border:1px solid var(--cs-accent);background:rgba(247,147,26,0.14);color:var(--heading);font-size:0.95rem;font-weight:800;line-height:1.35;text-align:center;box-sizing:border-box;}',
        '.bq-cshop .cs-subhead h3{font-size:0.95rem;margin:0;}',
        '.bq-cshop .cs-tag.cs-prem{background:rgba(247,147,26,0.18);border:1px solid var(--cs-accent);color:var(--heading);font-size:0.7rem;padding:1px 6px;border-radius:999px;margin-left:6px;vertical-align:middle;}',
        '.bq-cshop .cs-panel{background:var(--cs-surface);border:1px solid var(--border);border-radius:16px;padding:16px;margin-bottom:16px;min-width:0;max-width:100%;box-sizing:border-box;}',
        '.bq-cshop .cs-prow{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:10px;flex-wrap:wrap;}',
        '.bq-cshop .cs-plabel{font-size:1rem;font-weight:800;color:var(--heading);}',
        '.bq-cshop .cs-meta,.bq-cshop .cs-hint,.bq-cshop .cs-dim{font-size:0.75rem;font-weight:700;color:var(--cs-dim);}',
        '.bq-cshop .cs-progress{min-height:76px;}',
        '.bq-cshop .cs-preview-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;}',
        '.bq-cshop .cs-preview{margin:0;text-align:center;font-size:0.78rem;color:var(--text);}',
        '.bq-cshop .cs-preview img{width:100%;height:auto;display:block;border-radius:10px;}',
        '@media (min-width:901px){.bq-cshop .cs-preview-grid{grid-template-columns:repeat(3,1fr);}}',
        '.bq-cshop .cs-inv{min-height:132px;}',
        '.bq-cshop .cs-card{min-height:150px;}',
        '.bq-cshop .cs-track{position:relative;height:12px;background:var(--cs-bg);border-radius:99px;overflow:hidden;}',
        '.bq-cshop .cs-fill{position:absolute;left:0;top:0;bottom:0;background:var(--cs-accent);border-radius:99px;}',
        '.bq-cshop .cs-breakdown{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin-top:12px;font-size:0.75rem;color:var(--text);}',
        '.bq-cshop .cs-breakdown b{color:var(--heading);}',
        '.bq-cshop .cs-note,.bq-cshop .cs-foot{margin:10px 0 0;font-size:0.75rem;line-height:1.45;color:var(--cs-dim);}',
        '.bq-cshop .cs-kicker{font-size:0.75rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--cs-dim);margin-bottom:6px;}',
        '.bq-cshop .cs-copy{font-size:0.875rem;line-height:1.45;color:var(--text);margin:0 0 12px;}',
        '.bq-cshop .cs-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:8px 0 10px;flex-wrap:wrap;min-width:0;}',
        '.bq-cshop .cs-head h2{font-size:1.05rem;font-weight:800;color:var(--heading);margin:0;}',
        '.bq-cshop .cs-grid{display:grid;grid-template-columns:1fr;gap:10px;margin-bottom:18px;}',
        '@media (min-width:901px){.bq-cshop .cs-grid{grid-template-columns:1fr 1fr;}.bq-cshop .cs-breakdown{grid-template-columns:repeat(3,1fr);}}',
        '.bq-cshop .cs-card{background:var(--cs-surface);border:1px solid var(--border);border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px;min-width:0;max-width:100%;box-sizing:border-box;}',
        '.bq-cshop .cs-card-top{display:flex;align-items:flex-start;gap:10px;}',
        '.bq-cshop .cs-card h3{font-size:1rem;font-weight:800;color:var(--heading);margin:0;}',
        '.bq-cshop .cs-sub{font-size:0.75rem;color:var(--cs-dim);margin-top:2px;}',
        '.bq-cshop .cs-desc{font-size:0.78rem;font-weight:500;color:var(--cs-dim);margin-top:2px;line-height:1.35;}',
        '.bq-cshop .cs-part-icon{width:44px;height:44px;border-radius:12px;background:var(--cs-bg);border:1px solid var(--border);color:var(--cs-dim);display:flex;align-items:center;justify-content:center;flex-shrink:0;}',
        '.bq-cshop .cs-part-icon.cs-sm{width:36px;height:36px;border-radius:10px;}',
        '.bq-cshop .cs-art-box{position:relative;overflow:hidden;}',
        '.bq-cshop .cs-art{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;}',
        '.bq-cshop .cs-art-box .cs-art ~ .cs-icon,.bq-cshop .cs-art-box:has(.cs-art) > .cs-icon{display:none;}',
        '.bq-cshop .cs-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;}',
        '@media (min-width:901px){.bq-cshop .cs-tiles{grid-template-columns:repeat(5,minmax(0,1fr));}}',
        '.bq-cshop .cs-tile{display:flex;flex-direction:column;align-items:center;gap:4px;padding:6px 2px;min-height:44px;background:none;border:none;color:var(--text);font:inherit;cursor:pointer;min-width:0;}',
        '.bq-cshop .cs-tile-img{position:relative;overflow:hidden;width:64px;height:64px;}',
        '.bq-cshop .cs-tile-img:has(.cs-art) > .cs-icon{display:none;}',
        '.bq-cshop .cs-tile-name{font-size:0.68rem;font-weight:700;text-align:center;line-height:1.2;overflow-wrap:break-word;word-break:normal;}',
        '.cs-art-overlay{position:fixed;inset:0;z-index:10060;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;}',
        '.cs-art-box2{width:100%;max-width:420px;box-sizing:border-box;background:var(--bg-side,#111827);color:var(--text,#e5e7eb);border:1px solid var(--border,#374151);border-radius:16px;padding:14px;text-align:center;}',
        '.cs-art-big{position:relative;width:min(256px,70vw);height:min(256px,70vw);margin:8px auto;display:flex;align-items:center;justify-content:center;}',
        '.cs-art-big img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;}',
        '.cs-art-name{font-size:1.05rem;font-weight:800;margin:6px 0 2px;}',
        '.cs-art-note2{font-size:0.8rem;opacity:0.8;margin:2px 0;}',
        '.cs-art-close{min-height:44px;margin-top:10px;width:100%;border-radius:12px;border:none;font:inherit;font-weight:800;background:#f7931a;color:#111827;cursor:pointer;}',
        '.bq-cshop .cs-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;padding:10px 14px;border-radius:12px;font:inherit;font-weight:800;font-size:0.875rem;box-sizing:border-box;}',
        '.bq-cshop .cs-btn.cs-small{width:auto;flex-shrink:0;}',
        '.bq-cshop .cs-locked{background:var(--cs-bg);color:var(--text);border:1px solid var(--border);cursor:not-allowed;}',
        '.bq-cshop .cs-locked .cs-icon{color:var(--cs-dim);}',
        '.bq-cshop .cs-buy,.bq-cshop .cs-primary{background:var(--cs-accent);color:var(--cs-accent-fg);border:none;cursor:pointer;box-shadow:0 4px 16px var(--cs-glow);}',
        '.bq-cshop .cs-primary{border-radius:14px;font-size:1rem;}',
        '.bq-cshop .cs-owned{background:transparent;color:var(--text);border:1px solid var(--border);}',
        '.bq-cshop .cs-owned .cs-icon{color:var(--cs-ok);}',
        '.bq-cshop .cs-list{display:flex;flex-direction:column;gap:8px;}',
        '.bq-cshop .cs-row{display:flex;align-items:flex-start;flex-wrap:wrap;gap:8px 10px;min-height:44px;min-width:0;padding:8px 10px;background:var(--cs-bg);border:1px solid var(--border);border-radius:12px;box-sizing:border-box;}',
        '.bq-cshop .cs-row-name{flex:1 1 8rem;min-width:0;font-size:0.875rem;font-weight:800;color:var(--heading);overflow-wrap:anywhere;}',
        '.bq-cshop .cs-dim{flex:1 1 10rem;min-width:0;overflow-wrap:anywhere;}',
        '.bq-cshop .cs-tag{display:block;font-size:0.75rem;font-weight:700;color:var(--cs-dim);}',
        '.bq-cshop .cs-count{font-size:0.875rem;font-weight:800;color:var(--text);min-width:0;overflow-wrap:anywhere;}',
        '.bq-cshop .cs-empty{text-align:center;padding:20px 12px;color:var(--cs-dim);font-size:0.875rem;line-height:1.5;}',
        '.bq-cshop .cs-empty strong{display:block;color:var(--heading);font-size:1rem;margin-bottom:6px;}',
        '.bq-cshop .cs-link{background:none;border:none;padding:0 2px;min-height:44px;color:var(--text);font:inherit;font-weight:800;text-decoration:underline;cursor:pointer;}',
        '.cs-q-overlay{position:fixed;inset:0;z-index:10060;background:rgba(0,0,0,0.6);display:flex;align-items:flex-end;justify-content:center;}',
        '.cs-q-box{width:100%;max-width:520px;max-height:92vh;overflow-y:auto;box-sizing:border-box;background:var(--bg-side,#111827);color:var(--text,#e5e7eb);border:1px solid var(--border,#374151);border-radius:16px 16px 0 0;padding:12px 14px 18px;}',
        '@media (min-width:600px){.cs-q-overlay{align-items:center;}.cs-q-box{border-radius:16px;}}',
        '.cs-q-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
        '.cs-q-title{font-size:1.05rem;font-weight:800;color:var(--heading,#f9fafb);margin:0;min-width:0;overflow-wrap:anywhere;}',
        '.cs-q-close{min-width:44px;min-height:44px;border:1px solid var(--border,#374151);border-radius:12px;background:transparent;color:var(--text,#e5e7eb);font-size:1.4rem;line-height:1;cursor:pointer;flex-shrink:0;}',
        '.cs-q-body .cs-btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:44px;margin-top:12px;border-radius:12px;border:none;font:inherit;font-weight:800;background:#f7931a;color:#111827;cursor:pointer;}',
        '.cs-q-body .cs-btn:disabled{opacity:0.6;cursor:not-allowed;}',
        '.cs-q-msg{font-size:0.875rem;line-height:1.45;margin:10px 0 0;overflow-wrap:anywhere;}',
        '.cs-q-set{border:1px solid var(--border,#374151);border-radius:12px;margin:10px 0 0;padding:8px 10px;min-width:0;}',
        '.cs-q-legend{font-size:0.875rem;font-weight:800;padding:0 4px;overflow-wrap:anywhere;}',
        '.cs-q-opt{display:flex;align-items:center;gap:10px;min-height:44px;font-size:0.875rem;overflow-wrap:anywhere;cursor:pointer;}',
        '.cs-q-opt input{width:20px;height:20px;flex-shrink:0;margin:0;}'
    ].join('\n');

    function ensureStyle() {
        if (document.getElementById('bqCitadelShopStyle')) return;
        var s = document.createElement('style');
        s.id = 'bqCitadelShopStyle';
        s.textContent = STYLE;
        document.head.appendChild(s);
    }

    function user() { return (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null; }
    function toast(msg) { if (typeof showToast === 'function') showToast(msg); }
    function callable(name) {
        return (typeof firebase !== 'undefined' && firebase.functions) ? firebase.functions().httpsCallable(name) : null;
    }
    function reqId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }

    function applyStatus(d) {
        var cur = syncUid();
        var u = user();
        if (!d) return;
        // Shop state applies to signed-out visitors too. Only change what the
        // answer carries: buy, build and lesson replies do not repeat it.
        if (typeof d.open === 'boolean') shopOpen = d.open;
        if (typeof d.held === 'boolean') shopHeld = d.held;
        if (typeof d.buildOpen === 'boolean') buildOpen = d.buildOpen === true;
        if (typeof d.premiumAvailable === 'boolean') premiumAvailable = d.premiumAvailable === true;
        if (!u) return;
        if (d.signedOut === true && cur) return;
        u.citadel = u.citadel || {};
        if (d.stages) u.citadel.stages = d.stages;
        if (d.ownedStages) u.citadel.ownedStages = d.ownedStages;
        if (d.lessonParts) u.citadel.lessonParts = d.lessonParts;
        if (d.lessonBuilt) u.citadel.lessonBuilt = d.lessonBuilt;
        if (typeof d.weekSpent === 'number') u.citadel.weekSpent = d.weekSpent;
        if (typeof d.weekCap === 'number') u.citadel.weekCap = d.weekCap;
        if (typeof d.newTickets === 'number') u.orangeTickets = d.newTickets;
        // Premium starts from the saved user doc; the server's answer wins.
        if (typeof d.premiumActive === 'boolean') {
            u.premium = u.premium || {};
            u.premium.active = d.premiumActive;
        }
        if (d.flags) flags = { referralWeekPremiumBuy: d.flags.referralWeekPremiumBuy === true };
        if (d.access && typeof d.access === 'object') access = d.access;
        if (typeof d.premiumForParts === 'boolean') premiumForParts = d.premiumForParts;
        if (typeof d.emailVerified === 'boolean') emailVerifiedSrv = d.emailVerified;
    }

    function openPremium() {
        var src = flags.referralWeekPremiumBuy === true ? 'referral_week' : 'citadel';
        if (typeof window.bqOpenPremium === 'function') { window.bqOpenPremium({ source: src }); return; }
        window.location.href = '/?premium=buy';
    }

    // _root is a wrapper inside the Quest Hub body. When the player leaves the
    // tab the hub replaces it, so its click listener goes with it and any late
    // reply is dropped (isConnected check).
    var _root = null;
    function live() { return _root && _root.isConnected !== false; }
    function draw() {
        if (!live()) return;
        syncUid();
        _root.innerHTML = renderHtml(computeView(user() || {}, { signedIn: !!user() }));
    }

    function runAction(name, payload, btn) {
        if (_busy) return;
        var fn = callable(name);
        if (!fn) { toast('Shop unavailable, no connection'); return; }
        _busy = true;
        if (btn) btn.disabled = true;
        fn(payload).then(function (r) {
            _busy = false;
            var d = r && r.data;
            if (d && d.success) { applyStatus(d); if (typeof updateRankUI === 'function') updateRankUI(); }
            else toast((d && d.message) || 'Something went wrong');
            draw();
        }).catch(function (err) {
            _busy = false;
            toast((err && err.message) ? err.message : 'Something went wrong');
            if (btn) btn.disabled = false;
        });
    }

    // ---- Lesson check modal (server-graded; answers never sent to the client) ----
    // Safe DOM only: every server string goes in with textContent. Registers
    // with the shared sheet stack (popup-stack.js) so Esc and Back close it.
    var _quiz = null;
    function el(tag, cls, text) {
        var x = document.createElement(tag);
        if (cls) x.className = cls;
        if (text != null) x.textContent = String(text);
        return x;
    }
    function closeQuiz() {
        var q = _quiz;
        _quiz = null;
        if (q && q.overlay && q.overlay.parentNode) q.overlay.parentNode.removeChild(q.overlay);
        if (window.btcSheet && window.btcSheet.sync) window.btcSheet.sync();
    }
    function quizBody(text) {
        if (!_quiz) return null;
        var b = _quiz.body;
        while (b.firstChild) b.removeChild(b.firstChild);
        if (text) b.appendChild(el('p', 'cs-q-msg', text));
        return b;
    }
    // 'Try again at 3:45 PM' in the player's local time, with the date when it
    // is not today. Returns '' for a missing or past time.
    function retryText(retryAtMs, nowMs) {
        var ms = Number(retryAtMs);
        var now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (!isFinite(ms) || ms <= now) return '';
        var at = new Date(ms);
        var today = new Date(now);
        var time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        var sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
        if (sameDay) return 'Try again at ' + time + '.';
        return 'Try again at ' + time + ' on ' + at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + '.';
    }
    function quizResult(d, name) {
        var b = quizBody(null);
        if (!b) return;
        if (!d || !d.success) {
            b.appendChild(el('p', 'cs-q-msg', (d && d.message) || 'Something went wrong'));
            var retry = d && d.code === 'quiz_rate_limited' ? retryText(d.retryAtMs) : '';
            if (retry) {
                var rp = el('p', 'cs-q-msg cs-q-retry', retry);
                rp.setAttribute('data-cs-retry-at', String(Number(d.retryAtMs)));
                b.appendChild(rp);
            }
        } else {
            var msg = d.passed
                ? 'You got ' + d.score + ' of ' + d.total + '. ' + (d.granted ? name + ' is yours.' : 'You already have ' + name + '.')
                : 'You got ' + d.score + ' of ' + d.total + '. You need ' + d.passMark + '. You can try again in 10 minutes.';
            b.appendChild(el('p', 'cs-q-msg', msg));
            if (d.lessonParts) { applyStatus({ lessonParts: d.lessonParts }); draw(); }
        }
        var done = el('button', 'cs-btn cs-primary', 'Done');
        done.type = 'button';
        done.addEventListener('click', closeQuiz);
        b.appendChild(done);
    }
    function quizForm(d) {
        var b = quizBody(null);
        if (!b) return;
        var picks = [];
        var form = el('form', 'cs-q-form');
        (d.questions || []).forEach(function (item, qi) {
            var fs = el('fieldset', 'cs-q-set');
            fs.appendChild(el('legend', 'cs-q-legend', (qi + 1) + '. ' + item.q));
            (item.options || []).forEach(function (opt, oi) {
                var lab = el('label', 'cs-q-opt');
                var r = document.createElement('input');
                r.type = 'radio';
                r.name = 'csq' + qi;
                r.value = String(oi);
                r.addEventListener('change', function () { picks[qi] = oi; send.disabled = picks.filter(function (x) { return typeof x === 'number'; }).length !== d.questions.length; });
                lab.appendChild(r);
                lab.appendChild(el('span', null, opt));
                fs.appendChild(lab);
            });
            form.appendChild(fs);
        });
        var send = el('button', 'cs-btn cs-primary', 'Check my answers');
        send.type = 'submit';
        send.disabled = true;
        form.appendChild(send);
        form.addEventListener('submit', function (e) {
            if (e && e.preventDefault) e.preventDefault();
            var fn = callable(CALLABLES.quizSubmit);
            if (!fn || !_quiz) return;
            send.disabled = true;
            var name = d.partName || '';
            var overlay = _quiz.overlay;
            fn({ quizId: d.quizId, answers: picks.slice() }).then(function (r) {
                if (!_quiz || _quiz.overlay !== overlay) return;
                quizResult(r && r.data, name);
            }).catch(function (err) {
                if (!_quiz || _quiz.overlay !== overlay) return;
                quizResult({ success: false, message: err && err.message }, name);
            });
        });
        b.appendChild(el('p', 'cs-q-msg', 'Answer ' + d.total + ' questions. ' + d.passMark + ' right earns ' + (d.partName || 'the part') + '.'));
        b.appendChild(form);
    }
    function openQuiz(id) {
        var fn = callable(CALLABLES.quizIssue);
        if (!fn) { toast('Shop unavailable, no connection'); return; }
        if (_quiz) closeQuiz();
        ensureStyle();
        var overlay = el('div', 'cs-q-overlay');
        overlay.id = 'csQuizOverlay';
        overlay.setAttribute('data-btc-sheet', '1');
        var box = el('div', 'cs-q-box');
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', 'csQuizTitle');
        var head = el('div', 'cs-q-head');
        var h = el('h2', 'cs-q-title', 'Lesson check');
        h.id = 'csQuizTitle';
        var x = el('button', 'cs-q-close', '\u00d7');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        x.addEventListener('click', closeQuiz);
        head.appendChild(h);
        head.appendChild(x);
        var body = el('div', 'cs-q-body');
        box.appendChild(head);
        box.appendChild(body);
        overlay.appendChild(box);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) closeQuiz(); });
        document.body.appendChild(overlay);
        _quiz = { overlay: overlay, body: body };
        if (window.btcSheet) {
            if (window.btcSheet.setCloser) window.btcSheet.setCloser(overlay, closeQuiz);
            if (window.btcSheet.sync) window.btcSheet.sync();
        }
        quizBody('Loading\u2026');
        fn({ lessonPartId: id }).then(function (r) {
            var d = r && r.data;
            if (!_quiz || _quiz.overlay !== overlay) return;
            if (d && d.success) { h.textContent = d.partName ? 'Lesson check: ' + d.partName : 'Lesson check'; quizForm(d); }
            else quizResult(d, '');
        }).catch(function (err) {
            if (!_quiz || _quiz.overlay !== overlay) return;
            quizResult({ success: false, message: err && err.message }, '');
        });
    }

    // Detail view: the large (512) picture loads only when a part is opened.
    var _allParts = [];
    var _detail = null;
    function closeDetail() {
        if (_detail && _detail.parentNode) _detail.parentNode.removeChild(_detail);
        _detail = null;
        if (window.btcSheet && window.btcSheet.sync) window.btcSheet.sync();
    }
    function openDetail(i) {
        var x = _allParts[i];
        if (!x) return;
        closeDetail();
        ensureStyle();
        var ov = el('div', 'cs-art-overlay');
        ov.id = 'csArtOverlay';
        ov.setAttribute('data-btc-sheet', '1');
        var box = el('div', 'cs-art-box2');
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        var big = el('div', 'cs-art-big');
        var img = document.createElement('img');
        img.src = artSrc(x.file, x.state, 512);
        img.width = 512; img.height = 512;
        img.alt = x.name + ' (' + artStateText(x) + ')';
        img.decoding = 'async';
        big.appendChild(img);
        box.appendChild(big);
        box.appendChild(el('div', 'cs-art-name', x.name));
        box.appendChild(el('div', 'cs-art-note2', x.group + ' · ' + x.note));
        box.appendChild(el('div', 'cs-art-note2', 'Part pictures are subject to change.'));
        var c = el('button', 'cs-art-close', 'Close');
        c.type = 'button';
        c.addEventListener('click', closeDetail);
        box.appendChild(c);
        ov.appendChild(box);
        ov.addEventListener('click', function (e) { if (e.target === ov) closeDetail(); });
        document.body.appendChild(ov);
        _detail = ov;
        if (window.btcSheet) {
            if (window.btcSheet.setCloser) window.btcSheet.setCloser(ov, closeDetail);
            if (window.btcSheet.sync) window.btcSheet.sync();
        }
        try { c.focus(); } catch (e) { /* focus optional */ }
    }
    // A missing picture falls back to the icon placeholder.
    if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('error', function (e) {
            var t = e && e.target;
            if (t && t.tagName === 'IMG' && t.classList && t.classList.contains('cs-art') && t.parentNode) t.parentNode.removeChild(t);
        }, true);
    }

    function onClick(e) {
        var a = e.target && e.target.closest ? e.target.closest('[data-cs-art-open]') : null;
        if (a && live()) { openDetail(Number(a.getAttribute('data-cs-art-open'))); return; }
        var t = e.target && e.target.closest ? e.target.closest('[data-cs-premium],[data-cs-buy],[data-cs-build],[data-cs-build-part],[data-cs-quiz]') : null;
        if (!t || !live()) return;
        if (t.hasAttribute('data-cs-quiz')) { openQuiz(t.getAttribute('data-cs-quiz')); return; }
        if (t.hasAttribute('data-cs-premium')) { openPremium(); return; }
        // No Premium check here: the server decides per building and refuses
        // with its own message. Locked Premium parts have no buy button.
        if (t.hasAttribute('data-cs-buy')) {
            runAction(CALLABLES.buy, { partId: t.getAttribute('data-cs-buy'), stage: Number(t.getAttribute('data-stage')), requestId: reqId() }, t);
        } else if (t.hasAttribute('data-cs-build')) {
            runAction(CALLABLES.build, { lessonPartId: t.getAttribute('data-cs-build'), requestId: reqId() }, t);
        } else if (t.hasAttribute('data-cs-build-part')) {
            runAction(CALLABLES.build, { partId: t.getAttribute('data-cs-build-part'), stage: Number(t.getAttribute('data-stage')), requestId: reqId() }, t);
        }
    }

    // One server call per open. claimLessonParts only runs when the status
    // says a lesson grant is pending (rare, idempotent on the server).
    function refresh() {
        var u = user();
        var status = callable(CALLABLES.status);
        if (!status) return Promise.resolve();
        return status({}).then(function (r) {
            var d = r && r.data;
            applyStatus(d);
            draw();
        }).catch(function () {});
    }

    // Asks the server once whether the shop is open, without drawing anything.
    // quests.js calls this before it swaps the Citadel Spark view for the shop.
    var _status = null;
    // A failed status call (App Check not ready yet, network) is not "closed".
    // Retry a few times with a short delay; if it still fails, report failed so
    // the Citadel tab shows a Try again button instead of the old closed view.
    var PROBE_RETRY_MS = [800, 1600, 3200];
    function wait(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
    function probeOnce() {
        var status = callable(CALLABLES.status);
        if (!status) return Promise.reject(new Error('no callable'));
        return status({}).then(function (r) {
            var d = r && r.data;
            if (!d || d.success !== true) throw new Error('bad status');
            return d;
        });
    }
    function probeRun(attempt, pUid) {
        return probeOnce().then(function (d) {
            var cur = uidOf(user());
            if (cur === pUid) {
                applyStatus(d);
                _lastStatus = d;
                _lastStatusUid = d.signedOut === true ? '' : pUid;
                _statusUid = pUid;
            } else {
                _lastStatus = null;
                _lastStatusUid = null;
                _statusUid = null;
            }
            _status = { open: d.open === true, held: d.held === true, failed: false };
            return _status;
        }).catch(function () {
            if (attempt < PROBE_RETRY_MS.length) {
                return wait(PROBE_RETRY_MS[attempt]).then(function () { return probeRun(attempt + 1, pUid); });
            }
            _status = { open: false, held: false, failed: true };
            _statusUid = pUid;
            return _status;
        });
    }
    function probe(attempt) {
        var cur = syncUid();
        if (!attempt && _probing && _probingUid === cur) return _probing;
        var p = probeRun(attempt || 0, cur);
        if (!attempt) {
            _probing = p;
            _probingUid = cur;
            p.then(function () { if (_probing === p) { _probing = null; _probingUid = null; } },
                function () { if (_probing === p) { _probing = null; _probingUid = null; } });
        }
        return p;
    }
    // Clears a failed, closed/held, or stale-user answer so the next probe asks the server again.
    function resetProbe(force) {
        var cur = syncUid();
        if (force === true || (_status && (_status.failed || !_status.open)) || (_status && _statusUid !== cur)) {
            _status = null;
            _statusUid = null;
        }
    }
    var _lastStatus = null;

    function render(body, opt) {
        if (!body) return;
        var cur = syncUid();
        ensureStyle();
        var root = document.createElement('div');
        root.addEventListener('click', onClick);
        body.innerHTML = '';
        // From Jan 3 the Citadel Spark view stays above the parts shop, which is
        // its own section below it.
        if (opt && opt.keepContent && typeof _citadelSparkView === 'function') {
            var top = document.createElement('div');
            body.appendChild(top);
            try { _citadelSparkView(top); } catch (e) { /* spark view optional */ }
        }
        body.appendChild(root);
        _root = root;
        draw();
        if (_lastStatus && _lastStatusUid === cur && !(_lastStatus.signedOut === true && cur)) {
            var d = _lastStatus;
            _lastStatus = null;
            _lastStatusUid = null;
            applyStatus(d);
            draw();
            return Promise.resolve();
        }
        _lastStatus = null;
        _lastStatusUid = null;
        return refresh();
    }

    window.CitadelShop = {
        render: render,
        computeView: computeView,
        renderHtml: renderHtml,
        CONFIG: CONFIG,
        DEFAULT_FLAGS: DEFAULT_FLAGS,
        PARTS: PARTS,
        LESSON_PARTS: LESSON_PARTS,
        CALLABLES: CALLABLES,
        openPremium: openPremium,
        probe: probe,
        resetProbe: resetProbe,
        get status() { return _status; },
        openQuiz: openQuiz,
        closeQuiz: closeQuiz,
        retryText: retryText
    };
})();
