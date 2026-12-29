import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
test('executive selection requires verified fresh OpenAI or Anthropic reasoning; no guessed fallback',()=>{
 const {eligibleExecutiveModel}=modules()('@/lib/projects/organization');
 const now=Date.now(),m={provider_name:'openai',model_id:'synthetic-premier',is_active:true,reasoning_tier:'high',capability_status:'verified',pricing_status:'verified',routing_eligibility:'verified',capability_verified_at:new Date(now-1000).toISOString(),pricing_verified_at:new Date(now-1000).toISOString()};
 assert.equal(eligibleExecutiveModel(m,now),true);assert.equal(eligibleExecutiveModel({...m,provider_name:'anthropic'},now),true);
 for(const patch of [{provider_name:'other'},{is_active:false},{reasoning_tier:'medium'},{capability_status:'heuristic'},{pricing_status:'estimated'},{routing_eligibility:'restricted'},{capability_verified_at:null},{pricing_verified_at:new Date(now-86400001).toISOString()},{capability_verified_at:new Date(now+1000).toISOString()}])assert.equal(eligibleExecutiveModel({...m,...patch},now),false);
});
test('management worker dispatches only durable management decisions; never technical execution',async()=>{
 const id=randomUUID(),agent=randomUUID(),project=randomUUID(),calls=[];
 const rows={project_organization_nodes:[{id,agent_id:agent,kind:'project_director'}],project_organization_exceptions:[],project_organization_assignments:[],project_organization_scope_grants:[],project_organization_plans:[{purpose:'Original project purpose',direction:'Delegated outcomes'}],project_organization_dependencies:[],work_projects:{objective:'Original project',team:[],phase:'research'}};
 const db={from(table){const q={select(){return q;},eq(){return q;},in(){return q;},single(){return q;},then(ok){return Promise.resolve({data:rows[table]??[],error:null}).then(ok);}};return q;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{calls.push({name,args});return true;},readMission:async()=>{throw Error('Technical mission dispatch reached');}}});
 const claim={mission:{id:randomUUID(),project_id:project,project_kind:'management'},job:{id:randomUUID(),agent_id:agent,lease:randomUUID(),payload:{organizationNodeId:id}}};
 let invoked=0;
 await load('@/lib/missions/worker').executeClaim(claim,async(c,instruction,input,tools)=>{invoked++;assert.equal(tools,'none');assert.match(instruction,/Never write code/);assert.doesNotMatch(instruction,/at least three|maxDepth|maxChildren/);assert.equal(JSON.parse(input).plans[0].purpose,'Original project purpose');assert.equal(JSON.parse(input).project.objective,'Original project');return{text:'[{"action":"ready"}]',model:'synthetic-premier'};});
 assert.equal(invoked,1);assert.deepEqual(calls.map(c=>c.name),['project_usage_metered','project_org_decide']);assert.equal(calls[1].args.p_lease,claim.job.lease);
});
test('technical work uses a separate subordinate completion receipt, never project closure',async()=>{
 const calls=[],claim={mission:{project_kind:'organization_work',objective:'Design the interface'},job:{id:randomUUID(),lease:randomUUID(),instruction:'Produce the interface contract',payload:{capability:'analysis'}}};
 const load=modules({'@/lib/missions/store':{rpc:async(name,args)=>{calls.push({name,args});return true;}}});
 await load('@/lib/missions/worker').executeClaim(claim,async()=>({text:'Interface contract artifact',model:'synthetic-worker'}));
 assert.equal(calls.length,1);assert.equal(calls[0].name,'project_org_finish_work');assert.equal(calls[0].args.p_result.text,'Interface contract artifact');
 await assert.rejects(load('@/lib/missions/worker').executeClaim({...claim,job:{...claim.job,payload:{capability:'development'}}}),/Unapproved/);
});
// A database without any row for the reads of one query.
const empty=()=>{const q={maybeSingle:async()=>({data:null,error:null}),returns:async()=>({data:[],error:null})};for(const step of ['select','eq','is','gt','order','limit'])q[step]=()=>q;return q;};
test('managed coding derives native authority from its project envelope without another owner action',async()=>{
 const task={id:randomUUID(),status:'dispatching',external:{},input:'Approved component',snapshot:{instructions:'Implement approved component'},repository_full_name:'mfackrell/katie'},lease=randomUUID();
 const calls=[];let allowed=true;
 const db={from:empty,rpc:async(name,args)=>{calls.push({name,args});return{data:allowed,error:null};}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/store':{agentRpc:async(name,args)=>{assert.equal(name,'save_project_development_dispatch');return{...task,status:args.p_status,details:args.p_detail};}}});
 const dispatch=load('@/lib/agents/development').dispatchDevelopment;
 const result=await dispatch(task,{projectId:randomUUID(),organizationVersion:1},lease);
 assert.equal(result.status,'dispatching');assert.match(result.details,/original owner envelope/);
 assert.equal(calls[0].name,'project_org_prepare_native');assert.equal(calls[0].args.p_lease,lease);
 allowed=false;
 assert.equal((await dispatch(task,{projectId:randomUUID(),organizationVersion:1},lease)).status,'blocked');
});
test('a preparation that fails is made again while the task is young; afterwards its manager decides',async()=>{
 const {preparationRetrySeconds}=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
 const task=age=>({id:randomUUID(),status:'dispatching',external:{},input:'Approved component',snapshot:{instructions:'Implement approved component'},repository_full_name:'mfackrell/katie',
  ...(age===undefined?{}:{created_at:new Date(Date.now()-age*1000).toISOString()})}),lease=randomUUID();
 let answer;const prepared=[];
 const db={from:empty,rpc:async(name,args)=>{prepared.push({name,args});return answer;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/store':{agentRpc:async(name,args)=>{assert.equal(name,'save_project_development_dispatch');assert.equal(args.p_lease,lease);
  return{...args,status:args.p_status,details:args.p_detail,external:args.p_external};}}});
 const dispatch=current=>load('@/lib/agents/development').dispatchDevelopment(current,{projectId:randomUUID(),organizationVersion:1},lease);
 const timeout={data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}},refused={data:null,error:{code:'P0001',message:'Verified native pricing required for original authority proposal'}};
 for(const failure of [timeout,refused]){
  answer=failure;
  for(const age of [0,preparationRetrySeconds-60]){
   const waits=await dispatch(task(age));
   // The task keeps its state, so its worker's next poll prepares it again; the reason is logged, not shown.
   assert.equal(waits.status,'dispatching');assert.match(waits.details,/prepared again automatically/);assert.deepEqual(waits.external,{});
   assert.doesNotMatch(waits.details,/pricing|timeout/i);
  }
  // Beyond the bound, or when the task's age cannot be read, the responsible manager is asked as before.
  for(const age of [preparationRetrySeconds+60,undefined])assert.equal((await dispatch(task(age))).status,'blocked');
 }
 // What the database decided for the manager is not repeated, however young the task is.
 answer={data:false,error:null};assert.match((await dispatch(task(0))).details,/responsible manager must resolve/);
 answer={data:true,error:null};assert.match((await dispatch(task(0))).details,/original owner envelope/);
 assert.ok(prepared.every(call=>call.name==='project_org_prepare_native'&&call.args.p_lease===lease));
});
test('a first plan that cannot be made stops its task with the recorded reason in a covered project',async()=>{
 const {impedimentText}=modules()('@/lib/projects/delivery-impediments');
 const projectId=randomUUID(),owner=randomUUID(),lease=randomUUID(),id=randomUUID(),at=seconds=>new Date(Date.now()-seconds*1000).toISOString();
 const first=at(1200),root={owner_id:owner,created_at:first,previous_developer_approval_id:null},failed=(seconds,data={})=>({id:randomUUID(),created_at:at(seconds),data:{taskId:id,reason:'checkpoint_authentication_failed',detail:{message:'Not Found'},...data}});
 // approval: the newest one of the task. note: the newest recorded impediment. covered: the standing authorization. null means unreadable.
 const dispatch=async({approval=root,note,covered=true,external={}})=>{
  const asked=[],unread={data:null,error:{message:'unavailable'}};
  const db={from(table){const calls=[],q={maybeSingle:async()=>{asked.push([table,calls]);return table!=='benchmark_native_spending_approvals'?{data:null,error:null}:approval===null?unread:{data:approval||null,error:null};},
    returns:async()=>{asked.push([table,calls]);return note===null?unread:{data:note?[note]:[],error:null};}};
    for(const step of ['select','eq','is','gt','order','limit'])q[step]=(...args)=>{calls.push([step,...args]);return q;};return q;},
   rpc:async(name,args)=>{if(name==='project_org_prepare_native')return {data:true,error:null};assert.equal(name,'developer_standing_authorization');assert.deepEqual(args,{p_owner:owner,p_project:projectId});
    return covered===null?unread:{data:covered?randomUUID():null,error:null};}};
  const task={id,status:'dispatching',details:'what the last look said',external,input:'Approved component',snapshot:{instructions:'Implement approved component'},repository_full_name:'mfackrell/katie',created_at:first};
  const saved=await modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/store':{agentRpc:async(name,args)=>({...args,status:args.p_status,details:args.p_detail,external:args.p_external})}})('@/lib/agents/development')
   .dispatchDevelopment(task,{projectId,organizationVersion:1},lease);
  assert.deepEqual(saved.external,external,'the saved state is not changed');
  return {result:[saved.status,saved.details],asked};
 };
 const reason=impedimentText('checkpoint_authentication_failed',{message:'Not Found'}),waits=['dispatching','Native task authority derived from the original owner envelope and management delegation. Awaiting trusted dispatch.'];
 const quiet=await dispatch({});
 assert.deepEqual(quiet.result,waits,'nothing is recorded');
 assert.deepEqual(quiet.asked.slice(-2),[['benchmark_native_spending_approvals',[['select','owner_id,created_at,previous_developer_approval_id'],['eq','task_id',id],['is','trial_id',null],['order','created_at',{ascending:false}],['limit',1]]],
  ['project_events',[['select','id,data,created_at'],['eq','project_id',projectId],['eq','event','lifecycle_proposal_impediment'],['eq','data->>taskId',id],['order','created_at',{ascending:false}],['limit',1]]]]);
 // Like after a coding run: the upkeep goes on trying a stopped task, and the database says when its manager decides.
 assert.deepEqual((await dispatch({note:failed(60)})).result,['blocked',reason]);
 for(const other of [{reason:'release_unqualified',detail:null},{reason:'plan_price_above_platform_maximum',detail:{role:'native'},handOver:true}])
  assert.deepEqual((await dispatch({note:failed(60,other)})).result,['blocked',impedimentText(other.reason,other.detail)]);
 // Without the standing authorization the owner decides: the task waits and says why.
 assert.deepEqual((await dispatch({note:failed(60),covered:false})).result,['dispatching',reason]);
 // Without an answer nothing changes, not even the text.
 for(const unread of [{note:failed(60),covered:null},{note:null},{note:failed(60),approval:null}])assert.deepEqual((await dispatch(unread)).result,['dispatching','what the last look said'],JSON.stringify(unread));
 // What was recorded before the approval, a decided plan, a run and a task without an approval are no such case.
 for(const other of [{note:failed(1300)},{approval:{...root,previous_developer_approval_id:randomUUID()}},{approval:false}])assert.deepEqual((await dispatch({note:failed(60),...other})).result,waits,JSON.stringify(other));
 for(const external of [{developerApprovalId:randomUUID()},{receipt:{run_id:5}}]){const {result,asked}=await dispatch({note:failed(60),external});assert.deepEqual(result,waits);assert.ok(!asked.some(([table])=>table==='project_events'));}
});
test('a failed repetition of the preparation never takes a decided plan from its task',async()=>{
 const {preparationRetrySeconds}=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
 const id=randomUUID(),approvalId=randomUUID(),lease=randomUUID(),live={deadline:new Date(Date.now()+3600_000).toISOString(),consumed_at:null,revoked_at:null};
 const dispatch=async(answer,external={developerApprovalId:approvalId,lifecycleProposalId:'proposal'},prepared={data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}})=>{
  const asked=[];
  const db={from(table){const where={};const q={select(){return q;},eq(column,value){where[column]=value;return q;},
    maybeSingle:async()=>{if(table!=='benchmark_native_spending_approvals')return{data:null,error:null};asked.push(where);return answer;}};return q;},rpc:async()=>prepared};
  const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/agents/store':{agentRpc:async(name,args)=>({...args,status:args.p_status,details:args.p_detail,external:args.p_external})}});
  // Far beyond the bound that ends the preparation of a task without a decided plan.
  const task={id,status:'dispatching',external,input:'Approved component',snapshot:{instructions:'Implement approved component'},repository_full_name:'mfackrell/katie',
   created_at:new Date(Date.now()-10*preparationRetrySeconds*1000).toISOString()};
  const {status,external:saved}=await load('@/lib/agents/development').dispatchDevelopment(task,{projectId:randomUUID(),organizationVersion:1},lease);
  assert.deepEqual(saved,external,'the saved state is not changed');
  return {status,asked};
 };
 const kept=await dispatch({data:live,error:null});
 assert.equal(kept.status,'dispatching');assert.deepEqual(kept.asked,[{id:approvalId,task_id:id}],'the approval the task names, of this task');
 assert.equal((await dispatch({data:null,error:{message:'unavailable'}})).status,'dispatching','an unread approval is no reason to end the task');
 for(const [why,row] of Object.entries({lapsed:{...live,deadline:new Date(Date.now()-1000).toISOString()},granted:{...live,consumed_at:live.deadline},revoked:{...live,revoked_at:live.deadline},missing:null}))
  assert.equal((await dispatch({data:row,error:null})).status,'blocked',why);
 // A task that names no approval, or whose approval was claimed, waits for no dispatch claim; nothing is asked.
 for(const external of [{},{developerApprovalId:approvalId,developerDispatchSince:live.deadline}]){
  const other=await dispatch({data:live,error:null},external);
  assert.equal(other.status,'blocked');assert.deepEqual(other.asked,[]);
 }
 // What the database decided for the manager still goes to the manager.
 assert.equal((await dispatch({data:live,error:null},undefined,{data:false,error:null})).status,'blocked');
});
test('original envelope requires authenticated explicit autonomous-execution consent',async()=>{
 let authenticated=false;const calls=[];
 const load=modules({'@/lib/projects/owner-authorization':{verifiedProjectOwnerSession:async()=>authenticated},'@/lib/missions/store':{rpc:async(name,args)=>{calls.push({name,args});return true;}}});
 const route=load('@/app/api/projects/organization/route');
 const body={projectId:randomUUID(),objectiveHash:'a'.repeat(64),ceilingMicrousd:2000000,perCallMicrousd:500000,autonomousExecution:true,
  terms:{objective:'Owner objective',clarifications:'',repositoryId:null,repository:null,deadline:'2099-01-01T00:00:00Z',limits:{codingJobs:2,missions:12,modelTokens:200000}}};
 const request=value=>new Request('https://synthetic.test/api/projects/organization',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
 assert.equal((await route.POST(request(body))).status,403);assert.equal(calls.length,0);
 authenticated=true;assert.equal((await route.POST(request({...body,autonomousExecution:false}))).status,400);assert.equal(calls.length,0);
 assert.equal((await route.POST(request(body))).status,200);assert.equal(calls[0].name,'project_org_authorize');assert.equal(calls[0].args.p_autonomous,true);
});

test('the Project Director appoints and directs workers only',()=>{
 const {assertManagementCommands,MANAGEMENT_INSTRUCTION}=modules()('@/lib/projects/organization');
 const root={id:'root',kind:'project_director'},nodes=[root,{id:'worker',parent_id:root.id},{id:'elsewhere',parent_id:'another'}];
 assertManagementCommands(root,nodes,[{action:'appoint',kind:'worker',managementLevel:'worker'},{action:'appoint',kind:'worker'},{action:'assign',nodeId:'worker'}]);
 for(const appointment of [{},{kind:'manager'},{kind:'project_director'},{kind:'manager',managementLevel:'functional_director'},{kind:'manager',managementLevel:'supervisor'},{kind:'worker',managementLevel:'functional_director'}])
  assert.throws(()=>assertManagementCommands(root,nodes,[{action:'appoint',...appointment}]),error=>error.evidence.code==='invalid_appointment');
 for(const action of ['assign','certify','reject','grant_scope','amend_delegation','dependency'])assert.throws(()=>assertManagementCommands(root,nodes,[{action,nodeId:'elsewhere',dependsOn:'worker'}]),/immediate reporting authority/);
 for(const action of ['submit_component','replace_leader','reorganize'])assert.throws(()=>assertManagementCommands(root,nodes,[{action,nodeId:'worker'}]),/Unknown management command/);
 assert.doesNotMatch(MANAGEMENT_INSTRUCTION,/functional director|supervisor|submit_component|replace_leader|reorganiz/i);
});

test('coding packages require immediate management authority at dispatch',()=>{
 const {assertManagementCommands}=modules()('@/lib/projects/organization');
 const root={id:'root',kind:'project_director'},manager={id:'manager',kind:'manager'};
 const nodes=[root,{...manager,parent_id:root.id},{id:'coder',parent_id:manager.id},{id:'writer',parent_id:manager.id},{id:'reviewer',parent_id:manager.id}];
 const command={action:'commission_package',workerId:'coder',writerId:'writer',reviewerId:'reviewer'};
 assertManagementCommands(manager,nodes,[command]);
 assert.throws(()=>assertManagementCommands(root,nodes,[command]),/immediate reporting/);
 assertManagementCommands(root,nodes.map(n=>n.parent_id===manager.id?{...n,parent_id:root.id}:n),[command]);
 for(const action of ['evaluate_package','repair_package'])assertManagementCommands(root,nodes,[{action,packageId:'owned-package'}]);
 assert.throws(()=>assertManagementCommands(manager,nodes,[{...command,workerId:'foreign'}]),/immediate reporting/);
});


test('native host authenticates package paths and predecessor before granting execution',async()=>{
 const host=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const start=host.indexOf('if(project.organization_version===1){'),end=host.indexOf('// Decode transport and reference exact duplicates',start);
 assert.ok(start>0&&end>start);
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('project','task','readOne','wipContext','denied',host.slice(start,end));
 const binding={projectId:'project',baseSha:'accepted-predecessor',baselineSha:'original',allowedPaths:['app/pilot/view/'],cumulativePaths:['app/pilot/'],contractHash:'original-contract'};
 const readOne=async(table,column,id)=>{
  if(table==='mission_assignments'){assert.equal(column,'id');assert.equal(id,'task');return {mission_id:'mission'};}
  assert.equal(table,'project_runs');assert.equal(column,'mission_id');assert.equal(id,'mission');return {binding};
 };
 const denied=message=>{throw Error(message);};
 await run({organization_version:1},{id:'task'},readOne,binding,denied);
 for(const key of Object.keys(binding))await assert.rejects(run({organization_version:1},{id:'task'},readOne,{...binding,[key]:key.endsWith('Paths')?['app/escape/']:'forged'},denied),/package dispatch context mismatch/);
 await run({organization_version:0},{id:'historical'},()=>assert.fail('Historical execution must retain its existing guard'),{},denied);
});




test('management rejection locates a premature dependency without storing model prose or foreign IDs',()=>{
 const {assertManagementCommands,ManagementCommandRejection}=modules()('@/lib/projects/organization');
 const root={id:randomUUID(),kind:'project_director'};
 const foreign=randomUUID(),secret='secret-from-model-should-never-be-stored';
 const commands=[{action:'plan'},{action:'appoint',kind:'worker'},{action:'dependency',nodeId:foreign,dependsOn:secret}];
 assert.throws(()=>assertManagementCommands(root,[root],commands),error=>{
  assert.ok(error instanceof ManagementCommandRejection);
  const e=error.evidence;
  assert.equal(e.position,3);assert.equal(e.action,'dependency');assert.equal(e.priorAppointments,1);
  assert.equal(e.code,'immediate_reporting_authority');
  assert.equal(e.targets[0].field,'nodeId');assert.equal(e.targets[0].status,'unknown');assert.match(e.targets[0].idHash,/^[a-f0-9]{64}$/);
  assert.equal(e.targets[1].field,'dependsOn');assert.equal(e.targets[1].status,'malformed');
  assert.ok(!JSON.stringify(e).includes(secret)&&!JSON.stringify(e).includes(foreign));
  return true;
 });
 const branch={id:randomUUID(),parent_id:root.id},descendant={id:randomUUID(),parent_id:branch.id};
 assert.throws(()=>assertManagementCommands(root,[root,branch,descendant],[{action:'certify',nodeId:descendant.id}]),error=>{
  assert.equal(error.evidence.targets[0].status,'not_direct_report');
  assert.equal(error.evidence.targets[0].id,descendant.id);
  return true;
 });
 assert.doesNotThrow(()=>assertManagementCommands(root,[root],[{action:'plan'},{action:'appoint',kind:'worker'}]));
});

test('management rejection retries only a failed terminal write and fences inference after a lost receipt',async()=>{
 for(const mode of ['success','throw-once','false','throw-twice']){
  const id=randomUUID(),agent=randomUUID(),project=randomUUID(),writes=[];
  const rows={project_organization_nodes:[{id,agent_id:agent,kind:'project_director'}],work_projects:{objective:'Game',team:[]}};
  const db={from(table){const q={select(){return q;},eq(){return q;},in(){return q;},single(){return q;},then(ok){return Promise.resolve({data:rows[table]??[],error:null}).then(ok);}};return q;}};
  const claim={mission:{id:randomUUID(),project_id:project,project_kind:'management',calls:0},job:{id:randomUUID(),agent_id:agent,lease:randomUUID(),attempts:1,payload:{organizationNodeId:id}}};
  let next=claim,modelCalls=0;
  const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{
   if(name==='claim_mission_work'){const result=next;next=null;return result;}
   if(name==='project_org_decide')assert.fail('Rejected command reached the dispatch RPC');
   if(name==='commit_mission_work'){
    writes.push(args);
    if(mode==='throw-twice'||mode==='throw-once'&&writes.length===1)throw Error('503 test write failure');
    return mode!=='false';
   }
   return true;
  }}});
  const worker=load('@/lib/missions/worker');
  const model=async()=>{modelCalls++;return{text:'[{"action":"dependency","nodeId":"unbound"}]'};};
  const result=await worker.runMissionBatch(model);
  assert.equal(result.outcomes[0].status,['false','throw-twice'].includes(mode)?'failure_record_unconfirmed':'blocked');
  assert.equal(modelCalls,1);
  assert.equal(writes.length,['throw-once','throw-twice'].includes(mode)?2:1);
  for(const write of writes){
   assert.equal(write.p_id,claim.job.id);assert.equal(write.p_lease,claim.job.lease);
   assert.equal(write.p_status,'failed');assert.equal(write.p_mission_status,'blocked');
   assert.equal(write.p_result.managementCommandRejection.action,'dependency');
  }
  if(writes.length===2)assert.deepEqual(writes[0],writes[1]);
 }
});



