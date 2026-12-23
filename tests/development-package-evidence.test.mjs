import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {startGoal} from './helpers/start-measure.mjs';
const load=modules();
const {digest}=load('@/lib/projects/contract');
const {encodeDevelopmentPackageEvidence:encode,nativePackageJsonText}=load('@/lib/missions/development-package-evidence');
const {developmentPackageInputLimit,missionInputLimit}=load('@/lib/missions/request-budget');
const {developmentStart,withRoom}=load('@/lib/projects/start-capacity'),{developmentRequestEvidence}=load('@/lib/projects/game-evidence');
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

test('what a package may state for its requests did not change, and no request holds less',()=>{
 assert.equal(developmentPackageInputLimit('compose',true),48000);
 assert.equal(developmentPackageInputLimit('compose',false),48000);
 assert.equal(developmentPackageInputLimit('review',true),96000);
 assert.equal(developmentPackageInputLimit('review',false),48000);
 for(const role of ['compose','revise','review'])for(const evidence of [{gameContract:{}},{},null]){
  const claim={mission:{project_id:'project',project_kind:'development',objective:'Approved outcome',project_evidence:evidence,repository_id:null},job:{role,payload:{}}};
  // The writer of the report has the ordinary envelope. The independent review reads the complete plan, with a game or
  // without, and a report that it returned is written again beside its findings.
  assert.equal(missionInputLimit(claim),role==='compose'?48000:96000);
  assert.ok(missionInputLimit(claim)>=developmentPackageInputLimit(role==='review'?role:'compose',Boolean(evidence?.gameContract)));
  // A review outside a project has no plan to read, unless its evidence carries a game.
  claim.mission.project_id=null;assert.equal(missionInputLimit(claim),role==='review'&&evidence?.gameContract?96000:48000);
 }
});

test('a final report without room for all receipts leaves out excerpts, then the steps of the contract, then the texts of the review',()=>{
 const head='c'.repeat(40),screens=['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark'];
 for(const rules of [{},{gameRules:{rules:[{id:'turn',description:'One move for each turn'}]}}]){
  const profiles=screens.map(id=>({id,screenshotSha256:'1'.repeat(64),passed:true,findings:'Readable and complete. '.repeat(20),comparison:{regression:false,findings:'As before. '.repeat(20)}}));
  const steps=[{action:'click',selector:'#save'},{action:'expectText',selector:'#state',value:'Saved'}],checks=[{name:'Save',passed:true,detail:'2 rendered assertions passed'}];
  const input={objective:'Assess the delivered result',projectPhase:'assessment',evidence:[],projectEvidence:{...rules,approvedScopeHash:'b'.repeat(64),approvedFinalContract:{path:'/app',scenarios:[{name:'Save',steps}]},preview:{browserAcceptance:{passed:true,checks}},
   finalIntegratedEvidence:{head,taskId:'task',verification:{testedHeadSha:head,projectAcceptance:{passed:true,checks},visualReview:{passed:true,headSha:head,profiles},changedFileCount:3,omittedFileCount:1,
    changedFiles:[{path:'app/a.ts',status:'added',additions:1,deletions:0,patch:'+'.repeat(3000)},{path:'app/b.ts',status:'added',patchUnavailable:true}]}}}},saved=clone(input),size=value=>JSON.stringify(value).length;
  const shown=limit=>clone(encode(input,'assessment',limit)),noted=changed=>{const value=clone(saved);value.projectEvidence.receiptsNote=shown(size(input)-1).projectEvidence.receiptsNote;changed(value.projectEvidence,value.projectEvidence.finalIntegratedEvidence.verification);return value;};
  assert.equal(encode(input,'assessment',size(input)),input,'What fits is complete');
  const files=(_evidence,proof)=>{proof.changedFiles[0]={path:'app/a.ts',status:'added',additions:1,deletions:0,patchUnavailable:true};},contract=evidence=>{evidence.approvedFinalContract.scenarios[0].steps='2 steps, not shown';},texts=(_evidence,proof)=>{for(const screen of proof.visualReview.profiles){delete screen.findings;delete screen.comparison;}};
  const forms=[[files],[files,contract],[files,contract,texts]].map(changes=>noted((...of)=>changes.forEach(change=>change(...of))));
  assert.match(forms[0].projectEvidence.receiptsNote,/^This request has no room for the complete receipts/);
  let above=size(input);
  for(const form of forms){assert.deepEqual(shown(above-1),form);assert.ok(size(form)<above);above=size(form);}
  assert.equal(encode(input,'assessment',above-1),input,'What fits in no form is refused with its complete size');
  // The independent review has no such form, whatever its size, and no other phase has one.
  assert.equal(encode(input,'assessment'),input);assert.equal(encode(input,'research',1000),input);
  assert.deepEqual(clone(input),saved);
 }
});

