import { resolveRoutingEvidence } from "@/lib/router/observed-evidence";
import { chooseConversationExploration, conversationExplorationEnabled } from "./conversation-exploration";
import { isTerminalAttemptError } from "@/lib/collaboration/attempt-policy";
import type { ProjectTransition } from "@/lib/chat/task-progress";
import {
  buildCandidateMetadata,
  buildRoutingPreferenceProfile,
  chooseRoutingWithLLM,
  CandidateScoreBreakdown,
  filterCandidatesForIntent,
  filterConsolidatedCandidates,
  inferRequestClassificationFallback,
  inferRequestClassificationWithSource,
  inferRequestIntent,
  LlmRoutingResult,
  ProviderRefusalRisk,
  ProjectRelation,
  RequestComplexity,
  RequestIntent,
  ResponsePurpose,
  RoutingHint,
  RoutingRerouteContext,
  scoreModelCandidateWithBreakdown,
  scoreModelsForIntent,
  validateRoutingDecision
} from "@/lib/router/model-intent";
import { shortlistDecisionCandidates } from "@/lib/router/candidate-shortlist";
import { getModelPrice } from "@/lib/standalone-accounting/pricing";
import { isBlockedRoutingModel } from "@/lib/router/routing-model-filters";
import { evaluatePolicyRouting, getPolicyConfig } from "@/lib/router/policy-engine";
import { LlmProvider } from "@/lib/providers/types";
import {
  getRoutingRegistryByProvider,
  refreshModelRegistry,
  snapshotToLookup,
  type RegistryRoutingModel
} from "@/lib/models/registry";
import type { ActorRoutingProfile } from "@/lib/types/chat";
import { getAccountingScope } from "@/lib/standalone-accounting/context";
import { standaloneRoutingDecisionContract } from "@/lib/standalone-accounting/workflow";
import { deriveCurrentTurnFeedbackProvenance, type CurrentTurnFeedbackProvenanceV1 } from "@/lib/router/current-turn-feedback";

import { withEffort, type AnswerEffort } from "./answer-effort";
export type RoutingDecision = {
  answerEffort?: AnswerEffort;
  provider: LlmProvider;
  modelId: string;
  fallbackChain: Array<{ provider: LlmProvider; modelId: string; score: number }>;
  /** V2 only: recovery choices qualified by the original accepted judges. */
  qualifiedAlternatives?: Array<{
    provider: LlmProvider; modelId: string; score: number; qualification: string; judges: string[];
  }>;
  reasoning: string;
  routerModel: string;
  resolvedIntent: ResolvedRoutingIntent;
  explainer?: SelectionExplainer;
  authority?: "llm" | "heuristic" | "override" | "capability" | "fallback";
  intentResolutionReason?: string;
  /** Read-only, source-bound current feedback for C's later generation integration. */
  currentTurnFeedback?: CurrentTurnFeedbackProvenanceV1 | null;
};
export type ResolvedRoutingIntent = {
  intent: RequestIntent;
  preferredProvider: LlmProvider["name"] | null;
  intentSource: "upstream" | "router-fallback" | "llm" | "heuristic" | "fallback";
  secondaryIntents?: RequestIntent[];
  complexity?: RequestComplexity | null;
  providerRefusalRisk?: ProviderRefusalRisk | null;
  responsePurpose?: ResponsePurpose;
  projectRelation?: ProjectRelation;
  projectTransition?: ProjectTransition;
  decisionEvidence?: import("@/lib/router/model-intent").RoutingDecisionEvidence;
  objectiveGuardReason?: string;
};
export type SelectionExplainer = {
  selected_model?: string;
  selected_provider?: string;
  intent?: { label?: string; confidence?: number | null };
  summary?: string;
  preference_profile_applied?: string;
  top_factors?: Array<{ label: string; detail?: string; delta?: number | null }>;
  top_candidates?: Array<{ model?: string; provider?: string; score?: number | null; why_not_selected?: string }> | null;
  selected_source?: "llm-primary" | "deterministic-fallback";
  selection_justification?: string;
  top_candidate_score?: number | null;
  hard_rule_applied?: string | null;
  fallback_used?: boolean;
  fallback_reason?: string | null;
  override?: { applied?: boolean; reason?: string | null } | null;
  actor_routing?: {
    actor_id?: string | null;
    applied?: boolean;
    summary?: string;
    adjustments?: Array<{ model?: string; provider?: string; delta?: number }>;
  } | null;
};
type RoutingTrace = {
  request_id: string;
  timestamp: string;
  intent: {
    value: Awaited<ReturnType<typeof inferRequestIntent>>;
    confidence: number | null;
    source: ResolvedRoutingIntent["intentSource"];
  };
  prompt_features: {
    prompt_length: number;
    has_images: boolean;
    has_video_input: boolean;
    has_context: boolean;
    context_length: number;
  };
  actor_routing: {
    actor_id: string | null;
    applied: boolean;
    profile: ActorRoutingProfile | null;
  };
  candidates: Array<{
    provider: string;
    model_id: string;
    base_score: number | null;
    adjustments: Array<{ label: string; delta: number }>;
    final_score: number;
    excluded: boolean;
    exclusion_reason: string | null;
  }>;
  selection: {
    ranked_candidates: Array<{ provider: string; model_id: string; score: number }>;
    top_ranked: { provider: string; model_id: string; score: number } | null;
    selected_model: { provider: string; model_id: string };
    llm_primary_used: boolean;
    deterministic_fallback_used: boolean;
    override_happened: boolean;
    override_reason: string | null;
    llm_preference_profile: ReturnType<typeof buildRoutingPreferenceProfile>;
    llm_candidates: Array<ReturnType<typeof buildCandidateMetadata>>;
  };
  policy: {
    router_version: string | null;
    scoring_policy_version: string | null;
  };
};

const CONTROL_PLANE_PROVIDER_PRIORITY: LlmProvider["name"][] = ["openai", "anthropic", "google", "grok"];

const CONTROL_PLANE_CURATED_MODELS: Record<LlmProvider["name"], string[]> = {
  openai: [
    "gpt-5.6-sol",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.3-codex",
    "gpt-5.2-unified",
    "gpt-5.2",
    "o3-pro"
  ],
  anthropic: [
    "claude-sonnet-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-sonnet-4-6",
    "claude-4.6-opus",
    "claude-4.5-sonnet",
    "claude-4-opus"
  ],
  google: [
    "gemini-3.1-pro-preview",
    "gemini-pro-latest",
    "gemini-2.5-pro",
    "gemini-3.1-pro",
    "gemini-3.1-pro-latest",
    "gemini-3-pro"
  ],
  // Grok remains available for generation, but is excluded from strict JSON control-plane work after repeated timeout behavior.
  grok: []
};
const CONTROL_PLANE_BLOCKED_MODELS: Record<LlmProvider["name"], string[]> = {
  google: ["gemini-2.0-flash"],
  openai: [],
  anthropic: [],
  grok: []
};
const CONTROL_PLANE_VERIFIED_COMPATIBLE_MODELS: Record<LlmProvider["name"], string[]> = {
  openai: CONTROL_PLANE_CURATED_MODELS.openai,
  anthropic: CONTROL_PLANE_CURATED_MODELS.anthropic,
  google: CONTROL_PLANE_CURATED_MODELS.google,
  grok: []
};

function isControlPlaneInstructionCompatibleModel(providerName: LlmProvider["name"], modelId: string): boolean {
  const normalized = normalizeModelId(modelId);
  const standaloneAlternatives = {openai:["gpt-5.4-mini", "gpt-5-mini", "gpt-4.1-mini"],anthropic:["claude-haiku-4-5-20251001", "claude-haiku-5-5"],google:["gemini-2.5-flash", "gemini-3.5-flash", "gemini-3.8-flash"],grok:[]};
  return [...CONTROL_PLANE_VERIFIED_COMPATIBLE_MODELS[providerName], ...(getAccountingScope()?.kind === 'standalone' ? standaloneAlternatives[providerName] : [])].some((verified) => normalizeModelId(verified) === normalized);
}

function isEligibleControlPlaneModel(
  providerName: LlmProvider["name"],
  modelId: string,
  registryLookup?: Map<string, RegistryRoutingModel>
): boolean {
  const metadata = buildCandidateMetadata(providerName, modelId, "general-text", { registryLookup });
  return metadata.supports_text && !metadata.supports_image_generation && isControlPlaneInstructionCompatibleModel(providerName, modelId);
}

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase();
}

function isBlockedControlPlaneModel(providerName: LlmProvider["name"], modelId: string): boolean {
  const normalized = normalizeModelId(modelId);
  return CONTROL_PLANE_BLOCKED_MODELS[providerName].some((blocked) => normalizeModelId(blocked) === normalized);
}

