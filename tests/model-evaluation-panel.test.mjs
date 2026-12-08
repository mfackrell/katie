import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// The real client component and event handlers run against isolated,
// authenticated fixture responses. No live credentials, inference or writes.
const code = ts.transpileModule(readFileSync("components/model-evaluation-panel.tsx","utf8"),{
  fileName:"model-evaluation-panel.tsx",
  compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const chat={id:"chat-test",actorId:"actor-test",title:"Qualification conversation"};
const models=[{provider:"openai",modelId:"gpt-5-mini-2025-08-07"},{provider:"google",modelId:"gemini-3.5-flash-lite"}];
const fixtures=Array.from({length:7},(_,i)=>({id:"fixture-"+(i+1),label:"Fixture "+(i+1)}));
const hash="a".repeat(64),requestId="fixture-evaluation-request";
const key="katie.modelEvaluation.v1";
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function harness({active=false,saved,existingStatus,wrongQuote=false,authenticated=true,failRun=false,wrongResidual=false}={}){
  const slots=[],requests=[],storage=new Map();
  if(active){storage.set("katie.activeActorId",chat.actorId);storage.set("katie.activeChatId",chat.id);}
  if(saved)storage.set(key,JSON.stringify(saved));
  let cursor=0;
  const react={useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;
    return [slots[i],next=>{slots[i]=typeof next==="function"?next(slots[i]):next;}];},
    useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
    useEffect(){}};
  const jsx=(type,props)=>({type,props});
  const mocks={react,"react/jsx-runtime":{jsx,jsxs:jsx,Fragment:"fragment"},
    "@/lib/tools/browser-owner-session":{ownerConversationHeaders:async()=>authenticated?{Authorization:"Bearer fixture-session","Content-Type":"application/json"}:{}},
    "@/components/self-tools-owner-session":{SelfToolsOwnerSession:()=>null}};
  const ok=data=>({ok:true,status:200,json:async()=>data});
  const error=(data,status=403)=>({ok:false,status,json:async()=>({error:data})});
  const exports={};
  runInNewContext(code,{exports,URLSearchParams,require(name){assert.ok(name in mocks,name);return mocks[name];},
    window:{localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}},
    fetch:async(url,options)=>{
      const body=options.body?JSON.parse(options.body):null;
      requests.push({url,method:options.method??"GET",headers:options.headers,body});
      assert.equal(options.headers.Authorization,"Bearer fixture-session");
      if(url==="/api/chats")return ok({chats:[chat]});
      if(url.includes("requestId="))return existingStatus?ok({requestId,status:existingStatus}):error("Workflow not found");
      if(options.method!=="POST")return url.includes("actorId=actor-test")&&url.includes("chatId=chat-test")?
        ok({models,fixtures,maxSpendingMicrousd:"2000000"}):error("Scope denied");
      if(body.operation==="preview"&&body.recoverySourceRequestId){
        assert.equal(body.recoverySourceRequestId,requestId);
        const calls=models.map(model=>({...model,fixtureId:fixtures[0].id,reservedMicrousd:"1000"}));
        return ok({requestId:"residual-request",planHash:"b".repeat(64),blockers:[],calls,reservedMicrousd:"2000",
          spendingLimitMicrousd:wrongResidual?"2000000":"1910126",recovery:{sourceRequestId:requestId,sourcePlanHash:hash,sourcePacketSha256:"c".repeat(64),receiptBindingsSha256:"d".repeat(64),settledMicrousd:"89874",originalLimitMicrousd:"2000000"}});
      }
      if(body.operation==="preview"){
        const calls=body.fixtureIds.flatMap(fixtureId=>body.models.map(model=>({...model,fixtureId,reservedMicrousd:"1000"})));
        if(wrongQuote)calls[0]={...calls[0],modelId:"unapproved-alias"};
        return ok({requestId,planHash:hash,blockers:[],calls,reservedMicrousd:String(calls.length*1000),spendingLimitMicrousd:body.spendingLimitMicrousd});
      }
      if(body.operation==="run")return failRun?error("Lost response",503):ok({requestId,status:"completed"});
      throw Error("Unexpected operation");
    }},{filename:"model-evaluation-panel.js"});
  return {requests,storage,render(){cursor=0;return exports.ModelEvaluationPanel();}};
}
function all(node){if(Array.isArray(node))return node.flatMap(all);if(!node||typeof node!=="object")return [];
  return [node,...all(node.props?.children)];}
function button(h,label){return all(h.render()).find(n=>n.type==="button"&&n.props.children===label);}
function click(h,label){const b=button(h,label);assert.ok(b,label);assert.ok(!b.props.disabled,label+" disabled");b.props.onClick();}
function content(node){if(Array.isArray(node))return node.map(content).join("");if(node&&typeof node==="object")return content(node.props?.children);return typeof node==="string"||typeof node==="number"?String(node):"";}
async function open(h){h.render().props.onToggle({currentTarget:{open:true}});click(h,"Load owner evaluation settings");await flush();}
function selectModels(h){const selects=all(h.render()).filter(n=>n.type==="select");assert.equal(selects.length,2);
  selects[0].props.onChange({target:{value:"openai:"+models[0].modelId}});
  all(h.render()).filter(n=>n.type==="select")[1].props.onChange({target:{value:"google:"+models[1].modelId}});}
