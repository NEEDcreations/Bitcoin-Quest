// Speed (Dec 31): audio rooms must not load for every visitor at startup.
const fs = require('fs'), path = require('path'), assert = require('assert');
const R = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let pass = 0; const t = (n, f) => { f(); pass++; console.log('ok', n); };
for (const f of ['index.html', '404.html']) t(f + ' does not preload audio-rooms.js', () => assert(!/audio-rooms\.js/.test(R(f))));
const g = R('global-chat.js'), a = R('audio-rooms.js');
t('chat loads audio rooms on draw', () => {
  const body = g.slice(g.indexOf('function renderGlobalChat() {'));
  const end = body.indexOf('\n}\n');
  assert(body.slice(0, end).includes('_bqAudioRoomsOnChatShown();'));
});
t('loader uses a versioned src and loads once', () => { assert(/BQ_AUDIO_ROOMS_SRC = 'audio-rooms\.js\?v=\w+'/.test(g)); assert(g.includes('data-bq-audio-rooms')); });
t('no body-wide MutationObserver in audio-rooms.js', () => assert(!/new MutationObserver/.test(a)));
t('onChatShown exported', () => assert(/onChatShown: onChatShown/.test(a)));
// run the loader with a fake DOM: first call injects one script, second call does not
t('loader injects once when Live opens', () => {
  const src = g.slice(g.indexOf('var BQ_AUDIO_ROOMS_SRC'), g.indexOf('function renderGlobalChat() {'));
  const added = []; const doc = { body: { appendChild: (s) => added.push(s) }, querySelector: (q) => added.length ? {} : null,
    createElement: () => ({ setAttribute() {} }) };
  const api = new Function('window', 'document', src + '; return { show: _bqAudioRoomsOnChatShown, load: _bqAudioRoomsLoad };')({}, doc);
  api.show(); api.show(); assert.strictEqual(added.length, 0);
  api.load(); api.load(); assert.strictEqual(added.length, 1);
});
console.log(pass + ' passed');
