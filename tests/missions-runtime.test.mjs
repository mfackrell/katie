import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { randomUUID, webcrypto, createHash } from 'node:crypto';
const native=createRequire(import.meta.url);
// Review evidence references only identical stored contracts. Resolve those
// explicit bindings before comparing with the complete original specification.
function expandSpecificationEvidence(view){
 const expanded=JSON.parse(JSON.stringify(view));
 expanded.milestones=expanded.milestones.map(({contractRef,...milestone})=>{
  if(contractRef===undefined)return milestone;
  assert.equal(contractRef,'finalContract');
  assert.equal(milestone.contract,undefined);
  return {...milestone,contract:structuredClone(expanded.finalContract)};
 });
 expanded.game.acceptance.scenarios=expanded.game.acceptance.scenarios.map(({stepsRef,...scenario})=>{
  if(stepsRef===undefined)return scenario;
  assert.equal(stepsRef,`finalContract.scenarios[name=${scenario.id}].steps`);
  assert.equal(scenario.steps,undefined);
  const contract=expanded.finalContract.scenarios.find(item=>item.name===scenario.id);
  assert.ok(contract,'Every review steps reference must resolve to a complete contract');
  return {...scenario,steps:structuredClone(contract.steps)};
 });
 return expanded;
}
// Each case loads the modules anew, but their source stays the same: it is translated once for the whole file.
const translated=new Map();
function translate(path){
 if(!translated.has(path))translated.set(path,ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText);
 return translated.get(path);
}
function modules(overrides={},globals={}){
 for(const [key,value] of Object.entries(overrides))if(key.startsWith('@/'))overrides[resolve(key.slice(2))]=value;
 const cache=new Map();
 const load=name=>{
  if(name in overrides)return overrides[name];
  if(!name.startsWith('@/')&&!name.startsWith('/')&&!name.startsWith('.'))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path.endsWith('.mjs')||path.endsWith('.json'))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':resolve(path,'index.ts');
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=translate(path);
  // Preserve injected test globals while using Node's ordinary JSON realm.
  const bindings={exports,require:n=>n.startsWith('.')?load(resolve(dirname(path),n)):load(n),process,performance,structuredClone,Buffer,Date,JSON,console,Set,Map,URL,URLSearchParams,TextEncoder,TextDecoder,Request,Response,Headers,ReadableStream,AbortController,AbortSignal,File,Blob,fetch,crypto:webcrypto,setTimeout,clearTimeout,setInterval,clearInterval,...globals};
  vm.compileFunction(code,Object.keys(bindings),{filename:path})(...Object.values(bindings));
  return exports;
 };
 return load;
}
const {NextRequest}=native('next/server');
const cfg={name:'Analyst',instructions:'Use evidence and verify arithmetic.',research:false,attachments:false,development:false,reviewMode:'always',maxActiveTasks:2,maxInputChars:8000};
const team=Array.from({length:3},()=>({id:randomUUID(),actor_id:randomUUID(),config:{...cfg},version:1,archived:false}));team[1].config.research=true;
const mission=()=>({id:randomUUID(),objective:'Assess a service offer using supplied economics and market evidence.',team:structuredClone(team),status:'running',max_calls:12,calls:0,token_allowance:60000,reserved_tokens:0,actual_tokens:0,max_minutes:20,deadline:new Date(Date.now()+1200000).toISOString(),result:null,repository_id:null});
const job=(m,role='work',key='work')=>({id:randomUUID(),mission_id:m.id,job_key:key,role,agent_id:team[0].id,instruction:'Analyze supplied economics',dependencies:[],payload:{capability:'analysis'},status:'running',attempts:1,lease:randomUUID(),lease_until:new Date(Date.now()+360000).toISOString(),result:null});

