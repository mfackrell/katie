import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {measuring} from './helpers/start-measure.mjs';
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(){
 const id=randomUUID,projectId=id(),principal=id(),managerId=id(),managerAgent=id(),coderId=id(),reviewerId=id(),coderAgent=id(),reviewerAgent=id(),appointmentId=id();
 const deadline=new Date(Date.now()+72*3600000).toISOString(),scope='a'.repeat(64),paths=['app/approved/','lib/approved/','tests/approved/'];
 const contract={version:1,scenarios:[{name:'Approved behavior',steps:[{action:'navigate',path:'/approved'}]}]};
 const project={id:projectId,objective:'Deliver the approved modification.',profile:'game',phase:'development',team:[coderAgent,reviewerAgent],approved_hash:scope,approval_hash:scope,deadline,max_cycles:8,milestone_index:0,
  spec:{requirements:['Preserve all approved behavior'],milestones:[{title:'Approved milestone',instruction:'Implement the approved change.',contract}],finalContract:contract,game:{rules:{invariants:['Retain approved invariants']}}}};
 const node=(id,agent_id,parent_id,kind,tools)=>({id,project_id:projectId,agent_id,parent_id,kind,management_level:kind,status:'active',name:id,area:kind==='worker'?'implementation':'director',tools,objective:project.objective,acceptance:['Existing approved contract'],deadline,token_limit:800000,scope_hash:null});
 const root=node(principal,managerAgent,null,'project_director',['manage','analysis','development']);
 const coder=node(coderId,coderAgent,principal,'worker',['development','analysis','repository_review']);
 const reviewer={...node(reviewerId,reviewerAgent,principal,'worker',['analysis','repository_review']),area:'independent_qa'};
 const nodes=[root,coder,reviewer],team=[{id:coderAgent,archived:false,config:{development:true,maxInputChars:16000}},{id:reviewerAgent,archived:false,config:{development:false,maxInputChars:16000}}];
 const appointment={id:appointmentId,mission_id:id(),job_key:'plan',role:'work',agent_id:managerAgent,status:'completed',payload:{organizationNodeId:principal},result:{output:'Accepted appointments'},dependencies:[]};
 const job={id:id(),mission_id:managerId,job_key:'plan',role:'work',agent_id:managerAgent,status:'running',attempts:1,lease:id(),lease_until:deadline,payload:{organizationNodeId:principal,deterministicPackageCommissioning:{sourceAssignmentId:id()}},dependencies:[]};
 const claim={job,mission:{id:managerId,project_id:projectId,project_kind:'management',calls:0,project_evidence:{organizationNodeId:principal}}};
 const decisions=[{id:id(),project_id:projectId,node_id:principal,assignment_id:appointmentId,decision:[coder,reviewer].map(n=>({action:'appoint',kind:'worker',name:n.name,area:n.area,tools:n.tools,reuseAgentId:n.agent_id,objective:n.objective,acceptance:n.acceptance}))}];
 const grants=[{node_id:principal,parent_id:null,scope_hash:scope,paths},{node_id:coderId,parent_id:principal,scope_hash:scope,paths}];
 const task=(role,tokens,chars)=>({objective:'Execute the bounded '+role+' role.',deliverable:'Complete verified '+role+' artifact',instruction:'Perform the approved '+role+' workflow.',parentObjective:root.objective,capability:role==='development'?'repository_review':'analysis',acceptance:[{criterion:'Satisfy the original approved behavior',evidence:'Complete same-commit verification'}],inventory:[{item:'Complete actual '+role+' dispatch and required dependency evidence',contextChars:chars}],estimate:{basis:'declared_inventory',tokens,seconds:600,rationale:'Existing complete evidence envelope',uncertainty:'Future artifacts remain subject to actual request admission'},tokens,maxAssignments:1,deadline,paths:role==='development'?[paths[0]+'page.tsx']:[]});
 const command={action:'commission_package',workerId:coderId,writerId:coderId,reviewerId,milestoneIndex:0,objective:'Implement and independently verify the accepted milestone.',deliverables:['Verified artifact'],interfaces:['Existing application'],acceptance:['Same-commit independent acceptance'],dependencies:[],paths,tokens:180000,ceilingMicrousd:9000000,deadline,maxAttempts:2,tasks:{development:task('development',90000,12119),compose:task('compose',18000,34000),review:task('review',22000,50000)}};
 let proof={commands:[command],sourceAssignmentId:job.payload.deterministicPackageCommissioning.sourceAssignmentId,responseHash:'b'.repeat(64),developmentInputChars:12119,sourceStateHash:'c'.repeat(64)};
 const rows={work_projects:[project],project_organization_nodes:nodes,managed_agents:team,project_organization_decisions:decisions,project_organization_scope_grants:grants,
  project_organization_assignments:[{assignment_id:appointment.id,node_id:principal},{assignment_id:job.id,node_id:principal}],mission_assignments:[appointment,job]};
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,ids){selected=selected.filter(r=>ids.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 const calls=[],stats={model:0,context:0};let staff=null,covered=false;
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{
  calls.push({name,args:plain(args)});if(name==='project_provider_mode')return false;if(name==='project_usage_metered')return covered;if(name==='project_org_retained_package_commands')return proof;if(name==='project_org_initial_development_scope')return null;if(name==='project_org_staff')return staff;
  if(name==='project_org_decide'){
   // Like the database: one package for each milestone.
   const milestones=args.p_commands.filter(c=>c.action==='commission_package').map(c=>c.milestoneIndex);
   if(new Set(milestones).size<milestones.length)throw Error('Mission state operation failed: '+JSON.stringify({code:'23505',details:null,hint:null,message:'duplicate key value violates unique constraint "project_work_packages_project_id_milestone_index_key"'}));
   return true;
  }
  throw Error('Unexpected RPC '+name);
 }},'@/lib/projects/management-context':{...modules()('@/lib/projects/management-context'),buildManagementDecisionContext:()=>{stats.context++;return '{}';}}});
 const run=model=>load('@/lib/projects/organization').executeManagementClaim(claim,model??(async()=>{stats.model++;throw Error('Management inference forbidden');}));
 return {project,nodes,team,decisions,grants,rows,claim,command,proof,calls,stats,load,run,setProof:p=>{proof=p;},setStaff:s=>{staff=s;},setCovered:value=>{covered=value;},statuses:[{id:appointmentId,status:'completed'}]};
}

