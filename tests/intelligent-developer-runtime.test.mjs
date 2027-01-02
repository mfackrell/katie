// The parts of Intelligent Developer's runtime on their own: what a model call costs, what a
// machine may reach, who may open the records and what the tools accept.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {cost,meter,modelEndpoint,models,worstCase} from '../intelligent-developer/src/model.mjs';
import {networkPolicy} from '../intelligent-developer/src/network.mjs';
import {recordsClient} from '../intelligent-developer/src/records.mjs';
import {toolsEndpoint} from '../intelligent-developer/src/tools.mjs';
import {PERMANENT_INSTRUCTIONS,DEVELOPER,VERIFIER} from '../intelligent-developer/machine/instructions.mjs';
import {claims,identity,serve,startWorld,text} from './helpers/intelligent-developer-world.mjs';

const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} is not ${expected}`);
const stream=events=>new Response(events.map(e=>`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});

test('a call costs what the provider billed, otherwise what its tokens cost',()=>{
 near(cost('claude-opus-5-6',{input:1e6}),4);near(cost('claude-opus-5-6',{output:1e6}),20);near(cost('claude-opus-5-6',{read:1e6,write:1e6,writeHour:1e6,searches:3}),0.2+5+8+0.03);
 near(cost('gpt-6.3-astra',{input:200000,output:1000}),1.6+0.04);near(cost('gpt-6.3-astra',{input:273000,output:1000,read:1000}),273000*16/1e6+0.06+0.0008);
 const events=[{type:'message_start',message:{usage:{input_tokens:10,cache_read_input_tokens:1000,cache_creation_input_tokens:300,cache_creation:{ephemeral_1h_input_tokens:200},output_tokens:1}}},
  {type:'content_block_delta',delta:{type:'text_delta',text:'Hello'}},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:70,server_tool_use:{web_search_requests:2}}}];
 const read=(list,complete=true)=>{const m=meter('claude-opus-5-6'),bytes=new TextEncoder().encode(list.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''));for(let i=0;i<bytes.length;i+=7)m.chunk(bytes.subarray(i,i+7));return m.result(complete,9);};
 const counted=read(events);near(counted.cost_usd,(10*4+70*20+1000*.2+100*5+200*8)/1e6+.02);assert.equal(counted.assumed,false);
 assert.deepEqual(counted.usage,{input_tokens:10,output_tokens:70,cache_read_tokens:1000,cache_write_tokens:300});
 const billed=read([...events,{type:'message_stop',provider_metadata:{gateway:{cost:'0.0421',generationId:'gen_1'}}}]);near(billed.cost_usd,.0421);assert.equal(billed.generation,'gen_1');
 // Cut off in the middle: what was produced counts. Nothing reported at all: the whole hold counts.
 const cut=read([events[0],{type:'content_block_delta',delta:{type:'text_delta',text:'x'.repeat(3000)}}],false);assert.equal(cut.usage.output_tokens,1000);assert.equal(cut.assumed,true);
 assert.deepEqual([read([],false).cost_usd,read([],true).assumed],[9,true]);
});

test('a hold is at least what the call can cost',()=>{
 const body={max_tokens:32000,system:'s'.repeat(3000),messages:[{role:'user',content:'m'.repeat(30000)}],tools:[{name:'a',input_schema:{type:'object'}}]};
 assert.ok(worstCase('claude-opus-5-6',body)>=cost('claude-opus-5-6',{write:11000,output:32000}));
 const kept={...body,system:[{type:'text',text:'s',cache_control:{type:'ephemeral',ttl:'1h'}}]};assert.ok(worstCase('claude-opus-5-6',kept)>=cost('claude-opus-5-6',{writeHour:10000,output:32000}));
 const picture={...body,messages:[{role:'user',content:[{type:'image',source:{type:'base64',media_type:'image/png',data:'A'.repeat(4e6)}}]}]};
 assert.ok(worstCase('claude-opus-5-6',picture)<worstCase('claude-opus-5-6',body)+1);assert.ok(worstCase('claude-opus-5-6',{...body,tools:[{type:'web_search_20250305',name:'web_search',max_uses:8}]})>=.08);
 assert.deepEqual(Object.values(models).map(m=>m.gateway),['anthropic/claude-opus-5.6','openai/gpt-6.3-astra']);
});

