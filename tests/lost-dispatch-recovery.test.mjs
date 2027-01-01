import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// The lost-dispatch check of lib/agents/development.ts, run as written (sliced, types stripped) against a database
// and a repository that answer like the real ones: the created range and the pages of the workflow-run listing, the
// compare-and-set on the task row, and the grant read.
const source=readFileSync('lib/agents/development.ts','utf8');
const policy=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
const MARGIN=Number(/const RUN_CLOCK_MARGIN_MS=([0-9_]+);/.exec(source)[1].replaceAll('_',''));
const start=source.indexOf('\n}\n',source.indexOf('async function continueDelivery('))+3;
const end=source.indexOf('// Gate for an approval issued by a delivery authorization',start);
assert.ok(start>3&&end>start,'the lost-dispatch check is sliceable');
const body=stripTypeScriptTypes(source.slice(start,end).replace(/^export /gm,''));

// The repository's listing: `created` is an inclusive range (or a lower bound), `event` filters when given, and
// the total counts every match while one page serves at most `per_page` of them, newest first.
function listed(params,runs){
 const text=String(params.created??'');
 const [from,to]=text.includes('..')?text.split('..').map(Date.parse):[Date.parse(text.replace(/^>=/,'')),Infinity];
 const matched=runs.filter(run=>(params.event===undefined||run.event===params.event)&&Date.parse(run.created_at)>=from&&Date.parse(run.created_at)<=to)
  .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
 const size=params.per_page??30,page=params.page??1;
 return {data:{total_count:matched.length,workflow_runs:matched.slice((page-1)*size,page*size)}};
}

const pick=(row,columns)=>row&&columns!=='*'?Object.fromEntries(columns.split(',').map(name=>name.trim()).filter(name=>name in row).map(name=>[name,row[name]])):row;
function harness({task,runs=[],grants=[],consumedAt=null,listing=listed,upkeep=policy,approvalReadFails=false,grantReadFails=false,others=[],granted=async()=>null}){
 const seen={listings:[],reads:[],writes:[],events:[],refusals:[],warnings:[]};
 const row={...task,external:structuredClone(task.external)};
 const db={from:table=>{
  const filters={};
  let columns='*';const q={select(names='*'){columns=names;return q;},eq(column,value){filters[column]=value;return q;},in(column,values){filters[column]=values;return q;},limit(){return q;},
   // The open coding tasks of every project.
   returns:async()=>{seen.reads.push(table);return {data:[row,...others].filter(other=>filters.status.includes(other.status)).map(other=>pick(other,columns)),error:null};},
   maybeSingle:async()=>{seen.reads.push(table);
    return approvalReadFails?{data:null,error:{message:'unavailable'}}:{data:table==='benchmark_native_spending_approvals'?pick({id:filters.id,consumed_at:consumedAt},columns):null,error:null};},
   then:(resolve,reject)=>{seen.reads.push(table);
    return Promise.resolve(grantReadFails?{data:null,error:{message:'unavailable'}}:{data:table==='benchmark_execution_grants'?grants.filter(grant=>grant.developer_approval_id===filters.developer_approval_id):[],error:null}).then(resolve,reject);},
   // Compare-and-set: only the row with exactly this status and this updated_at is written.
   updateReturning:async values=>{
    if(table!=='agent_tasks'||filters.id!==row.id||filters.status!==row.status||filters.updated_at!==row.updated_at)return {data:[],error:null};
    seen.writes.push({table,filters:{...filters},values});Object.assign(row,values);return {data:[{id:row.id}],error:null};},
   insert:async event=>{seen.events.push({table,...event});return {error:null};}};
  return q;}};
 const github=()=>({actions:{listWorkflowRuns:async params=>{seen.listings.push(params);return listing(params,runs,{grants,seen});}}});
 const recover=new Function('github','repository','getSupabaseAdminClient','RUN_CLOCK_MARGIN_MS','DISPATCH_LOST_EVENT','deliveryPolicy','console','grantedRuns',body+';return recoverLostDispatch;')(
  github,async()=>({owner:'o',repo:'r',fullName:'o/r'}),()=>db,MARGIN,'developer_native_dispatch_lost',{upkeep},{warn:(...text)=>seen.warnings.push(text),error:()=>{}},granted);
 return {seen,row,recover:approval=>recover(approval,task,async reason=>{seen.refusals.push(reason);return true;})};
}

