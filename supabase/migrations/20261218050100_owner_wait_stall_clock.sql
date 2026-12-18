begin;
-- Stall watchdog and project claiming.
--
-- 1. Time spent waiting for an owner decision is never execution inactivity.
--    One general predicate, project_waiting_on_owner, now answers "is this
--    project waiting for the owner to decide a saved lifecycle proposal" for
--    project claiming, organization scheduling and the stall watchdog. It
--    looks only at the blocked native task and its newest proposal; it does
--    not depend on the previous approval's execution window still being live,
--    so a proposal that outlives that window keeps the project waiting instead
--    of letting it fall into the stall block.
-- 2. When an owner wait ends (decision recorded or proposal expired) the stall
--    clock restarts: a stall then needs a full window without progress after
--    the wait, not a window that silently elapsed while the owner was asked.
-- 3. Live native execution is progress: every settled native call of the
--    active mission's native task changes the progress signature. A run
--    without a settled call for the whole stall window is still blocked.
-- The lease and deadline gates, the stall window lengths and the blocking
-- behaviour are otherwise unchanged.

-- The project's native development task is blocked and its newest lifecycle
-- proposal is neither decided nor expired. Older undecided proposals never
-- count: rejecting or expiring the newest one cannot revive them.
create or replace function public.project_waiting_on_owner(p_project uuid)
returns boolean
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
 select exists(
  select 1
  from work_projects p
  join agent_missions m on m.id=p.active_mission_id and m.project_id=p.id
  join mission_assignments j on j.mission_id=m.id
  join agent_tasks t on t.id=j.id
  join lateral (
   select offered.id, offered.created_at, offered.expires_at
   from benchmark_lifecycle_proposals offered
   where offered.project_id=p.id and offered.task_id=t.id
   order by offered.created_at desc, offered.id desc limit 1) offer on true
  where p.id=p_project
   and m.project_kind='development' and j.role='development'
   and t.status='blocked'
   and offer.created_at<=now() and offer.expires_at>now()
   and not exists(select 1 from benchmark_lifecycle_decisions decision where decision.proposal_id=offer.id)
 );
$function$;

revoke all on function public.project_waiting_on_owner(uuid) from public, anon, authenticated;
grant execute on function public.project_waiting_on_owner(uuid) to service_role;

-- The latest moment, not in the future, at which an owner wait of the project
-- ended: the owner's decision, or the proposal's expiry when nobody decided.
create or replace function public.project_owner_wait_ended_at(p_project uuid)
returns timestamptz
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
 select max(coalesce(decision.created_at, offered.expires_at))
 from benchmark_lifecycle_proposals offered
 left join benchmark_lifecycle_decisions decision on decision.proposal_id=offered.id
 where offered.project_id=p_project
  and coalesce(decision.created_at, offered.expires_at)<=now();
$function$;

revoke all on function public.project_owner_wait_ended_at(uuid) from public, anon, authenticated;
grant execute on function public.project_owner_wait_ended_at(uuid) to service_role;

-- Progress evidence of native execution for the stall signature. For every
-- native task of the mission: the number of settled calls that were admitted
-- under one of the task's execution grants (calls can only be admitted while
-- a grant is live, so the count moves exactly while a run is live and making
-- progress), plus the number of checkpoints the server recorded for the task
-- when the durable checkpoint evidence store exists. Returns {} when there is
-- nothing to report so signatures of missions without native calls are
-- unchanged. The checkpoint count is optional evidence: when the store is
-- absent or cannot be read it is simply not reported, which can only make the
-- watchdog as strict as it was without it.
create or replace function public.project_native_progress(p_mission uuid)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
 settled jsonb;
 checkpoints jsonb;
 evidence regclass := to_regclass('public.developer_checkpoint_evidence');
