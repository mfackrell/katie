// General release phase of a Developer Orchestrator project.
//
// A project ends its development at "verifying": a verified head on a run
// branch and a deployed acceptance bound to it. It is not complete: only the
// step to "released", whose recorded results prove every outcome of the
// definition of done on production, sets the project "completed" (in SQL, in
// the same transaction). When (and only when) the owner's committed authorization for this project covers release to
// production, this module carries that head to production and proves it live:
//
//   requested -> integrating -> qualifying -> preview_verified -> merging
//     -> merged -> awaiting_production -> live_verifying -> released
//
// One small step per scheduler tick, idempotent, no model call. The state and
// every guard live in SQL (project_release_* functions); every repository
// write happens in the trusted workflow .github/workflows/project-release.yml,
// which this server only dispatches with a signed handoff; every external
// observation is re-validated here before it becomes state. The server holds
// no credential that chooses what is deployed: where the production runtime
// has the deploy hook of its default branch, it requests the production build
// of that branch's head once that head is verified (the merge commit itself, or
// a descendant whose own checks succeeded) and no other release of the
// repository merges or verifies production live; each request is recorded
// before the hook is called, then the hook's answer. Otherwise, and while the
// provider refuses the hook, it asks whoever operates production to deploy
// exactly that verified head. While it waits, a cause that needs a person is
// stated at once and again when it changes, and is not replaced by a statement
// that needs nobody until it is moot; once the default branch moved on from
// the head it is about, the new head's situation is stated at once (during an
// outage of the hook that lasted the notice period, that outage). A wait that
// needs nobody is stated once, after a notice period, and a hook whose requests
// were not accepted for that period is stated as needing a person; that outage
// ends only with an accepted request or a refused hook. Every action fits the
// project note whole. The only proof that production runs it is this code
// itself: it runs as production (VERCEL_ENV=production) at a commit that
// equals the default-branch head, is or contains the merge commit, and is
// verified. A request, a build status or a deployment record is never taken as
// that proof.
//
// A release failure is typed and terminal for the release. It keeps the
// project's verified evidence and leaves the project blocked and incomplete
// until the release is retried; only a product failure found on
// production returns the project to its repair (project_release_return). Nothing in this
// file names a project, a task, an issue or a path of one particular project.
import {createHash, randomBytes} from 'node:crypto';
import {Octokit} from '@octokit/rest';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {completionJson, immutablePreviewUrl} from '@/lib/agents/development';
import {advanceDeployedPreview, advanceDeployedProduction, verifyDeployedPreview, PreviewAccessUnavailable, type DeployedProgress} from '@/lib/projects/preview';
import {databaseAcceptanceStore, DEPLOYED_ACCEPTANCE_POLICY} from './deployed-acceptance';
import {digest} from './contract';
import type {DefinitionOfDone} from './definition-of-done';
import {advanceLiveChecks, ownerCheckSession, type LiveProgress} from './live-verification';
import {
  projectReleaseClosure, projectReleaseIssueComment, projectReleaseProductionRequest, projectReleaseStarted, projectReleaseStopped,
  projectReleaseWaiting, type ProjectReleaseFacts,
} from './completion';
import {RELEASE_POLICY, type ReleasePolicy} from './release-policy';
import {
  RELEASE_HANDOFF_KEY_ENV, RELEASE_MIGRATION_WORKFLOW, RELEASE_QUALIFICATION_WORKFLOW, RELEASE_RECEIPT_ARTIFACT, RELEASE_RECEIPT_FILE,
  RELEASE_WORKFLOW, encodeReleaseHandoff, releaseBranch, releasePrefixesValid, releaseTitle,
} from '../../scripts/project-release-handoff.mjs';

export type ReleaseState = 'requested' | 'integrating' | 'qualifying' | 'preview_verified' | 'merging' | 'merged' | 'awaiting_production'
  | 'live_verifying' | 'released' | 'failed';
export type ReleaseRow = {
  id: string; project_id: string; verified_sha: string; task_id: string; issue_number: number; repository: string; development_run_id: number;
  scope_prefixes: string[]; contract_hash: string; state: ReleaseState; attempt: number;
  dispatch_phase: 'integrate' | 'merge' | null; dispatch_nonce: string | null; dispatch_count: number; dispatched_at: string | null;
  default_branch: string | null; base_sha: string | null; integration_branch: string | null; integration_sha: string | null; pr_number: number | null;
  qualification_run_id: number | null; qualification_conclusion: string | null;
  merge_sha: string | null; migration_run_id: number | null;
  production_url: string | null; production_commit: string | null;
  live_acceptance: {url?: string; checkedAt?: string; checks?: unknown[]; definition?: {live?: {name: string}[]}} | null; acceptance_attempts: number;
  impediment: {kind?: string; state?: string; key?: string} | null;
  issue_comment_id: number | null; issue_closed_at: string | null; published_at: string | null; closed_at: string | null;
  lease: string; state_since: string; qualifying_at: string | null; merging_at: string | null; awaiting_production_at: string | null;
  released_at: string | null;
  /** Production builds of the default-branch head this release requested through the deploy hook (absent before the column existed). */
  production_request_head?: string | null; production_requested_at?: string | null; production_requests?: number; production_head_requests?: number;
  /** The default-branch head this release last saw while awaiting production, and when it first saw it (absent before the column existed). */
  production_head?: string | null; production_head_seen_at?: string | null;
  /** The last answer of the deploy hook (null before any answer), and since when no request was accepted (set while the
   * last answers were 'down': the start of the current outage); absent before the column existed. */
  production_request_outcome?: 'requested' | 'gone' | 'down' | null; production_unanswered_since?: string | null;
};
/** The answer of the deploy hook to one request. A refusal's reason never contains the hook URL; `error` names the error
 * when the hook gave no answer (status null). */
export type ProductionDeploy = {ok: true; id: string | null; state: string | null} | {ok: false; status: number | null; reason: string; error?: string};
/** Another release of the same repository that merges, verifies production live or awaits production. */
export type SiblingRelease = {id: string; state: ReleaseState; production_request_head: string | null; production_requested_at: string | null};
type Contract = Parameters<typeof verifyDeployedPreview>[1];
export type ReleaseProject = {id: string; status: string; verified_sha: string | null; result: string | null;
  spec: {name: string; finalContract: Contract} | null};

type TreeEntry = {path?: string; mode?: string; type?: string; sha?: string};
type WorkflowRun = {id: number; status: string | null; conclusion: string | null; event: string; path: string; head_sha: string;
  head_branch: string | null; created_at: string; run_started_at?: string | null; html_url?: string; display_title?: string;
  repository?: {full_name?: string} | null; head_repository?: {full_name?: string} | null};
type Deployment = {id: number; sha: string; environment: string; production_environment?: boolean; creator?: {login?: string} | null};
type Job = {name: string; status: string | null; conclusion: string | null; head_sha?: string; run_id?: number};
type DeploymentStatus = {id: number; state: string; environment?: string; environment_url?: string; creator?: {login?: string} | null};
type Pull = {number: number; state: string; draft?: boolean; merged?: boolean; head: {sha: string; ref: string; repo?: {full_name?: string} | null};
  base: {ref: string}};
type Repo = {owner: string; repo: string};
// The part of the GitHub client this phase uses (an Octokit instance satisfies it).
export type ReleaseGithub = {
  repos: {
    get(a: Repo): Promise<{data: {default_branch: string}}>;
    listDeployments(a: Repo & {sha: string; per_page: number}): Promise<{data: Deployment[]}>;
    listDeploymentStatuses(a: Repo & {deployment_id: number; per_page: number}): Promise<{data: DeploymentStatus[]}>;
    compareCommitsWithBasehead(a: Repo & {basehead: string; per_page?: number}): Promise<{data: {status: string; behind_by: number; merge_base_commit?: {commit: {tree: {sha: string}}}}}>;
  };
  git: {
    getRef(a: Repo & {ref: string}): Promise<{data: {object: {sha: string}}}>;
    getCommit(a: Repo & {commit_sha: string}): Promise<{data: {sha: string; tree: {sha: string}; parents: {sha: string}[]}}>;
    getTree(a: Repo & {tree_sha: string}): Promise<{data: {truncated?: boolean; tree: TreeEntry[]}}>;
  };
  pulls: {get(a: Repo & {pull_number: number}): Promise<{data: Pull}>};
  actions: {
    createWorkflowDispatch(a: Repo & {workflow_id: string; ref: string; inputs: Record<string, string>}): Promise<unknown>;
    listWorkflowRuns(a: Repo & {workflow_id: string; per_page: number; event?: string; head_sha?: string; branch?: string; created?: string}):
      Promise<{data: {workflow_runs: WorkflowRun[]}}>;
    listWorkflowRunArtifacts(a: Repo & {run_id: number; per_page: number}):
      Promise<{data: {artifacts: {id: number; name: string; expired: boolean; size_in_bytes: number}[]}}>;
    downloadArtifact(a: Repo & {artifact_id: number; archive_format: string}): Promise<{data: unknown}>;
    listJobsForWorkflowRun(a: Repo & {run_id: number; per_page: number; filter: 'latest'}): Promise<{data: {jobs: Job[]}}>;
  };
  issues: {
    get(a: Repo & {issue_number: number}): Promise<{data: {state: string; pull_request?: unknown}}>;
    listComments(a: Repo & {issue_number: number; per_page: number; page?: number}): Promise<{data: {id: number; body?: string | null}[]}>;
    createComment(a: Repo & {issue_number: number; body: string}): Promise<{data: {id: number}}>;
    update(a: Repo & {issue_number: number; state: 'closed'; state_reason: 'completed'}): Promise<{data: {state: string}}>;
  };
};
export type ReleaseDeps = {
  rpc<T>(name: string, args: Record<string, unknown>): Promise<T>;
  github(): ReleaseGithub;
  project(id: string): Promise<ReleaseProject | null>;
  /** One tick of the incremental deployed acceptance: the complete result, or progress (pending / infrastructure unavailable). */
  acceptance: (preview: {url: string; headSha: string; deploymentId: number; statusId: number}, contract: Contract, projectId: string) =>
    Promise<Acceptance | AcceptanceProgress>;
  /** The same acceptance against the configured production origin. */
  liveAcceptance: (target: {origin: string; headSha: string}, contract: Contract, projectId: string) => Promise<Acceptance | AcceptanceProgress>;
  /** The owner's current definition of done, or null when none was recorded. */
  definition(projectId: string): Promise<{definition: DefinitionOfDone; hash: string} | null>;
  /** One tick of its live checks on the running production. */
  liveChecks(target: {origin: string; headSha: string}, definition: DefinitionOfDone, hash: string, projectId: string): Promise<LiveProgress>;
  archiveJson(zip: Buffer, entryName: string): unknown;
  immutableUrl(raw: unknown): string | null;
  /** Requests the production build of the default-branch head through the configured deploy hook. It never throws: a
   * refusal is {ok: false} with the HTTP status (null when the hook could not be reached) and a reason without the URL. */
  productionDeploy(hook: string): Promise<ProductionDeploy>;
  /** The other releases of the repository in merging, live_verifying or awaiting_production; rejects when they cannot be read. */
  siblingReleases(repository: string, exceptId: string): Promise<SiblingRelease[]>;
  /** The verified heads that earlier releases of the project merged, newest first; rejects when they cannot be read. */
  mergedHeads(projectId: string, exceptId: string): Promise<string[]>;
  env: Record<string, string | undefined>;
  now(): number;
  nonce(): string;
  policy: ReleasePolicy;
  /** When this server invocation started (one deployed acceptance step needs up to DEPLOYED_ACCEPTANCE_POLICY.browserBudgetMs of it). */
  startedAt: number;
};
type Acceptance = {passed: boolean; checks: {name: string; passed: boolean; detail: string; sessionUnavailable?: true}[]} & Record<string, unknown>;
export type AcceptanceProgress = {state: 'pending' | 'unavailable'; reason: string | null; detail: string};
const progressOf = (value: Acceptance | AcceptanceProgress): AcceptanceProgress | null =>
  !('checks' in value) && ((value as AcceptanceProgress).state === 'pending' || (value as AcceptanceProgress).state === 'unavailable') ? value as AcceptanceProgress : null;
// The complete result of a progress object, or the progress itself.
export function acceptanceOutcome(progress: DeployedProgress<Acceptance>): Acceptance | AcceptanceProgress {
  return progress.state === 'complete' ? progress.result : progress;
}
export type ReleaseTick = {claimed: 0; reason?: string} | {claimed: 1; release: string; state: ReleaseState; action: string};