const PACKAGE_MARKER='\nDIRECTOR WORK PACKAGE (within approved milestone):\n';
/** The verified result of a coding run: the receipt repeats the browser and the visual record of the verification. */
function verifiedResult(contractHash,patches=[3000,2000]){
 const head='c'.repeat(40),pr='https://github.invalid/owner/repository/pull/7',record={passed:true,headSha:head,contractHash};
 const projectAcceptance={...record,checks:[{name:'approved-browser-scenario',passed:true,detail:'Every step was observed. '.repeat(12)}]},visualReview={...record,profiles:[{id:'mobile-390-light',passed:true,findings:'Readable and complete. '.repeat(12)}]};
 return {external:{prUrl:pr,receipt:{outcome:'READY',tested_head_sha:head,reviewed_head_sha:head,pr_url:pr,projectAcceptance,visualReview}},
  verification:{draft:true,pullRequest:pr,observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,projectAcceptance:clone(projectAcceptance),visualReview:clone(visualReview),
   changedFiles:patches.map((size,i)=>({path:`app/approved-app/file-${i}.tsx`,patch:String(i).repeat(size)}))}};
}
/** The start names the milestone of its package by its place and the hash of its browser contract. */
function namedFixture(index=0){
 const input=fixture(),at=input.objective.lastIndexOf(PACKAGE_MARKER),milestone=input.projectEvidence.approvedMilestone;
 input.objective=startGoal(input.objective.slice(0,at),JSON.parse(input.objective.slice(at+PACKAGE_MARKER.length)),index);
 milestone.index=index;input.evidence[0].result=verifiedResult(milestone.browserContractHash);
 return input;
}
const record=(value,path)=>path.split(/[.[\]]+/).filter(Boolean).reduce((at,key)=>at[key],value);

