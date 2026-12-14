import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

export function assertComplete(report) {
  const c = report?.counts;
  if (!report?.success || !c || c.tests < 1 || report.completed < 1 ||
      c.failed || c.cancelled || c.skipped || c.todo || c.passed !== c.tests || report.completed !== c.tests) {
    throw new Error(`Incomplete or failed test execution: ${JSON.stringify(report ?? null)}`);
  }
}

function discover(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? discover(path) : /\.test\.(ts|mjs)$/.test(path) ? [relative(root, path)] : [];
  }).sort();
}

const focused = {
  website: ["visual-review", "local-katie-inspection", "website-evidence", "claude-provider", "grok-provider", "direct-upload",
    "server-video-frame-recovery", "attachment-continuity", "attachment-discovery", "collaboration",
    "provider-response-errors", "chat-recovery", "stored-website-evidence", "chat-failure-regressions", "parallel-three-judge-routing", "routing-decision-audit", "classifier-verbatim-first-pass"],
  review: ["required-review", "objective-first-prompts", "review-continuity", "task-progress", "response-policy", "review-sources", "supabase-admin", "chat-clarification-routing", "actors-route", "collaboration"],
  "video-fallback": ["runpod-video-fallback"],
  integration: ["api-stack"],
};

function execute(args, options = {}) {
  const env = { ...process.env };
  // Each file owns its runner; never inherit an enclosing node:test context.
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, {
    cwd: root, env, encoding: "utf8", timeout: 180_000, maxBuffer: 16 * 1024 * 1024, ...options,
  });
}

export function nodeFileTimeout(file) {
  // Native PostgreSQL suites declare longer deadlines for full-schema coverage.
  // Give each its declared allowance plus cleanup, above the generic deadline.
  if (["accepted-visual-correction-postgres.test.mjs", "uncommissioned-smart-claim-postgres.test.mjs"].includes(basename(file))) return 510_000;
  if (["smart-contract-idempotency-postgres.test.mjs", "commissioned-research-recovery-postgres.test.mjs", "worker-resource-admission-postgres.test.mjs"].includes(basename(file))) return 630_000;
  return basename(file) === "coding-capacity-native-postgres.test.mjs" ? 330_000 : 180_000;
}

export function runNodeFile(file, reportPath, options = {}) {
  rmSync(reportPath, { force: true });
  // Each test file already runs in a separate Node process. Disable the test
  // runner's additional child-process isolation so timeout fixtures cannot
  // leave orphan test workers holding stdout/stderr pipes open indefinitely.
  const result = execute(["--experimental-test-isolation=none", "--test-reporter=./scripts/test-reporter.mjs", file], {
    // Stream diagnostics directly: buffered writes from a synchronous loop can
    // hide the actual running file until the entire suite finishes.
    stdio: ["ignore", "inherit", "inherit"],
    timeout: nodeFileTimeout(file),
    killSignal: "SIGKILL",
    ...options,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, KATIE_TEST_REPORT_PATH: reportPath },
  });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error || result.signal || result.status !== 0) {
    throw new Error(`Test process failed: ${file} (exit=${result.status}, signal=${result.signal})`, { cause: result.error });
  }
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
  assertComplete(report);
  return report.counts;
}

function runVitest(files, reportPath) {
  const result = execute(["node_modules/vitest/vitest.mjs", "run", ...files,
    "--maxWorkers=2", "--minWorkers=1", "--allowOnly=false", "--reporter=json", `--outputFile=${reportPath}`], { timeout: 300_000 });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error || result.signal || result.status !== 0 || !existsSync(reportPath)) {
    if (existsSync(reportPath)) {
      try {
        const diagnostics = JSON.parse(readFileSync(reportPath, "utf8"));
        console.error("Vitest failure summary:", JSON.stringify({
          total: diagnostics.numTotalTests,
          passed: diagnostics.numPassedTests,
          failed: diagnostics.numFailedTests,
          pending: diagnostics.numPendingTests,
          errors: diagnostics.testResults?.filter(test => test.status !== "passed").map(test => ({
            file: relative(root, test.name),
            status: test.status,
            errors: test.message,
            failures: test.assertionResults?.filter(a => a.status !== "passed").map(a => ({
              title: a.fullName, message: a.failureMessages?.slice(0, 2),
            })),
          })),
        }).slice(0, 16000));
      } catch (diagnosticError) {
        console.error("Vitest diagnostics unavailable:", diagnosticError);
      }
    }
    throw new Error(`Vitest failed: status=${result.status} signal=${result.signal} error=${result.error?.message ?? "none"} report=${existsSync(reportPath)}`, { cause: result.error });
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const actual = report.testResults.map(test => relative(root, test.name)).sort();
  if (!report.success || report.numTotalTests < 1 || report.numPassedTests !== report.numTotalTests ||
      report.numFailedTests || report.numPendingTests || report.numTodoTests ||
      JSON.stringify(actual) !== JSON.stringify([...files].sort()) ||
      report.testResults.some(test => !test.assertionResults.length || test.status !== "passed" ||
        test.assertionResults.some(assertion => assertion.status !== "passed"))) {
    throw new Error("Vitest did not execute every selected file and test successfully");
  }
  console.log(`Vitest: ${files.length} files, ${report.numPassedTests} passed, 0 failed/skipped/todo.`);
  return report.testResults.map(test => ({
    file: relative(root, test.name),
    counts: { tests: test.assertionResults.length, passed: test.assertionResults.length,
      failed: 0, skipped: 0, cancelled: 0, todo: 0 },
  }));
}