const assessment={objective:'A supported recommendation',qualifications:['Service economics'],strongestEvidence:['Supplied assumptions'],criteria:['Supported recommendation'],synthesis:{conclusion:'Weigh economics and market evidence',dimensions:[{dimension:'Economics',supportedScope:'Scenario analysis',evidence:['Supplied assumptions']}],emphasis:'Decision relevance'},taskContract:{deliverable:'A recommendation',requirements:[{id:'outcome',requirement:'A supported recommendation',sourceId:'latest-user',status:'active'}],conflicts:[]}};
const verdict=(decision='approve')=>({verdict:decision,findings:decision==='approve'?'Verified complete outcome':'Incorrect arithmetic',checks:modules()('@/lib/collaboration/review-contract').acceptanceIds(assessment).map(id=>({id,passed:decision==='approve',evidence:decision==='approve'?'Specific support checked':'Incorrect arithmetic in the draft'}))});
test('DO closes against one fixed contract, records optional discoveries and bounds failed repairs',async()=>{
 const completion=modules()('@/lib/projects/completion');
 const largeObjective='Original requirement. '.repeat(500);
 const fixed=completion.projectReviewAssessment(largeObjective,'assessment');
 // Production comes after both reviews: their fixed contract itself says that its evidence is not due, and no other phase's does.
 for(const phase of ['development','assessment'])assert.match(completion.projectReviewAssessment(largeObjective,phase).criteria[0],/only production can give .* is not due at this stage, also when .* an earlier finding asks for it: its absence fails no check .* still open after the release/);
 assert.doesNotMatch(completion.projectReviewAssessment(largeObjective,'specification').criteria[0],/only production can give/);
 assert.ok(JSON.stringify(fixed).length<2400,'Large objectives must not be multiplied inside the review envelope');
 assert.notEqual(fixed.objective,completion.projectReviewAssessment(largeObjective+'Changed requirement.','assessment').objective);
 for(const outcome of ['pass','optional','repair','failed','blocked']){
  const m=mission();m.project_id=randomUUID();m.project_kind='assessment';m.objective='Deliver the approved inventory page with tested stock persistence.';
  const compose={...job(m,'compose','compose'),status:'completed',result:{text:'Inventory page at immutable fixture SHA. Saved stock persistence checks passed.'}},review=job(m,'review','review');
  const jobs=[compose,review],commits=[],inputs=[];
  const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs}),rpc:async(name,args)=>{assert.equal(name,'commit_mission_work');commits.push(args);return true;}}});
  const {executeClaim}=load('@/lib/missions/worker'),{PROJECT_ACCEPTANCE_IDS}=load('@/lib/projects/completion');
  const model=async(claim,instruction,input)=>{
   inputs.push({instruction,input});assert.doesNotMatch(instruction,/KATIE_INDEPENDENT_ASSESSMENT/,'No model-generated replacement rubric');
   if(claim.job.role==='revise')return{text:'Inventory page repaired. Correct immutable fixture receipt now covers stock persistence.',model:'repair-fixture'};
   const failed=outcome==='failed'||outcome==='blocked'||outcome==='repair'&&claim.job.job_key==='review';
   return{text:JSON.stringify({verdict:failed||outcome==='optional'?'revise':'approve',findings:failed?'Stock persistence lacks a matching test receipt.':'All required outcomes pass; optionally add a chart.',checks:PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:!(failed&&id==='factual-support'),evidence:failed&&id==='factual-support'?'Persistence receipt is missing for the candidate SHA.':'Verified against the supplied fixture artifact.'})),optionalSuggestions:'Optional chart, outside the requested scope.',...(outcome==='blocked'?{clarification:{essential:true,missingFact:'Owner-only stock source identity',question:'Which saved stock source is authoritative?'}}:{})}),model:'independent-fixture'};
  };
  await executeClaim({mission:m,job:review},model);
  const first=commits.at(-1);assert.equal(inputs.length,1,'One independent comparison; no planning loop');
  if(outcome==='pass'||outcome==='optional'){
   assert.equal(first.p_mission_status,'completed');assert.equal(first.p_final,compose.result.text);assert.equal(first.p_children.length,0);assert.ok(first.p_result.optionalSuggestions);continue;
  }
  if(outcome==='blocked'){assert.equal(first.p_mission_status,'blocked');assert.equal(first.p_final,null);assert.equal(first.p_children.length,0);assert.match(first.p_result.detail,/Which saved stock source/);continue;}
  assert.equal(first.p_children.length,2);assert.doesNotMatch(first.p_children[0].instruction,/chart/);assert.match(first.p_children[0].instruction,/Persistence receipt/);
  review.status='completed';review.result=first.p_result;
  const revision={...job(m,'revise','revision'),instruction:first.p_children[0].instruction},again=job(m,'review','review_again');jobs.push(revision,again);
  await executeClaim({mission:m,job:revision},model);revision.status='completed';revision.result=commits.at(-1).p_result;
  await executeClaim({mission:m,job:again},model);
  const last=commits.at(-1);assert.equal(last.p_children.length,0,'A second failed review cannot open another loop');
  assert.equal(last.p_result.blindCriteria,first.p_result.blindCriteria,'Repairs cannot expand acceptance');
  assert.equal(last.p_mission_status,outcome==='repair'?'completed':'blocked');assert.equal(last.p_final,outcome==='repair'?revision.result.text:null);
 }
});
test('targeted factual corrections preserve untouched bytes and require full independent review',async()=>{
 const base='Immutable source: 5a77c2564af6d0e8bc9de58b861205a9a30e2c98. There were four skipped runs. The remaining evidence and scope limitations must remain verbatim.';
 const hash=createHash('sha256').update(base).digest('hex'),patch={edits:[{before:'four skipped runs',after:'six skipped runs'}],composerNotes:'Corrected the independently identified count.'};
 const {applyMissionRevisionPatch}=modules()('@/lib/missions/revision-patch');
 const fixed=applyMissionRevisionPatch(base,hash,JSON.stringify(patch));assert.equal(fixed.text,base.replace('four skipped','six skipped'));
 for(const [candidate,digest,edits] of [[base,'wrong',patch.edits],[base,hash,[{before:'missing',after:'new'}]],[base,hash,[{before:'four',after:'four'}]],[base,hash,[{before:'four skipped',after:'six'},{before:'skipped runs',after:'runs'}]],[base,hash,[{before:base,after:'replacement'}]],['same same',createHash('sha256').update('same same').digest('hex'),[{before:'same',after:'different'}]]])assert.throws(()=>applyMissionRevisionPatch(candidate,digest,JSON.stringify({edits,composerNotes:''})));
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:base}},review={...job(m,'review','review'),status:'completed',result:{verdict:'changes_requested',findings:['Six skipped runs are present in the saved evidence.']}},revision=job(m,'revise','revision'),again=job(m,'review','review_again');revision.payload={revisionPatchBaseHash:hash};let committed;const inputs=[];
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review,revision,again]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:revision},async(_,instruction,input)=>{inputs.push(input);assert.match(instruction,/Preserve all other content verbatim/);return{text:JSON.stringify(patch),model:'patch-model',sources:[],calculations:[]};});
 assert.equal(committed.p_result.text,fixed.text);assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);assert.equal(committed.p_result.revisionPatch.baseHash,hash);assert.match(inputs[0],/Six skipped runs/);
 revision.status='completed';revision.result=committed.p_result;
 await executeClaim({mission:m,job:again},async(_,instruction,input)=>{if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){assert.ok(input.includes(fixed.text));assert.doesNotMatch(input,/revisionPatch|recoveredPatch/);}return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),model:'independent-review',sources:[],calculations:[]};});
 assert.equal(committed.p_mission_status,'completed');assert.equal(committed.p_final,fixed.text);
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const f=modelFixture([response(JSON.stringify(patch))]);const r=await f.call({mission:m,job:revision},'Apply exact edits','Evidence');assert.equal(f.ledger[0].max_output_tokens,3000);assert.equal(f.ledger[0].text.format.name,'mission_revision_patch');assert.deepEqual(JSON.parse(r.text),patch);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('native composition separates deliverable from saved composer notes and rejects ambiguous envelopes',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';
 try{
  for(const role of ['compose','revise']){
   const m=mission(),j=job(m,role,role),f=modelFixture([response(JSON.stringify({deliverable:'75% utilization; 5 spare requests/day; 2 business days.',composerNotes:'Removed the inaccurate word-count footer.'}))]);
   const result=await f.call({mission:m,job:j},'Return final memo','Saved evidence');
   assert.equal(result.text,'75% utilization; 5 spare requests/day; 2 business days.');
   assert.equal(result.composerNotes,'Removed the inaccurate word-count footer.');
   assert.equal(f.ledger[0].text.format.schema.additionalProperties,false);
   assert.match(f.ledger[0].instructions,/revision commentary exclusively in composerNotes/);
  }
  const invalid='{"deliverable":"Memo","composerNotes":"","unreviewedAppendix":"Extra claims"}';
  const f=modelFixture([response(invalid)]);
  await assert.rejects(f.call({mission:mission(),job:job(mission(),'compose','compose')},'Compose','Evidence'),e=>e.partial?.rejectedDeliverableResponse===invalid);
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('review receives the whole deliverable without private composer commentary and enforces compound under limits',async()=>{
 for(const objective of ['Calculate capacity and deliver a memo under 6 words here.','Deliverable: a draft executive memo under 6 words that answers the question.']){
  const m=mission();m.objective=objective;
  const compose={...job(m,'compose','compose'),status:'completed',result:{text:'Six complete words exceed this limit',composerNotes:'COMPOSER_ONLY: an internal change log, not a reviewer verdict'}},review=job(m,'review','review');let committed;
  const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
  await executeClaim({mission:m,job:review},async(_,instruction,input)=>{
   assert.doesNotMatch(input,/COMPOSER_ONLY/);
   return{text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'};
  });
  assert.equal(committed.p_result.wordLimit,5);assert.equal(committed.p_result.wordCount,6);
  assert.equal(committed.p_result.verdict,'changes_requested');assert.equal(committed.p_final,null);
  assert.match(compose.result.composerNotes,/COMPOSER_ONLY/,'durable notes are not erased');
 }
});
test('planner rejects invented agents, unauthorized research/development, duplicate keys and dependency cycles',()=>{
 const {validatePlan}=modules()('@/lib/missions/types'),m=mission();
 const one={key:'economics',agentId:team[0].id,instruction:'Calculate economics',capability:'analysis',dependencies:[]};
 assert.equal(validatePlan({assignments:[one],deliverable:'Recommendation'},m).assignments.length,1);
 for(const a of [{...one,agentId:randomUUID()},{...one,capability:'research'},{...one,capability:'development'},{...one,key:'compose'},{...one,dependencies:['later']}])assert.throws(()=>validatePlan({assignments:[a],deliverable:'Recommendation'},m));
 assert.throws(()=>validatePlan({assignments:[one,one],deliverable:'Recommendation'},m));
});
test('calculation tool executes arithmetic and denies arbitrary code, zero division and nonfinite output',()=>{
 const {calculate}=modules()('@/lib/missions/types');assert.equal(calculate({operation:'multiply',values:[12,175]}).result,2100);
 for(const value of [{operation:'eval',values:[1,2]},{operation:'divide',values:[1,0]},{operation:'power',values:[1e100,100]},{operation:'add',values:[1,2],code:'process.env'}])assert.throws(()=>calculate(value));
});
test('actual coordinator persists bounded assignments, draft-blind review and a verified deliverable',async()=>{
 const m=mission(),jobs=[job(m,'plan','plan')],calls=[];
 const store={readMission:async()=>({mission:m,jobs:structuredClone(jobs)}),rpc:async(name,args)=>{
  assert.equal(name,'commit_mission_work');const j=jobs.find(j=>j.id===args.p_id);assert.equal(args.p_lease,j.lease);Object.assign(j,{status:args.p_status,result:args.p_result});
  for(const c of args.p_children)jobs.push({...job(m,c.role,c.key),agent_id:c.agent_id,instruction:c.instruction,dependencies:c.dependencies,payload:c.payload??{},status:'queued'});
  if(args.p_mission_status)m.status=args.p_mission_status;if(args.p_final)m.result=args.p_final;return true;
 }};
 const model=async(claim,instruction,input,tools)=>{calls.push({key:claim.job.job_key,instruction,input,tools});let text='Supported final recommendation';if(claim.job.role==='plan')text=JSON.stringify({assignments:[{key:'economics',agentId:team[0].id,instruction:'Calculate supplied economics',capability:'analysis',dependencies:[]},{key:'market',agentId:team[1].id,instruction:'Research comparable offers',capability:'research',dependencies:[]}],deliverable:'A supported recommendation'});if(claim.job.role==='review')text=instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment);return{text,sources:[],calculations:[],model:'fixture'};};
 const {executeClaim}=modules({'@/lib/missions/store':store})('@/lib/missions/worker');
 await executeClaim({mission:m,job:jobs[0]},model);assert.equal(jobs.length,5);
 for(const key of ['economics','market','compose','review']){const j=jobs.find(x=>x.job_key===key);j.status='running';await executeClaim({mission:m,job:j},model);}
 assert.equal(m.status,'completed');assert.equal(m.result,'Supported final recommendation');
 assert.equal(jobs.find(x=>x.job_key==='review').result.detail,'Independent review approved the completed deliverable.');
 const review=calls.filter(x=>x.key==='review');assert.equal(review.length,2);assert.doesNotMatch(review[0].input,/Supported final recommendation/);assert.doesNotMatch(review[0].input,/A supported recommendation/,'Planner framing must not define independent criteria');assert.match(review[1].input,/Supported final recommendation/);
 assert.equal(calls.find(x=>x.key==='market').tools,'research');assert.equal(calls.find(x=>x.key==='economics').tools,'calculate');
 assert.doesNotMatch(calls.find(x=>x.key==='market').instruction,/KATIE_OBJECTIVE_FIRST_STANDARD/);assert.match(calls.find(x=>x.key==='market').instruction,/Complete only input.assignment/);assert.match(calls.find(x=>x.key==='compose').instruction,/KATIE_OBJECTIVE_FIRST_STANDARD/);assert.match(calls.find(x=>x.key==='compose').instruction,/ENTIRE response/);
});
test('revision and re-review retain findings, checks and source evidence without duplicating private blind criteria',async()=>{
 const m=mission(),evidence={...job(m,'work','evidence'),status:'completed',result:{text:'complete source evidence sentinel',sources:[{url:'https://example.com/source'}]}},compose={...job(m,'compose','compose'),status:'completed',result:{text:'Original candidate sentinel'}},review={...job(m,'review','review'),status:'completed',result:{verdict:'changes_requested',findings:['Shorten the full response'],checks:[{id:'length',passed:false,evidence:'The whole response exceeds the limit'+ 'CHECK_NOISE_SENTINEL'.repeat(2000)}],blindCriteria:'PRIVATE_CRITERIA_SENTINEL'.repeat(1000)}},revision=job(m,'revise','revision');const calls=[];
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[evidence,compose,review,revision]}),rpc:async()=>true}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:revision},async(_,instruction,input)=>{calls.push({instruction,input});return{text:'Revised candidate',sources:[],calculations:[],model:'fixture'};});assert.match(calls[0].input,/complete source evidence sentinel/);assert.match(calls[0].input,/Original candidate sentinel/);assert.match(calls[0].input,/Shorten the full response/);assert.match(calls[0].input,/The whole response exceeds the limit/);assert.ok((calls[0].input.match(/CHECK_NOISE_SENTINEL/g)||[]).length<30);assert.ok(calls[0].input.length<48000);assert.doesNotMatch(calls[0].input,/PRIVATE_CRITERIA_SENTINEL/);assert.match(calls[0].instruction,/ENTIRE response/);
 revision.status='completed';revision.result={text:'Revised candidate'};const again=job(m,'review','review_again');await executeClaim({mission:m,job:again},async(_,instruction,input)=>{calls.push({instruction,input});return{text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'};});assert.doesNotMatch(calls[1].input,/Original candidate sentinel|Revised candidate|PRIVATE_CRITERIA_SENTINEL/);assert.match(calls[2].input,/Revised candidate/);assert.match(calls[2].input,/Shorten the full response/);assert.doesNotMatch(calls[2].input,/PRIVATE_CRITERIA_SENTINEL/);
});
test('a second unsuccessful review blocks instead of creating an endless repair loop',async()=>{
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:'Incorrect draft'}},revision={...job(m,'revise','revision'),status:'completed',result:{text:'Still incorrect'}};
 const review=job(m,'review','review_again');let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,revision,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:review},async(_,instruction)=>({text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict('revise')):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'}));
 assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_children.length,0);assert.equal(committed.p_final,null);
});
function modelFixture(responses,reserve=true,inputCount=12,capacity=null){let dispatches=0;const ledger=[],counts=[],reservations=[],rpcs=[];
 class Client{post=async(path,options)=>{counts.push({path,...options});if(inputCount instanceof Error)throw inputCount;return{input_tokens:inputCount};};responses={create:async request=>{dispatches++;ledger.push(request);return responses.shift();}};}
 const load=modules({'@/lib/orchestration/routing':{orchestrationChoices:async input=>[{provider:{name:'openai'},modelId:input.planning||input.research||input.review||/Analyze/.test(input.instruction)?'gpt-5.4':'gpt-5-mini',reasoning:'Injected transport fixture'}],orchestrationFailure:async()=>{}},'openai':{__esModule:true,default:Client},'@/lib/missions/store':{rpc:async(name,args)=>{rpcs.push(name);if(name==='specification_call_capacity'&&capacity)return capacity;if(name==='reserve_mission_call'){reservations.push(args);return reserve;}return true;}}});
 return{call:load('@/lib/missions/model').missionModel,ledger,counts,reservations,rpcs,count:()=>dispatches};
}
const response=(text,extra={})=>({status:'completed',output_text:text,output:[],usage:{total_tokens:12},...extra});
test('a choice of source files is a short structured answer in any step, never a draft of the specification',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';
 try{
  for(const [kind,role,version] of [['specification','compose',1],['specification','revise',2],['organization_work','work',1]]){
   const m={...mission(),project_kind:kind,project_evidence:{projectProfile:'game',specificationBudget:{version},repositoryReading:{}}},j=job(m,role,role);
   const answer=JSON.stringify({paths:['lib/a.ts'],find:['needle']}),f=modelFixture([response(answer)],true,12,{authorized:true,metered:true,remainingTokens:120000,sharedRemainingTokens:120000,stageRemainingTokens:120000,callsRemaining:8,routingCallsRemaining:8});
   assert.equal((await f.call({mission:m,job:j},'Choose files','{"files":{}}','none','source_selection')).text,answer);
   const request=f.ledger[0];assert.equal(f.count(),1);assert.equal(f.rpcs.includes('checkpoint_mission_specification_draft'),false,'it is not saved as a draft');
   assert.equal(request.text.format.name,'mission_review_source_selection');assert.equal(request.text.format.strict,true);
   assert.deepEqual(request.text.format.schema.required,['paths','find']);
   assert.ok(request.max_output_tokens<=6000);assert.doesNotMatch(request.instructions,/COMPACT SERIALIZATION|GAME SPECIFICATION/i,kind+' '+role);
  }
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('a specification that has read its repository gets room for the source and for a complete plan',()=>{
 const {missionInputLimit,missionOutputLimit}=modules()('@/lib/missions/request-budget');
 const claim=(role,evidence,kind='specification')=>({mission:{...mission(),project_kind:kind,project_evidence:evidence},job:{role,job_key:role,payload:{}}});
 const recovery={savedSpecificationCheckpoint:{},specificationRecovery:{}},read={repositoryReading:{}};
 for(const role of ['compose','review','revise']){
  assert.equal(missionInputLimit(claim(role,read)),96000,role);assert.equal(missionInputLimit(claim(role,{})),48000,role+' without a reading');
  assert.equal(missionInputLimit(claim(role,read,'research')),48000,'only a specification reads');
 }
 for(const role of ['compose','revise']){
  assert.equal(missionOutputLimit(claim(role,{...recovery,...read}),'x'.repeat(40000)),missionOutputLimit(claim(role,read),'x'.repeat(40000)),'a corrected plan may be as long as a first one');
  assert.equal(missionOutputLimit(claim(role,recovery),'x'),12000,'every step writes the complete plan');
 }
});
test('a repository review chooses its files with a short answer and reads as much as its request leaves room for',async()=>{
 const named={contract:{objective:'Judge the plan',deliverable:'A verdict',acceptance:[],inventory:[]},project:{objective:'Build a board.',clarifications:null,phase:'specification'},missing:[],
  results:[{assignmentId:'a',phase:'specification',step:'compose',role:'compose',finishedAt:'2026-01-01T00:00:00Z',result:{text:'The plan names lib/board/rules.ts.'}}]};
 for(const [material,project,instruction] of [[named,'p','Review the board.'],[null,'p','Review the board.'],[named,'p','Review '+'x'.repeat(4900)],[null,null,'Review the board.']]){
  const m={...mission(),project_id:project,project_kind:'organization_work',repository_id:'repo',objective:instruction,project_evidence:{approvedScopeHash:'h'}},j={...job(m),instruction,payload:{capability:'repository_review'}};
  const seen=[],finished=[],inspections=[];
  const {executeClaim}=modules({'@/lib/missions/inspection':{INSPECTION_RECORD_CHARS:12000,repositoryInspection:async(_,text,choose,allowance,rounds)=>{inspections.push({text,allowance,rounds,choice:await choose('manifest')});return{kind:'read_only_repository_inspection',files:[]};}},
   '@/lib/missions/store':{rpc:async(name,args)=>{if(name==='project_ordered_work_material'){assert.deepEqual(args,{p_job:j.id,p_lease:j.lease});assert.equal(project,'p');return material;}assert.equal(name,'project_org_finish_work');finished.push(args);return true;}}})('@/lib/missions/worker');
  const claim={mission:m,job:j};
  await executeClaim(claim,async(_,text,input,tools,format)=>{seen.push({text,input,tools,format});return{text:'ok',model:'fixture'};});
  assert.deepEqual(seen.map(x=>x.format),['source_selection',undefined]);assert.equal(seen[0].input,'manifest');assert.equal(finished.length,1);
  const [inspection]=inspections,{missionInputLimit}=modules()('@/lib/missions/request-budget');
  const {inspection:shown,...request}=JSON.parse(seen[1].input);
  assert.deepEqual(shown,{kind:'read_only_repository_inspection',files:[]});assert.equal(request.instruction,instruction);
  // The files are chosen for the order with the texts it names; without them for the order alone, as before.
  if(material){assert.equal(inspection.text,JSON.stringify({...request,inspection:null}));assert.match(inspection.text,/lib\/board\/rules\.ts/);}
  else{assert.equal(inspection.text,instruction);assert.deepEqual(request,{objective:m.objective,instruction,evidence:m.project_evidence});}
  assert.equal(inspection.rounds,material?2:1);
  assert.equal(inspection.allowance,missionInputLimit(claim)-JSON.stringify(material?{...request,inspection:null}:request).length-12000);
 }
});
test('an order that reads no repository keeps its request',async()=>{
 const m={...mission(),project_id:'p',project_kind:'organization_work',repository_id:'repo',project_evidence:{approvedScopeHash:'h'}},j={...job(m),payload:{capability:'analysis'}},seen=[];
 await modules({'@/lib/missions/store':{rpc:async()=>null}})('@/lib/missions/worker').executeClaim({mission:m,job:j},async(_,text,input)=>{seen.push(input);return{text:'ok',model:'fixture'};});
 assert.deepEqual(seen,[JSON.stringify({objective:m.objective,instruction:j.instruction,evidence:m.project_evidence,inspection:null})]);
});
test('an ordered review with the longest record and a full request still fits, and only its excerpts give way',async()=>{
 const before=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{
  const long=(directory,end)=>Array.from({length:12},(_,i)=>`${directory}/${String(i).padStart(2,'0')}-${'n'.repeat(185)}.${end}`),chosen=long('lib','ts').slice(0,8),absent=long('gone','ts'),unread=long('view','vue');
  class GitHub{repos={get:async()=>({data:{default_branch:'main'}}),getCommit:async()=>({data:{sha:'a'.repeat(40),commit:{tree:{sha:'tree'}}}})};
   git={getTree:async()=>({data:{truncated:false,tree:[...chosen,...unread].map(path=>({path,type:'blob',mode:'100644',sha:path,size:100}))}}),getBlob:async()=>({data:{encoding:'base64',content:Buffer.from('export const value = 1;\n'.repeat(400)).toString('base64')}})};
   actions={listWorkflowRunsForRepo:async()=>({data:{workflow_runs:Array.from({length:8},(_,id)=>({id,name:'c'.repeat(100),status:'completed',conclusion:'success',head_sha:'a'.repeat(40),html_url:'https://github.com/owner/repo/actions/runs/'+id}))}})};}
  const db={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{repository_full_name:'owner/repo'},error:null})})})})};
  // Where usage is a limit the order stands with its evidence; where it is a record, with the texts it names.
  const named={contract:{objective:'Judge the plan',deliverable:'A verdict',acceptance:[],inventory:[]},project:{objective:'Build a board.',clarifications:null,phase:'specification'},missing:[],
   results:[{assignmentId:'a',phase:'specification',step:'compose',role:'compose',finishedAt:'2026-01-01T00:00:00Z',result:{text:'e'.repeat(40000)}}]};
  for(const material of [null,named]){
  const m={...mission(),project_id:'p',project_kind:'organization_work',repository_id:'repo',project_evidence:material?{approvedScopeHash:'h'}:{results:'e'.repeat(20000)}},inputs=[];
  const {executeClaim}=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async name=>name==='project_ordered_work_material'?material:true}})('@/lib/missions/worker');
  await executeClaim({mission:m,job:{...job(m),payload:{capability:'repository_review'}}},async(_,text,input,tools,format)=>{if(format!=='source_selection')inputs.push(input);return{text:JSON.stringify({paths:[...chosen,...absent,...unread]}),model:'fixture'};});
  const [input]=inputs,{inspection,evidence}=JSON.parse(input);
  assert.ok(input.length<=48000,String(input.length));assert.deepEqual(evidence,m.project_evidence);
  assert.deepEqual(inspection.files.map(file=>file.path),material?chosen:chosen.slice(0,6),'one choice of files shows six, two show eight');assert.ok(inspection.files.every(file=>file.truncated&&file.shownLines>0));
  for(const path of [...absent,...unread])assert.ok(inspection.limitations.some(text=>text.includes(path)),path);
  }
 }finally{if(before===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=before;}
});
test('budget uses counted input with output headroom and conservatively falls back when unavailable',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m),input='Long evidence '.repeat(2000),f=modelFixture([response('Analysis')],true,4000);await f.call({mission:m,job:j},'Analyze',input);assert.equal(f.reservations[0].p_tokens,4000+256+3000);assert.equal(f.counts[0].path,'/responses/input_tokens');assert.equal(f.counts[0].body.input[0].content,input);assert.equal(f.counts[0].body.max_output_tokens,undefined);assert.equal(f.counts[0].timeout,15000);const fallback=modelFixture([response('Analysis')],true,Error('Counting unavailable'));await fallback.call({mission:m,job:j},'Analyze',input);assert.ok(fallback.reservations[0].p_tokens>Buffer.byteLength(input)+3000);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('planner dispatch constrains assignment keys with the actual strict output schema',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m,'plan','plan'),f=modelFixture([response('{}')]);await f.call({mission:m,job:j},'Plan','Objective');const format=f.ledger[0].text.format;assert.equal(format.type,'json_schema');assert.equal(format.strict,true);const assignments=format.schema.properties.assignments;assert.equal(assignments.maxItems,3);assert.equal(assignments.items.additionalProperties,false);assert.equal(assignments.items.properties.key.pattern,'^[a-z][a-z0-9_]{0,24}$');assert.equal(assignments.items.properties.agentId.format,'uuid');assert.equal(assignments.items.properties.instruction.maxLength,5000);const other=modelFixture([response('Analysis')]);await other.call({mission:m,job:job(m)},'Analyze','Input');assert.equal(other.ledger[0].text,undefined);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('real model boundary does not dispatch without a reservation or research permission',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m),f=modelFixture([],false);await assert.rejects(f.call({mission:m,job:j},'instructions','input'),/allowance/);assert.equal(f.count(),0);const g=modelFixture([]);await assert.rejects(g.call({mission:m,job:j},'instructions','input','research'),/permission/);assert.equal(g.count(),0);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('real model tool loop executes only typed calculation and returns its exact result to the model',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m),f=modelFixture([response('',{output:[{type:'function_call',name:'calculate',call_id:'calculation',arguments:JSON.stringify({operation:'multiply',values:[12,175]})}]}),response('2100')]);const r=await f.call({mission:m,job:j},'Calculate','Economics','calculate');assert.equal(r.calculations[0].result,2100);assert.equal(f.count(),2);assert.match(JSON.stringify(f.ledger[1].input),/2100/);assert.equal(f.ledger[0].max_output_tokens,3000);assert.equal(f.ledger[1].tools[0].name,'calculate');assert.match(f.ledger[0].instructions,/independent calculations together/);assert.match(f.ledger[1].instructions,/COMPLETE assigned analysis/);assert.match(f.ledger[1].instructions,/Do not emit tool arguments/);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('mission API rejects forged runtime fields and never runs background work inline',async()=>{
 let invoked=0;const load=modules({'@/lib/missions/store':{rpc:async()=>{invoked++;return mission();},readMission:async()=>({mission:mission(),jobs:[]})}}),route=load('@/app/api/missions/route');const id=randomUUID();const send=body=>route.POST(new NextRequest('http://local/api/missions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
 for(const b of [{action:'start',id,model:'unbounded'},{action:'create',id,objective:'x',agents:[team[0].id],minutes:20,maxCalls:999},{action:'approve',id,payload:{approved:true}}])assert.equal((await send(b)).status,409);
 assert.equal(invoked,0);assert.equal((await send({action:'start',id})).status,200);assert.equal(invoked,1);
});
test('dependent arithmetic keeps its tool available within four model turns and eight total calculations',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m),tool=(id,operation,values)=>response('',{output:[{type:'function_call',name:'calculate',call_id:id,arguments:JSON.stringify({operation,values})}]}),f=modelFixture([tool('labor','multiply',[12,175]),tool('cost','add',[2100,150]),tool('profit','subtract',[3500,2250]),response('Contribution is $1,250 before overhead.')]);const result=await f.call({mission:m,job:j},'Analyze','Economics','calculate');assert.equal(f.count(),4);assert.equal(result.calculations[2].result,1250);assert.equal(f.ledger[1].tools[0].name,'calculate');assert.equal(f.ledger[2].tools[0].name,'calculate');assert.equal(f.ledger[3].tools,undefined);assert.match(f.ledger[3].instructions,/No tools remain/);const nine=Array.from({length:9},(_,i)=>({type:'function_call',name:'calculate',call_id:String(i),arguments:'{"operation":"add","values":[1,2]}'}));const excess=modelFixture([response('',{output:nine}),response('Eight valid calculations completed; ninth request rejected.')]);const clipped=await excess.call({mission:m,job:j},'Analyze','Economics','calculate');assert.equal(excess.count(),2);assert.equal(clipped.calculations.length,8);assert.equal(excess.ledger[1].input.filter(x=>x.type==='function_call_output').length,9);assert.match(excess.ledger[1].input.at(-1).output,/allowance exhausted/);assert.match(clipped.text,/ninth request rejected/);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('qualitative analysis can finish without fabricating a calculation',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission(),j=job(m),f=modelFixture([response('The evidence favors a focused positioning strategy.')]);const result=await f.call({mission:m,job:j},'Compare qualitative positioning','No numerical assumptions are supplied.','calculate');assert.equal(result.calculations.length,0);assert.equal(f.count(),1);assert.equal(f.ledger[0].tool_choice,'auto');assert.match(result.text,/positioning strategy/);}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('a section-specific word limit does not become a limit on the entire report',async()=>{
 for(const objective of ['Write a report with an executive summary of at most 3 words.','Write a report. The executive summary must be at most 3 words.','Write a report. At most 3 words for the executive summary.']){const m=mission();m.objective=objective;const compose={...job(m,'compose','compose'),status:'completed',result:{text:'Summary: Proceed.\n\nThe complete report contains additional supported detail.'}},review=job(m,'review','review');let committed;const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:review},async(_,instruction)=>({text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'}));assert.equal(committed.p_result.wordLimit,null);assert.equal(committed.p_result.verdict,'pass');assert.equal(committed.p_mission_status,'completed');}
});
test('a calculator continuation cannot masquerade as a completed analysis',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{for(const output of ['{"operation":"add","values":[2100,150]}','Next calculation.{"operation":"add","values":[2100,150]}','```json\n{"operation":"add","values":[2100,150]}\n```']){const m=mission(),j=job(m),f=modelFixture([response('',{output:[{type:'function_call',name:'calculate',call_id:'one',arguments:'{"operation":"multiply","values":[12,175]}'}]}),response(output)]);await assert.rejects(f.call({mission:m,job:j},'Analyze','Economics','calculate'),/tool arguments instead/);assert.equal(f.count(),2);assert.equal(f.ledger[0].tool_choice,'auto');assert.equal(f.ledger[0].model,'gpt-5.4');}}finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});

test('an approving model cannot bypass an explicit whole-response word limit',async()=>{
 const m=mission();m.objective='Give a recommendation in no more than 3 words.';const compose={...job(m,'compose','compose'),status:'completed',result:{text:'This candidate is clearly too long'}},review=job(m,'review','review');let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:review},async(_,instruction)=>({text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'}));assert.equal(committed.p_result.verdict,'changes_requested');assert.equal(committed.p_result.wordCount,6);assert.equal(committed.p_result.wordLimit,3);assert.equal(committed.p_final,null);assert.equal(committed.p_children.length,2);assert.match(committed.p_result.summary,/entire deliverable contains 6/);
 review.job_key='review_again';const revision={...compose,job_key:'revision'};const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[revision,review]}),rpc:async(_,args)=>{committed=args;return true;}}});await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_,instruction)=>({text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'}));assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_final,null);assert.equal(committed.p_children.length,0);
});

