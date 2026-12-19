import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { officialModelSpec, parseOfficialModelEvidence, fetchOfficialModelEvidence } from "../lib/models/provider-evidence";
import { buildRegistryDiagnostic, buildRoutingRegistrySnapshot, computeRoutingEligibility, retainOfficialModelEvidence } from "../lib/models/registry";

const openaiDoc = [
  "# GPT-6.2 Astra",
  "Model ID: " + "\x60gpt-6.2-astra\x60",
  "## Model details",
  "- Input modalities: text, image",
  "- Output modalities: text",
  "- 1,050,000 context window",
  "- 128,000 max output tokens",
  "- Reasoning token support",
  "## Pricing",
  "### Text tokens",
  "| Metric | Price | Unit |",
  "| --- | ---: | --- |",
  "| Input | $8 | 1M tokens |",
  "| Output | $40 | 1M tokens |",
  "- For requests with more than 272K input tokens, rates increase.",
  "## Endpoints",
  "| Endpoint | Route | Support |",
  "| Responses | " + "\x60v1/responses\x60" + " | Supported |",
  "| Chat Completions | " + "\x60v1/chat/completions\x60" + " | Supported |",
  "## Supported features",
  "- structured_outputs",
  "- function_calling",
  "- web_search",
  "## Unsupported features",
  "- fine_tuning"
].join("\n");

const anthropicDoc = [
  "# Claude Opus 5.5",
  "Model ID: " + "\x60claude-opus-5-5\x60",
  "Context window: 1M tokens · Max output: 128K tokens · Input pricing: $4 / MTok · Output pricing: $20 / MTok",
  "## Specifications",
  "### Model IDs",
  "| Platform | Model ID |",
  "| Claude API | " + "\x60claude-opus-5-5\x60" + " |",
  "### Pricing",
  "| Feature | Value |",
  "| Input | $4 / MTok |",
  "| Output | $20 / MTok |",
  "### Capabilities",
  "| Feature | Value |",
  "| [Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking) | Adaptive (always on) |",
  "| Input → output | Text and images → text |",
  "### Availability"
].join("\n");

function syntheticRecord(nowIso: string) {
  return {
    provider_name: "openai",
    model_id: "gpt-6.2-astra",
    normalized_model_id: "gpt-6.2-astra",
    discovered_at: nowIso,
    last_seen_at: nowIso,
    is_active: true,
    discovery_status: "discovered",
    pricing_status: "estimated",
    capability_status: "heuristic",
    routing_eligibility: "restricted",
    confidence_score: 0.65,
    confidence_tier: "medium",
    source_metadata: { capability_source: "heuristic", pricing_source: "pricing_catalog" },
    pricing_input_per_1m: 8,
    pricing_output_per_1m: 40,
    supports_text: true,
    supports_vision: false,
    supports_web_search: false,
    supports_image_generation: false,
    supports_video: false,
    reasoning_tier: "medium",
    speed_tier: "medium",
    cost_tier: "high",
    capability_verified_at: null,
    pricing_verified_at: null,
    verification_updated_at: nowIso,
    failure_reason: null,
    last_exception_at: null
  } as Parameters<typeof retainOfficialModelEvidence>[0];
}

// Exact factual blocks fetched 2026-11-29T15:29:37.111Z from the URL in the spec.
// Its deprecated status is intentional; shutdown is scheduled for 2027-04-01:
// https://developers.openai.com/api/docs/deprecations
const codexDoc = readFileSync("tests/fixtures/model-docs/gpt-5.3-codex-20261129.md", "utf8");
function codexRecord(nowIso: string) {
  return {
    ...syntheticRecord(nowIso), model_id: "gpt-5.3-codex", normalized_model_id: "gpt-5.3-codex",
    pricing_input_per_1m: 1.75, pricing_output_per_1m: 14
  };
}

