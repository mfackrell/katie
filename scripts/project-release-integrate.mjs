#!/usr/bin/env node
// Integration tree builder of the general project release workflow.
//
// A verified project head lives on a run branch that was cut from a frozen
// baseline; the default branch has usually moved since. The integration commit
// is the CURRENT default-branch tree with the project's change to the approved
// scope merged into it: what the project did to an approved prefix between the
// baseline (or its latest released head) and the verified head, and nothing else. A file that both sides
// changed is merged line by line; what the default branch gained since the
// baseline is never replaced by the project's older copy, and a change that
// cannot be merged refuses the release. The result is asserted, not assumed:
// - every changed path lies inside an approved prefix;
// - no changed path is protected configuration, a workflow, a script or a
//   migration, and none is a symlink or a submodule;
// - the tree is exactly the merge, made again when the commit is checked;
// - the commit has exactly one parent, the default-branch commit it started from.
// Everything is done with plumbing (ls-tree / mktree / merge-tree /
// commit-tree): no working tree, no index, no pathspec interpretation.
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  ReleaseRefusal, readReleaseState, releaseBranch, releasePathDenied, releasePrefixesValid, releaseScopeContains,
  requireReleaseHandoff, runReleaseStep, writeReleaseState,
} from './project-release-handoff.mjs';

const sha = /^[a-f0-9]{40}$/;
const IDENTITY = Object.freeze({
  GIT_AUTHOR_NAME: 'github-actions[bot]', GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]', GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
});

function runner(repo) {
  return (args, input) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd: repo, encoding: 'utf8', input, timeout: 120000, maxBuffer: 256 * 1024 * 1024,
    env: {...process.env, ...IDENTITY, GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0'},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// Entries of one tree object: name -> {mode, type, sha}.
function entries(git, tree) {
  const map = new Map();
  if (!tree) return map;
  for (const record of git(['ls-tree', '-z', tree]).split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, type, id] = record.slice(0, tab).split(' ');
    map.set(record.slice(tab + 1), {mode, type, sha: id});
  }
  return map;
}
function writeTree(git, map) {
  const input = [...map].map(([name, entry]) => entry.mode + ' ' + entry.type + ' ' + entry.sha + '\t' + name + '\0').join('');
  return git(['mktree', '-z'], input).trim();
}
// The entry at a path below a tree, or null.
function entryAt(git, tree, segments) {
  let current = {mode: '040000', type: 'tree', sha: tree};
  for (const segment of segments) {
    if (!current || current.type !== 'tree') return null;
    current = entries(git, current.sha).get(segment) ?? null;
  }
  return current;
}
// A copy of `tree` in which the approved prefix at `segments` holds `entry`
// (or nothing). An existing entry of the other kind (a file where the prefix
// names a directory, or the reverse) is not part of the prefix: it stays
// unless the verified content has to take its place, and then the change
// assertion refuses the paths that would disappear.
// Returns the new tree id, or null when the tree became empty.
function replaceAt(git, tree, segments, entry, prefix, kind) {
  const map = entries(git, tree);
  const [name, ...rest] = segments;
  if (!rest.length) {
    if (entry) map.set(name, entry);
    else if (map.get(name)?.type === kind) map.delete(name);
  } else {
    const child = map.get(name);
    if (child && child.type !== 'tree') {
      if (!entry) return tree;
      throw new ReleaseRefusal('scope_violation', 'The default branch has a file where the approved prefix ' + prefix + ' needs a directory: ' + name);
    }
    const next = replaceAt(git, child?.sha ?? null, rest, entry, prefix, kind);
    if (next) map.set(name, {mode: '040000', type: 'tree', sha: next}); else map.delete(name);
  }
  return map.size ? writeTree(git, map) : null;
}

// Changed paths between two trees, with the mode each path ends with.
export function releaseChanges(repo, from, to) {
  const git = runner(repo);
  const fields = git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-ext-diff', '--full-index', from, to]).split('\0');
  const changes = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const meta = fields[index].replace(/^:/, '').split(' ');
    changes.push({path: fields[index + 1], oldMode: meta[0], newMode: meta[1], status: meta[4]});
  }
  return changes;
}

// The assertion that makes an integration commit acceptable. It is applied when
// the commit is built and again, on the exact commit, before it is merged.
export function assertReleaseChanges(changes, prefixes) {
  if (!releasePrefixesValid(prefixes)) throw new ReleaseRefusal('scope_invalid', 'Approved scope prefixes are malformed.');
  for (const change of changes) {
    if (!releaseScopeContains(change.path, prefixes))
      throw new ReleaseRefusal('scope_violation', 'A path outside the approved scope would change: ' + change.path);
    const denied = releasePathDenied(change.path);
    if (denied) throw new ReleaseRefusal('scope_violation', 'A protected path would change (' + denied + '): ' + change.path);
    if (change.newMode === '120000' || change.newMode === '160000')
      throw new ReleaseRefusal('scope_violation', 'Symlinks and submodules cannot be released: ' + change.path);
  }
  return changes.map(change => change.path);
}

