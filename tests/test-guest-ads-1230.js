#!/usr/bin/env node
// Guests see display ads only after confirming 18+ on this device.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const root = path.join(__dirname, '..');
const code = fs.readFileSync(path.join(root, 'ads.js'), 'utf8');
function loadPlaywright() {
 for (const p of ['playwright','playwright-core','/home/box/playwright-node/node_modules/playwright','/home/box/playwright-node/node_modules/playwright-core','/home/box/pwtool/node_modules/playwright-core']) {
  try { return require(p); } catch(e) {}
 }
 return null;
}
let passed=0, failed=0;
(async()=>{
 const pw=loadPlaywright();
 if(!pw) throw new Error('playwright is required');
 const PAGE='<!doctype html><html><head></head><body><div id="home"><div class="home-inner"><div id="homeHero"></div><div id="bqAadsHome" class="bq-ad-slot bq-ad-slot-home" hidden></div></div></div><div id="walletModal" class="hidden"></div></body></html>';
 const srv=http.createServer((q,r)=>{r.writeHead(200,{'Content-Type':'text/html'});r.end(PAGE);});
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+srv.address().port;
 const browser=await pw.chromium.launch({executablePath:['/usr/bin/google-chrome-stable','/usr/bin/google-chrome'].find(x=>fs.existsSync(x)),headless:true,args:['--no-sandbox']});
 async function open(o) {
  o=o||{};
  const ctx=await browser.newContext();
  const p=await ctx.newPage();
  p.ads=[]; p.errors=[];
  p.on('pageerror',e=>p.errors.push(e.message));
  await p.route('**/*',route=>{
   const u=route.request().url();
   if(u.includes('/cdn-cgi/trace')) return route.fulfill({status:200,body:'loc='+(o.country||'US')+'\n'});
   if(u.startsWith(base)) return route.continue();
   if(/a-ads\.com|googlesyndication|doubleclick/.test(u)) p.ads.push(u);
   return route.fulfill({status:200,contentType:u.includes('adsbygoogle')?'text/javascript':'text/html',body:u.includes('adsbygoogle')?'':'ad'});
  });
  await p.addInitScript(o=>{
   let u=null;
   if(o.anon) u={uid:'anon1',isAnonymous:true};
   if(o.signed) u={uid:'signed1',isAnonymous:false};
   const auth={currentUser:u,onAuthStateChanged(cb){window.__authCb=cb;if(!o.pendingAuth)setTimeout(()=>cb(auth.currentUser),0);}};
   const db=()=>({collection:()=>({doc:()=>({
    get:()=>o.fail ? Promise.reject(new Error('offline')) : Promise.resolve({exists:o.doc!==undefined,data:()=>Object.assign({},o.doc)}),
    set:()=>Promise.resolve()
   })})});
   db.FieldValue={increment:()=>1};
   window.firebase={auth:()=>auth,firestore:db};
   if(o.approved) window.BQ_ADSENSE_APPROVED=true;
   if(o.gpc)Object.defineProperty(navigator,'globalPrivacyControl',{get:()=>true});
   window.__signIn=()=>{auth.currentUser={uid:'signed1',isAnonymous:false};window.__authCb(auth.currentUser);};
  },o);
  await p.goto(base+(o.path||'/'));
  if(o.choice) await p.evaluate(c=>localStorage.setItem('bq_ads_guest_choice',c),o.choice);
  await p.addScriptTag({content:code});
  await p.waitForTimeout(350);
  return p;
 }
 const state=p=>p.evaluate(()=>({
  prompt:!!document.querySelector('.bq-ad-slot:not([hidden]) #bqGuestAdPrompt'),
  ads:document.querySelectorAll('iframe[data-aa],ins.adsbygoogle').length,
  choice:localStorage.getItem('bq_ads_guest_choice'),
  reason:bqAds.decide().reason
 }));
 async function test(name,fn){
  try{await fn();console.log('PASS '+name);passed++;}
  catch(e){console.log('FAIL '+name+': '+(e.stack||e));failed++;}
 }
 async function close(p){assert.deepStrictEqual(p.errors,[]);await p.context().close();}
 try{
  for(const anon of [false,true]){
   await test((anon?'anonymous guest':'signed-out guest')+': Yes loads ads and is remembered',async()=>{
    const p=await open({anon});
    let s=await state(p);
    assert.strictEqual(s.prompt,true,JSON.stringify(s));
    assert.strictEqual(s.ads,0); assert.strictEqual(p.ads.length,0);
    await p.click('[data-guest-ad="adult"]');
    await p.waitForSelector('iframe[data-aa]');
    s=await state(p); assert.strictEqual(s.choice,'adult'); assert.strictEqual(s.prompt,false);
    await p.reload(); await p.addScriptTag({content:code});
    await p.waitForSelector('iframe[data-aa]');
    assert.strictEqual((await state(p)).prompt,false);
    await close(p);
   });
   await test((anon?'anonymous guest':'signed-out guest')+': No loads nothing and is remembered',async()=>{
    const p=await open({anon});
    await p.evaluate(()=>{localStorage.setItem('unrelated','keep');});
    await p.click('[data-guest-ad="declined"]');
    await p.waitForTimeout(100);
    let s=await state(p);
    assert.strictEqual(s.prompt,false);assert.strictEqual(s.ads,0);assert.strictEqual(s.choice,'declined');
    assert.strictEqual(await p.evaluate(()=>localStorage.getItem('unrelated')),'keep');
    await p.reload();await p.addScriptTag({content:code});await p.waitForTimeout(350);
    s=await state(p);assert.strictEqual(s.prompt,false);assert.strictEqual(p.ads.length,0);
    await close(p);
   });
  }
  await test('guest sees the same Learn and arcade ads and navigation removes ads on excluded screens',async()=>{
   const p=await open({choice:'adult'});
   assert.strictEqual((await state(p)).ads,1);
   for(const [surface,id] of [['learning-quests','bqAdsenseLearn'],['proof-of-play','bqAdsenseArcade'],['arcade','bqAdsenseArcade']]){
    await p.evaluate(surface=>{
     window.currentPage='home';
     if(surface==='learning-quests'&&!document.getElementById('lqHub')){const h=document.createElement('div');h.id='lqHub';h.innerHTML='<div></div>';document.body.appendChild(h);}
     if(surface!=='learning-quests'){const h=document.getElementById('lqHub');if(h)h.remove();if(!document.getElementById('popOverlay')){const o=document.createElement('div');o.id='popOverlay';o.innerHTML='<div id="popBody"></div>';document.body.appendChild(o);}}
     bqAds.sync({surface});
    },surface);
    assert.strictEqual(await p.locator('#'+id+' iframe[data-aa]').count(),1,surface);
   }
   for(const surface of ['timechain-tv','wallet','withdraw','claim','kids','classroom']){
    const d=await p.evaluate(s=>bqAds.sync({surface:s}),surface);
    assert.strictEqual(d.show,false,surface);
    assert.strictEqual((await state(p)).ads,0,surface);
   }
   await close(p);
  });
  await test('restricted regions, paths and anonymous accounts get neither prompt nor ads',async()=>{
   const cases=[
    {country:'DE'},{country:'GB'},{country:'CH'},{country:'FR',anon:true},{country:'XX'},
    {path:'/?mode=kids'},{path:'/#/classroom'},{path:'/kids'},{path:'/classroom'},
    {anon:true,doc:{isKids:true}},{anon:true,doc:{classroom:true}},{anon:true,doc:{classroomSeat:true}},
    {anon:true,doc:{premium:{active:true}}},{anon:true,doc:{premium:{active:true,plan:'family_monthly'}}},
    {anon:true,doc:{ageUnder18:true}},{anon:true,doc:{ageConfirmBlocked:true}},
    {anon:true,fail:true},{pendingAuth:true},
    {signed:true},{signed:true,doc:{username:'t'}},{signed:true,doc:{over18:true,isKids:true}},
    {signed:true,doc:{over18:true,classroom:true}},{signed:true,doc:{over18:true,premium:{active:true}}}
   ];
   for(const c of cases)for(const choice of [undefined,'adult']){
    const p=await open(Object.assign({},c,{choice}));
    const s=await state(p);
    assert.strictEqual(s.prompt,false,JSON.stringify({c,choice,s}));
    assert.strictEqual(s.ads,0,JSON.stringify({c,choice,s}));
    assert.strictEqual(p.ads.length,0,JSON.stringify({c,choice,s}));
    await close(p);
   }
  });
  await test('signing in removes guest ads; signed-in adult still sees ads',async()=>{
   const p=await open({choice:'adult'});
   assert.strictEqual((await state(p)).ads,1);
   await p.evaluate(()=>window.__signIn());await p.waitForTimeout(100);
   assert.strictEqual((await state(p)).ads,0);
   await close(p);
   const q=await open({signed:true,doc:{over18:true,username:'t'}});
   assert.strictEqual((await state(q)).ads,1);assert.strictEqual((await state(q)).prompt,false);
   await close(q);
  });
  await test('guest privacy opt-out is honored and approved AdSense works after confirmation',async()=>{
   const p=await open({gpc:true,choice:'adult'});
   assert.strictEqual((await state(p)).ads,0);
   assert.strictEqual(p.ads.filter(u=>u.includes('a-ads.com')).length,0);
   await close(p);
   const q=await open({approved:true,gpc:true});
   assert.strictEqual(q.ads.length,0);
   await q.click('[data-guest-ad="adult"]');
   await q.waitForSelector('ins.adsbygoogle',{state:'attached'});
   assert.strictEqual(await q.locator('ins.adsbygoogle').getAttribute('data-npa-on-unknown'),'1');
   await close(q);
  });
  await test('legal pages disclose guest ads, partners, cookies and age confirmation',async()=>{
   const privacy=fs.readFileSync(path.join(root,'privacy.html'),'utf8');
   const terms=fs.readFileSync(path.join(root,'terms.html'),'utf8');
   assert.ok(privacy.includes('bq_ads_guest_choice'));
   assert.ok(privacy.includes('Ad partners and cookies.'));
   assert.ok(!privacy.includes('We never show ads to guests'));
   assert.ok(terms.includes('id="guest-ads"'));
   assert.ok(terms.includes('Google AdSense and A-ADS are our ad partners.'));
  });
 }finally{await browser.close();srv.close();}
 console.log(passed+' passed, '+failed+' failed');
 process.exit(failed?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
