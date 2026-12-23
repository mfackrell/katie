import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';
import {nativeCapacityFunctionAbsent} from '../scripts/benchmark/native-run-policy.mjs';
import {recordedRefs,usableCompletedEvidence,unrecordedRunStart} from '../scripts/benchmark/native-wip-recovery.mjs';
const source=readFileSync('lib/agents/development.ts','utf8');
const impediments=modules()('@/lib/projects/delivery-impediments'),upkeep=modules()('@/lib/projects/delivery-upkeep');
const compile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const line=source.match(/^const databaseFunctionAbsent=.*$/m)[0];
const fn=head=>{const from=source.indexOf(head);assert.ok(from>0,head);return source.slice(from,source.indexOf('\n}\n',from)+3).replace('export async function','async function');};
const code=compile(line+'\n'+fn('async function grantedRuns(')+fn('async function firstRunEvidence(')+fn('function awaitsLapsedClaim(')+fn('export async function authenticatedLifecycleCheckpoint('))+';authenticatedLifecycleCheckpoint';
const hex=(c,n=64)=>c.repeat(n),scope=hex('a'),base=hex('b',40),clean=hex('c',40),plain=value=>JSON.parse(JSON.stringify(value));
const baseline={kind:'first-run-baseline',taskId:'task',projectId:'project',scopeHash:scope,checkpointSha:base,runId:''};
function read({status='dispatching',attested={data:baseline,error:null},runs={data:null,error:null},project={},context={},refs=[],commit={sha:base},authorityKind='ordinary-developer',approvalId='root'}={},...args){
 const seen={asked:0,diagnostics:0,refs:[],commits:[]};
 const ctx={projectId:'project',scopeHash:scope,contractHash:hex('d'),baselineSha:clean,baseSha:base,allowedPaths:['a.ts'],...context};
 const snapshot={authorityKind,approvalId,accountId:'account',expiredUnusedRenewal:null,stable:null,snapshot:{approval:{trial_id:null}}};
 const db={from:table=>{assert.equal(table,'work_projects');const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:{id:'project',approved_hash:scope,approval_hash:scope,...project},error:null})};return q;},
  rpc:async(name,values)=>{assert.deepEqual(plain(values),{p_task:'task'});if(name==='benchmark_lifecycle_snapshot')return {data:snapshot,error:null};
   if(name==='developer_run_position')return structuredClone(runs);
   assert.equal(name,'developer_first_run_baseline');seen.asked++;return structuredClone(attested);}};
 const client={git:{listMatchingRefs:async q=>{seen.refs.push(q.ref);return {data:refs};},getCommit:async q=>{seen.commits.push(q.commit_sha);if(commit instanceof Error)throw commit;return {data:commit};}}};
 const answer=vm.runInNewContext(code,{readTask:async()=>({id:'task',status,repository_full_name:'owner/repo',external:{}}),getDevelopmentProjectContext:async()=>ctx,getSupabaseAdminClient:()=>db,github:()=>client,
  nativeCapacityFunctionAbsent,databaseCode:impediments.databaseCode,LifecycleImpediment:impediments.LifecycleImpediment,RUN_EVIDENCE_PENDING:impediments.RUN_EVIDENCE_PENDING,recordedRefs,usableCompletedEvidence,unrecordedRunStart,...upkeep,
  loadRecoveryDiagnostics:async()=>{seen.diagnostics++;return {record:null};},loadTask4aLinkedDiagnostics:async()=>{seen.diagnostics++;return {record:null};},task4aVerifierReader:async r=>r,checkpointEvidenceStore:()=>null})('task',...args);
 return answer.then(value=>({value:plain(value),seen}),error=>({error:error.message,seen}));
}
test('a task the database attests never ran is proved by its first-run baseline, before and after the decision',async()=>{
 for(const [status,approval] of [['dispatching',undefined],['blocked',undefined],['dispatching','root'],['blocked','root']]){
  const {value,error,seen}=await read({status},approval);
  assert.equal(error,undefined,`${status} ${approval}`);
  assert.deepEqual(value.checkpoint,baseline,'exactly the attested baseline');
  assert.deepEqual(value.record,{taskId:'task',projectId:'project',originalBaselineSha:clean,baseSha:base,approvedScopeHash:scope,approvedScope:{contractHash:hex('d'),allowedPaths:['a.ts']},checkpointSha:base,runId:''});
  assert.deepEqual(value.diagnostics,{capacityObservations:[]});
  assert.deepEqual([seen.diagnostics,seen.refs,seen.commits],[0,['tags/katie-wip/task/'],[base]]);
 }
});
test('a baseline that differs from the approved binding or the repository is refused',async()=>{
 for(const [name,change,message] of [
  ['a durable checkpoint exists',{refs:[{ref:'refs/tags/katie-wip/task/1-1/1'}]},/A durable checkpoint exists/],
  ['another commit',{commit:{sha:hex('e',40)}},/First-run start commit unavailable/],
  ['no such commit',{commit:Error('Not Found')},/Not Found/],
  ['the scope is not approved',{project:{approval_hash:hex('e')}},/Approved project scope/],
  ['the approved scope changed',{project:{approved_hash:hex('e'),approval_hash:hex('e')}},/Approved project scope/],
  ...[['kind','other'],['taskId','other'],['projectId','other'],['scopeHash',hex('e')],['checkpointSha',hex('e',40)],['runId','7']]
   .map(([field,value])=>['baseline '+field,{attested:{data:{...baseline,[field]:value},error:null}},/First-run baseline differs/]),
  ['the binding names no commit',{context:{baseSha:'main'},attested:{data:{...baseline,checkpointSha:'main'},error:null}},/First-run baseline differs/],
  ['the database fails',{attested:{data:null,error:{message:'connection lost'}}},/First-run baseline unavailable/],
 ]){const {error,seen}=await read(change);assert.match(error??'accepted',message,name);assert.equal(seen.diagnostics,0,name);}
});
test('every other task keeps the checkpoint it always needed',async()=>{
 const refused='Authenticated checkpoint required';
 for(const attested of [{data:null,error:null},{data:null,error:{code:'PGRST202',message:'Could not find the function'}},{data:null,error:{message:'{"code":"42883","message":"function does not exist"}'}}]){
  const {error,seen}=await read({status:'blocked',attested});assert.equal(error,refused);assert.deepEqual([seen.asked,seen.diagnostics],[1,1]);
 }
 for(const [change,args] of [[{authorityKind:'benchmark-trial'},[]],[{},[undefined,{runId:1}]],[{},[undefined,undefined,true]]]){
  const {error,seen}=await read({status:'blocked',...change},...args);assert.equal(error,refused);assert.deepEqual([seen.asked,seen.diagnostics],[0,1]);
 }
});
