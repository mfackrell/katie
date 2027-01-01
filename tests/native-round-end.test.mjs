// A writing round that reaches its request cap ends as a finished turn and the delivery goes
// on with the work done so far. A worker sees the same packages as the verifier and is told
// what it cannot find out by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createNativeHttpBridge,nativeRoundEndReply,NATIVE_ROUND_END_NOTICE} from '../scripts/benchmark/native-http-bridge.mjs';
import {createNativePhaseBudget,classifyNativeStop} from '../scripts/benchmark/native-run-policy.mjs';
import {executeSharedNativePhase} from '../scripts/benchmark/shared-native-phase.mjs';
import {nativeCodexConfig,NATIVE_GATEWAY_URL} from '../scripts/benchmark/shared-native-policy.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const token='synthetic-client-token';
const sse=item=>{
 const response={id:'synthetic-response',object:'response',created_at:1,model:'synthetic-model',status:'completed',output:[item],usage:{input_tokens:3,output_tokens:2,total_tokens:5}};
 const events=[['response.created',{type:'response.created',response:{...response,status:'in_progress',output:[]}}],
  ['response.output_item.added',{type:'response.output_item.added',output_index:0,item}],['response.output_item.done',{type:'response.output_item.done',output_index:0,item}],
  ['response.completed',{type:'response.completed',response}]];
 return {contentType:'text/event-stream',body:events.map(([event,data])=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n').join('')+'data: [DONE]\n\n'};
};
const message=text=>({id:'msg_synthetic',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[],logprobs:[]}]});
// The trusted side of a run: a real per-round budget in front of a scripted provider.
async function gateway({caps,roundEnd,answer=()=>sse(message('synthetic reply')),forward,port=0}){
 const budget=createNativePhaseBudget(),failures=[],provider={calls:0};
 budget.begin({phase:'repair',budget:'repair',caps});
 const upstream=Object.assign(async body=>{provider.calls++;return {providerRequestId:'synthetic-'+provider.calls,actualTokens:5,...answer(provider.calls,body)};},{nonbillableFixture:true});
 const db={rpc:async name=>{if(forward)return forward();return name==='developer_gateway_execution_live'?{data:true}:{data:'operation-'+(provider.calls+1)};}};
 const server=createNativeHttpBridge({db,grantToken:'x'.repeat(48),developerProjectId:'project',executionEpoch:1,providerNamespace:'synthetic',upperTokens:10,upstream,recordReceipt:async()=>{},
  phaseBudget:budget,clientToken:token,onFailure:kind=>failures.push(kind),...(roundEnd===undefined?{}:{roundEnd})});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+server.address().port+'/v1';
 return {budget,failures,provider,base,close:()=>new Promise(resolve=>server.close(resolve)),
  post:body=>fetch(base+'/responses',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)})};
}
const request={model:'synthetic-model',stream:true,input:[{role:'user',content:'synthetic'}]};

test('the reply that ends a round is a complete response stream with the platform notice and no usage',()=>{
 const reply=nativeRoundEndReply('synthetic-model');
 assert.equal(reply.contentType,'text/event-stream');
 const events=reply.body.split('\n\n').filter(Boolean);
 assert.equal(events.at(-1),'data: [DONE]');
 assert.deepEqual(events.slice(0,-1).map(event=>event.split('\n')[0]),['event: response.created','event: response.output_item.added','event: response.output_item.done','event: response.completed']);
 const completed=JSON.parse(events.at(-2).split('\n')[1].slice(6)).response;
 assert.equal(completed.status,'completed');assert.equal(completed.model,'synthetic-model');
 assert.deepEqual(completed.usage,{input_tokens:0,output_tokens:0,total_tokens:0});
 assert.deepEqual(completed.output.map(item=>[item.type,item.role,item.content[0].text]),[['message','assistant',NATIVE_ROUND_END_NOTICE]]);
 assert.equal(completed.output.some(item=>item.type==='function_call'),false,'the reply never asks for another command');
 assert.match(NATIVE_ROUND_END_NOTICE,/^Platform notice: /);
 // General wording: no project, game, file, count or price.
 assert.doesNotMatch(NATIVE_ROUND_END_NOTICE,/\d|tic-tac|\btoe\b|checkers|chess|milestone|mission|playwright/i);
});

