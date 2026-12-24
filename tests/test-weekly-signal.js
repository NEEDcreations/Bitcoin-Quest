// The Weekly Signal's Deep Dives rotate weekly, show no old dates, and link to real topics.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'ranking.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const start = src.indexOf('window.btcDeepDives = function');
const end = src.indexOf('// Load Signal live news content');
assert(start > 0 && end > start, 'btcDeepDives is missing');

const box = { window: {} };
vm.createContext(box);
vm.runInContext(src.slice(start, end), box);
const dives = box.window.btcDeepDives;
const titles = (n, t) => Array.from(dives(n, t), p => p.title).join('|');

assert.strictEqual(dives(3).length, 3);
assert.strictEqual(dives(5).length, 5);

const day = 86400000;
const mon = Date.UTC(2026, 11, 28);
assert.strictEqual(new Date(mon).getUTCDay(), 1);
assert.notStrictEqual(titles(3, mon - 1), titles(3, mon), 'changes at Monday 00:00 UTC');
assert.strictEqual(titles(3, mon), titles(3, mon + 7 * day - 1), 'stays the same all week');
assert.notStrictEqual(titles(3, mon), titles(3, mon + 7 * day), 'changes again across New Year');

const firsts = new Set();
for (let w = 0; w < 5; w++) firsts.add(dives(1, mon + w * 7 * day)[0].title);
assert.strictEqual(firsts.size, 5, 'every article leads once in five weeks');

dives(5, mon).forEach(p => {
    assert(!('date' in p), 'no date on an evergreen article');
    assert(html.includes('\\"' + p.channel + '\\": {\\"cat\\":'), 'topic exists: ' + p.channel);
});
assert.strictEqual((src.match(/window\.btcDeepDives\((3|5)\)/g) || []).length, 2, 'both Signal screens use the shared list');
assert(!/n\.date\.toUpperCase|Feb 26, 2026/.test(src), 'old dates are gone');
console.log('ok weekly signal');