const workflowPath = (name: string) => '.github/workflows/' + name;
const elapsed = (since: string | null | undefined, now: number) => since ? Math.max(0, (now - Date.parse(since)) / 1000) : 0;
const repoOf = (row: ReleaseRow): Repo => { const [owner, repo] = row.repository.split('/'); return {owner, repo}; };
const stateCode = (error: unknown) => /PROJECT_RELEASE_[A-Z_]+/.exec(error instanceof Error ? error.message : '')?.[0] ?? null;
const httpStatus = (error: unknown) => { const status = (error as {status?: unknown} | null)?.status; return typeof status === 'number' ? status : null; };
const short = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);
const runUrl = (row: ReleaseRow, run: {id: number; html_url?: string}) => run.html_url ?? `https://github.com/${row.repository}/actions/runs/${run.id}`;
const vercel = (login: string | undefined) => login?.toLowerCase() === 'vercel[bot]';
// The required check of the qualification workflow; a draft run names it differently and never counts.
const QUALIFICATION_GATE_JOB = 'gate';
// The website reviews of a push to the default branch (a subset of the qualification, compiled strictly).
const RELEASE_WEBSITE_WORKFLOW = 'website-reviews.yml';
// Every check that a default-branch head other than the merge needs on exactly that commit (headChecked), as each
// statement names it that asks a person to deploy a head or says when the release requests one. A statement that named
// fewer would have a person deploy a head that the release then refuses, or name a time at which it requests nothing.
const HEAD_CHECKS = `qualification (${RELEASE_QUALIFICATION_WORKFLOW} with its ${QUALIFICATION_GATE_JOB} job), production migration `
  + `(${RELEASE_MIGRATION_WORKFLOW}) and website review (${RELEASE_WEBSITE_WORKFLOW}, where a push run of it exists)`;
const succeeded = (whose: string) => `${whose} own ${HEAD_CHECKS} succeeded`;
const SHA = /^[a-f0-9]{40}$/;

// What a person can do about a typed stop. General wording per reason family.
function minimumAction(reason: string, row: ReleaseRow): string {
  if (reason === 'release_not_authorized') return 'The owner authorization for this project no longer covers release to production. Approve a delivery authorization that includes the release stage; the operator can then retry this release.';
  if (reason === 'qualification_failed' || reason === 'qualification_timeout') return `Inspect the full qualification run of the integration commit in ${row.repository}. The verified project is unchanged; after the cause is resolved the operator can retry this release.`;
  if (reason === 'migration_failed' || reason === 'migration_unobserved' || reason === 'migration_timeout') return `The merge is on the default branch but the production migration did not succeed. Resolve the migration in ${row.repository}; the operator can then retry this release, which resumes after the merge.`;
  if (reason === 'production_deployment_timeout') return `Deploy exactly the default-branch head of ${row.repository} to production once it contains ${row.merge_sha} and ${succeeded('its')}; the operator can then retry this release, which resumes at awaiting production, requests that head itself with a usable deploy hook, and continues once production runs it.`;
  if (reason === 'live_acceptance_failed' || reason === 'live_acceptance_timeout') return `The production deployment of ${row.merge_sha} did not pass the approved acceptance. Inspect the recorded failures; after production is corrected the operator can retry this release.`;
  if (reason === 'preview_acceptance_infrastructure' || reason === 'live_acceptance_infrastructure') return `The deployed acceptance could not be completed because the deployment or the browser runtime stayed unavailable; no product failure was found. After the cause is resolved the operator can retry this release.`;
  if (reason === 'base_moved') return `The default branch of ${row.repository} kept moving while this release was qualified. Retry the release when the branch is quiet.`;
  return `Inspect the recorded release evidence for ${row.repository}; after the cause is resolved the operator can retry this release (project_release_retry).`;
}

class Ctx {
  constructor(readonly deps: ReleaseDeps, public row: ReleaseRow) {}
  private cachedProject: ReleaseProject | null | undefined;
  private cachedDefault: string | undefined;
  get policy() { return this.deps.policy; }
  get now() { return this.deps.now(); }
  get gh() { return this.deps.github(); }
  get repo() { return repoOf(this.row); }
  async project(): Promise<ReleaseProject> {
    if (this.cachedProject === undefined) this.cachedProject = await this.deps.project(this.row.project_id);
    const p = this.cachedProject;
    if (!p || p.status !== (this.row.state === 'released' ? 'completed' : 'verifying') || p.verified_sha !== this.row.verified_sha || !p.spec?.finalContract
      || digest(p.spec.finalContract) !== this.row.contract_hash) throw Error('PROJECT_RELEASE_PROJECT_CHANGED');
    return p;
  }
  async defaultBranch(): Promise<string> {
    if (!this.cachedDefault) this.cachedDefault = (await this.gh.repos.get(this.repo)).data.default_branch;
    if (!/^[A-Za-z0-9._/-]{1,200}$/.test(this.cachedDefault ?? '')) throw Error('Default branch unavailable');
    return this.cachedDefault;
  }
  async facts(): Promise<ProjectReleaseFacts> {
    const r = this.row, p = await this.deps.project(r.project_id).catch(() => null);
    return {name: p?.spec?.name ?? 'project ' + r.project_id, repository: r.repository, issueNumber: r.issue_number, verifiedSha: r.verified_sha,
      prNumber: r.pr_number, mergeSha: r.merge_sha, qualificationRunId: r.qualification_run_id, migrationRunId: r.migration_run_id,
      productionUrl: r.production_url, liveUrl: r.live_acceptance?.url ?? null, liveChecks: r.live_acceptance?.checks?.length ?? null,
      checkedAt: r.live_acceptance?.checkedAt ?? null, productionCommit: r.production_commit,
      proven: r.live_acceptance?.definition?.live?.map(check => check.name) ?? null};
  }
  async transition(to: ReleaseState, evidence: Record<string, unknown>, text: string | null = null) {
    this.row = {...await this.deps.rpc<ReleaseRow>('project_release_transition',
      {p_id: this.row.id, p_lease: this.row.lease, p_to: to, p_evidence: evidence, p_text: text}), lease: this.row.lease};
    return this.row;
  }
  async record(kind: string, evidence: Record<string, unknown>, text: string | null = null) {
    this.row = {...await this.deps.rpc<ReleaseRow>('project_release_record',
      {p_id: this.row.id, p_lease: this.row.lease, p_kind: kind, p_evidence: evidence, p_text: text}), lease: this.row.lease};
    return this.row;
  }
  // Typed, terminal for this release. The project is blocked, not complete.
  async fail(reason: string, evidence: Record<string, unknown>, summary: string): Promise<number> {
    const text = projectReleaseStopped(await this.facts(), reason, this.row.state, summary, minimumAction(reason, this.row));
    await this.deps.rpc('project_release_fail', {p_id: this.row.id, p_lease: this.row.lease, p_reason: reason,
      p_evidence: {...evidence, summary: summary.slice(0, 900)}, p_text: text.slice(0, 12000)});
    this.row = {...this.row, state: 'failed'};
    return 0;
  }
  // Stated once per kind and state, and per key when it names what it concerns (for example a commit and the causes
  // found on it), so a changed cause is stated again (the database deduplicates the same way); the release keeps waiting.
  async impediment(kind: string, detail: string, action: string, key?: string) {
    if (this.row.impediment?.kind === kind && this.row.impediment?.state === this.row.state && this.row.impediment?.key === key) return;
    const text = projectReleaseWaiting(await this.facts(), kind, detail, action);
    await this.record('impediment', {kind, detail: detail.slice(0, 900), minimumAction: action.slice(0, 700), ...key === undefined ? {} : {key}},
      text.slice(0, 12000));
  }
  // The default branch moved (or the integration became unusable) before the merge: start a fresh attempt.
  async reintegrate(reason: string, evidence: Record<string, unknown>): Promise<number> {
    try {
      await this.deps.rpc('project_release_reintegrate', {p_id: this.row.id, p_lease: this.row.lease, p_reason: reason, p_evidence: evidence,
        p_max_attempts: this.policy.maxAttempts});
      return 0;
    } catch (error) {
      if (stateCode(error) !== 'PROJECT_RELEASE_ATTEMPTS_EXHAUSTED') throw error;
      return this.fail(reason, {...evidence, attempts: this.row.attempt},
        `The release was integrated ${this.row.attempt} times and could not be merged (${reason.replace(/_/g, ' ')}).`);
    }
  }
}

// ---------------------------------------------------------------------------
// Dispatch of the trusted workflow and observation of its typed receipt.
// ---------------------------------------------------------------------------
async function dispatch(ctx: Ctx, phase: 'integrate' | 'merge', defaultBranch: string) {
  const r = ctx.row, key = ctx.deps.env[RELEASE_HANDOFF_KEY_ENV] ?? '';
  const project = await ctx.project();
  const handoff = encodeReleaseHandoff({releaseId: r.id, attempt: r.attempt, nonce: r.dispatch_nonce!, phase, projectId: r.project_id, taskId: r.task_id,
    issueNumber: r.issue_number, repository: r.repository, verifiedSha: r.verified_sha, developmentRunId: r.development_run_id,
    scopePrefixes: r.scope_prefixes, title: releaseTitle(project.spec!.name), expiresAt: ctx.now + ctx.policy.handoffValiditySeconds * 1000,
    ...(phase === 'merge' ? {expectedHead: r.integration_sha!, expectedBase: r.base_sha!, prNumber: r.pr_number!} : {})}, key, ctx.now);
  try {
    await ctx.gh.actions.createWorkflowDispatch({...ctx.repo, workflow_id: RELEASE_WORKFLOW, ref: defaultBranch,
      inputs: {phase, ticket: r.dispatch_nonce!, handoff}});
  } catch (error) {
    // The dispatch may or may not have been accepted. The claim is recorded; the
    // observation below decides, and a run that never appears is dispatched again.
    console.error('[Projects] Release workflow dispatch uncertain', {release: r.id, phase, status: httpStatus(error)});
  }
}

// Preconditions of any dispatch, checked before the claim is written.
async function dispatchable(ctx: Ctx): Promise<string | null> {
  const key = ctx.deps.env[RELEASE_HANDOFF_KEY_ENV];
  if (!key || key.length < 32) {
    await ctx.impediment('release_dispatch_unavailable', 'The signing key of the workflow handoff is not available to this runtime.',
      'Provide the existing handoff signing key to the production runtime. No other change is needed.');
    return null;
  }
  if (!releasePrefixesValid(ctx.row.scope_prefixes)) throw Error('Release scope prefixes are invalid');
  return ctx.defaultBranch();
}

async function redispatch(ctx: Ctx, phase: 'integrate' | 'merge', reason: string, evidence: Record<string, unknown>, summary: string): Promise<number> {
  if (ctx.row.dispatch_count >= ctx.policy.maxDispatches) return ctx.fail(reason, {...evidence, dispatches: ctx.row.dispatch_count}, summary);
  const defaultBranch = await dispatchable(ctx);
  if (!defaultBranch) return ctx.policy.pollSeconds.error;
  await ctx.record('dispatch', {nonce: ctx.deps.nonce(), reason});
  await dispatch(ctx, phase, defaultBranch);
  return ctx.policy.pollSeconds.dispatch;
}

async function releaseRun(ctx: Ctx, defaultBranch: string): Promise<WorkflowRun | null> {
  const r = ctx.row, since = new Date(Date.parse(r.dispatched_at!) - 5 * 60 * 1000).toISOString().slice(0, 19) + 'Z';
  const {data} = await ctx.gh.actions.listWorkflowRuns({...ctx.repo, workflow_id: RELEASE_WORKFLOW, event: 'workflow_dispatch', created: '>=' + since,
    per_page: 50});
  // Only a run of the default-branch definition counts: another branch could carry another workflow under the same ticket.
  // The first run that carries the ticket is the dispatch; any later one is a replay that the workflow refuses.
  return data.workflow_runs.filter(run => run.path === workflowPath(RELEASE_WORKFLOW) && run.event === 'workflow_dispatch'
    && run.head_branch === defaultBranch && run.repository?.full_name === r.repository && run.head_repository?.full_name === r.repository
    && typeof run.display_title === 'string' && run.display_title.split(/\s+/).includes(r.dispatch_nonce!)).sort((a, b) => a.id - b.id)[0] ?? null;
}

