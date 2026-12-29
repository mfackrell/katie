-- A task whose run the provider refused for want of credit is paused by the upkeep, which looks at the account every
-- fifteen minutes and records each look (developer_native_dispatch_paused, reason provider_credit). While it does, the
-- step stays the upkeep's however long the account stays empty: no manager can decide anything about it. The function is
-- the one that applied before, with `pause.unpaid` added.
create or replace function public.project_delivery_step_owed(p_project uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $function$
 select exists(
  select 1
  from work_projects p
  join agent_missions m on m.id=p.active_mission_id and m.project_id=p.id and m.project_kind='development'
  join mission_assignments j on j.mission_id=m.id and j.role='development'
  join agent_tasks t on t.id=j.id and t.kind='development' and t.status='blocked'
  join lateral (
   select a.owner_id,a.revoked_at,greatest(a.created_at,(select max(e.created_at) from project_events e
     where e.project_id=p.id and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=a.id::text)) created_at
    from benchmark_native_spending_approvals a
   where a.task_id=t.id and a.trial_id is null and a.developer_authority is not null
   order by a.created_at desc,a.id desc limit 1) authority on authority.revoked_at is null
  -- What the upkeep recorded since the newest approval: each entry names the delay after which it tries again.
  left join lateral (
   select max(e.created_at) filter (where e.data->>'reason' in ('release_unqualified','standing_release_unqualified')) released,
    max(e.created_at+make_interval(secs=>case when jsonb_typeof(e.data->'retryAfterSeconds')='number'
     then least(greatest((e.data->>'retryAfterSeconds')::numeric,0),86400)::integer else 0 end)) retried,
    (array_agg(e.data->'handOver' order by e.created_at desc,e.id desc))[1] hand_over
   from project_events e
   where e.project_id=p.id and e.event='lifecycle_proposal_impediment' and e.data->>'taskId'=t.id::text
    and e.created_at>authority.created_at) noted on true
  left join lateral (
   select min(e.created_at) since from project_events e
   where e.project_id=p.id and e.event='lifecycle_proposal_impediment' and e.data->>'taskId'=t.id::text
    and e.created_at>greatest(authority.created_at,noted.released)) failing on true
  left join lateral (
   select max(case when e.data->>'nextAttemptAt'~'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$'
    then (e.data->>'nextAttemptAt')::timestamptz end) ends,
    max(e.created_at) filter (where e.data->>'reason'='provider_credit') unpaid
   from project_events e
   where e.project_id=p.id and e.event='developer_native_dispatch_paused' and e.data->>'taskId'=t.id::text
    and e.created_at>authority.created_at) pause on true
  where p.id=p_project and p.organization_version=1 and p.phase='development'
   and public.developer_standing_authorization(authority.owner_id,p.id) is not null
   and exists(select 1 from project_work_package_attempts x join project_work_packages w on w.id=x.package_id
    where x.mission_id=m.id and w.project_id=p.id and w.status='running')
   and (pause.unpaid>now()-interval '2 hours'
    or (noted.hand_over is distinct from 'true'::jsonb or public.developer_task_without_record(t.id))
    and (failing.since is null or now()<failing.since+interval '8 hours')
    and now()<greatest(t.updated_at,noted.retried,pause.ends)+interval '2 hours')
 );
$function$;
revoke all on function public.project_delivery_step_owed(uuid) from public,anon,authenticated;
