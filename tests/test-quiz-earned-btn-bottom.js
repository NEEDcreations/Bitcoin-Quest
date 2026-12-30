// Quiz/quest results: "Show What You've Earned!" shows at the bottom under question 5
// as well as at the top. Both buttons call the same showQuestFinalResults(), and both
// disappear once the final results screen is shown. Runs the real quests.js in headless Chrome.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const os = require('os');

const root = path.join(__dirname, '..');

let passed = 0;
let failed = 0;
function ok(name, cond, detail) {
    if (cond) { console.log('✅ ' + name); passed++; }
    else { console.log('❌ ' + name + (detail ? ': ' + detail : '')); failed++; }
}

function findChrome() {
    const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
    return candidates.find(function (p) { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (e) { return false; } });
}

function loadPlaywright() {
    const candidates = ['playwright', '/home/box/playwright-node/node_modules/playwright', '/mnt/bot/box/playwright-node/node_modules/playwright'];
    for (const c of candidates) { try { return require(c); } catch (e) {} }
    return null;
}

const PAGE = '<!doctype html><html><body>' +
    '<div id="questModal"><div id="questInner"></div></div>' +
    '<script src="/quests.js"></' + 'script>' +
    '</body></html>';

function startServer() {
    return new Promise(function (resolve) {
        const server = http.createServer(function (req, res) {
            const url = req.url.split('?')[0];
            if (url === '/' || url === '/harness.html') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(PAGE);
                return;
            }
            if (url === '/quests.js') {
                res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
                res.end(fs.readFileSync(path.join(root, 'quests.js')));
                return;
            }
            res.writeHead(404);
            res.end('not found');
        });
        server.listen(0, '127.0.0.1', function () { resolve(server); });
    });
}

// Runs inside the page. Drives showQuest -> answer -> submitQuest, then inspects the DOM.
async function driveToReview() {
    const quest = {
        id: 'test-earned-btn',
        title: 'Test Quest',
        topicKey: null,
        questions: [0, 1, 2, 3, 4].map(function (i) {
            return { q: 'Question text ' + (i + 1), options: ['A' + i, 'B' + i, 'C' + i], answer: 1 };
        })
    };
    window.showToast = function () {};
    if (typeof window.safeJSON !== 'function') window.safeJSON = function (k, f) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? f : v; } catch (e) { return f; } };
    showQuest(quest, false);
    for (let i = 0; i < 5; i++) {
        const opt = document.getElementById('questOpt_' + i + '_' + (i === 4 ? 0 : 1));
        selectAnswer(opt, i, i === 4 ? 0 : 1);
    }
    await submitQuest();
}

function inspectReview() {
    const inner = document.getElementById('questInner');
    const earned = Array.prototype.filter.call(inner.querySelectorAll('button'), function (b) {
        return /Show What You've Earned!/.test(b.textContent);
    });
    const questions = inner.querySelector('.quest-questions');
    const qBlocks = questions ? questions.querySelectorAll('.quest-q') : [];
    const lastQ = qBlocks[qBlocks.length - 1];
    const ids = {};
    let dupIds = [];
    Array.prototype.forEach.call(document.querySelectorAll('[id]'), function (el) {
        if (ids[el.id]) dupIds.push(el.id);
        ids[el.id] = true;
    });
    const top = earned[0] || null;
    const bottom = earned[1] || null;
    const follows = function (a, b) { return !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)); };
    return {
        count: earned.length,
        questionCount: qBlocks.length,
        topInHeader: !!(top && top.closest('.quest-header')),
        topHtml: top ? top.outerHTML : null,
        bottomHtml: bottom ? bottom.outerHTML : null,
        bottomAfterQuestions: !!(bottom && follows(questions, bottom)),
        bottomAfterLastQuestion: !!(bottom && lastQ && follows(lastQ, bottom)),
        bottomNotInHeader: !!(bottom && !bottom.closest('.quest-header')),
        bottomVisible: !!(bottom && bottom.offsetParent !== null && getComputedStyle(bottom).display !== 'none'),
        topOnclick: top ? top.getAttribute('onclick') : null,
        bottomOnclick: bottom ? bottom.getAttribute('onclick') : null,
        topClass: top ? top.className : null,
        bottomClass: bottom ? bottom.className : null,
        topText: top ? top.textContent : null,
        bottomText: bottom ? bottom.textContent : null,
        submitHidden: (function () { const s = document.getElementById('questSubmitBtn'); return !s || s.style.display === 'none'; })(),
        dupIds: dupIds,
        questionsVisible: !!(questions && questions.style.display !== 'none'),
        headerText: (inner.querySelector('.quest-header') || {}).textContent || ''
    };
}

function installCounter() {
    window.__finalCalls = 0;
    const orig = window.showQuestFinalResults;
    window.showQuestFinalResults = function () {
        window.__finalCalls++;
        return orig.apply(this, arguments);
    };
}

