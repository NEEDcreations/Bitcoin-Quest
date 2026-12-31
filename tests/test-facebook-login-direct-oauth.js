// Facebook Login uses direct Firebase OAuth (Meta Platform Term 7.a fix).
// The Facebook JS SDK loader and its stale SRI hash are gone; signInWithFacebook
// goes through signInWithProvider, which keeps guest linking, the mobile/PWA
// redirect fallback, and the existing error handling.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const ranking = read('ranking.js');

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
    pending.push(Promise.resolve().then(fn).then(function () {
        console.log('✅ ' + name);
        passed++;
    }, function (e) {
        console.log('❌ ' + name + ': ' + (e && e.stack ? e.stack : e));
        failed++;
    }));
}

function slice(src, startMarker, endMarker) {
    const a = src.indexOf(startMarker);
    const b = src.indexOf(endMarker, a + 1);
    assert.ok(a >= 0, 'missing ' + startMarker);
    assert.ok(b > a, 'missing ' + endMarker);
    return src.slice(a, b);
}

// ── Static checks ──────────────────────────────────────────────────────
test('ranking.js does not load the Facebook JS SDK', function () {
    assert.ok(!ranking.includes('connect.facebook.net'), 'no connect.facebook.net reference');
    assert.ok(!/_loadFBSDK|signInWithFBSDK|fbAsyncInit|FB_APP_ID|\bFB\.login\b|\bFB\.init\b/.test(ranking), 'no FB SDK helpers left');
    for (const html of ['index.html', '404.html']) {
        const h = read(html);
        assert.ok(!h.includes('connect.facebook.net'), html + ' does not load the FB SDK');
        assert.ok(!h.includes('Facebook SDK loaded on-demand'), html + ' stale FB SDK comment removed');
    }
});

test('ranking.js has no hardcoded SRI pin for the Facebook SDK', function () {
    const fb = slice(ranking, '// Facebook Sign-In', '// Sign in with Apple');
    assert.ok(!/integrity\s*=/.test(fb), 'no integrity pin in the Facebook sign-in block');
    assert.ok(!fb.includes('sha384-'), 'no sha384 pin in the Facebook sign-in block');
    assert.ok(!ranking.includes('sha384-3oqMa0wr/MCmsCFJBDgYA0AEWQ6whqOB0l3fAGZ8mfLLQDhXBWsV2YLdRxAFYqN'), 'stale FB SDK hash removed');
});

test('signInWithFacebook delegates directly to signInWithProvider(new firebase.auth.FacebookAuthProvider())', function () {
    const fn = slice(ranking, 'window.signInWithFacebook = async function()', '// Sign in with Apple');
    assert.ok(fn.includes('await signInWithProvider(new firebase.auth.FacebookAuthProvider());'));
    const body = fn.slice(fn.indexOf('{'));
    const calls = body.match(/[\w.]+\(/g) || [];
    assert.deepStrictEqual(calls, ['window._captureSignupFormState(', 'signInWithProvider(', 'firebase.auth.FacebookAuthProvider('], 'only form capture and signInWithProvider are called');
});

test('re-auth and account-link paths for facebook.com still use FacebookAuthProvider', function () {
    const reauth = slice(ranking, 'window.showReauthStep = function', 'async function freshProviderStep');
    assert.ok(reauth.includes("ids.indexOf('facebook.com') !== -1"));
    assert.ok(reauth.includes("reauthFacebook"));
    assert.ok(reauth.includes('fbBtn.onclick = function() { popup(new firebase.auth.FacebookAuthProvider()); };'));
    assert.ok(reauth.includes('await user.reauthenticateWithPopup(provider);'));
    assert.ok(ranking.includes("if (pid === 'facebook.com') return new firebase.auth.FacebookAuthProvider();"));
    const link = slice(ranking, 'window.linkFullAccountProvider = async function(pid)', 'window.unlinkFullAccountProvider');
    assert.ok(link.includes('var provider = providerForId(pid);'));
    assert.ok(link.includes('await user.linkWithPopup(provider);'));
});

// ── Behavioral checks (run the real functions in a vm) ──────────────────
const helpers = slice(ranking, 'async function linkOrSignInPopup(provider)', '// Returning user: send magic link');
const fbFn = slice(ranking, 'window.signInWithFacebook = async function()', '// Sign in with Apple');

function makeCtx(opts) {
    opts = opts || {};
    const log = { created: [], linked: [], signedIn: [], signedCred: [], redirectLink: [], redirectSignIn: [], handled: [], toasts: [], appended: [] };
    class FacebookAuthProvider { constructor() { this.providerId = 'facebook.com'; } }
    class GoogleAuthProvider { constructor() { this.providerId = 'google.com'; } }
    const guest = opts.guest ? {
        uid: 'guest-uid', isAnonymous: true,
        linkWithPopup: async function (p) {
            log.linked.push(p.providerId);
            if (opts.linkError) throw opts.linkError;
            return { user: { uid: 'guest-uid', isAnonymous: false } };
        },
        linkWithRedirect: async function (p) { log.redirectLink.push(p.providerId); }
    } : null;
    const store = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; };
    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        Promise, Error, JSON,
        window: {
            matchMedia: () => ({ matches: !!opts.standalone }),
            navigator: {},
            _captureSignupFormState() {},
            _showIABSignInModal() { log.toasts.push('iab'); }
        },
        navigator: { userAgent: opts.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36' },
        document: {
            createElement: (tag) => { const el = { tag: tag, set src(v) { log.appended.push(v); } }; return el; },
            head: { appendChild: (el) => {} },
            getElementById: () => null
        },
        localStorage: store(),
        sessionStorage: store(),
        firebase: { auth: { FacebookAuthProvider, GoogleAuthProvider } },
        auth: {
            currentUser: guest,
            signInWithPopup: async function (p) {
                log.signedIn.push(p.providerId);
                if (opts.popupError) throw opts.popupError;
                return { user: { uid: 'fb-user' } };
            },
            signInWithCredential: async function (c) { log.signedCred.push(c); return { user: { uid: 'existing-user' } }; },
            signInWithRedirect: async function (p) { log.redirectSignIn.push(p.providerId); }
        },
        db: { collection: () => ({ doc: () => ({ get: async () => ({ exists: false }) }) }) },
        checkRateLimit: () => true,
        isInAppBrowser: () => !!opts.inApp,
        surfaceMfaRequired: (e) => { if (e && e.code === 'auth/multi-factor-auth-required') { log.toasts.push('mfa'); return true; } return false; },
        showToast: (m) => { log.toasts.push(m); },
        googleSignInErrorMessage: () => '',
        _handleSignInResultGlobal: async function (u, anon) { log.handled.push([u && u.uid, anon || null]); },
        rememberAnonForRedirect: function () {}
    };
    ctx.window.document = ctx.document;
    vm.createContext(ctx);
    vm.runInContext(helpers + '\n' + fbFn, ctx);
    ctx.log = log;
    return ctx;
}

