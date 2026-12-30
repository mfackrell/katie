// The signed release handoff and the integration tree builder of the general
// project release workflow, exercised on temporary Git repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {
  RELEASE_HANDOFF_DOMAIN, RELEASE_HANDOFF_MAX_VALIDITY_MS, ReleaseRefusal, encodeReleaseHandoff, readReleaseHandoff, readReleaseState,
  releaseBranch, releasePathDenied, releasePrefixValid, releasePrefixesValid, releaseScopeContains, releaseTitle, verifyReleaseDispatch,
  writeReleaseState,
} from '../scripts/project-release-handoff.mjs';
import {
  assertReleaseChanges, buildReleaseIntegration, buildStep, checkReleaseIntegration, checkStep, pushStep, releaseCommitMessage,
} from '../scripts/project-release-integrate.mjs';
import {encodeDeveloperHandoff} from '../scripts/benchmark/developer-dispatch-contract.mjs';

const KEY = randomBytes(32).toString('hex');
const hex = n => randomBytes(n).toString('hex');
const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[\s:]*(?:#\d+|gh-\d+|https?:\/\/|[\w.-]+\/[\w.-]+#\d+)/i;

function payload(extra = {}) {
  return {releaseId: randomUUID(), attempt: 1, nonce: hex(16), phase: 'integrate', projectId: randomUUID(), taskId: randomUUID(),
    issueNumber: 41, repository: 'acme/widgets', verifiedSha: hex(20), developmentRunId: 9001,
    scopePrefixes: ['app/feature/', 'lib/feature/'], title: 'Feature release', expiresAt: Date.now() + 600000, ...extra};
}

test('release handoff: authenticated before it is read, strict, short-lived and domain-separated', () => {
  const now = Date.now(), p = payload({expiresAt: now + 600000});
  const token = encodeReleaseHandoff(p, KEY, now);
  const read = readReleaseHandoff(token, KEY, now);
  assert.deepEqual({...read, scopePrefixes: [...read.scopePrefixes]}, {version: 1, kind: 'project-release', ...p});
  assert.ok(Object.isFrozen(read));

  const [content, signed] = token.split('.');
  const forged = Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(content, 'base64url')), scopePrefixes: ['lib/']})).toString('base64url');
  assert.throws(() => readReleaseHandoff(forged + '.' + signed, KEY, now), /PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED/);
  assert.throws(() => readReleaseHandoff(token, randomBytes(32).toString('hex'), now), /PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED/);
  assert.throws(() => readReleaseHandoff('', KEY, now), /PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED/);
  assert.throws(() => readReleaseHandoff(token, 'short', now), /PROJECT_RELEASE_HANDOFF_KEY_UNAVAILABLE/);

  // The same secret under another domain (or no domain, as the native handoff signs) is not a release handoff.
  const undomained = createHmac('sha256', KEY).update(content).digest('base64url');
  assert.throws(() => readReleaseHandoff(content + '.' + undomained, KEY, now), /PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED/);
  assert.equal(createHmac('sha256', KEY).update(RELEASE_HANDOFF_DOMAIN + '\0' + content).digest('base64url'), signed);
  const native = encodeDeveloperHandoff({taskId: randomUUID(), accountId: randomUUID(), approvalId: randomUUID(), projectId: randomUUID(),
    scopeHash: hex(32), contractHash: hex(32), baselineSha: hex(20), releaseSha: hex(20), expiresAt: now + 60000}, KEY);
  const nativeToken = /katie-native-developer:([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(native)[1];
  assert.throws(() => readReleaseHandoff(nativeToken, KEY, now), /PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED/);

  // Expiry is reported as such only for an authentic handoff, with the identity the server needs to dispatch again.
  assert.throws(() => readReleaseHandoff(token, KEY, now + 600001),
    error => error.message === 'PROJECT_RELEASE_HANDOFF_EXPIRED' && error.handoff.nonce === p.nonce && error.handoff.releaseId === p.releaseId);
  assert.throws(() => encodeReleaseHandoff(payload({expiresAt: now + RELEASE_HANDOFF_MAX_VALIDITY_MS + 1}), KEY, now), /PROJECT_RELEASE_HANDOFF_INVALID/);
  assert.throws(() => encodeReleaseHandoff(payload({expiresAt: now}), KEY, now), /PROJECT_RELEASE_HANDOFF_INVALID/);
  assert.throws(() => readReleaseHandoff(token, KEY, now - RELEASE_HANDOFF_MAX_VALIDITY_MS), /PROJECT_RELEASE_HANDOFF_INVALID/);

  for (const bad of [{extra: true}, {attempt: 0}, {attempt: 11}, {nonce: 'x'}, {phase: 'deploy'}, {issueNumber: 0}, {developmentRunId: '9'},
    {repository: 'acme'}, {verifiedSha: 'abc'}, {scopePrefixes: []}, {scopePrefixes: ['scripts/x/']}, {scopePrefixes: ['app/a/', 'app/a/']},
    {scopePrefixes: ['.github/workflows/']}, {title: 'Fixes #12'}, {title: ''}, {projectId: 'p'}, {expectedHead: hex(20)}])
    assert.throws(() => encodeReleaseHandoff(payload(bad), KEY, now), /PROJECT_RELEASE_HANDOFF_INVALID/, JSON.stringify(bad));

  // The merge phase binds the exact head, base and pull request; the integrate phase cannot carry them.
  const head = hex(20), base = hex(20);
  const merge = readReleaseHandoff(encodeReleaseHandoff(payload({phase: 'merge', expectedHead: head, expectedBase: base, prNumber: 7}), KEY, now), KEY, now);
  assert.deepEqual([merge.expectedHead, merge.expectedBase, merge.prNumber], [head, base, 7]);
  for (const bad of [{expectedHead: undefined}, {expectedBase: head}, {prNumber: 0}, {expectedHead: 'zz'}]) {
    const p = payload({phase: 'merge', expectedHead: head, expectedBase: base, prNumber: 7, ...bad});
    for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
    assert.throws(() => encodeReleaseHandoff(p, KEY, now), /PROJECT_RELEASE_HANDOFF_INVALID/, JSON.stringify(bad));
  }
  const sameAsVerified = payload({phase: 'merge', expectedBase: base, prNumber: 7});
  assert.throws(() => encodeReleaseHandoff({...sameAsVerified, expectedHead: sameAsVerified.verifiedSha}, KEY, now), /PROJECT_RELEASE_HANDOFF_INVALID/);
});

