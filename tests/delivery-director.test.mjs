import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const load=modules();
const {deliveryEvidenceIds,deliveryDirectorStage,deliveryDirectorCommands,assertManagementEvidenceCommands}=load('@/lib/projects/organization');
const {selectManagementEvidenceIds}=load('@/lib/projects/management-context');
const {smartContractFields}=load('@/lib/projects/smart-diagnostics');
const deadline='2028-03-05T00:00:00.000Z',head='a'.repeat(40),base='b'.repeat(40);
function fixture(){
 const finalContract={path:'/game',scenarios:[{name:'gameplay',steps:[]}]};
 const project={id:'project',objective:'Deliver the game',phase:'development',profile:'game',milestone_index:0,deadline,
  approved_hash:'scope',approval_hash:'scope',spec:{milestones:[{contract:finalContract}],finalContract}};
 const principal={id:'root',agent_id:'director',kind:'project_director',status:'active',objective:project.objective,deadline};
 const worker={parent_id:'root',kind:'worker',status:'active',deadline};
 const nodes=[principal,{...worker,id:'coder',agent_id:'alice',tools:['analysis','development']},
  {...worker,id:'qa',agent_id:'bob',tools:['analysis']}];
 const pkg={id:'pkg',project_id:'project',manager_id:'root',worker_id:'coder',writer_id:'coder',reviewer_id:'qa',
  contract:{milestone:{contract:finalContract},acceptance:['Game works','Keyboard input works']},scope_hash:'scope',
  milestone_index:0,status:'review',deadline,token_limit:150000,ceiling_microusd:1000000};
 const acceptance={passed:true,projectId:'project',headSha:head,checks:[{name:'gameplay',passed:true}]};
 const verification={draft:true,observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,projectAcceptance:acceptance,
  packageDelta:{baseSha:base,headSha:head,changedFiles:[{path:'app/game/page.tsx'}]}};
 const receipt={outcome:'READY',tested_head_sha:head,reviewed_head_sha:head,checks:{build:'success'},projectAcceptance:acceptance};
 const dev={id:'a',job_key:'implement',role:'development',status:'completed',agent_id:'alice',mission_id:'mission',
  payload:{development_input:'must not reach model'},result:{verification,external:{receipt,internal:'must not reach model'}}};
 const compose={id:'z',job_key:'compose',role:'compose',status:'completed',agent_id:'alice',mission_id:'mission',
  dependencies:['implement'],result:{text:'Evidence from implementation'}};
 const review={id:'q',job_key:'review',role:'review',status:'completed',agent_id:'bob',mission_id:'mission',
  dependencies:['compose'],result:{verdict:'pass',checks:[{passed:true,evidence:'Independent check'}]}};
 const jobs=[dev,compose,review],bindings=jobs.map(j=>({assignment_id:j.id,node_id:j.agent_id==='alice'?'coder':'qa',created_at:deadline}));
 return {project,principalId:'root',previousMissionId:'mission',nodes,packages:[pkg],jobs,bindings,grants:[],workerContracts:[],work:[],
  attempts:[{attempt:1,package_id:'pkg',mission_id:'mission',base_sha:base}],
  missions:[{id:'mission',project_kind:'development',project_id:'project',status:'completed'}],
  exceptions:Array.from({length:26},(_,i)=>({id:'exception-'+i,reason:'routine',owner_id:'root',status:'open',detail:'Review was blocked'}))};
}
const stage=data=>deliveryDirectorStage(data,96000);
// The independent review returned the report of a running attempt: its two saved jobs wait for a contract.
function returnReport(data){
 data.missions[0].status=data.packages[0].status='running';
 data.jobs[2].result={verdict:'changes_requested',findings:['Explain keyboard checks']};
 const queued={status:'queued',mission_id:'mission',attempts:0};
 data.jobs.push({...queued,id:'r',job_key:'revision',role:'revise',agent_id:'alice',instruction:'Resolve findings',dependencies:['review']},
  {...queued,id:'t',job_key:'review_again',role:'review',agent_id:'bob',instruction:'Review again',dependencies:['revision']});
 data.bindings.push({assignment_id:'r',node_id:'coder'},{assignment_id:'t',node_id:'qa'});
 return data;
}
test('simultaneous compose and implementation preserve original evidence only on the active attempt',()=>{
 const data=fixture();
 const selected=selectManagementEvidenceIds(data.bindings,data.jobs,['root','coder','qa']);
 assert.deepEqual(selected,['a','q'],'the lead judges the coded work, whichever of the two stands first');
 const ids=deliveryEvidenceIds(selected,[...data.jobs,{...data.jobs[0],id:'old',mission_id:'prior'}],'mission');
 assert.deepEqual(ids,['a','q','z']);
 assert.deepEqual(deliveryEvidenceIds(selected,data.jobs,null),selected);
 const context=stage(data).input;
 assert.match(context,/Independent check/);
 assert.match(context,/Evidence from implementation/);
 assert.match(context,/testedHeadSha/);
 assert.doesNotMatch(context,/must not reach model/);
 assert.throws(()=>deliveryDirectorStage(data,context.length-1),/input limit/);
});
test('two fresh pages of 13 individual decisions precede a separate package verdict',()=>{
 const data=fixture(),seen=new Set();
 const verdict={action:'evaluate_package',packageId:'pkg',assignmentId:'a',accepted:true,checks:data.packages[0].contract.acceptance.map(
  criterion=>({criterion,passed:true,assignmentId:'a',evaluation:'Supported by exact-head proof'}))};
 for(let turn=0;turn<2;turn++){
  const current=stage(data);
  assert.equal(current.phase,'resolution');
  assert.equal(current.page.length,13);
  assert.throws(()=>deliveryDirectorCommands(current,[verdict]),/supplied current/);
  const batch=current.page.map(e=>({action:'resolve',exceptionId:e.id,assignmentId:'q',evidence:'Later independent review passed.'}));
  assert.throws(()=>deliveryDirectorCommands(current,[batch[0],batch[0]]),/supplied current/);
  assert.throws(()=>deliveryDirectorCommands(current,[{...batch[0],assignmentId:'prior'}]),/supplied current/);
  assert.throws(()=>deliveryDirectorCommands(current,[...batch,verdict]),/supplied current/);
  assert.equal(deliveryDirectorCommands(current,batch),batch);
  assertManagementEvidenceCommands(data.nodes[0],data.nodes,batch,{...data,evidence:data.jobs});
  for(const item of batch){
   assert.ok(!seen.has(item.exceptionId));
   seen.add(item.exceptionId);
   data.exceptions.find(e=>e.id===item.exceptionId).status='resolved';
  }
 }
 assert.equal(seen.size,26);
 const current=stage(data);
 assert.equal(current.phase,'evaluation');
 assert.deepEqual(JSON.parse(current.input).package.contract.acceptance,data.packages[0].contract.acceptance);
 assert.deepEqual(deliveryDirectorCommands(current,[verdict]),[verdict]);
 assert.throws(()=>deliveryDirectorCommands(current,[{...verdict,assignmentId:'z'}]),/supplied current/);
});
test('an order that failed or was replaced has ended: only open exceptions and waiting work hold the package',()=>{
 const data=fixture();
 data.exceptions.forEach(e=>e.status='resolved');
 data.work=[{id:'failed',status:'blocked',mission_id:'ended'},{id:'replaced',status:'blocked',mission_id:null},{id:'done',status:'completed',mission_id:'done'}];
 assert.equal(stage(data).phase,'evaluation');
 for(const status of ['queued','running']){
  data.work[1].status=status;
  assert.throws(()=>stage(data),/Outstanding work or exceptions/);
 }
 data.work[1].status='blocked';
 data.exceptions[0].status='owner_required';
 assert.throws(()=>stage(data),/Outstanding work or exceptions/);
});
test('no implicit resolutions, acceptance, other-worker verdicts or stale evidence',()=>{
 const data=fixture(),current=stage(data);
 const reject={action:'evaluate_package',packageId:'pkg',assignmentId:'a',accepted:false,findings:['Missing keyboard input']};
 assert.deepEqual(deliveryDirectorCommands(current,[reject]),[reject]);
 assert.throws(()=>deliveryDirectorCommands(current,[{action:'ready'}]),/supplied current/);
 for(const change of [d=>d.nodes[2].agent_id='alice',d=>d.missions[0].status='blocked',d=>d.bindings.pop(),
  d=>d.project.approval_hash='different',d=>d.jobs[2].result.verdict='changes_requested',d=>d.previousMissionId='old',
  d=>d.attempts.push({...d.attempts[0],attempt:2,mission_id:'other'})]){
  const d=fixture();change(d);assert.equal(stage(d),null);
 }
 data.exceptions.forEach(e=>e.status='owner_required');
 assert.throws(()=>stage(data),/Outstanding work/);
 data.jobs[0].result.verification.reviewedHeadSha=base;
 assert.throws(()=>stage(data),/proof is incomplete/);
});
test('a real requested correction binds both original queued jobs once and retains the independent re-review',()=>{
 const data=returnReport(fixture()),current=stage(data);
 assert.equal(current.phase,'revision');
 const commands=['r','t'].map(id=>({action:'authorize_assignment',assignmentId:id,smart:{objective:'Investigate '+id,
  deliverable:'Report '+id,acceptance:[{criterion:'Address finding',evidence:'Keyboard evidence'}]}}));
 assert.throws(()=>deliveryDirectorCommands(current,[commands[0]]),/Each listed/);
 assert.throws(()=>deliveryDirectorCommands(current,[{...commands[0],smart:{...commands[0].smart,tokens:50000}},commands[1]]),/supplied current/);
 const result=deliveryDirectorCommands(current,commands);
 for(const {assignmentId,smart} of result){
  assert.equal(smart.instruction,data.jobs.find(j=>j.id===assignmentId).instruction);
  assert.equal(smart.tokens,30000);assert.equal(smart.maxAssignments,1);assert.deepEqual(smart.paths,[]);
  assert.equal(smart.capability,'analysis');
  assert.deepEqual(smartContractFields(smart,data.nodes[0].objective,data.project.objective),[]);
 }
 data.workerContracts.push({target_assignment:'r'});
 assert.equal(stage(data),null);
 data.missions[0].status='completed';data.packages[0].status='review';
 data.jobs[3].status=data.jobs[4].status='completed';
 data.jobs[3].result={text:'Corrected report'};data.jobs[4].result={verdict:'pass',checks:[{passed:true,evidence:'Verified correction'}]};
 const reviewed=stage(data);
 assert.equal(reviewed.phase,'resolution');
 assert.match(reviewed.input,/Explain keyboard checks/);
 assert.match(reviewed.input,/Verified correction/);
 assert.doesNotMatch(reviewed.input,/Evidence from implementation/);
 assert.deepEqual(reviewed.completedIds,['a','r','t']);
});

