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

// Loads a module with its imports transpiled; realAdmin keeps the real database client (its fetch is stubbed by the test).
function load(entry, {realAdmin = false} = {}) {
  const overrides = {
    ...realAdmin ? {} : {[resolve('lib/data/supabase/admin')]: {getSupabaseAdminClient() { throw Error('no database in this test'); }}},
    [resolve('lib/agents/development')]: {completionJson() { throw Error('unused'); }, immutablePreviewUrl: raw => raw},
    [resolve('lib/projects/live-verification')]: {advanceLiveChecks() { throw Error('injected'); }, ownerCheckSession() { throw Error('injected'); }},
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
const {advanceProjectRelease, releaseProductionOrigin, releaseOwnRepository, releaseProductionHook, projectReleaseDeps, releaseTreeViolation} = load('@/lib/projects/release');
const {RELEASE_POLICY} = load('@/lib/projects/release-policy');

const KEY = randomBytes(32).toString('hex');
const sha = c => c.repeat(40);
const VERIFIED = sha('a'), BASE = sha('b'), INTEGRATION = sha('c'), LATER = sha('d'), MOVED = sha('e'), NEWER = sha('f');
// Heads pushed to the default branch after the merge (each contains it, as LATER and NEWER do; MOVED does not).
const PUSHED = ['1', '2', '3', '4', '5', '6', '7', '8'].map(sha);
const REPO = 'acme/widgets', PROJECT = randomUUID(), CONTRACT = {path: '/feature', scenarios: [{name: 'plays'}]};
const ORIGIN = 'https://widgets.example.com';
// Every check of a head other than the merge, as each statement names it that asks a person to deploy a head or says
// when the release requests one: naming fewer would have a person deploy a head that the release then refuses.
const OWN_CHECKS = 'qualification (ci.yml with its gate job), production migration (migrate.yml) and website review (website-reviews.yml, '
  + 'where a push run of it exists)';
const succeeded = whose => `${whose} own ${OWN_CHECKS} succeeded`, once = whose => 'once ' + succeeded(whose);
// The actions that ask for a head to be deployed, or say when the release requests one, as the release states them.
const deployAction = (repository, head) => `Deploy exactly the default-branch head of ${repository} (${head}) to production ${once('its')}. `
  + 'Until then owner approvals and native dispatch pause; the release continues by itself.';
const limitAction = (repository, head) => `Deploy exactly the default-branch head of ${repository} (${head}) to production ${once('its')}; `
  + 'the release continues by itself.';
const operatorCorrect = repository => `Correct the default branch of ${repository}, then deploy exactly that corrected head to production ${once('its')}; `
  + 'the release continues once production runs it.';
const hookCorrect = (repository, merge) => `Correct the default branch of ${repository}: the release requests the build of a head that contains ${merge} `
  + `${once("that head's")}, and continues once production runs it.`;
const checksPending = repository => `No action is needed: the release requests the build of the default-branch head ${once('its')}, and continues once `
  + `production runs it. If production builds of ${repository} fail, or are not given the production domain (for example after a rollback at the `
  + 'hosting provider), correct that there.';
const timeoutAction = (repository, merge) => `Deploy exactly the default-branch head of ${repository} to production once it contains ${merge} `
  + `and ${succeeded('its')}; the operator can then retry this release, which resumes at awaiting production, requests that head itself with a `
  + 'usable deploy hook, and continues once production runs it.';
// Longest text the project note holds of an action: 'Release waiting (<kind>): ' || left(minimumAction, 600).
const NOTE_ACTION = 600;

function world(options = {}) {
  let clock = Date.parse('2026-12-18T10:00:00Z'), runId = 100;
  const w = {
    clock: () => clock, advance(seconds) { clock += seconds * 1000; },
    env: {VERCEL_ENV: 'production', VERCEL_GIT_REPO_OWNER: 'acme', VERCEL_GIT_REPO_SLUG: 'widgets', VERCEL_GIT_COMMIT_SHA: BASE,
      PROJECT_RELEASE_PRODUCTION_ORIGIN: ORIGIN, KATIE_NATIVE_HANDOFF_HMAC_KEY: KEY, ...options.env},
    head: BASE, dispatches: [], releaseRuns: [], receipts: new Map(), qualification: null, gate: {status: 'completed', conclusion: 'success', head_sha: INTEGRATION},
    preview: true, previewResults: [], liveResults: [], liveChecks: [], returns: [], returnAnswer: {returned: true, unmet: ['R1']},
    definition: {definition: {outcomes: [{statements: [1], criteria: ['It can be played.'], verify: [{live: 'Plays a full game'}]}], context: [], live: [{name: 'Plays a full game', signedIn: true, steps: []}]}, hash: 'd'.repeat(64)}, acceptanceCalls: [], migration: null, issue: {state: 'open', comments: [], closed: false},
    published: [], events: [], mainRuns: {}, runJobs: new Map(), descendants: new Set([LATER, NEWER, ...PUSHED]),
    // Every impediment that was stated (not deduplicated), the production heads recorded, the requests counted before the
    // hook call ('requesting') and the recorded answers ('requested' / 'failed'), the hook calls, and the sibling releases.
    statements: [], headRecords: [], requesting: [], productionRequests: [], hookCalls: [], hookRefuses: false, hookAnswer: null, hookThrows: null,
    failRequesting: false, siblings: [], mergedHeads: [],
    // Every call the release store refused as the database would (or that the release must never make): the release
    // only logs such an error, so each tick fails the test when it made one.
    refused: [],
    row: {id: randomUUID(), project_id: PROJECT, verified_sha: VERIFIED, task_id: randomUUID(), issue_number: 41, repository: options.repository ?? REPO,
      development_run_id: 9001, scope_prefixes: ['app/feature/'], contract_hash: digest(CONTRACT), state: 'requested', attempt: 1, dispatch_phase: null,
      dispatch_nonce: null, dispatch_count: 0, dispatched_at: null, default_branch: null, base_sha: null, integration_branch: null, integration_sha: null,
      pr_number: null, qualification_run_id: null, qualification_conclusion: null, merge_sha: null, migration_run_id: null, production_url: null,
      production_commit: null, live_acceptance: null, acceptance_attempts: 0, impediment: null, issue_comment_id: null, issue_closed_at: null,
      published_at: null, closed_at: null, lease: null, state_since: new Date(clock).toISOString(), qualifying_at: null, merging_at: null,
      awaiting_production_at: null, released_at: null, failure_reason: null,
      production_request_head: null, production_requested_at: null, production_requests: 0, production_head_requests: 0,
      production_head: null, production_head_seen_at: null, production_request_outcome: null, production_unanswered_since: null},
  };
  const iso = () => new Date(clock).toISOString();
  const branchOf = attempt => 'release/' + PROJECT.replaceAll('-', '').slice(0, 8) + '-' + VERIFIED.slice(0, 12) + (attempt > 1 ? '-r' + attempt : '');
  const row = () => w.row;
  const set = (patch) => { Object.assign(w.row, patch); return {...w.row}; };
  const order = ['requested', 'integrating', 'qualifying', 'preview_verified', 'merging', 'merged', 'awaiting_production', 'live_verifying', 'released'];
  // What the database raises for a call it refuses.
  const refuse = (code = 'PROJECT_RELEASE_EVIDENCE_INVALID') => Object.assign(Error(code), {refusal: true});
  const store = async (name, a) => {
    w.events.push(name + (a.p_to ? ':' + a.p_to : a.p_kind ? ':' + a.p_kind : ''));
    if (name === 'project_release_claim') return row().closed_at || row().state === 'failed' ? null : set({lease: randomUUID()});
    if (name === 'project_release_yield') return true;
    assert.equal(a.p_lease, row().lease, 'every mutation carries the lease');
    const hook = w.env.PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK?.trim();
    assert.ok(!hook || !JSON.stringify(a).includes(hook), 'the deploy hook URL never reaches the release store');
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
      if (a.p_to === 'preview_verified') { assert.equal(e.acceptance.headSha, INTEGRATION); assert.equal(e.acceptance.passed, true); return set({...base, acceptance_attempts: 0, preview_acceptance: e.acceptance}); }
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
        if (repeated) return {...row()};
        w.statements.push({kind: e.kind, key: e.key, detail: e.detail, action: e.minimumAction, at: clock});
        return set({impediment: {kind: e.kind, state: row().state, ...e.key === undefined ? {} : {key: e.key}, detail: e.detail, minimumAction: e.minimumAction}});
      }
      if (k === 'dispatch') return set({dispatch_nonce: e.nonce, dispatch_count: row().dispatch_count + 1, dispatched_at: iso()});
      if (k === 'issue_commented') return set({issue_comment_id: e.commentId});
      if (k === 'issue_closed') return set({issue_closed_at: iso()});
      if (k === 'published') return set({published_at: iso(), closed_at: iso()});
      // Before the migration that adds them, the database knows neither kind.
      if ((k === 'production_head' || k === 'production_requested') && !('production_requests' in row())) throw refuse();
      if (k === 'production_head') {
        assert.equal(row().state, 'awaiting_production'); assert.ok(row().merge_sha); assert.match(e.head, /^[a-f0-9]{40}$/);
        if (row().production_head === e.head) return {...row()};
        w.headRecords.push(e.head);
        return set({production_head: e.head, production_head_seen_at: iso()});
      }
      if (k === 'production_requested') {
        // As the database (supabase/migrations/20261220080000_release_requests_production_build.sql), on the evidence as
        // it receives it (JSON): what it refuses is refused here, the same way. A request ('requesting') carries no
        // restart; an answer belongs to the request of its head; a refusal carries its class ('gone' or 'down'), an
        // accepted request none; restart is only ever true, and only with a 'down' answer.
        const j = JSON.parse(JSON.stringify(e));
        if (row().state !== 'awaiting_production' || !row().merge_sha || !/^[a-f0-9]{40}$/.test(j.head ?? '')
          || !['requesting', 'requested', 'failed'].includes(j.outcome)) throw refuse();
        if (j.outcome === 'requesting') {
          if (row().production_requests >= 1000 || 'restart' in j) throw refuse();
          if (w.failRequesting) throw Error('Release state operation failed: the database is unavailable');
          w.requesting.push({...e, at: clock});
          const same = row().production_request_head === e.head;
          return set({production_request_head: e.head, production_requested_at: iso(), production_requests: row().production_requests + 1,
            production_head_requests: same ? row().production_head_requests + 1 : 1});
        }
        if (row().production_request_head !== j.head || row().production_requests < 1
          || (j.outcome === 'failed' && !['gone', 'down'].includes(j.refusal)) || (j.outcome === 'requested' && 'refusal' in j)
          || ('restart' in j && (j.restart !== true || j.refusal !== 'down'))) throw refuse();
        // The last answer is kept, and since when no request was accepted: set by the first 'down' answer of an outage,
        // kept by later ones, set anew by one with restart, cleared by any other answer.
        w.productionRequests.push(e);
        return set({production_request_outcome: j.outcome === 'requested' ? 'requested' : j.refusal,
          production_unanswered_since: j.outcome === 'failed' && j.refusal === 'down' ? j.restart ? iso() : row().production_unanswered_since ?? iso() : null});
      }
    }
    if (name === 'project_release_return') {
      w.returns.push(e);
      if (w.returnAnswer.returned) set({state: 'failed', failure_reason: 'live_acceptance_failed', closed_at: iso()});
      return w.returnAnswer;
    }
    if (name === 'project_release_fail') return set({state: 'failed', failure_reason: a.p_reason, closed_at: iso()});
    if (name === 'project_release_reintegrate') {
      if (row().attempt >= a.p_max_attempts) throw Error('PROJECT_RELEASE_ATTEMPTS_EXHAUSTED');
      return set({state: 'requested', attempt: row().attempt + 1, state_since: iso(), base_sha: null, integration_sha: null, integration_branch: null,
        pr_number: null, qualification_run_id: null, dispatch_nonce: null, dispatch_count: 0});
    }
    throw refuse('unexpected rpc ' + name);
  };
  w.rpc = async (name, a) => {
    try { return await store(name, a); } catch (error) {
      if (error.refusal || error instanceof assert.AssertionError) w.refused.push(`${name}:${a.p_kind ?? a.p_to ?? ''} ${error.message.split('\n')[0]}`);
      throw error;
    }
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
        if (to === VERIFIED) return {data: {status: 'diverged', behind_by: 1, merge_base_commit: {commit: {tree: {sha: 'tb'}}}}};
        return {data: from === to ? {status: 'identical', behind_by: 0} : from === INTEGRATION && w.descendants.has(to) ? {status: 'ahead', behind_by: 0}
          : {status: 'diverged', behind_by: 1}};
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
        // A run keeps its id and creation time across listings; a run added later is newer.
        if (later) return {data: {workflow_runs: later.map(entry => {
          entry.id ??= ++runId; entry.created_at ??= iso();
          const {jobs, repo, ...extra} = entry;
          const run = {...runOf({path: '.github/workflows/' + workflow_id, event: 'push', head_branch: 'main', head_sha}), html_url: 'https://github.example/run/' + entry.id,
            ...extra};
          if (repo) { run.repository = {full_name: repo}; run.head_repository = {full_name: repo}; }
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
    project: async () => ({id: PROJECT, status: w.row.state === 'released' ? 'completed' : 'verifying', verified_sha: VERIFIED, result: 'Completed result.', spec: {name: 'Widgets feature', finalContract: CONTRACT}}),
    definition: async () => w.definition,
    liveChecks: async (target, definition, hash) => {
      w.acceptanceCalls.push({on: 'live', ...target});
      const answer = w.liveChecks.length ? w.liveChecks.shift() : true;
      return typeof answer === 'object' ? answer : {state: 'complete', result: {hash, live: definition.live.map(({name}) => ({name, passed: answer, detail: answer ? 'read' : 'not delivered', observed: []}))}};
    },
    archiveJson: zip => w.receiptFor(w.releaseRuns.find(run => run.id === Number(Buffer.from(zip).toString()))),
    immutableUrl: raw => raw,
    siblingReleases: async (repository, exceptId) => { assert.equal(repository, w.row.repository); assert.equal(exceptId, w.row.id); return w.siblings.map(other => ({...other})); },
    mergedHeads: async (projectId, exceptId) => { assert.equal(projectId, w.row.project_id); assert.equal(exceptId, w.row.id); return [...w.mergedHeads]; },
    productionDeploy: async hook => {
      w.events.push('hook');
      w.hookCalls.push({hook, at: clock, head: w.head, requests: w.row.production_requests, headRequests: w.row.production_head_requests});
      if (w.hookThrows) throw w.hookThrows;
      if (w.hookAnswer) return {...w.hookAnswer};
      if (w.hookRefuses) return {ok: false, status: 500, reason: 'The deploy hook answered HTTP 500'};
      return {ok: true, id: 'job-' + w.hookCalls.length, state: 'PENDING'};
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
  w.tick = async (overrides) => {
    const result = await advanceProjectRelease(w.deps(overrides));
    w.advance(60);
    assert.deepEqual(w.refused.splice(0), [], 'the release store refused no call of this tick');
    return result;
  };
  w.until = async (state, limit = 12, overrides) => { for (let i = 0; i < limit && w.row.state !== state; i++) await w.tick(overrides); assert.equal(w.row.state, state); };
  return w;
}

test('release: a verified + authorized project goes to production only through every guard, then closes its issue', async () => {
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

  // Production still runs the old commit: the release waits; after the notice period it asks once to deploy exactly the verified head.
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.row.impediment, null);
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_deployment_pending');
  assert.match(w.row.impediment.minimumAction, new RegExp(`^Deploy exactly the default-branch head of ${REPO} \\(${INTEGRATION}\\) to production\\. `));
  // A runtime at the merge commit that is NOT the default-branch head proves nothing; the new head is to be deployed once its own checks succeeded.
  w.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION; w.head = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.deepEqual([w.row.impediment?.kind, w.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.equal(w.row.impediment.minimumAction, deployAction(REPO, LATER));
  // The operator deployed the default-branch head, which contains the merge, before its own checks ran: not the release.
  // Its runs may still appear; once checkGraceSeconds passed since the release first saw that head, their absence is stated.
  w.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.row.impediment?.kind, 'production_pending');
  w.advance(RELEASE_POLICY.production.checkGraceSeconds);
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), /no qualification run of d{40} exists/);
  // Both runs are required: listed as such, closed once by what follows.
  assert.equal(w.row.impediment.minimumAction, `All of these are required: (1) Run the qualification workflow (ci.yml) for exactly ${LATER} (a push run on `
    + 'the default branch or a dispatched run on any branch); (2) Run the production migration workflow (migrate.yml) on the default branch at exactly '
    + 'that commit; the release continues once all of them succeeded.');
  // Its qualification (with the gate job of that commit) and production migration succeeded: now it is the release.
  w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: [{name: 'gate', status: 'completed', conclusion: 'success', head_sha: LATER}]}],
    'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.production_commit, LATER);
  assert.equal(w.row.production_url, ORIGIN + '/');
  await w.tick();
  assert.equal(w.row.state, 'released');
  assert.deepEqual(w.acceptanceCalls.slice(-2), [{on: 'production', origin: ORIGIN, headSha: LATER}, {on: 'live', origin: ORIGIN, headSha: LATER}]);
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

test('release: what a Preview without sessions cannot show is left to the live verification of the same contract, and only that', async () => {
  const check = (name, passed, sessionUnavailable) => ({name, passed, detail: passed ? 'ok' : 'waiting for #home', ...sessionUnavailable ? {sessionUnavailable} : {}});
  const run = async (checks, definition) => {
    const w = world();
    if (definition === null) w.definition = null;
    await w.until('qualifying');
    w.qualification = {status: 'completed', conclusion: 'success'};
    const result = {version: 1, projectId: PROJECT, contractHash: digest(CONTRACT), headSha: INTEGRATION, deploymentId: 7, statusId: 8,
      url: 'https://widgets-abcdefghi-team.vercel.app' + CONTRACT.path, passed: false, checks};
    w.previewResults = [result, result, result];
    for (let i = 0; i < 6 && w.row.state === 'qualifying'; i++) await w.tick();
    return w;
  };
  const w = await run([check('opens', true), check('home', false, true)]);
  assert.notEqual(w.row.state, 'failed');
  assert.equal(w.row.preview_acceptance.passed, true);
  assert.deepEqual(w.row.preview_acceptance.checks.map(({name}) => name), ['opens']);
  assert.deepEqual(w.row.preview_acceptance.onlyOnProduction, [{name: 'home', detail: 'waiting for #home'}]);
  // Any other failure, or no definition of done that the live verification would prove, fails on the Preview as before.
  for (const refused of [await run([check('opens', false), check('home', false, true)]), await run([check('home', false, true)], null)])
    assert.equal(refused.row.failure_reason, 'preview_acceptance_failed');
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

test('release: a repair of a released project is compared with its last release, also where it takes back what that release changed', async () => {
  const EARLIER = '12'.repeat(20), OTHER = '34'.repeat(20);
  // The earlier release changed a file (old -> R), which the default branch now holds; the repair restores the original.
  const run = async (mergedHeads, integration = 'old') => {
    const w = world(), {compareCommitsWithBasehead} = w.gh.repos, {getCommit} = w.gh.git, compared = [];
    w.mergedHeads = mergedHeads;
    const trees = {tb: 'R', ti: integration, tv: 'old', tr: 'R', tm: 'old'};
    w.gh.git.getTree = async ({tree_sha: id}) => ({data: {tree: trees[id] ? [{path: 'app', type: 'tree', sha: 'app-' + trees[id], mode: '040000'}]
      : id.startsWith('app-') ? [{path: 'feature', type: 'tree', sha: id.slice(4), mode: '040000'}] : []}});
    w.gh.git.getCommit = async args => args.commit_sha === EARLIER ? {data: {sha: EARLIER, tree: {sha: 'tr'}, parents: []}} : getCommit(args);
    w.gh.repos.compareCommitsWithBasehead = async args => {
      compared.push(args.basehead);
      const [from, to] = args.basehead.split('...');
      if (to !== VERIFIED) return compareCommitsWithBasehead(args);
      return {data: from === EARLIER ? {status: 'ahead', behind_by: 0} : {status: 'diverged', behind_by: 1, merge_base_commit: {commit: {tree: {sha: 'tm'}}}}};
    };
    await w.tick(); await w.tick();
    return {row: w.row, compared};
  };
  const repaired = await run([OTHER, EARLIER]);
  assert.equal(repaired.row.failure_reason, null);
  assert.notEqual(repaired.row.state, 'integrating');
  assert.deepEqual(repaired.compared, [OTHER + '...' + VERIFIED, EARLIER + '...' + VERIFIED]);
  // The repair missing from the integration is still refused, and a release of another line is no baseline.
  assert.equal((await run([EARLIER], 'R')).row.failure_reason, 'integration_scope_violation');
  assert.equal((await run([OTHER])).row.failure_reason, 'integration_scope_violation');
});

test('release: under the approved scope the integration keeps what the default branch gained since the baseline', async () => {
  const blob = (sha, mode = '100644') => ({type: 'blob', sha, mode}), dir = sha => ({type: 'tree', sha, mode: '040000'});
  const violation = async sides => {
    const trees = {};
    for (const [side, files] of Object.entries(sides)) {
      trees[side] = {app: dir('app-' + side)}; trees['app-' + side] = {feature: dir('feature-' + side)}; trees['feature-' + side] = files;
    }
    const gh = {git: {getTree: async ({tree_sha}) => ({data: {tree: Object.entries(trees[tree_sha]).map(([path, entry]) => ({path, ...entry}))}})}};
    return releaseTreeViolation(gh, {owner: 'o', repo: 'r'}, {baseline: 'baseline', base: 'base', integration: 'integration', verified: 'verified'}, ['app/feature/']);
  };
  const sides = {baseline: {a: blob('a1'), b: blob('b1'), c: blob('c1')}, base: {a: blob('a2'), b: blob('b1'), c: blob('c2'), d: blob('d1')},
    verified: {a: blob('a1'), b: blob('b2'), c: blob('c3')}, integration: {a: blob('a2'), b: blob('b2'), c: blob('merged'), d: blob('d1')}};
  assert.equal(await violation(sides), null);
  const {d, ...withoutD} = sides.integration;
  assert.match(await violation({...sides, integration: {...sides.integration, a: blob('a1')}}), /default branch's content is not kept at app\/feature\/a$/);
  assert.match(await violation({...sides, integration: withoutD}), /default branch's content is not kept at app\/feature\/d$/);
  assert.match(await violation({...sides, integration: {...sides.integration, b: blob('b1')}}), /not identical to the verified head at app\/feature\/b$/);
  assert.match(await violation({...sides, integration: {...sides.integration, c: dir('x')}}), /not merged at app\/feature\/c$/);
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

// To live verification of the merge commit.
async function atLive(options) {
  const w = world(options);
  await w.until('qualifying');
  w.qualification = {status: 'completed', conclusion: 'success'};
  await w.until('merging');
  w.head = INTEGRATION;
  w.migration = {status: 'completed', conclusion: 'success'};
  await w.until('awaiting_production');
  w.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION;
  await w.until('live_verifying');
  return w;
}

test('release: deployed before it is verified, and released only once the live checks pass', async () => {
  const w = await atLive();
  assert.equal(w.row.production_commit, INTEGRATION, 'the deployment needs no live proof');
  w.liveChecks = [{state: 'pending', reason: null, detail: 'Checking the live product: 0 of 1 checks are decided.'}];
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  await w.tick();
  assert.equal(w.row.state, 'released');
  assert.equal(w.row.live_acceptance.definition.hash, w.definition.hash);
  assert.deepEqual(w.row.live_acceptance.definition.live.map(l => [l.name, l.passed]), [['Plays a full game', true]]);
  assert.match(w.published.at(-1) ?? '', /./);
});

test('release: what fails on production returns to the repair of its package with the findings, without another attempt here', async () => {
  const w = await atLive();
  w.liveChecks = [false];
  await w.tick();
  assert.equal(w.returns.length, 1);
  assert.deepEqual(w.returns[0].findings, ['Plays a full game: not delivered']);
  assert.equal(w.row.failure_reason, 'live_acceptance_failed');
  assert.ok(w.row.closed_at);
  assert.equal(w.issue.closed, false, 'the project is not reported as done');
});

test('release: the second failure of the same outcome stops and says so', async () => {
  const w = await atLive();
  w.liveChecks = [false];
  w.returnAnswer = {returned: false, limit: 'repeated', unmet: ['R1']};
  await w.tick();
  assert.equal(w.row.state, 'failed');
  assert.equal(w.row.failure_reason, 'live_acceptance_failed');
  assert.match(w.published.at(-1), /failed on production again after its repair, so no further attempt was started/);
  assert.match(w.published.at(-1), /Plays a full game/);
});

test('release: without a definition of done, or the permission a check needs, it waits, states why once and never times out', async () => {
  const w = await atLive(), definition = w.definition;
  w.definition = null;
  for (let i = 0; i < 4; i++) { await w.tick(); w.advance(86400); }
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.impediment.kind, 'definition_missing');
  w.definition = definition;
  w.liveChecks = Array(4).fill({state: 'needs_owner'});
  for (let i = 0; i < 4; i++) { await w.tick(); w.advance(86400); }
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.impediment.kind, 'owner_permission_needed');
  await w.tick();
  assert.equal(w.row.state, 'released', 'it goes on by itself once allowed');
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

const HOOK = 'https://hooks.example.com/v1/integrations/deploy/prj_abc/k3y';
const passedGate = head => [{name: 'gate', status: 'completed', conclusion: 'success', head_sha: head}];
const checked = head => ({'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(head)}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]});
const failedQualification = head => ({'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(head)}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]});
const hooked = () => world({env: {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}});
const unverifiedStatements = w => w.statements.filter(statement => statement.kind === 'production_head_unverified');
// A release with the hook that requested its own merge once and now sees the default branch at LATER (not looked at yet).
async function requestedThenMoved() {
  const w = hooked();
  await toAwaitingProduction(w);
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  w.head = LATER;
  return w;
}
// A release of `repository` that awaits production (merged as INTEGRATION and migrated), with that repository's runtime.
function awaitingWorld(repository, env = {}) {
  const [owner, slug] = repository.split('/');
  const w = world({repository, env: {VERCEL_GIT_REPO_OWNER: owner, VERCEL_GIT_REPO_SLUG: slug, ...env}});
  const at = new Date(w.clock()).toISOString();
  Object.assign(w.row, {state: 'awaiting_production', state_since: at, awaiting_production_at: at, default_branch: 'main', base_sha: BASE,
    integration_sha: INTEGRATION, integration_branch: 'release/x', pr_number: 55, qualification_run_id: 1, qualification_conclusion: 'success',
    merge_sha: INTEGRATION, migration_run_id: 2});
  w.head = INTEGRATION;
  return w;
}

test('release: with the production deploy hook the release requests the production build of the default-branch head itself', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  const announcement = w.published.at(-1);
  assert.match(announcement, /I request that production build myself/);
  assert.doesNotMatch(announcement, /I hold no deployment credential/);

  // First look in awaiting_production: the head is recorded as seen, and one request for it is counted before the hook is
  // called; the hook's answer (the provider's job reference) is recorded after the call.
  await w.tick();
  assert.deepEqual(w.headRecords, [INTEGRATION]);
  assert.equal(w.hookCalls.length, 1);
  assert.equal(w.hookCalls[0].hook, HOOK);
  assert.deepEqual([w.row.production_request_head, w.row.production_requests, w.row.production_head_requests], [INTEGRATION, 1, 1]);
  assert.deepEqual(w.requesting.map(request => [request.outcome, request.head]), [['requesting', INTEGRATION]]);
  assert.deepEqual([w.productionRequests[0].outcome, w.productionRequests[0].job, w.productionRequests[0].jobState], ['requested', 'job-1', 'PENDING']);
  // Not again before the retry interval; then again, the interval doubling for the same head.
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  assert.equal(w.row.impediment, null, 'a requested build is not stated before the notice period');
  assert.deepEqual(w.headRecords, [INTEGRATION], 'the same head is recorded once');
  assert.equal(w.events.filter(event => event === 'project_release_record:production_head').length, 1, 'and not looked up again');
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
  assert.deepEqual(w.headRecords, [INTEGRATION, LATER]);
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
  assert.match(w.statements.at(-1).detail, /has no passed "gate" job of that commit/);
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'success', jobs: gate}];
  w.mainRuns[LATER]['migrate.yml'] = [{status: 'completed', conclusion: 'failure'}];
  await w.tick();
  assert.equal(w.hookCalls.length, 3, 'a failed production migration is never requested');
  assert.match(w.statements.at(-1).detail, /production migration run \S+ concluded failure/);
  w.mainRuns[LATER]['migrate.yml'] = [{status: 'completed', conclusion: 'failure'}, {status: 'completed', conclusion: 'success'}];
  await w.tick();
  assert.equal(w.hookCalls.length, 4, 'the newest migration run decides; the verified head is requested at once');
  assert.deepEqual([w.row.production_request_head, w.row.production_head_requests, w.row.production_requests], [LATER, 1, 4]);
  // The accepted request resolved the statement that asked for a correction at once.
  assert.equal(w.row.impediment?.kind, 'production_pending');
  // A request that the provider does not answer (HTTP 500) is recorded as such and kept as the last answer, but not
  // stated by itself; it is requested again later by itself.
  w.hookRefuses = true;
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  const beforeRefusal = w.statements.length;
  await w.tick();
  assert.deepEqual([w.productionRequests.at(-1).outcome, w.productionRequests.at(-1).refusal], ['failed', 'down']);
  assert.match(w.productionRequests.at(-1).detail, /HTTP 500/);
  assert.deepEqual([w.row.production_request_outcome, w.row.production_unanswered_since], ['down', new Date(w.clock() - 60e3).toISOString()]);
  assert.equal(w.statements.length, beforeRefusal, 'a provider that did not answer once is not stated');
  w.hookRefuses = false;
  // Past the notice period the wait is stated once, as a build that is pending, not as a request to anyone to deploy.
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  assert.deepEqual([w.row.production_request_outcome, w.row.production_unanswered_since], ['requested', null], 'an accepted request clears the refusal');
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_pending');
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
  assert.equal(JSON.stringify([w.requesting, w.productionRequests, w.statements]).includes('k3y'), false);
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
  assert.ok(w.published.at(-1).includes(`the head of the default branch, or, if the branch moved on, of its newer head, which contains it, ${once("that head's")}. `));
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await w.tick();
  assert.equal(w.hookCalls.length, 0);
  assert.equal(w.row.impediment?.kind, 'production_deployment_pending');
});

test('release: without a usable hook the head is checked the same way and the operator is told exactly what to deploy', async () => {
  // A head that needs a correction is stated at once, with what the operator does about it.
  const w = world();
  await toAwaitingProduction(w);
  w.head = LATER;
  w.mainRuns[LATER] = failedQualification(LATER);
  await w.tick();
  const unverified = w.statements.at(-1);
  assert.equal(unverified.kind, 'production_head_unverified');
  assert.ok(unverified.key.startsWith(LATER));
  assert.equal(unverified.action, operatorCorrect(REPO));
  assert.doesNotMatch(unverified.action, /the release requests/);
  // Corrected (its qualification ran again and passed): the statement that asked for a correction is replaced at once.
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}, {status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}];
  await w.tick();
  assert.deepEqual([w.row.impediment?.kind, w.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.match(w.row.impediment.minimumAction, new RegExp(`^Deploy exactly the default-branch head of ${REPO} \\(${LATER}\\) to production\\. `));
  assert.equal(w.hookCalls.length, 0);

  // After the notice period: a verified head is to be deployed exactly; a head whose checks still run, once they succeeded.
  const v = world();
  await toAwaitingProduction(v);
  v.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  v.head = LATER;
  v.mainRuns[LATER] = checked(LATER);
  await v.tick();
  assert.deepEqual([v.row.impediment?.kind, v.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.match(v.row.impediment.detail, new RegExp(`the default-branch head is ${LATER}, which is verified`));
  assert.match(v.row.impediment.minimumAction, new RegExp(`^Deploy exactly the default-branch head of ${REPO} \\(${LATER}\\) to production\\. Until then`));
  v.head = NEWER;
  v.mainRuns[NEWER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await v.tick();
  assert.deepEqual([v.row.impediment?.kind, v.row.impediment?.key], ['production_deployment_pending', NEWER], 'a new head is stated again');
  assert.match(v.row.impediment.detail, /whose checks are still running or not yet started: its qualification run \S+ has not finished/);
  assert.equal(v.row.impediment.minimumAction, deployAction(REPO, NEWER));
  assert.equal(v.hookCalls.length, 0);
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
  assert.equal(unverifiedStatements(w).length, 1);
  // Production running such a head is no proof either.
  w.env.VERCEL_GIT_COMMIT_SHA = MOVED;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
});

test('release: a build that went live is the release only once its own commit passed its checks (a push raced the request)', async () => {
  const w = await requestedThenMoved();
  // The hook built the newer head that was pushed in the seconds after the request; it has no checks yet.
  w.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.equal(w.hookCalls.length, 1, 'what production runs is never requested again');
  assert.equal(w.row.impediment, null, 'checks that may still come are not stated at first sight');
  w.advance(RELEASE_POLICY.production.checkGraceSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.published.at(-1), new RegExp(`Production runs ${LATER}.*not verified: no qualification run of ${LATER} exists`));
  // Its checks ran and passed after all: the release continues on it.
  w.mainRuns[LATER] = checked(LATER);
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');
  assert.equal(w.row.production_commit, LATER);
  // A head that production runs and whose qualification failed: with the hook, the release requests the corrected head itself.
  const f = await requestedThenMoved();
  f.env.VERCEL_GIT_COMMIT_SHA = LATER;
  f.mainRuns[LATER] = failedQualification(LATER);
  await f.tick();
  assert.equal(f.row.state, 'awaiting_production');
  assert.match(f.statements.at(-1).detail, new RegExp(`^Production runs ${LATER}, the default-branch head, which contains the merge ${INTEGRATION} but is not verified: its qualification run`));
  assert.match(f.statements.at(-1).action, /^Correct the default branch of acme\/widgets: the release requests the build of a head that contains/);
});

test('release: a pending head is stated as pending, and a later failure of it is stated again, never hidden', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  assert.equal(w.row.impediment, null);
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_pending');
  assert.equal(w.row.impediment.key, undefined, 'a wait that needs nobody has no key');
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
    ['a run listed for another repository', {event: 'workflow_dispatch', head_branch: 'release/other-1', repository: {full_name: 'someone/widgets'}}, false],
    ['a run of a head from another repository', {event: 'workflow_dispatch', head_branch: 'release/other-1', head_repository: {full_name: 'someone/widgets'}}, false],
    ['a run of another workflow file', {event: 'workflow_dispatch', head_branch: 'release/other-1', path: '.github/workflows/draft.yml'}, false],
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
  const event = await requestedThenMoved();
  event.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
    'migrate.yml': [{status: 'completed', conclusion: 'success', event: 'pull_request'}]};
  await event.tick();
  assert.equal(event.hookCalls.length, 1, 'a migration run of a pull request is no production migration');
  // Only exactly one passed gate job of that commit is the qualification.
  for (const jobs of [[...passedGate(LATER), ...passedGate(LATER)], [{name: 'gate', status: 'in_progress', conclusion: 'success', head_sha: LATER}],
    [{name: 'gate', status: 'completed', conclusion: 'failure', head_sha: LATER}]]) {
    const g = await requestedThenMoved();
    g.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
    await g.tick();
    assert.equal(g.hookCalls.length, 1, JSON.stringify(jobs));
    assert.equal(g.row.impediment?.kind, 'production_head_unverified', JSON.stringify(jobs));
  }
});

test('release: the merge commit itself is verified by the release\'s own qualification and migration', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  // No run of exactly the merge commit is listed (its migration may have run at a descendant): it is verified all the same.
  w.qualification = null;
  w.migration = null;
  await w.tick();
  assert.deepEqual(w.hookCalls.map(call => call.head), [INTEGRATION]);
});

test('release: the website reviews of a push count where they exist', async () => {
  for (const [website, requested, kind] of [[[{status: 'in_progress', conclusion: null}], false, null], [[{status: 'completed', conclusion: 'failure'}], false,
    'production_head_unverified'], [[{status: 'completed', conclusion: 'failure'}, {status: 'completed', conclusion: 'success'}], true, null],
    [[{status: 'completed', conclusion: 'failure', event: 'pull_request', head_branch: 'feature'}], true, null],
    [[{status: 'completed', conclusion: 'failure', head_branch: 'feature'}], true, null]]) {
    const w = await requestedThenMoved();
    w.mainRuns[LATER] = {...checked(LATER), 'website-reviews.yml': website};
    await w.tick();
    assert.equal(w.hookCalls.length, requested ? 2 : 1, JSON.stringify(website));
    assert.equal(w.row.impediment?.kind ?? null, kind);
  }
});

test('release: an unverified head is stated with its own key, and a newer unverified head is stated again', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = failedQualification(LATER);
  await w.tick();
  const first = w.statements.at(-1);
  assert.equal(first.kind, 'production_head_unverified');
  assert.equal(first.key.length, 56);
  assert.ok(first.key.startsWith(LATER));
  assert.equal(first.action, hookCorrect(REPO, INTEGRATION));
  assert.equal(w.row.impediment.key, first.key);
  await w.tick();
  assert.equal(w.statements.at(-1), first, 'the same cause is not stated again');
  w.head = NEWER;
  w.mainRuns[NEWER] = failedQualification(NEWER);
  await w.tick();
  const second = w.statements.at(-1);
  assert.notEqual(second, first, 'a newer head with the same kind of cause is stated again');
  assert.equal(second.kind, 'production_head_unverified');
  assert.ok(second.key.startsWith(NEWER));
  assert.equal(w.row.impediment.key, second.key);
  assert.match(second.detail, new RegExp(`default-branch head ${NEWER} is not requested`));
  assert.equal(w.hookCalls.length, 1);
});

test('release: on the same head a changed cause is stated again', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = failedQualification(LATER);
  await w.tick();
  assert.match(w.statements.at(-1).detail, /qualification run \S+ concluded failure/);
  const stated = w.statements.length;
  // The qualification was run again and passed; the production migration of that commit failed.
  w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}, {status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
    'migrate.yml': [{status: 'completed', conclusion: 'failure'}]};
  await w.tick();
  assert.equal(w.statements.length, stated + 1);
  const changed = w.statements.at(-1);
  assert.match(changed.detail, /production migration run \S+ concluded failure/);
  assert.doesNotMatch(changed.detail, /qualification run/);
  assert.ok(changed.key.startsWith(LATER));
  assert.notEqual(changed.key, w.statements.at(-2).key);
  assert.equal(w.hookCalls.length, 1);
});

test('release: a missing check run is judged from when the release first saw that head, not from how long it waited', async () => {
  // Waiting past the notice period, or retried long after it first awaited production: a new head whose runs are listed
  // one tick later is no impediment.
  for (const [name, setup] of [['waited', w => w.advance(RELEASE_POLICY.production.noticeSeconds + 1)],
    ['retried', w => { w.row.awaiting_production_at = new Date(w.clock() - 8 * 24 * 3600e3).toISOString(); }]]) {
    const w = await requestedThenMoved();
    setup(w);
    await w.tick();
    assert.equal(w.row.production_head, LATER, name);
    w.mainRuns[LATER] = checked(LATER);
    await w.tick();
    assert.equal(w.hookCalls.at(-1).head, LATER, name);
    assert.deepEqual(unverifiedStatements(w), [], name);
  }
  // A head whose production migration run never appears is stated as missing once checkGraceSeconds after the release
  // first saw it, not after the notice period.
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}]};
  await w.tick();
  const seen = Date.parse(w.row.production_head_seen_at);
  w.advance(RELEASE_POLICY.production.checkGraceSeconds - 120);
  await w.tick();
  assert.deepEqual(unverifiedStatements(w), []);
  await w.tick();
  await w.tick();
  const [missing] = unverifiedStatements(w);
  assert.ok(missing && missing.at - seen <= (RELEASE_POLICY.production.checkGraceSeconds + 120) * 1000, 'stated once the grace passed');
  assert.match(missing.detail, new RegExp(`no production migration run of ${LATER} exists`));
  assert.equal(missing.action, `Run the production migration workflow (migrate.yml) on the default branch at exactly ${LATER}; the release continues once it succeeded.`);
  assert.equal(w.hookCalls.length, 1);
});

test('release: every check of a head is evaluated, and a run that waits for an approval is named', async () => {
  // The qualification still runs and the production migration failed: the failure is stated at once.
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'failure'}]};
  await w.tick();
  const failed = w.statements.at(-1);
  assert.equal(failed?.kind, 'production_head_unverified');
  assert.match(failed.detail, /production migration run \S+ concluded failure/);
  assert.match(failed.detail, /Also still running or not yet started: its qualification run \S+ has not finished \(in_progress\)/);
  assert.equal(w.hookCalls.length, 1);
  const both = await requestedThenMoved();
  both.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}], 'migrate.yml': [{status: 'completed', conclusion: 'failure'}]};
  await both.tick();
  assert.match(both.statements.at(-1).detail, /its qualification run \S+ concluded failure; its production migration run \S+ concluded failure\.$/);
  // A production migration run that waits for the approval of its environment: pending at first, then the approval is named.
  const a = await requestedThenMoved();
  a.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}], 'migrate.yml': [{status: 'waiting', conclusion: null}]};
  await a.tick();
  assert.deepEqual(unverifiedStatements(a), [], 'a run that just started to wait may still be approved');
  a.advance(RELEASE_POLICY.impedimentAfterSeconds);
  await a.tick();
  const approval = a.statements.at(-1);
  assert.equal(approval?.kind, 'production_head_unverified');
  assert.match(approval.detail, /its production migration run \S+ waits for an approval/);
  assert.match(approval.action, /^Approve that run \(the production environment\): https:\/\/github\.example\/run\/\d+; the release continues once it succeeded\.$/);
  assert.equal(a.hookCalls.length, 1);
});

