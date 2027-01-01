// Frozen engineering capability contract for Native, Thin, Full.
// Arm differences belong to orchestration, never native model/tool privileges.
export const NATIVE_GATEWAY_URL='http://127.0.0.1:43181/v1';
export const NATIVE_GATEWAY_PORT=43181;
export const NATIVE_SDK_VERSION='0.164.0';
export const NATIVE_RUNTIME_POLICY=Object.freeze({
 wireApi:'responses',maxRetries:0,streamRetries:0,
 hostedTools:false,networkAccess:'gateway-only',
 sdkVersion:NATIVE_SDK_VERSION
});
// How the worker of a plan-governed run works. The host passes it to the gateway and, through the environment, to the
// worker; every other arm keeps the plain configuration.
export const NATIVE_WORKER=Object.freeze({
 // The SDK sends no reasoning effort for a model it has no data for, and the provider then lets the model answer without
 // any reasoning, so every phase names one. Writing starts with the ordinary effort. A problem that an earlier repair did
 // not solve, and the independent review, which decides alone, get the higher one.
 effort:Object.freeze({implementation:'medium',repair:'medium',review:'high','final-review':'high'}),escalatedEffort:'high',
 // Everything one reply may hold, its reasoning included, and how long the provider may take for it. A long request
 // leaves less, but never less than 4,096 tokens. A request that the provider refuses for the moment is sent again after
 // these seconds: a round has many requests, and each failure would end its session.
 replyTokens:20000,replySeconds:900,pauses:Object.freeze([5,20,60]),
 // What reaches the model of one command output (about four bytes a token), and the size of the conversation at which
 // the SDK replaces its older part by a summary. One gateway request holds at most 120,000 tokens, the reply included.
 // The summary is all that the session keeps: it never has less room than `handoffTokens`, its reasoning included. Two
 // whole outputs of one more reply still fit beside it; of a longer conversation, the oldest outputs are left out.
 commandOutputTokens:6000,compactTokens:80000,handoffTokens:12000,
 // Of all that a worker was told, the SDK's summary keeps 80,000 bytes and cuts the middle out of the rest. An owner request
 // that does not fit there with the platform's own instructions is read from its file instead of standing in the prompt.
 promptRequestBytes:68800,
 // The further turns of one phase instance, all of them inside its request cap.
 continuations:6,unchangedTurns:3
});
export const NATIVE_COMMAND_OUTPUT_BYTES=NATIVE_WORKER.commandOutputTokens*4;
// What a worker is asked for when its conversation is full. The SDK's own text wants the summary concise. In the first real
// round that wrote code, four such summaries kept a page or less of what had been read, once a single sentence, and the
// worker read the same sources again after each of them.
export const NATIVE_HANDOFF_REQUEST=`Your conversation is full. Everything in it is removed now, an earlier handoff too, except the instructions, the request and your answer to this message. Do not run a command: this answer does not end your turn. Write the handoff with which you finish the work without reading the same files again, and take over what still holds of an earlier one.

Write down, with exact names:

STATE: for each file of the work whether it is finished, begun (and what it still lacks) or not started.
FACTS: for every source file that matters for the rest of the work its path, the exported names you will use with their complete signatures and types, how other code calls them, the short passages that your code has to match, and the line numbers at which longer passages stand.
RULES: the conventions of this repository that apply, your decisions with their reasons, and what you tried without success.
CHECKS: the commands that work here, what each of them reported last, and the session ID of one that still runs.
NEXT: the remaining steps in their order. The first one writes a file or runs a check.

Be complete rather than short: whatever is missing here has to be read again.`;
// Fixed sentences that the gateway answers with itself. They end a turn like a last message; the worker's session
// recognizes them (shared-native-phase.mjs).
export const NATIVE_ROUND_END_NOTICE='Platform notice: this round has used all of its model requests, so no further command can run in it. The files changed so far are kept and are verified next.';
export const NATIVE_REPLY_CUT_NOTICE='Platform notice: the last reply was longer than one reply can be. It was cut off and nothing of it was carried out.';
export const NATIVE_CONVERSATION_FULL_NOTICE='Platform notice: this conversation has no room for another request. The files changed so far are kept.';
// A conversation that is too long to be summarized is shortened by the outputs of its oldest commands first. The SDK would
// begin with the request, the rules of the platform and the previous handoff. This sentence takes the place of each output.
export const NATIVE_OUTPUT_LEFT_OUT_NOTICE='Platform notice: this output is left out here, because the whole conversation does not fit into one request. What the work still needs of it has to be read again.';
// The same command with the same output again: nothing has changed since. The conversation keeps the first output only, and
// the worker is told that it repeats itself.
export const NATIVE_REPEATED_OUTPUT_NOTICE='Platform notice: this command gave the same output earlier in this conversation, so nothing it shows has changed. The earlier output still stands above. Repeating a look is no progress: go on with the next step of the work.';
// The SDK hands a picture that its own tool opened to the model. Only the screenshots of a review may reach it, and they are
// attached to the request, so this sentence takes the place of any other picture.
export const NATIVE_PICTURE_NOTICE='Platform notice: pictures cannot be opened here. The screenshots that belong to a review are attached to its request.';
// A summary keeps text only: a reviewer would go on without the screenshots and the differences that it judges. A review
// whose conversation has no room left starts anew instead, with the screenshots attached again.
// Sub-agents are switched off: the SDK offers them with other models, which no grant covers, and they would share the
// requests of the round.
export function nativeCodexConfig(gateway=NATIVE_GATEWAY_URL,worker=null,phase='implementation'){
 if(gateway!==NATIVE_GATEWAY_URL)throw Error('NATIVE_GATEWAY_POLICY_MISMATCH');
 return [
  'model_provider = "contained_gateway"',
  'web_search = "disabled"',
  ...(worker?['tool_output_token_limit = '+worker.commandOutputTokens]:[]),
  // Every escape of a JSON string is one of a TOML string as well.
  ...(worker&&!['review','final-review'].includes(phase)?['model_auto_compact_token_limit = '+worker.compactTokens,'compact_prompt = '+JSON.stringify(NATIVE_HANDOFF_REQUEST)]:[]),
  '[model_providers.contained_gateway]',
  'name = "Contained gateway"',
  'wire_api = "responses"',
  'requires_openai_auth = true',
  'supports_websockets = false',
  'base_url = "'+gateway+'"',
  'request_max_retries = 0',
  'stream_max_retries = 0',
  ...(worker?['[features]','multi_agent = false']:[]),
  ''
 ].join('\n');
}
export function assertNativeEffectivePolicy({gateway,model,arm,phase}){
 if(!['native','thin','full'].includes(arm))throw Error('NATIVE_ARM_INVALID');
 if(!['implementation','review','repair','final-review'].includes(phase))throw Error('NATIVE_PHASE_INVALID');
 if(gateway!==NATIVE_GATEWAY_URL||typeof model!=='string'||!model.trim())
  throw Error('NATIVE_EFFECTIVE_POLICY_DENIED');
 return NATIVE_RUNTIME_POLICY;
}

function assertLocalTool(tool){
 if(!tool||typeof tool!=='object'||Array.isArray(tool))
  throw Error('NATIVE_REMOTE_PROVIDER_TOOL_DENIED:invalid');
 if(tool.type==='namespace'){
  if(!Array.isArray(tool.tools)||tool.tools.length>100||
     !tool.name||typeof tool.name!=='string')
   throw Error('NATIVE_REMOTE_PROVIDER_TOOL_DENIED:namespace_invalid');
  for(const nested of tool.tools)assertLocalTool(nested);
  return;
 }
 if(!['function','custom'].includes(tool.type)||
    ['server_url','url','connector_id','server_label','mcp'].some(k=>Object.hasOwn(tool,k)))
  throw Error('NATIVE_REMOTE_PROVIDER_TOOL_DENIED:'+String(tool?.type||'missing').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40));
}
export function assertNativeRequestTools(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.model!=='string')
  throw Error('NATIVE_REQUEST_INVALID');
 if(body.tools!==undefined){
  if(!Array.isArray(body.tools)||body.tools.length>100)
   throw Error('NATIVE_TOOLS_INVALID');
  for(const tool of body.tools)assertLocalTool(tool);
 }
 return true;
}
