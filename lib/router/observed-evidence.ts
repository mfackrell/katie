import { getAccountingScope } from '@/lib/standalone-accounting/context';
import type { CurrentTurnFeedbackProvenanceV1 } from '@/lib/router/current-turn-feedback';
import { getSupabaseAdminClient } from '@/lib/data/supabase/admin';
import { getModelPrice, priceTokenUsage } from '@/lib/standalone-accounting/pricing';
import { quoteSerializedRoutingRequest } from './control-plane-economics';
import type { CandidateMetadata } from './model-intent';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import { lookupRegistryModel, type RegistryRoutingModel } from '@/lib/models/registry';
import type { MaintainedModelEvidence } from '@/lib/models/capability-learning';
import { activeDocumentedRedirect, readDocumentedRuntimeEvidence } from '@/lib/models/provider-evidence';

export type ObservedRoutingRow = {
  request_id: string; observed_at: string; provider: string; model: string;
  status: 'pass' | 'fail' | 'unverified'; reason: string; intent: string;
  output_tokens: number | null; cache_hit_tokens: number | null; attempts: number;
  overhead_micro_usd?: string | null;
};
export type ObservedModelFeedback = {
  request_id: string; observed_at: string; provider: string; model: string; intent: string;
  source: 'message_reaction' | 'adjacent_user_feedback' | 'internal_review' | 'provider_execution';
  dimension: string; outcome: 'positive' | 'negative' | 'ambiguous';
  confidence: string; source_id: string; task_excerpt?: string | null;
  excerpt?: string; source_sha256?: string; verified_at?: string;
};
type FeedbackEvent = {source: string; source_id: string; request_id?: string; observed_at: string;
  dimension: string; outcome: string; confidence: string; task_excerpt: string | null; source_intent?: string;
  excerpt?: string; source_sha256?: string; verified_at?: string};
export type RoutingQualityEvidence = {status: string; observations: Array<{source: string; provenance: string[]; sample_count: number;
  latest_observation: string; passes: number; failures: number; uncertainty: string;
  source_intent?: string; comparability?: 'unassessed'}>;
  feedback?: {
    positive: number; negative: number; ambiguous: number;
    evidence: FeedbackEvent[];
    potentially_comparable?: Array<FeedbackEvent & {source_intent: string}>;
    uncertainty: string;
  };
  maintained_measurements?: {checked_at:string;sample_count:number;measurements:MaintainedModelEvidence['measurements'];uncertainty:string};
};
type Quality = RoutingQualityEvidence;
export type RoutingEvidence = {overhead: unknown; candidates: Record<string, {quality: Quality; economics: unknown}>};
export type RoutingEvidenceOptions = {mode: 'consolidated';registryLookup?:Map<string,RegistryRoutingModel>};

/** Only categorical server audits for this task, actor and conversation are admitted.
 * Selection frequency, registry tiers and provider reputation are never quality scores. */
export function qualityFromObservations(rows: ObservedRoutingRow[], provider: string, model: string, intent: string, now = Date.now()): Quality {
  const matching = rows.filter(row => row.provider === provider && row.model === model && row.intent === intent &&
    ['pass','fail'].includes(row.status) && Number.isFinite(Date.parse(row.observed_at)) &&
    Date.parse(row.observed_at) <= now && Date.parse(row.observed_at) >= now - 30 * 86400000);
  if (!matching.length) return {status: 'unknown', observations: []};
  return {status: 'limited observed delivery evidence; answer correctness unknown', observations: [{
    source: 'standalone_workflows.checkpoints.routing-delivery-audit:v1',
    provenance: matching.map(row => row.request_id), sample_count: matching.length,
    latest_observation: matching.map(row => row.observed_at).sort().at(-1)!,
    passes: matching.filter(row => row.status === 'pass').length,
    failures: matching.filter(row => row.status === 'fail').length,
    uncertainty: 'Observational and selection-biased, not a controlled comparison. Explicit deliverable presence only; no correctness, style or general quality score.',
  }]};
}


/** Delivery presence is not response quality. Existing user reactions, clearly
 * attributed next-turn feedback and internal reviews are distinct evidence,
 * never a numerical ranking or a guarantee about a different task. */
