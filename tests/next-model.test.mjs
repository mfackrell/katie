import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

// The same model asked again for what did not bring a project further would most likely end where it ended. The database
// says how many places further in the ranking an assignment looks for its model, and who reviews the texts of the project.
const RANKING = ['anthropic:first', 'openai:second', 'grok:third', 'anthropic:fourth'];
// Work that is bound to one model names it.
const named = pattern => pattern.exec(readFileSync('lib/missions/model.ts', 'utf8'))[1], BOUND = named(/ordinaryAuthority\.model!=='([^']+)'/), CONTINUED = named(/continuationModel=continuation\?'([^']+)'/);
test.before(() => { for (const kind of ['info', 'warn']) test.mock.method(console, kind, () => {}); });
async function asked({kind = 'specification', role = 'compose', project = 'project', next = null, ranking = RANKING, bound = false, continued = false, failing = [], leads = null} = {}) {
  const rpcs = [], models = [];
  const load = modules({
    '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => ({from: table => { const q = {select: () => q, eq: () => q, maybeSingle: async () => ({data: continued && table === 'project_continuation_authorizations' ? {allowed_models: [CONTINUED]} : null, error: null})}; return q; }})},
    '@/scripts/benchmark/full-project-gate.mjs': {loadFullBenchmarkBinding: async () => null},
    '@/lib/providers': {getAvailableProviders: () => []},
    '@/lib/projects/organization': {executiveChoices: async choices => choices.filter(c => !leads || leads.includes(c.provider.name + ':' + c.modelId))},
    '@/lib/orchestration/routing': {orchestrationChoices: async () => ranking.map(x => { const [name, modelId] = x.split(':'); return {provider: {name}, modelId, reasoning: 'Ranked for the task'}; }), orchestrationFailure: async () => 'provider'},
    '@/lib/orchestration/bounded-provider': {boundedProvider: ({provider, modelId}) => ({post: async () => ({input_tokens: 200}), responses: {create: async () => {
      models.push(provider.name + ':' + modelId);
      if (failing.includes(provider.name)) throw Object.assign(Error('Service unavailable'), {status: 503});
      return {id: 'resp', requestId: 'req', service_tier: 'default', status: 'completed', output: [], output_text: '{"commands":[]}', usage: {total_tokens: 30, input_tokens: 20, output_tokens: 10}};
    }}})},
    '@/lib/missions/store': {rpc: async (name, args) => {
      if (name === 'project_model_turn') { rpcs.push(args); if (next instanceof Error) throw next; return next; }
      return name === 'mission_call_capacity' ? {authorized: true, metered: true, remainingTokens: 120000, callsRemaining: 9, routingCallsRemaining: 9}
        : name === 'project_provider_mode' ? false : name === 'developer_bound_mission_authority' ? bound ? {bound: true, live: true, model: BOUND} : null : name === 'benchmark_reserve_mission_call' ? args.p_call : true;
    }},
  });
  const until = new Date(Date.now() + 600000).toISOString(), kept = process.env.KATIE_NATIVE_BENCHMARK_DISPATCH;
  process.env.KATIE_NATIVE_BENCHMARK_DISPATCH = 'enabled';
  try {
    await load('@/lib/missions/model').missionModel({mission: {id: 'mission', project_id: project, project_kind: kind, project_evidence: {}, objective: 'Deliver the outcome', team: [{id: 'agent', config: {}}], deadline: until},
      job: {id: 'job', job_key: role, agent_id: 'agent', role, instruction: 'Do the work', lease: 'lease', lease_until: until, payload: {}}}, 'Answer in JSON', 'Evidence');
  } finally { if (kept === undefined) delete process.env.KATIE_NATIVE_BENCHMARK_DISPATCH; else process.env.KATIE_NATIVE_BENCHMARK_DISPATCH = kept; }
  return {rpcs, models};
}
const model = async (turn, reviewers = [], more = {}) => (await asked({next: {turn, reviewers}, ...more})).models[0];

test('what did not bring the project further goes to the next model of the ranking, and after the last one to the first again', async () => {
  for (const kind of ['management', 'organization_work', 'research', 'specification'])
    assert.deepEqual(await Promise.all([0, 1, 2, 3, 4, 9].map(turn => model(turn, [], {kind, role: kind === 'specification' ? 'compose' : 'work'}))), [0, 1, 2, 3, 0, 1].map(i => RANKING[i]), kind);
  assert.deepEqual((await asked({next: {turn: 1, reviewers: []}})).rpcs, [{p_job: 'job'}]);
  assert.deepEqual(await Promise.all([1, 2].map(turn => model(turn, [], {kind: 'management', role: 'work', leads: [RANKING[0], RANKING[3]]}))), [RANKING[3], RANKING[0]], 'only a verified model leads');
  assert.equal(await model(3, [], {ranking: [RANKING[0]]}), RANKING[0], 'where there is no other one, the same one goes on');
});

test('who reviews the texts of a project does not write them, as long as there is another', async () => {
  assert.deepEqual(await Promise.all([1, 2, 3].map(turn => model(turn, [RANKING[1]]))), [RANKING[2], RANKING[3], RANKING[0]]);
  assert.equal(await model(1, [RANKING[1], RANKING[2]]), RANKING[3]);
  assert.equal(await model(1, RANKING), RANKING[0]);
  assert.deepEqual((await asked({next: {turn: 1, reviewers: [RANKING[1]]}, failing: ['grok', 'anthropic']})).models, [RANKING[2], RANKING[3], RANKING[1]], 'a failing service is passed on as before, to the reviewer last');
});

test('nothing changes before that, for work without a project, for work bound to one model, or when the question fails', async () => {
  for (const next of [null, true, {turn: 0, reviewers: [RANKING[0]]}, Error('The database does not answer')]) assert.deepEqual((await asked({next})).models, [RANKING[0]], String(next));
  assert.deepEqual((await asked({role: 'review', next: null})).models, [RANKING[0]]);
  for (const other of [{project: null}, {bound: true}, {continued: true}]) assert.deepEqual((await asked({next: {turn: 1, reviewers: []}, ...other})).rpcs, [], JSON.stringify(other));
});
