// UX draft: audio rooms inside chat. Local Chrome with mocked Firebase and WebRTC.
// Run through the fleet queue: node tests/test-ux-audio-chat-1231.js

const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const { spawn } = require('child_process'); const os = require("os");
const launch = async ({ executablePath, args }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-home-'));
  const c = spawn(executablePath, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir, '--no-first-run', '--hide-scrollbars', ...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const close = async () => { const gone = new Promise(r => c.exitCode !== null ? r() : c.once('exit', r)); c.kill('SIGTERM'); await Promise.race([gone, new Promise(r => setTimeout(r, 5000))]); if (c.exitCode === null) c.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} };
  try {
    const url = await new Promise((ok, no) => { let s = ''; const t = setTimeout(() => no(Error('Chrome did not start: ' + s.slice(-300))), 60000); c.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/[^\s]+/); if (m) { clearTimeout(t); ok(m[0]); } }); c.once('exit', x => no(Error('Chrome exited ' + x + ' ' + s.slice(-300)))); });
    const list = await (await fetch('http://' + new URL(url).host + '/json')).json();
    const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0; const wait = new Map(), ev = [];
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w[1](Error(d.error.message)) : w[0](d.result); } else ev.filter(e => e[0] === d.method).forEach(e => e[1]()); };
    const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
    await send('Page.enable');
    const evaluate = async (f, ...a) => { const r = await send('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
    const page = {
      setViewport: v => send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.deviceScaleFactor, mobile: false }),
      goto: async u => { const l = new Promise(r => ev.push(['Page.loadEventFired', r])); await send('Page.navigate', { url: u }); await l; await new Promise(r => setTimeout(r, 100)); },
      send,
      screenshot: async (path, full) => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full }); fs.writeFileSync(path, Buffer.from(r.data, 'base64')); },
      evaluate: f => evaluate(f.toString().startsWith('()') || f.toString().startsWith('function') ? f.toString() : f),
      $: async s => ({ screenshot: async o => { const b = await evaluate('(s=>{const r=document.querySelector(s).getBoundingClientRect();return{x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height}})', s); const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...b, scale: 1 } }); fs.writeFileSync(o.path, Buffer.from(r.data, 'base64')); } })
    };
    return { newPage: async () => page, close };
  } catch (e) { await close(); throw e; }
};

