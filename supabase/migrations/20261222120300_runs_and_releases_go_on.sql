begin;

-- Coding runs, their results and releases of a covered project go on.
--
-- 1. Nobody is asked to decide a finished result while one of its calls has no known outcome. The connection to an answer
--    can break. The work is done again and passes, but the lost call stays open for up to an hour, and as long as it is open
--    every acceptance of the result is refused. The responsible manager was asked again and again, two sessions in every
--    round, and was recorded as a manager that cannot achieve its objective; at the end of the project the closing was refused
--    in the same way and the project stopped. Now the project waits for the call and says so. A call whose answer came
--    without its usage is settled like one whose answer never came; it was open for good.
-- 2. A release that is refused for its product gives the finding back. A finished product can fail on the newest main: something
--    that it uses has changed there, or a check has become stricter. The release was only tried again, with the same product, 99
--    times. Now a release that finds a failure of the product in two tries in a row returns the plan of its project, like a
--    deployed check that is refused twice. The next version starts from the commit that failed, the newest main with the
--    finished product in it, so its coding runs meet the same failure in their own checks.
-- 3. A plan that names too few paths learns it. What a coding run changes outside of the approved paths is put back. Where
--    nothing else was changed, the run ended as a question of its authority, and the next run of the same plan began at the
--    same place, for ever. Two such runs return the plan now, and a plan that a coding run returns names the paths that the
--    worker wanted to change.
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

-- 2. The evidence of a failed release carries findings only when the product failed, never for the main branch or the platform. The project has to be
--    the newest one of its conversation, so that its owner can speak to it again; any other one is tried again as before.
create or replace function public.project_release_return(p_release uuid) returns boolean
language plpgsql security definer set search_path to 'public','pg_temp' as $$
declare r public.project_releases; again jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select x.* into r from public.project_releases x join public.work_projects p on p.id=x.project_id where x.id=p_release and x.state='failed'
  and p.status='completed' and p.verified_sha=x.verified_sha and p.approved_hash=x.scope_hash and public.project_usage_metered(p.id) and public.project_held(p.id) is null
  and not exists(select 1 from public.work_projects n where n.chat_id=p.chat_id and n.created_at>p.created_at) for update;
 select coalesce(e.data#>'{failureEvidence,findings}',e.data#>'{failureEvidence,failures}') into again from public.project_events e
  where e.project_id=r.project_id and e.event='project_release_retried' and e.data->>'releaseId'=r.id::text order by e.created_at desc limit 1;
 if jsonb_typeof(again) is distinct from 'array' or again='[]'::jsonb then return false; end if;
 again:=coalesce(r.failure_evidence->'findings',r.failure_evidence->'failures');
 if jsonb_typeof(again) is distinct from 'array' or again='[]'::jsonb then return false; end if;
 update public.work_projects set status='running',verified_sha=coalesce(r.integration_sha,verified_sha),baseline_sha=coalesce(r.base_sha,baseline_sha) where id=r.project_id;
 if not public.project_org_return_plan(r.project_id,'release',again) then raise exception 'The plan of the finished product could not be returned'; end if;
 return true;
end $$;
select pg_temp.patch('public.project_release_way_back(integer,integer)',
$old$  begin
   perform public.project_release_retry(r.id,'standing way back');
$old$,
$new$  begin
   if public.project_release_return(r.id) then tried:=tried||jsonb_build_array(jsonb_build_object('releaseId',r.id,'returned',true,'after',r.failure_reason)); continue; end if;
  exception when others then failed:=failed||jsonb_build_array(jsonb_build_object('releaseId',r.id,'reason',left(sqlerrm,300))); end;
  begin
   perform public.project_release_retry(r.id,'standing way back');
$new$);

-- 3. The host ends such a run in its implementation, without a check. An earlier run of the task that began with the implementation had left nothing either.
select pg_temp.patch('public.project_coding_plan_ended(uuid)',
$old$   where a.task_id=p_task and a.created_at<=ran and began.c->>'nextAction'='repair'
    and began.c#>'{verification,failedStages}'@>(shown->'failedStages') and shown->'failedStages'@>(began.c#>'{verification,failedStages}')
    and coalesce((began.c#>>'{verification,failures}')::integer,0)<=coalesce((shown->>'failures')::integer,0)) then return false; end if;
$old$,
$new$   where a.task_id=p_task and (stop->>'phase'='implementation' and a.created_at<ran and began.c->>'nextAction'='implementation'
    or a.created_at<=ran and began.c->>'nextAction'='repair'
    and began.c#>'{verification,failedStages}'@>(shown->'failedStages') and shown->'failedStages'@>(began.c#>'{verification,failedStages}')
    and coalesce((began.c#>>'{verification,failures}')::integer,0)<=coalesce((shown->>'failures')::integer,0))) then return false; end if;
$new$);
select pg_temp.patch('public.project_coding_plan_ended(uuid)',
$old$ return public.project_org_return_plan(project,'coding_run_without_progress',jsonb_build_array(left('A coding run ended with what an earlier run for the same plan had started with ('
  ||coalesce((select string_agg(x,', ' order by x) from jsonb_array_elements_text(shown->'failedStages') x),'every check passes, the review refuses')||'): '||coalesce(shown->>'summary',''),2000)));
$old$,
$new$ return public.project_org_return_plan(project,'coding_run_without_progress',jsonb_build_array(left(case when stop->>'phase'='implementation' then 'A coding run changed no file that the plan allows.'
  else 'A coding run ended with what an earlier run for the same plan had started with ('
  ||coalesce((select string_agg(x,', ' order by x) from jsonb_array_elements_text(shown->'failedStages') x),'every check passes, the review refuses')||'): '||coalesce(shown->>'summary','') end
  ||coalesce(' '||substring(stop->>'detail' from 'Changes outside of the approved paths were put back: .*'),''),2000)));
$new$);

revoke all on function public.project_result_unsettled(uuid),public.project_release_return(uuid) from public,anon,authenticated;
grant execute on function public.project_result_unsettled(uuid),public.project_release_return(uuid) to service_role;
commit;
