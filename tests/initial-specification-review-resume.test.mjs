import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {selectionAssignments} from './helpers/selection-assignments.mjs';

const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
const hash=s=>createHash('sha256').update(s).digest('hex');
function fixture(){
 const id=randomUUID,project=id(),manager=id(),child=id(),principal=id(),writer=id(),reviewer=id(),managerAgent=id(),writerAgent=id(),reviewerAgent=id();
 const deadline=new Date(Date.now()+3600000).toISOString(),updatedAt=new Date().toISOString();
 const p={id:project,organization_version:1,status:'blocked',phase:'specification',active_mission_id:manager,updated_at:updatedAt,deadline,objective:'Deliver the complete requested game.',team:[writerAgent,reviewerAgent]};
 const team=[writerAgent,reviewerAgent].map(id=>({id,version:1,archived:false,config:{instructions:'Preserve approved requirements and inspect complete evidence.',maxInputChars:16000}}));
 const f=gameFixture(),text=JSON.stringify({name:'Counter',summary:'A controlled game',requirements:['Preserve requested behavior'],allowedPaths:f.allowedPaths,milestones:[{title:'Counter implementation',instruction:'Implement the approved behavior',contract:f.contract}],finalContract:f.contract,game:f.game});
 const compose={id:id(),mission_id:child,job_key:'compose',role:'compose',agent_id:writerAgent,status:'completed',attempts:1,instruction:'Compose the specification.',payload:{},dependencies:[],lease:null,lease_until:null,result:{text,provider:'openai',model:'gpt-5.3-codex',specificationNormalization:{expandedHash:hash(text),independentReviewRequired:true,operation:'canonical-validation-and-contract-expansion'}}};
 const review={id:id(),mission_id:child,job_key:'review',role:'review',agent_id:reviewerAgent,status:'queued',attempts:0,instruction:'Independently verify the complete candidate.',payload:{},dependencies:['compose'],lease:null,lease_until:null,result:null};
 const managerJob={id:id(),mission_id:manager,job_key:'manage',role:'work',agent_id:managerAgent,status:'failed',attempts:1,detail:overflow,payload:{organizationNodeId:principal},dependencies:[],result:{detail:overflow},lease:null,lease_until:null};
 const mission={id:child,project_id:project,project_kind:'specification',status:'running',objective:p.objective,deadline,team,project_evidence:{projectProfile:'game',reviewedResearch:{text:'Retain the complete approved research.',phase:'research',reviewedMissionId:id()},specificationBudget:{version:1}}};
 const coordinator={id:manager,project_id:project,project_kind:'management',status:'blocked',detail:overflow,calls:0,routing_calls:0,actual_tokens:0,reserved_tokens:0,project_evidence:{organizationNodeId:principal,previousMissionId:child}};
 const nodes=[{id:principal,project_id:project,agent_id:managerAgent,kind:'project_director',parent_id:null,status:'active',objective:p.objective,deadline},
  {id:writer,project_id:project,agent_id:writerAgent,kind:'worker',parent_id:principal,status:'active',tools:['analysis'],deadline},
  {id:reviewer,project_id:project,agent_id:reviewerAgent,kind:'worker',parent_id:principal,status:'active',tools:['analysis'],deadline}];
 const source={id:id(),project_id:project,manager_id:principal,worker_id:writer,target_assignment:compose.id,role:'compose',agent_version:1,contract:{parentObjective:p.objective}};
 const lease=id(),receipt=(operation,actual)=>({version:1,receipt:{id:id(),requestId:id(),responseStatus:'completed',operation,provider:'openai',model:'gpt-5.3-codex',usage:{total_tokens:actual}}});
 const calls=[{id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:00Z',status:'completed',reserved_tokens:5198,actual_tokens:3065,model:'openai:gpt-5.3-codex',provider_receipt:receipt('routing',3065)},
  {id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:01Z',status:'completed',reserved_tokens:26802,actual_tokens:19981,model:'openai:gpt-5.3-codex',provider_receipt:receipt('execution',19981)}];
 const rows={work_projects:[p],agent_missions:[coordinator,mission],mission_assignments:[managerJob,compose,review],project_organization_nodes:nodes,managed_agents:team,
  project_organization_assignments:[{assignment_id:managerJob.id,node_id:principal},{assignment_id:compose.id,node_id:writer},{assignment_id:review.id,node_id:reviewer}],project_worker_contracts:[source],mission_calls:calls};
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,v){selected=selected.filter(r=>v.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},limit(n){selected=selected.slice(0,n);return q;},returns(){return q;},maybeSingle(){single=true;return q;},single(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 let contextCalls=0,requestCalls=0,clockResult=null;const clockCalls=[];const helper=modules()('@/lib/missions/initial-specification-review-request');
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/missions/initial-specification-review-request':{...helper,initialSpecificationReviewRequest:(...args)=>{requestCalls++;return helper.initialSpecificationReviewRequest(...args);}},
  '@/lib/projects/management-context':{...modules()('@/lib/projects/management-context'),buildManagementDecisionContext:()=>{contextCalls++;throw Error('Unused management context must remain unavailable');}},
  '@/lib/missions/store':{rpc:async(name,args)=>{if(name==='project_management_context_checkpoint_clock'){clockCalls.push({name,args});return clockResult;}if(name==='mission_selection_assignments')return selectionAssignments(rows.mission_assignments,args.p_job);throw Error('Preflight cannot reserve, generate, or mutate');}},
 });
 return {p,rows,mission,coordinator,managerJob,compose,review,source,nodes,calls,clockCalls,setClock:value=>{clockResult=value;},run:()=>load('@/lib/projects/management-context-preflight').preflightManagementResume(p),stats:()=>({contextCalls,requestCalls})};
}

test('same authorized resume validates the complete fixed specification review without preparing unused management context',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows),result=await f.run();
 assert.equal(result,'management-context-preparation-v1:'+hash(JSON.stringify(['management-context-preparation-v1',f.p.id,f.p.status,f.p.active_mission_id,f.p.updated_at])));
 assert.deepEqual(f.stats(),{contextCalls:0,requestCalls:1});assert.equal(JSON.stringify(f.rows),before,'Source, failed coordinator, authority and paid history stay untouched');
});

