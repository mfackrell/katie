import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getAccountingScope } from "@/lib/standalone-accounting/context";

/**
 * A-owned, read-only provenance contract for current user feedback.
 *
 * Never derive a target from the selected NEXT model. The producing model
 * must belong to a completed, saved, same-owner/actor/chat prior response.
 * This module makes no provider calls and mutates no production data.
 */
export type CurrentTurnFeedbackProvenanceV1 = Readonly<{
  version: "current-turn-feedback-v1";
  source: {
    requestId: string;
    userMessageId: string | null;
    textExcerpt: string;
    polarity: "positive" | "negative" | "ambiguous" | "none";
    dimension: "continuity" | "objective_fidelity" | "accuracy" | "user_satisfaction" | "unspecified";
    correctionExcerpt: string | null;
  };
  target:
    | { status: "attributed"; assistantMessageId: string; priorRequestId: string;
        provider: string; model: string; priorIntent: string | null;
        basis: "settled_scoped_saved_reply"; }
    | { status: "unattributed"; reason: "no_prior_completed_reply" |
        "missing_receipt" | "ambiguous_reference" | "scope_mismatch" | "not_feedback"; };
  /** Null means the objective relationship has not been source-established. */
  applicableToOngoingObjective: boolean | null;
}>;

type Polarity = CurrentTurnFeedbackProvenanceV1["source"]["polarity"];
type Dimension = CurrentTurnFeedbackProvenanceV1["source"]["dimension"];

