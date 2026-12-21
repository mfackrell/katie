# Mission 79 — production release fence and owner approval contract

**Scope:** Only original project `fe9d2658-41e3-44c1-ae8e-a0cba98371fe`, original mission 79 and saved assignment. This document is an **operator control**, not an owner authorization or authorization to release.

## Verified Vercel release setting

On 2026-11-18, the linked Vercel project's **auto-assign custom production domains** setting was explicitly disabled, using the authenticated first-party Vercel project API.

- Team: `mark-fackrells-projects`
- Project ID: `prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL`
- Vercel audit event: `uev_hHJOBoOKzZUzxwuFIybRr7RS`
- Event type: `project-auto-assign-custom-production-domains-updated`
- Verified audit payload: `{"projectId":"prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL","projectName":"katie","autoAssignCustomDomains":false}`

This setting prevents **automatic custom-production-domain assignment**, but cannot by itself block a privileged administrator from manually promoting a different deployment. A production retest is permitted only while the release operator actively controls that remaining privilege.

The release phase needs this setting on once its deploy hook is configured; see "December 20, 2026" below for when it may be turned on and what that means for this protocol. This document does not record that the setting is on: read it back from the Vercel project.

## November 20, 2026: observed Git-production alias drift and durable correction

The `autoAssignCustomDomains=false` Vercel project toggle **did not**
protect `katie-mu.vercel.app` after manual production promotion.
Vercel's audit records for unrelated routing PR #1140 show a Git-triggered
production deployment `dpl_BchPa7SkoBtNH6VdhsUPBHeoedSg` and subsequent
`aliases-assigned` events for the same deployment, without a corresponding
`manual-deployment-promotion-created` event. The existing gate stayed OPEN
for `dpl_Hkcz6Jn8GSmzwY2Qwfrnr8MdupuR`, generation 5. This is **not**
an owner or browser authorization failure.

The primary release fence is now `vercel.json`:
`git.deploymentEnabled.main=false`. This prevents Git-integrated automatic
production deployment on every unrelated `main` merge, while ordinary
feature-branch Preview deployments remain enabled by Vercel's default.
The previous branch-specific exclusions and all cron schedules remain.

A future release operator must create a reviewed, exact-SHA production
deployment through the privileged Vercel release API, only while the SQL
release gate is CLOSED; then PROMOTE, independently VERIFY the canonical alias,
and OPEN the exact deployment SHA/ID under the expected generation. GitHub
`migrate.yml` only runs migrations; its success does not promote a release.
No automatic GitHub workflow may perform an unreviewed alias assignment.
A privileged operator can still manually promote; that privilege requires
the same coordination and cannot be fenced by repository configuration alone.

## December 20, 2026: when automatic domain assignment is turned on

When automatic assignment is turned on for the release phase, in the order of `docs/deployment.md` ("Deployment
authority"), it is turned on (`autoAssignCustomDomains=true`) as the third step of configuring the release phase's
deploy hook, so that the production builds the Developer Orchestrator's release phase requests go live by themselves.
It is turned on only after a new hook was stored and a person deleted every other deploy hook whose URL someone without
access to the Vercel project could read: with the setting on, any request to a hook whose URL was ever copied puts the
head of `main` live without the release's checks. Never turn it on while such a hook exists; if one is found while the
setting is on, a person deletes it at once. The release record of the release that turns the setting on states when it
was turned on and read back, and names any remaining hook whose URL was shown only inside Vercel or in records only the
project's owner can read, with where its URL was shown, and asks the owner to delete it. Read the setting and the
project's deploy hooks back from the Vercel project before relying on either state.

While the setting is on, the control recorded above no longer holds, and the protocol below changes:

- Every production deployment takes the canonical alias once it is ready, without a promotion: a build requested by
  the release phase, any call of the deploy hook by anyone who holds its URL, a dashboard redeploy, `vercel --prod`,
  and an exact-SHA deployment. No PROMOTE step is left to hold back: creating a production deployment promotes it.
- Steps 2 and 4 therefore freeze every way a production deployment is created, not only manual promotion. The release
  phase must not be able to request a build: a person deletes its deploy hook in Vercel for the duration (a removed
  variable reaches the runtime only with the next production deployment; afterwards configure a new hook in the order of
  `docs/deployment.md`), or the protocol runs only while no project release awaits production. No dashboard redeploy and
  no `vercel --prod` either. The `vercel.json` fence still stops Git pushes.
- Alternatively, turn the setting off for the duration and promote by hand as below. Meanwhile each request of the
  release phase is another staged production build that does not go live. Turn the setting on again afterwards, only
  while no deploy hook exists whose URL someone without access to the Vercel project could read, and read it back.
- If these ways cannot all be frozen and reverified, do **not** claim production release qualification.

## Mandatory operator serialization

1. Confirm separately executed independent security QA **PASS** and full CI **PASS**, both against the final exact PR SHA/tree. Do not merge on a partial or failed gate.
2. Freeze other production merges and **manually promoted aliases** for the duration of this single recovery. Inspect the current canonical `katie-mu.vercel.app` alias and its exact deployment ID and SHA.
3. A bound, zero-attempt original mission79 is still an unspent owner authorization. The gate **rejects CLOSE** until normal cron takes its lease, or the exact bound runtime terminally settles an expired unleased window. Do not promote across that rejection or fabricate another binding.
4. Before any deployment can take ownership of the canonical alias, **close** the original DO SQL release gate with the postgres-owner-only `project_org_retest_set_release_gate(...,'closed')`, verifying its recorded active generation/deployment and original owner scope. All mission79 claims fail while closed; do not use ad hoc updates.
4. Promote the reviewed READY production deployment via the supported Vercel deployment alias/promotion API. Read back the **actual canonical alias's** deployment ID and commit SHA from Vercel. The application's own `VERCEL_GIT_COMMIT_SHA` is insufficient proof.
5. Only after confirming that alias mapping, activate the **exact** verified deployment ID and SHA in SQL by `project_org_retest_set_release_gate(...,'active')`. The operator must supply the observed current SQL generation as the fifth RPC argument (use **0** only for initial registration); the database rejects stale CLOSE/OPEN requests under its lock. The new gate generation invalidates every prior worker preflight observation.
6. The runtime must independently observe this current SQL generation, verify the canonical alias, and pass the observed generation to `claim_mission_work_release_epoch`. PostgreSQL rechecks **the same exact generation** under the existing global claim locks. Older worker deployments may use the legacy claim function only for unrelated ordinary missions, not renewed mission79.
7. Record a **separate owner-chosen future cutoff** using Katie's authenticated first-party UI. The original expired 2026-11-18 14:00 UTC cutoff is immutable; the owner must pick the new date/time, not the operator. No default deadline, receipt synthesis, cap increase, or worker commission is allowed.
8. After a real owner receipt, bind the exact current release to mission79 using the first-party owner control. Allow normal cron to claim the existing assignment. Stop at the first actual LLM management outcome and verify its saved decision/assignments. Do not manually invoke the provider.
9. If the release gate or alias changes, **close the SQL gate before any further alias promotion**, and stop; do not retry paid inference or renew the owner authority without explicit approval.

**Limitations:** No application or database mechanism can prevent an unrelated privileged Vercel administrator from manually moving the alias outside this operator protocol. The auto-assignment setting, restricted postgres-owner gate setter, generation-pinned worker claim, current-alias verification, and explicit release freeze are complementary controls. If manual alias ownership cannot be exclusively controlled and reverified, do **not** claim production release qualification.
