"use client";

import { useEffect, useRef, useState } from "react";
import { ownerConversationHeaders } from "@/lib/tools/browser-owner-session";
import { SelfToolsOwnerSession } from "@/components/self-tools-owner-session";

type Model = { provider: string; modelId: string; label?: string };
type Configuration = {
  models: Model[];
  fixtures: { id: string; label: string }[];
  maxSpendingMicrousd: string;
};
type Scope = { actorId: string; chatId: string };
type Conversation = { id: string; actorId: string; title: string };
type Plan = Scope & {
  requestId: string;
  planHash: string;
  models: Model[];
  fixtureIds: string[];
  spendingLimitMicrousd: string;
  submitted?: boolean;
  recoverySourceRequestId?: string;
};
type Preview = {
  requestId: string;
  planHash: string;
  reservedMicrousd: string;
  spendingLimitMicrousd: string;
  blockers: string[];
  recovery?: { sourceRequestId: string; sourcePlanHash: string; sourcePacketSha256: string; settledMicrousd: string; originalLimitMicrousd: string; receiptBindingsSha256: string };
  calls: { fixtureId: string; provider: string; modelId: string; reservedMicrousd: string }[];
};
const endpoint = "/api/internal/model-registry/evaluate";
const savedKey = "katie.modelEvaluation.v1";
const field = "w-full rounded-lg border border-white/20 bg-zinc-900 p-3 text-white";
const button = "min-h-11 rounded-lg border border-white/20 px-4 py-2 hover:bg-white/10 disabled:opacity-40";
function dollars(value: string) {
  return /^\d+$/.test(value) ? `$${(Number(value) / 1_000_000).toFixed(6)}` : "Unavailable";
}
async function request(query: string, body?: unknown) {
  const headers = await ownerConversationHeaders();
  if (!headers.Authorization) throw new Error("Sign in to Katie as the owner to compare models.");
  const response = await fetch(endpoint + query, {
    method: body ? "POST" : "GET", headers, cache: "no-store",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Evaluation request failed (${response.status}).`);
  return data;
}
function modelKey(model: Model) { return `${model.provider}:${model.modelId}`; }
function sameScope(left: Scope, right: Scope) { return left.actorId === right.actorId && left.chatId === right.chatId; }
function planMatches(plan: Plan, scope: Scope | null, choices: readonly string[], fixtures: readonly string[]) {
  return Boolean(scope && sameScope(plan, scope) && plan.models.length === choices.length &&
    plan.models.every((model, index) => modelKey(model) === choices[index]) &&
    plan.fixtureIds.length === fixtures.length && plan.fixtureIds.every(id => fixtures.includes(id)));
}
function savedPlan(): Plan | null {
  try {
    const raw = window.localStorage.getItem(savedKey);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Plan;
    if (typeof saved.actorId === "string" && typeof saved.chatId === "string" &&
        typeof saved.requestId === "string" && saved.requestId.length > 0 &&
        typeof saved.planHash === "string" && /^[a-f0-9]{64}$/.test(saved.planHash) &&
        Array.isArray(saved.models) && saved.models.length === 2 && saved.models.every(model => model &&
          typeof model.provider === "string" && model.provider.length > 0 && typeof model.modelId === "string" && model.modelId.length > 0) &&
        Array.isArray(saved.fixtureIds) && saved.fixtureIds.length > 0 && saved.fixtureIds.every(id => typeof id === "string" && id.length > 0) &&
        new Set(saved.fixtureIds).size === saved.fixtureIds.length && new Set(saved.models.map(modelKey)).size === 2 &&
        typeof saved.spendingLimitMicrousd === "string" && /^\d+$/.test(saved.spendingLimitMicrousd) &&
        (saved.recoverySourceRequestId === undefined || typeof saved.recoverySourceRequestId === "string" && saved.recoverySourceRequestId.length > 0 && saved.recoverySourceRequestId !== saved.requestId)) return saved;
  } catch { /* Invalid local preferences cannot authorize execution. */ }
  return null;
}
function quoteMatches(data: Preview, models: Model[], fixtures: string[], limit: string) {
  if (data.blockers.length) return false;
  const expected = new Set(fixtures.flatMap(id => models.map(model => `${id}:${modelKey(model)}`)));
  const actual = Array.isArray(data.calls) ? data.calls.map(call => `${call.fixtureId}:${modelKey(call)}`) : [];
  return data.spendingLimitMicrousd === limit && typeof data.requestId === "string" &&
    /^[a-f0-9]{64}$/.test(data.planHash) && /^\d+$/.test(data.reservedMicrousd) &&
    BigInt(data.reservedMicrousd) <= BigInt(limit) &&
    actual.length === expected.size && new Set(actual).size === expected.size && actual.every(key => expected.has(key));
}
function statusOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("status" in value)) return null;
  return typeof value.status === "string" ? value.status : null;
}
function scopeQuery(scope: Scope, requestId?: string) {
  return `?${new URLSearchParams({ actorId: scope.actorId, chatId: scope.chatId, ...(requestId ? { requestId } : {}) })}`;
}

/** Owner-triggered evaluations use the existing accounted workflow and spending limits. */
export function ModelEvaluationPanel() {
  const [opened, setOpened] = useState(false);
  const [scope, setScope] = useState<Scope | null>(null);
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [choices, setChoices] = useState<[string, string]>(["", ""]);
  const [fixtureIds, setFixtureIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [result, setResult] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [assessment, setAssessment] = useState("");
  const [savedStatus, setSavedStatus] = useState<string | null>(null);
  const matchesSaved = Boolean(plan && planMatches(plan, scope, choices, fixtureIds));
  const canRecover = Boolean(plan && configuration && !plan.recoverySourceRequestId && savedStatus === "completed" && configuration.fixtures.some(fixture => !plan.fixtureIds.includes(fixture.id)));

  async function work(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not complete the evaluation operation."); }
    finally { working.current = false; setBusy(false); }
  }
  async function loadScope(nextScope: Scope, saved = savedPlan()) {
    const data = await request(scopeQuery(nextScope)) as Configuration;
    setScope(nextScope); setConfiguration(data); setPreview(null); setResult(null); setSavedStatus(null);
    if (saved && sameScope(saved, nextScope)) {
      setPlan(saved);
      setChoices([modelKey(saved.models[0]), modelKey(saved.models[1])]);
      setFixtureIds([...saved.fixtureIds]);
      setNotice("Recovered the exact saved evaluation. Its original selections and limit are preserved.");
      try {
        const existing = await request(scopeQuery(saved, saved.requestId));
        setResult(existing); setSavedStatus(statusOf(existing));
      } catch {
        if (saved.submitted) {
          setSavedStatus("status_unavailable");
          setNotice("The submitted evaluation status is unavailable. Recover this exact request before creating another quote.");
        }
      }
    } else {
      setPlan(null); setChoices(["", ""]);
      setFixtureIds(data.fixtures.map(fixture => fixture.id));
    }
  }
  async function load() {
    const saved = savedPlan();
    let active: Scope | null = null;
    try {
      const actorId = window.localStorage.getItem("katie.activeActorId");
      const chatId = window.localStorage.getItem("katie.activeChatId");
      if (actorId && chatId) active = { actorId, chatId };
    } catch { /* The authenticated conversation picker does not rely on active browser storage. */ }
    const preferred = [active, saved].filter((candidate): candidate is Scope => candidate !== null);
    for (const candidate of preferred) {
      try { await loadScope(candidate, saved); return; }
      catch { /* Stale browser context grants no authority. Use the existing owner-scoped conversation list. */ }
    }
    const headers = await ownerConversationHeaders();
    if (!headers.Authorization) throw new Error("Sign in to Katie as the owner to compare models.");
    const response = await fetch("/api/chats", { headers, cache: "no-store" });
    if (!response.ok) throw new Error("Could not load authorized conversations.");
    const payload = await response.json() as { chats?: Conversation[] };
    if (!Array.isArray(payload.chats)) throw new Error("Authorized conversations are unavailable.");
    const available = payload.chats.filter(chat => typeof chat.id === "string" && typeof chat.actorId === "string" && typeof chat.title === "string");
    setConversations(available);
    if (!available.length) throw new Error("No authorized conversation is available for evaluation.");
    setNotice("Choose an existing conversation here. Katie will verify its evaluation scope before loading models.");
  }

  useEffect(() => { if (opened && !configuration) void work(load); }, [opened]);

  function invalidate() { setPreview(null); setNotice(""); }
  async function prepare() {
    if (!scope || !configuration) return;
    if (canRecover) throw new Error("Complete the missing fixtures using the remaining original limit instead of creating a replacement budget.");
    setPreview(null);
    if (plan && (plan.submitted || savedStatus !== null) && savedStatus !== "completed") throw new Error("Recover the saved evaluation before creating a different quote.");
    const models = choices.map(choice => configuration.models.find(model => `${model.provider}:${model.modelId}` === choice));
    if (models.some(model => !model) || choices[0] === choices[1] || !fixtureIds.length)
      throw new Error("Choose two different models and at least one conversation fixture.");
    const selectedModels = (models as Model[]).map(({ provider, modelId }) => ({ provider, modelId }));
    const data = await request("", { ...scope, operation: "preview", models: selectedModels,
      fixtureIds, spendingLimitMicrousd: configuration.maxSpendingMicrousd }) as Preview;
    if (!data.blockers.length) {
      if (!quoteMatches(data, selectedModels, fixtureIds, configuration.maxSpendingMicrousd)) throw new Error("The returned quote does not match the exact selected models, fixtures and limit. No evaluation was started.");
      const nextPlan: Plan = { ...scope, requestId: data.requestId, planHash: data.planHash,
        models: selectedModels, fixtureIds, spendingLimitMicrousd: data.spendingLimitMicrousd };
      // Persist the admitted request identity before any paid execution. A retry
      // uses this identity; it cannot silently create a replacement budget.
      window.localStorage.setItem(savedKey, JSON.stringify(nextPlan));
      setPlan(nextPlan); setSavedStatus(null);
    }
    // Publish the runnable quote only after its exact request identity was
    // saved. A failed storage write must never pair a new quote with an older
    // runnable plan that happens to remain in component state.
    setPreview(data); setResult(null);
  }
  async function prepareRemaining() {
    if (!plan || !scope || !configuration || !canRecover || !sameScope(plan, scope)) throw new Error("A completed original partial comparison is required.");
    setPreview(null);
    const missing = configuration.fixtures.filter(fixture => !plan.fixtureIds.includes(fixture.id)).map(fixture => fixture.id);
    const data = await request("", { ...scope, operation: "preview", recoverySourceRequestId: plan.requestId }) as Preview;
    const binding = data.recovery;
    if (!binding || binding.sourceRequestId !== plan.requestId || binding.sourcePlanHash !== plan.planHash ||
        binding.originalLimitMicrousd !== plan.spendingLimitMicrousd || !/^\d+$/.test(binding.settledMicrousd) ||
        !/^[a-f0-9]{64}$/.test(binding.sourcePacketSha256) || !/^[a-f0-9]{64}$/.test(binding.receiptBindingsSha256) ||
        BigInt(binding.settledMicrousd) >= BigInt(plan.spendingLimitMicrousd) ||
        data.spendingLimitMicrousd !== (BigInt(plan.spendingLimitMicrousd) - BigInt(binding.settledMicrousd)).toString() ||
        data.requestId === plan.requestId) throw new Error("The residual quote is not bound to the original comparison and its remaining limit.");
    if (!data.blockers.length) {
      if (!quoteMatches(data, plan.models, missing, data.spendingLimitMicrousd)) throw new Error("The residual quote does not match the original models and missing fixtures.");
      const nextPlan: Plan = { ...scope, requestId: data.requestId, planHash: data.planHash, models: plan.models,
        fixtureIds: missing, spendingLimitMicrousd: data.spendingLimitMicrousd, recoverySourceRequestId: plan.requestId };
      window.localStorage.setItem(savedKey, JSON.stringify(nextPlan));
      setPlan(nextPlan); setChoices([modelKey(nextPlan.models[0]), modelKey(nextPlan.models[1])]); setFixtureIds(missing);
      setSavedStatus(null); setResult(null);
    }
    setPreview(data);
  }
  async function run() {
    if (!plan || !planMatches(plan, scope, choices, fixtureIds)) throw new Error("The saved evaluation does not match the selected models and fixtures.");
    if (preview && (preview.blockers.length || preview.requestId !== plan.requestId || preview.planHash !== plan.planHash ||
        !quoteMatches(preview, plan.models, plan.fixtureIds, plan.spendingLimitMicrousd))) throw new Error("Refresh the exact quote before running.");
    if (savedStatus === "completed") throw new Error("This evaluation is already completed.");
    // Persist submission state before dispatch; a lost response must not turn
    // into a new, separately budgeted evaluation after a reload.
    const submittedPlan = { ...plan, submitted: true };
    window.localStorage.setItem(savedKey, JSON.stringify(submittedPlan));
    setPlan(submittedPlan); setSavedStatus("submitted");
    const response = await request("", { ...plan, operation: "run" });
    setResult(response); setSavedStatus(statusOf(response) ?? "status_unavailable");
    setNotice("Evaluation returned. Read its saved status and independent assessments before accepting ratings.");
  }
  async function refresh() {
    if (!plan) return;
    const response = await request(scopeQuery(plan, plan.requestId));
    setResult(response); setSavedStatus(statusOf(response));
  }
  async function recordAssessment(sourceRequestId?: string) {
    if (!plan) return;
    const packet: unknown = JSON.parse(assessment);
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) throw new Error("Paste an independent assessment object.");
    const response = await request("", { ...packet, actorId: plan.actorId, chatId: plan.chatId,
      operation: "assess", sourceRequestId: sourceRequestId ?? plan.requestId });
    setResult(response); setAssessment("");
    setNotice("Assessment recorded. Its answer hashes, rubric checks and assessor provenance remain available for review.");
  }

  return <details className="border-b border-white/10 py-5" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Model evaluations</summary>
    <p className="mt-3 text-sm leading-6 text-zinc-400">
      Compare two models using identical Katie instructions and conversation fixtures. The displayed limit covers the whole comparison, and all calls remain in Katie’s existing accounting. Responses need independent assessment before they establish capability ratings.
    </p>
    {opened && <div className="mt-4 space-y-4">
      {!configuration && <><SelfToolsOwnerSession /><button type="button" className={button} disabled={busy} onClick={() => void work(load)}>Load owner evaluation settings</button>
        {!!conversations.length && <label className="block space-y-2 text-sm"><span>Evaluation conversation</span>
          <select className={field} value="" disabled={busy} onChange={event => {
            const chat = conversations.find(row => row.id === event.target.value);
            if (chat) void work(() => loadScope({ actorId: chat.actorId, chatId: chat.id }));
          }}>
            <option value="">Choose an authorized conversation</option>
            {conversations.map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
          </select>
        </label>}</>}
      {configuration && <>
        <p className="text-sm">Maximum for the entire evaluation: <strong>{dollars(configuration.maxSpendingMicrousd)}</strong>. Previewing prices does not call the models.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {([0, 1] as const).map(index => <label key={index} className="space-y-2 text-sm">
            <span>Comparison model {index + 1}</span>
            <select className={field} value={choices[index]} disabled={busy} onChange={event => {
              const next: [string, string] = [...choices]; next[index] = event.target.value; setChoices(next); invalidate();
            }}>
              <option value="">Choose an eligible model</option>
              {configuration.models.map(model => <option key={`${model.provider}:${model.modelId}`} value={`${model.provider}:${model.modelId}`}>
                {model.label ?? `${model.provider} · ${model.modelId}`}
              </option>)}
            </select>
          </label>)}
        </div>
        <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Conversation fixtures — {fixtureIds.length} of {configuration.fixtures.length} selected ({fixtureIds.length * 2} model calls)</legend>
          <button type="button" className={button} disabled={busy || fixtureIds.length === configuration.fixtures.length} onClick={() => { setFixtureIds(configuration.fixtures.map(fixture => fixture.id)); invalidate(); }}>Select all fixtures</button>
          {fixtureIds.length < configuration.fixtures.length && <p className="text-sm text-amber-200">Partial evaluation. Not included: {configuration.fixtures.filter(fixture => !fixtureIds.includes(fixture.id)).map(fixture => fixture.label).join("; ")}</p>}
          {configuration.fixtures.map(fixture => <label key={fixture.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={busy} checked={fixtureIds.includes(fixture.id)} onChange={event => {
              setFixtureIds(current => event.target.checked ? [...current, fixture.id] : current.filter(id => id !== fixture.id)); invalidate();
            }} />{fixture.label}
          </label>)}
        </fieldset>
        <button type="button" className={button} disabled={busy || canRecover || !choices[0] || !choices[1] || choices[0] === choices[1] || !fixtureIds.length} onClick={() => void work(prepare)}>Preview evaluation and cost</button>
        {canRecover && <button type="button" className={button} disabled={busy} onClick={() => void work(prepareRemaining)}>Preview only missing fixtures using remaining original limit</button>}
      </>}
      {preview && <div className="space-y-3 rounded-lg border border-white/15 p-4">
        <p>Reserved maximum: <strong>{dollars(preview.reservedMicrousd)}</strong> within {dollars(preview.spendingLimitMicrousd)} total.</p>
        {preview.recovery && <p className="text-sm">Original limit {dollars(preview.recovery.originalLimitMicrousd)}; already settled {dollars(preview.recovery.settledMicrousd)}; only missing fixtures, with original frozen instructions and remaining authorization.</p>}
        {plan && matchesSaved && preview.requestId === plan.requestId && preview.planHash === plan.planHash && <p className="text-sm">Exact quote: {plan.models.map(modelKey).join(" / ")} · {plan.fixtureIds.length} fixtures · {plan.fixtureIds.length * plan.models.length} calls.</p>}
        {!!preview.blockers.length && <ul className="list-disc pl-5 text-sm text-amber-200">{preview.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul>}
        {!preview.blockers.length && <button type="button" className={button} disabled={busy || !plan || !matchesSaved || preview.requestId !== plan.requestId || preview.planHash !== plan.planHash || savedStatus === "completed"} onClick={() => void work(run)}>Run this evaluation within the displayed limit</button>}
      </div>}
      {plan && <div className="space-y-3">
        <p className="text-sm text-zinc-400">Saved evaluation: {plan.models.map(model => model.modelId).join(" / ")} · {plan.fixtureIds.length} fixtures · {plan.fixtureIds.length * plan.models.length} calls · {dollars(plan.spendingLimitMicrousd)} original limit. {savedStatus && `Status: ${savedStatus}.`}</p>
        <div className="flex flex-wrap gap-3">
        <button type="button" className={button} disabled={busy} onClick={() => void work(refresh)}>Check saved evaluation</button>
        {!preview && savedStatus !== "completed" && <button type="button" className={button} disabled={busy || !matchesSaved} onClick={() => void work(run)}>Resume exact saved evaluation within its original limit</button>}
        </div>
      </div>}
      {busy && <p role="status" className="text-sm">Working on the evaluation… Closing this panel does not cancel an admitted model call.</p>}
      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {result !== null && <details open><summary className="cursor-pointer font-medium">Saved evaluation results and evidence</summary>
        <pre className="mt-3 max-h-[36rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-4 text-xs">{JSON.stringify(result, null, 2)}</pre>
      </details>}
      {plan && <details><summary className="cursor-pointer text-sm font-medium">Record an independent assessment</summary>
        <p className="my-3 text-sm text-zinc-400">Assess anonymized responses against the saved checklist. The assessment must identify its reviewer, quote supporting evidence and mark unassessed checks explicitly. Reviewer identity is owner-attested unless supported by a provider receipt.</p>
        <label className="block space-y-2 text-sm"><span>Independent assessment JSON</span>
          <textarea className={`${field} font-mono text-xs`} rows={8} value={assessment} disabled={busy}
            onChange={event => setAssessment(event.target.value)} />
        </label>
        <button type="button" className={`${button} mt-3`} disabled={busy || !assessment.trim()}
          onClick={() => void work(() => recordAssessment())}>Record assessment for the saved evaluation</button>
        {plan.recoverySourceRequestId && <button type="button" className={`${button} mt-3`} disabled={busy || !assessment.trim()}
          onClick={() => void work(() => recordAssessment(plan.recoverySourceRequestId))}>Record assessment for the original evaluation</button>}
      </details>}
    </div>}
  </details>;
}