type Receipt = Record<string, unknown> & {outcome?: string; reason?: string};
async function releaseReceipt(ctx: Ctx, run: WorkflowRun, phase: string): Promise<Receipt | null> {
  const {data} = await ctx.gh.actions.listWorkflowRunArtifacts({...ctx.repo, run_id: run.id, per_page: 20});
  const artifact = data.artifacts.find(a => a.name === RELEASE_RECEIPT_ARTIFACT && !a.expired && a.size_in_bytes <= 1_000_000);
  if (!artifact) return null;
  const download = await ctx.gh.actions.downloadArtifact({...ctx.repo, artifact_id: artifact.id, archive_format: 'zip'});
  let raw: unknown;
  try { raw = ctx.deps.archiveJson(Buffer.from(download.data as ArrayBuffer), RELEASE_RECEIPT_FILE); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const receipt = raw as Receipt, r = ctx.row;
  const bound = receipt.version === 1 && receipt.kind === 'project-release-receipt' && receipt.phase === phase && receipt.ticket === r.dispatch_nonce
    && receipt.repository === r.repository && receipt.runId === run.id
    && (receipt.releaseId === undefined || receipt.releaseId === r.id) && (receipt.nonce === undefined || receipt.nonce === r.dispatch_nonce)
    && (receipt.attempt === undefined || receipt.attempt === r.attempt);
  const identified = receipt.releaseId === r.id && receipt.nonce === r.dispatch_nonce && receipt.attempt === r.attempt;
  if (!bound || (receipt.outcome !== 'refused' && !identified)) return {outcome: 'refused', reason: 'release_receipt_invalid'};
  return receipt;
}

// The run of the current dispatch: null while it is not finished, otherwise its receipt (or the typed way it ended without one).
async function observeDispatch(ctx: Ctx, phase: 'integrate' | 'merge'): Promise<{wait: number} | {run: WorkflowRun; receipt: Receipt}> {
  const defaultBranch = await ctx.defaultBranch();
  const run = await releaseRun(ctx, defaultBranch);
  if (!run) {
    if (elapsed(ctx.row.dispatched_at, ctx.now) < ctx.policy.dispatchGraceSeconds) return {wait: ctx.policy.pollSeconds.dispatch};
    return {wait: await redispatch(ctx, phase, 'dispatch_unobserved', {phase, nonce: ctx.row.dispatch_nonce},
      'The release workflow was dispatched repeatedly and no run appeared.')};
  }
  if (run.status !== 'completed') return {wait: ctx.policy.pollSeconds.dispatch};
  const receipt = await releaseReceipt(ctx, run, phase);
  if (!receipt) return {wait: await redispatch(ctx, phase, 'workflow_failed', {phase, runId: run.id, conclusion: run.conclusion, url: runUrl(ctx.row, run)},
    `The release workflow run ${runUrl(ctx.row, run)} ended (${run.conclusion ?? 'unknown'}) without a typed receipt.`)};
  return {run, receipt};
}

// A refusal of the workflow: dispatched again when the cause is transient, otherwise final.
async function refused(ctx: Ctx, phase: 'integrate' | 'merge', run: WorkflowRun, receipt: Receipt): Promise<number> {
  const reason = /^[a-z][a-z0-9_]{2,63}$/.test(String(receipt.reason)) ? String(receipt.reason) : 'workflow_refused';
  const evidence = {phase, runId: run.id, url: runUrl(ctx.row, run), step: receipt.step ?? null, detail: String(receipt.detail ?? '').slice(0, 900),
    observedHead: receipt.observedHead ?? null, qualificationRunId: receipt.qualificationRunId ?? null,
    qualificationConclusion: receipt.qualificationConclusion ?? null};
  const summary = `The release workflow refused the ${phase} phase (${reason.replace(/_/g, ' ')}): ${evidence.detail || 'see ' + evidence.url}`;
  if (['handoff_expired', 'github_error', 'workflow_error', 'integration_push_failed', 'default_branch_unavailable'].includes(reason))
    return redispatch(ctx, phase, reason, evidence, summary);
  if (reason === 'integration_branch_conflict' && phase === 'integrate') return ctx.reintegrate(reason, evidence);
  return ctx.fail(reason, evidence, summary);
}

// ---------------------------------------------------------------------------
// Re-validation of what the workflow reports.
// ---------------------------------------------------------------------------
class Unverifiable extends Error {}

// Returns the first violation, or null: under every approved prefix, what only the project changed since its baseline is
// as at the verified head, what only the default branch changed is as at the base, and nothing outside the prefixes
// differs from the base. A file that both changed was merged by the workflow, which makes the same merge again before it
// merges the pull request; here it only has to be there. Guided walk over tree objects; a truncated listing fails closed.
export async function releaseTreeViolation(gh: ReleaseGithub, repo: Repo, trees: {baseline: string; base: string; integration: string; verified: string},
  prefixes: readonly string[]): Promise<string | null> {
  const cache = new Map<string, Map<string, TreeEntry>>();
  let calls = 0;
  const list = async (sha: string | null | undefined) => {
    if (!sha) return new Map<string, TreeEntry>();
    const known = cache.get(sha);
    if (known) return known;
    if (++calls > 400) throw new Unverifiable('Too many tree objects');
    const {data} = await gh.git.getTree({...repo, tree_sha: sha});
    if (data.truncated) throw new Unverifiable('Truncated tree listing');
    const map = new Map(data.tree.filter(entry => typeof entry.path === 'string').map(entry => [entry.path!, entry]));
    cache.set(sha, map);
    return map;
  };
  const entryAt = async (tree: string, segments: string[]) => {
    let current: TreeEntry | null = {type: 'tree', sha: tree, mode: '040000'};
    for (const segment of segments) {
      if (!current || current.type !== 'tree') return null;
      current = (await list(current.sha)).get(segment) ?? null;
    }
    return current;
  };
  const same = (x: TreeEntry | null, y: TreeEntry | null) => (x?.sha ?? null) === (y?.sha ?? null) && (x?.mode ?? null) === (y?.mode ?? null);
  const merged = async (baseline: TreeEntry | null, base: TreeEntry | null, verified: TreeEntry | null, integration: TreeEntry | null,
    path: string): Promise<string | null> => {
    if (same(verified, baseline) || same(verified, base))
      return same(integration, base) ? null : `the default branch's content is not kept at ${path}`;
    if (same(base, baseline)) return same(integration, verified) ? null : `the approved change is not identical to the verified head at ${path}`;
    const sides = [baseline, base, verified, integration];
    if (sides.every(entry => !entry || entry.type === 'tree')) {
      const lists = await Promise.all(sides.map(entry => list(entry?.sha)));
      for (const name of new Set(lists.flatMap(entries => [...entries.keys()]))) {
        const [a, b, c, d] = lists.map(entries => entries.get(name) ?? null);
        const violation = await merged(a, b, c, d, path.replace(/\/$/, '') + '/' + name);
        if (violation) return violation;
      }
      return null;
    }
    return integration?.type === 'blob' && base?.type === 'blob' && verified?.type === 'blob' ? null : `a change of both sides is not merged at ${path}`;
  };
  for (const prefix of prefixes) {
    const directory = prefix.endsWith('/'), kind = directory ? 'tree' : 'blob';
    const segments = (directory ? prefix.slice(0, -1) : prefix).split('/');
    const theirs = await entryAt(trees.verified, segments), found = await entryAt(trees.integration, segments);
    if (theirs && theirs.type !== kind) return `the verified head has a ${theirs.type} at the approved ${directory ? 'directory' : 'file'} ${prefix}`;
    const own = async (root: string) => { const entry = await entryAt(root, segments); return entry?.type === kind ? entry : null; };
    const violation = await merged(await own(trees.baseline), await own(trees.base), theirs, found?.type === kind ? found : null, prefix);
    if (violation) return violation;
  }
  const tree = (entry?: TreeEntry) => !entry || entry.type === 'tree', blob = (entry?: TreeEntry) => !entry || entry.type === 'blob';
  const walk = async (base: string | null, integration: string | null, path: string): Promise<string | null> => {
    if (base === integration) return null;
    const [before, after] = [await list(base), await list(integration)];
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const x = before.get(name), y = after.get(name), child = path + name;
      if (x && y && x.sha === y.sha && x.mode === y.mode && x.type === y.type) continue;
      if (prefixes.some(prefix => prefix.endsWith('/') && child.startsWith(prefix))) continue;
      if (prefixes.includes(child + '/') && tree(x) && tree(y)) continue;
      if (prefixes.includes(child) && blob(x) && blob(y)) continue;
      if (prefixes.some(prefix => prefix.startsWith(child + '/')) && tree(x) && tree(y)) {
        const violation = await walk(x?.sha ?? null, y?.sha ?? null, child + '/');
        if (violation) return violation;
        continue;
      }
      return `a path outside the approved scope differs from the default branch: ${child}`;
    }
    return null;
  };
  return walk(trees.base, trees.integration, '');
}

async function contains(ctx: Ctx, commit: string, head: string): Promise<boolean> {
  if (commit === head) return true;
  try {
    const {data} = await ctx.gh.repos.compareCommitsWithBasehead({...ctx.repo, basehead: commit + '...' + head, per_page: 1});
    return ['identical', 'ahead'].includes(data.status) && data.behind_by === 0;
  } catch (error) { if (httpStatus(error) === 404) return false; throw error; }
}

type Found = {deploymentId: number; statusId: number; url: string};
// The Preview deployment of exactly this commit, announced by the hosting provider
// itself with an immutable deployment URL. Statuses from any other author never count.
async function previewDeployment(ctx: Ctx, sha: string): Promise<Found | null> {
  const {data} = await ctx.gh.repos.listDeployments({...ctx.repo, sha, per_page: 100});
  for (const candidate of data) {
    if (candidate.sha !== sha || !vercel(candidate.creator?.login) || candidate.production_environment !== false
      || !/^preview(?:\s|$|[-_/])/i.test(candidate.environment)) continue;
    const {data: statuses} = await ctx.gh.repos.listDeploymentStatuses({...ctx.repo, deployment_id: candidate.id, per_page: 1});
    const status = statuses[0];
    if (!status || status.state !== 'success' || !vercel(status.creator?.login)) continue;
    if (status.environment && status.environment.toLowerCase() !== candidate.environment.toLowerCase()) continue;
    const url = ctx.deps.immutableUrl(status.environment_url);
    if (url) return {deploymentId: candidate.id, statusId: status.id, url};
  }
  return null;
}

// The configured production origin (exact https origin, no path): explicit
// configuration first, otherwise the hosting provider's system variable.
export function releaseProductionOrigin(env: Record<string, string | undefined>): string | null {
  const raw = env.PROJECT_RELEASE_PRODUCTION_ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL : '');
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/'
      || !/^[a-z0-9.-]+$/.test(url.hostname) || !url.hostname.includes('.') || raw.replace(/\/$/, '') !== url.origin) return null;
    return url.origin;
  } catch { return null; }
}

// Is the repository being released the one this server runs from? Only then can
// the runtime prove what production runs; unknown counts as no (fail closed).
export function releaseOwnRepository(repository: string, env: Record<string, string | undefined>): boolean {
  const owner = env.VERCEL_GIT_REPO_OWNER, slug = env.VERCEL_GIT_REPO_SLUG;
  return Boolean(owner && slug) && (owner + '/' + slug).toLowerCase() === repository.toLowerCase();
}

// The deploy hook of the production runtime's default branch, when configured
// (PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK): an https URL without credentials,
// port, query or fragment. Requesting it builds the head of that branch for
// production; it cannot choose what is built. Anything else counts as absent.
export function releaseProductionHook(env: Record<string, string | undefined>): string | null {
  const raw = env.PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || !/^[a-z0-9.-]+$/.test(url.hostname) || !url.hostname.includes('.') || url.pathname.length < 2) return null;
    return url.href;
  } catch { return null; }
}

