// Official ID badge chips in chat and on profiles, from server-set role fields only.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let passed = 0, failed = 0;
function test(name, fn) { try { fn(); console.log('✅ ' + name); passed++; } catch (e) { console.log('❌ ' + name + ': ' + e.message); failed++; } }

function loadHelpers() {
    const src = read('utils.js');
    const a = src.indexOf('// ---- ID badges');
    const b = src.indexOf('// ---- end ID badges ----');
    assert.ok(a !== -1 && b > a, 'ID badge helper bounds');
    const windowObj = { _idBadgeCache: Object.create(null), _idBadgeInflight: Object.create(null) };
    const ctx = { window: windowObj, Date: Date, Object: Object, Array: Array, String: String, isFinite: isFinite };
    vm.runInNewContext(src.slice(a, b + '// ---- end ID badges ----'.length), ctx);
    return ctx;
}
function labelsOf(badges) {
    return Array.from(badges || []).map((b) => String(b.label)).join('|');
}
function idsOf(badges) {
    return Array.from(badges || []).map((b) => String(b.id)).join('|');
}

test('allowlisted roles and isAdmin become one chip each', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({ role: 'ARTIST,support', isAdmin: true });
    assert.strictEqual(labelsOf(badges), 'ADMIN|SUPPORT|ARTIST');
});

test('admin boolean and role=admin do not double the ADMIN chip', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({ role: 'admin', admin: true, isAdmin: true });
    assert.strictEqual(badges.filter((b) => b.id === 'admin').length, 1);
    assert.strictEqual(badges[0].label, 'ADMIN');
});

test('current-user admin claim is accepted as a server claim fallback', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({}, { isAdminClaim: true });
    assert.strictEqual(badges[0].label, 'ADMIN');
});

test('unknown or hostile role strings are ignored', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({
        role: 'hacked<script>alert(1)</script>,superadmin,owner'
    });
    assert.strictEqual(labelsOf(badges), '');
});

test('client-writable profile fields are not a role source', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({
        displayBadge: 'admin',
        equippedBadge: 'artist',
        artistProfile: { stageName: 'Admin' },
        activeTitle: 'core_contributor',
        visibleBadges: ['admin']
    });
    assert.strictEqual(labelsOf(badges), '');
});

test('coreContributorUntil in the future shows Core Contributor; past does not', () => {
    const ctx = loadHelpers();
    const now = 1_700_000_000_000;
    const live = ctx.window._idBadgesFromProfile({ coreContributorUntil: now + 60_000 }, { now: now });
    const expired = ctx.window._idBadgesFromProfile({ coreContributorUntil: now - 1 }, { now: now });
    assert.strictEqual(live.length, 1);
    assert.ok(live[0].label.indexOf('Core Contributor') !== -1);
    assert.strictEqual(labelsOf(expired), '');
});

test('rules-checked hasCoreContributor is a fallback when the until field is missing', () => {
    const ctx = loadHelpers();
    const badges = ctx.window._idBadgesFromProfile({}, { hasCoreContributor: true });
    assert.strictEqual(badges.length, 1);
    assert.ok(badges[0].label.indexOf('Core Contributor') !== -1);
    const both = ctx.window._idBadgesFromProfile({ coreContributorUntil: Date.now() + 10000 }, { hasCoreContributor: true });
    assert.strictEqual(both.filter((b) => b.id === 'core').length, 1);
});

test('chip HTML uses the existing compact chip style and escapes labels', () => {
    const ctx = loadHelpers();
    const html = ctx.window._idBadgeChipsHtml(ctx.window._idBadgesFromProfile({ role: 'artist', isAdmin: true }));
    assert.ok(html.indexOf('padding:1px 6px') !== -1);
    assert.ok(html.indexOf('font-size:0.62rem') !== -1);
    assert.ok(html.indexOf('border-radius:8px') !== -1);
    assert.ok(html.indexOf('ADMIN') !== -1);
    assert.ok(html.indexOf('ARTIST') !== -1);
    assert.ok(!html.includes('<script'));
    const slot = ctx.window._idBadgeSlotHtml('uid_abc', { hasCoreContributor: true });
    assert.ok(slot.indexOf('data-id-badges-uid="uid_abc"') !== -1);
    assert.ok(slot.indexOf('data-id-badges-core="1"') !== -1);
    assert.ok(slot.indexOf('flex-wrap:wrap') !== -1);
    assert.ok(slot.indexOf('max-width:100%') !== -1);
    assert.strictEqual(ctx.window._idBadgeSlotHtml('nacho-bot'), '');
    assert.strictEqual(ctx.window._idBadgeSlotHtml('system'), '');
});

