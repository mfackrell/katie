import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

const ui=readFileSync('components/chat-panel.tsx','utf8');
const status=readFileSync('app/api/chat/status/route.ts','utf8');
const workflow=readFileSync('lib/standalone-accounting/workflow.ts','utf8');
const server=readFileSync('app/api/chat/route.ts','utf8');
const composer=readFileSync('components/chat-composer-input.tsx','utf8');

test('in-flight stream watchdog checks only the original authorized saved request',()=>{
  const start=ui.indexOf('recoveryWatchdogTimer = window.setInterval(');
  const end=ui.indexOf('const response = await fetch("/api/chat"',start);
  assert.ok(start>0&&end>start);
  const block=ui.slice(start,end);
  assert.match(block,/Date\.now\(\) - lastStreamProgressAt < 12_000/);
  assert.match(block,/recoveryWatchdogBusy = true/);
  assert.match(block,/recoveryWatchdogBusy = false/);
  assert.match(block,/abortControllerRef\.current !== abortController/);
  assert.match(block,/composerChatRef\.current !== chatId/);
  assert.match(block,/\/api\/chat\/status\?chatId=/);
  assert.match(block,/encodeURIComponent\(clientRequestId\)/);
});
test('saved answer is accepted only on matching assistant ID from message storage',()=>{
  const begin=ui.indexOf('recoveryWatchdogTimer = window.setInterval(');
  const end=ui.indexOf('const response = await fetch("/api/chat"',begin);
  const block=ui.slice(begin,end);
  assert.doesNotMatch(block,/method:\s*["']POST["']/);
  assert.match(block,/savedStatus\.status !== "completed"/);
  assert.match(block,/savedStatus\.assistantMessageId/);
  assert.match(block,/row\.role === "assistant" && row\.id === savedStatus\.assistantMessageId/);
  assert.match(block,/setMessages\(saved\.messages\)/);
  assert.match(block,/setMessagesByChatId/);
  assert.match(block,/if \(!answerCommitted\)/);
  assert.ok(block.includes('setStreamingAnswer("");'));
  assert.ok(block.includes("setAnswerDisplayed(true);"));
});
test('accounting remains protected: do not abort the transport before settlement completes',()=>{
  const begin=ui.indexOf('recoveryWatchdogTimer = window.setInterval(');
  const end=ui.indexOf('const response = await fetch("/api/chat"',begin);
  const block=ui.slice(begin,end);
  assert.match(block,/savedStatus\.workflowStatus === "completed"/);
  assert.match(block,/recoveredAndSettled = true/);
  assert.match(block,/abortController\.abort\(\)/);
  assert.ok(block.indexOf('savedStatus.workflowStatus === "completed"') < block.indexOf('abortController.abort()'));
  assert.match(ui,/if \(recoveredAndSettled && answerCommitted\)/);
  assert.match(ui,/recoveryWatchdogClosed = true/);
  assert.match(ui,/window\.clearInterval\(recoveryWatchdogTimer\)/);
  assert.match(workflow,/const notice=await settle\(collected\(\)\)/);
  assert.match(server,/await scheduleMemoryPersistence\(/);
});
test('status endpoint exposes actual owner-scoped settlement, never guessed completed',()=>{
  assert.match(status,/authenticateStandalonePrincipal\(request\)/);
  assert.match(status,/authorizeStandaloneCaller\(request,chat\.actorId,chatId\)/);
  assert.match(status,/data\.chat_id!==chatId\|\|data\.actor_id!==actorId\|\|data\.owner_id!==authorizedOwnerId/);
  assert.match(status,/saved=await savedWorkflow\(record\.actorId\)/);
  assert.match(status,/const workflowStatus=saved\?\.status\?\?null/);
  assert.match(status,/workflowStatus,/);
  assert.doesNotMatch(status,/workflowStatus:\s*["']completed["']/);
});
test('each status poll uses one authorized snapshot even when a saved answer precedes settlement',async()=>{
  const identity={owner_id:'verified',actor_id:'actor',chat_id:'chat'};
  const request={nextUrl:new URL('https://example.test/api/chat/status?chatId=chat&requestId=original')};
  const calls=[];
  let summary,recordStatus='completed';
  const {GET}=modules({
    '@/lib/data/persistence-store':{getChatById:async()=>({actorId:'actor'})},
    '@/lib/standalone-accounting/auth':{
      authenticateStandalonePrincipal:async()=>({id:'guest',isAnonymous:true}),
      authorizeStandaloneCaller:async(req,actor,chat)=>{
        assert.equal(req,request);assert.equal(actor,'actor');assert.equal(chat,'chat');return 'verified';
      }
    },
    '@/lib/agents/store':{managedActor:async()=>null},
    '@/lib/agents/policy':{},'@/lib/standalone-accounting/ledger':{},
    '@/lib/chat/request-idempotency':{getChatRequest:async id=>({
      requestId:id,chatId:'chat',actorId:'actor',status:recordStatus,assistantMessageId:recordStatus==='completed'?'answer':null
    })},
    '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({rpc:async(name,args)=>{
      calls.push([name,args]);return summary;
    }})}
  })('@/app/api/chat/status/route');
  const poll=async(result,expected=200)=>{
    summary=result;
    const n=calls.length;
    const response=await GET(request);
    assert.equal(response.status,expected);
    assert.deepEqual(calls.slice(n),[['standalone_workflow_summary',{p_owner:'verified',p_request:'original'}]]);
    return response.json();
  };
  for(const state of ['running','completed']){
    const saved=await poll({data:{...identity,status:state}});
    assert.equal(saved.assistantMessageId,'answer');assert.equal(saved.workflowStatus,state);
  }
  assert.equal((await poll({data:null})).workflowStatus,null);
  for(const key of Object.keys(identity)){
    const denied=await poll({data:{...identity,status:'completed',[key]:'foreign'}},503);
    assert.equal(denied.assistantMessageId,undefined);assert.equal(denied.workflowStatus,undefined);
  }
  await poll({error:{message:'timeout'}},503);
  recordStatus='processing';
  const stopped=await poll({data:{...identity,status:'running',expired_unresolved:true}});
  assert.equal(stopped.status,'paused');assert.match(stopped.error,/Do not resend/);
  assert.equal((await poll({data:{...identity,status:'running'}})).status,'processing');
});
test('saved answer is rendered normally while post-answer work remains visible',()=>{
  assert.match(ui,/\{loading && !answerDisplayed && \(/);
  assert.match(ui,/\{loading && answerDisplayed \? \(/);
  assert.ok(ui.includes("setAnswerDisplayed(true);"));
  assert.ok(ui.includes("setAnswerDisplayed(false);"));
  assert.match(ui,/if \(!answerCommitted\) setStreamingAnswer\(textContent\)/);
  assert.match(ui,/if \(chunk\.type === "final_answer"\) commitSavedAnswer\(\)/);
  assert.match(ui,/if \(!answerCommitted\) \{/);
  assert.match(ui,/setMessagesByChatId\(cache => \(\{\.\.\.cache,\[chatId\]:saved\.messages!\}\)\)/);
});
test('PR 981 isolated composer remains in place and not reimplemented in chat panel',()=>{
  assert.match(ui,/<ChatComposerInput/);
  assert.match(composer,/export const ChatComposerInput = memo/);
  assert.match(composer,/const \[value, setValue\] = useState/);
});