test('release dispatch verification binds ticket, phase, repository and the default branch', () => {
  const now = Date.now(), p = payload();
  const env = extra => ({KATIE_NATIVE_HANDOFF_HMAC_KEY: KEY, PROJECT_RELEASE_HANDOFF: encodeReleaseHandoff(p, KEY, now), PROJECT_RELEASE_PHASE: 'integrate',
    PROJECT_RELEASE_TICKET: p.nonce, GITHUB_REPOSITORY: 'acme/widgets', PROJECT_RELEASE_DEFAULT_BRANCH: 'trunk', GITHUB_REF: 'refs/heads/trunk', ...extra});
  assert.equal(verifyReleaseDispatch(env(), now).releaseId, p.releaseId);
  const refused = (extra, reason, at = now) => assert.throws(() => verifyReleaseDispatch(env(extra), at),
    error => error instanceof ReleaseRefusal && error.reason === reason, reason);
  refused({PROJECT_RELEASE_TICKET: hex(16)}, 'ticket_mismatch');
  refused({PROJECT_RELEASE_PHASE: 'merge'}, 'phase_mismatch');
  refused({PROJECT_RELEASE_PHASE: 'deploy'}, 'phase_invalid');
  refused({GITHUB_REPOSITORY: 'acme/other'}, 'repository_mismatch');
  refused({GITHUB_REF: 'refs/heads/feature'}, 'not_default_branch');
  refused({PROJECT_RELEASE_DEFAULT_BRANCH: ''}, 'not_default_branch');
  refused({KATIE_NATIVE_HANDOFF_HMAC_KEY: ''}, 'handoff_key_unavailable');
  refused({PROJECT_RELEASE_HANDOFF: 'AAAA.' + 'A'.repeat(43)}, 'handoff_unauthenticated');
  refused({}, 'handoff_expired', now + 600001);
  assert.throws(() => verifyReleaseDispatch(env(), now + 600001), error => error.extra.nonce === p.nonce && error.extra.releaseId === p.releaseId);
});

