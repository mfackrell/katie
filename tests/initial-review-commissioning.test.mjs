import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

function fixture({available=30000,countFailure=false,badMarker=false,rebalance=false}={}){
 const id=()=>randomUUID(),project=id(),principal=id(),writer=id(),reviewer=id(),writerAgent=id(),reviewerAgent=id(),managerAgent=id();
 const deadline=new Date(Date.now()+3600000).toISOString(),lease=id(),missionId=id(),managementId=id();
 const team=[writerAgent,reviewerAgent].map(agent=>({id:agent,version:1,archived:false,config:{instructions:'Verify saved source evidence.',maxInputChars:16000,maxActiveTasks:1,research:true,development:false}}));
 const mission={id:missionId,project_id:project,project_kind:'research',objective:'Research the requested change. Give findings in at most 700 words.',project_evidence:{requirements:['Preserve the original requirements.']},team,status:'running',deadline,repository_id:null};
 const compose={id:id(),mission_id:missionId,job_key:'compose',role:'compose',agent_id:writerAgent,instruction:'Synthesize saved sources.',dependencies:[],payload:{},status:'completed',attempts:1,lease:null,lease_until:null,result:{text:'Supported findings from saved sources.',provider:'openai',model:'gpt-6.2-sol'}};
 const review={id:id(),mission_id:missionId,job_key:'review',role:'review',agent_id:reviewerAgent,instruction:'Independently verify the requested outcome and supporting work.',dependencies:['compose'],payload:{},status:'queued',attempts:0,lease:null,lease_until:null,result:null};
 const manager={id:id(),mission_id:managementId,job_key:'manage',role:'work',agent_id:managerAgent,status:'running',attempts:2,lease:id(),lease_until:deadline,result:null,instruction:'Manage established work.',dependencies:[],payload:{organizationNodeId:principal,deterministicReviewCommissioning:{assignmentId:badMarker?id():review.id,checkpointMissionId:missionId}}};
 const claim={job:manager,mission:{id:managementId,project_id:project,project_kind:'management',calls:1,project_evidence:{organizationNodeId:principal,previousMissionId:missionId}}};
 const nodes=[{id:principal,project_id:project,kind:'project_director',agent_id:managerAgent,parent_id:null,status:'active',objective:'Deliver the owner outcome.',deadline,tools:['analysis','manage'],token_limit:300000},
  {id:writer,project_id:project,kind:'worker',agent_id:writerAgent,parent_id:principal,status:'active',deadline,tools:['analysis'],token_limit:100000},
  {id:reviewer,project_id:project,kind:'worker',agent_id:reviewerAgent,parent_id:principal,status:'active',deadline,tools:['analysis'],token_limit:available}];
 const receipt=(operation,model,actual)=>({version:1,receipt:{id:id(),operation,provider:'openai',model,usage:{total_tokens:actual}}});
 const rows={work_projects:[{id:project,objective:'Deliver the owner outcome.',team:[writerAgent,reviewerAgent],phase:'research',deadline,cycles:0,max_cycles:8}],
  project_organization_nodes:nodes,managed_agents:team,
  project_organization_assignments:[{assignment_id:compose.id,node_id:writer},{assignment_id:review.id,node_id:reviewer},{assignment_id:manager.id,node_id:principal}],
  mission_assignments:[compose,review,manager],agent_missions:[mission],
  mission_calls:[{id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:00Z',status:'completed',model:'openai:gpt-5.3-codex',reserved_tokens:4717,actual_tokens:2588,provider_receipt:receipt('routing','gpt-5.3-codex',2588)},
   {id:id(),job_id:compose.id,lease,created_at:'2026-01-01T00:00:01Z',status:'completed',model:'openai:gpt-6.2-sol',reserved_tokens:17212,actual_tokens:11784,provider_receipt:receipt('execution','gpt-6.2-sol',11784)}]};
 const db={from(table){let values=rows[table]??[],single=false;const q={select(){return q;},eq(key,value){values=values.filter(r=>r[key]===value);return q;},in(key,ids){values=values.filter(r=>ids.includes(r[key]));return q;},order(){return q;},range(start,end){values=values.slice(start,end+1);return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?values[0]??null:values,error:null}).then(ok);}};return q;}};
 const calls=[];let modelCalls=0,countCalls=0;
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{
  readMission:async()=>({mission,jobs:[compose,review]}),rpc:async(name,args)=>{calls.push({name,args});
   if(name==='project_provider_mode')return false;
   if(name==='project_org_review_token_plan')return rebalance?{availableTokens:25000,commands:[
    {action:'amend_delegation',nodeId:writer,expectedTokens:100000,tokens:80000,reason:'Preserve commitments and reallocate unused authority.'},
    {action:'amend_delegation',nodeId:reviewer,expectedTokens:available,tokens:25000,reason:'Commission the existing independent review.'},
   ]}:available>=args.p_tokens?{commands:[],availableTokens:available}:null;
   if(name==='project_org_decide')return true;
   throw Error('Unexpected RPC '+name);},
 }});
 const count=async(_request,reference)=>{countCalls++;if(countFailure)throw Error('Native input counter unavailable');return {inputTokens:1000,...reference,requestHash:'a'.repeat(64),checkedAt:new Date().toISOString()};};
 return {load,claim,mission,compose,review,calls,rows,count,stats:()=>({modelCalls,countCalls}),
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
