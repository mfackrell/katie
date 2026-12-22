-- The delivery upkeep owes the next step of a coding task whose run ended: it continues the task under its plan, or
-- proposes a new plan that the owner's standing authorization decides. Until that step is made the project waits for
-- it like for an owner's decision (project_waiting_on_owner). Without this wait one failed request in the minute a
-- result was read, a deployment that was still running or a planned pause was enough: the scheduler handed the
-- package to its manager and the plan could never be continued.
--
-- The wait is bounded. It ends at once when the upkeep recorded that only the manager can decide, when the step
-- failed for eight hours for another reason than a deployment, and two hours after the last sign of the upkeep: the
-- stop itself, the time of its next announced attempt, or the end of a planned pause. Then the responsible manager
-- decides as before. Only projects covered by a standing authorization wait here. Nothing is granted or decided.
-- An offer that nobody decided is a question to the owner only in a project that is not covered. In a covered project
-- such an offer is left behind whenever the run went on under its plan; it stays valid for a week, and as a reason to
-- wait it kept the project from its manager after the bounded wait had ended.
--
-- A decided plan, and its continuation, revive the task, the assignment, the mission and the project of the run that
-- ended. They revive its package as well while no manager decided about it: a package in review stayed there, and
-- every later plan was refused for good.
--
-- The window of a new decision may end before the window of the approval it follows once that approval can authorize
-- nothing more. A coding task of a covered project that cannot be prepared is decided by the manager of its package, not
-- by the recovery of parked dispatches, which ended the whole project; a project that is not covered still tells its
-- owner what is missing. A passing failure of the very first preparation, before the task exists, is repeated like every
-- other one.
begin;

create or replace function public.project_delivery_step_owed(p_project uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
 select exists(
  select 1
  from work_projects p
  join agent_missions m on m.id=p.active_mission_id and m.project_id=p.id and m.project_kind='development'
  join mission_assignments j on j.mission_id=m.id and j.role='development'
  join agent_tasks t on t.id=j.id and t.kind='development' and t.status='blocked'
  join lateral (
   select a.owner_id,a.created_at,a.revoked_at from benchmark_native_spending_approvals a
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
    then (e.data->>'nextAttemptAt')::timestamptz end) ends
   from project_events e
   where e.project_id=p.id and e.event='developer_native_dispatch_paused' and e.data->>'taskId'=t.id::text
    and e.created_at>authority.created_at) pause on true
  where p.id=p_project and p.organization_version=1 and p.phase='development'
   and public.developer_standing_authorization(authority.owner_id,p.id) is not null
   and exists(select 1 from project_work_package_attempts x join project_work_packages w on w.id=x.package_id
    where x.mission_id=m.id and w.project_id=p.id and w.status='running')
   and noted.hand_over is distinct from 'true'::jsonb
   and (failing.since is null or now()<failing.since+interval '8 hours')
   and now()<greatest(t.updated_at,noted.retried,pause.ends)+interval '2 hours'
 );
$function$;
revoke all on function public.project_delivery_step_owed(uuid) from public,anon,authenticated;
grant execute on function public.project_delivery_step_owed(uuid) to service_role;

-- Exactly one occurrence of the anchor is replaced, or the migration fails and changes nothing.
create or replace function pg_temp.delivery_step_replace(body text, anchor text, replacement text, what text) returns text language plpgsql as $replace$
begin
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected predecessor of %', what; end if;
 return replace(body,anchor,replacement);
end $replace$;