test("current deprecated Codex documentation verifies published base rates without claiming account availability", async () => {
  const spec = officialModelSpec("openai", "gpt-5.3-codex");
  assert.ok(spec);
  assert.equal(spec.documentUrl, "https://developers.openai.com/api/docs/models/gpt-5.3-codex.md");
  assert.match(codexDoc, /^Status: Deprecated$/m);
  assert.equal(officialModelSpec("openai", "gpt-5.3-codex-invented"), null);
  let requests = 0;
  const published = await fetchOfficialModelEvidence(spec, spec.modelId, async (url, options) => {
    requests += 1;
    assert.equal(url, spec.documentUrl);
    assert.equal(options?.method, undefined);
    assert.equal(options?.redirect, "error");
    assert.deepEqual(options?.headers, { Accept: "text/markdown" });
    return new Response(codexDoc, { status: 200 });
  });
  assert.equal(requests, 1);
  assert.ok(published);
  assert.equal(published.documentedModelId, "gpt-5.3-codex");
  assert.equal(published.inputPer1m, 1.75);
  assert.equal(published.outputPer1m, 14);
  assert.equal(published.pricingMatchesApprovedSchedule, true);
  assert.equal(published.pricingTier, "standard_base_per_1m");
  assert.deepEqual(published.supportedEndpoints, ["responses"]);
  assert.equal(published.contextWindowTokens, 400_000);
  assert.equal(published.maxOutputTokens, 128_000);
  const now = "2026-11-29T15:29:37.111Z";
  const verified = retainOfficialModelEvidence(codexRecord(now), undefined, published, now);
  assert.equal(verified.model_id, "gpt-5.3-codex");
  assert.equal(verified.pricing_status, "verified");
  assert.equal(verified.pricing_verified_at, now);
  assert.equal(verified.capability_status, "verified");
  assert.equal(verified.source_metadata.pricing_verification_source, spec.documentUrl);
  assert.equal(verified.source_metadata.price_verified_scope, "published_base_standard_rates_only");
  assert.equal(verified.source_metadata.inference_account_verified, false);
  type Stored = Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  const unavailable = { ...verified, is_active: false, routing_eligibility: "disabled" } as unknown as Stored;
  const routing = buildRoutingRegistrySnapshot([{ name: "openai" }], [unavailable], now).get("openai")!;
  assert.equal(routing[0].routing_eligibility, "disabled", "documentation cannot override an unavailable model");
});

test("Codex missing, malformed, wrong-model or changed-price documentation cannot verify pricing", () => {
  const spec = officialModelSpec("openai", "gpt-5.3-codex")!;
  const now = "2026-11-29T15:29:37.111Z";
  for (const source of [
    "",
    codexDoc.replace("Model ID: `gpt-5.3-codex`", "Model ID: `gpt-6-sol`"),
    codexDoc.replace("| Input | $1.75 | 1M tokens |", ""),
    codexDoc.replace("| Output | $14 | 1M tokens |", ""),
    codexDoc.replace("| Input | $1.75 |", "| Input | TBD |"),
    codexDoc.replace("| Output | $14 |", "| Output | $NaN |")
  ]) {
    const parsed = parseOfficialModelEvidence(spec, source);
    assert.equal(parsed, null);
    const row = retainOfficialModelEvidence(codexRecord(now), undefined, parsed, now);
    assert.equal(row.pricing_status, "estimated");
    assert.equal(row.pricing_verified_at, null);
    assert.equal(row.routing_eligibility, "restricted");
  }
  const changed = parseOfficialModelEvidence(spec, codexDoc.replace("| Output | $14 |", "| Output | $15 |"));
  assert.ok(changed);
  assert.equal(changed.pricingMatchesApprovedSchedule, false);
  const row = retainOfficialModelEvidence(codexRecord(now), undefined, changed, now);
  assert.equal(row.pricing_status, "estimated");
  assert.equal(row.pricing_verified_at, null);
  assert.equal(row.source_metadata.pricing_revalidation_status, "published_rates_changed_requires_review");
});

test("Codex documentation refresh failure cannot manufacture a fresh verification timestamp", async () => {
  const spec = officialModelSpec("openai", "gpt-5.3-codex")!;
  const original = "2026-11-29T15:29:37.111Z";
  const published = parseOfficialModelEvidence(spec, codexDoc)!;
  const verified = retainOfficialModelEvidence(codexRecord(original), undefined, published, original);
  const missing = await fetchOfficialModelEvidence(spec, spec.modelId, async () => new Response(null, { status: 404 }));
  assert.equal(missing, null);
  const later = "2026-11-29T16:29:37.111Z";
  const retained = retainOfficialModelEvidence(codexRecord(later), verified, missing, later);
  assert.equal(retained.pricing_verified_at, original);
  const expiredAt = "2026-11-30T15:29:37.111Z";
  const expired = retainOfficialModelEvidence(codexRecord(expiredAt), verified, missing, expiredAt);
  assert.equal(expired.pricing_status, "estimated");
  assert.equal(expired.pricing_verified_at, null);
  assert.equal(expired.routing_eligibility, "restricted");
});

test("official OpenAI documentation independently validates exact ID, two base rates, modalities and real endpoint", () => {
  const spec = officialModelSpec("openai", "gpt-6.2-astra");
  assert.ok(spec);
  const evidence = parseOfficialModelEvidence(spec, openaiDoc);
  assert.ok(evidence);
  assert.equal(evidence.documentedModelId, "gpt-6.2-astra");
  assert.deepEqual(evidence.supportedEndpoints, ["responses", "chat_completions"]);
  assert.equal(evidence.pricingMatchesApprovedSchedule, true);
  assert.equal(evidence.contextWindowTokens, 1050000);
  assert.equal(evidence.maxOutputTokens, 128000);
  assert.equal(evidence.hasVariableLongContextRates, true);
  assert.equal(evidence.supportsWebSearch, true);
  assert.equal(parseOfficialModelEvidence(spec, openaiDoc.replace("gpt-6.2-astra", "other-model")), null);
  assert.equal(parseOfficialModelEvidence(spec, openaiDoc.replace("Supported |\n| Chat", "Not supported |\n| Chat")), null);
  assert.equal(parseOfficialModelEvidence(spec, openaiDoc.replace("- Input modalities: text, image", "- Input modalities: audio")), null);
});

