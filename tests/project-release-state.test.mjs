// State machine of the general project release phase (lib/projects/release.ts)
// against a fake GitHub and a fake release store. Every external observation
// is scripted; the real module, policy and handoff code run unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve, dirname} from 'node:path';
import {createHash, randomBytes, randomUUID, webcrypto} from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import {readReleaseHandoff} from '../scripts/project-release-handoff.mjs';

const native = createRequire(import.meta.url);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
class PreviewAccessUnavailable extends Error { constructor() { super('access'); this.name = 'PreviewAccessUnavailable'; } }

function load(entry) {
  const overrides = {
    [resolve('lib/data/supabase/admin')]: {getSupabaseAdminClient() { throw Error('no database in this test'); }},
    [resolve('lib/agents/development')]: {completionJson() { throw Error('unused'); }, immutablePreviewUrl: raw => raw},
    [resolve('lib/projects/preview')]: {verifyDeployedPreview() { throw Error('injected'); }, verifyDeployedProduction() { throw Error('injected'); },
      PreviewAccessUnavailable},
    [resolve('lib/projects/contract')]: {digest},
    '@octokit/rest': {Octokit: class {}},
  };
  const cache = new Map();
  const req = name => {
    if (name in overrides) return overrides[name];
    if (!name.startsWith('@/') && !name.startsWith('/') && !name.startsWith('.')) return native(name);
    let path = name.startsWith('@/') ? resolve(name.slice(2)) : resolve(name);
    if (path in overrides) return overrides[path];
    if (path.endsWith('.mjs')) return native(path);
    if (!path.endsWith('.ts')) path = existsSync(path + '.ts') ? path + '.ts' : resolve(path, 'index.ts');
    if (cache.has(path)) return cache.get(path);
    const exports = {}; cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
    const bindings = {exports, require: n => n.startsWith('.') ? req(resolve(dirname(path), n)) : req(n), process, Buffer, Date, console, Set, Map, URL,
      crypto: webcrypto, setTimeout, clearTimeout};
    vm.compileFunction(code, Object.keys(bindings), {filename: path})(...Object.values(bindings));
    return exports;
  };
  return req(entry);
}
const {advanceProjectRelease, releaseProductionOrigin, releaseOwnRepository, releaseProductionHook, projectReleaseDeps} = load('@/lib/projects/release');
const {RELEASE_POLICY} = load('@/lib/projects/release-policy');

const KEY = randomBytes(32).toString('hex');
const sha = c => c.repeat(40);
const VERIFIED = sha('a'), BASE = sha('b'), INTEGRATION = sha('c'), LATER = sha('d'), MOVED = sha('e');
const REPO = 'acme/widgets', PROJECT = randomUUID(), CONTRACT = {path: '/feature', scenarios: [{name: 'plays'}]};
const ORIGIN = 'https://widgets.example.com';