(async function main() {
    const chrome = findChrome();
    const pw = loadPlaywright();
    if (!chrome || !pw) {
        console.log('⏭️  Skipped browser checks: ' + (!chrome ? 'no Chrome found' : 'playwright not available'));
        // Static fallback so the wiring is still checked without a browser.
        const src = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
        ok('bottom earned button is created with the same handler', /bottomBtn\.setAttribute\('onclick', 'showQuestFinalResults\(\)'\)/.test(src));
        ok('bottom earned button is removed by showQuestFinalResults', /getElementById\('questEarnedBtnBottom'\)/.test(src.slice(src.indexOf('function showQuestFinalResults'))));
        console.log('\n' + passed + ' passed, ' + failed + ' failed');
        process.exit(failed ? 1 : 0);
    }

    const server = await startServer();
    const port = server.address().port;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-earned-btn-'));
    const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
    try {
        // --- Review screen renders both buttons ---
        let page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + port + '/harness.html');
        await page.evaluate(driveToReview);
        const r = await page.evaluate(inspectReview);
        ok('review screen shows exactly 2 "Show What You\'ve Earned!" buttons', r.count === 2, 'count=' + r.count);
        ok('quest has 5 questions on the review screen', r.questionCount === 5, 'questions=' + r.questionCount);
        ok('top button is still in the quest header', r.topInHeader, r.topHtml);
        ok('top button markup unchanged', r.topHtml === '<button class="quest-done" onclick="showQuestFinalResults()" style="margin-bottom: 8px;">Show What You\'ve Earned! →</button>' ||
            r.topHtml === '<button class="quest-done" onclick="showQuestFinalResults()" style="margin-bottom:8px;">Show What You\'ve Earned! →</button>', r.topHtml);
        ok('bottom button comes after the questions block', r.bottomAfterQuestions, r.bottomHtml);
        ok('bottom button comes after question 5', r.bottomAfterLastQuestion, r.bottomHtml);
        ok('bottom button is outside the header', r.bottomNotInHeader);
        ok('bottom button is visible', r.bottomVisible);
        ok('submit button is hidden on the review screen', r.submitHidden);
        ok('both buttons use onclick="showQuestFinalResults()"', r.topOnclick === 'showQuestFinalResults()' && r.bottomOnclick === 'showQuestFinalResults()', r.topOnclick + ' / ' + r.bottomOnclick);
        ok('both buttons share the quest-done class', /\bquest-done\b/.test(r.topClass || '') && /\bquest-done\b/.test(r.bottomClass || ''), r.topClass + ' / ' + r.bottomClass);
        ok('both buttons have the same label', r.topText === r.bottomText && /Show What You've Earned!/.test(r.topText || ''), r.topText + ' / ' + r.bottomText);
        ok('no duplicate element ids', r.dupIds.length === 0, r.dupIds.join(', '));
        await page.close();

        // --- Clicking the BOTTOM button runs the same handler and cleans up both ---
        page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + port + '/harness.html');
        await page.evaluate(driveToReview);
        await page.evaluate(installCounter);
        await page.click('#questEarnedBtnBottom');
        let after = await page.evaluate(inspectReview);
        let calls = await page.evaluate(function () { return window.__finalCalls; });
        ok('clicking the bottom button calls showQuestFinalResults once', calls === 1, 'calls=' + calls);
        ok('bottom click shows the final results screen', /Continue Learning/.test(after.headerText), after.headerText);
        ok('bottom click hides the questions', !after.questionsVisible);
        ok('bottom click leaves no "Show What You\'ve Earned!" button behind', after.count === 0, 'count=' + after.count);
        ok('bottom button element is removed from the DOM', await page.evaluate(function () { return !document.getElementById('questEarnedBtnBottom'); }));
        await page.close();

        // --- Clicking the TOP button behaves the same ---
        page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + port + '/harness.html');
        await page.evaluate(driveToReview);
        await page.evaluate(installCounter);
        await page.click('.quest-header button.quest-done');
        after = await page.evaluate(inspectReview);
        calls = await page.evaluate(function () { return window.__finalCalls; });
        ok('clicking the top button calls showQuestFinalResults once', calls === 1, 'calls=' + calls);
        ok('top click shows the final results screen', /Continue Learning/.test(after.headerText), after.headerText);
        ok('top click hides the questions', !after.questionsVisible);
        ok('top click leaves no "Show What You\'ve Earned!" button behind', after.count === 0, 'count=' + after.count);
        ok('top click removes the bottom button too', await page.evaluate(function () { return !document.getElementById('questEarnedBtnBottom'); }));
        await page.close();

        // --- Retake rebuilds the modal without a leftover bottom button ---
        page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + port + '/harness.html');
        await page.evaluate(driveToReview);
        await page.click('#questEarnedBtnBottom');
        const hasRetry = await page.evaluate(function () { return !!document.querySelector('.quest-retry'); });
        if (hasRetry) {
            await page.click('.quest-retry');
            const retake = await page.evaluate(inspectReview);
            ok('retake shows a fresh quiz with no earned buttons', retake.count === 0, 'count=' + retake.count);
        } else {
            ok('retake button present after a 4/5 result', false, 'no .quest-retry');
        }
        await page.close();
    } finally {
        await browser.close();
        server.close();
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
    }

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})().catch(function (e) {
    console.log('❌ test crashed: ' + (e && e.stack || e));
    process.exit(1);
});
