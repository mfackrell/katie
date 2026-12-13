import test from 'node:test';
import assert from 'node:assert/strict';
import {NextRequest} from 'next/server.js';
import {modules} from './helpers/load-project-modules.mjs';
import config from '../config/benchmark-715-production-qualification.json' with {type:'json'};

test('actual owner API binds authenticated identity, immutable proposal, origin and fresh checkpoint before commit',async t=>{
 const owner='11111111-1111-4111-8111-111111111111',task='22222222-2222-4222-8222-222222222222',id='a'.repeat(64),checkpoint={checkpointSha:'b'.repeat(40)};
 const oldEnv={...process.env},oldFetch=globalThis.fetch;let user={id:owner,is_anonymous:false},valid=true,stale=false,committed=null,calls=0,evidenceReads=0;
 Object.assign(process.env,{VERCEL_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:config.productionDatabaseUrl,NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',KATIE_OWNER_AUTH_USER_ID:owner});
 globalThis.fetch=async(url,options)=>{assert.equal(url,config.productionDatabaseUrl+'/auth/v1/user');assert.equal(options.headers.Authorization,'Bearer synthetic-session');return Response.json(valid?user:{error:'invalid token'},{status:valid?200:401});};
 t.after(()=>{globalThis.fetch=oldFetch;for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];Object.assign(process.env,oldEnv);});
 const offer={proposal:{version:'lifecycle-owner-proposal-v1'},id,owner_id:owner,task_id:task,snapshot_hash:'c'.repeat(64),checkpoint,expires_at:new Date(Date.now()+3600000).toISOString()};
 const db={from(table){const filters={};const chain={is:()=>chain,limit:()=>chain,returns:async()=>({data:[],error:null}),select:()=>chain,eq:(key,value)=>{filters[key]=value;return chain},maybeSingle:async()=>({error:null,data:table==='benchmark_lifecycle_decisions'?committed:table==='benchmark_lifecycle_proposals'&&filters.id===id&&filters.owner_id===owner&&filters.task_id===task?offer:null})};return chain;},async rpc(name,args){assert.equal(name,'benchmark_lifecycle_decide');assert.deepEqual(JSON.parse(JSON.stringify(args)),{p_owner:owner,p_task:task,p_proposal:id,p_decision:'approved',p_release:'d'.repeat(40)});calls++;committed={decision:'approved',continuation_id:'synthetic-continuation'};return {data:{state:'approved',proposalId:id,continuationId:committed.continuation_id},error:null};}};
 const route=modules({'@/config/benchmark-715-production-qualification.json':config,'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/development':{qualifiedDevelopmentAmendmentRelease:async()=> 'd'.repeat(40),authenticatedLifecycleCheckpoint:async()=>{evidenceReads++;return {snapshot:{ownerId:owner,snapshotHash:stale?'e'.repeat(64):offer.snapshot_hash},checkpoint};}}})('@/app/api/projects/lifecycle-approval/route');
 const request=(body={taskId:task,proposalId:id,decision:'approved'},origin=config.productionUrl)=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval',{method:'POST',headers:{Authorization:'Bearer synthetic-session','Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)});
 valid=false;assert.equal((await route.POST(request())).status,403);valid=true;
 user={...user,id:'33333333-3333-4333-8333-333333333333'};assert.equal((await route.POST(request())).status,403);user.id=owner;
 user.is_anonymous=true;assert.equal((await route.POST(request())).status,403);user.is_anonymous=false;
 assert.equal((await route.POST(request(undefined,'https://untrusted.invalid'))).status,403);
 assert.equal((await route.POST(request({taskId:task,proposalId:id,decision:'approved',additionalTokens:1000000}))).status,400);
 assert.equal((await route.POST(request({taskId:owner,proposalId:id,decision:'approved'}))).status,403);
 assert.equal((await route.POST(request({taskId:task,proposalId:'f'.repeat(64),decision:'approved'}))).status,403);
 stale=true;assert.equal((await route.POST(request())).status,409);stale=false;assert.equal(calls,0);
 offer.expires_at='2020-01-01';assert.equal((await route.POST(request())).status,409);offer.expires_at=new Date(Date.now()+3600000).toISOString();
 assert.equal((await route.POST(request())).status,200);assert.equal(calls,1);assert.equal(evidenceReads,2);
 assert.equal((await route.POST(request())).status,200);assert.equal(calls,1,'idempotent response cannot commit duplicate authority');
 assert.equal((await route.POST(request({taskId:task,proposalId:id,decision:'rejected'}))).status,409);
});