// The existing deployed acceptance of the project (scenarios and visual checks),
// through the existing protected access. Returns the delay until the next look.
async function accept(ctx: Ctx, on: 'preview' | 'production', headSha: string, url: string, invoke: () => Promise<Acceptance | AcceptanceProgress>,
  success: (result: Acceptance) => Record<string, unknown>): Promise<number> {
  // The route has a hard limit; a deployed acceptance step starts only while enough of it remains.
  if (ctx.now - ctx.deps.startedAt > ctx.policy.acceptanceStartBudgetMs) return ctx.policy.pollSeconds.busy;
  let result: Acceptance;
  try {
    const outcome = await invoke(), progress = progressOf(outcome);
    if (progress?.state === 'pending') {
      // Units remain; an infrastructure fault is stated (deduplicated) but never counted as an acceptance attempt.
      if (progress.reason) await ctx.impediment(on + '_acceptance_retrying', `The deployed acceptance of ${url} met an infrastructure fault (${progress.reason}) and retries: ${progress.detail}`,
        'No action is needed while the retries last; the release continues by itself when the deployment and the browser runtime respond.');
      return ctx.policy.pollSeconds.busy;
    }
    if (progress?.state === 'unavailable')
      return ctx.fail(on === 'preview' ? 'preview_acceptance_infrastructure' : 'live_acceptance_infrastructure', {url, headSha, reason: progress.reason, detail: progress.detail.slice(0, 900)},
        `The deployed acceptance of ${url} could not be completed: infrastructure (${progress.reason}) stayed unavailable. No product failure was found.`);
    result = outcome as Acceptance;
  }
  catch (error) {
    if (!(error instanceof PreviewAccessUnavailable) && (error as Error | null)?.name !== 'PreviewAccessUnavailable') throw error;
    await ctx.impediment(on + '_access_unavailable', `The protected ${on} deployment ${url} did not accept the existing acceptance connection.`,
      'Restore the existing protected acceptance connection of the production runtime. Deployment protection stays enabled.');
    return ctx.policy.pollSeconds.acceptanceRetry;
  }
  if (result.passed) {
    await ctx.transition(on === 'preview' ? 'preview_verified' : 'released', success(result));
    return 0;
  }
  const failures = result.checks.filter(check => !check.passed).map(check => (check.name + ': ' + check.detail).slice(0, 600)).slice(0, 12);
  if (on === 'production') return productFailure(ctx, result, url, headSha, failures);
  await ctx.record('acceptance_attempt', {headSha, url, failures});
  if (ctx.row.acceptance_attempts >= ctx.policy.maxAcceptanceAttempts)
    return ctx.fail('preview_acceptance_failed', {url, headSha, attempts: ctx.row.acceptance_attempts, failures},
      `The approved deployed acceptance failed ${ctx.row.acceptance_attempts} times against ${url}: ${failures.slice(0, 3).join('; ')}`);
  return ctx.policy.pollSeconds.acceptanceRetry;
}

// The live product does not do what was asked. Every failed result was confirmed (a live check runs twice), so the project
// returns to the repair of its accepted package; the second failure of the same outcome is the owner's to know.
async function productFailure(ctx: Ctx, result: Acceptance, url: string, headSha: string, failures: string[]): Promise<number> {
  const evidence = {url, headSha, failures, findings: failures, acceptance: result};
  let answer: {returned?: boolean; limit?: string; unmet?: string[]} | null = null;
  try { answer = await ctx.deps.rpc('project_release_return', {p_id: ctx.row.id, p_lease: ctx.row.lease, p_evidence: evidence}); }
  // A failed check that no outcome names has no outcome to repair; it is reported as before.
  catch (error) { if (stateCode(error) !== 'PROJECT_RELEASE_EVIDENCE_INVALID') throw error; }
  if (answer?.returned) { ctx.row = {...ctx.row, state: 'failed'}; return 0; }
  return ctx.fail('live_acceptance_failed', {...evidence, unmet: answer?.unmet ?? [], limit: answer?.limit ?? null},
    (answer?.limit === 'repeated' ? 'The same outcome failed on production again after its repair, so no further attempt was started. ' : '')
      + `The live product at ${url} does not pass: ${failures.slice(0, 3).join('; ')}`);
}

// ---------------------------------------------------------------------------
// The states.
// ---------------------------------------------------------------------------
async function requested(ctx: Ctx): Promise<number> {
  // Nothing is integrated that could not be proven live afterwards.
  if (!releaseOwnRepository(ctx.row.repository, ctx.deps.env))
    return ctx.fail('production_unverifiable', {repository: ctx.row.repository},
      `This runtime cannot prove what production of ${ctx.row.repository} runs, so the release does not start. Nothing was changed.`);
  if (!releaseProductionOrigin(ctx.deps.env)) {
    await ctx.impediment('production_origin_unavailable', 'The production origin is not configured for this runtime.',
      'Configure PROJECT_RELEASE_PRODUCTION_ORIGIN (or the provider production URL) for the production runtime. Nothing else is needed.');
    return ctx.policy.pollSeconds.error;
  }
  const defaultBranch = await dispatchable(ctx);
  if (!defaultBranch) return ctx.policy.pollSeconds.error;
  await ctx.project();
  const first = ctx.row.attempt === 1;
  await ctx.transition('integrating', {nonce: ctx.deps.nonce()}, first ? projectReleaseStarted(await ctx.facts()) : null);
  await dispatch(ctx, 'integrate', defaultBranch);
  return ctx.policy.pollSeconds.dispatch;
}

// The tree the project's change begins at, as the integration builder finds it: the newest head of its own line that an
// earlier release merged, or else the commit its line left the default branch at.
async function projectBaselineTree(ctx: Ctx, base: string): Promise<string | undefined> {
  const verified = ctx.row.verified_sha;
  for (const head of await ctx.deps.mergedHeads(ctx.row.project_id, ctx.row.id)) {
    const {data} = await ctx.gh.repos.compareCommitsWithBasehead({...ctx.repo, basehead: head + '...' + verified, per_page: 1});
    if (data.status === 'ahead' || data.status === 'identical') return (await ctx.gh.git.getCommit({...ctx.repo, commit_sha: head})).data.tree.sha;
  }
  const {data} = await ctx.gh.repos.compareCommitsWithBasehead({...ctx.repo, basehead: base + '...' + verified, per_page: 1});
  return data.merge_base_commit?.commit.tree.sha;
}

async function integrating(ctx: Ctx): Promise<number> {
  const observed = await observeDispatch(ctx, 'integrate');
  if ('wait' in observed) return observed.wait;
  const {run, receipt} = observed, r = ctx.row;
  if (receipt.outcome !== 'integrated') return refused(ctx, 'integrate', run, receipt);
  const sha = /^[a-f0-9]{40}$/;
  const base = String(receipt.baseSha), integration = String(receipt.integrationSha), branch = releaseBranch(r.project_id, r.verified_sha, r.attempt);
  const pr = Number(receipt.prNumber), defaultBranch = await ctx.defaultBranch();
  const invalid = (reason: string, summary: string, extra: Record<string, unknown> = {}) =>
    ctx.fail(reason, {runId: run.id, url: runUrl(r, run), baseSha: base, integrationSha: integration, prNumber: receipt.prNumber ?? null, ...extra}, summary);
  if (!sha.test(base) || !sha.test(integration) || receipt.integrationBranch !== branch || !Number.isSafeInteger(pr) || pr < 1
    || receipt.defaultBranch !== defaultBranch)
    return invalid('release_receipt_invalid', 'The integration receipt does not describe this release attempt.');
  const [ref, commit, pull, head] = await Promise.all([
    ctx.gh.git.getRef({...ctx.repo, ref: 'heads/' + branch}), ctx.gh.git.getCommit({...ctx.repo, commit_sha: integration}),
    ctx.gh.pulls.get({...ctx.repo, pull_number: pr}), ctx.gh.git.getRef({...ctx.repo, ref: 'heads/' + defaultBranch})]);
  if (ref.data.object.sha !== integration)
    return invalid('integration_head_changed', 'The release branch no longer points at the integration commit.', {observedHead: ref.data.object.sha});
  if (commit.data.parents.length !== 1 || commit.data.parents[0].sha !== base)
    return invalid('integration_invalid', 'The integration commit is not a single commit on the reported base.');
  const p = pull.data;
  if (p.state !== 'open' || p.draft || p.head.sha !== integration || p.head.ref !== branch || p.head.repo?.full_name !== r.repository || p.base.ref !== defaultBranch)
    return invalid('pull_request_invalid', 'The release pull request does not present the integration commit to the default branch.');
  if (head.data.object.sha !== base) return ctx.reintegrate('base_moved', {baseSha: base, observedBase: head.data.object.sha, integrationSha: integration, prNumber: pr});
  const [baseCommit, verifiedCommit, baseline] = await Promise.all([ctx.gh.git.getCommit({...ctx.repo, commit_sha: base}),
    ctx.gh.git.getCommit({...ctx.repo, commit_sha: r.verified_sha}),
    projectBaselineTree(ctx, base)]);
  let violation: string | null;
  try {
    if (!baseline) throw new Unverifiable('The common commit is unavailable');
    violation = await releaseTreeViolation(ctx.gh, ctx.repo, {baseline, base: baseCommit.data.tree.sha, integration: commit.data.tree.sha,
      verified: verifiedCommit.data.tree.sha}, r.scope_prefixes);
  } catch (error) {
    if (!(error instanceof Unverifiable)) throw error;
    return invalid('integration_unverifiable', 'The integration commit could not be compared with the default branch and the verified head: ' + error.message);
  }
  if (violation) return invalid('integration_scope_violation', 'The integration commit is not the approved integration: ' + violation);
  await ctx.transition('qualifying', {baseSha: base, integrationSha: integration, integrationBranch: branch, prNumber: pr, defaultBranch, workflowRunId: run.id});
  return 0;
}

async function qualifying(ctx: Ctx): Promise<number> {
  const r = ctx.row;
  if (!r.qualification_run_id) {
    const {data} = await ctx.gh.actions.listWorkflowRuns({...ctx.repo, workflow_id: RELEASE_QUALIFICATION_WORKFLOW, event: 'workflow_dispatch',
      head_sha: r.integration_sha!, per_page: 50});
    // Only the full qualification of exactly the integration commit on its release branch counts; the newest run decides.
    const run = data.workflow_runs.filter(candidate => candidate.head_sha === r.integration_sha && candidate.head_branch === r.integration_branch
      && candidate.event === 'workflow_dispatch' && candidate.path === workflowPath(RELEASE_QUALIFICATION_WORKFLOW)
      && candidate.repository?.full_name === r.repository && candidate.head_repository?.full_name === r.repository).sort((a, b) => b.id - a.id)[0];
    if (!run) {
      if (elapsed(r.qualifying_at ?? r.state_since, ctx.now) < ctx.policy.dispatchGraceSeconds) return ctx.policy.pollSeconds.qualification;
      return ctx.reintegrate('qualification_unobserved', {integrationSha: r.integration_sha, prNumber: r.pr_number});
    }
    if (run.status !== 'completed') return ctx.policy.pollSeconds.qualification;
    if (run.conclusion !== 'success')
      return ctx.fail('qualification_failed', {runId: run.id, conclusion: run.conclusion, url: runUrl(r, run), integrationSha: r.integration_sha, prNumber: r.pr_number},
        `Full qualification of the integration commit ${r.integration_sha} concluded ${run.conclusion ?? 'without success'}: ${runUrl(r, run)}`);
    // The run conclusion alone is not the qualification: the gate job of exactly this commit must have passed.
    const {data: jobs} = await ctx.gh.actions.listJobsForWorkflowRun({...ctx.repo, run_id: run.id, per_page: 100, filter: 'latest'});
    const gate = jobs.jobs.filter(job => job.name === QUALIFICATION_GATE_JOB);
    if (gate.length !== 1 || gate[0].status !== 'completed' || gate[0].conclusion !== 'success'
      || (gate[0].head_sha !== undefined && gate[0].head_sha !== r.integration_sha))
      return ctx.fail('qualification_gate_missing', {runId: run.id, url: runUrl(r, run), integrationSha: r.integration_sha,
        gate: gate.map(job => ({status: job.status, conclusion: job.conclusion, headSha: job.head_sha ?? null}))},
        `The qualification run ${runUrl(r, run)} of ${r.integration_sha} has no passed "${QUALIFICATION_GATE_JOB}" job.`);
    await ctx.record('qualification', {runId: run.id, conclusion: 'success', headSha: run.head_sha, url: runUrl(r, run)});
    return 0;
  }
  const preview = await previewDeployment(ctx, r.integration_sha!);
  if (!preview) return ctx.policy.pollSeconds.preview;
  const project = await ctx.project(), contract = project.spec!.finalContract, url = new URL(contract.path, preview.url).href;
  return accept(ctx, 'preview', r.integration_sha!, url,
    async () => shownBeforeProduction(
      await ctx.deps.acceptance({url, headSha: r.integration_sha!, deploymentId: preview.deploymentId, statusId: preview.statusId}, contract, project.id),
      Boolean(await ctx.deps.definition(project.id))),
    acceptance => ({deploymentId: preview.deploymentId, statusId: preview.statusId, url, acceptance}));
}

// A Preview has no identity service, so what a page shows only within a session cannot be seen there. Such a check is
// left to the live verification, which runs the same contract on production before anything counts as released. That
// verification needs the definition of done; without one, and for every other failure, the check fails here.
function shownBeforeProduction(result: Acceptance | AcceptanceProgress, defined: boolean): Acceptance | AcceptanceProgress {
  if (progressOf(result)) return result;
  const acceptance = result as Acceptance, failed = acceptance.checks.filter(check => !check.passed);
  if (acceptance.passed || !defined || !failed.length || !failed.every(check => check.sessionUnavailable)) return acceptance;
  return {...acceptance, passed: true, checks: acceptance.checks.filter(check => check.passed),
    onlyOnProduction: failed.map(({name, detail}) => ({name, detail}))};
}