function selectControlPlaneDecisionModelForProvider(
  providerName: LlmProvider["name"],
  models: string[],
  registryLookup?: Map<string, RegistryRoutingModel>,
  routingRequestId = "unknown"
): { modelId: string | null; skipped: string[] } {
  const skipped: string[] = [];
  const normalizedToModel = new Map<string, string>();
  for (const modelId of models) {
    if (isBlockedControlPlaneModel(providerName, modelId)) {
      skipped.push(`${providerName}:${modelId}:blocked`);
      continue;
    }
    if (!isControlPlaneInstructionCompatibleModel(providerName, modelId)) {
      skipped.push(`${providerName}:${modelId}:incompatible_instruction_mode`);
      continue;
    }
    if (!isEligibleControlPlaneModel(providerName, modelId, registryLookup)) {
      skipped.push(`${providerName}:${modelId}:ineligible`);
      continue;
    }
    normalizedToModel.set(normalizeModelId(modelId), modelId);
  }

  for (const curatedModelId of CONTROL_PLANE_CURATED_MODELS[providerName]) {
    const selected = normalizedToModel.get(normalizeModelId(curatedModelId));
    if (selected) {
      return { modelId: selected, skipped };
    }
  }

  if (normalizedToModel.size > 0) {
    const rankedCuratedFallback = [...normalizedToModel.values()]
      .map((modelId) => ({
        modelId,
        score: scoreModelCandidateWithBreakdown(providerName, modelId, "social-emotional", { registryLookup }).finalScore
      }))
      .sort((a, b) => b.score - a.score || a.modelId.localeCompare(b.modelId));
    const selected = rankedCuratedFallback[0]?.modelId ?? null;
    console.warn(
      `[ControlPlane] requestId=${routingRequestId} provider=${providerName} selected_non_curated_fallback=${selected ?? "none"}`
    );
    return { modelId: selected, skipped };
  }

  return { modelId: null, skipped };
}

export function selectControlPlaneDecisionModels(
  modelEntries: Array<{ provider: LlmProvider; models: string[] }>,
  registryLookup?: Map<string, RegistryRoutingModel>,
  routingRequestId = "unknown"
): Array<{ provider: LlmProvider; modelId: string }> {
  const entriesByProvider = new Map(modelEntries.map((entry) => [entry.provider.name, entry]));
  const selectedProviders: Array<{ provider: LlmProvider; modelId: string }> = [];

  for (const providerName of CONTROL_PLANE_PROVIDER_PRIORITY) {
    const providerEntry = entriesByProvider.get(providerName);
    if (!providerEntry) {
      continue;
    }

    if (getAccountingScope()?.kind === 'standalone') {
      // Retain every qualified alternative until the actual helper prompt has
      // been serialized and priced. Picking one here would discard cheaper fits.
      for (const modelId of providerEntry.models) {
        if (!isBlockedControlPlaneModel(providerName, modelId) && isEligibleControlPlaneModel(providerName, modelId, registryLookup)) {
          selectedProviders.push({provider: providerEntry.provider, modelId});
        }
      }
      continue;
    }

    const selection = selectControlPlaneDecisionModelForProvider(providerName, providerEntry.models, registryLookup, routingRequestId);
    if (selection.skipped.length) {
      console.info(`[ControlPlane] requestId=${routingRequestId} skipped=${selection.skipped.join(",")}`);
    }
    if (!selection.modelId) {
      if (providerName === "google") {
        console.info(
          `[ControlPlane] requestId=${routingRequestId} provider=google status=excluded reason=no_verified_control_plane_instruction_compatible_model`
        );
      }
      console.info(`[ControlPlane] requestId=${routingRequestId} provider=${providerName} status=no_eligible_decision_model`);
      continue;
    }

    selectedProviders.push({ provider: providerEntry.provider, modelId: selection.modelId });
  }

  return selectedProviders;
}

function topRoutingCandidates(
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>,
  intent: Awaited<ReturnType<typeof inferRequestIntent>>,
  preferredProvider: LlmProvider["name"] | null,
  registryLookup?: Map<string, RegistryRoutingModel>,
  actorRoutingProfile?: ActorRoutingProfile
): string {
  return scoreModelsForIntent(availableByProvider, intent, { registryLookup, preferredProvider, actorRoutingProfile })
    .slice(0, 3)
    .map(({ provider, modelId, score }) => `${provider.name}:${modelId}(${score})`)
    .join(", ");
}

function logRoutingDecision(
  intent: Awaited<ReturnType<typeof inferRequestIntent>>,
  intentSource: ResolvedRoutingIntent["intentSource"],
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>,
  preferredProvider: LlmProvider["name"] | null,
  selectedProviderName: string,
  selectedModelId: string,
  registryLookup?: Map<string, RegistryRoutingModel>,
  actorRoutingProfile?: ActorRoutingProfile
): void {
  const candidates = topRoutingCandidates(availableByProvider, intent, preferredProvider, registryLookup, actorRoutingProfile) || "none";
  console.info(`[Router] intent=${intent} intent_source=${intentSource} top_candidates=${candidates} selected=${selectedProviderName}:${selectedModelId}`);
}

function logFullRanking(
  requestId: string,
  intent: Awaited<ReturnType<typeof inferRequestIntent>>,
  rankedCandidates: Array<{ provider: LlmProvider; modelId: string; score: number }>
): void {
  const ranking = rankedCandidates.map((candidate) => ({
    provider: candidate.provider.name,
    model: candidate.modelId,
    score: candidate.score
  }));
  console.info(`[Router RANKING] ${JSON.stringify({ requestId, intent, ranking })}`);
}

function logRoutingCandidatePool(
  requestId: string,
  intent: Awaited<ReturnType<typeof inferRequestIntent>>,
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>
): void {
  const providers = availableByProvider.map(({ provider, models }) => ({
    provider: provider.name,
    modelCount: models.length,
    sampleModels: models.slice(0, 5)
  }));
  console.info(`[Router CANDIDATE_POOL] ${JSON.stringify({ requestId, intent, providers })}`);
}

function isRoutingTraceEnabled(perRequestOverride?: boolean): boolean {
  if (perRequestOverride === true) {
    return true;
  }

  return process.env.ROUTER_TRACE_ENABLED === "true";
}

function createCandidateBreakdown(
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>,
  intent: Awaited<ReturnType<typeof inferRequestIntent>>,
  registryLookup?: Map<string, RegistryRoutingModel>,
  actorRoutingProfile?: ActorRoutingProfile
): CandidateScoreBreakdown[] {
  return availableByProvider.flatMap(({ provider, models }) =>
    models.map((modelId) => scoreModelCandidateWithBreakdown(provider.name, modelId, intent, { registryLookup, actorRoutingProfile }))
  );
}

function buildRoutingTrace({
  requestId,
  timestamp,
  intent,
  intentSource,
  prompt,
  preferredProvider,
  hasImages,
  hasVideoInput,
  context,
  availableByProvider,
  selectedProviderName,
  selectedModelId,
  overrideReason,
  llmPrimaryUsed,
  deterministicFallbackUsed,
  llmPreferenceProfile,
  llmCandidates,
  registryLookup,
  actorId,
  actorRoutingProfile
}: {
  requestId: string;
  timestamp: string;
  intent: Awaited<ReturnType<typeof inferRequestIntent>>;
  intentSource: ResolvedRoutingIntent["intentSource"];
  prompt: string;
  preferredProvider: "openai" | "google" | "grok" | "anthropic" | null;
  hasImages: boolean;
  hasVideoInput: boolean;
  context: string;
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>;
  selectedProviderName: string;
  selectedModelId: string;
  overrideReason: string | null;
  llmPrimaryUsed: boolean;
  deterministicFallbackUsed: boolean;
  llmPreferenceProfile: ReturnType<typeof buildRoutingPreferenceProfile>;
  llmCandidates: Array<ReturnType<typeof buildCandidateMetadata>>;
  registryLookup?: Map<string, RegistryRoutingModel>;
  actorId: string | null;
  actorRoutingProfile?: ActorRoutingProfile;
}): RoutingTrace {
  const scoredCandidates = scoreModelsForIntent(availableByProvider, intent, {
    registryLookup,
    preferredProvider,
    actorRoutingProfile
  }).map(({ provider, modelId, score }) => ({
    provider: provider.name,
    model_id: modelId,
    score
  }));

  return {
    request_id: requestId,
    timestamp,
    intent: {
      value: intent,
      confidence: null,
      source: intentSource
    },
    prompt_features: {
      prompt_length: prompt.length,
      has_images: hasImages,
      has_video_input: hasVideoInput,
      has_context: Boolean(context),
      context_length: context.length
    },
    candidates: createCandidateBreakdown(availableByProvider, intent, registryLookup, actorRoutingProfile).map((candidate) => ({
      provider: candidate.providerName,
      model_id: candidate.modelId,
      base_score: candidate.baseScore,
      adjustments: candidate.adjustments,
      final_score: candidate.finalScore,
      excluded: candidate.excluded,
      exclusion_reason: candidate.exclusionReason
    })),
    selection: {
      ranked_candidates: scoredCandidates,
      top_ranked: scoredCandidates[0] ?? null,
      selected_model: {
        provider: selectedProviderName,
        model_id: selectedModelId
      },
      llm_primary_used: llmPrimaryUsed,
      deterministic_fallback_used: deterministicFallbackUsed,
      override_happened: Boolean(overrideReason),
      override_reason: overrideReason,
      llm_preference_profile: llmPreferenceProfile,
      llm_candidates: llmCandidates
    },
    actor_routing: {
      actor_id: actorId,
      applied: Boolean(actorRoutingProfile),
      profile: actorRoutingProfile ?? null
    },
    policy: {
      router_version: process.env.ROUTER_POLICY_VERSION ?? null,
      scoring_policy_version: process.env.ROUTER_SCORING_POLICY_VERSION ?? null
    }
  };
}