test('owner polling automatically refreshes a changed blocked task and preserves unchanged rejected proposals',async t=>{
 const owner='11111111-1111-4111-8111-111111111111',task='22222222-2222-4222-8222-222222222222';
 const oldEnv={...process.env},oldFetch=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:config.productionDatabaseUrl,NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',KATIE_OWNER_AUTH_USER_ID:owner});
 globalThis.fetch=async()=>Response.json({id:owner,is_anonymous:false});t.after(()=>{globalThis.fetch=oldFetch;for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];Object.assign(process.env,oldEnv);});
 let saved={id:'a'.repeat(64),owner_id:owner,task_id:task,snapshot_hash:'old',expires_at:new Date(Date.now()+3600000).toISOString(),proposal:{id:'a'.repeat(64)}},decision={decision:'approved',continuation_id:'old-continuation'},preparations=0;
 const db={from(table){const filters={};const answer=()=>({error:null,data:table==='benchmark_native_spending_approvals'?[{id:'authority'}]:table==='benchmark_lifecycle_proposals'?[saved]:table==='agent_tasks'?{status:'blocked'}:table==='benchmark_lifecycle_decisions'?(filters.proposal_id===saved.id?decision:null):null});const chain={select:()=>chain,eq:(k,v)=>{filters[k]=v;return chain},order:()=>chain,limit:()=>chain,returns:async()=>answer(),maybeSingle:async()=>answer()};return chain;},rpc:async()=>({error:null,data:{ownerId:owner,snapshotHash:'new'}})};
 const route=modules({'@/config/benchmark-715-production-qualification.json':config,'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/development':{prepareLifecycleOwnerProposal:async()=>{preparations++;saved={...saved,id:'b'.repeat(64),snapshot_hash:'new',proposal:{id:'b'.repeat(64)}};decision=null;return {offer:saved};}}})('@/app/api/projects/lifecycle-approval/route');
 const request=()=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval?taskId='+task,{headers:{Authorization:'Bearer synthetic-session'}});
 let result=await route.GET(request());assert.equal(result.status,200);assert.equal((await result.json()).state,'pending');assert.equal(preparations,1);
 result=await route.GET(request());assert.equal((await result.json()).state,'pending');assert.equal(preparations,1);
 decision={decision:'rejected',continuation_id:null};result=await route.GET(request());assert.equal((await result.json()).state,'rejected');assert.equal(preparations,1);
});

test('original ordinary authority uses authenticated exact proposal decision without fabricating a recovery checkpoint',async t=>{
 const owner='11111111-1111-4111-8111-111111111111',task='22222222-2222-4222-8222-222222222222',id='a'.repeat(64);
 const oldEnv={...process.env},oldFetch=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:config.productionDatabaseUrl,NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',KATIE_OWNER_AUTH_USER_ID:owner});
 globalThis.fetch=async()=>Response.json({id:owner,is_anonymous:false});t.after(()=>{globalThis.fetch=oldFetch;for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];Object.assign(process.env,oldEnv);});
 let committed=null,calls=0;
 const offer={id,owner_id:owner,task_id:task,proposal:{version:'ordinary-native-authorization-v1'},expires_at:new Date(Date.now()+3600000).toISOString()};
 const db={from(table){const filters={};const chain={select:()=>chain,eq:(k,v)=>{filters[k]=v;return chain;},maybeSingle:async()=>({data:table==='benchmark_lifecycle_decisions'?committed:filters.owner_id===owner&&filters.task_id===task&&filters.id===id?offer:null,error:null})};return chain;},rpc:async(name,args)=>{assert.equal(name,'developer_decide_initial');assert.deepEqual(JSON.parse(JSON.stringify(args)),{p_owner:owner,p_task:task,p_proposal:id,p_decision:'approved'});calls++;committed={decision:'approved',developer_approval_id:'synthetic-original-approval'};return {data:committed,error:null};}};
 const route=modules({'@/config/benchmark-715-production-qualification.json':config,'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/development':{authenticatedLifecycleCheckpoint:()=>assert.fail('Initial authority cannot fabricate prior recovery')}})('@/app/api/projects/lifecycle-approval/route');
 const request=()=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval',{method:'POST',headers:{Authorization:'Bearer synthetic-session','Content-Type':'application/json',Origin:config.productionUrl},body:JSON.stringify({taskId:task,proposalId:id,decision:'approved'})});
 assert.equal((await route.POST(request())).status,200);assert.equal(calls,1);
 assert.equal((await route.POST(request())).status,200);assert.equal(calls,1);
});