function world(options = {}) {
  let clock = Date.parse('2026-12-18T10:00:00Z'), runId = 100;
  const w = {
    clock: () => clock, advance(seconds) { clock += seconds * 1000; },
    env: {VERCEL_ENV: 'production', VERCEL_GIT_REPO_OWNER: 'acme', VERCEL_GIT_REPO_SLUG: 'widgets', VERCEL_GIT_COMMIT_SHA: BASE,
      PROJECT_RELEASE_PRODUCTION_ORIGIN: ORIGIN, KATIE_NATIVE_HANDOFF_HMAC_KEY: KEY, ...options.env},
    head: BASE, dispatches: [], releaseRuns: [], receipts: new Map(), qualification: null, gate: {status: 'completed', conclusion: 'success', head_sha: INTEGRATION},
    preview: true, previewResults: [], liveResults: [], acceptanceCalls: [], migration: null, issue: {state: 'open', comments: [], closed: false},
    published: [], events: [], productionRequests: [], hookCalls: [], hookRefuses: false, mainRuns: {}, runJobs: new Map(),
    row: {id: randomUUID(), project_id: PROJECT, verified_sha: VERIFIED, task_id: randomUUID(), issue_number: 41, repository: options.repository ?? REPO,
      development_run_id: 9001, scope_prefixes: ['app/feature/'], contract_hash: digest(CONTRACT), state: 'requested', attempt: 1, dispatch_phase: null,
      dispatch_nonce: null, dispatch_count: 0, dispatched_at: null, default_branch: null, base_sha: null, integration_branch: null, integration_sha: null,
      pr_number: null, qualification_run_id: null, qualification_conclusion: null, merge_sha: null, migration_run_id: null, production_url: null,
      production_commit: null, live_acceptance: null, acceptance_attempts: 0, impediment: null, issue_comment_id: null, issue_closed_at: null,
      published_at: null, closed_at: null, lease: null, state_since: new Date(clock).toISOString(), qualifying_at: null, merging_at: null,
      awaiting_production_at: null, released_at: null, failure_reason: null,
      production_request_head: null, production_requested_at: null, production_requests: 0, production_head_requests: 0},
  };
  const iso = () => new Date(clock).toISOString();
  const branchOf = attempt => 'release/' + PROJECT.replaceAll('-', '').slice(0, 8) + '-' + VERIFIED.slice(0, 12) + (attempt > 1 ? '-r' + attempt : '');
  const row = () => w.row;
  const set = (patch) => { Object.assign(w.row, patch); return {...w.row}; };
  const order = ['requested', 'integrating', 'qualifying', 'preview_verified', 'merging', 'merged', 'awaiting_production', 'live_verifying', 'released'];
  w.rpc = async (name, a) => {
    w.events.push(name + (a.p_to ? ':' + a.p_to : a.p_kind ? ':' + a.p_kind : ''));
    if (name === 'project_release_claim') return row().closed_at || row().state === 'failed' ? null : set({lease: randomUUID()});
    if (name === 'project_release_yield') return true;
    assert.equal(a.p_lease, row().lease, 'every mutation carries the lease');
    const e = a.p_evidence ?? {};
    const current = row().impediment;
    const repeated = name === 'project_release_record' && a.p_kind === 'impediment' && current?.kind === e.kind && current?.state === row().state
      && current?.key === e.key;
    if (a.p_text && !repeated) w.published.push(a.p_text);
    if (name === 'project_release_transition') {
      assert.equal(order.indexOf(a.p_to), order.indexOf(row().state) + 1, 'monotonic ' + row().state + ' -> ' + a.p_to);
      const base = {state: a.p_to, state_since: iso(), impediment: null};
      if (a.p_to === 'integrating') return set({...base, dispatch_phase: 'integrate', dispatch_nonce: e.nonce, dispatch_count: 1, dispatched_at: iso()});
      if (a.p_to === 'qualifying') return set({...base, base_sha: e.baseSha, integration_sha: e.integrationSha, integration_branch: e.integrationBranch,
        pr_number: e.prNumber, default_branch: e.defaultBranch, qualifying_at: iso(), acceptance_attempts: 0});
      if (a.p_to === 'preview_verified') { assert.equal(e.acceptance.headSha, INTEGRATION); return set({...base, acceptance_attempts: 0}); }
      if (a.p_to === 'merging') return set({...base, dispatch_phase: 'merge', dispatch_nonce: e.nonce, dispatch_count: 1, dispatched_at: iso(), merging_at: iso()});
      if (a.p_to === 'merged') return set({...base, migration_run_id: e.migrationRunId});
      if (a.p_to === 'awaiting_production') return set({...base, awaiting_production_at: iso()});
      if (a.p_to === 'live_verifying') {
        assert.equal(e.environment, 'production'); assert.equal(e.defaultHead, e.runtimeCommit); assert.equal(e.commitSha, row().merge_sha);
        return set({...base, production_commit: e.runtimeCommit, production_url: e.url, acceptance_attempts: 0});
      }
      if (a.p_to === 'released') { assert.equal(e.acceptance.headSha, row().production_commit); return set({...base, live_acceptance: e.acceptance, released_at: iso()}); }
    }
    if (name === 'project_release_record') {
      const k = a.p_kind;
      if (k === 'qualification') return set({qualification_run_id: e.runId, qualification_conclusion: 'success'});
      if (k === 'merge') return set({merge_sha: e.mergeSha});
      if (k === 'acceptance_attempt') return set({acceptance_attempts: row().acceptance_attempts + 1});
      if (k === 'impediment') {
        assert.ok(e.key === undefined || /^[a-z0-9]{1,64}$/.test(e.key), 'an impediment key is short and plain');
        return repeated ? {...row()} : set({impediment: {kind: e.kind, state: row().state, ...e.key === undefined ? {} : {key: e.key}, detail: e.detail,
          minimumAction: e.minimumAction}});
      }
      if (k === 'dispatch') return set({dispatch_nonce: e.nonce, dispatch_count: row().dispatch_count + 1, dispatched_at: iso()});
      if (k === 'issue_commented') return set({issue_comment_id: e.commentId});
      if (k === 'issue_closed') return set({issue_closed_at: iso()});
      if (k === 'published') return set({published_at: iso(), closed_at: iso()});
      if (k === 'production_requested') {
        assert.equal(row().state, 'awaiting_production'); assert.match(e.head, /^[a-f0-9]{40}$/); assert.ok(['requested', 'failed'].includes(e.outcome));
        w.productionRequests.push(e);
        const same = row().production_request_head === e.head;
        return set({production_request_head: e.head, production_requested_at: iso(), production_requests: (row().production_requests ?? 0) + 1,
          production_head_requests: same ? (row().production_head_requests ?? 0) + 1 : 1});
      }
    }
    if (name === 'project_release_fail') return set({state: 'failed', failure_reason: a.p_reason, closed_at: iso()});
    if (name === 'project_release_reintegrate') {
      if (row().attempt >= a.p_max_attempts) throw Error('PROJECT_RELEASE_ATTEMPTS_EXHAUSTED');
      return set({state: 'requested', attempt: row().attempt + 1, state_since: iso(), base_sha: null, integration_sha: null, integration_branch: null,
        pr_number: null, qualification_run_id: null, dispatch_nonce: null, dispatch_count: 0});
    }
    throw Error('unexpected rpc ' + name);
  };
  const tree = {tb: {app: ['tree', 'ab']}, ti: {app: ['tree', 'ai']}, tv: {app: ['tree', 'av']}, ab: {feature: ['tree', 'old'], other: ['blob', 'x']},
    ai: {feature: ['tree', 'F'], other: ['blob', 'x']}, av: {feature: ['tree', 'F']}};
  const runOf = (extra) => ({id: ++runId, status: 'completed', conclusion: 'success', created_at: iso(), html_url: 'https://github.example/run/' + runId,
    repository: {full_name: REPO}, head_repository: {full_name: REPO}, ...extra});
  w.gh = {
    repos: {
      get: async () => ({data: {default_branch: 'main'}}),
      listDeployments: async ({sha: s}) => ({data: w.preview && s === INTEGRATION ? [{id: 7, sha: s, environment: 'Preview', production_environment: false, creator: {login: 'vercel[bot]'}}] : []}),
      listDeploymentStatuses: async () => ({data: [{id: 8, state: 'success', environment: 'Preview', environment_url: 'https://widgets-abcdefghi-team.vercel.app/', creator: {login: 'vercel[bot]'}}]}),
      compareCommitsWithBasehead: async ({basehead}) => {
        const [from, to] = basehead.split('...');
        return {data: from === to ? {status: 'identical', behind_by: 0} : to === LATER && from === INTEGRATION ? {status: 'ahead', behind_by: 0} : {status: 'diverged', behind_by: 1}};
      },
    },
    git: {
      getRef: async ({ref}) => ({data: {object: {sha: ref === 'heads/main' ? w.head : INTEGRATION}}}),
      getCommit: async ({commit_sha}) => ({data: {sha: commit_sha, tree: {sha: {[BASE]: 'tb', [INTEGRATION]: 'ti', [VERIFIED]: 'tv'}[commit_sha]}, parents: [{sha: BASE}]}}),
      getTree: async ({tree_sha}) => ({data: {tree: Object.entries(tree[tree_sha] ?? {}).map(([path, [type, s]]) => ({path, type, sha: s, mode: type === 'tree' ? '040000' : '100644'}))}}),
    },
    pulls: {get: async ({pull_number}) => ({data: {number: pull_number, state: 'open', draft: false, head: {sha: INTEGRATION, ref: branchOf(row().attempt), repo: {full_name: REPO}}, base: {ref: 'main'}}})},
    actions: {
      createWorkflowDispatch: async ({workflow_id, ref, inputs}) => {
        assert.equal(workflow_id, 'project-release.yml'); assert.equal(ref, 'main');
        const handoff = readReleaseHandoff(inputs.handoff, KEY, clock);
        assert.equal(handoff.nonce, inputs.ticket); assert.equal(handoff.phase, inputs.phase);
        w.dispatches.push(handoff);
        w.releaseRuns.push(runOf({path: '.github/workflows/project-release.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: w.head,
          display_title: 'project-release ' + inputs.phase + ' ' + inputs.ticket, handoff}));
      },
      listWorkflowRuns: async ({workflow_id, head_sha}) => {
        if (workflow_id === 'project-release.yml') return {data: {workflow_runs: [...w.releaseRuns].reverse()}};
        // Runs of the default branch at a later head (pushes after the release's own merge).
        const later = head_sha && w.mainRuns[head_sha]?.[workflow_id];
        if (later) return {data: {workflow_runs: later.map(({jobs, ...extra}) => {
          const run = runOf({path: '.github/workflows/' + workflow_id, event: 'push', head_branch: 'main', head_sha, ...extra});
          if (extra.repo) { run.repository = {full_name: extra.repo}; run.head_repository = {full_name: extra.repo}; }
          if (jobs) w.runJobs.set(run.id, jobs);
          return run;
        }).reverse()}};
        if (workflow_id === 'ci.yml') return {data: {workflow_runs: w.qualification ? [runOf({path: '.github/workflows/ci.yml', event: 'workflow_dispatch',
          head_branch: row().integration_branch, head_sha: INTEGRATION, ...w.qualification})] : []}};
        return {data: {workflow_runs: w.migration ? [runOf({path: '.github/workflows/migrate.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: INTEGRATION, ...w.migration})] : []}};
      },
      listWorkflowRunArtifacts: async ({run_id}) => ({data: {artifacts: [{id: run_id, name: 'project-release-receipt', expired: false, size_in_bytes: 10}]}}),
      downloadArtifact: async ({artifact_id}) => ({data: new TextEncoder().encode(String(artifact_id)).buffer}),
      listJobsForWorkflowRun: async ({run_id}) => w.runJobs.has(run_id) ? {data: {jobs: w.runJobs.get(run_id)}} : ({data: {jobs: w.gate ? [{name: 'gate', ...w.gate}] : [{name: 'draft-feedback', status: 'completed', conclusion: 'success'}]}}),
    },
    issues: {
      get: async () => ({data: {state: w.issue.state}}),
      listComments: async () => ({data: w.issue.comments}),
      createComment: async ({body}) => { w.issue.comments.push({id: 77, body}); return {data: {id: 77}}; },
      update: async () => { w.issue.closed = true; w.issue.state = 'closed'; return {data: {state: 'closed'}}; },
    },
  };
  // The receipt of a release run: what the trusted workflow would publish for its handoff.
  w.receiptFor = run => {
    const h = run.handoff, common = {version: 1, kind: 'project-release-receipt', phase: h.phase, ticket: h.nonce, repository: REPO, runId: run.id,
      releaseId: h.releaseId, nonce: h.nonce, attempt: h.attempt};
    if (options.receipt) { const custom = options.receipt(h, common); if (custom) return custom; }
    if (h.phase === 'integrate') return {...common, outcome: 'integrated', baseSha: BASE, integrationSha: INTEGRATION, integrationBranch: branchOf(h.attempt), prNumber: 55, defaultBranch: 'main'};
    return {...common, outcome: 'merged', mergeSha: INTEGRATION};
  };
  w.deps = (overrides = {}) => ({
    rpc: w.rpc, github: () => w.gh, env: w.env, now: w.clock, nonce: () => randomBytes(16).toString('hex'), startedAt: clock,
    policy: {...RELEASE_POLICY, ...overrides.policy},
    project: async () => ({id: PROJECT, status: 'completed', verified_sha: VERIFIED, result: 'Completed result.', spec: {name: 'Widgets feature', finalContract: CONTRACT}}),
    archiveJson: zip => w.receiptFor(w.releaseRuns.find(run => run.id === Number(Buffer.from(zip).toString()))),
    immutableUrl: raw => raw,
    liveReleases: async (repository, exceptId) => { assert.equal(repository, REPO); assert.equal(exceptId, w.row.id); return w.liveOthers ?? 0; },
    productionDeploy: async hook => {
      w.hookCalls.push({hook, at: clock, head: w.head});
      if (w.hookRefuses) throw Error('The deploy hook answered HTTP 500');
      return {id: 'job-' + w.hookCalls.length, state: 'PENDING'};
    },
    acceptance: async (preview, contract, projectId) => {
      w.acceptanceCalls.push({on: 'preview', ...preview});
      const passed = w.previewResults.length ? w.previewResults.shift() : true;
      if (passed && typeof passed === 'object') return passed; // incremental progress (pending / unavailable)
      return {version: 1, projectId, contractHash: digest(contract), headSha: preview.headSha, url: preview.url, deploymentId: preview.deploymentId,
        statusId: preview.statusId, passed, checks: [{name: 'plays', passed, detail: passed ? 'ok' : 'broken'}]};
    },
    liveAcceptance: async (target, contract, projectId) => {
      w.acceptanceCalls.push({on: 'production', ...target});
      const passed = w.liveResults.length ? w.liveResults.shift() : true;
      return {version: 1, projectId, contractHash: digest(contract), headSha: target.headSha, url: new URL(contract.path, target.origin + '/').href,
        passed, checks: [{name: 'plays', passed, detail: passed ? 'ok' : 'broken'}], checkedAt: new Date(clock).toISOString()};
    },
    ...overrides.deps,
  });
  w.tick = async (overrides) => { const result = await advanceProjectRelease(w.deps(overrides)); w.advance(60); return result; };
  w.until = async (state, limit = 12, overrides) => { for (let i = 0; i < limit && w.row.state !== state; i++) await w.tick(overrides); assert.equal(w.row.state, state); };
  return w;
}

test('release: completed + authorized project goes to production only through every guard, then closes its issue', async () => {
  const w = world();
  await w.tick();
  assert.equal(w.row.state, 'integrating');
  assert.equal(w.dispatches.length, 1);
  const h = w.dispatches[0];
  assert.deepEqual([h.phase, h.projectId, h.verifiedSha, h.repository, h.issueNumber, [...h.scopePrefixes]], ['integrate', PROJECT, VERIFIED, REPO, 41, ['app/feature/']]);
  assert.match(w.published[0], /Release to production started/);
  await w.tick();
  assert.equal(w.row.state, 'qualifying');
  assert.equal(w.row.integration_sha, INTEGRATION);
  // Qualification still running: nothing moves, no acceptance runs.
  w.qualification = {status: 'in_progress', conclusion: null};
  await w.tick();
  assert.equal(w.row.qualification_run_id, null);
  assert.equal(w.acceptanceCalls.length, 0);
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.tick();
  assert.ok(w.row.qualification_run_id);
  await w.tick();
  assert.equal(w.row.state, 'preview_verified');
  assert.deepEqual(w.acceptanceCalls.map(c => [c.on, c.headSha]), [['preview', INTEGRATION]]);
  await w.tick();
  assert.equal(w.row.state, 'merging');
  assert.deepEqual([w.dispatches[1].phase, w.dispatches[1].expectedHead, w.dispatches[1].expectedBase, w.dispatches[1].prNumber], ['merge', INTEGRATION, BASE, 55]);
  w.head = INTEGRATION;
  await w.tick();
  assert.equal(w.row.merge_sha, INTEGRATION);
  w.migration = {status: 'completed', conclusion: 'success'};
  await w.tick();
  assert.equal(w.row.state, 'merged');
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  const request = w.published.at(-1);
  assert.match(request, new RegExp('production deployment of exactly ' + INTEGRATION));
  assert.match(request, /owner approvals and native dispatch pause/);

  // Production still runs the old commit: the release waits; after the notice period it states the impediment once.
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_deployment_pending');
  // A runtime at the merge commit that is NOT the default-branch head proves nothing.
  w.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION; w.head = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  // The operator deployed the default-branch head, which contains the merge, before its own checks ran: not the release.
  w.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), /no qualification run of d{40} exists/);
  // Its qualification (with the gate job of that commit) and production migration succeeded: now it is the release.
  w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: [{name: 'gate', status: 'completed', conclusion: 'success', head_sha: LATER}]}],
    'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.production_commit, LATER);
  assert.equal(w.row.production_url, ORIGIN + '/');
  await w.tick();
  assert.equal(w.row.state, 'released');
  assert.deepEqual(w.acceptanceCalls.at(-1), {on: 'production', origin: ORIGIN, headSha: LATER});
  await w.tick();
  assert.ok(w.row.closed_at);
  assert.equal(w.issue.closed, true);
  assert.match(w.issue.comments[0].body, new RegExp('https://github.com/' + REPO + '/commit/' + INTEGRATION));
  assert.match(w.published.at(-1), /Released to production/);
  assert.equal(w.dispatches.length, 2, 'exactly one integrate and one merge dispatch');
  // A closed release is never claimed again.
  const before = w.events.length;
  assert.deepEqual(await w.tick(), {claimed: 0});
  assert.equal(w.events.length, before + 1);
});

test('release: only the production runtime drives releases', async () => {
  const w = world({env: {VERCEL_ENV: 'preview'}});
  assert.deepEqual(await w.tick(), {claimed: 0, reason: 'not_production_runtime'});
  assert.deepEqual(w.events, []);
});

test('release: a repository whose production this runtime cannot prove is refused before any dispatch', async () => {
  const w = world({repository: 'acme/other'});
  await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'production_unverifiable');
  assert.equal(w.dispatches.length, 0);
  assert.equal(releaseOwnRepository('acme/widgets', {}), false, 'unknown runtime repository fails closed');
});

