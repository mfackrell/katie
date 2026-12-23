// A covered project on the release's own definitions, with the rules its opening stands on and with or without the migration
// 20261222111200 exactly as written: the states its tests start from, and the worker's own calls. Synthetic projects only; no
// real identifiers.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, claimAssignment, decide, node, one, scalar} from './negative-outcomes-lifecycle.mjs';

const migrationDir = new URL('../../supabase/migrations/', import.meta.url);
const file = suffix => readFileSync(new URL(readdirSync(migrationDir).find(name => name.endsWith(suffix)), migrationDir), 'utf8');
const fixture = name => readFileSync(new URL('../fixtures/' + name + '.sql', import.meta.url), 'utf8');
export const sql = file('_covered_projects_open_themselves.sql');
// The rules it stands on, as their migrations write them. The second fixture holds what makes a start and measures it; the
// recovery of a provider trial is only defined here, because this migration changes its session.
const trialRecovery = file('_one_shot_director_recovery.sql');
const earlier = [fixture('usage-never-stops-release'), ...['_project_research_review_recovery.sql', '_director_opening_decision.sql', '_usage_never_stops_covered_projects.sql', '_manager_pause_corrections.sql',
  '_ordered_work_material.sql', '_ordered_work_corrections.sql', '_orders_follow_the_lead.sql', '_refused_plan_revised.sql'].map(file), fixture('start-capacity-schema'),
  ...['_start_capacity.sql', '_direct_package_staff.sql', '_package_pair_assesses.sql', '_plan_pause_counts_repetitions.sql'].map(file),
  trialRecovery.slice(trialRecovery.indexOf('create function public.project_admit_director_recovery'), trialRecovery.indexOf('-- Preserve the installed claimant'))];

let release;
export const start = async () => { release = await startRelease(); };
export const stop = async () => { await release?.stop(); };

// Each of the two states is made once; every scenario works on its own copy.
const states = {};
export async function base(changed = true) {
  if (!states[changed]) {
    const db = await release.fresh();
    for (const step of changed ? [...earlier, sql] : earlier) await db.query(step);
    states[changed] = await scalar(db, 'select current_database()');
  }
  return release.fresh(states[changed]);
}
// A project as it is created: the Project Director alone, nothing planned, research not started. The reviewer's agent may do research.
export async function created({changed = true, covered = true} = {}) {
  const db = await base(changed), ids = await seed(db, {shape: 'direct', covered, state: null});
  for (const statement of [
    'delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)',
    'delete from public.project_worker_contracts where project_id=$1', 'delete from public.project_runs where project_id=$1',
    'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)',
    'delete from public.project_work_packages where project_id=$1', 'delete from public.project_organization_decisions where project_id=$1',
    'delete from public.project_organization_plans where node_id in (select id from public.project_organization_nodes where project_id=$1)',
    'delete from public.project_organization_assignments where node_id in (select id from public.project_organization_nodes where project_id=$1)',
    'delete from public.agent_missions where project_id=$1',
    'delete from public.project_organization_nodes where project_id=$1 and parent_id is not null',
    'update public.project_organization_nodes set decision_needed=true where project_id=$1',
    `update public.work_projects set phase='research',spec=null,approval_hash=null,approved_hash=null,baseline_sha=null,verified_sha=null,preview=null,
      milestone_index=0,cycles=0,active_mission_id=null where id=$1`,
  ]) await stored(db, statement, [ids.project]);
  await stored(db, `update public.managed_agents set config=config||'{"research":true}' where id=$1`, [ids.agents.reviewer]);
  return {db, ids};
}
export const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
export const plan = (organizations = [], direction = 'The own direction of the Director') => ({action: 'plan', purpose: 'Deliver the requested change', direction,
  outcomes: [{criterion: 'The requested change works', verification: 'The independent review passes'}], milestones: [{objective: 'The whole change'}], organizations});
export const appoint = (name, area, tools, agent) => ({action: 'appoint', kind: 'worker', managementLevel: 'worker', name, area, objective: 'Do the work of the ' + name,
  acceptance: ['The work of the ' + name + ' is complete'], tokens: 500000, deadline: later(8), tools, paths: [], reuseAgentId: agent});
export const workers = async (db, ids) => (await db.query(`select name,area,tools,agent_id from public.project_organization_nodes
  where project_id=$1 and parent_id=$2 order by 'development'=any(tools) desc,created_at,id`, [ids.project, ids.root])).rows;
