// Incremental deployed acceptance. The browser verification of a deployed build
// runs in units (see runAcceptanceUnits) across scheduler ticks: each tick runs
// the pending units within a browser time budget, every complete unit is
// stored, and the final result is assembled once all units are complete.
// Infrastructure faults (inconclusive units) are retried on later ticks within
// policy bounds and are never reported as product failures. General for every
// project and caller; nothing here belongs to one project.
import type {AcceptanceUnit, ControlEntry, InfrastructureReason, UnitResult} from '../../scripts/project-browser-engine.mjs';

export const DEPLOYED_ACCEPTANCE_POLICY = Object.freeze({
  /** Browser time of one invocation (ms). The route ends at 240 s and other work of the tick shares it. */
  browserBudgetMs: 100_000,
  /** Inconclusive (infrastructure) attempts of one unit, or of the protection handshake, before the acceptance stops as an infrastructure impediment. */
  maxUnitAttempts: 4,
  /** Longest time (ms) from the first attempt under one binding until every unit is complete; beyond it the acceptance stops as an infrastructure impediment. */
  maxTotalMs: 60 * 60_000,
});
export type DeployedAcceptancePolicy = typeof DEPLOYED_ACCEPTANCE_POLICY;

/** Callers of deployed acceptance; open set (the store accepts any lower-case identifier). */
export type AcceptancePurpose = 'browser_check' | 'assessment_visual' | 'release_preview' | 'release_production' | 'release_live';
export type AcceptanceBinding = {projectId: string; purpose: AcceptancePurpose; headSha: string; deploymentId: number; statusId: number;
  contractHash: string; engineVersion: string};
export type StoredUnit = {unit: string; status: 'complete' | 'inconclusive'; attempts: number; reason: string | null; detail: string | null;
  firstAttemptAt: string; result: unknown};
export type AcceptanceStore = {
  read(binding: AcceptanceBinding): Promise<StoredUnit[]>;
  store(binding: AcceptanceBinding, entry: {unit: string; status: 'complete' | 'inconclusive'; result?: unknown; reason?: string; detail?: string}): Promise<StoredUnit>;
  discard(binding: AcceptanceBinding): Promise<void>;
};
export type UnitRunner = (units: AcceptanceUnit[], options: {deadline: number; controls: Record<string, ControlEntry>;
  onUnit: (result: UnitResult) => Promise<void>}) => Promise<UnitResult[]>;
/** Thrown by `open` for a failed protection handshake that a later attempt may pass. */
export const HANDSHAKE_UNIT = 'protection';

export type UnitProgress =
  | {state: 'complete'; results: Map<string, unknown>}
  | {state: 'pending'; reason: InfrastructureReason | null; detail: string; completed: number; total: number}
  | {state: 'unavailable'; reason: InfrastructureReason; detail: string; attempts: number};

// Stored form of a unit result: JSON only (capture bytes as base64).
export function serializeUnit(result: unknown): unknown {
  const value = result as {image?: unknown} | null;
  return value && Buffer.isBuffer(value.image) ? {...value, image: {base64: value.image.toString('base64')}} : result;
}
export function deserializeUnit<T>(stored: unknown): T {
  const value = stored as {image?: {base64?: unknown}} | null;
  return (value && typeof value.image?.base64 === 'string' ? {...value, image: Buffer.from(value.image.base64, 'base64')} : stored) as T;
}

const describe = (reason: string | null, detail: string | null) => reason ? reason + (detail ? ' (' + detail.slice(0, 240) + ')' : '') : '';