test("a published price change never erases verified capabilities or claims new prices were preapproved", () => {
  const spec = officialModelSpec("openai", "gpt-6.2-astra")!;
  const changed = parseOfficialModelEvidence(spec, openaiDoc.replace("| Input | $8 |", "| Input | $9 |"))!;
  assert.equal(changed.pricingMatchesApprovedSchedule, false);
  const now = "2026-11-18T22:00:00.000Z";
  const row = retainOfficialModelEvidence(syntheticRecord(now), undefined, changed, now);
  assert.equal(row.capability_status, "verified");
  assert.equal(row.pricing_status, "estimated");
  assert.equal(row.routing_eligibility, "restricted");
  assert.equal(row.source_metadata.pricing_revalidation_status, "published_rates_changed_requires_review");
  assert.equal(computeRoutingEligibility({capability_status:"verified",pricing_status:"estimated",confidence_score:0.95}), "restricted");
});

test("Anthropic first-party documentation qualifies specific Opus and Sonnet, not invented Fable claims", () => {
  const spec = officialModelSpec("anthropic", "claude-opus-5-5")!;
  const evidence = parseOfficialModelEvidence(spec, anthropicDoc);
  assert.ok(evidence);
  assert.deepEqual(evidence.supportedEndpoints, ["messages"]);
  assert.equal(evidence.pricingMatchesApprovedSchedule, true);
  assert.equal(evidence.reasoningTier, "high");
  assert.equal(parseOfficialModelEvidence(spec, anthropicDoc.replace("Claude API |", "Other API |")), null);
  assert.equal(parseOfficialModelEvidence(officialModelSpec("anthropic", "claude-sonnet-5-5")!, anthropicDoc), null);
  assert.equal(officialModelSpec("anthropic", "claude-fable-5-2")?.modelId, "claude-fable-5-2");
  assert.equal(parseOfficialModelEvidence(officialModelSpec("anthropic", "claude-fable-5-2")!, anthropicDoc), null);
});

test("official source checks use public unauthenticated GET; no model inference or provider credentials", async () => {
  const spec = officialModelSpec("openai", "gpt-6.2-astra")!;
  const calls: Array<{url:string;options: RequestInit}> = [];
  const evidence = await fetchOfficialModelEvidence(spec, spec.modelId, async (url,options) => {
    calls.push({url: String(url),options: options!});
    return new Response(openaiDoc, {status: 200, headers: {"content-type":"text/markdown"}});
  });
  assert.ok(evidence);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, spec.documentUrl);
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(calls[0].options.method, undefined);
  assert.equal(JSON.stringify(calls[0].options).includes("Authorization"), false);
});

test("prior verified evidence survives a missing documentation response but expires from strict eligibility", () => {
  const spec = officialModelSpec("openai", "gpt-6.2-astra")!;
  const now = "2026-11-18T22:00:00.000Z";
  const evidence = parseOfficialModelEvidence(spec, openaiDoc)!;
  const fresh = retainOfficialModelEvidence(syntheticRecord(now), undefined, evidence, now);
  assert.equal(fresh.capability_status, "verified");
  assert.equal(fresh.pricing_status, "verified");
  assert.equal(fresh.routing_eligibility, "verified");
  assert.equal(fresh.capability_verified_at, now);
  assert.equal(fresh.source_metadata.inference_account_verified, false);

  const next = "2026-11-18T22:20:00.000Z";
  const retained = retainOfficialModelEvidence(syntheticRecord(next), fresh, null, next);
  assert.equal(retained.routing_eligibility, "verified");
  assert.equal(retained.capability_verified_at, now);
  assert.equal(retained.pricing_verified_at, now);

  const staleTime = "2026-11-20T22:00:00.000Z";
  const stale = retainOfficialModelEvidence(syntheticRecord(staleTime), fresh, null, staleTime);
  assert.equal(stale.capability_status, "verified");
  assert.equal(stale.routing_eligibility, "restricted");
  assert.equal(stale.pricing_status, "estimated");
  assert.equal(stale.capability_verified_at, now);
  assert.equal(stale.source_metadata.capability_evidence_current, false);
  assert.equal(stale.source_metadata.previous_pricing_verified_at, now);
});

