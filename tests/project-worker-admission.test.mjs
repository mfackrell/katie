import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

test('native research search count fits exact retained worker capacity without dropping required research',()=>{
 const {researchToolCalls}=modules()('@/lib/missions/request-budget');
 assert.equal(researchToolCalls(7000,2000,3000),0);
 assert.equal(researchToolCalls(25000,2000,3000),2);
 assert.equal(researchToolCalls(12999,2000,3000),0);
 assert.equal(researchToolCalls(13000,2000,3000),1);
 assert.equal(researchToolCalls(37000,2000,3000),4);
 assert.equal(researchToolCalls(600000,2000,3000),4);
 assert.equal(researchToolCalls(NaN,2000,3000),0);
});

test('project research excludes unpriced models from decision and execution inventories',async()=>{
 const fresh=new Date().toISOString();
 const rows=[
  {provider_name:'grok',model_id:'grok-4.3',pricing_status:'missing',pricing_verified_at:null,pricing_input_per_1m:null,pricing_output_per_1m:null},
  {provider_name:'openai',model_id:'gpt-5.3-codex',pricing_status:'verified',pricing_verified_at:fresh,pricing_input_per_1m:'1.75',pricing_output_per_1m:'14'},
 ];
 const providers=rows.map(r=>({name:r.provider_name,listModels:async()=>[r.model_id]}));
 let routed=false;
 const load=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:async()=>({data:rows,error:null})})})},
  '@/lib/providers':{getAvailableProviders:()=>providers},
  '@/lib/router/provider-health':{filterProvidersBySharedHealth:async p=>({providers:p}),recordSharedProviderFailure:async()=>{}},
  '@/lib/router/master-router':{chooseProvider:async(_p,_c,allowed,options)=>{
   routed=true;
   assert.deepEqual(Array.from(allowed,p=>p.name),['openai']);
   assert.equal(options.candidateAllowed('grok','grok-4.3'),false);
   assert.equal(options.candidateAllowed('openai','gpt-5.3-codex'),true);
   return {provider:providers[1],modelId:'gpt-5.3-codex',fallbackChain:[{provider:providers[0],modelId:'grok-4.3'}],reasoning:'Verified research model'};
  }},
 });
 const result=await load('@/lib/orchestration/routing').orchestrationChoices({objective:'Research source evidence',instruction:'Read-only research',requestId:'worker',research:true,projectPricing:true});
 assert.equal(routed,true);
 assert.deepEqual(Array.from(result,c=>c.provider.name+':'+c.modelId),['openai:gpt-5.3-codex']);
 const {eligibleProjectPrice}=load('@/lib/orchestration/routing');
 const now=Date.now(),valid={...rows[1],pricing_verified_at:new Date(now).toISOString()};
 assert.equal(eligibleProjectPrice(valid,now),true);
 for(const patch of [{pricing_status:'missing'},{pricing_verified_at:null},{pricing_verified_at:new Date(now-86400000).toISOString()},{pricing_verified_at:new Date(now+1).toISOString()},{pricing_input_per_1m:null},{pricing_output_per_1m:'NaN'},{pricing_output_per_1m:-1}])
  assert.equal(eligibleProjectPrice({...valid,...patch},now),false,JSON.stringify(patch));
 assert.equal(eligibleProjectPrice({...valid,pricing_input_per_1m:0},now),true,'Verified zero price remains valid');
});

