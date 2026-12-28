import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
const sha=value=>createHash('sha256').update(value).digest('hex');
const scopeHash='a'.repeat(64);
function fixture({largeRejected=false}={}){
 const root={id:'root',agent_id:'manager',kind:'project_director',parent_id:null,status:'active',objective:'Implement the approved counter improvement',management_contract:{},tools:['manage','analysis','development']};
 const coder={id:'coder',agent_id:'developer',kind:'worker',parent_id:'root',status:'active',objective:root.objective,management_contract:{purpose:'Implement and report the approved change'},tools:['development','analysis']};
 const reviewer={id:'reviewer',agent_id:'independent-reviewer',kind:'worker',parent_id:'root',status:'active',objective:'Independently assess the exact approved change',management_contract:{purpose:'Independent acceptance'},tools:['analysis']};
 const game=gameFixture(),spec={name:'Controlled counter',summary:'Implement the approved counter behavior.',requirements:['Increment adds one; invalid actions preserve state.'],allowedPaths:game.allowedPaths,milestones:[{title:'Complete increment',instruction:'Implement all original approved behavior.',contract:game.contract}],finalContract:game.contract,game:game.game};
 const acceptedText=JSON.stringify(spec);
 const rejectedText=JSON.stringify({...spec,summary:largeRejected?'Retired rejected content '+'x'.repeat(110000):'Earlier invalid proposal',finalContract:{path:'/counter',scenarios:[]}});
 const rejected={id:'rejected-compose',mission_id:'old-spec',agent_id:coder.agent_id,role:'compose',status:'failed',instruction:'Prepare the original specification',dependencies:[],lease:null,lease_until:null,detail:'Browser contract was invalid.',result:{rejectedSpecification:rejectedText,specificationCharacters:rejectedText.length,specificationValidationFeedback:'Final contract must contain at least one real browser scenario.',diagnostic:{stage:'compose',errorType:'ValidationError',acceptedIssue:false},provider:'openai',model:'test-model'}};
 const accepted={id:'accepted-revision',mission_id:'accepted-spec',agent_id:coder.agent_id,role:'revise',status:'completed',instruction:'Resolve the independent specification findings',dependencies:['review'],lease:null,lease_until:null,detail:null,result:{text:acceptedText,provider:'openai',model:'test-model',specificationNormalization:{operation:'canonical-validation-and-contract-expansion',expandedHash:sha(acceptedText),independentReviewRequired:true}}};
 const review={id:'accepted-review',mission_id:'accepted-spec',agent_id:reviewer.agent_id,role:'review',status:'completed',instruction:'Independently assess the corrected specification',dependencies:['revision'],lease:null,lease_until:null,result:{verdict:'pass',checks:[{id:'prior-findings',passed:true,evidence:'The corrected final contract has actual browser assertions.'}]}};
 const stale={id:'old-queued-review',mission_id:'old-spec',agent_id:reviewer.agent_id,role:'review',status:'queued',instruction:'Independently assess the first proposal',dependencies:['compose'],lease:null,lease_until:null,result:null};
 const evidence=[rejected,accepted,review,stale];
 const bindings=evidence.map((e,i)=>({assignment_id:e.id,node_id:e.agent_id===coder.agent_id?'coder':'reviewer',created_at:'2026-12-03T'+String(10+i).padStart(2,'0')+':00:00Z'}));
 const statuses=evidence.map(e=>({id:e.id,status:e.status,mission_id:e.mission_id,job_key:e.role==='revise'?'revision':e.role}));
 return {principalId:'root',topology:[root,coder,reviewer],scopedNodes:[root,coder,reviewer],project:{id:'project',objective:root.objective,phase:'development',approved_hash:scopeHash,approval_hash:scopeHash,active_mission_id:'coding-manager',milestone_index:0,deadline:'2026-12-05T20:40:54Z',spec},executionTeam:[],evidence,bindings,statuses,
  evidenceMissions:[{id:'old-spec',project_id:'project',project_kind:'specification',status:'blocked'},{id:'accepted-spec',project_id:'project',project_kind:'specification',status:'completed'}],
  exceptions:[{id:'old-validation',owner_id:'root',origin_id:'coder',reason:'routine',status:'open',detail:'The earlier proposal had an invalid browser contract.',created_at:'2026-12-02T20:00:00Z'},{id:'scope-required',owner_id:'root',origin_id:'root',reason:'scope',status:'open',detail:'The implementation worker must receive only the current approved scope.',created_at:'2026-12-02T21:00:00Z'}],
  scopeGrants:[{node_id:'root',parent_id:null,scope_hash:scopeHash,paths:game.allowedPaths}],workerContracts:[{id:'old-paid-contract',worker_id:'coder',role:'compose',target_assignment:rejected.id,token_limit:32000,contract:{instruction:rejected.instruction,paths:[],tokens:32000}},{id:'accepted-contract',worker_id:'coder',role:'revise',target_assignment:accepted.id,token_limit:40000,contract:{instruction:accepted.instruction,paths:[],tokens:40000}}],plans:[{node_id:'root',purpose:root.objective}],dependencies:[],workPackages:[],workPackageAttempts:[],work:[],decisions:[],pendingMissions:[]};
}
const context=input=>JSON.parse(buildManagementDecisionContext(input,1000000));
const row=(value,id)=>value.evidence.find(e=>e.id===id);