test('Executive coding approval delegates to Developer project without bypassing its contract or issuing another GitHub issue',async()=>{
 const m=mission();m.repository_id=randomUUID();m.objective='Build a playable browser game with deterministic rules';m.team[0].config.development=true;
 const j=job(m,'development','coding');j.payload={};
 const task={id:j.id,actor_id:randomUUID(),chat_id:randomUUID(),external:{issueUrl:'https://github.com/owner/repo/issues/650'}};
 const projects=[],commits=[];let status='running';
 const {executeClaim}=modules({
  '@/lib/projects/store':{projectRpc:async(name,args)=>{projects.push({name,args});return {id:args.p_id,status,result:status==='completed'?'VERIFIED DEVELOPER ACCEPTANCE':null};},getDevelopmentProjectContext:async()=>null,acceptanceBinding:()=>({})},
  '@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(name,args)=>{if(name==='mission_development_task')return task;if(name==='commit_mission_work'){commits.push(args);return true;}assert.fail('Unexpected RPC '+name);}},
 })('@/lib/missions/worker');
 const execute=()=>executeClaim({mission:m,job:j},()=>assert.fail('Delegation must not execute a coding model'));
 await execute();assert.equal(commits.at(-1).p_status,'awaiting_approval');assert.equal(projects.length,0);
 j.payload.approved=true;
 await execute();assert.equal(commits.at(-1).p_status,'waiting_external');assert.equal(projects.length,1);
 assert.equal(projects[0].name,'create_game_work_project');assert.equal(projects[0].args.p_request,'executive-delegated:'+m.id);
 assert.equal(projects[0].args.p_actor,task.actor_id);assert.equal(projects[0].args.p_chat,task.chat_id);assert.equal(projects[0].args.p_repository,m.repository_id);
 assert.equal(commits.at(-1).p_result.delegatedProjectId,projects[0].args.p_id);
 j.payload.approved=true;await execute();assert.equal(projects[1].args.p_id,projects[0].args.p_id);assert.equal(commits.at(-1).p_status,'waiting_external');
 status='completed';await execute();assert.equal(commits.at(-1).p_status,'completed');assert.equal(commits.at(-1).p_result.output,'VERIFIED DEVELOPER ACCEPTANCE');
 for(status of ['blocked','failed','stopped']){await execute();assert.equal(commits.at(-1).p_mission_status,'blocked');assert.equal(commits.at(-1).p_final,null);assert.equal(commits.at(-1).p_result.projectStatus,status);assert.match(commits.at(-1).p_result.detail,new RegExp(status));}
});

