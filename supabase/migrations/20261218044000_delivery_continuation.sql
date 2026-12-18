begin;

-- General delivery authorization, part 5: system continuation. One owner
-- decision authorizes up to native.maxDispatches runs inside the same limits
-- and window. The system may issue the next run's authority under that SAME
-- decision; it can never increase a limit, a ceiling or a deadline.

-- Whether, and why, the next run may be authorized without the owner.
-- Read-only; the same rules are used by the continuation itself and by the
-- owner view.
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

-- ONE general branch of the approval decision guard: an approval without its
-- own owner decision is admitted only as a system continuation that is equal
-- to its predecessor in every limit, deadline, account, model and plan.
create or replace function public.developer_delivery_continuation_allowed(new public.benchmark_native_spending_approvals)
 returns boolean language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare prior benchmark_native_spending_approvals; da jsonb:=new.developer_authority->'deliveryAuthorization'; pda jsonb;
begin
 if new.previous_developer_approval_id is null or new.developer_proposal_id is not null
  or da->>'kind' is distinct from 'delivery-authorization-v1' then return false; end if;
 select * into prior from benchmark_native_spending_approvals where id=new.previous_developer_approval_id;
 pda:=prior.developer_authority->'deliveryAuthorization';
 return coalesce(prior.id is not null and pda->>'kind'='delivery-authorization-v1'
  and new.owner_id=prior.owner_id and new.actor_id=prior.actor_id and new.chat_id=prior.chat_id
  and new.account_id=prior.account_id and new.repository=prior.repository and new.model=prior.model
  and new.protocol_digest=prior.protocol_digest and new.max_tokens=prior.max_tokens and new.deadline=prior.deadline
  and new.project_id=prior.project_id and new.task_id=prior.task_id and new.mission_assignment_id=prior.mission_assignment_id
  and new.trial_id is null and new.continuation_id is null and new.revoked_at is null and prior.revoked_at is null
  and (new.developer_authority-'checkpoint'-'releaseSha'-'deliveryAuthorization')
     =(prior.developer_authority-'checkpoint'-'releaseSha'-'deliveryAuthorization')
  and (da-'ordinal'-'sequence'-'transactionId')=(pda-'ordinal'-'sequence'-'transactionId')
  and (da->>'sequence')::integer=(pda->>'sequence')::integer+1
  and (da->>'ordinal')::integer between (pda->>'ordinal')::integer and (pda->>'ordinal')::integer+1
  and (da->>'ordinal')::integer<=(new.developer_authority#>>'{delivery,native,maxDispatches}')::integer
  and da->>'transactionId'=txid_current()::text
  and coalesce(new.developer_authority->>'releaseSha','')~'^[a-f0-9]{40}$'
  and exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=da->>'proposalId' and d.decision='approved'
    and d.owner_id=new.owner_id and d.developer_approval_id::text=da->>'rootApprovalId')
  and exists(select 1 from project_events e where e.project_id=new.project_id and e.event='developer_delivery_continued'
    and e.data->>'approvalId'=new.id::text and e.data->>'previousApprovalId'=prior.id::text
    and e.data->>'transactionId'=txid_current()::text and e.data->>'ordinal'=da->>'ordinal'),false);
end $function$;

-- The continuation receipt the guard relies on can be written only inside the
-- continuation function (which runs as its owner), never by an API role.
create or replace function public.developer_delivery_continuation_event_guard()
 returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin
 if current_user in ('service_role','anon','authenticated') then
  raise exception 'Delivery continuation receipts are written only by the continuation function';
 end if;
 return new;
end $function$;
drop trigger if exists developer_delivery_continuation_event_guard on public.project_events;
create trigger developer_delivery_continuation_event_guard before insert on public.project_events
 for each row when (new.event='developer_delivery_continued')
 execute function public.developer_delivery_continuation_event_guard();

DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.developer_approval_decision_guard()'::regprocedure);
 anchor:=$old$ if public.task4a_blocked_dispatch_native_decision_allowed(new::public.benchmark_native_spending_approvals) then return new;end if;$old$;
 -- Re-applying this file leaves an already amended guard as it is.
 IF position('developer_delivery_continuation_allowed' in src)>0 THEN
  IF array_length(string_to_array(src,'public.developer_delivery_continuation_allowed('),1) IS DISTINCT FROM 2
   OR array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Approval decision guard definition changed'; END IF;
  RETURN;
 END IF;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Approval decision guard definition changed'; END IF;
 EXECUTE replace(src,anchor,$new$ if public.developer_delivery_continuation_allowed(new::public.benchmark_native_spending_approvals) then return new;end if;
$new$||anchor);
END
$patch$;

