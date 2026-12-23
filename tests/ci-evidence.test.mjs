import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findEvidence } from "../scripts/ci/evidence.mjs";
import { PARTS } from "../scripts/ci/shards.mjs";

const key = "d".repeat(64);
const [sha, base, head] = ["a", "b", "c"].map(x => x.repeat(40));
const repo = { id: 101, full_name: "mfackrell/katie", fork: false };
const path = ".github/workflows/ci.yml";
const branch = "integration/change";
const outcome = { status: "completed", conclusion: "success" };
const page = (name, items) => ({ total_count: items.length, [name]: items });
// The names under which GitHub lists the jobs of a run, read from the workflow itself: a job that is added,
// renamed or divided differently there would otherwise end every reuse without a word.
const jobNames = readFileSync(new URL("../" + path, import.meta.url), "utf8").split("\njobs:\n")[1]
  .split(/^ {2}(?=[a-z][a-z-]*:$)/m).slice(1).flatMap(job => {
    const id = job.split(":")[0], name = /^ {4}name: (.+)$/m.exec(job)?.[1] ?? id;
    if (name.includes("matrix.shard")) return Array.from({ length: PARTS }, (_, part) => name.replace(/\$\{\{.*?\}\}/, part));
    return id === "gate" ? id : name;
  });

function fixture() {
  const env = { GITHUB_REPOSITORY: repo.full_name, GITHUB_REPOSITORY_ID: String(repo.id),
    GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_SHA: sha, GH_TOKEN: "fixture" };
  const readCommit = () => `${sha}\n${base} ${head}\nMerge pull request #7 from mfackrell/${branch}`;
  const workflow = { id: 200, state: "active", path };
  const pr = { number: 7, state: "closed", merged: true, merged_at: "2026-04-01T11:02:00Z",
    merge_commit_sha: sha, head: { sha: head, ref: branch, repo }, base: { sha: base, ref: "main", repo } };
  const run = { id: 31, run_attempt: 2, run_number: 3, ...outcome, workflow_id: 200, path,
    event: "pull_request", repository: repo, head_repository: repo, head_branch: branch, head_sha: head,
    updated_at: "2026-04-01T11:01:00Z", pull_requests: [] };
  const jobs = jobNames.map(name => ({
    name, ...outcome, run_id: 31, run_attempt: 2, head_sha: head,
  }));
  const steps = [
    { name: "Reconcile test inventory", number: 3, ...outcome, completed_at: "2026-04-01T11:00:00Z" },
    { name: "Publish qualification evidence", number: 4, ...outcome, started_at: "2026-04-01T11:00:01Z",
      completed_at: "2026-04-01T11:00:03Z" },
  ];
  jobs.at(-1).steps = steps;
  const artifact = { id: 99, name: `qualification-v1-${key}-2`, expired: false, size_in_bytes: 321,
    created_at: "2026-04-01T11:00:02Z", expires_at: "2099-01-01T00:00:00Z", digest: "sha256:" + "e".repeat(64),
    workflow_run: { id: 31, head_sha: head, head_branch: branch, repository_id: 101, head_repository_id: 101 } };
  const runs = page("workflow_runs", [run]);
  const artifacts = page("artifacts", [artifact]);
  const endpoints = {
    "pulls/7": pr, "actions/workflows/ci.yml": workflow,
    [`actions/workflows/200/runs?event=pull_request&head_sha=${head}&per_page=100`]: runs,
    "actions/runs/31/attempts/2/jobs?per_page=100": page("jobs", jobs),
    "actions/runs/31/artifacts?per_page=100": artifacts,
  };
  const calls = [];
  async function request(url, options) {
    const prefix = "https://api.github.com/repos/mfackrell/katie/";
    assert.ok(url.startsWith(prefix));
    assert.equal(options.headers.Authorization, "Bearer fixture");
    assert.equal(options.redirect, "error");
    assert.equal(options.method ?? "GET", "GET");
    calls.push(url);
    const payload = endpoints[url.slice(prefix.length)];
    return { ok: !!payload, json: async () => structuredClone(payload) };
  }
  return { env, readCommit, request, workflow, pr, run, runs, jobs, steps, artifact, artifacts, calls };
}

