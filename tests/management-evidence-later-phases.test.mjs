import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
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
 assert.throws(()=>buildManagementDecisionContext(earlier,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW});
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text);
 assert.ok(text.length<=96000);
 assert.equal(actual.historicalResultReferences,undefined,'the last resort was not needed');
 assert.equal(actual.pendingWorkerMissions[0].projectEvidence.finalIntegratedEvidence.length,28000,'the work awaiting commissioning is complete');
 assert.equal(row(actual,'rejected-compose').result.rejectedSpecification.representation,'retired-specification-reference');
});

// ---- last resort: results of finished earlier work are named, never current work ----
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

test('last resort: an oversized result of a finished earlier mission is named with source, hash, size and opening',()=>{
 const input=oversized(),before=JSON.stringify(input),raw=input.evidence.at(-1).result.transcript;
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text),report=row(actual,'old-report');
 assert.ok(text.length<=96000);
 assert.deepEqual(report.result.transcript,{representation:'historical-result-reference',source:{table:'mission_assignments',id:'old-report',column:'result',field:'transcript'},
  rawSha256:sha(raw),rawCharacters:raw.length,opening:raw.slice(0,240)});
 assert.equal(report.result.verdict,'pass');assert.equal(report.result.summary,'All checks passed.');
 assert.equal(report.detail,'Independent review approved the increment.');assert.equal(report.status,'completed');assert.equal(report.instruction,'Review the first increment');
 const index=actual.evidence.findIndex(e=>e.id==='old-report');
 assert.deepEqual(actual.historicalResultReferences,['#/evidence/'+index+'/result/transcript']);
 assert.match(actual.historicalResultPolicy,/did not fit its input limit in full/);
 assert.match(actual.historicalResultPolicy,/do not guess what a referenced body said/);
 assert.equal(actual.pendingWorkerMissions[0].projectEvidence.finalIntegratedEvidence.length,28000);
 assert.equal(actual.evidence.length,input.evidence.length);
 assert.equal(JSON.stringify(input),before);
});

test('last resort: only as many fields as needed are named, largest first, and none when everything fits',()=>{
 const input=oversized({chars:70000,second:30000});
 const actual=read(input,96000),report=row(actual,'old-report');
 assert.equal(report.result.transcript.representation,'historical-result-reference');
 assert.deepEqual(report.result.appendix,input.evidence.at(-1).result.appendix,'the smaller body still fits and stays complete');
 assert.equal(actual.historicalResultReferences.length,1);
 const roomy=read(input,400000);
 assert.equal(roomy.historicalResultReferences,undefined);assert.equal(roomy.historicalResultPolicy,undefined);
 assert.equal(row(roomy,'old-report').result.transcript,input.evidence.at(-1).result.transcript);
});

test('last resort: an object result is hashed in canonical form and named the same way',()=>{
 const input=oversized({chars:100,second:120000}),value=input.evidence.at(-1).result.appendix;
 const reference=row(read(input,96000),'old-report').result.appendix;
 const {canonical}=modules()('@/lib/projects/contract');
 assert.equal(reference.rawSha256,sha(canonical(value)));assert.equal(reference.rawCharacters,canonical(value).length);
 assert.equal(reference.opening,canonical(value).slice(0,240));
});

test('last resort: current work is never named by reference; the stop stands instead',()=>{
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

test('last resort: what must be complete still stops the decision when it cannot fit',()=>{
 const exception=oversized({chars:100});
 exception.exceptions=[{id:'open',origin_id:'coder',owner_id:'root',reason:'objective',status:'open',detail:'E'.repeat(120000),created_at:'2026-12-19T00:00:00Z'}];
 assert.throws(()=>buildManagementDecisionContext(exception,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'an open exception');
 const pending=oversized({chars:100});
 pending.pendingMissions[0].project_evidence.finalIntegratedEvidence='e'.repeat(120000);
 assert.throws(()=>buildManagementDecisionContext(pending,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'the source of pending work');
 const contract=oversized({chars:100});
 contract.workerContracts=[{id:'contract',worker_id:'coder',role:'plan',target_assignment:'pending-plan',token_limit:1000,contract:{instruction:'I'.repeat(120000)}}];
 assert.throws(()=>buildManagementDecisionContext(contract,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'a current contract');
 const small=oversized({chars:900});
 small.pendingMissions[0].project_evidence.finalIntegratedEvidence='e'.repeat(120000);
 assert.throws(()=>buildManagementDecisionContext(small,96000),{message:MANAGEMENT_EVIDENCE_OVERFLOW},'small historical fields are not worth naming');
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
