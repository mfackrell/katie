import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, one, scalar, claimAssignment} from './helpers/negative-outcomes-lifecycle.mjs';

// A Project Director without an organization below it commissions the one coding package of the approved scope itself. The
// database counted the nodes of the project as well, so a project with a third worker could plan everything and never start.
// Now only the pair counts: a developer that also composes, and a reviewer that may not write code. Synthetic projects only.
const dir = new URL('../supabase/migrations/', import.meta.url);
const file = suffix => readFileSync(new URL(readdirSync(dir).find(name => name.endsWith(suffix)), dir), 'utf8');
const sql = file('_direct_package_staff.sql');
const earlier = [readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8'), file('_usage_never_stops_covered_projects.sql')];
const CHANGED = ['project_org_direct_package_evidence', 'project_package_command'];

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });
const base = async changed => { const db = await release.fresh(); for (const step of [...earlier, ...(changed ? [sql] : [])]) await db.query(step); return db; };
// One more node below the Director, with an agent of its own.
async function add(db, ids, name, tools, kind = 'worker') {
  const agent = await scalar(db, 'select gen_random_uuid() id'), actor = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, "insert into public.actors(id,name,system_prompt) values($1,$2,'Fixture agent.')", [actor, 'Fixture ' + name]);
  await stored(db, "insert into public.managed_agents(id,actor_id,config) select $1,$2,config||jsonb_build_object('name',$4::text) from public.managed_agents where id=$3", [agent, actor, ids.agents.reviewer, name]);
  await stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
    select project_id,id,$2,$3,'research',$4,'Do the work of the '||$4,'["The work is saved"]',$5,1000000,deadline,1,false,'active',case when $3='worker' then 'worker' else 'functional_director' end
    from public.project_organization_nodes where id=$1`, [ids.root, agent, kind, name, tools]);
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

test('the migration changes two functions, keeps their privileges, runs twice and leaves anything unexpected alone', async () => {
  const db = await base(false), definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`), old = await definitions();
  await db.query(sql);
  const first = await definitions();
  assert.deepEqual(Object.keys(first), Object.keys(old));
  assert.deepEqual(Object.keys(old).filter(key => old[key][1] !== first[key][1]).map(key => old[key][0]).sort(), CHANGED);
  for (const key of Object.keys(old)) assert.deepEqual(first[key].slice(2), old[key].slice(2), key);
  await db.query(sql); assert.deepEqual(await definitions(), first, 'a second run changes nothing');
  const other = await base(false), body = "select pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure) d";
  await other.query((await scalar(other, body)).replace('parent_id is not null)<>2', 'parent_id is not null)<>3'));
  await assert.rejects(other.query(sql), /Unexpected definition of project_package_command: the statement to change occurs 0 times/);
  await other.query('rollback');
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
