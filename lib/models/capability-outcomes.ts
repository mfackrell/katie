import { createHash } from "node:crypto";
import manifest from "@/config/model-capability-outcomes.json";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getAccountingScope } from "@/lib/standalone-accounting/context";
import { canonicalJson } from "@/lib/standalone-accounting/estimate";
import { CAPABILITY_DIMENSIONS, ratingFromFraction, type CapabilityDimension,
  type CapabilityRating, type CapabilityRatingSource } from "./capability-ratings";

type JsonRecord = Record<string, unknown>;
const object = (value: unknown): JsonRecord => value && typeof value === "object" && !Array.isArray(value)
  ? value as JsonRecord : {};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => hash(canonicalJson(value));
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const sha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** A reviewed source selector, not a claim that an outcome is verified. The
 * maintenance reader must resolve its durable records and reproduce the score.
 * No private message/answer body is committed in this manifest. */
export type ReviewedCapabilityOutcome = {
  id: string;
  provider: string;
  model_id: string;
  resolved_model_id: string;
  dimension: CapabilityDimension;
  owner_id: string;
  actor_id: string;
  chat_id: string;
  request_id: string;
  observed_at: string;
  task_scope: string;
  response_sha256: string;
  response_attempt_key: string;
  prepared_sha256: string;
  checkpoint_sha256: string;
  runtime_configuration: JsonRecord;
} & ({
  kind: "review_checks";
  review_audit_sha256: string;
  rubric: string;
  check_ids: string[];
  passed: number;
} | {
  kind: "numeric_user_feedback";
  feedback_message_id: string;
  feedback_text_sha256: string;
  value: number;
});
export type CapabilityOutcomeManifest = {version: string; updates: ReviewedCapabilityOutcome[]};
type OutcomeReceipt = {
  version: string;
  descriptor: ReviewedCapabilityOutcome;
  descriptor_sha256: string;
  rating: CapabilityRating;
  verified_at: string;
};
type SourceRecords = {workflow: unknown; attempt: unknown; request: unknown; feedback?: unknown; previousMessage?: unknown};

/** Only non-content generation settings are projected. The prepared-request
 * hash binds the full original runtime, including settings not listed here. */
export function outcomeRuntimeConfiguration(prepared: unknown): JsonRecord {
  const payload = object(object(prepared).payload);
  const generation = object(payload.generationConfig ?? payload.config);
  const reasoning = object(payload.reasoning), thinking = object(payload.thinking);
  const googleThinking = object(generation.thinkingConfig);
  const fields: JsonRecord = {
    effort: payload.reasoning_effort ?? reasoning.effort ?? object(payload.output_config).effort ?? googleThinking.thinkingLevel,
    thinking_budget: thinking.budget_tokens ?? googleThinking.thinkingBudget,
    temperature: payload.temperature ?? generation.temperature,
    top_p: payload.top_p ?? generation.topP,
    max_output_tokens: payload.max_output_tokens ?? payload.max_completion_tokens ?? payload.max_tokens ?? generation.maxOutputTokens,
  };
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === "effort"
    ? typeof value === "string" && /^(none|minimal|low|medium|high|xhigh|max)$/i.test(value)
    : typeof value === "number" && Number.isFinite(value)));
}

export const CAPABILITY_FEEDBACK_LABELS: Record<CapabilityDimension, string> = {
  conversational_intelligence: "Conversational intelligence", emotional_intelligence: "Emotional intelligence",
  contextual_continuity: "Contextual continuity", reasoning_depth: "Reasoning depth", factual_accuracy: "Factual accuracy",
  creativity_humor: "Creativity and humor", coding_debugging: "Coding and debugging",
  mathematical_analysis: "Mathematical and analytical ability", instruction_following: "Instruction following",
  reliability: "Reliability", response_speed: "Response speed", cost_efficiency: "Cost efficiency",
};

function textMessage(content: unknown): string | undefined {
  if (typeof content !== "string") return undefined;
  try { const parsed = JSON.parse(content); if (typeof parsed?.text === "string") return parsed.text; }
  catch { /* Ordinary message text is not JSON. */ }
  return content;
}

/** Text must reproduce the COMPLETE provider receipt, including streaming
 * terminal events. Truncated streams, tools/media and unfamiliar formats stay
 * unknown. This is an attribution reader, never a provider retry. */
