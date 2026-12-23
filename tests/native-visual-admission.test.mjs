import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {admitNativeRequest,createNativeReasoningProvenance} from '../scripts/benchmark/native-request-admission.mjs';
import {forwardAuthorizedModelRequest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
import {SHEET} from '../scripts/project-visual-check.mjs';
import {providerExecutionForwarder,PROVIDER_EXECUTION_MODEL} from '../scripts/benchmark/provider-execution-native.mjs';
const jpeg=Buffer.from([255,216,1,2,3,255,217]),hash=x=>createHash('sha256').update(x).digest('hex');
const image={type:'input_image',image_url:'data:image/jpeg;base64,'+jpeg.toString('base64'),detail:'high'};
const request=()=>({model:PROVIDER_EXECUTION_MODEL,max_output_tokens:50,input:[{role:'user',content:[{...image}]}]});
const proof=({mimeType,sha256,bytes})=>mimeType==='image/jpeg'&&sha256===hash(jpeg)&&bytes===jpeg.length;
test('only exact trusted JPEG bytes in user content can enter review',()=>{
 assert.equal(admitNativeRequest(request(),undefined,proof).imageCount,1);
 for(const callback of [undefined,()=>false,()=>({accepted:true})])assert.throws(()=>admitNativeRequest(request(),undefined,callback),/UNBOUNDED/);
 for(const part of [{...image,image_url:'https://example.test/a.jpg'},{...image,file_id:'x'},{...image,sha256:hash(jpeg)},{...image,image_url:image.image_url+'='},{type:'input_audio',input_audio:{data:'x'}},{...image,image_url:'data:image/jpeg;base64,'+Buffer.from([255,216,9,255,217]).toString('base64')}]){
  const body=request();body.input[0].content=[part];assert.throws(()=>admitNativeRequest(body,undefined,proof),/UNBOUNDED/);
 }
 for(const role of ['assistant','system','developer','tool']){const body=request();body.input[0].role=role;assert.throws(()=>admitNativeRequest(body,undefined,proof),/UNBOUNDED/);}
 const body=request();body.input[0].content=Array.from({length:7},()=>({...image}));assert.throws(()=>admitNativeRequest(body,undefined,proof),/UNBOUNDED/);
 assert.throws(()=>admitNativeRequest({model:PROVIDER_EXECUTION_MODEL,input:[{type:'function_call_output',call_id:'x',output:[image]}]},undefined,proof),/UNBOUNDED/);
});
function fixture({count=true,inputTokens=500,live=true,grant=true,settled=true}={}){
 const calls=[],seen=[],accepted=[];
 const upstream=async body=>{calls.push('inference');seen.push(body);return {providerRequestId:'review',actualTokens:40,body:'{}'};};
 if(count)upstream.countInputTokens=async body=>{calls.push('count');seen.push(body);return {inputTokens,requestHash:hash(JSON.stringify(body))};};
 const options={db:{rpc:async(name,args)=>{if(name.endsWith('_live'))return {data:live};calls.push(['reserve',args.p_tokens]);return grant?{data:'operation'}:{error:{message:'denied'}};}},grantToken:'test-grant-with-at-least-thirty-two-characters',trialId:'trial',executionEpoch:1,model:PROVIDER_EXECUTION_MODEL,upperTokens:10000,upstream,providerNamespace:'fixture',recordReceipt:async()=>{if(!settled)throw Error('unsettled');calls.push('settled');},imageProvenance:Object.assign(meta=>proof(meta),{accepted:images=>accepted.push(images)})};
 return {calls,seen,accepted,options};
}
test('images require exact input count and retain existing live, grant and output bounds',async()=>{
 for(const [settings,error]of [[{count:false},/INPUT_COUNT_UNAVAILABLE/],[{inputTokens:10000},/EXCEEDS_GRANT/],[{live:false},/EXECUTION_STOPPED/],[{grant:false},/ADMISSION_DENIED/]]){
  const f=fixture(settings);await assert.rejects(forwardAuthorizedModelRequest({...f.options,requestBody:request()}),error);assert.equal(f.calls.includes('inference'),false);assert.equal(f.accepted.length,0);
 }
 const f=fixture();await forwardAuthorizedModelRequest({...f.options,requestBody:request()});assert.deepEqual(f.calls,['count',['reserve',1574],'inference','settled']);assert.equal(f.seen[0],f.seen[1]);assert.equal(Object.isFrozen(f.seen[0].input[0].content[0]),true);assert.equal(f.accepted[0][0].sha256,hash(jpeg));
});
test('unsettled transmission or revoked image provenance cannot establish accepted screenshot evidence',async()=>{
 const f=fixture({settled:false});await assert.rejects(forwardAuthorizedModelRequest({...f.options,requestBody:request()}),/UPSTREAM_UNCERTAIN/);assert.equal(f.accepted.length,0);
 const g=fixture();g.options.imageProvenance=()=>false;await assert.rejects(forwardAuthorizedModelRequest({...g.options,requestBody:request()}),/UNBOUNDED/);assert.equal(g.calls.length,0);
});
test('provider-controlled review sends the counted detached image bytes and acknowledges only resolved inference',async()=>{
 const original=request(),seen=[],accepted=[];
 const upstream=Object.assign(async body=>{seen.push(body);return {providerRequestId:'review',actualTokens:null};},{countInputTokens:async body=>{seen.push(body);original.input[0].content[0].image_url='https://example.test/changed';return {inputTokens:500,requestHash:hash(JSON.stringify(body))};}});
 const forward=providerExecutionForwarder({assertLive:async()=>{},upstream,begin:async()=>{},resolve:async()=>{},stop:async()=>{throw Error('Unexpected stop');},imageProvenance:Object.assign(meta=>proof(meta),{accepted:images=>accepted.push(images)})});
 await forward(original,createNativeReasoningProvenance({usageOptional:true}));assert.equal(seen[0],seen[1]);assert.equal(seen[1].input[0].content[0].image_url,image.image_url);assert.equal(accepted.length,1);
});

test('the six review images at their largest fit one admitted request, on a first and on a later review',async()=>{
 const send=async sizes=>{
  const images=sizes.map(size=>Buffer.concat([Buffer.from([255,216]),randomBytes(size-4),Buffer.from([255,217])])),known=new Set(images.map(hash)),f=fixture();
  f.options.imageProvenance=Object.assign(({mimeType,sha256})=>mimeType==='image/jpeg'&&known.has(sha256),{accepted:list=>f.accepted.push(list)});
  // The instructions, the history and the tool results travel in the same body.
  const requestBody={...request(),input:[{role:'user',content:[{type:'input_text',text:'x'.repeat(200_000)},...images.map(bytes=>({...image,image_url:'data:image/jpeg;base64,'+bytes.toString('base64')}))]}]};
  await forwardAuthorizedModelRequest({...f.options,requestBody});return f.accepted[0].map(entry=>entry.sha256).sort().join()===[...known].sort().join();
 };
 // A first review has six sheets. A later one has four, and two desktop pairs under the limit they always had.
 assert.equal(await send(Array(6).fill(SHEET.maxBytes)),true);assert.equal(await send([...Array(4).fill(SHEET.maxBytes),250_000,250_000]),true);
 // Six pictures of the size a single one may have would not fit: this is why a sheet is smaller.
 await assert.rejects(send(Array(6).fill(250_000)),/EXCEEDS_GRANT/);
});