async function previewVerified(ctx: Ctx): Promise<number> {
  const r = ctx.row, defaultBranch = await dispatchable(ctx);
  if (!defaultBranch) return ctx.policy.pollSeconds.error;
  if (defaultBranch !== r.default_branch) return ctx.fail('default_branch_changed', {recorded: r.default_branch, observed: defaultBranch},
    'The default branch of the repository changed during the release.');
  const [head, pull] = await Promise.all([ctx.gh.git.getRef({...ctx.repo, ref: 'heads/' + defaultBranch}),
    ctx.gh.pulls.get({...ctx.repo, pull_number: r.pr_number!})]);
  if (head.data.object.sha !== r.base_sha)
    return ctx.reintegrate('base_moved', {baseSha: r.base_sha, observedBase: head.data.object.sha, integrationSha: r.integration_sha, prNumber: r.pr_number});
  if (pull.data.state !== 'open' || pull.data.draft || pull.data.head.sha !== r.integration_sha)
    return ctx.fail(pull.data.head.sha !== r.integration_sha ? 'integration_head_changed' : 'pull_request_not_open',
      {prNumber: r.pr_number, observedHead: pull.data.head.sha, state: pull.data.state}, 'The release pull request changed after it was qualified.');
  await ctx.transition('merging', {nonce: ctx.deps.nonce(), expectedHead: r.integration_sha, expectedBase: r.base_sha});
  await dispatch(ctx, 'merge', defaultBranch);
  return ctx.policy.pollSeconds.dispatch;
}

async function merging(ctx: Ctx): Promise<number> {
  let r = ctx.row;
  if (!r.merge_sha) {
    const observed = await observeDispatch(ctx, 'merge');
    if ('wait' in observed) return observed.wait;
    const {run, receipt} = observed;
    if (receipt.outcome === 'base_moved')
      return ctx.reintegrate('base_moved', {baseSha: r.base_sha, observedBase: receipt.observedBase ?? null, integrationSha: r.integration_sha,
        prNumber: r.pr_number, runId: run.id});
    if (receipt.outcome !== 'merged') return refused(ctx, 'merge', run, receipt);
    // What landed must be exactly the qualified commit, and the default branch must contain it now.
    const head = (await ctx.gh.git.getRef({...ctx.repo, ref: 'heads/' + r.default_branch})).data.object.sha;
    if (receipt.mergeSha !== r.integration_sha || !await contains(ctx, r.integration_sha!, head))
      return ctx.fail('merge_unconfirmed', {runId: run.id, url: runUrl(r, run), reportedMergeSha: receipt.mergeSha ?? null, integrationSha: r.integration_sha,
        observedHead: head}, 'The release workflow reported a merge that the default branch does not confirm.');
    r = await ctx.record('merge', {mergeSha: r.integration_sha});
  }
  // Production migration: a successful run of the migration workflow on the default branch, at the merge commit or a descendant.
  const {data} = await ctx.gh.actions.listWorkflowRuns({...ctx.repo, workflow_id: RELEASE_MIGRATION_WORKFLOW, branch: r.default_branch!, per_page: 30});
  const after = Date.parse(r.merging_at ?? r.state_since) - 5 * 60 * 1000, current = Date.parse(r.state_since) - 5 * 60 * 1000;
  const runs = data.workflow_runs.filter(run => run.path === workflowPath(RELEASE_MIGRATION_WORKFLOW) && run.head_branch === r.default_branch
    && ['workflow_dispatch', 'push'].includes(run.event) && run.repository?.full_name === r.repository && Date.parse(run.created_at) >= after)
    .sort((a, b) => b.id - a.id).slice(0, 10);
  const relevant: WorkflowRun[] = [];
  for (const run of runs) if (await contains(ctx, r.merge_sha!, run.head_sha)) relevant.push(run);
  const success = relevant.find(run => run.status === 'completed' && run.conclusion === 'success');
  if (success) {
    await ctx.transition('merged', {mergeSha: r.merge_sha, migrationRunId: success.id, migrationConclusion: 'success'});
    return 0;
  }
  const pending = relevant.find(run => run.status !== 'completed');
  if (pending) {
    if (elapsed(r.state_since, ctx.now) > ctx.policy.impedimentAfterSeconds)
      await ctx.impediment('migration_pending', `The production migration run ${runUrl(r, pending)} has not finished (${pending.status ?? 'pending'}).`,
        'If the run waits for an approval of the production environment, approve it; otherwise no action is needed.');
    return ctx.policy.pollSeconds.migration;
  }
  const failed = relevant.find(run => Date.parse(run.created_at) >= current
    && ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(run.conclusion ?? ''));
  if (failed) return ctx.fail('migration_failed', {runId: failed.id, conclusion: failed.conclusion, url: runUrl(r, failed), mergeSha: r.merge_sha},
    `The production migration for the merge ${r.merge_sha} concluded ${failed.conclusion}: ${runUrl(r, failed)}`);
  if (elapsed(r.dispatched_at, ctx.now) < ctx.policy.dispatchGraceSeconds) return ctx.policy.pollSeconds.migration;
  return redispatch(ctx, 'merge', 'migration_unobserved', {mergeSha: r.merge_sha}, `No usable production migration run exists for the merge ${r.merge_sha}.`);
}

// The deploy hook the release may use now: configured and valid, after the migration that counts its requests (the
// counters are present) and below the request limit. Otherwise the release behaves as without a hook.
function usableHook(ctx: Ctx): string | null {
  const hook = releaseProductionHook(ctx.deps.env), requests = ctx.row.production_requests;
  return hook && typeof requests === 'number' && requests < ctx.policy.production.requestLimit ? hook : null;
}

async function merged(ctx: Ctx): Promise<number> {
  const automatic = Boolean(usableHook(ctx)) && releaseOwnRepository(ctx.row.repository, ctx.deps.env);
  await ctx.transition('awaiting_production', {}, projectReleaseProductionRequest(await ctx.facts(), automatic, HEAD_CHECKS));
  return ctx.policy.pollSeconds.production;
}

// What the release waits with: the default-branch head, what production runs, how long the release has waited
// (from awaiting_production_at), how long it has seen this head (from production_head_seen_at; before the migration
// that records it, how long it has waited), and the delays until the next look.
type Wait = {head: string; running: string; waited: number; seenFor: number; delay: number; poll: number};

// What follows a wait that needs nobody, in words that stay true after the default branch moved on (a keyless
// statement stays current across heads): commits are named only in the detail, which says what was the case.
const CONTINUES = 'the release continues once production runs a verified default-branch head that contains the merge';
const REQUESTS = 'the release requests the build of the default-branch head by itself and continues once production runs a verified default-branch head that contains the merge';
const CHECKS = `the release requests the build of the default-branch head once ${succeeded('its')}, and continues once production runs it`;
const REFUSED = ' The hosting provider refused the deploy hook at the last request, so the release cannot request the build itself.';

// Waits until production runs a verified default-branch head that contains the
// merge. With a usable deploy hook of the production runtime, the release
// requests that production build itself (requestProduction); otherwise whoever
// operates production deploys (awaitOperator). The proof is this runtime: it
// runs as production (checked before any claim) at a commit that is the
// default-branch head, is or contains the merge commit, and is verified
// (headChecked): the merge itself, or a descendant whose own checks succeeded.
// A deployed commit whose checks did not succeed is never taken as the release,
// however it was deployed. The head the release sees is recorded with when it
// was first seen, so a missing check run is judged by the age of its head.
async function awaitingProduction(ctx: Ctx): Promise<number> {
  const r = ctx.row, waited = elapsed(r.awaiting_production_at ?? r.state_since, ctx.now), production = ctx.policy.production;
  const delay = waited > production.slowAfterSeconds ? ctx.policy.pollSeconds.productionSlow : ctx.policy.pollSeconds.production;
  const origin = releaseProductionOrigin(ctx.deps.env), runtime = ctx.deps.env.VERCEL_GIT_COMMIT_SHA ?? '';
  if (!origin || !releaseOwnRepository(r.repository, ctx.deps.env)) {
    await ctx.impediment('production_origin_unavailable', 'The production origin or the runtime repository identity is not configured for this runtime.',
      'Configure PROJECT_RELEASE_PRODUCTION_ORIGIN (or the provider production URL) and the provider repository variables for the production runtime.');
    return ctx.policy.pollSeconds.error;
  }
  const head = await defaultHead(ctx);
  const counted = typeof r.production_requests === 'number';
  if (counted && r.production_head !== head) await ctx.record('production_head', {head});
  const seen = counted && ctx.row.production_head === head ? ctx.row.production_head_seen_at : null;
  const hook = usableHook(ctx);
  const w: Wait = {head, running: SHA.test(runtime) ? runtime : 'an unknown commit', waited, seenFor: seen ? elapsed(seen, ctx.now) : waited,
    delay, poll: Math.min(delay, ctx.policy.pollSeconds.production)};
  if (SHA.test(runtime) && runtime === head && await contains(ctx, r.merge_sha!, runtime)) {
    // Production runs the head: nothing is left to request or to deploy, only that head's own checks.
    const check = await headChecked(ctx, runtime, w.seenFor, Boolean(hook) && !hookRefused(ctx));
    if (check.verified) {
      await ctx.transition('live_verifying', {environment: 'production', url: origin + '/', commitSha: r.merge_sha, runtimeCommit: runtime, defaultHead: head,
        containsMerge: true, deploymentId: ctx.deps.env.VERCEL_DEPLOYMENT_ID ?? null});
      return 0;
    }
    if (check.blocked.length) {
      await unverified(ctx, runtime, check, `Production runs ${runtime}, the default-branch head, which contains the merge ${r.merge_sha} but is not verified`);
      return delay;
    }
    if (waited > production.noticeSeconds || moot(ctx, runtime))
      await pending(ctx, `Production runs ${runtime}, the default-branch head, which contains the merge ${r.merge_sha}; its checks are ${stillRunning(check)}.`, CONTINUES);
    return w.poll;
  }
  return hook ? requestProduction(ctx, hook, w) : awaitOperator(ctx, w);
}

const defaultHead = async (ctx: Ctx) => (await ctx.gh.git.getRef({...ctx.repo, ref: 'heads/' + ctx.row.default_branch})).data.object.sha;
const times = (count: number) => `${count} time${count === 1 ? '' : 's'}`;
const retryAfter = (production: ReleasePolicy['production'], count: number) =>
  Math.min(production.requestRetrySeconds * 2 ** Math.max(0, count - 1), production.requestRetryMaxSeconds);
// The kind of the statement that is current for this state, if any.
const currentImpediment = (ctx: Ctx) => ctx.row.impediment?.state === ctx.row.state ? ctx.row.impediment?.kind ?? null : null;
// The hook URL is a credential: whatever is said about a call of it never contains it.
const redact = (text: string, hook: string) => text.split(hook).join('(the deploy hook)');
// The provider refused the hook at its last answer: every later request is refused too until a production deployment
// brings another hook, so until a request is accepted a person deploys.
const hookRefused = (ctx: Ctx) => ctx.row.production_request_outcome === 'gone';
// A refusal of the hook itself (deleted, regenerated or wrong): an HTTP 4xx other than 408 and 429. Anything else (no
// answer, a timeout, 408, 429 or 5xx) is a request that was not accepted without the hook being refused (down).
const goneStatus = (status: number | null) => status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
// How a refused request went, by what happened (never more than is known).
function refusalHow(answer: {status: number | null; reason: string; error?: string}): string {
  if (answer.status !== null)
    return goneStatus(answer.status) ? `the hosting provider refused this deploy hook (HTTP ${answer.status})` : `the hosting provider answered HTTP ${answer.status}`;
  const name = answer.error ?? /\(([A-Za-z]\w{0,39})\)$/.exec(answer.reason)?.[1] ?? '';
  return `the request got no answer (${/^[A-Za-z]\w{0,39}$/.test(name) ? name : 'no response'}); the provider may still have started a build`;
}

// The statements of awaiting production that ask a person to act on production: a head to correct or to deploy, a
// refused hook or one whose requests were not accepted, the request limit.
const PERSON_KINDS = new Set(['production_head_unverified', 'production_deployment_pending', 'production_request_failed', 'production_request_limit']);
// Whether the current statement asks a person to act and is not moot for the default-branch head `head`. One keyed by
// another head is moot (that head is no longer the default-branch head), and an accepted request resolves any
// statement (requestProduction); otherwise it stands, and no statement that says no action is needed replaces it. A
// failing step or a missing configuration is moot once the step runs, so its statement does not stand.
function stands(ctx: Ctx, head: string): boolean {
  const current = ctx.row.impediment;
  if (!current || current.state !== ctx.row.state || !PERSON_KINDS.has(current.kind ?? '')) return false;
  const about = (current.key ?? '').slice(0, 40);
  return !SHA.test(about) || about === head;
}
// Whether the current statement asks a person to act about another head than the default-branch head `head`: then
// it is moot, and the situation of `head` is stated at once in its place, not after the notice period. The statement
// made then is about `head`, is the outage (which stands for every head) or needs nobody, so the same head never makes
// another one this way.
const moot = (ctx: Ctx, head: string) => PERSON_KINDS.has(currentImpediment(ctx) ?? '') && !stands(ctx, head);

