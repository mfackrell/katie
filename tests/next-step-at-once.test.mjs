import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// When a step ends and makes another one due, the same route is called at once instead of with the next minute of the
// schedule. Leases, claims and limits are those of the database, and the schedule stays. Synthetic records only.
const quiet = t => { const saved = [console.error, console.warn, console.info]; console.error = console.warn = console.info = () => {}; t.after(() => { [console.error, console.warn, console.info] = saved; }); };
function environment(t, values) {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values); t.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
}

// The mission worker on a recording store. script: what becomes of each assignment.
function missions(outcomes) {
  const jobs = new Map(), log = []; let next = 0;
  const {runMissionBatch} = modules({
    '@/lib/missions/store': {rpc: async (name, args) => {
      if (name === 'claim_mission_work') {
        if (next >= outcomes.length) return null;
        const id = 'step-' + next++; jobs.set(id, {status: 'running'});
        return {mission: {id: 'mission', project_kind: 'organization_work', objective: 'Summarise', project_evidence: {}, team: []},
          job: {id, lease: 'lease', role: 'work', attempts: 1, instruction: 'Summarise', payload: {capability: 'analysis'}}};
      }
      const now = new Date().toISOString(), later = new Date(Date.now() + 60000).toISOString();
      if (name === 'project_org_finish_work') { log.push('ended ' + args.p_job); jobs.set(args.p_job, {status: 'completed', available_at: later}); }
      if (name === 'commit_mission_work') { log.push(args.p_status + ' ' + args.p_id); jobs.set(args.p_id, {status: args.p_status, available_at: args.p_result.correctAtOnce ? now : later}); }
      return null;
    }},
    '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => ({from: () => { let id; const q = {select: () => q, eq: (_, value) => { id = value; return q; }, maybeSingle: async () => ({data: jobs.get(id)})}; return q; }})},
  })('@/lib/missions/worker');
  return {log, run: progressed => runMissionBatch(async claim => outcomes[Number(claim.job.id.slice(5))](claim), progressed)};
}

test('a finished step starts its successor while the steps beside it still run; a failed or waiting one leaves it to the schedule', async t => {
  quiet(t); environment(t, {VERCEL_ENV: 'test'});
  const done = async () => ({text: 'Summary.'}), slow = async () => { await new Promise(r => setTimeout(r, 60)); return {text: 'Summary.'}; };
  const two = missions([done, slow]); const result = await two.run(async () => two.log.push('next'));
  assert.deepEqual(two.log, ['ended step-0', 'next', 'ended step-1', 'next']); assert.equal(result.claimed, 2);
  for (const [failure, status] of [[Error('Refused.'), 'failed'], [Error('fetch failed'), 'queued']]) {
    const one = missions([async () => { throw failure; }]); await one.run(async () => one.log.push('next'));
    assert.deepEqual(one.log, [status + ' step-0'], failure.message);
  }
  // The step is saved whatever becomes of the call for the next one.
  assert.deepEqual((await missions([done]).run(async () => { throw Error('unreachable'); })).outcomes, [{jobId: 'step-0', status: 'processed'}]);
});

test('an answer without the required form is corrected at once; after a provider failure the retry waits', async t => {
  quiet(t); environment(t, {VERCEL_ENV: 'test'});
  const {MissionModelFailure} = modules()('@/lib/missions/model');
  assert.equal(typeof MissionModelFailure, 'function');
  const load = failure => { const commits = []; const mods = modules({
    '@/lib/missions/store': {rpc: async (name, args) => { if (name === 'commit_mission_work') commits.push(args); return name === 'claim_mission_work' && !commits.claimed ? (commits.claimed = true, {
      mission: {id: 'mission', project_kind: 'organization_work', objective: 'Write', project_evidence: {}, team: []}, job: {id: 'step', lease: 'lease', role: 'compose', attempts: 1, instruction: 'Write', payload: {capability: 'analysis'}}}) : null; }}});
    const Failure = mods('@/lib/missions/model').MissionModelFailure;
    return mods('@/lib/missions/worker').runMissionBatch(async () => { throw failure(Failure); }).then(() => commits[0]); };
  const form = await load(F => new F('Invalid game specification: rule', {specificationValidationFeedback: 'rule'}));
  assert.deepEqual([form.p_status, form.p_result.correctAtOnce], ['queued', true]);
  const provider = await load(F => new F('Provider failed', {specificationValidationFeedback: 'rule', providerErrorCode: 'server_error'}));
  assert.deepEqual([provider.p_status, 'correctAtOnce' in provider.p_result], ['queued', false]);
});

// The project worker's passes. changes: what each claim finds, and what the project is after it.
function projects(script, upkeep = []) {
  const claimed = [], owner = {organization_version: 1, status: 'running', phase: 'specification', milestone_index: 0, active_mission_id: null}; let row;
  const {runProjectPasses, runProjectSteps, runProjectBatch} = modules({
    '@/lib/agents/development': {dispatchOwnerRenewedNativeDevelopment: async () => { claimed.push('dispatch'); return true; }, maintainDeliveryAuthorizations: async () => { claimed.push('upkeep'); const advanced = upkeep.shift() ?? 0; if (advanced === 'fault') throw Error('fault'); return {inspected: 1, acted: 1, advanced}; }},
    '@/lib/projects/store': {projectRuns: async () => [], projectRpc: async (name, args) => {
      if (name === 'claim_work_project') { const step = script.shift(); if (!step) return null; row = {...owner, ...step.after, id: step.id}; claimed.push(step.id); return {...owner, id: step.id, lease: 'lease'}; }
      if (name === 'project_org_schedule') { if (row.fault) throw Error('fault'); return {handled: true}; }
      return true;
    }},
    '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => ({from: () => { const q = {select: () => q, eq: () => q, maybeSingle: async () => ({data: row})}; return q; }})},
  })('@/lib/projects/worker');
  return {claimed, run: runProjectPasses, steps: runProjectSteps, batch: runProjectBatch};
}