test('executeManagementClaim re-reads durable rows, never retries a failed call inline and keeps evaluation separate',async()=>{
 const data=fixture(),implementation=randomUUID(),attempts=[],commits=[];
 data.jobs[0].id=data.bindings[0].assignment_id=implementation;
 const rows={work_projects:[data.project],project_organization_nodes:data.nodes,project_organization_assignments:data.bindings,
  mission_assignments:data.jobs,agent_missions:data.missions,project_work_packages:data.packages,project_work_package_attempts:data.attempts,
  project_organization_exceptions:data.exceptions,managed_agents:[],project_definitions:[{project_id:data.project.id,version:2,
   source:'owner_amendment',owner_message:'One stronger opponent.',definition:{outcomes:[{criteria:['One model plays.']}]}}]};
 for(const n of data.nodes)n.project_id=data.project.id;
 for(const e of data.exceptions){e.id=randomUUID();e.project_id=data.project.id;e.origin_id='coder';}
 const db={from(table){
  let values=rows[table]??[],single=false;
  const q={select(columns){
    if(table==='mission_assignments'&&columns.includes('result')){
     assert.ok(!columns.split(',').includes('job_key'));
     values=values.map(({job_key,...rest})=>rest);
    }
    return q;
   },order(){return q;},eq(k,v){values=values.filter(r=>r[k]===v);return q;},
   in(k,ids){values=values.filter(r=>ids.includes(r[k]));return q;},range(a,b){values=values.slice(a,b+1);return q;},
   single(){single=true;return q;},then(ok){return Promise.resolve({data:single?values[0]:values,error:null}).then(ok);}};
  return q;
 }};
 let fail=true;
 const rpc=async(name,args)=>{
  if(name==='project_provider_mode'||name==='project_usage_metered')return false;
  if(name==='project_org_package_native_capacity')return null;
  assert.equal(name,'project_org_decide');
  if(fail)throw Error('Director transaction rejected');
  for(const command of args.p_commands){
   if(command.action==='evaluate_package'){assert.ok(data.exceptions.every(e=>e.status==='resolved'));continue;}
   const row=data.exceptions.find(e=>e.id===command.exceptionId);
   assert.equal(row.status,'open');row.status='resolved';
  }
  commits.push(args.p_commands);return true;
 };
 const {executeManagementClaim}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/missions/store':{rpc},'@/lib/projects/initial-development-scope':{initialDevelopmentScopeCommand:async()=>null},
  '@/lib/missions/inspection':{workflowInspection:async()=>null}})('@/lib/projects/organization');
 const run=()=>executeManagementClaim({
  mission:{id:randomUUID(),project_id:data.project.id,project_kind:'management',calls:0,
   project_evidence:{organizationNodeId:'root',previousMissionId:data.previousMissionId}},
  job:{id:randomUUID(),agent_id:'director',role:'work',lease:randomUUID(),payload:{organizationNodeId:'root'}}
 },async(_claim,instruction,input,tools)=>{
  assert.equal(tools,'none');
  assert.ok(instruction.includes('Return ONLY a JSON array of management commands.'));
  const {exceptionsForDecision:page,execution,project}=JSON.parse(input);
  assert.equal(project.ownerChange.message,'One stronger opponent.');assert.deepEqual(project.ownerChange.criteria,[['One model plays.']]);
  assert.ok(execution.some(j=>j.id===implementation&&j.result.verification.reviewedHeadSha===head));
  attempts.push(page.map(e=>e.id));
  const verdict={action:'evaluate_package',packageId:'pkg',assignmentId:implementation,accepted:true,checks:data.packages[0].contract.acceptance.map(
   criterion=>({criterion,passed:true,assignmentId:implementation,evaluation:'Same commit reviewed and tested'}))};
  return {text:JSON.stringify({commands:page.length?page.map(e=>({action:'resolve',exceptionId:e.id,assignmentId:implementation,
   evidence:'The replacement test on the exact reviewed head passed.'})):[verdict]})};
 });
 await assert.rejects(run(),/transaction rejected/);
 assert.equal(attempts.length,1);assert.equal(commits.length,0);
 fail=false;
 await run();await run();await run();
 assert.deepEqual(attempts[0],attempts[1]);
 assert.deepEqual(commits.map(c=>c.length),[13,13,1]);
 assert.equal(new Set(attempts.slice(1).flat()).size,26);
 assert.equal(commits.at(-1)[0].action,'evaluate_package');
});