test('desktop: Facebook button signs in with Firebase popup, no third-party script', async function () {
    const ctx = makeCtx();
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.signedIn, ['facebook.com']);
    assert.deepStrictEqual(ctx.log.handled, [['fb-user', null]]);
    assert.deepStrictEqual(ctx.log.appended, []);
});

test('desktop guest: Facebook links onto the guest account in place', async function () {
    const ctx = makeCtx({ guest: true });
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.linked, ['facebook.com']);
    assert.deepStrictEqual(ctx.log.signedIn, []);
    assert.deepStrictEqual(ctx.log.handled, [['guest-uid', null]]);
});

test('desktop guest whose Facebook account already exists signs into that account', async function () {
    const err = new Error('in use');
    err.code = 'auth/credential-already-in-use';
    err.credential = { providerId: 'facebook.com' };
    const ctx = makeCtx({ guest: true, linkError: err });
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.signedCred, [err.credential]);
    assert.deepStrictEqual(ctx.log.handled, [['existing-user', 'guest-uid']]);
});

test('PWA standalone: Facebook uses the redirect flow (guest links via redirect)', async function () {
    const ctx = makeCtx({ standalone: true, guest: true });
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.redirectLink, ['facebook.com']);
    assert.deepStrictEqual(ctx.log.linked, []);
    const ctx2 = makeCtx({ standalone: true });
    await ctx2.window.signInWithFacebook();
    assert.deepStrictEqual(ctx2.log.redirectSignIn, ['facebook.com']);
});

test('iPhone Safari: Facebook uses the redirect flow', async function () {
    const ctx = makeCtx({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.redirectSignIn, ['facebook.com']);
    assert.deepStrictEqual(ctx.log.signedIn, []);
});

test('desktop popup blocked: Facebook falls back to redirect', async function () {
    const err = new Error('blocked');
    err.code = 'auth/popup-blocked';
    const ctx = makeCtx({ popupError: err });
    await ctx.window.signInWithFacebook();
    assert.deepStrictEqual(ctx.log.redirectSignIn, ['facebook.com']);
});

test('Facebook account with phone 2FA surfaces the MFA prompt', async function () {
    const err = new Error('mfa');
    err.code = 'auth/multi-factor-auth-required';
    const ctx = makeCtx({ popupError: err });
    await ctx.window.signInWithFacebook();
    assert.ok(ctx.log.toasts.includes('mfa'));
    assert.deepStrictEqual(ctx.log.redirectSignIn, []);
});

Promise.all(pending).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
