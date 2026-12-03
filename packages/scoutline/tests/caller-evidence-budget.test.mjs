import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {sandbox,bin,contract,noHTTP,output} from './helpers/caller-review-harness.mjs';

const offline={REVIEW_REFUSE_HTTP:'1'};
const hash=s=>'sha256:'+createHash('sha256').update(s).digest('hex');

test('offline evidence returns the full initial page at the minimum budget when it fits',async()=>{
  const state=await sandbox();
  const content='short synthetic evidence '.repeat(4);
  const start=await bin(state,{schemaVersion:1,operation:'start',requirements:contract,dataScope:'synthetic',representations:[{format:'text',content}]});
  const h=output(start);
  const manifestResult=await bin(state,{schemaVersion:1,operation:'inspect',investigationRef:h.investigationRef,collection:'evidence',maxChars:65536},{env:offline});
  noHTTP(manifestResult);assert.equal(manifestResult.code,0,manifestResult.stderr);
  const evidence=JSON.parse(output(manifestResult).content).find(e=>e.digest===hash(content));
  assert.ok(evidence);
  const selector={schemaVersion:1,operation:'readEvidence',investigationRef:h.investigationRef,evidenceId:evidence.evidenceId,representationId:evidence.representationId,digest:evidence.digest};
  const large=await bin(state,{...selector,maxChars:65536},{env:offline});
  noHTTP(large);assert.equal(large.code,0,large.stderr);
  const expected=output(large);assert.equal(expected.content,content);assert.equal(expected.cursor,null);
  assert.ok(JSON.stringify(expected).length<=1024);
  const minimum=await bin(state,{...selector,maxChars:1024},{env:offline});
  noHTTP(minimum);assert.equal(minimum.code,0,minimum.stderr);
  assert.deepEqual(output(minimum),expected);
});

test('exact budgets return complete initial and resumed evidence and metadata pages',async()=>{
  const state=await sandbox();
  const short='x'.repeat(400);
  const long='y'.repeat(3000)+'\u0000'.repeat(40);
  const start=await bin(state,{schemaVersion:1,operation:'start',requirements:contract,dataScope:'synthetic',representations:[{format:'text',content:short},{format:'text',content:long}]});
  const h=output(start);
  const call=async request=>{
    const r=await bin(state,request,{env:offline});noHTTP(r);assert.equal(r.code,0,r.stderr);return output(r);
  };
  const base={schemaVersion:1,investigationRef:h.investigationRef};
  const manifest=await call({...base,operation:'inspect',collection:'evidence',maxChars:65536});
  const rows=JSON.parse(manifest.content);
  const selector=content=>{
    const e=rows.find(row=>row.digest===hash(content));assert.ok(e);
    return {...base,operation:'readEvidence',evidenceId:e.evidenceId,representationId:e.representationId,digest:e.digest};
  };
  const initial=selector(short);
  const complete=await call({...initial,maxChars:65536});
  const exactSize=JSON.stringify(complete).length;
  assert.ok(exactSize>1024 && exactSize<65536);
  assert.deepEqual(await call({...initial,maxChars:exactSize}),complete);
  assert.deepEqual(complete.range,[0,short.length]);
  assert.equal(complete.digest,hash(short));
  assert.equal(complete.content,short);assert.equal(complete.cursor,null);
  const longSelector=selector(long);
  const partial=await call({...longSelector,maxChars:3900});
  assert.ok(partial.cursor);assert.equal(partial.range[0],0);
  assert.ok(partial.range[1]>0 && partial.range[1]<long.length);
  assert.equal(partial.content,long.slice(...partial.range));
  assert.ok(JSON.stringify(partial).length<=3900);
  const resumed={...longSelector,cursor:partial.cursor};
  const remainder=await call({...resumed,maxChars:65536});
  assert.deepEqual(remainder.range,[partial.range[1],long.length]);
  assert.equal(partial.content+remainder.content,long);
  assert.equal(remainder.cursor,null);assert.equal(remainder.digest,hash(long));
  const remainingSize=JSON.stringify(remainder).length;
  assert.ok(remainingSize>=1024);
  assert.deepEqual(await call({...resumed,maxChars:remainingSize}),remainder);
  const reject=await bin(state,{...longSelector,maxChars:1024},{env:offline});
  noHTTP(reject);assert.notEqual(reject.code,0);
  const error=JSON.parse(reject.stderr);
  assert.equal(error.code,'VALIDATION_ERROR');
  assert.match(error.error,/cannot fit a progressing caller page/);
  const metadataSelector={...base,operation:'inspect',collection:'evidence'};
  const metadata=await call({...metadataSelector,maxChars:65536});
  const metaSize=JSON.stringify(metadata).length;
  assert.ok(metaSize>=1024 && metaSize<65536);
  assert.deepEqual(await call({...metadataSelector,maxChars:metaSize}),metadata);
  assert.deepEqual(metadata.range,[0,metadata.totalChars]);assert.equal(metadata.cursor,null);
  for (const page of [complete,partial,remainder,metadata]) {
    const {resultSha256,...payload}=page;
    assert.equal(resultSha256,hash(JSON.stringify(payload)));
  }
});
