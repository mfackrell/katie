import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac,generateKeyPairSync,sign} from "node:crypto";
import {bridgeConfig,controlHeaders,EXPECTED_CONTROL_ORIGIN} from "../lib/independent-time/owner-signing.ts";
import {verifiedVercelWorkload} from "../lib/independent-time/owner-transport.ts";
import {createOwnerProxy} from "../lib/independent-time/owner-proxy.ts";
import {parseCommand,parseRecords,parseReceipt,parseSection,parseSnapshot,validCursor} from "../lib/independent-time/owner-contract.ts";

const OWNER="11111111-1111-4111-8111-111111111111",OTHER="22222222-2222-4222-8222-222222222222";
const COMMAND="33333333-3333-4333-8333-333333333333";
const env={VERCEL:"1",VERCEL_ENV:"production",KATIE_IT_ALLOW_OWNER_MUTATIONS:"true",KATIE_INDEPENDENT_TIME_ENABLED:"true",KATIE_OWNER_AUTH_USER_ID:OWNER,KATIE_IT_CONTROL_ORIGIN:EXPECTED_CONTROL_ORIGIN,KATIE_IT_OWNER_BRIDGE_KEY:Buffer.alloc(32,7).toString("base64url")};
const snapshot={version:1,observedAt:"2026-12-21T14:00:00Z",trial:null};
const app="https://katie.example",base=app+"/api/independent-time";
const auth="Bearer owner-session-secret";
const TOKEN="fixture-verified-workload-token";
const owner=()=>Promise.resolve({id:OWNER,isAnonymous:false});
function request(path="",headers={},body){
 return new Request(base+path,{method:body===undefined?"GET":"POST",headers:{Authorization:auth,"Content-Type":"application/json",Origin:app,...headers},...(body===undefined?{}:{body:typeof body==="string"?body:JSON.stringify(body)})});
}
const pause={action:"pause",commandId:COMMAND,trialId:OTHER,expectedRevision:"rev1",reason:"QA owner pause"};
const activation={action:"activate_trial",commandId:COMMAND,trialId:OTHER,expectedRevision:"rev1",approvedBudgetMicrousd:100000000,configSha256:"a".repeat(64),authorization:"APPROVE TRIAL"};
function makeProxy(overrides={}){
 const calls=[],authCalls=[],workloadCalls=[];
 const deps={
  config:()=>bridgeConfig(env),
  authenticate:async req=>{authCalls.push(req);return owner();},
  verificationUnavailable:e=>e?.code==="auth-unavailable",
  verifiedWorkload:async req=>{workloadCalls.push(req);return TOKEN;},
  headers:controlHeaders,parseCommand,parseRecords,parseReceipt,parseSection,parseSnapshot,validCursor,
  fetch:async(url,init)=>{calls.push({url,init});return Response.json(snapshot);},
  ...overrides
 };
 return {run:createOwnerProxy(deps),calls,authCalls,workloadCalls};
}
const checkNoCache=res=>assert.equal(res.headers.get("cache-control"),"no-store, private, max-age=0");