test('a package that names its milestone by hash keeps its objective and the complete game contract, and repeats no receipt',()=>{
 for(const index of [0,3]){
  const input=namedFixture(index),before=clone(input),encoded=encode(input,'development');
  assert.match(input.objective,new RegExp(`"milestone": \\{"index": ${index}, "contractHash": "[a-f0-9]{64}"\\}`));assert.doesNotMatch(input.objective,/Original requirement 3/);
  assert.notEqual(encoded,input);assert.ok(JSON.stringify(encoded).length<JSON.stringify(input).length);
  assert.equal(encoded.objective,before.objective);assert.deepEqual(clone(encoded.projectEvidence),before.projectEvidence);
  const {receipt}=encoded.evidence[0].result.external,original=before.evidence[0].result.external.receipt;
  for(const key of ['projectAcceptance','visualReview']){assert.equal(receipt[key],undefined);assert.deepEqual(clone(record(encoded,receipt[key+'Ref'])),original[key]);}
  assert.deepEqual(clone(encoded.evidence[0].result.verification),before.evidence[0].result.verification,'Without a writer limit every source excerpt stays');
  assert.match(encoded.developmentEvidenceEncoding,/projectEvidence\.approvedMilestone/);assert.deepEqual(input,before,'Saved data is never changed');
  assert.equal(encode(encoded,'development'),encoded,'A view is not encoded again');
 }
});
test('a writer that has no room for the source excerpts gets the largest ones as references to the verified commit',()=>{
 const input=namedFixture(),complete=JSON.stringify(encode(input,'development')),limit=complete.length-1500,encoded=encode(input,'development',limit);
 assert.ok(JSON.stringify(encoded).length<=limit);assert.equal(encoded.objective,input.objective);assert.deepEqual(encoded.projectEvidence,input.projectEvidence);
 const {changedFiles,testedHeadSha,pullRequest}=encoded.evidence[0].result.verification,saved=input.evidence[0].result.verification.changedFiles;
 assert.equal(changedFiles[0].patch,undefined);assert.deepEqual(changedFiles[0].patchRef,{pullRequest,headSha:testedHeadSha,path:saved[0].path,sha256:createHash('sha256').update(saved[0].patch).digest('hex'),bytes:3000});
 assert.equal(changedFiles[1].patch,saved[1].patch,'Only as much moves as the limit needs');
 // The excerpts can be the only thing that is shortened, when no receipt repeats a record.
 const single=namedFixture();delete single.evidence[0].result.external.receipt.visualReview;delete single.evidence[0].result.verification.visualReview;
 single.evidence[0].result.verification.projectAcceptance.checks=single.evidence[0].result.external.receipt.projectAcceptance.checks=[];
 assert.equal(encode(single,'development'),single,'References that save nothing are not made');
 const shortened=encode(single,'development',JSON.stringify(single).length-1500);assert.ok(JSON.stringify(shortened).length<=JSON.stringify(single).length-1500);assert.ok(shortened.evidence[0].result.verification.changedFiles[0].patchRef);
});
test('a package that names another milestone or contract is left as it is',()=>{
 for(const [name,modify] of Object.entries({
  'another contract hash in the package':x=>{x.objective=x.objective.replace(/"contractHash": "[a-f0-9]{64}"/,`"contractHash": "${'d'.repeat(64)}"`);},
  'another contract in the evidence':x=>{x.projectEvidence.approvedMilestone.browserContractHash='d'.repeat(64);},
  'no contract hash on either side':x=>{x.objective=x.objective.replace(/, "contractHash": "[a-f0-9]{64}"/,'');delete x.projectEvidence.approvedMilestone.browserContractHash;
   const {external,verification}=x.evidence[0].result;for(const records of [external.receipt,verification])for(const key of ['projectAcceptance','visualReview'])delete records[key].contractHash;},
  'another milestone':x=>{x.projectEvidence.approvedMilestone.index=1;},
  'a package without its place':x=>{x.objective=x.objective.replace('"index": 0, ','');},
  'an unapproved scope':x=>{delete x.projectEvidence.approvedScopeHash;},
  'text the database did not write':x=>{x.objective=x.objective.replace('"index": 0','"index":0');},
  'a package without a milestone':x=>{x.objective=x.objective.replace(/"milestone": \{[^}]*\}/,'"milestone": null');},
  'no evidence rows':x=>{x.evidence=null;},
 })){const input=namedFixture();modify(input);const before=clone(input);assert.equal(encode(input,'development',20000),input,name);assert.deepEqual(input,before,name);}
 const input=namedFixture();assert.equal(encode(input,'assessment'),input);
 // Evidence that was saved before milestones carried their place is still bound by the hash.
 delete input.projectEvidence.approvedMilestone.index;assert.notEqual(encode(input,'development'),input);
});
test('a package that carries its milestone is encoded exactly as before',()=>{
 // The hashes were taken from the encoder before packages could name their milestone.
 const text=(input,...given)=>createHash('sha256').update(JSON.stringify(encode(input,'development',...given))).digest('hex');
 const verified=()=>{const input=fixture();input.evidence[0].result=verifiedResult(input.projectEvidence.approvedMilestone.browserContractHash);return input;};
 assert.equal(text(fixture()),'96407d07a4de76d196e7b0234d863e0e5746bff86619f7e581b82098af4ddda6');
 assert.equal(text(verified()),'63c657e5a49572e0f62520c6fdaf61982036e00fbe65dc9c345e9e718a51ed96');
 assert.equal(text(verified(),9000),'aa45a0b0ddbbfe7c72987d7a1b52a86ca9eaf67f93d8095dfc4f0788effd3635');
});