// A claim old enough to be checked: beyond the lost-dispatch age, so its signed handoff expired long ago.
const since=new Date(Date.now()-(policy.lostDispatchSeconds+300)*1000).toISOString();
const at=seconds=>new Date(Date.parse(since)+seconds*1000).toISOString();
const release='1'.repeat(40);
const delivery={deliveryAuthorization:{kind:'delivery-authorization-v1'}};
const successor={id:'B',task_id:'t',project_id:'p',previous_developer_approval_id:'A',developer_authority:{...delivery,checkpoint:{kind:'native-unverified-wip'}}};
const receipt={outcome:'BLOCKED',run_id:1,stop:'run_time_exhausted',continuable:true,stopDetail:{kind:'run_time_exhausted',phase:'implementation'}};
const stopped=()=>({id:'t',status:'dispatching',updated_at:'2026-12-01T00:00:00.000Z',external:{developerApprovalId:'B',developerDispatchSince:since,developerReleaseSha:release,
 receipt:structuredClone(receipt),issueNumber:7,lifecycleProposalId:'lp',attempted:true}});
const firstPlan={...successor,id:'P',previous_developer_approval_id:'root',developer_authority:{...delivery,checkpoint:{kind:'first-run-baseline',version:1,runId:''}}};
const firstTask=()=>({id:'t',status:'dispatching',updated_at:'2026-12-01T00:00:00.000Z',external:{developerApprovalId:'P',developerDispatchSince:since,developerReleaseSha:release,attempted:true,lifecycleProposalId:'lp'}});
const completed=(id,seconds,event='workflow_dispatch')=>({id,event,status:'completed',conclusion:'failure',created_at:at(seconds)});
const expectedStop=approval=>({kind:'infrastructure',continuable:true,phase:'dispatch',approvalId:approval.id,claimedAt:since,releaseSha:release});

test('a lost successor dispatch is recorded as a dispatch stop whatever completed run exists; its receipt is not touched',async()=>{
 // The only run of the window was started by an unrelated issue and is over: it never received the grant.
 const h=harness({task:stopped(),runs:[{id:9,event:'issues',status:'completed',conclusion:'skipped',created_at:at(1200)}]});
 assert.equal(await h.recover(successor),true);
 assert.equal(h.seen.writes.length,1);
 const [write]=h.seen.writes;
 assert.deepEqual(write.filters,{id:'t',status:'dispatching',updated_at:'2026-12-01T00:00:00.000Z'},'only the exact row that was read');
 assert.equal(write.values.status,'blocked');
 assert.deepEqual(write.values.external.receipt,receipt,'the run receipt is never written');
 const {detail,...stop}=write.values.external.dispatchStop;
 assert.deepEqual(stop,expectedStop(successor));
 assert.equal(typeof detail,'string');assert.ok(detail.length>0);
 assert.doesNotMatch(write.values.details,/no workflow run|saved checkpoint/,'the status text claims nothing the check did not establish');
 assert.equal(h.seen.events.length,1);
 const [event]=h.seen.events;
 assert.deepEqual([event.table,event.project_id,event.event],['project_events','p','developer_native_dispatch_lost']);
 assert.deepEqual(event.data,{taskId:'t',approvalId:'B',claimedAt:since,releaseSha:release,runs:1,stop:write.values.external.dispatchStop},'with the number of runs seen: none at all is another failure than a run that got nothing');
 assert.deepEqual(h.seen.refusals,[]);
 // One listing of the handoff window, of every event.
 assert.equal(h.seen.listings.length,1);
 const [query]=h.seen.listings;
 assert.equal(query.event,undefined,'runs of every event count');
 assert.equal(query.workflow_id,'autonomous-development.yml');
 const [from,to]=String(query.created).split('..').map(Date.parse);
 const windowEnd=Date.parse(since)+policy.handoffValiditySeconds*1000+MARGIN;
 assert.ok(from<=Date.parse(since)-MARGIN&&from>Date.parse(since)-MARGIN-1000,'from the claim, less the clock margin');
 assert.ok(to>=windowEnd&&to<windowEnd+1000,'to the end of the signed handoff, plus the clock margin');
});

