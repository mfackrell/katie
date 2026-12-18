import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {nativeChildInterruptionRetryable,nativeGatewayFailureClass,createNativeHttpBridge} from '../scripts/benchmark/native-http-bridge.mjs';
const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
const loop=host.slice(host.indexOf(' const safelyRunPhase='),host.indexOf(' stopTimer=setInterval'))+'\n safelyRunPhase("implementation");';
async function runLoop({signal=null,code=1,gatewayFailure=null,pending=[],live=true,liveAtStart=true,ownerApprovedSuccessor=false,capacityShortfall=false}={}){
 let runs=0,reads=0,resets=0,authorityReads=0,preserved=0;
 const context={providerExecution:false,task4a:false,activeWipPhase:null,preserveWip:()=>{preserved++;},ordinary:false,pauseForCapacity:()=>{if(capacityShortfall)throw Error('NATIVE_OWNER_APPROVAL_REQUIRED');},forecastCapacity:async()=>{},latestCapacityForecast:{status:'indeterminate'},diagnostics:{capacityForecasts:[]},capacityCompletedStages:new Set(),capacityNotRequiredStages:new Set(),capacityPhase:null,capacityReceipts:[],capacityObservations:[],stopPhase:'implementation',phaseBudget:{begin:()=>null,end:()=>null},ownerApprovedSuccessor,snapshot:()=>{},saveDiagnostics:()=>{},nativeChildInterruptionRetryable,gatewayFailure,account:{id:'account'},proof:{trialId:'trial'},grantToken:'token',executionEpoch:1,tokenDigest:()=>'',trustedCheckpointSha:'head',console:{log:()=>{}},denied:message=>{throw Error(message)},git:()=>resets++,runPhase:async()=>{runs++;if(runs===1)throw Object.assign(Error('child failed'),{nativeChildOutcome:{signal,code}});},db:{from:()=>({select:()=>({eq:()=>({in:()=>({limit:async()=>{reads++;return {data:pending}}})})})}),rpc:async()=>({data:++authorityReads===1?liveAtStart:live})}};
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
test('watchdog state failure and read uncertainty latch a nonretryable host stop before kill',async()=>{
 const watchdog=host.slice(host.indexOf(' stopTimer=setInterval'),host.indexOf(" const verifyCandidate="));
 for(const mode of ['stopped','read-error']){
  let callback,killed=0;
  const context={providerExecution:false,providerAbort:null,stopTimer:null,gatewayFailure:null,setInterval:fn=>{callback=fn;return 1;},grantId:'grant',proof:{projectId:'project'},child:{kill:()=>killed++},readOne:async table=>{if(mode==='read-error')throw Error('unavailable');return table==='benchmark_execution_grants'?{stopped_at:'stopped',deadline:'2099-01-01'}:{status:'running',deadline:'2099-01-01',approved_hash:'scope',approval_hash:'scope'};}};
  vm.runInNewContext(watchdog,context);await callback();assert.equal(killed,1);assert.equal(context.gatewayFailure,'host-stop');assert.equal((await runLoop({signal:'SIGKILL',code:null,gatewayFailure:context.gatewayFailure})).runs,1);
 }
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
