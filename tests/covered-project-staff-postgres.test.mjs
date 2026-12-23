import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {seed, stored, tick, claimAssignment, decide, failSession, elapse, resume, project, node, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {start, stop, base, created, approved, ordered, returnedReport, child, workers, staff, add, agentLike, raise, supersede, trial, uncovered, LATE, ARCHIVED, READY} from './helpers/covered-project.mjs';

// A covered project always has the workers its phases need: which workers carry a phase, what happens when one of them is lost,
// edited or accepted, and what a decision of the application may and may not do. Nothing of it reaches another project.
before(start, {timeout: 600000});
after(stop);
const RESEARCHES = `update public.managed_agents set config=config||'{"research":true}' where id=$1`;
const packageRow = (db, ids) => one(db, 'select id,status,worker_id,writer_id,reviewer_id,deadline,paths from public.project_work_packages where project_id=$1', [ids.project]);

test('one definition says who carries a phase: the pair of the package first, then the tools and the saved agents', async () => {
  const db = await base(), ids = await seed(db, {shape: 'direct', state: null}); // its accepted package names the Developer and the Reviewer
  const older = {};
  for (const [name, tools, agent] of [['Older Developer', ['analysis', 'development'], ids.agents.developer], ['Older Reviewer', ['analysis', 'research'], ids.agents.reviewer]]) {
    older[name] = await add(db, ids, name, tools, await agentLike(db, agent, {name}));
    await stored(db, "update public.project_organization_nodes set created_at=now()-interval '1 day' where id=$1", [older[name]]);
  }
  const who = (...changes) => trial(db, changes, () => staff(db, ids)), older_ = Object.values(older);
  assert.deepEqual(await who(), ['Developer', 'Reviewer', null], 'the pair of the package, although others were appointed before it');
  const second = ['Older Developer', 'Older Reviewer', null];
  assert.deepEqual(await who(["update public.project_work_packages set scope_hash='an earlier scope' where project_id=$1", ids.project]), second, 'a package of an earlier scope says nothing');
  assert.deepEqual(await who([`with lead as (insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
    values($1,$2,$3,'manager','quality','Quality Director','Work','["Done"]','{manage,analysis}',1000,now()+interval '9 hours',1,false,'functional_director') returning id)
    update public.project_work_packages set manager_id=(select id from lead) where project_id=$1`, ids.project, ids.root, ids.agents.manager]), second, "nor one of a Functional Director's workers");
  assert.deepEqual(await who([`insert into public.project_work_packages select (jsonb_populate_record(w,jsonb_build_object('id',gen_random_uuid(),'milestone_index',1,'worker_id',$2::text,'writer_id',$2::text,
    'reviewer_id',$3::text))).* from public.project_work_packages w where project_id=$1`, ids.project, ...older_]), second, 'the last package counts');
  // The reviewer's place, when the one of the package cannot carry it.
  const lost = change => who(change);
  for (const [label, ...change] of [['its time is over', LATE, ids.reviewer], ['its agent is archived', ARCHIVED, ids.reviewer],
    ['it is stopped', "update public.project_organization_nodes set status='blocked' where id=$1", ids.reviewer],
    ['it waits for another node', 'insert into public.project_organization_dependencies(project_id,node_id,depends_on) values($1,$2,$3)', ids.project, ids.reviewer, ids.developer],
    ['it may not analyse', "update public.project_organization_nodes set tools='{research}' where id=$1", ids.reviewer]])
    assert.deepEqual(await lost(change), ['Developer', 'Older Reviewer', null], label);
  assert.deepEqual(await who(["update public.project_organization_nodes set status='accepted' where id=any($1::uuid[])", [ids.developer, ids.reviewer]]), ['Developer', 'Reviewer', null], 'an accepted worker still carries its role');
  // Research: a third worker, else the reviewer, else the developer; and only an agent that may.
  const {developer, reviewer} = ids.agents, all = [[RESEARCHES, developer], [RESEARCHES, reviewer]];
  assert.deepEqual(await who(...all), ['Developer', 'Reviewer', 'Reviewer']);
  assert.deepEqual(await who(all[0]), ['Developer', 'Reviewer', 'Developer']);
  const {agent_id: third} = await node(db, older['Older Reviewer']);
  assert.deepEqual(await who(...all, [RESEARCHES, third]), ['Developer', 'Reviewer', 'Older Reviewer']);
});

test('the opening appoints only who is missing, within what the Director has', async () => {
  const {db, ids} = await created(), {developer, reviewer, director} = ids.agents;
  const opening = (...changes) => trial(db, changes, () => scalar(db, 'select public.project_org_opening_commands($1)', [ids.root]));
  const hires = commands => commands.filter(c => c.action === 'appoint'), whole = await opening();
  assert.deepEqual(hires(whole).map(c => [c.area, c.reuseAgentId, c.tools]), [['implementation', developer, ['analysis', 'repository_review', 'development']],
    ['independent_qa', reviewer, ['analysis', 'repository_review', 'research']]], 'its reviewer researches, so nobody else is appointed for it');
  const {token_limit: tokens} = await node(db, ids.root);
  assert.ok(hires(whole).reduce((sum, c) => sum + c.tokens, 0) <= Number(tokens), 'together no more than the Director has');
  // An archived member of the team is not appointed: the role gets a new worker. Of two members that fit, the one that also researches is taken.
  const archived = hires(await opening(['update public.managed_agents set archived=true where id=$1', reviewer]))[1];
  assert.deepEqual([archived.name, archived.reuseAgentId, archived.tools], ['Independent Reviewer', undefined, ['analysis', 'repository_review', 'research']]);
  const other = await agentLike(db, reviewer, {name: 'Analyst', research: false});
  assert.equal(hires(await opening(['update public.work_projects set team=array[$2::uuid,$3::uuid,$4::uuid] where id=$1', ids.project, other, developer, reviewer]))[1].reuseAgentId, reviewer);
  // A Director hands on only tools it has.
  for (const c of hires(await opening(["update public.project_organization_nodes set tools='{manage,analysis,development}' where id=$1", ids.root])))
    assert.deepEqual(c.tools.filter(tool => !['analysis', 'development'].includes(tool)), [], c.area);
  // A saved plan keeps the areas that the new workers staff, and room for the sentence about later words.
  const saved = (organizations, direction, hash) => [`insert into public.project_organization_plans(node_id,objective_hash,purpose,direction,outcomes,milestones,organizations)
    select $2,coalesce($5,encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex')),'Plan',$4,'[{"criterion":"It works","verification":"Seen"}]','[{"objective":"All"}]',$3
    from public.work_projects where id=$1`, ids.project, ids.root, JSON.stringify(organizations), direction, hash];
  assert.deepEqual((await opening(saved(['independent_qa', 'nobody'], 'Own words', null)))[0].organizations, ['independent_qa']);
  assert.equal((await opening(saved(['independent_qa'], 'Own words', null)))[0].action, 'appoint', 'a plan that is staffed is not written again');
  const [again] = await opening(saved([], 'x'.repeat(8000), 'an older request'));
  assert.equal(again.direction.length, 8000);
  assert.match(again.direction, /^x+ Clarifications saved after this plan take precedence over it\.$/);
  // Only the Project Director needs these workers: a Functional Director lacks neither a developer nor a reviewer.
  const lead = await add(db, ids, 'Quality Director', ['manage', 'analysis'], await agentLike(db, director, {name: 'Quality Director'}), 'manager');
  await add(db, {...ids, root: lead}, 'Analyst', ['analysis'], other);
  assert.equal(await trial(db, [saved([], 'Own words', null), ['update public.project_organization_plans set node_id=$2 where node_id=$1', ids.root, lead]],
    () => scalar(db, 'select public.project_org_plan_gap($1)', [lead])), null);
});

test('an archived agent of the default team stops no project', async () => {
  for (const [changed, whole] of [[false, false], [true, false], [true, true]]) {
    const {db, ids} = await created({changed}), {team} = await project(db, ids.project);
    assert.equal(team[0], ids.agents.director);
    await stored(db, 'update public.work_projects set team=array[$2::uuid]||team where id=$1', [ids.project, await agentLike(db, ids.agents.reviewer, {name: 'First'})]);
    await stored(db, 'update public.managed_agents set archived=true where id=any(array(select unnest(case when $2 then team[1:1]||team[3:] else team[1:1] end) from public.work_projects where id=$1))', [ids.project, whole]);
    if (!changed) { await assert.rejects(tick(db), /Agent unavailable/, 'every pass ended here'); continue; }
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'});
    const {developer, reviewer} = ids.agents, appointed = (await workers(db, ids)).map(w => w.agent_id);
    assert.equal(appointed.length, 2);
    assert.equal(appointed.some(agent => [developer, reviewer].includes(agent)), !whole, 'new workers when nobody of the team is left');
    if (whole) continue;
    // The first of the team that can be named: the agent of a leader executes nothing, so a session with it would be refused.
    const first = (team_, ...leaders) => trial(db, leaders.map(agent => ['insert into public.project_organization_leadership(node_id,agent_id) values(gen_random_uuid(),$1)', agent]),
      () => scalar(db, 'select public.project_org_session_agent($1)', [team_]));
    assert.deepEqual([await first([developer, reviewer]), await first([reviewer, developer]), await first([developer, reviewer], developer)], [developer, reviewer, reviewer]);
  }
});

test('a decision of the application that is refused changes nothing, is recorded, and leaves the session to the manager', async () => {
  const {db, ids} = await created();
  const refusals = () => events(db, ids.project, 'application_decision_refused'), decisions = async () => (await events(db, ids.project, 'application_decision')).length;
  await db.query(`create function public.fixture_refuses() returns trigger language plpgsql as $$ begin
    if new.area='independent_qa' then raise exception 'No reviewer today'; end if; return new; end $$;
    create trigger fixture_refuses before insert on public.project_organization_nodes for each row execute function public.fixture_refuses()`);
  assert.equal((await tick(db)).schedule?.nodeId, ids.root, 'the pass goes on: the Director is asked itself');
  assert.equal((await workers(db, ids)).length, 0, 'the developer of the same decision is not appointed either');
  assert.equal(await scalar(db, 'select count(*)::int from public.project_organization_plans where node_id=$1', [ids.root]), 0);
  const [{data}, more] = await refusals();
  assert.deepEqual([data.refusal, data.actions, data.managerId, data.paidInference, more, await decisions()], ['No reviewer today', ['plan', 'appoint', 'appoint', 'ready'], ids.root, 0, undefined, 0]);
  assert.match(data.reason, /^no plan for the current objective/);
  const session = await one(db, 'select status,lease,attempts::int from public.mission_assignments where id=$1', [data.assignmentId]);
  assert.deepEqual(session, {status: 'queued', lease: null, attempts: 0}, 'the session is the one of its manager');
  // It is not tried again in the next passes: the manager answers within its ordinary limits.
  await failSession(db, 'Useless answer');
  assert.deepEqual((await tick(db)).schedule, {waiting: true}, 'the refused session is settled');
  assert.equal((await tick(db)).schedule?.nodeId, ids.root);
  assert.equal((await refusals()).length, 1);
  await db.query('drop trigger fixture_refuses on public.project_organization_nodes');
  const tries = event => trial(db, [["insert into public.project_events(project_id,event,data,created_at) values($1,$2,'{}',now()+interval '1 second')", ids.project, event],
    ['update public.work_projects set active_mission_id=null where id=$1', ids.project]],
    () => one(db, 'select public.project_org_application_commands($1,null) is not null as decides,public.project_org_opening_due($2) as due', [ids.root, ids.project]));
  for (const event of ['child', 'wait', 'management_session_completed']) assert.deepEqual(await tries(event), {decides: false, due: false}, event);
  for (const event of ['standing_project_retry', 'standing_management_retry', 'resume', 'note', 'context', 'amend', 'answer', 'approve', 'advance']) assert.deepEqual(await tries(event), {decides: true, due: true}, event);
  await failSession(db, 'Useless answer');
  assert.equal((await tick(db)).action, 'block', 'two refused answers in a row pause the project');
  await elapse(db, ids.project, 61); await resume(db, ids.project);
  assert.deepEqual((await tick(db)).schedule, {waiting: true}, 'the refused session is settled');
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'after the recovery interval the application opens it');
  assert.equal(await decisions(), 1);

  // A decision that would leave open what it was made for is refused as a whole, or it would be made again in every pass.
  await child(db, ids, 'research', 'Research the change.');
  await db.query(`create function public.fixture_loses() returns trigger language plpgsql as $$ begin return null; end $$;
    create trigger fixture_loses before insert on public.project_worker_contracts for each row execute function public.fixture_loses()`);
  assert.equal((await tick(db)).schedule?.nodeId, ids.root);
  assert.deepEqual([(await refusals()).at(-1).data.refusal, await decisions()], ['The decision left open what it was made for', 1]);
});

