-- General release phase for Developer Orchestrator projects.
--
-- A completed project (verified head, deployed browser acceptance bound to it)
-- may be carried to production ONLY under a committed owner authorization whose
-- stored delivery plan contains the stage {"id":"release","target":"production"}.
-- This migration adds the state of that release, nothing else: it does not
-- change any existing function, guard, table or grant, and an application
-- release that predates it keeps working unchanged.
--
-- project_releases holds one row per project + verified head. Every change goes
-- through the SECURITY DEFINER functions below (row lock, lease, monotonic
-- transitions, evidence of the previous step required, idempotent re-entry) and
-- is appended to project_events as project_release_* events. A release never
-- changes work_projects.status or the verified evidence of the project.
begin;

create table if not exists public.project_releases (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.work_projects(id),
  verified_sha text not null check (verified_sha ~ '^[a-f0-9]{40}$'),
  target text not null default 'production' check (target = 'production'),
  -- Immutable binding, derived by SQL from committed project state at request time.
  task_id uuid not null,
  issue_number bigint not null check (issue_number > 0),
  repository text not null check (repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  development_run_id bigint not null check (development_run_id > 0),
  scope_prefixes jsonb not null check (jsonb_typeof(scope_prefixes) = 'array'),
  scope_hash text not null check (scope_hash ~ '^[a-f0-9]{64}$'),
  contract_hash text not null check (contract_hash ~ '^[a-f0-9]{64}$'),
  authorization_id uuid not null,
  state text not null default 'requested' check (state in (
    'requested','integrating','qualifying','preview_verified','merging','merged',
    'awaiting_production','live_verifying','released','failed')),
  attempt integer not null default 1 check (attempt between 1 and 10),
  retries integer not null default 0 check (retries between 0 and 10),
  -- Signed dispatch of the trusted release workflow (claim precedes the write).
  dispatch_phase text check (dispatch_phase in ('integrate','merge')),
  dispatch_nonce text check (dispatch_nonce ~ '^[a-f0-9]{32}$'),
  dispatch_count integer not null default 0 check (dispatch_count between 0 and 10),
  dispatched_at timestamptz,
  -- Integration evidence of the current attempt.
  default_branch text check (default_branch ~ '^[A-Za-z0-9._/-]{1,200}$'),
  base_sha text check (base_sha ~ '^[a-f0-9]{40}$'),
  integration_branch text check (integration_branch ~ '^release/[a-f0-9]{8}-[a-f0-9]{12}(-r[0-9]{1,2})?$'),
  integration_sha text check (integration_sha ~ '^[a-f0-9]{40}$'),
  pr_number bigint check (pr_number > 0),
  qualification_run_id bigint check (qualification_run_id > 0),
  qualification_conclusion text check (qualification_conclusion = 'success'),
  preview_deployment_id bigint check (preview_deployment_id > 0),
  preview_status_id bigint check (preview_status_id > 0),
  preview_url text check (preview_url ~ '^https://[a-z0-9.-]+/' and length(preview_url) <= 2000),
  preview_acceptance jsonb,
  -- Merge evidence.
  merge_sha text check (merge_sha ~ '^[a-f0-9]{40}$'),
  migration_run_id bigint check (migration_run_id > 0),
  migration_conclusion text check (migration_conclusion = 'success'),
  -- Production evidence.
  production_deployment_id bigint check (production_deployment_id > 0),
  production_status_id bigint check (production_status_id > 0),
  production_url text check (production_url ~ '^https://[a-z0-9.-]+/$' and length(production_url) <= 2000),
  -- The commit the production runtime itself runs (it equals the default-branch head and contains the merge).
  production_commit text check (production_commit ~ '^[a-f0-9]{40}$'),
  live_acceptance jsonb,
  acceptance_attempts integer not null default 0 check (acceptance_attempts between 0 and 20),
  -- Typed failure and typed impediment.
  failure_reason text check (failure_reason ~ '^[a-z][a-z0-9_]{2,63}$'),
  failure_evidence jsonb,
  failed_from text,
  impediment jsonb,
  -- Closure of a released project.
  issue_comment_id bigint check (issue_comment_id > 0),
  issue_closed_at timestamptz,
  published_at timestamptz,
  closed_at timestamptz,
  -- Scheduling.
  lease uuid,
  lease_until timestamptz,
  next_check_at timestamptz not null default now(),
  -- Timestamps.
  state_since timestamptz not null default now(),
  requested_at timestamptz not null default now(),
  integrating_at timestamptz,
  qualifying_at timestamptz,
  preview_verified_at timestamptz,
  merging_at timestamptz,
  merged_at timestamptz,
  awaiting_production_at timestamptz,
  live_verifying_at timestamptz,
  released_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, verified_sha)
);
create index if not exists project_releases_due on public.project_releases (next_check_at) where closed_at is null;

alter table public.project_releases enable row level security;
revoke all on table public.project_releases from public, anon, authenticated, service_role;
grant select on table public.project_releases to service_role;

create or replace function public.project_release_state_rank(p_state text) returns integer
language sql immutable set search_path = public, pg_temp as $$
  select case p_state
    when 'requested' then 1 when 'integrating' then 2 when 'qualifying' then 3
    when 'preview_verified' then 4 when 'merging' then 5 when 'merged' then 6
    when 'awaiting_production' then 7 when 'live_verifying' then 8 when 'released' then 9
    when 'failed' then 100 else null end
$$;

-- The one branch name a release attempt may use. The trusted workflow and the
-- server derive the same name from the same three values.
create or replace function public.project_release_branch(p_project uuid, p_sha text, p_attempt integer) returns text
language sql immutable set search_path = public, pg_temp as $$
  select 'release/' || left(replace(p_project::text, '-', ''), 8) || '-' || left(p_sha, 12)
    || case when p_attempt > 1 then '-r' || p_attempt::text else '' end
$$;

