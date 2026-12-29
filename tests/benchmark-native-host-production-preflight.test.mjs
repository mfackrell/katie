import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {encodeDeveloperHandoff,readDeveloperHandoff} from '../scripts/benchmark/developer-dispatch-contract.mjs';
import {sealNativeProductionRuntime,openNativeProductionRuntime} from '../scripts/benchmark/native-runtime-capsule.mjs';
import {readVerifiedBenchmarkPricing} from '../scripts/benchmark/paid-dollar-ceiling.mjs';
import {tokenDigest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
import {nativeCapacityFunctionAbsent,nativeStop,nativeStopError} from '../scripts/benchmark/native-run-policy.mjs';
// The trusted host's own statements up to the claim of the execution grant, executed unchanged.
const source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
const prefix=source.slice(0,source.indexOf('const clientToken=')).replace(/^import .*;\n/gm,'');
const key='synthetic-production-preflight-signing-key';
const ids=['11111111','22222222','33333333','44444444'].map(p=>`${p}-1111-4111-8111-111111111111`);
async function preflight({runtime=true,capsule,manifestChange={},approvalChange={},envChange={},taskChange={},price={pricing_status:'verified',pricing_input_per_1m:1.75,pricing_output_per_1m:14},
 authority=async()=>{},capacity=async()=>({data:{guaranteed:true}}),delivery=true,setupError=false,setupRunner,childStartupError=false,recovery=null,forecast=async()=>({status:'indeterminate'}),grant={grantId:'grant-id',executionEpoch:1}}={}){
 const expiresAt=Date.now()+600000,deadline=new Date(expiresAt).toISOString();
 const p={authorityKind:'ordinary-developer',taskId:ids[0],projectId:ids[1],approvalId:ids[2],accountId:ids[3],scopeHash:'b'.repeat(64),contractHash:'a'.repeat(64),baselineSha:'c'.repeat(40),releaseSha:'d'.repeat(40),expiresAt};
 if(runtime)p.productionRuntime=capsule??sealNativeProductionRuntime('synthetic-prod-key',p,key);
 const body=encodeDeveloperHandoff(p,key),manifest={...readDeveloperHandoff(body,key),...manifestChange};
 const rows={benchmark_native_spending_approvals:{trial_id:null,task_id:p.taskId,project_id:p.projectId,repository:'mfackrell/katie',revoked_at:null,consumed_at:null,deadline,account_id:p.accountId,model:'gpt-5.3-codex',max_tokens:350000,developer_authority:{delivery},...approvalChange},
  work_projects:{id:p.projectId,status:'running',phase:'development',approved_hash:'scope',approval_hash:'scope',deadline},
  benchmark_budget_accounts:{id:p.accountId,cap_tokens:350000},agent_tasks:{id:p.taskId,external:{},...taskChange},model_registry:price};
 const calls={connections:[],grants:0,masks:[],setup:[],authority:0};
 const answer=data=>({data,error:null});
 const db={from:table=>({select(){return this},eq(){return this},in:async()=>answer([]),order(){return this},limit:async()=>answer([]),abortSignal(signal){assert.ok(signal instanceof AbortSignal);return this},async maybeSingle(){return {data:rows[table]??null,error:null}}}),
  rpc:async(name,args)=>{
   if(name==='developer_run_position')return answer({runs:[],latest:null});
   if(name==='developer_delivery_capacity')return capacity();
   assert.equal(name,'developer_issue_run_grant');assert.deepEqual([args.p_approval,args.p_task,args.p_release,args.p_run],[p.approvalId,p.taskId,p.releaseSha,'123']);assert.match(args.p_digest,/^[a-f0-9]{64}$/);
   calls.grants++;return grant?answer(grant):{data:null,error:{message:'denied'}};}};
 const context={readDeveloperHandoff,openNativeProductionRuntime,readVerifiedBenchmarkPricing,tokenDigest,randomBytes,nativeCapacityFunctionAbsent,nativeStop,nativeStopError,
  readOrdinaryNativeAuthority:async input=>{calls.authority++;assert.equal(input.releaseSha,p.releaseSha);await authority(input);},
  readNativeDeliveryPlan:a=>a?.delivery===true?{plan:true}:null,readOrdinaryLifecycleCapacity:forecast,
  recoveryRefs:()=>recovery==='untrusted'||recovery==='unrestorable'?[{ref:'saved'}]:[],recordedRefs:refs=>refs,unrecordedRunStart:()=>null,githubRecoveryReader:()=>()=>{},checkpointEvidenceStore:()=>null,
  loadRecoveryDiagnostics:async()=>{if(recovery==='unrestorable')return {record:{},diagnostics:{}};throw Error('NATIVE_WIP_RECOVERY_DENIED: missing trusted evidence');},
  recoveryCompletedEvidence:()=>({}),validateRecoveryRecords:async()=>{},prepareRecovery:()=>({restore:()=>{throw Error('NATIVE_WIP_RECOVERY_DENIED: unsafe restoration destination');}}),
  preflightNativeChild:()=>{if(childStartupError)throw Error('child startup failed');},assertTrustedBoundary:()=>({root:'/trusted'}),protectedGitConfig:[],protectedDelegatedSourceMounts:()=>[],nativeWorkerRequestView:()=>null,
  execFileSync:(command,args,options)=>{if(command==='node'){assert.ok(args[0].endsWith('project-context.mjs'));return JSON.stringify({projectId:p.projectId,baseSha:p.baselineSha,baselineSha:p.baselineSha,allowedPaths:['app/']});}
   calls.setup.push({command,args,options});if(setupError)throw Error('git setup failed');if(setupRunner)setupRunner(command,args,options);},
  AbortSignal,Date,Buffer,URL,setTimeout,clearTimeout,console:{log(){}},
  createRequire:()=>()=>({createClient:(url,secret)=>{calls.connections.push({url,secret});return db}}),join:(...p)=>p.join('/'),
  readFileSync:path=>path==='request'?body:JSON.stringify(manifest),writeFileSync:()=>{},
  process:{execPath:'node',argv:['node','host','request','manifest','child'],cwd:()=>'/trusted',stdout:{write:v=>calls.masks.push(v)},env:{PATH:'/usr/bin',HOME:'/runner',GH_TOKEN:'synthetic-github-token',KATIE_NATIVE_CHECKPOINT_BRANCH:'agent/issue-829-123-1',KATIE_NATIVE_HANDOFF_HMAC_KEY:key,GITHUB_REPOSITORY:'mfackrell/katie',OPENAI_API_KEY:'synthetic-provider-key',GITHUB_RUN_ID:'123',GITHUB_SHA:'d'.repeat(40),RUNNER_TEMP:'/runner-temp',...envChange}}};
 try{const issued=await vm.runInNewContext(`(async()=>{${prefix};return {grantId,executionEpoch};})()`,context);return {calls,issued}}catch(error){return {calls,error}}
}
const refused=async(options,message)=>{const r=await preflight(options);assert.match(r.error?.message??'',message);assert.equal(r.calls.grants,0);return r;};
test('the host reads its production runtime from the signed capsule, proves its authority and claims one grant',async()=>{
 const r=await preflight();assert.equal(r.error,undefined);
 assert.deepEqual({...r.issued},{grantId:'grant-id',executionEpoch:1});assert.deepEqual([r.calls.grants,r.calls.authority,r.calls.masks.length],[1,1,1]);
 assert.deepEqual(r.calls.connections,[{url:'https://barclcqataqyvifoeyop.supabase.co',secret:'synthetic-prod-key'}]);
 for(const grant of [null,{grantId:'grant-id',executionEpoch:0},{executionEpoch:1}])assert.match((await preflight({grant})).error?.message??'',/execution claim rejected/);
});
test('a missing, corrupt or changed handoff never reaches a database or an execution grant',async()=>{
 for(const options of [{runtime:false},{capsule:'not-a-valid-capsule'},{manifestChange:{taskId:ids[1]}},{manifestChange:{releaseSha:'e'.repeat(40)}},{envChange:{GITHUB_REPOSITORY:'other/repository'}},{envChange:{OPENAI_API_KEY:''}}]){
  const r=await preflight(options);assert.ok(r.error);assert.equal(r.calls.connections.length,0);assert.equal(r.calls.grants,0);
 }
});
test('a spent, revoked, expired, foreign or unproven approval is refused before the checkpoint setup',async()=>{
 const past=new Date(Date.now()-1000).toISOString();
 for(const approvalChange of [{consumed_at:past},{revoked_at:past},{deadline:past},{task_id:ids[1]},{project_id:ids[0]},{trial_id:ids[0]},{continuation_id:ids[0]}]){
  const r=await refused({approvalChange},/NATIVE_HOST_DENIED/);assert.equal(r.calls.setup.length,0);
 }
 assert.equal((await refused({authority:async()=>{throw Error('authority denied');}},/authority denied/)).calls.setup.length,0);
 assert.equal((await refused({price:{pricing_status:'estimated'}},/not verified/)).calls.setup.length,0);
});
test('checkpoint setup preserves HOME but excludes provider and database secrets before grant consumption',async()=>{
 const r=await preflight();assert.equal(r.error,undefined);assert.equal(r.calls.setup.length,1);
 const call=r.calls.setup[0];assert.equal(call.command,'gh');assert.equal(JSON.stringify(call.args),JSON.stringify(['auth','setup-git']));
 assert.equal(JSON.stringify(call.options.env),JSON.stringify({PATH:'/usr/bin',HOME:'/runner',GH_TOKEN:'synthetic-github-token'}));
 for(const options of [{envChange:{HOME:''}},{setupError:true},{childStartupError:true},{envChange:{KATIE_NATIVE_CHECKPOINT_BRANCH:'invalid'}}]){
  const rejected=await preflight(options);assert.ok(rejected.error);assert.equal(rejected.calls.grants,0);
 }
});

test('real GitHub CLI configures its credential helper with the restricted host environment',t=>{
 const probe=spawnSync('gh',['--version'],{encoding:'utf8'});
 if(probe.error){if(process.env.GITHUB_ACTIONS==='true')throw probe.error;t.skip('GitHub CLI unavailable locally; required on hosted runner');return;}
 const taskHome=mkdtempSync(join(tmpdir(),'native-git-setup-'));
 return preflight({envChange:{HOME:taskHome,PATH:process.env.PATH},setupRunner:execFileSync}).then(r=>{
  assert.equal(r.error,undefined);assert.equal(r.calls.grants,1);
  const config=readFileSync(join(taskHome,'.gitconfig'),'utf8');
  assert.match(config,/auth git-credential/);assert.ok(!config.includes('synthetic-github-token'));
 }).finally(()=>rmSync(taskHome,{recursive:true,force:true}));
});

test('saved work that cannot be trusted or restored blocks before the grant, also when its refs are gone',async()=>{
 await refused({recovery:'untrusted'},/missing trusted evidence/);
 await refused({recovery:'unrestorable'},/unsafe restoration destination/);
 await refused({taskChange:{external:{receipt:{outcome:'BLOCKED',run_id:123}}}},/missing trusted evidence/);
});
test('only the database guarantee admits a run; the advisory forecast decides nothing',async()=>{
 for(const forecast of [async()=>({status:'insufficient',shortages:['nativeCalls']}),async()=>{throw Error('forecast unavailable')}]){
  const r=await preflight({forecast});assert.equal(r.error,undefined);assert.equal(r.calls.grants,1);
 }
 for(const options of [{delivery:null},{capacity:async()=>({data:{guaranteed:false,shortages:[]}})},{capacity:async()=>({error:{message:'unavailable'}})},{capacity:async()=>{throw Error('fetch failed')}}])
  assert.equal((await refused(options,/./)).error.nativeStop?.kind??'capacity_not_guaranteed','capacity_not_guaranteed');
});
