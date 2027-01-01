-- The same failure is never repeated under unchanged conditions. One function states that a project stands still: its
-- status, the blocker, the last progress and the next action, told to its owner once. The delivery upkeep calls it for
-- coding runs, the standing resume for every stop it lifts by itself: it lifts the same stop once, and again only after
-- something changed. No allowance, deadline, authorization or acceptance rule is touched.
begin;
select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

create or replace function pg_temp.patch(p_function text,p_old text,p_new text) returns void language plpgsql as $patch$
declare body text;
begin
 if to_regprocedure(p_function) is null then return; end if;
 body:=pg_get_functiondef(to_regprocedure(p_function));
 if position(p_new in body)>0 then return; end if;
 if position(p_old in body)=0 then raise exception '% changed',p_function; end if;
 execute replace(body,p_old,p_new);
end $patch$;

-- p_task: the coding task that failed, or null for a stop the project already has. That stop keeps its name in
-- `stoppedDetail`, by which it is recognized again.
create or replace function public.project_hold_failure(p_project uuid,p_task uuid,p_detail text,p_impediment jsonb)
returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; held boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if p.id is null or p.status not in ('running','blocked') or nullif(btrim(p_detail),'') is null then return false; end if;
 held:=p.status='blocked' and coalesce(p.impediment ? 'heldFailure',false);
 if p_task is not null and (p.status='blocked' and not held
  or not exists(select 1 from public.agent_tasks t where t.id=p_task and t.status in ('blocked','dispatching'))) then return false; end if;
 if held and p.detail=p_detail then return false; end if;
 update public.work_projects set status='blocked',lease=null,lease_until=null,detail=p_detail,updated_at=now(),
  impediment=p_impediment||jsonb_build_object('heldFailure',true,'stoppedDetail',case when p_task is not null then null when held then p.impediment->>'stoppedDetail' else p.detail end)
  where id=p.id;
 insert into public.project_events(project_id,event,data) values(p.id,'failure_held',jsonb_build_object('taskId',p_task,'detail',p_detail,'impediment',p_impediment));
 perform public.project_publish(p.id,p_detail);
 return true;
end $function$;

-- The owner's "continue" after a held failure is good for one further attempt of exactly the saved work.
create or replace function public.project_retry_held_failure(p_id uuid,p_actor uuid,p_chat uuid)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if p.id is null or p.status<>'blocked' or p.deadline<=now() or not coalesce(p.impediment ? 'heldFailure',false) then return null; end if;
 insert into public.project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object('recovery','held-failure','impediment',p.impediment));
 update public.work_projects set detail='One new attempt from the saved work follows. If it fails in the same way, the project stops again and says why.',updated_at=now()
  where id=p.id returning * into p;
 return to_jsonb(p);
end $function$;

-- A held project that goes on says so, whichever way it goes on, and its impediment ends with the stop.
create or replace function public.project_held_failure_ended() returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 if tg_when='BEFORE' then
  if new.impediment is not distinct from old.impediment then new.impediment:=null; end if;
  return new;
 end if;
 if new.status='running' then
  perform public.project_publish(new.id,'Work continues from the saved position. The earlier stop was: '||left(coalesce(old.impediment->>'impediment','not recorded'),600));
 end if;
 return null;
end $function$;
drop trigger if exists project_held_failure_cleared on public.work_projects;
create trigger project_held_failure_cleared before update of status on public.work_projects
 for each row when (old.status='blocked' and new.status<>'blocked' and coalesce(old.impediment ? 'heldFailure',false)) execute function public.project_held_failure_ended();
drop trigger if exists project_held_failure_ended on public.work_projects;
create trigger project_held_failure_ended after update of status on public.work_projects
 for each row when (old.status='blocked' and new.status<>'blocked' and coalesce(old.impediment ? 'heldFailure',false)) execute function public.project_held_failure_ended();

revoke all on function public.project_hold_failure(uuid,uuid,text,jsonb),public.project_retry_held_failure(uuid,uuid,uuid),public.project_held_failure_ended() from public,anon,authenticated;
grant execute on function public.project_hold_failure(uuid,uuid,text,jsonb),public.project_retry_held_failure(uuid,uuid,uuid) to service_role;

