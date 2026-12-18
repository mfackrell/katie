begin;

-- General delivery authorization, part 4: the capacity gate. It is computed
-- from the live approval's stored plan and the current ledgers only, never
-- from caller-supplied numbers. Nothing starts unless it is guaranteed.

create or replace function public.developer_delivery_capacity(p_task uuid)
 returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare a benchmark_native_spending_approvals; root benchmark_native_spending_approvals; o benchmark_lifecycle_proposals;
 acct benchmark_budget_accounts; t agent_tasks; j mission_assignments; m agent_missions; p work_projects;
 lineage jsonb; plan jsonb; remaining jsonb; ledger_state jsonb; org jsonb; r jsonb; stage jsonb; stages jsonb:='[]'::jsonb;
 shortages jsonb:='[]'::jsonb; prices jsonb; role text; role_tokens bigint; ends timestamptz; needed bigint:=0;
 n_calls bigint; n_tok bigint; c_calls bigint; c_tok bigint; m_tok bigint; m_slots bigint; a_calls bigint; a_tok bigint; a_slots bigint;
 used_calls bigint; used_tok bigint; used_slots bigint; pending boolean; ordinal integer; dispatches integer; floor_seconds bigint;
 run_seconds bigint; plan_price numeric; live_price numeric; fresh boolean;
