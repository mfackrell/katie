import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const scopeHash='a'.repeat(64),requestHash='b'.repeat(64);
const rawText=' \n{"commands":[{"action":"commission_package","explanation":"PAID_RAW_BODY_'+Array.from({length:7000},(_,i)=>'Distinct retained management field '+i+'; ').join('')+'"}]}\t ';

function fixture({phase='development'}={}){
 const objective='Implement the approved increment behavior and independently verify the result.';
 const root={id:'director',agent_id:'manager',kind:'project_director',parent_id:null,status:'active',objective,tools:['manage','analysis','development'],management_contract:{objective,acceptance:['Only approved, independently tested work may be delivered.']}};
 const worker={id:'developer',agent_id:'developer-agent',kind:'worker',parent_id:root.id,status:'active',objective,tools:['analysis','development'],management_contract:{acceptance:['Implement the exact approved scope.']}};
 const reviewer={id:'reviewer',agent_id:'reviewer-agent',kind:'worker',parent_id:root.id,status:'active',objective:'Review the exact saved implementation.',tools:['analysis'],management_contract:{acceptance:['Report actual observed failures.']}};
 const response={text:rawText,hash:sha(rawText),callId:'execution-call',requestHash,responseId:'provider-response',requestId:'provider-request',provider:'openai',model:'gpt-5.4',status:'completed',output:[{id:'message',type:'message',content:[{type:'output_text',text:rawText,annotations:[]}]}],usage:{input_tokens:12000,output_tokens:8000,total_tokens:20000}};
 const checkpoint={callId:response.callId,requestHash,response};
 const failure={id:'failed-management',mission_id:'previous-management',agent_id:root.agent_id,role:'work',status:'failed',dependencies:[],instruction:'Commission the approved implementation.',lease:null,lease_until:null,
  payload:{organizationNodeId:root.id,managementModelCheckpoint:checkpoint},detail:'SMART contract omitted the complete exact-file inventory.',
  result:{managementCommandRejection:{code:'invalid_smart_contract',commandIndex:0,path:'contract.inventory',detail:'Every required inventory item and acceptance criterion must remain present.'},diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false},provider:'openai',model:'gpt-5.4'}};
 const finding={id:'actual-review',mission_id:'saved-review',agent_id:reviewer.agent_id,role:'review',status:'completed',dependencies:[],instruction:'Review the accepted implementation.',lease:null,lease_until:null,
  payload:{capability:'analysis'},result:{verdict:'changes_requested',text:'The current increment action fails on the narrow viewport.',findings:[{severity:'high',file:'app/counter/page.tsx',detail:'The displayed counter remains zero after a click.'}],checks:[{id:'increment',passed:false,evidence:'Observed 0; expected 1.'}]}};
 const evidence=[failure,finding];
 const contract={path:'/counter',scenarios:[{name:'Increment once',steps:[{action:'click',selector:'#increment'},{action:'expectText',selector:'#count',value:'1'}]}]};
 const spec={name:'Increment improvement',requirements:['Increment adds exactly one.'],allowedPaths:['app/counter/page.tsx'],milestones:[{title:'Approved improvement',instruction:objective,contract}],finalContract:contract};
 return {principalId:root.id,topology:[root,worker,reviewer],scopedNodes:[root,worker,reviewer],project:{id:'project',objective,phase,approved_hash:scopeHash,approval_hash:scopeHash,active_mission_id:'current-management',milestone_index:0,deadline:'2026-12-05T16:47:00Z',spec},executionTeam:[],
  bindings:evidence.map(e=>({assignment_id:e.id,node_id:e.agent_id===root.agent_id?root.id:reviewer.id,created_at:'2026-12-03T21:00:00Z'})),statuses:evidence.map(e=>({id:e.id,status:e.status,mission_id:e.mission_id,job_key:e.role})),evidence,
  exceptions:[{id:'unresolved-scope',owner_id:root.id,origin_id:worker.id,status:'open',reason:'scope',detail:'No package has yet been accepted under the current approved scope.'}],
  plans:[{node_id:root.id,purpose:objective}],dependencies:[],scopeGrants:[{node_id:root.id,scope_hash:scopeHash,paths:spec.allowedPaths},{node_id:worker.id,parent_id:root.id,scope_hash:scopeHash,paths:spec.allowedPaths}],
  workerContracts:[{id:'current-review-contract',worker_id:reviewer.id,manager_id:root.id,role:'review',target_assignment:finding.id,token_limit:12000,contract:{instruction:finding.instruction,paths:[],tokens:12000}}],workPackages:[],workPackageAttempts:[],work:[],pendingMissions:[]};
}