-- Approved scope prefix grammar (the same rule the project plan validator applies).
create or replace function public.project_release_prefix_valid(p_prefix text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_prefix is not null and length(p_prefix) between 3 and 200
    and p_prefix ~ '^(app|apps|components|lib|public|tests|docs)/[][a-zA-Z0-9_./-]+/?$'
    and p_prefix !~ '(^|/)[.]{1,2}(/|$)'
    and p_prefix !~ '[.]env|[.]github|(^|/)[.]git(/|$)|node_modules'
$$;

create or replace function public.project_release_plan_covers(p_plan jsonb, p_target text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_plan->>'kind' = 'delivery-plan-v1'
    and jsonb_typeof(p_plan->'stages') = 'array'
    and exists (
      select 1 from jsonb_array_elements(case when jsonb_typeof(p_plan->'stages') = 'array' then p_plan->'stages' else '[]'::jsonb end) stage
      where jsonb_typeof(stage.value) = 'object' and stage.value->>'id' = 'release' and stage.value->>'target' = p_target), false)
$$;

-- The single source of release consent. Returns the approval row created by the
-- LATEST explicit owner decision (an approved lifecycle owner proposal) for the
-- project's current approved scope, and only when the delivery plan the owner
-- decided AND the plan stored on that approval both contain the stage
-- {"id":"release","target":"production"}. An automatic initial delegation, a
-- legacy approval without a plan, a plan that targets a Preview, a decision that
-- predates the current scope approval, or an authority revoked as a whole yield
-- NULL. Nothing else in the system grants a production release.
create or replace function public.project_release_authorization(p_project uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  with governing as (
    select root.id, root.owner_id, root.developer_proposal_id,
           root.developer_authority->'delivery' as delivery, proposal.proposal as proposal,
           decision.created_at as decided_at, project.approved_hash, project.actor_id, project.chat_id
    from work_projects project
    join benchmark_native_spending_approvals root on root.project_id = project.id
    join benchmark_lifecycle_decisions decision
      on decision.developer_approval_id = root.id and decision.proposal_id = root.developer_proposal_id
    join benchmark_lifecycle_proposals proposal on proposal.id = decision.proposal_id
    where project.id = p_project
      and project.approved_hash is not null and project.approval_hash = project.approved_hash
      and root.developer_authority is not null and root.trial_id is null
      and root.developer_authority->>'scopeHash' = project.approved_hash
      and root.actor_id = project.actor_id and root.chat_id = project.chat_id
      and decision.decision = 'approved' and decision.owner_id = root.owner_id
      and proposal.owner_id = root.owner_id and proposal.project_id = project.id
      and proposal.task_id = root.task_id
      and proposal.proposal->>'version' = 'lifecycle-owner-proposal-v1'
    order by decision.created_at desc, root.created_at desc, root.id desc
    limit 1
  )
  select governing.id from governing
  where project_release_plan_covers(
          case when governing.delivery->>'kind' = 'delivery-authorization-v1'
               then governing.delivery->'plan' else governing.delivery end, 'production')
    and project_release_plan_covers(governing.proposal#>'{proposed,delivery}', 'production')
    and standalone_verify_scope(governing.owner_id, governing.actor_id, governing.chat_id)
    and exists (
      select 1 from benchmark_native_spending_approvals live
      where live.project_id = p_project and live.owner_id = governing.owner_id
        and live.revoked_at is null and live.developer_authority is not null
        and (live.id = governing.id
          or live.developer_authority#>>'{delivery,rootApprovalId}' = governing.id::text
          or live.developer_authority#>>'{delivery,proposalId}' = governing.developer_proposal_id))
    and not exists (
      select 1 from project_events approved
      where approved.project_id = p_project and approved.event = 'approve'
        and approved.data->>'approval_hash' = governing.approved_hash
        and approved.created_at > governing.decided_at)
    and not exists (
      select 1 from project_scope_ratification_approvals ratified
      where ratified.project_id = p_project and ratified.scope_hash = governing.approved_hash
        and ratified.approved_at > governing.decided_at)
$$;

create or replace function public.project_release_authorized(p_project uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.project_release_authorization(p_project) is not null
$$;

-- Declarative invariants of a release row, enforced for every writer.
create or replace function public.project_release_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  old_rank integer;
  new_rank integer;
begin
  if tg_op = 'DELETE' then
    raise exception 'PROJECT_RELEASE_HISTORY_IMMUTABLE';
  end if;
  if tg_op = 'INSERT' then
    if new.state <> 'requested' or new.attempt <> 1 or new.retries <> 0 or new.dispatch_count <> 0
      or new.acceptance_attempts <> 0
      or num_nonnulls(new.dispatch_phase, new.dispatch_nonce, new.dispatched_at, new.default_branch, new.base_sha,
        new.integration_branch, new.integration_sha, new.pr_number, new.qualification_run_id,
        new.qualification_conclusion, new.preview_deployment_id, new.preview_status_id, new.preview_url,
        new.preview_acceptance, new.merge_sha, new.migration_run_id, new.migration_conclusion,
        new.production_deployment_id, new.production_status_id, new.production_url, new.production_commit,
        new.live_acceptance, new.failure_reason, new.failure_evidence, new.failed_from, new.impediment, new.issue_comment_id,
        new.issue_closed_at, new.published_at, new.closed_at, new.integrating_at, new.qualifying_at,
        new.preview_verified_at, new.merging_at, new.merged_at, new.awaiting_production_at,
        new.live_verifying_at, new.released_at, new.failed_at) <> 0
    then raise exception 'PROJECT_RELEASE_MUST_START_REQUESTED';
    end if;
    return new;
  end if;

  if (new.id, new.project_id, new.verified_sha, new.target, new.task_id, new.issue_number, new.repository,
      new.development_run_id, new.scope_prefixes, new.scope_hash, new.contract_hash, new.authorization_id,
      new.created_at, new.requested_at)
    is distinct from
     (old.id, old.project_id, old.verified_sha, old.target, old.task_id, old.issue_number, old.repository,
      old.development_run_id, old.scope_prefixes, old.scope_hash, old.contract_hash, old.authorization_id,
      old.created_at, old.requested_at)
  then raise exception 'PROJECT_RELEASE_BINDING_IMMUTABLE';
  end if;

  old_rank := public.project_release_state_rank(old.state);
  new_rank := public.project_release_state_rank(new.state);
  if new.state is distinct from old.state then
    if old.state = 'released' then
      raise exception 'PROJECT_RELEASE_TERMINAL';
    elsif old.state = 'failed' then
      -- Only the explicit operator retry reopens a failed release, exactly once
      -- per retry, at the point its retained evidence supports.
      if new.retries <> old.retries + 1 or not (
          (old.merge_sha is null and new.state = 'requested' and new.attempt = old.attempt + 1)
          or (old.merge_sha is not null and new.attempt = old.attempt and new.state =
              case old.failed_from when 'merging' then 'merging' when 'merged' then 'merged'
                else 'awaiting_production' end))
      then raise exception 'PROJECT_RELEASE_TERMINAL';
      end if;
    elsif new.retries <> old.retries then
      raise exception 'PROJECT_RELEASE_TRANSITION_INVALID';
    elsif new.state = 'failed' then
      null;
    elsif new.state = 'requested' then
      -- Re-integration: only before anything was merged, as a new attempt.
      if old_rank > public.project_release_state_rank('merging') or old.merge_sha is not null
        or new.attempt <> old.attempt + 1
      then raise exception 'PROJECT_RELEASE_TRANSITION_INVALID';
      end if;
    elsif new_rank is distinct from old_rank + 1 or new.attempt <> old.attempt then
      raise exception 'PROJECT_RELEASE_TRANSITION_NOT_MONOTONIC';
    end if;
  elsif new.attempt <> old.attempt or new.retries <> old.retries then
    raise exception 'PROJECT_RELEASE_TRANSITION_INVALID';
  end if;

  -- Evidence recorded for an attempt never changes inside that attempt.
  if new.attempt = old.attempt and new.retries = old.retries and (
       (old.default_branch is not null and new.default_branch is distinct from old.default_branch)
    or (old.base_sha is not null and new.base_sha is distinct from old.base_sha)
    or (old.integration_branch is not null and new.integration_branch is distinct from old.integration_branch)
    or (old.integration_sha is not null and new.integration_sha is distinct from old.integration_sha)
    or (old.pr_number is not null and new.pr_number is distinct from old.pr_number)
    or (old.qualification_run_id is not null and new.qualification_run_id is distinct from old.qualification_run_id)
    or (old.qualification_conclusion is not null and new.qualification_conclusion is distinct from old.qualification_conclusion)
    or (old.preview_deployment_id is not null and new.preview_deployment_id is distinct from old.preview_deployment_id)
    or (old.preview_status_id is not null and new.preview_status_id is distinct from old.preview_status_id)
    or (old.preview_url is not null and new.preview_url is distinct from old.preview_url)
    or (old.preview_acceptance is not null and new.preview_acceptance is distinct from old.preview_acceptance)
    or (old.migration_run_id is not null and new.migration_run_id is distinct from old.migration_run_id)
    or (old.migration_conclusion is not null and new.migration_conclusion is distinct from old.migration_conclusion)
    or (old.production_deployment_id is not null and new.production_deployment_id is distinct from old.production_deployment_id)
    or (old.production_status_id is not null and new.production_status_id is distinct from old.production_status_id)
    or (old.production_url is not null and new.production_url is distinct from old.production_url)
    or (old.production_commit is not null and new.production_commit is distinct from old.production_commit)
    or (old.live_acceptance is not null and new.live_acceptance is distinct from old.live_acceptance)
    or (old.failure_reason is not null and new.failure_reason is distinct from old.failure_reason)
    or (old.failed_from is not null and new.failed_from is distinct from old.failed_from)
    or (old.issue_comment_id is not null and new.issue_comment_id is distinct from old.issue_comment_id)
    or (old.issue_closed_at is not null and new.issue_closed_at is distinct from old.issue_closed_at)
    or (old.published_at is not null and new.published_at is distinct from old.published_at)
    or (old.closed_at is not null and new.closed_at is distinct from old.closed_at))
  then raise exception 'PROJECT_RELEASE_EVIDENCE_IMMUTABLE';
  end if;
  -- A merge, once observed, is permanent for the row.
  if old.merge_sha is not null and new.merge_sha is distinct from old.merge_sha then
    raise exception 'PROJECT_RELEASE_EVIDENCE_IMMUTABLE';
  end if;

  if new.state = 'failed' then
    if new.failure_reason is null or new.failed_from is null or new.failed_at is null or new.closed_at is null
      or public.project_release_state_rank(new.failed_from) is null or new.failed_from in ('failed', 'released')
    then raise exception 'PROJECT_RELEASE_FAILURE_UNTYPED';
    end if;
  else
    if new.failure_reason is not null or new.failed_from is not null or new.failure_evidence is not null
      or new.failed_at is not null
    then raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: failure fields on an open release';
    end if;
    if new_rank >= 2 and num_nulls(new.dispatch_phase, new.dispatch_nonce, new.dispatched_at) > 0 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: dispatch';
    end if;
    if new_rank >= 3 and (num_nulls(new.default_branch, new.base_sha, new.integration_branch, new.integration_sha, new.pr_number) > 0
      or new.integration_branch is distinct from public.project_release_branch(new.project_id, new.verified_sha, new.attempt))
    then raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: integration';
    end if;
    if new_rank >= 4 and (new.qualification_run_id is null or new.qualification_conclusion is distinct from 'success'
      or num_nulls(new.preview_deployment_id, new.preview_status_id, new.preview_url, new.preview_acceptance) > 0
      or new.preview_acceptance->>'passed' is distinct from 'true'
      or new.preview_acceptance->>'headSha' is distinct from new.integration_sha
      or new.preview_acceptance->>'projectId' is distinct from new.project_id::text
      or new.preview_acceptance->>'contractHash' is distinct from new.contract_hash)
    then raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: qualification and preview acceptance';
    end if;
    if new_rank >= 5 and new.state = 'merging' and new.dispatch_phase is distinct from 'merge' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: merge dispatch';
    end if;
    if new_rank >= 6 and (new.merge_sha is null or new.migration_run_id is null
      or new.migration_conclusion is distinct from 'success')
    then raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: merge and migration';
    end if;
    if new_rank >= 7 and new.awaiting_production_at is null then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: production request';
    end if;
    if new_rank >= 8 and num_nulls(new.production_commit, new.production_url) > 0 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: production deployment';
    end if;
    if new_rank >= 9 and (new.live_acceptance is null
      or new.live_acceptance->>'passed' is distinct from 'true'
      or new.live_acceptance->>'headSha' is distinct from new.production_commit
      or new.live_acceptance->>'projectId' is distinct from new.project_id::text
      or new.live_acceptance->>'contractHash' is distinct from new.contract_hash)
    then raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: live acceptance';
    end if;
    -- No evidence ahead of its state.
    if (new_rank < 3 and num_nonnulls(new.default_branch, new.base_sha, new.integration_branch, new.integration_sha,
          new.pr_number, new.qualification_run_id, new.qualification_conclusion) > 0)
      or (new_rank < 4 and num_nonnulls(new.preview_deployment_id, new.preview_status_id, new.preview_url,
          new.preview_acceptance) > 0)
      or (new_rank < 5 and num_nonnulls(new.merge_sha, new.migration_run_id, new.migration_conclusion) > 0)
      or (new_rank < 8 and num_nonnulls(new.production_deployment_id, new.production_status_id, new.production_url,
          new.production_commit) > 0)
      or (new_rank < 9 and num_nonnulls(new.live_acceptance, new.issue_comment_id, new.issue_closed_at,
          new.published_at, new.closed_at) > 0)
    then raise exception 'PROJECT_RELEASE_EVIDENCE_PREMATURE';
    end if;
    -- Closure ends with the publication; the issue steps may be missing only
    -- when that was stated as a typed impediment.
    if new.closed_at is not null and (new.published_at is null
      or (new.issue_closed_at is null and new.impediment->>'kind' is distinct from 'issue_update_unavailable')) then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: closure';
    end if;
    if new.issue_closed_at is not null and new.issue_comment_id is null then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: closure';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists project_release_guard on public.project_releases;
create trigger project_release_guard before insert or update or delete on public.project_releases
  for each row execute function public.project_release_guard();

-- The event trail is append-only and written by the release functions only.
create or replace function public.project_release_event_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'PROJECT_RELEASE_HISTORY_IMMUTABLE';
  end if;
  if current_user in ('service_role', 'anon', 'authenticated') then
    raise exception 'PROJECT_RELEASE_EVENT_DENIED';
  end if;
  return new;
end $$;

drop trigger if exists project_release_event_insert on public.project_events;
create trigger project_release_event_insert before insert on public.project_events
  for each row when (left(new.event, 16) = 'project_release_')
  execute function public.project_release_event_guard();
drop trigger if exists project_release_event_immutable on public.project_events;
create trigger project_release_event_immutable before update or delete on public.project_events
  for each row when (left(old.event, 16) = 'project_release_')
  execute function public.project_release_event_guard();

create or replace function public.project_release_event(p_release public.project_releases, p_event text, p_data jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into project_events(project_id, event, data)
  values (p_release.project_id, p_event, jsonb_build_object(
    'version', 1, 'releaseId', p_release.id, 'verifiedSha', p_release.verified_sha, 'target', p_release.target,
    'repository', p_release.repository, 'attempt', p_release.attempt, 'state', p_release.state)
    || coalesce(p_data, '{}'::jsonb))
$$;

-- Step 1 of the release: completed + authorized + no row -> one 'requested' row.
-- Every binding is derived here from committed state; the caller supplies only
-- the project id. A completed and authorized project whose evidence cannot be
-- bound gets one typed project_release_unavailable event per reason.
create or replace function public.project_release_request(p_project uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p work_projects;
  run project_runs;
  t agent_tasks;
  existing project_releases;
  created project_releases;
  approval uuid;
  prefixes jsonb;
  repository_name text;
  task text;
  issue text;
  run_id text;
  reason text;
begin
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state', 0));
  select * into p from work_projects where id = p_project for update;
  if p.id is null then
    return jsonb_build_object('created', false, 'reason', 'project_missing');
  end if;
  if p.status <> 'completed' or coalesce(p.verified_sha, '') !~ '^[a-f0-9]{40}$' then
    return jsonb_build_object('created', false, 'reason', 'project_not_completed');
  end if;
  select * into existing from project_releases where project_id = p.id and verified_sha = p.verified_sha;
  if existing.id is not null then
    return jsonb_build_object('created', false, 'reason', 'release_exists', 'release', to_jsonb(existing));
  end if;
  approval := project_release_authorization(p.id);
  if approval is null then
    return jsonb_build_object('created', false, 'reason', 'release_not_authorized');
  end if;

  prefixes := p.completion_contract->'allowedPaths';
  if p.approved_hash is null or p.approval_hash is distinct from p.approved_hash
    or p.completion_contract->>'scopeHash' is distinct from p.approved_hash then
    reason := 'scope_binding_invalid';
  elsif p.preview->>'headSha' is distinct from p.verified_sha
    or p.preview#>>'{browserAcceptance,passed}' is distinct from 'true'
    or p.preview#>>'{browserAcceptance,headSha}' is distinct from p.verified_sha
    or coalesce(p.preview#>>'{browserAcceptance,contractHash}', '') !~ '^[a-f0-9]{64}$' then
    reason := 'deployed_acceptance_unbound';
  elsif jsonb_typeof(prefixes) is distinct from 'array' or jsonb_array_length(prefixes) not between 1 and 12
    or exists (select 1 from jsonb_array_elements(prefixes) entry
               where jsonb_typeof(entry.value) <> 'string' or not project_release_prefix_valid(entry.value#>>'{}'))
    or (select count(distinct entry.value) from jsonb_array_elements(prefixes) entry) <> jsonb_array_length(prefixes) then
    reason := 'scope_prefixes_invalid';
  else
    select * into run from project_runs
      where project_id = p.id and kind = 'development' and outcome->>'head' = p.verified_sha
      order by ordinal desc limit 1;
    task := run.outcome->>'taskId';
    if run.id is null or coalesce(task, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      reason := 'verified_task_unbound';
    else
      select * into t from agent_tasks where id = task::uuid;
      select source.repository_full_name into repository_name from repo_sync_runs source where source.id = p.repository_id;
      issue := t.external#>>'{receipt,issue_number}';
      run_id := t.external#>>'{receipt,run_id}';
      if t.id is null or coalesce(repository_name, '') !~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
        or t.repository_full_name is distinct from repository_name
        or t.external#>>'{receipt,repository}' is distinct from repository_name then
        reason := 'repository_binding_invalid';
      elsif t.status <> 'ready' or t.external#>>'{receipt,outcome}' is distinct from 'READY'
        or t.external#>>'{receipt,tested_head_sha}' is distinct from p.verified_sha
        or t.external#>>'{receipt,reviewed_head_sha}' is distinct from p.verified_sha then
        reason := 'ready_receipt_unbound';
      elsif coalesce(issue, '') !~ '^[1-9][0-9]{0,14}$' or coalesce(run_id, '') !~ '^[1-9][0-9]{0,17}$'
        or t.external->>'issueNumber' is distinct from issue then
        reason := 'issue_or_run_unbound';
      end if;
    end if;
  end if;

  if reason is not null then
    if not exists (select 1 from project_events e where e.project_id = p.id
        and e.event = 'project_release_unavailable' and e.data->>'verifiedSha' = p.verified_sha
        and e.data->>'reason' = reason) then
      insert into project_events(project_id, event, data) values (p.id, 'project_release_unavailable',
        jsonb_build_object('version', 1, 'reason', reason, 'verifiedSha', p.verified_sha, 'authorizationId', approval));
    end if;
    return jsonb_build_object('created', false, 'reason', reason);
  end if;

  insert into project_releases(project_id, verified_sha, task_id, issue_number, repository, development_run_id,
    scope_prefixes, scope_hash, contract_hash, authorization_id)
  values (p.id, p.verified_sha, t.id, issue::bigint, repository_name, run_id::bigint, prefixes, p.approved_hash,
    p.preview#>>'{browserAcceptance,contractHash}', approval)
  returning * into created;
  perform project_release_event(created, 'project_release_requested', jsonb_build_object(
    'taskId', created.task_id, 'issueNumber', created.issue_number, 'developmentRunId', created.development_run_id,
    'scopePrefixes', created.scope_prefixes, 'scopeHash', created.scope_hash, 'contractHash', created.contract_hash,
    'authorizationId', created.authorization_id));
  return jsonb_build_object('created', true, 'release', to_jsonb(created));
end $$;

-- One call per scheduler tick: open at most one newly eligible release, then
-- lease at most one release that is due. Returns the leased row or NULL.
create or replace function public.project_release_claim(p_lease_seconds integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  candidate uuid;
  r project_releases;
  seconds integer := least(greatest(coalesce(p_lease_seconds, 180), 30), 900);
begin
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state', 0));
  for candidate in
    select p.id from work_projects p
    where p.status = 'completed' and p.verified_sha is not null
      and not exists (select 1 from project_releases known
                      where known.project_id = p.id and known.verified_sha = p.verified_sha)
      and project_release_authorized(p.id)
      and not exists (select 1 from project_events e where e.project_id = p.id
                      and e.event = 'project_release_unavailable' and e.data->>'verifiedSha' = p.verified_sha)
    order by p.updated_at, p.id
    limit 1
  loop
    perform project_release_request(candidate);
  end loop;
  select * into r from project_releases
    where closed_at is null and next_check_at <= now() and (lease is null or lease_until <= now())
    order by next_check_at, created_at, id
    limit 1 for update skip locked;
  if r.id is null then
    return null;
  end if;
  update project_releases set lease = gen_random_uuid(), lease_until = now() + make_interval(secs => seconds)
    where id = r.id returning * into r;
  return to_jsonb(r);
end $$;

-- Shared entry of every leased mutation: global state lock, row lock, live lease.
create or replace function public.project_release_locked(p_id uuid, p_lease uuid) returns public.project_releases
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
begin
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state', 0));
  select * into r from project_releases where id = p_id for update;
  if r.id is null or p_lease is null or r.lease is distinct from p_lease or r.lease_until is null
    or r.lease_until <= now() then
    raise exception 'PROJECT_RELEASE_LEASE_LOST';
  end if;
  return r;
end $$;

-- The project a release belongs to must still be the completed project with the
-- same verified head. Anything else refuses the step (the caller records a typed
-- failure); it never alters the project.
create or replace function public.project_release_project(p_release public.project_releases, p_require_authority boolean)
returns public.work_projects
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p work_projects;
begin
  select * into p from work_projects where id = p_release.project_id for update;
  if p.id is null or p.status <> 'completed' or p.verified_sha is distinct from p_release.verified_sha
    or p.approved_hash is distinct from p_release.scope_hash or p.approval_hash is distinct from p.approved_hash
    or p.preview#>>'{browserAcceptance,contractHash}' is distinct from p_release.contract_hash then
    raise exception 'PROJECT_RELEASE_PROJECT_CHANGED';
  end if;
  if p_require_authority and not project_release_authorized(p.id) then
    raise exception 'PROJECT_RELEASE_NOT_AUTHORIZED';
  end if;
  return p;
end $$;

create or replace function public.project_release_number(p_evidence jsonb, p_key text) returns bigint
language sql immutable set search_path = public, pg_temp as $$
  select case when jsonb_typeof(p_evidence->p_key) = 'number' and (p_evidence->>p_key) ~ '^[1-9][0-9]{0,17}$'
    then (p_evidence->>p_key)::bigint else null end
$$;

-- Monotonic transitions. Each requires the lease, the unchanged completed
-- project, the evidence of the step it leaves and well-formed evidence of the
-- step it enters. Re-entering the state already reached with the same evidence
-- returns the row unchanged.
create or replace function public.project_release_transition(p_id uuid, p_lease uuid, p_to text, p_evidence jsonb, p_text text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
  p work_projects;
  e jsonb := coalesce(p_evidence, '{}'::jsonb);
  acceptance jsonb;
  note text;
begin
  r := project_release_locked(p_id, p_lease);
  if project_release_state_rank(p_to) is null or p_to in ('requested', 'failed') then
    raise exception 'PROJECT_RELEASE_TRANSITION_INVALID';
  end if;
  if r.state = p_to then
    -- Idempotent re-entry: identical identifying evidence only.
    if (p_to in ('integrating', 'merging') and e->>'nonce' is distinct from r.dispatch_nonce)
      or (p_to = 'qualifying' and (e->>'integrationSha' is distinct from r.integration_sha or e->>'baseSha' is distinct from r.base_sha))
      or (p_to = 'preview_verified' and project_release_number(e, 'statusId') is distinct from r.preview_status_id)
      or (p_to = 'merged' and e->>'mergeSha' is distinct from r.merge_sha)
      or (p_to = 'live_verifying' and e->>'runtimeCommit' is distinct from r.production_commit)
      or (p_to = 'released' and e#>>'{acceptance,headSha}' is distinct from r.production_commit)
    then raise exception 'PROJECT_RELEASE_EVIDENCE_CONFLICT';
    end if;
    return to_jsonb(r);
  end if;
  if project_release_state_rank(p_to) <> project_release_state_rank(r.state) + 1 then
    raise exception 'PROJECT_RELEASE_TRANSITION_NOT_MONOTONIC';
  end if;
  -- Dispatching a repository write requires live owner authority at that moment.
  p := project_release_project(r, p_to in ('integrating', 'merging'));

  if p_to = 'integrating' then
    if coalesce(e->>'nonce', '') !~ '^[a-f0-9]{32}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'integrating', state_since = now(), integrating_at = now(),
      dispatch_phase = 'integrate', dispatch_nonce = e->>'nonce', dispatch_count = 1, dispatched_at = now(),
      acceptance_attempts = 0, impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_integrating', jsonb_build_object(
      'phase', 'integrate', 'nonce', r.dispatch_nonce, 'authorizationId', project_release_authorization(r.project_id)));
  elsif p_to = 'qualifying' then
    if coalesce(e->>'baseSha', '') !~ '^[a-f0-9]{40}$' or coalesce(e->>'integrationSha', '') !~ '^[a-f0-9]{40}$'
      or e->>'integrationSha' = e->>'baseSha' or e->>'integrationSha' = r.verified_sha
      or e->>'integrationBranch' is distinct from project_release_branch(r.project_id, r.verified_sha, r.attempt)
      or project_release_number(e, 'prNumber') is null
      or coalesce(e->>'defaultBranch', '') !~ '^[A-Za-z0-9._/-]{1,200}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'qualifying', state_since = now(), qualifying_at = now(),
      default_branch = e->>'defaultBranch', base_sha = e->>'baseSha', integration_branch = e->>'integrationBranch',
      integration_sha = e->>'integrationSha', pr_number = project_release_number(e, 'prNumber'),
      acceptance_attempts = 0, impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_qualifying', jsonb_build_object(
      'defaultBranch', r.default_branch, 'baseSha', r.base_sha, 'integrationBranch', r.integration_branch,
      'integrationSha', r.integration_sha, 'prNumber', r.pr_number, 'workflowRunId', e->'workflowRunId'));
  elsif p_to = 'preview_verified' then
    acceptance := e->'acceptance';
    if r.qualification_run_id is null or r.qualification_conclusion is distinct from 'success' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_MISSING: qualification';
    end if;
    if project_release_number(e, 'deploymentId') is null or project_release_number(e, 'statusId') is null
      or coalesce(e->>'url', '') !~ '^https://[a-z0-9.-]+/' or jsonb_typeof(acceptance) is distinct from 'object'
      or acceptance->>'passed' is distinct from 'true' or acceptance->>'headSha' is distinct from r.integration_sha
      or acceptance->>'projectId' is distinct from r.project_id::text
      or acceptance->>'contractHash' is distinct from r.contract_hash
      or project_release_number(acceptance, 'deploymentId') is distinct from project_release_number(e, 'deploymentId')
      or project_release_number(acceptance, 'statusId') is distinct from project_release_number(e, 'statusId')
      or acceptance->>'url' is distinct from e->>'url'
      or pg_column_size(acceptance) > 262144 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'preview_verified', state_since = now(), preview_verified_at = now(),
      preview_deployment_id = project_release_number(e, 'deploymentId'),
      preview_status_id = project_release_number(e, 'statusId'), preview_url = e->>'url',
      preview_acceptance = acceptance, acceptance_attempts = 0, impediment = null
      where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_preview_verified', jsonb_build_object(
      'integrationSha', r.integration_sha, 'qualificationRunId', r.qualification_run_id,
      'deploymentId', r.preview_deployment_id, 'statusId', r.preview_status_id, 'url', r.preview_url,
      'checkedAt', acceptance->'checkedAt', 'checks', jsonb_array_length(coalesce(acceptance->'checks', '[]'::jsonb))));
  elsif p_to = 'merging' then
    if coalesce(e->>'nonce', '') !~ '^[a-f0-9]{32}$' or e->>'nonce' = r.dispatch_nonce
      or e->>'expectedHead' is distinct from r.integration_sha or e->>'expectedBase' is distinct from r.base_sha then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'merging', state_since = now(), merging_at = now(),
      dispatch_phase = 'merge', dispatch_nonce = e->>'nonce', dispatch_count = 1, dispatched_at = now(),
      impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_merging', jsonb_build_object(
      'phase', 'merge', 'nonce', r.dispatch_nonce, 'expectedHead', r.integration_sha, 'expectedBase', r.base_sha,
      'prNumber', r.pr_number, 'authorizationId', project_release_authorization(r.project_id)));
  elsif p_to = 'merged' then
    if coalesce(e->>'mergeSha', '') !~ '^[a-f0-9]{40}$' or (r.merge_sha is not null and r.merge_sha <> e->>'mergeSha')
      or e->>'mergeSha' in (r.base_sha, r.verified_sha)
      or project_release_number(e, 'migrationRunId') is null or e->>'migrationConclusion' is distinct from 'success' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'merged', state_since = now(), merged_at = now(),
      merge_sha = e->>'mergeSha', migration_run_id = project_release_number(e, 'migrationRunId'),
      migration_conclusion = 'success', impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_merged', jsonb_build_object(
      'mergeSha', r.merge_sha, 'integrationSha', r.integration_sha, 'baseSha', r.base_sha, 'prNumber', r.pr_number,
      'migrationRunId', r.migration_run_id, 'migrationConclusion', r.migration_conclusion));
  elsif p_to = 'awaiting_production' then
    update project_releases set state = 'awaiting_production', state_since = now(), awaiting_production_at = now(),
      impediment = null where id = r.id returning * into r;
    -- The explicit, machine-readable request to whoever holds deployment authority.
    perform project_release_event(r, 'project_release_awaiting_production', jsonb_build_object(
      'request', 'production_deployment', 'environment', 'production', 'commitSha', r.merge_sha,
      'ref', r.default_branch, 'prNumber', r.pr_number, 'migrationRunId', r.migration_run_id,
      'statement', 'production deployment of ' || r.merge_sha || ' required',
      'window', 'Until production runs this commit, production differs from the default-branch head: owner approvals and native dispatch pause.'));
    note := 'Release: production deployment of ' || r.merge_sha || ' required (' || r.repository
      || '). Until production runs it, owner approvals and native dispatch pause. The release continues by itself once production runs it.';
  elsif p_to = 'live_verifying' then
    -- Proof of production is the runtime itself: the server that records this runs
    -- as production at a commit that is the default-branch head and is (or
    -- contains) the merge. A build status or deployment record alone never counts.
    if coalesce(e->>'url', '') !~ '^https://[a-z0-9.-]+/$' or e->>'commitSha' is distinct from r.merge_sha
      or e->>'environment' is distinct from 'production'
      or coalesce(e->>'runtimeCommit', '') !~ '^[a-f0-9]{40}$' or e->>'defaultHead' is distinct from e->>'runtimeCommit'
      or not coalesce(e->>'runtimeCommit' = r.merge_sha or e->>'containsMerge' = 'true', false) then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'live_verifying', state_since = now(), live_verifying_at = now(),
      production_url = e->>'url', production_commit = e->>'runtimeCommit',
      acceptance_attempts = 0, impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_live_verifying', jsonb_build_object(
      'commitSha', r.merge_sha, 'runtimeCommit', r.production_commit, 'defaultHead', e->>'defaultHead',
      'url', r.production_url, 'deploymentId', e->'deploymentId'));
    note := 'Release: production runs ' || r.production_commit || ' (contains ' || r.merge_sha || '); live acceptance is running.';
  elsif p_to = 'released' then
    acceptance := e->'acceptance';
    if jsonb_typeof(acceptance) is distinct from 'object' or acceptance->>'passed' is distinct from 'true'
      or acceptance->>'headSha' is distinct from r.production_commit
      or acceptance->>'projectId' is distinct from r.project_id::text
      or acceptance->>'contractHash' is distinct from r.contract_hash
      or left(coalesce(acceptance->>'url', ''), length(r.production_url)) is distinct from r.production_url
      or pg_column_size(acceptance) > 262144 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set state = 'released', state_since = now(), released_at = now(),
      live_acceptance = acceptance, impediment = null where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_released', jsonb_build_object(
      'mergeSha', r.merge_sha, 'prNumber', r.pr_number, 'productionCommit', r.production_commit,
      'url', acceptance->>'url', 'checkedAt', acceptance->'checkedAt',
      'checks', jsonb_array_length(coalesce(acceptance->'checks', '[]'::jsonb))));
    note := 'Released to production: ' || (acceptance->>'url') || ' (commit ' || r.merge_sha || ').';
  end if;

  if note is not null then
    update work_projects set detail = note, updated_at = now() where id = r.project_id;
  end if;
  if p_text is not null and length(p_text) between 1 and 12000 then
    perform project_publish(r.project_id, p_text);
  end if;
  update project_releases set next_check_at = now() where id = r.id returning * into r;
  return to_jsonb(r);
end $$;

-- Evidence and bookkeeping that does not change the state.
create or replace function public.project_release_record(p_id uuid, p_lease uuid, p_kind text, p_evidence jsonb, p_text text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
  p work_projects;
  e jsonb := coalesce(p_evidence, '{}'::jsonb);
  note text;
  published boolean;
begin
  r := project_release_locked(p_id, p_lease);
  if r.state = 'failed' then
    raise exception 'PROJECT_RELEASE_TERMINAL';
  end if;
  if p_kind = 'dispatch' then
    -- A lost or expired dispatch is sent again under a new nonce, a bounded number of times.
    if r.state not in ('integrating', 'merging') or coalesce(e->>'nonce', '') !~ '^[a-f0-9]{32}$'
      or e->>'nonce' = r.dispatch_nonce or r.dispatch_count >= 5 then
      raise exception 'PROJECT_RELEASE_DISPATCH_REFUSED';
    end if;
    p := project_release_project(r, true);
    update project_releases set dispatch_nonce = e->>'nonce', dispatch_count = dispatch_count + 1, dispatched_at = now()
      where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_redispatched', jsonb_build_object(
      'phase', r.dispatch_phase, 'nonce', r.dispatch_nonce, 'count', r.dispatch_count, 'reason', e->'reason'));
  elsif p_kind = 'qualification' then
    if r.state <> 'qualifying' or project_release_number(e, 'runId') is null
      or e->>'conclusion' is distinct from 'success' or e->>'headSha' is distinct from r.integration_sha then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.qualification_run_id is null then
      update project_releases set qualification_run_id = project_release_number(e, 'runId'),
        qualification_conclusion = 'success' where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_qualified', jsonb_build_object(
        'integrationSha', r.integration_sha, 'runId', r.qualification_run_id, 'conclusion', 'success', 'url', e->'url'));
    elsif r.qualification_run_id <> project_release_number(e, 'runId') then
      raise exception 'PROJECT_RELEASE_EVIDENCE_CONFLICT';
    end if;
  elsif p_kind = 'merge' then
    if r.state <> 'merging' or coalesce(e->>'mergeSha', '') !~ '^[a-f0-9]{40}$'
      or e->>'mergeSha' in (r.base_sha, r.verified_sha) then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.merge_sha is null then
      update project_releases set merge_sha = e->>'mergeSha' where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_merge_observed', jsonb_build_object(
        'mergeSha', r.merge_sha, 'integrationSha', r.integration_sha, 'baseSha', r.base_sha, 'prNumber', r.pr_number));
    elsif r.merge_sha <> e->>'mergeSha' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_CONFLICT';
    end if;
  elsif p_kind = 'acceptance_attempt' then
    if r.state not in ('qualifying', 'live_verifying') or r.acceptance_attempts >= 20 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set acceptance_attempts = acceptance_attempts + 1 where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_acceptance_attempt', jsonb_build_object(
      'attempts', r.acceptance_attempts, 'headSha', e->'headSha', 'url', e->'url', 'failures', e->'failures'));
  elsif p_kind = 'impediment' then
    -- A stuck step is stated once per kind, visibly, instead of looping silently.
    if coalesce(e->>'kind', '') !~ '^[a-z][a-z0-9_]{2,63}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.impediment->>'kind' is distinct from e->>'kind' or r.impediment->>'state' is distinct from r.state then
      update project_releases set impediment = jsonb_build_object('kind', e->>'kind', 'state', r.state,
        'detail', e->'detail', 'minimumAction', e->'minimumAction', 'at', now()) where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_impediment', r.impediment);
      note := 'Release waiting (' || (e->>'kind') || '): ' || left(coalesce(e->>'minimumAction', e->>'detail', 'see release evidence'), 600);
    else
      p_text := null;
    end if;
  elsif p_kind = 'issue_commented' then
    if r.state <> 'released' or project_release_number(e, 'commentId') is null then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.issue_comment_id is null then
      update project_releases set issue_comment_id = project_release_number(e, 'commentId') where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_issue_commented', jsonb_build_object(
        'issueNumber', r.issue_number, 'commentId', r.issue_comment_id));
    end if;
  elsif p_kind = 'issue_closed' then
    if r.state <> 'released' or r.issue_comment_id is null then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.issue_closed_at is null then
      update project_releases set issue_closed_at = now() where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_issue_closed', jsonb_build_object('issueNumber', r.issue_number));
    end if;
  elsif p_kind = 'published' then
    if r.state <> 'released' or p_text is null or length(p_text) not between 1 and 12000
      or (r.issue_closed_at is null and r.impediment->>'kind' is distinct from 'issue_update_unavailable') then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.published_at is null then
      select * into p from work_projects where id = r.project_id for update;
      published := p.id is not null and p.status = 'completed' and p.verified_sha is not distinct from r.verified_sha;
      if published then
        perform project_publish(r.project_id, p_text);
        update work_projects set result = p_text, updated_at = now() where id = r.project_id;
      end if;
      update project_releases set published_at = now(), closed_at = now(), lease = null, lease_until = null
        where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_closed', jsonb_build_object(
        'issueNumber', r.issue_number, 'commentId', r.issue_comment_id, 'issueClosed', r.issue_closed_at is not null,
        'published', published, 'mergeSha', r.merge_sha, 'url', r.live_acceptance->>'url'));
    end if;
    p_text := null;
  else
    raise exception 'PROJECT_RELEASE_RECORD_UNKNOWN';
  end if;
  if note is not null then
    update work_projects set detail = note, updated_at = now() where id = r.project_id;
  end if;
  if p_text is not null and length(p_text) between 1 and 12000 then
    perform project_publish(r.project_id, p_text);
  end if;
  return to_jsonb(r);
