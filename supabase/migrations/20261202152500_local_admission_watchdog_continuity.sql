BEGIN;

-- A proven local admission repair resumes the same assignment after an
-- infrastructure block. Its existing immutable, one-shot recovery receipt
-- starts one bounded execution interval; polling and ordinary blocked resumes
-- still cannot extend that interval or rewrite completed-work history.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$where e.project_id=p.id and e.event='resume' and
   (e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation')$old$;
 replacement:=$new$where e.project_id=p.id and (
   (e.event='resume' and
    (e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation'))
   or (e.event='mission_provider_availability_recovered'
    and e.data->'localAdmissionRecovery'='true'::jsonb
    and e.data->>'missionId'=p.active_mission_id::text
    and exists(select 1 from public.mission_assignments recovered_job
     where recovered_job.id::text=e.data->>'jobId'
      and recovered_job.mission_id=p.active_mission_id))
  )$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected project local admission watchdog clock';
 END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;

-- Complete that same one-shot recovery if the old watchdog blocked the project
-- before its first recovered lease could admit any request. Reuse every native
-- owner, contract, settled-usage and cumulative-budget check; never refund an
-- attempt or manufacture a fresh recovery interval.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.recover_mission_credit_failure(uuid)'::regprocedure);
 anchor:='deadline_evidence jsonb;';
 replacement:=anchor||' local_recovery_event project_events; watchdog_block_event project_events; watchdog_continuation boolean:=false; watchdog_prior_assignment jsonb;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected local recovery declarations';
 END IF;
 body:=replace(body,anchor,replacement);

 anchor:=' -- Older runtimes mislabeled the native SMART rejection as a provider outage.';
 replacement:=$continuation$
 -- The immutable receipt is the proof of the original local refusal. A lease
 -- expiration may replace only its operational detail, never its saved result.
 select * into local_recovery_event from project_events e
  where e.project_id=p.id and e.event='mission_provider_availability_recovered'
   and e.data->>'jobId'=j.id::text and e.data->>'missionId'=m.id::text
   and e.data->'localAdmissionRecovery'='true'::jsonb;
 if local_recovery_event.id is not null then
  select * into watchdog_block_event from project_events e
   where e.project_id=p.id and e.event='block' and e.created_at=p.updated_at
    and e.data->>'detail'=p.detail and e.data#>>'{impediment,kind}'='blocked'
    and e.data#>>'{impediment,step}'=p.phase;
  watchdog_continuation:=coalesce((
   p.organization_version=1 and p.status='blocked' and p.active_mission_id=m.id
   and coordinator.id is null and m.deadline>now()
   and m.detail='An assignment exhausted recovery attempts.'
   and p.detail='No new completed artifact or external execution transition for 00:45:00 in '||p.phase||'. Work is blocked; saved results and charges are retained.'
   and j.detail='Worker lease expired; prior model-call reservation remains charged.'
   and j.lease is null and j.lease_until is null
   and local_recovery_event.created_at>now()-interval '45 minutes'
   and watchdog_block_event.created_at>local_recovery_event.created_at
   and watchdog_block_event.created_at<=j.updated_at
   and local_recovery_event.data->>'priorAttempts'~'^[0-9]{1,9}$'
   and j.attempts=(local_recovery_event.data->>'priorAttempts')::integer+1
   and j.result=(local_recovery_event.data->'priorResult'||jsonb_build_object('providerAvailabilityRecovery',true))
   and exists(select 1 from project_worker_admissions a
    join project_worker_contracts contract on contract.id=a.contract_id
    where a.assignment_id=j.id and contract.target_assignment=j.id and contract.deadline>now())
   and not exists(select 1 from mission_calls call
    join mission_assignments assignment on assignment.id=call.job_id
    join agent_missions mission on mission.id=assignment.mission_id
    where mission.project_id=p.id and call.created_at>=local_recovery_event.created_at)
   and not exists(select 1 from project_provider_requests request
    where request.project_id=p.id and request.started_at>=local_recovery_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id
    and e.created_at>watchdog_block_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id
    and e.event='mission_local_admission_watchdog_continued' and e.data->>'jobId'=j.id::text)
  ),false);
  if not watchdog_continuation then return false;end if;
  watchdog_prior_assignment:=to_jsonb(j);
  -- Evaluate the unchanged native local-refusal proof against its authenticated
  -- saved receipt. These are local record fields only, not persisted rewrites.
  j.detail:=local_recovery_event.data->>'priorDetail';
  j.result:=local_recovery_event.data->'priorResult';
 end if;
$continuation$||anchor;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected local recovery proof boundary';
 END IF;
 body:=replace(body,anchor,replacement);

 anchor:=$old$or exists(select 1 from project_events where project_id=p.id and event in ('mission_credit_fallback_recovered','mission_provider_availability_recovered') and data->>'jobId'=j.id::text)$old$;
 replacement:=$new$or exists(select 1 from project_events where project_id=p.id and event in ('mission_credit_fallback_recovered','mission_provider_availability_recovered') and data->>'jobId'=j.id::text
   and (not watchdog_continuation or id<>local_recovery_event.id))$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected local recovery one-shot boundary';
 END IF;
 body:=replace(body,anchor,replacement);

 anchor:=$old$ insert into project_events(project_id,event,data) values(p.id,'mission_provider_availability_recovered',
  jsonb_build_object('jobId',j.id,'missionId',m.id,'chargedTokens',charged,'priorDetail',j.detail,'priorResult',j.result,'priorAttempts',j.attempts,'continuationId',c.id,'availabilityVerified',false,'localAdmissionRecovery',local_admission,'priorActiveMissionId',p.active_mission_id,'retainedManagerMissionId',coordinator.id,'localAdmissionDeadlineContinuity',deadline_evidence));$old$;
 replacement:=$new$ if watchdog_continuation then
  if not local_admission or deadline_evidence is not null then return false;end if;
  insert into project_events(project_id,event,data) values(p.id,'mission_local_admission_watchdog_continued',
   jsonb_build_object('jobId',j.id,'missionId',m.id,'recoveryEventId',local_recovery_event.id,
    'watchdogBlockEventId',watchdog_block_event.id,'recoveryCreatedAt',local_recovery_event.created_at,
    'priorAssignment',watchdog_prior_assignment,'chargedTokens',charged,'priorAttempts',j.attempts));
 else
$new$||anchor||E'\n end if;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected local recovery evidence boundary';
 END IF;
 body:=replace(body,anchor,replacement);
 EXECUTE body;
END $patch$;

-- Extend the existing recovery evidence guard to its completion receipt.
CREATE OR REPLACE TRIGGER project_provider_availability_recovery_immutable
 BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN (old.event IN ('mission_credit_fallback_recovered',
  'mission_provider_availability_recovered','mission_local_admission_watchdog_continued'))
 EXECUTE FUNCTION public.project_org_change_immutable();

COMMIT;