test("a definitive, unsupported model does not become verified from a different model's page", () => {
  assert.equal(officialModelSpec("grok","made-up-model"), null);
  const spec = officialModelSpec("openai","gpt-5.5-pro-2026-04-23")!;
  assert.equal(spec.modelId,"gpt-5.5-pro");
  assert.equal(parseOfficialModelEvidence(spec,openaiDoc,"gpt-5.5-pro-2026-04-23"),null);
});

test("PostgREST numeric-string verified rates survive an ordinary documentation refresh", () => {
  const verifiedAt = "2026-11-18T19:00:00.000Z";
  const now = "2026-11-18T20:00:00.000Z";
  const evidence = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const trusted = retainOfficialModelEvidence(syntheticRecord(verifiedAt), undefined, evidence, verifiedAt);
  const prior = {
    ...trusted, pricing_input_per_1m: "8", pricing_output_per_1m: "40"
  } as unknown as Parameters<typeof retainOfficialModelEvidence>[1];
  const row = retainOfficialModelEvidence(syntheticRecord(now), prior, null, now);
  assert.equal(row.pricing_status, "verified");
  assert.equal(row.pricing_input_per_1m, 8);
  assert.equal(row.pricing_output_per_1m, 40);
  assert.equal(row.routing_eligibility, "verified");
  assert.equal(row.pricing_verified_at, verifiedAt);
  assert.equal(row.capability_verified_at, verifiedAt);
});

test("retained numeric rates require the exact previously documented and approved base-rate provenance", () => {
  const now = "2026-11-18T20:00:00.000Z";
  const evidence = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const trusted = retainOfficialModelEvidence(syntheticRecord(now), undefined, evidence, now);

  for (const [input, output] of [["8", "40"], ["8.00", "40.0"], [8, 40]] as const) {
    const prior = {
      ...trusted, pricing_input_per_1m: input, pricing_output_per_1m: output
    } as unknown as Parameters<typeof retainOfficialModelEvidence>[1];
    const row = retainOfficialModelEvidence(syntheticRecord(now), prior, null, now);
    assert.equal(row.pricing_status, "verified", String(input));
    assert.equal(row.pricing_input_per_1m, 8);
    assert.equal(row.pricing_output_per_1m, 40);
    assert.equal(row.routing_eligibility, "verified");
    assert.equal(row.pricing_verified_at, now);
  }

  const corruptPriorRecords = [
    { ...trusted, pricing_input_per_1m: "0.10", pricing_output_per_1m: "40" },
    { ...trusted, pricing_input_per_1m: "8", pricing_output_per_1m: "41" },
    { ...trusted, pricing_input_per_1m: "9", pricing_output_per_1m: "40" },
    { ...trusted, source_metadata: { ...trusted.source_metadata, published_base_input_per_1m: 0.1 } },
    { ...trusted, pricing_input_per_1m: "0.10", source_metadata: {
      ...trusted.source_metadata, published_base_input_per_1m: 0.1
    } },
    { ...trusted, source_metadata: { ...trusted.source_metadata, published_base_output_per_1m: 41 } },
    { ...trusted, source_metadata: { ...trusted.source_metadata, published_base_input_per_1m: undefined } },
    { ...trusted, source_metadata: { ...trusted.source_metadata, provider_documented_model_id: "gpt-6-sol" } },
    { ...trusted, source_metadata: { ...trusted.source_metadata, pricing_tier: "unverified_tier" } },
    { ...trusted, source_metadata: { ...trusted.source_metadata, price_verified_scope: "unverified_scope" } }
  ];
  for (const [index, untrusted] of corruptPriorRecords.entries()) {
    const row = retainOfficialModelEvidence(syntheticRecord(now),
      untrusted as unknown as Parameters<typeof retainOfficialModelEvidence>[1], null, now);
    assert.equal(row.pricing_status, "estimated", "tampered pricing provenance case " + index);
    assert.equal(row.routing_eligibility, "restricted", "tampered pricing provenance case " + index);
    assert.equal(row.pricing_verified_at, null, "tampered pricing provenance case " + index);
    assert.equal(row.capability_verified_at, now, "tampered pricing provenance case " + index);
  }

  for (const input of ["-8", "8e2", "08", "8.", "", "NaN", "Infinity", " 8", null, Number.POSITIVE_INFINITY, Number.NaN]) {
    const prior = { ...trusted, pricing_input_per_1m: input, pricing_output_per_1m: "40" } as unknown as
      Parameters<typeof retainOfficialModelEvidence>[1];
    const row = retainOfficialModelEvidence(syntheticRecord(now), prior, null, now);
    assert.equal(row.pricing_status, "estimated", String(input));
    assert.equal(row.routing_eligibility, "restricted", String(input));
    assert.equal(row.pricing_verified_at, null, String(input));
  }
});