function runtimeFixture(source=fixture(),overrides={}){
 const worker=randomUUID(),reviewer=randomUUID();
 const mission={id:randomUUID(),project_id:randomUUID(),project_kind:'development',objective:source.objective,project_evidence:source.projectEvidence,
  team:[worker,reviewer].map(id=>({id,config:{instructions:'Complete the assigned outcome using the supplied evidence.',research:false,development:false}})),status:'running',repository_id:null,
  max_calls:12,calls:0,token_allowance:60000,reserved_tokens:0,actual_tokens:0,deadline:new Date(Date.now()+3600000).toISOString()};
 const assignment=(role,agent_id=worker)=>({id:randomUUID(),mission_id:mission.id,job_key:role,role,agent_id,instruction:source.assignment,dependencies:[],payload:{capability:'analysis'},status:'running',attempts:1,lease:randomUUID(),lease_until:new Date(Date.now()+360000).toISOString(),result:null});
 const development={...assignment('development'),status:'completed',result:source.evidence[0].result};
 const compose=assignment('compose'),review=assignment('review',reviewer),jobs=[development,compose,review],commits=[];
 const load=modules({'@/lib/missions/store':{readMission:async()=>({mission,jobs}),rpc:async(name,args)=>{assert.equal(name,'commit_mission_work','no provider reservation or other mutation');commits.push(args);return true;}},...overrides});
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

test('compose and review of a package that names its milestone receive the objective, the game and the milestone complete',async()=>{
 const f=runtimeFixture(namedFixture()),{PROJECT_ACCEPTANCE_IDS}=load('@/lib/projects/completion');
 const check=(data,limit)=>{
  assert.equal(data.objective,f.mission.objective);assert.deepEqual(data.projectEvidence,clone(f.mission.project_evidence));
  assert.equal(data.evidence[0].result.external.receipt.projectAcceptanceRef,'evidence[0].result.verification.projectAcceptance');
  assert.ok(JSON.stringify(data).length<=limit);
 };
 await f.executeClaim({mission:f.mission,job:f.compose},async(_claim,_instruction,input)=>{check(JSON.parse(input),developmentPackageInputLimit('compose',true));return {text:'Complete report of the verified change.',model:'fixture',sources:[],calculations:[]};});
 f.compose.status='completed';f.compose.result=f.commits.at(-1).p_result;
 await f.executeClaim({mission:f.mission,job:f.review},async(_claim,_instruction,input)=>{
  const data=JSON.parse(input.split('\nEvidence and candidate:\n')[1]);check(data,developmentPackageInputLimit('review',true));
  assert.deepEqual(data.evidence[0].result.verification.changedFiles,clone(f.development.result.verification.changedFiles),'The review keeps every source excerpt');
  return {text:JSON.stringify({verdict:'approve',findings:'The supplied evidence was checked.',checks:PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:true,evidence:'Observed in the receipt.'}))}),model:'independent-fixture',sources:[],calculations:[]};
 });
 assert.equal(f.commits.at(-1).p_mission_status,'completed');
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

// ---------------------------------------------------------------------------
// A development whose game is cited, and a writer whose request has no room for the game
// ---------------------------------------------------------------------------
const cited=game=>({source:'server-owned work_projects.spec.game',sha256:digest(game)});
/** A game of many plays, with a board in every expected state. */
function playedFixture(plays){
 const input=namedFixture(),scenarios=input.projectEvidence.gameContract.acceptance.scenarios;
 for(let i=0;i<plays;i++)scenarios.push({id:'play-'+i,kind:'model',description:'Play '+i,ruleIds:['rule-1'],steps:Array.from({length:4},(_,step)=>({action:{type:'move',step},expectedState:{board:Array.from({length:8},(_,r)=>'.b.b.w.w'.slice((r+step+i)%4)),turn:step%2?'b':'w'}}))});
 return input;
}
/** The four requests of a development, as the mission worker makes them. The model answers nothing. */
async function requestsOf(f,evidence,objective=f.mission.objective){
 f.mission.project_evidence=evidence;
 const text={text:'Complete report of the verified change.',model:'fixture',sources:[],calculations:[]},findings={verdict:'changes_requested',findings:['criterion:1: Name the tested commit.'],checks:[{id:'criterion:1',passed:false,evidence:'Name the tested commit.'}]},requests={};
 const again=(job,over)=>({...job,...over,id:over.job_key}),revision=again(f.compose,{job_key:'revision',role:'revise',dependencies:['compose','review']}),second=again(f.review,{job_key:'review_again',dependencies:['revision']});
 for(const [job,before] of [[f.compose,{}],[f.review,{compose:text}],[revision,{compose:text,review:findings}],[second,{compose:text,review:findings,revision:text}]]){
  f.jobs.splice(0,f.jobs.length,f.development,f.compose,f.review,...(['revision','review_again'].includes(job.job_key)?[revision]:[]),...(job===second?[second]:[]));
  for(const other of f.jobs)if(other.job_key!=='development')Object.assign(other,{result:before[other.job_key]??null,status:before[other.job_key]?'completed':'queued'});
  job.status='running';f.mission.objective=objective;
  await assert.rejects(f.executeClaim({mission:f.mission,job},async(_claim,instruction,input)=>{requests[job.job_key]=[instruction,input];throw Error('recorded');}),/recorded/);
 }
 return requests;
}
/** The saved project, with its approved plan. */
const projectsOf=(spec,reads,error=null)=>({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>({select:columns=>({eq:(column,value)=>({maybeSingle:async()=>{reads.push([table,columns,column,value]);return {data:error?null:{spec:clone(spec)},error};}})})})})}});