test('ordinary pre-scope appointments bind current coder/writer and independent reviewer through accepted contracts and approved grants',()=>{
 const f=fixture(),org=f.load('@/lib/projects/organization');
 const bind=()=>org.ordinaryCommissioningPackageRoles(f.nodes[0],f.nodes,f.team,f.decisions,f.statuses,f.grants,f.project);
 const value=bind();assert.equal(value.roles.workerId,f.nodes[1].id);assert.equal(value.roles.writerId,f.nodes[1].id);assert.equal(value.roles.reviewerId,f.nodes[2].id);
 assert.ok(f.nodes.every(n=>n.scope_hash===null),'Pre-approval appointment history stays unchanged');
 for(const mutate of [f=>{f.grants[1].scope_hash='d'.repeat(64);},f=>{f.grants[1].parent_id=randomUUID();},f=>{f.statuses[0].status='failed';},f=>{f.decisions.push(structuredClone(f.decisions[0]));},f=>{f.nodes[2].acceptance=['Changed authority'];},f=>{f.nodes[1].objective='Changed objective';},f=>{f.team[1].config.development=true;},f=>{f.project.approval_hash='d'.repeat(64);}]){
  const g=fixture();mutate(g);assert.equal(org.ordinaryCommissioningPackageRoles(g.nodes[0],g.nodes,g.team,g.decisions,g.statuses,g.grants,g.project),null);
 }
 assert.throws(()=>org.committedCommissioningPackageRoles(f.nodes[0],f.nodes,f.team,f.decisions,f.statuses,f.grants,f.project.approved_hash,value.stage,0),'Signed path still requires its original node scope binding');
});

