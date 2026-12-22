begin;

-- Usage never stops a covered project, and a lead's contract may use the room its assignment really has.
--
-- A lead sizes the work it hands out: tokens for a contract, for a worker, for a package. Those figures are guesses made
-- before the work is done. The server enforced each of them as a hard stop, so a project that was covered by the owner's
-- standing authorization stopped when a lead guessed low, when a call used more than its reservation, or when a mission
-- had used its share. The owner's directive is that usage is recorded and stops nothing.
--
-- For a covered project of an organization (project_usage_metered) every figure is now recorded and none of them refuses
-- a call, a contract, an appointment, a package, a repair or a resume. What stays: one call holds at most the 120000
-- tokens the ledger accepts, leases, deadlines, statuses, independence of the reviewer, scope, verified models and
-- prices, and the record of every call. A project that is not covered, a provider trial and a benchmark project keep
-- every limit they had.
--
-- The size a contract may declare for lifecycle work was 48000 characters for every stage, although the same server
-- gives the drafting, review and correction of a game's specification and a game's independent review 96000
-- (missionInputLimit in lib/missions/request-budget.ts). project_lifecycle_context_limit is that rule here.

-- Whether the recorded usage of this project is a record only. The one definition: covered by the owner's standing
-- authorization, run by an organization, and not under the separate controls of a trial or a benchmark.
create or replace function public.project_usage_metered(p_project uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select exists(select 1 from public.work_projects p where p.id=p_project and p.organization_version=1)
  and not public.project_provider_mode(p_project)
  and not exists(select 1 from public.benchmark_full_project_bindings b where b.project_id=p_project)
  and public.project_standing_authorization(p_project) is not null
$function$;
revoke all on function public.project_usage_metered(uuid) from public,anon,authenticated;
grant execute on function public.project_usage_metered(uuid) to service_role;

-- The characters one lifecycle assignment may read. The same rule as lifecycleContextLimit in
-- lib/missions/request-budget.ts, which never exceeds what the assignment's own request may hold (missionInputLimit).
create or replace function public.project_lifecycle_context_limit(p_assignment uuid)
 returns integer
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select case
  when j.role in ('compose','review','revise') and m.project_kind='specification' and m.project_evidence->>'projectProfile'='game' then 96000
  when j.role='review' and m.project_kind='assessment'
   and (jsonb_typeof(m.project_evidence->'gameContract')='object' or jsonb_typeof(m.project_evidence->'gameRules')='object') then 96000
  else 48000 end
 from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id where j.id=p_assignment
$function$;
revoke all on function public.project_lifecycle_context_limit(uuid) from public,anon,authenticated;
grant execute on function public.project_lifecycle_context_limit(uuid) to service_role;

-- Changes one statement of a function in place. A function that does not carry the statement exactly once is left alone
-- and the migration stops, so nothing is changed that was not read.
create or replace function pg_temp.metered_replace(p_body text, p_old text, p_new text, p_name text)
 returns text
 language plpgsql
as $function$
begin
 if length(p_old)=0 or (length(p_body)-length(replace(p_body,p_old,'')))<>length(p_old) then
  raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_name,
   (length(p_body)-length(replace(p_body,p_old,'')))/greatest(length(p_old),1),left(p_old,120);
 end if;
 return replace(p_body,p_old,p_new);
end $function$;

-- 1. The ledger's admission of a call: the mission's call count, its token share and the project's share.
do $patch$
declare body text:=pg_get_functiondef('public.try_reserve_mission_capacity(uuid,uuid,uuid,text,integer,boolean)'::regprocedure);
 name constant text:='try_reserve_mission_capacity';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ upper_dollars numeric; evidence jsonb; model_provider text; chosen_model text;$old$,
  $new$ upper_dollars numeric; evidence jsonb; model_provider text; chosen_model text; metered boolean:=false;$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if (p_routing and m.routing_calls>=benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3)$old$,
  $new$ -- A covered project's usage is recorded and refuses no call (project_usage_metered).
 metered:=m.project_id is not null and public.project_usage_metered(m.project_id);
 if not metered and ((p_routing and m.routing_calls>=benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3)$new$,name);
 body:=pg_temp.metered_replace(body,$old$+p_tokens>benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))
 then return false;end if;$old$,
  $new$+p_tokens>benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id)))
 then return false;end if;$new$,name);
 body:=pg_temp.metered_replace(body,$old$  if project_used+p_tokens>project_limit then return false;end if;$old$,
  $new$  if not metered and project_used+p_tokens>project_limit then return false;end if;$new$,name);
 execute body;
end $patch$;