-- Issues the next run's authority under the same owner decision.
create or replace function public.developer_lifecycle_continue(p_task uuid,p_release text,p_checkpoint jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare a benchmark_native_spending_approvals; fresh benchmark_native_spending_approvals; s jsonb; step jsonb; capacity jsonb;
 fresh_id uuid:=gen_random_uuid(); authority jsonb; lineage jsonb; j mission_assignments;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 select x.* into a from benchmark_native_spending_approvals x where x.task_id=p_task and x.developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=x.id) for update;
 if a.id is null then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','no_delivery_authorization','ownerDecisionRequired',true);
 end if;
 if coalesce(p_release,'')!~'^[a-f0-9]{40}$' then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','release_invalid','ownerDecisionRequired',false);
 end if;
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','checkpoint_mismatch','ownerDecisionRequired',false);
 end if;
 s:=developer_task_binding(a.owner_id,p_task);
 if a.developer_authority->'binding' is distinct from s->'binding'
  or a.developer_authority->'completionContract' is distinct from s->'project'->'completion_contract' then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','binding_changed','ownerDecisionRequired',true);
 end if;
 step:=public.developer_delivery_continuation_plan(p_task,p_release,p_checkpoint);
 if (step->>'eligible')::boolean is not true then
  if step->>'reason'='authority_current' then
   return jsonb_build_object('state','unchanged','approvalId',a.id,'ordinal',step->'ordinal','reason','authority_current');
  end if;
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',step;
 end if;
 lineage:=public.developer_delivery_lineage(a.id);
 authority:=a.developer_authority||jsonb_build_object('checkpoint',p_checkpoint,'releaseSha',p_release,
  'deliveryAuthorization',(a.developer_authority->'deliveryAuthorization')||jsonb_build_object(
    'ordinal',(step->>'ordinal')::integer,'sequence',(step->>'sequence')::integer,'transactionId',txid_current()::text));
 -- Same limits, same deadline, same account and model: copied, never recomputed.
 insert into benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id)
 values(fresh_id,a.owner_id,a.actor_id,a.chat_id,null,a.account_id,a.repository,a.model,a.protocol_digest,a.max_tokens,a.deadline,a.project_id,p_task,p_task,authority,a.id,null)
 returning * into fresh;
 insert into project_events(project_id,event,data) values(a.project_id,'developer_delivery_continued',jsonb_build_object(
  'taskId',p_task,'approvalId',fresh.id,'previousApprovalId',a.id,'rootApprovalId',lineage->>'rootApprovalId',
  'rootProposalId',lineage->>'rootProposalId','ordinal',(step->>'ordinal')::integer,'previousOrdinal',(step->>'previousOrdinal')::integer,
  'sequence',(step->>'sequence')::integer,'maxDispatches',(step->>'maxDispatches')::integer,'reason',step->>'reason',
  'stop',step->'stop','releaseSha',p_release,'previousReleaseSha',a.developer_authority->>'releaseSha',
  'runId',p_checkpoint->>'runId','checkpointSha',p_checkpoint->>'checkpointSha','transactionId',txid_current()::text,
  'limitsIncreased',false,'deadlineIncreased',false));
 update benchmark_execution_grants set stopped_at=coalesce(stopped_at,clock_timestamp()) where account_id=a.account_id and stopped_at is null;
 update agent_tasks set status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||jsonb_build_object('developerApprovalId',fresh.id),updated_at=now() where id=p_task;
 update mission_assignments set status='waiting_external',lease=null,lease_until=null,available_at=now(),updated_at=now() where id=p_task returning * into j;
 update agent_missions set status='running',updated_at=now() where id=j.mission_id and status in ('running','blocked');
 update work_projects set status='running',lease=null,lease_until=null,impediment=null,progress_since=clock_timestamp(),
  detail='Delivery continues under the existing owner authorization; original Developer task awaiting verified continuation.',updated_at=now()
  where id=a.project_id and status in ('running','blocked');
 -- Only while every ledger still guarantees the remaining plan.
 capacity:=public.developer_delivery_capacity(p_task);
 if (capacity#>>'{remaining,native,calls}')::bigint=0 then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','plan_exhausted','ownerDecisionRequired',true,'capacity',capacity-'plan');
 end if;
 if coalesce((capacity->>'guaranteed')::boolean,false) is not true then
  raise exception 'DELIVERY_CONTINUATION_REFUSED: %',jsonb_build_object('reason','capacity_not_guaranteed',
   'ownerDecisionRequired',coalesce((capacity->>'retryable')::boolean,false) is not true,'capacity',capacity-'plan');
 end if;
 return jsonb_build_object('state','continued','approvalId',fresh.id,'previousApprovalId',a.id,
  'rootApprovalId',lineage->>'rootApprovalId','rootProposalId',lineage->>'rootProposalId',
  'ordinal',(step->>'ordinal')::integer,'maxDispatches',(step->>'maxDispatches')::integer,'reason',step->>'reason',
  'releaseSha',p_release,'previousReleaseSha',a.developer_authority->>'releaseSha',
  'deadline',fresh.deadline,'capacity',capacity-'plan');
end $function$;

revoke all on function public.developer_delivery_continuation_event_guard() from public,anon,authenticated;
revoke all on function public.developer_delivery_continuation_plan(uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_continuation_allowed(public.benchmark_native_spending_approvals) from public,anon,authenticated;
revoke all on function public.developer_lifecycle_continue(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.developer_lifecycle_continue(uuid,text,jsonb) to service_role;

commit;
