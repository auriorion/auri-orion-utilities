import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const entry=new URL("../native-messaging-host/bridge.js", import.meta.url);
test('native bridge writes only bounded challenge in its dedicated mailbox',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ao12-mailbox-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const src=fs.readFileSync(entry,'utf8');
  const begin=src.indexOf('let localClientId = null;'),end=src.indexOf('const ENV_WS_URL');
  assert.ok(begin>=0&&end>begin);
  const ctx=vm.createContext({fs,path,process:{platform:'win32',env:{LOCALAPPDATA:root}}});
  vm.runInContext(src.slice(begin,end)+'\nlocalClientId="profile-a";',ctx);
  const record=msg=>{ctx.msg=msg;vm.runInContext('recordLocalChallenge(msg)',ctx);};
  const nonce='a'.repeat(64), msg={clientId:'profile-a',connectionEpoch:'epoch-a',nonce};
  record({...msg,clientId:'other'});record({...msg,nonce:'../bad'});assert.deepEqual(fs.readdirSync(root),[]);
  record(msg);const dir=path.join(root,'AuriOrionNode','browser-attestation');
  const files=fs.readdirSync(dir);assert.deepEqual(files,['ao12-'+nonce+'.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,files[0]),'utf8')),msg);
  record(msg);assert.equal(fs.readdirSync(dir).length,1);
  const now=new Date(Date.now()-130000);fs.utimesSync(path.join(dir,files[0]),now,now);
  record({...msg,nonce:'b'.repeat(64)});assert.deepEqual(fs.readdirSync(dir),['ao12-'+'b'.repeat(64)+'.json']);
});

test('native bridge tolerates concurrent mkdir but rejects a symlink directory',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ao12-mailbox-race-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const src=fs.readFileSync(entry,'utf8');
  const begin=src.indexOf('let localClientId = null;'),end=src.indexOf('const ENV_WS_URL');
  const mkdirSync=dir=>{if(!fs.existsSync(dir)){fs.mkdirSync(dir);const err=Error('fixture concurrent create');err.code='EEXIST';throw err;}return fs.mkdirSync(dir);};
  const ctx=vm.createContext({fs:{...fs,mkdirSync},path,process:{platform:'win32',env:{LOCALAPPDATA:root}}});
  vm.runInContext(src.slice(begin,end)+'\nlocalClientId="profile-a";',ctx);
  const record=nonce=>{ctx.msg={clientId:'profile-a',connectionEpoch:'epoch-a',nonce};vm.runInContext('recordLocalChallenge(msg)',ctx);};
  const dir=path.join(root,'AuriOrionNode','browser-attestation');
  record('c'.repeat(64));assert.deepEqual(fs.readdirSync(dir),['ao12-'+'c'.repeat(64)+'.json']);
  fs.rmSync(dir,{recursive:true});const outside=path.join(root,'outside');fs.mkdirSync(outside);fs.symlinkSync(outside,dir,'junction');
  record('d'.repeat(64));assert.deepEqual(fs.readdirSync(outside),[]);
});

test('native bridge tolerates ENOENT during lstat and unlink of concurrent cleanup',t=>{
  for(const phase of ['lstatSync','unlinkSync']){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'ao12-mailbox-cleanup-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const dir=path.join(root,'AuriOrionNode','browser-attestation');
    fs.mkdirSync(dir,{recursive:true});
    const old=path.join(dir,'ao12-'+'a'.repeat(64)+'.json');
    fs.writeFileSync(old,'{}');
    const then=new Date(Date.now()-130000);fs.utimesSync(old,then,then);
    const raceFs={...fs,[phase]:(file,...args)=>{
      if(file===old&&fs.existsSync(old))fs.unlinkSync(old);
      return fs[phase](file,...args);
    }};
    const src=fs.readFileSync(entry,'utf8');
    const begin=src.indexOf('let localClientId = null;'),end=src.indexOf('const ENV_WS_URL');
    const ctx=vm.createContext({fs:raceFs,path,process:{platform:'win32',env:{LOCALAPPDATA:root}}});
    vm.runInContext(src.slice(begin,end)+'\nlocalClientId="profile-a";',ctx);
    ctx.msg={clientId:'profile-a',connectionEpoch:'epoch-a',nonce:'b'.repeat(64)};
    vm.runInContext('recordLocalChallenge(msg)',ctx);
    assert.deepEqual(fs.readdirSync(dir),['ao12-'+'b'.repeat(64)+'.json'],phase);
  }
});
