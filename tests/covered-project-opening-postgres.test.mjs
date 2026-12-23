import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, claimAssignment, decide, failSession, project, node, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// A covered project opens itself, and one definition says which direct workers carry its phases. This suite runs the
// release's own definitions with the opening rule, the usage rule and this migration exactly as written, through the
// worker's own calls. Synthetic projects only; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const file = suffix => readFileSync(new URL(readdirSync(migrationDir).find(name => name.endsWith(suffix)), migrationDir), 'utf8');
const fixture = name => readFileSync(new URL('./fixtures/' + name + '.sql', import.meta.url), 'utf8');
const sql = file('_covered_projects_open_themselves.sql');
// The rules it stands on, as their migrations write them. The second fixture holds what makes a start and measures it.
const earlier = [fixture('usage-never-stops-release'), ...['_project_research_review_recovery.sql', '_director_opening_decision.sql', '_usage_never_stops_covered_projects.sql', '_manager_pause_corrections.sql',
  '_ordered_work_material.sql', '_ordered_work_corrections.sql', '_orders_follow_the_lead.sql', '_refused_plan_revised.sql'].map(file), fixture('start-capacity-schema'), file('_start_capacity.sql')];
const CREATED = ['project_org_application_commands', 'project_org_application_decision', 'project_org_commissioning_commands',
  'project_org_opening_commands', 'project_org_phase_team', 'project_org_staff'];
const CHANGED = ['finish_work_project_lifecycle', 'project_org_decide_hierarchy', 'project_org_direct_package_evidence', 'project_org_initial_development_scope',
  'project_org_package_repair_availability', 'project_org_package_repair_capacity', 'project_org_plan_gap', 'project_org_plan_step', 'project_org_schedule',
  'project_org_schedule_hierarchy', 'project_org_supersede_exceptions', 'project_package_command', 'project_smart_admit', 'project_smart_contract',
  'project_start_measure', 'recover_project_research'];
const lacking = roles => 'the direct workers lack ' + roles + '. Send it whole again: plan, a kind worker appointment for each missing role, then ready.';
const DEVELOPER = 'a developer (tools development and analysis)', REVIEWER = 'an independent reviewer (analysis, not development)', RESEARCHER = 'a researcher (research)';
const READY = {action: 'ready'};

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

