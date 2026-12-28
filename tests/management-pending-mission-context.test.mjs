import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

function fixture(phase='research'){
 const projectId=randomUUID(),deadline='2099-01-01T00:00:00Z';
 const principal={id:randomUUID(),agent_id:randomUUID(),project_id:projectId,kind:'project_director',parent_id:null,status:'active',objective:'Deliver the owner-approved modification',tools:['manage','analysis','development'],scope_paths:[],deadline};
 const developer={id:randomUUID(),agent_id:randomUUID(),project_id:projectId,kind:'worker',parent_id:principal.id,status:'active',objective:'Implement only approved work',tools:['analysis','development'],scope_paths:[],deadline};
 const reviewer={...developer,id:randomUUID(),agent_id:randomUUID(),objective:'Independently review actual work',tools:['analysis']};
 const team=[developer,reviewer].map(n=>({id:n.agent_id,config:{name:n.objective,maxInputChars:16000,research:true,development:n===developer}}));
 const mission={id:randomUUID(),project_id:projectId,project_kind:phase,status:'blocked',objective:'Read the preserved source and establish the change requirements before implementation.',deadline,repository_id:'repository',team,
  project_evidence:{existingSoftware:{repository:'owner/software',source:{sha:'preserved-source',files:[{path:'app/view.tsx',content:'Complete original source'}]},history:[{commit:'accepted-predecessor',result:'Independent acceptance remains valid'},{commit:'latest-source',result:'Last valid source checkpoint'}]},ownerObjective:'Fix the demonstrated visual defect and add the requested feature',phase}};
 const assignment={id:randomUUID(),mission_id:mission.id,agent_id:developer.agent_id,role:'plan',status:'queued',instruction:'Decompose the objective into bounded assignments',payload:{},dependencies:[]};
 const binding={assignment_id:assignment.id,node_id:developer.id,created_at:'2026-11-29T16:00:00Z'};
 const project={id:projectId,objective:'Fix the demonstrated visual defect and add the requested feature',team:team.map(a=>a.id),phase,deadline};
 const rows={work_projects:[project],project_organization_nodes:[principal,developer,reviewer],managed_agents:team,agent_missions:[mission],mission_assignments:[assignment],project_organization_assignments:[binding]};
 const queries=[],rpcCalls=[],rpcResults={};let modelCalls=0,seenInput,seenInstruction;
 const db={from(table){const filters=[];let columns='*',single=false,range;
  const q={select(value){columns=value;return q;},eq(key,value){filters.push({op:'eq',key,value});return q;},in(key,value){filters.push({op:'in',key,value});return q;},single(){single=true;return q;},order(){return q;},range(from,to){range=[from,to];return q;},then(ok){
   queries.push({table,columns,filters});
   let data=(rows[table]??[]).filter(row=>filters.every(f=>f.op==='eq'?row[f.key]===f.value:f.value.includes(row[f.key])));
   if(range)data=data.slice(range[0],range[1]+1);
   if(columns!=='*')data=data.map(row=>Object.fromEntries(columns.split(',').filter(key=>key in row).map(key=>[key,row[key]])));
   return Promise.resolve({data:single?data[0]??null:data,error:null}).then(ok);
  }};return q;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{rpcCalls.push({name,args});return name in rpcResults?rpcResults[name]:name==='project_provider_mode'?false:true;}}});
 const claim={mission:{id:randomUUID(),project_id:projectId,project_kind:'management',project_evidence:{organizationNodeId:principal.id},objective:'Manage this project.',calls:0},job:{id:randomUUID(),agent_id:principal.agent_id,role:'work',status:'running',instruction:'Manage the current project.',dependencies:[],lease:randomUUID(),payload:{organizationNodeId:principal.id}}};
 claim.job.mission_id=claim.mission.id;project.active_mission_id=claim.mission.id;
 rows.agent_missions.push(claim.mission);rows.mission_assignments.push(claim.job);
 rows.project_organization_assignments.push({assignment_id:claim.job.id,node_id:principal.id,created_at:'2026-11-30T01:00:00Z'});
 const preflight=()=>load('@/lib/projects/management-context-preflight').preflightManagementContext(projectId,principal.id);
 const run=()=>load('@/lib/projects/organization').executeManagementClaim(claim,async(_c,instruction,input)=>{modelCalls++;seenInput=input;seenInstruction=instruction;
  const smart={objective:'Inspect the retained source',deliverable:'Bounded source findings',instruction:assignment.instruction,parentObjective:principal.objective,capability:'analysis',acceptance:[{criterion:'Source inspected',evidence:'Source references'}],inventory:[{item:'Saved mission source',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'Bounded source inspection',uncertainty:'Source findings',tokens:1000,seconds:60},tokens:5000,maxAssignments:1,paths:[],deadline};
  return {text:JSON.stringify(instruction.includes('CURRENT DECISION: COMMISSION PENDING WORK')?[{action:'authorize_assignment',assignmentId:assignment.id,smart}]:[{action:'ready'}])};
 });
 return {projectId,principal,developer,reviewer,project,mission,assignment,binding,rows,queries,rpcCalls,rpcResults,load,run,preflight,claim,get modelCalls(){return modelCalls;},get input(){return seenInput;},get instruction(){return seenInstruction;}};
}

