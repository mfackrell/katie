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
 const queries=[],rpcCalls=[];let modelCalls=0,seenInput,seenInstruction;
 const db={from(table){const filters=[];let columns='*',single=false,range;
  const q={select(value){columns=value;return q;},eq(key,value){filters.push({op:'eq',key,value});return q;},in(key,value){filters.push({op:'in',key,value});return q;},single(){single=true;return q;},order(){return q;},range(from,to){range=[from,to];return q;},then(ok){
   queries.push({table,columns,filters});
   let data=(rows[table]??[]).filter(row=>filters.every(f=>f.op==='eq'?row[f.key]===f.value:f.value.includes(row[f.key])));
   if(range)data=data.slice(range[0],range[1]+1);
   if(columns!=='*')data=data.map(row=>Object.fromEntries(columns.split(',').filter(key=>key in row).map(key=>[key,row[key]])));
   return Promise.resolve({data:single?data[0]??null:data,error:null}).then(ok);
  }};return q;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{rpcCalls.push({name,args});return name==='project_provider_mode'?false:true;}}});
 const claim={mission:{id:randomUUID(),project_id:projectId,project_kind:'management',calls:0},job:{id:randomUUID(),agent_id:principal.agent_id,lease:randomUUID(),payload:{organizationNodeId:principal.id}}};
 const preflight=()=>load('@/lib/projects/management-context-preflight').preflightManagementContext(projectId,principal.id);
 const run=()=>load('@/lib/projects/organization').executeManagementClaim(claim,async(_c,instruction,input)=>{modelCalls++;seenInput=input;seenInstruction=instruction;return {text:'[{"action":"ready"}]'};});
 return {projectId,principal,developer,reviewer,project,mission,assignment,binding,rows,queries,rpcCalls,load,run,preflight,get modelCalls(){return modelCalls;},get input(){return seenInput;},get instruction(){return seenInstruction;}};
}

for(const phase of ['research','specification','assessment'])test(`${phase}: preflight and runtime use the same complete bound mission context before coding scope exists`,async()=>{
 const f=fixture(phase),before=JSON.stringify(f.rows);
 const preflight=await f.preflight();assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.length,0);
 await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 assert.equal(preflight.chars,f.input.length);assert.equal(preflight.inputLimit,48000);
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
 const reads=f.queries.filter(q=>q.table==='agent_missions');assert.equal(reads.length,2);
 for(const q of reads){assert.deepEqual(JSON.parse(JSON.stringify(q.filters)),[{op:'eq',key:'project_id',value:f.projectId},{op:'in',key:'id',value:[f.mission.id]}]);}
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
 ['missing mission',f=>f.rows.agent_missions=[],/pending mission project binding/],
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

test('large complete source and predecessor history are preserved; overflow refuses rather than truncates',async()=>{
 const f=fixture();f.mission.project_evidence.existingSoftware.source.files[0].content='Source retained in full: '+'x'.repeat(23000);
 const report=await f.preflight();assert.ok(report.chars>23000&&report.chars<48000);await f.run();
 assert.deepEqual(JSON.parse(f.input).pendingWorkerMissions[0].projectEvidence,f.mission.project_evidence);
 const before=f.modelCalls;f.mission.project_evidence.existingSoftware.history.push({commit:'required-large-predecessor',source:'y'.repeat(48000)});
 await assert.rejects(f.preflight(),/exceeds bounded context/);await assert.rejects(f.run(),/exceeds bounded context/);
 assert.equal(f.modelCalls,before);
});

test('development work keeps its existing package context and input limits',async()=>{
 const f=fixture('development');f.rows.agent_missions=[];
 await f.preflight();await f.run();
 assert.deepEqual(JSON.parse(f.input).pendingWorkerMissions,[]);
 assert.equal(f.queries.filter(q=>q.table==='agent_missions').length,0);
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
 const f=fixture();f.assignment.role=role;f.assignment.payload=payload;
 const preflight=await f.preflight();await f.run();
 assert.equal(preflight.sha256,createHash('sha256').update(f.input).digest('hex'));
 const pending=JSON.parse(f.input).pendingWorkerMissions[0];
 assert.equal(Boolean(pending.smartContextPolicy),permitted);
 if(permitted){assert.deepEqual(pending.smartContextPolicy.targetAssignmentIds,[f.assignment.id]);assert.equal(pending.smartContextPolicy.boundReadOnlyLimitChars,48000);}
 else assert.equal(JSON.stringify(pending).includes('48000'),false);
 assert.equal(f.mission.team[0].config.maxInputChars,16000);
});
