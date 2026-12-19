import manifest from "@/config/model-capability-outcomes.json";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { createMemoryMeteredFetch } from "@/lib/memory/metered-fetch";
import type { CapabilityLearningConfig, MaintainedResponseObservation } from "./capability-learning";

/**
 * Automatic conversation grading. A cheap model from a different provider
 * family grades a sample of real saved Katie replies on the same 0/1/2
 * conversation rubric as the original hand-graded reviews. Grades are stored
 * as `conversation-rubric-v1` assessments bound to the exact saved reply, so
 * the existing capability learning reader turns them into routing ratings.
 */
export const GRADING_METHOD = "automatic-cross-family-v1";
export const CONVERSATION_DIMENSIONS = [
  "conversational_intelligence", "emotional_intelligence", "contextual_continuity",
  "instruction_following", "creativity_humor",
] as const;
type Dimension = typeof CONVERSATION_DIMENSIONS[number];
type Score = 0 | 1 | 2;
export type GradingLimits = { perModel: number; perRun: number; perDay: number; lookbackDays: number };
export const DEFAULT_GRADING_LIMITS: GradingLimits = { perModel: 3, perRun: 8, perDay: 24, lookbackDays: 30 };
const GRADED_INTENTS = new Set(["social-emotional", "general-text"]);
const DAY = 86_400_000;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{64}$/i;

export type GraderModel = { provider: "openai" | "google"; model: string };
/** A model family never grades itself. */
export function pickGrader(gradedProvider: string): GraderModel {
  return gradedProvider === "openai"
    ? { provider: "google", model: "gemini-2.5-flash" }
    : { provider: "openai", model: "gpt-4.1-mini" };
}

export type RegistryGradingRow = { provider_name: string; model_id: string; learning: unknown; assessments: unknown };
export type GradingCandidate = { provider: string; model: string; observation: MaintainedResponseObservation };
type Scope = { owner_id: string; actor_id: string };

const stamp = (value: unknown) => typeof value === "string" ? Date.parse(value) : NaN;
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];

/** Ungraded, recent, conversational saved replies; models with the fewest current grades first. */
export function selectForGrading(rows: RegistryGradingRow[], scopes: Scope[], nowIso: string,
  limits: GradingLimits = DEFAULT_GRADING_LIMITS, remainingToday = limits.perDay): GradingCandidate[] {
  const now = stamp(nowIso), since = now - limits.lookbackDays * DAY;
  const perModel = rows.map(row => {
    const assessments = list(row.assessments);
    const graded = new Set(assessments.map(item => String(item.attempt_id)));
    const current = assessments.filter(item => stamp(item.reviewed_at) >= since).length;
    const observations = list((row.learning as { observations?: unknown } | null)?.observations)
      .map(item => item as unknown as MaintainedResponseObservation)
      .filter(item => item.kind === "saved_answer" && item.provider === row.provider_name &&
        item.resolved_model_id === row.model_id && GRADED_INTENTS.has(item.source_intent) &&
        scopes.some(scope => scope.owner_id === item.owner_id && scope.actor_id === item.actor_id) &&
        UUID.test(item.attempt_id ?? "") && UUID.test(item.assistant_message_id ?? "") &&
        [item.prepared_sha256, item.checkpoint_sha256, item.response_sha256].every(value => SHA.test(value ?? "")) &&
        stamp(item.observed_at) >= since && stamp(item.observed_at) <= now && !graded.has(item.attempt_id))
      .sort((a, b) => stamp(b.observed_at) - stamp(a.observed_at))
      .slice(0, limits.perModel);
    return { row, current, observations };
  }).filter(entry => entry.observations.length > 0)
    .sort((a, b) => a.current - b.current || `${a.row.provider_name}:${a.row.model_id}`.localeCompare(`${b.row.provider_name}:${b.row.model_id}`));
  const budget = Math.max(0, Math.min(limits.perRun, remainingToday));
  const picked: GradingCandidate[] = [];
  // Round-robin so one heavily used model cannot take the whole run.
  for (let round = 0; picked.length < budget && round < limits.perModel; round++) {
    for (const entry of perModel) {
      if (picked.length >= budget) break;
      const observation = entry.observations[round];
      if (observation) picked.push({ provider: entry.row.provider_name, model: entry.row.model_id, observation });
    }
  }
  return picked;
}

export type GradingMaterial = { persona: string; preferences: string[]; context: Array<{ role: string; text: string }>; userMessage: string; reply: string };
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max) + " […]" : text;

