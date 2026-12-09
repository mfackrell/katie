import benchmarkManifest from "@/config/model-capability-evidence-20261130.json";

/** One stable order for the registry and compact routing matrix. Absence means
 * unmeasured, never zero, an average score, or evidence of poor performance. */
export const CAPABILITY_DIMENSIONS = [
  "conversational_intelligence", "emotional_intelligence", "contextual_continuity",
  "reasoning_depth", "factual_accuracy", "creativity_humor", "coding_debugging",
  "mathematical_analysis", "instruction_following", "reliability", "response_speed",
  "cost_efficiency"
] as const;
export type CapabilityDimension = typeof CAPABILITY_DIMENSIONS[number];
export type RatingConfidence = "high" | "medium" | "low";
export type CapabilityRating = {
  value: number;
  confidence: RatingConfidence;
  evidence_ids: string[];
  source_id: string;
  configuration: string;
  observed_at: string;
  benchmark_model_version: string;
};
export type CapabilityRatingSource = {
  dimension: CapabilityDimension;
  metric: string;
  url: string;
  method: string;
  scope: string;
  confidence: RatingConfidence;
  configuration_caveat: string;
};
export type CapabilityRatingSnapshot = {
  version: "capability-ratings-v1";
  evidence_version: string;
  provider: string;
  model_id: string;
  updated_at: string;
  ratings: Partial<Record<CapabilityDimension, CapabilityRating>>;
  /** Separately labeled task outcomes. Never replace public benchmark cells. */
  scoped_ratings?: Partial<Record<CapabilityDimension, CapabilityRating>>;
};
type BenchmarkEvidence = {
  id: string;
  provider: string;
  model_id: string;
  dimension: CapabilityDimension;
  source_id: string;
  raw_score: number;
  value: number;
  observed_at: string;
  configuration: string;
  benchmark_model_version: string;
  row_id: string;
  csv_file: string;
  standard_error?: number;
};

/** Native bounded benchmark percentages use the same fixed scale for every
 * model. Do not rescale against today's candidate pool or invent missing values. */
export function ratingFromFraction(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? Math.round(1 + 9 * value) : undefined;
}