const base = async (changed = true) => { const db = await release.fresh(); for (const step of earlier) await db.query(step); if (changed) await db.query(sql); return db; };
// A project as it is created: the Project Director alone, nothing planned, research not started. The reviewer's agent may do research.
async function created({changed = true, covered = true} = {}) {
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
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const plan = (organizations = [], direction = 'The own direction of the Director') => ({action: 'plan', purpose: 'Deliver the requested change', direction,
  outcomes: [{criterion: 'The requested change works', verification: 'The independent review passes'}], milestones: [{objective: 'The whole change'}], organizations});
const appoint = (name, area, tools, agent) => ({action: 'appoint', kind: 'worker', managementLevel: 'worker', name, area, objective: 'Do the work of the ' + name,
  acceptance: ['The work of the ' + name + ' is complete'], tokens: 500000, deadline: later(8), tools, paths: [], reuseAgentId: agent});
const workers = async (db, ids) => (await db.query(`select name,area,tools,agent_id from public.project_organization_nodes
  where project_id=$1 and parent_id=$2 order by 'development'=any(tools) desc,created_at,id`, [ids.project, ids.root])).rows;
const staff = async (db, ids) => { // the names of the workers that carry the phases
  const s = await one(db, 'select * from public.project_org_staff($1)', [ids.project]), name = async id => id && (await node(db, id)).name;
  return [await name(s.developer_id), await name(s.reviewer_id), await name(s.researcher_id)];
};
const add = (db, ids, name, tools, agent, kind = 'worker') => stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
  values($1,$2,$3,$6,'any_area',$4,'Work','["Done"]',$5,1000,now()+interval '9 hours',1,false,case $6 when 'worker' then 'worker' else 'functional_director' end) returning id`,
[ids.project, ids.root, agent, name, tools, kind]).then(r => r.rows[0].id);
const agentLike = async (db, agent, config) => {
  const id = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, "insert into public.actors(id,name,system_prompt) values($1,'Fixture agent','Fixture agent.')", [id]);
  await stored(db, 'insert into public.managed_agents(id,actor_id,config) select $1,$1,config||$2 from public.managed_agents where id=$3', [id, JSON.stringify(config), agent]);
  return id;
};
const raise = (db, ids, {origin = ids.root, owner = ids.root, reason = 'resources', status = 'open'}) => stored(db, `insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status)
  values($1,$2,$3,$4,'Something is missing: '||gen_random_uuid(),$5) returning id`, [ids.project, origin, owner, reason, status]).then(r => r.rows[0].id);
const answerOf = (db, id) => one(db, 'select status,resolution from public.project_organization_exceptions where id=$1', [id]);
const supersede = (db, ids) => db.query('select public.project_org_supersede_exceptions($1)', [ids.project]);
const child = async (db, ids, kind, objective) => {
  const lease = (await scalar(db, 'select public.claim_work_project() c')).lease;
  await db.query('select public.finish_work_project($1,$2,$3,$4)', [ids.project, lease, 'child', JSON.stringify({kind, objective})]);
  return one(db, 'select * from public.agent_missions where project_id=$1 and project_kind=$2 order by created_at desc limit 1', [ids.project, kind]);
};

test('the migration adds and changes the named functions, runs twice, and leaves anything unexpected alone', async () => {
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.doesNotMatch(sql.replace(/\$(function|patch|require)\$[\s\S]*?\$\1\$/g, ''), /^\s*(insert|update|delete|alter|drop|truncate|create table)\b/im, 'no record and no other object is changed');
  const db = await base(false);
  const definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  // As in production: a new function would be executable by the API roles unless the migration names each of them.
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(sql);
  const first = await definitions(), named = keys => keys.map(key => first[key][0]).sort();
  assert.deepEqual(named(Object.keys(first).filter(key => !old[key])), CREATED);
  assert.deepEqual(named(Object.keys(first).filter(key => old[key] && old[key][1] !== first[key][1])), CHANGED);
  for (const key of Object.keys(old)) assert.deepEqual(first[key].slice(2), old[key].slice(2), key + ' keeps its privileges and settings');
  for (const name of CREATED) for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]])
    assert.equal(await scalar(db, "select has_function_privilege($1,oid,'execute') from pg_proc where proname=$2", [role, name]), allowed, name + ' ' + role);
  await db.query(sql);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');

  const other = await base(false), counted = '  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3\n';
  const body = await scalar(other, "select pg_get_functiondef('public.project_org_initial_development_scope(uuid,uuid)'::regprocedure)");
  assert.equal(body.split(counted).length, 2);
  await other.query(body.replace(counted, () => ''));
  await assert.rejects(other.query(sql), /Unexpected definition of project_org_initial_development_scope/);
  await other.query('rollback');
  assert.equal(await scalar(other, "select to_regprocedure('public.project_org_staff(uuid)') is null"), true, 'nothing of the migration stays');
});

test('a new covered project is opened in its first pass, by the ordinary decision and without a model', async () => {
  const {db, ids} = await created();
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'its research starts in the same pass');
  assert.deepEqual((await workers(db, ids)).map(w => [w.name, w.agent_id]), [['Developer', ids.agents.developer], ['Reviewer', ids.agents.reviewer]], 'the members of its own team');
  assert.deepEqual(await staff(db, ids), ['Developer', 'Reviewer', 'Reviewer']);
  const root = await node(db, ids.root);
  assert.equal(root.decision_needed, false);
  for (const w of (await db.query('select * from public.project_organization_nodes where parent_id=$1', [ids.root])).rows)
    assert.ok(w.tools.every(tool => root.tools.includes(tool)) && w.deadline <= root.deadline, w.name + ' stays within its Director');
  assert.deepEqual(await one(db, `select count(*)::int sessions,sum(calls)::int calls,min(project_evidence->>'decidedBy') by from public.agent_missions
    where project_id=$1 and project_kind='management'`, [ids.project]), {sessions: 1, calls: 0, by: 'application'});
  const [decision] = await events(db, ids.project, 'application_decision');
  assert.deepEqual([decision.data.actions, decision.data.paidInference], [['plan', 'appoint', 'appoint', 'ready'], 0]);
  assert.equal(await scalar(db, 'select public.project_org_plan_gap($1)', [ids.root]), null);
});

test('what the Director saved stays: its plan, its workers and the areas it staffed', async () => {
  const {db, ids} = await created({changed: false});
  await tick(db);
  await decide(db, [plan(['independent-quality', 'delivery']), appoint('Reviewer', 'independent-quality', ['analysis', 'research'], ids.agents.reviewer)]);
  await db.query(sql);
  assert.equal(await scalar(db, 'select public.project_org_plan_gap($1)', [ids.root]), lacking(DEVELOPER));
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'});
  assert.deepEqual((await workers(db, ids)).map(w => [w.name, w.area]), [['Developer', 'implementation'], ['Reviewer', 'independent-quality']]);
  const saved = () => one(db, 'select direction,organizations from public.project_organization_plans where node_id=$1', [ids.root]);
  assert.deepEqual(await saved(), {direction: 'The own direction of the Director', organizations: ['independent-quality']});
  // The owner adds to the request: the plan stays, the new words take precedence, and nobody is appointed again.
  await stored(db, "update public.work_projects set clarifications=E'\\nUSER AMENDMENT: Larger type.' where id=$1", [ids.project]);
  await stored(db, `update public.project_organization_authority set objective_hash=(select encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex')
    from public.work_projects where id=$1) where project_id=$1`, [ids.project]);
  for (let round = 0; round < 2; round++) {
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
    await stored(db, "update public.project_organization_plans set objective_hash='old' where node_id=$1", [ids.root]);
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'});
    assert.equal((await saved()).direction, 'The own direction of the Director Clarifications saved after this plan take precedence over it.', 'once');
  }
  assert.equal((await workers(db, ids)).length, 2);
});

test('an opening without the workers the phases need is not saved, also when it was accepted before the release', async () => {
  const {db, ids} = await created({changed: false});
  await tick(db);
  await decide(db, [plan(), appoint('Reviewer', 'review', ['analysis', 'research'], ids.agents.reviewer), READY]);
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the release accepts it and asks nobody');
  await db.query(sql);
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'its research goes on');
  assert.deepEqual(await staff(db, ids), ['Developer', 'Reviewer', 'Reviewer']);
  assert.equal((await events(db, ids.project, 'application_decision'))[0].data.reason, lacking(DEVELOPER));

  // A Director that answers itself reads what is missing. The longest refusal is saved whole: lib/missions/store.ts keeps 350 characters.
  const own = await created();
  await stored(own.db, "insert into public.project_events(project_id,event,data) values($1,'application_decision_refused',jsonb_build_object('managerId',$2::text,'previousMissionId',null))", [own.ids.project, own.ids.root]);
  await tick(own.db);
  const claim = await claimAssignment(own.db);
  const refusal = commands => own.db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]).then(() => null, e => e.message);
  const nobody = await refusal([plan(), appoint('Helper', 'help', ['repository_review'], own.ids.agents.reviewer), READY]);
  assert.equal(nobody, 'Opening incomplete, decision not saved: ' + lacking([DEVELOPER, REVIEWER, RESEARCHER].join(', ')));
  assert.ok(JSON.stringify({code: 'P0001', details: null, hint: null, message: nobody}).length <= 350);
  assert.equal((await workers(own.db, own.ids)).length, 0);
  assert.equal(await refusal([plan(['direction']), appoint('Developer', 'anything', ['analysis', 'development'], own.ids.agents.developer),
    appoint('Reviewer', 'direction', ['analysis', 'research'], own.ids.agents.reviewer), READY]), null, 'areas are the Director\'s own words');
});

test('the staff follows the tools and the saved agents, whoever else reports to the Director', async () => {
  const {db, ids} = await created();
  assert.deepEqual(await staff(db, ids), [null, null, null]);
  // The word development in a worker's tools makes no developer of an agent that may not develop, nor is it a reviewer.
  await add(db, ids, 'Developer in name', ['analysis', 'development'], await agentLike(db, ids.agents.reviewer, {development: false, research: false}));
  assert.deepEqual(await staff(db, ids), [null, null, null]);
  await add(db, ids, 'Researcher', ['analysis', 'research'], ids.agents.reviewer);
  assert.deepEqual(await staff(db, ids), [null, 'Researcher', 'Researcher']);
  await add(db, ids, 'Developer', ['analysis', 'development'], ids.agents.developer);
  await add(db, ids, 'Quality Director', ['manage', 'analysis'], ids.agents.manager, 'manager');
  // With a third worker that may review, the researcher does not review its own findings, and researches itself.
  const lead = await agentLike(db, ids.agents.reviewer, {name: 'Lead', research: false});
  await add(db, ids, 'Lead', ['analysis'], lead);
  assert.deepEqual(await staff(db, ids), ['Developer', 'Lead', 'Researcher']);
  const team = kind => scalar(db, 'select to_jsonb(public.project_org_phase_team($1,$2))', [ids.project, kind]);
  assert.deepEqual(await team('research'), [ids.agents.developer, lead, ids.agents.reviewer]);
  assert.deepEqual(await team('assessment'), [ids.agents.developer, lead]);
  assert.equal(await team('development'), null);
  // The size of a start is measured with the same workers: an objective has the room of the smallest agent among them.
  const {team: saved} = await project(db, ids.project), room = {[ids.agents.developer]: 9000, [lead]: 7000, [ids.agents.reviewer]: 5000};
  for (const agent of new Set([...saved, ...Object.keys(room)])) await stored(db, "update public.managed_agents set config=config||jsonb_build_object('maxInputChars',$2::integer) where id=$1", [agent, room[agent] ?? 3000]);
  for (const [kind, limit] of [['research', 5000], ['specification', 7000], ['assessment', 7000]])
    assert.equal((await scalar(db, "select public.project_start_measure($1,$2,'Do the phase.','{}')", [ids.project, kind])).objective.limit, limit, kind);
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where project_id=$1 and name='Lead'", [ids.project]);
  assert.deepEqual(await staff(db, ids), ['Developer', 'Researcher', 'Researcher'], 'a worker whose window is over carries nothing');
});

test('a worker that is missing when the next version of a refused plan is due is appointed first', async () => {
  const {db, ids} = await created();
  await tick(db);
  await stored(db, "update public.work_projects set phase='specification',active_mission_id=null where id=$1", [ids.project]);
  await stored(db, `insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome)
    select $1,gen_random_uuid(),'specification',1,0,'{}',jsonb_build_object('superseded',true,'planEndedAt',now()-interval '1 minute')`, [ids.project]);
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where project_id=$1 and name='Reviewer'", [ids.project]);
  assert.deepEqual(await staff(db, ids), ['Developer', null, null]);
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the plan goes on in the same pass');
  assert.deepEqual((await events(db, ids.project, 'application_decision')).at(-1).data.actions, ['appoint', 'ready']);
  const {reviewer_id: reviewer} = await one(db, 'select reviewer_id from public.project_org_staff($1)', [ids.project]);
  assert.deepEqual((await child(db, ids, 'specification', 'Write the plan.')).team.map(member => member.id), [ids.agents.developer, (await node(db, reviewer)).agent_id]);
});

test('the order of a worker that is gone ends, and the missing worker is appointed in the same pass', async () => {
  const late = "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1",
    archived = 'update public.managed_agents set archived=true where id=(select agent_id from public.project_organization_nodes where id=$1)';
  for (const [gone, needed] of [[late, true], [archived, true], [late, false], [archived, false]]) {
    const {db, ids} = await created();
    await tick(db);
    const {reviewer_id: reviewer} = await one(db, 'select reviewer_id from public.project_org_staff($1)', [ids.project]);
    const worker = needed ? reviewer : await add(db, ids, 'Analyst', ['analysis', 'research'], await agentLike(db, ids.agents.reviewer, {name: 'Analyst'}));
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
    assert.equal((await tick(db)).schedule?.nodeId, ids.root, 'the Director is asked');
    await decide(db, [{action: 'assign', nodeId: worker, capability: 'analysis', smart: smart('analysis')}, READY]);
    await stored(db, gone, [worker]);
    const pass = await tick(db);
    assert.deepEqual(await one(db, 'select status,mission_id from public.project_organization_work where project_id=$1', [ids.project]), {status: 'blocked', mission_id: null}, 'as an order that was replaced');
    // Nobody replaces a worker that no phase needs: its lead decides anew.
    // The same order again is refused, so nobody is asked in every pass.
    if (!needed) {
      assert.equal(pass.schedule?.nodeId, ids.root);
      await assert.rejects(decide(db, [{action: 'assign', nodeId: worker, capability: 'analysis', smart: smart('analysis')}, READY]),
        gone === archived ? /The agent of this worker was archived/ : /Worker assignment outside delegated authority/);
      continue;
    }
    assert.deepEqual(pass, {claimed: true, schedule: null, action: 'lifecycle'}, 'the project goes on');
    assert.deepEqual((await events(db, ids.project, 'application_decision')).at(-1).data.actions, ['appoint', 'ready']);
    assert.notEqual((await one(db, 'select reviewer_id from public.project_org_staff($1)', [ids.project])).reviewer_id ?? reviewer, reviewer);
  }
});

test('a research that its review refused is repaired by the workers of the project', async () => {
  const {db, ids} = await created();
  await tick(db);
  const research = await child(db, ids, 'research', 'Research the change.'), {developer, reviewer} = ids.agents;
  assert.ok(![developer, reviewer].includes((await project(db, ids.project)).team[0]), 'the default team begins with an agent that is not appointed');
  await stored(db, "update public.mission_assignments set status='completed',result='{}' where mission_id=$1", [research.id]);
  for (const [key, role, agent, result] of [['source', 'work', reviewer, {text: 'Findings', sources: []}], ['revision', 'revise', developer, {text: 'The revised research'}],
    ['review_again', 'review', reviewer, {verdict: 'changes_requested', findings: ['A source is missing']}]])
    await stored(db, "insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,result) values($1,$2,$3,$4,'Do it.','completed',$5)",
      [research.id, key, role, agent, JSON.stringify(result)]);
  await stored(db, "update public.agent_missions set status='blocked' where id=$1", [research.id]);
  const {lease} = await scalar(db, 'select public.claim_work_project() c');
  assert.equal(await scalar(db, 'select public.recover_project_research($1,$2)', [ids.project, lease]), true);
  const next = (await project(db, ids.project)).active_mission_id;
  assert.deepEqual((await db.query("select job_key,agent_id from public.mission_assignments where mission_id=$1 and status='queued' order by job_key", [next])).rows,
    [{job_key: 'compose', agent_id: developer}, {job_key: 'review', agent_id: reviewer}]);
});

test('saved phase work gets its contract, and a refused answer of the Director does not stop the project', async () => {
  const {db, ids} = await created();
  await tick(db);
  const research = await child(db, ids, 'research', 'Research the change.');
  assert.deepEqual(research.team.map(member => member.id), [ids.agents.developer, ids.agents.reviewer]);
  await tick(db);
  const [planned] = (await db.query('select * from public.mission_assignments where mission_id=$1', [research.id])).rows;
  const contract = await one(db, 'select * from public.project_worker_contracts where target_assignment=$1', [planned.id]);
  assert.deepEqual([contract.role, contract.contract.instruction, contract.contract.capability, contract.max_assignments], [planned.role, planned.instruction, 'analysis', 1]);
  assert.equal(await scalar(db, 'select public.project_org_commissioning_commands($1,$2)', [ids.root, research.id]), null, 'nothing is left to commission');
  assert.equal((await claimAssignment(db)).job.id, planned.id, 'its worker runs next');
  // The phase is finished and the Director asked about it. Its answer is refused; an exception it raised goes one level up.
  await stored(db, "update public.mission_assignments set status='completed',lease=null,lease_until=null,result='{\"text\":\"Findings\"}' where mission_id=$1", [research.id]);
  await stored(db, "update public.agent_missions set status='completed' where id=$1", [research.id]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  const raised = await raise(db, ids, {origin: (await one(db, 'select reviewer_id from public.project_org_staff($1)', [ids.project])).reviewer_id});
  assert.ok((await tick(db)).schedule?.nodeId, 'the Director is asked');
  await failSession(db, 'Ready-only response cannot abandon an owned open exception');
  assert.deepEqual((await tick(db)).schedule, {waiting: true}, 'the refused session is settled');
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'and the project goes on without asking again');
  assert.deepEqual((await events(db, ids.project, 'application_decision')).at(-1).data.actions, ['escalate', 'ready']);
  assert.equal((await node(db, ids.root)).decision_needed, false);
  await supersede(db, ids);
  assert.match((await answerOf(db, raised)).resolution, /^answered:R7 /);
});

test('a manager that keeps ordering its own analysis is heard with the result, and then the project goes on', async () => {
  const {db, ids} = await created();
  await tick(db);
  const lead = await add(db, ids, 'Lead', ['manage', 'analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}), 'manager');
  const analyst = await add(db, {...ids, root: lead}, 'Analyst', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Analyst'}));
  await stored(db, 'update public.project_organization_nodes set depth=2 where id=$1', [analyst]);
  const {developer_id: developer} = await one(db, 'select developer_id from public.project_org_staff($1)', [ids.project]);
  const word = (id, mission = null) => scalar(db, 'select public.project_org_application_commands($1,$2)', [id, mission]);
  for (const [manager, worker] of [[ids.root, developer], [lead, analyst]]) {
    const {objective} = await node(db, manager), waits = async asked => {
      const {schedule} = await tick(db);
      assert.equal(schedule?.nodeId, asked, asked === manager ? 'the manager is asked' : 'its order is carried out');
    };
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [manager]);
    for (const orders of [['Analysis 1'], ['Analysis 2', 'Analysis 3']]) { // the second time the result of the first analysis lies before it
      assert.equal(await word(manager), null);
      await waits(manager);
      await decide(db, [...orders.map(name => ({action: 'assign', nodeId: worker, capability: 'analysis',
        smart: {...smart('analysis'), instruction: name, parentObjective: objective}})), READY]);
      const decisions = async () => (await events(db, ids.project, 'application_decision')).length, said = await decisions();
      for (const name of orders) {
        await waits(worker);
        const {job, mission} = await claimAssignment(db);
        assert.equal(job.instruction, name);
        await stored(db, "update public.mission_assignments set status='completed',lease=null,lease_until=null,result='{\"text\":\"The analysis\"}' where id=$1", [job.id]);
        await stored(db, "update public.agent_missions set status='completed' where id=$1", [mission.id]);
        assert.deepEqual((await tick(db)).schedule, {waiting: true}, 'the result is saved');
        assert.equal(await decisions(), said, 'nothing is decided between the orders of one decision');
      }
    }
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the project goes on with both results');
    const given = (await events(db, ids.project, 'application_decision')).at(-1).data;
    assert.deepEqual([given.managerId, given.actions, given.reason], [manager, ['ready'], 'the manager was heard about this step and nothing new waits for its decision']);
    assert.equal((await node(db, manager)).decision_needed, false);
    // Anything new is the manager's own again: a question raised after its last answer, or a word of the owner.
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [manager]);
    const raised = await raise(db, ids, {origin: worker, owner: manager});
    assert.equal(await word(manager), null, 'a new question is put to it');
    await stored(db, 'delete from public.project_organization_exceptions where id=$1', [raised]);
    assert.deepEqual(await word(manager), [READY]);
    await stored(db, "insert into public.project_events(project_id,event,data,created_at) values($1,'note','{}',now())", [ids.project]);
    assert.equal(await word(manager), null, 'a word of the owner is put to it');
    await stored(db, 'update public.project_organization_nodes set decision_needed=false where id=$1', [manager]);
  }
});

test('nobody is left to decide above the Director of a covered project, so its exceptions are answered', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await created({covered});
    const worker = await add(db, ids, 'Reviewer', ['analysis', 'research'], ids.agents.reviewer);
    const waiting = await raise(db, ids, {status: 'owner_required'}), own = await raise(db, ids, {}), reported = await raise(db, ids, {origin: worker, reason: 'routine'});
    const open = await raise(db, ids, {origin: worker, reason: 'authority'});
    await supersede(db, ids);
    const states = async () => Promise.all([waiting, own, reported, open].map(async id => (await answerOf(db, id)).status));
    assert.deepEqual(await states(), covered ? ['resolved', 'resolved', 'open', 'open'] : ['owner_required', 'open', 'open', 'open'], 'what the Director was not asked about yet waits for it');
    await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
      select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),'blocked',60000,now(),$1,'management',jsonb_build_object('organizationNodeId',$2::text),clock_timestamp()
      from public.managed_agents a where a.id=$3`, [ids.project, ids.root, ids.agents.director]);
    await supersede(db, ids);
    assert.deepEqual(await states(), covered ? ['resolved', 'resolved', 'resolved', 'open'] : ['owner_required', 'open', 'open', 'open'], 'only a routine one is answered after that');
    if (covered) assert.match((await answerOf(db, waiting)).resolution, /^answered:R7 standing authorization [0-9a-f-]{36}: .*grants no authority and weakens no security, privacy or review control\.$/);
  }
});

