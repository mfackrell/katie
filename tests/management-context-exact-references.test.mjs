import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
const pointerPart=k=>k.replace(/~/g,'~0').replace(/\//g,'~1');
function restore(context){
 const generated=new Set(context.contextReferencePaths??[]),visited=new Set(),resolving=new Set();
 function target(pointer){return pointer.slice(2).split('/').reduce((value,key)=>{
  const decoded=key.replace(/~1/g,'/').replace(/~0/g,'~');
  assert.ok(value!=null&&Object.hasOwn(value,decoded),'no dangling target '+pointer);return value[decoded];
 },context);}
 function walk(value,path){
  if(generated.has(path)){
   assert.deepEqual(Object.keys(value),['$ref']);
   assert.ok(visited.has(value.$ref),'reference target precedes location: '+path);
   assert.ok(!resolving.has(path),'reference cycle');resolving.add(path);
   const resolved=walk(target(value.$ref),value.$ref);
   const result=resolved;
   resolving.delete(path);visited.add(path);return result;
  }
  // Source JSON-schema/literal $ref values are data, including their children.
  if(value&&typeof value==='object'&&Object.hasOwn(value,'$ref')){visited.add(path);return structuredClone(value);}
  const result=value&&typeof value==='object'
   ?Array.isArray(value)?value.map((v,i)=>walk(v,path+'/'+i))
    :Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v,path+'/'+pointerPart(k))])):value;
  visited.add(path);return result;
 }
 const result=walk(context,'#');delete result.contextReferencePaths;delete result.contextReferencePolicy;return result;
}
function fixture(){
 const objective='Preserve the complete approved software objective and independently verified source. '.repeat(12);
 const root={id:'root',agent_id:'manager-agent',kind:'project_director',parent_id:null,status:'active',objective,acceptance:[objective],tools:['manage','analysis'],management_contract:{}};
 const worker={id:'worker',agent_id:'worker-agent',kind:'worker',parent_id:'root',status:'active',objective,acceptance:['Test against full source evidence'],management_contract:{objectives:[objective],acceptance:['Test against full source evidence']}};
 const reviewer={...worker,id:'reviewer',agent_id:'reviewer-agent'};
 const instructions=Array.from({length:3},(_,i)=>'Distinct research '+i+': '+'Inspect the exact supplied requirements and preserve source provenance. '.repeat(15));
 const output={assignments:instructions.map((instruction,i)=>({key:'work-'+i,agentId:worker.agent_id,instruction})),deliverable:'Compose complete verified findings with source provenance. '.repeat(12)};
 const evidence=[{id:'plan',mission_id:'research',agent_id:worker.agent_id,role:'plan',status:'completed',instruction:'Plan the bounded research',result:{text:JSON.stringify(output),output}},
  ...instructions.map((instruction,i)=>({id:'work-'+i,mission_id:'research',agent_id:worker.agent_id,role:'work',status:'queued',instruction,payload:{capability:'analysis'}})),
  {id:'compose',mission_id:'research',agent_id:worker.agent_id,role:'compose',status:'queued',instruction:output.deliverable,payload:{}}];
 const contract={objective:'One separately authorized task',instruction:instructions[0],parentObjective:objective,acceptance:[{criterion:'Preserve actual source',evidence:'Full native result'}],paths:[],tokens:8000};
 const repeatedChecks=Array.from({length:6},(_,i)=>({criterion:'Distinct acceptance '+i,evidence:'Independent check from the retained source. '.repeat(6)}));
 const projectEvidence={source:'Unique full source: '+'x'.repeat(25000),history:[{id:'prior-a',checks:repeatedChecks},{id:'prior-b',checks:structuredClone(repeatedChecks)}],schema:{$ref:'#/literal/schema',description:'Source text with a literal schema reference'},'escaped/~key':{checks:repeatedChecks}};
 return {principalId:root.id,topology:[root,worker,reviewer],scopedNodes:[root,worker,reviewer],project:{id:'project',objective,phase:'research'},executionTeam:[],exceptions:[],
  bindings:evidence.map(e=>({assignment_id:e.id,node_id:worker.id})),statuses:evidence.map(e=>({id:e.id,status:e.status})),evidence,
  plans:[],dependencies:[],scopeGrants:[],workerContracts:[{id:'plan-contract',worker_id:worker.id,manager_id:root.id,role:'plan',target_assignment:'plan',contract}],
  workPackages:[],workPackageAttempts:[],work:[],pendingMissions:[{id:'research',project_id:'project',project_kind:'research',objective:'Research the requested modification',team:[{id:worker.agent_id},{id:reviewer.agent_id}],project_evidence:projectEvidence}]};
}
function verify(x){
 const original=JSON.parse(buildManagementDecisionContext(x,1000000)),text=buildManagementDecisionContext(x),compact=JSON.parse(text);
 assert.ok(text.length<=48000);
 if(JSON.stringify(original).length>48000)assert.ok(compact.contextReferencePaths.length>0);
 assert.equal(compact.principal.objective,x.scopedNodes[0].objective);
 assert.deepEqual(restore(compact),original);
 return {original,compact,text};
}