test('every request of a development with a cited game is the request that a copy of the game gives',async()=>{
 for(const plays of [0,100]){
  const source=playedFixture(plays),game=clone(source.projectEvidence.gameContract),reads=[],f=runtimeFixture(source,projectsOf({game},reads));
  const copy=await requestsOf(f,clone(source.projectEvidence));assert.deepEqual(reads,[],'a copy needs no read');
  const citation=await requestsOf(f,{...clone(source.projectEvidence),gameContract:cited(game)});
  assert.deepEqual(citation,copy);assert.deepEqual(Object.keys(copy),['compose','review','revision','review_again']);
  assert.deepEqual(reads,Array(4).fill(['work_projects','spec','id',f.mission.project_id]),'one read for a request');
  for(const key of ['review','review_again'])assert.deepEqual(JSON.parse(copy[key][1].split('\nEvidence and candidate:\n')[1]).projectEvidence,clone(source.projectEvidence),'the reviewer reads the complete game');
  for(const key of ['compose','revision'])assert.equal(copy[key][1].includes('gameContractNote'),plays>0);
 }
});
test('a cited game that cannot be read or is not the approved one makes no request',async()=>{
 const source=playedFixture(1),game=clone(source.projectEvidence.gameContract),evidence={...clone(source.projectEvidence),gameContract:cited(game)};
 const changed=clone(game);changed.rules.rules[0].text='Another rule.';
 for(const [answer,error,reason] of [[{game:changed},null,/not its approved one/],[{game:null},null,/not its approved one/],[null,null,/not its approved one/],[{game},{message:'connection timeout'},/Approved plan unavailable: connection timeout/]]){
  const f=runtimeFixture(source,projectsOf(answer,[],error));f.mission.project_evidence=clone(evidence);
  for(const job of [f.compose,f.review])await assert.rejects(f.executeClaim({mission:f.mission,job},async()=>assert.fail('no request')),reason);
  assert.equal(f.commits.length,0);
 }
});
// A start without room for the words of the owner cites them.
const quoted=async()=>withRoom({rpc:async()=>({data:true,error:null})},{id:randomUUID(),organization_version:1},'',async source=>source,Boolean);
const wordsOf=(words,reads)=>({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>({select:columns=>({eq:(column,value)=>({maybeSingle:async()=>{reads.push([table,columns,column,value]);return {data:words,error:words?null:{message:'timeout'}};}})})})})}});
test('every request of a mission whose start cites the words of the owner is the request that the whole words give',async()=>{
 const words={objective:'Every “rule” of the game counts.\n'.repeat(250).slice(0,8000),clarifications:'And one more "rule".\n'.repeat(400).slice(0,8000)},citation=await quoted();
 // The game of 50 plays has nearly the size that a plan may have.
 for(const [kind,plays] of [['development',0],['development',50],['assessment',0]]){
  const source=playedFixture(plays),reads=[],f=runtimeFixture(source,wordsOf(words,reads)),rest='\n\n'+source.objective,label=`${kind} ${plays}`;
  f.mission.project_kind=kind;
  const whole=await requestsOf(f,source.projectEvidence,`ORIGINAL USER OUTCOME (must remain authoritative):\n${words.objective}\n${words.clarifications}${rest}`);assert.deepEqual(reads,[],label);
  assert.deepEqual(await requestsOf(f,source.projectEvidence,citation+rest),whole,label);
  assert.deepEqual(reads,Array(4).fill(['work_projects','*','id',f.mission.project_id]),'one read for a request');
  for(const [,input] of Object.values(whole))for(const text of Object.values(words))assert.ok(input.includes(JSON.stringify(text).slice(1,-1)),label);
 }
});
test('only a report without room for the words of the owner is written from their citation, and its review reads them whole',async()=>{
 const words={objective:'"'.repeat(8000),clarifications:'\n'.repeat(8000)},citation=await quoted(),source=namedFixture(),f=runtimeFixture(source,wordsOf(words,[]));
 source.projectEvidence.approvedMilestone.requirements=['r'.repeat(20000)];
 const requests=await requestsOf(f,source.projectEvidence,citation+'\n\n'+source.objective),carries=key=>Object.values(words).map(text=>requests[key][1].includes(JSON.stringify(text).slice(1,-1)));
 assert.deepEqual(['compose','review','revision','review_again'].map(carries),[[false,false],[true,true],[true,true],[true,true]]);
 assert.ok(requests.compose[1].length<=developmentPackageInputLimit('compose',true));
 assert.equal(JSON.parse(requests.compose[1]).objective,citation+'\n\n'+source.objective);
});
test('words of the owner that cannot be read make no request, and a coding assignment reads none',async()=>{
 const reads=[],f=runtimeFixture(namedFixture(),wordsOf(null,reads)),objective=await quoted()+'\n\n'+f.mission.objective;
 for(const job of [f.compose,f.review]){f.mission.objective=objective;await assert.rejects(f.executeClaim({mission:f.mission,job},async()=>assert.fail('no request')),/the saved project could not be read/);}
 assert.equal(f.commits.length,0);assert.equal(reads.length,2);
 f.mission.objective=objective;f.mission.repository_id=randomUUID();f.mission.team[0].config.development=true;
 Object.assign(f.development,{status:'running',result:null,agent_id:f.mission.team[0].id});
 await f.executeClaim({mission:f.mission,job:f.development},async()=>assert.fail('no request'));
 assert.deepEqual([reads.length,f.commits.length,f.mission.objective],[2,1,objective]);
});
test('a coding assignment sends no request, so it reads no game',async()=>{
 const source=playedFixture(1),reads=[],f=runtimeFixture(source,projectsOf(null,reads));
 f.mission.project_evidence={...clone(source.projectEvidence),gameContract:cited(source.projectEvidence.gameContract)};f.mission.repository_id=randomUUID();f.mission.team[0].config.development=true;
 Object.assign(f.development,{status:'running',result:null,agent_id:f.mission.team[0].id});
 await f.executeClaim({mission:f.mission,job:f.development},async()=>assert.fail('no request'));
 assert.deepEqual([reads,f.commits.length,f.commits[0].p_status],[[],1,'awaiting_approval']);
});
test('only a report whose request has no room for the game is written from a shorter one, and it says so',()=>{
 const input=playedFixture(50),before=clone(input),game=input.projectEvidence.gameContract,size=value=>JSON.stringify(value).length,complete=encode(input,'development');
 // Both source excerpts as references are the least that the complete game needs.
 const least=encode(input,'development',size(complete)-4000);
 assert.ok(least.evidence[0].result.verification.changedFiles.every(file=>file.patchRef));
 assert.equal(JSON.stringify(encode(input,'development',size(least))),JSON.stringify(least),'as long as the complete game fits, nothing else changes');
 // With less and less room the steps of the engine's scenarios are left out first, then those of the browser's as well, then
 // everything but the hash.
 const without=kinds=>({...game,acceptance:{...game.acceptance,scenarios:game.acceptance.scenarios.map(scenario=>kinds.includes(scenario.kind)?{...scenario,steps:scenario.steps.length+' steps, not shown'}:scenario)}});
 const views=[least];for(let next;size(next=encode(input,'development',size(views.at(-1))-1))<size(views.at(-1));)views.push(next);
 const forms=views.map(view=>JSON.stringify(view.projectEvidence)).filter((form,index,all)=>form!==all[index-1]).map(form=>JSON.parse(form)),note=forms[1].gameContractNote;
 assert.match(note,/leaves out steps of its scenarios, or everything but its hash.*the independent reviewer reads all of it/);
 assert.deepEqual(forms,[{},{gameContract:without(['model']),gameContractNote:note},{gameContract:without(['model','browser']),gameContractNote:note},{gameContract:cited(game),gameContractNote:note}].map(form=>clone({...before.projectEvidence,...form})),'everything beside the game stays complete');
 assert.ok(views.every(view=>view.objective===input.objective));
 // No form fits: the request stays complete, and the model boundary refuses it.
 assert.deepEqual(encode(input,'development',2000),complete);
 assert.equal(encode(input,'assessment',2000),input);assert.deepEqual(input,before,'saved data is never changed');
 assert.deepEqual(encode(input,'development').projectEvidence,before.projectEvidence,'a request without a writer limit is the one of a reviewer');
});
test('a game of another shape, or none, is never shortened',()=>{
 for(const change of [game=>{game.acceptance.scenarios={};},game=>{game.acceptance=null;},game=>{delete game.acceptance.scenarios[0].steps;},game=>{game.acceptance.scenarios[1]=null;}]){
  const input=playedFixture(3);change(input.projectEvidence.gameContract);assert.ok(!JSON.stringify(encode(input,'development',2000)).includes('gameContractNote'));
 }
 for(const gameContract of [null,undefined,'x',[]]){
  const input=playedFixture(3);input.projectEvidence.gameContract=gameContract;const view=encode(input,'development',2000);
  // Nothing of the plan changes. Only the records that the receipt repeats are referenced, as in every development.
  assert.deepEqual([view.objective,view.projectEvidence],[input.objective,input.projectEvidence]);assert.deepEqual(view,encode(input,'development'));
  assert.deepEqual(withRecords(view),clone(input));
 }
 for(const projectEvidence of [null,undefined,'x']){const input={...playedFixture(3),projectEvidence};assert.equal(encode(input,'development',2000),input);}
});