test('release: a wait that needs nobody is stated once, however many verified heads are pushed and requested', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  await w.tick();
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  const stated = w.statements.length;
  for (const head of PUSHED) {
    w.head = head;
    w.mainRuns[head] = checked(head);
    await w.tick();
    await w.tick();
  }
  assert.deepEqual(w.hookCalls.slice(1).map(call => call.head), PUSHED, 'every verified head is requested at once');
  const statements = w.statements.slice(stated);
  assert.deepEqual(statements.map(statement => [statement.kind, statement.key]), [['production_pending', undefined]]);
});

test('release: an accepted request resolves a statement that needed a person at once', async () => {
  // An unverified head, then its qualification passed on a rerun and its build was requested.
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = failedQualification(LATER);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}, {status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}];
  await w.tick();
  assert.equal(w.hookCalls.at(-1).head, LATER);
  assert.equal(w.row.impediment?.kind, 'production_pending');
  assert.match(w.statements.at(-1).detail, /Its production build was requested \(1 time, most recently now\)/);
  // A hook the provider refused, then an accepted request (the hook was restored): the refused state ends.
  const r = hooked();
  await toAwaitingProduction(r);
  r.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await r.tick();
  assert.deepEqual([r.row.impediment?.kind, r.row.production_request_outcome], ['production_request_failed', 'gone']);
  r.hookAnswer = null;
  r.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await r.tick();
  assert.equal(r.hookCalls.length, 2);
  assert.deepEqual([r.row.impediment?.kind, r.row.production_request_outcome], ['production_pending', 'requested']);
  assert.match(r.statements.at(-1).detail, /Its production build was requested \(2 times, most recently now\)/);
  // A request that was not answered is not stated, so the accepted request after it has nothing to resolve.
  const d = hooked();
  await toAwaitingProduction(d);
  d.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  await d.tick();
  d.hookAnswer = null;
  d.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await d.tick();
  assert.equal(d.hookCalls.length, 2);
  assert.deepEqual(d.statements, []);
  assert.deepEqual([d.row.production_request_outcome, d.row.production_unanswered_since], ['requested', null]);
});

