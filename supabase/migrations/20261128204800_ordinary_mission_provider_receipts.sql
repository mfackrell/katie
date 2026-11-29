-- Reporting only. Existing admission, settlement, limits and native ledgers
-- remain unchanged. These observations are not provider invoice amounts.
begin;
alter table public.mission_calls add column provider_receipt jsonb;

-- Existing approvals and recovery offers bind the execution state. Reporting
-- observations must neither change those hashes nor omit any original field.
create or replace function public.project_org_scope_ratification_execution_state(p_project uuid) returns text
language sql stable security definer set search_path=public,pg_temp as $$
  select encode(sha256(convert_to(project_canonical(jsonb_build_object(
    'activeMissionId',p.active_mission_id,
    'mission',coalesce((select to_jsonb(m) from agent_missions m where m.id=p.active_mission_id),'null'::jsonb),
    'assignments',coalesce((select jsonb_agg(to_jsonb(j) order by j.id) from mission_assignments j where j.mission_id=p.active_mission_id),'[]'::jsonb),
    'organizationAssignments',coalesce((select jsonb_agg(to_jsonb(b) order by b.assignment_id) from project_organization_assignments b join mission_assignments j on j.id=b.assignment_id where j.mission_id=p.active_mission_id),'[]'::jsonb),
    'providerRequests',coalesce((select jsonb_agg(to_jsonb(r) order by r.started_at,r.id) from project_provider_requests r where r.mission_id=p.active_mission_id),'[]'::jsonb),
    'providerDispatches',coalesce((select jsonb_agg(to_jsonb(d) order by d.task_id,d.run_id) from project_provider_dispatches d join mission_assignments j on j.id=d.task_id where j.mission_id=p.active_mission_id),'[]'::jsonb),
    'missionCalls',coalesce((select jsonb_agg(to_jsonb(c)-'provider_receipt' order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id where j.mission_id=p.active_mission_id),'[]'::jsonb)
  )),'UTF8')),'hex') from work_projects p where p.id=p_project
$$;

-- Receipt-only updates must not repeat package or financial settlement. Every
-- update to an existing field retains the original trigger behavior, including
-- combined usage+receipt updates. The underlying guard functions are unchanged.
drop trigger project_org_call_settle on public.mission_calls;
create trigger project_org_call_settle before update on public.mission_calls for each row
 when (old.provider_receipt is not distinct from new.provider_receipt
  or (to_jsonb(old)-'provider_receipt') is distinct from (to_jsonb(new)-'provider_receipt'))
 execute function public.project_org_call_settlement();
drop trigger project_package_settled_call on public.mission_calls;
create trigger project_package_settled_call after update on public.mission_calls for each row
 when (old.provider_receipt is not distinct from new.provider_receipt
  or (to_jsonb(old)-'provider_receipt') is distinct from (to_jsonb(new)-'provider_receipt'))
 execute function public.project_package_settlement();

-- Required third argument avoids ambiguous resolution of the existing two-arg
-- function. Old callers and the canonical native settlement remain compatible.
create function public.finish_mission_call(p_call uuid,p_tokens integer,p_receipt jsonb)
returns void language plpgsql security invoker set search_path=public,pg_temp set lock_timeout='1000ms' as $$
declare c mission_calls;price jsonb;
begin
 -- The caller already used the unchanged two-arg settlement. This overload
 -- never repeats a financial transition; it observes only settled/uncertain rows.
 begin
  select * into c from mission_calls where id=p_call for update;
  if c.id is null or c.status not in ('completed','uncertain') or c.actual_tokens is distinct from p_tokens
   or jsonb_typeof(p_receipt) is distinct from 'object' or octet_length(p_receipt::text)>32768
   or coalesce(p_receipt->>'operation','') not in ('routing','execution')
   or coalesce(p_receipt->>'provider','')='' or coalesce(p_receipt->>'model','')=''
   or c.model is distinct from (p_receipt->>'provider')||':'||(p_receipt->>'model')
   or (p_receipt ? 'usage' and jsonb_typeof(p_receipt->'usage') not in ('object','null'))
   or (p_receipt ? 'id' and jsonb_typeof(p_receipt->'id') not in ('string','null'))
   or (p_receipt->'usage' ? 'total_tokens' and
       (p_receipt->'usage'->>'total_tokens')::numeric is distinct from p_tokens::numeric)
  then raise warning 'Optional mission provider receipt invalid for %',p_call;return;end if;
  if c.provider_receipt is not null then
   if c.provider_receipt->'receipt' is distinct from p_receipt then
    raise warning 'Conflicting optional mission provider receipt for %',p_call;
   end if;
   return;
  end if;
  -- Observe locally available rates after execution; never refresh, admit,
  -- invent a missing price, or label this snapshot as an invoiced charge.
  begin
   select jsonb_build_object('source','model_registry_at_settlement','provider',r.provider_name,'model',r.model_id,
    'status',r.pricing_status,'verifiedAt',r.pricing_verified_at,
    'inputPerMillion',r.pricing_input_per_1m,'outputPerMillion',r.pricing_output_per_1m,
    'cachedInputPerMillion',to_jsonb(r)->'pricing_cached_input_per_1m')
   into price from model_registry r where r.provider_name=p_receipt->>'provider' and r.model_id=p_receipt->>'model';
  exception when others then price:=null;
  end;
  update mission_calls set provider_receipt=jsonb_build_object(
   'version',1,'receipt',p_receipt,'pricingSnapshot',price,'observedAt',clock_timestamp(),
   'costBasis','observed usage and rate snapshot; no calculated or invoiced cost') where id=c.id;
 exception when others then
  raise warning 'Optional mission provider receipt could not be saved for %',p_call;
 end;
end $$;
revoke all on function public.finish_mission_call(uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.finish_mission_call(uuid,integer,jsonb) to service_role;
commit;
