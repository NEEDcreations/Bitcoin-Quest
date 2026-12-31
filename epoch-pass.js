// © 2024-2026 603BTC LLC. All rights reserved.
// This code is proprietary. See LICENSE file. Do not copy or redistribute.
// =============================================
// Epoch Passes - Seasonal Rewards (Premium perk)
// Hidden before Season 1 starts (Jan 3, 2027 12:00 AM ET): this file does
// nothing before then, and the server (getEpochPass) also answers
// visible: false. Progress, tiers and claims all come from the server.
// Rewards are cosmetics and Embers only.
// Open with #epoch-pass, window.bqOpenEpochPass(), or the Apps menu tile.
// =============================================
(function () {
    'use strict';
    if (window._bqEpochPass) return;
    window._bqEpochPass = true;

    var SEASON1_START_MS = Date.UTC(2027, 0, 3, 5, 0, 0); // Jan 3, 2027 12:00 AM ET
    var TITLE = 'Epoch Passes - Seasonal Rewards';
    var STATUS_TEXT = {
        claimable: 'Claim', claimed: 'Claimed ✓', locked: 'Locked', premium_required: 'Premium',
        coming_soon: 'Coming soon', closed: 'Season over', sign_in: 'Sign in', embers_unavailable: 'Paid Premium only',
    };

    function started() { return Date.now() >= SEASON1_START_MS; }
    function call(name, data) {
        if (typeof firebase === 'undefined' || !firebase.functions) return Promise.reject(new Error('offline'));
        return firebase.functions().httpsCallable(name)(data || {}).then(function (r) { return r && r.data; });
    }
    function toast(m) { if (typeof showToast === 'function') showToast(m); }
    function el(tag, css, text) {
        var n = document.createElement(tag);
        if (css) n.style.cssText = css;
        if (text != null) n.textContent = text;
        return n;
    }
    function close() { var o = document.getElementById('bqEpochPassOverlay'); if (o) o.remove(); }

    function rewardCell(row, track, pass) {
        var r = row[track];
        var cell = el('div', 'flex:1;min-width:0;padding:8px;border-radius:10px;border:1px solid var(--border,#333);' + (track === 'premium' ? 'background:rgba(247,147,26,0.08);' : ''));
        if (!r) { cell.appendChild(el('div', 'color:var(--text-faint,#666);font-size:0.75rem;', '—')); return cell; }
        cell.appendChild(el('div', 'color:var(--text,#eee);font-size:0.8rem;font-weight:700;word-break:break-word;', (r.type === 'embers' ? '🔥 ' : '🎨 ') + r.name));
        var st = r.status;
        if (st === 'claimable') {
            var b = el('button', 'margin-top:6px;min-height:36px;padding:6px 12px;border:none;border-radius:8px;background:var(--accent,#f7931a);color:#fff;font-weight:800;cursor:pointer;font-family:inherit;', STATUS_TEXT.claimable);
            b.type = 'button';
            b.addEventListener('click', function () {
                b.disabled = true;
                call('claimEpochPassReward', { seasonId: pass.season.id, tier: row.tier, track: track })
                    .then(function (out) {
                        toast(out && out.reward && out.reward.type === 'embers' ? '🔥 +' + out.reward.amount + ' Embers' : '🎨 Unlocked: ' + (out && out.reward ? out.reward.name : 'reward'));
                        open();
                    })
                    .catch(function (e) { b.disabled = false; toast('⚠️ ' + ((e && e.message) || 'Could not claim')); });
            });
            cell.appendChild(b);
        } else {
            cell.appendChild(el('div', 'margin-top:6px;color:var(--text-faint,#888);font-size:0.72rem;', STATUS_TEXT[st] || st));
        }
        return cell;
    }

    function render(pass) {
        close();
        var o = el('div', 'position:fixed;inset:0;z-index:100003;background:var(--bg,#0a0a1a);overflow-y:auto;display:flex;justify-content:center;');
        o.id = 'bqEpochPassOverlay';
        o.setAttribute('role', 'dialog');
        o.setAttribute('aria-label', TITLE);
        var box = el('div', 'width:100%;max-width:640px;padding:16px;box-sizing:border-box;');
        var top = el('div', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;');
        top.appendChild(el('div', 'color:var(--heading,#fff);font-weight:900;font-size:1.05rem;', '🎟️ ' + TITLE));
        var x = el('button', 'min-height:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--border,#333);background:none;color:var(--text,#eee);cursor:pointer;font-family:inherit;', '✕ Close');
        x.type = 'button';
        x.addEventListener('click', close);
        top.appendChild(x);
        box.appendChild(top);
        var s = pass.season;
        var end = new Date(s.endMs - 1).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
        box.appendChild(el('div', 'color:var(--text-muted,#aaa);font-size:0.8rem;margin-bottom:8px;', s.name + ' · ends ' + end + (pass.preview ? ' · admin preview' : '')));
        var maxXp = s.tierCount * s.xpPerTier;
        var pct = Math.min(100, Math.round((pass.seasonXp / maxXp) * 100));
        box.appendChild(el('div', 'color:var(--text,#eee);font-size:0.85rem;font-weight:700;margin-bottom:4px;', 'Tier ' + pass.reachedTier + ' of ' + s.tierCount + ' · ' + pass.seasonXp.toLocaleString() + ' season XP'));
        var bar = el('div', 'height:10px;border-radius:6px;background:var(--border,#333);overflow:hidden;margin-bottom:6px;');
        bar.appendChild(el('div', 'height:100%;width:' + pct + '%;background:var(--accent,#f7931a);'));
        box.appendChild(bar);
        box.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.72rem;margin-bottom:12px;line-height:1.4;', 'Every ' + s.xpPerTier + ' XP you earn from normal play this season unlocks a tier. Rewards are cosmetics and Embers only.' + (pass.premium ? '' : ' Premium unlocks the Premium track.')));
        if (!pass.premium && typeof window.bqOpenPremium === 'function') {
            var up = el('button', 'min-height:44px;width:100%;margin-bottom:12px;border:1px solid var(--accent,#f7931a);border-radius:10px;background:none;color:var(--accent,#f7931a);font-weight:800;cursor:pointer;font-family:inherit;', 'Unlock the Premium track');
            up.type = 'button';
            up.addEventListener('click', function () { window.bqOpenPremium(); });
            box.appendChild(up);
        }
        var hdr = el('div', 'display:flex;gap:8px;font-size:0.7rem;color:var(--accent,#f7931a);font-weight:800;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;');
        hdr.appendChild(el('div', 'width:52px;', 'Tier'));
        hdr.appendChild(el('div', 'flex:1;', 'Free'));
        hdr.appendChild(el('div', 'flex:1;', 'Premium'));
        box.appendChild(hdr);
        pass.tiers.forEach(function (row) {
            var line = el('div', 'display:flex;gap:8px;align-items:stretch;margin-bottom:6px;' + (row.tier > pass.reachedTier ? 'opacity:0.6;' : ''));
            var t = el('div', 'width:52px;display:flex;flex-direction:column;justify-content:center;');
            t.appendChild(el('div', 'color:var(--heading,#fff);font-weight:900;', String(row.tier)));
            t.appendChild(el('div', 'color:var(--text-faint,#888);font-size:0.65rem;', row.xpNeeded.toLocaleString() + ' XP'));
            line.appendChild(t);
            line.appendChild(rewardCell(row, 'free', pass));
            line.appendChild(rewardCell(row, 'premium', pass));
            box.appendChild(line);
        });
        o.appendChild(box);
        document.body.appendChild(o);
    }

    function open() {
        var admin = false;
        try { admin = !!(window.currentUser && window.currentUser.isAdmin); } catch (e) { admin = false; }
        if (!started() && !admin) return;
        call('getEpochPass', { preview: !started() }).then(function (pass) {
            if (!pass || !pass.visible) { if (started()) toast('The Epoch Pass is not open yet.'); return; }
            render(pass);
        }).catch(function () { toast('⚠️ Could not load the Epoch Pass'); });
    }
    window.bqOpenEpochPass = open;

    // Before Jan 3 nothing below runs: no tile, no route.
    if (!started()) return;

    function addTile(menu) {
        if (!menu || menu.querySelector('[data-epoch-pass-tile]')) return;
        var b = el('button', 'min-height:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--accent,#f7931a);background:none;color:var(--text,#eee);font-weight:700;cursor:pointer;font-family:inherit;', '🎟️ Epoch Pass');
        b.type = 'button';
        b.setAttribute('data-epoch-pass-tile', '1');
        b.addEventListener('click', open);
        menu.appendChild(b);
    }
    function scanMenus() { addTile(document.getElementById('homeAppsMenu')); addTile(document.getElementById('appsMenu')); }
    function routeHash() { if (location.hash === '#epoch-pass') open(); }
    window.addEventListener('hashchange', routeHash);
    function boot() {
        scanMenus();
        routeHash();
        if (typeof MutationObserver === 'function') {
            new MutationObserver(function () { scanMenus(); }).observe(document.body, { childList: true });
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
