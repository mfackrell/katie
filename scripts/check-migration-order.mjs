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
// has merged: the migrations of `base` stand for the production ledger (every
// migration of the default branch is applied, or the audit has already
// failed), and the migrations of `head` are the repository files. The
// historical migrations pinned by name in scripts/migration-provenance.json
// (the native history the audit maps, read from this checkout) stand for that
// native history wherever `base` holds them. So it refuses a new file that
// sorts at or before the newest migration of `base`, a migration of `base`
// whose bytes `head` changed, and a pinned migration of `base` that `head`
// removed ("Mapped historical repository file missing"); a removed migration
// that is not pinned stays historical, as for the audit.
//
// Usage: node scripts/check-migration-order.mjs <base> [<head>]
// ci runs it against the default branch as fetched at the start of the run, so
// it fails a pull request's ci once that ci runs after a conflicting merge; it
// does not block a merge by itself, and a pull request's run is not repeated
// when the default branch moves. Right before merging a change, run it again
// against a freshly fetched default branch.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {classifyMigrationHistory} from './audit-migration-authority.mjs';

export const MIGRATIONS = 'supabase/migrations/';
// The provenance manifest the production audit reads (beside it in scripts/).
const PROVENANCE = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'migration-provenance.json'), 'utf8'));

// The migration files of one commit, as the runner reads them (the entries
// directly in the directory whose names end in .sql): filename -> Git object
// id, so equal ids mean equal bytes. A ref that does not resolve throws.
export function migrationFiles(ref, cwd = process.cwd()) {
  let listing;
  try {
    listing = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-z', '--full-tree', ref, '--', MIGRATIONS],
      {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
  } catch (error) {
    throw Error('Cannot read the migrations of ' + ref + ': ' + String(error?.stderr || error?.message || error).trim().split('\n')[0]);
  }
  const files = new Map();
  // Without -r and with --full-tree, each record is "<mode> <type> <id>\tsupabase/migrations/<name>".
  for (const record of listing.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const filename = record.slice(tab + 1).slice(MIGRATIONS.length);
    if (filename.endsWith('.sql')) files.set(filename, record.slice(0, tab).split(' ')[2]);
  }
  return files;
}

// What the production audit refuses once `head` has merged onto `base`, both
// maps of filename -> content digest. Every migration of `base` that the
// manifest pins is native history with its digest in `base`; every other
// migration of `base` is a ledger entry with its own digest. No reconciliation:
// an unchanged accounting file is an ordinary applied one.
export function migrationOrderErrors(base, head, provenance = PROVENANCE) {
  const pinned = provenance.native.filter(entry => base.has(entry.filename)).map(entry => ({...entry, sha256: base.get(entry.filename)}));
  const native = pinned.map(entry => ({version: entry.version, name: entry.name, statement_count: entry.statementCount, sha256: entry.sha256}));
  const names = new Set(pinned.map(entry => entry.filename));
  const ledger = [...base].filter(([filename]) => !names.has(filename)).map(([filename, checksum]) => ({filename, checksum}));
  return classifyMigrationHistory(head, ledger, native, {native: pinned, accounting: {}}, null, null).errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [baseRef, headRef = 'HEAD', extra] = process.argv.slice(2);
    if (!baseRef || extra !== undefined) throw Error('Usage: node scripts/check-migration-order.mjs <base> [<head>]');
    const base = migrationFiles(baseRef), head = migrationFiles(headRef);
    const errors = migrationOrderErrors(base, head);
    console.log(JSON.stringify({base: baseRef, head: headRef, newestOfBase: [...base.keys()].sort().at(-1) ?? null,
      added: [...head.keys()].filter(filename => !base.has(filename)).sort(), errors}, null, 2));
    if (errors.length) {
      console.error('Once merged, the production migration audit would refuse these migrations and apply none: rename each new '
        + 'file so that it sorts after the newest migration of ' + baseRef + ', keep every migration of ' + baseRef + ' unchanged, '
        + 'and keep every one pinned in scripts/migration-provenance.json.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