// ---------------------------------------------------------------------------
// A development without a game: its milestone cites the browser contract, and every request holds the contract itself
// ---------------------------------------------------------------------------
/** A view with the records of its receipt in their places again. */
function withRecords(view){
 const restored=clone(view),{receipt}=restored.evidence[0].result.external;delete restored.developmentEvidenceEncoding;
 for(const key of ['projectAcceptance','visualReview'])if(receipt[key+'Ref']){receipt[key]=clone(record(view,receipt[key+'Ref']));delete receipt[key+'Ref'];}
 return restored;
}
/** A start of an ordinary application as it is composed and saved, with its package, and the plan it cites. */
function softwareFixture({steps=25,value=60}={}){
 const {contract:_contract,...source}=fixture(),contract={path:'/approved-app',scenarios:['open','reset'].map((name,scenario)=>({name,steps:[{action:'goto',path:'/approved-app'},
  ...Array.from({length:steps-1},(_,i)=>({action:'expectText',selector:`#row-${scenario}-${i}`,value:`Shown ${i} `+'v'.repeat(value)}))]}))};
 const earlier={path:'/approved-app',scenarios:[{name:'first',steps:[{action:'expectVisible',selector:'#first'}]}]};
 const spec={name:'Board',summary:'A board with moves',requirements:['Move the token.','Reset the board.'],allowedPaths:['app/approved-app/'],
  milestones:[{title:'First',instruction:'Open it',contract:earlier},{title:'Board',instruction:'Build the board',contract}],finalContract:contract};
 const start=developmentStart({profile:'software',spec,milestone_index:1,approval_hash:'b'.repeat(64),approved_hash:'b'.repeat(64),baseline_sha:'a'.repeat(40),verified_sha:null},'ORIGINAL USER OUTCOME (must remain authoritative):\nBuild the board.','1. Reset fails.');
 const objective=startGoal(start.objective,{objective:'Implement only the approved change.',deliverables:['Tested candidate'],milestone:spec.milestones[1],acceptance:['Every original requirement']},1);
 source.evidence[0].result=verifiedResult(digest(contract));
 return {spec,contract,input:{...source,objective,projectEvidence:clone(start.evidence)}};
}
const opened=({spec,input})=>developmentRequestEvidence(input.projectEvidence,'project',async()=>spec);
const withoutSteps=contract=>({...contract,scenarios:contract.scenarios.map(scenario=>({...scenario,steps:scenario.steps.length+' steps, not shown'}))});

