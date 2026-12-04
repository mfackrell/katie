import test from "node:test";
import assert from "node:assert/strict";
import { runRequiredDraftReview } from "../lib/collaboration/required-review";
import { acceptanceIds, type IndependentAssessment } from "../lib/collaboration/review-contract";
import type { ChatGenerateParams, LlmProvider, ProviderResponse } from "../lib/providers/types";

const question = "Reply with the word Done.";
const assessment: IndependentAssessment = {
  objective: "Supply the requested one-word response.",
  qualifications: ["The response must follow the exact user request."],
  strongestEvidence: ["The current user explicitly asks for Done."],
  criteria: ["Return Done without unrelated content."],
  synthesis: {
    conclusion: "Return the requested word.",
    dimensions: [{ dimension: "Instruction following", supportedScope: "Exact supplied request", evidence: [question] }],
    emphasis: "Keep the response to the requested word.",
  },
  taskContract: {
    deliverable: "The word Done.",
    requirements: [{ id: "word", requirement: question, sourceId: "latest-user", status: "active" }],
    conflicts: [],
  },
};
const params: ChatGenerateParams = {
  name: "Katie", modelId: "claude-sonnet-5-5", persona: "Follow the current request.",
  summary: "", history: [], user: question,
};
const response = (provider: LlmProvider["name"], model: string, value: unknown): ProviderResponse =>
  ({ provider, model, text: typeof value === "string" ? value : JSON.stringify(value) });
const approve = {
  verdict: "approve", findings: "The exact user request is satisfied.",
  checks: acceptanceIds(assessment).map(id => ({ id, passed: true, evidence: "Done is the requested response." })),
};

type Timer = { delay: number; run: () => void; cleared: boolean };
async function captureTimers<T>(work: (timers: Timer[]) => Promise<T>) {
  const originalSet = global.setTimeout;
  const originalClear = global.clearTimeout;
  const timers: Timer[] = [];
  global.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
    const timer: Timer = { delay, run: () => callback(...args), cleared: false };
    timers.push(timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  global.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
    if (timer && typeof timer === "object" && "cleared" in timer) (timer as unknown as Timer).cleared = true;
  }) as typeof clearTimeout;
  try { return await work(timers); }
  finally { global.setTimeout = originalSet; global.clearTimeout = originalClear; }
}

function fixture(modelId: string, options: {
  provider?: LlmProvider["name"];
  deadlineMs?: number;
  pendingAssessment?: (signal: AbortSignal) => Promise<ProviderResponse>;
} = {}) {
  const provider = options.provider ?? "openai";
  let selections = 0;
  let assessmentCalls = 0;
  const lead = {
    name: "anthropic", listModels: async () => [],
    generate: async () => response("anthropic", "claude-sonnet-5-5", {
      verdict: "approve", findings: "The task contract faithfully matches the user request.",
      sourceCoverage: [{ sourceId: "latest-user", finding: "Exact requested word preserved." }],
    }),
  } as LlmProvider;
  const reviewer = {
    name: provider, listModels: async () => [],
    generate: async (p: ChatGenerateParams) => {
      if (p.persona.includes("KATIE_INDEPENDENT_ASSESSMENT")) {
        assessmentCalls++;
        return options.pendingAssessment
          ? options.pendingAssessment(p.signal!) : response(provider, modelId, assessment);
      }
      return response(provider, modelId, approve);
    },
  } as LlmProvider;
  return {
    selections: () => selections,
    assessmentCalls: () => assessmentCalls,
    run: () => runRequiredDraftReview({
      requestId: "review-timeout-regression", params,
      draft: response("anthropic", "claude-sonnet-5-5", "Done"), leadProvider: lead,
      deadlineMs: options.deadlineMs ?? Date.now() + 600_000,
      selectHelper: async () => { selections++; return { provider: reviewer, modelId }; },
    }),
  };
}

