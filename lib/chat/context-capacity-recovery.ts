import type { ActorRoutingProfile } from "@/lib/types/chat";
import type { LlmProvider, FileReference, ChatGenerateParams } from "@/lib/providers/types";
import type { RoutingHint, RoutingMode } from "@/lib/router/model-intent";
import { chooseProvider, type ResolvedRoutingIntent, type RoutingDecision } from "@/lib/router/master-router";
import { filterHealthyProviders } from "@/lib/router/provider-error";
import { getAttachmentSupportForProvider } from "@/lib/chat/video-routing";
import { isReviewedCrossProviderContextCandidate } from "@/lib/standalone-accounting/context-upgrade";
import type { PricingSnapshot } from "@/lib/standalone-accounting/pricing";
import { filterConsolidatedCandidates } from "@/lib/router/model-intent";
import { getRoutingRegistryByProvider, snapshotToLookup, lookupRegistryModel } from "@/lib/models/registry";

type Candidate = { providerName: LlmProvider["name"]; modelId: string };

/** Reuse the original judges' ordered qualifications. This performs factual
 * eligibility checks only; it never invokes a model or invents a new choice. */
export async function chooseOriginalQualifiedAlternative(input: {
  alternatives: NonNullable<RoutingDecision["qualifiedAlternatives"]>;
  attempted: Candidate[];
  failedProviderNames: ReadonlySet<LlmProvider["name"]>;
  attachments: FileReference[];
  hasImages: boolean;
  hasVideoInput: boolean;
  resolvedIntent: ResolvedRoutingIntent;
  capacity?: { pricing: PricingSnapshot; inputTokens: number; outputAllowance: number };
}): Promise<NonNullable<RoutingDecision["qualifiedAlternatives"]>[number] | null> {
  const key = (provider: string, model: string) => `${provider}:${model.trim().toLowerCase()}`;
  const attempted = new Set(input.attempted.map(candidate => key(candidate.providerName, candidate.modelId)));
  const remaining = input.alternatives.filter(candidate => candidate.qualification.trim() && candidate.judges.length > 0 &&
    !attempted.has(key(candidate.provider.name, candidate.modelId)) && !input.failedProviderNames.has(candidate.provider.name));
  if (!remaining.length) return null;
  const providers = [...new Map(remaining.map(candidate => [candidate.provider.name, candidate.provider])).values()];
  const registry = snapshotToLookup(await getRoutingRegistryByProvider(providers));
  for (const candidate of remaining) {
    const metadata = lookupRegistryModel(registry, candidate.provider.name, candidate.modelId);
    if (!metadata || ["disabled", "manual_override_only"].includes(metadata.routing_eligibility) ||
        !getAttachmentSupportForProvider(candidate.provider.name, input.attachments).supported) continue;
    const permitted = filterConsolidatedCandidates([{ provider: candidate.provider, models: [candidate.modelId] }],
      input.resolvedIntent.intent, { registryLookup: registry, hasImages: input.hasImages, hasVideoInput: input.hasVideoInput,
        requiredCapabilities: input.resolvedIntent.decisionEvidence?.required_capabilities });
    if (!permitted.length) continue;
    if (input.capacity && !isReviewedCrossProviderContextCandidate({ provider: candidate.provider.name,
      model: candidate.modelId, ...input.capacity })) continue;
    return candidate;
  }
  return null;
}

/** Invoked only after the existing same-provider context upgrade fails.
 * This cannot authorize spending; the selected model still passes the normal
 * full-request accounting gate before provider generation. */
export async function chooseCrossProviderContextRecovery(input: {
  message: string;
  conversationContext: string;
  providers: LlmProvider[];
  failedProviderNames: ReadonlySet<LlmProvider["name"]>;
  previousAttempts: Candidate[];
  otherExcluded: Candidate[];
  pricing: PricingSnapshot;
  inputTokens: number;
  outputAllowance: number;
  attachments: FileReference[];
  resolvedIntent: ResolvedRoutingIntent;
  routingMode?: RoutingMode;
  routingRequestParams: (intent: ResolvedRoutingIntent) => Promise<Omit<ChatGenerateParams, "modelId">>;
  routingRequestId: string;
  actorId: string;
  actorRoutingProfile?: ActorRoutingProfile;
  routingHints: RoutingHint[];
  routingTraceEnabled?: boolean;
}): Promise<RoutingDecision | null> {
  const excludedCandidates = [...input.previousAttempts, ...input.otherExcluded];
  const excludedKeys = new Set(excludedCandidates.map(item =>
    `${item.providerName}:${item.modelId.trim().toLowerCase()}`));
  const candidateAllowed = (providerName: LlmProvider["name"], modelId: string) =>
    !excludedKeys.has(`${providerName}:${modelId.trim().toLowerCase()}`) &&
    getAttachmentSupportForProvider(providerName, input.attachments).supported &&
    isReviewedCrossProviderContextCandidate({
      provider: providerName, model: modelId, pricing: input.pricing,
      inputTokens: input.inputTokens, outputAllowance: input.outputAllowance,
    });
  const availableProviders = filterHealthyProviders(input.providers, new Set(input.failedProviderNames));
  // If no reviewed, priceable model can carry the unchanged request, do
  // not spend an LLM control-plane call or silently pick a weaker model.
  if (!availableProviders.some(provider =>
    input.pricing.models.some(price => price.provider === provider.name &&
      candidateAllowed(provider.name, price.model)))) return null;

  const decision = await chooseProvider(
    input.message,
    [
      input.conversationContext,
      `Pre-dispatch context admission failed. Full unchanged input and output allowance require at least ${input.inputTokens + input.outputAllowance} reviewed context tokens.`,
    ].join("\n"),
    availableProviders,
    {
      hasImages: false,
      hasVideoInput: false,
      actorId: input.actorId,
      actorRoutingProfile: input.actorRoutingProfile,
      routingHints: input.routingHints,
      routing_mode: input.routingMode,
      routingRequestParams: input.routingRequestParams,
      routingTraceEnabled: input.routingTraceEnabled,
      routingRequestId: input.routingRequestId,
      resolvedIntent: {...input.resolvedIntent, intentSource: "upstream"},
      excludedCandidates,
      candidateAllowed,
      rerouteContext: {
        reason: "provider-error",
        failed_candidates: excludedCandidates.map(item => ({
          provider: item.providerName, model: item.modelId,
        })),
      },
    },
  );
  // An LLM decision is mandatory for cross-provider recovery. The deterministic
  // router fallback cannot silently change the requested response model.
  return decision.explainer?.selected_source === "llm-primary" &&
    candidateAllowed(decision.provider.name, decision.modelId) ? decision : null;
}
