import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
function fixture(){
 const root={id:'root',agent_id:'manager',kind:'project_director',parent_id:null,status:'active',objective:'Deliver the owner-approved software change',management_contract:{}};
 const coder={id:'coder',agent_id:'developer',kind:'worker',parent_id:'root',status:'active',objective:'Implement the approved change',management_contract:{}};
 const reviewer={...coder,id:'reviewer',agent_id:'independent-reviewer',objective:'Independently verify the change'};
 const steps=Array.from({length:112},(_,i)=>({action:i%2?'expectText':'click',selector:'#control-'+i%9,value:'Required state assertion '+i+' '+('Preserve the complete expected state and all invalid actions. ').repeat(2)}));
 const contract={path:'/example',scenarios:[{name:'required-behavior',steps}]};
 const specification={requirements:['All required state assertions','Independent acceptance'],milestones:[{title:'Change',contract:{...contract,scenarios:[{name:'required-behavior',steps:steps.slice(0,66)}]}}],finalContract:contract,
  rules:{scenarios:[{id:'required-behavior',kind:'browser',steps}],schema:{$ref:'#/literal/source',description:'Literal source data'},'escaped/~key':{required:true}}};
 const rejectedSpecification=JSON.stringify(specification,null,1);
 const compose={id:'compose',mission_id:'specification',agent_id:coder.agent_id,role:'compose',status:'queued',instruction:'Compose the specification',dependencies:[],
  result:{rejectedSpecification,specificationCharacters:rejectedSpecification.length,specificationValidationFeedback:'112 total browser steps exceeds 100; final milestone contract also differs',admissionDenied:true,remainingTokens:100199,requestedTokens:105609,diagnostic:{stage:'compose',acceptedIssue:false}}};
 const review={id:'review',mission_id:'specification',agent_id:reviewer.agent_id,role:'review',status:'queued',instruction:'Independently review the specification',dependencies:['compose'],payload:{}};
 return {principalId:root.id,topology:[root,coder,reviewer],scopedNodes:[root,coder,reviewer],project:{id:'project',phase:'specification',objective:root.objective,deadline:'2026-12-05T20:40:54.313368+00:00'},executionTeam:[],
  evidence:[compose,review],bindings:[{assignment_id:compose.id,node_id:coder.id},{assignment_id:review.id,node_id:reviewer.id}],
  statuses:[compose,review].map(j=>({id:j.id,status:j.status,mission_id:j.mission_id,job_key:j.role})),
  exceptions:[{id:'required-exception',origin_id:coder.id,owner_id:root.id,reason:'routine',status:'open',detail:'Preserve exact paid draft and validation failure',created_at:'2026-12-02T21:41:00Z'}],
  plans:[],dependencies:[],scopeGrants:[{node_id:coder.id,paths:['app/example/'],scope_hash:'approved-hash'}],workerContracts:[{id:'paid-contract',worker_id:coder.id,role:'compose',target_assignment:'compose',token_limit:32000,contract:{objective:coder.objective}}],workPackages:[],workPackageAttempts:[],work:[],
  pendingMissions:[{id:'specification',project_id:'project',project_kind:'specification',status:'blocked',objective:root.objective,team:[{id:coder.agent_id},{id:reviewer.agent_id}],
   project_evidence:{source:'Non-redundant retained source '+'x'.repeat(50000),authority:{tokenCeiling:1894000,maximumDollars:300,deadline:'2026-12-05T20:40:54.313368+00:00'}}}]};
}
test('a rejected draft that a failed session left is named when it has no room; its failure and the open review stay',()=>{
 const input=fixture(),old=input.evidence[0];old.status='failed';input.statuses[0].status='failed';
 old.result.rejectedSpecification+=' '.repeat(100000);
 const before=JSON.stringify(input),raw=old.result.rejectedSpecification,text=buildManagementDecisionContext(input,96000),actual=JSON.parse(text);
 assert.ok(buildManagementDecisionContext(input,1000000).length>96000);assert.ok(text.length<=96000);assert.equal(JSON.stringify(input),before);
 const row=id=>actual.evidence.find(e=>e.id===id);
 assert.deepEqual(row('compose').result.rejectedSpecification,{representation:'saved-body-reference',source:{table:'mission_assignments',id:'compose',column:'result',field:'rejectedSpecification'},
  rawSha256:createHash('sha256').update(raw).digest('hex'),rawCharacters:raw.length,opening:raw.slice(0,240)});
 assert.equal(row('compose').result.specificationValidationFeedback,old.result.specificationValidationFeedback);
 assert.deepEqual(actual.evidence.map(e=>[e.id,e.status]),[['compose','failed'],['review','queued']]);
 assert.equal(actual.exceptions.length,1);assert.equal(actual.workerContracts[0].token_limit,32000);
});
test('waiting reviews preserve their job evidence and load full mission source only when same-mission dependencies complete',()=>{
 const input=fixture();input.evidence[0].status='failed';input.statuses[0].status='failed';
 let context=JSON.parse(buildManagementDecisionContext(input,1000000));
 assert.equal(context.pendingWorkerMissions.length,0);
 assert.equal(context.evidence.length,2);
 assert.equal(context.assignmentExecution.find(e=>e.assignmentId==='review').dependenciesCompleted,false);
 input.statuses.push({id:'foreign-compose',mission_id:'foreign',job_key:'compose',status:'completed'});
 assert.equal(JSON.parse(buildManagementDecisionContext(input,1000000)).pendingWorkerMissions.length,0,'other mission completion grants nothing');
 input.evidence[0].status='completed';input.statuses[0].status='completed';
 context=JSON.parse(buildManagementDecisionContext(input,1000000));
 assert.equal(context.pendingWorkerMissions.length,1);
 assert.equal(context.assignmentExecution.find(e=>e.assignmentId==='review').commissioningRequired,true);
});
test('small requests retain the exact raw representation with no projection metadata',()=>{
 const input=fixture();input.pendingMissions[0].project_evidence.source='small';input.evidence[0].result.rejectedSpecification=' { "requirements": ["Keep exact whitespace"] } ';
 const context=JSON.parse(buildManagementDecisionContext(input,96000));
 assert.equal(context.evidence[0].result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 assert.equal(context.savedBodyReferences,undefined);
});
test('retained corrective seed selects only its bounded commissioning operation; changed or attempted results are rejected',()=>{
 const {pendingWorkerCommissioningStage}=modules()('@/lib/projects/organization');
 const input=fixture(),source={...structuredClone(input.evidence[0]),id:'source-compose',mission_id:'source',status:'failed'};
 input.evidence[0].attempts=0;
 const raw=source.result.rejectedSpecification,hash=createHash('sha256').update(raw).digest('hex');
 input.evidence[0].result={rejectedSpecification:raw,specificationValidationFeedback:source.result.specificationValidationFeedback,specificationCharacters:raw.length,sourceCandidateId:source.id,sourceCandidateHash:hash};
 input.evidence.push(source);input.bindings.push({assignment_id:source.id,node_id:'coder'});input.statuses.push({id:source.id,status:source.status,mission_id:source.mission_id,job_key:'compose'});
 input.workerContracts=[];input.pendingMissions[0].status='running';
 input.pendingMissions[0].project_evidence.rejectedSpecificationCheckpoint={sourceJobId:source.id,sourceMissionId:source.mission_id,sourceCallId:'settled-execution',sourceHash:hash,recoveryKey:'a'.repeat(64),independentReviewRequired:true};
 const stage=x=>JSON.parse(JSON.stringify(pendingWorkerCommissioningStage(x.principalId,'specification','specification',x.scopedNodes,x.evidence,x.statuses,x.workerContracts,x.bindings,x.pendingMissions)));
 assert.deepEqual(stage(input),[{assignmentId:'compose',workerId:'coder',role:'compose'}]);
 const negatives=[
  x=>{x.evidence[0].attempts=1;},x=>{delete x.evidence[0].attempts;},
  x=>{x.evidence[0].result.rejectedSpecification+=' ';},x=>{x.evidence[0].result.text='pretend accepted';},
  x=>{x.evidence[0].result.sourceCandidateId='foreign';},x=>{x.evidence[0].result.specificationValidationFeedback='changed';},
  x=>{x.evidence[0].lease='active';},x=>{x.evidence[0].dependencies=['incomplete'];},
  x=>{x.pendingMissions[0].project_evidence.rejectedSpecificationCheckpoint.independentReviewRequired=false;},
  x=>{x.pendingMissions[0].project_evidence.rejectedSpecificationCheckpoint.sourceHash='b'.repeat(64);},
  x=>{x.pendingMissions[0].project_evidence.rejectedSpecificationCheckpoint.sourceMissionId='foreign';},
  x=>{delete x.pendingMissions[0].project_evidence.rejectedSpecificationCheckpoint;},
  x=>{x.pendingMissions[0].status='blocked';},x=>{x.evidence.find(e=>e.id===source.id).status='completed';},
  x=>{x.workerContracts.push({target_assignment:'compose'});},
 ];
 for(const mutate of negatives){const copy=structuredClone(input);mutate(copy);assert.deepEqual(stage(copy),[]);}
});
