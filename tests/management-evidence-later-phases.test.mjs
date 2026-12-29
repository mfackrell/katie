import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {restore} from './helpers/restore-management-context.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// Regression: a project that had passed implementation and deployed acceptance
// stopped in its final assessment. The manager's evidence no longer fitted its
// input limit, because a specification draft rejected weeks earlier came back
// into it in full as soon as the project left the development phase.
const {buildManagementDecisionContext,smartContractTextReserve,MANAGEMENT_EVIDENCE_OVERFLOW}=modules()('@/lib/projects/management-context');
const sha=value=>createHash('sha256').update(value).digest('hex');
const scopeHash='c'.repeat(64);
const LATER_PHASES=['development','delivery','browser_check','assessment'];
const EARLIER_PHASES=['research','specification','approval'];

function fixture({phase='assessment',rejectedChars=41000}={}){
 const root={id:'root',agent_id:'manager',kind:'project_director',parent_id:null,status:'active',objective:'Deliver the approved change and nothing else',management_contract:{},tools:['manage','analysis','development']};
 const coder={id:'coder',agent_id:'developer',kind:'worker',parent_id:'root',status:'active',objective:'Implement the approved change',management_contract:{},tools:['development','analysis']};
 const reviewer={id:'reviewer',agent_id:'independent-reviewer',kind:'worker',parent_id:'root',status:'active',objective:'Independently assess the approved change',management_contract:{},tools:['analysis']};
 const game=gameFixture(),spec={name:'Counter',summary:'Approved counter behavior.',requirements:['Increment adds one.'],allowedPaths:game.allowedPaths,milestones:[{title:'Complete increment',instruction:'Implement the approved behavior.',contract:game.contract}],finalContract:game.contract,game:game.game};
 const acceptedText=JSON.stringify(spec);
 const rejectedText=JSON.stringify({...spec,summary:'Rejected draft '+'x'.repeat(rejectedChars)});
 const rejected={id:'rejected-compose',mission_id:'old-spec',agent_id:coder.agent_id,role:'compose',status:'failed',instruction:'Prepare the specification',dependencies:[],lease:null,lease_until:null,detail:'Browser contract was invalid.',result:{rejectedSpecification:rejectedText,specificationCharacters:rejectedText.length,specificationValidationFeedback:'The contract has too many steps.',diagnostic:{stage:'compose',errorType:'ValidationError',acceptedIssue:false}}};
 const accepted={id:'accepted-revision',mission_id:'accepted-spec',agent_id:coder.agent_id,role:'revise',status:'completed',instruction:'Resolve the specification findings',dependencies:['review'],lease:null,lease_until:null,detail:null,result:{text:acceptedText,specificationNormalization:{operation:'canonical-validation-and-contract-expansion',expandedHash:sha(acceptedText),independentReviewRequired:true}}};
 const staleReview={id:'old-queued-review',mission_id:'old-spec',agent_id:reviewer.agent_id,role:'review',status:'queued',instruction:'Assess the first proposal',dependencies:['compose'],lease:null,lease_until:null,result:null};
 const plan={id:'pending-plan',mission_id:'final-assessment',agent_id:coder.agent_id,role:'plan',status:'queued',instruction:'Decompose the objective into bounded assignments',payload:{},dependencies:[],lease:null,lease_until:null,result:null};
 const manager={id:'manager-job',mission_id:'managing',agent_id:root.agent_id,role:'work',status:'running',instruction:'Make bounded management decisions.',payload:{organizationNodeId:'root'},dependencies:[],lease:'live',lease_until:null,result:null};
 const evidence=[rejected,accepted,staleReview,plan,manager];
 const node=e=>e===manager?'root':e.agent_id===coder.agent_id?'coder':'reviewer';
 const bindings=evidence.map((e,i)=>({assignment_id:e.id,node_id:node(e),created_at:'2026-12-0'+(i+1)+'T10:00:00Z'}));
 const statuses=evidence.map(e=>({id:e.id,status:e.status,mission_id:e.mission_id,job_key:e.role==='revise'?'revision':e.role}));
 return {principalId:'root',topology:[root,coder,reviewer],scopedNodes:[root,coder,reviewer],
  project:{id:'project',objective:root.objective,phase,approved_hash:scopeHash,approval_hash:scopeHash,active_mission_id:'managing',milestone_index:0,deadline:'2026-12-22T02:00:00Z',spec},
  executionTeam:[],evidence,bindings,statuses,
  evidenceMissions:[{id:'old-spec',project_id:'project',project_kind:'specification',status:'blocked'},{id:'accepted-spec',project_id:'project',project_kind:'specification',status:'completed'},
   {id:'final-assessment',project_id:'project',project_kind:phase,status:'running'},{id:'managing',project_id:'project',project_kind:'management',status:'running'}],
  pendingMissions:[{id:'final-assessment',project_id:'project',project_kind:phase,status:'running',deadline:'2026-12-20T06:00:00Z',objective:'Check the whole approved outcome against actual evidence.',repository_id:'repository',team:[{id:coder.agent_id,config:{}},{id:reviewer.agent_id,config:{}}],project_evidence:{finalIntegratedEvidence:'e'.repeat(28000)}}],
  currentMissionIds:['final-assessment'],
  exceptions:[],scopeGrants:[],workerContracts:[],plans:[],dependencies:[],workPackages:[],workPackageAttempts:[],work:[],decisions:[]};
}
const read=(input,limit=1000000)=>JSON.parse(buildManagementDecisionContext(input,limit));
const row=(context,id)=>context.evidence.find(e=>e.id===id);