// The approved scope of the fixture before its package was ordered: the Director holds the scope.
async function approved({changed = true, covered = true} = {}) {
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
const smart = (role, paths = []) => ({objective: 'Package ' + role, deliverable: 'The package ' + role, instruction: 'Do the package ' + role + '.', parentObjective: 'Build a small browser game that fits a narrow screen.',
  capability: role, acceptance: [{criterion: 'The approved scope is complete', evidence: 'The saved result'}], inventory: [{item: 'The approved scope', contextChars: 4000}],
  estimate: {basis: 'declared_inventory', tokens: 90000, seconds: 900, rationale: 'One attempt.', uncertainty: 'Low.'}, paths, tokens: 400000, deadline: later(6), maxAssignments: 1});
const order = ids => ({action: 'commission_package', workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer, milestoneIndex: 0, objective: 'Implement the approved game',
  deliverables: ['The approved game'], interfaces: ['The existing application'], acceptance: ['Moves alternate'], dependencies: [], paths: ['app/demo/'], tokens: 900000, ceilingMicrousd: 9000000,
  deadline: later(8), maxAttempts: 2, tasks: {development: smart('development', ['app/demo/page.tsx']), compose: smart('compose'), review: smart('review')}});

test('the Director orders its coding package whoever else reports to it, and is asked again when it forgot', async () => {
  for (const changed of [false, true]) {
    const {db, ids} = await approved({changed});
    await add(db, ids, 'Lead', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}));
    if (changed) {
      const asked = await tick(db);
      assert.equal(asked.schedule?.nodeId, ids.root, 'nobody was asked and the project waits for the package');
      assert.equal((await events(db, ids.project, 'package_decision_requested')).length, 1);
    } else { await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]); await tick(db); }
    const claim = await claimAssignment(db);
    const answer = commands => db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]).then(() => null, e => e.message);
    if (!changed) { assert.match(await answer([order(ids), READY]), /requires exactly its developer\/composer/); continue; }
    assert.match(await answer([{...order(ids), writerId: ids.reviewer, reviewerId: ids.developer}, READY]), /Independent|requires its developer as composer|capable workers/, 'the pair stays required');
    assert.equal(await answer([order(ids), READY]), null);
    assert.equal(await scalar(db, 'select count(*)::int from public.project_work_packages where project_id=$1', [ids.project]), 1);
  }
  // A Director that answers without ordering is asked once; the project then names what it waits for until the recovery interval.
  const {db, ids} = await approved();
  await tick(db); await decide(db, [READY]);
  assert.equal((await tick(db)).detail, 'Project management made no change to the development work; the next decision waits for a change or the recovery interval.');
  assert.equal((await project(db, ids.project)).status, 'blocked');
  assert.equal((await events(db, ids.project, 'package_decision_requested')).length, 1);
  // Only the Director can order the package, so an order that is refused is asked for again; no word to go on takes its place.
  const second = await approved();
  await tick(second.db); await failSession(second.db, 'Correct SMART fields against the contract schema: smart.tokens');
  assert.deepEqual((await tick(second.db)).schedule, {waiting: true}, 'the refused session is settled');
  assert.equal((await tick(second.db)).schedule?.nodeId, second.ids.root);
  assert.equal((await events(second.db, second.ids.project, 'application_decision')).length, 0);
});