end $$;

create or replace function public.project_release_close_failed(p_release public.project_releases, p_reason text, p_evidence jsonb, p_text text)
returns public.project_releases
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
begin
  if p_release.state in ('failed', 'released') then
    raise exception 'PROJECT_RELEASE_TERMINAL';
  end if;
  if coalesce(p_reason, '') !~ '^[a-z][a-z0-9_]{2,63}$' or pg_column_size(coalesce(p_evidence, '{}'::jsonb)) > 262144 then
    raise exception 'PROJECT_RELEASE_FAILURE_UNTYPED';
  end if;
  update project_releases set state = 'failed', failed_from = p_release.state, failure_reason = p_reason,
    failure_evidence = coalesce(p_evidence, '{}'::jsonb), failed_at = now(), closed_at = now(), state_since = now(),
    lease = null, lease_until = null where id = p_release.id returning * into r;
  perform project_release_event(r, 'project_release_failed', jsonb_build_object(
    'reason', r.failure_reason, 'failedFrom', r.failed_from, 'evidence', r.failure_evidence,
    'integrationSha', r.integration_sha, 'mergeSha', r.merge_sha, 'prNumber', r.pr_number));
  -- The project stays completed with its verified evidence; only the note changes.
  update work_projects set detail = 'Release to production stopped (' || r.failure_reason || ' during ' || r.failed_from
    || '). The completed project and its verified evidence are unchanged.', updated_at = now()
    where id = r.project_id and status = 'completed' and verified_sha = r.verified_sha;
  if p_text is not null and length(p_text) between 1 and 12000
    and exists (select 1 from work_projects where id = r.project_id and status = 'completed' and verified_sha = r.verified_sha) then
    perform project_publish(r.project_id, p_text);
  end if;
  return r;