for(const phase of LATER_PHASES)test(`${phase}: a draft rejected before scope approval is named at its source, not repeated`,()=>{
 const input=fixture({phase}),before=JSON.stringify(input),actual=read(input),rejected=row(actual,'rejected-compose');
 const raw=input.evidence[0].result.rejectedSpecification;
 assert.deepEqual(rejected.result.rejectedSpecification,{representation:'retired-specification-reference',
  source:{table:'mission_assignments',id:'rejected-compose',column:'result',field:'rejectedSpecification'},rawSha256:sha(raw),rawCharacters:raw.length,approvedScopeHash:scopeHash});
 assert.equal(rejected.status,'failed');assert.equal(rejected.detail,input.evidence[0].detail);
 assert.equal(rejected.result.specificationValidationFeedback,input.evidence[0].result.specificationValidationFeedback,'the reason it was rejected stays');
 assert.deepEqual(rejected.result.diagnostic,input.evidence[0].result.diagnostic);
 assert.equal(actual.assignmentExecution.find(x=>x.assignmentId==='old-queued-review').retainedPreapprovalCheckpoint,true,'a review queued behind the retired draft is not offered for commissioning');
 assert.equal(actual.assignmentExecution.find(x=>x.assignmentId==='old-queued-review').commissioningRequired,false);
 assert.equal(actual.evidence.length,5,'no assignment row is dropped');
 assert.equal(JSON.stringify(input),before,'the saved rows are not changed');
});

