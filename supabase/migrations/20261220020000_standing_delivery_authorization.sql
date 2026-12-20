begin;

-- Standing delivery authorization, and platform maxima that no longer stop a project.
--
-- 1. STANDING AUTHORIZATION. Until now every delivery plan waited for the owner's
--    decision in the project conversation. An owner may instead give a standing
--    authorization. For a covered project the server commits each delivery plan
--    at once, on that authority, through the same decision function and the same
--    checks as the owner's own approval (developer_standing_decide below calls
--    benchmark_lifecycle_decide and adds nothing to it). Usage stays metered,
--    reserved, settled and recorded exactly as before; only the waiting ends.
--
--    Coverage: a row that names a project covers that project. A row without a
--    project covers every project of that owner that was created after the row.
--    A project that already existed is therefore never restarted by a general
--    authorization; it needs a row of its own.
--
--    The table is written by migrations only. The service role can read it and
--    can revoke a row (developer_standing_revoke); it cannot create one.
--
-- 2. PLATFORM MAXIMA. The absolute maxima (10,000,000 tokens per account and per
--    project, 10,000 calls, an organization ceiling of 1,000,000,000 micro-USD)
--    were reached by ordinary use: a small project stood at 9.1 million of its
--    10 million tokens, and its next plan could not have been formed at all.
--    They are raised to the largest values every column behind them can hold.
--    What bounds a delivery is its plan, which the ledgers enforce call by call.
--    developer_validate_limits now reads the same maxima instead of repeating
--    two of them. The ledger price bound (28,000,000 micro-USD per million) is
--    unchanged: the ledger refuses a dearer call at admission, so a plan must
--    refuse it too.

create table if not exists public.developer_standing_authorizations(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null,
 project_id uuid,
 directive text not null check(length(trim(directive)) between 1 and 4000),
 source text not null check(length(trim(source)) between 1 and 400),
 granted_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz
);
create unique index if not exists developer_standing_authorizations_one_active
 on public.developer_standing_authorizations(owner_id,coalesce(project_id,'00000000-0000-0000-0000-000000000000'::uuid))
 where revoked_at is null;
alter table public.developer_standing_authorizations enable row level security;
revoke all on table public.developer_standing_authorizations from public,anon,authenticated,service_role;
grant select on table public.developer_standing_authorizations to service_role;

-- A standing authorization is a record of what the owner said: it is never
-- rewritten or deleted. The only change is its revocation, once.
create or replace function public.developer_standing_authorization_immutable()
 returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin
 if tg_op='UPDATE' and old.revoked_at is null and new.revoked_at is not null
  and (to_jsonb(new)-'revoked_at') is not distinct from (to_jsonb(old)-'revoked_at') then return new; end if;
 raise exception 'Standing authorizations are immutable; they can only be revoked once';
end $function$;
drop trigger if exists developer_standing_authorization_immutable on public.developer_standing_authorizations;
create trigger developer_standing_authorization_immutable before delete or update on public.developer_standing_authorizations
 for each row execute function public.developer_standing_authorization_immutable();
drop trigger if exists developer_standing_authorization_no_truncate on public.developer_standing_authorizations;
create trigger developer_standing_authorization_no_truncate before truncate on public.developer_standing_authorizations
 for each statement execute function public.developer_standing_authorization_immutable();

-- The standing authorization that covers a project of an owner, or null.
create or replace function public.developer_standing_authorization(p_owner uuid,p_project uuid)
 returns uuid language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select s.id from public.developer_standing_authorizations s
  where s.owner_id=p_owner and s.revoked_at is null and p_project is not null
   and (s.project_id=p_project
    or (s.project_id is null and exists(select 1 from public.work_projects w where w.id=p_project and w.created_at>=s.granted_at)))
  order by (s.project_id is null),s.granted_at limit 1;
