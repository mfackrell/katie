import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {modules} from './load-project-modules.mjs';

// Run the paid six-call proposal through the exact deployed preflight, retain
// that failure, and reuse the established marked continuation with no model call.
export async function assertRetainedNativeResourceFloor(db,c){
 const {project,one,probe,install,leaseProject,manager,capacity,nativeCheckpoint}=c;
 const source=manager,proof=await capacity();
 const raw={action:'repair_package',packageId:proof.packageId,resources:{previousContractHash:proof.developmentContractHash,previousPackageHash:proof.packageContractHash,developmentTokens:145000,developmentCalls:6,packageTokens:235000,reason:'The denied 24533-token request follows four settled calls and 69310 conservative tokens. Continue implementation and genuine verification with cumulative resources while preserving completion, assessment, scope and deadline; remaining corrective work is uncertain.'}};
 const old=modules()('@/tests/fixtures/native-package-resources-before-call-floor');
 const detail='Native capacity correction must fit current delegated bounds and the measured request with protected reserves';
 assert.equal(proof.current.nativeCalls,8);assert.equal(proof.usage.calls,4);
 assert.throws(()=>old.nativePackageRepairCommand(proof,nativeCheckpoint,[raw]),error=>error.message===detail,'Exact production preflight rejects the paid six-call choice');
 assert.equal(old.nativePackageRepairCommand(proof,nativeCheckpoint,[{...raw,resources:{...raw.resources,developmentCalls:8}}]).resources.developmentTokens,145000,'Call floor is the only rejected resource dimension');
 const ids=[];
 for(const [reserve,operation,tokens,reserved] of [['reserve_mission_routing_call','routing',120,1000],['reserve_mission_routing_call','routing',90,1000],['reserve_mission_call','execution',27032,30000]]){
  const id=randomUUID();ids.push(id);
  assert.equal((await one('select '+reserve+'($1,$2,$3,$4,$5) ok',[source.job.id,source.job.lease,id,'openai:gpt-5.3-codex',reserved])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);
  await db.query('select finish_mission_call($1,$2,$3)',[id,tokens,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:tokens}}]);
 }
 await db.query('reset role');await db.query("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{observedAt}',to_jsonb(now())) where job_id=$1",[source.job.id]);await db.query('set role service_role');
 const callId=ids[2],text=JSON.stringify({commands:[raw]}),hash=createHash('sha256').update(text).digest('hex');
 const response={text,hash,callId,requestHash:'a'.repeat(64),provider:'openai',model:'gpt-5.3-codex',responseId:'synthetic-response-'+callId,requestId:'synthetic-request-'+callId,status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}],usage:{total_tokens:27032}};
 assert.equal((await one('select checkpoint_mission_management_response($1,$2,$3,$4,$5) ok',[source.job.id,source.job.lease,callId,response.requestHash,response])).ok,true);
 const {canonical}=modules()('@/lib/projects/contract');
 const responseCheckpoint=Object.fromEntries(['hash','callId','requestHash','responseId','requestId','provider','model','status'].map(key=>[key,response[key]]));
 const rejection={detail,managementCommandRejection:{code:'native_package_resources',action:'repair_package',reason:detail,targets:[],position:1,proposalHash:createHash('sha256').update(canonical([raw])).digest('hex'),priorAppointments:0,responseCheckpoint}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[source.job.id,source.job.lease,rejection])).ok,true);
 const failed=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(failed.blocked,'Project management cannot achieve its objective within bounded retry authority','Archive failure plus paid call-floor rejection retain the existing two-failure bound');
 // Prior fixture stages use wall-clock event ordering. Insert this new block
 // and its resume in actual order instead of reusing the transaction-start time.
 const eventDefault=(await one("select pg_get_expr(d.adbin,d.adrelid) expression from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where a.attrelid='public.project_events'::regclass and a.attname='created_at'")).expression;
 await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default clock_timestamp()');await db.query('set role service_role');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:failed.blocked}]);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/blocked|expired|unavailable/i));
 assert.equal((await one("select count(*)::int n from agent_missions where project_id=$1 and project_kind='management' and status='blocked' and project_evidence->>'previousMissionId'=$2",[project,source.mission.project_evidence.previousMissionId])).n,2);
 const before=await c.snapshot();
 await db.query('reset role');await install('20261204013500_retained_native_resource_floor.sql');await db.query('set role service_role');
 assert.deepEqual(await c.snapshot(),before,'Call-floor correction installs without mutating paid or authorized history');
 const retained=async()=>(await one('select project_org_retained_package_proposal($1,$2) p',[project,source.job.id])).p;
 const expected=await retained();
 if(!expected)writeFileSync('/tmp/katie-retained-native-resource-proof.json',JSON.stringify({snapshot:await c.snapshot(),source,raw},null,2));
 assert.ok(expected,'Exact paid six-call command has deterministic continuation proof');
 assert.equal(expected.operation,'native-package-resource-repair');assert.deepEqual(expected.commands,[raw]);
 assert.equal(expected.responseHash,hash);assert.equal(expected.sourceAssignmentId,source.job.id);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await retained(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update project_organization_scope_grants set paths=array['app/escaped/'] where node_id=$1",[c.coder.id]);
 await negative('update mission_calls set provider_receipt=null where id=$1',[callId]);
 await negative("update mission_calls set status='uncertain' where id=$1",[callId]);
 await negative("update mission_assignments set result=jsonb_set(result,'{managementCommandRejection,code}','\"invalid_batch\"') where id=$1",[source.job.id]);
 await negative("update benchmark_budget_calls set state='unresolved' where id=$1",[c.paid[0]]);
 for(const role of ['anon','authenticated']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>retained(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const after=await c.snapshot();
 for(const key of Object.keys(before).filter(key=>!['work_projects','project_events'].includes(key)))assert.deepEqual(after[key],before[key],key+' unchanged by retained-resource resume');
 for(const row of before.project_events)assert.deepEqual(after.project_events.find(event=>event.id===row.id),row,'Existing authority and failure receipts retained');
 const p0=before.work_projects.find(p=>p.id===project),p1=after.work_projects.find(p=>p.id===project);
 for(const key of ['deadline','token_allowance','max_cycles','max_missions','cycles','failures','approved_hash'])assert.deepEqual(p1[key],p0[key],key+' preserved');
 assert.equal(p1.active_mission_id,source.mission.project_evidence.previousMissionId,'Existing retained continuation returns to the same native execution checkpoint');
 const scheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.ok(scheduled.missionId,JSON.stringify(scheduled));
 let claim=(await one('select claim_mission_work() c')).c;assert.equal(claim.mission.id,scheduled.missionId);
 assert.equal(claim.job.payload.deterministicPackageCommissioning.sourceAssignmentId,source.job.id);
 const commands=async()=>(await one('select project_org_retained_package_commands($1,$2) p',[claim.job.id,claim.job.lease])).p;
 const marked=await commands();assert.equal(marked.operation,'native-package-resource-repair');assert.deepEqual(marked.commands,[raw]);
 claim=await assertRetainedTransportRetry(db,{...c,claim,marked});
 assert.deepEqual(await commands(),marked,'Explicit owner resume retains the exact original paid command and proof');
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[claim.job.id,claim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/deterministic|retained|purchase/i));
 await probe(()=>assert.rejects(()=>db.query("select project_org_decide($1,$2,'[{\"action\":\"ready\"}]')",[claim.job.id,claim.job.lease]),/source|retained|command/i));
 const historicSource=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[source.job.id])).j;
 assert.deepEqual(historicSource,before.mission_assignments.find(j=>j.id===source.job.id));
 assert.equal(historicSource.status,'failed');assert.deepEqual(historicSource.payload.managementModelCheckpoint.response,response);
 await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default '+eventDefault);await db.query('set role service_role');
 return {claim,raw,response,source,history:before};
}

