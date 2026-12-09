import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import documents from "./fixtures/model-docs/documented-runtime-20261204.json";
import {
  activeDocumentedRedirect, documentedRuntimeAllowsAnswer,
  readDocumentedRuntimeEvidence, refreshDocumentedRuntimeEvidence,
  type DocumentedRuntimeEvidence,
} from "../lib/models/provider-evidence";
import * as registry from "../lib/models/registry";
import * as router from "../lib/router/master-router";
import { filterCandidatesForIntent, filterConsolidatedCandidates } from "../lib/router/model-intent";
import { validateManualOverrideWithRecovery } from "../lib/chat/manual-override-recovery";
import { chooseOriginalQualifiedAlternative } from "../lib/chat/context-capacity-recovery";
import { runWithStandaloneAccounting, runWithOrchestratorAccounting } from "../lib/standalone-accounting/context";
import type { LlmProvider } from "../lib/providers/types";

const now = "2026-12-05T00:01:00.000Z";
const later = "2026-12-06T00:01:00.000Z";
const ids = {
  google: ["gemini-2.5-computer-use-preview-10-2025", "gemini-3.1-flash-lite-preview", "gemini-omni-flash-preview",
    "deep-research-preview-04-2026", "deep-research-max-preview-04-2026",
    "antigravity-preview-05-2026", "antigravity-preview-09-2026",
    "gemini-2.5-flash", "gemini-2.5-pro", "gemini-3.5-flash", "gemini-3.7-flash", "gemini-omni-1.1-flash"],
  openai: ["gpt-live-1"], grok: ["grok-4.20-multi-agent-0309"],
} as const;
const fakeProvider = (name: LlmProvider["name"]): LlmProvider => ({
  name, listModels: async () => { throw Error("No discovery expected"); },
  generate: async () => { throw Error("No inference expected"); },
});
function row(provider: LlmProvider["name"], model: string): registry.RegistryRoutingModel {
  return { provider_name: provider, model_id: model, routing_eligibility: "restricted",
    pricing_status: "missing", capability_status: "heuristic", pricing_input_per_1m: null, pricing_output_per_1m: null,
    confidence_tier: "low", confidence_score: 0.3, supports_text: true, supports_vision: true,
    supports_video: provider === "google", supports_web_search: provider === "grok", supports_image_generation: false,
    reasoning_tier: null, speed_tier: null, cost_tier: null };
}