const saved={actorId:chat.actorId,chatId:chat.id,models,fixtureIds:fixtures.slice(1).map(f=>f.id),requestId,planHash:hash,spendingLimitMicrousd:"2000000"};
test("missing active context recovers through the existing authenticated conversation picker; full suite selected by default",async()=>{
  const h=harness();await open(h);
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].url,"/api/chats");
  const picker=all(h.render()).find(n=>n.type==="select");assert.ok(picker);
  picker.props.onChange({target:{value:chat.id}});await flush();
  assert.match(content(h.render()),/7 of 7 selected \(14 model calls\)/);
  assert.equal(all(h.render()).filter(n=>n.type==="input"&&n.props.checked===true).length,7);
  assert.ok(h.requests.every(r=>r.method==="GET"),"Scope selection cannot dispatch inference");
});
test("recovery uses the exact saved workflow, not a new experiment; completed calls cannot be resumed",async()=>{
  const h=harness({saved,existingStatus:"completed"});await open(h);
  assert.match(content(h.render()),/6 of 7 selected \(12 model calls\)/);
  assert.match(content(h.render()),/Status: completed/);
  assert.ok(!button(h,"Resume exact saved evaluation within its original limit"));
  assert.ok(!button(h,"Run this evaluation within the displayed limit"));
  assert.ok(h.requests.every(r=>r.method==="GET"));
  assert.equal(JSON.parse(h.storage.get(key)).requestId,requestId);
});
test("exact quote lists the approved identities and all 14 calls; changing a fixture invalidates the old run",async()=>{
  const h=harness({active:true});await open(h);selectModels(h);
  click(h,"Preview evaluation and cost");await flush();
  assert.match(content(h.render()),/Exact quote: openai:gpt-5-mini-2025-08-07 \/ google:gemini-3.5-flash-lite · 7 fixtures · 14 calls/);
  const prior=button(h,"Run this evaluation within the displayed limit");assert.ok(prior&&!prior.props.disabled);
  all(h.render()).filter(n=>n.type==="input")[0].props.onChange({target:{checked:false}});
  assert.match(content(h.render()),/Partial evaluation\. Not included: Fixture 1/);
  assert.ok(!button(h,"Run this evaluation within the displayed limit"));
  assert.equal(button(h,"Resume exact saved evaluation within its original limit").props.disabled,true);
  assert.equal(h.requests.filter(r=>r.body?.operation==="run").length,0);
});
test("incorrect model in returned quote is rejected before persistence or dispatch",async()=>{
  const h=harness({active:true,wrongQuote:true});await open(h);selectModels(h);
  click(h,"Preview evaluation and cost");await flush();
  assert.match(content(h.render()),/quote does not match the exact selected models/);
  assert.ok(!h.storage.has(key));assert.ok(!button(h,"Run this evaluation within the displayed limit"));
});
test("unauthenticated Settings cannot list conversations or dispatch",async()=>{
  const h=harness({authenticated:false});await open(h);
  assert.match(content(h.render()),/Sign in to Katie as the owner/);assert.equal(h.requests.length,0);
});
test("lost response keeps the original submitted identity; recovery cannot create another budget",async()=>{
  const h=harness({active:true,failRun:true});await open(h);selectModels(h);click(h,"Preview evaluation and cost");await flush();
  click(h,"Run this evaluation within the displayed limit");await flush();
  assert.equal(JSON.parse(h.storage.get(key)).submitted,true);
  assert.equal(h.requests.filter(r=>r.body?.operation==="run").length,1);
  click(h,"Preview evaluation and cost");await flush();
  assert.match(content(h.render()),/Recover the saved evaluation/);
  assert.equal(h.requests.filter(r=>r.body?.operation==="preview").length,1);
  const reload=harness({saved:JSON.parse(h.storage.get(key))});await open(reload);
  assert.match(content(reload.render()),/Recover this exact request/);
  assert.equal(reload.requests.filter(r=>r.method==="POST").length,0);
});

test("completed partial comparison recovers only the missing fixture using its original residual cap",async()=>{
  const h=harness({saved,existingStatus:"completed"});await open(h);
  assert.equal(button(h,"Preview evaluation and cost").props.disabled,true);
  click(h,"Preview only missing fixtures using remaining original limit");await flush();
  assert.match(content(h.render()),/1 fixtures · 2 calls/);
  const recovered=JSON.parse(h.storage.get(key));
  assert.equal(recovered.recoverySourceRequestId,requestId);
  assert.equal(recovered.requestId,"residual-request");
  assert.equal(recovered.spendingLimitMicrousd,"1910126");
  assert.deepEqual(recovered.fixtureIds,[fixtures[0].id]);
  assert.deepEqual(recovered.models,models);
  click(h,"Run this evaluation within the displayed limit");await flush();
  const runs=h.requests.filter(r=>r.body?.operation==="run");
  assert.equal(runs.length,1);assert.equal(runs[0].body.recoverySourceRequestId,requestId);
  assert.equal(runs[0].body.spendingLimitMicrousd,"1910126");
  assert.deepEqual(runs[0].body.fixtureIds,[fixtures[0].id]);
});
test("a fresh full-budget quote presented as recovery is rejected before any dispatch",async()=>{
  const h=harness({saved,existingStatus:"completed",wrongResidual:true});await open(h);
  click(h,"Preview only missing fixtures using remaining original limit");await flush();
  assert.match(content(h.render()),/residual quote is not bound/);
  assert.equal(JSON.parse(h.storage.get(key)).requestId,requestId);
  assert.ok(!button(h,"Run this evaluation within the displayed limit"));
  assert.equal(h.requests.filter(r=>r.body?.operation==="run").length,0);
});