test('large repeated lifecycle evidence round-trips with backward, explicit references and opaque source $ref',()=>{
 const x=fixture(),{original,compact}=verify(x);
 assert.deepEqual(restore(compact).pendingWorkerMissions[0].projectEvidence,original.pendingWorkerMissions[0].projectEvidence);
 assert.equal(restore(compact).evidence.find(e=>e.id==='plan').result.text,x.evidence[0].result.text);
 assert.ok(!compact.contextReferencePaths.some(p=>p.includes('/schema')));
});

test('progression retains each active target contract and archives only unselected terminal target history',()=>{
 const x=fixture();
 for(let wave=0;wave<3;wave++){
  const job=x.evidence.find(e=>e.id==='work-'+wave);
  x.workerContracts.push({...x.workerContracts[0],id:'work-contract-'+wave,role:'work',target_assignment:job.id,contract:{...x.workerContracts[0].contract,instruction:job.instruction}});
  const restored=restore(verify(x).compact);
  assert.equal(restored.workerContracts.length,wave+2,'Every simultaneously queued same-worker/same-role target remains visible');
  assert.deepEqual(restored.workerContracts.map(c=>c.target_assignment).sort(),['plan',...Array.from({length:wave+1},(_,i)=>'work-'+i)].sort());
 }
 x.workerContracts.push({...x.workerContracts[0],id:'compose-contract',role:'compose',target_assignment:'compose'});
 for(let wave=0;wave<3;wave++){
  const job=x.evidence.find(e=>e.id==='work-'+wave);
  job.status='completed';job.result={text:'Actual bounded finding '+wave,source:x.pendingMissions[0].project_evidence.history[wave%2]};
  x.statuses.find(s=>s.id===job.id).status='completed';
  const restored=restore(verify(x).compact),selected=new Set(restored.historyReferences.selectedAssignmentIds);
  assert.deepEqual(restored.workerContracts.map(c=>c.id).sort(),x.workerContracts.filter(c=>selected.has(c.target_assignment)).map(c=>c.id).sort());
  assert.equal(restored.historyReferences.archivedWorkerContracts,x.workerContracts.length-restored.workerContracts.length);
  assert.equal(restored.evidence.find(e=>e.id===job.id)?.result.text,job.result.text);
 }
});

test('duplicate parents cannot remove a generated target; escaped pointer keys and literal reference objects survive',()=>{
 const x=fixture(),source=x.pendingMissions[0].project_evidence;
 const nested={values:['An exact source value. '.repeat(40)]};
 source['first/~']=nested;source.second=structuredClone(nested);source.third=nested.values[0];
 source.literal={$ref:'#/first~1~0/values/0',other:{value:'Opaque schema content'}};
 const {compact,original}=verify(x);assert.deepEqual(restore(compact),original);
 assert.ok(compact.contextReferencePaths.some(path=>path.startsWith('#/pendingWorkerMissions/0/projectEvidence/')));
});

test('the source a pending worker reads itself is named when it has no room; authority and source are unchanged',()=>{
 const x=fixture();x.pendingMissions[0].project_evidence.source='Unique retained source '+'z'.repeat(96000);
 const before=JSON.stringify(x),mission=JSON.parse(buildManagementDecisionContext(x,96000)).pendingWorkerMissions[0];assert.equal(JSON.stringify(x),before);
 assert.deepEqual(mission.projectEvidence.source.source,{table:'agent_missions',id:mission.id,column:'project_evidence',field:'source'});
 assert.equal(mission.projectEvidence.source.rawCharacters,x.pendingMissions[0].project_evidence.source.length);
 assert.ok(mission.measuredSourceChars.projectEvidence>96000,'the manager still sizes the order by the complete source');
});