test('the model endpoint keeps to the one model, passes no access on and settles every call once',async()=>{
 const got=[],calls=[];let answer=()=>Response.json({content:[],usage:{input_tokens:1,output_tokens:1},provider_metadata:{gateway:{cost:'0.02',generationId:'g'}}}),permit={allowed:true,call:'c1',model:'gpt-6.3-astra'};
 const upstream=await serve(async request=>{got.push({path:new URL(request.url).pathname,headers:Object.fromEntries(request.headers),body:await request.json()});return answer(request);});
 const later=[],endpoint=modelEndpoint({records:async(call,args)=>{calls.push([call,args]);return call==='reserve'?permit:null;},credential:async()=>'host-identity',gateway:upstream.url,after:p=>later.push(p)});
 const ask=(body,init={})=>endpoint(new Request('http://id/v1/messages',{method:'POST',body:JSON.stringify(body),headers:{authorization:'Bearer machine-access','x-api-key':'k',cookie:'c','anthropic-version':'2023-06-01','anthropic-beta':'b1','x-claude-code-session-id':'s1','x-claude-code-agent-id':'a1'},...init}),'digest');
 const hello={model:'claude-haiku-5-5',max_tokens:900000,messages:[{role:'user',content:'Hi'}]};
 assert.equal((await ask(hello)).status,200);
 assert.equal(got[0].path,'/v1/messages');assert.equal(got[0].body.model,'openai/gpt-6.3-astra');assert.equal(got[0].body.max_tokens,64000);
 assert.equal(got[0].headers.authorization,'Bearer host-identity');assert.deepEqual(['x-api-key','cookie','anthropic-beta','x-claude-code-session-id'].map(n=>got[0].headers[n]),[undefined,undefined,'b1','s1']);
 assert.deepEqual(calls.map(c=>c[0]),['reserve','settle']);assert.equal(calls[0][1].agent,'a1');assert.ok(calls[0][1].hold_usd['gpt-6.3-astra']>2.5&&calls[0][1].hold_usd['claude-opus-5-6']>1.2);assert.equal(calls[1][1].cost_usd,.02);assert.equal(calls[1][1].call,'c1');
 // A refused call costs nothing, whoever refuses it.
 calls.length=0;answer=()=>Response.json({error:{message:'Overloaded'}},{status:529,headers:{'retry-after':'7'}});
 const overloaded=await ask(hello);assert.equal(overloaded.status,529);assert.equal(overloaded.headers.get('retry-after'),'7');assert.deepEqual([calls[1][1].cost_usd,calls[1][1].http_status],[0,529]);
 for(const [reason,status] of [['busy',429],['limit',403],['ended',403]]){got.length=0;permit={allowed:false,reason};assert.equal((await ask(hello)).status,status);assert.equal(got.length,0);}
 permit={allowed:true,call:'c2',model:'claude-opus-5-6'};assert.equal((await ask({model:'x'})).status,400);
 // Whoever leaves in the middle of an answer still pays for it, exactly once.
 calls.length=0;answer=()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({type:'message_start',message:{usage:{input_tokens:1000,output_tokens:1}}})}\n\n`));}}),{headers:{'content-type':'text/event-stream'}});
 const reader=(await ask({...hello,stream:true})).body.getReader();await reader.read();await reader.cancel();await Promise.all(later);
 const settled=calls.filter(c=>c[0]==='settle');assert.equal(settled.length,1);assert.equal(settled[0][1].assumed,true);assert.ok(settled[0][1].cost_usd>=.004);
 // Nobody there: no cost, and a passing error for the caller.
 await upstream.close();calls.length=0;assert.equal((await ask(hello)).status,502);assert.equal(calls[1][1].cost_usd,0);
});

// The firewall of the host: the first rule that matches decides, and without one a request passes as it is.
const sent=(policy,method,url)=>{
 const {host,pathname}=new URL(url);
 const rule=(policy.allow[host]??[]).find(({match={}})=>(!match.method||match.method.includes(method))&&(!match.path||new RegExp(match.path.regex).test(pathname)));
 return rule?rule.response?.statusCode??Object.values(rule.transform[0].headers)[0]:'as it is';
};
test('a machine reaches the connected services, but no purchase, no boundary of its own and no closed system',()=>{
 const secrets=[{service:'github',secret:'gh'},{service:'vercel',secret:'vc'},{service:'supabase',secret:'sb'},{service:'mail',host:'api.mail.example',header:'X-Api-Key',prefix:'',secret:'ml'},{service:'notes',host:'api.notes.example',header:'Authorization',prefix:'Token',secret:'nt'}];
 const policy=role=>networkPolicy({url:'https://id.example',token:'access',role,secrets,closed:['prj_other','other-system','abcdefghijkl']});
 const git='Basic '+Buffer.from('x-access-token:gh').toString('base64'),own='prj_ls0ZTbC5GAclFGbBhiYpwLEInTwX',katie='prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL';
 const expected=[ // method, address, developer, verifier
  ['POST','https://id.example/sync','Bearer access','Bearer access'],['GET','https://example.com/','as it is','as it is'],
  ['GET','https://api.github.com/repos/o/r','Bearer gh','Bearer gh'],['POST','https://api.github.com/graphql','Bearer gh',403],['PUT','https://api.github.com/repos/o/r/pulls/1/merge','Bearer gh',403],
  ['GET','https://github.com/o/r.git/info/refs?service=git-upload-pack',git,git],['POST','https://github.com/o/r.git/git-upload-pack',git,git],['POST','https://github.com/o/r.git/git-receive-pack',git,403],
  ['GET','https://github.com/o/r','as it is','as it is'],['GET','https://github.com/login','as it is','as it is'],['GET','https://github.com/o/other-system.git/info/refs',403,403],['DELETE','https://api.github.com/repos/o/other-system',403,403],
  ['GET','https://api.vercel.com/v9/projects/site','Bearer vc','Bearer vc'],['POST','https://api.vercel.com/v13/deployments','Bearer vc',403],['DELETE','https://api.vercel.com/v9/projects/site','Bearer vc',403],
  ['GET','https://api.vercel.com/v10/projects/site/env','Bearer vc',403],['GET','https://api.vercel.com/v3/env/pull/site/production','Bearer vc',403],['GET','https://api.vercel.com/v1/env','Bearer vc',403],['GET','https://api.vercel.com/v10/projects/environment-site','Bearer vc','Bearer vc'],
  ['POST','https://api.vercel.com/v5/domains/buy',403,403],['POST','https://api.vercel.com/v1/registrar/domains/a.com/buy',403,403],['POST','https://api.vercel.com/v1/billing/buy',403,403],['GET','https://api.vercel.com/v1/registrar/domains/a.com/price','Bearer vc','Bearer vc'],
  ['POST',`https://api.vercel.com/v10/projects/${own}/env`,403,403],['PATCH','https://api.vercel.com/v9/projects/intelligent-developer',403,403],['GET','https://api.vercel.com/v2/sandboxes/sessions/s/cmd',403,403],['POST','https://api.vercel.com/v4/sandboxes',403,403],
  ['GET',`https://api.vercel.com/v10/projects/${katie}/env`,403,403],['GET','https://api.vercel.com/v3/env/pull/katie/production',403,403],['GET','https://api.vercel.com/v9/projects/katie','Bearer vc','Bearer vc'],['GET','https://api.vercel.com/v9/projects/katie-two/env','Bearer vc',403],['DELETE','https://api.vercel.com/v9/projects/prj_other',403,403],
  ['POST','https://api.supabase.com/v1/projects/ref/database/query','Bearer sb',403],['POST','https://api.supabase.com/v1/projects/ref/database/query/read-only','Bearer sb','Bearer sb'],['GET','https://api.supabase.com/v1/projects/ref/api-keys','Bearer sb',403],['GET','https://api.supabase.com/v1/projects/ref/config/auth','Bearer sb',403],
  ['POST','https://api.supabase.com/v1/projects','Bearer sb',403],['PATCH','https://api.supabase.com/v1/projects/ref/billing/addons',403,403],['GET','https://api.supabase.com/v1/projects','Bearer sb','Bearer sb'],
  ['GET','https://api.supabase.com/v1/projects/barclcqataqyvifoeyop/api-keys',403,403],['POST','https://api.supabase.com/v1/projects/barclcqataqyvifoeyop/database/query/read-only',403,403],['GET','https://api.supabase.com/v1/projects/abcdefghijkl',403,403],
  ['POST','https://api.mail.example/send','ml',403],['GET','https://api.mail.example/sent','ml','ml'],['GET','https://api.notes.example/','Token nt','Token nt'],
 ];
 for(const [method,url,developer,verifier] of expected){
  assert.equal(sent(policy('developer'),method,url),developer,`developer ${method} ${url}`);assert.equal(sent(policy('verifier'),method,url),verifier,`verifier ${method} ${url}`);
 }
});

