begin;

-- A plan that the independent review refuses is revised until it is approved.
--
-- A specification mission writes the plan, has it reviewed, revises it once with the findings and has the revision
-- reviewed. When this second review refused it as well, the mission ended, and with it the project: no decision of a
-- manager can change the result of an ended mission, so the Project Director ordered one analysis after the other, or the
-- project stopped for good. On 23 December both projects on the new path came to this point with their first plan.
--
-- The next mission can start from the saved plan and the findings of its reviews (lib/projects/specification-recovery.ts).
-- Only nobody ended the run of the refused mission, and a second start from the same plan was refused. For a covered
-- project of an organization (project_usage_metered) the scheduler now ends that run before it asks a manager, and the
-- project worker starts the next mission. The same way continues a plan whose mission ended in another way: a worker failed,
-- the provider was not available, or the window passed. From the third such mission in a row on it waits five minutes,
-- doubling to one hour, unless the owner said something in the meantime.
--
-- Nothing of the review changes: each version is reviewed independently, and a question that only the owner can answer
-- still goes to the owner. The ended missions, their texts, reviews and records stay as they are. A project that is not
-- covered, one of organization version 0, a provider trial and a benchmark keep every rule they have.

do $require$
begin
 if to_regprocedure('public.project_usage_metered(uuid)') is null then raise exception 'The usage rule of the covered projects is required first'; end if;
 if to_regprocedure('public.project_org_next_order(uuid)') is null then raise exception 'The rule for waiting orders is required first'; end if;
end $require$;

-- The specification mission of a covered project that ended without an approved plan, unless a question to the owner is open.
create or replace function public.project_org_refused_plan(p_project uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select m.id from public.work_projects p join public.agent_missions m on m.id=p.active_mission_id and m.project_id=p.id
  where p.id=p_project and p.phase='specification' and p.approved_hash is null and public.project_usage_metered(p.id)
   and m.project_kind='specification' and m.status='blocked'
   and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.result->'clarification'->'essential'='true'::jsonb)
$function$;

-- Ends the run of that mission; the next pass of the project starts the next version of the plan. The project worker names
-- with p_invalid a plan that passed its review but does not validate: it is corrected in the same way.
create or replace function public.project_org_revise_plan(p_project uuid, p_lease uuid, p_invalid text default null)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare p public.work_projects; ended uuid; review uuid; reason text; round integer; pause interval; note text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now()
  and status='running' and deadline>now() for update;
 if p.id is null then raise exception 'Project lease required'; end if;
 if p_invalid is null then ended:=public.project_org_refused_plan(p.id);
 elsif p.phase='specification' and p.approved_hash is null and public.project_usage_metered(p.id) then
  select m.id into ended from public.agent_missions m where m.id=p.active_mission_id and m.project_id=p.id
   and m.project_kind='specification' and m.status='completed';
 end if;
 if ended is null then return false; end if;
 select j.id into review from public.mission_assignments j where j.mission_id=ended and j.role='review' and j.status='completed'
  order by j.updated_at desc,j.id desc limit 1;
 reason:=case when p_invalid is not null then 'plan_invalid'
  when exists(select 1 from public.mission_assignments j where j.mission_id=ended and j.status<>'completed') then 'plan_interrupted'
  else 'plan_refused' end;
 select count(*)+1 into round from public.project_runs r where r.project_id=p.id and (r.outcome->>'planEndedAt')::timestamptz>
  coalesce((select max(e.created_at) from public.project_events e where e.project_id=p.id
   and e.event in ('resume','note','context','amend','answer','approve')),'-infinity'::timestamptz);
 if round>2 then pause:=least(interval '1 hour',interval '5 minutes'*power(2,least(round-3,8))::integer); end if;
 note:=case reason when 'plan_interrupted' then 'The work on the plan was interrupted. It continues from the saved state'
   when 'plan_invalid' then 'The reviewed plan does not have the required form yet. It is corrected'
   else 'The independent review found open points in the plan. The plan is revised with them' end
  ||case when pause is null then ' now' else ' after a pause of '||(extract(epoch from pause)/60)::integer||' minutes' end||'. All finished work is kept.';
 update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_strip_nulls(jsonb_build_object('superseded',true,'reason',reason,
   'round',round,'reviewId',review,'planEndedAt',now(),'nextPlanAt',clock_timestamp()+pause,'detail',left(p_invalid,600)))
  where project_id=p.id and mission_id=ended;
 insert into public.project_events(project_id,event,data) values(p.id,'plan_revision',jsonb_strip_nulls(jsonb_build_object('missionId',ended,
  'reason',reason,'round',round,'reviewId',review,'nextPlanAt',clock_timestamp()+pause,'detail',left(p_invalid,600))));
 update public.work_projects set active_mission_id=null,lease=null,lease_until=null,detail=note,updated_at=now()
  where id=p.id;
 perform public.project_publish(p.id,note);
 return true;