test('a run of the handoff window that is not completed may be the dispatch: nothing is recorded',async()=>{
 for(const status of ['queued','in_progress','waiting','requested','pending',null]){
  const h=harness({task:stopped(),runs:[completed(8,30,'issues'),{id:11,event:'workflow_dispatch',status,created_at:at(20)}]});
  assert.equal(await h.recover(successor),false,String(status));
  assert.deepEqual([h.seen.writes,h.seen.events,h.seen.refusals],[[],[],[]],String(status));
  assert.equal(h.row.status,'dispatching');
 }
 // A run created after the signed handoff expired cannot receive the grant: it does not hold the check back.
 const late=harness({task:stopped(),runs:[{id:12,event:'workflow_dispatch',status:'in_progress',created_at:at(policy.handoffValiditySeconds+MARGIN/1000+120)}]});
 assert.equal(await late.recover(successor),true);
 // Nor does a run from before the claim.
 const earlier=harness({task:stopped(),runs:[{id:13,event:'workflow_dispatch',status:'in_progress',created_at:at(-MARGIN/1000-120)}]});
 assert.equal(await earlier.recover(successor),true);
});

test('a run that works for another project does not hold the check back; a run nobody can place still does',async()=>{
 const working=id=>({id,event:'issues',status:'in_progress',created_at:at(20+id)});
 // The coding run of another project was started in the same minute and works for hours under its own grant.
 const others=[{id:'other',status:'submitted'},{id:'starting',status:'dispatching'},{id:'over',status:'blocked'}];
 const granted=async id=>id==='other'?{latest:{runId:'31'},withoutRecord:[]}:id==='over'?{latest:{runId:'33'},withoutRecord:[]}:id==='starting'?{latest:null,withoutRecord:[]}:assert.fail('the task itself is not asked');
 const h=harness({task:stopped(),runs:[working(31),completed(8,30,'issues')],others,granted});
 assert.equal(await h.recover(successor),true);
 assert.equal(h.seen.writes.length,1);
 assert.deepEqual([h.seen.events.length,h.seen.events[0].data.runs],[1,2]);
 // Any run whose grant is not known may be this dispatch.
 for(const runs of [[working(32)],[working(31),working(32)],[working(33)]]){
  const waits=harness({task:stopped(),runs,others,granted});
  assert.equal(await waits.recover(successor),false,JSON.stringify(runs.map(run=>run.id)));
  assert.deepEqual([waits.seen.writes,waits.seen.events],[[],[]]);
 }
 for(const unread of [async()=>null,async()=>{throw Error('Granted runs of the task unavailable');}]){
  const waits=harness({task:stopped(),runs:[working(31)],others,granted:unread});
  assert.equal(await waits.recover(successor),false,'an answer that is missing places no run');
 }
});

test('a granted dispatch is never lost and costs no repository call',async()=>{
 const granted=harness({task:stopped(),grants:[{id:'g',developer_approval_id:'B'}]});
 assert.equal(await granted.recover(successor),false);
 assert.deepEqual([granted.seen.listings,granted.seen.writes,granted.seen.events,granted.seen.refusals],[[],[],[],[]]);
 const consumed=harness({task:stopped(),consumedAt:at(60)});
 assert.equal(await consumed.recover(successor),false);
 assert.deepEqual([consumed.seen.listings,consumed.seen.writes,consumed.seen.events],[[],[],[]]);
 // A grant of another approval says nothing about this one.
 const other=harness({task:stopped(),grants:[{id:'g',developer_approval_id:'A'}]});
 assert.equal(await other.recover(successor),true);
 // A read that fails is no answer, and no answer is never "nothing was granted".
 for(const failing of [{approvalReadFails:true},{grantReadFails:true}]){
  const unread=harness({task:stopped(),...failing});
  assert.equal(await unread.recover(successor),false);
  assert.deepEqual([unread.seen.listings,unread.seen.writes,unread.seen.events],[[],[],[]]);
 }
});