test('nothing of it reaches a project that is not covered', async () => {
  const db = await base(), ids = await seed(db, {shape: 'direct', state: null}), {developer, reviewer} = ids.agents;
  const others = uncovered(ids), covered = ['covered', ['select 1']];
  const each = async (changes, act, expected) => {
    for (const [label, change] of [covered, ...others]) assert.deepEqual(await trial(db, [...changes, change], act), label === 'covered' ? expected[0] : expected[1], label);
  };
  await each([], () => scalar(db, "select to_jsonb(public.project_org_phase_team($1,'assessment'))", [ids.project]), [[developer, reviewer], null]);
  // Exceptions: one of every reason, once waiting for the owner and once raised by the Director for itself.
  const reasons = ['routine', 'authority', 'scope', 'resources', 'dependency', 'security', 'objective'];
  await each(reasons.flatMap(reason => ['owner_required', 'open'].map(status => [`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status)
    values($1,$2,$2,$3,'Something is missing: '||gen_random_uuid(),$4)`, ids.project, ids.root, reason, status])), async () => {
    await supersede(db, ids);
    return (await db.query('select status,count(*)::int from public.project_organization_exceptions where project_id=$1 group by status order by status', [ids.project])).rows.map(r => [r.status, r.count]);
  }, [[['resolved', 14]], [['open', 7], ['owner_required', 7]]]);
  // A coding package that waits, with a worker that is lost, accepted or edited.
  const waiting = [["update public.work_projects set phase='development' where id=$1", ids.project], ["update public.project_work_packages set status='queued' where project_id=$1", ids.project],
    ["update public.project_organization_nodes set status='accepted' where id=$1", ids.developer], [LATE, ids.reviewer], [`update public.managed_agents set version=version+1 where id=$1`, developer]];
  const next = await add(db, ids, 'Next Reviewer', ['analysis'], await agentLike(db, reviewer, {name: 'Next Reviewer'}));
  await each(waiting, async () => {
    await db.query('select public.project_org_package_staff($1)', [ids.project]);
    return [(await node(db, ids.developer)).status, await scalar(db, 'select reviewer_id from public.project_work_packages where project_id=$1', [ids.project]),
      await scalar(db, `select count(*)::int from public.project_worker_contracts c join public.managed_agents a on a.id=$2 and c.agent_version=a.version where c.project_id=$1 and c.worker_id=$3`, [ids.project, developer, ids.developer])];
  }, [['active', next, 1], ['accepted', ids.reviewer, 0]]);
  // Its owner's separate authorization of the coding order leaves every decision to the managers.
  const due = () => scalar(db, 'select public.project_org_opening_due($1)', [ids.project]), missing = [[LATE, ids.reviewer], [LATE, next]];
  await each(missing, due, [true, false]);
  const separate = [`insert into public.project_coding_capacity_receipts select (jsonb_populate_record(null::public.project_coding_capacity_receipts,jsonb_build_object('project_id',$1::text,
    'authorization_id',gen_random_uuid(),'owner_id',gen_random_uuid(),'release_sha',repeat('a',40),'release_generation',1,'deployment_id','dpl_fixture','scope_hash',repeat('a',64),'scope_paths','[]'::jsonb,
    'objective_hash','x','spec_hash','x','cutoff',now(),'historical_missions',96,'historical_mission_ids',(select jsonb_agg(gen_random_uuid()) from generate_series(1,96)),
    'original_node_ids',(select jsonb_agg(gen_random_uuid()) from generate_series(1,13)),'director_id',gen_random_uuid(),'manager_id',gen_random_uuid(),'prior_max_missions',96,'additional_missions',1,
    'approved_max_missions',97,'paid_inference_limit',1,'retry_limit',0,'token_allowance',600000,'recorded_tokens',0,'historical_provider_requests',0,'state_hash',repeat('a',64),'authorized_at',now()))).*`, ids.project];
  assert.equal(await trial(db, [...missing, separate], due), false);
});