export const staff = async (db, ids) => { // the names of the workers that carry the phases
  const s = await one(db, 'select * from public.project_org_staff($1)', [ids.project]), name = async id => id && (await node(db, id)).name;
  return [await name(s.developer_id), await name(s.reviewer_id), await name(s.researcher_id)];
};
export const add = (db, ids, name, tools, agent, kind = 'worker') => stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
  values($1,$2,$3,$6,'any_area',$4,'Work','["Done"]',$5,1000,now()+interval '9 hours',1,false,case $6 when 'worker' then 'worker' else 'functional_director' end) returning id`,
[ids.project, ids.root, agent, name, tools, kind]).then(r => r.rows[0].id);
export const agentLike = async (db, agent, config) => {
  const id = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, "insert into public.actors(id,name,system_prompt) values($1,'Fixture agent','Fixture agent.')", [id]);
  await stored(db, 'insert into public.managed_agents(id,actor_id,config) select $1,$1,config||$2 from public.managed_agents where id=$3', [id, JSON.stringify(config), agent]);
  return id;
};
export const raise = (db, ids, {origin = ids.root, owner = ids.root, reason = 'resources', status = 'open'}) => stored(db, `insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status)
  values($1,$2,$3,$4,'Something is missing: '||gen_random_uuid(),$5) returning id`, [ids.project, origin, owner, reason, status]).then(r => r.rows[0].id);
export const answerOf = (db, id) => one(db, 'select status,resolution from public.project_organization_exceptions where id=$1', [id]);
export const supersede = (db, ids) => db.query('select public.project_org_supersede_exceptions($1)', [ids.project]);
export const child = async (db, ids, kind, objective) => {
  const lease = (await scalar(db, 'select public.claim_work_project() c')).lease;
  await db.query('select public.finish_work_project($1,$2,$3,$4)', [ids.project, lease, 'child', JSON.stringify({kind, objective})]);
  return one(db, 'select * from public.agent_missions where project_id=$1 and project_kind=$2 order by created_at desc limit 1', [ids.project, kind]);
};

export const lacking = roles => 'the direct workers lack ' + roles + '. Send it whole again: plan, a kind worker appointment for each missing role, then ready.';
export const DEVELOPER = 'a developer (tools development and analysis)', REVIEWER = 'an independent reviewer (analysis, not development)', RESEARCHER = 'a researcher (research)';
export const READY = {action: 'ready'};

// The approved scope of the fixture before its package was ordered: the Director holds the scope.
export async function approved({changed = true, covered = true} = {}) {
  const db = await base(changed), ids = await seed(db, {shape: 'direct', covered, state: null});
  for (const statement of [
    'delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)',
    'delete from public.project_worker_contracts where project_id=$1', 'delete from public.project_runs where project_id=$1',
    'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)',
    'delete from public.project_work_packages where project_id=$1',
    "update public.work_projects set phase='development',verified_sha=null,preview=null,milestone_index=0,cycles=0,active_mission_id=null where id=$1",
    `insert into public.project_organization_scope_grants(node_id,parent_id,scope_hash,paths) select n.id,n.parent_id,p.approved_hash,array['app/demo/']
      from public.work_projects p join public.project_organization_nodes n on n.project_id=p.id and 'development'=any(n.tools) where p.id=$1`,
  ]) await stored(db, statement, [ids.project]);
  return {db, ids};
}
export const smart = (role, paths = []) => ({objective: 'Package ' + role, deliverable: 'The package ' + role, instruction: 'Do the package ' + role + '.', parentObjective: 'Build a small browser game that fits a narrow screen.',
  capability: role, acceptance: [{criterion: 'The approved scope is complete', evidence: 'The saved result'}], inventory: [{item: 'The approved scope', contextChars: 4000}],
  estimate: {basis: 'declared_inventory', tokens: 90000, seconds: 900, rationale: 'One attempt.', uncertainty: 'Low.'}, paths, tokens: 400000, deadline: later(6), maxAssignments: 1});
export const order = ids => ({action: 'commission_package', workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer, milestoneIndex: 0, objective: 'Implement the approved game',
  deliverables: ['The approved game'], interfaces: ['The existing application'], acceptance: ['Moves alternate'], dependencies: [], paths: ['app/demo/'], tokens: 900000, ceilingMicrousd: 9000000,
  deadline: later(8), maxAttempts: 2, tasks: {development: smart('development', ['app/demo/page.tsx']), compose: smart('compose'), review: smart('review')}});

// lib/missions/worker.ts commits a review of a report: the review, the jobs it adds, and the end of a mission it refused twice.
export const commit = async (db, claim, result, children = [], ended = null) => {
  for (const c of children) await db.query(`insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload)
    values($1,$2,$3,$4,$5,$6,'{}')`, [claim.mission.id, c.key, c.role, c.agent, c.instruction, [c.after]]);
  await db.query("update public.mission_assignments set status='completed',result=$2,lease=null,lease_until=null,updated_at=now() where id=$1 and lease=$3",
    [claim.job.id, JSON.stringify(result), claim.job.lease]);
  if (ended) await db.query('update public.agent_missions set status=$2,updated_at=now() where id=$1', [claim.mission.id, ended]);
};
export const returned = finding => ({verdict: 'changes_requested', findings: [finding], checks: []});
// The Director orders the package. Together its contracts stay within the package, as a project that is not covered needs it.
export async function ordered(options) {
  const {db, ids} = await approved(options), {tasks, ...rest} = order(ids);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  await tick(db);
  await decide(db, [{...rest, tasks: Object.fromEntries(Object.entries(tasks).map(([role, task]) => [role, {...task, tokens: 200000}]))}, READY]);
  await tick(db);
  return {db, ids};
}
// The next attempt of the package, coded, and its report returned by the independent review.
export async function returnedReport(db, ids, finding = 'The report names no check') {
  const mission = await child(db, ids, 'development', 'Build the approved milestone.');
  await stored(db, `update public.mission_assignments set status='completed',result='{"text":"Coded"}' where mission_id=$1 and job_key='implement'`, [mission.id]);
  const next = async key => { const claim = await claimAssignment(db); assert.equal(claim?.job.job_key, key); return claim; };
  await commit(db, await next('compose'), {text: 'The report'});
  const review = await next('review');
  await commit(db, review, returned(finding), [
    {key: 'revision', role: 'revise', agent: ids.agents.developer, instruction: 'Resolve these substantive independent findings: ' + finding, after: 'review'},
    {key: 'review_again', role: 'review', agent: ids.agents.reviewer, instruction: review.job.instruction, after: 'revision'}]);
  assert.equal(await claimAssignment(db), null, 'the correction has no contract yet');
  return {mission, next};
}
export const contracts = async (db, ids) => (await db.query(`select c.role,c.max_assignments::int,count(a.assignment_id)::int admitted from public.project_worker_contracts c
  left join public.project_worker_admissions a on a.contract_id=c.id where c.project_id=$1 and c.package_id is not null group by c.id,c.role,c.max_assignments order by c.role`, [ids.project])).rows
  .map(c => [c.role, c.max_assignments, c.admitted]);
export const packageOf = (db, ids) => one(db, 'select id,status from public.project_work_packages where project_id=$1', [ids.project]);
// Runs `act` after the given records changed, and takes everything back.
export async function trial(db, changes, act) {
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    for (const [statement, ...args] of changes) await db.query(statement, args);
    await db.query('set local session_replication_role=origin');
    return await act();
  } finally { await db.query('rollback'); }
}
// Every way in which a project with the same organization and the same state is not covered: [what it is, the changed record].
export const uncovered = ids => [
  ['a withdrawn authorization', ['update public.developer_standing_authorizations set revoked_at=now()']],
  ["a guest's project", ['update public.work_projects set chat_id=gen_random_uuid() where id=$1', ids.project]],
  ['a project of the old organization', ['update public.work_projects set organization_version=0,max_missions=16 where id=$1', ids.project]],
  ['a trial with the provider', ["insert into public.project_provider_execution(project_id,owner_id,objective_hash,deadline) values($1,$2,repeat('a',64),now()+interval '1 hour')", ids.project, ids.owner]],
  ['a benchmark project', [`insert into public.benchmark_full_project_bindings(project_id,trial_id,account_id,benchmark_contract_hash,baseline_sha,model)
    values($1,gen_random_uuid(),gen_random_uuid(),repeat('a',64),repeat('b',40),'gpt-5.3-codex')`, ids.project]],
];
// How a worker is lost: its time is over, or its agent is archived.
export const LATE = "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1";
export const ARCHIVED = 'update public.managed_agents set archived=true where id=(select agent_id from public.project_organization_nodes where id=$1)';
