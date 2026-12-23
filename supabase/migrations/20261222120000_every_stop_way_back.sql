begin;

-- Every stop of a covered project has a way back.
--
-- A stopped project of a covered owner went on only when its stop had a name in a list, and then with exactly what had
-- failed before. A stop without a name was the end, and so was a finding that the coder could not settle: the approved
-- plan was never asked again.
--
-- Now one place, the minute pass, decides for every stop alike:
--  * a person's no, or a newer finished version, holds the project until its owner says "resume";
--  * otherwise it runs again after a pause that grows with every round since the last step forward;
--  * before it runs again, what would only repeat itself is changed. Research or an assessment without a result starts
--    anew with the reason, deployed checks that could not be carried out are carried out again, and a plan that its own
--    work has refuted goes back to its writer with the findings. The next version is written, reviewed and approved in
--    the ordinary way (20261222100260), and its work starts with a package of its own.
--
-- Nothing here accepts a result: scope, review, checks, coverage and the record of every call keep their rules. Projects
-- that are not covered (project_usage_metered) keep every answer they had.

do $require$
begin
 if to_regclass('public.developer_granted_runs') is null or to_regprocedure('public.project_org_plan_step(uuid,uuid)') is null
  or to_regprocedure('public.project_org_staff(uuid)') is null or to_regprocedure('public.project_delivery_step_owed(uuid)') is null then
  raise exception 'The rules for a refused plan, for a run without a record and for the opening of a project are required first'; end if;
end $require$;

-- Changes one statement of a function in place. A function that carries the new statement already is left alone, and one
-- that does not carry the old statement exactly once stops the migration, so nothing is changed that was not read.
create or replace function pg_temp.patch(p_function regprocedure, p_old text, p_new text) returns text language plpgsql as $$
declare body text:=pg_get_functiondef(p_function); found integer:=(length(body)-length(replace(body,p_old,'')))/length(p_old);
begin
 if position(p_new in body)>0 then return 'already'; end if;
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_function,found,left(p_old,120); end if;
 execute replace(body,p_old,p_new); return 'patched';
end $$;

-- 1. A package belongs to the plan it was commissioned for. The next version of a plan starts with its own package, its
-- own attempts and its own coding count; the packages of the earlier version stay as history.
alter table public.project_work_packages drop constraint if exists project_work_packages_project_id_milestone_index_key;
do $key$ begin
 if not exists(select 1 from pg_constraint where conrelid='public.project_work_packages'::regclass and conname='project_work_packages_plan_milestone_key') then
  alter table public.project_work_packages add constraint project_work_packages_plan_milestone_key unique(project_id,scope_hash,milestone_index);
 end if;
end $key$;
select pg_temp.patch('public.project_org_decide_hierarchy(uuid,uuid,jsonb)',
$old$ and not exists(select 1 from project_work_packages w where w.project_id=p.id and w.milestone_index=p.milestone_index)
$old$,
$new$ and not exists(select 1 from project_work_packages w where w.project_id=p.id and w.scope_hash=p.approved_hash and w.milestone_index=p.milestone_index)
$new$);
select pg_temp.patch('public.project_org_schedule_before_director_recovery(uuid,uuid)',
$old$where project_id=p.id and milestone_index=p.milestone_index and status='queued')$old$,
$new$where project_id=p.id and scope_hash=p.approved_hash and milestone_index=p.milestone_index and status='queued')$new$);
select pg_temp.patch('public.project_org_direct_package_evidence(uuid)',
$old$(SELECT count(*) FROM project_work_packages WHERE project_id=p.id)<>1$old$,
$new$(SELECT count(*) FROM project_work_packages WHERE project_id=p.id AND scope_hash=p.approved_hash)<>1$new$);
select pg_temp.patch('public.project_org_direct_package_evidence(uuid)',
$old$SELECT * INTO w FROM project_work_packages WHERE project_id=p.id;
$old$,
$new$SELECT * INTO w FROM project_work_packages WHERE project_id=p.id AND scope_hash=p.approved_hash;
$new$);
select pg_temp.patch('public.project_org_decide_before_director_recovery(uuid,uuid,jsonb)',
$old$select 1 from project_work_packages w where (w.manager_id in(select id from tree) or w.worker_id in(select id from tree)) and w.status<>'accepted')$old$,
$new$select 1 from project_work_packages w join work_projects wp on wp.id=w.project_id and wp.approved_hash=w.scope_hash where (w.manager_id in(select id from tree) or w.worker_id in(select id from tree)) and w.status<>'accepted')$new$);
select pg_temp.patch('public.project_org_management_resting(uuid,uuid,uuid)',
$old$where package.manager_id=p_node and package.status in ('review','rejected')$old$,
$new$join public.work_projects of_plan on of_plan.id=package.project_id and of_plan.approved_hash=package.scope_hash where package.manager_id=p_node and package.status in ('review','rejected')$new$);

