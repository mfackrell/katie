// The owner's way to Intelligent Developer through Katie: the real route on the real records.
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startRecords} from './helpers/intelligent-developer.mjs';
import {modules} from './helpers/load-project-modules.mjs';

const owner='11111111-1111-4111-8111-111111111111',env={NEXT_PUBLIC_SUPABASE_URL:'https://records.example',NEXT_PUBLIC_SUPABASE_ANON_KEY:'anon',KATIE_OWNER_AUTH_USER_ID:owner,GITHUB_TOKEN:'katies-own-github-key'};
const people={owner:{id:owner,is_anonymous:false},guest:{id:'22222222-2222-4222-8222-222222222222',is_anonymous:true},stranger:{id:'33333333-3333-4333-8333-333333333333',is_anonymous:false}};
let records,route,asked,services,saved,realFetch=globalThis.fetch;
before(async()=>{
 records=await startRecords('intelligent-developer-owner-');
 saved=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
 // What the hosted database answers over HTTP: the result, or the error as JSON text.
 const client={rpc:async(name,args)=>{
  try{return {data:await records.rpc(name.replace('intelligent_developer_',''),Object.fromEntries(Object.entries(args).map(([key,value])=>[key.slice(2),value]))),error:null};}
  catch(error){return {data:null,error:{message:JSON.stringify({code:error.code,message:error.message})}};}
 }};
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),key=new Headers(init.headers).get('authorization')?.replace('Bearer ','');
  if(url==='https://records.example/auth/v1/user'){if(key==='outage')return new Response('',{status:503});return people[key]?Response.json(people[key]):new Response('',{status:401});}
  asked.push([url,key]);return services(url,key);
 };
 route=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>client}})('@/app/api/intelligent-developer/route');
});
beforeEach(()=>{asked=[];services=()=>Response.json({login:'owner'});});
after(async()=>{globalThis.fetch=realFetch;for(const [key,value] of Object.entries(saved??{}))if(value===undefined)delete process.env[key];else process.env[key]=value;await records?.stop();});

const headers=who=>({...(who?{cookie:`katie_session_access=${who}`}:{}),'content-type':'application/json'});
const answer=async response=>{const text=await response.text();assert.equal(response.headers.get('cache-control'),'no-store, private');assert.doesNotMatch(text,/-key/,'no answer ever contains a key');return [response.status,JSON.parse(text)];};
const get=(project,who='owner')=>route.GET(new Request('https://katie.example/api/intelligent-developer'+(project?`?project=${project}`:''),{headers:headers(who)})).then(answer);
const post=(body,who='owner')=>route.POST(new Request('https://katie.example/api/intelligent-developer',{method:'POST',headers:headers(who),body:typeof body==='string'?body:JSON.stringify(body)})).then(answer);
const connected=()=>get().then(([,body])=>body.connections.map(c=>c.service));
const assignment='Build a page that says hello.\n\n* Exactly “this” text, with every line kept.';

test('only the owner reaches Intelligent Developer',async()=>{
 const body={action:'assign',request:randomUUID(),assignment};
 for(const [who,status] of [[null,401],['nobody',401],['guest',403],['stranger',403],['outage',503]]){assert.equal((await get(undefined,who))[0],status);assert.equal((await post(body,who))[0],status);}
 const [status,overview]=await get();assert.equal(status,200);assert.deepEqual(overview.projects,[]);assert.deepEqual(overview.connections,[]);assert.equal(overview.settings.model,'claude-opus-5-6');
});

