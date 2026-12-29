import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const {buildManagementDecisionContext}=modules()('@/lib/projects/management-context');
const {MANAGEMENT_INSTRUCTION,assertManagementCommands}=modules()('@/lib/projects/organization');
const ROOT='c486ade1-2a9c-4cd5-a80b-90c032e4e03e';
const DELIVERY='9b62ae62-a499-490a-a7ac-6e6c5bb1229d';
const MANAGER='a00de7ce-4159-49ac-9628-a070d5dbaffd';
const ANALYST='6c585f55-aed3-43cb-903b-15f5d4fb95a2';
const QA='4e6503c8-7723-49e7-ad30-22f633feb2f8';

const node=(id,parent_id,kind,tools)=>({
 id,parent_id,kind,tools,agent_id:id,status:'active',
 management_level:kind==='worker'?'worker':id===ROOT?'project_director':'manager',
 name:'Existing organizational member '+id,area:'existing',objective:'Preserve the accepted milestone.',
 acceptance:['Verify accepted milestone'],deadline:'2026-11-26T19:45:00Z'
});
const root=node(ROOT,null,'project_director',['manage','development']);
const director=node(DELIVERY,ROOT,'manager',['manage','development','repository_review']);
const manager=node(MANAGER,DELIVERY,'manager',['manage','development','repository_review']);
const analyst=node(ANALYST,MANAGER,'worker',['analysis','repository_review']);
const qa=node(QA,ROOT,'manager',['manage','analysis','repository_review']);
const topology=[root,director,manager,analyst,qa];

function context(principalId){
 const selected=principalId===DELIVERY?[root,director,manager]:[director,manager,analyst];
 return JSON.parse(buildManagementDecisionContext({
  principalId,topology,scopedNodes:selected,
  project:{objective:'Build the originally approved tic-tac-toe milestone.',phase:'research'},
  executionTeam:[],exceptions:[],bindings:[],statuses:[],evidence:[],
  plans:[],dependencies:[],scopeGrants:[],workerContracts:[],
  workPackages:[],workPackageAttempts:[],work:[],decisions:[]
 },48000));
}
test('a lead without direct workers sees none, and work goes only to direct workers',()=>{
 const authority=context(DELIVERY).delegationAuthority;
 assert.deepEqual(authority.directWorkerIds,[]);assert.equal('directManagerIds' in authority,false);
 assert.match(MANAGEMENT_INSTRUCTION,/If directWorkerIds is empty, do NOT issue assign/);
 for(const command of [{action:'assign',nodeId:ANALYST,capability:'repository_review'},{action:'commission_package',workerId:ANALYST,writerId:ANALYST,reviewerId:ANALYST}])
  assert.throws(()=>assertManagementCommands(director,topology,[command]),/immediate reporting authority/);
});
test('direct Delivery Manager receives only its lawful analyst; no delegated development work is invented',()=>{
 const managerContext=context(MANAGER);
 assert.deepEqual(managerContext.delegationAuthority.directWorkerIds.map(x=>x.id),[ANALYST]);
 assert.deepEqual(managerContext.delegationAuthority.directWorkerIds[0].tools,['analysis','repository_review']);
 assertManagementCommands(manager,topology,[{action:'assign',nodeId:ANALYST,capability:'repository_review'}]);
 assert.throws(()=>assertManagementCommands(manager,topology,
  [{action:'assign',nodeId:QA,capability:'repository_review'}]),/immediate reporting authority/);
 assert.equal(topology.filter(n=>n.kind==='worker'&&n.parent_id===DELIVERY).length,0);
});

test('the Project Director reads what its next package still needs, whatever the increment',()=>{
 const {implementationCommissioningDirective}=modules()('@/lib/projects/organization');
 const scope='e'.repeat(64),paths=['app/sum/'],contract={path:'/',scenarios:[{name:'Sum',steps:[{action:'expectText',selector:'#state',value:'5'}]}]};
 const principal={...root,tools:['manage','analysis','development']};
 const project={phase:'development',approved_hash:scope,spec:{milestones:[{contract}],finalContract:contract}};
 const args={principal,topology:[principal],focused:[principal],grants:[{node_id:ROOT,scope_hash:scope,paths}],team:[],project,milestonePackages:[]};
 assert.match(implementationCommissioningDirective(args),/APPOINT WORKERS/);
 const coder=node('coder',ROOT,'worker',['analysis','development']),reviewer=node('reviewer',ROOT,'worker',['analysis']);
 const ready={...args,topology:[principal,coder,reviewer],focused:[principal,coder,reviewer],grants:[...args.grants,{node_id:coder.id,scope_hash:scope,paths}]};
 assert.match(implementationCommissioningDirective(ready),/PACKAGE PREREQUISITES/);
 assert.match(implementationCommissioningDirective({...ready,project:{...project,milestone_index:1,spec:{milestones:[{contract},{contract}],finalContract:contract}}}),/PACKAGE PREREQUISITES/,'a later increment is commissioned the same way');
 assert.match(implementationCommissioningDirective({...ready,grants:args.grants}),/GRANT CODER SCOPE/);
 assert.equal(implementationCommissioningDirective({...ready,milestonePackages:[{id:'existing'}]}),'');
 assert.equal(implementationCommissioningDirective({...args,grants:[]}),'');
});

