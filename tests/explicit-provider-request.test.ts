import test from "node:test";
import assert from "node:assert/strict";
import { detectExplicitProviderRequest } from "../lib/router/explicit-provider";
import { chooseProvider } from "../lib/router/master-router";
import type { LlmProvider, ProviderResponse } from "../lib/providers/types";

test("explicit provider requests are recognized", () => {
  const cases: Array<[string, LlmProvider["name"]]> = [
    ["Grok. What are your thoughts?", "grok"],
    ["Grok, what do you think about all of this?", "grok"],
    ["grok", "grok"],
    ["Grok please", "grok"],
    ["Let Grok answer this one", "grok"],
    ["Claude: give me your honest view", "anthropic"],
    ["I'm curious what Claude's opinion is on all of this.", "anthropic"],
    ["What does Claude think about the plan?", "anthropic"],
    ["Ask Gemini to summarize the thread", "google"],
    ["use GPT for this", "openai"],
    ["Switch to ChatGPT and rewrite it", "openai"],
    ["Hey GPT-5.5, what's your take?", "openai"],
  ];
  for (const [message, expected] of cases) {
    assert.equal(detectExplicitProviderRequest(message), expected, message);
  }
});

test("mentions, style references and ordinary words are not routing requests", () => {
  for (const message of [
    "Why did the last one not go to grok I specifically asked for it",
    "Give me a Grok-style blunt answer",
    "Write it like Claude would, with nuance",
    "Compare Claude and Grok on this question",
    "Write me a haiku please",
    "A sonnet please, about the ocean",
    "Use Google to look this up",
    "Tell me a fable please",
    "I was reading about Gemini the constellation and the twins myth",
    "",
  ]) {
    assert.equal(detectExplicitProviderRequest(message), null, message);
  }
});

function provider(
  name: LlmProvider["name"],
  models: string[],
  generateImpl?: (params: { user: string; modelId?: string }) => Promise<ProviderResponse>,
): LlmProvider {
  return {
    name,
    async listModels() { return models; },
    async generate(params) {
      if (generateImpl) return generateImpl({ user: params.user, modelId: params.modelId });
      throw new Error("not used");
    },
  };
}

test("a required provider narrows answering candidates while the decision models still run", async () => {
  let decisionCalls = 0;
  const openai = provider("openai", ["gpt-5.3-codex", "gpt-5.4-mini"], async ({ user, modelId }) => {
    decisionCalls++;
    if (user.includes("Few-shot examples:")) {
      return {
        text: JSON.stringify({ intent: "general-text", secondary_intents: [], complexity: "low",
          provider_refusal_risk: "low", preferred_provider: null }),
        model: modelId ?? "gpt-5.3-codex", provider: "openai",
      };
    }
    // The decision model prefers its own provider; the explicit request must still win.
    return {
      text: JSON.stringify({ selected: { provider: "openai", model: "gpt-5.4-mini" } }),
      model: modelId ?? "gpt-5.3-codex", provider: "openai",
    };
  });
  const grok = provider("grok", ["grok-4.3"]);

  const narrowed = await chooseProvider("Grok. What are your thoughts?", "", [openai, grok], {
    routingRequestId: "test-explicit-provider-required", requiredProvider: "grok",
  });
  assert.equal(narrowed.provider.name, "grok");
  assert.equal(narrowed.modelId, "grok-4.3");
  assert.ok(decisionCalls > 0, "the existing decision models were still consulted");

  const unconstrained = await chooseProvider("What are your thoughts?", "", [openai, grok], {
    routingRequestId: "test-explicit-provider-absent",
  });
  assert.equal(unconstrained.provider.name, "openai", "without a request, ordinary routing is unchanged");
});

test("an unavailable required provider falls back to the full pool instead of failing", async () => {
  const openai = provider("openai", ["gpt-5.3-codex", "gpt-5.4-mini"], async ({ user, modelId }) => ({
    text: user.includes("Few-shot examples:")
      ? JSON.stringify({ intent: "general-text", secondary_intents: [], complexity: "low",
          provider_refusal_risk: "low", preferred_provider: null })
      : JSON.stringify({ selected: { provider: "openai", model: "gpt-5.4-mini" } }),
    model: modelId ?? "gpt-5.3-codex", provider: "openai",
  }));
  const decision = await chooseProvider("Gemini, what do you think?", "", [openai], {
    routingRequestId: "test-explicit-provider-unavailable", requiredProvider: "google",
  });
  assert.equal(decision.provider.name, "openai");
});
