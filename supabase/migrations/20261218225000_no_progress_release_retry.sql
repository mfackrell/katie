begin;

-- General delivery authorization: a stop without progress and a newer release.
--
-- One owner decision authorizes up to native.maxDispatches runs inside fixed
-- limits and one window. Until now every run that stopped because its workers
-- made no progress ended that authorization, whatever the cause, so a defect of
-- the platform itself (workers given unusable input) cost the owner a new
-- decision although the plan still had runs.
--
-- Rule: a stop without progress is final for the release that produced it. The
-- same release never retries it. When the qualified release is a different one
-- (the server attests that it descends from the bound release), the system may
-- issue the plan's next run under the SAME owner decision. Nothing else changes:
-- the same limits, ceiling, window and number of runs; plan_exhausted and
-- scope_or_authority stops still need the owner; the continuation is recorded
-- with its reason and both release commits like every other continuation.
--
-- Without a release to compare (the owner view) the answer stays "the owner
-- decides", with the reason no_progress_on_release so that the server knows a
-- different release may continue.
create or replace function public.developer_delivery_continuation_plan(p_task uuid,p_release text,p_checkpoint jsonb)
 returns jsonb language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare a benchmark_native_spending_approvals; g benchmark_execution_grants; acct benchmark_budget_accounts; t agent_tasks;
 p work_projects; lineage jsonb; receipt jsonb; kind text; continuable boolean; claimed boolean; ran uuid;
 ordinal integer; next_ordinal integer; reason text; why text;
