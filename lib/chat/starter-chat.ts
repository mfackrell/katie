import type { ChatThread } from "@/lib/types/chat";

export function resolveStarterChat(
  chatsForActor: ChatThread[],
  options: { createStarterChat?: boolean },
): ChatThread | null {
  if (!options.createStarterChat) {
    return null;
  }

  // A Developer Orchestrator conversation is opened on purpose, never handed out as the ordinary one.
  return chatsForActor.find((chat) => chat.purpose !== "developer") ?? null;
}
