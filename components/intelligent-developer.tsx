"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import { SelfToolsOwnerSession } from "@/components/self-tools-owner-session";
import { useResource } from "@/components/workspace-data";

/** Intelligent Developer (ID) in Katie: assign a project, read its reports, answer it, and give it its keys. */
const API = "/api/intelligent-developer";
type Project = {
  id: string; title: string; is_test: boolean; model: string; created_at: string; updated_at: string; finished_at: string | null;
  status: "working" | "waiting" | "verifying" | "completed" | "stopped"; waiting_for: "answer" | "limit" | "fault" | null;
};
type Overview = {
  settings: { model: string; effort: string; paused: boolean; project_limit_usd: number; alive: boolean };
  connections: { service: string; host: string | null; updated_at: string }[];
  projects: (Project & { latest: { author: string; kind: string; body: string; created_at: string } | null })[];
};
type Check = { requirement?: string; passed?: boolean; evidence?: string };
type Message = {
  id: number; author: "owner" | "developer" | "verifier" | "system"; kind: string; body: string; seen: boolean; created_at: string;
  detail: { urls?: string[]; checks?: Check[]; verifier?: string };
};
type Detail = {
  project: Project & { effort: string };
  messages: Message[];
  activity: { id: number; role: string; kind: string; summary: string; created_at: string }[];
  machines: { role: string; state: string; heartbeat_at: string | null }[];
  usage: {
    spent_usd: number; limit_usd: number; model_calls: number; input_tokens: number; output_tokens: number;
    cache_read_tokens: number; machine_hours: number; commissioned_agents: number;
  };
};
const models: Record<string, string> = { "claude-opus-5-6": "Opus 5.6", "gpt-6.3-astra": "Astra 6.3" };
const efforts: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Very high", max: "Highest" };
const keys: Record<string, { name: string; use: string; href: string }> = {
  github: { name: "GitHub", use: "code", href: "https://github.com/settings/tokens" },
  vercel: { name: "Vercel", use: "publishing", href: "https://vercel.com/account/settings/tokens" },
  supabase: { name: "Supabase", use: "databases", href: "https://supabase.com/dashboard/account/tokens" },
};

const quiet = "inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-40";
const main = "min-h-11 rounded-xl bg-emerald-400 px-6 py-3 font-semibold text-zinc-950 disabled:opacity-40";
const input = "w-full min-w-0 rounded-xl border border-white/15 bg-zinc-900 px-4 py-3 text-base outline-none focus:border-emerald-400";
const page = "mx-auto max-w-5xl px-5 py-10 sm:px-10";
const when = (value: string) => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const ended = (project: Project) => project.status === "completed" || project.status === "stopped";

function statusOf(project: Project) {
  if (project.status === "waiting") return { answer: "Needs your answer", limit: "Paused at its limit", fault: "Paused by a problem" }[project.waiting_for ?? "answer"];
  return { working: "Working", verifying: "Checking the result", completed: "Done", stopped: "Stopped" }[project.status];
}

function Status({ project }: { project: Project }) {
  const color = project.status === "waiting" ? "border-amber-400/30 text-amber-200" : project.status === "completed" ? "border-emerald-400/30 text-emerald-200" : "border-white/10 text-zinc-300";
  return <span className={`inline-flex shrink-0 rounded-full border px-3 py-1 text-xs ${color}`}>{statusOf(project)}</span>;
}

