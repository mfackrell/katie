import test from "node:test";
import assert from "node:assert/strict";
import { createStandaloneLedger } from "../lib/standalone-accounting/ledger";
import { runWithStandaloneAccounting } from "../lib/standalone-accounting/context";
import { PRICING_SOURCE, MAX_PRICE_AGE_MS } from "../lib/standalone-accounting/pricing-intake";
import { type ModelPrice, type PricingSnapshot } from "../lib/standalone-accounting/pricing";
import { loadRoutingPricingSnapshot, retainRoutingPricingMetadata, storeRoutingPricing, readRoutingPricing } from "../lib/models/routing-pricing";

const now = "2026-12-04T16:00:00Z", retrievedAt = "2026-12-04T15:00:30Z";
const price: ModelPrice = { provider: "openai", model: "o3-2025-04-16", inputNanoUsd: "2000", outputNanoUsd: "8000",
  cachedInputNanoUsd: "500", maxContextTokens: 200000, maxOutputTokens: 100000, source: PRICING_SOURCE,
  tiers: [{ aboveInputTokens: 150000, inputNanoUsd: "3000", outputNanoUsd: "9000", cachedInputNanoUsd: "750" }] };
// This is a synthetic fixture, never a published tariff or production evidence.
const snapshot: PricingSnapshot = { version: "synthetic-catalog", currency: "USD", unit: "microUSD", rateUnit: "nanoUSD/token",
  scope: "first-party-global-standard", sources: [PRICING_SOURCE], models: [price] };
const batch = { snapshot, retrievedAt };
const project = (metadata: Record<string, unknown>, at = now, model = price.model) => readRoutingPricing("openai", model, metadata, at);

test("maintained exact prices reach routing without misrepresenting catalog provenance", () => {
  const metadata = storeRoutingPricing("openai", price.model, { other: "keep" }, batch);
  const result = project(metadata)!;
  assert.equal(metadata.other, "keep"); assert.equal(result.status, "available");
  assert.deepEqual(result.price, price); assert.equal(result.source_kind, "third_party_catalog");
  assert.equal(result.confidence, "medium"); assert.equal(result.source_verified_at, undefined);
  assert.equal(result.retrieved_at, retrievedAt); assert.equal(result.catalog_version, "synthetic-catalog");
  result.price!.tiers![0].inputNanoUsd = "999";
  assert.equal(project(metadata)!.price!.tiers![0].inputNanoUsd, "3000");
  assert.equal(project(metadata, now, "o3")!.status, "invalid", "no family/alias borrowing");
});

test("missing, duplicate, invalid and stale rates remain unknown instead of zero or re-dated", () => {
  assert.equal(project({}), undefined);
  const absent = storeRoutingPricing("openai", "missing", {}, batch);
  assert.equal(project(absent, now, "missing")!.status, "missing");
  assert.equal(project(absent, now, "missing")!.price, undefined);
  for (const models of [[price, price], [{ ...price, inputNanoUsd: "-1" }], [{ ...price, maxContextTokens: 0 }],
    [{ ...price, imageOutputNanoUsd: "60000", imageOutputTokensPerImage: -0.5 }]]) {
    const metadata = storeRoutingPricing("openai", price.model, {}, { ...batch, snapshot: { ...snapshot, models } });
    assert.equal(project(metadata)!.status, "missing"); assert.equal(project(metadata)!.price, undefined);
  }
  const metadata = storeRoutingPricing("openai", price.model, {}, batch);
  const later = new Date(Date.parse(retrievedAt) + MAX_PRICE_AGE_MS + 1).toISOString();
  const stale = project(metadata, later)!;
  assert.equal(stale.status, "stale"); assert.equal(stale.price, undefined); assert.equal(stale.retrieved_at, retrievedAt);
  assert.equal(project(metadata, "2026-12-04T14:00:00Z")!.status, "invalid");
  const tampered = structuredClone(metadata) as { routing_pricing: { price: ModelPrice } };
  tampered.routing_pricing.price.outputNanoUsd = "1";
  assert.equal(project(tampered)!.status, "invalid");
  assert.deepEqual(retainRoutingPricingMetadata({ current: true }, metadata), { current: true, routing_pricing: metadata.routing_pricing });
});

test("background projection makes one read and cannot run inside a conversation", async () => {
  let calls = 0;
  const ledger = createStandaloneLedger({ rpc: async <T>(name: string) => {
    calls++; assert.equal(name, "standalone_load_pricing"); return { data: batch as T, error: null };
  } });
  assert.deepEqual(await loadRoutingPricingSnapshot(now, ledger), batch); assert.equal(calls, 1);
  await assert.rejects(runWithStandaloneAccounting({ userId: "owner", actorId: "actor", chatId: "chat", requestId: "request" },
    () => loadRoutingPricingSnapshot(now, ledger)), /outside conversational/);
  assert.equal(calls, 1);
  assert.equal(await loadRoutingPricingSnapshot("2026-12-06T00:00:00Z", ledger), undefined);
  const invalid = createStandaloneLedger({ rpc: async <T>() => ({ data: { ...batch, snapshot: { ...snapshot, rateUnit: "USD/token" } } as T, error: null }) });
  assert.equal(await loadRoutingPricingSnapshot(now, invalid), undefined);
});