function retryFixture(oldDetail='An earlier management operation failed; its evidence remains required.'){
 const f=fixture(),missionId=randomUUID();
 f.rows.mission_assignments=f.rows.mission_assignments.filter(j=>j.id!==f.claim.job.id);
 f.rows.project_organization_assignments=f.rows.project_organization_assignments.filter(b=>b.assignment_id!==f.claim.job.id);
 const current={id:randomUUID(),mission_id:missionId,agent_id:f.principal.agent_id,role:'work',status:'failed',instruction:'Manage the current project.',payload:{organizationNodeId:f.principal.id},dependencies:[],detail:'Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.',result:{failure:'preserved preparation diagnostic'}};
 const previous={...current,id:randomUUID(),mission_id:randomUUID(),detail:oldDetail,result:{failure:'preceding failure remains unresolved'}};
 f.rows.mission_assignments.push(previous,current);
 f.rows.project_organization_assignments.push(
  {assignment_id:previous.id,node_id:f.principal.id,created_at:'2026-11-29T18:00:00Z'},
  {assignment_id:current.id,node_id:f.principal.id,created_at:'2026-11-30T01:54:00Z'},
 );
 f.project.active_mission_id=missionId;f.claim.mission.id=missionId;f.claim.job.id=current.id;
 return {...f,current,previous,f,projected:()=>f.load('@/lib/projects/management-context-preflight').preflightManagementContext(f.projectId,f.principal.id,false,false,undefined,current.id)};
}

test('retry preflight selects the next claimed context including the preceding failed manager without changing durable evidence',async()=>{
 const {f,current,previous,projected}=retryFixture(),before=JSON.stringify(f.rows);
 const report=await projected();assert.equal(report.inputLimit,96000);assert.equal(JSON.stringify(f.rows),before);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 assert.ok(f.queries.some(q=>q.table==='mission_assignments'&&q.columns.includes('result')&&q.filters.some(filter=>filter.op==='in'&&filter.value.includes(previous.id))),'previous failure is fetched after status projection');
 current.status='running';await f.run();
 assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'),'preflight matches the actual native management assembler after claim');
 assert.ok(f.input.includes('preserved preparation diagnostic'));assert.ok(f.input.includes('preceding failure remains unresolved'));
});

function pausedClockFixture(){
 const retry=retryFixture();
 retry.f.project.status='paused';retry.f.claim.mission.project_evidence.previousMissionId=retry.f.mission.id;
 retry.f.mission.deadline='2026-11-30T03:52:01.156213+00:00';
 return retry;
}