test('commissioning rejects the observed 7000-token research contract without changing it',()=>{
 const {smartContractFields}=modules()('@/lib/projects/smart-diagnostics');
 const c={objective:'Research a bounded requirement',parentObjective:'Parent objective',deliverable:'Source-backed findings',instruction:'Consult primary sources',capability:'research',acceptance:[{criterion:'Supported findings',evidence:'Citations'}],inventory:[{item:'Request',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'Bounded evidence',uncertainty:'Source gaps',tokens:5000,seconds:1800},tokens:7000,maxAssignments:1,deadline:'2026-12-02T16:47:22Z'};
 const before=JSON.stringify(c);
 assert.deepEqual(Array.from(smartContractFields(c,'Parent objective','Project objective',undefined,undefined)),['tokens.researchExecutionFloor','estimate.tokens.researchExecutionFloor']);
 assert.equal(JSON.stringify(c),before);
 const sized={...c,tokens:50000,estimate:{...c.estimate,tokens:45000}};
 assert.deepEqual(Array.from(smartContractFields(sized,'Parent objective','Project objective','work',{tools:['research']})),[]);
 assert.deepEqual(Array.from(smartContractFields({...c,capability:'analysis'},'Parent objective','Project objective','work',{tools:['analysis']})),[]);
});

test('routine, foreign and closed exceptions cannot reach SQL escalation',()=>{
 const {assertManagementEvidenceCommands}=modules()('@/lib/projects/organization');
 const principal={id:'director',parent_id:null},command={action:'escalate',exceptionId:'exception'};
 for(const e of [{reason:'routine',owner_id:'director',status:'open'},{reason:'scope',owner_id:'other',status:'open'},{reason:'scope',owner_id:'director',status:'resolved'}]){
  assert.throws(()=>assertManagementEvidenceCommands(principal,[principal],[command],{exceptions:[{id:'exception',...e}],bindings:[],evidence:[]}),error=>error.evidence.code==='exception_escalation');
 }
 assert.doesNotThrow(()=>assertManagementEvidenceCommands(principal,[principal],[command],{exceptions:[{id:'exception',reason:'scope',owner_id:'director',status:'open'}],bindings:[],evidence:[]}));
});

test('pending retained resource corrections restrict the decision to the applicable existing work',()=>{
 const {workerResourceCorrectionStage,workerResourceCorrectionInstruction,assertWorkerResourceCorrectionCommands,expandWorkerResourceCorrections}=modules()('@/lib/projects/organization');
 const now=Date.parse('2026-11-30T22:00:00Z');
 const nodes=[{id:'worker',agent_id:'agent',parent_id:'director',kind:'worker',status:'active'}];
 const detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}';
 const jobs=['a','b','c'].map((id,i)=>({id,mission_id:'retained',agent_id:'agent',role:'work',status:i?'queued':'failed',detail:i?null:detail,result:i?null:{detail}}));
 const contracts=jobs.map(j=>({id:'contract-'+j.id,manager_id:'director',worker_id:'worker',target_assignment:j.id,
  contract:{capability:'research',tokens:7000,deadline:'2026-11-30T18:00:00Z',instruction:'Original approved work '+j.id,estimate:{tokens:5000}}}));
 const before=JSON.stringify({nodes,jobs,contracts});
 const stage=workerResourceCorrectionStage('director','retained','research',nodes,jobs,contracts,now);
 assert.deepEqual(Array.from(stage,s=>s.assignmentId),['a','b','c']);
 assert.ok(stage.every(s=>s.expired&&s.underfunded&&/^[a-f0-9]{64}$/.test(s.expectedContractHash)));
 const commands=Array.from(stage,s=>({action:'authorize_assignment',assignmentId:s.assignmentId,expectedContractHash:s.expectedContractHash,smart:{...contracts.find(c=>c.target_assignment===s.assignmentId).contract,tokens:25000,estimate:{tokens:22000},deadline:'2026-12-02T16:00:00Z'}}));
 assert.doesNotThrow(()=>assertWorkerResourceCorrectionCommands(stage,[...commands,{action:'ready'}]));
 const compact=commands.map(({smart,...command})=>({...command,resources:{tokens:smart.tokens,estimatedTokens:smart.estimate.tokens,deadline:smart.deadline}}));
 assert.deepEqual(JSON.parse(JSON.stringify(expandWorkerResourceCorrections(stage,compact,contracts))),commands);
 for(const resources of [{...compact[0].resources,instruction:'Substituted scope'},{...compact[0].resources,tokens:0},{...compact[0].resources,estimatedTokens:NaN},{...compact[0].resources,deadline:'invalid'}])
  assert.throws(()=>expandWorkerResourceCorrections(stage,[{...compact[0],resources},...compact.slice(1)],contracts),e=>e.evidence.code==='worker_resource_fields');
 assert.throws(()=>expandWorkerResourceCorrections(stage,[{...compact[0],smart:commands[0].smart},...compact.slice(1)],contracts),e=>e.evidence.code==='worker_resource_fields');
 for(const batch of [[{action:'ready'}],commands.slice(1),[...commands,{action:'resolve',assignmentId:'completed-plan'}],[...commands,{action:'escalate'}],
  [...commands,commands[0]],[{...commands[0],expectedContractHash:'0'.repeat(64)},...commands.slice(1)]])
  assert.throws(()=>assertWorkerResourceCorrectionCommands(stage,batch),e=>e.evidence.code==='worker_resource_stage');
 assert.match(workerResourceCorrectionInstruction(stage),/No resolve, escalate/);
 assert.equal(JSON.stringify({nodes,jobs,contracts}),before,'Stage selection grants no resources and mutates no saved evidence');
 for(const change of [j=>({...j,status:'completed'}),j=>({...j,lease:'live-lease'}),j=>({...j,agent_id:'foreign'}),j=>({...j,mission_id:'unrelated'})])
  assert.equal(workerResourceCorrectionStage('director','retained','research',nodes,jobs.map(change),contracts,now).length,0);
 assert.equal(workerResourceCorrectionStage('other','retained','research',nodes,jobs,contracts,now).length,0);
 assert.equal(workerResourceCorrectionStage('director','retained','development',nodes,jobs,contracts,now).length,0);
 assert.equal(workerResourceCorrectionStage('director','retained','research',nodes,jobs,contracts.map(c=>({...c,contract:{...c.contract,tokens:25000,deadline:'2026-12-02T16:00:00Z'}})),now).length,0);
});