test('release: missing handoff key or production origin waits as a typed impediment without dispatching', async () => {
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_ORIGIN: '', VERCEL_PROJECT_PRODUCTION_URL: ''}});
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_origin_unavailable');
  assert.equal(w.dispatches.length, 0);
  for (const bad of ['http://x.example', 'https://x.example/path', 'https://user@x.example', 'https://x.example:8443', 'https://localhost'])
    assert.equal(releaseProductionOrigin({PROJECT_RELEASE_PRODUCTION_ORIGIN: bad}), null, bad);
  assert.equal(releaseProductionOrigin({VERCEL_PROJECT_PRODUCTION_URL: 'app.example.com'}), 'https://app.example.com');
  const k = world({env: {KATIE_NATIVE_HANDOFF_HMAC_KEY: ''}});
  await k.tick();
  assert.equal(k.row.impediment?.kind, 'release_dispatch_unavailable');
  assert.equal(k.row.state, 'requested');
});

test('release: failed qualification or a missing gate job ends typed and never merges', async () => {
  for (const [setup, reason] of [[w => { w.qualification = {status: 'completed', conclusion: 'failure'}; }, 'qualification_failed'],
    [w => { w.qualification = {status: 'completed', conclusion: 'success'}; w.gate = null; }, 'qualification_gate_missing'],
    [w => { w.qualification = {status: 'completed', conclusion: 'success'}; w.gate = {status: 'completed', conclusion: 'success', head_sha: MOVED}; }, 'qualification_gate_missing']]) {
    const w = world();
    await w.until('qualifying');
    setup(w);
    await w.tick();
    assert.equal(w.row.state, 'failed');
    assert.equal(w.row.failure_reason, reason);
    assert.equal(w.dispatches.filter(d => d.phase === 'merge').length, 0);
    assert.equal(w.acceptanceCalls.length, 0);
  }
});

