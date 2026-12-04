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
type Plan = Scope & {
  requestId: string;
  planHash: string;
  models: Model[];
  fixtureIds: string[];
  spendingLimitMicrousd: string;
};
type Preview = {
  requestId: string;
  planHash: string;
  reservedMicrousd: string;
  spendingLimitMicrousd: string;
  blockers: string[];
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
function scopeQuery(scope: Scope, requestId?: string) {
  return `?${new URLSearchParams({ actorId: scope.actorId, chatId: scope.chatId, ...(requestId ? { requestId } : {}) })}`;
}

/** Owner-triggered evaluations use the existing accounted workflow and spending limits. */
export function ModelEvaluationPanel() {
  const [opened, setOpened] = useState(false);
  const [scope, setScope] = useState<Scope | null>(null);
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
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

  async function work(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not complete the evaluation operation."); }
    finally { working.current = false; setBusy(false); }
  }
  async function load() {
    const actorId = window.localStorage.getItem("katie.activeActorId");
    const chatId = window.localStorage.getItem("katie.activeChatId");
    if (!actorId || !chatId) throw new Error("Open the Katie conversation you want to evaluate, then return to Settings.");
    const nextScope = { actorId, chatId };
    const data = await request(scopeQuery(nextScope)) as Configuration;
    setScope(nextScope); setConfiguration(data);
    const raw = window.localStorage.getItem(savedKey);
    if (raw) {
      try {
        const saved = JSON.parse(raw) as Plan;
        if (saved.actorId === actorId && saved.chatId === chatId && typeof saved.requestId === "string" && saved.requestId.length > 0 &&
            typeof saved.planHash === "string" && /^[a-f0-9]{64}$/.test(saved.planHash) &&
            Array.isArray(saved.models) && saved.models.length === 2 && saved.models.every(model => model &&
              typeof model.provider === "string" && model.provider.length > 0 && typeof model.modelId === "string" && model.modelId.length > 0) &&
            Array.isArray(saved.fixtureIds) && saved.fixtureIds.length > 0 && saved.fixtureIds.every(id => typeof id === "string" && id.length > 0) &&
            typeof saved.spendingLimitMicrousd === "string" && /^\d+$/.test(saved.spendingLimitMicrousd)) {
          setPlan(saved);
          setNotice("A saved evaluation is available. Check its status before starting another.");
        }
      } catch { /* Invalid local preferences cannot authorize execution. */ }
    }
  }
  useEffect(() => { if (opened && !configuration) void work(load); }, [opened]);

  function invalidate() { setPreview(null); setNotice(""); }
  async function prepare() {
    if (!scope || !configuration) return;
    const models = choices.map(choice => configuration.models.find(model => `${model.provider}:${model.modelId}` === choice));
    if (models.some(model => !model) || choices[0] === choices[1] || !fixtureIds.length)
      throw new Error("Choose two different models and at least one conversation fixture.");
    const selectedModels = (models as Model[]).map(({ provider, modelId }) => ({ provider, modelId }));
    const data = await request("", { ...scope, operation: "preview", models: selectedModels,
      fixtureIds, spendingLimitMicrousd: configuration.maxSpendingMicrousd }) as Preview;
    if (!data.blockers.length) {
      const nextPlan: Plan = { ...scope, requestId: data.requestId, planHash: data.planHash,
        models: selectedModels, fixtureIds, spendingLimitMicrousd: data.spendingLimitMicrousd };
      // Persist the admitted request identity before any paid execution. A retry
      // uses this identity; it cannot silently create a replacement budget.
      window.localStorage.setItem(savedKey, JSON.stringify(nextPlan));
      setPlan(nextPlan);
    }
    // Publish the runnable quote only after its exact request identity was
    // saved. A failed storage write must never pair a new quote with an older
    // runnable plan that happens to remain in component state.
    setPreview(data); setResult(null);
  }
  async function run() {
    if (!plan) return;
    setResult(await request("", { ...plan, operation: "run" }));
    setNotice("Evaluation returned. Read its saved status and independent assessments before accepting ratings.");
  }
  async function refresh() {
    if (!plan) return;
    setResult(await request(scopeQuery(plan, plan.requestId)));
  }
  async function recordAssessment() {
    if (!plan) return;
    const packet: unknown = JSON.parse(assessment);
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) throw new Error("Paste an independent assessment object.");
    const response = await request("", { ...packet, actorId: plan.actorId, chatId: plan.chatId,
      operation: "assess", sourceRequestId: plan.requestId });
    setResult(response); setAssessment("");
    setNotice("Assessment recorded. Its answer hashes, rubric checks and assessor provenance remain available for review.");
  }

  return <details className="border-b border-white/10 py-5" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Model evaluations</summary>
    <p className="mt-3 text-sm leading-6 text-zinc-400">
      Compare two models using identical Katie instructions and conversation fixtures. The displayed limit covers the whole comparison, and all calls remain in Katie’s existing accounting. Responses need independent assessment before they establish capability ratings.
    </p>
    {opened && <div className="mt-4 space-y-4">
      {!configuration && <><SelfToolsOwnerSession /><button type="button" className={button} disabled={busy} onClick={() => void work(load)}>Load owner evaluation settings</button></>}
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
        <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Conversation fixtures</legend>
          {configuration.fixtures.map(fixture => <label key={fixture.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={busy} checked={fixtureIds.includes(fixture.id)} onChange={event => {
              setFixtureIds(current => event.target.checked ? [...current, fixture.id] : current.filter(id => id !== fixture.id)); invalidate();
            }} />{fixture.label}
          </label>)}
        </fieldset>
        <button type="button" className={button} disabled={busy || !choices[0] || !choices[1] || choices[0] === choices[1] || !fixtureIds.length} onClick={() => void work(prepare)}>Preview evaluation and cost</button>
      </>}
      {preview && <div className="space-y-3 rounded-lg border border-white/15 p-4">
        <p>Reserved maximum: <strong>{dollars(preview.reservedMicrousd)}</strong> within {dollars(preview.spendingLimitMicrousd)} total.</p>
        {!!preview.blockers.length && <ul className="list-disc pl-5 text-sm text-amber-200">{preview.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul>}
        {!preview.blockers.length && <button type="button" className={button} disabled={busy || !plan} onClick={() => void work(run)}>Run this evaluation within the displayed limit</button>}
      </div>}
      {plan && <div className="space-y-3">
        <p className="text-sm text-zinc-400">Saved evaluation: {plan.models.map(model => model.modelId).join(" / ")} · {plan.fixtureIds.length} fixtures · {dollars(plan.spendingLimitMicrousd)} original limit.</p>
        <div className="flex flex-wrap gap-3">
        <button type="button" className={button} disabled={busy} onClick={() => void work(refresh)}>Check saved evaluation</button>
        {!preview && <button type="button" className={button} disabled={busy} onClick={() => void work(run)}>Resume saved evaluation within its original limit</button>}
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
          onClick={() => void work(recordAssessment)}>Record assessment for the saved evaluation</button>
      </details>}
    </div>}
  </details>;
}
