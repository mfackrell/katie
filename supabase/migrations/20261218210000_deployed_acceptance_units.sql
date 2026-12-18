-- Deployed acceptance progress, general for every project and purpose.
-- The server verifies a deployed build in units (control render, scenario,
-- capture per viewport profile) across scheduler ticks. Each completed unit is
-- stored here, bound to (project, purpose, head commit, deployment, deployment
-- status, contract hash, engine version); progress under any other binding of
-- the same (project, purpose) is discarded by the store. Inconclusive
-- (infrastructure) attempts are counted so the caller can bound them.
-- Service role only. Re-runnable; the server deployed today does not use it.
begin;

create table if not exists public.deployed_acceptance_units(
  project_id uuid not null references public.work_projects(id) on delete cascade,
  purpose text not null check (purpose ~ '^[a-z][a-z0-9_]{2,63}$'),
  head_sha text not null check (head_sha ~ '^[a-f0-9]{40}$'),
  deployment_id bigint not null check (deployment_id >= 0),
  status_id bigint not null check (status_id >= 0),
  contract_hash text not null check (contract_hash ~ '^[a-f0-9]{64}$'),
  engine_version text not null check (engine_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
  unit text not null check (unit ~ '^[a-z][a-z0-9:._-]{0,127}$'),
  status text not null check (status in ('complete', 'inconclusive')),
  attempts integer not null default 0 check (attempts >= 0),
  result jsonb,
  reason text check (reason is null or reason ~ '^[a-z][a-z-]{2,31}$'),
  detail text check (detail is null or length(detail) <= 600),
  first_attempt_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, purpose, unit),
  constraint deployed_acceptance_units_complete check (status <> 'complete' or result is not null),
  constraint deployed_acceptance_units_size check (result is null or pg_column_size(result) <= 1048576)
);
alter table public.deployed_acceptance_units enable row level security;
revoke all on table public.deployed_acceptance_units from public, anon, authenticated;
grant select, insert, update, delete on table public.deployed_acceptance_units to service_role;