-- 2. The room the worker asks for before it sizes a call.
do $patch$
declare body text:=pg_get_functiondef('public.mission_call_capacity(uuid,uuid)'::regprocedure);
 name constant text:='mission_call_capacity';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$remaining bigint;parent_remaining bigint;shared_remaining bigint;$old$,
  $new$remaining bigint;parent_remaining bigint;shared_remaining bigint;metered boolean:=false;$new$,name);
 body:=pg_temp.metered_replace(body,$old$  remaining:=least(remaining,parent_remaining);
 end if;$old$,
  $new$  remaining:=least(remaining,parent_remaining);
 end if;
 -- A covered project's usage bounds no call: the room is the most one call can hold (project_usage_metered).
 metered:=m.project_id is not null and public.project_usage_metered(m.project_id);
 if metered then remaining:=120000;end if;$new$,name);
 body:=pg_temp.metered_replace(body,$old$  select least(remaining,c.token_limit-coalesce($old$,
  $new$  select case when metered then remaining else least(remaining,c.token_limit-coalesce($new$,name);
 body:=pg_temp.metered_replace(body,$old$    where a.contract_id=c.id and bc.legacy_mission_call_id is null),0)) into remaining$old$,
  $new$    where a.contract_id=c.id and bc.legacy_mission_call_id is null),0)) end into remaining$new$,name);
 body:=pg_temp.metered_replace(body,$old$'callsRemaining',greatest(0,benchmark_effective_mission_call_limit($old$,
  $new$'callsRemaining',greatest(case when metered then 1 else 0 end,benchmark_effective_mission_call_limit($new$,name);
 body:=pg_temp.metered_replace(body,$old$'routingCallsRemaining',greatest(0,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3-m.routing_calls));$old$,
  $new$'routingCallsRemaining',greatest(case when metered then 1 else 0 end,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3-m.routing_calls))
  ||case when metered then jsonb_build_object('metered',true) else '{}'::jsonb end;$new$,name);
 execute body;
end $patch$;

-- 3. The share of a specification stage.
do $patch$
declare body text:=pg_get_functiondef('public.specification_call_capacity(uuid,uuid)'::regprocedure);
 name constant text:='specification_call_capacity';
begin
 if position('''metered''' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$  'stageRemainingTokens',least(greatest(0,stage_cap-spent),(capacity->>'remainingTokens')::bigint));$old$,
  $new$  -- Where usage is only recorded the stage has the room of one call, as the mission has.
  'stageRemainingTokens',case when capacity->'metered'='true'::jsonb then (capacity->>'remainingTokens')::bigint
   else least(greatest(0,stage_cap-spent),(capacity->>'remainingTokens')::bigint) end);$new$,name);
end $patch$;

-- 4. The tokens a lead gave a contract.
do $patch$
declare body text:=pg_get_functiondef('public.project_smart_admit(uuid,bigint)'::regprocedure);
 name constant text:='project_smart_admit';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if used+p_tokens>c.token_limit then raise exception$old$,
  $new$ if used+p_tokens>c.token_limit and not public.project_usage_metered(p.id) then raise exception$new$,name);
end $patch$;

-- 5. A new or corrected contract: its share of the worker and of the package, and the size lifecycle work may declare.
-- A worker's own configured size stays the least a direct assignment has; saved lifecycle work has its stage's size.
-- A correction had to change the saved contract. The application now writes the latest deadline into every contract, so
-- a lead that keeps the saved numbers of a job whose mission's window ended proposes exactly the saved contract, and was
-- refused for it. Reopening the mission is the change such a correction makes: for its first job and, by the event of the
-- same decision, for every other job of that mission.
do $patch$
declare body text:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 name constant text:='project_smart_contract';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$   or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id and id<>existing.id),0)>w.token_limit
$old$,$new$   or (not public.project_usage_metered(p.id)
    and (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id and id<>existing.id),0)>w.token_limit)
$new$,name);
 body:=pg_temp.metered_replace(body,$old$      and (member->>'version')::integer=a.version))
  then 48000
$old$,$new$      and (member->>'version')::integer=a.version))
  then public.project_lifecycle_context_limit(p_target)
$new$,name);
 body:=pg_temp.metered_replace(body,$old$  else coalesce((a.config->>'maxInputChars')::bigint,16000) end)
$old$,$new$  -- Work a lead assigns directly runs in the same request envelope as saved lifecycle work.
  when p_work is not null and p_target is null and p_package is null then greatest(48000,coalesce((a.config->>'maxInputChars')::bigint,16000))
  else coalesce((a.config->>'maxInputChars')::bigint,16000) end)
$new$,name);
 body:=pg_temp.metered_replace(body,$old$   and c is distinct from existing.contract
   and target.status in ('queued','failed','awaiting_approval') and target.lease is null and target.lease_until is null
$old$,$new$   and (c is distinct from existing.contract or public.project_org_mission_reopenable(target_mission.id)
    or exists(select 1 from project_events e where e.project_id=p.id and e.event='mission_window_reopened'
     and e.data->>'missionId'=target_mission.id::text and e.data->>'decisionAssignmentId'=p_job::text))
   and target.status in ('queued','failed','awaiting_approval') and target.lease is null and target.lease_until is null
$new$,name);
 body:=pg_temp.metered_replace(body,$old$ or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>w.token_limit
$old$,$new$ or (not project_provider_mode(p.id) and ((not public.project_usage_metered(p.id)
  and budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>w.token_limit)
$new$,name);
 body:=pg_temp.metered_replace(body,$old$ or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where package_id=pkg.id),0)>pkg.token_limit))
$old$,$new$ or (not project_provider_mode(p.id) and not public.project_usage_metered(p.id)
  and (budget+coalesce((select sum(token_limit) from project_worker_contracts where package_id=pkg.id),0)>pkg.token_limit))
$new$,name);
 execute body;
end $patch$;