export function inventory() {
  return [...discover(join(root, "tests")), ...discover(join(root, "packages"))];
}

export function runFiles(files) {
  const available = new Set(inventory());
  if (!files.length || new Set(files).size !== files.length || files.some(file => !available.has(file))) {
    throw new Error("Missing, duplicate or unrecognized test file");
  }
  return run("selection", files);
}

function main() {
  const suite = process.argv[2] ?? "all";
  if (!["all", "vitest", ...Object.keys(focused)].includes(suite)) throw new Error(`Unknown suite: ${suite}`);
  run(suite, inventory());
}

function run(suite, files) {
  const results = [];
  const vitestFiles = [];
  const nodeFiles = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (/from\s+["']vitest["']/.test(source)) vitestFiles.push(file);
    else if (/from\s+["']node:test["']/.test(source)) nodeFiles.push(file);
    else throw new Error(`Unclassified test file: ${file}`);
  }
  const selected = suite === "all" || suite === "selection" ? nodeFiles : suite === "vitest" ? [] : focused[suite].map(name => {
    const matches = nodeFiles.filter(file => file.endsWith(`/${name}.test.ts`) || file.endsWith(`/${name}.test.mjs`));
    if (matches.length !== 1) throw new Error(`Missing or ambiguous test: ${name}`);
    return matches[0];
  });
  const output = suite === "website" || suite === "review" ? ".website-test-dist" : ".test-dist";
  // Some PostgreSQL harnesses import the emitted application via createRequire.
  if (selected.some(file => file.endsWith(".ts") || /\/(routing-preferences|standalone-accounting)-postgres\.test\.mjs$/.test(file))) {
    rmSync(output, { recursive: true, force: true });
    const config = output === ".test-dist" ? "tsconfig.tests.json" : "tsconfig.website-tests.json";
    const compiled = execute(["node_modules/typescript/bin/tsc", "-p", config], { stdio: "inherit" });
    if (compiled.error || compiled.signal || compiled.status !== 0) throw new Error("Test compilation failed");
    mkdirSync(join(output, "node_modules"), { recursive: true });
    symlinkSync("..", join(output, "node_modules", "@"));
  }
  if (selected.some(file => /\/(visual-review|website-evidence)\.test\.ts$/.test(file))) {
    const prepared = execute(["scripts/prepare-website-browser.mjs"], { stdio: "inherit" });
    if (prepared.error || prepared.signal || prepared.status !== 0) throw new Error("Website browser preparation failed");
  }
  const reports = mkdtempSync(join(tmpdir(), "katie-tests-"));
  let failures = 0;
  const total = { tests: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 };
  try {
    for (const [index, file] of selected.entries()) {
      console.log(`\n[${index + 1}/${selected.length}] ${file}`);
      const executable = file.endsWith(".ts") ? join(output, file.replace(/\.ts$/, ".js")) : file;
      if (!existsSync(executable)) { console.error(`Missing emitted test: ${executable}`); failures += 1; continue; }
      try {
        const counts = runNodeFile(executable, join(reports, `${index}.json`));
        results.push({ file, counts });
        for (const key of Object.keys(total)) total[key] += counts[key];
      } catch (error) { console.error(error); failures += 1; }
    }
    if (suite === "all" || suite === "vitest" || (suite === "selection" && vitestFiles.length)) {
      try { results.push(...runVitest(vitestFiles, join(reports, "vitest.json"))); }
      catch (error) { console.error(error); failures += 1; }
    }
    console.log(`\nNode totals for successful files: ${JSON.stringify(total)}; ${failures} failed files/suites.`);
    if (failures) throw new Error(`Test execution failed in ${failures} files/suites`);
    return results;
  } finally { rmSync(reports, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
