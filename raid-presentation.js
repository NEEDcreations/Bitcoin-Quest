// Raid screen attack clips and the Nacho hit pop-up.
// Clips stay in the repo (raid-bosses/) until a later R2 upload.
// This file does not award tickets, change boss HP, or call Cloud Functions.
(function (root) {
    'use strict';

    var CLIPS = {
        'Cipher-Cracker': {
            webm: '/raid-bosses/cipher-cracker-attack.webm',
            mp4: '/raid-bosses/cipher-cracker-attack.mp4'
        }
    };
    var HIT_MS = 3200;
    var CHAT_IDS = {
        globalChatInput: 1,
        dmInput: 1,
        nachoModeInput: 1,
        nachoInput: 1,
        forumReplyInput: 1,
        articleReplyInput: 1
    };
    var hitState = { until: 0, node: null };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    function num(value) {
        var n = Number(value);
        return isFinite(n) ? n : NaN;
    }

    function bossStats(boss) {
        if (root && typeof root.raidBossStats === 'function') return root.raidBossStats(boss);
        if (typeof raidBossStats === 'function') return raidBossStats(boss);
        try {
            return require('./raid-hp.js').raidBossStats(boss);
        } catch (e) {
            return null;
        }
    }

    function readout(remaining, maxHp) {
        if (root && typeof root.raidHpReadout === 'function') return root.raidHpReadout(remaining, maxHp);
        if (typeof raidHpReadout === 'function') return raidHpReadout(remaining, maxHp);
        try {
            return require('./raid-hp.js').raidHpReadout(remaining, maxHp);
        } catch (e2) {
            return String(remaining) + '/' + String(maxHp) + ' HP';
        }
    }

    function raidBossClipFor(boss) {
        if (!boss || !boss.name || !CLIPS[boss.name]) return null;
        var clip = CLIPS[boss.name];
        if (!clip.webm || !clip.mp4) return null;
        return { webm: clip.webm, mp4: clip.mp4 };
    }

    function raidPrefersReducedMotion(matchMedia) {
        try {
            var mq = matchMedia;
            if (!mq && root && typeof root.matchMedia === 'function') mq = root.matchMedia.bind(root);
            if (typeof mq !== 'function') return false;
            var q = mq('(prefers-reduced-motion: reduce)');
            return !!(q && q.matches);
        } catch (e) {
            return false;
        }
    }

    function stillTag(poster, alt, frame) {
        if (!poster) return '';
        var style = frame
            ? 'width:100%;height:100%;object-fit:cover;display:block;'
            : 'width:140px;height:140px;border-radius:16px;object-fit:cover;border:2px solid rgba(139,92,246,0.4);margin-bottom:12px;box-shadow:0 0 20px rgba(139,92,246,0.3);';
        return '<img class="raid-boss-still" src="' + esc(poster) + '" alt="' + esc(alt) + '" style="' + style + '">';
    }

    // mount:false leaves the video without a src. The raid tab calls
    // raidMountAttackClips after it opens. Home cards never call that.
    function raidBossAttackHtml(boss, opts) {
        opts = opts || {};
        var poster = opts.poster || (boss && boss.image) || '';
        var alt = opts.alt || (boss && boss.name) || 'Raid Boss';
        var clip = raidBossClipFor(boss);
        var reduced = opts.reducedMotion != null ? !!opts.reducedMotion : raidPrefersReducedMotion(opts.matchMedia);
        if (!clip || reduced) return stillTag(poster, alt, false);
        var sources = '';
        if (opts.mount) {
            sources = '<source src="' + esc(clip.webm) + '" type="video/webm">' +
                '<source src="' + esc(clip.mp4) + '" type="video/mp4">';
        }
        return '<div class="raid-boss-attack" data-raid-clip="1" data-webm="' + esc(clip.webm) + '" data-mp4="' + esc(clip.mp4) + '" data-poster="' + esc(poster) + '" style="position:relative;width:min(260px,74vw);aspect-ratio:1;margin:0 auto 12px;border-radius:16px;overflow:hidden;border:2px solid rgba(139,92,246,0.4);box-shadow:0 0 20px rgba(139,92,246,0.3);">' +
            stillTag(poster, alt, true) +
            '<video class="raid-boss-attack-video" muted loop playsinline webkit-playsinline preload="none" poster="' + esc(poster) + '" aria-hidden="true" tabindex="-1" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;pointer-events:none;"' +
            (opts.mount ? '' : ' data-raid-src-pending="1"') + '>' + sources + '</video></div>';
    }

    function addSource(video, src, type) {
        var doc = video.ownerDocument || (root && root.document);
        if (!doc || !doc.createElement) return;
        var source = doc.createElement('source');
        source.src = src;
        if (source.setAttribute) {
            source.setAttribute('src', src);
            source.setAttribute('type', type);
        }
        source.type = type;
        video.appendChild(source);
    }

    function raidAttackClipFallback(video) {
        if (!video) return;
        if (video.setAttribute) video.setAttribute('data-raid-fallback', '1');
        if (video.removeAttribute) video.removeAttribute('src');
        if ('src' in video) video.src = '';
        if (video.style) video.style.display = 'none';
        var sources = video.querySelectorAll ? video.querySelectorAll('source') : [];
        for (var i = 0; i < sources.length; i++) {
            if (sources[i].removeAttribute) sources[i].removeAttribute('src');
            if ('src' in sources[i]) sources[i].src = '';
        }
        try { if (video.pause) video.pause(); } catch (e) {}
        var img = video.parentNode && video.parentNode.querySelector ? video.parentNode.querySelector('.raid-boss-still') : null;
        if (img && img.style) img.style.display = 'block';
    }

    function raidMountAttackClips(rootEl, opts) {
        opts = opts || {};
        if (!rootEl || !rootEl.querySelectorAll) return 0;
        var reduced = opts.reducedMotion != null ? !!opts.reducedMotion : raidPrefersReducedMotion(opts.matchMedia);
        var videos = rootEl.querySelectorAll('.raid-boss-attack-video');
        if (reduced) {
            for (var r = 0; r < videos.length; r++) raidAttackClipFallback(videos[r]);
            return 0;
        }
        var mounted = 0;
        var nodes = rootEl.querySelectorAll('[data-raid-clip="1"]');
        for (var i = 0; i < nodes.length; i++) {
            var video = nodes[i].querySelector ? nodes[i].querySelector('video') : null;
            if (!video || (video.getAttribute && video.getAttribute('data-raid-mounted') === '1')) continue;
            var webm = nodes[i].getAttribute ? (nodes[i].getAttribute('data-webm') || '') : '';
            var mp4 = nodes[i].getAttribute ? (nodes[i].getAttribute('data-mp4') || '') : '';
            if (!webm && !mp4) {
                raidAttackClipFallback(video);
                continue;
            }
            if (video.setAttribute) {
                video.setAttribute('data-raid-mounted', '1');
                video.removeAttribute('data-raid-src-pending');
            }
            if (webm) addSource(video, webm, 'video/webm');
            if (mp4) addSource(video, mp4, 'video/mp4');
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            if (video.setAttribute) video.setAttribute('playsinline', '');
            if (video.addEventListener) {
                video.addEventListener('playing', function () {
                    if (this.style) this.style.opacity = '1';
                });
                video.addEventListener('error', function () { raidAttackClipFallback(this); });
            }
            try {
                var play = video.play && video.play();
                if (play && play.catch) play.catch(function () {});
            } catch (e2) {}
            mounted++;
        }
        return mounted;
    }

    function classHas(el, name) {
        if (!el) return false;
        var cls = el.className || '';
        if (cls && typeof cls !== 'string' && cls.baseVal) cls = cls.baseVal;
        return String(cls).split(/\s+/).indexOf(name) !== -1;
    }

    function raidNachoHitBlockReason(state) {
        state = state || {};
        if (state.onboarding) return 'onboarding';
        if (state.terms) return 'terms';
        if (state.chatTyping) return 'chat';
        if (state.checkout) return 'checkout';
        return '';
    }

    function checkoutOn(doc, loc) {
        loc = loc || {};
        var path = String(loc.pathname || '');
        var hash = String(loc.hash || '');
        if (/\/(checkout|premium)(\.html)?(\/|$)/i.test(path)) return true;
        if (/^#\/?(checkout|premium|upgrade|billing)(\/|\?|$)/i.test(hash)) return true;
        if (doc && doc.body && (classHas(doc.body, 'checkout-open') || classHas(doc.body, 'bq-checkout'))) return true;
        var ids = ['checkout', 'checkoutModal', 'checkoutOverlay', 'premiumCheckout', 'stripeCheckout'];
        for (var i = 0; i < ids.length; i++) {
            var el = doc && doc.getElementById ? doc.getElementById(ids[i]) : null;
            if (!el || el.hidden) continue;
            if (el.style && el.style.display === 'none') continue;
            return true;
        }
        var frames = doc && doc.querySelectorAll ? doc.querySelectorAll('iframe') : [];
        for (var f = 0; f < frames.length; f++) {
            var src = frames[f].getAttribute ? (frames[f].getAttribute('src') || '') : (frames[f].src || '');
            if (/checkout\.stripe\.com|billing\.stripe\.com/i.test(String(src))) return true;
        }
        return false;
    }

    function raidNachoReadBlock(doc, storage, loc) {
        if (!doc || !doc.getElementById) return '';
        try {
            if (storage && storage.getItem && storage.getItem('btc_onboarding_active') === '1') return 'onboarding';
        } catch (e) {}
        // These overlays exist in the DOM only while that step is on screen.
        if (doc.getElementById('btcIntroOverlay') || doc.getElementById('onboardingOverlay') || doc.getElementById('nachoQuestOverlay')) {
            return 'onboarding';
        }
        var tos = doc.getElementById('tosModal');
        if (tos && (classHas(tos, 'open') || (tos.style && (tos.style.display === 'flex' || tos.style.display === 'block')))) {
            return 'terms';
        }
        var active = doc.activeElement;
        if (active && CHAT_IDS[active.id]) return 'chat';
        if (doc.body && classHas(doc.body, 'kb-open')) return 'chat';
        if (checkoutOn(doc, loc || (root && root.location) || {})) return 'checkout';
        return '';
    }

    // Before/after come from the live boss response: current is damage dealt
    // after this hit, damage is this hit, target is max HP. No stand-in numbers.
    function raidNachoHitHp(boss, result) {
        var res = result || {};
        var hit = num(res.damage);
        if (!(hit > 0)) return null;
        var target = num(res.target);
        if (!(target > 0) && boss) target = num(boss.target != null ? boss.target : boss.targetHP);
        var afterDamage = num(res.current);
        if (!isFinite(afterDamage) && boss) {
            var live = num(boss.current != null ? boss.current : boss.currentHP);
            if (isFinite(live)) afterDamage = live + hit;
        }
        if (!(target > 0) || !isFinite(afterDamage)) return null;
        var beforeDamage = afterDamage - hit;
        if (!isFinite(beforeDamage)) return null;
        var before = bossStats({ current: beforeDamage, target: target });
        var after = bossStats({ current: afterDamage, target: target });
        if (!before || !after || !before.hasMax || !after.hasMax) return null;
        return { before: before, after: after, hit: hit, target: target };
    }

    function ensureHitCss(doc) {
        if (!doc || !doc.getElementById || !doc.createElement || !doc.head) return;
        if (doc.getElementById('raidAttackCss')) return;
        var style = doc.createElement('style');
        style.id = 'raidAttackCss';
        style.textContent = '' +
            '@keyframes raidNachoLunge{0%{transform:translateX(0) rotate(-8deg)}38%{transform:translateX(34px) rotate(10deg)}62%{transform:translateX(8px) rotate(-2deg)}100%{transform:translateX(0) rotate(0)}}' +
            '@keyframes raidNachoBurstCore{0%,28%{transform:scale(.15);opacity:0}38%{transform:scale(1);opacity:1}62%{transform:scale(1.85);opacity:0}100%{opacity:0}}' +
            '@keyframes raidNachoBurstRing{0%,28%{transform:scale(.2);opacity:0}40%{opacity:.95}72%{transform:scale(3.4);opacity:0}100%{opacity:0}}' +
            '@keyframes raidNachoSpark{0%,26%{transform:translate(0,0) scale(.35);opacity:0}36%{opacity:1}68%{transform:translate(var(--dx),var(--dy)) scale(.7);opacity:0}100%{opacity:0}}' +
            '.raid-nacho-hit-nacho{animation:raidNachoLunge .9s ease-in-out 2;transform-origin:70% 70%;}' +
            '.raid-nacho-hit-boss-wrap{position:relative;width:72px;height:72px;flex-shrink:0;}' +
            '.raid-nacho-hit-burst{position:absolute;left:28%;top:48%;width:0;height:0;z-index:2;pointer-events:none;}' +
            '.raid-nacho-hit-burst-core,.raid-nacho-hit-burst-ring,.raid-nacho-hit-spark{position:absolute;left:0;top:0;border-radius:50%;pointer-events:none;}' +
            '.raid-nacho-hit-burst-core{width:18px;height:18px;margin:-9px 0 0 -9px;background:radial-gradient(circle,#fff 0%,#ffe08a 28%,#f7931a 62%,rgba(247,147,26,0) 72%);animation:raidNachoBurstCore .9s ease-out 2;}' +
            '.raid-nacho-hit-burst-ring{width:14px;height:14px;margin:-9px 0 0 -9px;border:2px solid rgba(255,196,70,.95);animation:raidNachoBurstRing .9s ease-out 2;}' +
            '.raid-nacho-hit-spark{width:10px;height:10px;margin:-5px 0 0 -5px;background:#ffb020;box-shadow:0 0 8px #f7931a;animation:raidNachoSpark .9s ease-out 2;}' +
            '.raid-nacho-hit-spark:nth-child(odd){background:#fff3c4;box-shadow:0 0 5px #ffd36a;}' +
            '.raid-nacho-hit.is-still .raid-nacho-hit-nacho,.raid-nacho-hit.is-still .raid-nacho-hit-fill,.raid-nacho-hit.is-still .raid-nacho-hit-burst{animation:none;transition:none;}' +
            '.raid-nacho-hit.is-still .raid-nacho-hit-burst{display:none;}' +
            '@media (prefers-reduced-motion: reduce){' +
            '.raid-boss-attack-video{display:none !important;}' +
            '.raid-nacho-hit-nacho,.raid-nacho-hit-fill,.raid-nacho-hit-burst-core,.raid-nacho-hit-burst-ring,.raid-nacho-hit-spark{animation:none !important;transition:none !important;}' +
            '.raid-nacho-hit-burst{display:none !important;}' +
            '}';
        doc.head.appendChild(style);
    }

    function raidNachoBurst(doc) {
        var burst = doc.createElement('span');
        burst.className = 'raid-nacho-hit-burst';
        if (burst.setAttribute) {
            burst.setAttribute('data-raid-burst', '1');
            burst.setAttribute('aria-hidden', 'true');
        }
        var core = doc.createElement('span');
        core.className = 'raid-nacho-hit-burst-core';
        var ring = doc.createElement('span');
        ring.className = 'raid-nacho-hit-burst-ring';
        burst.appendChild(core);
        burst.appendChild(ring);
        // Sparks leave the point where Nacho meets the boss portrait.
        var rays = [[-36, -22], [34, -30], [40, 8], [-16, 36], [12, 38], [-38, 8], [6, -38], [32, 28]];
        for (var i = 0; i < rays.length; i++) {
            var spark = doc.createElement('span');
            spark.className = 'raid-nacho-hit-spark';
            var dx = rays[i][0] + 'px';
            var dy = rays[i][1] + 'px';
            if (spark.style && spark.style.setProperty) {
                spark.style.setProperty('--dx', dx);
                spark.style.setProperty('--dy', dy);
            } else if (spark.style) {
                spark.style.cssText = '--dx:' + dx + ';--dy:' + dy + ';';
            }
            burst.appendChild(spark);
        }
        return burst;
    }

    function raidNachoHitReset() {
        hitState.until = 0;
        hitState.node = null;
    }

    function raidNachoOnDamage(input) {
        input = input || {};
        var now = typeof input.now === 'number' ? input.now : Date.now();
        if (now < hitState.until) return { shown: false, reason: 'throttle' };
        var doc = input.doc || (root && root.document) || null;
        var storage = input.storage;
        if (!storage && input.storage !== null && root && root.localStorage) storage = root.localStorage;
        var loc = input.location || null;
        var block = input.block != null ? String(input.block || '') : '';
        if (!block && input.state) block = raidNachoHitBlockReason(input.state);
        if (!block) block = raidNachoReadBlock(doc, storage, loc);
        if (block) return { shown: false, reason: block };
        var hp = raidNachoHitHp(input.boss, input.result);
        if (!hp) return { shown: false, reason: 'no-hp' };
        var reduced = input.reducedMotion != null ? !!input.reducedMotion : raidPrefersReducedMotion(input.matchMedia);
        if (!doc || !doc.body || !doc.createElement) return { shown: false, reason: 'no-dom', hp: hp };
        ensureHitCss(doc);
        var old = doc.getElementById('raidNachoHit');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        var node = doc.createElement('div');
        node.id = 'raidNachoHit';
        if (node.setAttribute) {
            node.setAttribute('role', 'status');
            node.setAttribute('aria-live', 'polite');
            node.setAttribute('data-hp-before', String(Math.round(hp.before.remaining)));
            node.setAttribute('data-hp-after', String(Math.round(hp.after.remaining)));
            node.setAttribute('data-hp-max', String(Math.round(hp.after.maxHp)));
            node.setAttribute('data-damage', String(hp.hit));
        }
        node.className = 'raid-nacho-hit' + (reduced ? ' is-still' : '');
        node.style.cssText = 'position:fixed;left:50%;bottom:max(24px,calc(env(safe-area-inset-bottom,0px) + 24px));transform:translateX(-50%);z-index:800000;width:min(360px,calc(100vw - 24px));pointer-events:none;background:rgba(15,23,42,0.94);border:1px solid rgba(247,147,26,0.45);border-radius:16px;padding:12px;box-shadow:0 12px 40px rgba(0,0,0,0.45);font-family:inherit;';
        var row = doc.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:8px;';
        var nacho = doc.createElement('img');
        nacho.className = 'raid-nacho-hit-nacho';
        nacho.alt = '';
        nacho.src = '/nacho-deer.svg';
        if (nacho.setAttribute) nacho.setAttribute('src', '/nacho-deer.svg');
        nacho.style.cssText = 'width:72px;height:72px;flex-shrink:0;';
        var bossImg = doc.createElement('img');
        bossImg.className = 'raid-nacho-hit-boss';
        bossImg.alt = '';
        var poster = input.poster || (input.boss && input.boss.image) || '';
        if (poster) {
            bossImg.src = poster;
            if (bossImg.setAttribute) bossImg.setAttribute('src', poster);
        }
        bossImg.style.cssText = 'width:72px;height:72px;border-radius:12px;object-fit:cover;border:1px solid rgba(139,92,246,0.45);display:block;';
        var bossWrap = doc.createElement('div');
        bossWrap.className = 'raid-nacho-hit-boss-wrap';
        bossWrap.appendChild(bossImg);
        if (!reduced) bossWrap.appendChild(raidNachoBurst(doc));
        row.appendChild(nacho);
        row.appendChild(bossWrap);
        var title = doc.createElement('div');
        title.style.cssText = 'font-size:0.78rem;font-weight:800;color:#f7931a;text-align:center;margin-bottom:6px;';
        title.textContent = 'Nacho hits ' + ((input.boss && input.boss.name) || 'the raid boss');
        var label = doc.createElement('div');
        label.className = 'raid-nacho-hit-label';
        label.style.cssText = 'font-size:0.72rem;font-weight:800;color:#e2e8f0;text-align:center;font-variant-numeric:tabular-nums;margin-bottom:6px;';
        label.textContent = readout(hp.before.remaining, hp.before.maxHp) + ' → ' + readout(hp.after.remaining, hp.after.maxHp);
        var track = doc.createElement('div');
        track.style.cssText = 'height:12px;background:rgba(100,100,100,0.18);border-radius:8px;overflow:hidden;border:1px solid rgba(34,197,94,0.35);';
        var fill = doc.createElement('div');
        fill.className = 'raid-nacho-hit-fill';
        if (fill.setAttribute) {
            fill.setAttribute('data-hp-fill', '1');
            fill.setAttribute('data-hp-before-pct', String(hp.before.hpPct));
            fill.setAttribute('data-hp-after-pct', String(hp.after.hpPct));
        }
        var startPct = reduced ? hp.after.hpPct : hp.before.hpPct;
        fill.style.cssText = 'height:100%;width:' + startPct + '%;background:linear-gradient(90deg,#22c55e,#4ade80);border-radius:8px;' + (reduced ? '' : 'transition:width 1.4s ease-out;');
        fill.style.width = startPct + '%';
        track.appendChild(fill);
        node.appendChild(row);
        node.appendChild(title);
        node.appendChild(label);
        node.appendChild(track);
        doc.body.appendChild(node);
        hitState.until = now + HIT_MS;
        hitState.node = node;
        if (!reduced) {
            var apply = function () { fill.style.width = hp.after.hpPct + '%'; };
            var raf = (doc.defaultView && doc.defaultView.requestAnimationFrame) || (root && root.requestAnimationFrame);
            if (typeof raf === 'function') raf(function () { raf(apply); });
            else apply();
        }
        var schedule = input.schedule || function (fn, ms) { return setTimeout(fn, ms); };
        schedule(function () {
            if (node.parentNode) node.parentNode.removeChild(node);
            if (hitState.node === node) {
                hitState.node = null;
                hitState.until = 0;
            }
        }, HIT_MS);
        return { shown: true, reason: '', hp: hp, reducedMotion: reduced, node: node };
    }

    var api = {
        CLIPS: CLIPS,
        HIT_MS: HIT_MS,
        raidBossClipFor: raidBossClipFor,
        raidPrefersReducedMotion: raidPrefersReducedMotion,
        raidBossAttackHtml: raidBossAttackHtml,
        raidMountAttackClips: raidMountAttackClips,
        raidAttackClipFallback: raidAttackClipFallback,
        raidNachoHitHp: raidNachoHitHp,
        raidNachoHitBlockReason: raidNachoHitBlockReason,
        raidNachoReadBlock: raidNachoReadBlock,
        raidNachoOnDamage: raidNachoOnDamage,
        raidNachoHitReset: raidNachoHitReset
    };

    if (root && root.document) {
        root.raidBossClipFor = raidBossClipFor;
        root.raidPrefersReducedMotion = raidPrefersReducedMotion;
        root.raidBossAttackHtml = raidBossAttackHtml;
        root.raidMountAttackClips = raidMountAttackClips;
        root.raidAttackClipFallback = raidAttackClipFallback;
        root.raidNachoHitHp = raidNachoHitHp;
        root.raidNachoHitBlockReason = raidNachoHitBlockReason;
        root.raidNachoReadBlock = raidNachoReadBlock;
        root.raidNachoOnDamage = raidNachoOnDamage;
        root.raidNachoHitReset = raidNachoHitReset;
        root.RAID_NACHO_HIT_MS = HIT_MS;
    }

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
