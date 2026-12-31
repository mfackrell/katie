-- The model of an assignment is chosen once. Every later call of the same work uses it: the next attempt, a tool call, a
-- continuation, and the revision of what it wrote. The second review uses the model of the first one, never the writer's.
-- The record of the calls already says which model that is, so nothing new is stored. A selection whose last call failed
-- is none: the next call chooses again.
begin;
select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

/* The assignments that share one selection: a text and its revision, a review and the review after it, or one assignment. */
create or replace function public.mission_selection_assignments(p_job uuid)
returns setof uuid language sql stable set search_path to 'public' as $$
 select other.id from mission_assignments job join mission_assignments other on other.mission_id=job.mission_id
 where job.id=p_job and (other.id=job.id
  or job.role in ('compose','revise') and other.role in ('compose','revise')
  or job.role='review' and other.role='review')
$$;

/* 'provider:model' of a project's assignment, or null when its next call has to choose. */
create or replace function public.mission_model_selection(p_job uuid)
returns text language sql stable set search_path to 'public' as $$
 select case when call.status='completed' and call.provider_receipt#>>'{receipt,responseStatus}' in ('completed','incomplete') then call.model end
 from mission_calls call
 where call.job_id in (select mission_selection_assignments(p_job))
  and exists(select 1 from mission_assignments job join agent_missions mission on mission.id=job.mission_id where job.id=p_job and mission.project_id is not null)
  and call.provider_receipt#>>'{receipt,operation}' is distinct from 'routing'
 order by call.created_at desc,call.id desc limit 1
$$;
revoke all on function public.mission_selection_assignments(uuid),public.mission_model_selection(uuid) from public,anon,authenticated;
grant execute on function public.mission_selection_assignments(uuid),public.mission_model_selection(uuid) to service_role;

-- The handoff of an approved specification asked for a routing receipt beside every single call. The receipt of the choice
-- that the call uses is the proof now; everything else it checks stays as it is.
do $patch$
declare body text;anchor text:=$old$routing.job_id=j.id AND routing.lease=call.lease AND$old$;
begin
 body:=pg_get_functiondef('public.project_org_completed_specification_handoff(uuid,uuid)'::regprocedure);
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected completed specification handoff';end if;
 execute replace(body,anchor,$new$routing.job_id IN (SELECT mission_selection_assignments(j.id)) AND$new$);
end $patch$;
commit;