test('global chat and DMs wire the chips; titles stay off chat names', () => {
    const chat = read('global-chat.js');
    const start = chat.indexOf('function renderChatMessages');
    const end = chat.indexOf('window.loadEarlierMessages');
    const render = chat.slice(start, end);
    assert.ok(render.includes('window._idBadgeSlotHtml(m.uid'));
    assert.ok(render.includes('hasCoreContributor: !!m.hasCoreContributor'));
    assert.ok(render.includes('window._idBadgeFill(el)'));
    assert.ok(!/activeTitle|TITLE_DEFS/.test(render), 'player titles must not be added to chat names');
    const ms = read('messaging.js');
    assert.ok(ms.includes("window._idBadgeSlotHtml(otherUid)"));
    assert.ok(ms.includes('window._idBadgeFill(_dmWin)'));
    assert.ok(ms.includes('window._idBadgesFromProfile('));
    assert.ok(ms.includes('bq-title-tip'));
});

test('public_profiles mirrors the server-only role fields, and rules still block client writes', () => {
    const index = read('functions/index.js');
    const fields = index.slice(index.indexOf('const PUBLIC_PROFILE_FIELDS'), index.indexOf('const lbDirtyStampAt'));
    ['role', 'isAdmin', 'admin', 'coreContributorUntil'].forEach(function (name) {
        assert.ok(fields.includes("'" + name + "'"), name);
    });
    const rules = read('firestore.rules');
    const blocked = rules.slice(rules.indexOf('function profileUpdateBlocked()'), rules.indexOf('function profileShapeOk()'));
    assert.ok(blocked.includes("'isAdmin'") && blocked.includes("'role'") && blocked.includes("'admin'"));
    const serverKeys = rules.slice(rules.indexOf('function userProfileServerOnlyKeys()'), rules.indexOf('match /users/{userId}'));
    assert.ok(serverKeys.includes("'coreContributorUntil'"));
});