end $function$;

-- The plan of a covered project belongs to the project worker: it saves the approved plan, puts the question of a reviewer
-- to the owner and starts the next version. No manager can decide any of these, so none is asked first; the managers' open
-- decisions are kept and follow. What they had already ordered runs before: an order that is still waiting when the plan is
-- approved was given without that approval and would never start. 'done': this pass is over. 'worker': the project worker
-- goes on. 'order': the next order starts.
create or replace function public.project_org_plan_step(p_project uuid, p_lease uuid)
 returns text
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare p public.work_projects; plan public.agent_missions; newest public.project_runs; director uuid;
begin
 select * into p from public.work_projects where id=p_project;
 if p.phase is distinct from 'specification' or p.approved_hash is not null or not public.project_usage_metered(p.id) then return null; end if;
 if p.active_mission_id is not null then
  select * into plan from public.agent_missions m where m.id=p.active_mission_id and m.project_id=p.id and m.project_kind='specification'
   and m.status in ('completed','blocked');
  if plan.id is null then return null; end if;
  if plan.status='blocked' then return case when public.project_org_revise_plan(p.id,p_lease) then 'done' else 'worker' end; end if;
 else
  select * into newest from public.project_runs r where r.project_id=p.id order by r.ordinal desc limit 1;
  if newest.kind is distinct from 'specification' or newest.outcome->'superseded' is distinct from 'true'::jsonb then return null; end if;
  -- What the owner has added is part of the objective: the Project Director plans for it before the next version is written,
  -- because no contract of that version can be given before.
  select d.id into director from public.project_organization_nodes d where d.project_id=p.id and d.kind='project_director' and d.status='active'
   and not public.project_org_plan_ready(d.id);
  if found then
   update public.project_organization_nodes set decision_needed=true
    where id=director;
   return null;
  end if;
 end if;
 -- After a failed order the older ones and the rest of its decision wait for the next decision of their lead, and the plan does not wait with them.
 if exists(select 1 from public.project_organization_work w join public.project_organization_nodes n on n.id=w.node_id
  join public.project_organization_nodes l on l.id=n.parent_id where w.id=public.project_org_next_order(p.id)
  and not (l.status='active' and l.decision_needed and exists(select 1 from public.project_organization_work e join public.project_organization_nodes o on o.id=e.node_id
   where o.parent_id=l.id and e.created_at>=w.created_at and e.status='blocked' and e.mission_id is not null))) then return 'order'; end if;
 if (newest.outcome->>'nextPlanAt')::timestamptz>clock_timestamp() and not exists(select 1 from public.project_events e where e.project_id=p.id
   and e.event in ('resume','note','context','amend','answer','approve') and e.created_at>(newest.outcome->>'planEndedAt')::timestamptz) then
  update public.work_projects set lease=null,lease_until=null,updated_at=now()
   where id=p.id and lease=p_lease;
  return 'done';
 end if;
 return 'worker';
end $function$;