begin
 select x.* into a from benchmark_native_spending_approvals x where x.task_id=p_task and x.developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=x.id);
 if a.id is null then
  return jsonb_build_object('guaranteed',false,'shortages',jsonb_build_array(jsonb_build_object('ledger','authority.live','required',1,'available',0)),
   'plan',null,'ordinal',0,'dispatchesRemaining',0,'windowEndsAt',null,'retryable',false);
 end if;
 lineage:=public.developer_delivery_lineage(a.id);
 if lineage is null then
  -- An approval without a delivery plan authorizes no new run.
  return jsonb_build_object('guaranteed',false,'shortages',jsonb_build_array(jsonb_build_object('ledger','deliveryPlan','required',1,'available',0)),
   'plan',null,'ordinal',0,'dispatchesRemaining',0,'windowEndsAt',floor(extract(epoch from a.deadline)*1000)::bigint,
   'approvalId',a.id,'retryable',false);
 end if;
 plan:=lineage->'plan'; ordinal:=(lineage->>'ordinal')::integer; dispatches:=(lineage->>'maxDispatches')::integer;
 select * into root from benchmark_native_spending_approvals where id=(lineage->>'rootApprovalId')::uuid;
 select * into o from benchmark_lifecycle_proposals where id=lineage->>'rootProposalId';
 select * into acct from benchmark_budget_accounts where id=a.account_id;
 select * into t from agent_tasks where id=p_task;
 select * into j from mission_assignments where id=p_task;
 select * into m from agent_missions where id=j.mission_id;
 select * into p from work_projects where id=a.project_id;
 -- The plan must be the one the owner approved, and this approval must
 -- descend from that decision without leaving the task, owner or account.
 if root.id is null or o.id is null or root.developer_proposal_id is distinct from o.id
  or root.task_id is distinct from p_task or root.owner_id is distinct from a.owner_id or root.account_id is distinct from a.account_id
  or root.revoked_at is not null or o.proposal#>'{proposed,delivery}' is distinct from plan
  or root.developer_authority->'delivery' is distinct from plan
  or not exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id and d.decision='approved'
    and d.developer_approval_id=root.id and d.owner_id=a.owner_id)
  or not exists(with recursive chain(id,parent,depth) as (
     select a.id,a.previous_developer_approval_id,0
     union all select x.id,x.previous_developer_approval_id,c.depth+1 from chain c
      join benchmark_native_spending_approvals x on x.id=c.parent where c.depth<256 and c.id<>root.id)
    select 1 from chain where id=root.id and depth=(lineage->>'sequence')::integer-1)
 then shortages:=shortages||jsonb_build_object('ledger','authority.decision','required',1,'available',0); end if;
 if a.revoked_at is not null then shortages:=shortages||jsonb_build_object('ledger','authority.revoked','required',0,'available',1); end if;
 if acct.id is null or acct.frozen_at is not null then shortages:=shortages||jsonb_build_object('ledger','account.frozen','required',0,'available',1); end if;
 if ordinal>dispatches then shortages:=shortages||jsonb_build_object('ledger','dispatches','required',ordinal,'available',dispatches); end if;
 pending:=a.consumed_at is null;
 -- What the plan has already consumed since the owner decision.
 n_calls:=(plan#>>'{native,maxCalls}')::bigint; n_tok:=(plan#>>'{native,maxTokens}')::bigint;
 select count(*),coalesce(sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end),0)
 into used_calls,used_tok from mission_calls c where c.job_id=p_task and c.created_at>=root.created_at;
 n_calls:=greatest(0,n_calls-used_calls); n_tok:=greatest(0,n_tok-used_tok);
 -- A task whose verified receipt is in (ready) has no native work left.
 if t.status in ('ready','completed') or n_calls=0 or n_tok=0 then n_calls:=0; n_tok:=0; end if;
 remaining:=jsonb_set(jsonb_set(plan,'{native,maxCalls}',to_jsonb(n_calls)),'{native,maxTokens}',to_jsonb(n_tok));
 for stage in select * from jsonb_array_elements(plan->'stages') loop
  if stage->>'id'='completion' then
   select count(*),coalesce(sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end),0)
   into used_calls,used_tok from mission_calls c join mission_assignments x on x.id=c.job_id
   where x.mission_id=m.id and x.id<>p_task and c.created_at>=root.created_at;
   c_calls:=greatest(0,(stage#>>'{calls,max}')::bigint-used_calls); c_tok:=greatest(0,(stage->>'maxTokens')::bigint-used_tok);
   if c_calls=0 or c_tok=0 then c_calls:=0; c_tok:=0; end if;
   stage:=jsonb_set(jsonb_set(stage,'{calls,max}',to_jsonb(c_calls)),'{maxTokens}',to_jsonb(c_tok));
  elsif stage->>'id' in ('management','assessment') then
   select count(distinct x.id),count(c.id),coalesce(sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end),0)
   into used_slots,used_calls,used_tok from agent_missions x left join mission_assignments y on y.mission_id=x.id
    left join mission_calls c on c.job_id=y.id
   where x.project_id=p.id and x.project_kind=stage->>'id' and x.created_at>=root.created_at;
   if stage->>'id'='management' then
    m_tok:=greatest(0,(stage->>'maxTokens')::bigint-used_tok); m_slots:=greatest(0,(stage->>'missionSlots')::bigint-used_slots);
    stage:=jsonb_set(jsonb_set(stage,'{maxTokens}',to_jsonb(m_tok)),'{missionSlots}',to_jsonb(m_slots));
   else
    a_calls:=greatest(0,(stage#>>'{calls,max}')::bigint-used_calls); a_tok:=greatest(0,(stage->>'maxTokens')::bigint-used_tok);
    a_slots:=greatest(0,(stage->>'missionSlots')::bigint-used_slots);
    if a_calls=0 or a_tok=0 then a_calls:=0; a_tok:=0; end if;
    stage:=jsonb_set(jsonb_set(jsonb_set(stage,'{calls,max}',to_jsonb(a_calls)),'{maxTokens}',to_jsonb(a_tok)),'{missionSlots}',to_jsonb(a_slots));
   end if;
  end if;
  stages:=stages||stage;
 end loop;
 remaining:=jsonb_set(remaining,'{stages}',stages);
 -- Every ledger must hold what is already consumed plus the remaining plan.
 ledger_state:=public.developer_delivery_state(p_task); org:=ledger_state->'organization';
 if ledger_state is null then
  shortages:=shortages||jsonb_build_object('ledger','authority.live','required',1,'available',0);
 else
  for r in select * from jsonb_array_elements(public.developer_delivery_requirements(ledger_state,remaining)) loop
   if (r->>'current')::numeric<(r->>'required')::numeric then
    shortages:=shortages||jsonb_build_object('ledger',(r->>'ledger')||coalesce(':'||(r->>'role'),''),'id',r->'id',
     'required',r->'required','available',r->'current');
   end if;
  end loop;
  -- While native or completion work remains its work package must be
  -- running and its delegation active; afterwards the package is evaluated.
  if not public.developer_delivery_absent(org) and (n_tok>0 or coalesce(c_tok,0)>0) then
   if org#>>'{package,status}' is distinct from 'running' then
    shortages:=shortages||jsonb_build_object('ledger','package.status','required',1,'available',0); end if;
   if exists(select 1 from jsonb_array_elements(org->'nodes') x where (((x->>'native')::boolean and n_tok>0)
      or ((x->>'completion')::boolean and coalesce(c_tok,0)>0)) and x->>'status'<>'active') then
    shortages:=shortages||jsonb_build_object('ledger','node.status','required',1,'available',0); end if;
  end if;
 end if;
 -- Every deadline, and the admission estimate each worker contract enforces.
 ends:=least(a.deadline,p.deadline,m.deadline);
 if not public.developer_delivery_absent(org) then
  ends:=least(ends,to_timestamp((org#>>'{package,deadline}')::numeric/1000),
   (select to_timestamp(min((x->>'deadline')::numeric)/1000) from jsonb_array_elements(org->'nodes') x
     where (x->>'native')::boolean or (x->>'completion')::boolean),
   (select to_timestamp(min((x->>'deadline')::numeric)/1000) from jsonb_array_elements(org->'contracts') x));
 end if;
 run_seconds:=(plan#>>'{native,run,timeoutSeconds}')::bigint;
 floor_seconds:=coalesce((org->>'smartEstimateFloorSeconds')::bigint,0);
 -- A run that is about to start needs a whole run plus that estimate.
 if pending and n_calls>0 then needed:=run_seconds+floor_seconds; end if;
 if ends is null or ends<=clock_timestamp()+make_interval(secs=>needed) then
  shortages:=shortages||jsonb_build_object('ledger','window.seconds','required',needed,
   'available',greatest(0,floor(extract(epoch from coalesce(ends,clock_timestamp())-clock_timestamp()))::bigint));
 end if;
 -- Prices: never dearer than the plan's maximum, and verified recently
 -- enough for the admission guards (routine upkeep; transient when stale).
 prices:=public.developer_delivery_prices(a.model,a.project_id);
 for role,role_tokens in select * from (values ('native',n_tok),('completion',coalesce(c_tok,0)),
   ('management',coalesce(m_tok,0)),('assessment',coalesce(a_tok,0))) v(role,role_tokens) loop
  if role_tokens>0 then
   plan_price:=public.developer_delivery_money(plan#>array['basis','prices',role,'maximum','ledgerMicrousdPerMillion']);
   live_price:=public.developer_delivery_money(prices#>array[role,'maximum','ledgerMicrousdPerMillion']);
   if plan_price is null or live_price is null or live_price>plan_price then
    shortages:=shortages||jsonb_build_object('ledger','price.value:'||role,'required',coalesce(live_price,0),'available',coalesce(plan_price,0));
   end if;
   if role='management' then
    fresh:=exists(select 1 from model_registry r where r.provider_name in ('openai','anthropic') and r.reasoning_tier='high'
      and r.capability_status='verified' and r.is_active and r.routing_eligibility='verified' and r.pricing_status='verified'
      and r.pricing_input_per_1m is not null and r.pricing_output_per_1m is not null
      and least(r.pricing_verified_at,r.capability_verified_at)>=clock_timestamp()-interval '24 hours'
      and greatest(r.pricing_verified_at,r.capability_verified_at)<=clock_timestamp());
   else
    fresh:=exists(select 1 from model_registry r where r.provider_name='openai' and r.model_id=a.model and r.pricing_status='verified'
      and r.pricing_verified_at<=clock_timestamp()
      and r.pricing_verified_at>=clock_timestamp()-interval '24 hours'
        +make_interval(secs=>case when role='native' and pending then least(run_seconds,82800) else 0 end));
   end if;
   if not fresh then
    shortages:=shortages||jsonb_build_object('ledger','price.verified:'||role,'required',1,'available',0,'transient',true);
   end if;
  end if;
 end loop;
 return jsonb_build_object('guaranteed',jsonb_array_length(shortages)=0,'shortages',shortages,'plan',plan,
  'ordinal',ordinal,'dispatchesRemaining',greatest(0,dispatches-ordinal+case when pending then 1 else 0 end),
  'windowEndsAt',floor(extract(epoch from ends)*1000)::bigint,
  'approvalId',a.id,'rootApprovalId',root.id,'rootProposalId',o.id,'consumed',not pending,
  'remaining',jsonb_build_object('native',jsonb_build_object('calls',n_calls,'tokens',n_tok),
    'completion',jsonb_build_object('calls',coalesce(c_calls,0),'tokens',coalesce(c_tok,0)),
    'management',jsonb_build_object('tokens',coalesce(m_tok,0),'missionSlots',coalesce(m_slots,0)),
    'assessment',jsonb_build_object('calls',coalesce(a_calls,0),'tokens',coalesce(a_tok,0),'missionSlots',coalesce(a_slots,0))),
  'retryable',jsonb_array_length(shortages)>0 and not exists(select 1 from jsonb_array_elements(shortages) x
    where coalesce((x->>'transient')::boolean,false) is false));
end $function$;

-- The grant is refused BEFORE the approval is consumed when the remaining
-- plan is not guaranteed on every ledger.
create or replace function public.developer_issue_execution_grant(p_approval uuid,p_task uuid,p_digest text,p_release text)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare a benchmark_native_spending_approvals;s jsonb;g benchmark_execution_grants;epoch bigint;capacity jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into a from benchmark_native_spending_approvals where id=p_approval for update;
 if a.id is null or a.developer_authority is null or a.task_id is distinct from p_task
  or a.consumed_at is not null or a.revoked_at is not null or a.deadline<=clock_timestamp()
  or coalesce(p_digest,'')!~'^[a-f0-9]{64}$' or coalesce(p_release,'')!~'^[a-f0-9]{40}$'
  or exists(select 1 from benchmark_native_spending_approvals where previous_developer_approval_id=a.id)
  then raise exception 'Ordinary grant authority unavailable';end if;
 s:=developer_task_binding(a.owner_id,p_task);
 if a.developer_authority->'binding' is distinct from s->'binding'
  or a.developer_authority->'completionContract' is distinct from s->'project'->'completion_contract'
  or s->'project'->>'status'<>'running' or s->'mission'->>'status'<>'running'
  or s->'task'->'external'->>'developerApprovalId' is distinct from a.id::text
  or s->'task'->'external'->>'developerReleaseSha' is distinct from p_release
  or (case when exists(select from developer_native_release_handoffs where approval_id=a.id and pregrant is not null)
     then developer_pregrant_evidence(a.id,p_release)->>'claimed' is distinct from 'true'
     else not exists(select 1 from project_events where project_id=a.project_id and event='developer_native_dispatch_claimed' and data->>'approvalId'=a.id::text and data->>'releaseSha'=p_release)
     end)
  or exists(select 1 from benchmark_budget_calls where account_id=a.account_id and state<>'settled')
  then raise exception 'Ordinary dispatch binding or accounting unavailable';end if;
 perform 1 from benchmark_budget_accounts where id=a.account_id and arm='developer' and frozen_at is null for update;
 if not found then raise exception 'Ordinary account frozen or unavailable';end if;
 capacity:=public.developer_delivery_capacity(p_task);
 if coalesce((capacity->>'guaranteed')::boolean,false) is not true or capacity->>'approvalId' is distinct from a.id::text then
  raise exception 'DELIVERY_CAPACITY_NOT_GUARANTEED: %',capacity-'plan';
 end if;
 select coalesce(max(execution_epoch),0)+1 into epoch from benchmark_execution_grants where account_id=a.account_id;
 insert into benchmark_execution_grants(token_digest,trial_id,account_id,owner_actor_id,protocol_digest,repository,model,execution_epoch,deadline,project_id,mission_assignment_id,developer_approval_id)
 values(p_digest,null,a.account_id,a.actor_id,a.protocol_digest,a.repository,a.model,epoch,least(a.deadline,(s->'project'->>'deadline')::timestamptz),a.project_id,p_task,a.id) returning * into g;
 update benchmark_native_spending_approvals set consumed_at=clock_timestamp() where id=a.id;
 return jsonb_build_object('grantId',g.id,'executionEpoch',g.execution_epoch);
end $function$;

-- The dispatch claim is not written (and so not burned) for an approval whose
-- capacity is not guaranteed.
create or replace function public.developer_claim_dispatch_without_task4a_guard(p_approval uuid,p_release text)
 returns boolean language plpgsql security definer set search_path to 'public' as $function$
declare a benchmark_native_spending_approvals;s jsonb;capacity jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into a from benchmark_native_spending_approvals where id=p_approval for update;
 if a.id is null or a.developer_authority is null or a.consumed_at is not null or a.revoked_at is not null or a.deadline<=clock_timestamp()
  or not public.developer_dispatch_release_matches(a.id,p_release)
  or coalesce(p_release,'')!~'^[a-f0-9]{40}$' or exists(select 1 from benchmark_native_spending_approvals where previous_developer_approval_id=a.id)
  then return false;end if;
 s:=developer_task_binding(a.owner_id,a.task_id);
 if a.developer_authority->'binding' is distinct from s->'binding'
  or a.developer_authority->'completionContract' is distinct from s->'project'->'completion_contract'
  or exists(select 1 from project_events where project_id=a.project_id and event='developer_native_dispatch_claimed' and data->>'approvalId'=a.id::text)
  or exists(select 1 from benchmark_budget_calls where account_id=a.account_id and state<>'settled')
  or s->'project'->>'status'<>'running' or s->'mission'->>'status'<>'running' then return false;end if;
 capacity:=public.developer_delivery_capacity(a.task_id);
 if coalesce((capacity->>'guaranteed')::boolean,false) is not true or capacity->>'approvalId' is distinct from a.id::text then return false;end if;
 insert into project_events(project_id,event,data) values(a.project_id,'developer_native_dispatch_claimed',jsonb_build_object('approvalId',a.id,'taskId',a.task_id,'releaseSha',p_release));
 update agent_tasks set status='dispatching',external=external||jsonb_build_object('developerApprovalId',a.id,'developerReleaseSha',p_release,'developerDispatchSince',clock_timestamp(),'attempted',true,'dispatchStartedAt',clock_timestamp()),updated_at=now() where id=a.task_id;
 update mission_assignments set status='waiting_external',lease=null,lease_until=null,available_at=now(),updated_at=now() where id=a.task_id;
 return true;
end $function$;

revoke all on function public.developer_delivery_capacity(uuid) from public,anon,authenticated;
grant execute on function public.developer_delivery_capacity(uuid) to service_role;

commit;
