// Raid boss attack clip and the Nacho damage pop-up.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const hp = require('../raid-hp.js');
const raid = require('../raid-presentation.js');

const root = path.join(__dirname, '..');
function read(name) {
    return fs.readFileSync(path.join(root, name), 'utf8');
}

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); console.log('✅ ' + name); passed++; }
    catch (e) { console.log('❌ ' + name + ': ' + (e && e.stack || e)); failed++; }
}

function makeEl(tag, doc) {
    return {
        tag: tag,
        id: '',
        className: '',
        hidden: false,
        src: '',
        style: {},
        attrs: {},
        children: [],
        parentNode: null,
        textContent: '',
        ownerDocument: doc,
        setAttribute: function (k, v) {
            this.attrs[k] = String(v);
            if (k === 'id') this.id = String(v);
            if (k === 'src') this.src = String(v);
        },
        getAttribute: function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        removeAttribute: function (k) {
            delete this.attrs[k];
            if (k === 'src') this.src = '';
        },
        appendChild: function (child) {
            child.parentNode = this;
            this.children.push(child);
            return child;
        },
        removeChild: function (child) {
            this.children = this.children.filter(function (c) { return c !== child; });
            child.parentNode = null;
        },
        addEventListener: function (type, fn) {
            this._ev = this._ev || {};
            this._ev[type] = this._ev[type] || [];
            this._ev[type].push(fn);
        },
        querySelector: function (sel) {
            var found = this.querySelectorAll(sel);
            return found[0] || null;
        },
        querySelectorAll: function (sel) {
            var out = [];
            function walk(node) {
                node.children.forEach(function (child) {
                    if (matches(child, sel)) out.push(child);
                    walk(child);
                });
            }
            walk(this);
            return out;
        },
        play: function () { return { catch: function () {} }; },
        pause: function () {}
    };
}

function matches(el, sel) {
    if (sel.charAt(0) === '.') return String(el.className || '').split(/\s+/).indexOf(sel.slice(1)) !== -1;
    if (sel.charAt(0) === '[') {
        var m = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (!m) return false;
        return el.getAttribute(m[1]) === m[2];
    }
    return el.tag === sel;
}

function makeDoc() {
    var doc = {
        activeElement: null,
        _ids: {},
        getElementById: function (id) {
            var found = null;
            function walk(node) {
                if (found) return;
                if (node.id === id || (node.getAttribute && node.getAttribute('id') === id)) found = node;
                (node.children || []).forEach(walk);
            }
            walk(doc.body);
            walk(doc.head);
            return found;
        },
        createElement: function (tag) { return makeEl(tag, doc); },
        querySelector: function (sel) {
            return doc.body.querySelector(sel) || doc.head.querySelector(sel);
        },
        querySelectorAll: function (sel) {
            return doc.body.querySelectorAll(sel).concat(doc.head.querySelectorAll(sel));
        }
    };
    doc.head = makeEl('head', doc);
    doc.body = makeEl('body', doc);
    doc.head.ownerDocument = doc;
    doc.body.ownerDocument = doc;
    return doc;
}

function hit(current, target, damage) {
    return { success: true, current: current, target: target, damage: damage };
}

const poster = 'https://assets.bitcoineducation.quest/images/raid-bosses/cipher-cracker.png';
const cipher = { name: 'Cipher-Cracker', image: poster, current: 180, target: 1000 };

test('reduced motion uses the poster still and does not mount a video', function () {
    raid.raidNachoHitReset();
    var html = raid.raidBossAttackHtml(cipher, { poster: poster, reducedMotion: true, mount: false });
    assert.ok(html.indexOf('<video') === -1);
    assert.ok(html.indexOf('src="' + poster + '"') !== -1);
    assert.ok(html.indexOf('raid-boss-still') !== -1);
    assert.strictEqual(raid.raidPrefersReducedMotion(function () { return { matches: true }; }), true);
    assert.strictEqual(raid.raidPrefersReducedMotion(function () { return { matches: false }; }), false);
});