for(const phase of EARLIER_PHASES)test(`${phase}: before scope approval every draft stays in full`,()=>{
 const input=fixture({phase}),actual=read(input);
 assert.equal(row(actual,'rejected-compose').result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 assert.equal(row(actual,'accepted-revision').result.text,input.evidence[1].result.text);
 assert.equal(actual.assignmentExecution.find(x=>x.assignmentId==='old-queued-review').retainedPreapprovalCheckpoint,undefined);
});

test('a superseded or unapproved scope retires nothing in a later phase',()=>{
 for(const change of [x=>{x.project.approved_hash=null;},x=>{x.project.approval_hash='d'.repeat(64);},x=>{x.evidenceMissions=[];},x=>{x.evidenceMissions[0].status='running';},x=>{x.project.active_mission_id='old-spec';}]){
  const input=fixture();change(input);
  assert.equal(row(read(input),'rejected-compose').result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 }
});

test('the approved specification is embedded while it is implemented and named at the project afterwards',()=>{
 const text=fixture().evidence[1].result.text;
 const building=read(fixture({phase:'development'}));
 assert.deepEqual(building.project.approvedSpecification,fixture().project.spec);
 assert.equal(row(building,'accepted-revision').result.text.reference,'#/project/approvedSpecification');
 for(const phase of LATER_PHASES.filter(p=>p!=='development')){
  const later=read(fixture({phase})),reference=row(later,'accepted-revision').result.text;
  assert.equal(later.project.approvedSpecification,undefined);
  assert.deepEqual(reference,{representation:'approved-specification-reference',approvedSource:{table:'work_projects',id:'project',column:'spec'},currentContract:'#/project/approvedContract',
   source:{table:'mission_assignments',id:'accepted-revision',column:'result',field:'text'},rawSha256:sha(text),rawCharacters:text.length,approvedScopeHash:scopeHash});
  assert.ok(later.project.approvedContract.finalContract,'the contract the reference points to is present');
  assert.match(later.specificationEvidencePolicy,/written before scope approval/);
  assert.match(later.specificationEvidencePolicy,/project\.approvedContract/);
 }
});

test('the stopped project: final-assessment evidence fits its limit once the old draft is retired',()=>{
 const input=fixture({rejectedChars:72000});
 // What the loaders supplied outside the development phase before this change:
 // no mission provenance, so nothing could be recognised as retired.
 const earlier={...input,evidenceMissions:[],currentMissionIds:undefined};
 assert.ok(buildManagementDecisionContext(earlier,1000000).length>96000);
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text);
 assert.ok(text.length<=96000);
 assert.equal(actual.savedBodyReferences,undefined,'the last resort was not needed');
 assert.equal(actual.pendingWorkerMissions[0].projectEvidence.finalIntegratedEvidence.length,28000,'the work awaiting commissioning is complete');
 assert.equal(row(actual,'rejected-compose').result.rejectedSpecification.representation,'retired-specification-reference');
});

// ---- no room: bodies are named by reference, what the decision rests on never is ----
function oversized({chars=120000,second=0}={}){
 const input=fixture({phase:'assessment',rejectedChars:100});
 const report={id:'old-report',mission_id:'old-development',agent_id:'independent-reviewer',role:'review',status:'completed',instruction:'Review the first increment',dependencies:[],lease:null,lease_until:null,detail:'Independent review approved the increment.',
  result:{verdict:'pass',summary:'All checks passed.',transcript:'T'.repeat(chars),...(second?{appendix:{pages:['A'.repeat(second)]}}:{})}};
 input.evidence.push(report);
 input.bindings.push({assignment_id:report.id,node_id:'reviewer',created_at:'2026-12-09T10:00:00Z'});
 input.statuses.push({id:report.id,status:'completed',mission_id:report.mission_id,job_key:'review'});
 input.evidenceMissions.push({id:'old-development',project_id:'project',project_kind:'development',status:'completed'});
 return input;
}

test('no room: an oversized result of a finished earlier mission is named with source, hash, size and opening',()=>{
 const input=oversized(),before=JSON.stringify(input),raw=input.evidence.at(-1).result.transcript;
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text),report=row(actual,'old-report');
 assert.ok(text.length<=96000);
 assert.deepEqual(report.result.transcript,{representation:'saved-body-reference',source:{table:'mission_assignments',id:'old-report',column:'result',field:'transcript'},
  rawSha256:sha(raw),rawCharacters:raw.length,opening:raw.slice(0,240)});
 assert.equal(report.result.verdict,'pass');assert.equal(report.result.summary,'All checks passed.');
 assert.equal(report.detail,'Independent review approved the increment.');assert.equal(report.status,'completed');assert.equal(report.instruction,'Review the first increment');
 const index=actual.evidence.findIndex(e=>e.id==='old-report');
 assert.deepEqual(actual.savedBodyReferences,['#/evidence/'+index+'/result/transcript'],'history is named before anything current');
 assert.match(actual.savedBodyPolicy,/did not fit its input limit in full/);
 assert.match(actual.savedBodyPolicy,/do not guess what it said/);
 assert.equal(actual.pendingWorkerMissions[0].projectEvidence.finalIntegratedEvidence.length,28000);
 assert.equal(actual.evidence.length,input.evidence.length);
 assert.equal(JSON.stringify(input),before);
});

