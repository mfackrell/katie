import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
const load=modules();
const {digest}=load('@/lib/projects/contract');
const {encodeDevelopmentPackageEvidence:encode,nativePackageJsonText}=load('@/lib/missions/development-package-evidence');
const {developmentPackageInputLimit,missionInputLimit}=load('@/lib/missions/request-budget');
const clone=value=>JSON.parse(JSON.stringify(value));

function fixture(){
 const steps=[{action:'goto',path:'/approved-app'},...Array.from({length:25},(_,i)=>({action:'expectText',selector:'#row-'+i,value:'Original requirement '+i+': preserve this exact observed value, including quotes " and Unicode ×.'}))];
 const contract={path:'/approved-app',scenarios:[{name:'approved-browser-scenario',steps}]};
 const workPackage={objective:'Implement only the approved change.',deliverables:['Tested candidate'],milestone:{title:'Approved milestone',contract},acceptance:['Every original requirement'],literal:{$ref:'literal-source-data'}};
 const sourceText='Original user instruction and authority remain complete.\nDIRECTOR WORK PACKAGE (within approved milestone):\n';
 return {objective:sourceText+nativePackageJsonText(workPackage),projectPhase:'development',
  projectEvidence:{gameContract:{rules:{rules:[{id:'rule-1',text:'Keep the unique rule intact.'}]},enginePath:'lib/approved-app/engine.ts',acceptance:{schemaVersion:1,scenarios:[
   {id:'approved-browser-scenario',kind:'browser',description:'Complete original browser coverage',ruleIds:['rule-1'],invariantIds:[],steps},
   {id:'unique-model-scenario',kind:'model',ruleIds:['rule-1'],steps:[{action:{type:'sample'},expected:{unique:'full model source retained'}}]},
  ]}},approvedMilestone:{browserContractHash:digest(contract),requirements:['Unique original requirement'],previousVerifiedHead:'a'.repeat(40),unresolvedFindings:'Existing material failure'},approvedScopeHash:'b'.repeat(64)},
  assignment:'Compose actual evidence without invented acceptance.',evidence:[{key:'development',result:{verification:{observedHeadSha:'c'.repeat(40),changedFiles:[{path:'app/approved-app/page.tsx',patch:'Unique future source'.repeat(1000)}]},external:{receipt:{checks:{test:'success'}}}}}]};
}

function restore(encoded){
 const restored=clone(encoded),objective=restored.objective;
 assert.equal(typeof objective,'object');
 restored.objective=objective.sourceText+nativePackageJsonText(objective.workPackage);
 assert.equal(createHash('sha256').update(restored.objective).digest('hex'),objective.sourceSha256);
 restored.projectEvidence.gameContract.acceptance.scenarios=restored.projectEvidence.gameContract.acceptance.scenarios.map(scenario=>{
  if(!scenario.stepsRef)return scenario;
  const prefix='objective.workPackage.milestone.contract.scenarios[';
  assert.ok(scenario.stepsRef.startsWith(prefix)&&scenario.stepsRef.endsWith('].steps'));
  const index=Number(scenario.stepsRef.slice(prefix.length,-'].steps'.length));
  const source=objective.workPackage.milestone.contract.scenarios[index];
  assert.ok(source,'reference must resolve to supplied full browser source');
  const expanded={...scenario,steps:source.steps};delete expanded.stepsRef;return expanded;
 });
 delete restored.developmentEvidenceEncoding;return restored;
}

test('native package request round-trips the exact objective and all evidence without mutating saved data',()=>{
 const input=fixture(),before=clone(input),encoded=encode(input,'development');
 assert.ok(JSON.stringify(encoded).length<JSON.stringify(input).length-2500);
 assert.deepEqual(restore(encoded),before);
 assert.deepEqual(input,before);
 assert.deepEqual(clone(encoded.evidence),before.evidence,'future source, receipts and findings are never truncated');
 assert.equal(encoded.objective.workPackage.literal.$ref,'literal-source-data');
});

test('only canonically identical browser steps are referenced; unique model/browser data stay inline',()=>{
 const input=fixture();
 input.projectEvidence.gameContract.acceptance.scenarios.push({id:'different-browser-source',kind:'browser',steps:[{action:'expectText',selector:'#unique',value:'Unique current finding'}]});
 const encoded=encode(input,'development');
 assert.deepEqual(restore(encoded),clone(input));
 assert.ok(encoded.projectEvidence.gameContract.acceptance.scenarios[1].steps);
 assert.ok(encoded.projectEvidence.gameContract.acceptance.scenarios[2].steps);
 input.projectEvidence.gameContract.acceptance.scenarios[0].steps=clone(input.projectEvidence.gameContract.acceptance.scenarios[0].steps);
 input.projectEvidence.gameContract.acceptance.scenarios[0].steps[1].value='Different expected behavior';
 const changed=encode(input,'development');
 assert.ok(changed.projectEvidence.gameContract.acceptance.scenarios[0].steps,'a matching name never substitutes different source');
});

test('unbound, malformed, nonnative and nondevelopment source remains verbatim',()=>{
 for(const modify of [
  x=>{x.projectEvidence.approvedMilestone.browserContractHash='d'.repeat(64);},
  x=>{delete x.projectEvidence.approvedScopeHash;},
  x=>{x.objective+=' trailing text';},
  x=>{x.objective=x.objective.replace('"objective": ', '"objective":');},
  x=>{x.projectEvidence.gameContract.acceptance.scenarios[0].stepsRef='literal-source-data';},
  x=>{x.developmentEvidenceEncoding='literal-source-data';},
 ]){const input=fixture();modify(input);assert.equal(encode(input,'development'),input);}
 const input=fixture();assert.equal(encode(input,'assessment'),input);assert.equal(encode(input,'research'),input);
});

