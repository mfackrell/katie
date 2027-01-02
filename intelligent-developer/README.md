# Intelligent Developer (ID)

One autonomous engineer: one model, one assignment, the tools and the authority to deliver it. ID is separate from the
Developer Orchestrator and from Independent Time. It shares no record, worker, schedule or setting with either, and there is
no planner, queue of tasks, reviewer or other orchestration in it. What is here are operating boundaries.

```
Katie page and owner route ─▶ ID's own tables and functions ◀─ Edge Function ◀─ this runtime ─▶ one machine per project
(app/intelligent-developer)   (public.intelligent_developer_*)  (…-records)     (own Vercel      (Vercel Sandbox; a second,
                                                                                 project)         separate one verifies)
```

| Part | Where |
| --- | --- |
| Records: assignments, messages, memory, machines, ledger of model calls, verifications | `supabase/migrations/*_intelligent_developer.sql` |
| The only door to those records, open to this runtime in production alone (it checks the signed identity Vercel gives the project) | `supabase/functions/intelligent-developer-records` |
| Runtime: keeps machines running, measures every model call, serves ID's own tools, carries the verdict | `src/` |
| What runs on a machine: the harness (Claude Code) under a small supervisor, and ID's permanent instructions | `machine/` |
| The owner's page and route in Katie | `app/intelligent-developer`, `components/intelligent-developer.tsx`, `lib/intelligent-developer`, `app/api/intelligent-developer` |
| Tests | `tests/intelligent-developer-*.test.mjs` |

## How it behaves

- **Requirements.** The assignment is stored word for word with its SHA-256 and can never be changed or removed, by anyone.
- **Continuity.** Work, conversation and tools live on a persistent machine. A machine that stops is started again from its
  last state, one that is lost is replaced; notes, messages and the assignment are in the records and are handed over.
- **Spending.** Every model call of ID, of each agent it commissions and of the verifier passes `src/model.mjs`: it is held at
  its worst case before it is sent and settled at its real cost. Machine time counts too. At the project's limit ($5 unless the
  owner says otherwise) the work is saved and the project waits; only the owner's own words with an amount raise it.
- **Loops.** The same failing step, the same step over and over, turns without any work and three failed verifications in a row
  each end in a pause with one message to the owner.
- **Completion.** ID cannot declare itself done. It requests completion; a fresh agent on a machine of its own, which can read
  but not change anything, checks every requirement in production. A pass ends the project for good; a failure goes back to ID
  with the findings.
- **Credentials.** Keys are kept in the encrypted vault and never reach a machine: the firewall adds them to the requests to
  their own service (`src/network.mjs`). The same firewall closes Katie's database project in the management API, this Vercel
  project, the machines themselves, the values of Katie's environment variables, purchases, and everything named in
  `ID_CLOSED`.

## Deploying

The runtime is the Vercel project `intelligent-developer`. Nothing deploys it by itself. **Never connect that project to this
Git repository and never put this repository's Git data on its deployments:** Katie's release control reads deployments by
repository and commit, and would take them for its own.

Deploy one exact commit with the Vercel API (`POST /v13/deployments`, target `production`, no `gitMetadata`) and these files:

- `package.json`, `api/index.mjs` and `public/robots.txt` as they are in that commit;
- `vercel.json` as it is in that commit, with `"buildCommand": "sh build.sh"` added (an install command is not used for functions);
- `build.sh`:

  ```sh
  set -e
  SHA=<the full commit>
  curl -fsSL https://codeload.github.com/mfackrell/katie/tar.gz/$SHA | tar xz --strip-components=2 "katie-$SHA/intelligent-developer"
  echo "export default '$SHA';" > src/version.mjs
  npm ci
  ```

Then read `/health` of its production address: it answers with the commit that runs.

The project needs the OIDC identity switched on (the default), `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`, and `ID_CLOSED`: names of
further projects, separated by spaces, that no machine of ID may reach. It holds no other secret. The Edge Function is deployed
with the Supabase API (`verify_jwt` off, because it checks the caller itself); the tables come with `migrate-and-deploy`.