// The longest time between two requests of one outage of the hook: the longest retry interval and the slowest
// production poll (policy values).
const outageGap = (policy: ReleasePolicy) =>
  policy.production.requestRetryMaxSeconds + Math.max(policy.pollSeconds.production, policy.pollSeconds.productionSlow);
// How long no request of the hook was accepted in its current outage (its start is set only while the last answer is
// 'down', so 0 otherwise): from the start of the outage until now, but never past one outage's gap after its last
// request, the latest time at which the next request still continues it. So the measure never becomes shorter while
// the outage lasts, and every rule that reads it agrees with what was stated: once past the notice period it is the
// outage statement that holds, whichever head the default branch is at, and the next request continues that outage.
function outageSeconds(ctx: Ctx): number {
  const r = ctx.row, last = r.production_requested_at ? Date.parse(r.production_requested_at) : ctx.now;
  return elapsed(r.production_unanswered_since, Math.min(ctx.now, last + outageGap(ctx.policy) * 1000));
}
const unaccepted = (ctx: Ctx) => `No request of the deploy hook was accepted since ${ctx.row.production_unanswered_since}`;
const KEEPS = 'the release keeps requesting the build by itself';
// An outage of the hook that lasted the notice period: it needs a person, and it is keyed by the outage rather than a
// head, so it stands whichever heads the outage spans. Its action names no commit; the detail says what was the case.
async function outage(ctx: Ctx, detail: string) {
  await ctx.impediment('production_request_failed', detail,
    `Deploy exactly the default-branch head of ${ctx.row.repository} to production once ${succeeded('its')}; the release continues once production runs it.`,
    'down');
}

// One cause that keeps a default-branch head from being this release, with a stable id built from what it is about
// (it keys the statement), and what moves the release on: a required action, or null where the default branch is to be
// corrected (the head's `correct`). A run that has not started carries its URL and id. A pending cause needs no action.
type Cause = {id: string; detail: string; action: string | null; url?: string; run?: number};
type HeadCheck = {verified: true} | {verified: false; pending: Cause[]; blocked: Cause[]; correct: string};
const stillRunning = (check: {pending: Cause[]}) => 'still running or not yet started: ' + check.pending.map(cause => cause.detail).join('; ');
// Run statuses before a run starts: another run of its concurrency group, a runner or an approval of its environment holds it.
const NOT_STARTED = ['queued', 'pending', 'requested', 'waiting'];
// The action that corrects a default-branch head this release may not deploy: a corrected head, which the release
// requests itself (`deploysItself`) or someone deploys once its own checks succeeded.
const correction = (ctx: Ctx, deploysItself: boolean) => deploysItself
  ? `Correct the default branch of ${ctx.row.repository}: the release requests the build of a head that contains ${ctx.row.merge_sha} once ${succeeded("that head's")}, and continues once production runs it.`
  : `Correct the default branch of ${ctx.row.repository}, then deploy exactly that corrected head to production once ${succeeded('its')}; the release continues once production runs it.`;
// A default-branch head that does not contain the merge is never verified: the default branch is to be corrected.
const mergeless = (ctx: Ctx, head: string, deploysItself: boolean): Extract<HeadCheck, {verified: false}> => ({verified: false, pending: [],
  blocked: [{id: 'nomerge', detail: `${head} does not contain the merge commit ${ctx.row.merge_sha}`, action: null}], correct: correction(ctx, deploysItself)});

// Whether a default-branch head is one this release may deploy, or accept as
// deployed. The hook builds the head of the branch, not a chosen commit, so
// the head must be the release's own merge commit (qualified in full and
// migrated before this state) or a descendant of it whose own checks on exactly
// that commit succeeded: the qualification workflow (a push run on the default
// branch, or a dispatched full qualification on any branch of this repository)
// with its passed gate job, the production migration on the default branch,
// and the website reviews where a push run of them exists (a release's merge is
// pushed by its workflow and starts none). The newest run of each decides. A
// head that does not contain the merge is never verified. Every check is
// evaluated: a cause that waits for nobody (a run in progress, a run that has
// not started yet, or a required run still missing within checkGraceSeconds of
// the head's first sight) is pending; a failed run, a qualification without its
// passed gate job, a required run still missing after that grace, or a run that
// has not started (queued, pending, requested or waiting) for longer than
// impedimentAfterSeconds after its latest attempt started (run_started_at; a
// re-run keeps the id and creation time of its run) is blocked, with what moves
// the release on. A run in progress stays pending: its job timeouts end it.
// `deploysItself` tells whether the release requests a corrected head itself (a
// usable hook the provider did not refuse) or someone deploys it.
async function headChecked(ctx: Ctx, head: string, seenFor: number, deploysItself: boolean): Promise<HeadCheck> {
  const r = ctx.row, policy = ctx.policy;
  if (head === r.merge_sha) return {verified: true};
  if (!await contains(ctx, r.merge_sha!, head)) return mergeless(ctx, head, deploysItself);
  const correct = correction(ctx, deploysItself);
  const ours = (run: WorkflowRun) => run.head_sha === head && run.repository?.full_name === r.repository
    && (run.head_repository == null || run.head_repository.full_name === r.repository);
  const newest = async (workflow: string, accept: (run: WorkflowRun) => boolean) => {
    const {data} = await ctx.gh.actions.listWorkflowRuns({...ctx.repo, workflow_id: workflow, head_sha: head, per_page: 50});
    return data.workflow_runs.filter(run => ours(run) && run.path === workflowPath(workflow) && accept(run)).sort((a, b) => b.id - a.id)[0] ?? null;
  };
  const onDefault = (run: WorkflowRun) => run.head_branch === r.default_branch;
  const checks = [
    {id: 'qualification', name: 'qualification', required: true, environment: 'its environment',
      run: await newest(RELEASE_QUALIFICATION_WORKFLOW, run => run.event === 'workflow_dispatch' || (run.event === 'push' && onDefault(run))),
      missing: `Run the qualification workflow (${RELEASE_QUALIFICATION_WORKFLOW}) for exactly ${head} (a push run on the default branch or a dispatched run on any branch)`},
    {id: 'migration', name: 'production migration', required: true, environment: 'the production environment',
      run: await newest(RELEASE_MIGRATION_WORKFLOW, run => ['push', 'workflow_dispatch'].includes(run.event) && onDefault(run)),
      missing: `Run the production migration workflow (${RELEASE_MIGRATION_WORKFLOW}) on the default branch at exactly ${head}`},
    {id: 'website', name: 'website review', required: false, environment: 'its environment',
      run: await newest(RELEASE_WEBSITE_WORKFLOW, run => run.event === 'push' && onDefault(run)), missing: ''},
  ];
  const pending: Cause[] = [], blocked: Cause[] = [];
  for (const {id, name, required, environment, run, missing} of checks) {
    if (!run) {
      // Runs appear within moments of a push; a required one still missing a while after the head was first seen will not appear by itself.
      if (!required) continue;
      if (seenFor <= policy.production.checkGraceSeconds) pending.push({id: 'none-' + id, detail: `no ${name} run of ${head} exists yet`, action: null});
      else blocked.push({id: 'none-' + id, detail: `no ${name} run of ${head} exists`, action: missing});
      continue;
    }
    const url = runUrl(r, run);
    if (run.status !== 'completed') {
      // A run that has not started a while after its latest attempt started does not start by itself. A re-run keeps
      // the id and creation time of its run; its start time is set anew.
      const since = run.run_started_at ?? run.created_at;
      if (!NOT_STARTED.includes(run.status ?? '') || elapsed(since, ctx.now) <= policy.impedimentAfterSeconds)
        pending.push({id: `run-${id}-${run.id}`, detail: `its ${name} run ${url} has not finished (${run.status ?? 'pending'})`, action: null});
      else if (run.status === 'waiting')
        blocked.push({id: `wait-${id}-${run.id}`, detail: `its ${name} run ${url} waits for an approval of ${environment}`,
          action: `Approve that run (${environment}): ${url}`, url, run: run.id});
      else
        blocked.push({id: `held-${id}-${run.id}`, detail: `its ${name} run ${url} has not started since ${since} (${run.status}): `
          + `another run of its concurrency group, a runner, or an approval of ${environment} can hold it`,
          action: `Approve, cancel or rerun what holds the ${name} run ${url}`, url, run: run.id});
      continue;
    }
    if (run.conclusion !== 'success') {
      blocked.push({id: `fail-${id}-${run.id}`, detail: `its ${name} run ${url} concluded ${run.conclusion ?? 'without success'}`, action: null});
      continue;
    }
    if (id !== 'qualification') continue;
    // The run conclusion alone is not the qualification: the gate job of exactly this commit must have passed.
    const {data: jobs} = await ctx.gh.actions.listJobsForWorkflowRun({...ctx.repo, run_id: run.id, per_page: 100, filter: 'latest'});
    const gate = jobs.jobs.filter(job => job.name === QUALIFICATION_GATE_JOB);
    if (gate.length !== 1 || gate[0].status !== 'completed' || gate[0].conclusion !== 'success' || (gate[0].head_sha !== undefined && gate[0].head_sha !== head))
      blocked.push({id: `gate-${run.id}`, detail: `its qualification run ${url} has no passed "${QUALIFICATION_GATE_JOB}" job of that commit`, action: null});
  }
  return pending.length || blocked.length ? {verified: false, pending, blocked, correct} : {verified: true};
}

// A head that is not this release until something is done: every blocked cause, and the pending ones as still
// running. Where a blocked cause needs the default branch corrected, the correction is the one action (a corrected head
// has runs of its own); otherwise every required action is listed, closed once by what follows. So that the action fits
// the project note whole, several runs that have not started are one action that names the first by its URL and the
// others by their ids, and the head is named once (a later action says "that commit"); the detail names their URLs as
// far as its bound allows.
// Keyed by the head and its blocked causes, so a newer head or a changed cause on the same head is stated again.
async function unverified(ctx: Ctx, head: string, check: {pending: Cause[]; blocked: Cause[]; correct: string}, subject: string) {
  const key = head + createHash('sha256').update(check.blocked.map(cause => cause.id).sort().join(' ')).digest('hex').slice(0, 16);
  const stalled = check.blocked.filter(cause => cause.url !== undefined);
  const required = [...new Set(check.blocked.filter(cause => cause.url === undefined).map(cause => cause.action).filter((action): action is string => action !== null))];
  if (stalled.length === 1) required.push(stalled[0].action!);
  if (stalled.length > 1) {
    const [first, ...later] = stalled;
    required.push(`Approve, cancel or rerun what holds each of these runs: ${first.url} and ${later.length === 1 ? 'run' : 'runs'} `
      + `${later.map(cause => cause.run).join(' and ')} of the same repository`);
  }
  const several = required.length + Math.max(0, stalled.length - 1) > 1;
  const named = required.map((each, index) => required.slice(0, index).some(prior => prior.includes(head)) ? each.split(head).join('that commit') : each);
  const action = check.blocked.some(cause => cause.action === null) ? check.correct
    : `${named.length === 1 ? named[0] : `All of these are required: ${named.map((each, index) => `(${index + 1}) ${each}`).join('; ')}`}; the release continues once ${several ? 'all of them' : 'it'} succeeded.`;
  await ctx.impediment('production_head_unverified',
    `${subject}: ${check.blocked.map(cause => cause.detail).join('; ')}.${check.pending.length ? ` Also ${stillRunning(check)}.` : ''}`, action, key);
}

// A wait that needs nobody: one keyless kind, so repeated pushes, requests and deferrals do not restate it.
async function pending(ctx: Ctx, detail: string, next: string) {
  await ctx.impediment('production_pending', detail,
    `No action is needed: ${next}. If production builds of ${ctx.row.repository} fail, or are not given the production domain (for example after a rollback at the hosting provider), correct that there.`);
}