test('retained owner decision uses exact failed manager binding and reauthenticated evidence, not generic amendment',async t=>{
 const owner='11111111-1111-4111-8111-111111111111',task='22222222-2222-4222-8222-222222222222',project='33333333-3333-4333-8333-333333333333',mission='44444444-4444-4444-8444-444444444444',job='55555555-5555-4555-8555-555555555555',packageId='66666666-6666-4666-8666-666666666666',id='a'.repeat(64);
 const checkpoint={kind:'authenticated-retained-wip-capacity',retainedWip:{checkpointSha:'b'.repeat(40)}};
 const offer={id,owner_id:owner,task_id:task,project_id:project,snapshot_hash:'c'.repeat(64),checkpoint,expires_at:new Date(Date.now()+3600000).toISOString(),proposal:{version:'lifecycle-owner-proposal-v1',evidence:[{packageId}]}};
 const oldEnv={...process.env},oldFetch=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:config.productionDatabaseUrl,NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',KATIE_OWNER_AUTH_USER_ID:owner});
 globalThis.fetch=async()=>Response.json({id:owner,is_anonymous:false});t.after(()=>{globalThis.fetch=oldFetch;for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];Object.assign(process.env,oldEnv);});
 let committed=null,calls=0,reads=0,stale=false,qualified=false,managerAvailable=true;
 const db={from(table){const filters={};const answer=()=>({error:null,data:
  table==='benchmark_native_spending_approvals'?[{id:'authority'}]:
  table==='benchmark_lifecycle_proposals'?(filters.id?filters.id===id&&filters.task_id===task&&filters.owner_id===owner?offer:null:[offer]):
  table==='agent_tasks'?{status:'blocked'}:table==='benchmark_lifecycle_decisions'?committed:
  table==='work_projects'&&filters.id===project?{active_mission_id:mission}:
  table==='mission_assignments'&&filters.mission_id===mission&&filters.status==='failed'&&filters.job_key==='plan'&&managerAvailable?{id:job}:null});
  const chain={select:()=>chain,eq:(k,v)=>{filters[k]=v;return chain;},order:()=>chain,limit:()=>chain,returns:async()=>answer(),maybeSingle:async()=>answer()};return chain;},
  rpc:async(name,args)=>{assert.equal(name,'project_retained_wip_decide');assert.deepEqual(JSON.parse(JSON.stringify(args)),{p_owner:owner,p_task:task,p_job:job,p_package:packageId,p_proposal:id,p_decision:'approved',p_release:'d'.repeat(40),p_checkpoint:checkpoint});calls++;committed={decision:'approved',developer_approval_id:'synthetic-retained-successor'};return {data:committed,error:null};}};
 const route=modules({'@/config/benchmark-715-production-qualification.json':config,'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/development':{
  authenticatedLifecycleCheckpoint:()=>assert.fail('Retained recovery cannot use generic checkpoint'),
  prepareLifecycleOwnerProposal:()=>assert.fail('Saved retained offer cannot be replaced with generic proposal'),
  qualifiedOrdinaryDevelopmentRelease:async()=>qualified?'d'.repeat(40):null,
  authenticatedRetainedNativePackageCapacity:async(...args)=>{assert.deepEqual(args,[owner,task,job,packageId]);reads++;return {lifecycle:{ownerId:owner,snapshotHash:stale?'e'.repeat(64):offer.snapshot_hash},checkpoint};}}})('@/app/api/projects/lifecycle-approval/route');
 const request=(decision='approved')=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval',{method:'POST',headers:{Authorization:'Bearer synthetic-session','Content-Type':'application/json',Origin:config.productionUrl},body:JSON.stringify({taskId:task,proposalId:id,decision})});
 const poll=()=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval?taskId='+task,{headers:{Authorization:'Bearer synthetic-session'}});
 assert.equal((await (await route.GET(poll())).json()).state,'pending');
 stale=true;assert.equal((await (await route.GET(poll())).json()).state,'stale');assert.equal((await route.POST(request())).status,409);stale=false;
 managerAvailable=false;
 const outage=await route.GET(poll());assert.equal(outage.status,409);
 assert.equal((await outage.json()).state,'evidence_required');
 assert.notEqual((await route.POST(request())).status,200);managerAvailable=true;
 assert.equal((await route.POST(request())).status,409);assert.equal(calls,0);qualified=true;
 assert.equal((await route.POST(request())).status,200);assert.equal(calls,1);
 const priorReads=reads;assert.equal((await route.POST(request())).status,200);assert.equal(calls,1);assert.equal(reads,priorReads);
 assert.equal((await route.POST(request('rejected'))).status,409);
});