function Problem({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="my-3 rounded-xl border border-amber-400/30 p-4 text-sm text-amber-100">{children}</p> : null;
}

function Section({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="border-t border-white/10 [&[open]>summary>span]:rotate-180">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-3 font-medium">{title}<span aria-hidden className="text-zinc-500">▾</span></summary>
      <div className="pb-6">{children}</div>
    </details>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function act<T = unknown>(body: Record<string, unknown>): Promise<T | null> {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
      const answer = await response?.json().catch(() => null);
      if (response?.ok) return answer as T;
      setError(answer?.error ?? "Katie could not be reached. Try again in a moment.");
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, act };
}

/** What was typed stays in this browser until it is sent. */
function useDraft(key: string) {
  const name = `intelligent-developer.${key}`, [text, setText] = useState("");
  useEffect(() => { try { setText(localStorage.getItem(name) ?? ""); } catch {} }, [name]);
  return [text, (value: string) => {
    setText(value);
    try { if (value) localStorage.setItem(name, value); else localStorage.removeItem(name); } catch {}
  }] as const;
}

function ProjectRow({ project }: { project: Overview["projects"][number] }) {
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

/** On Katie's home page: the projects that wait for the owner, and what was finished in the last day. */
export function IntelligentDeveloperAttention() {
  const { data } = useResource<Overview>(API, 60_000);
  return <>{data?.projects.filter((project) => !project.is_test && (project.status === "waiting"
    || (project.status === "completed" && Date.now() - Date.parse(project.finished_at ?? "") < 86_400_000))).map((project) => <ProjectRow key={project.id} project={project} />)}</>;
}

function Assign() {
  const [text, setText] = useDraft("assignment"), { busy, error, act } = useAction(), router = useRouter(), request = useRef("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    // The same text is never assigned twice, however often it is sent.
    request.current ||= crypto.randomUUID();
    const answer = await act<{ project: string }>({ action: "assign", request: request.current, assignment: text });
    if (!answer) return;
    setText("");
    router.push(`/intelligent-developer/${answer.project}`);
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <textarea rows={6} className={input} aria-label="What should it build?" placeholder="Describe the project in your own words: what it should do, and how you will know it is done."
        value={text} onChange={(event) => { request.current = ""; setText(event.target.value); }} />
      <Problem>{error}</Problem>
      <div className="mt-4 flex justify-end">
        <button className={main} disabled={busy || text.trim().length < 10}>{busy ? "Assigning…" : "Assign the project"}</button>
      </div>
    </form>
  );
}

function Key({ service, connection, onChanged }: { service: string; connection?: Overview["connections"][number]; onChanged: () => void }) {
  const [secret, setSecret] = useState(""), [open, setOpen] = useState(false), { busy, error, act } = useAction(), known = keys[service];
  async function save(body: Record<string, unknown>) {
    if (!(await act(body))) return;
    setSecret("");
    setOpen(false);
    onChanged();
  }
  return (
    <div className="border-b border-white/10 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-words">
          <span className="font-medium">{known?.name ?? service}</span>{" "}
          <span className="text-sm text-zinc-400">{known ? `for ${known.use}` : connection?.host}</span>{" "}
          <span className={`text-sm ${connection ? "text-emerald-300" : "text-amber-200"}`}>{connection ? "connected" : "not connected"}</span>
        </p>
        {connection && !open && (
          <div className="flex gap-2">
            {known && <button type="button" className={quiet} onClick={() => setOpen(true)}>Replace key</button>}
            <button type="button" className={quiet} disabled={busy} onClick={() => void save({ action: "disconnect", service })}>Disconnect</button>
          </div>
        )}
      </div>
      {known && (open || !connection) && (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void save({ action: "connect", service, secret }); }}>
          <input type="password" autoComplete="off" className={`${input} basis-60 grow`} aria-label={`${known.name} key`} placeholder={`Paste a ${known.name} key`} value={secret} onChange={(event) => setSecret(event.target.value)} />
          <button className={quiet} disabled={busy || !secret}>{busy ? "Checking…" : "Save"}</button>
          <a className={quiet} href={known.href} target="_blank" rel="noreferrer">Create a key ↗</a>
          {service === "github" && <button type="button" className={quiet} disabled={busy} onClick={() => void save({ action: "connect", service, katie: true })}>Use Katie’s GitHub access</button>}
        </form>
      )}
      <Problem>{error}</Problem>
    </div>
  );
}

function OtherService({ onChanged }: { onChanged: () => void }) {
  const empty = { service: "", host: "", secret: "", header: "Authorization", prefix: "Bearer" }, [value, setValue] = useState(empty), { busy, error, act } = useAction();
  const field = (key: keyof typeof empty, label: string, type = "text") => (
    <label className="block text-sm text-zinc-300">{label}
      <input type={type} autoComplete="off" autoCapitalize="none" className={`${input} mt-1`} value={value[key]} onChange={(event) => setValue({ ...value, [key]: event.target.value })} />
    </label>
  );
  return (
    <Section title="Add another service">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void act({ action: "connect", ...value }).then((done) => { if (done) { setValue(empty); onChanged(); } }); }}>
        {field("service", "Name, such as stripe")}
        {field("host", "Address, such as api.stripe.com")}
        {field("secret", "Key", "password")}
        {field("header", "Header that carries the key")}
        {field("prefix", "Word before the key, if any")}
        <div className="flex items-end"><button className={quiet} disabled={busy || !value.service || !value.host || !value.secret}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
      <Problem>{error}</Problem>
    </Section>
  );
}