test('ordinary newly created worker appointments execute without reuse IDs and reject identity collisions',async()=>{
 for(const value of [undefined,null]){
  const f=fixture();for(const appointment of f.decisions[0].decision){if(value===undefined)delete appointment.reuseAgentId;else appointment.reuseAgentId=value;}
  f.project.team=[]; // The original roster predates these newly registered workers.
  const before=JSON.stringify(f.rows);await f.run();assert.deepEqual(f.stats,{model:0,context:0});assert.equal(JSON.stringify(f.rows),before);
  assert.deepEqual(f.calls.find(c=>c.name==='project_org_decide').args.p_commands,[f.command]);
 }
 const mutations=[
  f=>{const duplicate={...f.nodes[2],id:randomUUID(),agent_id:randomUUID()};f.nodes.push(duplicate);f.team.push({...f.team[1],id:duplicate.agent_id});f.project.team.push(duplicate.agent_id);},
  f=>{f.decisions.push({...structuredClone(f.decisions[0]),id:randomUUID()});},
  f=>{f.decisions[0].decision[0].reuseAgentId=randomUUID();},
  f=>{f.nodes[2].acceptance=['Unaccepted reviewer authority'];},
  f=>{f.nodes[1].tools=[...f.nodes[1].tools,'research'];},
  f=>{f.team[1].archived=true;},
 ];
 for(const mutate of mutations){
  const f=fixture();for(const appointment of f.decisions[0].decision)delete appointment.reuseAgentId;mutate(f);
  await assert.rejects(f.run());assert.deepEqual(f.stats,{model:0,context:0});assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
 const signed=fixture();for(const appointment of signed.decisions[0].decision)delete appointment.reuseAgentId;
 for(const n of signed.nodes)n.scope_hash=signed.project.approved_hash;
 const org=signed.load('@/lib/projects/organization'),stage=org.codingCapacityManagerStage(signed.nodes[0],signed.nodes,signed.grants,signed.project.approved_hash);
 assert.throws(()=>org.committedCommissioningPackageRoles(signed.nodes[0],signed.nodes,signed.team,signed.decisions,signed.statuses,signed.grants,signed.project.approved_hash,stage,0),'Signed commissioning must still have explicit reuse IDs');
});

test('package SMART preflight separates raw coding16k, existing composition48k and game-review96k without altering declared inventories',()=>{
 const f=fixture(),smart=f.load('@/lib/projects/smart-diagnostics'),before=JSON.stringify(f.command);
 const capacity=(providerControlled=false)=>smart.commissioningSmartCapacity(f.nodes[0],f.project,f.nodes,f.team,[],f.command,providerControlled);
 const ordinary=capacity();assert.deepEqual(plain(ordinary.workers[0].roleContextChars),{development:16000,compose:48000});assert.deepEqual(plain(ordinary.workers[1].roleContextChars),{review:96000});
 assert.deepEqual(plain(smart.smartPackageCapacityFields(f.command,ordinary)),[]);assert.equal(JSON.stringify(f.command),before);
 const signed=capacity(true);assert.ok(smart.smartPackageCapacityFields(f.command,signed).some(e=>e.field==='tasks.compose.contextChars'));assert.ok(smart.smartPackageCapacityFields(f.command,signed).some(e=>e.field==='tasks.review.contextChars'));
 f.command.tasks.development.inventory[0].contextChars=16000;
 assert.ok(smart.smartPackageCapacityFields(f.command,ordinary).some(e=>e.field==='tasks.development.contextChars'),'Coder cannot borrow its composition envelope');
 f.command.tasks.development.inventory[0].contextChars=12119;f.command.tasks.development.maxAssignments=2;
 assert.ok(smart.smartPackageCapacityFields(f.command,ordinary).some(e=>e.field==='tasks.development.estimate.tokens*maxAssignments'));
 f.project.profile='software';assert.equal(capacity().workers[1].roleContextChars.review,48000,'Spec property alone does not enable game review');
});

test('retained native package proposal executes through existing command admission with zero inference, no management prompt and no history changes',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows),commandBefore=JSON.stringify(f.command);await f.run();
 assert.deepEqual(f.stats,{model:0,context:0});assert.equal(JSON.stringify(f.rows),before);assert.equal(JSON.stringify(f.command),commandBefore);
 assert.deepEqual(f.calls.find(c=>c.name==='project_org_retained_package_commands').args,{p_job:f.claim.job.id,p_lease:f.claim.job.lease});
 assert.deepEqual(f.calls.find(c=>c.name==='project_org_decide').args.p_commands,[f.command]);
 assert.equal(f.calls.filter(c=>c.name==='project_org_decide').length,1);
});

