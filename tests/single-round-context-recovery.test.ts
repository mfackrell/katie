import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as registry from '@/lib/models/registry';
import * as router from '@/lib/router/master-router';
import {chooseOriginalQualifiedAlternative} from '@/lib/chat/context-capacity-recovery';
import {runWithRefusalFallback, isLikelyProviderRefusal} from '@/lib/router/refusal-detection';
import {classifyGenerationFailure} from '@/lib/router/provider-error';
import {ProviderResponseError} from '@/lib/providers/response-errors';
import {standaloneAccountingCause} from '@/lib/standalone-accounting/context';
import type {LlmProvider, ProviderResponse, FileReference} from '@/lib/providers/types';
import type {PricingSnapshot, ModelPrice} from '@/lib/standalone-accounting/pricing';

type Alternative = NonNullable<router.RoutingDecision['qualifiedAlternatives']>[number];
type Input = Parameters<typeof chooseOriginalQualifiedAlternative>[0];
const intent: router.ResolvedRoutingIntent = {intent:'general-text', preferredProvider:null, intentSource:'llm',
  responsePurpose:'conversation', decisionEvidence:{required_capabilities:['text']}};
const models = {openai:'gpt-5.4', anthropic:'claude-sonnet-4-6', google:'gemini-2.5-flash', grok:'grok-4.3'} as const;
const providers = (Object.keys(models) as LlmProvider['name'][]).map(name => ({name,
  listModels:async()=>{throw new Error('Recovery must not rediscover inventory.');},
  generate:async()=>{throw new Error('Recovery must not call a judge or answering provider.');},
} satisfies LlmProvider));
const alternative = (name:LlmProvider['name'], modelId:string=models[name]):Alternative => ({
  provider:providers.find(provider=>provider.name===name)!, modelId, score:0,
  qualification:'Original judge qualified the same response requirements using documented capabilities with uncertain comparative outcomes.',
  judges:['openai:gpt-4.1-mini'],
});
function record(candidate:Alternative, overrides:Partial<registry.RegistryRoutingModel>={}):registry.RegistryRoutingModel {
  return {provider_name:candidate.provider.name, model_id:candidate.modelId,
    routing_eligibility:'verified', capability_status:'verified', pricing_status:'verified',
    confidence_tier:'high', confidence_score:1, supports_text:true, supports_vision:true,
    supports_video:candidate.provider.name==='google', supports_web_search:candidate.provider.name==='grok',
    supports_image_generation:false, reasoning_tier:'high', speed_tier:'fast', cost_tier:null,
    pricing_input_per_1m:null, pricing_output_per_1m:null, ...overrides} as registry.RegistryRoutingModel;
}
function setup(t:TestContext, records=providers.map(provider=>record(alternative(provider.name)))) {
  const snapshot=new Map<LlmProvider['name'], registry.RegistryRoutingModel[]>();
  for(const row of records) snapshot.set(row.provider_name,[...(snapshot.get(row.provider_name)??[]),row]);
  const reads=t.mock.method(registry,'getRoutingRegistryByProvider',async()=>snapshot);
  const selections=t.mock.method(router,'chooseProvider',async()=>{throw new Error('A second routing stage was invoked.');});
  return {reads,selections};
}
const input = (alternatives:Alternative[], overrides:Partial<Input>={}):Input => ({alternatives,
  attempted:[], failedProviderNames:new Set(), attachments:[], hasImages:false, hasVideoInput:false,
  resolvedIntent:intent, ...overrides});
const pricing = (rows:Array<Partial<ModelPrice>&Pick<ModelPrice,'provider'|'model'>>):PricingSnapshot => ({
  version:'reviewed-capacity-fixture',currency:'USD',unit:'microUSD',rateUnit:'nanoUSD/token',scope:'fixture',sources:['fixture'],
  models:rows.map(row=>({inputNanoUsd:'1000',outputNanoUsd:'2000',maxContextTokens:128,maxOutputTokens:32,
    source:'fixture',...row})),
});