export function modelAttributedFeedback(
  rows: ObservedModelFeedback[], provider: string, model: string, intent: string,
  now = Date.now(), bestValueComparable = false
): Quality['feedback'] | undefined {
  const matchesModel = (observed: string) => observed === model;
  // Best Answer retains exact-intent matching. Best Value may surface
  // nearby conversational labels only when the original task excerpt exists;
  // the selector still must establish actual objective-level comparability.
  // Never admit coding/financial evidence merely because the model is identical.
  const conversational = new Set(['general-text','social-emotional','safety-sensitive-vision','assistant-reflection']);
  const isRelated = (row: ObservedModelFeedback) => row.intent === intent ||
    (bestValueComparable && conversational.has(intent) && conversational.has(row.intent) &&
      Boolean(row.task_excerpt?.trim()));
  const relevant = rows.filter(row => row.provider === provider && matchesModel(row.model) &&
    isRelated(row) && ['positive','negative','ambiguous'].includes(row.outcome) &&
    Number.isFinite(Date.parse(row.observed_at)) &&
    Date.parse(row.observed_at) <= now && Date.parse(row.observed_at) >= now - 30 * 86400000)
    .sort((a,b) => Date.parse(b.observed_at) - Date.parse(a.observed_at)).slice(0,12);
  if (!relevant.length) return undefined;
  // Different intent labels do not establish quality equivalence. Keep
  // their raw events separate until the existing selection LLM compares
  // original task excerpts and material response requirements.
  const direct = relevant.filter(row => row.intent === intent);
  const possible = bestValueComparable ? relevant.filter(row => row.intent !== intent) : [];
  const event = (row: ObservedModelFeedback) => ({
    source: row.source, source_id: row.source_id, observed_at: row.observed_at,
    dimension: row.dimension, outcome: row.outcome, confidence: row.confidence,
    task_excerpt: row.task_excerpt?.slice(0,160) ?? null,
    ...(row.excerpt ? {excerpt:row.excerpt.slice(0,240)} : {}),
    ...(row.source_sha256 ? {source_sha256:row.source_sha256} : {}),
    ...(row.verified_at ? {verified_at:row.verified_at} : {}),
    ...(bestValueComparable ? {source_intent: row.intent} : {}),
  });
  return {
    positive: direct.filter(row => row.outcome === 'positive').length,
    negative: direct.filter(row => row.outcome === 'negative').length,
    ambiguous: direct.filter(row => row.outcome === 'ambiguous').length,
    evidence: direct.map(event),
    ...(possible.length ? {potentially_comparable: possible.map(row => ({
      ...event(row),source_intent:row.intent,
    }))} : {}),
    uncertainty: bestValueComparable
      ? 'Direct evidence is scoped to the current intent. Cross-intent events are only ' +
        'potential comparisons; the selector must verify actual objective and quality-requirement similarity ' +
        'before using them. Reactions and adjacent comments may be ambiguous. Internal reviews are ' +
        'selection-biased. No evidence implies global model superiority.'
      : 'User reactions and context-attributed comments are task-specific and can be ambiguous. ' +
        'Review verdicts are internal and selection-biased. No evidence implies global model superiority; ' +
        'only exact producing model identities are admitted; no dated-snapshot feedback is borrowed by a moving alias.',
  };
}

/** Before the joint decision there is no trusted current-task intent. Preserve
 * each source task without converting a delivery audit or reaction into a
 * current-task quality score. The existing judges must assess comparability. */