function logRoutingTrace(trace: RoutingTrace): void {
  console.info(`[RouterTrace] ${JSON.stringify(trace)}`);
}


function logPolicyTrace(trace: unknown): void {
  console.info(`[RouterPolicyTrace] ${JSON.stringify(trace)}`);
}

function buildSelectionExplainer({
  selectedProviderName,
  selectedModelId,
  intent,
  availableByProvider,
  rankedCandidates,
  llmCandidates,
  selectedSource,
  hardRouteRule,
  fallbackUsed,
  fallbackReason,
  preferenceProfile,
  overrideReason,
  summary,
  registryLookup,
  actorId,
  actorRoutingProfile
}: {
  selectedProviderName: string;
  selectedModelId: string;
  intent: Awaited<ReturnType<typeof inferRequestIntent>>;
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>;
  rankedCandidates: Array<{ provider: LlmProvider; modelId: string; score: number }>;
  llmCandidates: Array<ReturnType<typeof buildCandidateMetadata>>;
  selectedSource: "llm-primary" | "deterministic-fallback";
  hardRouteRule: string;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  preferenceProfile: ReturnType<typeof buildRoutingPreferenceProfile>;
  overrideReason: string | null;
  summary: string;
  registryLookup?: Map<string, RegistryRoutingModel>;
  actorId: string | null;
  actorRoutingProfile?: ActorRoutingProfile;
}): SelectionExplainer {
  const scoredCandidates = rankedCandidates.map(({ provider, modelId, score }) => ({
    model: `${provider.name}:${modelId}`,
    provider: provider.name,
    score
  }));
  const selectedKey = `${selectedProviderName}:${selectedModelId}`;
  const selectedScore = scoredCandidates.find((candidate) => candidate.model === selectedKey)?.score ?? null;
  const selectedCandidateMetadata =
    llmCandidates.find((candidate) => candidate.providerName === selectedProviderName && candidate.modelId === selectedModelId) ?? null;
  const topCandidates = scoredCandidates
    .filter((candidate) => candidate.model !== selectedKey)
    .slice(0, 3)
    .map((candidate) => {
      const candidateMetadata =
        llmCandidates.find(
          (llmCandidate) => `${llmCandidate.providerName}:${llmCandidate.modelId}` === candidate.model
        ) ?? null;
      const candidateDelta = selectedScore === null ? null : Number((selectedScore - candidate.score).toFixed(2));
      const whyNotSelected =
        candidateDelta !== null && candidateDelta > 0
          ? `Strong option, but trailed the selected model by ${candidateDelta.toFixed(2)} routing points.`
          : "Valid option, but selected model aligned better with current intent and preferences.";
      return {
        model: candidate.model.split(":")[1] ?? candidate.model,
        provider: candidate.provider,
        score: candidate.score,
        why_not_selected: candidateMetadata?.score_breakdown?.excluded
          ? "Candidate was de-prioritized by routing constraints."
          : whyNotSelected
      };
    });
  const selectedBreakdown =
    createCandidateBreakdown(availableByProvider, intent, registryLookup, actorRoutingProfile).find(
      (candidate) => candidate.providerName === selectedProviderName && candidate.modelId === selectedModelId
    ) ?? null;
  const actorAdjustments = createCandidateBreakdown(availableByProvider, intent, registryLookup, actorRoutingProfile)
    .flatMap((candidate) => {
      const actorAdjustment = candidate.adjustments.find((adjustment) => adjustment.label === "actor_routing_bias");
      if (!actorAdjustment || actorAdjustment.delta === 0) {
        return [];
      }
      return [{
        model: candidate.modelId,
        provider: candidate.providerName,
        delta: actorAdjustment.delta
      }];
    })
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
    .slice(0, 5);
  const topFactors: NonNullable<SelectionExplainer["top_factors"]> =
    selectedBreakdown?.adjustments
      .filter((factor) => factor.delta !== 0)
      .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
      .slice(0, 5)
      .map((factor) => ({
        label: factor.label.replaceAll("_", " "),
        detail:
          factor.delta > 0
            ? "Improved selection confidence for this request."
            : "Tradeoff accepted to better match higher-priority constraints.",
        delta: factor.delta
      })) ?? [];

  if (selectedCandidateMetadata?.specialization_tags?.length) {
    topFactors.unshift({
      label: "specialization match",
      detail: `Matched tags: ${selectedCandidateMetadata.specialization_tags.slice(0, 2).join(", ")}.`,
      delta: null
    });
  }

  const compactFactors = topFactors.slice(0, 5);
  const preferenceSummary = preferenceProfile.quality_over_cost_for.includes(intent)
    ? "Quality favored over cost for this task type."
    : "Balanced speed, cost, and quality preferences.";
  const hardRuleApplied = hardRouteRule !== "none" ? hardRouteRule : null;
  const sourceSummary =
    selectedSource === "llm-primary"
      ? "Chosen by routing LLM after comparing valid candidates."
      : "Deterministic fallback used due to routing validation failure.";

  return {
    selected_model: selectedModelId,
    selected_provider: selectedProviderName,
    intent: {
      label: intent,
      confidence: null
    },
    summary: `${summary} ${sourceSummary}`,
    preference_profile_applied: preferenceSummary,
    top_factors: compactFactors,
    top_candidates: topCandidates,
    selected_source: selectedSource,
    top_candidate_score: selectedScore,
    hard_rule_applied: hardRuleApplied,
    fallback_used: fallbackUsed,
    fallback_reason: fallbackReason,
    override: {
      applied: Boolean(overrideReason),
      reason: overrideReason
    },
    actor_routing: actorRoutingProfile
      ? {
          actor_id: actorId,
          applied: true,
          summary: actorRoutingProfile.summary,
          adjustments: actorAdjustments
        }
      : null
  };
}

function pickDefaultModel(provider: LlmProvider, models: string[]): string {
  if (provider.name === "google") {
    return (
      models.find((model) => model === "gemini-3.1-pro") ??
      models.find((model) => model.includes("gemini-3.1-pro")) ??
      models[0] ??
      "gemini-3.1-pro"
    );
  }

  if (provider.name === "grok") {
    return models.find((model) => model.includes("grok-2-1212")) ?? models[0] ?? "grok-2-1212";
  }

  if (provider.name === "anthropic") {
    return (
      models.find((model) => model.includes("claude-4.5-sonnet")) ??
      models.find((model) => model.includes("claude")) ??
      models[0] ??
      "claude-4.5-sonnet"
    );
  }

  return models.find((model) => model.includes("gpt-5.2")) ?? models[0] ?? "gpt-5.2";
}

type Selection = { provider: LlmProvider; modelId: string; reasoning: string; routerModel: string; summary: string; overrideReason: string | null };

