// Run from the repository root. Read timestamped, successful GitHub Actions job logs:
// node scripts/ci/measure.mjs gate-*.log > scripts/ci/timings.json
// The initial inputs were jobs 151246406312, 151721843998 and 151799970431.
// Scheduling estimates only. Neither discovery nor release eligibility uses this output.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function measure(log, vitest = []) {
  const files = [...log.matchAll(/^(\S+Z) \[(\d+)\/(\d+)\] ((?:tests|packages)\/.+\.test\.(?:mjs|ts))\r?$/gm)];
  if (!files.length) throw new Error("No timestamped test files found");
  const tail = log.slice(files.at(-1).index);
  const finish = [...tail.matchAll(/^(\S+Z) \{"tests":/gm)].at(-1);
  if (!finish || !tail.includes(" 0 failed files/suites.")) throw new Error("Incomplete test run");
  const times = new Map();
  function add(file, ms) {
    if (times.has(file) || !Number.isFinite(ms) || ms < 0) throw new Error(`Invalid timing for ${file}`);
    times.set(file, Math.max(1, Math.round(ms)));
  }
  // Consecutive start times include process creation and cleanup. Ignore nested
  // negative fixture reports. Only the last file needs an explicit end time.
  for (const [i, [, start, index, count, file]] of files.entries()) {
    if (+index !== i + 1 || +count !== files.length) throw new Error("Incomplete or out-of-order test inventory");
    add(file, Date.parse((files[i + 1] ?? finish)[1]) - Date.parse(start));
  }
  // The legacy runner times Vitest as one batch. Apportion it only on a matching inventory.
  const batch = tail.match(/^(\S+Z) Vitest: (\d+) files, \d+ passed, 0 failed\/skipped\/todo\./m);
  if (batch && +batch[2] === vitest.length) {
    for (const file of vitest) add(file, (Date.parse(batch[1]) - Date.parse(finish[1])) / vitest.length);
  }
  return times;
}

export function medianTimings(runs) {
  const samples = new Map();
  for (const run of runs) {
    for (const [file, ms] of run) {
      if (!samples.has(file)) samples.set(file, []);
      samples.get(file).push(ms);
    }
  }
  return Object.fromEntries([...samples.keys()].sort().map(file => {
    const values = samples.get(file).sort((a, b) => a - b);
    const mid = (values.length - 1) / 2;
    return [file, Math.round((values[Math.floor(mid)] + values[Math.ceil(mid)]) / 2)];
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const logs = process.argv.slice(2);
  if (!logs.length) throw new Error("Supply at least one timestamped CI test log");
  const vitest = ["tests", "packages"].flatMap(dir =>
    readdirSync(dir, { recursive: true }).map(name => `${dir}/${name}`)
  ).filter(file => /\.test\.(ts|mjs)$/.test(file) && /from\s+["']vitest["']/.test(readFileSync(file, "utf8")));
  const map = medianTimings(logs.map(path => measure(readFileSync(path, "utf8"), vitest)));
  console.log(JSON.stringify(map, null, 2));
}
