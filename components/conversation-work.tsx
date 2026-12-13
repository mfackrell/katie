"use client";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PendingMissionApprovals } from "@/components/pending-mission-approvals";
import Link from "next/link";
import { useResource } from "@/components/workspace-data";
import { topLevelWork, workLabel, needsYou, isActive, type WorkItem } from "@/lib/ui/work";
import { workHref } from "@/lib/ui/links";

const phaseLabels: Record<string, string> = {
  development: "Building and checking", assessment: "Final review", browser_check: "Checking the application",
  specification: "Preparing the plan", research: "Researching", management: "Coordinating work", delivery: "Preparing delivery",
};
function summary(item: WorkItem) {
  return item.status === "running" && isActive(item) ? phaseLabels[item.phase] ?? workLabel(item) : workLabel(item);
}
type WorkInventory = { items: WorkItem[]; warnings: string[] };
export function ConversationWork({ chatId }: { chatId: string }) {
  const pollMs = useCallback((data: WorkInventory) =>
    data.warnings?.length || data.items.some(item => item.chatId === chatId &&
      (isActive(item) || needsYou(item) || item.deliveryState === "pending")) ? 15_000 : 60_000,
  [chatId]);
  const resource = useResource<WorkInventory>("/api/work", pollMs);
  const [approvalTarget, setApprovalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => { setApprovalTarget(document.getElementById("katie-mission-approvals")); }, [chatId]);
  const scoped = (resource.data?.items ?? []).filter(item => item.chatId === chatId);
  const items = topLevelWork(scoped).sort((a,b) => Number(needsYou(b))-Number(needsYou(a)) || Number(isActive(b))-Number(isActive(a)));
  const first = items[0];
  const missionIds = scoped.filter(item => item.source === "mission").map(item => item.id);
  const approvals = missionIds.length ? <PendingMissionApprovals missionIds={missionIds} /> : null;
  return <>
    {first && <section aria-label="Work in this conversation" className="min-h-0 max-h-[30%] shrink-0 overflow-y-auto border-b border-white/[0.07] bg-white/[0.015] px-4 sm:px-6">
      <details name={`conversation-context-${chatId}`}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-xs text-zinc-400 [&::-webkit-details-marker]:hidden">
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${needsYou(first) ? 'bg-amber-300' : isActive(first) ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
          <span className={`min-w-0 flex-1 truncate ${needsYou(first) ? 'text-amber-200' : 'text-zinc-300'}`}>{summary(first)}{items.length > 1 ? ` · ${items.length} items` : ""}</span>
          <span className="shrink-0">Work details <span aria-hidden="true">⌄</span></span>
        </summary>
        <div className="space-y-2 pb-3">
          {items.map(item => <article key={item.key} className="min-w-0 rounded-xl border border-white/10 p-3">
            <Link href={workHref(item.source,item.id)} className="flex min-h-11 min-w-0 items-center justify-between gap-3 text-sm text-zinc-200">
              <span className="min-w-0 break-words">{item.title}</span><span aria-hidden="true" className="shrink-0 text-zinc-500">↗</span>
            </Link>
            <p className="text-xs text-zinc-400">{summary(item)}{item.reviewState === "pass" ? " · Independent review passed" : ""}</p>
            {item.detail && <details className="mt-2 text-xs text-zinc-500"><summary className="min-h-9 cursor-pointer py-2">Technical details</summary><p className="whitespace-pre-wrap break-words leading-5">{item.detail}</p></details>}
          </article>)}
        </div>
      </details>
    </section>}
    {resource.error && <p role="status" className="shrink-0 px-4 py-2 text-xs text-amber-200">Work status is temporarily unavailable. Your conversation is still available.</p>}
    {approvalTarget ? createPortal(approvals,approvalTarget) : approvals}
  </>;
}