test('ID is told exactly what the owner wrote, and the verifier is not ID',()=>{
 for(const sentence of ['You are Intelligent Developer, an autonomous senior software engineer entrusted with complete responsibility for delivering the projects assigned to you.',
  'Independently determine the most effective and efficient approach. Research, plan, architect, implement, test, troubleshoot, delegate and deploy as you deem necessary.',
  'Never manipulate acceptance criteria or weaken tests to manufacture success.','Continue working until independent production verification confirms completion or you encounter a genuine blocker requiring owner intervention.','Once complete, stop.'])assert.ok(PERMANENT_INSTRUCTIONS.includes(sentence));
 assert.ok(DEVELOPER.startsWith(PERMANENT_INSTRUCTIONS));assert.ok(!VERIFIER.includes('You are Intelligent Developer'));assert.match(VERIFIER,/original assignment is the only standard/);
});

test('a tool takes what it describes and says what was wrong',async()=>{
 const calls=[],endpoint=toolsEndpoint({records:async(call,args)=>{calls.push([call,args]);if(call==='ask')throw Object.assign(new Error('The project is not being worked on'),{code:'55000'});return call==='request_completion'?3:call==='recall'?[]:null;}});
 const rpc=async(role,body,method='POST')=>{const r=await endpoint(new Request('http://id/tools',{method,body:method==='POST'?JSON.stringify(body):undefined}),role,'digest');return {status:r.status,...(r.status===200?await r.json():{})};};
 const run=async(role,name,args)=>(await rpc(role,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})).result;
 assert.equal((await rpc('developer',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}})).result.protocolVersion,'2025-06-18');
 assert.equal((await rpc('developer',{jsonrpc:'2.0',method:'notifications/initialized'})).status,202);assert.equal((await rpc('developer',null,'GET')).status,405);assert.equal((await rpc('developer',{jsonrpc:'2.0',id:2,method:'other'})).error.code,-32601);
 const names=async role=>(await rpc(role,{jsonrpc:'2.0',id:1,method:'tools/list'})).result.tools.map(t=>t.name);
 assert.deepEqual(await names('developer'),['report_progress','ask_owner','request_completion','resources','remember','recall','forget']);assert.deepEqual(await names('verifier'),['submit_verdict','resources']);
 assert.equal((await run('developer','report_progress',{message:'Works.'})).content[0].text,'Sent. Continue.');assert.deepEqual(calls.pop(),['report',{access:'digest',body:'Works.',title:undefined}]);
 for(const [name,args] of [['report_progress',{}],['report_progress',{message:' '}],['report_progress',{message:1}],['report_progress',{message:'x',more:1}],['submit_verdict',{passed:true}],['request_completion',{report:'x',urls:['a',1]}]])assert.equal((await run('developer',name,args)).isError,true,name);
 for(const checks of [[],[{requirement:'x',passed:true}],[{requirement:'x',passed:'true',evidence:'y'}]])assert.equal((await run('verifier','submit_verdict',{passed:true,summary:'x',checks})).isError,true);
 assert.equal(calls.length,0);assert.match((await run('developer','ask_owner',{question:'Which?'})).content[0].text,/not being worked on/);
 assert.match((await run('developer','request_completion',{report:'Done.',urls:['https://a.example']})).content[0].text,/verification 3 has been requested/);assert.deepEqual(calls.pop()[1].delivery,{urls:['https://a.example'],notes:''});
});