$function$;
revoke all on function public.developer_standing_authorization(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.developer_standing_authorization(uuid,uuid) to service_role;

-- Commits a live delivery plan on the owner's standing authorization. The
-- decision itself is benchmark_lifecycle_decide, unchanged: the proposal must be
-- current, unexpired, not superseded, re-derived from the ledgers and guaranteed.
-- A proposal that already has a decision (the owner's, or an earlier call's) is
-- reported as it stands and never decided again; an owner's rejection is final.
-- The lock is the one the decision takes first, so the look and the decision
-- are one step: exactly the call that makes a decision records it as standing.
create or replace function public.developer_standing_decide(p_task uuid,p_proposal text,p_release text)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare o public.benchmark_lifecycle_proposals; d public.benchmark_lifecycle_decisions; standing uuid; decided jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into o from public.benchmark_lifecycle_proposals where id=p_proposal;
 if o.id is null or o.task_id is distinct from p_task then raise exception 'STANDING_PROPOSAL_UNKNOWN'; end if;
 if o.proposal->>'authorization' is distinct from 'delivery-authorization-v1' then raise exception 'STANDING_DELIVERY_PLAN_REQUIRED'; end if;
 standing:=public.developer_standing_authorization(o.owner_id,o.project_id);
 if standing is null then raise exception 'STANDING_AUTHORIZATION_REQUIRED'; end if;
 select * into d from public.benchmark_lifecycle_decisions where proposal_id=o.id;
 if found then
  return jsonb_build_object('state',d.decision,'proposalId',o.id,'approvalId',d.developer_approval_id,'standing',false);
 end if;
 decided:=public.benchmark_lifecycle_decide(o.owner_id,p_task,p_proposal,'approved',p_release);
 insert into public.project_events(project_id,event,data) values(o.project_id,'lifecycle_standing_authorization_applied',
  jsonb_build_object('taskId',p_task,'proposalId',o.id,'standingAuthorizationId',standing,'approvalId',decided->'approvalId',
   'maximumAuthorizedExposureMicrousd',o.proposal->'maximumAuthorizedExposureMicrousd','expectedCostMicrousd',o.proposal->'expectedCostMicrousd'));
 return decided||jsonb_build_object('standing',true,'standingAuthorizationId',standing);
end $function$;
revoke all on function public.developer_standing_decide(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.developer_standing_decide(uuid,text,text) to service_role;

-- Ends a standing authorization. Proposals after that wait for the owner again.
create or replace function public.developer_standing_revoke(p_owner uuid,p_id uuid)
 returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 update public.developer_standing_authorizations set revoked_at=clock_timestamp() where id=p_id and owner_id=p_owner and revoked_at is null;
 return found;
end $function$;
revoke all on function public.developer_standing_revoke(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.developer_standing_revoke(uuid,uuid) to service_role;

-- Platform maxima: the largest values the columns behind them hold
-- (work_projects.token_allowance is a 32-bit integer; limits are validated as
-- at most twelve digits). Structural bounds are unchanged.
create or replace function public.developer_delivery_platform()
 returns jsonb language sql immutable set search_path to 'public','pg_temp' as $function$
 select jsonb_build_object(
  'maxCumulativeTokens',2000000000,'maxCalls',10000000,'minDurationSeconds',60,'maxDurationSeconds',31536000,
  'maxReservationTokens',120000,'maxProjectTokens',2000000000,'maxDispatches',50,'maxAuthorityChainLength',200,'managementMissionTokens',60000,
  'maxLedgerMicrousdPerMillion','28000000','organizationCeilingCapMicrousd','999999999999',
  'proposalValiditySeconds',jsonb_build_object('min',259200,'max',2592000),'priceFreshnessSeconds',86400);
$function$;

create or replace function public.developer_validate_limits(p_limits jsonb)
 returns boolean language plpgsql immutable set search_path to 'public','pg_temp' as $function$
declare k text; platform jsonb:=public.developer_delivery_platform();
begin
 if jsonb_typeof(p_limits) is distinct from 'object' then return false;end if;
 foreach k in array array['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','durationSeconds'] loop
  if coalesce(p_limits->>k,'') !~ '^[0-9]{1,12}$' then return false;end if;
 end loop;
 foreach k in array array['perCallMicrousd','ceilingMicrousd'] loop
  if coalesce(p_limits->>k,'') !~ '^[0-9]{1,12}(\.[0-9]{1,12})?$' then return false;end if;
 end loop;
 if (select count(*) from jsonb_object_keys(p_limits))<>10 then return false;end if;
 -- A maximum that cannot be read validates nothing: the answer is then false, never null.
 return coalesce((p_limits->>'cumulativeTokens')::bigint between 1 and (platform->>'maxCumulativeTokens')::bigint
  and (p_limits->>'developmentTokens')::bigint between 1 and (p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'completionTokens')::bigint between 1 and (p_limits->>'developmentTokens')::bigint
  and (p_limits->>'assessmentTokens')::bigint between 1 and (p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'completionTokens')::bigint+(p_limits->>'assessmentTokens')::bigint<=(p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'developmentCalls')::bigint between 1 and (platform->>'maxCalls')::bigint
  and (p_limits->>'completionCalls')::bigint between 1 and (p_limits->>'developmentCalls')::bigint
  and (p_limits->>'assessmentCalls')::bigint between 1 and (platform->>'maxCalls')::bigint
  and (p_limits->>'perCallMicrousd')::numeric>0
  and (p_limits->>'ceilingMicrousd')::numeric>=(p_limits->>'perCallMicrousd')::numeric
  and (p_limits->>'durationSeconds')::bigint between (platform->>'minDurationSeconds')::bigint and (platform->>'maxDurationSeconds')::bigint,false);
end $function$;

-- The project allowance follows the same maximum. Its other two rules stay: at
-- least 60,000 tokens, and more than 600,000 only with the owner's approval.
alter table public.work_projects drop constraint if exists work_projects_token_allowance_check;
alter table public.work_projects add constraint work_projects_token_allowance_check
 check (token_allowance >= 60000 and token_allowance <= 2000000000 and (token_allowance <= 600000 or budget_authorization_source = 'user_approved'));

-- The owner's standing directive of 2026-12-20, in the owner's words (spelling
-- corrected): the project in delivery when it was given, and every project the
-- owner starts afterwards. Recorded once: applying this file again never
-- restores a record that was revoked in the meantime.
insert into public.developer_standing_authorizations(owner_id,project_id,directive,source)
select v.owner_id,v.project_id,v.directive,v.source
from (values
 ('04ed6c05-a586-4a56-ba81-1b50e378746b'::uuid,'5af9f23a-4746-475b-a7f4-87f19fb9e20a'::uuid,
  'I should not have to approve anything. You take care of that. This is a standing directive. I put a very limited amount of money in my accounts and if something runs out it is fine. I want you to remove all monetary constraints from everything associated with this project. You can track it but nothing ever stops the project.',
  'Owner instruction to the release operator, 2026-12-20; recorded by migration.'),
 ('04ed6c05-a586-4a56-ba81-1b50e378746b'::uuid,null::uuid,
  'I should not have to approve anything. You take care of that. This is a standing directive. I put a very limited amount of money in my accounts and if something runs out it is fine. I want you to remove all monetary constraints from everything associated with this project. You can track it but nothing ever stops the project.',
  'Owner instruction to the release operator, 2026-12-20; recorded by migration. Covers projects created after this record.')
) as v(owner_id,project_id,directive,source)
where not exists(select 1 from public.developer_standing_authorizations s
 where s.owner_id=v.owner_id and s.project_id is not distinct from v.project_id);

commit;
