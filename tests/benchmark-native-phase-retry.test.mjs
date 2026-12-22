import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {nativeChildInterruptionRetryable,nativeGatewayFailureClass,createNativeHttpBridge} from '../scripts/benchmark/native-http-bridge.mjs';
import {classifyNativeStop,nativeStopError,NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';
const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
const loop=host.slice(host.indexOf(' const safelyRunPhase='),host.indexOf(' stopTimer=setInterval'))+'\n safelyRunPhase("implementation");';
async function runLoop({signal=null,code=1,gatewayFailure=null,pending=[],live=true,liveAtStart=true,ownerApprovedSuccessor=false,capacityShortfall=false,missing=[0,0],denial=''}={}){
 // `missing`: how many requests for the grant fail before the first and before the second look.
 let runs=0,reads=0,resets=0,authorityReads=0,preserved=0;const unanswered=[...missing];
 const context={providerExecution:false,task4a:false,activeWipPhase:null,preserveWip:()=>{preserved++;},ordinary:false,pauseForCapacity:()=>{if(capacityShortfall)throw Error('NATIVE_OWNER_APPROVAL_REQUIRED');},forecastCapacity:async()=>{},latestCapacityForecast:{status:'indeterminate'},diagnostics:{capacityForecasts:[]},capacityCompletedStages:new Set(),capacityNotRequiredStages:new Set(),capacityPhase:null,capacityReceipts:[],capacityObservations:[],stopPhase:'implementation',phaseBudget:{begin:()=>null,end:()=>null},ownerApprovedSuccessor,snapshot:()=>{},saveDiagnostics:()=>{},nativeChildInterruptionRetryable,gatewayFailure,account:{id:'account'},proof:{trialId:'trial'},grantToken:'token',executionEpoch:1,tokenDigest:()=>'',trustedCheckpointSha:'head',console:{log:()=>{}},nativeStopError,setTimeout:resolve=>resolve(),denied:message=>{throw Error(denial+message)},git:()=>resets++,runPhase:async()=>{runs++;if(runs===1)throw Object.assign(Error('child failed'),{nativeChildOutcome:{signal,code}});},db:{from:()=>({select:()=>({eq:()=>({in:()=>({limit:async()=>{reads++;return {data:pending}}})})})}),rpc:async()=>{const look=authorityReads;if(unanswered[look]>0&&unanswered[look]--)return {data:null,error:{message:'fetch failed'}};authorityReads++;return {data:look===0?liveAtStart:live,error:null};}}};
 let error;try{await vm.runInNewContext(loop,context);}catch(e){error=e;}
 return {runs,reads,resets,preserved,error};
}
test('actual host recovery loop never repeats deterministic gateway denials or generic exit1',async()=>{
 for(const gatewayFailure of ['admission','authorization','request-schema','upstream-uncertain','gateway-failure',null]){
  const result=await runLoop({gatewayFailure});assert.equal(result.runs,1);assert.equal(result.reads,0);assert.equal(result.resets,0);assert.ok(result.error);
 }
 for(const signal of ['SIGTERM','SIGINT'])assert.equal((await runLoop({signal,code:null})).runs,1);
 assert.equal((await runLoop({signal:'SIGKILL',code:null,gatewayFailure:'admission'})).runs,1);
 assert.equal((await runLoop({signal:'SIGKILL',code:null,gatewayFailure:'host-stop'})).runs,1);
});
test('positive process interruption still needs settled ledger and live grant',async()=>{
 for(const signal of ['SIGKILL','SIGHUP']){const r=await runLoop({signal,code:null});assert.equal(r.runs,2);assert.equal(r.resets,2);assert.equal(r.error,undefined);}
 assert.equal((await runLoop({signal:'SIGKILL',code:null,pending:[{id:'held'}]})).runs,1);
 assert.equal((await runLoop({signal:'SIGKILL',code:null,live:false})).runs,1);
});
test('a shown stop ends the worker at once; authority that cannot be read ends it only after a bounded time, as a failure the plan continues',async()=>{
 const watchdog=host.slice(host.indexOf(' let unreadableSince=null;'),host.indexOf(" // Run the existing trusted deterministic"));
 const limit=NATIVE_RUN_POLICY.authorityUnreadableSeconds*1000,tomorrow=()=>new Date(Date.now()+86400000).toISOString();
 const poll=({providerExecution=false}={})=>{
  let callback,clock=1_700_000_000_000,answer='live';const seen={killed:0,aborted:0};
  class Clock extends Date{static now(){return clock;}constructor(...args){super(...(args.length?args:[clock]));}}
  const context={NATIVE_RUN_POLICY,Date:Clock,runDeadline:null,providerExecution,providerAbort:providerExecution?{abort:()=>seen.aborted++}:null,stopTimer:null,gatewayFailure:null,setInterval:fn=>{callback=fn;return 1;},grantId:'grant',
   assertProviderLive:async()=>{if(answer!=='live')throw Error('GATEWAY_EXECUTION_STOPPED');},proof:{projectId:'project'},child:{kill:signal=>{assert.equal(signal,'SIGKILL');seen.killed++;}},
   readOne:async table=>{if(answer==='error')throw Error('NATIVE_HOST_DENIED: required durable '+table+' record missing');
    return table==='work_projects'?{status:'running',deadline:tomorrow(),approval_hash:'a',approved_hash:'a'}:{stopped_at:answer==='stopped'?tomorrow():null,revoked_at:null,deadline:tomorrow()};}};
  vm.runInNewContext(watchdog,context);
  return {seen,context,at:async(milliseconds,state)=>{clock=1_700_000_000_000+milliseconds;answer=state;await callback();return context.gatewayFailure;}};
 };
 const stopped=poll();
 assert.equal(await stopped.at(0,'live'),null);assert.equal(await stopped.at(3000,'stopped'),'host-stop');assert.equal(stopped.seen.killed,1);
 assert.equal((await runLoop({signal:'SIGKILL',code:null,gatewayFailure:'host-stop'})).runs,1);
 assert.equal(classifyNativeStop({error:Error('NATIVE_HOST_DENIED: native repair failed; evidence retained'),gatewayFailure:'host-stop'}),'scope_or_authority');
 // One failed read, or a row of them that ends in time, changes nothing.
 const unread=poll();
 for(const [time,state] of [[0,'error'],[limit-1,'error'],[limit,'live'],[limit+3000,'error'],[2*limit,'error']])assert.equal(await unread.at(time,state),null,time+' '+state);
 assert.equal(unread.seen.killed,0);
 assert.equal(await unread.at(2*limit+3000,'error'),'authority-unreadable');assert.equal(unread.seen.killed,1);
 assert.equal((await runLoop({signal:'SIGKILL',code:null,gatewayFailure:'authority-unreadable'})).runs,1,'the run is not repeated without a readable authority');
 assert.equal(classifyNativeStop({error:Error('NATIVE_HOST_DENIED: native repair failed; evidence retained'),gatewayFailure:'authority-unreadable'}),'infrastructure');
 // A stop that is shown while earlier answers were missing is a stop.
 const both=poll();await both.at(0,'error');assert.equal(await both.at(3000,'stopped'),'host-stop');
 // A provider trial keeps its own rule: its authority must be proven at every look.
 const trial=poll({providerExecution:true});
 assert.equal(await trial.at(0,'live'),null);assert.equal(await trial.at(3000,'error'),'host-stop');assert.deepEqual(trial.seen,{killed:1,aborted:1});
});
test('a phase starts, and is repeated, only with a grant that was read as live; a missing answer is asked for again',async()=>{
 for(const missing of [1,2]){const r=await runLoop({missing:[missing,0]});assert.equal(r.runs,1,'the worker was started');assert.equal(r.error?.message,'child failed');assert.equal(r.preserved,0);}
 const start=await runLoop({missing:[3,0]});
 assert.equal(start.runs,0);assert.equal(start.preserved,1);assert.equal(classifyNativeStop({error:start.error}),'infrastructure');assert.equal(start.error.nativeStop.phase,'implementation');
 const repeated=await runLoop({signal:'SIGKILL',code:null,missing:[0,2]});assert.equal(repeated.runs,2);assert.equal(repeated.error,undefined);
 const lost=await runLoop({signal:'SIGKILL',code:null,missing:[0,3]});assert.equal(lost.runs,1);assert.equal(lost.resets,0);assert.equal(classifyNativeStop({error:lost.error}),'infrastructure');
 for(const options of [{liveAtStart:false},{signal:'SIGKILL',code:null,live:false}])assert.equal(classifyNativeStop({error:(await runLoop({denial:'NATIVE_HOST_DENIED: ',...options})).error}),'scope_or_authority');
});
test('amendment host gate binds record identity, runtime and claimed release',async()=>{
 const gate=host.slice(host.indexOf('if(proof.resourceAmendmentId){'),host.indexOf('// Inspect recovery before consuming'));
 const proof={resourceAmendmentId:'amendment',developmentRenewalId:'renewal',approvalId:'approval',taskId:'task',continuationId:'continuation'};
 const row={id:'amendment',renewal_id:'renewal',approval_id:'approval',task_id:'task',continuation_id:'continuation',release_sha:'release',runtime_version:'provider-input-count-v1'};
 const run=async change=>vm.runInNewContext('(async()=>{'+gate+'})()',{proof,productionRuntime:{},NATIVE_INPUT_COUNT_VERSION:'provider-input-count-v1',process:{env:{GITHUB_SHA:'release'}},task:{external:{resourceAmendmentId:'amendment'}},readOne:async()=>({...row,...change}),denied:message=>{throw Error(message);}});
 await run({});for(const key of ['renewal_id','approval_id','task_id','continuation_id','release_sha','runtime_version'])await assert.rejects(run({[key]:'wrong'}),/identity or release/);
});
test('real bridge capacity refusal latches trusted fixed class and cannot trigger paid restart',async()=>{
 let gatewayFailure=null,paid=0;
 const server=createNativeHttpBridge({db:{rpc:async name=>name==='benchmark_gateway_execution_live'?{data:true}:{error:{message:'mission capacity exhausted'}}},grantToken:'x'.repeat(48),trialId:'trial',executionEpoch:1,providerNamespace:'fixture',upperTokens:120000,clientToken:'fixture-client-token',upstream:async()=>{paid++;},recordReceipt:async()=>{},onFailure:kind=>{gatewayFailure??=kind;}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const response=await fetch('http://127.0.0.1:'+server.address().port+'/v1/responses',{method:'POST',headers:{authorization:'Bearer fixture-client-token'},body:JSON.stringify({model:'gpt-5.3-codex',input:'bounded'})});assert.equal(response.status,403);assert.equal(gatewayFailure,'admission');const r=await runLoop({gatewayFailure});assert.equal(r.runs,1);assert.equal(paid,0);}finally{await new Promise(resolve=>server.close(resolve));}
 assert.equal(nativeGatewayFailureClass(Error('secret arbitrary content')),'gateway-failure');
});


test('owner-approved successor never retries even a settled live process interruption',async()=>{
 for(const signal of ['SIGKILL','SIGHUP']){
  const r=await runLoop({ownerApprovedSuccessor:true,signal,code:null});
  assert.equal(r.runs,1);assert.equal(r.reads,0);assert.equal(r.resets,0);
  assert.equal(r.error?.message,'child failed');
 }
});


// Changed deliberately: the advisory forecast no longer pauses a run. The database gate before the
// grant and the approved plan's bounds replace the mid-run capacity pause.
test('forecast capacity pause occurs before child dispatch or retry admission, and only under forecast rules',async()=>{
 const r=await runLoop({capacityShortfall:true,signal:'SIGKILL',code:null});
 assert.equal(r.runs,0);assert.equal(r.reads,0);assert.equal(r.resets,0);assert.equal(r.error?.message,'NATIVE_OWNER_APPROVAL_REQUIRED');
 // A delivery plan is guaranteed in full before the run starts: such a run never pauses on a forecast.
 assert.match(host,/const pauseForCapacity=\(phase,findings=''\)=>\{\n if\(!forecastRules\)return;/);
 assert.match(host,/let deliveryBounds=null,forecastRules=!planGated;/);
 assert.equal(host.split('forecastRules=true').length,2,'only a database without the capacity function selects forecast rules for a gated run');
});
test('ordinary amended approval selects single-attempt interrupted-phase behavior',async()=>{
 const assignment=host.slice(host.indexOf('let ownerApprovedSuccessor='),host.indexOf('if(proof.paidSuccessorId){'));
 const successor=vm.runInNewContext(assignment+'ownerApprovedSuccessor',{ordinary:true,approval:{previous_developer_approval_id:'original'},continuation:null});
 assert.equal(successor,true);
 const r=await runLoop({ownerApprovedSuccessor:successor,signal:'SIGKILL',code:null});
 assert.equal(r.runs,1);assert.equal(r.reads,0);assert.equal(r.resets,0);
});

 test('expired phase authority preserves checkpoint before any provider attempt',async()=>{
 const r=await runLoop({liveAtStart:false});
 assert.equal(r.runs,0);assert.equal(r.reads,0);assert.equal(r.resets,0);assert.equal(r.preserved,1);
 assert.equal(r.error?.message,'native phase authority stopped or expired');
 });