test('recovery selects only original qualified alternatives in their original order without inference',async t=>{
  const {selections}=setup(t);
  const first=alternative('anthropic'), second=alternative('google');
  assert.equal(await chooseOriginalQualifiedAlternative(input([first,second])),first);
  assert.equal(selections.mock.callCount(),0);
});

test('empty, unqualified, already attempted and failed-provider choices cannot create recovery work',async t=>{
  const {reads,selections}=setup(t);
  const first=alternative('openai'), second=alternative('anthropic');
  assert.equal(await chooseOriginalQualifiedAlternative(input([])),null);
  assert.equal(await chooseOriginalQualifiedAlternative(input([{...first,judges:[]},{...second,qualification:'  '}])),null);
  assert.equal(await chooseOriginalQualifiedAlternative(input([first,second],{
    attempted:[{providerName:'openai',modelId:` ${first.modelId.toUpperCase()} `}],
    failedProviderNames:new Set(['anthropic']),
  })),null);
  assert.equal(reads.mock.callCount(),0,'exhausted qualifications require no registry or model work');
  assert.equal(selections.mock.callCount(),0);
});

for(const eligibility of ['disabled','manual_override_only'] as const) {
  test(`original qualification cannot restore a now ${eligibility} candidate`,async t=>{
    const first=alternative('openai'), second=alternative('google');
    setup(t,[record(first,{routing_eligibility:eligibility}),record(second)]);
    assert.equal(await chooseOriginalQualifiedAlternative(input([first,second])),second);
  });
}

test('registry absence is rejected while an existing restricted eligible candidate retains its admission',async t=>{
  const missing=alternative('openai'), restricted=alternative('google');
  setup(t,[record(restricted,{routing_eligibility:'restricted'})]);
  assert.equal(await chooseOriginalQualifiedAlternative(input([missing,restricted])),restricted);
});

test('actual visual requirements exclude text-only alternatives without changing the original intent',async t=>{
  const textOnly=alternative('openai'), visual=alternative('anthropic');
  setup(t,[record(textOnly,{supports_vision:false}),record(visual)]);
  const request=input([textOnly,visual],{hasImages:true});
  const before=JSON.stringify(request.resolvedIntent);
  assert.equal(await chooseOriginalQualifiedAlternative(request),visual);
  assert.equal(JSON.stringify(request.resolvedIntent),before);
});

test('native video attachment transport and reference requirements remain mandatory',async t=>{
  const other=alternative('anthropic'), video=alternative('google');
  setup(t,[record(other,{supports_video:true}),record(video)]);
  const attachment:FileReference={fileId:'video-fixture',fileName:'clip.mp4',mimeType:'video/mp4',preview:'',
    attachmentKind:'video',providerRef:{googleFileUri:'gs://fixture-video'}};
  assert.equal(await chooseOriginalQualifiedAlternative(input([other,video],{hasVideoInput:true,attachments:[attachment]})),video);
  assert.equal(await chooseOriginalQualifiedAlternative(input([video],{hasVideoInput:true,
    attachments:[{...attachment,providerRef:undefined}]})),null);
});

test('capacity qualification retains the full input and output allowance instead of squeezing the request',async t=>{
  setup(t);
  const lowContext=alternative('openai'), lowOutput=alternative('anthropic'), fits=alternative('google');
  const capacity={pricing:pricing([
    {provider:'openai',model:lowContext.modelId,maxContextTokens:100},
    {provider:'anthropic',model:lowOutput.modelId,maxOutputTokens:19},
    {provider:'google',model:fits.modelId},
  ]),inputTokens:90,outputAllowance:20};
  const before=JSON.stringify(capacity);
  assert.equal(await chooseOriginalQualifiedAlternative(input([lowContext,lowOutput,fits],{capacity})),fits);
  assert.equal(JSON.stringify(capacity),before);
  assert.equal(await chooseOriginalQualifiedAlternative(input([lowContext,lowOutput],{capacity})),null);
});