revoke all on function public.project_org_refused_plan(uuid),public.project_org_revise_plan(uuid,uuid,text),public.project_org_plan_step(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_refused_plan(uuid),public.project_org_revise_plan(uuid,uuid,text),public.project_org_plan_step(uuid,uuid) to service_role;

-- Changes one statement of a function in place. A function that does not carry the statement exactly once is left alone
-- and the migration stops, so nothing is changed that was not read.
create or replace function pg_temp.plan_replace(p_body text, p_old text, p_new text, p_name text)
 returns text
 language plpgsql
as $function$
declare found integer:=(length(p_body)-length(replace(p_body,p_old,'')))/length(p_old);
begin
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_name,found,left(p_old,120); end if;
 return replace(p_body,p_old,p_new);
end $function$;

-- The scheduler: the plan's next step comes before every new decision of a manager.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_plan_step' in body)>0 then return; end if;
 body:=pg_temp.plan_replace(body,$old$ -- Provider availability is infrastructure state, not a management decision.
$old$,$new$ -- The next step of a covered project's plan is the project worker's, not a manager's. An order that waits goes before it.
 case public.project_org_plan_step(p.id,p_lease) when 'done' then return jsonb_build_object('handled',true); when 'worker' then return null;
  when 'order' then select * into w from project_organization_work where project_id=p.id and status='queued' limit 1; else null; end case;
 -- Provider availability is infrastructure state, not a management decision.
$new$,'project_org_schedule_hierarchy');
 execute pg_temp.plan_replace(body,$old$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
$old$,$new$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
 and w.id is null
$new$,'project_org_schedule_hierarchy');
end $patch$;

-- An order that may not start any more: its contract belongs to a scope, a manager, a worker or a time that has changed, and
-- nobody can renew it. It was offered again every five minutes, and its project waited for it. For a covered project it ends
-- now; its manager is told, as before, and may give a new one.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_return_assignment(uuid,text)'::regprocedure);
begin
 if position('This order may not start any more' in body)>0 then return; end if;
 execute pg_temp.plan_replace(body,$old$ if manager is null then return false; end if;
$old$,$new$ if manager is null then return false; end if;
 -- The contract of an order cannot be renewed: the order ends, and its manager decides anew.
 if m.project_kind='organization_work' and public.project_usage_metered(m.project_id) then
  update public.agent_missions set status='blocked',detail='This order may not start any more: '||p_reason,updated_at=now()
   where id=m.id and status='running';
 end if;
$new$,'project_org_return_assignment');
end $patch$;

-- A changed objective ends the plan or research that was made for the old one. Only the active mission was ended: between two
-- steps of a plan that is its manager's session, and the plan stayed open with a step that no later phase could place.
do $patch$
declare body text:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 changed text:=$old$  update work_projects set clarifications=clarifications||E'\nUSER AMENDMENT: '||p_text$old$;
begin
 if position('made for the old objective' in body)>0 then return; end if;
 body:=pg_temp.plan_replace(body,changed,$new$  -- The plan or research that was made for the old objective ends as well when a manager's session is the active mission.
  perform control_mission(m.id,'stop') from agent_missions m where m.project_id=p.id and m.project_kind in ('research','specification')
   and m.status in ('draft','running','awaiting_approval');
$new$||changed,'control_work_project');
 -- The owner resumes a project whose plan mission was stopped, or whose time passed during the pause: the plan goes on with its next version.
 body:=pg_temp.plan_replace(body,$old$ then raise exception 'This milestone is blocked or expired. Explain the blocker before asking for a revised project scope; budgets are not reset by resume';end if;$old$,$new$ then
   if p.phase is distinct from 'specification' or p.approved_hash is not null or not public.project_usage_metered(p.id)
    or not exists(select 1 from agent_missions m where m.id=p.active_mission_id and m.project_kind='specification')
    or exists(select 1 from mission_assignments j where j.mission_id=p.active_mission_id and j.result->'clarification'->'essential'='true'::jsonb)
    then raise exception 'This milestone is blocked or expired. Explain the blocker before asking for a revised project scope; budgets are not reset by resume';end if;
   perform control_mission(m.id,'stop') from agent_missions m where m.id=p.active_mission_id and m.status in ('draft','running','awaiting_approval');
   update project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','plan_interrupted','planEndedAt',now())
    where project_id=p.id and mission_id=p.active_mission_id;
   update work_projects set active_mission_id=null
    where id=p.id;
  end if;$new$,'control_work_project');
 -- A project that pauses between two versions of its plan is running. The owner's resume is recorded, and with it the pause ends.
 execute pg_temp.plan_replace(body,$old$ elsif p_action='resume' and p.status in ('paused','blocked') and p.deadline>now() then$old$,$new$ elsif p_action='resume' and p.status='running' and public.project_usage_metered(p.id) then null;
 elsif p_action='resume' and p.status in ('paused','blocked') and p.deadline>now() then$new$,'control_work_project');
end $patch$;

