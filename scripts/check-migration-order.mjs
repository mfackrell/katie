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
// failed), and the migrations of `head` are the repository files. So it refuses
// a new file that sorts at or before the newest migration of `base`, and a
// migration of `base` whose bytes `head` changed.
//
// Usage: node scripts/check-migration-order.mjs <base> [<head>]
// ci runs it against the default branch as fetched at the start of the run;
// before merging a change, run it against a freshly fetched default branch.
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {classifyMigrationHistory} from './audit-migration-authority.mjs';

export const MIGRATIONS = 'supabase/migrations/';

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
// maps of filename -> content digest. No native history and no reconciliation:
// every migration of `base` is a ledger entry with its own digest.
export function migrationOrderErrors(base, head) {
  const ledger = [...base].map(([filename, checksum]) => ({filename, checksum}));
  return classifyMigrationHistory(head, ledger, [], {native: [], accounting: {}}, null, null).errors;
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
        + 'file so that it sorts after the newest migration of ' + baseRef + ', and keep every migration of ' + baseRef + ' unchanged.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
