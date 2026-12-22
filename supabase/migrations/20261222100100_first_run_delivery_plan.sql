-- The first delivery plan of a task for which nothing was ever granted. Its position is the commit its first run
-- starts from, as developer_first_run_baseline attests it; the plan is offered, decided and continued exactly like
-- every other plan: the owner decides it, or his standing authorization does and the decision cites it. It is
-- decided only while the organization meets its conditions for native work of the task, apart from the deadlines of
-- the project and of the worker node, which the decision itself moves (project_org_native_condition). A release
-- that moves before the first claim, and a claimed dispatch that never received a grant, continue under the same
-- decision from the same baseline and from nothing else: a chain without a granted run has no other checkpoint.
-- A dispatch stop recorded for the claimed approval is the stop of that dispatch. Every checkpoint of a task that
-- ran keeps its rules unchanged. Both functions keep their signatures and grants.
begin;

do $require$
declare f record;
begin
 if to_regprocedure('public.developer_first_run_baseline(uuid)') is null
  or to_regprocedure('public.project_org_native_condition(uuid,boolean)') is null
 then raise exception 'The first-run baseline must be installed before its delivery plan'; end if;
 -- Both functions are replaced as a whole. Only the bodies this migration was written for, or its own, may be
 -- replaced: a change made to one of them in between would be lost without a word.
 for f in select * from (values
   ('public.developer_delivery_position_refusal(jsonb,jsonb)','cdaf80a3259b98fdf2310c87061c1900','db9ecdbb73637727b77a332e49869728'),
   ('public.developer_delivery_continuation_plan(uuid,text,jsonb)','6e8e70f023088c6768b19f04858b08df','c2d9d7c45f1c811dd0ad77f8870e5d2e')) x(name,former,own) loop
  if not exists(select 1 from pg_proc where oid=to_regprocedure(f.name) and md5(prosrc) in (f.former,f.own)) then
   raise exception 'Unexpected predecessor of %', f.name; end if;
 end loop;
end $require$;

create or replace function public.developer_delivery_position_refusal(s jsonb, cp jsonb)
 returns text
 language plpgsql
 stable
 set search_path to 'public', 'pg_temp'