test('every request of an ordinary application holds the browser contract its milestone cites, and only a report without room for its steps leaves them out',async()=>{
 for(const [size,shortened] of [[{},false],[{steps:100,value:200},true]]){
  const {spec,contract,input}=softwareFixture(size),reads=[],f=runtimeFixture(input,projectsOf(spec,reads)),saved=clone(input.projectEvidence);
  const requests=await requestsOf(f,input.projectEvidence);
  assert.deepEqual(Object.keys(requests),['compose','review','revision','review_again']);
  assert.deepEqual(reads,Array(4).fill(['work_projects','spec','id',f.mission.project_id]),'one read for a request');
  assert.deepEqual(input.projectEvidence,saved,'the saved evidence still cites it');
  const complete={...saved,approvedMilestone:{...saved.approvedMilestone,browserContract:contract}};
  for(const [key,[,text]] of Object.entries(requests)){
   const review=key.startsWith('review'),data=JSON.parse(review?text.split('\nEvidence and candidate:\n')[1]:text);
   assert.ok(text.length<=(review?96000:48000),key);
   assert.equal(data.objective,input.objective);
   if(review||!shortened){assert.deepEqual(data.projectEvidence,complete,key);continue;}
   const {browserContractNote,...milestone}=data.projectEvidence.approvedMilestone;
   assert.match(browserContractNote,/^This request has no room for the complete browser contract, so it leaves out the steps of its scenarios\..*the independent reviewer reads all of it\.$/);
   assert.deepEqual({...data.projectEvidence,approvedMilestone:milestone},{...complete,approvedMilestone:{...complete.approvedMilestone,browserContract:withoutSteps(contract)}},key);
  }
  if(shortened)assert.ok(requests.review[1].length>48000,'the review needs the larger envelope');
 }
});
test('a browser contract that cannot be read or is not the approved one makes no request',async()=>{
 const {spec,input}=softwareFixture(),changed=clone(spec);changed.milestones[1].contract.scenarios[0].steps[1].value+='.';
 for(const [answer,error,reason] of [[changed,null,/^Error: The browser contract cited by this development is not its approved one$/],[{...spec,milestones:spec.milestones.slice(0,1)},null,/not its approved one/],[null,null,/not its approved one/],[spec,{message:'connection timeout'},/Approved plan unavailable: connection timeout/]]){
  const f=runtimeFixture(input,projectsOf(answer,[],error));
  for(const job of [f.compose,f.review])await assert.rejects(f.executeClaim({mission:f.mission,job},async()=>assert.fail('no request')),reason);
  assert.equal(f.commits.length,0);
 }
 // A coding assignment sends no request, so it reads nothing here.
 const reads=[],f=runtimeFixture(input,projectsOf(null,reads));f.mission.repository_id=randomUUID();f.mission.team[0].config.development=true;
 Object.assign(f.development,{status:'running',result:null,agent_id:f.mission.team[0].id});
 await f.executeClaim({mission:f.mission,job:f.development},async()=>assert.fail('no request'));
 assert.deepEqual([reads,f.commits[0].p_status],[[],'awaiting_approval']);
});
test('a mission of an earlier release repeats its contract in the objective, and its requests stay as they were',async()=>{
 const {contract,input}=softwareFixture(),before={approvedScopeHash:'b'.repeat(64)};
 input.objective=`Build the board.\nEXACT APPROVED BROWSER CONTRACT:${JSON.stringify(contract)}`;
 for(const evidence of [before,{},null]){
  const reads=[],f=runtimeFixture(input,projectsOf(null,reads)),requests=await requestsOf(f,evidence);
  assert.deepEqual(reads,[]);
  for(const [key,[,text]] of Object.entries(requests)){
   const data=JSON.parse(key.startsWith('review')?text.split('\nEvidence and candidate:\n')[1]:text);
   assert.deepEqual([data.objective,data.projectEvidence],[input.objective,evidence],key);assert.deepEqual(data.evidence[0].result,clone(input.evidence[0].result),key);
  }
 }
});
test('the steps of a browser contract are left out last, and everything beside them stays complete',async()=>{
 const {contract,input:saved}=softwareFixture(),input={...saved,projectEvidence:await opened(softwareFixture())},before=clone(input),size=value=>JSON.stringify(value).length,complete=encode(input,'development');
 // The records that the receipt repeats are referenced, as in a game.
 assert.deepEqual([complete.objective,complete.projectEvidence],[input.objective,input.projectEvidence]);assert.ok(size(complete)<size(input));assert.deepEqual(withRecords(complete),before);
 const least=encode(input,'development',size(complete)-4000);
 assert.ok(least.evidence[0].result.verification.changedFiles.every(file=>file.patchRef));assert.deepEqual(least.projectEvidence,before.projectEvidence);
 assert.equal(JSON.stringify(encode(input,'development',size(least))),JSON.stringify(least),'as long as the complete contract fits, nothing else changes');
 const shorter=encode(input,'development',size(least)-1),{browserContractNote,...milestone}=shorter.projectEvidence.approvedMilestone;
 assert.ok(size(shorter)<size(least)&&browserContractNote);
 assert.deepEqual({...shorter,projectEvidence:{...shorter.projectEvidence,approvedMilestone:milestone}},{...clone(shorter),projectEvidence:{...before.projectEvidence,approvedMilestone:{...before.projectEvidence.approvedMilestone,browserContract:withoutSteps(contract)}}});
 assert.equal(shorter.objective,input.objective);
 // The excerpts have their room again, as much as fits.
 assert.ok(shorter.evidence[0].result.verification.changedFiles.some(file=>file.patch));
 // Nothing fits: the request stays complete, and the model boundary refuses it.
 assert.deepEqual(encode(input,'development',2000),complete);assert.equal(encode(input,'assessment',2000),input);
 assert.deepEqual(input,before,'saved data is never changed');
 // A contract of another shape is not shortened.
 for(const change of [contract=>{contract.scenarios={};},contract=>{delete contract.scenarios[0].steps;},contract=>{contract.scenarios[1]=null;}]){
  const other=clone(before);change(other.projectEvidence.approvedMilestone.browserContract);assert.ok(!JSON.stringify(encode(other,'development',2000)).includes('browserContractNote'));
 }
});
