import { validatePresentation } from "../presentation/default-registry";
import { normalizeReviewMode } from "@/lib/collaboration/review-mode";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import type { Actor, ChatThread, Message } from "@/lib/types/chat";
import { createNeutralActorRoutingProfile, normalizeActorRoutingProfile } from "@/lib/router/actor-routing-profile";

type JsonRecord = Record<string, unknown>;

type ActorRow = {
  id: string;
  name: string;
  actor_kind: 'standard' | 'executive';
  system_prompt: string;
  parent_actor_id: string | null;
  routing_profile: unknown;
  review_mode?: string;
  operating_instruction_mode?: "legacy" | "modular";
  actor_operating_instruction_assignments?: Array<{
    module_id: string;
    position: number;
    operating_instruction_modules: { id: string; title: string; content: string } | null;
  }>;
  created_at: string;
  updated_at: string;
};

type ChatRow = {
  id: string;
  actor_id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  purpose?: "conversation" | "developer";
};

type MessageRow = {
  id: string;
  actor_id: string;
  chat_id: string;
  role: Message["role"];
  content: string;
  created_at: string;
};

type MemoryRow = {
  id: string;
  actor_id: string;
  chat_id: string;
  content: JsonRecord | null;
  created_at: string;
  updated_at: string;
};

function toActor(row: ActorRow): Actor {
  const assignments = row.actor_operating_instruction_assignments;
  const validModules = Array.isArray(assignments) && assignments.every(item =>
    item && Number.isInteger(item.position) && item.position > 0 &&
    item.operating_instruction_modules &&
    typeof item.operating_instruction_modules.id === "string" &&
    typeof item.operating_instruction_modules.title === "string" &&
    typeof item.operating_instruction_modules.content === "string");
  // A missing or incomplete embedding must never cause a specialist to lose instructions.
  const modular = row.operating_instruction_mode === "modular" && validModules;
  const modules = modular ? [...assignments!]
    .sort((a, b) => a.position - b.position)
    .map(item => item.operating_instruction_modules!) : [];
  return {
    id: row.id,
    ...(modular ? { operatingInstructionMode: "modular" as const, operatingInstructionModules: modules } : {}),
    name: row.name,
    actorKind: row.actor_kind,
    purpose: row.system_prompt,
    reviewMode: normalizeReviewMode(row.review_mode),
    routingProfile: (() => {
      try {
        return normalizeActorRoutingProfile(row.routing_profile);
      } catch {
        return createNeutralActorRoutingProfile("Neutral profile used because persisted profile was invalid.");
      }
    })(),
    ...(row.parent_actor_id ? { parentId: row.parent_actor_id } : {}),
  };
}

function toChat(row: ChatRow): ChatThread {
  return {
    id: row.id,
    actorId: row.actor_id,
    title: row.title ?? "Untitled chat",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.purpose === "developer" ? { purpose: row.purpose } : {}),
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    chatId: row.chat_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
  };
}

function toMemoryContent(row: MemoryRow | null): JsonRecord {
  if (!row?.content || typeof row.content !== "object") {
    return {};
  }

  return row.content;
}

export function parseMessageContent(content: string): { text: string; model?: string; assets?: Array<{ type: string; url: string }>; attachments?: Message["attachments"]; presentation?: Message["presentation"] } {
  try {
    const parsed = JSON.parse(content) as { text?: unknown; model?: unknown; assets?: unknown; attachments?: unknown; presentation?: unknown };
    if (typeof parsed.text === "string") {
      return {
        text: parsed.text,
        ...(validatePresentation(parsed.presentation)?.fallbackMarkdown === parsed.text ? { presentation: validatePresentation(parsed.presentation)! } : {}),
        ...(Array.isArray(parsed.attachments) ? { attachments: parsed.attachments.filter((item): item is NonNullable<Message["attachments"]>[number] => Boolean(item) && typeof item.id === "string" && /^[0-9a-f-]{36}$/i.test(item.id) && typeof item.fileName === "string" && typeof item.mimeType === "string") } : {}),
        ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
        ...(Array.isArray(parsed.assets)
          ? {
              assets: parsed.assets.filter(
                (asset): asset is { type: string; url: string } =>
                  Boolean(asset) &&
                  typeof (asset as { type?: unknown }).type === "string" &&
                  typeof (asset as { url?: unknown }).url === "string"
              ),
            }
          : {}),
      };
    }
  } catch {
    // noop; non-json content is supported.
  }

  return { text: content };
}