test('a project is assigned once, word for word, with the GitHub access Katie already has',async()=>{
 const request=randomUUID(),[status,{project}]=await post({action:'assign',request,assignment});assert.equal(status,200);
 assert.deepEqual(asked,[['https://api.github.com/user','katies-own-github-key']]);assert.deepEqual(await connected(),['github']);
 assert.deepEqual(await post({action:'assign',request,assignment}),[200,{project}]);assert.equal(asked.length,1);
 const [,detail]=await get(project);assert.equal(detail.requirements.body,assignment);assert.equal(detail.project.status,'working');assert.equal(detail.messages.length,1);
 assert.deepEqual(await post({action:'message',project,body:'Blue, please.'}),[200,{status:'working'}]);
 assert.deepEqual(await post({action:'stop',project}),[200,{ok:true}]);assert.equal((await get(project))[1].project.status,'stopped');
 assert.deepEqual(await post({action:'message',project,body:'One more thing'}),[409,{error:'The project has ended'}]);
});

test('an assignment does not wait for GitHub',async()=>{
 await post({action:'disconnect',service:'github'});services=()=>{throw new TypeError('no network');};
 assert.equal((await post({action:'assign',request:randomUUID(),assignment}))[0],200);assert.deepEqual(await connected(),[]);
});

test('a key is tried with its service before it is kept',async()=>{
 services=()=>new Response('',{status:401});
 assert.deepEqual(await post({action:'connect',service:'vercel',secret:'a-wrong-key'}),[400,{error:'Vercel did not accept this key.'}]);
 services=()=>new Response('',{status:500});
 assert.equal((await post({action:'connect',service:'supabase',secret:'a-good-key'}))[0],503);assert.deepEqual(await connected(),[]);
 services=()=>Response.json([]);
 assert.deepEqual(await post({action:'connect',service:'vercel',secret:'  a-good-key\n'}),[200,{ok:true}]);assert.deepEqual(asked.at(-1),['https://api.vercel.com/v2/user','a-good-key']);
 assert.deepEqual(await post({action:'connect',service:'github',katie:true}),[200,{ok:true}]);assert.deepEqual(asked.at(-1),['https://api.github.com/user','katies-own-github-key']);
 const before=asked.length;
 assert.equal((await post({action:'connect',service:'mail',secret:'some-mail-key'}))[0],400);
 assert.equal((await post({action:'connect',service:'mail',secret:'two words in a-key',host:'api.mail.example'}))[0],400);
 assert.deepEqual(await post({action:'connect',service:'Mail',secret:'some-mail-key',host:'API.mail.example',header:'X-Api-Key',prefix:''}),[200,{ok:true}]);assert.equal(asked.length,before);
 assert.deepEqual(await records.one(`select host,header,prefix from public.intelligent_developer_connections where service='mail'`),{host:'api.mail.example',header:'X-Api-Key',prefix:''});
 assert.deepEqual(await connected(),['github','mail','vercel']);
 await post({action:'disconnect',service:'mail'});assert.deepEqual(await connected(),['github','vercel']);
});

test('settings hold for new projects, and every refusal says what is wrong',async()=>{
 assert.deepEqual(await post({action:'configure',model:'gpt-6.3-astra',effort:'high',project_limit_usd:12,paused:true}),[200,{ok:true}]);
 const {settings}=(await get())[1];assert.deepEqual({...settings,alive:undefined},{model:'gpt-6.3-astra',effort:'high',project_limit_usd:12,paused:true,alive:undefined});
 const [,{project}]=await post({action:'assign',request:randomUUID(),assignment});assert.equal((await get(project))[1].project.model,'gpt-6.3-astra');
 await post({action:'configure',paused:false});assert.equal((await get())[1].settings.model,'gpt-6.3-astra');
 for(const [body,status,message] of [[{action:'configure',model:'another'},400,/not allowed/],[{action:'assign',request:randomUUID(),assignment:'short'},400,/at least a sentence/],
  [{action:'message',project:randomUUID(),body:'hello'},404,/does not exist/],[{action:'stop',project:'nothing'},400,/not allowed/],[{action:'explode'},400,/Unknown action/],['not json',400,/could not be read/],['null',400,/Unknown action/]]){
  const [code,{error}]=await post(body);assert.equal(code,status,JSON.stringify(body));assert.match(error,message);
 }
 assert.equal((await get(randomUUID()))[0],404);
});