test('a writing round at its request cap gets the notice, the provider is not called again and nothing is recorded as a failure',async()=>{
 const run=await gateway({caps:{maxCalls:2,maxTokens:1000},roundEnd:()=>true});
 try{
  for(let call=1;call<=2;call++){const response=await run.post(request);assert.equal(response.status,200);assert.match(await response.text(),/synthetic reply/);}
  for(let extra=0;extra<3;extra++){
   const response=await run.post(request);
   assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'text/event-stream');
   const timeless=text=>text.replace(/"created_at":\d+/g,'"created_at":0');
   assert.equal(timeless(await response.text()),timeless(nativeRoundEndReply('synthetic-model').body),'the reply is the fixed notice');
  }
  assert.equal(run.provider.calls,2,'the cap on provider calls holds exactly');
  assert.deepEqual(run.failures,[]);
  assert.deepEqual({calls:run.budget.snapshot().calls,exhausted:run.budget.snapshot().exhausted},{calls:2,exhausted:'calls'});
 }finally{await run.close();}
});

test('the token cap of a writing round ends it the same way',async()=>{
 const run=await gateway({caps:{maxCalls:50,maxTokens:12},roundEnd:()=>true});
 try{
  assert.match(await (await run.post(request)).text(),/synthetic reply/);
  const capped=await run.post(request);
  assert.equal(capped.status,200);assert.match(await capped.text(),/Platform notice: /);
  assert.equal(run.provider.calls,1);assert.equal(run.budget.snapshot().exhausted,'tokens');assert.deepEqual(run.failures,[]);
 }finally{await run.close();}
});

test('reviews and runs without a delivery plan keep the stop: the request is denied and the run ends as plan_exhausted',async()=>{
 for(const roundEnd of [undefined,()=>false,()=>'yes']){
  const run=await gateway({caps:{maxCalls:1,maxTokens:1000},roundEnd});
  try{
   assert.equal((await run.post(request)).status,200);
   const denied=await run.post(request);
   assert.equal(denied.status,403);assert.deepEqual(await denied.json(),{error:{message:'GATEWAY_REQUEST_DENIED'}});
   assert.deepEqual(run.failures,['plan-exhausted']);
   assert.equal(classifyNativeStop({gatewayFailure:run.failures[0]}),'plan_exhausted');
  }finally{await run.close();}
 }
 // The host decides per request: the same bridge ends a repair round and stops a review.
 let phase='repair';
 const run=await gateway({caps:{maxCalls:0,maxTokens:1000},roundEnd:()=>['implementation','repair'].includes(phase)});
 try{
  assert.equal((await run.post(request)).status,200);assert.deepEqual(run.failures,[]);
  phase='final-review';
  assert.equal((await run.post(request)).status,403);assert.deepEqual(run.failures,['plan-exhausted']);
 }finally{await run.close();}
});

test('only the per-round budget of a streamed request ends a round; every other denial stays a denial',async()=>{
 const plain=await gateway({caps:{maxCalls:0,maxTokens:1000},roundEnd:()=>true});
 try{
  assert.equal((await plain.post({...request,stream:false})).status,403);
  const {stream:_stream,...unstreamed}=request;
  assert.equal((await plain.post(unstreamed)).status,403);
  assert.deepEqual(plain.failures,['plan-exhausted','plan-exhausted']);
 }finally{await plain.close();}
 for(const [code,kind] of [['GATEWAY_ADMISSION_DENIED','admission'],['GATEWAY_REQUEST_EXCEEDS_GRANT','admission'],['GATEWAY_SPENDING_CEILING','spending-ceiling'],['GATEWAY_EXECUTION_STOPPED','authorization'],['GATEWAY_UPSTREAM_UNCERTAIN','upstream-uncertain'],['SOMETHING_ELSE','gateway-failure']]){
  const run=await gateway({caps:{maxCalls:5,maxTokens:1000},roundEnd:()=>true,forward:async()=>{throw Error(code);}});
  try{assert.equal((await run.post(request)).status,403);assert.deepEqual(run.failures,[kind]);}finally{await run.close();}
 }
});