test('no room: only as many fields as needed are named, largest first, and none when everything fits',()=>{
 const input=oversized({chars:70000,second:30000});
 const actual=read(input,96000),report=row(actual,'old-report');
 assert.equal(report.result.transcript.representation,'saved-body-reference');
 assert.deepEqual(report.result.appendix,input.evidence.at(-1).result.appendix,'the smaller body still fits and stays complete');
 assert.equal(actual.savedBodyReferences.length,1);
 const roomy=read(input,400000);
 assert.equal(roomy.savedBodyReferences,undefined);assert.equal(roomy.savedBodyPolicy,undefined);
 assert.equal(row(roomy,'old-report').result.transcript,input.evidence.at(-1).result.transcript);
});

test('no room: an object result is hashed in canonical form and named the same way',()=>{
 const input=oversized({chars:100,second:120000}),value=input.evidence.at(-1).result.appendix;
 const reference=row(read(input,96000),'old-report').result.appendix;
 const {canonical}=modules()('@/lib/projects/contract');
 assert.equal(reference.rawSha256,sha(canonical(value)));assert.equal(reference.rawCharacters,canonical(value).length);
 assert.equal(reference.opening,canonical(value).slice(0,240));
});

test('no room: what current work reports besides its delivered text is never named; the stop stands instead',()=>{
 const changes={
  'the mission under this decision':x=>{x.currentMissionIds=['old-development'];},
  'the active mission':x=>{x.project.active_mission_id='old-development';},
  'a mission with pending work':x=>{x.pendingMissions.push({...x.pendingMissions[0],id:'old-development'});},
  'a mission that is still running':x=>{x.evidenceMissions.at(-1).status='running';},
  'a mission of another project':x=>{x.evidenceMissions.at(-1).project_id='other';},
  'a mission whose provenance was not read':x=>{x.evidenceMissions.pop();},
  'an assignment that is not finished':x=>{x.evidence.at(-1).status='running';x.statuses.at(-1).status='running';},
  'an assignment with a retained lease deadline':x=>{x.evidence.at(-1).lease_until='2026-12-21T00:00:00Z';},
  'an active package attempt':x=>{x.workPackages=[{id:'package',manager_id:'root',status:'review'}];x.workPackageAttempts=[{package_id:'package',attempt:1,mission_id:'old-development'}];},
  'a caller that does not state the missions under decision':x=>{delete x.currentMissionIds;},
 };
 for(const [name,change] of Object.entries(changes)){
  const input=oversized();change(input);
  assert.throws(()=>buildManagementDecisionContext(input,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},name);
 }
});