test('paused research recovery bounds the complete future context without fabricating an exact clock hash',async()=>{
 const {f,current,previous,projected}=pausedClockFixture(),before=JSON.stringify(f.rows);
 const module=f.load('@/lib/projects/management-context'),build=module.buildManagementDecisionContext;
 let captured,raw;module.buildManagementDecisionContext=(input,limit)=>{captured=input;raw=build(input,limit);return raw;};
 const report=await projected(),sizingInput=captured,sizing=JSON.parse(raw);
 assert.equal(report.inputLimit,96000);assert.equal(report.sha256,null);assert.equal(report.capacityBound.kind,'paused-research-clock');
 assert.equal(report.capacityBound.checkpointMissionId,f.mission.id);assert.equal(report.capacityBound.rawChars,raw.length);
 assert.equal(report.chars,raw.length+40-JSON.stringify(f.mission.deadline).length);
 assert.equal(sizing.pendingWorkerMissions[0].status,'running');assert.equal(sizing.pendingWorkerMissions[0].deadline,f.mission.deadline);
 assert.deepEqual(sizing.pendingWorkerMissions[0].projectEvidence,f.mission.project_evidence);
 assert.equal(sizing.evidence.find(e=>e.id===current.id).status,'running');assert.ok(sizing.evidence.some(e=>e.id===previous.id));
 assert.equal(sizing.evidence.find(e=>e.id===f.assignment.id).status,'queued','No worker assignment is revived or consumed');
 assert.equal(sizing.principal.objective,f.principal.objective);assert.equal(sizing.project.deadline,f.project.deadline);
 assert.equal(JSON.stringify(f.rows),before);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 f.mission.status='running';const beforeSweep=await projected();assert.equal(beforeSweep.chars,report.chars);assert.equal(beforeSweep.sha256,null);f.mission.status='blocked';
 // Compare complete serialized projections, independently of timestamp-sensitive
 // exact-value deduplication, across finite PostgreSQL timestamp text shapes.
 for(const deadline of ['2026-11-30T05:47:12+00:00','2026-11-30T05:47:12.123456+00:00','294276-12-31T23:59:59.999999+00:00']){
  const actualInput={...sizingInput,pendingMissions:sizingInput.pendingMissions.map(m=>m.id===f.mission.id?{...m,deadline}:m)};
  const actualRaw=build(actualInput,Number.MAX_SAFE_INTEGER);assert.ok(actualRaw.length<=report.chars);
  const restored=JSON.parse(actualRaw);restored.pendingWorkerMissions[0].deadline=f.mission.deadline;assert.deepEqual(restored,sizing);
  assert.ok(build(actualInput,report.inputLimit).length<=report.chars);
 }
 current.status='running';f.mission.status='running';f.mission.deadline='2026-11-30T05:47:12.123456+00:00';
 await f.run();assert.ok(f.input.length<=report.chars,'Actual management runtime fits the independently bounded envelope');
});

test('paused initial manager retry without a predecessor preserves exact runtime context',async()=>{
 for(const previous of [undefined,null]){
  const {f,current,projected}=retryFixture();f.project.status='paused';f.claim.mission.project_evidence.previousMissionId=previous;
  const report=await projected();assert.equal(report.capacityBound,undefined);assert.match(report.sha256,/^[a-f0-9]{64}$/);
  current.status='running';await f.run();assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'));
 }
});

test('paused recovery preserves exact context semantics for an already completed predecessor',async()=>{
 const {f,current,projected}=pausedClockFixture();f.mission.status='completed';f.mission.deadline=f.project.deadline;f.assignment.status='completed';
 const report=await projected();assert.equal(report.capacityBound,undefined);assert.match(report.sha256,/^[a-f0-9]{64}$/);
 current.status='running';await f.run();assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'));
 assert.equal(JSON.parse(f.input).pendingWorkerMissions.length,0);
});

test('paused clock capacity rejects raw evidence overflow even when the saved repeated values compact',async()=>{
 const {f,current,projected}=pausedClockFixture();
 const repeated='Complete preserved repeated evidence '+ 'x'.repeat(49000);
 f.mission.project_evidence.duplicateA=repeated;f.mission.project_evidence.duplicateB=repeated;
 const ordinary=await f.preflight();assert.ok(ordinary.chars<96000,'Existing exact compaction still fits saved state');
 await assert.rejects(projected(),/exceeds bounded context/);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 assert.equal(current.status,'failed');assert.equal(f.mission.status,'blocked');
});