test('the host ends only writing rounds of a delivery plan this way and tells every phase its request allowance',()=>{
 const host=read('scripts/benchmark/native-development-host.mjs');
 assert.match(host,/roundEnd:\(\)=>\['implementation','repair'\]\.includes\(capacityPhase\)/);
 assert.match(host,/Number\.isSafeInteger\(phaseBudget\.snapshot\(\)\?\.maxCalls\)\?\['--setenv','KATIE_NATIVE_ROUND_CALLS',String\(phaseBudget\.snapshot\(\)\.maxCalls\)\]:\[\]/);
 const bridge=read('scripts/benchmark/native-http-bridge.mjs');
 assert.match(bridge,/error\?\.message==='GATEWAY_PHASE_BUDGET_EXHAUSTED'&&body\?\.stream===true&&roundEnd\(\)===true/);
 assert.match(bridge,/roundEnd=\(\)=>false/,'ending a round is opt-in');
});

test('a writing worker is told about dependencies, finishing and earlier rounds; every phase about its allowance',()=>{
 const child=read('scripts/benchmark/native-development-child.mjs');
 const constant=name=>{const found=child.match(new RegExp('\\nconst '+name+'=(.*);\\n'));assert.ok(found,name);return found[1];};
 const dependencies=constant('dependencies'),finishing=constant('finishing'),earlier=constant('earlier');
 assert.match(dependencies,/same locked packages as the trusted verifier/);
 assert.match(dependencies,/Nothing can be installed, added or upgraded/);
 assert.match(dependencies,/does not resolve here does not resolve for the verifier either/);
 assert.match(dependencies,/rewrite that file with what the repository already provides, or remove the file/);
 assert.match(finishing,/run again every check you can run here that failed/);
 assert.match(finishing,/keep fixing it in this turn/);
 assert.match(earlier,/git log --stat/);assert.match(earlier,/never restore an approach that has already failed/);
 for(const text of [dependencies,finishing,earlier,constant('limited')])assert.doesNotMatch(text,/tic-tac|\btoe\b|checkers|chess|milestone|mission|playwright|typecheck|\btsc\b/i,'general wording only');
 assert.match(child,/const anchored=efficiency\+reading\+turns\+allowance\+phaseStandard\+functionStandard\+controlStandard\+\(reviewing\?/,'reviews are told their allowance too');
 assert.match(child,/:prompts\[phase\]\+creationScope\+testScope\+editing\+dependencies\+finishing\+\(phase==='repair'\?earlier\+limited:''\)\);/);
 const limited=constant('limited');
 assert.match(limited,/two repairs did not solve ends the work/);assert.match(limited,/CHECK_DEFECT:/);assert.match(limited,/This accepts nothing/);assert.match(limited,/Never say it without having measured/);
 assert.match(child,/const roundCalls=Number\(process\.env\.KATIE_NATIVE_ROUND_CALLS\);/);
 assert.match(child,/Number\.isSafeInteger\(roundCalls\)&&roundCalls>0\?' REQUEST ALLOWANCE: this round allows '\+roundCalls\+' model requests in total/);
});

test('the worker checkout keeps the locked packages: the SDK is installed without discarding the lockfile',()=>{
 for(const workflow of ['.github/workflows/autonomous-development.yml','.github/workflows/benchmark-gateway-qualification.yml']){
  const text=read(workflow);
  const installs=text.split('\n').filter(line=>/npm install\b.*@openai\/codex-sdk@/.test(line));
  assert.ok(installs.length>0,workflow);
  for(const line of installs){
   assert.doesNotMatch(line,/--package-lock[= ]false|--no-package-lock/,workflow+': '+line.trim());
   assert.match(line,/--no-save/,'the manifest and the lockfile are never rewritten');
  }
 }
 const development=read('.github/workflows/autonomous-development.yml');
 const install=development.indexOf('npm install --no-save --ignore-scripts @openai/codex-sdk@');
 assert.ok(install>development.indexOf('- run: npm ci'),'the locked install comes first');
 assert.match(development.slice(install,install+400),/git diff --exit-code -- package\.json package-lock\.json/);
});

test('the repair contingency allows one round for every verification stage and one for a review change request',()=>{
 const policy=JSON.parse(read('config/delivery-policy.json'));
 // The trusted verifier's stages, in the order they run; it stops at the first one that fails.
 const declared=read('scripts/project-ci.mjs').match(/STAGE_IDS=Object\.freeze\(\[([^\]]+)\]\)/);
 assert.ok(declared,'the verifier declares its stages');
 const stages=declared[1].split(',').map(id=>id.trim().replace(/^'|'$/g,''));
 assert.ok(stages.length>=2&&stages.every(id=>/^[a-z][a-z-]*$/.test(id)),JSON.stringify(stages));
 assert.ok(policy.native.rounds.contingencyRepairs>=stages.length+1,'contingency '+policy.native.rounds.contingencyRepairs+' for '+stages.length+' stages');
 assert.match(policy.documentation['native.rounds.contingencyRepairs'],/one round for every verification stage and one for a review change request/);
});

