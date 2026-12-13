import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

const scheduled=JSON.parse(readFileSync('vercel.json','utf8')).crons.map(cron=>cron.path);
const cronSecret='isolated-test-scheduled-request';
const origin='https://example.test';

function configure(t){
 const values={CRON_SECRET:cronSecret,VERCEL_ENV:'production',
  NEXT_PUBLIC_SUPABASE_URL:'https://test-db.example.test',NEXT_PUBLIC_SUPABASE_ANON_KEY:'test-public-key'};
 for(const [name,value] of Object.entries(values)){
  const old=process.env[name];process.env[name]=value;
  t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old;});
 }
}
const request=(path,method='GET',credential=cronSecret)=>({
 nextUrl:new URL(origin+path),method,headers:new Headers({authorization:'Bearer '+credential}),cookies:{get:()=>undefined}
});
const middlewareForTest=()=>modules({'next/server':{NextResponse:{
 next:()=>new Response(null,{status:204}),json:(data,opts)=>Response.json(data,opts)
}}})('@/middleware').middleware;

test('each scheduled GET defers before work during a database outage, then resumes on the next healthy tick',async t=>{
 configure(t);
 const middleware=middlewareForTest();
 let status=522;
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  calls.push({url,opts});
  if(status===0)throw new Error('connection lost');
  return new Response(null,{status});
 });
 for(const path of scheduled){
  const res=await middleware(request(path));
  assert.equal(res.status,503,path);
  assert.match(res.headers.get('cache-control'),/no-store/);
 }
 assert.equal(calls.length,scheduled.length);
 for(const {url,opts} of calls){
  assert.equal(url,'https://test-db.example.test/rest/v1/model_registry?limit=0');
  assert.equal(opts.method,'HEAD');
  assert.deepEqual(opts.headers,{apikey:'test-public-key'});
  assert.ok(opts.signal instanceof AbortSignal);
  assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');
 }
 for(const code of [0,408,429,503,200,401,403]){
  status=code;
  assert.equal((await middleware(request('/api/internal/missions/run'))).status,
   [200,401,403].includes(code)?204:503);
 }
 const count=calls.length;
 for(const req of [request(scheduled[0],'GET','incorrect'),request(scheduled[0],'POST'),
  request('/api/internal/unrelated'),request('/api/session','POST')]){
  assert.equal((await middleware(req)).status,204,'original route authorization stays in charge');
 }
 assert.equal(calls.length,count);
});

test('an Auth outage cannot exchange the existing identity for a guest or rotate its cookies',async t=>{
 configure(t);
 let guests=0,reads=0;
 t.mock.method(globalThis,'fetch',async()=>{reads++;return new Response(null,{status:522});});
 const route=modules({'@supabase/supabase-js':{createClient:()=>{guests++;throw Error('guest during outage');}}})('@/app/api/session/route');
 const response=await route.POST({nextUrl:new URL(origin+'/api/session'),
  headers:new Headers({origin,cookie:'katie_session_access=test-session'})});
 assert.equal(response.status,503);assert.equal(response.headers.has('set-cookie'),false);
 assert.equal(reads,1);assert.equal(guests,0);
});

test('guest Auth attempts share a deadline and never gain workspace access on timeout',async t=>{
 configure(t);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(_url,options)=>{calls.push(options);throw Error('unavailable');});
 const route=modules({'@supabase/supabase-js':{createClient:(url,_key,opts)=>({auth:{
  async signInAnonymously(){
   for(let i=0;i<2;i++)await opts.global.fetch(url,{method:'POST'}).catch(()=>{});
   return {error:new Error('unavailable')};
  }
 }})}})('@/app/api/session/route');
 const res=await route.POST({nextUrl:new URL(origin+'/api/session'),headers:new Headers({origin})});
 assert.equal(res.status,503);assert.equal(res.headers.has('set-cookie'),false);
 assert.equal(calls.length,2);assert.ok(calls[0].signal instanceof AbortSignal);
 assert.equal(calls[0].signal,calls[1].signal);
});