test('changed retained proof, role independence, contract capacity, scope or accepted worker authority fails without inference',async()=>{
 for(const mutate of [f=>f.setProof(null),f=>{f.claim.job.payload.deterministicPackageCommissioning=null;f.setProof(null);},f=>{f.claim.job.payload.deterministicPackageCommissioning=false;f.setProof(null);},f=>{f.proof.sourceStateHash='bad';},f=>{f.proof.commands=[];},f=>{f.command.writerId=f.command.reviewerId;},f=>{f.command.tasks.development.maxAssignments=2;},f=>{f.command.tasks.compose.inventory[0].contextChars=48000;},f=>{f.command.paths=['app/elsewhere/'];},f=>{f.nodes[1].objective='Changed authority';},f=>{f.rows.project_work_packages=[{id:randomUUID(),project_id:f.project.id,manager_id:f.nodes[0].id,milestone_index:0,scope_hash:f.project.approved_hash}];}]){
  const f=fixture();mutate(f);await assert.rejects(f.run());assert.deepEqual(f.stats,{model:0,context:0});assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
});

test('the workers that carry a covered project now come before the pair that was accepted earlier',async()=>{
 const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;f.setCovered(true);
 const [,coder,earlier]=f.nodes,next={...earlier,id:randomUUID(),agent_id:randomUUID()};
 earlier.deadline=new Date(Date.now()-3600000).toISOString();
 f.nodes.push(next);f.team.push({...f.team[1],id:next.agent_id});f.setStaff([{developer_id:coder.id,reviewer_id:next.id,researcher_id:next.id}]);
 f.command.reviewerId=next.id;
 await f.run(async(_claim,instruction)=>{
  assert.ok(instruction.includes('"reviewerId":"'+next.id+'"'));assert.equal(instruction.includes('"reviewerId":"'+earlier.id+'"'),false);
  return {text:JSON.stringify([f.command])};
 });
 assert.equal(f.calls.find(c=>c.name==='project_org_decide').args.p_commands[0].reviewerId,next.id);
 // Another worker that could review is not the one that carries it now.
 const over=earlier.deadline;earlier.deadline=next.deadline;f.command.reviewerId=earlier.id;f.calls.length=0;
 await assert.rejects(f.run(async()=>({text:JSON.stringify([f.command])})),error=>error.evidence.code==='commissioning_package_roles');
 assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);earlier.deadline=over;f.command.reviewerId=next.id;
 f.setCovered(false);const asked=()=>f.calls.filter(c=>c.name==='project_org_staff').length,before=asked();
 await assert.rejects(f.run(async()=>assert.fail('the pair of the appointments has no time left')),/No available committed worker sizing capacity/);
 assert.equal(asked(),before,'another project keeps the pair of its appointments');
 f.setCovered(true);f.setStaff(null);await assert.rejects(f.run(async()=>assert.fail('nobody else carries it')),/No available committed worker sizing capacity/);
});