test('branch, scope and protected-path rules are the rules of the database and of the development scope check', () => {
  const project = '6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b', verified = 'a'.repeat(12) + 'b'.repeat(28);
  assert.equal(releaseBranch(project, verified, 1), 'release/6f1e2d3c-aaaaaaaaaaaa');
  assert.equal(releaseBranch(project, verified, 3), 'release/6f1e2d3c-aaaaaaaaaaaa-r3');
  assert.match(releaseBranch(project, verified, 10), /^release\/[a-f0-9]{8}-[a-f0-9]{12}(-r[0-9]{1,2})?$/);
  assert.throws(() => releaseBranch('x', verified, 1), /PROJECT_RELEASE_BRANCH_INVALID/);
  for (const ok of ['app/feature/', 'lib/feature/util.ts', 'app/shop/[id]/', 'tests/feature/', 'docs/feature.md', 'public/feature/', 'components/x/', 'apps/web/'])
    assert.equal(releasePrefixValid(ok), true, ok);
  for (const bad of ['', 'app', 'app/', 'scripts/x/', 'supabase/migrations/', '.github/workflows/', 'app/../lib/', 'app/./x/', 'lib/x/.env',
    'lib/node_modules/x/', 'app/.git/', 'app/.github/x/', '/app/x/', 'app/x y/', 'config/x/', 'package.json', 'a'.repeat(201)])
    assert.equal(releasePrefixValid(bad), false, bad);
  assert.equal(releasePrefixesValid(Array.from({length: 13}, (_, i) => 'app/p' + i + '/')), false);
  assert.equal(releaseScopeContains('app/feature/page.tsx', ['app/feature/']), true);
  assert.equal(releaseScopeContains('app/feature', ['app/feature/']), false);
  assert.equal(releaseScopeContains('app/featured/page.tsx', ['app/feature/']), false);
  assert.equal(releaseScopeContains('docs/feature.md', ['docs/feature.md']), true);
  assert.equal(releaseScopeContains('docs/feature.md.bak', ['docs/feature.md']), false);
  for (const denied of ['.github/workflows/ci.yml', 'scripts/tool.mjs', 'supabase/migrations/1_x.sql', 'package.json', 'vercel.json', 'next.config.mjs',
    'config/policy.json', 'README.md', 'app', 'app/feature/package.json', 'app/feature/package-lock.json', 'lib/feature/.env.local',
    'app/feature/node_modules/x.js', 'app/feature/.github/x.yml', 'app/feature/next.config.js', 'app/feature/vercel.json', 'app/feature/.npmrc',
    'app//x', 'app/../x', '/app/x', 'app\\x'])
    assert.notEqual(releasePathDenied(denied), null, denied);
  for (const allowed of ['app/feature/page.tsx', 'lib/data/supabase/client.ts', 'lib/feature/migrations/notes.ts', 'tests/feature/a.test.mjs', 'app/shop/[id]/page.tsx'])
    assert.equal(releasePathDenied(allowed), null, allowed);
});

