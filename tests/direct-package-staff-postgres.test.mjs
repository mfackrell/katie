import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, one, scalar, claimAssignment} from './helpers/negative-outcomes-lifecycle.mjs';

// A Project Director without an organization below it commissions the one coding package of the approved scope itself. The
// database counted the nodes of the project as well, so a project with a third worker could plan everything and never start.
// Now only the pair counts: a developer that also composes, and a reviewer that may not write code. The same pair makes the
// final assessment, because the closure of the project accepts no other one. Synthetic projects only.
const dir = new URL('../supabase/migrations/', import.meta.url);
const file = suffix => readFileSync(new URL(readdirSync(dir).find(name => name.endsWith(suffix)), dir), 'utf8');
const sql = file('_direct_package_staff.sql'), pairSql = file('_package_pair_assesses.sql');
const fixture = name => readFileSync(new URL('./fixtures/' + name + '.sql', import.meta.url), 'utf8');
const earlier = [fixture('usage-never-stops-release'), file('_usage_never_stops_covered_projects.sql'), fixture('start-capacity-schema'), file('_start_capacity.sql')];
// Each migration with the functions it changes, and a statement of the first one without which it changes nothing.
const MIGRATIONS = [[sql, ['project_org_direct_package_evidence', 'project_package_command'], 'project_package_command(uuid,uuid,jsonb)', ['parent_id is not null)<>2', 'parent_id is not null)<>3']],
  [pairSql, ['finish_work_project_lifecycle', 'project_start_measure'], 'finish_work_project_lifecycle(uuid,uuid,text,jsonb)', ['Direct project requires its appointed capable developer', 'Direct project needs its appointed capable developer']]];

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });
const base = async changed => { const db = await release.fresh(); for (const step of [...earlier, ...(changed ? [sql, pairSql] : [])]) await db.query(step); return db; };
// One more node below the Director, with an agent of its own.
async function add(db, ids, name, tools, kind = 'worker') {
  const agent = await scalar(db, 'select gen_random_uuid() id'), actor = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, "insert into public.actors(id,name,system_prompt) values($1,$2,'Fixture agent.')", [actor, 'Fixture ' + name]);
  await stored(db, "insert into public.managed_agents(id,actor_id,config) select $1,$2,config||jsonb_build_object('name',$4::text) from public.managed_agents where id=$3", [agent, actor, ids.agents.reviewer, name]);
  await stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
    select project_id,id,$2,$3,'research',$4,'Do the work of the '||$4,'["The work is saved"]',$5,1000000,deadline,1,false,'active',case when $3='worker' then 'worker' else 'functional_director' end
    from public.project_organization_nodes where id=$1`, [ids.root, agent, kind, name, tools]);
  return agent;
}
// The approved scope of the fixture before its package was ordered: the Director holds the scope, and so does its developer.
async function approved(changed) {
  const db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
  for (const statement of [
    'delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)',
    'delete from public.project_worker_contracts where project_id=$1', 'delete from public.project_runs where project_id=$1',
    'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)',
    'delete from public.project_work_packages where project_id=$1',
    "update public.work_projects set phase='development',verified_sha=null,preview=null,milestone_index=0,cycles=0,active_mission_id=null where id=$1",
    `insert into public.project_organization_scope_grants(node_id,parent_id,scope_hash,paths) select n.id,n.parent_id,p.approved_hash,array['app/demo/']
      from public.work_projects p join public.project_organization_nodes n on n.project_id=p.id and 'development'=any(n.tools) where p.id=$1`,
    'update public.project_organization_nodes set decision_needed=(parent_id is null) where project_id=$1',
  ]) await stored(db, statement, [ids.project]);
  return {db, ids};
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const smart = (role, paths = []) => ({objective: 'Package ' + role, deliverable: 'The package ' + role, instruction: 'Do the package ' + role + '.', parentObjective: 'Build a small browser game that fits a narrow screen.',
  capability: role, acceptance: [{criterion: 'The approved scope is complete', evidence: 'The saved result'}], inventory: [{item: 'The approved scope', contextChars: 4000}],
  estimate: {basis: 'declared_inventory', tokens: 90000, seconds: 900, rationale: 'One attempt.', uncertainty: 'Low.'}, paths, tokens: 400000, deadline: later(6), maxAssignments: 1});
const order = (ids, more = {}) => ({action: 'commission_package', workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer, milestoneIndex: 0, objective: 'Implement the approved game',
  deliverables: ['The approved game'], interfaces: ['The existing application'], acceptance: ['Moves alternate'], dependencies: [], paths: ['app/demo/'], tokens: 900000, ceilingMicrousd: 9000000,
  deadline: later(8), maxAttempts: 2, tasks: {development: smart('development', ['app/demo/page.tsx']), compose: smart('compose'), review: smart('review')}, ...more});

test('each migration changes two functions, keeps their privileges, runs twice and leaves anything unexpected alone', async () => {
  const db = await base(false), definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  for (const [migration, names, first, [found, other]] of MIGRATIONS) {
    const old = await definitions(), body = "select pg_get_functiondef('public." + first + "'::regprocedure) d", before = await scalar(db, body);
    await db.query(before.replace(found, other));
    await assert.rejects(db.query(migration), new RegExp('Unexpected definition of ' + first.split('(')[0] + ': the statement to change occurs 0 times'));
    await db.query('rollback'); await db.query(before); assert.deepEqual(await definitions(), old);
    await db.query(migration);
    const changed = await definitions();
    assert.deepEqual(Object.keys(changed), Object.keys(old));
    assert.deepEqual(Object.keys(old).filter(key => old[key][1] !== changed[key][1]).map(key => old[key][0]).sort(), names);
    for (const key of Object.keys(old)) assert.deepEqual(changed[key].slice(2), old[key].slice(2), key);
    await db.query(migration); assert.deepEqual(await definitions(), changed, 'a second run changes nothing');
  }
});

test('a Director with a third worker commissions its coding package, and only the pair counts', async () => {
  for (const changed of [false, true]) {
    const {db, ids} = await approved(changed);
    await add(db, ids, 'Research', ['analysis', 'research']);
    assert.equal((await tick(db)).schedule?.nodeId, ids.root);
    const claim = await claimAssignment(db);
    const answer = command => db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify([command, {action: 'ready'}])]).then(() => null, e => e.message);
    if (!changed) { assert.match(await answer(order(ids)), /requires exactly its developer\/composer/, 'the refusal that no decision could cure'); continue; }
    assert.match(await answer(order(ids, {writerId: await scalar(db, "select id from public.project_organization_nodes where project_id=$1 and name='Research'", [ids.project])})), /requires its developer as composer/);
    await stored(db, "update public.project_organization_nodes set tools=tools||'{development}' where id=$1", [ids.reviewer]);
    assert.match(await answer(order(ids)), /an independent reviewer without development/);
    await stored(db, "update public.project_organization_nodes set tools=array_remove(tools,'development') where id=$1", [ids.reviewer]);
    assert.equal(await answer(order(ids)), null);
    const saved = await one(db, 'select worker_id,writer_id,reviewer_id,status from public.project_work_packages where project_id=$1', [ids.project]);
    assert.deepEqual([saved.worker_id, saved.writer_id, saved.reviewer_id], [ids.developer, ids.developer, ids.reviewer]);
  }
});

test('the accepted package is the evidence of the project, whoever else reports to the Director', async () => {
  for (const changed of [false, true]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
    const evidence = async () => Boolean(await scalar(db, 'select public.project_org_direct_package_evidence($1) e', [ids.project]));
    assert.equal(await evidence(), true, 'two workers: as before');
    await add(db, ids, 'Research', ['analysis', 'research']);
    assert.equal(await evidence(), changed);
    await stored(db, `insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status) values($1,$2,$2,'resources','An open question','open')`, [ids.project, ids.root]);
    assert.equal(await evidence(), false, 'an open question still keeps the project open');
  }
});

test('the pair of the accepted package makes the final assessment, and its start is measured with that pair', async () => {
  for (const [changed, workers] of [[false, 2], [true, 2], [false, 3], [true, 3]]) {
    const label = workers + ' workers, ' + (changed ? 'with' : 'without') + ' the migration', db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
    const {agents} = ids, pair = [agents.developer, agents.reviewer], other = workers === 3 ? await add(db, ids, 'Research', ['analysis', 'research']) : agents.director;
    // The team the project was created with names its agents in another order. Every agent has a room of its own, so that
    // the measured limit names the agents that were counted.
    const saved = [other, agents.reviewer, agents.developer];
    await stored(db, 'update public.work_projects set team=$2 where id=$1', [ids.project, saved]);
    for (const [agent, room] of [[other, 3000], [agents.developer, 9000], [agents.reviewer, 7000]])
      await stored(db, "update public.managed_agents set config=config||jsonb_build_object('maxInputChars',$2::integer) where id=$1", [agent, room]);
    const measured = await scalar(db, "select public.project_start_measure($1,'assessment','Assess the delivered game.','{}')", [ids.project]);
    const claim = await scalar(db, 'select public.claim_work_project() c');
    assert.equal(claim.id, ids.project, label);
    const started = await scalar(db, "select public.finish_work_project_lifecycle($1,$2,'child',$3)", [claim.id, claim.lease,
      JSON.stringify({kind: 'assessment', objective: 'Assess the delivered game.', evidence: {}})]);
    assert.equal(started, true, label);
    // The team in its order: the first agent writes the assessment, the second one reviews it.
    const {team} = await one(db, 'select m.team from public.agent_missions m join public.work_projects p on p.active_mission_id=m.id where p.id=$1', [ids.project]);
    const expected = workers === 2 || changed ? {team: pair, room: 7000} : {team: saved, room: 3000};
    assert.deepEqual({team: team.map(agent => agent.id), room: measured.objective.limit}, expected, label);
  }
});

test('a pair whose window is over leaves the final assessment to the default team', async () => {
  const db = await base(true), ids = await seed(db, {shape: 'direct', state: null});
  await add(db, ids, 'Research', ['analysis', 'research']);
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.reviewer]);
  for (const agent of [ids.agents.developer, ids.agents.reviewer]) await stored(db, "update public.managed_agents set config=config||'{\"maxInputChars\":9000}' where id=$1", [agent]);
  await stored(db, "update public.managed_agents set config=config||'{\"maxInputChars\":3000}' where id=$1", [ids.agents.director]);
  assert.equal((await scalar(db, "select public.project_start_measure($1,'assessment','Assess the delivered game.','{}')", [ids.project])).objective.limit, 3000);
});