// lib/missions/worker.ts commits a review of a report: the review, the jobs it adds, and the end of a mission it refused twice.
const commit = async (db, claim, result, children = [], ended = null) => {
  for (const c of children) await db.query(`insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload)
    values($1,$2,$3,$4,$5,$6,'{}')`, [claim.mission.id, c.key, c.role, c.agent, c.instruction, [c.after]]);
  await db.query("update public.mission_assignments set status='completed',result=$2,lease=null,lease_until=null,updated_at=now() where id=$1 and lease=$3",
    [claim.job.id, JSON.stringify(result), claim.job.lease]);
  if (ended) await db.query('update public.agent_missions set status=$2,updated_at=now() where id=$1', [claim.mission.id, ended]);
};
const returned = finding => ({verdict: 'changes_requested', findings: [finding], checks: []});
// The Director orders the package. Together its contracts stay within the package, as a project that is not covered needs it.
async function ordered(options) {
  const {db, ids} = await approved(options), {tasks, ...rest} = order(ids);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  await tick(db);
  await decide(db, [{...rest, tasks: Object.fromEntries(Object.entries(tasks).map(([role, task]) => [role, {...task, tokens: 200000}]))}, READY]);
  await tick(db);
  return {db, ids};
}
// The next attempt of the package, coded, and its report returned by the independent review.
async function returnedReport(db, ids, finding = 'The report names no check') {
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
const contracts = async (db, ids) => (await db.query(`select c.role,c.max_assignments::int,count(a.assignment_id)::int admitted from public.project_worker_contracts c
  left join public.project_worker_admissions a on a.contract_id=c.id where c.project_id=$1 and c.package_id is not null group by c.id,c.role,c.max_assignments order by c.role`, [ids.project])).rows
  .map(c => [c.role, c.max_assignments, c.admitted]);
const packageOf = (db, ids) => one(db, 'select id,status from public.project_work_packages where project_id=$1', [ids.project]);

test('a returned coding report is corrected and reviewed again, in every attempt of its package', async () => {
  // Before, the correction waited for its manager, and only the separate approval of a trial let the manager commission it.
  const old = await ordered({changed: false});
  await returnedReport(old.db, old.ids);
  assert.equal((await tick(old.db)).schedule?.nodeId, old.ids.root);

  const {db, ids} = await ordered();
  const long = 'x'.repeat(4951);
  for (const attempt of [1, 2]) {
    const {mission, next} = await returnedReport(db, ids, attempt === 1 ? 'The report names no check' : long);
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the correction is commissioned and nobody is asked');
    const [decision] = (await events(db, ids.project, 'application_decision')).slice(-1);
    assert.deepEqual([decision.data.actions, decision.data.paidInference], [['authorize_assignment'], 0]);
    const revision = await next('revision');
    const {contract, ...bound} = await one(db, `select c.contract,c.role,c.target_assignment,c.package_id,n.agent_id from public.project_worker_contracts c
      join public.project_organization_nodes n on n.id=c.worker_id where c.target_assignment=$1`, [revision.job.id]);
    assert.deepEqual(bound, {role: 'revise', target_assignment: revision.job.id, package_id: null, agent_id: ids.agents.developer});
    assert.equal(contract.instruction, revision.job.instruction, 'the findings of the review, word for word');
    await commit(db, revision, {text: 'The corrected report'});
    // The second review belongs to the same attempt: the contract of the package counts attempts.
    assert.deepEqual(await contracts(db, ids), [['compose', attempt, attempt], ['development', 1, 0], ['review', attempt, attempt * 2 - 1]]);
    await commit(db, await next('review_again'), returned('Still no check'), [], 'blocked');
    assert.equal((await tick(db)).schedule?.nodeId, ids.root, 'its manager decides about the attempt');
    const {id, status} = await packageOf(db, ids);
    assert.equal(status, 'review');
    const coded = await scalar(db, "select id from public.mission_assignments where mission_id=$1 and job_key='implement'", [mission.id]);
    await decide(db, [{action: 'evaluate_package', packageId: id, assignmentId: coded, accepted: false, findings: ['Name the checks of attempt ' + attempt],
      checks: [{criterion: 'Moves alternate', passed: false, assignmentId: coded, evaluation: 'The report names no check.'}]}, READY]);
    const room = await scalar(db, 'select public.project_org_package_repair_availability($1)', [id]);
    assert.deepEqual([room.attempts, room.contracts.find(c => c.role === 'review').admissions, room.limit], [attempt, attempt, attempt === 1 ? null : 'the package attempt limit is reached']);
    if (attempt === 1) { await tick(db); await decide(db, [{action: 'repair_package', packageId: id}, READY]); await tick(db); }
  }
});

test('only a covered project counts the attempts of a package instead of its assignments', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await ordered({covered});
    const {mission} = await returnedReport(db, ids);
    await stored(db, "update public.mission_assignments set status='completed',result='{\"text\":\"Corrected\"}' where mission_id=$1 and job_key='revision'", [mission.id]);
    assert.equal((await claimAssignment(db))?.job.job_key ?? null, covered ? 'review_again' : null);
    const again = await scalar(db, "select id from public.mission_assignments where mission_id=$1 and job_key='review_again'", [mission.id]);
    if (!covered) await assert.rejects(db.query('select public.project_smart_admit($1)', [again]), /SMART assignment capacity exhausted/);
    const room = await scalar(db, 'select public.project_org_package_repair_availability($1)', [(await packageOf(db, ids)).id]);
    assert.equal(room.contracts.find(c => c.role === 'review').admissions, 1);
  }
});