-- 2. A coding run on GitHub works until its end is recorded, at most for twice the longest time of a run that its own approval states:
--    the coding job, and after it the job that verifies the finished commit once more. No model works in the second one, so nothing else shows it.
create or replace function public.project_coding_run_at_work(p_project uuid) returns boolean
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select exists(select 1 from public.agent_missions m join public.mission_assignments j on j.mission_id=m.id join public.agent_tasks t on t.id=j.id and t.kind='development'
  where m.project_id=p_project and (t.status in ('submitted','running') or t.status='dispatching' and t.external ? 'attempted')
   and exists(select 1 from public.benchmark_native_spending_approvals a left join public.benchmark_execution_grants g on g.developer_approval_id=a.id
    where a.task_id=t.id and a.revoked_at is null and clock_timestamp()<least(a.deadline,coalesce(greatest(a.created_at,g.created_at)
     +make_interval(secs=>2*(a.developer_authority#>>'{delivery,native,run,timeoutSeconds}')::double precision),a.deadline))))
$$;
-- Waiting for such a run is no standstill: a verification alone takes as long as the whole test suite, and no artifact changes meanwhile.
select pg_temp.patch('public.finish_work_project(uuid,uuid,text,jsonb)',
$old$ if action='wait' and (public.project_waiting_on_owner(p.id)
$old$,
$new$ if action='wait' and (public.project_waiting_on_owner(p.id) or public.project_usage_metered(p.id) and public.project_coding_run_at_work(p.id)
$new$);

-- 3. The approved plan goes back to its writer with what the work under it has shown. The next version is made, reviewed and approved as every version is.
create or replace function public.project_org_return_plan(p_project uuid, p_reason text, p_findings jsonb default '[]'::jsonb) returns boolean
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; ended uuid; points jsonb; note text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project and status in ('running','blocked') and deadline>now() for update;
 if p.id is null or p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or p.phase not in ('development','delivery','browser_check','assessment')
  or not public.project_usage_metered(p.id) or public.project_coding_run_at_work(p.id) then return false; end if;
 select r.mission_id into ended from public.project_runs r where r.project_id=p.id and r.kind='specification' order by r.ordinal desc limit 1;
 if ended is null then return false; end if;
 -- Every finding about the work of this plan, the newest first and each once. Without one, the text of the stop.
 select jsonb_agg(point order by newest desc) into points from (select left(f.point,2000) point,max(f.at) newest from (
   select value point,now() at from jsonb_array_elements_text(p_findings)
   union all select x.value,e.created_at from public.project_events e cross join lateral jsonb_array_elements_text(case jsonb_typeof(e.data->'findings') when 'array' then e.data->'findings' else '[]'::jsonb end) x
    where e.project_id=p.id and (e.event='retry' and e.data->>'scopeHash'=p.approved_hash or e.event='package_repair_unavailable'
     and exists(select 1 from public.project_work_packages w where w.id::text=e.data->>'packageId' and w.scope_hash=p.approved_hash))
   union all select x.value,w.created_at from public.project_work_packages w cross join lateral jsonb_array_elements_text(case jsonb_typeof(w.findings) when 'array' then w.findings else '[]'::jsonb end) x
    where w.project_id=p.id and w.scope_hash=p.approved_hash) f where btrim(f.point)<>'' group by left(f.point,2000) order by 2 desc limit 20) q;
 points:=coalesce(points,jsonb_build_array(left(p.detail,2000)));
 if exists(select 1 from public.agent_missions where id=p.active_mission_id and status in ('draft','running','awaiting_approval')) then perform public.control_mission(p.active_mission_id,'stop'); end if;
 -- What of these missions still waited is over, as in a replaced plan: no manager could be asked in the plan phase while it is open.
 update public.mission_assignments j set status='stopped',lease=null,lease_until=null,updated_at=now() from public.agent_missions x
  where x.id=j.mission_id and x.project_id=p.id and x.project_kind in ('development','assessment') and j.status in ('queued','awaiting_approval');
 update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','plan_returned')
  where project_id=p.id and kind in ('development','assessment') and not coalesce(outcome,'{}'::jsonb) ? 'head';
 -- What was verified under the plan stays the base of the next version; without it, nothing of the work is in the repository.
 update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','plan_returned','stop',p_reason,'planEndedAt',now(),'verifiedSha',p.verified_sha,'findings',points)
  where project_id=p.id and mission_id=ended;
 insert into public.project_events(project_id,event,data) values(p.id,'plan_revision',jsonb_build_object('missionId',ended,'reason','plan_returned','stop',p_reason,
  'phase',p.phase,'cycles',p.cycles,'scopeHash',p.approved_hash,'verifiedSha',p.verified_sha,'findings',points));
 note:='Building and checking the product has shown points that the plan does not settle yet. The plan is revised with them, and then the work goes on. Everything that is finished is kept.';
 update public.work_projects set status='running',phase='specification',spec=null,approved_hash=null,approval_hash=null,milestone_index=0,cycles=0,active_mission_id=null,failures=0,
  lease=null,lease_until=null,progress_signature=null,progress_since=null,impediment=null,detail=note,updated_at=now() where id=p.id;
 perform public.project_publish(p.id,note);
 return true;
end $function$;

-- 4. Why the server does not go on with a covered project by itself: a newer finished version exists, or a person said no and nobody said "resume" since.
--    A newer version is one that was made from this project. For a finished project it is also one of the same repository that shares an approved path:
--    a release sets these paths to its own content.
--    A no is the stop of the current work, the refusal of its coding run, a cancelled release, its closed pull request, or "stop" to a finished project.
--    A coding run that was under way ends first.
create or replace function public.project_held(p_project uuid) returns text
language sql stable security definer set search_path to 'public','pg_temp' as $$
 with recursive made(id) as (select e.project_id from public.project_events e where e.event='project_change_requested' and e.data->>'sourceProjectId'=p_project::text
  union select e.project_id from made join public.project_events e on e.event='project_change_requested' and e.data->>'sourceProjectId'=made.id::text)
 select case
  when exists(select 1 from public.work_projects n where n.created_at>p.created_at
    and (n.status='completed' or exists(select 1 from public.project_releases x where x.project_id=n.id and x.merge_sha is not null))
    and (n.id in (select id from made) or p.status='completed' and n.repository_id=p.repository_id and exists(
     select 1 from jsonb_array_elements_text(case jsonb_typeof(n.spec->'allowedPaths') when 'array' then n.spec->'allowedPaths' else '[]'::jsonb end) a(path)
     cross join jsonb_array_elements_text(case jsonb_typeof(p.spec->'allowedPaths') when 'array' then p.spec->'allowedPaths' else '[]'::jsonb end) b(path)
     where a.path=b.path or right(a.path,1)='/' and starts_with(b.path,a.path) or right(b.path,1)='/' and starts_with(a.path,b.path)))) then 'superseded'
  when greatest(
    (select m.updated_at from public.agent_missions m where m.id=p.active_mission_id and m.status='stopped'),
    (select max(last.created_at) from public.mission_assignments j cross join lateral (select d.decision,d.created_at from public.benchmark_lifecycle_proposals o
       join public.benchmark_lifecycle_decisions d on d.proposal_id=o.id where o.task_id=j.id order by d.created_at desc limit 1) last
      where j.mission_id=p.active_mission_id and j.role='development' and last.decision='rejected'),
    (select max(r.failed_at) from public.project_releases r where r.project_id=p.id and r.state='failed' and r.failure_reason in ('cancelled_by_operator','pull_request_not_open')),
    (select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event in ('stop','pause') and e.data->>'previous_status'='completed'))
   >=coalesce((select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event='resume'),'-infinity'::timestamptz) then 'held_by_owner'
  when exists(select 1 from public.agent_missions m where m.id=p.active_mission_id and m.status='stopped') and public.project_coding_run_at_work(p.id) then 'held_by_owner' end
 from public.work_projects p where p.id=p_project and public.project_usage_metered(p.id)
$$;

-- 5. What a stopped project of a covered owner needs before it runs again.
create or replace function public.project_standing_prepare(p_project uuid, p_kind text, p_rounds integer) returns text
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions; question text; why text; returned boolean:=false;
begin
 select * into p from public.work_projects where id=p_project for update;
 select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;
 if p.approved_hash is not null then
  select nullif(btrim(j.result#>>'{clarification,question}'),'') into question from public.mission_assignments j
   where j.mission_id=m.id and m.status='blocked' and j.result#>'{clarification,essential}'='true'::jsonb limit 1;
  why:=case when question is not null then 'question'
   when p_kind in ('repair_identical_findings','repair_unavailable') and p.detail not like '%package usage is not yet settled%' then p_kind
   when exists(select 1 from public.project_work_packages w cross join lateral (select public.project_org_package_repair_availability(w.id) r) a
     where w.project_id=p.id and w.scope_hash=p.approved_hash and w.status='rejected' and a.r->'available'='false'::jsonb
      and a.r->>'limit'<>'package usage is not yet settled') then 'repair_unavailable'
   when p_kind='start_capacity' and exists(select 1 from public.project_events e where e.project_id=p.id and e.event='standing_project_hold' and e.data->>'kind'=p_kind
     and e.created_at>(select max(a.created_at) from public.project_events a where a.project_id=p.id and a.event in ('approve','child','retry'))) then 'start_capacity'
   -- As many rounds as the plan has coding cycles, without a step forward: in development, without a Preview, or while a refused package waits
   -- for its repair. An outage at the deployed check or in the assessment refutes no plan.
   when p_rounds>=p.max_cycles and (p.phase='development' or p_kind='no_progress' and coalesce(m.status,'none')<>'running'
     or exists(select 1 from public.project_work_packages w where w.project_id=p.id and w.scope_hash=p.approved_hash and w.status='rejected')) then 'no_way_forward' end;
  returned:=why is not null and public.project_org_return_plan(p.id,why,case when question is not null then jsonb_build_array(question) when why<>'no_way_forward' then '[]'::jsonb
   when p.phase<>'development' and p_kind='no_progress' then jsonb_build_array('No usable Preview of the finished version came. Only a changed version gets a new one, and its production build has to pass.')
   -- Why the last answer of its manager was refused.
   else coalesce((select jsonb_build_array(e.data->>'missionDetail') from public.project_events e where e.project_id=p.id and e.event='standing_management_retry' and e.data->>'missionDetail'<>''
    and e.created_at>(select max(a.created_at) from public.project_events a where a.project_id=p.id and a.event='approve') order by e.created_at desc limit 1),'[]'::jsonb) end);
 end if;
 -- The mission that a person stopped is over for its manager too, once they have said "resume".
 if m.status='stopped' and not returned then update public.agent_missions set status='blocked' where id=m.id returning * into m; end if;
 -- A coding task of a mission that is over keeps its developer busy only as long as its run can still be at work.
 if not public.project_coding_run_at_work(p.id) then
  update public.agent_tasks t set status='blocked',updated_at=now() from public.mission_assignments j join public.agent_missions x on x.id=j.mission_id
   where t.id=j.id and t.kind='development' and x.project_id=p.id and x.status not in ('running','awaiting_approval') and t.status in ('pending','running','dispatching','submitted');
 end if;
 if returned then return 'plan'; end if;
 -- Research or an assessment that ended without a result makes room for a new one, which gets the reason. A refused product is no such case.
 if m.status='blocked' and m.project_kind=p.phase and (p.phase='research' or p.phase='assessment' and public.project_org_independent_failure(p.id,'assessment_review') is null) then
  update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','mission_replaced','detail',left(p.detail,2000)) where project_id=p.id and mission_id=m.id;
  update public.mission_assignments set status='stopped',lease=null,lease_until=null,updated_at=now() where mission_id=m.id and status in ('queued','awaiting_approval');
  update public.work_projects set active_mission_id=null where id=p.id;
  return 'mission';
 end if;
 -- Deployed checks that could not be carried out are stored as unavailable for good: they are carried out again, with their time from now on.
 -- A finished check stays with its result, also a failed one.
 if p.phase in ('browser_check','assessment') then
  delete from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose in ('browser_check','assessment_visual') and u.status<>'complete';
  update public.deployed_acceptance_units u set first_attempt_at=now() where u.project_id=p.id and u.purpose in ('browser_check','assessment_visual');
 end if;
 return null;
end $function$;
-- What an assessment has found is told from an assessment without a result also while the project is stopped.
select pg_temp.patch('public.project_org_independent_failure(uuid,text)',
$old$ or p.status<>'running' or $old$,
$new$ or not (p.status='running' or p.status='blocked' and public.project_usage_metered(p.id)) or $new$);

-- 6. The minute pass itself.
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$ uuid_text constant text:=$old$,
$new$ metered boolean; prepared text;
 uuid_text constant text:=$new$);
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$ if kind is null then return null; end if;
$old$,
$new$ metered:=public.project_usage_metered(p.id);
 if public.project_held(p.id) is not null then return jsonb_build_object('waiting',true,'kind',public.project_held(p.id)); end if;
 if metered then kind:=coalesce(kind,'stopped'); end if;
 if kind is null then return null; end if;
$new$);
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$ if public.project_org_named_stop_kind(p.detail)=kind then
$old$,
$new$ if metered then
  -- Every round since the last step forward counts, whatever its stop was called: a new start alone is no step forward.
  -- The pause runs from the later of the stop and the last round, because not every stop leaves the event of a stop.
  select count(*),greatest(stopped,max(e.created_at)) into rounds,stopped from public.project_events e where e.project_id=p.id and e.event in ('standing_project_retry','standing_management_retry')
   and e.created_at>(select coalesce(max(s.created_at),'-infinity'::timestamptz) from public.project_events s where s.project_id=p.id
    and (s.event in ('spec','approve','advance','preview','browser','retry','complete','resume') or s.event='plan_revision' and s.data->>'reason'='plan_returned'));
 end if;
 if public.project_org_named_stop_kind(p.detail)=kind then
$new$);
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$  if kind not in ('management_unchanged','start_capacity') and not named_changed and not refused_figure then
$old$,
$new$  if not metered and kind not in ('management_unchanged','start_capacity') and not named_changed and not refused_figure then
$new$);
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$
 if kind='usage_over_reservation' then
  select coalesce(sum(call.organization_exposure_microusd),0)$old$,
$new$
 if metered then
  prepared:=public.project_standing_prepare(p.id,kind,rounds);
  if prepared='plan' then return jsonb_build_object('resumed',true,'projectId',p.id,'kind',kind,'prepared',prepared,'round',rounds+1,'standingAuthorizationId',standing); end if;
  if prepared is not null then select * into p from public.work_projects where id=p_project; select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id; end if;
 end if;

 if kind='usage_over_reservation' then
  select coalesce(sum(call.organization_exposure_microusd),0)$new$);
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$ -- A stop is not execution inactivity: the progress watchdog starts again.
$old$,
$new$ if metered then note:='The work on this project continues. Everything that is finished is kept.'; end if;
 -- A stop is not execution inactivity: the progress watchdog starts again.
$new$);
-- One project that raises does not stop the pass for the others.
select pg_temp.patch('public.project_standing_resume_due()',
$old$settled jsonb:='[]'::jsonb;
$old$,
$new$settled jsonb:='[]'::jsonb; failed jsonb:='[]'::jsonb;
$new$);
select pg_temp.patch('public.project_standing_resume_due()',
$old$  result:=public.project_settle_unknown_calls(candidate);
  settled:=settled||coalesce(result->'settled','[]'::jsonb);
$old$,
$new$  begin
   result:=public.project_settle_unknown_calls(candidate);
   settled:=settled||coalesce(result->'settled','[]'::jsonb);
  exception when others then failed:=failed||jsonb_build_array(jsonb_build_object('projectId',candidate,'reason',left(sqlerrm,300))); end;
$new$);
select pg_temp.patch('public.project_standing_resume_due()',
$old$  result:=public.project_standing_resume(candidate,null);
$old$,
$new$  begin result:=public.project_standing_resume(candidate,null);
  exception when others then result:=null; failed:=failed||jsonb_build_array(jsonb_build_object('projectId',candidate,'reason',left(sqlerrm,300))); end;
$new$);
select pg_temp.patch('public.project_standing_resume_due()',
$old$ return jsonb_build_object('resumed',resumed,'attest',attest,'settled',settled);
$old$,
$new$ return jsonb_build_object('resumed',resumed,'attest',attest,'settled',settled,'failed',failed);
$new$);

-- 7. A coding run that ended with what a run of the same task had started with gets no further run: the plan of the project settles it.
create or replace function public.project_coding_plan_ended(p_task uuid) returns boolean
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare project uuid; stop jsonb; shown jsonb; ran timestamptz;
begin
 -- The saved receipt names the kind of a stop in "stop" and everything about it in "stopDetail".
 select m.project_id,coalesce(t.external#>'{receipt,stopDetail}',t.external#>'{receipt,stop}'),
   (select max(a.created_at) from public.developer_granted_runs r join public.benchmark_native_spending_approvals a on a.id=r.approval_id
     where r.task_id=t.id and r.run_id=t.external#>>'{receipt,run_id}') into project,stop,ran
  from public.agent_tasks t join public.mission_assignments j on j.id=t.id join public.agent_missions m on m.id=j.mission_id
  join public.work_projects p on p.id=m.project_id and p.active_mission_id=m.id and p.phase='development'
  where t.id=p_task and t.status='blocked' and t.kind='development';
 shown:=stop->'verification';
 -- It ended with a repair still to be made: a repair brought nothing, or no repair was left. Every approval states where its run
 -- starts. Only the run of this receipt and the ones before it count: a later one has not shown anything yet. No failed check at
 -- both ends means that every check passes and the review refuses.
 if not coalesce(stop->>'kind'='no_progress' or stop->>'kind'='plan_exhausted' and stop->>'phase'='repair',false) or public.project_held(project) is not null
  or not exists(select 1 from public.benchmark_native_spending_approvals a cross join lateral (select a.developer_authority#>'{delivery,basis,checkpoint}' c) began
   where a.task_id=p_task and a.created_at<=ran and began.c->>'nextAction'='repair'
    and began.c#>'{verification,failedStages}'@>(shown->'failedStages') and shown->'failedStages'@>(began.c#>'{verification,failedStages}')
    and coalesce((began.c#>>'{verification,failures}')::integer,0)<=coalesce((shown->>'failures')::integer,0)) then return false; end if;
 return public.project_org_return_plan(project,'coding_run_without_progress',jsonb_build_array(left('A coding run ended with what an earlier run for the same plan had started with ('
  ||coalesce((select string_agg(x,', ' order by x) from jsonb_array_elements_text(shown->'failedStages') x),'every check passes, the review refuses')||'): '||coalesce(shown->>'summary',''),2000)));
end $function$;

-- 8. What else stood in the way.
-- The owner's "resume" always starts a blocked or paused project again. In the plan phase their words belong to the next version of the plan, as before.
select pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',
$old$ if p_action='status' then return to_jsonb(p);end if;
$old$,
$new$ if p_action='status' then return to_jsonb(p);end if;
 if p_action='resume' and p.status in ('blocked','paused') and p.phase<>'specification' and p_hash is null and p.deadline>now() and public.project_usage_metered(p.id) then
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object('text',p_text,'previous_status',p.status));
  update work_projects set status='running',failures=0,lease=null,lease_until=null,progress_signature=null,progress_since=null,
   detail='The work on this project continues. Everything that is finished is kept.',updated_at=now() where id=p.id returning * into p;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
$new$);
-- The finding of a deployed check names the step that failed: the next run and the plan read it, and a later step is another finding.
select pg_temp.patch('public.project_org_independent_failure(uuid,text)',
$old$coalesce(u.result->'check'->>'detail','Failed acceptance check')$old$,
$new$case when public.project_usage_metered(p.id) then coalesce('step '||(u.result#>>'{record,failure,step}')||' '||(u.result#>>'{record,failure,action}')||' "'||left(u.result#>>'{record,failure,selector}',200)||'"'||coalesce(', expected "'||left(s.v->'steps'->((u.result#>>'{record,failure,step}')::integer-1)->>'value',300)||'"','')||': ','') else '' end||coalesce(u.result->'check'->>'detail','Failed acceptance check')$new$);
-- A covered project never waits for the recovery of an old build: the upkeep of its coding task continues it.
select pg_temp.patch('public.project_org_retained_native_build_wait(uuid)',
$old$ AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
$old$,
$new$ AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash AND NOT public.project_usage_metered(p.id)
$new$);
-- After the coding is done, the window of its approval no longer ends the review and the assessment of the same plan. A coding run still needs its own approval and grant.
select pg_temp.patch('public.developer_current_mission_authority(uuid)',
$old$ select to_jsonb(a) from benchmark_mission_bindings b
$old$,
$new$ select to_jsonb(a)||case when a.deadline>now() then '{}'::jsonb else jsonb_build_object('deadline',p.deadline) end from benchmark_mission_bindings b
$new$);
select pg_temp.patch('public.developer_current_mission_authority(uuid)',
$old$ and a.deadline>now() and p.deadline>now()$old$,
$new$ and (a.deadline>now() or public.project_usage_metered(p.id) and (m.project_kind='assessment' or exists(select 1 from mission_assignments coded where coded.mission_id=m.id and coded.role='development' and coded.status='completed'))) and p.deadline>now()$new$);
-- A step of a project works for up to four minutes, a protection handshake and a browser run among them. After two, a second pass
-- took the same project and the first result was lost. What holds a step longer than five is a request without an answer: then the next pass helps.
select pg_temp.patch('public.claim_work_project()',
$old$lease_until=now()+interval '2 minutes',updated_at=now() where id=p.id returning * into p;$old$,
$new$lease_until=now()+case when public.project_usage_metered(p.id) then interval '5 minutes' else interval '2 minutes' end,updated_at=now() where id=p.id returning * into p;$new$);
-- What the owner of a covered project reads about a stop: the server goes on by itself, or their own word holds the work. Nothing is asked of them;
-- the recorded reason stays in the impediment of the project.
select pg_temp.patch('public.finish_work_project(uuid,uuid,text,jsonb)',
$old$ if p.status in ('blocked','failed') and p.impediment is not null then
$old$,
$new$ if p.status='blocked' and public.project_usage_metered(p.id) then
  perform project_publish(p.id,case public.project_held(p.id) when 'superseded' then 'A newer finished version of this project exists. This one stays as it is.'
   when 'held_by_owner' then 'The work on this project is stopped. Everything that is finished is kept. Say "resume" to go on.'
   else 'The last step came to no usable result. The work goes on by itself after a short pause. Everything that is finished is kept.' end);
 elsif p.status in ('blocked','failed') and p.impediment is not null then
$new$);

revoke all on function public.project_coding_run_at_work(uuid),public.project_org_return_plan(uuid,text,jsonb),public.project_held(uuid),
 public.project_standing_prepare(uuid,text,integer),public.project_coding_plan_ended(uuid) from public,anon,authenticated;
grant execute on function public.project_coding_run_at_work(uuid),public.project_org_return_plan(uuid,text,jsonb),public.project_held(uuid),
 public.project_standing_prepare(uuid,text,integer),public.project_coding_plan_ended(uuid) to service_role;
commit;