test('release: a failing Preview acceptance of the integration commit is bounded and never merges', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  w.previewResults = [false, false, false];
  for (let i = 0; i < 6 && w.row.state === 'qualifying'; i++) await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'preview_acceptance_failed');
  assert.equal(w.acceptanceCalls.length, RELEASE_POLICY.maxAcceptanceAttempts);
  assert.equal(w.dispatches.filter(d => d.phase === 'merge').length, 0);
});

test('release: an acceptance deadline or infrastructure fault is never a product failure; its bound ends typed as infrastructure', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  const pending = {state: 'pending', reason: 'deadline', detail: 'Deployed acceptance in progress: 3 of 30 units complete'};
  w.previewResults = [pending, pending, pending, pending, pending];
  for (let i = 0; i < 8 && w.previewResults.length; i++) await w.tick();
  assert.equal(w.row.state, 'qualifying', 'pending progress keeps waiting');
  assert.equal(w.row.acceptance_attempts, 0, 'a deadline is not an acceptance attempt');
  w.previewResults = [{state: 'unavailable', reason: 'network', detail: 'unit control:mobile-390-light stayed inconclusive after 4 attempts'}];
  for (let i = 0; i < 4 && w.row.state === 'qualifying'; i++) await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'preview_acceptance_infrastructure');
  assert.equal(w.row.acceptance_attempts, 0);
  assert.equal(w.dispatches.filter(d => d.phase === 'merge').length, 0);
});

