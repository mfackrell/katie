"use client";
import Link from "next/link";
import { useResource } from "@/components/workspace-data";

/** The projects of Intelligent Developer (ID) as a list. Katie's home page shows part of it, so this file stays small. */
export const API = "/api/intelligent-developer";
export type Project = {
  id: string; title: string; is_test: boolean; model: string; created_at: string; updated_at: string; finished_at: string | null;
  status: "working" | "waiting" | "verifying" | "completed" | "stopped"; waiting_for: "answer" | "limit" | "fault" | null;
};
export type Overview = {
  settings: { model: string; effort: string; paused: boolean; project_limit_usd: number; alive: boolean };
  connections: { service: string; host: string | null; updated_at: string }[];
  projects: (Project & { latest: { author: string; kind: string; body: string; created_at: string } | null })[];
};
export const when = (value: string) => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function statusOf(project: Project) {
  if (project.status === "waiting") return { answer: "Needs your answer", limit: "Paused at its limit", fault: "Paused by a problem" }[project.waiting_for ?? "answer"];
  return { working: "Working", verifying: "Checking the result", completed: "Done", stopped: "Stopped" }[project.status];
}

export function Status({ project }: { project: Project }) {
  const color = project.status === "waiting" ? "border-amber-400/30 text-amber-200" : project.status === "completed" ? "border-emerald-400/30 text-emerald-200" : "border-white/10 text-zinc-300";
  return <span className={`inline-flex shrink-0 rounded-full border px-3 py-1 text-xs ${color}`}>{statusOf(project)}</span>;
}

export function ProjectRow({ project }: { project: Overview["projects"][number] }) {
  return (
    <Link href={`/intelligent-developer/${project.id}`} className="block border-b border-white/10 py-5 hover:bg-white/[0.025]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="min-w-0 max-w-2xl break-words font-medium">{project.title}</h3>
        <Status project={project} />
      </div>
      <p className="mt-2 text-xs text-zinc-400">Intelligent Developer · {when(project.latest?.created_at ?? project.updated_at)}</p>
      {project.latest && project.latest.author !== "owner" && <p className="mt-2 line-clamp-2 break-words text-sm text-zinc-400">{project.latest.body.replace(/[#*`>|]+/g, "")}</p>}
    </Link>
  );
}

/** On Katie's home page: the projects that wait for the owner, and what was finished in the last day. Whatever ID answers, that page keeps working. */
export function IntelligentDeveloperAttention() {
  const { data } = useResource<Partial<Overview>>(API, 60_000);
  return <>{data?.projects?.filter((project) => !project.is_test && (project.status === "waiting"
    || (project.status === "completed" && Date.now() - Date.parse(project.finished_at ?? "") < 86_400_000))).map((project) => <ProjectRow key={project.id} project={project} />)}</>;
}