export function encodeMessageContent(message: Pick<Message, "content" | "model" | "assets" | "attachments" | "presentation">): string {
  if (message.attachments?.length || message.model || message.presentation || (message.assets && message.assets.length > 0)) {
    return JSON.stringify({ text: message.content, model: message.model, assets: message.assets ?? [], attachments: message.attachments, ...(message.presentation ? { presentation: validatePresentation(message.presentation)?.fallbackMarkdown === message.content ? validatePresentation(message.presentation) : null } : {}) });
  }

  return message.content;
}

async function requireActor(actorId: string): Promise<ActorRow> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("actors")
    .select("id,name,actor_kind,system_prompt,parent_actor_id,routing_profile,review_mode,created_at,updated_at")
    .eq("id", actorId)
    .maybeSingle<ActorRow>();

  if (error) {
    throw new Error(`Failed to load actor ${actorId}: ${error.message}`);
  }

  if (!data) {
    throw new Error(`Actor not found: ${actorId}`);
  }

  return data;
}

async function requireChat(chatId: string): Promise<ChatRow> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("chats")
    .select("id,actor_id,title,created_at,updated_at,purpose")
    .eq("id", chatId)
    .maybeSingle<ChatRow>();

  if (error) {
    throw new Error(`Failed to load chat ${chatId}: ${error.message}`);
  }

  if (!data) {
    throw new Error(`Chat not found: ${chatId}`);
  }

  return data;
}

export function getPersistenceDiagnostics() {
  return {
    mode: "durable" as const,
    blobReadConfigured: false,
    blobWriteConfigured: false,
    readBaseUrl: null,
    readNamespace: null,
    writeApiBaseUrl: "",
    ready: true,
  };
}

export async function getActorById(actorId: string): Promise<Actor | null> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("actors")
    .select("id,name,actor_kind,system_prompt,parent_actor_id,routing_profile,review_mode,created_at,updated_at,operating_instruction_mode,actor_operating_instruction_assignments(module_id,position,operating_instruction_modules(id,title,content))")
    .eq("id", actorId)
    .maybeSingle<ActorRow>();

  if (error) {
    throw new Error(`Failed to load actor ${actorId}: ${error.message}`);
  }

  return data ? toActor(data) : null;
}

export async function setActorSystemPrompt(actorId: string, purpose: string): Promise<void> {
  const client = getSupabaseAdminClient();
  const { error } = await client
    .from("actors")
    .eq("id", actorId)
    .update({
      system_prompt: purpose.trim(),
      updated_at: new Date().toISOString(),
    });

  if (error) {
    throw new Error(`Failed to update actor system prompt for ${actorId}: ${error.message}`);
  }
}

export async function listActors(): Promise<Actor[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("actors")
    .select("id,name,actor_kind,system_prompt,parent_actor_id,routing_profile,review_mode,created_at,updated_at,operating_instruction_mode,actor_operating_instruction_assignments(module_id,position,operating_instruction_modules(id,title,content))")
    .order("name", { ascending: true })
    .order("created_at", { ascending: true })
    .returns<ActorRow>();

  if (error) {
    throw new Error(`Failed to list actors: ${error.message}`);
  }

  return (data ?? []).map(toActor);
}

export async function saveActor(actor: Actor): Promise<Actor> {
  const client = getSupabaseAdminClient();
  const now = new Date().toISOString();
  const payload = {
    id: actor.id,
    name: actor.name.trim(),
    system_prompt: actor.purpose,
    parent_actor_id: actor.parentId ?? null,
    routing_profile: actor.routingProfile ?? createNeutralActorRoutingProfile(),
    ...(actor.reviewMode !== undefined ? { review_mode: normalizeReviewMode(actor.reviewMode) } : {}),
    updated_at: now,
  };

  const { data, error } = await client
    .from("actors")
    .upsert(payload, { onConflict: "id" })
    .select("id,name,actor_kind,system_prompt,parent_actor_id,routing_profile,review_mode,created_at,updated_at,operating_instruction_mode,actor_operating_instruction_assignments(module_id,position,operating_instruction_modules(id,title,content))")
    .single<ActorRow>();

  if (error) {
    throw new Error(`Failed to save actor ${actor.id}: ${error.message}`);
  }

  return toActor(data);
}

