import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Shared ordinary-project fixture: genuine owner authorization, the existing
// direct Director/worker commands, and an untouched read-only research plan.
// No model/provider transmission, game source or production records are used.
export async function createUncommissionedResearchFixture(db,{deadlineMinutes,reviewerTools=['analysis','repository_review'],reviewerTokens=100000}={}){
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 await db.query('reset role');
 const actor=randomUUID(),chat=randomUUID(),owner=randomUUID(),project=randomUUID(),repo=randomUUID();
 await db.query("insert into actors(id,name,actor_kind) values($1,'Research owner','standard')",[actor]);
 await db.query("insert into chats(id,actor_id,title) values($1,$2,'Existing software improvement')",[chat,actor]);
 await db.query("insert into repo_sync_runs(id,repository_full_name) values($1,'mfackrell/katie')",[repo]);
 await db.query('select standalone_bind_scope($1,$2,$3)',[owner,actor,chat]);
 await db.query('set role service_role');
 await db.query('select create_work_project($1,$2,$3,$4,$5,$6)',[project,'research-'+project,actor,chat,'Inspect the existing application and improve its accessible controls',repo]);
 if(deadlineMinutes!==undefined){
  await db.query('reset role');
  await db.query('update work_projects set deadline=now()+make_interval(mins=>$2) where id=$1',[project,deadlineMinutes]);
  await db.query('set role service_role');
 }
 const p=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 const hash=(await one("select encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex') h from work_projects where id=$1",[project])).h;
 const terms={objective:p.objective,clarifications:p.clarifications,repositoryId:p.repository_id,repository:p.repository_full_name,deadline:p.deadline,limits:{codingJobs:p.max_cycles,missions:p.max_missions,modelTokens:p.token_allowance}};
 await db.query('select project_org_authorize($1,$2,$3,300000000,50000000,true,$4)',[owner,project,hash,terms]);
 const nodes=async()=> (await db.query('select * from project_organization_nodes where project_id=$1 order by depth,created_at,id',[project])).rows;
 const leaseProject=async()=>{
  const lease=randomUUID();await db.query('reset role');
  await db.query("update work_projects set lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[project,lease]);
  await db.query('set role service_role');return lease;
 };
 const schedule=async()=> (await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 const session=async()=>{
  const scheduled=await schedule();assert.ok(scheduled?.missionId,JSON.stringify(scheduled));
  const lease=randomUUID();await db.query('reset role');
  const job=(await one("update mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where mission_id=$1 returning id",[scheduled.missionId,lease])).id;
  await db.query('set role service_role');return {job,lease,node:(await nodes()).find(n=>n.id===scheduled.nodeId),missionId:scheduled.missionId};
 };
 const decide=(s,commands)=>db.query('select project_org_decide($1,$2,$3)',[s.job,s.lease,JSON.stringify(commands)]);
 const s=await session(),director=s.node;
 const deadline=new Date(Date.parse(p.deadline)-1000).toISOString();
 const appoint=(name,tokens,tools)=>({action:'appoint',name,kind:'worker',managementLevel:'worker',area:name.toLowerCase(),objective:'Deliver '+name,acceptance:['Verified '+name],tokens,deadline,tools,paths:[]});
 await decide(s,[{action:'plan',purpose:p.objective,direction:'One developer with separate independent review',outcomes:[{criterion:'Existing controls are accessible',verification:'Independent source and visual checks'}],milestones:[{objective:'One integrated improvement'}],organizations:[]},appoint('Developer',300000,['analysis','development','repository_review']),appoint('Reviewer',reviewerTokens,reviewerTools),{action:'ready'}]);
 const rows=await nodes(),coder=rows.find(n=>n.name==='Developer'),reviewer=rows.find(n=>n.name==='Reviewer');
 assert.equal(rows.length,3);assert.ok(rows.every(n=>n.kind!=='manager'));
 assert.equal(await schedule(),null);
 await db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),{kind:'research',objective:'Inspect existing source and determine accessible control changes',evidence:{source:'Approved existing repository',verification:'Collect source evidence before changing code'}}]);
 const mission=await one('select m.* from work_projects p join agent_missions m on m.id=p.active_mission_id where p.id=$1',[project]);
 const plan=await one("select * from mission_assignments where mission_id=$1 and role='plan'",[mission.id]);
 assert.equal(plan.status,'queued');assert.equal(plan.attempts,0);assert.equal(plan.agent_id,coder.agent_id);
 const contract={objective:'Inspect existing source and propose bounded changes',deliverable:'Source inventory and evidence-based acceptance plan',instruction:'Inspect existing controls and identify focused source and visual acceptance checks.',parentObjective:director.objective,capability:'analysis',acceptance:[{criterion:'Inspection covers the approved improvement',evidence:'Source paths and focused verification plan'}],inventory:[{item:'Owner objective and available repository',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'One bounded source inspection',uncertainty:'Existing implementation needs inspection',tokens:1000,seconds:60},paths:[],tokens:5000,maxAssignments:1,deadline};
 return {one,actor,chat,owner,project,repo,p,hash,terms,deadline,director,coder,reviewer,mission,plan,contract,nodes,leaseProject,schedule,session,decide};
}