do $changes$
declare f constant text:='public.project_standing_resume(uuid,jsonb)';
begin
 -- A held stop is recognized by the words it had before it was held. A held coding run is the upkeep's.
 perform pg_temp.patch(f,$o$ select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;

 -- What stopped the project.$o$,$n$ if p.impediment ? 'heldFailure' then
  if p.impediment->>'stoppedDetail' is null then return null; end if;
  p.detail:=p.impediment->>'stoppedDetail';
 end if;
 select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;

 -- What stopped the project.$n$);
 -- The refusal of an unchanged state is told like every other blocker.
 perform pg_temp.patch(f,$o$      update public.work_projects set impediment=coalesce(impediment,'{}'::jsonb)||jsonb_build_object(
       'impediment',m.detail,'minimumAction','Correct the repeated database rejection and resume the saved checkpoint, or supply changed evidence.') where id=p.id;$o$,
  $n$      perform public.project_hold_failure(p.id,null,'Stopped: the project''s management step was refused twice in the same way: '||left(m.detail,500)
       ||E'\n\nLast progress: all finished work is saved.\n\nNext: the stated cause has to be corrected. Nothing is tried again before the saved project changes or you reply "continue".',
       jsonb_build_object('kind','blocked','step',p.phase,'impediment',m.detail,'attempted',jsonb_build_array('The same decision was refused twice.'),
        'minimumAction','Correct the repeated database rejection and resume the saved checkpoint, or supply changed evidence.'));$n$);
 perform pg_temp.patch(f,$o$ due:=stopped+least(interval '1 hour',$o$,$n$ -- The same stop again after a round, and nothing changed since: another round would be the same operation once more. One
 -- change of the release that runs it (attested by the server with the changed files), one word of the owner or a saved
 -- state that changed while the project stood still is good for one round.
 -- Evidence that has to fit its limit is measured first: another size is another condition.
 if not named_changed and kind not in ('start_capacity','usage_over_reservation','plan_refused')
  and (kind<>'management_evidence' or p_evidence->>'assignmentId' is not null) then
  declare last_round public.project_events; words text:=case when kind in ('management_evidence','management_retry_bound') then m.detail else p.detail end;
   varying constant text:='[0-9a-f]{8}-[0-9a-f-]{27}|\m[0-9a-f]{7,64}\M|[0-9]+'; same boolean; saved_state text; ran text; tries integer; progress timestamptz:=since;
  begin
   -- The rounds since the last progress: whether one of them ended like this, whatever came in between, and the latest.
   -- That a mission started or was repeated is no progress.
   if kind not in ('management_evidence','management_retry_bound') then
    select coalesce(max(e.created_at),'-infinity') into progress from public.project_events e where e.project_id=p.id and e.event in ('advance','preview','browser','complete');
   end if;
   select count(*),coalesce(bool_or(regexp_replace(lower(coalesce(e.data->>case when kind in ('management_evidence','management_retry_bound') then 'missionDetail' else 'blockedDetail' end,'')),varying,'#','g')
     =regexp_replace(lower(coalesce(words,'')),varying,'#','g')),false) into tries,same from public.project_events e where e.project_id=p.id and e.created_at>progress
    and (kind in ('management_evidence','management_retry_bound') and e.event='standing_management_retry' and e.data->>'managerId'=node::text
     or e.event='standing_project_retry' and e.data->>'kind'=kind);
   select e.* into last_round from public.project_events e where e.project_id=p.id and e.created_at>progress
    and (kind in ('management_evidence','management_retry_bound') and e.event='standing_management_retry' and e.data->>'managerId'=node::text
     or e.event='standing_project_retry' and e.data->>'kind'=kind) order by e.created_at desc,e.id desc limit 1;
   saved_state:=public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id)); ran:=last_round.data->>'release';
   -- A round from before releases were recorded cannot be compared with this one: one more follows, and is recorded.
   if (tries>=3 or same and ran is not null)
    and (kind<>'management_evidence' or jsonb_build_array(p_evidence->'chars',p_evidence->'inputLimit')=jsonb_build_array(last_round.data#>'{evidence,chars}',last_round.data#>'{evidence,inputLimit}'))
    and (jsonb_typeof(p_evidence#>'{changed,files}') is distinct from 'array' or p_evidence#>'{changed,files}'='[]'::jsonb or ran is distinct from p_evidence#>>'{changed,from}')
    and not exists(select 1 from public.project_events e where e.project_id=p.id and e.created_at>last_round.created_at and e.event in ('resume','note','context','amend','answer','approve'))
    and (not coalesce(p.impediment ? 'heldFailure',false) or p.impediment->>'state' is not distinct from saved_state) then
    perform public.project_hold_failure(p.id,null,'Stopped: the '||p.phase||' step failed again'||case when same then ' in the same way' else ' after '||tries||' continuations without progress' end||': '||left(coalesce(words,p.detail),500)
     ||E'\n\nLast progress: '||case when progress>'-infinity' then 'a step was finished on '||to_char(progress at time zone 'UTC','YYYY-MM-DD HH24:MI')||' UTC; ' else '' end||'all finished work is saved.'
     ||E'\n\nNext: the stated cause has to be corrected. Nothing is tried again before a release or the saved project changes, or you reply "continue".',
     jsonb_build_object('kind','blocked','step',p.phase,'impediment',coalesce(words,p.detail),'attempted',jsonb_build_array('The project was continued '||tries||' time(s) without progress.'),
      'minimumAction','Correct the stated cause.','state',saved_state));
    return jsonb_build_object('held',true,'repeated',true,'kind',kind,'projectId',p.id,'managerId',node,'release',ran,
     'assignmentId',(select min(j.id::text) from public.mission_assignments j where j.mission_id=m.id),'reason','the same stop followed the last round and nothing changed');
   end if;
  end;
 end if;
 due:=stopped+least(interval '1 hour',$n$);
 -- Every round records the release it ran on.
 perform pg_temp.patch(f,$o$'missionDetail',m.detail,'evidence',p_evidence,'missionWindow',restored));$o$,
  $n$'missionDetail',m.detail,'evidence',p_evidence,'missionWindow',restored,
   'release',coalesce(p_evidence#>>'{changed,to}',p_evidence->>'release',nullif(current_setting('katie.release',true),''))));$n$);
 perform pg_temp.patch(f,$o$'activeMissionId',p.active_mission_id,'missionWindow',restored)||case$o$,
  $n$'activeMissionId',p.active_mission_id,'missionWindow',restored,
   'release',coalesce(p_evidence#>>'{changed,to}',p_evidence->>'release',nullif(current_setting('katie.release',true),'')))||case$n$);
 perform pg_temp.patch(f,$o$ update public.work_projects set status='running',failures=0,lease=null,lease_until=null,
  progress_signature=null$o$,$n$ update public.work_projects set status='running',failures=0,lease=null,lease_until=null,impediment=null,
  progress_signature=null$n$);
 -- A held project has its answer: no other recovery takes it up.
 perform pg_temp.patch('public.discover_recovery_cases()',$o$ where p.status='blocked' and not public.project_release_escalated(p.id)$o$,
  $n$ where p.status='blocked' and not coalesce(p.impediment ? 'heldFailure',false) and not public.project_release_escalated(p.id)$n$);
end $changes$;

-- The pass names the release that runs it, and reports the stops that repeated.
drop function if exists public.project_standing_resume_due();
create or replace function public.project_standing_resume_due(p_release text default null)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare candidate uuid; result jsonb; resumed jsonb:='[]'::jsonb; attest jsonb:='[]'::jsonb; settled jsonb:='[]'::jsonb; repeated jsonb:='[]'::jsonb;
begin
 perform set_config('katie.release',case when p_release ~ '^[0-9a-f]{40}$' then p_release else '' end,true);
 for candidate in select distinct w.id from public.work_projects w
   join public.agent_missions mission on mission.project_id=w.id
   join public.mission_assignments job on job.mission_id=mission.id
   join public.mission_calls call on call.job_id=job.id
  where w.organization_version=1 and w.status not in ('completed','stopped','failed')
   and call.status in ('uncertain','reserved') and call.created_at<=now()-interval '1 hour'
 loop
  result:=public.project_settle_unknown_calls(candidate);
  settled:=settled||coalesce(result->'settled','[]'::jsonb);
 end loop;
 for candidate in select w.id from public.work_projects w
  where w.status='blocked' and w.organization_version=1 and w.deadline>now()
   and public.project_standing_authorization(w.id) is not null
  order by w.updated_at,w.id
 loop
  result:=public.project_standing_resume(candidate,null);
  if result->>'resumed'='true' then resumed:=resumed||jsonb_build_array(result);
  elsif result->>'repeated'='true' then repeated:=repeated||jsonb_build_array(result);
  elsif result->>'attest'='true' then attest:=attest||jsonb_build_array(result); end if;
 end loop;
 return jsonb_build_object('resumed',resumed,'attest',attest,'settled',settled)||case when repeated='[]'::jsonb then '{}'::jsonb else jsonb_build_object('repeated',repeated) end;
end $function$;
revoke all on function public.project_standing_resume_due(text) from public,anon,authenticated;
grant execute on function public.project_standing_resume_due(text) to service_role;
notify pgrst,'reload schema';
commit;
