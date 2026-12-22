import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';

// One pass of maintainDeliveryAuthorizations (lib/agents/development.ts), run as written against a database that
// answers its queries from a small set of rows. Which tasks the pass reads, which it leaves to the dispatcher, and
// which claimed dispatches it has checked is decided by the source itself and by the real pure helpers.
const source=readFileSync('lib/agents/development.ts','utf8');
const policy=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
const upkeepHelpers=modules()('@/lib/projects/delivery-upkeep');
const impediments=modules()('@/lib/projects/delivery-impediments');
const DISPATCH_CLAIMS_READ=Number(source.match(/^const DISPATCH_CLAIMS_READ=(\d+);$/m)?.[1]);
const compile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const start=source.indexOf('export async function maintainDeliveryAuthorizations(){'),end=source.indexOf('\nasync function repository(task: AgentTask) {',start);
assert.ok(start>0&&end>start,'the upkeep is sliceable');
const upkeepCode=compile(source.slice(start,end).replace('export async function','async function'))+';maintainDeliveryAuthorizations';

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
// claims: the recorded dispatch claims of a task (by task id, newest first), or null when they cannot be read.
function pass({tasks,approvals,coverage=true,ungranted=[],lost=false,limits=policy,now=NOW,live={},claims={},release='c'.repeat(40)}){
 const seen={statuses:null,live:[],proposed:[],continued:[],coverageAsked:0,lostChecks:[],grantReads:[],impediments:[],named:[],claimReads:[],paused:[]};
 const answer=(table,calls)=>{
  const where=(kind,column)=>calls.find(call=>call[0]===kind&&call[1]===column)?.[2];
  if(table==='work_projects')return {data:[{id:'project',active_mission_id:'mission'}],error:null};
  if(table==='mission_assignments')return {data:tasks.map(task=>({id:task.id})),error:null};
  if(table==='agent_tasks'){seen.statuses=where('in','status');return {data:tasks.filter(task=>where('in','id').includes(task.id)&&seen.statuses.includes(task.status)).map(task=>structuredClone(task)),error:null};}
  if(table==='benchmark_native_spending_approvals'){
   const id=where('eq','id');
   if(id!==undefined){seen.named.push(id);return {data:approvals.filter(approval=>approval.id===id&&approval.task_id===where('eq','task_id')),error:null};}
   return {data:approvals.filter(approval=>where('in','task_id').includes(approval.task_id)),error:null};
  }
  if(table==='project_events'){
   assert.deepEqual([where('eq','project_id'),where('eq','event')],['project','developer_native_dispatch_claimed']);
   const task=where('eq','data->>taskId'),rows=claims[task]===undefined?[]:claims[task];
   seen.claimReads.push(task);
   return rows===null?{data:null,error:{message:'unavailable'}}:{data:rows.slice(0,calls.find(call=>call[0]==='limit')[1]),error:null};
  }
  throw Error('unexpected table '+table);
 };
 const db={from:table=>{const calls=[];const q={select(columns){calls.push(['select',columns]);return q;},eq(column,value){calls.push(['eq',column,value]);return q;},
   in(column,values){calls.push(['in',column,[...values]]);return q;},is(){return q;},or(){return q;},order(column,options){calls.push(['order',column,options]);return q;},limit(count){calls.push(['limit',count]);return q;},
   returns:async()=>answer(table,calls),maybeSingle:async()=>{const rows=answer(table,calls);return {data:rows.data[0]??null,error:null};}};return q;},
  rpc:async(name,args)=>{assert.equal(name,'benchmark_lifecycle_live');seen.live.push(args.p_task);return {data:live[args.p_task]??needsOwner,error:null};}};
 const context={Date:clock(now),process:{env:{KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:release}},console:{warn(){},error(){},info(){}},
  getSupabaseAdminClient:()=>db,deliveryPolicy:{upkeep:limits},...upkeepHelpers,
  standingAuthorization:async()=>{seen.coverageAsked++;if(coverage===null)throw Error('standing authorization unavailable');return coverage?'authorization':null;},
  awaitsDecision:()=>false,awaitsAnnouncement:()=>false,announceLiveProposal:async()=>{},impedimentBacksOff:()=>false,latestImpediment:async()=>null,
  commitOnStandingAuthorization:async()=>{},standingChecks:{},
  continueDelivery:async input=>{seen.continued.push(input.taskId);return {state:'continued'};},
  prepareLifecycleOwnerProposal:async id=>{seen.proposed.push(id);return {state:'none',reasons:[]};},
  ungrantedDispatchWait:impediments.ungrantedDispatchWait,DISPATCH_CLAIMS_READ,
  impedimentOf:impediments.impedimentOf,LifecycleImpediment:impediments.LifecycleImpediment,databaseMessage:impediments.databaseMessage,
  recordDispatchPause:async input=>{seen.paused.push({...input});return true;},
  recordLifecycleImpediment:async input=>{seen.impediments.push([input.taskId,input.impediment.reason]);return true;},
  dispatchUngranted:async id=>{seen.grantReads.push(id);return ungranted.includes(id);},
  readTask:async id=>({...structuredClone(tasks.find(task=>task.id===id)),updated_at:'2026-12-01T00:00:00.000Z'}),
  recoverLostDispatch:async(approval,task)=>{seen.lostChecks.push([approval.id,task.id,task.status,task.updated_at]);return lost;}};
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
 // None of them is planned in the same pass: only the blocked task is read as before.
 assert.deepEqual(h.seen.live,['t-blocked']);
 assert.equal(summary.inspected,3);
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
 await next.summary;
 assert.deepEqual([next.seen.continued,next.seen.proposed],[['t-stopped'],[]]);
});

