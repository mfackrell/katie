import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inventory, runFiles } from "../scripts/run-tests.mjs";
import { PARTS, proofKey, requireJobs, schedule } from "../scripts/ci/qualify.mjs";

test("the whole discovered inventory maps to exactly one host per file, including the Word fixture", () => {
  const weights = JSON.parse(readFileSync("scripts/ci/timings.json", "utf8"));
  const files = inventory();
  const full = schedule(files, weights, true);
  assert.deepEqual(full.flat().sort(), files.sort());
  assert.equal(full.length, PARTS + 1);
  assert.deepEqual(full[PARTS], ["tests/document-production.test.ts"]);
  // The job with the Word acceptance runs that last part and hands in its report under the same number.
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.deepEqual([/qualify\.mjs shard (\d+)/.exec(workflow)[1], /name: test-report-\$\{\{ github\.run_attempt \}\}-(\d+)/.exec(workflow)[1], /report-(\d+)\.json/.exec(workflow)[1]], Array(3).fill(String(PARTS)));
  // The parts are even: the slowest one ends little after the mean. A stale table or one very long file would show here.
  const loads = full.slice(0, PARTS).map(part => part.reduce((sum, file) => sum + (weights[file] ?? 30000), 0));
  assert.ok(Math.max(...loads) <= 1.15 * loads.reduce((a, b) => a + b) / PARTS, loads.map(ms => Math.round(ms / 1000)).join(", ") + " s");
  assert.deepEqual(schedule(["tests/ci-qualification.test.mjs"], weights, false), [["tests/ci-qualification.test.mjs"]]);
  assert.throws(() => runFiles([]));
  assert.throws(() => runFiles(["missing"]));
  assert.throws(() => runFiles([files[0], files[0]]));
});

test("a changed integration, dependency, runner, or partition never has the same evidence key", () => {
  const a = "1".repeat(40), b = "2".repeat(40);
  const input = {tree: a, parents: a + " " + b, shards: [["a"]], runtime: {image: "A", lock: "X"}};
  const original = proofKey(input);
  assert.match(original, /^[a-f0-9]{64}$/);
  for (const delta of [{parents: b + " " + a}, {tree: b}, {shards: [["b"]]},
    {runtime: {image: "A", lock: "Y"}}, {runtime: {image: "B", lock: "X"}}])
    assert.notEqual(proofKey({...input, ...delta}), original);
  for (const delta of [{tree:""}, {parents:a}, {runtime:{image:undefined}}])
    assert.equal(proofKey({...input, ...delta}), "");
});

test("the final status cannot turn skipped, failed, cancelled or missing jobs into merge approval", () => {
  const names = ["plan","regression","acceptance","native-verifier-environment","review-completion","video-fallback"];
  const good = Object.fromEntries(names.map(name => [name, {result:"success"}]));
  requireJobs(good, true, "");
  for (const name of names) {
    for (const result of ["failure","cancelled","skipped",undefined]) {
      assert.throws(() => requireJobs({...good, [name]: {result}}, true, ""));
    }
  }
  const draft = {...good, "native-verifier-environment": {result:"skipped"}};
  requireJobs(draft, false, "");
  assert.throws(() => requireJobs(draft, true, ""));
  requireJobs({...good, regression:{result:"skipped"}}, true, "123");
});

test("only superseded PRs share cancellation groups and drafts cannot publish the gate check", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(workflow, /types: .*synchronize.*ready_for_review/);
  assert.match(workflow, /group: qualification-ci-.*pull_request.number \|\| github.run_id/);
  assert.match(workflow, /cancel-in-progress: .*github.event_name == 'pull_request'/);
  assert.match(workflow, /draft && 'draft-feedback' \|\| 'gate'/);
  assert.match(workflow, /gate:\s+(?:#[^\n]+\s+)?name: [^\n]+\s+if: always\(\)/);
  assert.match(readFileSync(".github/workflows/migrate.yml", "utf8"), /cancel-in-progress: false/);
});