test('project text cannot close an issue, mention anyone or inject markup', () => {
  const hostile = 'Fixes #12 closes acme/widgets#3 @owner resolves https://github.com/acme/widgets/issues/5 fixed GH-7 <b>`x`</b>\n# Heading';
  const title = releaseTitle(hostile);
  assert.match(title, /^[A-Za-z0-9][A-Za-z0-9 .,:;()_'&+-]{0,119}$/);
  assert.doesNotMatch(title, /[#@<>`\n\/]|gh-\d/i);
  assert.throws(() => encodeReleaseHandoff(payload({title: 'see https://example.invalid/issues/5'}), KEY), /PROJECT_RELEASE_HANDOFF_INVALID/);
  assert.throws(() => encodeReleaseHandoff(payload({title: 'Fixed GH-7'}), KEY), /PROJECT_RELEASE_HANDOFF_INVALID/);
  assert.equal(readReleaseHandoff(encodeReleaseHandoff(payload({title}), KEY), KEY).title, title);
  assert.equal(releaseTitle('   '), 'project');
  assert.equal(releaseTitle('Tic-tac-toe (v2): play & win'), 'Tic-tac-toe (v2): play & win');
  assert.ok(releaseTitle('x'.repeat(500)).length <= 120);
  const message = releaseCommitMessage({title, verifiedSha: hex(20), baseSha: hex(20), defaultBranch: 'main', prefixes: ['app/feature/'],
    projectId: randomUUID(), issueNumber: 41});
  assert.doesNotMatch(message, closing);
  assert.doesNotMatch(message, /@/);
  assert.match(message, /Originating issue: #41/);
});

// --- temporary repositories -------------------------------------------------
const gitEnv = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid'};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'commit.gpgsign=false', ...args],
  {cwd, encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe']}).trim();
function write(root, files) {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) { rmSync(join(root, path), {force: true}); continue; }
    mkdirSync(dirname(join(root, path)), {recursive: true});
    writeFileSync(join(root, path), content);
  }
}
function commit(root, message, files) {
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}
const lines = (first, last) => [first, '2', '3', '4', last, ''].join('\n');
// A frozen baseline, a verified head on a run branch, and a default branch that moved on meanwhile.
function fixture(verifiedFiles = {}, movedFiles = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-tree-'));
  const repo = join(root, 'source');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'trunk');
  const baseline = commit(repo, 'baseline', {
    'README.md': 'baseline\n', 'package.json': '{"name":"fixture"}\n', '.github/workflows/ci.yml': 'name: ci\n', 'scripts/tool.mjs': 'export {};\n',
    'supabase/migrations/1_init.sql': 'select 1;\n', 'app/other/page.tsx': 'other\n', 'app/feature/old.tsx': 'old\n',
    'app/feature/keep.tsx': lines('keep', 'end'), 'lib/feature/util.ts': 'util v1\n', 'docs/feature.md': 'doc v1\n',
  });
  git(repo, 'checkout', '-q', '-b', 'run/verified');
  const verified = commit(repo, 'verified head', {
    'app/feature/old.tsx': null, 'app/feature/page.tsx': 'page\n', 'app/feature/keep.tsx': lines('keep', 'end (project)'),
    'app/feature/[id]/page.tsx': 'dynamic\n', 'lib/feature/util.ts': 'util v2 (project)\n', 'tests/feature/a.test.mjs': 'test\n',
    'docs/feature.md': 'doc v2 (project)\n', ...verifiedFiles,
  });
  git(repo, 'checkout', '-q', 'trunk');
  const base = commit(repo, 'default branch moved', {
    'README.md': 'moved\n', 'scripts/new-tool.mjs': 'export {};\n', 'supabase/migrations/2_more.sql': 'select 2;\n',
    'app/other/new.tsx': 'new\n', 'app/feature/extra.tsx': 'added on the default branch under the prefix\n',
    'app/feature/keep.tsx': lines('keep (default branch)', 'end'),
    ...movedFiles,
  });
  return {root, repo, baseline, verified, base, done: () => rmSync(root, {recursive: true, force: true})};
}
const prefixes = ['app/feature/', 'lib/feature/', 'tests/feature/', 'docs/feature.md'];
const refusedAs = reason => error => error instanceof ReleaseRefusal && error.reason === reason;

test('integration commit: the current default-branch tree with the approved change merged into it', () => {
  const f = fixture();
  try {
    const built = buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'});
    assert.match(built.integrationSha, /^[a-f0-9]{40}$/);
    assert.equal(git(f.repo, 'rev-list', '--parents', '-n', '1', built.integrationSha), built.integrationSha + ' ' + f.base);
    // Nothing outside the approved scope changed relative to the current default branch.
    const changed = git(f.repo, 'diff', '--name-only', '--no-renames', f.base, built.integrationSha).split('\n').sort();
    assert.deepEqual(changed, ['app/feature/[id]/page.tsx', 'app/feature/keep.tsx', 'app/feature/old.tsx',
      'app/feature/page.tsx', 'docs/feature.md', 'lib/feature/util.ts', 'tests/feature/a.test.mjs']);
    assert.deepEqual([...built.changed].sort(), changed);
    assert.ok(changed.every(path => releaseScopeContains(path, prefixes)));
    // What only the project changed is the same Git object as at the verified head.
    for (const path of ['app/feature/page.tsx', 'app/feature/[id]/page.tsx', 'lib/feature', 'tests/feature', 'docs/feature.md'])
      assert.equal(git(f.repo, 'rev-parse', built.integrationSha + ':' + path), git(f.repo, 'rev-parse', f.verified + ':' + path), path);
    const tree = git(f.repo, 'ls-tree', '-r', '--name-only', built.integrationSha).split('\n');
    assert.ok(!tree.includes('app/feature/old.tsx'), 'deleted by the project');
    // What the default branch gained under a prefix since the baseline stays, and a file that both changed holds both changes.
    assert.equal(git(f.repo, 'show', built.integrationSha + ':app/feature/extra.tsx'), 'added on the default branch under the prefix');
    assert.equal(git(f.repo, 'show', built.integrationSha + ':app/feature/keep.tsx'), lines('keep (default branch)', 'end (project)').trim());
    // Everything else is the CURRENT default branch, not the frozen baseline.
    for (const path of ['README.md', 'scripts/new-tool.mjs', 'supabase/migrations/2_more.sql', 'app/other/new.tsx', 'package.json', '.github/workflows/ci.yml'])
      assert.equal(git(f.repo, 'rev-parse', built.integrationSha + ':' + path), git(f.repo, 'rev-parse', f.base + ':' + path), path);
    assert.equal(git(f.repo, 'show', built.integrationSha + ':README.md'), 'moved');
    // The same assertion holds when the finished commit is checked again before the merge.
    const checked = checkReleaseIntegration({repo: f.repo, baseSha: f.base, integrationSha: built.integrationSha, verifiedSha: f.verified, prefixes});
    assert.deepEqual([...checked.changed].sort(), changed);
    assert.equal(git(f.repo, 'status', '--porcelain'), '', 'no working tree or index was touched');
  } finally { f.done(); }
});

test('integration commit: an already integrated scope and a project without a change yield an empty change set', () => {
  const f = fixture();
  try {
    const first = buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'});
    const again = buildReleaseIntegration({repo: f.repo, baseSha: first.integrationSha, verifiedSha: f.verified, prefixes, message: 'Release fixture'});
    assert.deepEqual(again.changed, []);
    assert.equal(again.tree, first.tree);
    // A verified head that is the baseline changed nothing: nothing of the default branch is taken back.
    const only = buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.baseline, prefixes: ['tests/feature/', 'app/feature/'], message: 'Release fixture'});
    assert.deepEqual(only.changed, []);
    assert.equal(only.tree, git(f.repo, 'rev-parse', f.base + '^{tree}'));
  } finally { f.done(); }
});

test('a repair of a released project brings only what changed since that release, whatever the default branch did to it meanwhile', () => {
  const f = fixture();
  try {
    const message = verifiedSha => releaseCommitMessage({title: 'fixture', verifiedSha, baseSha: f.base, defaultBranch: 'trunk', prefixes,
      projectId: '00000000-0000-4000-8000-000000000001', issueNumber: 1});
    const first = buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: message(f.verified)});
    git(f.repo, 'reset', '-q', '--hard', first.integrationSha);
    // The default branch then changes a file the release delivered; the project repairs another part of what it delivered.
    const later = commit(f.repo, 'later work', {'lib/feature/util.ts': 'util v3 (default branch)\n', 'README.md': 'later\n'});
    git(f.repo, 'checkout', '-q', 'run/verified');
    const repaired = commit(f.repo, 'repair', {'app/feature/page.tsx': 'page (repaired)\n', 'app/feature/keep.tsx': lines('keep', 'end (repaired)')});
    git(f.repo, 'checkout', '-q', 'trunk');
    const built = buildReleaseIntegration({repo: f.repo, baseSha: later, verifiedSha: repaired, prefixes, message: message(repaired)});
    assert.deepEqual([...built.changed].sort(), ['app/feature/keep.tsx', 'app/feature/page.tsx']);
    assert.equal(git(f.repo, 'show', built.integrationSha + ':lib/feature/util.ts'), 'util v3 (default branch)');
    assert.equal(git(f.repo, 'show', built.integrationSha + ':app/feature/keep.tsx'), lines('keep (default branch)', 'end (repaired)').trim());
    assert.deepEqual([...checkReleaseIntegration({repo: f.repo, baseSha: later, integrationSha: built.integrationSha, verifiedSha: repaired, prefixes}).changed].sort(),
      ['app/feature/keep.tsx', 'app/feature/page.tsx']);
    // A second repair starts at the newest release, and a real clash with later work is still refused.
    git(f.repo, 'reset', '-q', '--hard', built.integrationSha);
    const newest = commit(f.repo, 'more work', {'app/feature/page.tsx': 'page (default branch)\n'});
    git(f.repo, 'checkout', '-q', 'run/verified');
    const second = commit(f.repo, 'second repair', {'docs/feature.md': 'doc v3 (project)\n'});
    assert.deepEqual(buildReleaseIntegration({repo: f.repo, baseSha: newest, verifiedSha: second, prefixes, message: message(second)}).changed, ['docs/feature.md']);
    const clash = commit(f.repo, 'clash', {'app/feature/page.tsx': 'page (project again)\n'});
    assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: newest, verifiedSha: clash, prefixes, message: message(clash)}),
      error => refusedAs('integration_conflict')(error) && error.message.endsWith(': app/feature/page.tsx'));
    // A release of another line of work says nothing about this one.
    git(f.repo, 'checkout', '-q', '-b', 'run/other', f.baseline);
    const other = commit(f.repo, 'other project', {'tests/feature/b.test.mjs': 'other\n'});
    assert.deepEqual(buildReleaseIntegration({repo: f.repo, baseSha: newest, verifiedSha: other, prefixes, message: message(other)}).changed, ['tests/feature/b.test.mjs']);
  } finally { f.done(); }
});

