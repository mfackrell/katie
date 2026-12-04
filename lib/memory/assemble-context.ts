import { recentActorReactionEvents, recentReactionContext } from "@/lib/chat/message-reactions";
import { loadTaskHandoffKnowledgeContext } from "@/lib/agents/task-handoff-knowledge";
import { currentAgentTask } from "@/lib/agents/policy";
import { getDeliverableStandardInstruction, getUniversalDeliverableInstruction } from "@/lib/chat/deliverable-standard";
import { getAdaptiveResponseCompositionInstruction } from "@/lib/chat/adaptive-response-composition";
import { getChatContextState, getPendingIntermediateContext, listActorMemoryDocuments } from "@/lib/data/persistence-store";
import { MEMORY_ARCHITECTURE_GUIDE, SHORT_TERM_MESSAGE_LIMIT } from "@/lib/memory/memory-contract";
import { filterConversationalMessages, messagesFromShortTermMemory } from "@/lib/memory/short-term";
import { uniqueMessagesById } from "@/lib/memory/history-dedup";
import type { ActorRoutingProfile, Message } from "@/lib/types/chat";
import { createNeutralActorRoutingProfile } from "@/lib/router/actor-routing-profile";

interface AssembledContext {
  name: string;
  persona: string;
  cacheablePersona?: string;
  summary: string;
  history: Message[];
  shortTermMemory: Record<string, unknown>;
  actorRoutingProfile: ActorRoutingProfile;
  reviewMode: import("@/lib/collaboration/review-mode").ReviewMode;
}

type CompactLtmEntry = { key: string; value: string; source?: string; category?: string; confidence?: string };

/** Send every durable fact, but retain evidence and maintenance metadata in Supabase. */
export function formatLongTermMemoryForPrompt(memory: Record<string, unknown>): string {
  const prefix = "LONG_TERM_MEMORY:\n";
  const suffix = "\nEND_LONG_TERM_MEMORY";
  if (!Object.keys(memory).length) return `${prefix}No durable long-term memory has been stored yet.${suffix}`;
  const entries = memory.entries;
  const knownRootFields = new Set(["entries", "purpose", "version"]);
  const knownEntryFields = new Set(["key", "value", "source", "category", "confidence", "evidenceQuotes", "evidenceMessageIds", "lastConfirmedAt"]);
  // Unknown data shapes retain the old lossless representation, never a partial list.
  const compactable = Array.isArray(entries) &&
    Object.keys(memory).every(key => knownRootFields.has(key)) &&
    (memory.purpose === undefined || typeof memory.purpose === "string") &&
    entries.every(entry => entry !== null && typeof entry === "object" && !Array.isArray(entry) &&
      Object.keys(entry).every(key => knownEntryFields.has(key)) &&
      typeof entry.key === "string" && typeof entry.value === "string" &&
      ["source", "category", "confidence"].every(key => entry[key] === undefined || typeof entry[key] === "string"));
  if (!compactable) return `${prefix}${JSON.stringify(memory)}${suffix}`;
  const facts = (entries as CompactLtmEntry[]).map(entry =>
    `${entry.key} [${entry.source ?? "unverified"}|${entry.category ?? "unspecified"}|${entry.confidence ?? "unspecified"}]: ${entry.value}`);
  return `${prefix}${[
    "Labels: source|category|confidence. Assistant inferences are not user-confirmed facts.",
    ...(memory.purpose ? [`Purpose: ${memory.purpose}`] : []),
    ...(facts.length ? facts : ["No durable long-term memory entries stored."]),
  ].join("\n")}${suffix}`;
}
export type CurrentContextState = Awaited<ReturnType<typeof getChatContextState>>;

function actorInstructions(actor: CurrentContextState["actor"]): string[] {
  const managedTask = currentAgentTask();
  return actor.operatingInstructionMode === "modular" && Array.isArray(actor.operatingInstructionModules)
    ? [getUniversalDeliverableInstruction(), getAdaptiveResponseCompositionInstruction(), MEMORY_ARCHITECTURE_GUIDE,
        ...(managedTask ? [] : [actor.purpose]), ...actor.operatingInstructionModules.map(module => module.content),
        ...(managedTask ? [managedTask.snapshot.instructions] : [])]
    : [managedTask?.snapshot.instructions ?? actor.purpose, getDeliverableStandardInstruction(),
        getAdaptiveResponseCompositionInstruction(), MEMORY_ARCHITECTURE_GUIDE];
}

function memoryCorrections(longTermMemory: Record<string, unknown>): string {
  const corrections = Array.isArray(longTermMemory.entries)
    ? (longTermMemory.entries as Array<{key?: string; value?: string; lastConfirmedAt?: string}>)
        .filter(entry => entry.key?.startsWith("correction.") && typeof entry.value === "string")
        .sort((a, b) => (b.lastConfirmedAt ?? "").localeCompare(a.lastConfirmedAt ?? ""))
    : [];
  return ["AUTHORITATIVE ACTOR MEMORY CORRECTIONS (most recent first):",
    "These user-stated corrections OVERRIDE any conflicting earlier extracted facts,",
    "reference documents, and generalizations. Never revive a superseded detail.",
    ...corrections.map(entry => `CORRECTION ${entry.key}: ${entry.value}`),
    "END_AUTHORITATIVE_ACTOR_MEMORY_CORRECTIONS"].join("\n");
}

/** Already-stored conversational state is enough to begin selection. Additional
 * reference documents, reactions and pending source history still use the normal
 * assembly below, concurrently, and are all retained for the answering model. */
