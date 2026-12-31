#!/usr/bin/env node
// Profile ids in raid lists, profile buttons and artist lists: an id that contains
// quotes or angle brackets must end up only as text in an escaped data-*
// attribute, never inside inline handler code, and must read back unchanged.
// Plain node. Each changed line is rendered with harmless marker ids and the
// result is parsed with a small HTML attribute reader.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + ': ' + (e && e.message || e)); }
}

const MARKERS = [
    'ln:02' + 'ab'.repeat(32) + '\"><b data-marker=1>',
    "ln:03' onmouseover='marker(1)",
    'ln:`${marker}`',
    'ln:a&quot;b&c',
    'plain-id_123',
    'ln:02' + 'cd'.repeat(32),
];

function helperSrc(file, name) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    const i = src.indexOf('function ' + name + '(');
    assert.ok(i >= 0, name + ' missing in ' + file);
    return src.slice(i, src.indexOf('\n}\n', i) + 3);
}

// Render source lines [from..to] as one expression, with stub values.
function render(file, from, to, vars) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    let expr = lines.slice(from - 1, to).join('\n').trim();
    expr = expr.replace(/^(var \w+ = |html\s*\+=|clickHandler = )/, '').replace(/^[?:]\s*/, '').replace(/[;,]?\s*$/, '').replace(/\s*\+\s*$/, '').replace(/([^'])'\)\s*$/, "$1'");
    if (/^\(isOwner \?/.test(expr)) expr = expr.replace(/^\(isOwner \?\s*/, '').replace(/\s*:\s*''\)$/, '');
    if (/^\(\([\s\S]*\)\s*\?/.test(expr) === false && /^\(isOwner \?/.test(expr)) expr = expr;
    const ctx = Object.assign({ escapeHtml: escapeHtmlStub }, vars);
    vm.createContext(ctx);
    vm.runInContext(helperSrc(file, vars.__helper), ctx);
    return String(vm.runInContext('(' + expr + ')', ctx));
}
function escapeHtmlStub(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Minimal HTML reader: returns [{tag, attrs:{name: rawValue}}] for start tags.
function parseTags(html) {
    const tags = [];
    const re = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
    let m;
    while ((m = re.exec(html))) {
        const attrs = {};
        const ar = /([^\s=>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
        let a;
        while ((a = ar.exec(m[2] || ''))) {
            let v = a[2] == null ? '' : a[2];
            if ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'"))) v = v.slice(1, -1);
            attrs[a[1].toLowerCase()] = v;
        }
        tags.push({ tag: m[1].toLowerCase(), attrs: attrs });
    }
    return tags;
}
function decode(v) {
    return v.replace(/&(amp|lt|gt|quot|#39|#96|#x27|#x22);/g, function (_, e) {
        return { amp: '&', lt: '&lt;'.replace('&lt;', '<'), gt: '>', quot: '"', '#39': "'", '#96': '`', '#x27': "'", '#x22': '"' }[e];
    });
}

const CASES = [
    // file, first line, last line, helper, vars builder, expected data attr, handler names
    ['quests.js', 7159, 7159, '_questsAttr', (id) => ({ _pUid: id, isMe: false, rankIcon: '1.', displayName: 'Name', contributed: 1 }), 'data-bq-a1'],
    ['quests.js', 7225, 7225, '_questsAttr', (id) => ({ pUid: id, isMe: false, rankIcon: '1.', displayName: 'Name', contributed: 1 }), 'data-bq-a1'],
    ['quests.js', 3584, 3584, '_questsAttr', (id) => ({ w: { uid: id } }), 'data-bq-a1'],
    ['quests.js', 5192, 5192, '_questsAttr', (id) => ({ d: { uid: id, username: 'Name' }, nameStyle: '', esc: escapeHtmlStub }), 'data-bq-a1'],
    ['messaging.js', 1072, 1072, '_msgAttr', (id) => ({ _peerBtnId: 'peerActionBtn_' + id, uid: id, uName: 'Name' }), 'data-bq-u1'],
    ['messaging.js', 1073, 1073, '_msgAttr', (id) => ({ uid: id, _peerBtnId: 'peerActionBtn_' + id }), 'data-bq-u1'],
    ['messaging.js', 1183, 1183, '_msgAttr', (id) => ({ uid: id, uName: 'Name' }), 'data-bq-u1'],
    ['messaging.js', 1194, 1194, '_msgAttr', (id) => ({ uid: id, uName: 'Name' }), 'data-bq-u1'],
    ['messaging.js', 1195, 1195, '_msgAttr', (id) => ({ uid: id, uName: 'Name' }), 'data-bq-u1'],
    ['messaging.js', 1196, 1196, '_msgAttr', (id) => ({ uid: id, uName: 'Name' }), 'data-bq-u1'],
    ['ranking.js', 10565, 10565, '_rankingAttr', (id) => ({ auth: { currentUser: { uid: id } } }), 'data-bq-u1'],
    ['ranking.js', 11487, 11487, '_rankingAttr', (id) => ({ uid: id, safeName: 'Name' }), 'data-bq-u1'],
    ['ranking.js', 11493, 11493, '_rankingAttr', (id) => ({ uid: id }), 'data-bq-u1'],
    ['ranking.js', 12833, 12833, '_rankingAttr', (id) => ({ uid: id }), 'data-bq-u1'],
    ['beats.js', 2013, 2013, '_beatsIdAttr', (id) => ({ trackId: 'trk1', artistUid: id }), 'data-bq-t2'],
    ['beats.js', 3466, 3466, '_beatsIdAttr', (id) => ({ uid: id, u: { lightningAddress: 'a@b' } }), 'data-bq-t1'],
    ['beats.js', 3539, 3539, '_beatsIdAttr', (id) => ({ uid: id, origIdx: 0 }), 'data-bq-t1'],
    ['beats.js', 3547, 3547, '_beatsIdAttr', (id) => ({ uid: id, t: { id: 'trk1' }, isOwner: true }), 'data-bq-t2'],
    ['beats.js', 3561, 3561, '_beatsIdAttr', (id) => ({ uid: id, origIdx: 0 }), 'data-bq-t1'],
    ['beats.js', 3569, 3569, '_beatsIdAttr', (id) => ({ uid: id, t: { id: 'trk1' }, isOwner: true }), 'data-bq-t2'],
    ['beats.js', 4617, 4617, '_beatsIdAttr', (id) => ({ artist: { id: id } }), 'data-bq-t1'],
];

for (const [file, from, to, helper, mk, dataAttr] of CASES) {
    test(file + ':' + from + ' keeps ids with quotes and angle brackets as attribute text', function () {
        for (const id of MARKERS) {
            const vars = mk(id);
            vars.__helper = helper;
            let html = render(file, from, to, vars);
            if (from === 3584 && file === 'quests.js') html = '<span ' + html + '></span>';
            const tags = parseTags(html);
            assert.ok(tags.length >= 1, 'no tag parsed: ' + html);
            for (const t of tags) {
                for (const name of Object.keys(t.attrs)) {
                    assert.ok(!/^on/.test(name) || !/marker|<|>/.test(t.attrs[name]) || !/marker\(1\)|data-marker/.test(t.attrs[name]), 'handler attribute carries marker text: ' + name + '=' + t.attrs[name]);
                    if (/^on/.test(name)) {
                        assert.ok(t.attrs[name].indexOf('marker') === -1, 'id text reached inline handler: ' + t.attrs[name]);
                    }
                    assert.ok(!/^data-marker$/.test(name) && name !== 'onmouseover' || name === 'onmouseover' && file === 'beats.js' && from === 4617, 'injected attribute ' + name);
                }
            }
            if (dataAttr) {
                const holder = tags.find(t => dataAttr in t.attrs);
                assert.ok(holder, dataAttr + ' missing: ' + html);
                const raw = holder.attrs[dataAttr];
                assert.ok(!/[<>"'`]/.test(raw), 'raw attribute value has unescaped special char: ' + raw);
                assert.strictEqual(decode(raw), id, 'dataset read-back differs');
                assert.ok(/this\.dataset\.bq[AUT]\d/.test(Object.entries(holder.attrs).filter(([k]) => /^on/.test(k)).map(([, v]) => v).join(' ')), 'handler does not read dataset');
            } else {
                // id attribute only
                const holder = tags.find(t => 'id' in t.attrs);
                assert.strictEqual(decode(holder.attrs.id), 'peerActionBtn_' + id);
            }
            assert.ok(!/<b\b/.test(html), 'marker tag parsed as element: ' + html);
        }
    });
}

test('no changed file still puts a raw uid into an inline handler at the patched spots', function () {
    const pats = [
        ['quests.js', /showUserProfile\(\\'' \+ (_pUid|pUid) \+/],
        ['quests.js', /showUserProfile\(\\''\+escapeHtml\(w\.uid\)/],
        ['quests.js', /showUserProfile\(\\'' \+ esc\(d\.uid\)/],
        ['messaging.js', /_sendPeerRequest\(this,\\'' \+ uid/],
        ['messaging.js', /(openDM|unblockUser|blockUser|reportUser)\(\\'' \+ uid/],
        ['ranking.js', /unblockUser\(\\'' \+ uid/],
        ['ranking.js', /beatsShowArtistPage\(\\'' \+ (uid|\(auth)/],
        ['beats.js', /(beatsTipArtistFromPage|beatsArtistPlayTrack|beatsShowArtistPage)\(\\''\s*\+\s*(uid|artist\.id)/],
    ];
    for (const [f, re] of pats) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        assert.ok(!re.test(src), f + ' still has raw id in handler: ' + re);
    }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