-- A project that stopped here before this rule existed, or on the way to its next version, continues like after every
-- other stop that is resumed on the owner's standing authorization.
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
begin
 if position('project_org_refused_plan' in body)>0 then return; end if;
 execute pg_temp.plan_replace(body,$old$ if kind is null then return null; end if;
$old$,$new$ if public.project_org_refused_plan(p.id) is not null or kind is null and p.phase='specification' and p.approved_hash is null
  and p.active_mission_id is null and public.project_usage_metered(p.id) then kind:='plan_refused'; end if;
 if kind is null then return null; end if;
$new$,'project_standing_resume');
end $patch$;

-- The start of the next version. Where usage is only recorded, neither an earlier start from the same plan nor a figure
-- refuses it, and a plan that goes back to its writer needs no valid form. That it belongs to this project is still checked.
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('Write the next complete version of the specification' in body)>0 then return; end if;
 body:=pg_temp.plan_replace(body,$old$  if spec_checkpoint_data is not null then
$old$,$new$  if spec_checkpoint_data->>'status'='revise' and public.project_usage_metered(p.id) then
   if not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id::text=spec_checkpoint_data->>'sourceJobId'
    and m.project_id=p.id and m.project_kind='specification' and j.role in ('compose','revise')
    and coalesce(j.result->>'text',j.result->>'rejectedSpecification') is not null) then raise exception 'Saved specification checkpoint does not belong to this project lineage';end if;
  elsif spec_checkpoint_data is not null then
$new$,'finish_work_project');
 body:=pg_temp.plan_replace(body,$old$   if exists(select 1 from project_events where project_id=p.id and event='specification_recovery_dispatched' and data->>'recoveryKey'=spec_recovery_key) then$old$,
  $new$   if not public.project_usage_metered(p.id) and exists(select 1 from project_events where project_id=p.id and event='specification_recovery_dispatched' and data->>'recoveryKey'=spec_recovery_key) then$new$,'finish_work_project');
 body:=pg_temp.plan_replace(body,$old$  elsif exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and m.project_kind='specification' and (j.result->>'text' is not null$old$,
  $new$  elsif not public.project_usage_metered(p.id) and exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and m.project_kind='specification' and (j.result->>'text' is not null$new$,'finish_work_project');
 body:=pg_temp.plan_replace(body,$old$  if spec_block is null and p.token_allowance-spec_spent<spec_required+spec_future then$old$,
  $new$  if spec_block is null and p.token_allowance-spec_spent<spec_required+spec_future and not public.project_usage_metered(p.id) then$new$,'finish_work_project');
 body:=pg_temp.plan_replace(body,$old$  if spec_block is null and (select count(*) from project_runs where project_id=p.id)+spec_milestones+2>p.max_missions then$old$,
  $new$  if spec_block is null and (select count(*) from project_runs where project_id=p.id)+spec_milestones+2>p.max_missions and not public.project_usage_metered(p.id) then$new$,'finish_work_project');
 execute pg_temp.plan_replace(body,$old$'Produce the assigned specification. Reuse the saved checkpoint verbatim when present; preserve the original requirements.'$old$,
  $new$case when spec_checkpoint_data->>'status'='revise' and public.project_usage_metered(p.id) then 'Write the next complete version of the specification. Start from the previous version, resolve every finding of its reviews and preserve the original requirements.'
     else 'Produce the assigned specification. Reuse the saved checkpoint verbatim when present; preserve the original requirements.' end$new$,'finish_work_project');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('if seq>p.max_missions and not public.project_usage_metered(p.id) then' in body)>0 then return; end if;
 body:=pg_temp.plan_replace(body,$old$if seq>p.max_missions then$old$,$new$if seq>p.max_missions and not public.project_usage_metered(p.id) then$new$,'finish_work_project_lifecycle');
 -- The reason for the next version stays readable while it is written, not only until it starts.
 execute pg_temp.plan_replace(body,$old$detail='Working on '||kind||' milestone.'$old$,
  $new$detail=case when kind='specification' and p_data#>>'{evidence,savedSpecificationCheckpoint,status}'='revise'
    then 'The next version of the plan is being written with everything its reviews found. All finished work is kept.' else 'Working on '||kind||' milestone.' end$new$,'finish_work_project_lifecycle');
end $patch$;

notify pgrst, 'reload schema';
commit;