export function unclassifiedModelEvidence(
  rows: ObservedRoutingRow[], feedbackRows: ObservedModelFeedback[],
  provider: string, model: string, now = Date.now(),
): Quality {
  const observations = [...new Set(rows.filter(row => row.provider === provider && row.model === model)
    .map(row => row.intent))].flatMap(intent => qualityFromObservations(rows, provider, model, intent, now)
    .observations.map(observation => ({...observation, source_intent: intent, comparability: 'unassessed' as const,
      uncertainty: 'Source task comparability is unassessed. ' + observation.uncertainty})));
  const matchesModel = (observed: string) => observed === model;
  const possible = feedbackRows.filter(row => row.provider === provider && matchesModel(row.model) &&
    ['positive','negative','ambiguous'].includes(row.outcome) &&
    Number.isFinite(Date.parse(row.observed_at)) &&
    Date.parse(row.observed_at) <= now && Date.parse(row.observed_at) >= now - 30 * 86400000)
    .sort((a,b) => Date.parse(b.observed_at) - Date.parse(a.observed_at)).slice(0,12)
    .map(row => ({source:row.source, source_id:row.source_id, request_id:row.request_id,
      observed_at:row.observed_at, dimension:row.dimension, outcome:row.outcome,
      confidence:row.confidence, task_excerpt:row.task_excerpt?.slice(0,160) ?? null,
      ...(row.excerpt ? {excerpt:row.excerpt.slice(0,240)} : {}),
      ...(row.source_sha256 ? {source_sha256:row.source_sha256} : {}),
      ...(row.verified_at ? {verified_at:row.verified_at} : {}),
      source_intent:row.intent}));
  return {
    status: observations.length || possible.length
      ? 'limited source-task evidence; current-task comparability and answer correctness unknown' : 'unknown',
    observations,
    ...(possible.length ? {feedback: {
      positive:0, negative:0, ambiguous:0, evidence:[], potentially_comparable:possible,
      uncertainty:'All events are unscored source-task observations. No current intent has been assumed. ' +
        'Use only the selected model\'s explicit source IDs after explaining objective and quality-requirement comparability. ' +
        'Missing task context is not proof of comparability. Reactions can be ambiguous; internal reviews are selection-biased. ' +
        'No event establishes global model superiority or a numeric capability rating.',
    }} : {}),
  };
}

export function expectedCost(provider: LlmProvider['name'], model: string,
  quote: NonNullable<Awaited<ReturnType<typeof quoteSerializedRoutingRequest>>>, rows: ObservedRoutingRow[], overhead: string | null) {
  const price = getModelPrice(provider, model);
  const valid = rows.filter(row => row.provider === provider && row.model === model &&
    Number.isSafeInteger(row.output_tokens) && row.output_tokens! >= 0 &&
    Number.isSafeInteger(row.cache_hit_tokens) && row.cache_hit_tokens! >= 0 &&
    Number.isSafeInteger(row.attempts) && row.attempts > 0);
  const mean = (get: (row: ObservedRoutingRow) => number) => Math.ceil(valid.reduce((sum,row) => sum + get(row),0) / valid.length);
  const output = valid.length ? Math.min(quote.outputAllowance, mean(row => row.output_tokens!)) : null;
  const cache = valid.length ? Math.min(quote.inputTokens, mean(row => row.cache_hit_tokens!)) : null;
  const attempts = valid.length ? mean(row => row.attempts) : null;
  let expected: string | null = null;
  if (price && quote.status === 'estimated' && output !== null && cache !== null && attempts !== null && overhead !== null) {
    // Keep non-token dimensions (media/tool/cache-write fees) from the native quote.
    try {
      const tokenCeiling = BigInt(priceTokenUsage(price, quote.inputTokens, quote.outputAllowance));
      const extra = BigInt(quote.estimatedCostMicrousd!) - tokenCeiling;
      const tokens = BigInt(priceTokenUsage(price, quote.inputTokens, output, cache));
      expected = ((tokens + (extra > 0n ? extra : 0n)) * BigInt(attempts) + BigInt(overhead)).toString();
    } catch { /* Unsupported cache dimension remains unknown. */ }
  }
  const overheadSamples = rows.filter(row => typeof row.overhead_micro_usd === 'string' && /^\d+$/.test(row.overhead_micro_usd));
  const historicalOverhead = overheadSamples.length ? (overheadSamples.reduce((sum,row) => sum + BigInt(row.overhead_micro_usd!),0n) + BigInt(overheadSamples.length - 1)) / BigInt(overheadSamples.length) : null;
  const projectedOverhead = historicalOverhead !== null && overhead !== null
    ? (historicalOverhead > BigInt(overhead) ? historicalOverhead : BigInt(overhead)) : null;
  const allIn = expected !== null && projectedOverhead !== null && overhead !== null
    ? (BigInt(expected) - BigInt(overhead) + projectedOverhead).toString() : null;
  return {source: 'serialized provider preparation and scoped observed receipts', serialized_request: quote,
    unresolved_enrichment: ['Selected-model runtime metadata', 'Later chunked attachment analysis, collaboration/research and review results'],
    expected_output_tokens: output, expected_cache_hit_tokens: cache, expected_attempts: attempts,
    sample_count: valid.length, provenance: valid.map(row => row.request_id),
    latest_observation: valid.map(row => row.observed_at).sort().at(-1) ?? null,
    control_plane_observed_micro_usd: overhead, expected_generation_plus_observed_overhead_micro_usd: expected, expected_all_in_micro_usd: allIn,
    expected_total_control_plane_micro_usd: projectedOverhead?.toString() ?? null, overhead_sample_count: overheadSamples.length,
    uncertainty: 'Historical means are not guarantees. No samples means unknown, never zero. Serialized quote reserves full output and no cache hits. All-in scenario uses the greater of current observed overhead and historical same-task total helper spend, including routing/review/retries. Future overhead and later context enrichment can differ; without observed overhead samples the all-in expectation is unknown.',
  };
}

