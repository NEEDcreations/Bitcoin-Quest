// Channel 22 "BQ Originals": Premium-only, Originals-only, after stations 0-21.
// Ported from Mini Rufus's Dec 3 draft onto feat/premium-checkout (Dec 17).
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

let passed = 0;
let failed = 0;
const pendingTests = [];
function test(name, fn) {
    try {
        const r = fn();
        if (r && typeof r.then === 'function') {
            pendingTests.push(r.then(function () { console.log('✅ ' + name); passed++; }, function (err) { console.log('❌ ' + name + ': ' + err.message); failed++; }));
            return;
        }
        console.log('✅ ' + name);
        passed++;
    } catch (err) {
        console.log('❌ ' + name + ': ' + err.message);
        failed++;
    }
}
function flush() { return new Promise(function (resolve) { setImmediate(resolve); }); }
// Signed-link stub for getCh22MediaUrl: returns links on random-looking keys.
const signedCalls = [];
function signedStub(opts) {
    opts = opts || {};
    return {
        functions: function () {
            return {
                httpsCallable: function (name) {
                    return function (data) {
                        signedCalls.push({ name: name, data: data });
                        if (name !== 'getCh22MediaUrl') return Promise.resolve({ data: { access: 'premium' } });
                        if (opts.deny) return Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' }));
                        const n = String(parseInt(String(data.videoId).slice(-2), 10) || 0);
                        const hex = (n.toString(16) + 'abcdef').slice(0, 1).repeat(32);
                        const exp = Math.floor(Date.now() / 1000) + 900;
                        const sig = 'c'.repeat(64);
                        return Promise.resolve({ data: {
                            videoId: data.videoId,
                            mediaUrl: 'https://media.bitcoineducation.quest/o/' + hex + '.mp4?exp=' + exp + '&sig=' + sig,
                            captionsVtt: 'https://media.bitcoineducation.quest/o/' + hex + '.vtt?exp=' + exp + '&sig=' + sig,
                            expiresAtMs: exp * 1000
                        } });
                    };
                }
            };
        }
    };
}

const tv = read('timechain-tv.js');
const watch = read('tctv-watch.js');
const ch22 = read('tctv-bq-originals-channel.js');
const catalogSrc = read('tctv-ch22-catalog.js');
const html = read('index.html');
const html404 = read('404.html');
const sw = read('sw.js');
const worker = read('workers/seo-router/worker.js');
const firebase = read('firebase.json');

