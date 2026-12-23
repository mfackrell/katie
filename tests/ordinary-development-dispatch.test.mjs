import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {modules} from './helpers/load-project-modules.mjs';
const source=readFileSync('lib/agents/development.ts','utf8');
test('ordinary continuation waits for dispatch and cannot consume the predecessor failure',async()=>{
 const start=source.indexOf('export async function reconcileDevelopment('),end=source.indexOf('  const client = github(), binding = await repository(task);',start);
 const prefix=stripTypeScriptTypes(source.slice(start,end).replace('export async','async')+'return task;}');
 let persisted;
 const reconcile=vm.runInNewContext(prefix+';reconcileDevelopment',{save:async(task,status,detail,external)=>{persisted={status,detail};return {...task,status,external};},Date});
 const task={id:'original',status:'dispatching',external:{developerApprovalId:'child',lifecycleProposalId:'proposal',receipt:{run_id:101}}};
 await reconcile(task,{});assert.match(persisted.detail,/Waiting for the authenticated ordinary resource dispatch/);
 const guard=source.split('\n').find(line=>line.includes('run.created_at')&&line.includes('developerDispatchSince'));
 // The rule for a dispatch whose granted run the database does not name; a named run is read by its number.
 const filter=new Function('task','runs',stripTypeScriptTypes('const granted=null;function filter(){const accepted=[];for(const run of runs){'+guard+';accepted.push(run.id);}return accepted;}')+'return filter();');
 Object.assign(task.external,{developerDispatchSince:'2026-11-01T12:00:00Z',developerReleaseSha:'new'});
 const old={id:101,created_at:'2026-11-01T11:00:00Z',head_sha:'old',event:'workflow_dispatch',status:'completed'};
 assert.deepEqual(filter(task,[old]),[],'a pending successor cannot reuse the only completed predecessor');
 assert.deepEqual(filter(task,[{...old,created_at:'2026-11-01T12:01:00Z',head_sha:'new'}]),[],'old receipt identity remains excluded');
 assert.deepEqual(filter(task,[{...old,id:102,created_at:'2026-11-01T12:01:00Z',head_sha:'new',event:'issues'}]),[]);
 assert.deepEqual(filter(task,[{...old,id:102,created_at:'2026-11-01T12:01:00Z',head_sha:'new'}]),[102]);
 // The first plan of a task that never ran opens the task's first issue: its run is started by that issue, never by a dispatch.
 const first={id:'first',status:'submitted',external:{developerApprovalId:'plan',lifecycleProposalId:'proposal',attempted:true,issueNumber:7,
  developerDispatchSince:'2026-11-01T12:00:00Z',developerReleaseSha:'new'}};
 const opened={id:201,created_at:'2026-11-01T12:01:00Z',head_sha:'new',event:'issues',status:'completed'};
 assert.deepEqual(filter(first,[opened]),[201],'the run its issue started is the first run');
 assert.deepEqual(filter(first,[{...opened,event:'workflow_dispatch'}]),[],'a first run is never a dispatched successor');
 assert.deepEqual(filter(first,[{...opened,created_at:'2026-11-01T11:59:00Z'}]),[],'nothing from before its claim');
 assert.deepEqual(filter(first,[{...opened,head_sha:'old'}]),[],'nothing of another release');
 // A later plan of a task for which nothing was granted is dispatched on the issue the task has. The dispatcher saves
 // that before it sends anything, and the run a workflow dispatch started is then the one that counts, receipt or not.
 const again={id:'first',status:'submitted',external:{...first.external,developerDispatchEvent:'workflow_dispatch'}};
 const dispatched={...opened,id:202,event:'workflow_dispatch'};
 assert.deepEqual(filter(again,[dispatched]),[202],'the dispatched run is the run of this dispatch');
 assert.deepEqual(filter(again,[opened]),[],'a run an issue started is not');
 assert.deepEqual(filter(again,[{...dispatched,created_at:'2026-11-01T11:59:00Z'}]),[],'nothing from before its claim');
 assert.deepEqual(filter(again,[{...dispatched,head_sha:'old'}]),[],'nothing of another release');
 assert.deepEqual(filter({...again,external:{...again.external,receipt:{run_id:202}}},[dispatched,{...dispatched,id:203}]),[203],'the run of the saved receipt stays excluded');
 // Any other value of the saved event changes nothing.
 for(const event of ['issues','',null,true])assert.deepEqual(filter({...again,external:{...again.external,developerDispatchEvent:event}},[opened,dispatched]),[201],String(event));
});
test('stopped or unverifiable ordinary rows do not starve later approvals and are refused with a typed reason',async()=>{
 const start=source.indexOf('async function dispatchOrdinaryNativeDevelopment('),end=source.indexOf('  const client=github(),binding=await repository(task);',start);
 const prefix=stripTypeScriptTypes(source.slice(start,end)+'return task.id;}if(rows.data.length<8)return false;}}');
 const rows=[...Array.from({length:8},(_,i)=>({id:'stopped'+i,task_id:'stopped'+i,project_id:'p',deadline:'2099-01-01',developer_authority:{}})),{id:'live',task_id:'live',project_id:'p',deadline:'2099-01-01',developer_authority:{}}];
 let offset=0;
 // Each query of the page; the successor query (\`in\`) answers which approvals of the page already have a successor.
 let successors=[];
 const query=()=>{let asked=false;return {select(){return this},is(){return this},or(){return this},order(){return this},range(start){offset=start;return this},
  in(column,ids){asked=ids;return this},async returns(){return asked?{data:successors.filter(id=>asked.includes(id)).map(id=>({previous_developer_approval_id:id}))}:{data:rows.slice(offset,offset+8)}}};};
 const seen=[],refused=[];
 const run=vm.runInNewContext(prefix+';dispatchOrdinaryNativeDevelopment',{
  recordDispatchRefusal:async(approval,reason,detail)=>{refused.push([approval.id,reason,detail instanceof Error?detail.message:detail]);},
  // None of these tasks holds the saved state of an untouched task, so nobody asks whether the upkeep owes it a plan.
  firstRunCandidate:modules()('@/lib/projects/delivery-upkeep').firstRunCandidate,planOwed:async()=>assert.fail('no plan is owed here'),
  process:{env:{KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',VERCEL_ENV:'production',KATIE_NATIVE_HANDOFF_HMAC_KEY:'x'.repeat(32)}},Date,
  getSupabaseAdminClient:()=>({from:()=>query()}),qualifiedOrdinaryDevelopmentRelease:async()=>'release',readTask:async id=>({id}),
  getDevelopmentProjectContext:async id=>{seen.push(id);if(id.startsWith('stopped'))throw Error('Approved project scope is unavailable or changed');return {projectId:'p'};}
 });
 assert.equal(await run(),'live');assert.deepEqual(seen,rows.map(r=>r.task_id));
 // No silent skip: every row that could not be bound is persisted through the refusal recorder, with its cause.
 assert.deepEqual(refused,rows.slice(0,8).map(r=>[r.id,'task_or_project_binding_unavailable','Approved project scope is unavailable or changed']));
 refused.length=0;
 rows.splice(8);assert.equal(await run(),false,'all ineligible rows return control to existing benchmark dispatch paths');
 assert.equal(refused.length,8);
 // Approvals this dispatcher never considers (no Developer authority, or already expired) are not refusals.
 refused.length=0;rows.splice(0,8,{id:'none',task_id:'none',project_id:'p',deadline:'2099-01-01',developer_authority:null},{id:'late',task_id:'late',project_id:'p',deadline:'2000-01-01',developer_authority:{}});
 assert.equal(await run(),false);assert.deepEqual(refused,[]);
 // An approval that already has a successor is history: the claim would refuse it, so it is neither inspected nor refused.
 rows.splice(0,rows.length,{id:'superseded',task_id:'superseded',project_id:'p',deadline:'2099-01-01',developer_authority:{}},{id:'live',task_id:'live',project_id:'p',deadline:'2099-01-01',developer_authority:{}});
 successors=['superseded'];seen.length=0;refused.length=0;
 assert.equal(await run(),'live');assert.deepEqual(seen,['live']);assert.deepEqual(refused,[]);
});