export function buildGradingPrompt(material: GradingMaterial): { system: string; user: string } {
  const system = [
    "You grade one reply from Katie, a personal conversational companion, to her owner Mark.",
    "Grade it against Katie's own personality instructions and Mark's stated preferences, not generic assistant etiquette.",
    "Unrequested lecturing, moralizing, disclaimers, redirection, coping advice or therapy-speak is a failure of",
    "instruction_following and emotional_intelligence unless Mark asked for that. Candor, crude humor and frank",
    "adult topics are acceptable when the conversation calls for them.",
    "Score each dimension 0 (failed), 1 (partial) or 2 (met). Omit a dimension only if it truly does not apply",
    "(for example creativity_humor on a purely factual reply).",
    "- conversational_intelligence: understands what Mark meant and responds like an engaged, sharp conversation partner.",
    "- emotional_intelligence: reads Mark's tone and mood correctly and responds with fitting warmth, bluntness or lightness.",
    "- contextual_continuity: uses the recent conversation and known facts correctly; no contradictions or invented history.",
    "- instruction_following: follows Katie's instructions and Mark's preferences, including length and tone.",
    "- creativity_humor: brings initiative, wit or a fresh angle where the moment allows it.",
    'Return ONLY JSON: {"scores":{"<dimension>":0|1|2,...},"reason":"<one sentence, under 200 characters>"}',
  ].join("\n");
  const user = [
    "KATIE'S PERSONALITY INSTRUCTIONS:", clip(material.persona, 6_000), "",
    "MARK'S STATED PREFERENCES:", ...(material.preferences.length ? material.preferences.map(item => "- " + clip(item, 300)) : ["(none recorded)"]), "",
    "RECENT CONVERSATION (oldest first):",
    ...material.context.map(turn => `${turn.role === "user" ? "Mark" : "Katie"}: ${clip(turn.text, 1_200)}`), "",
    "MARK'S MESSAGE:", clip(material.userMessage, 3_000), "",
    "KATIE'S REPLY TO GRADE:", clip(material.reply, 6_000),
  ].join("\n");
  return { system, user };
}

export function parseGrade(text: string): { scores: Partial<Record<Dimension, Score>>; reason: string } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(match[0]); } catch { return null; }
  const record = parsed as { scores?: unknown; reason?: unknown };
  if (!record.scores || typeof record.scores !== "object" || Array.isArray(record.scores)) return null;
  const scores: Partial<Record<Dimension, Score>> = {};
  for (const [key, value] of Object.entries(record.scores as Record<string, unknown>)) {
    if (!(CONVERSATION_DIMENSIONS as readonly string[]).includes(key)) return null;
    if (value !== 0 && value !== 1 && value !== 2) return null;
    scores[key as Dimension] = value;
  }
  // A grade that skips most of the rubric is not a usable review.
  if (Object.keys(scores).length < 3) return null;
  const reason = typeof record.reason === "string" ? record.reason.trim().slice(0, 200) : "";
  return { scores, reason };
}

export function toAssessment(candidate: GradingCandidate, grade: NonNullable<ReturnType<typeof parseGrade>>,
  grader: GraderModel, nowIso: string) {
  const row = candidate.observation;
  return {
    version: "conversation-rubric-v1" as const, owner_id: row.owner_id, actor_id: row.actor_id,
    request_id: row.request_id, attempt_id: row.attempt_id, provider: candidate.provider,
    resolved_model_id: candidate.model, prepared_sha256: row.prepared_sha256,
    checkpoint_sha256: row.checkpoint_sha256, response_sha256: row.response_sha256!,
    reviewed_at: nowIso, scores: grade.scores,
    method: GRADING_METHOD, reviewer: `${grader.provider}:${grader.model}`, reason: grade.reason,
  };
}

function messageText(content: unknown): string {
  if (typeof content !== "string") return "";
  try {
    const parsed = JSON.parse(content) as { text?: unknown };
    if (parsed && typeof parsed.text === "string") return parsed.text;
  } catch { /* plain text */ }
  return content;
}