test('a grant issued while the runs are listed keeps the dispatch',async()=>{
 // Whether the window holds a completed run or none at all: the grant is read again after the listing.
 for(const runs of [[],[completed(9,40)]]){
  const h=harness({task:stopped(),runs,listing:(params,all,{grants})=>{grants.push({id:'g',developer_approval_id:'B'});return listed(params,all);}});
  assert.equal(await h.recover(successor),false);
  assert.equal(h.seen.listings.length,1);
  assert.deepEqual([h.seen.writes,h.seen.events],[[],[]]);
  assert.equal(h.row.status,'dispatching');
 }
});

test('a first-run task without any receipt is recovered the same way',async()=>{
 const h=harness({task:firstTask(),runs:[completed(10,5,'issues')]});
 assert.equal(await h.recover(firstPlan),true);
 const [write]=h.seen.writes;
 assert.equal(write.values.status,'blocked');
 assert.equal('receipt' in write.values.external,false,'no receipt is made up');
 const {detail,...stop}=write.values.external.dispatchStop;
 assert.deepEqual(stop,expectedStop(firstPlan));
 assert.deepEqual(h.seen.events.map(event=>event.event),['developer_native_dispatch_lost']);
 assert.deepEqual(h.seen.refusals,[],'a missing receipt is no refusal');
 // With no run at all in the window it is lost as well.
 const silent=harness({task:firstTask()});
 assert.equal(await silent.recover(firstPlan),true);
});

test('a submitted task whose dispatch was never granted is recovered',async()=>{
 const task={...stopped(),status:'submitted'};
 const h=harness({task,runs:[completed(21,15)]});
 assert.equal(await h.recover(successor),true);
 assert.deepEqual(h.seen.writes[0].filters,{id:'t',status:'submitted',updated_at:'2026-12-01T00:00:00.000Z'});
 assert.equal(h.row.status,'blocked');
 // Any other status is not a claimed dispatch in flight.
 for(const status of ['blocked','ready','failed','draft']){
  const other=harness({task:{...stopped(),status}});
  assert.equal(await other.recover(successor),false,status);
  assert.deepEqual([other.seen.reads,other.seen.listings,other.seen.writes],[[],[],[]],status);
 }
});

