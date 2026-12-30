// Faction race end prizes (client). Display only: the winner, badges, and
// payouts are decided on the server. Reads faction_race_public/current.
(function () {
    'use strict';
    var NAMES = { cyber_hornets: ['🐝', 'Cyber Hornets', 'Hive Mind Champion'], honey_badgers: ['🦡', 'Honey Badgers', "Honey Badger Don't Care Champion"] };
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function fmt(n) { return Math.floor(Number(n) || 0).toLocaleString('en-US'); }

    function css() {
        if (document.getElementById('frpStyle')) return;
        var st = document.createElement('style');
        st.id = 'frpStyle';
        st.textContent =
            '#frpBanner{margin:10px auto;max-width:960px;padding:12px 14px;border-radius:14px;background:linear-gradient(135deg,#facc15,#eab308 45%,#f59e0b);color:#1a1300;font-weight:800;box-shadow:0 4px 18px rgba(234,179,8,.35);display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
            '#frpBanner .frpT{font-size:1rem;line-height:1.3;flex:1;min-width:200px}#frpBanner .frpS{font-size:.72rem;font-weight:600;opacity:.85}' +
            '.frp-gold{background:linear-gradient(160deg,rgba(250,204,21,.22),rgba(234,179,8,.08))!important;border:2px solid #eab308!important;box-shadow:0 0 18px rgba(234,179,8,.35)}' +
            '.frp-crown{display:block;font-size:.7rem;font-weight:900;color:#eab308;margin-bottom:4px;letter-spacing:.04em}';
        document.head.appendChild(st);
    }

    function paintBanner(d) {
        var old = document.getElementById('frpBanner');
        if (!d || !d.active || !NAMES[d.winner]) { if (old) old.remove(); return; }
        css();
        var w = NAMES[d.winner], l = NAMES[d.loser] || ['', '', ''];
        var html = '<span style="font-size:1.8rem">🏆</span><div class="frpT">' + w[0] + ' The ' + esc(w[1]) + ' won the race to 10,000!' +
            '<div class="frpS">Final score ' + fmt(d.finalTotals && d.finalTotals[d.winner]) + ' to ' + fmt(d.finalTotals && d.finalTotals[d.loser]) +
            '. ' + esc(l[1]) + ': first 1,000 points next race count 1.1x. ' + l[0] + '</div></div>';
        var host = document.getElementById('todayCard');
        if (!host || !host.parentNode) return;
        if (!old) { old = document.createElement('div'); old.id = 'frpBanner'; old.setAttribute('role', 'status'); host.parentNode.insertBefore(old, host); }
        old.innerHTML = html;
    }

    function paintScoreboard(d) {
        ['cyber_hornets', 'honey_badgers'].forEach(function (f) {
            var el = document.getElementById(f === 'cyber_hornets' ? 'sfScoreHornets' : 'sfScoreBadgers');
            var card = el && el.parentElement;
            if (!card) return;
            var crown = card.querySelector('.frp-crown');
            var won = !!(d && d.active && d.winner === f);
            card.classList.toggle('frp-gold', won);
            if (won && !crown) { crown = document.createElement('span'); crown.className = 'frp-crown'; crown.textContent = '👑 RACE CHAMPIONS'; card.insertBefore(crown, card.firstChild); }
            if (!won && crown) crown.remove();
        });
    }

    var last = null;
    window._frpPaint = function (d) { last = d; css(); paintBanner(d); paintScoreboard(d); };
    function listen() {
        if (typeof firebase === 'undefined' || !firebase.firestore) return setTimeout(listen, 1500);
        try {
            firebase.firestore().collection('faction_race_public').doc('current').onSnapshot(function (s) {
                window._frpPaint(s.exists ? s.data() : null);
            }, function () {});
        } catch (e) {}
        // The Favor tab re-renders its cards; repaint the gold state when it does.
        setInterval(function () { if (last) paintScoreboard(last); }, 2000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', listen); else listen();

    // ── Admin: payout breakdown + Approve & pay ──
    function call(name, data) { return firebase.functions().httpsCallable(name)(data || {}); }

    function monthName(k) {
        var M = ['January','February','March','April','May','June','July','August','September','October','November','December'];
        var p = String(k || '').split('-');
        return M[Number(p[1]) - 1] ? M[Number(p[1]) - 1] + ' ' + p[0] : '';
    }

    function potTable(title, pot, statusById, raceId, side, split) {
        split = split || {};
        var m1 = monthName(split.firstMonth) || 'the approval month';
        var m2 = monthName(split.secondMonth) || 'the next month';
        pot = pot || { recipients: [], excluded: [] };
        var h = '<div style="font-weight:800;margin:10px 0 4px;">' + esc(title) + ' · pot of sats ' + fmt(pot.pot) + ' · allocated ' + fmt(pot.satsTotal) +
            (pot.balanced ? ' ✅' : ' ⚠️ does not add up') + '</div>';
        if (pot.cappedUnspentSats > 0) {
            h += '<div style="font-size:.7rem;color:var(--text-muted);margin-bottom:4px">' + fmt(pot.cappedUnspentSats) + ' sats stay unspent: no share can be above the ' + fmt(pot.shareCapSats) + ' sats monthly budget.</div>';
        }
        h += '<div style="overflow-x:auto"><table style="width:100%;font-size:.72rem;border-collapse:collapse"><tr style="text-align:left;color:var(--text-muted)"><th>#</th><th>Player</th><th>uid</th><th>Contribution</th><th>Share</th><th>Sats</th><th>Part 1 (' + esc(m1) + ')</th><th>Part 2 (from ' + esc(m2.replace(/ \d{4}$/, '')) + ' 1)</th><th>Status</th></tr>';
        (pot.recipients || []).forEach(function (r, i) {
            var st = statusById && statusById['frace_' + raceId + '_' + side + '_' + r.uid];
            var capped = Math.min(Math.floor(Number(r.sats) || 0), 100000);
            // Shares under 200 sats are paid whole in part 1 (Rewards, Dec 23).
            var p2 = capped < 200 ? 0 : Math.floor(capped / 2), p1 = capped - p2;
            var label = !st ? '—' : (st.ok ? (st.claimStatus || st.status) : '❌ ' + esc(st.error || st.status));
            if (st && st.ok && st.installmentPlan && st.installmentPlan.legacySingle) label += ' · single payment (approved before the split)';
            else if (st && st.ok && st.installments) {
                p1 = st.installments[0].sats; p2 = st.installments[1].sats;
            }
            if (st && st.ok && st.secondClaimStatus) label += ' · part 2: ' + esc(st.secondClaimStatus);
            else if (st && st.ok && st.installmentPlan && !st.installmentPlan.legacySingle && !(st.installmentPlan.secondSats > 0)) label += ' · no part 2';
            h += '<tr style="border-top:1px solid var(--border)"><td>' + (i + 1) + '</td><td>' + esc(r.username) + '</td><td>' + esc(r.uidShort) + '</td><td>' + r.contribution + '</td><td>' + r.sharePct + '%</td><td>' + fmt(r.sats) + '</td><td>' + fmt(p1) + '</td><td>' + fmt(p2) + '</td><td>' + label + '</td></tr>';
        });
        var tot1 = 0, tot2 = 0;
        (pot.recipients || []).forEach(function (r) {
            var st = statusById && statusById['frace_' + raceId + '_' + side + '_' + r.uid];
            var c = Math.min(Math.floor(Number(r.sats) || 0), 100000);
            var b = c < 200 ? 0 : Math.floor(c / 2), a = c - b;
            if (st && st.ok && st.installmentPlan && st.installmentPlan.legacySingle) { a = Math.floor(Number(st.installmentPlan.shareSats) || c); b = 0; }
            else if (st && st.ok && st.installments) { a = st.installments[0].sats; b = st.installments[1].sats; }
            tot1 += a; tot2 += b;
        });
        h += '<tr style="border-top:2px solid var(--border);font-weight:800"><td></td><td>Total</td><td></td><td>' + pot.contributionTotal + '</td><td>100%</td><td>' + fmt(pot.satsTotal) + '</td><td>' + fmt(tot1) + '</td><td>' + fmt(tot2) + '</td><td></td></tr></table></div>';
        if ((pot.excluded || []).length) {
            h += '<details style="margin-top:4px;font-size:.7rem"><summary>Excluded (' + pot.excluded.length + ')</summary>';
            pot.excluded.forEach(function (x) { h += '<div>' + esc(x.username) + ' (' + esc(x.uidShort) + ') · ' + x.contribution + ' pts · ' + esc(x.reason) + '</div>'; });
            h += '</details>';
        }
        return h;
    }

    window.renderFactionPrizeAdmin = async function (container) {
        var el = typeof container === 'string' ? document.getElementById(container) : container;
        if (!el || window._isAdminClaim !== true) { if (el) el.innerHTML = ''; return; }
        el.innerHTML = '<div style="font-size:.8rem;color:var(--text-muted)">Loading faction race payouts…</div>';
        try {
            var d = (await call('adminFactionRaceBreakdown')).data || {};
            window._frpRenderAdmin(el, d);
        } catch (e) { el.textContent = 'Could not load faction race payouts.'; }
    };

    window._frpRenderAdmin = function (el, d) {
        var statusById = {};
        var payouts = d.payouts || {};
        Object.keys(payouts).forEach(function (k) { statusById[k] = payouts[k]; });
        var w = NAMES[d.winner] || ['', d.winner, ''];
        var h = '<div style="padding:12px;border:1px solid #eab308;border-radius:12px">' +
            '<div style="font-weight:900;color:#eab308">🏆 Faction race payouts · ' + esc(d.raceId) + '</div>' +
            '<div style="font-size:.72rem;color:var(--text-muted)">' + (d.dryRun ? 'Preview only: the race is still open. Assumes ' + esc(w[1]) + ' win.' : 'Winner: ' + w[0] + ' ' + esc(w[1]) + ' · status: ' + esc(d.payoutStatus)) + '</div>';
        var split = d.splitPreview || {};
        h += '<div style="font-size:.72rem;margin-top:6px">Paid in two parts: part 1 is claimable in ' + esc(monthName(split.firstMonth) || 'the month of approval') + ', part 2 from the 1st of ' + esc(monthName(split.secondMonth) || 'the next month') + ' (Eastern time). An odd sat goes to part 1. Shares under 200 sats are paid in one part.</div>';
        h += potTable('Winners', d.winners, statusById, d.raceId, 'winners', split);
        h += potTable('Losers top 10', d.losers, statusById, d.raceId, 'losers', split);
        if (!d.dryRun) {
            var anyFail = Object.keys(statusById).some(function (k) { return !statusById[k].ok; });
            // Approve & pay asks for a fresh authenticator code every time
            // (single-use admin step-up, Red Team #325, #486).
            h += '<button id="frpApprove" type="button" style="margin-top:10px;padding:10px 16px;border-radius:10px;border:none;background:#eab308;color:#1a1300;font-weight:900;cursor:pointer">' +
                (d.payoutStatus === 'awaiting_admin_approval' ? '✅ Approve &amp; pay' : (anyFail ? '🔁 Retry failed' : '✔ Approved')) + '</button>' +
                '<div id="frpApproveStatus" style="font-size:.7rem;color:var(--text-muted);margin-top:4px;min-height:14px"></div>' +
                '<div style="font-size:.66rem;color:var(--text-muted);margin-top:4px">Each player then claims each part to their own Lightning Address. Every sats safety check runs again at claim time.</div>';
        }
        h += '</div>';
        el.innerHTML = h;
        var btn = document.getElementById('frpApprove');
        if (btn) btn.onclick = function () {
            var status = document.getElementById('frpApproveStatus');
            function say(t) { if (status) status.textContent = t; }
            if (!confirm('Approve the pot of sats for ' + d.raceId + '?')) return;
            if (typeof window._showFreshStepUp !== 'function') { say('Two-factor is not ready. Refresh and try again.'); return; }
            btn.disabled = true; btn.textContent = 'Checking your sign-in…';
            // Never reuses a proof: each tap asks for a new fresh code.
            Promise.resolve(window._showFreshStepUp('adminApproveFactionPayout')).then(function (proof) {
                if (!proof) {
                    btn.disabled = false;
                    btn.textContent = '✅ Approve & pay';
                    say('Enter a fresh authenticator code to continue.');
                    return null;
                }
                btn.textContent = 'Approving…';
                return call('adminApproveFactionPayout', { raceId: d.raceId, confirm: 'APPROVE ' + d.raceId, freshProofId: proof }).then(function (res) {
                    res = (res && res.data) || {};
                    var msg = res.failed ? res.failed + ' failed. Tap Retry.' : 'Approved. Players can claim now.';
                    if (typeof showToast === 'function') showToast(msg);
                    return window.renderFactionPrizeAdmin(el);
                });
            }).catch(function (e) {
                btn.disabled = false;
                btn.textContent = '✅ Approve & pay';
                say((e && e.message) ? e.message : 'Approve failed.');
            });
        };
    };
})();

// ── Seasons: race label, Honey Badgers 1.1x head start, season declaration,
// and previous races history. Display only; the server decides everything.
(function () {
    'use strict';
    var NAMES = { cyber_hornets: ['🐝', 'Cyber Hornets', '#f7931a'], honey_badgers: ['🦡', 'Honey Badgers', '#a855f7'] };
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function fmt(n) { var x = Number(n) || 0; return (Math.round(x * 100) / 100).toLocaleString('en-US'); }
    function isFaction(f) { return f === 'cyber_hornets' || f === 'honey_badgers'; }
    function raceIdOf(t) { var id = String((t && t.raceId) || 'race1'); return /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : 'race1'; }
    function raceNum(id) { var m = /^race(\d{1,6})$/.exec(String(id || '')); return m ? Number(m[1]) : 0; }
    function nextRaceId(id) { var n = raceNum(id); return n ? 'race' + (n + 1) : 'race2'; }
    function targetOf(t) { var n = Math.floor(Number(t && t.raceTarget)); return n >= 100 && n <= 1000000 ? n : 10000; }

    // Same rule as functions/src/factionBalance.js headStartRemaining.
    function headStartRemaining(t, faction) {
        t = t || {};
        var hs = t.headStart;
        if (!hs || hs.faction !== faction || !isFaction(faction)) return 0;
        if (String(hs.afterRaceId || '') === raceIdOf(t)) return 0;
        var cap = Math.min(Number(hs.points) || 1000, 1000);
        var used = Number(t['headStartUsed_' + raceIdOf(t).replace(/[^A-Za-z0-9_-]/g, '_')]) || 0;
        return Math.max(0, cap - used);
    }

    function seasonFor(t, pub) {
        var cur = raceIdOf(t);
        var hs = t && t.headStart;
        var decided = !!(pub && pub.raceId === cur && isFaction(pub.winner)) || !!(hs && isFaction(hs.faction) && String(hs.afterRaceId || '') === cur);
        return { seasonId: decided ? nextRaceId(cur) : cur, currentRaceId: cur, betweenRaces: decided };
    }

    // History rows: stored history plus the latest finished race from the
    // public banner doc (race1 ended before the history doc existed).
    function historyRows(hist, pub) {
        var rows = [], seen = {};
        ((hist && hist.races) || []).forEach(function (r) {
            if (r && r.raceId && isFaction(r.winner) && !seen[r.raceId]) { seen[r.raceId] = true; rows.push(r); }
        });
        if (pub && pub.raceId && isFaction(pub.winner) && !seen[pub.raceId]) {
            rows.push({ raceId: pub.raceId, winner: pub.winner, loser: pub.loser, finalTotals: pub.finalTotals || {}, decidedAtMs: pub.decidedAtMs, target: 10000 });
        }
        rows.sort(function (a, b) { return raceNum(b.raceId) - raceNum(a.raceId); });
        return rows;
    }

    function historyHtml(rows) {
        var h = '<div style="border-top:1px solid var(--border);padding-top:10px;">' +
            '<div style="font-size:0.7rem;color:var(--text-faint);text-transform:uppercase;letter-spacing:1.2px;font-weight:800;margin-bottom:6px;">📜 Previous faction races</div>';
        if (!rows.length) return h + '<div style="font-size:0.74rem;color:var(--text-muted);">No finished races yet.</div></div>';
        rows.forEach(function (r) {
            var w = NAMES[r.winner] || ['', r.winner, ''];
            var ft = r.finalTotals || {};
            var when = Number(r.decidedAtMs) > 0 ? new Date(Number(r.decidedAtMs)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '';
            var n = raceNum(r.raceId);
            h += '<div class="sfHistRow" data-race="' + esc(r.raceId) + '" style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03);margin-bottom:4px;font-size:0.76rem;">' +
                '<span style="font-weight:800;color:var(--text);">' + (n ? 'Race ' + n : esc(r.raceId)) + (when ? ' · ' + esc(when) : '') + '</span>' +
                '<span style="color:var(--text);">🏆 ' + w[0] + ' <b style="color:' + w[2] + ';">' + esc(w[1]) + '</b> won · 🐝 ' + fmt(ft.cyber_hornets) + ' – 🦡 ' + fmt(ft.honey_badgers) + '</span>' +
                '</div>';
        });
        return h + '</div>';
    }

    function declareHtml(season, me, signedIn) {
        var n = raceNum(season.seasonId);
        var title = '<div style="font-size:0.78rem;font-weight:800;color:var(--heading);margin-bottom:6px;">⚔️ Declare your faction for ' + (n ? 'Race ' + n : esc(season.seasonId)) + '</div>';
        var box = '<div style="padding:10px 12px;background:rgba(255,255,255,0.03);border:1px solid var(--border);border-radius:10px;text-align:center;">';
        if (!signedIn) return box + title + '<div style="font-size:0.74rem;color:var(--text-muted);">Sign in to declare your faction for this season.</div></div>';
        var decl = me && me.factionSeason;
        if (decl && String(decl.raceId || '') === season.seasonId && isFaction(decl.faction)) {
            var d = NAMES[decl.faction];
            return box + title + '<div id="sfSeasonDeclared" style="font-size:0.78rem;font-weight:700;color:' + d[2] + ';">✅ Declared: ' + d[0] + ' ' + d[1] + '</div>' +
                '<div style="font-size:0.68rem;color:var(--text-muted);margin-top:3px;">Locked for this season. You can declare again next season.</div></div>';
        }
        var mine = me && isFaction(me.faction) ? me.faction : '';
        var h = box + title + '<div style="font-size:0.7rem;color:var(--text-muted);margin-bottom:8px;">' +
            (mine ? 'Stay with your faction or switch. You can declare once per season.' : 'Pick a faction for this season. You can declare once per season.') + '</div>' +
            '<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">';
        ['cyber_hornets', 'honey_badgers'].forEach(function (f) {
            var x = NAMES[f];
            var label = mine === f ? 'Stay: ' + x[1] : (mine ? 'Switch to ' + x[1] : x[1]);
            h += '<button type="button" class="sfSeasonBtn" data-faction="' + f + '" style="flex:1;min-width:140px;padding:10px 12px;border-radius:10px;border:2px solid ' + x[2] + ';background:transparent;color:' + x[2] + ';font-weight:800;font-size:0.8rem;cursor:pointer;font-family:inherit;">' + x[0] + ' ' + esc(label) + '</button>';
        });
        return h + '</div><div id="sfSeasonMsg" style="font-size:0.7rem;margin-top:6px;color:var(--text-muted);"></div></div>';
    }

    var state = { totals: null, pub: null, hist: null, me: null, busy: false };

    function paintBoosts() {
        var t = state.totals || {};
        ['cyber_hornets', 'honey_badgers'].forEach(function (f) {
            var card = document.getElementById(f === 'cyber_hornets' ? 'sfScoreHornets' : 'sfScoreBadgers');
            card = card && card.parentElement;
            if (!card) return;
            var id = 'sfHeadStart' + (f === 'cyber_hornets' ? 'Hornets' : 'Badgers');
            var el = document.getElementById(id);
            var left = headStartRemaining(t, f);
            if (left > 0) {
                if (!el) { el = document.createElement('div'); el.id = id; el.style.cssText = 'font-size:0.62rem;font-weight:800;color:#eab308;margin-top:4px;'; card.appendChild(el); }
                el.textContent = '⚡ Head start 1.1× · ' + fmt(left) + ' of first 1,000 pts left';
                el.style.display = 'block';
            } else if (el) { el.style.display = 'none'; }
        });
        var board = document.getElementById('factionScoreboard');
        if (board) {
            var lab = document.getElementById('sfRaceLabel');
            if (!lab) {
                lab = document.createElement('div');
                lab.id = 'sfRaceLabel';
                lab.style.cssText = 'font-size:0.72rem;color:var(--accent);font-weight:700;margin-bottom:2px;';
                var anchor = board.children[1];
                board.insertBefore(lab, anchor || null);
            }
            var s = seasonFor(t, state.pub);
            var n = raceNum(s.currentRaceId);
            lab.textContent = (n ? 'Race ' + n + ' · ' : '') + 'Race to ' + targetOf(t).toLocaleString('en-US') + ' points' +
                (s.betweenRaces ? ' · finished, Race ' + raceNum(s.seasonId) + ' starts soon' : '');
            if (anchorLabelHide(board)) { /* old static label hidden below */ }
        }
    }
    function anchorLabelHide(board) {
        var kids = board.children;
        for (var i = 0; i < kids.length; i++) {
            if (kids[i].id !== 'sfRaceLabel' && /^Race to 10,000 points$/.test((kids[i].textContent || '').trim())) kids[i].style.display = 'none';
        }
        return true;
    }

    function signedIn() {
        try { return !!(firebase.auth().currentUser && !firebase.auth().currentUser.isAnonymous); } catch (e) { return false; }
    }

    function paintDeclare() {
        var el = document.getElementById('sfSeasonDeclare');
        if (!el || !state.totals) return;
        var season = seasonFor(state.totals, state.pub);
        var html = declareHtml(season, state.me, signedIn());
        if (el.getAttribute('data-html') === html) return;
        el.setAttribute('data-html', html);
        el.innerHTML = html;
        var btns = el.querySelectorAll('.sfSeasonBtn');
        for (var i = 0; i < btns.length; i++) btns[i].onclick = function () { declare(this.getAttribute('data-faction'), season.seasonId); };
    }

    function declare(faction, seasonId) {
        if (state.busy || !isFaction(faction)) return;
        var name = NAMES[faction][1];
        if (typeof confirm === 'function' && !confirm('Declare ' + name + ' for this season? You can only declare once per season.')) return;
        state.busy = true;
        var msg = document.getElementById('sfSeasonMsg');
        if (msg) msg.textContent = 'Saving…';
        firebase.functions().httpsCallable('declareSeasonFaction')({ faction: faction, seasonId: seasonId }).then(function () {
            state.busy = false;
            if (state.me) { state.me.faction = faction; state.me.factionSeason = { raceId: seasonId, faction: faction }; }
            if (typeof currentUser !== 'undefined' && currentUser) currentUser.faction = faction;
            paintDeclare();
        }).catch(function (e) {
            state.busy = false;
            var m = document.getElementById('sfSeasonMsg');
            if (m) m.textContent = (e && e.message) || 'Could not save your declaration.';
        });
    }

    function paintHistory() {
        var el = document.getElementById('sfRaceHistory');
        if (!el) return;
        var html = historyHtml(historyRows(state.hist, state.pub));
        if (el.getAttribute('data-html') !== html) { el.setAttribute('data-html', html); el.innerHTML = html; }
    }

    function paintAll() { paintBoosts(); paintDeclare(); paintHistory(); }

    function loadMe() {
        if (!signedIn()) { state.me = null; paintDeclare(); return; }
        var uid = firebase.auth().currentUser.uid;
        firebase.firestore().collection('users').doc(uid).onSnapshot(function (s) {
            state.me = s.exists ? (s.data() || {}) : {};
            paintDeclare();
        }, function () {});
    }

    function listen() {
        if (typeof firebase === 'undefined' || !firebase.firestore) return setTimeout(listen, 1500);
        var fs = firebase.firestore();
        fs.collection('satoshiFavor').doc('factionTotals').onSnapshot(function (s) { state.totals = s.exists ? s.data() : {}; paintAll(); }, function () {});
        fs.collection('faction_race_public').doc('current').onSnapshot(function (s) { state.pub = s.exists ? s.data() : null; paintAll(); }, function () {});
        fs.collection('faction_race_public').doc('history').onSnapshot(function (s) { state.hist = s.exists ? s.data() : null; paintHistory(); }, function () {});
        if (firebase.auth) firebase.auth().onAuthStateChanged(function () { loadMe(); });
        // The Favor tab rebuilds its HTML; repaint into the new containers.
        setInterval(function () {
            var h = document.getElementById('sfRaceHistory');
            if (h && !h.getAttribute('data-html')) paintAll();
            else if (document.getElementById('factionScoreboard') && !document.getElementById('sfRaceLabel')) paintAll();
        }, 1500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', listen); else listen();

    window._sfSeason = { headStartRemaining: headStartRemaining, seasonFor: seasonFor, historyRows: historyRows, historyHtml: historyHtml, declareHtml: declareHtml, raceIdOf: raceIdOf, targetOf: targetOf };
})();