// What is stated while the release waits before it requests the head (its requested build is awaited, another release
// comes first, or the head's checks still run): `detail` says what the wait is, `next` what follows it. A statement
// that stands stays. While the hook is refused, a person is asked to deploy the head. In place of a moot statement, what
// holds for this head is stated at once: the outage, once no request was accepted for the notice period, otherwise the
// wait. The wait is stated after the notice period too, unless the last request was not accepted: the next request then
// states it and says how that went.
async function waiting(ctx: Ctx, w: Wait, check: HeadCheck | null, detail: string, next: string) {
  const r = ctx.row, production = ctx.policy.production;
  if (stands(ctx, w.head)) return;
  if (hookRefused(ctx)) await deployRequest(ctx, w, check, REFUSED);
  else if (moot(ctx, w.head) && outageSeconds(ctx) > production.noticeSeconds)
    await outage(ctx, `${unaccepted(ctx)}; the last request, for ${r.production_request_head}, was at ${r.production_requested_at}, and ${KEEPS}. ${detail}`);
  else if ((w.waited > production.noticeSeconds && r.production_request_outcome !== 'down') || moot(ctx, w.head)) await pending(ctx, detail, next);
}

// Asks whoever operates production to deploy exactly the default-branch head: once its own checks succeeded, while they
// still run or where only its containment of the merge was looked at (check null, while another release comes first).
// Every caller knows that the head contains the merge, as the detail says. Keyed by the head, so a new head is stated
// again. The proof is production running exactly that head, so that is the commit the detail names, not the merge.
async function deployRequest(ctx: Ctx, w: Wait, check: HeadCheck | null, why = '') {
  const r = ctx.row, verified = check?.verified === true;
  const state = !check ? w.head : check.verified ? `${w.head}, which is verified` : `${w.head}, whose checks are ${stillRunning(check)}`;
  const must = w.head === r.merge_sha ? r.merge_sha : `the default-branch head ${w.head} (it contains the merge ${r.merge_sha})`;
  await ctx.impediment('production_deployment_pending',
    `Production runs ${w.running}; the default-branch head is ${state}.${why} Production must run exactly ${must}.`,
    `Deploy exactly the default-branch head of ${r.repository} (${w.head}) to production${verified ? '' : ` once ${succeeded('its')}`}. Until then owner approvals and native dispatch pause; the release continues by itself.`,
    w.head);
}

// Without a usable deploy hook (before the migration that counts requests,
// without a valid hook, or at the request limit) whoever operates production
// deploys. The head is checked the same way as for a request: a cause that needs
// a correction is stated at once. Otherwise the release asks to deploy exactly
// that head (once its checks succeeded, while they still run): at once at the
// request limit, when the current statement asked for a correction that the
// head no longer needs, or when it is about another head (moot); otherwise
// after the notice period.
async function awaitOperator(ctx: Ctx, w: Wait): Promise<number> {
  const r = ctx.row, production = ctx.policy.production, {head} = w;
  const check = await headChecked(ctx, head, w.seenFor, false);
  if (!check.verified && check.blocked.length) {
    await unverified(ctx, head, check, `Production runs ${w.running}; the default-branch head ${head} is not verified`);
    return w.delay;
  }
  const limited = Boolean(releaseProductionHook(ctx.deps.env)) && typeof r.production_requests === 'number' && r.production_requests >= production.requestLimit;
  if (limited)
    await ctx.impediment('production_request_limit',
      `The release requested the production build ${times(r.production_requests ?? 0)} and requests it no more. Production runs ${w.running}; the default-branch head is ${
        check.verified ? `${head}, which is verified` : `${head}, whose checks are ${stillRunning(check)}`}.`,
      `Deploy exactly the default-branch head of ${r.repository} (${head}) to production${check.verified ? '' : ` once ${succeeded('its')}`}; the release continues by itself.`, head);
  else if (w.waited > production.noticeSeconds || currentImpediment(ctx) === 'production_head_unverified' || moot(ctx, head))
    await deployRequest(ctx, w, check);
  return w.delay;
}

// Requests the production build of the default-branch head through the deploy
// hook: at once for a verified head not requested yet, again for the same head
// after the retry interval (doubling up to its maximum). It waits while another
// release of the repository merges (its merge may land on the default branch
// before its production migration ran) or verifies production live (a new build
// would end that verification), and while another release requested this same
// head within the retry interval. The siblings are looked at before the head,
// so a sibling's fast-forward and its migration dispatch are never judged in
// between. The head is checked again before every request, re-read before the
// call (nothing is sent if it moved) and after it (a move is recorded). Each
// request is recorded before the hook is called (if that fails, nothing is
// requested), then the hook's answer, which the release keeps. A hook the
// provider refuses (gone) is stated at once; until a request is accepted no
// later statement says that the release requests the build itself (each asks a
// person to deploy a head that contains the merge, which is checked first also
// while another release comes first, or to correct the default branch), while
// the release keeps requesting on its retry interval (a restored hook is
// found). A request that is not accepted without the hook being refused (down:
// no answer, a timeout, 408, 429 or 5xx) is stated only once no request was
// accepted for the notice period: one statement for the outage, however many
// heads are pushed. An outage is a run of such requests none further apart
// than the longest retry interval and the slowest production poll (outageGap).
// It is measured until now, but never past that gap after its last request, so
// a stated outage is never measured shorter later. After a longer gap, such a
// request starts a new outage, unless the outage had lasted the notice period
// by the end of that gap: that one ends only with an accepted request or a
// refused hook. After a request that was not accepted, a wait is stated by the
// next request, which knows how it went. A statement that needs a person and
// stands (see stands) is not replaced by one that says no action is needed; one
// about another head (moot) is replaced at once by what holds for this head
// (see waiting), during an outage that lasted the notice period by the outage.
// The release keeps waiting for the proof either way. The hook builds the head
// when the provider starts the build: a push in the seconds before that is
// built unchecked (and, with automatic domain assignment, goes live), and is
// not accepted as this release until its own checks succeeded.
async function requestProduction(ctx: Ctx, hook: string, w: Wait): Promise<number> {
  const r = ctx.row, production = ctx.policy.production, {head} = w, gone = hookRefused(ctx);
  const sameHead = r.production_request_head === head, count = sameHead ? r.production_head_requests ?? 0 : 0;
  const unrequested = `The production build of the default-branch head ${head} is not requested (production runs ${w.running})`;
  if (sameHead && r.production_requested_at && elapsed(r.production_requested_at, ctx.now) < retryAfter(production, count)) {
    // A requested build is awaited (the head was verified when it was requested).
    await waiting(ctx, w, {verified: true}, `Production runs ${w.running}; the default-branch head is ${head}. Its production build was requested ${times(count)}, most recently at ${
      r.production_requested_at}${r.production_request_outcome === 'down' ? ', and that request was not accepted' : ''}.`, REQUESTS);
    return w.delay;
  }
  const siblings = await ctx.deps.siblingReleases(r.repository, r.id);
  const sibling = siblings.find(other => other.state === 'merging' || other.state === 'live_verifying')
    ?? siblings.find(other => other.production_request_head === head && Boolean(other.production_requested_at)
      && elapsed(other.production_requested_at, ctx.now) < production.requestRetrySeconds);
  if (sibling) {
    // While the hook is refused, the wait asks a person to deploy this head and says that it contains the merge: that is
    // checked first, and a head without the merge is to be corrected, as when no other release comes first.
    if (gone && !await contains(ctx, r.merge_sha!, head)) {
      await unverified(ctx, head, mergeless(ctx, head, false), unrequested);
      return w.delay;
    }
    await waiting(ctx, w, null, `Production runs ${w.running}; the default-branch head is ${head}. ${sibling.state === 'merging'
      ? `Another release of ${r.repository} is merging (its merge may land before its production migration ran)`
      : sibling.state === 'live_verifying' ? `Another release of ${r.repository} verifies production live (a new production build would end that verification)`
      : `Another release of ${r.repository} requested the production build of this head at ${sibling.production_requested_at}`}, so this release requests it later.`,
      REQUESTS);
    return w.poll;
  }
  const check = await headChecked(ctx, head, w.seenFor, !gone);
  if (!check.verified) {
    if (check.blocked.length) {
      await unverified(ctx, head, check, unrequested);
      return w.delay;
    }
    await waiting(ctx, w, check, `Production runs ${w.running}; the production build of the default-branch head ${head} is not requested yet: its checks are ${stillRunning(check)}.`,
      CHECKS);
    return w.poll;
  }
  if (await defaultHead(ctx) !== head) return ctx.policy.pollSeconds.busy;
  // An outage is a run of requests that were not accepted, none further apart than outageGap: after a longer gap, one
  // that is not accepted starts a new outage, unless the outage had lasted the notice period by the end of that gap
  // (outageSeconds): it may have been stated by then, and it ends only with an accepted request or a refused hook. Only
  // now, before this request is recorded, is the time of the previous one known.
  const restart = elapsed(ctx.row.production_requested_at, ctx.now) > outageGap(ctx.policy) && outageSeconds(ctx) <= production.noticeSeconds;
  // The request is counted before the hook is called: an unrecorded request is never sent.
  await ctx.record('production_requested', {head, outcome: 'requesting'});
  let answer: ProductionDeploy;
  try { answer = await ctx.deps.productionDeploy(hook); }
  catch (error) {
    answer = {ok: false, status: null, reason: error instanceof Error ? error.message : String(error), ...error instanceof Error ? {error: error.name} : {}};
  }
  const after = await defaultHead(ctx).catch(() => null);
  if (answer.ok) {
    const moved = after && after !== head ? `The default branch moved to ${after} while the build of ${head} was requested.` : null;
    await ctx.record('production_requested', {head, outcome: 'requested', job: answer.id, jobState: answer.state, detail: moved});
    // An accepted request resolves a statement that needed a person (a refused hook or one whose requests were not
    // accepted, a head to correct or to deploy, a failing step): it is stated at once.
    const current = currentImpediment(ctx);
    if (current !== null && current !== 'production_pending')
      await pending(ctx, `Production runs ${w.running}; the default-branch head is ${head}. Its production build was requested (${times(ctx.row.production_head_requests ?? 1)}, most recently now).`,
        CONTINUES);
    return w.poll;
  }
  // The reason as recorded: the hook URL removed before it is shortened, so no part of it remains.
  const reason = short(redact(answer.reason, hook)), how = refusalHow(answer), refusal = goneStatus(answer.status) ? 'gone' : 'down';
  await ctx.record('production_requested', {head, outcome: 'failed', refusal, job: null, jobState: null, detail: reason,
    ...refusal === 'down' && restart ? {restart: true} : {}});
  if (refusal === 'gone')
    // A person deploys the head. A new hook reaches this runtime only with the next production deployment, and every
    // other hook of the project goes: with automatic domain assignment each one puts the default-branch head live
    // without the release's checks.
    await ctx.impediment('production_request_failed',
      `The production build of ${head} could not be requested: ${how}; it was deleted, regenerated or is wrong, so the release cannot request the build itself.`,
      `Deploy exactly the default-branch head of ${r.repository} (${head}) to production, which completes this release. For later releases, create a new deploy hook of the default branch, store only its URL as the production variable PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK (it reaches the release phase with the next production deployment), and have a person delete every other deploy hook of the project.`,
      head + 'gone');
  else if (outageSeconds(ctx) > production.noticeSeconds)
    // No request was accepted for the notice period: one statement for the outage, whichever heads it spans.
    await outage(ctx, `The production build of the default-branch head ${head} could not be requested: ${how}. ${unaccepted(ctx)}; ${KEEPS}.`);
  else if (!stands(ctx, head) && (w.waited > production.noticeSeconds || moot(ctx, head)))
    await pending(ctx, `Production runs ${w.running}; the default-branch head is ${head}. Its production build was requested ${times(ctx.row.production_head_requests ?? 1)}, most recently now, and that request was not accepted: ${how}.`,
      REQUESTS);
  return w.poll;
}

async function liveVerifying(ctx: Ctx): Promise<number> {
  const r = ctx.row, origin = releaseProductionOrigin(ctx.deps.env);
  // The acceptance is bound to the commit production runs; if production changed since, that binding is gone.
  if (ctx.deps.env.VERCEL_GIT_COMMIT_SHA !== r.production_commit || !origin || origin + '/' !== r.production_url)
    return ctx.fail('production_changed', {recordedCommit: r.production_commit, runtimeCommit: ctx.deps.env.VERCEL_GIT_COMMIT_SHA ?? null,
      recordedUrl: r.production_url, origin}, 'Production changed while its live acceptance was pending; the operator can retry the release to verify the current production.');
  const project = await ctx.project(), contract = project.spec!.finalContract, url = new URL(contract.path, origin + '/').href;
  const defined = await ctx.deps.definition(project.id), target = {origin, headSha: r.production_commit!};
  if (!defined) {
    await ctx.impediment(DEFINITION_MISSING, 'No definition of done is recorded for this project, so nothing can prove that it delivers what was asked.',
      'Record the definition of done of the original request (project_definition_amend); the release then verifies it on production.');
    return ctx.policy.pollSeconds.productionSlow;
  }
  let ask = false;
  const delay = await accept(ctx, 'production', target.headSha, url, async () => {
    const acceptance = await ctx.deps.liveAcceptance(target, contract, project.id);
    if (progressOf(acceptance) || !(acceptance as Acceptance).passed) return acceptance;
    const live = await ctx.deps.liveChecks(target, defined.definition, defined.hash, project.id);
    if (live.state === 'needs_owner') { ask = true; return {state: 'pending', reason: null, detail: 'waiting for the owner'}; }
    if (live.state !== 'complete') return live;
    const {passed, checks} = acceptance as Acceptance, proof = live.result.live;
    return {...acceptance as Acceptance, definition: live.result, passed: passed && proof.every(check => check.passed),
      checks: [...checks, ...proof.map(({name, passed, detail}) => ({name, passed, detail}))]};
  }, acceptance => ({acceptance}));
  if (!ask) return delay;
  await ctx.impediment(OWNER_PERMISSION, 'What remains to be verified works only for you as the signed-in owner.',
    'Allow Katie to sign in as you for these checks. Until then the project stays in production verification.');
  return ctx.policy.pollSeconds.productionSlow;
}

