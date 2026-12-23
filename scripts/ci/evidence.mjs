import { execFileSync } from "node:child_process";
import { PARTS } from "./shards.mjs";

const repository = "mfackrell/katie";
const workflowPath = ".github/workflows/ci.yml";
const requiredJobs = [
  "plan", ...Array.from({ length: PARTS }, (_, part) => `regression (${part})`),
  "acceptance", "review-completion", "video-fallback",
  "Native verifier PostgreSQL and historical visual rejection", "gate",
];
const positive = value => Number.isSafeInteger(value) && value > 0;
const succeeded = value => value?.status === "completed" && value.conclusion === "success";

function commit() {
  return execFileSync("git", ["show", "-s", "--format=%H%n%P%n%s", "HEAD"], {
    encoding: "utf8", timeout: 5000, env: { PATH: process.env.PATH, GIT_NO_REPLACE_OBJECTS: "1" },
  }).trimEnd();
}

function page(response, key) {
  const items = response[key];
  if (!Array.isArray(items) || !items.length || items.length !== response.total_count) {
    throw new Error("Incomplete GitHub results");
  }
  return items;
}

function checkedGate(data, run) {
  const jobs = page(data, "jobs");
  const pending = new Set(requiredJobs);
  for (const job of jobs) {
    if (!pending.delete(job.name) || !succeeded(job) || job.run_id !== run.id ||
        job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha) return null;
  }
  return pending.size ? null : jobs.find(job => job.name === "gate");
}

function hasReceipt(data, gate, run, key) {
  const name = `qualification-v1-${key}-${run.run_attempt}`;
  const found = page(data, "artifacts").filter(item => item.name === name);
  if (found.length !== 1) return false;
  const [artifact] = found;
  const origin = artifact.workflow_run;
  if (!positive(artifact.id) || !positive(artifact.size_in_bytes) || artifact.expired !== false ||
      !(Date.parse(artifact.expires_at) > Date.now()) || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest) ||
      origin?.id !== run.id || origin.repository_id !== run.repository.id ||
      origin.head_repository_id !== run.repository.id || origin.head_sha !== run.head_sha ||
      origin.head_branch !== run.head_branch) return false;

  // Artifact metadata has no uploader job ID. Require the unique immutable
  // upload step to have succeeded after reconciliation on this exact attempt.
  const verify = gate.steps.filter(step => step.name === "Reconcile test inventory");
  const upload = gate.steps.filter(step => step.name === "Publish qualification evidence");
  const created = Date.parse(artifact.created_at);
  const skew = 3000; // Runner vs. GitHub timestamp precision and clock skew.
  return verify.length === 1 && upload.length === 1 && succeeded(verify[0]) && succeeded(upload[0]) &&
    verify[0].number < upload[0].number &&
    Date.parse(verify[0].completed_at) <= Date.parse(upload[0].started_at) &&
    Date.parse(upload[0].started_at) - skew <= created && created <= Date.parse(upload[0].completed_at) + skew;
}

// The caller computes the key independently on the push checkout. Never
// download previous artifacts, execute their contents or follow response URLs.
// A miss, partial rerun or unavailable API always means fresh qualification.
export async function findEvidence(key, { env = process.env, readCommit = commit, request = fetch } = {}) {
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_REPOSITORY !== repository || !env.GH_TOKEN || !/^[a-f0-9]{64}$/.test(key)) return "";
  try {
    const [sha, parents, subject] = readCommit().split("\n");
    const merge = /^Merge pull request #([1-9]\d*) from mfackrell\/(.+)$/.exec(subject);
    const repoId = Number(env.GITHUB_REPOSITORY_ID);
    if (sha !== env.GITHUB_SHA || !/^[a-f0-9]{40}$/.test(sha) || !positive(repoId) ||
        !/^[a-f0-9]{40} [a-f0-9]{40}$/.test(parents) || !merge) return "";
    const [base, head] = parents.split(" ");
    const sameRepo = repo => repo?.id === repoId && repo.full_name === repository && repo.fork === false;
    const get = async path => {
      const result = await request(`https://api.github.com/repos/${repository}/${path}`, {
        redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${env.GH_TOKEN}` },
      });
      if (!result.ok) throw new Error("GitHub metadata unavailable");
      return result.json();
    };
    const [pr, workflow] = await Promise.all([get(`pulls/${merge[1]}`), get("actions/workflows/ci.yml")]);
    if (pr.number !== Number(merge[1]) || pr.merged !== true || pr.state !== "closed" ||
        pr.merge_commit_sha !== sha || !sameRepo(pr.head.repo) || !sameRepo(pr.base.repo) ||
        pr.base.ref !== "main" || pr.base.sha !== base || pr.head.sha !== head || pr.head.ref !== merge[2] ||
        workflow.path !== workflowPath || workflow.state !== "active" || !positive(workflow.id)) return "";

    // Do not filter by success. A newer failed/cancelled/queued run supersedes green results.
    const latest = async () => {
      const response = await get(`actions/workflows/${workflow.id}/runs?event=pull_request&head_sha=${head}&per_page=100`);
      const runs = page(response, "workflow_runs");
      if (runs.some(run => !positive(run.id) || !positive(run.run_number))) return null;
      return runs.sort((a, b) => b.run_number - a.run_number)[0];
    };
    const run = await latest();
    if (!succeeded(run) || !positive(run.run_attempt) || run.workflow_id !== workflow.id ||
        run.path !== workflowPath || run.event !== "pull_request" || run.head_sha !== head ||
        run.head_branch !== pr.head.ref || !sameRepo(run.repository) || !sameRepo(run.head_repository) ||
        !Array.isArray(run.pull_requests) || run.pull_requests.some(p => p.number !== pr.number) ||
        !(Date.parse(run.updated_at) <= Date.parse(pr.merged_at))) return "";
    const [jobs, artifacts] = await Promise.all([
      get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`),
      get(`actions/runs/${run.id}/artifacts?per_page=100`),
    ]);
    const gate = checkedGate(jobs, run);
    if (!gate || !hasReceipt(artifacts, gate, run, key)) return "";
    const current = await latest();
    return succeeded(current) && current.id === run.id && current.run_attempt === run.run_attempt &&
      current.updated_at === run.updated_at ? String(run.id) : "";
  } catch {
    return "";
  }
}