test('paused clock capacity reserves timestamp growth even when the saved raw projection exactly fills the ceiling',async()=>{
 const {f,projected}=pausedClockFixture();f.mission.project_evidence.capacityPadding='x';
 const measured=await projected();
 f.mission.project_evidence.capacityPadding='x'.repeat(1+measured.inputLimit-measured.capacityBound.rawChars);
 const ordinary=await f.preflight();assert.ok(ordinary.chars<=96000);
 await assert.rejects(projected(),/exceeds bounded context/);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
});

test('paused research capacity projection refuses missing or altered checkpoint bindings before mutation',async()=>{
 for(const change of [
  f=>{f.claim.mission.project_evidence.previousMissionId='';},
  f=>{f.claim.mission.project_evidence.previousMissionId=randomUUID();},
  f=>{f.mission.deadline='not a saved timestamp';},
  f=>{f.mission.project_id=randomUUID();},
  f=>{f.mission.project_kind='specification';},
 ]){
  const {f,projected}=pausedClockFixture();change(f);
  await assert.rejects(projected(),/checkpoint|pending mission/);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 }
});

test('retry preflight refuses when the current failed state fits but the next claimed evidence exceeds the same bound',async()=>{
 const {f,projected}=retryFixture('Required historical diagnostic: '+'x'.repeat(97000));
 const failedState=await f.preflight();assert.ok(failedState.chars<96000);
 await assert.rejects(projected(),/exceeds bounded context/);assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
});

test('retry preflight binds the saved failed job to its exact current project and management principal',async()=>{
 for(const change of [
  ({current})=>{current.status='completed';},
  ({current})=>{current.role='plan';},
  ({current})=>{current.agent_id=randomUUID();},
  ({current})=>{current.payload.organizationNodeId=randomUUID();},
  ({f})=>{f.project.active_mission_id=randomUUID();},
  ({f})=>{f.claim.mission.project_evidence.organizationNodeId=randomUUID();},
  ({f,current})=>{f.rows.project_organization_assignments.find(b=>b.assignment_id===current.id).node_id=f.developer.id;},
 ]){
  const fixture=retryFixture();change(fixture);await assert.rejects(fixture.projected(),/retry (binding|assignment) changed|retry mission principal changed/);
  assert.equal(fixture.f.modelCalls,0);assert.equal(fixture.f.rpcCalls.length,0);
 }
});

test('management preflight derives scoped runtime capacity while unrelated diagnostics and workers retain 48k',async()=>{
 const f=fixture(),budget=f.load('@/lib/missions/request-budget');
 assert.equal((await f.preflight()).inputLimit,budget.missionInputLimit(f.claim));
 assert.equal((await f.preflight()).inputLimit,96000);
 f.claim.mission.project_evidence={};assert.equal((await f.preflight()).inputLimit,48000);
 f.project.active_mission_id=null;assert.equal((await f.preflight()).inputLimit,48000);
 const diagnostic=await f.load('@/lib/projects/management-context-preflight').preflightManagementContext(f.projectId,f.principal.id,false,false,120000);
 assert.equal(diagnostic.inputLimit,120000,'explicit read-only diagnostic ceilings remain available');
 assert.equal(budget.missionInputLimit({mission:f.mission,job:f.assignment}),48000);
});