test("only exact PR merge evidence can replace the offline suite, using read-only metadata", async () => {
  const input = fixture();
  assert.equal(await findEvidence(key, input), "31");
  assert.equal(input.calls.length, 6);
  input.run.pull_requests = [{ number: 7 }];
  assert.equal(await findEvidence(key, input), "31");
  assert.equal(await findEvidence("a".repeat(64), input), "");
});

test("a non-main push, missing token or non-merge always requests full tests before making API calls", async () => {
  for (const change of [{ GITHUB_REF: "refs/heads/dev" }, { GITHUB_EVENT_NAME: "pull_request" },
    { GH_TOKEN: "" }, { GITHUB_REPOSITORY: "other/katie" }, { GITHUB_SHA: head }]) {
    const f = fixture();
    Object.assign(f.env, change);
    assert.equal(await findEvidence(key, f), "");
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  assert.equal(await findEvidence(key, { ...f, readCommit: () => f.readCommit().replace(base + " ", "") }), "");
  assert.equal(await findEvidence("", f), "");
  assert.deepEqual(f.calls, []);
});

test("reject a changed integration, fork, foreign workflow, or ambiguous PR source", async () => {
  for (const alter of [
    f => f.pr.merged = false, f => f.pr.merge_commit_sha = head, f => f.pr.base.sha = head,
    f => f.pr.base.ref = "dev", f => f.pr.head.sha = base, f => f.pr.head.repo = { ...repo, fork: true },
    f => f.pr.head.repo = { ...repo, id: 202 }, f => f.run.head_repository = { ...repo, id: 202 },
    f => f.workflow.state = "disabled", f => f.run.path = ".github/workflows/other.yml",
    f => f.run.workflow_id = 123, f => f.run.event = "push", f => f.run.pull_requests = [{ number: 9 }],
    f => f.run.updated_at = "2026-04-02T11:01:00Z", f => f.runs.total_count = 500,
  ]) {
    const f = fixture();
    alter(f);
    assert.equal(await findEvidence(key, f), "", String(alter));
  }
});

test("never cherry-pick green results across failed, cancelled, skipped or incomplete attempts", async () => {
  for (const alter of [
    f => f.run.conclusion = "failure", f => f.jobs[0].run_id++, f => f.jobs[1].run_attempt--,
    f => f.jobs[2].head_sha = sha, f => f.jobs[3].conclusion = "cancelled",
    f => f.jobs[5].conclusion = "skipped", f => f.jobs[6].name = "regression (2)",
    f => f.jobs.pop(), f => f.jobs.push(f.jobs[0]), f => f.steps[0].conclusion = "skipped",
    f => f.steps[1].conclusion = "failure", f => f.steps[1].number = 2,
    f => { f.runs.workflow_runs.push({ ...f.run, id: 32, run_number: 4, conclusion: "failure" }); f.runs.total_count++; },
  ]) {
    const f = fixture();
    alter(f);
    assert.equal(await findEvidence(key, f), "", String(alter));
  }
});

test("reject expired, swapped, duplicate, empty, unsourced or untimely evidence", async () => {
  for (const alter of [
    f => f.artifact.expired = true, f => f.artifact.expires_at = "2001-01-01T00:00:00Z",
    f => f.artifact.name = `qualification-v1-${key}-1`, f => f.artifact.size_in_bytes = 0,
    f => f.artifact.workflow_run.id++, f => f.artifact.workflow_run.head_sha = base,
    f => f.artifact.workflow_run.repository_id++, f => f.artifact.workflow_run.head_repository_id++,
    f => delete f.artifact.digest, f => f.artifact.digest = "sha256:invalid",
    f => f.artifact.created_at = "2026-04-01T10:30:00Z", f => f.artifact.created_at = "2026-04-01T11:20:00Z",
    f => { f.artifacts.artifacts.push(f.artifact); f.artifacts.total_count++; },
  ]) {
    const f = fixture();
    alter(f);
    assert.equal(await findEvidence(key, f), "", String(alter));
  }
});

test("an API failure or a rerun during lookup requests fresh qualification", async () => {
  const f = fixture();
  assert.equal(await findEvidence(key, { ...f, request: async () => { throw Error("timeout"); } }), "");
  assert.equal(await findEvidence(key, { ...f, request: async () => ({ ok: false }) }), "");
  assert.equal(await findEvidence(key, { ...f, request: async (...args) => {
    if (f.calls.length === 5) f.run.run_attempt++;
    return f.request(...args);
  } }), "");
});
