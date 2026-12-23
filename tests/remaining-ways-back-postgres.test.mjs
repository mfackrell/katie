import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {tick, project, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {definition} from './helpers/migration-source.mjs';
import {file, startWaysBack, put, apart, uuid, functions, rules, records} from './helpers/ways-back-lifecycle.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// What an owner writes while their project is being built, what of the work belongs to no phase any more, the first review
// of a later version, and the model that is asked after what did not bring the project further. The migration runs exactly as written over the release's own definitions and the ways back
// of every stop, through the calls of the service. Synthetic projects only; no real identifiers.
const sql = file('_remaining_ways_back.sql');
const CREATED = {project_last_step: 'uuid', project_model_turn: 'uuid', project_saved_words: 'uuid', project_take_saved_words: '', project_version_under_way: 'uuid'};
const PATCHED = ['claim_work_project', 'control_work_project', 'project_org_review_token_plan', 'project_org_schedule_hierarchy', 'project_standing_resume'];
const WAITS = 'Your words are saved. The version that is being built is finished first, so that nothing of it is lost. Then the plan is revised with your words.';
const REVISED = 'Your words are saved. The plan is revised with them, and then the work goes on. Everything that is finished is kept.';
const STAYS = ' The project stays paused until you say "resume".';
const CONTINUES = 'The work on this project continues. Everything that is finished is kept.';

let ways;
before(async () => {
  // Changed words need the authority of the organization for the changed objective.
  const authority = definition(file('_standing_project_authorization.sql'), 'project_org_reauthorize_objective');
  ways = await startWaysBack([authority, file('_every_stop_way_back.sql'), file('_release_way_back.sql')], [sql]);
}, {timeout: 600000});
after(async () => { await ways?.stop(); });

const set = (db, ids, columns) => put(db, `update public.work_projects set ${columns} where id=$1`, [ids.project]);
const says = (db, ids, word, text = word, hash = null) => scalar(db, 'select public.control_work_project($1,$2,$3,$4,$5,$6)', [ids.project, ids.actor, ids.chat, word, text, hash]);
const refuses = (db, call, message) => apart(db, () => assert.rejects(call(), message));
const underWay = (db, ids) => scalar(db, 'select public.project_version_under_way($1)', [ids.project]);
const texts = async (db, ids) => (await db.query('select text from public.fixture_published where project_id=$1 order by at', [ids.project])).rows.map(r => r.text);
const told = async (db, ids, event) => (await events(db, ids.project, event)).map(e => e.data);
const mission = async (db, id) => (await one(db, 'select status from public.agent_missions where id=$1', [id])).status;
const jobs = async (db, id) => (await db.query('select status from public.mission_assignments where mission_id=$1 order by job_key', [id])).rows.map(r => r.status);
const outcome = async (db, id) => (await one(db, 'select outcome from public.project_runs where mission_id=$1', [id])).outcome;
// One step of the project worker: the scheduler leaves the project to it, and it records what it has.
async function workerStep(db, ids, action, data) {
  const claim = await scalar(db, 'select public.claim_work_project()');
  assert.equal(claim.id, ids.project);
  assert.equal(await scalar(db, 'select public.project_org_schedule($1,$2)', [claim.id, claim.lease]), null, action);
  assert.equal(await scalar(db, 'select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, action, JSON.stringify(data)]), true, action);
  return project(db, ids.project);
}
// The manager of the reviewer decides now, about the given mission.
async function askedLead(db, ids, about) {
  const session = await opened(db, ids, 'management', {jobs: ['running']}), lease = await uuid(db);
  await put(db, "update public.agent_missions set project_evidence=jsonb_build_object('previousMissionId',$2::text) where id=$1", [session, about]);
  await put(db, `update public.mission_assignments j set agent_id=n.agent_id,payload=jsonb_build_object('organizationNodeId',n.id),lease=$3,lease_until=now()+interval '5 minutes'
    from public.project_organization_nodes w join public.project_organization_nodes n on n.id=w.parent_id where j.mission_id=$1 and w.id=$2`, [session, ids.reviewer, lease]);
  return {session, lease, job: (await one(db, 'select id from public.mission_assignments where mission_id=$1', [session])).id};
}
// The version is still being built: its package is accepted later in the case, with the evidence that it has here.
async function building(db, ids) {
  await set(db, ids, `phase='development',milestone_index=0,verified_sha=null,preview=null,active_mission_id='${ids.developmentMission}'`);
  await put(db, `update public.agent_tasks set external=external||'{"attempted":true}' where id=$1`, [ids.developmentJob]);
  const row = await one(db, 'select status,evidence from public.project_work_packages where id=$1', [ids.package]);
  await put(db, "update public.project_work_packages set status='running',evidence=null where id=$1", [ids.package]);
  return () => put(db, 'update public.project_work_packages set status=$2,evidence=$3 where id=$1', [ids.package, row.status, JSON.stringify(row.evidence)]);
}
// A mission of one phase with a finished and a waiting step, as the service records it.
async function opened(db, ids, kind, {status = 'running', jobs: made = ['completed', 'queued'], outcome: result = null} = {}) {
  const id = await uuid(db);
  await put(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence) select $1,'Do it.',team,$2,60000,now()+interval '1 day',$3,$4,'{}' from public.agent_missions where id=$5`, [id, status, ids.project, kind, ids.plan]);
  for (const [i, state] of made.entries()) await put(db, "insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status) values(gen_random_uuid(),$1,$2,'work',$3,'Do it.',$4)", [id, 'step' + i, ids.agents.developer, state]);
  if (kind !== 'management') await put(db, "insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome) values($1,$2,$3,(select max(ordinal)+1 from public.project_runs where project_id=$1),0,'{}',$4)", [ids.project, id, kind, result && JSON.stringify(result)]);
  return id;
}

test('the migration adds five functions, changes five, touches no record, runs twice and leaves anything unexpected alone', async () => {
  const {db} = await ways.planned({template: 'was'}), before = {functions: await functions(db), rules: await rules(db)}, kept = await records(db);
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  assert.match(sql, /^begin;/); assert.match(sql, /^commit;\s*$/m);
  await db.query(sql);
  const now = {functions: await functions(db), rules: await rules(db)}, names = keys => keys.map(key => now.functions[key][0]).sort();
  assert.deepEqual(names(Object.keys(now.functions).filter(key => !before.functions[key])), Object.keys(CREATED));
  assert.deepEqual(names(Object.keys(now.functions).filter(key => before.functions[key] && before.functions[key][1] !== now.functions[key][1])), PATCHED);
  for (const key of Object.keys(before.functions)) assert.deepEqual(now.functions[key].slice(2), before.functions[key].slice(2), key + ' keeps its privileges and settings');
  for (const [name, args] of Object.entries(CREATED)) {
    const [, , definer, settings] = now.functions[Object.keys(now.functions).find(key => key.startsWith(name + '('))];
    assert.deepEqual([definer, settings], [true, ['search_path=public, pg_temp']], name);
    for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]])
      assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3) p', [role, `public.${name}(${args})`, 'execute']), allowed, name + ' ' + role);
  }
  assert.deepEqual([now.rules, await records(db)], [before.rules, kept]);
  await db.query(sql);
  assert.deepEqual({functions: await functions(db), rules: await rules(db)}, now, 'a second run changes nothing');

  const other = (await ways.copy('was')).db, untouched = await functions(other);
  const refused = async message => { const found = await functions(other); await assert.rejects(other.query(sql), message); await other.query('rollback'); assert.deepEqual(await functions(other), found); };
  await other.query('alter function public.project_held(uuid) rename to elsewhere');
  await refused(/The recorded ways back of a stopped project are required first/);
  await other.query('alter function public.elsewhere(uuid) rename to project_held');
  const statement = ' select candidate.* into p from work_projects candidate\n', body = await scalar(other, "select pg_get_functiondef('public.claim_work_project()'::regprocedure) d");
  assert.equal(body.split(statement).length, 2);
  for (const [times, changed] of [[0, body.replace(statement, () => statement.replace('candidate.*', 'candidate .*'))], [2, body.replace(statement, () => `/*${statement}*/` + statement)]]) {
    await other.query(changed);
    await refused(new RegExp(`Unexpected definition of claim_work_project\\(\\): the statement to change occurs ${times} times`));
  }
  await other.query(body);
  assert.deepEqual(await functions(other), untouched);
});

test('what an owner writes while a version is being built waits for the end of that version, and nothing of it is lost', async () => {
  const {db, ids} = await ways.planned({phase: 'assessment'}), accept = await building(db, ids);
  for (const status of ['running', 'blocked', 'paused']) await apart(db, async () => {
    await set(db, ids, `status='${status}'`);
    const rest = async () => { const {project_events: a, fixture_published: b, ...others} = await records(db); return others; };
    const before = await rest(), text = WAITS + (status === 'paused' ? STAYS : ''), answer = await says(db, ids, 'amend', 'Make the board blue.');
    assert.deepEqual([answer.id, answer.status, answer.phase, answer.detail], [ids.project, status, 'development', text]);
    assert.deepEqual(await rest(), before, 'the project, its missions, its coding run and its package stay as they are');
    assert.deepEqual([await told(db, ids, 'amend_saved'), await texts(db, ids)], [[{text: 'Make the board blue.', previous_status: status}], [text]]);
  });

  for (const words of ['Make the board blue.', 'And the pieces round.']) await says(db, ids, 'amend', words);
  const saved = (await db.query("select id from public.project_events where project_id=$1 and event='amend_saved'", [ids.project])).rows.map(r => r.id).sort();
  let p;
  await apart(db, async () => {
    await tick(db);
    p = await project(db, ids.project);
    assert.deepEqual([p.phase, p.approved_hash, p.clarifications, await told(db, ids, 'amend_taken')], ['development', ids.scope, '', []], 'nobody takes them up before');
  });

  // The version is accepted, or its plan goes back: they are taken up in their order, and only once.
  for (const [end, base, make] of [['accepted', ids.head, async () => { await accept(); await workerStep(db, ids, 'advance', {head: ids.head, taskId: ids.developmentJob}); }],
    ['returned', null, async () => assert.equal(await scalar(db, "select public.project_org_return_plan($1,'fixture','[\"The board is too wide.\"]')", [ids.project]), true)]]) await apart(db, async () => {
    await make();
    assert.equal((await project(db, ids.project)).clarifications, '', end);
    const claim = await scalar(db, 'select public.claim_work_project()');
    p = await project(db, ids.project);
    assert.deepEqual([claim.id, p.status, p.phase, p.clarifications, p.approved_hash, p.spec, p.active_mission_id, p.verified_sha, p.detail],
      [ids.project, 'running', 'research', '\nUSER AMENDMENT: Make the board blue.\nUSER AMENDMENT: And the pieces round.', null, null, null, base, REVISED], end);
    assert.deepEqual((await told(db, ids, 'amend_taken')).map(e => e.saved).sort(), saved, end);
    if (end === 'accepted') assert.equal((await one(db, 'select status from public.project_work_packages where id=$1', [ids.package])).status, 'accepted');
    await db.query('update public.work_projects set lease=null,lease_until=null where id=$1', [ids.project]);
    await tick(db);
    assert.equal((await project(db, ids.project)).clarifications, p.clarifications, end);
    assert.equal((await told(db, ids, 'amend_taken')).length, 2);
  });
});

test('their words wait only for a version whose coding has begun and goes on by itself', async () => {
  const {db, ids} = await ways.planned();
  const after = (...changes) => apart(db, async () => { for (const change of changes) typeof change === 'string' ? await put(db, change) : await change(); return underWay(db, ids); });
  const external = value => `update public.agent_tasks set external='${value}'`;
  assert.equal(await after(), true);
  for (const [value, answer] of [['{}', false], ['{"attempted":true}', true], ['{"issueNumber":7}', true]]) assert.equal(await after(external(value)), answer, value);
  for (const [status, answer] of [['running', true], ['blocked', true], ['paused', true], ['stopped', false], ['completed', false], ['awaiting_input', false], ['awaiting_approval', false]])
    assert.equal(await after(() => set(db, ids, `status='${status}'`)), answer, status);
  for (const phase of ['research', 'specification', 'delivery', 'browser_check', 'assessment']) assert.equal(await after(() => set(db, ids, `phase='${phase}'`)), false, phase);
  assert.equal(await after(() => set(db, ids, 'milestone_index=1')), false, 'the next milestone has no coding yet');
  assert.equal(await after("update public.project_work_packages set scope_hash=repeat('0',64)"), false, 'a package of an earlier version');
  assert.equal(await after('delete from public.project_work_package_attempts'), false, 'no attempt');
  assert.equal(await after("update public.agent_tasks set kind='general'"), false);
  assert.equal(await after(() => set(db, ids, 'organization_version=0,max_missions=16')), false, 'not covered');
  // They stopped the coding themselves, so nothing is finished first.
  await apart(db, async () => {
    await scalar(db, "select public.control_mission($1,'stop')", [ids.developmentMission]);
    assert.equal(await underWay(db, ids), false);
    await says(db, ids, 'amend', 'Make the board blue.');
    const p = await project(db, ids.project);
    assert.deepEqual([p.phase, p.status, p.clarifications, p.detail, await outcome(db, ids.developmentMission)],
      ['research', 'running', '\nUSER AMENDMENT: Make the board blue.', REVISED, {superseded: true, reason: 'Explicit user clarification requires revised scope approval'}]);
  });
});

test('in every other phase their words are taken up at once, and everything that was made for the old ones is over', async () => {
  const {db, ids} = await ways.planned({phase: 'assessment'});
  const over = {superseded: true, reason: 'Explicit user clarification requires revised scope approval'};
  for (const phase of ['research', 'specification', 'development', 'delivery', 'browser_check', 'assessment']) for (const status of ['running', 'blocked', 'paused', 'awaiting_input', 'awaiting_approval']) await apart(db, async () => {
    // The mission of the phase is open while a session of a manager decides about it.
    const kind = ['delivery', 'browser_check'].includes(phase) ? 'development' : phase, open = await opened(db, ids, kind), waiting = await opened(db, ids, 'development', {status: 'blocked', jobs: ['failed', 'awaiting_approval'], outcome: {blocked: true}});
    const session = await opened(db, ids, 'management', {jobs: ['queued']});
    await set(db, ids, `phase='${phase}',status='${status}',active_mission_id='${session}',cycles=5,failures=2,milestone_index=1,progress_signature='x',progress_since=now(),impediment='{"kind":"blocked"}',lease=gen_random_uuid(),lease_until=now()+interval '1 minute'`);
    const built = await outcome(db, ids.developmentMission), text = REVISED + (status === 'paused' ? STAYS : ''), where = `${phase} ${status}`;
    const answer = await says(db, ids, 'amend', 'Make the board blue.');
    const p = await project(db, ids.project);
    assert.deepEqual([p.status, p.phase, p.clarifications, p.detail, p.spec, p.approved_hash, p.approval_hash, p.active_mission_id, p.milestone_index, p.cycles, p.failures, p.lease, p.lease_until, p.progress_signature, p.progress_since, p.impediment, p.verified_sha],
      [status === 'paused' ? 'paused' : 'running', 'research', '\nUSER AMENDMENT: Make the board blue.', text, null, null, null, null, 0, 0, 0, null, null, null, null, null, ids.head], where);
    assert.deepEqual([answer.detail, await texts(db, ids), await told(db, ids, 'amend')], [text, [text], [{text: 'Make the board blue.', approval_hash: null, previous_status: status}]], where);
    assert.deepEqual([await mission(db, open), await jobs(db, open), await outcome(db, open)], ['stopped', ['completed', 'stopped'], over], where);
    assert.deepEqual([await mission(db, waiting), await jobs(db, waiting), await outcome(db, waiting)], ['blocked', ['failed', 'stopped'], {blocked: true, ...over}], where);
    assert.deepEqual([await mission(db, session), await jobs(db, session)], ['stopped', ['stopped']], where);
    // What was built and accepted before stays as it is: the next version starts from it.
    assert.deepEqual([await outcome(db, ids.developmentMission), await mission(db, ids.developmentMission), await mission(db, ids.plan)], [built, 'completed', 'completed'], where);
    if (status === 'running') {
      const next = await workerStep(db, ids, 'child', {kind: 'research', objective: 'Research the revised outcome.', evidence: {}});
      assert.deepEqual([next.phase, (await one(db, 'select project_kind,status from public.agent_missions where id=$1', [next.active_mission_id])).project_kind], ['research', 'research'], where);
    }
  });
  for (const status of ['completed', 'stopped']) await apart(db, async () => { await set(db, ids, `status='${status}'`); await assert.rejects(says(db, ids, 'amend', 'Make the board blue.'), /./); });
});

test('their words have the room that a project has for them, whatever of them already waits', async () => {
  const {db, ids} = await ways.planned(), room = /Clarification exceeds project context limit/;
  await set(db, ids, "clarifications=repeat('a',3000)");
  for (const text of ['', '   ', 'b'.repeat(4001)]) await refuses(db, () => says(db, ids, 'amend', text), room);
  await says(db, ids, 'amend', 'b'.repeat(4000));
  await refuses(db, () => says(db, ids, 'amend', 'c'.repeat(1001)), room);
  await says(db, ids, 'amend', 'c'.repeat(1000));
  assert.deepEqual((await told(db, ids, 'amend_saved')).map(e => e.text.length), [4000, 1000]);
  await set(db, ids, "phase='delivery'");
  await refuses(db, () => says(db, ids, 'amend', 'd'), room);
});

test('words that cannot be taken up now wait on, and keep no project from going on', async () => {
  const {db, ids} = await ways.planned(), {ids: other} = await ways.planned({inside: db});
  for (const each of [ids, other]) { await says(db, each, 'amend', 'Make the board blue.'); await set(db, each, "phase='delivery',active_mission_id=null"); }
  // The first has no room for them any more.
  await set(db, ids, "clarifications=repeat('a',7990)");
  const before = await project(db, ids.project), warned = [];
  db.on('notice', notice => warned.push(notice.message));
  assert.equal(await scalar(db, 'select public.project_take_saved_words()'), 1);
  const {updated_at: a, ...now} = await project(db, ids.project), {updated_at: b, ...then} = before;
  assert.deepEqual([now, await told(db, ids, 'amend_taken'), (await project(db, other.project)).phase], [then, [], 'research']);
  assert.ok(warned.some(text => text.includes(ids.project) && /Clarification exceeds project context limit/.test(text)), JSON.stringify(warned));
  await set(db, ids, "clarifications=''");
  assert.equal(await scalar(db, 'select public.project_take_saved_words()'), 1);
  assert.equal((await project(db, ids.project)).clarifications, '\nUSER AMENDMENT: Make the board blue.');
});

test('their stop and their pause hold until they say resume, and then the work goes on where it stood', async () => {
  const {db, ids} = await ways.planned();
  for (const [phase, active] of [['research', null], ['development', ids.developmentMission], ['delivery', null], ['assessment', null]]) for (const [word, status] of [['stop', 'stopped'], ['pause', 'paused']]) await apart(db, async () => {
    await set(db, ids, `phase='${phase}',active_mission_id=${active ? `'${active}'` : 'null'}`);
    const words = `The work on this project is ${status}. Everything that is finished is kept. Say "resume" to go on.`;
    if (phase === 'development') await says(db, ids, 'amend', 'Make the board blue.');
    assert.equal((await says(db, ids, word)).detail, words);
    assert.equal((await project(db, ids.project)).status, status);
    if (phase === 'development') await set(db, ids, "phase='delivery'");
    await tick(db);
    assert.deepEqual([(await project(db, ids.project)).status, await told(db, ids, 'amend_taken')], [status, []], 'nothing goes on by itself');
    if (phase === 'development') await set(db, ids, "phase='development'");
    await says(db, ids, 'resume', 'Please go on.');
    const p = await project(db, ids.project);
    assert.deepEqual([p.status, p.phase, p.detail, p.approved_hash, p.active_mission_id, p.clarifications], ['running', phase, CONTINUES, ids.scope, active, ''], `${phase} ${word}`);
    assert.equal((await texts(db, ids)).at(-1), CONTINUES);
    assert.equal((await scalar(db, 'select public.claim_work_project()')).id, ids.project);
  });
  // In the plan phase as well. The time of the project itself does not come back.
  await apart(db, async () => {
    await set(db, ids, "phase='specification',approved_hash=null,approval_hash=null,active_mission_id=null");
    await says(db, ids, 'stop'); await says(db, ids, 'resume');
    const p = await project(db, ids.project);
    assert.deepEqual([p.status, p.phase, p.detail], ['running', 'specification', CONTINUES]);
  });
  await apart(db, async () => { await says(db, ids, 'stop'); await set(db, ids, "deadline=now()-interval '1 minute'"); await assert.rejects(says(db, ids, 'resume'), /./); });
});

test('what of a mission still waits is stopped once no phase can place it, and the active mission never', async () => {
  const {db, ids} = await ways.planned({phase: 'assessment'});
  // The product of this version is not accepted yet, so its managers are asked in every phase.
  await put(db, "update public.project_work_packages set status='running',evidence=null where id=$1", [ids.package]);
  const waits = (kind, phase, {active = false, session = false} = {}) => apart(db, async () => {
    const id = await opened(db, ids, kind, {jobs: ['queued', 'awaiting_approval', 'completed']});
    let current = active ? `'${id}'` : 'null';
    if (session) { const lead = await opened(db, ids, 'management', {jobs: ['queued']}); await put(db, "update public.agent_missions set project_evidence=jsonb_build_object('previousMissionId',$2::text) where id=$1", [lead, id]); current = `'${lead}'`; }
    await set(db, ids, `phase='${phase}',active_mission_id=${current}${['research', 'specification'].includes(phase) ? ',approved_hash=null' : ''}`);
    await tick(db);
    return (await jobs(db, id)).join(' ');
  });
  const over = 'stopped stopped completed', stays = 'queued awaiting_approval completed', kinds = ['research', 'specification', 'development', 'assessment', 'organization_work'];
  for (const phase of ['research', 'specification', 'development', 'delivery', 'browser_check', 'assessment']) for (const kind of kinds)
    assert.equal(await waits(kind, phase), kind === phase && !['research', 'specification'].includes(phase) ? stays : over, `${kind} in ${phase}`);
  for (const kind of kinds) {
    assert.equal(await waits(kind, 'development', {active: true}), stays, kind + ', the active mission');
    assert.equal(await waits(kind, 'development', {session: true}), stays, kind + ', the mission that a manager decides about');
  }
  assert.equal(await waits('management', 'development'), stays, 'a session is placed in every phase');
});

test('the first review of a later version is commissioned like that of the first one', async () => {
  for (const [template, covered, expected] of [['now', true, {commands: [], availableTokens: 24000, metered: true}], ['was', true, null], ['now', false, null]]) {
    const {db, ids} = await ways.planned({template, covered, phase: 'assessment'}), text = 'The next version of the plan.';
    const made = await put(db, "select public.fixture_lifecycle_mission($1,'queued',false) l", [ids]).then(r => r.rows[0].l);
    await set(db, ids, "phase='specification',approved_hash=null");
    await put(db, `update public.agent_missions set project_kind='specification',project_evidence='{"projectProfile":"game","specificationBudget":{"version":1}}' where id=$1`, [made.mission]);
    await put(db, `update public.mission_assignments set result=jsonb_build_object('text',$2::text,'specificationNormalization',jsonb_build_object(
      'operation','canonical-validation-and-contract-expansion','expandedHash',encode(sha256(convert_to($2,'UTF8')),'hex'),'independentReviewRequired',true)) where id=$1`, [made.compose, text]);
    await put(db, `insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint) select $1,c.id,public.project_smart_fingerprint(j)
      from public.project_worker_contracts c,public.mission_assignments j where c.package_id=$2 and c.role='development' and j.id=$1`, [made.compose, ids.package]);
    // The reviewer's manager is asked about it.
    const {session, lease} = await askedLead(db, ids, made.mission);
    await set(db, ids, `active_mission_id='${session}'`);
    const plan = async () => scalar(db, 'select public.project_org_review_token_plan(j.id,$2,$3,20000) p from public.mission_assignments j where j.mission_id=$1', [session, lease, ids.reviewer]);
    assert.equal(await scalar(db, 'select count(*)::integer n from public.benchmark_budget_accounts where developer_project_id=$1', [ids.project]), 1, 'its first version was coded');
    assert.deepEqual(await plan(), expected, template + ' ' + covered);
    await put(db, 'delete from public.benchmark_budget_accounts');
    assert.ok(await plan(), 'nothing else stands in the way');
  }
});

test('a lead is told exactly what may stand beside a decision about a package', async () => {
  const {MANAGEMENT_INSTRUCTION} = modules()('@/lib/projects/organization'), {db, ids} = await ways.planned({phase: 'development'}), {session, lease, job} = await askedLead(db, ids, ids.developmentMission);
  await set(db, ids, `active_mission_id='${session}'`);
  const actions = [...MANAGEMENT_INSTRUCTION.matchAll(/^(\w+): \{action:"\1"/gm)].map(found => found[1]), [, first, last] = /^(.+) and (\w+) are decided alone: only ready may stand beside them, and any other command in the same decision, also an assign or a plan, refuses all of it\./m.exec(MANAGEMENT_INSTRUCTION);
  const alone = [...first.split(', '), last], together = commands => apart(db, () => db.query('select public.project_org_decide_before_director_recovery($1,$2,$3)', [job, lease, JSON.stringify(commands.map(action => ({action})))]).then(() => '', error => error.message));
  assert.ok(actions.length > 15 && ['ready', 'plan', 'assign', ...alone].every(action => actions.includes(action)), actions.join(' '));
  for (const one of actions) for (const other of actions) {
    const separate = one !== other && [one, other].some(action => alone.includes(action)) && ![one, other].every(action => action === 'ready' || alone.includes(action));
    assert.equal(/Package decisions require a separate management turn/.test(await together([one, other])), separate, one + ' beside ' + other);
  }
});

// The events that are a step forward for a project. A new version of its plan alone is none, unless the approved plan went back.
const STEPS = ['spec', 'approve', 'advance', 'preview', 'browser', 'retry', 'complete', 'resume', 'plan_returned'], NONE = ['child', 'block', 'note', 'amend', 'plan_refused', 'plan_interrupted'];
const happened = (db, ids, event, minutesAgo = 0) => put(db, 'insert into public.project_events(project_id,event,data,created_at) values($1,$2,$3,clock_timestamp()-make_interval(mins=>$4))',
  [ids.project, event.startsWith('plan_') ? 'plan_revision' : event, JSON.stringify(event.startsWith('plan_') ? {reason: event} : {}), minutesAgo]);
test('after what did not bring the project further an assignment looks for its model at the next place of its ranking', async () => {
  const {db, ids} = await ways.planned({phase: 'assessment'}), {ids: other} = await ways.planned({inside: db}), cycles = 3, places = [];
  await set(db, ids, 'max_cycles=' + cycles);
  const job = async (kind, role, of = ids) => { const id = await uuid(db); await put(db, "insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status) values($1,$2,'asked',$3,$4,'Do it.','running')", [id, await opened(db, of, kind, {jobs: []}), role, of.agents.developer]); return id; };
  for (const [kind, role] of [['management', 'work'], ['organization_work', 'work'], ['research', 'work'], ['research', 'compose'], ['specification', 'compose'], ['specification', 'revise']]) places.push([kind, await job(kind, role)]);
  const reviews = [await job('research', 'review'), await job('specification', 'review'), await job('assessment', 'review')], turn = id => scalar(db, 'select public.project_model_turn($1)', [id]);
  const all = async (lead, writer, why, reviewers = []) => { for (const [kind, id] of places) assert.deepEqual(await turn(id), kind === 'management' ? {turn: lead, reviewers: []} : {turn: writer, reviewers}, `${why}: ${kind}`);
    for (const id of reviews) assert.equal(await turn(id), null, why + ': a review keeps its model'); };
  await happened(db, ids, 'approve', 1);
  await all(0, 0, 'at first');
  let rounds = 0, versions = 0;
  for (const event of ['standing_project_retry', 'plan_refused', 'standing_management_retry', 'plan_interrupted', 'plan_invalid', 'standing_project_retry', 'child', 'block']) {
    await happened(db, ids, event);
    if (event.startsWith('standing_')) rounds++; else if (event.startsWith('plan_')) versions++;
    await all(rounds, Math.floor((rounds + versions) / cycles), `${rounds} rounds, ${versions} versions`);
  }
  assert.deepEqual([rounds, versions], [3, 3]);
  for (const event of STEPS) await apart(db, async () => { await happened(db, ids, event); await all(0, 0, event); });
  for (const event of ['child', 'block', 'note', 'amend']) await apart(db, async () => { await happened(db, ids, event); await all(3, 2, event); });
  await apart(db, async () => { await happened(db, other, 'advance'); await all(3, 2, 'a step of another project'); });

  // Who reviews research and plans of this project: the models of the answers, not of the calls that only chose a model, and not those of other reviews.
  const call = async (id, model, operation) => put(db, 'insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,status,provider_receipt) values(gen_random_uuid(),$1,gen_random_uuid(),$2,1,$3,$4)',
    [id, model, operation ? 'completed' : 'reserved', operation && JSON.stringify({receipt: {operation}})]);
  for (const model of ['a:one', 'b:two']) for (let i = 0; i < 2; i++) await call(reviews[model === 'a:one' ? 0 : 1], model, 'execution');
  await call(reviews[0], 'c:chooses', 'routing'); await call(reviews[1], 'd:open', null); await call(reviews[2], 'e:assesses', 'execution'); await call(places[4][1], 'f:writes', 'execution');
  await call(await job('specification', 'review', other), 'g:elsewhere', 'execution');
  await all(3, 2, 'reviewed', ['a:one', 'b:two']);
  const {db: free, ids: uncovered} = await ways.planned({covered: false}), id = await uuid(free);
  await happened(free, uncovered, 'standing_project_retry');
  await put(free, "insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status) values($1,$2,'asked','work',$3,'Do it.','running')", [id, await opened(free, uncovered, 'management', {jobs: []}), uncovered.agents.developer]);
  assert.equal(await scalar(free, 'select public.project_model_turn($1)', [id]), null, 'a project that is not covered');
});

test('the rounds of a stopped project and their pauses are counted as before', async () => {
  const {ids, name} = await ways.planned({template: 'was', phase: 'assessment'}), found = [];
  for (const migrated of [false, true]) {
    const {db: own} = await ways.copy(name), answers = [];
    if (migrated) await own.query(sql);
    for (const event of [...STEPS, ...NONE]) answers.push(await apart(own, async () => {
      await set(own, ids, "status='blocked',detail='Project coordination error: a service did not answer.',active_mission_id=null");
      for (const [what, ago] of [['standing_project_retry', 9], ['standing_management_retry', 8], [event, 7], ['standing_project_retry', 6], ['block', 5]]) await happened(own, ids, what, ago);
      const answer = await scalar(own, 'select public.project_standing_resume($1,null)', [ids.project]);
      return [event, answer.waiting, answer.round, answer.until && Math.round((Date.parse(answer.until) - Date.now()) / 60000)];
    }));
    found.push(answers);
  }
  assert.deepEqual(found[1], found[0]);
  assert.deepEqual(found[1], [...STEPS.map(event => [event, true, 2, 5]), ...NONE.map(event => [event, true, 4, 35])]);
});

// What a call answers, and every record that it adds, changes or removes. New ids and times differ from run to run.
const TOKEN = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d(?::\d\d)?)|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
test('a project that is not covered gets every answer and leaves every record as before', async () => {
  const {db, ids, name} = await ways.planned({template: 'was', covered: false}), known = new Set(JSON.stringify(await records(db)).match(TOKEN)), runs = [];
  const same = value => JSON.stringify(value ?? null).replace(TOKEN, t => known.has(t) ? t : '<new>');
  const phases = ['research', 'specification', 'development', 'delivery', 'assessment'], calls = [];
  for (const phase of phases) for (const [status, words] of [['running', ['amend', 'stop', 'pause', 'resume']], ['paused', ['amend', 'resume']], ['blocked', ['amend', 'stop', 'resume']], ['stopped', ['amend', 'resume']]])
    for (const word of words) calls.push([`${phase} ${status}: ${word}`, async own => { await set(own, ids, `phase='${phase}',status='${status}'`); return [await says(own, ids, word), await tick(own)]; }]);
  for (const phase of phases) calls.push([phase + ': what still waits', async own => { await opened(own, ids, 'development'); await opened(own, ids, 'organization_work'); await set(own, ids, `phase='${phase}'`); return tick(own); }]);
  for (const migrated of [false, true]) {
    const {db: own} = await ways.copy(name), results = [];
    if (migrated) await own.query(sql);
    for (const [title, call] of calls) results.push(await apart(own, async () => {
      await own.query('savepoint call_');
      const answer = await call(own).catch(async error => { await own.query('rollback to savepoint call_'); return error.message; });
      return [title, same(answer), Object.entries(await records(own)).flatMap(([table, rows]) => rows.map(row => same([table, row]))).sort()];
    }));
    runs.push(results);
  }
  for (const [i, [title]] of calls.entries()) assert.deepEqual(runs[1][i], runs[0][i], title);
});
