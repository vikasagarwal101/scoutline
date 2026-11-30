import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {contract, root, scratch} from './helpers/caller-review-harness.mjs';

// Deliberately retain the synthetic records: the caller decides when to delete them.
for (const fault of [false, true]) test(`compiled pre-dispatch cancellation: owner release ${fault?'fails':'succeeds'}`, {skip: process.platform !== 'linux' && 'requires Linux abstract-socket ownership gate'}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'caller-release-405-'));
  const home = await mkdtemp(join(tmpdir(),'caller-release-405-home-'));
  const trace = join(dir,'trace.jsonl'); await writeFile(trace,'');
  const config = join(dir,'config'); await mkdir(config);
  const env = {PATH:'/usr/bin:/bin',HOME:home,TMPDIR:process.env.TMPDIR,SCOUTLINE_CONFIG_DIR:config,SCOUTLINE_INVESTIGATIONS_DIR:join(dir,'records'),TAVILY_API_KEY:'synthetic-acquisition-secret-405',TYPESAFE_API_KEY:'synthetic-judge-secret-405',SCOUTLINE_JUDGE:'typesafe',SCOUTLINE_JUDGE_TRANSMIT:'1',REVIEW_TRACE:trace,REVIEW_REFUSE_HTTP:'1',REVIEW_RELEASE_FAULT:fault?'1':'0'};
  const request={schemaVersion:1,operation:'start',requirements:{...contract,requirements:{csv:contract.requirements.csv}},dataScope:'synthetic'};
  const child=spawn(process.execPath,['--import',join(scratch,'caller-review-fake-native.mjs'),'--require',join(scratch,'caller-release-fault.cjs'),join(root,'bin/scoutline.js'),'investigate','--caller-request-json',JSON.stringify(request),'--provider','tavily'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',timedOut=false;
  child.stdout.on('data',data=>stdout+=data); child.stderr.on('data',data=>stderr+=data);
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},15000);
  const result=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal}));}).finally(()=>clearTimeout(timer));
  assert.equal(timedOut,false); assert.equal(result.signal,null); assert.equal(result.code,130,stderr); assert.equal(stdout,'');
  const events=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
  const boundary=events.find(e=>e.event==='boundary'); assert.ok(boundary); assert.equal(boundary.revisionExists,false);
  assert.equal(events.filter(e=>e.url).length,0,'no HTTP dispatch');
  if(fault) assert.deepEqual(events.find(e=>e.event==='release-fault'),{event:'release-fault',listening:true,probe:'EADDRINUSE',probeStatus:0});
  else {
    assert.equal(events.some(e=>e.event==='release-fault'),false);
    assert.deepEqual(events.find(e=>e.event==='release-completed'),{event:'release-completed',probe:'BOUND',probeStatus:0});
  }
  const error=JSON.parse(stderr); assert.equal(error.code,'VALIDATION_ERROR'); assert.equal(error.help,boundary.ref);
  assert.match(error.help,/^inv_[0-9a-f]{32}$/); await access(join(boundary.recordDir,'requirements.json'));
  assert.equal(error.error, fault?'Round cancelled before dispatch. Ownership release failed; ownership state after process exit is unknown.':'Round cancelled before dispatch.');
  for(const secret of ['synthetic-release-secret-405',env.TAVILY_API_KEY,env.TYPESAFE_API_KEY]) assert.ok(!stdout.includes(secret)&&!stderr.includes(secret));
  console.log(JSON.stringify({case:fault?'release fault':'normal release',retained:dir,ref:error.help,events}));
});