test('integration commit is refused, and names the files, when both sides changed the same lines', () => {
  for (const [moved, path] of [[{'lib/feature/util.ts': 'util v1 (default branch)\n'}, 'lib/feature/util.ts'],
    [{'app/feature/old.tsx': 'old (default branch)\n'}, 'app/feature/old.tsx']]) {
    const f = fixture({}, moved);
    try {
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'}),
        error => refusedAs('integration_conflict')(error) && error.message.endsWith(': ' + path), path);
    } finally { f.done(); }
  }
  // A verified head that shares no history with the default branch has no baseline to merge from.
  const f = fixture();
  try {
    git(f.repo, 'checkout', '-q', '--orphan', 'unrelated');
    const unrelated = commit(f.repo, 'unrelated', {'app/feature/page.tsx': 'page\n'});
    assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: unrelated, prefixes, message: 'Release fixture'}),
      refusedAs('integration_baseline_unavailable'));
  } finally { f.done(); }
});

test('integration commit is refused when anything outside the approved scope, or anything protected, would change', () => {
  // Protected configuration inside an approved prefix.
  for (const [path, content] of [['app/feature/package.json', '{}\n'], ['lib/feature/.env.local', 'A=1\n'], ['app/feature/next.config.js', 'x\n'],
    ['app/feature/.github/x.yml', 'x\n'], ['app/feature/node_modules/x/index.js', 'x\n']]) {
    const f = fixture({[path]: content});
    try {
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'}),
        refusedAs('scope_violation'), path);
    } finally { f.done(); }
  }
  // A symlink inside an approved prefix.
  {
    const f = fixture();
    try {
      git(f.repo, 'checkout', '-q', 'run/verified');
      symlinkSync('../../README.md', join(f.repo, 'app/feature/link'));
      const verified = commit(f.repo, 'symlink', {});
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: verified, prefixes, message: 'Release fixture'}),
        error => refusedAs('scope_violation')(error) && /Symlinks/.test(error.message));
    } finally { f.done(); }
  }
  // The default branch has a FILE where the approved directory prefix has to be created: there is nothing to merge into.
  {
    const f = fixture({}, {'tests/feature': 'a file, not a directory\n'});
    try {
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'}),
        refusedAs('integration_conflict'));
    } finally { f.done(); }
  }
  // The verified head has a file where the approved scope names a directory (and the reverse).
  {
    const f = fixture();
    try {
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes: ['docs/feature.md/'], message: 'Release fixture'}),
        refusedAs('scope_violation'));
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes: ['app/feature'], message: 'Release fixture'}),
        refusedAs('scope_violation'));
      assert.throws(() => buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes: ['scripts/'], message: 'Release fixture'}),
        refusedAs('scope_invalid'));
    } finally { f.done(); }
  }
  // The change assertion itself: any outside path, workflow, script, migration or configuration path refuses.
  for (const path of ['README.md', '.github/workflows/ci.yml', 'scripts/tool.mjs', 'supabase/migrations/3_x.sql', 'package.json', 'vercel.json',
    'app/other/page.tsx', 'app/feature'])
    assert.throws(() => assertReleaseChanges([{path, oldMode: '100644', newMode: '100644', status: 'M'}], prefixes), refusedAs('scope_violation'), path);
  assert.throws(() => assertReleaseChanges([{path: 'app/feature/sub', oldMode: '000000', newMode: '160000', status: 'A'}], prefixes), refusedAs('scope_violation'));
  assert.deepEqual(assertReleaseChanges([{path: 'app/feature/page.tsx', oldMode: '000000', newMode: '100644', status: 'A'}], prefixes), ['app/feature/page.tsx']);
});

