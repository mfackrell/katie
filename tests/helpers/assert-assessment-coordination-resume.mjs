import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './load-project-modules.mjs';
import {installHistoricalStartMeasure} from './start-measure.mjs';
import {VISUAL_PROFILES} from '../../scripts/project-visual-check.mjs';

// Called on the actual retained-source schema after its source/browser
// transition, before any assessment exists. All provider transport is absent.
export async function assertAssessmentCoordinationResume(db,{project}){
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 const get=async()=> (await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 const control=async()=>one("select pg_get_functiondef(oid) definition,proowner,prosecdef,proconfig,proacl::text acl from pg_proc where oid='public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure");
 const previousControl=await control();
 await db.query(readFileSync('supabase/migrations/20261128233000_assessment_coordination_resume.sql','utf8'));
 const updatedControl=await control();
 assert.deepEqual({...updatedControl,definition:undefined},{...previousControl,definition:undefined},'Existing control ownership/security/search path and permissions are preserved');
 const entry=" if p_action='status' then return to_jsonb(p);end if;";
 assert.ok(updatedControl.definition.endsWith(previousControl.definition.split(entry)[1]),'Existing control actions remain unchanged');
 const access=await one("select has_function_privilege('anon','public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)','execute') anon,has_function_privilege('authenticated','public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)','execute') authenticated,has_function_privilege('service_role','public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)','execute') service");
 assert.deepEqual(access,{anon:false,authenticated:false,service:true});
 const initial=await get();
 assert.equal(initial.profile,'game');assert.equal(initial.spec.game,undefined,'Historical approved plan has browser contract, without optional game rules');
 assert.equal(initial.phase,'assessment');assert.equal(initial.active_mission_id,null);
 const detail='Project coordination error: TypeError; Saved assessment adapter could not read the approved optional schema';
 for(let attempt=0;attempt<2;attempt++){
  const p=(await one('select claim_work_project() p')).p;assert.equal(p.id,project);
  assert.equal((await one("select finish_work_project($1,$2,'error',$3) ok",[project,p.lease,{detail,impediment:{kind:'blocked',step:'assessment',impediment:detail,attempted:['Read the saved approved evidence.'],minimumAction:'Correct the coordinator before resuming.'}}])).ok,true);
 }
 const failed=await get();assert.equal(failed.status,'failed');assert.equal(failed.active_mission_id,null);
 assert.equal(failed.repeated_errors,2);assert.equal(failed.detail,detail);
 if(process.env.KATIE_TEST_ACCEPTED_VISUAL_CORRECTION==='1'){
  const {assertAcceptedVisualCorrection}=await import('./assert-accepted-visual-correction.mjs');
  await assertAcceptedVisualCorrection(db,{project});
 }
 const history=async()=>({
  missions:(await db.query('select to_jsonb(m) v from agent_missions m where project_id=$1 order by id',[project])).rows,
  jobs:(await db.query('select to_jsonb(j) v from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by j.id',[project])).rows,
  runs:(await db.query('select to_jsonb(r) v from project_runs r where project_id=$1 order by ordinal',[project])).rows,
  calls:(await db.query('select to_jsonb(c) v from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by c.id',[project])).rows,
  requests:(await db.query('select to_jsonb(q) v from project_provider_requests q where project_id=$1 order by id',[project])).rows,
  events:(await db.query("select to_jsonb(e) v from project_events e where project_id=$1 and event<>'resume' order by id",[project])).rows,
 });
 const before=await history();
 const resume=async(actor=failed.actor_id,chat=failed.chat_id)=> (await one("select control_work_project($1,$2,$3,'resume') p",[project,actor,chat])).p;
 const negative=async(sql,args=[])=>{
  await db.query('savepoint failed_assessment_resume_negative');
  try{await assert.rejects(async()=>{await db.query(sql,args);await db.query('set local role service_role');await resume();});}
  finally{await db.query('rollback to savepoint failed_assessment_resume_negative');await db.query('release savepoint failed_assessment_resume_negative');}
  assert.equal((await get()).status,'failed');assert.deepEqual(await history(),before);
 };
 await negative("update work_projects set error_signature=md5('unrelated failure') where id=$1",[project]);
 await negative("update work_projects set repeated_errors=1 where id=$1",[project]);
 await negative("update work_projects set progress_signature=md5('another source') where id=$1",[project]);
 await negative("update work_projects set impediment=jsonb_set(impediment,'{step}','\"development\"') where id=$1",[project]);
 await negative("update work_projects set detail='An actual acceptance test failed' where id=$1",[project]);
 await negative("update work_projects set lease=$2,lease_until=now()+interval '1 minute' where id=$1",[project,randomUUID()]);
 await negative("update work_projects set preview=jsonb_set(preview,'{browserAcceptance,passed}','false') where id=$1",[project]);
 await negative("update work_projects set preview=jsonb_set(preview,'{browserAcceptance,statusId}','999999') where id=$1",[project]);
 await negative("update project_runs set binding=jsonb_set(binding,'{scopeHash}','\"different-scope\"') where project_id=$1 and kind='development'",[project]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update work_projects set max_missions=(select count(*) from agent_missions where project_id=$1) where id=$1",[project]);
 await negative("update work_projects set token_allowance=0 where id=$1",[project]);
 await negative("delete from project_events where project_id=$1 and event='failed'",[project]);
 await negative("insert into mission_assignments select (jsonb_populate_record(null::mission_assignments,to_jsonb(j)||jsonb_build_object('id',gen_random_uuid(),'job_key','duplicate-development'))).* from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1 and j.role='development' and j.status='completed'",[project]);
 await negative("update mission_assignments set result=jsonb_set(result,'{verification,reviewedHeadSha}','\"0000000000000000000000000000000000000000\"') where id=(select mission_assignments.id from mission_assignments join agent_missions m on m.id=mission_id where m.project_id=$1 and role='development' and mission_assignments.status='completed' limit 1)",[project]);
 await negative("update project_retest_production_release_gate set state='closed' where project_id=$1",[project]);
 await db.query('savepoint newer_development_source');
 try{
  const moved=await db.query("update project_runs set ordinal=(select max(ordinal)+1 from project_runs where project_id=$1),outcome=jsonb_build_object('head',repeat('0',40)) where id=(select id from project_runs where project_id=$1 and kind='development' and outcome->>'head' is distinct from $2 order by ordinal limit 1)",[project,failed.verified_sha]);
  assert.equal(moved.rowCount,1,'Actual historical development run supplies the newer failed/different source');
  await db.query('set local role service_role');
  await assert.rejects(resume(),/Only an unstarted assessment/,'An old matching head cannot hide a newer development run');
 }finally{await db.query('rollback to savepoint newer_development_source');await db.query('release savepoint newer_development_source');}
 assert.deepEqual(await history(),before);
 await db.query('savepoint wrong_recovery_owner');
 try{await db.query('set local role service_role');await assert.rejects(resume(randomUUID()));}
 finally{await db.query('rollback to savepoint wrong_recovery_owner');await db.query('release savepoint wrong_recovery_owner');}
 await db.query('set role service_role');
 const resumed=await resume();assert.equal(resumed.status,'running');
 const unchanged=p=>Object.fromEntries(Object.entries(p).filter(([key])=>!['status','detail','updated_at'].includes(key)));
 assert.deepEqual(unchanged(resumed),unchanged(failed),'Resume retains scope, budget, error counters, signatures, evidence and prior impediment');
 await db.query('reset role');assert.deepEqual(await history(),before,'Resuming coordination creates no mission, paid request, grant, or rewritten failure evidence');
 const event=await one("select data from project_events where project_id=$1 and event='resume' order by created_at desc,id desc limit 1",[project]);
 assert.equal(event.data.recovery,'unstarted-assessment-coordination');assert.equal(event.data.additionalPaidInference,0);
 await db.query('savepoint duplicate_resume');try{await assert.rejects(resume());}finally{await db.query('rollback to savepoint duplicate_resume');await db.query('release savepoint duplicate_resume');}

 // Run the real TypeScript coordinator against real PostgreSQL. Isolate the
 // unrelated maintenance fan-out and the separately qualified external visual
 // boundary. These deterministic visual results are fixture data, not evidence
 // that this historical candidate was rendered or independently image-reviewed.
 // In particular, never manufacture the coordinator's assessment payload or
 // alter the saved native review receipt to invent a screenshot judgment.
 const sourceRun=[...before.runs].reverse().find(({v})=>v.kind==='development'&&v.outcome?.head===initial.verified_sha)?.v;
 assert.ok(sourceRun?.outcome?.verification);
 let visualPass=false,visualCalls=0;
 const hash=value=>createHash('sha256').update(value).digest('hex');
 const visualFixture=passed=>({version:1,projectId:project,headSha:initial.verified_sha,
  contractHash:initial.preview.browserAcceptance.contractHash,deploymentId:initial.preview.deploymentId,
  statusId:initial.preview.statusId,url:initial.preview.url,checkedAt:'2026-11-28T12:00:00.000Z',
  independentReviewRequired:true,passed,profiles:VISUAL_PROFILES.map(profile=>({...profile,passed,
   controlsInspected:9,issues:passed?[]:[{code:'invisible-control',element:'button',detail:'Synthetic visual-boundary rejection; no real rendering claim.'}],
   screenshot:{file:profile.id+'.jpg',mimeType:'image/jpeg',bytes:4,sha256:hash(project+initial.verified_sha+profile.id)}}))});
 const visualBoundary=async(p,verification)=>{
  visualCalls++;
  assert.equal(p.id,project);assert.equal(p.verified_sha,initial.verified_sha);
  assert.equal(p.approved_hash,initial.approved_hash);assert.deepEqual(p.spec.finalContract,initial.spec.finalContract);
  assert.deepEqual(p.preview,initial.preview,'The exact saved deployed receipt reaches the visual boundary');
  assert.deepEqual(verification,sourceRun.outcome.verification,'The exact saved native receipt reaches the visual boundary');
  return {passed:visualPass,detail:visualPass?'Synthetic visual boundary accepted.':'Synthetic visual boundary rejected invisible controls before assessment.',visualAcceptance:visualFixture(visualPass)};
 };
 const ident=value=>{assert.match(value,/^[a-z_][a-z0-9_]*$/);return '"'+value+'"';};
 const query=table=>{
  let columns='*',filters=[],sorts=[],limit;
  const run=async(single=false)=>{
   const args=[];const where=filters.map(([column,operator,value])=>{
    if(operator==='is'||operator==='is not')return ident(column)+' '+operator+' null';
    args.push(value);return ident(column)+(operator==='in'?'=any($'+args.length+')':operator+'$'+args.length);
   });
   const selected=columns==='*'?'*':columns.split(',').map(ident).join(',');
   const sql='select '+selected+' from '+ident(table)+(where.length?' where '+where.join(' and '):'')+(sorts.length?' order by '+sorts.join(','):'')+(limit?' limit '+Number(limit):'');
   const data=(await db.query(sql,args)).rows;return {data:single?(data[0]??null):data,error:null};
  };
  const q={select(c='*'){columns=c;return q;},eq(c,v){filters.push([c,'=',v]);return q;},in(c,v){filters.push([c,'in',v]);return q;},is(c,v){filters.push([c,'is',v]);return q;},not(c,op,v){assert.equal(op,'is');filters.push([c,'is not',v]);return q;},order(c,o={ascending:true}){sorts.push(ident(c)+(o.ascending?' asc':' desc'));return q;},limit(n){limit=n;return q;},single(){return run(true);},maybeSingle(){return run(true);},returns(){return run();},then(resolve,reject){return run().then(resolve,reject);}};return q;
 };
 const rpc=async(name,args={})=>{
  if(name==='project_dispatch_recovery_candidates')return [];
  if(name==='project_org_accepted_assessment_visual_context')return null; // This legacy branch has no renewed owner assessment window.
  assert.ok(['claim_work_project','finish_work_project','project_provider_mode','project_org_schedule','project_start_measure'].includes(name),'Unexpected coordinator RPC '+name);
  const entries=Object.entries(args);return (await one('select '+ident(name)+'('+entries.map(([key],i)=>ident(key)+'=>$'+(i+1)).join(',')+') value',entries.map(([,v])=>v))).value;
 };
 const admin={from:query,rpc:async(name,args)=>({data:await rpc(name,args),error:null})};
 const load=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>admin},
  '@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>({claimed:0})},
  '@/lib/agents/development':{dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false},
  '@/lib/projects/visual-acceptance':{projectVisualAcceptance:visualBoundary},
 });
 // The coordinator measures the assessment before it starts it.
 await installHistoricalStartMeasure(db);
 const {runProjectBatch}=load('@/lib/projects/worker');
 await db.query('savepoint visual_rejection_before_assessment');
 try{
  await db.query('set local role service_role');
  assert.equal((await runProjectBatch()).status,'processed');
  const blocked=await get();assert.equal(blocked.status,'blocked');assert.equal(blocked.active_mission_id,null);
  assert.match(blocked.detail,/Synthetic visual boundary rejected invisible controls/);
  assert.deepEqual(blocked.preview,initial.preview,'Visual rejection preserves the original interaction receipt');
  assert.equal(blocked.approved_hash,initial.approved_hash);assert.deepEqual(blocked.spec,initial.spec);
  await db.query('reset role'); // Privileged read-only history audit; worker ran as service_role.
  const rejectedHistory=await history();
  for(const key of ['missions','jobs','runs','calls','requests'])assert.deepEqual(rejectedHistory[key],before[key],'Visual rejection creates no '+key);
  assert.equal(visualCalls,1);
 }finally{await db.query('rollback to savepoint visual_rejection_before_assessment');await db.query('release savepoint visual_rejection_before_assessment');}
 assert.equal((await get()).status,'running');assert.deepEqual(await history(),before);
 console.log('VISUAL_REJECTION_PREVENTS_ASSESSMENT_NATIVE_PASS');
 visualPass=true;
 await db.query('set role service_role');
 assert.equal((await runProjectBatch()).status,'processed');
 const assessed=await get();assert.ok(assessed.active_mission_id);
 const mission=await one('select project_kind,project_evidence from agent_missions where id=$1',[assessed.active_mission_id]);
 assert.equal(mission.project_kind,'assessment');assert.equal(mission.project_evidence.gameRules,undefined);
 assert.deepEqual(mission.project_evidence.approvedFinalContract,initial.spec.finalContract);
 assert.equal(mission.project_evidence.approvedScopeHash,initial.approved_hash);
 assert.equal(mission.project_evidence.finalIntegratedEvidence.head,initial.verified_sha);
 assert.deepEqual(mission.project_evidence.preview,initial.preview);
 assert.deepEqual(mission.project_evidence.visualAcceptance,visualFixture(true));
 assert.equal(mission.project_evidence.finalIntegratedEvidence.verification.reviewSettlement.receiptId,initial.preview.browserAcceptance?before.runs.at(-1).v.outcome.verification.reviewSettlement.receiptId:null);
 assert.equal((await runProjectBatch()).status,'processed');
 assert.equal((await get()).active_mission_id,assessed.active_mission_id,'Repeated coordinator tick cannot create a second assessment');
 assert.equal(visualCalls,2,'A waiting assessment does not trigger another external visual check');
 await db.query('reset role');
 // A real created assessment remains an attempt even if its active pointer is
 // cleared and its timestamp predates the current evidence. Its saved scope
 // and source prohibit reviving an earlier pass or buying another reviewer.
 await db.query('savepoint prior_assessment_attempt');
 try{
  await db.query("update agent_missions set status='blocked',created_at='2000-01-01' where id=$1",[assessed.active_mission_id]);
  await db.query("update work_projects set status='failed',active_mission_id=null,lease=null,lease_until=null,detail=$2,impediment=$3,error_signature=$4,repeated_errors=$5,progress_signature=$6 where id=$1",[project,failed.detail,failed.impediment,failed.error_signature,failed.repeated_errors,failed.progress_signature]);
  await db.query('set local role service_role');
  await assert.rejects(resume(),/Only an unstarted assessment/);
 }finally{await db.query('rollback to savepoint prior_assessment_attempt');await db.query('release savepoint prior_assessment_attempt');}
 assert.deepEqual((await history()).requests,before.requests,'Child coordination purchases no provider work');
 console.log('ASSESSMENT_COORDINATION_RESUME_NATIVE_PASS');
 return assessed.active_mission_id;
}