-- The binding, validated; raises on anything malformed.
create or replace function public.deployed_acceptance_binding(p_binding jsonb)
returns table(project_id uuid, purpose text, head_sha text, deployment_id bigint, status_id bigint, contract_hash text, engine_version text)
language plpgsql stable set search_path = public as $$
begin
  if jsonb_typeof(p_binding) is distinct from 'object'
    or (select array_agg(k order by k) from jsonb_object_keys(p_binding) k)
       is distinct from array['contractHash','deploymentId','engineVersion','headSha','projectId','purpose','statusId']
    or coalesce(p_binding->>'projectId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or coalesce(p_binding->>'purpose', '') !~ '^[a-z][a-z0-9_]{2,63}$'
    or coalesce(p_binding->>'headSha', '') !~ '^[a-f0-9]{40}$'
    or jsonb_typeof(p_binding->'deploymentId') is distinct from 'number' or coalesce(p_binding->>'deploymentId', '') !~ '^[0-9]{1,18}$'
    or jsonb_typeof(p_binding->'statusId') is distinct from 'number' or coalesce(p_binding->>'statusId', '') !~ '^[0-9]{1,18}$'
    or coalesce(p_binding->>'contractHash', '') !~ '^[a-f0-9]{64}$'
    or coalesce(p_binding->>'engineVersion', '') !~ '^[a-z0-9][a-z0-9.-]{0,63}$' then
    raise exception 'DEPLOYED_ACCEPTANCE_BINDING_INVALID';
  end if;
  return query select (p_binding->>'projectId')::uuid, p_binding->>'purpose', p_binding->>'headSha', (p_binding->>'deploymentId')::bigint,
    (p_binding->>'statusId')::bigint, p_binding->>'contractHash', p_binding->>'engineVersion';
end $$;

-- Stores one unit outcome. A complete unit is final for its binding (stored
-- once; a later write never replaces it). An inconclusive attempt increments
-- the unit's attempt count. Rows of the same (project, purpose) under another
-- binding are deleted first. Returns the stored row.
create or replace function public.deployed_acceptance_store(p_binding jsonb, p_unit text, p_status text, p_result jsonb, p_reason text, p_detail text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b record; r public.deployed_acceptance_units;
begin
  select * into b from deployed_acceptance_binding(p_binding);
  if coalesce(p_unit, '') !~ '^[a-z][a-z0-9:._-]{0,127}$' or p_status is null or p_status not in ('complete', 'inconclusive')
    or (p_status = 'complete' and (p_result is null or p_reason is not null))
    or (p_status = 'inconclusive' and (p_result is not null or coalesce(p_reason, '') !~ '^[a-z][a-z-]{2,31}$'))
    or (p_result is not null and pg_column_size(p_result) > 1048576) or length(coalesce(p_detail, '')) > 600 then
    raise exception 'DEPLOYED_ACCEPTANCE_UNIT_INVALID';
  end if;
  if not exists (select 1 from work_projects w where w.id = b.project_id) then raise exception 'DEPLOYED_ACCEPTANCE_PROJECT_UNKNOWN'; end if;
  perform pg_advisory_xact_lock(hashtextextended('deployed_acceptance:' || b.project_id || ':' || b.purpose, 0));
  delete from deployed_acceptance_units u where u.project_id = b.project_id and u.purpose = b.purpose
    and (u.head_sha, u.deployment_id, u.status_id, u.contract_hash, u.engine_version)
        is distinct from (b.head_sha, b.deployment_id, b.status_id, b.contract_hash, b.engine_version);
  insert into deployed_acceptance_units as u (project_id, purpose, head_sha, deployment_id, status_id, contract_hash, engine_version, unit, status,
      attempts, result, reason, detail)
    values (b.project_id, b.purpose, b.head_sha, b.deployment_id, b.status_id, b.contract_hash, b.engine_version, p_unit, p_status,
      case when p_status = 'inconclusive' then 1 else 0 end, p_result, p_reason, left(p_detail, 600))
  on conflict (project_id, purpose, unit) do update set
      status = excluded.status, result = excluded.result, reason = excluded.reason, detail = excluded.detail,
      attempts = u.attempts + case when excluded.status = 'inconclusive' then 1 else 0 end, updated_at = now()
    where u.status <> 'complete'
  returning * into r;
  if r is null then select * into r from deployed_acceptance_units u where u.project_id = b.project_id and u.purpose = b.purpose and u.unit = p_unit; end if;
  return jsonb_build_object('unit', r.unit, 'status', r.status, 'attempts', r.attempts, 'reason', r.reason, 'detail', r.detail,
    'firstAttemptAt', r.first_attempt_at, 'result', r.result);
end $$;

-- Every stored unit of exactly this binding.
create or replace function public.deployed_acceptance_read(p_binding jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b record;
begin
  select * into b from deployed_acceptance_binding(p_binding);
  return coalesce((select jsonb_agg(jsonb_build_object('unit', u.unit, 'status', u.status, 'attempts', u.attempts, 'reason', u.reason,
      'detail', u.detail, 'firstAttemptAt', u.first_attempt_at, 'result', u.result) order by u.unit)
    from deployed_acceptance_units u where u.project_id = b.project_id and u.purpose = b.purpose and u.head_sha = b.head_sha
      and u.deployment_id = b.deployment_id and u.status_id = b.status_id and u.contract_hash = b.contract_hash
      and u.engine_version = b.engine_version), '[]'::jsonb);
end $$;

-- Discards all progress of (project, purpose), whatever its binding.
create or replace function public.deployed_acceptance_discard(p_binding jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare b record; n integer;
begin
  select * into b from deployed_acceptance_binding(p_binding);
  delete from deployed_acceptance_units u where u.project_id = b.project_id and u.purpose = b.purpose;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.deployed_acceptance_binding(jsonb) from public, anon, authenticated;
revoke all on function public.deployed_acceptance_store(jsonb, text, text, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.deployed_acceptance_read(jsonb) from public, anon, authenticated;
revoke all on function public.deployed_acceptance_discard(jsonb) from public, anon, authenticated;
grant execute on function public.deployed_acceptance_binding(jsonb) to service_role;
grant execute on function public.deployed_acceptance_store(jsonb, text, text, jsonb, text, text) to service_role;
grant execute on function public.deployed_acceptance_read(jsonb) to service_role;
grant execute on function public.deployed_acceptance_discard(jsonb) to service_role;

commit;
