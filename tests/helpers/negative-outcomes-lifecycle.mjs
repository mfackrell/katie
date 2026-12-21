// The negative-outcome lifecycle on the release's own definitions: an isolated PostgreSQL that holds the
// release as tests/fixtures/negative-outcomes-release.sql captured it, with or without the migration exactly as
// written, and the worker's own calls in its own order. Synthetic projects only; no real identifiers.
import {readFileSync} from 'node:fs';
import {startCluster} from './controller-hygiene-postgres.mjs';

export const MIGRATION = 'supabase/migrations/20261220070000_negative_outcomes_reach_manager.sql';
const RELEASE = 'tests/fixtures/negative-outcomes-release.sql';
const SCENARIOS = 'tests/fixtures/negative-outcomes-scenarios.sql';

export const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0];
export const scalar = async (db, sql, args = []) => { const row = await one(db, sql, args); return row ? Object.values(row)[0] : undefined; };

// Two template databases: the release ('released') and the release with the migration applied ('patched').
// Every scenario runs on its own copy of one of them.
export async function startRelease() {
  const cluster = await startCluster('negative-outcomes-lifecycle-');
  try {
    const admin = await cluster.connect();
    await admin.query('create role anon nologin; create role authenticated nologin; create role service_role nologin;');
    for (const [name, patched] of [['released', false], ['patched', true]]) {
      await admin.query('create database ' + name + ' template template0');
      const db = await cluster.connect(name);
      await db.query(readFileSync(RELEASE, 'utf8'));
      if (patched) await db.query(readFileSync(MIGRATION, 'utf8'));
      await db.query(readFileSync(SCENARIOS, 'utf8'));
      await db.end();
    }
    let copies = 0;
    const fresh = async (template = 'patched') => {
      const name = 'scenario_' + (++copies);
      await admin.query('create database ' + name + ' template ' + template);
      return cluster.connect(name);
    };
    return {fresh, stop: cluster.stop};
  } catch (error) { await cluster.stop(); throw error; }
}

// Synthetic rows are written as stored records, without the guards that admit them live.
export async function stored(db, sql, args = []) {
  await db.query('begin');
  try { await db.query('set local session_replication_role=replica'); const result = await db.query(sql, args); await db.query('commit'); return result; }
  catch (error) { await db.query('rollback'); throw error; }
}

