-- The plan of a covered project ends: approved, or with its open points before its owner. Until now a refused or invalid
-- version was followed by the next one without a limit, each with its own decisions and choices of a model.
--   * Two corrections that did not settle the plan stop the project with what is still open. They are counted over every
--     mission, attempt and restart; only what the owner says about the project starts the count again, and "continue" is good
--     for one further correction. Work on a plan that was interrupted in the same way twice stops as well.
--   * While the project is researched and specified and nothing is open with its Director, the application answers for the
--     Director at once. A model is asked when there is something to decide.
--   * The writer of a project's plan keeps its model for the whole project, and so does its independent reviewer.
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

-- How many corrections of the plan failed since the owner last said something about the project, and how many may. A
-- correction is a revision, or a version written from an earlier one: it failed when its review refused it or when it did not
-- have the form of a plan. Every answer of a writer after its first is a correction of the same text; a provider that did
-- not answer, or a worker that was lost, is none (`refusedForms` counts the answers, older records only the attempts).
create or replace function public.project_org_plan_corrections(p_project uuid) returns jsonb language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with said as (select coalesce(max(e.created_at),'-infinity'::timestamptz) at from public.project_events e
   where e.project_id=p_project and e.event in ('context','amend','answer','approve')),
 version as (select j.mission_id,j.job_key,j.status,j.attempts,j.result,
    j.role='revise' or coalesce(m.project_evidence#>>'{savedSpecificationCheckpoint,status}','')='revise' corrects
   from public.agent_missions m join said on m.created_at>said.at
   join public.mission_assignments j on j.mission_id=m.id and j.role in ('compose','revise')
   where m.project_id=p_project and m.project_kind='specification')
 select jsonb_build_object(
  'failed',(select count(*) from version v join public.mission_assignments r on r.mission_id=v.mission_id and r.role='review' and v.job_key=any(r.dependencies)
     where v.corrects and r.status='completed' and r.result->>'verdict' is distinct from 'pass' and r.result#>'{clarification,essential}' is distinct from 'true'::jsonb)
   +(select coalesce(sum(greatest(coalesce((v.result->>'refusedForms')::integer,v.attempts)-1,v.corrects::integer)),0) from version v where v.status='failed' and v.result ? 'specificationValidationFeedback')
   +(select count(*) from public.project_runs r where r.project_id=p_project and r.outcome->>'reason'='plan_invalid'
     and exists(select 1 from version v where v.mission_id=r.mission_id and v.corrects)),
  'allowed',2+(select count(*) from public.project_events e,said where e.project_id=p_project and e.event='resume' and e.created_at>said.at
     and e.data->>'recovery'='held-failure' and (e.data#>>'{impediment,plan,failed}')::integer>=(e.data#>>'{impediment,plan,allowed}')::integer))
$function$;

create or replace function public.project_org_revise_plan(p_project uuid,p_lease uuid,p_invalid text default null)
returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; ended uuid; review uuid; reason text; round integer; said timestamptz; cause text; corrections jsonb; earlier text[]; note text; stop text; open_points text;
 varying constant text:='[0-9a-f]{8}-[0-9a-f-]{27}|\m[0-9a-f]{7,64}\M|[0-9]+';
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
 -- What ended this version: its form, the work on it, or the findings of its review.
 select coalesce(j.result->>'specificationValidationFeedback',''),coalesce(j.result->>'detail',j.detail) into open_points,cause from public.mission_assignments j
  where j.mission_id=ended and j.status='failed' order by j.updated_at desc,j.id desc limit 1;
 reason:=case when p_invalid is not null then 'plan_invalid'
  when exists(select 1 from public.mission_assignments j where j.mission_id=ended and j.status<>'completed') then 'plan_interrupted'
  else 'plan_refused' end;
 cause:=left(case reason when 'plan_invalid' then p_invalid when 'plan_interrupted' then coalesce(cause,(select m.detail from public.agent_missions m where m.id=ended),'') end,600);
 select coalesce(max(e.created_at),'-infinity'::timestamptz) into said from public.project_events e where e.project_id=p.id and e.event in ('context','amend','answer','approve');
 select count(*)+1 into round from public.project_runs r where r.project_id=p.id and (r.outcome->>'planEndedAt')::timestamptz>said;
 update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_strip_nulls(jsonb_build_object('superseded',true,'reason',reason,
   'round',round,'reviewId',review,'planEndedAt',now(),'nextPlanAt',case when reason='plan_interrupted' then clock_timestamp()+interval '5 minutes' end,'detail',cause))
  where project_id=p.id and mission_id=ended;
 insert into public.project_events(project_id,event,data) values(p.id,'plan_revision',jsonb_strip_nulls(jsonb_build_object('missionId',ended,
  'reason',reason,'round',round,'reviewId',review,'detail',cause)));
 update public.work_projects set active_mission_id=null,lease=null,lease_until=null,updated_at=now() where id=p.id;

 corrections:=public.project_org_plan_corrections(p.id);
 if (corrections->>'failed')::integer>=(corrections->>'allowed')::integer then
  open_points:=case reason when 'plan_refused' then (select string_agg(point,E'\n' order by place) from (
     select c.evidence point,min(c.place) place from public.mission_assignments j,lateral (
       select '- '||btrim(x.value->>'evidence') evidence,x.place from jsonb_array_elements(case when jsonb_typeof(j.result->'checks')='array' then j.result->'checks' else '[]' end) with ordinality x(value,place)
        where x.value->'passed' is distinct from 'true'::jsonb
       union all select '- '||btrim(x.value),x.place+1000 from jsonb_array_elements_text(case when jsonb_typeof(j.result->'findings')='array' then j.result->'findings' else '[]' end) with ordinality x(value,place)) c
      where j.id=review and c.evidence<>'- ' group by c.evidence order by min(c.place) limit 6) listed)
   when 'plan_invalid' then '- '||cause else '- '||coalesce(nullif(open_points,''),cause) end;
  stop:='Two corrections did not settle the plan of this project.'||E'\n\nStill open:\n'||left(coalesce(open_points,'- The independent review did not approve the plan.'),1100);
 elsif reason='plan_interrupted' then
  -- One automatic retry: the first interruption may be transient. The same one again, or the third in a row, is not.
  select array_agg(r.outcome->>'detail' order by r.outcome->>'planEndedAt' desc,r.ordinal desc) into earlier from public.project_runs r where r.project_id=p.id and r.mission_id<>ended
   and r.outcome->>'reason'='plan_interrupted' and r.outcome ? 'detail' and (r.outcome->>'planEndedAt')::timestamptz>greatest(said,(select max((f.outcome->>'planEndedAt')::timestamptz)
    from public.project_runs f where f.project_id=p.id and f.outcome->>'reason'<>'plan_interrupted'));
  if cardinality(earlier)>1 or regexp_replace(lower(earlier[1]),varying,'#','g')=regexp_replace(lower(cause),varying,'#','g') then
   stop:='The work on the plan of this project was interrupted '||case when cardinality(earlier)>1 then 'three times in a row' else 'twice in the same way' end||': '||left(cause,500);
  end if;
 end if;
 if stop is not null then
  note:=E'\n\nLast progress: all finished work is saved, every version of the plan included.'||E'\n\nNext: nothing is tried again by itself. '
   ||case when (corrections->>'failed')::integer>=(corrections->>'allowed')::integer then 'Say how the open points should be settled, or reply "continue" for one more correction.' else 'Reply "continue" for one more attempt.' end;
  return public.project_hold_failure(p.id,null,'Stopped: '||lower(left(stop,1))||substr(stop,2)||note,jsonb_build_object('kind','blocked','step','specification','impediment',stop,
   'attempted',jsonb_build_array('The plan was corrected or repeated from its saved state; every version and review is kept.'),'minimumAction','Settle what is still open, or allow one more attempt.',
   'lastProgress','all finished work is saved.','plan',corrections||jsonb_build_object('missionId',ended,'reason',reason)));
 end if;
 note:=case reason when 'plan_interrupted' then 'The work on the plan was interrupted. It continues from the saved state after a pause of 5 minutes'
   when 'plan_invalid' then 'The reviewed plan does not have the required form yet. It is corrected now'
   else 'The independent review found open points in the plan. The plan is corrected with them now' end||'. All finished work is kept.';
 update public.work_projects set detail=note where id=p.id;
 perform public.project_publish(p.id,note);
 return true;
end $function$;

-- The model of a project's plan and the one of its reviews are chosen once. An assignment outside a project, and the work of a
-- phase that writes no plan, share a choice only inside their own mission.
create or replace function public.mission_selection_assignments(p_job uuid) returns setof uuid language sql stable set search_path to 'public' as $function$
 with job as (select j.*,m.project_id,m.project_kind from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_job)
 select other.id from job join mission_assignments other on other.mission_id=job.mission_id
  where other.id=job.id or job.role in ('compose','revise') and other.role in ('compose','revise') or job.role='review' and other.role='review'
 union
 select other.id from job join agent_missions m on m.project_id=job.project_id join mission_assignments other on other.mission_id=m.id
  where job.role='review' and other.role='review'
   or (job.project_kind='management' or job.project_kind='specification' and job.role in ('compose','revise'))
    and (m.project_kind='management' or m.project_kind='specification' and other.role in ('compose','revise'))
$function$;

do $changes$
begin
 -- "Continue" on a stopped plan starts the one further attempt at once: there is no task whose upkeep would.
 perform pg_temp.patch('public.project_retry_held_failure(uuid,uuid,uuid)',
  $o$ update public.work_projects set detail='One new attempt from the saved work follows. If it fails in the same way, the project stops again and says why.',updated_at=now()$o$,
  $n$ update public.work_projects set detail='One new attempt from the saved work follows. If it fails in the same way, the project stops again and says why.',updated_at=now(),
  status=case when p.impediment ? 'plan' then 'running' else status end,impediment=case when p.impediment ? 'plan' then null else impediment end$n$);
 perform pg_temp.patch('public.project_org_application_commands(uuid,uuid)',
  $o$  case when n.decision_needed and (p.phase in ('research','specification')$o$,
  $n$  case when n.decision_needed and p.phase in ('research','specification')
    and (p_mission is null or exists(select 1 from public.agent_missions m where m.id=p_mission and m.status in ('completed','running')))
    and not exists(select 1 from public.project_org_attention_detail(p_mission) back where back.manager_id=n.id)
    and not exists(select 1 from public.project_organization_exceptions e where e.project_id=p.id and e.owner_id=n.id and e.status='open')
    and not exists(select 1 from public.project_organization_work w where w.project_id=p.id) then '[{"action":"ready"}]'::jsonb end,
  case when n.decision_needed and (p.phase in ('research','specification')$n$);
end $changes$;

revoke all on function public.project_org_plan_corrections(uuid),public.project_org_revise_plan(uuid,uuid,text),public.mission_selection_assignments(uuid) from public,anon,authenticated;
grant execute on function public.project_org_plan_corrections(uuid),public.project_org_revise_plan(uuid,uuid,text),public.mission_selection_assignments(uuid) to service_role;
notify pgrst,'reload schema';
commit;