// One session of a manager on these rows: what its model is told and shown, or why the session ends before.
async function session(data,{covered=true,approved=null,manager='root'}={}){
 for(const n of data.nodes)n.project_id=data.project.id;
 Object.assign(data,{exceptions:[],told:null,shown:null,refusal:null,asked:[]});
 const rows={work_projects:[data.project],project_organization_nodes:data.nodes,project_organization_assignments:data.bindings,
  mission_assignments:data.jobs,agent_missions:data.missions,project_work_packages:data.packages,project_work_package_attempts:data.attempts};
 const db={from(table){
  let values=rows[table]??[],single=false;
  const q={select(){return q;},order(){return q;},eq(k,v){values=values.filter(r=>r[k]===v);return q;},
   in(k,ids){values=values.filter(r=>ids.includes(r[k]));return q;},range(a,b){values=values.slice(a,b+1);return q;},
   single(){single=true;return q;},then(ok){return Promise.resolve({data:single?values[0]:values,error:null}).then(ok);}};
  return q;
 }};
 const answers={project_provider_mode:false,project_usage_metered:covered,project_delivery_revision_pending:approved};
 const {executeManagementClaim}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/missions/store':{rpc:async(name,args)=>{data.asked.push([name,args.p_mission]);return answers[name]??null;}},
  '@/lib/projects/initial-development-scope':{initialDevelopmentScopeCommand:async()=>null},
  '@/lib/missions/inspection':{workflowInspection:async()=>null}})('@/lib/projects/organization');
 await executeManagementClaim({mission:{id:randomUUID(),project_id:data.project.id,project_kind:'management',calls:0,
   project_evidence:{organizationNodeId:manager,previousMissionId:'mission'}},
  job:{id:randomUUID(),agent_id:data.nodes.find(n=>n.id===manager).agent_id,role:'work',lease:randomUUID(),payload:{organizationNodeId:manager}}},
  async(_claim,instruction,input)=>{Object.assign(data,{told:instruction,shown:input});throw Error('asked');}).catch(e=>{if(e.message!=='asked')data.refusal=e.message;});
 return data;
}
test('a returned report goes to the manager of a covered project like all saved work; any other project still needs its approval',async()=>{
 for(const [approved,covered] of [[true,false],[true,true],[false,true],[false,false]]){
  const {told,refusal,asked}=await session(returnReport(fixture()),{covered,approved});
  assert.ok(asked.some(([name,mission])=>name==='project_delivery_revision_pending'&&mission==='mission'));
  if(!approved&&!covered){assert.match(refusal,/Saved revision and independent review lack current delivery authorization/);assert.equal(told,null);continue;}
  assert.equal(told.includes('Commission both existing queued follow-ups together'),approved,'its manager is asked and the session is not refused');
 }
});