export function capabilityOutcomeReceiptText(checkpoint: unknown): string | undefined {
  const cp = object(checkpoint);
  if (cp.status !== 200 || typeof cp.body !== "string") return undefined;
  let response: JsonRecord;
  try { response = object(JSON.parse(cp.body)); } catch {
    const events: JsonRecord[] = [];
    let done = false;
    for (const block of cp.body.replace(/\r\n/g,"\n").split("\n\n")) {
      const data = block.split("\n").filter(line=>line.startsWith("data:"))
        .map(line=>line.slice(5).trimStart()).join("\n");
      if (!data) continue;
      if (data === "[DONE]") {done=true;continue;}
      try { const event=object(JSON.parse(data)); if (!Object.keys(event).length || event.error || event.type === "error") return undefined; events.push(event); }
      catch { return undefined; }
    }
    if (!events.length) return undefined;
    const terminal=events.filter(event=>event.type === "response.completed");
    if (terminal.length === 1) {
      if (events.some(event=>["response.failed","response.incomplete"].includes(String(event.type)))) return undefined;
      const final=object(terminal[0].response);
      if (final.status !== "completed") return undefined;
      return capabilityOutcomeReceiptText({status:200,body:JSON.stringify(final)});
    }
    if (events.some(event=>event.type === "message_start")) {
      if (!events.some(event=>event.type === "message_stop") || !events.some(event=>event.type === "message_delta" &&
          ["end_turn","stop_sequence"].includes(String(object(event.delta).stop_reason)))) return undefined;
      let text="";
      for (const event of events) {
        if (event.type === "content_block_start") {
          const part=object(event.content_block);
          if (!["text","thinking","redacted_thinking"].includes(String(part.type))) return undefined;
          if (part.type === "text") {if (typeof part.text !== "string") return undefined; text+=part.text;}
        }
        if (event.type === "content_block_delta" && object(event.delta).type === "text_delta") {
          if (typeof object(event.delta).text !== "string") return undefined;
          text+=object(event.delta).text;
        }
      }
      return text || undefined;
    }
    if (events.some(event=>Array.isArray(event.choices))) {
      if (!done) return undefined;
      let text="", finished=false;
      for (const event of events) {
        if (!Array.isArray(event.choices) || event.choices.length>1) return undefined;
        if (!event.choices.length) continue; // usage-only terminal frame
        const choice=object(event.choices[0]), delta=object(choice.delta);
        if (choice.index !== 0 || delta.tool_calls || delta.function_call) return undefined;
        if (typeof delta.content === "string") text+=delta.content;
        else if (delta.content != null) return undefined;
        if (choice.finish_reason != null) {if (choice.finish_reason !== "stop") return undefined; finished=true;}
      }
      return finished && text ? text : undefined;
    }
    if (events.some(event=>Array.isArray(event.candidates))) {
      let text="", finished=false;
      for (const event of events) {
        if (!Array.isArray(event.candidates) || event.candidates.length !== 1) return undefined;
        const candidate=object(event.candidates[0]), parts=object(candidate.content).parts;
        if (candidate.finishReason != null) {if (candidate.finishReason !== "STOP") return undefined;finished=true;}
        if (parts == null && candidate.finishReason === "STOP") continue;
        if (!Array.isArray(parts) || parts.some(part=>typeof object(part).text !== "string")) return undefined;
        text+=parts.filter(part=>object(part).thought!==true).map(part=>object(part).text).join("");
      }
      return finished && text ? text : undefined;
    }
    return undefined;
  }
  if (response.error) return undefined;
  if (typeof response.output_text === "string") return response.status === "completed" ? response.output_text : undefined;
  const choices = response.choices;
  if (Array.isArray(choices) && choices.length === 1) {
    if (object(choices[0]).finish_reason !== "stop") return undefined;
    const content = object(object(choices[0]).message).content;
    return typeof content === "string" ? content : undefined;
  }
  if (Array.isArray(response.content) && ["end_turn","stop_sequence"].includes(String(response.stop_reason)) && response.content.every(item => object(item).type === "text"))
    return response.content.map(item => object(item).text).every(item => typeof item === "string")
      ? response.content.map(item => object(item).text).join("") : undefined;
  if (Array.isArray(response.output)) {
    if (response.status !== "completed") return undefined;
    const messages = response.output.filter(item => object(item).type === "message");
    if (messages.length !== 1) return undefined;
    const parts = object(messages[0]).content;
    if (Array.isArray(parts) && parts.every(item => object(item).type === "output_text" && typeof object(item).text === "string"))
      return parts.map(item => object(item).text).join("\n").trim();
  }
  if (Array.isArray(response.candidates) && response.candidates.length === 1) {
    if (object(response.candidates[0]).finishReason !== "STOP") return undefined;
    const parts = object(object(response.candidates[0]).content).parts;
    if (Array.isArray(parts) && parts.every(item => typeof object(item).text === "string"))
      return parts.filter(item => object(item).thought !== true).map(item => object(item).text).join("");
  }
  return undefined;
}