// A refused hook as the release states it: a person deploys this head, and only a new hook is stored for later releases.
const goneAction = (repository, head) => `Deploy exactly the default-branch head of ${repository} (${head}) to production, which completes this release. `
  + 'For later releases, create a new deploy hook of the default branch, store only its URL as the production variable '
  + 'PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK (it reaches the release phase with the next production deployment), and have a person delete every '
  + 'other deploy hook of the project.';
// A provider or network that did not answer for the notice period: what anyone can do, whatever the head is by then.
const outageAction = repository => `Deploy exactly the default-branch head of ${repository} to production ${once('its')}; the release continues once `
  + 'production runs it.';
// A repository name of the greatest length GitHub allows (39 + 1 + 100 characters).
const LONG_REPO = 'o'.repeat(39) + '/' + 'r'.repeat(100);

test('release: a refused request is stated by what it means: a refused hook at once per head, no answer once per outage', async () => {
  for (const [status, reason, cls, how, error] of [
    [404, 'The deploy hook answered HTTP 404', 'gone', 'the hosting provider refused this deploy hook (HTTP 404)'],
    [403, 'The deploy hook answered HTTP 403', 'gone', 'the hosting provider refused this deploy hook (HTTP 403)'],
    [400, 'The deploy hook answered HTTP 400', 'gone', 'the hosting provider refused this deploy hook (HTTP 400)'],
    // Any 4xx but 408 and 429 refuses the hook itself, also one that is not a standard status.
    [499, 'The deploy hook answered HTTP 499', 'gone', 'the hosting provider refused this deploy hook (HTTP 499)'],
    [null, 'The deploy hook could not be reached (TimeoutError)', 'down', 'the request got no answer (TimeoutError); the provider may still have started a build', 'TimeoutError'],
    [null, 'The deploy hook could not be reached (TypeError)', 'down', 'the request got no answer (TypeError); the provider may still have started a build'],
    [503, 'The deploy hook answered HTTP 503', 'down', 'the hosting provider answered HTTP 503'],
    [429, 'The deploy hook answered HTTP 429', 'down', 'the hosting provider answered HTTP 429'],
    [408, 'The deploy hook answered HTTP 408', 'down', 'the hosting provider answered HTTP 408']]) {
    const name = `${status} ${cls}`;
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookAnswer = {ok: false, status, reason, ...error ? {error} : {}};
    const stated = w.statements.length;
    for (const end = w.clock() + 4 * 3600e3; w.clock() < end;) await w.tick();
    assert.ok(w.hookCalls.length >= 4, 'requested again by itself: ' + name);
    assert.equal(w.row.production_request_outcome, cls, name);
    assert.equal(w.productionRequests.at(-1).refusal, cls, name);
    const statements = w.statements.slice(stated);
    if (cls === 'gone') {
      // Stated at once, once for this head, never again on its own retries.
      assert.equal(statements.length, 1, name + ': ' + statements.map(statement => statement.kind).join(', '));
      const [refused] = statements;
      assert.deepEqual([refused.kind, refused.key], ['production_request_failed', INTEGRATION + 'gone'], name);
      assert.equal(refused.detail, `The production build of ${INTEGRATION} could not be requested: ${how}; it was deleted, regenerated or is wrong, `
        + 'so the release cannot request the build itself.', name);
      assert.equal(refused.action, goneAction(REPO, INTEGRATION), name);
      // The next head, refused the same way, is stated again under its own key.
      w.head = NEWER;
      w.mainRuns[NEWER] = checked(NEWER);
      await w.tick();
      assert.equal(w.hookCalls.at(-1).head, NEWER, name);
      assert.deepEqual([w.statements.at(-1).kind, w.statements.at(-1).key, w.statements.at(-1).action],
        ['production_request_failed', NEWER + 'gone', goneAction(REPO, NEWER)], name);
      continue;
    }
    // Not accepted: nothing is stated while no request was accepted for less than the notice period, however often it
    // is requested again.
    assert.deepEqual(statements, [], name);
    assert.ok(w.row.production_unanswered_since, name);
    for (const end = w.clock() + 4 * 3600e3; w.clock() < end && w.statements.length === stated;) await w.tick();
    // Then one statement that needs a person, keyed by the outage rather than a head: its action names no commit, its
    // detail says which head could not be requested and how.
    const [outage, ...more] = w.statements.slice(stated);
    assert.deepEqual(more, [], name);
    assert.deepEqual([outage?.kind, outage?.key], ['production_request_failed', 'down'], name);
    assert.ok(outage.at - Date.parse(w.row.production_unanswered_since) > RELEASE_POLICY.production.noticeSeconds * 1000, name);
    assert.equal(outage.detail, `The production build of the default-branch head ${INTEGRATION} could not be requested: ${how}. No request of the `
      + `deploy hook was accepted since ${w.row.production_unanswered_since}; the release keeps requesting the build by itself.`, name);
    assert.equal(outage.action, outageAction(REPO), name);
    // The next head, refused the same way, is the same outage: not stated again.
    w.head = NEWER;
    w.mainRuns[NEWER] = checked(NEWER);
    await w.tick();
    assert.equal(w.hookCalls.at(-1).head, NEWER, name);
    assert.equal(w.statements.length, stated + 1, name);
  }
  // The longest repository name keeps the whole action within what the project note holds.
  const long = awaitingWorld(LONG_REPO, {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK});
  long.hookAnswer = {ok: false, status: 410, reason: 'The deploy hook answered HTTP 410'};
  await long.tick();
  const [refused] = long.statements;
  assert.deepEqual([refused.kind, refused.action], ['production_request_failed', goneAction(LONG_REPO, INTEGRATION)]);
  assert.ok(refused.action.length <= NOTE_ACTION, String(refused.action.length));
  assert.ok(outageAction(LONG_REPO).length <= NOTE_ACTION);
});

test('release: a hook that keeps refusing is stated once, not alternately with a pending build, and an accepted request replaces it', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.hookRefuses = true;
  const stated = w.published.length;
  for (const end = w.clock() + 24 * 3600e3; w.clock() < end;) await w.tick();
  const texts = w.published.slice(stated);
  assert.ok(w.hookCalls.length >= 12, 'refused requests are retried by themselves');
  assert.equal(texts.length, 1, 'one statement for one cause: ' + texts.map(text => text.slice(0, 60)).join(' | '));
  assert.match(texts[0], /could not be requested: the hosting provider answered HTTP 500\. No request of the deploy hook was accepted since /);
  assert.deepEqual([w.row.impediment?.kind, w.row.impediment?.key], ['production_request_failed', 'down']);
  w.hookRefuses = false;
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_pending');
  assert.match(w.published.at(-1), /most recently now/);
});

test('release: every request is recorded before the hook is called, and an unrecorded request is never sent', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.failRequesting = true;
  assert.equal((await w.tick()).action, 'error');
  assert.equal(w.hookCalls.length, 0, 'a request that could not be recorded is not sent');
  assert.equal(w.row.production_requests, 0);
  w.failRequesting = false;
  const from = w.events.length;
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  assert.deepEqual([w.hookCalls[0].requests, w.hookCalls[0].headRequests], [1, 1], 'the counters are recorded before the call');
  const events = w.events.slice(from);
  const counted = events.indexOf('project_release_record:production_requested'), called = events.indexOf('hook');
  const answered = events.lastIndexOf('project_release_record:production_requested');
  assert.ok(counted >= 0 && counted < called && called < answered, events.join(' '));
  assert.deepEqual(w.requesting.map(request => request.outcome), ['requesting']);
  assert.deepEqual(w.productionRequests.map(answer => [answer.outcome, answer.head, answer.job]), [['requested', INTEGRATION, 'job-1']]);
  // An unexpected throw of the hook call is a request that got no answer, like any other: recorded, never with the hook URL.
  w.hookThrows = Error('socket closed by ' + HOOK);
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 2);
  assert.deepEqual([w.productionRequests.at(-1).outcome, w.productionRequests.at(-1).refusal], ['failed', 'down']);
  assert.equal(w.productionRequests.at(-1).detail, 'socket closed by (the deploy hook)');
  assert.equal(w.row.production_request_outcome, 'down');
  // Every occurrence of the URL is removed, not only the first.
  w.hookThrows = Error(HOOK + ' refused, retried ' + HOOK);
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.equal(w.productionRequests.at(-1).detail, '(the deploy hook) refused, retried (the deploy hook)');
  // Whatever the hook call reports about a refusal is recorded without the hook URL.
  w.hookThrows = null;
  w.hookAnswer = {ok: false, status: 502, reason: 'proxy refused ' + HOOK};
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 4);
  assert.equal(w.productionRequests.at(-1).detail, 'proxy refused (the deploy hook)');
  // Also where the URL would straddle the length bound of the reason: no part of it remains.
  w.hookAnswer = null;
  w.hookThrows = Error('x'.repeat(290) + HOOK);
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 5);
  assert.equal(w.productionRequests.at(-1).detail, ('x'.repeat(290) + '(the deploy hook)').slice(0, 300));
});

test('release: no build is requested while another release merges or verifies production live, or just requested the same head', async () => {
  for (const state of ['merging', 'live_verifying']) {
    const w = hooked();
    await toAwaitingProduction(w);
    w.siblings = [{id: randomUUID(), state, production_request_head: null, production_requested_at: null}];
    for (let i = 0; i < 5; i++) await w.tick();
    assert.equal(w.hookCalls.length, 0, state);
    w.advance(RELEASE_POLICY.production.noticeSeconds);
    await w.tick();
    assert.equal(w.hookCalls.length, 0, state);
    assert.equal(w.row.impediment?.kind, 'production_pending', state);
    assert.match(w.statements.at(-1).detail, state === 'merging' ? /Another release of acme\/widgets is merging/ : /Another release of acme\/widgets verifies production live/);
    w.siblings = [];
    await w.tick();
    assert.equal(w.hookCalls.length, 1, state);
  }
  // Another release requested this same head moments ago: not again before requestRetrySeconds passed since then.
  const w = hooked();
  await toAwaitingProduction(w);
  w.siblings = [{id: randomUUID(), state: 'awaiting_production', production_request_head: INTEGRATION, production_requested_at: new Date(w.clock()).toISOString()}];
  await w.tick();
  assert.equal(w.hookCalls.length, 0);
  w.advance(RELEASE_POLICY.production.requestRetrySeconds - 180);
  await w.tick();
  assert.equal(w.hookCalls.length, 0);
  w.advance(120);
  await w.tick();
  assert.equal(w.hookCalls.length, 1, 'requested once the other request is older than requestRetrySeconds');
  // A request of another head, or a sibling that only awaits production, is no reason to wait.
  for (const sibling of [{production_request_head: MOVED, production_requested_at: 'now'}, {production_request_head: null, production_requested_at: null}]) {
    const o = hooked();
    await toAwaitingProduction(o);
    o.siblings = [{id: randomUUID(), state: 'awaiting_production', ...sibling,
      production_requested_at: sibling.production_requested_at && new Date(o.clock()).toISOString()}];
    await o.tick();
    assert.equal(o.hookCalls.length, 1, JSON.stringify(sibling));
  }
  // The siblings are looked at before the head: while another release merges, the head is not judged (its migration may still come).
  const j = await requestedThenMoved();
  j.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}]};
  await j.tick();
  j.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  j.advance(RELEASE_POLICY.production.checkGraceSeconds + 60);
  await j.tick();
  assert.deepEqual(unverifiedStatements(j), []);
  j.siblings = [];
  await j.tick();
  assert.equal(unverifiedStatements(j).length, 1, 'judged once no other release merges');
  assert.equal(j.hookCalls.length, 1);
});

test('release: no build is requested when the head moved since it was checked, and a move right after the request is recorded', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  // The default branch moves between the check and the request: nothing is sent; the new head is checked next.
  const getRef = w.gh.git.getRef;
  let reads = 0;
  w.gh.git.getRef = async args => { reads++; if (reads === 2) w.head = LATER; return getRef(args); };
  const result = await w.tick();
  assert.equal(w.hookCalls.length, 0);
  assert.deepEqual(w.requesting, [], 'nothing is counted for a request that was not sent');
  assert.equal(result.action, 'advanced');
  // It moves right after the request: the request is recorded with what happened.
  w.head = INTEGRATION; reads = 0;
  w.gh.git.getRef = async args => { reads++; const ref = await getRef(args); if (reads === 2) w.head = LATER; return ref; };
  await w.tick();
  assert.equal(w.hookCalls.length, 1);
  assert.equal(w.productionRequests.at(-1).head, INTEGRATION);
  assert.match(w.productionRequests.at(-1).detail, new RegExp(`moved to ${LATER} while the build of ${INTEGRATION} was requested`));
});