// WCAG contrast of rank chip ink against the chip fill, with any rgba fill
// composited over the dark chat surface (#0f172a), OLED black, and a light card (#ffffff).
function parseColor(str) {
    const s = String(str).trim();
    let m = s.match(/^#([0-9a-f]{6})$/i);
    if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
    m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] };
    throw new Error('bad color ' + s);
}
function over(fg, bg) {
    return { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 };
}
function lum(c) {
    const ch = [c.r, c.g, c.b].map(function (v) { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function ratio(a, b) {
    const la = lum(a), lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function styleProp(style, name) {
    const m = String(style).match(new RegExp('(?:^|;)' + name + ':([^;]+)'));
    return m ? m[1] : '';
}

test('TOP 10, TOP 25, and TOP 50 chips read at 4.5:1 or better on dark, OLED, and light surfaces', () => {
    const ctx = loadHelpers();
    const surfaces = { dark: '#0f172a', oled: '#000000', light: '#ffffff' };
    ['top10', 'top25', 'top50'].forEach(function (tag) {
        const chip = Array.from(ctx.window._idBadgesFromProfile({ rankTag: tag }))[0];
        assert.ok(chip && chip.kind === 'rank', tag + ' chip');
        const ink = parseColor(styleProp(chip.style, 'color'));
        const fill = parseColor(styleProp(chip.style, 'background'));
        Object.keys(surfaces).forEach(function (name) {
            const bg = over(fill, parseColor(surfaces[name]));
            const r = ratio(over(ink, bg), bg);
            assert.ok(r >= 4.5, chip.label + ' on ' + name + ' is ' + r.toFixed(2) + ':1');
        });
    });
});

test('rank chips keep their labels and gold / silver / bronze fills', () => {
    const ctx = loadHelpers();
    const labels = ['top10', 'top25', 'top50'].map(function (t) { return Array.from(ctx.window._idBadgesFromProfile({ rankTag: t }))[0].label; });
    assert.deepStrictEqual(labels, ['TOP 10', 'TOP 25', 'TOP 50']);
    const top10 = Array.from(ctx.window._idBadgesFromProfile({ rankTag: 'top10' }))[0];
    assert.ok(/background:#facc15/.test(top10.style), 'gold fill');
});

// Name tag change repaints chat rows in place (settings -> chat, no reload).
function slotNode(uid) {
    return {
        innerHTML: '',
        getAttribute: function (k) { return k === 'data-id-badges-uid' ? uid : null; }
    };
}
function fixtureDoc(nodes) {
    return {
        getElementById: function () { return null; },
        querySelectorAll: function (sel) {
            const m = String(sel).match(/data-id-badges-uid="([^"]*)"/);
            if (m) return nodes.filter(function (n) { return n.getAttribute('data-id-badges-uid') === m[1]; });
            if (sel === '[data-id-badges-uid]') return nodes.slice();
            return [];
        }
    };
}
function loadLive(opts) {
    const src = read('utils.js');
    const a = src.indexOf('// ---- ID badges');
    const b = src.indexOf('// ---- end ID badges ----');
    const writes = [];
    const publicDoc = opts.publicDoc;
    const ctx = {
        Date: Date, Object: Object, Array: Array, String: String, isFinite: isFinite, Promise: Promise,
        window: { _idBadgeCache: Object.create(null), _idBadgeInflight: Object.create(null) },
        document: fixtureDoc(opts.nodes),
        auth: { currentUser: { uid: 'me', isAnonymous: false } },
        currentUser: opts.user,
        showToast: function () {},
        firebase: { firestore: { FieldValue: { delete: function () { return '__delete__'; } } } },
        db: {
            collection: function (name) {
                return {
                    doc: function (id) {
                        return {
                            update: function (patch) { writes.push({ name: name, id: id, patch: patch }); return Promise.resolve(); },
                            get: function () {
                                return Promise.resolve({ exists: true, data: function () { return Object.assign({}, publicDoc); } });
                            }
                        };
                    }
                };
            }
        },
        writes: writes
    };
    vm.runInNewContext(src.slice(a, b), ctx);
    return ctx;
}
const tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

(async function liveRepaint() {
    async function atest(name, fn) {
        try { await fn(); console.log('\u2705 ' + name); passed++; } catch (e) { console.log('\u274C ' + name + ': ' + e.message); failed++; }
    }
    await atest('setShownTag repaints existing chat rows in place, and a stale public mirror does not undo it', async () => {
        const nodes = [slotNode('me'), slotNode('me'), slotNode('other')];
        // Public mirror still has the old state (no pick = show everything held).
        const ctx = loadLive({ nodes: nodes, user: { role: 'artist', rankTag: 'top10' }, publicDoc: { role: 'artist', rankTag: 'top10' } });
        ctx.window._idBadgeFill(ctx.document);
        await tick(); await tick();
        assert.ok(nodes[0].innerHTML.indexOf('TOP 10') !== -1 && nodes[0].innerHTML.indexOf('ARTIST') !== -1, 'starts with both tags');

        await ctx.window.setShownTag('none');
        await tick(); await tick();
        assert.strictEqual(nodes[0].innerHTML, '', 'first row cleared');
        assert.strictEqual(nodes[1].innerHTML, '', 'second row cleared');
        assert.strictEqual(ctx.writes[0].patch.shownTag, 'none');

        // A later fill (new message render) reads the stale mirror again.
        delete ctx.window._idBadgeCache.me._fromPublic;
        ctx.window._idBadgeFill(ctx.document);
        await tick(); await tick();
        assert.strictEqual(nodes[0].innerHTML, '', 'stale mirror does not bring the old tag back');

        await ctx.window.setShownTag('rank');
        await tick(); await tick();
        assert.ok(nodes[0].innerHTML.indexOf('TOP 10') !== -1, 'rank pick shows TOP 10');
        assert.ok(nodes[0].innerHTML.indexOf('ARTIST') === -1, 'rank pick hides ARTIST');
        assert.strictEqual(nodes[0].innerHTML, nodes[1].innerHTML, 'every row for the uid matches');
    });

    await atest('a second fill does not leave stale chip HTML, and other players still follow their mirror', async () => {
        const nodes = [slotNode('me'), slotNode('other')];
        const ctx = loadLive({ nodes: nodes, user: { rankTag: 'top10', shownTag: 'none' }, publicDoc: { rankTag: 'top25' } });
        ctx.window._idBadgeFill(ctx.document);
        await tick(); await tick();
        ctx.window._idBadgeFill(ctx.document);
        await tick(); await tick();
        assert.strictEqual(nodes[0].innerHTML, '', 'own none pick wins over the mirror');
        assert.ok(nodes[1].innerHTML.indexOf('TOP 25') !== -1, 'other uid painted from public_profiles');
        assert.strictEqual((nodes[1].innerHTML.match(/TOP 25/g) || []).length, 1, 'one chip, not doubled');
    });

    await atest('choosing Everything I have earned clears the pick everywhere', async () => {
        const nodes = [slotNode('me')];
        const ctx = loadLive({ nodes: nodes, user: { role: 'artist', rankTag: 'top10', shownTag: 'none' }, publicDoc: { role: 'artist', rankTag: 'top10', shownTag: 'none' } });
        ctx.window._idBadgeFill(ctx.document);
        await tick(); await tick();
        assert.strictEqual(nodes[0].innerHTML, '');
        await ctx.window.setShownTag('all');
        await tick(); await tick();
        assert.ok(nodes[0].innerHTML.indexOf('TOP 10') !== -1 && nodes[0].innerHTML.indexOf('ARTIST') !== -1, nodes[0].innerHTML);
        assert.strictEqual(ctx.writes[0].patch.shownTag, '__delete__');
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exit(1);
})();