// The pinned SDK is installed by the gateway qualification and by a development run, not by the
// ordinary test job, whose runner counts a skipped test as a failure: the test exists only where
// the SDK does. The gateway qualification requires the SDK, so the test cannot silently vanish there.
const sdk=await import('@openai/codex-sdk').then(module=>module.Codex,()=>null);
if(process.env.KATIE_REQUIRE_NATIVE_SDK==='1')assert.ok(sdk,'the pinned SDK is required here');
if(sdk)test('with the real SDK, a round at its cap finishes its turn: the commands that ran are kept and the worker exits cleanly',async()=>{
 const scratch=mkdtempSync(join(tmpdir(),'native-round-end-')),home=join(scratch,'home'),state=join(home,'.codex'),root=join(scratch,'work');
 mkdirSync(state,{recursive:true});mkdirSync(root,{recursive:true});
 const git=(...args)=>execFileSync('git',['-C',root,'-c','user.email=worker@example.invalid','-c','user.name=worker',...args],{stdio:'ignore'});
 execFileSync('git',['init','-q',root]);git('commit','-q','--allow-empty','-m','baseline');
 const command=n=>({id:'fc_'+n,type:'function_call',name:'exec_command',call_id:'call_'+n,status:'completed',arguments:JSON.stringify({cmd:"printf 'step "+n+"\\n' >> notes.txt"})});
 // A provider that would go on asking for commands for ever.
 // The SDK configuration accepts the platform's fixed gateway address only.
 const run=await gateway({caps:{maxCalls:3,maxTokens:100000},roundEnd:()=>true,answer:n=>sse(command(n)),port:Number(new URL(NATIVE_GATEWAY_URL).port)});
 try{
  assert.equal(run.base,NATIVE_GATEWAY_URL);
  writeFileSync(join(state,'config.toml'),nativeCodexConfig(run.base));
  const events=[];
  const result=await executeSharedNativePhase({Codex:sdk,arm:'full',phase:'repair',gateway:run.base,bearer:token,model:'synthetic-model',home,state,root,
   prompt:'Synthetic qualification only.',sandboxMode:'danger-full-access',onEvent:event=>{events.push(event.type);}});
  assert.equal(result.completed,true);
  assert.equal(result.reviewMessage,NATIVE_ROUND_END_NOTICE,'the final message of the turn is the platform notice');
  assert.equal(events.at(-1),'turn.completed');assert.equal(events.includes('turn.failed'),false);
  assert.equal(run.provider.calls,3,'exactly the capped number of provider calls');
  assert.deepEqual(run.failures,[]);
  assert.equal(readFileSync(join(root,'notes.txt'),'utf8'),'step 1\nstep 2\nstep 3\n','every command the provider asked for within the cap ran');
 }finally{
  await run.close();
  // The SDK still writes into its home after its last turn: every try starts anew, and what stays is no failure of the test.
  for(let left=40;left;left--)try{rmSync(scratch,{recursive:true,force:true});break;}catch{await new Promise(resolve=>setTimeout(resolve,250));}
 }
});