test('existing first-tier references identify only generated locations alongside literal schema $ref data',()=>{
 const x=fixture();x.pendingMissions[0].project_evidence.source='s'.repeat(20000);
 x.evidence.find(e=>e.id==='plan').result.output={...x.evidence.find(e=>e.id==='plan').result.output,other:'distinct'};
 const original=JSON.parse(buildManagementDecisionContext(x,1000000));
 // Admit the existing specific compaction tier, above the expanded envelope in
 // this synthetic sizing check; literal source references must stay opaque.
 const text=buildManagementDecisionContext(x,JSON.stringify(original).length-500),compact=JSON.parse(text);
 assert.ok(compact.contextReferencePaths.length>0);
 assert.deepEqual(restore(compact),original);
 assert.deepEqual(restore(compact).pendingWorkerMissions[0].projectEvidence.schema,x.pendingMissions[0].project_evidence.schema);
});

test('approved final-contract alias and literal source refs preserve the exact original contract',()=>{
 const x=fixture(),contract={path:'/application',schema:{$ref:'#/literal/schema'},scenarios:[{name:'Verify source',steps:[{action:'expectText',value:'Retained acceptance '.repeat(70)}]}]};
 x.project.milestone_index=0;x.project.spec={requirements:['Approved requirement'],milestones:[{contract}],finalContract:contract};
 const baseline=JSON.parse(buildManagementDecisionContext(x,1000000));
 assert.deepEqual(baseline.project.approvedContract.finalContract,{$ref:'#/project/approvedContract/currentMilestone/contract'});
 baseline.project.approvedContract.finalContract=structuredClone(baseline.project.approvedContract.currentMilestone.contract);
 const compact=JSON.parse(buildManagementDecisionContext(x));assert.ok(compact.contextReferencePaths.length>0);
 assert.deepEqual(restore(compact),baseline);assert.deepEqual(restore(compact).project.approvedContract.finalContract,contract);
});

test('only bound project-management evidence uses the existing 96k envelope; worker/task limits remain unchanged',()=>{
 const budget=modules()('@/lib/missions/request-budget');
 const claim={mission:{project_id:'project',project_kind:'management',project_evidence:{organizationNodeId:'manager'}},job:{role:'work',payload:{organizationNodeId:'manager'}}};
 assert.equal(budget.missionInputLimit(claim),budget.PROJECT_MANAGEMENT_INPUT_LIMIT);
 assert.equal(budget.PROJECT_MANAGEMENT_INPUT_LIMIT,96000);assert.equal(budget.DEFAULT_MISSION_INPUT_LIMIT,48000);
 for(const invalid of [
  {...claim,mission:{...claim.mission,project_id:null}},
  {...claim,mission:{...claim.mission,project_kind:'research'}},
  {...claim,mission:{...claim.mission,project_evidence:{}}},
  {...claim,mission:{...claim.mission,project_evidence:{organizationNodeId:'foreign'}}},
  {...claim,job:{role:'plan',payload:{organizationNodeId:'manager'}}},
  {...claim,job:{role:'work',payload:{}}},
  {...claim,job:{role:'work',payload:{organizationNodeId:''}}},
 ])assert.equal(budget.missionInputLimit(invalid),48000);
 assert.equal(budget.fitsMissionEnvelope('i'.repeat(48001),'evidence',96000),false);
 assert.equal(budget.fitsMissionEnvelope('instruction','e'.repeat(96001),96000),false);
 const x=fixture();
 const original=buildManagementDecisionContext(x,1000000),compact=buildManagementDecisionContext(x,96000);
 assert.ok(compact.length<original.length,'Larger authorized evidence window still removes exact duplicate values above48k');
 assert.deepEqual(restore(JSON.parse(compact)),JSON.parse(original));
 x.pendingMissions[0].project_evidence.source='Unique source '+'x'.repeat(60000);
 const expanded=buildManagementDecisionContext(x,96000);
 assert.ok(expanded.length>48000&&expanded.length<=96000);
 assert.deepEqual(restore(JSON.parse(expanded)),JSON.parse(buildManagementDecisionContext(x,1000000)));
});

test('signed continuation management retains 48k while the existing package exception retains 96k',()=>{
 const {missionInputLimit}=modules()('@/lib/missions/request-budget');
 const claim={mission:{project_id:'project',project_kind:'management',project_evidence:{organizationNodeId:'manager'}},job:{role:'work',payload:{organizationNodeId:'manager'}}};
 assert.equal(missionInputLimit(claim),96000);
 claim.mission.project_evidence.providerContinuationWindow=null;assert.equal(missionInputLimit(claim),96000);
 claim.mission.project_evidence.providerContinuationWindow='saved-signed-window';assert.equal(missionInputLimit(claim),48000);
 claim.mission.project_evidence.packageExecutionAuthorizationId='saved-package-authorization';assert.equal(missionInputLimit(claim),96000);
 claim.mission.project_kind='research';assert.equal(missionInputLimit(claim),48000);
});
