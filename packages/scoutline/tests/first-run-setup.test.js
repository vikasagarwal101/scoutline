import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, chmodSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/scoutline.js', import.meta.url));
const contract = JSON.stringify({schemaVersion:1, question:'What version?', scope:{entity:'Example'}, requirements:{version:{question:'Which version?',schema:{type:'string'}}}});
const callerStart={schemaVersion:1,operation:'start',requirements:JSON.parse(contract),dataScope:'synthetic',representations:[{format:'text',content:'Version 2.4.'}]};
const callerDescriptor={id:'zai',isConfigured:()=>false,capabilities:()=>new Set(['search']),create:()=>{throw Error('must not create');}};
// Workflow lanes that compose the acquisition runtime (#538): kind, request, delivered kind.
// Resolution carries request version 2: a question, a scope map and claims (#568 follow-up).
const comparisonRequest={schemaVersion:1,question:'Compare CSV export support across one ExampleApp release.',entities:['2.4.0'],dimensions:{csv_export:{question:'Does ExampleApp Community {entity} for Linux explicitly support CSV export?',criteria:['Same edition, release and platform as the requested scope.']}},frame:{entity:'ExampleApp',edition:'Community',platform:'Linux'}};
const resolutionRequest={schemaVersion:2,question:'Which license applies to ExampleApp 2.4.0?',scope:{project:'ExampleApp',version:'2.4.0'},alternatives:[{id:'mit',claim:'ExampleApp 2.4.0 is licensed under MIT.'},{id:'gpl',claim:'ExampleApp 2.4.0 is licensed under GPL-3.0.',source:{url:'https://releases.example.test/exampleapp/2.4.0/notice',title:'notice page'}}]};
const extractionRequest={manifestText:'Version: 2.4.0\nLicense: MIT\n',admission:{materialClass:'synthetic',claimedUrl:'https://offline.test/manifest',title:'Release manifest'}};
const monitorDefinition={schemaVersion:1,question:'Monitor CSV export support.',scope:{entity:'ExampleApp',release:'2.4.0'},requirements:{csv:{question:'Does ExampleApp 2.4.0 support CSV export?',schema:{enum:['supported','refuted']},required:true}}};
const acquiring=[['comparison',comparisonRequest,'evidence-comparison'],['resolution',resolutionRequest,'conflict-resolution']];
const envelope=(kind,request)=>JSON.stringify({schemaVersion:1,kind,request});
function withMonitorState(run) {
  const stateRoot=mkdtempSync(join(tmpdir(),'scoutline-monitor-first-run-'));
  try { return run(stateRoot); }
  finally { rmSync(stateRoot,{recursive:true,force:true}); }
}
function monitorEnvelope(stateRoot, overrides = {}) {
  return envelope('monitor',{monitorId:'csv-monitor',stateRoot,definition:monitorDefinition,...overrides});
}
function withWorkflow(text, run) {
  const dir=mkdtempSync(join(tmpdir(),'scoutline-workflow-first-run-'));
  try { const file=join(dir,'workflow.json'); writeFileSync(file,text); return run(file); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
function assertFirstRun(result) {
  assert.equal(result.status,3,result.stderr);
  const lines=result.stderr.trim().split('\n');
  assert.equal(lines.length,1,result.stderr);
  const error=JSON.parse(lines[0]);
  assert.equal(error.code,'CONFIGURATION_ERROR');
  assert.match(error.error,/scoutline init/);
  assert.match(error.error,/Z_AI_API_KEY/);
  assert.doesNotMatch(result.stderr,/no-fallback|skipping/);
}
async function seedCallerRecord(storeRoot) {
  const {handleInvestigateCaller}=await import('../dist/commands/investigate-caller.js');
  const result=await handleInvestigateCaller(callerStart,storeRoot,{
    now:()=>0,
    requirementsRuntime:()=>({acquisitionOptions:{},engineDeps:{judge:null,candidateJudge:null},secrets:[]}),
  },{providerDescriptors:[callerDescriptor],env:{},secrets:[]});
  assert.equal(result.kind,'data');
  return result.data;
}

function recordSnapshot(root) {
  return readdirSync(root,{recursive:true}).sort().flatMap(relative=>{
    const path=join(root,relative),stat=statSync(path);
    return stat.isFile()?[{relative,bytes:readFileSync(path),ino:stat.ino,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs}]:[];
  });
}

function run(args, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'scoutline-first-run-'));
  try {
    for (const dir of ['home','tmp','cache']) mkdirSync(join(root, dir));
    const preload = join(root, 'block-network.cjs');
    const attempts = join(root, 'network-attempts');
    // Retained-record locks use local AF_UNIX probes; block only remote provider dispatch.
    writeFileSync(preload, `const fs=require('node:fs'); const net=require('node:net'); const hit=()=>{fs.appendFileSync(${JSON.stringify(attempts)},'attempt'); throw Error('network blocked');}; global.fetch=hit; const connect=net.Socket.prototype.connect; net.Socket.prototype.connect=function(...args){const target=args[0],options=Array.isArray(target)?target[0]:target; if(typeof options==='string'||(options&&typeof options==='object'&&typeof options.path==='string'))return connect.apply(this,args); return hit();};`);
    const result = spawnSync(process.execPath, [bin, ...args], { encoding:'utf8', env:{ PATH:process.env.PATH, HOME:join(root,'home'), TMPDIR:join(root,'tmp'), SCOUTLINE_CACHE_DIR:join(root,'cache'), NODE_OPTIONS:`--require=${preload}`, NO_COLOR:'1', ...extra } });
    assert.equal(existsSync(attempts), false, 'no network dispatch');
    return result;
  } finally { rmSync(root,{recursive:true,force:true}); }
}
for (const args of [['search','test'], ['investigate','test'], ['investigate','--requirements-json',contract]]) {
  test(`first-run setup: ${args[0]} ${args[1]}`, () => {
    const result=run(args);
    assert.equal(result.status,3, result.stderr);
    const lines=result.stderr.trim().split('\n');
    assert.equal(lines.length,1, result.stderr);
    const error=JSON.parse(lines[0]);
    assert.equal(error.code,'CONFIGURATION_ERROR');
    assert.match(error.error,/scoutline init/);
    assert.match(error.error,/Z_AI_API_KEY/);
    assert.doesNotMatch(result.stderr,/no-fallback|skipping/);
  });
}
test('caller start without credentials emits one setup error before record creation',()=>{
  const root=mkdtempSync(join(tmpdir(),'scoutline-caller-first-run-'));
  try {
    const storeRoot=join(root,'records');
    const result=run(['investigate','--caller-request-json',JSON.stringify(callerStart)],{SCOUTLINE_INVESTIGATIONS_DIR:storeRoot});
    assertFirstRun(result);
    assert.equal(existsSync(storeRoot),false,'no caller record creation');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('caller continue without credentials emits one setup error without mutating its stored record',async()=>{
  const root=mkdtempSync(join(tmpdir(),'scoutline-caller-continue-first-run-'));
  try {
    const seeded=await seedCallerRecord(root);
    const before=recordSnapshot(root);
    const result=run(['investigate','--caller-request-json',JSON.stringify({schemaVersion:1,operation:'continue',investigationRef:seeded.investigationRef,expectedRevision:seeded.committedRevision,dataScope:'synthetic'})],{SCOUTLINE_INVESTIGATIONS_DIR:root});
    assertFirstRun(result);
    assert.deepEqual(recordSnapshot(root),before,'record files, identities and timestamps stay unchanged');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('caller explicit provider pins retain normal handoffs without setup guidance',()=>{
  for (const env of [{}, {SCOUTLINE_PROVIDER:'tavily'}]) {
    const result=run(['investigate','--caller-request-json',JSON.stringify(callerStart),...(env.SCOUTLINE_PROVIDER?[]:['--provider','tavily'])],env);
    assert.equal(result.status,1,result.stderr);
    const handoff=JSON.parse(result.stdout);
    assert.equal(handoff.kind,'caller-assisted-investigation');
    assert.match(handoff.investigationRef,/^inv_[0-9a-f]{32}$/);
    assert.equal(handoff.revision,1);
    assert.doesNotMatch(result.stderr,/scoutline init/);
  }
});

test('caller invalid contracts retain validation precedence without network',()=>{
  const invalid={...callerStart,requirements:{...JSON.parse(contract),requirements:{'bad id':{question:'Which version?',schema:{type:'string'}}}}};
  const result=run(['investigate','--caller-request-json',JSON.stringify(invalid)]);
  assert.equal(result.status,1,result.stderr);
  assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR');
  assert.doesNotMatch(result.stderr,/scoutline init/);
});

test('caller injected runtime is not presumed unconfigured',async()=>{
  const root=mkdtempSync(join(tmpdir(),'scoutline-caller-injected-first-run-'));
  try {
    const seeded=await seedCallerRecord(root);
    assert.equal(seeded.revision,1);
    assert.equal(seeded.physical.total,0);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('doctor preserves matrix and adds one setup hint',()=>{
  const result=run(['doctor','--no-tools']);
  assert.equal(result.status,1);
  assert.ok(JSON.parse(result.stdout).capabilityMatrix.length > 0);
  assert.equal(result.stderr.trim().split('\n').length,1);
  assert.match(result.stderr,/scoutline init/);
});
test('explicit provider, invalid input and help retain their behavior',()=>{
  for (const env of [{}, {SCOUTLINE_PROVIDER:'tavily'}]) {
    const result=run(['search','test',...(env.SCOUTLINE_PROVIDER ? [] : ['--provider','tavily']), '--no-fallback'],env);
    assert.equal(result.status,3);
    assert.match(result.stderr,/TAVILY_API_KEY/);
    assert.doesNotMatch(result.stderr,/scoutline init/);
  }
  for(const args of [['search','test','--count','nope'],['investigate','--requirements-json','{bad'],['investigate','--requirements-json',contract,'--depth','2']]) {
    const result=run(args); assert.equal(result.status,1); assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR');
  }
  assert.equal(run(['search','--help']).status,0);
  assert.equal(run(['investigate','--help']).status,0);
});

test('configured but incapable supplier does not trigger first-run setup', async () => {
  const { main } = await import('../dist/index.js');
  const { hermeticMainDeps } = await import('./helpers/hermetic-main.js');
  const stderr = [];
  const descriptor = { id: 'zai', isConfigured: () => true, capabilities: () => new Set(), create: () => { throw Error('must not create'); } };
  const deps = hermeticMainDeps({ env: {}, providerDescriptors: [descriptor], invocation: { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data', writeStdout: () => {}, writeStderr: s => stderr.push(s), runQuietly: fn => fn(), setExitCode: () => {} } });
  assert.equal(await main(['search', 'test', '--no-fallback'], deps), 1);
  assert.equal(JSON.parse(stderr.join('')).code, 'UNSUPPORTED_CAPABILITY');
  assert.doesNotMatch(stderr.join(''), /scoutline init/);
});

test('first-run preserves question, verify and context validation', () => {
  const root=mkdtempSync(join(tmpdir(),'scoutline-first-run-input-'));
  try {
    const binary=join(root,'binary'); const large=join(root,'large'); const valid=join(root,'valid');
    writeFileSync(binary,Buffer.from([0,1,2])); writeFileSync(large,Buffer.alloc(262145,65));
    writeFileSync(valid,'# Notes\nWhich version?');
    const nine=Array.from({length:9},(_,i)=>`Claim ${i}.`).join(' ');
    for (const [args,code] of [
      [['investigate','   '],'VALIDATION_ERROR'],
      [['investigate','   ','--verify'],'VALIDATION_ERROR'],
      [['investigate',nine,'--verify'],'VALIDATION_ERROR'],
      [['search','test','--context',join(root,'missing')],'FILE_ERROR'],
      [['investigate','test','--context',join(root,'missing')],'FILE_ERROR'],
      [['search','test','--context',binary],'FILE_ERROR'],
      [['investigate','test','--context',large],'VALIDATION_ERROR'],
    ]) {
      const result=run(args); assert.equal(result.status,1,result.stderr);
      assert.equal(JSON.parse(result.stderr).code,code,result.stderr);
    }
    for (const command of ['search','investigate']) {
      const result=run([command,'test','--context',valid]);
      assert.equal(result.status,3,result.stderr);
      assert.equal(result.stderr.trim().split('\n').length,1,result.stderr);
      assert.equal(JSON.parse(result.stderr).code,'CONFIGURATION_ERROR');
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('keyless non-search readiness does not suppress setup guidance', async () => {
  const { main } = await import('../dist/index.js');
  const { hermeticMainDeps } = await import('./helpers/hermetic-main.js');
  const stderr=[]; const capabilities=[];
  const descriptor={id:'zai',isConfigured:(_env,capability)=>{capabilities.push(capability);return capability !== 'search';},capabilities:()=>new Set(['reader']),create:()=>{throw Error('must not create');}};
  const deps=hermeticMainDeps({env:{},providerDescriptors:[descriptor],invocation:{stdoutIsTTY:false,stdinIsTTY:false,environmentOutputMode:'data',writeStdout:()=>{},writeStderr:s=>stderr.push(s),runQuietly:fn=>fn(),setExitCode:()=>{}}});
  assert.equal(await main(['search','test'],deps),3);
  assert.equal(JSON.parse(stderr.join('')).code,'CONFIGURATION_ERROR');
  assert.ok(capabilities.includes('search'));
});

test('requirements injected runtime and unknown env are not presumed unconfigured', async () => {
  const { handleInvestigateRequirements } = await import('../dist/commands/investigate-requirements.js');
  const sentinel=new Error('runtime reached');
  const descriptor={id:'zai',isConfigured:()=>false,capabilities:()=>new Set(['search']),create:()=>{throw Error('must not create');}};
  const source={kind:'inline',value:contract};
  for (const host of [{providerDescriptors:[descriptor]}, {providerDescriptors:[descriptor],env:{}}]) {
    await assert.rejects(handleInvestigateRequirements({source},{now:()=>0,requirementsRuntime:()=>{throw sentinel;}},host),error=>error===sentinel);
  }
  await assert.rejects(handleInvestigateRequirements({source},{now:()=>0},{providerDescriptors:[descriptor]}), error=>error.code === 'VALIDATION_ERROR');
  await assert.rejects(handleInvestigateRequirements({source},{now:()=>0},{providerDescriptors:[descriptor],env:{}}), error=>error.code === 'CONFIGURATION_ERROR');
});

test('unreadable context reports a file error before setup', {skip: process.getuid?.() === 0 ? 'requires an unprivileged user' : false}, () => {
  const root=mkdtempSync(join(tmpdir(),'scoutline-first-run-permission-'));
  try {
    const file=join(root,'unreadable'); writeFileSync(file,'notes'); chmodSync(file,0);
    const result=run(['search','test','--context',file]);
    assert.equal(result.status,1,result.stderr);
    assert.equal(JSON.parse(result.stderr).code,'FILE_ERROR');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('investigation admission follows one context read', async () => {
  const { investigate }=await import('../dist/commands/investigate.js');
  let reads=0; const sentinel=new Error('admission reached');
  await assert.rejects(investigate('test',{contextFile:'notes'}, {
    loadContextText:async()=>{reads++; return '# Notes\nWhich version?';},
    beforeAcquisition:()=>{throw sentinel;},
  }),error=>error===sentinel);
  assert.equal(reads,1);
});

// Workflow comparison/resolution and the plain comparison consumer (#538).
test('workflow comparison and resolution without credentials emit one setup error before provider work',()=>{
  for (const [kind,request] of acquiring) withWorkflow(envelope(kind,request),file=>assertFirstRun(run(['investigate','--workflow',file])));
});

test('workflow explicit provider pins retain normal handoffs without setup guidance',()=>{
  for (const [kind,request,outKind] of acquiring) for (const env of [{}, {SCOUTLINE_PROVIDER:'tavily'}]) {
    withWorkflow(envelope(kind,request),file=>assertHandoff(run(['investigate','--workflow',file,...(env.SCOUTLINE_PROVIDER?[]:['--provider','tavily'])],env),outKind));
  }
});

test('workflow invalid input retains validation precedence without setup guidance',()=>{
  for (const text of ['{invalid', JSON.stringify({schemaVersion:1,kind:'nope',request:{}}), JSON.stringify({schemaVersion:1,kind:'comparison'}),
    envelope('comparison',{...comparisonRequest,dimensions:{}}), envelope('comparison',{...comparisonRequest,extra:1}),
    envelope('resolution',{...resolutionRequest,alternatives:[]})]) {
    withWorkflow(text,file=>{
      const result=run(['investigate','--workflow',file]);
      assert.equal(result.status,1,result.stderr);
      assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR',result.stderr);
      assert.doesNotMatch(result.stderr,/scoutline init/);
    });
  }
});

test('keyless extraction stays a retained-only partial without dispatch or setup guidance',()=>{
  withWorkflow(envelope('extraction',extractionRequest),file=>{
    const result=run(['investigate','--workflow',file]);
    assert.equal(result.status,1,result.stderr);
    const out=JSON.parse(result.stdout);
    assert.equal(out.kind,'manifest-extraction');
    assert.equal(out.result.status,'partial');
    assert.doesNotMatch(result.stderr,/No provider credentials configured/);
  });
});

test('plain comparison consumer gates on a known production basis before runtime work',async()=>{
  const { runEvidenceComparison }=await import('../dist/commands/investigate-comparison.js');
  const sentinel=new Error('runtime reached');
  let snapshots=0;
  const base={now:()=>0};
  await assert.rejects(runEvidenceComparison(comparisonRequest,{...base,requirementsRuntime:()=>{throw sentinel;}},{providerDescriptors:[callerDescriptor],env:{},secrets:[]}),error=>error===sentinel);
  await assert.rejects(runEvidenceComparison(comparisonRequest,base,{providerDescriptors:[callerDescriptor],secrets:[]}),error=>error.code==='VALIDATION_ERROR');
  await assert.rejects(runEvidenceComparison(comparisonRequest,base,{providerDescriptors:[callerDescriptor],env:{},secrets:[],readQuotaSnapshot:()=>{snapshots+=1;}}),assertSetupError);
  assert.equal(snapshots,0,'the production runtime is never composed');
});

test('workflow setup gate follows validation and skips injected runtimes and unknown environments',async()=>{
  const { handleInvestigateWorkflow }=await import('../dist/commands/investigate-workflow.js');
  const sentinel=new Error('runtime reached');
  let snapshots=0;
  for (const [kind,request] of acquiring) {
    const text=envelope(kind,request);
    const workflow=(deps,host)=>handleInvestigateWorkflow({source:{kind:'stdin'}},{now:()=>0,readFile:async()=>text,readStdin:async()=>text,...deps},host);
    await assert.rejects(workflow({requirementsRuntime:()=>{throw sentinel;}},{providerDescriptors:[callerDescriptor],env:{},secrets:[]}),error=>error===sentinel);
    await assert.rejects(workflow({},{providerDescriptors:[callerDescriptor],secrets:[]}),error=>error.code==='VALIDATION_ERROR');
    await assert.rejects(workflow({},{providerDescriptors:[callerDescriptor],env:{},secrets:[],readQuotaSnapshot:()=>{snapshots+=1;}}),assertSetupError);
  }
  assert.equal(snapshots,0,'the production runtime is never composed');
});

test('cancellation keeps precedence over the comparison setup gate',{timeout:5000},async()=>{
  const { runEvidenceComparison }=await import('../dist/commands/investigate-comparison.js');
  const { handleInvestigateWorkflow }=await import('../dist/commands/investigate-workflow.js');
  const keyless={providerDescriptors:[callerDescriptor],env:{},secrets:[]};
  const cancelled=error=>error.code==='USER_CANCELLED'&&error.exitCode===130;
  await assert.rejects(runEvidenceComparison(comparisonRequest,{now:()=>0},keyless,AbortSignal.abort()),cancelled);
  // An interrupt that cancels the pending input read is a cancellation, not a setup error.
  let interrupt,entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const pending=handleInvestigateWorkflow({source:{kind:'stdin'}},{now:()=>0,readFile:async()=>'',
    readStdin:signal=>{entered();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('stdin aborted'),{name:'AbortError'}))));},
    registerUserInterrupt:onInterrupt=>{interrupt=onInterrupt;return()=>{};}},keyless);
  await started;
  interrupt();
  await assert.rejects(pending,cancelled);
});
// One shared production-basis gate behind every investigation lane: the gate
// and each carve-out are probed per lane. `readQuotaSnapshot` is the first
// awaited step of runtime composition, so a sentinel thrown there proves the
// gate was bypassed AND composition began, without composing a runtime.
test('all four lanes share one production-basis gate with the same carve-outs',async()=>{
  const { handleInvestigateRequirements }=await import('../dist/commands/investigate-requirements.js');
  const { handleInvestigateCaller }=await import('../dist/commands/investigate-caller.js');
  const { runEvidenceComparison }=await import('../dist/commands/investigate-comparison.js');
  const { handleInvestigateWorkflow }=await import('../dist/commands/investigate-workflow.js');
  const root=mkdtempSync(join(tmpdir(),'scoutline-shared-gate-'));
  try {
    const storeRoot=join(root,'records');
    const source={kind:'inline',value:contract};
    const workflow=text=>(deps,host)=>handleInvestigateWorkflow({source:{kind:'stdin'}},{now:()=>0,readStdin:async()=>text,...deps},host);
    const lanes=[
      ['requirements',(deps,host)=>handleInvestigateRequirements({source},{now:()=>0,...deps},host)],
      ['caller start',(deps,host)=>handleInvestigateCaller(callerStart,storeRoot,{now:()=>0,...deps},host)],
      ['plain comparison',(deps,host)=>runEvidenceComparison(comparisonRequest,{now:()=>0,...deps},host)],
      ['workflow comparison',workflow(envelope('comparison',comparisonRequest))],
      ['workflow resolution',workflow(envelope('resolution',resolutionRequest))],
    ];
    const keyless={providerDescriptors:[callerDescriptor],env:{},secrets:[]};
    for (const [lane,run] of lanes) {
      let snapshots=0;
      await assert.rejects(run({}, {...keyless,readQuotaSnapshot:()=>{snapshots+=1;}}), assertSetupError, lane);
      assert.equal(snapshots,0, `${lane}: the runtime was composed`);
      // An injected runtime, an explicit provider pin and an unknown environment
      // are never presumed unconfigured: each reaches runtime composition.
      for (const [label,deps,host] of [
        ['injected runtime',{requirementsRuntime:()=>{throw new Error('injected runtime');}},keyless],
        ['explicit provider pin',{},{...keyless,provider:'tavily'}],
        ['unknown environment',{},{providerDescriptors:[callerDescriptor],secrets:[]}],
      ]) {
        const reached=new Error(`${lane}: ${label} reached composition`);
        await assert.rejects(run(deps,{...host,readQuotaSnapshot:()=>{throw reached;}}),error=>error===reached,`${lane}: ${label}`);
      }
    }
    // The requirements host is optional: an omitted host is not presumed unconfigured.
    await assert.rejects(handleInvestigateRequirements({source},{now:()=>0}), error=>error.code==='VALIDATION_ERROR');
    assert.equal(existsSync(storeRoot),false,'no caller record created');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('workflow monitor without credentials emits one setup error without committing or touching state',()=>{
  withMonitorState(stateRoot=>{
    withWorkflow(monitorEnvelope(stateRoot),file=>{
      assertFirstRun(run(['investigate','--workflow',file]));
      assert.deepEqual(readdirSync(stateRoot),[],'fresh monitor state stays empty');
    });
    // Seed a committed tick via an explicit pin, then verify keyless unpinned failure preserves it byte-for-byte.
    withWorkflow(monitorEnvelope(stateRoot),file=>{
      assertHandoff(run(['investigate','--workflow',file,'--provider','tavily']),'fact-monitor-tick');
      const before=recordSnapshot(stateRoot);
      assert.ok(before.some(entry=>entry.relative.endsWith('current.json')));
      assertFirstRun(run(['investigate','--workflow',file]));
      assert.deepEqual(recordSnapshot(stateRoot),before,'committed monitor files stay unchanged');
    });
  });
});

test('workflow monitor configured synthetic tick commits without setup guidance',()=>{
  withMonitorState(stateRoot=>{
    const root=mkdtempSync(join(tmpdir(),'scoutline-monitor-synth-'));
    try {
      for (const dir of ['home','tmp','cache','config','artifacts']) mkdirSync(join(root,dir));
      const preload=join(root,'synthetic-transport.cjs');
      const url='https://offline.test/exampleapp-2.4.0';
      const content='ExampleApp 2.4.0 explicitly supports CSV export.';
      writeFileSync(preload,[
        'const net=require("node:net");',
        'const block=()=>{throw new Error("unexpected network");};',
        'const connect=net.Socket.prototype.connect;',
        'net.Socket.prototype.connect=function(...args){const t=args[0],o=Array.isArray(t)?t[0]:t; if(typeof o==="string"||(o&&typeof o==="object"&&typeof o.path==="string"))return connect.apply(this,args); return block();};',
        `const doc=${JSON.stringify({url,title:'ExampleApp 2.4.0',content})};`,
        'global.fetch=async(raw,init)=>{',
        '  const target=String(raw);',
        '  if(target==="https://api.tavily.com/search") return Response.json({results:[{url:doc.url,title:doc.title,content:doc.content}]});',
        '  if(target==="https://api.tavily.com/extract") return Response.json({results:[{url:doc.url,title:doc.title,raw_content:doc.content}]});',
        '  if(target==="https://api.typesafe.ai/v1/systemone"){',
        '    const ids=Object.keys(JSON.parse(init.body).questions);',
        '    return Response.json({model:"jev-1.13.0",usage:{input_tokens:1,output_tokens:1},answers:Object.fromEntries(ids.map(id=>[id,{type:"noul",noul:/[cf]$/.test(id)?0.02:0.98}]))});',
        '  }',
        '  throw new Error(`unexpected fetch: ${target}`);',
        '};',
      ].join('\n'));
      withWorkflow(monitorEnvelope(stateRoot),file=>{
        const result=spawnSync(process.execPath,[bin,'investigate','--workflow',file],{
          encoding:'utf8',
          env:{
            PATH:process.env.PATH,HOME:join(root,'home'),TMPDIR:join(root,'tmp'),
            SCOUTLINE_CONFIG_DIR:join(root,'config'),SCOUTLINE_CACHE_DIR:join(root,'cache'),
            SCOUTLINE_ARTIFACTS_DIR:join(root,'artifacts'),
            NODE_OPTIONS:`--require=${preload}`,NO_COLOR:'1',
            TAVILY_API_KEY:'synthetic-tavily',SCOUTLINE_JUDGE:'typesafe',TYPESAFE_API_KEY:'synthetic-typesafe',SCOUTLINE_JUDGE_TRANSMIT:'1',
          },
        });
        assert.equal(result.status,0,result.stderr);
        const tick=JSON.parse(result.stdout);
        assert.equal(tick.kind,'fact-monitor-tick');
        assert.equal(tick.report.committed,true);
        assert.equal(tick.report.seq,1);
        assert.equal(tick.report.fields.csv.status,'satisfied');
        assert.equal(tick.report.fields.csv.value,'supported');
        assert.equal(existsSync(tick.report.paths.current),true);
        assert.equal(existsSync(tick.report.paths.tickRecord),true);
        assert.doesNotMatch(result.stderr,/No provider credentials configured|CONFIGURATION_ERROR/);
      });
    } finally { rmSync(root,{recursive:true,force:true}); }
  });
});

test('workflow monitor preserves explicit pins, malformed precedence, setup carve-outs, and cancellation precedence',async()=>{
  // Explicit pins (--provider and SCOUTLINE_PROVIDER) bypass first-run setup.
  withMonitorState(stateRoot=>{
    for (const env of [{},{SCOUTLINE_PROVIDER:'tavily'}]) {
      withWorkflow(monitorEnvelope(stateRoot),file=>assertHandoff(run(['investigate','--workflow',file,...(env.SCOUTLINE_PROVIDER?[]:['--provider','tavily'])],env),'fact-monitor-tick'));
    }
    for (const env of [{},{SCOUTLINE_PROVIDER:'zai'}]) {
      withWorkflow(monitorEnvelope(stateRoot),file=>{
        const result=run(['investigate','--workflow',file,...(env.SCOUTLINE_PROVIDER?[]:['--provider','zai'])],env);
        assert.equal(result.status,1,result.stderr);
        assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR');
        assert.doesNotMatch(result.stderr,/scoutline init/);
      });
    }
  });
  // Malformed monitor contracts and missing/corrupt state keep VALIDATION_ERROR precedence.
  withMonitorState(stateRoot=>{
    const corruptDir=join(stateRoot,'corrupt-monitor');
    mkdirSync(corruptDir,{recursive:true});
    writeFileSync(join(corruptDir,'current.json'),'{corrupt');
    const invalidDocs=[
      monitorEnvelope(stateRoot,{extra:1}),
      monitorEnvelope(stateRoot,{monitorId:'../bad'}),
      monitorEnvelope(join(stateRoot,'missing-root')),
      monitorEnvelope(stateRoot,{definition:{}}),
      envelope('monitor',{monitorId:'corrupt-monitor',stateRoot,definition:monitorDefinition}),
    ];
    for (const text of invalidDocs) {
      withWorkflow(text,file=>{
        const result=run(['investigate','--workflow',file]);
        assert.equal(result.status,1,result.stderr);
        assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR',result.stderr);
        assert.doesNotMatch(result.stderr,/scoutline init/);
      });
    }
  });
  // Shared gate carve-outs and cancellation precedence on a keyless monitor handler call.
  const { handleInvestigateWorkflow }=await import('../dist/commands/investigate-workflow.js');
  const asyncStateRoot=mkdtempSync(join(tmpdir(),'scoutline-monitor-first-run-'));
  try {
    const text=monitorEnvelope(asyncStateRoot);
    const workflow=(deps,host)=>handleInvestigateWorkflow({source:{kind:'stdin'}},{now:()=>0,readStdin:async()=>text,...deps},host);
    const keyless={providerDescriptors:[callerDescriptor],env:{},secrets:[]};
    let snapshots=0;
    await assert.rejects(workflow({},{...keyless,readQuotaSnapshot:()=>{snapshots+=1;}}),assertSetupError);
    assert.equal(snapshots,0,'the production runtime is never composed');
    assert.deepEqual(readdirSync(asyncStateRoot),[],'no monitor files created');
    for (const [label,deps,host] of [
      ['injected runtime',{requirementsRuntime:()=>{throw new Error('injected runtime');}},keyless],
      ['explicit provider pin',{},{...keyless,provider:'tavily'}],
      ['unknown environment',{},{providerDescriptors:[callerDescriptor],secrets:[]}],
    ]) {
      const reached=new Error(`monitor: ${label} reached composition`);
      await assert.rejects(workflow(deps,{...host,readQuotaSnapshot:()=>{throw reached;}}),error=>error===reached,`monitor: ${label}`);
    }
    // An interrupt during monitor preparation takes precedence over setup on a keyless host.
    let interrupt;
    await assert.rejects(
      workflow({
        now:()=>{interrupt();return 0;},
        registerUserInterrupt:onInterrupt=>{interrupt=onInterrupt;return()=>{};},
      },keyless),
      error=>error.exitCode===130,
    );
    // An interrupt when current.json exists settles exit 130 via FactMonitorCancelledError before setup.
    withWorkflow(text,file=>{
      assertHandoff(run(['investigate','--workflow',file,'--provider','tavily']),'fact-monitor-tick');
    });
    const cancelledExisting=await workflow({
      now:()=>{interrupt();return 0;},
      registerUserInterrupt:onInterrupt=>{interrupt=onInterrupt;return()=>{};},
    },keyless);
    assert.equal(cancelledExisting.exitCode,130);
    assert.equal(cancelledExisting.data.cancelled,true);
  } finally { rmSync(asyncStateRoot,{recursive:true,force:true}); }
});
function assertSetupError(error) {
  assert.equal(error.code,'CONFIGURATION_ERROR');
  assert.equal(error.exitCode,3);
  assert.match(error.message,/scoutline init/);
  return true;
}
function assertHandoff(result, kind) {
  assert.equal(result.status,1,result.stderr);
  assert.equal(JSON.parse(result.stdout).kind,kind);
  assert.doesNotMatch(result.stderr,/No provider credentials configured/);
}
