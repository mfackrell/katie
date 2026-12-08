import { createHash } from "node:crypto";
import { getAccountingScope } from "@/lib/standalone-accounting/context";
import { canonicalJson } from "@/lib/standalone-accounting/estimate";
import { createStandaloneLedger } from "@/lib/standalone-accounting/ledger";
import { PRICING_SOURCE, MAX_PRICE_AGE_MS } from "@/lib/standalone-accounting/pricing-intake";
import { PRICING_SNAPSHOT, type ModelPrice, type PricingSnapshot } from "@/lib/standalone-accounting/pricing";

type Metadata = Record<string, unknown>;
const VERSION = "routing-pricing-v1";
const object = (value: unknown): Metadata => value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const stamp = (value: unknown) => typeof value === "string" ? Date.parse(value) : NaN;
const rate = (value: unknown) => typeof value === "string" && /^(0|[1-9]\d{0,17})$/.test(value);
const positive = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const optionalRates = ["cachedInputNanoUsd", "cacheWrite5mNanoUsd", "cacheWriteNanoUsd", "cacheWrite12hNanoUsd", "imageOutputNanoUsd"] as const;

export type RoutingPricingBatch = { snapshot: PricingSnapshot; retrievedAt: string };
export type RoutingPricingEvidence = {
  status: "available" | "missing" | "stale" | "invalid";
  catalog_version?: string;
  retrieved_at?: string;
  source_kind?: "third_party_catalog" | "reviewed_provider_schedule" | "unknown";
  source_verified_at?: string;
  confidence?: "medium" | "low";
  price?: ModelPrice;
};

function validPrice(value: unknown, provider: string, model: string): value is ModelPrice {
  const row = object(value);
  if (row.provider !== provider || row.model !== model || !rate(row.inputNanoUsd) || !rate(row.outputNanoUsd) ||
      !positive(row.maxContextTokens) || !positive(row.maxOutputTokens) || typeof row.source !== "string" ||
      row.imageOutputTokensPerImage !== undefined && !positive(row.imageOutputTokensPerImage) ||
      optionalRates.some(key => row[key] !== undefined && !rate(row[key]))) return false;
  try { const url = new URL(row.source); if (url.protocol !== "https:" || url.username || url.password) return false; }
  catch { return false; }
  if (row.tiers !== undefined) {
    if (!Array.isArray(row.tiers) || row.tiers.length > 20) return false;
    let previous = 0;
    for (const value of row.tiers) {
      const tier = object(value);
      if (!positive(tier.aboveInputTokens) || Number(tier.aboveInputTokens) <= previous ||
          !rate(tier.inputNanoUsd) || !rate(tier.outputNanoUsd) ||
          tier.inclusive !== undefined && typeof tier.inclusive !== "boolean" ||
          optionalRates.some(key => tier[key] !== undefined && !rate(tier[key]))) return false;
      previous = Number(tier.aboveInputTokens);
    }
  }
  return true;
}

/** One read of the already-maintained catalog in existing background refresh.
 * This never changes accounting prices, authorizations, eligibility or budgets. */
export async function loadRoutingPricingSnapshot(nowIso: string, ledger?: Pick<ReturnType<typeof createStandaloneLedger>, "loadPricing">): Promise<RoutingPricingBatch | undefined> {
  if (getAccountingScope()) throw new Error("Routing price maintenance must run outside conversational accounting");
  const saved = await (ledger ?? createStandaloneLedger()).loadPricing(null);
  const now = stamp(nowIso), retrieved = stamp(saved?.retrievedAt);
  if (!saved || !Number.isFinite(now) || !Number.isFinite(retrieved) || retrieved > now || now - retrieved > MAX_PRICE_AGE_MS ||
      saved.snapshot.currency !== "USD" || saved.snapshot.rateUnit !== "nanoUSD/token" || saved.snapshot.unit !== "microUSD" ||
      typeof saved.snapshot.version !== "string" || !saved.snapshot.version || !Array.isArray(saved.snapshot.models)) return undefined;
  return { snapshot: structuredClone(saved.snapshot), retrievedAt: saved.retrievedAt };
}

export function retainRoutingPricingMetadata(metadata: Metadata, prior?: Metadata): Metadata {
  return prior && Object.hasOwn(prior, "routing_pricing") ? { ...metadata, routing_pricing: prior.routing_pricing } : metadata;
}

export function storeRoutingPricing(provider: string, model: string, metadata: Metadata, batch: RoutingPricingBatch): Metadata {
  const matches = batch.snapshot.models.filter(row => row.provider === provider && row.model === model);
  const price = matches.length === 1 && validPrice(matches[0], provider, model) ? matches[0] : undefined;
  const sourceKind = price?.source === PRICING_SOURCE ? "third_party_catalog" : price &&
    PRICING_SNAPSHOT.models.some(row => row.provider === provider && row.model === model && canonicalJson(row) === canonicalJson(price))
      ? "reviewed_provider_schedule" : "unknown";
  const body = {
    version: VERSION, provider, model, catalog_version: batch.snapshot.version, retrieved_at: batch.retrievedAt,
    status: price ? "available" : "missing", source_kind: sourceKind,
    confidence: sourceKind === "unknown" ? "low" : "medium",
    // A fresh catalog read does not freshly verify an older provider schedule.
    ...(sourceKind === "reviewed_provider_schedule" ? { source_verified_at: PRICING_SNAPSHOT.verifiedAt } : {}),
    ...(price ? { price: structuredClone(price) } : {}),
  };
  return { ...metadata, routing_pricing: { ...body, sha256: sha(body) } };
}

/** Pure request-time projection of the registry row. No reads or refresh calls.
 * Exact model identity is mandatory; dated snapshots cannot borrow alias prices. */
export function readRoutingPricing(provider: string, model: string, metadata: Metadata, nowIso: string): RoutingPricingEvidence | undefined {
  if (!Object.hasOwn(metadata, "routing_pricing")) return undefined;
  const { sha256, ...stored } = object(metadata.routing_pricing);
  if (stored.version !== VERSION || stored.provider !== provider || stored.model !== model || sha(stored) !== sha256 ||
      !["available", "missing"].includes(String(stored.status)) || typeof stored.catalog_version !== "string" ||
      !["third_party_catalog", "reviewed_provider_schedule", "unknown"].includes(String(stored.source_kind)) ||
      !["medium", "low"].includes(String(stored.confidence))) return { status: "invalid" };
  const now = stamp(nowIso), retrieved = stamp(stored.retrieved_at);
  const provenance = {
    catalog_version: stored.catalog_version, retrieved_at: String(stored.retrieved_at),
    source_kind: stored.source_kind as RoutingPricingEvidence["source_kind"],
    confidence: stored.confidence as RoutingPricingEvidence["confidence"],
    ...(typeof stored.source_verified_at === "string" ? { source_verified_at: stored.source_verified_at } : {}),
  };
  if (!Number.isFinite(now) || !Number.isFinite(retrieved) || retrieved > now) return { ...provenance, status: "invalid" };
  if (now - retrieved > MAX_PRICE_AGE_MS) return { ...provenance, status: "stale" };
  if (stored.status === "missing") return { ...provenance, status: "missing" };
  if (!validPrice(stored.price, provider, model)) return { ...provenance, status: "invalid" };
  return { ...provenance, status: "available", price: structuredClone(stored.price) };
}