as $function$
declare task jsonb:=s#>'{snapshot,task}'; leaf jsonb:=s#>'{snapshot,approval}'; ran uuid; claimed boolean;
begin
 -- A task for which nothing was ever granted is positioned at the commit its first run starts from. Only the
 -- database's own attestation of that baseline is accepted, and only while no dispatch of the task is in flight
 -- and the organization meets its conditions for native work of the task. The deadlines of the project and of
 -- the worker node are not read here: the decision this position is for moves both, and the claim reads them.
 if jsonb_typeof(cp)='object' and cp->>'kind'='first-run-baseline' then
  if cp->>'taskId' is distinct from s#>>'{binding,taskId}' or cp->>'scopeHash' is distinct from s#>>'{binding,scopeHash}'
   or cp->>'projectId' is distinct from s#>>'{binding,projectId}'
   or cp is distinct from public.developer_first_run_baseline((s#>>'{binding,taskId}')::uuid) then return 'checkpoint_binding'; end if;
  if public.project_org_native_condition((s#>>'{binding,taskId}')::uuid,false) is not null then return 'organization_not_ready'; end if;
  claimed:=exists(select 1 from project_events e where e.project_id=(s#>>'{binding,projectId}')::uuid
    and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=leaf->>'id');
  if not (task->>'status'='blocked' or (leaf->>'consumed_at' is null and not claimed and task->>'status'='dispatching')) then
   return 'run_in_flight'; end if;
  if (s#>>'{stable,calls,unsettled}')::bigint>0 then return 'calls_unsettled'; end if;
  return null;
 end if;
 if cp is null or jsonb_typeof(cp) is distinct from 'object' or cp->>'taskId' is distinct from s#>>'{binding,taskId}'
  or cp->>'scopeHash' is distinct from s#>>'{binding,scopeHash}'
  or coalesce(cp->>'projectId',s#>>'{binding,projectId}') is distinct from s#>>'{binding,projectId}'
  or coalesce(cp->>'checkpointSha','')!~'^[a-f0-9]{40}$' or coalesce(cp->>'runId','')!~'^[1-9][0-9]*$'
  or coalesce(cp->>'approvalId','')!~'^[a-f0-9-]{36}$' then return 'checkpoint_binding'; end if;
 if task#>>'{external,receipt,outcome}' is distinct from 'BLOCKED'
  or task#>>'{external,receipt,run_id}' is distinct from cp->>'runId' then return 'receipt_mismatch'; end if;
 -- The checkpoint must come from the most recent run of this approval chain.
 with recursive chain(id,parent,depth) as (
  select a.id,a.previous_developer_approval_id,0 from benchmark_native_spending_approvals a where a.id=(leaf->>'id')::uuid
  union all select a.id,a.previous_developer_approval_id,c.depth+1 from chain c
   join benchmark_native_spending_approvals a on a.id=c.parent where c.depth<256)
 select c.id into ran from chain c join benchmark_execution_grants g on g.developer_approval_id=c.id order by c.depth limit 1;
 if ran is null or ran::text is distinct from cp->>'approvalId'
  or (cp ? 'grantId' and not exists(select 1 from benchmark_execution_grants g where g.developer_approval_id=ran and g.id::text=cp->>'grantId'))
 then return 'checkpoint_not_latest_run'; end if;
 claimed:=exists(select 1 from project_events e where e.project_id=(s#>>'{binding,projectId}')::uuid
   and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=leaf->>'id');
 if not (task->>'status'='blocked' or (leaf->>'consumed_at' is null and not claimed and task->>'status'='dispatching')) then
  return 'run_in_flight'; end if;
 if (s#>>'{stable,calls,unsettled}')::bigint>0 then return 'calls_unsettled'; end if;
 return null;
end $function$;

create or replace function public.developer_delivery_continuation_plan(p_task uuid, p_release text, p_checkpoint jsonb)
 returns jsonb
 language plpgsql
 stable
 set search_path to 'public', 'pg_temp'
as $function$
declare a benchmark_native_spending_approvals; g benchmark_execution_grants; acct benchmark_budget_accounts; t agent_tasks;
 p work_projects; lineage jsonb; receipt jsonb; kind text; continuable boolean; claimed boolean; ran uuid;
 ordinal integer; next_ordinal integer; reason text; why text;
 dstop jsonb;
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
  -- A dispatch stop recorded for this approval is the stop of that dispatch, with or without a run receipt.
  dstop:=case when jsonb_typeof(t.external->'dispatchStop')='object'
    and t.external#>>'{dispatchStop,approvalId}'=a.id::text then t.external->'dispatchStop' end;
  if dstop is not null then
   kind:=dstop->>'kind';
   continuable:=case when jsonb_typeof(dstop->'continuable')='boolean' then (dstop->>'continuable')::boolean else null end;
  end if;
  if t.status<>'blocked' or (receipt->>'outcome' is distinct from 'BLOCKED' and dstop is null) then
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
 -- A chain without a granted run continues only from the database's own first-run baseline: nothing was granted
 -- or consumed, the checkpoint is exactly the one its decision holds, and either only the qualified release
 -- changed or a claimed dispatch never received a grant.
 if jsonb_typeof(p_checkpoint)='object' and p_checkpoint->>'kind'='first-run-baseline' then
  if coalesce(why,'') not in ('release_changed','lost_dispatch') or ran is not null or a.consumed_at is not null
   or p_checkpoint is distinct from a.developer_authority->'checkpoint'
   or p_checkpoint is distinct from public.developer_first_run_baseline(p_task) then
   return jsonb_build_object('eligible',false,'reason','checkpoint_mismatch','ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
  end if;
 -- Without a granted run no other checkpoint exists.
 elsif p_checkpoint is not null and ran is null then
  return jsonb_build_object('eligible',false,'reason','checkpoint_mismatch','ownerDecisionRequired',false,'approvalId',a.id,'ordinal',ordinal);
 -- The authenticated checkpoint must come from the latest granted run.
 elsif p_checkpoint is not null and (jsonb_typeof(p_checkpoint)<>'object' or p_checkpoint->>'taskId' is distinct from p_task::text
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

revoke all on function public.developer_delivery_position_refusal(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_continuation_plan(uuid,text,jsonb) from public,anon,authenticated;

commit;