function buildFallbackChain({
  scoredCandidates,
  selectedProviderName,
  selectedModelId,
  availableByProvider,
  intent,
  registryLookup,
  actorRoutingProfile,
  diverseProviders
}: {
  scoredCandidates: Array<{ provider: LlmProvider; modelId: string; score: number }>;
  selectedProviderName: string;
  selectedModelId: string;
  diverseProviders?: boolean;
  availableByProvider: Array<{ provider: LlmProvider; models: string[] }>;
  intent: Awaited<ReturnType<typeof inferRequestIntent>>;
  registryLookup?: Map<string, RegistryRoutingModel>;
  actorRoutingProfile?: ActorRoutingProfile;
}): Array<{ provider: LlmProvider; modelId: string; score: number }> {
  const usedKeys = new Set<string>([`${selectedProviderName}:${selectedModelId}`]);
  const fallbackChain: Array<{ provider: LlmProvider; modelId: string; score: number }> = [];

  const providerSeen = new Set<string>([selectedProviderName]);
  const preferred = diverseProviders ? scoredCandidates.filter(candidate => {
    if (providerSeen.has(candidate.provider.name)) return false;
    providerSeen.add(candidate.provider.name); return true;
  }) : [];
  for (const candidate of [...preferred, ...scoredCandidates]) {
    const validated = validateRoutingDecision(
      { providerName: candidate.provider.name, modelId: candidate.modelId },
      availableByProvider,
      intent,
      { registryLookup, actorRoutingProfile }
    );
    const key = `${validated.provider.name}:${validated.modelId}`;

    if (usedKeys.has(key)) {
      continue;
    }

    usedKeys.add(key);
    fallbackChain.push({
      provider: validated.provider,
      modelId: validated.modelId,
      score: candidate.score
    });

    if (fallbackChain.length >= 5) {
      break;
    }
  }

  return fallbackChain;
}

