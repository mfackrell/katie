import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import * as economics from '@/lib/router/control-plane-economics';
import * as qualityEvidence from '@/lib/router/observed-evidence';
import { runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import * as workflow from '@/lib/standalone-accounting/workflow';
import { chooseProvider } from '@/lib/router/master-router';
import { buildCandidateMetadata, buildNeutralDecisionEvidence, inferRequestClassificationWithSource, type RequestIntent } from '@/lib/router/model-intent';
import type { LlmProvider } from '@/lib/providers/types';
import type { RegistryRoutingModel } from '@/lib/models/registry';
import { createNeutralActorRoutingProfile } from '@/lib/router/actor-routing-profile';

const owner = {userId:'owner-test', actorId:'actor-test', chatId:'chat-test', requestId:'request-test'};
// Historical incident fixtures retain the saved v1 behavior, including its
// disclosed fallback. Fresh v2 qualification has separate contract coverage.
const legacyContract = mock.method(workflow, 'standaloneRoutingDecisionContract', () => 'consolidated-four-judge-v1');
test.after(() => legacyContract.mock.restore());
const models = {openai:['gpt-5.4','gpt-5-mini','gpt-4o-mini'], anthropic:['claude-sonnet-4-6'], google:['gemini-2.5-flash'], grok:['grok-4.3']} as const;
function matrixCandidates(payload: {candidate_matrix: import('@/lib/router/capability-matrix').RoutingCapabilityMatrix}) {
  const matrix = payload.candidate_matrix;
  assert.equal(matrix.version,'routing-capability-matrix-v2');
  return matrix.rows.map(row => {
    const facts = matrix.facts[Number(row[2])];
    const bits = String(facts[0]);
    const observed = typeof row[5] === 'number' ? matrix.observed?.[row[5]] : undefined;
    return {provider:matrix.providers[Number(row[0])],model:row[1],
      capabilities:{vision:bits[1]==='1',video:bits[2]==='1'},
      comparative_quality:observed?.feedback ? {feedback:observed.feedback} : {status:'unknown',observations:[]},
    };
  });
}
function registry(): Map<LlmProvider['name'], RegistryRoutingModel[]> {
  return new Map(Object.entries(models).map(([provider, ids]) => [provider as LlmProvider['name'], ids.map(model => ({
    provider_name:provider, model_id:model, pricing_status:'verified', capability_status:'verified',
    routing_eligibility:'verified', confidence_tier:'high', confidence_score:1,
    supports_text:true, supports_vision:!/-mini$/.test(model), supports_video:provider==='google',
    supports_image_generation:false, supports_web_search:provider==='grok',
    reasoning_tier:'high', speed_tier:'fast', cost_tier:'low', pricing_input_per_1m:null, pricing_output_per_1m:null,
  } as RegistryRoutingModel))]));
}
function understanding(message:string, intent:RequestIntent = 'general-text', complexity:'low'|'high' = 'low') {
  return {intent, complexity, response_purpose:'deliverable', provider_refusal_risk:'low',
    response_constraints:'Existing response and financial constraints remain binding.', required_capabilities:['text'],
    quality_requirements:'Match the requested rigor, tone and specialized needs; disclose uncertainty.',
    primary_objective:'Respond to the supplied request', objective_evidence:[message],
    context_influence:'Consider supplied context when relevant; otherwise none.',
    selection_justification:'Task-specific assessment of the supplied request.'};
}
const mockBestValueQualification = {"required_quality":"Maintain the requested content, continuity, and task-specific rigor.","selected_fit":"Selected candidate can meet the fixture quality threshold using the reported capabilities.","evidence_basis_kind":"reasoned_inference","evidence_basis":"Offline fixture has no independently verified comparative outcomes; capabilities inform a provisional choice.","comparative_uncertainty":"Comparative response quality is unknown without direct evidence.","cost_after_qualification":"Among eligible candidates judged qualified for the fixture, use the lower expected cost only after meeting quality."};
const fixtures: Array<{message:string; intent:RequestIntent; complexity:'low'|'high'; context?:string}> = [
  {message:'Hello Katie',intent:'general-text',complexity:'low'},
  {message:'Rewrite this for the board after verifying the finance model and covenant math',intent:'general-text',complexity:'high'},
  {message:'Implement idempotent multi-region payment recovery',intent:'code-generation',complexity:'high'},
  {message:'yes, continue',intent:'rewrite',complexity:'high',context:'Actor persona: warm. Memory: board memo must reconcile debt covenants. Pending work: finish the rigorous financial analysis.'},
  {message:'I feel abandoned but please help me compose a careful reply',intent:'social-emotional',complexity:'high'},
  {message:'Write a surprising poem in the same voice',intent:'rewrite',complexity:'high',context:'Prior poem and actor voice supplied here'},
  {message:'The variable newsSummary breaks the architecture joke in my poem; polish the wording',intent:'rewrite',complexity:'low'},
];

for (const mode of ['best_value','best_answer'] as const) {
  for (const fixture of fixtures) test(`${mode}: LLM has both authorities: ${fixture.message}`, async () => {
    const rank = mock.method(economics,'rankControlPlaneByActualCost', async (candidates: unknown[]) => candidates);
    const calls:string[]=[];
    const judgeInputs=new Map<string,string>();
    const providers = Object.entries(models).map(([name, ids]) => ({name, listModels:async()=>[...ids], generate:async(params) => {
      calls.push(params.user);
      assert.doesNotMatch(params.user, /CURRENT_USER_MESSAGE:/, 'no separate classifier call');
      judgeInputs.set(name,params.user);
      const payload=JSON.parse(params.user.slice(params.user.lastIndexOf('\n\n')+2));
      assert.equal(payload.routing_mode, mode);
      assert.equal(params.user.includes('BEST VALUE ONLY — QUALITY QUALIFICATION BEFORE COST:'),mode==='best_value');
      assert.equal(payload.understanding, undefined, 'no provisional understanding is supplied');
      assert.equal(payload.intent, undefined, 'each judge independently determines intent');
      assert.equal(matrixCandidates(payload).length,6,'per-provider shortlist must not hide models');
      assert.deepEqual(new Set(matrixCandidates(payload).map(c=>c.provider)),new Set(Object.keys(models)));
      assert.doesNotMatch(JSON.stringify(payload),/prior_score|score_breakdown|providerBoosts|specialization_tags|preference_profile/);
      if(fixture.context) assert.match(payload.conversation_context,/Memory|voice/);
      return {text:JSON.stringify({understanding:understanding(fixture.message,fixture.intent,fixture.complexity),selected:{provider:'grok',model:'grok-4.3'},selection_justification:'Mock evidence chooses a different provider from historical rankings',quality_qualification:mockBestValueQualification,alternatives:[{provider:'openai',model:'gpt-4o-mini',why_not_selected:'Lower cost alone does not establish equivalent task-specific response quality.'}]}),provider:name,model:params.modelId!};
    }} as LlmProvider));
    const actor = createNeutralActorRoutingProfile();actor.providerBoosts.anthropic=3;
    try {
      const result=await runWithStandaloneAccounting(owner,()=>chooseProvider(fixture.message,fixture.context??'',providers,{
        modelRegistrySnapshot:registry(), routing_mode:mode, actorRoutingProfile:actor, decisionCandidatesPerProvider:1,
      }));
      assert.equal(calls.length,4,'four independent joint understanding and selection judgments');
      assert.ok(result.resolvedIntent.decisionEvidence?.classification_provider, 'winning joint decision retains source');
      assert.deepEqual([...judgeInputs.keys()].sort(),['anthropic','google','grok','openai']);
      assert.equal(new Set(judgeInputs.values()).size,1,'every judge receives exactly the same complete decision payload');
      assert.equal(result.resolvedIntent.intent,fixture.intent);
      assert.equal(result.authority,'llm');
      assert.equal(result.provider.name,'grok','policy must not replace the LLM winner');
      assert.equal(result.explainer?.selected_source,'llm-primary');
    } finally {rank.mock.restore();}
  });
}

test('invalid joint selection is not replayed; unavailable judges disclose fallback',async()=>{
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const calls:string[]=[];
  const provider:LlmProvider={name:'openai',listModels:async()=>[...models.openai],generate:async p=>{
    assert.doesNotMatch(p.user,/CURRENT_USER_MESSAGE:|CORRECTION:/);
    calls.push(p.modelId!);
    return {text:JSON.stringify({understanding:understanding('Hi'),
      selected:{provider:'anthropic',model:'not-eligible'},selection_justification:'Ineligible mocked selection.'}),provider:'openai',model:p.modelId!};
  }};
  try {
    const result=await runWithStandaloneAccounting(owner,()=>chooseProvider('Hi','',[provider],{modelRegistrySnapshot:registry()}));
    assert.equal(result.explainer?.selected_source,'deterministic-fallback');
    assert.ok(calls.length>0 && calls.length<=4);
    assert.equal(new Set(calls).size,calls.length,'no judge repeats an invalid paid judgment');
    rank.mock.mockImplementation(async()=>[]);
    const failed=await runWithStandaloneAccounting(owner,()=>chooseProvider('Hi','',[provider],{modelRegistrySnapshot:registry()}));
    assert.equal(failed.explainer?.selected_source,'deterministic-fallback');
    assert.equal(failed.explainer?.fallback_used,true);
  } finally {rank.mock.restore();}
});

test('multimedia classification remains LLM-owned despite chart keyword',async()=>{
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const provider:LlmProvider={name:'openai',listModels:async()=>['gpt-5.4'],generate:async p=>({text:JSON.stringify(understanding('Describe the chart colors','vision-analysis')),provider:'openai',model:p.modelId!})};
  try {for(const input of [{hasImages:true},{hasImages:false,hasVideoInput:true}]) {
    const result=await runWithStandaloneAccounting(owner,()=>inferRequestClassificationWithSource('Describe the chart colors',input,{decisionProviders:[{provider,modelId:'gpt-5.4'}]}));
    assert.equal(result.source,'llm');assert.equal(result.classification.intent,'vision-analysis');
  }}finally{rank.mock.restore();}
});

test('reviewed price estimates use tiered input/output rates and disclose cache, retry and quality unknowns',()=>{
  const evidence=buildNeutralDecisionEvidence(buildCandidateMetadata('openai','gpt-5.4','general-text'),'a'.repeat(4000));
  assert.deepEqual(evidence.pricing?.scenario, {status: 'unknown', reason: 'Serialized request unavailable; no fabricated cost scenario'});
  assert.equal(evidence.pricing?.cached_input_nano_usd,'250');
  assert.equal(evidence.context_limit_tokens,1050000);
  const longContext=buildNeutralDecisionEvidence(buildCandidateMetadata('openai','gpt-5.4','general-text'),'a'.repeat(272001*4));
  assert.deepEqual(longContext.pricing?.scenario, evidence.pricing?.scenario);
  assert.match(evidence.comparative_quality.status,/unknown/);
  const unknown=buildNeutralDecisionEvidence(buildCandidateMetadata('grok','unknown-model','general-text'),'Hi');
  assert.equal(unknown.pricing,null);assert.equal(unknown.capabilities,null);
});

for(const video of [false,true]) test(`${video?'video':'image'} compatibility constrains LLM candidates independently of classification`,async t=>{
  // Replay the historical v1 capability fixture before the later documented
  // endpoint redirect; current redirect semantics have separate dated tests.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T12:00:00.000Z')});
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const providers=Object.entries(models).map(([name,ids])=>({name,listModels:async()=>[...ids],generate:async p=>{
    if(p.user.includes('CURRENT_USER_MESSAGE:'))return {text:JSON.stringify(understanding('Describe this')),provider:name,model:p.modelId!};
    const payload=JSON.parse(p.user.slice(p.user.lastIndexOf('\n\n')+2));
    assert.ok(matrixCandidates(payload).every(c=>video?c.capabilities.video:c.capabilities.vision));
    if(video)assert.deepEqual(matrixCandidates(payload).map(c=>c.provider),['google']);
    return {text:JSON.stringify({...JSON.parse('{"selected":{"provider":"google","model":"gemini-2.5-flash"},"selection_justification":"Eligible multimedia capability meets the observed task requirements.","alternatives":[{"provider":"openai","model":"gpt-5.4","why_not_selected":"Alternative can handle images but is less economical for the current mocked task."}],"quality_qualification":{"required_quality":"Maintain the requested content, continuity, and task-specific rigor.","selected_fit":"Selected candidate can meet the fixture quality threshold using the reported capabilities.","evidence_basis_kind":"reasoned_inference","evidence_basis":"Offline fixture has no independently verified comparative outcomes; capabilities inform a provisional choice.","comparative_uncertainty":"Comparative response quality is unknown without direct evidence.","cost_after_qualification":"Among eligible candidates judged qualified for the fixture, use the lower expected cost only after meeting quality."}}'),understanding:{...understanding('Describe this','vision-analysis'),required_capabilities:video?['text','video']:['text','vision']}}),provider:name,model:p.modelId!};
  }} as LlmProvider));
  try {
    const result=await runWithStandaloneAccounting(owner,()=>chooseProvider('Describe this','',providers,{modelRegistrySnapshot:registry(),hasImages:!video,hasVideoInput:video}));
    assert.equal(result.provider.name,'google');
    assert.equal(result.explainer?.selected_source,'llm-primary');
  }finally{rank.mock.restore();}
});

test('terminal accounting denial cannot become a correction or local routing fallback',async()=>{
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const terminal=Object.assign(new Error('budget exhausted'),{terminal:true,code:'standalone_budget_exhausted'});
  let calls=0;
  const provider:LlmProvider={name:'openai',listModels:async()=>[...models.openai],generate:async p=>{
    calls++;
    if(p.user.includes('CURRENT_USER_MESSAGE:'))return {text:JSON.stringify(understanding('Hi')),provider:'openai',model:p.modelId!};
    throw terminal;
  }};
  try {
    await assert.rejects(runWithStandaloneAccounting(owner,()=>chooseProvider('Hi','',[provider],{modelRegistrySnapshot:registry()})),error=>error===terminal);
    assert.equal(calls,2);
  } finally{rank.mock.restore();}
});

test('every eligible provider can win without a family or provider override',async t=>{
  // Exercise the actual post-redirect matrix, not the obsolete alias tariff.
  // A missing tariff is not ineligibility, nor evidence that a model is cheap.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-05T00:01:00.000Z')});
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  let selected:keyof typeof models='openai';
  let unsupportedCostClaim=false;
  let classifierCalls=0;
  const judgeProviders:string[]=[];
  const judgeInputs:string[]=[];
  const providers=Object.entries(models).map(([name,ids])=>({name,listModels:async()=>[...ids],generate:async p=>{
    if(p.user.includes('CURRENT_USER_MESSAGE:')){
      classifierCalls++;
      return {text:JSON.stringify(understanding('Continue the scene in my voice','rewrite','high')),provider:name,model:p.modelId!};
    }
    const payload=JSON.parse(p.user.slice(p.user.lastIndexOf('\n\n')+2)) as {
      candidate_matrix: import('@/lib/router/capability-matrix').RoutingCapabilityMatrix;
    };
    const matrix=payload.candidate_matrix;
    assert.equal(matrix.version,'routing-capability-matrix-v2');
    assert.deepEqual(new Set(matrixCandidates(payload).map(c=>c.provider)),new Set(Object.keys(models)));
    const selectedRow=matrix.rows.find(row=>matrix.providers[Number(row[0])]===selected&&row[1]===models[selected][0]);
    assert.ok(selectedRow,'the exact selected model remains in the eligible matrix');
    const hasPrice=Array.isArray(selectedRow[matrix.columns.indexOf('prices')]);
    if(selected==='google'){
      const facts=matrix.facts[Number(selectedRow[2])];
      assert.equal(facts[0],'?????','the redirected runtime cannot inherit the old capability facts');
      assert.deepEqual((facts[7] as unknown[]).slice(0,2),['gemini-3.5-flash-lite','2026-12-01']);
      assert.equal(hasPrice,false,'the old Gemini tariff must not reappear to make the test pass');
    }
    const quality_qualification={
      ...mockBestValueQualification,
      selected_fit:'Provisional task fit for this controlled request; actual response quality is unverified.',
      evidence_basis:'Offline fixture supplies no verified comparative outcomes.',
      cost_after_qualification:unsupportedCostClaim
        ? 'The selected model is cheaper than the eligible alternative.'
        : hasPrice
          ? 'Consider supplied unit tariffs only after quality qualification. Total request cost remains unknown.'
          : 'The selected runtime tariff is unknown. No cheaper or costlier claims are made.',
    };
    judgeProviders.push(name);
    judgeInputs.push(p.user);
    return {text:JSON.stringify({
      understanding:understanding('Continue the scene in my voice','rewrite','high'),
      selected:{provider:selected,model:models[selected][0]},
      selection_justification:'Task-specific mock evidence supports this selection with uncertain comparative quality.',
      quality_qualification,
      alternatives:[{provider:selected==='openai'?'anthropic':'openai',model:selected==='openai'?'claude-sonnet-4-6':'gpt-5.4',
        why_not_selected:'Alternative is eligible, but evidence for equivalent quality in this mocked task is uncertain.'}],
    }),provider:name,model:p.modelId!};
  }} as LlmProvider));
  const route=()=>runWithStandaloneAccounting(owner,()=>chooseProvider('Continue the scene in my voice','Actor: distinctive voice. Memory: prior scene.',providers,{modelRegistrySnapshot:registry(),routing_mode:'best_value'}));
  const reset=()=>{judgeProviders.length=0;judgeInputs.length=0;classifierCalls=0;};
  const assertFourJudges=()=>{
    assert.deepEqual([...judgeProviders].sort(),Object.keys(models).sort(),'all four independent judges must return decisions');
    assert.equal(new Set(judgeInputs).size,1,'all four judges must receive the same decision input');
  };
  try {
    for(const name of Object.keys(models) as Array<keyof typeof models>){
      selected=name;
      reset();
      const result=await route();
      assert.equal(result.provider.name,name);
      assert.equal(result.modelId,models[name][0]);
      assert.equal(result.explainer?.selected_source,'llm-primary');
      assert.equal(result.authority,'llm');
      assertFourJudges();
      assert.equal(classifierCalls,0,'no separate classifier on a valid joint decision');
    }
    // Same exact candidate and inputs, but an invented price advantage. The
    // retained v1 contract must reject all four votes, not silently qualify it.
    selected='google';
    unsupportedCostClaim=true;
    reset();
    const rejected=await route();
    assertFourJudges();
    assert.equal(rejected.explainer?.selected_source,'deterministic-fallback');
    assert.equal(rejected.explainer?.fallback_reason,'llm_router_rejected:all_decision_providers_failed');
  }finally{rank.mock.restore();}
});

for (const field of ['quality_requirements','complexity','response_purpose','provider_refusal_risk','primary_objective','objective_evidence','context_influence','selection_justification','intent-only','unquoted-evidence']) {
  test(`legacy explicit classifier still repairs incomplete understanding (${field})`,async()=>{
    const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
    let analyses=0;
    const provider:LlmProvider={name:'openai',listModels:async()=>[...models.openai],generate:async p=>{
      assert.match(p.user,/CURRENT_USER_MESSAGE:/);
      analyses++;
      const analysis:Record<string,unknown>=understanding('Hi');
      if(analyses===1) {
        if(field==='intent-only')for(const key of Object.keys(analysis)){if(key!=='intent')delete analysis[key];}
        else if(field==='unquoted-evidence')analysis.objective_evidence=['invented user request'];
        else delete analysis[field];
      }else assert.match(p.user,/CORRECTION:/);
      return {text:JSON.stringify(analysis),provider:'openai',model:p.modelId!};
    }};
    try {
      const result=await runWithStandaloneAccounting(owner,()=>inferRequestClassificationWithSource('Hi',false,
        {decisionProviders:[{provider,modelId:'gpt-5.4'}]}));
      assert.equal(result.source,'llm');assert.equal(analyses,2);
      assert.equal(result.classification.decisionEvidence?.primary_objective,understanding('Hi').primary_objective);
    }finally{rank.mock.restore();}
  });
}

test('persistently incomplete understanding exhausts bounded correction and discloses fallback',async()=>{
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  let calls=0;
  const provider:LlmProvider={name:'openai',listModels:async()=>['gpt-5.4'],generate:async p=>{
    calls++;return {text:'{"intent":"general-text"}',provider:'openai',model:p.modelId!};
  }};
  try {
    const result=await runWithStandaloneAccounting(owner,()=>inferRequestClassificationWithSource('Hi',false,{decisionProviders:[{provider,modelId:'gpt-5.4'}]}));
    assert.equal(calls,2);assert.equal(result.source,'router-fallback');
    assert.equal(result.classification.decisionEvidence,undefined);
  }finally{rank.mock.restore();}
});

test('joint selection never accepts a bare fallback category as validated understanding', async () => {
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  let analyses=0;
  const provider:LlmProvider={name:'openai',listModels:async()=>['gpt-5.4'],generate:async p=>{
    assert.doesNotMatch(p.user,/CURRENT_USER_MESSAGE:|CORRECTION:/,'no serial classifier or correction is dispatched');
    analyses++;
    return {text:'{"intent":"general-text"}',provider:'openai',model:p.modelId!};
  }};
  try {
    const result=await runWithStandaloneAccounting(owner,()=>chooseProvider('Hi','',[provider],{modelRegistrySnapshot:registry()}));
    assert.equal(analyses,2, 'each of two eligible judges gets one attempt');
    assert.equal(result.explainer?.selected_source,'deterministic-fallback');
    assert.equal(result.explainer?.fallback_reason,'llm_router_rejected:all_decision_providers_failed');
    assert.equal(result.explainer?.fallback_used,true);
  } finally {rank.mock.restore();}
});

test('terminal joint-decision accounting denial cannot enter a local fallback', async () => {
  const rank=mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const terminal=Object.assign(new Error('budget exhausted'),{terminal:true,code:'standalone_budget_exhausted'});
  let calls=0;
  const provider:LlmProvider={name:'openai',listModels:async()=>['gpt-5.4'],generate:async()=>{calls++;throw terminal;}};
  try {
    await assert.rejects(runWithStandaloneAccounting(owner,()=>chooseProvider('Hi','',[provider],{modelRegistrySnapshot:registry()})), error=>error===terminal);
    assert.equal(calls,2,'both eligible independent judges retain their financial boundary');
  } finally {rank.mock.restore();}
});


test('user objective, constraints and model-specific outcome evidence reach the LLM selector unchanged',async()=>{
  const rank = mock.method(economics,'rankControlPlaneByActualCost',async(candidates:unknown[])=>candidates);
  const original = 'Continue the established creative story in my voice';
  const evidence = mock.method(qualityEvidence,'resolveRoutingEvidence',async(candidates:Array<{providerName:string;modelId:string}>,_providers:unknown,_params:unknown,intent:string|undefined)=>{
    assert.equal(intent,undefined,'no provisional intent scopes evidence before the joint decision');
    return {overhead:{status:'unknown'},candidates:Object.fromEntries(candidates.map(candidate=>{
      const grok=candidate.providerName==='grok' && candidate.modelId==='grok-4.3';
      return [candidate.providerName+':'+candidate.modelId,{
        quality:grok?{status:'limited, model-attributed task feedback',observations:[],
          feedback:{positive:0,negative:0,ambiguous:0,evidence:[],potentially_comparable:[
            {source:'message_reaction',source_id:'reaction-1',observed_at:new Date().toISOString(),
              dimension:'user_satisfaction',outcome:'positive',confidence:'direct_response_reaction',task_excerpt:original,source_intent:'rewrite'}
          ],uncertainty:'Task-specific, not a universal quality ranking'}}:{status:'unknown',observations:[]},
        economics:{status:'unknown'}
      }];
    }))};
  });
  let selections=0;
  const providers=Object.entries(models).map(([name,ids])=>({name,listModels:async()=>[...ids],generate:async p=>{
    if(p.user.includes('CURRENT_USER_MESSAGE:')) return {
      text:JSON.stringify({...understanding(original,'rewrite','high'),primary_objective:original,
        response_constraints:'Existing provider policy and safety limits remain binding.'}),
      provider:name,model:p.modelId!,
    };
    selections++;
    const payload=JSON.parse(p.user.slice(p.user.lastIndexOf('\n\n')+2));
    assert.equal(payload.prompt,original);
    assert.equal(payload.understanding,undefined,'no first-stage interpretation biases a judge');
    const feedbackCandidate = matrixCandidates(payload).find(c=>c.provider==='grok'&&c.model==='grok-4.3');
    assert.equal((feedbackCandidate?.comparative_quality.feedback as {positive:number}).positive,0,'source task comparability is not pre-scored');
    assert.deepEqual(matrixCandidates(payload).find(c=>c.provider==='openai'&&c.model==='gpt-5-mini')
      ?.comparative_quality,{status:'unknown',observations:[]});
    return {text:JSON.stringify({understanding:{...understanding(original,'rewrite','high'),primary_objective:original},selected:{provider:'grok',model:'grok-4.3'},
      selection_justification:'Task-specific direct user reaction favors Grok; price and reasoning metadata do not establish better quality for alternatives.',
      quality_qualification:{...mockBestValueQualification,evidence_basis_kind:'attributed_feedback',evidence_basis:'Direct reaction reaction-1 reports satisfaction with Grok on this exact creative task.',feedback_comparability:[{source_id:'reaction-1',task_similarity:'The same request asks for a continuation of this creative story in the same voice.'}]},
      alternatives:[{provider:'openai',model:'gpt-5-mini',
        why_not_selected:'No comparable feedback for this model; not selected merely for lower expense.'}]}),
      provider:name,model:p.modelId!};
  }} as LlmProvider));
  try{
    for(const mode of ['best_answer','best_value'] as const){
      const result=await runWithStandaloneAccounting(owner,()=>chooseProvider(original,
        'Earlier emotional discussion is background, not the new creative objective.',providers,
        {modelRegistrySnapshot:registry(),routing_mode:mode}));
      assert.equal(result.provider.name,'grok');
      assert.equal(result.modelId,'grok-4.3');
      assert.equal(result.resolvedIntent.decisionEvidence?.primary_objective,original);
    }
    assert.equal(selections,8,'four independent selection judgments per route, without replaying a judge');
  }finally{rank.mock.restore();evidence.mock.restore();}
});
