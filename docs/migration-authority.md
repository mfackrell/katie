# Production database migration authority

**Sole automated production writer:** GitHub Actions `.github/workflows/migrate.yml` invoking `scripts/run-migrations.mjs` on main. The authoritative file/checksum ledger is `public.schema_migrations`.

**Do not enable Supabase's GitHub integration 'Deploy to production' alongside this runner.** If GitHub is connected for previews, leave native production auto-deploy disabled. One migration writer per production database.

The database also contains `supabase_migrations.schema_migrations` populated by prior direct Supabase operations. Preserve this as historical evidence. Its migration versions do not match repo versions. Do not translate names into new history records, delete entries, or replay migrations as a synchronization shortcut.

Read-only reconciliation: run `node scripts/audit-migration-authority.mjs` with the existing secret DATABASE_URL in a protected CI environment. It verifies every currently committed SQL filename and SHA-256 checksum against the authoritative ledger and reports native history separately. It exits nonzero for missing or mismatched committed files. Existing historical-only ledger entries are retained.

Verified aliases from production inspection (exist in both histories under different versions, but their SQL execution equivalence is NOT proved by the name alone):

| Native version | Native name | Repository SQL |
| --- | --- | --- |
| 20261023184205 | message_reactions | 20261023180000_message_reactions.sql |
| 20261023190845 | actor_reaction_events | 20261023194500_actor_reaction_events.sql |
| 20261023202710 | reaction_reply_jobs | 20261023205000_reaction_reply_jobs.sql |

Before any future switch to native deployment tooling, create a separately reviewed, checksum-verified version mapping for **all** historical entries, confirm the live catalog objects and function definitions, reconcile history transactionally with backup/rollback procedures, disable the existing writer, then enable the replacement. Do not operate both writers concurrently.

## Verified November 28 historical reconciliation

The production runner retains a single writer. `scripts/migration-provenance.json` pins 32 already-executed migrations to exact native version, name, single-statement SHA-256 and repository bytes. The original accounting migration ledger checksum does not match any recovered historical source; **its original applied bytes remain unknown**. Both the recorded checksum and committed source remain intact. Only that exact mismatch is reconciled, contingent on the five exact current function bodies, signatures, ownership, defaults, security configuration, execute grants, obsolete-trigger absence and zero eligible legacy finance-paused rows. Any changed evidence fails closed. The audit and runner share one preflight, reject unmapped historical files before writing, and never execute verified historical migrations again. The three previously applied November 28 native migration sources are checked in byte-for-byte; this does not apply them again. Future native history is not accepted by name or inferred equivalence. Retire a reconciliation only with a separately verified successor; do not rewrite either ledger.

## Order of new migrations

The audit refuses every unapplied file that sorts at or before the newest applied one ("Unproven historical migration; do not replay"), and the runner then applies nothing. Two changes that each add a migration can therefore stop every later production migration merely by merging in the order opposite to their filenames, until the later-merged file is renamed. A new migration must sort after every migration of the default branch when it merges.

`node scripts/check-migration-order.mjs <base> [<head>]` asks the same audit (`classifyMigrationHistory`) what it would refuse once `head` has merged. It emulates production from `base`, which the audit accepted: the native history that the provenance manifest of `base` (`scripts/migration-provenance.json` as committed there) describes, and a ledger of every other migration of `base` (the accounting file with the checksum it was recorded with). The audit then reads the migrations and the manifest of `head`, as it does after the merge. So the check refuses a new file that sorts at or before the newest migration of `base`, a changed migration of `base`, a pinned migration that `head` removed ("Mapped historical repository file missing"), and a manifest of `head` that no longer describes that native history: an entry dropped while its file stays ("Unproven historical migration; do not replay"), an entry whose version, name or digest changed ("Historical native migration provenance mismatch"), or a changed accounting record ("Historical migration checksum mismatch"). A removed migration that is not pinned stays historical, as for the audit, and so does a pinned one removed together with its entry. A commit whose manifest cannot be read is refused. `ci` runs it for every pull request, merge group and dispatched commit against the default branch as fetched at the start of the run, and in a merge group also against the group's parent commit (`github.event.merge_group.base_sha`). So it fails a pull request's `ci` once that `ci` runs after the conflicting merge. It does not block a merge by itself, and a pull request's run is not repeated when the default branch moves: run it again against a freshly fetched default branch right before merging, and rename the new file if it fails.