test("first-party model parser contracts cover all accessible documented model cohorts", () => {
  const openaiCases = [
    { id: "gpt-6.2-astra", input: 8, output: 40, chat: true },
    { id: "gpt-6-astra", input: 10, output: 50, chat: true },
    { id: "gpt-6.2-sol", input: 2, output: 10, chat: true },
    { id: "gpt-6-sol", input: 2, output: 10, chat: true },
    { id: "gpt-5.5-pro", input: 30, output: 180, chat: false, snapshot: "gpt-5.5-pro-2026-04-23" },
    { id: "gpt-5.4-pro", input: 30, output: 180, chat: false, snapshot: "gpt-5.4-pro-2026-03-05" }
  ];
  for (const model of openaiCases) {
    const spec = officialModelSpec("openai", model.id)!;
    let fixture = openaiDoc.replaceAll("gpt-6.2-astra", model.id)
      .replace("| Input | $8 |", "| Input | $" + model.input + " |")
      .replace("| Output | $40 |", "| Output | $" + model.output + " |");
    if (!model.chat) fixture = fixture.replace(
      "| Chat Completions | " + "`v1/chat/completions`" + " | Supported |",
      "| Chat Completions | " + "`v1/chat/completions`" + " | Not supported |"
    );
    if ("snapshot" in model && model.snapshot) {
      fixture += "\n## Snapshots\n- " + "`" + model.snapshot + "`";
    }
    const published = parseOfficialModelEvidence(spec, fixture);
    assert.ok(published, model.id);
    assert.equal(published.pricingMatchesApprovedSchedule, true, model.id);
    assert.deepEqual(published.supportedEndpoints,
      model.chat ? ["responses", "chat_completions"] : ["responses"], model.id);
    if ("snapshot" in model && model.snapshot) {
      assert.ok(parseOfficialModelEvidence(spec, fixture, model.snapshot), model.snapshot);
      assert.equal(parseOfficialModelEvidence(spec, fixture, model.snapshot + "-invented"), null);
    }
  }
  const sonnet = officialModelSpec("anthropic", "claude-sonnet-5-5")!;
  const sonnetDoc = anthropicDoc.replaceAll("claude-opus-5-5", "claude-sonnet-5-5")
    // These rates occur in both the overview and the pricing table; update both.
    .replaceAll("$4 / MTok", "$2 / MTok").replaceAll("$20 / MTok", "$10 / MTok")
    .replace("Adaptive (always on)", "Adaptive");
  const result = parseOfficialModelEvidence(sonnet, sonnetDoc);
  assert.ok(result, "claude-sonnet-5-5 parser failed");
  assert.equal(result.documentedModelId, sonnet.modelId);
  assert.equal(result.inputPer1m, 2, "claude-sonnet-5-5 parsed input rate");
  assert.equal(result.outputPer1m, 10, "claude-sonnet-5-5 parsed output rate");
  assert.equal(result.pricingMatchesApprovedSchedule, true, "claude-sonnet-5-5 official schedule");
  assert.deepEqual(result.supportedEndpoints, ["messages"]);
  const changedPrice = parseOfficialModelEvidence(
    sonnet, sonnetDoc.replace("| Output | $10 / MTok |", "| Output | $11 / MTok |")
  );
  assert.ok(changedPrice);
  assert.equal(changedPrice.outputPer1m, 11);
  assert.equal(changedPrice.pricingMatchesApprovedSchedule, false, "changed Sonnet price must fail closed");
});