test('a task whose dispatches in a row ended without a grant waits longer before each further attempt',async()=>{
 const release='c'.repeat(40),SECOND=1000;
 const tasks=[claimed('t-denied','a3','blocked')],approvals=[approval('a3','t-denied',{deadline:future,consumed_at:null}),approval('a2','t-denied',{consumed_at:null}),approval('a1','t-denied',{consumed_at:past}),approval('a0','t-denied',{consumed_at:null})];
 const claim=(approvalId,seconds,releaseSha=release)=>({data:{approvalId,taskId:'t-denied',releaseSha},created_at:new Date(NOW-seconds*SECOND).toISOString()});
 const run=async(claims,change={})=>{const h=pass({tasks,approvals,claims:{'t-denied':claims},...change});const summary=await h.summary;return {...h.seen,summary};};
 const before=policy.proposalRetrySeconds;
 // Two dispatches in a row without a grant: nothing is read or prepared for the task until the wait is over.
 const waits=await run([claim('a3',before-1),claim('a2',before+5000),claim('a1',90000),claim('a0',95000)]);
 assert.deepEqual([waits.live,waits.proposed,waits.impediments,waits.summary.inspected],[[],[],[],0]);
 // The wait is recorded with the approval whose dispatch was the latest and the time of the next attempt.
 assert.deepEqual(waits.paused,[{taskId:'t-denied',projectId:'project',approvalId:'a3',nextAttemptAt:new Date(NOW+SECOND).toISOString()}]);
 assert.deepEqual((await run([claim('a3',before),claim('a2',before+5000),claim('a1',90000)])).proposed,['t-denied']);
 // The first one after a granted run is followed at once, and so is the first one under another release.
 assert.deepEqual((await run([claim('a3',1),claim('a1',5000)])).proposed,['t-denied']);
 assert.deepEqual((await run([claim('a3',1),claim('a2',5000)],{release:'d'.repeat(40)})).proposed,['t-denied']);
 // An approval that was not read ends the row; a history that cannot be read leaves the task alone.
 assert.deepEqual((await run([claim('a3',1),claim('unknown',5000)])).proposed,['t-denied']);
 const unread=await run(null);
 assert.deepEqual([unread.live,unread.proposed,unread.impediments,unread.paused],[[],[],[],[]],'an unread history names no time');
 // What the database allows under the same decision waits as well: every way forward sits behind the same gate.
 const next={...needsOwner,continuation:{eligible:true,reason:'lost_dispatch',ownerDecisionRequired:false,previousReleaseSha:release}};
 const continued=await run([claim('a3',before-1),claim('a2',before+5000)],{live:{'t-denied':next}});
 assert.deepEqual([continued.live,continued.continued],[[],[]]);
 assert.deepEqual((await run([claim('a3',before),claim('a2',before+5000)],{live:{'t-denied':next}})).continued,['t-denied']);
 // The history of a task that is not blocked after a claim is not read at all.
 const waitingTask=pass({tasks:[waiting('t-wait','a-wait')],approvals:[approval('a-wait','t-wait')],claims:{'t-wait':null}});
 await waitingTask.summary;
 assert.deepEqual([waitingTask.seen.claimReads,waitingTask.seen.proposed],[[],['t-wait']]);
});

