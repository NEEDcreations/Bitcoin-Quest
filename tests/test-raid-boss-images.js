// Known raid bosses use the small WebP copies, and every copy exists.
// Run: node tests/test-raid-boss-images.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const quests = fs.readFileSync(path.join(root, 'quests.js'), 'utf8');
const src = quests.slice(quests.indexOf('var RAID_BOSS_IMAGES'), quests.indexOf('function _raidUserLink'));
const box = {};
vm.runInNewContext(src + '\nthis.image = _getRaidBossImage; this.all = RAID_BOSS_IMAGES;', box);

const names = Object.keys(box.all);
assert.strictEqual(names.length, 16);
names.forEach((name) => {
    const byName = box.image({ name: name });
    assert.ok(/^\/raid-bosses\/[a-z-]+\.webp$/.test(byName), name + ' ' + byName);
    assert.strictEqual(box.image({ name: name, image: box.all[name] }), byName);
    const file = path.join(root, byName);
    assert.ok(fs.existsSync(file), byName + ' is missing');
    assert.ok(fs.statSync(file).size < 80 * 1024, byName + ' is over 80 KB');
});
assert.strictEqual(box.image({ name: 'New-Boss', image: 'https://example.com/a.png' }), 'https://example.com/a.png');
assert.strictEqual(box.image({ name: 'New-Boss' }), '');
assert.strictEqual(box.image(null), '');
console.log('raid boss pictures: ' + names.length + ' passed');