test('approved development keeps one complete specification and hash-bound references without losing history, diagnostics or authority',()=>{
 const input=fixture();
 // JSONB may reorder object keys; semantic equality must not depend on that.
 input.project.spec=Object.fromEntries(Object.entries(input.project.spec).reverse());
 const before=JSON.stringify(input),actual=context(input),rejected=row(actual,'rejected-compose'),accepted=row(actual,'accepted-revision');
 assert.deepEqual(actual.project.approvedSpecification,input.project.spec);
 assert.deepEqual(actual.project.approvedSpecification.game,input.project.spec.game,'original model rules and acceptance remain available');
 assert.deepEqual(rejected.result.rejectedSpecification,{representation:'retired-specification-reference',source:{table:'mission_assignments',id:'rejected-compose',column:'result',field:'rejectedSpecification'},rawSha256:sha(input.evidence[0].result.rejectedSpecification),rawCharacters:input.evidence[0].result.rejectedSpecification.length,approvedScopeHash:scopeHash});
 assert.deepEqual(accepted.result.text,{representation:'approved-specification-reference',reference:'#/project/approvedSpecification',source:{table:'mission_assignments',id:'accepted-revision',column:'result',field:'text'},rawSha256:sha(input.evidence[1].result.text),rawCharacters:input.evidence[1].result.text.length,approvedScopeHash:scopeHash});
 assert.equal(rejected.detail,input.evidence[0].detail);
 assert.equal(rejected.result.specificationValidationFeedback,input.evidence[0].result.specificationValidationFeedback);
 assert.deepEqual(rejected.result.diagnostic,input.evidence[0].result.diagnostic);
 assert.deepEqual(accepted.result.specificationNormalization,input.evidence[1].result.specificationNormalization);
 assert.deepEqual(row(actual,'accepted-review').result,input.evidence[2].result);
 assert.deepEqual(actual.exceptions,input.exceptions);
 assert.deepEqual(actual.scopeGrants,input.scopeGrants);
 assert.deepEqual([...actual.workerContracts].sort((a,b)=>a.id.localeCompare(b.id)),[...input.workerContracts].sort((a,b)=>a.id.localeCompare(b.id)));
 assert.equal(row(actual,'old-queued-review').status,'queued');
 assert.deepEqual(row(actual,'old-queued-review').dependencies,['compose']);
 assert.equal(actual.assignmentExecution.find(x=>x.assignmentId==='old-queued-review').commissioningRequired,false);
 assert.equal(actual.historyReferences.selectedAssignmentIds.length,4);
 assert.equal(JSON.stringify(input),before,'the durable-source fixture must remain unchanged');
});

test('retired rejected body no longer consumes the implementation context window',()=>{
 const input=fixture({largeRejected:true}),before=JSON.stringify(input);
 const unbound=structuredClone(input);delete unbound.evidenceMissions;
 assert.ok(buildManagementDecisionContext(unbound,1000000).length>96000);
 assert.equal(row(JSON.parse(buildManagementDecisionContext(unbound,96000)),'rejected-compose').result.rejectedSpecification.representation,'saved-body-reference');
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text);
 assert.ok(text.length<48000,'current implementation evidence fits the unchanged ordinary envelope');
 assert.equal(actual.evidence.length,4);
 assert.deepEqual(actual.project.approvedSpecification,input.project.spec);
 assert.equal(row(actual,'rejected-compose').result.rejectedSpecification.rawCharacters,input.evidence[0].result.rejectedSpecification.length);
 assert.equal(JSON.stringify(input),before);
});

