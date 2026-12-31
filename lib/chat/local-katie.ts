import {
  getChatContextState,
  listMemoryRecordsForActor,
  type ActorMemoryRecord,
} from "@/lib/data/persistence-store";
import {
  getKatieOperationalRealityStatement,
  getKatieReasoningExplainerStatement,
} from "@/lib/providers/operational-reality";
import { MEMORY_ARCHITECTURE_GUIDE, SHORT_TERM_MESSAGE_LIMIT } from "@/lib/memory/memory-contract";
import { filterConversationalMessages, messagesFromShortTermMemory, refreshShortTermMemory } from "@/lib/memory/short-term";
import { latestProviderSystemAudit, type StoredProviderSystemAudit } from "@/lib/chat/provider-system-audit";
import { listActorVisualReferencePointers } from "@/lib/chat/visual-continuity";

export type LocalKatieResponse = {
  text: string;
  reason: "system-prompt" | "memory" | "memory-update";
};

const SYSTEM_PROMPT_REQUEST_PATTERNS = [
  // A stored system message and a system prompt are synonyms for this command.
  /\b(?:exact|current|actual|full|show|give|display|print|reveal)\b[^\n]{0,75}\bsystem\s+(?:prompt|message|instructions?)\b/i,
  /\bwhat(?:'s| is)\s+(?:your|the|katie(?:'s)?)\s+(?:current\s+|actual\s+)?system\s+(?:prompt|message|instructions?)\s*\??\s*$/i,
  /\bsystem\s+(?:prompt|message|instructions?)\b[^\n]{0,60}\b(?:this|current|latest|previous|last)\s+(?:message|chat|actor|request|turn)\b/i,
  /\bwhat\s+(?:prompt|instructions|system\s+(?:prompt|message))\s+(?:are you|is katie)\s+(?:using|running|following|sending)\b/i,
  /\b(?:show|display|print|give|list|reveal|what(?:'s| is| are))\b[^\n]{0,80}\b(?:sent|sending|send|provided|passing)\b[^\n]{0,60}\b(?:the\s+)?(?:system\s+)?(?:message|prompt|instructions?|llm|model|provider|grok|gemini|claude|gpt)\b/i,
  /\b(?:show|display|print|give)\b[^\n]{0,65}\b(?:exact|full|actual)\b[^\n]{0,60}\b(?:outgoing|provider|model)\s+(?:prompt|payload|system\s+messages?)\b/i,
];

const MEMORY_REQUEST_PATTERNS = [
  /\bmemory (?:database|records?|state|contents?)\b/i,
  /\b(?:short[- ]term|intermediate|long[- ]term) memory\b/i,
  /\bwhat do you remember\b/i,
  /\bdo you remember\b/i,
  /\bwhat (?:did|have) i (?:tell|told|say|said) you about\b/i,
  /\bwhat do you have (?:stored|saved) about\b/i,
  /\bwhat(?:'s| is) (?:stored|saved) about\b/i,
  /\bwhat(?:'s| is| are) (?:in )?(?:your|katie(?:'s)?) memory\b/i,
  /\b(?:stored|saved) memory\b/i,
];

const MEMORY_STOP_WORDS = new Set([
  "about",
  "anything",
  "are",
  "can",
  "content",
  "contents",
  "database",
  "does",
  "have",
  "from",
  "give",
  "into",
  "katie",
  "know",
  "long",
  "memory",
  "memories",
  "record",
  "records",
  "remember",
  "remembered",
  "saved",
  "short",
  "show",
  "stored",
  "tell",
  "term",
  "that",
  "the",
  "their",
  "there",
  "these",
  "this",
  "what",
  "when",
  "where",
  "which",
  "with",
  "you",
  "your",
]);

const MEMORY_SYNONYMS: Record<string, string[]> = {
  job: ["work", "employment", "career"],
  work: ["job", "employment", "career"],
  employment: ["job", "work", "career"],
  career: ["job", "work", "employment"],
  kids: ["children", "child", "family"],
  children: ["kids", "child", "family"],
  child: ["children", "kids", "family"],
  girlfriend: ["relationship", "dating", "partner"],
  boyfriend: ["relationship", "dating", "partner"],
  partner: ["relationship", "dating", "girlfriend", "boyfriend"],
  relationship: ["dating", "partner", "girlfriend", "boyfriend"],
  house: ["home", "property", "real estate"],
  home: ["house", "property", "real estate"],
  condo: ["property", "real estate", "home"],
};

function editDistanceAtMostTwo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false;
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    if (Math.min(...next) > 2) return false;
    previous.splice(0, previous.length, ...next);
  }
  return previous[b.length] <= 2;
}