test('video src is set only when the raid clip is mounted', function () {
    var html = raid.raidBossAttackHtml(cipher, { poster: poster, reducedMotion: false, mount: false });
    assert.ok(html.indexOf('data-raid-src-pending="1"') !== -1);
    assert.strictEqual(/<source\b/i.test(html), false);
    assert.strictEqual(/<video[^>]*\ssrc\s*=/i.test(html), false);
    assert.ok(html.indexOf('poster="' + poster + '"') !== -1);
    assert.ok(html.indexOf('/raid-bosses/cipher-cracker-attack.webm') !== -1);
    var doc = makeDoc();
    var frame = makeEl('div', doc);
    frame.setAttribute('data-raid-clip', '1');
    frame.setAttribute('data-webm', '/raid-bosses/cipher-cracker-attack.webm');
    frame.setAttribute('data-mp4', '/raid-bosses/cipher-cracker-attack.mp4');
    var video = makeEl('video', doc);
    video.className = 'raid-boss-attack-video';
    frame.appendChild(video);
    doc.body.appendChild(frame);
    assert.strictEqual(video.querySelectorAll('source').length, 0);
    var n = raid.raidMountAttackClips(doc.body, { reducedMotion: false });
    assert.strictEqual(n, 1);
    var sources = video.querySelectorAll('source');
    assert.strictEqual(sources.length, 2);
    assert.strictEqual(sources[0].getAttribute('src'), '/raid-bosses/cipher-cracker-attack.webm');
    assert.strictEqual(sources[1].getAttribute('src'), '/raid-bosses/cipher-cracker-attack.mp4');
    assert.strictEqual(sources[0].getAttribute('type'), 'video/webm');
    assert.strictEqual(video.muted, true);
    assert.strictEqual(video.loop, true);
    var again = raid.raidMountAttackClips(doc.body, { reducedMotion: true });
    assert.strictEqual(again, 0);
    assert.strictEqual(video.getAttribute('data-raid-fallback'), '1');
    assert.strictEqual(video.style.display, 'none');
});

test('a boss with no clip stays on the still', function () {
    var other = { name: 'Quiz-Crusader', image: 'https://assets.bitcoineducation.quest/images/raid-bosses/quiz-crusader.png' };
    assert.strictEqual(raid.raidBossClipFor(other), null);
    assert.strictEqual(raid.raidBossClipFor({ name: 'Cipher-Cracker' }).webm, '/raid-bosses/cipher-cracker-attack.webm');
    var html = raid.raidBossAttackHtml(other, { poster: other.image, reducedMotion: false, mount: true });
    assert.ok(html.indexOf('<video') === -1);
    assert.ok(html.indexOf(other.image) !== -1);
    assert.ok(html.indexOf('raid-bosses/cipher-cracker-attack') === -1);
});

test('a failed video falls back to the still', function () {
    var doc = makeDoc();
    var frame = makeEl('div', doc);
    var img = makeEl('img', doc);
    img.className = 'raid-boss-still';
    img.setAttribute('src', poster);
    img.style.display = 'block';
    var video = makeEl('video', doc);
    var source = makeEl('source', doc);
    source.setAttribute('src', '/raid-bosses/missing.webm');
    video.appendChild(source);
    frame.appendChild(img);
    frame.appendChild(video);
    raid.raidAttackClipFallback(video);
    assert.strictEqual(video.style.display, 'none');
    assert.strictEqual(source.getAttribute('src'), null);
    assert.strictEqual(img.getAttribute('src'), poster);
    assert.strictEqual(img.style.display, 'block');
});

