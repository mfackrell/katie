import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {nativeChildInterruptionRetryable} from '../scripts/benchmark/native-http-bridge.mjs';
import {nativeCapacityFunctionAbsent,createNativePhaseBudget} from '../scripts/benchmark/native-run-policy.mjs';

// The host's own statements, executed unchanged: whether the approval follows an earlier one, everything it decides
// between classifying the task's history and recovering an earlier run, and the retry of an interrupted phase.
const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
const between=(start,end)=>{const from=host.indexOf(start),to=host.indexOf(end,from);assert.ok(from>=0&&to>from,'host statements between '+start+' and '+end);return host.slice(from,to);};
const follows=between('let ownerApprovedSuccessor=','if(proof.paidSuccessorId){');
const historyEnd=' task4aPregrant=true;\n}\n';
const decision=between(historyEnd,' let linkedEvidence=null;').slice(historyEnd.length);
const retry=between(' const safelyRunPhase=',' stopTimer=setInterval')+'\n safelyRunPhase("implementation");';

const taskId='22222222-2222-4222-8222-222222222222',start='b'.repeat(40);
// The commit a task that never ran starts from, as the database attests it and as the approval of its plan carries it.
const baseline=Object.freeze({kind:'first-run-baseline',version:1,taskId,projectId:'11111111-1111-4111-8111-111111111111',scopeHash:'scope',checkpointSha:start,runId:''});
const denial=/^Error: NATIVE_HOST_DENIED: first-run baseline is not attested for this approval$/;

// What the host decides before it restores anything or asks for its grant. `blocked` is the receipt an earlier
// dispatch attempt of the task left behind, `previous` an earlier approval this one follows.
async function decide({ordinary=true,checkpoint=baseline,attested={data:{...baseline},error:null},previous=null,refs=[],blocked=true,baseSha=start}={}){
 const calls=[];
 const context={ordinary,continuation:null,proof:{},providerExecution:false,task4aPregrant:false,priorRefs:refs,wipContext:{baseSha,baselineSha:start},
  approval:{id:'approval',previous_developer_approval_id:previous,developer_authority:{version:'ordinary-developer-v1',...(checkpoint?{checkpoint}:{})}},
  task:{id:taskId,external:blocked?{receipt:{outcome:'BLOCKED',run_id:123}}:{}},nativeCapacityFunctionAbsent,denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},
  db:{rpc:async(name,args)=>{calls.push({name,args:{...args}});return attested;}},recovers:false};
 const decided=await vm.runInNewContext('(async()=>{\n'+follows+decision+' recovers=true;\n}\nreturn {successor:ownerApprovedSuccessor,fresh:typeof firstRunStart===\'boolean\'?firstRunStart:null};})()',context);
 return {successor:decided.successor,fresh:decided.fresh,recovers:context.recovers,calls};
}
// The first phase of the run, whose process is killed once after it used its whole round: how often the host starts
// it, and how many calls it admits against the round the plan allows (three).
async function interruptedPhase(ownerApprovedSuccessor,outcome={signal:'SIGKILL',code:null}){
 let runs=0,resets=0,admitted=0;
 const phaseBudget=createNativePhaseBudget(),caps={maxCalls:3,maxTokens:300};
 const context={providerExecution:false,task4a:false,ordinary:true,activeWipPhase:null,preserveWip:()=>{},pauseForCapacity:()=>{},forecastCapacity:async()=>{},latestCapacityForecast:{status:'indeterminate'},
  diagnostics:{capacityForecasts:[]},capacityCompletedStages:new Set(),capacityNotRequiredStages:new Set(),capacityPhase:null,capacityReceipts:[],capacityObservations:[],stopPhase:'implementation',
  phaseBudget,ownerApprovedSuccessor,snapshot:()=>{},saveDiagnostics:()=>{},nativeChildInterruptionRetryable,gatewayFailure:null,account:{id:'account'},proof:{},
  project:{id:'project',approved_hash:'scope'},grantToken:'token',executionEpoch:1,tokenDigest:()=>'',trustedCheckpointSha:start,console:{log:()=>{}},denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},
  git:()=>{resets++;},runPhase:async()=>{runs++;for(let call=1;call<=caps.maxCalls;call++){phaseBudget.admit(runs+':'+call,100);admitted++;}if(runs===1)throw Object.assign(Error('child failed'),{nativeChildOutcome:outcome});},
  db:{from:()=>({select:()=>({eq:()=>({in:()=>({limit:async()=>({data:[]})})})})}),rpc:async()=>({data:true})}};
 let error=null;try{await vm.runInNewContext(retry.replace('safelyRunPhase("implementation");','safelyRunPhase("implementation","",{budget:"implementation",caps:{maxCalls:3,maxTokens:300}});'),context);}catch(caught){error=caught;}
 return {runs,resets,admitted,error};
}

