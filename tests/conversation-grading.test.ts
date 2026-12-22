import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../config/model-capability-outcomes.json";
import {
  buildGradingPrompt, parseGrade, pickGrader, runConversationGrading, selectForGrading,
  type GradingDeps, type RegistryGradingRow,
} from "../lib/models/conversation-grading";
import { chooseConversationExploration, conversationExplorationEnabled, EXPLORATION_ONE_IN } from "../lib/router/conversation-exploration";
import type { RegistryRoutingModel } from "../lib/models/registry";
import type { LlmProvider } from "../lib/providers/types";

const now = "2026-12-19T19:00:00.000Z";
const scope = (manifest.maintenance as { scopes: Array<{ owner_id: string; actor_id: string }> }).scopes[0];
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sha = (n: number) => String(n % 10).repeat(64);
function observation(n: number, provider: string, model: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: "saved_answer", owner_id: scope.owner_id, actor_id: scope.actor_id, chat_id: id(9000),
    request_id: id(5000 + n), provider, requested_model_id: model, resolved_model_id: model,
    observed_at: new Date(Date.parse(now) - n * 60_000).toISOString(), verified_at: now,
    task_excerpt: "hi", source_intent: "social-emotional", response_sha256: sha(n + 1),
    assistant_message_id: id(7000 + n), attempt_id: id(n), attempt_key: "chat:0",
    prepared_sha256: sha(n + 2), checkpoint_sha256: sha(n + 3), provider_receipt_id: "r",
    runtime_configuration: {}, feedback: [], measurements: {}, ...overrides,
  };
}
const row = (provider: string, model: string, observations: unknown[], assessments: unknown[] = []): RegistryGradingRow =>
  ({ provider_name: provider, model_id: model, learning: { observations }, assessments });

test("grading never uses the graded model's own family", () => {
  for (const provider of ["anthropic", "grok", "google"]) assert.equal(pickGrader(provider).provider, "openai");
  assert.equal(pickGrader("openai").provider, "google");
});

test("selection takes ungraded conversational replies, least-graded models first, round-robin within budget", () => {
  const claude = Array.from({ length: 6 }, (_, i) => observation(i + 1, "anthropic", "claude-sonnet-5-5"));
  const grok = [observation(20, "grok", "grok-4.7"), observation(21, "grok", "grok-4.7", { source_intent: "code-generation" })];
  const graded = [{ attempt_id: claude[0].attempt_id, reviewed_at: now }, { attempt_id: id(999), reviewed_at: now }];
  const outsider = observation(30, "openai", "gpt-6.2-sol", { actor_id: id(1) });
  const old = observation(31, "openai", "gpt-6.2-sol", { observed_at: "2026-10-01T00:00:00.000Z" });
  const picked = selectForGrading([
    row("anthropic", "claude-sonnet-5-5", claude, graded), row("grok", "grok-4.7", grok), row("openai", "gpt-6.2-sol", [outsider, old]),
  ], [scope], now, { perModel: 3, perRun: 3, perDay: 24, lookbackDays: 30 });
  assert.deepEqual(picked.map(item => `${item.provider}:${item.observation.attempt_id}`), [
    `grok:${id(20)}`, `anthropic:${id(2)}`, `anthropic:${id(3)}`,
  ], "Grok (no grades) first; already graded, non-conversational, foreign-actor and old replies are skipped");
  assert.equal(selectForGrading([row("anthropic", "claude-sonnet-5-5", claude)], [scope], now, undefined, 0).length, 0,
    "the daily cap stops selection");
});

test("grades must use the rubric's dimensions and 0/1/2 scores; refusals are not grades", () => {
  assert.deepEqual(parseGrade('```json\n{"scores":{"conversational_intelligence":2,"emotional_intelligence":2,"instruction_following":1},"reason":"ok"}\n```')?.scores,
    { conversational_intelligence: 2, emotional_intelligence: 2, instruction_following: 1 });
  assert.equal(parseGrade("I can't help with grading this content."), null);
  assert.equal(parseGrade('{"scores":{"conversational_intelligence":3,"emotional_intelligence":2,"instruction_following":1}}'), null);
  assert.equal(parseGrade('{"scores":{"helpfulness":2,"emotional_intelligence":2,"instruction_following":1}}'), null);
  assert.equal(parseGrade('{"scores":{"emotional_intelligence":2}}'), null, "a grade that skips most of the rubric is unusable");
});

