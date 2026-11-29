"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import { projectUpdate } from "@/lib/ui/project-update";
import { workHref } from "@/lib/ui/links";

/** Compact display of an existing saved update; copy/reply still use its raw text. */
export function ProjectUpdateMessage({ content, children }: { content: string; children: ReactNode }) {
  const update = projectUpdate(content);
  if (!update) return <>{children}</>;
  return <section aria-label="Project update" className="space-y-3">
    <p className="font-semibold text-zinc-100">{update.title}</p>
    {update.summary && <p className="text-sm leading-6 text-zinc-300">{update.summary}</p>}
    {update.action && <div aria-label="Required next step" className="rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-sm text-amber-100">
      <AssistantMarkdown>{update.action}</AssistantMarkdown>
    </div>}
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {update.previewUrl && <a href={update.previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg bg-emerald-400/10 px-3 font-medium text-emerald-200 underline underline-offset-4">Open completed application ↗</a>}
      <Link href={workHref('project', update.projectId)} className="inline-flex min-h-11 items-center text-zinc-400 underline underline-offset-4">Open project</Link>
    </div>
    <details className="rounded-lg border border-white/10 p-3 text-xs text-zinc-400">
      <summary className="cursor-pointer py-1">Work details</summary>
      <pre aria-label="Original project update" className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words leading-5">{update.raw}</pre>
    </details>
  </section>;
}