begin
 if p_mission is null then return '{}'::jsonb; end if;
 select jsonb_agg(jsonb_build_array(x.task_id, x.settled) order by x.task_id) into settled
 from (
  select t.id as task_id, count(*) as settled
  from mission_assignments j
  join agent_tasks t on t.id=j.id
  join mission_calls mc on mc.job_id=j.id
  join benchmark_execution_grants g on g.id=mc.lease and g.mission_assignment_id=j.id
  join benchmark_budget_calls c on c.legacy_mission_call_id=mc.id and c.state='settled'
  where j.mission_id=p_mission
  group by t.id) x;
 if evidence is not null and (select count(*) from pg_attribute
   where attrelid=evidence and attname in ('task_id','checkpoint_sha') and attnum>0 and not attisdropped)=2 then
  begin
   execute format($query$
    select jsonb_agg(jsonb_build_array(x.task_id, x.recorded) order by x.task_id)
    from (select j.id as task_id, count(*) as recorded
     from %s e join public.mission_assignments j on j.id=e.task_id
     where j.mission_id=$1 and e.checkpoint_sha is not null group by j.id) x$query$, evidence)
    into checkpoints using p_mission;
  exception when others then
   checkpoints := null;
  end;
 end if;
 if settled is null and checkpoints is null then return '{}'::jsonb; end if;
 return jsonb_strip_nulls(jsonb_build_object('nativeSettledCalls',settled,'nativeCheckpoints',checkpoints));
end
$function$;

revoke all on function public.project_native_progress(uuid) from public, anon, authenticated;
grant execute on function public.project_native_progress(uuid) to service_role;

-- The scheduler's existing wait keeps its name, access and callers; it is now
-- the same predicate.
create or replace function public.project_org_native_owner_proposal_pending(p_project uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
 select public.project_waiting_on_owner(p_project);
$function$;

-- Every step of the text patches below is skipped when its result is already
-- in place, so applying this file again changes nothing; a body that holds
-- neither the expected text nor the result is refused.

-- Project claiming: replace the inlined copy of the old proposal predicate.
do $patch$
declare
 src text;
 anchor text;
 patched text;
begin
 src := pg_get_functiondef('public.claim_work_project()'::regprocedure);
 patched := $new$
   and not public.project_waiting_on_owner(candidate.id)
$new$;
 anchor := $old$
   and not (SELECT EXISTS(
  SELECT 1
  FROM work_projects waiting_project
  JOIN project_organization_authority authority ON authority.project_id=waiting_project.id
  JOIN agent_missions m ON m.id=waiting_project.active_mission_id AND m.project_id=waiting_project.id
  JOIN mission_assignments j ON j.mission_id=m.id
  JOIN agent_tasks t ON t.id=j.id
  JOIN benchmark_native_spending_approvals a ON a.task_id=t.id AND a.project_id=waiting_project.id
   AND a.id::text=t.external->>'developerApprovalId'
  JOIN benchmark_budget_accounts account ON account.id=a.account_id
  -- Refreshes may leave older undecided offers. Only the latest offered
  -- decision can suspend management; rejecting or expiring it cannot revive
  -- an older offer for the same task.
  JOIN LATERAL (SELECT offered.* FROM benchmark_lifecycle_proposals offered
   WHERE offered.project_id=waiting_project.id AND offered.task_id=t.id
   ORDER BY offered.created_at DESC,offered.id DESC LIMIT 1) offer ON true
  JOIN benchmark_execution_grants source_grant ON source_grant.id::text=offer.checkpoint->>'grantId'
   AND source_grant.developer_approval_id=a.id AND source_grant.account_id=a.account_id
  WHERE waiting_project.id=candidate.id AND waiting_project.status='running' AND waiting_project.phase='development' AND waiting_project.organization_version>0
   AND waiting_project.deadline>now() AND waiting_project.approved_hash IS NOT NULL AND waiting_project.approved_hash=waiting_project.approval_hash
   AND authority.owner_id=a.owner_id
   AND authority.objective_hash=encode(sha256(convert_to(waiting_project.objective||waiting_project.clarifications,'UTF8')),'hex')
   AND m.project_kind='development' AND m.status='blocked'
   AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
   AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
   AND a.trial_id IS NULL AND a.mission_assignment_id=j.id AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline>now()
   AND a.actor_id=waiting_project.actor_id AND a.chat_id=waiting_project.chat_id
   AND a.developer_authority#>>'{binding,scopeHash}'=waiting_project.approved_hash
   AND account.arm='developer' AND account.developer_project_id=waiting_project.id AND account.developer_task_id=t.id
   AND account.owner_actor_id=waiting_project.actor_id AND account.frozen_at IS NULL
   AND offer.owner_id=a.owner_id AND offer.expires_at>now() AND offer.created_at<=now()
   AND offer.proposal->>'version'='lifecycle-owner-proposal-v1'
   AND offer.proposal->>'kind'='proposal_not_authorization'
   AND offer.proposal#>>'{binding,projectId}'=waiting_project.id::text
   AND offer.proposal#>>'{binding,taskId}'=t.id::text
   AND offer.proposal#>>'{binding,scopeHash}'=waiting_project.approved_hash
   AND source_grant.revoked_at IS NULL
   AND offer.proposal#>>'{current,expiresAt}'=(floor(extract(epoch FROM least(a.deadline,waiting_project.deadline,source_grant.deadline))*1000)::bigint)::text
   AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['cumulativeTokens','developmentTokens','developmentCalls',
    'completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd']) resource(key)
    WHERE offer.proposal->'current'->>resource.key IS NULL
     OR offer.proposal->'current'->>resource.key IS DISTINCT FROM a.developer_authority->'limits'->>resource.key)
   AND offer.checkpoint->>'kind'='native-unverified-wip'
   AND offer.checkpoint->>'authorityKind'='ordinary-developer'
   AND offer.checkpoint->>'verification'='unverified'
   AND offer.checkpoint->>'taskId'=t.id::text
   AND offer.checkpoint->>'projectId'=waiting_project.id::text
   AND offer.checkpoint->>'approvalId'=a.id::text
   AND offer.checkpoint->>'scopeHash'=waiting_project.approved_hash
   AND offer.checkpoint->>'approvedScopeHash'=waiting_project.approved_hash
   AND offer.checkpoint->>'runId'=t.external#>>'{receipt,run_id}'
   AND offer.checkpoint->>'checkpointSha' ~ '^[a-f0-9]{40}$'
   AND offer.proposal->>'checkpointSha'=offer.checkpoint->>'checkpointSha'
   AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions decision WHERE decision.proposal_id=offer.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=a.account_id AND call.state<>'settled')
 ))
