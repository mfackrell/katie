import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../config/model-capability-evidence-20261130.json";
import { CAPABILITY_DIMENSIONS, capabilityRatingSources, ratingFromFraction,
  readCapabilityRatingSnapshot, refreshCapabilityRatingMetadata } from "../lib/models/capability-ratings";
import { buildRoutingRegistrySnapshot } from "../lib/models/registry";

const now = "2026-11-30T23:00:00.000Z";
const model = "gpt-6.2-astra";
const fresh = () => refreshCapabilityRatingMetadata("openai", model, {}, now);

test("fixed 1–10 normalization rejects unknown and invalid performance", () => {
  assert.equal(CAPABILITY_DIMENSIONS.length, 12);
  assert.equal(ratingFromFraction(0), 1);
  assert.equal(ratingFromFraction(1), 10);
  assert.equal(ratingFromFraction(0.5), 6);
  for (const value of [null, undefined, "0.5", NaN, Infinity, -0.1, 1.1]) {
    assert.equal(ratingFromFraction(value), undefined);
  }
});

test("reviewed benchmark cells retain exact source metrics and unknown traits stay unknown", () => {
  const metadata = fresh();
  const snapshot = readCapabilityRatingSnapshot("openai", model, metadata, now)!;
  assert.equal(snapshot.ratings.reasoning_depth?.value, 10);
  assert.equal(snapshot.ratings.factual_accuracy?.value, 8);
  assert.equal(snapshot.ratings.coding_debugging?.value, 7);
  assert.equal(snapshot.ratings.mathematical_analysis?.value, 9);
  for (const dimension of ["conversational_intelligence", "emotional_intelligence", "contextual_continuity",
    "creativity_humor", "instruction_following", "reliability", "response_speed", "cost_efficiency"] as const) {
    assert.equal(snapshot.ratings[dimension], undefined);
  }
  const evidence = metadata.capability_rating_evidence as {observations: Array<{id:string;raw_score:number}>;download_sha256:string};
  assert.equal(evidence.download_sha256, "efa2f07f1b81e6fd025c56974b13da551ece52bcbbab4dc879435460de5cc5ce");
  for (const rating of Object.values(snapshot.ratings)) {
    assert.equal(rating.confidence, "medium");
    assert.ok(rating.evidence_ids.every(id => evidence.observations.some(row => row.id === id)));
    assert.match(rating.observed_at, /^2026-/);
    assert.equal(rating.configuration, "max");
  }
  assert.match(capabilityRatingSources(snapshot)![snapshot.ratings.mathematical_analysis!.source_id].scope,
    /not ordinary financial analysis/);
});

test("provider, alias, version and fallback identity never borrow another model's ratings", () => {
  for (const [provider, id] of [["anthropic",model],["openai",model+"-invented"],
    ["anthropic","claude-fable-5-2-fallback"],["openai","gpt-5.5-pre-release"]]) {
    const metadata = refreshCapabilityRatingMetadata(provider,id,{},now);
    assert.deepEqual(readCapabilityRatingSnapshot(provider,id,metadata,now)?.ratings, {});
  }
  assert.equal(readCapabilityRatingSnapshot("openai",model+"-invented",fresh(),now), undefined);
  assert.equal(readCapabilityRatingSnapshot("google",model,fresh(),now), undefined);
});

test("registry refresh preserves benchmark observation date and full prior configurations", () => {
  const first = fresh();
  const before = readCapabilityRatingSnapshot("openai",model,first,now)!;
  const later = "2026-12-30T23:00:00.000Z";
  const refreshed = refreshCapabilityRatingMetadata("openai",model,{...first,unrelated_marker:"preserved"},later);
  const after = readCapabilityRatingSnapshot("openai",model,refreshed,later)!;
  assert.deepEqual(after.ratings,before.ratings);
  assert.equal(after.updated_at,later);
  assert.equal(refreshed.unrelated_marker,"preserved");
  assert.deepEqual(refreshed.capability_rating_evidence,first.capability_rating_evidence);
  const oldEvidence = {version:"reviewed-prior-version",observations:[{id:"prior-source"}]};
  const revised = refreshCapabilityRatingMetadata("openai",model,{},later,
    {capability_rating_evidence:oldEvidence,capability_rating_history:{older:{version:"older"}}});
  assert.deepEqual(revised.capability_rating_history,
    {older:{version:"older"},"reviewed-prior-version":oldEvidence});
});

