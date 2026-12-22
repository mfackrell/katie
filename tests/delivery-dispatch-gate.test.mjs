import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {modules} from './helpers/load-project-modules.mjs';
const source=readFileSync('lib/agents/development.ts','utf8'),policy=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).upkeep;
const start=source.indexOf('async function deliveryDispatchGate('),end=source.indexOf('\n}\n',start)+3;
assert.ok(start>0&&end>start);
const body=stripTypeScriptTypes(source.slice(start,end));
const release='1'.repeat(40),approval={id:'B',task_id:'t',project_id:'p',previous_developer_approval_id:'A',developer_authority:{releaseSha:release}};
async function gate(external,{capacity={approvalId:'B',guaranteed:true},lost=false}={}){
 const seen={checks:[],refusals:[]};
 const db={rpc:async(name,args)=>{assert.deepEqual([name,args],['developer_delivery_capacity',{p_task:'t'}]);return {data:capacity,error:null};}};
 const run=new Function('getSupabaseAdminClient','deliveryPolicy','recoverLostDispatch','databaseMessage','continueDelivery','impedimentOf',body+';return deliveryDispatchGate;')(
  ()=>db,{upkeep:policy},async(a,t)=>{seen.checks.push([a.id,t.id]);return lost;},()=>'',async()=>assert.fail('not rebound'),()=>assert.fail('no impediment'));
 return {answer:await run(approval,{id:'t',repository_full_name:'o/r',external},release,async reason=>{seen.refusals.push(reason);return true;}),seen};
}
const ago=seconds=>new Date(Date.now()-seconds*1000).toISOString();
test('the gate has a claimed dispatch that stayed silent checked, and never dispatches or refuses a claimed one',async()=>{
 for(const lost of [true,false]){
  const {answer,seen}=await gate({developerApprovalId:'B',developerDispatchSince:ago(policy.lostDispatchSeconds+120)},{lost});
  assert.deepEqual([answer,seen],['skip',{checks:[['B','t']],refusals:[]}]);
 }
 assert.deepEqual(await gate({developerApprovalId:'B',developerDispatchSince:ago(policy.lostDispatchSeconds-120)}),{answer:'skip',seen:{checks:[],refusals:[]}},'still in flight');
 assert.deepEqual(await gate({developerApprovalId:'A',developerDispatchSince:ago(policy.lostDispatchSeconds+120)}),{answer:'dispatch',seen:{checks:[],refusals:[]}},'the claim of an earlier approval');
 assert.deepEqual(await gate({developerApprovalId:'B',developerDispatchSince:ago(policy.lostDispatchSeconds+120)},{capacity:{approvalId:'C',guaranteed:true}}),{answer:'skip',seen:{checks:[],refusals:[]}},'superseded');
});

// The part of the dispatcher that decides, for one approval it read, whether anything is inspected for it at all.
const head='async function planOwed(',owed=stripTypeScriptTypes(source.slice(source.indexOf(head),source.indexOf('\n}\n',source.indexOf(head))+3));
const from=source.indexOf("   if(a.developer_authority.deliveryAuthorization?.kind==='delivery-authorization-v1'){\n"),to=source.indexOf('   c=await getDevelopmentProjectContext(task.id,!task4aPostpaidPreclaim);',from);
assert.ok(source.includes(head)&&from>0&&to>from,'the decision is sliceable');
async function dispatched(external,{covered=true,authority={},previous=null}={}){
 const asked=[];
 const run=new Function('a','task','release','refuse','deliveryDispatchGate','firstRunCandidate','projectStandingAuthorization','getSupabaseAdminClient',
  owed+stripTypeScriptTypes('async function decide(){for(const once of [1]){'+source.slice(from,to)+"return 'dispatch';}return 'left alone';}")+'return decide();');
 const answer=await run({id:'A',task_id:'t',project_id:'p',previous_developer_approval_id:previous,developer_authority:authority},{id:'t',external},release,
  async()=>assert.fail('nothing is refused'),async()=>'dispatch',firstRunCandidate,async(_,project)=>{asked.push(project);if(covered instanceof Error)throw covered;return covered?'standing':null;},()=>({}));
 return {answer,asked:asked.length};
}
const {firstRunCandidate}=modules()('@/lib/projects/delivery-upkeep');
test('the first approval of a covered project waits for its plan without a recorded refusal; everything else is dispatched as before',async()=>{
 const untouched={projectId:'p',attempted:false};
 assert.deepEqual(await dispatched(untouched),{answer:'left alone',asked:1});
 assert.deepEqual(await dispatched(untouched,{covered:false}),{answer:'dispatch',asked:1},'nobody owes another project a plan');
 assert.deepEqual(await dispatched(untouched,{covered:Error('not read')}),{answer:'dispatch',asked:1},'an unread answer changes nothing');
 // A decided plan, a later approval and a task that was attempted are not looked at.
 assert.deepEqual(await dispatched(untouched,{authority:{deliveryAuthorization:{kind:'delivery-authorization-v1'}}}),{answer:'dispatch',asked:0});
 assert.deepEqual(await dispatched(untouched,{previous:'earlier'}),{answer:'dispatch',asked:0});
 assert.deepEqual(await dispatched({...untouched,attempted:true}),{answer:'dispatch',asked:0});
});