test('a run decided from the attested first-run baseline starts fresh although an earlier ungranted attempt left a blocked receipt',async()=>{
 const run=await decide();
 assert.deepEqual(run,{successor:false,fresh:true,recovers:false,calls:[{name:'developer_first_run_baseline',args:{p_task:taskId}}]});
 // Without such a receipt the run starts the same way.
 assert.deepEqual(await decide({blocked:false}),{...run});
 // The database is asked before anything is restored and before the grant is issued.
 const asked=host.indexOf("db.rpc('developer_first_run_baseline'");
 assert.ok(asked>0&&asked<host.indexOf(' let linkedEvidence=null;')&&host.indexOf(' let linkedEvidence=null;')<host.indexOf('const {data:grantResult,error:issueError}='));
 assert.equal(host.split("'developer_first_run_baseline'").length,2);
});

test('the run is refused when the database does not attest exactly the baseline of the approval for the commit the run starts from',async()=>{
 const refused=options=>assert.rejects(decide(options),denial);
 // Something of the task was granted or ran since the plan was decided: the database attests nothing.
 await refused({attested:{data:null,error:null}});
 // Every field of the approval's baseline is compared with the attested one.
 for(const field of Object.keys(baseline))await refused({attested:{data:{...baseline,[field]:field==='version'?2:baseline[field]+'x'},error:null}});
 for(const field of Object.keys(baseline)){
  const {[field]:value,...rest}=baseline;
  await refused({attested:{data:rest,error:null}});
  await refused({attested:{data:{...rest,['other'+field]:value},error:null}});
 }
 await refused({attested:{data:{...baseline,releaseSha:start},error:null}});
 await refused({checkpoint:{...baseline,releaseSha:start}});
 for(const data of ['first-run-baseline',[],true])await refused({attested:{data,error:null}});
 // The attested commit is not the one this run starts from.
 await refused({baseSha:'c'.repeat(40)});
 // A run of the task left a durable checkpoint.
 await refused({refs:[{checkpointSha:'d'.repeat(40),ref:'refs/tags/katie-wip/'+taskId+'/123-1/1'}]});
 // The database could not answer: nothing is assumed.
 await refused({attested:{data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}}});
 await refused({attested:{data:{...baseline},error:{message:'fetch failed'}}});
 // The same approval, attested: the differential the refusals are measured against.
 assert.equal((await decide()).fresh,true);
});

test('a database from before the first-run baseline leaves the run exactly the rules it had',async()=>{
 for(const code of ['PGRST202','42883']){
  const attested={data:null,error:{code,message:'function public.developer_first_run_baseline(uuid) does not exist'}};
  assert.deepEqual(await decide({attested,previous:'earlier-approval'}),{successor:true,fresh:false,recovers:true,calls:[{name:'developer_first_run_baseline',args:{p_task:taskId}}]});
  assert.deepEqual(await decide({attested,blocked:false}),{successor:false,fresh:false,recovers:false,calls:[{name:'developer_first_run_baseline',args:{p_task:taskId}}]});
  assert.equal((await decide({attested,refs:[{checkpointSha:'d'.repeat(40),ref:'refs/tags/katie-wip/'+taskId+'/123-1/1'}],blocked:false})).recovers,true);
 }
});

