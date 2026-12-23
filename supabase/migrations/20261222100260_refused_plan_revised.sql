begin;

-- A plan that the independent review refuses is revised until it is approved.
--
-- A specification mission writes the plan, has it reviewed, revises it once with the findings and has the revision
-- reviewed. When this second review also refused it, the mission ended, and with it the project: its Project Director was
-- asked, but no decision of a manager can change the result of an ended mission, so the project stopped for good or its
-- Director ordered one analysis after the other. On 23 December both projects on the new path came to this point with
-- their first plan. Research that was refused twice has had its way on since 20261019184722 (recover_project_research).
--
-- The way on for a plan existed as well: a new specification mission starts from the saved plan and its findings
-- (lib/projects/specification-recovery.ts), writes nothing anew and is reviewed independently like the first one. Only
-- nobody ended the run of the refused mission. The scheduler of a covered project (project_usage_metered) now does it
-- before it asks a manager, and a project that already stopped at this point is resumed by its standing authorization.
--
-- The refused mission, its texts, its reviews and all records stay as they are. The next review decides as strictly as the
-- last one.

do $require$
begin
 if to_regprocedure('public.project_usage_metered(uuid)') is null then raise exception 'The usage rule of the covered projects is required first'; end if;
end $require$;

-- The specification mission of a covered project whose revised plan was refused as well, while nobody works on it and no
-- question to the owner is open.
create or replace function public.project_org_refused_plan(p_project uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select m.id from public.work_projects p join public.agent_missions m on m.id=p.active_mission_id and m.project_id=p.id
  where p.id=p_project and p.phase='specification' and p.approved_hash is null and public.project_usage_metered(p.id)
   and m.project_kind='specification' and m.status='blocked'
   and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.status<>'completed')
   and exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.job_key='revision' and length(j.result->>'text')>0)
   and exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.job_key='review_again' and j.result->>'verdict' in ('changes_requested','blocked'))
   and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.result->'clarification'->>'essential'='true')
$function$;
revoke all on function public.project_org_refused_plan(uuid) from public,anon,authenticated;
grant execute on function public.project_org_refused_plan(uuid) to service_role;

-- Ends the run of that mission with its findings. The next pass of the project starts the mission that revises the plan.
-- The Project Director was asked about the refused mission only, so it is not asked about it any more; an exception that
-- waits for it still is.
create or replace function public.project_org_revise_refused_plan(p_project uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare refused uuid:=public.project_org_refused_plan(p_project); review public.mission_assignments;
 note constant text:='The independent review found open points in the plan. The plan is being revised with them. All finished work is kept.';
begin
 if refused is null then return false; end if;
 select j.* into review from public.mission_assignments j where j.mission_id=refused and j.job_key='review_again';
 update public.project_runs set outcome=jsonb_build_object('superseded',true,'reason','plan_refused','reviewId',review.id,'findings',review.result->'findings')
  where project_id=p_project and mission_id=refused and outcome is null;
 update public.project_organization_nodes n set decision_needed=false where n.project_id=p_project and n.kind='project_director'
  and not exists(select 1 from public.project_organization_exceptions e where e.project_id=p_project and e.owner_id=n.id and e.status='open');
 update public.work_projects set active_mission_id=null,lease=null,lease_until=null,detail=note,updated_at=now() where id=p_project;
 insert into public.project_events(project_id,event,data) values(p_project,'plan_revision',jsonb_build_object('refusedMissionId',refused,'reviewId',review.id));
 perform public.project_publish(p_project,note);
 return true;
end $function$;
revoke all on function public.project_org_revise_refused_plan(uuid) from public,anon,authenticated;
grant execute on function public.project_org_revise_refused_plan(uuid) to service_role;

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

-- The scheduler ends the refused run before it asks a manager about it.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_revise_refused_plan' in body)>0 then return; end if;
 execute pg_temp.plan_replace(body,$old$ previous_mid:=p.active_mission_id;
$old$,$new$ previous_mid:=p.active_mission_id;
 -- A plan that was refused twice is revised in a new mission. No manager can change the result of the ended one.
 if public.project_org_revise_refused_plan(p.id) then return jsonb_build_object('handled',true);end if;
$new$,'project_org_schedule_hierarchy');
end $patch$;

-- A project that stopped at this point before this rule existed is continued like after every other named stop.
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
begin
 if position('project_org_refused_plan' in body)>0 then return; end if;
 execute pg_temp.plan_replace(body,$old$ elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';
$old$,$new$ elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';
 elsif p.detail like 'A project milestone is blocked: %' and public.project_org_refused_plan(p.id) is not null then kind:='plan_refused';
$new$,'project_standing_resume');
end $patch$;

commit;
