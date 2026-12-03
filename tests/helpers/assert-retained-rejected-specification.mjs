import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {gameFixture} from '../fixtures/game-project.mjs';
import {modules} from './load-project-modules.mjs';

export async function assertRetainedRejectedSpecification(db,c){
 const {project,mission,job,coder,reviewer,director,one,leaseProject,session,decide,deadline}=c;
 const strip=s=>s.replace(/^(?:BEGIN|COMMIT);\s*$/gmi,'');
 const install=async name=>db.query(strip(readFileSync('supabase/migrations/'+name,'utf8')));
 await db.query('savepoint retained_rejected_specification');
 try{
  await db.query('reset role');
  await install('20261128204800_ordinary_mission_provider_receipts.sql');
  await install('20261130141000_dependency_ready_smart_commissioning.sql');
  assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='project_smart_pending(uuid)'::regprocedure")).hash,'c4c3bf82cb401690100d8d4909fe3534','Exact production dependency-ready commissioning predicate');
  // The historical file contains a literal escaped newline in a comment;
  // production has the intended newline. Reproduce that exact installed body.
  const installed=(await one("select pg_get_functiondef('recover_game_specification_checkpoint(uuid)'::regprocedure) body")).body;
  await db.query(installed.replace('allowance.\\n  IF','allowance.\n  IF'));
  const contextMigration=readFileSync('supabase/migrations/20261130023000_management_context_preparation_resume.sql','utf8');
  await db.query(contextMigration.slice(contextMigration.indexOf('create function public.project_management_context_preparation_failed'),contextMigration.indexOf('create unique index')));
  // Register the existing synthetic worker definition, retaining the native
  // game-specialist identity guard rather than disabling it for this fixture.
  await db.query("insert into game_specialist_bindings(actor_id,agent_id,definition_version,config_hash) select p.actor_id,a.id,a.version,encode(sha256(convert_to(project_canonical(a.config),'UTF8')),'hex') from work_projects p join managed_agents a on a.id=p.team[3] where p.id=$1",[project]);
  await db.query("update work_projects set profile='game' where id=$1",[project]);
  // Synthetic invalid contract reproduces both observed structural failures,
  // without implementing or modifying the demonstration application.
  const base=gameFixture();
  const scenarios=Array.from({length:9},(_,i)=>({name:'scenario-'+i,steps:Array.from({length:i===8?16:12},()=>({action:'expectVisible',selector:'#count'}))}));
  const finalContract={path:'/counter',scenarios};
  const plan={name:'Counter fixture',summary:'Retained specification fixture',requirements:['Increment and preserve invalid states'],allowedPaths:base.allowedPaths,game:base.game,milestones:[{title:'Counter',instruction:'Implement only the controlled counter',contract:{path:'/counter',scenarios:[{name:'milestone-only',steps:Array.from({length:66},()=>({action:'expectVisible',selector:'#count'}))}]}}],finalContract};
  const raw=JSON.stringify(plan),hash=createHash('sha256').update(raw).digest('hex');
  const validate=modules({})('@/lib/projects/contract').validateProjectPlan;
  assert.throws(()=>validate(plan),/112 total steps/);
  const validation='Browser contract /counter has 112 total steps across 9 scenarios; maximum 100 TOTAL steps per contract. Updating finalContract also requires identical updates to the final milestone contract and registered browser scenarios.';
  const detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.';
  const failure={detail,diagnostic:{stage:'compose',errorType:'MissionModelFailure',acceptedIssue:false},admissionDenied:true,admissionReason:'Specification retry cannot fit: counted input 11609, minimum output 6000, stage remaining 2455, mission remaining 100199, protected future stages 88000. No provider call was authorized.',rejectedSpecification:raw,specificationValidationFeedback:validation,specificationCharacters:raw.length,attemptedModels:['openai:gpt-5.3-codex'],remainingTokens:100199,requestedTokens:105609};
  await db.query('set role service_role');
  const pay=async(reserved,actual,operation)=>{
   const call=randomUUID();assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[job.id,job.lease,call,'openai:gpt-5.3-codex',reserved])).ok,true);
   await db.query('select finish_mission_call($1,$2)',[call,actual]);
   await db.query('select finish_mission_call($1,$2,$3)',[call,actual,{id:'synthetic-receipt-'+call,requestId:'synthetic-request-'+call,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:actual}}]);return call;
  };
  await pay(5174,3047,'routing');const sourceCall=await pay(24371,16754,'execution');
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[job.id,job.lease,failure])).ok,true);
  const management=await session();
  const manager=(await one('select mission_id from mission_assignments where id=$1',[management.job])).mission_id;
  const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[management.job,management.lease,{detail:overflow,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}])).ok,true);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.'}]);
  await db.query('reset role');
  // Time elapsed while deterministic preparation was broken; the source remains
  // expired and immutable. Its parent and appointed worker authority is live.
  await db.query("update agent_missions set deadline=now()-interval '1 minute' where id=$1",[mission.id]);
  await db.query("update mission_assignments set attempts=3 where id=$1",[job.id]);
  await db.query("update mission_assignments set attempts=1 where id=$1",[management.job]);
  const snapshot=async()=>{
   const state={};for(const table of ['work_projects','agent_missions','mission_assignments','project_runs','project_events','mission_calls','project_organization_authority','project_organization_nodes','project_worker_contracts','project_worker_admissions','project_organization_exceptions'])state[table]=(await db.query('select to_jsonb(t) t from '+table+' t order by to_jsonb(t)::text')).rows.map(x=>x.t);return state;
  };
  const before=await snapshot();
  const security=async()=>one("select prosecdef,proacl::text acl,proconfig from pg_proc where oid='recover_game_specification_checkpoint(uuid)'::regprocedure");
  const secured=await security();
  assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='recover_game_specification_checkpoint(uuid)'::regprocedure")).hash,'163452de101861740e25430f58040ac2','Installed checkpoint recovery exactly matches production');
  assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='project_management_context_preparation_failed(uuid)'::regprocedure")).hash,'5b8965e989600030b454213faef6061a','Exact native management preparation predicate');
  await db.query('set role service_role');
  const recover=async()=>(await one('select recover_game_specification_checkpoint($1) ok',[project])).ok;
  assert.equal(await recover(),false,'Existing recovery requires a valid completed draft and rejects this paid invalid source');
  await db.query('reset role');await install('20261203120000_retained_rejected_specification_checkpoint.sql');await db.query('set role service_role');
  assert.deepEqual(await security(),secured);assert.deepEqual(await snapshot(),before,'Migration does not mutate historical state');
  const patchedDefinition=(await one("select pg_get_functiondef('recover_game_specification_checkpoint(uuid)'::regprocedure) body")).body;
  const legacy='  -- Source must be a persisted, completed specification composition, never a';
  assert.equal(patchedDefinition.slice(patchedDefinition.indexOf(legacy)),installed.slice(installed.indexOf(legacy)),'Legacy validated-checkpoint branch is byte-for-byte preserved');
  const probe=async(fn)=>{await db.query('savepoint rejected_checkpoint_probe');try{await fn();}finally{await db.query('rollback to savepoint rejected_checkpoint_probe');await db.query('release savepoint rejected_checkpoint_probe');}};
  const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await recover(),false,sql);});
  await negative("update work_projects set objective=objective||' Changed' where id=$1",[project]);
  await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
  await negative('update work_projects set token_allowance=token_allowance-1 where id=$1',[project]);
  await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
  await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
  await negative("update project_organization_nodes set status='blocked' where id=$1",[coder.id]);
  await negative("update project_organization_nodes set status='blocked' where id=$1",[reviewer.id]);
  await negative("update project_organization_nodes set status='blocked' where id=$1",[director.id]);
  await negative("update project_organization_nodes set status='accepted' where id=$1",[coder.id]);
  for(const id of [coder.id,reviewer.id,director.id])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query('update project_organization_nodes set token_limit=1 where id=$1',[id]),/delegated authority are immutable/);});
  await negative("update mission_calls set provider_receipt=null where id=$1",[sourceCall]);
  await negative("update mission_calls set status='uncertain' where id=$1",[sourceCall]);
  await negative('delete from project_worker_admissions where assignment_id=$1',[job.id]);
  await negative("update project_worker_admissions set fingerprint='mismatch' where assignment_id=$1",[job.id]);
  await negative("update mission_assignments set result=result-'admissionReason' where id=$1",[job.id]);
  await negative("update mission_assignments set result=result-'specificationValidationFeedback' where id=$1",[job.id]);
  await negative("update mission_assignments set result=jsonb_set(result,'{rejectedSpecification}','\"not JSON\"') where id=$1",[job.id]);
  await negative("update agent_missions set calls=1 where id=$1",[manager]);
  await negative("update mission_assignments set result='{}' where id=$1",[management.job]);
  await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[job.id]);
  assert.deepEqual(await snapshot(),before,'Denied recovery cannot change any source, charge or authority');
  assert.equal(await recover(),true,'Expired paid source creates one retained correction under live parent authority');
  const after=await snapshot(),child=after.work_projects.find(p=>p.id===project).active_mission_id;
  assert.notEqual(child,mission.id);assert.notEqual(child,manager);
  for(const table of ['agent_missions','mission_assignments','project_runs','project_events','mission_calls','project_worker_contracts','project_worker_admissions','project_organization_exceptions'])for(const row of before[table])assert.deepEqual(after[table].find(x=>(x.id??x.assignment_id)===(row.id??row.assignment_id)),row,table+' historical row unchanged');
  assert.deepEqual(after.project_organization_authority,before.project_organization_authority);
  const nodeAuthority=n=>Object.fromEntries(Object.entries(n).filter(([k])=>!['status','evidence','decision_needed'].includes(k)));
  assert.deepEqual(after.project_organization_nodes.map(nodeAuthority),before.project_organization_nodes.map(nodeAuthority),'All appointed authority, caps, objectives, identities and scope remain unchanged');
  const stable=p=>Object.fromEntries(Object.entries(p).filter(([k])=>!['status','active_mission_id','detail','updated_at'].includes(k)));
  assert.deepEqual(stable(after.work_projects.find(p=>p.id===project)),stable(before.work_projects.find(p=>p.id===project)));
  const newJobs=after.mission_assignments.filter(j=>j.mission_id===child),compose=newJobs.find(j=>j.role==='compose'),review=newJobs.find(j=>j.role==='review');
  assert.equal(newJobs.find(j=>j.role==='plan').status,'completed');assert.equal(compose.agent_id,coder.agent_id);assert.equal(review.agent_id,reviewer.agent_id);
  assert.equal(compose.result.rejectedSpecification,raw);assert.equal(compose.result.sourceCandidateHash,hash);assert.equal(compose.result.specificationValidationFeedback,validation);
  assert.deepEqual(review.dependencies,['compose']);assert.ok(newJobs.every(j=>j.attempts===0));
  assert.equal(after.mission_calls.length,before.mission_calls.length);assert.equal(after.agent_missions.length,before.agent_missions.length+1);assert.equal(after.project_runs.length,before.project_runs.length+1);
  await probe(async()=>{await assert.rejects(()=>db.query("update mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1",[compose.id]),/SMART admission/);});
  await probe(async()=>{await db.query('reset role');await db.query("update agent_missions set status='blocked' where id=$1",[child]);await db.query("update work_projects set status='blocked',active_mission_id=$2,lease=null,lease_until=null where id=$1",[project,manager]);await db.query('set role service_role');assert.equal(await recover(),false,'Source/hash receipt prohibits a second equivalent repair');});
  const receipt=after.project_events.find(e=>e.event==='game_specification_checkpoint_recovered'&&e.data.missionId===child);
  for(const sql of ['delete from project_events where id=$1',"update project_events set data=data-'recoveryKey' where id=$1"])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[receipt.id]),/immutable|append|cannot/i);});
  const selector=modules({'@/lib/data/supabase/admin':{}})('@/lib/projects/organization').pendingWorkerCommissioningStage;
  const bindings=(await db.query('select * from project_organization_assignments')).rows;
  const stage=selector(director.id,child,'specification',after.project_organization_nodes,after.mission_assignments,after.mission_assignments,after.project_worker_contracts,bindings,after.agent_missions.filter(m=>m.id===child));
  assert.equal(JSON.stringify(stage),JSON.stringify([{assignmentId:compose.id,workerId:coder.id,role:'compose'}]),'Actual native child selects only retained correction for bounded manager commissioning');
  await probe(async()=>{await db.query('reset role');await db.query("update agent_missions set status='blocked' where id=$1",[child]);await db.query("update work_projects set status='blocked',active_mission_id=$2,lease=null,lease_until=null where id=$1",[project,manager]);await db.query("update mission_assignments set result=jsonb_set(result,'{rejectedSpecification}',to_jsonb($2::text)) where id=$1",[job.id,raw+' ']);await db.query('set role service_role');assert.equal(await recover(),false,'Same retained assignment cannot receive a second repair by changing its hash');});
  const manager2=await session();
  const managerMission=(await one('select m.* from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=$1',[manager2.job]));
  assert.equal(managerMission.project_evidence.previousMissionId,child,'Normal manager allocation is bound to the new correction child');
  if(process.env.KATIE_TEST_DETERMINISTIC_SPECIFICATION_COMMISSIONING==='1'){
   const {assertDeterministicSpecificationCommissioning}=await import('./assert-deterministic-specification-commissioning.mjs');
   await assertDeterministicSpecificationCommissioning(db,{...c,child,compose,review,raw,hash,originalJob:job,sourceCall,failedManager:manager2,failedManagerMission:managerMission,snapshot,nodeAuthority,stable,probe,install,secured});
   console.log('RETAINED_REJECTED_SPECIFICATION_PASS: retained source and one child preserved through measured deterministic commissioning');
   return;
  }
  const task={objective:'Repair the retained invalid specification against its original requirements',deliverable:'Complete corrected specification for fresh independent review',instruction:compose.instruction,parentObjective:director.objective,capability:'analysis',acceptance:[{criterion:'All retained requirements and diagnostics satisfied',evidence:'Full validator and fresh independent review'}],inventory:[{item:'Retained rejected specification and complete diagnostics',contextChars:raw.length}],estimate:{basis:'declared_inventory',rationale:'Repair a retained bounded artifact rather than regenerate',uncertainty:'Independent review may identify additional defects',tokens:24000,seconds:60},paths:[],tokens:32000,maxAssignments:1,deadline};
  await decide(manager2,[{action:'authorize_assignment',assignmentId:compose.id,smart:task}]);
  assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null,'No additional management inference before commissioned correction runs');
  const claimed=(await one('select claim_mission_work() c')).c;assert.equal(claimed.job.id,compose.id);assert.equal(claimed.job.attempts,1);
  assert.equal(claimed.job.result.rejectedSpecification,raw);assert.equal((await one('select specification_call_capacity($1,$2) c',[compose.id,claimed.job.lease])).c.stageRemainingTokens,30000);
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,24371) ok',[compose.id,claimed.job.lease,randomUUID(),'openai:gpt-5.3-codex'])).ok,true,'Fresh legitimate SMART admits real bounded correction while original32000 grant remains charged');
  console.log('RETAINED_REJECTED_SPECIFICATION_PASS: expired paid draft retained exactly; original authority and charges immutable; one new bounded child; genuine SMART required; independent review remains mandatory');
 }finally{await db.query('rollback to savepoint retained_rejected_specification');await db.query('release savepoint retained_rejected_specification');}
}