test('a further worker, a Functional Director or an answered exception keeps no finished project open', async () => {
  for (const changed of [false, true]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
    const evidence = async () => Boolean(await scalar(db, 'select public.project_org_direct_package_evidence($1) e', [ids.project]));
    assert.equal(await evidence(), true, 'two workers: complete, as before');
    await add(db, ids, 'Quality Director', ['manage', 'analysis'], ids.agents.manager, 'manager');
    assert.equal(await evidence(), changed);
    await stored(db, 'delete from public.project_organization_nodes where project_id=$1 and kind=$2', [ids.project, 'manager']);
    await raise(db, ids, {status: 'owner_required'});
    assert.equal(await evidence(), false);
    await supersede(db, ids);
    assert.equal(await evidence(), changed, 'an escalation waited for the owner before, and is answered now');
  }
});

test('the Director closes on the accepted direct report that made the final review, never on one that writes code', async () => {
  const requirements = [1, 2, 3, 4, 5, 6].map(i => ({id: 'requirement-' + i, passed: true, evidence: 'Seen on the preview'}));
  for (const [changed, holder, refused] of [[false, 'reviewer', 'Organizations or exceptions remain incomplete'], [true, 'reviewer', null],
    [true, 'developer', 'Independent original-requirement QA evidence required']]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
    const mission = await scalar(db, 'select gen_random_uuid() id'), jobs = {};
    await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence)
      select $1,'Assess the delivered game',jsonb_build_array(to_jsonb(a)),'completed',60000,now()+interval '1 hour',p.id,'assessment',
       jsonb_build_object('approvedScopeHash',p.approved_hash,'approvedFinalContract',p.spec->'finalContract','preview',p.preview)
      from public.work_projects p,public.managed_agents a where p.id=$2 and a.id=$3`, [mission, ids.project, ids.agents.reviewer]);
    for (const [role, agent, worker, result] of [['compose', ids.agents.developer, ids.developer, {text: 'Assessment'}], ['review', ids.agents.reviewer, ids[holder], {verdict: 'pass', checks: requirements}]]) {
      jobs[role] = await scalar(db, 'select gen_random_uuid() id');
      await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,result,detail)
        values($1,$2,$3,$3,$4,'Do it.','completed',1,$5,'Done')`, [jobs[role], mission, role, agent, JSON.stringify(result)]);
      await stored(db, 'insert into public.project_organization_assignments(assignment_id,node_id,contract_hash) values($1,$2,$3)', [jobs[role], worker, 'x']);
    }
    await stored(db, `update public.project_organization_nodes set status='accepted',evidence=case when id=$5 then jsonb_build_object('assignmentId',$2::text,'head',$3::text,'scopeHash',$4::text)
      else '{}' end where project_id=$1 and parent_id is not null`, [ids.project, jobs.review, ids.head, ids.scope, ids[holder]]);
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
    await stored(db, 'update public.work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
    // Without the evidence of one direct package the application does not close the project itself.
    await stored(db, "update public.project_work_packages set evidence=evidence||'{\"head\":\"another\"}' where project_id=$1", [ids.project]);
    const asked = await tick(db);
    assert.equal(asked.schedule?.nodeId, ids.root, JSON.stringify(asked));
    assert.equal(await decide(db, [{action: 'close'}]).then(() => null, e => e.message), refused);
    assert.equal(await scalar(db, 'select count(*)::int from public.project_organization_closures where project_id=$1', [ids.project]), refused ? 0 : 1);
  }
});

