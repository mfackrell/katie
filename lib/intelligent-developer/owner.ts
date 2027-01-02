import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";

/** The owner's side of Intelligent Developer (ID). It reads and changes ID's own records and nothing else. */
export class OwnerRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function records<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getSupabaseAdminClient().rpc<T>(`intelligent_developer_${name}`, args);
  if (!error) return data;
  let problem: { code?: string; message?: string } = {};
  try { problem = JSON.parse(error.message); } catch { /* not an answer of the database */ }
  if (problem.code === "22023") throw new OwnerRequestError(problem.message!, 400);
  if (problem.code === "23514" || problem.code === "22P02") throw new OwnerRequestError("This value is not allowed.", 400);
  if (problem.code === "P0002") throw new OwnerRequestError("This project does not exist.", 404);
  if (problem.code === "55000") throw new OwnerRequestError(problem.message!, 409);
  throw new OwnerRequestError("The records of Intelligent Developer cannot be reached right now. Try again in a moment.", 503);
}

export const overview = () => records<{ connections: { service: string }[] }>("overview");

export async function detail(project: string) {
  const found = await records<unknown>("detail", { p_project: project });
  if (!found) throw new OwnerRequestError("This project does not exist.", 404);
  return found;
}

const services: Record<string, { name: string; check: string }> = {
  github: { name: "GitHub", check: "https://api.github.com/user" },
  vercel: { name: "Vercel", check: "https://api.vercel.com/v2/user" },
  supabase: { name: "Supabase", check: "https://api.supabase.com/v1/projects" },
};

/** A key is tried with its service before it is kept, so a wrong one is noticed now and not in the middle of a project. */
async function connect(service: string, secret: string, address: { host?: string; header?: string; prefix?: string } = {}) {
  const key = secret.trim(), known = services[service];
  if (!/^[\x21-\x7e]{8,8000}$/.test(key)) throw new OwnerRequestError("This does not look like a key.", 400);
  if (known) {
    const answer = await fetch(known.check, {
      headers: { Authorization: `Bearer ${key}`, "User-Agent": "Katie" }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    await answer?.body?.cancel();
    if (answer?.status === 401 || answer?.status === 403) throw new OwnerRequestError(`${known.name} did not accept this key.`, 400);
    if (!answer?.ok) throw new OwnerRequestError(`${known.name} could not check this key right now. Try again in a moment.`, 503);
  } else if (!address.host) throw new OwnerRequestError("Name the address of the service, such as api.example.com.", 400);
  await records("connect", { p_service: service, p_secret: key, p_host: address.host ?? null, p_header: address.header ?? null, p_prefix: address.prefix ?? null });
}

const katiesGithub = () => process.env.GITHUB_TOKEN ?? process.env.GITHUB_PAT ?? process.env.GH_TOKEN;

export async function act(input: unknown): Promise<unknown> {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : undefined);
  switch (body.action) {
    case "assign": {
      // The first project starts with the GitHub access Katie already has, unless the owner connected another one.
      const github = katiesGithub();
      if (github && !(await overview()).connections.some((connection) => connection.service === "github")) {
        await connect("github", github).catch((error: unknown) => console.warn("intelligent-developer: GitHub was not connected:", error instanceof Error ? error.message : error));
      }
      return { project: await records<string>("assign", { p_request: text("request") ?? null, p_assignment: text("assignment") ?? null }) };
    }
    case "message":
      return { status: await records<string>("owner_message", { p_project: text("project") ?? null, p_body: text("body") ?? null }) };
    case "stop":
      await records("stop", { p_project: text("project") ?? null });
      return { ok: true };
    case "configure":
      await records("configure", {
        p_model: text("model") ?? null, p_effort: text("effort") ?? null,
        p_project_limit_usd: typeof body.project_limit_usd === "number" ? body.project_limit_usd : null,
        p_paused: typeof body.paused === "boolean" ? body.paused : null,
      });
      return { ok: true };
    case "connect": {
      const service = (text("service") ?? "").trim().toLowerCase(), secret = body.katie === true && service === "github" ? katiesGithub() : text("secret");
      await connect(service, secret ?? "", { host: text("host")?.trim() || undefined, header: text("header")?.trim() || undefined, prefix: text("prefix")?.trim() });
      return { ok: true };
    }
    case "disconnect":
      await records("disconnect", { p_service: text("service") ?? null });
      return { ok: true };
    default:
      throw new OwnerRequestError("Unknown action.", 400);
  }
}
