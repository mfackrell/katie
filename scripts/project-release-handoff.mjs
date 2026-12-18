#!/usr/bin/env node
// Signed handoff and shared rules of the general project release workflow
// (.github/workflows/project-release.yml).
//
// The Katie server signs one handoff per dispatch with the same HMAC-SHA256
// scheme and the same secret as the native development handoff, under its own
// signature domain: no other signed envelope can be replayed here and this one
// cannot be replayed anywhere else. The workflow authenticates the exact signed
// bytes before it reads a single field, and it acts only on what is bound.
//
// Nothing in this file names a project, a task, an issue or a path of one
// particular project.
import {createHmac, timingSafeEqual} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const RELEASE_HANDOFF_DOMAIN = 'katie:project-release:handoff:v1';
export const RELEASE_HANDOFF_KEY_ENV = 'KATIE_NATIVE_HANDOFF_HMAC_KEY';
// A handoff authorizes one dispatch that starts soon; it is never a standing grant.
export const RELEASE_HANDOFF_MAX_VALIDITY_MS = 30 * 60 * 1000;
export const RELEASE_WORKFLOW = 'project-release.yml';
export const RELEASE_QUALIFICATION_WORKFLOW = 'ci.yml';
export const RELEASE_MIGRATION_WORKFLOW = 'migrate.yml';
export const RELEASE_RECEIPT_ARTIFACT = 'project-release-receipt';
export const RELEASE_RECEIPT_FILE = 'project-release-receipt.json';
export const RELEASE_PHASES = Object.freeze(['integrate', 'merge']);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const nonce = /^[a-f0-9]{32}$/;
const repository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const title = /^(?!.*\bgh-\d)[A-Za-z0-9][A-Za-z0-9 .,:;()_'&+-]{0,119}$/i;
const common = ['version', 'kind', 'releaseId', 'attempt', 'nonce', 'phase', 'projectId', 'taskId', 'issueNumber',
  'repository', 'verifiedSha', 'developmentRunId', 'scopePrefixes', 'title', 'expiresAt'];
const mergeOnly = ['expectedHead', 'expectedBase', 'prNumber'];
const positive = value => Number.isSafeInteger(value) && value > 0;

// The one branch a release attempt may use (identical to project_release_branch in SQL).
export function releaseBranch(projectId, verifiedSha, attempt = 1) {
  if (!uuid.test(String(projectId)) || !sha.test(String(verifiedSha)) || !Number.isInteger(attempt) || attempt < 1 || attempt > 99)
    throw Error('PROJECT_RELEASE_BRANCH_INVALID');
  return 'release/' + projectId.replaceAll('-', '').slice(0, 8) + '-' + verifiedSha.slice(0, 12) + (attempt > 1 ? '-r' + attempt : '');
}

// Approved scope prefix grammar (identical to the project plan validator and to SQL).
export function releasePrefixValid(prefix) {
  return typeof prefix === 'string' && prefix.length >= 3 && prefix.length <= 200
    && /^(?:app|apps|components|lib|public|tests|docs)\/[a-zA-Z0-9_./[\]-]+\/?$/.test(prefix)
    && !prefix.split('/').some(segment => segment === '.' || segment === '..')
    && !/\.env|\.github|(?:^|\/)\.git(?:\/|$)|node_modules/.test(prefix);
}

export function releasePrefixesValid(prefixes) {
  return Array.isArray(prefixes) && prefixes.length >= 1 && prefixes.length <= 12
    && prefixes.every(releasePrefixValid) && new Set(prefixes).size === prefixes.length;
}

// A path belongs to the project when it IS an approved path or lies below an
// approved directory prefix (same rule as the development scope check).
export function releaseScopeContains(path, prefixes) {
  return prefixes.some(prefix => path === prefix || (prefix.endsWith('/') && path.startsWith(prefix)));
}

// Paths a release may never change, wherever they are. Two rules:
// - only the product directories an approved scope can name (so never a
//   workflow, a script, a migration or root configuration);
// - inside them, the protected configuration of the development scope check
//   (scripts/project-scope.mjs), so nothing development refused is released.
// Returns the reason, or null when the path is not protected.
export function releasePathDenied(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') || /[\0-\x1f\x7f]/.test(path)) return 'malformed path';
  const segments = path.split('/');
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return 'malformed path';
  if (segments.length < 2 || !['app', 'apps', 'components', 'lib', 'public', 'tests', 'docs'].includes(segments[0]))
    return 'outside the product directories';
  if (segments.some(segment => segment === '.github' || segment === '.git' || segment === 'node_modules' || segment.startsWith('.env')
    || /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc|vercel\.json|next\.config\.[a-z]+)$/.test(segment)))
    return 'protected configuration';
  return null;
}

