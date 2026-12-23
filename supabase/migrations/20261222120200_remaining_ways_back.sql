begin;

-- The remaining ways back of a covered project: its owner's words, its plan, its managers and its final assessment never end it.
-- Projects that are not covered (project_usage_metered) keep every answer they had.

do $require$
begin
 if to_regprocedure('public.project_org_return_plan(uuid,text,jsonb)') is null or to_regprocedure('public.project_held(uuid)') is null
  or to_regprocedure('public.project_org_lifecycle_mission(uuid)') is null then
  raise exception 'The recorded ways back of a stopped project are required first'; end if;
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

-- 1. The owner's words while their project is being built. A wish or a correction needs a new version of the plan. The version whose coding has begun is
--    finished first, because only an accepted version is the base of the next one: their words wait for it, and nothing of the work is lost. They wait only
--    while that work goes on by itself. In every other phase, and when they stopped the work themselves, they are taken up at once.
create or replace function public.project_version_under_way(p_project uuid) returns boolean
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select exists(select 1 from public.work_projects p join public.project_work_packages w on w.project_id=p.id and w.scope_hash=p.approved_hash and w.milestone_index=p.milestone_index
   join public.project_work_package_attempts a on a.package_id=w.id join public.mission_assignments j on j.mission_id=a.mission_id
   join public.agent_tasks t on t.id=j.id and t.kind='development' and t.external ?| array['attempted','issueNumber']
  where p.id=p_project and p.phase='development' and p.status in ('running','blocked','paused') and public.project_usage_metered(p.id) and public.project_held(p.id) is null)
$$;
create index if not exists project_events_saved_words on public.project_events(project_id) where event in ('amend_saved','amend_taken');
create or replace function public.project_saved_words(p_project uuid) returns setof public.project_events
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select e.* from public.project_events e where e.project_id=p_project and e.event='amend_saved'
  and not exists(select 1 from public.project_events t where t.project_id=e.project_id and t.event='amend_taken' and t.data->>'saved'=e.id::text) order by e.created_at,e.id
$$;
select pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',
$old$ if p_action='amend' and p.status not in ('completed','stopped') then
$old$,
$new$ if p_action='amend' and p.status not in ('completed','stopped') and public.project_usage_metered(p.id) then
  if length(trim(p_text)) not between 1 and 4000 or length(p.clarifications)+length(p_text)
   +coalesce((select sum(length(e.data->>'text')) from public.project_saved_words(p.id) e),0)>8000 then raise exception 'Clarification exceeds project context limit';end if;
  if public.project_version_under_way(p.id) then
   insert into project_events(project_id,event,data) values(p.id,'amend_saved',jsonb_build_object('text',p_text,'previous_status',p.status));
   p.detail:='Your words are saved. The version that is being built is finished first, so that nothing of it is lost. Then the plan is revised with your words.'
    ||case when p.status='paused' then ' The project stays paused until you say "resume".' else '' end;
   perform project_publish(p.id,p.detail);return to_jsonb(p);
  end if;
  -- Everything that was made for the old words is over, whatever its phase: no later phase could place it. What is verified stays the base of the next version.
  perform control_mission(m.id,'stop') from agent_missions m where m.project_id=p.id and (m.id=p.active_mission_id or m.project_kind in ('research','specification','development','assessment'))
   and m.status in ('draft','running','awaiting_approval');
  update mission_assignments j set status='stopped',lease=null,lease_until=null,updated_at=now() from agent_missions m
   where m.id=j.mission_id and m.project_id=p.id and m.project_kind in ('research','specification','development','assessment') and j.status in ('queued','awaiting_approval');
  update project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','Explicit user clarification requires revised scope approval')
   where project_id=p.id and (mission_id=p.active_mission_id or outcome is null or kind in ('development','assessment') and not outcome ? 'head');
  update work_projects set clarifications=clarifications||E'\nUSER AMENDMENT: '||p_text,approved_hash=null,approval_hash=null,spec=null,phase='research',status=case when p.status='paused' then 'paused' else 'running' end,
   active_mission_id=null,milestone_index=0,cycles=0,failures=0,lease=null,lease_until=null,progress_signature=null,progress_since=null,impediment=null,
   detail='Your words are saved. The plan is revised with them, and then the work goes on. Everything that is finished is kept.'
    ||case when p.status='paused' then ' The project stays paused until you say "resume".' else '' end,updated_at=now() where id=p.id;
 elsif p_action='amend' and p.status not in ('completed','stopped') then
$new$);
-- The owner's "stop" and "pause" hold until the owner says "resume". Then the project goes on where it stood, so that a word that was read wrongly never costs them the project.
select pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',
$old$ if p_action='resume' and p.status in ('blocked','paused') and p.phase<>'specification' and p_hash is null and p.deadline>now() and public.project_usage_metered(p.id) then
$old$,
$new$ if p_action='resume' and p.status='stopped' and public.project_usage_metered(p.id) then update work_projects set status='paused' where id=p.id returning * into p; end if;
 if p_action='resume' and p.status in ('blocked','paused') and p.phase<>'specification' and p_hash is null and p.deadline>now() and public.project_usage_metered(p.id) then
$new$);
select pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',
$old$detail='Project '||p_action||'d. An already admitted external dispatch may still finish; no new work will be authorized.',updated_at=now() where id=p.id;$old$,
$new$detail=case when public.project_usage_metered(p.id) then 'The work on this project is '||case when p_action='pause' then 'paused' else 'stopped' end||'. Everything that is finished is kept. Say "resume" to go on.'
   else 'Project '||p_action||'d. An already admitted external dispatch may still finish; no new work will be authorized.' end,updated_at=now() where id=p.id;$new$);
select pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',
$old$detail='Resuming the saved project and its existing budgets.'$old$,
$new$detail=case when public.project_usage_metered(p.id) then 'The work on this project continues. Everything that is finished is kept.' else 'Resuming the saved project and its existing budgets.' end$new$);
-- What an owner wrote while a version was being built is taken up as soon as that version is finished or its plan has gone back.
create or replace function public.project_take_saved_words() returns integer
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare words record; taken integer:=0;
begin
 for words in select e.id,e.data->>'text' said,p.id project,p.actor_id,p.chat_id from work_projects p cross join lateral public.project_saved_words(p.id) e
   where p.status='running' and not public.project_version_under_way(p.id) order by e.created_at,e.id loop
  begin
   insert into project_events(project_id,event,data) values(words.project,'amend_taken',jsonb_build_object('saved',words.id));
   perform control_work_project(words.project,words.actor_id,words.chat_id,'amend',words.said);
   taken:=taken+1;
  exception when others then raise warning 'The saved words of project % could not be taken up: %',words.project,sqlerrm;
  end;
 end loop;
 return taken;
end $function$;
select pg_temp.patch('public.claim_work_project()',
$old$ select candidate.* into p from work_projects candidate
$old$,
$new$ perform public.project_take_saved_words();
 select candidate.* into p from work_projects candidate
$new$);
-- A mission that no phase of the project can place any more is over, whatever it was for. What of it still waited is stopped.
select pg_temp.patch('public.project_org_schedule_hierarchy(uuid,uuid)',
$old$  where m.id=j.mission_id and m.project_id=p.id and m.project_kind in ('research','specification') and j.status in ('queued','awaiting_approval')
   and m.id is distinct from public.project_org_lifecycle_mission(p.id);
$old$,
$new$  where m.id=j.mission_id and m.project_id=p.id and (m.project_kind in ('research','specification') or m.project_kind<>'management' and m.project_kind<>p.phase) and j.status in ('queued','awaiting_approval')
   and m.id is distinct from p.active_mission_id and m.id is distinct from public.project_org_lifecycle_mission(p.id);
$new$);

-- 2. The first review of a later version is commissioned like that of the first one: that a coding account exists by then says nothing about it where usage is only recorded.
select pg_temp.patch('public.project_org_review_token_plan(uuid,uuid,uuid,bigint)',
$old$  OR EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
$old$,
$new$  OR NOT metered AND EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
$new$);

-- 3. What did not bring the project further is not asked of the same model without end.
-- The last step forward of a project. A new start alone is none.
create or replace function public.project_last_step(p_project uuid) returns timestamptz
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select coalesce(max(s.created_at),'-infinity'::timestamptz) from public.project_events s where s.project_id=p_project
  and (s.event in ('spec','approve','advance','preview','browser','retry','complete','resume') or s.event='plan_revision' and s.data->>'reason'='plan_returned')
$$;
select pg_temp.patch('public.project_standing_resume(uuid,jsonb)',
$old$   and e.created_at>(select coalesce(max(s.created_at),'-infinity'::timestamptz) from public.project_events s where s.project_id=p.id
    and (s.event in ('spec','approve','advance','preview','browser','retry','complete','resume') or s.event='plan_revision' and s.data->>'reason'='plan_returned'));
$old$,
$new$   and e.created_at>public.project_last_step(p.id);
$new$);
-- How many places further in its ranking an assignment looks for its model. A manager changes after every round without a step forward. A text goes back to its
-- writer with what was found, so it changes only after as many rounds and versions as the plan has coding cycles, and never to a model that reviews such texts of
-- the project. A review keeps its model.
create or replace function public.project_model_turn(p_job uuid) returns jsonb
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select case when m.project_kind='management' then jsonb_build_object('turn',tried.rounds,'reviewers','[]'::jsonb)
   else jsonb_build_object('turn',(tried.rounds+tried.versions)/greatest(p.max_cycles,1),'reviewers',(select coalesce(jsonb_agg(distinct c.model),'[]'::jsonb)
    from public.agent_missions x join public.mission_assignments r on r.mission_id=x.id and r.role='review' join public.mission_calls c on c.job_id=r.id
    where x.project_id=p.id and x.project_kind in ('research','specification') and c.provider_receipt#>>'{receipt,operation}'='execution')) end
 from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id join public.work_projects p on p.id=m.project_id
  cross join lateral (select count(*) filter (where e.event<>'plan_revision')::integer rounds,count(*) filter (where e.event='plan_revision')::integer versions from public.project_events e
   where e.project_id=p.id and e.event in ('standing_project_retry','standing_management_retry','plan_revision') and e.created_at>public.project_last_step(p.id)) tried
 where j.id=p_job and j.role<>'review' and public.project_usage_metered(p.id)
$$;

revoke all on function public.project_version_under_way(uuid),public.project_saved_words(uuid),public.project_take_saved_words(),
 public.project_last_step(uuid),public.project_model_turn(uuid) from public,anon,authenticated;
grant execute on function public.project_version_under_way(uuid),public.project_saved_words(uuid),public.project_take_saved_words(),
 public.project_last_step(uuid),public.project_model_turn(uuid) to service_role;
commit;