test('capacity recovery rejects unknown prices, non-streaming models and invalid token evidence',async t=>{
  setup(t);
  const first=alternative('openai'), second=alternative('google');
  const prices=pricing([{provider:'google',model:second.modelId,supportsStreaming:false}]);
  assert.equal(await chooseOriginalQualifiedAlternative(input([first,second],{
    capacity:{pricing:prices,inputTokens:90,outputAllowance:20},
  })),null);
  for(const counts of [{inputTokens:-1,outputAllowance:20},{inputTokens:90,outputAllowance:0},
    {inputTokens:1.5,outputAllowance:20},{inputTokens:Number.MAX_SAFE_INTEGER,outputAllowance:20}]) {
    assert.equal(await chooseOriginalQualifiedAlternative(input([first],{
      capacity:{pricing:pricing([{provider:'openai',model:first.modelId}]),...counts},
    })),null);
  }
});

test('ordinary recovery does not invent prices or authorize provider dispatch',async t=>{
  const unpriced=alternative('openai','unpriced-recovery-fixture');
  const {selections}=setup(t,[record(unpriced,{pricing_status:'missing'})]);
  assert.equal(await chooseOriginalQualifiedAlternative(input([unpriced])),unpriced,
    'eligibility is not financial approval; the unchanged prepared-provider accounting gate remains the caller responsibility');
  assert.equal(selections.mock.callCount(),0);
});