test('an existing integration commit is refused when it is not exactly the asserted integration', () => {
  const f = fixture();
  try {
    const built = buildReleaseIntegration({repo: f.repo, baseSha: f.base, verifiedSha: f.verified, prefixes, message: 'Release fixture'});
    // A commit on the release branch that also touches a path outside the scope.
    git(f.repo, 'checkout', '-q', '--detach', built.integrationSha);
    const outside = commit(f.repo, 'tampered', {'README.md': 'tampered\n'});
    assert.throws(() => checkReleaseIntegration({repo: f.repo, baseSha: f.base, integrationSha: outside, verifiedSha: f.verified, prefixes}),
      refusedAs('integration_mismatch'), 'two commits above the base');
    git(f.repo, 'checkout', '-q', '--detach', f.base);
    const direct = commit(f.repo, 'outside change', {'README.md': 'tampered\n', 'app/feature/page.tsx': 'page\n'});
    assert.throws(() => checkReleaseIntegration({repo: f.repo, baseSha: f.base, integrationSha: direct, verifiedSha: f.verified, prefixes}),
      refusedAs('scope_violation'));
    // The project's own copy instead of the merge: it takes back what the default branch gained.
    git(f.repo, 'checkout', '-q', '--detach', built.integrationSha);
    git(f.repo, 'reset', '-q', '--soft', f.base);
    const clobbered = commit(f.repo, 'whole files of the verified head', {'app/feature/keep.tsx': lines('keep', 'end (project)')});
    assert.throws(() => checkReleaseIntegration({repo: f.repo, baseSha: f.base, integrationSha: clobbered, verifiedSha: f.verified, prefixes}),
      refusedAs('integration_mismatch'));
    // Inside the scope but not the verified content.
    git(f.repo, 'checkout', '-q', '--detach', f.base);
    const different = commit(f.repo, 'not the verified content', {'app/feature/page.tsx': 'something else\n'});
    assert.throws(() => checkReleaseIntegration({repo: f.repo, baseSha: f.base, integrationSha: different, verifiedSha: f.verified, prefixes}),
      refusedAs('integration_mismatch'));
    // Built on another base than the one that is expected.
    assert.throws(() => checkReleaseIntegration({repo: f.repo, baseSha: f.baseline, integrationSha: built.integrationSha, verifiedSha: f.verified, prefixes}),
      refusedAs('integration_mismatch'));
  } finally { f.done(); }
});