export async function deleteActorsById(actorIds: string[]): Promise<void> {
  if (!actorIds.length) {
    return;
  }

  const client = getSupabaseAdminClient();
  const { data: chats, error: chatsError } = await client.from("chats").select("id,actor_id").in("actor_id", actorIds).returns<{ id: string; actor_id: string }>();
  if (chatsError) throw new Error(`Failed to list actor chats: ${chatsError.message}`);
  const { error } = await client.from("actors").in("id", actorIds).delete();

  if (error) {
    throw new Error(`Failed to delete actors: ${error.message}`);
  }
  const { removeConversationAttachments, removeActorAttachmentIndex } = await import("@/lib/uploads/stored-uploads");
  for (const chat of chats ?? []) await removeConversationAttachments(chat.id, chat.actor_id).catch(() => console.warn("[Attachments] Actor chat cleanup failed", { chatId: chat.id }));
  for (const actorId of actorIds) await removeActorAttachmentIndex(actorId).catch(() => console.warn("[Attachments] Actor index cleanup failed", { actorId }));
}

export async function getChatById(chatId: string): Promise<ChatThread | null> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("chats")
    .select("id,actor_id,title,created_at,updated_at,purpose")
    .eq("id", chatId)
    .maybeSingle<ChatRow>();

  if (error) {
    throw new Error(`Failed to load chat ${chatId}: ${error.message}`);
  }

  return data ? toChat(data) : null;
}

export async function listChats(): Promise<ChatThread[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("chats")
    .select("id,actor_id,title,created_at,updated_at,purpose")
    .order("updated_at", { ascending: false })
    .order("created_at", { ascending: false })
    .returns<ChatRow>();

  if (error) {
    throw new Error(`Failed to list chats: ${error.message}`);
  }

  return (data ?? []).map(toChat);
}

export async function listChatsByActorId(actorId: string): Promise<ChatThread[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("chats")
    .select("id,actor_id,title,created_at,updated_at,purpose")
    .eq("actor_id", actorId)
    .order("updated_at", { ascending: false })
    .order("created_at", { ascending: false })
    .returns<ChatRow>();

  if (error) {
    throw new Error(`Failed to list chats for actor ${actorId}: ${error.message}`);
  }

  return (data ?? []).map(toChat);
}

async function ensureMemoryRows(actorId: string, chatId: string): Promise<void> {
  const client = getSupabaseAdminClient();
  const emptyContent: JsonRecord = {};

  const statements = ["short_term_memory", "intermediate_memory"].map((table) =>
    client
      .from(table)
      .upsert({ actor_id: actorId, chat_id: chatId, content: emptyContent, updated_at: new Date().toISOString() }, { onConflict: "actor_id,chat_id" })
  );

  const results = await Promise.all(statements);
  const failed = results.find((result) => result.error);
  if (failed?.error) {
    throw new Error(`Failed to provision memory rows: ${failed.error.message}`);
  }
}

