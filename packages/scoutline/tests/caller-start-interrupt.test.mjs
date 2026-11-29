import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { sandbox, bin, contract, noHTTP, output, root, scratch, trace } from './helpers/caller-review-harness.mjs';

test('compiled interrupted caller start discloses a deletable reference', async () => {
  const state = await sandbox();
  const request = {schemaVersion:1,operation:'start',requirements:{...contract,requirements:{csv:contract.requirements.csv}},dataScope:'synthetic'};
  const env = {TAVILY_API_KEY:'delete'};
  const healthy = await bin(state, request, {env});
  const existing = output(healthy);
  assert.equal(existing.revision, 1);

  const tracePath = join(state.path, 'initial-boundary.jsonl');
  await writeFile(tracePath, '');
  const child = spawn(process.execPath, ['--import',join(scratch,'caller-review-fake-native.mjs'),
    '--require',join(scratch,'caller-start-interrupt.cjs'),join(root,'bin/scoutline.js'),
    'investigate','--caller-request-json',JSON.stringify(request),'--provider','tavily'],
    {cwd:root,env:{...state.env,...env,REVIEW_TRACE:tracePath,REVIEW_REFUSE_HTTP:'1'},stdio:['ignore','pipe','pipe']});
  let stdout='', stderr='', timedOut=false;
  child.stdout.on('data', data => stdout += data);
  child.stderr.on('data', data => stderr += data);
  const timeout=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},15000);
  const result=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal}));}).finally(()=>clearTimeout(timeout));
  assert.equal(timedOut,false); assert.equal(result.signal,null); assert.equal(result.code,130,stderr); assert.equal(stdout,'');
  const events=await trace(tracePath);
  assert.deepEqual(events,[{event:'initial-record-boundary',revisionExists:false}]);
  const error=JSON.parse(stderr);
  assert.equal(error.code,'VALIDATION_ERROR'); assert.equal(error.error,'Round cancelled before dispatch.');
  assert.match(error.help,/^inv_[0-9a-f]{32}$/);
  assert.notEqual(error.help,existing.investigationRef);
  const deleted=await bin(state,{schemaVersion:1,operation:'delete',investigationRef:error.help},{env:{...env,REVIEW_REFUSE_HTTP:'1'}});
  noHTTP(deleted); assert.equal(output(deleted).deleted,true);
  const inspected=await bin(state,{schemaVersion:1,operation:'inspect',investigationRef:existing.investigationRef},{env:{...env,REVIEW_REFUSE_HTTP:'1'}});
  noHTTP(inspected); assert.equal(output(inspected).revision,existing.revision);

  const {executeCallerInvestigation}=await import('../dist/lib/caller-investigation.js');
  const controller=new AbortController(); controller.abort(); let attempts=0;
  await assert.rejects(executeCallerInvestigation({schemaVersion:1,operation:'continue',investigationRef:existing.investigationRef,expectedRevision:existing.revision,dataScope:'synthetic'},
    {storeRoot:state.env.SCOUTLINE_INVESTIGATIONS_DIR,deps:{externalSignal:controller.signal,search:async()=>{attempts++;return [];},read:async()=>{attempts++;throw new Error('unexpected read');},judge:null,now:()=>0}}),
    error=>{assert.equal(error.message,'Round cancelled before dispatch.');assert.equal(error.help,undefined);return true;});
  assert.equal(attempts,0);
  const afterContinue=await bin(state,{schemaVersion:1,operation:'inspect',investigationRef:existing.investigationRef},{env:{...env,REVIEW_REFUSE_HTTP:'1'}});
  noHTTP(afterContinue); assert.equal(output(afterContinue).revision,existing.revision);
});
