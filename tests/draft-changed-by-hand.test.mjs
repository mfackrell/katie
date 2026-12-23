// What a person does to the draft pull request of a finished coding task: he closes it, merges it, deletes its branch or adds to it. The tested commit of a
// covered project is accepted and delivered all the same; every other project keeps its earlier rule. A closed issue is found and used like an open one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const head = 'a'.repeat(40), base = 'b'.repeat(40), name = 'owner/project', origin = 'https://game-abcdef123-team.vercel.app/', projectId = randomUUID();
process.env.GITHUB_TOKEN = 'fixture-only'; process.env.PROJECT_PREVIEW_HOST_PATTERN = '^game-([a-z0-9]{9})-team\\.vercel\\.app$';

const project = {projectId, contractHash: 'c'.repeat(64), scenarioNames: ['Move'], packageScope: {baseSha: base, paths: ['app/game/']}};
const receipt = {version: 1, repository: name, run_id: 1, issue_number: 2, pr_url: `https://github.com/${name}/pull/3`, outcome: 'READY', tested_head_sha: head, reviewed_head_sha: head,
  checks: {build: 'success', test: 'true', review: 'pass', repair: 'skipped', retest: '', final_review: ''},
  projectAcceptance: {version: 1, projectId, contractHash: project.contractHash, headSha: head, passed: true, checks: [{name: 'Move', passed: true, detail: 'It moves.'}]}};
const task = {id: randomUUID(), kind: 'development', status: 'ready', repository_id: randomUUID(), repository_full_name: name, external: {issueNumber: 2, prUrl: receipt.pr_url, receipt}};
const draft = {number: 3, html_url: receipt.pr_url, state: 'open', draft: true, merged: false, changed_files: 1, head: {sha: head, ref: 'agent/issue-2-1-1', repo: {full_name: name}}, base: {sha: base, repo: {full_name: name}}};

// `pull` is the draft as it is found first, `later` as it is found when everything else has been read.
let world;
class Octokit {
  pulls = {get: async () => ({data: {...draft, ...(world.reads++ && world.later || world.pull)}})};
  issues = {listForRepo: async ({state}) => ({data: ['all', world.issue.state].includes(state) ? [world.issue] : []})};
  actions = {listWorkflowRuns: async () => ({data: {workflow_runs: []}}), listJobsForWorkflowRun: async () => ({data: {jobs: [{id: 5, name: 'build', conclusion: 'success', html_url: 'https://github.com/run/5'}]}}), downloadJobLogsForWorkflowRun: async () => ({data: 'PASS: rules'})};
  repos = {
    compareCommitsWithBasehead: async ({basehead}) => { assert.equal(basehead, base + '...' + head); return {data: {files: [{filename: 'app/game/page.tsx', status: 'added', additions: 3, deletions: 0, patch: '+ game'}], status: 'ahead', merge_base_commit: {sha: base}}}; },
    listDeployments: async ({sha}) => { assert.equal(sha, head); return {data: [{id: 7, sha, environment: 'Preview', production_environment: false, creator: {login: 'vercel[bot]'}}]}; },
    listDeploymentStatuses: async () => ({data: [{id: 8, state: 'success', environment: 'Preview', environment_url: origin, creator: {login: 'vercel[bot]'}}]}),
  };
}
const db = {
  rpc: async (fn, args) => { assert.deepEqual([fn, args], ['project_usage_metered', {p_project: projectId}]); return world.covered === 'unread' ? {data: null, error: {message: 'connection lost'}} : {data: world.covered, error: null}; },
  from: () => ({select() { return this; }, eq() { return this; }, update: async () => ({error: null}), maybeSingle: async () => ({data: {repository_full_name: name}, error: null})}),
};
const agents = modules({'@octokit/rest': {Octokit}, '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => db}})('@/lib/agents/development');
const found = state => { world = {covered: true, reads: 0, ...state}; };
const evidence = async state => { found(state); return agents.developmentEvidence(task, project); }, preview = async state => { found(state); return agents.developmentPreview(task, project); };

const closed = {state: 'closed'}, merged = {state: 'closed', draft: false, merged: true}, ready = {draft: false}, added = {head: {...draft.head, sha: 'd'.repeat(40)}};
const elsewhere = [false, 'unread'];

test('a verified commit is delivered whatever a person has done to its draft, and only in a covered project', async () => {
  const delivered = {url: origin, headSha: head, deploymentId: 7, statusId: 8, provider: 'vercel', immutable: true};
  assert.deepEqual(await preview({covered: false}), delivered);
  for (const pull of [closed, merged, ready, added]) {
    assert.deepEqual(await preview({pull}), delivered);
    assert.deepEqual(await preview({later: pull}), delivered);
    for (const covered of elsewhere) {
      await assert.rejects(preview({covered, pull}), /^Error: Preview draft no longer matches verified project head$/);
      await assert.rejects(preview({covered, later: pull}), /^Error: Preview draft changed during delivery verification$/);
    }
  }
  await assert.rejects(preview({pull: {head: {...draft.head, repo: {full_name: 'other/project'}}}}), /no longer matches/, 'a pull request of another repository');
});

test('a finished result is accepted when its draft was closed while its last checks were running, and only in a covered project', async () => {
  const accepted = await evidence({covered: false});
  assert.deepEqual([accepted.testedHeadSha, accepted.draft, accepted.packageDelta], [head, true, {baseSha: base, headSha: head, changedFiles: [{path: 'app/game/page.tsx'}]}]);
  for (const change of [{pull: closed}, {later: closed}]) {
    assert.deepEqual(await evidence(change), accepted);
    for (const covered of elsewhere) await assert.rejects(evidence({covered, ...change}), /^Error: Draft (?:evidence unavailable|changed while collecting)/);
  }
  // What a run hands over was never merged or changed before it was accepted.
  for (const pull of [merged, ready, added]) await assert.rejects(evidence({pull}), /^Error: Draft /);
});

test('the issue of a coding task is found when somebody has closed it', async () => {
  found({issue: {number: 2, state: 'closed', html_url: `https://github.com/${name}/issues/2`, title: '[agent] Game', body: `<!-- katie-managed-task:${task.id} -->`, user: {login: 'owner'}}});
  const seen = await agents.reconcileDevelopment({...task, status: 'dispatching', external: {attempted: true}}, project);
  assert.deepEqual([seen.status, seen.external.issueNumber], ['submitted', 2]);
});