export async function saveChat(chat: ChatThread): Promise<ChatThread> {
  await requireActor(chat.actorId);
  const existing = await getChatById(chat.id);
  if (existing && existing.actorId !== chat.actorId) throw new Error("Chat actor may not change");

  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("chats")
    .upsert(
      {
        id: chat.id,
        actor_id: chat.actorId,
        title: chat.title.trim(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    )
    .select("id,actor_id,title,created_at,updated_at,purpose")
    .single<ChatRow>();

  if (error) {
    throw new Error(`Failed to save chat ${chat.id}: ${error.message}`);
  }

  // Updating chat titles must never reset either chat-scoped memory layer.
  if (!existing) await ensureMemoryRows(data.actor_id, data.id);

  return toChat(data);
}

export async function deleteChat(chatId: string): Promise<void> {
  const chat = await getChatById(chatId);
  const client = getSupabaseAdminClient();
  const { error } = await client.from("chats").eq("id", chatId).delete();

  if (error) {
    throw new Error(`Failed to delete chat ${chatId}: ${error.message}`);
  }
  const { removeConversationAttachments } = await import("@/lib/uploads/stored-uploads");
  await removeConversationAttachments(chatId, chat?.actorId).catch(() => console.warn("[Attachments] Chat cleanup failed", { chatId }));
}

export async function deleteChatById(chatId: string): Promise<void> {
  await deleteChat(chatId);
}

export async function getMessageById(chatId: string, messageId: string): Promise<Message | null> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client.from("messages")
    .select("id,actor_id,chat_id,role,content,created_at")
    .eq("chat_id", chatId).eq("id", messageId)
    .maybeSingle<MessageRow>();
  if (error) throw new Error("Failed to load saved message for replay: " + error.message);
  if (!data) return null;
  const parsed = parseMessageContent(data.content);
  return {
    ...toMessage(data), content: parsed.text,
    ...(parsed.model ? { model: parsed.model } : {}),
    ...(parsed.assets ? { assets: parsed.assets } : {}),
    ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
    ...(parsed.presentation ? { presentation: parsed.presentation } : {}),
  };
}

export async function deleteSingleMessage(chatId: string, messageId: string): Promise<boolean> {
  const client = getSupabaseAdminClient();
  const existing = await getMessageById(chatId, messageId);
  if (!existing) return false;
  const { error } = await client.from("messages")
    .eq("chat_id", chatId).eq("id", messageId).delete();
  if (error) throw new Error("Failed to delete message: " + error.message);
  return true;
}

export async function getMessages(chatId: string): Promise<Message[]> {
  const client = getSupabaseAdminClient();
  // PostgREST caps each response at 1,000 rows by default. A single ascending
  // query silently lost every newer exchange once long-lived chats hit that
  // cap. Read bounded pages with deterministic ordering and never return a
  // partial conversation when a later page fails.
  const pageSize = 500;
  const rows: MessageRow[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client
      .from("messages")
      .select("id,actor_id,chat_id,role,content,created_at")
      .eq("chat_id", chatId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1)
      .returns<MessageRow>();
    if (error) {
      throw new Error(`Failed to load messages for chat ${chatId}: ${error.message}`);
    }
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  return rows.map((row: MessageRow) => {
    const parsed = parseMessageContent(row.content);
    return {
      ...toMessage(row),
      content: parsed.text,
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.assets ? { assets: parsed.assets } : {}),
      ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
      ...(parsed.presentation ? { presentation: parsed.presentation } : {}),
    };
  });
}

export async function getRecentMessages(chatId: string, limit = 20): Promise<Message[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from("messages")
    .select("id,actor_id,chat_id,role,content,created_at")
    .eq("chat_id", chatId)
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<MessageRow>();

  if (error) {
    throw new Error(`Failed to load recent messages for chat ${chatId}: ${error.message}`);
  }

  return (data ?? [])
    .reverse()
    .map((row: MessageRow) => {
      const parsed = parseMessageContent(row.content);
      return {
        ...toMessage(row),
        content: parsed.text,
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.assets ? { assets: parsed.assets } : {}),
      ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
      ...(parsed.presentation ? { presentation: parsed.presentation } : {}),
      };
    });
}


/**
 * Cursor-paginated UI history. Returns newest first from the database and
 * reverses only the requested window; never fetches an entire long-lived chat.
 * Created-at ties use the message ID for stable, non-overlapping pages.
 */
export async function getMessageHistoryPage(
  chatId: string,
  limit = 10,
  before?: { createdAt: string; id: string },
): Promise<{ messages: Message[]; hasMore: boolean }> {
  const client = getSupabaseAdminClient();
  let query = client.from("messages")
    .select("id,actor_id,chat_id,role,content,created_at")
    .eq("chat_id", chatId);
  if (before) {
    query = query.or(`created_at.lt.${before.createdAt},and(created_at.eq.${before.createdAt},id.lt.${before.id})`);
  }
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1)
    .returns<MessageRow>();
  if (error) throw new Error(`Failed to load history for chat ${chatId}: ${error.message}`);
  const rows = data ?? [];
  return {
    hasMore: rows.length > limit,
    messages: rows.slice(0, limit).reverse().map((row: MessageRow) => {
      const parsed = parseMessageContent(row.content);
      return {
        ...toMessage(row),
        content: parsed.text,
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.assets ? { assets: parsed.assets } : {}),
        ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
        ...(parsed.presentation ? { presentation: parsed.presentation } : {}),
      };
    }),
  };
}


/**
 * Restore messages between the persisted ITM cursor and the current STM
 * window. This bounded on-demand query avoids re-reading the whole history
 * during every ordinary chat turn. Source data remains unchanged in messages.
 */