test('an approval carrying essential missing input stays blocked and preserves the actual question',async()=>{
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:'A plausible candidate'}},j=job(m,'review','review');let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,j]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
 const clarification={question:'What delivery cost should this analysis use?',missingFact:'Delivery cost',essential:true};
 await executeClaim({mission:m,job:j},async(_,instruction)=>({text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify({...verdict(),clarification}):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'}));
 assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_final,null);assert.equal(committed.p_children.length,0);
 assert.equal(committed.p_result.verdict,'blocked');assert.equal(committed.p_result.clarification.essential,true);assert.equal(committed.p_result.detail,clarification.question);
});
test('research requires native URL citations and uses a capable model without relaxing its budget',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{
  const m=mission(),j=job(m);j.agent_id=m.team[1].id;
  const cited=response('Primary provider finding',{output:[{type:'web_search_call'},{type:'message',content:[{type:'output_text',annotations:[{type:'url_citation',url:'https://provider.example/diagnostic',title:'Provider diagnostic'}]}]}]});
  const f=modelFixture([cited]);const result=await f.call({mission:m,job:j},'Research','Find comparable providers','research');assert.equal(f.ledger[0].model,'gpt-5.4');assert.equal(f.ledger[0].max_tool_calls,4);assert.equal(result.sources[0].url,'https://provider.example/diagnostic');assert.equal(f.reservations[0].p_tokens,12+256+3000+32000);
  const uncited=modelFixture([response('Remembered URL https://provider.example',{output:[{type:'web_search_call'},{type:'message'}]})]);await assert.rejects(uncited.call({mission:m,job:j},'Research','Find providers','research'),/no cited live sources/);
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});

test('research accepts explicit links only when independently present in native consulted-source metadata',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{
  const m=mission(),j=job(m);j.agent_id=m.team[1].id;const url='https://provider.example/diagnostic';
  const f=modelFixture([response('Offering [primary source]('+url+')',{output:[{type:'web_search_call',action:{type:'search',sources:[{type:'url',url}]}}]})]);
  const r=await f.call({mission:m,job:j},'Research','Find providers','research');assert.equal(r.sources[0].url,url);const bare=modelFixture([response('Provider page: '+url+'.',{output:[{type:'web_search_call',action:{type:'search',sources:[{type:'url',url}]}}]})]);const b=await bare.call({mission:m,job:j},'Research','Find providers','research');assert.equal(b.sources[0].url,url);assert.deepEqual(Array.from(f.ledger[0].include),['web_search_call.action.sources']);
  for(const text of ['Unsupported [source](https://invented.example/)','No citation in this answer']){
   const bad=modelFixture([response(text,{output:[{type:'web_search_call',action:{type:'search',sources:[{type:'url',url}]}}]})]);
   await assert.rejects(bad.call({mission:m,job:j},'Research','Find providers','research'),error=>{assert.match(error.message,/no cited live sources/);assert.equal(error.partial.text,text);assert.equal(error.partial.consultedSources[0],url);return true;});
  }
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});

test('project specification schedules direct composition and independent review without repository execution or another planner call',async()=>{const m={...mission(),project_kind:'specification',objective:'ORIGINAL OUTCOME: Build a two-stage token board. REVIEWED RESEARCH: persisted source evidence. Produce ONLY the project specification JSON.'},j=job(m,'plan','plan');let committed;const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{assert.equal(n,'commit_mission_work');committed=a;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:j},()=>assert.fail('The specification already has reviewed research; no general planner is needed'));assert.equal(m.repository_id,null);assert.deepEqual(Array.from(committed.p_children,c=>c.key),['compose','review']);assert.equal(committed.p_children[0].role,'compose');assert.equal(committed.p_children[0].dependencies.length,0);assert.deepEqual(Array.from(committed.p_children[1].dependencies),['compose']);assert.match(committed.p_children[0].instruction,/every original requirement/);assert.equal(committed.p_mission_status,null);});

test('saved project phase governs resumed legacy composition and both independent review passes without losing the original goal',async()=>{const m={...mission(),project_kind:'specification',objective:'ORIGINAL OUTCOME: Build a two-stage token board. REVIEWED RESEARCH: immutable source sentinel. Produce ONLY project specification JSON.'},compose={...job(m,'compose','compose'),instruction:'A blocker report stating implementation cannot begin without a connected repository.'},calls=[],contract={path:'/token-board',scenarios:[{name:'board',steps:[{action:'expectText',selector:'#stage',value:'1'}]}]},plan={name:'Token board',summary:'A board with two stages',requirements:['two-stage token board'],allowedPaths:['app/token-board/'],milestones:[{title:'Board',instruction:'Build the board',contract}],finalContract:contract};let saved=[compose],committed;const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:saved}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:compose},async(_,instruction,input)=>{calls.push({instruction,input});return{text:JSON.stringify(plan),sources:[],calculations:[],model:'fixture'};});assert.match(calls[0].instruction,/SERVER-ASSIGNED PROJECT PHASE: specification/);assert.match(calls[0].instruction,/Do not infer that the project lacks a repository/);assert.match(calls[0].input,/immutable source sentinel/);assert.equal(JSON.parse(calls[0].input).projectPhase,'specification');assert.match(committed.p_result.text,/two-stage token board/);compose.status='completed';compose.result=committed.p_result;const review=job(m,'review','review');saved=[compose,review];await executeClaim({mission:m,job:review},async(_,instruction,input)=>{calls.push({instruction,input});return{text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'};});assert.equal(calls.length,3);for(const call of calls.slice(1)){assert.match(call.instruction,/SERVER-ASSIGNED PROJECT PHASE: specification/);assert.match(call.input,/two-stage token board/);}assert.doesNotMatch(calls[1].input,/candidate/);assert.equal(committed.p_result.verdict,'pass');assert.equal(committed.p_mission_status,'completed');});

test('final project assessment uses actual integrated evidence and retains rejection of incomplete whole-project outcomes',async()=>{const m={...mission(),project_kind:'assessment',objective:'ORIGINAL OUTCOME: Build a complete game with AI and human play. Independently assess the ENTIRE outcome.',project_evidence:{finalIntegratedEvidence:{head:'a'.repeat(40),changedFiles:[{path:'app/game/page.tsx',patch:'INTEGRATED_SOURCE_SENTINEL'}]},preview:{browserAcceptance:{passed:true,checks:[{name:'Move token',passed:true}]}}}},plan=job(m,'plan','plan');let saved=[plan],committed;const calls=[];const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:saved}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:plan},()=>assert.fail('Verified implementation evidence does not need another generic planner'));assert.deepEqual(Array.from(committed.p_children,c=>c.key),['compose','review']);assert.match(committed.p_children[0].instruction,/ENTIRE original user outcome/);assert.match(committed.p_children[1].instruction,/absent same-head deployed-browser proof/);const compose={...job(m,'compose','compose'),instruction:committed.p_children[0].instruction};saved=[compose];await executeClaim({mission:m,job:compose},async(_,instruction,input)=>{calls.push({instruction,input});return{text:'AI opponent evidence is missing; project is incomplete.',sources:[],calculations:[],model:'fixture'};});assert.match(calls[0].instruction,/SERVER-ASSIGNED PROJECT PHASE: assessment/);assert.match(calls[0].instruction,/Do not invent execution or waive any missing requirement/);assert.match(calls[0].input,/INTEGRATED_SOURCE_SENTINEL/);assert.match(calls[0].input,/browserAcceptance/);compose.status='completed';compose.result=committed.p_result;const review=job(m,'review','review');saved=[compose,review];await executeClaim({mission:m,job:review},async(_,instruction,input)=>{calls.push({instruction,input});return{text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict('revise')):JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'};});for(const call of calls.slice(1))assert.match(call.instruction,/SERVER-ASSIGNED PROJECT PHASE: assessment/);assert.match(calls[2].input,/INTEGRATED_SOURCE_SENTINEL/);assert.equal(committed.p_result.verdict,'changes_requested');assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);});

test('malformed independent assessment gets one durable draft-blind retry and remains blocked after a second invalid contract',async()=>{for(const succeeds of [true,false]){const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:'PRIVATE_DRAFT_SENTINEL'}},review=job(m,'review','review'),commits=[],seen=[];let claimed=false;const {runMissionBatch}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:review};}assert.equal(n,'commit_mission_work');commits.push(a);return true;}}})('@/lib/missions/worker');const bad={...assessment,taskContract:{...assessment.taskContract,conflicts:[{sourceIds:['invented-source'],resolution:'Unsupported citation'}]}};const model=async(_,instruction,input)=>{seen.push({instruction,input});return{text:instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict()):JSON.stringify(review.attempts===1||!succeeds?bad:assessment),sources:[],calculations:[],model:'fixture'};};await runMissionBatch(model);assert.equal(commits[0].p_status,'queued');assert.equal(commits[0].p_mission_status,null);assert.match(commits[0].p_result.reviewContractFeedback,/Invalid task conflict provenance/);assert.equal(seen.length,1);assert.doesNotMatch(seen[0].input,/PRIVATE_DRAFT_SENTINEL/);review.attempts=2;review.result=commits[0].p_result;claimed=false;await runMissionBatch(model);assert.match(seen[1].input,/CONTRACT_VALIDATOR_FEEDBACK/);assert.match(seen[1].input,/latest-user/);assert.doesNotMatch(seen[1].input,/PRIVATE_DRAFT_SENTINEL/);assert.equal(commits[1].p_mission_status,succeeds?'completed':'blocked');assert.equal(commits[1].p_status,succeeds?'completed':'failed');if(succeeds){assert.equal(seen.length,3);assert.match(seen[2].input,/PRIVATE_DRAFT_SENTINEL/);}else assert.equal(seen.length,2);}});

test('game specification can express arbitrary exact states without sending an unsupported open JSON schema',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';
 try{
  const m={...mission(),project_kind:'specification',project_evidence:{projectProfile:'game'}},j=job(m,'compose','compose');
  const f=modelFixture([response('{"game":{"state":{"arbitrary":1}}}')]);await f.call({mission:m,job:j},'Produce JSON for the complete game specification','Saved game requirements');
  assert.equal(f.ledger[0].text.format.type,'json_object');assert.equal(f.ledger[0].max_output_tokens,16000);
  const normal=modelFixture([response('{}')]);await normal.call({mission:{...m,project_evidence:null},job:j},'Produce JSON','Ordinary software specification');
  assert.equal(normal.ledger[0].text.format.type,'json_schema');assert.equal(normal.ledger[0].text.format.schema.properties.game,undefined);
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});

test('measured whole-candidate length reaches review before judgment, including the research objective',async()=>{
 for(const limit of [3,700]){const m=mission();m.objective=`Original build context. Give concise source-supported findings in at most ${limit} words. Do not implement.`;
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:'Six complete words constitute this candidate'}},review=job(m,'review','review');let committed;const inputs=[];
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:review},async(_,instruction,input)=>{inputs.push(input);if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){const evidence=JSON.parse(input.split('Evidence and candidate:\n')[1]);assert.equal(evidence.measuredLength.wordCount,6);assert.equal(evidence.measuredLength.wordLimit,limit);assert.match(instruction,/never estimate a conflicting count/);return{text:JSON.stringify(verdict()),sources:[],calculations:[],model:'fixture'};}return{text:JSON.stringify(assessment),sources:[],calculations:[],model:'fixture'};});
 assert.doesNotMatch(inputs[0],/Six complete words/);assert.equal(committed.p_result.wordLimit,limit);assert.equal(committed.p_result.verdict,limit===3?'changes_requested':'pass');
 }
});

test('research recovery sends substantive findings without duplicate historical assessments',async()=>{
 const m=mission();m.project_kind='research';m.project_evidence={researchRecovery:{sourceMissionId:'saved-source-mission',lastCandidate:{text:'OLD_CANDIDATE_SENTINEL'},independentFindings:{verdict:'changes_requested',findings:['Remove peripheral API detail'],blindCriteria:'HISTORICAL_ASSESSMENT_SENTINEL'.repeat(1200),summary:'DUPLICATE_SUMMARY',checks:[{id:'retained-rule',passed:true,evidence:'DUPLICATE_PASSED_CHECK'.repeat(900)},{id:'economy',passed:false,evidence:'Peripheral API details impair the requested concise brief'}]}}};
 const before=JSON.stringify(m.project_evidence),compose={...job(m,'compose','compose'),status:'completed',result:{text:'NEW_CANDIDATE_SENTINEL'}},review=job(m,'review','review'),work={...job(m,'work','source'),status:'completed',result:{text:'PRIMARY_SOURCE_EVIDENCE'}};let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[work,compose,review]}),rpc:async(_,args)=>{committed=args;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:review},async(_,instruction,input)=>{assert.ok(input.length<48000);if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){assert.match(input,/PRIMARY_SOURCE_EVIDENCE/);assert.match(input,/NEW_CANDIDATE_SENTINEL/);assert.match(input,/Remove peripheral API detail/);assert.match(input,/Peripheral API details impair/);assert.doesNotMatch(input,/OLD_CANDIDATE_SENTINEL|HISTORICAL_ASSESSMENT_SENTINEL|DUPLICATE_PASSED_CHECK|DUPLICATE_SUMMARY/);}return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),sources:[],calculations:[],model:'fixture'};});
 assert.equal(committed.p_result.verdict,'pass');assert.equal(JSON.stringify(m.project_evidence),before,'Complete audit evidence remains unchanged');
 const {researchRecoveryEvidence}=modules()('@/lib/missions/research-evidence');assert.match(JSON.stringify(researchRecoveryEvidence(m.project_evidence,true)),/OLD_CANDIDATE_SENTINEL/);
});

