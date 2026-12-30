import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import { webcrypto } from 'node:crypto';

const entry=new URL("../browser-extension/service-worker.js", import.meta.url);

test('local pause prevents new and delayed actions; old generation stays invalid after resume',async()=>{
  const text=await fs.readFile(entry,'utf8');
  let handler; const storage={disabled:true,clientId:'fixture'}, badges=[], effects=[];
  const ev=()=>({addListener(){}});
  let releaseGet;
  const chrome={
    runtime:{id:'fixture-extension',getManifest:()=>({version:'0.6.0'}),onInstalled:ev(),onStartup:ev(),onMessage:{addListener(fn){handler=fn;}}},
    storage:{local:{get:async()=>({...storage}),set:async x=>Object.assign(storage,x)},session:{get:async()=>({}),set:async()=>{}}},
    alarms:{create:async()=>{},clear:async()=>{},onAlarm:ev()},
    tabs:{onActivated:ev(),onRemoved:ev(),get:async()=>new Promise(r=>releaseGet=r),update:async(...a)=>{effects.push(a);return {id:7}},query:async()=>[]},
    windows:{onFocusChanged:ev(),update:async(...a)=>effects.push(a)},
    action:{setBadgeText:x=>badges.push(x.text),setBadgeBackgroundColor:()=>{}},
    scripting:{executeScript:async()=>{effects.push('injection');return [{result:{}}]}}
  };
  const ctx=vm.createContext({chrome,navigator:{userAgent:'Chrome'},crypto:webcrypto,console,setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext(text,ctx);
  await new Promise(r=>setImmediate(r));
  const local=(type,sender={id:'fixture-extension'})=>new Promise(r=>handler({type},sender,r));
  const label=(label,sender={id:'fixture-extension'})=>new Promise(r=>handler({type:'ao12SetProfileLabel',label},sender,r));
  assert.equal((await label('profile-demo',{id:'fixture-extension',tab:{id:5}})).ok,false);
  assert.equal((await label('<invalid>')).ok,false);
  assert.equal((await label('profile-demo')).ok,true);assert.equal(storage.ao12ProfileLabel,'profile-demo');
  assert.equal((await local('status')).profileLabel,'profile-demo');
  assert.equal(vm.runInContext('helloFrame("native").profileLabel',ctx),'profile-demo');
  const route=()=>new Promise(resolve=>{ctx.response=resolve;vm.runInContext('route({id:1,tool:"navigate",params:{tabId:7,url:"https://example.invalid/"}},response,()=>true)',ctx);});
  vm.runInContext('disabled=false; userDisabled=false',ctx);
  const spoof=await local('ao12Pause',{id:'fixture-extension',tab:{id:5}});
  assert.equal(spoof.ok,false);
  const running=route();
  await new Promise(r=>setImmediate(r));assert.equal(typeof releaseGet,'function');assert.ok(badges.includes('RUN'));
  assert.equal((await local('ao12Pause')).paused,true);assert.equal(storage.ao12Paused,true);assert.equal(badges.at(-1),'II');
  const denied=await route();assert.equal(denied.ok,false);assert.match(denied.error,/AO12_LOCAL_STOP/);
  assert.equal((await local('ao12Resume')).paused,false);assert.equal(storage.ao12Paused,false);
  releaseGet({id:7,url:'https://example.invalid/'});
  const old=await running;assert.equal(old.ok,false);assert.match(old.error,/AO12_LOCAL_STOP/);assert.equal(effects.length,0);
  const fresh=route();await new Promise(r=>setImmediate(r));releaseGet({id:7,url:'https://example.invalid/'});
  assert.equal((await fresh).ok,true);assert.equal(effects.length,1);
});

// Both the initial freshness measurement and post-action measurement are page
// injections. A request that stopped while awaiting Chrome APIs must never
// dispatch either read (or any fallback action) after that point.
const tick=()=>new Promise(r=>setImmediate(r));
const tab={id:7,url:'https://example.invalid/'};
const sig={u:tab.url,t:'fixture',n:1,b:20};
async function harness({getTab=async()=>tab, script=async()=>sig}={}) {
  const effects=[]; let handler;
  const ev=()=>({addListener(){}});
  const storage={disabled:true,clientId:'fixture'};
  const chrome={
    runtime:{id:'fixture-extension',getManifest:()=>({version:'0.5.0'}),onInstalled:ev(),onStartup:ev(),onMessage:{addListener(fn){handler=fn;}}},
    storage:{local:{get:async()=>({...storage}),set:async x=>Object.assign(storage,x)},session:{get:async()=>({}),set:async()=>{}}},
    alarms:{create:async()=>{},clear:async()=>{},onAlarm:ev()},
    tabs:{onActivated:ev(),onRemoved:ev(),get:getTab,query:async()=>[]},
    windows:{onFocusChanged:ev()},
    action:{setBadgeText(){},setBadgeBackgroundColor(){}},
    scripting:{executeScript:async call=>{
      effects.push(call.func.name);
      return [{result:await script(call.func.name)}];
    }}
  };
  const ctx=vm.createContext({chrome,navigator:{userAgent:'Chrome'},crypto:webcrypto,console,setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext(await fs.readFile(entry,'utf8'),ctx);
  await tick();
  vm.runInContext('disabled=false; userDisabled=false',ctx);
  let current=true;
  const local=type=>new Promise(r=>handler({type},{id:'fixture-extension'},r));
  const route=(tool,params)=>new Promise(resolve=>{
    ctx.request={id:1,tool,params:{tabId:tab.id,...params}};
    ctx.response=resolve;
    ctx.currentRoute=()=>current;
    vm.runInContext('route(request,response,currentRoute)',ctx);
  });
  return {effects,local,route,disconnect:()=>{current=false;}};
}
const commands=[
  ['click',{ref:'#a',humanMode:false}],
  ['type',{ref:'#a',text:'fixture',humanMode:false}],
  ['press_key',{key:'Enter'}],
  ['scroll',{x:0,y:100,expectRevision:'test-revision'}],
];
for (const [tool,params] of commands) {
  test(`pause/resume while resolving ${tool} blocks its freshness injection`,async()=>{
    let release;
    const h=await harness({getTab:()=>new Promise(r=>{release=r;})});
    const pending=h.route(tool,params);
    await tick(); assert.equal(typeof release,'function');
    assert.equal((await h.local('ao12Pause')).paused,true);
    assert.equal((await h.local('ao12Resume')).paused,false);
    release(tab);
    const result=await pending;
    assert.equal(result.ok,false); assert.match(result.error,/AO12_LOCAL_STOP/);
    assert.deepEqual(h.effects,[]);
  });
}
const actions=[
  ['click',{ref:'#a',humanMode:false},'pageClick'],
  ['click',{ref:'#a',force:true},'pageForceClick'],
  ['type',{ref:'#a',text:'fixture',humanMode:false},'pageTypeTrusted'],
  ['press_key',{key:'Enter'},'pagePressKey'],
  ['type',{ref:'#a',text:'fixture',humanMode:false},'pageType'],
];
for (const [tool,params,dispatch] of actions) {
  test(`pause after dispatch of ${dispatch} blocks post-action observation`,async()=>{
    let releaseAction;
    const h=await harness({script:async name=>{
      if(name==='pageSig') return sig;
      if(name===dispatch) return await new Promise(r=>{releaseAction=r;});
      // Make trusted type fail only for the test of the synthetic fallback.
      if(name==='pageTypeTrusted') return {ok:false,reason:'fixture'};
      return {ok:true};
    }});
    const pending=h.route(tool,params);
    await tick(); assert.equal(typeof releaseAction,'function');
    const before=[...h.effects];
    assert.equal(before.at(-1),dispatch);
    assert.equal((await h.local('ao12Pause')).paused,true);
    releaseAction({ok:true});
    const result=await pending;
    assert.equal(result.ok,false); assert.match(result.error,/AO12_LOCAL_STOP/);
    assert.deepEqual(h.effects,before);
  });
}
test('transport generation invalidation blocks late observation and preserves stop error',async()=>{
  let rejectSig;
  const h=await harness({script:()=>new Promise((_,reject)=>{rejectSig=reject;})});
  const pending=h.route('click',{ref:'#a',humanMode:false,expectRevision:'test-revision'});
  await tick(); assert.equal(typeof rejectSig,'function');
  h.disconnect();
  rejectSig(new Error('fixture: page context gone'));
  const result=await pending;
  assert.equal(result.ok,false); assert.match(result.error,/AO12_LOCAL_STOP/);
  assert.deepEqual(h.effects,['pageSig']);
});

test('failed pause storage remains visible and stopped across worker restart, then retry persists', async()=>{
  const text=await fs.readFile(entry,'utf8');
  const storage={disabled:true,clientId:'fixture'}, session={};
  let fail=true;
  const launch=async()=>{
    let handler; const badges=[];
    const ev=()=>({addListener(){}});
    const chrome={
      runtime:{id:'fixture-extension',getManifest:()=>({version:'0.6.0'}),onInstalled:ev(),onStartup:ev(),onMessage:{addListener(fn){handler=fn;}}},
      storage:{local:{get:async()=>({...storage}),set:async x=>{if(fail&&'ao12Paused' in x)throw Error('fixture storage unavailable');Object.assign(storage,x);}},session:{get:async()=>({...session}),set:async x=>Object.assign(session,x)}},
      alarms:{create:async()=>{},clear:async()=>{},onAlarm:ev()},
      tabs:{onActivated:ev(),onRemoved:ev()},windows:{onFocusChanged:ev()},
      action:{setBadgeText:x=>badges.push(x.text),setBadgeBackgroundColor(){}}
    };
    const ctx=vm.createContext({chrome,navigator:{userAgent:'Chrome'},crypto:webcrypto,console,setTimeout,clearTimeout,setInterval,clearInterval});
    vm.runInContext(text,ctx);await tick();
    return {local:type=>new Promise(r=>handler({type},{id:'fixture-extension'},r)),badges,ctx};
  };
  let h=await launch();
  const failure=await h.local('ao12Pause');
  assert.equal(failure.error,'PAUSE_STORAGE_UNAVAILABLE');
  assert.equal((await h.local('status')).pauseStorageState,'unavailable');
  assert.equal(h.badges.at(-1),'!');
  assert.equal(session.ao12PauseFallback,true);
  h=await launch();
  let status=await h.local('status');
  assert.equal(status.paused,true);assert.equal(status.pauseStorageState,'unavailable');
  assert.equal(vm.runInContext('paused',h.ctx),true);
  assert.equal((await h.local('ao12Resume')).ok,false);
  assert.equal((await h.local('status')).paused,true);
  fail=false;
  assert.equal((await h.local('ao12Pause')).ok,true);
  assert.equal(storage.ao12Paused,true);assert.equal(session.ao12PauseFallback,false);
  status=await h.local('status');
  assert.equal(status.pauseStorageState,'saved');
  assert.equal((await h.local('ao12Resume')).paused,false);
  assert.equal(storage.ao12Paused,false);
});

test('popup warns on pause write failure, enables retry and reflects worker status after reopen',async()=>{
  const {pathToFileURL}=await import('node:url');
  const popup=new URL('popup.js',typeof entry==='string'?pathToFileURL(entry):entry);
  const text=await fs.readFile(popup,'utf8');
  let status={paused:true,pauseStorageState:'unavailable',connected:true,port:9777};
  let result={ok:false,error:'PAUSE_STORAGE_UNAVAILABLE'};
  const elements=new Map();
  const element=id=>{
    if(!elements.has(id))elements.set(id,{classList:{add(){}},addEventListener(type,fn){this[type]=fn;},disabled:false,textContent:''});
    return elements.get(id);
  };
  const chrome={runtime:{id:'fixture-extension',getManifest:()=>({version:'0.6.0'}),sendMessage(msg,cb){cb(msg.type==='status'?status:result);}}};
  vm.runInNewContext(text,{document:{getElementById:element},chrome,setTimeout(){},setInterval(){}});
  assert.match(element('ao12Activity').textContent,/Pausa no guardada/);
  assert.equal(element('ao12Pause').disabled,false);
  assert.equal(element('ao12Resume').disabled,true);
  element('ao12Pause').click();assert.match(element('ao12Activity').textContent,/Pausa no guardada/);
  status={...status,pauseStorageState:'saved'};result={ok:true};
  element('ao12Pause').click();assert.match(element('ao12Activity').textContent,/Pausado/);
  assert.equal(element('ao12Pause').disabled,true);assert.equal(element('ao12Resume').disabled,false);
});
