import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const panel = readFileSync("components/chat-panel.tsx", "utf8");
const start = panel.indexOf("async function isSavedChatRequestComplete(");
const end = panel.indexOf("\nfunction waitForRecoveryPoll(", start);
assert.ok(start >= 0 && end > start);
const javascript = ts.transpileModule(panel.slice(start,end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function run(status, responseOk=true) {
  let requestedUrl="";
  let requestedHeaders;
  const context = vm.createContext({
    encodeURIComponent,
    fetch: async (url, init) => {
      requestedUrl=url; requestedHeaders=init.headers;
      return {ok:responseOk,json:async()=>status};
    },
  });
  vm.runInContext(javascript+"\nglobalThis.verify = isSavedChatRequestComplete;",context);
  return {call:()=>context.verify("chat-123","request-123","session-token"),
    request:()=>({url:requestedUrl,headers:requestedHeaders})};
}

test("completed request with complete workflow and saved assistant unlocks composer",async()=>{
  const f=run({requestId:"request-123",chatId:"chat-123",status:"completed",
    workflowStatus:"completed",assistantMessageId:"saved-answer"});
  assert.equal(await f.call(),true);
  assert.match(f.request().url,/requestId=request-123&chatId=chat-123/);
  assert.equal(f.request().headers.Authorization,"Bearer session-token");
});
test("unsettled, failed, mismatched or missing-answer receipts never unlock",async()=>{
  const base={requestId:"request-123",chatId:"chat-123",status:"completed",workflowStatus:"completed",assistantMessageId:"saved-answer"};
  for(const change of [{status:"processing"},{status:"failed"},{workflowStatus:"running"},
    {workflowStatus:null},{assistantMessageId:null},{requestId:"another-request"},{chatId:"another-chat"}]){
    assert.equal(await run({...base,...change}).call(),false,JSON.stringify(change));
  }
  assert.equal(await run(base,false).call(),false);
});
test("send checks pending receipt instead of silently discarding a completed prior request",()=>{
  assert.match(panel,/const previousPending = readPendingChatRequest\(chatId\);/);
  assert.match(panel,/const finished = Boolean\(previousPending\.requestId\)/);
  assert.match(panel,/clearPendingChatRequest\(chatId\);\s*}\s*const latestComposerText/);
});

// Execute the panel's actual timer and stream error handling together. The
// former independent useEffect aborted this reader without marking settlement.
function streamFixture() {
  const timer = panel.indexOf("recoveryWatchdogTimer = window.setInterval(");
  const post = panel.indexOf('const response = await fetch("/api/chat"',timer);
  const handler = panel.indexOf("abortControllerRef.current = null;\n      if (recoveredAndSettled",post);
  const attachments = panel.indexOf('if (requestStage === "preparing attachments")',handler);
  assert.ok(timer>0 && post>timer && handler>post && attachments>handler);
  assert.doesNotMatch(panel,/\[chatId, loading, answerDisplayed\]/);
  const body=ts.transpileModule(
    "function closed(error:Error) {"+panel.slice(handler,attachments)+"}\n"+panel.slice(timer,post),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const controller=new AbortController();
  const calls=[], notices=[];
  let tick;
  const state = vm.createContext({
    abortController:controller,abortControllerRef:{current:controller},
    chatId:"chat",composerChatRef:{current:"chat"},clientRequestId:"request",ownerBearer:"owner",
    recoveryWatchdogTimer:null,recoveryWatchdogBusy:false,recoveryWatchdogClosed:false,
    answerCommitted:true,displayedAssistantId:"answer",recoveredAndSettled:false,
    window:{setInterval:f=>{tick=f;}}, Headers, Error, PausedChatError:class extends Error {},
    pending:"request",readPendingChatRequest:()=>({requestId:state.pending}),
    clearPendingChatRequest:()=>{state.pending=null;},setStatusMessage:m=>notices.push(m),
    receipt:{requestId:"request",chatId:"chat",assistantMessageId:"answer",status:"completed",workflowStatus:"completed"},
    fetch:async(url,init)=>{
      calls.push([url,init.method??"GET",init.headers.get("Authorization")]);
      return {ok:true,json:async()=>state.receipt};
    },
  });
  vm.runInContext(body,state);
  controller.signal.addEventListener("abort",()=>state.closed(controller.signal.reason));
  return {controller,state,tick,calls,notices,flush:()=>new Promise(setImmediate)};
}
test("a settled saved answer releases the reader exactly once without an error or extra history read",async()=>{
  const f=streamFixture();
  f.tick(); f.tick(); await f.flush();
  assert.deepEqual(f.calls,[["/api/chat/status?chatId=chat&requestId=request","GET","Bearer owner"]]);
  assert.equal(f.controller.signal.aborted,true);
  assert.equal(f.state.pending,null);
  assert.deepEqual(f.notices,["Answer saved. Ready for your next message."]);
});
test("a pending, foreign or superseded receipt cannot abort the displayed answer",async()=>{
  for (const change of [{requestId:"other"},{chatId:"other"},{assistantMessageId:"other"},
    {assistantMessageId:null},{status:"processing"},{workflowStatus:"running"},{workflowStatus:"failed"},
    {workflowStatus:"paused"},{workflowStatus:null},{}, {status:"failed"}]) {
    const f=streamFixture();
    Object.assign(f.state.receipt,change);
    f.tick();
    if(!Object.keys(change).length) f.state.pending="new-request";
    await f.flush();
    assert.equal(f.controller.signal.aborted,false,JSON.stringify(change));
    assert.ok(f.state.pending);
    if(["paused","failed"].includes(change.workflowStatus))assert.match(f.notices[0],/needs attention/);
  }
});
test("a user or transport abort retains its warning even with a successful status read in flight",async()=>{
  const f=streamFixture();
  f.tick(); f.controller.abort(new Error("transport interrupted")); await f.flush();
  assert.equal(f.state.recoveredAndSettled,false);
  assert.equal(f.state.pending,"request");
  assert.match(f.notices[0],/needs attention: transport interrupted/);
});
test("an interrupted status read leaves the original stream recoverable without resending",async()=>{
  const f=streamFixture();
  const read=f.state.fetch;
  f.state.fetch=async()=>{throw new Error("status unavailable")};
  f.tick(); await f.flush();
  assert.equal(f.controller.signal.aborted,false);
  assert.equal(f.state.pending,"request");
  f.state.fetch=read;
  f.tick(); await f.flush();
  assert.equal(f.controller.signal.aborted,true);
  assert.equal(f.state.pending,null);
  assert.deepEqual(f.notices,["Answer saved. Ready for your next message."]);
});
