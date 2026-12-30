'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const ranking = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');
const boot = fs.readFileSync(path.join(root, 'app-check-boot.js'), 'utf8');

function pick(name) {
    const at = ranking.indexOf('function ' + name + '(');
    assert.ok(at !== -1, name + ' is missing');
    return ranking.slice(at, ranking.indexOf('\n}', at) + 2);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(['mfaErrorCode', 'mfaIsAppCheckError', 'awardFailureText'].map(pick).join('\n'), ctx);

assert.strictEqual(ranking.indexOf('XP will sync'), -1);
['functions/failed-precondition', 'functions/unauthenticated', 'mfa-required', 'app-check-unavailable'].forEach(function (code) {
    assert.ok(/was not saved/.test(ctx.awardFailureText({ code: code, message: 'x' })), code);
});
['functions/internal', 'functions/unavailable', 'functions/deadline-exceeded', ''].forEach(function (code) {
    assert.ok(/could not confirm/.test(ctx.awardFailureText({ code: code, message: 'x' })), code || 'no code');
});
assert.ok(/could not confirm/.test(ctx.awardFailureText(new TypeError('Failed to fetch'))));

// reCAPTCHA flag: sticky only when the script never loaded.
async function run(loaded) {
    let calls = 0;
    function Provider() {}
    Provider.prototype.initialize = function () {};
    Provider.prototype.getToken = function () {
        calls++;
        return calls === 1
            ? Promise.reject(Object.assign(new Error('reCAPTCHA Timeout'), { code: 'appCheck/recaptcha-error' }))
            : Promise.resolve({ token: 'ok', issuedAtTimeMillis: Date.now(), expireTimeMillis: Date.now() + 3600000 });
    };
    const s = { console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise, Date: Date };
    s.window = s;
    if (loaded) s.grecaptcha = {};
    s.FIREBASE_CONFIG = { apiKey: 'k' };
    s.firebase = { apps: [{}], initializeApp: function () {}, app: function () { return {}; }, appCheck: function () { return { activate: function () {} }; } };
    s.firebase.appCheck.ReCaptchaV3Provider = Provider;
    vm.createContext(s);
    vm.runInContext(boot, s, { filename: 'app-check-boot.js' });
    await s._btcAppCheckForClaim(200);
    const flag = !!s._btcRecaptchaFailed;
    const second = await s._btcAppCheckForClaim(200);
    return { flag: flag, second: second };
}
(async function () {
    const ok = await run(true);
    assert.strictEqual(ok.flag, false);
    assert.strictEqual(ok.second, 'ok');
    const gone = await run(false);
    assert.strictEqual(gone.flag, true);
    assert.strictEqual(gone.second, '');
    console.log('xp failure text: all passed');
})().catch(function (e) { console.error(e); process.exit(1); });