// The research of an opened project, planned: its sources, the result written from them, and the review.
async function researching() {
  const {db, ids} = await created();
  await tick(db);
  const mission = await child(db, ids, 'research', 'Research the change.'), {developer, reviewer} = ids.agents, jobs = {};
  await stored(db, "update public.mission_assignments set status='completed',result='{}' where mission_id=$1", [mission.id]);
  for (const [key, role, agent, needs] of [['source', 'work', reviewer, []], ['compose', 'compose', developer, ['source']], ['review', 'review', reviewer, ['compose']]])
    jobs[key] = await scalar(db, 'insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload) values($1,$2,$3,$4,$5,$6,$7) returning id',
      [mission.id, key, role, agent, 'Do the ' + key + '.', needs, role === 'work' ? {capability: 'research'} : {}]);
  // What the application would commission now: [assignment, what it asks for].
  const open = async (manager = ids.root) => ((await scalar(db, 'select public.project_org_commissioning_commands($1,$2)', [manager, mission.id])) ?? [])
    .map(c => [Object.keys(jobs).find(key => jobs[key] === c.assignmentId), c.smart]);
  return {db, ids, mission, jobs, open, when: (...changes) => trial(db, changes, async () => (await open()).map(([key]) => key))};
}
const DONE = `update public.mission_assignments set status='completed',result='{"text":"Done"}' where id=$1`;

test('the first scope goes to the developer that carries the project, whatever else the Director of a covered project has', async () => {
  const {db, ids} = await approved();
  for (const statement of [ // The scope as its approval leaves it: nothing is coded, the Director holds it, and no worker has it yet.
    'delete from public.agent_tasks t using public.mission_assignments j,public.agent_missions m where j.id=t.id and m.id=j.mission_id and m.project_id=$1',
    `update public.work_projects set spec=spec||'{"allowedPaths":["app/demo/"]}' where id=$1`,
    `update public.work_projects set approved_hash=h,approval_hash=h from (select id same,encode(sha256(convert_to(public.project_canonical(jsonb_build_object('objective',objective,'clarifications',clarifications,'spec',spec,
      'repository',repository_id,'repository_name',repository_full_name,'baseline',baseline_sha,'max_cycles',max_cycles,'max_missions',max_missions,'token_allowance',token_allowance,'deadline',deadline)),'UTF8')),'hex') h
      from public.work_projects) x where id=same and id=$1`,
    'delete from public.project_organization_scope_grants g using public.project_organization_nodes n where n.id=g.node_id and n.project_id=$1 and n.parent_id is not null',
    'update public.project_organization_scope_grants g set scope_hash=p.approved_hash from public.work_projects p,public.project_organization_nodes n where n.id=g.node_id and n.project_id=p.id and p.id=$1',
    `insert into public.project_events(project_id,event,data) select id,'approve',jsonb_build_object('approval_hash',approved_hash,'previous_status','awaiting_approval') from public.work_projects where id=$1`,
    `insert into public.project_events(project_id,event,created_at,data) select p.id,'organization_financial_authority',a.created_at,jsonb_build_object('owner',a.owner_id,'objectiveHash',a.objective_hash,
      'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
      'repository',null,'deadline',p.deadline,'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
      from public.work_projects p join public.project_organization_authority a on a.project_id=p.id where p.id=$1`,
    'update public.project_organization_nodes set decision_needed=true where project_id=$1 and parent_id is null',
  ]) await stored(db, statement, [ids.project]);
  const {schedule: {missionId}} = await tick(db);
  const first = (...changes) => trial(db, changes, async () => (await scalar(db, 'select public.project_org_initial_development_scope($1,$2)', [ids.project, missionId]))?.workerId ?? null);
  const areas = [`update public.project_organization_plans set organizations='[{"area":"quality","purpose":"Check the change"}]' where node_id=$1`, ids.root];
  const another = [`insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
    select project_id,parent_id,$2,kind,'analysis','Analyst',objective,acceptance,tools,token_limit,deadline,depth,false,management_level from public.project_organization_nodes where id=$1`,
  ids.reviewer, await agentLike(db, ids.agents.reviewer, {name: 'Analyst'})];
  const waits = ['insert into public.project_organization_dependencies(project_id,node_id,depends_on) values($1,$2,$3)', ids.project, ids.reviewer, ids.developer];
  const {developer} = ids, withdrawn = ['update public.developer_standing_authorizations set revoked_at=now()'];
  for (const [changes, covered, before_] of [[[], developer, developer], [[areas], developer, null], [[another], developer, null], [[waits], null, developer]]) {
    assert.equal(await first(...changes), covered);
    assert.equal(await first(withdrawn, ...changes), before_, 'any other project keeps its rule');
  }
});