test("feature disabled or mistargeted fails closed; owner verification not reached",async()=>{
 const p=makeProxy({config:()=>bridgeConfig({...env,KATIE_IT_CONTROL_ORIGIN:"https://attacker.example"})});
 const res=await p.run(request(),"GET");assert.equal(res.status,503);checkNoCache(res);assert.equal(p.calls.length,0);assert.equal(p.authCalls.length,0);
});
test("explicit current owner bearer required; stale HttpOnly cookie is not enough",async()=>{
 const p=makeProxy(),req=new Request(base,{headers:{Cookie:"katie_session_access=old-owner-cookie"}});
 const res=await p.run(req,"GET");assert.equal(res.status,403);assert.equal(p.authCalls.length,0);assert.equal(p.calls.length,0);
});
test("anonymous and non-owner signed-in users cannot dispatch",async()=>{
 for(const principal of [{id:OWNER,isAnonymous:true},{id:OTHER,isAnonymous:false}]){
  const p=makeProxy({authenticate:async()=>principal});
  assert.equal((await p.run(request(),"GET")).status,403);assert.equal(p.calls.length,0);assert.equal(p.workloadCalls.length,0);
 }
});
test("invalid owner session vs outage fail closed, no outbound authentication or call",async()=>{
 for(const [error,expected] of [[Error("secret"),403],[Object.assign(Error("secret"),{code:"auth-unavailable"}),503]]){
  const p=makeProxy({authenticate:async()=>{throw error;}});
  const res=await p.run(request(),"GET");assert.equal(res.status,expected);assert(!JSON.stringify(await res.json()).includes("secret"));assert.equal(p.calls.length,0);
 }
});
test("owner GET sends only fresh HMAC and verified workload to exact origin; no user headers, owner IDs or response credentials",async()=>{
 const p=makeProxy(),req=request("",{Cookie:"katie_session_access=leak-me","X-Actor-ID":OTHER,"x-vercel-trusted-oidc-idp-token":"attacker-token","X-Other-Credential":"leak-me"});
 const res=await p.run(req,"GET");assert.equal(res.status,200);assert.deepEqual(await res.json(),snapshot);checkNoCache(res);
 assert.equal(p.calls.length,1);const {url,init}=p.calls[0];assert.equal(url,EXPECTED_CONTROL_ORIGIN+"/v1/owner/snapshot");
 assert.equal(init.redirect,"error");assert.equal(init.cache,"no-store");assert(!("body" in init));
 const h=init.headers;
 assert.deepEqual(Object.keys(h).sort(),["Accept","x-it-owner-nonce","x-it-owner-signature","x-it-owner-timestamp","x-it-owner-version","x-vercel-trusted-oidc-idp-token"].sort());
 assert.equal(h["x-vercel-trusted-oidc-idp-token"],TOKEN);
 assert(!JSON.stringify(init).includes(OWNER));assert(!JSON.stringify(init).includes("leak-me"));assert(!JSON.stringify(init).includes(auth));assert(!JSON.stringify(init).includes("attacker-token"));
 const signed=["katie-independent-time-owner-v1",EXPECTED_CONTROL_ORIGIN,"GET","/v1/owner/snapshot",h["x-it-owner-timestamp"],h["x-it-owner-nonce"],createHash("sha256").update("").digest("hex")].join("\n");
 assert.equal(h["x-it-owner-signature"],createHmac("sha256",Buffer.from(env.KATIE_IT_OWNER_BRIDGE_KEY,"base64url")).update(signed).digest("hex"));
});
test("malicious query and cross-origin mutation rejected before any control dispatch",async()=>{
 const p=makeProxy();
 for(const q of ["?section=journal&section=tools","?cursor=aaa","?section=journal&cursor=https://bad.example","?destination=https://bad.example"]){
  assert.equal((await p.run(request(q),"GET")).status,400);
 }
 for(const origin of ["https://attacker.example","null",""]){
  assert.equal((await p.run(request("",{Origin:origin},pause),"POST")).status,403);
 }
 const missing=new Request(base,{method:"POST",headers:{Authorization:auth,"Content-Type":"application/json"},body:JSON.stringify(pause)});
 assert.equal((await p.run(missing,"POST")).status,403);
 assert.equal(p.calls.length,0);assert.equal(p.workloadCalls.length,0);
});
test("exact same-origin valid signed command; response only through receipt parser",async()=>{
 let captured;
 const receipt={version:1,commandId:COMMAND,accepted:true,observedAt:snapshot.observedAt,trialId:OTHER,revision:"rev2"};
 const p=makeProxy({fetch:async(url,init)=>{captured={url,init};return Response.json(receipt);}});
 const res=await p.run(request("",{},pause),"POST");
 assert.equal(res.status,200);assert.deepEqual(await res.json(),receipt);
 const {url,init}=captured;assert.equal(url,EXPECTED_CONTROL_ORIGIN+"/v1/owner/command");
 assert.equal(init.body,JSON.stringify(pause));assert.equal(init.headers["Content-Type"],"application/json");
 assert(!JSON.stringify(init).includes(OWNER));assert(!("Authorization" in init.headers));assert(!("Cookie" in init.headers));
 assert.equal(init.headers["x-vercel-trusted-oidc-idp-token"],TOKEN);
});
test("read-only commissioning rejects every ordinary mutation; authenticated snapshot and emergency stop remain available",async()=>{
 const config=()=>bridgeConfig({...env,KATIE_IT_ALLOW_OWNER_MUTATIONS:"false",KATIE_IT_ALLOW_TRIAL_ACTIVATION:"true"});
 assert.equal(config().mutationsEnabled,false);assert.equal(config().activationEnabled,false);
 const p=makeProxy({config});
 assert.equal((await p.run(request(),"GET")).status,200);assert.equal(p.calls.length,1);
 assert.equal((await p.run(request("",{},pause),"POST")).status,403);assert.equal(p.calls.length,1);
 const stop={...pause,action:"emergency_stop"};
 const receipt={version:1,commandId:COMMAND,accepted:true,observedAt:snapshot.observedAt,trialId:OTHER,revision:"rev2"};
 let sent;const q=makeProxy({config,fetch:async(url,init)=>{sent=JSON.parse(init.body);return Response.json(receipt);}});
 assert.equal((await q.run(request("",{},stop),"POST")).status,200);assert.equal(sent.action,"emergency_stop");
});
test("explicit deployment-level activation lock; no control dispatch before release flag",async()=>{
 assert.equal(bridgeConfig(env).activationEnabled,false);
 const p=makeProxy();const res=await p.run(request("",{},activation),"POST");
 assert.equal(res.status,403);assert.match((await res.json()).error,/activation is locked/i);assert.equal(p.calls.length,0);assert.equal(p.workloadCalls.length,0);
});
test("invalid command/body/media and oversized streamed payload deny before dispatch",async()=>{
 const p=makeProxy();
 for(const body of ["{bad",JSON.stringify({...pause,prodSecret:"bad"}),"x".repeat(128001)]){
  assert.equal((await p.run(request("",{},body),"POST")).status,400);
 }
 assert.equal((await p.run(request("",{"Content-Type":"text/plain"},pause),"POST")).status,400);
 assert.equal(p.calls.length,0);assert.equal(p.workloadCalls.length,0);
});
test("no verified project workload means no control dispatch; preview cannot fall back to a bypass",async()=>{
 const p=makeProxy({verifiedWorkload:async()=>null});
 assert.equal((await p.run(request(),"GET")).status,503);assert.equal(p.calls.length,0);
});
test("malformed receiver response, credential-shaped extra field, redirect and unknown mutation fail closed without retry",async()=>{
 for(const response of [
  ()=>Response.json({...snapshot,credential:"bad"}),
  ()=>new Response("login",{headers:{"Content-Type":"text/html"}}),
  ()=>new Response(null,{status:302,headers:{Location:"https://bad.example"}})
 ]){
  let n=0;const p=makeProxy({fetch:async()=>{n++;return response();}});
  const res=await p.run(request(),"GET");assert.equal(res.status,503);assert.equal(n,1);
 }
 let n=0;const p=makeProxy({fetch:async()=>{n++;throw Error("possible accepted command: secret payload");}});
 const res=await p.run(request("",{},pause),"POST");assert.equal(res.status,503);assert.match((await res.json()).error,/outcome unavailable/i);assert.equal(n,1);
});

