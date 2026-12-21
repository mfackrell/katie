import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
const part=k=>k.replace(/~/g,'~0').replace(/\//g,'~1');
function restore(context){
 const paths=new Set(context.contextReferencePaths??[]),resolving=new Set();
 const target=pointer=>pointer.slice(2).split('/').reduce((v,k)=>{
  const key=k.replace(/~1/g,'/').replace(/~0/g,'~');
  assert.ok(v!=null&&Object.hasOwn(v,key),'missing reference '+pointer);return v[key];
 },context);
 function walk(value,path){
  if(paths.has(path)){
   assert.deepEqual(Object.keys(value),['$ref']);
   assert.ok(!resolving.has(path),'reference cycle');resolving.add(path);
   const result=walk(target(value.$ref),value.$ref);resolving.delete(path);return result;
  }
  if(value&&typeof value==='object'&&Object.hasOwn(value,'$ref'))return structuredClone(value);
  return value&&typeof value==='object'?(Array.isArray(value)?value.map((v,i)=>walk(v,path+'/'+i)):
   Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v,path+'/'+part(k))]))):value;
 }
 const result=walk(context,'#');delete result.contextReferencePaths;delete result.contextReferencePolicy;
 if(result.exceptionFields){
  result.exceptions=result.exceptions.map((row,i,rows)=>{
   const e={};
   row.forEach((value,j)=>{
    if(j===8)Object.assign(e,value);
    else if(j===1||j===2)e[result.exceptionFields[j]]=result.exceptionNodeIds[value];
    else if(j===4&&Array.isArray(value))e.detail=rows[value[0]][4];
    else if(j!==7||value!==null)e[result.exceptionFields[j]]=value;
   });return e;
  });
  delete result.exceptionFields;delete result.exceptionNodeIds;
 }
 return result;
}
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
function semanticOriginal(full){
 const result=structuredClone(full);
 for(const row of result.evidence)if(typeof row.result?.rejectedSpecification==='string')row.result.rejectedSpecification=JSON.parse(row.result.rejectedSpecification);
 return result;
}
function assertProjection(input){
 const before=JSON.stringify(input),full=JSON.parse(buildManagementDecisionContext(input,1000000));
 const compact=buildManagementDecisionContext(input,96000),decoded=restore(JSON.parse(compact));
 assert.ok(JSON.stringify(full).length>96000,'reproduces overflow before JSON-string projection');
 assert.ok(compact.length<=96000,'existing ceiling stays fixed');
 assert.equal(JSON.stringify(input),before,'source objects, contracts and exact raw draft remain unchanged');
 const sources=decoded.decodedSpecificationSources;assert.ok(sources.length>0);
 for(const source of sources){
  const row=input.evidence.find(e=>e.id===source.source.id),raw=row.result.rejectedSpecification;
  assert.deepEqual(source.source,{table:'mission_assignments',id:row.id,column:'result',field:'rejectedSpecification'});
  assert.equal(source.rawSha256,createHash('sha256').update(raw).digest('hex'));
  assert.equal(source.rawCharacters,raw.length);
 }
 delete decoded.decodedSpecificationSources;delete decoded.decodedSpecificationPolicy;
 assert.deepEqual(decoded,semanticOriginal(full),'every parsed field, diagnostic, authority, result and exception survives');
 return {full,decoded,compact};
}
test('rejected specification string no longer defeats exact-value management compaction',()=>{
 const input=fixture(),{compact}=assertProjection(input);
 const decoded=restore(JSON.parse(compact));
 assert.deepEqual(decoded.evidence[0].result.rejectedSpecification.rules.schema,{$ref:'#/literal/source',description:'Literal source data'});
 assert.equal(decoded.evidence[0].result.rejectedSpecification.finalContract.scenarios[0].steps.length,112,'invalid draft is not silently repaired');
 assert.equal(decoded.evidence[0].result.rejectedSpecification.milestones[0].contract.scenarios[0].steps.length,66);
});
test('retained correction child deduplicates the same paid source while preserving the old queued review',()=>{
 const input=fixture(),old=input.evidence[0];old.status='failed';input.statuses[0].status='failed';
 const child={...structuredClone(old),id:'correction-compose',mission_id:'correction',status:'queued'};
 input.evidence.push(child);input.bindings.push({assignment_id:child.id,node_id:'coder'});input.statuses.push({id:child.id,status:child.status,mission_id:child.mission_id,job_key:'compose'});
 input.pendingMissions.push({...structuredClone(input.pendingMissions[0]),id:'correction',status:'running',project_evidence:{...input.pendingMissions[0].project_evidence,rejectedSpecificationRecovery:{sourceAssignmentId:old.id,sourceMissionId:old.mission_id,rawSha256:createHash('sha256').update(old.result.rejectedSpecification).digest('hex')}}});
 const {decoded}=assertProjection(input);
 assert.deepEqual(decoded.evidence.map(e=>[e.id,e.status]),[['compose','failed'],['correction-compose','queued'],['review','queued']]);
 assert.equal(decoded.pendingWorkerMissions.length,1,'old blocked review cannot be commissioned and needs no second full mission source');
 assert.equal(decoded.pendingWorkerMissions[0].id,'correction');
 assert.equal(decoded.exceptions.length,1);
 assert.equal(decoded.workerContracts[0].token_limit,32000);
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
test('malformed or non-object JSON and genuinely excessive unique evidence stay fail-closed',()=>{
 for(const raw of ['{invalid','"literal string"','null','[1,2,3]']){
  const input=fixture();input.evidence[0].result.rejectedSpecification=raw;input.pendingMissions[0].project_evidence.source='unique '+'u'.repeat(100000);
  assert.throws(()=>buildManagementDecisionContext(input,96000),/exceeds bounded context/);
 }
 const input=fixture();input.pendingMissions[0].project_evidence.source='unique '+'u'.repeat(100000);
 assert.throws(()=>buildManagementDecisionContext(input,96000),/exceeds bounded context/);
});
test('small requests retain the exact raw representation with no projection metadata',()=>{
 const input=fixture();input.pendingMissions[0].project_evidence.source='small';input.evidence[0].result.rejectedSpecification=' { "requirements": ["Keep exact whitespace"] } ';
 const context=JSON.parse(buildManagementDecisionContext(input,96000));
 assert.equal(context.evidence[0].result.rejectedSpecification,input.evidence[0].result.rejectedSpecification);
 assert.equal(context.decodedSpecificationSources,undefined);
});
test('duplicate keys, rounded numbers and alternate number spellings remain opaque',()=>{
 for(const corrupt of ['"duplicate":1,"duplicate":2','"number":9007199254740993','"number":-0','"number":1.0']){
  const input=fixture(),raw=input.evidence[0].result.rejectedSpecification;
  input.evidence[0].result.rejectedSpecification='{'+corrupt+','+raw.slice(1);
  assert.throws(()=>buildManagementDecisionContext(input,96000),/exceeds bounded context/,'No field or numeric source token may be silently discarded: '+corrupt);
 }
});
test('decoded drafts and existing positional exception tables reconstruct together without dangling generated pointers',()=>{
 // Sized so that the bounded context needs both the decoded drafts and the
 // exception table. The blocked mission states its workers' saved input limit,
 // which is shorter than the read-only ceiling policy of a running mission.
 const input=fixture();input.pendingMissions[0].project_evidence.source='Non-redundant retained source '+'x'.repeat(45000);
 input.exceptions=Array.from({length:35},(_,i)=>({...input.exceptions[0],id:'required-exception-'+i,
  detail:'Distinct unresolved exception '+i+': preserve the paid source and its validation failure. '+'Required unique evidence '+i+' '.repeat(20)}));
 let result=assertProjection(input);
 assert.ok(JSON.parse(result.compact).exceptionFields,'requires the combined table and exact-reference fallback');
 const policy=JSON.parse(result.compact).contextReferencePolicy;
 input.plans=[{sourcePolicy:policy.slice(policy.indexOf(' When exceptions entries'))}];
 result=assertProjection(input);
 assert.ok(JSON.parse(result.compact).exceptionFields);
 assert.equal(result.decoded.exceptions.length,35);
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
