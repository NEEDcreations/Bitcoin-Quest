#!/usr/bin/env node
'use strict';

// Client test for audio-rooms.js: listeners pull speakers who publish after
// the listener joined, and drop tracks of speakers who leave or step down.
// The SFU is mocked through the audioRoomSignal callable; no network.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'audio-rooms.js'), 'utf8');
const ME = 'listenerMe';

function makeEnv(aiListening) {
    const calls = [];
    const agreeShown = [];
    const agreeCalls = [];
    const timers = [];
    let partsCb = null;
    const aiState = aiListening;
    const published = {}; // uid -> publishing?
    const pulled = {};
    let midSeq = 20;
    const snapDoc = { exists: true, data: function () { return { status: 'live' }; } };
    function query() {
        return {
            onSnapshot: function () { return function () {}; },
            docChanges: function () { return []; },
        };
    }
    const roomDoc = {
        onSnapshot: function () { return function () {}; },
        collection: function (name) {
            if (name === 'participants') return { onSnapshot: function (cb) { partsCb = cb; return function () {}; } };
            return query();
        },
    };
    const handlers = {
        audioRoomJoin: async function () { return Object.assign({ role: 'listener', joinToken: 'tok', room: {}, iceServers: [] }, aiState === undefined ? {} : { aiListening: aiState }); },
        audioRoomLeave: async function () { return {}; },
        audioRoomAgree: async function (d) { agreeCalls.push(d); return { agreed: true }; },
        audioRoomHeartbeat: async function () { return {}; },
        audioRoomSignal: async function (d) {
            calls.push(d);
            if (d.op === 'subscribe') {
                const speakers = [];
                (d.speakers || []).forEach(function (u) {
                    if (published[u] && !pulled[u]) { pulled[u] = String(midSeq++); speakers.push({ uid: u, mid: pulled[u] }); }
                });
                return speakers.length ? { sessionDescription: { type: 'offer', sdp: 'v=0' }, tracks: [], speakers: speakers } : { tracks: [], speakers: [] };
            }
            if (d.op === 'unsubscribe') {
                (d.speakers || []).forEach(function (u) { delete pulled[u]; });
                return { ok: true };
            }
            return { ok: true };
        },
    };
    const elements = {};
    const document = {
        hidden: false, body: { appendChild: function (node) { agreeShown.push(node); setImmediate(function () { var yes = (node.children || []).reduce(function (acc, row) { return acc.concat(row.children || []); }, []).filter(function (c) { return c.id === 'bqAudioAgreeYes'; })[0]; if (yes && yes.onclick) yes.onclick(); }); } }, readyState: 'complete',
        addEventListener: function () {},
        getElementById: function (id) { return elements[id] || null; },
        createElement: function (tag) { return { tag: tag, id: '', setAttribute: function (k, v) { this[k] = v; }, style: {}, remove: function () {}, appendChild: function (c) { (this.children = this.children || []).push(c); }, children: [] }; },
    };
    class RTCPeerConnection {
        constructor() { this.iceGatheringState = 'complete'; }
        setRemoteDescription() { return Promise.resolve(); }
        createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'v=0' }); }
        setLocalDescription() { this.localDescription = { sdp: 'v=0' }; return Promise.resolve(); }
        addEventListener() {}
        close() {}
    }
    class Audio { play() { return Promise.resolve(); } pause() { this.paused = true; } }
    class MediaStream { constructor(t) { this.t = t; } }
    const window = {
        firebase: {
            functions: function () { return { httpsCallable: function (name) { return function (data) { return Promise.resolve(handlers[name](data || {})).then(function (data) { return { data: data }; }); }; } }; },
            firestore: function () { return { collection: function () { return { doc: function () { return roomDoc; } }; } }; },
            auth: function () { return { currentUser: { uid: ME }, onAuthStateChanged: function () {} }; },
        },
    };
    const sandbox = {
        window: window, document: document, navigator: {},
        RTCPeerConnection: RTCPeerConnection, Audio: Audio, MediaStream: MediaStream,
        setTimeout: function (fn, ms) { const t = { fn: fn, ms: ms }; timers.push(t); return t; },
        clearTimeout: function (t) { if (t) t.cleared = true; },
        setInterval: function () { return 1; }, clearInterval: function () {},
        MutationObserver: class { observe() {} disconnect() {} }, Promise: Promise, Object: Object, String: String, Array: Array, console: console,
    };
    sandbox.window.window = sandbox.window;
    sandbox.firebase = window.firebase;
    sandbox.firebase = window.firebase;
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return {
        api: window.bqAudioRooms, calls: calls, agreeCalls: agreeCalls, agreeShown: agreeShown, published: published, timers: timers,
        setParts: function (parts) {
            const docs = Object.keys(parts).map(function (u) { return { id: u, data: function () { return parts[u]; } }; });
            partsCb({ forEach: function (f) { docs.forEach(f); } });
        },
        fireRetries: async function () {
            const due = timers.splice(0).filter(function (t) { return !t.cleared && t.ms === 3000; });
            for (const t of due) t.fn();
            await flush();
        },
    };
}
async function flush() { for (let i = 0; i < 30; i++) await new Promise(function (r) { setImmediate(r); }); }

