// © 2024-2026 603BTC LLC. All rights reserved.
// bitcoin-buddy.js — Bitcoin Buddy Matching System
// Connect users by experience level for 1-on-1 Bitcoin conversations

(function() {
'use strict';

var COLLECTION = 'buddy_pool';
var MATCH_COLLECTION = 'buddy_matches';

var BUDDY_KIDS_MSG = 'Find a Buddy is not available on Kids accounts.';

function buddyKidsAccount(user) {
    if (!user) return false;
    if (user.ageUnder18 === true) return true;
    if (window.bqKidsAccount && typeof window.bqKidsAccount.isKidsAccount === 'function') {
        return !!window.bqKidsAccount.isKidsAccount(user);
    }
    if (user.isMinor === true || user.under13 === true) return true;
    if (user.kids === true || user.isKids === true || user.kidsMode === true) return true;
    var band = String(user.ageBand || user.age_band || '').toLowerCase();
    if (band === 'under13' || band === 'minor' || band === 'child' || band === 'kids' || band === 'kid') return true;
    var label = String(user.accountType || user.planType || user.plan || user.role || user.mode || '').toLowerCase();
    return label === 'kids' || label === 'kid' || label === 'child' || label === 'family-child' || label === 'minor';
}

function buddyCurrentUser() {
    return (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null;
}

function buddyKidsBlocked() {
    return buddyKidsAccount(buddyCurrentUser());
}

function buddyKidsRefuse() {
    if (typeof showToast === 'function') showToast(BUDDY_KIDS_MSG);
}

window.showBuddyFinder = function() {
    var auth = typeof firebase !== 'undefined' ? firebase.auth() : null;
    if (!auth || !auth.currentUser || auth.currentUser.isAnonymous) {
        if (typeof showUsernamePrompt === 'function') showUsernamePrompt();
        else if (typeof showToast === 'function') showToast('🔒 Sign in to find a Bitcoin Buddy');
        return;
    }
    var uid = auth.currentUser.uid;
    var _db = firebase.firestore();

    function continueBuddyFinder() {
    // Check for existing match first
    _db.collection(MATCH_COLLECTION).where('user1.uid', '==', uid).limit(1).get().then(function(snap1) {
        if (!snap1.empty) { _showExistingMatch(snap1.docs[0], uid); return; }
        _db.collection(MATCH_COLLECTION).where('user2.uid', '==', uid).limit(1).get().then(function(snap2) {
            if (!snap2.empty) { _showExistingMatch(snap2.docs[0], uid); return; }
            // Also check if user is already in the pool waiting
            _db.collection(COLLECTION).where('uid', '==', uid).limit(1).get().then(function(poolSnap) {
                if (!poolSnap.empty) { _showWaitingInPool(poolSnap.docs[0]); return; }
                _showFreshBuddyForm();
            }).catch(function() { _showFreshBuddyForm(); });
        }).catch(function() { _showFreshBuddyForm(); });
    }).catch(function() { _showFreshBuddyForm(); });
    }

    if (buddyKidsBlocked()) {
        buddyKidsRefuse();
        return;
    }
    _db.collection('users').doc(uid).get().then(function(doc) {
        var profile = doc && doc.exists ? doc.data() : buddyCurrentUser();
        if (buddyKidsAccount(profile)) {
            buddyKidsRefuse();
            return;
        }
        continueBuddyFinder();
    }).catch(function() {
        if (buddyKidsBlocked()) {
            buddyKidsRefuse();
            return;
        }
        continueBuddyFinder();
    });
};

var BUDDY_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
function buddyIdOk(v) { return typeof v === 'string' && BUDDY_ID_RE.test(v); }
window._buddyIdOk = buddyIdOk;
function _buddyEsc(v) { return typeof escapeHtml === 'function' ? escapeHtml(String(v == null ? '' : v)) : String(v == null ? '' : v).replace(/[&<>"']/g, ''); }

function _showExistingMatch(matchDoc, myUid) {
    var m = matchDoc.data();
    var isUser1 = m.user1.uid === myUid;
    var me = isUser1 ? m.user1 : m.user2;
    var buddy = isUser1 ? m.user2 : m.user1;
    var matchedAt = m.matchedAt ? (m.matchedAt.toDate ? m.matchedAt.toDate() : new Date(m.matchedAt)) : null;
    var matchedStr = matchedAt ? matchedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'recently';

    var overlay = document.createElement('div');
    overlay.id = 'buddyFinderOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:260001;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;-webkit-overflow-scrolling:touch;';
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var html = '<div style="background:var(--bg-side,#1a1a2e);border:1px solid var(--accent);border-radius:20px;max-width:440px;width:100%;padding:28px;animation:fadeSlideIn 0.3s;">';
    html += '<div style="text-align:center;margin-bottom:20px;">' +
        '<div style="font-size:3rem;margin-bottom:8px;">🤝🦌</div>' +
        '<h2 style="color:var(--heading);font-size:1.2rem;margin:0 0 4px;">You Have a Buddy!</h2>' +
        '<p style="color:var(--text-muted);font-size:0.8rem;">Matched ' + matchedStr + '</p>' +
    '</div>';

    html += '<div style="padding:16px;background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.2);border-radius:14px;margin-bottom:16px;">';
    html += '<div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;">';
    html += '<div style="width:48px;height:48px;border-radius:50%;background:rgba(34,197,94,0.15);border:2px solid rgba(34,197,94,0.3);display:flex;align-items:center;justify-content:center;font-size:1.3rem;flex-shrink:0;">' + _buddyEsc(buddy.username ? String(buddy.username).charAt(0).toUpperCase() : '?') + '</div>';
    html += '<div><div style="font-weight:800;color:var(--heading);font-size:1rem;">@' + _buddyEsc(buddy.username || 'User') + '</div>';
    html += '<div style="font-size:0.75rem;color:var(--text-muted);">' + (buddy.goal === 'teach' ? '🎓 Teacher' : '📖 Learner') + ' · ' + _buddyEsc(String(buddy.level || 'beginner').charAt(0).toUpperCase() + String(buddy.level || 'beginner').slice(1)) + '</div></div>';
    html += '</div>';
    if (buddy.intro) html += '<div style="font-size:0.8rem;color:var(--text);font-style:italic;padding:8px 0;border-top:1px solid rgba(34,197,94,0.15);">"' + _buddyEsc(buddy.intro) + '"</div>';
    html += '</div>';

    html += '<div style="font-size:0.75rem;color:var(--text-muted);text-align:center;margin-bottom:16px;">Your role: ' + (me.goal === 'teach' ? '🎓 Teacher' : '📖 Learner') + '</div>';

    // Action buttons
    html += '<button data-buddy-action="message" style="width:100%;padding:14px;background:var(--accent);color:#fff;border:none;border-radius:12px;font-weight:800;font-size:0.95rem;cursor:pointer;font-family:inherit;margin-bottom:8px;">💬 Open Conversation</button>';
    html += '<button data-buddy-action="reroll" id="rerollBtn" style="width:100%;padding:12px;background:none;border:1px solid rgba(239,68,68,0.3);border-radius:12px;color:#ef4444;font-size:0.85rem;font-weight:700;cursor:pointer;font-family:inherit;margin-bottom:8px;">🔄 Find a New Buddy</button>';
    html += '<div style="text-align:center;font-size:0.65rem;color:var(--text-faint);margin-bottom:12px;">This will unmatch you and put you back in the pool</div>';
    html += '<button onclick="document.getElementById(\'buddyFinderOverlay\').remove()" style="width:100%;padding:8px;background:none;border:1px solid var(--border);border-radius:10px;color:var(--text-faint);font-size:0.8rem;cursor:pointer;font-family:inherit;">Close</button>';
    html += '</div>';

    overlay.innerHTML = html;
    var _buddyUid = String(buddy.uid || ''), _buddyName = String(buddy.username || 'User'), _matchId = String(matchDoc.id || '');
    overlay.addEventListener('click', function(ev) {
        var t = ev.target;
        var el = t && t.closest ? t.closest('[data-buddy-action]') : null;
        if (!el || !overlay.contains(el)) return;
        var act = el.getAttribute('data-buddy-action');
        if (act === 'message' && buddyIdOk(_buddyUid)) {
            overlay.remove();
            if (typeof openDM === 'function') openDM(_buddyUid, _buddyName);
        } else if (act === 'reroll' && buddyIdOk(_matchId)) {
            _rerollBuddy(_matchId);
        }
    });
    document.body.appendChild(overlay);
}

window._rerollBuddy = async function(matchDocId) {
    var btn = document.getElementById('rerollBtn');
    if (btn) { btn.disabled = true; btn.textContent = '🔄 Unmatching...'; }

    try {
        var _db = firebase.firestore();
        var auth = firebase.auth();
        var uid = auth.currentUser.uid;
        var username = (typeof currentUser !== 'undefined' && currentUser && currentUser.username) ? currentUser.username : 'Bitcoiner';

        // Get match data before deleting (so we know our preferences)
        var matchDoc = await _db.collection(MATCH_COLLECTION).doc(matchDocId).get();
        var matchData = matchDoc.exists ? matchDoc.data() : null;
        var me = matchData ? (matchData.user1.uid === uid ? matchData.user1 : matchData.user2) : null;
        var level = me ? me.level : 'beginner';
        var goal = me ? me.goal : 'learn';
        var intro = me ? (me.intro || '') : '';

        // Delete the match
        await _db.collection(MATCH_COLLECTION).doc(matchDocId).delete();

        // Close overlay and show fresh form with previous preferences
        document.getElementById('buddyFinderOverlay').remove();

        if (typeof showToast === 'function') showToast('🔄 Unmatched! Finding a new buddy...');

        // Re-open the finder with pre-filled preferences
        setTimeout(function() {
            _showFreshBuddyForm();
            // Pre-select previous choices after render
            setTimeout(function() {
                if (level) selectBuddyLevel(level);
                if (goal) selectBuddyGoal(goal);
                var introEl = document.getElementById('buddyIntro');
                if (introEl && intro) introEl.value = intro;
            }, 200);
        }, 300);
    } catch(e) {
        console.error('[BUDDY] Reroll failed:', e);
        if (btn) { btn.disabled = false; btn.textContent = '🔄 Find a New Buddy'; }
        if (typeof showToast === 'function') showToast('⚠️ Something went wrong. Try again.');
    }
};

function _showWaitingInPool(poolDoc) {
    var d = poolDoc.data();
    var overlay = document.createElement('div');
    overlay.id = 'buddyFinderOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:260001;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;-webkit-overflow-scrolling:touch;';
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var joinedStr = d.joinedAt ? (d.joinedAt.toDate ? d.joinedAt.toDate() : new Date(d.joinedAt)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'recently';

    var html = '<div style="background:var(--bg-side,#1a1a2e);border:1px solid var(--accent);border-radius:20px;max-width:440px;width:100%;padding:28px;animation:fadeSlideIn 0.3s;">';
    html += '<div style="text-align:center;margin-bottom:20px;">' +
        '<div style="font-size:3rem;margin-bottom:8px;">⏳🦌</div>' +
        '<h2 style="color:var(--heading);font-size:1.2rem;margin:0 0 4px;">Waiting for a Match</h2>' +
        '<p style="color:var(--text-muted);font-size:0.8rem;">In the pool since ' + joinedStr + '</p>' +
    '</div>';

    html += '<div style="padding:14px;background:rgba(247,147,26,0.08);border:1px solid rgba(247,147,26,0.2);border-radius:12px;margin-bottom:16px;text-align:center;">';
    html += '<div style="font-size:0.75rem;color:var(--accent);font-weight:700;">Your Profile</div>';
    html += '<div style="font-size:0.85rem;color:var(--text);margin-top:4px;">📊 ' + (d.level || 'beginner').charAt(0).toUpperCase() + (d.level || 'beginner').slice(1) + ' · ' + (d.goal === 'learn' ? '📖 Looking to learn' : '🎓 Looking to teach') + '</div>';
    if (d.intro) html += '<div style="font-size:0.8rem;color:var(--text-muted);margin-top:6px;font-style:italic;">"' + d.intro + '"</div>';
    html += '</div>';

    html += '<div style="font-size:0.8rem;color:var(--text-muted);text-align:center;margin-bottom:16px;line-height:1.5;">We\'ll pair you with a ' + (d.goal === 'learn' ? 'teacher' : 'learner') + ' when one joins.<br>You\'ll get a DM when matched! 🧡</div>';

    html += '<button onclick="_leavePool(\'' + poolDoc.id + '\')" style="width:100%;padding:12px;background:none;border:1px solid rgba(239,68,68,0.3);border-radius:12px;color:#ef4444;font-size:0.85rem;font-weight:700;cursor:pointer;font-family:inherit;margin-bottom:8px;">🚪 Leave Pool</button>';
    html += '<button onclick="document.getElementById(\'buddyFinderOverlay\').remove()" style="width:100%;padding:8px;background:none;border:1px solid var(--border);border-radius:10px;color:var(--text-faint);font-size:0.8rem;cursor:pointer;font-family:inherit;">Close</button>';
    html += '</div>';

    overlay.innerHTML = html;
    document.body.appendChild(overlay);
}

window._leavePool = async function(poolDocId) {
    try {
        await firebase.firestore().collection(COLLECTION).doc(poolDocId).delete();
        document.getElementById('buddyFinderOverlay').remove();
        if (typeof showToast === 'function') showToast('👋 Left the buddy pool');
    } catch(e) {
        if (typeof showToast === 'function') showToast('⚠️ Something went wrong');
    }
};

function _showFreshBuddyForm() {
    var overlay = document.createElement('div');
    overlay.id = 'buddyFinderOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:260001;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;-webkit-overflow-scrolling:touch;';
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var username = (typeof currentUser !== 'undefined' && currentUser && currentUser.username) ? currentUser.username : 'Bitcoiner';

    var html = '<div style="background:var(--bg-side,#1a1a2e);border:1px solid var(--accent);border-radius:20px;max-width:440px;width:100%;padding:28px;animation:fadeSlideIn 0.3s;">';

    html += '<div style="text-align:center;margin-bottom:20px;">' +
        '<div style="font-size:3rem;margin-bottom:8px;">🤝🦌</div>' +
        '<h2 style="color:var(--heading);font-size:1.2rem;margin:0 0 4px;">Find a Bitcoin Buddy</h2>' +
        '<p style="color:var(--text-muted);font-size:0.8rem;">Get matched with another Bitcoiner for 1-on-1 conversation</p>' +
    '</div>';

    // Experience level
    html += '<div style="margin-bottom:16px;">' +
        '<label style="display:block;font-size:0.7rem;color:var(--text-faint);font-weight:700;margin-bottom:8px;text-transform:uppercase;">Your Experience Level</label>' +
        '<div style="display:flex;gap:8px;">' +
            _buddyBtn('beginner', '🌱', 'Beginner', 'New to Bitcoin') +
            _buddyBtn('intermediate', '📚', 'Intermediate', 'Know the basics') +
            _buddyBtn('advanced', '🧠', 'Advanced', 'Deep knowledge') +
        '</div></div>';

    // What they want
    html += '<div style="margin-bottom:16px;">' +
        '<label style="display:block;font-size:0.7rem;color:var(--text-faint);font-weight:700;margin-bottom:8px;text-transform:uppercase;">I Want To</label>' +
        '<div style="display:flex;gap:8px;">' +
            _buddyGoalBtn('learn', '📖', 'Learn', 'Find a mentor') +
            _buddyGoalBtn('teach', '🎓', 'Teach', 'Help someone') +
        '</div></div>';

    // Optional intro
    html += '<div style="margin-bottom:16px;">' +
        '<label style="display:block;font-size:0.7rem;color:var(--text-faint);font-weight:700;margin-bottom:4px;text-transform:uppercase;">Quick Intro (optional)</label>' +
        '<textarea id="buddyIntro" placeholder="What are you interested in learning/teaching about Bitcoin?" rows="2" maxlength="200" style="width:100%;padding:10px;background:rgba(255,255,255,0.05);border:1px solid var(--border);border-radius:10px;color:var(--text);outline:none;resize:none;font-family:inherit;font-size:0.85rem;box-sizing:border-box;"></textarea>' +
    '</div>';

    html += '<button onclick="submitBuddyRequest()" id="buddySubmitBtn" style="width:100%;padding:14px;background:var(--accent);color:#fff;border:none;border-radius:12px;font-weight:800;font-size:0.95rem;cursor:pointer;font-family:inherit;">🤝 Find My Buddy</button>';
    html += '<button onclick="document.getElementById(\'buddyFinderOverlay\').remove()" style="width:100%;margin-top:8px;padding:8px;background:none;border:1px solid var(--border);border-radius:10px;color:var(--text-faint);font-size:0.8rem;cursor:pointer;font-family:inherit;">Cancel</button>';

    html += '</div>';
    overlay.innerHTML = html;
    document.body.appendChild(overlay);

    // Default selections
    window._buddyLevel = 'beginner';
    window._buddyGoal = 'learn';
    setTimeout(function() {
        var lvl = document.querySelector('[data-buddy-level="beginner"]');
        var goal = document.querySelector('[data-buddy-goal="learn"]');
        if (lvl) lvl.style.borderColor = 'var(--accent)';
        if (goal) goal.style.borderColor = 'var(--accent)';
    }, 100);
};

function _buddyBtn(id, emoji, label, sub) {
    return '<button data-buddy-level="' + id + '" onclick="selectBuddyLevel(\'' + id + '\')" style="flex:1;padding:10px 8px;background:var(--card-bg);border:2px solid var(--border);border-radius:10px;cursor:pointer;font-family:inherit;text-align:center;transition:0.2s;touch-action:manipulation;">' +
        '<div style="font-size:1.2rem;">' + emoji + '</div>' +
        '<div style="color:var(--text);font-size:0.75rem;font-weight:700;">' + label + '</div>' +
        '<div style="color:var(--text-faint);font-size:0.6rem;">' + sub + '</div></button>';
}

function _buddyGoalBtn(id, emoji, label, sub) {
    return '<button data-buddy-goal="' + id + '" onclick="selectBuddyGoal(\'' + id + '\')" style="flex:1;padding:10px 8px;background:var(--card-bg);border:2px solid var(--border);border-radius:10px;cursor:pointer;font-family:inherit;text-align:center;transition:0.2s;touch-action:manipulation;">' +
        '<div style="font-size:1.2rem;">' + emoji + '</div>' +
        '<div style="color:var(--text);font-size:0.75rem;font-weight:700;">' + label + '</div>' +
        '<div style="color:var(--text-faint);font-size:0.6rem;">' + sub + '</div></button>';
}

window.selectBuddyLevel = function(lvl) {
    window._buddyLevel = lvl;
    document.querySelectorAll('[data-buddy-level]').forEach(function(b) {
        b.style.borderColor = b.getAttribute('data-buddy-level') === lvl ? 'var(--accent)' : 'var(--border)';
    });
};

window.selectBuddyGoal = function(goal) {
    window._buddyGoal = goal;
    document.querySelectorAll('[data-buddy-goal]').forEach(function(b) {
        b.style.borderColor = b.getAttribute('data-buddy-goal') === goal ? 'var(--accent)' : 'var(--border)';
    });
};

window.submitBuddyRequest = async function() {
    var btn = document.getElementById('buddySubmitBtn');
    if (typeof firebase === 'undefined' || !firebase.auth || !firebase.firestore) {
        if (typeof showToast === 'function') showToast('⚠️ Still loading. Please try again in a moment.');
        return;
    }
    var _auth = firebase.auth();
    var _db = firebase.firestore();
    if (!_auth.currentUser) {
        if (typeof showToast === 'function') showToast('🔒 Please sign in first.');
        return;
    }

    btn.disabled = true;
    btn.textContent = '🔍 Searching for a match...';

    if (buddyKidsBlocked()) {
        btn.disabled = false;
        btn.textContent = '🤝 Find My Buddy';
        buddyKidsRefuse();
        return;
    }

    var uid = _auth.currentUser.uid;
    var username = (typeof currentUser !== 'undefined' && currentUser && currentUser.username) ? currentUser.username : 'Bitcoiner';
    var level = window._buddyLevel || 'beginner';
    var goal = window._buddyGoal || 'learn';
    var intro = (document.getElementById('buddyIntro') ? document.getElementById('buddyIntro').value.trim() : '').substring(0, 200);
    var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unknown';

    try {
        if (!firebase.functions) {
            throw new Error('functions unavailable');
        }
        var requestBuddyMatch = firebase.functions().httpsCallable('requestBuddyMatch');
        var matchResult = await requestBuddyMatch({
            level: level,
            goal: goal,
            intro: intro,
            tz: tz
        });
        var payload = matchResult && matchResult.data ? matchResult.data : {};
        var match = payload.status === 'matched' && payload.buddy ? { data: payload.buddy } : null;
        if (match && payload.me) {
            username = payload.me.username || username;
            level = payload.me.level || level;
            goal = payload.me.goal || goal;
            intro = payload.me.intro || intro;
        }

        if (match) {
            // Open DM with the matched user
            document.getElementById('buddyFinderOverlay').remove();

            if (typeof showToast === 'function') showToast('🤝 Bitcoin Buddy found! Opening conversation...');
            if (payload.created && typeof awardPoints === 'function') awardPoints(20, '🤝 Bitcoin Buddy match!');
            if (!payload.created) {
                if (typeof openDM === 'function') openDM(match.data.uid, match.data.username);
                return;
            }

            // Build Nacho's welcome message for the DM
            var learnerName = goal === 'learn' ? username : match.data.username;
            var teacherName = goal === 'teach' ? username : match.data.username;
            var learnerLevel = goal === 'learn' ? level : match.data.level;
            var learnerIntro = goal === 'learn' ? intro : (match.data.intro || '');
            var teacherIntro = goal === 'teach' ? intro : (match.data.intro || '');

            var icebreakers = [
                'What first got you interested in Bitcoin?',
                'What\'s the most mind-blowing thing you\'ve learned about Bitcoin so far?',
                'If you could explain Bitcoin to your parents in one sentence, what would you say?',
                'What Bitcoin topic are you most curious about right now?',
                'Have you ever orange-pilled someone? How did it go?'
            ];
            var icebreaker = icebreakers[Math.floor(Math.random() * icebreakers.length)];

            var nachoWelcome = '🎉 It\'s a match! Welcome to your Bitcoin Buddy conversation!\n\n' +
                '🎓 Teacher: @' + teacherName + '\n' +
                '📖 Learner: @' + learnerName + ' (' + learnerLevel + ')' +
                (learnerIntro ? '\n\n' + learnerName + ' wants to learn about: "' + learnerIntro + '"' : '') +
                (teacherIntro ? '\n' + teacherName + ' says: "' + teacherIntro + '"' : '') +
                '\n\nI\'m Nacho 🦌 — your Bitcoin education deer! Here\'s how this works:' +
                '\n\n• Ask ANY Bitcoin question and I\'ll answer it right away' +
                '\n• @' + teacherName + ' can jump in anytime to add real-world context, tips, and personal experience on top of my answers' +
                '\n• Between Nacho + a real teacher, you\'ve got the best of both worlds! 🧡' +
                '\n\n🧊 Icebreaker to get started: "' + icebreaker + '"';

            // Open DM and send Nacho's welcome message
            var convoId = _getBuddyConvoId(uid, match.data.uid);
            setTimeout(function() {
                _sendNachoBuddyMessage(convoId, uid, match.data.uid, username, match.data.username, nachoWelcome);
                setTimeout(function() {
                    if (typeof openDM === 'function') {
                        openDM(match.data.uid, match.data.username);
                    }
                }, 500);
            }, 300);

        } else if (payload.status === 'waiting') {
            // Show confirmation in the overlay itself
            var overlay = document.getElementById('buddyFinderOverlay');
            if (overlay) {
                var inner = overlay.querySelector('div > div') || overlay.firstElementChild;
                if (inner) {
                    inner.innerHTML =
                        '<div style="text-align:center;padding:20px;">' +
                            '<div style="font-size:3rem;margin-bottom:16px;">✅</div>' +
                            '<h2 style="color:var(--heading);font-size:1.2rem;margin:0 0 8px;">You\'re in the Buddy Pool!</h2>' +
                            '<p style="color:var(--text-muted);font-size:0.85rem;line-height:1.6;margin:0 0 16px;">' +
                                (goal === 'learn'
                                    ? 'We\'ll pair you with a teacher when one joins. You\'ll get a DM notification when matched!'
                                    : 'We\'ll pair you with a learner when one joins. You\'ll get a DM notification when matched!') +
                            '</p>' +
                            '<div style="padding:12px;background:rgba(34,197,94,0.1);border:1px solid rgba(34,197,94,0.2);border-radius:12px;margin-bottom:16px;">' +
                                '<div style="font-size:0.75rem;color:#22c55e;font-weight:700;">Your Profile</div>' +
                                '<div style="font-size:0.8rem;color:var(--text);margin-top:4px;">📊 ' + level.charAt(0).toUpperCase() + level.slice(1) + ' · ' + (goal === 'learn' ? '📖 Looking to learn' : '🎓 Looking to teach') + '</div>' +
                            '</div>' +
                            '<button onclick="document.getElementById(\'buddyFinderOverlay\').remove()" style="width:100%;padding:14px;background:var(--accent);color:#fff;border:none;border-radius:12px;font-weight:800;font-size:0.95rem;cursor:pointer;font-family:inherit;">👍 Got it!</button>' +
                        '</div>';
                }
            }
        } else {
            throw new Error('buddy match unavailable');
        }
    } catch(e) {
        console.error('[BUDDY]', e);
        btn.disabled = false;
        btn.textContent = '🤝 Find My Buddy';
        if (typeof showToast === 'function') showToast('⚠️ Something went wrong. Please try again.');
    }
};

// Inject Buddy button into Global Chat header
function injectBuddyButton() {
    var existing = document.getElementById('buddyBtn');
    if (buddyKidsBlocked()) {
        if (existing && existing.remove) existing.remove();
        return;
    }
    var chatHub = document.querySelector('#globalChatMessages');
    if (!chatHub) return;
    var parent = chatHub.parentElement;
    if (!parent || existing) return;

    // Find the chat header area
    var header = parent.querySelector('div[style*="border-bottom"]') || parent.firstElementChild;
    if (!header) return;

    var btn = document.createElement('button');
    btn.id = 'buddyBtn';
    btn.style.cssText = 'padding:5px 10px;background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.25);border-radius:8px;color:#22c55e;font-size:0.7rem;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap;touch-action:manipulation;transition:0.2s;';
    btn.textContent = '🤝 Find a Buddy';
    btn.onclick = function() { showBuddyFinder(); };

    header.appendChild(btn);
    placeBuddyButton(btn);
}

// Desktop: the pinned message banner is a one-line flex row, so a button in that
// row sits on the pinned text. On wide screens keep the button inside the sticky
// banner but wrap it onto its own row under the text. Phones keep the button in
// the banner row, unchanged.
function placeBuddyButton(btn) {
    btn = btn || document.getElementById('buddyBtn');
    if (!btn) return;
    var banner = document.getElementById('chatPinnedBanner');
    if (banner && btn.parentNode !== banner) banner.appendChild(btn);
    var wide = (window.innerWidth || 0) > 900;
    if (wide && banner) {
        banner.style.flexWrap = 'wrap';
        btn.style.flex = '0 0 auto';
        btn.style.order = '6';
        btn.style.marginLeft = 'auto';
        btn.style.marginTop = '4px';
        var br = document.getElementById('buddyBtnBreak');
        if (!br) {
            br = document.createElement('span');
            br.id = 'buddyBtnBreak';
            br.setAttribute('aria-hidden', 'true');
        }
        br.style.cssText = 'flex-basis:100%;width:0;height:0;order:5;';
        if (br.parentNode !== banner || br.nextElementSibling !== btn) banner.insertBefore(br, btn);
        return;
    }
    if (banner) banner.style.flexWrap = '';
    btn.style.flex = '';
    btn.style.marginLeft = '';
    btn.style.order = '';
    btn.style.marginTop = '';
    var oldBr = document.getElementById('buddyBtnBreak');
    if (oldBr && oldBr.remove) oldBr.remove();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', function() { placeBuddyButton(); });
}
if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    var _buddyBtnPlaceQueued = false;
    var _buddyBtnObserver = new MutationObserver(function() {
        if (_buddyBtnPlaceQueued || !document.getElementById('buddyBtn')) return;
        _buddyBtnPlaceQueued = true;
        setTimeout(function() { _buddyBtnPlaceQueued = false; placeBuddyButton(); }, 0);
    });
    var _buddyBtnObserve = function() {
        var host = document.getElementById('globalChatMessages');
        if (host) _buddyBtnObserver.observe(host, { childList: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _buddyBtnObserve);
    else _buddyBtnObserve();
}

// Also add to settings/profile
var _origRenderChat2 = window.renderChatHub;
if (_origRenderChat2) {
    window.renderChatHub = function(tab) {
        _origRenderChat2(tab);
        setTimeout(injectBuddyButton, 1000);
    };
}

// MutationObserver for dynamic injection
if (typeof MutationObserver !== 'undefined') {
    var buddyObs = new MutationObserver(function() {
        if (document.getElementById('globalChatMessages')) {
            injectBuddyButton();
        }
    });
    if (document.body) buddyObs.observe(document.body, { childList: true, subtree: true });
}

// ---- Nacho buddy pool alerts ----
// Check buddy pool periodically and have Nacho nudge users
// Triggers: 2-3 min after session start, max once every 3 sessions
var BUDDY_ALERT_KEY = 'btc_buddy_alert_session';
var BUDDY_ALERT_COUNT_KEY = 'btc_buddy_alert_count';

function checkBuddyPoolAlert() {
    // Don't alert if user isn't signed in
    if (typeof firebase === 'undefined' || !firebase.auth || !firebase.auth().currentUser) return;
    if (buddyKidsBlocked()) return;
    var uid = firebase.auth().currentUser.uid;

    // Rate limit: only show every 3 sessions
    var count = parseInt(localStorage.getItem(BUDDY_ALERT_COUNT_KEY) || '0');
    if (sessionStorage.getItem(BUDDY_ALERT_KEY)) return; // already shown this session
    if (count % 3 !== 0) {
        // Increment and skip
        sessionStorage.setItem(BUDDY_ALERT_KEY, '1');
        localStorage.setItem(BUDDY_ALERT_COUNT_KEY, (count + 1).toString());
        return;
    }

    // Check if user is already in the pool
    var _db = firebase.firestore();
    _db.collection(COLLECTION).doc(uid).get().then(function(own) {
        var userInPool = !!(own && own.exists);
        if (userInPool) {
            sessionStorage.setItem(BUDDY_ALERT_KEY, '1');
            localStorage.setItem(BUDDY_ALERT_COUNT_KEY, (count + 1).toString());
            return;
        }

        var msg = '🤝 Find a Bitcoin Buddy from Global Chat when you want a learning partner.';
        msg += '<br><br><span onclick="if(typeof renderChatHub===\'function\'){renderChatHub(\'global\');}if(typeof showToast===\'function\')showToast(\'Look for the 🤝 Find a Buddy button above the chat!\')" style="color:#f7931a;font-weight:700;cursor:pointer;text-decoration:underline;">Open Global Chat to find a buddy →</span>';

        // Show via Nacho bubble
        var bubble = document.getElementById('nacho-bubble');
        var textEl = document.getElementById('nacho-text');
        if (bubble && textEl && typeof forceShowBubble !== 'undefined') {
            // Use interactive bubble so it stays visible
            textEl.innerHTML = msg;
            bubble.setAttribute('data-interactive', 'true');
            bubble.classList.add('show');
            if (typeof clearNachoBubbleTimeout === 'function') clearNachoBubbleTimeout();
            if (typeof setPose === 'function') setPose('happy');
            // Auto-hide after 15s
            setTimeout(function() {
                if (bubble.getAttribute('data-interactive') === 'true') {
                    bubble.removeAttribute('data-interactive');
                    bubble.classList.remove('show');
                }
            }, 15000);
        } else if (typeof showToast === 'function') {
            // Fallback to toast
            showToast(msg.replace(/<br>/g, ' ').replace(/<[^>]+>/g, ''), 8000);
        }

        sessionStorage.setItem(BUDDY_ALERT_KEY, '1');
        localStorage.setItem(BUDDY_ALERT_COUNT_KEY, (count + 1).toString());
    }).catch(function() {});
}

// Trigger 2.5 minutes into the session
setTimeout(checkBuddyPoolAlert, 150000);

// ---- Nacho in Buddy DMs ----

// Generate deterministic conversation ID (must match messaging.js logic)
function _getBuddyConvoId(uid1, uid2) {
    return uid1 < uid2 ? uid1 + '_' + uid2 : uid2 + '_' + uid1;
}

// Send a Nacho system message into a DM conversation
// Uses current user's UID as senderUid (Firestore rules require it) but marks as Nacho
function _sendNachoBuddyMessage(convoId, uid1, uid2, name1, name2, text) {
    if (typeof firebase === 'undefined' || !firebase.firestore) return;
    var auth = firebase.auth();
    if (!auth || !auth.currentUser) return;
    var _db = firebase.firestore();
    var convoRef = _db.collection('dm_conversations').doc(convoId);
    var myUid = auth.currentUser.uid;

    var msgData = {
        senderUid: myUid,
        senderName: '🦌 Nacho',
        text: text,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        isNachoAuto: true
    };

    // Ensure conversation doc exists with buddy flag
    var convoData = {
        participants: [uid1, uid2],
        lastMessage: text.substring(0, 100),
        lastMessageTime: firebase.firestore.FieldValue.serverTimestamp(),
        lastSenderUid: myUid,
        isBuddyMatch: true
    };
    convoData.participantNames = {};
    convoData.participantNames[uid1] = name1;
    convoData.participantNames[uid2] = name2;

    convoRef.set(convoData, { merge: true }).then(function() {
        return convoRef.collection('messages').add(msgData);
    }).then(function() {
        console.log('[BUDDY] Nacho welcome message sent to convo:', convoId);
    }).catch(function(e) {
        console.error('[BUDDY] Failed to send Nacho message:', e);
    });
}

// Listen for new messages in buddy DMs and have Nacho auto-answer questions
// This hooks into the DM message listener in messaging.js
var _buddyNachoDebounce = {};
var _origSendDM = window.sendDM;
if (_origSendDM) {
    window.sendDM = function(convoId, recipientUid, recipientName) {
        // Call original sendDM first
        _origSendDM.apply(this, arguments);

        // After sending, check if this is a buddy conversation and the message has a question
        setTimeout(function() {
            _checkBuddyNachoReply(convoId, recipientUid, recipientName);
        }, 1000);
    };
}

function _checkBuddyNachoReply(convoId, recipientUid, recipientName) {
    if (typeof firebase === 'undefined' || !firebase.firestore) return;
    var _db = firebase.firestore();

    // Check if this is a buddy conversation
    _db.collection('dm_conversations').doc(convoId).get().then(function(doc) {
        if (!doc.exists || !doc.data().isBuddyMatch) return;

        // Get the latest message
        return _db.collection('dm_conversations').doc(convoId).collection('messages')
            .orderBy('createdAt', 'desc').limit(1).get().then(function(snap) {
                if (snap.empty) return;
                var lastMsg = snap.docs[0].data();

                // Don't reply to Nacho's own messages
                if (lastMsg.senderUid === 'nacho-bot' || lastMsg.isNachoAuto) return;

                var text = (lastMsg.text || '').trim();
                // Answer if: has a question mark, OR starts with "nacho"/"hey nacho"
                var isQuestion = text.includes('?');
                var isNachoCall = /^(hey\s+)?nacho[,:\s]/i.test(text) || /\bnacho\b/i.test(text);

                if (!isQuestion && !isNachoCall) return;

                // Debounce: don't reply to same convo within 5 seconds
                if (_buddyNachoDebounce[convoId] && Date.now() - _buddyNachoDebounce[convoId] < 5000) return;
                _buddyNachoDebounce[convoId] = Date.now();

                // Strip "nacho" prefix for cleaner question parsing
                var cleanQ = text.replace(/^(hey\s+)?nacho[,:\s]*/i, '').trim();
                if (!cleanQ) cleanQ = text;

                if (typeof nachoUnifiedAnswer !== 'function') return;

                nachoUnifiedAnswer(cleanQ, function(result) {
                    if (!result || !result.answer) return;
                    if (result.type === 'fallback') return; // Don't send generic fallbacks

                    var answer = '🦌 ' + String(result.plainAnswer || result.answer).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').trim();

                    // Trim to reasonable length for DM
                    if (answer.length > 800) answer = answer.substring(0, 797) + '...';

                    // Get current user info for convo update
                    var auth = firebase.auth();
                    if (!auth.currentUser) return;
                    var myUid = auth.currentUser.uid;
                    var participants = doc.data().participants || [];
                    var otherUid = participants.find(function(p) { return p !== myUid; }) || recipientUid;

                    var nachoMsg = {
                        senderUid: auth.currentUser.uid,
                        senderName: '🦌 Nacho',
                        text: answer,
                        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                        isNachoAuto: true
                    };

                    // Small delay so it feels natural
                    setTimeout(function() {
                        _db.collection('dm_conversations').doc(convoId).collection('messages').add(nachoMsg)
                            .then(function() {
                                // Update conversation metadata. The rules require lastSenderUid
                                // to be the writer whenever lastMessage changes.
                                var me = auth.currentUser;
                                if (!me) return;
                                _db.collection('dm_conversations').doc(convoId).set({
                                    lastMessage: answer.substring(0, 100),
                                    lastMessageTime: firebase.firestore.FieldValue.serverTimestamp(),
                                    lastSenderUid: me.uid
                                }, { merge: true });
                                console.log('[BUDDY] Nacho answered in buddy DM:', convoId);
                            }).catch(function(e) { console.error('[BUDDY] Nacho reply failed:', e); });
                    }, 1500 + Math.random() * 1500); // 1.5-3s delay for natural feel
                });
            });
    }).catch(function(e) { console.error('[BUDDY] Check failed:', e); });
}

// ---- Auto-cleanup stale buddy pool entries (>7 days) ----
setTimeout(function() {
    if (typeof firebase === 'undefined' || !firebase.firestore) return;
    var _db = firebase.firestore();
    var SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;
    var auth = firebase.auth();
    if (!auth || !auth.currentUser) return;
    _db.collection('buddy_pool').doc(auth.currentUser.uid).get().then(function(doc) {
        if (!doc.exists) return;
        var d = doc.data() || {};
        if (!d.joinedAt) return;
        var joinedMs = d.joinedAt.toDate ? d.joinedAt.toDate().getTime() : d.joinedAt;
        if (Date.now() - joinedMs > SEVEN_DAYS) {
            doc.ref.delete().catch(function() {});
        }
    }).catch(function() {});
}, 15000); // Run 15s after page load

// ---- Nacho daily Buddy Pool promo ----
// Once per local calendar day, Nacho shows a speech bubble advertising the
// Find a Bitcoin Buddy pool, with a button that opens the Buddy Pool directly
// (window.showBuddyFinder). The time is random: on the day's first check a
// target is picked 90 s to 10 min ahead and saved, so reloads keep the same
// target and never show it early or twice. If the target passes while the page
// is closed, hidden, or Nacho is busy, it shows at the next check instead.
// Client-side only: localStorage, no Firestore reads or writes.
var NACHO_BUDDY_PROMO_KEY = 'btc_nacho_buddy_promo_daily';
var NACHO_BUDDY_PROMO_MIN_MS = 90 * 1000;
var NACHO_BUDDY_PROMO_MAX_MS = 10 * 60 * 1000;
var NACHO_BUDDY_PROMO_RETRY_MS = 30 * 1000;
var NACHO_BUDDY_PROMO_START_MS = 20 * 1000;
var _nachoBuddyPromoTimer = null;

function _nbpDayKey(now) {
    var d = new Date(now);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function _nbpRead(storage) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    var raw;
    try { raw = storage.getItem(NACHO_BUDDY_PROMO_KEY); } catch (e) { return null; }
    if (typeof raw !== 'string' || !raw) return null;
    try {
        var o = JSON.parse(raw);
        if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
        if (typeof o.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) return null;
        if (typeof o.target !== 'number' || !isFinite(o.target)) return null;
        return { day: o.day, target: o.target, shown: o.shown === true };
    } catch (e) { return null; }
}

// Returns true only if the state was saved (no saved state = never show, so a
// blocked localStorage can't make the promo repeat on every reload).
function _nbpWrite(storage, state) {
    if (!storage || typeof storage.setItem !== 'function') return false;
    try {
        storage.setItem(NACHO_BUDDY_PROMO_KEY, JSON.stringify(state));
        return storage.getItem(NACHO_BUDDY_PROMO_KEY) === JSON.stringify(state);
    } catch (e) { return false; }
}

function _nbpPickTarget(now, rng) {
    var r = typeof rng === 'function' ? rng() : Math.random();
    if (typeof r !== 'number' || !isFinite(r)) r = 0.5;
    if (r < 0) r = 0;
    if (r >= 1) r = 0.999999;
    return now + NACHO_BUDDY_PROMO_MIN_MS + Math.floor(r * (NACHO_BUDDY_PROMO_MAX_MS - NACHO_BUDDY_PROMO_MIN_MS));
}

// Pure-ish planner. status: 'skip' (shown today, or state can't be saved),
// 'wait' (before today's random target), or 'due'.
function nachoBuddyPromoPlan(now, rng, storage) {
    var day = _nbpDayKey(now);
    var state = _nbpRead(storage);
    if (!state || state.day !== day) {
        state = { day: day, target: _nbpPickTarget(now, rng), shown: false };
        if (!_nbpWrite(storage, state)) return { status: 'skip', delayMs: 0, state: state, reason: 'storage' };
    }
    if (state.shown) return { status: 'skip', delayMs: 0, state: state };
    if (now < state.target) return { status: 'wait', delayMs: state.target - now, state: state };
    return { status: 'due', delayMs: 0, state: state };
}

function nachoBuddyPromoHtml() {
    return '<div id="nachoBuddyPromo" style="line-height:1.6;">' +
        '\ud83e\udd1d Want to learn Bitcoin with a friend?<br><br>' +
        'The <strong style="color:#f7931a;">Find a Bitcoin Buddy</strong> pool matches you with another Bitcoiner for a 1-on-1 chat. Come meet your buddy! \ud83e\udd8c\ud83e\udde1<br><br>' +
        '<button type="button" id="nachoBuddyPromoBtn" style="width:100%;padding:10px;background:#f7931a;color:#000;border:none;border-radius:8px;font-weight:700;cursor:pointer;font-size:0.9rem;font-family:inherit;touch-action:manipulation;">\ud83e\udd1d Open the Buddy Pool</button>' +
        '</div>';
}

function _nbpSignedIn() {
    try {
        if (typeof firebase === 'undefined' || !firebase.auth) return false;
        var u = firebase.auth().currentUser;
        return !!(u && !u.isAnonymous);
    } catch (e) { return false; }
}

// Why the promo can't show right now (null = it can).
function _nbpBlockedReason() {
    if (typeof document === 'undefined') return 'nodoc';
    if (document.visibilityState === 'hidden') return 'hidden-tab';
    if (!_nbpSignedIn()) return 'guest';
    if (buddyKidsBlocked()) return 'kids';
    if (typeof window.showBuddyFinder !== 'function') return 'no-opener';
    var c = document.getElementById('nacho-container');
    var bubble = document.getElementById('nacho-bubble');
    var textEl = document.getElementById('nacho-text');
    if (!c || !bubble || !textEl) return 'no-nacho';
    if (c.classList.contains('hidden') || c.classList.contains('nacho-suspended')) return 'nacho-hidden';
    if (window._nachoBusy || window._nachoMode) return 'busy';
    if (window._nachoDirectLinkCooldown && Date.now() < window._nachoDirectLinkCooldown) return 'direct-link';
    var questModal = document.getElementById('questModal');
    if (questModal && questModal.classList.contains('open')) return 'quest';
    if (document.getElementById('buddyFinderOverlay')) return 'buddy-open';
    if (bubble.getAttribute('data-trivia') === '1') return 'trivia';
    if (bubble.classList.contains('show') && bubble.getAttribute('data-interactive') === 'true') return 'interactive';
    var inp = document.getElementById('nachoInput');
    if (inp && document.activeElement === inp) return 'typing';
    return null;
}

// Button handler: close Nacho's bubble, then open the Buddy Pool directly.
function openBuddyPoolFromNachoPromo(e) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    try { if (typeof window.hideBubble === 'function') window.hideBubble(true); } catch (err) {}
    try {
        var bubble = document.getElementById('nacho-bubble');
        if (bubble) { bubble.classList.remove('show'); bubble.removeAttribute('data-interactive'); }
    } catch (err) {}
    if (typeof window.showBuddyFinder !== 'function') return false;
    try {
        // Don't stack a second copy if the Buddy Pool is already open.
        var old = document.getElementById('buddyFinderOverlay');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        window.showBuddyFinder();
        return true;
    } catch (err) { return false; }
}
window.openBuddyPoolFromNachoPromo = openBuddyPoolFromNachoPromo;

function _nbpRender() {
    var bubble = document.getElementById('nacho-bubble');
    var textEl = document.getElementById('nacho-text');
    if (!bubble || !textEl) return false;
    textEl.innerHTML = nachoBuddyPromoHtml();
    bubble.setAttribute('data-interactive', 'true');
    bubble.classList.add('show');
    if (typeof window.clearNachoBubbleTimeout === 'function') window.clearNachoBubbleTimeout();
    var btn = document.getElementById('nachoBuddyPromoBtn');
    if (btn && typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', openBuddyPoolFromNachoPromo);
        ['mousedown', 'touchstart', 'touchend'].forEach(function(evt) {
            btn.addEventListener(evt, function(ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); });
        });
    }
    if (typeof window._nachoPlaceBubble === 'function') { try { window._nachoPlaceBubble(); } catch (e) {} }
    return !!btn;
}

function _nbpSchedule(ms) {
    if (_nachoBuddyPromoTimer) clearTimeout(_nachoBuddyPromoTimer);
    _nachoBuddyPromoTimer = setTimeout(nachoBuddyPromoTick, Math.max(1000, ms));
    if (_nachoBuddyPromoTimer && typeof _nachoBuddyPromoTimer.unref === 'function') _nachoBuddyPromoTimer.unref();
}

// One check. opts (tests): { now, rng, storage }. Returns the outcome string.
function nachoBuddyPromoTick(opts) {
    opts = opts || {};
    var now = typeof opts.now === 'number' ? opts.now : Date.now();
    var storage = opts.storage || (function() { try { return window.localStorage; } catch (e) { return null; } })();
    var plan = nachoBuddyPromoPlan(now, opts.rng || Math.random, storage);
    if (plan.status === 'skip') {
        if (plan.reason === 'storage') {
            if (_nachoBuddyPromoTimer) { clearTimeout(_nachoBuddyPromoTimer); _nachoBuddyPromoTimer = null; }
            return 'skip-storage';
        }
        // Already shown today: check again shortly after the next local midnight
        // (covers a tab left open overnight).
        var midnight = new Date(now);
        midnight.setHours(24, 0, 0, 0);
        _nbpSchedule(midnight.getTime() - now + NACHO_BUDDY_PROMO_START_MS);
        return 'skip-shown';
    }
    if (plan.status === 'wait') {
        _nbpSchedule(plan.delayMs);
        return 'wait';
    }
    var blocked = _nbpBlockedReason();
    if (blocked) {
        _nbpSchedule(NACHO_BUDDY_PROMO_RETRY_MS);
        return 'blocked-' + blocked;
    }
    // Mark shown before drawing so a second tab or a reload can't repeat it.
    var st = plan.state;
    st.shown = true;
    if (!_nbpWrite(storage, st)) return 'skip-storage';
    if (!_nbpRender()) return 'render-failed';
    // Check again shortly after the next local midnight (tab left open overnight).
    var midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    _nbpSchedule(midnight.getTime() - now + NACHO_BUDDY_PROMO_START_MS);
    return 'shown';
}

window._nachoDailyBuddyPromo = {
    KEY: NACHO_BUDDY_PROMO_KEY,
    MIN_MS: NACHO_BUDDY_PROMO_MIN_MS,
    MAX_MS: NACHO_BUDDY_PROMO_MAX_MS,
    dayKey: _nbpDayKey,
    plan: nachoBuddyPromoPlan,
    html: nachoBuddyPromoHtml,
    tick: nachoBuddyPromoTick,
    open: openBuddyPoolFromNachoPromo
};

if (typeof document !== 'undefined') {
    _nbpSchedule(NACHO_BUDDY_PROMO_START_MS);
    if (typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', function() {
            if (document.visibilityState !== 'hidden') nachoBuddyPromoTick();
        });
    }
}

console.log('[BUDDY] Bitcoin Buddy matching system loaded (with Nacho DM support)');
})();