-- 6. The organization's admission of a mission call: the lead's and the worker's share, and the recorded ceiling.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 name constant text:='project_org_call_guard';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$exposure numeric; total numeric; manager boolean; begin$old$,
  $new$exposure numeric; total numeric; manager boolean; metered boolean; begin$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if exposure>authority.per_call_microusd or total+exposure>authority.ceiling_microusd then raise exception$old$,
  $new$ -- A covered project's usage is recorded and refuses no call (project_usage_metered).
 metered:=public.project_usage_metered(n.project_id);
 if not metered and (exposure>authority.per_call_microusd or total+exposure>authority.ceiling_microusd) then raise exception$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if used+new.reserved_tokens>n.token_limit or n.deadline<=now() or n.status<>'active' then raise exception$old$,
  $new$ if (not metered and used+new.reserved_tokens>n.token_limit) or n.deadline<=now() or n.status<>'active' then raise exception$new$,name);
 execute body;
end $patch$;

-- 7. The same admission of a coding run's calls.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_native_guard()'::regprocedure);
 name constant text:='project_org_native_guard';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$used bigint; total numeric; authority project_organization_authority; begin$old$,
  $new$used bigint; total numeric; authority project_organization_authority; metered boolean; begin$new$,name);
 body:=pg_temp.metered_replace(body,$old$ perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if tg_table_name='benchmark_budget_calls' then
$old$,$new$ perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 -- A covered project's usage is recorded and refuses no call (project_usage_metered).
 metered:=public.project_usage_metered(n.project_id);
 if tg_table_name='benchmark_budget_calls' then
$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if used+new.reserved_tokens>n.token_limit or n.deadline<=now() or n.status<>'active' then raise exception$old$,
  $new$ if (not metered and used+new.reserved_tokens>n.token_limit) or n.deadline<=now() or n.status<>'active' then raise exception$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if authority.project_id is null or new.exposure_microusd>authority.per_call_microusd or total+new.exposure_microusd>authority.ceiling_microusd then raise exception$old$,
  $new$ if authority.project_id is null or (not metered and (new.exposure_microusd>authority.per_call_microusd or total+new.exposure_microusd>authority.ceiling_microusd)) then raise exception$new$,name);
 execute body;
end $patch$;

-- 8. A call that used more than it had reserved: the receipt is recorded, the project goes on.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_call_settlement()'::regprocedure);
 name constant text:='project_org_call_settlement';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if total>(select ceiling_microusd from project_organization_authority where project_id=pid) or new.actual_tokens>new.reserved_tokens then$old$,
  $new$ -- For a covered project such a call is an entry of its history, under a name of its own: it stops nothing.
 if new.actual_tokens>new.reserved_tokens and public.project_usage_metered(pid) then insert into project_events(project_id,event,data)
  values(pid,'usage_above_reservation',jsonb_build_object('callId',new.id,'reservedTokens',new.reserved_tokens,'actualTokens',new.actual_tokens));
 end if;
 if not public.project_usage_metered(pid) and (total>(select ceiling_microusd from project_organization_authority where project_id=pid) or new.actual_tokens>new.reserved_tokens) then$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_native_settlement()'::regprocedure);
 name constant text:='project_org_native_settlement';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if total>(select ceiling_microusd from project_organization_authority where project_id=pid) then$old$,
  $new$ if not public.project_usage_metered(pid) and total>(select ceiling_microusd from project_organization_authority where project_id=pid) then$new$,name);
end $patch$;

-- 9. A work package's share, at admission and at settlement.
do $patch$
declare body text:=pg_get_functiondef('public.project_package_admission(uuid,bigint,numeric)'::regprocedure);
 name constant text:='project_package_admission';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ or (usage->>'tokens')::bigint+p_tokens>w.token_limit or (usage->>'cost')::numeric+p_cost>w.ceiling_microusd
$old$,$new$ or (((usage->>'tokens')::bigint+p_tokens>w.token_limit or (usage->>'cost')::numeric+p_cost>w.ceiling_microusd) and not public.project_usage_metered(w.project_id))
$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_package_settlement()'::regprocedure);
 name constant text:='project_package_settlement';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if (usage->>'tokens')::bigint>w.token_limit or (usage->>'cost')::numeric>w.ceiling_microusd then$old$,
  $new$ if ((usage->>'tokens')::bigint>w.token_limit or (usage->>'cost')::numeric>w.ceiling_microusd) and not public.project_usage_metered(w.project_id) then$new$,name);
end $patch$;

-- 10. The room left in a reporting line. Where usage is only recorded each active level has more than any sum of limits
-- the tables admit; a level that is not active or past its deadline still leaves none.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_remaining_tokens(uuid)'::regprocedure);
 name constant text:='project_org_remaining_tokens';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$used bigint;remaining bigint:=9223372036854775807;begin$old$,
  $new$used bigint;remaining bigint:=9223372036854775807;metered boolean;begin$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if n.id is null then return 0;end if;$old$,
  $new$ if n.id is null then return 0;end if;
 metered:=public.project_usage_metered(n.project_id);$new$,name);
 body:=pg_temp.metered_replace(body,$old$ remaining:=least(remaining,n.token_limit-used);$old$,
  $new$ remaining:=least(remaining,case when metered then 1000000000000000 else n.token_limit-used end);$new$,name);
 execute body;