/** Only provider response identities are read; nested output-item IDs are not
 * model versions or billing receipt IDs. Conflicts remain unknown. */
export function capabilityOutcomeReceiptIdentity(checkpoint:unknown):{model:string;id:string}|undefined {
  const cp=object(checkpoint);if(cp.status!==200||typeof cp.body!=="string")return undefined;
  const roots:JsonRecord[]=[];
  try{roots.push(object(JSON.parse(cp.body)));}catch{
    for(const block of cp.body.replace(/\r\n/g,"\n").split("\n\n")){
      const data=block.split("\n").filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");
      if(!data||data==="[DONE]")continue;try{roots.push(object(JSON.parse(data)));}catch{return undefined;}
    }
  }
  const models=new Set<string>(),ids=new Set<string>();
  for(const root of roots)for(const value of [root,object(root.response),object(root.message)]){
    if(nonempty(value.model))models.add(value.model);
    if(nonempty(value.modelVersion))models.add(value.modelVersion);
    if(nonempty(value.id))ids.add(value.id);
    if(nonempty(value.responseId))ids.add(value.responseId);
  }
  return models.size===1&&ids.size===1 ? {model:[...models][0],id:[...ids][0]} : undefined;
}

function expectedRating(update: ReviewedCapabilityOutcome): CapabilityRating {
  return {
    value: update.kind === "numeric_user_feedback" ? update.value : ratingFromFraction(update.passed / update.check_ids.length)!,
    confidence: "low", evidence_ids: [update.id], source_id: `scoped:${update.id}`,
    configuration: Object.keys(update.runtime_configuration).length ? canonicalJson(update.runtime_configuration) : "receipt-bound runtime; unspecified generation settings",
    observed_at: update.observed_at, benchmark_model_version: update.resolved_model_id,
  };
}

function sourceFor(update: ReviewedCapabilityOutcome): CapabilityRatingSource {
  return {
    dimension: update.dimension, confidence: "low", url: "",
    metric: update.kind === "numeric_user_feedback" ? "Explicit user 1–10 grade; one prior response" : "Passed task-review checks; one prior response",
    method: update.kind === "numeric_user_feedback" ? "Exact explicit 1–10 source value; no polarity conversion" : "round(1 + 9 * passed / selected rubric checks)",
    scope: `Current owner, actor and conversation only. Observed ${update.observed_at.slice(0,10)}. Task: ${update.task_scope}. ${update.kind === "review_checks" ? `Rubric: ${update.rubric}. Internal evaluator, selection-biased; not independent correctness proof.` : "User judgment; subjective and selection-biased."} One observation; compare task relevance before using. Separate from public benchmark scores.`,
    configuration_caveat: "Exact saved response and prepared request verified during maintenance. One historical runtime, not an all-purpose model grade.",
  };
}