test('changed candidate, phase, source authority, review lineage or authenticated receipt cannot use deterministic resume',async()=>{
 const cases=[
  f=>{f.compose.result.text+=' ';},
  f=>{f.mission.project_evidence.specificationRecovery={priorReviews:[{sourceJobId:randomUUID(),findings:'Unresolved prior finding'}]};},
  f=>{f.p.phase='research';},
  f=>{f.coordinator.project_evidence.previousMissionId=randomUUID();},
  f=>{f.rows.project_organization_assignments[2].node_id=f.nodes[1].id;},
  f=>{f.nodes[2].parent_id=randomUUID();},
  f=>{f.nodes[2].tools.push('development');},
  f=>{f.rows.managed_agents[1].version=2;f.mission.team=structuredClone(f.mission.team);f.mission.team[1].version=1;},
  f=>{f.source.contract.parentObjective='Different authority';},
  f=>{f.rows.project_worker_contracts.push({...f.source,id:randomUUID(),target_assignment:f.review.id,role:'review'});},
  f=>{f.calls[1].provider_receipt.receipt.usage.total_tokens++;},
  f=>{f.calls[0].lease=randomUUID();},
  f=>{f.managerJob.payload.deterministicReviewCommissioning={assignmentId:randomUUID(),checkpointMissionId:f.mission.id};},
  f=>{f.mission.deadline=new Date(Date.now()+1000).toISOString();},
  f=>{f.coordinator.calls=1;},
 ];
 for(const mutate of cases){const f=fixture();mutate(f);await assert.rejects(f.run());}
});

test('detached or unrelated coordinator still requires the existing management context preflight',async()=>{
 const f=fixture();f.coordinator.project_evidence.previousMissionId=null;
 await assert.rejects(f.run(),/Unused management context/);assert.deepEqual(f.stats(),{contextCalls:1,requestCalls:0});
});

test('dynamic evidence, retained findings and noninitial reviews fall back to the existing management preflight',async()=>{
 for(const mutate of [
  f=>{f.mission.objective='Audit the operational workflow and execution records.';},
  f=>{f.mission.objective+=modules()('@/lib/executive/source-handoff').EXECUTIVE_SOURCE_MARKER;},
  f=>{f.mission.project_evidence.specificationRecovery={priorReviews:[{sourceJobId:randomUUID(),findings:'Retain prior findings.'}]};},
  f=>{f.rows.mission_assignments.push({...f.review,id:randomUUID(),job_key:'revision',role:'revise'});},
  f=>{f.rows.mission_assignments.push({...f.review,id:randomUUID(),job_key:'prior_review',status:'completed'});},
 ]){
  const f=fixture();mutate(f);
  await assert.rejects(f.run(),/Unused management context/);
  assert.deepEqual(f.stats(),{contextCalls:1,requestCalls:0});
 }
});