test('committed package identities exclude every other member; the reviewer has no write or repository authority',()=>{
 const {codingCapacityManagerStage,committedCommissioningPackageRoles,commissioningPackageRoleInstruction,assertCommissioningPackageRoles}=modules()('@/lib/projects/organization');
 const scope='a'.repeat(64),paths=['app/milestone-3-tic-tac-toe/','lib/milestone-3-tic-tac-toe/','tests/milestone-3-tic-tac-toe/'];
 const coderId='08e792df-1046-4282-89dc-83994a8a6b7e',reviewerId='1cf12044-d9ba-4e8b-9ef4-8b7e5aa004a5';
 const coder={...node(coderId,MANAGER,'worker',['development','analysis']),scope_hash:scope,name:'Game Development Specialist v1',area:'tic_tac_toe_implementation',agent_id:'8421786a-0874-4d86-992e-f0f087d8018e'};
 const reviewer={...node(reviewerId,MANAGER,'worker',['analysis']),name:'Project Lead',area:'tic_tac_toe_technical_review',agent_id:'e7d25ada-a761-41bf-8f65-f87056f175fa'};
 const supervisor=node('0e10e20e-e5a9-4443-a636-7c4866a66a5f',MANAGER,'manager',['manage','analysis','repository_review']);
 const after=[...topology,supervisor,coder,reviewer];
 const grants=[{node_id:MANAGER,scope_hash:scope,paths},{node_id:coderId,parent_id:MANAGER,scope_hash:scope,paths}];
 const team=[{id:coder.agent_id,archived:false,config:{development:true}},{id:reviewer.agent_id,archived:false,config:{development:false}}];
 const appointment=n=>({action:'appoint',kind:'worker',name:n.name,area:n.area,tools:n.tools,reuseAgentId:n.agent_id,objective:n.objective,acceptance:n.acceptance});
 const d={node_id:MANAGER,assignment_id:'1e6d47e0-1515-4cd7-997a-47148d6d52f4',decision:[appointment(coder),appointment(reviewer),{action:'ready'}]};
 const statuses=[{id:d.assignment_id,status:'completed'}];
 const stage=codingCapacityManagerStage(manager,after,grants,scope);
 const roles=committedCommissioningPackageRoles(manager,after,team,[d],statuses,grants,scope,stage,0);
 assert.deepEqual(JSON.parse(JSON.stringify(roles)),{workerId:coderId,writerId:coderId,reviewerId,milestoneIndex:0,paths});
 assert.match(commissioningPackageRoleInstruction(roles),new RegExp(reviewerId));
 assert.match(commissioningPackageRoleInstruction(roles),/tasks.review.paths must be \[\]/);
 const valid={action:'commission_package',...roles,tasks:{development:{paths:[paths[0]+'page.tsx']},compose:{paths:[]},review:{paths:[]}}};
 assert.doesNotThrow(()=>assertCommissioningPackageRoles(manager,after,roles,stage,[valid]));
 let rejected=0;
 for(const writerId of [coderId,reviewerId,ANALYST,supervisor.id])for(const proposedReviewerId of [coderId,reviewerId,ANALYST,supervisor.id]){
  if(writerId===coderId&&proposedReviewerId===reviewerId)continue;
  assert.throws(()=>assertCommissioningPackageRoles(manager,after,roles,stage,[{...valid,writerId,reviewerId:proposedReviewerId}]),e=>e.evidence?.code==='commissioning_package_roles');rejected++;
 }
 assert.equal(rejected,15);
 for(const change of [{workerId:ANALYST},{reviewerId:QA},{writerId:QA},{milestoneIndex:1},{milestoneIndex:undefined},{milestoneIndex:-1},{paths:['app/']},
  {tasks:{...valid.tasks,development:{paths:[paths[0]]}}},{tasks:{...valid.tasks,development:{paths:[paths[0]+'../other.ts']}}},{tasks:{...valid.tasks,review:{paths:[paths[0]+'page.tsx']}}}]){
  assert.throws(()=>assertCommissioningPackageRoles(manager,after,roles,stage,[{...valid,...change}]),e=>e.evidence?.code==='commissioning_package_roles');
 }
 assert.throws(()=>committedCommissioningPackageRoles(manager,after,team,[],statuses,grants,scope,stage,0));
 assert.throws(()=>committedCommissioningPackageRoles(manager,after,team,[d],[{id:d.assignment_id,status:'failed'}],grants,scope,stage,0));
 assert.throws(()=>committedCommissioningPackageRoles(manager,after,team.map(a=>({...a,archived:true})),[d],statuses,grants,scope,stage,0));
 assert.throws(()=>committedCommissioningPackageRoles(manager,after.map(n=>n.id===coderId?{...n,tools:['analysis']}:n),team,[d],statuses,grants,scope,stage,0));
});

