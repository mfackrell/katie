# Testing

Use Node 22 and install the locked dependencies with `npm ci`.

```bash
npm run typecheck
npm test
npm run test:website
npm run test:review
npm run test:video-fallback
npm run test:vitest
npm run test:integration
```

`npm test` discovers test files under `tests/` and `packages/`. TypeScript tests
are compiled with `noEmitOnError: true` into a freshly cleared `.test-dist`.
Every discovered offline test is classified as Node or Vitest; an unrecognized
test file fails the gate. This includes the retrieval package tests and the
previously omitted upload, routing, security and repository tests.

Each Node file runs in its own process with a completion reporter. A file must
register and finish at least one test, exit successfully, and report all tests
passed. Failed, cancelled, skipped and todo tests, missing reports, missing
emitted files, early successful exits, signals and 180-second process timeouts
fail the command. The runner continues through other files to report additional
failures, then exits nonzero. Vitest's JSON report must contain every selected
file and only passed assertions; exclusive tests are rejected.

The focused website and review suites clear `.website-test-dist` before strict
compilation. The video fallback suite clears `.test-dist`. Do not run commands
sharing one output directory concurrently.

The local Chromium and FFmpeg regressions require permission to spawn subprocesses.
They use local test fixtures and must pass rather than being skipped when their
native dependencies are unavailable. Provider and persistence tests use mocks;
live production resources are not needed.

`tests/integration/api-stack.test.mjs` is included in the full gate. It starts
a real local Next.js development server and a mock persistence HTTP server on
ephemeral localhost ports, verifies HTTP 200 and response bodies for models,
actors and chats, and confirms actor/chat requests traverse the persistence
adapter. It uses dummy credentials, disables provider keys, and shuts down its
server process group. The earlier external-stack environment requirements did
not exercise Postgres, Redis or GitHub; they have been replaced with the actual
application API contract. This test does not validate live database behavior,
pgvector, migrations, RLS or provider integrations.

```bash
npm run ci:gate
```

The CI gate runs full TypeScript checking, all offline Node and Vitest tests,
the legacy URL guard, the production build and a localhost startup smoke check.
GitHub Actions also runs the focused review, website and video fallback suites.
Job timeouts prevent incomplete execution from remaining indefinitely pending.

For local build verification use placeholder Supabase credentials and ensure
`VERCEL_ENV` is not `production`: the existing `postbuild` hook writes a real
Storage probe when invoked in a production Vercel environment. The localhost
smoke check does not deploy the application.

See [Work Package 1 results](work-package-1-testing-baseline.md) for the baseline
failures, contract evidence, corrections and exact verification results.

## Progressive qualification

Use `npm run test:changed` in an active checkout. It includes untracked files and
staged and unstaged changes. For committed work, pass a full base SHA with
`npm run test:changed -- "$(git merge-base origin/main HEAD)"`. Use a draft PR
for incremental work. The selector follows reverse TypeScript dependencies,
aliases, source-reading tests and uncertain loaders. Drafts add critical controls,
type checking, URLs, authorization fixtures, review and video regressions.
Unclassified, sensitive, deleted or ambiguous changes expand to full coverage.
A draft publishes only `draft-feedback`. Marking it ready, updating a ready PR
or entering a merge group requires the complete gate. Only PR runs superseded
on the same PR are cancelled. Main CI and migration jobs are independent.

Full CI runs four balanced offline partitions on fresh Ubuntu VMs. Each has
its own PostgreSQL data, port namespace, browser, checkout and temporary files.
Files on a VM run sequentially with the usual individual deadlines. The
acceptance VM owns the document-production test because LibreOffice consumes
its output. Update the scheduling weights with `node scripts/ci/measure.mjs
job-*.log > scripts/ci/timings.json` using timestamped successful test job logs.
Weights never select tests. The gate rediscovers the inventory and checks the
revision, run, attempt, assigned files and every completion count. To retry
a failed run, rerun all its jobs together. Combining attempts is rejected.

On main, only a successful same-repository merge with both parents, source tree,
lockfile, installed packages, runner image, runtime, PostgreSQL, isolation tools,
test configuration and partition inventory matching the reconciled PR evidence
can reuse offline results. A missing or unverifiable receipt starts fresh tests.
Production still performs native, authorization, document, browser, build and
smoke checks. The verifier rechecks evidence before success. Unexpected changes
during that check fail closed. The separate production migration remains serialized.

Require the GitHub Actions `gate` check on an up-to-date pull request to main.
A failed draft, an obsolete run and a successful partial run are never release evidence.
