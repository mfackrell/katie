import { NextRequest, NextResponse } from "next/server";
import { assertCronAuth } from "@/lib/runpod/durable-results";
import { runMemorySelectionEvaluation } from "@/lib/memory/selection-evaluation";

/** Scheduled and temporary: see lib/memory/selection-evaluation.ts. */
export async function GET(request: NextRequest) {
  if (!assertCronAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const result = await runMemorySelectionEvaluation(Date.now() + 100_000);
    if (result.active) console.info("[MemoryEvaluation] run_complete", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.warn("[MemoryEvaluation] run_failed", { error: error instanceof Error ? error.message : "unknown" });
    return NextResponse.json({ error: "Memory evaluation failed." }, { status: 503 });
  }
}
export const runtime = "nodejs";
export const maxDuration = 300;