function commitFacts(git, commit) {
  const raw = git(['cat-file', 'commit', commit]);
  const header = raw.slice(0, raw.indexOf('\n\n'));
  return {tree: /^tree ([a-f0-9]{40})$/m.exec(header)?.[1] ?? null, parents: [...header.matchAll(/^parent ([a-f0-9]{40})$/gm)].map(match => match[1])};
}

// Where the project's change begins: at the newest verified head of its own line that a release already brought into the
// default branch, or else where its line left the default branch. A repair of a released project continues its line; what
// an earlier release delivered is in the default branch already, and the default branch may have changed it since.
function projectBaseline(git, baseSha, verifiedSha) {
  let baseline;
  try { baseline = git(['merge-base', baseSha, verifiedSha]).trim(); }
  catch { throw new ReleaseRefusal('integration_baseline_unavailable', 'The verified head and the default branch have no common commit.'); }
  const line = new Set(git(['rev-list', verifiedSha, '^' + baseline]).split('\n').filter(Boolean));
  const released = git(['log', '--first-parent', '--format=%B', baseline + '..' + baseSha])
    .matchAll(/^Integrates the verified project head ([a-f0-9]{40}) into /gm);
  for (const [, head] of released) if (line.has(head)) return head;
  return baseline;
}

// The default-branch tree at `baseSha` with the project's change to the approved prefixes merged into it.
function mergedTree(git, baseSha, verifiedSha, prefixes) {
  const base = commitFacts(git, baseSha), verified = commitFacts(git, verifiedSha);
  if (!base.tree || !verified.tree) throw new ReleaseRefusal('integration_invalid', 'Commit objects unavailable.');
  const baseline = projectBaseline(git, baseSha, verifiedSha);
  // The project alone: its baseline with every approved prefix as the verified head has it.
  let project = commitFacts(git, baseline).tree;
  for (const prefix of prefixes) {
    const directory = prefix.endsWith('/');
    const segments = (directory ? prefix.slice(0, -1) : prefix).split('/');
    const kind = directory ? 'tree' : 'blob';
    const source = entryAt(git, verified.tree, segments);
    if (source && source.type !== kind)
      throw new ReleaseRefusal('scope_violation', 'The verified head has a ' + source.type + ' at the approved ' + (directory ? 'directory' : 'file') + ' ' + prefix);
    project = replaceAt(git, project, segments, source, prefix, kind);
    if (!project) throw new ReleaseRefusal('integration_invalid', 'The integration would empty the repository.');
  }
  const change = git(['commit-tree', project, '-p', baseline, '--no-gpg-sign', '-m', 'Project change']).trim();
  try { return git(['-c', 'merge.renames=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '--merge-base=' + baseline, baseSha, change]).trim(); }
  catch (error) {
    if (error?.status !== 1) throw error;
    const paths = String(error.stdout).trim().split('\n').slice(1);
    throw new ReleaseRefusal('integration_conflict', 'The default branch and the project changed the same lines of: ' + paths.join(', ').slice(0, 600));
  }
}

export function releaseCommitMessage({title, verifiedSha, baseSha, defaultBranch, prefixes, projectId, issueNumber}) {
  return ['Release ' + title, '',
    'Integrates the verified project head ' + verifiedSha + ' into ' + defaultBranch + ' at ' + baseSha + '.',
    'Only the approved scope changes; what the project changed there is merged into the current default branch:',
    ...prefixes.map(prefix => '- ' + prefix), '',
    'Project: ' + projectId, 'Originating issue: #' + issueNumber, ''].join('\n');
}

// Build the integration commit in `repo`. Both commits must be present locally.
export function buildReleaseIntegration({repo = process.cwd(), baseSha, verifiedSha, prefixes, message}) {
  if (!sha.test(String(baseSha)) || !sha.test(String(verifiedSha))) throw new ReleaseRefusal('integration_invalid', 'Commit ids are malformed.');
  if (!releasePrefixesValid(prefixes)) throw new ReleaseRefusal('scope_invalid', 'Approved scope prefixes are malformed.');
  if (typeof message !== 'string' || !message.trim() || message.length > 8000) throw new ReleaseRefusal('integration_invalid', 'Commit message unavailable.');
  const git = runner(repo);
  const tree = mergedTree(git, baseSha, verifiedSha, prefixes);
  const changed = assertReleaseChanges(releaseChanges(repo, baseSha, tree), prefixes);
  const integrationSha = git(['commit-tree', tree, '-p', baseSha, '--no-gpg-sign', '-m', message]).trim();
  return {baseSha, verifiedSha, integrationSha, tree, changed};
}

// Re-assert an existing integration commit (used on the exact commit before the merge).
export function checkReleaseIntegration({repo = process.cwd(), baseSha, integrationSha, verifiedSha, prefixes}) {
  const git = runner(repo);
  const facts = commitFacts(git, integrationSha);
  if (facts.parents.length !== 1 || facts.parents[0] !== baseSha)
    throw new ReleaseRefusal('integration_mismatch', 'The integration commit is not a single commit on the expected base.');
  const changed = assertReleaseChanges(releaseChanges(repo, baseSha, integrationSha), prefixes);
  if (facts.tree !== mergedTree(git, baseSha, verifiedSha, prefixes))
    throw new ReleaseRefusal('integration_mismatch', 'The integration commit is not the merge of the verified head into the expected base.');
  return {baseSha, verifiedSha, integrationSha, tree: facts.tree, changed};
}

// The merge needs the history back to the project's baseline, so a shallow checkout is completed first.
function fetchCommit(git, target, what) {
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  try { git(['fetch', '--no-tags', '--quiet', ...(shallow ? ['--unshallow'] : []), 'origin', target]); }
  catch (error) { throw new ReleaseRefusal(what + '_unavailable', String(error?.stderr ?? error?.message ?? '').replace(/\s+/g, ' ').slice(0, 400)); }
  return git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).trim();
}

// `build`: fetch the current default-branch head and the verified head, build and assert.
export function buildStep(env = process.env, repo = process.cwd()) {
  const handoff = requireReleaseHandoff('integrate', env);
  const defaultBranch = env.PROJECT_RELEASE_DEFAULT_BRANCH;
  const git = runner(repo);
  const baseSha = fetchCommit(git, 'refs/heads/' + defaultBranch, 'default_branch');
  if (fetchCommit(git, handoff.verifiedSha, 'verified_head') !== handoff.verifiedSha)
    throw new ReleaseRefusal('verified_head_unavailable', 'The fetched commit is not the verified head.');
  const integration = buildReleaseIntegration({repo, baseSha, verifiedSha: handoff.verifiedSha, prefixes: handoff.scopePrefixes,
    message: releaseCommitMessage({title: handoff.title, verifiedSha: handoff.verifiedSha, baseSha, defaultBranch,
      prefixes: handoff.scopePrefixes, projectId: handoff.projectId, issueNumber: handoff.issueNumber})});
  const branch = releaseBranch(handoff.projectId, handoff.verifiedSha, handoff.attempt);
  return writeReleaseState('integration', {...integration, defaultBranch, integrationBranch: branch, changedPaths: integration.changed.length,
    changed: integration.changed.slice(0, 200)}, env);
}

// `push`: publish the integration commit on the one branch of this attempt.
// The branch is never overwritten: an equivalent commit left by an earlier
// dispatch of the same attempt is reused, anything else is a typed conflict.
export function pushStep(env = process.env, repo = process.cwd()) {
  const integration = readReleaseState('integration', env);
  if (!integration) throw new ReleaseRefusal('integration_unavailable', 'No integration was built in this job.');
  const git = runner(repo), ref = 'refs/heads/' + integration.integrationBranch;
  const remote = git(['ls-remote', 'origin', ref]).trim().split(/\s+/)[0] ?? '';
  if (sha.test(remote) && remote !== integration.integrationSha) {
    fetchCommit(git, remote, 'integration_branch');
    const facts = commitFacts(git, remote);
    if (facts.tree !== integration.tree || facts.parents.length !== 1 || facts.parents[0] !== integration.baseSha)
      throw new ReleaseRefusal('integration_branch_conflict', 'The release branch already holds a different commit.', {existingHead: remote});
    return writeReleaseState('integration', {...integration, integrationSha: remote, reused: true}, env);
  }
  if (!sha.test(remote)) {
    try { git(['push', '--quiet', 'origin', integration.integrationSha + ':' + ref]); }
    catch (error) { throw new ReleaseRefusal('integration_push_failed', String(error?.stderr ?? error?.message ?? '').replace(/\s+/g, ' ').slice(0, 400)); }
  }
  return writeReleaseState('integration', {...integration, pushed: true}, env);
}

// `check`: merge phase. Fetch the exact expected head and re-assert it.
export function checkStep(env = process.env, repo = process.cwd()) {
  const handoff = requireReleaseHandoff('merge', env);
  const git = runner(repo);
  if (fetchCommit(git, handoff.verifiedSha, 'verified_head') !== handoff.verifiedSha)
    throw new ReleaseRefusal('verified_head_unavailable', 'The fetched commit is not the verified head.');
  if (fetchCommit(git, handoff.expectedHead, 'integration_head') !== handoff.expectedHead)
    throw new ReleaseRefusal('integration_head_unavailable', 'The fetched commit is not the expected integration head.');
  const checked = checkReleaseIntegration({repo, baseSha: handoff.expectedBase, integrationSha: handoff.expectedHead,
    verifiedSha: handoff.verifiedSha, prefixes: handoff.scopePrefixes});
  return writeReleaseState('checked', {...checked, changedPaths: checked.changed.length, changed: checked.changed.slice(0, 200)}, env);
}

async function main() {
  const [command] = process.argv.slice(2);
  const steps = {build: buildStep, push: pushStep, check: checkStep};
  if (!steps[command]) { console.error('Usage: project-release-integrate.mjs build|push|check'); return 2; }
  return runReleaseStep(command, () => {
    const result = steps[command]();
    console.log(JSON.stringify({step: command, baseSha: result.baseSha, integrationSha: result.integrationSha, changedPaths: result.changedPaths}));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; });
