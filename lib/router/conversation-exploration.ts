import { createHash } from "node:crypto";
import { lookupRegistryModel, type RegistryRoutingModel } from "@/lib/models/registry";
import { officialModelSpec } from "@/lib/models/provider-evidence";
import type { LlmProvider } from "@/lib/providers/types";

/**
 * Conversation exploration. Conversation picks must cite measured
 * conversation ratings, and ratings only come from grading a model's real
 * replies, so a model that never answers can never be rated. On a small,
 * deterministic share of ordinary conversation turns, hand the turn to a
 * first-party-verified model that has no conversation ratings yet and costs
 * no more than the judges' pick. Once a model is graded it competes normally.
 */
export const EXPLORATION_ONE_IN = 10;
const CONVERSATION_DIMENSIONS = ["conversational_intelligence", "emotional_intelligence",
  "contextual_continuity", "instruction_following", "creativity_humor"] as const;
const EXPLORED_INTENTS = new Set(["social-emotional", "general-text"]);

export type ExplorationInput = {
  requestId: string;
  intent: string;
  responsePurpose?: string | null;
  secondaryIntents?: readonly string[];
  hasImages: boolean;
  hasVideoInput: boolean;
  selected: { provider: LlmProvider; modelId: string };
  available: Array<{ provider: LlmProvider; models: string[] }>;
  registryLookup?: Map<string, RegistryRoutingModel>;
};
export type ExplorationChoice = { provider: LlmProvider; modelId: string; reason: string };

const bucket = (seed: string) => parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16);

/** Off unless CONVERSATION_EXPLORATION_ENABLED=true (paused 2026-12-22 after
 * a few easy-banter grades let an explored model take over the owner's chat). */
export function conversationExplorationEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CONVERSATION_EXPLORATION_ENABLED === "true";
}

export function hasConversationRatings(entry: RegistryRoutingModel | undefined): boolean {
  const scoped = entry?.capability_ratings?.scoped_ratings ?? {};
  return CONVERSATION_DIMENSIONS.some(dimension => scoped[dimension] !== undefined);
}

export function chooseConversationExploration(input: ExplorationInput): ExplorationChoice | null {
  if (!EXPLORED_INTENTS.has(input.intent) || input.responsePurpose !== "conversation") return null;
  if (input.hasImages || input.hasVideoInput || (input.secondaryIntents ?? []).length > 0) return null;
  if (bucket(`explore:${input.requestId}`) % EXPLORATION_ONE_IN !== 0) return null;
  const chosen = lookupRegistryModel(input.registryLookup, input.selected.provider.name, input.selected.modelId);
  const ceilingIn = Number(chosen?.pricing_input_per_1m), ceilingOut = Number(chosen?.pricing_output_per_1m);
  if (!Number.isFinite(ceilingIn) || !Number.isFinite(ceilingOut) || ceilingIn <= 0 || ceilingOut <= 0) return null;
  const candidates = input.available.flatMap(({ provider, models }) => models.map(modelId => ({ provider, modelId })))
    .filter(({ provider, modelId }) => {
      if (provider.name === input.selected.provider.name && modelId === input.selected.modelId) return false;
      if (!officialModelSpec(provider.name, modelId)) return false;
      const entry = lookupRegistryModel(input.registryLookup, provider.name, modelId);
      const priceIn = Number(entry?.pricing_input_per_1m), priceOut = Number(entry?.pricing_output_per_1m);
      return entry?.routing_eligibility === "verified" && entry.supports_text !== false &&
        !hasConversationRatings(entry) && Number.isFinite(priceIn) && Number.isFinite(priceOut) &&
        priceIn > 0 && priceOut > 0 && priceIn <= ceilingIn && priceOut <= ceilingOut;
    })
    .sort((a, b) => `${a.provider.name}:${a.modelId}`.localeCompare(`${b.provider.name}:${b.modelId}`));
  if (!candidates.length) return null;
  const pick = candidates[bucket(`pick:${input.requestId}`) % candidates.length];
  return { ...pick, reason: `Conversation exploration: ${pick.provider.name}:${pick.modelId} has no conversation ratings yet ` +
    `and costs no more than the judges' pick ${input.selected.provider.name}:${input.selected.modelId}; ` +
    `its reply will be graded so it can compete on measured ratings.` };
}