for(const phase of ['research','specification','assessment'])test(`${phase}: preflight and runtime use the same complete bound mission context before coding scope exists`,async()=>{
 // The read-only evidence ceiling applies to a running lifecycle mission.
 const f=fixture(phase);f.mission.status='running';const before=JSON.stringify(f.rows);
 const preflight=await f.preflight();assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 assert.equal(preflight.chars,f.input.length);assert.equal(preflight.inputLimit,96000);
 const ctx=JSON.parse(f.input),pending=ctx.pendingWorkerMissions;
 assert.equal(pending.length,1);assert.equal(pending[0].id,f.mission.id);assert.equal(pending[0].phase,phase);
 assert.equal(pending[0].objective,f.mission.objective);assert.deepEqual(pending[0].projectEvidence,f.mission.project_evidence);
 assert.deepEqual(pending[0].assignmentIds,[f.assignment.id]);assert.deepEqual(pending[0].teamIds,f.mission.team.map(a=>a.id));
 assert.equal(pending[0].measuredSourceChars.projectEvidence,JSON.stringify(f.mission.project_evidence).length);
 const policy=pending[0].smartContextPolicy;
 assert.equal(policy.boundReadOnlyLimitChars,f.load('@/lib/missions/request-budget').DEFAULT_MISSION_INPUT_LIMIT);
 assert.deepEqual(policy.targetAssignmentIds,[f.assignment.id]);
 assert.equal(policy.formula,'length(SMART::jsonb::text) + SUM(inventory[].contextChars) <= boundReadOnlyLimitChars');
 assert.match(policy.applicability,/Conditional authorize_assignment ceiling only, with no package or organization-work binding/);
 assert.match(policy.applicability,/This projection is not admission/);
 assert.match(policy.accounting,/saved worker maxInputChars raw task limit is unchanged/);
 assert.match(policy.accounting,/no additional tokens, spending, deadline or attempts/);
 assert.deepEqual(ctx.organization.map(n=>n.scope_paths),[[],[]]);
 assert.match(f.instruction,/Research, specification and assessment are read-only lifecycle work and may use paths:\[\]/);
 assert.match(f.instruction,/assignment instruction alone is not its objective/);
 assert.match(f.instruction,/smart.parentObjective EXACTLY/);
 assert.match(f.instruction,/Resolve only your assigned open exceptions with actual completed subordinate assignment evidence/);
 const missionReads=f.queries.filter(q=>q.table==='agent_missions'&&q.filters.some(f=>f.op==='in'));
 const reads=missionReads.filter(q=>q.columns.includes('objective'));assert.equal(reads.length,2);
 for(const q of reads){assert.deepEqual(JSON.parse(JSON.stringify(q.filters)),[{op:'eq',key:'project_id',value:f.projectId},{op:'in',key:'id',value:[f.mission.id]}]);}
 // Each assembly also reads which mission every selected result belongs to: identity and status, never a body.
 const provenance=missionReads.filter(q=>!q.columns.includes('objective'));assert.equal(provenance.length,2);
 for(const q of provenance){assert.equal(q.columns,'id,project_id,project_kind,status');assert.deepEqual(JSON.parse(JSON.stringify(q.filters[0])),{op:'eq',key:'project_id',value:f.projectId});}
 assert.equal(JSON.stringify(f.rows),before,'Context projection must not mutate saved authority or evidence');
 assert.equal(f.modelCalls,1);assert.equal(f.rpcCalls.filter(c=>c.name==='project_org_decide').length,1);
});

test('multiple pending assignments share their complete mission evidence once, while separate missions remain distinct',async()=>{
 const f=fixture();
 const review={...f.assignment,id:randomUUID(),agent_id:f.reviewer.agent_id,role:'review',dependencies:[f.assignment.id]};
 const second={...f.mission,id:randomUUID(),objective:'Second separately saved research objective',project_evidence:{source:'Second preserved source'}};
 const secondJob={...f.assignment,id:randomUUID(),mission_id:second.id};
 f.rows.agent_missions.push(second);f.rows.mission_assignments.push(review,secondJob);
 f.rows.project_organization_assignments.push({assignment_id:review.id,node_id:f.reviewer.id},{assignment_id:secondJob.id,node_id:f.developer.id});
 const report=await f.preflight();await f.run();assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'));
 const pending=JSON.parse(f.input).pendingWorkerMissions;assert.equal(pending.length,2);
 assert.deepEqual(pending.find(m=>m.id===f.mission.id).assignmentIds.sort(),[f.assignment.id,review.id].sort());
 assert.deepEqual(pending.find(m=>m.id===second.id).projectEvidence,second.project_evidence);
 assert.equal(f.input.split('Complete original source').length-1,1,'Full source belongs to the mission, not each assignment');
});