// Reproduce the actual read-only HttpError, then consume the existing second
// job attempt. No new mission, model request, development cycle or authority.
async function assertRetainedTransportRetry(db,c){
 const {one,probe,install,project,claim,leaseProject}=c,migration='20261204020000_retained_package_transport_retry.sql';
 const failure={detail:'Server Error',diagnostic:{stage:'work',errorType:'HttpError',httpStatus:502,acceptedIssue:false}};
 const initial=await c.snapshot();
 const commandFor=job=>(one('select project_org_retained_package_commands($1,$2) p',[job.id,job.lease])).then(row=>row.p);
 const retryEvent=async()=>(await one("select to_jsonb(e) e from project_events e where project_id=$1 and event='retained_package_transport_retry' and data->>'assignmentId'=$2",[project,claim.job.id]))?.e;
 // Future generic-worker retry queues the same assignment and records its
 // first failure before reclaim. Roll back this branch before the live failure.
 await probe(async()=>{
  await db.query('reset role');await install(migration);await db.query('set role service_role');
  const diagnostics={predicate:(await one('select project_org_retained_transport_failure($1) ok',[failure])).ok,proof:await commandFor(claim.job),approval:c.approval,claim,offers:(await db.query('select to_jsonb(o) o from benchmark_lifecycle_proposals o where task_id=$1',[c.job.id])).rows.map(r=>r.o)};
  writeFileSync('/tmp/katie-retained-transport-precommit.json',JSON.stringify(diagnostics,null,2));
  assert.equal(diagnostics.predicate,true);assert.deepEqual(diagnostics.proof,c.marked);
  assert.ok(diagnostics.offers.every(offer=>offer.id===c.approval.developer_proposal_id),'Only the original consumed native proposal precedes the retry');
  assert.equal(diagnostics.offers.length,1,'Original consumed authority remains present and immutable');
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','queued',null,null) ok",[claim.job.id,claim.job.lease,failure])).ok,true);
  const saved=await retryEvent();assert.ok(saved,'Eligible automatic transport retry must retain an immutable failure event');assert.deepEqual(saved.data.result,failure);assert.equal(saved.data.priorAttempts,1);
  await db.query('reset role');await db.query('update mission_assignments set available_at=now() where id=$1',[claim.job.id]);await db.query('set role service_role');
  const next=(await one('select claim_mission_work() c')).c;assert.equal(next.job.id,claim.job.id);assert.equal(next.job.attempts,2);
  const nextProof=await commandFor(next.job);
  if(!nextProof)writeFileSync('/tmp/katie-retained-transport-reclaim.json',JSON.stringify({next,event:saved,snapshot:await c.snapshot()},null,2));
  assert.deepEqual(nextProof,c.marked,'Automatic existing retry retains native command authority');
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[next.job.id,next.job.lease,failure])).ok,true);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
  assert.equal((await one('select project_org_retained_package_commands($1,null) p',[next.job.id])).p,null,'Second failed attempt cannot authorize a third');
  await assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/blocked|expired|unavailable/i);
 });
 assert.deepEqual(await c.snapshot(),initial,'Automatic retry probe rolls back every execution record');
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[claim.job.id,claim.job.lease,failure])).ok,true);
 const stopped=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(stopped.blocked,'Project management cannot achieve its objective within bounded retry authority');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:stopped.blocked}]);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/blocked|expired|unavailable/i));
 const before=await c.snapshot();
 await db.query('reset role');await install(migration);await db.query('set role service_role');
 assert.deepEqual(await c.snapshot(),before,'Transport retry migration changes no paid, failed or authorized record');
 const eligible=async()=>(await one('select project_org_retained_package_commands($1,null) p',[claim.job.id])).p;
 assert.deepEqual(await eligible(),c.marked,'Actual zero-call HTTP502 failure admits only the retained paid decision');
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await eligible(),null,sql);});
 await negative("update mission_assignments set result=jsonb_set(result,'{diagnostic,httpStatus}','403') where id=$1",[claim.job.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{diagnostic,httpStatus}','402') where id=$1",[claim.job.id]);
 await negative('update mission_assignments set attempts=2 where id=$1',[claim.job.id]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative('update project_organization_authority set autonomous_execution=false where project_id=$1',[project]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 const firstRetryDefault=(await one("select pg_get_expr(d.adbin,d.adrelid) expression from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where a.attrelid='public.project_events'::regclass and a.attname='created_at'")).expression;
 // Seed the earlier invocation's receipt at insertion, so the elapsed-window
 // branch below cannot accidentally borrow a newer previous-attempt clock.
 await db.query('reset role');await db.query("alter table public.project_events alter column created_at set default now()-interval '47 minutes'");await db.query('set role service_role');
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default '+firstRetryDefault);await db.query('set role service_role');
 const after=await c.snapshot(),event=await retryEvent();
 assert.deepEqual(event.data.result,failure);assert.deepEqual(event.data.priorAssignment,before.mission_assignments.find(j=>j.id===claim.job.id));
 assert.deepEqual(event.data.priorMission,before.agent_missions.find(m=>m.id===claim.mission.id));
 assert.deepEqual(event.data.priorProject,before.work_projects.find(p=>p.id===project));assert.equal(event.data.priorAttempts,1);
 for(const table of Object.keys(before).filter(t=>!['work_projects','agent_missions','mission_assignments','project_events'].includes(t)))assert.deepEqual(after[table],before[table],table+' unchanged by same-job retry');
 for(const table of ['agent_missions','mission_assignments']){assert.equal(after[table].length,before[table].length,'No replacement '+table);for(const row of before[table].filter(r=>r.id!==(table==='agent_missions'?claim.mission.id:claim.job.id)))assert.deepEqual(after[table].find(r=>r.id===row.id),row);}
 for(const row of before.project_events)assert.deepEqual(after.project_events.find(e=>e.id===row.id),row,'Prior execution events remain unchanged');
 const oldProject=before.work_projects.find(p=>p.id===project),newProject=after.work_projects.find(p=>p.id===project);
 for(const key of ['active_mission_id','deadline','token_allowance','max_cycles','max_missions','cycles','failures','approved_hash'])assert.deepEqual(newProject[key],oldProject[key],key+' unchanged');
 const queued=after.mission_assignments.find(j=>j.id===claim.job.id);assert.equal(queued.status,'queued');assert.equal(queued.attempts,1);assert.deepEqual(queued.result,failure);
 for(const sql of ['update project_events set data=data where id=$1','delete from project_events where id=$1'])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[event.id]),/immutable|append-only/i);});
 assert.equal(await eligible(),null,'Existing retry receipt cannot be reused');
 const next=(await one('select claim_mission_work() c')).c;assert.equal(next.job.id,claim.job.id);assert.equal(next.mission.id,claim.mission.id);assert.equal(next.job.attempts,2);assert.deepEqual(next.job.result,failure);
 for(const key of ['calls','routing_calls','actual_tokens','reserved_tokens'])assert.equal(next.mission[key],0,'Read failure purchases no management inference');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[next.job.id])).n,0);
 console.log('RETAINED_NATIVE_RESOURCE_FLOOR_TRANSPORT_PASS: old exact502 terminal failure; future automatic queue and authenticated same-job resume; attempt1 preserved then claim2; immutable first failure; no new mission/coding cycle/paid call; denial and third attempt rejected');
 return assertRetainedTransportOwnerResume(db,{...c,claim:next,previousEvent:event,failure});
}