// state: 'failed_review' (the final assessment's review failed a check), a lifecycle review job that is
// 'failed', 'expired_window' (its mission's window ran out before it ran), 'refused' (its contract window has
// passed) or 'completed', or null (no lifecycle mission).
export async function seed(db, {shape, covered = true, state = 'failed_review', contracted = true}) {
  await db.query('begin');
  let ids;
  try {
    await db.query('set local session_replication_role=replica');
    ids = await scalar(db, 'select public.fixture_negative_outcome_project($1,$2) ids', [shape, covered]);
    if (state === 'failed_review') ids.assessment = await scalar(db, 'select public.fixture_failed_final_assessment($1) m', [ids]);
    else if (state) ids.lifecycle = await scalar(db, 'select public.fixture_lifecycle_mission($1,$2,$3) m', [ids, state, contracted]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  if (state === 'failed') await failJob(db, ids.lifecycle.review, ids.lifecycle.mission, ids.lifecycle.failure);
  return ids;
}

// A running lifecycle job fails and its mission stops, through the release's own triggers: the failure is
// recorded as an exception of the worker's manager, who is flagged. The result is what the worker commits.
export async function failJob(db, job, mission, detail, result = {detail}) {
  await db.query(`update public.mission_assignments set status='failed',lease=null,lease_until=null,result=$3::jsonb,detail=$2,
    updated_at=clock_timestamp() where id=$1`, [job, detail, JSON.stringify(result)]);
  await db.query("update public.agent_missions set status='blocked',detail='An assignment exhausted recovery attempts.' where id=$1", [mission]);
}

// lib/missions/worker.ts for a management session whose command batch was refused before any decision was
// committed: the assignment fails and its session stops, as commit_mission_work records it.
export async function failSession(db, detail = 'Worker window unavailable within its bounded authority. No management inference was purchased.') {
  const claim = await claimAssignment(db);
  if (!claim) throw new Error('No management assignment was offered');
  if (claim.mission.project_kind !== 'management') throw new Error('The next assignment is not a management session: ' + claim.job.job_key);
  await db.query(`update public.mission_assignments set status='failed',lease=null,lease_until=null,detail=$2,
    result=jsonb_build_object('detail',$2::text,'managementCommandRejection',jsonb_build_object('code','fixture_rejection')) where id=$1`, [claim.job.id, detail]);
  await db.query("update public.agent_missions set status='blocked',detail=$2 where id=$1", [claim.mission.id, detail]);
  return {node: claim.mission.project_evidence?.organizationNodeId, mission: claim.mission.id};
}

// lib/projects/worker.ts advance() for an organization project: the scheduler first; then handled, blocked or
// waiting. When the scheduler leaves the project to its lifecycle branch, which decides a running mission, this
// suite lets the project wait.
export async function tick(db) {
  const claim = await scalar(db, 'select public.claim_work_project() c');
  if (!claim) return {claimed: false};
  const schedule = await scalar(db, 'select public.project_org_schedule($1,$2) r', [claim.id, claim.lease]);
  if (schedule === null) {
    await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'wait', {detail: 'Lifecycle work is in progress.'}]);
    return {claimed: true, schedule, action: 'lifecycle'};
  }
  if (schedule.handled) return {claimed: true, schedule, action: 'handled'};
  const action = schedule.blocked ? 'block' : 'wait';
  const detail = schedule.blocked ?? schedule.detail ?? 'Delegated organization management is progressing.';
  await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, action, {detail}]);
  return {claimed: true, schedule, action, detail};
}

// lib/projects/worker.ts itself: runProjectBatch(), as the cron runs it, on this database. The worker's own project
// calls go to PostgreSQL, in its order, and are recorded with their results; its maintenance and every other call get
// the inert answers of tests/project-worker-negative-outcomes.test.mjs.
const WORKER_CALLS = new Set(['claim_work_project', 'project_provider_mode', 'project_org_schedule', 'project_org_manager_attention',
  'project_org_mission_reopenable', 'finish_work_project']);
export async function projectWorker(db) {
  const {modules} = await import('./load-project-modules.mjs');
  const calls = [];
  const rpc = async (name, args = {}) => {
    if (!WORKER_CALLS.has(name)) return name === 'project_dispatch_recovery_candidates' ? [] : null;
    const names = Object.keys(args);
    if (names.some(key => !/^p_[a-z_]+$/.test(key))) throw new Error('Unexpected argument of ' + name);
    const result = await scalar(db, `select public.${name}(${names.map((key, i) => key + '=>$' + (i + 1)).join(',')}) r`,
      names.map(key => args[key] !== null && typeof args[key] === 'object' ? JSON.stringify(args[key]) : args[key]));
    calls.push({name, args: structuredClone(args), result});
    return result;
  };
  const query = {select() { return this; }, eq() { return this; }, neq() { return this; }, not() { return this; }, in() { return this; },
    is() { return this; }, lt() { return this; }, gt() { return this; }, order() { return this; }, range() { return this; },
    limit: async () => ({data: [], error: null}), maybeSingle: async () => ({data: null, error: null}), single: async () => ({data: null, error: null}),
    then(ok) { return Promise.resolve({data: [], error: null}).then(ok); }};
  const development = modules()('@/lib/agents/development');
  const {runProjectBatch} = modules({
    '@/lib/projects/store': {projectRpc: rpc, milestoneEvidence: async () => [],
      projectRuns: id => scalar(db, "select coalesce(jsonb_agg(to_jsonb(r) order by r.ordinal),'[]'::jsonb) runs from public.project_runs r where r.project_id=$1", [id]),
      acceptanceBinding: c => ({projectId: c.projectId, contractHash: c.contractHash, scenarioNames: c.contract.scenarios.map(s => s.name)})},
    '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => ({from: () => Object.create(query)})},
    '@/lib/missions/store': {readMission: async id => ({
      mission: await scalar(db, 'select to_jsonb(m) mission from public.agent_missions m where m.id=$1', [id]),
      jobs: await scalar(db, "select coalesce(jsonb_agg(to_jsonb(j) order by j.created_at,j.id),'[]'::jsonb) jobs from public.mission_assignments j where j.mission_id=$1", [id])})},
    '@/lib/agents/store': {readTask: async taskId => ({id: taskId})},
    '@/lib/agents/development': {dispatchOwnerRenewedNativeDevelopment: async () => false, recoverUnusedNativeStartup: async () => false,
      projectAcceptanceSchema: development.projectAcceptanceSchema, developmentPreview: async () => null, maintainDeliveryAuthorizations: async () => {}},
    '@/lib/projects/organization': {organizationProjectEvidence: async () => ({})},
    '@/lib/projects/preview': {advanceDeployedPreview: async () => null, verifyDeployedPreview: async () => { throw new Error('not used'); },
      PreviewAccessUnavailable: class extends Error {}},
  })('@/lib/projects/worker');
  // One pass of the batch: what it returned and the project calls it made.
  const pass = async () => {
    const from = calls.length, quiet = [console.error, console.warn, console.info];
    console.error = console.warn = console.info = () => {};
    try { return {result: await runProjectBatch(), calls: calls.slice(from)}; } finally { [console.error, console.warn, console.info] = quiet; }
  };
  return {pass};
}

