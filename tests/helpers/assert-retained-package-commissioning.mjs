import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {modules} from './load-project-modules.mjs';
import {installHistoricalStartMeasure} from './start-measure.mjs';

export async function retainedPackageFixture(db,c){
 const nativeResources=process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1';
 const p=(await c.one('select to_jsonb(p) p from work_projects p where id=$1',[c.project])).p;
 const task=(role,tokens,contextChars)=>({objective:role+' the approved controlled counter',deliverable:role+' immutable verified artifact',instruction:'Perform '+role+' against the approved controlled counter and retain exact verification evidence.',parentObjective:c.director.objective,capability:role==='development'?'development':'analysis',acceptance:[{criterion:'Complete approved counter behavior and visual contract',evidence:'Immutable source, executed checks and independent result'}],inventory:[{item:'Approved specification and full implementation evidence',contextChars}],estimate:{basis:'declared_inventory',rationale:'One bounded approved component and focused checks',uncertainty:'Actual implementation and verification evidence remain to be produced',tokens,seconds:60},paths:role==='development'?p.spec.allowedPaths.map(path=>path+'counter.mjs'):[],tokens,maxAssignments:role==='development'?2:1,deadline:c.deadline});
 return {action:'commission_package',workerId:c.coder.id,writerId:c.reviewer.id,reviewerId:c.reviewer.id,milestoneIndex:0,objective:p.objective,deliverables:['Approved controlled counter and focused verification'],interfaces:['Approved model and browser interfaces'],acceptance:['Complete approved counter contract passes'],dependencies:[],paths:p.spec.allowedPaths,tokens:nativeResources?180000:80000,ceilingMicrousd:nativeResources?50000000:1000000,deadline:c.deadline,maxAttempts:2,tasks:{development:task('development',nativeResources?90000:20000,68000),compose:task('compose',nativeResources?18000:10000,34000),review:task('review',nativeResources?22000:10000,50000)}};
}