for(const [runId,kind,mission,job] of [
 ['47674797391','authenticated-clean-baseline','476b0361-25b1-4ae4-9176-19dffaf5bbee','31b84740-d49b-449a-866c-7c1ec19135f3'],
 ['47856811505','authenticated-rejected-checkpoint','b40ee140-3c8b-4a29-8e0c-2b67036b11c6','c3c0c121-b2d3-4895-96c0-ff25a5303175']
])test('commissioned retained run '+runId+' creates only the reconciled offer through authenticated polling',async t=>{
 const owner='11111111-1111-4111-8111-111111111111',task='1801a8de-17d4-4707-a0d8-de22cc98cd0c',project='5af9f23a-4746-475b-a7f4-87f19fb9e20a',packageId='a5a5b658-8170-4a20-a56e-92f8c37c6b9e';
 const checkpoint={kind:'authenticated-retained-wip-capacity',latestFailure:{kind,runId}};
 const offer={id:'a'.repeat(64),owner_id:owner,task_id:task,project_id:project,snapshot_hash:'b'.repeat(64),checkpoint,expires_at:new Date(Date.now()+3600000).toISOString(),proposal:{version:'lifecycle-owner-proposal-v1',evidence:[{packageId}]}};
 const oldEnv={...process.env},oldFetch=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'production',NEXT_PUBLIC_SUPABASE_URL:config.productionDatabaseUrl,NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key',KATIE_OWNER_AUTH_USER_ID:owner});
 let valid=false;globalThis.fetch=async()=>Response.json({id:valid?owner:'other',is_anonymous:false});
 t.after(()=>{globalThis.fetch=oldFetch;for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];Object.assign(process.env,oldEnv);});
 let saved=null,preparations=0,fail=true,decision=null;
 const db={from(table){const answer=()=>({error:null,data:table==='benchmark_native_spending_approvals'?[{id:'authority'}]:table==='benchmark_lifecycle_proposals'?(saved?[saved]:[]):table==='agent_tasks'?{status:'blocked',external:{receipt:{outcome:'BLOCKED',run_id:Number(runId)}}}:table==='work_projects'?{active_mission_id:mission}:table==='mission_assignments'?{id:job}:table==='benchmark_lifecycle_decisions'?decision:null});
 const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,returns:async()=>answer(),maybeSingle:async()=>answer()};return chain;},
 rpc:async()=>assert.fail('Retained polling must not invoke generic snapshot or decision')};
 const route=modules({'@/config/benchmark-715-production-qualification.json':config,'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/development':{
 prepareLifecycleOwnerProposal:()=>assert.fail('Retained polling cannot create generic offer'),
 prepareRetainedNativeOwnerProposal:async(...args)=>{assert.deepEqual(args,[owner,task]);preparations++;if(fail)throw Error('Changed reconciled position');saved=offer;return {offer};},
 authenticatedRetainedNativePackageCapacity:async(...args)=>{assert.equal(kind,'authenticated-clean-baseline');assert.deepEqual(args,[owner,task,job,packageId]);return {lifecycle:{ownerId:owner,snapshotHash:offer.snapshot_hash},checkpoint};},
 authenticatedRejectedRetainedNativePackageInspection:async(...args)=>{assert.equal(kind,'authenticated-rejected-checkpoint');assert.deepEqual(args,[owner,task,job,packageId]);return {lifecycle:{ownerId:owner,snapshotHash:offer.snapshot_hash},checkpoint};}}})('@/app/api/projects/lifecycle-approval/route');
 const poll=()=>new NextRequest(config.productionUrl+'/api/projects/lifecycle-approval?taskId='+task+'&refresh=true',{headers:{Authorization:'Bearer synthetic-session'}});
 assert.equal((await route.GET(poll())).status,401);assert.equal(preparations,0);
 valid=true;assert.equal((await route.GET(poll())).status,409);assert.equal(saved,null);assert.equal(preparations,1);
 fail=false;assert.equal((await (await route.GET(poll())).json()).state,'pending');assert.equal(preparations,2);
 assert.equal((await (await route.GET(poll())).json()).state,'pending');assert.equal(preparations,2);
 decision={decision:'rejected'};assert.equal((await (await route.GET(poll())).json()).state,'rejected');assert.equal(preparations,2);
});