export async function getPendingIntermediateContext(
  chatId: string, afterCreatedAt: string | null, beforeCreatedAt: string, maxMessages = 120,
): Promise<{ messages: Message[]; truncated: boolean }> {
  const client = getSupabaseAdminClient();
  let query = client.from("messages")
    .select("id,actor_id,chat_id,role,content,created_at")
    .eq("chat_id", chatId).lt("created_at", beforeCreatedAt)
    .order("created_at", { ascending: false }).limit(maxMessages + 1);
  if (afterCreatedAt) query = query.gt("created_at", afterCreatedAt);
  const { data, error } = await query.returns<MessageRow>();
  if (error) throw new Error("Failed to load pending intermediate context: " + error.message);
  const rows = data ?? [];
  const selected = rows.slice(0, maxMessages).reverse();
  return {
    truncated: rows.length > maxMessages,
    messages: selected.map(row => {
      const parsed = parseMessageContent(row.content);
      return {
        ...toMessage(row), content: parsed.text,
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.assets ? { assets: parsed.assets } : {}),
        ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
      };
    }),
  };
}

export async function saveMessage(
  chatId: string,
  message: Omit<Message, "chatId" | "createdAt"> & Partial<Pick<Message, "chatId" | "createdAt">>
): Promise<Message> {
  const chat = await requireChat(chatId);
  const client = getSupabaseAdminClient();

  const { data, error } = await client
    .from("messages")
    .insert({
      id: message.id,
      actor_id: chat.actor_id,
      chat_id: chatId,
      role: message.role,
      content: encodeMessageContent(message),
      created_at: message.createdAt ?? new Date().toISOString(),
    })
    .select("id,actor_id,chat_id,role,content,created_at")
    .single<MessageRow>();

  if (error) {
    throw new Error(`Failed to save message for chat ${chatId}: ${error.message}`);
  }

  const { error: chatTouchError } = await client
    .from("chats")
    .eq("id", chatId)
    .update({ updated_at: new Date().toISOString() });

  if (chatTouchError) {
    throw new Error(`Failed to update chat timestamp for ${chatId}: ${chatTouchError.message}`);
  }

  const parsed = parseMessageContent(data.content);
  return {
    ...toMessage(data),
    content: parsed.text,
    ...(parsed.model ? { model: parsed.model } : {}),
    ...(parsed.assets ? { assets: parsed.assets } : {}),
      ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
      ...(parsed.presentation ? { presentation: parsed.presentation } : {}),
  };
}

export async function appendUserMessage(chatId: string, params: { id: string; content: string; createdAt?: string }): Promise<Message> {
  return saveMessage(chatId, { ...params, role: "user" });
}

export async function appendAssistantMessage(
  chatId: string,
  params: { id: string; content: string; model?: string; assets?: Array<{ type: string; url: string }>; createdAt?: string }
): Promise<Message> {
  return saveMessage(chatId, { ...params, role: "assistant" });
}

async function getMemory(table: "short_term_memory" | "intermediate_memory" | "long_term_memory", actorId: string, chatId: string): Promise<JsonRecord> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from(table)
    .select("id,actor_id,chat_id,content,created_at,updated_at")
    .eq("actor_id", actorId)
    .eq("chat_id", chatId)
    .maybeSingle<MemoryRow>();

  if (error) {
    throw new Error(`Failed to load ${table} for actor ${actorId} chat ${chatId}: ${error.message}`);
  }

  return toMemoryContent(data ?? null);
}

async function setMemory(
  table: "short_term_memory" | "intermediate_memory" | "long_term_memory",
  actorId: string,
  chatId: string,
  payload: JsonRecord
): Promise<void> {
  const client = getSupabaseAdminClient();
  const { error } = await client
    .from(table)
    .upsert(
      {
        actor_id: actorId,
        chat_id: chatId,
        content: payload,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "actor_id,chat_id" }
    );

  if (error) {
    throw new Error(`Failed to save ${table} for actor ${actorId} chat ${chatId}: ${error.message}`);
  }
}

export async function getShortTermMemory(actorId: string, chatId: string): Promise<JsonRecord> {
  return getMemory("short_term_memory", actorId, chatId);
}

export async function setShortTermMemory(actorId: string, chatId: string, payload: JsonRecord): Promise<void> {
  await setMemory("short_term_memory", actorId, chatId, payload);
}