for (const modelId of ["gpt-5.4-pro", "gpt-5.4-pro-2026-03-05", "gpt-5.5-pro", "gpt-5.5-pro-2026-04-23"]) {
  test(`review uses the existing Pro allowance for audited ${modelId}`, { concurrency: false }, async () => {
    const previous = process.env.KATIE_PRO_MODEL_TIMEOUT_MS;
    delete process.env.KATIE_PRO_MODEL_TIMEOUT_MS;
    try {
      await captureTimers(async timers => {
        const result = await fixture(modelId).run();
        assert.equal(result.audit.status, "approved");
        assert.deepEqual(timers.map(timer => timer.delay), [30_000, 300_000, 60_000, 300_000]);
        assert.ok(timers.every(timer => timer.cleared));
      });
    } finally {
      if (previous === undefined) delete process.env.KATIE_PRO_MODEL_TIMEOUT_MS;
      else process.env.KATIE_PRO_MODEL_TIMEOUT_MS = previous;
    }
  });
}

test("ordinary and unrecognized model identities retain the normal review allowance", { concurrency: false }, async () => {
  for (const [modelId, provider] of [
    ["gpt-5.3-codex", "openai"], ["gpt-5.4", "openai"], ["gpt-5.5-pro-2099-01-01", "openai"],
    ["gpt-99-pro", "openai"], ["gpt-5.4-pro", "google"],
  ] as const) {
    await captureTimers(async timers => {
      const result = await fixture(modelId, { provider }).run();
      assert.equal(result.audit.status, "approved");
      assert.deepEqual(timers.map(timer => timer.delay), [30_000, 45_000, 60_000, 45_000], `${provider}/${modelId}`);
    });
  }
});

test("Pro configuration keeps the existing default, minimum and maximum", { concurrency: false }, async () => {
  const previous = process.env.KATIE_PRO_MODEL_TIMEOUT_MS;
  try {
    for (const [raw, expected] of [["120000", 120_000], ["999999", 360_000], ["119999", 300_000], ["invalid", 300_000]] as const) {
      process.env.KATIE_PRO_MODEL_TIMEOUT_MS = raw;
      await captureTimers(async timers => {
        const result = await fixture("gpt-5.4-pro").run();
        assert.equal(result.audit.status, "approved");
        assert.equal(timers[1].delay, expected);
        assert.equal(timers[3].delay, expected);
      });
    }
  } finally {
    if (previous === undefined) delete process.env.KATIE_PRO_MODEL_TIMEOUT_MS;
    else process.env.KATIE_PRO_MODEL_TIMEOUT_MS = previous;
  }
});

test("Pro attempts remain bounded by the existing outer deadline and stage reserves", { concurrency: false }, async () => {
  await captureTimers(async timers => {
    const result = await fixture("gpt-5.4-pro", { deadlineMs: Date.now() + 200_000 }).run();
    assert.equal(result.audit.status, "approved");
    assert.ok(timers[1].delay <= 110_000 && timers[1].delay > 100_000, "assessment retains its 90-second reserve");
    assert.ok(timers[3].delay <= 150_000 && timers[3].delay > 140_000, "comparison retains its 50-second reserve");
  });
});

test("a Pro timeout still cancels the attempt and stops without replacement or approval", { concurrency: false }, async () => {
  await captureTimers(async timers => {
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    let attemptSignal: AbortSignal | undefined;
    const scenario = fixture("gpt-5.4-pro", {
      pendingAssessment: signal => { attemptSignal = signal; started(); return new Promise(() => {}); },
    });
    const running = scenario.run();
    await startedPromise;
    const assessmentTimer = timers.find(timer => !timer.cleared && timer.delay !== 30_000)!;
    assert.ok(assessmentTimer);
    assessmentTimer.run();
    await assert.rejects(running, error => {
      assert.equal((error as { code?: string }).code, "standalone_outcome_unknown");
      assert.match((error as Error).message, /provider cancellation requested and billing outcome is unknown/);
      return true;
    });
    assert.equal(attemptSignal?.aborted, true);
    assert.equal(scenario.selections(), 1);
    assert.equal(scenario.assessmentCalls(), 1);
  });
});