test('ordinary future management receives exact accepted role binding and per-role capacity before inference',async()=>{
 const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;
 await f.run(async(_claim,instruction)=>{
  assert.ok(instruction.includes('"writerId":"'+f.nodes[1].id+'"'));assert.ok(instruction.includes('"reviewerId":"'+f.nodes[2].id+'"'));
  assert.ok(instruction.includes('"development":16000,"compose":48000'));assert.ok(instruction.includes('"review":96000'));
  assert.ok(instruction.includes('preserve package tokens and ceilingMicrousd'));return {text:JSON.stringify([f.command])};
 });
 assert.equal(f.calls.some(c=>c.name==='project_org_retained_package_commands'),false);
});

test('a package whose coding start does not fit is refused before the decision is saved, and an unknown size refuses nothing',async()=>{
 const sizes=[['a start that fits',{},null],['a start over its limit',{agentLimit:1500},/^Start capacity exceeded: development\.objective [\d,]+ of 1,500 characters /],['an unknown size',null,null]];
 for(const [name,limits,refusal] of sizes){
  const f=fixture(),calls=[],client=f.load('@/lib/data/supabase/admin').getSupabaseAdminClient(),warn=console.warn;f.project.organization_version=1;
  if(limits)client.rpc=measuring({},f.project,{...limits,calls}).rpc;
  let error=null;console.warn=()=>{};try{await f.run();}catch(caught){error=caught;}finally{console.warn=warn;}
  const saved=f.calls.filter(c=>c.name==='project_org_decide');
  assert.deepEqual(calls.map(c=>[c.p_project,c.p_kind,c.p_command]),limits?[[f.project.id,'development',f.command]]:[],name);
  if(!refusal){assert.equal(error,null,name);assert.deepEqual(saved.map(c=>c.args.p_commands),[[f.command]],name);continue;}
  assert.match(error.message,refusal);assert.deepEqual([error.name,error.evidence.code,error.evidence.position],['ManagementCommandRejection','smart_contract_capacity',1]);
  assert.match(error.evidence.proposalHash,/^[a-f0-9]{64}$/);assert.deepEqual(saved,[],'a refused decision saves none of its commands');
 }
});

test('the workers that carry the project are offered only to its Project Director, and only for the whole approved plan',async()=>{
 const {staffedPackageRoles}=modules()('@/lib/projects/organization'),grant=(node_id,paths,scope_hash='approved')=>({node_id,paths,scope_hash});
 const given=()=>({principal:{id:'root',kind:'project_director'},nodes:['dev','qa'].map(id=>({id,parent_id:'root',kind:'worker'})),
  grants:[grant('root',['app/','lib/']),grant('dev',['app/'])],
  project:{phase:'development',milestone_index:0,approved_hash:'approved',approval_hash:'approved',spec:{milestones:[{}]}}});
 let asked=0;const read=g=>staffedPackageRoles(g.principal,g.nodes,g.grants,g.project,async()=>{asked++;return [{developer_id:'dev',reviewer_id:'qa',researcher_id:'qa'}];});
 assert.deepEqual(plain((await read(given())).roles),{workerId:'dev',writerId:'dev',reviewerId:'qa',milestoneIndex:0,paths:['app/']},'the files are those of the developer');
 for(const [name,change] of [
  ['nobody holds files yet',g=>{g.grants.pop();}],
  ['the files belong to an earlier scope',g=>{for(const held of g.grants)held.scope_hash='earlier';}],
  ['a plan in several milestones',g=>{g.project.spec.milestones.push({});}],
  ['a Functional Director',g=>{g.principal.kind='manager';}],
  ['a later increment',g=>{g.project.milestone_index=1;}],
  ['a scope that is not approved',g=>{g.project.approval_hash='other';}],
 ]){const g=given();asked=0;change(g);assert.equal(await read(g),null,name);assert.equal(asked,0,name+': the staff is not read');}
 const elsewhere=given();elsewhere.grants[1]=grant('dev',[]);elsewhere.grants.push(grant('qa',['app/']));
 assert.equal(await read(elsewhere),null,'the developer itself holds no files');
});