export function currentRoutingContext(state: CurrentContextState, chatId: string):
  Pick<AssembledContext, "persona" | "summary" | "history" | "actorRoutingProfile"> {
  if (state.chat.actorId !== state.actor.id || state.chat.id !== chatId)
    throw new Error("Routing context does not belong to this actor and conversation");
  return {
    persona: [...actorInstructions(state.actor), memoryCorrections(state.longTermMemory),
      formatLongTermMemoryForPrompt(state.longTermMemory)].join("\n\n"),
    summary: (typeof state.intermediateMemory.summary === "string" && state.intermediateMemory.summary.trim()) ||
      "No older summarized conversation context is available yet.",
    history: uniqueMessagesById(messagesFromShortTermMemory(state.shortTermMemory, chatId) ??
      filterConversationalMessages(state.recentMessages).slice(-SHORT_TERM_MESSAGE_LIMIT)),
    actorRoutingProfile: state.actor.routingProfile ?? createNeutralActorRoutingProfile(),
  };
}

export async function assembleContext(actorId: string, chatId: string, currentState?: CurrentContextState): Promise<AssembledContext> {
  const state = currentState ?? await getChatContextState(actorId, chatId);
  if (currentState && (state.actor.id !== actorId || state.chat.actorId !== actorId || state.chat.id !== chatId))
    throw new Error("Context does not belong to this actor and conversation");
  const { actor, recentMessages, shortTermMemory, intermediateMemory, longTermMemory } = state;

  const managedTask = currentAgentTask();
  const handoffKnowledge = managedTask ? await loadTaskHandoffKnowledgeContext(managedTask) : "";
  const referenceDocuments = await listActorMemoryDocuments(actorId, 20);
  const [reactionContext, reactionEvents] = await Promise.all([recentReactionContext(actorId, chatId), recentActorReactionEvents(actorId, chatId)]);
  let documentCharacters = 0;
  const referenceText = referenceDocuments
    .filter((doc) => {
      if (documentCharacters + doc.content.length > 100_000) return false;
      documentCharacters += doc.content.length;
      return true;
    })
    .map((doc) => `DOCUMENT ${doc.id} (${doc.title}; ${doc.createdAt}):\n${doc.content}`)
    .join("\n\n");
  const stmHistory =
    messagesFromShortTermMemory(shortTermMemory, chatId) ??
    filterConversationalMessages(recentMessages).slice(-SHORT_TERM_MESSAGE_LIMIT);
  const cutoff = typeof intermediateMemory.summarizedThroughCreatedAt === "string"
    ? intermediateMemory.summarizedThroughCreatedAt : null;
  // Pending older exchanges remain available even when a batch is not yet due
  // or a prior batch failed. Do not create an unacknowledged ITM-to-STM gap.
  const pending = stmHistory.length === SHORT_TERM_MESSAGE_LIMIT && stmHistory[0]?.createdAt &&
    (!cutoff || Date.parse(cutoff) < Date.parse(stmHistory[0].createdAt))
    ? await getPendingIntermediateContext(chatId, cutoff, stmHistory[0].createdAt, 120)
    : { messages: [] as Message[], truncated: false };
  const pendingHistory = filterConversationalMessages(pending.messages);
  const joinedHistory = [...pendingHistory, ...stmHistory];
  const history = uniqueMessagesById(joinedHistory);
  const deduplicated = joinedHistory.length - history.length;
  if (deduplicated > 0) {
    console.warn("[ITM Context] Duplicate message IDs removed before provider context", {
      chatId, duplicateCount: deduplicated,
    });
  }
  if (pendingHistory.length || pending.truncated) {
    console.info("[ITM Context] Pending source coverage", {
      chatId, pendingMessages: pendingHistory.length,
      uniqueMessages: history.length, truncated: pending.truncated,
    });
  }
  const summaryBase = (typeof intermediateMemory.summary === "string" && intermediateMemory.summary.trim()) ||
    "No older summarized conversation context is available yet.";
  const summary = pending.truncated
    ? summaryBase + "\n[INTERMEDIATE MEMORY COVERAGE DEGRADED: Older unsummarized messages are durably stored but exceed live context capacity; retrieve original messages when needed.]"
    : summaryBase;

  // Authoritative corrections are an explicit memory overlay, not merely an
  // old conversation transcript or another low-priority reference document.
  // Give them their own high-priority block on EVERY chat in this actor.
  const correctionsBlock = memoryCorrections(longTermMemory);

  const longTermBlock = formatLongTermMemoryForPrompt(longTermMemory);

  const actorOperatingInstructions = actorInstructions(actor);

  return {
    reviewMode: currentAgentTask()?.snapshot.reviewMode ?? actor.reviewMode ?? "adaptive",
    name: process.env.ASSISTANT_NAME || "Katie",
    cacheablePersona: actorOperatingInstructions.join("\n\n"),
    persona: [
      ...actorOperatingInstructions,
      correctionsBlock,
      longTermBlock,
      handoffKnowledge,
      reactionContext,
      reactionEvents,
      "ACTOR MEMORY REFERENCE DOCUMENTS: These are verbatim user-requested long-term records and archived historical records. The current structured long-term facts and the most recent explicit user corrections take precedence when records conflict.",
      referenceText || "(No reference documents)",
      "END_ACTOR_MEMORY_REFERENCE_DOCUMENTS",
    ].join("\n\n"),
    summary,
    history,
    shortTermMemory,
    actorRoutingProfile: actor.routingProfile ?? createNeutralActorRoutingProfile()
  };
}