test("D4: stale documentation-verified stored row fails closed on routing read without successful refresh", () => {
  const oldVerification = "2026-11-18T20:00:00.000Z";
  const now = "2026-11-20T20:00:00.000Z";
  const evidence = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const verified = retainOfficialModelEvidence(syntheticRecord(oldVerification), undefined, evidence, oldVerification);
  assert.equal(verified.routing_eligibility, "verified", "initial successful documentation qualification");
  type ReadRow = Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  const row = (changes: Record<string, unknown> = {}): ReadRow =>
    ({ ...verified, ...changes }) as unknown as ReadRow;
  const loadWithoutRefresh = (rows: ReadRow[]) =>
    buildRoutingRegistrySnapshot([{name:"openai"}], rows, now).get("openai")!;
  // Simulates persisted rows returned despite provider discovery failure or no refresh.
  // The production DB loader calls this exact function after selecting the stored rows.
  assert.equal(loadWithoutRefresh([row()])[0].routing_eligibility, "restricted",
    "a stale stored verified flag cannot survive a failed discovery");
  assert.equal(loadWithoutRefresh([row({
    capability_verified_at: "2026-11-19T20:00:00.000Z",
    pricing_verified_at: "2026-11-19T20:00:00.000Z"
  })])[0].routing_eligibility, "restricted", "24h boundary must fail closed");
  assert.equal(loadWithoutRefresh([row({
    capability_verified_at: "2026-11-19T22:00:00.000Z",
    pricing_verified_at: "2026-11-19T22:00:00.000Z"
  })])[0].routing_eligibility, "verified", "current same-model evidence stays verified");

  for (const changes of [
    {capability_verified_at: null},
    {pricing_verified_at: null},
    {capability_verified_at: "not-a-date"},
    {pricing_verified_at: "2026-11-20T20:00:01.000Z"},
    {capability_verified_at: "2026-11-19T22:00:00.000Z", pricing_verified_at: oldVerification},
    {capability_status: "heuristic"},
    {pricing_status: "estimated"}
  ]) {
    assert.equal(loadWithoutRefresh([row(changes)])[0].routing_eligibility, "restricted",
      "missing/future/invalid/mismatched documentary evidence must not remain verified: " + JSON.stringify(changes));
  }

  for (const unchanged of ["restricted", "manual_override_only", "disabled"] as const) {
    assert.equal(loadWithoutRefresh([row({routing_eligibility: unchanged})])[0].routing_eligibility,
      unchanged, "do not upgrade or rewrite a preexisting policy status");
  }
  const unprovenProviderLabels = row({
    source_metadata: {capability_source:"provider", pricing_source:"provider"},
    capability_verified_at: null, pricing_verified_at: null
  });
  assert.equal(loadWithoutRefresh([unprovenProviderLabels])[0].routing_eligibility, "restricted",
    "provider labels alone are not independent verified proof");
  const grouped = buildRoutingRegistrySnapshot([{name:"openai"}, {name:"anthropic"}], [row()], now);
  assert.equal(grouped.get("openai")?.length, 1);
  assert.deepEqual(grouped.get("anthropic"), []);
  assert.equal("source_metadata" in grouped.get("openai")![0], false, "no metadata leaking to routing snapshot");
  assert.equal("capability_verified_at" in grouped.get("openai")![0], false);
});

test("D5: persisted documentation economic provenance is revalidated on every routing read without refresh", () => {
  const now = "2026-11-19T05:30:00.000Z";
  const establishedAt = "2026-11-19T01:00:00.000Z";
  const published = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const approved = retainOfficialModelEvidence(syntheticRecord(establishedAt), undefined, published, establishedAt);
  type Persisted = Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  const persisted = (changes: Record<string, unknown> = {}): Persisted =>
    ({ ...approved, ...changes }) as unknown as Persisted;
  // Call the actual production admission builder, directly, not a hand-copied predicate.
  // The database reader uses it even after discovery/doc refresh fails.
  const noRefresh = (record: Persisted) =>
    buildRoutingRegistrySnapshot([{name:"openai"}], [record], now).get("openai")![0];

  const valid = noRefresh(persisted({pricing_input_per_1m:"8.00", pricing_output_per_1m:"40.0"}));
  assert.equal(valid.routing_eligibility, "verified", "intact model-specific approved base schedule remains verified");
  assert.equal("source_metadata" in valid, false, "do not leak economic provenance");
  assert.equal("pricing_verified_at" in valid, false, "do not leak verification metadata");

  const corrupt = [
    {pricing_input_per_1m:"0.10", pricing_output_per_1m:"40"},
    {pricing_input_per_1m:"8", pricing_output_per_1m:"41"},
    {pricing_input_per_1m:"0.10", source_metadata:{
      ...approved.source_metadata, published_base_input_per_1m:0.10
    }},
    {source_metadata:{...approved.source_metadata, published_base_output_per_1m:41}},
    {source_metadata:{...approved.source_metadata, provider_documented_model_id:"gpt-6-sol"}},
    {source_metadata:{...approved.source_metadata, pricing_verification_source:"https://example.com/fake"}},
    {source_metadata:{...approved.source_metadata, capability_verification_source:"https://example.com/fake"}},
    {source_metadata:{...approved.source_metadata, pricing_tier:"uncertified"}},
    {source_metadata:{...approved.source_metadata, price_verified_scope:"other_tier"}},
    {source_metadata:{...approved.source_metadata, published_base_input_per_1m:undefined}},
    {source_metadata:{}},
    {source_metadata:null}
  ];
  for (const [i, mutation] of corrupt.entries()) {
    assert.equal(noRefresh(persisted(mutation)).routing_eligibility, "restricted",
      "failed/no-refresh contradictory or lost documentation proof must fail closed (case " + i + ")");
  }
  for (const locked of ["restricted", "manual_override_only", "disabled"] as const) {
    assert.equal(noRefresh(persisted({routing_eligibility:locked, pricing_input_per_1m:"0.10"})).routing_eligibility,
      locked, "preserve explicit routing policy state");
  }
  assert.equal(noRefresh(persisted({source_metadata:{
    capability_source:"provider", pricing_source:"provider"
  }})).routing_eligibility, "restricted", "unattested provider labels cannot establish independent verification");
});

