import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {seed, stored, tick, claimAssignment, decide, failSession, elapse, resume, project, node, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {sql, start, stop, base, created, approved, ordered, returnedReport, child, commit, returned, contracts, packageOf, workers, staff, add, agentLike, raise, answerOf, supersede, plan, appoint, smart, order, lacking, DEVELOPER, REVIEWER, RESEARCHER, READY, trial, uncovered} from './helpers/covered-project.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// A covered project opens itself, and one definition says which direct workers carry its phases. This suite runs the
// release's own definitions with the opening rule, the usage rule and this migration exactly as written, through the
// worker's own calls.
const CREATED = ['project_org_application_commands', 'project_org_application_decision', 'project_org_commissioning_commands', 'project_org_opening_commands',
  'project_org_opening_due', 'project_org_package_staff', 'project_org_phase_restart', 'project_org_phase_team', 'project_org_session_agent', 'project_org_staff'];
const CHANGED = ['control_work_project', 'finish_work_project_lifecycle', 'project_admit_director_recovery', 'project_org_closure_guard', 'project_org_decide_hierarchy',
  'project_org_direct_package_evidence', 'project_org_initial_development_scope', 'project_org_package_repair_availability', 'project_org_package_repair_capacity', 'project_org_plan_gap',
  'project_org_plan_step', 'project_org_reopen_verified_package', 'project_org_schedule', 'project_org_schedule_hierarchy', 'project_org_supersede_exceptions', 'project_smart_admit',
  'project_smart_contract', 'project_start_measure', 'recover_project_research'];

before(start, {timeout: 600000});
after(stop);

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
  const reviewed = [`with m as (insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence)
    select gen_random_uuid(),'Write the plan',jsonb_build_array(to_jsonb(a)),'completed',60000,now()+interval '1 hour',$1,'specification','{}' from public.managed_agents a where a.id=$2 returning id)
    update public.work_projects set active_mission_id=(select id from m) where id=$1`, ids.project, ids.agents.developer];
  assert.equal(await trial(db, [reviewed], () => scalar(db, 'select public.project_org_plan_step($1,null)', [ids.project])), 'worker', 'an approved plan is saved first, which needs nobody');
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
      const {job} = await claimAssignment(db), same = JSON.stringify([{action: 'assign', nodeId: worker, capability: 'analysis', smart: smart('analysis')}, READY]);
      const answer = (...changes) => trial(db, changes, () => db.query('select public.project_org_decide($1,$2,$3)', [job.id, job.lease, same]).then(() => 'saved', e => e.message));
      assert.match(await answer(), gone === archived ? /The agent of this worker was archived/ : /Worker assignment outside delegated authority/);
      // A project that is not covered hears what it heard before.
      const room = ['update public.project_organization_nodes set token_limit=900000 where id=$1', worker];
      for (const [label, change] of uncovered(ids).slice(0, 2)) assert.match(await answer(room, change), gone === archived ? /^saved$/ : /Worker assignment outside delegated authority/, label);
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
    const lead = await add(db, ids, 'Lead', ['manage', 'analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}), 'manager');
    const waiting = await raise(db, ids, {status: 'owner_required'}), own = await raise(db, ids, {}), reported = await raise(db, ids, {origin: worker, reason: 'routine'});
    const open = await raise(db, ids, {origin: worker, reason: 'authority'}), finding = await raise(db, ids, {origin: lead, owner: lead, reason: 'routine'}), listed = [waiting, own, reported, open, finding];
    const states = async () => Promise.all(listed.map(async id => (await answerOf(db, id)).status));
    const session = (status, decidedBy = null) => stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
      select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),$4,60000,now(),$1,'management',jsonb_strip_nulls(jsonb_build_object('organizationNodeId',$2::text,'decidedBy',$5::text)),clock_timestamp()
      from public.managed_agents a where a.id=$3`, [ids.project, ids.root, ids.agents.director, status, decidedBy]);
    for (const before of [null, ['completed', 'application'], ['running']]) {
      if (before) await session(...before);
      await supersede(db, ids);
      assert.deepEqual(await states(), covered ? ['resolved', 'resolved', 'open', 'open', 'open'] : ['owner_required', 'open', 'open', 'open', 'open'], 'what a manager was not asked about yet waits for it');
    }
    await stored(db, "update public.agent_missions set status='blocked' where project_id=$1 and status='running'", [ids.project]);
    listed.push(await raise(db, ids, {origin: worker, reason: 'routine'}));
    await supersede(db, ids);
    assert.deepEqual(await states(), covered ? ['resolved', 'resolved', 'resolved', 'open', 'open', 'open'] : ['owner_required', 'open', 'open', 'open', 'open', 'open'], 'only a routine one that is older is answered after that');
    if (covered) assert.match((await answerOf(db, waiting)).resolution, /^answered:R7 standing authorization [0-9a-f-]{36}: .*grants no authority and weakens no security, privacy or review control\.$/);
  }
});

test('the Director is asked for its coding package when the project waits for it, and asked again when it forgot', async () => {
  for (const [changed, covered] of [[false, true], [true, false], [true, true]]) { // nobody was asked, and the project waits for the package
    const {db, ids} = await approved({changed, covered}), ours = changed && covered;
    await add(db, ids, 'Lead', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}));
    const asked = await tick(db);
    assert.equal(asked.schedule?.nodeId ?? asked.detail, ours ? ids.root : 'Functional Director must commission the next approved coding package.');
    assert.equal((await events(db, ids.project, 'package_decision_requested')).length, ours ? 1 : 0);
    if (!ours) { assert.equal((await node(db, ids.root)).decision_needed, false); continue; }
    const claim = await claimAssignment(db);
    const answer = commands => db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]).then(() => null, e => e.message);
    assert.match(await answer([{...order(ids), writerId: ids.reviewer, reviewerId: ids.developer}, READY]), /Independent|requires its developer as composer|capable workers/, 'the pair stays required');
    // The server says it in words when it reads the name of this key (lib/projects/organization.ts).
    assert.match(await answer([order(ids), {...order(ids), objective: 'Implement the rest'}]), /project_work_packages_project_id_milestone_index_key/, 'one package for a milestone');
    assert.equal(await answer([order(ids), READY]), null);
    assert.equal(await scalar(db, 'select count(*)::int from public.project_work_packages where project_id=$1', [ids.project]), 1);
  }
  // A Director that answers without ordering is asked once; the project then names what it waits for until the recovery interval.
  const {db, ids} = await approved();
  await tick(db); await decide(db, [READY]);
  assert.equal((await tick(db)).detail, 'Project management made no change to the development work; the next decision waits for a change or the recovery interval.');
  assert.equal((await project(db, ids.project)).status, 'blocked');
  assert.equal((await events(db, ids.project, 'package_decision_requested')).length, 1);
  // The recovery interval and a word of the owner ask it again; the recovery from another stop does not.
  const goesOn = async (event, data) => {
    await stored(db, 'insert into public.project_events(project_id,event,data) values($1,$2,$3)', [ids.project, event, data]);
    await stored(db, "update public.work_projects set status='running',detail=null where id=$1", [ids.project]);
  };
  for (const [label, act, asked] of [['the recovery interval', async () => { await elapse(db, ids.project, 61); await resume(db, ids.project); }, true],
    ['the recovery from another stop', () => goesOn('standing_project_retry', {kind: 'service_failure'}), false], ['a word of the owner', () => goesOn('note', {}), true]]) {
    await act();
    assert.equal((await project(db, ids.project)).status, 'running', label);
    assert.equal((await tick(db)).schedule?.nodeId, asked ? ids.root : undefined, label);
    if (asked) { await decide(db, [READY]); await tick(db); }
    assert.equal((await project(db, ids.project)).status, 'blocked', label);
  }
  assert.equal((await events(db, ids.project, 'package_decision_requested')).length, 3);
  // Only the Director can order the package, so an order that is refused is asked for again; no word to go on takes its place.
  const second = await approved();
  await tick(second.db); await failSession(second.db, 'Correct SMART fields against the contract schema: smart.tokens');
  assert.deepEqual((await tick(second.db)).schedule, {waiting: true}, 'the refused session is settled');
  assert.equal((await tick(second.db)).schedule?.nodeId, second.ids.root);
  assert.equal((await events(second.db, second.ids.project, 'application_decision')).length, 0);
});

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

test('only a covered project counts the attempts of a package instead of its assignments, and gives a correction the room of its report', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await ordered({covered});
    const {mission} = await returnedReport(db, ids);
    const [again, revision] = (await db.query("select * from public.mission_assignments where mission_id=$1 and job_key in ('revision','review_again') order by job_key", [mission.id])).rows;
    if (!covered) await trial(db, [], async () => { // The correction has the room of its worker's own agent, as before.
      assert.equal((await tick(db)).schedule?.nodeId, ids.root);
      await assert.rejects(decide(db, [{action: 'authorize_assignment', assignmentId: revision.id, smart: {...smart('analysis'), instruction: revision.instruction, inventory: [{item: 'The returned report', contextChars: 20000}]}}, READY]),
        /exceeds single-worker context/);
    });
    await stored(db, "update public.mission_assignments set status='completed',result='{\"text\":\"Corrected\"}' where id=$1", [revision.id]);
    // A contract of an order counts its assignments in both.
    const order_ = [`with work as (insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,mission_id) values($1,$2,gen_random_uuid(),'analysis','Review it',$3) returning id)
      update public.project_worker_contracts set package_id=null,work_id=(select id from work) where project_id=$1 and role='review'`, ids.project, ids.reviewer, mission.id];
    for (const changes of covered ? [[order_]] : [[order_], []]) await trial(db, changes, () => assert.rejects(db.query('select public.project_smart_admit($1)', [again.id]), /SMART assignment capacity exhausted/));
    if (!covered) await stored(db, "update public.project_worker_contracts set max_assignments=2 where project_id=$1 and role='review'", [ids.project]);
    assert.equal((await claimAssignment(db))?.job.job_key, 'review_again');
    const room = await scalar(db, 'select public.project_org_package_repair_availability($1)', [(await packageOf(db, ids)).id]);
    assert.equal(room.contracts.find(c => c.role === 'review').admissions, covered ? 1 : 2);
  }
});

test('an answered exception keeps no finished project open, nor does a worker that is lost afterwards', async () => {
  for (const [changed, covered] of [[false, true], [true, false], [true, true]]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', covered, state: null}), ours = changed && covered;
    const evidence = async () => Boolean(await scalar(db, 'select public.project_org_direct_package_evidence($1) e', [ids.project]));
    assert.equal(await evidence(), true);
    for (const worker of [ids.developer, ids.reviewer]) {
      const {deadline} = await node(db, worker);
      await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [worker]);
      assert.equal(await evidence(), ours, 'the accepted package stays accepted when the time of a worker is over');
      await stored(db, 'update public.project_organization_nodes set deadline=$2 where id=$1', [worker, deadline]);
    }
    await raise(db, ids, {status: 'owner_required'});
    assert.equal(await evidence(), false);
    await supersede(db, ids);
    assert.equal(await evidence(), ours, 'an escalation waited for the owner before, and is answered now');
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
    const lead = await agentLike(db, ids.agents.reviewer, {name: 'Quality Director'}), asked = await tick(db);
    assert.equal(asked.schedule?.nodeId, ids.root, JSON.stringify(asked));
    const {job} = await claimAssignment(db), close = () => db.query('select public.project_org_decide($1,$2,$3)', [job.id, job.lease, '[{"action":"close"}]']).then(() => null, e => e.message);
    // Without the authorization it takes a quality directorate, and that directorate's own review.
    const quality = [`insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level,status,evidence)
      values($1,$2,$3,'manager','quality_assurance','Quality','Work','["Done"]','{manage,analysis}',1000,now()+interval '9 hours',1,false,'functional_director','accepted','{}')`, ids.project, ids.root, lead];
    for (const [label, change] of changed ? uncovered(ids).slice(0, 2) : []) assert.deepEqual([await trial(db, [change], close), await trial(db, [change, quality], close)],
      ['Organizations or exceptions remain incomplete', 'Independent original-requirement QA evidence required'], label);
    assert.equal(await close(), refused);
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
  for (const term of ['the application appoints one', 'assign no work that repeats a phase', 'Nothing waits for the owner', 'answeredExceptions']) assert.ok(org.APPLICATION_INSTRUCTION.includes(term), term);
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
});