// Project titles are free text. Everything a workflow writes into a commit or a
// pull request is reduced to plain characters first: no issue reference (#n,
// GH-n, owner/repo#n or a link), no mention, no markup. Without a reference no
// wording can close an issue, and without "@" nobody is notified.
export function releaseTitle(text) {
  const plain = String(text ?? '').normalize('NFKD').replace(/[^A-Za-z0-9 .,:;()_'&+-]+/g, ' ').replace(/\bgh-(?=\d)/gi, 'GH ')
    .replace(/\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120).trim();
  return title.test(plain) ? plain : 'project';
}

function key(value) {
  if (typeof value !== 'string' || value.length < 32) throw Error('PROJECT_RELEASE_HANDOFF_KEY_UNAVAILABLE');
  return value;
}
const signature = (content, secret) => createHmac('sha256', key(secret)).update(RELEASE_HANDOFF_DOMAIN + '\0' + content).digest();

function validate(p) {
  const invalid = () => { throw Error('PROJECT_RELEASE_HANDOFF_INVALID'); };
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.version !== 1 || p.kind !== 'project-release') invalid();
  if (!RELEASE_PHASES.includes(p.phase)) invalid();
  const expected = [...common, ...(p.phase === 'merge' ? mergeOnly : [])].sort().join();
  if (Object.keys(p).sort().join() !== expected) invalid();
  if (![p.releaseId, p.projectId, p.taskId].every(value => typeof value === 'string' && uuid.test(value))) invalid();
  if (!Number.isInteger(p.attempt) || p.attempt < 1 || p.attempt > 10) invalid();
  if (typeof p.nonce !== 'string' || !nonce.test(p.nonce)) invalid();
  if (!positive(p.issueNumber) || !positive(p.developmentRunId)) invalid();
  if (typeof p.repository !== 'string' || !repository.test(p.repository) || p.repository.length > 200) invalid();
  if (typeof p.verifiedSha !== 'string' || !sha.test(p.verifiedSha)) invalid();
  if (!releasePrefixesValid(p.scopePrefixes)) invalid();
  if (typeof p.title !== 'string' || !title.test(p.title)) invalid();
  if (!Number.isSafeInteger(p.expiresAt)) invalid();
  if (p.phase === 'merge' && (!sha.test(String(p.expectedHead)) || !sha.test(String(p.expectedBase))
    || p.expectedHead === p.expectedBase || p.expectedHead === p.verifiedSha || !positive(p.prNumber))) invalid();
}

export function encodeReleaseHandoff(payload, secret, now = Date.now()) {
  const p = {version: 1, kind: 'project-release', ...payload};
  validate(p);
  if (p.expiresAt <= now || p.expiresAt - now > RELEASE_HANDOFF_MAX_VALIDITY_MS) throw Error('PROJECT_RELEASE_HANDOFF_INVALID');
  const content = Buffer.from(JSON.stringify(p)).toString('base64url');
  return content + '.' + signature(content, secret).toString('base64url');
}

export function readReleaseHandoff(source, secret, now = Date.now()) {
  const match = /^([A-Za-z0-9_-]{1,20000})\.([A-Za-z0-9_-]{43})$/.exec(typeof source === 'string' ? source : '');
  const expected = signature(match?.[1] ?? '', secret);
  // Authenticate the exact signed bytes before inspecting caller-supplied fields.
  const actual = Buffer.from(match?.[2] ?? '', 'base64url');
  if (!match || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error('PROJECT_RELEASE_HANDOFF_UNAUTHENTICATED');
  let p;
  try { p = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')); }
  catch { throw Error('PROJECT_RELEASE_HANDOFF_INVALID'); }
  validate(p);
  if (p.expiresAt <= now) {
    const error = Error('PROJECT_RELEASE_HANDOFF_EXPIRED');
    error.handoff = Object.freeze({releaseId: p.releaseId, attempt: p.attempt, nonce: p.nonce, phase: p.phase});
    throw error;
  }
  if (p.expiresAt - now > RELEASE_HANDOFF_MAX_VALIDITY_MS) throw Error('PROJECT_RELEASE_HANDOFF_INVALID');
  return Object.freeze({...p, scopePrefixes: Object.freeze([...p.scopePrefixes])});
}

// ---------------------------------------------------------------------------
// State shared by the steps of one workflow job. Every step is a separate
// process; a typed refusal written by one step becomes the typed receipt.
// ---------------------------------------------------------------------------
export function releaseStateDir(env = process.env) {
  const dir = env.PROJECT_RELEASE_STATE || join(env.RUNNER_TEMP || tmpdir(), 'project-release');
  mkdirSync(dir, {recursive: true});
  return dir;
}
export function readReleaseState(name, env = process.env) {
  const file = join(releaseStateDir(env), name + '.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}
export function writeReleaseState(name, value, env = process.env) {
  writeFileSync(join(releaseStateDir(env), name + '.json'), JSON.stringify(value, null, 1) + '\n');
  return value;
}
export class ReleaseRefusal extends Error {
  constructor(reason, detail = '', extra = {}) {
    super(reason + (detail ? ': ' + detail : ''));
    this.name = 'ReleaseRefusal';
    this.reason = reason;
    this.detail = String(detail).slice(0, 1200);
    this.extra = extra;
  }
}
// The first refusal of a job is the one that explains it.
export function recordReleaseRefusal(error, step, env = process.env) {
  const typed = error instanceof ReleaseRefusal;
  const refusal = {reason: typed ? error.reason : 'workflow_error', step,
    detail: (typed ? error.detail : String(error?.message ?? error)).slice(0, 1200), ...(typed ? error.extra : {})};
  if (!readReleaseState('refusal', env)) writeReleaseState('refusal', refusal, env);
  return refusal;
}
export function requireReleaseHandoff(phase, env = process.env) {
  const handoff = readReleaseState('handoff', env);
  if (!handoff || handoff.phase !== phase) throw new ReleaseRefusal('handoff_unverified', 'No verified ' + phase + ' handoff in this job.');
  return handoff;
}
export function releaseOutput(name, value, env = process.env) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, name + '=' + String(value) + '\n');
}
// Shared entry point of the workflow step scripts: run, or record why not.
export function runReleaseStep(step, work, env = process.env) {
  return Promise.resolve().then(work).then(() => 0, error => {
    const refusal = recordReleaseRefusal(error, step, env);
    console.error('Release step "' + step + '" refused: ' + refusal.reason + (refusal.detail ? ' (' + refusal.detail + ')' : ''));
    return 1;
  });
}

// `verify`: authenticate the dispatch inputs. Runs in the only step that sees the key.
export function verifyReleaseDispatch(env = process.env, now = Date.now()) {
  const phase = env.PROJECT_RELEASE_PHASE;
  if (!RELEASE_PHASES.includes(phase)) throw new ReleaseRefusal('phase_invalid');
  let handoff;
  try { handoff = readReleaseHandoff(env.PROJECT_RELEASE_HANDOFF ?? '', env[RELEASE_HANDOFF_KEY_ENV], now); }
  catch (error) {
    const code = String(error?.message ?? '');
    if (code === 'PROJECT_RELEASE_HANDOFF_EXPIRED') throw new ReleaseRefusal('handoff_expired', 'The signed handoff expired before this job started.', error.handoff);
    if (code === 'PROJECT_RELEASE_HANDOFF_KEY_UNAVAILABLE') throw new ReleaseRefusal('handoff_key_unavailable');
    if (code === 'PROJECT_RELEASE_HANDOFF_INVALID') throw new ReleaseRefusal('handoff_invalid');
    throw new ReleaseRefusal('handoff_unauthenticated');
  }
  const identity = {releaseId: handoff.releaseId, attempt: handoff.attempt, nonce: handoff.nonce, phase: handoff.phase};
  if (handoff.phase !== phase) throw new ReleaseRefusal('phase_mismatch', '', identity);
  if (handoff.nonce !== env.PROJECT_RELEASE_TICKET) throw new ReleaseRefusal('ticket_mismatch', '', identity);
  if (handoff.repository !== env.GITHUB_REPOSITORY) throw new ReleaseRefusal('repository_mismatch', '', identity);
  const branch = env.PROJECT_RELEASE_DEFAULT_BRANCH;
  if (!branch || !/^[A-Za-z0-9._/-]{1,200}$/.test(branch) || env.GITHUB_REF !== 'refs/heads/' + branch)
    throw new ReleaseRefusal('not_default_branch', 'The release workflow acts only from the default branch.', identity);
  return handoff;
}

async function main() {
  const [command] = process.argv.slice(2);
  if (command !== 'verify') { console.error('Usage: project-release-handoff.mjs verify'); return 2; }
  return runReleaseStep('verify', () => {
    const handoff = verifyReleaseDispatch();
    writeReleaseState('handoff', handoff);
    console.log('Verified signed ' + handoff.phase + ' handoff for release ' + handoff.releaseId + ' (attempt ' + handoff.attempt + ').');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; });