export async function resolveRoutingEvidence(candidates: CandidateMetadata[], providers: LlmProvider[],
  params: Omit<ChatGenerateParams, 'modelId'> | undefined, intent: string | undefined,
  bestValueQuality = false,
  currentTurnFeedback?: CurrentTurnFeedbackProvenanceV1 | null,
  options?: RoutingEvidenceOptions): Promise<RoutingEvidence> {
  const scope = getAccountingScope();
  const consolidated = options?.mode === 'consolidated';
  const nowIso = new Date().toISOString();
  const result: RoutingEvidence = {overhead: {status: 'unknown'}, candidates: {}};
  if (scope?.kind !== 'standalone' || !consolidated && !intent) return result;
  let rows: ObservedRoutingRow[] = [], overhead: string | null = null;
  let feedbackRows: ObservedModelFeedback[] = [];
  if (consolidated) {
    // The old long-conversation RPC is a demonstrated synchronous latency and
    // timeout source. Consume already-maintained, exact-model intelligence from
    // the registry snapshot acquired by the existing candidate read instead.
    for (const candidate of candidates) {
      const registry=lookupRegistryModel(options?.registryLookup,candidate.providerName,candidate.modelId);
      const runtime=registry?.documented_runtime ?? readDocumentedRuntimeEvidence(candidate.providerName,candidate.modelId,{},nowIso);
      if (activeDocumentedRedirect(runtime,candidate.providerName,candidate.modelId,nowIso)) continue;
      const learned=registry?.maintained_evidence;
      if (learned) feedbackRows.push(...learned.feedback);
    }
  } else {
  // These independent, bounded reads share the existing verified owner/actor/
  // chat scope. Neither depends on AI classification or provider preparation.
  const [observed, broaderFeedback] = await Promise.allSettled([
    (async () => getSupabaseAdminClient().rpc<{observations: ObservedRoutingRow[]; overhead_micro_usd: string | null; quality_feedback?: ObservedModelFeedback[]}>(
      'standalone_routing_observations', {p_owner: scope.context.userId, p_actor: scope.context.actorId,
        p_chat: scope.context.chatId, p_request: scope.context.requestId, p_intent: consolidated ? null : intent}))(),
    (async () => bestValueQuality ? getSupabaseAdminClient().rpc<ObservedModelFeedback[]>(
        'standalone_best_value_quality_feedback', {p_owner:scope.context.userId,
          p_actor:scope.context.actorId,p_chat:scope.context.chatId,p_request:scope.context.requestId}) : null)(),
  ]);
  if (observed.status === 'fulfilled' && !observed.value.error && observed.value.data) {
    const data = observed.value.data;
    rows = Array.isArray(data.observations) ? data.observations.filter(row => row.request_id !== scope.context.requestId) : [];
    overhead = data.overhead_micro_usd;
    feedbackRows = Array.isArray(data.quality_feedback) ? data.quality_feedback : [];
  }
  if (broaderFeedback.status === 'fulfilled' && broaderFeedback.value && !broaderFeedback.value.error &&
      Array.isArray(broaderFeedback.value.data)) {
    feedbackRows = [...feedbackRows,...broaderFeedback.value.data];
  }
  }
  // The present correction may arrive before saveMessage. Admit it only when
  // the trusted scoped provenance links it to a prior completed assistant.
  // Never infer praise from silence or attach criticism to the NEXT model.
  const currentPolarity=currentTurnFeedback?.source.polarity;
  if ((bestValueQuality || consolidated) && currentTurnFeedback?.target.status === 'attributed' &&
      currentPolarity && currentPolarity !== 'none' &&
      currentTurnFeedback.source.requestId === scope.context.requestId) {
    const {source,target}=currentTurnFeedback;
    feedbackRows=[...feedbackRows,{
      request_id:target.priorRequestId, observed_at:new Date().toISOString(),
      provider:target.provider, model:target.model, intent:target.priorIntent ?? (consolidated ? 'unknown' : intent!),
      source:'adjacent_user_feedback',
      dimension:source.dimension, outcome:currentPolarity,
      confidence:'direct_current_turn_scoped_settled_reply',
      source_id:source.userMessageId ?? `current-request:${source.requestId}`,
      task_excerpt:source.textExcerpt,
    }];
  }
  const keyed = new Map<string,ObservedModelFeedback>();
  for (const row of feedbackRows) {
    if (row.request_id !== scope.context.requestId) keyed.set(`${row.source}:${row.source_id}:${row.request_id}`,row);
  }
  feedbackRows = [...keyed.values()];
  result.overhead = {source: 'standalone_provider_attempts settled receipts for current scoped request',
    observed_micro_usd: overhead, remaining_overhead: consolidated
      ? 'unknown; concurrent routing judges and later helpers have not completed'
      : 'unknown; stage two and later helpers have not completed'};
  for (const candidate of candidates) {
    if (consolidated) {
      const registry=lookupRegistryModel(options?.registryLookup,candidate.providerName,candidate.modelId);
      const runtime=registry?.documented_runtime ?? readDocumentedRuntimeEvidence(candidate.providerName,candidate.modelId,{},nowIso);
      if (activeDocumentedRedirect(runtime,candidate.providerName,candidate.modelId,nowIso)) {
        result.candidates[`${candidate.providerName}:${candidate.modelId}`] = {
          quality:{status:'unknown for documented runtime; original-model evidence remains historical',observations:[]},
          economics:{status:'unknown',reason:'Documented provider redirect: original-model tariffs and observations do not establish current runtime cost or quality.'},
        };
        continue;
      }
      const learned=registry?.maintained_evidence;
      const quality=unclassifiedModelEvidence(rows,feedbackRows,candidate.providerName,candidate.modelId);
      if(learned) quality.maintained_measurements={checked_at:learned.checked_at,sample_count:learned.sample_count,measurements:learned.measurements,
        uncertainty:'Exact producing model, owner and actor; observational task mix. Provider elapsed time and server-to-saved-answer time are not submission-to-visible-answer latency. Cost is actual generation cost only. No numeric speed/cost/quality rating or current-task comparability is implied.'};
      result.candidates[`${candidate.providerName}:${candidate.modelId}`] = {
        quality,
        economics:{status:'unknown',reason:'Candidate unit tariffs are factual; request-total cost is unknown until the selected provider payload is prepared. No candidate-native quote or synthetic text-only estimate was made.'},
      };
      continue;
    }
    const provider = providers.find(p => p.name === candidate.providerName);
    const quote = provider && params ? await quoteSerializedRoutingRequest(provider, {...params, modelId: candidate.modelId, requestIntent: intent!}) : null;
    result.candidates[`${candidate.providerName}:${candidate.modelId}`] = {
      quality: (() => {
        const delivery = qualityFromObservations(rows, candidate.providerName, candidate.modelId, intent!);
        const feedback = modelAttributedFeedback(feedbackRows, candidate.providerName, candidate.modelId,
          intent!, Date.now(), bestValueQuality);
        return feedback ? {...delivery, status: 'limited, model-attributed task feedback; answer quality not independently verified', feedback} : delivery;
      })(),
      economics: quote ? expectedCost(candidate.providerName, candidate.modelId, quote, rows.filter(row => row.intent === intent), overhead)
        : {status: 'unknown', reason: 'No serialized candidate request available; no synthetic text-only quote'},
    };
  }
  return result;
}