test('release: the deployed acceptance only starts while the invocation has time left', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.tick();
  const deps = w.deps();
  deps.startedAt = w.clock() - RELEASE_POLICY.acceptanceStartBudgetMs - 1;
  const {advanceProjectRelease: advance} = {advanceProjectRelease};
  await advance(deps);
  assert.equal(w.acceptanceCalls.length, 0);
  assert.equal(w.row.state, 'qualifying');
});

test('release: a moved default branch before the merge re-integrates, bounded by maxAttempts', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.until('preview_verified');
  w.head = MOVED;
  await w.tick();
  assert.equal(w.row.state, 'requested');
  assert.equal(w.row.attempt, 2);
  assert.equal(w.dispatches.filter(d => d.phase === 'merge').length, 0);
  // The workflow reports base_moved at merge time: same typed outcome.
  const m = world({receipt: (h, common) => h.phase === 'merge' ? {...common, outcome: 'base_moved', observedBase: MOVED} : null});
  await m.until('qualifying');
  m.qualification = {status: 'completed', conclusion: 'success'};
  await m.until('merging');
  await m.tick();
  assert.equal(m.row.state, 'requested');
  assert.equal(m.row.merge_sha, null);
  // Exhausted attempts end typed.
  const x = world();
  x.row.attempt = RELEASE_POLICY.maxAttempts;
  await x.until('qualifying');
  x.qualification = {status: 'completed', conclusion: 'success'};
  await x.until('preview_verified');
  x.head = MOVED;
  await x.tick();
  assert.equal(x.row.state, 'failed');
  assert.equal(x.row.failure_reason, 'base_moved');
});

