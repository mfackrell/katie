import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';
function zipJSON(name,body){
 const file=Buffer.from(name),content=Buffer.from(JSON.stringify(body)),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt32LE(content.length,18);local.writeUInt32LE(content.length,22);local.writeUInt16LE(file.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt32LE(content.length,20);central.writeUInt32LE(content.length,24);central.writeUInt16LE(file.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+file.length,12);end.writeUInt32LE(local.length+file.length+content.length,16);
 return Buffer.concat([local,file,content,central,file,end]);
}
function fixture(providerControlled=false){
 const historical=JSON.parse(readFileSync('tests/fixtures/take-eleven-specification-696.json','utf8'));
 const plan=JSON.parse(historical.jobs.find(j=>j.role==='revise').result.text);
 const p={id:randomUUID(),status:'running',phase:'development',approved_hash:'b'.repeat(64),approval_hash:'b'.repeat(64)};
 const config={name:'Developer',instructions:'Implement only the approved original requirements.',research:false,attachments:false,development:true,reviewMode:'always',maxActiveTasks:1,maxInputChars:16000};
 const agent={id:randomUUID(),version:1,config},mission={id:randomUUID(),project_id:p.id,project_kind:'development',repository_id:randomUUID(),objective:historical.project.objective,status:'running',team:[agent]},lease=randomUUID();
 const job={id:randomUUID(),mission_id:mission.id,job_key:'implement',role:'development',agent_id:agent.id,status:'running',lease,payload:{approved:true},dependencies:[],instruction:'Implement the saved scope.',attempts:2};
 const task={id:job.id,agent_id:agent.id,actor_id:randomUUID(),chat_id:randomUUID(),snapshot:config,definition_version:1,kind:'development',input:'Implement the original approved Take Eleven scope.',initial_input:'Implement the original approved Take Eleven scope.',repository_id:mission.repository_id,repository_full_name:providerControlled?'mfackrell/katie':'owner/repo',request_id:'fixture:'+job.id,status:'dispatching',external:{},details:null};
 const {digest}=modules()('@/lib/projects/contract');
 const c={version:1,...(providerControlled?{organizationVersion:1}:{}),projectId:p.id,baseSha:'a'.repeat(40),baselineSha:'a'.repeat(40),allowedPaths:plan.allowedPaths,contractHash:digest(plan.finalContract),contract:plan.finalContract,scopeHash:p.approved_hash};
 let writes=0,claims=0,failPreflight=false,loseAck=false,stale=false,receiptReady=false;
 const events=[],commits=[];let issue=null;
 const receipt={version:1,repository:'owner/repo',run_id:99,issue_number:7,pr_url:'https://github.com/owner/repo/pull/8',outcome:'READY',checks:{build:'success',test:'true',review:'pass',repair:'skipped',retest:'',final_review:''},tested_head_sha:'c'.repeat(40),reviewed_head_sha:'c'.repeat(40),projectAcceptance:{version:1,projectId:p.id,contractHash:c.contractHash,headSha:'c'.repeat(40),passed:true,checks:c.contract.scenarios.map(s=>({name:s.name,passed:true,detail:'Controlled observed original acceptance state'}))}};
 const rpc=async(name,args)=>{
  events.push(name);
  if(name==='save_project_development_dispatch'){
   if(stale||args.p_lease!==lease)return false;
   Object.assign(task,{status:args.p_status,details:args.p_detail,external:args.p_external});return structuredClone(task);
  }
  if(name==='claim_project_dispatch'){
   claims++;if(stale||args.p_lease!==lease||task.external.attempted)return false;
   task.external={...task.external,attempted:true,projectId:p.id,dispatchStartedAt:new Date().toISOString()};return true;
  }
  if(name==='mission_development_task')return structuredClone(task);
  if(name==='claim_mission_work'){if(job.status!=='waiting_external')return null;job.status='running';return {mission:structuredClone(mission),job:structuredClone(job)};}
  if(name==='commit_mission_work'){assert.equal(args.p_lease,lease);commits.push(args);job.status=args.p_status;return true;}
  return false;
 };
 const db={from:table=>{
  if(providerControlled)assert.ok(['project_provider_execution','repo_sync_runs'].includes(table),'Unexpected legacy accounting lookup: '+table);
  const q={select(){return q;},eq(){return q;},order(){return q;},limit(){return q;},returns(){return q;},maybeSingle:async()=>({data:table==='benchmark_full_project_bindings'?null:table==='project_provider_execution'?{deadline:new Date(Date.now()+60000).toISOString()}:{repository_full_name:task.repository_full_name},error:null}),then:resolve=>Promise.resolve({data:[],error:null}).then(resolve)};return q;}};
 class GitHub{
  users={getAuthenticated:async()=>{if(failPreflight){const error=Error('503 temporary GitHub failure');error.status=503;throw error;}return{data:{type:'User',login:providerControlled?'mfackrell':'owner'}};}};
  repos={
   get:async()=>({data:{owner:{type:'User',login:providerControlled?'mfackrell':'owner'}}}),
   getCommit:async()=>({data:{sha:process.env.VERCEL_GIT_COMMIT_SHA}}),
   getContent:async()=>({data:{type:'file',content:Buffer.from('readOrdinaryNativeAuthority').toString('base64')}}),
  };
  issues={create:async args=>{writes++;issue={number:7,html_url:'https://github.com/owner/repo/issues/7',title:args.title,body:args.body,user:{login:'owner'}};if(loseAck)throw Error('Acknowledgment lost after acceptance');return{data:issue};},listForRepo:async()=>({data:issue?[issue]:[]})};
  actions={getWorkflow:async()=>({data:{path:'.github/workflows/autonomous-development.yml',state:'active'}}),listWorkflowRuns:async()=>({data:{workflow_runs:receiptReady?[{id:99,status:'completed',conclusion:'success',event:'issues',repository:{full_name:'owner/repo'},head_repository:{full_name:'owner/repo'},head_branch:'main',path:'.github/workflows/autonomous-development.yml',html_url:'https://github.com/owner/repo/actions/runs/99'}]:[]}}),listWorkflowRunArtifacts:async()=>({data:{artifacts:[{id:10,name:'agent-completion',expired:false,size_in_bytes:1000}]}}),downloadArtifact:async()=>({data:zipJSON('agent-result.json',receipt)})};
 }
 const overrides={'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/store':{agentRpc:rpc,readTask:async()=>structuredClone(task)},'@/lib/projects/store':{getDevelopmentProjectContext:async()=>c,acceptanceBinding:x=>({projectId:x.projectId,contractHash:x.contractHash,scenarioNames:x.contract.scenarios.map(s=>s.name)}),projectRuns:async()=>[],projectRpc:async(name)=>{
  if(name==='project_dispatch_recovery_candidates'){if(job.status==='failed'){job.status='waiting_external';p.status='running';mission.status='running';task.status=task.external.attempted?'dispatching':task.status;events.push('atomic-recovery-existing-task');}return [];}
  if(name==='claim_work_project')return null;return false;
 }},'@/lib/providers':{getAvailableProviders:()=>[{name:'openai'}]},'@/lib/router/master-router':{chooseProvider:async prompt=>({provider:{name:'openai'},modelId:prompt.includes('implementation')?'gpt-5.3-codex':'gpt-5.4',fallbackChain:[]})},'@/lib/missions/store':{rpc,readMission:async()=>({mission,jobs:[job]})},'@/lib/missions/inspection':{workflowInspection:async()=>null,readOnlyRepositoryObjective:()=>false},'@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},'@/lib/projects/recovery-budget':{announceBlockedRecoveryResources:async()=>{}}};
 const load=modules(overrides),development=load('@/lib/agents/development');
 return {task,p,mission,job,c,lease,events,commits,development,overrides,get writes(){return writes;},get claims(){return claims;},set preflightFailure(v){failPreflight=v;},set lostAck(v){loseAck=v;},set stale(v){stale=v;},set ready(v){receiptReady=v;}};
}
async function withToken(work){const old=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='offline-fixture-only';try{await work();}finally{if(old===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=old;}}
test('transient unsent preflight does not consume POST approval and the same task can continue',()=>withToken(async()=>{
 const f=fixture();f.preflightFailure=true;
 const blocked=await f.development.dispatchDevelopment(f.task,f.c,f.lease);
 assert.equal(blocked.status,'blocked');assert.equal(blocked.external.attempted,undefined);assert.equal(blocked.external.dispatchFailure.kind,'transient');assert.equal(f.claims,0);assert.equal(f.writes,0);
 f.preflightFailure=false;f.task.status='dispatching';
 await f.development.dispatchDevelopment(f.task,f.c,f.lease);
 assert.equal(f.task.status,'submitted');assert.equal(f.writes,1);assert.equal(f.task.id,f.job.id);
}));
test('concurrent dispatches and a later duplicate produce exactly one issue',()=>withToken(async()=>{
 const f=fixture();await Promise.all([f.development.dispatchDevelopment(structuredClone(f.task),f.c,f.lease),f.development.dispatchDevelopment(structuredClone(f.task),f.c,f.lease)]);
 await f.development.dispatchDevelopment({...f.task,status:'dispatching'},f.c,f.lease);
 assert.equal(f.writes,1);assert.equal(f.task.external.issueNumber,7);
}));
test('lost acknowledgment reconciles the exact marker and never resubmits the issue',()=>withToken(async()=>{
 const f=fixture();f.lostAck=true;await f.development.dispatchDevelopment(f.task,f.c,f.lease);
 assert.equal(f.task.status,'dispatching');assert.equal(f.writes,1);
 await f.development.reconcileDevelopment(f.task,{projectId:f.c.projectId,contractHash:f.c.contractHash,scenarioNames:f.c.contract.scenarios.map(s=>s.name)},f.lease);
 assert.equal(f.task.status,'submitted');assert.equal(f.task.external.issueNumber,7);assert.equal(f.writes,1);
}));
test('stale worker cannot persist a later dispatch observation',()=>withToken(async()=>{
 const f=fixture();f.preflightFailure=true;f.stale=true;
 await assert.rejects(f.development.dispatchDevelopment(f.task,f.c,f.lease),/lease is stale/);
 assert.equal(f.task.status,'dispatching');assert.equal(f.writes,0);
}));
test('unreconciled legacy acceptance persists an explicit blocker with no resubmission',()=>withToken(async()=>{
 const f=fixture();f.task.external={attempted:true,projectId:f.p.id};
 await f.development.reconcileDevelopment(f.task,undefined,f.lease);
 assert.equal(f.task.status,'blocked');assert.match(f.task.details,/exact accepted issue identity/);assert.equal(f.writes,0);assert.equal(f.task.external.attempted,true);
}));
test('a dispatch the native dispatcher claimed is never failed for good when no marked issue is found',()=>withToken(async()=>{
 const claimedAt=new Date(Date.now()-6*60*60*1000).toISOString();
 for(const status of ['dispatching','submitted']){
  const f=fixture();f.task.status=status;
  f.task.external={attempted:true,projectId:f.p.id,dispatchStartedAt:claimedAt,developerApprovalId:randomUUID(),developerDispatchSince:claimedAt,developerReleaseSha:'d'.repeat(40),lifecycleProposalId:randomUUID()};
  const saved=await f.development.reconcileDevelopment(f.task,undefined,f.lease);
  assert.equal(saved.status,'dispatching',status);assert.equal(f.task.status,'dispatching');
  assert.equal(f.task.external.dispatchFailure,undefined,'no permanent failure is written');
  assert.match(f.task.details,/Acceptance remains uncertain/);
  assert.doesNotMatch(f.task.details,/resubmission is disabled|not authorized/,'the claimed dispatch is recovered by the lost-dispatch check');
  assert.equal(f.task.external.developerDispatchSince,claimedAt);assert.equal(f.writes,0,'nothing is submitted here');
 }
 // A task that was not claimed by the native dispatcher keeps its rule, however old its dispatch is.
 const legacy=fixture();legacy.task.external={attempted:true,projectId:legacy.p.id,dispatchStartedAt:claimedAt};
 await legacy.development.reconcileDevelopment(legacy.task,undefined,legacy.lease);
 assert.equal(legacy.task.status,'blocked');assert.equal(legacy.task.external.dispatchFailure.kind,'permanent');
 const recent=fixture();recent.task.external={attempted:true,projectId:recent.p.id,dispatchStartedAt:new Date().toISOString()};
 await recent.development.reconcileDevelopment(recent.task,undefined,recent.lease);
 assert.equal(recent.task.status,'dispatching');assert.match(recent.task.details,/automatic resubmission is disabled/);assert.equal(recent.task.external.dispatchFailure,undefined);
}));
test('existing project and mission workers automatically reconcile a stranded authorized task and advance it',()=>withToken(async()=>{
 const f=fixture();f.lostAck=true;await f.development.dispatchDevelopment(f.task,f.c,f.lease);
 f.job.status='failed';f.p.status='blocked';f.mission.status='blocked';f.ready=true;
 const actual=modules(f.overrides)('@/lib/agents/development');
 const load=modules({...f.overrides,'@/lib/agents/development':{...actual,developmentEvidence:async()=>({testedHeadSha:'c'.repeat(40),reviewedHeadSha:'c'.repeat(40),note:'Controlled verified checkpoint'})}});
 await load('@/lib/projects/worker').runProjectBatch();
 const result=await load('@/lib/missions/worker').runMissionBatch(async()=>assert.fail('No regeneration or paid inference is needed'));
 assert.equal(result.claimed,1);assert.equal(f.job.status,'completed');assert.equal(f.commits.at(-1).p_status,'completed');
 assert.equal(f.task.external.receipt.outcome,'READY');assert.equal(f.writes,1);assert.equal(f.events.filter(n=>n==='atomic-recovery-existing-task').length,1);
 assert.equal(f.commits.at(-1).p_result.verification.testedHeadSha,'c'.repeat(40));
}));
test('in a covered project, a failed look at an accepted coding run is no failed attempt: the assignment waits for that run again',async()=>{
 // The assignment has used both its attempts. Its coding run was accepted and goes on; only the look at it fails.
 const look=async({status='submitted',error=Error('Unable to read the workflow run'),unread=false,covered=true,role='development'}={})=>{
  const f=fixture();f.task.status=status;f.task.external={attempted:true,issueNumber:7,projectId:f.p.id};f.job.status='waiting_external';f.job.role=role;
  let reads=0;const store=f.overrides['@/lib/missions/store'];
  const load=modules({...f.overrides,'@/lib/agents/development':{...f.development,reconcileDevelopment:async()=>{throw error;}},
   '@/lib/missions/store':{...store,rpc:async(name,args)=>{if(name==='mission_development_task'&&++reads>1&&unread)throw Error('Database unavailable');
    if(name==='project_usage_metered'){if(covered instanceof Error)throw covered;return covered&&args.p_project===f.p.id;}return store.rpc(name,args);}}});
  const result=await load('@/lib/missions/worker').runMissionBatch(async()=>{if(role!=='development')throw error;assert.fail('No model is called');});
  const commit=f.commits.at(-1);if(role!=='development')assert.ok(!f.events.includes('mission_development_task'),'another role has no coding task');return {outcome:result.outcomes[0].value?.status??result.outcomes[0].status,status:commit.p_status,mission:commit.p_mission_status,detail:commit.p_result.detail,again:f.job.status};
 };
 assert.deepEqual(await look(),{outcome:'waiting',status:'waiting_external',mission:null,detail:'Unable to read the workflow run',again:'waiting_external'});
 // A dispatch that was not accepted yet keeps its rule, and so does a task whose state cannot be read. So does every project
 // that is not covered, a project whose cover cannot be read, and every other assignment.
 for(const change of [{status:'dispatching'},{unread:true},{covered:false},{covered:Error('Database unavailable')},{role:'research'}])assert.deepEqual(await look(change),{outcome:'blocked',status:'failed',mission:'blocked',detail:'Unable to read the workflow run',again:'failed'},JSON.stringify(change));
});

test('provider-controlled dispatch never reads the legacy benchmark accounting tables',()=>withToken(async()=>{
 const env={
  KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:'d'.repeat(40),
  KATIE_NATIVE_HANDOFF_HMAC_KEY:'test-only-signing-key'.repeat(2),SUPABASE_SERVICE_ROLE_KEY:'test-only-service-key',
 };
 const old=Object.fromEntries(Object.keys(env).map(name=>[name,process.env[name]]));
 try{
  Object.assign(process.env,env);
  const f=fixture(true);
  const result=await f.development.dispatchDevelopment(f.task,f.c,f.lease);
  assert.equal(result.status,'submitted');
  assert.equal(result.external.providerExecutionRelease,env.VERCEL_GIT_COMMIT_SHA);
  assert.equal(f.writes,1);
  assert.deepEqual(f.events,['claim_project_dispatch','save_project_development_dispatch']);
 }finally{
  for(const [name,value] of Object.entries(old))if(value===undefined)delete process.env[name];else process.env[name]=value;
 }
}));