export async function chooseProvider(
  prompt: string,
  context: string,
  providers: LlmProvider[],
  options?: {
    routingRequestParams?: Omit<import("@/lib/providers/types").ChatGenerateParams, "modelId"> | ((intent: ResolvedRoutingIntent) => Promise<Omit<import("@/lib/providers/types").ChatGenerateParams, "modelId">>);
    routing_mode?: import("@/lib/router/model-intent").RoutingMode;
    diverseFallbackProviders?: boolean;
    decisionCandidatesPerProvider?: number;
    decisionTimeoutMs?: number;
    hasImages?: boolean;
    hasVideoInput?: boolean;
    routingTraceEnabled?: boolean;
    routingRequestId?: string;
    resolvedIntent?: ResolvedRoutingIntent;
    requestIntent?: RequestIntent;
    modelRegistrySnapshot?: Map<LlmProvider["name"], RegistryRoutingModel[]>;
    actorId?: string;
    actorRoutingProfile?: ActorRoutingProfile;
    routingHints?: RoutingHint[];
    candidateAllowed?: (provider: LlmProvider["name"], modelId: string) => boolean;
    excludedCandidates?: Array<{ providerName: LlmProvider["name"]; modelId: string }>;
    rerouteContext?: RoutingRerouteContext | null;
    /** The user explicitly asked for this provider. Narrows answering candidates only; judges are unchanged. */
    requiredProvider?: LlmProvider["name"] | null;
  }
): Promise<RoutingDecision> {
  const routingStartedAt = performance.now();
  const neutral = getAccountingScope()?.kind === "standalone";
  const decisionContract = neutral ? standaloneRoutingDecisionContract() : null;
  const effortJudgments = decisionContract === "single-round-four-judge-v17";
  const evidenceFirstJudgments = effortJudgments || decisionContract === "single-round-four-judge-v16";
  const strictMessageJudgments = evidenceFirstJudgments || decisionContract === "single-round-four-judge-v15";
  const purposeTypedJudgments = strictMessageJudgments || decisionContract === "single-round-four-judge-v14";
  const strictChatJudgments = purposeTypedJudgments || decisionContract === "single-round-four-judge-v13";
  const availableEvidenceOnly = strictChatJudgments || decisionContract === "single-round-four-judge-v12";
  const scopedComparisons = availableEvidenceOnly || decisionContract === "single-round-four-judge-v11";
  const purposeScopedEvidence = scopedComparisons || decisionContract === "single-round-four-judge-v10";
  const comparisonRequired = purposeScopedEvidence || decisionContract === "single-round-four-judge-v9";
  const groundedJudgeBrief = comparisonRequired || decisionContract === "single-round-four-judge-v8";
  const typedConversationEvidence = groundedJudgeBrief || decisionContract === "single-round-four-judge-v7";
  const sourceGroundedConversation = typedConversationEvidence || decisionContract === "single-round-four-judge-v6";
  const reliableQualityRouting = sourceGroundedConversation || decisionContract === "single-round-four-judge-v5";
  const qualityAwareConversation = reliableQualityRouting || decisionContract === "single-round-four-judge-v3";
  const singleRoundDecision = qualityAwareConversation || decisionContract === "single-round-four-judge-v2";
  const consolidatedDecision = singleRoundDecision || decisionContract === "consolidated-four-judge-v1";
  let judgesStartedAt: number | null = null;
  let rankedCandidates: Array<{ provider: LlmProvider; modelId: string; score: number }> = [];
  let effortChoice: {providerName:string;modelId:string;effort:AnswerEffort} | undefined;
  let llmPrimaryUsed = false;
  let deterministicFallbackUsed = false;
  let fallbackReason: string | null = null;
  let llmSelectionJustification: string | null = null;
  let recoveryJudgeUsed=false;
  let llmSelectionComparisons: NonNullable<SelectionExplainer["top_candidates"]> = [];
  let llmCandidatesUsed: Array<ReturnType<typeof buildCandidateMetadata>> = [];
  let qualifiedAlternatives: NonNullable<RoutingDecision["qualifiedAlternatives"]> = [];
  const preferenceProfile = buildRoutingPreferenceProfile();

  const traceEnabled = isRoutingTraceEnabled(options?.routingTraceEnabled);
  const traceRequestId = options?.routingRequestId ?? crypto.randomUUID();
  const traceTimestamp = new Date().toISOString();
  const policyConfig = getPolicyConfig();
  let registrySnapshot = options?.modelRegistrySnapshot;

  if (!registrySnapshot) {
    try {
      // Existing scheduled maintenance owns discovery, factual verification and
      // ratings. A conversation reads the current admitted registry; it does not
      // repeat provider discovery and registry writes before every decision.
      if (!consolidatedDecision) await refreshModelRegistry(providers);
      registrySnapshot = await getRoutingRegistryByProvider(providers);
      console.info(`[ModelRegistry] requestId=${traceRequestId} snapshot_loaded=true`);
    } catch (error) {
      console.warn(`[ModelRegistry] requestId=${traceRequestId} snapshot_load_failed`, error);
    }
  }

  const registryLookup = registrySnapshot ? snapshotToLookup(registrySnapshot) : undefined;

  const modelEntries = await Promise.all(providers.map(async (provider) => {
    if (registrySnapshot?.has(provider.name)) {
      const eligibleModels = (registrySnapshot.get(provider.name) ?? [])
        .filter((record) => record.routing_eligibility !== "disabled" && record.routing_eligibility !== "manual_override_only")
        .map((record) => record.model_id)
        .filter((model) => options?.candidateAllowed?.(provider.name,model) !== false);
      const restrictedForTextOnly = (registrySnapshot.get(provider.name) ?? [])
        .filter((record) => record.routing_eligibility === "restricted")
        .map((record) => record.model_id);
      console.info(
        `[ModelRegistry] requestId=${traceRequestId} provider=${provider.name} eligible=${eligibleModels.length} restricted=${restrictedForTextOnly.length}`
      );
      return { provider, models: eligibleModels };
    }

    const fallbackModels = await provider.listModels();
    console.warn(`[ModelRegistry] requestId=${traceRequestId} provider=${provider.name} using_provider_fallback=true count=${fallbackModels.length}`);
    return { provider, models: fallbackModels.filter(model => options?.candidateAllowed?.(provider.name,model) !== false) };
  }));

  const controlPlaneDecisionProviders = selectControlPlaneDecisionModels(modelEntries, registryLookup, traceRequestId);
  // Preserve the four existing independent judge models. Other control-plane
  // workflows and Developer Orchestrator retain their existing pool.
  const grokJudgeEntry = modelEntries.find(({provider, models}) =>
    provider.name === "grok" && models.includes("grok-4.3") &&
    !isBlockedRoutingModel("grok", "grok-4.3") &&
    buildCandidateMetadata("grok", "grok-4.3", "general-text", {registryLookup}).supports_text);
  const routingJudgeDecisionProviders = grokJudgeEntry
    ? [...controlPlaneDecisionProviders, {provider: grokJudgeEntry.provider, modelId: "grok-4.3"}]
    : controlPlaneDecisionProviders;
  console.info(
    `[ControlPlane] decision_models=${controlPlaneDecisionProviders.map((entry) => `${entry.provider.name}:${entry.modelId}`).join(",") || "none"} context_length=${context.length}`
  );

  const upstreamResolvedIntent = options?.resolvedIntent ?? (options?.requestIntent
    ? { intent: options.requestIntent, preferredProvider: null, intentSource: "upstream" as const }
    : null);

  let requestClassification: Awaited<ReturnType<typeof inferRequestClassificationWithSource>>["classification"] | null = null;
  let classificationSource: "llm" | "router-fallback" | null = null;
  let intentAuthority: RoutingDecision["authority"] = upstreamResolvedIntent ? "override" : consolidatedDecision ? "fallback" : "llm";
  let intentResolutionReason = upstreamResolvedIntent ? "upstream-lock" : consolidatedDecision ? "no-valid-joint-understanding" : "chosen-by-llm";
  if (!upstreamResolvedIntent && !consolidatedDecision) {
    try {
      const classified = await inferRequestClassificationWithSource(
        prompt,
        {
          hasImages: Boolean(options?.hasImages),
          hasVideoInput: Boolean(options?.hasVideoInput)
        },
        {
          decisionProviders: controlPlaneDecisionProviders,
          registryLookup,
          hints: options?.routingHints,
          conversationContext: context,
          requestId: traceRequestId
        }
      );
      requestClassification = classified.classification;
      classificationSource = classified.source;
      if (classificationSource === "router-fallback") {
        intentAuthority = "heuristic";
        intentResolutionReason = requestClassification?.objectiveGuardReason
          ? "deterministic-objective-precedence"
          : "control-plane-unavailable-used-local-classifier";
      }
    } catch (error) {
      if (isTerminalAttemptError(error)) throw error;
      console.warn(`[Route Intent] classifier_failed requestId=${traceRequestId}`, error);
      intentAuthority = "fallback";
      intentResolutionReason = "llm-failed";
    }
  }
  const bestHint = [...(options?.routingHints ?? [])]
    .filter((hint) => Boolean(hint.hintIntent))
    .sort((a, b) => (b.hintConfidence ?? 0) - (a.hintConfidence ?? 0))[0];
  let resolvedIntent: ResolvedRoutingIntent = upstreamResolvedIntent ?? (requestClassification
    ? classificationSource === "llm"
      ? {
          intent: requestClassification.intent,
          preferredProvider: requestClassification.preferredProvider ?? null,
          intentSource: "llm",
          secondaryIntents: requestClassification.secondaryIntents ?? [],
          decisionEvidence: requestClassification.decisionEvidence,
          complexity: requestClassification.complexity ?? null,
          providerRefusalRisk: requestClassification.providerRefusalRisk ?? null,
          ...(requestClassification.responsePurpose ? { responsePurpose: requestClassification.responsePurpose } : {}),
          ...(requestClassification.projectRelation ? { projectRelation: requestClassification.projectRelation } : {}),
          ...(requestClassification.projectTransition ? { projectTransition: requestClassification.projectTransition } : {})
        }
      : {
          // Local classification is a deliberate router fallback, never an
          // LLM decision. Keep the same minimal contract as upstream intents.
          intent: requestClassification.intent,
          preferredProvider: requestClassification.preferredProvider ?? null,
          intentSource: "router-fallback",
          ...(requestClassification.objectiveGuardReason ? {
            objectiveGuardReason: requestClassification.objectiveGuardReason,
            secondaryIntents: requestClassification.secondaryIntents ?? [],
            complexity: requestClassification.complexity ?? null,
            providerRefusalRisk: requestClassification.providerRefusalRisk ?? null,
            ...(requestClassification.responsePurpose ? { responsePurpose: requestClassification.responsePurpose } : {}),
            ...(requestClassification.projectRelation ? { projectRelation: requestClassification.projectRelation } : {}),
            ...(requestClassification.projectTransition ? { projectTransition: requestClassification.projectTransition } : {})
          } : {})
        }
    : bestHint?.hintIntent
      ? {
          intent: bestHint.hintIntent,
          preferredProvider: null,
          intentSource: "heuristic"
        }
      : {
          intent: options?.hasImages || options?.hasVideoInput ? "vision-analysis" : "general-text",
          preferredProvider: null,
          intentSource: "fallback"
        });
  if (!upstreamResolvedIntent && !requestClassification && bestHint?.hintIntent) {
    intentAuthority = "heuristic";
    intentResolutionReason = "llm-failed-used-heuristic";
  }
  if (!consolidatedDecision) {
    console.info(
      `[Route Intent] caller_request_intent=${options?.requestIntent ?? options?.resolvedIntent?.intent ?? "none"} classifier_intent=${requestClassification?.intent ?? "skipped"} effective_intent=${resolvedIntent.intent} intent_source=${resolvedIntent.intentSource}`
    );
    console.info(`[Route Intent Resolved] ${JSON.stringify(resolvedIntent)}`);
  }
  let intent = resolvedIntent.intent;
  let preferredProvider = resolvedIntent.preferredProvider;
  // Current feedback may not yet be persisted when selection occurs.
  // Read from the authenticated request, never from the NEXT model's identity.
  // Best Answer receives only this optional context field; its selection is untouched.
  const currentTurnFeedback = neutral && options?.routingRequestId
    ? await deriveCurrentTurnFeedbackProvenance({message:prompt,qualityAware:qualityAwareConversation})
    : null;
  const actorRoutingProfile = neutral ? undefined : options?.actorRoutingProfile;

  let availableByProvider = modelEntries.map(({ provider, models }) => ({
    provider,
    models: (models.length || registrySnapshot?.has(provider.name) ? models : [pickDefaultModel(provider, [])]).filter(
      (modelId) => !isBlockedRoutingModel(provider.name, modelId),
    )
  }));

  const delegatedWebRetrievalForMarketing =
    !neutral && intent === "marketing-analysis" &&
    (resolvedIntent.secondaryIntents ?? []).includes("web-search");

  if (delegatedWebRetrievalForMarketing) {
    availableByProvider = availableByProvider.filter(
      ({ provider }) => provider.name !== "grok",
    );
    console.info(
      `[Routing Constraint] requestId=${traceRequestId} rule=marketing-analysis-delegates-web-retrieval excluded_provider=grok`,
    );
  }

  const excludedCandidateKeys = new Set(
    (options?.excludedCandidates ?? []).map(
      (candidate) => `${candidate.providerName}:${normalizeModelId(candidate.modelId)}`
    )
  );
  if (excludedCandidateKeys.size > 0) {
    availableByProvider = availableByProvider.map(({ provider, models }) => ({
      provider,
      models: models.filter(
        (modelId) => !excludedCandidateKeys.has(`${provider.name}:${normalizeModelId(modelId)}`)
      )
    }));
    console.info(
      `[Routing Exclusions] requestId=${traceRequestId} excluded=${Array.from(excludedCandidateKeys).join(",")}`
    );
  }

  const candidateCountBeforeFilter = availableByProvider.reduce((total, entry) => total + entry.models.length, 0);

  console.info(`[Route Policy] requestId=${traceRequestId} intent=${intent} hasVideoInput=${Boolean(options?.hasVideoInput)}`);
  let hardRouteRule = delegatedWebRetrievalForMarketing
    ? "marketing-analysis-delegates-web-retrieval"
    : "none";

  if (options?.hasVideoInput) {
    intentAuthority = "capability";
    intentResolutionReason = "forced-video-google";
    availableByProvider = availableByProvider.filter(({ provider }) => provider.name === "google");
    hardRouteRule = "video-input-google-only";
  }

  availableByProvider = consolidatedDecision
    ? filterConsolidatedCandidates(availableByProvider, upstreamResolvedIntent?.intent, {
        hasImages: Boolean(options?.hasImages), hasVideoInput: Boolean(options?.hasVideoInput), registryLookup,
        requiredCapabilities: upstreamResolvedIntent?.decisionEvidence?.required_capabilities,
      })
    : filterCandidatesForIntent(availableByProvider, intent, {
        hasVideoInput: Boolean(options?.hasVideoInput), registryLookup,
      });

  if (neutral && options?.hasImages) {
    availableByProvider = availableByProvider.map(entry => ({...entry, models: entry.models.filter(modelId =>
      buildCandidateMetadata(entry.provider.name, modelId, intent, {registryLookup}).supports_vision)}));
  }

  // Native web access is not enough: the exact Grok model must have a
  // reviewed token price and the one-turn server-search accounting policy.
  // This only constrains standalone paid chat; project-orchestrator routing
  // retains its separate authorization and accounting lifecycle.
  if (!consolidatedDecision && getAccountingScope()?.kind === "standalone" &&
      (intent === "web-search" || intent === "news-summary")) {
    availableByProvider = availableByProvider
      .map(entry => ({
        provider:entry.provider,
        models:entry.models.filter(modelId =>
          entry.provider.name === "grok" &&
          Boolean(getModelPrice("grok",modelId))),
      }))
      .filter(entry=>entry.models.length>0);
    console.info(`[Research Accounting] requestId=${traceRequestId} qualified_models=${availableByProvider.reduce((n,entry)=>n+entry.models.length,0)}`);
  }

  if (options?.requiredProvider) {
    const required = options.requiredProvider;
    const narrowed = availableByProvider.filter(entry => entry.provider.name === required && entry.models.length > 0);
    if (narrowed.length) {
      availableByProvider = narrowed;
      hardRouteRule = `explicit-user-provider-${required}`;
      console.info(`[Routing Constraint] requestId=${traceRequestId} rule=explicit-user-provider provider=${required} candidates=${narrowed.reduce((n, entry) => n + entry.models.length, 0)}`);
    } else {
      console.warn(`[Routing Constraint] requestId=${traceRequestId} rule=explicit-user-provider provider=${required} unavailable_for_request=true using_full_pool=true`);
    }
  }

  const eligibleCandidateCount = availableByProvider.reduce(
    (total, entry) => total + entry.models.length,
    0,
  );
  console.info(`[Capability Filter] requestId=${traceRequestId} candidates=${eligibleCandidateCount}`);
  logRoutingCandidatePool(traceRequestId, intent, availableByProvider);

  if (eligibleCandidateCount === 0) {
    const noCandidateError = new Error(
      `No eligible routing candidates for intent ${intent} after capability and exclusion filters.`,
    );
    noCandidateError.name = "NoEligibleRoutingCandidatesError";
    console.info(
      `[Routing Empty Pool] requestId=${traceRequestId} intent=${intent} returning_control_to_caller=true`,
    );
    throw noCandidateError;
  }

  rankedCandidates = neutral
    ? availableByProvider.flatMap(({provider, models}) => models.map(modelId => ({provider, modelId, score: 0})))
    : scoreModelsForIntent(availableByProvider, intent, { registryLookup, preferredProvider, actorRoutingProfile });
  const unbiasedTopCandidate = actorRoutingProfile
    ? scoreModelsForIntent(availableByProvider, intent, { registryLookup, preferredProvider })[0]
    : null;
  if (actorRoutingProfile) {
    console.info(
      `[Actor Routing Bias] actor_id=${options?.actorId ?? "unknown"} applied=true biased_top=${rankedCandidates[0]?.provider.name ?? "none"}:${rankedCandidates[0]?.modelId ?? "none"} unbiased_top=${unbiasedTopCandidate?.provider.name ?? "none"}:${unbiasedTopCandidate?.modelId ?? "none"} changed_winner=${Boolean(unbiasedTopCandidate && rankedCandidates[0] && (unbiasedTopCandidate.provider.name !== rankedCandidates[0].provider.name || unbiasedTopCandidate.modelId !== rankedCandidates[0].modelId))}`
    );
  }
  console.info(
    `[Router Candidate Hygiene] requestId=${traceRequestId} before=${candidateCountBeforeFilter} after=${rankedCandidates.length}`
  );

  const applyPolicyGuardrail = (selection: Selection): RoutingDecision => {
    const fallbackChain = singleRoundDecision
      ? qualifiedAlternatives.map(({provider, modelId, score}) => ({provider, modelId, score}))
      : buildFallbackChain({
      diverseProviders: options?.diverseFallbackProviders,
      scoredCandidates: rankedCandidates,
      selectedProviderName: selection.provider.name,
      selectedModelId: selection.modelId,
      availableByProvider,
      intent,
      registryLookup,
      actorRoutingProfile
    });

    if (!policyConfig.enabled) {
      return {
        provider: selection.provider,
        modelId: selection.modelId,
        authority: intentAuthority,
        intentResolutionReason,
        fallbackChain,
        reasoning: selection.reasoning,
        routerModel: selection.routerModel,
        resolvedIntent,
        explainer: buildSelectionExplainer({
          selectedProviderName: selection.provider.name,
          selectedModelId: selection.modelId,
          intent,
          availableByProvider,
          rankedCandidates,
          llmCandidates: llmCandidatesUsed,
          selectedSource: llmPrimaryUsed ? "llm-primary" : "deterministic-fallback",
          hardRouteRule,
          fallbackUsed: deterministicFallbackUsed,
          fallbackReason,
          preferenceProfile,
          overrideReason: selection.overrideReason,
          summary: selection.summary,
          registryLookup,
          actorId: options?.actorId ?? null,
          actorRoutingProfile
        })
      };
    }

    const evaluation = evaluatePolicyRouting({
      prompt,
      context,
      availableByProvider,
      traceId: traceRequestId,
      currentSelection: { providerName: selection.provider.name, modelId: selection.modelId },
      resolvedIntent: intent,
      registryLookup
    });

    logPolicyTrace(evaluation.trace);

    // Once the routing AI has produced a valid selection, deterministic policy
    // evaluation is advisory only. Deterministic policy may shape the fallback
    // path when the AI router fails, but it must not overrule a successful AI decision.
    if (llmPrimaryUsed) {
      if (evaluation.selected && !policyConfig.shadowMode) {
        console.info(
          `[Policy Guardrail] advisory_only reason=llm_primary_authority proposed=${evaluation.selected.provider.name}:${evaluation.selected.modelId}`
        );
      }
      return {
        provider: selection.provider,
        modelId: selection.modelId,
        authority: intentAuthority,
        intentResolutionReason,
        fallbackChain,
        reasoning: `${selection.reasoning} Policy evaluation was advisory because the LLM router succeeded.`,
        routerModel: selection.routerModel,
        resolvedIntent,
        explainer: buildSelectionExplainer({
          selectedProviderName: selection.provider.name,
          selectedModelId: selection.modelId,
          intent,
          availableByProvider,
          rankedCandidates,
          llmCandidates: llmCandidatesUsed,
          selectedSource: "llm-primary",
          hardRouteRule,
          fallbackUsed: deterministicFallbackUsed,
          fallbackReason,
          preferenceProfile,
          overrideReason: selection.overrideReason,
          summary: selection.summary,
          registryLookup,
          actorId: options?.actorId ?? null,
          actorRoutingProfile
        })
      };
    }

    if (!evaluation.selected || policyConfig.shadowMode) {
      return {
        provider: selection.provider,
        modelId: selection.modelId,
        authority: intentAuthority,
        intentResolutionReason,
        fallbackChain,
        reasoning: `${selection.reasoning} Policy guardrail did not enforce reroute.`,
        routerModel: selection.routerModel,
        resolvedIntent,
        explainer: buildSelectionExplainer({
          selectedProviderName: selection.provider.name,
          selectedModelId: selection.modelId,
          intent,
          availableByProvider,
          rankedCandidates,
          llmCandidates: llmCandidatesUsed,
          selectedSource: llmPrimaryUsed ? "llm-primary" : "deterministic-fallback",
          hardRouteRule,
          fallbackUsed: deterministicFallbackUsed,
          fallbackReason,
          preferenceProfile,
          overrideReason: selection.overrideReason,
          summary: selection.summary,
          registryLookup,
          actorId: options?.actorId ?? null,
          actorRoutingProfile
        })
      };
    }

    console.info(`[Policy Guardrail] enforced=${evaluation.selected.provider.name}:${evaluation.selected.modelId}`);
    return {
      provider: evaluation.selected.provider,
      modelId: evaluation.selected.modelId,
      authority: intentAuthority,
      intentResolutionReason,
      fallbackChain,
      reasoning: `${selection.reasoning} Policy guardrail enforced hard constraint selection.`,
      routerModel: selection.routerModel,
      resolvedIntent,
      explainer: buildSelectionExplainer({
        selectedProviderName: evaluation.selected.provider.name,
        selectedModelId: evaluation.selected.modelId,
        intent,
        availableByProvider,
        rankedCandidates,
        llmCandidates: llmCandidatesUsed,
        selectedSource: llmPrimaryUsed ? "llm-primary" : "deterministic-fallback",
        hardRouteRule,
        fallbackUsed: deterministicFallbackUsed,
        fallbackReason,
        preferenceProfile,
        overrideReason: `policy_guardrail:${evaluation.trace.selection_summary}`,
        summary: `${selection.summary} Policy guardrail enforced hard constraints.`,
        registryLookup,
        actorId: options?.actorId ?? null,
        actorRoutingProfile
      })
    };
  };

  const fallbackToDeterministic = (reason: string): Selection => {
    if (singleRoundDecision) {
      // No judgment or invalid selections cannot confer LLM qualification on
      // an inventory default. Recovery must use the original qualified pool.
      const error = new Error(`No qualified model selection is available from the four original judges (${reason}).`);
      error.name = "NoQualifiedRoutingDecisionError";
      throw error;
    }
    deterministicFallbackUsed = true;
    fallbackReason = reason;
    // Primary Best Value judges see neutral inventory scores. Only once their
    // result is unusable do we rank the already-filtered candidates by the
    // classified request intent. Never allow inventory order to pick fallback.
    // Best Answer and successful LLM selection retain their existing behavior.
    if (neutral && (options?.routing_mode ?? "best_value") === "best_value") {
      rankedCandidates = scoreModelsForIntent(availableByProvider, intent, {
        registryLookup, preferredProvider, actorRoutingProfile
      });
      if (!rankedCandidates.length) {
        throw new Error(`No compatible Best Value fallback for intent ${intent}.`);
      }
    }
    const topCandidate = rankedCandidates[0];
    const provider = topCandidate?.provider ?? availableByProvider[0]?.provider ?? providers[0];
    const modelId = topCandidate?.modelId ?? pickDefaultModel(provider, availableByProvider.find((entry) => entry.provider.name === provider.name)?.models ?? []);
    const validated = validateRoutingDecision({ providerName: provider.name, modelId }, availableByProvider, intent, {
      registryLookup,
      actorRoutingProfile
    });
    console.info(`[Routing Fallback] reason=${reason} selected=${validated.provider.name}:${validated.modelId}`);
    return {
      provider: validated.provider,
      modelId: validated.modelId,
      reasoning: `Deterministic fallback selected ${validated.provider.name}:${validated.modelId}. ${validated.reasoning}`,
      routerModel: validated.modelId,
      summary: "Deterministic fallback path.",
      overrideReason: validated.changed ? `validation_adjustment:${validated.reasoning}` : null
    };
  };

  let selected: Selection;

  if (neutral && !consolidatedDecision && (resolvedIntent.intentSource !== "llm" && resolvedIntent.intentSource !== "upstream"
      || !resolvedIntent.decisionEvidence?.classification_model)) {
    selected = fallbackToDeterministic("stage_one_understanding_unavailable");
  } else if (!rankedCandidates.length) {
    selected = fallbackToDeterministic("no_ranked_candidates");
  } else {
    llmCandidatesUsed = rankedCandidates.map((candidate) => {
      const metadata = buildCandidateMetadata(candidate.provider.name, candidate.modelId, intent, { registryLookup });
      if (neutral) return {...metadata, prior_score: 0};
      const breakdown = scoreModelCandidateWithBreakdown(candidate.provider.name, candidate.modelId, intent, {
        registryLookup,
        actorRoutingProfile
      });
      return {
        ...metadata,
        score_breakdown: {
          base_score: breakdown.baseScore,
          final_score: breakdown.finalScore,
          excluded: breakdown.excluded,
          exclusion_reason: breakdown.exclusionReason,
          adjustments: breakdown.adjustments
        }
      };
    });
    if (!neutral) llmCandidatesUsed = shortlistDecisionCandidates(llmCandidatesUsed, options?.decisionCandidatesPerProvider);
    console.info(`[LLM Router Preferences] ${JSON.stringify({ requestId: traceRequestId, intent, preferenceProfile })}`);
    console.info(
      `[LLM Router Candidates] ${JSON.stringify({ requestId: traceRequestId, count: llmCandidatesUsed.length, candidates: llmCandidatesUsed })}`
    );
    if (intent === "social-emotional") {
      const geminiCandidates = llmCandidatesUsed.filter((candidate) => candidate.providerName === "google");
      const geminiGeneralBonusesApplied = geminiCandidates.reduce(
        (total, candidate) =>
          total +
          (candidate.score_breakdown?.adjustments.filter((adjustment) => adjustment.label === "gemini_general_reasoning_bonus")
            .length ?? 0),
        0
      );
      console.info(
        `[Social Emotional Routing] ${JSON.stringify({
          requestId: traceRequestId,
          intent,
          preference: "quality_over_cost",
          gemini_general_reasoning_bonus_suppressed: geminiGeneralBonusesApplied === 0
        })}`
      );
      const speedFirstCandidate = rankedCandidates.find(
        (candidate) => /mini|haiku|flash/i.test(candidate.modelId)
      );
      const nuancedTopCandidate = rankedCandidates[0];
      if (
        speedFirstCandidate &&
        nuancedTopCandidate &&
        `${speedFirstCandidate.provider.name}:${speedFirstCandidate.modelId}` !==
          `${nuancedTopCandidate.provider.name}:${nuancedTopCandidate.modelId}`
      ) {
        console.info(
          `[Social Emotional Routing] requestId=${traceRequestId} nuance_model_outranked_speed_first winner=${nuancedTopCandidate.provider.name}:${nuancedTopCandidate.modelId} speed_first=${speedFirstCandidate.provider.name}:${speedFirstCandidate.modelId}`
        );
      }
    }

    // Never memoize a provisional classification into generation context.
    // Unit prices are already in the matrix; exact request pricing and financial
    // admission occur at the actual selected provider's unchanged boundary.
    const requestEvidence = neutral ? await resolveRoutingEvidence(llmCandidatesUsed, providers,
      consolidatedDecision ? undefined : typeof options?.routingRequestParams === "function"
        ? await options.routingRequestParams(resolvedIntent) : options?.routingRequestParams,
      consolidatedDecision ? undefined : intent, options?.routing_mode !== "best_answer", currentTurnFeedback,
      consolidatedDecision ? {mode: "consolidated", registryLookup} : undefined) : undefined;
    judgesStartedAt = performance.now();
    const llmRouting: LlmRoutingResult = await chooseRoutingWithLLM({
      consolidatedDecision,
      singleRoundDecision,
      qualityAwareConversation,
      reliableQualityRouting,
      sourceGroundedConversation,
      typedConversationEvidence, groundedJudgeBrief, comparisonRequired, purposeScopedEvidence, scopedComparisons, availableEvidenceOnly, strictChatJudgments, purposeTypedJudgments, strictMessageJudgments, evidenceFirstJudgments, effortJudgments,
      lockedUnderstanding: upstreamResolvedIntent,
      requestEvidence,
      currentTurnFeedback: options?.routing_mode === "best_answer" && !qualityAwareConversation ? undefined : currentTurnFeedback,
      routing_mode: options?.routing_mode,
      understanding: consolidatedDecision ? undefined : requestClassification ?? resolvedIntent,
      prompt,
      intent,
      secondaryIntents: resolvedIntent.secondaryIntents ?? [],
      complexity: resolvedIntent.complexity ?? null,
      providerRefusalRisk: resolvedIntent.providerRefusalRisk ?? null,
      conversationContext: context,
      rerouteContext: options?.rerouteContext ?? null,
      modalityFlags: {
        has_images: Boolean(options?.hasImages),
        has_video_input: Boolean(options?.hasVideoInput)
      },
      hardRouteContext: {
        hard_rule_applied: hardRouteRule !== "none",
        rule: hardRouteRule
      },
      preferenceProfile,
      candidates: llmCandidatesUsed,
      decisionProviders: routingJudgeDecisionProviders,
      timeoutMs: options?.decisionTimeoutMs,
      registryLookup
    });
    if(llmRouting.accepted) recoveryJudgeUsed=llmRouting.recoveryJudgeUsed===true;
    console.info(`[LLM Router] requestId=${traceRequestId} output_accepted=${llmRouting.accepted}`);

    if (singleRoundDecision && !llmRouting.accepted) {
      fallbackToDeterministic(`llm_router_rejected:${llmRouting.reason}`);
    }

    if (consolidatedDecision) {
      if (llmRouting.understanding) {
        requestClassification = llmRouting.understanding;
        resolvedIntent = {...llmRouting.understanding,
          intentSource: upstreamResolvedIntent?.intentSource ?? "llm"};
        intent = resolvedIntent.intent;
        preferredProvider = resolvedIntent.preferredProvider;
        if (!options?.hasVideoInput) intentAuthority = upstreamResolvedIntent ? "override" : "llm";
        intentResolutionReason = upstreamResolvedIntent ? "upstream-lock" : "consolidated-judge-decision";
      } else if (!upstreamResolvedIntent) {
        // All joint judgments failed understanding validation. Preserve the
        // existing local recovery rules without a fifth paid classification.
        const local = inferRequestClassificationFallback(prompt, {
          hasImages: Boolean(options?.hasImages), hasVideoInput: Boolean(options?.hasVideoInput),
        });
        const localIntent = local.intent === "general-text" && bestHint?.hintIntent ? bestHint.hintIntent : local.intent;
        resolvedIntent = {...local, intent: localIntent, intentSource: "router-fallback"};
        intent = resolvedIntent.intent;
        preferredProvider = resolvedIntent.preferredProvider;
        if (!options?.hasVideoInput) intentAuthority = localIntent === "general-text" ? "fallback" : "heuristic";
        intentResolutionReason = "joint-decision-unavailable-used-local-recovery";
      }
      // Validate the atomic winning understanding and every recovery candidate
      // against the same mandatory capability and accounting constraints.
      availableByProvider = filterConsolidatedCandidates(availableByProvider, intent, {
        hasImages: Boolean(options?.hasImages), hasVideoInput: Boolean(options?.hasVideoInput), registryLookup,
        requiredCapabilities: resolvedIntent.decisionEvidence?.required_capabilities,
      });
      if (!availableByProvider.some(entry => entry.models.length)) {
        const error = new Error("No eligible model satisfies the consolidated request capabilities.");
        error.name = "NoEligibleRoutingCandidatesError";
        throw error;
      }
      rankedCandidates = availableByProvider.flatMap(({provider,models}) =>
        models.map(modelId => ({provider,modelId,score:0})));
      console.info(`[Route Intent Resolved] ${JSON.stringify(resolvedIntent)}`);
    }

    if (!llmRouting.accepted) {
      selected = fallbackToDeterministic(`llm_router_rejected:${llmRouting.reason}`);
    } else {
      const providerLookup = new Map(availableByProvider.map(({ provider }) => [provider.name, provider]));
      const eligibleKeys = new Set(availableByProvider.flatMap(entry =>
        entry.models.map(model => entry.provider.name + ":" + model)));
      if (singleRoundDecision) {
        qualifiedAlternatives = (llmRouting.qualifiedAlternatives ?? []).flatMap(candidate => {
          const provider = providerLookup.get(candidate.providerName);
          return provider && eligibleKeys.has(`${candidate.providerName}:${candidate.modelId}`)
            ? [{provider, modelId: candidate.modelId, score: candidate.score,
                qualification: candidate.qualification, judges: candidate.judges}] : [];
        });
      }
      rankedCandidates = llmRouting.ranking
        .filter(candidate => eligibleKeys.has(candidate.providerName + ":" + candidate.modelId))
        .map((candidate) => {
          const provider = providerLookup.get(candidate.providerName);
          if (!provider) {
            return null;
          }
          return { provider, modelId: candidate.modelId, score: candidate.score };
        })
        .filter((candidate): candidate is { provider: LlmProvider; modelId: string; score: number } => Boolean(candidate));

      const selectedProvider = providerLookup.get(llmRouting.selected.providerName);
      if (!selectedProvider) {
        selected = fallbackToDeterministic("llm_router_provider_missing");
      } else {
        const validated = validateRoutingDecision(
          { providerName: llmRouting.selected.providerName, modelId: llmRouting.selected.modelId },
          availableByProvider,
          intent,
          { registryLookup, actorRoutingProfile }
        );
        if (validated.changed) {
          console.warn(`[Routing Validation] rejected_llm_selection=${llmRouting.selected.providerName}:${llmRouting.selected.modelId}`);
          selected = fallbackToDeterministic("llm_router_selection_invalid_after_validation");
        } else {
          llmPrimaryUsed = true;
          if (llmRouting.selected.effort) effortChoice = {...llmRouting.selected, effort:llmRouting.selected.effort};
          llmSelectionJustification = llmRouting.selectionJustification ?? null;
          llmSelectionComparisons = (llmRouting.selectionComparisons ?? []).map(item => ({
            provider: item.providerName,
            model: item.modelId,
            why_not_selected: item.whyNotSelected
          }));
          console.info(`[LLM Router] selected=${validated.provider.name}:${validated.modelId}`);
          selected = {
            provider: validated.provider,
            modelId: validated.modelId,
            reasoning: `LLM-primary routing selected ${validated.provider.name}:${validated.modelId} using ${llmRouting.decisionProviderName}:${llmRouting.decisionModelId} as the decision model.`,
            routerModel: `${llmRouting.decisionProviderName}:${llmRouting.decisionModelId}`,
            summary: "LLM-primary routing path.",
            overrideReason: null
          };
          const exploration = consolidatedDecision && conversationExplorationEnabled() ? chooseConversationExploration({
            requestId: traceRequestId, intent, responsePurpose: resolvedIntent.responsePurpose,
            secondaryIntents: resolvedIntent.secondaryIntents, hasImages: Boolean(options?.hasImages),
            hasVideoInput: Boolean(options?.hasVideoInput), selected: validated,
            available: availableByProvider, registryLookup,
          }) : null;
          const explored = exploration ? validateRoutingDecision(
            { providerName: exploration.provider.name, modelId: exploration.modelId },
            availableByProvider, intent, { registryLookup, actorRoutingProfile }) : null;
          if (exploration && explored && !explored.changed) {
            console.info("[RoutingExploration] selected", { requestId: traceRequestId,
              judges: `${validated.provider.name}:${validated.modelId}`, explored: `${explored.provider.name}:${explored.modelId}` });
            selected = { ...selected, provider: explored.provider, modelId: explored.modelId,
              reasoning: exploration.reason, summary: "Conversation exploration for an unrated verified model." };
            // If the explored model fails (e.g. provider at capacity), recover
            // with the judges' own pick before anything else.
            qualifiedAlternatives = [{ provider: validated.provider, modelId: validated.modelId, score: 1,
              qualification: `Judges' own pick, restored because exploration replaced it with ${explored.provider.name}:${explored.modelId}.`,
              judges: [`${llmRouting.decisionProviderName}:${llmRouting.decisionModelId}`] },
              ...qualifiedAlternatives.filter(item => !(item.provider.name === validated.provider.name && item.modelId === validated.modelId))];
          }
        }
      }
    }
  }

  logFullRanking(traceRequestId, intent, rankedCandidates);
  logRoutingDecision(
    intent,
    resolvedIntent.intentSource,
    availableByProvider,
    preferredProvider,
    selected.provider.name,
    selected.modelId,
    registryLookup,
    actorRoutingProfile
  );
  console.info(
    `[Routing Final] requestId=${traceRequestId} source=${llmPrimaryUsed ? "llm-primary" : "deterministic-fallback"} fallback_reason=${fallbackReason ?? "none"}`
  );

  if (traceEnabled) {
    logRoutingTrace(
      buildRoutingTrace({
        requestId: traceRequestId,
        timestamp: traceTimestamp,
        intent,
        intentSource: resolvedIntent.intentSource,
        prompt,
        preferredProvider,
        hasImages: Boolean(options?.hasImages),
        hasVideoInput: Boolean(options?.hasVideoInput),
        context,
        availableByProvider,
        selectedProviderName: selected.provider.name,
        selectedModelId: selected.modelId,
        overrideReason: selected.overrideReason,
        llmPrimaryUsed,
        deterministicFallbackUsed,
        llmPreferenceProfile: preferenceProfile,
        llmCandidates: llmCandidatesUsed,
        registryLookup,
        actorId: options?.actorId ?? null,
        actorRoutingProfile
      })
    );
  }

  const finalDecision = applyPolicyGuardrail(selected);
  if (effortChoice && finalDecision.provider.name === effortChoice.providerName && finalDecision.modelId === effortChoice.modelId) {
    finalDecision.answerEffort = effortChoice.effort;
    finalDecision.provider = withEffort(finalDecision.provider, finalDecision.modelId, effortChoice.effort);
  }
  if (singleRoundDecision) finalDecision.qualifiedAlternatives = qualifiedAlternatives;
  if (currentTurnFeedback) finalDecision.currentTurnFeedback = currentTurnFeedback;
  if (llmSelectionJustification && finalDecision.explainer) {
    finalDecision.explainer.selection_justification = llmSelectionJustification;
  }
  if (llmPrimaryUsed && getAccountingScope()?.kind === "standalone" &&
      finalDecision.explainer?.selected_source === "llm-primary") {
    // The LLM supplied these comparative reasons. Do not misrepresent legacy
    // intent heuristics, provider bonuses or zero scores as its evidence.
    finalDecision.explainer.top_candidates = llmSelectionComparisons;
    finalDecision.explainer.top_factors = [];
    finalDecision.explainer.top_candidate_score = null;
  }
  if (consolidatedDecision) console.info("[RoutingPipeline]", {
    requestId: traceRequestId, stage: singleRoundDecision ? "single-round" : "consolidated", separateClassifierCalls: 0,
    ...(singleRoundDecision ? {decisionRounds: recoveryJudgeUsed?2:1, qualifiedAlternatives: qualifiedAlternatives.length} : {}),
    preparationMs: Math.round(((judgesStartedAt ?? performance.now()) - routingStartedAt) * 1000) / 1000,
    decisionMs: judgesStartedAt === null ? 0 : Math.round((performance.now() - judgesStartedAt) * 1000) / 1000,
    totalMs: Math.round((performance.now() - routingStartedAt) * 1000) / 1000,
    source: llmPrimaryUsed ? "llm-primary" : "deterministic-fallback",
  });
  return finalDecision;
}
