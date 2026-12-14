import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { draftControls, selectImpact } from "../scripts/ci/impact.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "katie-impact-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(name, body) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  function git(...args) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  }
  git("init", "-q");
  write("tsconfig.json", JSON.stringify({ compilerOptions: {
    baseUrl: ".", moduleResolution: "bundler", paths: { "@/*": ["./*"] },
  } }));
  for (const control of draftControls) write(control, "export {};");
  write("lib/chat/phrase.ts", "export const phrase = 'abc';");
  write("lib/chat/phrase-view.ts", "export {phrase} from './phrase';");
  write("tests/reader.test.ts", "import {phrase} from '@/lib/chat/phrase-view';");
  write("tests/inspect.test.mjs", "readFileSync('lib/chat/phrase.ts', 'utf8');");
  write("tests/loader.test.mjs", "await import(computedName);");
  write("lib/chat/loader.ts", "export function read(moduleName: string) { return import(moduleName); }");
  write("tests/runtime.test.ts", "import {read} from '../lib/chat/loader';");
  write("tests/other.test.ts", "export {};");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=ci@example.invalid", "commit", "-qm", "Base");
  return { root, write, git, base: git("rev-parse", "HEAD") };
}

test("local impact follows aliases, re-exports, source readers, ambiguous test loaders and untracked tests", async t => {
  const { root, write, git } = fixture(t);
  write("lib/chat/phrase.ts", "export const phrase = 'changed';");
  git("add", "lib/chat/phrase.ts");
  write("tests/new.test.mjs", "export {};");
  const result = await selectImpact({ stage: "local" }, root);
  assert.equal(result.full, false, result.reason);
  assert.deepEqual(result.files, ["tests/inspect.test.mjs", "tests/loader.test.mjs", "tests/new.test.mjs",
    "tests/reader.test.ts", "tests/runtime.test.ts"]);
});

test("draft includes critical controls in addition to affected tests and never confers release coverage", async t => {
  const { root, write, base } = fixture(t);
  write("lib/chat/phrase.ts", "export const phrase = 'changed';");
  const result = await selectImpact({ stage: "draft", base }, root);
  assert.equal(result.full, false, result.reason);
  for (const file of draftControls) {
    assert.ok(existsSync(file), "Missing critical control in checkout: " + file);
    assert.ok(result.files.includes(file));
  }
  assert.ok(result.files.includes("tests/reader.test.ts"));
  assert.ok(!result.files.includes("tests/other.test.ts"));
  assert.equal((await selectImpact({ stage: "release", base }, root)).full, true);
  assert.equal((await selectImpact({ stage: "draft" }, root)).full, true);
  assert.equal((await selectImpact({ stage: "draft", base: "f".repeat(40) }, root)).full, true);
});

test("unknown dependencies and deletions escalate even when another test would have matched", async t => {
  const { root, write } = fixture(t);
  const local = () => selectImpact({ stage: "local" }, root);
  assert.equal((await local()).full, true);
  for (const code of ["import(other)", "import './absent'", "export function broken("]) {
    write("lib/chat/phrase.ts", code);
    assert.equal((await local()).full, true, code);
  }
  rmSync(join(root, "lib/chat/phrase.ts"));
  assert.equal((await local()).full, true);
});

test("unsupported, untested, dependency and sensitive changes cannot qualify through unrelated tests", async t => {
  const { root, write } = fixture(t);
  write("tests/other.test.ts", "export const updated = true;");
  for (const file of ["package-lock.json", ".github/workflows/ci.yml", "lib/chat/price-policy.ts",
    "lib/chat/uncovered.ts", "lib/new-area/view.ts", "supabase/migrations/schema.sql"]) {
    write(file, "export {};");
    assert.equal((await selectImpact({ stage: "local" }, root)).full, true, file);
    rmSync(join(root, file));
  }
});
