import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
const plain=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash('sha256').update(value).digest('hex');

function fixture({metered=false}={}){
 const id=randomUUID,project=id(),principal=id(),coder=id(),reviewer=id(),coderAgent=id(),reviewerAgent=id(),managerAgent=id();
 const deadline=new Date(Date.now()+3*3600000).toISOString(),sourceMission=id(),child=id(),management=id(),sourceCall=id(),sourceLease=id();
 const team=[coderAgent,reviewerAgent].map(id=>({id,version:1,config:{instructions:'Preserve the approved requirements and actual evidence.',maxInputChars:16000,research:true,development:id===coderAgent},archived:false}));
 const f=gameFixture(),contract={...f.contract,scenarios:['browser-a','browser-b'].map(name=>({name,steps:Array.from({length:56},()=>({action:'click',selector:'#increment'}))}))};
 const raw=JSON.stringify({name:'Counter',summary:'A controlled software change',requirements:['Preserve required behavior'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete correction',instruction:'Implement the approved behavior',contract}],finalContract:contract,game:f.game});
 const source={id:id(),mission_id:sourceMission,job_key:'compose',role:'compose',agent_id:coderAgent,instruction:'Compose the specified artifact.',payload:{},dependencies:[],status:'failed',attempts:3,lease:null,lease_until:null,result:{rejectedSpecification:raw,specificationValidationFeedback:'112 total steps exceeds100; contracts must agree'}};
 const compose={...structuredClone(source),id:id(),mission_id:child,status:'queued',attempts:0,instruction:source.instruction+' Repair the saved diagnostics.',result:{rejectedSpecification:raw,specificationValidationFeedback:source.result.specificationValidationFeedback,specificationCharacters:raw.length,sourceCandidateId:source.id,sourceCandidateHash:hash(raw)}};
 const review={id:id(),mission_id:child,job_key:'review',role:'review',agent_id:reviewerAgent,instruction:'Independently review the complete corrected artifact.',payload:{},dependencies:['compose'],status:'queued',attempts:0,lease:null,lease_until:null,result:null};
 const plan={id:id(),mission_id:child,job_key:'plan',role:'plan',agent_id:coderAgent,instruction:'Prepare the existing lifecycle.',payload:{},dependencies:[],status:'completed',attempts:0,lease:null,lease_until:null,result:{output:'Server-owned retained correction; no planning inference.'}};
 const mission={id:child,project_id:project,project_kind:'specification',status:'running',objective:'Correct the existing specification while preserving all requirements.',deadline,team,project_evidence:{projectProfile:'game',specificationBudget:{version:1,missionTokens:120000,futureTokens:240000},rejectedSpecificationCheckpoint:{sourceJobId:source.id,sourceMissionId:sourceMission,sourceCallId:sourceCall,sourceHash:hash(raw),recoveryKey:'a'.repeat(64),independentReviewRequired:true}}};
 const manager={id:id(),mission_id:management,job_key:'plan',role:'work',agent_id:managerAgent,instruction:'Manage established work.',payload:{organizationNodeId:principal,deterministicSpecificationCommissioning:{assignmentId:compose.id,checkpointMissionId:child}},dependencies:[],status:'running',attempts:1,lease:id(),lease_until:deadline,result:null};
 const claim={mission:{id:management,project_id:project,project_kind:'management',calls:0,project_evidence:{organizationNodeId:principal,previousMissionId:child}},job:manager};
 const nodes=[{id:principal,project_id:project,agent_id:managerAgent,parent_id:null,kind:'project_director',status:'active',objective:'Deliver the original owner outcome.',deadline,tools:['manage','analysis','development'],token_limit:500000},
  {id:coder,project_id:project,agent_id:coderAgent,parent_id:principal,kind:'worker',status:'active',objective:'Perform bounded development.',deadline,tools:['analysis','development'],token_limit:300000},
  {id:reviewer,project_id:project,agent_id:reviewerAgent,parent_id:principal,kind:'worker',status:'active',objective:'Independently review actual work.',deadline,tools:['analysis'],token_limit:100000}];
 const smart={objective:'Produce the complete corrected specification.',parentObjective:nodes[0].objective,instruction:source.instruction,deliverable:'One complete specification for independent review.',capability:'writing',acceptance:[{criterion:'Preserve every source requirement',evidence:'Full validated artifact and independent review'}],paths:[],tokens:32000,maxAssignments:1,deadline,inventory:[{item:'Existing source requirements',contextChars:5000}],estimate:{basis:'declared_inventory',tokens:24000,seconds:2400,rationale:'Bounded original specification',uncertainty:'Normal source interpretation'}};
 const sourceContract={id:id(),project_id:project,manager_id:principal,worker_id:coder,target_assignment:source.id,role:'compose',token_limit:32000,agent_version:1,contract:smart};
 const receipt=(operation,actual)=>({version:1,receipt:{id:id(),requestId:id(),operation,provider:'openai',model:'gpt-5.3-codex',responseStatus:'completed',usage:{total_tokens:actual}}});
 const calls=[{id:id(),job_id:source.id,lease:sourceLease,created_at:'2026-01-01T00:00:00Z',status:'completed',model:'openai:gpt-5.3-codex',reserved_tokens:5174,actual_tokens:3047,provider_receipt:receipt('routing',3047)},
  {id:sourceCall,job_id:source.id,lease:sourceLease,created_at:'2026-01-01T00:00:01Z',status:'completed',model:'openai:gpt-5.3-codex',reserved_tokens:24371,actual_tokens:16754,provider_receipt:receipt('execution',16754)}];
 const rows={work_projects:[{id:project,objective:nodes[0].objective,team:[coderAgent,reviewerAgent],phase:'specification',deadline,cycles:0,max_cycles:8}],project_organization_nodes:nodes,managed_agents:team,
  project_organization_assignments:[{assignment_id:source.id,node_id:coder},{assignment_id:compose.id,node_id:coder},{assignment_id:review.id,node_id:reviewer},{assignment_id:plan.id,node_id:coder},{assignment_id:manager.id,node_id:principal}],
  mission_assignments:[source,compose,review,plan,manager],agent_missions:[mission],project_worker_contracts:[sourceContract],mission_calls:calls};
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,ids){selected=selected.filter(r=>ids.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 const stats={modelCalls:0,countCalls:0,managementInputs:0},rpcCalls=[];let countFailure=false;
 const context=modules()('@/lib/projects/management-context');
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/inspection':{workflowInspection:async()=>null},
  '@/lib/projects/management-context':{...context,buildManagementDecisionContext:(...args)=>{stats.managementInputs++;return context.buildManagementDecisionContext(...args);}},
  '@/lib/missions/store':{readMission:async()=>({mission,jobs:[plan,compose,review]}),rpc:async(name,args)=>{rpcCalls.push({name,args});if(name==='project_provider_mode')return false;if(name==='project_usage_metered')return metered;if(name==='project_worker_request_correction')return null;if(name==='mission_selection_assignments')return [args.p_job];if(name==='project_org_decide')return true;throw Error('Unexpected RPC '+name);}}});
 const count=async(body,reference)=>{stats.countCalls++;if(countFailure)throw Error('Authenticated counter unavailable');return {inputTokens:11609,...reference,requestHash:hash(JSON.stringify(body)),checkedAt:new Date().toISOString()};};
 return {load,claim,mission,compose,review,source,plan,sourceContract,rows,stats,rpcCalls,count,nodes,
  failCount:()=>{countFailure=true;},run:()=>load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{stats.modelCalls++;throw Error('Management inference forbidden');},undefined,count)};
}

test('retained V1 correction receives a measured fresh SMART with no management inference or management prompt',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);await f.run();
 assert.deepEqual(f.stats,{modelCalls:0,countCalls:1,managementInputs:0});
 const batch=f.rpcCalls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.equal(batch.length,1);assert.equal(batch[0].assignmentId,f.compose.id);
 const smart=batch[0].smart;
 for(const field of ['objective','parentObjective','deliverable','acceptance','capability','paths','tokens','maxAssignments'])assert.deepEqual(plain(smart[field]),f.sourceContract.contract[field]);
 assert.equal(smart.instruction,f.compose.instruction);assert.equal(smart.estimate.tokens,11609+256+6000+5174);
 assert.equal(smart.tokens,32000);assert.equal(smart.estimate.seconds,2400);
 const request=f.load('@/lib/missions/specification-repair-request').retainedSpecificationRepairRequest({mission:f.mission,job:f.compose},[f.plan,f.compose,f.review]);
 assert.equal(smart.inventory[0].contextChars,Array.from(request.input).length);
 assert.ok(f.load('@/lib/projects/smart-diagnostics').smartJsonbChars(smart)+smart.inventory[0].contextChars<=48000);
 assert.equal(JSON.stringify(f.rows),before,'old contracts, source, jobs and paid usage are never rewritten');
});
test('where usage is only recorded the correction gets the tokens it needs, whatever the first draft was given',async()=>{
 const small=f=>{f.sourceContract.token_limit=20000;f.sourceContract.contract.tokens=20000;return f;};
 const f=small(fixture({metered:true}));await f.run();
 const [{assignmentId,smart}]=f.rpcCalls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.equal(assignmentId,f.compose.id);assert.equal(smart.estimate.tokens,11609+256+6000+5174);assert.equal(smart.tokens,smart.estimate.tokens);
 await assert.rejects(small(fixture()).run(),/Retained specification correction needs 23039 tokens .* existing allocation 20000/);
});
test('a correction whose request fills its room is commissioned with the size its own contract text leaves',async()=>{
 const f=fixture(),repair=f.load('@/lib/missions/specification-repair-request'),chars=f.load('@/lib/projects/smart-diagnostics').smartJsonbChars;
 const request=repair.retainedSpecificationRepairRequest({mission:f.mission,job:f.compose},[f.plan,f.compose,f.review]),size=Array.from(request.input).length;
 const counted={inputTokens:11609,provider:'openai',model:'gpt-5.3-codex',requestHash:hash(JSON.stringify(repair.retainedSpecificationCountRequest(request,'gpt-5.3-codex'))),checkedAt:new Date().toISOString()};
 const smart=contextLimit=>repair.retainedSpecificationSmart({request,sourceContract:f.sourceContract,job:f.compose,principal:f.nodes[0],worker:{...f.nodes[1],agentVersion:1},
  missionDeadline:f.mission.deadline,projectDeadline:f.mission.deadline,counted,routingTokens:5174,contextLimit});
 assert.equal(smart(96000).inventory[0].contextChars,size,'a request with room keeps its real size');
 const tight=smart(size+100);
 assert.ok(tight.inventory[0].contextChars<size&&chars(tight)+tight.inventory[0].contextChars<=size+100);
 assert.throws(()=>smart(1000),/Retained specification context requires \d+ characters/,'the contract text alone does not fit');
});
test('recognized retained correction remains deterministic without the explicit resume marker',async()=>{
 const f=fixture();delete f.claim.job.payload.deterministicSpecificationCommissioning;await f.run();
 assert.deepEqual(f.stats,{modelCalls:0,countCalls:1,managementInputs:0});
});
test('changed source, receipt, count, allocation or deadline fail closed without purchasing management inference',async()=>{
 const cases=[f=>{f.compose.result.rejectedSpecification+=' ';},f=>{f.rows.mission_calls[1].provider_receipt.receipt.usage.total_tokens++;},f=>{f.failCount();},
  f=>{f.sourceContract.agent_version=2;},f=>{f.sourceContract.contract.parentObjective='changed';},
  f=>{f.sourceContract.token_limit=20000;f.sourceContract.contract.tokens=20000;},
  f=>{f.mission.deadline=new Date(Date.now()+1000).toISOString();},
  f=>{f.claim.job.payload.deterministicSpecificationCommissioning.assignmentId=randomUUID();}];
 for(const mutate of cases){const f=fixture();mutate(f);await assert.rejects(f.run(),e=>e.evidence?.code==='retained_specification_capacity');
  assert.equal(f.stats.modelCalls,0);assert.equal(f.stats.managementInputs,0);assert.equal(f.rpcCalls.some(c=>c.name==='project_org_decide'),false);}
});
test('completed correction does not block normal independent-review commissioning',async()=>{
 const f=fixture();delete f.claim.job.payload.deterministicSpecificationCommissioning;
 f.compose.status='completed';f.compose.result={text:'Complete corrected candidate'};f.rows.project_worker_contracts.push({...f.sourceContract,id:randomUUID(),target_assignment:f.compose.id});
 await assert.rejects(f.run(),/Management inference forbidden/);
 assert.equal(f.stats.modelCalls,1);assert.equal(f.stats.countCalls,0);assert.equal(f.stats.managementInputs,1);
});
test('commissioner and actual V1 worker use identical complete request; count body includes native game rules and JSON format',async()=>{
 const f=fixture(),helper=f.load('@/lib/missions/specification-repair-request'),claim={mission:f.mission,job:f.compose};
 const request=helper.retainedSpecificationRepairRequest(claim,[f.plan,f.compose,f.review]);let actual;
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim(claim,async(_,instruction,input,tools)=>{actual={instruction,input,tools};throw Error('Captured before provider');}),/Captured before provider/);
 assert.equal(actual.instruction,request.instruction);assert.equal(actual.input,request.input);assert.equal(actual.tools,'none');
 const body=helper.retainedSpecificationCountRequest(request,'gpt-5.3-codex');
 assert.equal(body.instructions,actual.instruction+f.load('@/lib/projects/game-specification-format').GAME_SPECIFICATION_EXECUTION_RULES);
 assert.equal(body.input[0].content,actual.input);assert.deepEqual(plain(body.text),{format:{type:'json_object'}});
 assert.match(readFileSync('lib/missions/model.ts','utf8'),/gameSpecification&&!specificationPatch.*\?GAME_SPECIFICATION_EXECUTION_RULES/);
 assert.equal(f.mission.project_evidence.specificationBudget.version,1);assert.equal(request.outputTokens,16000);
});