test('release: while a requested build is awaited, the wait is stated after the notice period', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  await w.tick();
  w.advance(RELEASE_POLICY.production.noticeSeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 2);
  assert.equal(w.row.impediment, null, 'just requested again: nothing to state yet');
  await w.tick();
  assert.equal(w.row.impediment?.kind, 'production_pending');
  const [waiting] = w.statements;
  assert.ok(waiting.detail.includes(`Its production build was requested 2 times, most recently at ${w.row.production_requested_at}.`), waiting.detail);
  assert.equal(waiting.action, 'No action is needed: the release requests the build of the default-branch head by itself and continues once production '
    + 'runs a verified default-branch head that contains the merge. If production builds of acme/widgets fail, or are not given the production domain '
    + '(for example after a rollback at the hosting provider), correct that there.');
});

test('release: a runtime that contains the merge but is not the default-branch head is not the release; the head is requested', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.env.VERCEL_GIT_COMMIT_SHA = INTEGRATION;
  w.head = LATER;
  w.mainRuns[LATER] = checked(LATER);
  await w.tick();
  assert.equal(w.row.state, 'awaiting_production');
  assert.deepEqual(w.hookCalls.map(call => call.head), [LATER]);
});

test('release: a retry of the same head checks it again', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = checked(LATER);
  await w.tick();
  assert.equal(w.hookCalls.at(-1).head, LATER);
  // The qualification of that head was run again and failed.
  w.mainRuns[LATER]['ci.yml'].push({status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)});
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.hookCalls.length, 2, 'no request for a head whose newest qualification failed');
  assert.equal(w.row.impediment?.kind, 'production_head_unverified');
  assert.match(w.statements.at(-1).detail, /qualification run \S+ concluded failure/);
});

test('release: the hook is not used before the migration that counts its requests, nor beyond the request limit', async () => {
  const before = hooked();
  for (const column of ['production_request_head', 'production_requested_at', 'production_requests', 'production_head_requests', 'production_head',
    'production_head_seen_at', 'production_request_outcome', 'production_unanswered_since']) delete before.row[column];
  await toAwaitingProduction(before);
  assert.match(before.published.at(-1), /I hold no deployment credential/, 'before the migration the release says it does not request the build');
  before.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await before.tick();
  assert.equal(before.hookCalls.length, 0);
  assert.deepEqual(before.headRecords, []);
  assert.equal(before.row.impediment?.kind, 'production_deployment_pending');
  const limit = hooked();
  await toAwaitingProduction(limit);
  Object.assign(limit.row, {production_request_head: INTEGRATION, production_requested_at: new Date(limit.clock() - 3600e3).toISOString(),
    production_requests: RELEASE_POLICY.production.requestLimit, production_head_requests: 3});
  await limit.tick();
  assert.equal(limit.hookCalls.length, 0);
  assert.deepEqual([limit.row.impediment?.kind, limit.row.impediment?.key], ['production_request_limit', INTEGRATION]);
  // At the limit the release behaves as without a hook: a new head is stated again, checked the same way.
  limit.head = LATER;
  limit.mainRuns[LATER] = checked(LATER);
  await limit.tick();
  assert.deepEqual([limit.row.impediment?.kind, limit.row.impediment?.key], ['production_request_limit', LATER]);
  assert.match(limit.row.impediment.detail, new RegExp(`requested the production build ${RELEASE_POLICY.production.requestLimit} times and requests it no more`));
  assert.equal(limit.row.impediment.minimumAction, `Deploy exactly the default-branch head of ${REPO} (${LATER}) to production; the release continues by itself.`);
  limit.head = MOVED;
  await limit.tick();
  assert.equal(limit.row.impediment?.kind, 'production_head_unverified');
  assert.match(limit.row.impediment.minimumAction, /then deploy exactly that corrected head to production/);
  assert.equal(limit.hookCalls.length, 0);
  assert.ok(RELEASE_POLICY.production.requestLimit < 1000, 'the release stops below the bound the database enforces');
});

test('release: the real deploy hook call never throws, reports the job and never puts the hook URL into a reason', async () => {
  const deps = projectReleaseDeps(Date.now()), original = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, init) => { calls.push({url, init}); return new Response(JSON.stringify({job: {id: 'j'.repeat(80), state: 'S'.repeat(50)}}), {status: 201}); };
    assert.deepEqual(await deps.productionDeploy(HOOK), {ok: true, id: 'j'.repeat(64), state: 'S'.repeat(32)});
    assert.equal(calls[0].url, HOOK);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'error', 'a redirect is never followed to another host');
    assert.ok(calls[0].init.signal instanceof AbortSignal, 'the call is bounded in time');
    globalThis.fetch = async () => new Response('not json', {status: 200});
    assert.deepEqual(await deps.productionDeploy(HOOK), {ok: true, id: null, state: null});
    for (const status of [404, 503]) {
      globalThis.fetch = async () => new Response('refused ' + HOOK, {status});
      assert.deepEqual(await deps.productionDeploy(HOOK), {ok: false, status, reason: 'The deploy hook answered HTTP ' + status});
    }
    globalThis.fetch = async url => { throw new TypeError('fetch failed for ' + url); };
    assert.deepEqual(await deps.productionDeploy(HOOK), {ok: false, status: null, reason: 'The deploy hook could not be reached (TypeError)', error: 'TypeError'});
    globalThis.fetch = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
    assert.deepEqual(await deps.productionDeploy(HOOK), {ok: false, status: null, reason: 'The deploy hook could not be reached (TimeoutError)', error: 'TimeoutError'});
    // The call is bounded to exactly 15 seconds, and a refused answer's body is cancelled, not left open.
    const timeouts = [], timeout = AbortSignal.timeout;
    AbortSignal.timeout = ms => { timeouts.push(ms); return timeout.call(AbortSignal, ms); };
    let cancelled = 0;
    globalThis.fetch = async () => ({ok: false, status: 503, body: {cancel: async () => { cancelled++; }}});
    try { assert.deepEqual(await deps.productionDeploy(HOOK), {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'}); }
    finally { AbortSignal.timeout = timeout; }
    assert.deepEqual([timeouts, cancelled], [[15000], 1]);
  } finally { globalThis.fetch = original; }
});

test('release: the real sibling lookup reads the other releases of the repository that merge, verify live or await production', async () => {
  const {projectReleaseDeps: realDeps} = load('@/lib/projects/release', {realAdmin: true});
  const saved = {url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, fetch: globalThis.fetch};
  const self = randomUUID(), other = randomUUID();
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://database.example.test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-service-role-key';
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({url: String(url), init});
      return new Response(JSON.stringify([{id: self, state: 'awaiting_production', production_request_head: INTEGRATION, production_requested_at: '2026-12-18T10:00:00Z'},
        {id: other, state: 'merging', production_request_head: null, production_requested_at: null}]), {status: 200});
    };
    const deps = realDeps(Date.now());
    assert.deepEqual(await deps.siblingReleases(REPO, self), [{id: other, state: 'merging', production_request_head: null, production_requested_at: null}]);
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://database.example.test/rest/v1/project_releases');
    assert.equal(url.searchParams.get('select'), 'id,state,production_request_head,production_requested_at');
    assert.equal(url.searchParams.get('repository'), 'eq.' + REPO);
    assert.equal(url.searchParams.get('state'), 'in.("merging","live_verifying","awaiting_production")');
    assert.equal(url.searchParams.get('limit'), '50');
    assert.equal(calls[0].init.method, 'GET');
    // The merged heads of the project, newest first: a release that never merged, and this release itself, are none.
    globalThis.fetch = async (url, init) => {
      calls.push({url: String(url), init});
      return new Response(JSON.stringify([{id: self, verified_sha: VERIFIED, merge_sha: BASE}, {id: other, verified_sha: LATER, merge_sha: null},
        {id: randomUUID(), verified_sha: NEWER, merge_sha: BASE}]), {status: 200});
    };
    assert.deepEqual(await deps.mergedHeads(PROJECT, self), [NEWER]);
    const merged = new URL(calls[1].url);
    assert.equal(merged.searchParams.get('project_id'), 'eq.' + PROJECT);
    assert.equal(merged.searchParams.get('order'), 'created_at.desc');
    globalThis.fetch = async () => new Response('permission denied for table project_releases', {status: 401});
    await assert.rejects(deps.mergedHeads(PROJECT, self), /^Error: Release state lookup failed: permission denied for table project_releases$/);
    await assert.rejects(deps.siblingReleases(REPO, self), /^Error: Release state lookup failed: permission denied for table project_releases$/);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [['NEXT_PUBLIC_SUPABASE_URL', saved.url], ['SUPABASE_SERVICE_ROLE_KEY', saved.key]])
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

// Every statement that needs nobody, with what it says about commits: its action must stay true after the head moved.
const pendingStatements = w => w.statements.filter(statement => statement.kind === 'production_pending');
const namesCommit = text => /[a-f0-9]{40}/.test(text);

test('release: after the provider refused the hook, every statement asks a person to deploy until a request is accepted', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await w.tick();
  const gone = w.statements.at(-1);
  assert.deepEqual([gone.kind, gone.key, w.row.production_request_outcome], ['production_request_failed', INTEGRATION + 'gone', 'gone']);
  const refusedFrom = w.statements.length - 1;
  // Inside the retry interval, after it, and while another release merges: the statement that needs a person stays.
  w.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  await w.tick();
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.equal(w.statements.length, refusedFrom + 1, 'a sibling deferral does not replace it');
  w.siblings = [];
  await w.tick();
  assert.equal(w.hookCalls.length, 2, 'the verified head is requested again on the retry interval, so a restored hook is found');
  assert.equal(w.statements.length, refusedFrom + 1, 'the same refusal is not stated again');
  // The head moves to one whose checks still run: its statement is made at once, in the words for whoever operates production.
  w.head = LATER;
  w.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await w.tick();
  const deploy = w.statements.at(-1);
  assert.deepEqual([deploy.kind, deploy.key], ['production_deployment_pending', LATER]);
  assert.equal(deploy.action, deployAction(REPO, LATER));
  assert.match(deploy.detail, /The hosting provider refused the deploy hook at the last request, so the release cannot request the build itself\./);
  // Its qualification fails: the correction is stated at once, as without a hook.
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}];
  await w.tick();
  assert.equal(w.statements.at(-1).kind, 'production_head_unverified');
  assert.match(w.statements.at(-1).action, new RegExp(`^Correct the default branch of ${REPO}, then deploy exactly that corrected head to production`));
  // A newer head that is verified is requested; refused again, the refusal is stated for that head.
  w.head = NEWER;
  w.mainRuns[NEWER] = checked(NEWER);
  await w.tick();
  assert.equal(w.hookCalls.at(-1).head, NEWER);
  assert.deepEqual([w.statements.at(-1).kind, w.statements.at(-1).key, w.statements.at(-1).action],
    ['production_request_failed', NEWER + 'gone', goneAction(REPO, NEWER)]);
  assert.deepEqual(w.statements.slice(refusedFrom).filter(statement => /No action is needed/.test(statement.action)), [],
    'nothing says the release deploys by itself while the hook is refused');
  // The hook was restored: the next accepted request ends the refused state and is stated at once.
  w.hookAnswer = null;
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await w.tick();
  assert.deepEqual([w.row.production_request_outcome, w.row.impediment?.kind], ['requested', 'production_pending']);

  // Refused, and its statement cleared (as a retry of the release does): the head is to be deployed by a person, said at once.
  const r = hooked();
  await toAwaitingProduction(r);
  r.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await r.tick();
  r.row.impediment = null;
  await r.tick();
  assert.deepEqual([r.row.impediment?.kind, r.row.impediment?.key], ['production_deployment_pending', INTEGRATION]);
  assert.match(r.row.impediment.minimumAction, new RegExp(`^Deploy exactly the default-branch head of ${REPO} \\(${INTEGRATION}\\) to production\\. Until then`));
  // While another release merges, a new head is stated at once too.
  r.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  r.head = LATER;
  await r.tick();
  assert.deepEqual([r.row.impediment?.kind, r.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.equal(r.row.impediment.minimumAction, deployAction(REPO, LATER));
  // Production runs the head the person deployed: the release goes on, nothing else is requested.
  r.siblings = [];
  r.mainRuns[LATER] = checked(LATER);
  r.env.VERCEL_GIT_COMMIT_SHA = LATER;
  const calls = r.hookCalls.length;
  await r.tick();
  assert.equal(r.row.state, 'live_verifying');
  assert.equal(r.hookCalls.length, calls);
});

test('release: a head that needs a correction stays stated while another release merges or its new run runs, and is not stated again', async () => {
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = failedQualification(LATER);
  await w.tick();
  const unverified = w.statements.at(-1);
  assert.equal(unverified.kind, 'production_head_unverified');
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  w.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  for (let i = 0; i < 5; i++) await w.tick();
  assert.equal(w.statements.at(-1), unverified, 'no statement that needs nobody replaces it while the sibling merges');
  w.siblings = [];
  await w.tick();
  assert.equal(w.statements.at(-1), unverified, 'the same cause is not stated again after the sibling');
  // The qualification is run again: while it runs, the statement stays.
  w.mainRuns[LATER]['ci.yml'] = [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}, {status: 'in_progress', conclusion: null}];
  for (let i = 0; i < 5; i++) await w.tick();
  assert.equal(w.statements.at(-1), unverified, 'no statement that needs nobody replaces it while the new run runs');
  // It passed: the head is requested, and the accepted request is stated at once.
  w.mainRuns[LATER]['ci.yml'][1] = {...w.mainRuns[LATER]['ci.yml'][1], status: 'completed', conclusion: 'success', jobs: passedGate(LATER)};
  await w.tick();
  assert.equal(w.hookCalls.at(-1).head, LATER);
  assert.equal(w.row.impediment?.kind, 'production_pending');
});

test('release: several causes on one head give one consistent action', async () => {
  // A failed qualification and a production migration still missing after the grace: the correction alone, every cause in the detail.
  const w = await requestedThenMoved();
  w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}]};
  await w.tick();
  assert.match(w.statements.at(-1).detail, /concluded failure\. Also still running or not yet started: no production migration run of d{40} exists yet\.$/);
  w.advance(RELEASE_POLICY.production.checkGraceSeconds);
  await w.tick();
  const both = w.statements.at(-1);
  assert.match(both.detail, /its qualification run \S+ concluded failure; no production migration run of d{40} exists\.$/);
  assert.equal(both.action, hookCorrect(REPO, INTEGRATION));
  // Without a hook, a failed qualification and a migration run that waits for an approval: the correction alone.
  const o = world();
  await toAwaitingProduction(o);
  o.head = LATER;
  o.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}], 'migrate.yml': [{status: 'waiting', conclusion: null}]};
  await o.tick();
  o.advance(RELEASE_POLICY.impedimentAfterSeconds);
  await o.tick();
  const waiting = o.statements.at(-1);
  assert.match(waiting.detail, /concluded failure; its production migration run \S+ waits for an approval of the production environment\.$/);
  assert.equal(waiting.action, operatorCorrect(REPO));
  // Only required runs, for the longest repository name and three causes: all listed as required and closed once, the
  // head named once, within what the project note holds.
  const long = awaitingWorld(LONG_REPO, {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK});
  long.head = LATER;
  const url = id => `https://github.com/${LONG_REPO}/actions/runs/${id}`;
  long.mainRuns[LATER] = {'website-reviews.yml': [{id: 12345678901, status: 'queued', conclusion: null, repo: LONG_REPO, html_url: url(12345678901)}]};
  await long.tick();
  long.advance(Math.max(RELEASE_POLICY.production.checkGraceSeconds, RELEASE_POLICY.impedimentAfterSeconds));
  await long.tick();
  const three = long.statements.at(-1);
  assert.equal(three.action, `All of these are required: (1) Run the qualification workflow (ci.yml) for exactly ${LATER} (a push run on the default `
    + 'branch or a dispatched run on any branch); (2) Run the production migration workflow (migrate.yml) on the default branch at exactly that commit; '
    + `(3) Approve, cancel or rerun what holds the website review run ${url(12345678901)}; the release continues once all of them succeeded.`);
  assert.ok(three.action.length <= NOTE_ACTION, String(three.action.length));
  // Three runs that have not started are one action that names the first by its URL and the others by their ids (the
  // detail names their URLs, up to its own bound), also within that bound.
  const held = awaitingWorld(LONG_REPO, {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK});
  held.head = LATER;
  held.mainRuns[LATER] = {'ci.yml': [{id: 12345678902, status: 'queued', conclusion: null, repo: LONG_REPO, html_url: url(12345678902)}],
    'migrate.yml': [{id: 12345678903, status: 'waiting', conclusion: null, repo: LONG_REPO, html_url: url(12345678903)}],
    'website-reviews.yml': [{id: 12345678904, status: 'pending', conclusion: null, repo: LONG_REPO, html_url: url(12345678904)}]};
  await held.tick();
  held.advance(RELEASE_POLICY.impedimentAfterSeconds);
  await held.tick();
  const runs = held.statements.at(-1);
  assert.equal(runs.action, `Approve, cancel or rerun what holds each of these runs: ${url(12345678902)} and runs 12345678903 and 12345678904 of the `
    + 'same repository; the release continues once all of them succeeded.');
  assert.ok(runs.action.length <= NOTE_ACTION, String(runs.action.length));
  assert.ok(runs.detail.includes(url(12345678902)) && runs.detail.includes(url(12345678903)), runs.detail);
  // A required run missing and two runs that have not started: the head named once, the later run by its id.
  const mixed = awaitingWorld(LONG_REPO, {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK});
  mixed.head = LATER;
  mixed.mainRuns[LATER] = {'migrate.yml': [{id: 12345678905, status: 'queued', conclusion: null, repo: LONG_REPO, html_url: url(12345678905)}],
    'website-reviews.yml': [{id: 12345678906, status: 'waiting', conclusion: null, repo: LONG_REPO, html_url: url(12345678906)}]};
  await mixed.tick();
  mixed.advance(Math.max(RELEASE_POLICY.production.checkGraceSeconds, RELEASE_POLICY.impedimentAfterSeconds));
  await mixed.tick();
  const two = mixed.statements.at(-1);
  assert.equal(two.action, `All of these are required: (1) Run the qualification workflow (ci.yml) for exactly ${LATER} (a push run on the default `
    + `branch or a dispatched run on any branch); (2) Approve, cancel or rerun what holds each of these runs: ${url(12345678905)} and run 12345678906 of `
    + 'the same repository; the release continues once all of them succeeded.');
  assert.ok(two.action.length <= NOTE_ACTION, String(two.action.length));
  assert.equal(held.hookCalls.length + long.hookCalls.length + mixed.hookCalls.length, 0);
});

