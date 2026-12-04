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
 const claim=(await one('select claim_mission_work() c')).c;assert.equal(claim.mission.id,scheduled.missionId);
 assert.equal(claim.job.payload.deterministicPackageCommissioning.sourceAssignmentId,source.job.id);
 const commands=async()=>(await one('select project_org_retained_package_commands($1,$2) p',[claim.job.id,claim.job.lease])).p;
 const marked=await commands();assert.equal(marked.operation,'native-package-resource-repair');assert.deepEqual(marked.commands,[raw]);
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[claim.job.id,claim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/deterministic|retained|purchase/i));
 await probe(()=>assert.rejects(()=>db.query("select project_org_decide($1,$2,'[{\"action\":\"ready\"}]')",[claim.job.id,claim.job.lease]),/source|retained|command/i));
 const historicSource=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[source.job.id])).j;
 assert.deepEqual(historicSource,before.mission_assignments.find(j=>j.id===source.job.id));
 assert.equal(historicSource.status,'failed');assert.deepEqual(historicSource.payload.managementModelCheckpoint.response,response);
 return {claim,raw,response,source,history:before};
}