test('only the Director of a covered project reads what the application does in it',async()=>{
 for(const covered of [true,false]){
  const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;f.setCovered(covered);
  await f.run(async(_claim,instruction)=>{
   assert.equal(instruction.includes('WHAT THE APPLICATION DOES IN THIS PROJECT'),covered);
   // Where the exact roles are named, the package is the decision of this session.
   assert.equal(instruction.includes('YOUR DECISION NOW IS THIS PACKAGE: send one commission_package; only ready may stand beside it.'),covered);
   assert.equal(instruction.includes('No new appointment, scope grant or coding dispatch.'),!covered);
   return {text:JSON.stringify([f.command])};
  });
 }
});

test('two packages in one decision are refused in one sentence, and a file that is named twice is one',async()=>{
 const decide=async(covered,change)=>{
  const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;f.setCovered(covered);
  const commands=change(f.command);let refusal=null;
  await f.run(async()=>({text:JSON.stringify(commands)})).catch(error=>{refusal=error;});
  return {refusal,saved:f.calls.find(c=>c.name==='project_org_decide')?.args.p_commands};
 };
 const twice=c=>[c,{...c,objective:'Implement the second half.'}],doubled=c=>{c.tasks.development.paths.push(c.tasks.development.paths[0]);return [c];};
 const two=await decide(true,twice);
 assert.match(two.refusal.message,/^One package covers a whole milestone, and this decision orders a second one\. Send one commission_package; a package that exists changes only with evaluate_package and repair_package$/);
 assert.deepEqual([two.refusal.evidence.code,two.refusal.evidence.position,two.refusal.evidence.action],['commissioning_package_roles',2,'commission_package']);
 assert.match(two.refusal.evidence.proposalHash,/^[a-f0-9]{64}$/);
 assert.match((await decide(false,twice)).refusal.message,/duplicate key value/,'another project reads the answer of the database, as before');
 const once=await decide(true,doubled);
 assert.equal(once.refusal,null);assert.equal(new Set(once.saved[0].tasks.development.paths).size,once.saved[0].tasks.development.paths.length);
 assert.match((await decide(false,doubled)).refusal.message,/must be exact files/);
});

test('the lead of a covered project is told which fields its package lacks, before its roles are judged',async()=>{
 for(const [name,change,fields] of [
  ['a list that is left out',c=>{delete c.dependencies;},['dependencies']],
  ['one text instead of a list',c=>{c.deliverables='Verified artifact';},['deliverables']],
  ['criteria that are no texts',c=>{c.acceptance=[{criterion:'It works',evidence:'Test'}];},['acceptance']],
  ['no files and no objective',c=>{delete c.paths;delete c.objective;},['objective','paths']],
  ['contracts as a list',c=>{c.tasks=Object.values(c.tasks);},['tasks.development.contract','tasks.compose.contract','tasks.review.contract']],
 ]){
  const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;f.setCovered(true);change(f.command);
  await assert.rejects(f.run(async()=>({text:JSON.stringify([f.command])})),error=>{assert.deepEqual(plain(error.evidence.smartFields),fields,name);return true;});
  assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false,name);
 }
 // A project that is not covered reads what it read before: its roles first, and what the package itself lacks from the database.
 const f=fixture();delete f.claim.job.payload.deterministicPackageCommissioning;delete f.command.dependencies;
 await f.run(async()=>({text:JSON.stringify([f.command])}));assert.ok(f.calls.some(c=>c.name==='project_org_decide'));
 f.command.tasks=Object.values(f.command.tasks);
 await assert.rejects(f.run(async()=>({text:JSON.stringify([f.command])})),/review paths must be empty/);
});