end $patch$;

-- 11. Commissioning a specification's review or correction inside its stage share, by moving other workers' shares.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_review_token_plan(uuid,uuid,uuid,bigint)'::regprocedure);
 name constant text:='project_org_review_token_plan';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ target_allocation bigint; available bigint; commands jsonb:='[]'::jsonb;$old$,
  $new$ metered boolean; target_allocation bigint; available bigint; commands jsonb:='[]'::jsonb;$new$,name);
 body:=pg_temp.metered_replace(body,$old$ SELECT * INTO p FROM work_projects WHERE id=n.project_id;$old$,
  $new$ SELECT * INTO p FROM work_projects WHERE id=n.project_id;
 metered:=public.project_usage_metered(p.id);$new$,name);
 body:=pg_temp.metered_replace(body,$old$  IF stage_limit IS NULL OR p_tokens>stage_limit THEN RETURN NULL;END IF;$old$,
  $new$  IF stage_limit IS NULL OR (NOT metered AND p_tokens>stage_limit) THEN RETURN NULL;END IF;$new$,name);
 body:=pg_temp.metered_replace(body,$old$  IF p_tokens>stage_limit OR NOT EXISTS($old$,
  $new$  IF (NOT metered AND p_tokens>stage_limit) OR NOT EXISTS($new$,name);
 body:=pg_temp.metered_replace(body,$old$ END IF;
 END IF;
 SELECT coalesce(sum(CASE$old$,$new$ END IF;
 END IF;
 -- Where usage is only recorded no worker's share has to be moved first.
 IF metered THEN RETURN jsonb_build_object('commands',commands,'availableTokens',greatest(p_tokens,stage_limit),'metered',true);END IF;
 SELECT coalesce(sum(CASE$new$,name);
 execute body;
end $patch$;

-- 12. The standing resume of a project that an earlier settlement stopped.
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
 name constant text:='project_standing_resume';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$  if ceiling is null or exposure>ceiling then$old$,
  $new$  if ceiling is null or (exposure>ceiling and not public.project_usage_metered(p.id)) then$new$,name);
end $patch$;

-- 13. The dispatch of an approved coding task.
do $patch$
declare body text:=pg_get_functiondef('public.claim_project_dispatch(uuid,uuid,text)'::regprocedure);
 name constant text:='claim_project_dispatch';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ or m.calls>=m.max_calls or greatest(m.actual_tokens,m.reserved_tokens)+8000>m.token_allowance or (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)+8000>p.token_allowance then return false;end if;$old$,
  $new$ or (not public.project_usage_metered(p.id) and (m.calls>=m.max_calls or greatest(m.actual_tokens,m.reserved_tokens)+8000>m.token_allowance or (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)+8000>p.token_allowance)) then return false;end if;$new$,name);
end $patch$;

-- 14. An appointment whose share does not fit into the lead's own.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 name constant text:='project_org_decide_hierarchy';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if not project_provider_mode(p.id) and allocated+(c->>'tokens')::bigint+($old$,
  $new$ if not project_provider_mode(p.id) and not public.project_usage_metered(p.id) and allocated+(c->>'tokens')::bigint+($new$,name);
end $patch$;

-- 15. A coding package: commissioning, acceptance and repair.
do $patch$
declare body text:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
 name constant text:='project_package_command';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_work_packages where manager_id=n.id),0)>n.token_limit
$old$,$new$ or (not public.project_usage_metered(p.id) and (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_work_packages where manager_id=n.id),0)>n.token_limit)
$new$,name);
 body:=pg_temp.metered_replace(body,$old$ or (c->>'ceilingMicrousd')::numeric>(select ceiling_microusd from project_organization_authority where project_id=p.id)))