test('game specification records provider truncation and retries only its first output-limit failure',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game'};const j=job(m,'compose','compose'),f=modelFixture([response('',{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}})]);await assert.rejects(f.call({mission:m,job:j},'Compose','Source'),e=>e.partial?.incompleteReason==='max_output_tokens'&&e.partial.outputTokenLimit===16000);assert.match(f.ledger[0].instructions,/minified complete JSON/);assert.match(f.ledger[0].instructions,/40,000 characters/);assert.match(f.ledger[0].instructions,/setup, action, turn, phase/);assert.match(f.ledger[0].instructions,/including engine architecture/);
 for(const [kind,profile,reason,attempts,retry] of [['specification','game','max_output_tokens',1,true],['specification','game','max_output_tokens',2,false],['specification','software','max_output_tokens',1,false],['development','game','max_output_tokens',1,false],['specification','game','content_filter',1,false],['specification','game',null,1,false]]){
  m.project_kind=kind;m.project_evidence={projectProfile:profile};j.attempts=attempts;let claimed=false,committed;const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}});const {MissionModelFailure}=load('@/lib/missions/model');await load('@/lib/missions/worker').runMissionBatch(async()=>{throw new MissionModelFailure('Model output incomplete: incomplete',{incompleteReason:reason,outputTokenLimit:16000});});assert.equal(committed.p_status,retry?'queued':'failed');assert.equal(committed.p_mission_status,retry?null:'blocked');assert.equal(committed.p_result.incompleteReason,reason);
 }
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});

test('failed Responses retain provider errors and transient codes retry once without treating invalid prompts as transient',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{
 for(const code of ['server_error','rate_limit_exceeded','invalid_prompt']){const m=mission(),j=job(m),f=modelFixture([response('',{status:'failed',error:{code,message:'Provider diagnostic'}})]);await assert.rejects(f.call({mission:m,job:j},'Analyze','Source'),e=>e.partial?.providerErrorCode===code&&e.partial.providerErrorMessage==='Provider diagnostic');
 let claimed=false,committed;const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}});const {MissionModelFailure}=load('@/lib/missions/model');await load('@/lib/missions/worker').runMissionBatch(async()=>{throw new MissionModelFailure('Model output incomplete: failed',{providerErrorCode:code,providerErrorMessage:'Provider diagnostic'});});assert.equal(committed.p_status,code==='invalid_prompt'?'failed':'queued');assert.equal(committed.p_result.providerErrorCode,code);
 }
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});
test('HTTP status retries retained management transport once without interpreting denial text as authority',async()=>{
 const cases=[
  ...[502,429,500,503,504].map(status=>({error:{name:'HttpError',status,message:'Server Error'},retry:true})),
  {error:{name:'HttpError',response:{status:502},message:'Server Error'},retry:true},
  ...[400,401,402,403,404,422,501].map(status=>({error:{name:'HttpError',status,message:'502 rate limit'},retry:false})),
  {error:{name:'HttpError',status:'502',message:'Server Error'},retry:false},
  {error:Error('fetch failed'),retry:true},
  // A refusal raised in PostgreSQL is an answer, whatever words it quotes; the way to the database can still fail.
  {error:Error('Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Opening incomplete, decision not saved: no direct report holds connection_timeout."}'),retry:false},
  {error:Error('Mission state operation failed: {"code":"57014","details":null,"hint":null,"message":"canceling statement due to statement timeout"}'),retry:true},
  {error:Error('Mission state operation failed: TypeError: fetch failed'),retry:true},
  {error:{name:'HttpError',status:502,message:'Server Error'},attempts:2,retry:false},
 ];
 for(const item of cases){
  const m=mission();m.project_kind='management';const j=job(m);j.attempts=item.attempts??1;
  j.payload={deterministicPackageCommissioning:{receiptId:randomUUID(),sourceAssignmentId:randomUUID()}};
  let claim={mission:m,job:j},committed;const original=JSON.stringify(claim);
  const load=modules({'@/lib/projects/organization':{executeManagementClaim:async()=>{throw item.error;},ManagementCommandRejection:class extends Error{},directorRecoveryRelease:()=>undefined},
   '@/lib/missions/store':{rpc:async(name,args)=>{if(name==='claim_mission_work'){const next=claim;claim=null;return next;}if(name==='commit_mission_work')committed=args;return true;}}},{Error});
  const result=await load('@/lib/missions/worker').runMissionBatch(()=>assert.fail('Infrastructure retry must not call a model'));
  assert.equal(committed.p_status,item.retry?'queued':'failed',JSON.stringify(item));assert.equal(committed.p_mission_status,item.retry?null:'blocked');
  assert.equal(committed.p_id,j.id);assert.equal(committed.p_lease,j.lease);assert.equal(committed.p_final,null);
  assert.equal(committed.p_result.diagnostic.httpStatus,typeof item.error.status==='number'?item.error.status:item.error.response?.status);
  assert.equal(result.outcomes[0].status,item.retry?'retrying':'blocked');assert.equal(JSON.stringify({mission:m,job:j}),original,'Requeue must not reset consumed attempts or replace retained authority');
 }
});
test('HTTP transport retries preserve signed, checkpoint and unresolved-provider exclusions',async()=>{
 for(const kind of ['package-signed','director-signed','one-shot','checkpoint','unresolved','authority-rejection']){
  const m=mission();m.project_kind='management';if(kind==='package-signed')m.project_evidence={packageExecutionAuthorizationId:randomUUID()};
  if(kind==='one-shot')m.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5';const j=job(m);let claim={mission:m,job:j},committed,error;
  class ManagementCommandRejection extends Error{evidence={code:'invalid_authority'};}
  const load=modules({'@/lib/projects/organization':{executeManagementClaim:async()=>{throw error;},ManagementCommandRejection,directorRecoveryRelease:()=>kind==='director-signed'?'signed-release':undefined},
   '@/lib/missions/store':{rpc:async(name,args)=>{if(name==='claim_mission_work'){const next=claim;claim=null;return next;}if(name==='commit_mission_work')committed=args;return true;}}},{Error});
  const {MissionModelFailure}=load('@/lib/missions/model');
  error=kind==='checkpoint'||kind==='unresolved'?Object.assign(new MissionModelFailure('Server Error',{[kind==='checkpoint'?'checkpointFailed':'providerOutcomeUnresolved']:true}),{status:502}):kind==='authority-rejection'?new ManagementCommandRejection('Invalid authority despite upstream 502'):{status:502,message:'Server Error'};
  await load('@/lib/missions/worker').runMissionBatch(()=>assert.fail('No provider call'));
  assert.equal(committed.p_status,'failed',kind);assert.equal(committed.p_mission_status,'blocked',kind);assert.equal(j.attempts,1);
  if(kind==='authority-rejection')assert.deepEqual(committed.p_result.managementCommandRejection,error.evidence);
  if(kind==='checkpoint')assert.equal(committed.p_result.checkpointFailed,true);
  if(kind==='unresolved')assert.equal(committed.p_result.providerOutcomeUnresolved,true);
 }
});
test('uncertain trial provider outcome never enters the transient retry path',async()=>{
 const m=mission(),j=job(m);
 j.attempts=1;
 let claim={mission:m,job:j},committed;
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(name,args)=>{
  if(name==='claim_mission_work'){const next=claim;claim=null;return next;}
  if(name==='commit_mission_work')committed=args;
  return true;
 }}});
 const {MissionModelFailure}=load('@/lib/missions/model');
 await load('@/lib/missions/worker').runMissionBatch(async()=>{
  throw new MissionModelFailure('Provider fetch failed after dispatch',{providerOutcomeUnresolved:true});
 });
 assert.equal(committed.p_status,'failed');
 assert.equal(committed.p_mission_status,'blocked');
 assert.equal(committed.p_result.providerOutcomeUnresolved,true);
});
test('oversized game specification is rejected before review and repairs once against validation feedback',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture(),valid={name:'Counter',summary:'A controlled counter',requirements:['Increment and reject invalid actions'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule',contract:f.contract}],finalContract:f.contract,game:f.game};
 const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game'};const j=job(m,'compose','compose');let claimed=false,committed,seen;
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}});const worker=load('@/lib/missions/worker');
 const oversized={...valid,requirements:Array(30).fill('x'.repeat(500)),summary:'x'.repeat(1800),milestones:Array.from({length:6},(_,i)=>({...valid.milestones[0],title:'Work package '+i,instruction:'x'.repeat(3500),contract:i===5?f.contract:{path:f.contract.path,scenarios:[{name:'alternate'+i,steps:[{action:'expectText',selector:'#'+('x'.repeat(490)),value:'x'.repeat(2000)}]}]}}))};for(const invalid of [oversized,{...valid,game:undefined}]){claimed=false;await worker.runMissionBatch(async()=>({text:JSON.stringify(invalid),sources:[],calculations:[],model:'fixture'}));assert.equal(committed.p_status,'queued');assert.equal(committed.p_mission_status,null);assert.match(committed.p_result.specificationValidationFeedback,/approval\/evidence package|Game specification requires/);assert.equal(committed.p_final,null);}
 j.attempts=2;j.result=committed.p_result;claimed=false;await worker.runMissionBatch(async(_,instruction,input)=>{seen=input;return{text:JSON.stringify(valid,null,2),sources:[],calculations:[],model:'fixture'};});assert.match(seen,/specificationValidationFeedback/);assert.equal(committed.p_status,'completed',JSON.stringify(committed.p_result));assert.equal(committed.p_result.text,JSON.stringify(valid));assert.equal(committed.p_mission_status,null,'Validation is not independent approval');
});

test('game review sees a lossless shared-contract view and completion retains the full original specification',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture();const full={name:'Counter',summary:'Complete game',requirements:['Increment with no invalid-state mutation'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete',instruction:'Implement all requirements',contract:f.contract}],finalContract:f.contract,game:f.game};const text=JSON.stringify(full);
 const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game'};const compose={...job(m,'compose','compose'),status:'completed',result:{text}},review=job(m,'review','review');let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');await executeClaim({mission:m,job:review},async(_,instruction,input)=>{if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){const evidence=JSON.parse(input.split('Evidence and candidate:\n')[1]),candidate=evidence.candidate.result;assert.match(instruction,/GAME REVIEW REPRESENTATION/);assert.equal(candidate.text,undefined);assert.equal(candidate.specification.specificationFormat,undefined);assert.equal(candidate.specification.milestones[0].contract,undefined);assert.equal(candidate.specification.milestones[0].contractRef,'finalContract');assert.deepEqual(candidate.specification.finalContract,full.finalContract);const browser=candidate.specification.game.acceptance.scenarios.find(s=>s.kind==='browser');assert.equal(browser.steps,undefined);assert.equal(browser.stepsRef,`finalContract.scenarios[name=${browser.id}].steps`);assert.deepEqual(JSON.parse(JSON.stringify(modules()('@/lib/projects/contract').validateProjectPlan(expandSpecificationEvidence(candidate.specification)))),full);assert.deepEqual(candidate.specification.game.rules,full.game.rules);assert.deepEqual(candidate.specification.game.acceptance.scenarios.find(s=>s.kind==='model'),full.game.acceptance.scenarios.find(s=>s.kind==='model'));assert.match(candidate.fullSpecificationHash,/^[a-f0-9]{64}$/);assert.match(candidate.referenceNote,/every original requirement/);}return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),sources:[],calculations:[],model:'fixture'};});assert.equal(committed.p_final,text);assert.equal(compose.result.text,text);assert.equal(committed.p_result.verdict,'pass');
});

test('game second-pass review keeps findings but omits duplicated large prior-check matrices',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture();
 const full={name:'Counter',summary:'Game',requirements:['Preserve original rules'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete',instruction:'All rules',contract:f.contract}],finalContract:f.contract,game:f.game};
 const m={...mission(),project_kind:'specification',project_evidence:{projectProfile:'game'},objective:'Review saved game with original requirements.'};
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:JSON.stringify(full)}};
 const checks=Array.from({length:250},(_,i)=>({id:'req-'+i,passed:false,evidence:'Previous details '+String(i).repeat(250)}));
 const previous={...job(m,'review','review'),status:'completed',result:{verdict:'changes_requested',findings:['Preserve the full browser scenarios'],checks}};
 const revision={...job(m,'revise','revision'),status:'completed',result:{text:JSON.stringify(full)}};
 const again=job(m,'review','review_again');let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,previous,revision,again]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:again},async(_,instruction,input)=>{
  if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){
   assert.ok(input.length<48000,'Repeated checks must not exhaust the independent review context');
   const evidence=JSON.parse(input.split('Evidence and candidate:\n')[1]);
   assert.equal(evidence.priorFindings[0].priorCheckCount,checks.length);
   assert.equal(evidence.priorFindings[0].checks,undefined);
   assert.deepEqual(Array.from(evidence.priorFindings[0].findings),['Preserve the full browser scenarios']);
   assert.deepEqual(JSON.parse(JSON.stringify(modules()('@/lib/projects/contract').validateProjectPlan(expandSpecificationEvidence(evidence.candidate.result.specification)))),full);
  }
  return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),sources:[],calculations:[],model:'fixture'};
 });
 assert.equal(committed.p_mission_status,'completed');
 assert.equal(committed.p_result.verdict,'pass');
});