test('no room: what must be complete still stops the decision when it cannot fit',()=>{
 const exception=oversized({chars:100});
 exception.exceptions=[{id:'open',origin_id:'coder',owner_id:'root',reason:'objective',status:'open',detail:'E'.repeat(120000),created_at:'2026-12-19T00:00:00Z'}];
 assert.throws(()=>buildManagementDecisionContext(exception,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'an open exception');
 const contract=oversized({chars:100});
 contract.workerContracts=[{id:'contract',worker_id:'coder',role:'plan',target_assignment:'pending-plan',token_limit:1000,contract:{instruction:'I'.repeat(120000)}}];
 assert.throws(()=>buildManagementDecisionContext(contract,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'a current contract');
});

// ---- sizing guidance for a contract the manager is still writing ----
test('the context limit of a pending read-only assignment is split into a contract reserve and an inventory ceiling',()=>{
 const input=fixture(),policy=read(input).pendingWorkerMissions[0].smartContextPolicy;
 assert.deepEqual(policy.targetAssignmentIds,['pending-plan']);
 assert.equal(policy.contractTextReserveChars+policy.inventoryCeilingChars,policy.boundReadOnlyLimitChars);
 assert.equal(policy.contractTextReserveChars,smartContractTextReserve(input.scopedNodes[0].objective));
 assert.match(policy.sizingRule,/SUM\(inventory\[\]\.contextChars\) at or below inventoryCeilingChars/);
 assert.match(policy.sizingRule,/Both parts count toward boundReadOnlyLimitChars/);
 assert.equal(policy.formula,'length(SMART::jsonb::text) + SUM(inventory[].contextChars) <= boundReadOnlyLimitChars','the admission formula itself is unchanged');
});

test('the contract reserve grows with the parent objective the contract must copy',()=>{
 assert.equal(smartContractTextReserve(''),6500);
 assert.equal(smartContractTextReserve('o'.repeat(840)),7000);
 assert.equal(smartContractTextReserve('o'.repeat(3000)),9500);
 assert.equal(smartContractTextReserve('é'.repeat(498)),6500,'counted in characters as PostgreSQL does');
 assert.equal(smartContractTextReserve(undefined),6000);
 // The contract that was refused in production: 46,500 declared inventory plus
 // its own text. Inside the ceiling the same contract is admitted.
 const reserve=smartContractTextReserve('o'.repeat(840)),refusedInventory=46500,contractText=4500,limit=48000;
 assert.ok(refusedInventory+contractText>limit);
 assert.ok(refusedInventory>limit-reserve,'the refused inventory is above the ceiling now shown to the manager');
 assert.ok(limit-reserve+contractText<=limit);
});

// ---- the record of the work decides; the work itself does not travel with it ----
// The shape and sizes of the tic-tac-toe project that stopped on 2026-12-28: its coded result, the copy its package keeps
// of it, the independent review and the approved plan. `times` makes the same project larger in every part that grows.
function codedProject(times=1){
 const input=fixture({phase:'development',rejectedChars:12000*times}),head='a'.repeat(40);
 const files=Array.from({length:9*times},(_,i)=>({path:'app/part-'+i+'/route.ts',status:'modified',additions:90,deletions:12,patch:('@@ line of part '+i+' @@\n').repeat(130)}));
 const result={output:'Draft ready.',external:{receipt:{outcome:'READY',tested_head_sha:head,checks:{test:'true',build:'success',review:'pass'}}},
  verification:{testedHeadSha:head,reviewedHeadSha:head,projectAcceptance:{passed:true,checks:Array.from({length:8*times},(_,i)=>({name:'Behavior '+i,passed:true,detail:'Observed on the page '+i}))},changedFiles:files}};
 const review={verdict:'pass',summary:'The increment is proven.',findings:['Live proof is still open.'],checks:Array.from({length:6*times},(_,i)=>({id:'criterion:'+i,passed:true,evidence:('Proven by the saved run '+i+'. ').repeat(8)}))};
 for(const [id,node,agent,role,key,value,payload] of [['coded','coder','developer','development','implement',result,{capability:'development',development_input:'Implement the approved milestone. '.repeat(240*times)}],['reviewed','reviewer','independent-reviewer','review','review',review,{}]]){
  input.evidence.push({id,mission_id:'coding',agent_id:agent,role,status:'completed',instruction:'Do the '+role,payload,dependencies:[],lease:null,lease_until:null,detail:null,result:value});
  input.bindings.push({assignment_id:id,node_id:node,created_at:'2026-12-28T10:00:00Z'});
  input.statuses.push({id,status:'completed',mission_id:'coding',job_key:key});
 }
 input.evidenceMissions.push({id:'coding',project_id:'project',project_kind:'development',status:'completed'});
 input.currentMissionIds=['coding'];
 const milestone=input.project.spec.milestones[0];
 input.project.spec={...input.project.spec,milestones:[milestone,...Array.from({length:6*times-1},(_,i)=>({...milestone,title:'Later increment '+i,instruction:('Build the later part '+i+'. ').repeat(60)}))]};
 const acceptance=Array.from({length:10},(_,i)=>'Criterion '+i+' is met by code and tests.');
 input.workPackages=[{id:'package',status:'rejected',manager_id:'root',contract:{objective:'Counter',acceptance},findings:['The increment is missing.'],evidence:{assignmentId:'coded',decisionAssignment:'manager-job',result:structuredClone(result)}}];
 input.workPackageAttempts=[{package_id:'package',attempt:1,mission_id:'coding'}];
 input.workerContracts=['development','compose','review'].map(role=>({id:role+'-contract',worker_id:role==='review'?'reviewer':'coder',role,package_id:'package',contract:{acceptance,instruction:('Exact order for '+role+'. ').repeat(150)}}));
 input.exceptions=[{id:'open',origin_id:'coder',owner_id:'root',reason:'objective',status:'open',detail:'An open question of the coder.',created_at:'2026-12-28T09:00:00Z'}];
 return input;
}

test('a manager reads the record of coded work, in every size of project: the changed lines stay with their reviewer',()=>{
 for(const times of [1,3,10]){
  const input=codedProject(times),before=JSON.stringify(input),text=buildManagementDecisionContext(input,96000),actual=restore(JSON.parse(text));
  assert.ok(text.length<=96000,times+' times the project: '+text.length);assert.equal(JSON.stringify(input),before);
  const coded=row(actual,'coded').result,saved=input.evidence.find(e=>e.id==='coded').result,review=row(actual,'reviewed').result;
  assert.doesNotMatch(text,/@@ line of part/,'no changed line, neither in the result nor in the copy of the package');
  assert.equal(coded.verification.testedHeadSha,'a'.repeat(40));assert.deepEqual(coded.external,saved.external);assert.deepEqual(coded.verification.projectAcceptance,saved.verification.projectAcceptance);
  assert.deepEqual(review,input.evidence.find(e=>e.id==='reviewed').result,'the independent review is complete');
  assert.deepEqual(actual.workPackages[0],{...input.workPackages[0],evidence:{assignmentId:'coded',decisionAssignment:'manager-job',result:{representation:'assignment-result-reference',reference:'#/evidence/'+actual.evidence.findIndex(e=>e.id==='coded')+'/result'}}});
  assert.equal(actual.workerContracts.length,3);for(const contract of input.workerContracts)assert.deepEqual(actual.workerContracts.find(c=>c.id===contract.id),contract);
  assert.deepEqual(actual.exceptions.map(e=>e.detail),['An open question of the coder.']);
  assert.deepEqual(actual.project.approvedContract.currentMilestone,input.project.spec.milestones[0]);
  assert.match(actual.evidencePolicy,/not missing evidence/);
  if(times===1)assert.deepEqual(coded.verification.changedFiles,saved.verification.changedFiles.map(({patch,...file})=>({...file,patchCharacters:patch.length})));
 }
});

test('the copy a package keeps of an earlier result is no reference to the current one, and shows no changed lines either',()=>{
 const input=codedProject();input.workPackages[0].evidence.result.output='An earlier draft.';
 const kept=read(input).workPackages[0].evidence.result;
 assert.equal(kept.output,'An earlier draft.');assert.equal(kept.verification.changedFiles[0].patch,undefined);assert.ok(kept.verification.changedFiles[0].patchCharacters>0);
});

test('a named record is described by what is saved at its source, changed lines included',()=>{
 const {canonical}=modules()('@/lib/projects/contract'),input=codedProject(),proof=input.evidence.find(e=>e.id==='coded').result.verification;
 proof.changedFiles=Array.from({length:900},(_,i)=>({...proof.changedFiles[0],path:'app/part-'+i+'/route.ts'}));
 const raw=canonical(proof.changedFiles);
 const text=buildManagementDecisionContext(input,96000),named=row(JSON.parse(text),'coded').result.verification.changedFiles;
 assert.deepEqual(named,{representation:'saved-body-reference',source:{table:'mission_assignments',id:'coded',column:'result',field:'verification.changedFiles'},rawSha256:sha(raw),rawCharacters:raw.length,opening:raw.slice(0,240)});
});