test('release: an expired handoff is dispatched again under a new ticket, a bounded number of times', async () => {
  const w = world({receipt: (h, common) => h.phase === 'integrate' ? {...common, outcome: 'refused', reason: 'handoff_expired'} : null});
  for (let i = 0; i < 10 && w.row.state !== 'failed'; i++) await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'handoff_expired');
  assert.equal(w.dispatches.length, RELEASE_POLICY.maxDispatches);
  assert.equal(new Set(w.dispatches.map(d => d.nonce)).size, w.dispatches.length, 'every dispatch has its own ticket');
});

test('release: an integration receipt that names another head or a scope violation never qualifies', async () => {
  const w = world({receipt: (h, common) => h.phase === 'integrate' ? {...common, outcome: 'integrated', baseSha: BASE, integrationSha: INTEGRATION,
    integrationBranch: 'release/other', prNumber: 55, defaultBranch: 'main'} : null});
  await w.tick(); await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'release_receipt_invalid');
  const v = world();
  v.gh.git.getTree = async ({tree_sha}) => ({data: {tree: tree_sha === 'ti' ? [{path: 'app', type: 'tree', sha: 'ai', mode: '040000'}, {path: 'package.json', type: 'blob', sha: 'evil', mode: '100644'}]
    : tree_sha === 'tb' ? [{path: 'app', type: 'tree', sha: 'ab', mode: '040000'}] : tree_sha === 'ab' ? [{path: 'feature', type: 'tree', sha: 'old', mode: '040000'}]
    : tree_sha === 'ai' || tree_sha === 'av' ? [{path: 'feature', type: 'tree', sha: 'F', mode: '040000'}] : tree_sha === 'tv' ? [{path: 'app', type: 'tree', sha: 'av', mode: '040000'}] : []}});
  await v.tick(); await v.tick();
  assert.equal(v.row.state, 'failed');
  assert.equal(v.row.failure_reason, 'integration_scope_violation');
});

test('release: a failing live acceptance ends typed; production changing underneath is refused', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.until('merging');
  w.head = INTEGRATION;
  w.migration = {status: 'completed', conclusion: 'success'};
  await w.until('awaiting_production');
  w.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION;
  await w.until('live_verifying');
  assert.equal(w.row.production_commit, INTEGRATION);
  w.liveResults = [false, false, false];
  for (let i = 0; i < 6 && w.row.state === 'live_verifying'; i++) await w.tick();
  assert.equal(w.row.failure_reason, 'live_acceptance_failed');
  assert.equal(w.issue.closed, false);

  const c = world();
  await c.until('qualifying');
  c.qualification = {status: 'completed', conclusion: 'success'};
  await c.until('merging');
  c.head = INTEGRATION;
  c.migration = {status: 'completed', conclusion: 'success'};
  await c.until('awaiting_production');
  c.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION;
  await c.until('live_verifying');
  c.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await c.tick();
  assert.equal(c.row.failure_reason, 'production_changed');
});

test('release: a failed production migration ends typed after the merge', async () => {
  const w = world();
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.until('merging');
  w.head = INTEGRATION;
  await w.tick();
  w.migration = {status: 'completed', conclusion: 'failure'};
  await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'migration_failed');
  assert.equal(w.row.merge_sha, INTEGRATION);
});

// Drives a fresh release to awaiting_production (qualified, Preview-verified, merged, migrated).
async function toAwaitingProduction(w) {
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.until('merging');
  w.head = INTEGRATION;
  w.migration = {status: 'completed', conclusion: 'success'};
  await w.until('awaiting_production');
}

test('release: with the production deploy hook the release requests the production build of the default-branch head itself', async () => {
  const HOOK = 'https://hooks.example.com/v1/integrations/deploy/prj_abc/k3y';
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  await toAwaitingProduction(w);
  const announcement = w.published.at(-1);
  assert.match(announcement, /I request that production build myself/);
  assert.doesNotMatch(announcement, /I hold no deployment credential/);

  // First look in awaiting_production: one request for the head, recorded with the provider's job reference.
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  assert.equal(w.hookCalls[0].hook, HOOK);
  assert.deepEqual([w.row.production_request_head, w.row.production_requests, w.row.production_head_requests], [INTEGRATION, 1, 1]);
  assert.deepEqual([w.productionRequests[0].outcome, w.productionRequests[0].job, w.productionRequests[0].jobState], ['requested', 'job-1', 'PENDING']);
  // Not again before the retry interval; then again, the interval doubling for the same head.
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 2);
  assert.equal(w.row.production_head_requests, 2);
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 2, 'the second retry waits twice as long');
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 3);
  // The default branch moved on. Its new head is requested only once its own qualification (with the gate job) and
  // production migration on exactly that commit succeeded; until then nothing is requested.
  w.head = LATER;
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a head without its own checks is not requested');
  assert.notEqual(w.row.impediment?.kind, 'production_head_unverified', 'checks that are still to come are not an impediment');
  const gate = [{name: 'gate', status: 'completed', conclusion: 'success', head_sha: LATER}];
  w.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a qualification still running is waited for');
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: gate}];
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a failed qualification is never requested');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), /concluded failure/);
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'success', jobs: [{name: 'draft-feedback', status: 'completed', conclusion: 'success'}]}];
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a qualification without its passed gate job is not a qualification');
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'success', jobs: gate}];
  w.mainRuns[LATER]['migrate.yml'] = [{status: 'completed', conclusion: 'failure'}];
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a failed production migration is never requested');
  w.mainRuns[LATER]['migrate.yml'] = [{status: 'completed', conclusion: 'failure'}, {status: 'completed', conclusion: 'success'}];
  await w.tick();
  assert.equal(w.hookCalls.length, 4, 'the newest migration run decides; the verified head is requested at once');
  assert.deepEqual([w.row.production_request_head, w.row.production_head_requests, w.row.production_requests], [LATER, 1, 4]);
  // A refused request is recorded and stated, and requested again later by itself.
  w.hookRefuses = true;
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.productionRequests.at(-1).outcome, 'failed');
  assert.match(w.productionRequests.at(-1).detail, /HTTP 500/);
  assert.equal(w.row.impediment?.kind, 'production_request_failed');
  w.hookRefuses = false;
  // Past the notice period the wait is stated once, as a build that is pending, not as a request to anyone to deploy.
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_build_pending');
  assert.equal(w.row.state, 'awaiting_production', 'a request is never proof that production runs the head');
  // Proof is the production runtime at the default-branch head that contains the merge; then no further request.
  const calls = w.hookCalls.length;
  w.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.production_commit, LATER);
  await w.until('released');
  assert.equal(w.hookCalls.length, calls);
  // The hook URL is a credential: it never appears in a record or a published text.
  assert.equal(JSON.stringify(w.productionRequests).includes(HOOK), false);
  assert.equal(w.published.some(text => text.includes(HOOK) || text.includes('k3y')), false);
});

