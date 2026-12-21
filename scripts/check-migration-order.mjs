#!/usr/bin/env node
// Pre-merge migration order check.
//
// The production migration audit (scripts/audit-migration-authority.mjs, run by
// migrate.yml before every production migration) refuses for good every
// unapplied file that sorts at or before the newest applied one ("Unproven
// historical migration; do not replay"), and the runner then applies nothing.
// Two changes that each add a migration can therefore stop every later
// production migration merely by merging in the order opposite to their
// filenames. This check asks the same audit what it would refuse once `head`
// has merged. Production is emulated from `base`, which the audit accepted:
// the native history that the provenance manifest of `base`
// (scripts/migration-provenance.json) describes, and a ledger that holds every
// other migration of `base` (the accounting file with its recorded checksum,
// as the manifest of `base` gives it), since every migration of the default
// branch is applied or the audit has already failed. The audit then reads, as
// it does after the merge, the migrations of `head` and the manifest of
// `head`. So it refuses a new file that sorts at or before the newest
// migration of `base`, a migration of `base` other than the accounting file
// whose bytes `head` changed, a pinned migration that `head` removed ("Mapped
// historical repository file missing"), a manifest of `head` that no longer
// describes that native history (an entry dropped while its file stays, an
// entry whose version, name or digest changed), and an accounting record of
// `head` that no longer matches production's ledger row, the accounting file
// of `head` or the reconciled catalog and invariants: a changed recorded
// checksum, applied time, filename, catalog or invariant (or
// historicalBytesRecovered), or an accounting file whose digest is not the one
// recorded. A rewrite of the accounting file whose new digest the manifest of
// `head` records is accepted, as by the audit, which reconciles it by that
// manifest. A removed migration that is not pinned stays historical, as for
// the audit. A commit whose manifest cannot be read fails closed.
//
// Usage: node scripts/check-migration-order.mjs <base> [<head>]
// ci runs it against the default branch as fetched at the start of the run, so
// it fails a pull request's ci once that ci runs after a conflicting merge; it
// does not block a merge by itself, and a pull request's run is not repeated
// when the default branch moves. Right before merging a change, run it again
// against a freshly fetched default branch.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {classifyMigrationHistory} from './audit-migration-authority.mjs';

export const MIGRATIONS = 'supabase/migrations/';
// The provenance manifest the production audit reads (beside it in scripts/), as committed.
export const PROVENANCE = 'scripts/migration-provenance.json';
const BUFFER = 1024 * 1024 * 1024;
const failure = error => String(error?.stderr || error?.message || error).trim().split('\n')[0];

// The migration files of one commit, as the runner reads them (the entries
// directly in the directory whose names end in .sql): filename -> SHA-256 of
// the bytes, as the audit hashes them. A ref that does not resolve throws.
export function migrationFiles(ref, cwd = process.cwd()) {
  let listing, blobs;
  try {
    listing = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-z', '--full-tree', ref, '--', MIGRATIONS],
      {cwd, encoding: 'utf8', maxBuffer: BUFFER, stdio: ['ignore', 'pipe', 'pipe']});
  } catch (error) {
    throw Error('Cannot read the migrations of ' + ref + ': ' + failure(error));
  }
  const ids = [];
  // Without -r and with --full-tree, each record is "<mode> <type> <id>\tsupabase/migrations/<name>".
  for (const record of listing.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const filename = record.slice(tab + 1).slice(MIGRATIONS.length);
    if (filename.endsWith('.sql')) ids.push([filename, record.slice(0, tab).split(' ')[2]]);
  }
  try {
    blobs = ids.length ? execFileSync('git', ['cat-file', '--batch'], {cwd, input: ids.map(([, id]) => id).join('\n') + '\n', maxBuffer: BUFFER,
      stdio: ['pipe', 'pipe', 'pipe']}) : Buffer.alloc(0);
  } catch (error) {
    throw Error('Cannot read the migrations of ' + ref + ': ' + failure(error));
  }
  // Each object is "<id> <type> <size>\n<bytes>\n".
  const files = new Map();
  let at = 0;
  for (const [filename, id] of ids) {
    const end = blobs.indexOf(10, at), [object, , size] = blobs.subarray(at, end).toString('utf8').split(' ');
    if (end < 0 || object !== id || !/^\d+$/.test(size ?? '')) throw Error('Cannot read the migrations of ' + ref + ': ' + filename);
    files.set(filename, createHash('sha256').update(blobs.subarray(end + 1, end + 1 + Number(size))).digest('hex'));
    at = end + 1 + Number(size) + 1;
  }
  return files;
}