test('a project that a pass brought further gets the next pass at once, and one that waits does not turn in a circle', async t => {
  quiet(t);
  const a = randomUUID(), b = randomUUID(), further = {active_mission_id: randomUUID()}, waits = {};
  const both = projects([{id: a, after: further}, {id: b, after: waits}, {id: a, after: {phase: 'approval'}}, {id: a, after: waits}, {id: a, after: waits}]);
  assert.deepEqual(await both.run(), {claimed: 4, progressed: true}); assert.deepEqual(both.claimed, [a, b, a, a]);
  const stopped = projects([{id: a, after: {status: 'blocked', phase: 'approval'}}, {id: a, after: waits}]);
  assert.equal((await stopped.run()).progressed, false, 'a stop is no progress');
  const faulty = projects([{id: a, after: {...further, fault: true}}, {id: a, after: {fault: true}}, {id: a, after: further}]);
  assert.deepEqual([(await faulty.run()).progressed, faulty.claimed.length], [false, 2], 'a fault waits for the schedule');
  const endless = projects(Array.from({length: 50}, () => ({id: a, after: further})));
  await endless.run(); assert.equal(endless.claimed.length, 8);
});

test('the record, the decision and the dispatch after an ended coding run follow each other at once, never in a circle', async t => {
  quiet(t);
  const a = randomUUID(), waits = {}, step = () => ({id: a, after: waits});
  const ended = projects([step(), null, step(), null, step(), null], [1, 1, 0]);
  await ended.steps(); assert.deepEqual(ended.claimed, [a, 'dispatch', 'upkeep', a, 'dispatch', 'upkeep', a, 'dispatch', 'upkeep'], 'each act of the upkeep is followed by the dispatch of what it decided');
  const idle = projects([step()]); await idle.steps(); assert.deepEqual(idle.claimed, [a, 'dispatch', 'upkeep']);
  const faulty = projects([step()], ['fault']); await faulty.steps(); assert.deepEqual(faulty.claimed, [a, 'dispatch', 'upkeep'], 'a fault waits for the schedule');
  const endless = projects([], Array(50).fill(1)); await endless.steps(); assert.equal(endless.claimed.filter(name => name === 'dispatch').length, 4);
  for (const [advanced, next] of [[1, 1], [0, 0]]) { let started = 0; await projects([step()], [advanced]).batch(async () => { started++; }); assert.equal(started, next, 'the schedule starts the next step when its upkeep brought a task further, not when it only tried'); }
});

test('the route starts the next step through itself, in production only, with its own authorization, and never depends on it', async t => {
  quiet(t);
  const secret = 'x'.repeat(40), log = [], requests = []; let later, answer = async () => new Response(null, {status: 202});
  environment(t, {CRON_SECRET: secret, VERCEL_ENV: 'production', PROJECT_RELEASE_PRODUCTION_ORIGIN: 'https://katie.example', PROJECT_PREVIEW_BYPASS_SECRET: 'pass'});
  const original = globalThis.fetch; globalThis.fetch = async (url, init) => { requests.push([url, init]); return answer(); }; t.after(() => { globalThis.fetch = original; });
  const {GET} = modules({
    'next/server': {NextResponse: Response, after: run => { later = run; }},
    '@/lib/projects/worker': {runProjectBatch: async progressed => { log.push('batch'); await progressed(); return {claimed: 1}; }, runProjectSteps: async () => { log.push('passes'); if (log.fault) throw Error('fault'); }},
    '@/lib/missions/worker': {runMissionBatch: async (_model, progressed) => { log.push('missions'); await progressed(); return {claimed: 1}; }},
    '@/lib/recovery/worker': {runRecoveryBatch: async () => { log.push('recovery'); }}, '@/lib/executive/autonomous': {reconcileExecutiveFinance: async () => {}}, '@/lib/executive/general': {reconcileExecutiveManagement: async () => {}},
    '@/lib/chat/one-time-image-replay': {runOneSavedImageReplay: async () => {}},
  })('@/app/api/internal/missions/run/route');
  const call = (query, token = secret) => GET(new Request('https://katie.example/api/internal/missions/run' + query, {headers: {authorization: 'Bearer ' + token}}));
  assert.equal((await call('?next=1', 'y'.repeat(40))).status, 401); assert.equal(later, undefined); assert.deepEqual(log, []);

  assert.equal((await call('')).status, 200); assert.deepEqual(log.splice(0).sort(), ['batch', 'missions', 'recovery'], 'the schedule does everything that it did');
  assert.equal(requests.length, 2);
  for (const [url, init] of requests.splice(0)) { assert.equal(url, 'https://katie.example/api/internal/missions/run?next=1'); assert.equal(init.headers.authorization, 'Bearer ' + secret); assert.equal(init.redirect, 'error', 'the authorization goes nowhere else'); assert.equal(init.headers['x-vercel-protection-bypass'], 'pass', 'the sign-in of the hosting lets the server itself in'); }

  assert.equal((await call('?next=1')).status, 202); assert.deepEqual(log, [], 'it answers before it works');
  log.fault = true; await later(); assert.deepEqual(log.splice(0), ['passes', 'missions'], 'the project first, then what it started; no recovery, no reconciliation');
  assert.equal(requests.splice(0).length, 1);
  answer = async () => { throw Error('unreachable'); }; await later(); assert.equal((await call('')).status, 200);
  requests.length = 0; process.env.VERCEL_ENV = 'preview'; await later(); assert.equal(requests.length, 0);
});