test('release: a provider that does not answer is stated once per outage, however many heads are pushed', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  w.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  await w.tick();
  // Past the notice period the wait is stated, with how the last request went; it needs nobody yet.
  const waiting = w.statements.at(-1);
  assert.equal(waiting.kind, 'production_pending');
  assert.equal(waiting.detail, `Production runs ${BASE}; the default-branch head is ${INTEGRATION}. Its production build was requested 1 time, most recently `
    + 'now, and that request was not accepted: the hosting provider answered HTTP 503.');
  assert.doesNotMatch(waiting.detail, /the provider or the network did not answer/);
  const from = w.statements.length;
  for (const head of PUSHED) {
    w.head = head;
    w.mainRuns[head] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
    for (let i = 0; i < 20; i++) await w.tick();
    w.mainRuns[head] = checked(head);
    for (let i = 0; i < 30; i++) await w.tick();
  }
  assert.deepEqual(w.hookCalls.filter(call => PUSHED.includes(call.head)).map(call => call.head).filter((head, i, all) => all.indexOf(head) === i), PUSHED);
  const outage = w.statements.slice(from);
  assert.deepEqual(outage.map(statement => [statement.kind, statement.key]), [['production_request_failed', 'down']], 'one statement for the outage');
  assert.ok(outage[0].at - Date.parse(w.row.production_unanswered_since) > RELEASE_POLICY.production.noticeSeconds * 1000);
  assert.equal(outage[0].action, outageAction(REPO));
  // The provider answers again: the accepted request is stated at once, as the statement needed a person.
  w.hookAnswer = null;
  w.advance(RELEASE_POLICY.production.requestRetryMaxSeconds);
  await w.tick();
  assert.deepEqual([w.row.impediment?.kind, w.row.production_request_outcome, w.row.production_unanswered_since], ['production_pending', 'requested', null]);
  // A request that got no answer just before the notice period ended: the wait is stated by the next request, which knows how it went.
  const t = hooked();
  await toAwaitingProduction(t);
  t.advance(RELEASE_POLICY.production.noticeSeconds - 300);
  t.hookAnswer = {ok: false, status: null, reason: 'The deploy hook could not be reached (TimeoutError)', error: 'TimeoutError'};
  await t.tick();
  for (let i = 0; i < 12; i++) await t.tick();
  assert.deepEqual(t.statements, [], 'not stated without how the last request went');
  for (let i = 0; i < 5 && !t.statements.length; i++) await t.tick();
  assert.equal(t.hookCalls.length, 2);
  assert.equal(t.statements.at(-1)?.kind, 'production_pending');
  assert.match(t.statements.at(-1).detail, /that request was not accepted: the request got no answer \(TimeoutError\); the provider may still have started a build\.$/);
  // So too while another release merges or the checks of a new head run: those waits are not stated without how the
  // last request went; the next request states it.
  for (const wait of ['sibling', 'checks']) {
    const u = hooked();
    await toAwaitingProduction(u);
    u.advance(RELEASE_POLICY.production.noticeSeconds - 300);
    u.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
    await u.tick();
    if (wait === 'sibling') u.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
    else {
      u.head = LATER;
      u.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
    }
    for (let i = 0; i < 30; i++) await u.tick();
    assert.equal(u.hookCalls.length, 1, wait);
    assert.deepEqual(u.statements, [], wait + ': not stated without how the last request went');
    if (wait === 'sibling') u.siblings = []; else u.mainRuns[LATER] = checked(LATER);
    for (let i = 0; i < 40 && !u.statements.length; i++) await u.tick();
    assert.equal(u.hookCalls.length, 2, wait);
    assert.equal(u.statements.at(-1)?.kind, 'production_pending', wait);
    assert.match(u.statements.at(-1).detail, /, and that request was not accepted: the hosting provider answered HTTP 503\.$/, wait);
  }
});

test('release: a required run that has not started is waited for only so long, then named with what can hold it', async () => {
  for (const status of ['queued', 'pending', 'requested']) {
    const w = await requestedThenMoved();
    w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
      'migrate.yml': [{status, conclusion: null, created_at: new Date(w.clock() - RELEASE_POLICY.impedimentAfterSeconds * 1000).toISOString()}]};
    await w.tick();
    assert.deepEqual(unverifiedStatements(w), [], status + ': not after exactly impedimentAfterSeconds');
    await w.tick();
    const [held] = unverifiedStatements(w);
    assert.match(held?.detail ?? '', new RegExp(`its production migration run (\\S+) has not started since \\S+ \\(${status}\\): another run of its `
      + 'concurrency group, a runner, or an approval of the production environment can hold it\\.$'), status);
    const url = /production migration run (\S+) has not started/.exec(held.detail)[1];
    assert.equal(held.action, `Approve, cancel or rerun what holds the production migration run ${url}; the release continues once it succeeded.`, status);
    assert.equal(w.hookCalls.length, 1, status);
  }
  // A run in progress ends by itself (its job timeouts end it): pending however long it runs.
  const running = await requestedThenMoved();
  running.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
    'migrate.yml': [{status: 'in_progress', conclusion: null, created_at: new Date(running.clock() - 13 * 24 * 3600e3).toISOString()}]};
  await running.tick();
  assert.deepEqual(unverifiedStatements(running), []);
});

test('release: the production timeout names the default-branch head, and doing what it says completes the release', async () => {
  for (const make of [() => world(), hooked]) {
    const w = make();
    await toAwaitingProduction(w);
    w.head = LATER;
    w.mainRuns[LATER] = checked(LATER);
    await w.tick();
    w.advance(RELEASE_POLICY.production.timeoutSeconds);
    await w.tick();
    assert.deepEqual([w.row.state, w.row.failure_reason], ['failed', 'production_deployment_timeout']);
    assert.ok(w.published.at(-1).endsWith(`Minimum action: ${timeoutAction(REPO, INTEGRATION)}`));
    // As project_release_retry does for a release that failed while awaiting production.
    const retry = () => Object.assign(w.row, {state: 'awaiting_production', state_since: new Date(w.clock()).toISOString(), closed_at: null,
      failure_reason: null, impediment: null, acceptance_attempts: 0, production_url: null, production_commit: null, live_acceptance: null});
    const calls = w.hookCalls.length;
    retry();
    await w.tick();
    if (make === hooked) assert.equal(w.hookCalls.at(-1).head, LATER, 'a retried release requests the verified head again by itself');
    else assert.equal(w.hookCalls.length, calls);
    w.env.VERCEL_GIT_COMMIT_SHA = LATER;
    await w.tick();
    assert.equal(w.row.state, 'live_verifying');
    await w.until('released');
  }
});

test('release: a statement that needs nobody names no commit in what it says follows', async () => {
  const seen = [];
  // A requested build that is awaited.
  const a = hooked();
  await toAwaitingProduction(a);
  await a.tick();
  a.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await a.tick();
  await a.tick();
  seen.push(...pendingStatements(a));
  // Checks still running past the notice period; another release merging; production running a head whose checks run.
  const b = await requestedThenMoved();
  b.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  b.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await b.tick();
  seen.push(...pendingStatements(b));
  const c = hooked();
  await toAwaitingProduction(c);
  c.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  c.siblings = [{id: randomUUID(), state: 'live_verifying', production_request_head: null, production_requested_at: null}];
  await c.tick();
  seen.push(...pendingStatements(c));
  const d = await requestedThenMoved();
  d.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  d.env.VERCEL_GIT_COMMIT_SHA = LATER;
  d.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await d.tick();
  seen.push(...pendingStatements(d));
  // An accepted request that resolves a statement that needed a person.
  const e = await requestedThenMoved();
  e.mainRuns[LATER] = failedQualification(LATER);
  await e.tick();
  e.mainRuns[LATER] = checked(LATER);
  await e.tick();
  seen.push(...pendingStatements(e));
  assert.equal(seen.length, 5);
  for (const statement of seen) {
    assert.equal(namesCommit(statement.action), false, statement.action);
    assert.ok(namesCommit(statement.detail), 'the detail says what was the case: ' + statement.detail);
  }
  // Still current after the head moved, the action stays true: production running a later verified head is the release.
  e.head = NEWER;
  e.mainRuns[NEWER] = checked(NEWER);
  for (let i = 0; i < 5; i++) await e.tick();
  assert.equal(e.row.impediment?.kind, 'production_pending');
  e.env.VERCEL_GIT_COMMIT_SHA = NEWER;
  await e.tick();
  assert.equal(e.row.state, 'live_verifying');
});

test('release: what the real code does is pinned (failed conclusions, a failing lookup, the grace and retry bounds, the policy)', async () => {
  // A migration or qualification run that ended without success blocks the head: no request.
  for (const conclusion of ['cancelled', 'timed_out', 'startup_failure', 'action_required']) {
    for (const workflow of ['ci.yml', 'migrate.yml']) {
      const w = await requestedThenMoved();
      w.mainRuns[LATER] = checked(LATER);
      w.mainRuns[LATER][workflow] = [{...w.mainRuns[LATER][workflow][0], conclusion}];
      await w.tick();
      assert.equal(w.hookCalls.length, 1, conclusion + ' ' + workflow);
      assert.equal(w.row.impediment?.kind, 'production_head_unverified', conclusion + ' ' + workflow);
      assert.match(w.row.impediment.detail, new RegExp(`concluded ${conclusion}`), conclusion + ' ' + workflow);
    }
  }
  // A sibling lookup that fails: nothing is requested, and the failing step is stated once.
  const s = hooked();
  await toAwaitingProduction(s);
  const failing = {deps: {siblingReleases: async () => { throw Error('Release state lookup failed: upstream'); }}};
  for (let i = 0; i < 45; i++) await s.tick(failing);
  assert.equal(s.hookCalls.length, 0);
  assert.deepEqual(s.statements.map(statement => statement.kind), ['release_step_error']);
  // A qualification not listed yet (within the grace) and a failed migration: the failure is stated at first sight.
  const x = await requestedThenMoved();
  x.mainRuns[LATER] = {'migrate.yml': [{status: 'completed', conclusion: 'failure'}]};
  await x.tick();
  assert.equal(unverifiedStatements(x).length, 1);
  assert.match(unverifiedStatements(x)[0].detail, /production migration run \S+ concluded failure\. Also still running or not yet started: no qualification run/);
  // An unverified head is not stated again when one of its pending runs finishes.
  const p = await requestedThenMoved();
  p.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'failure', jobs: passedGate(LATER)}], 'migrate.yml': [{status: 'in_progress', conclusion: null}]};
  await p.tick();
  const stated = p.statements.length;
  Object.assign(p.mainRuns[LATER]['migrate.yml'][0], {status: 'completed', conclusion: 'success'});
  await p.tick();
  assert.equal(p.statements.length, stated);
  // The grace of a missing run ends exactly checkGraceSeconds after the head was first seen.
  const g = await requestedThenMoved();
  g.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}]};
  await g.tick();
  g.advance(RELEASE_POLICY.production.checkGraceSeconds - 60);
  assert.equal(g.clock() - Date.parse(g.row.production_head_seen_at), RELEASE_POLICY.production.checkGraceSeconds * 1000);
  await g.tick();
  assert.deepEqual(unverifiedStatements(g), [], 'still within the grace at exactly checkGraceSeconds');
  await g.tick();
  assert.equal(unverifiedStatements(g).length, 1, 'stated once the grace has passed');
  // The same head is requested again exactly when the retry interval has passed, not a moment before.
  for (const [early, requested] of [[1, 1], [0, 2]]) {
    const r = hooked();
    await toAwaitingProduction(r);
    await r.tick();
    r.advance(RELEASE_POLICY.production.requestRetrySeconds - 60 - early);
    assert.equal(r.clock() - Date.parse(r.row.production_requested_at), (RELEASE_POLICY.production.requestRetrySeconds - early) * 1000);
    await r.tick();
    assert.equal(r.hookCalls.length, requested, `${early} s before the retry interval passed`);
  }
  // The values of the production wait, as configured.
  assert.deepEqual({...RELEASE_POLICY.production}, {noticeSeconds: 6 * 3600, slowAfterSeconds: 24 * 3600, timeoutSeconds: 14 * 24 * 3600,
    requestRetrySeconds: 15 * 60, requestRetryMaxSeconds: 2 * 3600, requestLimit: 500, checkGraceSeconds: 15 * 60});
  assert.deepEqual([RELEASE_POLICY.impedimentAfterSeconds, RELEASE_POLICY.pollSeconds.production, RELEASE_POLICY.pollSeconds.productionSlow,
    RELEASE_POLICY.pollSeconds.busy, RELEASE_POLICY.pollSeconds.error], [30 * 60, 120, 600, 20, 120]);
});

test('release: only a statement that asks a person to act stands; a failing step or a moot statement is replaced', async () => {
  // A failing step is stated, and replaced once the step runs again: here by the wait for the requested build.
  const s = hooked();
  await toAwaitingProduction(s);
  s.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await s.tick();
  assert.equal(s.hookCalls.length, 1);
  const getRef = s.gh.git.getRef;
  s.gh.git.getRef = async () => { throw Object.assign(Error('Server Error'), {status: 502}); };
  await s.tick();
  assert.equal(s.row.impediment?.kind, 'release_step_error');
  s.gh.git.getRef = getRef;
  await s.tick();
  assert.equal(s.hookCalls.length, 1, 'the requested build is awaited');
  assert.equal(s.row.impediment?.kind, 'production_pending');
  // A request for a person to deploy, made before the hook was usable, stands while the head's checks run once the hook
  // is configured (a production deployment brought it); the accepted request then resolves it at once.
  const o = world();
  await toAwaitingProduction(o);
  o.head = LATER;
  o.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  o.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await o.tick();
  assert.deepEqual([o.row.impediment?.kind, o.row.impediment?.key], ['production_deployment_pending', LATER]);
  const asked = o.statements.length;
  o.env.PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK = HOOK;
  for (let i = 0; i < 5; i++) await o.tick();
  assert.equal(o.statements.length, asked, 'no statement that needs nobody replaces it');
  assert.equal(o.hookCalls.length, 0);
  o.mainRuns[LATER] = checked(LATER);
  await o.tick();
  assert.equal(o.hookCalls.length, 1);
  assert.equal(o.row.impediment?.kind, 'production_pending');
  // A refused hook's statement stands when the next request is not accepted: nothing has shown that the hook works.
  const g = hooked();
  await toAwaitingProduction(g);
  g.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  g.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await g.tick();
  const refused = g.statements.at(-1);
  assert.deepEqual([refused.kind, refused.key], ['production_request_failed', INTEGRATION + 'gone']);
  g.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  g.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await g.tick();
  assert.deepEqual([g.hookCalls.length, g.row.production_request_outcome], [2, 'down']);
  assert.equal(g.statements.at(-1), refused, 'the refused hook is still what is stated');
  // Production runs a head a person deployed while the hook is refused: a correction it needs is for a person to deploy.
  const p = hooked();
  await toAwaitingProduction(p);
  p.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await p.tick();
  p.head = LATER;
  p.env.VERCEL_GIT_COMMIT_SHA = LATER;
  p.mainRuns[LATER] = failedQualification(LATER);
  await p.tick();
  assert.match(p.row.impediment?.detail ?? '', new RegExp(`^Production runs ${LATER}, the default-branch head, which contains the merge ${INTEGRATION} but is not verified`));
  assert.match(p.row.impediment.minimumAction, new RegExp(`^Correct the default branch of ${REPO}, then deploy exactly that corrected head to production`));
});

test('release: what is said of a request and of production is exact (a thrown call, the outage bound, a head without the merge)', async () => {
  // A hook call that throws: its error name says how it went, and only a plain name is repeated.
  for (const [thrown, how] of [
    [new TypeError('fetch failed'), 'the request got no answer (TypeError); the provider may still have started a build'],
    [Object.assign(Error('refused'), {name: 'Not a name ' + HOOK}), 'the request got no answer (no response); the provider may still have started a build']]) {
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookThrows = thrown;
    const stated = w.statements.length;
    for (const end = w.clock() + 9 * 3600e3; w.clock() < end && w.statements.length === stated;) await w.tick();
    assert.deepEqual([w.row.impediment?.kind, w.row.impediment?.key], ['production_request_failed', 'down'], how);
    assert.match(w.row.impediment.detail, new RegExp(`could not be requested: ${how.replace(/[()]/g, '\\$&')}\\. No request`), how);
  }
  // An outage is stated only once more than the notice period passed since no request was accepted: a request of a new
  // head at exactly that time is not one yet.
  const o = hooked();
  await toAwaitingProduction(o);
  o.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  await o.tick();
  const since = Date.parse(o.row.production_unanswered_since), notice = RELEASE_POLICY.production.noticeSeconds * 1000;
  while (o.clock() < since + notice) await o.tick();
  assert.equal(o.clock(), since + notice);
  o.head = NEWER;
  o.mainRuns[NEWER] = checked(NEWER);
  await o.tick();
  assert.equal(o.hookCalls.at(-1).head, NEWER);
  assert.notEqual(o.row.impediment?.key, 'down', 'not at exactly noticeSeconds');
  o.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await o.tick();
  assert.deepEqual([o.row.impediment?.kind, o.row.impediment?.key], ['production_request_failed', 'down']);
  // Production runs a default-branch head that does not contain the merge: it is never said to contain it.
  const m = hooked();
  await toAwaitingProduction(m);
  m.head = MOVED;
  m.env.VERCEL_GIT_COMMIT_SHA = MOVED;
  m.mainRuns[MOVED] = checked(MOVED);
  await m.tick();
  assert.equal(m.hookCalls.length, 0);
  assert.equal(m.row.impediment?.kind, 'production_head_unverified');
  assert.match(m.row.impediment.detail, new RegExp(`${MOVED} does not contain the merge commit ${INTEGRATION}`));
  assert.doesNotMatch(m.row.impediment.detail, /which contains the merge/);
  // What follows the wait while production runs a head whose checks still run.
  const c = await requestedThenMoved();
  c.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  c.env.VERCEL_GIT_COMMIT_SHA = LATER;
  c.mainRuns[LATER] = {'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'completed', conclusion: 'success'}]};
  await c.tick();
  assert.equal(c.row.impediment?.kind, 'production_pending');
  assert.equal(c.row.impediment.minimumAction, 'No action is needed: the release continues once production runs a verified default-branch head that '
    + `contains the merge. If production builds of ${REPO} fail, or are not given the production domain (for example after a rollback at the hosting `
    + 'provider), correct that there.');
  // A run held without starting is stated once: a change of its status alone is not a changed cause.
  const h = await requestedThenMoved();
  h.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
    'migrate.yml': [{status: 'queued', conclusion: null, created_at: new Date(h.clock() - (RELEASE_POLICY.impedimentAfterSeconds + 60) * 1000).toISOString()}]};
  await h.tick();
  assert.equal(unverifiedStatements(h).length, 1);
  h.mainRuns[LATER]['migrate.yml'][0].status = 'pending';
  await h.tick();
  assert.equal(unverifiedStatements(h).length, 1);
  // A hook value pasted with a byte-order mark or a no-break space around it is the same hook.
  assert.equal(releaseProductionHook({PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: '\ufeff' + HOOK + '\u00a0'}), HOOK);
});