test('only an ordinary approval decided from the first-run baseline asks for the attestation; every other approval is decided as before',async()=>{
 assert.equal((await decide()).calls.length,1);
 const checkpoint={taskId,scopeHash:'scope',checkpointSha:start,runId:'123',approvalId:'earlier-approval',grantId:'grant'};
 // A plan decided from the checkpoint of a granted run: recovery of that run, single attempt, nothing asked.
 assert.deepEqual(await decide({checkpoint,previous:'earlier-approval'}),{successor:true,fresh:false,recovers:true,calls:[]});
 assert.deepEqual(await decide({checkpoint,previous:'earlier-approval',blocked:false,refs:[{checkpointSha:'d'.repeat(40),ref:'refs/tags/katie-wip/'+taskId+'/123-1/1'}]}),{successor:true,fresh:false,recovers:true,calls:[]});
 // An approval without a checkpoint, with and without an earlier blocked attempt.
 assert.deepEqual(await decide({checkpoint:null}),{successor:false,fresh:false,recovers:true,calls:[]});
 assert.deepEqual(await decide({checkpoint:null,blocked:false}),{successor:false,fresh:false,recovers:false,calls:[]});
 // Another kind of authority carrying the same field is not an ordinary first run.
 assert.deepEqual(await decide({ordinary:false,previous:'earlier-approval'}),{successor:false,fresh:false,recovers:true,calls:[]});
});

test('an interrupted phase of a first run is not started again inside the run: a round never exceeds what the plan allows it',async()=>{
 // The plan of a first run follows the first approval of the task, which was never used.
 const first=await decide({previous:'unused-first-approval'});
 assert.deepEqual({successor:first.successor,fresh:first.fresh,recovers:first.recovers},{successor:true,fresh:true,recovers:false});
 const run=await interruptedPhase(first.successor);
 assert.deepEqual({runs:run.runs,resets:run.resets,admitted:run.admitted,error:run.error.message},{runs:1,resets:0,admitted:3,error:'child failed'});
 // A plan decided from the checkpoint of a granted run is treated the same way.
 const successor=await decide({previous:'earlier-approval',checkpoint:{taskId,scopeHash:'scope',checkpointSha:start,runId:'123',approvalId:'earlier-approval',grantId:'grant'}});
 assert.equal(successor.successor,true);
 // The differential: a second attempt inside the run would use the same round twice.
 assert.deepEqual({...await interruptedPhase(false),error:null},{runs:2,resets:2,admitted:6,error:null});
});

test('a run that another event started never takes the grant of the dispatch it read',()=>{
 // The host's own statement, between reading the task and everything it decides about it.
 const read="const task=await readOne('agent_tasks','id',proof.taskId);\n";
 const check=between(read,'if(proof.startupRecoveryId){').slice(read.length);
 const start=(event,external,ordinary=true)=>{
  const context={ordinary,proof:{approvalId:'approval'},task:{external},process:{env:event===null?{}:{GITHUB_EVENT_NAME:event}},denied:message=>{throw Error(message);}};
  try{vm.runInNewContext(check,context);return 'goes on';}catch(error){return error.message;}
 };
 const denied='this run was not started by the dispatch it read';
 // The task was dispatched again after its first dispatch was lost; the issue event of that first one arrives late.
 const again={developerApprovalId:'approval',developerDispatchEvent:'workflow_dispatch'};
 for(const event of ['issues','push','',null])assert.equal(start(event,again),denied,String(event));
 assert.equal(start('workflow_dispatch',again),'goes on');
 // The first dispatch of a task opens its issue, and that event starts its run.
 assert.equal(start('issues',{developerApprovalId:'approval'}),'goes on');
 // The recorded event belongs to another approval, or to another kind of authority: nothing is known about this run.
 assert.equal(start('issues',{...again,developerApprovalId:'earlier'}),'goes on');
 assert.equal(start('issues',again,false),'goes on');
 assert.equal(start('issues',null),'goes on');
 // It is decided before anything is issued.
 assert.ok(host.indexOf(check.trim())<host.indexOf('const {data:grantResult,error:issueError}='));
});
