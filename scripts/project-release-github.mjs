#!/usr/bin/env node
// GitHub side of the general project release workflow: the development READY
// receipt, the release pull request and its full qualification, the merge and
// the production migration, and the typed receipt the Katie server reads.
//
// Every write happens here, inside GitHub Actions, with the job's own token.
// This file never deploys anything and holds no deployment credential.
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import {
  RELEASE_HANDOFF_MAX_VALIDITY_MS, RELEASE_MIGRATION_WORKFLOW, RELEASE_QUALIFICATION_WORKFLOW, RELEASE_RECEIPT_FILE, RELEASE_WORKFLOW,
  ReleaseRefusal, readReleaseState,
  releaseBranch, releaseOutput, releaseStateDir, requireReleaseHandoff, runReleaseStep, writeReleaseState,
} from './project-release-handoff.mjs';

// The workflows of this repository whose READY receipt completes a development task.
const DEVELOPMENT_WORKFLOWS = Object.freeze(['.github/workflows/autonomous-development.yml', '.github/workflows/project-reverify.yml']);
const DEVELOPMENT_ARTIFACT = 'agent-completion';
const DEVELOPMENT_RECEIPT = 'agent-result.json';
const workflowPath = name => '.github/workflows/' + name;
const wait = ms => new Promise(done => setTimeout(done, ms));