(async function () {
    let failed = 0;
    try {
        const env = makeEnv();
        env.published.hostA = true;
        await env.api.join('room1');
        await flush();
        const base = { present: true };
        env.setParts({
            hostA: Object.assign({ role: 'host' }, base),
            listenerMe: Object.assign({ role: 'listener' }, base),
            lateS: Object.assign({ role: 'speaker' }, base),
        });
        await flush();
        const st = env.api._state;
        assert.ok(env.agreeShown.length >= 1, 'Agree screen shown before join');
        assert.strictEqual(env.agreeCalls.length, 1, 'Agree recorded on server');
        assert.strictEqual(env.agreeCalls[0].action, 'join');
        assert.strictEqual(env.agreeCalls[0].roomId, 'room1');
        assert.strictEqual(st.subscribed.hostA, true, 'host pulled on join');
        assert.ok(!st.subscribed.lateS, 'speaker who has not published is not marked subscribed');

        // late speaker publishes: no roster change, retry pulls the track
        env.published.lateS = true;
        await env.fireRetries();
        assert.strictEqual(st.subscribed.lateS, true, 'late speaker pulled by retry');
        const subs = env.calls.filter(function (c) { return c.op === 'subscribe'; });
        assert.ok(subs[subs.length - 1].speakers.indexOf('lateS') !== -1);
        const lateMid = st.subMids.lateS;
        assert.ok(lateMid, 'mid recorded');

        // simulate the remote track arriving
        const track = { id: 't1', addEventListener: function (n, f) { this.end = f; } };
        st.pc.ontrack({ track: track, streams: [], transceiver: { mid: lateMid } });
        assert.ok(st.audioEls[lateMid], 'audio element for late speaker');

        // speaker steps down: track dropped and SFU unsubscribe sent
        env.setParts({
            hostA: Object.assign({ role: 'host' }, base),
            listenerMe: Object.assign({ role: 'listener' }, base),
            lateS: Object.assign({ role: 'listener' }, base),
        });
        await flush();
        const un = env.calls.filter(function (c) { return c.op === 'unsubscribe'; });
        assert.strictEqual(un.length, 1, 'unsubscribe sent');
        assert.deepStrictEqual(Array.from(un[0].speakers), ['lateS']);
        assert.ok(!st.audioEls[lateMid], 'audio element removed');
        assert.ok(!st.subscribed.lateS);

        // speaker leaves the room entirely
        env.published.goneS = true;
        env.setParts({
            hostA: Object.assign({ role: 'host' }, base),
            listenerMe: Object.assign({ role: 'listener' }, base),
            goneS: Object.assign({ role: 'speaker' }, base),
        });
        await flush();
        assert.strictEqual(st.subscribed.goneS, true);
        env.setParts({
            hostA: Object.assign({ role: 'host' }, base),
            listenerMe: Object.assign({ role: 'listener' }, base),
            goneS: { role: 'speaker', present: false },
        });
        await flush();
        assert.strictEqual(env.calls.filter(function (c) { return c.op === 'unsubscribe'; }).length, 2, 'unsubscribe when speaker leaves');
        console.log('✅ client: late speakers are pulled by retry; removed or departed speakers are unsubscribed');
    } catch (e) {
        failed++;
        console.log('❌ client late speaker test: ' + (e && e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : e));
    }
    try {
        const cases = [
            [undefined, "Nacho moderates this room. Audio isn't recorded or AI-checked yet."],
            [false, "Nacho moderates this room. Audio isn't recorded or AI-checked yet."],
            [true, 'AI listening: Nacho checks speech for safety'],
        ];
        for (const [value, text] of cases) {
            const env = makeEnv(value);
            await env.api.join('room1');
            await flush();
            const panels = env.agreeShown.filter(function (n) { return n.id === 'bqAudioRoomPanel'; });
            assert.strictEqual(panels.length, 1, 'room panel shown');
            const ind = panels[0].children.filter(function (c) { return c.id === 'bqAudioAiIndicator'; });
            assert.strictEqual(ind.length, 1, 'indicator always shown');
            assert.strictEqual(ind[0].textContent, text);
        }
        console.log('✅ client: permanent indicator matches aiListening for both states');
    } catch (e) {
        failed++;
        console.log('❌ client indicator test: ' + (e && e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : e));
    }
    console.log((2 - failed) + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
})();