for(const [name,change,error] of [
 ['missing mission',f=>f.rows.agent_missions=f.rows.agent_missions.filter(m=>m.id!==f.mission.id),/pending mission project binding/],
 ['wrong project',f=>f.mission.project_id=randomUUID(),/pending mission project binding/],
 ['wrong phase',f=>f.mission.project_kind='development',/pending mission phase binding/],
 ['wrong assigned worker',f=>f.assignment.agent_id=f.reviewer.agent_id,/pending assignment worker mismatch/],
 ['worker outside mission roster',f=>f.mission.team=[f.mission.team[1]],/pending mission worker roster/],
 ['missing bound mission id',f=>delete f.assignment.mission_id,/pending assignment mission/],
 ['missing mission objective',f=>f.mission.objective='',/pending mission objective/],
])test(`${name}: context refusal happens before inference or a management decision`,async()=>{
 const f=fixture();change(f);
 await assert.rejects(f.preflight(),error);await assert.rejects(f.run(),error);
 assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.filter(c=>c.name==='project_org_decide').length,0);
});

test('large source and predecessor history stay complete while they fit; what has no room is named at its durable source',async()=>{
 const f=fixture();f.mission.project_evidence.existingSoftware.source.files[0].content='Source retained in full: '+'x'.repeat(23000);
 const report=await f.preflight();assert.ok(report.chars>23000&&report.chars<96000);await f.run();
 assert.deepEqual(JSON.parse(f.input).pendingWorkerMissions[0].projectEvidence,f.mission.project_evidence);
 const before=f.modelCalls;f.mission.project_evidence.existingSoftware.history.push({commit:'required-large-predecessor',source:'y'.repeat(96000)});
 const larger=await f.preflight();assert.ok(larger.chars<=96000);await f.run();assert.equal(f.modelCalls,before+1);
 const named=JSON.parse(f.input).pendingWorkerMissions[0].projectEvidence.existingSoftware;
 assert.equal(named.representation,'saved-body-reference');assert.deepEqual(named.source,{table:'agent_missions',id:f.mission.id,column:'project_evidence',field:'existingSoftware'});
});

test('development work keeps its existing package context and input limits',async()=>{
 const f=fixture('development');f.rows.agent_missions=f.rows.agent_missions.filter(m=>m.id===f.claim.mission.id);
 await f.preflight();await f.run();
 assert.deepEqual(JSON.parse(f.input).pendingWorkerMissions,[]);
 const missionReads=f.queries.filter(q=>q.table==='agent_missions'&&q.filters.some(f=>f.op==='in'));
 assert.equal(missionReads.filter(q=>q.columns.includes('objective')).length,0,'no pending mission source is read');
 assert.deepEqual(missionReads.map(q=>q.columns),['id,project_id,project_kind,status','id,project_id,project_kind,status'],'only the provenance of selected results is read, once per assembly');
 const budget=f.load('@/lib/missions/request-budget');assert.equal(budget.DEFAULT_MISSION_INPUT_LIMIT,48000);
 assert.equal(budget.missionInputLimit({mission:{},job:{role:'plan'}}),48000);
 assert.equal(f.mission.team[0].config.maxInputChars,16000);
});