test('validation repair receives the rejected draft and stops after the third attempt',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture();
 const draft={name:'Counter',summary:'Saved draft sentinel',requirements:['Increment and reject invalid actions'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule',contract:f.contract}],finalContract:f.contract,game:f.game};
 const m={...mission(),project_kind:'specification',project_evidence:{projectProfile:'game'}};
 draft.game.rules.rules[0].category='invalid-category';
 const j={...job(m,'compose','compose'),attempts:2,result:{specificationValidationFeedback:'Invalid scenario count',rejectedSpecification:JSON.stringify(draft)}};let claimed=false,committed;
 const worker=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}})('@/lib/missions/worker');
 const invalid=async(_,instruction,input)=>{const data=JSON.parse(input);assert.equal(data.rejectedDraft.specification.summary,'Saved draft sentinel');assert.match(data.rejectedDraft.instruction,/100 total browser steps/);assert.equal(data.rejectedDraft.specification.milestones[0].contractRef,'finalContract');return{text:'{}',sources:[],calculations:[],model:'fixture'};};
 await worker.runMissionBatch(invalid);assert.equal(committed.p_status,'queued');
 j.attempts=3;claimed=false;await worker.runMissionBatch(invalid);assert.equal(committed.p_status,'failed');assert.equal(committed.p_mission_status,'blocked');
});

test('oversized rejected drafts cannot overflow the repair model input or disappear from storage',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture();f.game.rules.stateModel.initialState.large='x'.repeat(120000);
 const draft={name:'Counter',summary:'Oversized draft',requirements:['Retain original requirement'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every rule',contract:f.contract}],finalContract:f.contract,game:f.game};
 const text=JSON.stringify(draft),m={...mission(),objective:'Authoritative original requirement sentinel',project_kind:'specification',project_evidence:{projectProfile:'game'}},j={...job(m,'compose','compose'),result:{specificationValidationFeedback:'Specification exceeds bounded package',rejectedSpecification:text}};
 const worker=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async()=>true}})('@/lib/missions/worker');
 await assert.rejects(worker.executeClaim({mission:m,job:j},async(_,instruction,input)=>{assert.ok(input.length<96000);const data=JSON.parse(input);assert.equal(data.objective,m.objective);assert.equal(data.rejectedDraft.specificationOmitted,true);assert.equal(data.rejectedDraft.specification,undefined);assert.ok(data.rejectedDraft.uniqueCharacters>48000);assert.ok(data.rejectedDraft.assessmentCapacity.requiredCharacters>data.rejectedDraft.assessmentCapacity.maximumCharacters);assert.ok(data.rejectedDraft.currentValidation.length<=600);throw Error('fixture stop after inspecting bounded input');}),/fixture stop/);
 assert.equal(j.result.rejectedSpecification,text);
});


test('unfittable original repair context blocks honestly and preserves the rejected draft',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture();
 const draft={name:'Counter',summary:'Saved draft',requirements:['Retain every requirement'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete',instruction:'Build all rules',contract:f.contract}],finalContract:f.contract,game:f.game};
 draft.game.rules.rules[0].category='invalid-category';
 const text=JSON.stringify(draft),m={...mission(),objective:'x'.repeat(96000),project_kind:'specification',project_evidence:{projectProfile:'game'}},j={...job(m,'compose','compose'),attempts:2,result:{specificationValidationFeedback:'Invalid scenario count',rejectedSpecification:text}};let claimed=false,committed;
 const worker=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}})('@/lib/missions/worker');
 await worker.runMissionBatch(()=>assert.fail('No unbounded model input may be sent'));
 assert.equal(committed.p_status,'failed');assert.equal(committed.p_result.repairContextOverflow,true);assert.equal(committed.p_result.rejectedSpecification,text);assert.equal(committed.p_result.specificationValidationFeedback,j.result.specificationValidationFeedback);
});


test('a saved specification made valid by a platform fix is reused without inference and still needs review',async()=>{
 const {gameFixture}=await import('./fixtures/game-project.mjs');const f=gameFixture(),draft={name:'Counter',summary:'Saved full draft',requirements:['All original requirements'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete',instruction:'Build all rules',contract:f.contract}],finalContract:f.contract,game:f.game};
 const m={...mission(),project_kind:'specification',project_evidence:{projectProfile:'game'}},j={...job(m,'compose','compose'),result:{specificationValidationFeedback:'Old capacity estimate',rejectedSpecification:JSON.stringify(draft)}};let committed;
 const worker=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');
 await worker.executeClaim({mission:m,job:j},()=>assert.fail('Do not regenerate a valid saved draft'));
 assert.equal(committed.p_result.text,JSON.stringify(draft));assert.equal(committed.p_result.recovery.kind,'revalidated_saved_specification');assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);
});

test('read-only legacy repository jobs inspect evidence without dispatching a coding task or requesting approval',async()=>{
 const m=mission();m.repository_id='saved-repo';m.objective='Audit the connected repository read-only; do not modify code.';
 const j=job(m,'development','source_audit');let committed;let dispatched=0;const calls=[];
 const inspection={kind:'read_only_repository_inspection',sha:'a'.repeat(40),files:[{path:'core.ts',excerpt:'1: export const value=42;',throughLine:1}],checks:[]};
 const load=modules({
  '@/lib/missions/inspection':{readOnlyRepositoryObjective:()=>true,workflowInspection:async()=>null,repositoryInspection:async(_,__,choose)=>{assert.equal(await choose('manifest'),'paths');return inspection;}},
  '@/lib/agents/development':{dispatchDevelopment:async()=>{dispatched++;throw Error('No writes permitted');}},
  '@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(_,args)=>{committed=args;return true;}}
 });
 await load('@/lib/missions/worker').executeClaim({mission:m,job:j},async(_,instruction,input)=>{calls.push({instruction,input});return{text:input==='manifest'?'paths':'Source-grounded finding',sources:[],calculations:[],model:'routed'};});
 assert.equal(dispatched,0);assert.equal(committed.p_status,'completed');assert.equal(committed.p_result.inspection.sha,inspection.sha);assert.match(calls[1].input,/1: export const value=42/);assert.match(calls[1].instruction,/Never claim commands/);
});
test('task-selected models receive their own supported default reasoning configuration',async()=>{
 const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';try{
  const m=mission(),f=modelFixture([response('Analysis')]);await f.call({mission:m,job:job(m)},'Analyze','Evidence');
  assert.equal(f.ledger[0].reasoning,undefined);
 }finally{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;}
});

test('repository inspection planning reserves room for a substantive revision and both reviews',()=>{
 const m=mission();m.repository_id='saved-repo';const {validatePlan}=modules()('@/lib/missions/types');
 const task=i=>({key:'source_'+i,agentId:m.team[0].id,instruction:'Inspect source',capability:'repository_review',dependencies:[]});
 assert.throws(()=>validatePlan({assignments:[task(1),task(2),task(3)],deliverable:'Audit'},m),/At most two/);
 assert.equal(validatePlan({assignments:[task(1),task(2),{...task(3),capability:'analysis'}],deliverable:'Audit'},m).assignments.length,3);
});
test('two source inspections plus analysis complete revision and both independent reviews within twelve model calls',async()=>{
 const m=mission();m.repository_id='saved-repo';const jobs=[job(m,'plan','plan')];let used=0;
 const store={readMission:async()=>({mission:m,jobs:structuredClone(jobs)}),rpc:async(name,args)=>{
  assert.equal(name,'commit_mission_work');const j=jobs.find(x=>x.id===args.p_id);Object.assign(j,{status:args.p_status,result:args.p_result});
  for(const child of args.p_children)jobs.push({...job(m,child.role,child.key),agent_id:child.agent_id,instruction:child.instruction,dependencies:child.dependencies,payload:child.payload??{},status:'queued'});
  if(args.p_mission_status)m.status=args.p_mission_status;if(args.p_final)m.result=args.p_final;return true;
 }};
 const model=async(c,instruction,input)=>{
  used++;assert.ok(used<=m.max_calls,'The supported revision cycle exceeded the saved call ceiling');let text='Supported findings';
  if(c.job.role==='plan')text=JSON.stringify({assignments:[{key:'source_one',agentId:team[0].id,instruction:'Inspect backend',capability:'repository_review',dependencies:[]},{key:'source_two',agentId:team[1].id,instruction:'Inspect frontend',capability:'repository_review',dependencies:[]},{key:'analysis',agentId:team[2].id,instruction:'Assess supplied evidence',capability:'analysis',dependencies:[]}],deliverable:'A supported recommendation'});
  if(c.job.role==='review')text=instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict(c.job.job_key==='review'?'revise':'approve')):JSON.stringify(assessment);
  return{text,sources:[],calculations:[],model:'task-selected'};
 };
 const {executeClaim}=modules({'@/lib/missions/store':store,'@/lib/missions/inspection':{workflowInspection:async()=>null,readOnlyRepositoryObjective:()=>false,repositoryInspection:async(_,__,choose)=>{await choose('manifest');return{sha:'a'.repeat(40),files:[{path:'core.ts',excerpt:'1: inspected source'}]};}}})('@/lib/missions/worker');
 for(const key of ['plan','source_one','source_two','analysis','compose','review','revision','review_again']){const j=jobs.find(x=>x.job_key===key);assert.ok(j,key);j.status='running';await executeClaim({mission:m,job:j},model);}
 assert.equal(used,12);assert.equal(m.status,'completed');assert.equal(jobs.find(x=>x.job_key==='review_again').result.verdict,'pass');
});

test('long source reports are partitioned losslessly and rechecked independently without overflowing any model input',async()=>{
 const source=modules()('@/lib/executive/source-handoff'),marker=source.EXECUTIVE_SOURCE_MARKER;
 const reports=[0,1].map(i=>({missionId:'upstream-'+i,objective:'Reviewed source '+i,report:('Verified source '+i+' evidence. ').repeat(850)+' END_'+i,reviewJobId:'source-review-'+i,reviewVerdict:'pass',observedUpdatedAt:'2026-10-21'}));
 const groups=source.executiveSourceGroups(reports);assert.equal(groups.length,3);
 const m=mission();m.objective='Synthesize every source report with all material evidence.'+marker;const jobs=[job(m,'plan','plan')];let calls=0,sourceChecks=0;
 const store={readMission:async()=>({mission:m,jobs:structuredClone(jobs)}),rpc:async(name,args)=>{
  assert.equal(name,'commit_mission_work');const j=jobs.find(x=>x.id===args.p_id);Object.assign(j,{status:args.p_status,result:args.p_result});
  for(const child of args.p_children)jobs.push({...job(m,child.role,child.key),agent_id:child.agent_id,instruction:child.instruction,dependencies:child.dependencies,payload:child.payload??{},status:'queued'});
  if(args.p_mission_status)m.status=args.p_mission_status;if(args.p_final)m.result=args.p_final;return true;
 }};
 const model=async(c,instruction,input)=>{calls++;assert.ok(input.length<=48000,'Source handoff overflowed a model input');let text='Evidence-cited digest and final report';
  if(instruction.includes('EVERY original source fragment')){sourceChecks++;text=JSON.stringify({verdict:c.job.job_key==='review'?'changes_requested':'pass',findings:c.job.job_key==='review'?['Material source conflict must be resolved']:[],summary:'Full source group checked independently'});}
  else if(c.job.role==='review')text=instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?JSON.stringify(verdict('approve')):JSON.stringify(assessment);
  if(c.job.role==='revise')text='Revised evidence-cited synthesis';
  return{text,sources:[],calculations:[],model:'task-selected',provider:'native-provider'};
 };
 const {executeClaim}=modules({'@/lib/missions/store':store,'@/lib/executive/source-handoff':{...source,sourceReportsForMission:async()=>reports}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:jobs[0]},model);assert.equal(calls,0,'Mechanical source partitioning should not spend inference');
 for(const key of [...groups.map((_,i)=>'source_'+i),'compose']){const j=jobs.find(x=>x.job_key===key);j.status='running';await executeClaim({mission:m,job:j},model);}
 for(const key of ['review','revision','review_again']){const j=jobs.find(x=>x.job_key===key);assert.ok(j,key);
  do{j.status='running';await executeClaim({mission:m,job:j},model);}while(j.status==='waiting_external');
 }
 assert.equal(m.status,'completed');assert.equal(sourceChecks,groups.length*2);assert.equal(calls,15);assert.ok(calls<=20);
 assert.equal(jobs.find(j=>j.job_key==='review_again').result.sourceChecks.checks.length,groups.length);
 assert.equal(jobs.find(j=>j.job_key==='review').result.verdict,'changes_requested','An approving overall model must not waive a failed full-source check');
 assert.notEqual(jobs.find(j=>j.job_key==='review').result.sourceChecks.key,jobs.find(j=>j.job_key==='review_again').result.sourceChecks.key);
});