test('an incomplete listing decides nothing',async()=>{
 const many=Array.from({length:40},(_,index)=>completed(100+index,10+index));
 // Fewer runs served than the total the repository reports.
 const short=harness({task:stopped(),runs:many,listing:(params,runs)=>{const all=listed(params,runs);return {data:{total_count:all.data.total_count,workflow_runs:all.data.workflow_runs.slice(0,-1)}};}});
 assert.equal(await short.recover(successor),false);
 assert.deepEqual([short.seen.writes,short.seen.events],[[],[]]);
 // A total that moves between two pages.
 const paged=Array.from({length:150},(_,index)=>completed(1000+index,10+index));
 let calls=0;
 const moving=harness({task:stopped(),runs:paged,listing:(params,runs)=>{const all=listed(params,runs);return {data:{total_count:all.data.total_count+(calls++?0:1),workflow_runs:all.data.workflow_runs}};}});
 assert.equal(await moving.recover(successor),false);
 assert.deepEqual(moving.seen.writes,[]);
 // More runs than one listing serves: every page it serves is read, and nothing is decided.
 const flood=harness({task:stopped(),listing:params=>({data:{total_count:5000,workflow_runs:Array.from({length:params.per_page},(_,index)=>completed(params.page*1000+index,10))}})});
 assert.equal(await flood.recover(successor),false);
 assert.deepEqual(flood.seen.listings.map(query=>query.page),Array.from({length:flood.seen.listings.length},(_,index)=>index+1));
 assert.ok(flood.seen.listings.length>1&&flood.seen.listings.length*flood.seen.listings[0].per_page<5000,'bounded paging');
 assert.deepEqual(flood.seen.writes,[]);
 // As many runs as one listing serves at most: there may be more.
 const full=harness({task:stopped(),listing:params=>({data:{total_count:1000,workflow_runs:Array.from({length:params.per_page},(_,index)=>completed(params.page*1000+index,10))}})});
 assert.equal(await full.recover(successor),false);
 assert.deepEqual(full.seen.writes,[]);
 // A total that is not a count, and a request that fails.
 const untyped=harness({task:stopped(),listing:()=>({data:{workflow_runs:[]}})});
 assert.equal(await untyped.recover(successor),false);
 const failing=harness({task:stopped(),listing:async()=>{throw Error('502 Bad Gateway');}});
 assert.equal(await failing.recover(successor),false);
 assert.equal(failing.seen.warnings.length,1,'the failure is logged');
 assert.deepEqual([failing.seen.writes,failing.seen.events],[[],[]]);
});

test('a complete listing over several pages is read to its end',async()=>{
 const runs=Array.from({length:150},(_,index)=>completed(2000+index,10+index,index%2?'issues':'workflow_dispatch'));
 const h=harness({task:stopped(),runs});
 assert.equal(await h.recover(successor),true);
 assert.deepEqual(h.seen.listings.map(query=>query.page),[1,2]);
 // One run of the second page that is still in progress is found.
 const live=harness({task:stopped(),runs:[...runs.slice(0,149),{id:9999,event:'issues',status:'in_progress',created_at:at(5)}]});
 assert.equal(await live.recover(successor),false);
 assert.deepEqual(live.seen.listings.map(query=>query.page),[1,2]);
});

test('nothing is decided before the signed handoff of the claim expired',async()=>{
 // A policy whose lost-dispatch age ends inside the clock margin of the handoff window.
 const tight={...policy,lostDispatchSeconds:policy.handoffValiditySeconds+1};
 const young=new Date(Date.now()-(policy.handoffValiditySeconds+10)*1000).toISOString();
 const task={...stopped(),external:{...stopped().external,developerDispatchSince:young}};
 const h=harness({task,upkeep:tight});
 assert.equal(await h.recover(successor),false);
 assert.deepEqual([h.seen.reads,h.seen.listings,h.seen.writes],[[],[],[]]);
 // And never before the lost-dispatch age.
 const recent={...stopped(),external:{...stopped().external,developerDispatchSince:new Date(Date.now()-(policy.lostDispatchSeconds-60)*1000).toISOString()}};
 const early=harness({task:recent});
 assert.equal(await early.recover(successor),false);
 assert.deepEqual([early.seen.reads,early.seen.listings,early.seen.writes],[[],[],[]]);
});

test('only the row that was inspected is written, and only for the approval the task names',async()=>{
 const h=harness({task:stopped(),runs:[completed(9,40)]});
 // The task moved while the check ran.
 h.row.updated_at='2026-12-01T00:00:01.000Z';
 assert.equal(await h.recover(successor),false);
 assert.deepEqual([h.seen.writes,h.seen.events],[[],[]],'no event without the write');
 const other=harness({task:stopped()});
 assert.equal(await other.recover({...successor,id:'C'}),false);
 assert.deepEqual([other.seen.reads,other.seen.listings,other.seen.writes],[[],[],[]]);
 const unclaimed={...stopped(),external:{...stopped().external,developerDispatchSince:undefined}};
 const none=harness({task:unclaimed});
 assert.equal(await none.recover(successor),false);
 assert.deepEqual([none.seen.reads,none.seen.listings,none.seen.writes],[[],[],[]]);
});