begin
 select x.* into a from benchmark_native_spending_approvals x where x.task_id=p_task and x.developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=x.id);
 if a.id is null then return jsonb_build_object('eligible',false,'reason','no_delivery_authorization','ownerDecisionRequired',true); end if;
 lineage:=public.developer_delivery_lineage(a.id);
 if lineage is null then return jsonb_build_object('eligible',false,'reason','no_delivery_authorization','ownerDecisionRequired',true); end if;
 ordinal:=(lineage->>'ordinal')::integer;
 select * into acct from benchmark_budget_accounts where id=a.account_id;
 select * into t from agent_tasks where id=p_task;
 select * into p from work_projects where id=a.project_id;
 select * into g from benchmark_execution_grants where developer_approval_id=a.id;
 receipt:=t.external->'receipt';
 -- The stop reason is an object {kind, continuable}; the flat spelling is accepted too.
 kind:=coalesce(receipt#>>'{stop,kind}',case when jsonb_typeof(receipt->'stop')='string' then receipt->>'stop' end);
 continuable:=case when jsonb_typeof(receipt#>'{stop,continuable}')='boolean' then (receipt#>>'{stop,continuable}')::boolean
  when jsonb_typeof(receipt->'continuable')='boolean' then (receipt->>'continuable')::boolean else null end;
 claimed:=exists(select 1 from project_events e where e.project_id=a.project_id
   and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=a.id::text);
 with recursive chain(id,parent,depth) as (
  select a.id,a.previous_developer_approval_id,0
  union all select x.id,x.previous_developer_approval_id,c.depth+1 from chain c
   join benchmark_native_spending_approvals x on x.id=c.parent where c.depth<256)
 select c.id into ran from chain c join benchmark_execution_grants x on x.developer_approval_id=c.id order by c.depth limit 1;
 reason:=case
  when a.revoked_at is not null or acct.id is null or acct.frozen_at is not null then 'authority_revoked_or_frozen'
  when a.deadline<=clock_timestamp() then 'window_expired'
  when p.status not in ('running','blocked') then 'project_not_active'
  when t.status in ('ready','completed') then 'native_work_completed'
  when (lineage->>'sequence')::integer>=(public.developer_delivery_platform()->>'maxAuthorityChainLength')::integer then 'max_dispatches_reached'
  when exists(select 1 from benchmark_budget_calls c where c.account_id=a.account_id and c.state<>'settled') then 'calls_unsettled'
  else null end;
 if reason is not null then
  return jsonb_build_object('eligible',false,'reason',reason,'ownerDecisionRequired',reason not in ('calls_unsettled','native_work_completed'),
   'approvalId',a.id,'ordinal',ordinal);
 end if;
 if a.consumed_at is not null then
  -- A run was granted. It must be over, with a continuable typed stop.
  if g.id is null or t.status<>'blocked' or receipt->>'outcome' is distinct from 'BLOCKED' then
   return jsonb_build_object('eligible',false,'reason',case when t.status<>'blocked' then 'run_in_flight' else 'receipt_missing' end,
    'ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
  end if;
  if kind is null then why:='stop_reason_unknown';
  elsif kind='no_progress' then
   -- Final for the release that produced it; another qualified release may use the plan's next run.
   if ordinal+1>(lineage->>'maxDispatches')::integer then why:='max_dispatches_reached';
   elsif p_release is null or a.developer_authority->>'releaseSha' is not distinct from p_release then why:='no_progress_on_release';
   end if;
  elsif kind not in ('run_time_exhausted','infrastructure') or continuable is not true then why:='stop_reason_terminal';
  elsif ordinal+1>(lineage->>'maxDispatches')::integer then why:='max_dispatches_reached';
  end if;
  if why is not null then
   return jsonb_build_object('eligible',false,'reason',why,'ownerDecisionRequired',true,'stop',kind,'approvalId',a.id,'ordinal',ordinal);
  end if;
  next_ordinal:=ordinal+1; why:=kind;
 elsif claimed then
  -- A dispatch was claimed but no grant was ever issued: lost dispatch.
  if t.status<>'blocked' or receipt->>'outcome' is distinct from 'BLOCKED' then
   return jsonb_build_object('eligible',false,'reason','run_in_flight','ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
  end if;
  if kind is null then why:='stop_reason_unknown';
  elsif kind not in ('capacity_not_guaranteed','infrastructure','run_time_exhausted') or continuable is not true then why:='stop_reason_terminal';
  elsif ordinal+1>(lineage->>'maxDispatches')::integer then why:='max_dispatches_reached';
  end if;
  if why is not null then
   return jsonb_build_object('eligible',false,'reason',why,'ownerDecisionRequired',true,'stop',kind,'approvalId',a.id,'ordinal',ordinal);
  end if;
  next_ordinal:=ordinal+1; why:='lost_dispatch';
 elsif p_release is not null and a.developer_authority->>'releaseSha' is distinct from p_release then
  -- Nothing was claimed or consumed; only the qualified release changed.
  next_ordinal:=ordinal; why:='release_changed';
 else
  return jsonb_build_object('eligible',false,'reason','authority_current','ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
 end if;
 -- The authenticated checkpoint must come from the latest granted run.
 if p_checkpoint is not null and (jsonb_typeof(p_checkpoint)<>'object' or p_checkpoint->>'taskId' is distinct from p_task::text
   or p_checkpoint->>'scopeHash' is distinct from a.developer_authority->>'scopeHash'
   or coalesce(p_checkpoint->>'checkpointSha','')!~'^[a-f0-9]{40}$' or coalesce(p_checkpoint->>'runId','')!~'^[1-9][0-9]*$'
   or p_checkpoint->>'approvalId' is distinct from ran::text
   or (p_checkpoint ? 'grantId' and not exists(select 1 from benchmark_execution_grants x where x.developer_approval_id=ran and x.id::text=p_checkpoint->>'grantId'))
   or (a.consumed_at is not null and receipt->>'run_id' is distinct from p_checkpoint->>'runId')) then
  return jsonb_build_object('eligible',false,'reason','checkpoint_mismatch','ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
 end if;
 return jsonb_build_object('eligible',true,'reason',why,'ownerDecisionRequired',false,'approvalId',a.id,
  'ordinal',next_ordinal,'previousOrdinal',ordinal,'sequence',(lineage->>'sequence')::integer+1,
  'maxDispatches',(lineage->>'maxDispatches')::integer,'stop',kind,'grantId',g.id);
end $function$;

revoke all on function public.developer_delivery_continuation_plan(uuid,text,jsonb) from public,anon,authenticated;

commit;