function addPendingAssessment(input){
 const mission={id:'current-assessment',project_id:input.project.id,project_kind:'assessment',status:'running',deadline:input.project.deadline,objective:'Verify all final acceptance criteria against the saved application.',repository_id:'repository',team:[{id:'developer-agent',config:{research:false}},{id:'reviewer-agent',config:{reviewMode:'always'}}],project_evidence:{verifiedSha:'c'.repeat(40),finalContract:input.project.spec.finalContract,independentReviewRequired:true,priorFindings:input.evidence[1].result}};
 const job={id:'pending-assessment',mission_id:mission.id,agent_id:'reviewer-agent',role:'review',status:'queued',dependencies:[],instruction:'Review the saved final evidence.',lease:null,lease_until:null,payload:{capability:'analysis'},result:null};
 input.evidence.push(job);input.bindings.push({assignment_id:job.id,node_id:'reviewer',created_at:'2026-12-03T22:00:00Z'});input.statuses.push({id:job.id,status:job.status,mission_id:mission.id,job_key:job.role});input.pendingMissions.push(mission);
 return {job,mission};
}

function expectedReference(job){
 const checkpoint=job.payload.managementModelCheckpoint,{hash,responseId,requestId,provider,model,status,usage,text}=checkpoint.response;
 return {representation:'management-response-reference',source:{table:'mission_assignments',id:job.id,column:'payload',field:'managementModelCheckpoint.response'},callId:checkpoint.callId,requestHash:checkpoint.requestHash,response:{hash,responseId,requestId,provider,model,status,usage,rawCharacters:text.length}};
}
const findFailure=context=>context.evidence.find(e=>e.id==='failed-management');

test('paid management checkpoint bodies become exact durable references before the unchanged context bound is applied',()=>{
 const input=fixture(),before=JSON.stringify(input),source=input.evidence[0];
 assert.ok(source.payload.managementModelCheckpoint.response.text.length>96000,'The protected raw response alone exceeds the existing bound');
 const invalid=structuredClone(input);invalid.evidence[0].payload.managementModelCheckpoint.response.hash='0'.repeat(64);
 assert.throws(()=>buildManagementDecisionContext(invalid,96000),/exceeds bounded context/,'The full raw historical response reproduces the context overflow');
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text),failure=findFailure(actual);
 assert.ok(text.length<48000);
 assert.deepEqual(failure.payload.managementModelCheckpoint,expectedReference(source));
 assert.equal(failure.payload.organizationNodeId,source.payload.organizationNodeId);
 assert.equal(failure.detail,source.detail);
 assert.deepEqual(failure.result,source.result,'Command rejection codes, paths and diagnostics remain actual decision evidence');
 assert.deepEqual(actual.evidence.find(e=>e.id==='actual-review').result,input.evidence[1].result,'Current independent code review findings remain intact');
 assert.deepEqual(actual.project.approvedSpecification,input.project.spec);
 assert.equal(actual.project.approved_hash,scopeHash);
 assert.deepEqual(actual.scopeGrants,input.scopeGrants);
 assert.deepEqual(actual.workerContracts,input.workerContracts);
 assert.deepEqual(actual.exceptions,input.exceptions);
 assert.equal(actual.assignmentExecution.find(e=>e.assignmentId===source.id).executionState,'failed');
 assert.equal(actual.assignmentExecution.find(e=>e.assignmentId===source.id).commissioningRequired,false);
 assert.ok(actual.historyReferences.selectedAssignmentIds.includes(source.id));
 assert.ok(!text.includes('PAID_RAW_BODY_'));
 assert.equal(Object.hasOwn(failure.payload.managementModelCheckpoint.response,'text'),false);
 assert.equal(Object.hasOwn(failure.payload.managementModelCheckpoint.response,'output'),false);
 assert.equal(JSON.stringify(input),before,'Projection cannot mutate or erase the retained checkpoint');
});