function Connections({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const of = (service: string) => data.connections.find((connection) => connection.service === service);
  return (
    <>
      <p className="text-sm leading-6 text-zinc-400">ID works with keys of its own. They are stored encrypted, are never shown again, and never reach its machine: they are added on the way out.</p>
      {Object.keys(keys).map((service) => <Key key={service} service={service} connection={of(service)} onChanged={onChanged} />)}
      {data.connections.filter((connection) => !keys[connection.service]).map((connection) => <Key key={connection.service} service={connection.service} connection={connection} onChanged={onChanged} />)}
      <OtherService onChanged={onChanged} />
    </>
  );
}

function Settings({ settings, onChanged }: { settings: Overview["settings"]; onChanged: () => void }) {
  const { busy, error, act } = useAction(), [limit, setLimit] = useState(String(settings.project_limit_usd));
  const save = (body: Record<string, unknown>) => void act({ action: "configure", ...body }).then((done) => { if (done) onChanged(); });
  const choice = (label: string, options: Record<string, string>, value: string, key: string) => (
    <label className="block text-sm text-zinc-300">{label}
      <select className={`${input} mt-1`} disabled={busy} value={value} onChange={(event) => save({ [key]: event.target.value })}>
        {Object.entries(options).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
  return (
    <>
      <p className="mb-4 text-sm text-zinc-400">These apply to the projects you assign from now on. A project keeps what it started with.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {choice("Model", models, settings.model, "model")}
        {choice("Thinking effort", efforts, settings.effort, "effort")}
        <form onSubmit={(event) => { event.preventDefault(); save({ project_limit_usd: Number(limit) }); }}>
          <label className="block text-sm text-zinc-300">Limit for each project, in dollars
            <span className="mt-1 flex gap-2">
              <input inputMode="decimal" className={input} value={limit} onChange={(event) => setLimit(event.target.value)} />
              <button className={quiet} disabled={busy || !(Number(limit) >= 1 && Number(limit) <= 1000) || Number(limit) === settings.project_limit_usd}>Save</button>
            </span>
          </label>
        </form>
      </div>
      <button type="button" className={`${quiet} mt-4`} disabled={busy} onClick={() => save({ paused: !settings.paused })}>{settings.paused ? "Let ID work again" : "Pause all work of ID"}</button>
      <Problem>{error}</Problem>
    </>
  );
}

export function IntelligentDeveloperHome() {
  const { data, error, loading, refresh } = useResource<Overview>(API), [tests, setTests] = useState(false);
  const missing = Object.keys(keys).filter((service) => service !== "github" && !data?.connections.some((connection) => connection.service === service));
  const projects = data?.projects.filter((project) => tests || !project.is_test) ?? [];
  return (
    <div className={page}>
      <header className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">Intelligent Developer</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">One autonomous engineer. Give it a project in plain English: it decides how to build it, releases it, and reports here when it needs you or is done.</p>
      </header>
      <SelfToolsOwnerSession />
      {error && !data && <Problem>{error} Sign in as the owner if you have not yet.</Problem>}
      {loading && <p role="status" className="py-6 text-zinc-400">Loading…</p>}
      {data && (
        <>
          {data.settings.paused && <Problem>ID is paused. Nothing is worked on until you let it work again under “Settings” below.</Problem>}
          {!data.settings.alive && <Problem>ID has not reported in for a few minutes. What you assign is kept and starts as soon as it is back.</Problem>}
          <Assign />
          <h2 className="mt-10 text-lg font-semibold">Projects</h2>
          {projects.map((project) => <ProjectRow key={project.id} project={project} />)}
          {!projects.length && <p className="py-6 text-zinc-400">No projects yet. Describe the first one above.</p>}
          {data.projects.some((project) => project.is_test) && (
            <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-zinc-400"><input type="checkbox" checked={tests} onChange={(event) => setTests(event.target.checked)} />Show test projects</label>
          )}
          <div className="mt-10">
            <Section title={missing.length ? `Connections: ${missing.map((service) => keys[service].name).join(" and ")} missing` : "Connections"} open={missing.length > 0}><Connections data={data} onChanged={refresh} /></Section>
            <Section title="Settings"><Settings key={data.settings.project_limit_usd} settings={data.settings} onChanged={refresh} /></Section>
          </div>
        </>
      )}
    </div>
  );
}

function Reply({ project, onSent }: { project: Project; onSent: () => void }) {
  const [text, setText] = useDraft(`reply.${project.id}`), [amount, setAmount] = useState(""), { busy, error, act } = useAction();
  const send = (body: string) => void act({ action: "message", project: project.id, body }).then((done) => { if (done) { setText(""); setAmount(""); onSent(); } });
  return (
    <div className="my-6">
      {project.waiting_for === "limit" && (
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); send(`Raise the spending limit to $${amount}`); }}>
          <label className="block text-sm text-zinc-300">New limit for this project, in dollars
            <input inputMode="decimal" className={`${input} mt-1`} value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))} />
          </label>
          <button className={main} disabled={busy || !/^\d+(\.\d{1,2})?$/.test(amount)}>Raise and continue</button>
        </form>
      )}
      <form onSubmit={(event) => { event.preventDefault(); send(text); }}>
        <textarea rows={3} className={input} aria-label="Message to Intelligent Developer" placeholder={project.waiting_for === "answer" ? "Your answer…" : "Write to ID…"} value={text} onChange={(event) => setText(event.target.value)} />
        <div className="mt-2 flex justify-end"><button className={main} disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</button></div>
      </form>
      <Problem>{error}</Problem>
    </div>
  );
}