// The provenance manifest of one commit, as the audit reads it after that commit merged. A manifest that cannot be
// read, or that the audit could not read (no list of native entries, no accounting record), throws.
export function provenanceManifest(ref, cwd = process.cwd()) {
  let manifest;
  try {
    manifest = JSON.parse(execFileSync('git', ['cat-file', 'blob', ref + ':' + PROVENANCE], {cwd, encoding: 'utf8', maxBuffer: BUFFER,
      stdio: ['ignore', 'pipe', 'pipe']}));
  } catch (error) {
    throw Error('Cannot read the provenance manifest of ' + ref + ': ' + failure(error));
  }
  if (!Array.isArray(manifest?.native) || !manifest.native.every(entry => entry && typeof entry === 'object')
    || !manifest.accounting || typeof manifest.accounting !== 'object')
    throw Error('Cannot read the provenance manifest of ' + ref + ': it has no native entries or no accounting record');
  return manifest;
}

// What the production audit refuses once `head` has merged onto `base`: `base` and `head` map filename -> SHA-256,
// `baseManifest` and `headManifest` are the provenance manifests of the two commits. Production as the audit accepted
// it on `base`: the native history that the manifest of `base` describes, a ledger of every other migration of `base`
// with its digest (the accounting file with the checksum it was recorded with), and the catalog and invariants of the
// accounting reconciliation as that manifest records them. The audit of the merged commit reads `head` and its
// manifest, and the catalog only where it recognises the accounting mismatch.
export function migrationOrderErrors(base, head, baseManifest, headManifest) {
  const native = baseManifest.native.map(entry => ({version: entry.version, name: entry.name, statement_count: entry.statementCount, sha256: entry.sha256}));
  const pinned = new Set(baseManifest.native.map(entry => entry.filename)), accounting = baseManifest.accounting;
  const ledger = [...base].filter(([filename]) => !pinned.has(filename)).map(([filename, checksum]) => filename === accounting.filename
    ? {filename, checksum: accounting.recordedSha256, applied_at: accounting.appliedAt} : {filename, checksum});
  const row = ledger.find(entry => entry.filename === headManifest.accounting.filename);
  const known = row?.checksum === headManifest.accounting.recordedSha256 && head.get(headManifest.accounting.filename) === headManifest.accounting.repositorySha256;
  return classifyMigrationHistory(head, ledger, native, headManifest, known ? accounting.catalog : null, known ? accounting.invariants : null).errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [baseRef, headRef = 'HEAD', extra] = process.argv.slice(2);
    if (!baseRef || extra !== undefined) throw Error('Usage: node scripts/check-migration-order.mjs <base> [<head>]');
    const base = migrationFiles(baseRef), head = migrationFiles(headRef);
    const errors = migrationOrderErrors(base, head, provenanceManifest(baseRef), provenanceManifest(headRef));
    console.log(JSON.stringify({base: baseRef, head: headRef, newestOfBase: [...base.keys()].sort().at(-1) ?? null,
      added: [...head.keys()].filter(filename => !base.has(filename)).sort(), errors}, null, 2));
    if (errors.length) {
      console.error('Once merged, the production migration audit would refuse these migrations and apply none: rename each new '
        + 'file so that it sorts after the newest migration of ' + baseRef + ', keep every migration of ' + baseRef + ' unchanged, '
        + 'and keep every one pinned in scripts/migration-provenance.json, with its entry, as ' + baseRef + ' pins it.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