test('release: a head whose website review alone is still to succeed is neither deployed nor requested, and every action names that review', async () => {
  // Its qualification (with the gate job of that commit) and production migration succeeded; its website review (a push run) has not.
  const reviewing = (head, repo) => Object.fromEntries(Object.entries({...checked(head), 'website-reviews.yml': [{status: 'in_progress', conclusion: null}]})
    .map(([file, runs]) => [file, runs.map(run => repo ? {...run, repo} : run)]));
  const review = w => w.mainRuns[LATER]['website-reviews.yml'];
  const fail = w => Object.assign(review(w)[0], {status: 'completed', conclusion: 'failure'});
  const notFinished = /its website review run \S+ has not finished \(in_progress\)/;

  // Without a hook: the person is asked to deploy the head only once its website review succeeded too.
  const o = world();
  await toAwaitingProduction(o);
  assert.ok(o.published.at(-1).includes(`or, if the branch moved on, of its newer head, which contains it, ${once("that head's")}. I hold no deployment credential`));
  o.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  o.head = LATER;
  o.mainRuns[LATER] = reviewing(LATER);
  await o.tick();
  assert.deepEqual([o.row.impediment?.kind, o.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.match(o.row.impediment.detail, new RegExp(`the default-branch head is ${LATER}, whose checks are still running or not yet started: ${notFinished.source}\\. Production`));
  assert.equal(o.row.impediment.minimumAction, deployAction(REPO, LATER));
  // It fails: the head is to be corrected, and the corrected head deployed once its website review succeeded too.
  fail(o);
  await o.tick();
  assert.equal(o.row.impediment?.kind, 'production_head_unverified');
  assert.match(o.row.impediment.detail, new RegExp(`the default-branch head ${LATER} is not verified: its website review run \\S+ concluded failure\\.$`));
  assert.equal(o.row.impediment.minimumAction, operatorCorrect(REPO));
  // Its website review passed on a rerun (the newest run decides): now it is to be deployed as it is, and once deployed it is the release.
  review(o).push({status: 'completed', conclusion: 'success'});
  await o.tick();
  assert.deepEqual([o.row.impediment?.kind, o.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.match(o.row.impediment.minimumAction, new RegExp(`^Deploy exactly the default-branch head of ${REPO} \\(${LATER}\\) to production\\. Until then`));
  o.env.VERCEL_GIT_COMMIT_SHA = LATER;
  await o.tick();
  assert.equal(o.row.state, 'live_verifying');

  // With the hook: nothing is requested while the website review runs, and the wait says that the release requests the
  // head once its website review succeeded too; a failure asks for a correction that names it.
  const h = await requestedThenMoved();
  assert.ok(h.published.some(text => text.includes(`through the deploy hook of the production runtime, a newer head only ${once('its')}; nobody needs to deploy.`)));
  h.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  h.mainRuns[LATER] = reviewing(LATER);
  for (let i = 0; i < 30; i++) await h.tick();
  assert.deepEqual(h.hookCalls.map(call => call.head), [INTEGRATION], 'no request while its website review runs');
  assert.equal(h.row.impediment?.kind, 'production_pending');
  assert.match(h.row.impediment.detail, new RegExp(`${LATER} is not requested yet: its checks are still running or not yet started: ${notFinished.source}\\.$`));
  assert.equal(h.row.impediment.minimumAction, checksPending(REPO));
  fail(h);
  await h.tick();
  assert.equal(h.row.impediment?.kind, 'production_head_unverified');
  assert.match(h.row.impediment.detail, /: its website review run \S+ concluded failure\.$/);
  assert.equal(h.row.impediment.minimumAction, hookCorrect(REPO, INTEGRATION));
  review(h).push({status: 'completed', conclusion: 'success'});
  await h.tick();
  assert.deepEqual(h.hookCalls.map(call => call.head), [INTEGRATION, LATER], 'requested at once once its website review succeeded');

  // A refused hook: the person is asked the same as without a hook.
  const g = hooked();
  await toAwaitingProduction(g);
  g.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await g.tick();
  g.head = LATER;
  g.mainRuns[LATER] = reviewing(LATER);
  await g.tick();
  assert.deepEqual([g.row.impediment?.kind, g.row.impediment?.key], ['production_deployment_pending', LATER]);
  assert.match(g.row.impediment.detail, new RegExp(`${notFinished.source}\\. The hosting provider refused the deploy hook at the last request`));
  assert.equal(g.row.impediment.minimumAction, deployAction(REPO, LATER));
  fail(g);
  await g.tick();
  assert.deepEqual([g.row.impediment?.kind, g.row.impediment?.minimumAction], ['production_head_unverified', operatorCorrect(REPO)]);
  assert.deepEqual(g.hookCalls.map(call => call.head), [INTEGRATION]);

  // At the request limit.
  const l = hooked();
  await toAwaitingProduction(l);
  l.row.production_requests = RELEASE_POLICY.production.requestLimit;
  l.head = LATER;
  l.mainRuns[LATER] = reviewing(LATER);
  await l.tick();
  assert.deepEqual([l.row.impediment?.kind, l.row.impediment?.key, l.row.impediment?.minimumAction], ['production_request_limit', LATER, limitAction(REPO, LATER)]);
  assert.equal(l.hookCalls.length, 0);

  // An outage stated before the head moved stays the statement; its action, about whatever head is current, names the
  // website review, which the new head still waits for, and that head is not requested.
  const d = hooked();
  await toAwaitingProduction(d);
  d.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  for (const end = d.clock() + 9 * 3600e3; d.clock() < end && d.row.impediment?.key !== 'down';) await d.tick();
  const outage = d.statements.at(-1);
  assert.deepEqual([outage.kind, outage.key, outage.action], ['production_request_failed', 'down', outageAction(REPO)]);
  d.head = LATER;
  d.mainRuns[LATER] = reviewing(LATER);
  for (let i = 0; i < 30; i++) await d.tick();
  assert.equal(d.statements.at(-1), outage);
  assert.equal(d.hookCalls.filter(call => call.head === LATER).length, 0);

  // The production timeout while it runs.
  const t = world();
  await toAwaitingProduction(t);
  t.head = LATER;
  t.mainRuns[LATER] = reviewing(LATER);
  await t.tick();
  t.advance(RELEASE_POLICY.production.timeoutSeconds);
  await t.tick();
  assert.deepEqual([t.row.state, t.row.failure_reason], ['failed', 'production_deployment_timeout']);
  assert.ok(t.published.at(-1).endsWith(`Minimum action: ${timeoutAction(REPO, INTEGRATION)}`));

  // For the longest repository name, every one of these actions is stored and published whole, within what the project note holds.
  const whole = [], stated = (w, action) => whole.push([w.statements.at(-1).action, w.published.at(-1), action]);
  for (const withHook of [false, true]) {
    const long = awaitingWorld(LONG_REPO, withHook ? {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK} : {});
    long.advance(RELEASE_POLICY.production.noticeSeconds + 1);
    long.head = LATER;
    long.mainRuns[LATER] = reviewing(LATER, LONG_REPO);
    await long.tick();
    stated(long, withHook ? checksPending(LONG_REPO) : deployAction(LONG_REPO, LATER));
    fail(long);
    await long.tick();
    stated(long, withHook ? hookCorrect(LONG_REPO, INTEGRATION) : operatorCorrect(LONG_REPO));
    assert.equal(long.hookCalls.length, 0);
  }
  const limited = awaitingWorld(LONG_REPO, {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK});
  limited.row.production_requests = RELEASE_POLICY.production.requestLimit;
  limited.head = LATER;
  limited.mainRuns[LATER] = reviewing(LATER, LONG_REPO);
  await limited.tick();
  stated(limited, limitAction(LONG_REPO, LATER));
  assert.equal(whole.length, 5);
  for (const [stored, published, action] of whole) {
    assert.ok(action.length <= NOTE_ACTION, String(action.length));
    assert.equal(stored, action);
    assert.ok(published.includes(`Minimum action: ${action}\n\n`), action.slice(0, 80));
  }
  const expired = awaitingWorld(LONG_REPO);
  expired.advance(RELEASE_POLICY.production.timeoutSeconds + 1);
  await expired.tick();
  assert.equal(expired.row.failure_reason, 'production_deployment_timeout');
  assert.ok(timeoutAction(LONG_REPO, INTEGRATION).length <= NOTE_ACTION);
  assert.ok(expired.published.at(-1).endsWith(`Minimum action: ${timeoutAction(LONG_REPO, INTEGRATION)}`));
  assert.ok(outageAction(LONG_REPO).length <= NOTE_ACTION);
});

// Runs of the given workflows as runs of `repository`; the current statement as its kind and key.
const runsOf = (repository, runs) => Object.fromEntries(Object.entries(runs).map(([file, list]) => [file, list.map(run => ({...run, repo: repository}))]));
const current = w => [w.row.impediment?.kind, w.row.impediment?.key];
const RUNNING = () => ({'ci.yml': [{status: 'in_progress', conclusion: null}], 'migrate.yml': [{status: 'in_progress', conclusion: null}]});
const REFUSED = 'The hosting provider refused the deploy hook at the last request, so the release cannot request the build itself.';

test('release: a statement that asks a person to act about an earlier head is replaced at once when the default branch moved on, once per move', async () => {
  // The hook was refused, the next requests get no answer, then a head is pushed (within the notice period and after it).
  for (const pushAt of [0, RELEASE_POLICY.production.noticeSeconds]) {
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
    await w.tick();
    w.hookAnswer = {ok: false, status: null, reason: 'The deploy hook could not be reached (TimeoutError)', error: 'TimeoutError'};
    for (const end = w.clock() + (pushAt + 1200) * 1000; w.clock() < end;) await w.tick();
    assert.deepEqual([w.row.production_request_outcome, ...current(w)], ['down', 'production_request_failed', INTEGRATION + 'gone'], String(pushAt));
    const before = w.statements.length;
    w.head = NEWER;
    w.mainRuns[NEWER] = RUNNING();
    await w.tick();
    // At once: what holds for the new head. While its checks run that needs nobody, unless no request was accepted for
    // the notice period by then: then it is that outage, which names the last request and no request of the new head.
    if (pushAt) {
      assert.ok(Date.parse(w.row.production_unanswered_since) + RELEASE_POLICY.production.noticeSeconds * 1000 < w.clock());
      assert.deepEqual(current(w), ['production_request_failed', 'down']);
      assert.equal(w.row.impediment.minimumAction, outageAction(REPO));
      assert.ok(w.row.impediment.detail.startsWith(`No request of the deploy hook was accepted since ${w.row.production_unanswered_since}; the last request, `
        + `for ${INTEGRATION}, was at ${w.row.production_requested_at}, and the release keeps requesting the build by itself. Production runs ${BASE}; the `
        + `production build of the default-branch head ${NEWER} is not requested yet: its checks are still running or not yet started: `), w.row.impediment.detail);
    } else {
      assert.deepEqual(current(w), ['production_pending', undefined]);
      assert.equal(w.row.impediment.minimumAction, checksPending(REPO));
    }
    for (let i = 0; i < 40; i++) await w.tick();
    w.mainRuns[NEWER] = checked(NEWER);
    for (let i = 0; i < 30; i++) await w.tick();
    assert.ok(w.hookCalls.some(call => call.head === NEWER), String(pushAt));
    // Nothing more while the head stays: after the notice period the requests of the new head are the same outage.
    assert.deepEqual(w.statements.slice(before).map(statement => [statement.kind, statement.key]),
      [pushAt ? ['production_request_failed', 'down'] : ['production_pending', undefined]], String(pushAt));
  }

  // Without a hook: the release asked to deploy a head; the default branch moves on to a head whose checks run.
  const o = world();
  await toAwaitingProduction(o);
  o.head = LATER;
  o.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}], 'migrate.yml': [{status: 'waiting', conclusion: null}]};
  for (let i = 0; i < 40; i++) await o.tick();
  assert.equal(o.row.impediment?.kind, 'production_head_unverified');
  Object.assign(o.mainRuns[LATER]['migrate.yml'][0], {status: 'completed', conclusion: 'success'});
  await o.tick();
  assert.deepEqual(current(o), ['production_deployment_pending', LATER]);
  const asked = o.statements.length;
  o.head = NEWER;
  o.mainRuns[NEWER] = RUNNING();
  await o.tick();
  assert.deepEqual(current(o), ['production_deployment_pending', NEWER]);
  assert.equal(o.row.impediment.minimumAction, deployAction(REPO, NEWER));
  assert.ok(o.row.impediment.detail.endsWith(` Production must run exactly the default-branch head ${NEWER} (it contains the merge ${INTEGRATION}).`),
    o.row.impediment.detail);
  for (let i = 0; i < 30; i++) await o.tick();
  o.mainRuns[NEWER] = checked(NEWER);
  for (let i = 0; i < 30; i++) await o.tick();
  assert.equal(o.statements.length, asked + 1, 'one statement for one move');

  // With a usable hook: a head without runs was to be corrected; the default branch moves on to a head whose checks run.
  const h = await requestedThenMoved();
  for (let i = 0; i < 20; i++) await h.tick();
  assert.equal(h.row.impediment?.kind, 'production_head_unverified');
  assert.equal(h.row.impediment.key.slice(0, 40), LATER);
  const stated = h.statements.length;
  h.head = NEWER;
  h.mainRuns[NEWER] = RUNNING();
  await h.tick();
  assert.deepEqual(current(h), ['production_pending', undefined]);
  assert.equal(h.row.impediment.minimumAction, checksPending(REPO));
  for (let i = 0; i < 40; i++) await h.tick();
  h.mainRuns[NEWER] = checked(NEWER);
  for (let i = 0; i < 5; i++) await h.tick();
  assert.equal(h.hookCalls.at(-1).head, NEWER);
  assert.equal(h.statements.length, stated + 1, 'one statement for one move');

  // Production runs the new head while its checks run: nobody needs to act, said at once.
  const p = world();
  await toAwaitingProduction(p);
  p.head = LATER;
  p.mainRuns[LATER] = failedQualification(LATER);
  await p.tick();
  assert.equal(p.row.impediment?.kind, 'production_head_unverified');
  p.head = NEWER;
  p.env.VERCEL_GIT_COMMIT_SHA = NEWER;
  p.mainRuns[NEWER] = RUNNING();
  await p.tick();
  assert.deepEqual(current(p), ['production_pending', undefined]);
  assert.match(p.row.impediment.detail, new RegExp(`^Production runs ${NEWER}, the default-branch head, which contains the merge ${INTEGRATION}; its checks are `));
  const quiet = p.statements.length;
  for (let i = 0; i < 10; i++) await p.tick();
  assert.equal(p.statements.length, quiet);

  // The head moves back to the one whose build was just requested: the wait for that build, with how that request went.
  for (const answer of [null, {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'}]) {
    const b = hooked();
    await toAwaitingProduction(b);
    b.hookAnswer = answer;
    await b.tick();
    b.hookAnswer = null;
    b.head = LATER;
    b.mainRuns[LATER] = failedQualification(LATER);
    await b.tick();
    assert.equal(b.row.impediment?.kind, 'production_head_unverified');
    b.head = INTEGRATION;
    await b.tick();
    assert.equal(b.hookCalls.length, 1, 'awaited within the retry interval');
    assert.deepEqual(current(b), ['production_pending', undefined]);
    assert.match(b.row.impediment.detail, new RegExp(`the default-branch head is ${INTEGRATION}\\. Its production build was requested 1 time, most recently at \\S+${
      answer ? ', and that request was not accepted' : ''}\\.$`));
  }
  // The same after a refused hook: the request to deploy that head, with the refusal.
  const n = hooked();
  await toAwaitingProduction(n);
  n.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await n.tick();
  n.head = LATER;
  n.mainRuns[LATER] = failedQualification(LATER);
  await n.tick();
  assert.equal(n.row.impediment?.kind, 'production_head_unverified');
  n.head = INTEGRATION;
  await n.tick();
  assert.equal(n.hookCalls.length, 1, 'awaited within the retry interval');
  assert.deepEqual(current(n), ['production_deployment_pending', INTEGRATION]);
  assert.equal(n.row.impediment.detail, `Production runs ${BASE}; the default-branch head is ${INTEGRATION}, which is verified. ${REFUSED} Production must run exactly `
    + `${INTEGRATION}.`);

  // The head moves on to one whose checks already succeeded, and its first request is not accepted either: what holds
  // for that head, at once (the outage has not lasted the notice period).
  const v = hooked();
  await toAwaitingProduction(v);
  v.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await v.tick();
  v.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  v.advance(RELEASE_POLICY.production.requestRetrySeconds);
  await v.tick();
  assert.deepEqual([v.hookCalls.length, v.row.production_request_outcome, ...current(v)], [2, 'down', 'production_request_failed', INTEGRATION + 'gone']);
  v.head = NEWER;
  v.mainRuns[NEWER] = checked(NEWER);
  await v.tick();
  assert.deepEqual([v.hookCalls.length, v.hookCalls.at(-1).head], [3, NEWER]);
  assert.deepEqual(current(v), ['production_pending', undefined]);
  assert.match(v.row.impediment.detail, /most recently now, and that request was not accepted: the hosting provider answered HTTP 503\.$/);

  // While another release merges: the wait for it, at once.
  const s = await requestedThenMoved();
  s.mainRuns[LATER] = failedQualification(LATER);
  await s.tick();
  s.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  s.head = NEWER;
  await s.tick();
  assert.deepEqual(current(s), ['production_pending', undefined]);
  assert.match(s.row.impediment.detail, /Another release of acme\/widgets is merging/);
  const waiting = s.statements.length;
  for (let i = 0; i < 5; i++) await s.tick();
  assert.equal(s.statements.length, waiting);
});

test('release: an outage is a run of requests that are not accepted without a longer gap than the retry interval allows; after one it starts anew', async () => {
  // A request gets no answer; the head then fails its checks for eight hours, so nothing is requested; a corrected
  // head's first request is not accepted either. That is a new outage: nobody is asked to act yet.
  const w = hooked();
  await toAwaitingProduction(w);
  w.hookAnswer = {ok: false, status: null, reason: 'The deploy hook could not be reached (TimeoutError)', error: 'TimeoutError'};
  await w.tick();
  assert.ok(w.row.production_unanswered_since);
  w.hookAnswer = null;
  w.head = LATER;
  w.mainRuns[LATER] = failedQualification(LATER);
  for (const end = w.clock() + 8 * 3600e3; w.clock() < end;) await w.tick();
  assert.equal(w.hookCalls.length, 1);
  w.head = NEWER;
  w.mainRuns[NEWER] = checked(NEWER);
  w.hookAnswer = {ok: false, status: 502, reason: 'The deploy hook answered HTTP 502'};
  const start = new Date(w.clock()).toISOString();
  await w.tick();
  assert.deepEqual([w.hookCalls.at(-1).head, w.productionRequests.at(-1).restart, w.row.production_unanswered_since], [NEWER, true, start]);
  assert.deepEqual(current(w), ['production_pending', undefined]);
  assert.match(w.row.impediment.detail, /most recently now, and that request was not accepted: the hosting provider answered HTTP 502\.$/);
  // It is stated once its requests, none further apart than that, span the notice period.
  const from = w.productionRequests.length;
  for (const end = w.clock() + 9 * 3600e3; w.clock() < end && w.row.impediment?.key !== 'down';) await w.tick();
  assert.deepEqual(current(w), ['production_request_failed', 'down']);
  assert.equal(w.row.production_unanswered_since, start);
  assert.ok(w.statements.at(-1).at - Date.parse(start) > RELEASE_POLICY.production.noticeSeconds * 1000);
  assert.ok(w.productionRequests.length - from >= 4);
  assert.deepEqual(w.productionRequests.slice(from).filter(answer => 'restart' in answer), []);
  // Only the answer carries restart; a request never does (the database refuses it, and the release could then never
  // request the build again).
  assert.deepEqual(w.requesting.map(request => Object.keys(request).sort().join()), w.requesting.map(() => 'at,head,outcome'));
  // The gap: longer than the longest retry interval and the slowest production poll (both policy values), not one second less.
  for (const policy of [undefined, {production: {...RELEASE_POLICY.production, requestRetryMaxSeconds: 3 * 3600},
    pollSeconds: {...RELEASE_POLICY.pollSeconds, production: 1200, productionSlow: 900}}]) {
    const values = {...RELEASE_POLICY, ...policy};
    const gap = values.production.requestRetryMaxSeconds + Math.max(values.pollSeconds.production, values.pollSeconds.productionSlow);
    for (const [late, restarted] of [[0, false], [1, true]]) {
      const g = hooked();
      await toAwaitingProduction(g);
      g.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
      await g.tick({policy});
      const since = g.row.production_unanswered_since, requested = Date.parse(g.row.production_requested_at);
      g.advance((requested + (gap + late) * 1000 - g.clock()) / 1000);
      await g.tick({policy});
      assert.equal(g.hookCalls.length, 2, `${gap} ${late}`);
      assert.equal('restart' in g.productionRequests.at(-1), restarted, `${gap} ${late}`);
      assert.deepEqual(g.requesting.map(request => Object.keys(request).sort().join()), ['at,head,outcome', 'at,head,outcome'], `${gap} ${late}`);
      assert.equal(g.row.production_unanswered_since, restarted ? new Date(requested + (gap + late) * 1000).toISOString() : since, `${gap} ${late}`);
    }
  }
  // A refused hook after such a gap starts no outage: its answer is recorded without restart, and stated at once.
  const r = hooked();
  await toAwaitingProduction(r);
  r.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  await r.tick();
  const gap = RELEASE_POLICY.production.requestRetryMaxSeconds + Math.max(RELEASE_POLICY.pollSeconds.production, RELEASE_POLICY.pollSeconds.productionSlow);
  r.advance((Date.parse(r.row.production_requested_at) + (gap + 1) * 1000 - r.clock()) / 1000);
  r.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await r.tick();
  assert.equal(r.hookCalls.length, 2);
  assert.deepEqual([r.productionRequests.at(-1).refusal, 'restart' in r.productionRequests.at(-1), r.row.production_unanswered_since], ['gone', false, null]);
  assert.deepEqual(current(r), ['production_request_failed', INTEGRATION + 'gone']);
});

test('release: a required run that is run again is measured from the start of its new attempt', async () => {
  // GitHub keeps the id and the creation time of a run that is run again, and sets its start time anew.
  for (const make of [requestedThenMoved, async () => { const w = world(); await toAwaitingProduction(w); w.head = LATER; return w; }]) {
    const w = await make();
    const created = new Date(w.clock() - 2 * 24 * 3600e3).toISOString(), started = new Date(w.clock()).toISOString();
    w.mainRuns[LATER] = {'ci.yml': [{status: 'completed', conclusion: 'success', jobs: passedGate(LATER)}],
      'migrate.yml': [{status: 'queued', conclusion: null, created_at: created, run_started_at: started}]};
    await w.tick();
    w.advance(RELEASE_POLICY.impedimentAfterSeconds - 60);
    await w.tick();
    assert.deepEqual(unverifiedStatements(w), [], 'not held until impedimentAfterSeconds after its new start');
    await w.tick();
    const [held] = unverifiedStatements(w);
    assert.match(held?.detail ?? '', new RegExp(`its production migration run \\S+ has not started since ${started} \\(queued\\): another run`));
  }
});

test('release: a request to deploy names exactly the commit that production must run', async () => {
  // Without a hook, the merge itself; then the default-branch head it moved on to, which contains the merge.
  const o = world();
  await toAwaitingProduction(o);
  o.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  await o.tick();
  assert.deepEqual(current(o), ['production_deployment_pending', INTEGRATION]);
  assert.equal(o.row.impediment.detail, `Production runs ${BASE}; the default-branch head is ${INTEGRATION}, which is verified. Production must run `
    + `exactly ${INTEGRATION}.`);
  o.head = LATER;
  o.mainRuns[LATER] = checked(LATER);
  await o.tick();
  assert.deepEqual(current(o), ['production_deployment_pending', LATER]);
  assert.equal(o.row.impediment.detail, `Production runs ${BASE}; the default-branch head is ${LATER}, which is verified. Production must run exactly `
    + `the default-branch head ${LATER} (it contains the merge ${INTEGRATION}).`);
  // A refused hook: the merge, whose build it requested; then, while another release merges, the head it moved on to.
  const g = hooked();
  await toAwaitingProduction(g);
  g.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await g.tick();
  g.row.impediment = null;
  await g.tick();
  assert.deepEqual(current(g), ['production_deployment_pending', INTEGRATION]);
  assert.equal(g.row.impediment.detail, `Production runs ${BASE}; the default-branch head is ${INTEGRATION}, which is verified. ${REFUSED} Production must `
    + `run exactly ${INTEGRATION}.`);
  g.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  g.head = LATER;
  await g.tick();
  assert.deepEqual(current(g), ['production_deployment_pending', LATER]);
  assert.equal(g.row.impediment.detail, `Production runs ${BASE}; the default-branch head is ${LATER}. ${REFUSED} Production must run exactly the `
    + `default-branch head ${LATER} (it contains the merge ${INTEGRATION}).`);
  assert.equal(g.row.impediment.minimumAction, deployAction(REPO, LATER));
  // And while that head's checks run.
  g.siblings = [];
  g.head = NEWER;
  g.mainRuns[NEWER] = RUNNING();
  await g.tick();
  assert.deepEqual(current(g), ['production_deployment_pending', NEWER]);
  assert.ok(g.row.impediment.detail.endsWith(`. ${REFUSED} Production must run exactly the default-branch head ${NEWER} (it contains the merge ${INTEGRATION}).`),
    g.row.impediment.detail);
  assert.equal(g.hookCalls.length, 1);
});

test('release: an accepted request is recorded and resolves what was stated even when the head cannot be read again after it', async () => {
  const w = hooked();
  await toAwaitingProduction(w);
  w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await w.tick();
  assert.deepEqual(current(w), ['production_request_failed', INTEGRATION + 'gone']);
  w.hookAnswer = null;
  w.advance(RELEASE_POLICY.production.requestRetrySeconds);
  // Every read of the head before the call succeeds; the one after it fails.
  const getRef = w.gh.git.getRef, calls = w.hookCalls.length, from = w.events.length;
  w.gh.git.getRef = async args => { if (w.hookCalls.length > calls) throw Object.assign(Error('Server Error'), {status: 502}); return getRef(args); };
  await w.tick();
  w.gh.git.getRef = getRef;
  assert.equal(w.hookCalls.length, calls + 1);
  assert.equal(w.events.slice(from).filter(event => event === 'project_release_record:production_requested').length, 2, 'the request and its answer');
  assert.deepEqual([w.productionRequests.at(-1).outcome, w.productionRequests.at(-1).detail, w.row.production_request_outcome], ['requested', null, 'requested']);
  assert.deepEqual(current(w), ['production_pending', undefined]);
  assert.match(w.row.impediment.detail, /Its production build was requested \(2 times, most recently now\)\.$/);
});

test('release: every action stated while awaiting production fits the project note whole for the longest repository name', async () => {
  const hook = {PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK}, url = id => `https://github.com/${LONG_REPO}/actions/runs/${id}`;
  const actions = new Map();
  const keep = (name, w, kind) => {
    const statement = w.statements.at(-1);
    assert.equal(statement?.kind, kind, name);
    actions.set(name, [statement.action, w.published.at(-1)]);
  };
  // Two required runs missing and one that has not started; three that have not started; one missing and two that have not started.
  for (const [name, runs] of [
    ['all required', {'website-reviews.yml': [{id: 12345678901, status: 'queued', conclusion: null, html_url: url(12345678901)}]}],
    ['three held', {'ci.yml': [{id: 12345678902, status: 'queued', conclusion: null, html_url: url(12345678902)}],
      'migrate.yml': [{id: 12345678903, status: 'waiting', conclusion: null, html_url: url(12345678903)}],
      'website-reviews.yml': [{id: 12345678904, status: 'pending', conclusion: null, html_url: url(12345678904)}]}],
    ['one missing, two held', {'migrate.yml': [{id: 12345678905, status: 'queued', conclusion: null, html_url: url(12345678905)}],
      'website-reviews.yml': [{id: 12345678906, status: 'waiting', conclusion: null, html_url: url(12345678906)}]}]]) {
    const w = awaitingWorld(LONG_REPO, hook);
    w.head = LATER;
    w.mainRuns[LATER] = runsOf(LONG_REPO, runs);
    await w.tick();
    w.advance(Math.max(RELEASE_POLICY.production.checkGraceSeconds, RELEASE_POLICY.impedimentAfterSeconds));
    await w.tick();
    keep(name, w, 'production_head_unverified');
  }
  // A head to correct, with and without a hook.
  for (const [name, env] of [['correct, hook', hook], ['correct, no hook', {}]]) {
    const w = awaitingWorld(LONG_REPO, env);
    w.head = LATER;
    w.mainRuns[LATER] = runsOf(LONG_REPO, failedQualification(LATER));
    await w.tick();
    keep(name, w, 'production_head_unverified');
  }
  // Checks still running past the notice period (CHECKS); a head to deploy without a hook; the request limit.
  for (const [name, env, kind, setup] of [['checks', hook, 'production_pending'], ['deploy', {}, 'production_deployment_pending'],
    ['limit', hook, 'production_request_limit', w => { w.row.production_requests = RELEASE_POLICY.production.requestLimit; }]]) {
    const w = awaitingWorld(LONG_REPO, env);
    setup?.(w);
    w.advance(RELEASE_POLICY.production.noticeSeconds + 1);
    w.head = LATER;
    w.mainRuns[LATER] = runsOf(LONG_REPO, RUNNING());
    await w.tick();
    keep(name, w, kind);
  }
  // A refused hook, a head to deploy while it is refused, and an outage.
  const gone = awaitingWorld(LONG_REPO, hook);
  gone.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await gone.tick();
  keep('gone', gone, 'production_request_failed');
  gone.head = LATER;
  gone.mainRuns[LATER] = runsOf(LONG_REPO, RUNNING());
  await gone.tick();
  keep('deploy, refused', gone, 'production_deployment_pending');
  const down = awaitingWorld(LONG_REPO, hook);
  down.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  for (const end = down.clock() + 9 * 3600e3; down.clock() < end && down.row.impediment?.key !== 'down';) await down.tick();
  keep('outage', down, 'production_request_failed');
  // Waits that need nobody: another release merging, a requested build, production running a head whose checks run.
  const sibling = awaitingWorld(LONG_REPO, hook);
  sibling.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  sibling.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  await sibling.tick();
  keep('sibling', sibling, 'production_pending');
  const awaited = awaitingWorld(LONG_REPO, hook);
  awaited.row.awaiting_production_at = new Date(awaited.clock() - (RELEASE_POLICY.production.noticeSeconds + 1) * 1000).toISOString();
  await awaited.tick();
  await awaited.tick();
  keep('requested', awaited, 'production_pending');
  const runs = awaitingWorld(LONG_REPO, {...hook, VERCEL_GIT_COMMIT_SHA: LATER});
  runs.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  runs.head = LATER;
  runs.mainRuns[LATER] = runsOf(LONG_REPO, RUNNING());
  await runs.tick();
  keep('production runs it', runs, 'production_pending');
  // The production timeout.
  const expired = awaitingWorld(LONG_REPO);
  expired.advance(RELEASE_POLICY.production.timeoutSeconds + 1);
  await expired.tick();
  assert.equal(expired.row.failure_reason, 'production_deployment_timeout');
  actions.set('timeout', [timeoutAction(LONG_REPO, INTEGRATION), expired.published.at(-1) + '\n\n']);
  assert.equal(actions.size, 15);
  for (const [name, [action, published]] of actions) {
    assert.ok(action.length <= NOTE_ACTION, `${name}: ${action.length}`);
    assert.ok(published.includes(`Minimum action: ${action}\n\n`), name);
  }
});

test('release: the description of the release phase names every check of a head where it says when a head is deployed or requested', () => {
  const section = readFileSync('docs/developer-orchestrator/general-delivery.md', 'utf8').split('\n## 8. Release\n')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  assert.match(section, new RegExp("Every statement that asks a person to deploy a head, or says when the release requests one, names all of that head's own "
    + 'checks: its qualification \\(`ci\\.yml` with its `gate` job\\), its production migration \\(`migrate\\.yml`\\) and its website review '
    + '\\(`website-reviews\\.yml`, where a push run of it exists\\)\\. This includes the 14-day timeout and the message that starts the wait\\. '
    + 'A statement that named fewer would have a person deploy a head that the release then refuses, or say that the release requests a head '
    + 'that it does not request yet\\.'));
  // Where it gives the condition of a deployment, it gives the head's own checks, never a part of them.
  for (const condition of [/deploy exactly the corrected head once its own checks succeeded, and a new head is stated at once as `production_deployment_pending` \(deploy exactly that head once its own checks succeeded\)/,
    /the action to deploy exactly the default-branch head once its own checks succeeded\./,
    /with the action to correct the branch and then deploy exactly the corrected head once its own checks succeeded\)\. Otherwise it asks to deploy exactly the default-branch head \(`production_deployment_pending`, keyed by the head; while that head's checks still run, once they succeeded\)/])
    assert.match(section, condition);
  assert.doesNotMatch(section, /qualification and (?:the )?production migration succeeded/);
});

test('release: the description of the release phase says when a statement is replaced, when an outage starts anew, which head a person is asked to deploy while the hook is refused, from when a run is measured, and that every action fits the project note', () => {
  const section = readFileSync('docs/developer-orchestrator/general-delivery.md', 'utf8').split('\n## 8. Release\n')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  for (const sentence of [
    // A statement about an earlier head.
    'Once the default-branch head moved on from the head it is about, what holds for the new head is stated at once in its place, not after the notice '
      + 'period: the wait (or, while the hook is refused or without a hook, the request to deploy exactly that head; during an outage that lasted six hours, '
      + 'that outage, whose detail names the head and the time of the last request, and then what the release waits for). That replacement is made at most '
      + 'once per move; a head that does not move is not stated again.',
    // An outage.
    'Down (no answer, a timeout, 408, 429 or 5xx): the request was not accepted; recorded, not stated by itself; the release requests again by itself. '
      + 'Only when no request was accepted for six hours (`noticeSeconds`, counted from `production_unanswered_since`) is it stated',
    'An outage is a run of such requests none further apart than the longest retry interval and the slowest production poll (2 hours and 10 minutes, '
      + '`requestRetryMaxSeconds` and `pollSeconds.productionSlow`). It is measured until now, but never past that gap after its last request, so its '
      + "measure never becomes shorter and a stated outage is never taken back: after a longer gap without a request (while the head's checks failed, or "
      + 'another release merged), the next request that is not accepted starts a new outage (the release records it with `restart`) only if the outage had '
      + 'not lasted six hours by the end of that gap; otherwise that request continues it, and it ends only when a request is accepted or the hook is refused.',
    // A head asked for while the hook is refused.
    'and a new head is stated at once as `production_deployment_pending` (deploy exactly that head once its own checks succeeded). So it is while another '
      + 'release comes first, once the release found that the head contains the merge; a head without it is a head to correct.',
    'The other releases are looked at before the head, so their fast-forward and migration are never judged in between; while the hook is refused, only '
      + 'whether the head contains the merge is looked at then.',
    'since when no request was accepted (`production_unanswered_since`, the start of the current outage).',
    // A run that is run again.
    'after its latest attempt started (a run that is run again keeps its id and creation time, and its start time is set anew)',
    // The project note.
    'Every action fits the project note whole (`Release waiting (<kind>): ` and at most 600 characters of the action), also for the longest repository '
      + 'name GitHub allows: several runs that have not started are one action that names the first by its URL and the others by their ids, and a list of '
      + 'required actions names the commit once ("that commit" after it). The detail names each run by its URL, as far as its own bound of 900 characters allows.',
    // The commit production must run.
    'Its detail names the commit production must run: exactly that head (which contains the merge), or the merge itself while it is the head.',
  ]) assert.ok(section.includes(sentence), sentence);
  // After an HTTP status, no request is said to be unanswered.
  assert.doesNotMatch(section, /(?:was|were) not answered|no request was answered|answered no request/);
});

test('release: during an outage that lasted the notice period a statement about an earlier head is replaced by that outage, which a gap does not end', async () => {
  // How the outage names the last request when it is stated without one (in place of a statement about an earlier head).
  const named = w => `No request of the deploy hook was accepted since ${w.row.production_unanswered_since}; the last request, for `
    + `${w.row.production_request_head}, was at ${w.row.production_requested_at}, and the release keeps requesting the build by itself. `;
  // The provider accepts no request: the outage is stated once it lasted the notice period. A head whose qualification
  // failed is then stated in its place.
  const displaced = async () => {
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
    for (const end = w.clock() + 9 * 3600e3; w.clock() < end && w.row.impediment?.key !== 'down';) await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', 'down']);
    w.head = LATER;
    w.mainRuns[LATER] = failedQualification(LATER);
    await w.tick();
    assert.equal(w.row.impediment?.kind, 'production_head_unverified');
    return w;
  };
  // The default branch then moves on: to a head whose checks run, to a head while another release merges, or back to the
  // head whose build was just requested.
  for (const move of ['checks', 'sibling', 'back']) {
    const w = await displaced(), since = w.row.production_unanswered_since, before = w.statements.length, calls = w.hookCalls.length;
    if (move === 'back') w.head = INTEGRATION;
    else {
      w.head = NEWER;
      w.mainRuns[NEWER] = move === 'checks' ? RUNNING() : checked(NEWER);
      if (move === 'sibling') w.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
    }
    await w.tick();
    // At once, and as needing a person: the outage, never a wait that says no action is needed. No request was made, so
    // the detail names the last one and no request of the new head.
    assert.equal(w.hookCalls.length, calls, move);
    assert.deepEqual(current(w), ['production_request_failed', 'down'], move);
    assert.equal(w.row.impediment.minimumAction, outageAction(REPO), move);
    const wait = {
      checks: `Production runs ${BASE}; the production build of the default-branch head ${NEWER} is not requested yet: its checks are still running or not yet `
        + 'started: ',
      sibling: `Production runs ${BASE}; the default-branch head is ${NEWER}. Another release of ${REPO} is merging (its merge may land before its production `
        + 'migration ran), so this release requests it later.',
      back: `Production runs ${BASE}; the default-branch head is ${INTEGRATION}. Its production build was requested ${w.row.production_head_requests} times, most `
        + `recently at ${w.row.production_requested_at}, and that request was not accepted.`,
    }[move];
    assert.ok(w.row.impediment.detail.startsWith(named(w) + wait), move + ': ' + w.row.impediment.detail);
    // Then nothing more: the requests that follow, not accepted either, are the same outage, whichever head they are of.
    w.siblings = [];
    w.mainRuns[NEWER] = checked(NEWER);
    for (let i = 0; i < 180; i++) await w.tick();
    assert.ok(w.hookCalls.length > calls, move);
    assert.deepEqual(w.statements.slice(before).map(statement => [statement.kind, statement.key]), [['production_request_failed', 'down']], move);
    assert.equal(w.row.production_unanswered_since, since, move);
  }

  // A single request that was not accepted, then none for longer than an outage allows between two (the head failed its
  // checks): no outage lasted the notice period, so a head whose checks run is a wait that needs nobody.
  const d = hooked();
  await toAwaitingProduction(d);
  d.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
  await d.tick();
  d.head = LATER;
  d.mainRuns[LATER] = failedQualification(LATER);
  for (const end = d.clock() + 8 * 3600e3; d.clock() < end;) await d.tick();
  assert.deepEqual([d.hookCalls.length, d.row.production_request_outcome, d.row.impediment?.kind], [1, 'down', 'production_head_unverified']);
  d.head = NEWER;
  d.mainRuns[NEWER] = RUNNING();
  await d.tick();
  assert.deepEqual(current(d), ['production_pending', undefined]);
  assert.equal(d.row.impediment.minimumAction, checksPending(REPO));

  // An outage that lasted the notice period, then no request for longer than an outage allows between two: that outage
  // has not ended. A head whose checks run is stated as that outage at once; the first request of a verified head, not
  // accepted either, continues it (no new start), and states it in place of the statement about the earlier head.
  const gap = RELEASE_POLICY.production.requestRetryMaxSeconds + Math.max(RELEASE_POLICY.pollSeconds.production, RELEASE_POLICY.pollSeconds.productionSlow);
  for (const verified of [false, true]) {
    const e = await displaced(), since = e.row.production_unanswered_since;
    for (const end = e.clock() + (gap + 600) * 1000; e.clock() < end;) await e.tick();
    assert.ok(e.clock() - Date.parse(e.row.production_requested_at) > gap * 1000);
    const before = e.statements.length, calls = e.hookCalls.length;
    e.head = NEWER;
    e.mainRuns[NEWER] = verified ? checked(NEWER) : RUNNING();
    await e.tick();
    if (!verified) {
      assert.equal(e.hookCalls.length, calls);
      assert.deepEqual(current(e), ['production_request_failed', 'down']);
      assert.ok(e.row.impediment.detail.startsWith(named(e)), e.row.impediment.detail);
      e.mainRuns[NEWER] = checked(NEWER);
      await e.tick();
    }
    assert.deepEqual([e.hookCalls.length, e.hookCalls.at(-1).head], [calls + 1, NEWER], String(verified));
    assert.deepEqual([e.productionRequests.at(-1).refusal, 'restart' in e.productionRequests.at(-1), e.row.production_unanswered_since], ['down', false, since],
      String(verified));
    assert.deepEqual(current(e), ['production_request_failed', 'down'], String(verified));
    if (verified) assert.equal(e.row.impediment.detail, `The production build of the default-branch head ${NEWER} could not be requested: the hosting provider `
      + `answered HTTP 503. No request of the deploy hook was accepted since ${since}; the release keeps requesting the build by itself.`);
    assert.equal(e.statements.length, before + 1, String(verified));
  }
});

test('release: an outage replaces a statement about an earlier head only once it lasted longer than the notice period, measured until now but never past one outage\'s gap after its last request; a gap restarts only an outage that had not lasted that long by then', async () => {
  const notice = RELEASE_POLICY.production.noticeSeconds;
  const gap = RELEASE_POLICY.production.requestRetryMaxSeconds + Math.max(RELEASE_POLICY.pollSeconds.production, RELEASE_POLICY.pollSeconds.productionSlow);
  // An outage that starts with the release's first request: the provider answers no request (503), which the release
  // repeats at its retry interval.
  const outage = async () => {
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
    await w.tick();
    return {w, start: Date.parse(w.row.production_unanswered_since)};
  };
  // Ticks until the next tick is exactly at `time`.
  const at = async (w, time) => {
    while (w.clock() + 60e3 <= time) await w.tick();
    w.advance((time - w.clock()) / 1000);
    assert.equal(w.clock(), time);
  };
  // Its requests go on until a head whose qualification failed is pushed shortly before the notice period ends.
  const displaced = async () => {
    const {w, start} = await outage();
    await at(w, start + (notice - 600) * 1000);
    const last = Date.parse(w.row.production_requested_at);
    w.head = LATER;
    w.mainRuns[LATER] = failedQualification(LATER);
    await w.tick();
    assert.deepEqual([w.row.impediment?.kind, Date.parse(w.row.production_requested_at)], ['production_head_unverified', last]);
    return {w, start, last};
  };

  // The default branch moves on to a head whose checks run, exactly when the outage lasted the notice period (no request
  // since its last one, which is within one outage of then): that is a wait; a minute later it is the outage.
  for (const late of [0, 60]) {
    const {w, start, last} = await displaced();
    assert.ok(start + notice * 1000 - last <= gap * 1000);
    await at(w, start + (notice + late) * 1000);
    w.head = NEWER;
    w.mainRuns[NEWER] = RUNNING();
    await w.tick();
    assert.deepEqual(current(w), late ? ['production_request_failed', 'down'] : ['production_pending', undefined], `late ${late}`);
  }

  // It moves on exactly one outage's gap after the last request, or a minute later: the outage lasted the notice period
  // either way. Measured until now, and from then on until the end of that gap, it never becomes shorter.
  for (const late of [0, 60]) {
    const {w, start, last} = await displaced();
    assert.ok(last - start < notice * 1000 && last + gap * 1000 - start > notice * 1000);
    await at(w, last + (gap + late) * 1000);
    w.head = NEWER;
    w.mainRuns[NEWER] = RUNNING();
    await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', 'down'], `late ${late}`);
  }

  // The last request is made when the outage lasted the notice period less one outage's gap, or a second more (a verified
  // head is pushed then, and a head whose qualification failed right after it). The default branch moves on an hour after
  // the end of that gap: the outage is measured until the end of the gap, so it lasted exactly the notice period (a wait)
  // or a second more (the outage). The next request, of that head once its checks succeeded, is not accepted either: it
  // starts a new outage only in the first case, where the outage never lasted longer than the notice period.
  for (const late of [0, 1]) {
    const {w, start} = await outage();
    const last = start + (notice - gap + late) * 1000;
    await at(w, last);
    w.head = NEWER;
    w.mainRuns[NEWER] = checked(NEWER);
    await w.tick();
    assert.deepEqual([w.hookCalls.at(-1).head, Date.parse(w.row.production_requested_at), current(w)[0]], [NEWER, last, undefined], `late ${late}`);
    w.head = LATER;
    w.mainRuns[LATER] = failedQualification(LATER);
    await w.tick();
    assert.equal(w.row.impediment?.kind, 'production_head_unverified', `late ${late}`);
    await at(w, last + (gap + 3600) * 1000);
    w.head = PUSHED[0];
    w.mainRuns[PUSHED[0]] = RUNNING();
    await w.tick();
    assert.equal(Date.parse(w.row.production_requested_at), last, `late ${late}`);
    assert.deepEqual(current(w), late ? ['production_request_failed', 'down'] : ['production_pending', undefined], `late ${late}`);
    w.mainRuns[PUSHED[0]] = checked(PUSHED[0]);
    await w.tick();
    const requested = w.hookCalls.at(-1);
    assert.deepEqual([requested.head, requested.at], [PUSHED[0], last + (gap + 3660) * 1000], `late ${late}`);
    assert.deepEqual(['restart' in w.productionRequests.at(-1), w.row.production_unanswered_since],
      late ? [false, new Date(start).toISOString()] : [true, new Date(requested.at).toISOString()], `late ${late}`);
    assert.deepEqual(current(w), late ? ['production_request_failed', 'down'] : ['production_pending', undefined], `late ${late}`);
  }
});

test('release: an outage that was stated is never taken back: past one outage\'s gap after its last request it has still lasted the notice period, so it replaces a statement about an earlier head and the next request continues it', async () => {
  const notice = RELEASE_POLICY.production.noticeSeconds;
  const gap = RELEASE_POLICY.production.requestRetryMaxSeconds + Math.max(RELEASE_POLICY.pollSeconds.production, RELEASE_POLICY.pollSeconds.productionSlow);
  const at = async (w, time) => { while (w.clock() + 60e3 <= time) await w.tick(); w.advance(Math.max(0, time - w.clock()) / 1000); };
  // The provider accepts no request (503), after a refused hook (404) or not. Its requests go on at the retry interval;
  // the last one is the one after which the next would only come once the outage lasted the notice period.
  const outage = async refusedFirst => {
    const w = hooked();
    await toAwaitingProduction(w);
    if (refusedFirst) {
      w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
      await w.tick();
    }
    w.hookAnswer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'};
    for (let i = 0; i < 60 && !w.row.production_unanswered_since; i++) await w.tick();
    const start = Date.parse(w.row.production_unanswered_since);
    for (let guard = 0; Date.parse(w.row.production_requested_at) + RELEASE_POLICY.production.requestRetryMaxSeconds * 1000 - start <= notice * 1000; guard++) {
      assert.ok(guard < 2000);
      await w.tick();
    }
    const last = Date.parse(w.row.production_requested_at);
    assert.ok(last - start < notice * 1000);
    return {w, start, last};
  };
  // The outage is stated in place of a statement about an earlier head, measured until now (its last request is recent).
  const stated = async (w, start) => {
    await at(w, start + (notice + 600) * 1000);
    w.head = NEWER;
    w.mainRuns[NEWER] = RUNNING();
    await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', 'down']);
    return w.statements.length - 1;
  };
  // Every statement made since the outage was stated is that outage: never a wait that says no action is needed.
  const kept = (w, from, label) => assert.deepEqual(w.statements.slice(from).filter(statement => statement.kind === 'production_pending'), [], label);

  // A head whose qualification failed just after the notice period, then a head whose checks run: the outage is stated.
  // That head fails too, so no request follows; the default branch moves on past one outage's gap after the last request
  // to a head whose checks run, to a head while another release merges, or to a verified head that is requested.
  for (const final of ['checks', 'sibling', 'verified']) {
    const {w, start, last} = await outage(false);
    await at(w, start + (notice + 300) * 1000);
    w.head = LATER;
    w.mainRuns[LATER] = failedQualification(LATER);
    await w.tick();
    const from = await stated(w, start);
    await at(w, w.clock() + 2400e3);
    w.mainRuns[NEWER] = failedQualification(NEWER);
    await w.tick();
    assert.equal(w.row.impediment?.kind, 'production_head_unverified', final);
    await at(w, last + (gap + 300) * 1000);
    const calls = w.hookCalls.length;
    w.head = PUSHED[0];
    w.mainRuns[PUSHED[0]] = final === 'checks' ? RUNNING() : checked(PUSHED[0]);
    if (final === 'sibling') w.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
    await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', 'down'], final);
    assert.equal(w.hookCalls.length, calls + (final === 'verified' ? 1 : 0), final);
    if (final === 'verified') assert.equal('restart' in w.productionRequests.at(-1), false, final);
    assert.equal(w.row.production_unanswered_since, new Date(start).toISOString(), final);
    // Nothing takes it back while no request is accepted.
    w.siblings = [];
    w.mainRuns[PUSHED[0]] = checked(PUSHED[0]);
    for (let i = 0; i < 240; i++) await w.tick();
    assert.ok(w.hookCalls.length > calls, final);
    kept(w, from, final);
    assert.deepEqual([...current(w), w.row.production_unanswered_since], ['production_request_failed', 'down', new Date(start).toISOString()], final);
  }

  // The outage is stated (after a head to correct, or after a refused hook); the head whose checks run is requested
  // once they succeeded, past one outage's gap after the last request, and that request is not accepted either: it
  // continues the outage, so a later head to correct, then a head whose checks run, gives the outage again.
  for (const refusedFirst of [false, true]) {
    const label = refusedFirst ? 'after a refused hook' : 'after a head to correct';
    const {w, start, last} = await outage(refusedFirst);
    if (!refusedFirst) {
      await at(w, start + (notice + 300) * 1000);
      w.head = LATER;
      w.mainRuns[LATER] = failedQualification(LATER);
      await w.tick();
      assert.equal(w.row.impediment?.kind, 'production_head_unverified', label);
    } else assert.deepEqual(current(w), ['production_request_failed', INTEGRATION + 'gone'], label);
    const from = await stated(w, start);
    await at(w, last + (gap + 300) * 1000);
    w.mainRuns[NEWER] = checked(NEWER);
    await w.tick();
    assert.deepEqual([w.hookCalls.at(-1).head, 'restart' in w.productionRequests.at(-1), w.row.production_unanswered_since],
      [NEWER, false, new Date(start).toISOString()], label);
    assert.deepEqual(current(w), ['production_request_failed', 'down'], label);
    await at(w, w.clock() + 1800e3);
    w.head = PUSHED[0];
    w.mainRuns[PUSHED[0]] = failedQualification(PUSHED[0]);
    await w.tick();
    assert.equal(w.row.impediment?.kind, 'production_head_unverified', label);
    await at(w, w.clock() + 600e3);
    w.head = PUSHED[1];
    w.mainRuns[PUSHED[1]] = RUNNING();
    await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', 'down'], label);
    kept(w, from, label);
  }
});

test('release: while the hook is refused and another release comes first, a head without the merge is to be corrected, never asked for as one that contains it', async () => {
  for (const state of ['merging', 'live_verifying', 'same head']) {
    const w = hooked();
    await toAwaitingProduction(w);
    w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
    await w.tick();
    assert.deepEqual(current(w), ['production_request_failed', INTEGRATION + 'gone'], state);
    w.siblings = [state === 'same head'
      ? {id: randomUUID(), state: 'awaiting_production', production_request_head: MOVED, production_requested_at: new Date(w.clock()).toISOString()}
      : {id: randomUUID(), state, production_request_head: null, production_requested_at: null}];
    // The default branch is rewritten to a commit that does not contain the merge.
    w.head = MOVED;
    const before = w.statements.length, calls = w.hookCalls.length;
    await w.tick();
    assert.deepEqual([w.row.impediment?.kind, w.row.impediment?.key?.slice(0, 40)], ['production_head_unverified', MOVED], state);
    assert.equal(w.row.impediment.detail, `The production build of the default-branch head ${MOVED} is not requested (production runs ${BASE}): ${MOVED} does `
      + `not contain the merge commit ${INTEGRATION}.`, state);
    assert.equal(w.row.impediment.minimumAction, operatorCorrect(REPO), state);
    // The same statement holds while the other release comes first and once it is done; nothing is requested.
    for (let i = 0; i < 5; i++) await w.tick();
    w.siblings = [];
    for (let i = 0; i < 10; i++) await w.tick();
    assert.deepEqual(w.statements.slice(before).map(statement => [statement.kind, statement.key.slice(0, 40)]), [['production_head_unverified', MOVED]], state);
    assert.equal(w.hookCalls.length, calls, state);
  }
  // With a hook the provider did not refuse, nothing about the head is looked at while another release merges (its
  // fast-forward is never judged in between): the wait for it is stated, as before.
  const h = hooked();
  await toAwaitingProduction(h);
  h.advance(RELEASE_POLICY.production.noticeSeconds + 1);
  h.siblings = [{id: randomUUID(), state: 'merging', production_request_head: null, production_requested_at: null}];
  h.head = MOVED;
  const compare = h.gh.repos.compareCommitsWithBasehead, compared = [];
  h.gh.repos.compareCommitsWithBasehead = async args => { compared.push(args.basehead); return compare(args); };
  for (let i = 0; i < 5; i++) await h.tick();
  assert.deepEqual([compared, h.hookCalls.length, ...current(h)], [[], 0, 'production_pending', undefined]);
  assert.match(h.row.impediment.detail, /Another release of acme\/widgets is merging/);
  // Once the other release is done, the head is looked at: it does not contain the merge, so it is a head to correct,
  // and the release itself requests the build of a corrected head.
  h.siblings = [];
  await h.tick();
  assert.deepEqual([h.row.impediment?.kind, h.row.impediment?.key?.slice(0, 40), h.row.impediment?.minimumAction, compared, h.hookCalls.length],
    ['production_head_unverified', MOVED, hookCorrect(REPO, INTEGRATION), [INTEGRATION + '...' + MOVED], 0]);
});

test('release: a statement that asks a person to act about the default-branch head stands while production runs that head and its checks run, and once the hook is no longer usable', async () => {
  // The provider refused the hook at the request of a verified head; a person deployed that head, whose qualification is
  // then run again: nothing new is stated while it runs, and the release continues once it succeeded.
  const w = hooked();
  await toAwaitingProduction(w);
  w.head = NEWER;
  w.mainRuns[NEWER] = checked(NEWER);
  w.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await w.tick();
  assert.deepEqual([w.hookCalls.at(-1).head, ...current(w)], [NEWER, 'production_request_failed', NEWER + 'gone']);
  const refused = w.statements.length;
  w.env.VERCEL_GIT_COMMIT_SHA = NEWER;
  w.mainRuns[NEWER]['ci.yml'].push({status: 'in_progress', conclusion: null});
  for (let i = 0; i < 10; i++) await w.tick();
  assert.deepEqual([w.statements.length, w.row.state, ...current(w)], [refused, 'awaiting_production', 'production_request_failed', NEWER + 'gone']);
  Object.assign(w.mainRuns[NEWER]['ci.yml'].at(-1), {status: 'completed', conclusion: 'success', jobs: passedGate(NEWER)});
  await w.tick();
  assert.equal(w.row.state, 'live_verifying');

  // The provider refused the hook at the request of the merge, the default-branch head; the hook is then no longer
  // configured, so whoever operates production deploys: what was stated asks for that already.
  const o = hooked();
  await toAwaitingProduction(o);
  o.hookAnswer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
  await o.tick();
  assert.deepEqual(current(o), ['production_request_failed', INTEGRATION + 'gone']);
  const asked = o.statements.length;
  delete o.env.PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK;
  for (let i = 0; i < 10; i++) await o.tick();
  assert.deepEqual([o.statements.length, o.hookCalls.length, ...current(o)], [asked, 1, 'production_request_failed', INTEGRATION + 'gone']);
});
