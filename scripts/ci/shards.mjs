// Each partition runs sequentially inside its own disposable runner. Timings
// influence scheduling only. Discovery, never the timing table, defines coverage.

// The regression runs in this many parts beside each other. Six even ones end with the
// longest other job; more would only take runners from other work.
export const PARTS = 6;

function validateInventory(files, seen) {
  if (!Array.isArray(files) || !files.length) throw new Error("Empty test inventory");
  for (const file of files) {
    if (typeof file !== "string" || !file.trim() || file.includes("\\") ||
        file.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error(`Invalid test path: ${file}`);
    }
    if (seen.has(file)) throw new Error(`Duplicate planned test file: ${file}`);
    seen.add(file);
  }
}

export function partition(files, timings, count) {
  validateInventory(files, new Set());
  if (!Number.isSafeInteger(count) || count < 1 || count > files.length) {
    throw new Error(`Invalid shard count: ${count} for ${files.length} files`);
  }
  const known = new Map();
  for (const file of files) {
    const time = timings?.[file];
    if (Number.isFinite(time) && time > 0) known.set(file, time);
  }
  // New database and browser fixtures tend to be much slower than unit
  // tests. Budget at the upper quartile of comparable files when possible.
  function estimate(values) {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length * 0.75)];
  }
  const expensive = /postgres|browser|integration/;
  const fallback = estimate([...known.values()]) ?? 1;
  const slow = estimate([...known].filter(([file]) => expensive.test(file)).map(([, t]) => t));
  const weighted = files.map(file => ({
    file, weight: known.get(file) ?? (expensive.test(file) ? slow ?? fallback : fallback),
  }));
  // Longest processing time first. Resolve ties by path then runner index,
  // independently of input order and locale.
  weighted.sort((a, b) => b.weight - a.weight || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const shards = Array.from({ length: count }, () => []);
  const loads = Array(count).fill(0);
  for (const { file, weight } of weighted) {
    const index = loads.indexOf(Math.min(...loads));
    shards[index].push(file);
    loads[index] += weight;
  }
  return shards;
}

// The verifier reconstructs the plan from the checked-out revision. Never
// derive the expected inventory from uploaded artifacts or summed counts.
export function reconcile(plan, reports) {
  if (typeof plan?.id !== "string" || !plan.id.trim() || !Array.isArray(plan.shards) || !plan.shards.length) {
    throw new Error("Invalid qualification plan");
  }
  const inventory = new Set();
  for (const shard of plan.shards) validateInventory(shard, inventory);
  if (!Array.isArray(reports) || reports.length !== plan.shards.length) {
    throw new Error(`Expected ${plan.shards.length} shard reports, received ${reports?.length}`);
  }

  const seen = new Set();
  let tests = 0;
  for (const report of reports) {
    const index = report?.index;
    if (report?.id !== plan.id || !Number.isSafeInteger(index) || index < 0 || index >= plan.shards.length ||
        seen.has(index) || !Array.isArray(report.files)) {
      throw new Error(`Stale, duplicate or invalid report for shard ${index}`);
    }
    seen.add(index);
    const pending = new Set(plan.shards[index]);
    for (const result of report.files) {
      const { file, counts } = result ?? {};
      if (!pending.delete(file)) throw new Error(`Unexpected or duplicate file on shard ${index}: ${file}`);
      if (!Number.isSafeInteger(counts?.tests) || counts.tests < 1 || counts.passed !== counts.tests ||
          counts.failed !== 0 || counts.skipped !== 0 || counts.cancelled !== 0 || counts.todo !== 0) {
        throw new Error(`Incomplete or failed tests on shard ${index}: ${file}`);
      }
      tests += counts.tests;
      if (!Number.isSafeInteger(tests)) throw new Error("Test count overflow");
    }
    if (pending.size) throw new Error(`Missing on shard ${index}: ${[...pending].join(", ")}`);
  }
  return { files: inventory.size, tests, passed: tests, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
}
