import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inventory, runFiles } from "../run-tests.mjs";
import { selectImpact } from "./impact.mjs";
import { partition, reconcile } from "./shards.mjs";

const env = process.env;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const command = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const read = path => JSON.parse(readFileSync(path, "utf8"));
const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, name + "=" + value + "\n");

// The regression runs in this many parts beside each other. Six even ones end with the
// longest other job; more would only take runners from other work.
export const PARTS = 6;

export function schedule(files, weights, full) {
  const ms = files.reduce((sum, path) => sum + (weights[path] ?? 30000), 0);
  const count = Math.min(files.length, PARTS, full ? PARTS : Math.max(1, Math.ceil(ms / 145000)));
  // The Word acceptance job needs this generated DOCX in the same filesystem.
  if (full) {
    const doc = "tests/document-production.test.ts";
    if (!files.includes(doc)) throw new Error("Missing Word acceptance producer");
    return [...partition(files.filter(file => file !== doc), weights, count), [doc]];
  }
  return partition(files, weights, count);
}

export function proofKey({ tree, parents, shards, runtime }) {
  if (!/^[a-f0-9]{40}$/.test(tree) || !/^[a-f0-9]{40} [a-f0-9]{40}$/.test(parents) ||
      !runtime || !Object.keys(runtime).length || Object.values(runtime).some(v => !v)) return "";
  return digest({ tree, parents, runtime, shards });
}

// Cache only the deterministic offline inventory, for the exact tested integration.
// The production environment, acceptance checks and migration are verified afresh.
function fingerprint(shards) {
  try {
    const installed = read("node_modules/.package-lock.json").packages;
    const runtime = {
      image: env.ImageOS, version: env.ImageVersion, platform: process.platform, arch: process.arch,
      node: process.version, npm: command("npm", "--version"),
      lock: digest(read("package-lock.json")),
      installed: digest(Object.keys(installed).sort().map(p => [p, installed[p].version, installed[p].integrity])),
      pg: command(join(env.KATIE_TEST_PG_BIN, "postgres"), "--version"),
      isolation: command("bwrap", "--version"), distribution: digest(readFileSync("/etc/os-release", "utf8")),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: env.LANG,
    };
    if (command("git", "status", "--porcelain", "--untracked-files=normal")) return "";
    return proofKey({tree: command("git", "rev-parse", "HEAD^{tree}"),
      parents: command("git", "log", "-1", "--format=%P"), shards, runtime});
  } catch {
    return ""; // Missing evidence cannot authorize reuse.
  }
}

export function requireJobs(jobs, full, reuse) {
  const expected = {
    plan: "success", regression: reuse ? "skipped" : "success", acceptance: "success",
    "native-verifier-environment": full ? "success" : "skipped",
    "review-completion": "success", "video-fallback": "success",
  };
  for (const [name, result] of Object.entries(expected)) {
    if (jobs[name]?.result !== result) throw new Error("Required check " + name + " expected " + result);
  }
}

async function main() {
  const [mode, arg] = process.argv.slice(2);
  const all = inventory();
  if (mode === "local") {
    const selection = await selectImpact({ stage: "local", base: arg });
    console.log(selection.reason);
    runFiles(selection.full ? all : selection.files);
    return;
  }
  if (command("git", "rev-parse", "HEAD") !== env.GITHUB_SHA) throw new Error("Wrong checkout");
  // Compare filesystem discovery with the Git inventory before accepting a green run.
  const tracked = command("git", "ls-files", "-z", "--", "tests", "packages")
    .split("\0").filter(file => /\.test\.(ts|mjs)$/.test(file));
  if (!tracked.length || tracked.length !== all.length || tracked.some(f => !all.includes(f)))
    throw new Error("Tracked inventory differs from discovery");
  const draft = env.GITHUB_EVENT_NAME === "pull_request" && read(env.GITHUB_EVENT_PATH).pull_request.draft === true;
  const selection = draft ? await selectImpact({ stage: "draft", base: env.BASE_SHA }) : { full: true };
  const full = selection.full;
  const files = full ? all : selection.files;
  if (!files.length || files.some(f => !all.includes(f))) throw new Error("Incomplete discovery");
  const shards = schedule(files, read("scripts/ci/timings.json"), full);
  const id = digest([env.GITHUB_SHA, env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT, full, shards]);
  const key = full && !draft ? fingerprint(shards) : "";
  const push = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main";
  console.log(JSON.stringify({id, full, reason: selection.reason, files: files.length, shards: shards.map(s => s.length), key}));
  if (mode === "plan") {
    const reuse = key && push ? await (await import("./evidence.mjs")).findEvidence(key) : "";
    if (reuse) console.log("Verified exact full regression from PR run " + reuse);
    output("reuse", reuse);
    output("full", full);
    output("id", id);
    output("matrix", JSON.stringify(shards.slice(0, PARTS).map((_, i) => i)));
    return;
  }
  if (id !== env.PLAN_ID) throw new Error("Independent inventory or revision mismatch");
  if (mode === "shard") {
    const index = Number(arg);
    if (!Number.isInteger(index) || !shards[index]) throw new Error("Unknown shard");
    const results = runFiles(shards[index]);
    writeFileSync(join(env.RUNNER_TEMP, "report-" + index + ".json"),
      JSON.stringify({id, index, key, files: results}));
    return;
  }
  if (mode !== "verify") throw new Error("Unknown command");
  requireJobs(JSON.parse(env.JOBS), full, env.REUSE);
  if (env.REUSE) {
    if (!key || !push || (await (await import("./evidence.mjs")).findEvidence(key)) !== env.REUSE)
      throw new Error("PR evidence no longer valid; rerun qualification");
    console.log("Reverified complete regression for " + all.length + " files from " + env.REUSE);
    return;
  }
  const dir = join(env.RUNNER_TEMP, "reports");
  const reports = readdirSync(dir).map(f => read(join(dir, f)));
  const totals = reconcile({id, shards}, reports);
  if (totals.files !== files.length) throw new Error("Expected inventory size mismatch");
  console.log("Verified test inventory", totals);
  if (key && reports.every(r => r.key === key) && env.GITHUB_EVENT_NAME === "pull_request") {
    writeFileSync(join(env.RUNNER_TEMP, "qualification.json"), JSON.stringify({id,key,totals,shards}));
    output("proof", key);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
