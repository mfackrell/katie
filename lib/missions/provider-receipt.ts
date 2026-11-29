import {rpc} from './store';

export type MissionProviderReceipt = {
  id?: string;
  usage?: unknown;
  provider: string;
  model: string;
  operation: 'routing' | 'execution';
  nativeUsage?: unknown;
  requestId?: string;
  serviceTier?: string | null;
  responseStatus?: string;
};

/** Settle through the existing ledger first. Optional reporting cannot turn a
 * completed response into a model failure or cause another paid inference. */
export async function finishMissionCall(call: string, tokens: number | null, receipt?: MissionProviderReceipt, deadline = Infinity) {
  await rpc('finish_mission_call', {p_call: call, p_tokens: tokens});
  if (!receipt) return;
  const reportingMs = Math.min(1500, deadline - Date.now() - 5000);
  if (!(reportingMs > 0)) return; // Preserve the existing completion margin.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      rpc('finish_mission_call', {p_call: call, p_tokens: tokens, p_receipt: receipt}),
      new Promise<never>((_, reject) => {timer = setTimeout(() => reject(Error('Optional receipt timeout')), reportingMs);}),
    ]);
  } catch {
    // Includes rollout before the optional overload is installed. No prompts,
    // replies, credentials or raw errors enter the diagnostic.
    console.warn('[Mission usage] Optional provider receipt unavailable', {callId: call});
  } finally {if (timer) clearTimeout(timer);}
}