test('Mission103 role-specific SMART capacity uses persisted context, shared worker sizing, deadline and precise diagnostics',()=>{
 const {smartJsonbChars,commissioningSmartCapacity,commissioningSmartCapacityInstruction,smartPackageCapacityFields}=modules()('@/lib/projects/smart-diagnostics');
 const now=Date.parse('2026-11-24T21:20:00Z'),deadline='2026-11-26T19:45:00Z',coder='08e792df-1046-4282-89dc-83994a8a6b7e',reviewer='1cf12044-d9ba-4e8b-9ef4-8b7e5aa004a5';
 const workers=[{id:coder,agent_id:'coder',parent_id:MANAGER,kind:'worker',status:'active',token_limit:32000,deadline},
  {id:reviewer,agent_id:'reviewer',parent_id:MANAGER,kind:'worker',status:'active',token_limit:16000,deadline}];
 const team=workers.map(n=>({id:n.agent_id,archived:false,config:{maxInputChars:16000}}));
 const roles={workerId:coder,writerId:coder,reviewerId:reviewer};
 const project={deadline,max_cycles:3,spec:{requirements:['3×3 board'],milestones:[{contract:{scenarios:[]}}],finalContract:{scenarios:[]}}};
 const c=commissioningSmartCapacity({id:MANAGER,deadline},project,workers,team,[],roles,now);
 assert.equal(c.workers[0].remainingSizingTokens,32000);assert.equal(c.workers[1].contextChars,16000);
 assert.match(commissioningSmartCapacityInstruction(c,now),/length\(contract::jsonb::text\)/);
 assert.equal(smartJsonbChars({a:'a😀',b:[1,true,null],c:1e-7}),Array.from('{"a": "a😀", "b": [1, true, null], "c": 0.0000001}').length);
 const task=(tokens,est,chars)=>({objective:'Verified scoped role',inventory:[{item:'Approved requirement evidence',contextChars:chars}],estimate:{tokens:est,seconds:600},tokens,maxAssignments:1,deadline});
 const valid={deadline,maxAttempts:1,tasks:{development:task(16000,15000,6000),compose:task(6000,5000,8000),review:task(12000,10000,10000)}};
 assert.equal(smartPackageCapacityFields(valid,c,now).length,0);
 const review=valid.tasks.review;
 const cases=[
  [{inventory:[{item:'Evidence',contextChars:160000}]},'tasks.review.contextChars'],
  [{estimate:{...review.estimate,tokens:12001}},'tasks.review.estimate.tokens*maxAssignments'],
  [{estimate:{...review.estimate,seconds:999999}},'tasks.review.estimate.seconds*maxAssignments'],
  [{deadline:'2026-11-27T19:45:00Z'},'tasks.review.deadline'],
  [{tokens:16001},'worker.'+reviewer+'.totalContractTokens'],
  [{maxAssignments:2},'tasks.review.maxAssignments']
 ];
 for(const [delta,field] of cases){
  const bad={...valid,tasks:{...valid.tasks,review:{...review,...delta}}};
  const original=JSON.stringify(bad);
  assert.ok(smartPackageCapacityFields(bad,c,now).some(f=>f.field===field),field);
  assert.equal(JSON.stringify(bad),original,'No estimate rewriting');
 }
 const aggregate={...valid,tasks:{...valid.tasks,compose:{...valid.tasks.compose,tokens:17000}}};
 assert.ok(smartPackageCapacityFields(aggregate,c,now).some(f=>f.field==='worker.'+coder+'.totalContractTokens'));
 const previous=commissioningSmartCapacity({id:MANAGER,deadline},project,workers,team,[{worker_id:reviewer,token_limit:5000}],roles,now);
 assert.ok(smartPackageCapacityFields(valid,previous,now).some(f=>f.field==='worker.'+reviewer+'.totalContractTokens'));
});