test('release: without a valid production deploy hook the release asks whoever operates production, as before', async () => {
  for (const bad of ['', 'http://hooks.example.com/deploy/x', 'https://hooks.example.com/deploy/x?ref=other', 'https://user:pw@hooks.example.com/deploy/x',
    'https://hooks.example.com:8443/deploy/x', 'https://hooks.example.com/deploy/x#frag', 'https://localhost/deploy/x', 'https://hooks.example.com/', 'not a url'])
    assert.equal(releaseProductionHook({PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: bad}), null, bad);
  assert.equal(releaseProductionHook({}), null);
  assert.equal(releaseProductionHook({PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: ' https://hooks.example.com/v1/deploy/prj/k '}), 'https://hooks.example.com/v1/deploy/prj/k');
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: 'http://hooks.example.com/deploy/x'}});
  await toAwaitingProduction(w);
  assert.match(w.published.at(-1), /I hold no deployment credential/);
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await w.tick();
  assert.equal(w.hookCalls.length, 0);
  assert.equal(w.row.impediment?.kind, 'production_deployment_pending');
});

test('release: the deploy hook is never used for a default-branch head that does not contain the merge', async () => {
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: 'https://hooks.example.com/v1/deploy/prj/k'}});
  await toAwaitingProduction(w);
  w.head = MOVED;
  w.mainRuns[MOVED] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: [{name: 'gate', status: 'completed', conclusion: 'success'}]}],
    'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  await w.tick();
  assert.equal(w.hookCalls.length, 0, 'even with passed checks, a head without the merge is not this release to deploy');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), /does not contain the merge commit/);
  // Production running such a head is no proof either.
  w.env.VERCEL_GIT_COMMIT_SHA = MOVED;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
});

const HOOK = 'https://hooks.example.com/v1/integrations/deploy/prj_abc/k3y';
const passedGate = head => [{name: 'gate', status: 'completed', conclusion: 'success', head_sha: head}];
const checked = head => ({'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(head)}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]});
// A release with the hook that requested its own merge once and now sees the default branch at LATER.
async function requestedThenMoved() {
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  await toAwaitingProduction(w);
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  w.head = LATER;
  return w;
}

test('release: a build that went live is the release only once its own commit passed its checks (a push raced the request)', async () => {
  const w = await requestedThenMoved();
  // The hook built the newer head that was pushed in the seconds after the request; it has no checks yet.
  w.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.hookCalls.length, 1, 'what production runs is never requested again');
  assert.equal(w.row.impediment, null, 'checks that may still come are not stated before the notice period');
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), new RegExp(`Production runs ${LATER}.*not verified: no qualification run of ${LATER} exists`));
  // Its checks ran and passed after all: the release continues on it.
  w.mainRuns[LATER] = checked(LATER);
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.production_commit, LATER);
});

test('release: a pending head is stated as pending, and a later failure of it is stated again, never hidden', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  assert.equal(w.row.impediment, null);
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_head_pending');
  assert.match(w.published.at(-1), /No action is needed/);
  const stated = w.published.length;
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}];
  await w.tick();
  assert.equal(w.published.length, stated + 1, 'the failure replaces the pending statement');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), /concluded failure/);
  assert.doesNotMatch(w.published.at(-1), /No action is needed/);
  assert.equal(w.hookCalls.length, 1);
});

test('release: the qualification counts from a push to the default branch or a dispatched full run; other runs do not', async () => {
  for (const [name, ci, requested] of [
    ['a dispatched full qualification on a release branch (a release merge pushes no workflow)', {event: 'workflow_dispatch', head_branch: 'release/other-1'}, true],
    ['a pull request run', {event: 'pull_request', head_branch: 'feature'}, false],
    ['a push to another branch', {event: 'push', head_branch: 'feature'}, false],
    ['a run of another repository', {event: 'workflow_dispatch', head_branch: 'release/other-1', repo: 'someone/widgets'}, false],
  ]) {
    const w = await requestedThenMoved();
    w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER), ...ci}],
      'migrate.yml': [{status: 'completed', conclusion: 'success', event: 'workflow_dispatch'}]};
    await w.tick();
    assert.equal(w.hookCalls.length, requested ? 2 : 1, name);
    if (requested) assert.equal(w.hookCalls[1].head, LATER, name);
  }
  // A gate job of another commit, or a migration run of another branch, is no check of this head either.
  const gate = await requestedThenMoved();
  gate.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(MOVED)}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await gate.tick();
  assert.equal(gate.hookCalls.length, 1);
  assert.equal(gate.row.impediment?.kind, 'production_head_unverified');
  const branch = await requestedThenMoved();
  branch.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
    'migrate.yml': [{status: 'completed', conclusion: 'success', event: 'workflow_dispatch', head_branch: 'feature'}]};
  await branch.tick();
  assert.equal(branch.hookCalls.length, 1);
});

