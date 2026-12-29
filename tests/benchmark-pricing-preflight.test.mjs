import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readVerifiedBenchmarkPricing} from '../scripts/benchmark/paid-dollar-ceiling.mjs';
const price={pricing_status:'verified',pricing_input_per_1m:'1.75',pricing_output_per_1m:'14'};
const options=delays=>({sleep:async ms=>delays.push(ms)});
test('transient read retries are bounded and diagnostics never expose raw errors',async()=>{
 for(const response of [{status:522,error:{message:'secret URL Bearer credential'}},{status:503,error:{}},{status:0,error:{}},{status:400,error:{code:'57P03'}},{status:503,error:{code:'PGRST002'}}]){
  let calls=0;const delays=[];
  await assert.rejects(readVerifiedBenchmarkPricing(async signal=>{assert.ok(signal instanceof AbortSignal);calls++;return response;},options(delays)),{message:'NATIVE_HOST_DENIED: model price evidence read unavailable (attempts=3)'});
  assert.equal(calls,3);assert.deepEqual(delays,[250,750]);
 }
});
test('read retries may recover verified evidence, but never synthesize evidence',async()=>{
 let calls=0;const delays=[];
 const result=await readVerifiedBenchmarkPricing(async()=>{if(++calls===1)throw new TypeError('fetch failed');return {data:price,status:200,error:null};},options(delays));
 assert.equal(result,price);assert.equal(calls,2);assert.deepEqual(delays,[250]);
});
test('permanent errors, missing rows and unverified records do not retry',async()=>{
 for(const [response,message] of [
  [{status:401,error:{message:'Bearer secret'}},'read failed (attempts=1)'],
  [{status:406,error:{code:'PGRST116'}},'read failed (attempts=1)'],
  [{status:200,data:null,error:null},'record missing'],
  [{status:200,data:{...price,pricing_status:'estimated'}},'not verified'],
  [{status:200,data:{...price,pricing_status:'missing'}},'not verified']]){
  let calls=0;await assert.rejects(readVerifiedBenchmarkPricing(async()=>{calls++;return response;},{sleep:()=>assert.fail('Permanent denial cannot retry')}),{message:'NATIVE_HOST_DENIED: model price evidence '+message});assert.equal(calls,1);
 }
});
test('host executes the exact read-only pricing filter before any execution grant',async()=>{
 const source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const start=source.indexOf('await readVerifiedBenchmarkPricing('),end=source.indexOf('// Complete local checkpoint setup',start);
 assert.ok(start>0&&end>start);assert.ok(end<source.indexOf('const grantToken='));
 const execute=new (Object.getPrototypeOf(async function(){}).constructor)('db','readVerifiedBenchmarkPricing','approval',source.slice(start,end));
 let reads=0,answer={status:200,data:price};const filters=[];
 const db={from(table){assert.equal(table,'model_registry');return {select(fields){assert.equal(fields,'pricing_input_per_1m,pricing_output_per_1m,pricing_status');return this;},eq(k,v){filters.push([k,v]);return this;},abortSignal(signal){assert.ok(signal instanceof AbortSignal);return this;},async maybeSingle(){reads++;return answer;}};}};
 await execute(db,readVerifiedBenchmarkPricing,{model:'gpt-5.3-codex'});
 assert.equal(reads,1);assert.deepEqual(filters,[['provider_name','openai'],['model_id','gpt-5.3-codex']]);
 answer={status:200,data:{...price,pricing_status:'estimated'}};
 await assert.rejects(execute(db,readVerifiedBenchmarkPricing,{model:'gpt-5.3-codex'}),/not verified/);
});