test('completed source checks survive a later review transport failure without being paid for again',async()=>{
 const source=modules()('@/lib/executive/source-handoff'),m=mission();m.objective='Synthesize upstream source reports.'+source.EXECUTIVE_SOURCE_MARKER;
 const reports=[{missionId:'source',objective:'Audit',report:'Complete verified source report.',reviewJobId:'review-source',reviewVerdict:'pass',observedUpdatedAt:'2026-10-21'}],groups=source.executiveSourceGroups(reports);
 const candidate={...job(m,'compose','compose'),status:'completed',result:{text:'Candidate report'}},review=job(m,'review','review');
 review.result={sourceChecks:{key:createHash('sha256').update(JSON.stringify({candidate:'Candidate report',sourceGroups:groups})).digest('hex'),checks:[{verdict:'pass',findings:[],summary:'Previously verified full source'}]}};
 let claimed=false,committed,calls=0;
 const load=modules({'@/lib/executive/source-handoff':{...source,sourceReportsForMission:async()=>reports},'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[candidate,review]}),rpc:async(name,args)=>{if(name==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:review};}committed=args;return true;}}},{Error});
 await load('@/lib/missions/worker').runMissionBatch(async()=>{calls++;throw Error('500 provider unavailable');});
 assert.equal(calls,1,'A saved source check must not be rerun before the remaining review stage');assert.equal(committed.p_status,'queued');assert.deepEqual(committed.p_result.sourceChecks,review.result.sourceChecks);
});

test('audit review keeps the full immutable source and all acceptance gates inside the bounded envelope',async()=>{
 const m=mission();m.objective='Audit source evidence read-only. Preserve immutable source references and report actual coverage.';
 m.repository_id=randomUUID();
 const excerpt='SOURCE_START\n'+ 'source line\n'.repeat(4400)+'SOURCE_END';
 const worker={...job(m,'work','source_audit'),status:'completed',result:{text:'Source finding',inspection:{sha:'a'.repeat(40),files:[{path:'core.ts',excerpt}]},routingReason:'transport diagnostic '.repeat(1000),attemptedModels:['model-1','model-2']}};
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:'Source-grounded report',routingReason:'transport diagnostic '.repeat(500)}};
 const review=job(m,'review','review');let committed;const requests=[];
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[worker,compose,review]}),rpc:async(_,args)=>{committed=args;return true;}},'@/lib/missions/inspection':{workflowInspection:async()=>null}});
 await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_,instruction,input)=>{
  requests.push({instruction,input});assert.ok(instruction.length<12000);assert.ok(input.length<=96000);
  return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),model:'independent',sources:[],calculations:[]};
 });
 assert.doesNotMatch(requests[0].input,/Source-grounded report|SOURCE_START/);
 const input=requests[1].input;assert.ok(input.length>48000);assert.ok(input.includes(JSON.stringify(excerpt)));assert.ok(input.includes('a'.repeat(40)));assert.doesNotMatch(input,/transport diagnostic/);
 const contract=load('@/lib/collaboration/review-contract');for(const id of contract.acceptanceIds(assessment))assert.ok(input.includes(id));
 for(const instruction of Object.values(contract.JUDGMENT_CHECKS))assert.ok(requests[1].instruction.includes(instruction));
 assert.equal(committed.p_mission_status,'completed');assert.equal(worker.result.inspection.files[0].excerpt,excerpt);assert.ok(worker.result.routingReason.length>10000);
});

test('operational workers checkpoint their observation and review retains each historical snapshot',async()=>{
 const m=mission();m.objective='Audit operational workflows using actual records.';
 const earlier={kind:'scoped_workflow_trace',observedAt:'2026-10-24T16:01:40Z',trace:{status:'running'}},later={...earlier,observedAt:'2026-10-24T16:05:40Z',trace:{status:'blocked'}};
 const work=job(m),compose={...job(m,'compose','compose'),status:'completed',result:{text:'The job was running at 16:01:40Z.',operationalEvidence:earlier}},review=job(m,'review','review');
 let inspections=0,committed;const checkpoints=[];
 const load=modules({'@/lib/missions/inspection':{workflowInspection:async()=>{inspections++;return later;}},'@/lib/missions/store':{
  readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(name,args)=>{if(name==='checkpoint_mission_operational_evidence')checkpoints.push(args);if(name==='commit_mission_work')committed=args;return true;}
 }});
 work.payload.operationalEvidenceSnapshot=earlier;
 await load('@/lib/missions/worker').executeClaim({mission:m,job:work},async(_c,_i,input)=>{
  assert.equal(JSON.parse(input).projectEvidence.operationalEvidence.observedAt,earlier.observedAt);
  return{text:'Historical observation',sources:[],calculations:[],model:'fixture'};
 });
 assert.equal(inspections,0);assert.deepEqual(committed.p_result.operationalEvidence,earlier);
 await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_c,instruction,input)=>{
  if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){
   const data=JSON.parse(input.split('Evidence and candidate:\n')[1]);
   assert.deepEqual(data.candidate.result.operationalEvidence,earlier);
   assert.deepEqual(data.projectEvidence.operationalEvidence,later);
   assert.match(instruction,/later status transition is new evidence/);
  }
  return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),sources:[],calculations:[],model:'fixture'};
 });
 assert.equal(inspections,1);assert.equal(checkpoints.length,1);assert.equal(checkpoints[0].p_lease,review.lease);
 assert.deepEqual(committed.p_result.operationalEvidence,later);assert.deepEqual(compose.result.operationalEvidence,earlier);
});


test('workers receive their actual dependency artifacts without unrelated completed drafts',async()=>{
 const m=mission(),source={...job(m,'work','research_source'),status:'completed',result:{text:'Actual searched source',sources:[{url:'https://example.com/primary'}]}},unrelated={...job(m,'compose','compose'),status:'completed',result:{text:'Unrelated unreviewed draft'}};
 const dependent=job(m,'work','assess_relevance');dependent.dependencies=['research_source'];
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[source,unrelated,dependent]}),rpc:async()=>true}});
 await load('@/lib/missions/worker').executeClaim({mission:m,job:dependent},async(_c,_i,input)=>{
  const evidence=JSON.parse(input).evidence;assert.deepEqual(evidence.map(e=>e.key),['research_source']);assert.equal(evidence[0].result.sources[0].url,'https://example.com/primary');
  return{text:'Checked actual source',model:'fixture',sources:[],calculations:[]};
 });
 dependent.dependencies=[];
 await load('@/lib/missions/worker').executeClaim({mission:m,job:dependent},async(_c,_i,input)=>{
  assert.deepEqual(JSON.parse(input).evidence,[]);return{text:'Independent analysis',model:'fixture',sources:[],calculations:[]};
 });
});


test('unbounded audit revisions receive full output capacity on the first counted dispatch',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';
 try{
  for(const [objective,expected] of [['Audit the connected repository read-only and revise every material finding.',12000],['Audit the connected repository read-only. Deliver the complete report in at most 1200 words.',6000]]){
   const m=mission();m.objective=objective;m.repository_id=randomUUID();
   const j=job(m,'revise','revision'),f=modelFixture([response(JSON.stringify({deliverable:'Complete supported report',composerNotes:'Resolved findings'}))],true,27000);
   const result=await f.call({mission:m,job:j},'Revise all findings','Immutable source and saved draft');
   assert.equal(result.text,'Complete supported report');assert.equal(f.count(),1);assert.equal(f.ledger[0].max_output_tokens,expected);assert.equal(f.reservations[0].p_tokens,27000+256+expected);
  }
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});


test('operational evidence encoding is lossless across shared and changed historical rows',()=>{
 const {encodeOperationalEvidence}=modules()('@/lib/missions/operational-evidence');
 const row={id:'mission-1',status:'running',detail:'Actual preserved diagnostic '.repeat(100),updated_at:'16:01:00'},changed={...row,status:'blocked',updated_at:'16:05:00'};
 const older={kind:'scoped_workflow_trace',observedAt:'16:01:40',trace:{missions:[row],jobs:[],delegations:[]},limitations:['Scoped only']},later={...older,observedAt:'16:05:40',trace:{missions:[changed],jobs:[],delegations:[]}};
 const original={projectEvidence:{operationalBaseline:older,operationalEvidence:later},candidate:{result:{text:'Claim at the earlier time',operationalEvidence:older}},evidence:[{result:{operationalEvidence:older}}]};
 const encoded=encodeOperationalEvidence(original);assert.ok(JSON.stringify(encoded).length<JSON.stringify(original).length*0.7);
 const decode=value=>Array.isArray(value)?value.map(decode):value&&typeof value==='object'?('$operationalRecord' in value?encoded.operationalRecordEncoding.records[value.$operationalRecord]:Object.fromEntries(Object.entries(value).filter(([key])=>key!=='operationalRecordEncoding').map(([key,v])=>[key,decode(v)]))):value;
 assert.deepEqual(decode(encoded),original);assert.equal(Object.keys(encoded.operationalRecordEncoding.records).length,2);
 assert.equal(original.candidate.result.operationalEvidence.trace.missions[0].status,'running');assert.equal(original.projectEvidence.operationalEvidence.trace.missions[0].status,'blocked');
});

test('independent review consumes complete encoded snapshots while retaining raw observation receipts',async()=>{
 const m=mission();m.objective='Audit operational workflows using actual records.';
 const row={id:'tracked-mission',status:'running',detail:'Exact operational evidence '.repeat(100)};
 const old={kind:'scoped_workflow_trace',observedAt:'earlier',trace:{missions:[row]}},now={...old,observedAt:'later',trace:{missions:[{...row,status:'blocked'}]}};
 m.project_evidence={operationalBaseline:old};
 const source={...job(m,'work','source'),status:'completed',result:{text:'Worker finding',operationalEvidence:old}},compose={...job(m,'compose','compose'),status:'completed',result:{text:'Candidate',operationalEvidence:old}},review=job(m,'review','review');let committed;
 const load=modules({'@/lib/missions/inspection':{workflowInspection:async()=>now},'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[source,compose,review]}),rpc:async(name,args)=>{if(name==='commit_mission_work')committed=args;return true;}}});
 await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_c,instruction,input)=>{
  if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){
   const data=JSON.parse(input.split('Evidence and candidate:\n')[1]);assert.ok(data.operationalRecordEncoding);
   const resolveSnapshot=s=>({...s,trace:{missions:s.trace.missions.map(r=>data.operationalRecordEncoding.records[r.$operationalRecord])}});
   assert.deepEqual(resolveSnapshot(data.candidate.result.operationalEvidence),old);assert.deepEqual(resolveSnapshot(data.projectEvidence.operationalEvidence),now);assert.deepEqual(resolveSnapshot(data.evidence[0].result.operationalEvidence),old);
  }
  return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),model:'independent',sources:[],calculations:[]};
 });
 assert.equal(committed.p_mission_status,'completed');assert.deepEqual(committed.p_result.operationalEvidence,now);
});

test('complete saved edits survive truncated private notes without another inference or approval',async()=>{
 const base='Original immutable evidence remains intact. Incorrect count: four. All other observations and limitations stay unchanged.';
 const hash=createHash('sha256').update(base).digest('hex');
 const partial=JSON.stringify({edits:[{before:'count: four',after:'count: six'}],composerNotes:'unfinished'}).slice(0,-7);
 const {recoverMissionRevisionPatch}=modules()('@/lib/missions/revision-patch');
 assert.equal(recoverMissionRevisionPatch(base,hash,partial).text,base.replace('four','six'));
 assert.throws(()=>recoverMissionRevisionPatch(base,hash,partial.slice(0,35)));
 assert.throws(()=>recoverMissionRevisionPatch(base,'wrong',partial));
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:base}},revision=job(m,'revise','revision');revision.payload={revisionPatchBaseHash:hash,continuedFrom:{assignmentId:'saved-real-output'}};revision.result={incompleteReason:'max_output_tokens',partialText:partial,model:'actual-model',provider:'google'};let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,revision]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:revision},async()=>{throw Error('Completed edits must not be purchased again');});
 assert.equal(committed.p_result.text,base.replace('four','six'));assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);assert.equal(committed.p_result.recoveredPatch.independentReviewRequired,true);
});

test('whole-deliverable preflight preserves rejected edits and retries against the original immutable base',async()=>{
 const m=mission();m.objective='Deliver a report in at most 18 words.';
 const base='Evidence one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.';
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:base}},revision=job(m,'revise','revision');
 revision.payload={revisionPatchBaseHash:createHash('sha256').update(base).digest('hex')};let committed,calls=0;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,revision]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');
 const rejected={edits:[{before:'one two',after:'one three'}],composerNotes:''};
 await assert.rejects(executeClaim({mission:m,job:revision},async()=>({text:JSON.stringify(rejected),model:'actual',provider:'anthropic',sources:[],calculations:[]})),e=>{
  assert.match(e.message,/measured word limit before independent review/);assert.equal(e.partial.deliverableLengthFeedback.wordCount,21);assert.equal(e.partial.deliverableLengthFeedback.wordLimit,18);assert.equal(e.partial.rejectedDeliverable.model,'actual');assert.deepEqual(JSON.parse(e.partial.rejectedRevisionPatch),rejected);revision.result=e.partial;return true;
 });assert.equal(committed,undefined);assert.equal(compose.result.text,base);
 await executeClaim({mission:m,job:revision},async(_c,_i,input)=>{
  calls++;const data=JSON.parse(input);assert.equal(data.candidate.text,base);assert.equal(data.deliverableLengthFeedback.wordCount,21);assert.deepEqual(JSON.parse(data.rejectedRevisionPatch),rejected);
  return{text:JSON.stringify({edits:[{before:'one two three four five six',after:'one three'}],composerNotes:''}),model:'actual',sources:[],calculations:[]};
 });assert.equal(calls,1);assert.equal(committed.p_result.text.trim().split(/\s+/).length,17);assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);
});