for(const [role,payload,permitted] of [
 ['plan',{},true],['compose',{},true],['review',{},true],['revise',{},true],
 ...['analysis','research','writing','repository_review'].map(capability=>['work',{capability},true]),
 ['development',{},false],['work',{capability:'development'},false],['work',{},false],
 ['plan',{development_input:null},false],['review',{reviewModelCheckpoint:{}},false],
])test(`48k policy is conditional and restricted to read-only target role=${role}, payload=${JSON.stringify(payload)}`,async()=>{
 const f=fixture();f.mission.status='running';f.assignment.role=role;f.assignment.payload=payload;
 const preflight=await f.preflight();await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 const pending=JSON.parse(f.input).pendingWorkerMissions[0];
 assert.equal(Boolean(pending.smartContextPolicy),permitted);
 if(permitted){assert.deepEqual(pending.smartContextPolicy.targetAssignmentIds,[f.assignment.id]);assert.equal(pending.smartContextPolicy.boundReadOnlyLimitChars,48000);}
 else assert.equal(JSON.stringify(pending).includes('48000'),false);
 assert.equal(f.mission.team[0].config.maxInputChars,16000);
});

test('a blocked lifecycle mission outside its window offers no read-only ceiling and states the worker limit',async()=>{
 const f=fixture();
 const preflight=await f.preflight();await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 const pending=JSON.parse(f.input).pendingWorkerMissions[0];
 assert.equal(pending.status,'blocked');assert.equal(pending.smartContextPolicy,undefined);
 assert.deepEqual(pending.applicableContextLimits.map(l=>[l.assignmentId,l.limitChars]),[[f.assignment.id,16000]]);
 assert.match(pending.applicableContextLimits[0].reason,/not running within its window/);
 assert.equal(JSON.stringify(pending).includes('48000'),false);
 assert.equal(f.rpcCalls.some(c=>c.name==='project_org_mission_reopenable'),false,'no managed mission, nothing to ask');
});

for(const reopenable of [true,false])test(`a blocked lifecycle mission ${reopenable?'stopped only by its own window keeps':'the database does not reopen gets no'} read-only ceiling, in preflight and runtime alike`,async()=>{
 const f=fixture();f.project.status='running';f.claim.mission.project_evidence.previousMissionId=f.mission.id;
 f.rpcResults.project_org_mission_reopenable=reopenable;f.rpcResults.project_org_attention=[];
 const preflight=await f.preflight();
 assert.deepEqual(f.rpcCalls,[{name:'project_org_mission_reopenable',args:{p_mission:f.mission.id}}]);
 await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 assert.equal(f.rpcCalls.filter(c=>c.name==='project_org_mission_reopenable').length,2);
 const pending=JSON.parse(f.input).pendingWorkerMissions[0];
 if(reopenable){
  assert.deepEqual(pending.smartContextPolicy.targetAssignmentIds,[f.assignment.id]);
  assert.equal(pending.smartContextPolicy.boundReadOnlyLimitChars,48000);assert.equal(pending.applicableContextLimits,undefined);
 }else{
  assert.equal(pending.smartContextPolicy,undefined);
  assert.deepEqual(pending.applicableContextLimits.map(l=>[l.assignmentId,l.limitChars]),[[f.assignment.id,16000]]);
 }
});

test('only dependency-ready targets of a running mission are offered the read-only ceiling',async()=>{
 const f=fixture();f.mission.status='running';
 const waiting={...f.assignment,id:randomUUID(),agent_id:f.reviewer.agent_id,role:'review',dependencies:['composition']};
 f.rows.mission_assignments.push(waiting);f.rows.project_organization_assignments.push({assignment_id:waiting.id,node_id:f.reviewer.id});
 const preflight=await f.preflight();await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 const pending=JSON.parse(f.input).pendingWorkerMissions[0];
 assert.deepEqual(pending.assignmentIds.sort(),[f.assignment.id,waiting.id].sort());
 assert.deepEqual(pending.smartContextPolicy.targetAssignmentIds,[f.assignment.id]);
 assert.equal(pending.applicableContextLimits,undefined);
});