test("exact reviewed facts retain dated provenance; unknown versions and future observations stay unknown", () => {
  for (const [provider, models] of Object.entries(ids)) for (const model of models) {
    const evidence = readDocumentedRuntimeEvidence(provider as LlmProvider["name"], model, {}, now)!;
    assert.ok(evidence, model);
    assert.equal(evidence.provider, provider);
    assert.equal(evidence.modelId, model);
    for (const fact of evidence.facts) {
      assert.match(fact.source.sha256, /^[a-f0-9]{64}$/);
      assert.ok(Date.parse(fact.source.retrievedAt) < Date.parse(now));
    }
  }
  for (const [provider, model] of [["google", "antigravity-preview-latest"],
    ["google", "gemini-4-argon"], ["openai", "gpt-live-1-invented"], ["google", "gpt-live-1"]] as const)
    assert.equal(readDocumentedRuntimeEvidence(provider, model, {}, now), undefined);
  assert.equal(readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", {}, "2026-12-01T00:00:00Z"), undefined);
  assert.equal(readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", {}, "not-a-date"), undefined);
  const live = readDocumentedRuntimeEvidence("openai", "gpt-live-1", {}, now)!;
  assert.deepEqual(live.facts.map(fact => fact.kind), ["unsupported_endpoint", "unsupported_endpoint"],
    "Live's June 2027 shutdown is not misrepresented as current retirement");
});

test("tampered facts cannot invent a binding or erase the reviewed dated constraint", () => {
  const original = readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", {}, now)!;
  for (const change of [
    { targetModelId: "invented-target" }, { effectiveAt: "2099-01-01" },
    { source: { ...original.facts[0].source, url: "https://attacker.example" } },
    { source: { ...original.facts[0].source, retrievedAt: "2099-01-01" } },
    { source: { ...original.facts[0].source, sha256: "not-a-hash" } },
  ]) {
    const mutated = { ...original, facts: [{ ...original.facts[0], ...change }] } as DocumentedRuntimeEvidence;
    assert.deepEqual(readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", { documented_runtime: mutated }, now), original);
    assert.equal(activeDocumentedRedirect(mutated, "google", "gemini-2.5-pro", now)?.targetModelId, "gemini-3.8-flash");
  }
  assert.equal(activeDocumentedRedirect(original, "google", "gemini-3.8-flash", now), undefined);
  assert.equal(activeDocumentedRedirect(original, "openai", "gemini-2.5-pro", now), undefined);
  const copy = structuredClone(original);
  copy.facts.length = 0;
  assert.deepEqual(readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", {documented_runtime: copy}, now), original);
  assert.equal(readDocumentedRuntimeEvidence("google", "gemini-2.5-pro", {}, now)!.facts.length, 1);
});

test("existing background maintenance verifies every exact source once and hashes actual fetched bytes", async () => {
  const calls: string[] = [];
  const fixtureDocuments = documents.documents as Record<string, string>;
  const fetcher: typeof fetch = async (url, options) => {
    assert.equal(options?.redirect, "error");
    assert.equal(options?.method, undefined);
    const key = String(url); calls.push(key);
    assert.ok(fixtureDocuments[key], key);
    return new Response(fixtureDocuments[key], {status: 200});
  };
  for (const [provider, models] of Object.entries(ids)) {
    const refreshed = await refreshDocumentedRuntimeEvidence(provider as LlmProvider["name"], models, new Map(), later, fetcher);
    assert.equal(refreshed.size, models.length);
    for (const [model, evidence] of refreshed) for (const fact of evidence.facts) {
      for (const source of [fact.source, ...(fact.bindingSource ? [fact.bindingSource] : [])]) {
        assert.equal(source.retrievedAt, later, model);
        assert.equal(source.representation, "http_body");
        assert.equal(source.sha256, createHash("sha256").update(fixtureDocuments[source.url]).digest("hex"), model);
      }
    }
  }
  assert.equal(calls.length, 9, "shared source is not fetched per model or per fact");
  assert.equal(new Set(calls).size, 9);
});

test("fresh maintenance does no retrieval; source failures retain observation dates and exact constraints", async () => {
  let freshCalls = 0;
  const noCall: typeof fetch = async () => { freshCalls++; throw Error("Fresh documentation must not be fetched"); };
  const baseline = await refreshDocumentedRuntimeEvidence("google", ids.google, new Map(), now, noCall);
  assert.equal(freshCalls, 0);
  for (const fetcher of [
    async () => { throw Error("Source unavailable"); },
    async () => new Response("unrelated document ".repeat(10), {status: 200}),
    async () => new Response("Unavailable", {status: 503}),
  ] satisfies Array<typeof fetch>) {
    const refreshed = await refreshDocumentedRuntimeEvidence("google", ids.google,
      new Map([...baseline].map(([id, value]) => [id, {documented_runtime: value}])), later, fetcher);
    assert.deepEqual(refreshed, baseline, "HTTP success without matching evidence cannot refresh a fact");
  }
  const before = baseline.get("gemini-2.5-pro")!;
  assert.equal(activeDocumentedRedirect(before, "google", "gemini-2.5-pro", later)?.source.retrievedAt,
    before.facts[0].source.retrievedAt);
});

test("wrong dates, model bindings and changed endpoint support do not renew reviewed facts", async () => {
  const sources = documents.documents as Record<string, string>;
  const changes: Array<[LlmProvider["name"], string, (text: string) => string]> = [
    ["google", "gemini-3.1-flash-lite-preview", text => text.replace("May 25, 2026", "May 25, 2027")],
    ["google", "gemini-3.1-flash-lite-preview", text => text.replaceAll("Shutdown date", "Earliest deprecation date")],
    ["google", "gemini-2.5-pro", text => text.replaceAll("gemini-3.8-flash", "invented-target")],
    ["google", "deep-research-preview-04-2026", text => text.replaceAll("Agent code", "Model code")],
    ["openai", "gpt-live-1", text => text.replaceAll("Not supported", "Supported")],
    ["grok", "grok-4.20-multi-agent-0309", text => text.replaceAll("grok-4.20-multi-agent-0309", "another-model")],
  ];
  for (const [provider, model, change] of changes) {
    const expected = readDocumentedRuntimeEvidence(provider, model, {}, now)!;
    const result = await refreshDocumentedRuntimeEvidence(provider, [model], new Map(), later,
      async url => new Response(change(sources[String(url)]), {status: 200}));
    assert.deepEqual(result.get(model), expected, model);
  }
});

test("documentation retrieval is forbidden in standalone and orchestrator accounting scopes", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; throw Error("No request allowed"); };
  const operation = () => refreshDocumentedRuntimeEvidence("google", ids.google, new Map(), later, fetcher);
  await assert.rejects(runWithStandaloneAccounting({userId:"owner",actorId:"actor",chatId:"chat",requestId:"request"}, operation),
    /outside conversational accounting/);
  await assert.rejects(runWithOrchestratorAccounting(operation), /outside conversational accounting/);
  assert.equal(calls, 0);
});

test("consolidated selection and provider-list fallback reject documented incompatible candidates only", () => {
  const google = fakeProvider("google"), openai = fakeProvider("openai"), grok = fakeProvider("grok");
  const pool = [
    {provider: google, models: [...ids.google, "antigravity-preview-latest", "gemini-3.8-flash"]},
    {provider: openai, models: ["gpt-live-1", "gpt-4.1-mini"]},
    {provider: grok, models: ["grok-4.20-multi-agent-0309", "grok-4.3"]},
  ];
  const lookup = new Map(pool.flatMap(({provider,models}) => models.map(model => [provider.name + ":" + model, row(provider.name, model)])));
  const expected = ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-3.5-flash", "gemini-3.7-flash", "gemini-omni-1.1-flash",
    "antigravity-preview-latest", "gemini-3.8-flash", "gpt-4.1-mini", "grok-4.3"];
  for (const registryLookup of [lookup, undefined]) for (const intent of [undefined, "general-text", "technical-debugging"] as const) {
    const filtered = filterConsolidatedCandidates(pool, intent, {registryLookup});
    assert.deepEqual(filtered.flatMap(value => value.models), expected, String(intent));
  }
  assert.equal(documentedRuntimeAllowsAnswer("grok", ids.grok[0], "web-search", undefined, now), true,
    "documented endpoint constraint leaves a technically compatible Responses path alone");
  assert.deepEqual(filterConsolidatedCandidates([{provider:grok,models:[...ids.grok]}], "web-search"), [],
    "unchanged reviewed static web price requirement still excludes this model");
});

test("redirects remain active and explicit manual and legacy/Developer Orchestrator filters are unchanged", () => {
  const google = fakeProvider("google"), live = fakeProvider("openai");
  for (const model of ids.google.slice(7)) {
    assert.equal(documentedRuntimeAllowsAnswer("google", model, "general-text", undefined, now), true);
    assert.ok(activeDocumentedRedirect(readDocumentedRuntimeEvidence("google",model,{},now), "google",model,now));
  }
  for (const [provider,model] of [[google,ids.google[0]],[live,"gpt-live-1"]] as const) {
    assert.deepEqual(filterCandidatesForIntent([{provider,models:[model]}], "general-text").flatMap(value=>value.models), [model]);
    const explicit = validateManualOverrideWithRecovery({provider,modelId:model,availableModels:[model],
      intent:"general-text",hasVisualInput:false,hasVideoInput:false});
    assert.equal(explicit.decision.modelId, model);
    assert.equal(explicit.decision.changed, false);
  }
  const original = [{provider:google,models:["gemini-2.5-flash","gemini-3.1-pro-preview"]}];
  const judgePool = (lookup?: Map<string,registry.RegistryRoutingModel>) => runWithStandaloneAccounting(
    {userId:"owner",actorId:"actor",chatId:"chat",requestId:"request"},
    () => router.selectControlPlaneDecisionModels(original,lookup).map(value=>value.modelId));
  const before = judgePool();
  const lookup = new Map(original[0].models.map(model => ["google:"+model, {...row("google",model),
    documented_runtime:readDocumentedRuntimeEvidence("google",model,{},now)}]));
  assert.deepEqual(judgePool(lookup), before);
  assert.ok(before.includes("gemini-2.5-flash"));
});

test("registry projection adds typed evidence without changing eligibility, historical ratings or metadata", () => {
  const model = "gemini-2.5-pro";
  const source_metadata = {attributed_criticism:{model,source_id:"historical-event"}, capability_ratings:{historical:"untouched"}};
  const persisted = {...row("google",model),source_metadata} as unknown as Parameters<typeof registry.buildRoutingRegistrySnapshot>[1][number];
  const before = JSON.stringify(persisted);
  const projected = registry.buildRoutingRegistrySnapshot([{name:"google"}],[persisted],now).get("google")![0];
  assert.equal(projected.routing_eligibility,"restricted");
  assert.equal(projected.model_id,model);
  assert.equal(activeDocumentedRedirect(projected.documented_runtime,"google",model,now)?.targetModelId,"gemini-3.8-flash");
  assert.equal(JSON.stringify(persisted),before);
});

test("original-qualified recovery skips newly documented incompatible candidates without inference or discovery", async t => {
  const google = fakeProvider("google"), openai = fakeProvider("openai");
  const first = {provider:google,modelId:ids.google[0],score:0,qualification:"Original qualification",judges:["openai:gpt-4.1-mini"]};
  const second = {provider:openai,modelId:"gpt-4.1-mini",score:0,qualification:"Original qualified alternative",judges:["google:gemini-2.5-flash"]};
  t.mock.method(registry,"getRoutingRegistryByProvider",async()=>new Map([
    ["google",[row("google",first.modelId)]],["openai",[row("openai",second.modelId)]],
  ]));
  const selection = t.mock.method(router,"chooseProvider",async()=>{throw Error("No new judge round");});
  const result = await chooseOriginalQualifiedAlternative({alternatives:[first,second],attempted:[],failedProviderNames:new Set(),
    attachments:[],hasImages:false,hasVideoInput:false,resolvedIntent:{intent:"general-text",preferredProvider:null,intentSource:"llm",
      decisionEvidence:{required_capabilities:["text"]}}});
  assert.equal(result,second);
  assert.equal(selection.mock.callCount(),0);
});