test('workflow steps: build from the current default branch, publish once, re-assert the exact commit before the merge', () => {
  const f = fixture();
  const state = mkdtempSync(join(tmpdir(), 'release-state-'));
  try {
    const origin = join(f.root, 'origin.git');
    git(f.root, 'clone', '-q', '--bare', 'file://' + f.repo, origin);
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const checkout = name => { const dir = join(f.root, name); git(f.root, 'clone', '-q', '--depth=1', '--branch', 'trunk', 'file://' + origin, dir); return dir; };
    const projectId = randomUUID();
    const handoff = payload({projectId, verifiedSha: f.verified, scopePrefixes: prefixes, title: 'Fixture feature'});
    const env = {...gitEnv, PROJECT_RELEASE_STATE: state, PROJECT_RELEASE_DEFAULT_BRANCH: 'trunk'};
    const saved = {...process.env};
    Object.assign(process.env, {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always'});
    try {
      // No verified handoff in the job: nothing is built.
      assert.throws(() => buildStep(env, checkout('unverified')), refusedAs('handoff_unverified'));
      writeReleaseState('handoff', {version: 1, kind: 'project-release', ...handoff}, env);
      const work = checkout('integrate');
      const built = buildStep(env, work);
      assert.equal(built.baseSha, f.base);
      assert.equal(built.integrationBranch, releaseBranch(projectId, f.verified, 1));
      assert.equal(built.changedPaths, 7);
      const pushed = pushStep(env, work);
      assert.equal(pushed.pushed, true);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/' + built.integrationBranch), built.integrationSha);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/trunk'), f.base, 'the default branch is not written by the integrate phase');
      assert.doesNotMatch(git(origin, 'log', '-1', '--format=%B', built.integrationSha), closing);

      // A second dispatch of the same attempt finds its own equivalent commit and reuses it; the branch is never overwritten.
      process.env.GIT_COMMITTER_DATE = '2001-01-01T00:00:00Z';
      const second = checkout('again');
      const rebuilt = buildStep(env, second);
      assert.notEqual(rebuilt.integrationSha, built.integrationSha);
      const reused = pushStep(env, second);
      assert.equal(reused.reused, true);
      assert.equal(reused.integrationSha, built.integrationSha);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/' + built.integrationBranch), built.integrationSha);

      // The default branch moves: the old branch content is now a conflict for this attempt, never a silent overwrite.
      const mover = checkout('mover');
      git(mover, 'checkout', '-q', '-B', 'trunk');
      commit(mover, 'someone else merged', {'README.md': 'moved again\n'});
      git(mover, 'push', '-q', 'origin', 'HEAD:refs/heads/trunk');
      const third = checkout('moved');
      const later = buildStep(env, third);
      assert.notEqual(later.baseSha, f.base);
      assert.throws(() => pushStep(env, third), refusedAs('integration_branch_conflict'));
      assert.equal(git(origin, 'rev-parse', 'refs/heads/' + built.integrationBranch), built.integrationSha);

      // Merge phase: a fresh shallow checkout fetches the exact expected head and re-asserts it against the expected base.
      const mergeState = mkdtempSync(join(tmpdir(), 'release-state-'));
      const mergeEnv = {...env, PROJECT_RELEASE_STATE: mergeState};
      try {
        writeReleaseState('handoff', {version: 1, kind: 'project-release', ...handoff, phase: 'merge', expectedHead: built.integrationSha,
          expectedBase: f.base, prNumber: 7}, mergeEnv);
        const checked = checkStep(mergeEnv, checkout('merge'));
        assert.equal(checked.integrationSha, built.integrationSha);
        assert.equal(readReleaseState('checked', mergeEnv).baseSha, f.base);
        // The same head against a base that is not its parent is refused.
        writeReleaseState('handoff', {version: 1, kind: 'project-release', ...handoff, phase: 'merge', expectedHead: built.integrationSha,
          expectedBase: later.baseSha, prNumber: 7}, mergeEnv);
        assert.throws(() => checkStep(mergeEnv, checkout('merge-moved')), refusedAs('integration_mismatch'));
      } finally { rmSync(mergeState, {recursive: true, force: true}); }
    } finally {
      for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_COMMITTER_DATE'])
        if (name in saved) process.env[name] = saved[name]; else delete process.env[name];
    }
  } finally { rmSync(state, {recursive: true, force: true}); f.done(); }
});