end $$;

-- Terminal, typed failure. Never touches the project's status or evidence.
create or replace function public.project_release_fail(p_id uuid, p_lease uuid, p_reason text, p_evidence jsonb, p_text text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
begin
  r := project_release_locked(p_id, p_lease);
  if r.state = 'failed' then
    return to_jsonb(r);
  end if;
  return to_jsonb(project_release_close_failed(r, p_reason, p_evidence, p_text));
end $$;

-- The default branch moved (or the integration became unusable) before anything
-- was merged: archive the attempt in the trail and start a fresh integration.
create or replace function public.project_release_reintegrate(p_id uuid, p_lease uuid, p_reason text, p_evidence jsonb, p_max_attempts integer)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
  p work_projects;
  archived jsonb;
begin
  r := project_release_locked(p_id, p_lease);
  if r.state not in ('integrating', 'qualifying', 'preview_verified', 'merging') or r.merge_sha is not null
    or coalesce(p_reason, '') !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'PROJECT_RELEASE_TRANSITION_INVALID';
  end if;
  if r.attempt >= least(greatest(coalesce(p_max_attempts, 1), 1), 10) then
    raise exception 'PROJECT_RELEASE_ATTEMPTS_EXHAUSTED';
  end if;
  p := project_release_project(r, true);
  archived := jsonb_build_object('reason', p_reason, 'evidence', coalesce(p_evidence, '{}'::jsonb),
    'previousState', r.state, 'previousAttempt', r.attempt, 'baseSha', r.base_sha,
    'integrationBranch', r.integration_branch, 'integrationSha', r.integration_sha, 'prNumber', r.pr_number,
    'qualificationRunId', r.qualification_run_id, 'previewDeploymentId', r.preview_deployment_id,
    'previewStatusId', r.preview_status_id);
  update project_releases set state = 'requested', attempt = attempt + 1, state_since = now(), next_check_at = now(),
    dispatch_phase = null, dispatch_nonce = null, dispatch_count = 0, dispatched_at = null,
    default_branch = null, base_sha = null, integration_branch = null, integration_sha = null, pr_number = null,
    qualification_run_id = null, qualification_conclusion = null, preview_deployment_id = null,
    preview_status_id = null, preview_url = null, preview_acceptance = null, acceptance_attempts = 0,
    impediment = null, integrating_at = null, qualifying_at = null, preview_verified_at = null, merging_at = null
    where id = r.id returning * into r;
  perform project_release_event(r, 'project_release_reintegrating', archived);
  return to_jsonb(r);
end $$;

-- End of a tick: give the lease back and say when the release is due again.
create or replace function public.project_release_yield(p_id uuid, p_lease uuid, p_delay_seconds integer) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
begin
  select * into r from project_releases where id = p_id for update;
  if r.id is null or p_lease is null or r.lease is distinct from p_lease then
    return false;
  end if;
  update project_releases set lease = null, lease_until = null,
    next_check_at = greatest(next_check_at, now() + make_interval(secs => least(greatest(coalesce(p_delay_seconds, 0), 0), 3600)))
    where id = r.id;
  return true;
end $$;

-- Operator-only controls (never callable by the application runtime).
create or replace function public.project_release_cancel(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
begin
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state', 0));
  select * into r from project_releases where id = p_id for update;
  if r.id is null or r.state in ('failed', 'released') or r.merge_sha is not null then
    raise exception 'PROJECT_RELEASE_CANCEL_REFUSED';
  end if;
  return to_jsonb(project_release_close_failed(r, 'cancelled_by_operator',
    jsonb_build_object('reason', left(coalesce(p_reason, ''), 600)), null));
end $$;

create or replace function public.project_release_retry(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_releases;
  p work_projects;
  resumed text;
  archived jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state', 0));
  select * into r from project_releases where id = p_id for update;
  if r.id is null or r.state <> 'failed' or r.retries >= 10 or (r.merge_sha is null and r.attempt >= 10) then
    raise exception 'PROJECT_RELEASE_RETRY_REFUSED';
  end if;
  -- Same preconditions as a first request: unchanged completed project, live owner authority.
  p := project_release_project(r, true);
  archived := jsonb_build_object('operatorReason', left(coalesce(p_reason, ''), 600), 'failureReason', r.failure_reason,
    'failedFrom', r.failed_from, 'failureEvidence', r.failure_evidence, 'previousAttempt', r.attempt,
    'baseSha', r.base_sha, 'integrationSha', r.integration_sha, 'prNumber', r.pr_number, 'mergeSha', r.merge_sha,
    'productionUrl', r.production_url, 'productionCommit', r.production_commit);
  if r.merge_sha is null then
    update project_releases set state = 'requested', attempt = attempt + 1, retries = retries + 1,
      state_since = now(), next_check_at = now(), closed_at = null, failed_at = null,
      failure_reason = null, failure_evidence = null, failed_from = null, impediment = null,
      dispatch_phase = null, dispatch_nonce = null, dispatch_count = 0, dispatched_at = null,
      default_branch = null, base_sha = null, integration_branch = null, integration_sha = null, pr_number = null,
      qualification_run_id = null, qualification_conclusion = null, preview_deployment_id = null,
      preview_status_id = null, preview_url = null, preview_acceptance = null, acceptance_attempts = 0,
      integrating_at = null, qualifying_at = null, preview_verified_at = null, merging_at = null
      where id = r.id returning * into r;
  else
    resumed := case r.failed_from when 'merging' then 'merging' when 'merged' then 'merged' else 'awaiting_production' end;
    update project_releases set state = resumed, retries = retries + 1, state_since = now(), next_check_at = now(),
      closed_at = null, failed_at = null, failure_reason = null, failure_evidence = null, failed_from = null,
      impediment = null, acceptance_attempts = 0, dispatch_count = least(dispatch_count, 1),
      production_deployment_id = null, production_status_id = null, production_url = null, production_commit = null,
      live_acceptance = null, live_verifying_at = null
      where id = r.id returning * into r;
  end if;
  perform project_release_event(r, 'project_release_retried', archived);
  return to_jsonb(r);
end $$;

-- Read-only explanation of why a project is, or is not, being released.
create or replace function public.project_release_eligibility(p_project uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'projectId', p.id, 'status', p.status, 'verifiedSha', p.verified_sha,
    'completed', p.status = 'completed' and p.verified_sha is not null,
    'deployedAcceptanceBound', coalesce(p.preview#>>'{browserAcceptance,passed}' = 'true'
      and p.preview#>>'{browserAcceptance,headSha}' = p.verified_sha, false),
    'authorized', project_release_authorized(p.id),
    'authorizationId', project_release_authorization(p.id),
    'release', (select jsonb_build_object('id', r.id, 'state', r.state, 'attempt', r.attempt,
        'failureReason', r.failure_reason, 'impediment', r.impediment, 'mergeSha', r.merge_sha)
      from project_releases r where r.project_id = p.id and r.verified_sha = p.verified_sha),
    'unavailable', (select jsonb_agg(e.data->>'reason' order by e.created_at) from project_events e
      where e.project_id = p.id and e.event = 'project_release_unavailable' and e.data->>'verifiedSha' = p.verified_sha))
  from work_projects p where p.id = p_project
$$;

revoke all on function public.project_release_state_rank(text) from public, anon, authenticated;
revoke all on function public.project_release_branch(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.project_release_prefix_valid(text) from public, anon, authenticated;
revoke all on function public.project_release_plan_covers(jsonb, text) from public, anon, authenticated;
revoke all on function public.project_release_number(jsonb, text) from public, anon, authenticated;
revoke all on function public.project_release_guard() from public, anon, authenticated, service_role;
revoke all on function public.project_release_event_guard() from public, anon, authenticated, service_role;
revoke all on function public.project_release_authorization(uuid) from public, anon, authenticated, service_role;
revoke all on function public.project_release_event(public.project_releases, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.project_release_locked(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.project_release_project(public.project_releases, boolean) from public, anon, authenticated, service_role;
revoke all on function public.project_release_close_failed(public.project_releases, text, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.project_release_cancel(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.project_release_retry(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.project_release_authorized(uuid) from public, anon, authenticated;
revoke all on function public.project_release_request(uuid) from public, anon, authenticated;
revoke all on function public.project_release_claim(integer) from public, anon, authenticated;
revoke all on function public.project_release_transition(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.project_release_record(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.project_release_fail(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.project_release_reintegrate(uuid, uuid, text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.project_release_yield(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.project_release_eligibility(uuid) from public, anon, authenticated;
grant execute on function public.project_release_authorized(uuid) to service_role;
grant execute on function public.project_release_request(uuid) to service_role;
grant execute on function public.project_release_claim(integer) to service_role;
grant execute on function public.project_release_transition(uuid, uuid, text, jsonb, text) to service_role;
grant execute on function public.project_release_record(uuid, uuid, text, jsonb, text) to service_role;
grant execute on function public.project_release_fail(uuid, uuid, text, jsonb, text) to service_role;
grant execute on function public.project_release_reintegrate(uuid, uuid, text, jsonb, integer) to service_role;
grant execute on function public.project_release_yield(uuid, uuid, integer) to service_role;
grant execute on function public.project_release_eligibility(uuid) to service_role;

commit;