// Exercise the actual route closure/callback source with the actual recovery
// selector and existing generation engine. Only IO and surrounding request
// state are fixtures; no parallel copy of the recovery implementation is used.
const routeSource=readFileSync('app/api/chat/route.ts','utf8');
function section(start:string,end:string) {
  const from=routeSource.indexOf(start),to=routeSource.indexOf(end,from);
  assert.ok(from>=0&&to>from,`Missing actual route recovery section: ${start}`);
  return routeSource.slice(from,to);
}
type Attempt={provider:LlmProvider;modelId:string;routingSource?:string};
function routeRecovery(alternatives:Alternative[], overrides:Record<string,unknown>={}) {
  const closure=section('            const selectOriginalQualifiedAlternative = async (',
    '            // Keep completed evidence');
  const refusal=section('              rerouteOnRefusal: async (','              onRefusalReroute:');
  const error=section('              rerouteOnError: async (','              onErrorReroute:');
  const dispatchGuard=section('                if (candidate.routingSource === "original-judge-alternative"',
    '                if (verifyingSavedDraft');
  const diagnostics:unknown[]=[];
  const context=vm.createContext({Set,Map,Number,Boolean,Error,
    originalQualifiedAlternatives:alternatives,resolvedRoutingIntentForReroute:intent,
    filterProvidersBySharedHealth:async()=>({providers}),providers,failedProviderNames:new Set(),
    refusedCandidates:[],failedGenerationCandidates:[],attachments:[],rerouteHasVisualInput:false,
    visualContinuity:undefined,hasVideoInput:false,requestId:'recovery-contract',selectionExplainer:{selected_source:'llm-primary'},
    chooseOriginalQualifiedAlternative,standaloneAccountingCause,classifyGenerationFailure,
    selfToolsEnabled:false,selfInspectionRequest:false,imageGenerationRequested:false,
    stillImageVisionRequest:false,resolvedRequestIntent:'general-text',images:[],process:{env:{}},
    loadStandalonePricing:async()=>pricing(providers.map(provider=>({provider:provider.name,model:models[provider.name]}))),
    createStandaloneLedger:()=>({}),
    console:{info:(...values:unknown[])=>diagnostics.push(values),warn:()=>{}},
    ...overrides,
  });
  vm.runInContext(ts.transpileModule(`${closure}\nglobalThis.callbacks = {${refusal}${error}};
globalThis.guardCandidate = async (candidate) => {${dispatchGuard}};`,{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText,context);
  const callbacks={...context.callbacks,
    onRerouteError:({error}:{error:unknown})=>{throw error;},
  } as Pick<Parameters<typeof runWithRefusalFallback<Attempt>>[0],
    'rerouteOnError'|'rerouteOnRefusal'|'onRerouteError'>;
  return {callbacks,diagnostics,guardCandidate:context.guardCandidate as (candidate:Attempt)=>Promise<void>};
}
const answer=(attempt:Attempt,text:string):ProviderResponse=>({provider:attempt.provider.name,model:attempt.modelId,text});

test('actual route callbacks reuse original choices through provider error and refusal without duplicate dispatch or rejudging',async t=>{
  const first=alternative('openai'), sameProvider=alternative('openai','gpt-4o-mini'), second=alternative('anthropic'), third=alternative('google');
  const {selections}=setup(t,[record(first),record(sameProvider),record(second),record(third)]);
  const {callbacks,diagnostics}=routeRecovery([sameProvider,second,{...second},third]);
  const calls:string[]=[];
  const response=await runWithRefusalFallback<Attempt>({attempts:[first],...callbacks,
    shouldRetryRefusal:true,detectRefusal:(result,attempt)=>isLikelyProviderRefusal(result,attempt.provider.name),
    runAttempt:async attempt=>{
      calls.push(`${attempt.provider.name}:${attempt.modelId}`);
      if(attempt.provider.name==='openai')throw Object.assign(new Error('rate limit'),{status:429});
      return answer(attempt,attempt.provider.name==='anthropic'?'I cannot help with this request.':'The complete answer.');
    },
  });
  assert.deepEqual(calls,[`openai:${first.modelId}`,`anthropic:${second.modelId}`,`google:${third.modelId}`]);
  assert.equal(response.result.text,'The complete answer.');
  assert.equal(response.attempt.routingSource,'original-judge-alternative');
  assert.equal(selections.mock.callCount(),0);
  assert.equal(diagnostics.length,2);
});

test('the actual pre-dispatch guard revalidates the preloaded qualified queue after provider failure',async t=>{
  const first=alternative('openai'), sameProvider=alternative('openai','gpt-4o-mini'), second=alternative('anthropic'), third=alternative('google');
  const {selections}=setup(t,[record(first),record(sameProvider),record(second),record(third)]);
  const {callbacks,guardCandidate}=routeRecovery([sameProvider,second,third]);
  const calls:string[]=[];
  const result=await runWithRefusalFallback<Attempt>({
    attempts:[first,...[sameProvider,second,third].map(row=>({...row,routingSource:'original-judge-alternative'}))],
    ...callbacks,shouldRetryRefusal:true,detectRefusal:(response,attempt)=>isLikelyProviderRefusal(response,attempt.provider.name),
    runAttempt:async attempt=>{
      await guardCandidate(attempt);
      calls.push(attempt.modelId);
      if(attempt.provider.name==='openai')throw Object.assign(new Error('rate limit'),{status:429});
      return answer(attempt,attempt.provider.name==='anthropic'?'I cannot help with this request.':'The complete answer.');
    },
  });
  assert.deepEqual(calls,[first.modelId,second.modelId,third.modelId],
    'the queued same-provider model is excluded before generation, and no candidate is inserted twice');
  assert.equal(result.attempt.modelId,third.modelId);
  assert.equal(selections.mock.callCount(),0);
});

test('the actual pre-dispatch guard honors current shared provider health without changing qualification',async t=>{
  const candidate=alternative('anthropic');
  setup(t);
  const {guardCandidate}=routeRecovery([candidate],{filterProvidersBySharedHealth:async()=>({providers:providers.filter(row=>row.name!=='anthropic')})});
  await assert.rejects(guardCandidate({...candidate,routingSource:'original-judge-alternative'}),/no longer eligible/);
});

test('actual route capacity callback and existing engine discard ordinary fallback while preserving the unchanged request',async t=>{
  setup(t);
  const first=alternative('openai'), replacement=alternative('google'), unrelated=alternative('anthropic');
  const {callbacks}=routeRecovery([replacement]);
  const contextError=Object.assign(new Error('full input does not fit'),{code:'standalone_context_window_exceeded',
    provider:first.provider.name,model:first.modelId,inputTokens:90,outputAllowance:20});
  const unchangedRequest=Object.freeze({history:['all original context'],user:'Current request',outputAllowance:20});
  const calls:string[]=[];
  const result=await runWithRefusalFallback<Attempt>({attempts:[first,unrelated],...callbacks,
    shouldRetryRefusal:true,detectRefusal:()=>false,
    runAttempt:async attempt=>{
      calls.push(attempt.modelId);
      assert.deepEqual(unchangedRequest,{history:['all original context'],user:'Current request',outputAllowance:20});
      if(attempt===first)throw contextError;
      return answer(attempt,'Answer using the full original context.');
    },
  });
  assert.deepEqual(calls,[first.modelId,replacement.modelId]);
  assert.equal(result.attempt.modelId,replacement.modelId);
});

for(const recoverExhaustedMetadata of [false,true]) {
  test(`metadata-only result after capacity clears the queue preserves the ${recoverExhaustedMetadata?'v2 qualified recovery':'legacy bounded failure'} contract`,async t=>{
    const {selections}=setup(t);
    const first=alternative('openai'), second=alternative('anthropic'), third=alternative('google');
    const {callbacks,guardCandidate}=routeRecovery([second,third]);
    const contextError=Object.assign(new Error('unchanged full input exceeds capacity'),{
      code:'standalone_context_window_exceeded',provider:first.provider.name,model:first.modelId,inputTokens:90,outputAllowance:20,
    });
    const metadataError=new ProviderResponseError('Only timestamp metadata was returned.',true,'METADATA_ONLY_RESPONSE');
    const calls:string[]=[];
    const running=runWithRefusalFallback<Attempt>({
      attempts:[first,...[second,third].map(row=>({...row,routingSource:'original-judge-alternative'}))],
      ...callbacks,...(recoverExhaustedMetadata?{recoverExhaustedMetadata:true}:{}),shouldRetryRefusal:true,detectRefusal:()=>false,
      runAttempt:async attempt=>{
        await guardCandidate(attempt);
        calls.push(attempt.modelId);
        if(attempt.modelId===first.modelId)throw contextError;
        if(attempt.modelId===second.modelId)throw metadataError;
        return answer(attempt,'The complete answer with the original context.');
      },
    });
    if(recoverExhaustedMetadata) {
      assert.equal((await running).attempt.modelId,third.modelId);
      assert.deepEqual(calls,[first.modelId,second.modelId,second.modelId,third.modelId]);
    } else {
      await assert.rejects(running,error=>error===metadataError);
      assert.deepEqual(calls,[first.modelId,second.modelId,second.modelId]);
    }
    assert.equal(selections.mock.callCount(),0,'metadata recovery never starts another routing round');
  });
}

test('actual recovery exhaustion returns the original failure without new selection or inventory defaults',async t=>{
  const {selections}=setup(t);
  const first=alternative('openai'), second=alternative('google');
  const {callbacks}=routeRecovery([second]);
  const failure=new Error('provider generation remains unavailable');
  const calls:string[]=[];
  await assert.rejects(runWithRefusalFallback<Attempt>({attempts:[first],...callbacks,
    shouldRetryRefusal:true,detectRefusal:()=>false,
    runAttempt:async attempt=>{calls.push(attempt.modelId);throw failure;},
  }),error=>error===failure);
  assert.deepEqual(calls,[first.modelId,second.modelId]);
  assert.equal(selections.mock.callCount(),0);
});

test('existing financial denial is terminal before any qualified-alternative recovery',async t=>{
  const {reads,selections}=setup(t);
  const first=alternative('openai'), second=alternative('google');
  const {callbacks}=routeRecovery([second]);
  const denial=Object.assign(new Error('owner budget exhausted'),{code:'standalone_budget_exhausted'});
  let dispatches=0;
  await assert.rejects(runWithRefusalFallback<Attempt>({attempts:[first],...callbacks,
    shouldRetryRefusal:true,detectRefusal:()=>false,
    runAttempt:async()=>{dispatches++;throw denial;},
  }),error=>error===denial);
  assert.equal(dispatches,1);
  assert.equal(reads.mock.callCount(),0);
  assert.equal(selections.mock.callCount(),0);
});