// Released: record the evidence on the originating issue, close it, report to the conversation, stop.
async function closing(ctx: Ctx): Promise<number> {
  let r = ctx.row;
  const facts = await ctx.facts(), project = await ctx.deps.project(r.project_id).catch(() => null);
  const unavailable = r.impediment?.kind === 'issue_update_unavailable';
  if (!r.issue_closed_at && !unavailable) {
    try {
      const marker = `<!-- katie-project-release:${r.id} -->`;
      const issue = (await ctx.gh.issues.get({...ctx.repo, issue_number: r.issue_number})).data;
      if (issue.pull_request) throw Error('The originating issue number is a pull request');
      if (!r.issue_comment_id) {
        let comment: number | null = null;
        for (let page = 1; page <= 5 && comment === null; page++) {
          const {data} = await ctx.gh.issues.listComments({...ctx.repo, issue_number: r.issue_number, per_page: 100, page});
          comment = data.find(entry => entry.body?.includes(marker))?.id ?? null;
          if (data.length < 100) break;
        }
        comment ??= (await ctx.gh.issues.createComment({...ctx.repo, issue_number: r.issue_number, body: projectReleaseIssueComment(facts, marker)})).data.id;
        r = await ctx.record('issue_commented', {commentId: comment});
      }
      if (issue.state !== 'closed'
        && (await ctx.gh.issues.update({...ctx.repo, issue_number: r.issue_number, state: 'closed', state_reason: 'completed'})).data.state !== 'closed')
        throw Error('The originating issue did not close');
      r = await ctx.record('issue_closed', {});
    } catch (error) {
      if (stateCode(error)) throw error;
      if (elapsed(r.released_at ?? r.state_since, ctx.now) < ctx.policy.closureTimeoutSeconds) throw error;
      // The release itself is complete and verified; an issue that cannot be updated is stated, not waited for forever.
      r = await ctx.record('impediment', {kind: 'issue_update_unavailable', detail: `Issue #${r.issue_number} could not be updated: ${short(error)}`,
        minimumAction: `Record the release evidence on issue #${r.issue_number} of ${r.repository} and close it.`});
    }
  }
  await ctx.record('published', {}, projectReleaseClosure(facts, project?.result ?? null, Boolean(r.issue_closed_at)).slice(0, 12000));
  return 0;
}

// Waits for a definition or for the owner's answer; time does not end them.
const OWNER_PERMISSION = 'owner_permission_needed', DEFINITION_MISSING = 'definition_missing';
const steps: Record<Exclude<ReleaseState, 'failed'>, (ctx: Ctx) => Promise<number>> = {
  requested, integrating, qualifying, preview_verified: previewVerified, merging, merged, awaiting_production: awaitingProduction,
  live_verifying: liveVerifying, released: closing,
};
function timeoutReason(row: ReleaseRow): string {
  switch (row.state) {
    case 'requested': return 'release_dispatch_timeout';
    case 'integrating': return 'integration_timeout';
    case 'qualifying': return row.qualification_run_id ? 'preview_timeout' : 'qualification_timeout';
    case 'preview_verified': return 'merge_dispatch_timeout';
    case 'merging': return row.merge_sha ? 'migration_timeout' : 'merge_timeout';
    case 'merged': return 'production_request_timeout';
    case 'awaiting_production': return 'production_deployment_timeout';
    default: return 'live_acceptance_timeout';
  }
}

// One tick: at most one release, one small step.
export async function advanceProjectRelease(deps: ReleaseDeps): Promise<ReleaseTick> {
  // Only the production runtime drives releases; any other runtime leaves the shared state alone.
  if (deps.env.VERCEL_ENV !== 'production') return {claimed: 0, reason: 'not_production_runtime'};
  const claimed = await deps.rpc<ReleaseRow | null>('project_release_claim', {p_lease_seconds: deps.policy.leaseSeconds});
  if (!claimed || typeof claimed !== 'object' || typeof claimed.id !== 'string' || typeof claimed.lease !== 'string'
    || !(claimed.state in steps)) return {claimed: 0};
  const ctx = new Ctx(deps, claimed), state = claimed.state as Exclude<ReleaseState, 'failed'>;
  let delay = deps.policy.pollSeconds.error, action = 'advanced';
  try {
    const waited = elapsed(claimed.state_since, deps.now());
    const limit = state === 'released' || [OWNER_PERMISSION, DEFINITION_MISSING].includes(claimed.impediment?.kind ?? '') ? null : state === 'awaiting_production' ? deps.policy.production.timeoutSeconds : deps.policy.timeoutSeconds[state];
    if (limit !== null && waited > limit) {
      // A state that does not move is a typed stop, never a silent loop.
      delay = await ctx.fail(timeoutReason(claimed), {state, seconds: Math.round(waited), limitSeconds: limit},
        `The release stayed in "${state.replace(/_/g, ' ')}" for ${Math.round(waited / 60)} minutes without progress.`);
      action = 'timed_out';
    } else delay = await steps[state](ctx);
  } catch (error) {
    const code = stateCode(error);
    action = 'error';
    try {
      if (code === 'PROJECT_RELEASE_LEASE_LOST' || code === 'PROJECT_RELEASE_TERMINAL') action = 'superseded';
      else if (code === 'PROJECT_RELEASE_NOT_AUTHORIZED')
        await ctx.fail('release_not_authorized', {state}, 'The committed owner authorization of this project does not (or no longer) cover release to production.');
      else if (code === 'PROJECT_RELEASE_PROJECT_CHANGED')
        await ctx.fail('project_changed', {state}, 'The project is no longer in its release with the verified head and acceptance contract this release was requested for.');
      else {
        console.error('[Projects] Release step failed', {release: claimed.id, state, status: httpStatus(error), detail: short(error)});
        if (elapsed(claimed.state_since, deps.now()) > deps.policy.impedimentAfterSeconds && state !== 'released')
          await ctx.impediment('release_step_error', `The step "${state.replace(/_/g, ' ')}" keeps failing: ${short(error)}`,
            'If the cause is an unavailable service or credential of the production runtime, restore it; the release retries by itself.');
      }
    } catch (secondary) {
      console.error('[Projects] Release failure could not be recorded', {release: claimed.id, state, detail: short(secondary)});
    }
  } finally {
    await deps.rpc('project_release_yield', {p_id: claimed.id, p_lease: claimed.lease, p_delay_seconds: Math.max(0, Math.round(delay))}).catch(() => {});
  }
  return {claimed: 1, release: claimed.id, state: ctx.row.state, action};
}

function runtimeGithub(): ReleaseGithub {
  const token = process.env.GITHUB_TOKEN ?? process.env.GITHUB_PAT ?? process.env.GH_TOKEN;
  if (!token) throw Error('Blocked integration: no existing server-side GitHub credential configured.');
  return new Octokit({auth: token, request: {timeout: 15000}}) as unknown as ReleaseGithub;
}

const acceptanceStore = () => databaseAcceptanceStore(async <T>(name: string, args: Record<string, unknown>) => {
  const {data, error} = await getSupabaseAdminClient().rpc<T>(name, args);
  if (error) throw Error('Deployed acceptance state operation failed: ' + error.message.slice(0, 350));
  return data as T;
});
export function projectReleaseDeps(startedAt: number): ReleaseDeps {
  let client: ReleaseGithub | undefined;
  return {
    async rpc<T>(name: string, args: Record<string, unknown>) {
      const {data, error} = await getSupabaseAdminClient().rpc<T>(name, args);
      if (error) throw Error('Release state operation failed: ' + error.message.slice(0, 350));
      return data as T;
    },
    github: () => client ??= runtimeGithub(),
    async project(id: string) {
      const {data, error} = await getSupabaseAdminClient().from('work_projects').select('id,status,verified_sha,result,spec').eq('id', id)
        .maybeSingle<ReleaseProject>();
      if (error) throw Error('Release project lookup failed');
      return data ?? null;
    },
    acceptance: async (preview, contract, projectId) => acceptanceOutcome(await advanceDeployedPreview(preview, contract, projectId,
      {store: acceptanceStore(), deadline: startedAt + RELEASE_POLICY.acceptanceStartBudgetMs + DEPLOYED_ACCEPTANCE_POLICY.browserBudgetMs}, 'release_preview')),
    liveAcceptance: async (target, contract, projectId) => acceptanceOutcome(await advanceDeployedProduction(target, contract, projectId,
      {store: acceptanceStore(), deadline: startedAt + RELEASE_POLICY.acceptanceStartBudgetMs + DEPLOYED_ACCEPTANCE_POLICY.browserBudgetMs})),
    async definition(projectId) {
      const {data, error} = await getSupabaseAdminClient().from('project_definitions').select('definition,definition_hash').eq('project_id', projectId)
        .order('version', {ascending: false}).limit(1).maybeSingle<{definition: DefinitionOfDone; definition_hash: string}>();
      if (error) throw Error('Definition of done lookup failed');
      return data ? {definition: data.definition, hash: data.definition_hash} : null;
    },
    liveChecks: (target, definition, hash, projectId) => advanceLiveChecks(target, definition, hash, projectId, {store: acceptanceStore(), session: ownerCheckSession,
      deadline: startedAt + (RELEASE_POLICY.leaseSeconds - 10) * 1000}),
    archiveJson: (zip, entryName) => completionJson(zip, entryName),
    immutableUrl: raw => immutablePreviewUrl(raw),
    async siblingReleases(repository: string, exceptId: string) {
      const {data, error} = await getSupabaseAdminClient().from('project_releases').select('id,state,production_request_head,production_requested_at')
        .eq('repository', repository).in('state', ['merging', 'live_verifying', 'awaiting_production']).limit(50).returns<SiblingRelease>();
      if (error) throw Error('Release state lookup failed: ' + error.message.slice(0, 200));
      return (data ?? []).filter(row => row.id !== exceptId);
    },
    async mergedHeads(projectId: string, exceptId: string) {
      const {data, error} = await getSupabaseAdminClient().from('project_releases').select('id,verified_sha,merge_sha')
        .eq('project_id', projectId).order('created_at', {ascending: false}).limit(50).returns<{id: string; verified_sha: string; merge_sha: string | null}>();
      if (error) throw Error('Release state lookup failed: ' + error.message.slice(0, 200));
      return (data ?? []).filter(row => row.id !== exceptId && row.merge_sha).map(row => row.verified_sha);
    },
    async productionDeploy(hook: string): Promise<ProductionDeploy> {
      // The hook URL is a credential: it never appears in a reason, a record or a log. This never throws.
      let response: Response;
      try { response = await fetch(hook, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000)}); }
      catch (error) {
        const name = error instanceof Error ? error.name.slice(0, 40) : 'error';
        return {ok: false, status: null, reason: 'The deploy hook could not be reached (' + name + ')', error: name};
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return {ok: false, status: response.status, reason: 'The deploy hook answered HTTP ' + response.status};
      }
      const body = await response.json().catch(() => null) as {job?: {id?: unknown; state?: unknown}} | null;
      return {ok: true, id: typeof body?.job?.id === 'string' ? body.job.id.slice(0, 64) : null,
        state: typeof body?.job?.state === 'string' ? body.job.state.slice(0, 32) : null};
    },
    env: process.env,
    now: () => Date.now(),
    nonce: () => randomBytes(16).toString('hex'),
    policy: RELEASE_POLICY,
    startedAt,
  };
}

// Called once per scheduler tick by runProjectBatch.
export async function runProjectRelease(startedAt = Date.now()): Promise<ReleaseTick> {
  return advanceProjectRelease(projectReleaseDeps(startedAt));
}