function validateDescriptor(update: ReviewedCapabilityOutcome) {
  if (!update || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(update.id) || !CAPABILITY_DIMENSIONS.includes(update.dimension) ||
      ![update.provider,update.model_id,update.resolved_model_id,update.owner_id,update.actor_id,update.chat_id,
        update.request_id,update.task_scope,update.response_attempt_key].every(nonempty) || update.task_scope.length > 240 ||
      ![update.response_sha256,update.prepared_sha256,update.checkpoint_sha256].every(sha) ||
      !Number.isFinite(Date.parse(update.observed_at)) || !update.runtime_configuration ||
      canonicalJson(outcomeRuntimeConfiguration({payload: {reasoning_effort:update.runtime_configuration.effort,
        thinking:{budget_tokens:update.runtime_configuration.thinking_budget}, temperature:update.runtime_configuration.temperature,
        top_p:update.runtime_configuration.top_p,max_output_tokens:update.runtime_configuration.max_output_tokens}})) !== canonicalJson(update.runtime_configuration))
    throw new Error("Invalid reviewed capability outcome selector");
  if (update.kind === "review_checks") {
    if (!sha(update.review_audit_sha256) || !nonempty(update.rubric) || update.rubric.length > 300 ||
        !Array.isArray(update.check_ids) || !update.check_ids.length || !update.check_ids.every(nonempty) ||
        new Set(update.check_ids).size !== update.check_ids.length || !Number.isInteger(update.passed) ||
        update.passed < 0 || update.passed > update.check_ids.length) throw new Error("Invalid reviewed numeric rubric");
  } else if (update.kind !== "numeric_user_feedback" || !nonempty(update.feedback_message_id) ||
      !sha(update.feedback_text_sha256) || !Number.isInteger(update.value) || update.value < 1 || update.value > 10)
    throw new Error("Invalid explicit numeric feedback selector");
}

/** Resolve hashes, identities and numerical outcomes from durable records. A
 * supplied verifier name, successful delivery or categorical reaction cannot pass. */
export function verifyCapabilityOutcome(update: ReviewedCapabilityOutcome, records: SourceRecords, nowIso: string): boolean {
  try {
    validateDescriptor(update);
    const workflow = object(records.workflow), attempt = object(records.attempt), request = object(records.request);
    const delivery = object(object(workflow.checkpoints)["routing-delivery-audit:v1"]);
    const scopeMatches = (row: JsonRecord) => row.owner_id === update.owner_id && row.actor_id === update.actor_id &&
      row.chat_id === update.chat_id && row.request_id === update.request_id;
    if (!scopeMatches(workflow) || workflow.status !== "completed" || delivery.provider !== update.provider ||
        ![update.model_id,update.resolved_model_id].includes(String(delivery.model)) ||
        !scopeMatches(attempt) || attempt.state !== "settled" ||
        attempt.attempt_key !== update.response_attempt_key || attempt.provider !== update.provider || attempt.model !== update.model_id ||
        (attempt.resolved_model ?? attempt.model) !== update.resolved_model_id || !nonempty(attempt.provider_receipt_id) ||
        attempt.prepared_hash !== update.prepared_sha256 || jsonHash(attempt.response_checkpoint) !== update.checkpoint_sha256 ||
        canonicalJson(outcomeRuntimeConfiguration(attempt.prepared_payload)) !== canonicalJson(update.runtime_configuration) ||
        request.status !== "completed" || request.actor_id !== update.actor_id || request.chat_id !== update.chat_id ||
        request.request_id !== update.request_id || ![update.model_id,update.resolved_model_id].includes(String(request.assistant_model)) ||
        !nonempty(request.assistant_content) ||
        hash(request.assistant_content) !== update.response_sha256 || capabilityOutcomeReceiptText(attempt.response_checkpoint) !== request.assistant_content ||
        !Number.isFinite(Date.parse(nowIso)) || Date.parse(update.observed_at) > Date.parse(nowIso)) return false;
    const prepared = object(attempt.prepared_payload);
    const frozen = {schemaVersion:prepared.schemaVersion,provider:prepared.provider,model:prepared.model,endpoint:prepared.endpoint,payload:prepared.payload};
    if (prepared.provider !== update.provider || prepared.model !== update.model_id ||
        prepared.hash !== update.prepared_sha256 || jsonHash(frozen) !== update.prepared_sha256) return false;
    const completed = request.completed_at;
    if (typeof completed !== "string" || !Number.isFinite(Date.parse(completed)) || Date.parse(completed) > Date.parse(nowIso)) return false;
    if (update.kind === "review_checks") {
      const audit = object(request.review_audit);
      if (jsonHash(audit) !== update.review_audit_sha256 || audit.finalHash !== update.response_sha256 ||
          !["approved","revised","completed_with_review_notes"].includes(String(audit.status)) ||
          object(audit.contractValidation).verdict !== "approve" || !nonempty(object(audit.reviewer).provider) ||
          !nonempty(object(audit.reviewer).modelId) || !Array.isArray(audit.reviews) ||
          completed !== update.observed_at) return false;
      const last = object(audit.reviews.at(-1));
      const review = object(last.review), checks = review.checks;
      if (last.answerHash !== update.response_sha256 || !["approve","revise"].includes(String(review.verdict)) ||
          !Array.isArray(checks) || new Set(checks.map(check => object(check).id)).size !== checks.length) return false;
      const selected = update.check_ids.map(id => checks.find(check => object(check).id === id)).map(object);
      return selected.every(check => typeof check.passed === "boolean" && nonempty(check.evidence)) &&
        selected.filter(check => check.passed === true).length === update.passed;
    }
    const feedback = object(records.feedback), previous = object(records.previousMessage);
    const text = textMessage(feedback.content);
    return feedback.id === update.feedback_message_id && feedback.role === "user" && feedback.actor_id === update.actor_id &&
      feedback.chat_id === update.chat_id && feedback.created_at === update.observed_at && Date.parse(update.observed_at) > Date.parse(completed) &&
      previous.id === request.assistant_message_id && previous.role === "assistant" && previous.actor_id === update.actor_id &&
      previous.chat_id === update.chat_id && textMessage(previous.content) === request.assistant_content &&
      typeof previous.created_at === "string" && Number.isFinite(Date.parse(previous.created_at)) &&
      Date.parse(previous.created_at) <= Date.parse(completed) && Date.parse(previous.created_at) < Date.parse(update.observed_at) &&
      typeof text === "string" && hash(text) === update.feedback_text_sha256 &&
      text.trim() === `${CAPABILITY_FEEDBACK_LABELS[update.dimension]}: ${update.value}/10`;
  } catch { return false; }
}

