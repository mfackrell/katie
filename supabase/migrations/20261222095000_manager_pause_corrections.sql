begin;

-- Corrections of two rules of 20261222085000 (its sections 26 and 27), which its last review showed on a copy of the
-- release: a pause of a manager could be reported as a stop, and a project whose refused job is not offered again was
-- resumed and stopped at every pass. Nothing here changes a record.

create or replace function pg_temp.pause_replace(p_body text, p_old text, p_new text, p_name text) returns text language plpgsql as $f$
begin
 if (length(p_body)-length(replace(p_body,p_old,'')))/length(p_old)<>1 then raise exception 'Unexpected predecessor of %',p_name; end if;
 return replace(p_body,p_old,p_new);
end $f$;

-- 1. When a lead rests. A refused manager counts as the scheduler counts it when it hands the matter to the superior: in
-- development since the approval of the scope, without sessions whose evidence could not be prepared, and about the same
-- work once a package was tried. With another count one refusal after the approval was enough for a pause that nobody had
-- told the superior of. The refusals of a leader that was replaced are not those of its successor, and a decision of the
-- superior about the manager itself (its delegation, its leader, its submission) ends the pause.
-- A lead whose own assigned work fails every time was asked after each failure and assigned it again; that it could have
-- closed the phase instead does not end the pause. What reached it since does: a submission of a manager below it, and
-- every exception except the one the failed work itself raised.
create or replace function public.project_org_management_resting(p_project uuid, p_node uuid, p_previous uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 with tried(failed,latest) as (
  -- The sessions of a manager with a superior since its last decision that changed something.
  select count(*),max(s.updated_at) from public.agent_missions s join public.work_projects p on p.id=s.project_id
   join public.project_organization_nodes n on n.id=p_node and n.parent_id is not null
   where s.project_id=p_project and s.project_kind='management' and s.status in ('blocked','stopped')
    and s.project_evidence->>'organizationNodeId'=p_node::text and s.created_at>public.project_management_failures_since(p_project,p_node)
    and s.team#>>'{0,id}'=n.agent_id::text
    and not public.project_management_context_preparation_failed(s.id)
    and (p.phase<>'development' or p.approved_hash is null or s.created_at>=coalesce((select min(e.created_at) from public.project_events e
      where e.project_id=p.id and e.event='approve' and e.data->>'approval_hash'=p.approved_hash and p.approved_hash=p.approval_hash
       and e.data->>'previous_status'='awaiting_approval'),'-infinity'::timestamptz))
    and (s.project_evidence->>'previousMissionId'=p_previous::text or not exists(select 1 from public.project_work_package_attempts a
      join public.project_work_packages package on package.id=a.package_id where a.mission_id=p_previous and package.manager_id=p_node))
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
     and not (e.reason='routine' and exists(select 1 from public.project_organization_work failed
      join public.mission_assignments job on job.mission_id=failed.mission_id and job.status='failed'
      where failed.node_id=e.origin_id and failed.status='blocked'
       and e.detail=coalesce(job.detail,'Worker failed; inspect saved evidence before bounded repair'))))
    and not exists(select 1 from public.project_work_packages package where package.manager_id=p_node and package.status in ('review','rejected')))
 select public.project_usage_metered(p_project) and exists(select 1 from tried where tried.failed>=2
  and tried.latest+least(interval '30 minutes',interval '5 minutes'*power(2,least(tried.failed/2-1,8)))>now()
  and not exists(select 1 from public.project_events e where e.project_id=p_project and e.created_at>tried.latest
   and e.event in ('resume','note','context','amend','answer','approve'))
  and not exists(select 1 from public.project_organization_nodes report join public.project_organization_decisions submitted
    on submitted.id::text=report.completion_submission->>'decisionId'
   where report.project_id=p_project and report.parent_id=p_node and report.status='active' and submitted.created_at>tried.latest)
  and not exists(select 1 from public.project_organization_decisions superior join public.project_organization_nodes own
    on own.id=p_node and own.parent_id=superior.node_id
   cross join lateral jsonb_array_elements(case jsonb_typeof(superior.decision) when 'array' then superior.decision else '[]'::jsonb end) command
   where superior.project_id=p_project and superior.created_at>tried.latest and command->>'nodeId'=p_node::text))
$function$;
revoke all on function public.project_org_management_resting(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_management_resting(uuid,uuid,uuid) to service_role;

-- 2. While one lead rests, another whose last answer changed nothing is no reason to stop the project: the resting one is
-- asked again soon, and its decision is the change the other waits for.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 name constant text:='project_org_schedule_hierarchy';
 rests constant text:=$old$ if exists(select 1 from project_organization_nodes x where x.project_id=p.id and x.kind<>'worker' and x.status='active' and x.decision_needed
  and x.deadline>now() and public.project_org_management_resting(p.id,x.id,previous_mid)) then
  return jsonb_build_object('waiting',true,'detail','The responsible manager is asked again after a growing interval, because its last decisions brought no usable result.');
 end if;
$old$;
 stops constant text:=$old$ -- A manager whose last session about this work changed nothing keeps its decision flag and waits for a change.
$old$;
begin
 if position(rests in body)>0 and position(rests in body)<position(stops in body) then return; end if;
 execute pg_temp.pause_replace(pg_temp.pause_replace(body,rests,'',name),stops,rests||stops,name);
end $patch$;

-- 3. A job that was refused for a recorded figure lets its stopped project continue without another change, after the
-- interval of every other resume. Without that interval a project whose job is not offered again (its manager's sessions
-- failed twice, or a call of it is still unanswered) was resumed and stopped at every pass.
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
 name constant text:='project_standing_resume';
begin
 if position('refused_figure' in body)>0 then return; end if;
 body:=pg_temp.pause_replace(body,$old$named_changed boolean:=false;$old$,$new$named_changed boolean:=false; refused_figure boolean:=false;$new$,name);
 body:=pg_temp.pause_replace(body,$old$   named_changed:=exists(select 1 from public.mission_assignments j where j.mission_id=public.project_org_lifecycle_mission(p.id) and j.status='failed'$old$,
  $new$   refused_figure:=exists(select 1 from public.mission_assignments j where j.mission_id=public.project_org_lifecycle_mission(p.id) and j.status='failed'$new$,name);
 execute pg_temp.pause_replace(body,$old$  if kind<>'management_unchanged' and not named_changed then$old$,$new$  if kind<>'management_unchanged' and not named_changed and not refused_figure then$new$,name);
end $patch$;

commit;