const cdp={launch};
const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser'].find(p=>p&&fs.existsSync(p));
if(!chrome){console.error('This test needs Chrome or Chromium. Set CHROME_BIN to its path.');process.exit(1);}
const root=path.resolve(__dirname,'..');
const g=fs.readFileSync(path.join(root,'global-chat.js'),'utf8');
const loader=g.slice(g.indexOf('var BQ_AUDIO_ROOMS_SRC'),g.indexOf('function renderGlobalChat() {'));
const entry=g.slice(g.indexOf('// Audio rooms entry: metadata only.'),g.indexOf("console.log('[CHAT] Global chat module loaded');"));
const mock="var currentUser={username:'Me'};\nvar _overlayTab='global';\nwindow.calls=[];window.errors=[];window.peerCount=0;window.micCalls=0;\nwindow.addEventListener('error',e=>errors.push(String(e.message)));\nwindow.addEventListener('unhandledrejection',e=>errors.push(String(e.reason&&e.reason.stack||e.reason)));\nvar qsParams=new URLSearchParams(location.search);\nvar authUser={uid:'me'};\nif(qsParams.get('user')==='out')authUser=null;\nwindow.serverStatus={enabled:true,eligible:true,reason:'',premiumRequired:false,reactions:['👏','🔥','🧡','😂','👍','🎉','💯','🤔'],topics:['Basics'],nachoCaptionsEnabled:false,nachoVoiceEnabled:false,limits:{maxLiveRooms:5,maxSpeakers:6,maxParticipantsPerRoom:100,maxRoomMinutes:120,hostGraceSeconds:120}};\nif(qsParams.get('mode')==='off')serverStatus={enabled:false,eligible:false,reason:'disabled'};\nif(qsParams.get('mode')==='kids')Object.assign(serverStatus,{eligible:false,reason:'kids'});\nif(qsParams.get('mode')==='premium')Object.assign(serverStatus,{eligible:false,reason:'premium_required',premiumRequired:true});\nif(qsParams.get('mode')==='paid')serverStatus.premiumRequired=true;\nif(!authUser && qsParams.get('mode')!=='off')serverStatus={enabled:true};\nwindow.joinError=null;window.micDeny=false;\nwindow.parts={\n host:{username:'Maya',role:'host',present:true},\n me:{username:'Me',role:'listener',present:true},\n a:{username:'Sam',role:'speaker',present:true}\n};\nwindow.listeners={};\nvar db={\n collection(name){\n  function ref(p){\n   return {\n    doc(id){return ref(p+'/'+id);},\n    collection(id){return ref(p+'/'+id);},\n    onSnapshot(cb){\n      var key=p.split('/').slice(2).join('/')||'room';\n      listeners[key]=cb;\n      setTimeout(()=>emit(key),0);\n      return ()=>{delete listeners[key];};\n    }\n   };\n  }\n  return ref(name);\n }\n};\nwindow.changedReactions=[];\nfunction emit(key){\n var cb=listeners[key];if(!cb)return;\n if(key==='room')cb({exists:true,data:()=>window.roomDoc||{status:'live'}});\n if(key==='participants')cb({forEach(fn){Object.keys(parts).forEach(k=>fn({id:k,data:()=>parts[k]}));}});\n if(key==='reactions'){var changes=changedReactions;changedReactions=[];cb({docChanges:()=>changes});}\n}\nwindow.emit=emit;\nfunction reject(reason,message){var e=new Error(message||reason);e.details={reason};throw e;}\nvar firebase={\n auth:()=>({currentUser:authUser,onAuthStateChanged(cb){window.authCb=cb;}}),\n firestore:()=>db,\n functions:()=>({httpsCallable(name){return async function(data){\n   calls.push({name,data});\n   var d={};\n   if(name==='audioRoomStatus')d=serverStatus;\n   if(name==='audioRoomList')d={rooms:[{roomId:'room1234',title:'Bitcoin for beginners',hostName:'Maya',participantCount:3,speakerCount:2},{roomId:'room5678',title:'Friday lightning chat',hostName:'Lee',participantCount:5,speakerCount:1}]};\n   if(name==='audioRoomJoin'){\n      if(joinError)reject(joinError,joinError);\n      d={roomId:data.roomId,role:parts.me.role,joinToken:'t',sessionId:'s',room:{title:data.roomId==='room1234'?'Bitcoin for beginners':'Room'}};\n   }\n   if(name==='audioRoomCreate'){parts.me.role='host';parts.host.role='speaker';d={roomId:'room1234'};}\n   if(name==='audioRoomRaiseHand'){parts.me.handRaised=data.raised;emit('participants');}\n   if(name==='audioRoomSignal')d={tracks:[]};\n   if(name==='audioRoomLeave')d={left:true};\n   return {data:d};\n };}})\n};\nwindow.firebase=firebase;\nclass FakeStream{constructor(t){this.t=t||[];}getTracks(){return this.t;}getAudioTracks(){return this.t;}}\nwindow.MediaStream=FakeStream;\nclass PC extends EventTarget{\n constructor(){super();this.connectionState='new';this.iceGatheringState='complete';peerCount++;window.pc=this;}\n addTransceiver(){return {mid:'0'};}\n async createOffer(){return {};}async createAnswer(){return {};}\n async setLocalDescription(x){this.localDescription=x;}async setRemoteDescription(x){this.remoteDescription=x;}\n close(){this.connectionState='closed';}\n}\nwindow.RTCPeerConnection=PC;\nObject.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{micCalls++;if(micDeny){var e=new Error('denied');e.name='NotAllowedError';throw e;}return new FakeStream([{enabled:true,stop(){this.stopped=true;}}]);}},configurable:true});\nwindow.bqOpenPremium=()=>calls.push({name:'openPremium'});\nwindow.showSignInOnly=()=>calls.push({name:'signIn'});\nfunction renderOverlayChat(){\n document.getElementById('chatOverlayBody').innerHTML='<div id=\"tabs\">Global DMs</div>'+\n (qsParams.get('faction')==='1'?'<div id=\"factionbar\"><label>Channel</label><select id=\"gcChannelSelect\"><option value=\"global\">Global</option><option value=\"honey_badgers\">🦡 Honey Badgers</option></select></div>':'')+\n '<div id=\"globalChatMessages\" style=\"flex:1;overflow:auto;padding:12px\"><p>Maya: Welcome!</p><p>Sam: Is the room open?</p></div>'+\n '<div id=\"composer\"><input id=\"globalChatInput\" placeholder=\"Say something...\" style=\"width:90%;margin:8px;min-height:44px\"></div>';\n var sel=document.getElementById('gcChannelSelect');\n if(sel)sel.addEventListener('change',()=>calls.push({name:'factionChange',data:sel.value}));\n}\nwindow.toggleChatOverlay=function(){\n var o=document.getElementById('chatOverlay');window._chatOverlayOpen=!window._chatOverlayOpen;\n o.classList.toggle('chat-panel-open',window._chatOverlayOpen);\n o.style.transform=window._chatOverlayOpen?'none':'translateY(100%)';\n if(window._chatOverlayOpen)renderOverlayChat();\n};\n";
const style=':root{--bg:#020617;--bg-side:#0f172a;--border:#1e293b;--text:#e2e8f0;--text-dim:#94a3b8;--heading:#fff;--accent:#f97316;--card-bg:rgba(255,255,255,.03);--secondary:#1e293b;--input-bg:#020617;--link:#38bdf8;--bnav-h:72px}[data-theme=light]{--bg:#f8fafc;--bg-side:#fff;--border:#e2e8f0;--text:#1e293b;--text-dim:#475569;--heading:#0f172a;--secondary:#e2e8f0;--input-bg:#f1f5f9}*{box-sizing:border-box}body{margin:0;background:var(--bg);font-family:Segoe UI,sans-serif}#chatOverlay{position:fixed;bottom:0;left:0;right:0;z-index:250000;height:92vh;background:var(--bg);display:flex;flex-direction:column;border-top:2px solid #f7931a}#chatHeader{height:46px;color:var(--text);padding:10px}#chatOverlayBody{flex:1;display:flex;flex-direction:column;min-height:0}#tabs{padding:12px;color:var(--text)}#globalChatMessages{color:var(--text)}#factionbar{display:flex;gap:8px;padding:6px;color:var(--text)}#factionbar select{flex:1}@media(min-width:901px){#chatOverlay{left:auto;right:16px;width:calc(100vw - 32px);max-width:400px}}';
const consentMock = "\nwindow.agreements=[];\nwindow.manualAgree=false;\n(function(){\n var original=firebase.functions;\n firebase.functions=function(){\n   var f=original();\n   return {httpsCallable:function(name){\n     var fn=f.httpsCallable(name);\n     return async function(data){\n       if(name==='audioRoomAgree'){calls.push({name:name,data:data});agreements.push(data);return {data:{agreed:true}};}\n       if(name==='audioRoomCreate'||name==='audioRoomJoin'){\n         var a=agreements[agreements.length-1];\n         var valid=a&&((name==='audioRoomCreate'&&a.action==='start'&&!a.used)||\n           (name==='audioRoomJoin'&&((a.action==='join'&&!a.used&&a.roomId===data.roomId)||(a.action==='start'&&a.used&&!a.hostJoined))));\n         if(!valid)reject('agreement_required','Please tap Agree before starting or joining a room.');\n         if(name==='audioRoomJoin'&&a.action==='start')a.hostJoined=true;else a.used=true;\n       }\n       var r=await fn(data);\n       if(name==='audioRoomJoin'&&r&&r.data&&qsParams.has('ai')){\n         var ai=qsParams.get('ai');\n         r.data.aiListening=ai==='true'?true:ai;\n       }\n       return r;\n     };\n   }};\n };\n})();\nnew MutationObserver(function(){\n var y=document.getElementById('bqAudioAgreeYes');\n if(y&&!window.manualAgree&&!y.disabled)y.click();\n}).observe(document.documentElement,{childList:true,subtree:true});\n";
const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+style+'</style></head><body><div id="chatOverlay"><div id="chatHeader">Chat</div><div id="chatOverlayBody"></div></div><script>'+mock+consentMock+loader+'\n'+entry+'<\/script></body></html>';
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://x');
 if(u.pathname==='/'){res.setHeader('Content-Type','text/html');res.end(html);return;}
 const f=path.join(root,u.pathname.slice(1));
 if(fs.existsSync(f)&&fs.statSync(f).isFile()){res.setHeader('Content-Type','application/javascript');res.end(fs.readFileSync(f));return;}
 res.statusCode=404;res.end();
});