async function loadSourceRecords(update: ReviewedCapabilityOutcome): Promise<SourceRecords> {
  const client = getSupabaseAdminClient();
  const [workflow, attempt, request] = await Promise.all([
    client.rpc("standalone_workflow_summary", {p_owner:update.owner_id,p_request:update.request_id,p_delivery:true}),
    client.rpc("standalone_lookup_attempt", {p_owner:update.owner_id,p_request:update.request_id,p_key:update.response_attempt_key}),
    client.from("chat_requests").select("request_id,actor_id,chat_id,status,assistant_model,assistant_content,assistant_message_id,completed_at,review_audit")
      .eq("request_id",update.request_id).eq("actor_id",update.actor_id).eq("chat_id",update.chat_id).maybeSingle<JsonRecord>(),
  ]);
  if ([workflow,attempt,request].some(result => result.error)) throw new Error("capability_outcome_source_unavailable");
  const records: SourceRecords = {workflow:workflow.data,attempt:attempt.data,request:request.data};
  if (update.kind === "numeric_user_feedback") {
    const feedback = await client.from("messages").select("id,actor_id,chat_id,role,content,created_at")
      .eq("id",update.feedback_message_id).eq("actor_id",update.actor_id).eq("chat_id",update.chat_id).maybeSingle<JsonRecord>();
    if (feedback.error || !feedback.data || typeof feedback.data.created_at !== "string") throw new Error("capability_feedback_source_unavailable");
    const previous = await client.from("messages").select("id,actor_id,chat_id,role,content,created_at")
      .eq("actor_id",update.actor_id).eq("chat_id",update.chat_id).lt("created_at",feedback.data.created_at)
      .order("created_at",{ascending:false}).limit(1).returns<JsonRecord>();
    if (previous.error) throw new Error("capability_feedback_attribution_unavailable");
    records.feedback = feedback.data; records.previousMessage = previous.data?.[0];
  }
  return records;
}

/** Construction is a reviewed code/config change. The deployed endpoint never
 * accepts a caller-supplied manifest, verifier claim, score or private scope. */