test("D6: provider-only metadata labels cannot bypass read-time verified admission", () => {
  const now = "2026-11-19T05:30:00.000Z";
  const establishedAt = "2026-11-19T01:00:00.000Z";
  const published = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const approved = retainOfficialModelEvidence(syntheticRecord(establishedAt), undefined, published, establishedAt);
  type Persisted = Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  const snapshot = (changes: Record<string, unknown> = {}): string =>
    buildRoutingRegistrySnapshot([{name:"openai"}], [
      {...approved, ...changes} as unknown as Persisted
    ], now).get("openai")![0].routing_eligibility;
  const fakeProviderLabels = {capability_source:"provider", pricing_source:"provider"};
  assert.equal(snapshot(), "verified", "valid current first-party evidence is still admitted");
  assert.equal(snapshot({
    source_metadata: fakeProviderLabels, pricing_input_per_1m:"0.10", pricing_output_per_1m:"40"
  }), "restricted", "pricing 0.10/40 must not become verified after provenance labels swap");
  assert.equal(snapshot({
    source_metadata: fakeProviderLabels, pricing_input_per_1m:"8", pricing_output_per_1m:"41"
  }), "restricted", "pricing 8/41 must not become verified after labels swap");
  assert.equal(snapshot({source_metadata:fakeProviderLabels}), "restricted",
    "matching prices plus two editable provider labels do not constitute a producer receipt");
  assert.equal(snapshot({
    source_metadata:fakeProviderLabels, capability_status:"heuristic", pricing_status:"missing"
  }), "restricted", "contradictory statuses always block verified admission");
  assert.equal(snapshot({source_metadata:{
    ...fakeProviderLabels, provider_verification_receipt:"invented", producer:"claimed-provider"
  }}), "restricted", "an unrecognized metadata receipt cannot self-attest independent proof");
  for (const locked of ["restricted","manual_override_only","disabled"] as const) {
    assert.equal(snapshot({routing_eligibility:locked}), locked,
      "explicit non-verified routing policy is preserved");
  }
});

test("D7: protected operations diagnostic uses the SAME effective verification as routing", () => {
  const now = "2026-11-19T05:30:00.000Z";
  const establishedAt = "2026-11-19T01:00:00.000Z";
  const published = parseOfficialModelEvidence(officialModelSpec("openai", "gpt-6.2-astra")!, openaiDoc)!;
  const approved = retainOfficialModelEvidence(syntheticRecord(establishedAt), undefined, published, establishedAt);
  type RoutingRow = Parameters<typeof buildRoutingRegistrySnapshot>[1][number];
  type DiagnosticRow = Parameters<typeof buildRegistryDiagnostic>[0];
  const diagnose = (changes: Record<string, unknown> = {}) => {
    const row = { ...approved, discovery_status: "discovered", ...changes } as unknown as RoutingRow & DiagnosticRow;
    const effective = buildRoutingRegistrySnapshot([{name:"openai"}], [row], now).get("openai")![0];
    const diagnostic = buildRegistryDiagnostic(row, now);
    assert.equal(diagnostic.routing_eligibility, effective.routing_eligibility,
      "diagnostics must never contradict production read-time admission");
    assert.equal(diagnostic.ordinary_text_candidate, row.is_active && row.supports_text === true &&
      ["verified", "restricted"].includes(effective.routing_eligibility),
      "restricted text models remain ordinary automatic candidates");
    assert.equal("pricing_input_per_1m" in diagnostic, false, "diagnostics must not expose economic fields");
    assert.equal("source_metadata" in diagnostic, false, "diagnostics must not expose raw proof");
    return diagnostic;
  };
  const valid = diagnose({pricing_input_per_1m:"8.00", pricing_output_per_1m:"40"});
  assert.equal(valid.routing_eligibility, "verified", "matching fresh first-party evidence retained");
  assert.deepEqual(valid.status_reasons, ["eligible_subject_to_endpoint_and_spending_controls"]);

  const providerLabels = {capability_source:"provider", pricing_source:"provider"};
  for (const change of [
    {source_metadata: providerLabels},
    {source_metadata: providerLabels, pricing_input_per_1m:"0.10", pricing_output_per_1m:"40"},
    {source_metadata: providerLabels, capability_status:"heuristic", pricing_status:"missing"},
    {source_metadata: {...providerLabels, provider_verification_receipt:"invented"}}
  ]) {
    const result = diagnose(change);
    assert.equal(result.persisted_routing_eligibility, "verified");
    assert.equal(result.routing_eligibility, "restricted", "unattested provider labels are restricted");
    assert.ok(result.status_reasons.includes("unattested_or_invalid_first_party_provenance"),
      "report must explain why stored verified is untrusted");
  }
  for (const change of [
    {capability_verified_at:"2026-11-18T01:00:00.000Z"},
    {pricing_verified_at:"2026-11-18T01:00:00.000Z"}
  ]) {
    const result = diagnose(change);
    assert.equal(result.routing_eligibility, "restricted");
    assert.ok(result.status_reasons.includes("first_party_evidence_stale_or_invalid"));
  }
  for (const change of [
    {pricing_input_per_1m:"0.10"},
    {pricing_output_per_1m:"41"},
    {source_metadata:{...approved.source_metadata, published_base_input_per_1m:0.10}}
  ]) {
    const result = diagnose(change);
    assert.equal(result.routing_eligibility, "restricted");
    assert.ok(result.status_reasons.includes("first_party_model_or_price_provenance_mismatch"));
  }
  for (const state of ["restricted", "manual_override_only", "disabled"] as const) {
    const result = diagnose({routing_eligibility:state});
    assert.equal(result.routing_eligibility, state, "existing explicit eligibility must not be changed");
  }
  const inactive = diagnose({is_active:false, routing_eligibility:"disabled", failure_reason:"upstream_404"});
  assert.equal(inactive.routing_eligibility, "disabled");
  assert.ok(inactive.status_reasons.includes("upstream_404"));
});