function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="space-y-3 text-sm">
      {checks.map((check, index) => (
        <li key={index} className="break-words">
          <span aria-hidden className={check.passed ? "text-emerald-300" : "text-amber-200"}>{check.passed ? "✓" : "✗"}</span> <span className="sr-only">{check.passed ? "Passed: " : "Not passed: "}</span>{check.requirement}
          <p className="mt-1 pl-5 text-zinc-400">{check.evidence}</p>
        </li>
      ))}
    </ul>
  );
}

function Entry({ message }: { message: Message }) {
  const { author, kind, detail } = message, checks = Array.isArray(detail.checks) ? detail.checks : [], urls = Array.isArray(detail.urls) ? detail.urls : [];
  const text = author === "owner" ? <p className="whitespace-pre-wrap break-words leading-7">{message.body}</p> : <div className="min-w-0 break-words"><AssistantMarkdown>{message.body}</AssistantMarkdown></div>;
  const folded = { assignment: "Your assignment", delivery: "Finished its work and asked for the independent check", verification: "The independent check found something to put right" }[kind];
  const border = kind === "blocker" ? "border-amber-400/60" : kind === "completion" ? "border-emerald-400/60" : author === "owner" ? "border-sky-400/40" : "border-white/15";
  return (
    <li className={`border-l-2 py-1 pl-4 ${border}`}>
      <p className="mb-2 text-xs text-zinc-400">
        {{ owner: "You", developer: "Intelligent Developer", verifier: "Independent check", system: "Katie" }[author]}
        {{ blocker: " needs your answer", completion: " is done" }[kind]} · {when(message.created_at)}{author === "owner" && kind === "message" && !message.seen && " · not read yet"}
      </p>
      {folded ? <details><summary className="min-h-11 cursor-pointer py-2">{folded}</summary>{text}</details> : text}
      {!folded && urls.map((url) => /^https:\/\//.test(url) && <p key={url} className="mt-3"><a className="break-all text-sky-300 underline underline-offset-4" href={url} target="_blank" rel="noreferrer">{url}</a></p>)}
      {kind === "completion" && checks.length > 0 && <details className="mt-3"><summary className="min-h-11 cursor-pointer py-2 text-emerald-200">Checked independently in production: {checks.length} of {checks.length} passed</summary><Checks checks={checks} /></details>}
    </li>
  );
}

export function IntelligentDeveloperProject({ id }: { id: string }) {
  const { data, error, loading, refresh } = useResource<Detail>(`${API}?project=${encodeURIComponent(id)}`), stop = useAction(), [stopping, setStopping] = useState(false);
  const project = data?.project, usage = data?.usage, machine = data?.machines.find((entry) => entry.role === (project?.status === "verifying" ? "verifier" : "developer"));
  const present = machine?.state === "on" && Date.now() - Date.parse(machine.heartbeat_at ?? "") < 180_000, doing = data?.activity[0];
  return (
    <div className={page}>
      <Link href="/intelligent-developer" className="inline-flex min-h-11 items-center text-sm text-emerald-300">← All projects</Link>
      {error && !data && <Problem>{error} Sign in as the owner if you have not yet.</Problem>}
      {loading && <p role="status" className="py-6 text-zinc-400">Loading…</p>}
      {data && project && usage && (
        <>
          <header className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <h1 className="min-w-0 break-words text-2xl font-semibold tracking-tight">{project.title}</h1>
            <Status project={project} />
          </header>
          {(project.status === "working" || project.status === "verifying") && (
            <p className="mt-3 break-words text-sm text-zinc-400">{present ? doing ? `${doing.summary} · ${when(doing.created_at)}` : "Getting started" : "Its machine is starting"}</p>
          )}
          {!ended(project) && <Reply project={project} onSent={refresh} />}
          <ul aria-label="Messages" className="my-8 space-y-6">{[...data.messages].reverse().map((message) => <Entry key={message.id} message={message} />)}</ul>
          <Section title="What it has been doing">
            <ul className="space-y-2 text-sm">{data.activity.map((entry) => <li key={entry.id} className="break-words"><span className="text-zinc-500">{when(entry.created_at)}{entry.role === "verifier" && " · independent check"}</span><br />{entry.summary}</li>)}</ul>
            {!data.activity.length && <p className="text-sm text-zinc-400">Nothing yet.</p>}
          </Section>
          <Section title="Usage and limit">
            <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
              {Object.entries({
                "Model": `${models[project.model] ?? project.model}, ${(efforts[project.effort] ?? project.effort).toLowerCase()} effort`,
                "Used of its limit": `$${usage.spent_usd.toFixed(2)} of $${usage.limit_usd.toFixed(2)}`,
                "Model calls": usage.model_calls.toLocaleString(),
                "Agents it commissioned": usage.commissioned_agents.toLocaleString(),
                "Tokens read": `${(usage.input_tokens + usage.cache_read_tokens).toLocaleString()} (${usage.cache_read_tokens.toLocaleString()} from cache)`,
                "Tokens written": usage.output_tokens.toLocaleString(),
                "Machine time": `${usage.machine_hours} hours`,
              }).map(([name, value]) => <div key={name} className="flex justify-between gap-4 border-b border-white/5 py-1"><dt className="text-zinc-400">{name}</dt><dd className="text-right">{value}</dd></div>)}
            </dl>
            {!ended(project) && <p className="mt-3 text-sm text-zinc-400">To change the limit, write “raise the spending limit to $…” with the new total.</p>}
          </Section>
          {!ended(project) && <button type="button" className={`${quiet} mt-4`} onClick={() => setStopping(true)}>Stop this project</button>}
          {stopping && (
            <DeleteConfirmationDialog title="Stop this project?" description="ID stops working on it for good. What it has built and published stays as it is." confirmLabel="Stop the project" busy={stop.busy} error={stop.error}
              onCancel={() => setStopping(false)} onConfirm={() => void stop.act({ action: "stop", project: project.id }).then((done) => { if (done) { setStopping(false); refresh(); } })} />
          )}
        </>
      )}
    </div>
  );
}