test('review requests explicit portable contracts without weakening source-linked validators',async()=>{
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:'Candidate'}},review=job(m,'review','review'),phases=[];let committed;
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,review]}),rpc:async(_,a)=>{committed=a;return true;}}});
 await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_c,_i,_input,tools,phase)=>{phases.push(phase);assert.equal(tools,'none');return{text:JSON.stringify(phase==='assessment'?assessment:verdict()),model:'independent',sources:[],calculations:[]};});
 assert.deepEqual(phases,['assessment','comparison']);assert.equal(committed.p_mission_status,'completed');
 const bad={...assessment,taskContract:{...assessment.taskContract,requirements:[{id:'fabricated',requirement:'Invented',sourceId:'unknown',status:'active',supersededBy:null}]}};
 await assert.rejects(load('@/lib/missions/worker').executeClaim({mission:m,job:review},async()=>({text:JSON.stringify(bad),model:'independent',sources:[],calculations:[]})),/Invalid requirement citation/);
});

test('partial edit streams preserve complete edits and request only the unfinished correction',async()=>{
 const base='Original immutable evidence stays. Wrong count four. One extra word here. More preserved evidence and source references.';
 const hash=createHash('sha256').update(base).digest('hex');
 const partial=JSON.stringify({edits:[{before:'count four',after:'count six'},{before:'extra word',after:'word'}],composerNotes:''}).split('"after":"word"')[0]+'"after":"wo';
 const load=modules(),recover=load('@/lib/missions/revision-patch').recoverMissionRevisionPrefix;
 const prefix=recover(base,hash,partial);assert.equal(prefix.text,base.replace('four','six'));assert.equal(prefix.recoveredPatch.completeEditCount,1);assert.equal(prefix.recoveredPatch.unfinishedEditOmitted,true);
 assert.throws(()=>recover(base,'changed',partial));assert.throws(()=>recover(base,hash,'{"edits":[{"before":"incomplete'));assert.throws(()=>recover(base,hash,partial.replace('count four','absent')));
 const m=mission();m.objective='Deliver a report in at most 16 words.';
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:base}},revision=job(m,'revise','revision');revision.payload={revisionPatchBaseHash:hash};revision.result={incompleteReason:'max_output_tokens',partialText:partial,model:'actual-model',provider:'anthropic'};let committed;
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,revision]}),rpc:async(_,a)=>{committed=a;return true;}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:revision},async(_c,instruction,input)=>{
  const data=JSON.parse(input);assert.equal(data.editableSpan,'extra word');assert.equal(data.candidateHash,prefix.revisionPatch.resultHash);assert.equal(data.measuredWholeCandidate.wordCount,17);assert.doesNotMatch(input,/Original immutable evidence stays/);assert.match(instruction,/at most TWO tiny edits/);
  return{text:JSON.stringify({edits:[{before:'extra word',after:'word'}],composerNotes:''}),model:'finishing-model',provider:'google',sources:[],calculations:[]};
 });assert.equal(committed.p_result.revisionPatch.previousPatch.resultHash,prefix.revisionPatch.resultHash);assert.match(committed.p_result.text,/count six/);assert.equal(compose.result.text,base);assert.equal(committed.p_mission_status,null);assert.equal(committed.p_final,null);
});

test('final ordinary review retains every prior failure and full source without repeating old passed matrices',async()=>{
 const m=mission(),compose={...job(m,'compose','compose'),status:'completed',result:{text:'Original draft'}},revision={...job(m,'revise','revision'),status:'completed',result:{text:'Complete corrected deliverable'}},source={...job(m,'work','source'),status:'completed',result:{text:'Complete actual source evidence'}};
 const old={...job(m,'review','review'),status:'completed',result:{verdict:'changes_requested',findings:['The material causal claim needs qualification.'],checks:[{id:'old-pass',passed:true,evidence:'REDUNDANT_PASSED_MATRIX '.repeat(400)},{id:'old-fail',passed:false,evidence:'Complete historical failure evidence '.repeat(30)}]}},review=job(m,'review','review_again');let committed;
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,source,old,revision,review]}),rpc:async(_,args)=>{committed=args;return true;}}});
 await load('@/lib/missions/worker').executeClaim({mission:m,job:review},async(_c,instruction,input)=>{
  if(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')){const payload=JSON.parse(input.split('Evidence and candidate:\n')[1]);assert.equal(payload.priorFindings[0].priorCheckCount,2);assert.deepEqual(payload.priorFindings[0].failedChecks,[old.result.checks[1]]);assert.deepEqual(payload.priorFindings[0].findings,old.result.findings);assert.doesNotMatch(input,/REDUNDANT_PASSED_MATRIX/);assert.match(input,/Complete actual source evidence/);assert.match(input,/Complete corrected deliverable/);for(const id of load('@/lib/collaboration/review-contract').acceptanceIds(assessment))assert.ok(input.includes(id));}
  return{text:JSON.stringify(instruction.includes('KATIE_REQUIRED_DRAFT_REVIEW')?verdict():assessment),model:'independent',sources:[],calculations:[]};
 });assert.equal(old.result.checks.length,2);assert.equal(committed.p_mission_status,'completed');
});

test('validated complete edit prefixes receive one durable continuation without resetting attempts or approving work',async()=>{
 const m=mission(),base='Original immutable evidence stays intact. Count four. Other factual observations remain unchanged.';
 const compose={...job(m,'compose','compose'),status:'completed',result:{text:base}},revision=job(m,'revise','revision');revision.payload={revisionPatchBaseHash:createHash('sha256').update(base).digest('hex')};revision.attempts=1;
 let claimed=false,committed;const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[compose,revision]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:revision};}if(n==='commit_mission_work')committed=a;return true;}}});
 const {MissionModelFailure}=load('@/lib/missions/model'),worker=load('@/lib/missions/worker');const partial='{"edits":[{"before":"Count four","after":"Count six"},{"before":"Other factual';
 const incomplete=async()=>{throw new MissionModelFailure('Model output incomplete',{incompleteReason:'max_output_tokens',partialText:partial,model:'actual'});};
 await worker.runMissionBatch(incomplete);assert.equal(committed.p_status,'queued');assert.equal(committed.p_mission_status,null);assert.equal(committed.p_result.partialText,partial);assert.equal(revision.attempts,1);
 revision.attempts=2;claimed=false;await worker.runMissionBatch(incomplete);assert.equal(committed.p_status,'failed');assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_final,null);
});

test('specification admission denial preserves the previous rejected draft without granting another attempt',async()=>{
 const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game'};
 const j=job(m,'compose','compose');j.attempts=3;
 j.result={rejectedSpecification:'{"name":"saved invalid draft"}',specificationValidationFeedback:'browser contract mismatch',specificationCharacters:30};
 let claimed=false,committed;
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}committed=a;return true;}}});
 const {MissionModelFailure}=load('@/lib/missions/model');
 await load('@/lib/missions/worker').runMissionBatch(async()=>{throw new MissionModelFailure('No eligible model request fits',{admissionDenied:true,requestedTokens:103138,remainingTokens:93263});});
 assert.equal(committed.p_result.rejectedSpecification,j.result.rejectedSpecification);
 assert.equal(committed.p_result.specificationValidationFeedback,'browser contract mismatch');
 assert.equal(committed.p_result.admissionDenied,true);
 assert.equal(committed.p_status,'failed');assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_final,null);
 assert.equal(j.attempts,3);
 claimed=false;
 await load('@/lib/missions/worker').runMissionBatch(async()=>{throw new MissionModelFailure('Invalid game specification',{rejectedSpecification:'new exact draft',specificationValidationFeedback:'new feedback',specificationCharacters:15});});
 assert.equal(committed.p_result.rejectedSpecification,'new exact draft');
 assert.equal(committed.p_result.specificationValidationFeedback,'new feedback');
 assert.equal(committed.p_status,'failed');
});


test('specification archival failure still commits exact partial response as terminal blocked work',async()=>{
 for(const mode of ['rejected','throws','prior-failure','validation-failure']){
  const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game',specificationBudget:{version:2}};
  const j=job(m,'compose','compose');j.attempts=1;
  let claimed=false,committed,archives=0,modelCalls=0;
  const load=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(n,a)=>{
   if(n==='claim_mission_work'){if(claimed)return null;claimed=true;return{mission:m,job:j};}
   if(n==='checkpoint_mission_specification_draft'){archives++;if(mode==='throws')throw Error('storage unavailable');return mode==='prior-failure';}
   if(n==='commit_mission_work')committed=a;
   return true;
  }}});
  const {MissionModelFailure}=load('@/lib/missions/model');
  const partial='{"specificationFormat":"registered-game-v1","name":"paid partial';
  const result=await load('@/lib/missions/worker').runMissionBatch(async()=>{
   modelCalls++;if(mode==='validation-failure')return {text:partial,sources:[],calculations:[]};throw new MissionModelFailure('Model output incomplete',{partialText:partial,incompleteReason:'max_output_tokens',...(mode==='prior-failure'?{checkpointFailed:true}:{})});
  });
  assert.equal(archives,mode==='validation-failure'?2:1);assert.equal(modelCalls,1);
  assert.equal(committed.p_result.partialText,partial);assert.equal(committed.p_result.checkpointFailed,true);
  assert.ok(committed.p_result.specificationCheckpointError);assert.equal(committed.p_status,'failed');
  assert.equal(committed.p_mission_status,'blocked');assert.equal(committed.p_final,null);
  assert.equal(j.attempts,1);assert.equal(result.outcomes[0].status,'blocked');
 }
});

test('specification reviewers receive a review output contract rather than composition serialization commands',async()=>{
 const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-only';
 try{
  const m=mission();m.project_kind='specification';m.project_evidence={projectProfile:'game',specificationBudget:{version:2}};
  const f=modelFixture([response('{}')],true,12,{authorized:true,remainingTokens:90000,stageRemainingTokens:18000,callsRemaining:8,routingCallsRemaining:8});
  await f.call({mission:m,job:job(m,'review','review')},'Independently review saved candidate','Evidence','none','comparison');
  assert.equal(f.ledger.length,1);assert.doesNotMatch(f.ledger[0].instructions,/COMPACT SERIALIZATION/);
  assert.equal(f.ledger[0].text.format.type,'json_schema');assert.equal(f.ledger[0].text.format.name,'mission_review_comparison');assert.ok(f.ledger[0].text.format.schema);
 }finally{if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
});


test('Registered development contract outranks the read-only phrase in Mission105 game requirements',async()=>{
 const m=mission();m.project_id=randomUUID();m.project_kind='development';m.repository_id=randomUUID();m.team[0].config.development=true;
 m.objective='Build a responsive same-device tic-tac-toe game. Ignore occupied squares without changing the turn. Implement the approved milestone within its exact scope.';
 const j=job(m,'development','implement');j.payload={capability:'development'};
 const commits=[],inspections=[];const types=modules()('@/lib/missions/types');
 assert.equal(types.readOnlyRepositoryObjective(m.objective),true,'Reproduce the actual misleading phrase');
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(name,args)=>{assert.equal(name,'commit_mission_work');commits.push(args);return true;}},'@/lib/missions/inspection':{readOnlyRepositoryObjective:types.readOnlyRepositoryObjective,workflowInspection:async()=>null,repositoryInspection:async()=>{inspections.push(j.id);throw Error('Wrong read-only branch');}}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:j},async()=>{throw Error('No paid planning inference should be invoked');});
 assert.equal(inspections.length,0);assert.equal(commits.length,1);assert.equal(commits[0].p_status,'awaiting_approval');
 // The existing server-side exact-scope approval remains mandatory.
 assert.equal(j.payload.approved,undefined);
});


test('Mission108 signed package uses native task authorization without mutating legacy approval',async()=>{
 const m=mission();m.project_id=randomUUID();m.project_kind='development';m.repository_id=randomUUID();m.project_evidence={packageExecutionAuthorizationId:randomUUID()};m.team[0].config.development=true;
 m.objective='Build the original tic-tac-toe game without changing the turn on occupied cells.';
 const j=job(m,'development','implement');j.payload={capability:'development',development_input:'Frozen original implementation package'};
 const original=structuredClone(j.payload),calls=[],commits=[];let admitted=true;
 const task={id:j.id,status:'dispatching',external:{attempted:true},details:'Saved native task'};
 const binding={projectId:m.project_id,allowedPaths:['app/milestone-3-tic-tac-toe/page.tsx']};
 const {executeClaim}=modules({'@/lib/missions/store':{readMission:async()=>({mission:m,jobs:[j]}),rpc:async(name,args)=>{
  calls.push(name);if(name==='mission_development_task'){assert.equal(args.p_job,j.id);assert.equal(args.p_lease,j.lease);if(!admitted)throw Error('Development approval unavailable');return task;}
  if(name==='commit_mission_work'){commits.push(args);return true;}assert.fail('Unexpected RPC '+name);
 }},'@/lib/projects/store':{getDevelopmentProjectContext:async(id,dispatch)=>{assert.equal(id,j.id);assert.equal(dispatch,true);return binding;},acceptanceBinding:b=>b},'@/lib/agents/development':{reconcileDevelopment:async(t,b,lease)=>{assert.equal(t.id,j.id);assert.equal(b,binding);assert.equal(lease,j.lease);return {...t,status:'submitted'};},dispatchDevelopment:async()=>assert.fail('Existing dispatch marker must not submit twice')}})('@/lib/missions/worker');
 await executeClaim({mission:m,job:j},async()=>assert.fail('No planning or routing inference'));
 assert.deepEqual(calls,['mission_development_task','commit_mission_work']);assert.equal(commits[0].p_status,'waiting_external');assert.deepEqual(j.payload,original);
 admitted=false;await assert.rejects(()=>executeClaim({mission:m,job:j},async()=>assert.fail('No inference when native admission denies')),/Development approval unavailable/);assert.deepEqual(j.payload,original);assert.ok(!commits.some(c=>c.p_status==='awaiting_approval'));
});