test('ordinary composition and review commissioning follows completed dependencies without exception closure',()=>{
 const {pendingWorkerCommissioningStage,assertWorkerResourceCorrectionCommands}=modules()('@/lib/projects/organization');
 const nodes=[{id:'coder',agent_id:'coder-agent',parent_id:'director',kind:'worker',status:'active'},
  {id:'reviewer',agent_id:'review-agent',parent_id:'director',kind:'worker',status:'active'}];
 const jobs=[{id:'compose',mission_id:'research',agent_id:'coder-agent',role:'compose',status:'queued',dependencies:['source'],payload:{}},
  {id:'review',mission_id:'research',agent_id:'review-agent',role:'review',status:'queued',dependencies:['compose'],payload:{}}];
 const bindings=[{assignment_id:'compose',node_id:'coder'},{assignment_id:'review',node_id:'reviewer'}];
 const statuses=[{id:'source',mission_id:'research',job_key:'source',status:'completed'},
  ...jobs.map(j=>({id:j.id,mission_id:j.mission_id,job_key:j.role,status:j.status}))];
 const select=(contracts=[])=>pendingWorkerCommissioningStage('director','research','research',nodes,jobs,statuses,contracts,bindings);
 assert.deepEqual(Array.from(select(),s=>s.assignmentId),['compose']);
 const command={action:'authorize_assignment',assignmentId:'compose',smart:{}};
 assert.doesNotThrow(()=>assertWorkerResourceCorrectionCommands(select(),[command]));
 for(const extra of [{action:'resolve',assignmentId:'source'},{action:'escalate'},{action:'appoint'}])
  assert.throws(()=>assertWorkerResourceCorrectionCommands(select(),[command,extra]),e=>e.evidence.code==='worker_resource_stage');
 assert.equal(select([{target_assignment:'compose'}]).length,0,'Commissioned work runs without a repeated manager decision');
 statuses[1].status='completed';jobs[0].status='completed';
 assert.deepEqual(Array.from(select(),s=>s.assignmentId),['review']);
 statuses[0].status='failed';statuses[1].status='queued';jobs[0].status='queued';
 assert.equal(select().length,0,'Unfinished dependencies cannot be commissioned');
});

test('research dispatch reserves and sends only the search calls admitted by the retained contract',async()=>{
 for(const remaining of [7000,13000,25000,37000]){
  const events=[],requests=[];
  const load=modules({
   '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>{const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;}})},
   '@/lib/orchestration/routing':{orchestrationChoices:async()=>[{provider:{name:'openai'},modelId:'gpt-5.4',reasoning:'Controlled research fixture'}],orchestrationFailure:async()=>assert.fail('Budget denial is not a provider outage')},
   '@/lib/orchestration/bounded-provider':{boundedProvider:()=>({post:async(path,{body})=>{assert.equal(path,'/responses/input_tokens');for(const field of ['include','max_tool_calls','max_output_tokens','store','service_tier'])assert.equal(Object.hasOwn(body,field),false,'Generation-only field '+field+' must not invalidate token counting');assert.equal(body.tool_choice,'required');assert.equal(body.tools[0].type,'web_search');return {input_tokens:1744};},responses:{create:async request=>{
    requests.push(request);return {id:'resp_research_fixture',status:'completed',output_text:'Verified primary evidence.',output:[{content:[{annotations:[{type:'url_citation',url:'https://example.com/primary',title:'Fixture evidence'}]}]}],usage:{total_tokens:100}};
   }}})},
   '@/lib/missions/store':{rpc:async(name,args)=>{
    events.push({name,...args});
    if(name==='project_provider_mode')return false;
    if(name==='developer_bound_mission_authority')return null;
    if(name==='mission_call_capacity')return {authorized:true,remainingTokens:remaining,callsRemaining:10,routingCallsRemaining:10};
    if(name==='reserve_mission_call'){assert.ok(args.p_tokens<=remaining);return true;}
    if(name==='finish_mission_call')return true;
    assert.fail('Unexpected RPC '+name);
   }},
  });
  const claim={mission:{id:'m',project_id:'p',project_kind:'research',objective:'Read primary evidence',team:[{id:'worker',config:{research:true}}],deadline:new Date(Date.now()+600000).toISOString()},job:{id:'j',agent_id:'worker',role:'work',instruction:'Inspect primary sources',payload:{},lease:'l',lease_until:new Date(Date.now()+360000).toISOString()}};
  const run=()=>load('@/lib/missions/model').missionModel(claim,'Consult primary evidence','Bounded evidence','research');
  if(remaining===7000){await assert.rejects(run(),e=>e.partial?.admissionDenied===true);assert.equal(requests.length,0);assert.equal(events.filter(e=>e.name==='reserve_mission_call').length,0);continue;}
  const result=await run(),searchCalls=Math.floor((remaining-5000)/8000);
  assert.equal(requests.length,1);assert.equal(requests[0].max_tool_calls,searchCalls);assert.equal(requests[0].tool_choice,'required');assert.deepEqual(Array.from(requests[0].include),['web_search_call.action.sources'],'Generation retains native source evidence');
  assert.equal(events.find(e=>e.name==='reserve_mission_call').p_tokens,5000+searchCalls*8000);
  assert.equal(result.sources.length,1);
 }
});
