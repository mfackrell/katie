import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {selectionAssignments} from './helpers/selection-assignments.mjs';

function fixture({available=30000,countFailure=false,badMarker=false,rebalance=false,specification=false,countTokens=1000,version=1,metered=false}={}){
 const id=()=>randomUUID(),project=id(),principal=id(),writer=id(),reviewer=id(),writerAgent=id(),reviewerAgent=id(),managerAgent=id();
 const deadline=new Date(Date.now()+3600000).toISOString(),lease=id(),missionId=id(),managementId=id();
 const team=[writerAgent,reviewerAgent].map(agent=>({id:agent,version:1,archived:false,config:{instructions:'Verify saved source evidence.',maxInputChars:16000,maxActiveTasks:1,research:true,development:false}}));
 const mission={id:missionId,project_id:project,project_kind:'research',objective:'Research the requested change. Give findings in at most 700 words.',project_evidence:{requirements:['Preserve the original requirements.']},team,status:'running',deadline,repository_id:null};
 const compose={id:id(),mission_id:missionId,job_key:'compose',role:'compose',agent_id:writerAgent,instruction:'Synthesize saved sources.',dependencies:[],payload:{},status:'completed',attempts:1,lease:null,lease_until:null,result:{text:'Supported findings from saved sources.',provider:'openai',model:'gpt-6.2-sol'}};
 const review={id:id(),mission_id:missionId,job_key:'review',role:'review',agent_id:reviewerAgent,instruction:'Independently verify the requested outcome and supporting work.',dependencies:['compose'],payload:{},status:'queued',attempts:0,lease:null,lease_until:null,result:null};
 if(specification){
  const f=gameFixture();
  mission.project_kind='specification';mission.objective='Specify the requested application completely using the saved reviewed research.';
  mission.project_evidence={projectProfile:'game',specificationBudget:{version},reviewedResearch:{reviewedMissionId:id(),text:'Preserve all original behavior and reviewed source requirements.'}};
  compose.result.text=JSON.stringify({name:'Counter',summary:'Controlled software build',requirements:['Preserve required behavior'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete behavior',instruction:'Implement the approved behavior',contract:f.contract}],finalContract:f.contract,game:f.game});
  compose.result.specificationNormalization={operation:'canonical-validation-and-contract-expansion',expandedHash:createHash('sha256').update(compose.result.text).digest('hex'),independentReviewRequired:true};
 }
 const manager={id:id(),mission_id:managementId,job_key:'manage',role:'work',agent_id:managerAgent,status:'running',attempts:2,lease:id(),lease_until:deadline,result:null,instruction:'Manage established work.',dependencies:[],payload:{organizationNodeId:principal,deterministicReviewCommissioning:{assignmentId:badMarker?id():review.id,checkpointMissionId:missionId}}};
 const claim={job:manager,mission:{id:managementId,project_id:project,project_kind:'management',calls:1,project_evidence:{organizationNodeId:principal,previousMissionId:missionId}}};
 const nodes=[{id:principal,project_id:project,kind:'project_director',agent_id:managerAgent,parent_id:null,status:'active',objective:'Deliver the owner outcome.',deadline,tools:['analysis','manage'],token_limit:300000},
  {id:writer,project_id:project,kind:'worker',agent_id:writerAgent,parent_id:principal,status:'active',deadline,tools:['analysis'],token_limit:100000},
  {id:reviewer,project_id:project,kind:'worker',agent_id:reviewerAgent,parent_id:principal,status:'active',deadline,tools:['analysis'],token_limit:available}];
 const receipt=(operation,model,actual)=>({version:1,receipt:{id:id(),requestId:id(),responseStatus:'completed',operation,provider:'openai',model,usage:{total_tokens:actual}}});
 const rows={work_projects:[{id:project,objective:'Deliver the owner outcome.',team:[writerAgent,reviewerAgent],phase:specification?'specification':'research',deadline,cycles:0,max_cycles:8}],
  project_organization_nodes:nodes,managed_agents:team,
  project_organization_assignments:[{assignment_id:compose.id,node_id:writer},{assignment_id:review.id,node_id:reviewer},{assignment_id:manager.id,node_id:principal}],
  mission_assignments:[compose,review,manager],agent_missions:[mission],
  mission_calls:[{id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:00Z',status:'completed',model:'openai:gpt-5.3-codex',reserved_tokens:4717,actual_tokens:2588,provider_receipt:receipt('routing','gpt-5.3-codex',2588)},
   {id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:01Z',status:'completed',model:'openai:gpt-6.2-sol',reserved_tokens:17212,actual_tokens:11784,provider_receipt:receipt('execution','gpt-6.2-sol',11784)}]};
 const db={from(table){let values=rows[table]??[],single=false;const q={select(){return q;},eq(key,value){values=values.filter(r=>r[key]===value);return q;},in(key,ids){values=values.filter(r=>ids.includes(r[key]));return q;},order(){return q;},range(start,end){values=values.slice(start,end+1);return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?values[0]??null:values,error:null}).then(ok);}};return q;}};
 const calls=[];let modelCalls=0,countCalls=0,managementInputs=0;
 const context=modules()('@/lib/projects/management-context');
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/inspection':{workflowInspection:async()=>null},
  '@/lib/projects/start-capacity':{...modules()('@/lib/projects/start-capacity'),planCapacityOfProject:async()=>({version:1,fits:true,checks:[]})},
  '@/lib/projects/management-context':{...context,buildManagementDecisionContext:(...args)=>{managementInputs++;return context.buildManagementDecisionContext(...args);}},'@/lib/missions/store':{
  readMission:async()=>({mission,jobs:rows.mission_assignments.filter(j=>j.mission_id===missionId)}),rpc:async(name,args)=>{calls.push({name,args});
   if(name==='project_provider_mode')return false;
   if(name==='project_usage_metered')return metered;
   if(name==='project_org_review_token_plan')return rebalance?{availableTokens:25000,commands:[
    {action:'amend_delegation',nodeId:writer,expectedTokens:100000,tokens:80000,reason:'Preserve commitments and reallocate unused authority.'},
    {action:'amend_delegation',nodeId:reviewer,expectedTokens:available,tokens:25000,reason:'Commission the existing independent review.'},
   ]}:available>=args.p_tokens?{commands:[],availableTokens:available,...(metered?{metered:true}:{})}:null;
   if(name==='project_org_decide'||name==='commit_mission_work')return true;
   if(name==='mission_selection_assignments')return selectionAssignments(rows.mission_assignments,args.p_job);
   throw Error('Unexpected RPC '+name);},
 }});
 const count=async(request,reference)=>{countCalls++;if(countFailure)throw Error('Native input counter unavailable');return {inputTokens:countTokens,...reference,requestHash:specification?createHash('sha256').update(JSON.stringify(load('@/lib/missions/initial-review-request').initialReviewCountRequest(request,reference.model))).digest('hex'):'a'.repeat(64),checkedAt:new Date().toISOString()};};
 return {load,claim,mission,compose,review,calls,rows,count,stats:()=>({modelCalls,countCalls}),
  managementInputs:()=>managementInputs,
  run:()=>load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{modelCalls++;throw Error('Management inference is forbidden');},count)};
}

test('initial research review uses authenticated sizing and preserved routing reservations without management inference',async()=>{
 const f=fixture();await f.run();assert.deepEqual(f.stats(),{modelCalls:0,countCalls:1});
 const commands=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.equal(commands.length,1);assert.equal(commands[0].assignmentId,f.review.id);
 assert.equal(commands[0].smart.estimate.tokens,1000+256+6000+4717);
 assert.equal(commands[0].smart.tokens,30000,'Native available headroom remains inside the existing allocation');
 assert.equal(commands[0].smart.estimate.seconds,180);
 assert.equal(commands[0].smart.instruction,f.review.instruction);
 assert.equal(JSON.parse(commands[0].smart.estimate.rationale).routingTokens,4717,'Do not replace charged routing reservation by actual2588');
 assert.equal(f.calls.some(c=>['project_org_remaining_tokens','project_worker_unspent_commitments'].includes(c.name)),false,'Internal accounting remains behind the lease-authenticated native plan');
});

test('a review whose request fills its room is commissioned with the size its own contract text leaves',async()=>{
 const f=fixture(),input=()=>Array.from(f.load('@/lib/missions/initial-review-request').initialResearchReviewRequest({mission:f.mission,job:f.review},[f.compose,f.review]).input).length;
 // The request itself is allowed 48000 characters; the text of its contract counts against the same number.
 f.compose.result.text+='x'.repeat(47800-input());assert.equal(input(),47800);
 await f.run();
 const [{smart}]=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 const text=f.load('@/lib/projects/smart-diagnostics').smartJsonbChars(smart);
 assert.ok(text>200&&smart.inventory[0].contextChars<47800,'the contract leaves less than the request holds');
 assert.ok(text+smart.inventory[0].contextChars<=48000&&text+smart.inventory[0].contextChars>47900);
});

test('a review of a project with a very large share states the largest figure a contract can hold',async()=>{
 const f=fixture({available:2000000000});await f.run();
 const [{smart}]=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.equal(smart.tokens,999999999);
 assert.equal(smart.estimate.tokens,1000+256+6000+4717);
});

test('initial specification review uses fixed phase acceptance and the existing V1 stage ceiling without management context or inference',async()=>{
  const f=fixture({specification:true,available:600000}),before=JSON.stringify(f.rows);await f.run();
  assert.deepEqual(f.stats(),{modelCalls:0,countCalls:1});assert.equal(f.managementInputs(),0);
  const commands=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;assert.equal(commands.length,1);
  const smart=commands[0].smart;assert.equal(smart.tokens,24000);assert.equal(smart.estimate.tokens,1000+256+5000+4717);
  assert.deepEqual(Array.from(smart.acceptance,x=>x.criterion),Array.from(f.load('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS));
  assert.equal(smart.instruction,f.review.instruction);assert.deepEqual(Array.from(smart.paths),[]);
  const request=f.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest({mission:f.mission,job:f.review},[f.compose,f.review]);
  assert.equal(smart.inventory[0].contextChars,Array.from(request.input).length);
  assert.equal(JSON.stringify(f.rows),before,'No completed candidate, call, authority or history is rewritten');
});

test('the first specification review is sized with the reading of the repository that its reviewer gets',async()=>{
 const reading={kind:'read_only_repository_inspection',repository:'owner/repo',sha:'a'.repeat(40),observedAt:'2026-01-01T00:00:00Z',limitations:[],
  files:[{path:'app/counter/page.tsx',totalLines:1,shownLines:1,truncated:false,excerpt:'1: export default function Counter() {}\n'}]};
 const f=fixture({specification:true,available:600000});f.rows.mission_repository_readings=[{mission_id:f.mission.id,reading}];await f.run();
 const [{smart}]=f.calls.find(c=>c.name==='project_org_decide').args.p_commands,mission={...f.mission,project_evidence:{...f.mission.project_evidence,repositoryReading:reading}};
 const {input}=f.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest({mission,job:f.review},[f.compose,f.review]);
 assert.match(input,/app\/counter\/page\.tsx/);assert.equal(smart.inventory[0].contextChars,Array.from(input).length);
});

test('V2 specification reviews retain their existing commissioning and byte-identical worker request',async()=>{
 const f=fixture({specification:true,version:2}),claim={mission:f.mission,job:f.review};
 const helper=f.load('@/lib/missions/initial-specification-review-request');
 assert.equal(helper.initialSpecificationReviewFormat(f.mission,f.compose),false,'Native automatic allocation is V1-only');
 const request=helper.initialSpecificationReviewRequest(claim,[f.compose,f.review]);
 assert.equal(request.stageTokens,18000,'The direct request helper preserves the existing V2 stage ceiling');
 let actual;
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim(claim,async(_,instruction,input,tools,format)=>{actual={instruction,input,tools,format};throw Error('Existing V2 review reached');}),/Existing V2 review reached/);
 assert.equal(actual.instruction,request.instruction);assert.equal(actual.input,request.input);assert.equal(actual.tools,'none');assert.equal(actual.format,'comparison');
 delete f.claim.job.payload.deterministicReviewCommissioning;
 await assert.rejects(f.run(),/Management inference is forbidden/);
 assert.deepEqual(f.stats(),{modelCalls:1,countCalls:0});
 assert.equal(f.calls.some(c=>c.name==='project_org_review_token_plan'),false,'V2 never enters the V1-only native allocation');
});

test('dynamic evidence and retained findings use the existing specification management path',async()=>{
 for(const mutate of [
  f=>{f.mission.objective='Audit the operational workflow and execution records.';},
  f=>{f.mission.objective+=f.load('@/lib/executive/source-handoff').EXECUTIVE_SOURCE_MARKER;},
  f=>{f.mission.project_evidence.specificationRecovery={priorReviews:[{sourceJobId:randomUUID(),findings:'Retain the previous review finding.'}]};},
 ]){
  const f=fixture({specification:true});mutate(f);delete f.claim.job.payload.deterministicReviewCommissioning;
  assert.equal(f.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewFormat(f.mission,f.compose),false);
  await assert.rejects(f.run(),/Management inference is forbidden/);
  assert.deepEqual(f.stats(),{modelCalls:1,countCalls:0});assert.equal(f.calls.some(c=>c.name==='project_org_review_token_plan'),false);
 }
});

test('saved revision or completed review does not enter initial specification commissioning',async()=>{
 for(const previous of [{role:'revise',job_key:'revision',status:'queued'},{role:'review',job_key:'prior_review',status:'completed'}]){
  const f=fixture({specification:true});delete f.claim.job.payload.deterministicReviewCommissioning;
  f.rows.mission_assignments.push({...f.review,...previous,id:randomUUID()});
  await assert.rejects(f.run(),/Management inference is forbidden/);
  assert.deepEqual(f.stats(),{modelCalls:1,countCalls:0});assert.equal(f.calls.some(c=>c.name==='project_org_review_token_plan'),false);
 }
});

test('specification review request is byte-identical to actual worker and preserves all source evidence and structured checks',async()=>{
 const f=fixture({specification:true}),claim={mission:f.mission,job:f.review};
 const request=f.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest(claim,[f.compose,f.review]);let actual;
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim(claim,async(_,instruction,input,tools,format)=>{actual={instruction,input,tools,format};throw Error('Captured before provider');}),/Captured before provider/);
 assert.equal(actual.instruction,request.instruction);assert.equal(actual.input,request.input);assert.equal(actual.format,'comparison');assert.equal(actual.tools,'none');
 assert.match(actual.input,/Preserve all original behavior and reviewed source requirements/);
 const payload=JSON.parse(actual.input.split('Evidence and candidate:\n')[1]);
 assert.deepEqual(payload.priorFindings,[]);assert.equal(payload.candidate.result.fullSpecificationHash,f.load('@/lib/projects/contract').digest(f.load('@/lib/projects/contract').validateProjectPlan(JSON.parse(f.compose.result.text))));
});

test('a finished step with the same timestamp cannot hide the completed specification dependency from deterministic commissioning',async()=>{
 for(const key of ['plan','analysis']){
  const f=fixture({specification:true}),writerBinding=f.rows.project_organization_assignments.find(b=>b.assignment_id===f.compose.id);
  const step={...f.compose,id:'ffffffff-ffff-4fff-8fff-ffffffffffff',job_key:key,role:key==='plan'?'plan':'work',result:{output:'Server-owned step; no inference'}};
  writerBinding.created_at='2026-01-01T00:00:00Z';
  f.rows.mission_assignments.push(step);f.rows.project_organization_assignments.push({assignment_id:step.id,node_id:writerBinding.node_id,created_at:writerBinding.created_at});
  const selected=f.load('@/lib/projects/management-context').selectManagementEvidenceIds(f.rows.project_organization_assignments,f.rows.mission_assignments,f.rows.project_organization_nodes.map(n=>n.id));
  // A plan is never taken for the result of its worker. Between other steps of one moment the UUID decides.
  assert.equal(selected.includes(step.id),key!=='plan');assert.equal(selected.includes(f.compose.id),key==='plan');
  await f.run();assert.deepEqual(f.stats(),{modelCalls:0,countCalls:1});assert.equal(f.managementInputs(),0);
  const command=f.calls.find(c=>c.name==='project_org_decide').args.p_commands[0];assert.equal(command.assignmentId,f.review.id);assert.equal(command.smart.tokens,24000);
 }
});

test('changed specification candidate, receipt, phase, prior findings or insufficient stage capacity fail before management inference and grant',async()=>{
 for(const mutate of [f=>{f.compose.result.text+=' ';},f=>{f.compose.agent_id=f.review.agent_id;},f=>{f.rows.work_projects[0].phase='research';},
  f=>{f.mission.project_evidence.specificationRecovery={priorReviews:[{sourceJobId:randomUUID(),findings:'Retain required corrective finding'}]};},
  f=>{f.rows.mission_calls[1].provider_receipt.receipt.responseStatus='incomplete';},f=>{f.review.dependencies=[];},
  f=>{f.rows.project_organization_nodes[2].tools.push('development');}]){
  const f=fixture({specification:true});mutate(f);await assert.rejects(f.run());
  assert.equal(f.stats().modelCalls,0);assert.equal(f.managementInputs(),0);assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
 const f=fixture({specification:true,countTokens:15000,available:600000});await assert.rejects(f.run(),e=>e.evidence?.code==='initial_review_capacity'&&e.message.includes('existing stage allocation 24000'));
 assert.equal(f.calls.some(c=>c.name==='project_org_review_token_plan'),false);assert.equal(f.stats().modelCalls,0);assert.equal(f.managementInputs(),0);
 const withRevision=fixture({specification:true});assert.throws(()=>withRevision.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest({mission:withRevision.mission,job:withRevision.review},[withRevision.compose,withRevision.review,{...withRevision.compose,role:'revise',status:'queued'}]),/Initial project specification review required/);
});

test('where usage is only recorded a specification review gets what it needs, not what its stage was given',async()=>{
 const f=fixture({specification:true,countTokens:15000,available:600000,metered:true});await f.run();
 const [command]=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.equal(command.assignmentId,f.review.id);assert.ok(command.smart.estimate.tokens>24000);
 assert.equal(command.smart.tokens,600000);assert.deepEqual(f.stats(),{modelCalls:0,countCalls:1});
});

test('legacy specification reviews without normalization retain the established worker path',async()=>{
 const f=fixture({specification:true});delete f.compose.result.specificationNormalization;let calls=0;
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim({mission:f.mission,job:f.review},async()=>{calls++;throw Error('Existing review reached');}),/Existing review reached/);assert.equal(calls,1);
 delete f.claim.job.payload.deterministicReviewCommissioning;
 await assert.rejects(f.run(),/Management inference is forbidden/);assert.equal(f.stats().modelCalls,1);assert.equal(f.stats().countCalls,0);
});

// A draft whose size could not be measured is committed by a later pass, which asks no model. The receipts of its writer
// belong to an earlier request, so the review of this text cannot be sized from them.
test('the next session of the lead commissions the review of a draft that was saved first and committed later',async()=>{
 for(const role of ['compose','revise']){
  const f=fixture({specification:true}),text=f.compose.result.text;
  const writer={...f.compose,id:role==='revise'?randomUUID():f.compose.id,job_key:role==='revise'?'revision':'compose',role,status:'running',result:{rejectedSpecification:text,specificationCharacters:text.length,startCapacityUnavailable:true}};
  if(role==='revise'){
   f.compose.result.text=JSON.stringify({...JSON.parse(text),summary:'The first version'});
   f.rows.mission_assignments.push({...f.review,id:randomUUID(),status:'completed',result:{verdict:'changes_requested',findings:['State the reload behaviour.'],checks:[]}},writer);
   f.rows.project_organization_assignments.push({assignment_id:writer.id,node_id:f.rows.project_organization_assignments[0].node_id});
   Object.assign(f.review,{job_key:'review_again',dependencies:['revision']});
  }
  await f.load('@/lib/missions/worker').executeClaim({mission:f.mission,job:writer},async()=>{throw Error('The saved draft needs no request');});
  const {args}=f.calls.find(c=>c.name==='commit_mission_work');assert.equal(args.p_status,'completed');assert.equal(args.p_result.text,text);
  Object.assign(role==='revise'?writer:f.compose,{status:'completed',result:args.p_result});
  delete f.claim.job.payload.deterministicReviewCommissioning;
  await assert.rejects(f.run(),/Management inference is forbidden/);
  assert.deepEqual(f.stats(),{modelCalls:1,countCalls:0},role+': the lead decides itself, with no count of a request that was never sent');
 }
});

test('counter failure and insufficient measured allocation stop before management inference or commissioning',async()=>{
 for(const options of [{countFailure:true},{available:11000}]){
  const f=fixture(options);await assert.rejects(f.run(),e=>e.evidence?.code==='initial_review_capacity');
  assert.equal(f.stats().modelCalls,0);assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
});

test('only the native resource plan precedes deterministic commissioning in one atomic command batch',async()=>{
 const f=fixture({available:11000,rebalance:true});await f.run();
 const commands=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.deepEqual(Array.from(commands,c=>c.action),['amend_delegation','amend_delegation','authorize_assignment']);
 assert.equal(commands[2].smart.tokens,25000);assert.equal(commands[2].smart.estimate.tokens,11973);
 assert.equal(f.stats().modelCalls,0);
});

test('a stale deterministic resume marker cannot fall back to management inference',async()=>{
 const f=fixture({badMarker:true});await assert.rejects(f.run(),e=>e.evidence?.code==='initial_review_identity');
 assert.deepEqual(f.stats(),{modelCalls:0,countCalls:0});
});

test('revision reviews and retained prior-review contexts preserve their existing commissioning path',async()=>{
 for(const kind of ['review_again','retained']){
  const f=fixture();delete f.claim.job.payload.deterministicReviewCommissioning;
  if(kind==='review_again'){f.review.job_key='review_again';f.review.dependencies=['revision'];f.compose.job_key='revision';f.compose.role='revise';}
  else f.mission.project_evidence.specificationRecovery={priorReviews:[{sourceJobId:'saved-review',findings:'Retain this material finding.'}]};
  await assert.rejects(f.run(),/Management inference is forbidden/);
  assert.deepEqual(f.stats(),{modelCalls:1,countCalls:0});
 }
});

test('short execution windows do not lower the fixed work estimate to obtain admission',async()=>{
 const f=fixture();f.mission.deadline=new Date(Date.now()+90000).toISOString();
 await assert.rejects(f.run(),/execution window is insufficient/);assert.equal(f.stats().modelCalls,0);
 assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
});

test('the exact sizing prompt and structured output schema match native review execution',async()=>{
 const f=fixture(),claim={mission:f.mission,job:f.review};
 const {initialResearchReviewRequest,initialReviewCountRequest}=f.load('@/lib/missions/initial-review-request');
 const request=initialResearchReviewRequest(claim,[f.compose,f.review]);let seen;
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim(claim,async(_claim,instruction,input,tools,format)=>{
  seen={instruction,input,tools,format};throw Error('Captured before provider dispatch');
 }),/Captured before provider dispatch/);
 assert.equal(seen.instruction,request.instruction);assert.equal(seen.input,request.input);
 assert.equal(seen.tools,'none');assert.equal(seen.format,'comparison');
 const body=initialReviewCountRequest(request,'gpt-6.2-sol');
 assert.equal(body.instructions,seen.instruction);assert.equal(body.input[0].content,seen.input);
 assert.equal(body.text.format.name,'mission_review_comparison');
 assert.ok(seen.input.includes('Preserve the original requirements.'));
});

test('native input counting never calls generation and rejects an unavailable counter',async()=>{
 for(const failure of [false,true]){
  let generations=0,counts=0;
  const provider={name:'openai',listModels:async()=>['gpt-6.2-sol']};
  const db={from(){const q={select(){return q;},eq(){return q;},maybeSingle:async()=>({data:{is_active:true,capability_status:'verified',pricing_status:'verified',pricing_verified_at:new Date().toISOString(),pricing_input_per_1m:1,pricing_output_per_1m:2},error:null})};return q;}};
  const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/providers':{getAvailableProviders:()=>[provider]},
   '@/lib/orchestration/bounded-provider':{boundedProvider:()=>({post:async(path)=>{assert.equal(path,'/responses/input_tokens');counts++;if(failure)throw Error('Counter failed');return{input_tokens:1234};},responses:{create:()=>{generations++;throw Error('Forbidden inference');}}})}});
  const count=load('@/lib/projects/initial-review-commissioning').countInitialReviewInput({instruction:'Exact instruction',input:'Exact evidence',outputTokens:6000},{provider:'openai',model:'gpt-6.2-sol'});
  if(failure)await assert.rejects(count,/Counter failed/);else assert.equal((await count).inputTokens,1234);
  assert.equal(counts,1);assert.equal(generations,0);
 }
});
