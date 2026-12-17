// =============================================
// HTML SCRIPT CLOSE TAGS
// A browser does not treat <\/script> as the end of a <script> element, so an
// escaped closing tag swallows the scripts that follow it.
// Fails if index.html or 404.html contains <\/script> anywhere.
// Run: node tests/test-html-script-close.js
// =============================================
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const FILES = ['index.html', '404.html'];
const ESCAPED = '<' + '\\' + '/script';
let passed = 0, failed = 0;

function test(name, fn) {
    try { fn(); console.log('OK ' + name); passed++; }
    catch (e) { console.log('FAIL ' + name + ': ' + e.message); failed++; }
}

FILES.forEach(function (f) {
    const html = fs.readFileSync(path.join(root, f), 'utf8');
    test(f + ': no escaped script closing tag', function () {
        const hits = [];
        html.split('\n').forEach(function (line, i) {
            if (line.toLowerCase().indexOf(ESCAPED) !== -1) hits.push(i + 1);
        });
        if (hits.length) throw new Error('escaped closing tag on line(s) ' + hits.join(', '));
    });
    test(f + ': every external script tag is closed', function () {
        const opens = (html.match(/<script\b[^>]*\bsrc=/gi) || []).length;
        const closes = (html.match(/<\/script\s*>/gi) || []).length;
        const inline = (html.match(/<script\b(?![^>]*\bsrc=)[^>]*>/gi) || []).length;
        if (closes < opens + inline) throw new Error('script opens ' + (opens + inline) + ' but closes ' + closes);
    });
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
