"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MemoryContext } from "@/components/memory-context";
import { ConversationWork } from "@/components/conversation-work";
import { StandaloneUsage } from "@/components/standalone-usage";
import { ChatPanel } from "@/components/chat-panel";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import { useResource } from "@/components/workspace-data";
import { useSavedState } from "@/components/saved-workspace-state";
import type { Actor, ChatThread } from "@/lib/types/chat";
export default function ChatWorkspace({
  conversationId,
}: {
  conversationId: string;
}) {
  const router = useRouter();
  const deleteInFlight = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"activity" | null>(null);
  const settings = useRef<HTMLElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  useEffect(() => setRailOpen(false), [conversationId]);
  useEffect(() => {
    if (!railOpen || settingsSection !== "activity") return;
    const activity = settings.current?.querySelector<HTMLDetailsElement>("#conversation-activity");
    if (activity) { activity.open = true; activity.scrollIntoView({ block: "nearest" }); }
  }, [railOpen, settingsSection]);
  useEffect(() => {
    if (!railOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const content = conversation.current;
    if (content) content.inert = true;
    const frame = requestAnimationFrame(() => settings.current?.querySelector<HTMLButtonElement>("button")?.focus());
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setRailOpen(false); }
      if (event.key !== "Tab") return;
      const controls = [...(settings.current?.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]') ?? [])].filter(el => el.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("keydown", keyboard); if (content) content.inert = false; previous?.focus(); };
  }, [railOpen]);
  useEffect(() => {
    const open = (event: Event) => {
      if ((event as CustomEvent<{chatId:string}>).detail?.chatId !== conversationId) return;
      setRailOpen(true);
      try { window.localStorage.setItem("katie.statusRail.open","true"); } catch {}
    };
    window.addEventListener("katie:open-model-controls",open);
    return () => window.removeEventListener("katie:open-model-controls",open);
  },[conversationId]);
  const [deleted, setDeleted] = useState(false);
  // These are navigation inventories, not the live answer or approval state.
  const actors = useResource<{ actors: Actor[] }>("/api/actors", 60_000),
    chats = useResource<{ chats: ChatThread[] }>("/api/chats", 60_000),
    repos = useResource<{ repos: Array<{ id: string; full_name: string }> }>(
      "/api/admin/repos", 60_000,
    );
  const saved = useSavedState(`chat:${conversationId}`),
    [repoId, setRepoId] = useState(""),
    [source, setSource] = useState(false),
    [contextReady, setContextReady] = useState(false),
    [error, setError] = useState("");
  const chat = chats.data?.chats.find((c) => c.id === conversationId),
    actor = actors.data?.actors.find((a) => a.id === chat?.actorId);
  useEffect(() => {
    // Advanced handoff previews must follow the actual modern workspace, not
    // a stale conversation last opened through the legacy interface.
    if (!chat || !actor) return;
    window.localStorage.setItem("katie.activeActorId", actor.id);
    window.localStorage.setItem("katie.activeChatId", chat.id);
  }, [chat?.id, actor?.id]);
  useEffect(() => {
    if (!saved.state || contextReady) return;
    setRepoId(saved.state.value.repoId ?? "");
    setSource(saved.state.value.repoSource ?? false);
    setContextReady(true);
  }, [saved.state, contextReady]);
  async function updateContext(id: string, enabled: boolean) {
    setRepoId(id);
    setSource(enabled);
    await saved.save({ repoId: id || null, repoSource: enabled });
  }
  async function rename() {
    const title = window.prompt("Conversation title", chat?.title);
    if (!title?.trim()) return;
    try {
      const response = await fetch("/api/chats", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: conversationId, title: title.trim() }),
      });
      if (!response.ok) throw Error("Rename failed");
      void chats.refresh();
    } catch {
      setError("Could not rename conversation. Retry when connected.");
    }
  }
  async function remove() {
    if (!chat || deleteInFlight.current) return;
    if (!deleteConfirmOpen) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setError("");
    try {
      const response = await fetch(`/api/chats?id=${encodeURIComponent(chat.id)}`, {
        method: "DELETE",
      });
      // Another tab may already have deleted this conversation.
      if (!response.ok && response.status !== 404) throw Error("Delete failed");
    } catch {
      setError("Could not delete this conversation. Please try again.");
      deleteInFlight.current = false;
      setDeleting(false);
      return;
    }
    // Do not leave Advanced handoff pointing at a deleted conversation. A
    // storage restriction must not prevent navigation after a successful delete.
    try {
      if (window.localStorage.getItem("katie.activeChatId") === chat.id) {
        window.localStorage.removeItem("katie.activeChatId");
      }
    } catch {}
    setDeleted(true);
    router.replace("/conversations");
  }
  if (deleted)
    return (
      <div className="p-8">
        <p role="status">Conversation deleted.</p>
        <Link href="/conversations" className="mt-4 inline-block underline">
          Open Conversations
        </Link>
      </div>
    );
  if (actors.loading || chats.loading)
    return (
      <p role="status" className="p-8">
        Loading conversation…
      </p>
    );
  if (!chat || !actor)
    return (
      <div className="p-8">
        <h1 className="text-xl">Conversation unavailable</h1>
        <p className="my-4 text-zinc-400">
          {chats.error ||
            actors.error ||
            "This conversation could not be found. No other conversation has been substituted."}
        </p>
        <Link href="/conversations" className="underline">
          Open Conversations
        </Link>
      </div>
    );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {error && <p role="alert" className="m-4 text-red-200">{error}</p>}
      <div ref={conversation} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ChatPanel key={chat.id} statusRailOpen={railOpen}
          onOpenSettings={section => { setSettingsSection(section ?? null); setRailOpen(true); }}
          workspaceNavigation conversationWork={<ConversationWork chatId={chat.id} />}
          conversationActions={<button type="button" aria-label={`Delete chat: ${chat.title}`} title="Delete conversation"
            className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-40"
            disabled={deleting} onClick={() => { setError(""); setDeleteConfirmOpen(true); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></svg>
            <span className="sr-only">{deleting ? "Deleting…" : "Delete chat"}</span>
          </button>}
          spendingApprovalHostedExternally={railOpen && !actor.managedAgentId && actor.actorKind !== 'executive'}
          spendingApprovalEnabled={!actor.managedAgentId && actor.actorKind !== 'executive'}
          actorId={actor.id} chatId={chat.id} managedAgentId={actor.managedAgentId}
          activeActorName={actor.name} conversationLabel={chat.purpose === "developer" ? "Developer Orchestrator" : undefined} activeChatTitle={chat.title} activeRepoId={repoId} repoInjectionEnabled={source}
        />
      </div>
      {railOpen && <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" onClick={() => setRailOpen(false)}>
        <aside ref={settings} id="katie-status-rail" role="dialog" aria-modal="true" aria-label="Conversation settings"
          className="conversation-settings absolute inset-y-0 right-0 flex w-full max-w-md min-w-0 flex-col border-l border-white/10 bg-[#121316] shadow-2xl" onClick={event => event.stopPropagation()}>
          <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <h2 className="font-semibold">Conversation settings</h2>
            <button type="button" className="flex h-11 w-11 items-center justify-center rounded-xl text-xl text-zinc-400 hover:bg-white/5 hover:text-white" aria-label="Close conversation settings" onClick={() => setRailOpen(false)}>×</button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div id="katie-model-controls" className="min-w-0" />
      <details className="min-w-0 rounded-xl border border-white/10 p-3 text-sm">
        <summary className="cursor-pointer text-zinc-300">
          Conversation & context
        </summary>
        <div className="mt-3 grid min-w-0 gap-3">
          <p>
            With {actor.name}. Memory belongs to this specialist; this
            discussion uses its own conversation history. Attachments are shown
            with their messages.
          </p>
          <label>
            Repository
            <select
              aria-label="Conversation repository"
              className="mt-2 min-h-11 w-full min-w-0 rounded-lg border border-white/10 bg-zinc-900 p-2"
              value={repoId}
              disabled={!contextReady || saved.saving}
              onChange={(e) => void updateContext(e.target.value, source)}
            >
              <option value="">None</option>
              {repos.data?.repos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {repo.full_name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={source}
              disabled={!contextReady || saved.saving}
              onChange={(e) => void updateContext(repoId, e.target.checked)}
            />{" "}
            Include repository source. This does not authorize code changes.
          </label>
          <button
            className="min-h-11 text-left underline"
            onClick={() => void rename()}
          >
            Rename conversation
          </button>
          <button
            className="min-h-11 text-left underline"
            disabled={!saved.state || saved.saving}
            onClick={() =>
              void saved.save({ pinned: !saved.state?.value.pinned })
            }
          >
            {saved.state?.value.pinned
              ? "Unpin conversation"
              : "Pin conversation"}
          </button>
          <button
            className="min-h-11 text-left underline"
            disabled={!saved.state || saved.saving}
            onClick={() =>
              void saved.save({ archived: !saved.state?.value.archived })
            }
          >
            {saved.state?.value.archived
              ? "Restore conversation"
              : "Archive conversation"}
          </button>
          <Link
            className="min-h-11 underline"
            href={`/work?filter=all&q=${encodeURIComponent(chat.title)}`}
          >
            Related work
          </Link>
          <MemoryContext actorId={actor.id} chatId={chat.id} />
          {(saved.error || repos.error) && (
            <p role="alert" className="text-amber-200">
              {saved.error || repos.error}
            </p>
          )}
        </div>
      </details>
            <details id="conversation-activity" className="rounded-xl border border-white/10 p-3"><summary className="min-h-6 cursor-pointer text-sm font-medium">Activity details</summary><div id="katie-live-status" className="mt-3 min-w-0 break-words text-xs text-zinc-300" /></details>
            {!actor.managedAgentId && actor.actorKind !== "executive" && <details className="min-w-0 rounded-xl border border-white/10 p-3"><summary className="cursor-pointer text-sm font-medium">Usage & costs</summary><div className="mt-3"><StandaloneUsage rail actorId={actor.id} chatId={chat.id} /></div></details>}
          </div>
        </aside>
      </div>}
      {deleteConfirmOpen && (
        <DeleteConfirmationDialog
          title="Delete conversation?"
          description={`Permanently delete “${chat.title}” and its messages? This cannot be undone. The specialist and its long-term memory will be kept.`}
          confirmLabel="Delete conversation"
          busy={deleting}
          error={error}
          onCancel={() => setDeleteConfirmOpen(false)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