test('release: the website reviews of a push count where they exist', async () => {
  for (const [website, requested, kind] of [[[{status: 'in_progress', conclusion: null}], false, null], [[{status: 'completed', conclusion: 'failure'}], false,
    'production_head_unverified'], [[{status: 'completed', conclusion: 'failure'}, {status: 'completed', conclusion: 'success'}], true, null]]) {
    const w = await requestedThenMoved();
    w.mainRuns[LATER] = {...checked(LATER), 'website-reviews.yml': website};
    await w.tick();
    assert.equal(w.hookCalls.length, requested ? 2 : 1, JSON.stringify(website));
    assert.equal(w.row.impediment?.kind ?? null, kind);
  }
});

test('release: no build is requested while another release verifies production live, or when the head moved since it was checked', async () => {
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  await toAwaitingProduction(w);
  w.liveOthers = 1;
  await w.tick();
  await w.tick();
  assert.equal(w.hookCalls.length, 0, 'a new production build would end the other release\'s live verification');
  w.liveOthers = 0;
  // The default branch moves between the check and the request: nothing is sent; the new head is checked next.
  const getRef = w.gh.git.getRef;
  let reads = 0;
  w.gh.git.getRef = async args => { reads++; if (reads === 2) w.head = LATER; return getRef(args); };
  const result = await w.tick();
  assert.equal(w.hookCalls.length, 0);
  assert.equal(result.action, 'advanced');
  // It moves right after the request: the request is recorded with what happened.
  w.head = INTEGRATION; reads = 0;
  w.gh.git.getRef = async args => { reads++; const ref = await getRef(args); if (reads === 2) w.head = LATER; return ref; };
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  assert.equal(w.productionRequests.at(-1).head, INTEGRATION);
  assert.match(w.productionRequests.at(-1).detail, new RegExp(`moved to ${LATER} while the build of ${INTEGRATION} was requested`));
});

test('release: a hook that keeps refusing is stated once, not alternately with a pending build, and an accepted request replaces it', async () => {
  const w = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  await toAwaitingProduction(w);
  w.hookRefuses = true;
  const stated = w.published.length;
  for (const end = w.clock() + 24 * 3600e3; w.clock() < end;) await w.tick();
  const texts = w.published.slice(stated);
  assert.ok(w.hookCalls.length >= 12, 'refused requests are retried by themselves');
  assert.equal(texts.length, 1, 'one statement for one cause: ' + texts.map(text => text.slice(0, 60)).join(' | '));
  assert.match(texts[0], /could not be requested: The deploy hook answered HTTP 500/);
  w.hookRefuses = false;
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_build_pending');
  assert.match(w.published.at(-1), /most recently now/);
});

test('release: the hook is not used before the migration that counts its requests, nor beyond the request limit', async () => {
  const before = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  for (const column of ['production_request_head', 'production_requested_at', 'production_requests', 'production_head_requests']) delete before.row[column];
  await toAwaitingProduction(before);
  before.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await before.tick();
  assert.equal(before.hookCalls.length, 0);
  assert.equal(before.row.impediment?.kind, 'production_deployment_pending');
  const limit = world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
  await toAwaitingProduction(limit);
  Object.assign(limit.row, {production_request_head: INTEGRATION, production_requested_at: new Date(limit.clock() - 3600e3).toISOString(),
    production_requests: RELEASE_POLICY.production.requestLimit, production_head_requests: 3});
  await limit.tick();
  assert.equal(limit.hookCalls.length, 0);
  assert.equal(limit.row.impediment?.kind, 'production_request_limit');
  assert.ok(RELEASE_POLICY.production.requestLimit < 1000, 'the release stops below the bound the database enforces');
});

test('release: the real deploy hook call reports the job and never puts the hook URL into an error', async () => {
  const deps = projectReleaseDeps(Date.now()), original = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, init) => { calls.push({url, init}); return new Response(JSON.stringify({job: {id: 'j'.repeat(80), state: 'PENDING'}}), {status: 201}); };
    assert.deepEqual(await deps.productionDeploy(HOOK), {id: 'j'.repeat(64), state: 'PENDING'});
    assert.equal(calls[0].url, HOOK);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'error', 'a redirect is never followed to another host');
    globalThis.fetch = async () => new Response('not json', {status: 200});
    assert.deepEqual(await deps.productionDeploy(HOOK), {id: null, state: null});
    globalThis.fetch = async () => new Response('gone', {status: 404});
    await assert.rejects(deps.productionDeploy(HOOK), error => error.message === 'The deploy hook answered HTTP 404');
    globalThis.fetch = async url => { throw new TypeError('fetch failed for ' + url); };
    await assert.rejects(deps.productionDeploy(HOOK), error => !error.message.includes('k3y') && /could not be reached/.test(error.message));
  } finally { globalThis.fetch = original; }
});