$old$,$new$ or (not public.project_usage_metered(p.id) and (c->>'ceilingMicrousd')::numeric>(select ceiling_microusd from project_organization_authority where project_id=p.id))))
$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if c->>'accepted' is distinct from 'true' or (not project_provider_mode(p.id) and ((project_package_usage$old$,
  $new$ if c->>'accepted' is distinct from 'true' or (not project_provider_mode(p.id) and not public.project_usage_metered(p.id) and ((project_package_usage$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if w.status<>'rejected' or (not project_provider_mode(p.id) and ((project_package_usage$old$,
  $new$ if w.status<>'rejected' or (not project_provider_mode(p.id) and not public.project_usage_metered(p.id) and ((project_package_usage$new$,name);
 execute body;
end $patch$;

-- 16. The room a repair of that package needs, as the lead reads it and as the repair checks it.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_package_repair_availability(uuid)'::regprocedure);
 name constant text:='project_org_package_repair_availability';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$latest timestamptz; mid uuid; provider boolean;$old$,$new$latest timestamptz; mid uuid; provider boolean; metered boolean;$new$,name);
 body:=pg_temp.metered_replace(body,$old$ provider:=public.project_provider_mode(p.id);$old$,$new$ provider:=public.project_provider_mode(p.id);
 metered:=public.project_usage_metered(p.id);$new$,name);
 body:=pg_temp.metered_replace(body,$old$  when not provider and ((public.project_package_usage(w.id)->>'tokens')::bigint>=w.token_limit
$old$,$new$  when not provider and not metered and ((public.project_package_usage(w.id)->>'tokens')::bigint>=w.token_limit
$new$,name);
 body:=pg_temp.metered_replace(body,$old$    when not provider and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit
$old$,$new$    when not provider and not metered and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit
$new$,name);
 -- The server explains a refused repair from these numbers; the figures of a metered project refuse nothing.
 body:=pg_temp.metered_replace(body,$old$  'attempts',attempts,'attemptLimit',attempt_limit,'contracts',roles);$old$,
  $new$  'attempts',attempts,'attemptLimit',attempt_limit,'contracts',roles)||case when metered then jsonb_build_object('metered',true) else '{}'::jsonb end;$new$,name);
 execute body;
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_package_repair_capacity(uuid,uuid,jsonb)'::regprocedure);
 name constant text:='project_org_package_repair_capacity';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$  if not public.project_provider_mode(p.id) and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit then$old$,
  $new$  if not public.project_provider_mode(p.id) and not public.project_usage_metered(p.id) and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit then$new$,name);
end $patch$;

-- 17. The share a coding mission starts with was what its package had left; a repair could start with less than the least
-- a mission may have. 18. The same for the sessions and the work of a lead or worker whose share is small.
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 name constant text:='finish_work_project_lifecycle';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$token_allowance=case when project_provider_mode(p.id) then token_allowance else least(120000,$old$,
  $new$token_allowance=case when project_provider_mode(p.id) then token_allowance when public.project_usage_metered(p.id) then 120000 else least(120000,$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 name constant text:='project_org_schedule_hierarchy';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ if not project_provider_mode(p.id) and n.token_limit<10000 then return$old$,
  $new$ if not project_provider_mode(p.id) and n.token_limit<10000 and not public.project_usage_metered(p.id) then return$new$,name);
 body:=pg_temp.metered_replace(body,$old$'approvedScopeHash',p.approved_hash),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end$old$,
  $new$'approvedScopeHash',p.approved_hash),token_allowance=case when project_provider_mode(p.id) then token_allowance when public.project_usage_metered(p.id) then 60000 else least(60000,n.token_limit)::int end$new$,name);
 body:=pg_temp.metered_replace(body,$old$where a.id=n.agent_id)),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end$old$,
  $new$where a.id=n.agent_id)),token_allowance=case when project_provider_mode(p.id) then token_allowance when public.project_usage_metered(p.id) then 60000 else least(60000,n.token_limit)::int end$new$,name);
 execute body;
end $patch$;

-- 19. The first limits of every attempt of a coding package. The room kept for composing and reviewing was the sum of those
-- two contracts. A delivery plan raises each of them to the whole completion pool while its package holds that pool once,
-- so no later attempt of the package could be prepared. That room is at most what the package leaves beside its
-- development contract, and a covered project's package bounds nothing.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_initial_native_package_limits(uuid)'::regprocedure);
 name constant text:='project_org_initial_native_package_limits';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ SELECT greatest(60000,coalesce(sum(token_limit),0)) INTO completion FROM$old$,
  $new$ SELECT greatest(60000,least(coalesce(sum(token_limit),0),w.token_limit-c.token_limit)) INTO completion FROM$new$,name);
 body:=pg_temp.metered_replace(body,$old$  AND development<=w.token_limit AND development<=project_org_remaining_tokens(w.worker_id)$old$,
  $new$  AND (public.project_usage_metered(p.id) OR development<=w.token_limit) AND development<=project_org_remaining_tokens(w.worker_id)$new$,name);
 execute body;
end $patch$;

-- 20. The ways back of a stopped mission or dispatch: usage that was recorded refuses none of them.
do $patch$
declare body text; signature text;
 old constant text:=$old$m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return $old$;
 new constant text:=$new$(not public.project_usage_metered(p.id) and (m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance)) then return $new$;
begin
 foreach signature in array array['public.recover_bounded_game_review(uuid)','public.recover_mission_credit_failure(uuid)',
  'public.retry_game_specification(uuid,uuid,uuid)','public.retry_project_review(uuid,uuid,uuid)'] loop
  body:=pg_get_functiondef(signature::regprocedure);
  if position('project_usage_metered' in body)>0 then continue; end if;
  execute pg_temp.metered_replace(body,old,new,signature);
 end loop;
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.recover_project_development_dispatch(uuid)'::regprocedure);
 name constant text:='recover_project_development_dispatch';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$  IF p.token_allowance-used<8000 OR m.token_allowance-greatest(m.actual_tokens,m.reserved_tokens)<8000 OR m.calls>=m.max_calls THEN$old$,
  $new$  IF NOT public.project_usage_metered(p.id) AND (p.token_allowance-used<8000 OR m.token_allowance-greatest(m.actual_tokens,m.reserved_tokens)<8000 OR m.calls>=m.max_calls) THEN$new$,name);
end $patch$;

-- 21. The calls that write up and review a delivered result are booked on the coding task's account, against the call,
-- token and money figures of the delivery plan of its last run. That plan bounds the runs; nothing follows it when a
-- review asks for a change, so a covered project's write-up and assessment ended at the plan's number of calls. A coding
-- run's own calls keep the figures of their plan, because the next plan follows it.
do $patch$
declare body text:=pg_get_functiondef('public.developer_dollar_admission()'::regprocedure);
 name constant text:='developer_dollar_admission';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$held bigint;protected bigint;
begin$old$,$new$held bigint;protected bigint;metered boolean;
begin$new$,name);
 body:=pg_temp.metered_replace(body,$old$limits:=a->'developer_authority'->'limits';
$old$,$new$limits:=a->'developer_authority'->'limits';
 -- Only the calls outside the coding run (openai:<model>) of a covered project.
 metered:=new.model is distinct from a->>'model' and public.project_usage_metered(m.project_id);
$new$,name);
 body:=pg_temp.metered_replace(body,$old$  or exists(select 1 from benchmark_budget_calls where account_id=acct.id and state in ('unresolved','overrun'))$old$,
  $new$  or (not metered and exists(select 1 from benchmark_budget_calls where account_id=acct.id and state in ('unresolved','overrun')))$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if (select count(*) from mission_calls c join mission_assignments x on x.id=c.job_id where x.mission_id=m.id)>$old$,
  $new$ if not metered and (select count(*) from mission_calls c join mission_assignments x on x.id=c.job_id where x.mission_id=m.id)>$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if ceil(new.reserved_tokens*rate)>(limits->>'perCallMicrousd')::numeric
  or used+ceil(new.reserved_tokens*rate)>(limits->>'ceilingMicrousd')::numeric$old$,
  $new$ if not metered and (ceil(new.reserved_tokens*rate)>(limits->>'perCallMicrousd')::numeric
  or used+ceil(new.reserved_tokens*rate)>(limits->>'ceilingMicrousd')::numeric)$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if acct.spent_tokens+held+protected>(a->>'max_tokens')::bigint then$old$,
  $new$ if not metered and acct.spent_tokens+held+protected>(a->>'max_tokens')::bigint then$new$,name);
 execute body;