function followupFixture(secondReview=false){
 const f=fixture();
 f.review.status='completed';f.review.attempts=1;
 f.review.result={verdict:'changes_requested',findings:['Retain the complete contract and correct the reported requirement.'],summary:'A correction is required.',checks:modules()('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:id!=='criterion:1',evidence:'Required contract correction.'}))};
 const revision={...f.compose,id:randomUUID(),job_key:'revision',role:'revise',status:'queued',attempts:0,result:null,instruction:'Correct the saved independent findings.',dependencies:['review']};
 const again={...f.review,id:randomUUID(),job_key:'review_again',status:'queued',attempts:0,result:null,instruction:'Independently verify the corrected candidate and all prior findings.',dependencies:['revision']};
 f.rows.mission_assignments.push(revision,again);
 f.rows.project_organization_assignments.push({assignment_id:revision.id,node_id:f.nodes[1].id},{assignment_id:again.id,node_id:f.nodes[2].id});
 f.rows.project_worker_contracts.push({...f.source,id:randomUUID(),target_assignment:f.review.id,worker_id:f.nodes[2].id,role:'review'});
 f.rows.mission_calls.push(...f.calls.slice(0,2).map(c=>({...structuredClone(c),id:randomUUID(),job_id:f.review.id})));
 if(secondReview){
  revision.status='completed';revision.attempts=1;revision.result=structuredClone(f.compose.result);
  f.rows.project_worker_contracts.push({...f.source,id:randomUUID(),target_assignment:revision.id,role:'revise'});
  f.rows.mission_calls.push(...f.calls.slice(0,2).map(c=>({...structuredClone(c),id:randomUUID(),job_id:revision.id})));
 }
 return {...f,revision,again};
}

test('existing correction and second review resume without unused management inference or history changes',async()=>{
 for(const second of [false,true]){
  const f=followupFixture(second),before=JSON.stringify(f.rows);
  assert.match(await f.run(),/^management-context-preparation-v1:/);
  assert.equal(f.stats().contextCalls,0);assert.equal(JSON.stringify(f.rows),before);
 }
});

test('follow-up resume requires exact dependencies, independent workers, existing SMARTs and settled receipts',async()=>{
 const mutations=[
  f=>{f.revision.dependencies=['compose'];},
  f=>{f.review.result.verdict='pass';},
  f=>{f.review.agent_id=f.compose.agent_id;},
  f=>{f.rows.project_worker_contracts[1].manager_id=randomUUID();},
  f=>{f.rows.mission_calls[3].provider_receipt.receipt.usage.total_tokens++;},
  f=>{f.revision.attempts=1;},
  f=>{f.revision.lease=randomUUID();},
  f=>{f.rows.project_worker_contracts.push({...f.source,id:randomUUID(),target_assignment:f.revision.id,role:'revise'});},
  f=>{f.managerJob.payload.deterministicReviewCommissioning={assignmentId:randomUUID(),checkpointMissionId:f.mission.id};},
 ];
 for(const mutate of mutations){const f=followupFixture();mutate(f);await assert.rejects(f.run());}
});


test('expired internal correction clock uses only the native-verified unused interval and leaves every saved record untouched',async()=>{
 for(const second of [false,true]){
  const f=followupFixture(second),now=Date.now();
  f.mission.deadline=new Date(now-60000).toISOString();if(second)f.mission.status='blocked';
  const clock={checkpointMissionId:f.mission.id,blockEventId:randomUUID(),previousDeadline:f.mission.deadline,
   deadline:new Date(now+600000).toISOString(),unusedMilliseconds:600000};
  f.setClock(clock);const before=JSON.stringify(f.rows);
  assert.match(await f.run(),/^management-context-preparation-v1:/);
  assert.equal(f.stats().contextCalls,0);assert.equal(JSON.stringify(f.rows),before);
  assert.deepEqual(JSON.parse(JSON.stringify(f.clockCalls)),[{name:'project_management_context_checkpoint_clock',args:{p_project:f.p.id,p_manager:f.coordinator.id,p_checkpoint:f.mission.id}}]);
 }
});

test('internal clock projection fails closed without an exact native receipt or within an expired authority',async()=>{
 for(const mutate of [
  (f,c)=>f.setClock(null),
  (f,c)=>{c.checkpointMissionId=randomUUID();},
  (f,c)=>{c.blockEventId='';},
  (f,c)=>{c.previousDeadline=new Date(Date.now()-120000).toISOString();},
  (f,c)=>{c.unusedMilliseconds=1000;},
  (f,c)=>{c.deadline=new Date(Date.now()+1000).toISOString();},
  (f,c)=>{c.deadline=new Date(Date.parse(f.p.deadline)+1000).toISOString();},
  (f,c)=>{f.nodes[2].deadline=new Date(Date.now()+1000).toISOString();},
 ]){
  const f=followupFixture(),now=Date.now();f.mission.deadline=new Date(now-60000).toISOString();
  const clock={checkpointMissionId:f.mission.id,blockEventId:randomUUID(),previousDeadline:f.mission.deadline,
   deadline:new Date(now+600000).toISOString(),unusedMilliseconds:600000};
  f.setClock(clock);mutate(f,clock);await assert.rejects(f.run(),/execution window is insufficient/);
  assert.equal(f.stats().contextCalls,0);
 }
});
