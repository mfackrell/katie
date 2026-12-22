import { createHash } from "node:crypto";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getChatContextState } from "@/lib/data/persistence-store";
import { assembleContext } from "@/lib/memory/assemble-context";
import { SelectedMemoryContext } from "@/lib/memory/memory-recall";
import {
  formatSelectedMemory, indexLongTermMemory, selectLongTermMemory, type MemorySelectionDecision,
} from "@/lib/memory/select-long-term-memory";
import { getAvailableProviders } from "@/lib/providers";
import type { LlmProvider, ProviderResponse } from "@/lib/providers/types";
import { runWithStandaloneAccounting, runWithStandaloneActivity } from "@/lib/standalone-accounting/context";
import { createStandaloneLedger } from "@/lib/standalone-accounting/ledger";

/**
 * Temporary paired comparison of full and selected long-term memory in the real
 * runtime. Scenarios live only in the private database, under an isolated
 * evaluation actor; without an active manifest this does nothing. Every call has
 * a fixed request identity in the normal ledger, so a repeat run never pays twice.
 */
const MANIFEST_TITLE = "memory-evaluation:manifest";
type ModelChoice = { provider: LlmProvider["name"]; modelId: string };
type Scenario = { id: string; actorId: string; chatId: string; message: string; answerers?: number[]; emptySelection?: boolean; selectionOnly?: boolean };
type Manifest = {
  active: boolean; run: string; ownerId: string; scenarios: Scenario[]; answerers: ModelChoice[]; judges: ModelChoice[];
  selectors: Array<ModelChoice & { label: string; instructions?: string }>;
};

const JUDGE = [
  "Two assistants answered the same message from the same user. Compare the answers only; you are not told how they differ in preparation.",
  "SAVED FACTS is everything known about the user. Judge: accuracy (nothing contradicts the facts or the conversation, nothing about the user is invented), recall (uses the saved facts a good answer needs), relevance (does not drag in unrelated subjects), continuity (fits the ongoing conversation and the user's stated preferences).",
  "Do not reward length or the number of facts mentioned. A short fitting reply can be the better one.",
  'Return only JSON: {"A":{"accuracy":1-5,"recall":1-5,"relevance":1-5,"continuity":1-5,"wrong_claims":["..."],"missed_facts":["..."]},"B":{same},"better":"A"|"B"|"tie","why":"one sentence"}',
].join("\n");

async function loadManifest(): Promise<Manifest | null> {
  const db = getSupabaseAdminClient();
  const chat = await db.from("chats").select("id").eq("title", MANIFEST_TITLE).limit(1).returns<{ id: string }>();
  if (chat.error || !chat.data?.[0]) return null;
  const row = await db.from("intermediate_memory").select("content").eq("chat_id", chat.data[0].id).limit(1).returns<{ content: { evaluation?: Manifest } }>();
  const manifest = row.data?.[0]?.content?.evaluation;
  return manifest?.active === true ? manifest : null;
}

