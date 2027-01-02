import test from 'node:test';
import assert from 'node:assert/strict';
import {unsolvedProblem,unsolvedStopDetail,SPENDING_STOP} from '../scripts/benchmark/native-run-policy.mjs';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';
import {deliveryPolicyDigest} from '../scripts/benchmark/delivery-plan.mjs';

// One pass of maintainDeliveryAuthorizations (lib/agents/development.ts), run as written against a database that
// answers its queries from a small set of rows. Which tasks the pass reads, which it leaves to the dispatcher, and
// which claimed dispatches it has checked is decided by the source itself and by the real pure helpers.
const source=readFileSync('lib/agents/development.ts','utf8');
const policy=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
const upkeepHelpers=modules()('@/lib/projects/delivery-upkeep');
const impediments=modules()('@/lib/projects/delivery-impediments');
const DISPATCH_CLAIMS_READ=Number(source.match(/^const DISPATCH_CLAIMS_READ=(\d+);$/m)?.[1]);
const compile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const APPROVAL_POSITION=vm.runInNewContext(compile(source.match(/^const APPROVAL_POSITION=[\s\S]*?;\n/m)[0])+';APPROVAL_POSITION');
const start=source.indexOf('export async function maintainDeliveryAuthorizations(){'),end=source.indexOf('\nasync function repository(task: AgentTask) {',start);
assert.ok(start>0&&end>start,'the upkeep is sliceable');
const ruleStart=source.indexOf('// How the claimed dispatch of a blocked task ended'),ruleEnd=source.indexOf('// Whether a task whose latest run the provider refused');
const judge=source.indexOf('async function standsOnFailure('),listing=source.indexOf('// The files of the failed operation that differ');
assert.ok(ruleStart>0&&listing>ruleStart&&judge>listing&&ruleEnd>judge,'the rule for repeated failures is sliceable');
const upkeepCode=compile(source.slice(ruleStart,listing)+source.slice(judge,ruleEnd)+source.slice(start,end).replace('export async function','async function'))+';maintainDeliveryAuthorizations';

// The pass runs on a clock of its own, so that what it reads first in a given minute is known.
const NOW=Date.UTC(2026,11,1,12,0,0),MINUTE=60_000;
const clock=now=>class extends Date{constructor(...args){if(args.length)super(...args);else super(now);}static now(){return now;}};
const past=new Date(NOW-3600_000).toISOString(),future=new Date(NOW+7200_000).toISOString();
const old=new Date(NOW-(policy.lostDispatchSeconds+120)*1000).toISOString(),young=new Date(NOW-(policy.lostDispatchSeconds-120)*1000).toISOString();
const delivery={deliveryAuthorization:{kind:'delivery-authorization-v1'}};
const needsOwner={state:'none',stale:false,capacity:null,snapshotHash:'h'.repeat(64),continuation:{eligible:false,reason:'window_expired',ownerDecisionRequired:true}};

// tasks: agent_tasks rows. approvals: newest first, as the pass orders them. coverage: true, false, or null when the
// standing authorization cannot be read. ungranted: ids of approvals for which nothing was granted. live: what the
// database answers about a task's authority (by task id; every other task needs a decision because its window ended).
// claims: the recorded dispatch claims of a task (by task id, newest first), or null when they cannot be read; impediment: the latest recorded one of a task (by task id). qualified: what
// the check of the running release answers (a commit, null, or an error it throws). ended: the tasks whose granted run
// the look finds over, or null when the repository cannot be read. runs: what the database knows about the granted runs
// of a task (by task id; an Error is a failed read). saved: the
// position a stopped task goes on from (by task id; an Error is a failed read). refused: the error a
// continuation meets; goingOn: the tasks that went on in the meantime.
// plans: the plan the newest approval of a task holds (by task id).
function pass({tasks,approvals,coverage=true,ungranted=[],lost=false,ended=[],runs={},limits=policy,now=NOW,live={},plans={},claims={},saved={},refused=null,goingOn=[],impediment={},qualified=null,release='c'.repeat(40),unpaid={},failures=[],words=[],changed=[],others={},spending=null}){
 const seen={failures:[],changes:[],held:[],compared:[],savedReads:[],statuses:null,live:[],proposed:[],continued:[],coverageAsked:0,lostChecks:[],runLooks:[],grantReads:[],impediments:[],named:[],claimReads:[],credit:[],spending:[],committed:[],releaseAsked:0};
 const answer=(table,calls)=>{
  const where=(kind,column)=>calls.find(call=>call[0]===kind&&call[1]===column)?.[2];
  if(table==='work_projects')return {data:[{id:'project',active_mission_id:'mission'}],error:null};
  if(table==='mission_assignments')return {data:tasks.map(task=>({id:task.id})),error:null};
  if(table==='agent_tasks'&&!where('in','status'))return {data:where('in','id').map(id=>tasks.find(task=>task.id===id)??{id,status:others[id]??'blocked'}),error:null};
  if(table==='agent_tasks'){seen.statuses=where('in','status');return {data:tasks.filter(task=>where('in','id').includes(task.id)&&seen.statuses.includes(task.status)).map(task=>structuredClone(task)),error:null};}
  if(table==='benchmark_native_spending_approvals'){
   const id=where('eq','id');
   if(id!==undefined){seen.named.push(id);return {data:approvals.filter(approval=>approval.id===id&&approval.task_id===where('eq','task_id')),error:null};}
   assert.ok(calls.find(call=>call[0]==='select')[1].includes(APPROVAL_POSITION),'every approval is read with the position its run starts from');
   return {data:approvals.filter(approval=>where('in','task_id').includes(approval.task_id)),error:null};
  }
  if(table==='project_events'){
   // The failure history belongs to the project: claims, recorded failures and the owner's words, newest first.
   assert.equal(where('eq','project_id'),'project');assert.equal(where('eq','data->>taskId'),undefined);
   const event=where('eq','event'),lists=Object.values(claims);
   const rows={developer_native_dispatch_claimed:lists.includes(null)?null:lists.flat().sort((a,b)=>b.created_at.localeCompare(a.created_at)),developer_native_dispatch_failed:failures,resume:words}[event];
   assert.ok(rows!==undefined,event);if(event==='developer_native_dispatch_claimed')seen.claimReads.push('project');
   return rows===null?{data:null,error:{message:'unavailable'}}:{data:rows.slice(0,calls.find(call=>call[0]==='limit')[1]),error:null};
  }
  throw Error('unexpected table '+table);
 };
 // The rows of a read hold the columns it selects (by the name it gives them), in the order it asks for (the rows of
 // this file are newest first).
 const shaped=(result,calls)=>{
  if(!result.data)return result;
  const columns=calls.find(call=>call[0]==='select')?.[1]??'*',order=calls.find(call=>call[0]==='order');
  const rows=order?.[1]==='created_at'&&order[2]?.ascending!==false?[...result.data].reverse():result.data;
  return {...result,data:rows.map(row=>columns==='*'?row:Object.fromEntries(columns.split(',').map(column=>column.split(':')[0]).filter(name=>name in row).map(name=>[name,row[name]])))};
 };
 const db={from:table=>{const calls=[];const q={select(columns){calls.push(['select',columns]);return q;},eq(column,value){calls.push(['eq',column,value]);return q;},
   in(column,values){calls.push(['in',column,[...values]]);return q;},is(){return q;},or(){return q;},order(column,options){calls.push(['order',column,options]);return q;},limit(count){calls.push(['limit',count]);return q;},
   returns:async()=>shaped(answer(table,calls),calls),maybeSingle:async()=>{const rows=shaped(answer(table,calls),calls);return {data:rows.data[0]??null,error:null};}};return q;},
  rpc:async(name,args)=>{
   if(name==='developer_delivery_capacity')return {data:{plan:plans[args.p_task]??null},error:null};
   if(name==='project_spending_hold'){seen.spending.push(args.p_project);if(spending instanceof Error)return {data:null,error:{message:spending.message}};return {data:spending,error:null};}
   assert.equal(name,'benchmark_lifecycle_live');seen.live.push(args.p_task);return {data:live[args.p_task]??needsOwner,error:null};}};
 const context={Date:clock(now),process:{env:{KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:release}},console:{warn(){},error(){},info(){}},
  getSupabaseAdminClient:()=>db,deliveryPolicy:{upkeep:limits},...upkeepHelpers,
  standingAuthorization:async()=>{seen.coverageAsked++;if(coverage===null)throw Error('standing authorization unavailable');return coverage?'authorization':null;},
  awaitsDecision:state=>state.state==='pending',awaitsAnnouncement:()=>false,announceLiveProposal:async()=>{},impedimentBacksOff:(latest,hash)=>impediments.impedimentBacksOff(latest,hash,now),
  latestImpediment:async(project,task)=>impediment[task]??null,
  commitOnStandingAuthorization:async(db,checks,owner,state)=>{seen.committed.push(state.taskId);},standingChecks:{},
  RUN_EVIDENCE_PENDING:impediments.RUN_EVIDENCE_PENDING,grantedRuns:async id=>{if(runs[id] instanceof Error)throw runs[id];return runs[id]??null;},
  endsWithDeployment:impediments.endsWithDeployment,qualifiedOrdinaryDevelopmentRelease:async()=>{seen.releaseAsked++;if(qualified instanceof Error)throw qualified;return qualified;},
  continueDelivery:async input=>{seen.continued.push(input.taskId);if(refused)throw refused;return {state:'continued'};},goesOn:async id=>goingOn.includes(id),
  movedPosition:impediments.movedPosition,DISPATCH_FAILURE_EVENT:impediments.DISPATCH_FAILURE_EVENT,failureSignature:impediments.failureSignature,repeatedFailures:impediments.repeatedFailures,standsStill:impediments.standsStill,unsolvedProblem,repeatedFailureHold:impediments.repeatedFailureHold,
  recordDispatchFailure:async(project,failure)=>{seen.failures.push({...failure});},recordConditionChange:async(project,failure,change)=>{seen.changes.push([failure.approvalId,{...change}]);},
  holdProject:async input=>{seen.held.push({...input});},changedOperationFiles:async(failure,to)=>{seen.compared.push([failure.releaseSha,to]);if(changed instanceof Error)throw changed;return changed;},stoppedPosition:async task=>{seen.savedReads.push(task);if(saved[task] instanceof Error)throw saved[task];return saved[task]??null;},
  prepareLifecycleOwnerProposal:async id=>{seen.proposed.push(id);return {state:'none',reasons:[]};},
  DISPATCH_CLAIMS_READ,APPROVAL_POSITION,DISPATCH_LOST_EVENT:impediments.DISPATCH_LOST_EVENT,
  impedimentOf:impediments.impedimentOf,LifecycleImpediment:impediments.LifecycleImpediment,databaseMessage:impediments.databaseMessage,
  creditStillMissing:async(task,project,approvalId,code)=>{seen.credit.push([task.id,project,approvalId,code]);if(unpaid[task.id] instanceof Error)throw unpaid[task.id];return unpaid[task.id]===true;},
  recordLifecycleImpediment:async input=>{seen.impediments.push([input.taskId,input.impediment.reason]);return true;},
  dispatchUngranted:async id=>{seen.grantReads.push(id);return ungranted.includes(id);},
  readTask:async id=>({...structuredClone(tasks.find(task=>task.id===id)),updated_at:'2026-12-01T00:00:00.000Z'}),
  recoverLostDispatch:async(approval,task)=>{seen.lostChecks.push([approval.id,task.id,task.status,task.updated_at]);return lost;},
  recoverEndedRun:async task=>{seen.runLooks.push([task.id,task.updated_at]);if(ended===null)throw Error('GitHub cannot be read');return ended.includes(task.id);}};
 return {seen,summary:vm.runInNewContext(upkeepCode,context)()};
}
const approval=(id,task,change={})=>({id,owner_id:'owner',task_id:task,project_id:'project',deadline:past,revoked_at:null,previous_developer_approval_id:'earlier',developer_authority:delivery,...change});
// A task with a granted run behind it that was decided again and now waits for the dispatch claim.
const waiting=(id,approvalId)=>({id,status:'dispatching',repository_full_name:'owner/repo',external:{developerApprovalId:approvalId,lifecycleProposalId:'proposal',attempted:true,issueNumber:7,
 receipt:{outcome:'BLOCKED',run_id:11},runUrl:'https://github.com/owner/repo/actions/runs/11'}});
