#!/usr/bin/env node
// "ELI5 <topic>" answers that topic simply, once, without turning ELI5 mode on.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

global.window = global;
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.sessionStorage = global.localStorage;
global.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} };
global.currentUser = { username: 'Test' };
global.QUEST_QUESTIONS = [];
global.fetch = () => Promise.reject(new Error('offline'));
let code = fs.readFileSync(path.join(__dirname, '..', 'nacho-qa.js'), 'utf8');
code = code.replace(/document\.addEventListener\(['"]DOMContentLoaded['"]/g, '//');
(0, eval)(code);
const at = code.indexOf('function eli5Topic(');
const eli5Topic = (0, eval)('(' + code.slice(at, code.indexOf('\n}', at) + 2) + ')');

function ask(q) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no answer to ' + q)), 9000);
        window.nachoUnifiedAnswer(q, r => { clearTimeout(t); resolve(r); });
    });
}

(async function () {
    assert.strictEqual(eli5Topic('ELI5 mining'), 'mining');
    assert.strictEqual(eli5Topic("Explain like I'm 5: how mining works"), 'how mining works');
    assert.strictEqual(eli5Topic('explain like I’m five bitcoin'), 'bitcoin');
    ['eli5', 'what is eli5', 'mining', ''].forEach(q => assert.strictEqual(eli5Topic(q), ''));

    const bitcoin = await ask('eli5 bitcoin');
    assert.ok(/special notebook/i.test(bitcoin.answer), bitcoin.answer);
    const utxo = await ask('eli5 utxo');
    assert.ok(/coin piece/i.test(utxo.answer), utxo.answer);
    const pow = await ask('eli5 proof of work');
    assert.ok(!/Okay, imagine you have a special notebook/i.test(pow.answer), 'the general Bitcoin card answered proof of work');

    assert.ok(!window._nachoEli5, 'ELI5 mode must stay off');
    const plain = await ask('utxo');
    assert.ok(!/coin piece/i.test(plain.answer), 'the next question must read normally');
    console.log('ELI5 topic checks passed');
    process.exit(0);
})().catch(e => { console.log('❌ ' + e.message); process.exit(1); });