export function createCapabilityOutcomeReader(reviewed: CapabilityOutcomeManifest) {
  if (!nonempty(reviewed.version) || !Array.isArray(reviewed.updates)) throw new Error("Invalid outcome manifest");
  reviewed.updates.forEach(validateDescriptor);
  if (new Set(reviewed.updates.map(update => update.id)).size !== reviewed.updates.length) throw new Error("Duplicate outcome selector");
  const updates = structuredClone(reviewed.updates);
  const byId = new Map(updates.map(update => [update.id, update]));
  const compiled = new Map(updates.map(update => {
    const rating = expectedRating(update);
    return [update.id,{rating,ratingHash:jsonHash(rating),descriptorHash:jsonHash(update),source:sourceFor(update)}];
  }));
  return {
    async refresh(provider: string, modelId: string, metadata: JsonRecord, nowIso: string,
      load: (update: ReviewedCapabilityOutcome) => Promise<SourceRecords> = loadSourceRecords): Promise<JsonRecord> {
      if (getAccountingScope()) throw new Error("Capability outcomes can only refresh outside conversational accounting");
      const observations: OutcomeReceipt[] = [], rejected: string[] = [];
      for (const update of updates.filter(item => item.provider === provider && item.model_id === modelId)) {
        try {
          if (!verifyCapabilityOutcome(update,await load(update),nowIso)) {rejected.push(update.id);continue;}
          const expected = compiled.get(update.id)!;
          observations.push({version:reviewed.version,descriptor:structuredClone(update),descriptor_sha256:expected.descriptorHash,
            rating:structuredClone(expected.rating),verified_at:nowIso});
        } catch { rejected.push(update.id); }
      }
      const previous = object(metadata.capability_rating_outcomes);
      const history = {...object(metadata.capability_rating_outcome_history)};
      // Preserve superseded or no-longer-admitted provenance without projecting
      // it as a current grade. Avoid copying every unchanged maintenance run.
      if (Array.isArray(previous.observations) && previous.observations.length &&
          (previous.version !== reviewed.version || jsonHash(previous.observations.map(row => object(row).descriptor_sha256 ?? null)) !==
            jsonHash(observations.map(row => row.descriptor_sha256))))
        history[jsonHash(previous)] = previous;
      return {...metadata,
        ...(Object.keys(history).length ? {capability_rating_outcome_history:history} : {}),
        capability_rating_outcomes:{version:reviewed.version,observations,rejected,checked_at:nowIso}};
    },
    read(provider: string, modelId: string, metadata: JsonRecord, nowIso: string): {
      ratings: Partial<Record<CapabilityDimension,CapabilityRating>>;
      sources: Record<string,CapabilityRatingSource>;
    } | undefined {
      const scope = getAccountingScope();
      if (scope?.kind !== "standalone" || !Number.isFinite(Date.parse(nowIso))) return undefined;
      const saved = object(metadata.capability_rating_outcomes);
      if (saved.version !== reviewed.version || !Array.isArray(saved.observations)) return undefined;
      const admitted = saved.observations.flatMap(raw => { try {
        const row = object(raw), descriptor = object(row.descriptor), update = byId.get(String(descriptor.id));
        const expected = compiled.get(String(descriptor.id));
        if (!update || !expected || update.provider !== provider || update.model_id !== modelId || update.owner_id !== scope.context.userId ||
            update.actor_id !== scope.context.actorId || update.chat_id !== scope.context.chatId || update.request_id === scope.context.requestId ||
            row.version !== reviewed.version || row.descriptor_sha256 !== expected.descriptorHash || jsonHash(descriptor) !== expected.descriptorHash ||
            jsonHash(row.rating) !== expected.ratingHash || typeof row.verified_at !== "string" ||
            !Number.isFinite(Date.parse(row.verified_at)) || Date.parse(row.verified_at) > Date.parse(nowIso) ||
            Date.parse(update.observed_at) > Date.parse(row.verified_at)) return [];
        return [update];
      } catch { return []; } }).sort((a,b) => Date.parse(b.observed_at)-Date.parse(a.observed_at) || a.id.localeCompare(b.id));
      const ratings: Partial<Record<CapabilityDimension,CapabilityRating>> = {};
      const sources: Record<string,CapabilityRatingSource> = {};
      for (const update of admitted) {
        if (ratings[update.dimension]) continue;
        const expected = compiled.get(update.id)!;
        const rating = structuredClone(expected.rating);
        ratings[update.dimension] = rating; sources[rating.source_id] = {...expected.source};
      }
      return Object.keys(ratings).length ? {ratings,sources} : undefined;
    },
  };
}

export const reviewedCapabilityOutcomes = createCapabilityOutcomeReader(manifest as CapabilityOutcomeManifest);
