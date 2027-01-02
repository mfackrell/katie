// The only door to Intelligent Developer's records. It opens for one caller: the production runtime
// of the Vercel project "intelligent-developer", recognised by the identity token its host signs for
// every request. Behind it are ID's own functions and nothing else of this database.
export {};
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };

const ISSUER = "https://oidc.vercel.com/mark-fackrells-projects";
const CALLER = { iss: ISSUER, aud: "https://vercel.com/mark-fackrells-projects", owner_id: "team_fkQW9U6HmEWorlK5vgi0cOmb", project_id: "prj_ls0ZTbC5GAclFGbBhiYpwLEInTwX", environment: "production" };
const CALLS = new Set(["tick", "claim_machine", "credentials", "machine_result", "brief", "sync", "reserve", "settle", "report", "ask", "halt",
  "resources", "remember", "recall", "forget", "request_completion", "submit_verdict"]);

type Key = JsonWebKey & { kid?: string };
const keys = new Map<string, CryptoKey>();
let fetched = 0;
async function signingKey(kid: string) {
  // Keys are read once, and again when the host signs with a new one.
  if (!keys.has(kid) && Date.now() - fetched > 30_000) {
    const response = await fetch(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("The signing keys could not be read");
    fetched = Date.now();
    for (const key of ((await response.json()) as { keys: Key[] }).keys) {
      if (key.kid && key.kty === "RSA") keys.set(key.kid, await crypto.subtle.importKey("jwk", key, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    }
  }
  return keys.get(kid);
}
const bytes = (part: string) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (part: string) => JSON.parse(new TextDecoder().decode(bytes(part)));

async function isRuntime(token: string) {
  const [head, body, signature, more] = token.split(".");
  if (!head || !body || !signature || more !== undefined) return false;
  let header: { alg?: string; kid?: string }, claims: Record<string, unknown>, signed: Uint8Array<ArrayBuffer>;
  try { header = json(head); claims = json(body); signed = bytes(signature); } catch { return false; }
  const now = Date.now() / 1000;
  if (header.alg !== "RS256" || !header.kid || !Object.entries(CALLER).every(([name, value]) => claims[name] === value)) return false;
  if (typeof claims.exp !== "number" || claims.exp < now - 30 || (typeof claims.nbf === "number" && claims.nbf > now + 60)) return false;
  const key = await signingKey(header.kid);
  return !!key && crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signed, new TextEncoder().encode(`${head}.${body}`));
}

const answer = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
Deno.serve(async (request) => {
  if (request.method !== "POST") return answer({ error: { message: "Not found" } }, 404);
  try {
    if (!await isRuntime(/^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "")) return answer({ error: { code: "not_allowed", message: "Not allowed" } }, 401);
    const { call, args } = (await request.json()) as { call: string; args?: Record<string, unknown> };
    if (!CALLS.has(call)) return answer({ error: { code: "not_allowed", message: "Unknown call" } }, 404);
    const secrets = Deno.env.get("SUPABASE_SECRET_KEYS"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (secrets && JSON.parse(secrets).default);
    const response = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/intelligent_developer_${call}`, {
      method: "POST", headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify(Object.fromEntries(Object.entries(args ?? {}).map(([name, value]) => [`p_${name}`, value]))),
    });
    const text = await response.text(), result = text ? JSON.parse(text) : null;
    return response.ok ? answer({ result }) : answer({ error: { code: result?.code, message: result?.message } }, 422);
  } catch (error) {
    console.error("intelligent-developer-records", error instanceof Error ? error.message : error);
    return answer({ error: { message: "The records are not available right now" } }, 503);
  }
});