// lib/missions/worker.ts: the next admitted assignment, under the release it runs.
export const claimAssignment = db => scalar(db, "select public.claim_mission_work_release_epoch('fixture-release',1,'fixture-deployment') c");

// A management session's committed batch, decided by the node the session belongs to.
export async function decide(db, commands) {
  const claim = await claimAssignment(db);
  if (!claim) throw new Error('No management assignment was offered');
  if (claim.mission.project_kind !== 'management') throw new Error('The next assignment is not a management session: ' + claim.job.job_key);
  await db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]);
  return {node: claim.mission.project_evidence?.organizationNodeId, mission: claim.mission.id};
}

// Time passes: every recorded time of the project moves back by the given minutes.
export async function elapse(db, project, minutes) {
  for (const sql of [
    "update project_events set created_at=created_at-$2*interval '1 minute' where project_id=$1",
    `update agent_missions set created_at=created_at-$2*interval '1 minute',project_evidence=case when project_evidence ? 'completedAt'
      then jsonb_set(project_evidence,'{completedAt}',to_jsonb((project_evidence->>'completedAt')::timestamptz-$2*interval '1 minute')) else project_evidence end where project_id=$1`,
    "update work_projects set updated_at=updated_at-$2*interval '1 minute' where id=$1",
  ]) await stored(db, sql, [project, minutes]);
}

export const resume = (db, project) => scalar(db, 'select public.project_standing_resume($1,null) r', [project]);
export const project = (db, id) => one(db, 'select * from public.work_projects where id=$1', [id]);
export const pkg = (db, id) => one(db, 'select * from public.project_work_packages where id=$1', [id]);
export const node = (db, id) => one(db, 'select * from public.project_organization_nodes where id=$1', [id]);
export const events = async (db, id, event) => (await db.query(
  'select event,data,created_at from public.project_events where project_id=$1 and ($2::text is null or event=$2) order by created_at,id', [id, event ?? null])).rows;
// The management sessions the scenario started; the seeded decision that accepted the package is not one of them.
export const sessions = async (db, ids) => (await db.query(`select id,status,project_evidence from public.agent_missions
  where project_id=$1 and project_kind='management' and id<>(select mission_id from public.mission_assignments where id=$2) order by created_at,id`,
  [ids.project, ids.decisionJob])).rows;
export const contract = (db, id) => one(db, 'select * from public.project_worker_contracts where id=$1', [id]);
export const contractHash = (db, value) => scalar(db, "select encode(sha256(convert_to(public.project_canonical($1::jsonb),'UTF8')),'hex') h", [value]);
