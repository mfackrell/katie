import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Native commands, owner consent, SMART admission and native delegation run in
// real PostgreSQL. No provider calls or application generation occur here.
export async function assertDirectProjectCommissioning(db,rival,options={}){
 const authorityCeiling=options.retainedHistory||process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1'?300000000:2000000;
 const authorityPerCall=options.retainedHistory||process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1'?50000000:500000;
 const beginProbe=()=>db.query(options.transactional?'savepoint direct_admission_probe':'begin');
 const endProbe=async()=>{await db.query(options.transactional?'rollback to savepoint direct_admission_probe':'rollback');if(options.transactional)await db.query('release savepoint direct_admission_probe');};
 const rejects=async(action,pattern)=>{
  if(!options.transactional)return assert.rejects(action,pattern);
  await db.query('savepoint direct_admission_expected_error');
  try{await assert.rejects(action,pattern);}finally{await db.query('rollback to savepoint direct_admission_expected_error');await db.query('release savepoint direct_admission_expected_error');}
 };
 await db.query('reset role');
 const actor=randomUUID(),chat=randomUUID(),owner=randomUUID(),project=randomUUID(),repo=randomUUID();
 await db.query("insert into actors(id,name,actor_kind) values($1,'Direct project owner','standard')",[actor]);
 await db.query("insert into chats(id,actor_id,title) values($1,$2,'Single objective direct commissioning')",[chat,actor]);
 await db.query("insert into repo_sync_runs(id,repository_full_name) values($1,'mfackrell/katie')",[repo]);
 await db.query('select standalone_bind_scope($1,$2,$3)',[owner,actor,chat]);
 const createProject=()=>db.query('select create_work_project($1,$2,$3,$4,$5,$6)',[project,'direct-'+project,actor,chat,options.retainedHistory?'Render the approved recovered state and independently verify it':'Show the sum of two approved values and independently verify it',repo]);
 if(options.retainedHistory){
  // The canonical insert trigger bootstraps the director using NEW.deadline.
  // Shortening only the project after insertion produces an impossible prior
  // owner contract and fails the exact retained-source deadline predicate.
  // Set the disposable fixture's creation default for this one transaction;
  // restore the original schema default before commit. No authority row or
  // production function is modified, and the real creation trigger still runs.
  assert.equal(Boolean(options.transactional),false);
  const original=(await db.query("select pg_get_expr(d.adbin,d.adrelid) expression from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where d.adrelid='public.work_projects'::regclass and a.attname='deadline'")).rows[0].expression;
  assert.ok(original);
  await db.query('begin');
  try{
   await db.query("alter table public.work_projects alter column deadline set default (clock_timestamp()+interval '1 hour')");
   await db.query('set local role service_role');
   await createProject();
   await db.query('reset role');
   await db.query('alter table public.work_projects alter column deadline set default '+original);
   const restored=(await db.query("select pg_get_expr(d.adbin,d.adrelid) expression from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where d.adrelid='public.work_projects'::regclass and a.attname='deadline'")).rows[0].expression;
   assert.equal(restored,original);
   const root=(await db.query("select p.deadline=n.deadline exact_deadline from work_projects p join project_organization_nodes n on n.project_id=p.id and n.parent_id is null and n.kind='project_director' where p.id=$1",[project])).rows;
   assert.deepEqual(root,[{exact_deadline:true}]);
   await db.query('commit');
  }catch(error){await db.query('rollback');throw error;}
  await db.query('set role service_role');
 }else{await db.query('set role service_role');await createProject();}
 const p=(await db.query('select to_jsonb(p) p from work_projects p where id=$1',[project])).rows[0].p;
 const objectiveHash=(await db.query("select encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex') h from work_projects where id=$1",[project])).rows[0].h;
 const terms={objective:p.objective,clarifications:p.clarifications,repositoryId:p.repository_id,repository:p.repository_full_name,deadline:p.deadline,limits:{codingJobs:p.max_cycles,missions:p.max_missions,modelTokens:p.token_allowance}};
 await rejects(async()=>db.query('select project_org_authorize($1,$2,$3,$5,$6,true,$4)',[randomUUID(),project,objectiveHash,terms,authorityCeiling,authorityPerCall]),/owner-approved/);
 await db.query('select project_org_authorize($1,$2,$3,$5,$6,true,$4)',[owner,project,objectiveHash,terms,authorityCeiling,authorityPerCall]);
 const nodes=async()=> (await db.query('select * from project_organization_nodes where project_id=$1 order by depth,created_at,id',[project])).rows;
 const leaseProject=async()=>{
  const lease=randomUUID();await db.query('reset role');
  await db.query("update work_projects set lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[project,lease]);
  await db.query('set role service_role');return lease;
 };
 const schedule=async()=> (await db.query('select project_org_schedule($1,$2) s',[project,await leaseProject()])).rows[0].s;
 const session=async({releaseProjectLease=false}={})=>{
  const projectLease=await leaseProject();
  const scheduled=(await db.query('select project_org_schedule($1,$2) s',[project,projectLease])).rows[0].s;assert.ok(scheduled?.missionId,JSON.stringify(scheduled));
  // The real coordinator completes its scheduling turn with finish(wait).
  // The historical setup used a private lease; when handing back to the
  // real coordinator, release it through the same fenced lifecycle RPC.
  if(releaseProjectLease){
   assert.equal((await db.query("select finish_work_project($1,$2,'wait',$3) ok",[project,projectLease,{detail:scheduled.detail??'Delegated organization management is progressing.'}])).rows[0].ok,true);
   const after=(await db.query('select lease,lease_until,active_mission_id from work_projects where id=$1',[project])).rows[0];
   assert.equal(after.lease,null);assert.equal(after.lease_until,null);assert.equal(after.active_mission_id,scheduled.missionId);
  }
  const lease=randomUUID();await db.query('reset role');
  const job=(await db.query("update mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where mission_id=$1 returning id",[scheduled.missionId,lease])).rows[0].id;
  await db.query('set role service_role');return {job,lease,node:(await nodes()).find(n=>n.id===scheduled.nodeId)};
 };
 const decide=(s,commands,c=db)=>c.query('select project_org_decide($1,$2,$3)',[s.job,s.lease,JSON.stringify(commands)]);
 let s=await session();const director=s.node;
 assert.equal(director.kind,'project_director');
 await rejects(async()=>db.query('select project_org_assert_execution($1)',[director.agent_id]),/cannot execute/);
 await rejects(async()=>db.query("select create_agent_task($1,$2,'Write the application','general',null)",[randomUUID(),director.agent_id]),/cannot create execution/);
 const deadline=options.retainedHistory?p.deadline:new Date(Date.parse(p.deadline)-1000).toISOString();
 const appoint=(name,tokens,tools,extra={})=>({action:'appoint',name,kind:'worker',managementLevel:'worker',area:name.toLowerCase(),objective:'Deliver '+name,acceptance:['Verified '+name],tokens,deadline,tools,paths:[],...extra});
 await rejects(()=>decide(s,[appoint('Overallocated',p.token_allowance+1,['analysis'])]),/resources exceed/);
 await rejects(()=>decide(s,[appoint('Escaped capability',1000,['production_deploy'])]),/authority exceeds/);
 await rejects(()=>decide(s,[appoint('QA',1000,['analysis','development'],{area:'quality_assurance'})]),/Independent QA/);
 await decide(s,[{action:'plan',purpose:p.objective,direction:'Use one developer with distinct independent review',outcomes:[{criterion:'The approved sum is visible',verification:'Independent source and browser checks'}],milestones:[{objective:'One integrated outcome'}],organizations:[]},appoint('Developer',options.retainedHistory?170000:300000,['analysis','development','repository_review']),appoint('Reviewer',100000,['analysis','repository_review']),{action:'ready'}]);
 const rows=await nodes(),coder=rows.find(n=>n.name==='Developer'),reviewer=rows.find(n=>n.name==='Reviewer');
 assert.equal(rows.length,3);assert.equal(coder.parent_id,director.id);assert.equal(reviewer.parent_id,director.id);
 assert.notEqual(coder.agent_id,reviewer.agent_id);assert.ok(rows.every(n=>n.kind!=='manager'));
 assert.equal(rows.find(n=>n.id===director.id).decision_needed,false,'The native ready command accepts a justified plan with no departments');
 // Prove the actual initial lifecycle uses the appointed pair rather than the
 // unappointed default team. Roll back only this isolated admission probe;
 // subsequent coding tests start from an explicitly approved saved spec.
 await beginProbe();
 assert.equal(await schedule(),null);
 await db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),{kind:'research',objective:'Inspect the existing sum component',evidence:{deterministicModelFixture:true}}]);
 const initial=(await db.query('select m.* from work_projects p join agent_missions m on m.id=p.active_mission_id where p.id=$1',[project])).rows[0];
 assert.deepEqual(initial.team.map(a=>a.id).sort(),[coder.agent_id,reviewer.agent_id].sort());
 const plan=(await db.query("select * from mission_assignments where mission_id=$1 and role='plan'",[initial.id])).rows[0];
 assert.equal(plan.agent_id,coder.agent_id);
 s=await session();assert.equal(s.node.id,director.id);
 const planContract={objective:'Inspect the current sum source and propose bounded evidence',deliverable:'Source inventory and inspection plan',instruction:'Inspect the existing sum module and identify focused acceptance checks.',parentObjective:director.objective,capability:'analysis',acceptance:[{criterion:'Inspection covers original sum objective',evidence:'Source paths and focused verification plan'}],inventory:[{item:'Original objective and available repository',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'One source inventory and plan',uncertainty:'Existing implementation must be inspected',tokens:1000,seconds:60},paths:[],tokens:5000,maxAssignments:1,deadline};
 await db.query('savepoint invalid_assignment');
 await rejects(()=>decide(s,[{action:'authorize_assignment',assignmentId:randomUUID(),smart:planContract}]),/Immediate worker reporting/);
 await db.query('rollback to savepoint invalid_assignment');
 await decide(s,[{action:'authorize_assignment',assignmentId:plan.id,smart:planContract}]);
 await db.query("update mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1",[plan.id]);
 assert.equal((await db.query('select count(*)::int n from project_worker_admissions where assignment_id=$1',[plan.id])).rows[0].n,1,'Initial plan requires genuine root-owned SMART admission');
 if(process.env.KATIE_TEST_SPECIFICATION_EXECUTION_OWNER==='1')await (await import('./assert-specification-execution-owner.mjs')).assertSpecificationExecutionOwner(db,{project,actor,chat,owner,p,director,coder,reviewer,initial,plan,deadline,leaseProject,session,decide});
 await endProbe();
 const contract=options.retainedHistory?{path:'/pilot',scenarios:[{name:'Recovered',steps:[{action:'expectText',selector:'#state',value:'Recovered'}]}]}:{path:'/',scenarios:[{name:'Correct sum',steps:[{action:'expectText',selector:'#state',value:'5'}]}]},scope='d'.repeat(64),baseline=options.baseline??'a'.repeat(40),paths=['app/pilot/'];
 const spec={name:options.retainedHistory?'Retained display':'Sum',summary:'One bounded component',requirements:[options.retainedHistory?'Render Recovered':'Render 2 + 3 as 5'],allowedPaths:paths,milestones:[{title:options.retainedHistory?'Recovered display':'Correct sum',instruction:'Implement the approved view',contract}],finalContract:contract};
 await db.query("update work_projects set status='awaiting_approval',phase='approval',spec=$2,approval_hash=$3,baseline_sha=$4,repository_full_name='mfackrell/katie' where id=$1",[project,spec,scope,baseline]);
 await db.query("select control_work_project($1,$2,$3,'approve',p_hash=>$4)",[project,actor,chat,scope]);
 s=await session();assert.equal(s.node.id,director.id);
 await rejects(()=>decide(s,[{action:'grant_scope',nodeId:coder.id,paths:['app/escape/']}]),/Scope grant exceeds/);
 await decide(s,[{action:'grant_scope',nodeId:coder.id,paths},{action:'grant_scope',nodeId:reviewer.id,paths}]);
 assert.equal((await nodes())[0].decision_needed,true,'Real scope prework schedules the separate direct package decision');
 s=await session();assert.equal(s.node.id,director.id);
 // Retained history models the protected completion contracts, not the older
 // 10k ordinary probe. The independent comparison reserves a 10k output cap
 // plus counted input and routing usage; retain 18k compose / 22k review
 // as separate SMART ceilings within the existing synthetic package envelope.
 const task=(role,taskPaths=[])=>({objective:role+' the bounded sum component',deliverable:role+' verified artifact',instruction:'Perform '+role+' against the approved component and return its evidence.',parentObjective:director.objective,capability:'analysis',acceptance:[{criterion:'Approved component criterion passes',evidence:'Immutable source and executed test receipt'}],inventory:[{item:'Approved sum source and test files',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'One bounded module and focused test',uncertainty:'Estimate may require bounded correction',tokens:1000,seconds:options.retainedHistory?1500:60},paths:taskPaths,tokens:role==='development'?(options.developmentTokens??280000):options.retainedHistory&&role==='compose'?18000:options.retainedHistory&&role==='review'?22000:10000,maxAssignments:2,deadline});
 const commission={action:'commission_package',workerId:coder.id,writerId:coder.id,reviewerId:reviewer.id,milestoneIndex:0,objective:p.objective,deliverables:['Approved view and focused tests'],interfaces:['The approved state is visible in #state'],acceptance:[options.retainedHistory?'Rendered state equals Recovered':'Rendered sum equals 5'],dependencies:[],paths,tokens:options.packageTokens??350000,ceilingMicrousd:options.retainedHistory?9000000:1500000,deadline,maxAttempts:2,tasks:{development:task('development',options.retainedHistory?['app/pilot/page.tsx','app/pilot/engine.ts']:['app/pilot/sum.mjs','app/pilot/sum.test.mjs']),compose:task('compose'),review:task('review')}};
 for(const [patch,error] of [[{reviewerId:coder.id},/Independent technical reviewer/],[{workerId:director.id},/immediately delegated/],[{workerId:randomUUID()},/immediately delegated/],[{paths:['app/escape/']},/delegated scope/],[{tokens:p.token_allowance+1},/resources exceed/],[{dependencies:[randomUUID()]},/dependency must precede/],[{tasks:{}},/SMART contract/]])await rejects(()=>decide(s,[{...commission,...patch}]),error);
 const rejectProjectChange=async(patch,error)=>{
  await beginProbe();await db.query('reset role');
  // Alternate approved fixture uses a different scope identity; the original
  // approved-contract immutability trigger remains enabled.
  await db.query('update work_projects set spec=$2,approval_hash=$3,approved_hash=$3 where id=$1',[project,patch,'e'.repeat(64)]);await db.query('set role service_role');
  try{await rejects(()=>decide(s,[commission]),error);}finally{await endProbe();}
 };
 await rejectProjectChange({...spec,milestones:[...spec.milestones,...spec.milestones]},/single approved whole-goal contract/);
 await rejectProjectChange({...spec,finalContract:{...contract,path:'/another'}},/single approved whole-goal contract/);
 const broad=structuredClone(commission);broad.tasks.development.paths=['app/pilot/'];await rejects(()=>decide(s,[broad]),/bounded file inventory/);
 const oversized=structuredClone(commission);oversized.tasks.development.inventory[0].contextChars=999999;await rejects(()=>decide(s,[oversized]),/decompose before dispatch/);
 const wrongParent=structuredClone(commission);wrongParent.tasks.development.parentObjective='Unapproved parent';await rejects(()=>decide(s,[wrongParent]),/SMART contract/);
 // Unsupported direct rosters fail before any coding allowance is consumed.
 // Read the exact stored prior contract as PostgreSQL JSON. pg's JavaScript
 // Date conversion loses fractional microseconds from the retained window;
 // the authenticated amendment compares timestamptz at full precision.
 const priorReviewer=(await db.query("select to_jsonb(n) prior,(deadline-interval '1 microsecond')::text stale_deadline from project_organization_nodes n where id=$1",[reviewer.id])).rows[0];
 assert.equal(priorReviewer.prior.id,reviewer.id);
 assert.deepEqual(priorReviewer.prior.tools,reviewer.tools);
 const reviewerAmendment={action:'amend_delegation',nodeId:reviewer.id,expectedTools:priorReviewer.prior.tools,expectedDeadline:priorReviewer.prior.deadline,tools:[...priorReviewer.prior.tools,'development'],reason:'Synthetic reviewer authority boundary'};
 await rejects(()=>decide(s,[{...reviewerAmendment,expectedDeadline:priorReviewer.stale_deadline}]),/Delegation changed; refresh the exact prior contract/);
 for(const amendment of [appoint('Additional writer',10000,['analysis']),reviewerAmendment]){
  await beginProbe();await decide(s,[amendment]);
  await db.query('reset role');await db.query('update project_organization_nodes set decision_needed=true where id=$1',[director.id]);await db.query('set role service_role');
  const unsupported=await session();
  try{await rejects(()=>decide(unsupported,[commission]),/exactly its developer\/composer and an analysis-only independent reviewer/);}finally{await endProbe();}
 }
 if(options.transactional)await decide(s,[commission]);
 else{
  await rival.query('set role service_role');
  const race=await Promise.allSettled([db,rival].map(c=>decide(s,[commission],c)));
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1,'One fenced management decision creates the package');
 }
 const pkg=(await db.query('select * from project_work_packages where project_id=$1',[project])).rows[0];
 assert.equal(pkg.manager_id,director.id);assert.equal(pkg.writer_id,coder.id);assert.equal(pkg.reviewer_id,reviewer.id);
 assert.equal((await db.query('select count(*)::int n from project_worker_contracts where package_id=$1 and manager_id=$2',[pkg.id,director.id])).rows[0].n,3);
 assert.equal(await schedule(),null,'Ordinary controller can dispatch the accepted direct commissioning');
 if(options.actualClaims){
  for(const boundary of ['owner','scope']){
   await beginProbe();await db.query('reset role');
   if(boundary==='owner')await db.query('delete from project_organization_authority where project_id=$1',[project]);
   else await db.query('update work_projects set approved_hash=null where id=$1',[project]);
   await db.query('set role service_role');
   try{await rejects(async()=>db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),{kind:'development',objective:'Implement approved sum',evidence:{deterministicModelFixture:true}}]),/autonomous package authority|Approved coding allowance/);}finally{await endProbe();}
  }
  await db.query('reset role');
  await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
  await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);await db.query('set role service_role');
 }
 await db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),{kind:'development',objective:'Implement approved sum',evidence:{deterministicModelFixture:true}}]);
 const mission=(await db.query('select active_mission_id id from work_projects where id=$1',[project])).rows[0].id;
 assert.equal((await db.query('select jsonb_array_length(team) n from agent_missions where id=$1',[mission])).rows[0].n,2,'A developer composing its own result does not create a duplicate agent identity');
 const run=(await db.query('select binding from project_runs where mission_id=$1',[mission])).rows[0].binding;
 assert.equal(run.baseSha,baseline);assert.deepEqual(run.allowedPaths,commission.tasks.development.paths);
 const job=(await db.query("select * from mission_assignments where mission_id=$1 and role='development'",[mission])).rows[0];
 assert.equal(job.agent_id,coder.agent_id);
 const agent=(await db.query('select * from managed_agents where id=$1',[coder.agent_id])).rows[0],taskChat=randomUUID();
 let lease=randomUUID(),initialClaim;
 if(options.actualClaims){const claim=(await db.query('select claim_mission_work() c')).rows[0].c;assert.equal(claim.job.id,job.id);lease=claim.job.lease;initialClaim=claim;assert.equal(claim.job.payload.approved,true,'Owner-approved package is frozen before SMART claim');}
 else await db.query("update mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[job.id,lease]);
 let prepared;
 if(options.actualClaims){
  assert.equal((await db.query('select payload from mission_assignments where id=$1',[job.id])).rows[0].payload.development_input,undefined,'Actual task creation must prepare its own immutable coding input');
  let created;
  if(options.initialWorker){
   await options.initialWorker(initialClaim);
   created=(await db.query('select to_jsonb(t) t from agent_tasks t where id=$1',[job.id])).rows[0].t;
   const admitted=(await db.query('select status,lease from mission_assignments where id=$1',[job.id])).rows[0];assert.equal(admitted.status,'running');assert.equal(admitted.lease,lease);
  }else{
   created=(await db.query('select mission_development_task($1,$2) t',[job.id,lease])).rows[0].t;
   await db.query("select transition_agent_task($1,'start',null)",[job.id]);
  }
  assert.equal(created.id,job.id);prepared=created.initial_input;assert.ok(prepared.includes('MISSION OBJECTIVE'));
 }else{
  prepared=(await db.query('select prepare_mission_development($1,$2) input',[job.id,lease])).rows[0].input;
  await db.query("insert into chats(id,actor_id,title) values($1,$2,'Direct native worker')",[taskChat,agent.actor_id]);
  await db.query("insert into agent_tasks(id,agent_id,actor_id,chat_id,snapshot,definition_version,kind,initial_input,input,repository_id,repository_full_name,request_id,status,external) values($1::uuid,$2,$3,$4,$5,$6,'development',$8,$8,$7,'mfackrell/katie',$1::text,'dispatching','{}')",[job.id,agent.id,agent.actor_id,taskChat,agent.config,agent.version,repo,prepared]);
 }
 await rejects(async()=>db.query('select project_org_prepare_native($1,$2)',[job.id,randomUUID()]),/Live delegated/);
 const prepareNative=async()=>assert.equal((await db.query('select project_org_prepare_native($1,$2) ok',[job.id,lease])).rows[0].ok,true);
 if(options.retainedHistory){
  // The real hierarchy first prepares an initial offer, then approves a
  // distinct offer bounded by the original delegated envelope. In the
  // historical scenario the unused first offer has already expired.
  // Model its historical clock at INSERT only, retaining its canonical digest,
  // fingerprint and original resource terms. Never UPDATE/DELETE an immutable
  // offer, invent a decision, or alter a production authorization function.
  assert.equal(Boolean(options.transactional),false);
  assert.match(job.id,/^[0-9a-f-]{36}$/);
  await db.query('reset role');
  await db.query('begin');
  let expiredOffer;
  try{
   await db.query(`create function public.fixture_historical_preliminary_offer() returns trigger
    language plpgsql set search_path=public as $fixture$
    begin
     if new.task_id::text=TG_ARGV[0] and not exists(select 1 from benchmark_lifecycle_proposals where task_id=new.task_id) then
      if new.proposal->>'version' is distinct from 'ordinary-native-authorization-v1'
       or new.proposal->>'kind' is distinct from 'proposal_not_authorization'
       or new.proposal ? 'id' then raise exception 'Unexpected historical preliminary offer';end if;
      new.created_at:=new.created_at-interval '2 hours';
      new.expires_at:=new.expires_at-interval '2 hours';
      new.proposal:=jsonb_set(new.proposal,'{expiresAt}',to_jsonb(floor(extract(epoch from new.expires_at)*1000)::bigint));
      new.id:=encode(sha256(convert_to(project_canonical(new.proposal),'UTF8')),'hex');
     end if;
     return new;
    end $fixture$;
    create trigger fixture_historical_preliminary_offer before insert on public.benchmark_lifecycle_proposals
     for each row execute function public.fixture_historical_preliminary_offer('${job.id}');`);
   await db.query('set local role service_role');
   await prepareNative();
   await db.query('reset role');
   await db.query('drop trigger fixture_historical_preliminary_offer on public.benchmark_lifecycle_proposals; drop function public.fixture_historical_preliminary_offer()');
   const offers=(await db.query(`select o.id,o.expires_at<=clock_timestamp() expired,d.decision,
    o.id=encode(sha256(convert_to(project_canonical(o.proposal),'UTF8')),'hex') exact_digest,
    (o.proposal->>'expiresAt')::bigint=floor(extract(epoch from o.expires_at)*1000)::bigint exact_expiry
    from benchmark_lifecycle_proposals o left join benchmark_lifecycle_decisions d on d.proposal_id=o.id
    where o.task_id=$1 order by o.created_at,o.id`,[job.id])).rows;
   assert.equal(offers.length,2,'The canonical preliminary and delegated initial offers both remain');
   assert.deepEqual(offers.map(({expired,decision,exact_digest,exact_expiry})=>({expired,decision,exact_digest,exact_expiry})),[
    {expired:true,decision:null,exact_digest:true,exact_expiry:true},
    {expired:false,decision:'approved',exact_digest:true,exact_expiry:true}]);
   const delegation=(await db.query('select proposal_id from project_organization_native_delegations where task_id=$1',[job.id])).rows[0];
   assert.equal(delegation.proposal_id,offers[1].id);
   expiredOffer=offers[0].id;
   await db.query('commit');
  }catch(error){await db.query('rollback');throw error;}
  try{await rejects(()=>db.query("update benchmark_lifecycle_proposals set expires_at=expires_at+interval '1 second' where id=$1",[expiredOffer]),/immutable/);}
  finally{await db.query('set role service_role');}
 }else await prepareNative();
 const delegation=(await db.query('select * from project_organization_native_delegations where task_id=$1',[job.id])).rows[0];
 const approval=(await db.query('select * from benchmark_native_spending_approvals where id=$1',[delegation.approval_id])).rows[0];
 assert.equal(approval.owner_id,owner);assert.equal(approval.task_id,job.id);assert.equal(approval.trial_id,null);
 assert.equal(delegation.node_id,coder.id);assert.equal(delegation.scope_hash,scope);
 assert.ok(delegation.limits.ceilingMicrousd<=authorityCeiling);assert.ok(delegation.limits.perCallMicrousd<=authorityPerCall);
 assert.ok(Date.parse(approval.deadline)<=Date.parse(deadline));
 await rejects(async()=>db.query("update mission_assignments set instruction='Implement unrelated work' where id=$1",[job.id]),/SMART assignment is immutable/);
 await rejects(async()=>db.query('update mission_assignments set agent_id=$2 where id=$1',[job.id,reviewer.agent_id]),/commissioned package ownership|SMART assignment is immutable/);
 for(const change of ["update project_worker_contracts set deadline=now()-interval '1 second' where package_id=$1","update project_worker_contracts set parent_hash='wrong' where package_id=$1"]){
  await beginProbe();await db.query('reset role');await db.query(change,[pkg.id]);await db.query('set role service_role');
  try{await rejects(async()=>db.query("update mission_assignments set lease=gen_random_uuid() where id=$1",[job.id]),/SMART authority changed or expired/);}finally{await endProbe();}
 }
 assert.equal((await nodes()).length,3,'No intermediate management or QA department was synthesized');
 assert.equal((await db.query('select count(*)::int n from project_organization_authority where project_id=$1',[project])).rows[0].n,1,'Native admission derives from the original owner consent');
 console.log('DIRECT_PROJECT_COMMISSIONING_NATIVE_PASS: ordinary displayed owner consent; director plus developer/reviewer; whole-goal SMART package; native authority; negative identity/scope/resources/dependency/independence guards');
 return {project,actor,chat,owner,repo,p,director,coder,reviewer,pkg,mission,job,scope,contract,spec,lease,baseline,deadline,delegation,approval,run,session,decide,leaseProject,task,transactional:Boolean(options.transactional)};
}