test('continuation-bound manager preflight uses the same signed ceiling as runtime and preserves package fallback',async()=>{
 const f=fixture(),budget=f.load('@/lib/missions/request-budget');
 assert.equal((await f.preflight()).inputLimit,96000);assert.equal(budget.missionInputLimit(f.claim),96000);
 f.claim.mission.project_evidence.providerContinuationWindow=randomUUID();
 const continued=await f.preflight();assert.equal(continued.inputLimit,48000);assert.equal(budget.missionInputLimit(f.claim),48000);
 await f.run();assert.equal(continued.sha256,createHash('sha256').update(f.input).digest('hex'));
 f.mission.project_evidence.existingSoftware.source.files[0].content='Required unique source '+'q'.repeat(55000);
 const calls=f.modelCalls;
 const signed=await f.preflight();assert.equal(signed.inputLimit,48000);assert.ok(signed.chars<=48000);await f.run();assert.equal(f.modelCalls,calls+1);
 assert.equal(JSON.parse(f.input).pendingWorkerMissions[0].projectEvidence.existingSoftware.representation,'saved-body-reference');
 f.claim.mission.project_evidence.packageExecutionAuthorizationId=randomUUID();
 const packageView=await f.preflight();assert.equal(packageView.inputLimit,96000);assert.ok(packageView.chars>48000&&packageView.chars<=96000);
 assert.equal(budget.missionInputLimit(f.claim),96000,'Existing signed package envelope remains applicable');
});

test('persisted commissioning state distinguishes authorization from queued execution and completed work',async()=>{
 for(const [status,contract,state,required] of [
  ['queued',false,'uncommissioned',true],['queued',true,'commissioned_awaiting_execution',false],
  ['running',true,'active',false],['completed',true,'completed',false],
 ]){
  const f=fixture();f.assignment.status=status;
  if(contract)f.rows.project_worker_contracts=[{id:'saved-contract',project_id:f.projectId,manager_id:f.principal.id,worker_id:f.developer.id,target_assignment:f.assignment.id,role:f.assignment.role,contract:{instruction:f.assignment.instruction}}];
  await f.run();const row=JSON.parse(f.input).assignmentExecution.find(x=>x.assignmentId===f.assignment.id);
  assert.equal(row.executionState,state);assert.equal(row.commissioningRequired,required);
  assert.deepEqual(row.contractIds,contract?['saved-contract']:[]);
 }
 const f=fixture();f.assignment.dependencies=['uncompleted-dependency'];
 await f.run();const row=JSON.parse(f.input).assignmentExecution.find(x=>x.assignmentId===f.assignment.id);
 assert.equal(row.dependenciesCompleted,false);assert.equal(row.commissioningRequired,false);
});

test('runtime and preflight resolve completed dependencies by same-mission job key',async()=>{
 const f=fixture();f.assignment.dependencies=['source'];
 const predecessor={...f.assignment,id:randomUUID(),job_key:'source',status:'completed',dependencies:[],result:{text:'Saved evidence'}};
 f.rows.mission_assignments.push(predecessor);
 f.rows.project_organization_assignments.push({...f.binding,assignment_id:predecessor.id});
 const report=await f.preflight();await f.run();
 assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'));
 let row=JSON.parse(f.input).assignmentExecution.find(x=>x.assignmentId===f.assignment.id);
 assert.equal(row.dependenciesCompleted,true);assert.equal(row.commissioningRequired,true);
 predecessor.mission_id=randomUUID();await f.run();
 row=JSON.parse(f.input).assignmentExecution.find(x=>x.assignmentId===f.assignment.id);
 assert.equal(row.dependenciesCompleted,false);assert.equal(row.commissioningRequired,false);
});

test('commissioning projection never exposes execution lease credentials',async()=>{
 const f=fixture(),nonce=randomUUID();f.assignment.lease=nonce;f.assignment.lease_until='2099-01-01T00:00:00Z';
 const report=await f.preflight();await f.run();
 assert.equal(report.sha256,createHash('sha256').update(f.input).digest('hex'));
 assert.equal(f.input.includes(nonce),false);
 const parsed=JSON.parse(f.input),row=parsed.assignmentExecution.find(x=>x.assignmentId===f.assignment.id);
 assert.equal(row.commissioningRequired,false);assert.equal(row.executionState,'active');
 assert.equal(parsed.evidence.find(x=>x.id===f.assignment.id).hasActiveLease,true);
});