test('delegation amendments require immediate reporting authority',()=>{
 const {assertManagementCommands}=modules()('@/lib/projects/organization');
 const root={id:randomUUID(),kind:'project_director',management_level:'project_director'};
 const direct={id:randomUUID(),parent_id:root.id},other={id:randomUUID(),parent_id:randomUUID()};
 const command={action:'amend_delegation',nodeId:direct.id,expectedTools:['manage','analysis'],expectedDeadline:'2030-01-01T00:00:00Z',tools:['manage','analysis','development'],reason:'Bounded inherited capability'};
 assert.doesNotThrow(()=>assertManagementCommands(root,[direct,other],[command]));
 assert.throws(()=>assertManagementCommands(root,[direct,other],[{...command,nodeId:other.id}]),e=>e.evidence?.action==='amend_delegation'&&e.evidence?.code==='immediate_reporting_authority');
});




test('exception preflight admits only observed completed subordinate evidence and preserves SQL authority',()=>{
 const {assertManagementEvidenceCommands}=modules()('@/lib/projects/organization');
 const parent={id:randomUUID()},child={id:randomUUID(),parent_id:parent.id},outsider={id:randomUUID()},job=randomUUID(),exception=randomUUID();
 const context={exceptions:[{id:exception,owner_id:parent.id,status:'open'}],bindings:[{assignment_id:job,node_id:child.id}],evidence:[{id:job,mission_id:'completed-mission',status:'completed',result:{output:'Synthetic test evidence'}}],missions:[{id:'completed-mission',status:'completed'}]};
 const commands=[{action:'resolve',exceptionId:exception,assignmentId:job}];
 assert.doesNotThrow(()=>assertManagementEvidenceCommands(parent,[parent,child,outsider],commands,context));
 for(const changed of [
  {...context,exceptions:[]},{...context,evidence:[]},{...context,missions:[]},
  {...context,missions:[{id:'completed-mission',status:'blocked'}]},
  {...context,evidence:[{...context.evidence[0],status:'failed'}]},
  {...context,evidence:[{...context.evidence[0],result:null}]},
  {...context,bindings:[{assignment_id:job,node_id:outsider.id}]},
  {...context,exceptions:[{...context.exceptions[0],status:'resolved'}]},
  {...context,exceptions:[{...context.exceptions[0],owner_id:outsider.id}]}
 ])assert.throws(()=>assertManagementEvidenceCommands(parent,[parent,child,outsider],commands,changed),/authenticated completed assignment evidence/);
});