// Static check: only the public signed-out answer may be cached.
(function () {
 const src=fs.readFileSync(path.join(root,'global-chat.js'),'utf8');
 const a=src.indexOf('    function loadStatus(uid) {');
 const b=src.indexOf('    function refresh(force) {',a);
 assert(a>=0&&b>a,'signed-out status cache exists');
 const body=src.slice(a,b);
 assert(src.includes("var PUBLIC_STATUS_KEY = 'bqAudioStatusV1';"));
 assert(src.includes('var PUBLIC_STATUS_TTL = 5 * 60 * 1000;'));
 assert(body.includes("if (uid) return call('audioRoomStatus');"),'signed-in status bypasses cache');
 assert(body.includes('window.sessionStorage.getItem(PUBLIC_STATUS_KEY)'));
 assert(body.includes('window.sessionStorage.setItem(PUBLIC_STATUS_KEY, JSON.stringify({ enabled: s.enabled, at: Date.now() }))'));
 assert((body.match(/catch \(e\)/g)||[]).length>=2,'storage errors are caught');
 assert(src.includes('var p = loadStatus(uid).then'));
})();
const wait=ms=>new Promise(r=>setTimeout(r,ms));

// Actual server handlers with an in-memory Firestore replacement.
async function runHandoffChecks(ok) {
  const vm=require('vm'), Module=require('module');
  let clock=Date.parse('2027-01-01T12:00:00Z');
  let store=new Map();
  const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
  function doc(p){
    return {
      id:p.split('/').pop(),path:p,
      collection:c=>collection(p+'/'+c),
      async get(){const v=store.get(p);return {exists:v!==undefined,id:p.split('/').pop(),ref:doc(p),data:()=>clone(v)};},
      async set(v,o){store.set(p,Object.assign({},o&&o.merge?clone(store.get(p)||{}):{},clone(v)));},
      async update(v){if(!store.has(p))throw Error('missing '+p);await doc(p).set(v,{merge:true});}
    };
  }
  function collection(p,filters=[],max=Infinity){
    return {
      doc:id=>doc(p+'/'+id),
      where:(k,op,v)=>collection(p,filters.concat([[k,op,v]]),max),
      limit:n=>collection(p,filters,n),
      async get(){
        const docs=[];
        for(const [key,v] of store){
          if(!key.startsWith(p+'/')||key.slice(p.length+1).includes('/'))continue;
          if(filters.every(([k,op,x])=>v[k]===x))docs.push(await doc(key).get());
        }
        const selected=docs.slice(0,max);
        return {docs:selected,empty:!selected.length,forEach:fn=>selected.forEach(fn)};
      }
    };
  }
  const db={
    collection:p=>collection(p),
    async runTransaction(fn){
      let wrote=false;const ops=[];
      const tx={
        get:ref=>{if(wrote)throw Error('read after write');return ref.get();},
        set:(ref,v,o)=>{wrote=true;ops.push(()=>ref.set(v,o));},
        update:(ref,v)=>{wrote=true;ops.push(()=>ref.update(v));},
        delete:ref=>{wrote=true;ops.push(()=>store.delete(ref.path));}
      };
      const out=await fn(tx);for(const op of ops)await op();return out;
    },
    batch(){
      const ops=[];
      return {
        create: (ref,v)=>ops.push(()=>ref.set(v)),
        set:(ref,v,o)=>ops.push(()=>ref.set(v,o)),
        update:(ref,v)=>ops.push(()=>ref.update(v)),
        delete:ref=>ops.push(()=>store.delete(ref.path)),
        async commit(){for(const op of ops)await op();}
      };
    }
  };
  const mod=require(path.join(root,'functions/src/audioRooms.js'));
  const h=mod.createAudioRoomHandlers({
    db,admin:{firestore:{FieldValue:{}}},now:()=>clock,
    sfu:{closeTracks:async()=>{},newSession:async()=>({sessionId:'session12345'})}
  });
  const id='room1234', rp='audio_rooms/'+id;
  const ctx=u=>({auth:{uid:u,token:{firebase:{sign_in_provider:'password'}}}});
  function seed(people){
    store=new Map();
    store.set('config/audioRooms',{enabled:true});
    store.set(rp,{status:'live',title:'Room',hostUid:'host',hostName:'Maya',createdAtMs:clock,endsAtMs:clock+3600000,participantCount:people.length+1});
    [['host','host',0]].concat(people).forEach(([u,role,n,extra])=>{
      store.set('users/'+u,{username:u==='host'?'Maya':u,over18:true,createdAtMs:clock-999999999});
      store.set(rp+'/participants/'+u,Object.assign({uid:u,username:u==='host'?'Maya':u,role,present:true,removed:false,joinedAtMs:clock-100000+n,lastSeenMs:clock},extra||{}));
    });
  }
  const room=()=>store.get(rp);
  const part=u=>store.get(rp+'/participants/'+u);
  const leave=u=>h.audioRoomLeave({roomId:id,handoff:true},ctx(u));

  seed([]);
  const pub=await h.audioRoomStatus({}, {});
  ok('actual server status defaults to six speakers for adults',
     (await h.audioRoomStatus({},ctx('host'))).limits.maxSpeakers===6 && mod.readConfig({}).maxSpeakers===6);
  ok('default remains configurable below the cap',mod.readConfig({maxSpeakers:4}).maxSpeakers===4);
  ok('configured stage cap never exceeds six',mod.readConfig({maxSpeakers:10}).maxSpeakers===6);
  ok('actual public status contains only the on/off boolean',JSON.stringify(pub)==='{"enabled":true}');

  seed([['Listener','listener',1],['NewSpeaker','speaker',20,{speakerSinceMs:clock-1000}],['OldSpeaker','speaker',30,{speakerSinceMs:clock-90000}],['Co','cohost',40]]);
  let r=await leave('host');
  ok('away host passes room to co-host',r.transferred&&room().hostUid==='Co'&&part('Co').role==='host'&&!part('host').present&&part('host').role==='listener');
  await leave('host');
  ok('repeated departure by former host does not end room',room().status==='live'&&room().hostUid==='Co');

  seed([['Listener','listener',1],['NewSpeaker','speaker',2,{speakerSinceMs:clock-1000}],['OldSpeaker','speaker',30,{speakerSinceMs:clock-90000}]]);
  await leave('host');
  ok('longest-serving speaker is next',room().hostUid==='OldSpeaker');

  seed([['First','listener',1],['Second','listener',2]]);
  await leave('host');
  ok('listener inherits when no speaker remains',room().status==='live'&&room().hostUid==='First'&&room().speakerCount===1&&room().participantCount===2);

  seed([]);
  r=await leave('host');
  ok('room ends when nobody remains',r.ended&&room().status==='ended');

  seed([['Removed','cohost',1,{removed:true}],['Minor','cohost',2],['Banned','speaker',3],['Muted','speaker',4,{mutedByMod:true}],['Good','speaker',5]]);
  store.get('users/Minor').under13=true;
  store.get('users/Minor').ageUnder18=true;
  store.set('audio_room_bans/'+id+'_Banned',{uid:'Banned'});
  await leave('host');
  ok('removed, minor, banned and moderator-muted players do not inherit',room().hostUid==='Good');

  seed([['Speaker','speaker',1]]);
  await h.audioRoomHeartbeat({roomId:id,hidden:true,hostHandoff:true},ctx('host'));
  clock+=60000;
  await h.audioRoomHeartbeat({roomId:id,hidden:false},ctx('ListenerDummy')).catch(()=>{});
  ok('room keeps host before two minutes',room().hostUid==='host');
  clock+=60001;
  part('Speaker').lastSeenMs=clock;
  await h.audioRoomHeartbeat({roomId:id,hidden:true,hostHandoff:true},ctx('Speaker'));
  ok('server hands off even if hidden host timer stalls',room().hostUid==='Speaker'&&room().status==='live');

  seed([['Co','cohost',1]]);
  await h.audioRoomHeartbeat({roomId:id,hidden:true,hostHandoff:true},ctx('host'));
  clock+=30000;
  await h.audioRoomHeartbeat({roomId:id,hidden:false,hostHandoff:true},ctx('host'));
  clock+=30000;
  await h.audioRoomHeartbeat({roomId:id,hostHandoff:true},ctx('Co'));
  ok('host returning before two minutes keeps the room',room().hostUid==='host'&&!part('host').hiddenAtMs);

  seed([['Co','cohost',1]]);
  await leave('Co');
  ok('non-host cannot transfer another player’s room',room().hostUid==='host');
}