test('unapproved or unknown specification provenance remains full management evidence',()=>{
 for(const mutate of [x=>{x.project.approved_hash=null;},x=>{x.project.approval_hash='b'.repeat(64);},x=>{delete x.evidenceMissions;},x=>{x.evidenceMissions[0].project_id='foreign';},x=>{x.evidenceMissions[0].project_kind='development';},x=>{x.project.active_mission_id='old-spec';},x=>{x.evidence[0].lease='live-lease';},x=>{x.evidenceMissions[0].status='running';}]){
  const input=fixture();mutate(input);
  const actual=context(input);
  assert.equal(row(actual,'rejected-compose').result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 }
});

test('terminal specification bodies with a retained lease deadline stay intact',()=>{
 const input=fixture();
 input.evidence[0].lease_until='2026-12-04T00:00:00Z';
 input.evidence[1].lease_until='2026-12-04T00:00:00Z';
 const before=JSON.stringify(input),actual=context(input);
 assert.equal(row(actual,'rejected-compose').result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 assert.equal(row(actual,'accepted-revision').result.text,input.evidence[1].result.text);
 assert.equal(JSON.stringify(input),before);
});

test('a known retired preapproval review is not recommissioned after its dependency completes',()=>{
 const input=fixture();
 input.evidence[0].status='completed';
 input.statuses.find(s=>s.id==='rejected-compose').status='completed';
 const before=JSON.stringify(input),actual=context(input);
 const stage=actual.assignmentExecution.find(x=>x.assignmentId==='old-queued-review');
 assert.equal(stage.dependenciesCompleted,true);
 assert.equal(stage.commissioningRequired,false);
 assert.equal(stage.retainedPreapprovalCheckpoint,true);
 assert.equal(row(actual,'old-queued-review').status,'queued');
 assert.deepEqual(row(actual,'old-queued-review').dependencies,['compose']);
 assert.equal(JSON.stringify(input),before);
 for(const mutate of [x=>{delete x.evidenceMissions;},x=>{x.evidenceMissions[0].project_kind='development';},x=>{x.project.active_mission_id='old-spec';}]){
  const current=structuredClone(input);mutate(current);
  const next=context(current).assignmentExecution.find(x=>x.assignmentId==='old-queued-review');
  assert.equal(next.dependenciesCompleted,true);
  assert.equal(next.commissioningRequired,true,'unknown or current work retains its ordinary dependency-ready semantics');
  assert.equal(next.retainedPreapprovalCheckpoint,undefined);
 }
});

test('current development failures and independent code review findings are never treated as retired specifications',()=>{
 const input=fixture();input.evidenceMissions.forEach(m=>{m.project_kind='development';});
 input.evidence[0].result.verification={observedHeadSha:'1'.repeat(40),failure:'Actual implementation regression must remain visible'};
 input.evidence[2].result={verdict:'changes_requested',findings:['Current reviewed code violates the accepted increment behavior.'],checks:[{id:'actual-code',passed:false,evidence:'Counter remains zero after increment.'}]};
 const before=JSON.stringify(input),actual=context(input);
 for(const expected of input.evidence)assert.deepEqual(row(actual,expected.id).result,expected.result);
 assert.equal(JSON.stringify(input),before);
});

test('a candidate that differs from the approved specification cannot become its reference',()=>{
 for(const mutate of [x=>{x.evidence[1].result.text+=' ';},x=>{x.evidence[1].result.specificationNormalization.expandedHash='c'.repeat(64);},x=>{const changed={...x.project.spec,summary:'Unapproved addition'};x.evidence[1].result.text=JSON.stringify(changed);x.evidence[1].result.specificationNormalization.expandedHash=sha(x.evidence[1].result.text);},x=>{x.evidenceMissions[1].project_id='foreign';},x=>{x.evidenceMissions[1].project_kind='assessment';}]){
  const input=fixture();mutate(input);const actual=context(input);
  assert.equal(row(actual,'accepted-revision').result.text,input.evidence[1].result.text);
 }
});
