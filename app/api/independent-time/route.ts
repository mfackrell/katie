import { authenticateStandalonePrincipal,SessionVerificationUnavailable } from "@/lib/standalone-accounting/auth";
import { bridgeConfig,controlHeaders } from "@/lib/independent-time/owner-signing";
import { parseCommand,parseRecords,parseReceipt,parseSection,parseSnapshot,validCursor } from "@/lib/independent-time/owner-contract";
import { verifiedVercelWorkload } from "@/lib/independent-time/owner-transport";
import { createOwnerProxy } from "@/lib/independent-time/owner-proxy";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=25;

// Existing middleware also verifies the session and rejects non-owners. The
// route independently checks the authenticated principal before signed dispatch.
const proxy=createOwnerProxy({
  config:bridgeConfig,
  authenticate:authenticateStandalonePrincipal,
  verificationUnavailable:error=>error instanceof SessionVerificationUnavailable,
  headers:controlHeaders,
  verifiedWorkload:verifiedVercelWorkload,
  parseCommand,parseRecords,parseReceipt,parseSection,parseSnapshot,validCursor,
  fetch:(input,init)=>fetch(input,init)
});
export function GET(request:Request){return proxy(request,"GET");}
export function POST(request:Request){return proxy(request,"POST");}
