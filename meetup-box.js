// © 2024-2026 603BTC LLC. All rights reserved.
// meetup-box.js — Meetup-in-a-Box: Ready-made templates for organizers
// Injects into Meetup Builder section

(function() {
'use strict';

var TEMPLATES = [
    {
        emoji: '📘',
        title: 'Your First Meetup',
        desc: 'A 1-hour agenda for a first-time Alliance host running a meetup for people who are new to Bitcoin. Every block is timed, and one is marked as the one to skip if you run late, so Q&A never gets cut.',
        duration: '1 hour',
        level: 'Beginner · First-time host',
        color: '#22c55e',
        agenda: [
            { time: '0:00', mins: 5,  item: '👋 Welcome & Ground Rules (5 min)', detail: 'Say who you are and why you started hosting. Point out the Wi-Fi, restrooms, and that every question is welcome. Nobody needs to buy anything tonight.' },
            { time: '0:05', mins: 10, item: '🙋 Icebreaker Circle (10 min)', detail: 'Go around the room: name plus "What made you curious about Bitcoin?" Keep each answer to about 30 seconds. Write repeat questions down for Q&A.' },
            { time: '0:15', mins: 10, item: '📖 What is Bitcoin? (10 min)', detail: 'Plain basics: money on the internet that no company or government runs, only 21 million will ever exist, and it works 24/7. Use the One-Stop-Shop channel as your script.' },
            { time: '0:25', mins: 10, item: '💡 Why People Use It (10 min)', detail: 'One short story about inflation or a blocked payment, then why fixed supply matters. Use the Money and Problems of Money channels. Skip this one if you are running late.', skip: true },
            { time: '0:35', mins: 10, item: '📱 Live Demo: Your First Sats (10 min)', detail: 'Help everyone install a simple Lightning wallet and send 100 sats to each person from your phone. Seeing sats arrive is the moment that sticks.' },
            { time: '0:45', mins: 3,  item: '🛡️ Stay Safe (3 min)', detail: 'Three rules: never share a seed phrase, nobody legit asks you to send Bitcoin first, and start small.' },
            { time: '0:48', mins: 10, item: '❓ Open Q&A (10 min)', detail: 'Answer the questions you wrote down first. Common ones: Is it too late? Is it safe? What about scams? It is fine to say "I don\'t know, let\'s look it up together."' },
            { time: '0:58', mins: 2,  item: '📅 Wrap-Up & Next Date (2 min)', detail: 'Share the archive link and the date of the next meetup. Thank everyone and take a group photo (with consent).' },
        ],
        runningLate: 'Running late? Skip "Why People Use It" (0:25, 10 min). Drop one sentence of it into "What is Bitcoin?" and go straight to the live demo, so you still have the full 10 minutes for Q&A.',
        tips: '• First time hosting? Arrive 20 minutes early to set up\n• Keep it conversational, not a lecture\n• Have a sign with the Wi-Fi password\n• Pre-load a few thousand sats for the demo\n• Bring a portable phone charger\n• Share the archive link: btcedu.quest',
        channels: ['one-stop-shop', 'money', 'problems-of-money', 'use-cases']
    },
    {
        emoji: '⚡',
        title: 'Lightning Workshop',
        desc: 'Hands-on workshop where attendees set up Lightning wallets and send their first payments.',
        duration: '1.5 hours',
        level: 'Beginner-Intermediate',
        color: '#f7931a',
        agenda: [
            { time: '0:00', item: '👋 Welcome & Check-in', detail: 'Ask who has a Lightning wallet already. Split into groups: complete beginners vs. some experience.' },
            { time: '0:10', item: '⚡ What is Lightning? (15 min)', detail: 'Explain: Layer 2, instant payments, near-zero fees. Use the Lightning channel as your guide.' },
            { time: '0:25', item: '📱 Wallet Setup (20 min)', detail: 'Everyone downloads Wallet of Satoshi (easiest) or Phoenix (self-custodial). Walk through setup step by step.' },
            { time: '0:45', item: '💸 Send Sats! (15 min)', detail: 'Pair up. Person A creates an invoice, Person B pays it. Then swap. Everyone sends and receives.' },
            { time: '1:00', item: '🛒 Real Purchase Demo (10 min)', detail: 'Show how to pay at a Bitcoin-accepting business. Use Bitrefill to buy a gift card live.' },
            { time: '1:10', item: '🔑 Self-Custody Talk (10 min)', detail: 'Explain why Wallet of Satoshi is custodial. Introduce Phoenix, Zeus for self-custody. Plant the seed.' },
            { time: '1:20', item: '❓ Q&A + Resources', detail: 'Answer questions. Share btcedu.quest/#lightning for more learning.' },
        ],
        tips: '• Pre-fund 10,000 sats to distribute (costs ~$1)\n• Have QR codes printed for the archive Lightning channel\n• Some phones struggle with NFC — use QR codes\n• Celebrate first payments loudly!',
        channels: ['layer-2-lightning', 'self-custody', 'investment-strategy']
    },
    {
        emoji: '🔐',
        title: 'Self-Custody Workshop',
        desc: 'Teach attendees how to take control of their Bitcoin with proper wallet setup and seed phrase security.',
        duration: '1.5 hours',
        level: 'Intermediate',
        color: '#a855f7',
        agenda: [
            { time: '0:00', item: '⚠️ Why Self-Custody? (15 min)', detail: 'FTX collapse story. "Not your keys, not your coins." Show the list of exchange hacks.' },
            { time: '0:15', item: '📱 Software Wallet Setup (20 min)', detail: 'Walk through Blue Wallet or Blockstream Green setup. Generate seed phrase. Write it down on PAPER.' },
            { time: '0:35', item: '📝 Seed Phrase Security (15 min)', detail: 'NEVER digital photos. NEVER cloud storage. Metal backup options. Where to store it. Multi-location.' },
            { time: '0:50', item: '💸 Transfer from Exchange (15 min)', detail: 'Live demo: withdraw Bitcoin from an exchange to your own wallet. Show the transaction on mempool.space.' },
            { time: '1:05', item: '🔐 Hardware Wallets (15 min)', detail: 'Show a Coldcard or Trezor. Explain air-gapped signing. When to upgrade from software to hardware.' },
            { time: '1:20', item: '❓ Q&A + Next Steps', detail: 'Common fears: "What if I lose my seed phrase?" Multisig intro. Resources: btcedu.quest/#self-custody' },
        ],
        tips: '• Bring a Coldcard or Trezor to pass around\n• Have blank seed phrase cards printed\n• NEVER let anyone photograph their seed phrase\n• Emphasize: practice with small amounts first',
        channels: ['self-custody', 'cryptography', 'public_key_vs_private_key']
    },
    {
        emoji: '🌍',
        title: 'Bitcoin vs. The System',
        desc: 'Discussion-focused meetup about why Bitcoin exists: broken money, inflation, financial freedom.',
        duration: '1.5 hours',
        level: 'All Levels',
        color: '#ef4444',
        agenda: [
            { time: '0:00', item: '🍕 Social Time + Food (15 min)', detail: 'Let people arrive, grab drinks, chat. Put on some Bitcoin music from the archive.' },
            { time: '0:15', item: '📉 The Problem (20 min)', detail: 'Fiat money: inflation timeline, purchasing power loss, Cantillon Effect. Use Problems of Money channel.' },
            { time: '0:35', item: '🏛️ Real-World Examples (15 min)', detail: 'Lebanon, Argentina, Nigeria — people who NEED Bitcoin. Human rights angle.' },
            { time: '0:50', item: '₿ Bitcoin as the Fix (15 min)', detail: '21 million cap, no CEO, censorship-resistant. Use the Decentralized and Scarce channels.' },
            { time: '1:05', item: '💬 Open Discussion (20 min)', detail: 'Facilitate debate. Common objections: "government will ban it," "too volatile," "only for criminals."' },
            { time: '1:25', item: '📚 Resources + Next Meetup', detail: 'Share btcedu.quest. Encourage everyone to explore 3 channels before next meetup.' },
        ],
        tips: '• This format works great at bars/pubs\n• Print some stats on cards to pass around\n• Invite a local business owner who accepts Bitcoin\n• Record key insights (with consent) for your social media',
        channels: ['problems-of-money', 'decentralized', 'scarce', 'human_rights__social_justice_and_freedo']
    },
    {
        emoji: '⛏️',
        title: 'Mining & Energy Deep Dive',
        desc: 'Technical meetup exploring how Bitcoin mining works, energy usage facts, and home mining options.',
        duration: '1.5 hours',
        level: 'Intermediate-Advanced',
        color: '#3b82f6',
        agenda: [
            { time: '0:00', item: '⛏️ How Mining Actually Works (20 min)', detail: 'SHA-256 hashing, nonce guessing, difficulty adjustment. It is NOT "solving math problems." Use Mining channel.' },
            { time: '0:20', item: '⚡ Energy FUD Debunked (15 min)', detail: '50%+ renewable. Stranded energy. Methane capture. Grid stabilization. Use Energy channel.' },
            { time: '0:35', item: '🏠 Home Mining Options (20 min)', detail: 'Bitaxe (open source), Antminer S9 (cheap), S21 (modern). Costs, noise, heat, ROI expectations.' },
            { time: '0:55', item: '📊 Live Dashboard (10 min)', detail: 'Show mempool.space, hashrate charts, difficulty adjustments. Use the archive Bitcoin Dashboard.' },
            { time: '1:05', item: '🔧 Hardware Demo (15 min)', detail: 'If someone has a miner, bring it! Let people see/hear a real ASIC. Show a Bitaxe running.' },
            { time: '1:20', item: '❓ Q&A', detail: 'Common questions: "Is it profitable?" "Can I mine at home?" "What about noise?"' },
        ],
        tips: '• Bring a Bitaxe if possible — seeing a miner changes everything\n• Have mempool.space on a big screen\n• Calculate mining profitability live using whattomine.com\n• Mention pool options: Ocean, Braiins',
        channels: ['mining', 'energy', 'difficulty-adjustment', 'pow-vs-pos']
    }
];

function injectMeetupBox() {
    var mbSection = document.getElementById('meetupBuilderSection');
    if (!mbSection || document.getElementById('meetupBoxSection')) return;

    var section = document.createElement('div');
    section.id = 'meetupBoxSection';
    section.style.cssText = 'margin-top:30px;';

    var html = '<div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;">' +
        '<span style="font-size:1.3rem;">📦</span>' +
        '<div><div style="color:var(--heading);font-weight:800;font-size:1.05rem;">Meetup-in-a-Box</div>' +
        '<div style="color:var(--text-muted);font-size:0.78rem;">Ready-made agendas · Just pick a topic and go</div></div></div>';

    html += '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;">';
    TEMPLATES.forEach(function(t, i) {
        html += '<div onclick="showMeetupTemplate(' + i + ')" style="background:var(--card-bg);border:1px solid var(--border);border-radius:14px;padding:16px;cursor:pointer;transition:0.2s;" ' +
            'onmouseover="this.style.borderColor=\'' + t.color + '\';this.style.transform=\'translateY(-2px)\'" ' +
            'onmouseout="this.style.borderColor=\'var(--border)\';this.style.transform=\'none\'">' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">' +
                '<span style="font-size:1.3rem;">' + t.emoji + '</span>' +
                '<div style="flex:1;"><div style="color:var(--heading);font-weight:700;font-size:0.9rem;">' + t.title + '</div>' +
                '<div style="color:var(--text-faint);font-size:0.65rem;">' + t.duration + ' · ' + t.level + '</div></div>' +
            '</div>' +
            '<div style="color:var(--text-muted);font-size:0.78rem;line-height:1.4;">' + t.desc + '</div>' +
        '</div>';
    });
    html += '</div>';

    section.innerHTML = html;

    // Insert at the bottom (after Pro Tips)
    mbSection.appendChild(section);
}

window.showMeetupTemplate = function(idx) {
    var t = TEMPLATES[idx];
    if (!t) return;
    var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return s; };

    var overlay = document.createElement('div');
    overlay.id = 'meetupTemplateOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:100010;background:rgba(0,0,0,0.92);display:flex;align-items:flex-start;justify-content:center;padding:20px;overflow-y:auto;-webkit-overflow-scrolling:touch;';
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var html = '<div style="background:var(--bg-side,#1a1a2e);border:1px solid ' + t.color + ';border-radius:20px;max-width:580px;width:100%;margin:40px auto;padding:28px;">';

    // Header
    html += '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">' +
        '<div><div style="font-size:0.7rem;color:' + t.color + ';font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">MEETUP-IN-A-BOX</div>' +
        '<h2 style="color:var(--heading);font-size:1.3rem;margin:0;line-height:1.3;">' + t.emoji + ' ' + esc(t.title) + '</h2>' +
        '<div style="color:var(--text-faint);font-size:0.75rem;margin-top:4px;">' + t.duration + ' · ' + t.level + '</div></div>' +
        '<button onclick="document.getElementById(\'meetupTemplateOverlay\').remove()" style="background:none;border:none;color:var(--text-faint);font-size:1.3rem;cursor:pointer;padding:4px;">✕</button></div>';

    html += '<p style="color:var(--text-muted);font-size:0.85rem;line-height:1.5;margin-bottom:20px;">' + esc(t.desc) + '</p>';

    // Agenda
    html += '<div style="font-size:0.72rem;color:' + t.color + ';font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px;">📋 AGENDA</div>';
    t.agenda.forEach(function(a) {
        var skipTag = a.skip ? '<span class="mb-skip-tag" style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:rgba(245,158,11,0.15);border:1px solid rgba(245,158,11,0.5);color:#f59e0b;font-size:0.62rem;font-weight:800;letter-spacing:0.5px;vertical-align:middle;">SKIP IF LATE</span>' : '';
        html += '<div' + (a.skip ? ' data-skip-if-late="1"' : '') + ' style="display:flex;gap:10px;margin-bottom:10px;padding:10px 12px;background:var(--card-bg);border:1px ' + (a.skip ? 'dashed rgba(245,158,11,0.6)' : 'solid var(--border)') + ';border-radius:10px;">' +
            '<div style="color:' + t.color + ';font-weight:800;font-size:0.75rem;flex-shrink:0;min-width:35px;">' + a.time + '</div>' +
            '<div><div style="color:var(--heading);font-weight:700;font-size:0.85rem;">' + a.item + skipTag + '</div>' +
            '<div style="color:var(--text-muted);font-size:0.78rem;line-height:1.5;margin-top:2px;">' + a.detail + '</div></div></div>';
    });

    // Running late? One named activity to skip so Q&A keeps its time
    if (t.runningLate) {
        html += '<div class="mb-running-late" role="note" style="margin-top:4px;margin-bottom:6px;padding:12px 14px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.45);border-radius:12px;">' +
            '<div style="font-size:0.72rem;color:#f59e0b;font-weight:800;margin-bottom:4px;">⏰ RUNNING LATE?</div>' +
            '<div style="color:var(--text);font-size:0.82rem;line-height:1.5;">' + esc(t.runningLate.replace(/^Running late\?\s*/, '')) + '</div></div>';
    }

    // Tips
    if (t.tips) {
        html += '<div style="margin-top:16px;padding:14px;background:rgba(247,147,26,0.06);border:1px solid rgba(247,147,26,0.2);border-radius:12px;">' +
            '<div style="font-size:0.72rem;color:var(--accent);font-weight:700;margin-bottom:6px;">💡 HOST TIPS</div>' +
            '<div style="color:var(--text);font-size:0.82rem;line-height:1.7;white-space:pre-wrap;">' + esc(t.tips) + '</div></div>';
    }

    // Related channels
    if (t.channels && t.channels.length) {
        html += '<div style="margin-top:16px;"><div style="font-size:0.72rem;color:' + t.color + ';font-weight:700;margin-bottom:8px;">📖 ARCHIVE CHANNELS TO PREPARE</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px;">';
        t.channels.forEach(function(ch) {
            var chData = typeof CHANNELS !== 'undefined' && CHANNELS[ch] ? CHANNELS[ch] : null;
            var chName = chData ? chData.title : ch;
            html += '<button onclick="document.getElementById(\'meetupTemplateOverlay\').remove();goHome();setTimeout(function(){go(\'' + ch + '\')},300)" style="padding:5px 12px;background:var(--card-bg);border:1px solid var(--border);border-radius:8px;font-size:0.75rem;color:var(--text);cursor:pointer;font-family:inherit;transition:0.2s;" onmouseover="this.style.borderColor=\'var(--accent)\'" onmouseout="this.style.borderColor=\'var(--border)\'">' + esc(chName) + '</button>';
        });
        html += '</div></div>';
    }

    html += '<div style="display:flex;gap:8px;margin-top:16px;">' +
        '<button onclick="downloadMeetupTemplate(' + idx + ')" style="flex:1;padding:10px;background:linear-gradient(135deg,' + t.color + '22,' + t.color + '11);border:1px solid ' + t.color + ';border-radius:10px;color:' + t.color + ';cursor:pointer;font-family:inherit;font-weight:700;font-size:0.85rem;">⬇️ Download</button>' +
        '<button onclick="document.getElementById(\'meetupTemplateOverlay\').remove()" style="flex:1;padding:10px;background:none;border:1px solid var(--border);border-radius:10px;color:var(--text-faint);cursor:pointer;font-family:inherit;">Close</button>' +
    '</div>';
    html += '</div>';

    overlay.innerHTML = html;
    document.body.appendChild(overlay);
};

window.downloadMeetupTemplate = function(idx) {
    var t = TEMPLATES[idx];
    if (!t) return;

    var lines = [];
    lines.push('MEETUP-IN-A-BOX: ' + t.title);
    lines.push('Duration: ' + t.duration + '  |  Level: ' + t.level);
    lines.push('');
    lines.push(t.desc);
    lines.push('');
    lines.push('═══════════════════════════════════════');
    lines.push('AGENDA');
    lines.push('═══════════════════════════════════════');
    t.agenda.forEach(function(a) {
        // Strip emoji for clean text
        var item = a.item.replace(/[\u{1F300}-\u{1FAD6}\u{2600}-\u{27BF}]\s*/gu, '').trim();
        lines.push('');
        lines.push('[' + a.time + ']  ' + item + (a.skip ? '  (SKIP IF LATE)' : ''));
        lines.push('        ' + a.detail);
    });
    if (t.runningLate) {
        lines.push('');
        lines.push('>> ' + t.runningLate);
    }
    if (t.tips) {
        lines.push('');
        lines.push('═══════════════════════════════════════');
        lines.push('HOST TIPS');
        lines.push('═══════════════════════════════════════');
        lines.push(t.tips);
    }
    if (t.channels && t.channels.length) {
        lines.push('');
        lines.push('═══════════════════════════════════════');
        lines.push('STUDY CHANNELS');
        lines.push('═══════════════════════════════════════');
        t.channels.forEach(function(ch) {
            var chData = typeof CHANNELS !== 'undefined' && CHANNELS[ch] ? CHANNELS[ch] : null;
            var chName = chData ? chData.title : ch;
            lines.push('• ' + chName + '  →  https://bitcoineducation.quest/#' + ch);
        });
    }
    lines.push('');
    lines.push('───────────────────────────────────────');
    lines.push('Generated from Bitcoin Education Archive');
    lines.push('https://bitcoineducation.quest');

    var text = lines.join('\n');
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '') + '-meetup-template.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    if (typeof showToast === 'function') showToast('📦 Template downloaded!');
};

// Hook into meetup builder render
var _origRenderIRL2 = window.renderIRLSync;
if (_origRenderIRL2) {
    window.renderIRLSync = function(opts) {
        _origRenderIRL2(opts);
        setTimeout(function() {
            // Wait for meetup builder to inject first
            var tries = 0;
            var int = setInterval(function() {
                if (document.getElementById('meetupBuilderSection') || tries > 20) {
                    clearInterval(int);
                    if (document.getElementById('meetupBuilderSection')) injectMeetupBox();
                }
                tries++;
            }, 300);
        }, 500);
    };
}

console.log('[MEETUP BOX] Templates loaded — ' + TEMPLATES.length + ' ready-made agendas');
})();
