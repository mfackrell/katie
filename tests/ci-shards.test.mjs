import test from "node:test";
import assert from "node:assert/strict";
import { partition, reconcile } from "../scripts/ci/shards.mjs";

test("slow fixtures are balanced by elapsed time, independent of inventory order", () => {
  const times = { a: 100, b: 70, c: 20, d: 10, retired: 900 };
  const expected = [["a"], ["b", "c", "d"]];
  assert.deepEqual(partition(["d", "a", "b", "c"], times, 2), expected);
  assert.deepEqual(partition(["a", "b", "c", "d"], times, 2), expected);
});

test("new and unmeasured files are kept, with slow fixtures estimated from their peers", () => {
  const files = ["a", "b", "c", "d", "old-browser", "new-postgres"];
  const times = { a: 2, b: 2, c: 2, d: 2, "old-browser": 90 };
  const shards = partition(files, times, 2);
  assert.deepEqual(shards, [["new-postgres", "a", "c"], ["old-browser", "b", "d"]]);
  assert.deepEqual(partition(["c", "a", "b"], { a: NaN, b: -1, c: 0 }, 2), [["a", "c"], ["b"]]);
  assert.deepEqual(partition(["z", "a"], {}, 1), [["a", "z"]]);
});

test("inventories cannot have duplicate paths, aliases or empty runners", () => {
  for (const files of [[], ["a", "a"], ["a", "./a"], ["../a"], ["a//b"], [null]]) {
    assert.throws(() => partition(files, {}, 1));
  }
  for (const count of [0, -1, 1.5, 3, "2"]) {
    assert.throws(() => partition(["a", "b"], {}, count), /Invalid shard count/);
  }
});

const plan = { id: "run-attempt-tree", shards: [["a", "b"], ["c"]] };
const complete = { tests: 2, passed: 2, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
function results() {
  return plan.shards.map((paths, index) => ({
    id: plan.id, index, files: paths.map(file => ({ file, counts: { ...complete } })),
  }));
}

test("all planned files reconcile once regardless of completion order", () => {
  const reports = results();
  reports[0].files.reverse();
  assert.deepEqual(reconcile(plan, reports.reverse()), { ...complete, files: 3, tests: 6, passed: 6 });
});

test("stale, missing, extra and duplicated reports fail closed", () => {
  const [first, second] = results();
  for (const pair of [[], [first], [first, second, second], [first, first], [null, second],
    [{ ...first, id: "old-attempt" }, second], [first, { ...second, index: 2 }],
    [first, { ...second, index: "1" }]]) {
    assert.throws(() => reconcile(plan, pair));
  }
  for (const shards of [[], [[], ["a"]], [["a"], ["a"]]]) {
    assert.throws(() => reconcile({ ...plan, shards }, results()));
  }
  assert.throws(() => reconcile({ id: "", shards: [] }, []));
});

test("a green total cannot conceal a missing, repeated, foreign or misassigned file", () => {
  for (const replacement of ["b", "extra", "c"]) {
    const reports = results();
    reports[0].files[0].file = replacement;
    if (replacement === "c") reports[1].files[0].file = "a";
    assert.throws(() => reconcile(plan, reports), /Unexpected or duplicate file/);
  }
  const reports = results();
  reports[0].files.pop();
  assert.throws(() => reconcile(plan, reports), /Missing on shard 0: b/);
});

test("every count must be present and every test must have passed", () => {
  for (const invalid of [{ tests: 0, passed: 0 }, { tests: 1.5, passed: 1.5 }, { tests: "2", passed: "2" },
    { passed: 1 }, { failed: 1 }, { skipped: 1 }, { cancelled: 1 }, { todo: 1 },
    ...Object.keys(complete).map(key => ({ [key]: undefined }))]) {
    const reports = results();
    Object.assign(reports[1].files[0].counts, invalid);
    assert.throws(() => reconcile(plan, reports), /Incomplete or failed tests on shard 1: c/);
  }
});