test('every covered project gets the evaluation page in its session, any other project only as a game with three',async()=>{
 const PAGE='Evaluate this latest terminal package against ALL original package.contract.acceptance criteria';
 const manager=data=>{data.nodes.push({id:'lead',parent_id:'root',kind:'manager',status:'active',agent_id:'dave',tools:['manage'],deadline});data.packages[0].manager_id='lead';};
 for(const [name,change,options,page] of [
  ['a covered software project',d=>{d.project.profile='software';},{},true],
  ['a software project that is not covered',d=>{d.project.profile='software';},{covered:false},false],
  ['a game with three that is not covered',()=>{},{covered:false},true],
  ['the package of a Functional Director, asked itself',manager,{manager:'lead'},false],
  ['the package of a Functional Director, its Director asked',manager,{},false],
 ]){
  const data=fixture();Object.assign(data.project,{status:'running',organization_version:1});change(data);
  const {told,shown}=await session(data,options);
  assert.equal(told.includes(PAGE),page,name);
  // Only the page shows every result of the attempt; the general context shows the latest one of each worker.
  assert.equal(JSON.stringify(JSON.parse(shown)).includes('"id":"z"'),page,name);
 }
});

test('the page shows what the answer is measured by, and why the last answer was refused',()=>{
 const data=fixture();data.exceptions=[];data.project.spec.requirements=['Every move is counted.'];
 const read=()=>JSON.parse(stage(data).input),before=stage(data).input;data.metered=true;
 assert.deepEqual(read().project.requirements,['Every move is counted.']);
 assert.equal('earlierFindings' in read().package,false);assert.equal('refusedAnswer' in read(),false);
 data.packages[0].findings=['The score is missing.'];
 assert.deepEqual(read().package.earlierFindings,['The score is missing.'],'what was rejected before the repair');
 // The sessions of the Director itself: one before this attempt, one that was refused about it.
 const answer=(id,created_at,detail,node_id='root')=>{data.jobs.push({id,job_key:'plan',role:'work',status:'failed',agent_id:'director',mission_id:'session-'+id,detail});
  data.bindings.push({assignment_id:id,node_id,created_at});};
 answer('older','2028-03-04T00:00:00.000Z','An answer about the attempt before.');answer('other','2028-03-06T00:00:00.000Z','The failed work of its reviewer.','qa');
 assert.equal('refusedAnswer' in read(),false);
 answer('last','2028-03-06T00:00:00.000Z','Verified original package acceptance required');
 assert.equal(read().refusedAnswer,'Verified original package acceptance required');
 data.metered=false;assert.equal(stage(data).input,before,'a project that is not covered reads the page as before');
 assert.equal('requirements' in read().project,false);
});