test('a project that is not covered keeps its manager and its rules', async () => {
  const {db, ids} = await created({covered: false});
  assert.equal(await scalar(db, 'select public.project_org_application_commands($1,null)', [ids.root]), null);
  await stored(db, `insert into public.project_organization_plans(node_id,objective_hash,purpose,direction,outcomes,milestones,organizations)
    select $2,encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex'),'Plan','Plan','[]','[]','[]' from public.work_projects where id=$1`, [ids.project, ids.root]);
  assert.match(await scalar(db, 'select public.project_org_plan_gap($1) g', [ids.root]), /^nobody is appointed\. /);
  const asked = await tick(db);
  assert.ok(!asked.schedule || asked.schedule.nodeId === ids.root || asked.action === 'block', JSON.stringify(asked));
  assert.equal((await events(db, ids.project, 'application_decision')).length, 0);
  assert.equal((await workers(db, ids)).length, 0);
});

test('the Director is told what the application decides, reads the answers, and gets the exact roles of its package', async () => {
  const org = modules()('@/lib/projects/organization'), {singleIncrement} = modules()('@/lib/projects/contract');
  for (const term of ['After ready it runs research and specification', 'answeredExceptions', 'assign no work that repeats a phase']) assert.ok(org.APPLICATION_INSTRUCTION.includes(term), term);
  assert.doesNotMatch(org.APPLICATION_INSTRUCTION, /money|cost|budget|approv|limit/i);
  // A third worker, a Functional Director and workers appointed in different decisions leave the exact roles unchanged.
  const root = {id: 'root', kind: 'project_director', parent_id: null}, worker = id => ({id, agent_id: 'agent-' + id, parent_id: 'root', kind: 'worker'});
  const nodes = [root, worker('dev'), worker('review'), worker('extra'), {id: 'manager', agent_id: 'agent-m', parent_id: 'root', kind: 'manager'}];
  const project = {phase: 'development', milestone_index: 0, approved_hash: 'h', approval_hash: 'h', spec: {milestones: [{}]}};
  const grants = [{node_id: 'root', scope_hash: 'h', paths: ['app/demo/']}, {node_id: 'dev', scope_hash: 'h', paths: ['app/demo/']}];
  const readStaff = async () => [{developer_id: 'dev', reviewer_id: 'review', researcher_id: 'extra'}];
  assert.deepEqual((await org.staffedPackageRoles(root, nodes, grants, project, readStaff)).roles, {workerId: 'dev', writerId: 'dev', reviewerId: 'review', milestoneIndex: 0, paths: ['app/demo/']});
  assert.equal(await org.staffedPackageRoles(root, nodes, grants, project, async () => { throw Error('Could not find the function'); }), null, 'without the function the general directive stays');
  const unasked = async () => assert.fail('the staff is asked only when the scope is granted');
  assert.equal(await org.staffedPackageRoles(root, nodes, grants.slice(0, 1), project, unasked), null);
  assert.equal(await org.staffedPackageRoles(root, nodes, grants, {...project, phase: 'research'}, unasked), null);
  const step = {action: 'expectVisible', selector: '#board'}, contract = name => ({path: '/demo', scenarios: [{name, steps: [step]}]});
  const whole = {name: 'Demo', summary: 'A demo.', milestones: [{title: 'First', instruction: 'Do the first part.', contract: contract('first')}, {title: 'All', instruction: 'Do the rest.', contract: contract('all')}],
    finalContract: contract('all'), allowedPaths: ['app/demo/'], requirements: ['It works.']};
  const joined = singleIncrement(whole);
  assert.deepEqual([joined.milestones.length, joined.milestones[0].title, joined.milestones[0].instruction], [1, 'Demo', '1. First: Do the first part.\n2. All: Do the rest.']);
  assert.deepEqual(joined.milestones[0].contract, whole.finalContract);
  assert.equal(singleIncrement({...whole, milestones: whole.milestones.slice(1)}).milestones[0].title, 'All', 'a plan in one increment is saved as written');
  const long = singleIncrement({...whole, milestones: whole.milestones.map(m => ({...m, instruction: 'x'.repeat(3000)}))});
  assert.match(long.milestones[0].instruction, /^Implement every approved requirement .* in this order: 1\. First; 2\. All\.$/, 'long stages are named, not cut');
});