test("stored grades, confidence, attribution and model-version tampering fail closed per cell", () => {
  for (const mutation of [
    {value:1},{confidence:"high"},{evidence_ids:["invented"]},{source_id:"invented"},
    {configuration:"none"},{observed_at:now},{benchmark_model_version:"other-model"}
  ]) {
    const metadata = fresh();
    const raw = metadata.capability_ratings as {ratings:{factual_accuracy:Record<string,unknown>}};
    raw.ratings.factual_accuracy = {...raw.ratings.factual_accuracy,...mutation};
    const safe = readCapabilityRatingSnapshot("openai",model,metadata,now)!;
    assert.equal(safe.ratings.factual_accuracy,undefined);
    assert.equal(safe.ratings.coding_debugging?.value,7);
  }
});

test("missing, malformed, future or incompatible snapshots stay unknown", () => {
  for (const change of [{version:"future"},{evidence_version:"unreviewed"},{updated_at:"invalid"},
    {updated_at:"2027-01-01T00:00:00Z"},{ratings:[]},{ratings:null}]) {
    const metadata = fresh();
    metadata.capability_ratings = {...metadata.capability_ratings as object,...change};
    assert.equal(readCapabilityRatingSnapshot("openai",model,metadata,now),undefined);
  }
  assert.equal(readCapabilityRatingSnapshot("openai",model,{},now),undefined);
  assert.deepEqual(readCapabilityRatingSnapshot("openai",model,
    refreshCapabilityRatingMetadata("openai",model,{},"2025-01-01T00:00:00Z"),now)?.ratings,{});
});

test("all seed grades are traceable, bounded and exclude fallback and pre-release aliases", () => {
  assert.equal(manifest.evidence.length,281);
  for (const record of manifest.evidence) {
    assert.equal(record.value,ratingFromFraction(record.raw_score));
    assert.ok(Number.isInteger(record.value) && record.value>=1 && record.value<=10);
    assert.doesNotMatch(record.model_id,/fallback|pre-release|customtools/);
    assert.equal(record.id,"epoch:"+record.row_id);
    assert.ok(record.source_id in manifest.sources);
    assert.ok(record.csv_file.endsWith(".csv"));
    if (record.source_id === "gpqa-diamond-v1.0.6") assert.ok(record.observed_at >= "2026-02-20");
    if (record.source_id === "simpleqa-verified-20260827") assert.ok(record.observed_at >= "2026-08-27");
  }
});

test("routing projection preserves eligibility and facts without exposing raw registry provenance", () => {
  const source_metadata = {...fresh(),context_window_tokens:1_050_000,max_output_tokens:128_000,
    supported_endpoints:["responses"],structured_output_documented:true,tool_calling_documented:true,
    private_unrelated_field:"must not leave registry"};
  const row = {provider_name:"openai",model_id:model,routing_eligibility:"restricted",source_metadata,
    capability_status:"heuristic",pricing_status:"missing",capability_verified_at:null,pricing_verified_at:null,
    supports_text:true,reasoning_tier:"high"} as unknown as Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  const snapshot = buildRoutingRegistrySnapshot([{name:"openai"}],[row],now).get("openai")![0];
  assert.equal(snapshot.routing_eligibility,"restricted");
  assert.equal(snapshot.pricing_status,"missing");
  assert.equal(snapshot.capability_status,"heuristic");
  assert.equal(snapshot.capability_ratings?.ratings.factual_accuracy?.value,8);
  assert.equal(snapshot.context_window_tokens,1_050_000);
  assert.deepEqual(snapshot.supported_endpoints,["responses"]);
  assert.equal("source_metadata" in snapshot,false);
  assert.doesNotMatch(JSON.stringify(snapshot),/must not leave registry|download_sha256|raw_score/);
  const unavailable = buildRoutingRegistrySnapshot([{name:"openai"}],[{...row,routing_eligibility:"disabled"}],now).get("openai")![0];
  assert.equal(unavailable.routing_eligibility,"disabled");
});
