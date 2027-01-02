import { authenticateStandalonePrincipal, SessionVerificationUnavailable, StandaloneAuthorizationError } from "@/lib/standalone-accounting/auth";
import { act, detail, overview, OwnerRequestError } from "@/lib/intelligent-developer/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store, private" } });

// The middleware admits only the owner here. This route checks the same thing for itself.
async function forOwner(request: Request, work: () => Promise<unknown>) {
  try {
    const principal = await authenticateStandalonePrincipal(request);
    if (principal.isAnonymous || principal.id !== process.env.KATIE_OWNER_AUTH_USER_ID) return reply({ error: "Sign in as the owner first." }, 403);
    return reply(await work());
  } catch (error) {
    if (error instanceof OwnerRequestError) return reply({ error: error.message }, error.status);
    if (error instanceof SessionVerificationUnavailable) return reply({ error: "Your sign-in could not be checked right now. Try again in a moment." }, 503);
    if (error instanceof StandaloneAuthorizationError) return reply({ error: "Sign in as the owner first." }, 401);
    if (error instanceof SyntaxError) return reply({ error: "The request could not be read." }, 400);
    console.error("intelligent-developer:", error instanceof Error ? error.message : error);
    return reply({ error: "This did not work. Try again in a moment." }, 500);
  }
}

export function GET(request: Request) {
  const project = new URL(request.url).searchParams.get("project");
  return forOwner(request, () => (project ? detail(project) : overview()));
}

export function POST(request: Request) {
  return forOwner(request, async () => act(await request.json()));
}
