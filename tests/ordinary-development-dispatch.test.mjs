import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const source=readFileSync('lib/agents/development.ts','utf8');
test('ordinary continuation waits for dispatch and cannot consume the predecessor failure',async()=>{
 const start=source.indexOf('export async function reconcileDevelopment('),end=source.indexOf('  const client = github(), binding = await repository(task);',start);
 const prefix=stripTypeScriptTypes(source.slice(start,end).replace('export async','async')+'return task;}');
 let persisted;
 const reconcile=vm.runInNewContext(prefix+';reconcileDevelopment',{save:async(task,status,detail,external)=>{persisted={status,detail};return {...task,status,external};},Date});
 const task={id:'original',status:'dispatching',external:{developerApprovalId:'child',lifecycleProposalId:'proposal',receipt:{run_id:101}}};
 await reconcile(task,{});assert.match(persisted.detail,/Waiting for the authenticated ordinary resource dispatch/);
 const guard=source.split('\n').find(line=>line.includes('run.created_at')&&line.includes('developerDispatchSince'));
 const filter=new Function('task','runs',stripTypeScriptTypes('function filter(){const accepted=[];for(const run of runs){'+guard+';accepted.push(run.id);}return accepted;}')+'return filter();');
 Object.assign(task.external,{developerDispatchSince:'2026-11-01T12:00:00Z',developerReleaseSha:'new'});
 const old={id:101,created_at:'2026-11-01T11:00:00Z',head_sha:'old',event:'workflow_dispatch',status:'completed'};
 assert.deepEqual(filter(task,[old]),[],'a pending successor cannot reuse the only completed predecessor');
 assert.deepEqual(filter(task,[{...old,created_at:'2026-11-01T12:01:00Z',head_sha:'new'}]),[],'old receipt identity remains excluded');
 assert.deepEqual(filter(task,[{...old,id:102,created_at:'2026-11-01T12:01:00Z',head_sha:'new',event:'issues'}]),[]);
 assert.deepEqual(filter(task,[{...old,id:102,created_at:'2026-11-01T12:01:00Z',head_sha:'new'}]),[102]);
});
test('stopped or unverifiable ordinary rows do not starve later approvals and are refused with a typed reason',async()=>{
 const start=source.indexOf('async function dispatchOrdinaryNativeDevelopment('),end=source.indexOf('  const client=github(),binding=await repository(task);',start);
 const prefix=stripTypeScriptTypes(source.slice(start,end)+'return task.id;}if(rows.data.length<8)return false;}}');
 const rows=[...Array.from({length:8},(_,i)=>({id:'stopped'+i,task_id:'stopped'+i,project_id:'p',deadline:'2099-01-01',developer_authority:{}})),{id:'live',task_id:'live',project_id:'p',deadline:'2099-01-01',developer_authority:{}}];
 let offset=0;
 const query={select(){return this},is(){return this},or(){return this},order(){return this},range(start){offset=start;return this},async returns(){return {data:rows.slice(offset,offset+8)}}};
 const seen=[],refused=[];
 const run=vm.runInNewContext(prefix+';dispatchOrdinaryNativeDevelopment',{
  recordDispatchRefusal:async(approval,reason,detail)=>{refused.push([approval.id,reason,detail instanceof Error?detail.message:detail]);},
  process:{env:{KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',VERCEL_ENV:'production',KATIE_NATIVE_HANDOFF_HMAC_KEY:'x'.repeat(32)}},Date,
  getSupabaseAdminClient:()=>({from:()=>query}),qualifiedOrdinaryDevelopmentRelease:async()=>'release',readTask:async id=>({id}),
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
});