$old$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Project claim owner-proposal exclusion changed';
  end if;
  execute replace(src,anchor,patched);
 end if;
end
$patch$;

-- Stall watchdog.
do $patch$
declare
 src text;
 original text;
 anchor text;
 patched text;
begin
 original := pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 src := original;

 -- (1) Owner waits proven by the database suspend the inactivity clock: the
 -- pending lifecycle proposal of the blocked native task, and the initial
 -- financial authority of a project that has not started anything yet.
 anchor := $old$ -- The existing lease/deadline gate above remains authoritative. Only the
 -- database-proven initial owner wait suspends the execution inactivity clock.
 if action='wait' and payload->>'detail'='Project financial authority is required before management inference'
  and public.project_initial_financial_wait(p)
  and not exists(select 1 from public.project_organization_authority where project_id=p.id) then$old$;
 patched := $new$ -- The existing lease/deadline gate above remains authoritative. Waiting for an
 -- owner decision is not execution inactivity: a database-proven owner wait
 -- suspends the clock, and the clock restarts when the wait ends.
 if action='wait' and (public.project_waiting_on_owner(p.id)
  or (public.project_initial_financial_wait(p)
   and not exists(select 1 from public.project_organization_authority where project_id=p.id))) then$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Stall watchdog owner-wait exemption changed';
  end if;
  src := replace(src,anchor,patched);
 end if;

 -- (2) Settled native calls are progress.
 anchor := $old$ select md5(jsonb_build_object('phase',p.phase,$old$;
 patched := $new$ select md5((jsonb_build_object('phase',p.phase,$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Stall watchdog signature start changed';
  end if;
  src := replace(src,anchor,patched);
 end if;
 anchor := $old$ )::text) into signature;$old$;
 patched := $new$ )||public.project_native_progress(p.active_mission_id))::text) into signature;$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Stall watchdog signature end changed';
  end if;
  src := replace(src,anchor,patched);
 end if;

 -- (3) The clock restarts when an owner wait ends.
 anchor := $old$ elsif action='wait' and greatest(p.progress_since,
$old$;
 patched := anchor||$new$  coalesce(public.project_owner_wait_ended_at(p.id),p.progress_since),
$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Stall watchdog inactivity test changed';
  end if;
  src := replace(src,anchor,patched);
 end if;
 if src is distinct from original then execute src; end if;
end
$patch$;
commit;
