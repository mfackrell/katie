import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { relative, resolve, sep } from "node:path";

// Fast controls are additive. They never qualify a release by themselves.
export const draftControls = [
  "tests/apps-api/security.test.ts",
  "tests/repo/repo-access.test.ts",
  "tests/katie-session-route-boundary.test.mjs",
  "tests/standalone-owner-cache-authorization.test.ts",
  "tests/standalone-accounting-api.test.ts",
  "tests/standalone-provider-boundary.test.ts",
  "tests/benchmark-native-request-admission.test.mjs",
  "tests/benchmark-715-paid-launch-guard.test.mjs",
  "tests/benchmark-paid-dollar-ceiling.test.mjs",
  "tests/lifecycle-authorization.test.mjs",
  "tests/lifecycle-partial-money.test.mjs",
  "tests/policy-engine.test.ts",
  "tests/vercel-main-release-fence.test.mjs",
  "tests/test-runner.test.mjs",
];

const isTest = path => /^(tests|packages)\/.*\.test\.(ts|mjs)$/.test(path);
const full = reason => ({ full: true, files: [], reason });

// Only ordinary modules in explicitly supported areas can take the short path.
// Routes, auto-discovered entry points, control planes, databases, fixtures,
// config, dependencies, CI itself and unfamiliar paths require full coverage.
function eligible(path) {
  if (isTest(path)) return true;
  return /^(lib\/(chat|router|documents|ui|research|video-timeline|uploads)|packages\/retrieval\/src)\/[\w/-]+\.ts$/.test(path)
    && !/account|admission|approval|audit|auth|billing|budget|cost|credential|economics|guard|ledger|limit|money|payment|permission|policy|pric|security|session|spend|token/i.test(path);
}

function buildGraph(ts, root, sources) {
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error("Unreadable tsconfig");
  const { options, errors } = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, root);
  if (errors.length || config.config.extends) throw new Error("Unsupported tsconfig");
  const cache = ts.createModuleResolutionCache(root, name => name, options);
  const consumers = new Map();
  const unknown = new Set();
  const loaders = new Set();
  for (const file of sources) {
    const path = resolve(root, file);
    const source = readFileSync(path, "utf8");
    const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
    if (ast.parseDiagnostics.length) unknown.add(file);
    function edge(dependency) {
      if (!consumers.has(dependency)) consumers.set(dependency, new Set());
      consumers.get(dependency).add(file);
    }
    function addImport(node) {
      if (!node || !ts.isStringLiteralLike(node)) {
        if (!file.startsWith("scripts/")) loaders.add(file);
        return unknown.add(file);
      }
      const spec = node.text;
      if (isBuiltin(spec)) return;
      const { resolvedModule } = ts.resolveModuleName(spec, path, options, ts.sys, cache);
      if (!resolvedModule) return unknown.add(file);
      if (resolvedModule.isExternalLibraryImport) return;
      const dependency = relative(root, resolvedModule.resolvedFileName).split(sep).join("/");
      if (dependency.endsWith(".json")) return; // Changes to data files always take the full path.
      if (!sources.has(dependency)) return unknown.add(file);
      edge(dependency);
      if (dependency.endsWith(".d.mts")) edge(dependency.replace(/\.d\.mts$/, ".mjs"));
    }
    function visit(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) && node.moduleSpecifier) {
        addImport(node.moduleSpecifier);
      } else if (ts.isExternalModuleReference(node)) {
        addImport(node.expression);
      } else if (ts.isImportTypeNode(node)) {
        addImport(node.argument.literal);
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const target = node.expression;
        if (target.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(target) && target.text === "require") {
          addImport(node.arguments?.[0]);
        } else if (ts.isIdentifier(target) && ["Function", "eval"].includes(target.text)
            || ts.isPropertyAccessExpression(target) && target.name.text === "glob") {
          unknown.add(file);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    // Many Katie regression harnesses read, transpile or inspect production
    // sources by filename rather than importing the module.
    for (const [reference] of source.matchAll(/\b(?:lib|apps?|components|packages|scripts|tests)\/[\w./\[\]-]+/g)) {
      for (const candidate of [reference, reference + ".ts", reference + ".tsx", reference + ".mjs"]) {
        if (sources.has(candidate)) edge(candidate);
      }
    }
  }
  for (const file of unknown) if (file.startsWith("tests/") || isTest(file)) loaders.add(file);
  return { consumers, unknown, loaders };
}

function closure(consumers, start) {
  const files = new Set(start);
  for (const file of files) {
    for (const parent of consumers.get(file) ?? []) files.add(parent);
  }
  return files;
}

export async function selectImpact({ base, stage }, root = process.cwd()) {
  if (!["draft", "local"].includes(stage)) return full("Full qualification stage");
  if (!(stage === "local" && base === undefined) && !/^[a-f0-9]{40}$/.test(base)) {
    return full("Missing or invalid diff base");
  }
  try {
    const git = (...args) => execFileSync("git", args, {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).split("\0").filter(Boolean);
    const untracked = git("ls-files", "-z", "--others", "--exclude-standard");
    const diff = git("diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", base ?? "HEAD", "--");
    const changes = new Set(untracked);
    for (let i = 0; i < diff.length; i += 2) {
      if (!["M", "A"].includes(diff[i])) return full("Deletion, rename or ambiguous change");
      changes.add(diff[i + 1]);
    }
    if (!changes.size) return full("No reliable change set");
    for (const file of changes) {
      if (!eligible(file) || !lstatSync(resolve(root, file)).isFile()) return full("Unclassified or sensitive path: " + file);
    }

    const sources = new Set([...git("ls-files", "-z"), ...untracked].filter(file => /\.(tsx?|mjs|mts|js|jsx)$/.test(file)));
    const { consumers, unknown, loaders } = buildGraph((await import("typescript")).default, root, sources);
    const selected = new Set(stage === "draft" ? draftControls : []);
    for (const file of changes) {
      const related = closure(consumers, [file]);
      const tests = [...related].filter(isTest);
      if (!tests.length || unknown.has(file) || [...related].some(name => !isTest(name) && unknown.has(name))) {
        return full("Missing test or unresolved dependency for " + file);
      }
      for (const test of tests) selected.add(test);
    }
    // Include ambiguous runtime and test loaders even without a static edge.
    // A tool/script on an affected path already requires full above.
    if ([...changes].some(file => !isTest(file))) {
      for (const file of closure(consumers, loaders)) if (isTest(file)) selected.add(file);
    }
    for (const file of selected) if (!sources.has(file)) return full("Missing control: " + file);
    return { full: false, files: [...selected].sort(), reason: "Transitive dependency selection (" + stage + ")" };
  } catch (error) {
    return full("Unable to prove affected set: " + error.message.split("\n")[0]);
  }
}
