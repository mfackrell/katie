import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
function fixture(){
 const id=()=>randomUUID(),project=id(),principal=id(),writer=id(),reviewer=id(),writerAgent=id(),reviewerAgent=id(),managerAgent=id(),child=id(),managerId=id(),f=gameFixture();
 const deadline=new Date(Date.now()+3600000).toISOString(),text=JSON.stringify({name:'Counter',summary:'Controlled counter',requirements:['Preserve original increment behavior'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete counter',instruction:'Implement all original behavior',contract:f.contract}],finalContract:f.contract,game:f.game});
 const candidateHash=createHash('sha256').update(text).digest('hex');
 const team=[writerAgent,reviewerAgent].map(id=>({id,version:1,archived:false,config:{instructions:'Preserve every original requirement.',maxInputChars:16000}}));
 const mission={id:child,project_id:project,project_kind:'specification',status:'completed',objective:'Specify the approved counter completely.',deadline,team,result:text,project_evidence:{projectProfile:'game',specificationBudget:{version:1}}};
 const make=(role,key,agent,dependencies)=>({id:id(),mission_id:child,role,job_key:key,agent_id:agent,instruction:'Complete the assigned outcome.',dependencies,payload:{},status:'completed',attempts:1,lease:null,lease_until:null,result:null});
 const compose={...make('compose','compose',writerAgent,[]),result:{text,provider:'openai',model:'gpt-5.3-codex',specificationNormalization:{expandedHash:candidateHash,operation:'canonical-validation-and-contract-expansion',independentReviewRequired:true}}};
 const review={...make('review','review',reviewerAgent,['compose']),result:{verdict:'pass',checks:Array.from(modules()('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS,id=>({id,passed:true,evidence:'Verified exact original requirement.'}))}};
 const managerJob={id:id(),mission_id:managerId,role:'work',job_key:'plan',agent_id:managerAgent,status:'failed',attempts:1,lease:null,lease_until:null,detail:overflow,result:{detail:overflow},payload:{organizationNodeId:principal}};
 const manager={id:managerId,project_id:project,project_kind:'management',status:'blocked',detail:overflow,calls:0,routing_calls:0,actual_tokens:0,reserved_tokens:0,project_evidence:{organizationNodeId:principal,previousMissionId:child}};
 const p={id:project,organization_version:1,status:'blocked',phase:'specification',active_mission_id:managerId,updated_at:new Date().toISOString(),deadline,objective:'Deliver the approved counter.',team:[writerAgent,reviewerAgent],spec:null,approved_hash:null};
 const nodes=[{id:principal,project_id:project,kind:'project_director',agent_id:managerAgent,parent_id:null,status:'active',objective:p.objective,deadline,tools:['analysis','manage'],decision_needed:true},
  {id:writer,project_id:project,kind:'worker',agent_id:writerAgent,parent_id:principal,status:'active',deadline,tools:['analysis','development']},
  {id:reviewer,project_id:project,kind:'worker',agent_id:reviewerAgent,parent_id:principal,status:'active',deadline,tools:['analysis']}];
 const rows={work_projects:[p],agent_missions:[manager,mission],mission_assignments:[managerJob,compose,review],project_organization_nodes:nodes,managed_agents:team,
  project_organization_assignments:[{assignment_id:managerJob.id,node_id:principal},{assignment_id:compose.id,node_id:writer},{assignment_id:review.id,node_id:reviewer}],
  project_organization_exceptions:[{id:id(),project_id:project,owner_id:principal,origin_id:principal,status:'open',reason:'scope',detail:'Historical scope failure remains recorded.'},{id:id(),project_id:project,owner_id:principal,origin_id:principal,status:'open',reason:'owner_required',detail:'Exact scope approval is still required.'}]};
 let proof={projectId:project,managerMissionId:managerId,checkpointMissionId:child,candidateAssignmentId:compose.id,reviewAssignmentId:review.id,candidateHash},contextCalls=0,modelCalls=0;const calls=[];
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,v){selected=selected.filter(r=>v.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},limit(n){selected=selected.slice(0,n);return q;},returns(){return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{readMission:async()=>({mission,jobs:[compose,review]}),rpc:async(name,args)=>{calls.push({name,args});if(name==='project_provider_mode'||name==='project_usage_metered')return false;if(name==='project_org_completed_specification_handoff')return proof;if(name==='project_org_decide')return true;throw Error('Unexpected RPC '+name);}},'@/lib/projects/management-context':{...modules()('@/lib/projects/management-context'),buildManagementDecisionContext:()=>{contextCalls++;throw Error('Unused management context forbidden');}}});
 return {rows,p,mission,compose,review,manager,managerJob,load,calls,setProof:value=>{proof=value;},proof,
  stats:()=>({contextCalls,modelCalls}),preflight:()=>load('@/lib/projects/management-context-preflight').preflightManagementResume(p),
  run:()=>load('@/lib/projects/organization').executeManagementClaim({mission:manager,job:managerJob},async()=>{modelCalls++;throw Error('Management inference forbidden');})};
}
test('completed independently reviewed specification hands off through existing ready without context, inference or exception closure',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);await f.run();
 assert.deepEqual(f.stats(),{contextCalls:0,modelCalls:0});
 assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(c=>c.name==='project_org_decide').args.p_commands)),[{action:'ready'}]);
 assert.equal(JSON.stringify(f.rows),before);assert.equal(f.p.approved_hash,null);assert.equal(f.rows.project_organization_exceptions.filter(e=>e.status==='open').length,2);
});
test('authenticated resume prepares the same complete checkpoint without rerunning its accepted review',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);assert.match(await f.preflight(),/^management-context-preparation-v1:/);assert.deepEqual(f.stats(),{contextCalls:0,modelCalls:0});assert.equal(JSON.stringify(f.rows),before);
});
test('completed correction hands off its actual second review while retaining the first rejected verdict and expired execution clock',()=>{
 const f=fixture(),revision={...structuredClone(f.compose),id:randomUUID(),job_key:'revision',role:'revise',dependencies:['review']};
 const again={...structuredClone(f.review),id:randomUUID(),job_key:'review_again',dependencies:['revision']};
 f.review.result.verdict='changes_requested';f.review.result.checks[0].passed=false;
 f.mission.deadline=new Date(Date.now()-60000).toISOString();
 const jobs=[f.compose,f.review,revision,again],before=JSON.stringify({mission:f.mission,jobs});
 const actual=f.load('@/lib/missions/completed-specification-handoff').completedSpecificationEvidence(f.mission,jobs);
 assert.equal(actual.candidate.id,revision.id);assert.equal(actual.review.id,again.id);assert.equal(actual.candidateHash,f.proof.candidateHash);
 assert.equal(JSON.stringify({mission:f.mission,jobs}),before);
 again.result.checks[0].passed=false;
 assert.equal(f.load('@/lib/missions/completed-specification-handoff').completedSpecificationEvidence(f.mission,jobs),null);
});
test('handoff fails closed on changed candidate, final result, review, independence or native authority proof',async()=>{
 for(const mutate of [f=>{f.compose.result.text+=' ';},f=>{f.mission.result+=' ';},f=>{f.review.result.checks[0].passed=false;},f=>{f.review.result.checks.pop();},f=>{f.review.agent_id=f.compose.agent_id;},f=>{f.review.dependencies=['wrong'];},f=>{f.review.status='running';},f=>{f.review.lease=randomUUID();},f=>{f.setProof(null);},f=>{f.proof.candidateHash='a'.repeat(64);},f=>{f.proof.managerMissionId=randomUUID();}]){
  const f=fixture();mutate(f);assert.equal(await f.load('@/lib/missions/completed-specification-handoff').completedSpecificationHandoff(f.p.id,f.manager.id,f.mission.id),false);assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
});
test('unverified ready cannot use the completed-phase exception disposition',async()=>{
 const f=fixture();f.setProof(null);await assert.rejects(f.run(),/Unused management context/);assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);assert.equal(f.rows.project_organization_exceptions.every(e=>e.status==='open'),true);
});