export async function getIntermediateMemory(actorId: string, chatId: string): Promise<JsonRecord> {
  return getMemory("intermediate_memory", actorId, chatId);
}

export async function setIntermediateMemory(actorId: string, chatId: string, payload: JsonRecord): Promise<void> {
  await setMemory("intermediate_memory", actorId, chatId, payload);
}

// Long-term memory belongs to the actor, not the chat. Keep the chatId argument
// for compatibility with existing callers; it never scopes this lookup.
export async function getLongTermMemory(actorId: string, _chatId: string): Promise<JsonRecord> {
  void _chatId; // Compatibility argument; actor memory is not chat scoped.
  const client = getSupabaseAdminClient();
  const { data, error } = await client.from("actor_long_term_memory")
    .select("content").eq("actor_id", actorId).maybeSingle<{ content: JsonRecord }>();
  if (error) throw new Error(`Failed to load actor memory: ${error.message}`);
  return data?.content ?? {};
}

export async function clearActorLongTermMemory(actorId: string): Promise<{
  entries_removed: number; documents_removed: number; legacy_rows_removed: number; visual_references_removed: number;
}> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client.rpc("clear_actor_long_term_memory", { p_actor_id: actorId });
  if (error) throw new Error(`Actor memory clear failed: ${error.message}`);
  const result = data as { entries_removed?: number; documents_removed?: number; legacy_rows_removed?: number; visual_references_removed?: number } | null;
  if (!result || ![result.entries_removed, result.documents_removed, result.legacy_rows_removed, result.visual_references_removed].every(
    value => typeof value === "number" && Number.isInteger(value) && value >= 0
  )) throw new Error("Memory clear did not return verified deletion counts");
  const { data: documents, error: docError } = await client.from("actor_memory_documents")
    .select("id").eq("actor_id", actorId).limit(1);
  const { data: legacy, error: legacyError } = await client.from("long_term_memory")
    .select("id").eq("actor_id", actorId).limit(1);
  const { data: visuals, error: visualError } = await client.from("visual_references")
    .select("subject_key").eq("actor_id", actorId).limit(1);
  const memory = await getLongTermMemory(actorId, "actor-wide");
  if (docError || legacyError || visualError || documents?.length || legacy?.length || visuals?.length ||
    !Array.isArray(memory.entries) || memory.entries.length !== 0) {
    throw new Error("Memory clear read-back verification failed");
  }
  return result as { entries_removed: number; documents_removed: number; legacy_rows_removed: number; visual_references_removed: number };
}

export type ActorMemoryDocument = {
  id: string; title: string; content: string; createdAt: string;
};

export async function listActorMemoryDocuments(actorId: string, limit = 30): Promise<ActorMemoryDocument[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client.from("actor_memory_documents")
    .select("id,title,content,created_at").eq("actor_id", actorId)
    .order("created_at", { ascending: false }).limit(limit)
    .returns<{ id: string; title: string; content: string; created_at: string }>();
  if (error) throw new Error(`Failed to load actor memory documents: ${error.message}`);
  return (data ?? []).map(row => ({ id: row.id, title: row.title, content: row.content, createdAt: row.created_at }));
}

export async function saveActorMemoryDocument(actorId: string, messageId: string, title: string, content: string): Promise<string> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client.from("actor_memory_documents")
    .upsert({ actor_id: actorId, source_message_id: messageId, title, content }, { onConflict: "source_message_id" })
    .select("id,content").single<{ id: string; content: string }>();
  if (error || !data || data.content !== content) throw new Error(`Actor memory document verification failed: ${error?.message ?? "content mismatch"}`);
  return data.id;
}

export type ActorMemoryRecord = {
  layer: "short-term" | "intermediate" | "long-term";
  actorId: string;
  chatId: string;
  content: JsonRecord;
  updatedAt: string;
};

async function listMemoryTableForActor(
  table: "short_term_memory" | "intermediate_memory" | "long_term_memory",
  layer: ActorMemoryRecord["layer"],
  actorId: string
): Promise<ActorMemoryRecord[]> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from(table)
    .select("id,actor_id,chat_id,content,created_at,updated_at")
    .eq("actor_id", actorId)
    .order("updated_at", { ascending: false })
    .returns<MemoryRow>();

  if (error) {
    throw new Error(`Failed to list ${table} for actor ${actorId}: ${error.message}`);
  }

  return (data ?? []).map((row) => ({
    layer,
    actorId: row.actor_id,
    chatId: row.chat_id,
    content: toMemoryContent(row),
    updatedAt: row.updated_at,
  }));
}