test('only calls that may be repeated are sent again, and only when nobody refused them',async()=>{
 let answers=[];const seen=[];const server=await serve(async request=>{seen.push(await request.json());const [status,body]=answers.shift()??[200,{result:'ok'}];return Response.json(body,{status});});
 const records=recordsClient({url:server.url,identity:async()=>'token',pause:async()=>{}});
 answers=[[503,{error:{message:'later'}}],[422,{error:{code:'57014',message:'timeout'}}]];assert.equal(await records('settle',{call:1}),'ok');assert.equal(seen.length,3);
 seen.length=0;answers=[[503,{error:{message:'later'}}]];await assert.rejects(records('reserve',{}),/later/);assert.equal(seen.length,1);
 seen.length=0;answers=[[422,{error:{code:'28000',message:'over'}}]];await assert.rejects(records('brief',{}),error=>error.code==='28000');assert.equal(seen.length,1);
 await server.close();await assert.rejects(records('ask',{}),/could not be reached/);
});

let world;
before(async()=>{world=await startWorld({script:()=>text('Nothing.')});});
after(()=>world?.stop());
test('the records open only for the production runtime of ID, and only for its own calls',async()=>{
 const call=async(token,name='tick',args={})=>{const r=await fetch(world.gateway.url,{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify({call:name,args})});return [r.status,await r.json()];};
 const good=identity();assert.equal((await call(good))[0],200);
 const now=Math.floor(Date.now()/1000),[head,body,signature]=good.split('.'),unsigned=Buffer.from(JSON.stringify({alg:'none',kid:'test'})).toString('base64url');
 for(const [name,token] of Object.entries({
  issuer:identity({iss:'https://oidc.vercel.com'}),audience:identity({aud:'https://vercel.com/other'}),team:identity({owner_id:'team_other'}),project:identity({project_id:'prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL'}),
  preview:identity({environment:'preview'}),development:identity({environment:'development'}),expired:identity({exp:now-60}),early:identity({nbf:now+600}),unknownKey:identity({},{kid:'other'}),
  changed:[head,Buffer.from(JSON.stringify({...claims,exp:now+99999})).toString('base64url'),signature].join('.'),unsigned:`${unsigned}.${body}.`,none:'',service:'service-key'}))assert.equal((await call(token))[0],401,name);
 for(const name of ['assign','configure','connect','disconnect','owner_message','stop','overview','detail','wait','claim_machine; drop','../x'])assert.equal((await call(good,name))[0],404,name);
 const [status,answer]=await call(good,'brief',{access:'0'.repeat(64)});assert.equal(status,422);assert.equal(answer.error.code,'28000');
 assert.equal((await fetch(world.gateway.url)).status,404);
});

test('the runtime answers machines only, and only while they have access',async()=>{
 const ask=(path,method='POST',body={})=>fetch(world.runtime.url+path,{method,headers:{authorization:'Bearer guessed'},body:method==='POST'?JSON.stringify(body):undefined});
 assert.deepEqual(await (await ask('/health','GET')).json(),{ok:true,version:'test'});
 for(const path of ['/brief','/halt'])assert.equal((await ask(path)).status,401,path);assert.deepEqual(await (await ask('/sync')).json(),{run:false,ended:true,messages:[]});
 assert.equal((await ask('/v1/messages','POST',{messages:[]})).status,403);assert.equal(world.seen.length,0);
 const tool=await (await ask('/tools/developer','POST',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'report_progress',arguments:{message:'Hi'}}})).json();assert.equal(tool.result.isError,true);
 assert.equal((await ask('/other','GET')).status,404);assert.equal((await ask('/tools/owner')).status,404);
});