test('checkpoint projection also fits a nearly full 96k envelope without truncating required exception evidence',()=>{
 const input=fixture(),response=input.evidence[0].payload.managementModelCheckpoint.response;
 response.text='PAID_RAW_BODY_NEAR_BOUNDARY_'+rawText.slice(0,11000);response.hash=sha(response.text);response.output[0].content[0].text=response.text;
 input.exceptions[0].detail=Array.from({length:2100},(_,i)=>'Required unresolved exception observation '+i+'; ').join('').slice(0,81000);
 const before=JSON.stringify(input),unprojected=structuredClone(input);
 unprojected.evidence[0].payload.managementModelCheckpoint.response.hash='0'.repeat(64);
 assert.throws(()=>buildManagementDecisionContext(unprojected,96000),/exceeds bounded context/);
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text);
 assert.ok(text.length>81000&&text.length<96000,'The existing expanded envelope must retain its substantial required evidence');
 assert.deepEqual(actual.exceptions,input.exceptions);
 assert.deepEqual(findFailure(actual).payload.managementModelCheckpoint,expectedReference(input.evidence[0]));
 assert.ok(!text.includes('PAID_RAW_BODY_NEAR_BOUNDARY_'));
 assert.throws(()=>buildManagementDecisionContext(input,48000),/exceeds bounded context/,'The projector must not discard required exception details to fit a smaller bound');
 assert.equal(JSON.stringify(input),before);
});

test('pending worker mission context and commissioning remain complete alongside a projected historical management checkpoint',()=>{
 const input=fixture({phase:'assessment'}),{job,mission}=addPendingAssessment(input),before=JSON.stringify(input);
 const text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text),pending=actual.pendingWorkerMissions[0];
 assert.ok(text.length<48000);
 assert.equal(actual.pendingWorkerMissions.length,1);
 assert.equal(pending.id,mission.id);assert.equal(pending.objective,mission.objective);assert.equal(pending.deadline,mission.deadline);
 assert.deepEqual(pending.projectEvidence,mission.project_evidence);
 assert.equal(pending.measuredSourceChars.projectEvidence,JSON.stringify(mission.project_evidence).length);
 assert.deepEqual(pending.assignmentIds,[job.id]);
 assert.deepEqual(pending.smartContextPolicy.targetAssignmentIds,[job.id]);
 assert.equal(actual.assignmentExecution.find(e=>e.assignmentId===job.id).commissioningRequired,true);
 assert.equal(actual.assignmentExecution.find(e=>e.assignmentId===job.id).dependenciesCompleted,true);
 assert.deepEqual(actual.evidence.find(e=>e.id===job.id).payload,job.payload);
 assert.deepEqual(findFailure(actual).payload.managementModelCheckpoint,expectedReference(input.evidence[0]));
 assert.ok(!text.includes('PAID_RAW_BODY_'),'No raw checkpoint body can leak through pending or assignment projections');
 assert.equal(JSON.stringify(input),before);
});

test('malformed or mismatched checkpoint provenance is preserved in full rather than represented as a verified reference',()=>{
 for(const mutate of [
  cp=>{cp.response.hash='0'.repeat(64);},
  cp=>{cp.response.callId='different-call';},
  cp=>{cp.response.requestHash='c'.repeat(64);},
  cp=>{cp.requestHash='invalid';cp.response.requestHash='invalid';},
  cp=>{cp.response.responseId='';},cp=>{cp.response.requestId='';},
  cp=>{cp.response.provider='';},cp=>{cp.response.model='';},cp=>{cp.response.status='incomplete';},
 ]){
  const input=fixture();mutate(input.evidence[0].payload.managementModelCheckpoint);
  const before=JSON.stringify(input),actual=JSON.parse(buildManagementDecisionContext(input,2000000));
  assert.deepEqual(findFailure(actual).payload.managementModelCheckpoint,input.evidence[0].payload.managementModelCheckpoint);
  assert.deepEqual(findFailure(actual).result,input.evidence[0].result);
  assert.equal(JSON.stringify(input),before);
 }
});

test('unprotected model failure output and current worker findings are not hidden by the protected-checkpoint projection',()=>{
 const input=fixture();input.evidence[0].result.managementResponse={text:'Uncheckpointed failure output must remain visible.',hash:'not-a-protected-receipt',output:[{type:'message',text:'Retain this actual failed output.'}]};
 const before=JSON.stringify(input),actual=JSON.parse(buildManagementDecisionContext(input,96000));
 assert.deepEqual(findFailure(actual).result,input.evidence[0].result);
 assert.deepEqual(actual.evidence.find(e=>e.id==='actual-review').result,input.evidence[1].result);
 assert.deepEqual(findFailure(actual).payload.managementModelCheckpoint,expectedReference(input.evidence[0]));
 assert.equal(JSON.stringify(input),before);
});