export function releaseApi(env = process.env, fetcher = fetch) {
  const base = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token) throw new ReleaseRefusal('github_token_unavailable');
  return async function api(method, path, body, {allow = [], binary = false} = {}) {
    let response;
    try {
      response = await fetcher(base + path, {
        method, redirect: 'follow', signal: AbortSignal.timeout(30000),
        headers: {Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'project-release-workflow', ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new ReleaseRefusal('github_error', method + ' ' + path + ' failed: ' + String(error?.message ?? error).slice(0, 200));
    }
    if (binary && response.ok) {
      const bytes = Buffer.from(await response.arrayBuffer());
      return {status: response.status, data: bytes};
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok && !allow.includes(response.status))
      throw new ReleaseRefusal('github_error', method + ' ' + path + ' -> ' + response.status + ' ' + String(data?.message ?? '').slice(0, 300));
    return {status: response.status, data};
  };
}

// One fixed JSON file from a bounded artifact archive. No extraction to disk.
export function readZipJson(zip, entryName) {
  if (!Buffer.isBuffer(zip) || zip.length > 1_000_000) throw Error('Artifact too large');
  for (let p = Math.max(0, zip.length - 65557); p <= zip.length - 22; p++) {
    if (zip.readUInt32LE(p) !== 0x06054b50) continue;
    let offset = zip.readUInt32LE(p + 16);
    const count = zip.readUInt16LE(p + 10);
    if (count > 10) throw Error('Too many artifact entries');
    for (let n = 0; n < count; n++) {
      if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) throw Error('Invalid artifact');
      const method = zip.readUInt16LE(offset + 10), size = zip.readUInt32LE(offset + 20), unpacked = zip.readUInt32LE(offset + 24);
      const nameLength = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
      const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString();
      const local = zip.readUInt32LE(offset + 42);
      offset += 46 + nameLength + extra + comment;
      if (name !== entryName) continue;
      if (size > 65536 || unpacked > 65536 || local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw Error('Receipt exceeds bounds');
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      if (start + size > zip.length) throw Error('Truncated receipt');
      const compressed = zip.subarray(start, start + size);
      const bytes = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed, {maxOutputLength: 65536}) : null;
      if (!bytes || bytes.length !== unpacked) throw Error('Invalid receipt compression');
      return JSON.parse(bytes.toString('utf8'));
    }
  }
  throw Error('Receipt missing');
}

// The READY receipt of the development run must bind the same verified head,
// repository, issue, run and project as the signed handoff.
export function assertReadyReceipt(receipt, handoff) {
  const refuse = detail => { throw new ReleaseRefusal('ready_receipt_unbound', detail); };
  if (!receipt || typeof receipt !== 'object' || receipt.version !== 1) refuse('Receipt version is not supported.');
  if (receipt.repository !== handoff.repository || receipt.issue_number !== handoff.issueNumber || receipt.run_id !== handoff.developmentRunId)
    refuse('Receipt belongs to another repository, issue or run.');
  if (receipt.outcome !== 'READY') refuse('Receipt outcome is not READY.');
  if (receipt.tested_head_sha !== handoff.verifiedSha || receipt.reviewed_head_sha !== handoff.verifiedSha)
    refuse('Receipt does not bind the verified head as tested and reviewed.');
  const c = receipt.checks ?? {};
  const passed = c.build === 'success' && ((c.repair === 'skipped' && c.test === 'true' && c.review === 'pass')
    || (c.repair === 'success' && c.retest === 'true' && c.final_review === 'pass'));
  if (!passed) refuse('Receipt checks did not pass.');
  const acceptance = receipt.projectAcceptance;
  if (!acceptance || acceptance.passed !== true || acceptance.headSha !== handoff.verifiedSha || acceptance.projectId !== handoff.projectId
    || !Array.isArray(acceptance.checks) || !acceptance.checks.length || !acceptance.checks.every(check => check?.passed === true))
    refuse('Receipt does not carry passed project acceptance for the verified head.');
  return true;
}

export function requireDispatchable(workflow, root = process.cwd()) {
  const file = join(root, '.github', 'workflows', workflow);
  if (!existsSync(file) || !/^\s+workflow_dispatch:\s*(?:#.*)?$/m.test(readFileSync(file, 'utf8')))
    throw new ReleaseRefusal(workflow === RELEASE_MIGRATION_WORKFLOW ? 'migration_unavailable' : 'qualification_unavailable',
      workflow + ' cannot be dispatched from the default branch.');
}

// `receipt`: integrate phase. Nothing is written to the repository before this passes.
export async function receiptStep(api, env = process.env, root = process.cwd()) {
  const handoff = requireReleaseHandoff('integrate', env);
  const repo = handoff.repository, defaultBranch = env.PROJECT_RELEASE_DEFAULT_BRANCH;
  requireDispatchable(RELEASE_QUALIFICATION_WORKFLOW, root);
  requireDispatchable(RELEASE_MIGRATION_WORKFLOW, root);
  const {data: run} = await api('GET', '/repos/' + repo + '/actions/runs/' + handoff.developmentRunId, undefined, {allow: [404]});
  if (!run?.id || run.status !== 'completed' || run.conclusion !== 'success' || run.repository?.full_name !== repo
    || run.head_repository?.full_name !== repo || run.head_branch !== defaultBranch || !DEVELOPMENT_WORKFLOWS.includes(run.path)
    || !['issues', 'workflow_dispatch'].includes(run.event))
    throw new ReleaseRefusal('ready_receipt_unbound', 'The development run is not a successful trusted development run of this repository.');
  const {data: listed} = await api('GET', '/repos/' + repo + '/actions/runs/' + handoff.developmentRunId + '/artifacts?per_page=100');
  const artifact = (listed?.artifacts ?? []).find(a => a.name === DEVELOPMENT_ARTIFACT && !a.expired && a.size_in_bytes <= 1_000_000);
  if (!artifact) throw new ReleaseRefusal('ready_receipt_unavailable', 'The development run has no readable completion artifact.');
  const {data: zip} = await api('GET', '/repos/' + repo + '/actions/artifacts/' + artifact.id + '/zip', undefined, {binary: true});
  let receipt;
  try { receipt = readZipJson(zip, DEVELOPMENT_RECEIPT); }
  catch (error) { throw new ReleaseRefusal('ready_receipt_unavailable', String(error?.message ?? error).slice(0, 200)); }
  assertReadyReceipt(receipt, handoff);
  return writeReleaseState('receipt', {runId: run.id, artifactId: artifact.id, verifiedSha: handoff.verifiedSha}, env);
}

export function releasePullRequestText(handoff, integration) {
  return {
    title: 'Release: ' + handoff.title,
    body: ['Automated release integration of a completed, owner-authorized project.', '',
      '- Project: `' + handoff.projectId + '` (' + handoff.title + ')',
      '- Originating issue: #' + handoff.issueNumber + ' (it stays open until the release is verified in production)',
      '- Verified head: `' + handoff.verifiedSha + '`',
      '- Default-branch base: `' + integration.baseSha + '`',
      '- Approved scope; what the project changed there is merged into the base, nothing else changed:',
      ...handoff.scopePrefixes.map(prefix => '  - `' + prefix + '`'),
      '- Changed paths: ' + integration.changedPaths, '',
      'The release workflow merges this pull request only after full qualification of this exact commit succeeded, the same-commit Preview passed the deployed acceptance of the project, and the base did not move. Deployment to production is a separate, explicitly requested step.',
      ''].join('\n'),
  };
}

const runsOf = async (api, repo, workflow, query) =>
  (await api('GET', '/repos/' + repo + '/actions/workflows/' + workflow + '/runs?per_page=50&' + query)).data?.workflow_runs ?? [];

// `open`: the release pull request and the full qualification of its exact head.
export async function openStep(api, env = process.env, {sleep = wait, now = Date.now} = {}) {
  const handoff = requireReleaseHandoff('integrate', env);
  const integration = readReleaseState('integration', env);
  if (!integration?.pushed && !integration?.reused) throw new ReleaseRefusal('integration_unavailable', 'No integration branch was published in this job.');
  const repo = handoff.repository, owner = repo.split('/')[0], defaultBranch = integration.defaultBranch, branch = integration.integrationBranch;
  if (branch !== releaseBranch(handoff.projectId, handoff.verifiedSha, handoff.attempt)) throw new ReleaseRefusal('integration_invalid', 'Unexpected release branch.');
  const {data: ref} = await api('GET', '/repos/' + repo + '/git/ref/heads/' + branch);
  if (ref?.object?.sha !== integration.integrationSha) throw new ReleaseRefusal('integration_head_changed', 'The release branch no longer points at the integration commit.');

  const {data: open} = await api('GET', '/repos/' + repo + '/pulls?state=open&per_page=20&base=' + encodeURIComponent(defaultBranch)
    + '&head=' + encodeURIComponent(owner + ':' + branch));
  let pull = (open ?? []).find(candidate => candidate.head?.ref === branch && candidate.head?.repo?.full_name === repo) ?? null;
  if (!pull) {
    const text = releasePullRequestText(handoff, integration);
    pull = (await api('POST', '/repos/' + repo + '/pulls', {title: text.title, body: text.body, head: branch, base: defaultBranch,
      draft: false, maintainer_can_modify: false})).data;
  }
  if (!pull?.number || pull.draft || pull.state !== 'open' || pull.head?.sha !== integration.integrationSha || pull.base?.ref !== defaultBranch
    || pull.head?.repo?.full_name !== repo)
    throw new ReleaseRefusal('pull_request_conflict', 'The release pull request does not present the integration commit.');

  // Earlier attempts of the same release are superseded; their pull requests are closed (best effort).
  const superseded = [];
  for (let attempt = 1; attempt < handoff.attempt; attempt++) {
    try {
      const old = releaseBranch(handoff.projectId, handoff.verifiedSha, attempt);
      const {data: stale} = await api('GET', '/repos/' + repo + '/pulls?state=open&per_page=20&head=' + encodeURIComponent(owner + ':' + old));
      for (const candidate of stale ?? []) {
        if (candidate.head?.ref !== old || candidate.head?.repo?.full_name !== repo || candidate.user?.login !== pull.user?.login) continue;
        await api('POST', '/repos/' + repo + '/issues/' + candidate.number + '/comments',
          {body: 'Superseded by #' + pull.number + ': the default branch moved and the release was integrated again.'});
        await api('PATCH', '/repos/' + repo + '/pulls/' + candidate.number, {state: 'closed'});
        superseded.push(candidate.number);
      }
    } catch { /* Housekeeping never decides a release. */ }
  }

  // Full qualification of exactly this commit. A run that is already in flight
  // or already green for this head is reused; nothing else counts.
  const query = 'event=workflow_dispatch&head_sha=' + integration.integrationSha;
  const mine = run => run.head_sha === integration.integrationSha && run.head_branch === branch
    && run.path === workflowPath(RELEASE_QUALIFICATION_WORKFLOW);
  let run = (await runsOf(api, repo, RELEASE_QUALIFICATION_WORKFLOW, query)).find(candidate => mine(candidate)
    && (candidate.status !== 'completed' || candidate.conclusion === 'success')) ?? null;
  if (!run) {
    const dispatched = now();
    const {status, data} = await api('POST', '/repos/' + repo + '/actions/workflows/' + RELEASE_QUALIFICATION_WORKFLOW + '/dispatches',
      {ref: branch}, {allow: [404, 422]});
    if (status !== 204 && status !== 200)
      throw new ReleaseRefusal('qualification_unavailable', 'Full qualification could not be dispatched: ' + String(data?.message ?? status).slice(0, 200));
    for (let poll = 0; poll < 18 && !run; poll++) {
      await sleep(5000);
      run = (await runsOf(api, repo, RELEASE_QUALIFICATION_WORKFLOW, query))
        .find(candidate => mine(candidate) && Date.parse(candidate.created_at) >= dispatched - 120000) ?? null;
    }
  }
  return writeReleaseState('result', {outcome: 'integrated', defaultBranch, baseSha: integration.baseSha, integrationBranch: branch,
    integrationSha: integration.integrationSha, tree: integration.tree, changedPaths: integration.changedPaths, prNumber: pull.number,
    qualificationRunId: run?.id ?? null, superseded}, env);
}

// A signed handoff acts once: only in the first attempt of the first run that
// carries its ticket. A re-run, or a later dispatch of the same (public) inputs
// while the handoff is still valid, is refused before anything is written.
export async function uniqueStep(api, env = process.env, {now = Date.now} = {}) {
  const phase = env.PROJECT_RELEASE_PHASE, handoff = requireReleaseHandoff(phase, env), self = Number(env.GITHUB_RUN_ID);
  if (env.GITHUB_RUN_ATTEMPT !== '1') throw new ReleaseRefusal('dispatch_replayed', 'A re-run of a release run is never accepted.');
  if (!Number.isSafeInteger(self) || self < 1) throw new ReleaseRefusal('dispatch_unverifiable', 'The run identity is unavailable.');
  const since = new Date(now() - 2 * RELEASE_HANDOFF_MAX_VALIDITY_MS).toISOString().slice(0, 19) + 'Z';
  const runs = await runsOf(api, handoff.repository, RELEASE_WORKFLOW, 'event=workflow_dispatch&created=' + encodeURIComponent('>=' + since));
  if (!runs.some(run => run.id === self)) throw new ReleaseRefusal('dispatch_unverifiable', 'This run is not listed among the release runs.');
  const earlier = runs.filter(run => run.id < self && String(run.display_title ?? '').split(/\s+/).includes(handoff.nonce));
  if (earlier.length) throw new ReleaseRefusal('dispatch_replayed', 'The ticket of this handoff was already used by run ' + earlier[0].id + '.');
  return {outcome: 'unique'};
}

// Is `commit` the head of, or contained in, the default branch?
async function contained(api, repo, commit, defaultBranch) {
  const {status, data} = await api('GET', '/repos/' + repo + '/compare/' + commit + '...' + encodeURIComponent(defaultBranch), undefined, {allow: [404]});
  return status === 200 && ['identical', 'ahead'].includes(data?.status) && data?.behind_by === 0;
}

async function migrate(api, repo, defaultBranch, mergeSha, {sleep, now, waitMs}) {
  const candidate = run => run.head_branch === defaultBranch && run.path === workflowPath(RELEASE_MIGRATION_WORKFLOW)
    && ['workflow_dispatch', 'push'].includes(run.event);
  const list = () => runsOf(api, repo, RELEASE_MIGRATION_WORKFLOW, 'branch=' + encodeURIComponent(defaultBranch));
  let run = (await list()).find(found => candidate(found) && found.head_sha === mergeSha
    && (found.status !== 'completed' || found.conclusion === 'success')) ?? null;
  if (!run) {
    const dispatched = now();
    const {status, data} = await api('POST', '/repos/' + repo + '/actions/workflows/' + RELEASE_MIGRATION_WORKFLOW + '/dispatches',
      {ref: defaultBranch}, {allow: [404, 422]});
    if (status !== 204 && status !== 200)
      return {migrationRunId: null, migrationConclusion: null, migrationDetail: 'Migration dispatch refused: ' + String(data?.message ?? status).slice(0, 200)};
    for (let poll = 0; poll < 24 && !run; poll++) {
      await sleep(5000);
      for (const found of await list()) {
        if (!candidate(found) || found.event !== 'workflow_dispatch' || Date.parse(found.created_at) < dispatched - 120000) continue;
        if (found.head_sha === mergeSha || await contained(api, repo, mergeSha, found.head_sha)) { run = found; break; }
      }
    }
  }
  if (!run) return {migrationRunId: null, migrationConclusion: null, migrationDetail: 'The dispatched migration run did not appear.'};
  const deadline = now() + waitMs;
  while (run.status !== 'completed' && now() < deadline) {
    await sleep(20000);
    run = (await api('GET', '/repos/' + repo + '/actions/runs/' + run.id)).data;
  }
  return {migrationRunId: run.id, migrationHeadSha: run.head_sha, migrationStatus: run.status,
    migrationConclusion: run.status === 'completed' ? run.conclusion ?? null : null};
}

// `merge`: fast-forward the default branch to the exact qualified commit.
// The update is refused by GitHub unless the default branch still points at
// the commit the integration was built on, so "base unchanged" is not a check
// followed by a write: it is the write. What lands is the commit that was
// qualified and whose Preview was accepted, not a new merge result.
export async function mergeStep(api, env = process.env, {sleep = wait, now = Date.now, root = process.cwd()} = {}) {
  const handoff = requireReleaseHandoff('merge', env);
  const checked = readReleaseState('checked', env);
  if (checked?.integrationSha !== handoff.expectedHead || checked?.baseSha !== handoff.expectedBase)
    throw new ReleaseRefusal('integration_unchecked', 'The integration commit was not re-asserted in this job.');
  const repo = handoff.repository, defaultBranch = env.PROJECT_RELEASE_DEFAULT_BRANCH;
  const branch = releaseBranch(handoff.projectId, handoff.verifiedSha, handoff.attempt);
  requireDispatchable(RELEASE_MIGRATION_WORKFLOW, root);
  const {data: repository} = await api('GET', '/repos/' + repo);
  if (repository?.default_branch !== defaultBranch) throw new ReleaseRefusal('not_default_branch', 'The default branch changed.');
  const {data: pull} = await api('GET', '/repos/' + repo + '/pulls/' + handoff.prNumber, undefined, {allow: [404]});
  if (!pull?.number || pull.head?.ref !== branch || pull.head?.repo?.full_name !== repo || pull.base?.ref !== defaultBranch)
    throw new ReleaseRefusal('pull_request_mismatch', 'The pull request is not the release pull request of this attempt.');
  const headOf = async () => (await api('GET', '/repos/' + repo + '/git/ref/heads/' + encodeURIComponent(defaultBranch))).data?.object?.sha;
  const base = {defaultBranch, expectedBase: handoff.expectedBase, expectedHead: handoff.expectedHead, prNumber: pull.number};

  let head = await headOf();
  const already = head === handoff.expectedHead || await contained(api, repo, handoff.expectedHead, defaultBranch);
  if (!already) {
    if (pull.state !== 'open' || pull.draft) throw new ReleaseRefusal('pull_request_not_open', 'The release pull request is not open.');
    if (pull.head?.sha !== handoff.expectedHead)
      throw new ReleaseRefusal('integration_head_changed', 'The pull request head is not the expected integration commit.', {observedHead: pull.head?.sha ?? null});
    if (head !== handoff.expectedBase) return writeReleaseState('result', {outcome: 'base_moved', ...base, observedBase: head ?? null}, env);
    const runs = (await runsOf(api, repo, RELEASE_QUALIFICATION_WORKFLOW, 'event=workflow_dispatch&head_sha=' + handoff.expectedHead))
      .filter(run => run.head_sha === handoff.expectedHead && run.head_branch === branch && run.path === workflowPath(RELEASE_QUALIFICATION_WORKFLOW))
      .sort((a, b) => b.id - a.id);
    if (runs[0]?.status !== 'completed' || runs[0]?.conclusion !== 'success')
      throw new ReleaseRefusal('qualification_not_successful', 'Full qualification of the integration commit has not concluded with success.',
        {qualificationRunId: runs[0]?.id ?? null, qualificationStatus: runs[0]?.status ?? null, qualificationConclusion: runs[0]?.conclusion ?? null});
    const {status, data} = await api('PATCH', '/repos/' + repo + '/git/refs/heads/' + encodeURIComponent(defaultBranch),
      {sha: handoff.expectedHead, force: false}, {allow: [403, 404, 409, 422]});
    if (status !== 200) {
      head = await headOf();
      if (head !== handoff.expectedBase && head !== handoff.expectedHead)
        return writeReleaseState('result', {outcome: 'base_moved', ...base, observedBase: head ?? null}, env);
      if (head !== handoff.expectedHead)
        throw new ReleaseRefusal('merge_refused', 'The default branch refused the update: ' + String(data?.message ?? status).slice(0, 300));
    }
    head = await headOf();
    if (head !== handoff.expectedHead && !await contained(api, repo, handoff.expectedHead, defaultBranch))
      throw new ReleaseRefusal('merge_unconfirmed', 'The default branch does not contain the integration commit after the update.');
  }
  const merged = {outcome: 'merged', ...base, mergeSha: handoff.expectedHead, alreadyMerged: already, qualificationSha: handoff.expectedHead};
  writeReleaseState('result', {...merged, migrationRunId: null, migrationConclusion: null}, env);
  const waitMs = Math.min(Math.max(Number(env.PROJECT_RELEASE_MIGRATION_WAIT_SECONDS) || 1500, 60), 3000) * 1000;
  const migration = await migrate(api, repo, defaultBranch, handoff.expectedHead, {sleep, now, waitMs});
  const result = writeReleaseState('result', {...merged, ...migration}, env);
  if (migration.migrationConclusion !== 'success')
    throw new ReleaseRefusal('migration_not_successful', 'The production migration has not concluded with success.');
  return result;
}

// `finish`: the typed receipt of this run, whatever happened.
export function releaseReceipt(env = process.env) {
  const handoff = readReleaseState('handoff', env), refusal = readReleaseState('refusal', env), result = readReleaseState('result', env);
  const identity = handoff ? {releaseId: handoff.releaseId, attempt: handoff.attempt, nonce: handoff.nonce}
    : refusal?.releaseId ? {releaseId: refusal.releaseId, attempt: refusal.attempt, nonce: refusal.nonce} : {};
  const head = {version: 1, kind: 'project-release-receipt', phase: env.PROJECT_RELEASE_PHASE ?? null, ticket: env.PROJECT_RELEASE_TICKET ?? null,
    repository: env.GITHUB_REPOSITORY ?? null, runId: Number(env.GITHUB_RUN_ID) || null, runAttempt: Number(env.GITHUB_RUN_ATTEMPT) || null, ...identity};
  if (result?.outcome) return {...head, ...result, ...(refusal ? {note: {reason: refusal.reason, step: refusal.step, detail: refusal.detail}} : {})};
  const {reason = 'workflow_error', step = null, detail = '', ...extra} = refusal ?? {};
  return {...head, ...extra, ...identity, outcome: 'refused', reason, step, detail};
}
export function finishStep(env = process.env) {
  const receipt = writeReleaseState(RELEASE_RECEIPT_FILE.replace(/\.json$/, ''), releaseReceipt(env), env);
  releaseOutput('outcome', receipt.outcome, env);
  releaseOutput('reason', receipt.reason ?? '', env);
  releaseOutput('pr_number', receipt.prNumber ?? '', env);
  releaseOutput('base_sha', receipt.baseSha ?? receipt.expectedBase ?? '', env);
  releaseOutput('head_sha', receipt.integrationSha ?? receipt.expectedHead ?? '', env);
  releaseOutput('merge_sha', receipt.mergeSha ?? '', env);
  releaseOutput('receipt', join(releaseStateDir(env), RELEASE_RECEIPT_FILE), env);
  return receipt;
}

async function main() {
  const [command] = process.argv.slice(2);
  if (command === 'finish') {
    const receipt = finishStep();
    console.log(JSON.stringify({outcome: receipt.outcome, reason: receipt.reason ?? null}));
    return 0;
  }
  const steps = {unique: uniqueStep, receipt: receiptStep, open: openStep, merge: mergeStep};
  if (!steps[command]) { console.error('Usage: project-release-github.mjs unique|receipt|open|merge|finish'); return 2; }
  return runReleaseStep(command, async () => {
    const result = await steps[command](releaseApi());
    console.log(JSON.stringify({step: command, outcome: result?.outcome ?? 'ok'}));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; });