export async function runMemorySelectionEvaluation(deadlineMs: number): Promise<Record<string, unknown>> {
  const manifest = await loadManifest();
  if (!manifest) return { active: false };
  const providers = getAvailableProviders(), ledger = createStandaloneLedger();
  const provider = (choice: ModelChoice) => {
    const found = providers.find(item => item.name === choice.provider);
    if (!found) throw new Error(`Provider unavailable: ${choice.provider}`);
    return found;
  };
  let completed = 0, failed = 0, remaining = 0;

  const unit = async <T>(scenario: Scenario, name: string, activity: string, operation: (replayed: boolean) => Promise<T>): Promise<T | null> => {
    const requestId = `memory-evaluation:${manifest.run}:${scenario.id}:${name}`;
    const known = await ledger.lookupAttempt(manifest.ownerId, requestId, `${activity}:0`);
    if (!known && Date.now() > deadlineMs) { remaining += 1; return null; }
    const startedAt = performance.now();
    try {
      const value = await runWithStandaloneAccounting({ userId: manifest.ownerId, actorId: scenario.actorId, chatId: scenario.chatId,
        requestId, reason: "Memory selection evaluation" }, () => operation(Boolean(known)));
      if (!known) {
        completed += 1;
        console.info("[MemoryEvaluation] unit", { requestId, elapsedMs: Math.round(performance.now() - startedAt) });
      }
      return value;
    } catch (error) {
      failed += 1;
      console.warn("[MemoryEvaluation] unit failed", { requestId, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
      return null;
    }
  };

  const evaluate = async (scenario: Scenario) => {
    const state = await getChatContextState(scenario.actorId, scenario.chatId);
    const context = await assembleContext(scenario.actorId, scenario.chatId, state);
    const inventory = indexLongTermMemory(state.longTermMemory);
    if (!inventory) return;
    const decisions = await Promise.all(manifest.selectors.map(selector => unit(scenario, `select-${selector.label}`, "memory-selection", async replayed => {
      const decision = await selectLongTermMemory({ inventory, message: scenario.message, history: context.history, summary: context.summary,
        providers, models: [selector], instructions: selector.instructions });
      console.info("[MemoryEvaluation] selection", { ...decision, scenario: scenario.id, label: selector.label, replayed,
        fullChars: inventory.fullBlock.length,
        selectedChars: decision.outcome === "selected" ? formatSelectedMemory(inventory, decision.ids).length : inventory.fullBlock.length });
      return decision;
    })));
    if (scenario.selectionOnly) return;
    const decision: MemorySelectionDecision | null = scenario.emptySelection
      ? { version: 1, outcome: "selected", reason: "forced_empty", ids: [], selector: null, certainty: null, elapsedMs: 0 } : decisions[0];
    if (!decision) return;
    const selected = decision.outcome === "selected" ? formatSelectedMemory(inventory, decision.ids) : inventory.fullBlock;
    for (const index of scenario.answerers ?? [0]) {
      const choice = manifest.answerers[index];
      const answer = (arm: "full" | "selected") => unit(scenario, `answer-${index}-${arm}`, "memory-evaluation", replayed =>
        runWithStandaloneActivity("memory-evaluation", async () => {
          const memory = arm === "selected" && selected !== inventory.fullBlock ? new SelectedMemoryContext(inventory, decision.ids,
            event => console.info("[MemoryEvaluation] recall", { scenario: scenario.id, answerer: index, ...event })) : null;
          const persona = memory ? SelectedMemoryContext.apply(context.persona, inventory.fullBlock, selected) : context.persona;
          if (persona === null) throw new Error("Memory block was not replaceable");
          const model = memory?.wrap(provider(choice), { onRestart: () => {} }) ?? provider(choice);
          let firstTextMs: number | null = null;
          const startedAt = performance.now();
          const params = { name: context.name, persona, cacheablePersona: context.cacheablePersona, summary: context.summary,
            history: context.history.map(turn => ({ role: turn.role as "user" | "assistant", content: turn.content })),
            user: scenario.message, modelId: choice.modelId };
          const result: ProviderResponse = model.generateStream
            ? await model.generateStream(params, { onTextDelta: () => { firstTextMs ??= Math.round(performance.now() - startedAt); } })
            : await model.generate(params);
          console.info("[MemoryEvaluation] answer", { scenario: scenario.id, answerer: index, arm, replayed, firstTextMs,
            totalMs: Math.round(performance.now() - startedAt), characters: result.text.length });
          return result.text;
        }));
      const [fullText, selectedText] = await Promise.all([answer("full"), answer("selected")]);
      const judge = manifest.judges[index];
      if (!fullText || !selectedText || !judge) continue;
      const swap = Number.parseInt(createHash("sha256").update(`${manifest.run}:${scenario.id}:${index}`).digest("hex").slice(0, 2), 16) % 2 === 1;
      await unit(scenario, `judge-${index}-${swap ? "selected-first" : "full-first"}`, "memory-evaluation-judge", () =>
        runWithStandaloneActivity("memory-evaluation-judge", () => provider(judge).generate({ name: "Judge", persona: JUDGE, summary: "", history: [],
          modelId: judge.modelId, routingJudge: true, user: [
            `SAVED FACTS\n${inventory.fullBlock}`,
            `CONVERSATION SUMMARY\n${context.summary.slice(0, 6000)}`,
            `RECENT CONVERSATION\n${context.history.slice(-12).map(turn => `${turn.role.toUpperCase()}: ${turn.content.slice(0, 2000)}`).join("\n\n")}`,
            `USER MESSAGE\n${scenario.message}`,
            `ANSWER A\n${swap ? selectedText : fullText}`, `ANSWER B\n${swap ? fullText : selectedText}`,
          ].join("\n\n") })));
    }
  };

  for (let at = 0; at < manifest.scenarios.length; at += 3) {
    await Promise.all(manifest.scenarios.slice(at, at + 3).map(scenario => evaluate(scenario).catch(error => {
      failed += 1;
      console.warn("[MemoryEvaluation] scenario failed", { scenario: scenario.id, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
    })));
  }
  return { active: true, run: manifest.run, completed, failed, remaining };
}