/** Conservative, explicit assessment only; silence/continuation is never praise. */
export function classifyCurrentTurnFeedback(message: string, qualityAware = true): {
  polarity: Polarity; dimension: Dimension; correctionExcerpt: string | null;
} {
  const text = message.trim();
  const positiveWords="great|excellent|perfect|helpful|fantastic|better|nailed|improved|correct|spot on|exactly right";
  const negativeWords="terrible|awful|bad|wrong|horrible|poor|unhelpful|repetitive|repeated|repeating|missed|failed|mistake|incorrect|worse";
  // An assessment needs an answer-directed referent. A sentence such as
  // 'You said my colleague was terrible' is not criticism of Katie's answer.
  const referent="(?:\\b(?:that|this)\\s+(?:is|was|isn't|wasn't|seems|sounds)\\b|\\b(?:your|the last|the previous)\\s+(?:answer|response|reply|calculation|code|explanation|forecast|recommendation|work|analysis|summary|draft|suggestion|reasoning|tone|joke|math|logic|plan)\\b|\\byou(?=\\s+(?:are|were|got|keep|missed|misunderstood|forgot|ignored|repeated|didn't|did not|failed|nailed|improved)\\b))";
  const negation="\\b(?:not|isn't|wasn't|aren't|weren't)\\s+(?:(?:very|really|exactly|particularly|remotely|at all)\\s+)?";
  const negatedPraise=new RegExp(`${negation}(?:${positiveWords})\\b`,"gi");
  const negatedCriticism=new RegExp(`${negation}(?:${negativeWords})\\b`,"gi");
  const directed=new RegExp(referent,"i").test(text);
  const deniesPraise=directed&&negatedPraise.test(text),deniesCriticism=directed&&negatedCriticism.test(text);
  // Remove negated spans before matching positive/negative vocabulary. Mixed
  // assessments stay ambiguous; 'not correct' can never become praise.
  const affirmed=text.replace(negatedPraise,"[negated assessment]").replace(negatedCriticism,"[negated assessment]");
  const unwantedQuestions=/^why\b[\s\S]{0,32}\bdo you keep asking me\b[\s\S]{0,200}\b(?:we(?:'re| are) supposed to|i (?:asked|wanted|requested))\b/i.test(text);
  const directKatieRebuke=/^(?:please\s+)?stop being (?:so\s+)?stupid[,\s]+katie[.!?]*$/i.test(text);
  // Explicitly addressed correction of a repeated topic is feedback, even
  // without an adjective like "wrong". A bare instruction to drop something
  // is NOT necessarily criticism; preserve third-party reports as unscored.
  const rejectedRepetition=qualityAware&&(
    /^\s*(?:would|could|will) you (?:please\s+)?drop\b[\s\S]{0,120}(?:[.!?]{2,}|\b(?:already|again|i told you)\b)/i.test(text) ||
    /^\s*(?:you are[^\n.?!]{0,70}[.?!]\s*)?i said\s+you\s+(?:drop|stop)\b/i.test(text) ||
    /^\s*why (?:are|do) you (?:still |keep )?(?:bringing|bring) (?:it|that|this|the subject) up\b/i.test(text));
  const negative=deniesPraise||unwantedQuestions||directKatieRebuke||rejectedRepetition||new RegExp(`${referent}[\\s\\S]{0,110}\\b(?:${negativeWords})\\b|\\b(?:not what i (?:asked|wanted|requested)|did(?:n't| not) (?:answer|understand|follow)|stop repeating)\\b`,"i").test(affirmed);
  const positive=new RegExp(`${referent}[\\s\\S]{0,90}\\b(?:${positiveWords})\\b|\\b(?:exactly what i (?:asked|wanted)|well done|good job)\\b`,"i").test(affirmed);
  const polarity: Polarity = positive && negative ? "ambiguous" : negative ? "negative" : positive ? "positive" : deniesCriticism ? "ambiguous" : "none";
  const dimension: Dimension = polarity === "none" ? "unspecified" :
    rejectedRepetition || /\b(?:repeat|repetitive|same thing|continuity|keep asking)\b/i.test(text) ? "continuity" :
    /\b(?:initiative|objective|missed|not what i|understand|follow)\b/i.test(text) ? "objective_fidelity" :
    /\b(?:incorrect|wrong|inaccurate|fact)\b/i.test(text) ? "accuracy" : "user_satisfaction";
  return {polarity,dimension,correctionExcerpt:polarity === "none" ? null : text.slice(0,600)};
}

function unattributed(
  source: CurrentTurnFeedbackProvenanceV1["source"],
  reason: Extract<CurrentTurnFeedbackProvenanceV1["target"],{status:"unattributed"}>["reason"],
  applicableToOngoingObjective: boolean | null,
): CurrentTurnFeedbackProvenanceV1 {
  return {version:"current-turn-feedback-v1",source,target:{status:"unattributed",reason},
    applicableToOngoingObjective};
}

const explicitTopicSwitch = /^(?:\s*)(?:new topic\s*:|change of subject\s*:|switching (?:topics|gears)\s*:)/i;

/**
 * The authenticated AsyncLocalStorage scope, NOT caller-supplied IDs, controls
 * all queries. The current request's original creation time bounds the search;
 * late/resumed requests cannot accidentally attribute feedback to newer turns.
 */
export async function deriveCurrentTurnFeedbackProvenance(input: {
  message: string; userMessageId?: string | null; qualityAware?: boolean;
}): Promise<CurrentTurnFeedbackProvenanceV1 | null> {
  const scope=getAccountingScope();
  if (scope?.kind !== "standalone") return null;
  const {userId,actorId,chatId,requestId}=scope.context;
  const classified=classifyCurrentTurnFeedback(input.message,input.qualityAware===true);
  const source:CurrentTurnFeedbackProvenanceV1["source"]={
    requestId,userMessageId:input.userMessageId ?? null,
    textExcerpt:input.message.slice(0,600),
    ...classified,
  };
  const applicableToOngoingObjective=explicitTopicSwitch.test(input.message) ? false : null;
  if (classified.polarity === "none") return unattributed(source,"not_feedback",applicableToOngoingObjective);

  try {
    const db=getSupabaseAdminClient();
    // The ledger intentionally denies direct table SELECT. Use its existing
    // owner-scoped reader and validate the complete returned identity.
    const {data:currentRow,error:currentError}=await db.rpc("standalone_load_workflow",{p_owner:userId,p_request:requestId});
    const current=currentRow as {created_at?:string;owner_id?:string;actor_id?:string;chat_id?:string;request_id?:string} | null;
    if (currentError || !current?.created_at || current.owner_id!==userId || current.actor_id!==actorId || current.chat_id!==chatId || current.request_id!==requestId)
      return unattributed(source,"missing_receipt",applicableToOngoingObjective);

    // Do not skip an intervening user or an incomplete/error assistant message:
    // the critic's target must be the immediate saved predecessor.
    const {data:previousRows,error:previousError}=await db.from("messages")
      .select("id,role,content").eq("actor_id",actorId).eq("chat_id",chatId)
      .lt("created_at",current.created_at).order("created_at",{ascending:false}).limit(1);
    if (previousError) return unattributed(source,"missing_receipt",applicableToOngoingObjective);
    const previous=previousRows as Array<{id:string;role:string;content:string}> | null;
    const last=previous?.[0];
    if (!last || last.role !== "assistant")
      return unattributed(source,"no_prior_completed_reply",applicableToOngoingObjective);
    let savedModel:unknown;
    try {savedModel=(JSON.parse(last.content) as {model?:unknown}).model;} catch { /* Legacy text has no verified model identity. */ }

    const {data:priorRequestRow,error:requestError}=await db.from("chat_requests")
      .select("request_id,assistant_message_id,assistant_model,completed_at").eq("actor_id",actorId).eq("chat_id",chatId)
      .eq("assistant_message_id",last.id).eq("status","completed").maybeSingle();
    const priorRequest=priorRequestRow as {request_id?:string;assistant_message_id?:string;assistant_model?:string|null;completed_at?:string|null} | null;
    if (requestError || !priorRequest?.request_id || priorRequest.request_id === requestId)
      return unattributed(source,"missing_receipt",applicableToOngoingObjective);
    // A later-completed request cannot be the source of criticism authored before
    // it finished, even if its assistant message was persisted earlier.
    const completedAt=Date.parse(priorRequest.completed_at ?? "");
    const startedAt=Date.parse(current.created_at);
    if (!Number.isFinite(completedAt) || !Number.isFinite(startedAt) ||
        completedAt > startedAt)
      return unattributed(source,"missing_receipt",applicableToOngoingObjective);

    const {data:priorWorkflowRow,error:workflowError}=await db.rpc("standalone_load_workflow",{p_owner:userId,p_request:priorRequest.request_id});
    const priorWorkflow=priorWorkflowRow as {checkpoints?:Record<string,unknown>|null;status?:string;owner_id?:string;actor_id?:string;chat_id?:string;request_id?:string} | null;
    if (workflowError || !priorWorkflow || priorWorkflow.status!=="completed" || priorWorkflow.owner_id!==userId || priorWorkflow.actor_id!==actorId || priorWorkflow.chat_id!==chatId || priorWorkflow.request_id!==priorRequest.request_id)
      return unattributed(source,"scope_mismatch",applicableToOngoingObjective);
    const checkpoints=priorWorkflow.checkpoints as Record<string,unknown> | null;
    const audit=checkpoints?.["routing-delivery-audit:v1"];
    const attribution=audit && typeof audit==="object" ? audit as Record<string,unknown> : null;
    const provider=attribution?.provider,model=attribution?.model;
    if (typeof provider!=="string" || !provider.trim() ||
        typeof model!=="string" || !model.trim() ||
        // Three independent persisted records must agree on the producing model.
        // A stale/wrong audit must never assign praise or criticism elsewhere.
        !priorRequest.assistant_model || typeof savedModel!=="string" ||
        priorRequest.assistant_model !== model || savedModel !== model)
      return unattributed(source,"missing_receipt",applicableToOngoingObjective);
    return {
      version:"current-turn-feedback-v1",source,
      target:{status:"attributed",assistantMessageId:String(last.id),
        priorRequestId:priorRequest.request_id,provider,model,
        priorIntent:typeof attribution?.classifiedIntent==="string" ? attribution.classifiedIntent : null,
        basis:"settled_scoped_saved_reply"},
      applicableToOngoingObjective,
    };
  } catch {
    // Unavailable source records are unknown, never invented.
    return unattributed(source,"missing_receipt",applicableToOngoingObjective);
  }
}