export async function assertRetainedPackageCommissioning(db,c){
 const {project,one,install,snapshot,probe,leaseProject,sourceClaim:source,proposed,adapter,readMission}=c;
 // This historical chain predates the deployed lifecycle SMART function.
 // Install its exact unchanged production definition before the new baseline.
 const predecessor=readFileSync('supabase/migrations/20261201174500_lifecycle_request_admission.sql','utf8');
 const start=predecessor.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_contract'),end=predecessor.indexOf('end $function$;',start)+'end $function$;'.length;
 assert.ok(start>=0&&end>start);
 await db.query('reset role');await db.query(predecessor.slice(start,end));await db.query('set role service_role');
 const before=await snapshot();
 await db.query('reset role');await install('20261203233000_retained_package_commissioning.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installation preserves all source history and authority');
 const proof=async()=>(await one('select project_org_retained_package_proposal($1,$2) p',[project,source.job.id])).p;
 const expected=await proof();
 if(!expected)console.error('RETAINED_PACKAGE_PROOF_NULL',JSON.stringify({project:(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p,nodes:(await db.query('select * from project_organization_nodes where project_id=$1',[project])).rows,source:(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[source.job.id])).j}));
 assert.ok(expected,'Retained paid proposal has a deterministic executable correction');
 assert.equal(expected.scopedFailures,2);assert.equal(expected.failureLimit,2);assert.equal(expected.sourceAssignmentId,source.job.id);
 const corrected=structuredClone(proposed);corrected.writerId=c.coder.id;corrected.tasks.development.maxAssignments=1;corrected.tasks.development.inventory=expected.commands[0].tasks.development.inventory;
 assert.deepEqual(expected.commands,[corrected],'Only fixed role, assignment arithmetic and measured inventory change');
 assert.deepEqual(expected.sourceArtifactBindings.originalInventory,proposed.tasks.development.inventory);
 assert.ok(expected.developmentInputChars>0&&expected.developmentInputChars<16000);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update project_organization_authority set autonomous_execution=false where project_id=$1",[project]);
 await negative("update project_organization_scope_grants set paths=array['app/escape/'] where node_id=$1",[c.coder.id]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[c.reviewer.id]);
 await negative("update managed_agents set config=jsonb_set(config,'{development}','false') where id=$1",[c.coder.agent_id]);
 await negative('update mission_calls set provider_receipt=null where job_id=$1',[source.job.id]);
 await negative("update mission_calls set status='uncertain' where job_id=$1",[source.job.id]);
 await negative("update mission_assignments set payload=jsonb_set(payload,'{managementModelCheckpoint,response,hash}',to_jsonb(repeat('0',64))) where id=$1",[source.job.id]);
 for(const role of ['authenticated','anon']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/owner|scope|no rows/i));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const resumed=await snapshot();
 for(const table of ['agent_missions','mission_assignments','mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_exceptions'])assert.deepEqual(resumed[table],before[table],table+' unchanged by retained continuation');
 const receipt=resumed.project_events.find(e=>e.event==='resume'&&e.data.recovery==='deterministic-package-commissioning');assert.equal(receipt.data.sourceStateHash,expected.sourceStateHash);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/unavailable/));
 const scheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 await db.query("select finish_work_project($1,$2,'wait',$3)",[project,await leaseProject(),{detail:scheduled.detail??'Delegated organization management is progressing.'}]);
 const claim=(await one('select claim_mission_work() c')).c;
 assert.equal(claim.mission.id,scheduled.missionId);assert.notEqual(claim.job.id,source.job.id);assert.equal(claim.job.attempts,1);
 assert.equal(claim.job.payload.deterministicPackageCommissioning.sourceAssignmentId,source.job.id);
 const commands=async()=>(await one('select project_org_retained_package_commands($1,$2) p',[claim.job.id,claim.job.lease])).p;
 assert.deepEqual(await commands(),expected);
 await probe(async()=>{await db.query('reset role');await db.query('update managed_agents set version=version+1 where id=$1',[c.reviewer.agent_id]);await db.query('set role service_role');assert.equal(await commands(),null,'Changed accepted worker version cannot replay retained proof');});
 for(const reserve of ['reserve_mission_routing_call','reserve_mission_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[claim.job.id,claim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic package commissioning cannot purchase/));
 await probe(()=>assert.rejects(()=>db.query("update mission_assignments set payload=payload-'deterministicPackageCommissioning' where id=$1",[claim.job.id]),/SMART execution metadata/));
 await probe(()=>assert.rejects(()=>db.query("select project_org_decide($1,$2,'[{\"action\":\"ready\"}]')",[claim.job.id,claim.job.lease]),/Retained package command or authenticated source changed/));
 const rpc=async(name,args)=>name==='project_org_retained_package_commands'?(await one('select project_org_retained_package_commands($1,$2) p',[args.p_job,args.p_lease])).p:c.rpc(name,args);
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission,rpc}});
 await load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{throw Error('Retained package correction must not purchase inference');});
 const wp=(await one('select to_jsonb(p) p from project_work_packages p where project_id=$1',[project])).p;
 assert.ok(wp);assert.equal(wp.worker_id,c.coder.id);assert.equal(wp.writer_id,c.coder.id);assert.equal(wp.reviewer_id,c.reviewer.id);assert.equal(wp.max_attempts,2);
 const contracts=(await db.query('select * from project_worker_contracts where package_id=$1 order by role',[wp.id])).rows;
 assert.equal(contracts.length,3);assert.equal(contracts.find(x=>x.role==='development').contract.inventory[0].contextChars,expected.developmentInputChars);
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[claim.job.id])).n,0);
 const projectLease=await leaseProject(),p=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 let childData;
 // The worker measures the start before it makes it.
 await db.query('reset role');await installHistoricalStartMeasure(db);await db.query('set role service_role');
 const rpcMeasure=async(name,args)=>{
  assert.equal(name,'project_start_measure');
  return {data:(await one('select project_start_measure($1,$2,$3,$4) m',[args.p_project,args.p_kind,args.p_objective,args.p_evidence])).m,error:null};
 };
 const empty={rpc:rpcMeasure,from(){const q={select(){return q;},eq(){return q;},not(){return q;},in(){return q;},order(){return q;},limit(){return q;},returns(){return q;},then(ok,bad){return Promise.resolve({data:[],error:null}).then(ok,bad);}};return q;}};
 const projectRpc=async(name,args)=>{
  if(name==='claim_work_project')return p;
  if(name==='project_provider_mode')return false;
  if(name==='project_usage_metered')return false;
  if(name==='project_dispatch_recovery_candidates')return [];
  if(name==='project_org_schedule')return (await one('select project_org_schedule($1,$2) s',[project,projectLease])).s;
  if(name==='finish_work_project'){
   assert.equal(args.p_action,'child','Real project worker must advance the queued package');childData=args.p_data;
   return (await one('select finish_work_project($1,$2,$3,$4) ok',[args.p_id,args.p_lease,args.p_action,args.p_data])).ok;
  }
  throw Error('Unexpected project RPC '+name);
 };
 const worker=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>empty},
  '@/lib/projects/organization':{organizationProjectEvidence:load('@/lib/projects/organization').organizationProjectEvidence},
  '@/lib/projects/store':{projectRpc,projectRuns:async()=>[],milestoneEvidence:async()=>[]},
  '@/lib/projects/specification-recovery':{loadSpecificationRecovery:async()=>null},
  '@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},
  '@/lib/agents/development':{dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false},
 })('@/lib/projects/worker');
 assert.equal((await worker.runProjectBatch()).status,'processed','Real production worker constructs and dispatches development goal');
 assert.ok(childData);assert.equal(childData.objective.length,expected.developmentGoal.length,'Native prospective goal equals actual TypeScript goal length');
 assert.deepEqual(JSON.parse(JSON.stringify(childData.evidence.gameContract)),p.spec.game);
 assert.deepEqual(JSON.parse(JSON.stringify(childData.evidence.approvedMilestone.requirements)),p.spec.requirements);
 assert.equal(childData.evidence.approvedScopeHash,p.approved_hash);
 const development=(await one('select claim_mission_work() c')).c;assert.equal(development.job.role,'development');assert.equal(development.job.agent_id,c.coder.agent_id);
 const prepared=(await one('select prepare_mission_development($1,$2) input',[development.job.id,development.job.lease])).input;
 assert.equal(Array.from(prepared).length,expected.developmentInputChars,'Prospective native character count equals actual prepared developer input');
 assert.ok(prepared.includes(childData.objective));assert.ok(prepared.includes(corrected.tasks.development.instruction));
 const after=await snapshot();
 for(const table of ['agent_missions','mission_assignments','mission_calls','project_worker_contracts','project_worker_admissions'])for(const row of before[table])assert.deepEqual(after[table].find(x=>(x.id??x.assignment_id)===(row.id??row.assignment_id)),row,table+' historical row unchanged');
 for(const table of ['project_organization_authority','project_organization_exceptions'])assert.deepEqual(after[table],before[table]);
 assert.equal(await proof(),null,'Consumed package proposal cannot replay');
 console.log('RETAINED_PACKAGE_COMMISSIONING_PASS: retained paid response, exact deterministic corrections, owner/scope/receipt negatives, no paid management call, real TS decision, native package and three SMART grants, actual prepared developer input, both failed missions and all charges preserved');
 await (await import('./assert-ordinary-native-dispatch-wait.mjs')).assertOrdinaryNativeDispatchWait(db,{...c,development});
}