test('focus, visibility and the periodic session check share one verification and respect sign-out',async()=>{
 const {default:ts}=await import('typescript');
 const listeners=new Map(),updates=[],requests=[];
 let cleanup,tick;
 const events={addEventListener:(event,fn)=>listeners.set(event,fn),removeEventListener:event=>listeners.delete(event)};
 const document={...events,visibilityState:'visible',hidden:false};
 const window={...events,setInterval:fn=>{tick=fn;return 1;},clearInterval:()=>{}};
 const react={useEffect:fn=>{cleanup=fn();},useState:initial=>[initial,v=>updates.push(v)]};
 const dependencies={
  react,'react/jsx-runtime':{jsx:()=>null,jsxs:()=>null},
  '@/lib/tools/browser-owner-session':{ownerSessionBearer:async()=> 'fixture-owner'},
  'next/navigation':{usePathname:()=>'/work'},
  '@/lib/standalone-accounting/session-routes':{requiresKatieWorkspaceSession:()=>true}
 };
 const source=readFileSync('components/chat-session-gate.tsx','utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const mount=new Function('exports','require','window','document','fetch',code+';return VerifiedWorkspaceSession;');
 const gate=mount({},id=>dependencies[id],window,document,(_url,opts)=>new Promise(resolve=>requests.push({opts,resolve})));
 gate({children:null}); await new Promise(resolve=>setImmediate(resolve));
 listeners.get('focus')();listeners.get('visibilitychange')();tick();
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,1);
 listeners.get('katie-owner-session-changed')({detail:{guestReset:true}});
 assert.equal(requests.length,2);assert.equal(requests[0].opts.signal.aborted,true);
 assert.equal(requests[1].opts.headers['x-katie-guest-reset'],'1');
 assert.equal(requests[1].opts.headers.Authorization,undefined);
 requests[0].resolve({ok:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(updates.includes('ready'),false);
 requests[1].resolve({ok:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(updates.includes('ready'),true);
 document.hidden=true;tick();await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,2);
 cleanup();assert.equal(listeners.size,0);
});

test('Auth outages deny access as temporary errors, preserving the owner session for recovery',async t=>{
 configure(t);
 const middleware=middlewareForTest();
 const old=process.env.KATIE_OWNER_AUTH_USER_ID;
 process.env.KATIE_OWNER_AUTH_USER_ID='owner';
 t.after(()=>{if(old===undefined)delete process.env.KATIE_OWNER_AUTH_USER_ID;else process.env.KATIE_OWNER_AUTH_USER_ID=old;});
 let status=503, calls=0;
 t.mock.method(globalThis,'fetch',async()=>{
  calls++;
  if(!status)throw Error('transport timeout');
  return status===200?Response.json({id:'owner',is_anonymous:false}):new Response(null,{status});
 });
 for(const bad of ['incorrect-machine','a..b']){
  assert.equal((await middleware(request('/api/version?mission79_verify=wrong','GET',bad))).status,401);
 }
 assert.equal((await middleware(request('/api/chats','GET',process.env.CRON_SECRET))).status,401);
 assert.equal(calls,0);
 for(const [code,expected] of [[0,503],[522,503],[429,503],[401,401],[403,401],[200,204]]){
  status=code;assert.equal((await middleware(request('/api/chats','GET','header.payload.signature'))).status,expected);
 }
 assert.equal(calls,6);
 assert.equal((await middleware(request('/api/chats','GET','opaque-owner-access'))).status,204);
 assert.equal(calls,7);
});

test('a stalled guest SDK cannot outlive its transport deadline or rotate a cookie',async t=>{
 configure(t);
 const controller=new AbortController();
 t.mock.method(AbortSignal,'timeout',()=>controller.signal);
 const route=modules({'@supabase/supabase-js':{createClient:()=>({auth:{
  async signInAnonymously(){controller.abort();return new Promise(()=>{});}
 }})}})('@/app/api/session/route');
 const res=await route.POST({nextUrl:new URL(origin+'/api/session'),headers:new Headers({origin})});
 assert.equal(res.status,503);
 assert.equal(res.headers.has('set-cookie'),false);
});

test('idle workspace polling backs off, focus refreshes and active work returns to the normal cadence',async t=>{
 const ts=(await import('typescript')).default;
 const source=readFileSync('components/workspace-data.ts','utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const react={useCallback:f=>f,useEffect:f=>{cleanup=f()},useRef:current=>({current}),useState:v=>[v,()=>{}]};
 let now=0, cleanup, tick, focus;
 const pending=[], doc={hidden:false};
 const win={addEventListener:(name,fn)=>{assert.equal(name,'focus');focus=fn},removeEventListener:()=>{focus=null}};
 const resource=new Function('exports','require','window','document','fetch','setInterval','clearInterval','Date',code+';return useResource;');
 const useResource=resource({},()=>react,win,doc,()=>new Promise(resolve=>pending.push(resolve)),
   (fn,ms)=>{tick=fn;assert.equal(ms,15000);return 1},()=>{tick=null},class extends Date{static now(){return now}});
 const deliver=async active=>{
   assert.equal(pending.length,1);
   pending.shift()({ok:true,json:async()=>({active})});
   await new Promise(resolve=>setImmediate(resolve));
 };
 useResource('/api/work',data=>data.active?15000:60000);
 focus();tick();await deliver(false);
 for(now=15000;now<60000;now+=15000)tick();
 assert.equal(pending.length,0);
 tick();await deliver(false);
 now=61000;focus();await deliver(true);
 now=90000;tick();await deliver(true);
 doc.hidden=true;now=105000;tick();focus();assert.equal(pending.length,0);
 doc.hidden=false;focus();await deliver(false);
 cleanup();assert.equal(tick,null);assert.equal(focus,null);
});