const claimed=(id,approvalId,status,since=old)=>({id,status,repository_full_name:'owner/repo',external:{developerApprovalId:approvalId,developerDispatchSince:since,developerReleaseSha:'1'.repeat(40),
 lifecycleProposalId:'proposal',attempted:true,issueNumber:7}});

test('a task that awaits a dispatch claim is planned once its newest approval lapsed, only under the standing authorization',async()=>{
 const tasks=[waiting('t-wait','a-wait')],approvals=[approval('a-wait','t-wait')];
 const covered=pass({tasks,approvals});
 assert.deepEqual(await covered.summary.then(summary=>[summary.inspected,summary.acted]),[1,1]);
 assert.deepEqual([covered.seen.live,covered.seen.proposed],[['t-wait'],['t-wait']],'read like any other task, and its new plan prepared');
 // Without coverage, or when coverage cannot be read, the task stays as it is and nothing is read for it.
 for(const coverage of [false,null]){
  const other=pass({tasks,approvals,coverage});
  assert.deepEqual(await other.summary.then(summary=>[summary.inspected,summary.acted]),[0,0],String(coverage));
  assert.deepEqual([other.seen.live,other.seen.proposed,other.seen.impediments],[[],[],[]],String(coverage));
  assert.equal(other.seen.coverageAsked,1);
 }
 // Revoked: never, and coverage is not even asked.
 const revoked=pass({tasks,approvals:[approval('a-wait','t-wait',{revoked_at:past})]});
 await revoked.summary;
 assert.deepEqual([revoked.seen.live,revoked.seen.coverageAsked],[[],0]);
 // While the approval is live the task is the dispatcher's.
 const live=pass({tasks,approvals:[approval('a-wait','t-wait',{deadline:future})]});
 await live.summary;
 assert.deepEqual([live.seen.live,live.seen.proposed,live.seen.coverageAsked],[[],[],0]);
 // The newest approval decides, not an older lapsed one.
 const renewed=pass({tasks,approvals:[approval('a-new','t-wait',{deadline:future}),approval('a-wait','t-wait')]});
 await renewed.summary;
 assert.deepEqual(renewed.seen.live,[]);
});

test('the tasks the pass always read keep their gates',async()=>{
 const never={id:'t-first',status:'dispatching',repository_full_name:'owner/repo',external:{projectId:'project'}};
 const blocked={id:'t-blocked',status:'blocked',repository_full_name:'owner/repo',external:{developerApprovalId:'a-blocked',developerDispatchSince:old,attempted:true,receipt:{outcome:'BLOCKED',run_id:5}}};
 const flying={id:'t-flying',status:'dispatching',repository_full_name:'owner/repo',external:{developerApprovalId:'a-flying',developerDispatchSince:young,attempted:true}};
 const tasks=[never,blocked,flying],approvals=[approval('a-first','t-first',{deadline:future}),approval('a-blocked','t-blocked'),approval('a-flying','t-flying',{deadline:future})];
 const h=pass({tasks,approvals,coverage:false});
 await h.summary;
 assert.deepEqual(h.seen.statuses,['blocked','dispatching','submitted']);
 assert.deepEqual(h.seen.live.sort(),['t-blocked','t-first'],'a blocked task and a task that never started; a claimed dispatch in flight is nobody\'s but the dispatcher\'s');
 assert.deepEqual(h.seen.lostChecks,[]);
 // A task that never started and whose first approval lapsed: only under coverage.
 const lapsed=pass({tasks:[never],approvals:[approval('a-first','t-first')],coverage:false});
 await lapsed.summary;
 assert.deepEqual(lapsed.seen.live,[]);
 const lapsedCovered=pass({tasks:[never],approvals:[approval('a-first','t-first')],coverage:true});
 await lapsedCovered.summary;
 assert.deepEqual(lapsedCovered.seen.live,['t-first']);
 // The awaiting-claim gate sits before anything is read or prepared for the task, and coverage is read in one place.
 const upkeep=source.slice(start,end),loop=upkeep.slice(upkeep.indexOf('for(const task of tasks.data){'));
 const gate=loop.indexOf("if(task.status==='dispatching'&&!firstRunCandidate(task.external)&&(authority.revoked_at!==null||Date.parse(authority.deadline)>Date.now()||await coverage(authority)!==true))continue;");
 assert.ok(gate>0&&gate<loop.indexOf('summary.inspected++;')&&gate<loop.indexOf("'benchmark_lifecycle_live'"));
 assert.equal(upkeep.split('standingAuthorization(').length-1,1);
});

