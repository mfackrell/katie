begin;

-- Coding runs, their results and releases of a covered project go on.
--
-- 1. Nobody is asked to decide a finished result while one of its calls has no known outcome. The connection to an answer
--    can break. The work is done again and passes, but the lost call stays open for up to an hour, and as long as it is open
--    every acceptance of the result is refused. The responsible manager was asked again and again, two sessions in every
--    round, and was recorded as a manager that cannot achieve its objective; at the end of the project the closing was refused
--    in the same way and the project stopped. Now the project waits for the call and says so. A call whose answer came
--    without its usage is settled like one whose answer never came; it was open for good.
--
-- No check, acceptance or record of usage changes. Projects that are not covered (project_usage_metered) keep every answer.

do $require$
begin
 if to_regprocedure('public.project_org_return_plan(uuid,text,jsonb)') is null or to_regprocedure('public.project_release_way_back(integer,integer)') is null then
  raise exception 'The way back of every stop and of every release is required first'; end if;
end $require$;

create or replace function pg_temp.patch(p_function regprocedure, p_old text, p_new text) returns text language plpgsql as $$
declare body text:=pg_get_functiondef(p_function); found integer:=(length(body)-length(replace(body,p_old,'')))/length(p_old);
begin
 if position(p_new in body)>0 then return 'already'; end if;
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_function,found,left(p_old,120); end if;
 execute replace(body,p_old,p_new); return 'patched';
end $$;

-- 1. The acceptance of a coding result needs the outcome of every call of its mission, the closing that of every call of the project.
create or replace function public.project_result_unsettled(p_project uuid) returns boolean
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select exists(select 1 from public.work_projects p join public.agent_missions done on done.id=p.active_mission_id and done.status='completed' and done.project_kind in ('development','assessment')
  where p.id=p_project and public.project_usage_metered(p.id)
   and (exists(select 1 from public.mission_calls call join public.mission_assignments j on j.id=call.job_id join public.agent_missions m on m.id=j.mission_id
     where m.project_id=p.id and (m.id=done.id or done.project_kind='assessment') and (call.status<>'completed' or call.actual_tokens is null))
    or exists(select 1 from public.benchmark_budget_calls call join public.benchmark_budget_accounts account on account.id=call.account_id
     left join public.mission_assignments j on j.id=account.developer_task_id
     where account.developer_project_id=p.id and (j.mission_id=done.id or done.project_kind='assessment') and call.state<>'settled')))
$$;
select pg_temp.patch('public.project_org_schedule(uuid,uuid)',
$old$ PERFORM public.project_org_supersede_exceptions(p_project);
$old$,
$new$ PERFORM public.project_org_supersede_exceptions(p_project);
 IF public.project_result_unsettled(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','The answer to one request of this work was lost on its way. The finished result is decided as soon as that is cleared up.');
 END IF;
$new$);
select pg_temp.patch('public.project_settle_unknown_calls(uuid)',
$old$ for c in select call.id,call.reserved_tokens,call.model,call.created_at,job.mission_id
$old$,
$new$ for c in select call.id,call.reserved_tokens,call.model,call.created_at,job.mission_id,call.provider_receipt is not null answered
$new$);
select pg_temp.patch('public.project_settle_unknown_calls(uuid)',
$old$   and call.provider_receipt is null and call.created_at<=now()-interval '1 hour'
$old$,
$new$   and (call.provider_receipt is null or metered and call.provider_receipt#>'{receipt,usage,total_tokens}' is null) and call.created_at<=now()-interval '1 hour'
$new$);
select pg_temp.patch('public.project_settle_unknown_calls(uuid)',
$old$   'basis','The provider outcome of this call stayed unknown. It is settled at the full reservation it already held. No usage was reported and no provider receipt exists.'));
$old$,
$new$   'basis',case when c.answered then 'The provider answered this call without its usage. It is settled at the full reservation it already held; the saved receipt stays as it is.'
    else 'The provider outcome of this call stayed unknown. It is settled at the full reservation it already held. No usage was reported and no provider receipt exists.' end));
$new$);

revoke all on function public.project_result_unsettled(uuid) from public,anon,authenticated;
grant execute on function public.project_result_unsettled(uuid) to service_role;
commit;