function catalogStations() {
    const start = tv.indexOf('var i=[');
    const end = tv.indexOf('],t=null,e=!1');
    assert.ok(start >= 0 && end > start, 'catalog bounds');
    const body = tv.slice(start, end + 1);
    const re = /\{id:"([^"]+)",name:"([^"]+)"/g;
    const out = [];
    let m;
    while ((m = re.exec(body))) out.push({ id: m[1], name: m[2] });
    return out;
}

function loadApi(opts) {
    opts = opts || {};
    const currentUser = Object.prototype.hasOwnProperty.call(opts, 'currentUser') ? opts.currentUser : null;
    const originals = opts.originals || [];
    const sb = {
        currentUser: currentUser,
        isPremium: opts.isPremiumFn || function () {
            return !!(sb.currentUser && sb.currentUser.premium && sb.currentUser.premium.active === true);
        },
        _tctvOriginals: {
            list: function () { return originals.slice(); },
            isOriginal: function (id) {
                return originals.some(function (v) { return v.id === id; });
            }
        },
        _tctvCh22Catalog: opts.catalogApi || undefined,
        tctvCurrentStation: function () { return sb._currentStation || ''; },
        tctvGetStation: function (id) {
            return sb._stations.filter(function (s) { return s.id === id; })[0] || null;
        },
        switchStation: opts.switchStation,
        tctvOpenGuide: opts.tctvOpenGuide,
        renderTimechainTV: opts.renderTimechainTV,
        bqOpenPremium: opts.bqOpenPremium,
        _stations: opts.stations || [{ id: 'bq-originals', name: 'BQ Originals', videos: [], premium: true }],
        _currentStation: opts.station || '',
        document: opts.document,
        console: console,
        setInterval: function () { return 0; },
        clearInterval: function () {},
        setTimeout: function (fn) { return 0; },
        clearTimeout: function () {}
    };
    if (!sb.document) {
        sb.document = {
            getElementById: function () { return null; },
            querySelector: function () { return null; },
            querySelectorAll: function () { return []; },
            createElement: function () {
                return { style: {}, setAttribute: function () {}, addEventListener: function () {}, appendChild: function () {} };
            },
            addEventListener: function () {},
            head: { appendChild: function () {} },
            documentElement: { appendChild: function () {} }
        };
    }
    // These Premium-lock tests run as if channel 22 has launched (Jan 3 gate open).
    sb.tctvCh22CopyLive = function () { return true; };
    sb.window = sb;
    sb.global = sb;
    vm.createContext(sb);
    if (opts.loadCatalog) vm.runInContext(catalogSrc, sb);
    vm.runInContext(ch22, sb);
    return sb;
}

function loadCatalog() {
    const sb = { console: console };
    vm.createContext(sb);
    vm.runInContext(catalogSrc, sb);
    return sb._tctvCh22Catalog;
}

test('catalog puts BQ Originals at index 22 after the 22 existing stations', function () {
    const stations = catalogStations();
    assert.strictEqual(stations.length, 23);
    assert.strictEqual(stations[0].id, 'pleb-underground');
    assert.strictEqual(stations[21].id, 'tutorials');
    assert.strictEqual(stations[22].id, 'bq-originals');
    assert.strictEqual(stations[22].name, 'BQ Originals');
    assert.ok(tv.includes('id:"bq-originals",name:"BQ Originals"'));
    assert.ok(tv.includes('premium:!0,videos:[]'));
});

test('existing channel numbers 0-21 stay on the same station ids', function () {
    const stations = catalogStations();
    const expected = [
        'pleb-underground', 'ai-nostr', 'art-philosophy', 'orange-pill', 'conferences-events',
        'culture-travel', 'dev-privacy-nodes', 'history', 'economics-money', 'freedom-sovereignty',
        'health-fitness', 'kids-family', 'lightning', 'memes-comedy', 'mining', 'music', 'news',
        'podcasts-debates', 'politics-regulation', 'saylor', 'future-predictions', 'tutorials'
    ];
    assert.deepStrictEqual(stations.slice(0, 22).map(function (s) { return s.id; }), expected);
});

test('player helpers and Premium playback hook are in timechain-tv.js', function () {
    assert.ok(tv.includes('function tctvCh22Ok()'));
    assert.ok(tv.includes('window.tctvGetStation=function(id)'));
    assert.ok(tv.includes('function tctvStepUnlocked('));
    assert.ok(tv.includes('function tctvSurfCandidates('));
    assert.ok(tv.includes('tctvSurfCandidates(e)'));
    assert.ok(tv.includes('else if(e==="bq-originals")'));
    assert.ok(tv.includes('window._tctvOnBqOriginalsTune'));
    assert.ok(tv.includes('i==="bq-originals"&&!tctvCh22Ok())return;'));
    assert.ok(tv.includes('station==="bq-originals"&&!tctvCh22Ok())return;'));
    assert.ok(tv.includes("'+i.length+' channels · click any channel to tune in"));
    assert.ok(tv.includes('window._tctvInstallCh22'));
});

test('swipe and the remote skip a locked BQ Originals station', function () {
    const start = tv.indexOf('function tctvCh22Ok');
    const surf = tv.indexOf('function tctvSurfCandidates');
    const end = tv.indexOf('function o(i){try{localStorage.setItem("tctv_lastStation",i)}');
    assert.ok(start > 0 && surf > start && end > surf);
    const src = tv.slice(start, end);
    const i = [
        { id: 'tutorials' },
        { id: 'bq-originals' },
        { id: 'pleb-underground' }
    ];
    function run(unlocked, from, dir) {
        const sb = { i: i, window: { tctvCh22Unlocked: function () { return unlocked; } } };
        vm.createContext(sb);
        vm.runInContext(src + '\nthis._step=tctvStepUnlocked;this._surf=tctvSurfCandidates;', sb);
        return {
            step: sb._step(from, dir),
            surf: sb._surf(from)
        };
    }
    const lockedNext = run(false, 'tutorials', 1);
    assert.strictEqual(lockedNext.step.id, 'pleb-underground', 'swipe skips locked ch22');
    assert.deepStrictEqual(lockedNext.surf.map(function (s) { return s.id; }), ['pleb-underground']);
    const unlockedNext = run(true, 'tutorials', 1);
    assert.strictEqual(unlockedNext.step.id, 'bq-originals');
    assert.ok(unlockedNext.surf.some(function (s) { return s.id === 'bq-originals'; }));
});

test('isPremium() and the users.premium mirror both unlock; anything else stays locked', function () {
    const lockedOut = loadApi({ currentUser: null });
    assert.strictEqual(lockedOut._tctvCh22.isUnlocked(), false);
    const guest = loadApi({ currentUser: { uid: 'x', isAnonymous: true } });
    assert.strictEqual(guest._tctvCh22.isUnlocked(), false);
    const inactive = loadApi({ currentUser: { premium: { active: false } } });
    assert.strictEqual(inactive._tctvCh22.isUnlocked(), false);
    const mirrored = loadApi({ currentUser: { premium: { active: true } } });
    assert.strictEqual(mirrored._tctvCh22.isUnlocked(), true);
    const viaFn = loadApi({ currentUser: null, isPremiumFn: function () { return true; } });
    assert.strictEqual(viaFn._tctvCh22.isUnlocked(), true);
});

test('entitlement loading late unlocks; expiry mid-watch locks again', function () {
    const sb = loadApi({ currentUser: null, station: 'bq-originals' });
    assert.strictEqual(sb._tctvCh22.isUnlocked(), false);
    assert.strictEqual(sb._tctvCh22.onLockedChannel(), true);
    sb.currentUser = { premium: { active: true } };
    assert.strictEqual(sb._tctvCh22.isUnlocked(), true);
    assert.strictEqual(sb._tctvCh22.onLockedChannel(), false);
    sb.currentUser = { premium: { active: false } };
    assert.strictEqual(sb._tctvCh22.isUnlocked(), false);
    assert.strictEqual(sb._tctvCh22.onLockedChannel(), true);
});

test('the channel plays only Originals from tctv-originals.js, not the YouTube catalog', function () {
    const sb = loadApi({
        currentUser: { premium: { active: true } },
        originals: [
            { id: 'stream_one', title: 'First Original', durationSeconds: 720, mediaUrl: 'https://media.bitcoineducation.quest/one.mp4' },
            { id: 'stream_two', title: 'Second Original', duration: 90, mediaUrl: 'https://media.bitcoineducation.quest/two.mp4' }
        ]
    });
    const videos = sb._tctvCh22.originalsAsVideos();
    assert.strictEqual(videos.length, 2);
    assert.strictEqual(videos[0].id, 'stream_one');
    assert.strictEqual(videos[0].title, 'First Original');
    assert.strictEqual(videos[0].duration, 720);
    assert.strictEqual(videos[1].id, 'stream_two');
    assert.strictEqual(videos[1].duration, 90);
    sb._tctvCh22.fillCatalog();
    const station = sb.tctvGetStation('bq-originals');
    assert.strictEqual(station.videos.length, 2);
    assert.strictEqual(station.videos[0].id, 'stream_one');
});

test('an empty Originals list stays empty and does not invent YouTube ids', function () {
    const sb = loadApi({ currentUser: { premium: { active: true } }, originals: [] });
    assert.strictEqual(sb._tctvCh22.originalsAsVideos().length, 0);
    sb._tctvCh22.fillCatalog();
    assert.strictEqual(sb.tctvGetStation('bq-originals').videos.length, 0);
});

test('tctv-watch.js never arms a heartbeat while channel 22 is locked', function () {
    assert.ok(watch.includes('function ch22Blocked()'));
    assert.ok(watch.includes("typeof window.tctvCh22Locked === 'function' && window.tctvCh22Locked() === true"));
    const eligible = watch.indexOf('function isEligiblePlayback()');
    const blockedInEligible = watch.indexOf('if (ch22Blocked()) return false;', eligible);
    assert.ok(blockedInEligible > eligible && blockedInEligible < eligible + 200);
    const send = watch.indexOf('function sendHeartbeat()');
    assert.ok(watch.indexOf('if (ch22Blocked()) return;', send) > send);
    assert.ok(watch.includes('|| ch22Blocked())'));
});

test('deep links can resolve bq-originals as station 22', function () {
    assert.ok(tv.includes('window.tctvApplyDeepChannel=function(id)'));
    const stations = catalogStations();
    assert.strictEqual(stations[22].id, 'bq-originals');
    // tctvApplyDeepChannel walks i by id, so index 22 is reachable as "bq-originals"
    // and as channel number 22 via tctvDirectChannel (0-based i.length).
    assert.ok(tv.includes('window.tctvDirectChannel=function(t)'));
});

test('sw.js is untouched (Rufus assigns SW versions) and the new scripts are loaded', function () {
    assert.strictEqual(html, html404);
    assert.ok(html.includes('tctv-ch22-catalog.js?v=20261230_ch22_signed'));
    assert.ok(html.includes('tctv-bq-originals-channel.js?v=20261230_ch22_signed'));
    // Catalog loads before the channel script.
    assert.ok(html.indexOf('tctv-ch22-catalog.js') < html.indexOf('tctv-bq-originals-channel.js'));
    assert.ok(/const CACHE_NAME = 'btc-archive-v\d+'/.test(sw));
});

test('CSP allows the Cloudflare Stream hosts Phil approved (Dec 17): worker and both firebase.json headers', function () {
    const directives = function (csp) {
        // Directives are separated by ';' in firebase.json; in the worker source
        // each piece is its own string, so split on directive names instead.
        const names = ['default-src', 'script-src', 'style-src', 'font-src', 'img-src', 'connect-src', 'frame-src', 'media-src', 'object-src', 'base-uri', 'form-action', 'worker-src', 'frame-ancestors'];
        const flat = csp.replace(/;/g, ' ').trim().split(/\s+/);
        const out = {};
        let cur = null;
        flat.forEach(function (tok) {
            if (names.indexOf(tok) >= 0) { cur = tok; out[cur] = out[cur] || []; }
            else if (cur) out[cur].push(tok);
        });
        return out;
    };
    const check = function (csp, label) {
        const d = directives(csp);
        assert.ok(d['script-src'] && d['script-src'].indexOf('https://embed.cloudflarestream.com') >= 0, label + ' script-src');
        ['https://iframe.videodelivery.net', 'https://embed.cloudflarestream.com', 'https://*.cloudflarestream.com'].forEach(function (h) {
            assert.ok(d['frame-src'] && d['frame-src'].indexOf(h) >= 0, label + ' frame-src ' + h);
        });
        assert.ok((d['media-src'] || []).includes('https://media.bitcoineducation.quest'), label + ' media-src R2');
        assert.ok((d['connect-src'] || []).includes('https://media.bitcoineducation.quest'), label + ' connect-src R2 captions');
        // Stream itself still does not need connect-src.
        assert.strictEqual((d['connect-src'] || []).some(function (h) { return /cloudflarestream|videodelivery/.test(h); }), false, label + ' connect-src');
        assert.strictEqual(d['script-src'].indexOf('https://iframe.videodelivery.net'), -1, label + ' script-src only gets the SDK host');
    };
    const src = worker.slice(worker.indexOf('function buildCSP'));
    const body = src.slice(0, src.indexOf(".join('; ')")).split('\n').filter(function (l) { return l.trim().indexOf('//') !== 0; }).join('\n');
    const csp = (body.match(/["`]([^"`]*)["`]/g) || []).map(function (x) { return x.slice(1, -1); }).join(' ');
    check(csp, 'seo-router');
    const headers = JSON.parse(firebase).hosting;
    const list = [];
    (Array.isArray(headers) ? headers : [headers]).forEach(function (h) {
        (h.headers || []).forEach(function (rule) {
            (rule.headers || []).forEach(function (kv) { if (kv.key === 'Content-Security-Policy') list.push(kv.value); });
        });
    });
    assert.strictEqual(list.length, 2, 'two CSP headers in firebase.json');
    list.forEach(function (c, i) { check(c, 'firebase.json #' + (i + 1)); });
});

test('the entitlement helper matches utils.js isPremium() from #322', function () {
    const utils = read('utils.js');
    // #322 form, or the #506 form where isPremium() = hasPremiumPerk() and the
    // paid mirror check moved to isPaidPremium().
    assert.ok(utils.includes('currentUser && currentUser.premium && currentUser.premium.active === true') ||
        (utils.includes('function isPaidPremium(user)') && utils.includes('return !!(u && u.premium && u.premium.active === true);')));
    assert.ok(ch22.includes('user.premium && user.premium.active === true'));
    assert.ok(ch22.includes('typeof isPremium === \'function\' && isPremium()'));
});


const EXPECTED_ORIGINALS = [
    ['bq-originals-01', 'What Bitcoin Is, and the Whitepaper', 635],
    ['bq-originals-02', '21 Million, and Why Bitcoin Only', 674],
    ['bq-originals-03', 'Nodes Check the Rules; Mining Secures Them', 621],
    ['bq-originals-04', 'Lightning, and How a Lightning Node Works', 634],
    ['bq-originals-05', 'Hold Your Own Keys, and Privacy', 655]
];

function channelDom() {
    const nodes = {};
    function make(tag) {
        return {
            tagName: String(tag || '').toUpperCase(),
            style: {}, children: [], paused: true, muted: false, playbackRate: 1,
            track: { mode: 'disabled' },
            emit: function (name) { (this.listeners[name] || []).forEach(function (fn) { fn({ preventDefault: function () {} }); }); },
            listeners: {},
            play: function () { this.paused = false; return Promise.resolve(); },
            pause: function () { this.paused = true; },
            load: function () { this.reloaded = true; },
            setAttribute: function () {}, getAttribute: function () { return null; },
            removeAttribute: function (name) { if (name === 'src') delete this[name]; }, addEventListener: function (name, fn) { (this.listeners[name] || (this.listeners[name] = [])).push(fn); },
            appendChild: function (c) {
                c.parentNode = this;
                this.children.push(c);
                if (c.id) nodes[c.id] = c;
                return c;
            },
            removeChild: function (c) {
                this.children = this.children.filter(function (x) { return x !== c; });
                if (nodes[c.id] === c) delete nodes[c.id];
                c.parentNode = null;
            }
        };
    }
    nodes['tctv-video-container'] = make();
    return {
        nodes: nodes,
        getElementById: function (id) { return nodes[id] || null; },
        querySelector: function () { return null; },
        querySelectorAll: function () { return []; },
        createElement: make, addEventListener: function () {},
        head: make(), body: make(), documentElement: make()
    };
}

test('the five new Originals are listed with their titles and durations', function () {
    const cat = loadCatalog();
    const added = cat.list().filter(function (e) { return /^bq-originals-0[1-5]$/.test(e.id); });
    assert.deepStrictEqual(Array.from(added, function (e) { return [e.id, e.title, e.durationSeconds]; }), EXPECTED_ORIGINALS);
    added.forEach(function (e) {
        assert.strictEqual(e.kind, 'full');
        assert.strictEqual(e.youtubeId, '');
        assert.strictEqual(e.rightsPending, false);
        assert.strictEqual(e.aspect, '16:9');
    });
    const uploaded = added.filter(function (e) { return e.hosted === true; });
    assert.strictEqual(uploaded.length, 5);
    const client = require(path.join(root, 'tctv-originals.js'));
    const server = require(path.join(root, 'functions/src/tctvOriginals.js'));
    const gate = require(path.join(root, 'functions/src/tctvCh22Gate.js'));
    uploaded.forEach(function (e) {
        assert.strictEqual(e.streamUid, '');
        // Signed links: the catalog keeps no media or caption URLs (keys live server-side).
        assert.strictEqual(e.mediaUrl, undefined);
        assert.strictEqual(e.captionsVtt, undefined);
        assert.strictEqual(e.captionsLang, 'en');
        [client, server].forEach(function (allow) {
            const o = allow.list().find(function (x) { return x.id === e.id; });
            assert.ok(o, e.id + ' is allowed for watch credit');
            assert.strictEqual(o.mediaUrl, undefined);
            assert.strictEqual(o.captionsVtt, undefined);
            assert.strictEqual(o.hosted, true);
            assert.strictEqual(o.durationSeconds, e.durationSeconds);
            assert.strictEqual(o.rights, 'BQ');
        });
        const nowMs = Date.parse('2027-01-03T05:00:00Z');
        const credit = gate.ch22CreditCheck({
            station: 'bq-originals', videoId: e.id, nowMs: nowMs, access: 'premium',
            entitlement: { subscriptionUntilMs: nowMs + 86400000, subscriptionPlan: 'monthly' }
        });
        assert.strictEqual(credit.allowed, true, e.id + ': ' + credit.reason);
        assert.strictEqual(gate.ch22CreditCheck({ station: 'bq-originals', videoId: e.id, nowMs: nowMs, access: 'premium' }).allowed, false);
    });
    assert.strictEqual(new Set(uploaded.map(function (e) { return e.id; })).size, 5);
});

test('the built-in catalog retains older entries and plays only hosted videos', function () {
    const cat = loadCatalog();
    const all = cat.list();
    const clips = all.filter(function (e) { return e.kind === 'clip'; });
    const fulls = all.filter(function (e) { return e.kind === 'full'; });
    assert.strictEqual(all.length, 40);
    assert.strictEqual(clips.length, 21);
    assert.strictEqual(fulls.length, 19);
    clips.forEach(function (c) {
        assert.strictEqual(c.streamUid, '', c.id + ' must wait for a Stream id');
        assert.strictEqual(c.youtubeId, '');
        assert.strictEqual(c.sourceBot, 'Video Editor');
        assert.ok(c.parentId, c.id + ' needs a parent video');
        assert.ok(c.captionsVtt.indexOf('clips/') === 0);
        assert.strictEqual(c.aspect, '9:16');
    });
    assert.deepStrictEqual(Array.from(cat.playable(), function (e) { return e.id; }),
        Array.from(all).filter(function (e) { return (e.hosted === true || e.mediaUrl) && !e.rightsPending; }).map(function (e) { return e.id; }));
    cat.playable().forEach(function (e) {
        assert.strictEqual(cat.playbackSource(e), 'r2');
        assert.strictEqual(cat.playbackId(e), e.id);
    });
    all.filter(function (e) { return e.youtubeId && !e.mediaUrl; }).forEach(function (e) {
        assert.strictEqual(cat.isPlayable(e), false, e.id);
        assert.strictEqual(cat.playbackSource(e), '');
        assert.strictEqual(cat.playbackId(e), '');
    });
    assert.strictEqual(cat.isPlayable({ id: 'pending', mediaUrl: 'https://media.bitcoineducation.quest/pending.mp4', rightsPending: true }), false);
    ['', 'stream-id', 'https://www.youtube.com/video.mp4', 'https://pub-example.r2.dev/a.mp4',
        'https://media.bitcoineducation.quest.example.com/a.mp4',
        'https://media.bitcoineducation.quest/../a.mp4', 'http://media.bitcoineducation.quest/a.mp4'
    ].forEach(function (url) {
        assert.strictEqual(cat.isPlayable({ id: 'bad', mediaUrl: url, youtubeId: 'zOQetZgXz48' }), false, url);
    });
    const off = clips.filter(function (c) { return c.captionsDefaultOff; }).map(function (c) { return c.id; }).sort();
    assert.strictEqual(off.join(','), 'DR-1,ES-1,FT-1,SF-1,SH-1,SH-2,SH-3,YL-1');
    const pending = all.filter(function (e) { return e.rightsPending; }).map(function (e) { return e.id; }).sort();
    assert.strictEqual(pending.join(','), 'YL-1,yellow-style-meme-short');
});

test('the channel plays five hosted Originals and never YouTube', async function () {
    const dom = channelDom();
    const api = loadCatalog();
    const client = require(path.join(root, 'tctv-originals.js'));
    const sb = loadApi({ currentUser: { premium: { active: true } }, catalogApi: api, originals: client.list(), document: dom });
    sb.firebase = signedStub();
    const videos = sb._tctvCh22.originalsAsVideos();
    assert.strictEqual(videos.length, 5);
    assert.deepStrictEqual(Array.from(videos, function (v) { return v.catalogId; }).sort(), EXPECTED_ORIGINALS.map(function (e) { return e[0]; }));
    videos.forEach(function (v) {
        assert.strictEqual(v.source, 'r2');
        assert.strictEqual(v.id, v.catalogId);
        assert.strictEqual(v.youtubeId, '');
    });
    const played = new Set();
    sb._tctvCh22.onTune(null, null, false);
    for (let i = 0; i < 5; i++) {
        await flush(); await flush();
        const media = dom.nodes['tctv-player'];
        assert.strictEqual(media.tagName, 'VIDEO');
        const e = videos.find(function (v) { return v.id === sb._tctvCurrentVideoId; });
        assert.ok(e, sb._tctvCurrentVideoId);
        assert.ok(/^https:\/\/media\.bitcoineducation\.quest\/o\/[0-9a-f]{32}\.mp4\?exp=[0-9]+&sig=[0-9a-f]{64}$/.test(media.src), media.src);
        assert.strictEqual(media.controls, true);
        assert.strictEqual(media.playsInline, true);
        assert.strictEqual(media.crossOrigin, 'anonymous');
        assert.strictEqual(media.children.length, 1);
        const track = media.children[0];
        assert.strictEqual(track.tagName, 'TRACK');
        assert.strictEqual(track.kind, 'captions');
        assert.strictEqual(track.srclang, 'en');
        assert.ok(/^https:\/\/media\.bitcoineducation\.quest\/o\/[0-9a-f]{32}\.vtt\?exp=[0-9]+&sig=[0-9a-f]{64}$/.test(track.src), track.src);
        media.emit('loadedmetadata');
        assert.strictEqual(track.track.mode, 'showing');
        media.currentTime = 42;
        dom.nodes['tctv-ch22-cc'].emit('click');
        assert.strictEqual(track.track.mode, 'disabled');
        assert.strictEqual(dom.nodes['tctv-player'], media, 'caption toggle keeps the same video');
        assert.strictEqual(media.currentTime, 42);
        dom.nodes['tctv-ch22-cc'].emit('click');
        assert.strictEqual(track.track.mode, 'showing');
        assert.strictEqual(sb._tctvCurrentSource, 'stream');
        assert.strictEqual(sb._tctvCurrentVideoId, e.id);
        assert.strictEqual(sb._tctvStreamPlayer, media);
        played.add(media.src);
        media.emit('ended');
        assert.strictEqual(media.paused, true);
        assert.strictEqual(media.src, undefined);
    }
    assert.strictEqual(played.size, 5);
    assert.deepStrictEqual(signedCalls.filter(function (c) { return c.name === 'getCh22MediaUrl'; }).length >= 5, true);
    assert.ok(!ch22.includes('videodelivery') && !ch22.includes('youtube.com/embed') && !ch22.includes('youtube-nocookie'));

    const locked = channelDom();
    const free = loadApi({ currentUser: null, loadCatalog: true, originals: client.list(), document: locked });
    free._tctvCh22.onTune(null, null, false);
    assert.strictEqual(locked.nodes['tctv-player'], undefined);
    assert.ok(locked.nodes['tctv-ch22-lock']);
});

test('with no hosted entries the channel shows the coming soon card, including for a stale YouTube list', function () {
    const cat = loadCatalog();
    cat.ENTRIES.forEach(function (e) { e.streamUid = ''; delete e.mediaUrl; e.hosted = false; });
    const stale = cat.list().filter(function (e) { return e.youtubeId; }).map(function (e) {
        return { id: e.youtubeId, source: 'youtube', youtubeId: e.youtubeId, streamUid: '' };
    });
    assert.ok(stale.length > 0);
    [null, { videos: stale }].forEach(function (station) {
        const dom = channelDom();
        const sb = loadApi({ currentUser: { premium: { active: true } }, catalogApi: cat, document: dom });
        assert.strictEqual(sb._tctvCh22.originalsAsVideos().length, 0);
        sb._tctvCh22.onTune(station, null, false);
        assert.strictEqual(dom.nodes['tctv-player'], undefined);
        assert.strictEqual(dom.nodes['tctv-ch22-empty'].textContent, 'BQ Originals are coming soon.');
        assert.strictEqual(dom.nodes['tctv-ch22-empty'].hidden, false);
    });
});

test('a fresh shuffle keeps every item and avoids an immediate repeat', function () {
    const cat = loadCatalog();
    const items = cat.playable();
    const seenFirst = {};
    for (var n = 0; n < 40; n++) {
        const shuffled = cat.shuffleList(items, 'zOQetZgXz48');
        assert.strictEqual(shuffled.length, items.length);
        const ids = shuffled.map(function (e) { return e.id; }).sort();
        assert.deepStrictEqual(ids, items.map(function (e) { return e.id; }).sort());
        assert.notStrictEqual(cat.playbackId(shuffled[0]), 'zOQetZgXz48');
        seenFirst[shuffled[0].id] = true;
    }
    // avoidImmediateRepeat swaps index 0 with 1 when needed
    const forced = cat.avoidImmediateRepeat(items, items[0].id);
    assert.strictEqual(forced[0].id, items[1].id);
    assert.strictEqual(forced[1].id, items[0].id);
});

test('Start Here clips default captions off; the helper follows that until the viewer toggles', function () {
    const sb = loadApi({ currentUser: { premium: { active: true } }, loadCatalog: true });
    const sh = { id: 'SH-1', captionsDefaultOff: true };
    const bg = { id: 'BG-1', captionsDefaultOff: false };
    assert.strictEqual(sb._tctvCh22.captionsEnabledFor(sh), false);
    assert.strictEqual(sb._tctvCh22.captionsEnabledFor(bg), true);
});

test('vertical clips are marked 9:16 so the player can pillarbox them in the 16:9 frame', function () {
    assert.ok(ch22.includes('tctv-ch22-portrait'));
    assert.ok(ch22.includes('aspect-ratio:9/16'));
    assert.ok(ch22.includes('tctv-ch22-cc'));
    const cat = loadCatalog();
    const vertical = cat.list().filter(function (e) { return e.aspect === '9:16'; });
    assert.ok(vertical.length >= 15);
});

test('an ended YouTube or Stream event is detected so the shuffle can advance', function () {
    const sb = loadApi({ currentUser: { premium: { active: true } } });
    const ended = sb._tctvCh22.maybeEnded;
    assert.strictEqual(ended('ended'), true);
    assert.strictEqual(ended({ event: 'ended' }), true);
    assert.strictEqual(ended({ event: 'onStateChange', info: 0 }), true);
    assert.strictEqual(ended({ event: 'onStateChange', info: { playerState: 0 } }), true);
    assert.strictEqual(ended({ event: 'onStateChange', info: 1 }), false);
    assert.strictEqual(ended({ event: 'onReady' }), false);
    assert.strictEqual(ended(''), false);
});

Promise.all(pendingTests).then(function () {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
