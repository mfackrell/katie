import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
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