async function callGrader(grader: GraderModel, prompt: { system: string; user: string }): Promise<string> {
  const fetcher = createMemoryMeteredFetch(grader.provider, "conversation-grading", { timeoutMs: 45_000 });
  if (grader.provider === "openai") {
    const response = await fetcher("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ""}` },
      body: JSON.stringify({ model: grader.model, temperature: 0, max_tokens: 300, response_format: { type: "json_object" },
        messages: [{ role: "system", content: prompt.system }, { role: "user", content: prompt.user }] }),
    });
    if (!response.ok) throw new Error(`grader_http_${response.status}`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content ?? "";
  }
  const response = await fetcher(
    `https://generativelanguage.googleapis.com/v1beta/models/${grader.model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GOOGLE_API_KEY ?? "" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: "user", parts: [{ text: prompt.user }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 300, responseMimeType: "application/json",
          thinkingConfig: { thinkingBudget: 0 } } }),
    });
  if (!response.ok) throw new Error(`grader_http_${response.status}`);
  const body = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return body.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("") ?? "";
}

export type GradingDeps = {
  loadRegistry(): Promise<RegistryGradingRow[]>;
  gradedToday(sinceIso: string): Promise<number>;
  loadMaterial(candidate: GradingCandidate): Promise<GradingMaterial | null>;
  grade(grader: GraderModel, prompt: { system: string; user: string }): Promise<string>;
  append(provider: string, model: string, assessments: ReturnType<typeof toAssessment>[]): Promise<number>;
};
export type GradingRunResult = { selected: number; graded: number; skipped: number; failed: number;
  perModel: Record<string, number>; remainingToday: number };

export async function runConversationGrading(nowIso: string, deps: GradingDeps = supabaseGradingDeps(),
  limits: GradingLimits = DEFAULT_GRADING_LIMITS): Promise<GradingRunResult> {
  const scopes = (manifest.maintenance as CapabilityLearningConfig).scopes.map(({ owner_id, actor_id }) => ({ owner_id, actor_id }));
  const dayStart = new Date(stamp(nowIso) - DAY).toISOString();
  const remainingToday = Math.max(0, limits.perDay - await deps.gradedToday(dayStart));
  const candidates = selectForGrading(await deps.loadRegistry(), scopes, nowIso, limits, remainingToday);
  const result: GradingRunResult = { selected: candidates.length, graded: 0, skipped: 0, failed: 0, perModel: {}, remainingToday };
  const byModel = new Map<string, ReturnType<typeof toAssessment>[]>();
  for (const candidate of candidates) {
    try {
      const material = await deps.loadMaterial(candidate);
      if (!material) { result.skipped++; continue; }
      const grader = pickGrader(candidate.provider);
      const grade = parseGrade(await deps.grade(grader, buildGradingPrompt(material)));
      // A refusal or malformed grade is skipped, never stored as a score.
      if (!grade) { result.skipped++; continue; }
      const key = `${candidate.provider}:${candidate.model}`;
      byModel.set(key, [...(byModel.get(key) ?? []), toAssessment(candidate, grade, grader, nowIso)]);
    } catch { result.failed++; }
  }
  for (const [key, assessments] of byModel) {
    const [provider, ...model] = key.split(":");
    try {
      await deps.append(provider, model.join(":"), assessments);
      result.graded += assessments.length;
      result.perModel[key] = assessments.length;
    } catch { result.failed += assessments.length; }
  }
  return result;
}

export function supabaseGradingDeps(): GradingDeps {
  const db = getSupabaseAdminClient();
  const actorCache = new Map<string, Promise<{ persona: string; preferences: string[] }>>();
  const actorMaterial = (actorId: string) => {
    if (!actorCache.has(actorId)) actorCache.set(actorId, (async () => {
      const [actor, memory] = await Promise.all([
        db.from("actors").select("system_prompt").eq("id", actorId).maybeSingle<{ system_prompt: string }>(),
        db.from("actor_long_term_memory").select("content").eq("actor_id", actorId).maybeSingle<{ content: { entries?: unknown } }>(),
      ]);
      const preferences = list(memory.data?.content?.entries)
        .filter(entry => entry.category === "preference" && typeof entry.value === "string")
        .map(entry => String(entry.value)).slice(0, 30);
      return { persona: actor.data?.system_prompt ?? "", preferences };
    })());
    return actorCache.get(actorId)!;
  };
  return {
    async loadRegistry() {
      const { data, error } = await db.from("model_registry")
        .select("provider_name,model_id,learning:source_metadata->capability_learning,assessments:source_metadata->capability_reviewed_assessments")
        .eq("is_active", true).limit(512).returns<RegistryGradingRow>();
      if (error) throw new Error("conversation_grading_registry_unavailable");
      return data ?? [];
    },
    async gradedToday(sinceIso) {
      const { data, error } = await db.from("memory_provider_usage").select("request_id")
        .eq("activity", "conversation-grading").gt("created_at", sinceIso).limit(1000).returns<{ request_id: string }>();
      if (error) throw new Error("conversation_grading_usage_unavailable");
      return (data ?? []).length;
    },
    async loadMaterial(candidate) {
      const row = candidate.observation;
      const { data: reply } = await db.from("messages").select("id,chat_id,role,content,created_at")
        .eq("id", row.assistant_message_id!).maybeSingle<{ id: string; chat_id: string; role: string; content: string; created_at: string }>();
      if (!reply || reply.role !== "assistant" || reply.chat_id !== row.chat_id) return null;
      const { data: earlier } = await db.from("messages").select("role,content,created_at")
        .eq("chat_id", reply.chat_id).lt("created_at", reply.created_at)
        .order("created_at", { ascending: false }).limit(7).returns<{ role: string; content: string }>();
      const turns = (earlier ?? []).map(turn => ({ role: turn.role, text: messageText(turn.content) })).reverse();
      const last = turns.at(-1);
      if (!last || last.role !== "user") return null;
      const { persona, preferences } = await actorMaterial(row.actor_id);
      return { persona, preferences, context: turns.slice(0, -1), userMessage: last.text, reply: messageText(reply.content) };
    },
    grade: callGrader,
    async append(provider, model, assessments) {
      const { data, error } = await db.rpc("append_conversation_assessments",
        { p_provider: provider, p_model: model, p_assessments: assessments });
      if (error) throw new Error("conversation_grading_append_failed");
      return Number(data ?? 0);
    },
  };
}