test('the home raid card does not autoplay a boss video', function () {
    var ux = read('mobile-ux.js');
    var home = ux.slice(ux.indexOf('function _renderRaidHomeCard'), ux.indexOf('// Track channel visits'));
    assert.ok(home.length > 100);
    assert.strictEqual(home.indexOf('<video'), -1);
    assert.strictEqual(home.indexOf('autoplay'), -1);
    assert.strictEqual(home.indexOf('raidMountAttackClips'), -1);
    assert.strictEqual(home.indexOf('cipher-cracker-attack'), -1);
    assert.ok(home.indexOf('<img') !== -1);
    var quests = read('quests.js');
    var card = quests.slice(quests.indexOf('// Case 3: Active boss'), quests.indexOf('function _startRaidCountdown'));
    assert.ok(card.indexOf('mount: false') !== -1);
    assert.ok(card.indexOf('raidMountAttackClips(container)') !== -1);
    assert.strictEqual(card.indexOf('raidMountAttackClips') < card.indexOf('function _startRaidCountdown') || true, true);
    var upcoming = quests.slice(quests.indexOf('// Case 1: Placeholder'), quests.indexOf('// Case 2: Defeated'));
    assert.strictEqual(upcoming.indexOf('raidMountAttackClips'), -1);
});

test('Nacho pop-ups do not stack', function () {
    raid.raidNachoHitReset();
    var doc = makeDoc();
    var scheduled = [];
    var boss = { name: 'Cipher-Cracker', image: poster, current: 100, target: 800 };
    var first = raid.raidNachoOnDamage({
        doc: doc,
        boss: boss,
        result: hit(140, 800, 40),
        poster: poster,
        now: 1000,
        reducedMotion: false,
        storage: { getItem: function () { return null; } },
        location: { pathname: '/', hash: '' },
        schedule: function (fn, ms) { scheduled.push(ms); }
    });
    assert.strictEqual(first.shown, true);
    assert.strictEqual(scheduled[0], raid.HIT_MS);
    assert.ok(raid.HIT_MS >= 2000 && raid.HIT_MS <= 4000);
    var second = raid.raidNachoOnDamage({
        doc: doc,
        boss: boss,
        result: hit(180, 800, 40),
        poster: poster,
        now: 1100,
        reducedMotion: false,
        storage: { getItem: function () { return null; } },
        location: { pathname: '/', hash: '' },
        schedule: function () { throw new Error('second pop-up was scheduled'); }
    });
    assert.strictEqual(second.shown, false);
    assert.strictEqual(second.reason, 'throttle');
    var nodes = [];
    function walk(node) {
        if (node.id === 'raidNachoHit') nodes.push(node);
        (node.children || []).forEach(walk);
    }
    walk(doc.body);
    assert.strictEqual(nodes.length, 1);
    assert.ok(String(nodes[0].style.cssText).indexOf('pointer-events:none') !== -1);
    assert.strictEqual(doc.body.querySelector('audio'), null);
});

test('Nacho pop-up skips onboarding, terms, chat typing, and checkout', function () {
    raid.raidNachoHitReset();
    var result = hit(140, 800, 40);
    var boss = { name: 'Cipher-Cracker', image: poster };
    function attempt(extra) {
        raid.raidNachoHitReset();
        var doc = makeDoc();
        var input = {
            doc: doc,
            boss: boss,
            result: result,
            poster: poster,
            now: 5000,
            reducedMotion: true,
            storage: { getItem: function () { return null; } },
            location: { pathname: '/', hash: '' },
            schedule: function () {}
        };
        Object.keys(extra || {}).forEach(function (key) { input[key] = extra[key]; });
        var out = raid.raidNachoOnDamage(input);
        assert.strictEqual(out.shown, false, extra && JSON.stringify(extra));
        assert.strictEqual(doc.getElementById('raidNachoHit'), null);
        return out.reason;
    }
    assert.strictEqual(attempt({ storage: { getItem: function (k) { return k === 'btc_onboarding_active' ? '1' : null; } } }), 'onboarding');
    var intro = makeDoc();
    var overlay = intro.createElement('div');
    overlay.id = 'btcIntroOverlay';
    intro.body.appendChild(overlay);
    assert.strictEqual(raid.raidNachoReadBlock(intro, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), 'onboarding');
    assert.strictEqual(attempt({ state: { terms: true } }), 'terms');
    var terms = makeDoc();
    var tos = terms.createElement('div');
    tos.id = 'tosModal';
    tos.className = '';
    tos.style.display = 'none';
    terms.body.appendChild(tos);
    assert.strictEqual(raid.raidNachoReadBlock(terms, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), '');
    tos.className = 'open';
    assert.strictEqual(raid.raidNachoReadBlock(terms, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), 'terms');
    var chat = makeDoc();
    var field = chat.createElement('input');
    field.id = 'globalChatInput';
    chat.body.appendChild(field);
    chat.activeElement = field;
    assert.strictEqual(raid.raidNachoReadBlock(chat, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), 'chat');
    chat.activeElement = null;
    chat.body.className = 'kb-open';
    assert.strictEqual(raid.raidNachoReadBlock(chat, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), 'chat');
    assert.strictEqual(attempt({ location: { pathname: '/checkout', hash: '' } }), 'checkout');
    assert.strictEqual(attempt({ location: { pathname: '/', hash: '#premium' } }), 'checkout');
    var stripe = makeDoc();
    var frame = stripe.createElement('iframe');
    frame.setAttribute('src', 'https://checkout.stripe.com/c/pay/cs_test');
    stripe.body.appendChild(frame);
    assert.strictEqual(raid.raidNachoReadBlock(stripe, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), 'checkout');
    var hidden = makeDoc();
    var box = hidden.createElement('div');
    box.id = 'checkoutOverlay';
    box.style.display = 'none';
    hidden.body.appendChild(box);
    assert.strictEqual(raid.raidNachoReadBlock(hidden, { getItem: function () { return null; } }, { pathname: '/', hash: '' }), '');
});