// A second read-only failure exhausts automatic retry. Only a new authenticated
// owner Resume can append another receipt; it never resets the failed attempts.
async function assertRetainedTransportOwnerResume(db,c){
 const {one,probe,install,project,claim,leaseProject,previousEvent,failure}=c;
 // This older fixture omitted the existing pause-aware watchdog wrapper.
 // Install its exact production predecessor before qualifying the new clock.
 await db.query('reset role');await install('20261028150650_project_paused_watchdog.sql');await db.query('set role service_role');
 const migration='20261204023000_authenticated_retained_transport_continuation.sql';
 const commandFor=job=>(one('select project_org_retained_package_commands($1,$2) p',[job.id,job.lease])).then(row=>row.p);
 const eligible=async()=>(await one('select project_org_retained_package_commands($1,null) p',[claim.job.id])).p;
 const events=async()=>(await db.query("select to_jsonb(e) e from project_events e where project_id=$1 and event='retained_package_transport_retry' and data->>'assignmentId'=$2 order by (data->>'priorAttempts')::integer",[project,claim.job.id])).rows.map(r=>r.e);
 assert.deepEqual(await commandFor(claim.job),c.marked);
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[claim.job.id,claim.job.lease,failure])).ok,true);
 const stopped=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(stopped.blocked,'Project management cannot achieve its objective within bounded retry authority');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:stopped.blocked}]);
 assert.equal(await eligible(),null,'The original two-attempt authority is exhausted');
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/blocked|expired|unavailable/i));
 // The completed-artifact clock predates the two read failures. Resuming the
 // same queued assignment must preserve it while honoring the new receipt.
 await db.query('reset role');await db.query("update work_projects set progress_since=now()-interval '46 minutes' where id=$1",[project]);await db.query('set role service_role');
 const before=await c.snapshot();
 assert.deepEqual(await events(),[previousEvent],'The first failed attempt receipt remains exact');
 await db.query('reset role');await install(migration);await db.query('set role service_role');
 assert.deepEqual(await c.snapshot(),before,'Owner Resume migration changes no paid, failed or authorized history');
 assert.deepEqual(await eligible(),c.marked,'Only the same zero-effect retained decision is eligible for explicit owner Resume');
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await eligible(),null,sql);});
 for(const status of [402,403])await negative("update mission_assignments set result=jsonb_set(result,'{diagnostic,httpStatus}',to_jsonb($2::integer)) where id=$1",[claim.job.id,status]);
 await negative('update mission_assignments set attempts=3 where id=$1',[claim.job.id]);
 await negative('update agent_missions set routing_calls=1 where id=$1',[claim.mission.id]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative('update project_organization_authority set autonomous_execution=false where project_id=$1',[project]);
 await negative("update project_organization_scope_grants set paths=array['app/escaped/'] where node_id=$1",[c.coder.id]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 for(const role of ['anon','authenticated']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>eligible(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 for(const sql of ['update project_events set data=data where id=$1','delete from project_events where id=$1'])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[previousEvent.id]),/immutable|append-only/i);});
 await probe(async()=>{
  await db.query('reset role');await install('20261204024500_retained_transport_watchdog.sql');
  // Set the negative fixture's clock at its original INSERT. Immutable retry
  // history is never edited to simulate passage of the authorized interval.
  await db.query("alter table public.project_events alter column created_at set default now()-interval '46 minutes'");await db.query('set role service_role');
  await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
  const expired=(await events()).find(e=>e.data.priorAttempts===2);assert.ok(expired);
  await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default now()');await db.query('set role service_role');
  assert.equal((await one("select $1::timestamptz<=now()-interval '45 minutes' expired",[expired.created_at])).expired,true);
  assert.equal((await one("select finish_work_project($1,$2,'wait',$3) ok",[project,await leaseProject(),{detail:'Waiting beyond the original receipt interval.'}])).ok,true);
  const p=(await one('select status,detail from work_projects where id=$1',[project]));assert.equal(p.status,'blocked');assert.match(p.detail,/No new completed artifact.*00:45:00/);
  assert.equal(await eligible(),null,'An expired receipt cannot continue the queued job');
  await assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/blocked|expired|unavailable/i);
 });
 assert.deepEqual(await c.snapshot(),before,'Elapsed receipt probe retains no new authority or history');
 const retryEventDefault=(await one("select pg_get_expr(d.adbin,d.adrelid) expression from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where a.attrelid='public.project_events'::regclass and a.attname='created_at'")).expression;
 // Distinct production transactions have advancing now() values. This single
 // transaction fixture establishes the same receipt-before-block order once.
 await db.query('reset role');await db.query("alter table public.project_events alter column created_at set default now()-interval '1 second'");await db.query('set role service_role');
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default now()');await db.query('set role service_role');
 const after=await c.snapshot(),receipts=await events();assert.equal(receipts.length,2);
 assert.deepEqual(receipts[0],previousEvent,'The original one-retry receipt is neither replaced nor rewritten');
 const event=receipts[1];assert.equal(event.data.priorAttempts,2);assert.equal(event.data.previousRetryId,previousEvent.id);
 assert.deepEqual(event.data.result,failure);assert.deepEqual(event.data.priorAssignment,before.mission_assignments.find(j=>j.id===claim.job.id));
 assert.deepEqual(event.data.priorMission,before.agent_missions.find(m=>m.id===claim.mission.id));
 assert.deepEqual(event.data.priorProject,before.work_projects.find(p=>p.id===project));assert.deepEqual(event.data.proof,previousEvent.data.proof);
 for(const table of Object.keys(before).filter(t=>!['work_projects','agent_missions','mission_assignments','project_events'].includes(t)))assert.deepEqual(after[table],before[table],table+' unchanged by explicit same-job owner Resume');
 for(const table of ['agent_missions','mission_assignments']){assert.equal(after[table].length,before[table].length,'No replacement '+table);for(const row of before[table].filter(r=>r.id!==(table==='agent_missions'?claim.mission.id:claim.job.id)))assert.deepEqual(after[table].find(r=>r.id===row.id),row);}
 for(const row of before.project_events)assert.deepEqual(after.project_events.find(e=>e.id===row.id),row,'Every prior event is immutable');
 const oldProject=before.work_projects.find(p=>p.id===project),newProject=after.work_projects.find(p=>p.id===project);
 for(const key of ['active_mission_id','deadline','token_allowance','max_cycles','max_missions','cycles','failures','approved_hash'])assert.deepEqual(newProject[key],oldProject[key],key+' preserved');
 const queued=after.mission_assignments.find(j=>j.id===claim.job.id);assert.equal(queued.status,'queued');assert.equal(queued.attempts,2);assert.deepEqual(queued.result,failure);
 assert.equal(await eligible(),null,'A consumed owner Resume receipt cannot authorize another execution');
 for(const sql of ['update project_events set data=data where id=$1','delete from project_events where id=$1'])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[event.id]),/immutable|append-only/i);});
 await assertRetainedTransportWatchdog(db,{...c,event,receipts,events,queued});
 const next=(await one('select claim_mission_work() c')).c;assert.equal(next.job.id,claim.job.id);assert.equal(next.mission.id,claim.mission.id);assert.equal(next.job.attempts,3);assert.deepEqual(next.job.result,failure);
 assert.deepEqual(await commandFor(next.job),c.marked,'Claim3 requires the second immutable receipt and exact retained native command');
 for(const priorAttempts of [3,4,'3',3.5])await probe(async()=>{
  const forged={...event.data,priorAttempts,previousRetryId:randomUUID(),priorAssignment:{...next.job,attempts:priorAttempts},priorMission:next.mission};
  await db.query("insert into project_events(project_id,event,data) values($1,'retained_package_transport_retry',$2)",[project,forged]);
  assert.equal(await commandFor(next.job),null,'A forged or skipped future chain cannot authenticate retained execution');
 });
 assert.deepEqual(await events(),receipts,'Negative chain probes rewrite no immutable receipt');
 for(const key of ['calls','routing_calls','actual_tokens','reserved_tokens'])assert.equal(next.mission[key],0,'The owner Resume purchases no management inference');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[next.job.id])).n,0);
 console.log('RETAINED_NATIVE_RESOURCE_OWNER_RESUME_PASS: actual second502 blocked; authenticated append-only owner Resume preserves both failure receipts and all attempts; claim3 same job; automatic retry limit unchanged; no new mission/coding cycle/paid call');
 await db.query('reset role');await db.query('alter table public.project_events alter column created_at set default '+retryEventDefault);await db.query('set role service_role');
 return next;
}