end $patch$;

-- 22. A call whose answer never came. The provider's timeout, a lost connection or an ended process left its reservation
-- open for good: every later write-up, coding run, coding task and the closing of the project ask for a history without
-- open calls. Whether anyone can still report the call: its coding run is over, or the worker that made it has lost it.
create or replace function public.project_call_abandoned(p_call uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select case
  when run.id is not null then run.stopped_at is not null or run.revoked_at is not null or run.deadline<=now()
   or exists(select 1 from public.agent_tasks task where task.id=call.job_id and task.status in ('ready','completed','failed','blocked'))
  else call.status='uncertain' or job.lease is distinct from call.lease or job.lease_until is null or job.lease_until<=now() end
 from public.mission_calls call join public.mission_assignments job on job.id=call.job_id
  left join public.benchmark_execution_grants run on run.id=call.lease
 where call.id=p_call
$function$;
revoke all on function public.project_call_abandoned(uuid) from public,anon,authenticated;
grant execute on function public.project_call_abandoned(uuid) to service_role;

-- The settlement of such a call after an hour, at the full reservation it holds, reached only calls that were marked
-- uncertain and had no row in the coding account. For a covered project it now also settles the row of that account and a
-- call that nobody marked. No receipt is invented: the provider's fields stay empty and the event names the basis.
do $patch$
declare body text:=pg_get_functiondef('public.project_settle_unknown_calls(uuid)'::regprocedure);
 name constant text:='project_settle_unknown_calls';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$declare c record; standing uuid; settled jsonb:='[]'::jsonb;$old$,
  $new$declare c record; standing uuid; settled jsonb:='[]'::jsonb; metered boolean;$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if standing is null then return jsonb_build_object('settled',settled); end if;$old$,
  $new$ if standing is null then return jsonb_build_object('settled',settled); end if;
 metered:=public.project_usage_metered(p_project);$new$,name);
 body:=pg_temp.metered_replace(body,$old$  where mission.project_id=p_project and call.status='uncertain' and call.actual_tokens is null$old$,
  $new$  where mission.project_id=p_project and call.actual_tokens is null
   and (call.status='uncertain' or metered and call.status='reserved' and public.project_call_abandoned(call.id))$new$,name);
 body:=pg_temp.metered_replace(body,$old$    where paid.request_key=call.id::text or paid.legacy_mission_call_id=call.id)$old$,
  $new$    where (paid.request_key=call.id::text or paid.legacy_mission_call_id=call.id)
     and not (metered and paid.legacy_mission_call_id=call.id and paid.state in ('reserved','unresolved')
      and paid.provider_request_id is null and paid.provider_usage is null and public.project_call_abandoned(call.id)))$new$,name);
 body:=pg_temp.metered_replace(body,$old$  update public.agent_missions set actual_tokens=actual_tokens+c.reserved_tokens where id=c.mission_id;$old$,
  $new$  update public.agent_missions set actual_tokens=actual_tokens+c.reserved_tokens where id=c.mission_id;
  with paid as (update public.benchmark_budget_calls set actual_tokens=reserved_tokens,state='settled'
    where legacy_mission_call_id=c.id and state in ('reserved','unresolved') returning account_id,reserved_tokens
  ) update public.benchmark_budget_accounts account set spent_tokens=account.spent_tokens+paid.reserved_tokens
   from paid where account.id=paid.account_id;$new$,name);
 execute body;
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume_due()'::regprocedure);
 name constant text:='project_standing_resume_due';
