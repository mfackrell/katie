import { NextRequest, NextResponse } from 'next/server';
import { assertCronAuth } from '@/lib/runpod/durable-results';
import { runConversationGrading } from '@/lib/models/conversation-grading';

/** Scheduled: grade a small sample of recent saved replies (see lib/models/conversation-grading.ts). */
export async function GET(request: NextRequest) {
  if (!assertCronAuth(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const result = await runConversationGrading(new Date().toISOString());
    console.info('[ConversationGrading] run_complete', result);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.warn('[ConversationGrading] run_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({ error: 'Conversation grading failed; existing grades retained.' }, { status: 503 });
  }
}
export const runtime = 'nodejs';
export const maxDuration = 300;