test('the Director can always name the coding job of a package that waits for it',async()=>{
 // The report came back twice, and the developer finished ordered work since: its latest result is another one.
 for(const [name,ordered,covered] of [['after two reviews',false,true],['after ordered work',true,true],['another project is told what it was told before',true,false]]){
  const data=returnReport(fixture());
  Object.assign(data.project,{status:'running',organization_version:1,profile:'software'});
  data.missions[0].status='blocked';data.packages[0].status='review';
  data.jobs.find(j=>j.id==='r').status='completed';data.jobs.find(j=>j.id==='r').result={text:'Corrected report'};
  Object.assign(data.jobs.find(j=>j.id==='t'),{status:'completed',result:{verdict:'changes_requested',findings:['Still open']}});
  for(const b of data.bindings)b.created_at??='2028-03-05T00:01:00.000Z';
  // An attempt before this one has its own coding job.
  data.jobs.push({...data.jobs[0],id:'before',mission_id:'earlier'});data.bindings.push({assignment_id:'before',node_id:'coder',created_at:'2028-03-04T00:00:00.000Z'});
  data.missions.push({id:'earlier',project_kind:'development',project_id:'project',status:'blocked'});
  data.attempts[0].attempt=2;data.attempts.unshift({attempt:1,package_id:'pkg',mission_id:'earlier',base_sha:base});
  if(ordered){
   data.jobs.push({id:'w',job_key:'plan',role:'work',status:'completed',agent_id:'alice',mission_id:'order',dependencies:[],result:{text:'Which checks are proven'}});
   data.bindings.push({assignment_id:'w',node_id:'coder',created_at:'2028-03-05T00:02:00.000Z'});
   data.missions.push({id:'order',project_kind:'organization_work',project_id:'project',status:'completed'});
  }
  const {told}=await session(data,{covered});
  assert.equal(told.includes('PACKAGE THAT WAITS FOR YOU'),covered,name);
  assert.equal(told.includes('packageId:"pkg",assignmentId:"a"'),covered,name);
 }
});

test('the evaluation page serves every covered project, whoever else belongs to its organization',()=>{
 const software=fixture();software.exceptions=[];assert.equal(stage(software)?.phase,'evaluation','a game with three, as before');
 software.project.profile='software';assert.equal(stage(software),null);software.metered=true;assert.equal(stage(software)?.phase,'evaluation');
 const data=fixture(),early='2028-03-01T00:00:00.000Z';data.exceptions=[];
 data.nodes.push({id:'third',parent_id:'root',kind:'worker',status:'active',agent_id:'carol',tools:['analysis','research'],deadline:early},
  {id:'quality',parent_id:'root',kind:'manager',status:'active',agent_id:'dave',tools:['manage'],deadline:early});
 assert.equal(stage(data),null);data.metered=true;
 const read=stage(data);assert.equal(read?.phase,'evaluation');
 assert.deepEqual(JSON.parse(read.input).workers.map(w=>w.id),['coder','qa'],'the two that carry the package');
 assert.equal(read.deadline,deadline,'the time of others does not shorten it');
});
