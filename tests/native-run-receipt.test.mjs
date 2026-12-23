import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import {randomUUID,webcrypto} from 'node:crypto';
import {checkpointEvidenceDigest} from '../scripts/benchmark/native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY,NATIVE_STOP_KINDS} from '../scripts/benchmark/native-run-policy.mjs';

// Loads the real server module with injected GitHub and database fakes. No network, provider or database.
const native=createRequire(import.meta.url);
function modules(overrides={}){
 const cache=new Map();
 const load=name=>{
  if(name in overrides)return overrides[name];
  if(!name.startsWith('@/')&&!name.startsWith('/')&&!name.startsWith('.'))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path.endsWith('.mjs')||path.endsWith('.json'))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':resolve(path,'index.ts');
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const bindings={exports,require:n=>n.startsWith('.')?load(resolve(dirname(path),n)):load(n),process,performance,structuredClone,Buffer,Date,console,Set,Map,URL,URLSearchParams,TextEncoder,TextDecoder,Request,Response,Headers,ReadableStream,AbortController,AbortSignal,File,Blob,fetch,crypto:webcrypto,setTimeout,clearTimeout,setInterval,clearInterval};
  vm.compileFunction(code,Object.keys(bindings),{filename:path})(...Object.values(bindings));
  return exports;
 };
 return load;
}
function zip(name,text){
 const file=Buffer.from(name),content=Buffer.from(text);
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(content.length,18);local.writeUInt32LE(content.length,22);local.writeUInt16LE(file.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(content.length,20);central.writeUInt32LE(content.length,24);central.writeUInt16LE(file.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+file.length,12);end.writeUInt32LE(local.length+file.length+content.length,16);
 return Buffer.concat([local,file,content,central,file,end]);
}
const config={name:'Writer',instructions:'Original immutable purpose',research:false,attachments:false,development:true,reviewMode:'always',maxActiveTasks:1,maxInputChars:1000};
const release='a'.repeat(40),head='b'.repeat(40),checkpoint='c'.repeat(40);
const checks={build:'failure',test:'false',review:'',repair:'skipped',retest:'',final_review:''};
const oldReceipt=(run=99)=>({version:1,repository:'owner/repo',run_id:run,issue_number:7,pr_url:null,outcome:'BLOCKED',checks});
const stop=(kind,extra={})=>({kind,phase:'repair',continuable:['capacity_not_guaranteed','run_time_exhausted','infrastructure'].includes(kind),detail:'bounded detail',...extra});
const verification={head,passed:false,failedStages:['game-model','typecheck'],failures:3,summary:'game-model: scenario "draw" step 4 expected X actual O'};

test('receipts without a stop still parse exactly as before; a typed stop is accepted and saved in the form the database reads',()=>{
 const {parseCompletionReceipt}=modules()('@/lib/agents/development');
 const parse=(value,conclusion='failure')=>parseCompletionReceipt(value,'owner/repo',7,99,conclusion);
 // Old receipt: unchanged output, no stop fields invented.
 assert.deepEqual(parse(oldReceipt()),oldReceipt());
 const ready={...oldReceipt(),pr_url:'https://github.com/owner/repo/pull/8',outcome:'READY',checks:{build:'success',test:'true',review:'pass',repair:'skipped',retest:'',final_review:''}};
 assert.deepEqual(parse(ready,'success'),ready);
 // New receipt: the workflow sends the object; the saved receipt carries reason text, continuable and the bounded detail.
 const typed=parse({...oldReceipt(),stop:stop('run_time_exhausted',{phase:'verification',verification})});
 assert.deepEqual(typed,{...oldReceipt(),stop:'run_time_exhausted',continuable:true,stopDetail:stop('run_time_exhausted',{phase:'verification',verification})});
 // The saved form parses again to the same value (it is compared by digest and re-read later).
 assert.deepEqual(parse(typed),typed);
 assert.deepEqual(parse({...oldReceipt(),stop:'infrastructure',continuable:true}),{...oldReceipt(),stop:'infrastructure',continuable:true});
 for(const kind of NATIVE_STOP_KINDS){
  const terminal=['plan_exhausted','no_progress','scope_or_authority'].includes(kind);
  // Even when a run claims otherwise, a terminal reason is never continuable; a continuable one only when reported so.
  const claimed=parse({...oldReceipt(),stop:{...stop(kind),continuable:true}});
  assert.equal(claimed.stop,kind);assert.equal(claimed.continuable,!terminal);assert.equal(claimed.stopDetail.continuable,!terminal);
  assert.equal(parse({...oldReceipt(),stop:{...stop(kind),continuable:false}}).continuable,false);
  assert.equal(parse({...oldReceipt(),stop:kind}).continuable,false,'continuable must be stated');
 }
 // A stop belongs to a blocked run only.
 const finished=parse({...ready,stop:stop('infrastructure')},'success');
 assert.equal(finished.outcome,'READY');assert.equal('stop' in finished,false);assert.equal('continuable' in finished,false);assert.equal('stopDetail' in finished,false);
 for(const invalid of [
  {stop:'finished'},{stop:{...stop('infrastructure'),kind:'finished'}},{stop:{...stop('infrastructure'),extra:true}},{stop:{kind:'infrastructure'}},
  {stop:{...stop('infrastructure'),detail:'x'.repeat(601)}},{stop:{...stop('infrastructure'),phase:'Not A Phase'}},
  {stop:{...stop('infrastructure'),verification:{...verification,head:'main'}}},{stop:{...stop('infrastructure'),verification:{...verification,summary:'x'.repeat(2401)}}},
  {stop:stop('infrastructure'),continuable:true},{stop:stop('infrastructure'),stopDetail:stop('infrastructure')},
  {stop:'infrastructure',stopDetail:stop('plan_exhausted')},{continuable:true},{stopDetail:stop('infrastructure'),stop:undefined,continuable:true,extra:1}
 ])assert.throws(()=>parse({...oldReceipt(),...invalid}),undefined,JSON.stringify(invalid));
});

function fixture({prior=null,receipt,grants=[],grantError=null,consumed=grants.length?'2026-01-01T00:05:00Z':null,approvalError=null,approval='approval-2',pending=[]}={}){
 const task={id:randomUUID(),agent_id:randomUUID(),actor_id:randomUUID(),chat_id:randomUUID(),snapshot:{...config},definition_version:1,kind:'development',initial_input:'Saved task',input:'Saved task',
  request_id:'agent:request',status:'submitted',details:null,repository_id:randomUUID(),repository_full_name:'owner/repo',
  external:{attempted:true,issueNumber:7,issueUrl:'https://github.com/owner/repo/issues/7',...(approval?{developerApprovalId:approval,developerDispatchSince:'2026-01-01T00:00:00Z',developerReleaseSha:release}:{}),...(prior?{receipt:prior}:{})}};
 const diagnostics=JSON.stringify({taskId:task.id,runId:'99',completed:false,wipCheckpoint:{runId:'99',runAttempt:'1',checkpointSha:checkpoint,completedCheckpointSha:head,phase:'implementation',lastCompleted:{checkpointSha:head}},snapshots:[{label:'final',head}]});
 const state={writes:0,evidence:[],rpc:[],requests:[],grantQueries:0,approvalQueries:0,grantError,approvalError,diagnostics,runUpdatedAt:'2026-01-02T00:00:00Z'};
 const db={
  from(table){const q={select:()=>q,eq:()=>q,
   limit:async()=>{if(table==='benchmark_execution_grants')state.grantQueries++;return {data:table==='benchmark_execution_grants'?grants:[],error:table==='benchmark_execution_grants'?state.grantError:null};},
   maybeSingle:async()=>table!=='benchmark_native_spending_approvals'?{data:{repository_full_name:'owner/repo'},error:null}
    :(state.approvalQueries++,state.approvalError?{data:null,error:state.approvalError}:{data:{id:approval,consumed_at:consumed},error:null}),
   update:async patch=>{Object.assign(task,patch);state.writes++;return {error:null};}};return q;},
  rpc:async(name,args)=>{
   state.rpc.push(name);
   if(name==='developer_checkpoint_evidence_read')return {data:state.evidence.find(row=>row.p_task===args.p_task&&row.p_run===args.p_run)?{status:'stored'}:null,error:null};
   if(name==='developer_checkpoint_evidence_store'){state.evidence.push(args);return {data:{stored:true,existing:false,status:args.p_status},error:null};}
   if(name==='developer_checkpoint_evidence_pending')return {data:pending,error:null};
   // A grant of an older host names no run.
   if(name==='developer_run_position')return {data:{latest:grants.length?{approvalId:approval,grantId:grants[0].id,runId:null,runAttempt:null,withoutRecord:false,startCheckpoint:null}:null,withoutRecord:[]},error:null};
   return {data:null,error:{message:'unexpected function '+name}};
  }};
 const run={id:99,status:'completed',conclusion:'failure',event:'workflow_dispatch',repository:{full_name:'owner/repo'},head_repository:{full_name:'owner/repo'},head_branch:'main',head_sha:release,run_attempt:1,
  path:'.github/workflows/autonomous-development.yml',html_url:'https://github.com/owner/repo/actions/runs/99',created_at:'2026-01-01T00:10:00Z',updated_at:state.runUpdatedAt};
 class GitHub{
  actions={listWorkflowRuns:async()=>({data:{workflow_runs:[run]}}),
   listWorkflowRunArtifacts:async()=>({data:{artifacts:[{name:'agent-completion',id:10,expired:false,size_in_bytes:500}]}}),
   downloadArtifact:async()=>({data:zip('agent-result.json',JSON.stringify(receipt))})};
  async request(route){
   state.requests.push(route);
   if(route==='GET /repos/owner/repo/actions/runs/99')return {data:{...run,updated_at:state.runUpdatedAt}};
   if(route==='GET /repos/owner/repo/actions/runs/99/artifacts?per_page=100')return {data:{total_count:1,artifacts:[{id:456,name:'native-execution-diagnostics',expired:false,size_in_bytes:900,workflow_run:{id:99,head_sha:release}}]}};
   if(route==='GET /repos/owner/repo/actions/artifacts/456/zip')return {data:zip('native-metered-review.json.diagnostics.json',state.diagnostics)};
   throw Error('unexpected GitHub request '+route);
  }
 }
 const tasks={[task.id]:task};
 const development=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  [resolve('lib/agents/store')]:{readTask:async id=>{if(!tasks[id])throw Error('Task unavailable');return tasks[id];},agentRpc:async()=>null}})('@/lib/agents/development');
 return {task,tasks,state,db,development,run};
}
const withToken=async work=>{
 const prior=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';
 try{return await work();}finally{if(prior===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=prior;}
};

test('a blocked run that held a grant replaces the receipt with its typed stop and its diagnostics are stored at once',()=>withToken(async()=>{
 const receipt={...oldReceipt(99),stop:stop('plan_exhausted',{verification})};
 const f=fixture({prior:{...oldReceipt(50)},receipt,grants:[{id:'grant'}]});
 const updated=await f.development.reconcileDevelopment(f.task);
 assert.equal(updated.status,'blocked');
 assert.deepEqual(updated.external.receipt,{...oldReceipt(99),stop:'plan_exhausted',continuable:false,stopDetail:stop('plan_exhausted',{verification})});
 assert.equal(updated.external.ungrantedStop,undefined);assert.equal(updated.external.dispatchStop,undefined);
 assert.equal(f.state.approvalQueries,1);assert.equal(f.state.grantQueries,0,'a consumed approval needs no grant lookup');
 // The diagnostics of exactly this run are kept durably, byte for byte.
 assert.equal(f.state.evidence.length,1);
 const stored=f.state.evidence[0];
 assert.deepEqual({task:stored.p_task,run:stored.p_run,attempt:stored.p_attempt,status:stored.p_status,release:stored.p_release,checkpoint:stored.p_checkpoint,source:stored.p_source,reason:stored.p_reason},
  {task:f.task.id,run:'99',attempt:1,status:'stored',release,checkpoint,source:'workflow-artifact',reason:null});
 assert.equal(stored.p_content,f.state.diagnostics);assert.equal(stored.p_digest,checkpointEvidenceDigest(f.state.diagnostics));
 assert.deepEqual(f.state.requests,['GET /repos/owner/repo/actions/runs/99','GET /repos/owner/repo/actions/runs/99/artifacts?per_page=100','GET /repos/owner/repo/actions/artifacts/456/zip'],'read-only GitHub requests for this run only');
}));

const pregrant={...oldReceipt(99),stop:{kind:'capacity_not_guaranteed',phase:'pregrant',continuable:true,detail:'capacity is not guaranteed for the approved plan'}};
const checkpointReceipt={...oldReceipt(50),stop:'run_time_exhausted',continuable:true};
const dispatchStop=(patch={})=>({kind:'infrastructure',continuable:true,phase:'dispatch',approvalId:'approval-2',claimedAt:'2026-01-01T00:00:00Z',releaseSha:release,
 detail:'Workflow run 99 ended without an execution grant.',...patch});

test('a typed stop before the grant consumed nothing: the task keeps the receipt of the run that holds its checkpoint',()=>withToken(async()=>{
 const f=fixture({prior:checkpointReceipt,receipt:pregrant,grants:[]});
 const updated=await f.development.reconcileDevelopment(f.task);
 assert.equal(updated.status,'blocked');
 assert.deepEqual(updated.external.receipt,checkpointReceipt,'the checkpoint receipt is untouched');
 assert.deepEqual(updated.external.ungrantedStop,{runId:99,runUrl:f.run.html_url,approvalId:'approval-2',stop:'capacity_not_guaranteed',continuable:true,detail:'capacity is not guaranteed for the approved plan'});
 // The stop belongs to this dispatch, whatever the kept receipt of the earlier run says.
 assert.deepEqual(updated.external.dispatchStop,dispatchStop({kind:'capacity_not_guaranteed',detail:'Workflow run 99 ended without an execution grant: capacity is not guaranteed for the approved plan'}));
 assert.match(updated.details,/stopped before any paid work \(capacity_not_guaranteed\)/);
 assert.equal(updated.external.runUrl,undefined);
 assert.equal(f.state.grantQueries,1);assert.equal(f.state.writes,1);
 assert.deepEqual(f.state.evidence,[],'an ungranted run has no checkpoint evidence to store');
 assert.deepEqual(f.state.requests,[]);
 // Seeing the same run again changes nothing.
 const again=await f.development.reconcileDevelopment(f.task);
 assert.equal(f.state.writes,1);assert.deepEqual(again.external,updated.external);
}));

test('a run without a grant never costs the task its checkpoint, whatever its receipt says about a stop',()=>withToken(async()=>{
 // No reason at all: the installation failed, a read failed or the job was cancelled before the host reported one.
 const silent=fixture({prior:{...checkpointReceipt},receipt:oldReceipt(99)});
 const kept=await silent.development.reconcileDevelopment(silent.task);
 assert.equal(kept.status,'blocked');assert.deepEqual(kept.external.receipt,checkpointReceipt);
 assert.deepEqual(kept.external.ungrantedStop,{runId:99,runUrl:silent.run.html_url,approvalId:'approval-2',stop:null,continuable:false,detail:''});
 assert.deepEqual(kept.external.dispatchStop,dispatchStop());assert.match(kept.details,/no reason reported/);
 // A reason composed for a phase that was never reached: the database's answer decides, not the phase.
 const cancelled=fixture({prior:{...checkpointReceipt},receipt:{...oldReceipt(99),stop:stop('run_time_exhausted')}});
 const composed=await cancelled.development.reconcileDevelopment(cancelled.task);
 assert.deepEqual(composed.external.receipt,checkpointReceipt);
 assert.equal(composed.external.dispatchStop.kind,'run_time_exhausted');assert.equal(composed.external.dispatchStop.continuable,true);
 // A reason that is final stays final for this dispatch.
 const terminal=fixture({prior:{...checkpointReceipt},receipt:{...oldReceipt(99),stop:stop('scope_or_authority')}});
 const ended=await terminal.development.reconcileDevelopment(terminal.task);
 assert.deepEqual(ended.external.receipt,checkpointReceipt);
 assert.equal(ended.external.dispatchStop.kind,'scope_or_authority');assert.equal(ended.external.dispatchStop.continuable,false);
 // A granted run replaces the receipt, also when it reports a stop before the grant or no stop at all.
 for(const options of [{grants:[{id:'grant'}]},{grants:[{id:'grant'}],consumed:null},{approval:null}])for(const receipt of [pregrant,oldReceipt(99)]){
  const g=fixture({prior:{...checkpointReceipt},receipt,...options});
  const replaced=await g.development.reconcileDevelopment(g.task);
  assert.equal(replaced.external.receipt.run_id,99,JSON.stringify(options));
  assert.equal(replaced.external.ungrantedStop,undefined);assert.equal(replaced.external.dispatchStop,undefined);
 }
 // A first run has no earlier checkpoint receipt to keep; its dispatch still ended without a grant.
 for(const receipt of [pregrant,oldReceipt(99)]){
  const first=fixture({prior:null,receipt});
  const only=await first.development.reconcileDevelopment(first.task);
  assert.equal(only.status,'blocked');assert.equal(only.external.receipt.run_id,99);assert.equal(only.external.ungrantedStop,undefined);
  assert.equal(only.external.dispatchStop.approvalId,'approval-2');assert.equal(only.external.dispatchStop.continuable,true);
 }
}));

test('while it cannot be read whether a run received its grant, nothing is recorded and the next check asks again',()=>withToken(async()=>{
 for(const unreadable of ['grantError','approvalError'])for(const receipt of [pregrant,oldReceipt(99)]){
  const f=fixture({prior:{...checkpointReceipt},receipt,[unreadable]:{message:'unavailable'}});
  const waiting=await f.development.reconcileDevelopment(f.task);
  assert.equal(waiting.status,'submitted',unreadable);assert.deepEqual(waiting.external.receipt,checkpointReceipt);
  assert.equal(waiting.external.ungrantedStop,undefined);assert.equal(waiting.external.dispatchStop,undefined);
  assert.match(waiting.details,/could not be read; its result is recorded at the next check/);
  f.state[unreadable]=null;
  const recorded=await f.development.reconcileDevelopment(waiting);
  assert.equal(recorded.status,'blocked');assert.deepEqual(recorded.external.receipt,checkpointReceipt);
  assert.equal(recorded.external.ungrantedStop.runId,99);
 }
}));

test('periodic upkeep stores pending evidence in bounded, rotating batches and survives failures',()=>withToken(async()=>{
 const f=fixture({receipt:oldReceipt(99)});
 f.task.status='blocked';f.task.external.receipt=oldReceipt(99);
 const others=[1,2,3].map(index=>({...f.task,id:randomUUID(),external:{...f.task.external,receipt:oldReceipt(99)},marker:index}));
 for(const task of others)f.tasks[task.id]=task;
 const pending=[{taskId:f.task.id,runId:'99'},...others.map(task=>({taskId:task.id,runId:'99'})),{taskId:randomUUID(),runId:'5'}];
 const original=f.db.rpc;
 f.db.rpc=async(name,args)=>name==='developer_checkpoint_evidence_pending'?(assert.deepEqual(args,{p_limit:NATIVE_RUN_POLICY.checkpointEvidence.pendingLimit}),{data:pending,error:null}):original(name,args);
 const minute=60000,later=Date.parse('2026-01-02T00:00:00Z')+NATIVE_RUN_POLICY.checkpointEvidence.unavailableAfterSeconds*1000;
 const base=Math.ceil(later/minute/pending.length)*pending.length*minute;
 // Each pass examines at most the configured batch, starting at a position that moves every minute.
 assert.equal(await f.development.storePendingCheckpointEvidence(base),1);
 // Diagnostics that name another task never authenticate; for a settled run that is noted once instead of asked again.
 assert.deepEqual(f.state.evidence.map(row=>[row.p_task,row.p_status,row.p_reason]),[[f.task.id,'stored',null],[others[0].id,'unavailable','diagnostics_rejected']]);
 assert.equal(f.state.evidence.length,NATIVE_RUN_POLICY.checkpointEvidence.upkeepBatch);
 // The last pending entry is an unknown task: the failure is swallowed and the next entry is still examined.
 f.state.evidence.length=0;
 await f.development.storePendingCheckpointEvidence(base+4*minute);
 assert.deepEqual(f.state.evidence.map(row=>row.p_task),[f.task.id]);
 // A database outage fails the pass (the caller ignores it) without touching GitHub.
 f.db.rpc=async()=>({data:null,error:{message:'unavailable'}});const before=f.state.requests.length;
 await assert.rejects(f.development.storePendingCheckpointEvidence(base),/CHECKPOINT_EVIDENCE_UNAVAILABLE/);
 assert.equal(f.state.requests.length,before);
}));

test('the server wires durable evidence into authentication, reconciliation and the periodic entry point',()=>{
 const source=readFileSync('lib/agents/development.ts','utf8');
 const within=(start,end)=>{const from=source.indexOf(start);assert.ok(from>=0,start);const to=source.indexOf(end,from+start.length);assert.ok(to>from,end);return source.slice(from,to);};
 const authentication=within('export async function authenticatedLifecycleCheckpoint(','\n}\n');
 assert.match(authentication,/loadRecoveryDiagnostics\(\{task:source,repository:task\.repository_full_name,github:authenticatedReader,evidence:checkpointEvidenceStore\(db,\{write:true\}\)\}\)/);
 const periodic=within('export async function dispatchOwnerRenewedNativeDevelopment() {','\n}\n');
 assert.match(periodic,/^export async function dispatchOwnerRenewedNativeDevelopment\(\) \{\n await storePendingCheckpointEvidence\(\)\.catch\(\(\)=>0\);\n/,'upkeep runs every pass and can never fail the dispatcher');
 const reconcile=within('export async function reconcileDevelopment(','\n}\n');
 assert.match(reconcile,/await storeCheckpointEvidence\(updated\)\.catch\(\(\)=>null\)/);
 assert.match(reconcile,/await approvalUngranted\(approvalId\)/);
 const upkeep=within('export async function storePendingCheckpointEvidence(','\n}\n')+within('function holdsEarlierCheckpoint(','\n}\n')+within('function ungrantedDispatchStop(','\n}\n')+within('async function approvalUngranted(','\n}\n')+within('export async function storeCheckpointEvidence(','\n}\n');
 assert.doesNotMatch(upkeep,/[0-9]{6,}|[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{4}-/,'no run, commit, task or project identifiers');
});