test('the wait after dispatches without a grant doubles, ends, and starts again after a grant or a release',()=>{
 const {ungrantedDispatchWait,retryDelaySeconds}=impediments,release='c'.repeat(40),other='d'.repeat(40);
 const denied=(count,releaseSha=release)=>Array.from({length:count},(_,index)=>({claimedAt:NOW-index*MINUTE,releaseSha,granted:false}));
 const granted={claimedAt:NOW-9*MINUTE,releaseSha:release,granted:true};
 assert.equal(ungrantedDispatchWait([],release,NOW),0);
 assert.equal(ungrantedDispatchWait([granted,...denied(5)],release,NOW),0,'the latest dispatch received a grant');
 assert.equal(ungrantedDispatchWait(denied(1),release,NOW),0,'the first one is followed at once');
 for(let count=2;count<=DISPATCH_CLAIMS_READ;count++){
  const wait=ungrantedDispatchWait(denied(count),release,NOW);
  assert.equal(wait,Math.min(policy.proposalRetryMaxSeconds,policy.proposalRetrySeconds*2**(count-2))*1000,String(count));
  assert.equal(wait,retryDelaySeconds(count-1)*1000);
  assert.equal(ungrantedDispatchWait(denied(count),release,NOW+wait),0,'it always ends');
  assert.equal(ungrantedDispatchWait(denied(count),release,NOW+wait-1),1);
 }
 assert.equal(ungrantedDispatchWait(denied(DISPATCH_CLAIMS_READ),release,NOW),policy.proposalRetryMaxSeconds*1000,'the claims read are enough for the longest wait');
 assert.equal(ungrantedDispatchWait([...denied(2),granted,...denied(6)],release,NOW),ungrantedDispatchWait(denied(2),release,NOW),'a grant starts a new row');
 assert.equal(ungrantedDispatchWait([...denied(2),...denied(6,other)],release,NOW),ungrantedDispatchWait(denied(2),release,NOW),'so does a release');
 assert.equal(ungrantedDispatchWait(denied(6,other),release,NOW),0,'the first attempt under another release never waits');
 assert.equal(ungrantedDispatchWait(denied(3),null,NOW),ungrantedDispatchWait(denied(3),release,NOW),'an unknown release does not shorten it');
 assert.equal(ungrantedDispatchWait([{...denied(1)[0],claimedAt:NaN},...denied(4)],release,NOW),0,'a claim without a time is no reason to wait');
});

// The guard of authenticatedLifecycleCheckpoint, up to the point where the latest checkpoint is read.
const guardStart=source.indexOf('export async function authenticatedLifecycleCheckpoint('),guardEnd=source.indexOf(" let releaseSha='';",guardStart);
const lapsedHelper=(()=>{const from=source.indexOf('function awaitsLapsedClaim(');return from<0?'':source.slice(from,source.indexOf('\n}\n',from)+3);})();
const guardCode=compile(lapsedHelper+source.slice(guardStart,guardEnd).replace('export async function','async function')+" return 'checkpoint is read';}")+';authenticatedLifecycleCheckpoint';
function guard(task,stable){
 const snapshot={authorityKind:'ordinary-developer',approvalId:'leaf',expiredUnusedRenewal:null,stable,snapshot:{approval:{trial_id:null}}};
 const db={from:()=>{const q={select(){return q;},eq(){return q;},maybeSingle:async()=>({data:{id:'project'},error:null})};return q;},rpc:async()=>({data:snapshot,error:null})};
 return vm.runInNewContext(guardCode,{readTask:async()=>task,getDevelopmentProjectContext:async()=>({projectId:'project'}),getSupabaseAdminClient:()=>db,github:()=>({}),
  firstRunEvidence:async()=>null,...upkeepHelpers})('task');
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

test('a wait before the next dispatch is recorded once per claim and says when the next attempt follows',async()=>{
 const events=[],details=[];let failure=null;
 const db={from:table=>{const where={};let inserted=null,update=null;
  const q={select(){return q;},eq(column,value){where[column]=value;return q;},limit(){return q;},order(){return q;},
   returns:async()=>({data:events.filter(event=>event.data.approvalId===where['data->>approvalId']&&event.event===where.event).map(event=>({id:event.id})),error:failure}),
   maybeSingle:async()=>({data:{status:'blocked',details:'earlier'},error:null}),
   insert(row){inserted=row;return q;},update(row){update=row;return q;},
   then(ok){if(inserted)events.push(inserted);if(update)details.push(update.details);return Promise.resolve({data:null,error:null}).then(ok);}};
  assert.ok(['project_events','agent_tasks'].includes(table));return q;}};
 const {recordDispatchPause}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/projects/delivery-impediments');
 const wait={taskId:'task',projectId:'project',approvalId:'a3',nextAttemptAt:'2026-12-01T13:00:00.000Z'};
 assert.equal(await recordDispatchPause(wait),true);
 assert.equal(await recordDispatchPause({...wait,nextAttemptAt:'2026-12-01T13:00:01.000Z'}),false,'the same claim is recorded once');
 assert.equal(await recordDispatchPause({...wait,approvalId:'a4'}),true);
 assert.deepEqual(events.map(event=>[event.event,event.project_id,event.data]),[['developer_native_dispatch_paused','project',{taskId:'task',approvalId:'a3',nextAttemptAt:wait.nextAttemptAt}],
  ['developer_native_dispatch_paused','project',{taskId:'task',approvalId:'a4',nextAttemptAt:wait.nextAttemptAt}]]);
 assert.notEqual(events[0].id,events[1].id);
 assert.ok(details.every(detail=>detail.includes(wait.nextAttemptAt)&&/by itself/.test(detail)),'the task says so as well');
 // A history that cannot be read records nothing and never fails the pass.
 failure={message:'unavailable'};const quiet=console.error;console.error=()=>{};
 try{assert.equal(await recordDispatchPause({...wait,approvalId:'a5'}),false);}finally{console.error=quiet;}
 assert.equal(events.length,2);
});