export async function listMemoryRecordsForActor(actorId: string): Promise<ActorMemoryRecord[]> {
  const [shortTerm, intermediate, longTerm, documents] = await Promise.all([
    listMemoryTableForActor("short_term_memory", "short-term", actorId),
    listMemoryTableForActor("intermediate_memory", "intermediate", actorId),
    getLongTermMemory(actorId, "actor-wide"),
    listActorMemoryDocuments(actorId),
  ]);

  return [...shortTerm, ...intermediate, {
    layer: "long-term" as const, actorId, chatId: "actor-wide",
    content: { ...longTerm, referenceDocuments: documents },
    updatedAt: new Date().toISOString()
  }];
}


/** Add or replace only validated actor memory keys, atomically under a row lock.
 * An automatic writer must never replace the entire actor memory snapshot.
 * Server-only database function: not accessible to anon/authenticated roles.
 */
export async function mergeActorLongTermMemoryEntries(
  actorId: string,
  entries: Array<{ key: string; value: string }>,
): Promise<JsonRecord> {
  if (!entries.length) return getLongTermMemory(actorId, "actor-wide");
  const { data, error } = await getSupabaseAdminClient().rpc(
    "merge_actor_long_term_memory_entries",
    { p_actor_id: actorId, p_entries: entries },
  );
  if (error) throw new Error(`Failed to merge actor memory: ${error.message}`);
  const content = data as JsonRecord | null;
  if (!content || !Array.isArray(content.entries)) {
    throw new Error("Actor memory merge returned invalid content");
  }
  for (const entry of entries) {
    const saved = (content.entries as Array<Record<string, unknown>>)
      .find(item => item.key === entry.key);
    if (!saved || saved.value !== entry.value) {
      throw new Error(`Actor memory patch could not be verified: ${String(entry.key)}`);
    }
  }
  return content;
}

export async function setLongTermMemory(actorId: string, _chatId: string, payload: JsonRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  const { error } = await client.from("actor_long_term_memory")
    .upsert({ actor_id: actorId, content: payload, updated_at: new Date().toISOString() }, { onConflict: "actor_id" });
  if (error) throw new Error(`Failed to save actor memory: ${error.message}`);
  const confirmed = await getLongTermMemory(actorId, _chatId);
  // Postgres jsonb normalizes property order. Compare canonical structures.
  const canonical = (value: unknown): string => JSON.stringify(value, function (_key, item) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
  if (canonical(confirmed) !== canonical(payload)) {
    throw new Error("Long-term memory write could not be verified by read-back");
  }
}

export async function getConversationSummary(chatId: string): Promise<string> {
  const chat = await requireChat(chatId);
  const intermediate = await getIntermediateMemory(chat.actor_id, chatId);
  return typeof intermediate.summary === "string" ? intermediate.summary : "";
}

export async function setConversationSummary(chatId: string, summary: string): Promise<void> {
  const chat = await requireChat(chatId);
  const current = await getIntermediateMemory(chat.actor_id, chatId);
  await setIntermediateMemory(chat.actor_id, chatId, { ...current, summary });
}

export async function getChatContextState(actorId: string, chatId: string): Promise<{
  actor: Actor;
  chat: ChatThread;
  shortTermMemory: JsonRecord;
  intermediateMemory: JsonRecord;
  longTermMemory: JsonRecord;
  recentMessages: Message[];
}> {
  const [actor, chat, shortTermMemory, intermediateMemory, longTermMemory, recentMessages] = await Promise.all([
    getActorById(actorId),
    getChatById(chatId),
    getShortTermMemory(actorId, chatId),
    getIntermediateMemory(actorId, chatId),
    getLongTermMemory(actorId, chatId),
    getRecentMessages(chatId, 64),
  ]);

  if (!actor) {
    throw new Error(`Actor not found: ${actorId}`);
  }

  if (!chat || chat.actorId !== actorId) {
    throw new Error(`Chat not found for actor ${actorId}: ${chatId}`);
  }

  return {
    actor,
    chat,
    shortTermMemory,
    intermediateMemory,
    longTermMemory,
    recentMessages,
  };
}