export async function assertUncommissionedSmartClaim(db){
 const c=await createUncommissionedResearchFixture(db);
 const {one,project,plan,mission,actor,chat}=c;
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const claims=[
  ['default','select claim_mission_work() c',[]],
  ['release','select claim_mission_work_release($1) c',['a'.repeat(40)]],
  ['epoch','select claim_mission_work_release_epoch($1,$2,$3) c',['a'.repeat(40),1,'dpl_OrdinaryClaimFixture']],
 ];
 const probe=async(action)=>{
  await db.query('savepoint smart_claim_probe');
  try{return await action();}finally{await db.query('rollback to savepoint smart_claim_probe');await db.query('release savepoint smart_claim_probe');}
 };
 const untouched=async()=>{
  const j=await one('select status,attempts,lease,lease_until from mission_assignments where id=$1',[plan.id]);
  assert.deepEqual(j,{status:'queued',attempts:0,lease:null,lease_until:null});
  assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[plan.id])).n,0);
 };
 assert.equal((await one('select count(*)::int n from project_worker_contracts where project_id=$1',[project])).n,0);
 for(const [name,sql,args] of claims){
  assert.equal((await one(sql,args)).c,null,name+' waits for immediate manager commissioning');await untouched();
  await probe(async()=>{
   const unrelated=randomUUID();
   await db.query('select create_mission($1,$2,$3,20,null)',[unrelated,'Inspect a separate ordinary objective',[c.p.team[1]]]);
   await db.query("select control_mission($1,'start')",[unrelated]);
   const claimed=(await one(sql,args)).c;
   assert.equal(claimed?.mission.id,unrelated,name+' does not starve unrelated work');await untouched();
  });
  await probe(async()=>{
   const scheduled=await c.schedule();assert.ok(scheduled?.missionId);
   const claimed=(await one(sql,args)).c;
   assert.equal(claimed?.mission.id,scheduled.missionId,name+' permits the manager to commission waiting work');
   assert.equal(claimed.mission.project_kind,'management');await untouched();
  });
  await probe(async()=>{
   await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);
   assert.equal((await one(sql,args)).c,null,name+' honors pause before commissioning');await untouched();
  });
 }
 const s=await c.session();
 await c.decide(s,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 for(const [name,sql,args] of claims){
  await probe(async()=>{
   await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);
   assert.equal((await one(sql,args)).c,null,name+' honors pause after commissioning');await untouched();
  });
  await probe(async()=>{
   await db.query("update mission_assignments set instruction='Uncommissioned alternate instruction' where id=$1",[plan.id]);
   await assert.rejects(()=>db.query(sql,args),/Worker instruction differs from SMART contract/);
  });
  await probe(async()=>{
   const claimed=(await one(sql,args)).c;
   assert.equal(claimed?.job.id,plan.id,name+' admits the genuinely commissioned plan');
   assert.equal(claimed.job.attempts,1);assert.equal(claimed.job.status,'running');
   assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[plan.id])).n,1);
  });
  await untouched();
 }
 console.log('UNCOMMISSIONED_SMART_CLAIM_NATIVE_PASS');
 const {assertUnstartedResearchResume}=await import('./assert-unstarted-research-resume.mjs');
 await assertUnstartedResearchResume(db);
 const {assertBoundReadonlySmartContext}=await import('./assert-bound-readonly-smart-context.mjs');
 await assertBoundReadonlySmartContext(db);
 const {assertManagementContextResume}=await import('./assert-management-context-resume.mjs');
 await assertManagementContextResume(db);
 if(process.env.KATIE_TEST_SMART_IDEMPOTENCY==='1'){
  const {assertDependencyReadySmartCommissioning}=await import('./assert-dependency-ready-smart-commissioning.mjs');
  await assertDependencyReadySmartCommissioning(db);
  await db.query('reset role');
  await db.query('commit');
  await new Promise(resolve=>{
   process.on('message',message=>{if(message?.kind==='smart-idempotency-finished')resolve();});
   process.send({kind:'smart-idempotency-ready'});
  });
  process.exit(0);
 }
}
