// The trusted release workflow: its YAML contract (permissions, default branch
// only, handoff first, no deployment), the additive full-qualification
// dispatch of ci.yml, the Vercel fence, and the GitHub side of both phases
// against a scripted API.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32} from 'node:zlib';
import {PARTS} from '../scripts/ci/qualify.mjs';
import {
  RELEASE_MIGRATION_WORKFLOW, RELEASE_QUALIFICATION_WORKFLOW, RELEASE_RECEIPT_ARTIFACT, RELEASE_RECEIPT_FILE, RELEASE_WORKFLOW, ReleaseRefusal,
  readReleaseState, recordReleaseRefusal, releaseBranch, writeReleaseState,
} from '../scripts/project-release-handoff.mjs';
import {
  assertReadyReceipt, finishStep, mergeStep, openStep, readZipJson, receiptStep, releasePullRequestText, releaseReceipt, requireDispatchable, uniqueStep,
} from '../scripts/project-release-github.mjs';

const hex = n => randomBytes(n).toString('hex');
const workflow = readFileSync('.github/workflows/' + RELEASE_WORKFLOW, 'utf8');
const code = workflow.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
const job = name => {
  const start = code.indexOf('\n  ' + name + ':\n');
  assert.ok(start > 0, 'job ' + name);
  const next = code.slice(start + 1).search(/\n  [a-z][a-z_-]*:\n/);
  return next < 0 ? code.slice(start) : code.slice(start, start + 1 + next);
};
const steps = text => text.slice(text.indexOf('\n    steps:\n')).split(/\n      - /).slice(1);
const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[\s:]*(?:#\d+|gh-\d+|https?:\/\/|[\w.-]+\/[\w.-]+#\d+)/i;

test('release workflow: dispatch only, default branch only, least privilege per job, handoff verified first', () => {
  const triggers = code.slice(code.indexOf('\non:\n'), code.indexOf('\npermissions:'));
  assert.deepEqual([...triggers.matchAll(/^  ([a-z_]+):/gm)].map(match => match[1]), ['workflow_dispatch']);
  assert.doesNotMatch(code, /pull_request_target|workflow_run|schedule:|repository_dispatch/);
  assert.match(code, /\npermissions: \{\}\n/);
  assert.deepEqual([...code.matchAll(/^  ([a-z][a-z_-]*):\n/gm)].map(match => match[1]).filter(name => !['workflow_dispatch'].includes(name)), ['integrate', 'merge']);

  const guard = "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)";
  const expected = {
    integrate: {contents: 'write', 'pull-requests': 'write', actions: 'write'},
    merge: {contents: 'write', 'pull-requests': 'read', actions: 'write'},
  };
  for (const name of ['integrate', 'merge']) {
    const text = job(name);
    assert.ok(text.includes("    if: inputs.phase == '" + name + "' && " + guard), name + ' runs only for its phase, from the default branch');
    const permissions = /\n    permissions:\n((?:      [a-z-]+: [a-z]+\n)+)/.exec(text);
    assert.deepEqual(Object.fromEntries(permissions[1].trim().split('\n').map(line => line.trim().split(': '))), expected[name]);
    assert.doesNotMatch(text, /id-token|deployments:|packages:|environment:/);
    assert.match(text, /timeout-minutes: \d+/);
    assert.match(text, new RegExp("PROJECT_RELEASE_PHASE: " + name + "\\n"));
    assert.match(text, /PROJECT_RELEASE_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);

    const list = steps(text);
    // The trusted definition is checked out from the default branch, without stored credentials.
    assert.match(list[0], /^uses: actions\/checkout@[a-f0-9]{40} # v\d+\n\s+with:\n\s+ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n\s+persist-credentials: false/);
    for (const step of list) for (const used of step.matchAll(/uses: (\S+)/g)) assert.match(used[1], /^actions\/[a-z-]+@[a-f0-9]{40}$/, 'pinned action');
    // The handoff is authenticated before any step that holds a token, and only that step sees the key.
    const verify = list.findIndex(step => step.includes('node scripts/project-release-handoff.mjs verify'));
    const firstToken = list.findIndex(step => step.includes('github.token'));
    assert.ok(verify > 0 && verify < firstToken, 'handoff verification precedes every authenticated step');
    assert.match(list[verify], /KATIE_NATIVE_HANDOFF_HMAC_KEY: \$\{\{ secrets\.KATIE_NATIVE_HANDOFF_HMAC_KEY \}\}/);
    assert.match(list[verify], /PROJECT_RELEASE_HANDOFF: \$\{\{ inputs\.handoff \}\}/);
    assert.doesNotMatch(list[verify], /github\.token/);
    assert.equal(list.filter(step => step.includes('secrets.')).length, 1);
    // The typed receipt is written and published whatever happened.
    const finish = list.findIndex(step => step.includes('node scripts/project-release-github.mjs finish'));
    assert.match(list[finish], /if: always\(\)/);
    assert.match(list[finish + 1], new RegExp('if: always\\(\\)[\\s\\S]*name: ' + RELEASE_RECEIPT_ARTIFACT + '\\n[\\s\\S]*' + RELEASE_RECEIPT_FILE.replace('.', '\\.') + '\\n[\\s\\S]*if-no-files-found: error'));
  }
  assert.equal((code.match(/secrets\./g) ?? []).length, 2);
  assert.equal((code.match(/secrets\.KATIE_NATIVE_HANDOFF_HMAC_KEY/g) ?? []).length, 2);

  // Dispatch inputs reach scripts as environment values only, never as shell text.
  for (const line of code.split('\n').filter(line => line.includes('${{ inputs.')))
    assert.match(line, /^(?:run-name: .*|\s+if: inputs\.phase == '(?:integrate|merge)' && .*|\s+[A-Z_]+: \$\{\{ inputs\.[a-z]+ \}\})$/, line);
  for (const run of code.matchAll(/run: \|\n((?:\s{10,}.*\n)+)/g)) assert.doesNotMatch(run[1], /\$\{\{/);
  assert.match(code, /\nrun-name: project-release \$\{\{ inputs\.phase \}\} \$\{\{ inputs\.ticket \}\}\n/);
});

test('release workflow: the scope assertion precedes every write, the merge re-asserts the exact commit, nothing deploys', () => {
  const order = (text, commands) => commands.map(command => {
    const index = steps(text).findIndex(step => step.includes('node scripts/' + command));
    assert.ok(index >= 0, command);
    return index;
  });
  const integrate = order(job('integrate'), ['project-release-handoff.mjs verify', 'project-release-github.mjs receipt', 'project-release-integrate.mjs build',
    'project-release-integrate.mjs push', 'project-release-github.mjs open', 'project-release-github.mjs finish']);
  assert.deepEqual(integrate, [...integrate].sort((a, b) => a - b));
  const merge = order(job('merge'), ['project-release-handoff.mjs verify', 'project-release-integrate.mjs check', 'project-release-github.mjs merge',
    'project-release-github.mjs finish']);
  assert.deepEqual(merge, [...merge].sort((a, b) => a - b));
  assert.match(job('merge'), /concurrency:\n\s+group: project-release-merge\n\s+cancel-in-progress: false/);

  // The build and the pre-merge check are the diff-inside-prefix assertion.
  const builder = readFileSync('scripts/project-release-integrate.mjs', 'utf8');
  assert.match(builder, /const changed = assertReleaseChanges\(releaseChanges\(repo, baseSha, tree\), prefixes\);\s+const integrationSha = git\(\['commit-tree'/);
  assert.match(builder, /export function checkReleaseIntegration[\s\S]*?assertReleaseChanges\(releaseChanges\(repo, baseSha, integrationSha\), prefixes\);\s+if \(facts\.tree !== mergedTree\(git, baseSha, verifiedSha, prefixes\)\)/);
  assert.match(builder, /'diff-tree', '-r', '-z', '--raw', '--no-renames'/);
  assert.doesNotMatch(builder, /--force|push', '-f|reset --hard/);

  // No deployment: no Vercel, no deployment API, no environment, no deployment credential anywhere in the workflow or its scripts.
  const sources = [code, ...['handoff', 'integrate', 'github'].map(name => readFileSync('scripts/project-release-' + name + '.mjs', 'utf8'))];
  for (const source of sources) {
    // (The only mention of the hosting provider is the protected file name vercel.json, which a release may never change.)
    assert.doesNotMatch(source.replaceAll('vercel\\.json', ''), /vercel/i);
    assert.doesNotMatch(source, /\/deployments|deployment_status|VERCEL_|DEPLOY_HOOK|environment_url/);
  }
  assert.doesNotMatch(code, /deploy|vercel/i);
  // The merge is a fast-forward of the default branch to the expected head: never forced, never a new merge result.
  const github = readFileSync('scripts/project-release-github.mjs', 'utf8');
  assert.match(github, /\{sha: handoff\.expectedHead, force: false\}/);
  assert.doesNotMatch(github, /force: true|\/merge'|\/merges'/);
});

test('ci.yml can be dispatched for one exact commit and then plans the FULL qualification', () => {
  const ci = readFileSync('.github/workflows/' + RELEASE_QUALIFICATION_WORKFLOW, 'utf8');
  const triggers = ci.slice(ci.indexOf('\non:\n'), ci.indexOf('\nconcurrency:'));
  assert.deepEqual([...triggers.matchAll(/^  ([a-z_]+):/gm)].map(match => match[1]), ['pull_request', 'merge_group', 'push', 'workflow_dispatch']);
  assert.match(triggers, /push:\n    branches:\n      - main\n/);
  requireDispatchable(RELEASE_QUALIFICATION_WORKFLOW);
  requireDispatchable(RELEASE_MIGRATION_WORKFLOW);
  assert.throws(() => requireDispatchable('website-reviews.yml'), error => error instanceof ReleaseRefusal && error.reason === 'qualification_unavailable');
  // Every job checks out the dispatched commit: no checkout names another ref.
  const checkouts = [...ci.matchAll(/uses: actions\/checkout@[^\n]+\n((?:\s+with:\n(?:\s{10,}[^\n]+\n)+)?)/g)];
  assert.ok(checkouts.length >= 5);
  for (const checkout of checkouts) assert.doesNotMatch(checkout[1], /\bref:/);
  // The planner: only a draft pull request is ever partial; a dispatched run reuses no earlier proof and must match its checkout.
  const planner = readFileSync('scripts/ci/qualify.mjs', 'utf8');
  assert.match(planner, /const draft = env\.GITHUB_EVENT_NAME === "pull_request" && read\(env\.GITHUB_EVENT_PATH\)\.pull_request\.draft === true;/);
  assert.match(planner, /const selection = draft \? await selectImpact\(\{ stage: "draft", base: env\.BASE_SHA \}\) : \{ full: true \};/);
  assert.match(planner, /const push = env\.GITHUB_EVENT_NAME === "push" && env\.GITHUB_REF === "refs\/heads\/main";/);
  assert.match(planner, /const reuse = key && push \?/);
  assert.match(planner, /if \(command\("git", "rev-parse", "HEAD"\) !== env\.GITHUB_SHA\) throw new Error\("Wrong checkout"\);/);
  assert.match(ci, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);

  // Where the repository metadata is available, run the real planner as a dispatched run would.
  if (existsSync('.git')) {
    const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();
    const tracked = git('ls-files', '--', 'tests', 'packages').split('\n').filter(file => /\.test\.(ts|mjs)$/.test(file));
    const untracked = git('ls-files', '--others', '--exclude-standard', '--', 'tests', 'packages').split('\n').filter(file => /\.test\.(ts|mjs)$/.test(file));
    if (tracked.length && !untracked.length) {
      const dir = mkdtempSync(join(tmpdir(), 'release-plan-'));
      try {
        const output = join(dir, 'output');
        const planned = spawnSync(process.execPath, ['scripts/ci/qualify.mjs', 'plan'], {encoding: 'utf8', env: {...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch',
          GITHUB_EVENT_PATH: '', GITHUB_REF: 'refs/heads/release/00000000-000000000000', GITHUB_SHA: git('rev-parse', 'HEAD'), GITHUB_RUN_ID: '1',
          GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: output, BASE_SHA: '', GH_TOKEN: '', NODE_TEST_CONTEXT: undefined}});
        assert.equal(planned.status, 0, planned.stderr);
        const outputs = readFileSync(output, 'utf8');
        assert.match(outputs, /^full=true$/m);
        assert.match(outputs, /^reuse=$/m);
        assert.equal(/^matrix=(.*)$/m.exec(outputs)[1], JSON.stringify(Array.from({length: PARTS}, (_, part) => part)));
      } finally { rmSync(dir, {recursive: true, force: true}); }
    }
  }
});

test('the Vercel fence still holds: main never deploys by itself and release branches keep their Preview', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.equal(config.git.deploymentEnabled.main, false);
  for (const [branch, enabled] of Object.entries(config.git.deploymentEnabled)) {
    assert.equal(enabled, false, branch);
    assert.doesNotMatch(branch, /^release\/|\*/, 'release branches keep the default Preview deployment');
  }
  const {NODE_TEST_CONTEXT: _context, ...env} = process.env;
  const fence = spawnSync(process.execPath, ['--test', 'tests/vercel-main-release-fence.test.mjs'], {encoding: 'utf8', env});
  assert.equal(fence.status, 0, fence.stdout + fence.stderr);
  assert.match(fence.stdout, /# pass 3\b/);
  assert.match(fence.stdout, /# fail 0\b/);
});

// --- GitHub side against a scripted API ---------------------------------------
function zipOf(name, json) {
  const data = Buffer.from(JSON.stringify(json)), file = Buffer.from(name), sum = crc32(data);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(sum, 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt32LE(sum, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + file.length, 12); end.writeUInt32LE(30 + file.length + data.length, 16);
  return Buffer.concat([local, file, data, central, file, end]);
}
function scripted(routes) {
  const calls = [];
  const api = async (method, path, body, options = {}) => {
    calls.push({method, path, body});
    for (const [pattern, handler] of routes) {
      const match = (typeof pattern === 'string' ? (method + ' ' + path === pattern ? [path] : null) : pattern.exec(method + ' ' + path));
      if (!match) continue;
      const result = await handler({method, path, body, match, calls});
      if (result === undefined) continue;
      const status = result.status ?? 200;
      if (status >= 400 && !(options.allow ?? []).includes(status)) throw new ReleaseRefusal('github_error', method + ' ' + path + ' -> ' + status);
      return {status, data: result.data ?? null};
    }
    throw Error('Unscripted GitHub call: ' + method + ' ' + path);
  };
  return {api, calls, writes: () => calls.filter(call => call.method !== 'GET').map(call => call.method + ' ' + call.path)};
}
function world() {
  const state = mkdtempSync(join(tmpdir(), 'release-gh-'));
  const repo = 'acme/widgets', projectId = randomUUID(), verifiedSha = hex(20), baseSha = hex(20), integrationSha = hex(20);
  const handoff = {version: 1, kind: 'project-release', releaseId: randomUUID(), attempt: 1, nonce: hex(16), phase: 'integrate', projectId, taskId: randomUUID(),
    issueNumber: 41, repository: repo, verifiedSha, developmentRunId: 9001, scopePrefixes: ['app/feature/', 'lib/feature/'], title: 'Feature release',
    expiresAt: Date.now() + 600000};
  const branch = releaseBranch(projectId, verifiedSha, 1);
  const env = {PROJECT_RELEASE_STATE: state, PROJECT_RELEASE_DEFAULT_BRANCH: 'trunk', PROJECT_RELEASE_PHASE: 'integrate', PROJECT_RELEASE_TICKET: handoff.nonce,
    GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1'};
  const receipt = {version: 1, repository: repo, run_id: 9001, issue_number: 41, pr_url: 'https://github.com/acme/widgets/pull/5', outcome: 'READY',
    tested_head_sha: verifiedSha, reviewed_head_sha: verifiedSha,
    checks: {build: 'success', test: 'true', review: 'pass', repair: 'skipped', retest: 'skipped', final_review: 'skipped'},
    projectAcceptance: {version: 1, projectId, contractHash: hex(32), headSha: verifiedSha, passed: true, checks: [{name: 'opens', passed: true, detail: 'ok'}]}};
  const mergeHandoff = {...handoff, phase: 'merge', nonce: hex(16), expectedHead: integrationSha, expectedBase: baseSha, prNumber: 12};
  return {state, repo, projectId, verifiedSha, baseSha, integrationSha, handoff, mergeHandoff, branch, env, receipt,
    mergeEnv: {...env, PROJECT_RELEASE_PHASE: 'merge', PROJECT_RELEASE_TICKET: mergeHandoff.nonce},
    done: () => rmSync(state, {recursive: true, force: true})};
}
const refusedAs = reason => error => error instanceof ReleaseRefusal && error.reason === reason;
const instant = {sleep: async () => {}, now: Date.now};

test('integrate phase: the development READY receipt must bind the verified head before anything is written', async () => {
  const w = world();
  try {
    writeReleaseState('handoff', w.handoff, w.env);
    const run = {id: 9001, status: 'completed', conclusion: 'success', repository: {full_name: w.repo}, head_repository: {full_name: w.repo},
      head_branch: 'trunk', path: '.github/workflows/autonomous-development.yml', event: 'issues'};
    const routes = (runOverride = {}, receipt = w.receipt, artifacts = [{id: 5, name: 'agent-completion', expired: false, size_in_bytes: 900}]) => scripted([
      ['GET /repos/acme/widgets/actions/runs/9001', () => ({data: {...run, ...runOverride}})],
      ['GET /repos/acme/widgets/actions/runs/9001/artifacts?per_page=100', () => ({data: {artifacts}})],
      ['GET /repos/acme/widgets/actions/artifacts/5/zip', () => ({data: zipOf('agent-result.json', receipt)})],
    ]);
    const ok = routes();
    assert.deepEqual(await receiptStep(ok.api, w.env), {runId: 9001, artifactId: 5, verifiedSha: w.verifiedSha});
    assert.deepEqual(ok.writes(), []);
    await assert.rejects(receiptStep(routes({head_branch: 'feature'}).api, w.env), refusedAs('ready_receipt_unbound'));
    await assert.rejects(receiptStep(routes({conclusion: 'failure'}).api, w.env), refusedAs('ready_receipt_unbound'));
    await assert.rejects(receiptStep(routes({path: '.github/workflows/other.yml'}).api, w.env), refusedAs('ready_receipt_unbound'));
    await assert.rejects(receiptStep(routes({head_repository: {full_name: 'fork/widgets'}}).api, w.env), refusedAs('ready_receipt_unbound'));
    await assert.rejects(receiptStep(routes({}, w.receipt, []).api, w.env), refusedAs('ready_receipt_unavailable'));
    await assert.rejects(receiptStep(routes({}, w.receipt, [{id: 5, name: 'agent-completion', expired: true, size_in_bytes: 900}]).api, w.env), refusedAs('ready_receipt_unavailable'));
    for (const change of [{tested_head_sha: hex(20)}, {reviewed_head_sha: hex(20)}, {outcome: 'BLOCKED'}, {issue_number: 42}, {run_id: 9002}, {repository: 'acme/other'},
      {checks: {...w.receipt.checks, review: 'fail'}}, {projectAcceptance: {...w.receipt.projectAcceptance, passed: false}},
      {projectAcceptance: {...w.receipt.projectAcceptance, projectId: randomUUID()}}, {projectAcceptance: {...w.receipt.projectAcceptance, headSha: hex(20)}},
      {projectAcceptance: undefined}, {version: 2}])
      await assert.rejects(receiptStep(routes({}, {...w.receipt, ...change}).api, w.env), refusedAs('ready_receipt_unbound'), JSON.stringify(change));
    assert.equal(assertReadyReceipt({...w.receipt, checks: {build: 'success', test: 'false', review: 'fail', repair: 'success', retest: 'true', final_review: 'pass'}}, w.handoff), true);
    assert.deepEqual(readZipJson(zipOf('agent-result.json', {a: 1}), 'agent-result.json'), {a: 1});
    assert.throws(() => readZipJson(zipOf('other.json', {a: 1}), 'agent-result.json'), /Receipt missing/);
    assert.throws(() => readZipJson(Buffer.alloc(1_000_001), 'agent-result.json'), /Artifact too large/);
  } finally { w.done(); }
});

test('integrate phase: non-draft pull request without closing keywords, then full qualification of the exact commit', async () => {
  const w = world();
  try {
    writeReleaseState('handoff', w.handoff, w.env);
    // Nothing was published in this job: nothing is opened.
    await assert.rejects(openStep(scripted([]).api, w.env, instant), refusedAs('integration_unavailable'));
    writeReleaseState('integration', {baseSha: w.baseSha, verifiedSha: w.verifiedSha, integrationSha: w.integrationSha, tree: hex(20), defaultBranch: 'trunk',
      integrationBranch: w.branch, changedPaths: 3, changed: [], pushed: true}, w.env);
    const pull = {number: 12, draft: false, state: 'open', head: {sha: w.integrationSha, ref: w.branch, repo: {full_name: w.repo}}, base: {ref: 'trunk'},
      user: {login: 'release-bot'}};
    let runs = [];
    const build = (overrides = {}) => scripted([
      ['GET /repos/acme/widgets/git/ref/heads/' + w.branch, () => ({data: {object: {sha: overrides.branchHead ?? w.integrationSha}}})],
      [/^GET \/repos\/acme\/widgets\/pulls\?state=open/, () => ({data: overrides.open ?? []})],
      ['POST /repos/acme/widgets/pulls', () => ({data: overrides.created ?? pull})],
      [/^GET \/repos\/acme\/widgets\/actions\/workflows\/ci\.yml\/runs\?/, () => ({data: {workflow_runs: runs}})],
      ['POST /repos/acme/widgets/actions/workflows/ci.yml/dispatches', ({body}) => {
        if (overrides.dispatchStatus) return {status: overrides.dispatchStatus, data: {message: "Workflow does not have 'workflow_dispatch' trigger"}};
        runs = [{id: 31, head_sha: w.integrationSha, head_branch: body.ref, path: '.github/workflows/ci.yml', status: 'queued', conclusion: null,
          created_at: new Date().toISOString()}];
        return {status: 204};
      }],
    ]);
    const g = build();
    const result = await openStep(g.api, w.env, instant);
    assert.deepEqual({outcome: result.outcome, prNumber: result.prNumber, integrationSha: result.integrationSha, baseSha: result.baseSha,
      integrationBranch: result.integrationBranch, defaultBranch: result.defaultBranch, qualificationRunId: result.qualificationRunId},
      {outcome: 'integrated', prNumber: 12, integrationSha: w.integrationSha, baseSha: w.baseSha, integrationBranch: w.branch, defaultBranch: 'trunk',
        qualificationRunId: 31});
    assert.deepEqual(g.writes(), ['POST /repos/acme/widgets/pulls', 'POST /repos/acme/widgets/actions/workflows/ci.yml/dispatches']);
    const created = g.calls.find(call => call.method === 'POST' && call.path.endsWith('/pulls')).body;
    assert.deepEqual({head: created.head, base: created.base, draft: created.draft}, {head: w.branch, base: 'trunk', draft: false});
    assert.deepEqual(g.calls.find(call => call.path.endsWith('/dispatches')).body, {ref: w.branch}, 'qualification runs on the release branch');
    assert.match(created.body, /Originating issue: #41 /);
    for (const text of [created.title, created.body]) { assert.doesNotMatch(text, closing); assert.doesNotMatch(text, /@/); }
    const text = releasePullRequestText({...w.handoff, title: 'Fixes and closes everything'}, {baseSha: w.baseSha, changedPaths: 1});
    assert.doesNotMatch(text.title + '\n' + text.body, closing);

    // A second dispatch of the same attempt reuses the open pull request and the run that is already in flight.
    const again = build({open: [pull]});
    assert.equal((await openStep(again.api, w.env, instant)).qualificationRunId, 31);
    assert.deepEqual(again.writes(), []);
    // A failed earlier qualification of the same head is not reused: a new full run is dispatched.
    runs = [{id: 30, head_sha: w.integrationSha, head_branch: w.branch, path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'failure',
      created_at: new Date(Date.now() - 3600000).toISOString()}];
    const redo = build({open: [pull]});
    assert.equal((await openStep(redo.api, w.env, instant)).qualificationRunId, 31);
    assert.deepEqual(redo.writes(), ['POST /repos/acme/widgets/actions/workflows/ci.yml/dispatches']);

    runs = [];
    await assert.rejects(openStep(build({branchHead: hex(20)}).api, w.env, instant), refusedAs('integration_head_changed'));
    await assert.rejects(openStep(build({open: [{...pull, head: {...pull.head, sha: hex(20)}}]}).api, w.env, instant), refusedAs('pull_request_conflict'));
    await assert.rejects(openStep(build({created: {...pull, draft: true}}).api, w.env, instant), refusedAs('pull_request_conflict'));
    await assert.rejects(openStep(build({dispatchStatus: 422}).api, w.env, instant), refusedAs('qualification_unavailable'));
  } finally { w.done(); }
});

test('merge phase: fast-forward to the expected head only on the expected base with a green qualification, then migrate', async () => {
  const w = world();
  try {
    writeReleaseState('handoff', w.mergeHandoff, w.mergeEnv);
    const pull = {number: 12, draft: false, state: 'open', head: {sha: w.integrationSha, ref: w.branch, repo: {full_name: w.repo}}, base: {ref: 'trunk'}};
    const green = {id: 31, head_sha: w.integrationSha, head_branch: w.branch, path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success'};
    const build = (o = {}) => {
      let head = o.head ?? w.baseSha, migrations = o.migrations ?? [];
      return scripted([
        ['GET /repos/acme/widgets', () => ({data: {default_branch: o.defaultBranch ?? 'trunk'}})],
        ['GET /repos/acme/widgets/pulls/12', () => ({data: o.pull === null ? null : {...pull, ...(o.pull ?? {})}, status: o.pull === null ? 404 : 200})],
        ['GET /repos/acme/widgets/git/ref/heads/trunk', () => ({data: {object: {sha: head}}})],
        [/^GET \/repos\/acme\/widgets\/compare\/([a-f0-9]{40})\.\.\.(.+)$/, ({match}) => {
          const target = match[2] === 'trunk' ? head : match[2];
          return {data: target === match[1] ? {status: 'identical', behind_by: 0} : (o.contained ? {status: 'ahead', behind_by: 0} : {status: 'diverged', behind_by: 1})};
        }],
        [/^GET \/repos\/acme\/widgets\/actions\/workflows\/ci\.yml\/runs\?/, () => ({data: {workflow_runs: o.qualification ?? [green]}})],
        ['PATCH /repos/acme/widgets/git/refs/heads/trunk', ({body}) => {
          if (o.racedTo) { head = o.racedTo; return {status: 422, data: {message: 'Update is not a fast forward'}}; }
          if (o.protected) return {status: 422, data: {message: 'Protected branch update failed'}};
          assert.deepEqual(body, {sha: w.integrationSha, force: false});
          head = body.sha;
          return {status: 200, data: {object: {sha: head}}};
        }],
        [/^GET \/repos\/acme\/widgets\/actions\/workflows\/migrate\.yml\/runs\?/, () => ({data: {workflow_runs: migrations}})],
        ['POST /repos/acme/widgets/actions/workflows/migrate.yml/dispatches', ({body}) => {
          assert.deepEqual(body, {ref: 'trunk'});
          migrations = [{id: 55, head_sha: head, head_branch: 'trunk', path: '.github/workflows/migrate.yml', event: 'workflow_dispatch', status: 'queued',
            conclusion: null, created_at: new Date().toISOString()}];
          return {status: 204};
        }],
        ['GET /repos/acme/widgets/actions/runs/55', () => ({data: {...migrations[0], status: 'completed', conclusion: o.migrationConclusion ?? 'success'}})],
      ]);
    };
    const patch = 'PATCH /repos/acme/widgets/git/refs/heads/trunk', migrate = 'POST /repos/acme/widgets/actions/workflows/migrate.yml/dispatches';

    // The integration commit must have been re-asserted in this job.
    await assert.rejects(mergeStep(build().api, w.mergeEnv, instant), refusedAs('integration_unchecked'));
    writeReleaseState('checked', {baseSha: w.baseSha, integrationSha: w.integrationSha}, w.mergeEnv);

    const g = build();
    const merged = await mergeStep(g.api, w.mergeEnv, instant);
    assert.deepEqual({outcome: merged.outcome, mergeSha: merged.mergeSha, migrationRunId: merged.migrationRunId, migrationConclusion: merged.migrationConclusion,
      prNumber: merged.prNumber, expectedBase: merged.expectedBase}, {outcome: 'merged', mergeSha: w.integrationSha, migrationRunId: 55,
      migrationConclusion: 'success', prNumber: 12, expectedBase: w.baseSha});
    assert.deepEqual(g.writes(), [patch, migrate]);

    // The default branch moved since the integration: typed base_moved, nothing is written.
    const moved = build({head: hex(20)});
    const outcome = await mergeStep(moved.api, w.mergeEnv, instant);
    assert.equal(outcome.outcome, 'base_moved');
    assert.deepEqual(moved.writes(), []);
    // It moved between the check and the write: the update is refused by the repository itself, typed base_moved again.
    const raced = build({racedTo: hex(20)});
    assert.equal((await mergeStep(raced.api, w.mergeEnv, instant)).outcome, 'base_moved');
    assert.deepEqual(raced.writes(), [patch]);
    // A refusal that is not a moved base (for example a protection rule) stays a refusal; nothing is forced.
    const guarded = build({protected: true});
    await assert.rejects(mergeStep(guarded.api, w.mergeEnv, instant), refusedAs('merge_refused'));
    assert.deepEqual(guarded.writes(), [patch]);

    // Wrong head, closed or foreign pull request, missing or failed qualification: no write at all.
    for (const [o, reason] of [[{pull: {head: {...pull.head, sha: hex(20)}}}, 'integration_head_changed'], [{pull: {state: 'closed'}}, 'pull_request_not_open'],
      [{pull: {draft: true}}, 'pull_request_not_open'], [{pull: {head: {...pull.head, ref: 'release/other'}}}, 'pull_request_mismatch'],
      [{pull: {head: {...pull.head, repo: {full_name: 'fork/widgets'}}}}, 'pull_request_mismatch'], [{pull: {base: {ref: 'other'}}}, 'pull_request_mismatch'],
      [{pull: null}, 'pull_request_mismatch'], [{defaultBranch: 'main'}, 'not_default_branch'],
      [{qualification: []}, 'qualification_not_successful'], [{qualification: [{...green, conclusion: 'failure'}]}, 'qualification_not_successful'],
      [{qualification: [{...green, status: 'in_progress', conclusion: null}]}, 'qualification_not_successful'],
      [{qualification: [{...green, id: 32, conclusion: 'failure'}, green]}, 'qualification_not_successful'],
      [{qualification: [{...green, head_branch: 'elsewhere'}]}, 'qualification_not_successful'],
      [{qualification: [{...green, head_sha: hex(20)}]}, 'qualification_not_successful']]) {
      const refused = build(o);
      await assert.rejects(mergeStep(refused.api, w.mergeEnv, instant), refusedAs(reason), reason + ' ' + JSON.stringify(o));
      assert.deepEqual(refused.writes(), [], reason);
    }

    // Already merged (a repeated dispatch): no second update; the pull request may be closed by now; migration is dispatched again if none is usable.
    const repeat = build({head: w.integrationSha, pull: {state: 'closed', merged: true}});
    assert.equal((await mergeStep(repeat.api, w.mergeEnv, instant)).alreadyMerged, true);
    assert.deepEqual(repeat.writes(), [migrate]);
    const reuse = build({head: w.integrationSha, migrations: [{id: 55, head_sha: w.integrationSha, head_branch: 'trunk', path: '.github/workflows/migrate.yml',
      event: 'workflow_dispatch', status: 'in_progress', conclusion: null, created_at: new Date().toISOString()}]});
    assert.equal((await mergeStep(reuse.api, w.mergeEnv, instant)).migrationRunId, 55);
    assert.deepEqual(reuse.writes(), []);

    // A failed migration is reported in the receipt of a merge that did happen, and fails the job.
    const failed = build({migrationConclusion: 'failure'});
    await assert.rejects(mergeStep(failed.api, w.mergeEnv, instant), refusedAs('migration_not_successful'));
    const saved = readReleaseState('result', w.mergeEnv);
    assert.deepEqual({outcome: saved.outcome, mergeSha: saved.mergeSha, migrationConclusion: saved.migrationConclusion}, {outcome: 'merged', mergeSha: w.integrationSha, migrationConclusion: 'failure'});
    for (const run of [g, moved, raced, guarded, repeat, reuse, failed])
      assert.ok(run.calls.every(call => !/deployments|vercel/i.test(call.path)), 'the workflow never deploys');
  } finally { w.done(); }
});

test('typed receipt: outcome or typed refusal, bound to the dispatch ticket', () => {
  const w = world();
  try {
    // A dispatch that could not be authenticated has no release identity to report.
    recordReleaseRefusal(new ReleaseRefusal('handoff_unauthenticated'), 'verify', w.env);
    assert.deepEqual(releaseReceipt(w.env), {version: 1, kind: 'project-release-receipt', phase: 'integrate', ticket: w.handoff.nonce, repository: w.repo,
      runId: 777, runAttempt: 1, outcome: 'refused', reason: 'handoff_unauthenticated', step: 'verify', detail: ''});
    // The first refusal of a job is the one that is reported.
    recordReleaseRefusal(Error('later noise'), 'open', w.env);
    assert.equal(releaseReceipt(w.env).reason, 'handoff_unauthenticated');
  } finally { w.done(); }
  const expired = world();
  try {
    recordReleaseRefusal(new ReleaseRefusal('handoff_expired', 'late', {releaseId: expired.handoff.releaseId, attempt: 1, nonce: expired.handoff.nonce, phase: 'integrate'}), 'verify', expired.env);
    const receipt = releaseReceipt(expired.env);
    assert.deepEqual({outcome: receipt.outcome, reason: receipt.reason, releaseId: receipt.releaseId, nonce: receipt.nonce},
      {outcome: 'refused', reason: 'handoff_expired', releaseId: expired.handoff.releaseId, nonce: expired.handoff.nonce});
  } finally { expired.done(); }
  const done = world();
  try {
    writeReleaseState('handoff', done.handoff, done.env);
    writeReleaseState('result', {outcome: 'integrated', defaultBranch: 'trunk', baseSha: done.baseSha, integrationBranch: done.branch,
      integrationSha: done.integrationSha, prNumber: 12, qualificationRunId: 31}, done.env);
    const output = join(done.state, 'github-output');
    const receipt = finishStep({...done.env, GITHUB_OUTPUT: output});
    assert.deepEqual({outcome: receipt.outcome, releaseId: receipt.releaseId, nonce: receipt.nonce, attempt: receipt.attempt, prNumber: receipt.prNumber, runId: receipt.runId},
      {outcome: 'integrated', releaseId: done.handoff.releaseId, nonce: done.handoff.nonce, attempt: 1, prNumber: 12, runId: 777});
    assert.deepEqual(JSON.parse(readFileSync(join(done.state, RELEASE_RECEIPT_FILE), 'utf8')), receipt);
    const outputs = readFileSync(output, 'utf8');
    assert.match(outputs, new RegExp('^pr_number=12$', 'm'));
    assert.match(outputs, new RegExp('^head_sha=' + done.integrationSha + '$', 'm'));
    assert.match(outputs, new RegExp('^base_sha=' + done.baseSha + '$', 'm'));
    assert.match(outputs, /^outcome=integrated$/m);
    // An unexpected error after a recorded outcome is kept as a note; the outcome stands.
    recordReleaseRefusal(Error('boom'), 'open', done.env);
    assert.equal(releaseReceipt(done.env).outcome, 'integrated');
    assert.equal(releaseReceipt(done.env).note.reason, 'workflow_error');
  } finally { done.done(); }
});

test('replay: a handoff acts only in the first attempt of the first run that carries its ticket, before any write', async () => {
  for (const name of ['integrate', 'merge']) {
    const list = steps(job(name));
    const verify = list.findIndex(step => step.includes('project-release-handoff.mjs verify'));
    const unique = list.findIndex(step => step.includes('project-release-github.mjs unique'));
    const firstWrite = list.findIndex(step => /project-release-(?:integrate|github)\.mjs (?:build|push|open|merge|check|receipt)/.test(step));
    assert.ok(verify >= 0 && unique === verify + 1 && unique < firstWrite, name + ': replay refused right after authentication');
    assert.doesNotMatch(list[unique], /\$\{\{ inputs\./, name + ': no input interpolated into the step');
  }
  const w = world();
  try {
    writeReleaseState('handoff', w.handoff, w.env);
    const title = ticket => 'project-release integrate ' + ticket;
    const runs = list => scripted([[/^GET \/repos\/acme\/widgets\/actions\/workflows\/project-release\.yml\/runs\?/, () => ({data: {workflow_runs: list}})]]);
    const self = {id: 777, display_title: title(w.handoff.nonce)};
    assert.deepEqual(await uniqueStep(runs([self, {id: 700, display_title: title(hex(16))}]).api, w.env), {outcome: 'unique'});
    await assert.rejects(uniqueStep(runs([self, {id: 700, display_title: title(w.handoff.nonce)}]).api, w.env), refusedAs('dispatch_replayed'));
    await assert.rejects(uniqueStep(runs([{id: 700, display_title: title(w.handoff.nonce)}]).api, w.env), refusedAs('dispatch_unverifiable'));
    await assert.rejects(uniqueStep(runs([self]).api, {...w.env, GITHUB_RUN_ATTEMPT: '2'}), refusedAs('dispatch_replayed'));
    // A later run with the same ticket does not invalidate the first one.
    assert.deepEqual(await uniqueStep(runs([{id: 900, display_title: title(w.handoff.nonce)}, self]).api, w.env), {outcome: 'unique'});
  } finally { rmSync(w.env.PROJECT_RELEASE_STATE, {recursive: true, force: true}); }
});