// One tick. `open` performs the protection handshake and returns the unit
// runner for this tick; it throws an error with `handshake: true` for a
// handshake failure that may pass later (anything else propagates).
export async function advanceAcceptanceUnits(input: {binding: AcceptanceBinding; units: AcceptanceUnit[]; store: AcceptanceStore;
  open: () => Promise<UnitRunner>; now?: () => number; policy?: DeployedAcceptancePolicy; deadline?: number}): Promise<UnitProgress> {
  const {binding, units, store} = input, now = input.now ?? Date.now, policy = input.policy ?? DEPLOYED_ACCEPTANCE_POLICY;
  const rows = new Map((await store.read(binding)).map(row => [row.unit, row]));
  const complete = () => units.every(unit => rows.get(unit.id)?.status === 'complete');
  const done = (): UnitProgress => ({state: 'complete', results: new Map(units.map(unit => [unit.id, deserializeUnit(rows.get(unit.id)!.result)]))});
  const bound = (): UnitProgress | null => {
    const exhausted = [...rows.values()].find(row => row.status === 'inconclusive' && row.attempts >= policy.maxUnitAttempts);
    if (exhausted) return {state: 'unavailable', reason: (exhausted.unit === HANDSHAKE_UNIT ? 'protection' : exhausted.reason) as InfrastructureReason,
      detail: `Deployed acceptance unit ${exhausted.unit} stayed inconclusive after ${exhausted.attempts} attempts: ${describe(exhausted.reason, exhausted.detail)}`,
      attempts: exhausted.attempts};
    const first = Math.min(...[...rows.values()].map(row => Date.parse(row.firstAttemptAt)).filter(Number.isFinite));
    if (Number.isFinite(first) && now() - first > policy.maxTotalMs) {
      const last = [...rows.values()].filter(row => row.status === 'inconclusive').sort((a, b) => b.attempts - a.attempts)[0];
      return {state: 'unavailable', reason: (last?.unit === HANDSHAKE_UNIT ? 'protection' : last?.reason ?? 'deadline') as InfrastructureReason,
        detail: `Deployed acceptance did not complete within ${Math.round(policy.maxTotalMs / 60_000)} minutes of its first attempt` + (last ? ': ' + describe(last.reason, last.detail) : ''),
        attempts: last?.attempts ?? 0};
    }
    return null;
  };
  if (complete()) return done();
  const stopped = bound();
  if (stopped) return stopped;
  let runner: UnitRunner;
  try { runner = await input.open(); }
  catch (error) {
    if ((error as {handshake?: unknown} | null)?.handshake !== true) throw error;
    const row = await store.store(binding, {unit: HANDSHAKE_UNIT, status: 'inconclusive', reason: 'protection', detail: String((error as Error).message).slice(0, 300)});
    rows.set(HANDSHAKE_UNIT, row);
    return bound() ?? {state: 'pending', reason: 'protection', detail: 'The protection handshake of the deployment did not succeed (attempt ' + row.attempts + '); retrying on a later tick.',
      completed: units.filter(unit => rows.get(unit.id)?.status === 'complete').length, total: units.length};
  }
  const controls: Record<string, ControlEntry> = {};
  for (const unit of units) if (unit.kind === 'control' && rows.get(unit.id)?.status === 'complete') controls[unit.profile] = deserializeUnit(rows.get(unit.id)!.result);
  const pending = units.filter(unit => rows.get(unit.id)?.status !== 'complete');
  let fault: {reason: InfrastructureReason; detail: string} | null = null;
  await runner(pending, {deadline: Math.min(input.deadline ?? Infinity, now() + policy.browserBudgetMs), controls, onUnit: async result => {
    if (result.status === 'complete') rows.set(result.unit.id, await store.store(binding, {unit: result.unit.id, status: 'complete', result: serializeUnit(result.result)}));
    else if (result.status === 'inconclusive' && result.started) {
      rows.set(result.unit.id, await store.store(binding, {unit: result.unit.id, status: 'inconclusive', reason: result.reason, detail: result.detail}));
      fault = {reason: result.reason, detail: result.detail};
    }
  }});
  if (complete()) return done();
  const completed = units.filter(unit => rows.get(unit.id)?.status === 'complete').length;
  const last = fault as {reason: InfrastructureReason; detail: string} | null;
  return bound() ?? {state: 'pending', reason: last?.reason ?? null, completed, total: units.length,
    detail: `Deployed acceptance in progress: ${completed} of ${units.length} units complete` + (last ? `; infrastructure fault ${describe(last.reason, last.detail)}, retrying on a later tick.` : '; continuing on the next tick.')};
}

// The database store (service role; guarded functions of migration 20261218210000).
export function databaseAcceptanceStore(rpc: <T>(name: string, args: Record<string, unknown>) => Promise<T>): AcceptanceStore {
  return {
    read: async binding => (await rpc<StoredUnit[] | null>('deployed_acceptance_read', {p_binding: binding})) ?? [],
    store: (binding, entry) => rpc<StoredUnit>('deployed_acceptance_store', {p_binding: binding, p_unit: entry.unit, p_status: entry.status,
      p_result: entry.result ?? null, p_reason: entry.reason ?? null, p_detail: entry.detail ?? null}),
    discard: async binding => { await rpc('deployed_acceptance_discard', {p_binding: binding}); },
  };
}

// A store that lives for one call only (callers without persistence: the
// acceptance then has to complete within that call, or reports pending).
export function memoryAcceptanceStore(now: () => number = Date.now): AcceptanceStore {
  const rows = new Map<string, StoredUnit>(); let bound = '';
  const key = (binding: AcceptanceBinding) => JSON.stringify(binding);
  return {
    read: async binding => key(binding) === bound ? [...rows.values()] : [],
    store: async (binding, entry) => {
      if (key(binding) !== bound) { rows.clear(); bound = key(binding); }
      const old = rows.get(entry.unit);
      if (old?.status === 'complete') return old;
      const row: StoredUnit = {unit: entry.unit, status: entry.status, attempts: (old?.attempts ?? 0) + (entry.status === 'inconclusive' ? 1 : 0),
        reason: entry.reason ?? null, detail: entry.detail ?? null, firstAttemptAt: old?.firstAttemptAt ?? new Date(now()).toISOString(), result: entry.result ?? null};
      rows.set(entry.unit, row);
      return row;
    },
    discard: async () => { rows.clear(); bound = ''; },
  };
}
