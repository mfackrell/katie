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
// Every scenario runs on its own copy of one of them. Scenarios run one at a time, so the connection to the previous
// copy is closed before the next copy is made.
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
    let copies = 0, current = null;
    const fresh = async (template = 'patched') => {
      await current?.end();
      const name = 'scenario_' + (++copies);
      await admin.query('create database ' + name + ' template ' + template);
      current = await cluster.connect(name);
      return current;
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

// The lifecycle mission of seed(), added to a project seeded without one: its rows are dated before anything the
// scenario did since, as a mission that was already open.
export async function addLifecycle(db, ids, state, contracted = true) {
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    ids.lifecycle = await scalar(db, 'select public.fixture_lifecycle_mission($1,$2,$3) m', [ids, state, contracted]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  if (state === 'failed') await failJob(db, ids.lifecycle.review, ids.lifecycle.mission, ids.lifecycle.failure);
  return ids.lifecycle;
}

// Completed earlier work of each given worker, as a finished organization mission of the project records it: the
// evidence a manager certifies its workers on. Returns the completed assignment of each worker.
export async function priorWork(db, ids, workers) {
  const p = await project(db, ids.project);
  const mission = await scalar(db, 'select gen_random_uuid() id'), work = {};
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    await db.query(`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
      select $1,'Earlier organization work',jsonb_agg(to_jsonb(a)),'completed',60000,now()-interval '1 hour',$2,'organization_work',
       jsonb_build_object('approvedScopeHash',$3::text),now()-interval '3 hours'
      from public.managed_agents a where a.id in (select agent_id from public.project_organization_nodes where id=any($4::uuid[]))`,
    [mission, ids.project, p.approved_hash, workers]);
    for (const worker of workers) {
      const job = await scalar(db, 'select gen_random_uuid() id');
      await db.query(`insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,result,detail,created_at)
        select $1,$2,'earlier_work_'||n.depth||'_'||left(n.id::text,8),'work',n.agent_id,'Earlier work of the '||n.name||'.','completed',1,
         jsonb_build_object('output','Earlier work of the '||n.name),'Done',now()-interval '3 hours' from public.project_organization_nodes n where n.id=$3`,
      [job, mission, worker]);
      await db.query(`insert into public.project_organization_assignments(assignment_id,node_id,contract_hash,created_at)
        select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex'),now()-interval '3 hours'
        from public.project_organization_nodes n where n.id=$2`, [job, worker]);
      work[worker] = job;
    }
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return work;
}

// One passed check of each acceptance criterion, on the given completed assignment, as certify requires them.
export const passedChecks = (acceptance, assignmentId) => acceptance.map(criterion => ({criterion, passed: true, assignmentId,
  evaluation: 'Observed in the completed work.'}));

// The organization accepted bottom up through the release's own management sessions, while no lifecycle mission is
// open: each manager certifies every node that reports to it on that node's completed work and submits its own
// component; its parent certifies that submission; the Project Director certifies what reports to it. Certify and
// submit_component refuse a component until every node, dependency and package in it is accepted, so this is the only
// order in which a manager's component is accepted. Returns the sessions, deepest first, and the evidence.
export async function acceptOrganization(db, ids) {
  const nodes = (await db.query(`select id,parent_id,kind,depth,acceptance from public.project_organization_nodes
    where project_id=$1 order by depth desc,id`, [ids.project])).rows;
  const work = await priorWork(db, ids, nodes.filter(n => n.kind === 'worker').map(n => n.id));
  const evidenceOf = n => n.kind === 'worker' ? work[n.id] : evidenceOf(nodes.find(c => c.parent_id === n.id));
  const leaders = new Map(nodes.filter(n => n.kind !== 'worker').map(n => [n.id, n]));
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=any($1::uuid[])', [[...leaders.keys()]]);
  const sessions = [];
  while (leaders.size) {
    const asked = await tick(db), leader = leaders.get(asked.schedule?.nodeId);
    if (!leader || nodes.some(c => c.parent_id === leader.id && leaders.has(c.id))) throw new Error('Unexpected acceptance turn: ' + JSON.stringify(asked));
    const commands = nodes.filter(c => c.parent_id === leader.id)
      .map(c => ({action: 'certify', nodeId: c.id, assignmentId: evidenceOf(c), checks: passedChecks(c.acceptance, evidenceOf(c))}));
    if (leader.parent_id) commands.push({action: 'submit_component', assignmentId: evidenceOf(leader), checks: passedChecks(leader.acceptance, evidenceOf(leader))});
    sessions.push(await decide(db, commands));
    leaders.delete(leader.id);
  }
  return {work, sessions};
}

// The remaining authority of a node's whole reporting line, which bounds every call of its work and every amendment
// of its contracts.
export const remaining = (db, id) => scalar(db, 'select public.project_org_remaining_tokens($1) r', [id]).then(Number);

// lib/missions/request-budget.ts: the refusal of a model request at admission, from mission_call_capacity as it reads
// it on this database.
export async function admissionDenial(db, claim, requestedTokens, diagnostic) {
  const {modules} = await import('./load-project-modules.mjs');
  const rpc = async (name, args) => {
    if (name !== 'mission_call_capacity') throw new Error('Unexpected call: ' + name);
    return scalar(db, 'select public.mission_call_capacity($1,$2) c', [args.p_id, args.p_lease]);
  };
  const budget = modules({'@/lib/missions/store': {rpc}})('@/lib/missions/request-budget');
  return budget.explainAdmissionDenial(claim, requestedTokens, diagnostic).then(() => null, error => error);
}

// lib/projects/organization.ts: what executeManagementClaim offers the manager of the running management session,
// read from this database as it reads it: the manager's scope (itself, its parent and its direct reports), the
// evidence it selects, the corrections measured for refused model requests and the attention the database lists;
// then the resource correction stage, its window limits and, when nothing is offered there, the pending commissioning
// stage. No package is reopened in the scenarios that use it.
export async function managementStage(db, projectId) {
  const {modules} = await import('./load-project-modules.mjs');
  const load = modules(), org = load('@/lib/projects/organization'), context = load('@/lib/projects/management-context');
  const rows = (sql, args) => scalar(db, `select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) r from (${sql}) x`, args);
  const p = await scalar(db, 'select to_jsonb(p) p from public.work_projects p where id=$1', [projectId]);
  const session = await scalar(db, "select to_jsonb(m) m from public.agent_missions m where m.id=$1 and m.project_kind='management'", [p.active_mission_id]);
  if (!session) throw new Error('No management session is open');
  const principalId = session.project_evidence.organizationNodeId, previousMissionId = session.project_evidence.previousMissionId;
  const topology = await rows(`select id,agent_id,kind,management_level,parent_id,area,depth,status,decision_needed
    from public.project_organization_nodes where project_id=$1`, [projectId]);
  const scope = context.managementScope(topology, principalId);
  const focused = await rows('select * from public.project_organization_nodes where id=any($1::uuid[])', [scope.contextIds]);
  const bindings = await rows('select assignment_id,node_id,created_at from public.project_organization_assignments where node_id=any($1::uuid[])', [scope.decisionIds]);
  const statuses = await rows('select id,status,updated_at,mission_id,job_key from public.mission_assignments where id=any($1::uuid[])',
    [bindings.map(b => b.assignment_id)]);
  const selected = org.deliveryEvidenceIds(context.selectManagementEvidenceIds(bindings, statuses, scope.decisionIds), statuses, null);
  const evidence = await rows(`select id,status,result,detail,mission_id,role,agent_id,instruction,payload,dependencies,lease,lease_until,attempts
    from public.mission_assignments where id=any($1::uuid[])`, [selected]);
  const contracts = await rows('select * from public.project_worker_contracts where project_id=$1 and manager_id=any($2::uuid[])', [projectId, scope.decisionIds]);
  const pendingMissions = await rows(`select id,project_id,project_kind,status,objective,project_evidence,deadline,team,repository_id
    from public.agent_missions where project_id=$1 and id=any($2::uuid[])`,
  [projectId, context.pendingWorkerMissionIds(principalId, p.phase, bindings, evidence, focused, statuses)]);
  const evidenceMissions = await rows('select id,project_id,project_kind,status from public.agent_missions where project_id=$1 and id=any($2::uuid[])',
    [projectId, [...new Set(evidence.map(e => e.mission_id))]]);
  const requestCorrections = [];
  for (const job of evidence.filter(e => e.status === 'failed' && ['plan', 'work', 'compose', 'review', 'revise'].includes(e.role) && e.result?.admissionDenied === true)) {
    const correction = await scalar(db, 'select public.project_worker_request_correction($1) c', [job.id]);
    if (correction) requestCorrections.push(correction);
  }
  const previousBlocked = [...pendingMissions, ...evidenceMissions].some(m => m.id === previousMissionId && m.status === 'blocked');
  const lifecycleDecision = typeof previousMissionId === 'string' && ['research', 'specification', 'assessment'].includes(p.phase)
    && (previousBlocked || evidence.some(e => e.mission_id === previousMissionId && (e.status === 'failed'
      || ['queued', 'awaiting_approval'].includes(e.status) && contracts.some(c => c.target_assignment === e.id))));
  const attention = lifecycleDecision ? (await rows('select * from public.project_org_attention($1)', [previousMissionId])).filter(a => a.manager_id === principalId) : [];
  const windows = org.workerWindowLimits(org.workerResourceCorrectionStage(principalId, previousMissionId, p.phase, focused, evidence, contracts, Date.now(),
    requestCorrections, {attention, projectDeadline: p.deadline, managerDeadline: focused.find(n => n.id === principalId)?.deadline}));
  const pending = windows.offered.length ? [] : org.pendingWorkerCommissioningStage(principalId, previousMissionId, p.phase, focused, evidence, statuses,
    contracts, bindings, pendingMissions);
  // The manager's compact resource proposal for the listed work, expanded as the worker expands it before the decision.
  const correct = resources => org.expandWorkerResourceCorrections(windows.offered, windows.offered.map(s => ({action: 'authorize_assignment',
    assignmentId: s.assignmentId, expectedContractHash: s.expectedContractHash, resources})), contracts);
  return {principalId, resource: windows.offered, pending, rejection: windows.rejection?.message ?? null, correct};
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

// lib/missions/model.ts reserves each model call of a running assignment before it sends it. The row that reservation
// writes is admitted or refused by the release's own guards of a call: project_org_call_guard (the active project, a
// model the registry verified within the guard's interval, and the remaining authority of every node of the work's
// reporting line) and project_smart_call_guard (the remainder of the work's contract). The registry lists the model as
// verified, with rates that add no exposure. Returns the call; a refusal is the guard's own error.
export async function reserveCall(db, claim, model, tokens) {
  const [provider, id] = model.split(':');
  await stored(db, `insert into public.model_registry(provider_name,model_id,normalized_model_id,pricing_status,pricing_verified_at,
    pricing_input_per_1m,pricing_output_per_1m) values($1,$2,$2,'verified',now(),0,0)
    on conflict (provider_name,normalized_model_id) do update set pricing_verified_at=excluded.pricing_verified_at`, [provider, id]);
  return scalar(db, 'insert into public.mission_calls(id,job_id,lease,model,reserved_tokens) values(gen_random_uuid(),$1,$2,$3,$4) returning id',
    [claim.job.id, claim.job.lease, model, tokens]);
}

// finish_mission_call with the provider's receipt: the call is settled at its actual usage.
export const settleCall = (db, call, tokens, operation) => stored(db, `update public.mission_calls set status='completed',actual_tokens=$2,
  provider_receipt=jsonb_build_object('version','1','receipt',jsonb_build_object('operation',$3::text,'id','fixture-'||$3||'-call',
   'provider',split_part(model,':',1),'model',split_part(model,':',2),'usage',jsonb_build_object('total_tokens',$2::integer))) where id=$1`,
[call, tokens, operation]);

// What the running assignment may still reserve, as explainAdmissionDenial reads it.
export const capacity = (db, claim) => scalar(db, 'select public.mission_call_capacity($1,$2) c', [claim.job.id, claim.job.lease]);

// lib/missions/worker.ts commits a completed assignment, and its mission once each of its assignments is complete,
// as commit_mission_work records them.
export async function completeJob(db, claim, result) {
  await db.query(`update public.mission_assignments set status='completed',lease=null,lease_until=null,result=$2::jsonb,detail='Reviewed',
    updated_at=clock_timestamp() where id=$1 and lease=$3`, [claim.job.id, JSON.stringify(result), claim.job.lease]);
  await db.query(`update public.agent_missions m set status='completed' where m.id=$1
    and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.status<>'completed')`, [claim.mission.id]);
}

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