const issuer="https://oidc.vercel.com/mark-fackrells-projects",jwks=issuer+"/.well-known/jwks";
const now=Date.parse("2026-12-21T14:00:00Z"),seconds=Math.floor(now/1000);
const workloadEnv={VERCEL:"1",VERCEL_ENV:"production",VERCEL_DEPLOYMENT_ID:"dpl_example",VERCEL_PROJECT_ID:"prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL"};
const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const publicJwk={...publicKey.export({format:"jwk"}),kid:"fixture-key",use:"sig",alg:"RS256"};
const claims={iss:issuer,aud:"https://vercel.com/mark-fackrells-projects",sub:"owner:mark-fackrells-projects:project:katie:environment:production",iat:seconds-5,nbf:seconds-5,exp:seconds+3600,owner:"mark-fackrells-projects",owner_id:"team_fkQW9U6HmEWorlK5vgi0cOmb",project:"katie",project_id:"prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL",deployment_id:"dpl_example",environment:"production"};
const part=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(overrides={},head={}){
 const unsigned=part({typ:"JWT",alg:"RS256",kid:"fixture-key",...head})+"."+part({...claims,...overrides});
 return unsigned+"."+sign("RSA-SHA256",Buffer.from(unsigned),privateKey).toString("base64url");
}
function fakeIssuer(){
 const calls=[];
 return {calls,fetcher:async(url,init)=>{
  calls.push({url,init});assert.equal(init.redirect,"error");assert.deepEqual(init.headers,{Accept:"application/json"});
  if(url===issuer+"/.well-known/openid-configuration")return Response.json({issuer,jwks_uri:jwks});
  assert.equal(url,jwks);return Response.json({keys:[publicJwk]});
 }};
}
test("actual RSA verification of fixture JWT pinned to exact production Katie project/team/audience and deployment",async()=>{
 const valid=jwt(),fixture=fakeIssuer(),cache=new Map();
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":valid}),workloadEnv,fixture.fetcher,now,cache),valid);
 assert.equal(fixture.calls.length,2);
 assert(!JSON.stringify(fixture.calls).includes(valid));
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":valid}),workloadEnv,fixture.fetcher,now+1000,cache),valid);
 assert.equal(fixture.calls.length,2);
});
test("no browser bearer/cookie/query/trusted-source-header/env-token fallback and no preview",async()=>{
 const valid=jwt(),fixture=fakeIssuer();
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-trusted-oidc-idp-token":valid,Authorization:"Bearer "+valid}),{...workloadEnv,VERCEL_OIDC_TOKEN:valid},fixture.fetcher,now,new Map()),null);
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":valid}),{...workloadEnv,VERCEL_ENV:"preview"},fixture.fetcher,now,new Map()),null);
 assert.equal(fixture.calls.length,0);
});
test("wrong project, team, subject, audience, environment, deployment, issuer and expired tokens rejected before network",async()=>{
 const fixture=fakeIssuer();
 for(const changes of [{project_id:"prj_wrong"},{owner_id:"team_wrong"},{sub:"wrong"},{aud:"wrong"},{environment:"preview"},{deployment_id:"dpl_wrong"},{iss:"https://evil.example"},{exp:seconds-1},{exp:seconds+100000},{iat:seconds+100},{nbf:seconds+100}]){
  assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":jwt(changes)}),workloadEnv,fixture.fetcher,now,new Map()),null);
 }
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":jwt({}, {alg:"none"})}),workloadEnv,fixture.fetcher,now,new Map()),null);
 assert.equal(fixture.calls.length,0);
});
test("bad signature and hostile JWKS URI are rejected",async()=>{
 const token=jwt(),[a,b,s]=token.split("."),bad=a+"."+b+"."+Buffer.alloc(Buffer.from(s,"base64url").length,1).toString("base64url");
 const fixture=fakeIssuer();assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":bad}),workloadEnv,fixture.fetcher,now,new Map()),null);
 let n=0;const hostile=async()=>{n++;return Response.json({issuer,jwks_uri:"https://bad.example/jwks"});};
 assert.equal(await verifiedVercelWorkload(request("",{"x-vercel-oidc-token":token}),workloadEnv,hostile,now,new Map()),null);assert.equal(n,1);
});