test('package admission shares existing runtime envelopes without raising any role limit',()=>{
 assert.equal(developmentPackageInputLimit('compose',true),48000);
 assert.equal(developmentPackageInputLimit('compose',false),48000);
 assert.equal(developmentPackageInputLimit('review',true),96000);
 assert.equal(developmentPackageInputLimit('review',false),48000);
 for(const role of ['compose','review'])for(const game of [true,false]){
  const claim={mission:{project_id:'project',project_kind:'development',objective:'Approved outcome',project_evidence:game?{gameContract:{}}:{},repository_id:null},job:{role,payload:{}}};
  assert.equal(missionInputLimit(claim),developmentPackageInputLimit(role,game));
 }
});

function runtimeFixture(){
 const source=fixture(),worker=randomUUID(),reviewer=randomUUID();
 const mission={id:randomUUID(),project_id:randomUUID(),project_kind:'development',objective:source.objective,project_evidence:source.projectEvidence,
  team:[worker,reviewer].map(id=>({id,config:{instructions:'Complete the assigned outcome using the supplied evidence.',research:false,development:false}})),status:'running',repository_id:null,
  max_calls:12,calls:0,token_allowance:60000,reserved_tokens:0,actual_tokens:0,deadline:new Date(Date.now()+3600000).toISOString()};
 const assignment=(role,agent_id=worker)=>({id:randomUUID(),mission_id:mission.id,job_key:role,role,agent_id,instruction:source.assignment,dependencies:[],payload:{capability:'analysis'},status:'running',attempts:1,lease:randomUUID(),lease_until:new Date(Date.now()+360000).toISOString(),result:null});
 const development={...assignment('development'),status:'completed',result:source.evidence[0].result};
 const compose=assignment('compose'),review=assignment('review',reviewer),jobs=[development,compose,review],commits=[];
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission,jobs}),rpc:async(name,args)=>{assert.equal(name,'commit_mission_work','no provider reservation or other mutation');commits.push(args);return true;}}});
 return {source,mission,development,compose,review,jobs,commits,executeClaim:load('@/lib/missions/worker').executeClaim};
}

test('actual compose and independent review requests use lossless projection and retain full receipts and candidate',async()=>{
 const f=runtimeFixture(),original=clone(f.mission),requests=[];
 await f.executeClaim({mission:f.mission,job:f.compose},async(claim,_instruction,input)=>{
  requests.push(input);assert.ok(input.length<=developmentPackageInputLimit('compose',true));
  const projected=JSON.parse(input),restored=restore(projected);
  assert.equal(restored.objective,original.objective);
  assert.deepEqual(restored.projectEvidence,original.project_evidence);
  assert.deepEqual(restored.evidence[0].result,clone(f.development.result));
  return {text:'Complete source-bound candidate. Unique final finding retained.',model:'fixture',sources:[],calculations:[]};
 });
 f.compose.status='completed';f.compose.result=f.commits.at(-1).p_result;
 const {PROJECT_ACCEPTANCE_IDS}=load('@/lib/projects/completion');
 await f.executeClaim({mission:f.mission,job:f.review},async(claim,_instruction,input)=>{
  requests.push(input);assert.ok(input.length<=developmentPackageInputLimit('review',true));
  const projected=JSON.parse(input.split('\nEvidence and candidate:\n')[1]),restored=restore(projected);
  assert.equal(restored.objective,original.objective);
  assert.deepEqual(restored.projectEvidence,original.project_evidence);
  assert.deepEqual(restored.evidence[0].result,clone(f.development.result));
  assert.deepEqual(restored.candidate.result,clone(f.compose.result));
  return {text:JSON.stringify({verdict:'approve',findings:'Complete supplied evidence checked independently.',checks:PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:true,evidence:'Observed source-bound fixture receipt.'}))}),model:'independent-fixture',sources:[],calculations:[]};
 });
 assert.equal(requests.length,2);assert.equal(f.commits.at(-1).p_final,f.compose.result.text);
 assert.deepEqual(clone(f.mission),original,'request transport does not rewrite durable source');
});

test('genuinely oversized future evidence remains complete and fails before provider dispatch',async()=>{
 const compose=runtimeFixture();compose.development.result.verification.changedFiles[0].patch='Unique untruncated future source. '.repeat(4000);
 const original=clone(compose.development.result);
 // Use the real missionModel boundary for composition, not a test substitute.
 await assert.rejects(compose.executeClaim({mission:compose.mission,job:compose.compose}),/Mission evidence exceeds bounded context/);
 assert.deepEqual(clone(compose.development.result),original);assert.equal(compose.commits.length,0);
 const review=runtimeFixture();review.compose.status='completed';review.compose.result={text:'Complete unique candidate. '.repeat(5000)};
 const candidate=review.compose.result.text;
 await assert.rejects(review.executeClaim({mission:review.mission,job:review.review},async()=>assert.fail('Oversized review must not invoke a model')),/Review input exceeds its bounded envelope/);
 assert.equal(review.compose.result.text,candidate);assert.equal(review.commits.length,0);
});