async function assertRetainedTransportWatchdog(db,c){
 const {one,probe,install,project,claim,leaseProject,event,receipts,events,queued}=c;
 const migration='20261204024500_retained_transport_watchdog.sql';
 const wait=async()=>assert.equal((await one("select finish_work_project($1,$2,'wait',$3) ok",[project,await leaseProject(),{detail:'Waiting for the already queued retained command.'}])).ok,true);
 const read=async()=>(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 const starting=await c.snapshot();
 await wait();
 const blocked=await read();assert.equal(blocked.status,'blocked');
 assert.equal(blocked.detail,'No new completed artifact or external execution transition for 00:45:00 in development. Work is blocked; saved results and charges are retained.','Reproduce the actual immediate post-Resume watchdog failure');
 assert.deepEqual((await one('select to_jsonb(j) j from mission_assignments j where id=$1',[claim.job.id])).j,queued,'The watchdog prevented claim3 without executing the queued job');
 assert.deepEqual(await events(),receipts,'The false watchdog block cannot replace either existing retry receipt');
 const before=await c.snapshot();
 await db.query('reset role');await install(migration);await db.query('set role service_role');
 assert.deepEqual(await c.snapshot(),before,'Watchdog correction rewrites no existing history');
 const pending=async()=>(await one('select project_org_retained_package_commands($1,null) p',[claim.job.id])).p;
 assert.deepEqual(await pending(),c.marked,'The already queued continuation retains its exact original command');
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await pending(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update project_organization_scope_grants set paths=array['app/escaped/'] where node_id=$1",[c.coder.id]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[claim.job.id]);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const after=await c.snapshot(),running=await read();assert.equal(running.status,'running');
 assert.deepEqual(await events(),receipts,'Finish the already-authorized Resume without appending another retry receipt');
 const audit=after.project_events.filter(e=>e.event==='retained_package_transport_watchdog_continued'&&e.data.transportRetryId===event.id);assert.equal(audit.length,1);
 assert.equal(audit[0].data.transportCreatedAt,event.created_at,'Continuation audit retains the original receipt clock');
 for(const table of Object.keys(before).filter(t=>!['work_projects','project_events'].includes(t)))assert.deepEqual(after[table],before[table],table+' unchanged while restoring the already queued continuation');
 for(const row of before.project_events)assert.deepEqual(after.project_events.find(e=>e.id===row.id),row,'Preserve the original Resume and false watchdog block');
 const original=starting.work_projects.find(p=>p.id===project);
 for(const key of ['active_mission_id','progress_since','progress_signature','deadline','token_allowance','max_cycles','max_missions','cycles','failures','approved_hash'])assert.deepEqual(running[key],original[key],key+' remains unchanged');
 for(let i=0;i<2;i++){await wait();const polled=await read();assert.equal(polled.status,'running','Existing retry receipt permits the queued continuation within its original interval');assert.equal(polled.progress_since,original.progress_since,'Polling does not reset the old completed-artifact clock');assert.deepEqual(await events(),receipts,'Polling does not replace the receipt clock');}
 assert.deepEqual((await one('select to_jsonb(j) j from mission_assignments j where id=$1',[claim.job.id])).j,queued,'The same attempt2 remains queued for its existing claim3');
 console.log('RETAINED_NATIVE_RESOURCE_WATCHDOG_PASS: actual immediate45m watchdog block reproduced; existing queued owner Resume restored without another receipt or attempt; polling preserves original artifact and receipt clocks; original claim3 remains executable');
}