begin
 if position('call.status in (''uncertain'',''reserved'')' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$   and call.status='uncertain' and call.created_at<=now()-interval '1 hour'$old$,
  $new$   and call.status in ('uncertain','reserved') and call.created_at<=now()-interval '1 hour'$new$,name);
end $patch$;

-- 23. A call of the coding account that used more than it had reserved was stored as an overrun and froze the account: no
-- later call, run, task or closing passed. In a covered project it is settled at what the provider reported; the excess
-- stays visible in the row (actual_tokens above reserved_tokens).
do $patch$
declare body text:=pg_get_functiondef('public.benchmark_finish_mission_call(uuid,integer)'::regprocedure);
 name constant text:='benchmark_finish_mission_call';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$   state=case when p_tokens>b.reserved_tokens then 'overrun' else 'settled' end where id=b.id;$old$,
  $new$   state=case when p_tokens>b.reserved_tokens and not public.project_usage_metered(a.developer_project_id) then 'overrun' else 'settled' end where id=b.id;$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.benchmark_reconcile_uncertain_mission_call(uuid,text,text,integer)'::regprocedure);
 name constant text:='benchmark_reconcile_uncertain_mission_call';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$   frozen_at=case when p_actual>b.reserved_tokens then coalesce(frozen_at,now()) else frozen_at end$old$,
  $new$   frozen_at=case when p_actual>b.reserved_tokens and not public.project_usage_metered(a.developer_project_id) then coalesce(frozen_at,now()) else frozen_at end$new$,name);
 body:=pg_temp.metered_replace(body,$old$   state=case when p_actual>b.reserved_tokens then 'overrun' else 'settled' end,$old$,
  $new$   state=case when p_actual>b.reserved_tokens and not public.project_usage_metered(a.developer_project_id) then 'overrun' else 'settled' end,$new$,name);
 execute body;
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.benchmark_dollar_settlement()'::regprocedure);
 name constant text:='benchmark_dollar_settlement';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if cost>e.reserved_microusd then update$old$,
  $new$ if cost>e.reserved_microusd and not exists(select 1 from benchmark_budget_accounts account
  where account.id=e.account_id and public.project_usage_metered(account.developer_project_id)) then update$new$,name);
end $patch$;

-- 24. Guessed figures may add up to more than the whole project has. The first limits of a coding package then take what the
-- project has left, instead of never being issued.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_initial_native_package_limits(uuid)'::regprocedure);
 name constant text:='project_org_initial_native_package_limits';
begin
 if position('available bigint' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ completion bigint;development bigint;authority$old$,$new$ completion bigint;development bigint;available bigint;authority$new$,name);
 body:=pg_temp.metered_replace(body,$old$ development:=c.token_limit+completion;
$old$,$new$ development:=c.token_limit+completion;
 IF public.project_usage_metered(p.id) THEN
  available:=p.token_allowance-60000-(SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) FROM agent_missions WHERE project_id=p.id);
  completion:=least(completion,greatest(60000,available/2));
  development:=least(development,available);
 END IF;
$new$,name);
 execute body;
end $patch$;

-- 25. The saved position of a coding task could not be read once its account had more than 2000 calls, so a large task got
-- no further plan. The checks that the history is complete stay.
do $patch$
declare body text:=pg_get_functiondef('public.developer_lifecycle_snapshot(uuid)'::regprocedure);
 name constant text:='developer_lifecycle_snapshot';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$ if jsonb_array_length(calls)>2000 or jsonb_array_length(exposures)$old$,
  $new$ if (jsonb_array_length(calls)>2000 and not public.project_usage_metered(a.project_id)) or jsonb_array_length(exposures)$new$,name);
end $patch$;