const canonicalModel = (id: string) => id.trim().replace(/^models\//i, "").toLowerCase();
const keyFor = (provider: string, modelId: string) => `${provider}:${canonicalModel(modelId)}`;
const sources = benchmarkManifest.sources as Record<string, CapabilityRatingSource>;
const evidenceByModel = new Map<string, BenchmarkEvidence[]>();
const ratingsByModel = new Map<string, Partial<Record<CapabilityDimension, CapabilityRating>>>();

// Compile the reviewed immutable snapshot once at module initialization, not in
// a conversational request. Registry refresh merely persists the same evidence.
for (const raw of benchmarkManifest.evidence) {
  const item = raw as BenchmarkEvidence;
  const source = sources[item.source_id];
  if (!CAPABILITY_DIMENSIONS.includes(item.dimension) || !source ||
      source.dimension !== item.dimension || ratingFromFraction(item.raw_score) !== item.value ||
      !Number.isFinite(Date.parse(item.observed_at))) {
    throw new Error("Invalid reviewed model capability evidence");
  }
  const key = keyFor(item.provider, item.model_id);
  const history = evidenceByModel.get(key) ?? [];
  history.push(item);
  evidenceByModel.set(key, history);
}
for (const [key, evidence] of evidenceByModel) {
  const ratings: Partial<Record<CapabilityDimension, CapabilityRating>> = {};
  // Latest observation, never best score. Tie-breaking is deterministic and
  // unrelated to model/provider preference. Other configurations remain auditable.
  const ordered = [...evidence].sort((a,b) =>
    Date.parse(b.observed_at) - Date.parse(a.observed_at) || a.id.localeCompare(b.id));
  for (const item of ordered) {
    if (ratings[item.dimension]) continue;
    ratings[item.dimension] = {
      value: item.value, confidence: sources[item.source_id].confidence,
      evidence_ids: [item.id], source_id: item.source_id,
      configuration: item.configuration, observed_at: item.observed_at,
      benchmark_model_version: item.benchmark_model_version
    };
  }
  ratingsByModel.set(key, ratings);
}

/** Called by the existing background registry refresh only. Provider documents
 * prove factual capabilities; they do not generate subjective numerical grades. */
export function refreshCapabilityRatingMetadata(
  provider: string, modelId: string, metadata: Record<string, unknown>, nowIso: string,
  priorMetadata: Record<string, unknown> = metadata
): Record<string, unknown> {
  if (!Number.isFinite(Date.parse(nowIso))) throw new Error("Invalid capability rating refresh time");
  const key = keyFor(provider, modelId);
  const evidence = (evidenceByModel.get(key) ?? []).filter(item => Date.parse(item.observed_at) <= Date.parse(nowIso));
  const current = ratingsByModel.get(key) ?? {};
  const ratings = Object.fromEntries(Object.entries(current)
    .filter(([, rating]) => Date.parse(rating.observed_at) <= Date.parse(nowIso)));
  const snapshot: CapabilityRatingSnapshot = {
    version: "capability-ratings-v1", evidence_version: benchmarkManifest.version,
    provider, model_id: canonicalModel(modelId), updated_at: nowIso, ratings: structuredClone(ratings)
  };
  const previous = priorMetadata.capability_rating_evidence;
  const history = priorMetadata.capability_rating_history;
  const priorVersion = previous && typeof previous === "object" && !Array.isArray(previous)
    && "version" in previous && typeof previous.version === "string" ? previous.version : undefined;
  const retainedHistory = {
    ...(history && typeof history === "object" && !Array.isArray(history) ? history : {}),
    ...(priorVersion && priorVersion !== benchmarkManifest.version ? {[priorVersion]: previous} : {})
  };
  return {
    ...metadata,
    capability_ratings: snapshot,
    ...(Object.keys(retainedHistory).length ? {capability_rating_history: retainedHistory} : {}),
    capability_rating_evidence: {
      version: benchmarkManifest.version,
      download_url: benchmarkManifest.download_url,
      download_sha256: benchmarkManifest.download_sha256,
      retrieved_at: benchmarkManifest.retrieved_at,
      attribution: benchmarkManifest.attribution,
      license: benchmarkManifest.license,
      selection_rule: benchmarkManifest.selection_rule,
      sources: Object.fromEntries([...new Set(evidence.map(item => item.source_id))]
        .map(id => [id, sources[id]])),
      observations: structuredClone(evidence)
    }
  };
}

/** Ordinary discovery/recovery retains evidence verbatim. It does not measure,
 * update, timestamp or erase the last maintenance-produced matrix. */
export function retainCapabilityRatingMetadata(
  metadata: Record<string, unknown>, priorMetadata: Record<string, unknown> | undefined
): Record<string, unknown> {
  const retained = Object.fromEntries(["capability_ratings", "capability_rating_evidence",
    "capability_rating_history", "capability_rating_outcomes", "capability_rating_outcome_history",
    "capability_learning", "capability_learning_last_error_at", "capability_reviewed_assessments", "capability_evaluation_evidence", "capability_evaluation_last_error_at"].flatMap(key =>
      priorMetadata && key in priorMetadata ? [[key,structuredClone(priorMetadata[key])]] : []));
  return {...metadata,...retained};
}

/** Read-only projection of already-persisted ratings. Stored values must still
 * match reviewed exact-model source records; a JSON label is not provenance.
 * Full raw evidence and URLs stay in the registry, outside the routing prompt. */
export function readCapabilityRatingSnapshot(
  provider: string, modelId: string, metadata: Record<string, unknown>, nowIso: string
): CapabilityRatingSnapshot | undefined {
  const raw = metadata.capability_ratings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const snapshot = raw as CapabilityRatingSnapshot;
  const stamp = Date.parse(snapshot.updated_at);
  const now = Date.parse(nowIso);
  if (snapshot.version !== "capability-ratings-v1" || snapshot.evidence_version !== benchmarkManifest.version ||
      snapshot.provider !== provider || snapshot.model_id !== canonicalModel(modelId) ||
      !Number.isFinite(stamp) || !Number.isFinite(now) || stamp > now ||
      !snapshot.ratings || typeof snapshot.ratings !== "object" || Array.isArray(snapshot.ratings)) return undefined;
  const expected = ratingsByModel.get(keyFor(provider, modelId)) ?? {};
  const ratings: Partial<Record<CapabilityDimension, CapabilityRating>> = {};
  for (const dimension of CAPABILITY_DIMENSIONS) {
    const given = snapshot.ratings[dimension], reviewed = expected[dimension];
    if (!given || !reviewed || Date.parse(reviewed.observed_at) > stamp) continue;
    if (given.value !== reviewed.value || given.confidence !== reviewed.confidence ||
        given.source_id !== reviewed.source_id || given.configuration !== reviewed.configuration ||
        given.observed_at !== reviewed.observed_at || given.benchmark_model_version !== reviewed.benchmark_model_version ||
        !Array.isArray(given.evidence_ids) || given.evidence_ids.length !== reviewed.evidence_ids.length ||
        given.evidence_ids.some((id, i) => id !== reviewed.evidence_ids[i])) continue;
    ratings[dimension] = {...reviewed, evidence_ids: [...reviewed.evidence_ids]};
  }
  return {
    version: snapshot.version, evidence_version: snapshot.evidence_version,
    provider, model_id: canonicalModel(modelId), updated_at: snapshot.updated_at, ratings
  };
}

export function capabilityRatingSources(snapshot: CapabilityRatingSnapshot | undefined): Record<string, CapabilityRatingSource> | undefined {
  if (!snapshot) return undefined;
  return Object.fromEntries([...new Set(Object.values(snapshot.ratings).map(rating => rating.source_id))]
    .map(id => [id, {...sources[id]}]));
}