-- The project worker, its stall clock and the scheduler already honour this one wait.
do $patch$
declare body text:=pg_get_functiondef('public.project_waiting_on_owner(uuid)'::regprocedure);
begin
 if position('project_delivery_step_owed' in body)>0 then return; end if;
 body:=pg_temp.delivery_step_replace(body,
$old$ select exists(
  select 1
  from work_projects p$old$,
$new$ select public.project_delivery_step_owed(p_project) or exists(
  select 1
  from work_projects p$new$,
  'project_waiting_on_owner');
 execute pg_temp.delivery_step_replace(body,
$old$  where p.id=p_project
$old$,
$new$  where p.id=p_project
   -- An offer to a covered project is decided by the upkeep, not by its owner: only the wait above holds it.
   and not (p.organization_version=1 and public.project_standing_authorization(p.id) is not null)
$new$,
  'project_waiting_on_owner');
end $patch$;

-- The package of the coding run that a decision or a continuation revives: one in review that no manager decided yet,
-- and only for its newest attempt. A package that was accepted, rejected or sent to repair keeps that decision.
create or replace function public.project_org_revive_reviewed_package(p_mission uuid)
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $function$
 update project_work_packages w set status='running'
 from project_work_package_attempts t
 where t.mission_id=p_mission and w.id=t.package_id and w.status='review'
  and not exists(select 1 from project_work_package_attempts later where later.package_id=w.id and later.attempt>t.attempt);
$function$;
revoke all on function public.project_org_revive_reviewed_package(uuid) from public,anon,authenticated;

-- A plan for a package in review can be offered and decided; everything else about the package is unchanged.
do $patch$
declare body text:=pg_get_functiondef('public.developer_delivery_terms(jsonb,jsonb,jsonb)'::regprocedure);
begin
 if position($new$not in ('running','review') then 'work_package_not_running'$new$ in body)>0 then return; end if;
 execute pg_temp.delivery_step_replace(body,
$old$org#>>'{package,status}'<>'running' then 'work_package_not_running'$old$,
$new$org#>>'{package,status}' not in ('running','review') then 'work_package_not_running'$new$,
  'developer_delivery_terms');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_lifecycle_continue(uuid,text,jsonb)'::regprocedure);
begin
 if position('project_org_revive_reviewed_package' in body)>0 then return; end if;
 execute pg_temp.delivery_step_replace(body,
$old$ update agent_missions set status='running',updated_at=now() where id=j.mission_id and status in ('running','blocked');
$old$,
$new$ update agent_missions set status='running',updated_at=now() where id=j.mission_id and status in ('running','blocked');
 perform public.project_org_revive_reviewed_package(j.mission_id);
$new$,
  'developer_lifecycle_continue');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
begin
 if position('delivery-window-of-ended-authority' in body)>0 then return; end if;
 body:=pg_temp.delivery_step_replace(body,
$old$ update agent_missions set status='running',updated_at=now() where id=mission;
$old$,
$new$ update agent_missions set status='running',updated_at=now() where id=mission;
 perform public.project_org_revive_reviewed_package(mission);
$new$,
  'developer_lifecycle_decide');
 execute pg_temp.delivery_step_replace(body,
$old$ if deadline<=clock_timestamp() or deadline<a.deadline then raise exception 'Invalid ordinary continuation window';end if;$old$,
$new$ -- delivery-window-of-ended-authority: a window never shrinks while the former approval can still authorize work. An
 -- approval is granted once and dispatched once: after its grant, or after its dispatch ended without one, a shorter
 -- window takes nothing away. The grants of the account are stopped below.
 if deadline<=clock_timestamp() or (deadline<a.deadline and a.consumed_at is null
   and (select t.external#>>'{dispatchStop,approvalId}' from agent_tasks t where t.id=p_task) is distinct from a.id::text)
 then raise exception 'Invalid ordinary continuation window';end if;$new$,
  'developer_lifecycle_decide');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.recover_project_development_dispatch(uuid)'::regprocedure);
begin
 if position('delivery-manager-decides' in body)>0 then return; end if;
 body:=pg_temp.delivery_step_replace(body,
$old$ ELSIF coalesce(length(j.payload->>'development_input'),0)=0 OR $old$,
$new$ -- The first preparation of a package saves this input itself. While the task does not exist nothing was ever sent:
 -- an input that was not saved yet is no conflict, and the kind of the failure decides below.
 ELSIF (coalesce(length(j.payload->>'development_input'),0)=0 AND NOT (t.id IS NULL
   AND EXISTS(SELECT 1 FROM project_work_package_attempts x WHERE x.mission_id=m.id))) OR $new$,
  'recover_project_development_dispatch');
 execute pg_temp.delivery_step_replace(body,
$old$  UPDATE agent_missions SET status='blocked',detail=reason,updated_at=now() WHERE id=m.id;
$old$,
$new$  UPDATE agent_missions SET status='blocked',detail=reason,updated_at=now() WHERE id=m.id;
  -- delivery-manager-decides: a package of a running covered project has a manager, who commissions its next attempt or
  -- reports what prevents it. The project itself is not ended by one coding task that could not be sent.
  IF p.organization_version=1 AND public.project_standing_authorization(p.id) IS NOT NULL AND p.status='running' AND p.deadline>now() AND p.approved_hash IS NOT NULL
   AND p.approved_hash IS NOT DISTINCT FROM p.approval_hash AND EXISTS(SELECT 1 FROM project_work_package_attempts x
    JOIN project_work_packages w ON w.id=x.package_id JOIN project_organization_nodes n ON n.id=w.manager_id AND n.status='active'
    WHERE x.mission_id=m.id AND w.project_id=p.id AND w.scope_hash=p.approved_hash) THEN
   INSERT INTO project_events(project_id,event,data) VALUES(p.id,'development_dispatch_recovery_blocked',jsonb_build_object(
    'task',j.id,'key',recovery_key,'reason',reason,'minimumAction',action_needed,'managerDecides',true));
   RETURN false;
  END IF;
$new$,
  'recover_project_development_dispatch');
end $patch$;

commit;
