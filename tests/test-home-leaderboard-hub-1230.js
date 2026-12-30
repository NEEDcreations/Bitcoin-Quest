#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = n => fs.readFileSync(path.join(root, n), 'utf8');
const html = read('index.html');
const ranking = read('ranking.js');

let doc;
function classes(el) {
    const set = () => new Set((el.attrs.class || '').split(/\s+/).filter(Boolean));
    return {
        contains: c => set().has(c),
        add: c => { const s = set(); s.add(c); el.attrs.class = [...s].join(' '); },
        remove: c => { const s = set(); s.delete(c); el.attrs.class = [...s].join(' '); }
    };
}
class El {
    constructor(tag) {
        this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.parentNode = null;
        this.listeners = {}; this.ownText = ''; this.value = ''; this.scrollTop = 0; this.disabled = false;
        this.classList = classes(this); this.isConnected = true;
    }
    get id() { return this.attrs.id || ''; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    setAttribute(k,v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    contains(c) { for (let n=c; n; n=n.parentNode) if(n===this) return true; return false; }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    matches(sel) {
        return sel.split(',').some(part => {
            part = part.trim();
            if (part[0] === '#') return this.id === part.slice(1);
            if (part[0] === '.') return this.classList.contains(part.slice(1));
            const m = part.match(/^\[([^\]]+)\]$/);
            if (m) return this.hasAttribute(m[1]);
            return this.tagName === part.toUpperCase();
        });
    }
    querySelectorAll(sel) { return this.all().filter(c => c.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for(let n=this;n;n=n.parentNode) if(n.matches && n.matches(sel)) return n; return null; }
    set innerHTML(v) {
        this.children = []; this.ownText = '';
        const stack=[this];
        const decode=s=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&');
        for (const tok of String(v).match(/<[^>]+>|[^<]+/g) || []) {
            if (tok.startsWith('</')) { stack.pop(); continue; }
            if (tok.startsWith('<')) {
                const tag=tok.match(/^<([\w-]+)/)[1];
                const el=new El(tag);
                for(const a of tok.slice(tag.length+1,-1).matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(a[1],decode(a[2]||''));
                stack[stack.length-1].appendChild(el);
                if(tag!=='input') stack.push(el);
            } else stack[stack.length-1].ownText += decode(tok);
        }
    }
    get innerHTML() { return this.all().map(e=>e.tagName).join('') + this.textContent; }
    get textContent() { return this.ownText + this.children.map(c=>c.textContent).join(''); }
    set textContent(v) { this.children=[]; this.ownText=String(v); }
    addEventListener(t,f) { (this.listeners[t] ||= []).push(f); }
    removeEventListener(t,f) { this.listeners[t]=(this.listeners[t]||[]).filter(x=>x!==f); }
    focus() {
        if(doc.activeElement===this) return;
        doc.activeElement=this;
        (doc.listeners.focusin||[]).slice().forEach(f=>f({target:this}));
    }
    getClientRects() {
        for(let n=this;n;n=n.parentNode) if(n.hidden) return [];
        return [{}];
    }
    click() {
        const e={target:this,preventDefault(){},stopPropagation(){}};
        for(let n=this;n;n=n.parentNode) (n.listeners && n.listeners.click || []).forEach(f=>f(e));
    }
}
function setup(options={}) {
    doc={listeners:{},activeElement:null};
    doc.body=new El('body');
    doc.addEventListener=El.prototype.addEventListener;
    doc.removeEventListener=El.prototype.removeEventListener;
    doc.getElementById=id=>doc.body.all().find(e=>e.id===id)||null;
    const start=html.indexOf('    <div id="homeLbDialog"');
    const endMarker='            <div id="homeLbMine" aria-label="Your rank" hidden></div>';
    const end=html.indexOf('\n    </div>',html.indexOf(endMarker))+'\n    </div>'.length;
    doc.body.innerHTML='<main>'+ '<button id="homeLeaderboardBtn">LEADERBOARD</button>' +'<button id="lbFloatBtn">🏆</button><h3 id="bqRailLbHead">Leaderboard <small>XP, all time</small></h3>'+'</main><div id="leaderboard"></div>'+html.slice(start,end);
    const win={listeners:{},addEventListener:El.prototype.addEventListener,removeEventListener:El.prototype.removeEventListener};
    const reads=[], timers=new Map(); let timerId=0;
    const rows=Array.from({length:60},(_,i)=>({uid:'u'+(i+1),username:'Player'+(i+1),value:1000-i,points:1000-i,rank:i+1}));
    if(options.rows) rows.splice(0,rows.length,...options.rows);
    const docs={
        'stats/lb_xp_alltime':{rows,updatedAt:Date.now()},
        'stats/tctv_minutes_leaderboard':{rows:[{uid:'u1',name:'Watcher',minutes:321,seconds:19260},{uid:'me',name:'Myself',minutes:12,seconds:720}]},
        'stats/streak_leaderboard':{alltime:[{username:'Myself',streak:8,rank:1}],current:[]},
        ...options.docs
    };
    function ref(p) {
        const q={
            doc:id=>ref(p+'/'+id), collection:id=>ref(p+'/'+id),
            where(){return q;},orderBy(){return q;},limit(){return q;},
            async get(){
                reads.push(p);
                if(options.pending) return new Promise(()=>{});
                if(options.fail) throw new Error('offline');
                const d=docs[p];
                return {exists:d!==undefined,data:()=>d,forEach(){},empty:true};
            }
        };
        return q;
    }
    const store=new Map(Object.entries(options.cache||{}));
    const me={uid:'me',isAnonymous:false};
    const ctx={
        window:win,document:doc,console,Promise,Date,Object,Array,Number,String,
        db:{collection:id=>ref(id)},
        auth:{currentUser:me,onAuthStateChanged(){return ()=>{};}},
        currentUser:options.currentUser||{username:'Myself',points:10},
        localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,String(v))},
        setTimeout:f=>{timers.set(++timerId,f);return timerId;},
        clearTimeout:id=>timers.delete(id),
        hideLeaderboard(){}
    };
    win.window=win;
    vm.createContext(ctx);
    function cut(a,b){const i=ranking.indexOf(a),j=ranking.indexOf(b,i+1);assert(i>=0&&j>i,a);return ranking.slice(i,j);}
    let existing=cut('var LbPrefix =','// Top 25 paint now.');
    existing+=cut('function _lbCapRows','function _lbStashMore');
    existing+=cut('function _lbRankAuthUser','function _lbRankBox');
    existing+=cut('function _lbAuthReady','// One public snapshot doc per board.');
    existing+=cut('var LB_BOARDS =','function _lbXpRowHtml');
    existing+=cut('function _lbPctValue','function _lbSortRows');
    existing+=cut('var QUEST_LB_DOC =','var QUEST_LB_NOTE =');
    existing+="var TCTV_MINUTES_LB_DOC='tctv_minutes_leaderboard';\n";
    vm.runInContext(read('badge-tiers.data.js'),ctx);
    vm.runInContext(existing,ctx);
    vm.runInContext(cut('// BEGIN Home leaderboards','// END Home leaderboards'),ctx);
    const $=doc.getElementById;
    const tab=id=>rootClick($('homeLbTab-'+id));
    function rootClick(el){assert(el);el.click();}
    function key(k,target,shiftKey=false){
        const e={key:k,target:target||doc.activeElement,shiftKey,defaultPrevented:false,
            preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){}};
        (win.listeners.keydown||[]).slice().forEach(f=>f(e));
    }
    return {$,doc,win,reads,timers,options,tab,key,store,list:()=>$('homeLbBody').all().filter(e=>e.classList.contains('home-lb-row')).map(e=>e.textContent)};
}
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{
 let passed=0;
 async function test(name,fn){await fn();passed++;console.log('✅ '+name);}

 await test('Home button is below the main actions and mirrors 404.html',()=>{
   const i=html.indexOf('id="homeLeaderboardBtn"');
   assert(i>html.indexOf('id="homeGuestCta"'));
   assert(i>html.indexOf('id="homeLearnCard"'));
   assert(i<html.indexOf('id="homeMoreToggle"'));
   assert.strictEqual(read('404.html'),html);
   const css=html.split('<style id="homeLaptopLeaderboardStyles">')[1].split('</style>')[0];
   assert(/#home #bqRailTop, html #home #bqRailChat \{[^}]*overflow-y: auto/.test(css));
 });
 await test('shows 10, expands to 50, searches all 50 and preserves ranks',async()=>{
   const t=setup();
   assert.strictEqual(t.reads.length,0);
   t.win.openHomeLeaderboards(t.$('homeLeaderboardBtn'));await flush();
   assert.strictEqual(t.list().length,10);
   assert.strictEqual(t.doc.activeElement.id,'homeLbClose');
   assert(t.$('homeLbMine').textContent.includes('50+'));
   t.$('homeLbMore').click();assert.strictEqual(t.list().length,50);
   t.$('homeLbMore').click();assert.strictEqual(t.list().length,10);
   const count=t.reads.length;
   t.$('homeLbSearch').value='@player42';
   t.$('homeLbSearch').listeners.input[0].call(t.$('homeLbSearch'));
   assert.strictEqual(t.list().length,1);assert(t.list()[0].startsWith('#42'));
   t.$('homeLbSearch').value='Player55';
   t.$('homeLbSearch').listeners.input[0].call(t.$('homeLbSearch'));
   assert.strictEqual(t.list().length,0);assert(t.$('homeLbBody').textContent.includes('No match'));
   assert.strictEqual(t.reads.length,count);
 });
 await test('all tabs load existing data; Timechain TV shows tiers only',async()=>{
   const t=setup();t.win.openHomeLeaderboards();await flush();
   t.tab('tctv');await flush();
   const text=t.$('homeLbBody').textContent+t.$('homeLbMine').textContent;
   assert(text.includes('Silver'),text);assert(text.includes('Bronze'),text);
   assert(!/321|19260|\bmin\b/.test(text),text);
   for(const id of ['streak','quest','predict','pvp','favor','raid','factions','countries','xp']){
      t.tab(id);await flush();await flush();
      assert(!t.$('homeLbBody').textContent.includes('Could not load'),id+': '+t.$('homeLbBody').textContent);
      const periods=t.$('homeLbPeriods').children.slice();
      for(let i=1;i<periods.length;i++){t.$('homeLbPeriods').children[i].click();await flush();await flush();
        assert(!t.$('homeLbBody').textContent.includes('Could not load'),id+' period '+i+': '+t.$('homeLbBody').textContent);
      }
   }
 });
 await test('escapes names, masks email-like names and pins own rank',async()=>{
   const t=setup({rows:[{uid:'x',username:'<b>Bad</b>',points:9},{uid:'y',username:'person@example.com',points:8},{uid:'me',username:'Myself',points:7}]});
   t.win.openHomeLeaderboards();await flush();
   assert(!t.$('homeLbBody').all().some(e=>e.tagName==='B'));
   assert(t.$('homeLbBody').textContent.includes('<b>Bad</b>'));
   assert(!t.$('homeLbBody').textContent.includes('person@example.com'));
   assert(t.$('homeLbMine').textContent.startsWith('Your rank#3'));
 });
 await test('timeout, error and Retry work; closing restores focus',async()=>{
   const t=setup({pending:true});const b=t.$('homeLeaderboardBtn');
   t.win.openHomeLeaderboards(b);await flush();
   [...t.timers.entries()].forEach(([id,f])=>{t.timers.delete(id);f();});
   assert(t.$('homeLbRetry'));assert(t.$('homeLbBody').textContent.includes('taking longer'));
   t.options.pending=false;t.options.fail=true;
   t.$('homeLbRetry').click();await flush();assert(t.$('homeLbBody').textContent.includes('Could not load'));
   t.options.fail=false;t.$('homeLbRetry').click();await flush();
   assert.strictEqual(t.list().length,10);
   const first=t.$('homeLbTab-xp');
   t.key('ArrowRight',first);assert.strictEqual(t.doc.activeElement.id,'homeLbTab-streak');await flush();
   const close=t.$('homeLbClose');close.focus();t.key('Tab',close,true);
   assert(t.$('homeLbDialog').contains(t.doc.activeElement));assert.notStrictEqual(t.doc.activeElement,close);
   t.key('Tab',t.doc.activeElement,false);assert.strictEqual(t.doc.activeElement,close);
   t.key('Escape');assert(t.$('homeLbDialog').hidden);assert.strictEqual(t.doc.activeElement,b);
   assert(!t.doc.body.children[0].hasAttribute('inert'));assert.strictEqual(t.timers.size,0);
 });
 await test('Home trophy and rail header open the new window and keep Lurker credit',async()=>{
   const t=setup();
   const trophy=t.$('lbFloatBtn'), head=t.$('bqRailLbHead');
   function fire(type,target,extra={}){
     const e={type,target,button:0,key:extra.key,defaultPrevented:false,stopped:false,
       preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;}};
     (t.win.listeners[type]||[]).slice().forEach(f=>f(e));
     return e;
   }
   const click=fire('click',trophy);await flush();
   assert(click.stopped&&click.defaultPrevented);
   assert(!t.$('homeLbDialog').hidden);
   assert.strictEqual(t.store.get('btc_lb_opens'),'1');
   assert([...t.store.keys()].some(k=>k.startsWith('btc_lb_visited_')));
   t.key('Escape');assert(t.$('homeLbDialog').hidden);
   assert.strictEqual(t.doc.activeElement,trophy);
   const key=fire('keydown',head.children[0]||head,{key:'Enter'});await flush();
   assert(key.stopped);assert(!t.$('homeLbDialog').hidden);
   assert.strictEqual(t.store.get('btc_lb_opens'),'2');
   t.win.closeHomeLeaderboards();
   assert.strictEqual(t.doc.activeElement,head);
   const space=fire('keydown',trophy,{key:' '});
   assert(!space.stopped);assert(t.$('homeLbDialog').hidden);
   t.doc.body.classList.add('bq-mode-lite');
   const lite=fire('click',trophy);
   assert(!lite.stopped);assert(t.$('homeLbDialog').hidden);
   assert.strictEqual(t.store.get('btc_lb_opens'),'2');
   t.doc.body.classList.remove('bq-mode-lite');
   const other=fire('click',t.$('homeLeaderboardBtn'));
   assert(!other.stopped);
 });
 console.log(passed+' tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