test('a claimed dispatch that stayed silent is checked by the pass, dispatching or submitted, lapsed or not',async()=>{
 const tasks=[claimed('t-sub','a-sub','submitted'),claimed('t-dis','a-dis','dispatching'),claimed('t-granted','a-granted','submitted'),claimed('t-young','a-young','submitted',young),
  claimed('t-other','a-other','submitted'),claimed('t-foreign','a-foreign','dispatching'),{...claimed('t-blocked','a-blocked','blocked'),external:{...claimed('t-blocked','a-blocked','blocked').external,receipt:{outcome:'BLOCKED',run_id:5}}}];
 const approvals=[approval('a-sub','t-sub'),approval('a-dis','t-dis',{deadline:future}),approval('a-granted','t-granted',{deadline:future}),approval('a-young','t-young',{deadline:future}),
  approval('a-other','t-other',{developer_authority:{retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1'}}}),approval('a-foreign','t-elsewhere'),approval('a-blocked','t-blocked')];
 const h=pass({tasks,approvals,ungranted:['a-sub','a-dis','a-other','a-foreign'],limits:{...policy,maxActionsPerPass:5}});
 const summary=await h.summary;
 assert.deepEqual(h.seen.lostChecks.sort(),[['a-dis','t-dis','dispatching','2026-12-01T00:00:00.000Z'],['a-sub','t-sub','submitted','2026-12-01T00:00:00.000Z']],
  'the approval the task names, and the task row read again in full');
 assert.deepEqual(h.seen.grantReads.sort(),['a-dis','a-granted','a-sub'],'the database answers first; only a delivery approval of this task is asked about');
 assert.deepEqual(h.seen.named.sort(),['a-dis','a-foreign','a-granted','a-other','a-sub']);
 assert.deepEqual(h.seen.runLooks,[['t-granted','2026-12-01T00:00:00.000Z']],'the granted run is looked at once, with the task row read again in full');
 // None of them is planned in the same pass: only the blocked task is read as before.
 assert.deepEqual(h.seen.live,['t-blocked']);
 assert.equal(summary.inspected,3);
});

test('granted dispatches that stayed silent are looked at under a bound of their own, in rotation, and a recorded end counts',async()=>{
 const count=policy.maxActionsPerPass*2+1;
 const tasks=Array.from({length:count},(_,index)=>claimed('t'+index,'a'+index,'submitted')),approvals=tasks.map((task,index)=>approval('a'+index,task.id));
 const looked=new Set();
 for(let minute=0;minute<count;minute++){
  const h=pass({tasks,approvals,now:NOW+minute*MINUTE});const summary=await h.summary;
  assert.equal(h.seen.runLooks.length,policy.maxActionsPerPass,'at most the policy\'s actions per pass');
  assert.deepEqual([summary.inspected,summary.acted,h.seen.lostChecks.length],[0,0,0],'a run in flight is nothing to act on');
  for(const [id] of h.seen.runLooks)looked.add(id);
 }
 assert.equal(looked.size,count,'every one is looked at over the following passes');
 // The two bounds are separate: a full row of granted runs keeps no ungranted dispatch from its check, and the other way round.
 const both=pass({tasks:[...tasks,...tasks.map((task,index)=>claimed('u'+index,'ua'+index,'submitted'))],approvals:[...approvals,...tasks.map((task,index)=>approval('ua'+index,'u'+index))],ungranted:tasks.map((task,index)=>'ua'+index)});
 await both.summary;
 assert.deepEqual([both.seen.runLooks.length,both.seen.lostChecks.length],[policy.maxActionsPerPass,policy.maxActionsPerPass]);
 // An end that was recorded is an action. A repository that cannot be read is a warning, and the pass goes on.
 const over=pass({tasks:tasks.slice(0,1),approvals,ended:['t0']});assert.deepEqual(await over.summary.then(summary=>[summary.acted,summary.advanced]),[1,1]);
 const dark=pass({tasks:[tasks[0],claimed('t-lost','a-lost','submitted')],approvals:[approvals[0],approval('a-lost','t-lost')],ungranted:['a-lost'],ended:null,lost:true});
 assert.deepEqual([(await dark.summary).acted,dark.seen.lostChecks.length],[1,1]);
});

test('the checks of one pass are bounded, and a dispatch found lost is counted',async()=>{
 const count=policy.maxActionsPerPass+2;
 const tasks=Array.from({length:count},(_,index)=>claimed('t'+index,'a'+index,'submitted'));
 const approvals=tasks.map((task,index)=>approval('a'+index,task.id));
 const h=pass({tasks,approvals,ungranted:approvals.map(row=>row.id),lost:true});
 const summary=await h.summary;
 assert.equal(h.seen.lostChecks.length,policy.maxActionsPerPass);
 assert.deepEqual([summary.inspected,summary.acted],[policy.maxActionsPerPass,policy.maxActionsPerPass]);
 // Granted runs in flight use none of the bound: every ungranted one behind them is still reached.
 const granted=Array.from({length:count},(_,index)=>claimed('g'+index,'ga'+index,'submitted'));
 const mixed=pass({tasks:[...granted,claimed('t-last','a-last','submitted')],approvals:[...granted.map((task,index)=>approval('ga'+index,task.id)),approval('a-last','t-last')],ungranted:['a-last']});
 await mixed.summary;
 assert.deepEqual(mixed.seen.lostChecks.map(check=>check[0]),['a-last']);
});

test('a dispatch that cannot be decided yet never keeps the others from being checked',async()=>{
 // More silent, ungranted claims than one pass checks, none of which can be decided: over the following passes
 // every one of them is checked, and no pass checks more than its bound.
 const count=policy.maxActionsPerPass*2+1;
 const tasks=Array.from({length:count},(_,index)=>claimed('t'+index,'a'+index,index%2?'submitted':'dispatching'));
 const approvals=tasks.map((task,index)=>approval('a'+index,task.id));
 const checked=new Set(),perPass=[];
 for(let minute=0;minute<count;minute++){
  const h=pass({tasks,approvals,ungranted:approvals.map(row=>row.id),lost:false,now:NOW+minute*MINUTE});
  const summary=await h.summary;
  assert.equal(summary.acted,0,'nothing is recorded for a dispatch that is not lost');
  perPass.push(h.seen.lostChecks.map(check=>check[0]));
  for(const [id] of h.seen.lostChecks)checked.add(id);
 }
 assert.ok(perPass.every(ids=>ids.length===policy.maxActionsPerPass&&new Set(ids).size===ids.length),'each pass checks its bound, each dispatch once');
 assert.notDeepEqual(perPass[0],perPass[1],'the next minute starts with another dispatch');
 assert.equal(checked.size,count,'every silent dispatch was checked');
 // Already within the passes it takes to go round once.
 const round=new Set(perPass.slice(0,Math.ceil(count/policy.maxActionsPerPass)+policy.maxActionsPerPass).flat());
 assert.equal(round.size,count);
});

test('a blocked task whose claimed approval allows no further run is planned in the pass that reads it',async()=>{
 // The plan's runs are used up by a dispatch that was claimed and never granted. The approval is still live and its
 // capacity guaranteed, but nothing can be sent for it again.
 const asks=approvalId=>({state:'authorized',stale:false,snapshotHash:'h'.repeat(64),capacity:{approvalId,consumed:false,guaranteed:true},
  continuation:{eligible:false,reason:'max_dispatches_reached',ownerDecisionRequired:true}});
 const stopped=(id,approvalId)=>({...claimed(id,approvalId,'blocked'),external:{...claimed(id,approvalId,'blocked').external,
  dispatchStop:{kind:'infrastructure',continuable:true,phase:'dispatch',approvalId,claimedAt:old,releaseSha:'1'.repeat(40),detail:'lost'}}});
 const tasks=[stopped('t-stopped','a-stopped')],approvals=[approval('a-stopped','t-stopped',{deadline:future})];
 const h=pass({tasks,approvals,live:{'t-stopped':asks('a-stopped')}});
 assert.deepEqual(await h.summary.then(summary=>[summary.inspected,summary.acted]),[1,1]);
 assert.deepEqual([h.seen.live,h.seen.proposed,h.seen.continued],[['t-stopped'],['t-stopped'],[]],'its new plan is prepared now, not when the window ends');
 assert.deepEqual(h.seen.lostChecks,[],'a blocked task is not checked for a lost dispatch again');
 // The claim must be the one of the approval the database speaks about: after a later decision the saved claim is
 // gone, and an approval that was never claimed is still the dispatcher's.
 const later=pass({tasks,approvals:[approval('a-later','t-stopped',{deadline:future}),...approvals],live:{'t-stopped':asks('a-later')}});
 await later.summary;
 assert.deepEqual([later.seen.live,later.seen.proposed],[['t-stopped'],[]]);
 const unclaimed={id:'t-unclaimed',status:'blocked',repository_full_name:'owner/repo',external:{developerApprovalId:'a-unclaimed',lifecycleProposalId:'proposal',attempted:true,issueNumber:7,receipt:{outcome:'BLOCKED',run_id:11}}};
 const waits=pass({tasks:[unclaimed],approvals:[approval('a-unclaimed','t-unclaimed',{deadline:future})],live:{'t-unclaimed':asks('a-unclaimed')}});
 await waits.summary;
 assert.deepEqual([waits.seen.live,waits.seen.proposed],[['t-unclaimed'],[]]);
 // What the database allows under the same decision is continued as before.
 const next=pass({tasks,approvals,live:{'t-stopped':{...asks('a-stopped'),continuation:{eligible:true,reason:'lost_dispatch',ownerDecisionRequired:false,previousReleaseSha:'1'.repeat(40)}}}});
 // Only what brought the task further counts as an advance; what was only tried does not.
 assert.deepEqual([(await next.summary).advanced,(await h.summary).advanced],[1,0]);
 assert.deepEqual([next.seen.continued,next.seen.proposed],[['t-stopped'],[]]);
 const refused=pass({tasks,approvals,refused:new impediments.LifecycleImpediment('continuation_failed'),live:{'t-stopped':{...asks('a-stopped'),continuation:{eligible:true,reason:'lost_dispatch',ownerDecisionRequired:false,previousReleaseSha:'1'.repeat(40)}}}});
 assert.deepEqual(await refused.summary.then(summary=>[summary.acted,summary.advanced,refused.seen.continued]),[1,0,['t-stopped']]);
});

test('under the standing authorization the next run is sized by the policy this server runs',async()=>{
 // A release that changes the policy finds a plan of the former one: decided, with runs left after a stop that may be
 // continued, or still a proposal that nobody decided. Either would give the next run the former caps.
 const current={policyDigest:deliveryPolicyDigest(JSON.parse(readFileSync('config/delivery-policy.json','utf8')))},former={policyDigest:'0'.repeat(64)};
 const blocked=id=>({id,status:'blocked',repository_full_name:'owner/repo',external:{developerApprovalId:'a-'+id,developerDispatchSince:old,attempted:true,receipt:{outcome:'BLOCKED',run_id:5}}});
 const tasks=[blocked('t')],approvals=[approval('a-t','t',{consumed_at:old})];
 const continuable={state:'none',stale:false,proposal:null,capacity:{approvalId:'a-t',consumed:true},snapshotHash:'h'.repeat(64),taskId:'t',
  continuation:{eligible:true,reason:'infrastructure',ownerDecisionRequired:false,previousReleaseSha:'1'.repeat(40)}};
 const undecided=plan=>({state:'pending',stale:false,proposal:{id:'p',proposal:{proposed:{delivery:plan}}},capacity:{approvalId:'a-t',consumed:true},snapshotHash:'h'.repeat(64),taskId:'t',
  continuation:{eligible:false,reason:'stop_reason_terminal',ownerDecisionRequired:true}});
 const steps=async options=>{const h=pass({tasks,approvals,...options});await h.summary;return [h.seen.continued,h.seen.proposed,h.seen.committed];};
 assert.deepEqual(await steps({live:{t:continuable},plans:{t:former}}),[[],['t'],[]],'a decided plan of the former policy gives no further run');
 assert.deepEqual(await steps({live:{t:undecided(former)}}),[[],['t'],[]],'nor is its proposal committed');
 // A plan of this policy goes on as before, and so does one whose policy cannot be read.
 for(const plan of [current,{},null]){
  assert.deepEqual(await steps({live:{t:continuable},plans:{t:plan}}),[['t'],[],[]],JSON.stringify(plan));
  assert.deepEqual(await steps({live:{t:undecided(plan)}}),[[],[],['t']],JSON.stringify(plan));
 }
 // Without the standing authorization, or while it cannot be read, the owner's decision and the owner's proposal stand.
 for(const coverage of [false,null]){
  assert.deepEqual(await steps({live:{t:continuable},plans:{t:former},coverage}),[['t'],[],[]],String(coverage));
  assert.deepEqual(await steps({live:{t:undecided(former)},coverage}),[[],[],[]],String(coverage));
 }
});

// Saved positions as approvals record them: the commit a first run starts from, the clean boundary a run leaves that
// changed nothing, source saved in the middle of a phase, and a finished candidate that waits for its review.
const hex=character=>character.repeat(40);
const start0={kind:'first-run-baseline',version:'1',checkpointSha:hex('b')};
const untouched={kind:'native-unverified-wip',version:'2',checkpointSha:hex('e'),completedSha:hex('b'),treeSha:hex('0'),phase:'implementation'};
const unfinished=(tree='1')=>({...untouched,version:'1',treeSha:hex(tree)});
const candidate=(action='review',sha='f')=>({...untouched,completedSha:hex(sha),treeSha:hex('2'),phase:action==='verification'?'implementation':action,nextAction:action});

test('two approvals start from the same saved position only while source, phase and next step are the same',()=>{
 const {samePosition,movedPosition}=impediments;
 const same=[[start0,start0],[start0,untouched],[untouched,start0],[unfinished(),unfinished()],[candidate(),{...candidate(),checkpointSha:hex('9')}]];
 for(const [a,b] of same)assert.deepEqual([samePosition(a,b),movedPosition(a,b)],[true,false],JSON.stringify([a,b]));
 const moved=[[start0,{...start0,checkpointSha:hex('a')}],[start0,unfinished()],[unfinished('1'),unfinished('3')],[untouched,candidate()],[candidate('review'),candidate('final-review')],
  [candidate('review','f'),candidate('review','a')],[candidate('verification'),candidate('review')]];
 for(const pair of moved)for(const [a,b] of [pair,[pair[1],pair[0]]])assert.deepEqual([samePosition(a,b),movedPosition(a,b)],[false,true],JSON.stringify([a,b]));
 // What is not recorded equals nothing, not even itself, and shows no progress either.
 for(const unknown of [null,undefined,{},{...start0,checkpointSha:null},{...candidate(),treeSha:null},{...candidate(),phase:null}]){
  assert.equal(samePosition(unknown,unknown),false,JSON.stringify(unknown));
  for(const [a,b] of [[unknown,unknown],[unknown,candidate()],[candidate(),unknown]])assert.equal(movedPosition(a,b),false,JSON.stringify([a,b]));
 }
});

test('the position a stopped task goes on from is read like the next approval records it',async()=>{
 const from=source.indexOf('async function stoppedPosition('),text=source.slice(from,source.indexOf('\n}\n',from)+3);
 const record={kind:'native-unverified-wip',version:2,checkpointSha:hex('e'),completedCheckpointSha:hex('f'),sourceTreeSha:hex('2'),phase:'repair',runId:'5',lastCompleted:{checkpointSha:hex('f'),adaptiveRepair:{nextAction:'review'}}};
 for(const checkpoint of [record,{...record,lastCompleted:null},{kind:'first-run-baseline',version:1,checkpointSha:hex('b'),runId:''}]){
  const read=await vm.runInNewContext(compile(text)+';stoppedPosition',{authenticatedLifecycleCheckpoint:async id=>{assert.equal(id,'t');return {checkpoint};}})('t');
  // What the database answers for the same fields of an approval that holds this checkpoint.
  const recorded=Object.fromEntries(APPROVAL_POSITION.split(',').map(part=>{const name=part.slice(0,part.indexOf(':'));
   const value=part.slice(name.length+1).split(/->>?/).reduce((at,key)=>at?.[key],{developer_authority:{checkpoint}});return [name,value===undefined||value===null?null:String(value)];}));
  assert.deepEqual({...read},recorded);assert.equal(impediments.samePosition(read,recorded),true);
 }
});

test('a step that failed because the task went on in the meantime is no impediment',async()=>{
 const {LifecycleImpediment}=impediments,tasks=[claimed('t','a1','blocked')],approvals=[approval('a1','t',{consumed_at:past})];
 const live={t:{...needsOwner,continuation:{eligible:true,previousReleaseSha:'1'.repeat(40)}}},refused=new LifecycleImpediment('continuation_refused',{cause:'authority_current'});
 for(const [goingOn,recorded] of [[[],[['t','continuation_refused']]],[['t'],[]],[['other'],[['t','continuation_refused']]]]){
  const h=pass({tasks,approvals,live,refused,goingOn});await h.summary;
  assert.deepEqual([h.seen.continued,h.seen.impediments],[['t'],recorded],String(goingOn));
 }
});

test('an impediment that a deployment ends is tried again as soon as production runs the head of main',async()=>{
 const release='c'.repeat(40),hash='h'.repeat(64);
 const tasks=['t1','t2'].map((id,index)=>({...claimed(id,'a'+(index+1),'blocked')})),approvals=tasks.map((task,index)=>approval('a'+(index+1),task.id));
 const recorded=(reason,change={})=>({created_at:new Date(NOW-MINUTE).toISOString(),data:{reason,snapshotHash:hash,attempt:1,...change}});
 const both=row=>({t1:row,t2:row});
 const run=async(impediment,qualified,change={})=>{const h=pass({tasks,approvals,impediment,qualified,...change});await h.summary;return [h.seen.proposed.length,h.seen.releaseAsked];};
 assert.deepEqual(await run(both(recorded('release_unqualified')),null),[0,1],'production is still behind: both tasks wait, and it was asked once');
 for(const reason of ['release_unqualified','standing_release_unqualified'])
  assert.deepEqual(await run(both(recorded(reason)),release),[2,1],reason+': production runs the head of main, and neither waits for its delay');
 assert.deepEqual(await run(both(recorded('release_unqualified')),Error('unreachable')),[0,1],'an unread answer is no release');
 assert.deepEqual(await run(both(recorded('evidence_unavailable')),release),[0,0],'every other impediment keeps its delay, and nothing is asked for it');
 assert.deepEqual(await run(both(recorded('release_unqualified',{snapshotHash:'f'.repeat(64)})),null),[2,0],'another state than the recorded one is tried at once');
 // The decision of a prepared plan waits, and is made, by the same rule.
 const pending=Object.fromEntries(tasks.map(task=>[task.id,{state:'pending',taskId:task.id,stale:false,snapshotHash:hash,proposal:{},capacity:null,continuation:null}]));
 for(const [qualified,committed] of [[null,[]],[release,['t1','t2']]]){
  const h=pass({tasks,approvals,live:pending,impediment:both(recorded('release_unqualified')),qualified});await h.summary;
  assert.deepEqual(h.seen.committed,committed);
 }
});

test('the wait for what an ended run left is over as soon as the database has recorded it',async()=>{
 const hash='h'.repeat(64),recorded=(minutes,change={})=>({t1:{created_at:new Date(NOW-minutes*MINUTE).toISOString(),data:{reason:'run_evidence_pending',snapshotHash:hash,attempt:1,...change}}});
 const tasks=[claimed('t1','a1','blocked')],approvals=[approval('a1','t1')];
 const tried=async(impediment,latest)=>{const h=pass({tasks,approvals,impediment,runs:{t1:latest instanceof Error?latest:latest===undefined?null:{latest,withoutRecord:[]}}});await h.summary;return h.seen.proposed.length;};
 const run=recorded=>({approvalId:'a1',runId:'9',recorded,withoutRecord:false});
 assert.equal(await tried(recorded(1),run(false)),0,'the run may only be late');
 assert.equal(await tried(recorded(1),run(true)),1,'recorded: tried at once');
 assert.equal(await tried(recorded(1),Error('unreachable')),0,'an unread answer keeps the delay');
 assert.equal(await tried(recorded(1),undefined),0,'and so does a database from before this knowledge');
 // The delay itself still ends the wait, and another state than the recorded one is tried at once.
 assert.equal(await tried(recorded(policy.proposalRetrySeconds/60),run(false)),1);
 assert.equal(await tried(recorded(1,{snapshotHash:'f'.repeat(64)}),run(false)),1);
});

// The failure that repeated for hours on production: the same words five times, each run on its own approval.
const ENVIRONMENT='NATIVE_HOST_DENIED: deterministic verification infrastructure failed before candidate tests: preparation: Error: Refusing to hide candidate artifacts';
const RELEASE='c'.repeat(40);
const stopped=(id,approvalId,{detail=ENVIRONMENT,phase='verification',stop='infrastructure'}={})=>({...claimed(id,approvalId,'blocked'),external:{...claimed(id,approvalId,'blocked').external,
 runUrl:'https://github.com/owner/repo/actions/runs/5',receipt:{outcome:'BLOCKED',run_id:5,stop,stopDetail:{kind:stop,phase,detail}}}});
const claimOf=(approvalId,minutes,taskId='t',releaseSha=RELEASE)=>({data:{approvalId,taskId,releaseSha},created_at:new Date(NOW-minutes*MINUTE).toISOString()});
const failureOf=(approvalId,minutes,{detail=ENVIRONMENT,phase='verification',kind='infrastructure',moved=false,taskId='t',releaseSha=RELEASE}={})=>({created_at:new Date(NOW-minutes*MINUTE).toISOString(),
 data:{taskId,approvalId,kind,phase,cause:detail,signature:impediments.failureSignature(kind,phase,detail),moved,releaseSha,runUrl:null}});
const next={t:{...needsOwner,continuation:{eligible:true,reason:'infrastructure',ownerDecisionRequired:false,previousReleaseSha:RELEASE}}};
const judged=async options=>{const h=pass({live:next,approvals:[approval('a2','t',{consumed_at:past,...candidate()}),approval('a1','t',{consumed_at:past,...candidate()})],tasks:[stopped('t','a2')],...options});await h.summary;
 return {...h.seen,went:h.seen.continued.length+h.seen.proposed.length};};

test('a transient failure is followed at once by one retry; the same failure again stops the project with its cause',async()=>{
 const first=await judged({tasks:[stopped('t','a1')],claims:{t:[claimOf('a1',5)]}});
 assert.deepEqual([first.went,first.held],[1,[]],'the first one may be transient');
 assert.deepEqual(first.failures.map(failure=>[failure.approvalId,failure.phase,failure.moved,failure.releaseSha,failure.cause]),[['a1','verification',false,RELEASE,ENVIRONMENT]],'and is recorded, whatever follows');
 const second=await judged({claims:{t:[claimOf('a2',5),claimOf('a1',60)]},failures:[failureOf('a1',50)]});
 assert.deepEqual([second.went,second.live,second.impediments,second.held.length],[0,[],[],1],'nothing is read, prepared or dispatched');
 const [held]=second.held;
 assert.match(held.blocker,/testing environment failed before any test of the project ran, 2 times in the same way: .*Refusing to hide candidate artifacts/);
 assert.match(held.progress,new RegExp('commit '+'f'.repeat(12)));assert.match(held.next,/finished code is kept and is not written again.*Nothing is tried again before that.*continue/s);
 // However often the pass runs again, it stays so, without another record.
 const again=await judged({claims:{t:[claimOf('a2',5),claimOf('a1',60)]},failures:[failureOf('a2',4),failureOf('a1',50)],now:NOW+600*MINUTE});
 assert.deepEqual([again.went,again.failures],[0,[]]);
 // A history that cannot be read is no permission.
 assert.equal((await judged({claims:{t:null}})).went,0);
});

test('no new dispatch, task, restart or unrelated release starts the count again',async()=>{
 // Another task of the project with an approval of its own.
 const other=await judged({tasks:[stopped('t','a2')],claims:{t:[claimOf('a2',5)],old:[claimOf('b1',90,'old')]},failures:[failureOf('b1',80,{taskId:'old'})]});
 assert.deepEqual([other.went,other.held.length],[0,1]);
 // Another release that changed nothing the operation runs on, or one that cannot be compared.
 for(const changed of [[],Error('GitHub cannot be read')]){
  const release=await judged({release:'d'.repeat(40),changed,claims:{t:[claimOf('a2',5),claimOf('a1',60)]},failures:[failureOf('a1',50)]});
  assert.deepEqual([release.went,release.held.length,release.compared],[0,1,[[RELEASE,'d'.repeat(40)]]]);
 }
 // Another failure in between hides nothing, a dispatch without a record neither; a success ends the row.
 const three=[claimOf('a2',5),claimOf('x',30),claimOf('a1',60)];
 assert.equal((await judged({claims:{t:three},failures:[failureOf('x',25,{detail:'other',phase:'review'}),failureOf('a1',50)]})).went,0);
 assert.equal((await judged({claims:{t:three},failures:[failureOf('a1',50)]})).went,0);
 assert.equal((await judged({claims:{t:[claimOf('a2',5),claimOf('a1',60)],done:[claimOf('x',30,'done')]},failures:[failureOf('a1',50)],others:{done:'ready'}})).went,1);
 // New code does not repair a testing environment that fails before it looks at the code; for any other failure it is progress.
 const moved={saved:{t:candidate('final-review','a')},claims:{t:[claimOf('a2',5),claimOf('a1',60)]}};
 assert.equal((await judged({...moved,failures:[failureOf('a1',50)]})).went,0);
 const work={detail:'The run used its time',phase:'implementation'};
 const progress=await judged({...moved,tasks:[stopped('t','a2',{...work,stop:'run_time_exhausted'})],failures:[failureOf('a1',50,{...work,kind:'run_time_exhausted'})]});
 assert.deepEqual([progress.went,progress.failures[0].moved],[1,true]);
});

test('a corrected cause or the owner\'s word buys exactly one further attempt',async()=>{
 const claims={t:[claimOf('a2',30),claimOf('a1',60)]},failures=[failureOf('a2',25),failureOf('a1',50)],release='d'.repeat(40),changed=['scripts/project-sandbox.mjs'];
 const corrected=await judged({claims,failures,release,changed});
 assert.deepEqual([corrected.went,corrected.held],[1,[]]);
 assert.deepEqual(corrected.changes,[['a2',{by:'release',fromRelease:RELEASE,toRelease:release,files:changed}]],'what changed is recorded');
 // That attempt failed in the same way on the corrected release: it stops again at once.
 const third=await judged({tasks:[stopped('t','a3')],approvals:[approval('a3','t',{consumed_at:past,...candidate()})],release,claims:{t:[claimOf('a3',5,'t',release),...claims.t]},failures});
 assert.deepEqual([third.went,third.held.length],[0,1]);assert.match(third.held[0].blocker,/3 times/);
 const word=minutes=>({data:{},created_at:new Date(NOW-minutes*MINUTE).toISOString()});
 assert.deepEqual([(await judged({claims,failures,words:[word(1)]})).went,(await judged({claims,failures,words:[word(40)]})).went],[1,0],'only a word after the latest failure');
});

test('a problem that two repairs did not solve stops the project at once, and only another check or the owner allows one more',async()=>{
 const claims={t:[claimOf('a1',5)]},release='d'.repeat(40);
 const run=(defect,more={})=>judged({tasks:[stopped('t','a1',{detail:'NATIVE_REPAIR_NO_PROGRESS: '+unsolvedStopDetail(defect,'#model cannot be seen or used'),phase:'repair',stop:'no_progress'})],
  approvals:[approval('a1','t',{consumed_at:past,...candidate()})],claims,...more});
 const application=await run('application');
 assert.deepEqual([application.went,application.held.length],[0,1]);
 assert.match(application.held[0].blocker,/^Two repairs did not solve the same problem: #model cannot be seen or used/);assert.match(application.held[0].next,/exactly one new attempt.*continue/);
 const check=await run('verification');
 assert.match(check.held[0].blocker,/automatic check looks wrong, not the project/);assert.match(check.held[0].next,/it was not changed and nothing was accepted/);
 // The saved work of the failed run is no progress that would allow another one.
 assert.equal((await run('application',{saved:{t:candidate('repair','a')}})).went,0);
 assert.equal((await run('application',{release,changed:['scripts/project-perception.mjs']})).went,1);
 const {operationFile}=impediments,failure={kind:'no_progress',phase:'repair',cause:unsolvedStopDetail('application','x')};
 assert.ok(operationFile(failure,'scripts/project-perception.mjs'));
 for(const path of ['scripts/benchmark/native-development-host.mjs','config/delivery-policy.json','lib/projects/worker.ts'])assert.ok(!operationFile(failure,path),path);
 const word=minutes=>({data:{},created_at:new Date(NOW-minutes*MINUTE).toISOString()});
 assert.equal((await run('application',{failures:[failureOf('a1',4,{detail:unsolvedStopDetail('application','x'),phase:'repair',kind:'no_progress'})],words:[word(1)]})).went,1);
});

test('failures that say something else each time still end after three runs that changed nothing',async()=>{
 const claims={t:[claimOf('a2',5),claimOf('a1',60),claimOf('a0',90)]},say=detail=>({detail,phase:'repair',kind:'no_progress'});
 const run=failures=>judged({tasks:[stopped('t','a2',{detail:'third words',phase:'repair',stop:'no_progress'})],claims,failures});
 const held=await run([failureOf('a1',50,say('second words')),failureOf('a0',80,say('first words'))]);
 assert.equal(held.went,0);assert.match(held.held[0].blocker,/3 runs in a row brought the work no further.*third words/);
 assert.equal((await run([failureOf('a1',50,{...say('second words'),moved:true}),failureOf('a0',80,say('first words'))])).went,1);
});

test('the parts of a failure that differ by occurrence do not make it another one, and only files of the operation correct it',()=>{
 const {failureSignature:sign,operationFile,repeatedFailures}=impediments;
 assert.equal(sign('infrastructure','verification','failed at /tmp/a1B2/x for a94185bfcaf0 after 12s'),sign('infrastructure','verification','failed at /tmp/zz9/y for d62881438be1 after 340s'));
 assert.notEqual(sign('infrastructure','verification','disk full'),sign('infrastructure','verification','port in use'));
 const environment={kind:'infrastructure',phase:'verification',cause:ENVIRONMENT};
 for(const [path,own] of [['scripts/project-sandbox.mjs',true],['scripts/benchmark/native-development-host.mjs',true],['.github/workflows/autonomous-development.yml',true],['lib/chat/local-katie.ts',false],['tests/x.test.mjs',false],['docs/a.md',false]])
  assert.equal(operationFile(environment,path),own,path);
 const coding={kind:'no_progress',phase:'repair',cause:'x'};
 for(const [path,own] of [['scripts/benchmark/native-run-policy.mjs',true],['config/delivery-policy.json',true],['lib/projects/worker.ts',false],['supabase/migrations/1.sql',false],['scripts/ci/x.mjs',false]])assert.equal(operationFile(coding,path),own,path);
 assert.equal(operationFile({kind:'infrastructure',phase:'dispatch',cause:'lost'},'docs/a.md'),true,'a dispatch is bound to the commit');
 assert.deepEqual(repeatedFailures([]),{same:0,fruitless:0});
});

// The guard of authenticatedLifecycleCheckpoint, up to the point where the latest checkpoint is read.
const guardStart=source.indexOf('export async function authenticatedLifecycleCheckpoint('),guardEnd=source.indexOf(" let releaseSha='';",guardStart);
const lapsedHelper=(()=>{const from=source.indexOf('function awaitsLapsedClaim(');return from<0?'':source.slice(from,source.indexOf('\n}\n',from)+3);})();
const guardCode=compile(lapsedHelper+source.slice(guardStart,guardEnd).replace('export async function','async function')+" return 'checkpoint is read';}")+';authenticatedLifecycleCheckpoint';
function guard(task,stable){
 const snapshot={authorityKind:'ordinary-developer',approvalId:'leaf',expiredUnusedRenewal:null,stable,snapshot:{approval:{trial_id:null}}};
 const db={from:()=>{const q={select(){return q;},eq(){return q;},maybeSingle:async()=>({data:{id:'project'},error:null})};return q;},rpc:async()=>({data:snapshot,error:null})};
 return vm.runInNewContext(guardCode,{readTask:async()=>task,getDevelopmentProjectContext:async()=>({projectId:'project'}),getSupabaseAdminClient:()=>db,github:()=>({}),
  grantedRuns:async()=>null,unrecordedRunStart:()=>null,firstRunEvidence:async()=>null,...upkeepHelpers})('task');
}
const leaf=(change={},checkpoint={})=>({approval:{id:'leaf',consumed:false,revoked:false,deadline:Date.now()-60_000,...change},checkpoint:{dispatchClaimed:false,...checkpoint}});
const resting=(external={})=>({id:'task',status:'dispatching',repository_full_name:'owner/repo',external:{developerApprovalId:'leaf',attempted:true,receipt:{outcome:'BLOCKED',run_id:11},...external}});

test('the checkpoint of a dispatching task whose awaited claim lapsed is authenticated like that of a blocked one',async()=>{
 assert.equal(await guard(resting(),leaf()),'checkpoint is read');
 assert.equal(await guard({...resting(),status:'blocked'},leaf({deadline:Date.now()+60_000})),'checkpoint is read','a blocked task as before');
 const refused=/A blocked original development task or exact expired unused renewal is required/;
 // Every other dispatching task is still refused: its approval can still be claimed, was claimed, used or revoked,
 // or is not the one the task waits for.
 await assert.rejects(guard(resting(),leaf({deadline:Date.now()+60_000})),refused,'a live approval');
 await assert.rejects(guard(resting(),leaf({},{dispatchClaimed:true})),refused,'a claimed approval');
 await assert.rejects(guard(resting(),leaf({consumed:true})),refused,'a consumed approval');
 await assert.rejects(guard(resting(),leaf({revoked:true})),refused,'a revoked approval');
 await assert.rejects(guard(resting({developerApprovalId:'older'}),leaf()),refused,'another approval than the newest');
 await assert.rejects(guard(resting({developerDispatchSince:old}),leaf()),refused,'a claim that was made');
 await assert.rejects(guard(resting(),leaf({deadline:String(Date.now()-60_000)})),refused,'a deadline that is no time');
 await assert.rejects(guard(resting(),{approval:{id:'leaf',consumed:false,revoked:false,deadline:Date.now()-60_000}}),refused,'no claim state');
 await assert.rejects(guard(resting(),null),refused,'no stable state');
 await assert.rejects(guard({...resting(),status:'submitted'},leaf()),/A blocked original development task is required/,'a submitted task');
});

test('the manager decides at once only where another attempt gives the same answer',()=>{
 const {managerDecides,LifecycleImpediment}=impediments;
 const first=(reason,detail=null)=>managerDecides(reason,detail,1),again=(reason,detail=null)=>managerDecides(reason,detail,2);
 // The estimator reads saved state and its policy; only its prices are renewed without anyone deciding.
 const refusals=[...readFileSync('scripts/benchmark/delivery-plan.mjs','utf8').matchAll(/(?:refuse|deny|fail)\('([a-z_]+)'/g)].map(match=>match[1]);
 for(const reason of new Set(['input_invalid','policy_invalid','price_above_platform_maximum','checkpoint_invalid','platform_maximum_exceeded','statement_too_long','invalid',...refusals.filter(reason=>reason!=='prices_unavailable')]))
  assert.equal(first('plan_'+reason),true,reason);
 for(const attempt of [1,2,9])assert.equal(managerDecides('plan_prices_unavailable',null,attempt),false);
 assert.equal(first('owner_rejected_these_terms'),true);
 // The saved record of the run was refused: once may be a read that failed, twice is the record.
 for(const detail of ['NATIVE_WIP_RECOVERY_DENIED: missing, expired or ambiguous trusted diagnostics','NATIVE_CONTEXT_DENIED: x']){
  assert.equal(first('evidence_unavailable',{message:detail}),false);assert.equal(again('evidence_unavailable',{message:detail}),true);
 }
 assert.deepEqual([first('checkpoint_binding_differs'),again('checkpoint_binding_differs')],[false,true]);
 // Everything else may end by itself, however often it was recorded; the database bounds that wait.
 for(const reason of ['release_unqualified','evidence_unavailable','authority_state_unavailable','standing_authorization_unavailable','standing_decision_refused','calls_unsettled','receipt_missing','lost_dispatch','unexpected'])
  for(const attempt of [1,2,9])assert.equal(managerDecides(reason,{message:'GitHub evidence read failed'},attempt),false,reason);
 assert.equal(managerDecides('evidence_unavailable',{message:'the text NATIVE_WIP_RECOVERY_DENIED in the middle'},5),false,'only the refusal itself');
 assert.equal(new LifecycleImpediment(impediments.RELEASE_UNQUALIFIED).reason,'release_unqualified');
});

test('an impediment is recorded with the hand-over to the manager exactly when the manager decides',async()=>{
 const hash='h'.repeat(64),events=[];let now=NOW;
 const db={rpc:async(name,args)=>{assert.equal(name,'project_hold_failure');holds.push(args);return {data:true,error:null};},from:table=>{const where={};let inserted=null,update=null;
  const q={select(){return q;},eq(column,value){where[column]=value;return q;},limit(){return q;},order(){return q;},
   returns:async()=>({data:events.filter(event=>event.event===where.event&&event.data.taskId===where['data->>taskId']).slice(-1),error:null}),
   maybeSingle:async()=>({data:{status:'blocked',details:'earlier'},error:null}),
   insert(row){inserted={...row,created_at:new Date(now).toISOString()};return q;},update(row){update=row;return q;},
   then(ok){if(inserted)events.push(inserted);return Promise.resolve({data:null,error:null,update}).then(ok);}};
  // As in lib/data/supabase/admin.ts the update is sent at once, with the filters named before it.
  if(table==='work_projects')return {row:{},eq(column,value){this.row[column+'=']=value;return this;},update:async function(values){reached.push({...this.row,...values});return {data:null,error:null};}};
  assert.ok(['project_events','agent_tasks','work_projects'].includes(table));return q;}};
 const reached=[],holds=[];
 const {recordLifecycleImpediment,LifecycleImpediment}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/projects/delivery-impediments');
 const real=Date.now;Date.now=()=>now;
 try{
  const record=async(reason,detail)=>recordLifecycleImpediment({taskId:'task',projectId:'project',impediment:new LifecycleImpediment(reason,detail),snapshotHash:hash});
  const last=()=>events.at(-1).data;
  assert.equal(await record('evidence_unavailable',{message:'NATIVE_WIP_RECOVERY_DENIED: checkpoint run attempt mismatch'}),true);
  assert.deepEqual([last().attempt,'handOver' in last()],[1,false]);
  assert.equal(await record('evidence_unavailable',{message:'NATIVE_WIP_RECOVERY_DENIED: checkpoint run attempt mismatch'}),false,'not before its delay passed');
  now+=policy.proposalRetrySeconds*1000;
  assert.equal(await record('evidence_unavailable',{message:'NATIVE_WIP_RECOVERY_DENIED: checkpoint run attempt mismatch'}),true);
  assert.deepEqual([last().attempt,last().handOver],[2,true]);
  assert.equal(await record('plan_platform_maximum_exceeded',null),true);assert.deepEqual([last().attempt,last().handOver],[1,true]);
  assert.equal(await record('release_unqualified',null),true);assert.deepEqual([last().attempt,'handOver' in last()],[1,false]);
  // A release on its way is waited for; one that does not come makes the project say that it stands still.
  for(const [attempt,count] of [[2,0],[3,1]]){
   now+=policy.proposalRetrySeconds*1000*2;await record('release_unqualified',null);
   assert.deepEqual([last().attempt,holds.length],[attempt,count]);
  }
  assert.match(holds[0].p_detail,/^Stopped: .*release_unqualified.*Last progress: .*Next: Production has to run the newest version of main/s);
  assert.deepEqual(reached.map(row=>[row.status,row['id='],row['status='],row['impediment->>heldFailure=']]),[['running','project','blocked','true'],['running','project','blocked','true']],'a held project is at work again exactly when its manager decides');
 }finally{Date.now=real;}
});

test('no run is planned or dispatched for a project at its spending ceiling, and a run that the ceiling stopped is no failure',async()=>{
 const stopped=detail=>({id:'t',status:'blocked',repository_full_name:'owner/repo',external:{developerApprovalId:'a',developerDispatchSince:old,attempted:true,receipt:{outcome:'BLOCKED',run_id:5,stop:'infrastructure',continuable:true,stopDetail:{kind:'infrastructure',phase:'repair',detail}}}});
 const continuable={...needsOwner,continuation:{eligible:true,reason:'infrastructure'}};
 for(const [spending,goesOn] of [[{ceiling:5000000,spent:4900000,reserved:0},false],[Error('no answer'),false],[null,true]]){
  const h=pass({tasks:[stopped(SPENDING_STOP)],approvals:[approval('a','t')],live:{t:continuable},claims:{t:null},spending});await h.summary;
  assert.deepEqual([h.seen.spending,h.seen.claimReads,h.seen.held,h.seen.continued],[['project'],[],[],goesOn?['t']:[]]);
 }
});

test('a task whose run the account could not pay for waits for the account, and then goes on without another wait',async()=>{
 const code='credit_balance_exhausted',continuable={...needsOwner,continuation:{eligible:true,reason:'infrastructure'}};
 const task=detail=>({id:'t',status:'blocked',repository_full_name:'owner/repo',external:{developerApprovalId:'a',developerDispatchSince:old,attempted:true,receipt:{outcome:'BLOCKED',run_id:5,stop:'infrastructure',continuable:true,stopDetail:{kind:'infrastructure',detail}}}});
 const run=async(detail,unpaid)=>{const h=pass({tasks:[task(detail)],approvals:[approval('a','t')],live:{t:continuable},claims:{t:null},unpaid:{t:unpaid}});await h.summary;return h.seen;};
 const paid='NATIVE_PROVIDER_CREDIT_EXHAUSTED: '+code;
 for(const unpaid of [true,Error('GitHub cannot be read')]){
  const seen=await run(paid,unpaid);
  assert.deepEqual([seen.credit,seen.continued,seen.live,seen.impediments,seen.committed],[[['t','project','a',code]],[],[],[],[]],'nothing is dispatched or decided');
 }
 const back=await run(paid,false);
 assert.deepEqual([back.continued,back.claimReads,back.failures],[['t'],[],[]],'continued under its plan, whatever ran before');
 // Any other stop keeps its rule: here its history cannot be read, so it is left alone and no account is looked at.
 const other=await run('NATIVE_HOST_DENIED: native repair failed; evidence retained',true);
 assert.deepEqual([other.credit,other.claimReads,other.continued],[[],['project'],[]]);
});

test('the account is looked at once per recorded time, by a workflow of its own, and the owner is told once',async()=>{
 const from=source.indexOf("const CREDIT_WORKFLOW="),code=compile(source.slice(from,source.indexOf('\n}\n',from)+3))+';creditStillMissing';
 const events=[],told=[],dispatched=[];let now=NOW,runs=[],funded=false;
 const db={rpc:async(name,args)=>{assert.equal(name,'project_hold_failure','the project itself says that it stands still');told.push(args);return {error:null};},from:table=>{const where={};let ascending,inserted=null;
  const q={select(){return q;},eq(column,value){where[column]=value;return q;},limit(){return q;},order(column,options){ascending=options.ascending;return q;},
   returns:async()=>{const rows=events.filter(event=>event.data.approvalId===where['data->>approvalId']&&event.data.reason===where['data->>reason']);return {data:(ascending?rows:rows.slice().reverse()).slice(0,1),error:null};},
   maybeSingle:async()=>({data:{status:'blocked',details:'earlier'},error:null}),insert(row){inserted=row;return q;},update(){return q;},
   then(ok){let error=null;if(inserted){if(events.some(event=>event.id===inserted.id))error={message:'duplicate key'};else events.push({...inserted,created_at:new Date(now).toISOString()});}return Promise.resolve({data:null,error}).then(ok);}};
  assert.ok(['project_events','agent_tasks'].includes(table));return q;}};
 const {creditPause,recordCreditPause}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/projects/delivery-impediments');
 const actions={listWorkflowRuns:async query=>{assert.deepEqual([query.workflow_id,query.event,query.branch],['provider-credit-check.yml','workflow_dispatch','main']);return {data:{workflow_runs:runs}};},
  listJobsForWorkflowRun:async()=>({data:{jobs:[{name:'check',conclusion:'success'},{name:'credit-available',conclusion:funded?'success':'skipped'}]}}),
  createWorkflowDispatch:async input=>{dispatched.push(input);}};
 const real=Date.now;Date.now=()=>now;
 try{
  const waits=vm.runInNewContext(code,{Date:{now:()=>now,parse:Date.parse},creditPause,recordCreditPause,github:()=>({actions})});
  const look=()=>waits({id:'task',repository_full_name:'owner/repo'},'project','a1','credit_balance_exhausted');
  runs=[{id:1,created_at:new Date(NOW-MINUTE).toISOString()}];funded=true;
  assert.equal(await look(),true);assert.deepEqual([told.length,events.length,dispatched.length],[1,1,0]);assert.match(told[0].p_detail,/no credit left.*saved.*by itself/s);
  now+=MINUTE;assert.equal(await look(),true,'a look from before the refusal says nothing');assert.equal(dispatched.length,0);
  now+=15*MINUTE;assert.equal(await look(),true);assert.deepEqual([told.length,events.length,dispatched.length],[1,2,1]);
  now+=MINUTE;runs=[{id:2,created_at:new Date(now-30_000).toISOString()}];funded=false;
  assert.equal(await look(),true);assert.deepEqual([events.length,dispatched.length],[2,1],'the next look has its time');
  funded=true;assert.equal(await look(),false,'the account can pay again');assert.deepEqual([told.length,events.length,dispatched.length],[1,2,1]);
 }finally{Date.now=real;}
});