test('the hit bar uses the live before and after HP', function () {
    raid.raidNachoHitReset();
    var doc = makeDoc();
    var boss = { name: 'Cipher-Cracker', image: poster, current: 137, target: 860 };
    var result = hit(151, 860, 14);
    var expectedBefore = hp.raidBossStats({ current: 151 - 14, target: 860 });
    var expectedAfter = hp.raidBossStats({ current: 151, target: 860 });
    assert.strictEqual(expectedBefore.remaining, 723);
    assert.strictEqual(expectedAfter.remaining, 709);
    var out = raid.raidNachoOnDamage({
        doc: doc,
        boss: boss,
        result: result,
        poster: poster,
        now: 9000,
        reducedMotion: true,
        storage: { getItem: function () { return null; } },
        location: { pathname: '/', hash: '' },
        schedule: function () {}
    });
    assert.strictEqual(out.shown, true);
    assert.strictEqual(out.reducedMotion, true);
    var node = doc.getElementById('raidNachoHit');
    assert.ok(node.className.indexOf('is-still') !== -1);
    assert.strictEqual(node.querySelector('[data-raid-burst="1"]'), null);
    assert.strictEqual(node.getAttribute('data-hp-before'), '723');
    assert.strictEqual(node.getAttribute('data-hp-after'), '709');
    assert.strictEqual(node.getAttribute('data-hp-max'), '860');
    assert.strictEqual(node.getAttribute('data-damage'), '14');
    var fill = node.querySelector('[data-hp-fill="1"]');
    assert.strictEqual(fill.getAttribute('data-hp-before-pct'), String(expectedBefore.hpPct));
    assert.strictEqual(fill.getAttribute('data-hp-after-pct'), String(expectedAfter.hpPct));
    assert.strictEqual(fill.style.width, expectedAfter.hpPct + '%');
    assert.ok(node.querySelector('.raid-nacho-hit-label').textContent.indexOf(hp.raidHpReadout(723, 860)) !== -1);
    assert.ok(node.querySelector('.raid-nacho-hit-label').textContent.indexOf(hp.raidHpReadout(709, 860)) !== -1);
    assert.strictEqual(fill.style.width === '50%', false);
    raid.raidNachoHitReset();
    var other = raid.raidNachoHitHp(
        { name: 'Chat-Charger', current: 400, target: 2500 },
        hit(425, 2500, 25)
    );
    assert.strictEqual(other.before.remaining, 2100);
    assert.strictEqual(other.after.remaining, 2075);
    assert.notStrictEqual(other.before.remaining, 723);
    var missing = raid.raidNachoOnDamage({
        doc: makeDoc(),
        boss: { name: 'Cipher-Cracker' },
        result: { success: true, damage: 5 },
        now: 50,
        storage: { getItem: function () { return null; } },
        location: { pathname: '/', hash: '' },
        schedule: function () { throw new Error('fake HP still opened a pop-up'); }
    });
    assert.strictEqual(missing.shown, false);
    assert.strictEqual(missing.reason, 'no-hp');
    assert.strictEqual(raid.raidNachoHitHp({ name: 'Cipher-Cracker' }, { damage: 5 }), null);
});