test('the application commissions what can run now, for its own workers and in the present phase only', async () => {
  const {db, ids, mission, jobs, open, when} = await researching();
  const [[key, contract], more] = await open();
  assert.deepEqual([key, contract.capability, contract.instruction, more], ['source', 'research', 'Do the source.', undefined], 'the result waits for its sources');
  assert.deepEqual(await when([DONE, jobs.source]), ['compose']);
  assert.deepEqual(await when(["update public.work_projects set phase='specification' where id=$1", ids.project]), [], 'the work of an earlier phase');
  assert.deepEqual(await when(["update public.agent_missions set status='blocked' where id=$1", mission.id]), [], 'the work of a mission that ended');
  // Another manager's worker gets its contract from that manager.
  const lead = await add(db, ids, 'Lead', ['manage', 'analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}), 'manager');
  const analyst = await agentLike(db, ids.agents.reviewer, {name: 'Analyst'});
  await add(db, {...ids, root: lead}, 'Analyst', ['analysis', 'research'], analyst);
  await trial(db, [['update public.mission_assignments set agent_id=$2 where id=$1', jobs.source, analyst]], async () => {
    assert.deepEqual(await open(), []);
    assert.deepEqual((await open(lead)).map(([name]) => name), ['source']);
  });
  // Coding has the contracts of its package, and so has the report about it.
  const coding = await ordered(), development = await child(coding.db, coding.ids, 'development', 'Build the approved milestone.');
  for (const ended of [[], [["update public.mission_assignments set status='completed',result='{\"text\":\"Coded\"}' where mission_id=$1 and job_key='implement'", development.id]]])
    assert.equal(await trial(coding.db, ended, () => scalar(coding.db, 'select public.project_org_commissioning_commands($1,$2)', [coding.ids.root, development.id])), null);
});

test('work that came back is commissioned once more with more tokens, unless its time or its attempts are used up', async () => {
  const {db, ids, mission, jobs, open, when} = await researching();
  await tick(db);
  assert.deepEqual(await open(), [], 'every assignment that can run has its contract');
  const saved = await one(db, 'select id,contract,token_limit::int from public.project_worker_contracts where target_assignment=$1', [jobs.source]);
  await stored(db, `insert into public.project_events(project_id,event,data) select $1,'assignment_returned_to_manager',jsonb_build_object('assignmentId',$2::text,'contractId',c.id,'managerId',$3::text,
    'contractHash',encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex')) from public.project_worker_contracts c where c.target_assignment=$2::uuid`, [ids.project, jobs.source, ids.root]);
  const [[key, again]] = await open(), {tokens, deadline, ...rest} = again, {tokens: before_, deadline: until, ...same} = saved.contract;
  assert.equal(key, 'source'); assert.deepEqual(rest, same, 'word for word');
  assert.ok(tokens > saved.token_limit && tokens > before_ && new Date(deadline) >= new Date(until));
  const {reviewer_id: worker} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  assert.deepEqual(await when([LATE, worker]), [], 'its worker has no time');
  const busy = ["update public.mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1", jobs.compose];
  assert.deepEqual(await when(busy), [], 'other work of the mission runs');
  assert.deepEqual(await when(...[1, 2, 3].map(() => [`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
    select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),'blocked',60000,now(),$1,'management',jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$4::text),now()+interval '1 second'
    from public.managed_agents a where a.id=$3`, ids.project, ids.root, ids.agents.director, mission.id])), [], 'its manager was asked about it already');
  // While it cannot be commissioned, its manager is asked about it, also when the answer before was refused.
  const word = (...changes) => trial(db, [session(ids, 'blocked', -5, {about: mission.id}), ['update public.project_organization_nodes set decision_needed=true where id=$1', ids.root], busy, ...changes],
    () => scalar(db, 'select public.project_org_application_commands($1,$2)', [ids.root, mission.id]));
  assert.equal(await word(), null);
  assert.deepEqual(await word(["delete from public.project_events where project_id=$1 and event='assignment_returned_to_manager'", ids.project]), [READY]);
});

test('a contract of the application holds a minute later, and for an agent that was edited since the phase began', async () => {
  // The estimate was all the time that is left: the contract fitted within its second only.
  const {db, ids, jobs, open} = await researching(), {reviewer_id: worker} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  await stored(db, "update public.project_organization_nodes set deadline=now()+interval '100 minutes' where id=$1", [worker]);
  const [[, {estimate, ...rest}]] = await open();
  assert.ok(estimate.seconds > 2900 && estimate.seconds <= 3000, 'half of the time that is left: ' + estimate.seconds);
  // The agents were edited after their phase began, so the room of the assignment is no longer named by their versions.
  await stored(db, 'update public.managed_agents set version=version+1 where id=any($1::uuid[])', [[ids.agents.developer, ids.agents.reviewer]]);
  // In any other project it is then the room of the agent, as before. Nor has a correction of another phase the room of a coding report.
  const refused = (assignmentId, instruction, ...changes) => trial(db, changes, async () => {
    assert.equal((await tick(db)).schedule?.nodeId, ids.root);
    await assert.rejects(decide(db, [{action: 'authorize_assignment', assignmentId, smart: {...rest, estimate, instruction, capability: 'analysis'}}, READY]), /exceeds single-worker context/);
  });
  await refused(jobs.review, 'Do the review.', ['update public.developer_standing_authorizations set revoked_at=now()'], [DONE, jobs.source], [DONE, jobs.compose]);
  await refused(jobs.compose, 'Do the compose.', ["update public.mission_assignments set role='revise',job_key='revision' where id=$1", jobs.compose], [DONE, jobs.source],
    ["update public.work_projects set phase='specification' where id=$1", ids.project], ['update public.project_organization_nodes set decision_needed=true where id=$1', ids.root]);
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'});
  assert.equal((await events(db, ids.project, 'application_decision_refused')).length, 0);
  for (const table of ['project_organization_nodes', 'project_worker_contracts']) await stored(db, `update public.${table} set deadline=deadline-interval '40 minutes' where id=any(
    array[$1::uuid,(select id from public.project_worker_contracts where target_assignment=$2)])`, [worker, jobs.source]);
  assert.equal((await claimAssignment(db))?.job.id, jobs.source, 'it still starts when forty of the minutes are over');
});

// Rows of a scenario: a session of a manager and work it ordered from its own worker, the given seconds from now, about the
// step after the given mission.
const session = (ids, status, at, {manager = ids.root, about = null, by = {}} = {}) => [`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
  select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),$4,60000,now()+interval '1 hour',$1,'management',jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$5::text)||$6,now()+$7*interval '1 second'
  from public.managed_agents a where a.id=$3`, ids.project, manager, ids.agents.director, status, about, by, at];
const analysis = (ids, worker, at, about = null, status = 'completed') => [`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
  select gen_random_uuid(),'Analyse',jsonb_build_array(to_jsonb(a)),$6,60000,now()+interval '1 hour',$1,'organization_work',jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$4::text),now()+$5*interval '1 second'
  from public.managed_agents a where a.id=$3`, ids.project, worker, ids.agents.reviewer, about, at, status];
const question = (ids, reason, at, times = 1) => [`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status,created_at)
  select $1,$2,$2,$3,'Something is missing: '||gen_random_uuid(),'open',now()+$4*interval '1 second' from generate_series(1,$5)`, ids.project, ids.root, reason, at, times];
const event = (ids, name, at, data = {}) => ['insert into public.project_events(project_id,event,data,created_at) values($1,$2,$3,now()+$4*interval \'1 second\')', ids.project, name, data, at];

test('the word to go on needs a manager that was heard about this very step, and nothing new', async () => {
  const {db, ids} = await created();
  await tick(db);
  const {developer_id: worker} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  const asked = ['update public.project_organization_nodes set decision_needed=true where id=$1', ids.root];
  const word = (changes, mission = null) => trial(db, [asked, ...changes], () => scalar(db, 'select public.project_org_application_commands($1,$2)', [ids.root, mission]));
  const own = analysis(ids, worker, 1), heard = session(ids, 'completed', 2), refused = session(ids, 'blocked', 2);
  assert.deepEqual(await word([own, heard]), [READY]);
  assert.deepEqual(await word([refused]), [READY], 'in research a refused answer is enough');
  for (const [label, ...changes] of [['it did not order anything', heard], ['its work ended after its last answer', analysis(ids, worker, 3), heard], ['it is asked right now', own, session(ids, 'running', 2)],
    ['its work was for another step', analysis(ids, worker, 1, ids.scope), heard], ['it was heard about another step', own, session(ids, 'completed', 2, {about: ids.project})],
    ['the application decided, not the manager', own, session(ids, 'completed', 2, {by: {decidedBy: 'application'}})],
    ['a routine question that it was not asked about', own, question(ids, 'routine', 1), heard], ['a question raised after its answer', own, heard, question(ids, 'scope', 3)]])
    assert.equal(await word(changes), null, label);
  for (const name of ['advance', 'package_decision_requested', 'resume', 'note', 'context', 'amend', 'answer', 'approve']) assert.equal(await word([own, heard, event(ids, name, 3)]), null, name + ' starts a new step');
  const many = await word([own, question(ids, 'scope', 1, 20), heard]);
  assert.deepEqual([many.length, many.at(-1), new Set(many.slice(0, -1).map(c => c.action))], [16, READY, new Set(['escalate'])], 'a decision holds sixteen commands');
  // After a mission: not while it failed.
  const mission = await child(db, ids, 'research', 'Research the change.'), after_ = [analysis(ids, worker, 1, mission.id), session(ids, 'completed', 2, {about: mission.id})];
  const end = status => [['delete from public.mission_assignments where mission_id=$1', mission.id], ['update public.agent_missions set status=$2 where id=$1', mission.id, status]];
  assert.deepEqual(await word([...end('completed'), ...after_], mission.id), [READY]);
  assert.equal(await word([...end('blocked'), ...after_], mission.id), null, 'what failed is the decision of its manager');
  // The coding package needs a usable answer of its Director, and nobody goes on in its place once it is ordered.
  const next = await ordered(), unordered = ['delete from public.project_work_packages where project_id=$1', next.ids.project];
  const coding = (...changes) => trial(next.db, [['update public.project_organization_nodes set decision_needed=true where id=$1', next.ids.root], ...changes],
    () => scalar(next.db, 'select public.project_org_application_commands($1,null)', [next.ids.root]));
  const analysed = [analysis(next.ids, next.ids.developer, 1), session(next.ids, 'completed', 2)];
  assert.deepEqual(await coding(unordered, ...analysed), [READY]);
  assert.equal(await coding(unordered, session(next.ids, 'blocked', 2)), null, 'a refused answer is asked for again');
  assert.equal(await coding(...analysed), null);
});

test('the final assessment is made and accepted when the pair of the package is gone', async () => {
  for (const [changed, lost] of [[false, LATE], [true, LATE], [true, ARCHIVED]]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', state: null});
    await stored(db, lost, [ids.reviewer]);
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'});
    const appointed = (await workers(db, ids)).filter(w => !['Developer', 'Reviewer'].includes(w.name));
    assert.equal(appointed.length, changed ? 1 : 0, 'an accepted package ended the pass before anybody was appointed');
    if (!changed) continue;
    const {worker_id: coder, reviewer_id: checker} = await packageRow(db, ids);
    assert.deepEqual([coder, checker], [ids.developer, ids.reviewer], 'an accepted package keeps the workers its evidence names');
    const {id, team} = await child(db, ids, 'assessment', 'Assess the delivered game.');
    assert.deepEqual(team.map(member => member.id), [ids.agents.developer, appointed[0].agent_id]);
    await stored(db, "with work as (update public.mission_assignments set status='completed',result='{}' where mission_id=$1) update public.agent_missions set status='completed' where id=$1", [id]);
    await stored(db, lost, [ids.developer]);
    assert.deepEqual([(await tick(db)).schedule, (await workers(db, ids)).length], [null, 3], 'a finished assessment waits for nobody');
  }
  // The closure: who wrote the assessment, who reviewed it.
  const db = await base(), ids = await seed(db, {shape: 'direct', state: null}), {developer, reviewer} = ids.agents;
  const nodes = {Developer: developer, Reviewer: reviewer};
  for (const [name, tools, parent] of [['Next Developer', ['analysis', 'development'], ids.root], ['Next Reviewer', ['analysis'], ids.root], ['Lead', ['manage', 'analysis', 'development'], ids.root],
    ['Quality Lead', ['manage', 'analysis'], ids.root], ['Analyst', ['analysis'], null], ['Programmer', ['analysis', 'development'], null]]) {
    nodes[name] = await agentLike(db, reviewer, {name});
    await add(db, {...ids, root: parent ?? await scalar(db, "select id from public.project_organization_nodes where project_id=$1 and name='Lead'", [ids.project])}, name, tools, nodes[name], /Lead$/.test(name) ? 'manager' : 'worker');
  }
  const checks = ['requirement:assigned-outcome', 'criterion:1', 'criterion:2', 'overall-objective', 'factual-support', 'prior-findings'].map(id => ({id, passed: true, evidence: 'Seen on the preview'}));
  const close = (writer, checker, ...changes) => trial(db, [[`with mission as (insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,result)
      values(gen_random_uuid(),'Assess','[{}]','completed',60000,now()+interval '1 hour',$1,'assessment','{}','The assessment') returning id),
     active as (update public.work_projects set active_mission_id=(select id from mission) where id=$1),
     bound as (insert into public.benchmark_mission_bindings(mission_id,account_id,baseline_sha,developer_project_id) select id,$1,repeat('a',40),$1 from mission),
     job as (insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,attempts,dependencies,result)
      select id,x.key,x.key,x.agent::uuid,'Do it.','completed',1,x.needs::text[],x.result::jsonb||'{"model":"fixture-model"}' from mission,(values('compose',$2,'{}','{"text":"The assessment"}'),('review',$3,'{compose}',$4)) x(key,agent,needs,result) returning id),
     called as (insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status) select gen_random_uuid(),id,gen_random_uuid(),'openai:fixture-model',10,5,'completed' from job returning id)
    insert into public.benchmark_budget_calls(account_id,request_key,model,reserved_tokens,actual_tokens,state,legacy_mission_call_id,provider_request_id,provider_namespace,provider_usage,pricing_snapshot,provider_receipt_at)
     select $1,id::text,'openai:fixture-model',10,5,'settled',id,'request-'||id,'openai-responses','{}','{}',now() from called`,
  ids.project, nodes[writer], nodes[checker], JSON.stringify({verdict: 'pass', checks})], ...changes],
  () => db.query("update public.work_projects set status='completed',result='The assessment' where id=$1", [ids.project]).then(() => 'closed', e => e.message));
  const refused = 'Actual independent direct-package final assessment required';
  assert.equal(await close('Developer', 'Reviewer'), 'closed');
  for (const pair of [['Developer', 'Next Reviewer'], ['Next Developer', 'Reviewer'], ['Next Developer', 'Next Reviewer']]) {
    assert.equal(await close(...pair), 'closed', pair.join(' and '));
    assert.equal(await close(...pair, ['update public.developer_standing_authorizations set revoked_at=now()']), refused, pair.join(' and ') + ', not covered');
  }
  for (const pair of [['Developer', 'Next Developer'], ['Next Developer', 'Developer'], ['Next Reviewer', 'Reviewer'], ['Developer', 'Analyst'], ['Programmer', 'Analyst'], ['Lead', 'Next Reviewer'],
    ['Next Developer', 'Quality Lead']]) assert.equal(await close(...pair), refused, pair.join(' and '));
});

test('a coding package that waits passes to workers that can do it, with its contracts and its scope', async () => {
  const {db, ids} = await ordered();
  for (const [status, gone, lost] of [['queued', 'developer', LATE], ['queued', 'reviewer', LATE], ['queued', 'developer', ARCHIVED], ['queued', 'reviewer', ARCHIVED],
    ['rejected', 'developer', LATE], ['repair', 'reviewer', ARCHIVED], ['review', 'reviewer', LATE]]) {
    const label = [status, gone, lost === LATE ? 'late' : 'archived'].join(' ');
    await trial(db, [['update public.project_work_packages set status=$2 where project_id=$1', ids.project, status], [lost, ids[gone]]], async () => {
      const before_ = await packageRow(db, ids);
      await tick(db); // whoever is missing is appointed, and has the package before anything starts in this pass
      const saved = await packageRow(db, ids), changes = await events(db, ids.project, 'package_worker_replaced');
      if (status === 'review') { assert.deepEqual([saved, changes.length], [before_, 0], label + ': its evidence names its workers'); return; }
      const {developer_id: developer, reviewer_id: reviewer} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
      assert.deepEqual([saved.worker_id, saved.writer_id, saved.reviewer_id, saved.status], [developer, developer, reviewer, status], label);
      assert.deepEqual([developer === ids.developer, reviewer === ids.reviewer], [gone !== 'developer', gone !== 'reviewer'], label + ': only the lost one is replaced');
      assert.deepEqual([changes.length, changes[0].data.before.developer, changes[0].data.after.reviewer], [1, ids.developer, reviewer], label + ': once');
      const rows = (await db.query(`select c.role,c.worker_id,c.agent_version=a.version as present,c.deadline=k.deadline and (c.contract->>'deadline')::timestamptz=k.deadline as fits,least(n.deadline,d.deadline,p.deadline)>=k.deadline as inside
        from public.project_work_packages k join public.project_worker_contracts c on c.package_id=k.id join public.project_organization_nodes n on n.id=c.worker_id join public.managed_agents a on a.id=n.agent_id
        join public.project_organization_nodes d on d.id=n.parent_id join public.work_projects p on p.id=k.project_id where k.id=$1 order by c.role`, [saved.id])).rows;
      assert.deepEqual(rows, ['compose', 'development', 'review'].map(role => ({role, worker_id: role === 'review' ? reviewer : developer, present: true, fits: true, inside: true})), label);
      assert.deepEqual(await scalar(db, 'select paths from public.project_organization_scope_grants where node_id=$1', [developer]), saved.paths, label);
    });
  }
  // The present workers may have been there before. The package ends with whoever ends first, and a worker keeps the files it had.
  const next = {developer: await add(db, ids, 'Next Developer', ['analysis', 'development'], await agentLike(db, ids.agents.developer, {name: 'Next Developer'})),
    reviewer: await add(db, ids, 'Next Reviewer', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Next Reviewer'}))};
  for (const [version, id] of [[7, next.developer], [8, next.reviewer]]) await stored(db, 'update public.managed_agents set version=$2 where id=(select agent_id from public.project_organization_nodes where id=$1)', [id, version]);
  const had = ["insert into public.project_organization_scope_grants(node_id,parent_id,scope_hash,paths) select $2,$3,approved_hash,'{lib/other/}' from public.work_projects where id=$1", ids.project, next.developer, ids.root];
  for (const [first, table, id] of [['the project', 'work_projects', ids.project], ['the Director', 'project_organization_nodes', ids.root]])
    await trial(db, [had, [LATE, ids.developer], [LATE, ids.reviewer], [`update public.${table} set deadline=now()+interval '2 hours' where id=$1`, id]], async () => {
      await tick(db);
      const saved = await packageRow(db, ids);
      assert.deepEqual([saved.worker_id, saved.reviewer_id, saved.deadline], [next.developer, next.reviewer, await scalar(db, `select deadline from public.${table} where id=$1`, [id])], first + ' ends first');
      assert.deepEqual(await scalar(db, 'select paths from public.project_organization_scope_grants where node_id=$1', [next.developer]), [...saved.paths, 'lib/other/']);
      assert.deepEqual((await db.query('select agent_version::int as v from public.project_worker_contracts where package_id=$1 order by role', [saved.id])).rows.map(r => r.v), [7, 7, 8], 'the contracts name the agents as they are');
    });
  const before_ = await packageRow(db, ids), lead = await add(db, ids, 'Lead', ['manage', 'analysis', 'development'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}), 'manager');
  assert.deepEqual(await trial(db, [['update public.project_work_packages set manager_id=$2 where project_id=$1', ids.project, lead], [LATE, ids.developer]], async () => { await db.query('select public.project_org_package_staff($1)', [ids.project]); return packageRow(db, ids); }),
    before_, 'the package of another manager is not given to the workers of the Director');
  await stored(db, 'delete from public.project_organization_nodes where id=any($1::uuid[])', [[...Object.values(next), lead]]);
  // A mission whose open work waits for the lost worker ends, and the Director judges the attempt. One that needs only the others goes on.
  const {mission} = await returnedReport(db, ids), finished = "select count(*)::int from public.mission_assignments where mission_id=$1 and status='completed'", done = await scalar(db, finished, [mission.id]);
  const after_ = (...changes) => trial(db, changes, async () => {
    await tick(db);
    return {status: await scalar(db, 'select status from public.agent_missions where id=$1', [mission.id]), waiting: await scalar(db, "select count(*)::int from public.mission_assignments where mission_id=$1 and status in ('queued','awaiting_approval')", [mission.id])};
  });
  const corrected = ["update public.mission_assignments set status='completed',result='{\"text\":\"Corrected\"}' where mission_id=$1 and job_key='revision'", mission.id];
  assert.deepEqual(await after_([LATE, ids.developer]), {status: 'blocked', waiting: 0});
  assert.deepEqual(await after_([LATE, ids.reviewer]), {status: 'blocked', waiting: 0});
  assert.deepEqual(await after_(corrected, [LATE, ids.developer]), {status: 'running', waiting: 1});
  assert.deepEqual(await after_(corrected, ["update public.mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '5 minutes',status='running' where mission_id=$1 and job_key='review_again'", mission.id], [LATE, ids.reviewer]),
    {status: 'running', waiting: 0}, 'work that runs is not ended');
  assert.deepEqual(await after_(["update public.mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '5 minutes',status='running' where mission_id=$1 and job_key='revision'", mission.id], [LATE, ids.reviewer]),
    {status: 'running', waiting: 1}, 'nor is a mission whose correction runs');
  await stored(db, LATE, [ids.developer]);
  assert.equal((await tick(db)).schedule?.nodeId, ids.root, 'the Director is asked in the same pass');
  assert.match(await scalar(db, 'select detail from public.agent_missions where id=$1', [mission.id]), /^A worker of this coding package is no longer available\./);
  assert.equal(await scalar(db, finished, [mission.id]), done, 'what was finished stays for its judgement');
});

test('a defect that the final assessment finds is repaired by the workers that are there', async () => {
  for (const [changed, gone, replaced] of [[false, 'reviewer', true], [true, 'reviewer', true], [true, 'reviewer', false], [true, 'developer', false]]) {
    const db = await base(changed), ids = await seed(db, {shape: 'direct', state: 'failed_review'}), label = gone + (replaced ? ' replaced before' : '');
    if (replaced) await add(db, ids, 'Next Reviewer', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Next Reviewer'}));
    await stored(db, LATE, [ids[gone]]);
    const {schedule} = await tick(db);
    if (!changed) { assert.match(schedule.blocked, /^Final package repair unavailable within its bounded authority: the review contract window/); continue; }
    assert.equal(schedule?.nodeId, ids.root, label + ': the Director orders the repair');
    const saved = await packageRow(db, ids), {developer_id: developer, reviewer_id: reviewer} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
    assert.deepEqual([saved.status, saved.worker_id, saved.reviewer_id, (gone === 'developer' ? developer : reviewer) !== ids[gone]], ['rejected', developer, reviewer, true], label);
  }
});

test('the coding runs with active workers and the present version of their agents', async () => {
  const {db, ids} = await ordered();
  // Its lead accepted both workers before the coding started, and their agents were edited.
  await stored(db, "update public.project_organization_nodes set status='accepted',evidence='{}' where parent_id=$1", [ids.root]);
  await stored(db, 'update public.managed_agents set version=version+1 where id=any($1::uuid[])', [[ids.agents.developer, ids.agents.reviewer]]);
  await tick(db);
  assert.deepEqual((await db.query('select status,evidence from public.project_organization_nodes where parent_id=$1', [ids.root])).rows, [1, 2].map(() => ({status: 'active', evidence: null})));
  const back = await events(db, ids.project, 'organization_reporting_line_reactivated');
  assert.deepEqual(back.map(e => [e.data.work[0].reason, e.data.nodes[0].priorStatus, e.data.paidInference]), [1, 2].map(() => ['coding_package', 'accepted', 0]));
  const versions = () => scalar(db, `select bool_and(c.agent_version=a.version) from public.project_worker_contracts c join public.project_organization_nodes n on n.id=c.worker_id join public.managed_agents a on a.id=n.agent_id
    where c.project_id=$1`, [ids.project]);
  assert.equal(await versions(), true);
  await returnedReport(db, ids); // the report is written and reviewed under these contracts
  // Work that has ended keeps the version that did it, and an accepted package keeps its accepted workers.
  const closed = [["update public.project_work_packages set status='accepted' where project_id=$1", ids.project], ["update public.project_organization_nodes set status='accepted' where parent_id=$1", ids.root],
    ['update public.managed_agents set version=version+1 where id=$1', ids.agents.developer]];
  await trial(db, closed, async () => {
    await db.query('select public.project_org_package_staff($1)', [ids.project]);
    assert.equal(await versions(), false);
    assert.equal(await scalar(db, "select count(*)::int from public.project_organization_nodes where parent_id=$1 and status='active'", [ids.root]), 0);
  });
  const follows = (statement, ...args) => trial(db, [['update public.project_worker_contracts set agent_version=0'], ...statement ? [[statement, ...args]] : []], async () => {
    await db.query('select public.project_org_package_staff($1)', [ids.project]);
    return scalar(db, "select agent_version>0 from public.project_worker_contracts where role='review' and scope_hash is not null");
  });
  const phase = status => [`with work as (update public.mission_assignments set status=$2 where id=(select id from public.mission_assignments where mission_id=(select active_mission_id from public.work_projects where id=$1) limit 1) returning id)
    update public.project_worker_contracts set package_id=null,target_assignment=(select id from work) where role='review'`, ids.project, status];
  const order_ = status => [`with work as (insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,status) values($1,$2,gen_random_uuid(),'analysis','Analyse it',$3) returning id)
    update public.project_worker_contracts set package_id=null,work_id=(select id from work) where role='review'`, ids.project, ids.reviewer, status];
  for (const [label, expected, ...change] of [['the package', true], ['a phase', true, ...phase('queued')], ['a finished phase', false, ...phase('completed')], ['an order', true, ...order_('queued')],
    ['a finished order', false, ...order_('completed')], ['another project', false, "update public.project_worker_contracts set project_id=gen_random_uuid() where role='review'"]])
    assert.equal(await follows(...change), expected, label);
  // Outside the coding phase an accepted worker stays accepted until it gets work.
  await trial(db, [["update public.work_projects set phase='specification' where id=$1", ids.project], ["update public.project_organization_nodes set status='accepted' where parent_id=$1", ids.root]], async () => {
    await db.query('select public.project_org_package_staff($1)', [ids.project]);
    assert.equal(await scalar(db, "select count(*)::int from public.project_organization_nodes where parent_id=$1 and status='active'", [ids.root]), 0);
  });
});

test('an appointment or a contract of the application answers nothing else that its manager was to be asked', async () => {
  const {db, ids} = await created();
  await tick(db);
  const {developer_id: developer, reviewer_id: reviewer} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  const flag = ['update public.project_organization_nodes set decision_needed=true where id=$1', ids.root], missing = [LATE, reviewer], heard = session(ids, 'completed', -20);
  // What the application decided, and whether the Director is still to be asked.
  const decisions = () => events(db, ids.project, 'application_decision');
  const asked = async (...changes) => {
    const {length: earlier} = await decisions();
    return trial(db, changes, async () => {
      await tick(db);
      return [(await decisions()).slice(earlier).map(d => d.data.actions.join()).sort().join(' and '), (await node(db, ids.root)).decision_needed];
    });
  };
  assert.deepEqual(await asked(heard, missing), ['appoint,ready', false]);
  assert.deepEqual(await asked(heard, missing, flag), ['appoint,ready', false], 'nothing came up since its last answer');
  assert.deepEqual(await asked(heard, missing, flag, analysis(ids, developer, -10)), ['appoint,ready', true], 'the result of its own analysis');
  assert.deepEqual(await asked(heard, missing, flag, analysis(ids, developer, -30)), ['appoint,ready', false], 'it had that result before it');
  assert.deepEqual(await asked(heard, missing, flag, analysis(ids, developer, -10, null, 'running')), ['appoint,ready', false], 'an analysis that still runs has no result');
  assert.deepEqual(await asked(heard, missing, flag, analysis(ids, developer, -10), session(ids, 'completed', -5, {by: {decidedBy: 'application'}})), ['appoint,ready', true], 'the application decided since, not the manager');
  assert.deepEqual(await asked(heard, missing, flag, question(ids, 'scope', -10)), ['appoint,ready', false], 'its own question is answered for it');
  const helper = await add(db, ids, 'Analyst', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Analyst'}));
  const reported = at => [`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status,created_at) values($1,$2,$3,'scope','What is meant?','open',now()+$4*interval '1 second')`, ids.project, helper, ids.root, at];
  assert.deepEqual(await asked(heard, missing, flag, reported(-10)), ['appoint,ready', true], 'a question of one of its workers');
  assert.deepEqual(await asked(heard, missing, flag, reported(-30)), ['appoint,ready', false], 'it had that question before it');
  assert.deepEqual(await asked(heard, missing, reported(-10)), ['appoint,ready', false], 'a manager that was not to be asked is not asked');
  await child(db, ids, 'research', 'Research the change.');
  assert.deepEqual(await asked(heard, flag, reported(-10)), ['authorize_assignment', true]);
  assert.deepEqual(await asked(heard, flag), ['authorize_assignment', false]);
});

test('the scheduler serves the highest manager first, none whose time is over, and ends the order of a worker that is gone', async () => {
  const {db, ids} = await created();
  await tick(db);
  const {developer_id: developer} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  const lead = await add(db, ids, 'Lead', ['manage', 'analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Lead'}), 'manager');
  const analyst = await add(db, {...ids, root: lead}, 'Analyst', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Analyst'}));
  const flags = ['update public.project_organization_nodes set decision_needed=true where id=any($1::uuid[])', [ids.root, lead]];
  const both = [analysis(ids, developer, -20), analysis(ids, analyst, -20), session(ids, 'completed', -10), session(ids, 'completed', -10, {manager: lead}), flags];
  const given = () => trial(db, [...both, ["create sequence fixture_order; alter table public.project_events add column place bigint default nextval('fixture_order')"]], async () => {
    const pass = await tick(db);
    return [pass.action, (await db.query("select data->>'managerId' as manager from public.project_events where project_id=$1 and event='application_decision' order by place desc limit 2", [ids.project])).rows.map(r => r.manager).reverse()];
  });
  assert.deepEqual(await given(), ['lifecycle', [ids.root, lead]]);
  const word = (...changes) => trial(db, [...both, ...changes], async () => { await tick(db); return (await events(db, ids.project)).filter(e => /^application_decision/.test(e.event) && e.data.managerId === lead).length; });
  assert.equal(await word(), 1);
  assert.equal(await word([LATE, lead]), 0, 'a lead whose time is over decides nothing');
  // An order that waits for the analyst. For a covered project it ends, and its lead is asked anew.
  await stored(db, "insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction) values($1,$2,gen_random_uuid(),'analysis','Analyse the request')", [ids.project, analyst]);
  const stopped = ["update public.project_organization_nodes set status='blocked' where id=$1", analyst];
  const after_ = (...changes) => trial(db, changes, async () => { await tick(db); return scalar(db, 'select status from public.project_organization_work where project_id=$1', [ids.project]); });
  for (const gone of [[LATE, analyst], [ARCHIVED, analyst], stopped]) {
    assert.equal(await after_(gone), 'blocked');
    for (const [label, change] of uncovered(ids).slice(0, 2)) assert.equal(await after_(gone, change), 'queued', label);
  }
});

test('the owner can resume a project that is blocked while its coding mission is active', async () => {
  for (const [changed, covered] of [[false, true], [true, true], [true, false]]) {
    const {db, ids} = await ordered({changed, covered}), mission = await child(db, ids, 'development', 'Build the approved milestone.');
    // No earlier recovery left anything behind here. The test base holds no such function, or one that only says so.
    await db.query(`create function public.project_org_retained_native_resource_proposal(uuid,uuid,uuid default null,uuid default null) returns jsonb language sql as 'select null::jsonb';
      create function public.project_org_retained_transport_failure(jsonb) returns boolean language sql as 'select false';
      create function public.project_org_retained_transport_watchdog_receipt(uuid) returns uuid language sql as 'select null::uuid';
      do $$ declare f regprocedure; begin
       for f in select oid from pg_proc where prosrc like '%Outside this fixture%' and prorettype<>'void'::regtype and prorettype<>'trigger'::regtype loop
        execute regexp_replace(pg_get_functiondef(f),'raise exception ''Outside this fixture: [a-z_]+''','return null');
       end loop; end $$`);
    assert.ok(await scalar(db, 'select count(*)::int from public.mission_assignments where mission_id=$1', [mission.id]) > 1, 'a coding mission has several assignments');
    await stored(db, "update public.work_projects set status='blocked',detail='The next decision waits for a change or your resume.' where id=$1", [ids.project]);
    const {actor_id: actor, chat_id: chat} = await project(db, ids.project);
    const answer = await db.query("select public.control_work_project($1,$2,$3,'resume',null,null,null)", [ids.project, actor, chat]).then(() => 'running', e => e.message);
    assert.equal(answer, changed ? 'running' : 'more than one row returned by a subquery used as an expression');
    assert.equal((await project(db, ids.project)).status, changed ? 'running' : 'blocked');
  }
});

test('a phase whose worker runs out of time starts again with the present workers', async () => {
  const {db, ids} = await created();
  await tick(db);
  const {developer_id: developer, reviewer_id: reviewer} = await one(db, 'select * from public.project_org_staff($1)', [ids.project]);
  const first = await child(db, ids, 'research', 'Research the change.');
  const helper = await add(db, ids, 'Analyst', ['analysis'], await agentLike(db, ids.agents.reviewer, {name: 'Analyst'}));
  const state = async () => { const {active_mission_id: active} = await project(db, ids.project); return {active, status: await scalar(db, 'select status from public.agent_missions where id=$1', [first.id]), open: await scalar(db, "select count(*)::int from public.mission_assignments where mission_id=$1 and status in ('queued','awaiting_approval')", [first.id])}; };
  const goesOn = async (label, ...changes) => trial(db, changes, async () => { await tick(db).catch(() => {}); assert.equal((await state()).status, 'running', label); });
  await goesOn('nobody is lost');
  await goesOn('the lost worker is none of its team', [LATE, helper]);
  await goesOn('some of its work runs', [LATE, reviewer], ["update public.mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where mission_id=$1", first.id],
    ["insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload) select mission_id,'next','work',agent_id,'Go on.',array[job_key],'{}' from public.mission_assignments where mission_id=$1", first.id]);
  for (const [label, change] of uncovered(ids).slice(0, 2)) await goesOn(label, [LATE, reviewer], change);
  await goesOn('its work is done', [LATE, reviewer], ["update public.mission_assignments set status='completed' where mission_id=$1", first.id]);
  assert.equal(await trial(db, [[LATE, reviewer]], () => scalar(db, 'select public.project_org_phase_restart($1,gen_random_uuid())', [ids.project])), false, 'only the pass that holds the project ends it');
  // An archived agent finishes the mission it is in. Its place is filled between the missions, by a Director that is there.
  const ended = ["update public.agent_missions set status='completed' where id=$1", first.id], due = (...changes) => trial(db, [[ARCHIVED, reviewer], ...changes], () => scalar(db, 'select public.project_org_opening_due($1)', [ids.project]));
  assert.deepEqual([await due(), await due(ended), await due(ended, [LATE, ids.root])], [false, true, false]);
  // Its first assignment is the developer's: the plan it makes would give work to the lost researcher.
  for (const [lost, change] of [[developer, LATE], [reviewer, "update public.project_organization_nodes set status='blocked' where id=$1"], [reviewer, LATE]]) await trial(db, [[change, lost]], async () => {
    assert.deepEqual((await tick(db)).schedule, {waiting: true, detail: 'The time of a worker is over. This phase goes on with the present workers.'});
    assert.deepEqual(await state(), {active: null, status: 'blocked', open: 0});
    assert.deepEqual(await scalar(db, 'select outcome from public.project_runs where mission_id=$1', [first.id]), {superseded: true, reason: 'worker_unavailable'});
    assert.deepEqual((await events(db, ids.project, 'phase_started_again')).map(e => [e.data.kind, e.data.missionId]), [['research', first.id]]);
    assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the missing worker is appointed and nobody is asked');
    const team = (await child(db, ids, 'research', 'Research the change.')).team.map(member => member.id), {agent_id: gone} = await node(db, lost);
    assert.deepEqual([team.length >= 2, team.includes(gone)], [true, false]);
    assert.equal((await tick(db)).action, 'lifecycle');
  });
  // The next version of a plan has its own rule: it goes on from the saved drafts of the ended mission.
  await trial(db, [["update public.agent_missions set project_kind='specification' where id=$1", first.id], ["update public.work_projects set phase='specification' where id=$1", ids.project], ["update public.project_runs set kind='specification' where mission_id=$1", first.id], [LATE, reviewer]], async () => {
    assert.equal((await tick(db)).schedule.waiting, true);
    assert.deepEqual(await state(), {active: first.id, status: 'blocked', open: 0});
    await tick(db);
    const {superseded, reason} = await scalar(db, 'select outcome from public.project_runs where mission_id=$1', [first.id]);
    assert.deepEqual([superseded, reason, (await state()).active], [true, 'plan_interrupted', null]);
  });
});