function runServerChecks(ok){ return (async function () {
  const vm = require('vm');
  const source = Rserver();
  function Rserver() { return fs.readFileSync(path.join(root, 'functions/src/audioRooms.js'), 'utf8'); }
  const start = source.indexOf('    async function audioRoomStatus(data, context) {');
  const end = source.indexOf('    async function audioRoomList(', start);
  assert(start >= 0 && end > start);
  let allowed = true;
  const cfg = { enabled: true, topics: [], maxLiveRooms: 5, maxSpeakers: 6, maxParticipantsPerRoom: 100, maxRoomMinutes: 120, hostGraceSeconds: 120 };
  const ctx = {
    loadConfig: async () => cfg,
    requireAuth: c => c.auth.uid,
    nowFn: () => 0, cutoverMs: 0, premiumRequired: () => false,
    REACTIONS: [], gate: async () => { if (!allowed) { const e = new Error('restricted'); e.details = { reason: 'kids' }; throw e; } }
  };
  const status = vm.runInNewContext(source.slice(start, end) + '\naudioRoomStatus;', ctx);
  const pub = await status({}, {});
  ok('server signed-out status is minimal', JSON.stringify(pub) === JSON.stringify({ enabled: true }) && Object.values(pub).every(v => typeof v === 'boolean'));
  cfg.enabled = false;
  const off = await status({}, {});
  ok('server signed-out status respects disabled flag', JSON.stringify(off) === JSON.stringify({ enabled: false }));
  cfg.enabled = true;
  const adult = await status({}, { auth: { uid: 'me' } });
  ok('server returns configured limits to eligible adults', adult.eligible && adult.limits.maxSpeakers === 6);
  cfg.maxSpeakers = 10;
  const ten = await status({}, { auth: { uid: 'me' } });
  ok('server returns changed room configuration', ten.limits.maxSpeakers === 10);
  allowed = false;
  const hidden = await status({}, { auth: { uid: 'kid' } });
  ok('server omits limits for restricted accounts', !hidden.eligible && !hidden.limits);
})().then(() => runHandoffChecks(ok)).then(() => {
 console.log("UX audio chat checks passed");
}).catch(e => { console.error(e); process.exitCode=1; }); }
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port;
 let b;
 try{
 b=await cdp.launch({executablePath:chrome,args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 const ev=async(code)=>{const r=await p.send('Runtime.evaluate',{expression:'(async()=>{'+code+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const open=async(q='')=>{await p.goto('http://127.0.0.1:'+port+'/?'+q);await ev('localStorage.clear(); sessionStorage.clear(); toggleChatOverlay();');await wait(150);};
 const click=async(key)=>{await ev('var b=document.querySelector('+JSON.stringify('[data-bqac="'+key+'"]')+');if(!b)throw new Error('+JSON.stringify('missing button '+key)+');b.click();');await wait(100);};
 const text=()=>ev('return document.getElementById("bqAudioRoomPanel")?.innerText||""');
 let n=0;const ok=(name,cond)=>{assert(cond,name);n++;console.log('ok -',name);};
 const checkErrors=async()=>{const e=await ev('return errors');if(e.length)throw Error(e.join('\n'));};

 for(const [w,h,theme] of [[390,844,'dark'],[1366,768,'light'],[360,800,'dark']]){
   await p.setViewport({width:w,height:h,deviceScaleFactor:1});
   await open('faction=1');
   await ev('document.documentElement.dataset.theme='+JSON.stringify(theme)+';');
   ok(w+' entry appears without loading audio client',await ev('return !!document.getElementById("bqAudioLiveBtn")&&!window.bqAudioRooms&&peerCount===0&&micCalls===0'));
   await ev('var s=document.getElementById("gcChannelSelect");s.value="__bq_audio_live";s.dispatchEvent(new Event("change",{bubbles:true}));');await wait(300);
   ok(w+' dropdown opens Live without changing faction',await ev('return !!window.bqAudioRoomUI&&!calls.some(c=>c.name==="factionChange")&&peerCount===0'));
   ok(w+' free copy',(await text()).includes('Free until Jan 3'));
   await click('join-room1234');await wait(150);
   ok(w+' join listens without mic',await ev('return bqAudioRooms._state.roomId==="room1234"&&micCalls===0&&peerCount===1'));
   await click('hand');
   ok(w+' hand raised',(await text()).includes('Lower hand'));
   await click('panel-close');
   ok(w+' mini bar docked above composer',await ev('var m=document.getElementById("bqAudioMiniBar");return !!m&&m.nextElementSibling===document.getElementById("composer")&&peerCount===1'));
   await ev('toggleChatOverlay()');await wait(100);
   ok(w+' mini bar floats when chat closes',await ev('return document.getElementById("bqAudioMiniBar").classList.contains("bqac-floating")'));
   await ev('document.querySelector("#bqAudioMiniBar .miniopen").click()');await wait(80);
   await ev('parts.me.role="speaker";emit("participants");');await wait(80);
   await click('talk');
   ok(w+' mic explainer before permission',await ev('return micCalls===0&&document.body.innerText.includes("Ready to talk?")'));
   await ev('micDeny=true');
   await click('mic-continue');
   ok(w+' denied state',(await text()).includes('Your microphone is blocked'));
   await click('header-leave');
   ok(w+' left and cleaned',await ev('return !bqAudioRooms._state.roomId&&!document.getElementById("bqAudioMiniBar")'));
   await checkErrors();
 }
 await open('');
 ok('fallback channel row',await ev('return !!document.getElementById("bqAudioChannelSelect")'));
 await ev('renderOverlayChat()');
 ok('cached featured card',await ev('return !!document.getElementById("bqAudioEntryCard")'));
 await ev('[...document.querySelectorAll("#bqAudioEntryCard button")].find(b=>b.textContent.includes("Start a room")).click()');await wait(300);
 ok('start room form',await ev('return !!document.getElementById("bqAudioCreateTitle")'));
 await ev('document.getElementById("bqAudioCreateTitle").value="My first room";document.querySelector("[data-bqac=go-live]").click()');await wait(300);
 ok('host created and joined',await ev('return bqAudioRooms._state.role==="host"&&micCalls===0'));
 await click('header-leave');
 ok('host leave confirmation',(await text()).includes('Leave and end this room?'));
 await click('confirm-no');
 await ev('window.oldNow=Date.now;var base=Date.now();Object.defineProperty(document,"hidden",{value:true,configurable:true});document.dispatchEvent(new Event("visibilitychange"));Date.now=()=>base+121000;');
 await wait(400);
 await ev('Object.defineProperty(document,"hidden",{value:false,configurable:true});Date.now=oldNow;document.dispatchEvent(new Event("visibilitychange"));');
 await wait(100);
 ok('hidden 2 minutes leaves',await ev('return !bqAudioRooms._state.roomId&&calls.some(c=>c.name==="audioRoomLeave"&&c.data.handoff===true)'));
 await checkErrors();

 for(const reason of ['room_full','ended','room_cap']){
   await open('');
   await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
   await ev('joinError='+JSON.stringify(reason));
   await click('join-room1234');
   const t=await text();
   ok(reason+' state',reason==='room_full'?t.includes('This room is full'):reason==='ended'?t.includes('This room has ended'):t.includes('Rooms are full right now'));
 }
 await open('mode=premium');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 ok('premium upsell',(await text()).includes('See Premium'));
 await open('mode=paid');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 ok('paid member join copy',(await text()).includes('Join and listen')&&!(await text()).includes('Free until Jan 3'));
 for(const mode of ['off','kids']){
   await open('mode='+mode);
   ok(mode+' hidden',await ev('return !document.getElementById("bqAudioLiveBtn")&&!document.getElementById("bqAudioEntryCard")'));
 }
 await open('user=out');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(100);
 await ev('[...document.querySelectorAll("#bqAudioTeaser button")].find(b=>b.textContent.includes("Sign in")).click()');
 ok('signed out teaser leads to sign in',await ev('return calls.some(c=>c.name==="signIn")&&!window.bqAudioRooms&&!window.bqAudioRoomUI&&!Array.from(document.scripts).some(s=>s.src.includes("audio-rooms"))&&calls.filter(c=>c.name.startsWith("audioRoom")).every(c=>c.name==="audioRoomStatus")'));
 await open('user=out&mode=off');
 ok('signed out flag off hidden',await ev('return !document.getElementById("bqAudioLiveBtn")'));

 await open('');
 await ev('serverStatus.limits.maxSpeakers=10;document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 await click('join-room1234');
 await ev('for(let i=0;i<8;i++)parts["extra"+i]={username:"Speaker "+i,role:"speaker",present:true};emit("participants");');await wait(100);
 ok('ten configured speaker seats',(await text()).includes('10 of 10 seats') && await ev('return document.querySelectorAll("#bqAudioRoomPanel .person").length===10'));
 await ev('serverStatus.limits.maxSpeakers=6;bqAudioChatEntry.setStatus(serverStatus);bqAudioRoomUI.event("render");');await wait(100);
 ok('six visible speaker seats',(await text()).includes('10 of 6 seats') && await ev('return document.querySelectorAll("#bqAudioRoomPanel .person").length===6'));
 ok('phase 1 hides Nacho and captions',await ev('return !document.querySelector("#bqAudioRoomPanel .nacho,#bqAudioRoomPanel .captions")'));
 await ev('parts.me.role="speaker";emit("participants");');await wait(100);
 await click('talk');await click('mic-continue');
 ok('speaker microphone enabled after consent',await ev('return micCalls===1&&bqAudioRooms._state.micOn'));
 await click('talk');
 ok('speaker can mute',await ev('return !bqAudioRooms._state.micOn'));
 await click('more');await click('report-room');
 await ev('document.getElementById("bqAudioReportReason").value="spam";document.querySelector("[data-bqac=report-send]").click()');await wait(100);
 ok('report uses existing server call',await ev('return calls.some(c=>c.name==="audioRoomReport"&&c.data.reason==="spam"&&c.data.kind==="room")'));
 await ev('pc.connectionState="disconnected";pc.dispatchEvent(new Event("connectionstatechange"));');await wait(100);
 ok('connection loss shows reconnecting',(await text()).includes('Reconnecting'));
 await wait(8100);
 ok('retry available after eight seconds',await ev('return !!document.querySelector("[data-bqac=retry]")'));
 await click('retry');await wait(150);
 ok('retry rejoins muted',await ev('return calls.filter(c=>c.name==="audioRoomJoin").length===2&&!bqAudioRooms._state.micOn&&micCalls===1'));
 await ev('window.roomDoc={status:"ended",endReason:"host_left"};emit("room");');await wait(100);
 ok('live room ending is shown',(await text()).includes('This room has ended')&&await ev('return !bqAudioRooms._state.roomId&&Object.keys(listeners).length===0'));
 await checkErrors();

 await open('');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 await click('join-room1234');
 await ev('serverStatus=Object.assign({},serverStatus,{eligible:false,reason:"premium_required",premiumRequired:true});bqAudioRoomUI.event("heartbeatError",{details:{reason:"premium_required"},message:"Premium"});');
 await wait(150);
 ok('cutover ends audio and shows upsell',(await text()).includes('See Premium')&&await ev('return !bqAudioRooms._state.roomId'));
 await checkErrors();

 await open('');
 await ev('toggleChatOverlay();currentUser.familySeat=true;toggleChatOverlay()');await wait(100);
 ok('family seat hidden',await ev('return !document.getElementById("bqAudioLiveBtn")&&!document.getElementById("bqAudioEntryCard")'));

 await open('');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 await ev('var f=firebase.functions;firebase.functions=function(){return {httpsCallable:function(name){if(name==="audioRoomJoin")return function(data){calls.push({name:name,data:data});return new Promise(function(resolve){window.finishJoin=function(){resolve({data:{roomId:data.roomId,role:"listener",joinToken:"t",sessionId:"s",room:{title:"Delayed room"}}});};});};return f().httpsCallable(name);}};};');
 await click('join-room1234');
 ok('joining shows cancel',(await text()).includes('Cancel'));
 await click('cancel-join');
 await ev('finishJoin()');await wait(150);
 ok('canceled join leaves and never connects',await ev('return peerCount===0&&!bqAudioRooms._state.roomId&&calls.some(c=>c.name==="audioRoomLeave")'));
 await checkErrors();

 await p.setViewport({width:1280,height:800,deviceScaleFactor:1});
 await open('');
 await ev('delete serverStatus.limits;document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 await click('join-room1234');
 await ev('for(let i=0;i<8;i++)parts["extra"+i]={username:"Speaker "+i,role:"speaker",present:true};emit("participants");');await wait(100);
 ok('default stage shows six speakers',await ev('return document.querySelectorAll("#bqAudioRoomPanel .person").length===6'));
 ok('laptop room remains beside chat',await ev('var a=document.getElementById("bqAudioRoomPanel").getBoundingClientRect();var c=document.getElementById("globalChatMessages").getBoundingClientRect();return a.width>0&&c.width>0&&a.right<=c.left+1&&c.bottom>c.top;'));

 await ev('parts.host.present=false;parts.a.role="host";window.roomDoc={status:"live",hostName:"Sam",hostChangeSeq:1};emit("participants");emit("room");');await wait(100);
 ok('room announces new host',await ev('return document.getElementById("bqAudioHostNotice").innerText==="Sam is the host now"&&document.getElementById("bqAudioAnnouncer").textContent.includes("Sam is the host now")'));
 await click('panel-close');
 ok('minimized room shows new host',await ev('return document.getElementById("bqAudioMiniBar").innerText.includes("Sam is the host now")'));

 await ev('parts.me.role="host";parts.a.role="speaker";window.roomDoc={status:"live",hostName:"Me",hostChangeSeq:2};emit("participants");emit("room");');await wait(100);
 ok('receiving player becomes host',await ev('return bqAudioRooms._state.role==="host"&&document.getElementById("bqAudioMiniBar").innerText.includes("Me is the host now")&&micCalls===0'));
 await ev('var f=firebase.functions;firebase.functions=function(){return {httpsCallable:function(name){if(name==="audioRoomLeave")return async function(data){calls.push({name:name,data:data});return {data:{left:true,transferred:true,newHostName:"Sam"}};};return f().httpsCallable(name);}};};var old=Date.now;Object.defineProperty(document,"hidden",{value:true,configurable:true});document.dispatchEvent(new Event("visibilitychange"));var base=old();Date.now=()=>base+121000;Object.defineProperty(document,"hidden",{value:false,configurable:true});document.dispatchEvent(new Event("visibilitychange"));');
 await wait(100);
 ok('departing host sees who took over',(await text()).includes('Sam is the host now'));
 await checkErrors();


 await open('user=out');
 ok('signed-out public status is cached',await ev('var c=JSON.parse(sessionStorage.getItem("bqAudioStatusV1"));return !!c&&Object.keys(c).sort().join(",")==="at,enabled"&&c.enabled===true&&calls.filter(x=>x.name==="audioRoomStatus").length===1;'));
 await p.goto('http://127.0.0.1:'+port+'/?user=out');
 await ev('toggleChatOverlay()');await wait(150);
 ok('reloading reuses signed-out cached status',await ev('return !!document.getElementById("bqAudioLiveBtn")&&!calls.some(c=>c.name==="audioRoomStatus")'));
 await ev('sessionStorage.setItem("bqAudioStatusV1",JSON.stringify({enabled:true,at:Date.now()-301000}));bqAudioChatEntry.refresh(true)');await wait(100);
 ok('expired public status is fetched again',await ev('return calls.filter(c=>c.name==="audioRoomStatus").length===1'));

 await open('user=out');
 await ev('authUser={uid:"me"};serverStatus={enabled:true,eligible:true,reason:"",premiumRequired:false,reactions:[],topics:[]};sessionStorage.removeItem("bqAudioStatusV1");bqAudioChatEntry.refresh(true)');await wait(150);
 ok('signed-in player fetches full status without caching it',await ev('return calls.some(c=>c.name==="audioRoomStatus")&&bqAudioChatEntry.status().eligible===true&&sessionStorage.getItem("bqAudioStatusV1")===null'));

 await open('user=out');
 await p.goto('http://127.0.0.1:'+port+'/?user=out');
 await ev('Object.defineProperty(window,"sessionStorage",{get:function(){throw new Error("blocked");},configurable:true});toggleChatOverlay()');await wait(150);
 ok('blocked session storage falls back to status call',await ev('return !!document.getElementById("bqAudioLiveBtn")&&calls.filter(c=>c.name==="audioRoomStatus").length===1'));
 await checkErrors();

 for(const ai of ['', 'false', 'true']){
   await open(ai?'ai='+ai:'');
   await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
   await ev('window.manualAgree=true');
   await click('join-room1234');
   ok('join waits for Agree ('+(ai||'missing')+')',await ev('var b=document.getElementById("bqAudioAgreeYes");if(!b)return false;var r=b.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===b&&!calls.some(c=>c.name==="audioRoomJoin")&&peerCount===0;'));
   await ev('document.getElementById("bqAudioAgreeNo").click()');await wait(100);
   ok('declining agreement does not join ('+(ai||'missing')+')',await ev('return !bqAudioRooms._state.roomId&&!document.getElementById("bqAudioAgree")&&!calls.some(c=>c.name==="audioRoomJoin"||c.name==="audioRoomAgree")&&peerCount===0'));
   await click('join-room1234');
   await click('cancel-join');
   ok('canceling join closes agreement ('+(ai||'missing')+')',await ev('return !document.getElementById("bqAudioAgree")&&!bqAudioRooms.ui.isJoining()&&!calls.some(c=>c.name==="audioRoomJoin")'));
   await click('join-room1234');
   await ev('document.getElementById("bqAudioAgreeYes").click()');await wait(200);
   const expected=ai==='true'?'AI listening: Nacho checks speech for safety':"Nacho moderates this room. Audio isn't recorded or AI-checked yet.";
   ok('new room UI shows fixed indicator ('+(ai||'missing')+')',await ev('var i=document.getElementById("bqAudioAiIndicator");return !!i&&i.getClientRects().length>0&&i.textContent==='+JSON.stringify(expected)));
   await click('panel-close');
   ok('mini bar shows fixed indicator ('+(ai||'missing')+')',await ev('var i=document.getElementById("bqAudioMiniAiIndicator");return !!i&&i.getClientRects().length>0&&i.textContent==='+JSON.stringify(expected)));
   await checkErrors();
 }
 await open('');
 await ev('document.getElementById("bqAudioLiveBtn").click()');await wait(250);
 await ev('window.manualAgree=true');
 await ev('[...document.querySelectorAll("#bqAudioRoomPanel button")].find(b=>b.textContent.includes("Start a room")).click()');await wait(100);
 await ev('document.getElementById("bqAudioCreateTitle").value="Consent room";document.querySelector("[data-bqac=go-live]").click()');await wait(100);
 ok('create waits for Agree',await ev('return !!document.getElementById("bqAudioAgree")&&!calls.some(c=>c.name==="audioRoomCreate")'));
 await ev('document.getElementById("bqAudioAgreeNo").click()');await wait(100);
 ok('declining start returns to form',await ev('return !calls.some(c=>c.name==="audioRoomCreate")&&document.getElementById("bqAudioCreateTitle")?.value==="Consent room"'));
 await click('go-live');
 await ev('document.getElementById("bqAudioAgreeYes").click()');await wait(250);
 ok('host agrees once before creating and joining',await ev('return bqAudioRooms._state.role==="host"&&agreements.length===1&&agreements[0].action==="start"&&calls.map(c=>c.name).filter(n=>["audioRoomAgree","audioRoomCreate","audioRoomJoin"].includes(n)).join(",")==="audioRoomAgree,audioRoomCreate,audioRoomJoin"'));
 await checkErrors();

 await runServerChecks(ok);
 }finally{if(b)await b.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exit(1);});