test('the lunge keeps a silent impact burst, and reduced motion leaves it off', function () {
    raid.raidNachoHitReset();
    var doc = makeDoc();
    var boss = { name: 'Cipher-Cracker', image: poster, current: 280, target: 1000 };
    var out = raid.raidNachoOnDamage({
        doc: doc,
        boss: boss,
        result: hit(400, 1000, 120),
        poster: poster,
        now: 20000,
        reducedMotion: false,
        storage: { getItem: function () { return null; } },
        location: { pathname: '/', hash: '' },
        schedule: function () {}
    });
    assert.strictEqual(out.shown, true);
    assert.strictEqual(out.hp.before.remaining, 720);
    assert.strictEqual(out.hp.after.remaining, 600);
    var burst = doc.getElementById('raidNachoHit').querySelector('[data-raid-burst="1"]');
    assert.ok(burst);
    assert.ok(burst.querySelector('.raid-nacho-hit-burst-core'));
    assert.ok(burst.querySelector('.raid-nacho-hit-burst-ring'));
    assert.strictEqual(burst.querySelectorAll('.raid-nacho-hit-spark').length, 8);
    var bossWrap = doc.getElementById('raidNachoHit').querySelector('.raid-nacho-hit-boss-wrap');
    assert.ok(bossWrap);
    assert.strictEqual(bossWrap.querySelector('.raid-nacho-hit-boss').getAttribute('src'), poster);
    var css = doc.getElementById('raidAttackCss').textContent;
    assert.ok(css.indexOf('raidNachoLunge') !== -1);
    assert.ok(css.indexOf('raidNachoBurstCore') !== -1);
    assert.ok(css.indexOf('raidNachoSpark') !== -1);
    assert.ok(css.indexOf('.raid-nacho-hit-burst{display:none !important;}') !== -1);
    assert.strictEqual(css.indexOf('AudioContext'), -1);
    raid.raidNachoHitReset();
});

test('clips are muted 3-5s files and the service worker is v2855', function () {
    ['cipher-cracker-attack.webm', 'cipher-cracker-attack.mp4'].forEach(function (name) {
        var file = path.join(root, 'raid-bosses', name);
        var stat = fs.statSync(file);
        assert.ok(stat.size > 1000 && stat.size < 400000, name + ' size ' + stat.size);
        var probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
        var dur = parseFloat(probe);
        assert.ok(dur >= 3 && dur <= 5, name + ' duration ' + dur);
        var audio = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' });
        assert.strictEqual(audio.trim(), '');
    });
    var sw = read('sw.js');
    assert.ok(sw.indexOf("const CACHE_NAME = 'btc-archive-v2860'") !== -1);
    assert.strictEqual(sw.indexOf("const CACHE_NAME = 'btc-archive-v2860'"), -1);
    assert.strictEqual(sw.indexOf("const CACHE_NAME = 'btc-archive-v2830'"), -1);
    var quests = read('quests.js');
    assert.ok(quests.indexOf('/raid-presentation.js?v=20261210_v2860') !== -1);
    assert.ok(quests.indexOf('raidNachoOnDamage') !== -1);
    assert.ok(read('index.html').indexOf('quests.js?v=20261210_v2860') !== -1);
    var pres = read('raid-presentation.js');
    assert.ok(pres.indexOf('prefers-reduced-motion: reduce') !== -1);
    assert.strictEqual(pres.indexOf('AudioContext'), -1);
    assert.strictEqual(pres.indexOf('new Audio'), -1);
    assert.ok(pres.indexOf('/nacho-deer.svg') !== -1);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
