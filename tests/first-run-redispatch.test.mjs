import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';
import {nativeCapacityFunctionAbsent} from '../scripts/benchmark/native-run-policy.mjs';

// The dispatcher's handling of a first-run plan (an approval whose checkpoint is the first-run baseline), run as
// written: the body of one approval of dispatchOrdinaryNativeDevelopment from the issue number on, with the helpers it
// calls, against a database, a repository and a task store that record what is asked of them and in which order.
const source=readFileSync('lib/agents/development.ts','utf8');
const impediments=modules()('@/lib/projects/delivery-impediments');
const fn=source.indexOf('async function dispatchOrdinaryNativeDevelopment(');
const start=source.indexOf('  const issue=Number(task.external.issueNumber);',fn),end=source.indexOf('\n if(rows.data.length<8)',start);
assert.ok(fn>0&&start>fn&&end>start,'the dispatcher body is sliceable');
// A helper the body calls, when this source has it.
const helper=(head,tail='\n}\n')=>{const from=source.indexOf(head);if(from<0)return '';const to=source.indexOf(tail,from);return source.slice(from,to+tail.length);};
const code=ts.transpileModule(helper('const databaseFunctionAbsent=','\n')+helper('async function markedIssue(')+helper('async function firstRunDispatchIssue(')+
 '(async()=>{for(const a of [approval]){'+source.slice(start,end)+'return false;})()',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;

const binding={owner:'owner',repo:'repo',fullName:'owner/repo'};
const c={projectId:'project',scopeHash:'s'.repeat(64),contractHash:'c'.repeat(64),baselineSha:'b'.repeat(40)};
const baseline={kind:'first-run-baseline',version:1,taskId:'task',projectId:'project',scopeHash:c.scopeHash,checkpointSha:'d'.repeat(40),runId:''};
const plan=(id='plan-2')=>({id,task_id:'task',project_id:'project',account_id:'account',previous_developer_approval_id:'plan-1',
 developer_authority:{deliveryAuthorization:{kind:'delivery-authorization-v1'},checkpoint:baseline}});
const signed=()=>({authorityKind:'ordinary-developer',taskId:'task',projectId:'project',approvalId:'plan-1',accountId:'account',
 scopeHash:c.scopeHash,contractHash:c.contractHash,baselineSha:c.baselineSha,releaseSha:'a'.repeat(40)});
const READY={data:null,error:null};
// The conditions the database names: every answer of the newest definition of the function that reads them.
const conditionHead='create or replace function public.project_org_native_condition(';
const conditionSource=readdirSync('supabase/migrations').filter(name=>name.endsWith('.sql')).sort().map(name=>readFileSync('supabase/migrations/'+name,'utf8')).filter(sql=>sql.includes(conditionHead)).at(-1)??'';
const conditionBody=conditionSource.slice(conditionSource.indexOf(conditionHead),conditionSource.indexOf('$function$;',conditionSource.indexOf(conditionHead)));
const conditions=[...new Set([...conditionBody.matchAll(/\breturn '([a-z_]+)'/g)].map(match=>match[1]))];
// Values built inside the evaluated source belong to its own realm: compare them as plain data.
const plain=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
const absent={data:null,error:{message:JSON.stringify({code:'PGRST202',details:'Searched for the function public.project_org_native_ready with parameter p_task',hint:null,message:'Could not find the function public.project_org_native_ready(p_task) in the schema cache'})}};

function run(options={}){
 const {approval=plan(),external={},ready=READY,previous=signed(),approvalOfTask=true,issue={user:{login:'owner'},body:'task-marker\nprior signed request',html_url:'https://github.com/owner/repo/issues/7'},
  listed=[],ordinary=true,saveFails=0,transportFails=null,claim=true}=options;
 const events=[],refusals=[];let saves=0;
 const task={id:'task',status:'dispatching',details:'Waiting',input:'Build the first milestone\nwith care',external};
 const context={approval,task,release:'e'.repeat(40),c,key:'test-only',authority:{authorityKind:ordinary?'ordinary-developer':'task4a-developer'},
  refuse:async(reason,detail)=>{refusals.push([reason,detail instanceof Error||typeof detail?.message==='string'&&typeof detail?.stack==='string'?detail.message:plain(detail)]);},
  postpaid:false,finalExecution:false,verifierExecution:false,capacityRenewal:false,replacement:false,body:'new signed body',binding,
  marker:()=>'task-marker',unpackDevelopmentRequest:text=>text,
  readDeveloperHandoff:(text,key,now)=>{assert.equal(now,0,'an expired handoff is still read');if(previous instanceof Error)throw previous;return previous;},
  // The claim marks the task as the database does.
  readTask:async()=>({...task,external:{...task.external,developerApprovalId:approval.id,developerReleaseSha:'e'.repeat(40),developerDispatchSince:'2026-12-01T00:00:00.000Z',attempted:true}}),
  save:async(current,status,details,saved)=>{events.push(['save',status,plain(saved)]);if(++saves===saveFails)throw Error('Unable to persist development status');return {...current,status,details,external:saved};},
  db:{rpc:async(name,args)=>{events.push(['rpc',name]);
    if(name==='project_org_native_ready'){assert.deepEqual(plain(args),{p_task:'task'});return ready;}
    assert.equal(name,'developer_claim_dispatch');assert.deepEqual(plain(args),{p_approval:approval.id,p_release:'e'.repeat(40)});return {data:claim,error:null};},
   from:table=>{const filters={};const q={select(){return q;},eq(column,value){filters[column]=value;return q;},
    maybeSingle:async()=>{assert.equal(table,'benchmark_native_spending_approvals');assert.deepEqual(filters,{id:previous.approvalId,task_id:'task'});return {data:approvalOfTask?{id:filters.id}:null,error:null};}};return q;}},
  client:{issues:{
    get:async args=>{events.push(['issue-get',args.issue_number]);if(issue instanceof Error)throw issue;return {data:issue};},
    listForRepo:async()=>{events.push(['issue-search']);return {data:listed};},
    update:async args=>{events.push(['issue-update',args.issue_number,args.body]);if(transportFails==='update')throw Error('GitHub refused the update');},
    create:async args=>{events.push(['issue-create',args.title]);if(transportFails==='create')throw Error('GitHub refused the issue');return {data:{number:8,html_url:'https://github.com/owner/repo/issues/8'}};}},
   actions:{createWorkflowDispatch:async args=>{events.push(['workflow-dispatch',args.workflow_id,args.ref,args.inputs.issue_number]);if(transportFails==='dispatch')throw Error('GitHub refused the dispatch');}}},
  nativeCapacityFunctionAbsent,databaseCode:impediments.databaseCode,databaseMessage:impediments.databaseMessage};
 return {events,refusals,result:vm.runInNewContext(code,context),steps:()=>events.map(event=>event[0]==='rpc'?event[1]:event[0]==='save'?'save:'+event[1]:event[0])};
}

test('a first-run plan of a task that was already dispatched starts its run on the issue the task has',async()=>{
 const f=run({external:{attempted:true,issueNumber:7,issueUrl:'https://github.com/owner/repo/issues/7',lifecycleProposalId:'proposal',developerApprovalId:'plan-2'}});
 assert.equal(await f.result,true);
 assert.deepEqual(f.refusals,[]);
 assert.deepEqual(f.steps(),['project_org_native_ready','issue-get','developer_claim_dispatch','save:dispatching','issue-update','workflow-dispatch','save:submitted'],
  'readiness and the issue are verified before the claim; the dispatch event is saved before anything is sent');
 const [marked,sent]=f.events.filter(event=>event[0]==='save');
 assert.equal(marked[2].developerDispatchEvent,'workflow_dispatch');
 assert.equal(marked[2].issueNumber,7);
 assert.equal(marked[2].developerDispatchSince,'2026-12-01T00:00:00.000Z','the claim is kept as the database made it');
 assert.deepEqual(f.events.find(event=>event[0]==='issue-update'),['issue-update',7,'new signed body']);
 assert.deepEqual(f.events.find(event=>event[0]==='workflow-dispatch'),['workflow-dispatch','autonomous-development.yml','main','7']);
 assert.deepEqual([sent[2].developerDispatchEvent,sent[2].attempted,sent[2].developerDispatchRunPending,sent[2].issueNumber],['workflow_dispatch',true,true,7]);
 assert.equal(f.steps().includes('issue-create'),false,'never a second issue');
});

test('the issue a lost first dispatch opened is found by the task marker and used',async()=>{
 const found={number:7,html_url:'https://github.com/owner/repo/issues/7',title:'[agent] Build the first milestone',body:'task-marker\nprior signed request',user:{login:'owner'}};
 const f=run({external:{attempted:true,lifecycleProposalId:'proposal'},listed:[{...found,number:3,body:'another task'},found]});
 assert.equal(await f.result,true);
 assert.deepEqual(f.steps(),['project_org_native_ready','issue-search','issue-get','developer_claim_dispatch','save:dispatching','issue-update','workflow-dispatch','save:submitted']);
 const [marked]=f.events.filter(event=>event[0]==='save');
 assert.deepEqual([marked[2].issueNumber,marked[2].issueUrl,marked[2].repository,marked[2].developerDispatchEvent],[7,'https://github.com/owner/repo/issues/7','owner/repo','workflow_dispatch']);
});

test('a first-run plan of a task without an issue opens its first issue, also after an earlier attempt',async()=>{
 for(const external of [{attempted:true,lifecycleProposalId:'proposal'},{lifecycleProposalId:'proposal'}]){
  const f=run({external});
  assert.equal(await f.result,true);
  assert.deepEqual(f.refusals,[]);
  assert.deepEqual(f.steps(),['project_org_native_ready','issue-search','developer_claim_dispatch','issue-create','save:submitted']);
  const [sent]=f.events.filter(event=>event[0]==='save');
  assert.deepEqual([sent[2].issueNumber,sent[2].issueUrl,sent[2].attempted],[8,'https://github.com/owner/repo/issues/8',true]);
  assert.equal('developerDispatchEvent' in sent[2],false,'its run is started by the issue');
 }
});

test('an organization that is not ready refuses with its typed reason and claims nothing',async()=>{
 assert.ok(conditions.includes('worker_node')&&conditions.includes('project_deadline'),'the conditions are read from the database function');
 for(const reason of conditions)for(const external of [{lifecycleProposalId:'proposal'},{attempted:true,issueNumber:7}]){
  const f=run({external,ready:{data:reason,error:null}});
  assert.equal(await f.result,false,reason);
  assert.deepEqual(f.refusals,[['organization_not_ready',{reason}]],reason);
  assert.deepEqual(f.steps(),['project_org_native_ready'],'no issue is read, nothing is claimed, nothing is sent');
 }
});

test('readiness that cannot be read refuses; a database without the function keeps the rule a first dispatch always had',async()=>{
 const unread=run({external:{lifecycleProposalId:'proposal'},ready:{data:null,error:{message:JSON.stringify({code:'57014',message:'canceling statement due to statement timeout'})}}});
 assert.equal(await unread.result,false);
 assert.deepEqual(unread.refusals,[['organization_readiness_unavailable',{message:'canceling statement due to statement timeout'}]]);
 assert.deepEqual(unread.steps(),['project_org_native_ready']);
 // The function is not there: a task that never started is dispatched as before, one that did is refused as before.
 for(const missing of [absent,{data:null,error:{code:'42883',message:'function public.project_org_native_ready(uuid) does not exist'}}]){
  const fresh=run({external:{lifecycleProposalId:'proposal'},ready:missing});
  assert.equal(await fresh.result,true);
  assert.deepEqual(fresh.steps(),['project_org_native_ready','developer_claim_dispatch','issue-create','save:submitted']);
  const again=run({external:{attempted:true,issueNumber:7},ready:missing});
  assert.equal(await again.result,false);
  assert.deepEqual(again.refusals,[['first_dispatch_already_attempted',undefined]]);
  assert.deepEqual(again.steps(),['project_org_native_ready']);
 }
});

test('an issue that cannot be verified refuses before the claim',async()=>{
 const external={attempted:true,issueNumber:7,lifecycleProposalId:'proposal'};
 const cases=[
  [{issue:{user:{login:'someone-else'},body:'task-marker\nprior',html_url:'u'}},'author_or_marker'],
  [{issue:{user:{login:'owner'},body:'no marker\nprior',html_url:'u'}},'author_or_marker'],
  [{issue:{user:{login:'owner'},body:null,html_url:'u'}},'author_or_marker'],
  ...['taskId','projectId','accountId','scopeHash','contractHash','baselineSha'].map(field=>[{previous:{...signed(),[field]:'other'}},'handoff_binding']),
  [{previous:{...signed(),authorityKind:'task4a-developer'}},'handoff_binding'],
  [{ordinary:false},'handoff_binding'],
  [{approvalOfTask:false},'handoff_approval'],
 ];
 for(const [change,cause] of cases){
  const f=run({external,...change});
  assert.equal(await f.result,false,cause);
  assert.deepEqual(f.refusals,[['predecessor_issue_unavailable',{cause}]],JSON.stringify(change));
  assert.deepEqual(f.steps(),['project_org_native_ready','issue-get'],'nothing is claimed or sent');
 }
 // A handoff that cannot be read, or an issue that cannot be fetched, refuses this approval and no other.
 for(const change of [{previous:Error('Developer handoff signature invalid')},{issue:Error('Not Found')}]){
  const f=run({external,...change});
  assert.equal(await f.result,false);
  assert.deepEqual(f.refusals.map(refusal=>refusal[0]),['predecessor_issue_unavailable']);
  assert.equal(f.steps().includes('developer_claim_dispatch'),false);
 }
});

test('when the dispatch event cannot be saved nothing is sent; a failed transport keeps the claim and the saved event',async()=>{
 const external={attempted:true,issueNumber:7,lifecycleProposalId:'proposal'};
 const unsaved=run({external,saveFails:1});
 await assert.rejects(unsaved.result,/Unable to persist development status/);
 assert.deepEqual(unsaved.refusals,[['dispatch_transport_failed','Unable to persist development status']]);
 assert.deepEqual(unsaved.steps(),['project_org_native_ready','issue-get','developer_claim_dispatch','save:dispatching']);
 for(const [transportFails,steps] of [['update',['issue-update']],['dispatch',['issue-update','workflow-dispatch']]]){
  const f=run({external,transportFails});
  await assert.rejects(f.result,/GitHub refused/);
  assert.deepEqual(f.refusals.map(refusal=>refusal[0]),['dispatch_transport_failed']);
  assert.deepEqual(f.steps(),['project_org_native_ready','issue-get','developer_claim_dispatch','save:dispatching',...steps],'no submitted state is saved');
 }
 // A refused claim sends nothing either.
 const refused=run({external,claim:false});
 assert.equal(await refused.result,false);
 assert.deepEqual(refused.refusals,[['claim_refused',undefined]]);
 assert.deepEqual(refused.steps(),['project_org_native_ready','issue-get','developer_claim_dispatch']);
});

test('an approval without a first-run checkpoint keeps the first-dispatch rule and asks nothing new',async()=>{
 const first={id:'root',task_id:'task',project_id:'project',account_id:'account',previous_developer_approval_id:null,developer_authority:{}};
 const attempted=run({approval:first,external:{attempted:true}});
 assert.equal(await attempted.result,false);
 assert.deepEqual(attempted.refusals,[['first_dispatch_already_attempted',undefined]]);
 assert.deepEqual(attempted.steps(),[]);
 const fresh=run({approval:first,external:{}});
 assert.equal(await fresh.result,true);
 assert.deepEqual(fresh.steps(),['developer_claim_dispatch','issue-create','save:submitted']);
 // The source keeps that rule in one place for every approval that is not a first-run plan.
 const body=source.slice(start,end);
 assert.equal(body.split("await refuse('first_dispatch_already_attempted');continue;").length-1,2);
 assert.match(body,/\}else if\(firstRun\)\{\s*const through=await firstRunDispatchIssue\(/);
});

test('a function the database does not have is recognized through the REST body this server receives',()=>{
 const line=helper('const databaseFunctionAbsent=','\n');
 assert.ok(line,'the check exists');
 const absentCheck=vm.runInNewContext(ts.transpileModule(line+';databaseFunctionAbsent',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,
  {nativeCapacityFunctionAbsent,databaseCode:impediments.databaseCode});
 assert.equal(absentCheck(absent.error),true,'the REST layer does not know the function');
 assert.equal(absentCheck({message:JSON.stringify({code:'42883',message:'function public.project_org_native_ready(uuid) does not exist'})}),true,'the database does not know it');
 assert.equal(absentCheck({code:'PGRST202'}),true,'an error that carries the code itself');
 for(const other of [{message:JSON.stringify({code:'57014',message:'timeout'})},{message:JSON.stringify({code:'P0001',message:'DELIVERY_TERMS_UNAVAILABLE'})},
  {message:'fetch failed'},{message:'function public.project_org_native_ready(uuid) does not exist'},{message:'"PGRST202"'},{message:'[{"code":"PGRST202"}]'},{},null,undefined])
  assert.equal(absentCheck(other),false,JSON.stringify(other));
 assert.equal(impediments.databaseCode(absent.error),'PGRST202');
 for(const none of [{message:'not json'},{message:JSON.stringify({code:42883})},{message:JSON.stringify({message:'x'})},{},null,undefined])assert.equal(impediments.databaseCode(none),'');
 // The baseline of a task that never ran is read with the same check.
 assert.match(source,/if\(attested\.error&&databaseFunctionAbsent\(attested\.error\)\)return null;/);
});

test('the status text of a failed transport says what happens to the claimed dispatch',()=>{
 const text=impediments.refusalText('dispatch_transport_failed',{message:'GitHub refused the dispatch'});
 assert.match(text,/single dispatch claim is kept/);
 assert.match(text,/continuable stop/);
 assert.doesNotMatch(text,/never starts a run/);
 for(const reason of conditions)assert.equal(impediments.refusalText('organization_not_ready',{reason}),'The approved run was not dispatched (organization_not_ready: {"reason":"'+reason+'"}). Nothing was started or spent for it.');
});