export function isSystemPromptRequest(message: string): boolean {
  // Diagnostic questions about prompt behavior are not disclosure requests.
  // Check before broad inspection patterns; an explicit display instruction
  // remains eligible through the existing matcher and typo fallback.
  if (/^\s*(?:what(?:'s| is)\s+(?:wrong|incorrect|broken|causing|the problem)\b|why\s+(?:did|do|does|would|are|were)\b|(?:please\s+)?(?:review|analyze|analyse|diagnose|evaluate|assess|critique)\b)/i.test(message) &&
      /\b(?:system\s+(?:prompt|message|instructions?)|your\s+instructions?|prompt\s+(?:behavior|design))\b/i.test(message) &&
      !/\b(?:show|display|print|reveal|dump)\s+(?:me\s+)?(?:your|the|actual|exact|full)\s+(?:system\s+|provider\s+)?(?:prompt|messages?|instructions?)\b/i.test(message)) return false;
  if (SYSTEM_PROMPT_REQUEST_PATTERNS.some(pattern => pattern.test(message))) return true;
  // A bounded typo fallback only for explicit inspection commands. Never
  // reinterpret quoted examples, negations, or general discussion as commands.
  const normalized = message.trim().toLowerCase().replace(/[?!.,]+$/g, "");
  if (/\b(?:don't|do not|never|without|not to)\s+(?:show|display|print|give|reveal)\b/.test(normalized)) return false;
  const command = /^(?:(?:please|can you|could you|would you)\s+)?(?:show|display|print|give|reveal)\s+(?:me\s+)?(?:your|the|my|current|actual|exact|full)\s+/;
  if (!command.test(normalized)) return false;
  const remainder = normalized.replace(command, "");
  const tokens = remainder.match(/[a-z]+/g) ?? [];
  if (tokens.length < 2 || tokens.length > 5) return false;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (editDistanceAtMostTwo(tokens[i], "system") &&
      (editDistanceAtMostTwo(tokens[i + 1], "prompt") ||
        editDistanceAtMostTwo(tokens[i + 1], "message"))) return true;
  }
  return false;
}

export function isExplicitMemoryCorrection(message: string): boolean {
  // A request to compare a website with a saved inspection is a live review,
  // not a request to rewrite actor memory. Explicit memory edits still win.
  if (/^\s*(?:please\s+)?(?:review|inspect|audit|evaluate|critique|assess)\b/i.test(message) &&
      /\b(?:website|site|landing page)\b|https?:\/\//i.test(message) &&
      !/\b(?:memory|remember(?:ed)?)\b/i.test(message)) return false;
  // Only explicit instructions about Katie's stored memories may write LTM.
  // A reflective question such as "would that be a failure of memory or a
  // genuine change in identity?" must never become an authoritative correction
  // merely because a generic change verb and "memory" appear nearby.
  const namedMemoryTarget =
    /\b(?:(?:your|katie(?:'s)?)\s+(?:(?:long[- ]term|short[- ]term|intermediate|saved|stored)\s+)*(?:memory|memories|recollections?)|(?:facts?|details?|statements?|information|entries?|records?)\s+you\s+(?:(?:have|had)\s+)?remember(?:ed)?|what\s+you\s+(?:(?:have|had)\s+)?(?:remember(?:ed)?|stored|saved)|(?:saved|stored)\s+(?:memory|memories|facts?|entries?|records?|details?))\b/i;
  // Excluded targets do not authorize a write. Example: "fix the memory
  // classifier bug, not Katie's stored memories" is a software request.
  const affirmativeText = message.replace(
    /\b(?:not|without|rather than|instead of)\s+(?:your|katie(?:'s)?)\s+(?:(?:long[- ]term|short[- ]term|intermediate|saved|stored|whole|entire)\s+)*(?:memory|memories)\b/gi,
    "",
  );
  if (!namedMemoryTarget.test(affirmativeText)) return false;
  const explicitInstruction =
    /^\s*(?:(?:hey|hi)\s+)?(?:katie[,!:] ?\s*)?(?:(?:please|kindly)\s+)?(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|clarify|amend|refine|adjust|reframe)\b|^\s*(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|clarify|amend|refine|adjust|reframe)\b|\b(?:i\s+(?:want|need)\s+(?:you\s+)?to|we\s+(?:need|have)\s+to|you\s+(?:need|have|must|should)\s+to|please)\s+(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|clarify|amend|refine|adjust|reframe)\b|[.!]\s*(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|clarify|amend|refine|adjust|reframe)\b|^\s*(?:your|katie(?:'s)?)\s+(?:long[- ]term\s+|short[- ]term\s+|intermediate\s+)?memor(?:y|ies)\s+is\s+(?:wrong|incorrect|inaccurate|outdated)\b/i;
  if (!explicitInstruction.test(message)) return false;
  // Ordinary correction verbs require a nearby memory reference. Clarification
  // verbs require an OWNED memory reference, so a question such as "clarify
  // what you mean by memory architecture" is not treated as a write.
  const explicitEdit = /\b(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|wrong|incorrect|not true|inaccurate)\b[^\n]{0,180}\b(?:memory|remember(?:ed)?|stored|saved)\b|\b(?:memory|remember(?:ed)?|stored|saved)\b[^\n]{0,180}\b(?:correct|change|update|revise|fix|replace|remove|delete|forget|clear|erase|wipe|purge|wrong|incorrect|inaccurate)\b/i;
  const clarifyEdit = /\b(?:clarify|clarification|amend|refine|adjust|reframe)\b[^\n]{0,180}\b(?:(?:your|the|my|its)\s+(?:(?:long[- ]term|saved|stored)\s+)?memory|facts you have remembered|what you (?:remembered|stored|saved))\b|\b(?:your|the|my|its)\s+(?:(?:long[- ]term|saved|stored)\s+)?memory\b[^\n]{0,180}\b(?:clarify|clarification|amend|refine|adjust|reframe)\b/i;
  return explicitEdit.test(message) || clarifyEdit.test(message);
}

export function isExplicitMemoryMutation(message: string): boolean {
  if (isExplicitMemoryCorrection(message)) return true;

  // Require a command and a storage destination in the same clause.
  // Descriptions like "persistent memory ... ability to write code" are chat.
  const command = /^(?:(?:hey|hi)\s+)?(?:katie[,:!]?\s+)?(?:(?:can|could|would|will)\s+you\s+|i\s+(?:want|need)\s+you\s+to\s+|you\s+(?:need to|must|should)\s+)?(?:(?:please|kindly)\s+)?(remember|memorize|retain|store|save|commit|add|put|incorporate|write)\b(.*)$/i;
  const destination = /\b(?:to|in|into)\s+(?:(?:your|my|the|katie['’]s)\s+)?(?:(?:long[- ]term|persistent|permanent)\s+)?memory\b(?=\s*(?:$|[:,—-]|that\b|for\b|as\b|and\b|please\b))/i;
  return message.split(/[.!?;\n]+/).some(part => {
    const match = command.exec(part.trim());
    if (!match) return false;
    const [, verb, rest] = match;
    if (/^(?:remember|memorize|retain)$/i.test(verb)) return true;
    if (destination.test(rest)) {
      // Bare "in memory" can also describe how software stores data.
      return !/\bin memory\b/i.test(rest) || /^\s+(?:this|that|it|these|the following)\b/i.test(rest);
    }
    return /^(?:save|store)$/i.test(verb) &&
      /\b(?:for later|for future (?:use|reference)|permanently)\b/i.test(rest);
  });
}

export function isMemoryRequest(message: string): boolean {
  const subjectIsMemory = MEMORY_REQUEST_PATTERNS.some((pattern) => pattern.test(message));
  // Mentioning "long-term memory" is not automatically an instruction to
  // dump it. Only route actual inspection questions through the local reader.
  const asksToInspect = /\b(?:show|display|print|dump|list|give|reveal|inspect|check|view|what|which|where|how much|do you remember|did you remember|what do you know)\b/i.test(message) ||
    /\b(?:is|are|have|has)\b[^\n]{0,65}\b(?:in (?:your|the) memory|stored|saved)\b/i.test(message);
  return subjectIsMemory && asksToInspect;
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function fenced(label: string, value: string): string {
  return [
    `**${label}**`,
    "~~~text",
    value || "(empty)",
    "~~~",
  ].join("\n");
}

function jsonBlock(label: string, value: unknown): string {
  return [
    `**${label}**`,
    "~~~json",
    pretty(value),
    "~~~",
  ].join("\n");
}

function normalizeQueryTerms(message: string): string[] {
  const quoted = Array.from(message.matchAll(/["“]([^"”]{2,})["”]/g))
    .map((match) => match[1].trim().toLowerCase())
    .filter(Boolean);

  const words = message
    .toLowerCase()
    .split(/[^a-z0-9_'-]+/g)
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter((word) => word.length >= 3 && !MEMORY_STOP_WORDS.has(word));

  const expanded = new Set<string>([...quoted, ...words]);
  for (const term of [...expanded]) {
    for (const synonym of MEMORY_SYNONYMS[term] ?? []) {
      expanded.add(synonym);
    }
  }

  return [...expanded];
}

type FlatMemoryValue = {
  path: string;
  value: string;
};

function flattenMemoryValue(value: unknown, path = "", rows: FlatMemoryValue[] = []): FlatMemoryValue[] {
  if (value === null || value === undefined) {
    rows.push({ path: path || "(root)", value: String(value) });
    return rows;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      rows.push({ path: path || "(root)", value: "[]" });
      return rows;
    }
    value.forEach((item, index) => flattenMemoryValue(item, `${path}[${index}]`, rows));
    return rows;
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      rows.push({ path: path || "(root)", value: "{}" });
      return rows;
    }
    entries.forEach(([key, child]) =>
      flattenMemoryValue(child, path ? `${path}.${key}` : key, rows),
    );
    return rows;
  }

  rows.push({ path: path || "(root)", value: String(value) });
  return rows;
}

function requestedLayers(message: string): Set<ActorMemoryRecord["layer"]> | null {
  const layers = new Set<ActorMemoryRecord["layer"]>();
  if (/\bshort[- ]term\b/i.test(message)) layers.add("short-term");
  if (/\bintermediate\b/i.test(message)) layers.add("intermediate");
  if (/\blong[- ]term\b/i.test(message)) layers.add("long-term");
  return layers.size > 0 ? layers : null;
}

function asksForFullMemoryDump(message: string): boolean {
  return (
    /\b(?:show|display|print|dump|list|give)\b[^\n]{0,50}\b(?:all|entire|full|memory|records?)\b/i.test(message) ||
    /\bwhat(?:'s| is| are) (?:in )?(?:your|katie(?:'s)?) memory\b/i.test(message) ||
    /\bmemory (?:database|records?|contents?)\b/i.test(message)
  );
}

function buildSystemPromptResponse(
  state: Awaited<ReturnType<typeof getChatContextState>>,
  latest: { requestId: string; snapshot: StoredProviderSystemAudit } | null,
): string {
  const canonicalHistory =
    messagesFromShortTermMemory(state.shortTermMemory, state.recentMessages[0]?.chatId ?? "local-inspection") ??
    filterConversationalMessages(state.recentMessages).slice(-SHORT_TERM_MESSAGE_LIMIT);

  const history = canonicalHistory.map((message) => ({
    role: message.role,
    content: message.content,
  }));

  return [
    "Katie handled this request locally. No external LLM was called.",
    "",
    "The actor-level system prompt stored for this chat is below. This is a stored configuration value, NOT necessarily the entire provider request:",
    "",
    fenced("actors.system_prompt", state.actor.purpose),
    "",
    "Katie's memory architecture is:",
    "",
    fenced("memory architecture", MEMORY_ARCHITECTURE_GUIDE),
    "",
    "Katie also has the following local context available before any provider is called:",
    "",
    jsonBlock("short_term_memory.content", state.shortTermMemory),
    "",
    jsonBlock("intermediate_memory.content", state.intermediateMemory),
    "",
    jsonBlock("long_term_memory.content", state.longTermMemory),
    "",
    jsonBlock("recent conversation history supplied to the generation layer", history),
    "",
    "When Katie does call an external model, the generation adapter also injects these Katie-wide instructions:",
    "",
    fenced("Katie operational instruction", getKatieOperationalRealityStatement()),
    "",
    fenced("Katie reasoning-explainer instruction", getKatieReasoningExplainerStatement()),
    "",
    "Provider adapters format these pieces differently, so there is no single universal wire-format prompt.",
    "",
    ...(latest ? [
      "**Actual last prepared generation-provider system messages (captured at the adapter immediately before its API call):**",
      `Provider: ${latest.snapshot.provider} · Model: ${latest.snapshot.model} · Endpoint: ${latest.snapshot.endpoint}`,
      `Captured: ${latest.snapshot.capturedAt} · Request: ${latest.requestId}`,
      latest.snapshot.truncated
        ? "WARNING: System text exceeded the inspection storage limit; the captured sections below are truncated."
        : "System-role text below is verbatim. It does not include user-role messages, multimodal file bytes, routing LLM prompts, or API credentials.",
      ...latest.snapshot.systemMessages.flatMap((content, index) => [
        "",
        fenced(`Actual provider system message ${index + 1}`, content),
      ]),
      ...(latest.snapshot.imagePrompt ? [
        "",
        "Exact image-generation prompt (the outgoing API body.prompt; not a system-role message):",
        fenced("Image API prompt", latest.snapshot.imagePrompt),
        latest.snapshot.contextSynthesis
          ? `Grok image context: ${JSON.stringify(latest.snapshot.contextSynthesis)}`
          : "",
      ] : []),
    ] : [
      "**Last outbound provider system-message snapshot:** Not recorded yet for this chat. Earlier calls preceded this audit feature. The stored actor prompt above is not a substitute for the actual provider payload.",
    ]),
  ].join("\n");
}

function formatMemoryRecord(record: ActorMemoryRecord): string {
  return [
    `### ${record.layer} memory · chat ${record.chatId}`,
    `Updated: ${record.updatedAt}`,
    "",
    "~~~json",
    pretty(record.content),
    "~~~",
  ].join("\n");
}

function buildMemoryResponse(message: string, records: ActorMemoryRecord[], currentChatId: string): string {
  const layers = requestedLayers(message);
  const scoped = records
    .filter((record) => !layers || layers.has(record.layer))
    .sort((a, b) => {
      const currentA = a.chatId === currentChatId || a.chatId === "actor-wide" ? 1 : 0;
      const currentB = b.chatId === currentChatId || b.chatId === "actor-wide" ? 1 : 0;
      if (currentA !== currentB) return currentB - currentA;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  if (asksForFullMemoryDump(message)) {
    if (scoped.length === 0) {
      return "I checked the memory database directly. There are no matching memory records for this actor.";
    }

    return [
      `I checked the memory database directly. I found ${scoped.length} matching record${scoped.length === 1 ? "" : "s"}. No external LLM was called.`,
      "",
      ...scoped.map(formatMemoryRecord),
    ].join("\n");
  }

  const terms = normalizeQueryTerms(message);
  if (terms.length === 0) {
    const currentRecords = scoped.filter((record) => record.chatId === currentChatId || record.chatId === "actor-wide");
    const recordsToShow = currentRecords.length ? currentRecords : scoped.slice(0, 3);
    return [
      "I checked the memory database directly. Your question did not contain a specific searchable subject, so here are the relevant memory records.",
      "",
      ...recordsToShow.map(formatMemoryRecord),
    ].join("\n");
  }

  const matches = scoped.flatMap((record) =>
    flattenMemoryValue(record.content)
      .map((entry) => {
        const haystack = `${entry.path} ${entry.value}`.toLowerCase();
        const matchedTerms = terms.filter((term) => haystack.includes(term));
        return {
          record,
          entry,
          matchedTerms,
          score: matchedTerms.length,
        };
      })
      .filter((match) => match.score > 0),
  );

  matches.sort((a, b) => {
    if (a.record.chatId === currentChatId && b.record.chatId !== currentChatId) return -1;
    if (a.record.chatId !== currentChatId && b.record.chatId === currentChatId) return 1;
    if (a.score !== b.score) return b.score - a.score;
    return b.record.updatedAt.localeCompare(a.record.updatedAt);
  });

  if (matches.length === 0) {
    return [
      "I checked the memory database directly and did not find a stored memory entry matching that question.",
      "",
      `Search terms: ${terms.join(", ")}`,
      `Records checked: ${scoped.length}`,
      "",
      "No external LLM was called.",
    ].join("\n");
  }

  const topMatches = matches.slice(0, 20);
  const lines = topMatches.map(({ record, entry }) =>
    `- **${record.layer} · chat ${record.chatId} · ${entry.path}:** ${entry.value}`,
  );

  return [
    "I checked the memory database directly. These are the matching stored values:",
    "",
    ...lines,
    "",
    `Matched ${matches.length} stored value${matches.length === 1 ? "" : "s"} across ${scoped.length} memory record${scoped.length === 1 ? "" : "s"}.`,
    "No external LLM was called.",
  ].join("\n");
}

export async function resolveLocalKatieResponse(params: {
  actorId: string;
  chatId: string;
  message: string;
}): Promise<LocalKatieResponse | null> {
  // Write intent must win over inspection, even when the request says "long-term memory".
  if (isExplicitMemoryMutation(params.message)) {
    return { reason: "memory-update", text: "" };
  }

  if (isSystemPromptRequest(params.message)) {
    await refreshShortTermMemory(params.actorId, params.chatId);
    const state = await getChatContextState(params.actorId, params.chatId);
    return {
      reason: "system-prompt",
      text: buildSystemPromptResponse(state, await latestProviderSystemAudit(params.actorId, params.chatId)),
    };
  }

  if (isMemoryRequest(params.message)) {
    await refreshShortTermMemory(params.actorId, params.chatId);
    const records = await listMemoryRecordsForActor(params.actorId);
    const layers = requestedLayers(params.message);
    let visualIndexWarning = "";
    if (!layers || layers.has("long-term")) {
      try {
        const visualReferences = await listActorVisualReferencePointers(params.actorId);
        if (visualReferences.length) {
          records.push({
            layer: "long-term", actorId: params.actorId, chatId: "actor-wide",
            content: { imageReferences: visualReferences },
            updatedAt: visualReferences[0].updated_at,
          });
        }
      } catch (error) {
        visualIndexWarning = "The actor-wide visual-image index could not be inspected; this is not evidence that it is empty.";
        console.warn("[VisualLongTermMemory] direct memory inspection degraded", {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      reason: "memory",
      text: [buildMemoryResponse(params.message, records, params.chatId), visualIndexWarning]
        .filter(Boolean).join("\n\n"),
    };
  }

  return null;
}