// Exact pages fetched 2026-12-19 from docs.grok.com (docs.x.ai redirects there).
const grokDocs = Object.fromEntries(["grok-4.7", "grok-4.6", "grok-4.3"].map(id =>
  [id, readFileSync(`tests/fixtures/model-docs/${id}-20261219.md`, "utf8")]));

test("xAI first-party model pages verify Grok base rates, capabilities and context window", async () => {
  const expected = {
    "grok-4.7": { input: 2, output: 6, context: 500_000 },
    "grok-4.6": { input: 2, output: 6, context: 500_000 },
    "grok-4.3": { input: 1.25, output: 2.5, context: 1_000_000 },
  } as const;
  for (const [id, rates] of Object.entries(expected)) {
    const spec = officialModelSpec("grok", id);
    assert.ok(spec, id);
    assert.equal(spec.documentUrl, `https://docs.grok.com/developers/models/${id}.md`);
    const published = parseOfficialModelEvidence(spec, grokDocs[id]);
    assert.ok(published, id);
    assert.equal(published.documentedModelId, id);
    assert.equal(published.inputPer1m, rates.input, id);
    assert.equal(published.outputPer1m, rates.output, id);
    assert.equal(published.pricingMatchesApprovedSchedule, true, id);
    assert.equal(published.contextWindowTokens, rates.context, id);
    assert.equal(published.hasVariableLongContextRates, true, id);
    assert.equal(published.supportsToolCalling, true, id);
    assert.equal(published.supportsWebSearch, true, id);
    assert.equal(published.supportsStructuredOutput, true, id);
    assert.deepEqual(published.supportedEndpoints, ["responses"], id);
  }
  const spec = officialModelSpec("grok", "grok-4.7")!;
  const fetched = await fetchOfficialModelEvidence(spec, spec.modelId, async (url, options) => {
    assert.equal(url, "https://docs.grok.com/developers/models/grok-4.7.md");
    assert.equal(options?.redirect, "error");
    return new Response(grokDocs["grok-4.7"], { status: 200 });
  });
  assert.equal(fetched?.inputPer1m, 2);
  const now = "2026-12-19T16:40:00.000Z";
  const verified = retainOfficialModelEvidence({
    ...syntheticRecord(now), provider_name: "grok", model_id: "grok-4.7", normalized_model_id: "grok-4.7",
    pricing_status: "missing", pricing_input_per_1m: null, pricing_output_per_1m: null, supports_web_search: true,
  } as unknown as Parameters<typeof retainOfficialModelEvidence>[0], undefined, fetched!, now);
  assert.equal(verified.pricing_status, "verified");
  assert.equal(verified.capability_status, "verified");
  assert.equal(verified.routing_eligibility, "verified");
  assert.equal(verified.pricing_input_per_1m, 2);
  assert.equal(verified.pricing_output_per_1m, 6);
  assert.equal(verified.supports_web_search, true);
});

test("changed, wrong-model or malformed xAI pages cannot verify Grok pricing", () => {
  const spec = officialModelSpec("grok", "grok-4.7")!;
  const doc = grokDocs["grok-4.7"];
  const changed = parseOfficialModelEvidence(spec, doc.replace("| Output | $6.00 |", "| Output | $7.00 |"));
  assert.ok(changed);
  assert.equal(changed.pricingMatchesApprovedSchedule, false, "a changed Grok price must fail closed");
  assert.equal(parseOfficialModelEvidence(spec, grokDocs["grok-4.6"]), null, "another model's page");
  assert.equal(parseOfficialModelEvidence(spec, doc.replace("## Pricing", "## Costs")), null);
  assert.equal(parseOfficialModelEvidence(spec, doc.replace("text, image → text", "text → text")), null);
  assert.equal(parseOfficialModelEvidence(spec, doc, "grok-4.7-latest"), null, "aliases are not verified");
  assert.equal(officialModelSpec("grok", "grok-4.20-0309-reasoning"), null);
});