test("the grading prompt carries Katie's persona and the owner's preferences and penalizes unrequested lecturing", () => {
  const prompt = buildGradingPrompt({ persona: "You are Katie.", preferences: ["Recognize crude humor without treating it as a boundary test."],
    context: [{ role: "assistant", text: "Earlier reply" }], userMessage: "its freezing", reply: "Welcome to Florida winter." });
  assert.match(prompt.system, /lecturing, moralizing, disclaimers, redirection/);
  assert.match(prompt.user, /You are Katie\./);
  assert.match(prompt.user, /crude humor/);
  assert.match(prompt.user, /KATIE'S REPLY TO GRADE:\nWelcome to Florida winter\./);
});

test("a grading run stores valid grades per model, skips refusals and respects the daily cap", async () => {
  const appended: Array<{ key: string; n: number; reviewers: string[] }> = [];
  const deps = (used: number, refuse: string): GradingDeps => ({
    async loadRegistry() {
      return [row("anthropic", "claude-sonnet-5-5", [observation(1, "anthropic", "claude-sonnet-5-5"), observation(2, "anthropic", "claude-sonnet-5-5")]),
        row("grok", "grok-4.7", [observation(3, "grok", "grok-4.7")])];
    },
    async gradedToday() { return used; },
    async loadMaterial(candidate) {
      return { persona: "p", preferences: [], context: [], userMessage: "m", reply: candidate.observation.attempt_id };
    },
    async grade(_grader, prompt) {
      return prompt.user.includes(refuse) ? "I won't grade this."
        : '{"scores":{"conversational_intelligence":2,"emotional_intelligence":1,"contextual_continuity":2},"reason":"fine"}';
    },
    async append(provider, model, assessments) {
      appended.push({ key: `${provider}:${model}`, n: assessments.length, reviewers: assessments.map(item => item.reviewer) });
      assert.ok(assessments.every(item => item.version === "conversation-rubric-v1" && item.reviewed_at === now));
      return assessments.length;
    },
  });
  const result = await runConversationGrading(now, deps(0, id(2)));
  assert.equal(result.selected, 3);
  assert.equal(result.graded, 2);
  assert.equal(result.skipped, 1);
  assert.deepEqual(appended.sort((a, b) => a.key.localeCompare(b.key)), [
    { key: "anthropic:claude-sonnet-5-5", n: 1, reviewers: ["openai:gpt-4.1-mini"] },
    { key: "grok:grok-4.7", n: 1, reviewers: ["openai:gpt-4.1-mini"] },
  ]);
  const capped = await runConversationGrading(now, deps(24, "none"));
  assert.equal(capped.selected, 0);
});

const provider = (name: LlmProvider["name"]) => ({ name }) as LlmProvider;
function registry(entries: Array<[string, string, Partial<RegistryRoutingModel>]>) {
  return new Map(entries.map(([p, m, value]) => [`${p}:${m}`, {
    provider_name: p, model_id: m, routing_eligibility: "verified", supports_text: true, ...value,
  } as unknown as RegistryRoutingModel]));
}
const rated = { capability_ratings: { scoped_ratings: { conversational_intelligence: { value: 9 } } } } as unknown as Partial<RegistryRoutingModel>;

test("exploration hands roughly one in ten casual conversation turns to an unrated, verified, no-costlier model", () => {
  const lookup = registry([
    ["anthropic", "claude-sonnet-5-5", { pricing_input_per_1m: 2, pricing_output_per_1m: 10, ...rated }],
    ["grok", "grok-4.7", { pricing_input_per_1m: 2, pricing_output_per_1m: 6 }],
    ["openai", "gpt-6.2-astra", { pricing_input_per_1m: 8, pricing_output_per_1m: 40 }],
    ["openai", "gpt-4o-mini", { pricing_input_per_1m: 0.15, pricing_output_per_1m: 0.6 }],
  ]);
  const base = {
    intent: "social-emotional", responsePurpose: "conversation", secondaryIntents: [], hasImages: false, hasVideoInput: false,
    selected: { provider: provider("anthropic"), modelId: "claude-sonnet-5-5" }, registryLookup: lookup,
    available: [{ provider: provider("anthropic"), models: ["claude-sonnet-5-5"] }, { provider: provider("grok"), models: ["grok-4.7"] },
      { provider: provider("openai"), models: ["gpt-6.2-astra", "gpt-4o-mini"] }],
  };
  const choices = Array.from({ length: 1000 }, (_, n) => chooseConversationExploration({ ...base, requestId: `request-${n}` }));
  const explored = choices.filter(Boolean);
  assert.ok(explored.length > 1000 / EXPLORATION_ONE_IN * 0.7 && explored.length < 1000 / EXPLORATION_ONE_IN * 1.3, String(explored.length));
  assert.ok(explored.every(choice => choice!.provider.name === "grok" && choice!.modelId === "grok-4.7"),
    "only the unrated first-party-verified model that costs no more is explored (astra costs more; gpt-4o-mini is not first-party verified)");
  const hit = choices.findIndex(Boolean);
  const same = { ...base, requestId: `request-${hit}` };
  assert.deepEqual(chooseConversationExploration(same), chooseConversationExploration(same), "deterministic per request");
  for (const change of [{ intent: "code-generation" }, { responsePurpose: "deliverable" }, { hasImages: true },
    { secondaryIntents: ["web-search"] }]) assert.equal(chooseConversationExploration({ ...same, ...change }), null, JSON.stringify(change));
  const graded = registry([...lookup].map(([key, value]) => [value.provider_name, value.model_id,
    key === "grok:grok-4.7" ? { ...value, ...rated } : value] as [string, string, Partial<RegistryRoutingModel>]));
  assert.equal(chooseConversationExploration({ ...same, registryLookup: graded }), null, "a rated model competes normally");
});

test("exploration and grading stay off unless explicitly enabled", async () => {
  assert.equal(conversationExplorationEnabled({}), false);
  assert.equal(conversationExplorationEnabled({ CONVERSATION_EXPLORATION_ENABLED: "1" }), false);
  assert.equal(conversationExplorationEnabled({ CONVERSATION_EXPLORATION_ENABLED: "true" }), true);
  const { readFileSync } = await import("node:fs");
  const route = readFileSync("app/api/internal/conversation-grading/route.ts", "utf8");
  assert.match(route, /CONVERSATION_GRADING_ENABLED !== 'true'/);
  assert.ok(route.indexOf("skipped_disabled") < route.indexOf("runConversationGrading(new Date"), "skip precedes the run");
  const router = readFileSync("lib/router/master-router.ts", "utf8");
  assert.match(router, /consolidatedDecision && conversationExplorationEnabled\(\)/);
  assert.match(router, /Judges' own pick, restored because exploration replaced it/);
});
