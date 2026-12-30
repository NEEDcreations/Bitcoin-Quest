#!/usr/bin/env node
// #340 rebuild: remaining Beats id escaping on current gh-pages.
// Playlist ids and track ids must not be spliced into inline JS strings or
// raw attribute values, and a stored id field must not replace the doc id.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'beats.js'), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }
}
const BSQ = String.fromCharCode(92, 39);
test('track and artist docs keep doc.id even if the stored data has an id field', function () {
    assert.ok(src.includes('return Object.assign({}, data, { id: doc.id });'));
    assert.ok(!src.includes('return Object.assign({ id: doc.id }, data);'));
    assert.ok(src.includes('artists.push(Object.assign({}, doc.data() || {}, { id: doc.id }));'));
    assert.ok(src.includes('playlists.push({ ...doc.data(), id: doc.id });'));
});
test('album group checkbox escapes the track id in its value attribute', function () {
    assert.ok(src.includes('value="' + "' + _beatsIdAttr(t.id) + '" + '" class="beatsGroupCheck"'));
    assert.ok(!src.includes('value="' + "' + t.id + '" + '" class="beatsGroupCheck"'));
});
test('playlist buttons read ids from data attributes, not inline JS strings', function () {
    for (const fn of ['beatsOpenPlaylist', 'beatsDeletePlaylist', 'beatsPlayPlaylist', 'beatsShufflePlaylist', 'beatsSharePlaylistLink', 'beatsAddTrackToPlaylist']) {
        const splice = fn + '(' + BSQ;
        assert.ok(!src.includes(splice), fn + ' still splices an id into an inline handler');
        assert.ok(src.includes(fn + '(this.dataset.bqT1'), fn + ' should read the id from this.dataset');
    }
});
test('_beatsIdAttr escapes quotes, angle brackets and backticks', function () {
    const start = src.indexOf('function _beatsIdAttr(s)');
    assert.ok(start !== -1);
    const end = src.indexOf('\n}', start);
    const fn = new Function(src.slice(start, end + 2) + '; return _beatsIdAttr;')();
    assert.strictEqual(fn('a"b<c>d\'e`f&g'), 'a&quot;b&lt;c&gt;d&#39;e&#96;f&amp;g');
});
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