-- 26. A manager below the root whose decision is refused twice hands the matter to its superior. Work that waits for that
-- manager asked it again at the next pass all the same: one refused session after another, every two minutes, and its
-- superior was never asked. Only the manager's share of the usage ended that. Work a lead assigns itself and that fails
-- every time could be assigned again in the same way. Both now wait for the growing interval that the standing resume
-- gives the root, below the time after which a project without progress stops. The superior decides first, whatever else
-- waits for a lead is decided at once, a word of the owner ends the interval, and the manager is always asked again.
create or replace function public.project_org_management_resting(p_project uuid, p_node uuid, p_previous uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 with tried(failed,latest) as (
  -- The sessions of a manager with a superior since its last decision that changed something.
  select count(*),max(s.updated_at) from public.agent_missions s join public.project_organization_nodes n on n.id=p_node and n.parent_id is not null
   where s.project_id=p_project and s.project_kind='management' and s.status in ('blocked','stopped')
    and s.project_evidence->>'organizationNodeId'=p_node::text and s.created_at>public.project_management_failures_since(p_project,p_node)
  union all
  -- The work a lead assigned itself since the last of it that was completed, while nothing else waits for this lead: no
  -- returned, failed or uncommissioned work of the phase, no exception from elsewhere and no package to judge.
  select count(*),max(m.updated_at) from public.project_organization_work w
   join public.project_organization_nodes worker on worker.id=w.node_id and worker.parent_id=p_node
   join public.agent_missions m on m.id=w.mission_id
   where w.project_id=p_project and w.status='blocked'
    and m.created_at>coalesce((select max(finished.created_at) from public.project_organization_work done
      join public.project_organization_nodes x on x.id=done.node_id and x.parent_id=p_node
      join public.agent_missions finished on finished.id=done.mission_id where done.project_id=p_project and done.status='completed'),'-infinity'::timestamptz)
    and not exists(select 1 from public.project_org_attention_detail(p_previous) d where d.manager_id=p_node)
    and not exists(select 1 from public.mission_assignments j join public.agent_missions waiting on waiting.id=j.mission_id and waiting.project_kind<>'management'
     join public.project_organization_nodes assigned on assigned.agent_id=j.agent_id and assigned.project_id=p_project and assigned.parent_id=p_node
     where j.mission_id=p_previous and j.status in ('queued','awaiting_approval') and j.lease is null
      and not exists(select 1 from public.project_worker_contracts c where c.target_assignment=j.id)
      and not exists(select 1 from unnest(j.dependencies) needed where not exists(select 1 from public.mission_assignments before
       where before.mission_id=j.mission_id and before.job_key=needed and before.status='completed')))
    and not exists(select 1 from public.project_organization_exceptions e where e.owner_id=p_node and e.status='open'
     and not exists(select 1 from public.project_organization_work failed where failed.node_id=e.origin_id and failed.status='blocked'))
    and not exists(select 1 from public.project_work_packages package where package.manager_id=p_node and package.status in ('review','rejected')))
 select public.project_usage_metered(p_project) and exists(select 1 from tried where tried.failed>=2
  and tried.latest+least(interval '30 minutes',interval '5 minutes'*power(2,least(tried.failed/2-1,8)))>now()
  and not exists(select 1 from public.project_events e where e.project_id=p_project and e.created_at>tried.latest
   and e.event in ('resume','note','context','amend','answer','approve')))
$function$;
revoke all on function public.project_org_management_resting(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_management_resting(uuid,uuid,uuid) to service_role;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 name constant text:='project_org_schedule_hierarchy';
begin
 if position('project_org_management_resting' in body)>0 then return; end if;
 body:=pg_temp.metered_replace(body,$old$ and not public.project_org_management_braked(p.id,id,previous_mid)
 and (not exists$old$,$new$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
 and (not exists$new$,name);
 -- The superior has the matter already while it holds the exception of an earlier pair of sessions.
 body:=pg_temp.metered_replace(body,$old$values(p.id,n.id,n.parent_id,'objective','Management session failed twice; saved decisions and charges retained.');$old$,
  $new$select p.id,n.id,n.parent_id,'objective','Management session failed twice; saved decisions and charges retained.'
  where not exists(select 1 from project_organization_exceptions x where x.project_id=p.id and x.origin_id=n.id and x.owner_id=n.parent_id and x.status='open'
   and x.reason='objective' and x.detail='Management session failed twice; saved decisions and charges retained.');$new$,name);
 body:=pg_temp.metered_replace(body,$old$ if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists($old$,
  $new$ if exists(select 1 from project_organization_nodes x where x.project_id=p.id and x.kind<>'worker' and x.status='active' and x.decision_needed
  and x.deadline>now() and public.project_org_management_resting(p.id,x.id,previous_mid)) then
  return jsonb_build_object('waiting',true,'detail','The responsible manager is asked again after a growing interval, because its last decisions brought no usable result.');
 end if;
 if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists($new$,name);
 execute body;
end $patch$;

-- 27. A project that an earlier release stopped because a request did not fit a recorded figure. Its job was refused before
-- any model answered, and the refusal binds a covered project no more, but such a job had no rerun and its stop waited for
-- a change that nothing made. It has the one recorded rerun every other failed job has.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_lifecycle_rerun_eligible(uuid)'::regprocedure);
 name constant text:='project_org_lifecycle_rerun_eligible';
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$   and coalesce(j.result->'admissionDenied','false'::jsonb)<>'true'::jsonb
$old$,$new$   and (coalesce(j.result->'admissionDenied','false'::jsonb)<>'true'::jsonb or public.project_usage_metered(p.id)
    and jsonb_typeof(j.result->'requestedTokens')='number' and jsonb_typeof(j.result->'remainingTokens')='number')
$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
 name constant text:='project_standing_resume';
begin
 if position('admissionDenied' in body)>0 then return; end if;
 execute pg_temp.metered_replace(body,$old$  if kind<>'management_unchanged' and not named_changed then$old$,$new$  if kind='lifecycle_job_failed' and not named_changed and public.project_usage_metered(p.id) then
   -- A job that was only refused for a recorded figure still has its one rerun.
   named_changed:=exists(select 1 from public.mission_assignments j where j.mission_id=public.project_org_lifecycle_mission(p.id) and j.status='failed'
    and j.result->'admissionDenied'='true'::jsonb and jsonb_typeof(j.result->'requestedTokens')='number' and jsonb_typeof(j.result->'remainingTokens')='number'
    and not exists(select 1 from public.project_events e where e.project_id=p.id and e.event='worker_resource_amended'
     and e.data->>'kind'='lifecycle-rerun-v1' and e.data->>'assignmentId'=j.id::text));
  end if;
  if kind<>'management_unchanged' and not named_changed then$new$,name);
end $patch$;

commit;
